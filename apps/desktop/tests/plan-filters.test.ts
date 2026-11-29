/**
 * The pull intent carries a removal from Plan to Transfer in the URL. A file
 * removed by hand stays excluded after a reload; with nothing removed the key is
 * absent, not an empty array.
 */
import { describe, expect, test } from 'bun:test';

import {
	emptyFilters,
	filtersFromIntent,
	intentFrom,
	intentToSearch,
	parseIntent,
	planArgs,
	pullStartArgs
} from '#lib/components/app/plan-filters.ts';

describe('the pull intent', () => {
	test('carries removals through the URL, exactly', () => {
		const intent = intentFrom(emptyFilters(), 'keep', [
			'/sdcard/Download/Move/a.mkv',
			'/sdcard/Download/Move/b.mkv'
		]);

		const back = parseIntent(intentToSearch(intent));

		expect(back?.exclude).toEqual(intent.exclude);
		expect(back?.mode).toBe('keep');
	});

	test('sends removals to both plan and pull.start', () => {
		const intent = intentFrom(emptyFilters(), 'delete-after-verify', ['/sdcard/x.mkv']);

		expect(planArgs(filtersFromIntent(intent), intent.exclude)).toEqual({
			exclude: ['/sdcard/x.mkv']
		});
		expect(pullStartArgs(intent)).toEqual({
			mode: 'delete-after-verify',
			exclude: ['/sdcard/x.mkv']
		});
	});

	test('omits the key entirely when nothing was removed', () => {
		const intent = intentFrom(emptyFilters(), 'keep');

		expect(planArgs(filtersFromIntent(intent), intent.exclude)).toEqual({});
		expect(pullStartArgs(intent)).toEqual({ mode: 'keep' });
		expect(intentToSearch(intent)).toBe('?mode=keep');
	});
});
