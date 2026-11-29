/**
 * Wire the screen stores to the engine. Kept out of `screens.svelte.ts`, which
 * must stay importable by a plain `bun test`.
 */
import { app } from "#lib/state/app.svelte.ts";
import { routeFrame } from "#lib/state/screens.svelte.ts";

let started = false;

/**
 * Called ONCE by the layout, BEFORE `app.start()`: a scan already running
 * replays its frames on hydrate, and a returning tab needs exactly those.
 */
export function startScreenRouting(): () => void {
	if (started) return () => {};
	started = true;
	const stop = app.observeFrame((frame) => routeFrame(frame));
	return () => {
		stop();
		started = false;
	};
}
