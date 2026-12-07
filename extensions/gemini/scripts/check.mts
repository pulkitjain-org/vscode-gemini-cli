/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// `pnpm run check` and `pnpm run check:quick` (AGENTS.md, "Validating").
//
//   node scripts/check.mts            both bundles, the unit tests, and the type checks
//   node scripts/check.mts --quick    the type checks, and the tests of the files changed against origin/main
//
// The type checks start at once, beside the bundles and the tests, and the
// first failure ends the run: a type error shows in seconds, not after the
// tests. The bundles are built before the tests, which read their sizes
// (test/perf/budgets.test.ts). The quick run builds nothing and leaves out the
// budgets; it is for the loop while editing, not a stand-in before a push.

import { spawn, type ChildProcess } from 'node:child_process';
import * as path from 'node:path';
import { changedFiles } from './changedFiles.mts';

const extensionDir = path.dirname(import.meta.dirname);
const quick = process.argv.includes('--quick');
const running = new Set<ChildProcess>();
let failed = false;

interface Task {
	readonly name: string;
	readonly command: string;
	readonly args: readonly string[];
	/** Shown as it comes; the others' output is held until they end, so two tasks' lines never mix. */
	readonly live?: boolean;
}

function run(task: Task): Promise<void> {
	return new Promise((resolve, reject) => {
		const started = Date.now();
		const child = spawn(task.command, task.args, { cwd: extensionDir, stdio: task.live ? 'inherit' : ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
		running.add(child);
		const output: Buffer[] = [];
		child.stdout?.on('data', chunk => output.push(chunk));
		child.stderr?.on('data', chunk => output.push(chunk));
		child.on('error', reject);
		child.on('close', code => {
			running.delete(child);
			if (failed) {
				// Stopped because another task failed: that one has said why.
				return resolve();
			}
			const seconds = ((Date.now() - started) / 1000).toFixed(1);
			if (code === 0) {
				console.log(`check: ${task.name} passed (${seconds} s)`);
				return resolve();
			}
			failed = true;
			process.stdout.write(Buffer.concat(output));
			console.error(`check: ${task.name} failed (${seconds} s)`);
			for (const other of running) {
				other.kill();
			}
			reject(new Error(task.name));
		});
	});
}

const bin = (name: string) => path.join(extensionDir, 'node_modules', '.bin', name);
const typeCheck = (name: string, project: string): Task => ({ name, command: bin('tsc'), args: ['-p', project, '--noEmit'] });
const typeChecks = [
	typeCheck('types: extension', 'tsconfig.json'),
	typeCheck('types: webview', 'webview-src/tsconfig.json'),
	typeCheck('types: tests', 'tsconfig.test.json'),
	typeCheck('types: scripts', 'tsconfig.scripts.json'),
];

async function tests(): Promise<void> {
	if (!quick) {
		await Promise.all([
			run({ name: 'bundle: extension', command: process.execPath, args: ['esbuild.mts'] }),
			run({ name: 'bundle: webview', command: process.execPath, args: ['esbuild.webview.mts'] }),
		]);
		return run({ name: 'tests', command: bin('vitest'), args: ['run'], live: true });
	}
	const changed = (await changedFiles(extensionDir)).filter(file => /^(src|webview-src|test)\/.*\.ts$/.test(file));
	if (!changed.length) {
		console.log('check: no source or test file changed against origin/main, so no test was run');
		return;
	}
	// The tests that import a changed file, and the changed tests themselves; the budgets need the bundles.
	return run({ name: `tests of ${changed.length} changed files`, command: bin('vitest'), args: ['related', '--run', '--project', 'unit', '--passWithNoTests', ...changed], live: true });
}

try {
	await Promise.all([...typeChecks.map(run), tests()]);
	console.log(quick ? 'check: the quick checks passed; run `pnpm run check` before a push' : 'check: all passed');
} catch {
	process.exitCode = 1;
}
