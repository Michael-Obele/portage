/**
 * Registers the Svelte plugin for `bun run` and `bun test`; bunfig.toml preloads it.
 * A preload's default export is never registered as a plugin — `Bun.plugin()` must be
 * called, or `onLoad` never fires and `$state` stays a bare identifier.
 */
import { sveltePlugin } from "./svelte-loader.ts";

Bun.plugin(sveltePlugin);

export { sveltePlugin };
