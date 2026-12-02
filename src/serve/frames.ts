/**
 * One writer per frame type; each writes exactly one JSON line to an injected
 * sink, so a test captures the wire with no process, window or phone.
 *
 * Nothing here prints: stdout is the protocol, and a stray print corrupts a frame.
 */
import { view, type DeviceRow, type FileRow, type Overall } from "#lib/serve/view.svelte.ts";
import type { PortageConfig } from "#lib/config/schema.ts";
import type { DeviceInfo } from "#lib/device/adb.ts";
import type { Volume } from "#lib/device/volumes.ts";
import type { PlanResult } from "#lib/plan/plan.ts";
import type { EngineSummary } from "#lib/xfer/engine.ts";
import type { SendOutcome } from "#lib/send/types.ts";

import {
  PROTOCOL_VERSION,
  type AnswerFramePayload,
  type BrowseFramePayload,
  type ConfigFramePayload,
  type DoctorFramePayload,
  type DupesFramePayload,
  type FrameLogLevel,
  type NeedsConfirmFramePayload,
  type NoticeLevel,
  type PurgePlanFramePayload,
  type ReadyFramePayload,
  type ScanFramePayload,
  type SendPlanFramePayload,
  type SendResultFramePayload,
  type SendRunFramePayload,
  type StatePayload,
  type StatusFramePayload,
  type TrashFramePayload,
} from "#lib/serve/protocol.ts";

/** Where a frame line goes. `process.stdout.write` in the real loop. */
export type Sink = (line: string) => void;

/**
 * Copy the live view field by field: the frame must be a plain object that
 * cannot mutate after it is written, and the GUI derives nothing it is not sent.
 */
export function snapshot(): StatePayload {
  return {
    screen: view.screen,
    rows: view.rows.map((row: FileRow) => ({ ...row })),
    overall: { ...view.overall } as Overall,
    devices: view.devices.map((device: DeviceRow) => ({ ...device })),
    notice: view.notice,
  };
}

/** The fixed head of every frame. Mirrors `frameHeader` in protocol.ts. */
function head<T extends string>(type: T): { v: number; type: T } {
  return { v: PROTOCOL_VERSION, type };
}

export interface Frames {
  /** Raw line writer — the escape hatch for tests and for future frame types. */
  raw(frame: unknown): void;

  ready(payload: ReadyFramePayload): void;
  notice(level: NoticeLevel, message: string): void;
  log(level: FrameLogLevel, message: string): void;
  config(payload: ConfigFramePayload): void;
  devices(devices: DeviceInfo[]): void;
  volumes(volumes: Volume[]): void;
  scan(payload: ScanFramePayload): void;
  plan(plan: PlanResult): void;
  /** Serialises the live `view`. Takes no argument: the view is the argument. */
  state(): void;
  run(summary: EngineSummary): void;
  dupes(payload: DupesFramePayload): void;
  purgePlan(payload: PurgePlanFramePayload): void;
  doctor(payload: DoctorFramePayload): void;
  trash(payload: TrashFramePayload): void;
  status(payload: StatusFramePayload): void;
  browse(payload: BrowseFramePayload): void;
  needsConfirm(payload: NeedsConfirmFramePayload): void;
  answer(payload: AnswerFramePayload): void;
  bye(): void;
  sendPlan(payload: SendPlanFramePayload): void;
  sendRun(payload: SendRunFramePayload): void;
  sendResult(payload: SendResultFramePayload): void;
}

/** The frame a settled send writes. Shared with the record's round-trip test. */
export function outcomeToFrame(outcome: SendOutcome) {
  return { ...head("sendResult"), outcome };
}

/** Bind the writers to a sink. One call, one line, no buffering. */
export function connect(sink: Sink): Frames {
  const write = (frame: unknown): void => {
    sink(`${JSON.stringify(frame)}\n`);
  };

  return {
    raw: write,

    ready: (payload) => write({ ...head("ready"), ...payload }),
    notice: (level, message) => write({ ...head("notice"), level, message }),
    log: (level, message) => write({ ...head("log"), level, message }),

    config: (payload) => write({ ...head("config"), ...payload }),
    devices: (devices) => write({ ...head("devices"), devices }),
    volumes: (volumes) => write({ ...head("volumes"), volumes }),

    scan: (payload) => write({ ...head("scan"), ...payload }),
    plan: (plan) => write({ ...head("plan"), plan }),

    state: () => write({ ...head("state"), ...snapshot() }),
    run: (summary) => write({ ...head("run"), summary }),

    dupes: (payload) => write({ ...head("dupes"), ...payload }),
    purgePlan: (payload) => write({ ...head("purgePlan"), ...payload }),
    doctor: (payload) => write({ ...head("doctor"), ...payload }),
    trash: (payload) => write({ ...head("trash"), ...payload }),
    status: (payload) => write({ ...head("status"), ...payload }),
    browse: (payload) => write({ ...head("browse"), ...payload }),
    needsConfirm: (payload) => write({ ...head("needsConfirm"), ...payload }),

    answer: (payload) => write({ ...head("answer"), ...payload }),
    bye: () => write({ ...head("bye") }),

    sendPlan: (payload) => write({ ...head("sendPlan"), ...payload }),
    sendRun: (payload) => write({ ...head("sendRun"), ...payload }),
    sendResult: (payload) => write({ ...head("sendResult"), ...payload }),
  };
}
