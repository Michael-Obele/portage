/**
 * Fixture replay behind `EnginePort`, so every screen and every state can be
 * screenshotted with no engine, no phone and no drive. Entered only by
 * `/dev/kit?mock=run-failed`; nothing is random — a seeded generator means two
 * runs of one scenario produce the same pixels.
 */
import {
	PROTOCOL_VERSION,
	type AnswerFor,
	type ArgsFor,
	type Candidate,
	type CommandType,
	type DeviceInfo,
	type DoctorFrame,
	type DupesFrame,
	type EngineSummary,
	type FileRow,
	type Frame,
	type Overall,
	type PlanResult,
	type PortageConfig,
	type PurgePlanFrame,
	type StateFrame,
	type TrashFrame,
	type Verdict,
	type Volume,
	type WireDupeMember
} from '#lib/engine/protocol.ts';
import type { BrowseEntry } from '#lib/engine/protocol.ts';
import {
	type EngineHandlers,
	type EnginePort,
	type EngineStatus,
	type EngineSubscriptions,
	type PickFolderOptions
} from '#lib/engine/client.ts';

export type MockScenario =
	| 'fresh'
	| 'run'
	| 'run-failed'
	| 'plan'
	| 'dupes'
	| 'purge'
	| 'doctor'
	| 'heavy'
	| 'dupes-name'
	| 'trash-unreadable'
	| 'summary'
	| 'summary-failed';

export const MOCK_PARAM = 'mock';

export const MOCK_SCENARIOS: readonly MockScenario[] = [
	'fresh',
	'run',
	'run-failed',
	'plan',
	'dupes',
	'purge',
	'doctor',
	'heavy',
	'dupes-name',
	'trash-unreadable',
	'summary',
	'summary-failed'
];

/** The scenario named in a query string, or null when there is not one. */
export function readMockScenario(search: string): MockScenario | null {
	const params = new URLSearchParams(search);
	const wanted = params.get(MOCK_PARAM);
	if (wanted === null) return null;
	return (MOCK_SCENARIOS as readonly string[]).includes(wanted) ? (wanted as MockScenario) : null;
}

/** A one-line description, for the banner the mock puts on screen. */
export function describeScenario(scenario: MockScenario): string {
	switch (scenario) {
		case 'fresh':
			return 'never configured';
		case 'run':
			return 'run in progress, one stalled file';
		case 'run-failed':
			return 'run with one failure';
		case 'plan':
			return 'plan with skipped rows';
		case 'dupes':
			return 'duplicate groups, one truncated file';
		case 'purge':
			return 'purge plan with an unproven row';
		case 'doctor':
			return 'doctor with one failing check';
		case 'heavy':
			return 'heavy fixture for layout sweeps';
		case 'dupes-name':
			return 'name-only matches, a budget warning and more than one page';
		case 'trash-unreadable':
			return 'trash that could not be read';
		case 'summary':
			return 'finished run, every file verified';
		case 'summary-failed':
			return 'finished run with failed files';
	}
}

// --- the fixtures ------------------------------------------------------------

const SERIAL = 'fakeserial';
const DEVICE_ID = 'pixel-10-pro-xl';
const DRIVE = '/media/node/2TB';
/**
 * What the folder picker lists, in the awkward shapes the real phone has: a
 * hashed cache folder, a bracket-soup release name, and names long enough to
 * need truncation — enough rows that the list has to scroll.
 */
const BROWSER_FOLDERS: BrowseEntry[] = [
	{
		name: '.7934039b',
		path: '/sdcard/Download/.7934039b',
		kind: 'dir',
		size: null,
		depth: 1
	},
	{
		name: '.td70d19_130511A1D704CD859FA91C17D972BFEE49211AFA272C623CEA3A6705935F846C9499986D5B1F16C3E',
		path: '/sdcard/Download/.td70d19_130511A1D704CD859FA91C17D972BFEE49211AFA272C623CEA3A6705935F846C9499986D5B1F16C3E',
		kind: 'dir',
		size: null,
		depth: 1
	},
	{
		name: '2 5296402624017382806',
		path: '/sdcard/Download/2 5296402624017382806',
		kind: 'dir',
		size: null,
		depth: 1
	},
	{
		name: '[Hentai] Ingoku Danchi (WEB 1080p AAC2.0 H.264) (Uncensored) (Batch)',
		path: '/sdcard/Download/[Hentai] Ingoku Danchi (WEB 1080p AAC2.0 H.264) (Uncensored) (Batch)',
		kind: 'dir',
		size: null,
		depth: 1
	},
	{
		name: '[Judas] Ishuzoku Reviewers (Interspecies Reviewers) - (Season 1) [UNCENSORED 1080p][HEVC x265 10bit][Dual-Audio]',
		path: '/sdcard/Download/[Judas] Ishuzoku Reviewers (Interspecies Reviewers) - (Season 1) [UNCENSORED 1080p][HEVC x265 10bit][Dual-Audio]',
		kind: 'dir',
		size: null,
		depth: 1
	},
	{
		name: 'Apk',
		path: '/sdcard/Download/Apk',
		kind: 'dir',
		size: null,
		depth: 1
	},
	{
		name: 'Apkaua',
		path: '/sdcard/Download/Apkaua',
		kind: 'dir',
		size: null,
		depth: 1
	},
	{
		name: 'Foxit',
		path: '/sdcard/Download/Foxit',
		kind: 'dir',
		size: null,
		depth: 1
	},
	{
		name: 'Interspecies Reviewers (Digital)',
		path: '/sdcard/Download/Interspecies Reviewers (Digital)',
		kind: 'dir',
		size: null,
		depth: 1
	},
	{
		name: 'Move',
		path: '/sdcard/Download/Move',
		kind: 'dir',
		size: null,
		depth: 1
	},
	{
		name: 'Piko',
		path: '/sdcard/Download/Piko',
		kind: 'dir',
		size: null,
		depth: 1
	},
	{
		name: 'Quick Share',
		path: '/sdcard/Download/Quick Share',
		kind: 'dir',
		size: null,
		depth: 1
	},
	{
		name: 'OwenDownloads',
		path: '/sdcard/Download/OwenDownloads',
		kind: 'dir',
		size: null,
		depth: 1
	},
	{
		name: 'Fire Force S03 2B',
		path: '/sdcard/Download/Fire Force S03 2B',
		kind: 'dir',
		size: null,
		depth: 1
	},
	{
		name: 'Seal',
		path: '/sdcard/Download/Seal',
		kind: 'dir',
		size: null,
		depth: 1
	},
	{
		name: 'Iruma Kun Welcome To Demon School S04 - Dual 1080p @Index_Station',
		path: '/sdcard/Download/Iruma Kun Welcome To Demon School S04 - Dual 1080p @Index_Station',
		kind: 'dir',
		size: null,
		depth: 1
	},
	{
		name: 'Rick and Morty - Season 7 [1080p] [Dual Audio] [WEB-DL] [x265] [HEVC] [HE-AAC 2.0]',
		path: '/sdcard/Download/Rick and Morty - Season 7 [1080p] [Dual Audio] [WEB-DL] [x265] [HEVC] [HE-AAC 2.0]',
		kind: 'dir',
		size: null,
		depth: 1
	},
	{
		name: 'The Apothecary Diaries',
		path: '/sdcard/Download/The Apothecary Diaries',
		kind: 'dir',
		size: null,
		depth: 1
	}
];

