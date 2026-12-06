/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { attachChecksCheckout, branchChoices, changedFiles, checkoutForChecks, checkoutOf, listBranches, removeChecksCheckout } from '../../src/acp/checksBranch';
import { worktreesHome } from '../../src/acp/worktrees';

describe('branch choices for Run Checks', () => {
	it('offers the current branch, then agents\', local and remote branches, once each', () => {
		const choices = branchChoices('main', [{ branch: 'ACME-412-gift', title: 'ACME-412 Gift message' }], ['main', 'ACME-412-gift', 'develop'], ['main', 'release/2026.11', 'develop']);
		expect(choices).toEqual([
			{ branch: 'main', kind: 'current' },
			{ branch: 'ACME-412-gift', kind: 'agent', agent: 'ACME-412 Gift message' },
			{ branch: 'develop', kind: 'local' },
			{ branch: 'release/2026.11', kind: 'remote' },
		]);
		expect(branchChoices(undefined, [], [], ['x'])).toEqual([{ branch: 'x', kind: 'remote' }]);
	});
});

describe('a checkout for checks', () => {
	let dir: string | undefined;
	afterEach(() => {
		if (dir) {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	function run(cwd: string, ...args: string[]): string {
		return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com' } });
	}

	it('uses the repository for its own branch, and a reusable worktree for another', async () => {
		dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'checks-branch-')));
		const repo = path.join(dir, 'repo');
		run(dir, 'init', '--quiet', '-b', 'main', repo);
		writeFileSync(path.join(repo, 'a.txt'), 'a\n');
		run(repo, 'add', '.');
		run(repo, 'commit', '--quiet', '-m', 'one');
		run(repo, 'branch', 'feature/x');
		const home = path.join(dir, 'home');

		expect(await listBranches(repo)).toEqual({ locals: ['feature/x', 'main'], remotes: [] });
		expect(await checkoutOf(repo, 'main')).toBe(repo);
		expect(await checkoutOf(repo, 'feature/x')).toBeUndefined();

		const own = await checkoutForChecks(repo, 'origin', 'main', home);
		expect(own).toEqual({ cwd: repo, created: false });

		const made = await checkoutForChecks(repo, 'origin', 'feature/x', home);
		expect(made.created).toBe(true);
		expect(made.worktree?.branch).toBe('feature/x');
		expect(made.cwd.startsWith(path.join(worktreesHome(repo, home), 'checks'))).toBe(true);
		// Detached at the branch's commit: the branch stays free for the user to check out.
		expect([run(made.cwd, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), run(made.cwd, 'rev-parse', 'HEAD'), await checkoutOf(repo, 'feature/x')])
			.toEqual(['HEAD', run(repo, 'rev-parse', 'feature/x'), undefined]);

		// Fix starts an agent there: the checkout goes onto the branch, and no longer leaves with the page.
		await attachChecksCheckout(repo, 'origin', made.worktree!);
		expect(run(made.cwd, 'rev-parse', '--abbrev-ref', 'HEAD').trim()).toBe('feature/x');
		expect(await removeChecksCheckout(repo, made.worktree!, home)).toBe(false);
		run(repo, 'worktree', 'remove', '--force', made.cwd);

		// The page closes: its own checkout goes, with what the checks wrote in it; the branch stays.
		const second = await checkoutForChecks(repo, 'origin', 'feature/x', home);
		writeFileSync(path.join(second.cwd, 'report.json'), '{}');
		expect(await removeChecksCheckout(repo, second.worktree!, home)).toBe(true);
		expect([existsSync(second.cwd), run(repo, 'branch', '--list', 'feature/x').trim(), run(repo, 'worktree', 'list', '--porcelain').split('\n').filter(line => line.startsWith('worktree ')).length])
			.toEqual([false, 'feature/x', 1]);
		// Never a folder that is not the checks' own.
		expect(await removeChecksCheckout(repo, { folder: repo, cwd: repo, branch: 'main', base: 'main' }, home)).toBe(false);
		// The user's checkout did not move.
		expect(run(repo, 'rev-parse', '--abbrev-ref', 'HEAD').trim()).toBe('main');
	});

	it('names the files a branch changed as they are, committed, renamed, new or deleted', async () => {
		dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'checks-files-')));
		const repo = path.join(dir, 'repo');
		run(dir, 'init', '--quiet', '-b', 'main', repo);
		writeFileSync(path.join(repo, 'a.txt'), 'a\n');
		writeFileSync(path.join(repo, 'gone.txt'), 'gone\n');
		writeFileSync(path.join(repo, 'old name.txt'), 'old\n');
		run(repo, 'add', '.');
		run(repo, 'commit', '--quiet', '-m', 'one');
		run(repo, 'checkout', '--quiet', '-b', 'feature/names');
		writeFileSync(path.join(repo, 'caf\u00e9 "menu".txt'), 'committed\n');
		run(repo, 'add', '.');
		run(repo, 'commit', '--quiet', '-m', 'two');
		// Not committed: a renamed file, a deleted one, a new one with spaces and quotes, and a change.
		run(repo, 'mv', 'old name.txt', 'new name.txt');
		run(repo, 'rm', '--quiet', 'gone.txt');
		writeFileSync(path.join(repo, 'na\u00efve "draft".txt'), 'new\n');
		writeFileSync(path.join(repo, 'a.txt'), 'changed\n');
		expect(await changedFiles(repo, 'main')).toEqual(['a.txt', 'caf\u00e9 "menu".txt', 'na\u00efve "draft".txt', 'new name.txt']);
	});
});
