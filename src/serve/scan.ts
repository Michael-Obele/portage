/**
 * A duplicate scan as a STARTED job, not an awaited one.
 *
 * Two things forced this shape:
 *
 *  1. **The engine's command loop is sequential.** While a handler is awaited,
 *     no later line is read, so `dupes.cancel` could never be received. A scan
 *     that runs for minutes therefore LOOKS like a dead app, and a whole-drive
 *     hash used to be killed by the client's own timeout at ten minutes.
 *  2. **A rescan should be cheap.** The walk is the only part that touches the
 *     disk, and the same roots usually mean the same tree, so the last walk is
 *     kept and reused when the person changes the mode or the similarity bar.
 *     `refresh: true` (a fresh Scan press) throws it away.
 *
 * Cancellation is real: the signal reaches the scanner client, which SIGKILLs
 * the child (see `src/dedupe/scanner.ts`). Nothing .await is left running.
 */
import type { WalkOutcome } from "#lib/dedupe/scan-io.ts";

export interface ScanCancelResult {
  ok: boolean;
  effect: string;
}

interface ActiveScan {
  id: string;
  abort: AbortController;
  done: Promise<void>;
}

/** What a caller gets when a scan could not even start. */
export interface ScanRefusal {
  ok: false;
  reason: string;
  fix: string;
}

export class DupeScanController {
  private active: ActiveScan | null = null;
  private walk: { key: string; outcome: WalkOutcome } | null = null;
  /**
   * Bumped by every mutation. A walk that started before a bump describes a
   * drive that no longer exists, so it must not be cached when it lands.
   */
  private generation = 0;

  constructor(
    private readonly newId: () => string = () => globalThis.crypto.randomUUID(),
  ) {}

  /** The running scan's id, or null. */
  get scanId(): string | null {
    return this.active?.id ?? null;
  }

  get running(): boolean {
    return this.active !== null;
  }

  /**
   * Reserve an id and start `work` detached.
   *
   * Returns at once so the loop can read the next line. `work` must emit its
   * own terminal frame; this class never writes to the wire.
   */
  start(
    work: (id: string, signal: AbortSignal) => Promise<void>,
  ): { ok: true; scanId: string } | ScanRefusal {
    if (this.active !== null) {
      return {
        ok: false,
        reason: "a duplicate scan is already running",
        fix: "wait for it to finish, or send dupes.cancel — two scans would fight over one report",
      };
    }
    const id = this.newId();
    const abort = new AbortController();
    // The slot is installed BEFORE the work starts, and cleared by IDENTITY, so
    // a scan that finishes instantly cannot clear a successor's slot.
    const slot: ActiveScan = { id, abort, done: Promise.resolve() };
    this.active = slot;
    slot.done = work(id, abort.signal)
      // `work` owns the error frame; swallowing here only keeps the rejection
      // from ending the process.
      .catch(() => undefined)
      .finally(() => {
        if (this.active === slot) this.active = null;
      });
    return { ok: true, scanId: id };
  }

  /**
   * Stop the running scan.
   *
   * An id that is not the running one is refused rather than honoured: a
   * cancel aimed at a finished scan must not abort the next one.
   */
  cancel(scanId?: string): ScanCancelResult {
    const current = this.active;
    if (current === null) return { ok: false, effect: "no duplicate scan is running" };
    if (scanId !== undefined && scanId !== current.id) {
      return { ok: false, effect: "that scan is not the one running" };
    }
    current.abort.abort();
    return { ok: true, effect: "stopping the scan; the walker is killed on its next read" };
  }

  /** Abort on engine shutdown, so no child outlives the process. */
  dispose(): void {
    this.active?.abort.abort();
  }

  /** Await the running scan. Used by a clean shutdown and by tests. */
  async settle(): Promise<void> {
    await this.active?.done;
  }

  // --- the walk cache -------------------------------------------------------

  /** A walk for these roots, or null. Never stale-by-accident: see `refresh`. */
  cachedWalk(rootsKey: string): WalkOutcome | null {
    return this.walk !== null && this.walk.key === rootsKey ? this.walk.outcome : null;
  }

  /** The cache generation. Capture it BEFORE walking; pass it back to store. */
  get walkGeneration(): number {
    return this.generation;
  }

  /**
   * Remember a walk, unless the drive changed while it was running.
   *
   * `invalidate()` cannot cancel work already in flight, so the guard has to be
   * at the store: a walk that straddled a move or a restore would otherwise be
   * cached and reused by the next `refresh:false` compare.
   */
  rememberWalk(rootsKey: string, outcome: WalkOutcome, generation = this.generation): void {
    if (generation !== this.generation) return;
    this.walk = { key: rootsKey, outcome };
  }

  /**
   * Drop the cache because the drive changed under it.
   *
   * Called after anything that moves or deletes a file. A cached list that no
   * longer describes the drive is how a moved copy gets offered a second time.
   */
  invalidate(): void {
    this.walk = null;
    this.generation += 1;
  }
}

/** Stable key for a set of roots, order-independent. */
export function rootsKeyOf(roots: readonly string[]): string {
  return [...new Set(roots)].sort().join("\n");
}
