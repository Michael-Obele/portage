/**
 * The duplicate engine.
 * `scanDuplicates` is strictly read-only; `applySelection` is the only mover,
 * and it moves to trash after validation, never deletes. Every §6 rule in
 * docs/dedupe.md is enforced here in code, with a test for each.
 */
import { lstat, stat } from "node:fs/promises";

import { ALWAYS_EXCLUDED_DIRS } from "#lib/config/schema.ts";
import {
  ensureDirTracked,
  moveFile,
  type ExecPath,
} from "#lib/util/durable.ts";
import { statSafe } from "#lib/util/fs.ts";
import { probe, resolvesInside, statDrive } from "#lib/util/probe.ts";
import {
  dirname,
  localDayKey,
  normPath,
  relativePath,
  resolveInside,
} from "#lib/util/paths.ts";

import {
  findByteIdentical,
  suggestKeeper,
  type Candidate,
} from "#lib/dedupe/tier1.ts";
import {
  RESOLUTION_RANK,
  isMediaCandidate,
  resolutionFrom,
} from "#lib/dedupe/naming.ts";
import { findSameEpisode } from "#lib/dedupe/tier2.ts";
import { findSimilarNames } from "#lib/dedupe/similar.ts";
import {
  defaultScanIo,
  resilientScanIo,
  type ScanIo,
  type WalkOutcome,
} from "#lib/dedupe/scan-io.ts";
import {
  DEFAULT_LEVEL,
  DEFAULT_MODE,
  type ApplyResult,
  type DupeGroup,
  type DupeMember,
  type DupeReport,
  type MatchLevel,
  type ScanMode,
  type SurvivorEvidence,
} from "#lib/dedupe/types.ts";

export interface ScanOptions {
  /** Every root the report should span. `config.roots` plus `dest_root`. */
  roots: string[];
  /**
   * What to compare. Defaults to `name-and-size`, which reads no file content.
   * `identical` is the old hashing path and stays available on purpose.
   */
  mode?: ScanMode;
  /** Similarity bar for the name modes. */
  level?: MatchLevel;
  /** LEGACY: `tier` predates `mode`. When set, it selects the hashing path. */
  tier?: 1 | 2;
  /** Default true. `--no-auto` turns it off, but it never deletes anything. */
  suggest?: boolean;
  onProgress?: (message: string) => void;
  /**
   * How to reach the filesystem. Defaults to the Rust scanner when one is
   * installed, and the built-in walker otherwise. Injectable so a test can drive
   * either path without a binary on disk.
   */
  io?: ScanIo;
  /**
   * A walk to reuse instead of reading the drive again.
   *
   * The walk is the only step that touches the disk; everything after it is
   * text. Reusing it is what makes a mode change or a similarity slide instant.
   * The caller is responsible for not passing a walk the drive has outgrown. */
  walk?: WalkOutcome;
  /** Called with the walk actually used, so a caller can cache it. */
  onWalk?: (outcome: WalkOutcome) => void;
  /** Stop early. Reaches the scanner as a SIGKILL, between files in the fallback. */
  signal?: AbortSignal;
}

/** Never crossed, never considered. §6 rule 4. */
const KEEP_PATTERNS = [/(^|\/)keep\.txt$/i, /\.important$/i];

/**
 * How small is too small — a third, not a half: a fragment, not a short encode.
 * Real encodes of one series span 2.6×, so a 50 % test missed a good file by
 * 53 KB; §6 rule 11's fragment is 89 MB against 300 MB.
 */
const TRUNCATED_FRACTION = 0.35;

/**
 * The same fraction, for the keeper rule. They are deliberately the same number
 * and deliberately separate names: one decides what to REPORT, the other what
 * to KEEP, and they may drift apart for good reasons.
 */
const KEEPER_SIZE_FLOOR = 0.35;

function isProtected(relative: string): boolean {
  return KEEP_PATTERNS.some((re) => re.test(relative));
}

