/**
 * Read-only planning (design §3.2). The judge functions are pure. `buildSendPlan`
 * only reads the archive and the phone, and never writes either.
 */

import { posix } from "node:path";

import type { Adb } from "#lib/device/adb.ts";
import type { ScanIo, WalkOutcome } from "#lib/dedupe/scan-io.ts";
import { ALWAYS_EXCLUDED_DIRS } from "#lib/config/schema.ts";
import { isReadOnlyMount } from "#lib/index/recovery.ts";
import { type MountState, readMount } from "#lib/util/fs.ts";
import type { SpawnFn } from "#lib/util/spawn.ts";
import { looksInFlight, matchesExclude } from "#lib/scan/scan.ts";

import type {
  PhoneEntry,
  PlanCounts,
  PlanFile,
  PlanVerdict,
  SendPlan,
  SendPlanResult,
  SendRequest,
} from "./types.ts";

/** Bytes a partial name adds to the basename (DD-4). */
const PARTIAL_OVERHEAD = 31;
const MAX_NAME_BYTES = 255;
/** Phone roots the send may read or write (OI-2). */
const PHONE_ROOTS = ["/sdcard", "/storage/emulated/0"];
const INVALID_NAME = /[\u0000-\u001f\u007f\ufffd]/;

export type Refusal = { ok: false; reason: string };
export type Judged = { ok: true } | Refusal;

/** Archive admission (R6.1, R6.2, EH-17). An unreadable mount is never "not mounted". */
export function judgeArchiveMount(
  state: MountState,
  root: string,
  folder: string,
): Judged {
  if (state.kind === "unreadable") {
    return { ok: false, reason: "the mount could not be read" };
  }
  if (state.kind === "not-mounted") {
    return { ok: false, reason: "the archive drive is not mounted" };
  }
  if (state.target === "/") {
    return { ok: false, reason: "the archive is on the root filesystem" };
  }
  if (isReadOnlyMount(state.options)) {
    return { ok: false, reason: `the archive is mounted read-only: ${root}` };
  }
  const segs = folder.split("/");
  if (folder.startsWith("/") || segs.includes("..")) {
    return { ok: false, reason: `folder is outside the archive: ${folder}` };
  }
  if (segs.includes(".portage")) {
    return { ok: false, reason: "folder is inside the .portage state folder" };
  }
  return { ok: true };
}

export type SpaceJudgement =
  | { ok: true }
  | { ok: false; reason: string; shortfall: number };

/** Free space against the bytes to write plus the headroom (R7.13, R7.14, D20). */
export function judgeFreeSpace(input: {
  free: number | null;
  total: number | null;
  bytesToWrite: number;
  headroomFraction: number;
}): SpaceJudgement {
  if (input.free === null || input.total === null) {
    return { ok: false, reason: "free space could not be read", shortfall: 0 };
  }
  const usable =
    input.free - Math.ceil(input.total * input.headroomFraction);
  if (input.bytesToWrite > usable) {
    const shortfall = input.bytesToWrite - usable;
    return {
      ok: false,
      reason: `the phone needs ${shortfall} more bytes`,
      shortfall,
    };
  }
  return { ok: true };
}

export interface PhoneIdentity {
  id: string;
  serial: string;
  model: string;
  state: string;
  serialno: string;
}

export interface DeviceRequest {
  kind: "drive-to-phone" | "phone-to-phone";
  sourceDeviceId: string | null;
  targetDeviceId: string;
}

export type DeviceJudgement =
  | { ok: true; target: PhoneIdentity | null }
  | { ok: false; reason: string };

