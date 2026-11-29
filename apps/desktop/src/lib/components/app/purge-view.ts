/**
 * Purge — the phone copies the drive already holds, as values rather than pixels.
 * What may be deleted is the ENGINE'S decision (`journal-hash` or a recomputed
 * one, plus a refusal reason per path); this screen only arranges it. A
 * selection is a set of opaque KEYS, never paths, and nothing starts selected.
 */
import type { NeedsConfirmFrame, PurgePlanFrame, WirePurgeCandidate } from '#lib/engine/protocol.ts';

export interface PurgeTotals {
	count: number;
	bytes: number;
}

/** What the current selection actually is, read off the plan and not stored. */
export function totalsFor(
	selection: ReadonlySet<string>,
	eligible: readonly WirePurgeCandidate[]
): PurgeTotals {
	let count = 0;
	let bytes = 0;
	for (const candidate of eligible) {
		if (!selection.has(candidate.key)) continue;
		count += 1;
		bytes += candidate.size;
	}
	return { count, bytes };
}

/** Every key the plan offers. The caller decides whether to apply it. */
export function allKeys(eligible: readonly WirePurgeCandidate[]): Set<string> {
	return new Set(eligible.map((candidate) => candidate.key));
}

/** Replaced, never mutated: a mutated Set is a state change the UI cannot see. */
export function toggleKey(selection: ReadonlySet<string>, key: string): Set<string> {
	const next = new Set(selection);
	if (next.has(key)) next.delete(key);
	else next.add(key);
	return next;
}

export interface PurgeFacts {
	paths: string[];
	count: number;
	bytes: number;
	trashDir: string | null;
}

/**
 * The sheet prefers the `needsConfirm` frame's own paths; the selection's paths
 * only stand in for display. The request still carries keys.
 */
export function confirmFacts(
	frame: NeedsConfirmFrame,
	plan: PurgePlanFrame,
	selection: ReadonlySet<string>
): PurgeFacts {
	const chosen = plan.eligible.filter((candidate) => selection.has(candidate.key));
	const totals = totalsFor(selection, plan.eligible);
	return {
		paths: frame.paths.length > 0 ? frame.paths : chosen.map((candidate) => candidate.srcPath),
		count: frame.count > 0 ? frame.count : totals.count,
		bytes: frame.bytes > 0 ? frame.bytes : totals.bytes,
		trashDir: frame.trashDir
	};
}

/** The one line under the title. `null` means no plan has been made yet. */
export function planSentence(plan: PurgePlanFrame | null): string {
	if (plan === null) {
		return 'Finds files on the phone that a verified copy on the drive already covers. Nothing is deleted until you pick a file and confirm it.';
	}
	if (plan.eligible.length === 0) {
		return plan.refused.length === 0
			? 'Every file on the phone is still waiting for its copy. Nothing here is safe to delete yet.'
			: 'No file could be vouched for, so nothing here can be deleted. The refusals below say why.';
	}
	return `The drive already holds a verified copy of ${plan.eligible.length === 1 ? 'this file' : 'these files'}. Deleting them frees the phone and leaves the drive untouched.`;
}

/** The mechanism in words a person asks: "checked when copied" or "checked just now". */
export function proofWord(candidate: WirePurgeCandidate): string {
	return candidate.proof === 'journal-hash' ? 'checked when copied' : 'checked just now';
}

/** Why a route is worth showing in the refused list, in one phrase. */
export function refusalSentence(reason: string): string {
	const trimmed = reason.trim();
	if (trimmed === '') return 'no reason given';
	// The engine's reasons are already sentences; keep them verbatim.
	return trimmed;
}

export interface PurgeOutcome {
	deleted: number;
	failed: number;
}

function countOf(value: unknown): number {
	return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/**
 * What `purge.apply` did, or `null` when it asked to confirm. Answer fields are
 * `unknown` on the wire; this is the one place a purge answer is narrowed.
 */
export function purgeOutcome(answer: unknown): PurgeOutcome | null {
	if (typeof answer !== 'object' || answer === null) return null;
	const record: Record<string, unknown> = { ...answer };
	if ('needsConfirm' in record) return null;
	return { deleted: countOf(record['deleted']), failed: countOf(record['failed']) };
}