/**
 * Walk every root into media-sized candidates.
 * `resolveInside` is the gate: a path escaping its root never becomes a
 * candidate (§6 rule 6, applied at discovery). The walker may differ; the
 * keep-file filter must not.
 */
async function collect(
  roots: string[],
  io: ScanIo,
  signal?: AbortSignal,
): Promise<WalkOutcome> {
  const outcome = await io.walk(roots, signal === undefined ? {} : { signal });

  const candidates: Candidate[] = [];
  let bytes = 0;
  for (const candidate of outcome.candidates) {
    if (candidate.size === 0) continue;
    if (isProtected(candidate.relative)) continue;
    if (
      candidate.relative
        .split("/")
        .some((s) => ALWAYS_EXCLUDED_DIRS.includes(s))
    )
      continue;
    candidates.push(candidate);
    bytes += candidate.size;
  }
  return { ...outcome, candidates, bytes };
}

/**
 * Apply the keep/exclude rules to an already-run walk.
 *
 * Kept separate so a cached walk is filtered exactly like a fresh one; a
 * candidate set that depends on where the walk came from is a bug you cannot see.
 */
function filterOutcome(outcome: WalkOutcome): WalkOutcome {
  const candidates: Candidate[] = [];
  let bytes = 0;
  for (const candidate of outcome.candidates) {
    if (candidate.size === 0) continue;
    if (isProtected(candidate.relative)) continue;
    if (
      candidate.relative
        .split("/")
        .some((s) => ALWAYS_EXCLUDED_DIRS.includes(s))
    )
      continue;
    candidates.push(candidate);
    bytes += candidate.size;
  }
  return { ...outcome, candidates, bytes };
}

function toGroup(
  members: DupeMember[],
  tier: 1 | 2 | 3,
  label: string | null,
  reason: string,
  id: number,
): DupeGroup {
  const keeper = members.find((m) => m.keep) ?? null;
  // Reclaimable is the total minus what one keeper costs. With no keeper — every
  // member flagged truncated — nothing is reclaimable, and saying so is honest.
  const reclaimable = keeper
    ? members.reduce((n, m) => n + m.size, 0) - keeper.size
    : 0;
  return { id, tier, reason, label, members, reclaimableBytes: reclaimable };
}

/**
 * Flag fragments across the whole scan, not only inside a group.
 * §6 rule 11's field case is two different episodes (`hrs.s01e13`,
 * `hrs.s01e17`) that never group, so each file is compared with its show
 * siblings: same name up to the first digit run, in one resolution class.
 */
function showStem(relative: string): string {
  const parts = relative.split("/");
  const name = parts.pop() ?? relative;
  // The FOLDER is part of the identity. `Big Show/EP 01.mkv` and
  // `Tiny Show/EP 01.mkv` reduce to the same basename stem, and without this
  // one show's file was flagged as a fragment of another's.
  const folder = (parts.pop() ?? "").toLowerCase();
  const stem = name
    .replace(/\.[^.]+$/, "")
    // Resolution is a QUALITY CLASS, not part of the show's name: `FHD` and
    // `1080p` must land in the same bucket or a fragment wearing one spelling
    // is never compared with its siblings.
    .replace(RESOLUTION_WORD, "")
    .replace(/\s+/g, " ")
    // Stripping a token leaves its separator (`Show.02.720p` -> `Show.02.`), and
    // a trailing dot made a tagged file never meet its untagged siblings.
    .replace(/[._\-\s]+$/g, "")
    .trim();
  const cut = stem.search(/\d/);
  const head = (cut === -1 ? stem : stem.slice(0, cut)).toLowerCase();
  const tail =
    cut === -1 ? "" : stem.slice(cut).replace(/\d+/g, "#").toLowerCase();
  return `${folder}|${head}${tail}`.slice(0, 120);
}

