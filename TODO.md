# Portage — master TODO & status

**The one file to tick off.** Everything else in `docs/` is the _spec_; this is the _state_.
Seeded 2026-10-04 from a full pass over `docs/`, the source tree, and the
`portage-tui-dedupe-2026-10-04` build session.

Back to [README](./README.md) · Spec: [docs/](./docs/README.md) · Milestones: [docs/milestones.md](./docs/milestones.md) · TUI gates: [docs/tui-impl/06-acceptance.md](./docs/tui-impl/06-acceptance.md)

---

## How to use this file

- Tick `[x]` when the _Done when_ condition is actually met — not when the code exists.
- **A gate that was not run is a failed gate.** If you cannot run it, leave it `[~]` or `[!]` and write why.
- Add new items under the right milestone. Keep the snapshot table honest — update it when you close a milestone.
- Line references below (`src/…:NNN`) are a starting point; they drift.

### Legend

| Mark  | Means                                                                                           |
| ----- | ----------------------------------------------------------------------------------------------- |
| `[x]` | **Done** — built _and_ verified (test, or a real run whose output was seen)                     |
| `[~]` | **Built, not proven** — code exists, the gate/acceptance was never actually exercised           |
| `[ ]` | **Not done**                                                                                    |
| `[!]` | **Blocked** — needs real hardware (phone/drive/TTY) or needs Michael (sudo, a tap on the phone) |
| `—`   | Not applicable / superseded                                                                     |

---

## Scope — 2026-11-17: the app and apull.sh only

The CLI (`src/cli/`) and the terminal UI (`src/tui/`) were **removed**. There is
one product surface — the desktop app — plus `scripts/apull.sh` for a bare pull.
Windows is built in CI (NSIS `*-setup.exe`) but has no real phone/drive journey yet; Apple remains unstarted.

What survived the removal because the wire needs it, moved under `src/serve/`:
the run view model (`view.svelte.ts`), the transfer sink, the run loop, the
doctor checks and the journal-export handler. Milestones below that reference
`src/cli/index.ts`, `src/tui/*` or `@opentui/core` are **superseded** — they
describe a surface that no longer exists, and their tests were deleted with it.

## Snapshot — 2026-11-17 (desktop reclaim + Rust scanner; counts from the latest full run)

| Thing | State |
| ----- | ----- |
| Tests | **800 pass / 1 skip / 0 fail** (`bun run test`) · desktop **266 pass / 0 fail** · crate **31 pass** (`cargo test`) |
| Typecheck | **clean** — now includes `scripts/**` (`tsc --noEmit`) |
| Build | `bun run build` → `dist/portage` **renders**; `bun run build:scanner` → `dist/portage-scan` |
| UI journey | `bun run ui:sweep` drives the built SPA in headless Chrome, including Duplicates search, filters, paging, stale reports and unreadable trash. Wired into CI. Fixture engine, real screens |
| Scans | **Rust**: 4.1 s over the 2 TB archive vs 175 s for the JS walker (measured 2026-11-17, `crates/portage-scan`) |
| Reclaim | `[x]` move to trash; empty only for files with an in-memory move record and a live survivor on disk. No partial deletes. Older trash after a restart or past the 200-move cap needs a manual cleanup |

**Closed this pass**

- `[x]` **Duplicate scans no longer hash by default.** `dupes.scan` takes `mode` (name-and-size / name / identical) and `similarity` (exact…loose). Real drive: 35,057 files, 5,262 groups, **6.6 s** total, no file content read.
- `[x]` **A real cancel.** `dupes.scan` is start-like (answers at once, work in `src/serve/scan.ts`) and `dupes.cancel` kills the walker; the loop keeps reading. Verified live: the report stayed on screen and the band said the scan was stopped.
- `[x]` **Rescan is cheap.** The walk is cached and reused on a repeat press or a mode/similarity change (`walkCached` + "Re-read drive"); invalidated after a move or a copy. A move in `identical` mode marks the report stale and waits for a manual scan; name modes scan again for you.
- `[x]` **Optimistic UI removed:** the Scan button is disabled until a folder is chosen, and folders are picked with the system dialog, not inferred from config.
- `[x]` **Report paging:** 5,262 groups / 15,848 rows froze WebKitGTK; the screen now renders 50 groups and 40 rows per group. Search, tier and sort run before paging; the footer counts selected files in groups the view hides.
- `[x]` Move-to-trash verified on the real drive with a controlled folder: sheet named the day folder, 1 moved / 0 refused, sha256 in the trash equals the source, a second apply was refused "would remove the last copy".
- `[x]` **Undo.** `trash.restore` (engine-owned keys, no paths) puts a moved file back; the trash panel lists recent moves with Restore and Restore all. Verified live: moved `note.bin` through the app, restored it, sha256 unchanged, trash copy gone. It refuses rather than overwrite, and refuses a trash file whose size is not the one that moved. Move records carry survivor proof; `trash.empty` re-checks the surviving copy on disk before deleting.