/** Phone identity and choice (R5.1 to R5.6, EH-16). */
export function judgeDevices(
  request: DeviceRequest,
  phones: PhoneIdentity[],
): DeviceJudgement {
  for (const phone of phones) {
    const twin = phones.find(
      (other) =>
        other !== phone &&
        (other.id === phone.id || other.serial === phone.serial),
    );
    if (twin) {
      return {
        ok: false,
        reason: `two phones share the serial ${phone.serial}, so neither can be named safely`,
      };
    }
  }
  if (request.kind === "drive-to-phone" && request.targetDeviceId === "") {
    return { ok: true, target: null };
  }
  const target = phones.find((p) => p.id === request.targetDeviceId);
  if (!target) {
    return { ok: false, reason: "no phone with that id is connected" };
  }
  if (target.state !== "device") {
    const name = `${target.model} (serial ${target.serial})`;
    const fix =
      target.state === "unauthorized"
        ? ": accept the USB debugging prompt on the phone"
        : "";
    return {
      ok: false,
      reason: `phone not attached (state: ${target.state}) for ${name}${fix}`,
    };
  }
  if (target.serialno === "") {
    return {
      ok: false,
      reason: `this phone did not report its serial number, so it cannot be named safely: ${target.model}`,
    };
  }
  if (request.kind === "phone-to-phone") {
    const ready = phones.filter((p) => p.state === "device" && p.serialno !== "");
    if (ready.length !== 2) {
      return {
        ok: false,
        reason: "a phone-to-phone send needs exactly two ready phones",
      };
    }
    if (request.sourceDeviceId === null) {
      return { ok: false, reason: "a phone-to-phone send needs a source phone" };
    }
    if (request.sourceDeviceId === request.targetDeviceId) {
      return { ok: false, reason: "the source and the target are the same phone" };
    }
  }
  return { ok: true, target };
}

/** Target path: the target folder, the source folder's name (OI-7), then the relative path. */
export function targetPathFor(
  targetFolder: string,
  sourceName: string,
  relative: string,
): string {
  return `${targetFolder}/${sourceName}/${relative}`;
}

/** Folders missing between `path` and the nearest existing ancestor, shallowest first (DD-6). */
export function missingFolderChain(
  path: string,
  existing: ReadonlySet<string>,
): string[] {
  const chain: string[] = [];
  let current = path;
  while (!existing.has(current) && current !== "/" && current !== "") {
    chain.unshift(current);
    current = posix.dirname(current);
  }
  return chain;
}

export type TargetFact =
  | { kind: "missing" }
  | { kind: "folder" }
  | { kind: "unreadable" }
  | { kind: "file"; size: number };

export interface PlanFileInput {
  sourceSize: number;
  target: TargetFact;
  replace: boolean;
  /** Called only for a same-size file pair (R7.5, R7.7). */
  hashes: () => { source: string; target: string };
}

export interface PlanFileJudgement {
  verdict: PlanVerdict;
  reason: string | null;
  replaces: { oldSize: number; oldSha256: string | null } | null;
}

/** One file's verdict against its target (R7.5 to R7.7, R7.11, EH-30). */
export function judgePlanFile(input: PlanFileInput): PlanFileJudgement {
  const t = input.target;
  if (t.kind === "missing") {
    return { verdict: "copy", reason: null, replaces: null };
  }
  if (t.kind === "folder") {
    return { verdict: "refuse", reason: "a folder is at this path", replaces: null };
  }
  if (t.kind === "unreadable") {
    return {
      verdict: "could-not-read-target",
      reason: "the target could not be read",
      replaces: null,
    };
  }
  const differing = (oldSha256: string | null): PlanFileJudgement =>
    input.replace
      ? { verdict: "replace", reason: null, replaces: { oldSize: t.size, oldSha256 } }
      : {
          verdict: "skip-different-file",
          reason: "different file at this path",
          replaces: null,
        };
  if (t.size !== input.sourceSize) return differing(null);
  const h = input.hashes();
  if (h.source === h.target) {
    return { verdict: "skip-already-there", reason: "already there", replaces: null };
  }
  return differing(h.target);
}

export type SourceStat =
  | { kind: "file"; size: number }
  | { kind: "missing" }
  | { kind: "folder" }
  | { kind: "unreadable"; reason: string };

/** Source queue rule (R6.5, R6.6, R8.13, EH-23). Stats before any hash. */
export function judgeSourceFile(
  stat: SourceStat,
  plannedSize: number,
): { verdict: PlanVerdict; reason: string | null } {
  if (stat.kind === "missing") {
    return { verdict: "missing-since-plan", reason: "missing since the plan" };
  }
  if (stat.kind === "folder" || stat.kind === "unreadable") {
    return { verdict: "could-not-read-source", reason: "the source could not be read" };
  }
  if (stat.size !== plannedSize) {
    return { verdict: "refuse", reason: "changed since the plan" };
  }
  return { verdict: "copy", reason: null };
}

