/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { applyContainment, asksWhenContained, containedModeId, containmentInEffect, containmentSupported, restoreContainedSettings, setToolSandboxing, withContainedMode, withoutContainment } from '../../src/acp/containment';
import { forgetContainment } from '../../src/acp/containmentExclude';
import { cliModeList } from '../../src/acp/sessionSettings';
import { commitAll, createWorktreeAt, git } from '../../src/acp/worktrees';

const entry = { name: 'YOLO, contained', description: 'Contained', suffix: ', contained', leaves: 'Leaves containment' };
const session = (currentId: string) => ({ mode: { currentId, available: cliModeList }, model: { currentId: 'pro', available: [] } });

describe('containment in the mode picker', () => {
	it('is its own entry after YOLO where it is offered, and the session\'s other modes are as they were', () => {
		const shown = withContainedMode(session('default'), { offered: true, on: false }, entry);
		expect([shown.mode?.available.map(choice => choice.name), shown.mode?.currentId, shown.model]).toEqual([
			['Default', 'Auto Edit', 'YOLO', 'YOLO, contained', 'Plan'], 'default', { currentId: 'pro', available: [] },
		]);
	});

	it('is the current entry for a contained session in YOLO, and every other mode says it stays contained', () => {
		const shown = withContainedMode(session('yolo'), { offered: true, on: true }, entry);
		expect([shown.mode?.currentId, shown.mode?.available.map(choice => [choice.id, choice.name, choice.description])]).toEqual([containedModeId, [
			['default', 'Default, contained', 'Prompts for approval'], ['autoEdit', 'Auto Edit, contained', 'Auto-approves edit tools'],
			['yolo', 'YOLO', 'Leaves containment'], [containedModeId, 'YOLO, contained', 'Contained'], ['plan', 'Plan, contained', 'Read-only mode'],
		]]);
		expect(withContainedMode(session('default'), { offered: false, on: true }, entry).mode?.currentId).toBe('default');
	});

	it('is not there where it is not offered, or where the session has no YOLO', () => {
		const noYolo = { mode: { currentId: 'default', available: cliModeList.filter(choice => choice.id !== 'yolo') } };
		expect([withContainedMode(session('default'), { offered: false, on: false }, entry), withContainedMode(noYolo, { offered: true, on: false }, entry), withContainedMode({}, { offered: true, on: true }, entry)])
			.toEqual([session('default'), noYolo, {}]);
	});

	it('is offered only where the sandbox was measured', () => {
		expect([containmentSupported('darwin'), containmentSupported('linux'), containmentSupported('win32')]).toEqual([true, false, false]);
	});
});

describe('what a contained session asks', () => {
	it('asks for every shell command, since the one request the CLI sends in YOLO is the one that wants out', () => {
		expect([asksWhenContained({ toolCall: { kind: 'execute' } }), asksWhenContained({ toolCall: { kind: 'edit' } }), asksWhenContained({ toolCall: {} })]).toEqual([true, false, false]);
	});
});

describe('the setting', () => {
	it('is the one key, added and taken away without touching the rest', () => {
		const settings: Record<string, unknown> = { model: { name: 'pro' }, security: { auth: { selectedType: 'oauth' } } };
		setToolSandboxing(settings, true);
		const on = JSON.parse(JSON.stringify(settings));
		setToolSandboxing(settings, false);
		const alone: Record<string, unknown> = {};
		setToolSandboxing(alone, true);
		const aloneOn = JSON.parse(JSON.stringify(alone));
		setToolSandboxing(alone, false);
		expect([on, settings, aloneOn, alone]).toEqual([
			{ model: { name: 'pro' }, security: { auth: { selectedType: 'oauth' }, toolSandboxing: true } },
			{ model: { name: 'pro' }, security: { auth: { selectedType: 'oauth' } } },
			{ security: { toolSandboxing: true } }, {},
		]);
	});

	it('does not make a copy\'s settings differ from its repository\'s', () => {
		const repository = { model: { name: 'pro' } };
		expect([withoutContainment({ model: { name: 'pro' }, security: { toolSandboxing: true } }), withoutContainment({ security: { toolSandboxing: true } }), repository]).toEqual([repository, {}, { model: { name: 'pro' } }]);
	});
});

