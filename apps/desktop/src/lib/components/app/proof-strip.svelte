<script lang="ts">
	/**
	 * The proof strip: four counters that only go up — written · verified ·
	 * deleted · kept — on one line filling left to right, each with a tick at its
	 * own position, so the gap between "verified" and "deleted" is visible.
	 */
	import type { ProofCounts } from '#lib/state/run.ts';
	import { plural } from '#lib/util/format.ts';
	import { cn } from '#lib/utils.ts';

	let {
		proof,
		/** Files in this run, from the frame. Never a number this component made up. */
		total,
		/**
		 * `deleted` and `kept on phone` are only knowable from the end-of-run
		 * summary; before it lands they are UNKNOWN, and a zero would read as
		 * "nothing was deleted".
		 */
		settled = true,
		class: className
	}: {
		proof: ProofCounts;
		total: number;
		settled?: boolean;
		class?: string;
	} = $props();

	const counters = $derived([
		{ key: 'written', word: 'written', value: proof.written, known: true },
		{ key: 'verified', word: 'verified', value: proof.verified, known: true },
		{ key: 'deleted', word: 'deleted', value: proof.deleted, known: settled || proof.deleted > 0 },
		{ key: 'kept', word: 'kept on phone', value: proof.kept, known: settled || proof.kept > 0 }
	]);

	const denominator = $derived(Math.max(1, total, proof.written, proof.verified));
	const reached = $derived(Math.max(proof.written, proof.verified, proof.deleted, proof.kept));

	function fraction(value: number): number {
		return Math.max(0, Math.min(1, value / denominator));
	}

	const summary = $derived(
		`${proof.written} written, ${proof.verified} verified, ` +
			(settled
				? `${proof.deleted} deleted from the phone, ${proof.kept} kept on the phone, `
				: 'deleted and kept on the phone not known until the run summary, ') +
			`of ${plural(total, 'file')}.`
	);
</script>

<figure class={cn('flex w-full flex-col gap-2', className)}>
	<!-- The drawing repeats the numbers below it, so it is hidden from a screen
	     reader rather than read out twice. -->
	<div class="relative h-2 w-full overflow-hidden rounded-full bg-muted" aria-hidden="true">
		<div
			data-proof-fill
			class="h-full rounded-full bg-foreground"
			style="width: {fraction(reached) *
				100}%; transition: width var(--motion-base) var(--ease-out-expo);"
		></div>
	</div>
	<div class="relative h-2 w-full" aria-hidden="true">
		{#each counters as counter (counter.key)}
			<span
				class="absolute top-0 h-2 w-px bg-border"
				style="left: {fraction(counter.value) *
					100}%; transition: left var(--motion-base) var(--ease-out-expo);"
			></span>
		{/each}
	</div>

	<dl class="grid grid-cols-4 gap-3" data-numeric>
		{#each counters as counter (counter.key)}
			<div class="flex min-w-0 flex-col">
				<dt class="truncate text-caption text-muted-foreground">{counter.word}</dt>
				<dd class="font-mono text-lead text-foreground tabular-nums">
					{counter.known ? counter.value : '—'}
				</dd>
			</div>
		{/each}
	</dl>

	<figcaption class="sr-only">{summary}</figcaption>
</figure>
