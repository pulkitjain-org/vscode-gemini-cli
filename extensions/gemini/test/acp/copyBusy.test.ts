/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { busyElsewhere, clearBusy, copyMark, markBusy } from '../../src/acp/copyBusy';
import { cleanupRefusal } from '../../src/acp/worktreeCleanup';

const run = promisify(execFile);

describe('a folder in use by another window', () => {
	let home: string;

	beforeEach(async () => {
		home = await fs.mkdtemp(path.join(os.tmpdir(), 'geminicode-busy-'));
	});

	afterEach(async () => {
		await fs.rm(home, { recursive: true, force: true });
	});

	const alive = () => true;

	it('is busy only for the other windows, and only while marked', async () => {
		const folder = path.join(home, 'copy');
		await markBusy(folder, home, 100);
		expect([
			await busyElsewhere(folder, home, 200, alive),
			await busyElsewhere(folder, home, 100, alive),
			await busyElsewhere(path.join(home, 'other'), home, 200, alive),
		]).toEqual([true, false, false]);
		await clearBusy(folder, home, 100);
		expect(await busyElsewhere(folder, home, 200, alive)).toBe(false);
	});

	it('leaves no mark when a turn ends at once', async () => {
		const folder = path.join(home, 'copy');
		// Neither is waited for, as the agent's activity listener calls them.
		await Promise.all([markBusy(folder, home, 100), clearBusy(folder, home, 100)]);
		expect(await busyElsewhere(folder, home, 200, alive)).toBe(false);
	});

	it('covers a worktree inside a marked thread folder, and a thread folder around a marked worktree', async () => {
		const thread = path.join(home, 'threads', 'one');
		await markBusy(thread, home, 100);
		await markBusy(path.join(home, 'two', 'api'), home, 100);
		expect([
			await busyElsewhere(path.join(thread, 'api'), home, 200, alive),
			await busyElsewhere(path.join(home, 'two'), home, 200, alive),
			await busyElsewhere(path.join(home, 'threads', 'one-more'), home, 200, alive),
			// A folder whose name starts with two dots is inside the marked one.
			await busyElsewhere(path.join(thread, '..cache'), home, 200, alive),
		]).toEqual([true, true, false, true]);
	});

	it('forgets the mark of a window that is gone', async () => {
		const folder = path.join(home, 'copy');
		await markBusy(folder, home, 100);
		expect(await busyElsewhere(folder, home, 200, () => false)).toBe(false);
		expect(await fs.readdir(path.join(home, '.geminicode', 'busy'))).toEqual([]);
	});

	it('reads no folder as busy when nothing was ever marked, or a mark is not one', async () => {
		expect(await busyElsewhere(home, home, 200, alive)).toBe(false);
		await fs.mkdir(path.join(home, '.geminicode', 'busy'), { recursive: true });
		await fs.writeFile(path.join(home, '.geminicode', 'busy', 'x.json'), 'not json');
		expect(await busyElsewhere(home, home, 200, alive)).toBe(false);
	});
});

describe('what a copy holds, to compare later', () => {
	let repo: string;

	beforeEach(async () => {
		repo = await fs.mkdtemp(path.join(os.tmpdir(), 'geminicode-mark-'));
		const git = (...args: string[]) => run('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo });
		await git('init', '-q');
		await fs.writeFile(path.join(repo, 'a.txt'), 'one\n');
		await git('add', '.');
		await git('commit', '-q', '-m', 'one');
	});

	afterEach(async () => {
		await fs.rm(repo, { recursive: true, force: true });
	});

	it('is the same until a file is added, edited or committed', async () => {
		const git = (...args: string[]) => run('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo });
		const clean = await copyMark(repo);
		expect(await copyMark(repo)).toBe(clean);
		await fs.writeFile(path.join(repo, 'new.txt'), 'new\n');
		const added = await copyMark(repo);
		await git('add', '.');
		await git('commit', '-q', '-m', 'two');
		const committed = await copyMark(repo);
		expect(new Set([clean, added, committed]).size).toBe(3);
	});

	it('keeps a copy Clean Up listed once it holds something new, or another window works in it', async () => {
		const seen = await copyMark(repo);
		expect(await cleanupRefusal(repo, seen, repo)).toBeUndefined();
		await fs.writeFile(path.join(repo, 'later.txt'), 'later\n');
		expect(await cleanupRefusal(repo, seen, repo)).toBe('changed');
		await markBusy(repo, repo, process.ppid);
		expect(await cleanupRefusal(repo, seen, repo)).toBe('busy');
	});

	it('is undefined where git cannot say', async () => {
		expect(await copyMark(path.join(repo, 'missing'))).toBeUndefined();
	});
});
