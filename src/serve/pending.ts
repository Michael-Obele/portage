/**
 * The pending-action register: opaque keys the engine maps back to paths.
 *
 * A path to delete or move never comes from the caller (architecture.md, D29), so
 * a buggy renderer cannot build a delete set and a stale selection fails closed.
 */
import type { DupeReport } from "#lib/dedupe/types.ts";
import type { TrashDay } from "#lib/dedupe/trash.ts";
import type { PurgePlan } from "#lib/xfer/purge.ts";
import type { SendPlan } from "#lib/send/types.ts";

export type PendingKind = "dupes" | "purge" | "trash" | "send";

/** Ten minutes: long enough to read a confirm sheet, short enough to be stale. */
export const PENDING_TTL_MS = 10 * 60 * 1000;

export interface PendingEntry {
  /** Also the `scanId` / `planId` the caller must echo back as `confirm`. */
  id: string;
  kind: PendingKind;
  createdAt: number;
  expiresAt: number;
  /** key -> absolute path, both produced by the engine. Never a caller's string. */
  paths: Map<string, string>;
  /** key -> bytes, for the confirm sheet's per-key total. */
  sizes: Map<string, number>;
  /** Total bytes over every key in this record. */
  bytes: number;
  /** Where a move goes. Null for a purge, which deletes rather than moves. */
  trashDir: string | null;
  /** The destination root the keys were issued against. */
  destRoot: string;
  /** The engine object the dupes keys came from; apply re-validates against it. */
  report?: DupeReport;
  /** The engine object the purge keys came from. */
  plan?: PurgePlan;
  /**
   * The trash reading an empty call was issued against: `trash.empty` acts on the
   * day folders the engine listed, and refuses one that appeared after the look.
   */
  trashDays?: TrashDay[];
  /** Files sitting directly in the trash root — outside any day folder. */
  trashLoose?: string[];
  /** Sizes of the loose files, so a re-ask prices only the authorized ones. */
  trashLooseEntries?: Array<{ path: string; size: number }>;
  /**
   * The scope this reading authorized. Fixed at status time: a later fresh
   * reading may refresh the display, but never widen what a confirm can delete.
   */
  authorizedTrashDays?: string[];
  authorizedTrashLoose?: string[];
  /** The plan a send confirm starts. Removed when its job starts, so it runs once. */
  send?: SendPendingRecord;
}

export interface SendPendingRecord {
  plan: SendPlan;
  confirmed: boolean;
}

/** What `insert` needs — the id, `createdAt` and `expiresAt` are the register's. */
export type PendingDraft = Omit<PendingEntry, "id" | "createdAt" | "expiresAt">;

export class PendingRegister {
  private readonly entries = new Map<string, PendingEntry>();

  constructor(
    private readonly ttlMs: number = PENDING_TTL_MS,
    private readonly now: () => number = () => Date.now(),
    private readonly newId: () => string = () => globalThis.crypto.randomUUID(),
  ) {}

  /**
   * A backgrounded scan answers with its id before the work finishes, so the
   * start answer and the pending record must share it. The id is not a path.
   */
  insert(draft: PendingDraft, id?: string): PendingEntry {
    const createdAt = this.now();
    // Expired records are dropped here as well as in `get`, because a caller
    // that only ever inserts (a screen polling `trash.status`) would otherwise
    // grow this map for the life of the engine.
    this.evictExpired(createdAt);
    const entry: PendingEntry = {
      ...draft,
      id: id ?? this.newId(),
      createdAt,
      expiresAt: createdAt + this.ttlMs,
    };
    this.entries.set(entry.id, entry);
    return entry;
  }

  /**
   * Drop one record, never `clear()`: emptying the trash must not kill the
   * duplicate scan the person is still working through.
   */
  delete(id: string): boolean {
    return this.entries.delete(id);
  }

  private evictExpired(now: number): void {
    for (const [id, entry] of this.entries) {
      if (entry.expiresAt <= now) this.entries.delete(id);
    }
  }

  /**
   * Look one up. An expired record is dropped on sight and reported as absent —
   * a stale scan must fail closed, not act on paths nobody is looking at.
   */
  get(id: string): PendingEntry | null {
    const entry = this.entries.get(id);
    if (!entry) return null;
    if (entry.expiresAt <= this.now()) {
      this.entries.delete(id);
      return null;
    }
    return entry;
  }

  /** Every key in a record, in issue order. Empty when the record is gone. */
  keys(id: string): string[] {
    return [...(this.get(id)?.paths.keys() ?? [])];
  }

  /** Rows held, expired ones included until they are next looked up. */
  size(): number {
    return this.entries.size;
  }

  clear(): void {
    this.entries.clear();
  }
}
