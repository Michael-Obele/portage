<script lang="ts">
	/**
	 * Settings: where adb is, how the window looks, and what the screens remember.
	 * A desktop launch never reads a shell's rc file, so an SDK under `$HOME` is
	 * invisible to the engine unless named here. The other config groups live in
	 * `screens.md`; the engine already exposes every key.
	 */
	import { CONTROL, PageHeader, PROSE, SURFACE } from '#lib/components/app/index.ts';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Switch } from '#lib/components/ui/switch/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { EngineFailure } from '#lib/engine/client.ts';
	import { browserStore, resetConsent } from '#lib/components/app/pull-consent.ts';
	import { app, scalePercent, UI_SCALES, type ThemeChoice } from '#lib/state/app.svelte.ts';
	import { screens } from '#lib/state/screens.svelte.ts';
	import { cn } from '#lib/utils.ts';
	import {
		APPLIES_NEXT,
		DELETE_SOURCE_CHOICES,
		DOCTOR_FILTER_CHOICES,
		DUPE_LEVEL_CHOICES,
		DUPE_MODE_CHOICES,
		DUPE_SCOPE_CHOICES,
		isForwardPort,
		isHeadroom,
		isQuietSeconds,
		isResumeThreshold,
		JOBS_CHOICES,
		RATE_UNIT_CHOICES,
		TRANSPORT_CHOICES
	} from './settings-fields.ts';
	import { emptyFilters } from '#lib/components/app/plan-filters.ts';
	import { formatBytes, plural } from '#lib/util/format.ts';

	const JOBS_DEFAULT = 3;

	/** Set by a rejected `config.set`; the value on screen stays what the engine holds. */
	let fieldError = $state('');
	let fieldSaving = $state(false);
	const jobsValue = $derived(app.config?.jobs ?? JOBS_DEFAULT);
	const headroomValue = $derived(app.config?.space_headroom ?? 0.02);
	const quietValue = $derived(app.config?.quiet_seconds ?? 120);
	const transportValue = $derived(app.config?.transport ?? 'auto');
	const deleteSourceValue = $derived(app.config?.delete_source ?? 'after-verify');
	const resumeValue = $derived(app.config?.resume_threshold ?? 0.76);
	const forwardPortValue = $derived(app.config?.forward_port ?? 8022);

	/** The other screens' own stores, for the defaults section below. */
	const dupesScreen = screens.dupes;
	const purgeScreen = screens.purge;
	const doctorScreen = screens.doctor;
	const planScreen = screens.plan;

	let reReadingTrash = $state(false);

	/** Throw the cached trash reading away and read the drive again. */
	async function rereadTrash(): Promise<void> {
		reReadingTrash = true;
		dupesScreen.clearTrash();
		dupesScreen.trashError = null;
		try {
			const answer = await app.port.send('trash.status', {});
			const record: Record<string, unknown> = { ...answer };
			const files = typeof record['totalFiles'] === 'number' ? record['totalFiles'] : 0;
			const bytes = typeof record['totalBytes'] === 'number' ? record['totalBytes'] : 0;
			app.pushNotice(
				'info',
				`Trash re-read: ${plural(files, 'file')} · ${formatBytes(bytes)} waiting to be freed.`
			);
		} catch (error) {
			app.pushNotice(
				'warn',
				error instanceof Error && error.message !== ''
					? error.message
					: 'The trash could not be read.'
			);
		} finally {
			reReadingTrash = false;
		}
	}

	async function setField(
		key:
			| 'jobs'
			| 'verify'
			| 'transport'
			| 'delete_source'
			| 'space_headroom'
			| 'quiet_seconds'
			| 'resume_threshold'
			| 'forward_port',
		next: unknown
	): Promise<void> {
		fieldSaving = true;
		fieldError = '';
		try {
			await app.setConfig(key, next);
		} catch (error) {
			fieldError = error instanceof Error ? error.message : 'The engine did not answer.';
		} finally {
			fieldSaving = false;
		}
	}

	/** A typed value is refused here, not passed to the engine for a confusing error. */
	async function setBounded(
		key: 'space_headroom' | 'quiet_seconds' | 'resume_threshold' | 'forward_port',
		raw: string,
		valid: (value: unknown) => boolean,
		range: string
	): Promise<void> {
		const next = Number(raw);
		if (raw.trim() === '' || !valid(next)) {
			fieldError = `Enter ${range}.`;
			return;
		}
		await setField(key, next);
	}

	const THEMES: ReadonlyArray<{ value: ThemeChoice; label: string }> = [
		{ value: 'light', label: 'Light' },
		{ value: 'dark', label: 'Dark' },
		{ value: 'system', label: 'System' }
	];

	/** A segmented control's button: two choices that sit side by side. */
	const SEGMENT =
		'rounded-control border border-border px-2.5 py-1 text-label text-muted-foreground transition-colors hover:bg-muted hover:text-foreground aria-pressed:border-input aria-pressed:bg-muted aria-pressed:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-50';

	const SOURCE_WORDS: Record<string, string> = {
		config: 'from adb_path',
		path: 'on PATH',
		search: 'found by search, not on PATH',
		none: ''
	};

	/**
	 * The draft is `null` until typed, so the engine's value shows through and a late
	 * `config` frame still lands. It lives in a module store and is NOT persisted: an
	 * adb override typed a week ago should not reappear as a pending edit.
	 */
	const screen = screens.settings;
	const draft = $derived(screen.draft);
	const saving = $derived(screen.saving);
	const saveError = $derived(screen.saveError);
	const saveFix = $derived(screen.saveFix);

	const saved = $derived(app.config?.adb_path ?? '');
	const value = $derived(draft ?? saved);
	const dirty = $derived(draft !== null && draft !== saved);
	const canSave = $derived(app.config !== null && !app.usingMock);

	/** Which layer won, in the words `screens.md` asks for. */
	const originText = $derived.by(() => {
		const origin = app.origins['adb_path'] ?? 'default';
		if (origin === 'default') return 'the built-in default, which searches the usual places';
		if (origin === 'env') return 'the environment (PORTAGE_ADB_PATH)';
		return origin;
	});

	const adb = $derived.by(() => {
		const ready = app.ready;
		if (ready === null) {
			return { ok: false, text: 'Waiting for the engine.', detail: '' };
		}
		if (!ready.adbFound) {
			return {
				ok: false,
				text: 'Not found',
				detail:
					'The engine looked on PATH, at ANDROID_HOME and ANDROID_SDK_ROOT, and in the usual SDK folders under your home directory.'
			};
		}
		return {
			ok: true,
			text: ready.adbPath ?? 'found',
			detail: SOURCE_WORDS[ready.adbSource] ?? ''
		};
	});

	async function save(): Promise<void> {
		screen.saving = true;
		screen.saveError = null;
		screen.saveFix = '';
		try {
			// The engine writes its own config file; the app never touches it.
			await app.setConfig('adb_path', value.trim());
			screen.draft = null;
			// adb is resolved once per engine process, so the new path only takes
			// effect on the next one. Restart now rather than leave a field that
			// looks applied and is not.
			await app.restartEngine();
		} catch (error) {
			screen.saveError = error instanceof Error ? error.message : 'The engine did not answer.';
			screen.saveFix = error instanceof EngineFailure ? error.fix : '';
		} finally {
			screen.saving = false;
		}
	}

	async function recheck(): Promise<void> {
		// A restart swaps the child process; Save and Revert must not race it.
		screen.saving = true;
		screen.saveError = null;
		screen.saveFix = '';
		try {
			await app.restartEngine();
		} catch (error) {
			screen.saveError = error instanceof Error ? error.message : 'The engine did not answer.';
			screen.saveFix = error instanceof EngineFailure ? error.fix : '';
		} finally {
			screen.saving = false;
		}
	}

	/**
	 * The shell picks the port inside its own mount, later than this one, and the
	 * engine emits `ready` but no `config` at startup — so a direct load left the adb
	 * field disabled for good: `canSave` needs a config to compare against.
	 */
	const loaded = $derived(screen.loaded);
	$effect(() => {
		if (loaded) return;
		if (app.connection !== 'connected' && app.connection !== 'mock') return;
		screen.loaded = true;
		void app.loadConfig().catch((error: unknown) => {
			screen.saveError = error instanceof Error ? error.message : 'The engine did not answer.';
			screen.saveFix = error instanceof EngineFailure ? error.fix : '';
		});
	});