const DEST_ROOT = `${DRIVE}/Videos/Anime`;
const PHONE_ROOT = '/sdcard/Download/Anime';
const CONNECT_AT = Date.now();

/** Where the fixture says the config lives, and which layer won per key. */
const MOCK_ORIGINS: Record<string, string> = {
	jobs: 'drive config',
	dest_root: 'drive config'
};
const MOCK_SOURCES = {
	userPath: '/home/node/.config/portage/config.toml',
	drivePath: `${DRIVE}/.portage/config.toml`
};

/** Every verdict at zero, so a `scan` answer has the engine's shape. */
function emptyCounts(): Record<Verdict, number> {
	return {
		new: 0,
		'already-on-drive': 0,
		'too-recent': 0,
		excluded: 0,
		'in-flight': 0,
		'duplicate-candidate': 0,
		empty: 0
	};
}

export function mockConfig(): PortageConfig {
	return {
		dest_root: DEST_ROOT,
		roots: [PHONE_ROOT],
		quiet_seconds: 120,
		jobs: 3,
		verify: 'standard',
		delete_source: 'after-verify',
		space_headroom: 0.02,
		transport: 'auto',
		resume_threshold: 0.76,
		forward_port: 8022,
		adb_path: '',
		theme: 'auto',
		devices: {
			[DEVICE_ID]: { label: 'Pixel 10 Pro XL', roots: [PHONE_ROOT], exclude: [] }
		}
	};
}

export function mockDevices(): DeviceInfo[] {
	return [
		{
			id: DEVICE_ID,
			serial: SERIAL,
			state: 'device',
			model: 'Pixel 10 Pro XL',
			android: '17',
			unauthorized: false
		}
	];
}

export function mockVolumes(): Volume[] {
	return [
		{
			device: '/dev/sda1',
			label: '2TB',
			mountPoint: DRIVE,
			fsType: 'ntfs3',
			driver: 'ntfs3 (kernel)',
			totalBytes: 2_000_398_934_016,
			freeBytes: 611_486_875_648,
			removable: true,
			transport: 'usb',
			readOnly: false,
			isPortageDrive: true
		},
		{
			device: '/dev/sdb1',
			label: 'OLD BACKUP',
			mountPoint: '/media/node/OLD BACKUP',
			fsType: 'ntfs',
			driver: 'ntfs-3g (FUSE)',
			totalBytes: 500_107_862_016,
			freeBytes: 12_884_901_888,
			removable: true,
			transport: 'usb',
			readOnly: true,
			isPortageDrive: false
		}
	];
}

function candidate(
	name: string,
	size: number,
	verdict: Candidate['verdict'],
	reason: string,
	relative = name
): Candidate {
	return {
		deviceId: DEVICE_ID,
		deviceLabel: 'Pixel 10 Pro XL',
		serial: SERIAL,
		srcPath: `${PHONE_ROOT}/${relative}`,
		root: PHONE_ROOT,
		relative,
		size,
		mtime: Math.floor(CONNECT_AT / 1000) - 86_400,
		verdict,
		reason
	};
}

interface Episode {
	name: string;
	size: number;
}

/** Twelve real-looking episodes; sizes are the repo's own example figures. */
const EPISODES: Episode[] = [
	{ name: '[SubsPlease] Frieren - 01 (1080p) [F1A2B3C4].mkv', size: 412_000_000 },
	{ name: '[SubsPlease] Frieren - 02 (1080p) [A1B2C3D4].mkv', size: 398_000_000 },
	{ name: '[SubsPlease] Frieren - 03 (1080p) [B2C3D4E5].mkv', size: 421_000_000 },
	{ name: '[SubsPlease] Frieren - 04 (1080p) [C3D4E5F6].mkv', size: 405_000_000 },
	{ name: '[SubsPlease] Frieren - 05 (1080p) [D4E5F6A7].mkv', size: 433_000_000 },
	{ name: '[SubsPlease] Frieren - 06 (1080p) [E5F6A7B8].mkv', size: 410_000_000 },
	{ name: '[SubsPlease] Frieren - 07 (1080p) [F6A7B8C9].mkv', size: 418_000_000 },
	{ name: '[SubsPlease] Frieren - 08 (1080p) [A7B8C9D0].mkv', size: 402_000_000 },
	{ name: '[SubsPlease] Frieren - 09 (1080p) [B8C9D0E1].mkv', size: 427_000_000 },
	{ name: '[SubsPlease] Frieren - 10 (1080p) [C9D0E1F2].mkv', size: 414_000_000 },
	{ name: '[SubsPlease] Frieren - 11 (1080p) [D0E1F2A3].mkv', size: 409_000_000 },
	{ name: '[SubsPlease] Frieren - 12 (1080p) [E1F2A3B4].mkv', size: 436_000_000 }
];

function rowFor(episode: Episode, index: number): FileRow {
	const key = `${DEVICE_ID} ${PHONE_ROOT}/${episode.name} ${episode.size}`;
	return {
		key,
		srcPath: `${PHONE_ROOT}/${episode.name}`,
		destPath: `${DEST_ROOT}/Frieren/S01/${episode.name}`,
		size: episode.size,
		bytes: 0,
		state: 'queued',
		reason: '',
		startedAt: null,
		lastProgressAt: CONNECT_AT,
		onDrive: index % 5 === 4
	};
}

/** Ticks are 500 ms, so ~20 s of transfer, which is enough to watch. */
const TICK_MS = 500;
const TICKS_TO_COPY = 8;

export interface RunFixtureOptions {
	/** Index of the file that goes to 100 % and then stops for good. */
	stallIndex?: number;
	/** Index of the file that fails, and the engine's reason for it. */
	failIndex?: number;
	failReason?: string;
	/** A paused run keeps sending frames, frozen where it stopped. */
	paused?: boolean;
}

