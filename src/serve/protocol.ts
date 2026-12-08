/**
 * The wire protocol: one JSON object per line, both directions, strict both ways.
 *
 * A `v` mismatch is fatal and an unknown command key rejects the command, never a
 * no-op. Payloads are the engine's own types, and nothing here prints.
 */
import * as v from "valibot";

import type { PortageConfig } from "#lib/config/schema.ts";
import type { DeviceInfo } from "#lib/device/adb.ts";
import type { Volume } from "#lib/device/volumes.ts";
import type { RunRow, TransferRow } from "#lib/index/journal.ts";
import type { PlanResult } from "#lib/plan/plan.ts";
import type { Candidate, Verdict } from "#lib/scan/scan.ts";
import type {
  DeviceRow,
  FileRow,
  Overall,
  ScreenName,
} from "#lib/serve/view.svelte.ts";
import type { EngineSummary, FileEvent } from "#lib/xfer/engine.ts";
import type { PurgeCandidate } from "#lib/xfer/purge.ts";
import type { SendOutcome, SendPlan, SendRunState } from "#lib/send/types.ts";

export const PROTOCOL_VERSION = 1;

/**
 * The schema validates the frame as a whole; the fields live in the engine type,
 * so a renamed field changes this frame's type instead of drifting from it.
 */
export function enginePayload<T>(label: string) {
  return v.custom<T>(() => true, label);
}

// --- the error shape --------------------------------------------------------

/**
 * `fix` is always present — empty when there is no advice — because a missing key
 * and "no advice" must not look the same, and a stack trace never travels here.
 */
export const ErrorShapeSchema = v.strictObject({
  code: v.number(),
  message: v.string(),
  fix: v.string(),
});
export type WireError = v.InferOutput<typeof ErrorShapeSchema>;

// --- the envelope (UI -> engine) --------------------------------------------

/** The one envelope every command uses. Extra keys are a rejected command. */
export const EnvelopeSchema = v.strictObject({
  v: v.literal(PROTOCOL_VERSION),
  id: v.pipe(v.string(), v.minLength(1, "every command needs an id")),
  type: v.pipe(v.string(), v.minLength(1, "every command needs a type")),
  args: v.optional(v.unknown(), {}),
});

/** `{}` for the commands that take nothing. Still strict: `{}` or nothing. */
const EmptyArgs = v.strictObject({});

// --- send (R15) ---------------------------------------------------------------

/** A drive folder is relative to the archive; a phone folder is absolute. */
export const SendSourceSchema = v.variant("kind", [
  v.strictObject({ kind: v.literal("drive"), folder: v.string() }),
  v.strictObject({
    kind: v.literal("phone"),
    deviceId: v.string(),
    folder: v.string(),
  }),
]);
export const SendTargetSchema = v.strictObject({
  deviceId: v.string(),
  folder: v.string(),
});
const SendFoldersSchema = v.variant("side", [
  v.strictObject({ side: v.literal("drive"), folder: v.optional(v.string()) }),
  v.strictObject({
    side: v.literal("phone"),
    deviceId: v.string(),
    path: v.string(),
  }),
]);
const sendIdSchema = v.pipe(
  v.string(),
  v.minLength(1, "a send needs a sendId"),
);

const sinceSchema = v.optional(v.string());
const deviceFilterSchema = v.optional(v.string());
const jobsSchema = v.optional(
  v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(8)),
);

/**
 * The keys here are the command list; a type absent from this map is answered
 * with `ok: false` and the list of what exists, so a UI typo is readable.
 */
