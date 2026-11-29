<script lang="ts">
	/**
	 * Nothing here yet — and one way forward, labelled as the OUTCOME: one action,
	 * because two competing buttons mean the screen has none.
	 * `Empty` is overridden twice: left-aligned sentence-case copy, and
	 * `role="heading" aria-level={2}`, since `EmptyTitle` is a `<div>`.
	 */
	import { Button } from '#lib/components/ui/button/index.js';
	import {
		Empty,
		EmptyContent,
		EmptyDescription,
		EmptyHeader,
		EmptyTitle
	} from '#lib/components/ui/empty/index.js';
	import { CONTROL } from '#lib/components/app/tokens.ts';
	import { cn } from '#lib/utils.ts';

	let {
		title,
		body,
		action,
		onselect,
		busy = false,
		class: className
	}: {
		title: string;
		body: string;
		action?: string;
		onselect?: () => void;
		busy?: boolean;
		class?: string;
	} = $props();
</script>

<!-- `items-start text-left` on the ROOT, not just the header: `Empty` centres
	     its children as blocks, so overriding only the header leaves the whole
	     block floating in the middle of a left-aligned page. -->
<Empty class={cn('items-start p-0 py-12 text-left', className)}>
	<EmptyHeader class="max-w-[var(--measure)] items-start">
		<EmptyTitle
			role="heading"
			aria-level={2}
			class="text-lead font-medium tracking-normal text-foreground normal-case"
		>
			{title}
		</EmptyTitle>
		<EmptyDescription class="text-body text-muted-foreground">{body}</EmptyDescription>
	</EmptyHeader>

	{#if action && onselect}
		<EmptyContent class="items-start">
			<Button class={CONTROL} size="sm" disabled={busy} onclick={onselect}>{action}</Button>
		</EmptyContent>
	{:else if action}
		<EmptyDescription class="text-body text-muted-foreground">{action}</EmptyDescription>
	{/if}
</Empty>
