<script lang="ts">
	/**
	 * Instant versus average over the run: two lines, one y axis, rules only, no
	 * animation. Series differ by line style as well as hue for greyscale, and a
	 * text summary plus a table behind a disclosure mean the chart is never the
	 * only way to the numbers. Samples are copied from the frame, never measured.
	 */
	import { LineChart } from 'layerchart';

	import { DASH, formatDuration, formatRate, type RateUnit } from '#lib/util/format.ts';
	import { cn } from '#lib/utils.ts';
	import { ChartContainer, type ChartConfig } from '#lib/components/ui/chart/index.js';
	import { seriesDrift, seriesSummary, type RateSample } from '#lib/components/app/transfer-series.ts';

	let {
		series,
		firstVerifyAt,
		unit = 'auto',
		class: className
	}: {
		series: RateSample[];
		/** Run seconds at which the first file verified, or `null`. */
		firstVerifyAt: number | null;
		/** How a rate is written; chosen in Settings. */
		unit?: RateUnit;
		class?: string;
	} = $props();

	/** The container injects `--color-instant` / `--color-average` from these. */
	const config = {
		instant: { label: 'instant', color: 'var(--color-chart-1)' },
		average: { label: 'average', color: 'var(--color-chart-2)' }
	} satisfies ChartConfig;

	/** One chart row. Named, so the accessors are not inferred as `any`. */
	interface ChartRow {
		t: number;
		instant: number;
		average: number;
		hasInstant: boolean;
		hasAverage: boolean;
	}

	/**
	 * `null` is "not measured yet", and a chart cannot draw that — so a null is
	 * carried as a point that is marked undefined and breaks the line, rather
	 * than being flattened to zero where it would read as a stalled transfer.
	 */
	const chartRows: ChartRow[] = $derived(
		series
			.filter((sample) => sample.instant !== null || sample.average !== null)
			.map((sample) => ({
				t: sample.t,
				instant: sample.instant ?? 0,
				average: sample.average ?? 0,
				hasInstant: sample.instant !== null,
				hasAverage: sample.average !== null
			}))
	);
	const enough = $derived(chartRows.length >= 2);

	const summary = $derived(seriesSummary(series, firstVerifyAt, unit));
	const drift = $derived(seriesDrift(series));
	const caption = $derived(
		`${formatDuration(series[0]?.t ?? 0)} to ${formatDuration(series[series.length - 1]?.t ?? 0)} of the run`
	);

	/** A tick is a magnitude, so zero stays `0` rather than the no-measurement dash. */
	function rateTick(value: number): string {
		return value === 0 ? '0' : formatRate(value, unit);
	}

	function secondsTick(value: number): string {
		return `${Number.isInteger(value) ? value : value.toFixed(1)} s`;
	}
</script>

<section class={cn('flex flex-col gap-2', className)}>
	<!-- `drift`, not `summary`: the hero above already carries the live instant
	     and average rate, and this line used to repeat them from the last
	     sample — one second behind — so the same run showed two averages. -->
	<p class="measure text-body text-foreground">{drift}</p>

	{#if enough}
		<ChartContainer {config} class="aspect-auto h-44 w-full" aria-label={summary}>
			<LineChart
				data={chartRows}
				x="t"
				series={[
					{
						key: 'instant',
						label: 'instant',
						value: (row: ChartRow) => row.instant,
						color: 'var(--color-instant)',
						props: { defined: (row: ChartRow) => row.hasInstant }
					},
					{
						key: 'average',
						label: 'average',
						value: (row: ChartRow) => row.average,
						color: 'var(--color-average)',
						// Dashed, so the two series are still separable in greyscale.
						props: { defined: (row: ChartRow) => row.hasAverage, strokeDasharray: '4 3' }
					}
				]}
				grid={{ x: false }}
				legend={false}
				motion="none"
				padding={{ top: 4, right: 8, bottom: 4, left: 84 }}
				props={{
					xAxis: { format: secondsTick },
					yAxis: { format: rateTick },
					tooltip: {
						hideTotal: true,
						header: { format: (value: number) => formatDuration(value) },
						item: { format: (value: number) => formatRate(value, unit) }
					}
				}}
				annotations={firstVerifyAt === null
					? []
					: [{ type: 'line' as const, x: firstVerifyAt, label: 'first verify' }]}
			/>
		</ChartContainer>
	{:else}
		<p class="text-body text-muted-foreground">
			The chart starts after the second sample; the engine has not reported two rates yet.
		</p>
	{/if}

	<details class="flex flex-col gap-1">
		<summary class="cursor-pointer text-label text-muted-foreground">
			Show the samples as a table
		</summary>
		<div class="mt-2 max-h-56 overflow-auto rounded-control border border-border">
			<table class="w-full text-label">
				<caption class="sr-only">Rate samples, {caption}</caption>
				<thead class="sticky top-0 bg-card">
					<tr>
						<th
							scope="col"
							class="border-b border-border px-3 py-1 text-left font-medium text-muted-foreground"
						>
							Elapsed
						</th>
						<th
							scope="col"
							class="border-b border-border px-3 py-1 text-right font-medium text-muted-foreground"
						>
							Instant
						</th>
						<th
							scope="col"
							class="border-b border-border px-3 py-1 text-right font-medium text-muted-foreground"
						>
							Average
						</th>
					</tr>
				</thead>
				<tbody data-numeric>
					{#each series as sample (sample.t)}
						<tr class="border-b border-border last:border-b-0">
							<td class="px-3 py-1 font-mono text-muted-foreground">
								{formatDuration(sample.t)}
							</td>
							<td class="px-3 py-1 text-right font-mono text-foreground">
								{sample.instant === null ? DASH : formatRate(sample.instant, unit)}
							</td>
							<td class="px-3 py-1 text-right font-mono text-foreground">
								{sample.average === null ? DASH : formatRate(sample.average, unit)}
							</td>
						</tr>
					{:else}
						<tr>
							<td colspan={3} class="px-3 py-2 text-muted-foreground">No samples yet.</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	</details>
</section>
