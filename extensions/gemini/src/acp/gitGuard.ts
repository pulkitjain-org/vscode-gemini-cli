/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// What a contained agent can reach through git. The sandbox lets its git
// commands write the repository's shared `.git`, since a commit needs to, and
// that folder holds what the user's own git then runs in their checkout: the
// hooks, and the settings that name a program (`core.fsmonitor`,
// `core.hooksPath`, an alias, a filter, `core.sshCommand`). So GeminiCode
// notes both when a contained agent's turn starts and puts back what changed
// when it ends, telling the user what it undid. Settings a turn's own git
// commands write as they work (a branch's upstream, a remote's fetch rule)
// are left alone. Editor-free.

import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';

/** The shared repository's hooks and the settings that run something, as they were at one moment. */
export interface GitGuardSnapshot {
	/** The folder the repository's worktrees share (`git rev-parse --git-common-dir`). */
	readonly commonDir: string;
	/** Each watched settings file's watched settings: a key's values in order. */
	readonly config: ReadonlyMap<string, ReadonlyMap<string, readonly string[]>>;
	/** The hooks folder's files by name, with whether each can run; undefined when a file could not be read. */
	readonly hooks: ReadonlyMap<string, { readonly data: Buffer; readonly mode: number }>;
	/** `info/attributes`, which can route files through a filter; undefined when there is none. */
	readonly attributes: string | undefined;
}

/**
 * Settings a git command writes as part of ordinary work, by key: a branch's
 * upstream, a remote's address and fetch rules, a submodule's address. Every
 * other key is watched, since so many of git's settings name a program to run
 * (and a new one may) that listing the safe ones is the only list that holds.
 */
const ordinaryKey = /^(branch\..+\.(remote|merge|rebase|pushremote|description|vscode-merge-base|gk-merge-target|github-pr-owner-number)|remote\.[^.]+\.(fetch|push|tagopt|prune|prunetags|skipdefaultupdate|skipfetchall)|remote\.pushdefault|submodule\.[^.]+\.active|rerere\.enabled|gc\.auto|maintenance\..+|lfs\.repositoryformatversion|core\.(repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|precomposeunicode|symlinks|untrackedcache|splitindex))$/;

/** Whether a change to `key` (lower-cased section and name, as git lists them) is one the guard undoes. */
export function isWatchedKey(key: string): boolean {
	const dot = key.indexOf('.');
	const last = key.lastIndexOf('.');
	// Section and variable names are case-insensitive; a subsection (`branch.Fix-X.remote`) is not, and is left as written.
	const normal = dot < 0 ? key.toLowerCase() : `${key.slice(0, dot).toLowerCase()}${key.slice(dot, last)}${key.slice(last).toLowerCase()}`;
	return !ordinaryKey.test(normal);
}