/** One deterministic snapshot of the run at `tick`. */
export function runStateFrame(tick: number, opts: RunFixtureOptions = {}): StateFrame {
	const rows = EPISODES.map((episode, index) => {
		const row = rowFor(episode, index);
		const start = index * 2;
		const end = start + TICKS_TO_COPY;
		if (tick < start) return row;

		row.startedAt = CONNECT_AT + start * TICK_MS;
		if (index === opts.stallIndex) {
			// Frozen 13 s ago, so the row reads "stalled 13 s" on every tick.
			row.state = 'copying';
			row.bytes = Math.round(episode.size * 0.62);
			row.lastProgressAt = CONNECT_AT - 13_000;
			return row;
		}
		if (index === opts.failIndex && tick >= end) {
			row.state = 'failed';
			row.reason = opts.failReason ?? 'device offline mid-file';
			row.bytes = Math.round(episode.size * 0.41);
			row.lastProgressAt = CONNECT_AT + end * TICK_MS;
			return row;
		}
		if (tick >= end + 1) {
			row.state = 'done';
			row.bytes = episode.size;
			row.lastProgressAt = CONNECT_AT + (end + 1) * TICK_MS;
			return row;
		}
		row.state = 'copying';
		row.bytes = Math.round(episode.size * Math.min(1, (tick - start) / TICKS_TO_COPY));
		row.lastProgressAt = CONNECT_AT + tick * TICK_MS;
		return row;
	});

	const done = rows.filter((r) => r.state === 'done');
	const failed = rows.filter((r) => r.state === 'failed');
	const bytesDone = rows.reduce((sum, r) => sum + r.bytes, 0);
	const bytesTotal = EPISODES.reduce((sum, e) => sum + e.size, 0);
	const elapsedMs = tick * TICK_MS;
	const avgBps = elapsedMs > 0 ? (bytesDone / elapsedMs) * 1000 : 0;

	const overall: Overall = {
		bytesDone,
		bytesTotal,
		filesDone: done.length,
		filesTotal: EPISODES.length,
		failed: failed.length,
		skipped: 0,
		rateBps: tick === 0 ? 0 : 36_900_000,
		avgBps,
		smoothedBps: avgBps,
		// Null until the engine will vouch for it — and here it never quite does.
		etaSeconds: tick > 6 && avgBps > 0 ? Math.round((bytesTotal - bytesDone) / avgBps) : null,
		samples: tick,
		elapsedMs,
		jobs: 3,
		paused: opts.paused ?? false
	};

	return {
		v: PROTOCOL_VERSION,
		type: 'state',
		screen: 'dashboard',
		rows,
		overall,
		devices: [
			{
				id: DEVICE_ID,
				model: 'Pixel 10 Pro XL',
				android: '17',
				ready: true,
				linkMbps: 480,
				freeBytes: 41_246_720_000
			}
		],
		notice: null
	};
}

/**
 * The terminal frame for the receipt screens: the engine's own summary with no
 * live rows, so the receipt is the whole screen.
 */
export function mockRunSummary(outcome: 'clean' | 'failed' = 'clean'): EngineSummary {
	const verified = outcome === 'failed' ? 20 : 23;
	return {
		runId: 7,
		transferred: verified,
		verified,
		deleted: outcome === 'failed' ? 0 : 23,
		kept: outcome === 'failed' ? 20 : 0,
		failed: outcome === 'failed' ? 3 : 0,
		skipped: 1,
		bytesMoved: outcome === 'failed' ? 7_340_000_000 : 8_120_000_000,
		durationMs: 222_000,
		rateBps: 36_400_000,
		failures:
			outcome === 'failed'
				? [
						{
							srcPath: `${PHONE_ROOT}/${EPISODES[0].name}`,
							reason: 'device offline mid-file'
						},
						{
							srcPath: `${PHONE_ROOT}/${EPISODES[1].name}`,
							reason: 'the drive refused the write: no space left'
						},
						{ srcPath: `${PHONE_ROOT}/${EPISODES[2].name}`, reason: '' }
					]
				: []
	};
}

const SKIPPED: Array<{
	name: string;
	size: number;
	verdict: Candidate['verdict'];
	reason: string;
}> = [
	{
		name: '[SubsPlease] Frieren - 01 (1080p) [F1A2B3C4].mkv',
		size: 412_000_000,
		verdict: 'already-on-drive',
		reason: 'identical hash already in the journal'
	},
	{
		name: '[SubsPlease] Frieren - 02 (1080p) [A1B2C3D4].mkv',
		size: 398_000_000,
		verdict: 'already-on-drive',
		reason: 'same size and hash on the drive'
	},
	{
		name: '[SubsPlease] Frieren - 13 (1080p) [F2A3B4C5].mkv.part',
		size: 128_000_000,
		verdict: 'in-flight',
		reason: 'still downloading (.part)'
	},
	{
		// Matches what `dispatch.ts` now does with a marker, so the fixture cannot
		// teach a screen a reason the engine never produces.
		name: '.nomedia',
		size: 0,
		verdict: 'excluded',
		reason: 'a folder marker, not media'
	},
	{
		name: '[SubsPlease] Frieren - 03 (1080p) [B2C3D4E5].mkv',
		size: 421_000_000,
		verdict: 'too-recent',
		reason: 'modified 12 s ago; quiet window is 120 s'
	}
];

export function mockPlan(): PlanResult {
	const toTransfer = EPISODES.slice(2, 12).map((episode) => ({
		candidate: candidate(
			episode.name,
			episode.size,
			'new',
			'nothing on the drive matches',
			`Frieren/S01/${episode.name}`
		),
		destPath: `${DEST_ROOT}/Frieren/S01/${episode.name}`,
		destNorm: `frieren/s01/${episode.name.toLowerCase()}`,
		matchesArchive: null,
		alreadyTransferred: false,
		bytes: episode.size
	}));

	const skipped = SKIPPED.map((entry) => ({
		candidate: candidate(entry.name, entry.size, entry.verdict, entry.reason, entry.name),
		destPath: `${DEST_ROOT}/Frieren/S01/${entry.name}`,
		destNorm: `frieren/s01/${entry.name.toLowerCase()}`,
		matchesArchive:
			entry.verdict === 'already-on-drive'
				? {
						path: `${DEST_ROOT}/Frieren/S01/${entry.name}`,
						size: entry.size,
						hash: '9f2c1a77b0e4d3c8a1f6be2094d7c3155ae8b642f0c93d1a',
						relation: 'identical' as const,
						note: 'identical copy already on the drive'
					}
				: null,
		alreadyTransferred: entry.verdict === 'already-on-drive',
		skipReason: entry.reason,
		bytes: 0
	}));

	const bytesTotal = toTransfer.reduce((sum, f) => sum + f.bytes, 0);
	const bytesSkipped = skipped.reduce((sum, f) => sum + f.candidate.size, 0);
	// This fixture has no hand-removed rows; the real engine computes the split.
	const bytesExcluded = 0;

	return {
		destRoot: DEST_ROOT,
		files: [...toTransfer, ...skipped],
		toTransfer,
		skipped,
		bytesTotal,
		bytesSkipped,
		bytesExcluded,
		fileCount: toTransfer.length + skipped.length,
		etaSeconds: 138,
		space: {
			ok: true,
			freeBytes: 611_486_875_648,
			totalBytes: 2_000_398_934_016,
			usedFraction: 0.31
		},
		warnings: []
	};
}