export interface NameVerdict {
  name: string;
  action: "keep" | "skip" | "refuse";
  reason: string | null;
}

/** Names keep their bytes (D27). Case collisions and long names are refused, never renamed. */
export function nameVerdict(names: string[]): NameVerdict[] {
  const enc = new TextEncoder();
  const first = names.map((name): NameVerdict => {
    if (INVALID_NAME.test(name)) {
      const reason = name.includes("\ufffd")
        ? "name is not valid text, so it is skipped"
        : "name has a control character, so it is skipped";
      return { name, action: "skip", reason };
    }
    if (enc.encode(name).length + PARTIAL_OVERHEAD > MAX_NAME_BYTES) {
      return { name, action: "refuse", reason: "name too long for the phone" };
    }
    return { name, action: "keep", reason: null };
  });
  const lowered = first
    .filter((v) => v.action === "keep")
    .map((v) => v.name.toLowerCase());
  return first.map((v) => {
    if (v.action !== "keep") return v;
    const collides =
      lowered.filter((l) => l === v.name.toLowerCase()).length > 1;
    return collides
      ? { ...v, action: "refuse", reason: "differs from another name only in case" }
      : v;
  });
}

/** Skip rule for a phone source file (R8.15, OI-10). Reads the scan's suffix list. */
export function judgeSourcePhoneFile(
  file: { path: string; size: number; mtime: number },
  nowMs: number,
  quietSeconds: number,
): { skip: boolean; reason: string | null } {
  if (file.size === 0) return { skip: true, reason: "zero bytes" };
  if (looksInFlight(file.path)) {
    return { skip: true, reason: "filename marks it as an unfinished download" };
  }
  if (nowMs / 1000 - file.mtime < quietSeconds) {
    return { skip: true, reason: "modified too recently" };
  }
  return { skip: false, reason: null };
}

/** The request's own rules (R8.10, OI-2, OI-9). A single file is accepted (OI-8). */
export function judgeRequest(request: SendRequest): Judged {
  if (request.source.kind === "drive") {
    const segs = request.source.folder.split("/");
    if (request.move) {
      return { ok: false, reason: "move is only offered for phone sources" };
    }
    if (segs.includes("..") || request.source.folder.startsWith("/")) {
      return { ok: false, reason: "the drive folder must be inside the archive" };
    }
    return { ok: true };
  }
  const phoneFolder = request.source.folder.replace(/\/+$/, "");
  const segs = phoneFolder.split("/");
  if (segs.includes("..") || segs.slice(1).includes("")) {
    return { ok: false, reason: "the phone path has an empty or .. segment" };
  }
  const inRoot = PHONE_ROOTS.some(
    (root) => phoneFolder === root || phoneFolder.startsWith(`${root}/`),
  );
  if (!inRoot) {
    return { ok: false, reason: "the phone path is outside the allowed folders" };
  }
  if (ALWAYS_EXCLUDED_DIRS.some((dir) => matchesExclude(phoneFolder, dir))) {
    return { ok: false, reason: "the phone path is on the never-scan list" };
  }
  return { ok: true };
}

/** Archive and phone probes (R6.3, transfer-durability R2.2). */
const PROBE_MS = 3_000;
// shortcut: one fixed deadline for each phone hash, not the size rule of transfer-durability R1.12, upgrade when that rule lands.
const HASH_MS = 120_000;
/** The pending register keeps a plan for ten minutes (design §2.2). */
const PLAN_TTL_MS = 10 * 60_000;
const PARTIAL_NAME = /^\.portage-partial-.{8}-.*\.part$/;

/** Phone calls the planner makes. A structural subset, so tests can pass a fake. */
export type PlanPhone = Pick<
  Adb,
  "statPhonePath" | "listPhoneStrict" | "freeBytesAt" | "sha256Phone"
>;