</script>

<PageHeader title="Settings" summary="Change the config without wondering which value won." />

<div class="flex max-w-3xl flex-col gap-4 px-6 pb-8">
	<section class={cn(SURFACE, 'flex flex-col gap-3 p-4')} aria-labelledby="phone-tools">
		<div class="flex flex-col gap-1">
			<h2 id="phone-tools" class="text-lead font-medium text-foreground">Phone tools</h2>
			<p class={PROSE}>
				adb is how every phone command reaches the device. Portage looks for it on PATH and in the
				usual Android SDK folders; name an exact binary here when yours lives somewhere else.
			</p>
		</div>

		<p class="flex flex-wrap items-baseline gap-x-2 gap-y-1" data-numeric>
			<span class="text-label text-muted-foreground">Resolved</span>
			<span
				class={cn('font-mono text-label', adb.ok ? 'text-state-verified' : 'text-state-failed')}
			>
				{adb.text}
			</span>
			{#if adb.detail}
				<span class="text-caption text-muted-foreground">{adb.detail}</span>
			{/if}
		</p>

		<div class="flex flex-col gap-1.5">
			<Label
				for="adb-path"
				class="text-label font-medium tracking-normal text-foreground normal-case"
			>
				adb location
			</Label>
			<Input
				id="adb-path"
				class="h-8 rounded-control border border-input bg-background px-2 font-mono text-label md:text-label"
				placeholder="Leave empty to search PATH and the SDK folders"
				bind:value={() => value, (next) => (screen.draft = next)}
				disabled={!canSave || saving}
				spellcheck={false}
				autocomplete="off"
			/>
			<p class="text-caption text-muted-foreground">
				Currently {originText}.
			</p>
		</div>

		{#if saveError}
			<p class="text-body text-state-failed">{saveError}</p>
			{#if saveFix}
				<p class={PROSE}>{saveFix}</p>
			{/if}
		{:else if dirty}
			<p class="text-caption text-muted-foreground">
				Unsaved. Saving writes the value and restarts the engine so it takes effect.
			</p>
		{/if}

		<div class="flex flex-wrap items-center gap-2">
			<Button
				class={CONTROL}
				size="sm"
				disabled={!dirty || saving || !canSave}
				onclick={() => void save()}
			>
				{saving ? 'Saving' : 'Save'}
			</Button>
			<Button
				variant="ghost"
				class={CONTROL}
				size="sm"
				disabled={!dirty || saving}
				onclick={() => (screen.draft = null)}
			>
				Revert
			</Button>
			<Button
				variant="outline"
				class={CONTROL}
				size="sm"
				disabled={saving}
				onclick={() => void recheck()}
			>
				Check again
			</Button>
			{#if app.userConfigPath}
				<span class="text-caption text-muted-foreground">
					Stored in <span class="font-mono">{app.userConfigPath}</span>
				</span>
			{/if}
		</div>
	</section>

	<section class={cn(SURFACE, 'flex flex-col gap-3 p-4')} aria-labelledby="confirmations">
		<div class="flex flex-col gap-1">
			<h2 id="confirmations" class="text-lead font-medium text-foreground">Confirmations</h2>
			<p class={PROSE}>
				Moving a duplicate from the banner asks you to type <span class="font-mono">move</span>.
				Turn this on to skip that step; the sheet still lists every file and where it goes.
			</p>
		</div>

		<div class="flex items-center gap-3">
			<Switch
				id="skip-move-confirm"
				checked={app.skipMoveConfirm}
				onCheckedChange={(next) => app.setSkipMoveConfirm(next)}
			/>
			<Label
				for="skip-move-confirm"
				class="text-label font-medium tracking-normal text-foreground normal-case"
			>
				Skip typing move
			</Label>
		</div>
		<p class="text-caption text-muted-foreground">
			Only the duplicate move sheet. Emptying the trash, purging the phone and pulling still ask
			for their word. Stored on this machine, off by default.
		</p>

		<div class="flex flex-col gap-1.5">
			<span class="text-label font-medium text-foreground">First pull warning</span>
			<p class="text-caption text-muted-foreground">
				The full delete warning is shown once. Reset it to read it again before the next pull.
			</p>
			<Button
				variant="outline"
				class={CONTROL}
				size="sm"
				onclick={() => {
					resetConsent(browserStore());
					app.pushNotice('info', 'The first-pull warning will be shown again.');
				}}
			>
				Reset pull acknowledgement
			</Button>
		</div>
	</section>

	<section class={cn(SURFACE, 'flex flex-col gap-3 p-4')} aria-labelledby="transfer-settings">
		<div class="flex flex-col gap-1">
			<h2 id="transfer-settings" class="text-lead font-medium text-foreground">Transfer</h2>
			<p class={PROSE}>{APPLIES_NEXT}</p>
		</div>

		<div class="flex flex-col gap-1.5">
			<span id="jobs-label" class="text-label font-medium text-foreground">Parallel copies</span>
			<div role="group" aria-labelledby="jobs-label" class="flex flex-wrap gap-1">
				{#each JOBS_CHOICES as count (count)}
					<button
						type="button"
						aria-pressed={jobsValue === count}
						class={SEGMENT}
						disabled={!canSave || fieldSaving}
						onclick={() => void setField('jobs', count)}
					>
						{count}
					</button>
				{/each}
			</div>
			<p class="text-caption text-muted-foreground">
				Files copied at once. 1 to 8. The default is {JOBS_DEFAULT}.
			</p>
		</div>

		<div class="flex flex-col gap-1.5">
			<span class="text-label font-medium text-foreground">Verify</span>
			<p class="text-caption text-muted-foreground">
				Every copy is hashed byte for byte on both ends before the phone copy is touched. There is
				no weaker mode to choose.
			</p>
		</div>

		<div class="flex flex-col gap-1.5">
			<span id="transport-label" class="text-label font-medium text-foreground">Transport</span>
			<div role="group" aria-labelledby="transport-label" class="flex flex-wrap gap-1">
				{#each TRANSPORT_CHOICES as choice (choice.value)}
					<button
						type="button"
						aria-pressed={transportValue === choice.value}
						class={SEGMENT}
						disabled={!canSave || fieldSaving}
						onclick={() => void setField('transport', choice.value)}
					>
						{choice.label}
					</button>
				{/each}
			</div>
			<p class="text-caption text-muted-foreground">
				{TRANSPORT_CHOICES.find((c) => c.value === transportValue)?.note ?? ''} The default is Auto.
			</p>
		</div>

		<div class="flex flex-col gap-1.5">
			<span id="delete-source-label" class="text-label font-medium text-foreground"
				>Phone copy after a pull</span
			>
			<div role="group" aria-labelledby="delete-source-label" class="flex flex-wrap gap-1">
				{#each DELETE_SOURCE_CHOICES as choice (choice.value)}
					<button
						type="button"
						aria-pressed={deleteSourceValue === choice.value}
						class={SEGMENT}
						disabled={!canSave || fieldSaving}
						onclick={() => void setField('delete_source', choice.value)}
					>
						{choice.label}
					</button>
				{/each}
			</div>
			<p class="text-caption text-muted-foreground">
				{DELETE_SOURCE_CHOICES.find((c) => c.value === deleteSourceValue)?.note ?? ''} The default
				is After verify.
			</p>
		</div>

		{#if fieldError}
			<p class="text-body text-state-failed" role="alert">{fieldError}</p>
		{/if}
	</section>

	<section class={cn(SURFACE, 'flex flex-col gap-3 p-4')} aria-labelledby="advanced">
		<div class="flex flex-col gap-1">
			<h2 id="advanced" class="text-lead font-medium text-foreground">Advanced</h2>
			<p class={PROSE}>{APPLIES_NEXT} Both values are checked before the engine sees them.</p>
		</div>

		<div class="flex flex-col gap-1.5">
			<Label
				for="space-headroom"
				class="text-label font-medium tracking-normal text-foreground normal-case"
			>
				Free-space reserve
			</Label>
			<Input
				id="space-headroom"
				type="number"
				min="0"
				max="0.9"
				step="0.01"
				value={headroomValue}
				class="h-8 w-32 rounded-control border border-input bg-background px-2 font-mono text-label tabular-nums"
				disabled={!canSave || fieldSaving}
				onchange={(event) =>
					void setBounded(
						'space_headroom',
						event.currentTarget.value,
						isHeadroom,
						'a fraction from 0 to 0.9'
					)}
			/>
			<p class="text-caption text-muted-foreground" data-numeric>
				Fraction of the drive kept free before a pull is refused. 0 to 0.9; the default is 0.02.
			</p>
		</div>

		<div class="flex flex-col gap-1.5">
			<Label
				for="quiet-seconds"
				class="text-label font-medium tracking-normal text-foreground normal-case"
			>
				Quiet period
			</Label>
			<Input
				id="quiet-seconds"
				type="number"
				min="0"
				step="1"
				value={quietValue}
				class="h-8 w-32 rounded-control border border-input bg-background px-2 font-mono text-label tabular-nums"
				disabled={!canSave || fieldSaving}
				onchange={(event) =>
					void setBounded(
						'quiet_seconds',
						event.currentTarget.value,
						isQuietSeconds,
						'a whole number of seconds, 0 or more'
					)}
			/>
			<p class="text-caption text-muted-foreground" data-numeric>
				Seconds a phone file must stay untouched before it is treated as downloaded. The default
				is 120.
			</p>
		</div>

		<div class="flex flex-col gap-1.5">
			<Label
				for="resume-threshold"
				class="text-label font-medium tracking-normal text-foreground normal-case"
			>
				Resume threshold
			</Label>
			<Input
				id="resume-threshold"
				type="number"
				min="0"
				max="1"
				step="0.01"
				value={resumeValue}
				class="h-8 w-32 rounded-control border border-input bg-background px-2 font-mono text-label tabular-nums"
				disabled={!canSave || fieldSaving}
				onchange={(event) =>
					void setBounded(
						'resume_threshold',
						event.currentTarget.value,
						isResumeThreshold,
						'a fraction from 0 to 1'
					)}
			/>
			<p class="text-caption text-muted-foreground" data-numeric>
				How much of a file must already be on the drive before a pull resumes it instead of
				starting again. 0 to 1; the default is 0.76.
			</p>
		</div>

		<div class="flex flex-col gap-1.5">
			<Label
				for="forward-port"
				class="text-label font-medium tracking-normal text-foreground normal-case"
			>
				Forward port
			</Label>
			<Input
				id="forward-port"
				type="number"
				min="1024"
				max="65535"
				step="1"
				value={forwardPortValue}
				class="h-8 w-32 rounded-control border border-input bg-background px-2 font-mono text-label tabular-nums"
				disabled={!canSave || fieldSaving}
				onchange={(event) =>
					void setBounded(
						'forward_port',
						event.currentTarget.value,
						isForwardPort,
						'a port number from 1024 to 65535'
					)}
			/>
			<p class="text-caption text-muted-foreground" data-numeric>
				The local port used to forward the phone connection for the rsync transport. 1024 to
				65535; the default is 8022.
			</p>
		</div>

		{#if fieldError}
			<p class="text-body text-state-failed" role="alert">{fieldError}</p>
		{/if}
	</section>

	<section class={cn(SURFACE, 'flex flex-col gap-3 p-4')} aria-labelledby="readings">
		<div class="flex flex-col gap-1">
			<h2 id="readings" class="text-lead font-medium text-foreground">Readings & defaults</h2>
			<p class={PROSE}>
				What the screens remember between visits, and the one reading worth clearing by hand.
			</p>
		</div>

		<div class="flex flex-col gap-1.5">
			<span class="text-label font-medium text-foreground">Trash reading</span>
			<p class="text-caption text-muted-foreground">
				The engine keeps a trash reading for 10 minutes, then refuses to empty from it. The
				Duplicates screen re-reads on its own when one expires; this throws the cached copy away
				and reads the drive now.
			</p>
			<div>
				<Button
					variant="outline"
					class={CONTROL}
					size="sm"
					disabled={reReadingTrash ||
						(app.connection !== 'connected' && app.connection !== 'mock')}
					onclick={() => void rereadTrash()}
				>
					{reReadingTrash ? 'Re-reading' : 'Clear cached trash reading and re-read'}
				</Button>
			</div>
		</div>

		<div class="flex flex-col gap-1.5">
			<span id="dupes-scope-label" class="text-label font-medium text-foreground"
				>Duplicate scan scope</span
			>
			<div role="group" aria-labelledby="dupes-scope-label" class="flex flex-wrap gap-1">
				{#each DUPE_SCOPE_CHOICES as choice (choice.value)}
					<button
						type="button"
						aria-pressed={dupesScreen.scope === choice.value}
						class={SEGMENT}
						onclick={() => dupesScreen.setScope(choice.value)}
					>
						{choice.label}
					</button>
				{/each}
			</div>
		</div>

		<div class="flex flex-col gap-1.5">
			<span id="dupes-mode-label" class="text-label font-medium text-foreground"
				>Duplicate scan compares</span
			>
			<div role="group" aria-labelledby="dupes-mode-label" class="flex flex-wrap gap-1">
				{#each DUPE_MODE_CHOICES as choice (choice.value)}
					<button
						type="button"
						aria-pressed={dupesScreen.mode === choice.value}
						class={SEGMENT}
						onclick={() => dupesScreen.setMode(choice.value)}
					>
						{choice.label}
					</button>
				{/each}
			</div>
			<p class="text-caption text-muted-foreground">
				{DUPE_MODE_CHOICES.find((c) => c.value === dupesScreen.mode)?.note ?? ''}
			</p>
		</div>

		<div class="flex flex-col gap-1.5">
			<span id="dupes-level-label" class="text-label font-medium text-foreground"
				>Name similarity</span
			>
			<div role="group" aria-labelledby="dupes-level-label" class="flex flex-wrap gap-1">
				{#each DUPE_LEVEL_CHOICES as choice (choice.value)}
					<button
						type="button"
						aria-pressed={dupesScreen.level === choice.value}
						class={SEGMENT}
						onclick={() => dupesScreen.setLevel(choice.value)}
					>
						{choice.label}
					</button>
				{/each}
			</div>
			<p class="text-caption text-muted-foreground">
				Changing the scope, comparison or name bar throws away the report on screen, because it
				answers a different question.
			</p>
		</div>

		<div class="flex flex-col gap-1.5">
			<span class="text-label font-medium text-foreground">Scan folders</span>
			<p class="text-caption text-muted-foreground">
				{plural(dupesScreen.folders.length, 'folder')} remembered from the Duplicates screen.
			</p>
			<div>
				<Button
					variant="outline"
					class={CONTROL}
					size="sm"
					disabled={dupesScreen.folders.length === 0}
					onclick={() => {
						dupesScreen.setFolders([]);
						app.pushNotice('info', 'The remembered scan folders were cleared.');
					}}
				>
					Clear remembered scan folders
				</Button>
			</div>
		</div>

		<div class="flex flex-col gap-1.5">
			<div class="flex items-center gap-3">
				<Switch
					id="purge-reread"
					checked={purgeScreen.reRead}
					onCheckedChange={(next) => purgeScreen.setReRead(next)}
				/>
				<Label
					for="purge-reread"
					class="text-label font-medium tracking-normal text-foreground normal-case"
				>
					Purge re-reads both ends
				</Label>
			</div>
			<p class="text-caption text-muted-foreground">
				By default Purge trusts the check recorded when each file was copied. Turn this on to
				re-read both copies before anything is offered for deletion. Slower, stronger.
			</p>
		</div>

		<div class="flex flex-col gap-1.5">
			<span id="doctor-filter-label" class="text-label font-medium text-foreground"
				>Doctor shows</span
			>
			<div role="group" aria-labelledby="doctor-filter-label" class="flex flex-wrap gap-1">
				{#each DOCTOR_FILTER_CHOICES as choice (choice.value)}
					<button
						type="button"
						aria-pressed={doctorScreen.filter === choice.value}
						class={SEGMENT}
						onclick={() => doctorScreen.setFilter(choice.value)}
					>
						{choice.label}
					</button>
				{/each}
			</div>
		</div>

		<div class="flex flex-col gap-1.5">
			<span class="text-label font-medium text-foreground">Plan filters</span>
			<p class="text-caption text-muted-foreground">
				Device, search text and age remembered from the Plan screen.
			</p>
			<div>
				<Button
					variant="outline"
					class={CONTROL}
					size="sm"
					onclick={() => {
						planScreen.setFilters(emptyFilters());
						planScreen.showDraft = '';
						app.pushNotice('info', 'Plan filters reset.');
					}}
				>
					Reset Plan filters
				</Button>
			</div>
		</div>
	</section>

	<section class={cn(SURFACE, 'flex flex-col gap-3 p-4')} aria-labelledby="appearance">
		<div class="flex flex-col gap-1">
			<h2 id="appearance" class="text-lead font-medium text-foreground">Appearance</h2>
			<p class={PROSE}>
				These belong to this window, not to a drive, so they stay on this machine whatever you
				plug in.
			</p>
		</div>

		<div class="flex flex-col gap-1.5">
			<span class="text-label font-medium text-foreground">Theme</span>
			<div role="group" aria-label="Theme" class="flex flex-wrap gap-1">
				{#each THEMES as option (option.value)}
					<button
						type="button"
						aria-pressed={app.theme === option.value}
						class={SEGMENT}
						onclick={() => app.setTheme(option.value)}
					>
						{option.label}
					</button>
				{/each}
			</div>
		</div>

		<div class="flex flex-col gap-1.5">
			<span class="text-label font-medium text-foreground">UI size</span>
			<div role="group" aria-label="UI size" class="flex flex-wrap gap-1">
				{#each UI_SCALES as scale (scale)}
					<button
						type="button"
						aria-pressed={app.uiScale === scale}
						class={SEGMENT}
						onclick={() => app.setUiScale(scale)}
					>
						{scalePercent(scale)}
					</button>
				{/each}
			</div>
			<p class="text-caption text-muted-foreground">
				Every text size, row height and space in the app scales together. Ctrl and plus or minus
				steps through these; Ctrl and 0 goes back to 100 %.
			</p>
		</div>

		<div class="flex flex-col gap-1.5">
			<span class="text-label font-medium text-foreground">Rate units</span>
			<div role="group" aria-label="Rate units" class="flex flex-wrap gap-1">
				{#each RATE_UNIT_CHOICES as choice (choice.value)}
					<button
						type="button"
						aria-pressed={app.rateUnit === choice.value}
						class={SEGMENT}
						onclick={() => app.setRateUnit(choice.value)}
					>
						{choice.label}
					</button>
				{/each}
			</div>
			<p class="text-caption text-muted-foreground">
				{RATE_UNIT_CHOICES.find((choice) => choice.value === app.rateUnit)?.note ?? ''}
				Used wherever a speed is shown: the transfer chart, its table and the summary.
			</p>
		</div>

		<div class="rounded-control border border-border bg-muted px-3 py-2">
			<p class="text-body text-foreground">
				The quick brown fox jumps over the lazy dog while a transfer runs.
			</p>
			<p class="font-mono text-caption text-muted-foreground" data-numeric>
				13 px body, 11 px caption, 32 px rows at 100 %
			</p>
		</div>
	</section>
</div>