export function mockDupes(): DupesFrame {
	const base = `${DEST_ROOT}/Frieren/S01`;
	const group = (
		id: number,
		tier: 1 | 2,
		label: string,
		reason: string,
		members: Array<{
			name: string;
			relative: string;
			size: number;
			keep: boolean;
			suspicious?: string;
		}>
	): DupesFrame['groups'][number] => ({
		id,
		tier,
		reason,
		label,
		reclaimableBytes: members.filter((m) => !m.keep).reduce((sum, m) => sum + m.size, 0),
		members: members.map((m, index) => ({
			key: `d${id}-${index}`,
			path: `${base}/${m.name}`,
			relative: m.relative,
			size: m.size,
			hash: m.suspicious ? null : '9f2c1a77b0e4d3c8a1f6be2094d7c3155ae8b642f0c93d1a',
			keep: m.keep,
			score: m.keep ? '1080p' : null,
			scoreReason: m.keep ? 'highest resolution in the group' : null,
			suspicious: m.suspicious ?? null
		}))
	});

	return {
		v: PROTOCOL_VERSION,
		type: 'dupes',
		scanId: 'scan-2026-11-08-01',
		groups: [
			group(1, 1, 'Frieren - 01', 'byte-identical', [
				{
					name: '[SubsPlease] Frieren - 01 (1080p) [F1A2B3C4].mkv',
					relative: 'Frieren/S01/[SubsPlease] Frieren - 01 (1080p) [F1A2B3C4].mkv',
					size: 412_000_000,
					keep: true
				},
				{
					name: '[SubsPlease] Frieren - 01 (1080p) [F1A2B3C4] (1).mkv',
					relative: 'Frieren/S01/[SubsPlease] Frieren - 01 (1080p) [F1A2B3C4] (1).mkv',
					size: 412_000_000,
					keep: false
				}
			]),
			group(2, 1, 'Frieren - 04', 'byte-identical', [
				{
					name: '[SubsPlease] Frieren - 04 (1080p) [C3D4E5F6].mkv',
					relative: 'Frieren/S01/[SubsPlease] Frieren - 04 (1080p) [C3D4E5F6].mkv',
					size: 405_000_000,
					keep: true
				},
				{
					name: '[SubsPlease] Frieren - 04 (1080p) [C3D4E5F6].mkv.part',
					relative: 'Frieren/S01/[SubsPlease] Frieren - 04 (1080p) [C3D4E5F6].mkv.part',
					size: 118_000_000,
					keep: false,
					suspicious: 'truncated'
				}
			]),
			group(3, 2, 'Frieren - 07', 'same episode, different release', [
				{
					name: '[SubsPlease] Frieren - 07 (1080p) [F6A7B8C9].mkv',
					relative: 'Frieren/S01/[SubsPlease] Frieren - 07 (1080p) [F6A7B8C9].mkv',
					size: 418_000_000,
					keep: true
				},
				{
					name: '[Erai-raws] Frieren - 07 [720p][Multiple Subtitle].mkv',
					relative: 'Frieren/S01/[Erai-raws] Frieren - 07 [720p][Multiple Subtitle].mkv',
					size: 241_000_000,
					keep: false
				}
			])
		],
		tier1Count: 2,
		tier2Count: 1,
		tier3Count: 0,
		mode: 'identical',
		level: 'high',
		comparedNames: 0,
		fuzzyBudgetExhausted: false,
		phase: 'done',
		message: null,
		durationMs: 4_265,
		walkCached: false,
		reclaimableBytes: 1_176_000_000,
		scannedFiles: 3_412,
		scannedBytes: 1_402_000_000_000,
		truncated: [`${base}/[SubsPlease] Frieren - 04 (1080p) [C3D4E5F6].mkv.part`],
		// Only MEDIA files that could not be read as an episode; each line is
		// "path — reason", with repeats so the screen's grouping is exercised.
		unparsed: [
			`${base}/Bonus/NCED 01 [1080p].mkv — no episode number in the filename`,
			`${base}/Bonus/NCOP 02 [1080p].mkv — no episode number in the filename`,
			`${base}/Bonus/PV [1080p].mkv — no episode number in the filename`,
			`${base}/S01 SP [1080p].mkv — no episode number in the filename`,
			`${base}/Frieren 01-12 [1080p].mkv — "01-12" is a range of episodes, not one episode`,
			`${base}/[Group] EP.1 1080p.mkv — the filename has no show name left once tags are removed`
		],
		// The fixture claims the fast walker, because a fixture that claims the
		// slow one would bury the real signal the screen exists to show.
		unreadableFiles: 0,
		io: {
			via: 'scanner',
			elapsedMs: 4_265,
			dirs: 4_602,
			errors: [],
			errorCount: 0,
			deepest: {
				relative:
					'My Old HP/Docs/1stroundNET/images/images/images/images/images/images/images/images/images/banner.jpg',
				depth: 12
			},
			depthLimited: 0,
			scannerError: null
		}
	};
}

/**
 * What the drive's trash is holding: a real-shaped fixture with two day folders
 * and one loose file, so the screen that frees space is exercised.
 */
export function mockTrash(unreadable?: string): TrashFrame {
	const root = `${DEST_ROOT}/.portage/trash`;
	return {
		...(unreadable === undefined ? {} : { unreadable }),
		v: PROTOCOL_VERSION,
		type: 'trash',
		trashId: 'trash-2026-11-08-01',
		root,
		exists: true,
		days: [
			{ date: '2026-11-07', path: `${root}/2026-11-07`, files: 4, bytes: 1_612_000_000 },
			{ date: '2026-11-08', path: `${root}/2026-11-08`, files: 9, bytes: 1_588_000_000 }
		],
		looseFiles: 1,
		looseBytes: 41_000_000,
		totalFiles: 14,
		totalBytes: 3_241_000_000,
		// Two mvoes this engine remembers, so the Undo list is exercised by the
		// fixture instead of only by a real drive.
		moves: [
			{
				key: 'r1',
				relative: 'Frieren/S01/[SubsPlease] Frieren - 01 (1080p) [F1A2B3C4] (1).mkv',
				name: '[SubsPlease] Frieren - 01 (1080p) [F1A2B3C4] (1).mkv',
				size: 412_000_000,
				day: '2026-11-08',
				at: 1_791_420_000
			},
			{
				key: 'r2',
				relative: 'Frieren/S01/[Erai-raws] Frieren - 07 [720p][Multiple Subtitle].mkv',
				name: '[Erai-raws] Frieren - 07 [720p][Multiple Subtitle].mkv',
				size: 241_000_000,
				day: '2026-11-08',
				at: 1_791_420_500
			}
		]
	};
}

