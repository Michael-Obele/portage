/**
 * The moves this engine made into the trash, so they can be put back.
 *
 * Keys, never paths: the renderer names `r7` and the engine resolves it. Capped
 * in memory; records also persist beside the trash, so a restart keeps them.
 */

import type { SurvivorEvidence } from "#lib/dedupe/types.ts";

/** One file this engine moved into the trash. */
export interface MoveRecord {
  /** Opaque, stable for the record's life. Names no path. */
  key: string;
  /** Where the file came from, and where it must go back to. */
  from: string;
  /** Where it sits in the trash right now. */
  to: string;
  /** Display text: the path relative to the drive root, so a row reads well. */
  relative: string;
  /** The file's own name, for a row that must not wrap mid-name. */
  name: string;
  size: number;
  /** The drive this move belongs to, so one drive's rows never show on another. */
  root: string;
  /** Boundary that proved the survivor; checked again before any deletion. */
  sourceRoot: string;
  /** The trash day folder it landed in (`2026-11-29`). */
  day: string;
  /** Seconds since epoch, so the screen can say "2 minutes ago". */
  at: number;
  /** Why the move was safe; re-checked on disk before the trash is emptied. */
  survivors?: SurvivorEvidence[];
}

/** What a screen is told. No absolute path, and no drive root, travels outward. */
export type MoveSummary = Omit<
  MoveRecord,
  "from" | "to" | "root" | "sourceRoot" | "survivors"
>;

/** How many moves are remembered. Enough for a session's tidying, bounded. */
export const MOVE_CAP = 200;

/** Bound evidence per move so the capped register cannot grow without a drive. */
export const SURVIVOR_CAP = 8;

export class MoveRegister {
  private readonly records: MoveRecord[] = [];

  constructor(
    private readonly newKey: () => string = () =>
      `r${crypto.randomUUID().slice(0, 8)}`,
    private readonly cap: number = MOVE_CAP,
  ) {}

  /**
   * Remember one completed move.
   *
   * Called only after the file is really in the trash: a record for a move that
   * was refused would offer to "restore" a file that never left.
   */
  add(
    move: {
      from: string;
      to: string;
      relative: string;
      name: string;
      size: number;
      root: string;
      sourceRoot: string;
      day: string;
      survivors?: SurvivorEvidence[];
    },
    now: number = Date.now(),
  ): MoveRecord {
    const record: MoveRecord = {
      key: this.newKey(),
      from: move.from,
      to: move.to,
      relative: move.relative,
      name: move.name,
      size: move.size,
      root: move.root,
      sourceRoot: move.sourceRoot,
      day: move.day,
      at: Math.round(now / 1000),
      ...(move.survivors && move.survivors.length > 0
        ? { survivors: move.survivors.slice(0, SURVIVOR_CAP) }
        : {}),
    };
    // Newest first, so the row a person just caused is at the top.
    this.records.unshift(record);
    if (this.records.length > this.cap) this.records.length = this.cap;
    return record;
  }

  /** Newest first. `root` keeps one drive's rows off another drive's panel. */
  list(root?: string): MoveSummary[] {
    return this.records
      .filter((record) => root === undefined || record.root === root)
      .map(
        ({
          from: _from,
          to: _to,
          root: _root,
          sourceRoot: _sourceRoot,
          survivors: _survivors,
          ...rest
        }) => rest,
      );
  }

  snapshot(): readonly MoveRecord[] {
    return [...this.records];
  }

  /** Merge records read back from disk, newest first, capped like `add`. */
  load(records: readonly MoveRecord[]): void {
    const seen = new Set(this.records.map((record) => record.key));
    for (const record of records) {
      if (seen.has(record.key)) continue;
      seen.add(record.key);
      this.records.push(record);
    }
    this.records.length = Math.min(this.records.length, this.cap);
  }

  get(key: string): MoveRecord | null {
    return this.records.find((record) => record.key === key) ?? null;
  }

  forget(key: string): void {
    const at = this.records.findIndex((record) => record.key === key);
    if (at >= 0) this.records.splice(at, 1);
  }

  get size(): number {
    return this.records.length;
  }

  clear(): void {
    this.records.length = 0;
  }
}
