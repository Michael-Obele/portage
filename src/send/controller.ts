/**
 * Plans sends in the background, lists folders for the choosers, and stops a
 * plan that has not started. Start and confirm are wired in a later phase.
 */
import { readdir } from "node:fs/promises";
import { basename } from "node:path";

import type { ResolvedConfig } from "#lib/config/load.ts";
import { STATE_DIR } from "#lib/config/schema.ts";
import type { Adb } from "#lib/device/adb.ts";
import { LISTING_LIMIT } from "#lib/device/adb.ts";
import type { ScanIo } from "#lib/dedupe/scan-io.ts";
import { defaultScanIo } from "#lib/dedupe/scan-io.ts";
import type { Frames } from "#lib/serve/frames.ts";
import type { PendingRegister } from "#lib/serve/pending.ts";
import { describeError } from "#lib/util/errors.ts";
import { resolveInside } from "#lib/util/paths.ts";
import { PROBE_TIMEOUT_MS, probe } from "#lib/util/probe.ts";
import type { SpawnFn } from "#lib/util/spawn.ts";

import { countOutcomes, type CancelEffect } from "./job.ts";
import { buildSendPlan, judgeRequest, type PhoneIdentity } from "./plan.ts";
import type { SendOutcome, SendPlan, SendRequest } from "./types.ts";

export type FoldersAnswer =
  | {
      listing: "ok";
      folders: string[];
      truncated: boolean;
      total: number;
      source: "readdir" | "phone-find";
    }
  | { listing: "unreadable" | "missing"; reason: string };

export type FoldersRequest =
  | { side: "drive"; folder?: string | undefined }
  | { side: "phone"; deviceId: string; path: string };

export interface SendControllerInit {
  frames: Frames;
  pending: PendingRegister;
  adb(): Promise<Adb | null>;
  resolveConfig(): Promise<ResolvedConfig>;
  spawn: SpawnFn;
  /** Test seam: the drive walker the planner reads through. */
  scanIo?: () => ScanIo;
  newId?: () => string;
  now?: () => number;
}

interface Planning {
  cancelled: boolean;
  done: Promise<void>;
}

export class SendController {
  private readonly planning = new Map<string, Planning>();

  constructor(private readonly init: SendControllerInit) {}

  /** Answers at once with the id. The plan follows as a frame, from the background. */
  plan(request: SendRequest): { sendId: string } {
    const sendId = (this.init.newId ?? (() => globalThis.crypto.randomUUID()))();
    const entry: Planning = { cancelled: false, done: Promise.resolve() };
    entry.done = this.run(sendId, request, entry).finally(() => {
      this.planning.delete(sendId);
    });
    this.planning.set(sendId, entry);
    return { sendId };
  }

  /** A plan still being built is stopped and stores nothing. Null when no such plan. */
  cancel(sendId: string): CancelEffect | null {
    const entry = this.planning.get(sendId);
    if (!entry) return null;
    entry.cancelled = true;
    return { ok: true, effect: "planning stopped; nothing was written" };
  }

  /** Cancels every plan still being built, then waits for each to settle. */
  async dispose(): Promise<void> {
    for (const entry of this.planning.values()) entry.cancelled = true;
    await Promise.all([...this.planning.values()].map((entry) => entry.done));
  }

  async folders(request: FoldersRequest): Promise<FoldersAnswer> {
    return request.side === "drive"
      ? this.driveFolders(request.folder ?? "")
      : this.phoneFolders(request.deviceId, request.path);
  }

  private async run(sendId: string, request: SendRequest, entry: Planning): Promise<void> {
    const { frames, pending } = this.init;
    const startedAt = this.clock();
    try {
      const adb = await this.init.adb();
      const resolved = await this.init.resolveConfig();
      if (!adb) {
        this.refuse(sendId, startedAt, "adb is not available", "install Android platform-tools, or set adb_path in config");
        return;
      }
      const phones = (await adb.devices()).map(toPhone);
      const result = await buildSendPlan(request, {
        adb,
        spawn: this.init.spawn,
        scanIo: (this.init.scanIo ?? defaultScanIo)(),
        phones,
        archiveRoot: resolved.config.dest_root,
        headroomFraction: resolved.config.space_headroom,
        now: this.clock,
        newId: () => sendId,
      });
      if (!result.ok) {
        this.refuse(sendId, startedAt, result.reason, "choose the folders again, then plan again");
        return;
      }
      if (entry.cancelled) {
        frames.sendResult({ outcome: this.outcome(sendId, startedAt, "cancelled", null, "") });
        return;
      }
      pending.insert(
        {
          kind: "send",
          paths: new Map(),
          sizes: new Map(),
          bytes: result.plan.bytesToWrite,
          trashDir: null,
          destRoot: resolved.config.dest_root,
          send: { plan: result.plan, confirmed: false },
        },
        sendId,
      );
      frames.sendPlan({ plan: result.plan });
      frames.needsConfirm({
        actionId: sendId,
        action: "send.start",
        paths: confirmPaths(result.plan),
        count: result.plan.counts.toCopy,
        bytes: result.plan.bytesToWrite,
        trashDir: null,
      });
    } catch (err) {
      const { message, fix } = describeError(err);
      this.refuse(sendId, startedAt, message, fix ?? "");
    }
  }

