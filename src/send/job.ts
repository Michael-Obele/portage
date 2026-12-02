/**
 * One run of a send plan (design §2.3, §2.6, §3.3). Every phone call goes
 * through the job's own breaker, so a dead phone ends the send and never
 * touches the archive breaker (DD-2). Nothing here writes to the archive.
 */

import { posix } from "node:path";

import type { TransferLock } from "#lib/serve/transfer-lock.ts";
import { breakerFor, probe, statDrive } from "#lib/util/probe.ts";
import { sha256File } from "#lib/util/hash.ts";

import { NO_SHA256_REASON, PHONE_TIMEOUT_REASON, type Adb } from "#lib/device/adb.ts";
import { flushDeadlineMs } from "#lib/util/durable.ts";
import type { SendRecord } from "./record.ts";
import { EWMA_ALPHA, honestEta } from "#lib/serve/view.svelte.ts";

import {
  hostTempPathFor,
  isUnder,
  streamRelay,
  tempFileRelay,
  type RelayName,
  type RelayOutcome,
} from "./relay.ts";
import type { SpaceJudgement } from "./plan.ts";
import type {
  FileResult,
  FinalState,
  PhoneCall,
  PhoneHash,
  PlanFile,
  PlanVerdict,
  SendOutcome,
  SendPlan,
  SendRunState,
} from "./types.ts";

/** True when every hash was read and all are the same (R9.2 to R9.4). Exit codes are not an input. */
export function verifyHashes(hashes: readonly (string | null)[]): boolean {
  const first = hashes[0];
  return first != null && hashes.every((h) => h === first);
}

export type HashOutcome =
  | { kind: "match" }
  | { kind: "content differs"; reason: string }
  | { kind: "could not be read"; side: "source" | "target"; reason: string };

function unreadable(side: "source" | "target", h: PhoneHash): HashOutcome | null {
  if (h.kind === "ok") return null;
  const why = h.kind === "unreadable" ? `: ${h.reason}` : "";
  return { kind: "could not be read", side, reason: `could not be read on the ${side}${why}` };
}

/**
 * A timeout or a missing reading is never "content differs" (EH-2, EH-27).
 * `sourceLabel` names the compared side in the message: "archive" or "source".
 */
export function classifyHashOutcome(
  source: PhoneHash,
  target: PhoneHash,
  sourceLabel: "archive" | "source" = "source",
): HashOutcome {
  const bad = unreadable("source", source) ?? unreadable("target", target);
  if (bad) return bad;
  if (source.kind !== "ok" || target.kind !== "ok") return { kind: "match" };
  if (source.sha256 === target.sha256) return { kind: "match" };
  return {
    kind: "content differs",
    reason: `content differs: phone ${target.sha256.slice(0, 12)}, ${sourceLabel} ${source.sha256.slice(0, 12)}`,
  };
}

const PARTIAL_PREFIX = ".portage-partial-";
const PARTIAL_SUFFIX = ".part";
/** Prefix, 8 random characters, a dash, and the suffix: 31 bytes (EH-22). */
const PARTIAL_OVERHEAD = PARTIAL_PREFIX.length + 8 + 1 + PARTIAL_SUFFIX.length;
const NAME_MAX_BYTES = 255;

// shortcut: 8 base-36 characters are random, not tracked, so a repeat across starts is
// about 1 in 2.8e12 per pair. Upgrade when a name must be provably unique.
function randomEight(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(bytes, (b) => (b % 36).toString(36)).join("");
}

/** `.portage-partial-<8>-<basename>.part`, or null when it would pass 255 bytes (DD-4, EH-22). */
export function nextPartialName(
  basename: string,
  randomChars: () => string = randomEight,
): string | null {
  if (new TextEncoder().encode(basename).length + PARTIAL_OVERHEAD > NAME_MAX_BYTES) return null;
  return `${PARTIAL_PREFIX}${randomChars()}-${basename}${PARTIAL_SUFFIX}`;
}

export const ARCHIVE_STOPPED =
  "the archive drive could not be read, so the send stopped. Restart the engine after the drive answers again";

export const PHONE_BREAKER_LIMIT = 3;
export const PHONE_BREAKER_STOPPED = "phone could not be read: three calls in a row timed out";

/** A phone answer that hit its deadline. Both typed shapes of adb.ts count. */
export function isPhoneTimeout(result: { kind: string; reason?: string }): boolean {
  return result.kind === "timeout" || (result.kind === "unreadable" && result.reason === PHONE_TIMEOUT_REASON);
}

