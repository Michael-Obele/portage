
/**
 * Test helpers: a journal on a temp filesystem, and a fake device. Every test uses a real
 * SQLite file on disk, because WAL on NTFS-via-FUSE, partial files surviving a crash and
 * `path_norm` collisions only appear on one.
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Journal } from "../src/index/journal.ts";
import type { DeviceInfo } from "../src/device/adb.ts";
import { PHONE_TIMEOUT_REASON } from "../src/device/adb.ts";
import type { FileContext } from "../src/send/job.ts";
import type { PhoneCall, PlanFile, SendPlan } from "../src/send/types.ts";
import { deviceId } from "../src/device/adb.ts";
import type { DestinationProbe } from "../src/index/recovery.ts";
import { diskSpaceAsync } from "../src/util/fs.ts";
import { realSpawn, type SpawnFn } from "../src/util/spawn.ts";

export interface TempDrive {
  root: string;
  stateDir: string;
  partialDir: string;
  trashDir: string;
  cleanup(): Promise<void>;
}

export async function makeTempDrive(
  prefix = "portage-test-",
): Promise<TempDrive> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  const stateDir = join(root, ".portage");
  const partialDir = join(stateDir, "partial");
  const trashDir = join(stateDir, "trash");
  await Promise.all([
    Bun.write(join(stateDir, ".keep"), "").then(() => undefined),
    import("node:fs/promises").then((fs) =>
      Promise.all([
        fs.mkdir(partialDir, { recursive: true }),
        fs.mkdir(trashDir, { recursive: true }),
      ]),
    ),
  ]);

  return {
    root,
    stateDir,
    partialDir,
    trashDir,
    cleanup: () => rm(root, { recursive: true, force: true }),
  };
}

/** A journal opened on a temp drive, with a guaranteed close. */
export function openJournal(drive: TempDrive): Journal {
  return Journal.open(drive.root);
}

export function fakeDevice(overrides: Partial<DeviceInfo> = {}): DeviceInfo {
  const serial = overrides.serial ?? "fakeserial";
  return {
    id: deviceId(serial),
    serial,
    state: "device",
    model: "Pixel 10 Pro XL",
    android: "17",
    unauthorized: false,
    ...overrides,
  };
}

/** The sha256 of the same content, computed the way a test asserts it. */
export function sha256OfBytes(sizeBytes: number, fill = 0x41): string {
  return new Bun.CryptoHasher("sha256")
    .update(new Uint8Array(sizeBytes).fill(fill))
    .digest("hex");
}

/** Seconds since epoch, `n` seconds ago. */
export function secondsAgo(n: number): number {
  return Math.floor(Date.now() / 1000) - n;
}

/** A mounted destination at `/mnt/archive` with the real free space of `root`. */
export async function mountedProbe(root: string): Promise<DestinationProbe> {
  const space = await diskSpaceAsync(realSpawn, root);
  if (space === null) throw new Error(`df could not read ${root}`);
  return {
    mount: {
      kind: "mounted",
      fsType: "ext4",
      options: "rw,relatime",
      target: "/mnt/archive",
    },
    space: { kind: "ok", free: space.free, total: space.total },
  };
}

/** findmnt reports a mounted ext4 target; every other command is real. */
export const mountedSpawn: SpawnFn = (cmd, opts) =>
  cmd[0] === "findmnt"
    ? Promise.resolve({
        code: 0,
        stdout: "ext4 rw,relatime /mnt/archive\n",
        stderr: "",
        durationMs: 1,
      })
    : realSpawn(cmd, opts);

/**
 * Seeded case generator for the send properties. A failing case rethrows with
 * its seed, so the case can be replayed (Conventions: no property library, N3).
 */
export interface Rng {
  seed: number;
  int(lo: number, hi: number): number;
  pick<T>(items: readonly T[]): T;
  bool(): boolean;
  text(alphabet: string, max: number): string;
}

