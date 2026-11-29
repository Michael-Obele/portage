<script lang="ts">
	/**
	 * One block per duplicate group: the tier, the engine's own reason, and the
	 * copies as rows.
	 *
	 * The reason sentence is printed VERBATIM. It is the only place that says
	 * *why* two files were put together ("byte-identical: same size and same
	 * sha256 over the whole file" versus "same episode, different release"), and
	 * paraphrasing it would turn an engine verdict into app copy.
	 *
	 * A keeper is marked with a chip that carries a word, not a colour: delete
	 * the palette and the row still says "kept".
	 */
	import { Button } from '#lib/components/ui/button/index.js';
	import { Checkbox } from '#lib/components/ui/checkbox/index.js';
	import { formatBytes, plural } from '#lib/util/format.ts';
	import { groupKeys, groupSelectionState, memberTone } from '#lib/components/app/dupes-view.ts';
	import type { WireDupeGroup } from '#lib/engine/protocol.ts';
	import StateChip from '#lib/components/app/state-chip.svelte';
	import { CONTROL } from '#lib/components/app/tokens.ts';

	let {
		groups,
		selection,
		ontoggle,
		onselectgroup,
		oncleargroup,
		onreveal
	}: {
		groups: WireDupeGroup[];
		selection: ReadonlySet<string>;
		ontoggle: (key: string) => void;
		onselectgroup: (keys: string[]) => void;
		oncleargroup: (keys: string[]) => void;
		/** Show a file in its folder, so a person can look before deleting. */
		onreveal?: (path: string) => void;
	} = $props();

	/**
	 * Rows rendered per group. A group is usually two or three copies, but one
	 * folder of near-identical files can produce hundreds, and every row mounts a
	 * checkbox. The rest are still selectable with "Select all"; only the ROWS are
	 * limited, and the caption says how many are hidden.
	 */
	const MEMBER_LIMIT = 40;

	/**
	 * The tier in words. `Tier 3` alone says nothing, and a name match is a
	 * different kind of evidence from a hash, so it must read differently.
	 */
	function tierName(tier: 1 | 2 | 3): string {
		return tier === 1 ? 'byte-identical' : tier === 2 ? 'same episode' : 'name match';
	}

	/**
	 * Folder and filename, separately.
	 *
	 * The FOLDER is the thing being compared: two copies of one file differ in
	 * where they live, and a single truncated line ends up hiding exactly that.
	 */
	function splitPath(relative: string): { folder: string; name: string } {
		const at = relative.lastIndexOf('/');
		return at < 0
			? { folder: '', name: relative }
			: { folder: relative.slice(0, at), name: relative.slice(at + 1) };
	}
</script>

<div class="flex flex-col gap-6">
	{#each groups as group (group.id)}
		{@const state = groupSelectionState(group, selection)}
		<section class="flex flex-col gap-2">
			<div class="flex flex-wrap items-center gap-x-3 gap-y-1">
				<h2 class="min-w-0 truncate text-lead font-medium text-foreground">
					{group.label ?? `${tierName(group.tier)}, group ${group.id}`}
				</h2>
				{#if group.label !== null}
					<span class="text-label text-muted-foreground">{tierName(group.tier)}</span>
				{/if}
				<span class="text-label text-muted-foreground" data-numeric>
					{plural(group.members.length, 'file')} · {formatBytes(group.reclaimableBytes)} reclaimable
				</span>
				<div class="ms-auto flex items-center gap-1">
					<Button
						class={CONTROL}
						variant="outline"
						size="xs"
						disabled={state === 'all'}
						onclick={() => onselectgroup(groupKeys(group))}
					>
						Select all
					</Button>
					<Button
						class={CONTROL}
						variant="outline"
						size="xs"
						disabled={state === 'none'}
						onclick={() => oncleargroup(groupKeys(group))}
					>
						Clear
					</Button>
				</div>
			</div>

			<p class="measure text-label text-muted-foreground">{group.reason}</p>

			<ul class="divide-y divide-border rounded-surface border border-border">
				{#each group.members.slice(0, MEMBER_LIMIT) as member (member.key)}
					{@const tone = memberTone(member)}
					{@const parts = splitPath(member.relative)}
					<li class="flex items-center gap-3 px-3 py-2">
						<Checkbox
							checked={selection.has(member.key)}
							onCheckedChange={() => ontoggle(member.key)}
							aria-label={`Select ${member.relative} for the trash`}
						/>
						<div class="flex min-w-0 flex-1 flex-col">
							{#if parts.folder !== ''}
								<span class="font-mono text-caption break-all text-muted-foreground" title={member.path}>
									{parts.folder}/
								</span>
							{/if}
							<span class="font-mono text-label break-all text-foreground" title={member.path}>
								{parts.name}
							</span>
							<span class="sr-only">{member.path}</span>
							{#if member.suspicious !== null || member.scoreReason !== null || member.score !== null}
								<span class="text-caption text-muted-foreground">
									{#if member.suspicious !== null}
										<span>flagged {member.suspicious}</span>
									{/if}
									{#if member.score !== null}
										<span>{member.suspicious !== null ? ' · ' : ''}{member.score}</span>
									{/if}
									{#if member.scoreReason !== null}
										<span
											>{member.suspicious !== null || member.score !== null
												? ' · '
												: ''}{member.scoreReason}</span
										>
									{/if}
								</span>
							{/if}
						</div>
						<StateChip state={tone} />
						<span class="shrink-0 font-mono text-label text-muted-foreground tabular-nums">
							{formatBytes(member.size)}
						</span>
						{#if onreveal}
							<Button
								class={CONTROL}
								variant="outline"
								size="xs"
								title={`Open the folder holding ${member.path}`}
								onclick={() => onreveal?.(member.path)}
							>
								Open folder
							</Button>
						{/if}
					</li>
				{/each}
			</ul>
			{#if group.members.length > MEMBER_LIMIT}
				<p class="text-caption text-muted-foreground" data-numeric>
					Showing the first {MEMBER_LIMIT} of {plural(group.members.length, 'copy', 'copies')}. Select
					all still covers every one.
				</p>
			{/if}
		</section>
	{/each}
</div>