/** Three phone deadlines in a row end the job; any other answer resets the count (EH-3, D25). */
export class PhoneBreaker {
  private streak = 0;
  tripped = false;

  allows(): boolean {
    return !this.tripped;
  }

  note(outcome: "timeout" | "other"): void {
    this.streak = outcome === "timeout" ? this.streak + 1 : 0;
    if (this.streak >= PHONE_BREAKER_LIMIT) this.tripped = true;
  }

  /** Runs `call` unless tripped, and books its answer. After a trip no call starts. */
  async run<T extends { kind: string; reason?: string }>(
    call: () => Promise<T>,
  ): Promise<T | { kind: "refused"; reason: string }> {
    if (this.tripped) return { kind: "refused", reason: PHONE_BREAKER_STOPPED };
    const result = await call();
    this.note(isPhoneTimeout(result) ? "timeout" : "other");
    return result;
  }
}

/** Reads the source side of a copy: the archive for a drive send, the source phone otherwise. */
export interface SourceOps {
  stat(
    path: string,
    signal: AbortSignal,
  ): Promise<
    | { kind: "file"; size: number }
    | { kind: "missing" }
    | { kind: "unreadable"; reason: string }
  >;
  hash(path: string, size: number, signal: AbortSignal): Promise<PhoneHash>;
}

export type JobPhone = Pick<
  Adb,
  | "statPhonePath"
  | "mkdirOne"
  | "sha256Phone"
  | "push"
  | "syncPhone"
  | "renameOver"
  | "removePhone"
  | "execOutStream"
  | "shellStreamIn"
>;

export interface FileContext {
  adb: JobPhone;
  sourceOps: SourceOps;
  source: { kind: "drive" } | { kind: "phone"; serial: string };
  targetSerial: string;
  archiveRoot: string;
  stateDir: string;
  relay: RelayName;
  /** Move chosen and confirmed. Only a phone source can move (R8.10). */
  move: boolean;
  signal: AbortSignal;
  breaker: PhoneBreaker;
  stallMs: number;
  hostRoom: (fileBytes: number) => Promise<SpaceJudgement>;
  randomChars?: () => string;
  onBytes: (total: number) => void;
  onPhase?: (phase: NonNullable<SendRunState["current"]>["phase"]) => void;
  /** The adb state of a serial: "device" when ready (EH-6). */
  attached?: (serial: string) => Promise<string>;
  /** Free bytes on a phone folder's volume, read with `df` (R13.8). Used for a move only. */
  freeBytes?: (serial: string, path: string) => Promise<number | null>;
  /** True once the archive breaker has tripped (EH-4). */
  archiveStopped?: () => boolean;
  now: () => number;
}

/** One quick phone call: a stat, a rename, a remove (design §2.3). */
const CALL_MS = 3_000;

function blank(file: PlanFile): FileResult {
  return {
    rowId: file.rowId,
    state: "not-started",
    reason: null,
    relay: "none",
    writeMethod: "none",
    bytesMoved: 0,
    expectedSha256: null,
    targetSha256: null,
    hostSha256: null,
    finalSha256Fresh: null,
    sourceSha256Fresh: null,
    flushFirst: "not-run",
    flushSecond: "not-run",
    flushOutcome: "not-run",
    partialPath: null,
    partialRemoved: null,
    hostTempPath: null,
    hostTempRemoved: null,
    replacedOld: file.replaces && { size: file.replaces.oldSize, sha256: file.replaces.oldSha256 },
    foldersCreated: [],
    startedAt: null,
    finishedAt: null,
  };
}

function describeCall(call: PhoneCall | { kind: "refused"; reason: string }, what: string): string {
  if (call.kind === "timeout") return `${what} timed out after ${call.deadlineMs} ms`;
  if (call.kind === "ok") return `${what} finished`;
  return call.reason;
}

/** A partial counts as removed only when the removal and its check both returned ok (EH-9). */
export function cleanupPartial(
  path: string,
  removeResult: PhoneCall | { kind: "refused"; reason: string },
): { removed: boolean; leftover: string | null } {
  return removeResult.kind === "ok"
    ? { removed: true, leftover: null }
    : { removed: false, leftover: path };
}

/** Partials this run could not confirm removed, by path (R10.8, R13.7). */
export function leftoverPartials(files: readonly FileResult[]): string[] {
  return files.flatMap((f) =>
    f.partialRemoved === false && f.partialPath !== null ? [f.partialPath] : [],
  );
}

const FINAL_STATES: readonly FinalState[] = [
  "verified-done",
  "replaced",
  "skipped-already-there",
  "skipped-different-file",
  "refused",
  "could-not-read-source",
  "could-not-read-target",
  "missing-since-plan",
  "failed",
  "cancelled",
  "not-started",
  "copied-source-kept",
  "in-place-not-confirmed",
];

