# Portage Desktop

This is the desktop app: a SvelteKit SPA in a [Tauri v2](https://v2.tauri.app)
window, with the Portage engine running beside it as a child process. The engine
does the work (adb, scanning, hashing, transfers, dedupe). Rust owns the window,
the child process and the pipes. The SPA renders what the engine reports.

There is no CLI and no terminal UI. Linux is the only target today; Windows and
Apple are future work.

## What is here

| Path | What it is |
| --- | --- |
| `src/lib/engine/` | The wire protocol, the Tauri transport and the fixture replay. |
| `src/lib/state/` | Module stores for connection, run data and screen reports. |
| `src/routes/` | The screens, plus `/dev/kit`. |
| `src-tauri/` | The Rust shell: one window, the sidecar spawn, a stdio to event bridge. |
| `scripts/` | `sidecar.ts`, `contrast.ts`, `ui-sweep.ts`, `mcp.mjs`, `solve.ts`. |
| `tests/` | `bun:test` specs. |
| `src/` | The SvelteKit SPA. Svelte 5 runes, Tailwind v4, shadcn-svelte. |

## The screens

Seven screens sit in the left rail. Two more routes exist but are not in it.

| Screen | What it is for |
| --- | --- |
| Home | Set the destination, pick phone folders, see what to do next. |
| Plan | Show what a pull would copy, what you already have and what gets skipped. |
| Transfer | Run the pull and show per-file progress, rates and proof counts. |
| Duplicates | Scan for byte-identical, same-episode and name groups; search, filter, sort and page through them, move copies to trash and put them back. |
| Purge | Delete phone files that a verified drive copy already covers. |
| Doctor | Run checks on the drive and the setup. |
| Settings | Edit config, see where each value came from, restart the engine. |

`/summary` is reached from Transfer. It holds the last run in memory only, so a
reload or an engine restart leaves it empty. `/dev/kit` is the component kitchen
sink.

On `/duplicates`, search matches a group's name, reason or member paths. The
tier filter and the size, name and tier sorts run before paging, so the screen
shows 50 groups at a time from the filtered view. "Select non-keepers in
filtered groups" and "Clear filtered" act on that view, and the footer says when
the selection includes files in hidden groups. Name matches are leads, never
pre-ticked. A spent fuzzy budget leaves a standing caution, and the stat strip
says "Files compared" and "Bytes compared" for what the engine counted. After a
move, `identical` marks the report stale until you scan again; name modes scan
again for you.

The shell has a few keyboard shortcuts. Press `?` for the map. Press `g` then a
screen letter (`h`, `p`, `t`, `d`, `u`, `o`, `s`) to jump. `Ctrl` or `Cmd` with `+`,
`-` or `0` changes the UI scale. The header has light, dark and system themes.

## Prerequisites

- **Bun** 1.2 or newer. CI and the lockfile pin 1.4.4.
- **Rust** 1.90 or newer with `cargo`. The crate uses edition 2024.
- Linux system libraries. The 4.0 webkit package will not do:

  ```sh
  sudo apt install -y libwebkit2gtk-4.1-dev libayatana-appindicator3-dev \
    librsvg2-dev libxdo-dev build-essential pkg-config
  # only for the AppImage bundle:
  sudo apt install -y libfuse2 patchelf zsync
  ```

- `adb`, a phone and a drive for real work. None of them are needed for fixtures
  or tests.
- Chrome for `ui:sweep`. The script finds it on the usual paths, or use
  `CHROME_PATH`.

## Setup

```sh
bun install                 # repo root, engine dependencies
cd apps/desktop
bun install                 # app dependencies
```

## Run it in the Tauri window

The engine is a Tauri external binary, so it must be staged before the shell can
start it. From `apps/desktop`:

```sh
bun run sidecar      # builds dist/portage at the repo root, then stages it as
                     # src-tauri/binaries/portage-<target-triple>
bun run tauri:dev    # vite on http://localhost:5174, compiles the shell, opens the window
```

The stage also places `portage-scan` beside the engine. Both names are required at
build time because Tauri copies every `externalBin` entry.

UI changes hot-reload. A change under `src-tauri/` recompiles and relaunches the
window.

`tauri:dev` runs `tauri dev --config src-tauri/tauri.dev.conf.json`. That dev
config sets `withGlobalTauri: true` and `csp: null`. The bridge needs both.
Release builds never see either.

To run the engine from source instead of the staged binary:

```sh
PORTAGE_DEV_ENGINE="$PWD/../.." bun run tauri:dev
```

`PORTAGE_DEV_ENGINE` must point at the repo root, the directory that contains
`src/serve/main.ts`. Anywhere else and the shell falls back to the sidecar. After
an engine edit, rebuild and restage before using the packaged path:

```sh
cd ../.. && bun run build
cd apps/desktop && SKIP_BUILD=1 bun run sidecar
```

## Run the UI in a browser

```sh
bun run dev          # http://localhost:5174
```

A browser tab has no Tauri IPC bridge. The app says so and offers no engine. That
is expected. Use this mode for layout and component work.

### Fixtures

Append `?mock=<scenario>` to any route. The app reads it on load and replays a
seeded fixture, so two runs of one scenario produce the same pixels. No engine,
phone or drive is needed.

| Scenario | What it shows |
| --- | --- |
| `fresh` | Never configured. |
| `run` | A run in progress with one stalled file. |
| `run-failed` | A run with one failure. |
| `plan` | A plan with skipped rows. |
| `dupes` | Duplicate groups, one truncated file. |
| `dupes-name` | Name-only matches, a budget caution and more than one page. |
| `trash-unreadable` | A trash that could not be read, with its reason. |
| `purge` | A purge plan with an unproven row. |
| `doctor` | Doctor with one failing check. |
| `heavy` | Large fixture for layout sweeps. |

For example:

```
http://localhost:5174/dev/kit?mock=run-failed
```

`/dev/kit` is the component kitchen sink. The rail shows a `fixture` dot while a
mock is driving, so a screenshot cannot be mistaken for a real engine run.

## The backend

### The wire

```mermaid
graph LR
  UI[SvelteKit SPA] -- "engine_send: one NDJSON line" --> RUST[Rust shell]
  RUST -- stdin --> ENGINE["portage serve (sidecar)"]
  ENGINE -- "stdout line" --> RUST
  RUST -- "engine://frame | stderr | exit" --> UI
```

The SPA sends one JSON line to the engine and gets one frame per line back. Every
envelope carries `v: 1`. A command carries an `id`, and its `answer` frame settles
the matching promise. The payload frame comes before the answer; screens read
state from the frame, not from the answer. A command that never answers fails with
a sentence, not a spinner. Normal commands get 30 seconds. Scans, plans, purge
plans and Doctor get 10 minutes.

The protocol types in `src/lib/engine/protocol.ts` mirror `src/serve/protocol.ts`
in the repo root by hand. The engine is a spawned binary, so the two sides share
no imports.

### The Rust shell

`src-tauri/src/engine.rs` is the whole bridge. It exposes three commands to the
SPA: `engine_send`, `engine_status` and `engine_restart`. It emits three events:
`engine://frame` for a stdout line, `engine://stderr` for diagnostics and
`engine://exit` when the child ends.

Rust reads only the top-level `type` of a frame. It keeps the last frame of each
type so a window that mounted late can catch up through `engine_status`. It never
touches a file, a device or the database. Every rule stays in the engine, next to
its tests.

One crash gets one automatic restart after 500 ms. A second crash in a row leaves
the engine down and the UI offers a manual restart, which resets that budget. A
generation counter keeps a stale exit event from an old child from clearing the
new one. Shell diagnostics go to stderr and to
`$XDG_STATE_HOME/portage/desktop.log`, or `~/.local/state/portage/desktop.log`. A
second app launch focuses the existing window instead of starting a second engine.

### The engine and the scanner

`dist/portage serve` owns adb, scanning, hashing, transfers, dedupe and the
journal. `dist/portage-scan` is a Rust helper it spawns for walking the drive. The
walker changes directory as it descends because ntfs-3g resolves every path
component on each syscall. On a deep NTFS tree, a full-path walk took 175 s and a
`chdir` walk took 4.1 s. JavaScript has no `openat`, so this part is Rust.

### Config and data

The engine reads settings from the drive's `<dest_root>/.portage/config.toml`,
then the user config, then defaults, with `PORTAGE_*` environment variables on
top. Settings shows which layer won for each key. Per-device folders live in
`config.devices` and are written by Home's folder picker.

The journal is `<drive>/.portage/portage.db`. It records devices, files, hashes
and runs, and travels with the drive. Failed transfers leave partial data in
`.portage/partial/`, never in the archive tree. Duplicate moves go to
`<dest_root>/.portage/trash/<YYYY-MM-DD>/`.

The app keeps its own small choices in `localStorage`: theme, UI scale, plan
filters, duplicate scope, mode and level, purge verification, Doctor filter and
the skip-typing switch. Reports are not persisted. A `scanId` or `planId` only
lives in the engine process that issued it, so a restart clears them.

### Screen state

Screens keep their reports in module singletons in
`src/lib/state/screens.svelte.ts`, not in components. Tab changes destroy
components, and frames arrive while no screen is mounted. The layout starts frame
routing before the connection, so a scan that finishes on another tab still lands
in the store. Large reports use `$state.raw` so the app does not proxy thousands
of rows.

### Safety

Destructive moves use a typed confirmation. Grouping uses engine-issued ids and
the selection holds engine-issued keys, not paths. The engine re-stats each
source immediately before a move, refuses a file whose size changed since the
report, and carries survivor proof with the move record. Undo puts
files back from that move list, capped at 200 and persisted beside the trash
(`<destRoot>/.portage/trash-moves.json`), so a restart keeps it. `trash.empty`
deletes
nothing unless every trashed entry has a move record with a live
surviving copy on disk, and it refuses the whole request rather than deleting
part of it. Files past the 200-move cap, or moved before records persisted,
can still be emptied through the sheet's forget option, which deletes them
only when a same-size copy with the same name sits on the drive. Trash byte totals
include hidden files and exclude symlink targets. An unreadable trash shows its
reason and no total.

## Checks and tests

From `apps/desktop`:

```sh
bun run check     # svelte-check, types
bun run test      # bun test tests/
bun run a11y      # AAA contrast (scripts/contrast.ts; alias: contrast)
bun run lint      # prettier --check
bun run format    # prettier --write
bun run build     # the SPA into build/
bun run ui:sweep  # headless Chrome journey after build
```

`ui:sweep` serves the built SPA, drives it over CDP and writes screenshots to
`/tmp/portage-ui`. Its Duplicates steps exercise search, filters, paging, stale
reports and unreadable trash; a layout pass then covers eight routes at two
window sizes with `?mock=heavy`. The pass checks that the shell
fills the viewport, all seven rail links stay visible, the rail does not scroll,
there is no horizontal overflow, sticky footers do not cover the last row and
only one element scrolls vertically. A page error fails the sweep.

The Rust side is checked by the `rust` and `scanner` CI jobs. By hand:

```sh
cd src-tauri
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test
cd ../../../crates/portage-scan && cargo test
```

The root suites cover the engine and the wire contract. A real Tauri window is
driven separately with a debug shell and the MCP driver (`driver_session` plus
`webview_*`). See the root `README.md`, `AGENTS.md` and "Inspect the running app
from an AI assistant" below for the full definition of done.

## Build the installers

```sh
cd apps/desktop
bun run tauri build --bundles deb,appimage
```

Output lands in `src-tauri/target/release/bundle/{deb,appimage}/`. The `.deb`
contains `usr/bin/portage-desktop`, `usr/bin/portage` and `usr/bin/portage-scan`.

`beforeBuildCommand` is `bun run build && bun run sidecar`. That chaining is
load-bearing: Tauri fails at compile time if an `externalBin` file is missing, so
the stage cannot be left to the caller. CI must create placeholders for both
binary names before the Rust job.

A release is cut by pushing conventional commits, merging the release-please PR
and waiting for the same run to bundle and tag after the installers exist.

## Inspect the running app from an AI assistant

`tauri dev` loads a debug-only bridge (`tauri-plugin-mcp-bridge`) that exposes the
live webview to the [MCP server for Tauri](https://github.com/hypothesi/mcp-server-tauri):
screenshots, DOM and accessibility snapshots, computed styles, JavaScript
evaluation, the console buffer and Tauri IPC traffic.

The bridge binds to `127.0.0.1` and is registered under `#[cfg(debug_assertions)]`,
so release builds have none of it. The dev config supplies `withGlobalTauri: true`
and `csp: null`; `capabilities/default.json` grants `mcp-bridge:default`. The
plugin needs Tauri 2.12.2 or newer and Rust 1.90 or newer.

Configure your MCP client:

```json
{
  "mcpServers": {
    "tauri": {
      "command": "npx",
      "args": ["-y", "@hypothesi/tauri-mcp-server"]
    }
  }
}
```

Restart the assistant after adding it. The app must be running
(`bun run tauri:dev`). The server finds the bridge on loopback. After you restart
the app, stop and start the driver session again: the ref helper is registered
once per session.

From `apps/desktop`, the shell helper calls one tool and exits:

```sh
node scripts/mcp.mjs --list
node scripts/mcp.mjs webview_dom_snapshot '{"type":"accessibility"}'
node scripts/mcp.mjs webview_execute_js '{"code":"document.title"}'
node scripts/mcp.mjs webview_screenshot '{}'
```

`webview_dom_snapshot` needs `type: "accessibility"`; a bare call errors. A
screenshot lands in `mcp-shot.jpg` or `mcp-shot.png`.

## When something goes wrong

**The engine is not running.** When the child exits and does not come back, the
shell shows:

> The engine is not running. Nothing can be scanned, planned, pulled or verified
> until it is back. Restart it below. If it stops again straight away, the last
> line it wrote is underneath.

The last stderr lines sit under that band. Reproduce it with
`PORTAGE_DEV_ENGINE=/tmp bun run tauri:dev`, or crash the engine twice with
`pkill -9 -x portage`. Use `-9`: the compiled engine ignores `SIGTERM`. Click
**Restart engine** to reset the crash budget, or relaunch.

**The app uses an old engine.** The staged sidecar is a copy of `dist/portage`.
After an engine edit, rebuild, restage with `SKIP_BUILD=1 bun run sidecar` and
restart `tauri:dev`.

**The bridge will not inject its helper.** A debug binary built with
`tauri build --config src-tauri/tauri.dev.conf.json` still has the production CSP,
and every JavaScript evaluation times out while Rust IPC works. Build with
`TAURI_CONFIG='{"app":{"withGlobalTauri":true,"security":{"csp":null}}}'` instead.

**The drive hangs.** Any access to a wedged ntfs-3g mount can block. Check with
`timeout 10 ls /media/node/2TB >/dev/null; echo $?`. A result of `124` means the
mount is wedged. Unmount it with `udisksctl unmount -b /dev/sda1 --force`, then
remount. A drive that dropped off the USB bus needs a physical replug.

## Where to read next

- Root `README.md` for the product contract, the wire and `apull.sh`.
- `docs/architecture.md` for the engine design.
- `AGENTS.md` for the rules, traps and definition of done.
- `TODO.md` for what is in flight.