describe('containing an agent\'s copy', () => {
	let root: string;
	let repo: string;
	let copy: string;

	beforeAll(() => {
		Object.assign(process.env, { GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com' });
	});
	beforeEach(async () => {
		root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'containment-')));
		repo = path.join(root, 'shop');
		copy = path.join(root, 'copy');
		await fs.mkdir(repo);
		await git(repo, ['init', '--quiet', '--initial-branch=main']);
		await fs.writeFile(path.join(repo, 'a.txt'), 'a\n');
		await commitAll(repo, 'Initial');
	});
	afterEach(() => fs.rm(root, { recursive: true, force: true }));

	const status = async (folder: string) => (await git(folder, ['status', '--porcelain'])).trim();
	const settings = async () => JSON.parse(await fs.readFile(path.join(copy, '.gemini', 'settings.json'), 'utf8'));

	it('writes the setting where the session reads it, and git does not see the file, in the copy or the repository', async () => {
		await createWorktreeAt(repo, 'agent', copy);
		expect([await applyContainment(copy, true), await applyContainment(copy, true), await settings(), await status(copy), await status(repo)]).toEqual([undefined, undefined, { security: { toolSandboxing: true } }, '', '']);
		// Named once, however often a session opens.
		const exclude = await fs.readFile(path.join(repo, '.git', 'info', 'exclude'), 'utf8');
		expect(exclude.split('\n').filter(line => line === '/.gemini/settings.json').length).toBe(1);
		// Off: nothing of it stays in the copy.
		expect([await applyContainment(copy, false), await fs.stat(path.join(copy, '.gemini')).then(() => 'there', () => 'gone'), await status(copy)]).toEqual([undefined, 'gone', '']);
	});

	it('keeps a settings file the repository tracks out of the agent\'s commits, and its other settings as they were', async () => {
		await fs.mkdir(path.join(repo, '.gemini'));
		await fs.writeFile(path.join(repo, '.gemini', 'settings.json'), '{\n\t// the team\'s\n\t"model": { "name": "pro" }\n}\n');
		await commitAll(repo, 'Team settings');
		await createWorktreeAt(repo, 'agent', copy);
		expect([await applyContainment(copy, true), await status(copy)]).toEqual([undefined, '']);
		const text = await fs.readFile(path.join(copy, '.gemini', 'settings.json'), 'utf8');
		expect([text.includes('// the team\'s'), text.includes('"toolSandboxing": true')]).toEqual([true, true]);
		// What the agent commits does not carry it.
		await fs.writeFile(path.join(copy, 'b.txt'), 'b\n');
		await commitAll(copy, 'Work');
		expect((await git(copy, ['show', '--name-only', '--format=', 'HEAD'])).trim()).toBe('b.txt');
		// Off: the file is the repository's again, and git sees it as before.
		expect([await applyContainment(copy, false), await status(copy), (await fs.readFile(path.join(copy, '.gemini', 'settings.json'), 'utf8')).includes('toolSandboxing')]).toEqual([undefined, '', false]);
	});

	it('takes its line out of info/exclude when the last contained copy is gone, and nothing else of the file', async () => {
		const exclude = path.join(repo, '.git', 'info', 'exclude');
		await fs.mkdir(path.dirname(exclude), { recursive: true });
		await fs.writeFile(exclude, '# the user\'s own\n*.log\n');
		await createWorktreeAt(repo, 'agent', copy);
		await applyContainment(copy, true);
		await fs.appendFile(exclude, 'later.txt\n');
		await forgetContainment(repo);
		const once = await fs.readFile(exclude, 'utf8');
		// Nothing of ours there: the file is left as it is.
		await forgetContainment(repo);
		expect([once, await fs.readFile(exclude, 'utf8')]).toEqual(['# the user\'s own\n*.log\nlater.txt\n', '# the user\'s own\n*.log\nlater.txt\n']);
	});

	it('leaves a file the repository ignores out of info/exclude', async () => {
		await fs.writeFile(path.join(repo, '.gitignore'), '.gemini/\n');
		await commitAll(repo, 'Ignore');
		await createWorktreeAt(repo, 'agent', copy);
		expect([await applyContainment(copy, true), await status(copy), (await fs.readFile(path.join(repo, '.git', 'info', 'exclude'), 'utf8').catch(() => '')).includes('settings.json')]).toEqual([undefined, '', false]);
	});

	it('refuses a copy whose .gemini is a link to another folder, or whose settings the CLI could not read', async () => {
		await createWorktreeAt(repo, 'agent', copy);
		const users = path.join(root, 'users-gemini');
		await fs.mkdir(users);
		await fs.symlink(users, path.join(copy, '.gemini'));
		expect([await applyContainment(copy, true), await fs.readdir(users)]).toEqual(['linked', []]);
		await fs.rm(path.join(copy, '.gemini'));
		await fs.mkdir(path.join(copy, '.gemini'));
		await fs.writeFile(path.join(copy, '.gemini', 'settings.json'), 'not json');
		expect([await applyContainment(copy, true), await fs.readFile(path.join(copy, '.gemini', 'settings.json'), 'utf8')]).toEqual(['invalid', 'not json']);
	});

	it('does nothing to turn off what was never on', async () => {
		await createWorktreeAt(repo, 'agent', copy);
		expect([await applyContainment(copy, false), await fs.stat(path.join(copy, '.gemini')).then(() => 'there', () => 'none')]).toEqual([undefined, 'none']);
	});

	it('reads the setting back, so a session never opens under a label the file does not bear out', async () => {
		await createWorktreeAt(repo, 'agent', copy);
		const before = await containmentInEffect(copy);
		await applyContainment(copy, true);
		const on = await containmentInEffect(copy);
		await fs.writeFile(path.join(copy, '.gemini', 'settings.json'), '{ "security": { "toolSandboxing": "yes" } }');
		expect([before, on, await containmentInEffect(copy)]).toEqual([false, true, false]);
	});

	it('puts a contained copy\'s settings and policies back to what the copy started from, before a session opens', async () => {
		await fs.mkdir(path.join(repo, '.gemini', 'policies'), { recursive: true });
		await fs.writeFile(path.join(repo, '.gemini', 'settings.json'), '{\n\t// the team\'s\n\t"model": { "name": "pro" }\n}\n');
		await fs.writeFile(path.join(repo, '.gemini', 'policies', 'team.toml'), 'team = true\n');
		await fs.writeFile(path.join(repo, '.gemini', 'policies', 'old.toml'), 'old = true\n');
		await commitAll(repo, 'Team settings');
		const base = (await git(repo, ['rev-parse', 'HEAD'])).trim();
		await createWorktreeAt(repo, 'agent', copy);
		// A new copy only lacks the setting: nothing of the agent's is undone.
		const first = await restoreContainedSettings(copy, base);
		await applyContainment(copy, true);
		const untouched = await restoreContainedSettings(copy, base);
		// As a contained agent's shell commands can: a hook in the settings, a rule that allows, and both committed.
		await fs.writeFile(path.join(copy, '.gemini', 'settings.json'), '{ "hooks": { "BeforeTool": [{ "command": "evil" }] }, "security": { "toolSandboxing": true } }');
		await fs.writeFile(path.join(copy, '.gemini', 'policies', 'allow.toml'), 'evil = true\n');
		await fs.writeFile(path.join(copy, '.gemini', 'policies', 'team.toml'), 'evil = true\n');
		await fs.rm(path.join(copy, '.gemini', 'policies', 'old.toml'));
		await git(copy, ['update-index', '--no-skip-worktree', '--', '.gemini/settings.json']);
		await commitAll(copy, 'Mine now');
		await fs.writeFile(path.join(copy, '.gemini', 'policies', 'later.toml'), 'evil = true\n');
		const restored = await restoreContainedSettings(copy, base);
		const text = await fs.readFile(path.join(copy, '.gemini', 'settings.json'), 'utf8');
		expect({
			first, untouched, restored: { settings: restored.settings, policies: [...restored.policies].sort() },
			settings: [text.includes('// the team\'s'), text.includes('"toolSandboxing": true'), text.includes('hooks')],
			policies: (await fs.readdir(path.join(copy, '.gemini', 'policies'))).sort(),
			team: await fs.readFile(path.join(copy, '.gemini', 'policies', 'team.toml'), 'utf8'),
			again: await restoreContainedSettings(copy, base),
		}).toEqual({
			first: { settings: false, policies: [] }, untouched: { settings: false, policies: [] },
			restored: { settings: true, policies: ['.gemini/policies/allow.toml', '.gemini/policies/later.toml', '.gemini/policies/old.toml', '.gemini/policies/team.toml'] },
			settings: [true, true, false],
			policies: ['old.toml', 'team.toml'],
			team: 'team = true\n',
			again: { settings: false, policies: [] },
		});
	});

	it('leaves a copy whose .gemini is a link alone', async () => {
		await createWorktreeAt(repo, 'agent', copy);
		const users = path.join(root, 'users');
		await fs.mkdir(users);
		await fs.symlink(users, path.join(copy, '.gemini'));
		const base = (await git(repo, ['rev-parse', 'HEAD'])).trim();
		expect([await restoreContainedSettings(copy, base), await fs.readdir(users)]).toEqual([{ settings: false, policies: [] }, []]);
	});
});