/** The state a planned file holds before the job touches it; only copy and replace are run. */
export function stateForVerdict(verdict: PlanVerdict): FinalState {
  switch (verdict) {
    case "copy":
    case "replace":
      return "not-started";
    case "skip-already-there":
      return "skipped-already-there";
    case "skip-different-file":
      return "skipped-different-file";
    // R13.4 has no zero-byte state, so it is reported as refused with its reason.
    case "skip-zero-bytes":
    case "refuse":
      return "refused";
    default:
      return verdict;
  }
}

/** One count per final state. A file with no final state is a bug, not a zero (R13.4). */
export function countOutcomes(
  files: readonly Pick<FileResult, "state">[],
): Record<FinalState, number> {
  const counts = Object.fromEntries(FINAL_STATES.map((s) => [s, 0])) as Record<FinalState, number>;
  for (const f of files) {
    if (!FINAL_STATES.includes(f.state)) throw new Error("a planned file has no final state");
    counts[f.state] += 1;
  }
  return counts;
}

export type FlushJudgement =
  | { ok: true; flush: "flushed" }
  | { ok: false; flush: "failed" | "timeout"; reason: string };

/** Flush 1 failing fails the file (EH-7). Flush 2 failing leaves it in place, unconfirmed (EH-8). */
export function judgeFlush(
  step: 1 | 2,
  call: PhoneCall | { kind: "refused"; reason: string },
): FlushJudgement {
  if (call.kind === "ok") return { ok: true, flush: "flushed" };
  const flush = call.kind === "timeout" ? "timeout" : "failed";
  if (step === 2) return { ok: false, flush, reason: "in place, not confirmed flushed" };
  return { ok: false, flush, reason: `flush before the rename ${flush === "timeout" ? "timed out" : "failed"}` };
}

/** The archive is read-only to a send (R6.7, D1). Runs before every write, rename, and remove. */
export function assertNotArchive(path: string, archiveRoot: string): void {
  if (isUnder(archiveRoot, path)) throw new Error(`refused: ${path} is on the archive`);
}

/** EH-2: nothing can be verified on a phone without `sha256sum`, so the send stops. */
export const NO_HASH_TOOL = "sha256sum is not on this phone, so nothing here can be verified";

