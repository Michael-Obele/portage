/**
 * The dedupe engine, asserted on. docs/dedupe.md §6 rule 10 requires a hand-made
 * same-size-different-content pair and a same-episode pair to be shown NOT reported and
 * NOT deleted: a dedupe tool that has never seen a false positive is not trustworthy.
 */
import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, mkdir, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { applySelection, scanDuplicates } from "../src/dedupe/index.ts";
import type { WalkOutcome } from "../src/dedupe/scan-io.ts";
import type { Candidate } from "../src/dedupe/tier1.ts";
import { sampleHash, sha256File } from "../src/util/hash.ts";
import { relativePath, resolveInside } from "../src/util/paths.ts";

async function drive(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "portage-dedupe-"));
  await mkdir(join(root, "Anime"), { recursive: true });
  return root;
}

async function put(
  root: string,
  rel: string,
  bytes: number,
  fill = 0x41,
): Promise<string> {
  const path = join(root, rel);
  await mkdir(join(path, ".."), { recursive: true });
  await Bun.write(path, new Uint8Array(bytes).fill(fill));
  return path;
}

describe("§6 rule 10 — the deliberate break", () => {
  test("same size, one byte different, is NOT identical", async () => {
    const root = await drive();
    try {
      const size = 1024 * 1024;
      const a = join(root, "Anime", "a.mkv");
      const b = join(root, "Anime", "b.mkv");
      const buf = new Uint8Array(size).fill(0x41);
      await Bun.write(a, buf);
      // Differ in exactly ONE byte, at 128 KiB — outside the first, middle and
      // last 64 KiB windows that sampleHash reads.
      const changed = new Uint8Array(buf);
      changed[128 * 1024] = 0x42;
      await Bun.write(b, changed);

      // The premise of the test, stated so a failure is unambiguous:
      expect((await sampleHash(a)) === (await sampleHash(b))).toBe(true);
      expect(await sha256File(a)).not.toBe(await sha256File(b));

      const report = await scanDuplicates({ roots: [root] });
      const paths = report.groups.flatMap((g) => g.members.map((m) => m.path));
      expect(paths).not.toContain(a);
      expect(paths).not.toContain(b);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("byte-identical files ARE tier 1, with a suggested keeper", async () => {
    const root = await drive();
    try {
      const a = await put(root, "Anime/Frieren S01/ep01.mkv", 4096);
      const b = await put(root, "Anime/Frieren S01/ep01 (copy).mkv", 4096);
      const report = await scanDuplicates({ roots: [root], mode: "identical" });
      const g = report.groups.find((x) => x.tier === 1);
      expect(g).toBeDefined();
      const paths = g!.members.map((m) => m.path).sort();
      expect(paths).toEqual([a, b].sort());
      // Exactly one keeper, and it is advisory.
      expect(g!.members.filter((m) => m.keep).length).toBe(1);
      expect(report.reclaimableBytes).toBe(4096);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("§6 rule 11 — truncation is a problem, not a duplicate", () => {
  test("a fragment wearing an episode's name is flagged and never kept", async () => {
    const root = await drive();
    try {
      // 2000 is the same episode as 400000, at a tenth the size: exactly the
      // field evidence in §6 rule 11.
      const full = await put(root, "Anime/Heroes S1/s01e07.mkv", 400_000);
      const fragment = await put(
        root,
        "Anime/Heroes S1/s01e17.mkv",
        40_000,
        0x42,
      );
      const report = await scanDuplicates({ roots: [root] });
      expect(report.truncated).toContain("Anime/Heroes S1/s01e17.mkv");
      // And it is not proposed as anything to keep.
      for (const g of report.groups) {
        const m = g.members.find((x) => x.path === fragment);
        if (m) expect(m.keep).toBe(false);
        expect(g.members.some((x) => x.path === full && x.keep)).toBeTruthy();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("a smaller RESOLUTION is a different release, not a fragment", async () => {
    // The bug this pins: a healthy 720p copy sat beside 1080p siblings and was
    // reported as truncated, because size alone was treated as evidence. On a
    // real drive that produced six false flags.
    const root = await drive();
    try {
      await put(root, "Anime/Show S1/Show S1 - E01 [1080p].mkv", 900_000);
      await put(root, "Anime/Show S1/Show S1 - E02 [1080p].mkv", 900_000);
      await put(root, "Anime/Show S1/Show S1 - E03 [720p].mkv", 300_000);
      const report = await scanDuplicates({ roots: [root] });
      expect(report.truncated).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("the documented 89-vs-300 case is flagged (a 3.4x gap, not a 10x one)", async () => {
    // The field evidence in §6 rule 11, at its real ratio. A 10x gap passes any
    // naive rule; this one is what makes the leave-one-out median necessary.
    const root = await drive();
    try {
      await put(root, "Anime/Show.S01E13.1080p.WEB-DL.mkv", 89_000);
      await put(root, "Anime/Show.S01E17.1080p.WEB-DL.mkv", 300_000);
      const report = await scanDuplicates({ roots: [root] });
      expect(report.truncated).toContain("Anime/Show.S01E13.1080p.WEB-DL.mkv");
      expect(report.truncated).not.toContain(
        "Anime/Show.S01E17.1080p.WEB-DL.mkv",
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("a resolution stated by the FOLDER still separates the classes", async () => {
    // `Show [720p]/Show - 01.mkv` is a normal anime-library shape; the files
    // name no resolution at all, so reading only the basename put them in one
    // bucket and flagged the 720p copy.
    const root = await drive();
    try {
      await put(root, "Anime/Show [1080p]/Show - 01.mkv", 300_000);
      await put(root, "Anime/Show [1080p]/Show - 02.mkv", 300_000);
      await put(root, "Anime/Show [720p]/Show - 01.mkv", 100_000);
      const report = await scanDuplicates({ roots: [root] });
      expect(report.truncated).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("a fragment is never the keeper, even when its score wins", async () => {
    // Cannot live only in the cross-scan sweep: the 1080p file is the only member of its
    // resolution class, so nothing compared it. At a third of the 720p copy and outranking
    // it, the complete copy is what gets offered for the trash.
    const root = await drive();
    try {
      const fragment = await put(
        root,
        "Anime/Show.S01E05.1080p.WEB-DL.mkv",
        90_000,
      );
      const complete = await put(
        root,
        "Anime/Show.S01E05.720p.WEB-DL.mkv",
        300_000,
      );
      const report = await scanDuplicates({ roots: [root], tier: 2 });
      const group = report.groups[0];
      expect(group).toBeDefined();
      const keeper = group?.members.find((m) => m.keep);
      expect(keeper?.path).toBe(complete);
      expect(group?.members.find((m) => m.path === fragment)?.keep).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("re-electing after a flag never promotes a sub-floor member", async () => {
    // The sweep flags the 1080p copy (a 300 MB sibling in its class), so the group re-elects:
    // its only remaining member is a 25 MB 720p copy at 28 % of the group's largest.
    const root = await drive();
    try {
      await put(root, "Show [1080p]/Show.S01E01.1080p.WEB-DL.mkv", 89_000);
      await put(root, "Show [1080p]/Show.S01E02.1080p.WEB-DL.mkv", 300_000);
      const tiny = await put(
        root,
        "Show [720p]/Show.S01E01.720p.WEB-DL.mkv",
        25_000,
      );
      const report = await scanDuplicates({ roots: [root], tier: 2 });
      expect(report.truncated).toContain(
        "Show [1080p]/Show.S01E01.1080p.WEB-DL.mkv",
      );
      for (const group of report.groups) {
        const keeper = group.members.find((m) => m.keep);
        expect(keeper?.path).not.toBe(tiny);
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("--no-auto proposes no keeper for a tier-2 group either", async () => {
    const root = await drive();
    try {
      await put(root, "Anime/Show.S01E05.1080p.WEB-DL.mkv", 300_000);
      await put(root, "Anime/Show.S01E05.1080p.BluRay.mkv", 320_000);
      const report = await scanDuplicates({
        roots: [root],
        tier: 2,
        suggest: false,
      });
      expect(report.groups).toHaveLength(1);
      expect(report.groups[0]?.members.filter((m) => m.keep)).toHaveLength(0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("two fragments cannot outvote one complete copy", async () => {
    const root = await drive();
    try {
      await put(root, "Anime/Show.S01E05.1080p.WEB-DL.a.mkv", 90_000);
      await put(root, "Anime/Show.S01E05.1080p.WEB-DL.b.mkv", 95_000);
      const complete = await put(
        root,
        "Anime/Show.S01E05.1080p.HDTV.mkv",
        300_000,
      );
      const report = await scanDuplicates({ roots: [root], tier: 2 });
      const keeper = report.groups[0]?.members.find((m) => m.keep);
      expect(keeper?.path).toBe(complete);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("a legitimately small encode in a wide spread is not flagged", async () => {
    // The real case: one 1080p [Dual] season ran 144 MB — 378 MB. That is a
    // 2.6x spread of ordinary encodes, not damage, and the smallest file missed
    // a 50 % test by 53 KB. A fragment is a THIRD of a typical sibling or less.
    const root = await drive();
    try {
      // The same RATIOS at a thousandth of the bytes: only the ratios matter,
      // and writing 3.5 GB to exercise a comparison would be absurd.
      const sizes = [
        144, 192, 213, 249, 251, 276, 289, 294, 295, 301, 302, 341, 378,
      ];
      for (let i = 0; i < sizes.length; i += 1) {
        const episode = String(13 + i).padStart(2, "0");
        await put(
          root,
          `Anime/Fire Force S03/Fire Force S03 - E${episode} [Dual] 1080p.mkv`,
          (sizes[i] as number) * 1_000,
        );
      }
      const report = await scanDuplicates({ roots: [root] });
      expect(report.truncated).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("a non-media file is never called a fragment of its media sibling", async () => {
    // A thumbnail beside its audio track shares a stem and is far smaller; it is
    // not an episode, so the truncation sweep must not look at it at all.
    const root = await drive();
    try {
      await put(root, "Audio/Talk [ABC].opus", 900_000);
      await put(root, "Audio/Talk [ABC].png", 30_000);
      const report = await scanDuplicates({ roots: [root] });
      expect(report.truncated).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("a fragment WITHIN one resolution is still flagged", async () => {
    const root = await drive();
    try {
      await put(root, "Anime/Show S1/Show S1 - E01 [1080p].mkv", 900_000);
      await put(root, "Anime/Show S1/Show S1 - E02 [1080p].mkv", 90_000);
      const report = await scanDuplicates({ roots: [root] });
      expect(report.truncated).toContain(
        "Anime/Show S1/Show S1 - E02 [1080p].mkv",
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("§5 — tier 2 groups what it can and never guesses the rest", () => {
  test("two releases of one episode group; two episodes do not", async () => {
    const root = await drive();
    try {
      await put(
        root,
        "Anime/Frieren.S01E07.1080p.WEB-DL.SubsPlease.mkv",
        400_000,
      );
      await put(root, "Anime/Frieren.S01E07.720p.TV.mkv", 300_000);
      await put(root, "Anime/Frieren.S01E08.1080p.WEB-DL.mkv", 400_000);
      const report = await scanDuplicates({ roots: [root], tier: 2 });
      const labels = report.groups.map((g) => g.label);
      expect(labels).toContain('S01E07 "Frieren"');
      // Two different episodes never meet, whatever their titles say.
      expect(labels.some((label) => (label ?? "").includes("S01E08"))).toBe(
        false,
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("an abbreviated title groups only with itself, never with a spelled-out name", async () => {
    const root = await drive();
    try {
      // No parser can know `hrs` is Higehiro, so the cascade must refuse to MERGE the two
      // spellings — the only outcome that could delete the wrong file. `hrs` with `hrs` is safe.
      await put(
        root,
        "Anime/hrs.s01e01.br720p.x264.400mb-pahe.in.mkv",
        400_000,
      );
      await put(root, "Anime/hrs.s01e01.1080p.x264.900mb.mkv", 900_000);
      await put(root, "Anime/Higehiro.S01E01.1080p.WEB-DL.mkv", 900_000);
      const report = await scanDuplicates({ roots: [root], tier: 2 });
      expect(report.groups).toHaveLength(1);
      const members = report.groups[0]?.members.map((m) => m.relative) ?? [];
      expect(members).toHaveLength(2);
      expect(members.every((path) => path.includes("hrs.s01e01"))).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("the doc's own '- 07' filenames are read, not declared unparsed", async () => {
    const root = await drive();
    try {
      // docs/dedupe.md §4 quotes these as unreadable, but a dash plus a number is a
      // well-formed absolute marker; `parse-torrent-title` needs `S..E..` or `Ep..`.
      await put(root, "Anime/Frieren - 07 [1080p][SubsPlease].mkv", 400_000);
      await put(
        root,
        "Anime/Frieren - 07 [720p][TV][HorribleSubs].mkv",
        300_000,
      );
      await put(root, "Anime/Frieren - 08 [1080p][SubsPlease].mkv", 400_000);
      const report = await scanDuplicates({ roots: [root], tier: 2 });
      expect(report.groups).toHaveLength(1);
      expect(report.groups[0]?.members).toHaveLength(2);
      expect(report.unparsed).toHaveLength(0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("§6 rule 1 — the report moves nothing", () => {
  test("a full scan leaves every file exactly where it was", async () => {
    const root = await drive();
    try {
      const a = await put(root, "Anime/x.mkv", 4096);
      const b = await put(root, "Anime/y.mkv", 4096);
      await scanDuplicates({ roots: [root] });
      expect(await Bun.file(a).exists()).toBe(true);
      expect(await Bun.file(b).exists()).toBe(true);
      expect(await Bun.file(`${root}/.portage`).exists()).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("nothing moves without an explicit selection", async () => {
    const root = await drive();
    try {
      await put(root, "Anime/x.mkv", 4096);
      await put(root, "Anime/y.mkv", 4096);
      const report = await scanDuplicates({ roots: [root] });
      const result = await applySelection(report, [], { destRoot: root });
      expect(result.moved).toHaveLength(0);
      expect(await Bun.file(`${root}/Anime/y.mkv`).exists()).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("§6 rules 3, 5 and 6 — the apply path", () => {
  test("a selected file moves to the dated trash directory, keeping its path", async () => {
    const root = await drive();
    try {
      await put(root, "Anime/Frieren S01/ep01.mkv", 4096);
      await put(root, "Anime/Frieren S01/ep01 (copy).mkv", 4096);
      const report = await scanDuplicates({ roots: [root] });
      const target = report.groups[0]!.members.find((m) => !m.keep)!;

      const result = await applySelection(report, [target.path], {
        destRoot: root,
        now: Date.UTC(2026, 9, 3),
      });
      expect(result.refused).toHaveLength(0);
      expect(result.moved).toHaveLength(1);
      // `<destRoot>/.portage/trash/2026-10-03/<original relative path>`
      expect(result.moved[0]!.to).toBe(
        join(root, ".portage/trash/2026-10-03", target.relative),
      );
      // The keeper is untouched.
      expect(await Bun.file(target.path).exists()).toBe(false);
      expect(
        await Bun.file(
          report.groups[0]!.members.find((m) => m.keep)!.path,
        ).exists(),
      ).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("the last copy of a file is never moved (rule 5)", async () => {
    const root = await drive();
    try {
      await put(root, "Anime/x.mkv", 4096);
      await put(root, "Anime/y.mkv", 4096);
      const report = await scanDuplicates({ roots: [root], mode: "identical" });
      const all = report.groups[0]!.members.map((m) => m.path);
      const result = await applySelection(report, all, { destRoot: root });
      expect(result.moved).toHaveLength(0);
      expect(
        result.refused.some((r) => r.reason === "would remove the last copy"),
      ).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("a SECOND apply against the same scan cannot move the last copy", async () => {
    // The report is a snapshot: after the first apply it still lists the moved copy as a
    // member, so a second apply would move the ONLY survivor. Survivors are re-checked on disk.
    const root = await drive();
    try {
      await put(root, "Anime/x.mkv", 4096);
      await put(root, "Anime/y.mkv", 4096);
      const report = await scanDuplicates({ roots: [root], mode: "identical" });
      const [first, second] = report.groups[0]!.members.map((m) => m.path);

      const one = await applySelection(report, [first!], { destRoot: root });
      expect(one.moved).toHaveLength(1);
      expect(await Bun.file(first!).exists()).toBe(false);

      // The report is now stale: it still lists `first` as a member.
      const two = await applySelection(report, [second!], { destRoot: root });
      expect(two.moved).toHaveLength(0);
      expect(
        two.refused.some((r) => r.reason === "would remove the last copy"),
      ).toBe(true);
      // And the last copy is still where it was.
      expect(await Bun.file(second!).exists()).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("a second move onto an occupied trash path refuses instead of overwriting", async () => {
    // The trash is not a place to lose things: a re-created file moved again on
    // the same day would land on the same path, and a bare rename REPLACES it.
    const root = await drive();
    try {
      await put(root, "Anime/x.mkv", 4096, 0x41);
      await put(root, "Anime/y.mkv", 4096, 0x41);
      const report = await scanDuplicates({ roots: [root], mode: "identical" });
      // The member whose trash path the squatter occupies — order is the
      // engine's, so pick by path rather than by index.
      const target = report.groups[0]!.members.find((m) =>
        m.path.endsWith("/Anime/x.mkv"),
      )!.path;

      const trashRoot = join(root, ".portage/trash/2026-10-03");
      const occupied = join(trashRoot, "Anime/x.mkv");
      await mkdir(join(trashRoot, "Anime"), { recursive: true });
      await Bun.write(occupied, "squatter");

      const result = await applySelection(report, [target], {
        destRoot: root,
        trashRoot,
      });

      expect(result.moved).toHaveLength(0);
      expect(result.refused[0]?.reason).toContain(
        "already exists in the trash",
      );
      // Both the squatter and the source are untouched.
      expect(await Bun.file(occupied).text()).toBe("squatter");
      expect(await Bun.file(target).exists()).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("a scan rooted at a FOLDER INSIDE the drive still moves the real file", async () => {
    // The regression: `relative` is relative to the scan root, so a report
    // rooted at `<drive>/sub` used to compute `<drive>/<relative>` as the
    // source and fail with ENOENT, one path segment short.
    const root = await drive();
    try {
      await put(root, "sub/a/photo.jpg", 4096, 0x41);
      await put(root, "sub/b/photo-copy.jpg", 4096, 0x41);
      const report = await scanDuplicates({ roots: [join(root, "sub")] });
      const target = report.groups[0]!.members.find((m) => !m.keep)!;

      const result = await applySelection(report, [target.path], {
        destRoot: root,
        now: Date.UTC(2026, 9, 3),
      });
      expect(result.refused).toHaveLength(0);
      expect(result.moved).toHaveLength(1);
      expect(result.moved[0]!.from).toBe(target.path);
      // Trash mirrors the path INSIDE the drive, so the `sub/` segment survives.
      expect(result.moved[0]!.to).toBe(
        join(root, ".portage/trash/2026-10-03", "sub", target.relative),
      );
      expect(await Bun.file(target.path).exists()).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("a report member outside the drive is refused, not renamed", async () => {
    // §6 rule 6. Scanning an extra archive root outside dest_root reports it,
    // but applying must refuse it by name rather than fail with ENOENT.
    const root = await drive();
    const outside = await mkdtemp(join(tmpdir(), "portage-outside-"));
    try {
      await put(outside, "a/photo.jpg", 4096, 0x42);
      await put(outside, "b/photo-copy.jpg", 4096, 0x42);
      const report = await scanDuplicates({ roots: [outside] });
      const target = report.groups[0]!.members.find((m) => !m.keep)!;

      const result = await applySelection(report, [target.path], {
        destRoot: root,
      });
      expect(result.moved).toHaveLength(0);
      expect(result.refused[0]!.reason).toBe("outside dest_root");
      expect(await Bun.file(target.path).exists()).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });

  test("a source on the same drive as dest_root moves into its trash", async () => {
    const root = await drive();
    const outside = await mkdtemp(join(tmpdir(), "portage-outside-"));
    try {
      await put(outside, "a/photo.jpg", 4096, 0x42);
      await put(outside, "b/photo-copy.jpg", 4096, 0x42);
      const report = await scanDuplicates({ roots: [outside] });
      const target = report.groups[0]!.members.find((m) => !m.keep)!;

      const result = await applySelection(report, [target.path], {
        destRoot: root,
        sourceRoot: tmpdir(),
        now: Date.UTC(2026, 9, 3),
      });
      expect(result.refused).toHaveLength(0);
      expect(result.moved).toHaveLength(1);
      expect(result.moved[0]!.from).toBe(target.path);
      // The trash mirrors the path inside the drive, not inside dest_root.
      expect(result.moved[0]!.to).toBe(
        join(
          root,
          ".portage/trash/2026-10-03",
          relativePath(tmpdir(), target.path),
        ),
      );
      expect(await Bun.file(target.path).exists()).toBe(false);
      expect(await Bun.file(result.moved[0]!.to).exists()).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });

  test("a symlinked source folder cannot send a move off the drive", async () => {
    const sourceRoot = await mkdtemp(join(tmpdir(), "portage-srcroot-"));
    const outside = await mkdtemp(join(tmpdir(), "portage-outside-"));
    try {
      await put(outside, "a/photo.jpg", 4096, 0x42);
      await put(outside, "b/photo-copy.jpg", 4096, 0x42);
      await symlink(outside, join(sourceRoot, "link"));
      const report = await scanDuplicates({ roots: [outside] });
      const member = report.groups[0]!.members.find((m) => !m.keep)!;
      const realPath = member.path;
      member.path = join(sourceRoot, "link", relativePath(outside, realPath));

      const result = await applySelection(report, [member.path], {
        destRoot: join(sourceRoot, "dest"),
        sourceRoot,
      });
      expect(result.moved).toHaveLength(0);
      expect(result.refused[0]!.reason).toContain(
        "source folder resolves outside the drive",
      );
      expect(await Bun.file(realPath).exists()).toBe(true);
    } finally {
      await rm(sourceRoot, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });

  test("a path that is not in the report is refused", async () => {
    const root = await drive();
    try {
      await put(root, "Anime/x.mkv", 4096);
      await put(root, "Anime/y.mkv", 4096);
      const report = await scanDuplicates({ roots: [root] });
      const result = await applySelection(
        report,
        [`${root}/Anime/not-in-report.mkv`],
        { destRoot: root },
      );
      expect(result.moved).toHaveLength(0);
      expect(result.refused[0]!.reason).toBe("not part of the reviewed report");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("resolveInside refuses escapes, absolute paths and NUL bytes", () => {
    const root = "/media/node/2TB";
    expect(resolveInside(root, "Anime/a.mkv")).toBe(join(root, "Anime/a.mkv"));
    expect(resolveInside(root, "../escape.mkv")).toBeNull();
    expect(resolveInside(root, "Anime/../../etc/passwd")).toBeNull();
    expect(resolveInside(root, "/etc/passwd")).toBeNull();
    expect(resolveInside(root, "Anime/a\u0000b.mkv")).toBeNull();
  });
});

describe("§6 rule 4 — a keep boundary is never crossed", () => {
  test("keep.txt and *.important are never even candidates", async () => {
    const root = await drive();
    try {
      await put(root, "Anime/important.mkv.important", 4096);
      await put(root, "Anime/keep.txt", 100);
      await put(root, "Anime/normal.mkv", 4096);
      await put(root, "Anime/normal2.mkv", 4096);
      const report = await scanDuplicates({ roots: [root] });
      const seen = report.groups.flatMap((g) => g.members.map((m) => m.path));
      expect(seen.some((p) => p.includes("important"))).toBe(false);
      expect(seen.some((p) => p.endsWith("keep.txt"))).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("--json parity", () => {
  test("the report carries every number the screen shows", async () => {
    const root = await drive();
    try {
      await put(root, "Anime/x.mkv", 4096);
      await put(root, "Anime/y.mkv", 4096);
      const report = await scanDuplicates({ roots: [root], mode: "identical" });
      expect(report.scannedFiles).toBe(2);
      expect(report.scannedBytes).toBe(8192);
      expect(report.tier1Count).toBe(1);
      expect(report.reclaimableBytes).toBe(4096);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("survivor check", () => {
  test("a survivor under a regular file is unreadable, and the deletion is refused", async () => {
    const root = await drive();
    try {
      const a = await put(root, "Anime/a/ep01.mkv", 4096);
      const b = await put(root, "Anime/b/ep01.mkv", 4096);
      const report = await scanDuplicates({ roots: [root] });
      // `b`'s folder becomes a plain file: stat of `b` is ENOTDIR, not ENOENT.
      await rm(join(root, "Anime/b"), { recursive: true });
      await Bun.write(join(root, "Anime/b"), "not a folder");

      const result = await applySelection(report, [a], { destRoot: root });

      expect(result.moved).toHaveLength(0);
      expect(result.refused).toEqual([
        {
          path: a,
          reason: "the destination could not be read; nothing was changed",
        },
      ]);
      expect(b).toContain("Anime/b");
      expect(await Bun.file(a).exists()).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("survivor evidence and stale sources", () => {
  test("a survivor that became a directory is not a surviving copy", async () => {
    const root = await drive();
    try {
      const a = await put(root, "Anime/a/ep01.mkv", 4096);
      const b = await put(root, "Anime/b/ep01.mkv", 4096);
      const report = await scanDuplicates({ roots: [root], mode: "identical" });
      await rm(b);
      await mkdir(b);

      const result = await applySelection(report, [a], { destRoot: root });

      expect(result.moved).toHaveLength(0);
      expect(result.refused[0]?.reason).toBe("would remove the last copy");
      expect(await Bun.file(a).exists()).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("a survivor that became a symlink is not a surviving copy", async () => {
    const root = await drive();
    try {
      const a = await put(root, "Anime/a/ep01.mkv", 4096);
      const b = await put(root, "Anime/b/ep01.mkv", 4096);
      const report = await scanDuplicates({ roots: [root], mode: "identical" });
      const target = await put(root, "Anime/target.mkv", 4096);
      await rm(b);
      await symlink(target, b);

      const result = await applySelection(report, [a], { destRoot: root });

      expect(result.moved).toHaveLength(0);
      expect(result.refused[0]?.reason).toBe("would remove the last copy");
      expect(await Bun.file(a).exists()).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("a source whose size changed since the report is refused without a move", async () => {
    const root = await drive();
    try {
      const a = await put(root, "Anime/a/ep01.mkv", 4096);
      const b = await put(root, "Anime/b/ep01.mkv", 4096);
      const report = await scanDuplicates({ roots: [root], mode: "identical" });
      await Bun.write(a, new Uint8Array(8192).fill(0x41));

      const result = await applySelection(report, [a], { destRoot: root });

      expect(result.moved).toHaveLength(0);
      expect(result.bytesMoved).toBe(0);
      expect(result.refused[0]?.reason).toContain("changed size");
      expect(await Bun.file(a).exists()).toBe(true);
      expect(await Bun.file(b).exists()).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("a real survivor moves measured bytes and records on-disk evidence", async () => {
    const root = await drive();
    try {
      const a = await put(root, "Anime/a/ep01.mkv", 4096);
      const b = await put(root, "Anime/b/ep01.mkv", 4096);
      const report = await scanDuplicates({ roots: [root], mode: "identical" });
      // The survivor changed after the scan; the move must not price it from the
      // report, and the evidence must say what is on disk now.
      await Bun.write(b, new Uint8Array(8192).fill(0x42));

      const result = await applySelection(report, [a], { destRoot: root });

      expect(result.refused).toHaveLength(0);
      expect(result.bytesMoved).toBe(4096);
      expect(result.moved[0]).toMatchObject({ from: a, bytes: 4096 });
      expect(result.moved[0]?.survivors).toEqual([
        { path: b, size: 8192, mtime: expect.any(Number) },
      ]);
      expect(await Bun.file(a).exists()).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("a survivor from outside the source boundary refuses the whole move", async () => {
    const root = await drive();
    const foreign = await mkdtemp(join(tmpdir(), "portage-foreign-"));
    try {
      const a = await put(root, "Anime/a/ep01.mkv", 4096);
      await put(root, "Anime/b/ep01.mkv", 4096);
      const alien = await put(foreign, "b/ep01.mkv", 4096, 0x42);
      const report = await scanDuplicates({ roots: [root] });
      const group = report.groups.find((g) =>
        g.members.some((m) => m.path === a),
      );
      const other = group?.members.find((m) => m.path !== a);
      if (!group || !other) throw new Error("no pair to tamper with");
      other.path = alien;

      const result = await applySelection(report, [a], { destRoot: root });

      expect(result.moved).toHaveLength(0);
      expect(result.refused).toHaveLength(1);
      expect(result.refused[0]?.reason).toContain("source boundary");
      expect(await Bun.file(a).exists()).toBe(true);

      const { checkSurvivors } = await import("../src/dedupe/index.ts");
      const check = await checkSurvivors(root, root, group, a, [a]);
      expect(check.survivors).toBe(0);
      expect(check.outside).toEqual([alien]);
    } finally {
      await rm(foreign, { recursive: true, force: true });
      await rm(root, { recursive: true, force: true });
    }
  });

  test("a survivor under a symlinked parent is not a drive survivor", async () => {
    const root = await drive();
    const foreign = await mkdtemp(join(tmpdir(), "portage-foreign-link-"));
    try {
      const a = await put(root, "Anime/a/ep01.mkv", 4096);
      await put(root, "Anime/b/ep01.mkv", 4096);
      await put(foreign, "b/ep01.mkv", 4096, 0x42);
      await symlink(foreign, join(root, "link"));
      const report = await scanDuplicates({ roots: [root] });
      const group = report.groups.find((g) =>
        g.members.some((m) => m.path === a),
      );
      const other = group?.members.find((m) => m.path !== a);
      if (!group || !other) throw new Error("no pair to tamper with");
      other.path = join(root, "link", "b/ep01.mkv");

      const result = await applySelection(report, [a], { destRoot: root });

      expect(result.moved).toHaveLength(0);
      expect(result.refused[0]?.reason).toContain("source boundary");
      expect(await Bun.file(a).exists()).toBe(true);
    } finally {
      await rm(foreign, { recursive: true, force: true });
      await rm(root, { recursive: true, force: true });
    }
  });

  test("a name scan past the fuzzy budget says so and counts names, not pairs", async () => {
    const root = await drive();
    try {
      const candidates: Candidate[] = [];
      for (let i = 0; i < 1010; i += 1) {
        const relative = `Anime/Show.Episode.${String(i).padStart(4, "0")}.mkv`;
        candidates.push({
          root,
          path: join(root, relative),
          relative,
          size: 1000,
          mtime: null,
        });
      }
      const walk: WalkOutcome = {
        candidates,
        bytes: candidates.length * 1000,
        via: "glob",
        elapsedMs: 0,
        dirs: 1,
        errors: [],
        errorCount: 0,
        deepest: null,
        depthLimited: 0,
        scannerError: null,
      };

      const report = await scanDuplicates({
        roots: [root],
        mode: "name",
        walk,
      });

      expect(report.fuzzyBudgetExhausted).toBe(true);
      expect(report.comparedNames).toBe(candidates.length);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("path name", () => {
  test("the copy-and-remove move names the TypeScript path", async () => {
    const root = await drive();
    try {
      const from = await put(root, "Anime/a/ep01.mkv", 64);
      const to = join(root, "trash", "ep01.mkv");
      await mkdir(join(root, "trash"));
      const exdev = async () => {
        throw Object.assign(new Error("cross-device"), { code: "EXDEV" });
      };
      const { moveFile } = await import("../src/util/durable.ts");

      const outcome = await moveFile(root, from, to, {
        rename: exdev as never,
      });

      expect(outcome).toMatchObject({ kind: "moved", via: "copy" });
      expect((outcome as { path?: string }).path).toBe("typescript");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("the survivor check names the TypeScript path for each candidate", async () => {
    const root = await drive();
    try {
      const a = await put(root, "Anime/a/ep01.mkv", 4096);
      const b = await put(root, "Anime/b/ep01.mkv", 4096);
      const c = await put(root, "Anime/c/ep01.mkv", 4096);
      const report = await scanDuplicates({ roots: [root] });
      const group = report.groups[0];
      if (!group) throw new Error("no duplicate group");
      const { checkSurvivors } = await import("../src/dedupe/index.ts");

      const check = await checkSurvivors(root, root, group, a, [a]);

      expect(check.path).toBe("typescript");
      expect(check.survivors).toBe(2);
      expect(check.candidates.map((x) => x.file).sort()).toEqual([b, c].sort());
      for (const candidate of check.candidates) {
        expect(candidate.path).toBe("typescript");
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