export interface SendDeps {
  adb: PlanPhone;
  spawn: SpawnFn;
  scanIo: ScanIo;
  /** Phones connected now, for the device checks (R5.1 to R5.6). */
  phones: PhoneIdentity[];
  archiveRoot: string;
  headroomFraction: number;
  now: () => number;
  newId: () => string;
}

type CountKey = "toCopy" | "skipped" | "refused" | "notReadable";

function countKey(verdict: PlanVerdict): CountKey {
  if (verdict === "copy" || verdict === "replace") return "toCopy";
  if (verdict === "refuse") return "refused";
  if (
    verdict === "could-not-read-source" ||
    verdict === "could-not-read-target" ||
    verdict === "missing-since-plan"
  ) {
    return "notReadable";
  }
  return "skipped";
}

/** Builds the plan for a drive-to-phone send. Refuses when a probe cannot be read (R6.1 to R6.4, R7.3, R7.13). */
export async function buildSendPlan(
  request: SendRequest,
  deps: SendDeps,
): Promise<SendPlanResult> {
  const judged = judgeRequest(request);
  if (!judged.ok) return { ok: false, reason: judged.reason };
  if (request.source.kind !== "drive") {
    return { ok: false, reason: "phone-to-phone plans are not built yet" };
  }
  const devices = judgeDevices(
    {
      kind: "drive-to-phone",
      sourceDeviceId: null,
      targetDeviceId: request.target.deviceId,
    },
    deps.phones,
  );
  if (!devices.ok) return { ok: false, reason: devices.reason };
  if (!devices.target) return { ok: false, reason: "choose a target phone" };
  const target = devices.target;

  const mount = judgeArchiveMount(
    await readMount(deps.spawn, deps.archiveRoot, PROBE_MS),
    deps.archiveRoot,
    request.source.folder,
  );
  if (!mount.ok) return { ok: false, reason: mount.reason };

  const serial = target.serial;
  const folder = request.target.folder;
  const targetStat = await deps.adb.statPhonePath(serial, folder, PROBE_MS);
  if (targetStat.kind !== "folder") {
    const reason =
      targetStat.kind === "missing"
        ? "the target folder does not exist on the phone"
        : targetStat.kind === "unreadable"
          ? "the target folder could not be read"
          : "the target path is not a folder";
    return { ok: false, reason };
  }

  let walked: WalkOutcome;
  try {
    walked = await deps.scanIo.walk([`${deps.archiveRoot}/${request.source.folder}`], {
      minSize: 0,
      timeoutMs: PROBE_MS,
    });
  } catch (err) {
    return {
      ok: false,
      reason: `the archive folder could not be read: ${(err as Error).message}`,
    };
  }

  const sourceName = posix.basename(request.source.folder);
  const dest = `${folder}/${sourceName}`;
  const entries = new Map<string, PhoneEntry>();
  const folders = new Set<string>([folder]);
  let listed = true;
  const destStat = await deps.adb.statPhonePath(serial, dest, PROBE_MS);
  if (destStat.kind === "folder") {
    const listing = await deps.adb.listPhoneStrict(serial, dest, "tree", PROBE_MS);
    if (listing.kind === "ok" && !listing.truncated) {
      for (const entry of listing.entries) {
        entries.set(entry.path, entry);
        if (entry.kind === "folder") folders.add(entry.path);
      }
    } else {
      listed = false;
    }
  } else if (destStat.kind !== "missing") {
    listed = false;
  }

  const rows = walked.candidates.map((c) => ({
    c,
    targetPath: targetPathFor(folder, sourceName, c.relative),
  }));
  const factOf = (path: string): TargetFact => {
    if (!listed) return { kind: "unreadable" };
    const entry = entries.get(path);
    if (!entry) return { kind: "missing" };
    return entry.kind === "folder" ? { kind: "folder" } : { kind: "file", size: entry.size };
  };

  // Hash only same-path, same-size pairs, on both sides (R7.5, R7.7).
  const needHash = rows.filter(({ c, targetPath }) => {
    const fact = factOf(targetPath);
    return c.size > 0 && fact.kind === "file" && fact.size === c.size;
  });
  const sourceDigests = await deps.scanIo.digests(
    needHash.map((r) => r.c),
    "full",
  );
  const pairs = new Map<string, { source: string; target: string } | "source-unreadable" | "target-unreadable">();
  for (const { c, targetPath } of needHash) {
    const source = sourceDigests.get(c.path) ?? null;
    if (source === null) {
      pairs.set(targetPath, "source-unreadable");
      continue;
    }
    const hash = await deps.adb.sha256Phone(serial, targetPath, HASH_MS);
    pairs.set(
      targetPath,
      hash.kind === "ok" ? { source, target: hash.sha256 } : "target-unreadable",
    );
  }

  const files: PlanFile[] = rows.map(({ c, targetPath }, index) => {
    const pair = pairs.get(targetPath);
    let verdict: PlanVerdict;
    let reason: string | null = null;
    let replaces: PlanFile["replaces"] = null;
    let expectedSha256: string | null = null;
    if (c.size === 0) {
      verdict = "skip-zero-bytes";
      reason = "zero bytes";
    } else if (pair === "source-unreadable") {
      verdict = "could-not-read-source";
      reason = "the source could not be read";
    } else if (pair === "target-unreadable") {
      verdict = "could-not-read-target";
      reason = "the target could not be read on the phone";
    } else {
      const hashes = typeof pair === "object" ? pair : { source: "", target: "" };
      const result = judgePlanFile({
        sourceSize: c.size,
        target: factOf(targetPath),
        replace: request.replace,
        hashes: () => hashes,
      });
      verdict = result.verdict;
      reason = result.reason;
      replaces = result.replaces;
      if (typeof pair === "object") expectedSha256 = pair.source;
    }
    const copying = verdict === "copy" || verdict === "replace";
    return {
      rowId: index + 1,
      relative: c.relative,
      sourcePath: c.path,
      targetPath,
      size: c.size,
      mtime: c.mtime,
      verdict,
      reason,
      relay: copying ? "push" : null,
      expectedSha256,
      replaces,
      foldersToCreate: copying
        ? missingFolderChain(posix.dirname(targetPath), folders)
        : [],
    };
  });

  const counts: PlanCounts = { sourceFiles: files.length, toCopy: 0, skipped: 0, refused: 0, notReadable: 0 };
  for (const f of files) counts[countKey(f.verdict)] += 1;
  const bytesToWrite = files
    .filter((f) => countKey(f.verdict) === "toCopy")
    .reduce((n, f) => n + f.size, 0);
  const bytesSkipped = files
    .filter((f) => countKey(f.verdict) === "skipped")
    .reduce((n, f) => n + f.size, 0);

  const free = await deps.adb.freeBytesAt(serial, folder, PROBE_MS);
  const space = judgeFreeSpace({
    free: free?.free ?? null,
    total: free?.total ?? null,
    bytesToWrite,
    headroomFraction: deps.headroomFraction,
  });
  if (!space.ok || !free) {
    return { ok: false, reason: space.ok ? "free space could not be read" : space.reason };
  }

  const replaced = files.some((f) => f.verdict === "replace");
  const now = deps.now();
  const plan: SendPlan = {
    sendId: deps.newId(),
    kind: "drive-to-phone",
    createdAt: now,
    expiresAt: now + PLAN_TTL_MS,
    source: {
      kind: "drive",
      label: request.source.folder,
      folder: request.source.folder,
      deviceId: null,
      walker: walked.via,
    },
    target: {
      deviceId: target.id,
      model: target.model,
      folder,
      freeBytes: free.free,
      totalBytes: free.total,
      headroomBytes: Math.ceil(free.total * deps.headroomFraction),
    },
    files,
    counts,
    bytesToWrite,
    bytesSkipped,
    moveIncluded: false,
    replaceIncluded: replaced,
    confirmWord: replaced ? "replace" : "copy",
    linkSpeed: "not read",
    leftoverPartials: [...entries.values()]
      .filter((e) => e.kind === "file" && PARTIAL_NAME.test(posix.basename(e.path)))
      .map((e) => e.path),
    folderCreates: [...new Set(files.flatMap((f) => f.foldersToCreate))],
    warnings: walked.errors.map((e) => `${e.path}: ${e.reason}`),
  };
  return { ok: true, plan };
}