- `[x]` Reclaiming space on the archive drive **without a phone**: Duplicates → "In the trash" → empty (all / one day / loose files), typed-word gate, move-record and survivor gate. Nothing is deleted if any entry lacks a record and a live survivor. After a restart or past the 200-move cap, older trash is refused and must be emptied by hand from `<dest_root>/.portage/trash/<date>/`.
- `[x]` Scans walk by relative descent in Rust (`crates/portage-scan`), with a fallback that says when it ran.
- `[x]` **Finding groups.** `/duplicates` searches names, reasons and paths, filters by tier, sorts by size, name or tier, and offers filtered select and clear. Name groups are leads, never pre-ticked. A spent fuzzy budget leaves a standing caution; stats say "compared" for what the engine counted.
- `[x]` `statSafe` fixed: `Bun.file().exists()` is false for directories, so `isDirectory()` was false for **every** directory and Doctor called a present destination missing.
- `[x]` Doctor survives a phone-less machine (adb missing = warn, not exit 2) and reports scanner / walk / trash / deep-path / unreadable checks.
- `[x]` Trash folders are named by the **local** day (`localDayKey`), not the UTC one; `portage` writes and the app reads the same key.
- `[x]` `dupes.apply` re-checks survivors **on disk** and re-stats each source immediately before the move, refusing a changed size. Selection is by engine-issued key, never by path. A second apply on one scan could move the last surviving copy (`docs/dedupe.md` §6 rule 5).
- `[x]` `#lib` subpath imports in both packages (553 specifiers over 98 files); root `package.json` `imports` + desktop `imports`/`paths`.
- `[x]` Relative time via `Intl.RelativeTimeFormat` ("5 minutes ago", "yesterday"), day ages in the trash panel, "Time left" on the transfer hero, `Intl.NumberFormat` grouping.

**Still open**

- `[!]` Windows NSIS installer builds and smoke-checks, but directory fsync fails with EPERM there; pull/verify/reclaim are blocked until that gate is solved.
- `[!]` Windows CI runs compile gates and real-sidecar smoke checks, not the engine fixture suite — those tests assert POSIX paths and `df` output. The scanner's deep-chain test is Unix-only (`MAX_PATH`). Linux runs the full suite.
- `[~]` Real-drive whole-drive **scan** is proven (35,057 files in 6.6 s). Still open: whole-drive → move → empty → `df` delta, because of the `dest_root` limit below.
- `[x]` Real Tauri window driven: `driver_session` + `webview_*` worked once the debug shell was rebuilt with `TAURI_CONFIG` disabling the CSP (an async launch of the built binary needed that; `--config` alone did not).
- `[ ]` **A duplicate outside `dest_root` cannot be moved.** A whole-drive scan of the mount lists groups `applySelection` refuses ("outside dest_root"). Widening the gate to the mount is a security-posture decision.
- `[~]` **Undo records persist, capped at 200.** Move records also persist to `<dest_root>/.portage/trash-moves.json`, so a restart keeps them (`trash.restore` verified on the drive). Past the cap, or for trash moved before persistence existed, there is no record: `trash.empty`'s forget option deletes those files only when a same-size copy with the same name still sits on the drive.
- `[ ]` `portage trash` does not exist. The CLI's `dupes` output no longer names it, but there is no CLI/TUI path to empty the trash — reclaim is desktop-only today.
- `[ ]` Purge happy path needs a phone; only refusals are covered by tests.
- `[ ]` No benchmark artefact for the 4.1 s / 175 s walk claims; `doctor --bench` does not measure a walk. Stat and flush latency now has the E1 record `bench/results/2026-11-26-e1-flush.json`, but it says nothing about walks.

---

## Snapshot — 2026-10-04

| Thing            | State                                                                                                                                                                                                                                                  |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Tests            | **101 pass / 0 fail** (`bun run test`)                                                                                                                                                                                                                 |
| Typecheck        | **clean** (`tsc --noEmit`)                                                                                                                                                                                                                             |
| Build            | `bun run build` → `dist/portage`, ~96–100 MB, **renders**                                                                                                                                                                                              |
| Engine files     | `src/xfer src/index src/plan src/scan` **untouched** by the TUI/dedupe work (gate F3)                                                                                                                                                                  |
| Git              | ⚠️ **everything from the TUI + dedupe work is UNCOMMITTED** (untracked `src/tui/`, `src/dedupe/`, `scripts/*`, `bunfig.toml`, 2 test files; modified `package.json`, `src/cli/index.ts`, `src/util/hash.ts`, `tsconfig.json`, `README.md`, `bun.lock`) |
| CLI surface      | 11 commands: `doctor` `devices` `scan` `plan` `pull` `tui` `status` `dupes` `purge` `config` `db`                                                                                                                                                      |
| TUI              | built (7-step spec complete incl. dedupe screen); 5 of 30 acceptance gates unproven                                                                                                                                                                    |
| Dedupe           | engine built (tier 1 + tier 2), report + review + `--apply` to trash; **journalling not written**                                                                                                                                                      |
| Not built at all | `portage retry`, `portage verify`, `portage trash`, `--organize`, Tier-2 transfer pre-check, `archive.anime_key`                                                                                                                                       |