export function seededCases(
  seed: number,
  n: number,
  body: (rng: Rng, index: number) => void,
): void {
  for (let index = 0; index < n; index++) {
    const caseSeed = seed * 100_003 + index;
    let s = caseSeed >>> 0 || 1;
    const next = () => {
      s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff;
      return s / 0x80000000;
    };
    const rng: Rng = {
      seed: caseSeed,
      int: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)),
      pick: (items) => items[Math.floor(next() * items.length)] as never,
      bool: () => next() < 0.5,
      text: (alphabet, max) => {
        const len = Math.floor(next() * (max + 1));
        let out = "";
        for (let i = 0; i < len; i++) {
          out += alphabet[Math.floor(next() * alphabet.length)];
        }
        return out;
      },
    };
    try {
      body(rng, index);
    } catch (err) {
      throw new Error(
        `property case failed: seed ${caseSeed} (index ${index}): ${String(err)}`,
      );
    }
  }
}

/** One phone call the send made, in order. */
export interface FakeCall {
  method: string;
  serial: string;
  path?: string;
  args: string[];
}

/** Scripted outcomes a test can set per method. Unset methods succeed. */
export type FakeOutcome =
  | "ok"
  | { exitCode: number }
  | "deadline"
  | "unplug"
  | "wrong-digest"
  | "missing-sentinel"
  | "byte-stall"
  | "removal-failure";

/** Records every phone call in order and answers from a script. */
export class FakeAdb {
  readonly calls: FakeCall[] = [];
  private readonly script = new Map<string, FakeOutcome>();

  setOutcome(method: string, outcome: FakeOutcome): void {
    this.script.set(method, outcome);
  }

  call(
    method: string,
    serial: string,
    path?: string,
    args: string[] = [],
  ): FakeOutcome {
    this.calls.push({ method, serial, path, args });
    return this.script.get(method) ?? "ok";
  }
}

/** Records archive reads, host temporary files, and relay handles on a fixed clock. */
export class FakeHost {
  readonly archiveReads: string[] = [];
  readonly tempFiles = new Set<string>();
  readonly relays = new Set<number>();
  private clock: number;

  constructor(startMs = 0) {
    this.clock = startMs;
  }

  now(): number {
    return this.clock;
  }

  advance(ms: number): void {
    this.clock += ms;
  }
}

export const SRC = "SRC";
export const TGT = "TGT";

const sha256Of = (b: Uint8Array) => new Bun.CryptoHasher("sha256").update(b).digest("hex");

/**
 * A phone-and-archive world for the send job tests: real archive bytes, an in-memory
 * phone, and one scripted outcome per semantic step. `onEvent` runs as a step begins,
 * so a test can cancel at an exact point.
 */
