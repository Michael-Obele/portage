<script lang="ts">
	/**
	 * Duplicates — where the wasted space is, and exactly which copies move.
	 * The engine decides and hands over opaque keys (`k0..kN`); a path is never sent
	 * back, and an unknown key refuses the WHOLE call rather than moving part of a
	 * selection nobody reviewed. Nothing auto-scans: a scan can take minutes.
	 */

	import { Search } from '@lucide/svelte';

	import ConfirmSheet from '#lib/components/app/confirm-sheet.svelte';
	import DupesGroups from '#lib/components/app/dupes-groups.svelte';
	import {
		applySummary,
		clearKeys,
		confirmFacts,
		confirmIdFor,
		confirmMismatchBand,
		emptyFailureBand,
		filterGroups,
		fuzzyBudgetCopy,
		groupKeys,
		groupTotals,
		groupUnparsed,
		makePageKey,
		moveNotice,
		scanSentence,
		selectKeys,
		selectNonKeepers,
		selectionFor,
		shownFor,
		STALE_REPORT_COPY,
		sortGroups,
		staleReportCopy,
		toggle,
		trashUnreadableCopy
	} from '#lib/components/app/dupes-view.ts';
	import { EmptyState, ErrorBand, PageHeader, SkeletonRows } from '#lib/components/app/index.ts';
	import StatStrip from '#lib/components/app/stat-strip.svelte';
	import { CONTROL } from '#lib/components/app/tokens.ts';
	import { failureBand, type Band } from '#lib/components/app/transfer-band.ts';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import {
		Select,
		SelectContent,
		SelectItem,
		SelectTrigger
	} from '#lib/components/ui/select/index.js';
	import { ToggleGroup, ToggleGroupItem } from '#lib/components/ui/toggle-group/index.js';
	import type { DupesFrame, NeedsConfirmFrame, TrashFrame } from '#lib/engine/protocol.ts';
	import { app } from '#lib/state/app.svelte.ts';
	import { screens } from '#lib/state/screens.svelte.ts';
	import { cn } from '#lib/utils.ts';
	import { isInsideMount } from '#lib/util/mount.ts';
	import { chooseFolders, revealPath } from '#lib/util/shell.ts';
	import { formatBytes, formatNumber, plural, truncateFront } from '#lib/util/format.ts';
	import { createNow } from '#lib/util/now.svelte.ts';
	import { ageOf, dayAge, readingExpired } from '#lib/util/relative-time.ts';

	/**
	 * In a module store (see `lib/state/screens.svelte.ts`): a scan is minutes of
	 * work, so a tab click must not throw it away, and a frame that arrives with no
	 * observer must still be captured. Reads are aliases; writes go through `screen.`.
	 */
	const screen = screens.dupes;
	const scan = $derived(screen.scan);
	/** Selected keys — never paths. Replaced, not mutated, so the UI reacts. */
	const selection = $derived(screen.selection);
	const scanning = $derived(screen.scanning);
	const applying = $derived(screen.applying);
	const failure = $derived(screen.failure);
	/** The engine's `needsConfirm` frame for THIS screen's action. */
	const pendingConfirm = $derived(screen.pendingConfirm);
	const sheetOpen = $derived(screen.sheetOpen);
	/** What the drive's trash is still holding — the bytes a move did NOT free. */
	const trash = $derived<TrashFrame | null>(screen.trash);
	const trashBusy = $derived(screen.trashBusy);
	const emptying = $derived(screen.emptying);
	const restoring = $derived(screen.restoring);
	const trashError = $derived(screen.trashError);
	const fuzzyBudgetNote = $derived(fuzzyBudgetCopy(scan?.fuzzyBudgetExhausted));
	const trashUnreadableNote = $derived(
		trash === null ? null : trashUnreadableCopy(trash.unreadable)
	);

	const groups = $derived(scan?.groups ?? []);
	const query = $derived(screen.query);
	const tierFilter = $derived(screen.tierFilter);
	const sort = $derived(screen.sort);
	/** Filtering and ordering happen BEFORE paging: a hidden group is never counted. */
	const filteredGroups = $derived(
		sortGroups(filterGroups(groups, { query, tier: tierFilter }), sort)
	);
	const filteredKeys = $derived(filteredGroups.flatMap(groupKeys));

	/**
	 * 50 — measured: a real whole-drive scan's 5 262 groups / 15 848 rows froze the
	 * webview hard enough that no script would run.
	 */
	const GROUPS_PAGE = 50;
	const TIER_OPTIONS = [
		{ value: 'all', label: 'All tiers' },
		{ value: '1', label: 'Tier 1 · proven' },
		{ value: '2', label: 'Tier 2 · same episode' },
		{ value: '3', label: 'Tier 3 · name match' }
	] as const;
	const SORT_OPTIONS = [
		{ value: 'size', label: 'Biggest first' },
		{ value: 'name', label: 'Name A–Z' },
		{ value: 'tier', label: 'Tier, then size' }
	] as const;
	/** plan-filters.svelte's trigger, with room for the short labels used here. */
	const TRIGGER = cn(
		CONTROL,
		'h-8 max-w-full justify-between rounded-control border border-input bg-transparent px-2.5'
	);

	/**
	 * Keyed by the report AND the view rule: a filter change starts at page one,
	 * with no state written during render.
	 */
	let paging = $state<{ key: string; shown: number }>({ key: '', shown: GROUPS_PAGE });
	const pageKey = $derived(
		makePageKey({
			scanId: scan?.scanId ?? null,
			mode: screen.mode,
			level: screen.level,
			query,
			tier: tierFilter,
			sort
		})
	);
	const shownCount = $derived(shownFor(pageKey, paging, GROUPS_PAGE));
	const visibleGroups = $derived(filteredGroups.slice(0, shownCount));
	const hiddenGroups = $derived(Math.max(0, filteredGroups.length - visibleGroups.length));
	const visibleKeys = $derived(new Set(visibleGroups.flatMap(groupKeys)));
	/** Keys already ticked in groups the current view does not show. */
	const hiddenSelected = $derived([...selection].filter((key) => !visibleKeys.has(key)).length);
	const tierLabel = $derived(
		TIER_OPTIONS.find((option) => option.value === String(tierFilter))?.label ?? 'All tiers'
	);
	const sortLabel = $derived(
		SORT_OPTIONS.find((option) => option.value === sort)?.label ?? 'Biggest first'
	);

	function showMoreGroups(): void {
		paging = { key: pageKey, shown: shownCount + GROUPS_PAGE };
	}

	function toggleKey(key: string): void {
		if (staleSelection) return;
		screen.selection = toggle(selection, key);
	}

	function selectGroup(keys: string[]): void {
		if (staleSelection) return;
		screen.selection = selectKeys(selection, keys);
	}

	function clearGroup(keys: string[]): void {
		if (staleSelection) return;
		screen.selection = clearKeys(selection, keys);
	}

	function selectFiltered(): void {
		if (staleSelection) return;
		screen.selection = selectNonKeepers(selection, filteredGroups);
	}

	function clearFiltered(): void {
		if (staleSelection) return;
		screen.selection = clearKeys(selection, filteredKeys);
	}

	function setTier(value: string | undefined): void {
		screen.tierFilter = value === '1' ? 1 : value === '2' ? 2 : value === '3' ? 3 : 'all';
	}

	function setSort(value: string | undefined): void {
		screen.sort = value === 'name' || value === 'tier' ? value : 'size';
	}
	const totals = $derived(groupTotals(selection, groups));
	/** A ticking clock, so "scanned 4 minutes ago" stays true while it is read. */
	const clockNow = createNow();
	const scannedAge = $derived(
		screen.scannedAt === null ? null : ageOf(screen.scannedAt.getTime(), clockNow.now)
	);
	// The engine expires its records after 10 minutes. Past the app's window the
	// report (or trash reading) is stale whether or not a call has failed yet.
	const reportExpired = $derived(
		readingExpired(screen.scannedAt?.getTime() ?? null, clockNow.now)
	);
	const staleSelection = $derived(screen.staleSelection || reportExpired);
	const staleReportNote = $derived(staleReportCopy(staleSelection));
	const trashExpired = $derived(
		trash !== null && readingExpired(screen.trashReadAt?.getTime() ?? null, clockNow.now)
	);
	const trashAge = $derived(
		screen.trashReadAt === null ? null : ageOf(screen.trashReadAt.getTime(), clockNow.now)
	);

	/**
	 * `dupes.apply` and `trash.empty` both answer with a `needsConfirm` frame and need
	 * the same typed word, so they share one sheet; a second would drift.
	 */
	const sheet = $derived.by(() => {
		const pending = pendingConfirm;
		if (pending === null) return null;
		if (pending.action === 'trash.empty') {
			return {
				action: 'trash.empty' as const,
				title: 'Empty the trash',
				confirmWord: 'Empty',
				// The folder NAME, not the full path: the sheet states the trash dir, and a
				// repeated long prefix wraps mid-byte — "2026-11-07" became two folders.
				paths: pending.paths.map((path) => path.split('/').pop() ?? path),
				count: pending.count,
				bytes: pending.bytes,
				trashDir: pending.trashDir
			};
		}
		const moving = confirmFacts(pending, groups, selection);
		return {
			action: 'dupes.apply' as const,
			title: 'Move to the trash',
			confirmWord: 'Move',
			...moving
		};
	});

	/**
	 * `configured` is the engine's own roots; `drive` is the mount holding the
	 * destination — tidying 2 TB means the whole drive, not one folder on it.
	 */
	const scope = $derived(screen.scope);
	/** The folders a scan is pointed at, when it is not the whole drive. */
	const folders = $derived(screen.folders);
	const mode = $derived(screen.mode);
	const level = $derived(screen.level);

	/** The longest mount that contains the destination, or `null`. */
	const driveMount = $derived.by((): string | null => {
		const dest = app.config?.dest_root.trim() ?? '';
		if (dest === '') return null;
		let best: string | null = null;
		for (const volume of app.volumes) {
			// NEVER the root filesystem: with the drive unplugged the destination still
			// sits under `/`, so the longest mount becomes `/` and a whole-drive scan
			// would walk the system disk.
			if (volume.mountPoint === '/') continue;
			if (!isInsideMount(dest, volume.mountPoint)) continue;
			if (best === null || volume.mountPoint.length > best.length) best = volume.mountPoint;
		}
		return best;
	});

	/**
	 * Scan stays dead until a target exists: falling back to "whatever the config
	 * says" is how a person tidies a folder they never chose.
	 */
	const canScan = $derived(scope === 'drive' ? driveMount !== null : folders.length > 0);

	/** The target roots, or `null` when the controls do not describe one. */
	const targetRoots = $derived<string[] | null>(
		scope === 'drive' ? (driveMount === null ? null : [driveMount]) : folders
	);

	/** A dead engine is a condition of the world, derived — never copied into state. */
	const engineStopped = $derived(app.connection === 'stopped');
	const busy = $derived(scanning && !engineStopped);

	// Only when this screen has something the shell's banner does not say: a scan
	// that died mid-walk, or a report that can no longer be acted on.
	const stoppedBand = $derived<Band | null>(
		engineStopped && (scanning || scan !== null)
			? {
					what: scanning
						? 'The engine stopped while the scan was running.'
						: 'The engine is not running, so this report cannot be acted on.',
					means: scanning
						? 'The report was never finished, so nothing on this screen is a count of anything.'
						: 'A scan belongs to the engine process that made it, so restarting the engine is what makes a new one possible.',
					todo: 'Start the engine again, then scan.',
					code: null
				}
			: null
	);

	/** What the band shows: a dead engine outranks a stale failure sentence. */
	const band = $derived(stoppedBand ?? failure);

	const summary = $derived.by(() => {
		const current = scan;
		if (scanning) {
			return current === null
				? 'Comparing the scan roots. Nothing moves until you pick it.'
				: 'Comparing the scan roots again; the groups below are the previous report.';
		}
		// The stat strip below carries files, bytes, groups and the reclaimable total;
		// repeating them here gave a reader two places to check for one fact.
		if (current !== null) return '';
		return mode === 'identical'
			? 'Reads every byte of every same-size file to prove a copy. Slow on a whole drive; Cancel stops it.'
			: mode === 'name'
				? 'Compares names without reading any file content. A lead, not proof: open the folder and look before deleting.'
				: 'Compares names and sizes without reading any file content, so a whole drive takes seconds. Nothing moves until you pick it.';
	});

	const stats = $derived.by(() => {
		const current = scan;
		if (current === null) return [];
		return [
			{
				label: 'Groups',
				value: plural(current.groups.length, 'group'),
				hint: `${plural(current.tier1Count, 'byte-identical group')} · ${plural(current.tier2Count, 'same-episode group')}${(current.tier3Count ?? 0) > 0 ? ` · ${plural(current.tier3Count ?? 0, 'name group')}` : ''}`
			},
			{
				label: 'Reclaimable',
				value: formatBytes(current.reclaimableBytes),
				hint: 'from this report'
			},
			{ label: 'Files compared', value: plural(current.scannedFiles, 'file') },
			{
				label: 'Bytes compared',
				value: formatBytes(current.scannedBytes),
				tone: 'muted' as const
			}
		];
	});

	const moveDisabled = $derived(
		scan === null || busy || applying || staleSelection || engineStopped || totals.count === 0
	);

	const caveats = $derived.by(() => {
		const current = scan;
		if (current === null) return [];
		return current.truncated.map((path) => ({
			path,
			note: 'truncated — far smaller than its siblings'
		}));
	});

	/**
	 * A cold launch has no volumes and the engine emits none, so a persisted "Whole
	 * drive" scope would be a disabled chip. Ask once, as Home and Plan do.
	 */
	let asked = $state(false);
	$effect(() => {
		if (asked) return;
		if (app.connection !== 'connected' && app.connection !== 'mock') return;
		asked = true;
		if (app.config === null) void app.loadConfig().catch(() => {});
		void app.loadVolumes().catch(() => {});
		// A drive that already has a trash must say so on arrival: otherwise the
		// only way to discover it is to press a scan that finds nothing new.
		void refreshTrash();
	});

	/**
	 * Grouped by cause, not one row per file: a real archive lists six thousand
	 * names with few distinct reasons, and a wall of lines teaches nobody anything.
	 */
	const unparsedGroups = $derived(scan === null ? [] : groupUnparsed(scan.unparsed));

	/**
	 * Disabled rather than allowed to fail: the guard inside `scanNow` is the safety
	 * net, and this states the same rule early enough to skip reading an error.
	 */
	const driveUnknown = $derived(scope === 'drive' && driveMount === null);

	/** When the running scan started, so the screen can count. */
	let scanStartedAt = $state<number | null>(null);
	const scanSeconds = $derived(
		scanStartedAt === null ? 0 : Math.max(0, Math.floor((clockNow.now - scanStartedAt) / 1000))
	);

	/**
	 * A real cancel: the scan runs on the engine's own task, so this line is read
	 * while it works (a sequential command loop could not). The engine's `cancelled`
	 * frame is what reports it; a refusal only means the scan had already finished.
	 */
	async function cancelScan(): Promise<void> {
		screen.failure = null;
		try {
			await app.port.send('dupes.cancel', {});
		} catch {
			// Already finished; its report is on the way and it is the truth.
		}
	}

	/**
	 * The answer is immediate; the `dupes` frame is what clears `scanning`, so
	 * clearing it here would race a whole-drive scan. A first scan re-reads the
	 * drive, a repeat reuses the walk; `Re-read drive` is the deliberate refresh.
	 */
	async function scanNow(options: { refresh?: boolean } = {}): Promise<void> {
		if (scanning) return;
		const roots = targetRoots;
		if (roots === null || roots.length === 0) return;
		screen.scanning = true;
		scanStartedAt = Date.now();
		screen.failure = null;
		try {
			await app.port.send('dupes.scan', {
				roots,
				mode: screen.mode,
				similarity: screen.level,
				refresh: options.refresh ?? scan === null
			});
			// A scan says nothing about the trash, and "reclaimable" is only half
			// the story until the person knows what is already waiting to be freed.
			void refreshTrash();
		} catch (error) {
			screen.scanning = false;
			scanStartedAt = null;
			screen.failure = failureBand(error, 'dupes');
		}
	}

	/**
	 * A mode or similarity change answers a different question, so the report is
	 * rebuilt from the same walk without touching the drive.
	 */
	function applyRuleChange(): void {
		if (scanning) return;
		if (targetRoots === null || targetRoots.length === 0) return;
		void scanNow({ refresh: false });
	}

	/** Pick folders with the system picker. Cancelling keeps the old choice. */
	async function askFolders(): Promise<void> {
		const picked = await chooseFolders(driveMount ?? undefined);
		if (picked === null) return;
		screen.setFolders(picked);
		screen.setScope('folders');
	}

	/** Drop one chosen folder. */
	function removeFolder(path: string): void {
		screen.setFolders(folders.filter((folder) => folder !== path));
	}

	/** No `confirm`, so the engine answers with the `needsConfirm` frame that opens the sheet. */
	async function requestMove(): Promise<void> {
		const current = scan;
		if (current === null || moveDisabled) return;
		screen.applying = true;
		screen.failure = null;
		screen.pendingConfirm = null;
		try {
			await app.port.send('dupes.apply', {
				scanId: current.scanId,
				keys: [...selection]
			});
		} catch (error) {
			screen.failure = failureBand(error, 'dupes');
			screen.staleSelection = true;
		} finally {
			screen.applying = false;
		}
	}

	/** The confirmation: the typed word is the sheet's business, the id is its own. */
	async function confirmMove(): Promise<void> {
		const current = scan;
		if (current === null || applying) return;
		const actionId = confirmIdFor(pendingConfirm, current.scanId, 'dupes.apply');
		if (actionId === null) {
			screen.failure = confirmMismatchBand('dupes.apply');
			screen.sheetOpen = false;
			screen.pendingConfirm = null;
			return;
		}
		screen.applying = true;
		screen.failure = null;
		try {
			const answer = await app.port.send('dupes.apply', {
				scanId: current.scanId,
				keys: [...selection],
				confirm: actionId
			});
			const outcome = applySummary(answer);
			// `null` means the engine asked again: the sheet stays open with the
			// facts its own frame just refreshed.
			if (outcome === null) return;
			screen.sheetOpen = false;
			screen.pendingConfirm = null;
			if (outcome.moved > 0) {
				// Files have moved, so the report no longer describes the drive.
				screen.staleSelection = true;
				if ((current.mode ?? screen.mode) === 'identical') {
					// Re-hashing a cold USB drive takes hours; the person decides when.
					app.pushNotice('info', STALE_REPORT_COPY);
				} else {
					await scanNow({ refresh: false });
				}
			}
			const notice = moveNotice(outcome);
			app.pushNotice(notice.level, notice.text);
			// The trash just grew, so the panel that offers to free it must appear
			// now, not after the next visit.
			void refreshTrash();
			if (outcome.refused > 0 && failure === null) {
				screen.failure = {
					what: `${plural(outcome.refused, 'file')} were refused and stayed where they were.`,
					means: `${plural(outcome.moved, 'file')} moved to the trash. The engine will not move a file it cannot vouch for, so the refused copies are untouched.`,
					todo: 'Check the group above before moving anything else. A refused copy is a reason to look, never a reason to retry.',
					code: null
				};
			}
		} catch (error) {
			screen.sheetOpen = false;
			screen.pendingConfirm = null;
			screen.failure = failureBand(error, 'dupes');
			screen.staleSelection = true;
		} finally {
			screen.applying = false;
		}
	}
	/**
	 * Keys only: the engine holds what each key means, so this cannot name a path.
	 * It refuses rather than overwrite, so no typed-word sheet is needed.
	 */
	async function restoreMoves(keys: string[]): Promise<void> {
		if (keys.length === 0 || restoring) return;
		screen.restoring = true;
		screen.failure = null;
		try {
			const answer = await app.port.send('trash.restore', { keys });
			const record: Record<string, unknown> = { ...answer };
			const restored = typeof record['restored'] === 'number' ? record['restored'] : 0;
			const refusals = Array.isArray(record['refused'])
				? (record['refused'] as Array<{ reason?: string }>)
				: [];
			const refused = refusals.length;
			if (restored > 0) {
				// A file came back onto the drive, so the report no longer describes
				// it — a stale "no duplicates found" after an undo is a lie.
				screen.staleSelection = true;
			}
			await refreshTrash();
			if (restored > 0 && (scan?.mode ?? screen.mode) === 'identical') {
				// The same expensive re-hash applies to an undo: leave the stale report
				// marked and let the person scan when they are ready.
				app.pushNotice('info', STALE_REPORT_COPY);
			} else if (restored > 0) {
				// A name scan needs the new walk: a cached listing cannot see a restore.
				await scanNow({ refresh: true });
			}
			app.pushNotice(
				refused > 0 ? 'warn' : 'info',
				refused > 0
					? `Restored ${plural(restored, 'file')}; ${plural(refused, 'file')} refused.`
					: `Restored ${plural(restored, 'file')} to where they came from.`
			);
			if (refused > 0) {
				// The ENGINE's reason, not a guess between two causes.
				const first = refusals[0]?.reason ?? 'the file could not be put back';
				screen.failure = {
					what:
						refused === 1
							? `1 file could not be put back: ${first}`
							: `${plural(refused, 'file')} could not be put back (first: ${first})`,
					means: 'Nothing was overwritten, and the refused files are still in the trash.',
					todo: 'Fix what the reason names, then restore again.',
					code: null
				};
			}
		} catch (error) {
			screen.failure = failureBand(error, 'dupes');
		} finally {
			screen.restoring = false;
		}
	}

	/**
	 * Cheap and read-only, so safe on mount, on scope change and after every move.
	 * It answers with the bytes a move has NOT freed.
	 */
	async function refreshTrash(): Promise<void> {
		// QUEUED, not dropped. Returning early meant the refresh after a move was
		// silently lost whenever the previous reading was still in flight, leaving
		// the panel showing the pre-move numbers under a button that promised them.
		if (trashBusy) {
			refreshQueued = true;
			return;
		}
		screen.trashBusy = true;
		try {
			await app.port.send('trash.status', {});
		} catch (error) {
			// A failed reading is not an empty trash: say so where the panel was,
			// with the way back, instead of letting the section simply vanish.
			screen.clearTrash();
			screen.trashError =
				error instanceof Error && error.message !== ''
					? error.message
					: 'The trash could not be read.';
		} finally {
			screen.trashBusy = false;
			if (refreshQueued) {
				refreshQueued = false;
				void refreshTrash();
			}
		}
	}

	/** A queued refresh. Set when a read is asked for while one is in flight. */
	let refreshQueued = false;

	/**
	 * Throw the cached reading away and read the drive again. The engine expires
	 * a reading after 10 minutes, so this is the way back from a stale panel —
	 * and from a reading that failed outright.
	 */
	async function clearTrashReading(): Promise<void> {
		screen.clearTrash();
		screen.trashError = null;
		await refreshTrash();
	}

	/** What an expired reading costs: a re-read, never a doomed delete attempt. */
	async function rereadExpiredTrash(): Promise<boolean> {
		if (!trashExpired) return false;
		screen.sheetOpen = false;
		screen.pendingConfirm = null;
		await clearTrashReading();
		app.pushNotice(
			'warn',
			'That trash reading had expired, so the trash was re-read. Check the totals, then empty again.'
		);
		return true;
	}

	/**
	 * No `confirm`, so the engine answers with the sheet. The scope is remembered for
	 * the confirm: one that forgot it would empty everything.
	 */
	async function requestEmpty(days?: string[], loose = false, forget = false): Promise<void> {
		const current = trash;
		if (current === null || emptying || trashBusy) return;
		if (await rereadExpiredTrash()) return;
		screen.emptying = true;
		screen.failure = null;
		screen.pendingConfirm = null;
		screen.emptyDays = days === undefined ? null : days;
		screen.emptyLoose = loose;
		screen.emptyForget = forget;
		try {
			const scope =
				days === undefined
					? { ...(forget ? { forgetUnrecorded: true } : {}) }
					: {
							days,
							...(loose ? { loose: true } : {}),
							...(forget ? { forgetUnrecorded: true } : {})
						};
			await app.port.send('trash.empty', { trashId: current.trashId, ...scope });
		} catch (error) {
			screen.failure = { ...failureBand(error, 'dupes'), recovery: 'trash' };
		} finally {
			screen.emptying = false;
		}
	}

	/** The confirmation: the typed word is the sheet's business, the id is ours. */
	async function confirmEmpty(): Promise<void> {
		const current = trash;
		if (current === null || emptying) return;
		if (await rereadExpiredTrash()) return;
		const actionId = confirmIdFor(pendingConfirm, current.trashId, 'trash.empty');
		if (actionId === null) {
			screen.failure = confirmMismatchBand('trash.empty');
			screen.sheetOpen = false;
			screen.pendingConfirm = null;
			return;
		}
		screen.emptying = true;
		screen.failure = null;
		try {
			// Scope was captured when the sheet was SHOWN; confirming never widens it.
			const scope =
				screen.emptyDays === null
					? { ...(screen.emptyForget ? { forgetUnrecorded: true } : {}) }
					: {
							days: screen.emptyDays,
							...(screen.emptyLoose ? { loose: true } : {}),
							...(screen.emptyForget ? { forgetUnrecorded: true } : {})
						};
			const answer = await app.port.send('trash.empty', {
				trashId: current.trashId,
				...scope,
				confirm: actionId
			});
			const record: Record<string, unknown> = { ...answer };
			if ('needsConfirm' in record) return; // the engine asked again
			const freed = typeof record['bytesFreed'] === 'number' ? record['bytesFreed'] : 0;
			const failed = Array.isArray(record['refused']) ? record['refused'].length : 0;

			screen.sheetOpen = false;
			screen.pendingConfirm = null;
			// A refusal keeps the scope: the forget-records way back re-asks for
			// exactly the folders this sheet described.
			if (failed === 0) {
				screen.emptyDays = null;
				screen.emptyLoose = false;
				screen.emptyForget = false;
			}
			// The reading described folders that no longer exist.
			screen.clearTrash();
			await refreshTrash();

			// NTFS rounds allocation, so the delta and the counted bytes never match —
			// and two answers to "how much did I free" is worse than one. The counted
			// bytes are the number we can stand behind.
			app.pushNotice(
				failed > 0 ? 'warn' : 'info',
				failed > 0
					? `Freed ${formatBytes(freed)}; ${plural(failed, 'target')} could not be emptied.`
					: `Freed ${formatBytes(freed)} from the drive.`
			);
			if (failed > 0) {
				screen.failure = emptyFailureBand(record['refused']);
			}
		} catch (error) {
			screen.sheetOpen = false;
			screen.pendingConfirm = null;
			screen.failure = { ...failureBand(error, 'dupes'), recovery: 'trash' };
		} finally {
			screen.emptying = false;
		}
	}
