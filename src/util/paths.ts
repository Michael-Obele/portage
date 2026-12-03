/**
 * Path helpers, plus the one thing the stdlib cannot do: the drive is NTFS and
 * hence **case-insensitive**, so every journal row stores both `path` (what the
 * user sees) and `path_norm` (lowercased, used for every comparison and lookup).
 */

import {
  basename as bunBasename,
  dirname as bunDirname,
  extname as bunExtname,
  relative as bunRelative,
} from "node:path";

/** Lowercase + normalise separators. The journal's lookup key. */
export function normPath(p: string): string {
  return p.replace(/\\/g, "/").toLowerCase();
}

/** The final component of a path (`/a/b/c.mkv` -> `c.mkv`). */
export function basename(p: string): string {
  return bunBasename(p);
}

/** Everything above the final component (`/a/b/c.mkv` -> `/a/b`). */
export function dirname(p: string): string {
  return bunDirname(p);
}

/** `to` as seen from `from`, for paths inside one drive. */
export function relativePath(from: string, to: string): string {
  return bunRelative(from, to);
}

/**
 * Folder markers that are not media (`.nomedia`, `.DS_Store`, …). `src/scan` is a
 * frozen acceptance surface and its `.nomedia` branch tests `extname(path)`,
 * which is `""` for a leading-dot name so it is unreachable; the predicate lives
 * here where the serve seam and the run pipeline share one answer.
 */
const MARKER_FILES = [
  ".nomedia",
  ".ds_store",
  "thumbs.db",
  "desktop.ini",
  ".directory",
];

/** True when this path is a folder marker rather than media. */
export function isMarkerFile(p: string): boolean {
  return MARKER_FILES.includes(basename(p).toLowerCase());
}

/** The extension including the dot, lowercased (`.MKV`). */
export function extname(p: string): string {
  return bunExtname(p).toLowerCase();
}

const slash = (p: string, platform = process.platform): string =>
  platform === "win32" ? p.replace(/\\/g, "/") : p;

/**
 * Resolve `rel` under `root`, refusing anything that escapes — the guard that
 * makes "never delete outside dest_root" enforceable: a `..` or an outward
 * symlink returns null before a byte moves.
 */
export function resolveInside(
  root: string,
  rel: string,
  platform = process.platform,
): string | null {
  if (rel.includes("\0")) return null;
  const rootAbs = slash(root, platform).replace(/\/+$/, "");
  const internalRoot = platform === "win32" ? `/${rootAbs}` : rootAbs;
  const target = slash(rel, platform);
  const absolute = platform === "win32" && /^[A-Za-z]:[\\/]/.test(target);
  const combined = absolute
    ? `/${target}`
    : target.startsWith("/") ? target : `${internalRoot}/${target}`;

  // Normalise `.`/`..` lexically — no filesystem access, so a symlink can't lie.
  const out: string[] = [];
  for (const seg of combined.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (platform === "win32" && /[. ]$/.test(seg) && seg !== "..") return null;
    if (seg === "..") {
      if (out.length === 0) return null;
      out.pop();
      continue;
    }
    out.push(seg);
  }
  const resolved = platform === "win32" ? out.join("/") : `/${out.join("/")}`;
  const key = (p: string): string => (platform === "win32" ? p.toLowerCase() : p);
  if (key(resolved) !== key(rootAbs) && !key(resolved).startsWith(`${key(rootAbs)}/`))
    return null;
  return resolved;
}

/** Truncate a long name in the middle so the extension and release tag survive. */
export function truncateMiddle(s: string, max: number): string {
  if (max <= 1) return s.slice(0, Math.max(0, max));
  if (s.length <= max) return s;
  const keep = max - 1; // room for the ellipsis
  const head = Math.ceil(keep / 2);
  const tail = keep - head;
  return `${s.slice(0, head)}…${tail > 0 ? s.slice(s.length - tail) : ""}`;
}

/**
 * A LOCAL calendar day as `YYYY-MM-DD` — not `toISOString().slice(0, 10)`, which
 * is the UTC day and files a 00:30 local move under yesterday. Mirrored in
 * `apps/desktop/src/lib/util/relative-time.ts` (a separate app that cannot import
 * from here); keep the two identical.
 */
export function localDayKey(date: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Render a byte count the way a human reads it. */
export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

/** Render a duration in seconds as `mm:ss` / `h:mm:ss`, or an em dash if unknown. */
export function formatDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return "—";
  const s = Math.round(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (x: number) => String(x).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`;
}

/** Format a rate in bytes/sec as MB/s. */
export function formatRate(bytesPerSecond: number | null): string {
  if (
    bytesPerSecond === null ||
    !Number.isFinite(bytesPerSecond) ||
    bytesPerSecond <= 0
  ) {
    return "—";
  }
  return `${(bytesPerSecond / 1_000_000).toFixed(1)} MB/s`;
}
