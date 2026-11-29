/**
 * Name-only duplicate leads.
 *
 * The test that matters most is `different episodes of one show never group`:
 * every string metric agrees that `S01E01` and `S01E02` are 90% similar, so a
 * naive name scan turns one season into one giant "duplicate" group. The episode
 * guard is the whole reason this module is safe, and it is asserted first.
 */
import { describe, expect, test } from "bun:test";

import {
  blockingKey,
  findSimilarNames,
  normaliseName,
  stripCopySuffix,
} from "../src/dedupe/similar.ts";
import type { Candidate } from "../src/dedupe/tier1.ts";

/** A candidate with no filesystem behind it — these functions read no bytes. */
function cand(relative: string, size: number, mtime = 1_700_000_000): Candidate {
  return { root: "/drive", path: `/drive/${relative}`, relative, size, mtime };
}

function names(groups: ReturnType<typeof findSimilarNames>): string[][] {
  return groups.groups.map((group) =>
    group.members.map((member) => member.relative).sort(),
  );
}

describe("normalising a name", () => {
  test("release noise and separators do not make two spellings of one name", () => {
    expect(normaliseName("Show.Name.1080p.x265.mkv")).toBe("show name");
    expect(normaliseName("Show Name 720p.mkv")).toBe("show name");
  });

  test("a trailing release-group tag does not hide a duplicate", () => {
    const result = findSimilarNames(
      [cand("a/Show Name 1080p-GRP.mkv", 100), cand("b/Show Name 720p.mkv", 100)],
      { mode: "name-and-size", level: "high" },
    );
    expect(names(result)).toHaveLength(1);
  });

  test("a copy suffix is not part of the name", () => {
    expect(stripCopySuffix("photo (1)")).toBe("photo");
    expect(stripCopySuffix("photo - Copy")).toBe("photo");
    expect(stripCopySuffix("photo copy 2")).toBe("photo");
  });

  test("a four-digit YEAR is never mistaken for a copy number", () => {
    expect(stripCopySuffix("Movie (2024)")).toBe("Movie (2024)");
    expect(normaliseName("Movie (2024).mkv")).toContain("2024");
  });

  test("a name typo in the first word still shares a bucket", () => {
    expect(blockingKey(normaliseName("Inception 2010.mkv"))).toBe(
      blockingKey(normaliseName("Inceptoin 2010.mkv")),
    );
  });
});

describe("the episode guard", () => {
  test("different episodes of one show never group, even at loose", () => {
    const result = findSimilarNames(
      [cand("Show/Show S01E01.mkv", 100), cand("Show/Show S01E02.mkv", 100)],
      { mode: "name-and-size", level: "loose" },
    );
    expect(names(result)).toEqual([]);
  });

  test("the same episode of two releases DOES group", () => {
    const result = findSimilarNames(
      [cand("a/Show S01E03 1080p.mkv", 400), cand("b/Show S01E03 720p.mkv", 200)],
      { mode: "name", level: "high" },
    );
    expect(names(result)).toEqual([
      ["a/Show S01E03 1080p.mkv", "b/Show S01E03 720p.mkv"],
    ]);
  });

  test("a differing region is never a duplicate", () => {
    const result = findSimilarNames(
      [cand("a/The Office [US] S01E01.mkv", 100), cand("b/The Office [UK] S01E01.mkv", 100)],
      { mode: "name-and-size", level: "loose" },
    );
    expect(names(result)).toEqual([]);
  });

  test("a differing audio variant is never a duplicate", () => {
    // Release noise is stripped from the name, so both reduce to "show s01e03".
    // Without the variant in the identity, one of the two only copies of an
    // audio track would be offered for deletion.
    const result = findSimilarNames(
      [cand("a/Show S01E03 [Sub].mkv", 200), cand("b/Show S01E03 [Dual].mkv", 200)],
      { mode: "name-and-size", level: "loose" },
    );
    expect(names(result)).toEqual([]);
  });
});

describe("the two modes", () => {
  test("same name and same size groups", () => {
    const result = findSimilarNames(
      [cand("a/photo.jpg", 4096), cand("b/photo (1).jpg", 4096)],
      { mode: "name-and-size", level: "high" },
    );
    expect(names(result)).toEqual([["a/photo.jpg", "b/photo (1).jpg"]]);
    expect(result.groups[0]?.reason).toContain("same name");
  });

  test("name-and-size refuses the same name at a different size", () => {
    const result = findSimilarNames(
      [cand("a/photo.jpg", 4096), cand("b/photo (1).jpg", 8192)],
      { mode: "name-and-size", level: "high" },
    );
    expect(names(result)).toEqual([]);
  });

  test("name-only accepts it, and says no size was checked", () => {
    const result = findSimilarNames(
      [cand("a/photo.jpg", 4096), cand("b/photo (1).jpg", 8192)],
      { mode: "name", level: "high" },
    );
    expect(names(result)).toHaveLength(1);
    expect(result.groups[0]?.reason).not.toContain("size");
  });

  test("files that are not media are compared too", () => {
    const result = findSimilarNames(
      [cand("a/notes.txt", 10), cand("b/notes (1).txt", 10)],
      { mode: "name-and-size", level: "high" },
    );
    expect(names(result)).toHaveLength(1);
  });
});

describe("similarity levels", () => {
  const pair = [cand("a/Inception 2010.mkv", 100), cand("b/Inceptoin 2010.mkv", 100)];

  test("high ignores a typo it cannot vouch for", () => {
    expect(names(findSimilarNames(pair, { mode: "name", level: "high" }))).toEqual([]);
  });

  test("medium catches it", () => {
    expect(names(findSimilarNames(pair, { mode: "name", level: "medium" }))).toHaveLength(1);
  });

  test("exact groups only an identical name", () => {
    expect(names(findSimilarNames(pair, { mode: "name", level: "exact" }))).toEqual([]);
  });

  test("a differing year is not a duplicate, even at loose", () => {
    // One character over a 12-character name is 92% similar, and 2023 is not 2024.
    const result = findSimilarNames(
      [cand("a/Holiday 2023.mkv", 100), cand("b/Holiday 2024.mkv", 100)],
      { mode: "name-and-size", level: "loose" },
    );
    expect(names(result)).toEqual([]);
  });

  test("a differing part number is not a duplicate", () => {
    const result = findSimilarNames(
      [cand("a/Documentary Part 1.mkv", 100), cand("b/Documentary Part 2.mkv", 100)],
      { mode: "name", level: "loose" },
    );
    expect(names(result)).toEqual([]);
  });
});

describe("grouping", () => {
  test("three copies collapse into one group, largest first", () => {
    const result = findSimilarNames(
      [
        cand("a/x.mkv", 100),
        cand("b/x.mkv", 300),
        cand("c/x.mkv", 200),
      ],
      { mode: "name", level: "exact" },
    );
    expect(names(result)).toEqual([["a/x.mkv", "b/x.mkv", "c/x.mkv"]]);
    expect(result.groups[0]?.members.map((m) => m.size)).toEqual([300, 200, 100]);
  });

  test("a name with no sibling produces no group", () => {
    const result = findSimilarNames([cand("only.mkv", 100)], {
      mode: "name-and-size",
      level: "high",
    });
    expect(result.groups).toEqual([]);
    expect(result.compared).toBe(0);
  });

  test("an empty name is never grouped with another empty name", () => {
    // `the` is a stopword, so both reduce to nothing. Nothing is not a name.
    const result = findSimilarNames([cand("a/the.mkv", 1), cand("b/the.mkv", 1)], {
      mode: "name-and-size",
      level: "loose",
    });
    expect(result.groups).toEqual([]);
  });
});
