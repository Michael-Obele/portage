/**
 * The primary transport: plain `adb`, with no phone-side install. `adb pull` has
 * neither resume nor checksum, so the engine supplies both — resume past
 * `resumeThreshold` via `adb exec-out tail -c`, and verify by comparing the
 * phone's `sha256sum` against the local hash.
 */

import { createWriteStream } from "node:fs";
import { once } from "node:events";
import { rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { finished } from "node:stream/promises";

import type { Adb } from "#lib/device/adb.ts";
import { dirname } from "#lib/util/paths.ts";
import { realSpawn, type SpawnFn } from "#lib/util/spawn.ts";
import {
  formatDeadline,
  PROBE_TIMEOUT_MS,
  probe,
  statDrive,
} from "#lib/util/probe.ts";
import type {
  CopyOutcome,
  CopyRequest,
  Transport,
  TransportVerdict,
} from "#lib/xfer/transport.ts";

/** How often a running pull is measured. adb prints no byte count we can read live. */
const PROGRESS_POLL_MS = 1000;

/**
 * No destination growth for this long aborts the pull. 120 s is deliberately
 * generous: the archive drive can block a pull for tens of seconds under three
 * writers, and a killed pull costs the whole file. The total pull timeout stays
 * as the backstop; this is the "the link went quiet" signal.
 */
export const STALL_TIMEOUT_MS = 120_000;

/** Backoff before each retry of one file: two retries, 5 s then 15 s. */
export const RETRY_BACKOFF_MS = [5_000, 15_000] as const;

export interface AdbTransportOptions {
  /** No destination growth for this long aborts the pull. */
  stallMs?: number;
  /** How often the destination is measured while a pull or tail runs. */
  pollMs?: number;
  /** Backoff before each retry. Its length is the retry budget. */
  retryBackoffMs?: readonly number[];
  /** Deadline for one resume tail; defaults to the pull's size-scaled backstop. */
  tailTimeoutMs?: number;
  /** Test seam: the wait between attempts. */
  sleep?: (ms: number) => Promise<void>;
}

export class AdbTransport implements Transport {
  readonly name = "adb" as const;
  constructor(
    private readonly adb: Adb,
    /** Notified when a file needs its partial cleaned up (below threshold). */
    private readonly onRestart?: (path: string) => void,
    private readonly opts: AdbTransportOptions = {},
  ) {}

  async available(_deviceId: string): Promise<TransportVerdict> {
    return this.adb !== null ? { kind: "available" } : { kind: "absent" };
  }

  /**
   * Copy one file, resuming only past `resumeThreshold`. Break-even is ~76 %
   * (resume at 8.6 MB/s vs re-pull at 35.5 MB/s); below it a fresh pull wins and
   * the partial is deleted. A retryable failure is attempted twice more, and the
   * partial left on disk is what lets those retries resume.
   */
  async copy(req: CopyRequest): Promise<CopyOutcome> {
    const backoff = this.opts.retryBackoffMs ?? RETRY_BACKOFF_MS;
    const sleep =
      this.opts.sleep ??
      ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    let last: CopyOutcome | null = null;

    for (let attempt = 0; attempt <= backoff.length; attempt++) {
      if (attempt > 0) {
        await sleep(backoff[attempt - 1] ?? 0);
        const left = await stat(req.destPath).catch(() => null);
        req = { ...req, partialBytes: left?.size ?? 0 };
      }

      const outcome = await this.attempt(req);
      if (outcome.status !== "failed") return outcome;
      // Exit 24 and friends mean the source is gone: another attempt cannot help.
      if (outcome.fatal) return outcome;
      last = outcome;
    }

    return last!;
  }

  /** One pull (or resume tail) with a stall watchdog over the destination size. */
  private async attempt(req: CopyRequest): Promise<CopyOutcome> {
    const destDir = dirname(req.destPath);

    const resumeWorthIt =
      req.partialBytes > 0 &&
      // A file longer than the source cannot be a partial of it: appending
      // would overwrite its head with the tail. Leave it to fail verification.
      req.partialBytes < req.size &&
      req.partialBytes / req.size >= req.resumeThreshold;

    if (req.partialBytes > 0 && !resumeWorthIt) {
      // Too early to be worth resuming — a clean pull beats a slow tail.
      await rm(req.destPath, { force: true });
      this.onRestart?.(req.destPath);
    }

    const stallMs = this.opts.stallMs ?? STALL_TIMEOUT_MS;
    const pollMs = this.opts.pollMs ?? PROGRESS_POLL_MS;
    const controller = new AbortController();
    let stalled = false;
    let lastSize = -1;
    let lastGrowth = Date.now();
    let done = false;

    // adb pull writes straight to the destination and the spawn buffers its
    // stdout, so the file's own size is the only honest live progress.
    const poll = setInterval(() => {
      void stat(req.destPath).then(
        (st) => {
          if (done) return;
          if (st.size > lastSize) {
            lastSize = st.size;
            lastGrowth = Date.now();
            req.onProgress?.(st.size);
          } else if (!stalled && Date.now() - lastGrowth >= stallMs) {
            stalled = true;
            controller.abort();
          }
        },
        () => {},
      );
    }, pollMs);

    const stallOutcome = (code: number): CopyOutcome => ({
      status: "failed",
      reason:
        stallMs >= 1000
          ? `stalled: adb wrote no bytes for ${Math.round(stallMs / 1000)} s`
          : `stalled: adb wrote no bytes for ${stallMs} ms`,
      code,
      fatal: false,
    });

    try {
      if (resumeWorthIt) {
        const outcome = await this.resumeTail(req, controller.signal);
        if (outcome) return outcome;
        // A watchdog kill is a failed file, never a fallback to a fresh pull.
        if (stalled) return stallOutcome(-1);
      }

      const res = await this.adb.pull(
        req.serial,
        req.srcPath,
        destDir,
        true,
        undefined,
        Math.max(600_000, Math.ceil(req.size / 2_000_000)),
        controller.signal,
      );

      if (stalled) return stallOutcome(res.code);

      if (res.code !== 0) {
        return {
          status: "failed",
          reason: `adb pull exited ${res.code}: ${firstLine(res.stderr) || "unknown error"}`,
          code: res.code,
          // Exit 24 from adb means the source vanished — retrying is pointless.
          fatal: res.code === 24,
        };
      }

      const probed = await statDrive(req.root, req.destPath);
      if (probed.kind !== "ok") {
        return {
          status: "failed",
          reason:
            probed.kind === "missing"
              ? `adb pull reported success but ${req.destPath} does not exist`
              : "the destination could not be read; nothing was changed",
          code: res.code,
          fatal: false,
        };
      }
      const stat = probed.value;

      // No flush here: the engine flushes each copy before recording it (R1.1).
      req.onProgress?.(stat.size);
      return { status: "copied", bytes: stat.size };
    } catch (err) {
      return {
        status: "failed",
        reason: err instanceof Error ? err.message : String(err),
        code: -1,
        fatal: false,
      };
    } finally {
      done = true;
      clearInterval(poll);
    }
  }

  /**
   * Append the tail of the remote file to a partial. `tail -c +N` is 1-based, so
   * the offset is `partialBytes + 1`. Returns null on an unclean append so the
   * caller falls back to a full pull instead of accepting a short file.
   */
  private async resumeTail(
    req: CopyRequest,
    signal: AbortSignal,
  ): Promise<CopyOutcome | null> {
    const proc = await this.adb.execOutTail(
      req.serial,
      req.srcPath,
      req.partialBytes,
      { signal },
    );
    // Same backstop as the pull: a tail that trickles forever still ends.
    const deadline =
      this.opts.tailTimeoutMs ??
      Math.max(
        600_000,
        Math.ceil((req.size - req.partialBytes) / 2_000_000),
      );
    const timer = setTimeout(() => {
      try {
        proc.kill("SIGKILL");
      } catch {
        /* already gone */
      }
    }, deadline);

    try {
      // `stdout: "pipe"` guarantees a stream; the union type does not know that.
      const stream = proc.stdout as ReadableStream<Uint8Array>;

      let written = req.partialBytes;
      // `r+` writes from an explicit offset, so the bytes already on disk survive.
      // `Bun.file().writer()` starts at offset 0 and silently overwrites the head
      // of the file it was meant to continue; every resume then failed its hash.
      const sink = createWriteStream(req.destPath, {
        flags: "r+",
        start: req.partialBytes,
      });
      try {
        const reader = stream.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value) continue;
          if (!sink.write(value)) await once(sink, "drain");
          written += value.byteLength;
          req.onProgress?.(written);
        }
        sink.end();
        await finished(sink);
      } catch {
        sink.destroy();
        await stream.cancel().catch(() => {});
        return null;
      }

      const exit = await proc.exited;
      if (exit !== 0) return null;

      // A resumed file that is still short means the device sent less than it
      // claimed. Treat it as a failure, not a success.
      if (written !== req.size) {
        return {
          status: "failed",
          reason: `resume produced ${written} bytes, expected ${req.size}`,
          code: 0,
          fatal: false,
        };
      }

      return { status: "copied", bytes: written };
    } finally {
      clearTimeout(timer);
    }
  }

  async removeSource(serial: string, srcPath: string): Promise<boolean> {
    return await this.adb.removeDeviceFile(serial, srcPath);
  }
}

