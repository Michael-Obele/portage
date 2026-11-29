/**
 * The one place that spawns processes. Every adapter takes an injectable spawn,
 * which is what lets the state machine be tested against fake `adb`/`rsync`
 * scripts. stdin is always `"ignore"`: `adb shell` otherwise inherits it and
 * swallows the rest of a loop's input.
 */

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
  /** Wall-clock duration in ms, measured around the whole spawn. */
  durationMs: number;
  /** Signal that killed the process, if any. */
  signal?: string;
}

export interface RunOptions {
  cwd?: string;
  env?: Record<string, string | undefined>;
  /** Hard cap. Default 120 s — long enough for a phone-side walk, short enough to not hang. */
  timeoutMs?: number;
  /** Called with stdout once the process exits. */
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
  /** Called once the process starts, with the handle for abort/kill. */
  onStart?: (proc: Bun.Subprocess) => void;
  /** Aborting kills the child; the call still resolves, with a non-zero code. */
  signal?: AbortSignal;
}

export type SpawnFn = (cmd: string[], opts?: RunOptions) => Promise<RunResult>;

const DEFAULT_TIMEOUT_MS = 120_000;

/** Shared subprocess killer used by both the signal path and the timeout path. */
function terminate(proc: Bun.Subprocess): void {
  try {
    proc.kill();
  } catch {
    /* already gone */
  }
  try {
    proc.kill("SIGKILL");
  } catch {
    /* already gone */
  }
}

export const realSpawn: SpawnFn = async (cmd, opts = {}) => {
  const started = Bun.nanoseconds();
  const proc = Bun.spawn(cmd, {
    cwd: opts.cwd,
    env: { ...Bun.env, ...opts.env } as Record<string, string>,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });

  opts.onStart?.(proc);

  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    terminate(proc);
  }, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const onAbort = () => terminate(proc);
  if (opts.signal?.aborted) onAbort();
  else opts.signal?.addEventListener("abort", onAbort, { once: true });

  // Drain both pipes concurrently — reading one to completion first would
  // deadlock as soon as the other filled its pipe buffer.
  const [stdout, stderr, exit] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);

  clearTimeout(timer);
  opts.signal?.removeEventListener("abort", onAbort);

  // Replay the text to the listeners: we buffered for simplicity, and the
  // consumers (progress parsers) only need chunk ordering, which is preserved.
  if (opts.onStdout && stdout) opts.onStdout(stdout);
  if (opts.onStderr && stderr) opts.onStderr(stderr);

  const result: RunResult = {
    code: timedOut ? 124 : (exit ?? 0),
    stdout,
    stderr,
    durationMs: (Bun.nanoseconds() - started) / 1_000_000,
  };
  if (timedOut) result.signal = "TIMEOUT";
  return result;
};

/**
 * Single-quote one argument for the device's shell.
 *
 * Mirrors `sq()` in scripts/apull.sh: an embedded single quote becomes `'\''`.
 */
export function quoteShellArg(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/** Strip the `\r` that every Android shell command emits over adb. */
export function stripCR(s: string): string {
  return s.replace(/\r/g, "");
}

/**
 * Resolve an executable to an absolute path, honouring a config override, and
 * return the path `Bun.which` found rather than what was asked for. `env` is for
 * tests that sandbox `PATH`.
 */
export async function resolveBinary(
  cmd: string,
  configuredPath = "",
  env: Record<string, string | undefined> = Bun.env,
): Promise<string | null> {
  const options = env.PATH ? { PATH: env.PATH } : undefined;
  if (configuredPath) {
    return (await Bun.which(configuredPath, options)) ?? null;
  }
  return (await Bun.which(cmd, options)) ?? null;
}