/** The per-file order of design §2.3, steps 1 to 9. */
export async function runFileSteps(file: PlanFile, ctx: FileContext): Promise<FileResult> {
  const r = blank(file);
  r.startedAt = ctx.now();
  let renamed = false;
  const end = (state: FinalState, reason: string | null): FileResult => {
    // Before the rename every stop after a cancel is a cancel, whatever the killed call reported (R11.3).
    const cancelled = !renamed && ctx.signal.aborted;
    r.state = cancelled ? "cancelled" : state;
    r.reason = cancelled && reason !== "cancelled during a relay" ? "cancelled before the rename" : reason;
    r.finishedAt = ctx.now();
    return r;
  };
  const phone = <T extends { kind: string; reason?: string }>(call: () => Promise<T>) =>
    ctx.breaker.run(call);
  const deadline = flushDeadlineMs(file.size);
  const replace = file.verdict === "replace";
  const label = ctx.source.kind === "drive" ? "archive" : "source";

  // 1. Partial name and size check.
  const name = nextPartialName(posix.basename(file.targetPath), ctx.randomChars);
  if (name === null) return end("failed", "name too long for the phone");
  const partial = posix.join(posix.dirname(file.targetPath), name);
  const stat = await ctx.sourceOps.stat(file.sourcePath, ctx.signal);
  if (stat.kind === "missing") return end("missing-since-plan", "missing since the plan");
  if (stat.kind === "unreadable") {
    return end("could-not-read-source", `could not be read on the source: ${stat.reason}`);
  }
  if (stat.size !== file.size) return end("failed", "changed since the plan");

  try {
    for (const p of [partial, file.targetPath, ...file.foldersToCreate]) assertNotArchive(p, ctx.archiveRoot);
  } catch (err) {
    return end("failed", (err as Error).message);
  }

  // 2. Folders, one level at a time.
  for (const folder of file.foldersToCreate) {
    const seen = await phone(() => ctx.adb.statPhonePath(ctx.targetSerial, folder, CALL_MS));
    if (seen.kind === "folder") continue;
    if (seen.kind === "missing") {
      const made = await phone(() => ctx.adb.mkdirOne(ctx.targetSerial, folder, CALL_MS));
      if (made.kind === "created") r.foldersCreated.push(folder);
      if (made.kind === "created" || made.kind === "exists") continue;
      return end("failed", `could not create ${folder} on the phone`);
    }
    if (seen.kind === "unreadable") {
      return end("could-not-read-target", `could not be read on the target: ${seen.reason}`);
    }
    return end("failed", seen.kind === "refused" ? seen.reason : "a file is at this path");
  }

  // 3. The expected hash, read now from the source.
  ctx.onPhase?.("hash-source");
  const expected = await ctx.sourceOps.hash(file.sourcePath, file.size, ctx.signal);
  if (expected.kind === "missing") return end("missing-since-plan", "missing since the plan");
  if (expected.kind === "unreadable") {
    const noTool = expected.reason === NO_SHA256_REASON;
    return end("could-not-read-source", noTool ? NO_HASH_TOOL : `could not be read on the source: ${expected.reason}`);
  }
  if (file.expectedSha256 !== null && file.expectedSha256 !== expected.sha256) {
    return end("failed", "changed since the plan");
  }
  r.expectedSha256 = expected.sha256;

  // Only this run's own partial is ever removed (R10.11).
  const removePartial = async () => {
    const gone = await phone(() => ctx.adb.removePhone(ctx.targetSerial, partial, CALL_MS));
    r.partialRemoved = cleanupPartial(partial, gone).removed;
  };

  if (ctx.signal.aborted) return end("cancelled", null);

  // 4. Write the partial.
  ctx.onPhase?.("write");
  r.partialPath = partial;
  const wrote = await writePartial(file, partial, name, ctx, r);
  if (wrote !== null) {
    await removePartial();
    return end(wrote.state, wrote.reason);
  }

  if (ctx.signal.aborted) {
    await removePartial();
    return end("cancelled", null);
  }

  // 5. Hash the partial on the target, before any flush (DD-5).
  ctx.onPhase?.("hash-target");
  const read = await phone(() =>
    ctx.adb.sha256Phone(ctx.targetSerial, partial, deadline, ctx.signal),
  );
  const target: PhoneHash = read.kind === "refused" ? { kind: "unreadable", reason: read.reason } : read;
  const verdict = classifyHashOutcome(expected, target, label);
  if (verdict.kind !== "match") {
    await removePartial();
    const state = verdict.kind === "content differs" ? "failed" : "could-not-read-target";
    const noTool = target.kind === "unreadable" && target.reason === NO_SHA256_REASON;
    return end(state, noTool ? NO_HASH_TOOL : verdict.reason);
  }
  r.targetSha256 = target.kind === "ok" ? target.sha256 : null;
  const compared = [expected.sha256, r.targetSha256, ...(r.hostSha256 === null ? [] : [r.hostSha256])];
  if (!verifyHashes(compared)) {
    await removePartial();
    return end("failed", "content differs: the bytes that passed the host differ from the source");
  }

  if (ctx.signal.aborted) {
    await removePartial();
    return end("cancelled", null);
  }

  // 6. Flush 1.
  ctx.onPhase?.("flush-1");
  const first = await phone(() => ctx.adb.syncPhone(ctx.targetSerial, deadline, ctx.signal));
  const flushed = judgeFlush(1, first);
  r.flushFirst = flushed.flush;
  if (!flushed.ok) {
    await removePartial();
    return end("failed", flushed.reason);
  }

  if (ctx.signal.aborted) {
    await removePartial();
    return end("cancelled", null);
  }

  // 7. Rename, then the adapter's own check.
  ctx.onPhase?.("rename");
  const moved = await phone(() =>
    ctx.adb.renameOver(ctx.targetSerial, partial, file.targetPath, replace, CALL_MS),
  );
  if (moved.kind !== "ok") {
    await removePartial();
    return end("failed", describeCall(moved, "the rename"));
  }
  r.partialPath = null;
  renamed = true;

  // 8. Flush 2. It is never killed: a cancel waits for it (R11.4).
  ctx.onPhase?.("flush-2");
  const second = await phone(() => ctx.adb.syncPhone(ctx.targetSerial, deadline));
  const settled = judgeFlush(2, second);
  r.flushSecond = settled.flush;
  if (!settled.ok) {
    r.flushOutcome = "not-flushed";
    return end("in-place-not-confirmed", settled.reason);
  }

  // 9. Done.
  r.flushOutcome = "flushed";
  const done = replace ? "replaced" : "verified-done";
  if (!ctx.move || ctx.source.kind !== "phone") return end(done, null);

  // 10 and 11. Move only: both fresh hashes must match, then the source goes (R8.11, D22).
  const keep = (why: string) => end("copied-source-kept", `copied, source kept: ${why}`);
  const sourceSerial = ctx.source.serial;
  if (ctx.signal.aborted) return keep("cancelled before the source was removed");
  ctx.onPhase?.("hash-final");
  const final = await phone(() => ctx.adb.sha256Phone(ctx.targetSerial, file.targetPath, deadline));
  const fresh = await phone(() => ctx.adb.sha256Phone(sourceSerial, file.sourcePath, deadline));
  r.finalSha256Fresh = final.kind === "ok" ? final.sha256 : null;
  r.sourceSha256Fresh = fresh.kind === "ok" ? fresh.sha256 : null;
  if (r.finalSha256Fresh === null) return keep("the copy could not be read again");
  if (r.sourceSha256Fresh === null) return keep("the source could not be read again");
  if (!verifyHashes([expected.sha256, r.finalSha256Fresh, r.sourceSha256Fresh])) {
    return keep("the copy or the source changed after it was verified");
  }
  if (ctx.signal.aborted) return keep("cancelled before the source was removed");
  try {
    assertNotArchive(file.sourcePath, ctx.archiveRoot);
  } catch (err) {
    return keep((err as Error).message);
  }
  ctx.onPhase?.("remove-source");
  const removed = await phone(() => ctx.adb.removePhone(sourceSerial, file.sourcePath, CALL_MS));
  if (removed.kind !== "ok") return keep(describeCall(removed, "the removal"));
  return end(done, "moved: source removed");
}