/**
 * The fallback transport: rsync over an `adb forward` tunnel into Termux. Not the
 * default — a headless sshd is blocked (SELinux, RUN_COMMAND), so it needs a
 * manual tap per device. `-c --checksum-choice=xxh3` is mandatory: without it
 * rsync trusts size+mtime, skips a corrupt-but-identical destination, then deletes.
 */
export class RsyncTransport implements Transport {
  readonly name = "rsync" as const;

  constructor(
    private readonly opts: {
      bin: string;
      port: number;
      user: string;
      partialDir: string;
      spawn?: SpawnFn;
      timeoutMs?: number;
    },
  ) {}

  async available(_deviceId: string): Promise<TransportVerdict> {
    const spawn = this.opts.spawn ?? realSpawn;
    const timeoutMs = this.opts.timeoutMs ?? PROBE_TIMEOUT_MS;
    // Null root: this reads nothing on the archive, so it counts toward no breaker.
    const res = await probe(
      null,
      "rsync --version",
      () => spawn([this.opts.bin, "--version"], { timeoutMs }),
      timeoutMs,
    );
    if (res.kind === "ok") {
      if (res.value.code === 0) return { kind: "available" };
      if (res.value.code === 127) return { kind: "absent" };
      return {
        kind: "failed",
        reason: `rsync --version exited ${res.value.code}`,
      };
    }
    if (res.kind === "missing") return { kind: "absent" };
    if (res.reason === "timeout") {
      return {
        kind: "failed",
        reason: `check failed: no answer within ${formatDeadline(timeoutMs)}`,
      };
    }
    // Spawning a binary that does not exist throws ENOENT.
    if (res.code === "ENOENT") return { kind: "absent" };
    return { kind: "failed", reason: res.message };
  }

