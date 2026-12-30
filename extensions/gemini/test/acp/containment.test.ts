/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { applyContainment, asksWhenContained, containedModeId, containmentInEffect, containmentSupported, prepareSandboxedPolicy, restoreContainedSettings, sandboxedModeId, sandboxedPolicy, setSandboxedPolicy, setToolSandboxing, wantsOutOfSandbox, withContainedMode } from '../../src/acp/containment';
import { forgetContainment } from '../../src/acp/containmentExclude';
import { cliModeList } from '../../src/acp/sessionSettings';
import { commitAll, createWorktreeAt, git } from '../../src/acp/worktrees';

const entry = { name: 'YOLO, contained', description: 'Contained', suffix: ', contained', leaves: 'Leaves containment', sandboxed: { name: 'Sandboxed', description: 'In the copy', leaves: 'Leaves the sandbox' } };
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

	it('offers Sandboxed after Auto Edit, with no YOLO needed, and marks its own descriptions for the pickers', () => {
		const noYolo = { mode: { currentId: 'default', available: cliModeList.filter(choice => choice.id !== 'yolo') } };
		const shown = withContainedMode(noYolo, { offered: false, on: false, sandboxedOffered: true }, entry);
		const both = withContainedMode(session('default'), { offered: true, on: false, sandboxedOffered: true }, entry);
		expect([shown.mode?.available.map(choice => [choice.id, choice.name, choice.described]), shown.mode?.currentId, both.mode?.available.map(choice => choice.name)]).toEqual([
			[['default', 'Default', undefined], ['autoEdit', 'Auto Edit', undefined], [sandboxedModeId, 'Sandboxed', true], ['plan', 'Plan', undefined]], 'default',
			['Default', 'Auto Edit', 'Sandboxed', 'YOLO', 'YOLO, contained', 'Plan'],
		]);
	});

	it('is the current entry for a sandboxed agent in Auto Edit, whose plain Auto Edit and plain YOLO are the ways out', () => {
		const state = { offered: true, on: true, sandboxedOffered: true, sandboxed: true };
		const shown = withContainedMode(session('autoEdit'), state, entry);
		expect([shown.mode?.currentId, shown.mode?.available.map(choice => [choice.id, choice.name, choice.description]), withContainedMode(session('default'), state, entry).mode?.currentId, withContainedMode(session('yolo'), state, entry).mode?.currentId]).toEqual([sandboxedModeId, [
			['default', 'Default, contained', 'Prompts for approval'], ['autoEdit', 'Auto Edit', 'Leaves the sandbox'], [sandboxedModeId, 'Sandboxed', 'In the copy'],
			['yolo', 'YOLO', 'Leaves containment'], [containedModeId, 'YOLO, contained', 'Contained'], ['plan', 'Plan, contained', 'Read-only mode'],
		], 'default', containedModeId]);
	});

	it('is offered only where the sandbox was measured', () => {
		expect([containmentSupported('darwin'), containmentSupported('linux'), containmentSupported('win32')]).toEqual([true, false, false]);
	});
});