/** Step 4. Returns null on success, or the state and reason to fail the file with. */
async function writePartial(
  file: PlanFile,
  partial: string,
  partialName: string,
  ctx: FileContext,
  r: FileResult,
): Promise<{ state: FinalState; reason: string } | null> {
  const deadline = flushDeadlineMs(file.size);
  if (ctx.source.kind === "drive") {
    r.relay = "push";
    r.writeMethod = "push";
    const pushed = await ctx.breaker.run(() =>
      ctx.adb.push(ctx.targetSerial, file.sourcePath, partial, deadline, ctx.signal),
    );
    if (pushed.kind !== "ok") return { state: "failed", reason: describeCall(pushed, "the push") };
    r.bytesMoved = file.size;
    return null;
  }
  const input = {
    sourceSerial: ctx.source.serial,
    sourcePath: file.sourcePath,
    targetSerial: ctx.targetSerial,
    partialPath: partial,
    expectedSize: file.size,
    stallMs: ctx.stallMs,
    signal: ctx.signal,
    onBytes: ctx.onBytes,
  };
  let out: RelayOutcome;
  if (ctx.relay === "stream") {
    r.relay = "stream";
    r.writeMethod = "stream";
    out = await streamRelay(input, ctx.adb);
  } else {
    r.relay = "temp-file";
    r.writeMethod = "temp-file-push";
    const room = await ctx.hostRoom(file.size);
    if (!room.ok) return { state: "failed", reason: room.reason };
    // The partial's 8 random characters make the host file name unique too.
    const temp = hostTempPathFor(ctx.stateDir, ctx.archiveRoot, partialName.slice(17, 25));
    if (!temp.ok) return { state: "failed", reason: temp.reason };
    r.hostTempPath = temp.path;
    const done = await tempFileRelay({ ...input, hostTempPath: temp.path }, ctx.adb);
    r.hostTempRemoved = done.hostTempLeftAt === null;
    out = done;
  }
  r.hostSha256 = out.hostSha256;
  r.bytesMoved = out.bytes;
  if (out.kind === "copied") return null;
  return {
    state: out.kind === "cancelled" ? "cancelled" : "failed",
    reason: out.reason ?? "the relay failed",
  };
}

/** One file at a time per phone. The `jobs` setting and the link speed are not read in v1 (OI-3, R11.11). */
export function effectiveInFlight(_requested: number, _linkMbps: number | null): 1 {
  return 1;
}

/** The transfer sink's rate maths (src/serve/sink.ts), kept in step with it on purpose (C31). */
export class RateMeter {
  samples = 0;
  instantBps: number | null = null;
  averageBps: number | null = null;
  smoothedBps = 0;
  private lastAt = 0;
  private lastBytes = 0;

  constructor(private readonly startedAt: number) {}