</script>

<PageHeader title="Duplicates" {summary}>
	{#snippet actions()}
		<div class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-2">
			<ToggleGroup
				type="single"
				value={scope}
				spacing={0}
				aria-label="What to scan"
				class="h-8 gap-0 rounded-control bg-muted p-0.5"
				disabled={busy}
				onValueChange={(value) => {
					// bits-ui emits '' when the active item is clicked again. That is
					// not a scope change — it is "nothing selected".
					if (value === '') return;
					screen.setScope(value === 'drive' ? 'drive' : 'folders');
				}}
			>
				<ToggleGroupItem
					value="folders"
					class="h-7 min-w-0 rounded-[calc(var(--radius-control)-2px)] px-2 text-label tracking-normal normal-case data-[state=on]:bg-card data-[state=on]:text-foreground"
					title="Only the folders you choose below"
				>
					Chosen folders
				</ToggleGroupItem>
				<ToggleGroupItem
					value="drive"
					class="h-7 min-w-0 rounded-[calc(var(--radius-control)-2px)] px-2 text-label tracking-normal normal-case data-[state=on]:bg-card data-[state=on]:text-foreground"
					title={driveMount === null ? 'No drive is mounted' : `Everything on ${driveMount}`}
					disabled={driveMount === null}
				>
					Whole drive
				</ToggleGroupItem>
			</ToggleGroup>
			{#if scanning}
				<Button class={CONTROL} size="sm" variant="outline" onclick={() => void cancelScan()}>
					Cancel scan
				</Button>
			{:else}
				<Button
					class={CONTROL}
					size="sm"
					disabled={!canScan || driveUnknown}
					title={driveUnknown
						? 'Reading the drives first — a whole-drive scan needs to know the mount'
						: !canScan
							? 'Choose at least one folder first'
							: ''}
					onclick={() => void scanNow()}
				>
					{scan === null ? 'Scan for duplicates' : 'Scan again'}
				</Button>
			{/if}
		</div>
	{/snippet}
</PageHeader>

<div class="flex flex-col gap-4 px-6 pb-28">
	<!-- Choosing what to compare lives in its own block, not in the scan button.
	     A scan you can press with nothing chosen is a scan that tidies somewhere
	     you did not mean. -->
	<section class="flex flex-col gap-3 rounded-surface border border-border bg-card p-4">
		<div class="flex flex-wrap items-center gap-2">
			<h2 class="text-lead font-medium text-foreground">Compare</h2>
			{#if scope === 'folders'}
				<Button
					class={CONTROL}
					size="sm"
					variant="outline"
					disabled={busy}
					onclick={() => void askFolders()}
				>
					{folders.length === 0 ? 'Choose folders…' : 'Change folders…'}
				</Button>
			{:else}
				<span class="font-mono text-label break-all text-muted-foreground">
					{driveMount ?? 'no drive mounted'}
				</span>
			{/if}
		</div>

		{#if scope === 'folders'}
			{#if folders.length === 0}
				<p class="measure text-body text-muted-foreground">
					Pick one or more folders. Nothing is scanned until you do, and a folder you have not
					chosen is never read.
				</p>
			{:else}
				<ul class="flex flex-wrap items-center gap-2">
					{#each folders as folder (folder)}
						<li
							class="flex max-w-full items-center gap-1 rounded-control border border-border bg-background px-2 py-1"
						>
							<span class="min-w-0 font-mono text-label break-all text-foreground" title={folder}>
								{truncateFront(folder, 64)}
							</span>
							<Button
								class={CONTROL}
								size="xs"
								variant="ghost"
								disabled={busy}
								title={`Remove ${folder}`}
								onclick={() => removeFolder(folder)}
							>
								Remove
							</Button>
						</li>
					{/each}
				</ul>
			{/if}
		{/if}

		<div class="flex flex-col flex-wrap gap-2 sm:flex-row sm:items-center sm:gap-4">
			<div class="flex items-center gap-2">
				<span class="text-label text-muted-foreground">Look for</span>
				<ToggleGroup
					type="single"
					value={mode}
					spacing={0}
					aria-label="What to compare"
					class="h-8 gap-0 rounded-control bg-muted p-0.5"
					disabled={busy}
					onValueChange={(value) => {
						if (value === '') return;
						screen.setMode(value === 'name' || value === 'identical' ? value : 'name-and-size');
						applyRuleChange();
					}}
				>
					<ToggleGroupItem
						value="name-and-size"
						class="h-7 min-w-0 rounded-[calc(var(--radius-control)-2px)] px-2 text-label tracking-normal normal-case data-[state=on]:bg-card data-[state=on]:text-foreground"
						title="Same or similar name AND the same size — reads no file content"
					>
						Name + size
					</ToggleGroupItem>
					<ToggleGroupItem
						value="name"
						class="h-7 min-w-0 rounded-[calc(var(--radius-control)-2px)] px-2 text-label tracking-normal normal-case data-[state=on]:bg-card data-[state=on]:text-foreground"
						title="Same or similar name only — reads no file content"
					>
						Name
					</ToggleGroupItem>
					<ToggleGroupItem
						value="identical"
						class="h-7 min-w-0 rounded-[calc(var(--radius-control)-2px)] px-2 text-label tracking-normal normal-case data-[state=on]:bg-card data-[state=on]:text-foreground"
						title="Read every byte and hash it — slow on a whole drive, proves a copy"
					>
						Bytes
					</ToggleGroupItem>
				</ToggleGroup>
			</div>

			{#if mode !== 'identical'}
				<div class="flex items-center gap-2">
					<span class="text-label text-muted-foreground">Name match</span>
					<ToggleGroup
						type="single"
						value={level}
						spacing={0}
						aria-label="How close a name must be"
						class="h-8 gap-0 rounded-control bg-muted p-0.5"
						disabled={busy}
						onValueChange={(value) => {
							if (value === '') return;
							screen.setLevel(
								value === 'exact' || value === 'medium' || value === 'loose' ? value : 'high'
							);
							applyRuleChange();
						}}
					>
						<ToggleGroupItem
							value="exact"
							class="h-7 min-w-0 rounded-[calc(var(--radius-control)-2px)] px-2 text-label tracking-normal normal-case data-[state=on]:bg-card data-[state=on]:text-foreground"
							title="Identical after release tags are removed"
						>
							Exact
						</ToggleGroupItem>
						<ToggleGroupItem
							value="high"
							class="h-7 min-w-0 rounded-[calc(var(--radius-control)-2px)] px-2 text-label tracking-normal normal-case data-[state=on]:bg-card data-[state=on]:text-foreground"
							title="90% alike — a safe default"
						>
							High
						</ToggleGroupItem>
						<ToggleGroupItem
							value="medium"
							class="h-7 min-w-0 rounded-[calc(var(--radius-control)-2px)] px-2 text-label tracking-normal normal-case data-[state=on]:bg-card data-[state=on]:text-foreground"
							title="80% alike — catches a typo"
						>
							Medium
						</ToggleGroupItem>
						<ToggleGroupItem
							value="loose"
							class="h-7 min-w-0 rounded-[calc(var(--radius-control)-2px)] px-2 text-label tracking-normal normal-case data-[state=on]:bg-card data-[state=on]:text-foreground"
							title="70% alike — noisy on purpose"
						>
							Loose
						</ToggleGroupItem>
					</ToggleGroup>
				</div>
			{/if}
		</div>

		<p class="measure text-caption text-muted-foreground">
			{#if mode === 'identical'}
				Reads every byte of every same-size file to prove a copy. Correct and slow: a whole drive
				can take hours, and Cancel stops it.
			{:else}
				Compares names only, so it reads no file content and a whole drive finishes in seconds.
				{#if mode === 'name-and-size'}
					The size must match too, which is a much stronger signal.
				{/if}
				A name match is a lead, not proof — open the folder and look before deleting anything.
			{/if}
		</p>
	</section>

	<StatStrip items={stats} />

	{#if scan !== null}
		<!-- Which walker ran, and how long it took. A three-minute scan looks
		     broken unless the screen can name the reason, and the reason is a
		     missing binary rather than a slow drive. -->
		<p class="flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-muted-foreground">
			<span data-numeric>
				{#if scan.walkCached}
					<!-- The walk happened for an earlier scan, so its time is not this
					     scan's speed. Saying it in the past tense is the honest form. -->
					Walked {plural(scan.io.dirs, 'folder')} earlier in {(
						Math.max(scan.io.elapsedMs, 0) / 1000
					).toFixed(1)} s
				{:else}
					Walked {plural(scan.io.dirs, 'folder')} in {(
						Math.max(scan.io.elapsedMs, 0) / 1000
					).toFixed(1)} s
				{/if}
				{scan.io.via === 'scanner' ? 'with the fast scanner' : 'with the built-in walker'}.
			</span>
			{#if scannedAge !== null}
				<span data-numeric>Scanned {scannedAge === 'now' ? 'just now' : scannedAge}.</span>
			{/if}
			{#if (scan.mode ?? 'identical') !== 'identical'}
				<!-- What the comparison actually looked at. A fuzzy stage that ran out
				     of budget reports the number it managed, not the number it wanted. -->
				<span data-numeric>Compared {plural(scan.comparedNames ?? 0, 'name')}.</span>
			{/if}
			{#if scan.walkCached}
				<span class="flex items-center gap-2">
					Reused the previous walk, so nothing was re-read.
					<Button
						class={CONTROL}
						size="xs"
						variant="outline"
						disabled={busy}
						title="Re-read every folder from disk instead of reusing the last walk"
						onclick={() => void scanNow({ refresh: true })}
					>
						Re-read drive
					</Button>
				</span>
			{/if}
			{#if scan.io.errorCount > 0}
				<span class="text-state-warning" data-numeric>
					{plural(scan.io.errorCount, 'path')} could not be read.
				</span>
			{/if}
			{#if scan.unreadableFiles > 0}
				<!-- The difference between "nothing repeats" and "nothing I could
				     look at repeats". A drive pulled out mid-scan lands here. -->
				<span class="text-state-warning" data-numeric>
					{plural(scan.unreadableFiles, 'file')} could not be re-read, so they were not compared.
				</span>
			{/if}
			{#if scan.io.depthLimited > 0}
				<span class="text-state-warning" data-numeric>
					{plural(scan.io.depthLimited, 'folder')} were too deep to walk.
				</span>
			{/if}
		</p>
		{#if fuzzyBudgetNote !== null}
			<p class="measure text-caption text-state-warning">
				{fuzzyBudgetNote}
			</p>
		{/if}
		{#if scan.io.via === 'glob'}
			<p class="measure text-caption text-muted-foreground">
				This scan used the built-in walker, which is correct but far slower on a mounted drive. {scan
					.io.scannerError ?? 'The portage-scan binary was not installed next to the engine.'}
			</p>
		{/if}
	{/if}

	{#if band}
		<ErrorBand what={band.what} means={band.means} todo={band.todo} code={band.code}>
			{#snippet actions()}
				{#if band.recovery === 'forget'}
					<Button
						class={CONTROL}
						size="sm"
						variant="outline"
						disabled={trashBusy || emptying}
						title="Empty again; files whose move record is gone are deleted only when a same-size copy with the same name still sits on this drive"
						onclick={() =>
							void requestEmpty(
								screen.emptyDays ?? undefined,
								screen.emptyLoose,
								true
							)}
					>
						Empty, forgetting missing records
					</Button>
				{:else if band.recovery === 'trash'}
					<Button
						class={CONTROL}
						size="sm"
						variant="outline"
						disabled={trashBusy || emptying}
						onclick={() => {
							screen.failure = null;
							void clearTrashReading();
						}}
					>
						Re-read trash
					</Button>
				{:else}
					<Button
						class={CONTROL}
						size="sm"
						variant="outline"
						disabled={busy}
						onclick={() => void scanNow()}
					>
						Scan again
					</Button>
				{/if}
			{/snippet}
		</ErrorBand>
	{/if}

	{#if trashUnreadableNote !== null}
		<section class="flex flex-col gap-2 rounded-surface border border-border bg-card p-4">
			<h2 class="text-lead font-medium text-foreground">In the trash</h2>
			<p class="measure text-body text-state-warning" role="status">
				{trashUnreadableNote}
			</p>
			<p class="measure text-caption text-muted-foreground">
				Nothing here is a count of what the trash holds, and no empty button can be offered for a
				reading that failed.
			</p>
			<div>
				<Button
					class={CONTROL}
					size="sm"
					variant="outline"
					disabled={trashBusy}
					onclick={() => void clearTrashReading()}
				>
					Re-read trash
				</Button>
			</div>
		</section>
	{:else if trashError !== null && trash === null}
		<section class="flex flex-col gap-2 rounded-surface border border-border bg-card p-4">
			<h2 class="text-lead font-medium text-foreground">In the trash</h2>
			<p class="measure text-body text-state-warning" role="status">{trashError}</p>
			<p class="measure text-caption text-muted-foreground">
				Nothing here is a count of what the trash holds, and no empty button can be offered until a
				reading succeeds.
			</p>
			<div>
				<Button
					class={CONTROL}
					size="sm"
					variant="outline"
					disabled={trashBusy}
					onclick={() => void clearTrashReading()}
				>
					Re-read trash
				</Button>
			</div>
		</section>
	{:else if trash !== null && trash.totalFiles > 0}
		<!-- ABOVE the groups on purpose: "Move to trash" frees NOTHING on the same
		     drive, so the bytes already waiting are the number a person can act on.
		     Gated on FILES: a trash of zero-byte entries still needs a way out. -->
		<section class="flex flex-col gap-3 rounded-surface border border-border bg-card p-4">
			<div class="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
				<h2 class="min-w-0 text-lead font-medium text-foreground">In the trash</h2>
				<span class="text-label text-muted-foreground" data-numeric>
					{plural(trash.totalFiles, 'file')} · {formatBytes(trash.totalBytes)}{#if trashAge !== null}
						· read {trashAge}{/if}
				</span>
				<Button
					class={CONTROL}
					size="xs"
					variant="outline"
					disabled={trashBusy || emptying}
					title="Throw this reading away and read the trash from disk again"
					onclick={() => void clearTrashReading()}
				>
					Re-read trash
				</Button>
			</div>
			{#if trashExpired}
				<p class="measure text-body text-state-warning" role="status">
					This reading has expired — the engine keeps one for 10 minutes. Emptying re-reads the
					trash first, so nothing is deleted from a stale list.
				</p>
			{/if}
			<p class="measure text-body text-muted-foreground">
				Moved copies sit in <span class="font-mono text-label text-foreground">{trash.root}</span>,
				on this same drive, so they still take the space they always did. Emptying the trash is the
				step that frees it, and it cannot be undone.
			</p>
			<div class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-2">
				<Button
					class={CONTROL}
					size="sm"
					variant="destructive"
					disabled={emptying || trashBusy}
					onclick={() => void requestEmpty()}
				>
					Empty the trash{trash.totalBytes > 0 ? ` · frees ${formatBytes(trash.totalBytes)}` : ''}
				</Button>
				<!-- Each day by its AGE, not its folder name: "yesterday" is the fact
				     that decides whether this is stale. Each row can go on its own,
				     which is what `trash.empty`'s `days` was always for. -->
				<ul
					class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 text-caption text-muted-foreground"
					data-numeric
				>
					{#each trash.days as day (day.date)}
						<li class="flex items-center gap-1.5">
							<span class="text-foreground">{dayAge(day.date, clockNow.now)}</span>
							<span>· {plural(day.files, 'file')} · {formatBytes(day.bytes)}</span>
							<Button
								class={CONTROL}
								size="xs"
								variant="outline"
								disabled={emptying || trashBusy}
								title={`Empty ${day.path}`}
								onclick={() => void requestEmpty([day.path])}
							>
								Empty
							</Button>
						</li>
					{/each}
					{#if trash.looseFiles > 0}
						<li class="flex items-center gap-1.5">
							<span
								>loose · {plural(trash.looseFiles, 'file')} · {formatBytes(trash.looseBytes)}</span
							>
							<Button
								class={CONTROL}
								size="xs"
								variant="outline"
								disabled={emptying || trashBusy}
								title="Empty the files sitting directly in the trash folder"
								onclick={() => void requestEmpty([], true)}
							>
								Empty
							</Button>
						</li>
					{/if}
				</ul>
			</div>
		</section>
	{/if}

	{#if (trash?.moves ?? []).length > 0}
		<!-- The undo. A move is reversible only while the files are still in the
		     trash, so this list lives beside the empty button, not somewhere else. -->
		<section class="flex flex-col gap-3 rounded-surface border border-border bg-card p-4">
			<div class="flex flex-wrap items-baseline gap-x-3 gap-y-1">
				<h2 class="text-lead font-medium text-foreground">Put back</h2>
				<span class="text-label text-muted-foreground" data-numeric>
					{plural((trash?.moves ?? []).length, 'file')} moved to the trash
				</span>
			</div>
			<p class="measure text-body text-muted-foreground">
				Restoring puts a file back where it came from. It never overwrites: if something now sits at
				the original path, that file is refused and stays in the trash.
			</p>
			<ul class="divide-y divide-border rounded-surface border border-border">
				{#each trash?.moves ?? [] as move (move.key)}
					{@const at = move.relative.lastIndexOf('/')}
					<li class="flex items-center gap-3 px-3 py-2">
						<div class="flex min-w-0 flex-1 flex-col">
							{#if at >= 0}
								<span class="font-mono text-caption break-all text-muted-foreground">
									{move.relative.slice(0, at)}/
								</span>
							{/if}
							<span class="font-mono text-label break-all text-foreground" title={move.relative}>
								{move.name}
							</span>
						</div>
						<span
							class="shrink-0 font-mono text-label text-muted-foreground tabular-nums"
							data-numeric
						>
							{formatBytes(move.size)}
						</span>
						<span class="shrink-0 text-caption text-muted-foreground" data-numeric>
							{ageOf(move.at * 1000, clockNow.now)}
						</span>
						<Button
							class={CONTROL}
							size="xs"
							variant="outline"
							disabled={restoring || emptying || busy}
							title={`Put ${move.name} back where it came from`}
							onclick={() => void restoreMoves([move.key])}
						>
							Restore
						</Button>
					</li>
				{/each}
			</ul>
			{#if (trash?.moves ?? []).length > 1}
				<Button
					class={CONTROL}
					size="sm"
					variant="outline"
					disabled={restoring || emptying || busy}
					onclick={() => void restoreMoves((trash?.moves ?? []).map((move) => move.key))}
				>
					Restore all {plural((trash?.moves ?? []).length, 'file')}
				</Button>
			{/if}
		</section>
	{/if}

	<!-- A RE-scan keeps the previous report on screen, so this must not live inside
	     the "no report yet" branch — that is exactly when the person needs progress
	     and a way to stop. -->
	{#if scanning}
		<div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-muted-foreground">
			<span class="font-mono text-foreground tabular-nums" data-numeric>{scanSeconds} s</span>
			<span class="min-w-0 flex-1 truncate">{app.lastLog ?? 'Starting…'}</span>
			<Button
				class={CONTROL}
				size="xs"
				variant="outline"
				title="Stops the scan; nothing on the drive is changed"
				onclick={() => void cancelScan()}
			>
				Cancel
			</Button>
		</div>
	{/if}

	{#if staleReportNote !== null}
		<p class="measure text-caption text-state-warning" role="status">
			{staleReportNote}
		</p>
	{/if}

	{#if scanning && scan === null}
		<div class="flex flex-col gap-2">
			<SkeletonRows rows={8} label={`Scanning for duplicates · ${scanSeconds} s`} />
		</div>
	{:else if scan === null}
		{#if !band}
			<EmptyState
				title="No scan yet"
				body="Choose the folders above, then scan. By default it compares names and sizes without reading any file content, so a whole drive takes seconds. Ticking nothing moves nothing."
			/>
		{/if}
	{:else if scan.groups.length === 0}
		<EmptyState title="No duplicates found" body={`Nothing repeats. ${scanSentence(scan)}`} />
	{:else}
		<section
			class="flex flex-wrap items-center gap-x-2 gap-y-2 rounded-surface border border-border bg-card p-3"
			aria-label="Find duplicate groups"
		>
			<div class="relative min-w-0 flex-1 basis-48">
				<Search
					class="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground"
					aria-hidden="true"
				/>
				<Input
					class={cn(CONTROL, 'h-8 w-full border-input ps-7')}
					placeholder="Find a group"
					aria-label="Find groups by name, reason or path"
					value={query}
					oninput={(event) => (screen.query = event.currentTarget.value)}
				/>
			</div>
			<Select type="single" value={String(tierFilter)} onValueChange={setTier}>
				<SelectTrigger class={TRIGGER} aria-label="Tier">
					<span class="truncate">{tierLabel}</span>
				</SelectTrigger>
				<SelectContent>
					{#each TIER_OPTIONS as option (option.value)}
						<SelectItem value={option.value} label={option.label}>{option.label}</SelectItem>
					{/each}
				</SelectContent>
			</Select>
			<Select type="single" value={sort} onValueChange={setSort}>
				<SelectTrigger class={TRIGGER} aria-label="Sort groups">
					<span class="truncate">{sortLabel}</span>
				</SelectTrigger>
				<SelectContent>
					{#each SORT_OPTIONS as option (option.value)}
						<SelectItem value={option.value} label={option.label}>{option.label}</SelectItem>
					{/each}
				</SelectContent>
			</Select>
			<Button
				class={CONTROL}
				size="sm"
				variant="outline"
				disabled={staleSelection || filteredGroups.length === 0}
				onclick={selectFiltered}
			>
				Select non-keepers in filtered groups
			</Button>
			<Button
				class={CONTROL}
				size="sm"
				variant="ghost"
				disabled={staleSelection || selection.size === 0}
				onclick={clearFiltered}
			>
				Clear filtered
			</Button>
		</section>
		<p class="measure text-caption text-muted-foreground">
			A name match is a lead, not proof — open the folder and look before deleting. Selecting adds
			only copies that are neither kept nor flagged.
		</p>
		{#if filteredGroups.length === 0}
			<EmptyState
				title="No groups match these filters"
				body={`This report has ${plural(groups.length, 'group')}, but none match the current search and tier. Clear the filters to see them.`}
			/>
		{:else}
			<DupesGroups
				groups={visibleGroups}
				{selection}
				disabled={staleSelection}
				ontoggle={toggleKey}
				onselectgroup={selectGroup}
				oncleargroup={clearGroup}
				onreveal={(path) => void revealPath(path)}
			/>
			<div class="flex flex-wrap items-center gap-x-3 gap-y-2 text-caption text-muted-foreground">
				<span data-numeric>
					Showing {formatNumber(visibleGroups.length)} of {plural(filteredGroups.length, 'group')} in
					view, {sort === 'size' ? 'biggest first' : sort === 'name' ? 'by name' : 'by tier'}.
				</span>
				{#if hiddenGroups > 0}
					<Button class={CONTROL} size="sm" variant="outline" onclick={showMoreGroups}>
						Show {formatNumber(Math.min(GROUPS_PAGE, hiddenGroups))} more
					</Button>
				{/if}
			</div>
		{/if}
	{/if}

	{#if caveats.length > 0 || unparsedGroups.length > 0}
		<section class="flex flex-col gap-3">
			<h2 class="text-lead font-medium text-foreground">Not compared</h2>
			<p class="measure text-body text-muted-foreground">
				Nothing here is in a group, so nothing here can move — except a file already flagged
				truncated, which may sit in a group above with a copy of itself. A duplicate could still be
				hiding among these.
			</p>

			{#if caveats.length > 0}
				<ul class="divide-y divide-border rounded-surface border border-border">
					{#each caveats.slice(0, 50) as entry (`${entry.note}:${entry.path}`)}
						<li class="flex items-center gap-3 px-3 py-2">
							<span
								class="min-w-0 font-mono text-label break-all text-foreground"
								title={entry.path}
							>
								{truncateFront(entry.path, 96)}
							</span>
							<span class="ms-auto shrink-0 text-caption text-muted-foreground">{entry.note}</span>
						</li>
					{/each}
				</ul>
				{#if caveats.length > 50}
					<p class="text-caption text-muted-foreground" data-numeric>
						Listing 50 of {plural(caveats.length, 'flagged file')}.
					</p>
				{/if}
			{/if}

			{#if unparsedGroups.length > 0}
				<ul class="divide-y divide-border rounded-surface border border-border">
					{#each unparsedGroups as group (group.reason)}
						<li class="flex flex-col gap-1 px-3 py-2">
							<div class="flex flex-wrap items-baseline gap-x-3 gap-y-1">
								<span class="font-mono text-label text-foreground tabular-nums" data-numeric>
									{formatNumber(group.count)}
								</span>
								<span class="text-body text-foreground">{group.reason}</span>
							</div>
							{#if group.examples.length > 0}
								<details class="text-caption text-muted-foreground">
									<summary class="cursor-pointer">
										{plural(group.examples.length, 'example')}
									</summary>
									<ul class="mt-1 flex flex-col gap-0.5">
										{#each group.examples as example (example)}
											<li class="font-mono break-all" title={example}>
												{truncateFront(example, 96)}
											</li>
										{/each}
									</ul>
								</details>
							{/if}
						</li>
					{/each}
				</ul>
			{/if}
		</section>
	{/if}

	{#if scan !== null && scan.groups.length > 0}
		<!-- Sticky for the same reason as Purge: a scan can report dozens of
		     groups, and the move-to-trash action must not be below all of them. -->
		<footer
			class="sticky bottom-0 z-10 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-surface border border-border bg-card px-4 py-3 shadow-sm"
		>
			<Button
				class={CONTROL}
				size="sm"
				variant="outline"
				disabled={moveDisabled}
				onclick={() => void requestMove()}
			>
				Move {plural(totals.count, 'file')} to trash · {formatBytes(totals.bytes)}
			</Button>

			<p class="measure min-w-0 text-caption text-muted-foreground">
				{#if staleSelection}
					This selection no longer belongs to a live scan. Scan again before moving anything.
				{:else}
					The sheet names every file and where it goes before anything moves. A move frees nothing
					until you empty the trash. A keeper is only a suggestion — tick it if you disagree.
				{/if}
			</p>
			{#if hiddenSelected > 0}
				<p class="measure min-w-0 text-caption text-state-warning" data-numeric>
					Your selection includes {plural(hiddenSelected, 'file')} in groups not shown here. Filtering
					changes the view, not what will move.
				</p>
			{/if}

			<p class="sr-only" role="status" aria-live="polite">
				{plural(totals.count, 'file')} selected · {formatBytes(totals.bytes)}
			</p>
		</footer>
	{/if}
</div>

{#if sheet}
	<ConfirmSheet
		bind:open={() => screen.sheetOpen, (next) => (screen.sheetOpen = next)}
		title={sheet.title}
		action={sheet.action}
		paths={sheet.paths}
		count={sheet.count}
		bytes={sheet.bytes}
		trashDir={sheet.trashDir}
		confirmWord={sheet.confirmWord}
		requireTypedConfirm={sheet.action === 'dupes.apply' ? !app.skipMoveConfirm : true}
		note={sheet.action === 'dupes.apply' && app.skipMoveConfirm
			? 'Typed confirmation is off in Settings.'
			: null}
		busy={applying || emptying}
		onconfirm={() => (sheet.action === 'trash.empty' ? void confirmEmpty() : void confirmMove())}
		oncancel={() => {
			screen.sheetOpen = false;
			screen.pendingConfirm = null;
		}}
	/>
{/if}
