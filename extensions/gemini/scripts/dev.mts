/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// `pnpm run dev`: the watchers a change to the extension needs, together, until Ctrl+C.
//
//   node scripts/dev.mts           out/ (what a development host loads) and media/ (the webviews)
//   node scripts/dev.mts --dist    dist/ (the bundles the app ships, lazy chunks included) and media/
//
// Reload the test window after a rebuild (`pnpm run dev:app` starts one; with
// --dist there too it loads dist/).

import { spawn, type ChildProcess } from 'node:child_process';
import * as path from 'node:path';

const extensionDir = path.dirname(import.meta.dirname);
const root = path.dirname(path.dirname(extensionDir));
const dist = process.argv.includes('--dist');

const watchers: { readonly name: string; readonly cwd: string; readonly command: string; readonly args: readonly string[] }[] = [
	dist
		? { name: 'dist', cwd: extensionDir, command: process.execPath, args: ['esbuild.mts', '--watch'] }
		: { name: 'out', cwd: root, command: path.join(root, 'node_modules', '.bin', 'gulp'), args: ['watch-extension:gemini'] },
	{ name: 'media', cwd: extensionDir, command: process.execPath, args: ['esbuild.webview.mts', '--watch'] },
];

const children: ChildProcess[] = [];
let stopping = false;
function stop(code: number): void {
	if (stopping) {
		return;
	}
	stopping = true;
	for (const child of children) {
		child.kill();
	}
	process.exitCode = code;
}

for (const watcher of watchers) {
	const child = spawn(watcher.command, watcher.args, { cwd: watcher.cwd, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
	children.push(child);
	// Each line says which watcher wrote it.
	for (const stream of [child.stdout, child.stderr]) {
		let rest = '';
		stream.on('data', (chunk: Buffer) => {
			const lines = (rest + chunk.toString()).split('\n');
			rest = lines.pop() ?? '';
			for (const line of lines) {
				console.log(`[${watcher.name}] ${line}`);
			}
		});
	}
	child.on('error', err => {
		console.error(`[${watcher.name}] could not start: ${err.message}`);
		stop(1);
	});
	child.on('close', code => {
		if (!stopping) {
			console.error(`[${watcher.name}] stopped (${code ?? 'killed'}), so the other watcher was stopped too.`);
			stop(1);
		}
	});
}
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