export function mockPurgePlan(): PurgePlanFrame {
	const base = `${PHONE_ROOT}/Frieren/S01`;
	return {
		v: PROTOCOL_VERSION,
		type: 'purgePlan',
		planId: 'purge-2026-11-08-01',
		eligible: [
			{
				key: 'p0',
				deviceId: DEVICE_ID,
				serial: SERIAL,
				srcPath: `${base}/[SubsPlease] Frieren - 01 (1080p) [F1A2B3C4].mkv`,
				destPath: `${DEST_ROOT}/Frieren/S01/[SubsPlease] Frieren - 01 (1080p) [F1A2B3C4].mkv`,
				size: 412_000_000,
				proof: 'journal-hash',
				hash: '9f2c1a77b0e4d3c8a1f6be2094d7c3155ae8b642f0c93d1a'
			},
			{
				key: 'p1',
				deviceId: DEVICE_ID,
				serial: SERIAL,
				srcPath: `${base}/[SubsPlease] Frieren - 02 (1080p) [A1B2C3D4].mkv`,
				destPath: `${DEST_ROOT}/Frieren/S01/[SubsPlease] Frieren - 02 (1080p) [A1B2C3D4].mkv`,
				size: 398_000_000,
				proof: 'recomputed-hash',
				hash: '3c8d1f0a92b47e65d4c1a8f30b7e29516dfa4c83b0e19a72'
			},
			{
				key: 'p2',
				deviceId: DEVICE_ID,
				serial: SERIAL,
				srcPath: `${base}/[SubsPlease] Frieren - 03 (1080p) [B2C3D4E5].mkv`,
				destPath: `${DEST_ROOT}/Frieren/S01/[SubsPlease] Frieren - 03 (1080p) [B2C3D4E5].mkv`,
				size: 421_000_000,
				proof: 'journal-hash',
				hash: '7a1e93b2c0d54f86e1a79c3b5d028f46b9e1c7a35d0f8426'
			}
		],
		refused: [
			{
				srcPath: `${base}/[SubsPlease] Frieren - 05 (1080p) [D4E5F6A7].mkv`,
				reason: 'the drive copy has no recorded hash, and it has not been re-read'
			},
			{
				srcPath: `${base}/[SubsPlease] Frieren - 06 (1080p) [E5F6A7B8].mkv`,
				reason: 'the drive copy is missing'
			}
		],
		bytesReclaimed: 1_231_000_000
	};
}

/** Enough rows to force real scrolling; the layout sweep needs pressure. */
export function mockHeavyDupes(): DupesFrame {
	const base = mockDupes();
	const template = base.groups[0]!;
	const groups = Array.from({ length: 300 }, (_, i) => {
		const id = i + 1;
		const members = Array.from({ length: 4 }, (_, j) => {
			const m = template.members[j % template.members.length]!;
			return {
				...m,
				key: `d${id}-${j}`,
				path: `${DEST_ROOT}/Heavy/${id}/${j}.mkv`,
				relative: `Heavy/${id}/${j}.mkv`
			};
		});
		return {
			...template,
			id,
			label: `Heavy group ${id}`,
			members,
			reclaimableBytes: members.filter((m) => !m.keep).reduce((sum, m) => sum + m.size, 0)
		};
	});
	const bytes = groups.reduce((sum, g) => sum + g.members.reduce((n, m) => n + m.size, 0), 0);
	return {
		...base,
		groups,
		tier1Count: groups.length,
		tier2Count: 0,
		tier3Count: 0,
		reclaimableBytes: groups.reduce((sum, g) => sum + g.reclaimableBytes, 0),
		scannedFiles: groups.length * 4,
		scannedBytes: bytes
	};
}

/** The paging fixture's group count; the journey asserts the same number. */
export const MOCK_GROUP_COUNT = 64;

/** Tier 3 only, more than one page: filtering and paging must work on leads. */
export function mockNameDupes(): DupesFrame {
	const base = mockDupes();
	const count = MOCK_GROUP_COUNT;
	const bytes = 240_000_000;
	const groups = Array.from({ length: count }, (_, index) => {
		const id = index + 1;
		const label = `Similar name ${String(id).padStart(2, '0')}`;
		const folder = `Names/${id}`;
		return {
			id,
			tier: 3 as const,
			label,
			reason: 'similar name, no bytes compared — open the files before deleting',
			reclaimableBytes: bytes,
			members: [
				{
					key: `n${id}-0`,
					path: `${DEST_ROOT}/${folder}/keeper.mkv`,
					relative: `${folder}/keeper.mkv`,
					size: bytes,
					hash: null,
					keep: true,
					score: null,
					scoreReason: null,
					suspicious: null
				},
				{
					key: `n${id}-1`,
					path: `${DEST_ROOT}/${folder}/other.mkv`,
					relative: `${folder}/other.mkv`,
					size: bytes,
					hash: null,
					keep: false,
					score: null,
					scoreReason: null,
					suspicious: null
				}
			]
		};
	});
	return {
		...base,
		groups,
		tier1Count: 0,
		tier2Count: 0,
		tier3Count: count,
		mode: 'name',
		level: 'high',
		comparedNames: count * 2,
		fuzzyBudgetExhausted: true,
		reclaimableBytes: count * bytes,
		scannedFiles: count * 2,
		scannedBytes: count * 2 * bytes,
		truncated: [],
		unparsed: []
	};
}

/** The dupes fixture behind the scenario; every command sees the same report. */
function dupesFor(scenario: MockScenario): DupesFrame {
	if (scenario === 'heavy') return mockHeavyDupes();
	if (scenario === 'dupes-name') return mockNameDupes();
	return mockDupes();
}

export function mockHeavyPurgePlan(): PurgePlanFrame {
	const base = mockPurgePlan();
	const template = base.eligible[0]!;
	const eligible = Array.from({ length: 200 }, (_, i) => ({
		...template,
		key: `hp${i}`,
		srcPath: `${PHONE_ROOT}/Heavy/${i}.mkv`,
		destPath: `${DEST_ROOT}/Heavy/${i}.mkv`
	}));
	return {
		...base,
		eligible,
		refused: Array.from({ length: 20 }, (_, i) => ({
			srcPath: `${PHONE_ROOT}/Heavy/refused-${i}.mkv`,
			reason: 'the drive copy is missing'
		})),
		bytesReclaimed: eligible.reduce((sum, f) => sum + f.size, 0)
	};
}