export const ArgsSchemas = {
  "volumes.list": EmptyArgs,
  "devices.list": EmptyArgs,

  "config.get": v.strictObject({ key: v.optional(v.string()) }),
  "config.set": v.strictObject({
    key: v.pipe(v.string(), v.minLength(1, "config.set needs a key")),
    value: v.unknown(),
  }),

  "status.get": v.strictObject({
    run: v.optional(v.nullable(v.number())),
    limit: v.optional(
      v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(500)),
    ),
  }),

  doctor: v.strictObject({ bench: v.optional(v.boolean(), false) }),
  "db.export": v.strictObject({
    path: v.pipe(v.string(), v.minLength(1, "db.export needs a path")),
  }),

  browse: v.strictObject({
    device: deviceFilterSchema,
    path: v.pipe(v.string(), v.minLength(1, "browse needs a path")),
    depth: v.optional(
      v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(4)),
      1,
    ),
  }),

  scan: v.strictObject({
    device: deviceFilterSchema,
    show: v.optional(v.string()),
    since: sinceSchema,
  }),
  plan: v.strictObject({
    device: deviceFilterSchema,
    show: v.optional(v.string()),
    since: sinceSchema,
    jobs: jobsSchema,
    overwrite: v.optional(v.boolean(), false),
    // Source paths a person removed from this pull. Still planned, never moved.
    exclude: v.optional(v.array(v.string()), []),
  }),

  "pull.start": v.strictObject({
    device: deviceFilterSchema,
    show: v.optional(v.string()),
    since: sinceSchema,
    jobs: jobsSchema,
    exclude: v.optional(v.array(v.string()), []),
    // The mode names the deletion decision, which is the only thing that
    // differs between "copy and keep" and "copy then delete after proof".
    mode: v.optional(
      v.union([v.literal("delete-after-verify"), v.literal("keep")]),
      "keep",
    ),
  }),
  "pull.pause": EmptyArgs,
  "pull.resume": EmptyArgs,
  "pull.stop": EmptyArgs,

  "dupes.scan": v.strictObject({
    tier: v.optional(v.union([v.literal(1), v.literal(2)])),
    /**
     * What to compare. `name-and-size` (the default) reads no file content, so
     * a whole drive finishes in seconds instead of hours of hashing.
     */
    mode: v.optional(v.picklist(["identical", "name", "name-and-size"])),
    /** How close two names must be for the name modes. */
    similarity: v.optional(v.picklist(["exact", "high", "medium", "loose"])),
    roots: v.optional(v.array(v.string())),
    /**
     * Re-read the drive. `false` reuses the walk this engine already did, which
     * is what makes changing the mode or the similarity bar instant.
     */
    refresh: v.optional(v.boolean(), true),
  }),
  /**
   * A scan is backgrounded precisely so this line can be read: an awaited
   * whole-drive scan would look like a dead app.
   */
  "dupes.cancel": v.strictObject({
    scanId: v.optional(v.string()),
  }),
  "dupes.apply": v.strictObject({
    scanId: v.pipe(v.string(), v.minLength(1, "dupes.apply needs a scanId")),
    keys: v.pipe(
      v.array(v.string()),
      v.minLength(1, "dupes.apply needs at least one key"),
    ),
    confirm: v.optional(v.string()),
  }),

  "purge.plan": v.strictObject({ verifyHash: v.optional(v.boolean(), false) }),
  "purge.apply": v.strictObject({
    planId: v.pipe(v.string(), v.minLength(1, "purge.apply needs a planId")),
    keys: v.pipe(
      v.array(v.string()),
      v.minLength(1, "purge.apply needs at least one key"),
    ),
    confirm: v.optional(v.string()),
  }),

  /**
   * A duplicate is moved to `.portage/trash/<date>/`, freeing nothing on the same
   * drive; this is the read that says how much is waiting, and `trash.empty` is
   * the one permanent delete.
   */
  "trash.status": EmptyArgs,
  "trash.empty": v.strictObject({
    trashId: v.pipe(v.string(), v.minLength(1, "trash.empty needs a trashId")),
    /**
     * Which day folders to empty.
     *
     * Omitted means EVERY day folder; an array (even an empty one) means exactly
     * those, so `{ days: [], loose: true }` is "the files loose in the trash".
     */
    days: v.optional(v.array(v.string())),
    /** Include files sitting directly in the trash root, outside any day. */
    loose: v.optional(v.boolean(), false),
    /**
     * Delete files whose move record is gone (a restart, an older build, the
     * register cap) when a same-size copy still sits at the original path.
     */
    forgetUnrecorded: v.optional(v.boolean(), false),
    confirm: v.optional(v.string()),
  }),

  /**
   * THE undo: keys only, from the engine's own move list, so a typed path cannot
   * make the engine write. No typed-word gate — this is the inverse of a delete —
   * but it never overwrites: a file that reappeared is refused, not replaced.
   */
  "trash.restore": v.strictObject({
    keys: v.pipe(
      v.array(v.string()),
      v.minLength(1, "trash.restore needs at least one key"),
    ),
  }),

  "send.plan": v.strictObject({
    source: SendSourceSchema,
    target: SendTargetSchema,
    replace: v.optional(v.boolean(), false),
    move: v.optional(v.boolean(), false),
  }),
  "send.confirm": v.strictObject({
    sendId: sendIdSchema,
    confirm: v.string(),
  }),
  "send.cancel": v.strictObject({ sendId: sendIdSchema }),
  "send.folders": SendFoldersSchema,

  shutdown: EmptyArgs,
} as const;

