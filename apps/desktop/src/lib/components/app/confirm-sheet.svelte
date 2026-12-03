<script lang="ts">
	/**
	 * The gate in front of a destructive act: every path and the total, over the
	 * engine's `needsConfirm` strings. Typing is optional for callers that say so.
	 * `AlertDialog`, not `Dialog` — keep its no-outside-click close and its
	 * initial focus on Cancel.
	 */
	import {
		AlertDialog,
		AlertDialogContent,
		AlertDialogDescription,
		AlertDialogFooter,
		AlertDialogHeader,
		AlertDialogTitle
	} from '#lib/components/ui/alert-dialog/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { formatBytes, plural, truncateFront } from '#lib/util/format.ts';
	import { CONTROL } from '#lib/components/app/tokens.ts';

	let {
		open = $bindable(false),
		title,
		action,
		paths,
		count,
		bytes,
		trashDir = null,
		/** The word the person must type: the button's own word, lowercase. */
		confirmWord,
		/** False only for the duplicate move sheet when its setting is on. */
		requireTypedConfirm = true,
		/** Shown under the description when a safety step has been turned off. */
		note = null,
		busy = false,
		onconfirm,
		oncancel
	}: {
		open?: boolean;
		title: string;
				action: 'dupes.apply' | 'purge.apply' | 'pull.start' | 'trash.empty';
		paths: string[];
		count: number;
		bytes: number;
		trashDir?: string | null;
		confirmWord: string;
		requireTypedConfirm?: boolean;
		note?: string | null;
		busy?: boolean;
		onconfirm: (typed: string) => void;
		oncancel: () => void;
	} = $props();

	let typed = $state('');

	const word = $derived(confirmWord.trim().toLowerCase());
	const matches = $derived(!requireTypedConfirm || typed.trim().toLowerCase() === word);
	// `count` and `bytes` come from the engine's payload; `paths` is listed in
	// full below, so the sentence only has to carry the scale.
	const sentence = $derived(
		action === 'dupes.apply'
			? `${plural(count, 'file')} · ${formatBytes(bytes)} move to ${trashDir ?? 'the trash folder'}.`
			: action === 'trash.empty'
				? `${plural(count, 'file')} · ${formatBytes(bytes)} are deleted from the drive for good. They are already in the trash, which takes the same space as the files it holds — this is the step that actually frees it.`
				: action === 'pull.start'
					? `${plural(count, 'file')} · ${formatBytes(bytes)} are copied to the drive, verified, and then deleted from the phone. This cannot be undone — afterwards the drive holds the only copy.`
					: `${plural(count, 'file')} · ${formatBytes(bytes)} leave the phone for good. The drive copies are untouched.`
	);

	/**
	 * For a trash empty, `paths` are DAY FOLDERS and `count` is files, so the
	 * "showing N of M" line would compare two different things.
	 */
	const pathsHeading = $derived(
		action === 'trash.empty'
			? `${plural(paths.length, 'day folder')} · ${plural(count, 'file')}`
			: paths.length === count
				? 'Every path'
				: `Showing ${paths.length} of ${count}`
	);

	const whereLabel = $derived(action === 'trash.empty' ? 'Deleting from' : 'Where they go');

	function handleOpenChange(next: boolean): void {
		if (!next && !busy) oncancel();
	}

	function submit(event: SubmitEvent): void {
		event.preventDefault();
		if (!matches || busy) return;
		onconfirm(typed.trim());
	}
</script>

<AlertDialog bind:open onOpenChange={handleOpenChange}>
	<AlertDialogContent class="gap-4 rounded-surface p-6 shadow-lg sm:max-w-xl">
		<AlertDialogHeader class="gap-2">
			<AlertDialogTitle class="text-title font-medium tracking-normal text-foreground normal-case">
				{title}
			</AlertDialogTitle>
			<AlertDialogDescription class="measure text-body text-muted-foreground">
				{sentence}
			</AlertDialogDescription>
			{#if note}
				<p class="text-caption text-muted-foreground">{note}</p>
			{/if}
		</AlertDialogHeader>

		<div class="flex flex-col gap-1">
			<p class="text-label text-muted-foreground">
				{pathsHeading}
			</p>
			<ul class="max-h-[38vh] overflow-y-auto rounded-control border border-border bg-muted/40 p-2">
				{#each paths as path (path)}
					<li class="font-mono text-label break-all text-foreground" title={path}>
						{truncateFront(path, 96)}
					</li>
				{/each}
			</ul>
		</div>

		{#if trashDir}
			<p class="text-body text-muted-foreground" data-numeric>
				{whereLabel}: <span class="font-mono text-label text-foreground">{trashDir}</span>
			</p>
		{/if}

		<form class="flex flex-col gap-2" onsubmit={submit}>
			{#if requireTypedConfirm}
				<label class="flex flex-col gap-1" for="confirm-word">
					<span class="text-label text-muted-foreground">
						Type <span class="font-mono text-foreground">{word}</span> to continue
					</span>
					<Input
						id="confirm-word"
						name="confirm-word"
						class="h-8 w-48 rounded-control border border-input bg-background font-mono text-body"
						autocomplete="off"
						spellcheck="false"
						aria-invalid={typed.trim() !== '' && !matches}
						bind:value={typed}
					/>
				</label>
			{/if}

			<AlertDialogFooter class="mt-1 gap-2 sm:justify-end">
				<Button
					variant="outline"
					class={CONTROL}
					size="sm"
					disabled={busy}
					onclick={() => oncancel()}
				>
					Cancel
				</Button>
				<Button
					variant="destructive"
					class={CONTROL}
					size="sm"
					type="submit"
					disabled={!matches || busy}
				>
					{busy ? 'Working' : confirmWord}
				</Button>
			</AlertDialogFooter>
		</form>
	</AlertDialogContent>
</AlertDialog>
