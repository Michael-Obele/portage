/**
 * One run of a send plan (design §2.3, §2.6, §3.3). Every phone call goes
 * through the job's own breaker, so a dead phone ends the send and never
 * touches the archive breaker (DD-2). Nothing here writes to the archive.
 */

import { PHONE_TIMEOUT_REASON } from "#lib/device/adb.ts";

import type { PhoneHash } from "./types.ts";

/** True when every hash was read and all are the same (R9.2 to R9.4). Exit codes are not an input. */
export function verifyHashes(hashes: readonly (string | null)[]): boolean {
  const first = hashes[0];
  return first != null && hashes.every((h) => h === first);
}

export type HashOutcome =
  | { kind: "match" }
  | { kind: "content differs"; reason: string }
  | { kind: "could not be read"; side: "source" | "target"; reason: string };

function unreadable(side: "source" | "target", h: PhoneHash): HashOutcome | null {
  if (h.kind === "ok") return null;
  const why = h.kind === "unreadable" ? `: ${h.reason}` : "";
  return { kind: "could not be read", side, reason: `could not be read on the ${side}${why}` };
}

/**
 * A timeout or a missing reading is never "content differs" (EH-2, EH-27).
 * `sourceLabel` names the compared side in the message: "archive" or "source".
 */
export function classifyHashOutcome(
  source: PhoneHash,
  target: PhoneHash,
  sourceLabel: "archive" | "source" = "source",
): HashOutcome {
  const bad = unreadable("source", source) ?? unreadable("target", target);
  if (bad) return bad;
  if (source.kind !== "ok" || target.kind !== "ok") return { kind: "match" };
  if (source.sha256 === target.sha256) return { kind: "match" };
  return {
    kind: "content differs",
    reason: `content differs: phone ${target.sha256.slice(0, 12)}, ${sourceLabel} ${source.sha256.slice(0, 12)}`,
  };
}

const PARTIAL_PREFIX = ".portage-partial-";
const PARTIAL_SUFFIX = ".part";
/** Prefix, 8 random characters, a dash, and the suffix: 31 bytes (EH-22). */
const PARTIAL_OVERHEAD = PARTIAL_PREFIX.length + 8 + 1 + PARTIAL_SUFFIX.length;
const NAME_MAX_BYTES = 255;

// shortcut: 8 base-36 characters are random, not tracked, so a repeat across starts is
// about 1 in 2.8e12 per pair. Upgrade when a name must be provably unique.
function randomEight(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(bytes, (b) => (b % 36).toString(36)).join("");
}

/** `.portage-partial-<8>-<basename>.part`, or null when it would pass 255 bytes (DD-4, EH-22). */
export function nextPartialName(
  basename: string,
  randomChars: () => string = randomEight,
): string | null {
  if (new TextEncoder().encode(basename).length + PARTIAL_OVERHEAD > NAME_MAX_BYTES) return null;
  return `${PARTIAL_PREFIX}${randomChars()}-${basename}${PARTIAL_SUFFIX}`;
}

export const PHONE_BREAKER_LIMIT = 3;
export const PHONE_BREAKER_STOPPED = "phone could not be read: three calls in a row timed out";

/** A phone answer that hit its deadline. Both typed shapes of adb.ts count. */
export function isPhoneTimeout(result: { kind: string; reason?: string }): boolean {
  return result.kind === "timeout" || (result.kind === "unreadable" && result.reason === PHONE_TIMEOUT_REASON);
}

/** Three phone deadlines in a row end the job; any other answer resets the count (EH-3, D25). */
export class PhoneBreaker {
  private streak = 0;
  tripped = false;

  allows(): boolean {
    return !this.tripped;
  }

  note(outcome: "timeout" | "other"): void {
    this.streak = outcome === "timeout" ? this.streak + 1 : 0;
    if (this.streak >= PHONE_BREAKER_LIMIT) this.tripped = true;
  }

  /** Runs `call` unless tripped, and books its answer. After a trip no call starts. */
  async run<T extends { kind: string; reason?: string }>(
    call: () => Promise<T>,
  ): Promise<T | { kind: "refused"; reason: string }> {
    if (this.tripped) return { kind: "refused", reason: PHONE_BREAKER_STOPPED };
    const result = await call();
    this.note(isPhoneTimeout(result) ? "timeout" : "other");
    return result;
  }
}