export type CommandType = keyof typeof ArgsSchemas;
export const COMMAND_TYPES = Object.keys(ArgsSchemas) as CommandType[];

export function isCommandType(type: string): type is CommandType {
  return Object.hasOwn(ArgsSchemas, type);
}

/** The validated `args` for one command. Handlers are typed from this. */
export type ArgsFor<T extends CommandType> = v.InferOutput<
  (typeof ArgsSchemas)[T]
>;

// --- frames (engine -> UI) --------------------------------------------------

/** The fixed head of every frame. One place, so no writer can forget `v`. */
function frameHeader<T extends string>(type: T) {
  return {
    v: v.literal(PROTOCOL_VERSION),
    type: v.literal(type),
  };
}

/** Once, at startup. Everything the shell needs to decide what to draw. */
export const ReadyFrameSchema = v.strictObject({
  ...frameHeader("ready"),
  protocolVersion: v.number(),
  engineVersion: v.string(),
  platform: v.string(),
  adbFound: v.boolean(),
  /** Absolute path of the binary that will be used, or null. */
  adbPath: v.nullable(v.string()),
  /** Why that binary: the config value, `PATH`, the SDK search, or nothing. */
  adbSource: v.picklist(["config", "path", "search", "none"]),
  destinationConfigured: v.boolean(),
});

export const NoticeLevels = ["info", "warn", "error"] as const;
export const LogLevels = ["debug", "info", "warn", "error"] as const;
export type NoticeLevel = (typeof NoticeLevels)[number];
export type FrameLogLevel = (typeof LogLevels)[number];

/** A human sentence for the toast strip, with a level. */
export const NoticeFrameSchema = v.strictObject({
  ...frameHeader("notice"),
  level: v.picklist(NoticeLevels),
  message: v.string(),
});

/** Diagnostics worth keeping. NEVER the primary error channel. */
export const LogFrameSchema = v.strictObject({
  ...frameHeader("log"),
  level: v.picklist(LogLevels),
  message: v.string(),
});

/** The resolved config plus the precedence source per key. */
export const ConfigFrameSchema = v.strictObject({
  ...frameHeader("config"),
  config: enginePayload<PortageConfig>("PortageConfig"),
  origins: enginePayload<Record<string, string>>("config origins"),
  sources: v.strictObject({
    userPath: v.string(),
    drivePath: v.nullable(v.string()),
  }),
});

export const DevicesFrameSchema = v.strictObject({
  ...frameHeader("devices"),
  devices: enginePayload<DeviceInfo[]>("DeviceInfo[]"),
});

