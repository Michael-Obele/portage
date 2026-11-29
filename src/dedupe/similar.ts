/**
 * Name-only duplicate leads: the check that reads no file content.
 *
 * A whole-drive byte scan hashes 1.3 TB and runs for hours. This asks a
 * different question that a walk can already answer in seconds: do two files
 * have the same, or a very similar, name — and, optionally, the same size too.
 *
 * ⚠ A NAME MATCH IS A LEAD, NOT PROOF. Two files can share a name and differ in
 * content; two files can differ in name and be identical. So a name group is
 * never ticked by default, and the move sheet says no bytes were compared.
 *
 * ⚠ THE EPISODE GUARD IS NOT OPTIONAL. `Show.S01E01.mkv` and `Show.S01E02.mkv`
 * score above 0.9 on any string metric, so a naive similarity bar would group an
 * entire season as "duplicates". Two names that BOTH parse to an episode may
 * only group when the episode is the same. Fuzzy similarity is therefore applied
 * to names that do not both parse, and to one episode of one show.
 */
import {
  episodeKey,
  fingerprint,
  parseMediaName,
  regionFrom,
  similarity,
  stemOf,
  variantsCompatible,
  RELEASE_NOISE,
  type NameKey,
  type Variant,
} from "#lib/dedupe/naming.ts";
import type { Candidate } from "#lib/dedupe/tier1.ts";
import type { DupeMember, MatchLevel, NameMode } from "#lib/dedupe/types.ts";

/** The similarity bar per level. `exact` is equality, not a distance. */
export const MATCH_THRESHOLD: Record<MatchLevel, number> = {
  exact: 1,
  high: 0.9,
  medium: 0.8,
  loose: 0.7,
};

/**
 * How many fuzzy name pairs one scan will evaluate.
 *
 * Exact names are found with a map and are always complete. Fuzzy comparison is
 * quadratic inside a bucket, so it runs on a budget: on a pathological drive
 * (thousands of files sharing two leading words) the scan stays seconds, and
 * `compared` in the report says how much was actually looked at. A silent stop
 * would be a lie; this is a counted one.
 */
export const FUZZY_PAIR_BUDGET = 500_000;

/** A trailing "(1)", "(copy)", " - Copy", " copy 2". Never a year: two digits max. */
const COPY_SUFFIX =
  /(?:\s*[([]\s*(?:copy|another copy|\d{1,2})\s*[)\]]|\s*[-_.]\s*copy(?:\s*\d{1,2})?|\s+copy(?:\s*\d{1,2})?)$/i;

/** The basename of a relative path. */
export function baseName(relative: string): string {
  const slash = relative.lastIndexOf("/");
  return slash >= 0 ? relative.slice(slash + 1) : relative;
}

/** Drop one or more trailing copy markers a file manager adds on a re-save. */
export function stripCopySuffix(stem: string): string {
  let out = stem.trim();
  for (let i = 0; i < 3; i += 1) {
    const next = out.replace(COPY_SUFFIX, "").trim();
    if (next === out || next === "") break;
    out = next;
  }
  return out;
}

/**
 * The matching form of a filename.
 *
 * Reuses `fingerprint` (case, accents, punctuation, stopwords) and then drops
 * release vocabulary, so `Show.Name.1080p.x265-GRP` and `Show Name 720p` reduce
 * to the same string while a title's own digits survive.
 */
export function normaliseName(name: string): string {
  const stem = stripCopySuffix(stemOf(baseName(name)));
  return fingerprint(stem)
    .split(" ")
    .filter((word) => word !== "" && !RELEASE_NOISE.has(word))
    .join(" ");
}

/**
 * The bucket a name is compared in.
 *
 * Four characters of the first word plus the second word. A WHOLE first word
 * would put `Inception 2010` and a typo `Inceptoin 2010` in different buckets,
 * so the one pair a loose level exists to catch would never be compared. Four
 * letters is the compromise: still small buckets, still meets its typo.
 *
 * Pure numbers are skipped so `10 Things...` does not bucket on `10`.
 */
