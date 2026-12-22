<script lang="ts">
	/**
	 * The receipt: one surface, hairline-separated sections, every figure the
	 * engine's own `EngineSummary`. `portage retry` is not built, so each failure
	 * carries the exact command line with a copy button, labelled as a copy.
	 */
	import CircleCheck from '@lucide/svelte/icons/circle-check';
	import CircleStop from '@lucide/svelte/icons/circle-stop';
	import MinusCircle from '@lucide/svelte/icons/minus-circle';
	import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
	import X from '@lucide/svelte/icons/x';

	import { plural } from '#lib/util/format.ts';
	import { cn } from '#lib/utils.ts';
	import { Button } from '#lib/components/ui/button/index.js';
	import DataTable, { type TableColumn } from '#lib/components/app/data-table.svelte';
	import ProofStrip from '#lib/components/app/proof-strip.svelte';
	import StatStrip from '#lib/components/app/stat-strip.svelte';
	import * as Table from '#lib/components/ui/table/index.js';
	import { CONTROL, IDENTIFIER, ROW_NAME } from '#lib/components/app/tokens.ts';
	import type {
		ProofLine,
		ReceiptFailure,
		ReceiptHeadline,
		ReceiptOutcome,
		ReceiptVerdict
	} from '#lib/components/app/summary-receipt.ts';

	let {
		headline,
		verdict,
		proof,
		proofSentence,
		failures,
		oncopy,
		onhome,
		onpurge,
		class: className
	}: {
		headline: ReceiptHeadline;
		verdict: ReceiptVerdict;
		proof: ProofLine;
		proofSentence: string;
		failures: ReceiptFailure[];
		oncopy: (command: string) => void;
		onhome: () => void;
		onpurge: () => void;
		class?: string;
	} = $props();

	const FAILURE_COLUMNS: TableColumn[] = [
		{ key: 'name', label: 'File' },
		{ key: 'why', label: 'Why' },
		{ key: 'retry', label: 'Retry from the CLI' }
	];

	/** Files the engine took on: what "20 of 23" in the headline counts. */
	const attempted = $derived(proof.written + proof.failed);
	/** Phone copies are only worth reviewing when some stayed behind. */
	const canPurge = $derived(proof.kept > 0);
	const provesSomething = $derived(verdict.outcome !== 'empty');

	const OUTCOME: Record<
		ReceiptOutcome,
		{ icon: typeof CircleCheck; text: string }
	> = {
		complete: { icon: CircleCheck, text: 'text-state-verified' },
		partial: { icon: TriangleAlert, text: 'text-state-failed' },
		failed: { icon: X, text: 'text-state-failed' },
		stopped: { icon: CircleStop, text: 'text-state-warning' },
		empty: { icon: MinusCircle, text: 'text-muted-foreground' }
	};
	const outcome = $derived(OUTCOME[verdict.outcome]);
	const Icon = $derived(outcome.icon);
</script>

<article
	class={cn(
		'flex flex-col overflow-hidden rounded-surface border border-border bg-card',
		className
	)}