export const VolumesFrameSchema = v.strictObject({
  ...frameHeader("volumes"),
  volumes: enginePayload<Volume[]>("Volume[]"),
});

/** Candidates with verdict + reason, and the summary counts. */
export const ScanFrameSchema = v.strictObject({
  ...frameHeader("scan"),
  candidates: enginePayload<Candidate[]>("Candidate[]"),
  counts: enginePayload<Record<Verdict, number>>("verdict counts"),
});

export const PlanFrameSchema = v.strictObject({
  ...frameHeader("plan"),
  plan: enginePayload<PlanResult>("PlanResult"),
});

/** A full snapshot of the run view. `v`/`type` plus `snapshot()`. */
export const StateFrameSchema = v.strictObject({
  ...frameHeader("state"),
  screen: enginePayload<ScreenName>("ScreenName"),
  rows: enginePayload<FileRow[]>("FileRow[]"),
  overall: enginePayload<Overall>("Overall"),
  devices: enginePayload<DeviceRow[]>("DeviceRow[]"),
  notice: v.nullable(v.string()),
});
export type StatePayload = Omit<
  v.InferOutput<typeof StateFrameSchema>,
  "v" | "type"
>;

/** Once, at the end of a run: the engine's own summary. */
export const RunFrameSchema = v.strictObject({
  ...frameHeader("run"),
  summary: enginePayload<EngineSummary>("EngineSummary"),
});

/**
 * The duplicate report, with an opaque `key` per member: the UI sends keys back,
 * never paths, so a buggy renderer cannot construct a delete set.
 */
export const WireDupeMemberSchema = v.strictObject({
  key: v.string(),
  path: v.string(),
  relative: v.string(),
  size: v.number(),
  hash: v.nullable(v.string()),
  keep: v.boolean(),
  score: v.nullable(v.string()),
  scoreReason: v.nullable(v.string()),
  suspicious: v.nullable(v.string()),
});
export type WireDupeMember = v.InferOutput<typeof WireDupeMemberSchema>;

export const WireDupeGroupSchema = v.strictObject({
  id: v.number(),
  tier: v.union([v.literal(1), v.literal(2), v.literal(3)]),
  reason: v.string(),
  label: v.nullable(v.string()),
  members: v.array(WireDupeMemberSchema),
  reclaimableBytes: v.number(),
});
export type WireDupeGroup = v.InferOutput<typeof WireDupeGroupSchema>;

/**
 * How a scan reached the filesystem. `via: "glob"` is the built-in walker:
 * correct, and 40x slower on a FUSE mount (178 s against 4 s, measured).
 */
export const ScanIoSummarySchema = v.strictObject({
  via: v.picklist(["scanner", "glob"]),
  elapsedMs: v.number(),
  dirs: v.number(),
  errors: v.array(v.strictObject({ path: v.string(), reason: v.string() })),
  errorCount: v.number(),
  deepest: v.nullable(
    v.strictObject({ relative: v.string(), depth: v.number() }),
  ),
  depthLimited: v.number(),
  scannerError: v.nullable(v.string()),
});
export type WireScanIoSummary = v.InferOutput<typeof ScanIoSummarySchema>;

