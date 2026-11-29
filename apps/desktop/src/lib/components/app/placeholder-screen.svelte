<script lang="ts">
	/**
	 * A route the shell can reach with no screen yet, so the rail never offers a
	 * dead link. Scaffolding, not a design.
	 */
	import EmptyState from '#lib/components/app/empty-state.svelte';
	import PageHeader from '#lib/components/app/page-header.svelte';

	let {
		title,
		summary,
		body
	}: {
		title: string;
		summary: string;
		body: string;
	} = $props();
</script>

<PageHeader {title} {summary} />
<div class="px-6">
	<EmptyState title="Not built yet" {body} />
</div>