export function mockHeavyPlan(): PlanResult {
	const base = mockPlan();
	const template = base.toTransfer[0]!;
	const toTransfer = Array.from({ length: 300 }, (_, i) => ({
		...template,
		// The table keys rows by candidate path; a shared candidate collapses 300 rows into one.
		candidate: {
			...template.candidate,
			srcPath: `${PHONE_ROOT}/Heavy/${i}.mkv`,
			relative: `Heavy/${i}.mkv`
		},
		destPath: `${DEST_ROOT}/Heavy/${i}.mkv`,
		destNorm: `heavy/${i}.mkv`
	}));
	return {
		...base,
		toTransfer,
		files: [...toTransfer, ...base.skipped],
		bytesTotal: toTransfer.reduce((sum, f) => sum + f.bytes, 0),
		fileCount: toTransfer.length + base.skipped.length
	};
}

export function mockDoctor(): DoctorFrame {
	return {
		v: PROTOCOL_VERSION,
		type: 'doctor',
		ok: false,
		checks: [
			{ status: 'ok', label: 'adb', value: 'Android Debug Bridge version 1.0.41', fix: null },
			{
				status: 'ok',
				label: 'phone',
				value: 'Pixel 10 Pro XL · Android 17 · authorized',
				fix: null
			},
			{
				status: 'warn',
				label: 'link speed',
				value: '480 Mb/s — USB 2',
				fix: 'A USB 3 port and cable move about 10x the bytes. Not required.'
			},
			{ status: 'ok', label: 'drive filesystem', value: 'ntfs3 (kernel) on /dev/sda1', fix: null },
			{ status: 'ok', label: 'drive writable', value: 'yes', fix: null },
			{
				status: 'ok',
				label: 'free space',
				value: '569 GB free · 3.1 GB planned',
				fix: null
			},
			{ status: 'ok', label: 'journal', value: 'portage.db readable · 1 402 rows', fix: null },
			{ status: 'ok', label: 'phone free space', value: '38.4 GB free', fix: null },
			{
				status: 'fail',
				label: 'resume directory',
				value: 'missing: /media/node/2TB/.portage/partial',
				fix: "mkdir -p '/media/node/2TB/.portage/partial'"
			}
		]
	};
}

function frame<T extends Frame['type']>(type: T, payload: object): Frame {
	return { v: PROTOCOL_VERSION, type, ...payload } as Frame;
}

// --- the port ----------------------------------------------------------------

interface MockTimers {
	stop(): void;
}

class MockEngine implements EnginePort {
	readonly kind = 'mock' as const;

	private handlers: EngineHandlers | null = null;
	private timers: MockTimers | null = null;
	private tick = 0;
	/** A paused run stops between files; the fixture freezes its tick too. */
	private paused = false;
	/** What `config.set` has written, persisted the way the engine's file is. */
	private configOverride: Partial<PortageConfig> = {};
	/**
	 * What the fixture's trash has already lost: per day, because the real engine
	 * deletes per day, and a single flag would let one day's empty wipe the lot.
	 */
	private emptiedDays = new Set<string>();
	private looseEmptied = false;
	/** Move keys this fixture has put back, so they leave the Undo list. */
	private restoredMoves = new Set<string>();
	/** Move keys whose files were emptied, so they cannot be undone either. */
	private clearedMoves = new Set<string>();

	constructor(private readonly scenario: MockScenario) {}

	/** The fixture config plus anything `config.set` has changed since connect. */
	private currentConfig(): PortageConfig {
		return { ...mockConfig(), ...this.configOverride };
	}

	async connect(handlers: EngineHandlers): Promise<EngineSubscriptions> {
		this.handlers = handlers;
		// Deterministic order, delivered on the next tick so a caller can finish
		// mounting before the first frame lands.
		queueMicrotask(() => this.prelude());

		return {
			close: async () => {
				this.timers?.stop();
				this.timers = null;
				this.handlers = null;
			}
		};
	}

	async send<T extends CommandType>(
		type: T,
		args?: ArgsFor<T>,
		_timeoutMs?: number
	): Promise<AnswerFor<T>> {
		await Promise.resolve();
		return this.answerFor(type, args as Record<string, unknown> | undefined) as AnswerFor<T>;
	}

	async status(): Promise<EngineStatus> {
		// The real engine keeps the last frame of each type. This fixture used to
		// return an EMPTY `ready`, which overwrote a complete one in the app and
		// made every screen read `adbFound: undefined` as "nothing found".
		return { running: true, last: { ready: frame('ready', this.readyPayload()) } };
	}

	async restart(): Promise<void> {
		this.tick = 0;
		this.prelude();
	}

	async pickFolder(_options?: PickFolderOptions): Promise<string | null> {
		return `${DEST_ROOT}/Frieren`;
	}

	async revealPath(_path: string): Promise<void> {
		// Nothing to reveal in a fixture run.
	}

	private emit(value: Frame): void {
		this.handlers?.onFrame(value);
	}

