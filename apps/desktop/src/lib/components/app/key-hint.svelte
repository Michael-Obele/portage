<script lang="ts">
	/**
	 * A key hint: the `<kbd>` cap and what it does, so a screen reader says "kbd"
	 * rather than reading a stray letter.
	 */
	import { Kbd } from '#lib/components/ui/kbd/index.js';
	import { cn } from '#lib/utils.ts';

	let {
		keys,
		label,
		class: className
	}: {
		/** One or more keys. Multi-key combos pass more than one. */
		keys: string | string[];
		label: string;
		class?: string;
	} = $props();

	const parts = $derived(Array.isArray(keys) ? keys : [keys]);
</script>

<span class={cn('inline-flex items-center gap-1.5 text-caption text-muted-foreground', className)}>
	{#each parts as part, index (part + index)}
		{#if index > 0}
			<span aria-hidden="true">then</span>
		{/if}
		<Kbd class="h-5 min-w-5 justify-center rounded-control px-1 font-mono text-caption">
			{part}
		</Kbd>
	{/each}
	<span>{label}</span>
</span>