/**
 * Any resolution spelling, so the stem does not depend on which one is written.
 * No bare `hd`/`sd`: `SD Gundam` is a show and `HD` is a plausible folder, and
 * stripping them merged two real titles.
 */
const RESOLUTION_WORD =
  /\b(?:2160p|1440p|1080p|720p|576p|480p|360p|4k|uhd|fhd)\b/gi;

/** @returns the relatives flagged as truncated. */
export function flagTruncated(candidates: Candidate[]): Set<string> {
  const byStem = new Map<string, Candidate[]>();
  for (const c of candidates) {
    const name = c.relative.split("/").pop() ?? c.relative;
    // Only media can be a truncated EPISODE. Without this, a thumbnail beside
    // its audio track was reported as a fragment of it.
    if (!isMediaCandidate(name, c.size)) continue;
    // Key on (folder + digit-normalised stem, resolution RANK) so `FHD` and
    // `1080p` meet. The file's own tag wins over the folder's, or a `720p/`
    // shelf above a `1080p` file put it in the wrong class and flagged it.
    const resolution = resolutionFrom(name) ?? resolutionFrom(c.relative);
    const rank =
      resolution === null
        ? "unknown"
        : String(RESOLUTION_RANK[resolution] ?? resolution);
    const key = `${showStem(c.relative)}|${rank}`;
    const list = byStem.get(key);
    if (list) list.push(c);
    else byStem.set(key, [c]);
  }
  const flagged = new Set<string>();
  for (const group of byStem.values()) {
    // One file alone cannot be "truncated relative to its siblings".
    if (group.length < 2) continue;
    // Leave-one-out median: the group's own median is dragged by the file being
    // judged. Each file is measured against its siblings, so a pair compares each
    // to the other — the §6 rule 11 case.
    for (const c of group) {
      const others = group
        .filter((other) => other !== c)
        .map((other) => other.size)
        .sort((a, b) => a - b);
      if (others.length === 0) continue;
      const median =
        others.length % 2 === 1
          ? (others[(others.length - 1) / 2] as number)
          : ((others[others.length / 2 - 1] as number) +
              (others[others.length / 2] as number)) /
            2;
      if (median > 0 && c.size < median * TRUNCATED_FRACTION)
        flagged.add(c.path);
    }
  }
  return flagged;
}

/**
 * Choose a group's keeper, or none.
 * Inside a group every member is the same episode, so size is real evidence: a
 * member under a third of the largest is a partial file and cannot be proposed.
 * When nothing clears the floor there is no keeper, so `reclaimableBytes` is 0.
 */
function electKeeper(members: DupeMember[], suggest: boolean): void {
  for (const member of members) member.keep = false;
  if (!suggest) return;
  const largest = Math.max(...members.map((member) => member.size));
  const viable = members.filter(
    (member) =>
      member.suspicious === null &&
      (largest <= 0 || member.size >= largest * KEEPER_SIZE_FLOOR),
  );
  const best = [...viable].sort(
    (a, b) =>
      b.size - a.size ||
      (b.mtime ?? 0) - (a.mtime ?? 0) ||
      (a.path < b.path ? -1 : 1),
  )[0];
  if (best) best.keep = true;
}

