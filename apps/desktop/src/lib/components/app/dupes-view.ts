/**
 * The Duplicates screen's selection rules and its copy — pure, no Svelte import.
 *  1. A selection is a set of engine-issued KEYS; a path is display text only.
 *  2. Numbers come from the `dupes` FRAME, never from `dupes.scan`'s tally.
 *  3. `reason`, `scoreReason` and `suspicious` are shown verbatim, never softened.
 */
import type {
	AnswerFor,
	DupesFrame,
	NeedsConfirmFrame,
	WireDupeGroup,
	WireDupeMember
} from '#lib/engine/protocol.ts';
import { formatBytes, plural } from '#lib/util/format.ts';

// --- the member chip --------------------------------------------------------

/** A member chip's word. Declared here, not imported, so nothing Svelte-shaped. */
export type MemberTone = 'kept' | 'duplicate' | 'skipped';

/**
 * A member's chip. `suspicious` outranks `keep`: a member wearing both is a
 * problem first.
 */
export function memberTone(member: WireDupeMember): MemberTone {
	if (member.suspicious !== null) return 'skipped';
	return member.keep ? 'kept' : 'duplicate';
}

// --- selection --------------------------------------------------------------

/**
 * The default selection: every copy the engine did not pick as keeper, tier 1
 * only. A tier-2 group is a name-and-size match whose copies can differ in
 * subtitles or audio, so pre-ticking a guess would lose the only copy carrying
 * a person's language.
 */
export function selectionFor(groups: readonly WireDupeGroup[]): Set<string> {
	const selected = new Set<string>();
	for (const group of groups) {
		if (group.tier !== 1) continue;
		for (const member of group.members) {
			if (!member.keep) selected.add(member.key);
		}
	}
	return selected;
}

/** Toggle one key. Returns a NEW set, so a `$state` replacement is a real change. */
export function toggle(selection: ReadonlySet<string>, key: string): Set<string> {
	const next = new Set(selection);
	if (next.has(key)) next.delete(key);
	else next.add(key);
	return next;
}

/** Every key in one group, in report order. */
export function groupKeys(group: WireDupeGroup): string[] {
	return group.members.map((member) => member.key);
}

/** A group's keys added to the selection (its "Select all"). */
export function selectKeys(selection: ReadonlySet<string>, keys: readonly string[]): Set<string> {
	return new Set([...selection, ...keys]);
}

/** A group's keys removed from the selection (its "Clear"). */
export function clearKeys(selection: ReadonlySet<string>, keys: readonly string[]): Set<string> {
	const next = new Set(selection);
	for (const key of keys) next.delete(key);
	return next;
}

/** Whether a group is fully, partly or not at all selected. */
export type GroupSelection = 'all' | 'some' | 'none';

export function groupSelectionState(
	group: WireDupeGroup,
	selection: ReadonlySet<string>
): GroupSelection {
	if (group.members.length === 0) return 'none';
	let chosen = 0;
	for (const member of group.members) {
		if (selection.has(member.key)) chosen += 1;
	}
	if (chosen === 0) return 'none';
	return chosen === group.members.length ? 'all' : 'some';
}

// --- the totals -------------------------------------------------------------

export interface Totals {
	count: number;
	bytes: number;
}

/** What the current selection would move: the footer's count and byte total. */
export function groupTotals(
	selection: ReadonlySet<string>,
	groups: readonly WireDupeGroup[]
): Totals {
	let count = 0;
	let bytes = 0;
	for (const group of groups) {
		for (const member of group.members) {
			if (!selection.has(member.key)) continue;
			count += 1;
			bytes += member.size;
		}
	}
	return { count, bytes };
}

/** The display paths behind a selection, in report order. Never sent back. */
export function selectedPaths(
	selection: ReadonlySet<string>,
	groups: readonly WireDupeGroup[]
): string[] {
	const paths: string[] = [];
	for (const group of groups) {
		for (const member of group.members) {
			if (selection.has(member.key)) paths.push(member.relative);
		}
	}
	return paths;
}

/** The selected members' own byte total, from the frame's members. */
export function selectedBytes(
	selection: ReadonlySet<string>,
	groups: readonly WireDupeGroup[]
): number {
	return groupTotals(selection, groups).bytes;
}

// --- copy -------------------------------------------------------------------

/**
 * What the scan covered and what it found — one sentence, from the frame's own
 * counts, since the same string is the header summary and the empty state.
 */
