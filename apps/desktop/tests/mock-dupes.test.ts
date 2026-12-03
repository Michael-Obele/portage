/**
 * Fixture facts the Duplicates journey depends on: the report's own keys and
 * bytes, the budget warning, and a trash reading that failed instead of being
 * counted as empty.
 */
import { describe, expect, test } from 'bun:test';

import {
	createMockEngine,
	MOCK_GROUP_COUNT,
	mockDupes,
	mockNameDupes,
	mockTrash,
	type MockScenario
} from '#lib/engine/mock.ts';
import type { Frame } from '#lib/engine/protocol.ts';

async function withScenario(
	scenario: MockScenario,
	body: (engine: ReturnType<typeof createMockEngine>, frames: Frame[]) => Promise<void>
): Promise<void> {
	const engine = createMockEngine(scenario);
	const frames: Frame[] = [];
	const subscriptions = await engine.connect({ onFrame: (frame) => frames.push(frame) });
	try {
		await body(engine, frames);
	} finally {
		await subscriptions.close();
	}
}

describe('duplicates fixtures', () => {
	test('a normal report has no budget warning; a name report is tier 3 only', () => {
		expect(mockDupes().fuzzyBudgetExhausted).toBe(false);
		const named = mockNameDupes();
		expect(named.groups.length).toBe(MOCK_GROUP_COUNT);
		expect(named.groups.every((group) => group.tier === 3)).toBe(true);
		expect(named.tier1Count).toBe(0);
		expect(named.tier2Count).toBe(0);
		expect(named.fuzzyBudgetExhausted).toBe(true);
	});

	test('an unreadable trash carries its reason; a readable one carries none', () => {
		expect(mockTrash().unreadable).toBeUndefined();
		expect(mockTrash('permission denied').unreadable).toBe('permission denied');
	});

	test('the name scenario emits its report with the budget flag', async () => {
		await withScenario('dupes-name', async (engine, frames) => {
			await engine.send('dupes.scan', {});
			const report = frames.filter((frame) => frame.type === 'dupes').at(-1);
			expect(report?.type).toBe('dupes');
			if (report?.type !== 'dupes') return;
			expect(report.groups.length).toBe(MOCK_GROUP_COUNT);
			expect(report.fuzzyBudgetExhausted).toBe(true);
		});
	});

	test('a confirm sheet names the fixture path and the fixture bytes', async () => {
		await withScenario('dupes', async (engine, frames) => {
			const expected = mockDupes().groups[0]?.members[1];
			expect(expected).toBeDefined();
			await engine.send('dupes.apply', {
				scanId: 'scan-2026-11-08-01',
				keys: [expected?.key ?? '']
			});
			const sheet = frames.filter((frame) => frame.type === 'needsConfirm').at(-1);
			expect(sheet?.type).toBe('needsConfirm');
			if (sheet?.type !== 'needsConfirm') return;
			expect(sheet.actionId).toBe('scan-2026-11-08-01');
			expect(sheet.paths).toEqual([expected?.relative]);
			expect(sheet.bytes).toBe(expected?.size);
		});
	});

	test('an unreadable trash is a reason, not a zero-file reading', async () => {
		await withScenario('trash-unreadable', async (engine, frames) => {
			await engine.send('trash.status', {});
			const reading = frames.filter((frame) => frame.type === 'trash').at(-1);
			expect(reading?.type).toBe('trash');
			if (reading?.type !== 'trash') return;
			expect(reading.unreadable).toContain('permission denied');
			expect(reading.totalFiles).toBe(0);
		});
	});
});