  tick(bytesDone: number, now: number): void {
    const avg = bytesDone / (Math.max(1, now - this.startedAt) / 1000);
    this.averageBps = avg;
    const windowMs = now - this.lastAt;
    if (windowMs < 200) return;
    const instant = Math.max(0, ((bytesDone - this.lastBytes) / windowMs) * 1000);
    const rate = this.instantBps ?? 0;
    this.instantBps = rate > 0 ? EWMA_ALPHA * instant + (1 - EWMA_ALPHA) * rate : instant;
    this.smoothedBps =
      this.smoothedBps > 0 ? EWMA_ALPHA * avg + (1 - EWMA_ALPHA) * this.smoothedBps : avg;
    this.samples += 1;
    this.lastAt = now;
    this.lastBytes = bytesDone;
  }
}

export interface SendProgress
  extends Omit<SendRunState, "state" | "instantBps" | "averageBps" | "timeLeftSeconds"> {
  cancelling: boolean;
  meter: Pick<RateMeter, "samples" | "instantBps" | "averageBps" | "smoothedBps">;
}

/** Builds the run state. The time left comes from the transfer screen's own `honestEta` (R13.3). */
export function runStateFor(p: SendProgress): SendRunState {
  const { cancelling, meter, ...rest } = p;
  return {
    ...rest,
    state: cancelling ? "cancelling" : "running",
    instantBps: meter.samples === 0 ? null : meter.instantBps,
    averageBps: meter.averageBps,
    timeLeftSeconds: honestEta(p.bytesDone, p.bytesTotal, meter.smoothedBps, meter.samples),
  };
}

export interface SendSink {
  run(state: SendRunState): void;
  result(outcome: SendOutcome): void;
  notice(level: "info" | "warn" | "error", message: string): void;
}

export interface CancelEffect {
  ok: boolean;
  effect: string;
}

/** Everything a file needs except what the job owns: the cancel signal, byte reports, and move. */
export type JobContext = Omit<FileContext, "signal" | "onBytes" | "move">;

/** One run of a plan: files in order, one at a time (DD-8). */
export class SendJob {
  private readonly abort = new AbortController();
  private cancelRequested = false;
  private done = false;
  private meter: RateMeter;
  private results: FileResult[] = [];
  private doneBytes = 0;
  private current: SendProgress["current"] = null;
  private lastEmit = 0;
  private stop: { reason: string; refused: boolean } | null = null;

  constructor(
    private readonly plan: SendPlan,
    private readonly base: JobContext,
    private readonly sink: SendSink,
    private readonly opts: { recordPath: string; onFile?: (result: FileResult) => void },
  ) {
    this.meter = new RateMeter(base.now());
  }

  get finished(): boolean {
    return this.done;
  }

  /** Returns at once. The file in progress finishes or removes itself (R11.2). */
  cancel(): CancelEffect {
    if (this.done) return { ok: false, effect: "no send is running with that id" };
    this.cancelRequested = true;
    this.abort.abort();
    return { ok: true, effect: "cancelling: the file in progress will finish its flush or be removed" };
  }

  async run(): Promise<SendOutcome> {
    const { plan, base } = this;
    const startedAt = base.now();
    const results = this.results;
    const moveFrom = plan.moveIncluded && base.source.kind === "phone" ? base.source.serial : null;
    const freeAt = async () =>
      moveFrom === null ? null : ((await base.freeBytes?.(moveFrom, plan.source.folder)) ?? null);
    const freeBefore = await freeAt();
    try {
      for (const file of plan.files) {
        if (file.verdict !== "copy" && file.verdict !== "replace") {
          results.push(settled(file, stateForVerdict(file.verdict), file.reason));
          this.opts.onFile?.(results[results.length - 1] as FileResult);
        } else if (this.cancelRequested || this.stop) {
          results.push(settled(file, "not-started", this.stop?.reason ?? "cancelled before it started"));
          this.opts.onFile?.(results[results.length - 1] as FileResult);
        } else {
          const result = await this.runOne(file);
          results.push(result);
          this.stop = await this.stopAfter(result);
          this.opts.onFile?.(result);
          this.doneBytes += result.bytesMoved;
          this.current = null;
          this.emit(true);
        }
      }
    } finally {
      this.done = true;
    }
    const outcome: SendOutcome = {
      sendId: plan.sendId,
      state: this.cancelRequested ? "cancelled" : this.stop?.refused ? "refused" : "finished",
      startedAt,
      finishedAt: base.now(),
      files: results,
      counts: countOutcomes(results),
      folderCreates: results.flatMap((f) => f.foldersCreated),
      leftoverPartials: leftoverPartials(results),
      hostTempRemaining: results.flatMap((f) =>
        f.hostTempRemoved === false && f.hostTempPath !== null ? [f.hostTempPath] : [],
      ),
      freeBefore,
      freeAfter: await freeAt(),
      recordPath: this.opts.recordPath,
      refusal: this.stop?.refused ? { reason: this.stop.reason, fix: "use a phone that has sha256sum" } : null,
    };
    this.sink.result(outcome);
    return outcome;
  }