export const DupesFrameSchema = v.strictObject({
  ...frameHeader("dupes"),
  scanId: v.string(),
  groups: v.array(WireDupeGroupSchema),
  tier1Count: v.number(),
  tier2Count: v.number(),
  /** Name groups: same or similar name, no bytes compared. */
  tier3Count: v.optional(v.number(), 0),
  /** What the scan compared, so the screen can say it without guessing. */
  mode: v.optional(
    v.picklist(["identical", "name", "name-and-size"]),
    "identical",
  ),
  level: v.optional(v.picklist(["exact", "high", "medium", "loose"]), "high"),
  /** Distinct names the fuzzy stage looked at. Zero for a hashing scan. */
  comparedNames: v.optional(v.number(), 0),
  /** True when the fuzzy budget stopped early: near-misses may be missing. */
  fuzzyBudgetExhausted: v.optional(v.boolean(), false),
  /**
   * How the scan ended. `done` carries a report; `cancelled` and `failed` do
   * not, and a screen must not paint them over an existing report.
   */
  phase: v.optional(v.picklist(["done", "cancelled", "failed"]), "done"),
  message: v.optional(v.nullable(v.string()), null),
  durationMs: v.optional(v.number(), 0),
  /** True when the walk was reused, so the report can say it is cached. */
  walkCached: v.optional(v.boolean(), false),
  reclaimableBytes: v.number(),
  scannedFiles: v.number(),
  scannedBytes: v.number(),
  truncated: v.array(v.string()),
  unparsed: v.array(v.string()),
  /** Files the hasher could not read, so they were never compared. */
  unreadableFiles: v.number(),
  /** How the tree was walked, so a slow scan can explain itself. */
  io: ScanIoSummarySchema,
});

/** Purge candidates with their proof, and a key per candidate. */
export const WirePurgeCandidateSchema = v.strictObject({
  key: v.string(),
  deviceId: v.string(),
  serial: v.string(),
  srcPath: v.string(),
  destPath: v.string(),
  size: v.number(),
  proof: v.picklist(["journal-hash", "recomputed-hash"]),
  hash: v.string(),
});
export type WirePurgeCandidate = v.InferOutput<typeof WirePurgeCandidateSchema>;

/** Compile-time drift guard: the wire candidate must still BE a PurgeCandidate. */
type Extends<A extends B, B> = true;
type _PurgeCandidatePin = Extends<WirePurgeCandidate, PurgeCandidate>;

export const PurgePlanFrameSchema = v.strictObject({
  ...frameHeader("purgePlan"),
  planId: v.string(),
  eligible: v.array(WirePurgeCandidateSchema),
  refused: v.array(v.strictObject({ srcPath: v.string(), reason: v.string() })),
  bytesReclaimed: v.number(),
});

export const DoctorCheckSchema = v.strictObject({
  status: v.picklist(["ok", "warn", "fail", "info"]),
  label: v.string(),
  value: v.string(),
  fix: v.nullable(v.string()),
});
export type DoctorCheck = v.InferOutput<typeof DoctorCheckSchema>;

export const DoctorFrameSchema = v.strictObject({
  ...frameHeader("doctor"),
  ok: v.boolean(),
  checks: v.array(DoctorCheckSchema),
});

export const StatusFrameSchema = v.strictObject({
  ...frameHeader("status"),
  archive: v.strictObject({ files: v.number(), bytes: v.number() }),
  counts: v.record(v.string(), v.number()),
  pending: enginePayload<TransferRow[]>("pending purge rows"),
  runs: enginePayload<RunRow[]>("RunRow[]"),
  recent: enginePayload<TransferRow[]>("TransferRow[]"),
  /** Present and true once the destination's breaker has tripped (R2.12). */
  driveUnreadable: v.optional(v.boolean()),
});

export const BrowseEntrySchema = v.strictObject({
  name: v.string(),
  path: v.string(),
  kind: v.picklist(["dir", "file"]),
  /** Bytes for a file, null for a directory. Never a guessed size. */
  size: v.nullable(v.number()),
  /** 0 for the level itself, 1 for its children. */
  depth: v.number(),
});
export type BrowseEntry = v.InferOutput<typeof BrowseEntrySchema>;

export const BrowseFrameSchema = v.strictObject({
  ...frameHeader("browse"),
  path: v.string(),
  depth: v.number(),
  entries: v.array(BrowseEntrySchema),
  total: v.number(),
  truncated: v.boolean(),
});

/**
 * The confirmation gate, emitted before anything moves: `confirm` on the
 * follow-up call must equal `actionId`, and the paths are the engine's own.
 */
