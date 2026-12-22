/**
 * The dashboard's engine runner: devices -> reconcile -> gather -> plan -> space
 * check -> `runTransfer`, differing from `pull()` only in the `onFileEvent` sink
 * it hands the engine. Reads the engine, never edits it.
 */
import type { Adb, DeviceInfo } from "#lib/device/adb.ts";
import type { ResolvedConfig } from "#lib/config/load.ts";
import { requireDestRoot } from "#lib/config/load.ts";
import { ensureStateDirs } from "#lib/util/fs.ts";
import {
  judgeDestination,
  probeDestination,
  reconcile,
} from "#lib/index/recovery.ts";
import { Journal } from "#lib/index/journal.ts";
import {
  buildPlan,
  destinationsFor,
  snapshotDestinations,
  type PlanResult,
} from "#lib/plan/plan.ts";
import { eligible, scanDevice, type Candidate } from "#lib/scan/scan.ts";
import { isMarkerFile } from "#lib/util/paths.ts";
import { AdbTransport } from "#lib/xfer/adb.ts";
import type { Transport } from "#lib/xfer/transport.ts";
import { runTransfer, type EngineSummary } from "#lib/xfer/engine.ts";
import type { DeleteSource } from "#lib/config/schema.ts";
import { preconditionError } from "#lib/util/errors.ts";
import type { Logger } from "#lib/util/log.ts";
import { realSpawn } from "#lib/util/spawn.ts";

import { TransferSink } from "#lib/serve/sink.ts";

/**
 * The engine polls `shouldStop()` between files only, so pause means "finish the
 * file in flight, then hold". The journal, not this flag, makes a stop resumable.
 */
export interface TransferControl {
  pause(): void;
  resume(): void;
  isPaused(): boolean;
  /**
   * Resolves when the next file may start: at once when running, on resume or
   * stop when paused. Awaiting this is what keeps a paused run alive.
   */
  waitWhilePaused(): Promise<void>;
  /** Ask the engine to finish the file in flight and stop. */
  stop(): void;
  /** True when the user asked to stop (q / Q / Ctrl-C / SIGTERM). */
  stopped(): boolean;
}

export function createControl(): TransferControl {
  let paused = false;
  let stopped = false;
  // Several workers can be waiting at once (one per job), so this is a list.
  let waiters: Array<() => void> = [];
  const open = () => {
    paused = false;
    const waiting = waiters;
    waiters = [];
    for (const resolve of waiting) resolve();
  };
  return {
    pause: () => {
      paused = true;
    },
    resume: open,
    isPaused: () => paused,
    waitWhilePaused: () =>
      paused
        ? new Promise<void>((resolve) => {
            waiters.push(resolve);
          })
        : Promise.resolve(),
    stop: () => {
      stopped = true;
      // A stopped run must be able to end, so stop opens the gate too.
      open();
    },
    stopped: () => stopped,
  };
}

export interface PullRunOptions {
  adb: Adb;
  resolved: ResolvedConfig;
  logger: Logger;
  deviceFilter?: string;
  show?: string;
  sinceSeconds?: number;
  jobs?: number;
  keepSource: boolean;
  deleteSource: boolean;
  /** Source paths removed from this pull by hand; planned, never moved. */
  exclude?: string[];
  control: TransferControl;
}

export interface PullRunHandle {
  /** Resolves with the engine's own summary when the run ends. */
  summary: Promise<EngineSummary>;
  /** The plan, once it exists — the footer wants its destination. */
  plan: Promise<PlanResult>;
}

/**
 * Starts the transfer. Resolves as soon as the engine is running, NOT when it
 * finishes — the screen has to be live for the whole run, which is the entire
 * point of the dashboard.
 */