  /** About 10 Hz, latest wins (DD-10); `force` skips the throttle at file boundaries. */
  private emit(force: boolean): void {
    const now = this.base.now();
    if (!force && now - this.lastEmit < 100) return;
    this.lastEmit = now;
    const bytesDone = this.doneBytes + (this.current?.bytesDone ?? 0);
    this.meter.tick(bytesDone, now);
    const n = (states: readonly FinalState[]) =>
      this.results.filter((f) => states.includes(f.state)).length;
    this.sink.run(
      runStateFor({
        sendId: this.plan.sendId,
        cancelling: this.cancelRequested,
        current: this.current,
        filesDone: this.results.length,
        filesTotal: this.plan.files.length,
        failed: n(FAILED),
        skipped: n(["skipped-already-there", "skipped-different-file"]),
        refused: n(["refused"]),
        notReadable: n(NOT_READ),
        cancelled: n(["cancelled"]),
        bytesDone,
        bytesTotal: this.plan.bytesToWrite,
        meter: this.meter,
      }),
    );
  }

  /** Why the job must not start another file, or null (EH-2, EH-3, EH-4, EH-6). */
  private async stopAfter(result: FileResult): Promise<SendJob["stop"]> {
    const { base } = this;
    if (result.reason === NO_HASH_TOOL) return { reason: NO_HASH_TOOL, refused: true };
    if (!["verified-done", "replaced"].includes(result.state)) {
      const serials = [base.targetSerial, ...(base.source.kind === "phone" ? [base.source.serial] : [])];
      for (const serial of serials) {
        const state = (await base.attached?.(serial)) ?? "device";
        if (state === "device") continue;
        const fix = state === "unauthorized" ? ": accept the USB debugging prompt on the phone" : "";
        result.reason = `phone not attached (${state})${fix}`;
        return { reason: result.reason, refused: false };
      }
    }
    if (base.breaker.tripped) return { reason: PHONE_BREAKER_STOPPED, refused: true };
    if (base.archiveStopped?.()) return { reason: ARCHIVE_STOPPED, refused: true };
    return null;
  }

  /** A throw inside a file fails that file, never the job. */
  private async runOne(file: PlanFile): Promise<FileResult> {
    const ctx: FileContext = {
      ...this.base,
      signal: this.abort.signal,
      move: this.plan.moveIncluded && this.base.source.kind === "phone",
      onBytes: (bytes) => {
        if (this.current) this.current.bytesDone = bytes;
        this.emit(false);
      },
      onPhase: (phase) => {
        if (this.current) this.current.phase = phase;
        this.emit(false);
      },
    };
    this.current = {
      rowId: file.rowId,
      path: file.targetPath,
      phase: "hash-source",
      relay: this.base.source.kind === "drive" ? "push" : this.base.relay,
      bytesDone: 0,
      bytesTotal: file.size,
      // shortcut: the relay's silence is not surfaced yet, so no "stalled N s" (R13.11).
      stalledSeconds: null,
    };
    this.emit(true);
    try {
      return await runFileSteps(file, ctx);
    } catch (err) {
      const r = settled(file, "failed", err instanceof Error ? err.message : String(err));
      return r;
    }
  }
}

const FAILED: readonly FinalState[] = ["failed", "copied-source-kept", "in-place-not-confirmed"];
const NOT_READ: readonly FinalState[] = ["could-not-read-source", "could-not-read-target", "missing-since-plan"];

/** A file the job did not run, or could not start. */
function settled(file: PlanFile, state: FinalState, reason: string | null): FileResult {
  return { ...blank(file), state, reason };
}

/** Archive reads go through the drive probe, so the archive breaker counts them (R6.3, R6.10). */
export function driveSourceOps(archiveRoot: string): SourceOps & { stopped: () => boolean } {
  return {
    stopped: () => breakerFor(archiveRoot).tripped,
    async stat(path) {
      const seen = await statDrive(archiveRoot, path);
      if (seen.kind === "ok") {
        return seen.value.isFile
          ? { kind: "file", size: seen.value.size }
          : { kind: "unreadable", reason: "not a regular file" };
      }
      if (seen.kind === "missing") return { kind: "missing" };
      return { kind: "unreadable", reason: seen.message };
    },
    async hash(path, size) {
      const seen = await probe(archiveRoot, "hash", () => sha256File(path), flushDeadlineMs(size));
      if (seen.kind === "missing") return { kind: "missing" };
      if (seen.kind === "unreadable") return { kind: "unreadable", reason: seen.message };
      if (seen.value === null) return { kind: "unreadable", reason: "the file could not be read" };
      return { kind: "ok", sha256: seen.value };
    },
  };
}

