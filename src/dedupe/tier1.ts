/**
 * Tier 1 — byte-identical files: group by size, sample-hash, full-hash.
 * `sampleHash` reads the first, middle and last 64 KiB, so it can only ever
 * REJECT a non-duplicate, never confirm one. The confirmation is equal size AND
 * equal full hash; a sample match alone eventually deletes a good copy (§6 r11).
 */
import { sampleHash, sha256File } from "#lib/util/hash.ts";

import type { ScanIo } from "#lib/dedupe/scan-io.ts";
import type { DupeMember } from "#lib/dedupe/types.ts";

/** A file as discovered, before any hashing. */
export interface Candidate {
  /**
   * The root this file was found under. The Rust digester opens files RELATIVE
   * to their root, because a full path costs a FUSE lookup per component and one
   * folder is hundreds of segments deep, so the root travels with the candidate.
   */
  root: string;
  path: string;
  relative: string;
  size: number;
  mtime: number | null;
}

/**
 * Scratch folders and anything that looks like a holding pen. A file here is a
 * worse keeper than the same file filed properly, which is why this ranks ABOVE
 * path length (docs/dedupe.md §2).
 */
const SCRATCH =
  /(^|\/)(_incoming|incoming|downloads?|download|dupe|dupes|tmp|temp)(\/|$)/i;

/**
 * Suggested keeper — advisory only, and always with its reason. Order, per
 * docs/dedupe.md §2: organised tree over scratch folder, then shorter path,
 * then newer mtime, then lexicographic path as a stable tie-break.
 */
export function suggestKeeper(members: DupeMember[]): DupeMember | null {
  if (members.length === 0) return null;
  const ranked = [...members].sort((a, b) => {
    const aScratch = SCRATCH.test(a.relative) ? 1 : 0;
    const bScratch = SCRATCH.test(b.relative) ? 1 : 0;
    if (aScratch !== bScratch) return aScratch - bScratch;

    const depth = a.relative.split("/").length - b.relative.split("/").length;
    if (depth !== 0) return depth;
    if (a.relative.length !== b.relative.length)
      return a.relative.length - b.relative.length;

    const mtime = (b.mtime ?? 0) - (a.mtime ?? 0);
    if (mtime !== 0) return mtime;
    return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
  });
  return ranked[0] ?? null;
}

export function keeperReason(
  keeper: DupeMember,
  members: DupeMember[],
): string {
  if (SCRATCH.test(keeper.relative)) return "not in a scratch folder";
  const depth = keeper.relative.split("/").length;
  const shallowest = Math.min(
    ...members.map((m) => m.relative.split("/").length),
  );
  if (depth === shallowest) return "shallowest path";
  const newest = Math.max(...members.map((m) => m.mtime ?? 0));
  if ((keeper.mtime ?? 0) === newest) return "newest";
  return "preferred keeper";
}

/** Members eligible to be kept: not flagged as a problem. */
function eligibleForKeep(members: DupeMember[]): DupeMember[] {
  const clean = members.filter((m) => m.suspicious === null);
  // A group where every member is suspicious has no good keeper at all; fall
  // back to all of them rather than pretending the group is resolvable.
  return clean.length > 0 ? clean : members;
}

/** Hash every candidate fully. Separate so a test can drive the stages alone. */
export async function fullHashes(
  candidates: Candidate[],
  io?: ScanIo,
  signal?: AbortSignal,
): Promise<Map<string, string | null>> {
  if (io) return io.digests(candidates, "full", signal);
  const out = new Map<string, string | null>();
  for (const c of candidates) {
    if (signal?.aborted) throw new Error("the scan was cancelled");
    out.set(c.path, await sha256File(c.path));
  }
  return out;
}

/** Split an array into buckets keyed by `key`, dropping singletons. */
function buckets<T>(items: T[], key: (item: T) => string | null): T[][] {
  const map = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    if (k === null) continue;
    const list = map.get(k);
    if (list) list.push(item);
    else map.set(k, [item]);
  }
  return [...map.values()].filter((g) => g.length > 1);
}

/** What tier 1 found, and what it could not look at. */
export interface ByteIdenticalResult {
  groups: DupeMember[][];
  /**
   * Files the hasher could not read, so a report without this claims a
   * completeness it does not have.
   */
  unreadable: number;
}

/**
 * The three stages. Returns groups of members that are byte-identical.
 *
 * @param onProgress called after each stage with a human-readable line, so the
 *   TUI can say what it is doing instead of looking hung for four minutes.
 */
export async function findByteIdentical(
  candidates: Candidate[],
  onProgress?: (message: string) => void,
  io?: ScanIo,
  signal?: AbortSignal,
): Promise<ByteIdenticalResult> {
  if (candidates.length === 0) return { groups: [], unreadable: 0 };

  // Stage 1 — by size. Files of different sizes cannot be identical, and this
  // removes the vast majority of comparisons on its own.
  onProgress?.(`grouping ${candidates.length} files by size`);
  const bySize = buckets(candidates, (c) => String(c.size));
  const sized = bySize.flat();
  if (sized.length === 0) return { groups: [], unreadable: 0 };

  // Stage 2 — sample hash. REJECTS ONLY; it can never confirm a duplicate.
  onProgress?.(`sampling ${sized.length} same-size files`);
  const samples = io
    ? await io.digests(sized, "sample", signal)
    : new Map(
        await Promise.all(
          sized.map(async (c) => [c.path, await sampleHash(c.path)] as const),
        ),
      );
  let unreadable = 0;
  const withSample: Array<Candidate & { sample: string }> = [];
  for (const c of sized) {
    const sample = samples.get(c.path);
    if (sample) withSample.push({ ...c, sample });
    else unreadable += 1;
  }
  const bySample = buckets(withSample, (c) => c.sample);
  const sampled2 = bySample.flat();
  if (sampled2.length === 0) return { groups: [], unreadable };

  // Stage 3 — full hash. THIS is what makes "identical" true.
  onProgress?.(`verifying ${sampled2.length} candidates byte for byte`);
  const hashes = await fullHashes(sampled2, io, signal);

  const confirmed = buckets(
    sampled2.map((c) => ({ candidate: c, hash: hashes.get(c.path) ?? null })),
    (c) => c.hash,
  );
  // A file that was readable at the sample stage and is not now is one the
  // drive stopped answering for — counted, never quietly treated as unique.
  for (const c of sampled2) {
    if (!hashes.get(c.path)) unreadable += 1;
  }

  const groups: DupeMember[][] = [];
  for (const group of confirmed) {
    const members = group.map<DupeMember>((c) => ({
      path: c.candidate.path,
      relative: c.candidate.relative,
      size: c.candidate.size,
      mtime: c.candidate.mtime,
      hash: c.hash,
      score: null,
      scoreReason: null,
      keep: false,
      suspicious: null,
    }));
    const keeper = suggestKeeper(eligibleForKeep(members));
    if (keeper) {
      keeper.keep = true;
      keeper.score = "byte-identical";
      keeper.scoreReason = keeperReason(keeper, members);
    }
    groups.push(members);
  }
  return { groups, unreadable };
}
