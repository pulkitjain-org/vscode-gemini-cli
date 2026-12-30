/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// A new agent's copy exists before its agent does: the repository's setup
// script runs in it first, which can take minutes. A window that ends
// meanwhile leaves a copy and a branch no agent has, with whatever the script
// wrote, which Clean Up would never offer (it holds uncommitted files). So
// each copy is listed while it is set up, and the next start removes the ones
// whose window is gone and that no agent has. The list is one per home folder
// while agents are recorded per data folder (the app's, a development build's),
// so each entry says whose it is and a start sweeps only its own: to another
// data folder every agent's copy looks like one no agent has. An entry leaves
// the list once its agent is recorded. Editor-free.

import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { samePath, writeFileAtomic } from './fsUtil';
import { isRunning } from './mcpDiagnostics';
import { git, isAgentFolder, pathExists, removeWorktree } from './worktrees';

interface PendingSetup {
	readonly folder: string;
	readonly repository: string;
	readonly branch: string;
	readonly pid: number;
	/** The data folder of the app that made the copy, where its agents are recorded; none on an entry written before entries had one. */
	readonly owner?: string;
}

/** Where the copies being set up are listed. */
export function setupsFile(home: string = os.homedir()): string {
	return path.join(home, '.geminicode', 'setups.json');
}

async function listed(file: string): Promise<PendingSetup[]> {
	try {
		const all: unknown = JSON.parse(await fs.readFile(file, 'utf8'));
		return Array.isArray(all) ? all.filter((each): each is PendingSetup => !!each && typeof each.folder === 'string' && typeof each.repository === 'string' && typeof each.branch === 'string' && typeof each.pid === 'number') : [];
	} catch {
		return [];
	}
}

/** Lists a copy just made, before its setup runs, as `owner`'s: the data folder its agent will be recorded in. */
export async function rememberSetup(folder: string, repository: string, branch: string, owner: string, file: string = setupsFile(), pid: number = process.pid): Promise<void> {
	const all = (await listed(file)).filter(each => !samePath(each.folder, folder));
	await fs.mkdir(path.dirname(file), { recursive: true });
	await writeFileAtomic(file, JSON.stringify([...all, { folder, repository, branch, pid, owner }]));
}

/** Takes a copy off the list: its agent is recorded, so it is no leftover whoever looks. */
export async function forgetSetup(folder: string, file: string = setupsFile()): Promise<void> {
	const all = await listed(file);
	const stay = all.filter(each => !samePath(each.folder, folder));
	if (stay.length === all.length) {
		return;
	}
	if (stay.length) {
		await writeFileAtomic(file, JSON.stringify(stay));
	} else {
		await fs.rm(file, { force: true });
	}
}

/**
 * Removes `owner`'s listed copies whose window ended before their agent was
 * recorded: each only when it is a folder GeminiCode made, no agent in
 * `owned` has it, and its branch has no commit that is nowhere else (a
 * branch with one stays, without its folder). Entries of windows still
 * running are left for them, and another data folder's entries for it: its
 * agents are not in `owned`. An entry with no owner is dropped from the list
 * and its folder kept, since whose it is cannot be known. Resolves with the
 * folders removed.
 */
export async function sweepSetups(owned: readonly string[], owner: string, file: string = setupsFile(), home: string = os.homedir(), running: (pid: number) => boolean = isRunning): Promise<string[]> {
	const all = await listed(file);
	const stay: PendingSetup[] = [];
	const removed: string[] = [];
	for (const each of all) {
		const has = owned.some(folder => samePath(folder, each.folder));
		if (has || !each.owner || !await pathExists(each.folder)) {
			continue;
		}
		if (!samePath(each.owner, owner)) {
			stay.push(each);
			continue;
		}
		if (running(each.pid) || !isAgentFolder(each.folder, home)) {
			stay.push(each);
			continue;
		}
		// A commit made in the short time before the window ended is kept on its branch.
		const own = await git(each.folder, ['rev-list', '--count', 'HEAD', '--not', `--exclude=${each.branch}`, '--branches', '--remotes']).then(count => Number(count.trim()) || 0, () => undefined);
		if (own === undefined) {
			stay.push(each);
			continue;
		}
		await removeWorktree(each.repository, { folder: each.folder, cwd: each.folder, branch: each.branch, base: '' }, own === 0, home).then(() => removed.push(each.folder), () => stay.push(each));
	}
	if (stay.length) {
		await writeFileAtomic(file, JSON.stringify(stay));
	} else if (all.length) {
		await fs.rm(file, { force: true });
	}
	return removed;
}