/** Read-only. See the header. */
export async function scanDuplicates(opts: ScanOptions): Promise<DupeReport> {
  const resilient = resilientScanIo(
    opts.io ?? defaultScanIo(),
    opts.onProgress,
  );
  const io = resilient.io;
  const walked =
    opts.walk !== undefined
      ? filterOutcome(opts.walk)
      : await collect(opts.roots, io, opts.signal);
  opts.onWalk?.(walked);
  const { candidates, bytes } = walked;
  const suggest = opts.suggest !== false;

  // Computed first, so the finding is reported even when it forms no group.
  const truncatedPaths = flagTruncated(candidates);
  const unparsed: string[] = [];
  const truncated: string[] = [];
  const groups: DupeGroup[] = [];
  let nextId = 1;
  let unreadableFiles = 0;
  let comparedNames = 0;
  let fuzzyBudgetExhausted = false;

  const mode: ScanMode =
    opts.mode ?? (opts.tier !== undefined ? "identical" : DEFAULT_MODE);
  const level: MatchLevel = opts.level ?? DEFAULT_LEVEL;

  if (mode === "identical") {
    if (opts.tier !== 2) {
      opts.onProgress?.("tier 1: looking for byte-identical files");
      const identical = await findByteIdentical(
        candidates,
        opts.onProgress,
        io,
        opts.signal,
      );
      unreadableFiles += identical.unreadable;
      for (const members of identical.groups) {
        if (!suggest) members.forEach((m) => (m.keep = false));
        for (const m of members) {
          if (truncatedPaths.has(m.path)) m.suspicious = "truncated";
          // §6 rule 11: a truncated file is never the keeper.
          if (m.suspicious) m.keep = false;
          if (m.suspicious) truncated.push(m.relative);
        }
        const keeper = suggestKeeper(
          members.filter((m) => m.suspicious === null),
        );
        if (suggest && keeper) keeper.keep = true;
        groups.push(
          toGroup(
            members,
            1,
            null,
            "byte-identical: same size and same sha256 over the whole file",
            nextId++,
          ),
        );
      }
    }

    if (opts.tier !== 1) {
      opts.onProgress?.("tier 2: looking for the same episode in two releases");
      const seen = new Set(groups.flatMap((g) => g.members.map((m) => m.path)));
      const sameEpisode = await findSameEpisode(
        candidates,
        seen,
        opts.onProgress,
        suggest,
      );
      // Only MEDIA files that could not be read as an episode land here. A parsed
      // file with no sibling is not a failure, and a `.zip` was never a candidate
      // for an episode number in the first place.
      unparsed.push(...sameEpisode.unparsed);
      for (const { members, label } of sameEpisode.groups) {
        for (const m of members) {
          if (truncatedPaths.has(m.path)) m.suspicious = "truncated";
          if (m.suspicious) truncated.push(m.relative);
        }
        // A flagged keeper is re-elected through the floor, not taken from array
        // order (an 89/300/25 MB group promoted the 25 MB file at 28 %). The
        // existing rank is kept, so only a FLAGGED keeper is re-elected.
        const chosen = members.find((member) => member.keep);
        if (chosen !== undefined && chosen.suspicious !== null) {
          electKeeper(members, suggest);
        }
        groups.push(
          toGroup(
            members,
            2,
            label,
            "same episode, different release — needs a human decision",
            nextId++,
          ),
        );
      }
    }
  } else {
    // Name modes read no file content: the walk already gave every name and
    // size, and this stage only compares text.
    opts.onProgress?.(
      mode === "name-and-size"
        ? "comparing names and sizes"
        : "comparing names",
    );
    const similar = findSimilarNames(candidates, {
      mode,
      level,
      ...(opts.onProgress ? { onProgress: opts.onProgress } : {}),
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
    comparedNames = similar.compared;
    fuzzyBudgetExhausted = similar.budgetExhausted;
    for (const found of similar.groups) {
      for (const member of found.members) {
        if (truncatedPaths.has(member.path)) {
          member.suspicious = "truncated";
          truncated.push(member.relative);
        }
      }
      // Same keeper rule as every other group: largest viable, never a flagged
      // fragment, and never at all when the caller asked for no suggestion.
      electKeeper(found.members, suggest);
      groups.push(toGroup(found.members, 3, null, found.reason, nextId++));
    }
  }

  // Every fragment found anywhere. A file that IS in a group is not a caveat,
  // and tier 2 has already reported the media it could not read.
  for (const c of candidates) {
    if (truncatedPaths.has(c.path) && !truncated.includes(c.relative)) {
      truncated.push(c.relative);
    }
  }

  return {
    groups,
    tier1Count: groups.filter((g) => g.tier === 1).length,
    tier2Count: groups.filter((g) => g.tier === 2).length,
    tier3Count: groups.filter((g) => g.tier === 3).length,
    mode,
    level,
    comparedNames,
    fuzzyBudgetExhausted,
    reclaimableBytes: groups.reduce((n, g) => n + g.reclaimableBytes, 0),
    scannedFiles: candidates.length,
    scannedBytes: bytes,
    unparsed,
    truncated,
    unreadableFiles,
    io: {
      // If either stage fell back, this scan was on the slow path, whatever the
      // walk itself managed.
      via: resilient.degraded ? "glob" : walked.via,
      elapsedMs: walked.elapsedMs,
      dirs: walked.dirs,
      errors: walked.errors,
      errorCount: walked.errorCount,
      deepest: walked.deepest,
      depthLimited: walked.depthLimited,
      scannerError: resilient.error ?? walked.scannerError,
    },
  };
}

/**
 * The mount holding `root`, stopping at `/`: a whole-drive scan can act on the
 * drive it found, but a root-filesystem destination never widens to the disk.
 * Kept lexical so it matches the paths the walker reports.
 */
export async function driveRootFor(root: string): Promise<string> {
  const start = root.replace(/\/+$/, "") || "/";
  const info = await probe(root, `stat ${start}`, () => stat(start));
  if (info.kind !== "ok") return start;
  const dev = info.value.dev;
  let at = start;
  for (;;) {
    const parent = dirname(at);
    if (parent === at) break;
    const up = await probe(root, `stat ${parent}`, () => stat(parent));
    if (up.kind !== "ok" || up.value.dev !== dev) break;
    at = parent;
  }
  return at === "/" ? start : at;
}

export type RegularStat =
  | { kind: "ok"; size: number; mtime: number | null }
  | { kind: "missing" }
  | { kind: "unreadable" }
  | { kind: "not-a-file" };

/** `stat` follows links; `lstat` stops a symlink posing as a surviving file. */
export async function statRegularDrive(
  root: string,
  path: string,
): Promise<RegularStat> {
  const seen = await statDrive(root, path);
  if (seen.kind !== "ok") return seen;
  if (!seen.value.isFile) return { kind: "not-a-file" };
  const actual = await probe(root, `lstat ${path}`, () => lstat(path));
  if (actual.kind === "unreadable") return { kind: "unreadable" };
  if (actual.kind === "missing" || !actual.value.isFile()) {
    return { kind: "not-a-file" };
  }
  return {
    kind: "ok",
    size: seen.value.size,
    mtime:
      seen.value.mtimeMs > 0 ? Math.round(seen.value.mtimeMs / 1000) : null,
  };
}

export interface ApplyOptions {
  /** The drive being tidied. Trash and every guard stay under this root. */
  destRoot: string;
  /** Where moves go. Defaults to `<destRoot>/.portage/trash/<YYYY-MM-DD>`. */
  trashRoot?: string;
  /** Sources allowed to move. Defaults to the mount holding `destRoot`. */
  sourceRoot?: string;
  now?: number;
}

/**
 * Move the selected files to trash. Never deletes, never automatic.
 *
 * `report` is validated rather than trusted, and any `paths` entry outside it is
 * refused, so a stale or invented path cannot move a file.
 */
export async function applySelection(
  report: DupeReport,
  paths: Iterable<string>,
  opts: ApplyOptions,
): Promise<ApplyResult> {
  const result: ApplyResult = { moved: [], refused: [], bytesMoved: 0 };
  // Materialised once: the last-copy check asks a membership question, and a
  // generator would answer "not selected" for every file after the first.
  const selected = [...paths];
  const known = new Map<string, DupeMember>();
  for (const g of report.groups)
    for (const m of g.members) known.set(m.path, m);

  const trashRoot =
    opts.trashRoot ??
    `${opts.destRoot}/.portage/trash/${localDayKey(new Date(opts.now ?? Date.now()))}`;
  const sourceRoot = opts.sourceRoot ?? (await driveRootFor(opts.destRoot));
  let evidence: SurvivorEvidence[] = [];

  // A report may name a survivor anywhere. No file moves until EVERY proposed
  // survivor is proved to sit on the drive whose last copy it is meant to guard.
  for (const raw of selected) {
    const group = report.groups.find((g) =>
      g.members.some((m) => m.path === raw),
    );
    if (group === undefined || known.get(raw) === undefined) continue;
    // The mover already refuses a selected file outside its boundary; do not
    // hide that reason behind a complaint about the file it was paired with.
    const target = resolveInside(sourceRoot, raw);
    if (
      target === null ||
      !(await resolvesInside(sourceRoot, dirname(target), opts.destRoot))
    ) {
      continue;
    }
    for (const other of group.members) {
      if (other.path === raw || pathsIncludes(selected, other.path)) continue;
      if (!(await survivorInBoundary(opts.destRoot, sourceRoot, other.path))) {
        return {
          moved: [],
          refused: selected.map((path) => ({
            path,
            reason: `a reported survivor is outside the source boundary; nothing was moved`,
          })),
          bytesMoved: 0,
        };
      }
    }
  }

  for (const raw of selected) {
    const member = known.get(raw);
    if (!member) {
      result.refused.push({
        path: raw,
        reason: "not part of the reviewed report",
      });
      continue;
    }
    // §6 rule 4 — never cross a keep boundary.
    if (isProtected(member.relative)) {
      result.refused.push({ path: raw, reason: "marked keep" });
      continue;
    }
    // §6 rule 6 — nothing off the drive holding dest_root. The check runs on the
    // member's own absolute path: `member.relative` is relative to the scan root,
    // so `destRoot + relative` names a different file (a real ENOENT).
    const target = resolveInside(sourceRoot, member.path);
    if (target === null) {
      result.refused.push({
        path: raw,
        reason:
          sourceRoot === opts.destRoot
            ? "outside dest_root"
            : "outside the drive holding dest_root",
      });
      continue;
    }
    if (!(await resolvesInside(sourceRoot, dirname(target), opts.destRoot))) {
      result.refused.push({
        path: raw,
        reason:
          "the source folder resolves outside the drive; nothing was moved",
      });
      continue;
    }
    // Where it lands inside the trash mirrors where it sat inside the drive,
    // so two roots that share a relative path cannot collide.
    const insideDrive = relativePath(sourceRoot, target);
    // §6 rule 5 — never delete the last copy. Survivors are checked ON DISK: the
    // report is a snapshot, and a second apply on one scan moved the last copy
    // because the list still named a file that was already in the trash.
    const group = report.groups.find((g) =>
      g.members.some((m) => m.path === raw),
    );
    evidence = [];
    if (group) {
      const check = await checkSurvivors(
        opts.destRoot,
        sourceRoot,
        group,
        raw,
        selected,
      );
      evidence = check.evidence;
      if (check.survivors === 0) {
        // A copy that could not be read may still exist: say so, not "last copy".
        result.refused.push({
          path: raw,
          reason: check.unreadable
            ? "the destination could not be read; nothing was changed"
            : "would remove the last copy",
        });
        continue;
      }
    }

    const to = resolveInside(trashRoot, insideDrive);
    if (to === null) {
      result.refused.push({
        path: raw,
        reason: "destination escapes the trash directory",
      });
      continue;
    }
    // The trash is not a place to lose things. A re-created file moved again on
    // the same day lands on the same path, and a bare rename REPLACES it — the
    // first copy's bytes would be gone with no record that they ever existed.
    if ((await statSafe(to)) !== null) {
      result.refused.push({
        path: raw,
        reason:
          "a file already exists in the trash at that path; nothing was overwritten",
      });
      continue;
    }
    try {
      // Creates missing folders and marks their parents for the flush gate, so new
      // entries reach disk. A failure refuses the file and keeps its source (R1.8, R1.13).
      const dirOutcome = await ensureDirTracked(dirname(to), opts.destRoot);
      if (dirOutcome.kind === "failed") {
        result.refused.push({ path: raw, reason: dirOutcome.reason });
        continue;
      }
      if (!(await resolvesInside(opts.destRoot, dirname(to), opts.destRoot))) {
        result.refused.push({
          path: raw,
          reason:
            "the trash folder resolves outside dest_root; nothing was moved",
        });
        continue;
      }
      // The report is a lead. The bytes about to move are measured here, not read
      // from a scan that may have happened hours ago.
      const source = await statRegularDrive(opts.destRoot, target);
      if (source.kind !== "ok" || source.size !== member.size) {
        const reason =
          source.kind === "unreadable"
            ? "the source could not be read; nothing was moved"
            : source.kind === "missing"
              ? "the source is gone; nothing was moved"
              : source.kind === "not-a-file"
                ? "the source is not a regular file; nothing was moved"
                : `the source changed size since the report (expected ${member.size}, found ${source.size}); nothing was moved`;
        result.refused.push({ path: raw, reason });
        continue;
      }
      const moveOutcome = await moveFile(opts.destRoot, target, to);
      if (moveOutcome.kind === "failed") {
        result.refused.push({ path: raw, reason: moveOutcome.reason });
        continue;
      }
      result.moved.push({
        from: target,
        to,
        bytes: source.size,
        ...(evidence.length > 0 ? { survivors: evidence } : {}),
      });
      result.bytesMoved += source.size;
    } catch (err) {
      result.refused.push({
        path: raw,
        reason: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return result;
}

/** Lexical containment plus the real parent: both must name the same drive. */
async function survivorInBoundary(
  root: string,
  sourceRoot: string,
  path: string,
): Promise<boolean> {
  return (
    resolveInside(sourceRoot, path) !== null &&
    (await resolvesInside(sourceRoot, dirname(path), root))
  );
}

export interface SurvivorCheck {
  survivors: number;
  unreadable: boolean;
  /** Reported survivors the source boundary does not vouch for. */
  outside: string[];
  /** Real files only, with what a later empty must find on disk again. */
  evidence: SurvivorEvidence[];
  /** Each candidate carries the path that read it (R4.13). */
  candidates: {
    file: string;
    seen: "ok" | "missing" | "unreadable";
    path: ExecPath;
  }[];
  path: ExecPath;
}

/** Re-reads the other members of `group` on disk. Selected members do not count as survivors. */
export async function checkSurvivors(
  destRoot: string,
  sourceRoot: string,
  group: DupeGroup,
  raw: string,
  selected: readonly string[],
): Promise<SurvivorCheck> {
  const check: SurvivorCheck = {
    survivors: 0,
    unreadable: false,
    outside: [],
    evidence: [],
    candidates: [],
    path: "typescript",
  };
  for (const other of group.members) {
    if (other.path === raw) continue;
    if (pathsIncludes(selected, other.path)) continue;
    if (!(await survivorInBoundary(destRoot, sourceRoot, other.path))) {
      check.outside.push(other.path);
      continue;
    }
    const seen = await statRegularDrive(destRoot, other.path);
    if (seen.kind === "ok") {
      check.survivors += 1;
      check.evidence.push({
        path: other.path,
        size: seen.size,
        mtime: seen.mtime,
      });
    } else if (seen.kind === "unreadable") check.unreadable = true;
    check.candidates.push({
      file: other.path,
      seen:
        seen.kind === "ok"
          ? "ok"
          : seen.kind === "unreadable"
            ? "unreadable"
            : "missing",
      path: "typescript",
    });
  }
  return check;
}

function pathsIncludes(paths: Iterable<string>, candidate: string): boolean {
  for (const p of paths) if (normPath(p) === normPath(candidate)) return true;
  return false;
}

export * from "#lib/dedupe/types.ts";