export function jobWorld(over: { relay?: "stream" | "temp-file"; move?: boolean; stallMs?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "send-job-"));
  const archiveRoot = join(dir, "archive");
  const stateDir = join(dir, "state");
  mkdirSync(archiveRoot);
  mkdirSync(stateDir);
  const fake = new FakeAdb();
  const events: string[] = [];
  const phone = new Map<string, Uint8Array>();
  const folders = new Set<string>([`${TGT}:/sdcard/Download`, `${SRC}:/sdcard/DCIM`]);
  const abort = new AbortController();
  const world = {
    dir,
    archiveRoot,
    stateDir,
    fake,
    events,
    phone,
    folders,
    abort,
    onEvent: undefined as ((kind: string) => void) | undefined,
  };

  const adbState = new Map<string, string>();
  const step = (kind: string, serial: string, path?: string, args: string[] = []) => {
    events.push(kind);
    world.onEvent?.(kind);
    const outcome = fake.call(kind, serial, path, args);
    if (outcome === "unplug") adbState.set(serial, "offline");
    return outcome;
  };
  const call = (o: ReturnType<typeof step>): PhoneCall => {
    if (o === "deadline") return { kind: "timeout", deadlineMs: 5 };
    if (o === "unplug") return { kind: "failed", exitCode: 1, reason: "device not found" };
    if (o === "removal-failure") return { kind: "failed", exitCode: 1, reason: "the file is still there" };
    if (typeof o === "object") return { kind: "failed", exitCode: o.exitCode, reason: `exit ${o.exitCode}` };
    return { kind: "ok" };
  };
  const hashAnswer = (o: ReturnType<typeof step>, b: Uint8Array | undefined) => {
    if (o === "deadline") return { kind: "unreadable" as const, reason: PHONE_TIMEOUT_REASON };
    if (o === "unplug") return { kind: "unreadable" as const, reason: "device not found" };
    if (typeof o === "object") {
      const reason = o.exitCode === 127 ? "the phone has no sha256sum" : `sha256sum exited ${o.exitCode}`;
      return { kind: "unreadable" as const, reason };
    }
    if (!b) return { kind: "missing" as const };
    return { kind: "ok" as const, sha256: o === "wrong-digest" ? "f".repeat(64) : sha256Of(b) };
  };
  const isPartial = (p: string) => p.split("/").pop()?.startsWith(".portage-partial-") === true;

  const adb = {
    async statPhonePath(serial: string, path: string) {
      const o = step("stat", serial, path);
      if (o === "deadline") return { kind: "unreadable" as const, reason: PHONE_TIMEOUT_REASON };
      const b = phone.get(`${serial}:${path}`);
      if (b) return { kind: "file" as const, size: b.length };
      return folders.has(`${serial}:${path}`) ? { kind: "folder" as const } : { kind: "missing" as const };
    },
    async mkdirOne(serial: string, path: string) {
      const o = step("mkdir", serial, path);
      if (o !== "ok") return call(o);
      folders.add(`${serial}:${path}`);
      return { kind: "created" as const };
    },
    async sha256Phone(serial: string, path: string) {
      const kind = isPartial(path) ? "partial-hash" : serial === SRC ? "source-hash" : "final-hash";
      return hashAnswer(step(kind, serial, path), phone.get(`${serial}:${path}`));
    },
    async push(serial: string, local: string, remote: string) {
      const o = step("write", serial, remote, [local]);
      if (o !== "ok" && o !== "wrong-digest") return call(o);
      const b = new Uint8Array(readFileSync(local));
      phone.set(`${serial}:${remote}`, o === "wrong-digest" ? b.map((x) => x ^ 0xff) : b);
      return { kind: "ok" as const };
    },
    async syncPhone(serial: string) {
      const open = [...phone.keys()].some((k) => k.startsWith(`${serial}:`) && isPartial(k));
      return call(step(open ? "flush-1" : "flush-2", serial));
    },
    async renameOver(serial: string, from: string, to: string, replace: boolean) {
      const o = step("rename", serial, to, [from, String(replace)]);
      if (o !== "ok") return call(o);
      const b = phone.get(`${serial}:${from}`);
      if (!b || (!replace && phone.has(`${serial}:${to}`))) {
        return { kind: "failed" as const, exitCode: 1, reason: "the rename did not land" };
      }
      phone.set(`${serial}:${to}`, b);
      phone.delete(`${serial}:${from}`);
      return { kind: "ok" as const };
    },
    async removePhone(serial: string, path: string) {
      const kind = isPartial(path) ? "remove-partial" : serial === SRC ? "remove-source" : "remove-final";
      const o = step(kind, serial, path);
      if (o !== "ok") return call(o);
      phone.delete(`${serial}:${path}`);
      return { kind: "ok" as const };
    },
    async execOutStream(serial: string, path: string, signal?: AbortSignal) {
      const o = step("relay-read", serial, path);
      const bytes = phone.get(`${serial}:${path}`) ?? new Uint8Array(0);
      let ctrl!: ReadableStreamDefaultController<Uint8Array>;
      let exit!: (code: number) => void;
      const exited = new Promise<number>((resolve) => (exit = resolve));
      const stdout = new ReadableStream<Uint8Array>({ start: (c) => (ctrl = c) });
      const kill = () => {
        try {
          ctrl.close();
        } catch {
          /* already closed */
        }
        exit(137);
      };
      signal?.addEventListener("abort", kill, { once: true });
      if (signal?.aborted) kill();
      else if (o !== "byte-stall") {
        ctrl.enqueue(bytes);
        ctrl.close();
        exit(typeof o === "object" ? o.exitCode : 0);
      }
      return { stdout, exited, kill };
    },
    async shellStreamIn(serial: string, command: string) {
      const target = /cat > '(.*)'$/.exec(command)?.[1] ?? "";
      step("write", serial, target);
      const chunks: Uint8Array[] = [];
      let exit!: (code: number) => void;
      const exited = new Promise<number>((resolve) => (exit = resolve));
      const stdin = {
        write: (c: Uint8Array) => void chunks.push(c),
        end: async () => {
          phone.set(`${serial}:${target}`, new Uint8Array(Buffer.concat(chunks)));
          exit(0);
        },
      };
      return { stdin, exited, kill: () => exit(137) };
    },
  };

  const sourceOps = (kind: "drive" | "phone") => ({
    async stat(path: string) {
      if (kind === "drive") {
        try {
          return { kind: "file" as const, size: statSync(path).size };
        } catch {
          return { kind: "missing" as const };
        }
      }
      const b = phone.get(`${SRC}:${path}`);
      return b ? { kind: "file" as const, size: b.length } : { kind: "missing" as const };
    },
    async hash(path: string) {
      const o = step("expected-hash", kind === "drive" ? "ARCHIVE" : SRC, path);
      let bytes: Uint8Array | undefined;
      if (kind === "drive") {
        try {
          bytes = new Uint8Array(readFileSync(path));
        } catch {
          bytes = undefined;
        }
      } else bytes = phone.get(`${SRC}:${path}`);
      return hashAnswer(o, bytes);
    },
  });

  const planFile = (rowId: number, name: string, sourcePath: string, size: number): PlanFile => ({
    rowId,
    relative: name,
    sourcePath,
    targetPath: `/sdcard/Download/${name}`,
    size,
    mtime: 1,
    verdict: "copy",
    reason: null,
    relay: null,
    expectedSha256: null,
    replaces: null,
    foldersToCreate: [],
  });

  return Object.assign(world, {
    /** A real archive file, and the plan row for it. */
    driveFile(name = "a.mp4", size = 4096, fill = 0x41, rowId = 1): PlanFile {
      const path = join(archiveRoot, name);
      writeFileSync(path, new Uint8Array(size).fill(fill));
      return planFile(rowId, name, path, size);
    },
    /** A file on the source phone, and the plan row for it. */
    phoneFile(name = "a.mp4", size = 4096, fill = 0x41, rowId = 1): PlanFile {
      const path = `/sdcard/DCIM/${name}`;
      phone.set(`${SRC}:${path}`, new Uint8Array(size).fill(fill));
      return planFile(rowId, name, path, size);
    },
    partials: () => [...phone.keys()].filter((k) => k.startsWith(`${TGT}:`) && isPartial(k)),
    finalBytes: (f: PlanFile) => phone.get(`${TGT}:${f.targetPath}`),
    async ctx(source: "drive" | "phone", extra: Partial<FileContext> = {}): Promise<FileContext> {
      const { PhoneBreaker } = await import("../src/send/job.ts");
      let n = 0;
      return {
        adb: adb as unknown as FileContext["adb"],
        sourceOps: sourceOps(source),
        source: source === "drive" ? { kind: "drive" } : { kind: "phone", serial: SRC },
        targetSerial: TGT,
        archiveRoot,
        stateDir,
        relay: over.relay ?? "temp-file",
        move: over.move ?? false,
        signal: abort.signal,
        breaker: new PhoneBreaker(),
        stallMs: over.stallMs ?? 5_000,
        hostRoom: async () => ({ ok: true }),
        attached: async (serial: string) => adbState.get(serial) ?? "device",
        randomChars: () => String(++n).padStart(8, "0"),
        onBytes: () => {},
        now: () => Date.now(),
        ...extra,
      };
    },
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  });
}

/** A plan around `files`, with only the fields the job reads filled in meaningfully. */
export function jobPlan(files: PlanFile[], over: { move?: boolean; sendId?: string } = {}): SendPlan {
  const run = files.filter((f) => f.verdict === "copy" || f.verdict === "replace");
  return {
    sendId: over.sendId ?? "send-1",
    kind: over.move ? "phone-to-phone" : "drive-to-phone",
    createdAt: 0,
    expiresAt: 600_000,
    source: { kind: over.move ? "phone" : "drive", label: "src", folder: "/src", deviceId: null, walker: "scanner" },
    target: { deviceId: TGT, model: "Pixel", folder: "/sdcard/Download", freeBytes: null, totalBytes: null, headroomBytes: null },
    files,
    counts: { sourceFiles: files.length, toCopy: run.length, skipped: files.length - run.length, refused: 0, notReadable: 0 },
    bytesToWrite: run.reduce((n, f) => n + f.size, 0),
    bytesSkipped: 0,
    moveIncluded: over.move ?? false,
    replaceIncluded: false,
    confirmWord: over.move ? "move" : "copy",
    linkSpeed: "not read",
    leftoverPartials: [],
    folderCreates: [],
    warnings: [],
  };
}
