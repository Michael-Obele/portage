/**
 * Where the app remembers what a person chose: the *shape of the next screen*,
 * never the library — that is the engine's. Tauri's precedent and the theme
 * store both use `localStorage`, so no new table and no new dependency. All of
 * it is best-effort: a blocked store must not stop a screen working.
 */

/** The keys. Exported so a test can assert the exact names. */
export const PREF_KEYS = {
	/** `{ device, show, since }` — the Plan screen's filters. */
	planFilters: 'portage-plan-filters',
	/** `'configured' | 'drive'` — what a duplicate scan covers. */
	dupesScope: 'portage-dupes-scope',
	/** Which folders a duplicate scan was pointed at, when not the whole drive. */
	dupesFolders: 'portage-dupes-folders',
	/** `'identical' | 'name' | 'name-and-size'` — what a scan compares. */
	dupesMode: 'portage-dupes-mode',
	/** `'exact' | 'high' | 'medium' | 'loose'` — the name similarity bar. */
	dupesLevel: 'portage-dupes-level',
	/** `boolean` — whether Purge re-reads both ends. */
	purgeVerify: 'portage-purge-verify',
	/** `'all' | 'problems'` — the Doctor's filter. */
	doctorFilter: 'portage-doctor-filter',
	/** `boolean` — skip the typed word on the duplicate move sheet. */
	skipMoveConfirm: 'portage-skip-move-confirm',
	/** `'auto' | 'mb' | 'mib' | 'mbit'` — how every rate is written. */
	rateUnit: 'portage-rate-unit'
} as const;

/** The slice of `Storage` this module needs, so a test can fake it. */
export interface PrefStore {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
}

/** The webview's storage, or `null` when even reaching it throws. */
export function browserPrefs(): PrefStore | null {
	try {
		return typeof localStorage === 'undefined' ? null : localStorage;
	} catch {
		return null;
	}
}

/**
 * Read one preference through a validator. `localStorage` is shared with every
 * past version of the app, so an older build's value is rejected, not trusted:
 * a rejected value falls back to a usable default, never an error.
 */
export function readPref<T>(
	store: PrefStore | null,
	key: string,
	validate: (value: unknown) => T | null,
	fallback: T
): T {
	if (store === null) return fallback;
	try {
		const raw = store.getItem(key);
		if (raw === null) return fallback;
		return validate(JSON.parse(raw)) ?? fallback;
	} catch {
		return fallback;
	}
}

/** Write one preference. A refused write leaves the screen working. */
export function writePref(store: PrefStore | null, key: string, value: unknown): void {
	if (store === null) return;
	try {
		store.setItem(key, JSON.stringify(value));
	} catch {
		/* blocked or full storage — the choice is not remembered, nothing breaks */
	}
}

// --- validators -------------------------------------------------------------
// Each takes `unknown` and returns the value or `null`; deliberately narrow.

export function asBoolean(value: unknown): boolean | null {
	return typeof value === 'boolean' ? value : null;
}

/** An array of non-empty strings, or `null`. Used for the chosen folders. */
export function asStringArray(value: unknown): string[] | null {
	if (!Array.isArray(value)) return null;
	if (!value.every((item) => typeof item === 'string' && item.length > 0)) return null;
	return value as string[];
}

export function asOneOf<T extends string>(allowed: readonly T[]) {
	return (value: unknown): T | null =>
		typeof value === 'string' && (allowed as readonly string[]).includes(value)
			? (value as T)
			: null;
}

/** `{ device: string, show: string, since: 'all'|'1d'|'7d'|'30d' }`, or `null`. */
export function asPlanFilters(value: unknown): {
	device: string;
	show: string;
	since: 'all' | '1d' | '7d' | '30d';
} | null {
	if (typeof value !== 'object' || value === null) return null;
	const record = value as Record<string, unknown>;
	const device = record.device;
	const show = record.show;
	const since = record.since;
	if (typeof device !== 'string' || typeof show !== 'string') return null;
	if (since !== 'all' && since !== '1d' && since !== '7d' && since !== '30d') return null;
	return { device, show, since };
}
