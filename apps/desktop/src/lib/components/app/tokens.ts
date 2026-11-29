/**
 * The class strings the design document fixes, in one place. shadcn's `sera`
 * template disagrees on radius, case and size; repeating the override in every
 * file is how one of them ends up different.
 */

/**
 * A control: one of the two radii, sentence case, normal tracking.
 * NO `text-<size>` here: this string is appended after a variant's classes, and
 * the merger drops `text-primary-foreground` as a colour conflict — dark mode
 * rendered near-white on near-white. Size lives in the Button base.
 */
export const CONTROL = 'rounded-control normal-case tracking-normal font-medium';

/** A raised surface: the ladder's second step, drawn with a border. */
export const SURFACE =
	'rounded-surface border border-border bg-card text-card-foreground';

/** Numbers that can change get their alignment from CSS, never from padding. */
export const NUMERIC = 'text-right tabular-nums font-mono';

/** Prose stops at 68 characters. Tables may use the full width. */
export const PROSE = 'measure text-body text-muted-foreground';

/** What the eye should land on first in a row: the name, not the chrome. */
export const ROW_NAME = 'truncate text-body text-foreground';

/** Identifiers — paths, hashes — are mono so they can be compared by eye. */
export const IDENTIFIER = 'font-mono text-label';