	/**
	 * The answer for a command, and the payload frame the engine sends first:
	 * `dispatch.ts` writes the frame, THEN answers with a tally. The fixture once
	 * answered with the frame's payload, which made the app look correct here and
	 * crash against the real engine, so the two stay separate.
	 */
	private answerFor(type: CommandType, args?: Record<string, unknown>): unknown {
		switch (type) {
			case 'volumes.list': {
				const volumes = mockVolumes();
				this.emit(frame('volumes', { volumes }));
				return { count: volumes.length };
			}
			case 'devices.list': {
				const devices = mockDevices();
				this.emit(frame('devices', { devices }));
				return { count: devices.length, adbFound: true };
			}
			case 'config.get': {
				const config = this.currentConfig();
				this.emit(frame('config', { config, origins: MOCK_ORIGINS, sources: MOCK_SOURCES }));
				const key = typeof args?.key === 'string' ? args.key : undefined;
				if (key === undefined) return { keys: Object.keys(config).length };
				return {
					key,
					value: (config as unknown as Record<string, unknown>)[key],
					origin: MOCK_ORIGINS[key] ?? 'default'
				};
			}
			case 'config.set': {
				const key = String(args?.key ?? '');
				const value = args?.value;
				this.configOverride = { ...this.configOverride, [key]: value };
				const config = this.currentConfig();
				this.emit(
					frame('notice', {
						level: 'info',
						message: `${key} = ${JSON.stringify(value)} written to ${MOCK_SOURCES.userPath}`
					})
				);
				this.emit(frame('config', { config, origins: MOCK_ORIGINS, sources: MOCK_SOURCES }));
				return { key, value, path: MOCK_SOURCES.userPath };
			}
			case 'scan': {
				const counts = emptyCounts();
				this.emit(frame('scan', { candidates: [], counts }));
				return { devices: 1, total: 0, counts };
			}
			case 'plan': {
				const plan = this.scenario === 'heavy' ? mockHeavyPlan() : mockPlan();
				this.emit(frame('plan', { plan }));
				return {
					fileCount: plan.fileCount,
					bytesTotal: plan.bytesTotal,
					bytesSkipped: plan.bytesSkipped,
					skipped: plan.skipped.length,
					spaceOk: plan.space.ok,
					warnings: plan.warnings.length,
					jobsAtPullTime: typeof args?.jobs === 'number' ? args.jobs : null
				};
			}
			case 'dupes.scan': {
				const dupes = dupesFor(this.scenario);
				this.emit(dupes);
				// The engine answers at once and reports in a frame; the fixture
				// says the same so the screen's wait is exercised here too.
				return {
					scanId: dupes.scanId,
					started: true,
					groups: 0,
					keys: 0,
					reclaimableBytes: 0,
					trashDir: `${DEST_ROOT}/.portage/trash/2026-11-08`
				};
			}
			case 'dupes.cancel': {
				return {
					cancelled: true,
					effect: 'stopping the scan; the fixture has no child to kill'
				};
			}
			case 'purge.plan': {
				const purge = this.scenario === 'heavy' ? mockHeavyPurgePlan() : mockPurgePlan();
				this.emit(purge);
				return {
					planId: purge.planId,
					eligible: purge.eligible.length,
					refused: purge.refused.length,
					bytesReclaimed: purge.bytesReclaimed
				};
			}
			case 'doctor': {
				const doctor = mockDoctor();
				this.emit(doctor);
				return {
					checks: doctor.checks.length,
					failed: doctor.checks.filter((check) => check.status === 'fail').length,
					exitCode: 1
				};
			}
			case 'status.get': {
				const status = {
					archive: { files: 1_402, bytes: 1_402_000_000_000 },
					counts: {},
					pending: [],
					runs: [],
					recent: []
				};
				this.emit(frame('status', status));
				return { destRoot: DEST_ROOT, runs: 0, pending: 0, recent: 0 };
			}
			case 'db.export':
				return { path: String(args?.path ?? '') };
			case 'browse': {
				const path = String(args?.path ?? PHONE_ROOT);
				// Real folder names are long: a season folder under a release group, with
				// an episode range in it. The empty list this used to send meant the folder
				// picker's truncation and scroll behaviour were never exercised at all.
				const entries = BROWSER_FOLDERS;
				this.emit(
					frame('browse', {
						path,
						depth: 1,
						entries,
						total: entries.length,
						truncated: false
					})
				);
				return {
					device: DEVICE_ID,
					path,
					entries: entries.length,
					total: entries.length,
					truncated: false
				};
			}
			case 'pull.start':
				this.startRun();
				return {
					runId: 'run-2026-11-08-01',
					mode: args?.mode === 'delete-after-verify' ? 'delete-after-verify' : 'keep',
					note: 'pause and stop take effect between files, never mid-file'
				};
			case 'pull.pause':
				this.paused = true;
				return { paused: true, effect: 'pausing between files' };
			case 'pull.resume':
				this.paused = false;
				return { paused: false, effect: 'resumed' };
			case 'pull.stop': {
				// The engine stops between files and ends the run with a summary
				// frame. A fixture that kept ticking would be a run that refuses to
				// stop — and Stop is the one control that must never look ignored.
				this.timers?.stop();
				this.timers = null;
				const state = runStateFrame(this.tick, this.runOptions());
				const done = state.rows.filter((row) => row.state === 'done');
				const failed = state.rows.filter((row) => row.state === 'failed');
				this.emit(state);
				this.emit(
					frame('run', {
						summary: {
							runId: 1,
							transferred: done.length,
							verified: done.length,
							deleted: 0,
							kept: done.length,
							failed: failed.length,
							skipped: 0,
							bytesMoved: state.overall.bytesDone,
							durationMs: state.overall.elapsedMs,
							rateBps: state.overall.avgBps,
							failures: failed.map((row) => ({
								srcPath: row.srcPath,
								reason: row.reason
							}))
						}
					})
				);
				return { effect: 'finishing the file in flight, then stopping' };
			}
			case 'dupes.apply': {
				const scanId = String(args?.scanId ?? '');
				const keys = Array.isArray(args?.keys) ? (args.keys as string[]) : [];
				const trashDir = `${DEST_ROOT}/.portage/trash/2026-11-08`;
				const byKey = new Map(
					dupesFor(this.scenario)
						.groups.flatMap((group) => group.members)
						.map((member) => [member.key, member])
				);
				const picked = keys
					.map((key) => byKey.get(key))
					.filter((member): member is WireDupeMember => member !== undefined);
				const paths = picked.map((member) => member.relative);
				const bytes = picked.reduce((sum, member) => sum + member.size, 0);
				if (args?.confirm !== scanId) {
					this.emit(
						frame('needsConfirm', {
							actionId: scanId,
							action: 'dupes.apply',
							paths,
							count: paths.length,
							bytes,
							trashDir
						})
					);
					return {
						needsConfirm: true,
						actionId: scanId,
						count: paths.length,
						bytes,
						trashDir
					};
				}
				// No file really moves, but the answer models one so the post-move
				// UI can be exercised against the fixture's own bytes and paths.
				return { moved: paths.length, refused: 0, bytesMoved: bytes, trashDir };
			}
			case 'purge.apply': {
				const planId = String(args?.planId ?? '');
				const keys = Array.isArray(args?.keys) ? args.keys : [];
				if (args?.confirm !== planId) {
					this.emit(
						frame('needsConfirm', {
							actionId: planId,
							action: 'purge.apply',
							paths: [],
							count: keys.length,
							bytes: 0,
							trashDir: null
						})
					);
					return { needsConfirm: true, actionId: planId, count: keys.length, bytes: 0 };
				}
				return { deleted: 0, failed: 0 };
			}
			case 'trash.status': {
				if (this.scenario === 'trash-unreadable') {
					const trash = mockTrash('permission denied while reading the trash folder');
					this.emit(
						frame('trash', {
							...trash,
							days: [],
							moves: [],
							looseFiles: 0,
							looseBytes: 0,
							totalFiles: 0,
							totalBytes: 0
						})
					);
					return {
						trashId: trash.trashId,
						root: trash.root,
						dayCount: 0,
						totalFiles: 0,
						totalBytes: 0,
						freeBytes: 439_867_125_760
					};
				}
				// The real engine answers from the disk, so an emptied trash reports
				// nothing and the panel disappears. The fixture must do the same or a
				// broken screen would look correct.
				const base = mockTrash();
				const days = base.days.filter((day) => !this.emptiedDays.has(day.date));
				const looseFiles = this.looseEmptied ? 0 : base.looseFiles;
				const looseBytes = this.looseEmptied ? 0 : base.looseBytes;
				const trash = {
					...base,
					days,
					looseFiles,
					looseBytes,
					// A restored file is no longer in the trash, so it leaves the list.
					moves: (base.moves ?? []).filter(
						(move) => !this.restoredMoves.has(move.key) && !this.clearedMoves.has(move.key)
					),
					totalFiles: days.reduce((total, day) => total + day.files, looseFiles),
					totalBytes: days.reduce((total, day) => total + day.bytes, looseBytes)
				};
				this.emit(frame('trash', trash));
				return {
					trashId: trash.trashId,
					root: trash.root,
					// `dayCount`, not `days`: the frame's `days` is a list.
					dayCount: trash.days.length,
					totalFiles: trash.totalFiles,
					totalBytes: trash.totalBytes,
					freeBytes: 439_867_125_760
				};
			}
			case 'trash.restore': {
				const keys = Array.isArray(args?.keys) ? (args.keys as string[]) : [];
				const moves = mockTrash().moves ?? [];
				let restored = 0;
				let bytesRestored = 0;
				for (const key of keys) {
					const move = moves.find((entry) => entry.key === key);
					if (!move || this.restoredMoves.has(key)) continue;
					this.restoredMoves.add(key);
					restored += 1;
					bytesRestored += move.size;
				}
				return { restored, refused: [], bytesRestored };
			}
			case 'trash.empty': {
				const trash = mockTrash();
				const trashId = String(args?.trashId ?? '');
				// Same scope rule as the engine: `days` OMITTED means the whole
				// trash, an array means exactly those days, and loose files are
				// taken only when they were asked for.
				const wholeTrash = args?.days === undefined;
				const wanted = Array.isArray(args?.days) ? (args.days as string[]) : [];
				const chosen = wholeTrash
					? trash.days
					: trash.days.filter((day) => wanted.includes(day.path));
				const takeLoose = wholeTrash || args?.loose === true;
				const count =
					chosen.reduce((total, day) => total + day.files, 0) + (takeLoose ? trash.looseFiles : 0);
				const bytes =
					chosen.reduce((total, day) => total + day.bytes, 0) + (takeLoose ? trash.looseBytes : 0);
				if (args?.confirm !== trashId) {
					this.emit(
						frame('needsConfirm', {
							actionId: trashId,
							action: 'trash.empty',
							paths: chosen.map((day) => day.path),
							count,
							bytes,
							trashDir: trash.root
						})
					);
					return { needsConfirm: true, actionId: trashId, count, bytes, trashDir: trash.root };
				}
				for (const day of chosen) {
					this.emptiedDays.add(day.date);
					// Deleted files cannot be put back.
					for (const move of trash.moves ?? []) {
						if (move.day === day.date) this.clearedMoves.add(move.key);
					}
				}
				if (takeLoose) this.looseEmptied = true;
				return {
					removedDays: chosen.length,
					removedFiles: count,
					bytesFreed: bytes,
					refused: [],
					freeBytesBefore: 439_867_125_760,
					freeBytesAfter: 439_867_125_760 + bytes
				};
			}
			case 'send.plan':
				return { sendId: 'send-fixture-1', status: 'planning' };
			case 'send.confirm':
				return { started: true, sendId: String(args?.sendId ?? '') };
			case 'send.cancel':
				return { cancelling: true, effect: 'nothing to cancel in the fixture' };
			case 'send.folders':
				return { listing: 'ok', folders: [], truncated: false, total: 0, source: 'readdir' };
			case 'shutdown':
				return { stopping: true };
		}
	}

