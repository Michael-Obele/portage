/**
 * Relays and the hash pump (design §3.4). A relay that moves no bytes for
 * `stallMs` is stalled (EH-5, D18).
 */

import { isAbsolute, join, relative, resolve } from "node:path";

import { diskSpaceAsync } from "#lib/util/fs.ts";

import { judgeFreeSpace, type SpaceJudgement } from "./plan.ts";

export type RelayName = "stream" | "temp-file";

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

/** A host temporary file is never on the archive (R8.5). `token` names it within the state dir. */
export function hostTempPathFor(
  stateDir: string,
  archiveRoot: string,
  token: string,
): { ok: true; path: string } | { ok: false; reason: string } {
  const path = join(stateDir, `send-${token}.part`);
  const rel = relative(resolve(archiveRoot), resolve(path));
  const onArchive = rel === "" || (rel !== ".." && !rel.startsWith("../") && !isAbsolute(rel));
  if (onArchive) return { ok: false, reason: "a host temporary file cannot be on the archive" };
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