  private refuse(sendId: string, startedAt: number, reason: string, fix: string): void {
    this.init.frames.sendResult({
      outcome: this.outcome(sendId, startedAt, "refused", { reason, fix }, ""),
    });
  }

  /** A refused or cancelled send wrote nothing, so no record path is set. */
  private outcome(
    sendId: string,
    startedAt: number,
    state: SendOutcome["state"],
    refusal: SendOutcome["refusal"],
    recordPath: string,
  ): SendOutcome {
    const now = this.clock();
    return {
      sendId,
      state,
      startedAt,
      finishedAt: now,
      files: [],
      counts: countOutcomes([]),
      folderCreates: [],
      leftoverPartials: [],
      hostTempRemaining: [],
      freeBefore: null,
      freeAfter: null,
      recordPath,
      refusal,
    };
  }

  private async driveFolders(folder: string): Promise<FoldersAnswer> {
    if (folder.startsWith("/")) {
      return { listing: "unreadable", reason: "the drive folder must be inside the archive" };
    }
    const root = (await this.init.resolveConfig()).config.dest_root;
    const abs = resolveInside(root, folder);
    if (abs === null) {
      return { listing: "unreadable", reason: "the drive folder must be inside the archive" };
    }
    const result = await probe(root, "archive", () => readdir(abs, { withFileTypes: true }));
    if (result.kind === "missing" || (result.kind === "unreadable" && result.code === "ENOENT")) {
      return { listing: "missing", reason: "that folder is not on the archive" };
    }
    if (result.kind === "unreadable") {
      return { listing: "unreadable", reason: result.message };
    }
    // Dirent.isDirectory() is false for a symlink, so links are skipped unread.
    const names = result.value
      .filter((entry) => entry.isDirectory() && entry.name !== STATE_DIR)
      .map((entry) => entry.name)
      .sort();
    return {
      listing: "ok",
      folders: names.slice(0, LISTING_LIMIT),
      truncated: names.length > LISTING_LIMIT,
      total: names.length,
      source: "readdir",
    };
  }

  private async phoneFolders(deviceId: string, path: string): Promise<FoldersAnswer> {
    // The phone roots are checked by the planner's own rule.
    const judged = judgeRequest({
      source: { kind: "phone", deviceId, folder: path },
      target: { deviceId, folder: path },
      replace: false,
      move: false,
    });
    if (!judged.ok) return { listing: "unreadable", reason: judged.reason };
    const adb = await this.init.adb();
    if (!adb) return { listing: "unreadable", reason: "adb is not available" };
    const phone = (await adb.devices()).find((device) => device.id === deviceId);
    if (!phone || phone.state !== "device") {
      return { listing: "unreadable", reason: "that phone is not connected and authorised" };
    }
    const result = await adb.listPhoneStrict(phone.serial, path, "folders", PROBE_TIMEOUT_MS);
    if (result.kind === "missing") return { listing: "missing", reason: "that folder is not on the phone" };
    if (result.kind === "unreadable") return { listing: "unreadable", reason: result.reason };
    // `find -H <root>` lists the root itself; the chooser shows only its children.
    const folders = result.entries
      .filter((entry) => entry.kind === "folder" && entry.path !== path)
      .map((entry) => basename(entry.path))
      .sort();
    return {
      listing: "ok",
      folders,
      truncated: result.truncated,
      total: result.total,
      source: "phone-find",
    };
  }

  private clock(): number {
    return (this.init.now ?? Date.now)();
  }
}

function toPhone(device: { id: string; serial: string; model: string; state: string }): PhoneIdentity {
  // shortcut: DeviceInfo carries no ro.serialno, so the adb serial stands in for it. Upgrade when DeviceInfo carries it.
  return { id: device.id, serial: device.serial, model: device.model, state: device.state, serialno: device.serial };
}

/** The paths a person is asked to confirm: replaced targets, and sources a move removes. */
function confirmPaths(plan: SendPlan): string[] {
  const replaced = plan.files.filter((f) => f.verdict === "replace").map((f) => f.targetPath);
  if (!plan.moveIncluded) return replaced;
  const moved = plan.files
    .filter((f) => f.verdict === "copy" || f.verdict === "replace")
    .map((f) => f.sourcePath);
  return [...replaced, ...moved];
}