export const NeedsConfirmFrameSchema = v.strictObject({
  ...frameHeader("needsConfirm"),
  actionId: v.string(),
  action: v.picklist([
    "dupes.apply",
    "purge.apply",
    "trash.empty",
    "send.start",
  ]),
  paths: v.array(v.string()),
  count: v.number(),
  bytes: v.number(),
  /** Where a move goes; null for a purge, which deletes rather than moves. */
  trashDir: v.nullable(v.string()),
});

/**
 * The drive's trash, as one frame.
 *
 * Every number a screen shows comes from here, so "reclaimable" and "in the
 * trash" can never drift from what emptying would actually free.
 */
export const TrashFrameSchema = v.strictObject({
  ...frameHeader("trash"),
  trashId: v.string(),
  root: v.string(),
  exists: v.boolean(),
  days: v.array(
    v.strictObject({
      date: v.string(),
      path: v.string(),
      files: v.number(),
      bytes: v.number(),
    }),
  ),
  looseFiles: v.number(),
  looseBytes: v.number(),
  totalFiles: v.number(),
  totalBytes: v.number(),
  /** Set when part of the trash could not be read — never means "empty". */
  unreadable: v.optional(v.string()),
  /**
   * What this engine moved here, newest first, so it can be put back.
   *
   * Optional: a hand-built fixture (and an engine with nothing moved yet) sends
   * none. A key names no path; `relative` is the display text.
   */
  moves: v.optional(
    v.array(
      v.strictObject({
        key: v.string(),
        relative: v.string(),
        name: v.string(),
        size: v.number(),
        day: v.string(),
        at: v.number(),
      }),
    ),
    [],
  ),
});
export type TrashFramePayload = Omit<
  v.InferOutput<typeof TrashFrameSchema>,
  "v" | "type"
>;

/** A plan the owner can read before anything is written. */
export const SendPlanFrameSchema = v.strictObject({
  ...frameHeader("sendPlan"),
  plan: enginePayload<SendPlan>("SendPlan"),
});
export type SendPlanFramePayload = Omit<
  v.InferOutput<typeof SendPlanFrameSchema>,
  "v" | "type"
>;

/** Progress of a running send, about ten times a second. */
export const SendRunFrameSchema = v.strictObject({
  ...frameHeader("sendRun"),
  run: enginePayload<SendRunState>("SendRunState"),
});
export type SendRunFramePayload = Omit<
  v.InferOutput<typeof SendRunFrameSchema>,
  "v" | "type"
>;

/** Once, when a send settles: finished, cancelled, refused, or expired. */
export const SendResultFrameSchema = v.strictObject({
  ...frameHeader("sendResult"),
  outcome: enginePayload<SendOutcome>("SendOutcome"),
});
export type SendResultFramePayload = Omit<
  v.InferOutput<typeof SendResultFrameSchema>,
  "v" | "type"
>;

/** Exactly one per command id, always — including on failure. */
export const AnswerFrameSchema = v.strictObject({
  ...frameHeader("answer"),
  id: v.string(),
  ok: v.boolean(),
  data: v.optional(v.unknown()),
  error: v.optional(ErrorShapeSchema),
});

/** Terminal frame: the process exits 0 after this. */
export const ByeFrameSchema = v.strictObject({ ...frameHeader("bye") });

export const FRAME_SCHEMAS = {
  ready: ReadyFrameSchema,
  notice: NoticeFrameSchema,
  log: LogFrameSchema,
  config: ConfigFrameSchema,
  devices: DevicesFrameSchema,
  volumes: VolumesFrameSchema,
  scan: ScanFrameSchema,
  plan: PlanFrameSchema,
  state: StateFrameSchema,
  run: RunFrameSchema,
  dupes: DupesFrameSchema,
  purgePlan: PurgePlanFrameSchema,
  doctor: DoctorFrameSchema,
  trash: TrashFrameSchema,
  status: StatusFrameSchema,
  browse: BrowseFrameSchema,
  needsConfirm: NeedsConfirmFrameSchema,
  answer: AnswerFrameSchema,
  bye: ByeFrameSchema,
  sendPlan: SendPlanFrameSchema,
  sendRun: SendRunFrameSchema,
  sendResult: SendResultFrameSchema,
} as const;