  async copy(req: CopyRequest): Promise<CopyOutcome> {
    const args = [
      this.opts.bin,
      "-a",
      "--no-inc-recursive",
      "--info=progress2",
      "--out-format=%i|%n|%l|%b",
      "-c",
      "--checksum-choice=xxh3",
      `--partial-dir=${this.opts.partialDir}`,
      "--exclude=*.part",
      "--exclude=*.tmp",
      "--exclude=*.crdownload",
      "--exclude=*/Android/data/*",
      "-e",
      // No `--remove-source-files`. Ever. See the T1 test in the plan.
      `ssh -p ${this.opts.port} -o Compression=no -o BatchMode=yes -o ServerAliveInterval=10 -o ServerAliveCountMax=3`,
    ];

    const remoteDir = dirname(req.srcPath);
    args.push(
      `${this.opts.user}@127.0.0.1:${remoteDir}/`,
      `${dirname(req.destPath)}/`,
    );

    const res = await Bun.$`${this.opts.bin} ${args.join(" ")}`
      .quiet()
      .nothrow()
      .cwd(process.cwd());

    const exitCode = res.exitCode;
    if (exitCode !== 0) {
      return {
        status: "failed",
        reason: `rsync exited ${exitCode}`,
        code: exitCode ?? -1,
        fatal: false,
      };
    }

    const probed = await statDrive(req.root, req.destPath);
    if (probed.kind !== "ok") {
      return {
        status: "failed",
        reason:
          probed.kind === "missing"
            ? `rsync reported success but ${req.destPath} does not exist`
            : "the destination could not be read; nothing was changed",
        code: 0,
        fatal: false,
      };
    }
    const stat = probed.value;

    // No flush here: the engine flushes each copy before recording it (R1.1).
    return { status: "copied", bytes: stat.size };
  }

  async removeSource(_serial: string, srcPath: string): Promise<boolean> {
    const res =
      await Bun.$`ssh -p ${this.opts.port} -o BatchMode=yes ${this.opts.user}@127.0.0.1 rm -f -- ${srcPath}`
        .quiet()
        .nothrow();
    return res.exitCode === 0;
  }
}

/** First non-empty line of stderr, trimmed — for a one-line failure reason. */
function firstLine(s: string): string {
  return (
    s
      .split("\n")
      .find((l) => l.trim().length > 0)
      ?.trim() ?? ""
  );
}