>
	<section class="flex flex-col gap-3 px-5 py-5" aria-labelledby="receipt-verdict">
		<div class="flex flex-wrap items-baseline gap-x-3 gap-y-1">
			<h2
				id="receipt-verdict"
				class={cn('flex items-center gap-2 text-title font-medium', outcome.text)}
			>
				<Icon class="size-5 shrink-0" aria-hidden="true" />
				{verdict.word}
			</h2>
		</div>

		<p class="flex flex-wrap items-baseline gap-x-3 gap-y-1" data-numeric>
			<span class="font-mono text-display-lg text-foreground tabular-nums">{headline.files}</span>
			<span class="font-mono text-lead text-muted-foreground tabular-nums">{headline.bytes}</span>
		</p>

		<p class="measure text-body text-foreground">{verdict.sentence}</p>
	</section>

	{#if provesSomething}
		<section class="border-t border-border px-5 py-4" aria-labelledby="receipt-figures">
			<h2 id="receipt-figures" class="sr-only">Key figures</h2>
			<StatStrip
				items={[
					{
						label: 'Files',
						value: `${proof.written}`,
						hint: `of ${attempted} attempted`
					},
					{ label: 'Moved', value: headline.bytes, hint: 'written to the drive' },
					{ label: 'Duration', value: headline.duration, hint: 'first byte to last flush' },
					{ label: 'Average rate', value: headline.rate, hint: 'over the whole run' }
				]}
			/>
		</section>

		<section
			class="flex flex-col gap-3 border-t border-border px-5 py-4"
			aria-labelledby="receipt-proof"
		>
			<div class="flex flex-wrap items-baseline justify-between gap-2">
				<h2 id="receipt-proof" class="text-title font-medium text-foreground">Proof</h2>
				<p class="text-caption text-muted-foreground">Counters from the engine's own summary.</p>
			</div>

			<ProofStrip proof={proof} total={attempted} />

			<p class="measure text-body text-muted-foreground">{proofSentence}</p>
			<p class="measure text-caption text-muted-foreground">
				Written is what reached the drive; verified is what was re-read and matched; deleted is
				what left the phone only after that. Skipped is what the plan did not take on.
			</p>

			{#if proof.failed > 0 || proof.skipped > 0}
				<dl class="flex flex-wrap gap-x-6 gap-y-2" data-numeric>
					{#if proof.failed > 0}
						<div class="flex flex-col">
							<dt class="text-caption text-muted-foreground">Failed</dt>
							<dd class="font-mono text-lead text-state-failed tabular-nums">{proof.failed}</dd>
						</div>
					{/if}
					{#if proof.skipped > 0}
						<div class="flex flex-col">
							<dt class="text-caption text-muted-foreground">Skipped</dt>
							<dd class="font-mono text-lead text-foreground tabular-nums">{proof.skipped}</dd>
						</div>
					{/if}
				</dl>
			{/if}
		</section>
	{/if}

	{#if failures.length > 0}
		<section class="border-t border-border" aria-labelledby="receipt-failures">
			<div class="flex flex-col gap-2 px-5 pt-4">
				<div class="flex flex-wrap items-baseline justify-between gap-2">
					<h2
						id="receipt-failures"
						class="flex items-center gap-2 text-title font-medium text-state-failed"
					>
						<TriangleAlert class="size-5 shrink-0" aria-hidden="true" />
						Failures
					</h2>
					<p class="text-caption text-muted-foreground">
						{plural(failures.length, 'file')} did not make it
					</p>
				</div>
				<p class="measure text-body text-muted-foreground">
					The phone copy is untouched for each of them, so running the command again is safe.
					Every failure is counted in the headline above.
				</p>
			</div>

			<div class="pt-3">
				<DataTable
					columns={FAILURE_COLUMNS}
					rows={failures}
					rowKey={(failure) => failure.key}
					caption={`Failed files, ${failures.length}`}
				>
					{#snippet row(item)}
						<Table.Cell role="gridcell">
							<span class="flex w-56 min-w-0 flex-col">
								<span class={ROW_NAME} title={item.srcPath}>{item.name}</span>
								<span class={cn(IDENTIFIER, 'truncate text-muted-foreground')}
									>{item.srcPath}</span
								>
							</span>
						</Table.Cell>
						<Table.Cell role="gridcell">
							<span class="block w-48 text-body whitespace-normal text-foreground">
								{item.reason === '' ? 'The engine did not give a reason.' : item.reason}
							</span>
						</Table.Cell>
						<Table.Cell role="gridcell" class="align-top">
							<div class="flex w-64 min-w-0 flex-col items-start gap-1 py-1">
								<code class="w-full font-mono text-label break-words whitespace-normal text-foreground">
									{item.command}
								</code>
								<Button
									class={CONTROL}
									size="sm"
									variant="outline"
									onclick={() => oncopy(item.command)}
								>
									Copy command
								</Button>
							</div>
						</Table.Cell>
					{/snippet}
				</DataTable>
			</div>

			<p class="measure px-5 py-4 text-caption text-muted-foreground">
				There is no retry button here on purpose: the engine has no <span class="font-mono"
					>retry</span
				>
				command yet, so this copies the exact command line to run instead. A
				<span class="font-mono">&lt;id&gt;</span> means the engine had not listed exactly one ready
				device, so no device could be named for you.
			</p>
		</section>
	{/if}

	<footer class="flex flex-wrap items-center gap-2 border-t border-border px-5 py-4">
		<Button class={CONTROL} size="sm" onclick={onhome}>Done</Button>
		{#if canPurge}
			<Button class={CONTROL} size="sm" variant="outline" onclick={onpurge}>
				Review what is still on the phone
			</Button>
		{/if}
	</footer>
</article>
