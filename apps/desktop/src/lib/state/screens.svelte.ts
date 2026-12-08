/**
 * Screen state that outlives the screen: SvelteKit has no keep-alive, so the
 * answer is a module singleton per screen, and frame routing lives at module
 * scope because a scan that finished on another tab would otherwise be lost.
 * Anything the engine owns stays there: an expired `scanId` is still refused.
 */
import {
	selectionFor,
	type DupeSort,
	type DupeTierFilter
} from '#lib/components/app/dupes-view.ts';
import { emptyFilters, type PlanFilters, type PlanRow } from "#lib/components/app/plan-filters.ts";
import type { DoctorFilter } from "#lib/components/app/doctor-view.ts";
import type { Band } from "#lib/components/app/transfer-band.ts";
import type {
	DupesFrame,
	DoctorFrame,
	Frame,
	NeedsConfirmFrame,
	PlanResult,
	PurgePlanFrame,
	TrashFrame
} from "#lib/engine/protocol.ts";

import {
	PREF_KEYS,
	asBoolean,
	asOneOf,
	asPlanFilters,
	asStringArray,
	browserPrefs,
	readPref,
	writePref,
	type PrefStore
} from "#lib/state/prefs.ts";

/** A scan scope: the folders a person picked, or everything on the drive. */
export type ScanScope = "folders" | "drive";

/** What a scan compares. The first two read no file content. */
export type DupeMode = "identical" | "name" | "name-and-size";

/** How close two names must be. */
export type DupeLevel = "exact" | "high" | "medium" | "loose";

/**
 * The Plan screen. `plan` is `$state.raw` on purpose: a plan is replaced
 * wholesale, so a deep proxy over thousands of rows would cost for nothing.
 */
export class PlanScreen {
	plan = $state.raw<PlanResult | null>(null);
	filters = $state<PlanFilters>({ device: "", show: "", since: "all" });
	showDraft = $state("");
	selected = $state<PlanRow | null>(null);
	/** Source paths removed by hand. Kept across tabs, because it is intent. */
	excluded = $state<string[]>([]);
	dryRunNote = $state<string | null>(null);
	failure = $state<Band | null>(null);
	loading = $state(false);
	refetching = $state(false);
	confirming = $state(false);
	/** Whether a plan has ever been asked for, so remounting does not re-ask. */
	requested = $state(false);

	#prefs: PrefStore | null;

	constructor(prefs: PrefStore | null) {
		this.#prefs = prefs;
		const saved = readPref(prefs, PREF_KEYS.planFilters, asPlanFilters, emptyFilters());
		this.filters = saved;
		this.showDraft = saved.show;
	}

	/** Replace the filters, and remember them for the next launch. */
	setFilters(next: PlanFilters): void {
		this.filters = next;
		writePref(this.#prefs, PREF_KEYS.planFilters, next);
	}
}

/** The Duplicates screen. */
export class DupesScreen {
	scan = $state.raw<DupesFrame | null>(null);
	selection = $state<Set<string>>(new Set());
	scanning = $state(false);
	applying = $state(false);
	failure = $state<Band | null>(null);
	staleSelection = $state(false);
	pendingConfirm = $state<NeedsConfirmFrame | null>(null);
	sheetOpen = $state(false);
	scope = $state<ScanScope>("folders");
	/** The folders a scan is pointed at. Empty means "nothing to scan yet". */
	folders = $state<string[]>([]);
	/** What a scan compares. `name-and-size` needs no file reads. */
	mode = $state<DupeMode>("name-and-size");
	/** How close two names must be. */
	level = $state<DupeLevel>("high");
	/** View intent: it outlives tab changes and re-scans, unlike the report itself. */
	query = $state('');
	tierFilter = $state<DupeTierFilter>('all');
	sort = $state<DupeSort>('size');
	/**
	 * What the drive's trash is still holding. A duplicate is MOVED to
	 * `<destRoot>/.portage/trash/<date>/`, which frees nothing on the same drive,
	 * so this is the space that becomes real when the trash is emptied.
	 */
	trash = $state.raw<TrashFrame | null>(null);
	/** When that reading arrived. A reading expires in the engine after 10 minutes. */
	trashReadAt = $state<Date | null>(null);
	/** Why the last reading failed, or `null`. A failed read is not an empty trash. */
	trashError = $state<string | null>(null);
	trashBusy = $state(false);
	emptying = $state(false);
	/** A restore is in flight; the Undo rows are one at a time. */
	restoring = $state(false);
	/**
	 * What the open empty-sheet is about: `null` = the whole trash, an array =
	 * those day folders. Remembered because the CONFIRM must not widen the scope
	 * the sheet just described.
	 */
	emptyDays = $state<string[] | null>(null);
	emptyLoose = $state(false);
	/** Whether the open empty-sheet may forget records that are gone. */
	emptyForget = $state(false);
	/** When the report in hand arrived. What "scanned 4 min ago" is read from. */
	scannedAt = $state<Date | null>(null);