	/** The `ready` payload, from the scenario. Used at connect and by `status`. */
	private readyPayload() {
		return {
			protocolVersion: PROTOCOL_VERSION,
			engineVersion: '0.1.0-mock',
			platform: 'linux',
			adbFound: true,
			adbPath: '/usr/local/bin/adb',
			adbSource: 'path' as const,
			destinationConfigured: this.scenario !== 'fresh'
		};
	}

	private prelude(): void {
		const configured = this.scenario !== 'fresh';

		this.emit(frame('ready', this.readyPayload()));

		if (!configured) return;

		this.emit(
			frame('config', {
				config: this.currentConfig(),
				origins: MOCK_ORIGINS,
				sources: MOCK_SOURCES
			})
		);
		this.emit(frame('devices', { devices: mockDevices() }));
		this.emit(frame('volumes', { volumes: mockVolumes() }));

		switch (this.scenario) {
			case 'plan':
				this.emit(frame('plan', { plan: mockPlan() }));
				return;
			case 'dupes':
				this.emit(frame('dupes', mockDupes()));
				return;
			case 'dupes-name':
				this.emit(frame('dupes', mockNameDupes()));
				return;
			case 'purge':
				this.emit(frame('purgePlan', mockPurgePlan()));
				return;
			case 'doctor':
				this.emit(frame('doctor', mockDoctor()));
				return;
			case 'heavy':
				this.emit(frame('plan', { plan: mockHeavyPlan() }));
				this.emit(frame('dupes', mockHeavyDupes()));
				this.emit(frame('purgePlan', mockHeavyPurgePlan()));
				return;
			case 'run':
			case 'run-failed':
				this.startRun();
				return;
			case 'summary':
				this.emit(frame('run', { summary: mockRunSummary('clean') }));
				return;
			case 'summary-failed':
				this.emit(frame('run', { summary: mockRunSummary('failed') }));
				return;
			default:
				return;
		}
	}

	private runOptions(): RunFixtureOptions {
		return this.scenario === 'run-failed'
			? { failIndex: 5, failReason: 'device offline mid-file' }
			: { stallIndex: 3 };
	}

	private startRun(): void {
		this.timers?.stop();
		this.tick = 0;
		this.paused = false;

		const opts = this.runOptions();

		const push = (): void => {
			this.emit(runStateFrame(this.tick, { ...opts, paused: this.paused }));
			// A paused run holds where it stopped rather than pretending to work.
			if (!this.paused) this.tick += 1;
		};
		push();

		const handle = setInterval(push, TICK_MS);
		this.timers = { stop: () => clearInterval(handle) };
	}
}

export function createMockEngine(scenario: MockScenario): EnginePort {
	return new MockEngine(scenario);
}
