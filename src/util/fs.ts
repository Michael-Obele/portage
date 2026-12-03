/**
 * Stat and drive-space helpers. Durable writes (fsync, mkdir, move) live in
 * `src/util/durable.ts`. `Bun.file().exists()` is false for a directory, so
 * path stat goes through node:fs. `Bun.spawnSync` cannot be interrupted;
 * prefer the async, deadline-bound variants on drive paths.
 */

import { mkdir, open, stat as statPath, statfs, unlink } from "node:fs/promises";
import { join } from "node:path";

import type { SpawnFn } from "#lib/util/spawn.ts";

export interface DiskSpace {
  free: number;
  total: number;
}

/**
 * Free/total bytes for the filesystem holding `path`. Goes through `SpawnFn`,
 * which has a deadline and kills the child: a synchronous `df` on a wedged mount
 * would block the whole event loop.
 */
export async function statfsDiskSpace(path: string): Promise<DiskSpace | null> {
  try {
    const stats = await statfs(path);
    return { total: stats.blocks * stats.bsize, free: stats.bavail * stats.bsize };
  } catch {
    return null;
  }
}

export async function diskSpaceAsync(
  spawn: (cmd: string[], opts?: { timeoutMs?: number }) => Promise<{
    code: number;
    stdout: string;
  }>,
  path: string,
  timeoutMs = 3_000,
  platform = process.platform,
): Promise<DiskSpace | null> {
  if (platform === "win32") return withTimeout(statfsDiskSpace(path), timeoutMs, null);
  const res = await spawn(["df", "-B1", "--output=size,avail", path], {
    timeoutMs,
  });
  if (res.code !== 0) return null;
  const lines = res.stdout.trim().split("\n");
  const last = lines[lines.length - 1];
  if (!last) return null;
  const parts = last.trim().split(/\s+/);
  if (parts.length < 2) return null;
  const total = Number(parts[0]);
  const free = Number(parts[1]);
  if (!Number.isFinite(total) || !Number.isFinite(free)) return null;
  return { free, total };
}

export type MountState =
  | { kind: "mounted"; fsType: string; options: string; target: string }
  | { kind: "not-mounted" }
  | { kind: "unreadable"; reason: string };

/** fs.access on a Windows directory cannot prove it is writable; one byte can. */
async function windowsWriteProbe(path: string): Promise<boolean> {
  const name = `.portage-write-probe-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const file = join(path, name);
  try {
    const handle = await open(file, "wx");
    await handle.writeFile("x");
    await handle.close();
    await unlink(file);
    return true;
  } catch {
    await unlink(file).catch(() => {});
    return false;
  }
}

/** Windows has no findmnt; fail closed unless a short write succeeds. */
export async function windowsMountOptions(
  path: string,
  timeoutMs = 3_000,
): Promise<string> {
  return (await withTimeout(windowsWriteProbe(path), timeoutMs, false)) ? "rw" : "ro";
}

const unescapeMount = (field: string): string =>
  field.replace(/\\x([0-9a-fA-F]{2})/g, (_, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16)),
  );

/**
 * One `findmnt` for the mount holding `path`. A killed child is `unreadable`,
 * never `not-mounted`: only exit 1 with no output means the path has no mount.
 */
export async function readMount(
  spawn: SpawnFn,
  path: string,
  timeoutMs = 3_000,
  platform = process.platform,
): Promise<MountState> {
  if (platform === "win32")
    return {
      kind: "mounted",
      fsType: "unknown",
      options: await windowsMountOptions(path, timeoutMs),
      target: path,
    };
  const res = await spawn(
    ["findmnt", "-rno", "FSTYPE,OPTIONS,TARGET", "--target", path],
    { timeoutMs },
  );
  if (res.signal === "TIMEOUT") {
    return { kind: "unreadable", reason: `no answer within ${timeoutMs} ms` };
  }
  const out = res.stdout.trim();
  if (res.code === 1 && out === "") return { kind: "not-mounted" };
  if (res.code !== 0) {
    return { kind: "unreadable", reason: `findmnt exited ${res.code}` };
  }
  // A short line still reads as mounted: the volume list only needs the type.
  const [fsType, options = "", ...rest] = out.split(" ");
  const target = rest.join(" ");
  if (!fsType) {
    return { kind: "unreadable", reason: "findmnt printed an empty line" };
  }
  return {
    kind: "mounted",
    fsType: unescapeMount(fsType),
    options: unescapeMount(options),
    target: unescapeMount(target),
  };
}

/** Resolve to `fallback` when `task` takes longer than `ms`. */
export async function withTimeout<T>(
  task: Promise<T>,
  ms: number,
  fallback: T,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
    // A pending timer must not keep the process alive on its own.
    (timer as { unref?: () => void }).unref?.();
  });
  try {
    return await Promise.race([task, deadline]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export interface FileStat {
  size: number;
  mtimeMs: number;
  isDir: boolean;
}

/**
 * Stat a path, following symlinks, returning `null` instead of throwing. Uses
 * `node:fs`, not `Bun.file().stat()`: `Bun.file(path).exists()` answers false
 * for a DIRECTORY, which made `isDirectory()` false for every directory.
 */
export async function statSafe(path: string): Promise<FileStat | null> {
  try {
    const stat = await statPath(path);
    return {
      size: stat.size,
      mtimeMs: Math.round(stat.mtimeMs),
      isDir: stat.isDirectory(),
    };
  } catch {
    // Missing, unreadable, or on a mount that will not answer. All three are
    // "I cannot vouch for this path", which is what null means everywhere here.
    return null;
  }
}

/** Create the whole `.portage` state tree on a drive. */
export async function ensureStateDirs(
  destRoot: string,
): Promise<{ root: string; partial: string; trash: string }> {
  const root = join(destRoot, ".portage");
  const partial = join(root, "partial");
  const trash = join(root, "trash");
  await Promise.all([
    mkdir(partial, { recursive: true }),
    mkdir(trash, { recursive: true }),
  ]);
  return { root, partial, trash };
}

/** Is `path` an existing directory? */
export async function isDirectory(path: string): Promise<boolean> {
  const stat = await statSafe(path);
  // "Could not read it" is not "it is a directory". A synchronous fallback cannot
  // be timed out: on a wedged mount it blocks the event loop and takes the whole
  // engine with it. This never lies and never blocks.
  return stat?.isDir ?? false;
}
