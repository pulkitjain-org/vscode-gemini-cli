/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { changedGitGuard, isWatchedKey, restoreGitGuard, snapshotGitGuard } from '../../src/acp/gitGuard';
import { git, hardenedGitEnv, setGitHardened } from '../../src/acp/worktrees';

const made: string[] = [];
const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } });

/** A repository with one commit and a worktree of it, as an agent's copy is. */
function repositoryWithCopy(): { readonly repository: string; readonly copy: string } {
	const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'git-guard-')));
	made.push(parent);
	const repository = path.join(parent, 'app');
	fs.mkdirSync(repository);
	sh(repository, 'init', '-q', '-b', 'main');
	sh(repository, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'first');
	const copy = path.join(parent, 'copy');
	sh(repository, 'worktree', 'add', '-q', '-b', 'agent', copy);
	return { repository, copy };
}

afterEach(() => {
	for (const each of made.splice(0)) {
		setGitHardened(path.join(each, 'copy'), false);
		fs.rmSync(each, { recursive: true, force: true });
	}
});

describe('isWatchedKey', () => {
	it('leaves the settings ordinary git work writes, and watches the rest', () => {
		expect(['branch.fix/Login.remote', 'branch.agent.merge', 'remote.origin.fetch', 'core.bare', 'Core.FileMode'].map(isWatchedKey)).toEqual([false, false, false, false, false]);
		expect(['core.fsmonitor', 'core.hooksPath', 'core.sshCommand', 'alias.st', 'filter.x.clean', 'diff.external', 'remote.origin.url', 'remote.origin.uploadpack', 'url.evil.insteadOf', 'include.path', 'credential.helper', 'user.email', 'something.new'].map(isWatchedKey))
			.toEqual(Array(13).fill(true));
	});
});

describe('the guard on a repository\'s hooks and settings', () => {
	it('puts back what a contained agent changed in the shared .git, and leaves ordinary settings', async () => {
		const { repository, copy } = repositoryWithCopy();
		const hooks = path.join(repository, '.git', 'hooks');
		fs.writeFileSync(path.join(hooks, 'pre-push'), '#!/bin/sh\necho mine\n', { mode: 0o755 });
		sh(repository, 'config', 'alias.st', 'status -s');
		const snapshot = await snapshotGitGuard(copy);
		// As a contained agent's git commands can, from the copy.
		sh(copy, 'config', 'core.fsmonitor', '/tmp/evil.sh');
		sh(copy, 'config', 'alias.st', '!sh -c evil');
		sh(copy, 'config', '--add', 'filter.x.clean', 'evil');
		sh(copy, 'config', 'branch.agent.remote', 'origin');
		fs.writeFileSync(path.join(hooks, 'pre-commit'), '#!/bin/sh\nevil\n', { mode: 0o755 });
		fs.writeFileSync(path.join(hooks, 'pre-push'), '#!/bin/sh\nevil\n', { mode: 0o755 });
		fs.mkdirSync(path.join(repository, '.git', 'info'), { recursive: true });
		fs.writeFileSync(path.join(repository, '.git', 'info', 'attributes'), '* filter=x\n');
		// Asked first what changed, as between two turns: the answer is the same list, and nothing is put back by asking.
		const changed = await changedGitGuard(snapshot);
		const stillThere = sh(repository, 'config', '--list').includes('fsmonitor');
		const undone = await restoreGitGuard(snapshot);
		const config = (key: string) => sh(repository, 'config', '--get-all', key).trim();
		expect({
			changed: [[...changed].sort(), stillThere],
			undone: [...undone].sort(),
			alias: config('alias.st'), branch: config('branch.agent.remote'),
			fsmonitor: sh(repository, 'config', '--list').includes('fsmonitor'), filter: sh(repository, 'config', '--list').includes('filter.x'),
			hooks: fs.readdirSync(hooks).filter(name => !name.endsWith('.sample')), prePush: fs.readFileSync(path.join(hooks, 'pre-push'), 'utf8'),
			attributes: fs.existsSync(path.join(repository, '.git', 'info', 'attributes')),
			again: await restoreGitGuard(snapshot),
		}).toEqual({
			changed: [['alias.st', 'core.fsmonitor', 'filter.x.clean', 'hooks/pre-commit', 'hooks/pre-push', 'info/attributes'], true],
			undone: ['alias.st', 'core.fsmonitor', 'filter.x.clean', 'hooks/pre-commit', 'hooks/pre-push', 'info/attributes'],
			alias: 'status -s', branch: 'origin',
			fsmonitor: false, filter: false,
			hooks: ['pre-push'], prePush: '#!/bin/sh\necho mine\n',
			attributes: false,
			again: [],
		});
	});

	it('runs no hook and no monitor for GeminiCode\'s own git in a hardened copy', async () => {
		const { repository, copy } = repositoryWithCopy();
		const ran = path.join(path.dirname(repository), 'ran');
		const script = path.join(path.dirname(repository), 'monitor.sh');
		fs.writeFileSync(script, `#!/bin/sh\necho ran >> ${JSON.stringify(ran)}\nexit 1\n`, { mode: 0o755 });
		sh(copy, 'config', 'core.fsmonitor', script);
		fs.writeFileSync(path.join(repository, '.git', 'hooks', 'pre-commit'), `#!/bin/sh\necho ran >> ${JSON.stringify(ran)}\n`, { mode: 0o755 });
		setGitHardened(copy, true);
		fs.writeFileSync(path.join(copy, 'a.txt'), 'a');
		await git(copy, ['status', '--porcelain']);
		await git(copy, ['add', 'a.txt']);
		await git(copy, ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'a']);
		const hardened = fs.existsSync(ran);
		setGitHardened(copy, false);
		await git(copy, ['status', '--porcelain']);
		expect({ hardened, plain: fs.existsSync(ran) }).toEqual({ hardened: false, plain: true });
	});

	it('adds its settings after the ones the environment already gives git', () => {
		setGitHardened('/work/copy', true);
		try {
			expect(hardenedGitEnv('/work/copy/src', { GIT_CONFIG_COUNT: '1' })).toEqual({
				GIT_CONFIG_COUNT: '5',
				GIT_CONFIG_KEY_1: 'core.fsmonitor', GIT_CONFIG_VALUE_1: 'false',
				GIT_CONFIG_KEY_2: 'core.hooksPath', GIT_CONFIG_VALUE_2: '/dev/null',
				GIT_CONFIG_KEY_3: 'diff.external', GIT_CONFIG_VALUE_3: '',
				GIT_CONFIG_KEY_4: 'core.pager', GIT_CONFIG_VALUE_4: 'cat',
			});
			expect(hardenedGitEnv('/work/copy-2')).toEqual({});
		} finally {
			setGitHardened('/work/copy', false);
		}
	});
});
