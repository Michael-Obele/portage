/**
 * Volume discovery — the read-only half of `portage drives`. `lsblk --json` is
 * the source of truth: it reports `RM` (removable) and `TRAN` (usb/nvme), which
 * `findmnt` alone cannot.
 */

import { join } from "node:path";
import { diskSpaceAsync, isDirectory, readMount, withTimeout, windowsMountOptions } from "#lib/util/fs.ts";
import type { SpawnFn } from "#lib/util/spawn.ts";

/** One row of `lsblk` output, before any judgement about whether it is useful. */
export interface RawBlock {
  name: string;
  label: string | null;
  fstype: string | null;
  size: string;
  mountpoint: string | null;
  rm: boolean;
  tran: string | null;
  type: string;
}

/**
 * Filesystems that are never a destination: pseudo-filesystems and snap mounts.
 * Dropping them here (not in the command) is what keeps `portage drives`
 * honest — a user should never be offered `/run` as a place to archive to.
 */
export const JUNK_FILESYSTEMS: ReadonlySet<string> = new Set([
  "squashfs", "overlay", "tmpfs", "devtmpfs", "proc", "sysfs", "cgroup",
  "cgroup2", "autofs", "ramfs", "debugfs", "tracefs", "securityfs",
  "configfs", "fusectl", "mqueue", "hugetlbfs", "pstore", "bpf",
  "binfmt_misc", "nsfs", "efivarfs",
]);

function asString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** How a block device is physically attached. `RM`/`TRAN` describe the LINK. */
export interface Link {
  rm: boolean;
  tran: string | null;
}

const UNPLUGGED: Link = { rm: false, tran: null };

/**
 * A node plus the link it inherits when it carries none. `lsblk` reports `RM`
 * and `TRAN` on the DISK row only, so a partition prints `RM="0"`/`TRAN=""` on
 * a removable USB drive; reading its own values makes every external drive look
 * internal. A node without a link takes the disk's.
 */
function toBlock(node: Record<string, unknown>, inherited: Link): RawBlock {
  const mountpoints = Array.isArray(node.mountpoints) ? node.mountpoints : [];
  const firstArrayMount = mountpoints.find((m) => asString(m) !== null);
  const type = asString(node.type) ?? "";
  const own: Link = { rm: node.rm === true, tran: asString(node.tran) };
  // A disk states its own link. Anything else inherits FIELD BY FIELD: a node
  // that carries only half of one (a partition with `TRAN="usb"` and no `RM`)
  // must keep the half it has and take the half it lacks, not throw both away.
  const link: Link =
    type === "disk"
      ? own
      : { rm: own.rm || inherited.rm, tran: own.tran ?? inherited.tran };
  return {
    name: asString(node.name) ?? "",
    label: asString(node.label),
    fstype: asString(node.fstype),
    size: asString(node.size) ?? "",
    // `MOUNTPOINT` (with --output MOUNTPOINT) is a string|null; `MOUNTPOINTS` is
    // an array. Both appear across util-linux versions, so accept either.
    mountpoint: asString(node.mountpoint) ?? asString(firstArrayMount),
    rm: link.rm,
    tran: link.tran,
    type,
  };
}

/** Flatten `blockdevices` depth-first. Disks themselves have no mount point. */
export function parseLsblk(json: string): RawBlock[] {
  let doc: unknown;
  try {
    doc = JSON.parse(json);
  } catch {
    return [];
  }
  const roots = (doc as { blockdevices?: unknown } | null)?.blockdevices;
  if (!Array.isArray(roots)) return [];

  const out: RawBlock[] = [];
  const walk = (nodes: unknown[], inherited: Link): void => {
    for (const node of nodes) {
      if (typeof node !== "object" || node === null) continue;
      const record = node as Record<string, unknown>;
      const block = toBlock(record, inherited);
      out.push(block);
      // Children inherit what this node settled on, so a disk's link reaches
      // every partition under it (and a partition's own link wins if it has one).
      if (Array.isArray(record.children)) {
        walk(record.children, { rm: block.rm, tran: block.tran });
      }
    }
  };
  walk(roots, UNPLUGGED);
  return out;
}

/** A row worth showing: a real filesystem, mounted somewhere a person can use. */
export function isRealVolume(block: RawBlock): boolean {
  if (block.mountpoint === null) return false;
  if (block.fstype === null) return false;
  if (block.type === "loop" || block.name.startsWith("loop")) return false;
  if (JUNK_FILESYSTEMS.has(block.fstype)) return false;
  if (block.mountpoint.startsWith("/snap/")) return false;
  return true;
}

/** A mounted volume a person could choose as a destination. */
export interface Volume {
  /** `/dev/sda1` */
  device: string;
  /** Filesystem label, when it has one. */
  label: string | null;
  mountPoint: string;
  fsType: string;
  /** Human driver name: `ntfs3` (kernel) or `ntfs-3g` (FUSE). */
  driver: string;
  totalBytes: number;
  freeBytes: number;
  removable: boolean;
  /** `usb` / `nvme` / … from lsblk. */
  transport: string | null;
  /**
   * `true` when the live mount is read-only, `false` when it is writable, and
   * `null` when we could NOT verify it (`findmnt` failed, or reported no
   * options). Unknown is treated as a warning, never as "writable" — a
   * read-only NTFS mount is the classic failure this field exists to catch.
   */
  readOnly: boolean | null;
  /** A `.portage/` already exists under this mount. */
  isPortageDrive: boolean;
}

