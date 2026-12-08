/**
 * The Settings page's bounded controls. Bounds mirror `FIELD_SCHEMAS` in
 * `src/config/schema.ts`.
 */
import { describe, expect, test } from 'bun:test';

import {
	APPLIES_NEXT,
	DELETE_SOURCE_CHOICES,
	JOBS_CHOICES,
	TRANSPORT_CHOICES,
	isForwardPort,
	isHeadroom,
	isJobs,
	isQuietSeconds,
	isResumeThreshold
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

describe('bounded number controls', () => {
	test('isHeadroom accepts only 0 to 0.9', () => {
		expect(isHeadroom(0)).toBe(true);
		expect(isHeadroom(0.02)).toBe(true);
		expect(isHeadroom(0.9)).toBe(true);
		expect(isHeadroom(-0.1)).toBe(false);
		expect(isHeadroom(0.91)).toBe(false);
		expect(isHeadroom(NaN)).toBe(false);
		expect(isHeadroom('0.02')).toBe(false);
	});

	test('isQuietSeconds accepts only non-negative integers', () => {
		expect(isQuietSeconds(0)).toBe(true);
		expect(isQuietSeconds(120)).toBe(true);
		expect(isQuietSeconds(-1)).toBe(false);
		expect(isQuietSeconds(1.5)).toBe(false);
		expect(isQuietSeconds('120')).toBe(false);
	});

	test('isResumeThreshold accepts only 0 to 1', () => {
		expect(isResumeThreshold(0)).toBe(true);
		expect(isResumeThreshold(0.76)).toBe(true);
		expect(isResumeThreshold(1)).toBe(true);
		expect(isResumeThreshold(-0.01)).toBe(false);
		expect(isResumeThreshold(1.01)).toBe(false);
		expect(isResumeThreshold('0.76')).toBe(false);
	});

	test('isForwardPort accepts only ports 1024 to 65535', () => {
		expect(isForwardPort(1024)).toBe(true);
		expect(isForwardPort(8022)).toBe(true);
		expect(isForwardPort(65535)).toBe(true);
		expect(isForwardPort(1023)).toBe(false);
		expect(isForwardPort(65536)).toBe(false);
		expect(isForwardPort(8022.5)).toBe(false);
	});
});

describe('transport control', () => {
	test('transport offers the three schema picklist values', () => {
		expect(TRANSPORT_CHOICES.map((c) => c.value)).toEqual(['auto', 'adb', 'rsync']);
		for (const choice of TRANSPORT_CHOICES) expect(choice.note.length).toBeGreaterThan(0);
	});
});

describe('delete source control', () => {
	test('offers the three schema picklist values', () => {
		expect(DELETE_SOURCE_CHOICES.map((c) => c.value)).toEqual([
			'after-verify',
			'never',
			'prompt'
		]);
		for (const choice of DELETE_SOURCE_CHOICES) expect(choice.note.length).toBeGreaterThan(0);
	});
});

test('the copy says a change applies to the next command, not a running transfer', () => {
	expect(APPLIES_NEXT).toContain('next command');
	expect(APPLIES_NEXT).toContain('running transfer');
});
