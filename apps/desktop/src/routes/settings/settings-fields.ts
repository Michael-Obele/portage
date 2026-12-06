/**
 * Bounded choices for the Settings controls. Bounds mirror `FIELD_SCHEMAS` in
 * `src/config/schema.ts`. A control offers only values the engine accepts.
 */
import type { RateUnit } from '#lib/util/format.ts';

/** jobs: integer 1 to 8, schema default 3. */
export const JOBS_CHOICES: number[] = [1, 2, 3, 4, 5, 6, 7, 8];

export function isJobs(value: unknown): boolean {
	return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 8;
}

/** space_headroom: 0 to 0.9, schema default 0.02. */
export function isHeadroom(value: unknown): boolean {
	return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 0.9;
}

/** quiet_seconds: integer >= 0, schema default 120. */
export function isQuietSeconds(value: unknown): boolean {
	return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

/** transport: schema default `auto`. */
export const TRANSPORT_CHOICES: { value: string; label: string; note: string }[] = [
	{ value: 'auto', label: 'Auto', note: 'Tries adb, then falls back to rsync.' },
	{ value: 'adb', label: 'adb', note: 'Uses adb only.' },
	{ value: 'rsync', label: 'rsync', note: 'Uses rsync only.' }
];

/** How a rate is written. Display only, so the engine is never asked. */
export const RATE_UNIT_CHOICES: { value: RateUnit; label: string; note: string }[] = [
	{ value: 'auto', label: 'Auto', note: 'B/s, KB/s, MB/s or GB/s, whichever fits the number.' },
	{ value: 'mb', label: 'MB/s', note: 'Always megabytes per second (1 MB = 1,000,000 bytes).' },
	{
		value: 'mib',
		label: 'MiB/s',
		note: 'Always mebibytes per second (1 MiB = 1,048,576 bytes).'
	},
	{ value: 'mbit', label: 'Mbit/s', note: 'Megabits per second, the way a link is advertised.' }
];

/** Shown under every control, so a change is never read as applying to a run in progress. */
export const APPLIES_NEXT =
	'A change applies to the next command, not to a running transfer.';