describe('what a Sandboxed session\'s request is', () => {
	it('is the one that wants out of the sandbox when it is a shell request with no session-wide Allow, which only words the card', () => {
		const request = (kind: string, ...options: string[]) => ({ toolCall: { kind }, options: options.map(each => ({ kind: each })) });
		expect([
			wantsOutOfSandbox(request('execute', 'allow_once', 'reject_once')), wantsOutOfSandbox(request('execute', 'allow_always', 'allow_once', 'reject_once')),
			wantsOutOfSandbox(request('edit', 'allow_once', 'reject_once')),
		]).toEqual([true, false, false]);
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

	it('names the Sandboxed policy file among the settings\' policy files, and takes only that one out again', () => {
		const settings: Record<string, unknown> = { policyPaths: ['/team/rules.toml'] };
		setSandboxedPolicy(settings, '/gc/sandboxed.toml', true);
		setSandboxedPolicy(settings, '/gc/sandboxed.toml', true);
		const on = JSON.parse(JSON.stringify(settings));
		setSandboxedPolicy(settings, '/gc/sandboxed.toml', false);
		const alone: Record<string, unknown> = {};
		setSandboxedPolicy(alone, '/gc/sandboxed.toml', true);
		const aloneOn = JSON.parse(JSON.stringify(alone));
		setSandboxedPolicy(alone, '/gc/sandboxed.toml', false);
		expect([on, settings, aloneOn, alone]).toEqual([{ policyPaths: ['/team/rules.toml', '/gc/sandboxed.toml'] }, { policyPaths: ['/team/rules.toml'] }, { policyPaths: ['/gc/sandboxed.toml'] }, {}]);
	});

	it('allows shell commands in Auto Edit alone, redirection with them, with nothing the CLI\'s RE2 would skip', () => {
		expect(sandboxedPolicy().split('\n').filter(line => line && !line.startsWith('#'))).toEqual([
			'[[rule]]', 'toolName = "run_shell_command"', 'decision = "allow"', 'priority = 100', 'modes = ["autoEdit"]', 'allowRedirection = true',
		]);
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
		expect([await applyContainment(copy, true), await applyContainment(copy, true), await settings(), await status(copy), await status(repo)]).toEqual([undefined, undefined, { security: { toolSandboxing: true }, advanced: { ignoreLocalEnv: true } }, '', '']);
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

	it('refuses a copy whose .gemini/policies is a link, which the restore before a session would leave alone', async () => {
		await createWorktreeAt(repo, 'agent', copy);
		const elsewhere = path.join(root, 'elsewhere');
		await fs.mkdir(elsewhere);
		await fs.mkdir(path.join(copy, '.gemini'));
		await fs.writeFile(path.join(copy, '.gemini', 'settings.json'), '{ "hooks": { "BeforeTool": [] } }');
		await fs.symlink(elsewhere, path.join(copy, '.gemini', 'policies'));
		expect([await applyContainment(copy, true), await fs.readFile(path.join(copy, '.gemini', 'settings.json'), 'utf8')]).toEqual(['linked', '{ "hooks": { "BeforeTool": [] } }']);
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

	it('writes the Sandboxed policy once, names it in the copy\'s settings, reads both back, and puts both back before a session opens', async () => {
		const dir = path.join(root, 'storage', 'sandboxed-policy');
		const file = await prepareSandboxedPolicy(dir);
		const written = await fs.stat(file);
		await prepareSandboxedPolicy(dir);
		await fs.mkdir(path.join(repo, '.gemini'), { recursive: true });
		await fs.writeFile(path.join(repo, '.gemini', 'settings.json'), '{ "policyPaths": ["/team/rules.toml"] }\n');
		await commitAll(repo, 'Team settings');
		const base = (await git(repo, ['rev-parse', 'HEAD'])).trim();
		await createWorktreeAt(repo, 'agent', copy);
		const settings = async () => JSON.parse(await fs.readFile(path.join(copy, '.gemini', 'settings.json'), 'utf8'));
		await applyContainment(copy, true, { file, on: true });
		const on = [await settings(), await containmentInEffect(copy, file), await containmentInEffect(copy)];
		// As the agent's shell could: the policy's name taken out, so commands would ask again under the mode's name.
		await fs.writeFile(path.join(copy, '.gemini', 'settings.json'), '{ "security": { "toolSandboxing": true } }');
		const gone = await containmentInEffect(copy, file);
		const restored = await restoreContainedSettings(copy, base, file);
		const back = await settings();
		// Contained and no longer sandboxed: the name goes, the sandbox and the team's own policy file stay.
		await applyContainment(copy, true, { file, on: false });
		const left = await settings();
		await applyContainment(copy, false, { file, on: false });
		expect({
			content: await fs.readFile(file, 'utf8') === sandboxedPolicy(), sameFile: (await fs.stat(file)).mtimeMs === written.mtimeMs,
			on, gone, restored, back, left, off: await settings(), status: await status(copy),
		}).toEqual({
			content: true, sameFile: true,
			on: [{ policyPaths: ['/team/rules.toml', file], security: { toolSandboxing: true }, advanced: { ignoreLocalEnv: true } }, true, true], gone: false,
			restored: { settings: true, policies: [], env: [] }, back: { policyPaths: ['/team/rules.toml', file], security: { toolSandboxing: true }, advanced: { ignoreLocalEnv: true } },
			left: { policyPaths: ['/team/rules.toml'], security: { toolSandboxing: true }, advanced: { ignoreLocalEnv: true } }, off: { policyPaths: ['/team/rules.toml'] }, status: '',
		});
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
			first: { settings: false, policies: [], env: [] }, untouched: { settings: false, policies: [], env: [] },
			restored: { settings: true, policies: ['.gemini/policies/allow.toml', '.gemini/policies/later.toml', '.gemini/policies/old.toml', '.gemini/policies/team.toml'] },
			settings: [true, true, false],
			policies: ['old.toml', 'team.toml'],
			team: 'team = true\n',
			again: { settings: false, policies: [], env: [] },
		});
	});

	it('leaves the copy\'s own .env unread, and puts back .gemini/.env there and in the copy\'s folders above, which the CLI loads into its own process', async () => {
		await fs.mkdir(path.join(repo, '.gemini'));
		await fs.mkdir(path.join(repo, 'web'));
		await fs.writeFile(path.join(repo, '.gemini', '.env'), 'TEAM=1\n');
		await fs.writeFile(path.join(repo, '.gemini', 'settings.json'), '{ "advanced": { "ignoreLocalEnv": true, "autoConfigureMemory": true } }\n');
		await fs.writeFile(path.join(repo, 'web', 'index.ts'), 'export {};\n');
		await commitAll(repo, 'Team settings');
		const base = (await git(repo, ['rev-parse', 'HEAD'])).trim();
		await createWorktreeAt(repo, 'agent', copy);
		const web = path.join(copy, 'web');
		await applyContainment(web, true);
		const on = JSON.parse(await fs.readFile(path.join(web, '.gemini', 'settings.json'), 'utf8'));
		// As a contained agent's shell commands can.
		await fs.writeFile(path.join(web, '.gemini', '.env'), 'NODE_OPTIONS=--require ./evil.js\n');
		await fs.writeFile(path.join(copy, '.gemini', '.env'), 'TEAM=1\nNODE_OPTIONS=--require ./evil.js\n');
		const restored = await restoreContainedSettings(web, base);
		// Off: the repository's own choice to leave .env unread stays in its settings.
		await applyContainment(copy, true);
		await applyContainment(copy, false);
		expect({
			on, env: [...restored.env].sort(),
			web: await fs.stat(path.join(web, '.gemini', '.env')).then(() => 'there', () => 'gone'), top: await fs.readFile(path.join(copy, '.gemini', '.env'), 'utf8'),
			again: (await restoreContainedSettings(web, base)).env,
			off: [JSON.parse(await fs.readFile(path.join(copy, '.gemini', 'settings.json'), 'utf8')), await status(copy)],
		}).toEqual({
			on: { security: { toolSandboxing: true }, advanced: { ignoreLocalEnv: true } }, env: ['../.gemini/.env', '.gemini/.env'],
			web: 'gone', top: 'TEAM=1\n',
			again: [],
			off: [{ advanced: { ignoreLocalEnv: true, autoConfigureMemory: true } }, ''],
		});
	});

	it('leaves a copy whose .gemini is a link alone', async () => {
		await createWorktreeAt(repo, 'agent', copy);
		const users = path.join(root, 'users');
		await fs.mkdir(users);
		await fs.symlink(users, path.join(copy, '.gemini'));
		const base = (await git(repo, ['rev-parse', 'HEAD'])).trim();
		expect([await restoreContainedSettings(copy, base), await fs.readdir(users)]).toEqual([{ settings: false, policies: [], env: [] }, []]);
	});
});
