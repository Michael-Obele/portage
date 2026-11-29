/**
 * `bun run build` -> dist/portage. The CLI `bun build` ignores bunfig's `preload`,
 * so it emits a binary that dies with `ReferenceError: $state is not defined`;
 * the Bun.build API takes the plugin explicitly. Run the binary to catch it.
 */
import { sveltePlugin } from "./svelte-loader.ts";

const result = await Bun.build({
  entrypoints: ["./src/serve/main.ts"],
  // A plain `{ name, setup }` object — NOT the `plugin()` helper from "bun",
  // which Bun.build rejects with `TypeError: Expected plugin to be an object`.
  plugins: [sveltePlugin],
  compile: { outfile: "dist/portage" },
  minify: true,
  sourcemap: true,
});

if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}

process.stdout.write("built dist/portage — the engine the desktop app spawns\n");
