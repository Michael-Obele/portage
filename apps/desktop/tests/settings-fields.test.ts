/**
 * The Settings page's bounded controls. Bounds mirror `FIELD_SCHEMAS` in
 * `src/config/schema.ts`: jobs 1 to 8 (default 3), verify and transport picklists.
 */
import { describe, expect, test } from 'bun:test';

import {
	APPLIES_NEXT,
	JOBS_CHOICES,
	TRANSPORT_CHOICES,
	VERIFY_CHOICES,
	isJobs
} from '#lib/../routes/settings/settings-fields.ts';

describe('jobs control', () => {
	test('offers exactly 1 to 8, so the engine never sees a rejected value', () => {
		expect(JOBS_CHOICES).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
	});

	test('isJobs accepts only integers from 1 to 8', () => {
		expect(isJobs(1)).toBe(true);
		expect(isJobs(8)).toBe(true);
		expect(isJobs(0)).toBe(false);
		expect(isJobs(9)).toBe(false);
		expect(isJobs(2.5)).toBe(false);
		expect(isJobs('3')).toBe(false);
	});
});

describe('verify and transport controls', () => {
	test('verify offers the two schema picklist values', () => {
		expect(VERIFY_CHOICES.map((c) => c.value)).toEqual(['standard', 'paranoid']);
		for (const choice of VERIFY_CHOICES) expect(choice.note.length).toBeGreaterThan(0);
	});

	test('transport offers the three schema picklist values', () => {
		expect(TRANSPORT_CHOICES.map((c) => c.value)).toEqual(['auto', 'adb', 'rsync']);
		for (const choice of TRANSPORT_CHOICES) expect(choice.note.length).toBeGreaterThan(0);
	});
});

test('the copy says a change applies to the next command, not a running transfer', () => {
	expect(APPLIES_NEXT).toContain('next command');
	expect(APPLIES_NEXT).toContain('running transfer');
});