export type FrameType = keyof typeof FRAME_SCHEMAS;

/** The union of every frame, derived from the schemas by name. */
export type WireFrame = {
  [K in FrameType]: v.InferOutput<(typeof FRAME_SCHEMAS)[K]>;
}[FrameType];

/**
 * Parse a frame off the wire, dispatching on its `type`.
 *
 * Used by the tests and by any future replay harness. A frame whose type is not
 * in the table is an explicit failure, not a silent pass.
 */
export function parseFrame(
  value: unknown,
): { ok: true; frame: WireFrame } | { ok: false; issues: string[] } {
  const type =
    typeof value === "object" && value !== null && "type" in value
      ? String((value as { type: unknown }).type)
      : "";
  const schema = (FRAME_SCHEMAS as Record<string, unknown>)[type];
  if (schema === undefined) {
    return { ok: false, issues: [`unknown frame type: "${type}"`] };
  }
  const result = v.safeParse(schema as v.GenericSchema, value);
  if (!result.success) {
    return {
      ok: false,
      issues: result.issues.map(
        (i) =>
          `${i.path?.map((p) => String(p.key)).join(".") ?? ""}: ${i.message}`,
      ),
    };
  }
  return { ok: true, frame: result.output as WireFrame };
}

/** Human line for a transfer event. `log` frames use it; nothing else does. */
export function describeFileEvent(event: FileEvent): string {
  switch (event.type) {
    case "start":
      return `start ${event.file.candidate.srcPath}`;
    case "progress":
      return `progress ${event.bytes}/${event.total} ${event.file.candidate.srcPath}`;
    case "verified":
      return `verified ${event.file.destPath}`;
    case "deleted":
      return `deleted the phone copy of ${event.file.candidate.srcPath}`;
    case "failed":
      return `failed ${event.file.candidate.srcPath}: ${event.reason}`;
    case "skipped":
      return `skipped ${event.file.candidate.srcPath}: ${event.reason}`;
  }
}

// --- frame payloads, for the writers ----------------------------------------
// The `v`/`type` head is the writer's job, so these derive everything else: a
// writer cannot invent a field the schema would reject.

export type ReadyFramePayload = Omit<
  v.InferOutput<typeof ReadyFrameSchema>,
  "v" | "type"
>;
export type ConfigFramePayload = Omit<
  v.InferOutput<typeof ConfigFrameSchema>,
  "v" | "type"
>;
export type ScanFramePayload = Omit<
  v.InferOutput<typeof ScanFrameSchema>,
  "v" | "type"
>;
export type DupesFramePayload = Omit<
  v.InferOutput<typeof DupesFrameSchema>,
  "v" | "type"
>;
export type PurgePlanFramePayload = Omit<
  v.InferOutput<typeof PurgePlanFrameSchema>,
  "v" | "type"
>;
export type DoctorFramePayload = Omit<
  v.InferOutput<typeof DoctorFrameSchema>,
  "v" | "type"
>;
export type StatusFramePayload = Omit<
  v.InferOutput<typeof StatusFrameSchema>,
  "v" | "type"
>;
export type BrowseFramePayload = Omit<
  v.InferOutput<typeof BrowseFrameSchema>,
  "v" | "type"
>;
export type NeedsConfirmFramePayload = Omit<
  v.InferOutput<typeof NeedsConfirmFrameSchema>,
  "v" | "type"
>;
export type AnswerFramePayload = Omit<
  v.InferOutput<typeof AnswerFrameSchema>,
  "v" | "type"
>;
