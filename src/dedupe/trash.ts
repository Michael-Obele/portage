/**
 * The trash: inventory, and the app's only permanent delete.
 * Moving a duplicate frees nothing on the same drive, so "reclaimable" needs this
 * step. `emptyTrash` deletes only inside `<destRoot>/.portage/trash`, no symlinks.
 */
/// <reference types="bun" />
import { lstat, readdir, rm } from "node:fs/promises";
import { join } from "node:path";

import { STATE_DIR } from "#lib/config/schema.ts";
import { relativePath, resolveInside } from "#lib/util/paths.ts";
import type { ExecPath } from "#lib/util/durable.ts";
import { probe, statDrive } from "#lib/util/probe.ts";

export interface TrashDay {
  /** The directory name the moves were filed under, `<YYYY-MM-DD>`. */
  date: string;
  /** Absolute path of that directory. */
  path: string;
  files: number;
  bytes: number;
}

export interface TrashStatus {
  /** `<destRoot>/.portage/trash` — the only directory this module may touch. */
  root: string;
  /** False when nothing has ever been moved to the trash on this drive. */
  exists: boolean;
  /** One row per day, oldest first. */
  days: TrashDay[];
  /** Files sitting directly in the trash root, outside any day folder. */
  looseFiles: number;
  looseBytes: number;
  /**
   * Their absolute paths. The counts alone promised bytes `trash.empty` could
   * not reach, because it deletes day folders only, so the paths are carried for
   * the button that offers to free them.
   */
  loose: string[];
  /** Sizes behind `loose`, so an empty sheet can price only the authorized files. */
  looseEntries: Array<{ path: string; size: number }>;
  totalFiles: number;
  totalBytes: number;
  /** Set when the trash root could not be read. Never means "no trash". */
  unreadable?: string;
}

interface TrashEntry {
  path: string;
  relative: string;
  size: number;
}

/**
 * Count what is actually in the trash. The scan walker skips hidden entries,
 * and a symlink's target is not space that unlinking the link gives back.
 */
export async function countTrashTree(path: string): Promise<{
  entries: TrashEntry[];
  bytes: number;
  files: number;
  unreadable: string[];
}> {
  const entries: TrashEntry[] = [];
  const unreadable: string[] = [];
  const failed = (at: string, message: string): void => {
    unreadable.push(`could not read ${at}: ${message}`);
  };
  const read = async <T>(
    at: string,
    task: () => Promise<T>,
  ): Promise<T | null> => {
    const outcome = await probe(path, `read ${at}`, task);
    if (outcome.kind === "ok") return outcome.value;
    failed(at, outcome.kind === "missing" ? "no such file" : outcome.message);
    return null;
  };
  const visit = async (dir: string, prefix: string): Promise<void> => {
    const names = await read(dir, () => readdir(dir));
    if (names === null) return;
    for (const name of names) {
      const child = join(dir, name);
      const relative = `${prefix}${name}`;
      const info = await read(child, () => lstat(child));
      if (info === null) continue;
      if (info.isDirectory()) {
        await visit(child, `${relative}/`);
        continue;
      }
      entries.push({
        path: child,
        relative,
        size: info.isFile() ? info.size : 0,
      });
    }
  };

  const top = await read(path, () => lstat(path));
  if (top !== null) {
    if (top.isDirectory()) await visit(path, "");
    else
      entries.push({ path, relative: "", size: top.isFile() ? top.size : 0 });
  }
  return {
    entries,
    bytes: entries.reduce((total, entry) => total + entry.size, 0),
    files: entries.length,
    unreadable,
  };
}

/** Where moves land for one drive. The same string `dupes.scan` computes. */
export function trashRootFor(destRoot: string): string {
  // Deliberately NOT `normPath`: that lowercases, because it is the journal's
  // COMPARISON key. A lowercased path is a different path on a case-sensitive
  // filesystem, and this string is opened, walked and deleted from.
  return `${destRoot.replace(/\/+$/, "")}/${STATE_DIR}/trash`;
}

export const TRASH_OUTSIDE =
  "outside the trash directory, so it was not touched";
export const TRASH_SYMLINK =
  "a folder on the way to the trash is a symlink, so it was not touched";
export const TRASH_NOT_DIR =
  "a component on the way to the trash is not a directory, so it was not touched";

export type TrashPathCheck =
  { kind: "ok"; path: string } | { kind: "refused"; reason: string };

/**
 * One containment answer for every trash reader and deleter: a path inside the
 * trash whose ancestors were checked component by component, no symlinks.
 */
