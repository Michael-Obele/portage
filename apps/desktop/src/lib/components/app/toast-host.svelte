<script lang="ts">
	/**
	 * The toast region: engine `notice` frames plus local confirmations. Bottom
	 * right, three at a time, at most ONE action each — two would be a dialog.
	 * sonner renders; `app.notices` is the model. Mirror by id so a dismissal in
	 * either place is gone from both.
	 */
	import { toast, type ExternalToast } from 'svelte-sonner';
	import { page } from '$app/state';
	import type { Notice } from '#lib/state/app.svelte.ts';
	import { Toaster } from '#lib/components/ui/sonner/index.js';

	let {
		notices,
		ondismiss,
		theme = 'system',
		density = 'comfortable'
	}: {
		notices: Notice[];
		ondismiss: (id: number) => void;
		theme?: 'light' | 'dark' | 'system';
		density?: 'comfortable' | 'compact';
	} = $props();

	// Transfer has no bottom action bar, and its table runs to the window bottom.
	const position = $derived(page.url.pathname.startsWith('/transfer') ? 'top-right' : 'bottom-right');

	// Not `$state`: this is a de-duplication ledger, not something to render, and
	// making it reactive would re-run the effect that fills it.
	const mirrored = new Set<number>();

	$effect(() => {
		for (const notice of notices) {
			if (mirrored.has(notice.id)) continue;
			mirrored.add(notice.id);

			const options: ExternalToast = {
				id: String(notice.id),
				onDismiss: () => ondismiss(notice.id)
			};
			if (notice.action) {
				options.action = {
					label: notice.action.label,
					onClick: () => notice.action?.run()
				};
			}

			if (notice.level === 'error') toast.error(notice.message, options);
			else if (notice.level === 'warn') toast.warning(notice.message, options);
			else toast.info(notice.message, options);
		}
	});
</script>

<Toaster
	{theme}
	{position}
	visibleToasts={3}
	closeButton
	richColors={false}
	/*
	 * Clears the sticky action bar on Plan, Purge and Duplicates: sonner positions
	 * the stack itself and beats the CSS rule in layout.css, so the prop is what
	 * works.
	 */
	offset={position === 'top-right' ? { top: '3.5rem' } : { bottom: '5.5rem' }}
	toastOptions={{
		class: density === 'compact' ? 'text-label' : 'text-body'
	}}
/>