export const LSBLK_ARGS = [
  "lsblk", "--json", "--output",
  "NAME,LABEL,FSTYPE,SIZE,MOUNTPOINT,RM,TRAN,TYPE",
];

export const WINDOWS_DISKS_ARGS = [
  "powershell.exe", "-NoProfile", "-NonInteractive", "-Command",
  "Get-CimInstance Win32_LogicalDisk | Select-Object DeviceID,VolumeName,Size,FreeSpace,DriveType,FileSystem | ConvertTo-Json -Compress",
];

export function parseWindowsDisks(json: string): RawBlock[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return [];
  }
  const rows = Array.isArray(parsed) ? parsed : [parsed];
  const out: RawBlock[] = [];
  for (const row of rows) {
    if (row === null || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    const id = typeof r.DeviceID === "string" ? r.DeviceID : "";
    if (!/^[A-Za-z]:$/.test(id)) continue;
    out.push({
      name: id.slice(0, -1),
      label: typeof r.VolumeName === "string" && r.VolumeName ? r.VolumeName : null,
      fstype: typeof r.FileSystem === "string" && r.FileSystem ? r.FileSystem : null,
      size: String(r.Size ?? ""),
      mountpoint: `${id}\\`,
      rm: r.DriveType === 2,
      tran: null,
      type: "part",
    });
  }
  return out;
}

/** `fuseblk` is how ntfs-3g presents itself to the kernel; `ntfs3` is in-kernel. */
export function driverName(fsType: string): string {
  return fsType === "fuseblk" ? "ntfs-3g" : fsType;
}

/**
 * Probe for the state directory at the mount root, then one level in — which is
 * the usual shape, because the destination is typically `<drive>/Videos/$Anime`.
 * Never throws: a mount we cannot read is simply not a Portage drive.
 */
export async function isPortageDrive(mountPoint: string): Promise<boolean> {
  try {
    if (await isDirectory(join(mountPoint, ".portage"))) return true;
    const glob = new Bun.Glob("*/.portage");
    for await (const hit of glob.scan({
      cwd: mountPoint,
      dot: true,
      onlyFiles: false,
    })) {
      if (hit) return true;
    }
  } catch {
    /* unreadable mount */
  }
  return false;
}

/** Injection points, so a unit test never reads a real mount. */
export interface ListVolumesOptions {
  /** Defaults to the real `.portage` probe. */
  isPortageDrive?: (mountPoint: string) => Promise<boolean>;
  platform?: string;
}

/** Every mounted volume worth offering, enriched for display and for safety. */
export async function listVolumes(
  spawn: SpawnFn,
  options: ListVolumesOptions = {},
): Promise<Volume[]> {
  const probePortage = options.isPortageDrive ?? isPortageDrive;
  if ((options.platform ?? process.platform) === "win32") {
    const res = await spawn(WINDOWS_DISKS_ARGS, { timeoutMs: 10_000 });
    if (res.code !== 0) return [];
    const volumes: Volume[] = [];
    for (const block of parseWindowsDisks(res.stdout)) {
      if (!isRealVolume(block)) continue;
      const mountPoint = block.mountpoint as string;
      const space = await diskSpaceAsync(spawn, mountPoint, 3_000, "win32");
      const options = await windowsMountOptions(mountPoint, 3_000);
      volumes.push({
        device: mountPoint,
        label: block.label,
        mountPoint,
        fsType: block.fstype as string,
        driver: driverName(block.fstype as string),
        totalBytes: space?.total ?? 0,
        freeBytes: space?.free ?? 0,
        removable: block.rm,
        transport: block.tran,
        readOnly: options === "ro",
        isPortageDrive: await withTimeout(probePortage(mountPoint), 3_000, false),
      });
    }
    return volumes;
  }
  const res = await spawn(LSBLK_ARGS, { timeoutMs: 10_000 });
  if (res.code !== 0) return [];

  const volumes: Volume[] = [];
  for (const block of parseLsblk(res.stdout)) {
    if (!isRealVolume(block)) continue;
    const mountPoint = block.mountpoint as string;
    const fsType = block.fstype as string;
    // Every probe here is BOUNDED: a wedged mount blocked the event loop inside
    // `spawnSync`, hanging `volumes.list` and every screen that reads it.
    const space = await diskSpaceAsync(spawn, mountPoint);
    // lsblk calls ntfs3 and fuseblk both `ntfs`; only findmnt tells them apart.
    // Could not verify: fail closed. `readOnly: null` is unknown, never "writable".
    const mount = await readMount(spawn, mountPoint, 5_000);
    const live =
      mount.kind === "mounted"
        ? {
            driver: driverName(mount.fsType),
            readOnly: mount.options
              ? mount.options.split(",").includes("ro")
              : null,
          }
        : { driver: null, readOnly: null };
    volumes.push({
      device: `/dev/${block.name}`,
      label: block.label,
      mountPoint,
      fsType,
      driver: live.driver ?? driverName(fsType),
      totalBytes: space?.total ?? 0,
      freeBytes: space?.free ?? 0,
      removable: block.rm,
      transport: block.tran,
      readOnly: live.readOnly,
      // A glob walk on a hung mount never returns; treat it as "not a portage drive".
      isPortageDrive: await withTimeout(probePortage(mountPoint), 3_000, false),
    });
  }
  return volumes;
}
