/**
 * The moves this engine made into the trash, so they can be put back.
 *
 * The reason undo has to live here: a probe of the real drive found that
 * `applySelection` MOVES a file to `.portage/trash/<day>/` and keeps no record
 * of where it came from. The trash preserved the bytes (hash-verified), so the
 * information was never lost — only unrecorded.
 *
 * Keys, never paths, for the same reason as `pending`: the renderer asks to
 * restore `r7`, and the engine decides what that is. A buggy UI cannot name a
 * path to write to.
 *
 * In memory, for the life of the engine process, and capped. That is honest:
 * the app's own scan ids also die with the process, and the files themselves are
 * still in `.portage/trash/<day>/` for a manual move back. Persisting this would
 * add a second store beside the journal for a UI convenience.
 */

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
  /** The trash day folder it landed in (`2026-11-29`). */
  day: string;
  /** Seconds since epoch, so the screen can say "2 minutes ago". */
  at: number;
}

/** What a screen is told. No absolute path, and no drive root, travels outward. */
export type MoveSummary = Omit<MoveRecord, "from" | "to" | "root">;

/** How many moves are remembered. Enough for a session's tidying, bounded. */
export const MOVE_CAP = 200;

export class MoveRegister {
  private readonly records: MoveRecord[] = [];

  constructor(
    private readonly newKey: () => string = () => `r${crypto.randomUUID().slice(0, 8)}`,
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
      day: string;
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
      day: move.day,
      at: Math.round(now / 1000),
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
      .map(({ from: _from, to: _to, root: _root, ...rest }) => rest);
  }

  /** The full records, for an `empty` that has to forget what it deleted. */
  all(): readonly MoveRecord[] {
    return this.records;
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
