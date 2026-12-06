/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// `pnpm run dev:app`: a second, throwaway instance of the installed GeminiCode
// running this working copy of the extension, as the geminicode-real-app skill
// (.agents/skills) describes: its own profile, so the user's window, settings
// and sign-ins are not touched, and removed when the instance quits.
//
//   node scripts/dev-app.mts [--dist] [--app <GeminiCode.app>] [--inspect <port>] [folder to open]
//
// It runs out/ (keep `pnpm run dev` running, or build it with
// `pnpm run gulp compile-extension:gemini` from the root). With --dist it runs
// dist/, the bundles the app ships, with their chunks loaded on first use
// (`pnpm run dev -- --dist`, or `pnpm run check`, builds them): package.json
// names out/ as the extension's entry, so the instance is given a folder of
// links to this one with a package.json that names dist/ instead.
// Agents in the instance run for real under the CLI's signed-in account: open a
// throwaway folder. Quit the instance from its own menu; this then cleans up.

import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { parseArgs } from 'node:util';

const extensionDir = path.dirname(import.meta.dirname);
const { values: options, positionals } = parseArgs({
	options: {
		dist: { type: 'boolean', default: false },
		app: { type: 'string', default: '/Applications/GeminiCode.app' },
		inspect: { type: 'string', default: '9334' },
	},
	allowPositionals: true,
});

/** The newest change time of the .ts files under `folder`. */
async function newestSource(folder: string): Promise<number> {
	let newest = 0;
	for (const entry of await fs.readdir(folder, { withFileTypes: true, recursive: true })) {
		if (entry.isFile() && entry.name.endsWith('.ts')) {
			newest = Math.max(newest, (await fs.stat(path.join(entry.parentPath, entry.name))).mtimeMs);
		}
	}
	return newest;
}

/** A folder of links to the extension's files, with a package.json whose entry is dist/. */
async function distExtension(at: string): Promise<string> {
	await fs.mkdir(at, { recursive: true });
	for (const name of await fs.readdir(extensionDir)) {
		if (name !== 'package.json') {
			await fs.symlink(path.join(extensionDir, name), path.join(at, name));
		}
	}
	const manifest = JSON.parse(await fs.readFile(path.join(extensionDir, 'package.json'), 'utf8'));
	manifest.main = './dist/extension';
	await fs.writeFile(path.join(at, 'package.json'), JSON.stringify(manifest, null, '\t'));
	return at;
}

const executable = path.join(options.app, 'Contents', 'MacOS', 'GeminiCode');
if (!await fs.stat(executable).catch(() => undefined)) {
	console.error(`dev:app: ${options.app} is not installed. Pass --app <path to GeminiCode.app>.`);
	process.exit(1);
}
const entry = path.join(extensionDir, options.dist ? 'dist' : 'out', 'extension.js');
const built = await fs.stat(entry).catch(() => undefined);
if (!built) {
	console.error(`dev:app: ${path.relative(extensionDir, entry)} is not built. Run ${options.dist ? '`pnpm run dev -- --dist` or `node esbuild.mts`' : '`pnpm run dev`, or `pnpm run gulp compile-extension:gemini` from the root'}.`);
	process.exit(1);
}
if (built.mtimeMs < await newestSource(path.join(extensionDir, 'src'))) {
	console.warn(`dev:app: ${path.relative(extensionDir, entry)} is older than src/: the instance runs the older build until it is rebuilt.`);
}

// A short path: the app's socket lives under the profile, and macOS refuses socket paths of 104 characters or more;
// the instance then hands off to the user's running app.
const profile = await fs.mkdtemp(path.join(tmpdir(), 'gc-'));
if (profile.length > 70) {
	console.warn(`dev:app: ${profile} is long; if the user's own window comes to the front instead of a new one, set TMPDIR=/tmp.`);
}
const folder = positionals[0] ? path.resolve(positionals[0]) : path.join(profile, 'folder');
await fs.mkdir(folder, { recursive: true });
const development = options.dist ? await distExtension(path.join(profile, 'gemini')) : extensionDir;

console.log(`dev:app: ${options.dist ? 'dist/' : 'out/'} of this checkout in ${options.app}, on ${folder}; the main process's inspector is on port ${options.inspect}.`);
const app = spawn(executable, [
	`--user-data-dir=${path.join(profile, 'data')}`,
	`--extensions-dir=${path.join(profile, 'ext')}`,
	`--inspect=${options.inspect}`,
	// Without it the window opens in Restricted Mode and the extension stays off.
	'--disable-workspace-trust',
	`--extensionDevelopmentPath=${development}`,
	folder,
], { stdio: 'inherit' });
process.on('SIGINT', () => app.kill());
process.on('SIGTERM', () => app.kill());
app.on('close', async code => {
	await fs.rm(profile, { recursive: true, force: true });
	process.exitCode = code ?? 0;
});
