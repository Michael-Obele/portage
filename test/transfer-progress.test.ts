/**
 * A running pull reports progress by measuring the destination: the spawn
 * buffers adb's stdout, so without this a healthy transfer looks stalled.
 */
import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Adb } from "#lib/device/adb.ts";
import { AdbTransport } from "#lib/xfer/adb.ts";

describe("pull progress", () => {
  test("the destination's growing size is reported while adb is still running", async () => {
    const dir = await mkdtemp(join(tmpdir(), "portage-progress-"));
    const destPath = join(dir, "episode.mkv");
    const seen: number[] = [];

    // A pull that takes longer than one poll: half the bytes, a pause, the rest.
    const adb = {
      pull: async () => {
        await writeFile(destPath, Buffer.alloc(1000));
        await new Promise((resolve) => setTimeout(resolve, 1200));
        await writeFile(destPath, Buffer.alloc(3000));
        return { code: 0, stdout: "", stderr: "" };
      },
    } as unknown as Adb;

    try {
      const transport = new AdbTransport(adb);
      const outcome = await transport.copy({
        serial: "serial",
        srcPath: "/sdcard/Download/episode.mkv",
        destPath,
        root: "/",
        partialBytes: 0,
        size: 3000,
        resumeThreshold: 0.76,
        partialDir: join(dir, "partial"),
        onProgress: (bytes) => seen.push(bytes),
      });

      expect(outcome.status).toBe("copied");
      // A value between empty and complete is the proof it was measured live.
      expect(seen.some((bytes) => bytes > 0 && bytes < 3000)).toBe(true);
      expect(seen.at(-1)).toBe(3000);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
