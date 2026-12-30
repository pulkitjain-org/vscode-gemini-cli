/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readSettingsFile } from '../../src/acp/projectSettings';
import { acknowledgementsFile, acknowledgeSubagent, carryAcknowledgements, dropAcknowledgements, hasSubagentsFolder, isAcknowledged, mayMentionSubagent, readAcknowledgements, subagentsFolder } from '../../src/acp/subagentFiles';
import { availableSubagents, loadSubagents, mentionedSubagent, parseSubagent, setSubagentEnabled, subagentEnabled, subagentHash, subagentPrompt, subagentTemplate } from '../../src/acp/subagents';

let dir: string;
beforeEach(async () => { dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'subagents-'))); });
afterEach(() => fs.rm(dir, { recursive: true, force: true }));

async function write(file: string, text: string): Promise<void> {
	await fs.mkdir(path.dirname(file), { recursive: true });
	await fs.writeFile(file, text);
}

describe('subagents', () => {
	it('reads front matter and says why the CLI would refuse a file', () => {
		expect([
			parseSubagent('---\nname: test-writer\ndescription: Writes tests. # and runs them\ntools:\n  - read_file\n---\nYou write tests.'),
			parseSubagent('---\nname: x\ndescription: "Use for C# code"\nmodel: inherit\n---'),
			parseSubagent('---\nname: x\ndescription: >\n  Folded\n  text\n---\n'),
			parseSubagent('# No front matter'),
			parseSubagent('---\nname: Bad Name\ndescription: d\n---\n'),
			parseSubagent('---\nname: x\n---\n'),
			parseSubagent('---\nname: x\ndescription: d\ncolour: red\n---\n'),
			parseSubagent('---\nkind: remote\nname: far\nagent_card_url: https://example.com/card\n---\n'),
			parseSubagent('---\n- name: far\n  agent_card_url: https://example.com/card\n---\n'),
		]).toEqual([
			{ name: 'test-writer', description: 'Writes tests.', remote: false },
			{ name: 'x', description: 'Use for C# code', remote: false },
			{ name: 'x', description: 'Folded text', remote: false },
			{ name: '', description: '', remote: false, problem: { kind: 'frontmatter' } },
			{ name: 'Bad Name', description: 'd', remote: false, problem: { kind: 'name' } },
			{ name: 'x', description: '', remote: false, problem: { kind: 'description' } },
			{ name: 'x', description: 'd', remote: false, problem: { kind: 'key', key: 'colour' } },
			{ name: 'far', description: '', remote: true },
			{ name: '', description: '', remote: true },
		]);
	});

	it('a new subagent\'s template is a file the CLI would load', () => {
		expect(parseSubagent(subagentTemplate('api-reviewer', 'Reviews  REST\nhandlers.'))).toEqual({ name: 'api-reviewer', description: 'Reviews REST handlers.', remote: false });
	});

	it('lists a folder\'s definitions, with the ones the CLI skips left out', async () => {
		const folder = subagentsFolder(dir);
		const good = subagentTemplate('test-writer', 'Writes tests.');
		await write(path.join(folder, 'test-writer.md'), good);
		await write(path.join(folder, 'broken.md'), 'no front matter');
		await write(path.join(folder, '_draft.md'), subagentTemplate('draft', 'Skipped by its name.'));
		await write(path.join(folder, 'notes.txt'), 'not a definition');
		await write(path.join(folder, 'far.md'), '---\nkind: remote\nname: far\nagent_card_url: https://example.com/card\n---\n');
		await write(path.join(folder, 'nested', 'deep.md'), subagentTemplate('deep', 'Not read: the CLI reads one level.'));
		expect({
			found: (await loadSubagents(folder, false)).map(a => ({ ...a, file: path.basename(a.file) })),
			missing: await loadSubagents(path.join(dir, 'none'), true),
		}).toEqual({
			found: [
				{ name: 'broken.md', description: '', file: 'broken.md', personal: false, hash: subagentHash('no front matter'), problem: { kind: 'frontmatter' } },
				{ name: 'test-writer', description: 'Writes tests.', file: 'test-writer.md', personal: false, hash: subagentHash(good) },
			],
			missing: [],
		});
	});

	it('switches one off and on in a settings file, keeping its other overrides', async () => {
		const file = path.join(dir, 'settings.json');
		await write(file, JSON.stringify({ model: { name: 'm' }, agents: { overrides: { reviewer: { modelConfig: { model: 'x' } } } } }));
		const states: unknown[] = [subagentEnabled(await readSettingsFile(file), 'reviewer')];
		await setSubagentEnabled(file, 'reviewer', false);
		await setSubagentEnabled(file, 'writer', false);
		states.push(await readSettingsFile(file));
		await setSubagentEnabled(file, 'reviewer', true);
		await setSubagentEnabled(file, 'writer', true);
		states.push(await readSettingsFile(file));
		await setSubagentEnabled(file, 'writer', false);
		await setSubagentEnabled(file, 'reviewer', false);
		states.push(subagentEnabled(await readSettingsFile(file), 'reviewer'), subagentEnabled(await readSettingsFile(file), 'writer'), subagentEnabled(await readSettingsFile(file), 'other'));
		expect(states).toEqual([
			undefined,
			{ model: { name: 'm' }, agents: { overrides: { reviewer: { modelConfig: { model: 'x' }, enabled: false }, writer: { enabled: false } } } },
			{ model: { name: 'm' }, agents: { overrides: { reviewer: { modelConfig: { model: 'x' } } } } },
			false, false, undefined,
		]);
	});

	it('removes the agents key once nothing is left in it', async () => {
		const file = path.join(dir, 'settings.json');
		await write(file, JSON.stringify({ agents: { overrides: { writer: { enabled: false } } } }));
		await setSubagentEnabled(file, 'writer', true);
		expect(await readSettingsFile(file)).toEqual({});
	});

	it('acknowledges a file as the CLI records it, and only that exact file', async () => {
		const file = acknowledgementsFile(path.join(dir, '.gemini'));
		const project = path.join(dir, 'shop');
		const agent = { name: 'api-reviewer', hash: subagentHash('one') };
		const before = isAcknowledged(await readAcknowledgements(file), project, agent);
		await acknowledgeSubagent(file, project, agent);
		const record = await readAcknowledgements(file);
		expect({
			before,
			text: await fs.readFile(file, 'utf8'),
			same: isAcknowledged(record, project, agent),
			changed: isAcknowledged(record, project, { name: 'api-reviewer', hash: subagentHash('two') }),
			elsewhere: isAcknowledged(record, path.join(dir, 'other'), agent),
		}).toEqual({
			before: false,
			text: JSON.stringify({ [project]: { 'api-reviewer': agent.hash } }, undefined, 2),
			same: true, changed: false, elsewhere: false,
		});
	});

	it('carries a project\'s acknowledgements to a worktree and drops them with it', async () => {
		const file = acknowledgementsFile(path.join(dir, '.gemini'));
		const project = path.join(dir, 'shop');
		const worktree = path.join(dir, 'worktrees', 'shop-fix');
		await write(file, JSON.stringify({ [project]: { a: 'h1', b: 'h2' }, [worktree]: { a: 'old', c: 'h3' }, [path.join(worktree, 'web')]: { d: 'h4' }, [`${worktree}-2`]: { e: 'h5' }, junk: 'not a record' }));
		await carryAcknowledgements(file, project, worktree);
		const carried = await readAcknowledgements(file);
		await carryAcknowledgements(file, path.join(dir, 'unknown'), worktree);
		await dropAcknowledgements(file, worktree);
		expect({ carried, dropped: await readAcknowledgements(file) }).toEqual({
			carried: { [project]: { a: 'h1', b: 'h2' }, [worktree]: { a: 'h1', b: 'h2', c: 'h3' }, [path.join(worktree, 'web')]: { d: 'h4' }, [`${worktree}-2`]: { e: 'h5' } },
			dropped: { [project]: { a: 'h1', b: 'h2' }, [`${worktree}-2`]: { e: 'h5' } },
		});
	});

	it('keeps every approval when several are recorded together', async () => {
		const file = acknowledgementsFile(path.join(dir, '.gemini'));
		const project = path.join(dir, 'shop');
		await write(file, JSON.stringify({ [project]: { a: 'h1' } }));
		await Promise.all(['one', 'two', 'three'].map(name => carryAcknowledgements(file, project, path.join(dir, 'worktrees', name))));
		expect(Object.keys(await readAcknowledgements(file)).map(root => path.basename(root)).sort()).toEqual(['one', 'shop', 'three', 'two']);
	});

	it('leaves the record alone when there is nothing to change', async () => {
		const file = acknowledgementsFile(path.join(dir, '.gemini'));
		await carryAcknowledgements(file, path.join(dir, 'shop'), path.join(dir, 'tree'));
		await dropAcknowledgements(file, path.join(dir, 'tree'));
		expect(await fs.access(file).then(() => true, () => false)).toBe(false);
	});

	it('sends a picked subagent\'s task through invoke_agent', () => {
		expect([subagentPrompt('test-writer', '  cover the discount rule '), subagentPrompt('test-writer', '')]).toEqual([
			'Use the invoke_agent tool to hand this task to the "test-writer" subagent. Put everything it needs to know in the prompt you send it.\n\ncover the discount rule',
			'Use the invoke_agent tool to hand this task to the "test-writer" subagent. Put everything it needs to know in the prompt you send it.',
		]);
	});

	it('finds the subagent a message asks for by @name', () => {
		const names = ['test-writer', 'api_reviewer'];
		const texts = ['@test-writer cover the rule', 'ask @api_reviewer, then stop', 'mail me@test-writer', 'install @types/node', '@unknown do it', '(@test-writer)'];
		expect({ named: texts.map(text => mentionedSubagent(text, names)), may: texts.map(mayMentionSubagent) }).toEqual({
			named: ['test-writer', 'api_reviewer', undefined, undefined, undefined, undefined],
			may: [true, true, false, false, true, false],
		});
	});

	it('offers what a session would load: acknowledged project files first, nothing switched off', async () => {
		const gemini = path.join(dir, 'home', '.gemini');
		const project = path.join(dir, 'shop');
		const text = (name: string, description: string) => subagentTemplate(name, description);
		await write(path.join(gemini, 'agents', 'writer.md'), text('writer', 'Personal writer.'));
		await write(path.join(gemini, 'agents', 'notes.md'), text('notes', 'Personal notes.'));
		await write(path.join(gemini, 'agents', 'off.md'), text('off', 'Switched off.'));
		await write(path.join(gemini, 'agents', 'broken.md'), 'no front matter');
		await write(path.join(gemini, 'settings.json'), JSON.stringify({ agents: { overrides: { off: { enabled: false }, 'project-off': { enabled: false } } } }));
		await write(path.join(project, '.gemini', 'agents', 'writer.md'), text('writer', 'Project writer.'));
		await write(path.join(project, '.gemini', 'agents', 'pending.md'), text('pending', 'Not approved.'));
		await write(path.join(project, '.gemini', 'agents', 'project-off.md'), text('project-off', 'Off in the personal file.'));
		await write(path.join(project, '.gemini', 'settings.json'), JSON.stringify({ agents: { overrides: { notes: { enabled: false } } } }));
		const file = acknowledgementsFile(gemini);
		for (const name of ['writer', 'project-off']) {
			await acknowledgeSubagent(file, project, { name, hash: subagentHash(text(name, name === 'writer' ? 'Project writer.' : 'Off in the personal file.')) });
		}
		const names = async (root: string | undefined, trusted: boolean) => (await availableSubagents(root, gemini, trusted)).map(a => `${a.name}: ${a.description}`);
		expect({
			project: await names(project, true),
			untrusted: await names(project, false),
			none: await names(undefined, true),
			home: await names(path.join(dir, 'home'), true),
			folders: [await hasSubagentsFolder(project, gemini), await hasSubagentsFolder(undefined, gemini), await hasSubagentsFolder(path.join(dir, 'other'), path.join(dir, 'nobody', '.gemini'))],
		}).toEqual({
			project: ['writer: Project writer.'],
			untrusted: ['notes: Personal notes.', 'writer: Personal writer.'],
			none: ['notes: Personal notes.', 'writer: Personal writer.'],
			home: ['notes: Personal notes.', 'writer: Personal writer.'],
			folders: [true, true, false],
		});
	});
});
