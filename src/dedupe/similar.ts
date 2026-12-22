/**
 * Name-only duplicate leads: the check that reads no file content.
 * A name match is a LEAD, not proof, so a name group is never ticked by default.
 * The episode guard is not optional: `S01E01` and `S01E02` score above 0.9 on
 * any string metric, so they group only when the episode is the same.
 */
import {
  episodeKey,
  fingerprint,
  parseMediaName,
  regionFrom,
  editDistanceWithin,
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
 * How many fuzzy name pairs one scan will evaluate. Exact names are found with a
 * map and are always complete; fuzzy comparison is quadratic inside a bucket, so
 * it runs on a budget and reports when it stopped rather than implying completeness.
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
 * The matching form of a filename: `fingerprint`, then release vocabulary gone,
 * so `Show.Name.1080p.x265-GRP` and `Show Name 720p` reduce to one string while
 * a title's own digits survive.
 */
export function normaliseName(name: string): string {
  const stem = stripCopySuffix(stemOf(baseName(name)));
  return fingerprint(stem)
    .split(" ")
    .filter((word) => word !== "" && !RELEASE_NOISE.has(word))
    .join(" ");
}

/**
 * The bucket a name is compared in: four characters of the first word plus the
 * second, so a typo in the first word (`Inceptoin`) still meets `Inception`.
 * A whole first word would separate them; pure numbers are skipped so
 * `10 Things...` does not bucket on `10`.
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
  const parsed: NameKey | null = parseMediaName(
    name,
    folderOf(candidate.relative),
  ).key;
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
 * Whether two names are a lead, and why. Returns `null` for "not a match"
 * rather than `{match:false}`, so a caller cannot treat a rejection as a
 * zero-scored match. The gates run cheapest first: size, the episode guard,
 * length, then edit-distance, and the first two reject almost everything.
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
  if (a.region !== null && b.region !== null && a.region !== b.region)
    return null;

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

  // A differing NUMBER is a different thing (`Season 2` vs `Season 3`, or a
  // year): a one-character difference any similarity bar would call a match.
  if (digitsOf(a.normalised) !== digitsOf(b.normalised)) return null;

  // A trailing release tag (`...-GRP`) is not part of the name, so a shorter
  // name contained in a longer one that adds at most two words is the same file.
  const wordsA = a.normalised.split(" ");
  const wordsB = b.normalised.split(" ");
  const [small, big] =
    wordsA.length <= wordsB.length ? [wordsA, wordsB] : [wordsB, wordsA];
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

  // Only a distance inside the bar's budget can match, so the table stops at
  // that budget instead of filling in n*m cells it will never read.
  const budget = Math.floor((1 - MATCH_THRESHOLD[level]) * longest);
  const distance = editDistanceWithin(a.normalised, b.normalised, budget);
  if (distance === null) return null;
  const score = 1 - distance / longest;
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
  /** True when the pair budget stopped the fuzzy stage before it finished. */
  budgetExhausted: boolean;
}

/** Bucket by an arbitrary key, preserving order. */
function groupBy(
  items: readonly number[],
  key: (index: number) => string,
): number[][] {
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
 * The identity two files must share to be "the same name". A normalised name
 * alone is not identity: release noise is stripped, so `[Sub]` and `[Dual]`
 * collapse to one string. Episode, season source, variant, region and (in
 * `name-and-size`) size are all part of it; one key keeps the exact path O(n).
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
 * Find groups whose names are the same, or similar within `level`. Exact names
 * are collected with a map, so true duplicates are complete whatever the drive
 * looks like. Fuzzy comparison then runs between distinct names in a bucket, on
 * a budget: a season is thousands of files but only a handful of distinct names.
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
  let pairs = 0;
  let budgetSpent = false;

  for (const byName of buckets.values()) {
    if (opts.signal?.aborted) throw new Error("the scan was cancelled");
    // Exact duplicates first: cheap, O(n), and common. Grouped by the full
    // identity, not the bare name, so this path obeys the episode/variant/region
    // guards and the size gate.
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
        reason:
          opts.mode === "name-and-size" ? "same name and size" : "same name",
      });
    }

    // Then fuzzy, between distinct names, on a shared budget.
    if (byName.size < 2 || budgetSpent) continue;
    const names = [...byName.keys()];
    compared += names.length;
    const firsts = names.map((name) => byName.get(name)?.[0] as number);
    outer: for (let i = 0; i < names.length; i += 1) {
      for (let j = i + 1; j < names.length; j += 1) {
        if (budgetSpent) break outer;
        if (opts.signal?.aborted) throw new Error("the scan was cancelled");
        pairs += 1;
        if (pairs > FUZZY_PAIR_BUDGET) {
          budgetSpent = true;
          break outer;
        }
        const left = firsts[i] as number;
        const right = firsts[j] as number;
        const verdict = classifyPair(
          facts[left] as NameFacts,
          facts[right] as NameFacts,
          opts.mode,
          opts.level,
        );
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
      b.members.reduce((n, m) => n + m.size, 0) -
      a.members.reduce((n, m) => n + m.size, 0),
  );

  opts.onProgress?.(
    budgetSpent
      ? `compared ${compared} distinct names; the fuzzy budget ran out, so name-exact groups are complete and near-misses may be missing`
      : `compared ${compared} distinct names`,
  );

  return { groups, compared, budgetExhausted: budgetSpent };
}
