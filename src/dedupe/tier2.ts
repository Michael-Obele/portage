/**
 * Tier 2 — same episode, different release.
 * Tier 2 is a CANDIDATE GENERATOR, not an answer: release abbreviations cannot
 * be resolved to a title, so this refuses to guess. Parsing lives in `naming.ts`;
 * this file decides whether two names are one episode, as a strict clique.
 */
import { basename } from "#lib/util/paths.ts";

import type { Candidate } from "#lib/dedupe/tier1.ts";
import type { DupeMember } from "#lib/dedupe/types.ts";
import {
  describeEpisode,
  episodeKey,
  fingerprint,
  isMediaCandidate,
  parseMediaName,
  titlesMatch,
  variantsCompatible,
  RESOLUTION_RANK,
  SOURCE_RANK,
  type NameKey,
  type Variant,
} from "#lib/dedupe/naming.ts";

/** The identity of one episode, as read from a filename and its folder. */
export type EpisodeKey = NameKey;

export interface ParseOutcome {
  key: NameKey | null;
  /** Why it could not be grouped. Reported to the user, never swallowed. */
  reason: string | null;
}

/**
 * Parse one filename into an episode key, or explain why it could not be.
 *
 * Kept `async` because the old implementation loaded a parser lazily and every
 * caller awaits it; the cascade itself is pure and synchronous.
 */
export async function parseEpisode(
  name: string,
  folder: string | null = null,
): Promise<ParseOutcome> {
  return parseMediaName(name, folder);
}

/** The folder a relative path sits in, or `null` at the root. */
export function folderOf(relative: string): string | null {
  const slash = relative.lastIndexOf("/");
  if (slash <= 0) return null;
  const folder = relative.slice(0, slash);
  const last = folder.slice(folder.lastIndexOf("/") + 1);
  return last === "" ? null : last;
}

/** The grouping key. Season + episode only — variant is compared, not keyed. */
export function groupKey(key: NameKey): string {
  return episodeKey(key.season, key.episode);
}

export function groupLabel(key: NameKey): string {
  return `${describeEpisode(key.season, key.episode)} "${key.show}"`;
}

/**
 * Score one member. Advisory, and always paired with its reason.
 *
 * Order from §4: source rank, then higher resolution, then the larger file,
 * then newer mtime.
 */
export function scoreMember(member: DupeMember, key: NameKey | null): void {
  const resolutions = key?.resolution ? RESOLUTION_RANK[key.resolution] : undefined;
  const sources = key?.source ? SOURCE_RANK[key.source] : undefined;
  const reasons: string[] = [];
  if (key?.source && sources) reasons.push(`best source (${key.source})`);
  else if (key?.resolution && resolutions) reasons.push(`${key.resolution}`);
  member.score = reasons[0] ?? null;
  member.scoreReason = reasons.join("; ") || null;
}

/** Compare two members; the higher score wins. Ties break on size, then mtime. */
function betterThan(
  a: DupeMember,
  b: DupeMember,
  keys: Map<string, NameKey | null>,
): number {
  const rank = (m: DupeMember) => {
    const k = keys.get(m.path) ?? null;
    return (
      (k?.source ? (SOURCE_RANK[k.source] ?? 0) : 0) * 10 +
      (k?.resolution ? (RESOLUTION_RANK[k.resolution] ?? 0) : 0)
    );
  };
  const ra = rank(a);
  const rb = rank(b);
  if (ra !== rb) return rb - ra;
  if (a.size !== b.size) return b.size - a.size;
  return (b.mtime ?? 0) - (a.mtime ?? 0);
}

/**
 * How much smaller than the largest copy in its own group a file may be before
 * it stops being a candidate keeper. A third: the field evidence in
 * docs/dedupe.md §6 rule 11 is 89 MB against 300 MB.
 */
const KEEPER_SIZE_FLOOR = 0.35;

/** One parsed file, kept together with the candidate it came from. */
interface Parsed {
  candidate: Candidate;
  key: NameKey;
}

/**
 * Whether two parsed files may sit in the same group. Exported for tests: this
 * is the whole "loose" claim. Three guards sit above `titlesMatch` (variant,
 * one-sided inferred season, two borrowed titles); the trade is deliberate —
 * a missed group is a report, a wrong group is a deletion.
 */