export function scanSentence(frame: DupesFrame): string {
	const files = plural(frame.scannedFiles, 'file');
	const bytes = formatBytes(frame.scannedBytes);
	const groups = plural(frame.groups.length, 'group');
	const reclaimable = formatBytes(frame.reclaimableBytes);
	return `Scanned ${files} · ${bytes}: ${groups} · ${reclaimable} reclaimable.`;
}

/**
 * One reason, and how many files wore it. Printing `unparsed` one per row gave a
 * wall of thousands of lines for six distinct reasons; grouping is what makes
 * it readable.
 */
export interface UnparsedGroup {
	reason: string;
	count: number;
	/** The first few paths, so the reason is checkable. */
	examples: string[];
}

/** How many paths to show under a reason before saying "and N more". */
const EXAMPLES_PER_REASON = 3;

/**
 * Group the engine's `unparsed` lines by their reason. Split on the LAST
 * " — ": a real filename may contain it, an engine reason never does.
 */
export function groupUnparsed(unparsed: readonly string[]): UnparsedGroup[] {
	const byReason = new Map<string, { count: number; examples: string[] }>();
	for (const entry of unparsed) {
		const trimmed = entry.trim();
		if (trimmed === '') continue;
		const cut = trimmed.lastIndexOf(' — ');
		const path = cut === -1 ? trimmed : trimmed.slice(0, cut);
		const reason = cut === -1 ? 'no reason given' : trimmed.slice(cut + 3).trim();
		const slot = byReason.get(reason) ?? { count: 0, examples: [] };
		slot.count += 1;
		if (slot.examples.length < EXAMPLES_PER_REASON) slot.examples.push(path);
		byReason.set(reason, slot);
	}
	return [...byReason.entries()]
		.map(([reason, slot]) => ({ reason, count: slot.count, examples: slot.examples }))
		.sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason));
}

// --- the confirm round-trip -------------------------------------------------

export interface ConfirmFacts {
	paths: string[];
	count: number;
	bytes: number;
	trashDir: string | null;
}

/**
 * What the confirm sheet shows, from the `needsConfirm` FRAME — the engine's own
 * paths, written before the answer, so what the sheet names is what moves. The
 * selection only stands in when a frame carries no numbers, and for DISPLAY:
 * the request still carries keys.
 */
export function confirmFacts(
	frame: NeedsConfirmFrame,
	groups: readonly WireDupeGroup[],
	selection: ReadonlySet<string>
): ConfirmFacts {
	const fallbackPaths = selectedPaths(selection, groups);
	return {
		paths: frame.paths.length > 0 ? frame.paths : fallbackPaths,
		count: frame.count > 0 ? frame.count : fallbackPaths.length,
		bytes: frame.bytes > 0 ? frame.bytes : selectedBytes(selection, groups),
		trashDir: frame.trashDir
	};
}

export interface ApplySummary {
	moved: number;
	refused: number;
	bytesMoved: number;
	trashDir: string | null;
}

function countOf(value: unknown): number {
	if (Array.isArray(value)) return value.length;
	return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/**
 * The success answer, or `null` when the engine asked for confirmation instead.
 * Answer fields are `unknown` on the wire, so each is read defensively and a
 * missing array is zero files, never `NaN`.
 */
/** The notice after a move. Says "nothing moved" rather than a 0-file success. */
export function moveNotice(outcome: ApplySummary): { level: 'info' | 'warn'; text: string } {
	if (outcome.refused > 0) {
		return {
			level: 'warn',
			text: `Moved ${plural(outcome.moved, 'file')}; ${plural(outcome.refused, 'file')} were refused.`
		};
	}
	if (outcome.moved === 0) return { level: 'warn', text: 'Nothing was moved.' };
	return {
		level: 'info',
		text: `Moved ${plural(outcome.moved, 'file')} · ${formatBytes(outcome.bytesMoved)} to the trash. The space is freed when you empty it.`
	};
}

export function applySummary(answer: AnswerFor<'dupes.apply'>): ApplySummary | null {
	const record: Record<string, unknown> = { ...answer };
	if ('needsConfirm' in record) return null;
	return {
		moved: countOf(record['moved']),
		refused: countOf(record['refused']),
		bytesMoved: countOf(record['bytesMoved']),
		trashDir: typeof record['trashDir'] === 'string' ? record['trashDir'] : null
	};
}
