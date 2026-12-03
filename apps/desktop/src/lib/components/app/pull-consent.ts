/**
 * The acknowledgement in front of the first pull.
 * A pull deletes the phone copy, so it asks once, in full, and remembers the
 * answer in the webview's own store — never on every pull, which would be typed
 * without reading. A blocked store only means the question is asked again.
 */

/** The localStorage key. Exported so a test can assert the exact name. */
export const PULL_CONSENT_KEY = 'portage-pull-understood';

/** What the acknowledgement is written as. */
const REMEMBERED = 'yes';

/** The narrow slice of `Storage` this module needs, so a test can fake it. */
export interface ConsentStore {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
	removeItem?(key: string): void;
}

/** The webview's storage, or `null` when even reaching it throws. */
export function browserStore(): ConsentStore | null {
	try {
		return typeof localStorage === 'undefined' ? null : localStorage;
	} catch {
		return null;
	}
}

/** Whether the person has already been shown what a pull does. */
export function consentGiven(store: ConsentStore | null): boolean {
	if (store === null) return false;
	try {
		return store.getItem(PULL_CONSENT_KEY) === REMEMBERED;
	} catch {
		return false;
	}
}

/**
 * Remember it. A store that refuses the write is not an error worth surfacing:
 * the consequence is only that the question is asked again next time.
 */
export function recordConsent(store: ConsentStore | null): void {
	if (store === null) return;
	try {
		store.setItem(PULL_CONSENT_KEY, REMEMBERED);
	} catch {
		/* blocked storage — ask again rather than block the pull */
	}
}

/** Forget it so the full warning is shown on the next pull. */
export function resetConsent(store: ConsentStore | null): void {
	if (store?.removeItem === undefined) return;
	try {
		store.removeItem(PULL_CONSENT_KEY);
	} catch {
		/* a stale acknowledgement is safer than a failed reset blocking a pull */
	}
}
