/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// A mark every window can see while an agent's turn runs in a folder. Each
// window knows only its own agents, so Clean Up in one window would otherwise
// read a copy another window's agent is writing in as idle. A mark is a small
// file in ~/.geminicode/busy named after the window's process and the folder;
// one whose process is gone counts for nothing and is deleted when read.
// Editor-free.

import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { samePath } from './fsUtil';
import { isRunning } from './mcpDiagnostics';
import { git } from './worktrees';

function marksHome(home: string): string {
	return path.join(home, '.geminicode', 'busy');
}

function markFile(folder: string, home: string, pid: number): string {
	return path.join(marksHome(home), `${pid}-${createHash('sha1').update(path.resolve(folder)).digest('hex').slice(0, 16)}.json`);
}

/** Says, to every window, that a turn of this window's runs in `folder`. */
export async function markBusy(folder: string, home: string = os.homedir(), pid: number = process.pid): Promise<void> {
	await fs.mkdir(marksHome(home), { recursive: true });
	await fs.writeFile(markFile(folder, home, pid), JSON.stringify({ pid, folder: path.resolve(folder) }));
}

/** Takes this window's mark off `folder`. */
export async function clearBusy(folder: string, home: string = os.homedir(), pid: number = process.pid): Promise<void> {
	await fs.rm(markFile(folder, home, pid), { force: true });
}

/** Whether `inner` is `outer` or inside it. */
function within(inner: string, outer: string): boolean {
	const relative = path.relative(outer, inner);
	return samePath(inner, outer) || (!!relative && !relative.startsWith('..') && !path.isAbsolute(relative));
}

/**
 * Whether another window's turn runs in `folder`, in a folder inside it or in
 * one around it (a thread's folder holds a worktree per repository).
 */
export async function busyElsewhere(folder: string, home: string = os.homedir(), self: number = process.pid, running: (pid: number) => boolean = isRunning): Promise<boolean> {
	const dir = marksHome(home);
	const target = path.resolve(folder);
	let busy = false;
	for (const name of await fs.readdir(dir).catch(() => [] as string[])) {
		const file = path.join(dir, name);
		let mark: { pid?: unknown; folder?: unknown };
		try {
			mark = JSON.parse(await fs.readFile(file, 'utf8'));
		} catch {
			continue;
		}
		if (typeof mark.pid !== 'number' || typeof mark.folder !== 'string') {
			continue;
		}
		if (!running(mark.pid)) {
			// Its window ended mid-turn.
			await fs.rm(file, { force: true }).catch(() => undefined);
			continue;
		}
		if (mark.pid !== self && (within(mark.folder, target) || within(target, mark.folder))) {
			busy = true;
		}
	}
	return busy;
}

/**
 * What a copy holds, as one string: the commit it is on and every uncommitted
 * change by name and state. Read when Clean Up lists a copy and again, with
 * the repository locked, just before it is removed: a difference means work
 * arrived in between. Undefined when git cannot say.
 */
export async function copyMark(folder: string): Promise<string | undefined> {
	// Both are waited for, so neither is still reading the folder when the answer is used.
	const [tip, status] = await Promise.allSettled([git(folder, ['rev-parse', 'HEAD']), git(folder, ['status', '--porcelain=v1', '-z', '--untracked-files=normal'])]);
	return tip.status === 'fulfilled' && status.status === 'fulfilled' ? `${tip.value.trim()}:${createHash('sha1').update(status.value).digest('hex')}` : undefined;
}
