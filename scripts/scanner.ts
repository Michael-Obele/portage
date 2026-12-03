/**
 * Builds crates/portage-scan and stages it to dist/portage-scan, where the engine
 * looks before crate paths; search order lives in `src/dedupe/scanner.ts`.
 * `SKIP_BUILD=1` restages the existing binary instead of rebuilding it.
 */
/// <reference types="bun" />
import { chmodSync, copyFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const repoRoot = resolve(import.meta.dir, '..');
const crateDir = join(repoRoot, 'crates', 'portage-scan');
const windows = process.platform === 'win32';
const ext = windows ? '.exe' : '';
const built = join(crateDir, 'target', 'release', `portage-scan${ext}`);
const staged = join(repoRoot, 'dist', `portage-scan${ext}`);

function fail(message: string): never {
	console.error(`scanner: ${message}`);
	process.exit(1);
}

if (process.env.SKIP_BUILD !== '1') {
	console.log(`scanner: building ${crateDir}`);
	const result = Bun.spawnSync(['cargo', 'build', '--release'], {
		cwd: crateDir,
		stdin: 'inherit',
		stdout: 'inherit',
		stderr: 'inherit'
	});
	if (result.exitCode !== 0) {
		fail(`cargo build --release exited ${result.exitCode} (cwd ${crateDir})`);
	}
}

if (!existsSync(built)) {
	fail(`${built} is missing; run without SKIP_BUILD=1, or build the crate first`);
}

mkdirSync(dirname(staged), { recursive: true });
copyFileSync(built, staged);
if (!windows) chmodSync(staged, 0o755);

// The version the engine will report on Doctor, read from the binary itself so a
// stale copy cannot claim to be current.
const version = new TextDecoder()
	.decode(Bun.spawnSync([staged, '--version']).stdout)
	.trim();

console.log(`scanner: staged ${staged} (${statSync(staged).size} bytes)`);
console.log(`scanner: ${version}`);