/** The source phone's side of a phone-to-phone copy. */
export function phoneSourceOps(adb: Pick<Adb, "statPhonePath" | "sha256Phone">, serial: string): SourceOps {
  return {
    async stat(path) {
      const seen = await adb.statPhonePath(serial, path, CALL_MS);
      if (seen.kind === "file") return seen;
      if (seen.kind === "missing") return seen;
      return { kind: "unreadable", reason: seen.kind === "unreadable" ? seen.reason : "not a regular file" };
    },
    hash: (path, size, signal) => adb.sha256Phone(serial, path, flushDeadlineMs(size), signal),
  };
}

export interface SendJobHandle {
  readonly sendId: string;
  /** Resolves after cleanup, with the lease released. */
  readonly settled: Promise<SendOutcome>;
  cancel(): CancelEffect;
}

export interface StartDeps {
  base: JobContext;
  lock: TransferLock;
  record: SendRecord;
  recordPath: string;
}

function dbBool(v: boolean | null): number | null {
  return v === null ? null : v ? 1 : 0;
}

/**
 * Takes the transfer lock, writes the record rows, and runs the job in the background.
 * The lease is released in a `finally`, whatever the job does (R5.7, D21).
 */
export function startSendJob(
  plan: SendPlan,
  deps: StartDeps,
  sink: SendSink,
): SendJobHandle | { refused: string; fix: string } {
  const lease = deps.lock.acquire("send");
  if ("refused" in lease) {
    return { refused: `a ${lease.holder} is running`, fix: "wait for it to finish" };
  }
  const { record, base } = deps;
  try {
    record.insertJob({
      send_id: plan.sendId,
      kind: plan.kind,
      source_kind: plan.source.kind,
      source_label: plan.source.label,
      source_device_id: plan.source.deviceId,
      target_device_id: plan.target.deviceId,
      target_folder: plan.target.folder,
      walker: plan.source.walker,
      replace_included: plan.replaceIncluded ? 1 : 0,
      move_included: plan.moveIncluded ? 1 : 0,
      files_planned: plan.files.length,
      bytes_planned: plan.bytesToWrite,
      state: "running",
      refusal: null,
      reason: null,
      started_at: base.now(),
      finished_at: null,
      folders_created: "[]",
      leftover_partials: "[]",
      host_temp_remaining: "[]",
      relays: JSON.stringify([base.source.kind === "drive" ? "push" : base.relay]),
    });
    for (const f of plan.files) {
      record.insertFile({
        send_id: plan.sendId,
        row_id: f.rowId,
        source_path: f.sourcePath,
        target_path: f.targetPath,
        size: f.size,
        expected_sha256: f.expectedSha256,
        target_sha256: null,
        host_sha256: null,
        relay: "none",
        write_method: "none",
        state: "not-started",
        reason: null,
        bytes_moved: 0,
        partial_path: null,
        partial_removed: null,
        host_temp_path: null,
        host_temp_removed: null,
        old_size: f.replaces?.oldSize ?? null,
        old_sha256: f.replaces?.oldSha256 ?? null,
        started_at: null,
        finished_at: null,
      });
    }
  } catch (err) {
    lease.release();
    return { refused: err instanceof Error ? err.message : String(err), fix: "check that the state directory is writable" };
  }

  const job = new SendJob(plan, base, sink, {
    recordPath: deps.recordPath,
    onFile: (r) =>
      record.updateFile(plan.sendId, r.rowId, {
        state: r.state,
        reason: r.reason,
        bytes_moved: r.bytesMoved,
        expected_sha256: r.expectedSha256,
        target_sha256: r.targetSha256,
        host_sha256: r.hostSha256,
        write_method: r.writeMethod,
        partial_removed: dbBool(r.partialRemoved),
        host_temp_removed: dbBool(r.hostTempRemoved),
        started_at: r.startedAt,
        finished_at: r.finishedAt,
      }),
  });
  const settled = (async () => {
    try {
      const outcome = await job.run();
      record.finishJob(plan.sendId, {
        state: outcome.state,
        finished_at: outcome.finishedAt,
        reason: outcome.refusal?.reason ?? null,
        refusal: outcome.refusal?.reason ?? null,
      });
      return outcome;
    } finally {
      lease.release();
    }
  })();
  return { sendId: plan.sendId, settled, cancel: () => job.cancel() };
}
