<script lang="ts">
	/**
	 * The numbers that decide whether to act, aligned so they can be compared.
	 *
	 * No card, no radius: hairline dividers and proximity group them. The parent
	 * owns the padding (`px-6`), so the first label lines up with the page title.
	 */
	import { cn } from '#lib/utils.ts';

	export interface Stat {
		label: string;
		value: string;
		/** A second line, for a condition the number depends on. */
		hint?: string;
		tone?: 'default' | 'verified' | 'failed' | 'muted';
	}

	let { items, class: className }: { items: Stat[]; class?: string } = $props();

	const TONE: Record<NonNullable<Stat['tone']>, string> = {
		default: 'text-foreground',
		verified: 'text-state-verified',
		failed: 'text-state-failed',
		muted: 'text-muted-foreground'
	};
</script>

{#if items.length > 0}
	<!-- `xl`, not `sm`. `sm:grid-cols-4` fires at 640 px of WINDOW, so a 700 px
	     window at 200 % UI scale got four columns of ~13 px each and "Already on
	     the drive" printed one word per line. Two columns hold up at any scale;
	     four only earn their place once the window is genuinely wide. -->
	<dl class={cn('grid grid-cols-2 gap-y-3 xl:grid-cols-4', className)}>
		{#each items as item, index (item.label)}
			<div
				class={cn(
					'flex min-w-0 flex-col gap-0.5',
					// A divider is the group boundary; there is no box to draw.
					index > 0 && 'border-l border-border pl-3',
					// On a two-column wrap the left cell of each row starts flush.
					index % 2 === 0 && 'border-l-0 pl-0 xl:border-l xl:pl-3',
					index === 0 && 'xl:border-l-0 xl:pl-0'
				)}
			>
				<dt class="text-caption text-muted-foreground">{item.label}</dt>
				<dd class={cn('font-mono text-lead tabular-nums', TONE[item.tone ?? 'default'])}>
					{item.value}
				</dd>
				{#if item.hint}
					<dd class="text-caption text-muted-foreground">{item.hint}</dd>
				{/if}
			</div>
		{/each}
	</dl>
{/if}
