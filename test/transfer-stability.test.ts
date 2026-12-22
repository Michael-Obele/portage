/**
 * A pull must not hang a worker: a destination that stops growing is aborted,
 * a transient failure is retried from the partial, and a fatal one is not.
 */
import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Adb } from "#lib/device/adb.ts";
import { AdbTransport } from "#lib/xfer/adb.ts";

function request(destPath: string, overrides: Record<string, unknown> = {}) {
  return {
    serial: "serial",
    srcPath: "/sdcard/Download/episode.mkv",
    destPath,
    root: "/",
    partialBytes: 0,
    size: 1000,
    resumeThreshold: 0.76,
    partialDir: join(destPath, "..", "partial"),
    ...overrides,
  };
}

describe("transfer stability", () => {
  test("a pull that stops growing is aborted after the stall window and fails", async () => {
    const dir = await mkdtemp(join(tmpdir(), "portage-stall-"));
    const destPath = join(dir, "episode.mkv");
    let calls = 0;

    const adb = {
      pull: async (
        _s: string,
        _src: string,
        _dir: string,
        _preserve: boolean,
        _onp: unknown,
        _timeout: number,
        signal?: AbortSignal,
      ) => {
        calls++;
        await writeFile(destPath, Buffer.alloc(100));
        if (!signal) return { code: 0, stdout: "", stderr: "" };
        // Never finishes on its own: only the watchdog can end this pull.
        await new Promise<void>((resolve) => {
          if (signal.aborted) resolve();
          else signal.addEventListener("abort", () => resolve(), { once: true });
        });
        return { code: 143, stdout: "", stderr: "killed by watchdog" };
      },
    } as unknown as Adb;

    try {
      const transport = new AdbTransport(adb, undefined, {
        stallMs: 60,
        pollMs: 10,
        retryBackoffMs: [0, 0],
        sleep: async () => {},
      });
      const outcome = await transport.copy(request(destPath));

      expect(outcome.status).toBe("failed");
      if (outcome.status === "failed") {
        expect(outcome.reason).toMatch(/stalled|no bytes/i);
        expect(outcome.fatal).toBe(false);
      }
      // Bounded: the first attempt plus exactly two retries.
      expect(calls).toBe(3);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("a transient failure is retried and the retry resumes the partial", async () => {
    const dir = await mkdtemp(join(tmpdir(), "portage-retry-"));
    const destPath = join(dir, "episode.mkv");
    let pulls = 0;
    let tails = 0;

    const adb = {
      pull: async () => {
        pulls++;
        // First attempt dies after 80 % is on disk; a re-pull would lose it.
        await writeFile(destPath, Buffer.alloc(800));
        return { code: 1, stdout: "", stderr: "connection reset" };
      },
      execOutTail: async (_s: string, _p: string, skip: number) => {
        tails++;
        expect(skip).toBe(800);
        const stdout = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array(200));
            controller.close();
          },
        });
        return { stdout, exited: Promise.resolve(0), kill() {} };
      },
    } as unknown as Adb;

    try {
      const transport = new AdbTransport(adb, undefined, {
        retryBackoffMs: [0, 0],
        sleep: async () => {},
      });
      const outcome = await transport.copy(request(destPath));

      expect(outcome.status).toBe("copied");
      expect(tails).toBe(1);
      // The retry appended to the partial instead of pulling from zero again.
      expect(pulls).toBe(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("a fatal adb outcome is not retried", async () => {
    const dir = await mkdtemp(join(tmpdir(), "portage-fatal-"));
    const destPath = join(dir, "gone.mkv");
    let calls = 0;

    const adb = {
      pull: async () => {
        calls++;
        return { code: 24, stdout: "", stderr: "remote object does not exist" };
      },
    } as unknown as Adb;

    try {
      const transport = new AdbTransport(adb, undefined, {
        retryBackoffMs: [0, 0],
        sleep: async () => {},
      });
      const outcome = await transport.copy(request(destPath));

      expect(outcome.status).toBe("failed");
      if (outcome.status === "failed") expect(outcome.fatal).toBe(true);
      expect(calls).toBe(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("a hung resume tail is killed at its deadline instead of blocking forever", async () => {
    const dir = await mkdtemp(join(tmpdir(), "portage-tail-"));
    const destPath = join(dir, "episode.mkv");
    await writeFile(destPath, Buffer.alloc(800));
    let killed = false;
    let pulls = 0;

    const adb = {
      pull: async () => {
        pulls++;
        await writeFile(destPath, Buffer.alloc(1000));
        return { code: 0, stdout: "", stderr: "" };
      },
      execOutTail: async () => {
        let close!: () => void;
        let exit!: (code: number) => void;
        const stdout = new ReadableStream<Uint8Array>({
          start(controller) {
            close = () => controller.close();
          },
        });
        const exited = new Promise<number>((resolve) => {
          exit = resolve;
        });
        let closed = false;
        const finish = (code: number) => {
          if (closed) return;
          closed = true;
          close();
          exit(code);
        };
        // Without a deadline this is where the test would otherwise hang.
        setTimeout(() => finish(0), 1000);
        return {
          stdout,
          exited,
          kill() {
            killed = true;
            finish(143);
          },
        };
      },
    } as unknown as Adb;

    try {
      const transport = new AdbTransport(adb, undefined, {
        tailTimeoutMs: 50,
        retryBackoffMs: [0, 0],
        sleep: async () => {},
      });
      const outcome = await transport.copy(
        request(destPath, { partialBytes: 800 }),
      );

      expect(killed).toBe(true);
      // The dead tail falls back to a full pull, which succeeds.
      expect(pulls).toBe(1);
      expect(outcome.status).toBe("copied");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