	#prefs: PrefStore | null;

	constructor(prefs: PrefStore | null) {
		this.#prefs = prefs;
		this.scope = readPref(prefs, PREF_KEYS.dupesScope, asOneOf(["folders", "drive"]), "folders");
		this.folders = readPref(prefs, PREF_KEYS.dupesFolders, asStringArray, []);
		this.mode = readPref(
			prefs,
			PREF_KEYS.dupesMode,
			asOneOf(["identical", "name", "name-and-size"]),
			"name-and-size"
		);
		this.level = readPref(
			prefs,
			PREF_KEYS.dupesLevel,
			asOneOf(["exact", "high", "medium", "loose"]),
			"high"
		);
	}

	/** Change what a scan covers. The report belongs to the old scope and goes. */
	setScope(next: ScanScope): void {
		if (next === this.scope) return;
		this.scope = next;
		this.#discardReport();
		writePref(this.#prefs, PREF_KEYS.dupesScope, next);
	}

	/** Replace the chosen folders. The report belongs to the old set and goes. */
	setFolders(next: string[]): void {
		this.folders = next;
		this.#discardReport();
		writePref(this.#prefs, PREF_KEYS.dupesFolders, next);
	}

	/** Change what is compared. The report answers a different question now. */
	setMode(next: DupeMode): void {
		if (next === this.mode) return;
		this.mode = next;
		this.#discardReport();
		writePref(this.#prefs, PREF_KEYS.dupesMode, next);
	}

	/** Change the name bar. Same reasoning as `setMode`. */
	setLevel(next: DupeLevel): void {
		if (next === this.level) return;
		this.level = next;
		this.#discardReport();
		writePref(this.#prefs, PREF_KEYS.dupesLevel, next);
	}

	/** A report whose question changed, or whose files moved, is no longer the answer. */
	#discardReport(): void {
		this.scan = null;
		this.selection = new Set();
		this.staleSelection = false;
		this.scannedAt = null;
	}

	/** Throw the cached trash reading away; the next `trash.status` replaces it. */
	clearTrash(): void {
		this.trash = null;
		this.trashReadAt = null;
	}
}

/** The Purge screen. */
export class PurgeScreen {
	plan = $state.raw<PurgePlanFrame | null>(null);
	plannedAt = $state<Date | null>(null);
	selection = $state<Set<string>>(new Set());
	planning = $state(false);
	applying = $state(false);
	reRead = $state(false);
	failure = $state<Band | null>(null);
	staleSelection = $state(false);
	pendingConfirm = $state<NeedsConfirmFrame | null>(null);
	sheetOpen = $state(false);

	#prefs: PrefStore | null;

	constructor(prefs: PrefStore | null) {
		this.#prefs = prefs;
		this.reRead = readPref(prefs, PREF_KEYS.purgeVerify, asBoolean, false);
	}

	setReRead(next: boolean): void {
		this.reRead = next;
		writePref(this.#prefs, PREF_KEYS.purgeVerify, next);
	}
}

/** The Doctor screen. */
export class DoctorScreen {
	report = $state.raw<DoctorFrame | null>(null);
	running = $state(false);
	filter = $state<DoctorFilter>("all");
	failure = $state<Band | null>(null);
	/**
	 * When these checks ran. A report card with no date is a claim you cannot act
	 * on: "destination ok" is a different statement a minute later.
	 */
	checkedAt = $state<Date | null>(null);

	#prefs: PrefStore | null;

	constructor(prefs: PrefStore | null) {
		this.#prefs = prefs;
		this.filter = readPref(prefs, PREF_KEYS.doctorFilter, asOneOf(["all", "problems"]), "all");
	}

	setFilter(next: DoctorFilter): void {
		this.filter = next;
		writePref(this.#prefs, PREF_KEYS.doctorFilter, next);
	}
}

/**
 * The Transfer screen's own flags. The run view itself lives in `run.svelte.ts`,
 * which was always module-scoped; what belongs here is the intent URL state.
 */
export class TransferScreen {
	starting = $state(false);
	startFailure = $state<Band | null>(null);
	nothingToMove = $state(false);
	startingNames = $state<string[]>([]);
	firstVerifyAt = $state<number | null>(null);
	busy = $state(false);
	/**
	 * The intent URL a person actually ASKED for, one-shot: `/transfer?mode=…` can
	 * arrive from a bookmark, a reload or a Back button, and starting a copy from
	 * any of those acts on nobody's request. `request` mints the token on a click.
	 */
	pending = $state<string | null>(null);

	/** An intent that arrived without a token and is waiting to be started. */
	awaitingStart = $state<string | null>(null);

	/** Mint the one-shot token for a click. */
	request(search: string): void {
		this.pending = search;
	}

	/**
	 * Consume the token, if it matches. A fixture is exempt: it cannot copy
	 * anything, and gating it would make `?mock=run&mode=…` unreachable.
	 */
	takeIntent(search: string, mock = false): boolean {
		if (mock) return true;
		if (this.pending !== search) return false;
		this.pending = null;
		return true;
	}
}
/** The Settings screen's unsaved draft. Local to the window, never persisted. */
export class SettingsScreen {
	draft = $state<string | null>(null);
	saving = $state(false);
	saveError = $state<string | null>(null);
	saveFix = $state("");
	loaded = $state(false);
}

function buildScreens(prefs: PrefStore | null) {
	const plan = new PlanScreen(prefs);
	const dupes = new DupesScreen(prefs);
	const purge = new PurgeScreen(prefs);
	const doctor = new DoctorScreen(prefs);
	const transfer = new TransferScreen();
	const settings = new SettingsScreen();

	/**
	 * Throw away everything that belonged to an ENGINE PROCESS: a report's
	 * `scanId` is only alive as long as the process that issued it, which is why
	 * reports are never written to disk. Preferences stay — inputs, not facts.
	 */
	function reset(): void {
		plan.plan = null;
		plan.requested = false;
		plan.selected = null;
		plan.failure = null;
		plan.dryRunNote = null;
		plan.loading = false;
		plan.refetching = false;
		plan.confirming = false;
		plan.excluded = [];

		dupes.scan = null;
		dupes.selection = new Set();
		dupes.scanning = false;
		dupes.applying = false;
		dupes.failure = null;
		dupes.staleSelection = false;
		dupes.pendingConfirm = null;
		dupes.sheetOpen = false;

		purge.plan = null;
		purge.plannedAt = null;
		purge.selection = new Set();
		purge.planning = false;
		purge.applying = false;
		purge.failure = null;
		purge.staleSelection = false;
		purge.pendingConfirm = null;
		purge.sheetOpen = false;

		doctor.report = null;
		doctor.running = false;
		doctor.failure = null;

		transfer.starting = false;
		transfer.startFailure = null;
		transfer.nothingToMove = false;
		transfer.startingNames = [];
		transfer.firstVerifyAt = null;
		transfer.busy = false;

		settings.draft = null;
		settings.saving = false;
		settings.saveError = null;
		settings.saveFix = "";
		settings.loaded = false;
	}

	return { plan, dupes, purge, doctor, transfer, settings, reset };
}

export const screens = buildScreens(browserPrefs());

/**
 * Route a frame into the screen it belongs to.
 *
 * Pure enough to test: it takes the store bag as an argument rather than closing
 * over the singleton, so a test can drive it with fakes.
 */
export function routeFrame(frame: Frame, into: ReturnType<typeof buildScreens> = screens): void {
	switch (frame.type) {
		case "plan": {
			into.plan.plan = frame.plan;
			into.plan.requested = true;
			into.plan.failure = null;
			return;
		}
		case "dupes": {
			// A fresh report invalidates the sheet that described an older one.
			if (into.dupes.pendingConfirm?.action === 'dupes.apply') {
				into.dupes.pendingConfirm = null;
				into.dupes.sheetOpen = false;
			}
			// A cancelled or failed scan carries no report. Painting its zeros over
			// an existing one would turn "stopped" into "no duplicates found".
			if (frame.phase === "cancelled" || frame.phase === "failed") {
				into.dupes.scanning = false;
				into.dupes.failure =
					frame.phase === "cancelled"
						? {
								what: "The scan was stopped.",
								means:
									"Nothing on the drive was changed, and no report was produced by the stopped run.",
								todo: "Scan again when you want a fresh report.",
								code: null
							}
						: {
								what: frame.message ?? "The scan did not finish.",
								means: "No report was produced, so this screen is not counting anything.",
								todo: "Check the drive is still plugged in, then scan again.",
								code: null
							};
				return;
			}
			into.dupes.scan = frame;
			into.dupes.scannedAt = new Date();
			into.dupes.scanning = false;
			into.dupes.failure = null;
			// A fresh report re-derives the default selection: tier 1 inside,
			// everything else out. Keeping an old selection across a new scan would
			// point keys at a report the engine no longer holds.
			into.dupes.selection = selectionFor(frame.groups);
			into.dupes.staleSelection = false;
			return;
		}
		case "purgePlan": {
			into.purge.plan = frame;
			into.purge.plannedAt = new Date();
			into.purge.selection = new Set();
			into.purge.staleSelection = false;
			return;
		}
		case "trash": {
			if (into.dupes.pendingConfirm?.action === 'trash.empty') {
				into.dupes.pendingConfirm = null;
				into.dupes.sheetOpen = false;
			}
			// A `trash.empty` must echo back THIS frame's id, so the reading is
			// captured whether or not the screen is mounted.
			into.dupes.trash = frame;
			into.dupes.trashReadAt = new Date();
			into.dupes.trashError = null;
			return;
		}
		case "doctor": {
			into.doctor.report = frame;
			into.doctor.checkedAt = new Date();
			return;
		}
		case "needsConfirm": {
			// The sheet belongs to whichever screen asked for the action.
			if (frame.action === "dupes.apply") {
				into.dupes.pendingConfirm = frame;
				into.dupes.sheetOpen = true;
			} else if (frame.action === "purge.apply") {
				into.purge.pendingConfirm = frame;
				into.purge.sheetOpen = true;
			} else if (frame.action === "trash.empty") {
				// Emptying the trash is the second half of "reclaim": it belongs to
				// the screen that found the duplicates, not to a screen with no
				// context for it.
				into.dupes.pendingConfirm = frame;
				into.dupes.sheetOpen = true;
			}
			return;
		}
		default:
			return;
	}
}

/** A fresh bag of stores. Tests pass `null` so nothing is read from disk. */
export function freshScreens(prefs: PrefStore | null = null) {
	return buildScreens(prefs);
}
