/**
 * Relays and the hash pump (design §3.4). A relay that moves no bytes for
 * `stallMs` is stalled (EH-5, D18).
 */

import { isAbsolute, join, relative, resolve } from "node:path";

import type { Adb } from "#lib/device/adb.ts";
import { quoteShellArg } from "#lib/util/spawn.ts";
import { diskSpaceAsync } from "#lib/util/fs.ts";
import { flushDeadlineMs } from "#lib/util/durable.ts";

import { rm } from "node:fs/promises";

import { judgeFreeSpace, type SpaceJudgement } from "./plan.ts";

export type RelayName = "stream" | "temp-file";

export interface RelayInput {
  sourceSerial: string;
  sourcePath: string;
  targetSerial: string;
  partialPath: string;
  expectedSize: number;
  stallMs: number;
  signal: AbortSignal;
  onBytes: (total: number) => void;
}

export interface RelayOutcome {
  kind: "copied" | "failed" | "stalled" | "cancelled";
  bytes: number;
  hostSha256: string | null;
  sourceExit: number | null;
  targetExit: number | null;
  reason: string | null;
}

/** Whole seconds of silence for the progress view, from 10 s on (R13.11). */
export function silenceSeconds(ms: number): number | null {
  return ms >= 10_000 ? Math.floor(ms / 1000) : null;
}

/** The stream relay only when S1 passed; the temporary file relay otherwise (D3). */
export function chooseRelay(s1Record: unknown): RelayName {
  const result = (s1Record as { verdict?: { result?: unknown } } | null)?.verdict?.result;
  return result === "pass" ? "stream" : "temp-file";
}

/** A stream copy counts only when every byte arrived and both exits are 0 (R8.6). */
export function countsAsCopied(
  outcome: Pick<RelayOutcome, "bytes" | "sourceExit" | "targetExit">,
  size: number,
): boolean {
  return outcome.bytes === size && outcome.sourceExit === 0 && outcome.targetExit === 0;
}

/** Fires `onStall` once when `stallMs` pass with no byte. The clock is injected for tests. */
export class StallWatchdog {
  private last: number;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private done = false;

  constructor(
    private readonly stallMs: number,
    private readonly onStall: () => void,
    private readonly now: () => number = Date.now,
  ) {
    this.last = now();
    this.arm();
  }

  /** Any byte moved resets the clock (R8.7). */
  touch(bytes: number): void {
    if (bytes <= 0 || this.done) return;
    this.last = this.now();
    this.arm();
  }

  /** Called by the timer, and by tests that drive the clock. */
  check(): void {
    if (this.done) return;
    if (this.silentForMs() >= this.stallMs) {
      this.stop();
      this.onStall();
    } else {
      this.arm();
    }
  }

