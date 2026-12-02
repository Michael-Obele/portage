/**
 * Bounded choices for the Settings controls. Bounds mirror `FIELD_SCHEMAS` in
 * `src/config/schema.ts` (jobs 1 to 8, default 3). A control offers only these
 * values, so the engine never receives one it would reject.
 */

/** jobs: integer 1 to 8, schema default 3. */
export const JOBS_CHOICES: number[] = [1, 2, 3, 4, 5, 6, 7, 8];

export function isJobs(value: unknown): boolean {
	return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 8;
}

/** verify: schema default `standard`. */
export const VERIFY_CHOICES: { value: string; label: string; note: string }[] = [
	{ value: 'standard', label: 'Standard', note: 'Checks size and a sample of each copy.' },
	{ value: 'paranoid', label: 'Paranoid', note: 'Checks every byte. Slower.' }
];

/** transport: schema default `auto`. */
export const TRANSPORT_CHOICES: { value: string; label: string; note: string }[] = [
	{ value: 'auto', label: 'Auto', note: 'Tries adb, then falls back to rsync.' },
	{ value: 'adb', label: 'adb', note: 'Uses adb only.' },
	{ value: 'rsync', label: 'rsync', note: 'Uses rsync only.' }
];

/** Shown under every control, so a change is never read as applying to a run in progress. */
export const APPLIES_NEXT =
	'A change applies to the next command, not to a running transfer.';