export function blockingKey(normalised: string): string {
  if (normalised === "") return "";
  const words = normalised.split(" ").filter((word) => /[a-z]/.test(word));
  if (words.length === 0) return `#${normalised.slice(0, 4)}`;
  const head = (words[0] as string).slice(0, 4);
  return `${head}|${words[1] ?? ""}`;
}

/** Everything a pair comparison needs, derived once per file. */
export interface NameFacts {
  path: string;
  relative: string;
  size: number;
  mtime: number | null;
  normalised: string;
  key: string;
  /** `season:episode`, or null when the name is not an episode. */
  episode: string | null;
  seasonSource: string | null;
  variant: Variant;
  region: string | null;
}

/** The immediate parent folder name, used only to infer a season. */
function folderOf(relative: string): string | null {
  const parts = relative.split("/");
  parts.pop();
  return parts.length > 0 ? (parts.pop() ?? null) : null;
}

/** Derive the comparison facts for one candidate. Does no IO. */
export function factsOf(candidate: Candidate): NameFacts {
  const name = baseName(candidate.relative);
  const parsed: NameKey | null = parseMediaName(name, folderOf(candidate.relative)).key;
  const normalised = normaliseName(name);
  return {
    path: candidate.path,
    relative: candidate.relative,
    size: candidate.size,
    mtime: candidate.mtime,
    normalised,
    key: blockingKey(normalised),
    episode: parsed === null ? null : episodeKey(parsed.season, parsed.episode),
    seasonSource: parsed === null ? null : parsed.seasonSource,
    variant: parsed === null ? null : parsed.variant,
    region: parsed === null ? regionFrom(name) : parsed.region,
  };
}

/** A matched pair, with the sentence a screen can print. */
export interface PairVerdict {
  score: number;
  reason: string;
}

/**
 * Whether two names are a lead, and why.
 *
 * Returns `null` for "not a match" rather than `{match:false}` so a caller
 * cannot accidentally treat a rejection as a zero-scored match.
 *
 * The gates run cheapest first: size, then the episode guard, then length, then
 * the edit-distance similarity. On a real archive the first two reject almost
 * everything, which is what keeps a whole-drive scan in seconds.
 */
export function classifyPair(
  a: NameFacts,
  b: NameFacts,
  mode: NameMode,
  level: MatchLevel,
): PairVerdict | null {
  if (a.normalised === "" || b.normalised === "") return null;

  // Same size is the strongest and cheapest signal there is.
  if (mode === "name-and-size" && a.size !== b.size) return null;

  // A declared region is identity: `The Office [US]` is not `[UK]`, whatever
  // the names measure. Checked before anything else because it is a certainty,
  // not a distance.
  if (a.region !== null && b.region !== null && a.region !== b.region) return null;

  // Both parsed as an episode: only the SAME episode may group.
  if (a.episode !== null && b.episode !== null) {
    if (a.episode !== b.episode) return null;
    if (a.seasonSource !== b.seasonSource) return null;
    if (!variantsCompatible(a.variant, b.variant)) return null;
    if (a.region !== b.region) return null;
  }

  if (a.normalised === b.normalised) {
    return {
      score: 1,
      reason: mode === "name-and-size" ? "same name and size" : "same name",
    };
  }

  // Edit distance cannot reach the bar when the lengths are far apart.
  const longest = Math.max(a.normalised.length, b.normalised.length);
  if (Math.abs(a.normalised.length - b.normalised.length) / longest > 0.5) {
    return null;
  }

  // A differing NUMBER is a different thing. `titlesMatch` learned this the hard
  // way (`Season 2` vs `Season 3`); the same rule belongs here, because a year
  // or a part number is a one-character difference any similarity bar calls a
  // match. `Holiday 2023` and `Holiday 2024` are not duplicates.
  if (digitsOf(a.normalised) !== digitsOf(b.normalised)) return null;

  // A trailing release tag (`...-GRP`) is not part of the name. When the shorter
  // name is entirely contained in the longer one and the longer adds at most two
  // words, that is the same file under a different tag, not a near miss. Two
  // words is the limit so `Show` vs `Show Live` cannot ride on one word alone.
  const wordsA = a.normalised.split(" ");
  const wordsB = b.normalised.split(" ");
  const [small, big] = wordsA.length <= wordsB.length ? [wordsA, wordsB] : [wordsB, wordsA];
  const bigSet = new Set(big);
  if (
    small.length >= 2 &&
    big.length - small.length <= 2 &&
    small.every((word) => bigSet.has(word))
  ) {
    return {
      score: 0.95,
      reason: mode === "name-and-size" ? "same name and size" : "same name",
    };
  }

  const score = similarity(a.normalised, b.normalised);
  if (score < MATCH_THRESHOLD[level]) return null;
  const percent = Math.round(score * 100);
  return {
    score,
    reason:
      mode === "name-and-size"
        ? `similar name and same size (${percent}%)`
        : `similar name (${percent}%)`,
  };
}

