/**
 * The bounded edit distance: it must agree with the unbounded one inside the
 * limit, and give up outside it. The fuzzy pass depends on both.
 */
import { describe, expect, test } from "bun:test";

import { editDistanceWithin, similarity } from "#lib/dedupe/naming.ts";

const distance = (a: string, b: string): number =>
  Math.round((1 - similarity(a, b)) * Math.max(a.length, b.length));

describe("editDistanceWithin", () => {
  test("returns the real distance when it is within the limit", () => {
    expect(editDistanceWithin("kitten", "sitting", 5)).toBe(3);
    expect(editDistanceWithin("abc", "abc", 0)).toBe(0);
  });

  test("returns null when the distance is over the limit", () => {
    expect(editDistanceWithin("kitten", "sitting", 2)).toBeNull();
    expect(editDistanceWithin("short", "a much longer name", 2)).toBeNull();
  });

  test("agrees with the unbounded distance at every limit", () => {
    const pairs: Array<[string, string]> = [
      ["black clover s2 e10", "black clover s2 e11"],
      ["lotm s01 13 1080p", "LOTM S01 13 1080p"],
      ["one piece 1000", "one peice 1000"],
      ["", "abc"],
      ["abc", ""],
    ];
    for (const [a, b] of pairs) {
      const exact = distance(a, b);
      for (let limit = 0; limit <= exact + 1; limit += 1) {
        expect(editDistanceWithin(a, b, limit)).toBe(exact <= limit ? exact : null);
      }
    }
  });
});
