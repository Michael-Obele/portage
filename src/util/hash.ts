/**
 * Hashing, with `Bun.CryptoHasher` — it streams into native memory, so a large
 * episode is never fully resident. The phone side uses `adb shell sha256sum`;
 * both must produce the same hex digest, which is the entire proof.
 */

/** sha1 of a short string — used for the device id (`sha1(ro.serialno)`). */
export function sha1Hex(input: string): string {
  return new Bun.CryptoHasher("sha1").update(input).digest("hex");
}

/** sha256 of a short string. */
export function sha256Hex(input: string): string {
  return new Bun.CryptoHasher("sha256").update(input).digest("hex");
}

/** The `sha256sum` of a file on disk, or null when it cannot be read. */
export async function sha256File(path: string): Promise<string | null> {
  const file = Bun.file(path);
  if (!(await file.exists())) return null;

  const hasher = new Bun.CryptoHasher("sha256");
  try {
    // Stream it — a 600 MB episode must never be fully resident.
    const stream = file.stream();
    const reader = stream.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) hasher.update(value);
    }
  } catch {
    return null;
  }
  return hasher.digest("hex");
}

/**
 * Sample hash of the first, middle and last 64 KiB. It can REJECT a non-duplicate
 * but cannot CONFIRM one: two files differing only outside the sampled windows
 * hash equal here yet differ under sha256. Safe only as a cheap first pass before
 * a full hash confirms; treating sample equality as identity deletes good copies.
 */
export async function sampleHash(
  path: string,
  windowBytes = 64 * 1024,
): Promise<string | null> {
  const file = Bun.file(path);
  if (!(await file.exists())) return null;

  let size: number;
  try {
    size = file.size;
  } catch {
    return null;
  }
  if (size === 0) return sha256Hex("");

  const offsets = new Set<number>([
    0,
    Math.max(0, Math.floor(size / 2) - Math.floor(windowBytes / 2)),
  ]);
  offsets.add(Math.max(0, size - windowBytes));

  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update(String(size));
  try {
    for (const offset of [...offsets].sort((a, b) => a - b)) {
      const slice = file.slice(offset, Math.min(offset + windowBytes, size));
      hasher.update(await slice.arrayBuffer());
    }
  } catch {
    return null;
  }
  return hasher.digest("hex");
}

/**
 * Hash a file with a plain Node algorithm name.
 *
 * Kept for the `--transport rsync` path, where we want to reproduce what rsync
 * computes (`xxh3`) rather than our own choice of algorithm.
 */