### The engine has no user-facing commands

The product is the desktop app plus `scripts/apull.sh`. `dist/portage` is the
sidecar the app spawns; it speaks a JSON line protocol on stdin/stdout and does
nothing else. Settings live in the config file (the app's Settings screen writes
it), not in flags.


## ⏭️ Do these next (short list)

1. ~~Commit the TUI + dedupe work~~ — **done** (`0a0815a`, 31 files, author + committer Michael's own, no AI attribution).
2. **Build the Setup & Scope work** — see §"In flight" below. This is what makes `tui` usable at all.
3. **Run the TUI by hand in a real terminal** → closes gates **C4** (`Ctrl-C` exits 5) and **E5** (resize) — do it after Plan 1 Task 7, so it no longer exits `2`.
4. **Diff the live screen against `--json`** for one run → closes gate **B1** (JSON parity).
5. **`portage retry`** and **`portage trash`** — see Plan 3.

---

## 🚧 In flight — Setup & Scope (designed 2026-10-04)

**Why:** `./dist/portage tui` exits **2** on a fresh machine. Portage knows how to *use* a
destination and a device but has no way to *find or choose* either — every path is
hand-typed, and when one is missing the TUI dies with a raw exit code instead of helping.

| Missing | Today |
| --- | --- |
| See connected drives | nothing enumerates volumes — no `lsblk`/`blkid` anywhere in `src/` |
| Pick a destination | `portage config set dest_root …`, typed blind |
| Pick a device | know the `sha1(serial)`, or guess a model substring |
| Scope a dedupe run | roots = `config.roots` + `dest_root`, hand-written |
| Drive config | `<dest_root>/.portage/config.toml` is read but nothing writes it |
| First run | `tui` mounts, then exits `2` |

**Design:** [`docs/plans/2026-10-04-setup-and-scope-design.md`](./docs/plans/2026-10-04-setup-and-scope-design.md)
**Split:** three plans, one per subsystem — each ships working software on its own.

| Plan | Subsystem | Plan doc | State |
| --- | --- | --- | --- |
| **1** | Discovery + Setup (`portage drives`, `portage setup`, TUI Setup screen, no more exit 2) | [`…-01-discovery-and-setup-plan.md`](./docs/plans/2026-10-04-01-discovery-and-setup-plan.md) | **not started** |
| **2** | Dedupe scope (`dupes --in`, `scopeGroups`, picker reuse) | *to write* | not started |
| **3** | `retry` · `trash` · `verify` · pull-time `--organize` | *to write* | not started |

### Plan 1 — tasks

- [x] 1. Parse `lsblk --json` and drop the junk → `src/device/volumes.ts` (`47b7935`)
- [x] 2. Enrich volumes: driver, free space, `isPortageDrive` (`bd56c35` + `9e0bcba` + `3cb24c9`)
- [ ] 3. `portage drives`
- [ ] 4. `src/config/setup.ts` — the planner + writer
- [ ] 5. `portage setup`
- [ ] 6. `src/tui/screens/setup.ts` — the picker
- [ ] 7. Dashboard renders a "not set up" state instead of exiting `2`

**Decisions locked:** staged dedupe matching (name+size now, hash on demand) · `--organize` is
pull-time only, never renaming what is already on the drive · the drive config lives at
`<dest_root>/.portage/config.toml`, because that is where `config/load.ts:166` looks.

**Note:** `docs/` is gitignored (`.gitignore:1`) and `origin` is a public repo, so the design
and plan docs are deliberately **not tracked**. `TODO.md` (this file, at the repo root) is the
tracked status surface.

---

## 1. Milestones (docs/milestones.md)

### M0 — Recon and the spike gate

| #         | Task                                         | State | Evidence / note                                                                                                                                  |
| --------- | -------------------------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| M0-1      | Drive: fs, driver, mount options, free space | `[x]` | NTFS, recorded in `docs/decisions.md` (482 GB free, 75 % used)                                                                                   |
| M0-2      | `lsusb -t` link speed, drive **and** phone   | `[~]` | Measured at **480 Mbit**; C→C cable + USB 3 port **not yet tried**                                                                               |
| M0-3      | `sudo apt install xxhash` (**Michael**)      | `[!]` | `xxhsum` still absent; optional                                                                                                                  |
| M0-4      | SMART through the USB bridge                 | `[ ]` | Open question — never answered                                                                                                                   |
| M0-5      | Termux setup on the Pixel                    | `—`   | Deprioritised: D2 demoted rsync/Termux to fallback                                                                                               |
| **M0-S1** | **The make-or-break spike**                  | `[x]` | 27.6 MB/s durable 1-stream, 40.8 MB/s @3; corruption test gave non-zero exit + intact source → **gate passed, transport flipped to plain `adb`** |

**M0 gate:** ✅ passed. `jobs = 3`. First real job (Higehiro: 17 of 23 already on drive) proved the "know what I already have" promise.

### M1 — Skeleton and `doctor`

| #     | Task                                                                 | State | Note                                                                                               |
| ----- | -------------------------------------------------------------------- | ----- | -------------------------------------------------------------------------------------------------- |
| M1-1  | `bun init`, deps, strict tsconfig                                    | `[x]` | valibot (D24), not zod                                                                             |
| M1-2  | Dispatch, global flags, typed errors → exit codes 0–5                | `[x]` | `src/cli/index.ts`, `src/util/errors.ts`                                                           |
| M1-3  | Config: precedence + `config get/set`                                | `[x]` | `src/config/{load,schema}.ts`, `CONFIG_KEYS`                                                       |
| M1-4  | `src/device/adb.ts` adapter                                          | `[x]` | devices/getprop/serialId/forward/runAs/linkSpeed                                                   |
| M1-5  | `portage doctor` (incl. `--bench`)                                   | `[x]` | `doctor exit=0` recorded                                                                           |
| M1-6  | Fixtures: fake `adb` **and** `rsync` (ok / die@60% / checksum-error) | `[~]` | Only `test/fixtures/fake-adb` exists. **No `fake-rsync`, no die-at-60% / checksum-error variants** |
| M1-S1 | Ink-on-Bun spike                                                     | `—`   | Superseded: renderer is **OpenTUI 0.5.14** (D5, revised 2026-10-04 after a measured A/B)           |

### M2 — Journal, scan, plan

| #       | Task                                                                  | State | Note                                                                                                                                   |
| ------- | --------------------------------------------------------------------- | ----- | -------------------------------------------------------------------------------------------------------------------------------------- |
| M2-1    | `bun:sqlite` journal + `user_version` migrations                      | `[x]` | `src/index/journal.ts`                                                                                                                 |
| M2-2    | Recovery / reconcile on start                                         | `[x]` | `src/index/recovery.ts`; crash-recovery tests exist                                                                                    |
| M2-3    | Remote walk + eligibility rules                                       | `[x]` | `src/scan/scan.ts`                                                                                                                     |
| M2-4    | `portage scan` + `--json`                                             | `[x]` |                                                                                                                                        |
| M2-5    | `src/plan/`: dest resolution, space check, Tier-1 pre-check hook, ETA | `[~]` | **ETA is dead**: `PlanOptions.rateBps` is never passed, so `etaSeconds` is always null. Tier-1 pre-check hook exists but is not called |
| M2-6    | `portage plan` with byte total + per-file reason                      | `[x]` |                                                                                                                                        |
| M2 acc. | Real season, twice = no-op, `--json` round-trips                      | `[~]` | Unit-tested; not re-run against real hardware in this session                                                                          |

### M3 — The transfer core

| #       | Task                                                                                               | State | Note                                                                                  |
| ------- | -------------------------------------------------------------------------------------------------- | ----- | ------------------------------------------------------------------------------------- |
| M3-1    | `adb pull` primary transport; rsync behind same interface                                          | `[x]` | `src/xfer/adb.ts`, `src/xfer/transport.ts`                                            |
| M3-2    | Per-file state machine wired to journal                                                            | `[x]` | `src/xfer/engine.ts`                                                                  |
| M3-3    | Verification gate (exit 0 + size + content + transferred-this-run)                                 | `[x]` | `test/verify-gate.test.ts`; banner-level tests                                        |
| M3-4    | Parallel scheduler, `jobs` from config, auto-drop on 480M                                          | `[~]` | Scheduler exists; auto-drop not confirmed by a run                                    |
| M3-5    | `status`, **`retry`**, `pull --dry-run`                                                            | `[~]` | `status` and `--dry-run` ✅; **`portage retry` not built**                            |
| M3-6    | Interruption: Ctrl-C / SIGTERM leave partials + resumable journal                                  | `[~]` | Signal flag implemented; real interrupt not exercised (gate C5)                       |
| M3-7    | `delete_source` modes + `--keep-source` / `--delete-source`                                        | `[x]` |                                                                                       |
| M3-8    | `portage purge` (journal hash or `--verify-hash`)                                                  | `[x]` | `src/xfer/purge.ts`                                                                   |
| M3 acc. | Full season; cable pull @50 % resumes; corruption **through Portage** blocked; keep-source + purge | `[~]` | M0 proved the mechanics; the through-Portage hardware run is **not re-recorded here** |

### M4 — Tier 1 duplicates

| #       | Task                                                                 | State | Note                                                                               |
| ------- | -------------------------------------------------------------------- | ----- | ---------------------------------------------------------------------------------- |
| M4-1    | Tier-1 engine: metadata pass → sample hash (reject only) → full hash | `[x]` | `src/dedupe/tier1.ts`. **Deviation from D7:** own pipeline, **`jdupes` not used**  |
| M4-2    | Suggested keeper, advisory, never applied                            | `[x]` | with printed reason                                                                |
| M4-3    | Collision detection (`path_norm`, different size/mtime)              | `[ ]` | Not found in code                                                                  |
| M4-4    | `dupes --tier 1 --plain/--json`; write `dupe_groups`/`dupe_members`  | `[~]` | Report ✅; **journal writes NOT done** (tables exist unused, `journal.ts:186-197`) |
| M4-5    | Per-item delete → `.portage/trash/<date>/`; truncated never offered  | `[x]` | `applySelection`; no bulk path, no `--yes`                                         |
| M4 acc. | Same-size-different-content is **not** reported identical            | `[x]` | `test/dedupe.test.ts` "§6 rule 10 — the deliberate break"                          |

### M5 — Tier 2 (same episode, different release)

| #       | Task                                                                             | State | Note                                                                                                             |
| ------- | -------------------------------------------------------------------------------- | ----- | ---------------------------------------------------------------------------------------------------------------- |
| M5-1    | Filename parser → `EpisodeKey`                                                   | `[x]` | `src/dedupe/naming.ts` cascade (2026-11-16; the `parse-torrent-title` dependency was removed — it read 785 of 7 567 real files, 10 %) in `src/dedupe/tier2.ts` (no `src/anime/` module; parsing lives in dedupe)           |
| M5-2    | Title normalisation                                                              | `[x]` |                                                                                                                  |
| M5-3    | Group key `(show, season ?? ABSOLUTE, episode)`; unparsed never guessed          | `[x]` |                                                                                                                  |
| M5-4    | Scoring heuristic, advisory, with a printed reason                               | `[x]` |                                                                                                                  |
| M5-5    | Populate `archive.anime_key` during transfers                                    | `[ ]` | **Not done** — needs a journal writer in `src/index/`                                            |
| M5-6    | `dupes --tier 2` review flow, no `--yes`                                         | `[x]` |                                                                                                                  |
| M5 acc. | Michael-naming sample set; 1080p/720p grouped, never auto-deleted; no bad merges | `[x]` | Caveat: `Frieren - 07 [1080p][SubsPlease].mkv` (bare `- 07`) parses to `undefined` → lands in `unparsed`, per §5 |

### M6 — TUI dashboard

| #    | Task                                                                 | State | Note                                                               |
| ---- | -------------------------------------------------------------------- | ----- | ------------------------------------------------------------------ |
| M6-1 | `Renderer` interface + OpenTUI impl; capability detection            | `[x]` | `src/tui/renderer.svelte.ts` (only file importing `@opentui/core`) |
| M6-2 | Four-band dashboard                                                  | `[x]` | `src/tui/screens/dashboard.ts`                                     |
| M6-3 | Live wiring, 200 ms tick, no per-byte re-render                      | `[x]` | `src/tui/sink.ts`, `runner.ts`                                     |
| M6-4 | Two rates + EWMA + honest ETA (≥3 samples, ≥30 MB, α 0.3)            | `[x]` | `honestEta()` in `state.svelte.ts`; gates D1/D2 tested             |
| M6-5 | Keybindings + terminal restored on every exit path                   | `[~]` | bindings ✅; `Ctrl-C` path not run in a real terminal (gate C4)    |
| M6-6 | Degradation: `--plain`, `--json`, `NO_COLOR`, non-TTY, narrow, ASCII | `[x]` | `src/tui/degrade.ts`; tests for `NO_COLOR`, `LANG=C`, 40 cols      |

### M7 — TUI review screens and organisation

| #    | Task                                                                            | State | Note                                                  |
| ---- | ------------------------------------------------------------------------------- | ----- | ----------------------------------------------------- |
| M7-1 | Dupe review screen: Tier 1 pre-ticked, Tier 2 never, footer names trash + total | `[x]` | `src/tui/screens/dupes.ts`                            |
| M7-2 | `k` keep / `space` toggle / `u` undo / `j n` nav / `enter` confirm              | `[x]` |                                                       |
| M7-3 | `o` organise preview (read-only)                                                | `[ ]` | Not seen                                              |
| M7-4 | `--organize` writer (4 rules)                                                   | `[ ]` | `--organize` is not a flag; help says "Not built yet" |
| M7-5 | `@clack/prompts` flows for the non-TUI path                                     | `[ ]` | Not a dependency                                      |

### M8 — Hardening

| #    | Task                                                                              | State | Note                                                                      |
| ---- | --------------------------------------------------------------------------------- | ----- | ------------------------------------------------------------------------- |
| M8-1 | Two phones at once, distinct roots/jobs, no journal cross-talk                    | `[ ]` | Never tested                                                              |
| M8-2 | NTFS realities: read-only detection, dirty bit, case collisions, driver perf note | `[~]` | `doctor` reports fs + driver; read-only/dirty-bit handling not verified   |
| M8-3 | Capacity guard: refuse run leaving < `space_headroom`; suggest reclaimable        | `[~]` | `space_headroom` in config + `statvfs` in plan; refuse-path not exercised |
| M8-4 | Recovery drills: `kill -9`, unplug drive mid-run, restore journal from backup     | `[~]` | `reconcile` unit-tested only                                              |
| M8-5 | `verify --deep` on a sample; `db vacuum`; `events.jsonl` rotation                 | `[~]` | `db vacuum` ✅; **`verify` not built**; rotation not seen                 |
| M8-6 | Wi-Fi fallback tested E2E; adb fallback with corrupted-file retry                 | `[ ]` | Not tested                                                                |

### M9 — Package and hand over

| #    | Task                                                                                                           | State | Note                                                                                                     |
| ---- | -------------------------------------------------------------------------------------------------------------- | ----- | -------------------------------------------------------------------------------------------------------- |
| M9-1 | Single binary in `~/.local/bin/portage`                                                                        | `[x]` | `bun run build` → `dist/portage` (via `Bun.build` JS API, **not** `--compile` — D18)                     |
| M9-2 | `bun test` green; fake-transport E2E: success, mid-file death, checksum error, vanished source (24), disk full | `[~]` | 101 green ✅; **fixtures incomplete** — no fake `rsync`, and disk-full / vanished-source E2E not present |
| M9-3 | `scripts/portage-phone-setup.sh` (idempotent)                                                                  | `[ ]` | `scripts/rehearse.sh` exists but is a different thing                                                    |
| M9-4 | Shell completion (`portage completions bash\|zsh`)                                                             | `[ ]` | Not built                                                                                                |
| M9-5 | README for the repo                                                                                            | `[x]` | Revamped (badges, quickstart, contract)                                                                  |

---

## 2. TUI acceptance gates (docs/tui-impl/06-acceptance.md)

Source: the build session's own record. `✅` = command + output seen; `🧪` = covered by a unit test only; `❌` = not run.

**A — Build & packaging**

- [x] A1 compiled binary renders the TUI ✅
- [x] A2 no `$state is not defined` (`grep -c ReferenceError` → `0`) ✅
- [x] A3 plain CLI works from the same binary (`--help`, `doctor`) ✅
- [x] A4 no CLI `bun build --compile` path left in `package.json` ✅

**B — The view is a view**

- [~] B1 every number on screen also exists in JSON 🧪 _(asserted against the same functions — **not yet diffed against a live screen**)_
- [~] B2 every action reachable without the TUI _(the `dupes --apply` / `pull --plain` paths exist; not run as a gate)_
- [x] B3 TUI never writes outside its frame ✅
- [x] B4 no `console.log` under `src/tui/` ✅

**C — Safety**

- [x] C1 nothing deleted without a confirmation naming files ✅
- [x] C2 Tier 2 never pre-ticked ✅
- [x] C3 `q` during a transfer asks first ✅
- [!] C4 `Ctrl-C` exits `5`, terminal usable ❌ **needs a real terminal** (blocked item #1)
- [!] C5 killed transfer leaves the journal resumable ❌ **needs a phone** (blocked item #2)

**D — Honesty of the numbers**

- [x] D1 no ETA before 3 samples and 30 MB ✅
- [x] D2 two rates, both labelled ✅
- [x] D3 a stalled file says so ✅
- [x] D4 JSON reports `eta_seconds: null` when unknown ✅

**E — Terminal behaviour**

- [x] E1 piping produces no escape codes ✅
- [~] E2 `NO_COLOR` removes colour, keeps layout 🧪
- [x] E3 40 columns does not wrap the frame ✅
- [x] E4 `LANG=C` uses ASCII glyphs ✅
- [!] E5 resize redraws at the new width ❌ **by hand in a real terminal** (blocked item #1)
- [~] E6 every exit path restores the terminal 🧪 _(unmount test; SIGTERM + forced throw not run)_

**F — Regression**

- [x] F1 `bun test` passes ✅ (101/101)
- [x] F2 `bun run typecheck` clean ✅
- [x] F3 engine files untouched ✅ (`git diff --stat src/xfer src/index src/plan src/scan` empty)
- [x] F4 no unrecorded runtime dependency ✅ (D18 records `@opentui/core`, `svelte`)

---

## 3. Dedupe safety rules (docs/dedupe.md §6)

- [x] 1. Nothing deletes automatically, in either tier; no `--yes` anywhere — `applySelection` is the only mover
- [x] 2. Report first, always; `dupes` is read-only until a path is named
- [x] 3. Delete = move to `.portage/trash/<date>/` — **partial**: the move happens, but the _decision is not journalled_ (`decided_by`/`decided_at` unwritten)
- [x] 4. Never cross a "keep" boundary (`keep.txt`, `*.important`)
- [x] 5. Never delete the last copy (double-pass over the selection, `normPath` on both sides)
- [x] 6. Never delete outside `dest_root` (`resolveInside` verified: `..`, nested `..`, absolute, NUL, shared-prefix sibling)
- [x] 7. Case-insensitive comparison via `normPath`
- [x] 8. Reclaimable total shown before acting
- [x] 9. The phone is never part of a dedupe run
- [x] 10. Deliberate-break test: same-size-different-content not reported identical (`test/dedupe.test.ts`)
- [x] 11. Report separates "same size" from "same bytes"; truncated flagged (scan-wide `flagTruncated`, not per-group)

---

## 4. Product success criteria (docs/README.md)

- [~] `portage plan` lists exactly the new episodes, nothing already on the drive
- [~] `pull` moves an 8 GB season ≥ 35 MB/s on USB3, phone copies gone _(27.6 MB/s durable on USB 2 today; USB 3 not tried)_
- [!] Cable pulled mid-transfer → fails loudly, partial survives, **re-run resumes** _(needs hardware — gate C5)_
- [!] Deliberately corrupted phone copy → destination not accepted, phone file not deleted, visible in `status` _(needs hardware)_
- [x] Corrupt-but-identical destination is re-transferred, not skipped; no delete on a skip _(banner + verify-gate tests)_
- [!] `pull --keep-source` then `purge` deletes exactly those files _(needs hardware)_
- [x] `portage dupes` reports byte-identical groups and deletes nothing (with or without `--yes`)
- [x] Same episode in 1080p + 720p reported as _same episode, different release_
- [x] Report spans multiple roots; flags the truncated fragment as `suspicious: truncated`
- [~] Anime lands in `/media/node/2TB/Videos/$Anime` unreorganised _(config default; not re-verified this session)_
- [ ] `portage verify --deep` re-hashes the archive against the journal — **command not built**
- [x] One file in `~/.local/bin/portage`; `--plain` usable in a pipe
- [~] TUI never requires the mouse; every destructive action names the exact files _(keyboard-only ✅; real-terminal run pending)_

---

## 5. Not built yet — consolidated

CLI commands explicitly listed in `src/cli/index.ts` help as missing:

- [ ] `portage retry` — re-queue `failed` files, resume from `.portage/partial/`
- [ ] `portage trash [--empty]` — inspect / restore / empty recoverable trash _(the dedupe apply message already tells the user to run it)_
- [ ] `portage verify [--deep] [--since …]` — re-check the archive against stored hashes
- [ ] `--organize` (+ `o` preview) — the opt-in, previewed, reversible rename writer

Not built, not in the help:

- [ ] **Journalling dedupe decisions** — write `dupe_groups` / `dupe_members` (`decided_at`, `decided_by`, `keeper_path`, `reclaimable_bytes`) in the journal in `src/index/`
- [ ] **`archive.anime_key` population** during transfers (M5-5) → enables Tier-2 transfer pre-check
- [ ] **Tier-2 pre-check at plan time** (`skipped_duplicate` for an episode already in the archive)
- [ ] **Collision detection** (M4-3) — same `path_norm`, different size/mtime, never overwrite
- [ ] **Post-transfer `--check-dupes-after`** — Tier-1 pass over just the new paths
- [ ] **`scripts/portage-phone-setup.sh`** (M9-3)
- [ ] **Shell completion** `portage completions bash|zsh` (M9-4)
- [ ] **`@clack/prompts` flows** for the non-TUI path (M7-5; not a dependency yet)
- [ ] **Fixture coverage**: fake `rsync`; die-at-60 %; checksum-error; vanished source (exit 24); disk full (M1-6, M9-2)
- [ ] **`events.jsonl` rotation**; **`db` restore-from-backup** path
- [ ] **`src/anime/` module** — doc layout names it; today parsing lives inside `src/dedupe/tier2.ts` (works; may want extracting)

---

## 6. Blocked — needs hardware or a human

| #    | Item                                                                    | Needs                           | Closes                                      |
| ---- | ----------------------------------------------------------------------- | ------------------------------- | ------------------------------------------- |
| B-1  | Run `./dist/portage tui` and `./dist/portage dupes` by hand             | a **real terminal**             | gates **C4**, **E5**, and B2 by observation |
| B-2  | Kill a transfer mid-file, re-run, confirm it continues                  | a **phone** attached            | gate **C5**, M3/M8 acceptance               |
| B-3  | Deliberate corruption through Portage (not just the rsync spike)        | a **phone + drive**             | M3 acceptance, success criteria             |
| B-4  | `--keep-source` → `status` → `purge` end-to-end                         | a **phone + drive**             | M3-8 acceptance                             |
| B-5  | Two phones at once; distinct roots/jobs                                 | **both Redmi devices**          | M8-1                                        |
| B-6  | USB 3 port + C→C cable re-measure                                       | the **C→C cable**               | M0-2, D20 resume threshold re-derivation    |
| B-7  | `sudo apt install xxhash`                                               | **Michael** (agent has no sudo) | M0-3                                        |
| B-8  | SMART through the USB bridge                                            | drive + `smartctl`              | M0-4                                        |
| B-9  | Resize the window mid-transfer                                          | a **real terminal**             | gate E5                                     |
| B-10 | Termux `run-as` on the two Redmi units (if the fallback is ever needed) | **both Redmi devices**          | open question in decisions.md               |

---

## 7. Backlog / out of scope for v1 (docs/decisions.md §Out of scope)

- Absolute-numbering → season mapping (AniList/TVDB + cache) — Tier 2 is explicitly a _candidate generator_
- Scheduled unattended runs (systemd user timer) — needs a notification story
- Full-archive integrity scrub over a weekend (report-only)
- `portage watch` — auto-pull on connect (needs udev + dry-run-first guarantee)
- Windows/macOS builds; a Tauri wrapper
- Subtitle-language awareness in Tier 2
- WebDAV/NAS destination with a real durability story
- Hardlink/reflink dedupe on NTFS (**refused by design**)

---

## 8. Open questions still unanswered (docs/decisions.md)

- [ ] C→C cable + USB 3: real MB/s for 1/2/3/4 streams; HDD sequential write ceiling
- [ ] Does Android toybox expose `sha256sum`/`md5sum` on the Pixel/Redmi? (`adb shell toybox | tr ' ' '\n' | grep -i sum`)
- [ ] `ntfs3` vs `ntfs-3g` default on Zorin 18.1, and the measured difference
- [ ] Drive USB bridge + SMART (`smartctl -d sat`); `hd-idle` spin-down
- [ ] Termux `run-as` on the Redmi Pad SE / Note 10s
- [ ] Should `pull` sample-hash `skipped_duplicate` files before ever offering `--purge-known-duplicates`?
- [ ] Where does _already-organised_ anime land, and does `--organize` need an "already looks right" fast path?

---

## 8b. Durability and probe risks (transfer-durability-and-fs-hardening)

Accepted for this feature. Each entry gives the effect, how the code handles it, and the upgrade path.

- **RK-1, journal calls block the event loop.** `bun:sqlite` writes run synchronously on the main thread, so a wedged drive can stall a journal write, and no probe bounds it. Upgrade: move the journal to local storage, or run its writes in a worker. Both change the journal, which is out of scope.
- **RK-2, a stuck kernel call holds its Bun worker.** The breaker stops new drive calls after three deadline timeouts, and a restart frees the workers. Whether Bun's file pool is bounded is not verified. Upgrade: run drive calls in the Helper, which a kill ends with its process.
- **RK-3, fsyncgate after restart (O-5, DV-8).** A failed or timed-out directory sync poisons that folder until the Engine restarts. A later process can see a clean sync for entries that never reached disk. Failed copies keep their phone copies, so the next run copies them again. Upgrade: persist the poison in the journal, a schema change.
- **RK-5, a probe can wait about 533 s (O-13).** A probe behind a 5 GB flush waits for it. The UI shows the check as pending, and no result is invented. Upgrade: shorter flush deadlines, if a healthy drive is well inside them.
- **RK-6, a same-device rename does not sync the source folder (O-4).** After a crash, a moved copy can show at its old path as well as the new one. No data is lost, but the state is wrong. Upgrade: sync the source folder after the rename.
- **RK-7, rsync writes siblings (O-2).** The rsync transport copies the whole remote folder, so sibling files are never flushed or recorded. Upgrade: narrow the rsync arguments to the one file. That changes the fallback, so it needs approval.
- **RK-14, rows left in `written` after a crash (O-7).** The next run skips them, so those files are never verified. Upgrade: reconcile `written` rows in `reconcile`.
- **O-9, host values.** The archive's device and USB speed differ from the values in the spec. Each bench record holds the values read at run time, and it names the host.
- **Probe deadlines (R2.2, R2.13).** Each probe in the Appendix A rows P2 to P14 and P17 to P19 has a 3-second deadline. The flush and verify reads use the flush rule. A probe's clock starts only after the flushes that were pending when it began have finished or timed out.
- **Freeze.** `src/scan` is the only frozen folder. CI checks it against the base revision.

## 9. Change log for this file

| Date       | Change                                                                                                                                                                                                                                                                                      |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-10-04 | Created. Seeded from `docs/` (README, architecture, decisions, dedupe, milestones, tui-impl/06) + the `portage-tui-dedupe-2026-10-04` session record + a live read of the source tree. Snapshot: 101 tests green, typecheck clean, build renders, TUI + dedupe built, **work uncommitted**. |
| 2026-11-27 | Documented the flush, the probe deadlines, and the accepted durability risks (RK-1 to RK-14, O-9); freeze list is `src/scan` only. |