function run(file: string, args: readonly string[], cwd: string): Promise<string> {
	return new Promise((resolve, reject) => {
		// `git config --file` reads and writes the one file: it runs no hook and no program the repository names.
		execFile(file, [...args], { cwd, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1' } }, (err, stdout) => err ? reject(err) : resolve(String(stdout)));
	});
}

/** The settings in `file`, key by key, values in order; empty when there is no such file. */
async function readConfig(file: string): Promise<Map<string, string[]>> {
	const values = new Map<string, string[]>();
	if (!await fs.stat(file).then(stat => stat.isFile(), () => false)) {
		return values;
	}
	const listed = await run('git', ['config', '--file', file, '--list', '-z'], path.dirname(file)).catch(() => '');
	for (const entry of listed.split('\0')) {
		if (!entry) {
			continue;
		}
		const at = entry.indexOf('\n');
		const key = at < 0 ? entry : entry.slice(0, at);
		const list = values.get(key) ?? [];
		list.push(at < 0 ? '' : entry.slice(at + 1));
		values.set(key, list);
	}
	return values;
}

/** The settings files a worktree at `cwd` reads from its repository: the shared one and its own. */
async function configFiles(cwd: string): Promise<{ readonly commonDir: string; readonly files: readonly string[] }> {
	const commonDir = path.resolve(cwd, (await run('git', ['rev-parse', '--git-common-dir'], cwd)).trim());
	const gitDir = path.resolve(cwd, (await run('git', ['rev-parse', '--git-dir'], cwd)).trim());
	return { commonDir, files: [...new Set([path.join(commonDir, 'config'), path.join(commonDir, 'config.worktree'), path.join(gitDir, 'config.worktree')])] };
}

async function readHooks(commonDir: string): Promise<Map<string, { data: Buffer; mode: number }>> {
	const hooks = new Map<string, { data: Buffer; mode: number }>();
	const folder = path.join(commonDir, 'hooks');
	for (const name of await fs.readdir(folder).catch(() => [])) {
		// The samples git puts there run as nothing.
		if (name.endsWith('.sample')) {
			continue;
		}
		const file = path.join(folder, name);
		const stat = await fs.lstat(file).catch(() => undefined);
		if (stat?.isFile()) {
			hooks.set(name, { data: await fs.readFile(file), mode: stat.mode & 0o777 });
		} else if (stat) {
			// A link or a folder: kept by what it is, so a change of kind shows.
			hooks.set(name, { data: Buffer.from(stat.isSymbolicLink() ? `link:${await fs.readlink(file).catch(() => '')}` : 'folder'), mode: -1 });
		}
	}
	return hooks;
}

/** Notes the hooks and the watched settings of the repository the worktree at `cwd` belongs to. */
export async function snapshotGitGuard(cwd: string): Promise<GitGuardSnapshot> {
	const { commonDir, files } = await configFiles(cwd);
	const config = new Map<string, Map<string, string[]>>();
	for (const file of files) {
		config.set(file, new Map([...await readConfig(file)].filter(([key]) => isWatchedKey(key))));
	}
	return {
		commonDir, config, hooks: await readHooks(commonDir),
		attributes: await fs.readFile(path.join(commonDir, 'info', 'attributes'), 'utf8').catch(() => undefined),
	};
}

const sameValues = (a: readonly string[] | undefined, b: readonly string[] | undefined) => JSON.stringify(a ?? []) === JSON.stringify(b ?? []);

/**
 * Puts back every hook and watched setting that is not as `snapshot` has it,
 * and returns what it undid, in words for the user: `core.fsmonitor`, `hooks/pre-commit`.
 * Empty when nothing changed. Never throws for a file it cannot put back; that one is named with "(could not be put back)".
 */
export function restoreGitGuard(snapshot: GitGuardSnapshot): Promise<string[]> {
	return compareGitGuard(snapshot, true);
}

/** What is not as `snapshot` has it, in the same words, changing nothing: for a change found between two turns, which may be the user's own. */
export function changedGitGuard(snapshot: GitGuardSnapshot): Promise<string[]> {
	return compareGitGuard(snapshot, false);
}

async function compareGitGuard(snapshot: GitGuardSnapshot, restore: boolean): Promise<string[]> {
	const undone: string[] = [];
	for (const [file, before] of snapshot.config) {
		const now = new Map([...await readConfig(file)].filter(([key]) => isWatchedKey(key)));
		for (const key of new Set([...before.keys(), ...now.keys()])) {
			const was = before.get(key);
			if (sameValues(was, now.get(key))) {
				continue;
			}
			if (!restore) {
				undone.push(key);
				continue;
			}
			let failed = false;
			if (now.has(key)) {
				await run('git', ['config', '--file', file, '--unset-all', key], path.dirname(file)).catch(() => { failed = true; });
			}
			for (const value of was ?? []) {
				await run('git', ['config', '--file', file, '--add', key, value], path.dirname(file)).catch(() => { failed = true; });
			}
			undone.push(failed ? `${key} (could not be put back)` : key);
		}
	}
	const folder = path.join(snapshot.commonDir, 'hooks');
	const hooks = await readHooks(snapshot.commonDir);
	for (const name of new Set([...snapshot.hooks.keys(), ...hooks.keys()])) {
		const was = snapshot.hooks.get(name);
		const now = hooks.get(name);
		if (was && now && was.mode === now.mode && was.data.equals(now.data)) {
			continue;
		}
		const file = path.join(folder, name);
		if (!restore) {
			undone.push(`hooks/${name}`);
			continue;
		}
		try {
			await fs.rm(file, { recursive: true, force: true });
			if (was && was.mode >= 0) {
				await fs.mkdir(folder, { recursive: true });
				await fs.writeFile(file, was.data, { mode: was.mode });
				await fs.chmod(file, was.mode);
			} else if (was) {
				// A link or a folder that was there: only its absence can be reported.
				undone.push(`hooks/${name} (could not be put back)`);
				continue;
			}
			undone.push(`hooks/${name}`);
		} catch {
			undone.push(`hooks/${name} (could not be put back)`);
		}
	}
	const attributes = path.join(snapshot.commonDir, 'info', 'attributes');
	const now = await fs.readFile(attributes, 'utf8').catch(() => undefined);
	if (now !== snapshot.attributes && !restore) {
		undone.push('info/attributes');
	} else if (now !== snapshot.attributes) {
		try {
			if (snapshot.attributes === undefined) {
				await fs.rm(attributes, { force: true });
			} else {
				await fs.writeFile(attributes, snapshot.attributes);
			}
			undone.push('info/attributes');
		} catch {
			undone.push('info/attributes (could not be put back)');
		}
	}
	return undone;
}
