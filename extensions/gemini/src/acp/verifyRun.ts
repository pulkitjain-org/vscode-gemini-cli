/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Runs a repository's checks on an agent's folder (verify.ts says what the
// result means). The commands run through the shell in the repository's top
// folder, with the user's permissions, as the agent's own commands do; the
// host asks before it runs commands a repository names (setupConsent.ts).
//
// The second pass, with the protected files put back, runs in a scratch copy
// of the whole folder, ignored files included: checks need what git does not
// carry (node_modules, a build folder, .env). On macOS the copy is a clone
// (`cp -c`), which takes no space until a file is written. The agent's own
// folder is never changed by a run.

import { execFile, spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { constants, promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { sandboxedShell } from './checkSandbox';
import { protectedAmong } from './checksConfig';
import { stopProcessGroup } from './processStop';
import { OutputTail } from './runCommands';
import { testFirstRef, type TestFirstState } from './testFirst';
import { maxReportBytes, parseJUnit, summarizeTests, type TestCase } from './testReport';
import { allPassed, verifyStatus, type AcceptedTests, type CheckRun, type VerifyResult } from './verify';
import { scratchPrefix } from './verifyScratch';
import { changedFiles, snapshotTree } from './worktreeApply';
import { hardenedGitEnv } from './worktrees';

/** How long one command may run before it is stopped: a hung test run must not hold an agent's result forever. */
export const checkTimeoutMs = 30 * 60_000;

/**
 * Runs one command through the shell in `cwd`. Never rejects: a command that cannot start, or is stopped, ends with -1.
 * With `contained`, it runs in the checks' sandbox (checkSandbox.ts), writing only in `cwd` and the shared folders.
 */
export async function runCheck(command: string, cwd: string, signal: AbortSignal | undefined, onOutput?: (text: string) => void, timeoutMs = checkTimeoutMs, contained = false): Promise<CheckRun> {
	const sandboxed = contained ? await sandboxedShell(command, [cwd]) : undefined;
	return new Promise(resolve => {
		const started = Date.now();
		const tail = new OutputTail();
		const take = (data: unknown) => {
			const text = String(data);
			tail.push(text);
			onOutput?.(text);
		};
		// Not a terminal: test runners print plainly and don't wait for a key.
		const options: SpawnOptions = { cwd, env: { ...process.env, CI: process.env.CI ?? '1', FORCE_COLOR: '0' }, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] };
		const child: ChildProcess = sandboxed ? spawn(sandboxed.file, [...sandboxed.args], options) : spawn(command, { ...options, shell: process.env.SHELL || true });
		let stopped = false;
		const stop = () => {
			stopped = true;
			stopProcessGroup(child);
		};
		if (signal?.aborted) {
			stop();
		}
		signal?.addEventListener('abort', stop, { once: true });
		const timer = setTimeout(() => {
			take(`\nStopped after ${Math.round(timeoutMs / 60_000)} minutes.\n`);
			stop();
		}, timeoutMs);
		timer.unref?.();
		const done = (exitCode: number) => {
			clearTimeout(timer);
			signal?.removeEventListener('abort', stop);
			resolve({ command, exitCode: stopped ? -1 : exitCode, ms: Date.now() - started, ...tail.finish() });
		};
		child.stdout?.on('data', take);
		child.stderr?.on('data', take);
		child.on('error', err => {
			take(`${err.message}\n`);
			done(-1);
		});
		child.on('close', code => done(code ?? -1));
	});
}

/** Runs `commands` in order in `cwd`; the first that fails ends the pass. */
export async function runChecks(commands: readonly string[], cwd: string, signal: AbortSignal | undefined, onOutput?: (text: string) => void, timeoutMs?: number, contained = false): Promise<CheckRun[]> {
	const runs: CheckRun[] = [];
	for (const command of commands) {
		if (signal?.aborted) {
			break;
		}
		onOutput?.(`$ ${command}\n`);
		const run = await runCheck(command, cwd, signal, onOutput, timeoutMs, contained);
		runs.push(run);
		if (run.exitCode !== 0) {
			break;
		}
	}
	return runs;
}

function git(cwd: string, args: readonly string[]): Promise<Buffer> {
	return new Promise((resolve, reject) => {
		execFile('git', [...args], { cwd, encoding: 'buffer', maxBuffer: 256 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C', ...hardenedGitEnv(cwd) } }, (err, stdout) => err ? reject(err) : resolve(stdout));
	});
}

/**
 * Writes `data` as `file` under `root`, or removes that file when `data` is undefined, without ever
 * following a link: the folder is a copy of what an agent wrote, and a link it left where a
 * folder or the file should be would send the write, or the removal, somewhere else. A link in
 * the way is replaced by what belongs there.
 */
export async function putInside(root: string, file: string, data: Buffer | string | undefined): Promise<void> {
	const parts = file.split(/[\\/]/).filter(part => part && part !== '.');
	if (!parts.length || parts.includes('..') || path.isAbsolute(file)) {
		throw new Error(`${file} is not a path inside the folder.`);
	}
	let folder = root;
	for (const part of parts.slice(0, -1)) {
		folder = path.join(folder, part);
		const stat = await fs.lstat(folder).catch(() => undefined);
		if (stat?.isDirectory()) {
			continue;
		}
		if (data === undefined) {
			// No such folder here, so no such file: a link's target is not ours to remove from.
			return;
		}
		if (stat) {
			await fs.rm(folder, { force: true });
		}
		await fs.mkdir(folder);
	}
	const target = path.join(folder, parts[parts.length - 1]);
	const stat = await fs.lstat(target).catch(() => undefined);
	if (stat && (data === undefined || !stat.isFile())) {
		await fs.rm(target, { recursive: stat.isDirectory(), force: true });
	}
	if (data === undefined) {
		return;
	}
	const handle = await fs.open(target, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | (constants.O_NOFOLLOW ?? 0), 0o644);
	try {
		await handle.writeFile(data);
	} finally {
		await handle.close();
	}
}

function copy(args: readonly string[]): Promise<void> {
	return new Promise((resolve, reject) => {
		execFile('cp', [...args], { maxBuffer: 16 * 1024 * 1024 }, err => err ? reject(err) : resolve());
	});
}

/**
 * A copy of `top` with `files` as `base` has them (removed when `base` has no
 * such file): the agent's work with the original tests. It is no checkout of
 * its own, so nothing a check does there can reach the agent's branch.
 * Returns the folder; the caller removes it.
 */
export async function scratchWithOriginals(top: string, base: string, files: readonly string[], also?: { readonly base: string; readonly files: readonly string[] }): Promise<string> {
	// Named after this window's process, so a later start can tell a copy whose window is gone (`sweepVerifyScratch`).
	const parent = await fs.mkdtemp(path.join(os.tmpdir(), `${scratchPrefix}${process.pid}-`));
	const scratch = path.join(parent, path.basename(top));
	try {
		// A clone where the file system has them (APFS); a plain copy elsewhere.
		await copy(['-cR', top, scratch]).catch(async () => {
			await fs.rm(scratch, { recursive: true, force: true });
			await copy(['-R', top, scratch]);
		});
		await fs.rm(path.join(scratch, '.git'), { recursive: true, force: true });
		for (const from of [{ base, files }, ...also ? [also] : []]) {
			for (const file of from.files) {
				const original = await git(top, ['show', `${from.base}:${file}`]).catch(() => undefined);
				await putInside(scratch, file, original);
			}
		}
		return scratch;
	} catch (err) {
		await fs.rm(parent, { recursive: true, force: true });
		throw err;
	}
}

export interface VerifyOptions {
	/** The agent's folder, or any folder inside its checkout. */
	readonly folder: string;
	readonly commands: readonly string[];
	/** Globs of the files whose original version counts. */
	readonly protected: readonly string[];
	/** The commit the agent started from; without one there is no second pass. */
	readonly base?: string;
	/** Where the commands write JUnit XML (checksConfig.ts), relative to the top folder. */
	readonly report?: readonly string[];
	/** The agent was started with Test First: before approval there is one pass, which should fail; after it, the approved tests are the originals of their files. */
	readonly testFirst?: TestFirstState;
	/** The test changes the user accepted, and the tests the approved plan named (verify.ts). */
	readonly accepted?: AcceptedTests;
	/** The agent is contained: the commands run what it wrote, so they run in the checks' sandbox (checkSandbox.ts). */
	readonly contained?: boolean;
	readonly signal?: AbortSignal;
	readonly onOutput?: (text: string) => void;
	readonly timeoutMs?: number;
	readonly now?: () => number;
}

/**
 * The test cases in the reports under `top` that were written since `since`:
 * an older file is another run's. Undefined when no report is named or none
 * is fresh, so a result never shows another run's names.
 */
export async function readReports(top: string, report: readonly string[] | undefined, since: number): Promise<TestCase[] | undefined> {
	let cases: TestCase[] | undefined;
	for (const named of report ?? []) {
		const target = path.join(top, named);
		const stat = await fs.stat(target).catch(() => undefined);
		const files = !stat ? [] : stat.isDirectory()
			? (await fs.readdir(target).catch(() => [])).filter(each => each.endsWith('.xml')).sort().map(each => path.join(target, each))
			: [target];
		for (const file of files) {
			const info = await fs.stat(file).catch(() => undefined);
			if (!info?.isFile() || info.mtimeMs < since || info.size > maxReportBytes) {
				continue;
			}
			const xml = await fs.readFile(file, 'utf8').catch(() => undefined);
			if (xml !== undefined) {
				(cases ??= []).push(...parseJUnit(xml));
			}
		}
	}
	return cases;
}

/**
 * Runs the checks on the folder as it is and, when they pass and the agent
 * changed protected files, again with those files put back. For an agent
 * started with Test First: before its tests are approved there is one pass,
 * and the result names the test files it wrote; after, the approved tests
 * are put back as approved, not as the base has them (it has none).
 */
export async function verifyFolder(options: VerifyOptions): Promise<VerifyResult> {
	const { folder, commands, signal, onOutput, testFirst } = options;
	const now = options.now ?? Date.now;
	const top = String(await git(folder, ['rev-parse', '--show-toplevel'])).trim();
	const tree = await snapshotTree(top);
	// A file system's clock is coarser than ours.
	let since = Date.now() - 1000;
	const runs = await runChecks(commands, top, signal, onOutput, options.timeoutMs, options.contained);
	const cases = await readReports(top, options.report, since);
	const baseTree = options.base && !signal?.aborted ? String(await git(top, ['rev-parse', `${options.base}^{tree}`])).trim() : undefined;
	const changed = baseTree ? await changedFiles(top, baseTree, tree) : [];
	if (testFirst?.stage === 'tests') {
		const testFiles = protectedAmong(changed, options.protected);
		const stopped = Boolean(signal?.aborted) || runs.length === 0;
		return {
			status: verifyStatus(runs, undefined, stopped), tree, at: now(), runs, protectedChanged: [],
			testFiles, outsideTests: changed.filter(file => !testFiles.includes(file)),
			...cases ? { tests: summarizeTests(cases, { newFiles: testFiles }) } : {},
		};
	}
	// What the user accepted holds the approved tests too, as they were then: the later word counts.
	const accepted = options.accepted;
	const approved = accepted?.tree ? { base: accepted.tree, files: accepted.files ?? [] }
		: testFirst?.stage === 'approved' && testFirst.tree ? { base: testFirst.tree, files: testFirst.files ?? [] } : undefined;
	let approvedTouched: string[] = [];
	let overlaySkipped: string | undefined;
	if (approved && !signal?.aborted) {
		try {
			const touched = await changedFiles(top, approved.base, tree);
			approvedTouched = approved.files.filter(file => touched.includes(file));
		} catch (err) {
			overlaySkipped = err instanceof Error ? err.message : String(err);
		}
	}
	// The approved tests are new since the base: put back as the base has them, they would be deleted.
	const unapproved = protectedAmong(changed, options.protected).filter(file => !approved?.files.includes(file));
	// The tests the approved plan named are the agent's to change: they are not put back.
	const plannedChanged = unapproved.filter(file => accepted?.planned?.includes(file));
	const fromBase = unapproved.filter(file => !plannedChanged.includes(file));
	// As before Test First: a run that failed says nothing of the protected files, but always which approved tests were touched.
	const protectedChanged = allPassed(runs) ? [...fromBase, ...approvedTouched] : approvedTouched;
	let originalRuns: CheckRun[] | undefined;
	let originalCases: TestCase[] | undefined;
	if (allPassed(runs) && options.base && !signal?.aborted && protectedChanged.length) {
		let scratch: string | undefined;
		try {
			onOutput?.(`\n# Again with the original version of ${protectedChanged.length} protected file${protectedChanged.length === 1 ? '' : 's'}\n`);
			scratch = await scratchWithOriginals(top, options.base, fromBase, approved && { base: approved.base, files: approvedTouched });
			since = Date.now() - 1000;
			// The copy carries the first pass's reports: they must not be read as this pass's.
			for (const named of options.report ?? []) {
				await fs.rm(path.join(scratch, named), { recursive: true, force: true });
			}
			originalRuns = await runChecks(commands, scratch, signal, onOutput, options.timeoutMs, options.contained);
			originalCases = await readReports(scratch, options.report, since);
		} catch (err) {
			overlaySkipped = err instanceof Error ? err.message : String(err);
		} finally {
			if (scratch) {
				await fs.rm(path.dirname(scratch), { recursive: true, force: true }).catch(() => undefined);
			}
		}
	}
	const stopped = Boolean(signal?.aborted) || runs.length === 0;
	const named = approved && testFirst?.named ? { named: testFirst.named } : {};
	return {
		status: verifyStatus(runs, originalRuns, stopped), tree, at: now(), runs, protectedChanged,
		...originalRuns ? { originalRuns } : {}, ...overlaySkipped ? { overlaySkipped } : {},
		...cases ? { tests: summarizeTests(cases, named) } : {},
		...originalCases ? { originalTests: summarizeTests(originalCases, named) } : {},
		...approved ? { approvedTouched } : {},
		...accepted?.tree ? { accepted: (accepted.files ?? []).filter(file => !testFirst?.files?.includes(file) && !approvedTouched.includes(file)) } : {},
		...plannedChanged.length ? { plannedChanged } : {},
	};
}

/**
 * Approves the tests an agent started with Test First wrote: the protected
 * files it changed since `base`, as they are in its folder now. The tree
 * that holds them is kept by a ref named after the agent's `branch`
 * (`testFirstRef`), so a later run can put them back however long the work
 * takes; removing the branch removes it. `files` is empty when it wrote
 * none, and then nothing is kept. Accept Test Changes keeps an agent's
 * changes to the tests that were there before in the same way.
 */
export async function approveTests(folder: string, base: string, patterns: readonly string[], branch?: string): Promise<{ readonly files: string[]; readonly tree: string }> {
	const top = String(await git(folder, ['rev-parse', '--show-toplevel'])).trim();
	const tree = await snapshotTree(top);
	const baseTree = String(await git(top, ['rev-parse', `${base}^{tree}`])).trim();
	const files = protectedAmong(await changedFiles(top, baseTree, tree), patterns);
	if (files.length && branch) {
		await git(top, ['update-ref', testFirstRef(branch), tree]);
	}
	return { files, tree };
}
