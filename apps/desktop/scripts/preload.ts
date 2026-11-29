/**
 * Runes at run time for this app's own `bun test`: without the plugin `$state`
 * survives as a bare identifier. Bun resolves `--preload` against the app
 * directory and the compiler from where it is imported, so both root here —
 * CI installs this app's dependencies only.
 */
import { makeSveltePlugin } from "../../../scripts/svelte-loader.ts";

Bun.plugin(makeSveltePlugin(() => import("svelte/compiler")));