export interface SimilarOptions {
  mode: NameMode;
  level: MatchLevel;
  onProgress?: (message: string) => void;
  /** Stop the comparison early. Checked per bucket and per pair. */
  signal?: AbortSignal;
}

/** One suspected group of same or similar names. */
export interface NameGroup {
  members: DupeMember[];
  /** Why these names are together, from the pair that merged them. */
  reason: string;
}

export interface SimilarResult {
  groups: NameGroup[];
  /** Distinct names the fuzzy stage actually looked at. Honest, not implied. */
  compared: number;
}

/** Bucket by an arbitrary key, preserving order. */
function groupBy(items: readonly number[], key: (index: number) => string): number[][] {
  const map = new Map<string, number[]>();
  for (const item of items) {
    const k = key(item);
    const list = map.get(k);
    if (list) list.push(item);
    else map.set(k, [item]);
  }
  return [...map.values()];
}

/**
 * The identity two files must share to be "the same name".
 *
 * A normalised name alone is NOT identity: release noise is stripped, so
 * `[Sub]` and `[Dual]` collapse to one string while being different files. The
 * episode, where its season came from, the audio variant and the region are all
 * part of it, plus the size when the mode asks for it.
 *
 * Using one key (rather than a pairwise check) keeps the exact path O(n) while
 * applying the same guards as the fuzzy path — the hole that let a differing
 * audio track be offered for deletion.
 */
export function exactKey(fact: NameFacts, mode: NameMode): string {
  const parts = [fact.normalised];
  if (fact.episode !== null) {
    parts.push(fact.episode, fact.seasonSource ?? "", fact.variant ?? "");
  }
  parts.push(fact.region ?? "");
  if (mode === "name-and-size") parts.push(String(fact.size));
  return parts.join("\u0000");
}

/** A name's number runs, sorted. Two names that disagree are not one file. */
function digitsOf(text: string): string {
  return (text.match(/\d+/g) ?? []).sort().join(",");
}

/** Union-find over indices, path-compressed. Small enough to write out. */
function makeUnion(count: number) {
  const parent = Array.from({ length: count }, (_, i) => i);
  const find = (i: number): number => {
    let root = i;
    while (parent[root] !== root) root = parent[root] as number;
    while (parent[i] !== root) {
      const next = parent[i] as number;
      parent[i] = root;
      i = next;
    }
    return root;
  };
  const union = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };
  return { find, union };
}

/**
 * Find groups whose names are the same, or similar within `level`.
 *
 * Exact names are collected with a map, so true duplicates are always complete
 * whatever the drive looks like. Fuzzy comparison then runs BETWEEN distinct
 * names in a bucket, on a budget — a whole season of one show is thousands of
 * files but only a handful of distinct names, which is exactly the shape that
 * keeps this honest and fast.
 */