export function sameShow(a: NameKey, b: NameKey): boolean {
  if (!variantsCompatible(a.variant, b.variant)) return false;
  // A declared region is identity. `The.Office.[US]` and `The.Office.[UK]` read
  // as one title once their brackets are stripped, so the tag has to be
  // compared before that happens.
  if (a.region !== b.region) return false;
  if (a.seasonSource !== b.seasonSource) return false;
  if (!a.titled && !b.titled) return false;
  return titlesMatch(a.show, b.show);
}

/**
 * Group candidates by episode.
 *
 * @param excluded paths already reported as byte-identical (tier 1). A file that
 *   is an exact duplicate belongs in tier 1, not in both.
 */
export async function findSameEpisode(
  candidates: Candidate[],
  excluded: Set<string>,
  onProgress?: (message: string) => void,
  /** `false` = `--no-auto`: report the group, propose no keeper. */
  suggest = true,
): Promise<{
  groups: Array<{ members: DupeMember[]; label: string }>;
  unparsed: string[];
}> {
  // Only files that could hold an episode are asked to prove one. Everything
  // else was being reported as "could not be parsed", which is a question the
  // file never asked.
  const pool = candidates.filter(
    (c) => !excluded.has(c.path) && isMediaCandidate(basename(c.path), c.size),
  );
  if (pool.length === 0) return { groups: [], unparsed: [] };

  onProgress?.(`reading ${pool.length} filenames for an episode`);

  const keys = new Map<string, NameKey | null>();
  const unparsed: string[] = [];
  const buckets = new Map<string, Parsed[]>();

  for (const candidate of pool) {
    const name = basename(candidate.path);
    const { key, reason } = await parseEpisode(name, folderOf(candidate.relative));
    keys.set(candidate.path, key);
    if (!key) {
      if (reason) unparsed.push(`${candidate.relative} — ${reason}`);
      continue;
    }
    const bucketKey = groupKey(key);
    const list = buckets.get(bucketKey);
    const parsed: Parsed = { candidate, key };
    if (list) list.push(parsed);
    else buckets.set(bucketKey, [parsed]);
  }

  const groups: Array<{ members: DupeMember[]; label: string }> = [];

  for (const bucket of buckets.values()) {
    if (bucket.length < 2) continue;

    // Greedy cliques, not connected components: a member joins only when it
    // matches every member already in the group, so nothing is compared
    // transitively and deleted without a direct comparison.
    const used = new Set<number>();
    for (let i = 0; i < bucket.length; i += 1) {
      if (used.has(i)) continue;
      const seed = bucket[i] as Parsed;
      const component: Parsed[] = [seed];
      for (let j = i + 1; j < bucket.length; j += 1) {
        if (used.has(j)) continue;
        const other = bucket[j] as Parsed;
        if (component.every((member) => sameShow(member.key, other.key))) {
          component.push(other);
        }
      }
      if (component.length < 2) continue;
      for (let j = 0; j < bucket.length; j += 1) {
        if (component.includes(bucket[j] as Parsed)) used.add(j);
      }

      const members = component.map<DupeMember>((entry) => ({
        path: entry.candidate.path,
        relative: entry.candidate.relative,
        size: entry.candidate.size,
        mtime: entry.candidate.mtime,
        hash: null,
        score: null,
        scoreReason: null,
        keep: false,
        suspicious: null,
      }));

      /**
       * A fragment may never be the keeper, whatever its score says — §6 rule 11.
       * It must live here as well as in the cross-scan sweep: a fragment that is
       * the only member of its quality class escapes that sweep, and inside a
       * group of one episode a third of the largest is a partial file.
       */
      const largest = Math.max(...members.map((member) => member.size));
      const viable =
        largest > 0
          ? members.filter((member) => member.size >= largest * KEEPER_SIZE_FLOOR)
          : members;
      // The largest member always clears the floor, so `viable` is never empty.
      const ranked = [...viable].sort((a, b) => betterThan(a, b, keys));
      const keeper = suggest ? ranked[0] : undefined;
      if (keeper) {
        keeper.keep = true;
        scoreMember(keeper, keys.get(keeper.path) ?? null);
        // Explain the choice in the user's terms, not a score.
        keeper.scoreReason = [
          keeper.score ?? "preferred copy",
          "advisory — you decide",
        ].join("; ");
      }
      for (const member of members) {
        if (!member.keep) scoreMember(member, keys.get(member.path) ?? null);
      }

      const labelKey = (component[0] as Parsed).key;
      groups.push({ members, label: groupLabel(labelKey) });
    }
  }

  // A parsed file in no group is not a failure, just a file with no sibling.
  // Only a file that could not be read as an episode is reported.
  return { groups, unparsed };
}

export { fingerprint, type Variant };