export async function safeTrashTarget(
  destRoot: string,
  target: string,
): Promise<TrashPathCheck> {
  const root = trashRootFor(destRoot);
  const path = resolveInside(root, target);
  if (path === null) return { kind: "refused", reason: TRASH_OUTSIDE };
  const base = destRoot.replace(/\/+$/, "") || "/";
  const parts = relativePath(base, path)
    .split("/")
    .filter((part) => part !== "");
  let at = base;
  for (const part of [base, ...parts]) {
    if (part !== base) at = `${at}/${part}`;
    let info;
    try {
      info = await lstat(at);
    } catch (err) {
      if ((err as { code?: string }).code === "ENOENT") break;
      return {
        kind: "refused",
        reason: `could not read ${at}: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
    if (info.isSymbolicLink())
      return { kind: "refused", reason: TRASH_SYMLINK };
    if (!info.isDirectory() && at !== path) {
      return { kind: "refused", reason: TRASH_NOT_DIR };
    }
  }
  return { kind: "ok", path };
}

export function emptyTrashStatus(root: string): TrashStatus {
  return {
    root,
    exists: false,
    days: [],
    looseFiles: 0,
    looseBytes: 0,
    loose: [],
    looseEntries: [],
    totalFiles: 0,
    totalBytes: 0,
  };
}

/** Inventory the trash. Read-only; counts what the delete can really reach. */
export async function readTrash(destRoot: string): Promise<TrashStatus> {
  const root = trashRootFor(destRoot);
  const status = emptyTrashStatus(root);
  const safe = await safeTrashTarget(destRoot, root);
  if (safe.kind === "refused") {
    status.unreadable = safe.reason;
    return status;
  }

  // A stat, not `Bun.file(...).exists()`: the latter answers about FILES, and a
  // directory is not one — it reported "no trash" for a trash full of files.
  const info = await statDrive(destRoot, root);
  if (info.kind === "unreadable") {
    status.unreadable = "the trash could not be read";
    return status;
  }
  if (info.kind === "missing" || !info.value.isDir) return status;

  const counted = await countTrashTree(root);
  status.exists = true;
  if (counted.unreadable.length > 0) {
    status.unreadable = counted.unreadable.join("; ");
  }

  const days = new Map<string, TrashDay>();
  for (const entry of counted.entries) {
    const cut = entry.relative.indexOf("/");
    if (cut === -1) {
      // A file outside a day folder. It is still ours to clean up, but it is not
      // a day, and saying so beats rounding it into one.
      status.looseFiles += 1;
      status.looseBytes += entry.size;
      status.loose.push(entry.path);
      status.looseEntries.push({ path: entry.path, size: entry.size });
      continue;
    }
    const date = entry.relative.slice(0, cut);
    const day = days.get(date) ?? {
      date,
      path: `${root}/${date}`,
      files: 0,
      bytes: 0,
    };
    day.files += 1;
    day.bytes += entry.size;
    days.set(date, day);
  }

  status.days = [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
  status.totalFiles = status.days.reduce(
    (n, day) => n + day.files,
    status.looseFiles,
  );
  status.totalBytes = status.days.reduce(
    (n, day) => n + day.bytes,
    status.looseBytes,
  );
  return status;
}

/** One target that could not be emptied, with the filesystem's own reason. */
export interface TrashRefusal {
  path: string;
  reason: string;
}

export interface EmptyResult {
  /** Day folders removed in full. */
  removedDays: number;
  /** Individual files (or loose entries) unlinked. */
  removedFiles: number;
  /** Bytes actually freed, counted from what was there before the delete. */
  bytesFreed: number;
  refused: TrashRefusal[];
  /** Which implementation deleted. `reason` says why it was not the Helper (R4.10, R4.13). */
  path: ExecPath;
  reason?: string;
}

const NO_HELPER =
  "the Helper delete is not built: its gated task is optional and not enabled";

/**
 * Permanently delete trash contents. Every target is re-validated here against
 * the trash root — a path that crossed an IPC boundary is not trusted — and
 * `bytesFreed` is counted from the same tree that is about to be unlinked.
 */
export async function emptyTrash(
  destRoot: string,
  targets: readonly string[],
): Promise<EmptyResult> {
  const result: EmptyResult = {
    removedDays: 0,
    removedFiles: 0,
    bytesFreed: 0,
    refused: [],
    path: "typescript",
    reason: NO_HELPER,
  };

  // Preflight EVERY target before the first rm: one bad target must not leave a
  // sibling half-deleted.
  const planned: Array<{
    target: string;
    inside: string;
    info: Awaited<ReturnType<typeof lstat>>;
    counted: Awaited<ReturnType<typeof countTrashTree>>;
  }> = [];
  for (const target of targets) {
    const safe = await safeTrashTarget(destRoot, target);
    if (safe.kind === "refused") {
      result.refused.push({ path: target, reason: safe.reason });
      continue;
    }
    if (safe.path === trashRootFor(destRoot)) {
      result.refused.push({ path: target, reason: TRASH_OUTSIDE });
      continue;
    }
    const inside = safe.path;

    try {
      // `lstat`, not `stat`: a symlink in the trash is a link to delete, never a
      // directory to walk into. Following one is how a cleaner deletes a home
      // folder through a shortcut.
      const info = await lstat(inside).catch((err: unknown) => {
        // Already gone between the reading and the delete: nothing to do, and
        // calling that a refusal would tell a person a folder survived that
        // never existed. Any other failure is a real refusal.
        if ((err as { code?: string }).code === "ENOENT") return null;
        throw err;
      });
      if (info === null) continue;
      if (!info.isDirectory() && !info.isFile() && !info.isSymbolicLink()) {
        result.refused.push({
          path: target,
          reason: "not a folder or a file inside the trash",
        });
        continue;
      }
      const counted = await countTrashTree(inside);
      if (counted.unreadable.length > 0) {
        result.refused.push({
          path: target,
          reason: counted.unreadable.join("; "),
        });
        continue;
      }
      planned.push({ target, inside, info, counted });
    } catch (err) {
      result.refused.push({
        path: target,
        reason: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (result.refused.length > 0) return result;

  for (const { target, inside, info, counted } of planned) {
    try {
      // `rm -r` unlinks symlinks it meets rather than following them, which is
      // exactly what a trash clean-up needs.
      await rm(inside, {
        ...(info.isDirectory() ? { recursive: true } : {}),
        force: true,
      });
      if (info.isDirectory()) result.removedDays += 1;
      result.removedFiles += counted.files;
      result.bytesFreed += counted.bytes;
    } catch (err) {
      result.refused.push({
        path: target,
        reason: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return result;
}