  stop(): void {
    this.done = true;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  silentForMs(): number {
    return this.now() - this.last;
  }

  private arm(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    if (this.done) return;
    const left = Math.max(0, this.stallMs - this.silentForMs());
    this.timer = setTimeout(() => this.check(), left);
  }
}

/** True when `path` is `root` or lies under it. Lexical: the send never resolves links on the archive. */
export function isUnder(root: string, path: string): boolean {
  const rel = relative(resolve(root), resolve(path));
  return rel === "" || (rel !== ".." && !rel.startsWith("../") && !isAbsolute(rel));
}

/** A host temporary file is never on the archive (R8.5). `token` names it within the state dir. */
export function hostTempPathFor(
  stateDir: string,
  archiveRoot: string,
  token: string,
): { ok: true; path: string } | { ok: false; reason: string } {
  const path = join(stateDir, `send-${token}.part`);
  if (isUnder(archiveRoot, path)) return { ok: false, reason: "a host temporary file cannot be on the archive" };
  return { ok: true, path };
}

/** The path to list in the result when the host temporary file could not be removed (EH-10). */
export function settleHostTemp(path: string, removed: boolean): string | null {
  return removed ? null : path;
}

/**
 * The host needs room for every temporary file that can exist at once, so the
 * budget is the bytes in flight plus this file (D20, R8.3, R8.4).
 */
export async function checkHostRoom(input: {
  spawn: Parameters<typeof diskSpaceAsync>[0];
  dir: string;
  inFlightBytes: number;
  fileBytes: number;
  headroomFraction: number;
}): Promise<SpaceJudgement> {
  const space = await diskSpaceAsync(input.spawn, input.dir);
  if (!space) return { ok: false, reason: "the host free space could not be read", shortfall: 0 };
  const j = judgeFreeSpace({
    free: space.free,
    total: space.total,
    bytesToWrite: input.inFlightBytes + input.fileBytes,
    headroomFraction: input.headroomFraction,
  });
  if (j.ok) return j;
  return { ok: false, reason: "the host has no room for the temporary file", shortfall: j.shortfall };
}

export interface TempFileOutcome extends RelayOutcome {
  relay: "temp-file";
  hostTempLeftAt: string | null;
}

/**
 * exec-out cat into a host file, then push -Z to the partial, then remove the
 * host file (R8.2, R8.8). A silent source is killed and the file fails as stalled.
 */
export async function tempFileRelay(
  input: RelayInput & { hostTempPath: string },
  adb: Pick<Adb, "execOutStream" | "push">,
): Promise<TempFileOutcome> {
  const stream = await adb.execOutStream(input.sourceSerial, input.sourcePath, input.signal);
  let stalled = false;
  const watchdog = new StallWatchdog(input.stallMs, () => {
    stalled = true;
    stream.kill();
  });
  const hasher = new Bun.CryptoHasher("sha256");
  const sink = Bun.file(input.hostTempPath).writer();
  let bytes = 0;
  let sourceExit: number | null = null;
  let writeError: string | null = null;
  try {
    for await (const chunk of stream.stdout) {
      watchdog.touch(chunk.byteLength);
      hasher.update(chunk);
      sink.write(chunk);
      bytes += chunk.byteLength;
      input.onBytes(bytes);
    }
    sourceExit = await stream.exited;
    await sink.end();
  } catch (err) {
    writeError = `the host could not write the temporary file: ${String(err)}`;
  } finally {
    watchdog.stop();
  }

  const hostSha256 = hasher.digest("hex");
  let kind: RelayOutcome["kind"];
  let targetExit: number | null = null;
  let reason: string | null = null;
  if (stalled) {
    kind = "stalled";
    reason = "stalled: no bytes moved for 30 seconds";
  } else if (input.signal.aborted) {
    kind = "cancelled";
    reason = "cancelled during a relay";
  } else if (writeError !== null) {
    kind = "failed";
    reason = writeError;
  } else if (sourceExit !== 0 || bytes !== input.expectedSize) {
    kind = "failed";
    reason = `the source read moved ${bytes} of ${input.expectedSize} bytes (exit ${sourceExit})`;
  } else {
    // shortcut: push -Z reports no byte events, so the size rule bounds it, not the stall watchdog.
    const pushed = await adb.push(
      input.targetSerial,
      input.hostTempPath,
      input.partialPath,
      flushDeadlineMs(input.expectedSize),
      input.signal,
    );
    if (pushed.kind === "ok") {
      kind = "copied";
      targetExit = 0;
    } else {
      kind = "failed";
      if (pushed.kind === "failed") targetExit = pushed.exitCode;
      reason = pushed.kind === "timeout" ? `push timed out after ${pushed.deadlineMs} ms` : pushed.reason;
    }
  }

  let removed = true;
  try {
    await rm(input.hostTempPath, { force: true });
  } catch {
    removed = false;
  }
  return {
    kind,
    bytes,
    hostSha256,
    sourceExit,
    targetExit,
    reason,
    relay: "temp-file",
    hostTempLeftAt: settleHostTemp(input.hostTempPath, removed),
  };
}

export interface PumpOutcome {
  bytes: number;
  sha256: string;
}

/** Copies chunks to `sink`, hashing the same bytes. Each write resets the stall clock (R8.7). */
export async function pumpWithHash(
  source: ReadableStream<Uint8Array>,
  sink: { write(chunk: Uint8Array): unknown },
  watchdog: StallWatchdog,
  onBytes?: (total: number) => void,
): Promise<PumpOutcome> {
  const hasher = new Bun.CryptoHasher("sha256");
  let bytes = 0;
  for await (const chunk of source) {
    hasher.update(chunk);
    await sink.write(chunk);
    bytes += chunk.byteLength;
    watchdog.touch(chunk.byteLength);
    onBytes?.(bytes);
  }
  return { bytes, sha256: hasher.digest("hex") };
}

/**
 * exec-out cat on the source, pumped through the host, into `cat` on the target
 * (R8.1). The file counts as copied only through countsAsCopied (R8.6).
 */
export async function streamRelay(
  input: RelayInput,
  adb: Pick<Adb, "execOutStream" | "shellStreamIn">,
): Promise<RelayOutcome> {
  const source = await adb.execOutStream(input.sourceSerial, input.sourcePath, input.signal);
  const target = await adb.shellStreamIn(
    input.targetSerial,
    `cat > ${quoteShellArg(input.partialPath)}`,
    input.signal,
  );
  let stalled = false;
  const watchdog = new StallWatchdog(input.stallMs, () => {
    stalled = true;
    source.kill();
    target.kill();
  });
  let pumped: PumpOutcome | null = null;
  let writeError: string | null = null;
  try {
    pumped = await pumpWithHash(source.stdout, target.stdin, watchdog, input.onBytes);
    await target.stdin.end();
  } catch (err) {
    writeError = `the phone stopped taking bytes: ${String(err)}`;
    source.kill();
  } finally {
    watchdog.stop();
  }
  const sourceExit = await source.exited;
  const targetExit = await target.exited;
  const bytes = pumped?.bytes ?? 0;
  const base = { bytes, hostSha256: pumped?.sha256 ?? null, sourceExit, targetExit };

  if (stalled) {
    return { ...base, kind: "stalled", reason: `stalled: no bytes moved for ${input.stallMs / 1000} seconds` };
  }
  if (input.signal.aborted) {
    return { ...base, kind: "cancelled", reason: "cancelled during a relay" };
  }
  if (writeError !== null) {
    return { ...base, kind: "failed", reason: writeError };
  }
  if (countsAsCopied({ bytes, sourceExit, targetExit }, input.expectedSize)) {
    return { ...base, kind: "copied", reason: null };
  }
  return {
    ...base,
    kind: "failed",
    reason: `the stream moved ${bytes} of ${input.expectedSize} bytes (source exit ${sourceExit}, target exit ${targetExit})`,
  };
}
