/**
 * The duplicate report's vocabulary. Nothing here deletes anything.
 * These are the shapes docs/dedupe.md describes; the review screen and `--json`
 * render the same objects, so a person and a script read one report.
 */

/** One file inside a group. */
export interface DupeMember {
  /** Absolute path on the drive. */
  path: string;
  /** Path relative to the root it was found under. Preserved on the move. */
  relative: string;
  size: number;
  /** Seconds since epoch, or null when the filesystem did not say. */
  mtime: number | null;
  /** sha256, or null when the file could not be read. */
  hash: string | null;
  /**
   * Advisory score with its reason, e.g. "best source", "higher resolution".
   * NEVER applied without the person choosing it.
   */
  score: string | null;
  scoreReason: string | null;
  /** The suggested keeper. Advisory, and never the only thing that decides. */
  keep: boolean;
  /**
   * A problem found while examining this file — today only "truncated".
   * §6 rule 11: a name match with a mismatched size can be an 89 MB fragment
   * wearing a 300 MB episode's name, so a truncated file is reported as a
   * problem and is never eligible to be the keeper.
   */
  suspicious: string | null;
}

export interface DupeGroup {
  id: number;
  /** 1 = byte-identical, 2 = same episode, 3 = same or similar name. */
  tier: 1 | 2 | 3;
  /** Why this group is suspected. Always shown; never left for the user to infer. */
  reason: string;
  /** `S01E07 "Frieren"` for tier 2, null for tier 1. */
  label: string | null;
  members: DupeMember[];
  /** Bytes that would be reclaimed by keeping exactly one member. */
  reclaimableBytes: number;
}

/**
 * What a scan compares. `identical` reads every byte; the other two read no file
 * content at all, and are the default because a whole drive is hours of hashing.
 */
export type ScanMode = "identical" | NameMode;

/** The two name-only modes: with and without the same-size requirement. */
export type NameMode = "name" | "name-and-size";

/** How close two names must be. Applies to `name` and `name-and-size`. */
export type MatchLevel = "exact" | "high" | "medium" | "loose";

/** Default for a scan asked for with no mode: strong signal, no file reads. */
export const DEFAULT_MODE: ScanMode = "name-and-size";
export const DEFAULT_LEVEL: MatchLevel = "high";

export interface DupeReport {
  groups: DupeGroup[];
  tier1Count: number;
  tier2Count: number;
  tier3Count?: number;
  /** What was compared, echoed so a report explains itself without context. */
  mode?: ScanMode;
  level?: MatchLevel;
  /** Files whose names were actually compared (name modes only). */
  comparedNames?: number;
  /** Bytes reclaimable if every group is resolved as suggested. */
  reclaimableBytes: number;
  scannedFiles: number;
  scannedBytes: number;
  /** Files that could not be parsed into an episode. Reported, never guessed. */
  unparsed: string[];
  /** Files flagged truncated. Reported as a problem, never as a duplicate. */
  truncated: string[];
  /**
   * Files the hasher could not read, so they were never compared — the difference
   * between "nothing repeats" and "nothing I could read repeats".
   */
  unreadableFiles?: number;
  /** True when the fuzzy name budget stopped early: near-misses may be missing. */
  fuzzyBudgetExhausted?: boolean;
  /**
   * How the scan was performed, so a screen can say when it was slow.
   * `via: "glob"` means the Rust scanner was missing and the built-in walker
   * ran: correct, and 40x slower on a FUSE mount. Optional only because a
   * hand-built report has no walk behind it; `scanDuplicates` always fills it.
   */
  io?: ScanIoSummary;
}

/** What walked the tree, and how long it took. */
export interface ScanIoSummary {
  via: "scanner" | "glob";
  elapsedMs: number;
  dirs: number;
  /** Unreadable paths the walker met, with the reason it recorded. */
  errors: Array<{ path: string; reason: string }>;
  errorCount: number;
  /** The deepest path the walker reached, and how many segments it had. */
  deepest: { relative: string; depth: number } | null;
  /** Directories the walker refused to descend. Never silent. */
  depthLimited: number;
  /** Why the fast path did not run, when it did not. */
  scannerError: string | null;
}

/** On-disk proof that a moved copy still had another file. `mtime` is advisory. */
export interface SurvivorEvidence {
  path: string;
  size: number;
  mtime: number | null;
}

/** Where a move went, so the answer can be printed and journalled. */
export interface AppliedMove {
  from: string;
  to: string;
  bytes: number;
  survivors?: SurvivorEvidence[];
}

export interface ApplyResult {
  moved: AppliedMove[];
  /** Every refusal, with the rule that refused it. Never a silent skip. */
  refused: Array<{ path: string; reason: string }>;
  bytesMoved: number;
}
