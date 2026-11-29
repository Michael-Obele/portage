/**
 * Svelte 5 as a Bun plugin: `compileModule` for `.svelte.ts`, `compile` for `.svelte`.
 * compileModule parses JavaScript, so Bun.Transpiler must strip TypeScript first.
 * Without it, `$state` survives into the bundle as a bare identifier.
 */
import type { BunPlugin } from "bun";

/**
 * `import("svelte/compiler")` resolves from THIS file, so it needs the root
 * node_modules; the desktop app passes a loader that resolves from `apps/desktop`.
 */
export type CompilerLoader = () => Promise<{
  compileModule: (code: string, options: Record<string, unknown>) => { js: { code: string } };
  compile: (source: string, options: Record<string, unknown>) => { js: { code: string } };
}>;

const compileFromThisFile: CompilerLoader = () =>
  import("svelte/compiler") as unknown as ReturnType<CompilerLoader>;

export function makeSveltePlugin(loadCompiler: CompilerLoader = compileFromThisFile): BunPlugin {
  return {
  name: "svelte",
  setup(build) {
    // `.svelte.ts` — runes outside a component. This is the one portage uses.
    build.onLoad({ filter: /\.svelte\.ts$/ }, async (args) => {
      const { compileModule } = await loadCompiler();
      const source = await Bun.file(args.path).text();
      // Transpile TypeScript BEFORE handing it to compileModule. See header.
      const js = new Bun.Transpiler({ loader: "ts" }).transformSync(source);
      const result = compileModule(js, {
        filename: args.path,
        generate: "client",
      });
      return { contents: result.js.code, loader: "js" };
    });

    // `.svelte` — components (unused today, kept so they keep working).
    build.onLoad({ filter: /\.svelte$/ }, async (args) => {
      const { compile } = await loadCompiler();
      const source = await Bun.file(args.path).text();
      const result = compile(source, {
        filename: args.path,
        generate: "client",
        css: "injected",
        runes: true,
        compatibility: { componentApi: 5 },
      });
      return { contents: result.js.code, loader: "js" };
    });
  },
  };
}

export const sveltePlugin: BunPlugin = makeSveltePlugin();

export default sveltePlugin;