export function findSimilarNames(
  candidates: readonly Candidate[],
  opts: SimilarOptions,
): SimilarResult {
  opts.onProgress?.(`reading ${candidates.length} names`);

  const facts: NameFacts[] = [];
  for (const candidate of candidates) {
    if (candidate.size === 0) continue;
    facts.push(factsOf(candidate));
  }

  // Bucket by blocking key, then collapse to DISTINCT normalised names inside
  // each bucket. Every fact remembers the first indices that carry its name.
  const buckets = new Map<string, Map<string, number[]>>();
  for (let index = 0; index < facts.length; index += 1) {
    const fact = facts[index] as NameFacts;
    if (fact.key === "") continue;
    let byName = buckets.get(fact.key);
    if (byName === undefined) {
      byName = new Map();
      buckets.set(fact.key, byName);
    }
    const list = byName.get(fact.normalised);
    if (list) list.push(index);
    else byName.set(fact.normalised, [index]);
  }

  const { find, union } = makeUnion(facts.length);
  /** The reason a component got its members, best score wins. */
  const reasons = new Map<number, { score: number; reason: string }>();
  const remember = (index: number, verdict: PairVerdict): void => {
    const root = find(index);
    const current = reasons.get(root);
    if (current === undefined || verdict.score > current.score) {
      reasons.set(root, { score: verdict.score, reason: verdict.reason });
    }
  };

  let compared = 0;
  let budgetSpent = false;

  for (const byName of buckets.values()) {
    if (opts.signal?.aborted) throw new Error("the scan was cancelled");
    // Exact duplicates first: cheap, O(n), and the common case.
    //
    // Grouped by the full IDENTITY, not the bare name, so the exact path obeys
    // the episode/variant/region guards as well as the size gate.
    for (const same of groupBy([...byName.values()].flat(), (index) =>
      exactKey(facts[index] as NameFacts, opts.mode),
    )) {
      if (same.length < 2) continue;
      const first = same[0] as number;
      for (let i = 1; i < same.length; i += 1) {
        union(first, same[i] as number);
      }
      remember(first, {
        score: 1,
        reason: opts.mode === "name-and-size" ? "same name and size" : "same name",
      });
    }

    // Then fuzzy, between distinct names, on a shared budget.
    if (byName.size < 2) continue;
    const names = [...byName.keys()];
    const firsts = names.map((name) => byName.get(name)?.[0] as number);
    outer: for (let i = 0; i < names.length; i += 1) {
      for (let j = i + 1; j < names.length; j += 1) {
        if (budgetSpent) break outer;
        if (opts.signal?.aborted) throw new Error("the scan was cancelled");
        compared += 1;
        if (compared > FUZZY_PAIR_BUDGET) {
          budgetSpent = true;
          break outer;
        }
        const left = firsts[i] as number;
        const right = firsts[j] as number;
        const verdict = classifyPair(facts[left] as NameFacts, facts[right] as NameFacts, opts.mode, opts.level);
        if (verdict === null) continue;
        union(left, right);
        remember(left, verdict);
      }
    }
  }

  // Collect components. One pass over facts, grouping by root.
  const components = new Map<number, number[]>();
  for (let index = 0; index < facts.length; index += 1) {
    const root = find(index);
    const list = components.get(root);
    if (list) list.push(index);
    else components.set(root, [index]);
  }

  const groups: NameGroup[] = [];
  for (const [root, indices] of components) {
    if (indices.length < 2) continue;
    const members: DupeMember[] = indices.map((index) => {
      const fact = facts[index] as NameFacts;
      return {
        path: fact.path,
        relative: fact.relative,
        size: fact.size,
        mtime: fact.mtime,
        hash: null,
        score: null,
        scoreReason: null,
        keep: false,
        suspicious: null,
      };
    });
    members.sort((a, b) => b.size - a.size || (a.path < b.path ? -1 : 1));
    groups.push({
      members,
      reason:
        reasons.get(root)?.reason ??
        (opts.mode === "name-and-size" ? "same name and size" : "same name"),
    });
  }

  // Biggest opportunity first, so the screen opens on something worth reading.
  groups.sort(
    (a, b) =>
      b.members.reduce((n, m) => n + m.size, 0) - a.members.reduce((n, m) => n + m.size, 0),
  );

  opts.onProgress?.(
    budgetSpent
      ? `compared ${compared} distinct names; the fuzzy budget ran out, so name-exact groups are complete and near-misses may be missing`
      : `compared ${compared} distinct names`,
  );

  return { groups, compared };
}