export async function startPull(
  opts: PullRunOptions,
  sink: TransferSink,
): Promise<PullRunHandle> {
  const { config } = opts.resolved;
  const destRoot = requireDestRoot(config);

  if (opts.keepSource && opts.deleteSource) {
    throw preconditionError(
      "--keep-source and --delete-source cannot both be set",
      "pick one: --keep-source copies and leaves the phone alone, --delete-source copies then deletes",
    );
  }
  const deleteSource: DeleteSource = opts.keepSource
    ? "never"
    : opts.deleteSource
      ? "after-verify"
      : config.delete_source;

  const attached = await opts.adb.devices();
  const ready = attached.filter((d) => d.state === "device");
  if (ready.length === 0) {
    throw preconditionError(
      "no device is attached and authorised",
      "plug in a phone, enable USB debugging, and accept the RSA prompt",
    );
  }

  const filter = opts.deviceFilter;
  const selected = filter
    ? ready.filter(
        (d) =>
          d.id.startsWith(filter) ||
          d.serial === filter ||
          d.model.toLowerCase().includes(filter.toLowerCase()),
      )
    : ready;
  if (selected.length === 0) {
    throw preconditionError(`no attached device matches "${filter}"`);
  }

  const { partial } = await ensureStateDirs(destRoot);
  const journal = Journal.open(destRoot, opts.logger);

  // Recovery first, exactly as pull() does it: a killed transfer must leave a
  // journal the next run can continue from (gate C5).
  const recovery = await reconcile(journal, partial, destRoot);
  if (recovery.interrupted || recovery.missing) {
    sink.onNotice(
      `recovered from a previous run: ${recovery.interrupted} interrupted, ${recovery.missing} missing`,
    );
  }

  const candidates = await gather(opts, selected);
  const [onDisk, destinationRead] = await Promise.all([
    snapshotDestinations(destRoot, destinationsFor(candidates, destRoot)),
    probeDestination(realSpawn, destRoot),
  ]);
  const planResult = buildPlan(candidates, {
    destRoot,
    journal,
    spaceHeadroom: config.space_headroom,
    show: opts.show,
    sinceSeconds: opts.sinceSeconds,
    exclude: new Set(opts.exclude ?? []),
    space: destinationRead,
    onDisk,
  });

  // An unreadable destination refuses here too; `ok` is false for it (R2.4).
  const space = judgeDestination(
    destinationRead,
    planResult.bytesTotal,
    config.space_headroom,
    destRoot,
  );
  if (!space.ok) {
    journal.close();
    throw preconditionError(
      space.reason ?? "destination check failed",
      space.fix ??
        "free space on the drive, or point --dest-root somewhere else",
    );
  }

  // The sink now owns every denominator. Before this line the dashboard has
  // nothing to be honest about.
  const jobs = opts.jobs ?? config.jobs;
  sink.begin(planResult, selected, jobs);

  const transport = new AdbTransport(opts.adb, (path: string) => {
    opts.logger.debug(`partial below threshold — restarting ${path}`);
  });
  const gated: Transport = {
    name: transport.name,
    available: (deviceId) => transport.available(deviceId),
    removeSource: (serial, srcPath) => transport.removeSource(serial, srcPath),
    // The engine checks `shouldStop` between files; this gate is what makes a
    // pause HOLD the run instead of ending it, so resume still has work to do.
    copy: async (req) => {
      await opts.control.waitWhilePaused();
      return transport.copy(req);
    },
  };
  const deviceMap = new Map<string, DeviceInfo>(selected.map((d) => [d.id, d]));

  const summary = runTransfer(planResult, deviceMap, {
    journal,
    transport: gated,
    adb: opts.adb,
    partialDir: partial,
    jobs,
    verify: config.verify,
    deleteSource,
    root: destRoot,
    resumeThreshold: config.resume_threshold,
    logger: opts.logger,
    dryRun: false,
    // Stop only: a pause is held by the copy gate, not by ending the workers.
    shouldStop: () => opts.control.stopped(),
    onFileEvent: (event) => sink.onFileEvent(event),
  })
    .then((s) => {
      sink.finish(s);
      journal.close();
      return s;
    })
    .catch((err: unknown) => {
      journal.close();
      sink.onNotice(err instanceof Error ? err.message : String(err));
      throw err;
    });

  return { summary, plan: Promise.resolve(planResult) };
}

/**
 * Walk the selected devices and return the candidate list.
 *
 * A device with no configured roots is SKIPPED, not an error, and definitely not
 * a reason to start walking all of /sdcard. Mirrors gather() in pull.ts.
 */
async function gather(
  opts: PullRunOptions,
  devices: DeviceInfo[],
): Promise<Candidate[]> {
  const { config } = opts.resolved;
  const all: Candidate[] = [];
  for (const device of devices) {
    const deviceConfig = config.devices[device.id];
    const roots = deviceConfig?.roots ?? [];
    if (roots.length === 0) {
      opts.logger.debug(
        `skipping ${device.model || device.serial}: no roots configured`,
      );
      continue;
    }
    const found = await scanDevice(opts.adb, device, roots, {
      quietSeconds: config.quiet_seconds,
      deviceConfig,
    });
    // The run reaches the engine directly, so markers must be excluded here too:
    // a plan that says "skipped" and a run that copies is the divergence this guards.
    all.push(
      ...found.map((candidate) =>
        isMarkerFile(candidate.srcPath) && candidate.verdict !== "excluded"
          ? {
              ...candidate,
              verdict: "excluded" as const,
              reason: "a folder marker, not media",
            }
          : candidate,
      ),
    );
  }
  return eligible(all);
}
