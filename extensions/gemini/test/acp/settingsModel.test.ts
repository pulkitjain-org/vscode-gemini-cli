/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { advancedCount, choicesFor, filterSections, filterSettings, helpSegments, numberProblem, parseSettingValue, resolveNls, revealTarget, sectionId, sectionTitle, settingControl, settingEntry, settingLabel, settingSections, settingTarget, type ContributedSection, type SettingRow } from '../../src/acp/settingsModel';

const sections: ContributedSection[] = [
	{
		title: '%section.agents%', order: 2, properties: {
			'gemini.agents.ownBranch': { type: 'boolean', default: false, markdownDescription: 'Start new agents on a branch of their own.' },
			'gemini.agents.defaultMode': { type: 'string', enum: ['default', 'autoEdit', 'yolo'], enumDescriptions: ['Asks', 'Edits', 'Runs'], default: 'default', description: 'What agents may do.' },
			'gemini.projects.maxRunningThreads': { type: 'integer', default: 3, minimum: 1, maximum: 8, description: 'Threads at once.', tags: ['advanced'] },
			'gemini.agents.mergeBack': { type: 'boolean', default: true, deprecationMessage: 'Use Try in Workspace.' },
		},
	},
	{ title: '%section.account%', order: 1, properties: { 'gemini.cliPath': { type: 'string', default: '', scope: 'machine', description: 'Where the CLI is.' }, 'gemini.index.include': { type: 'array', default: [], description: 'Globs.' } } },
];

describe('settings model', () => {
	it('names and types each setting from its contribution', () => {
		expect(['gemini.agents.ownBranch', 'gemini.projects.maxRunningThreads', 'gemini.cli.version', 'gemini.chat.reactions.enabled'].map(settingLabel)).toEqual(['Own branch', 'Max running threads', 'Version', 'Reactions enabled']);
		expect([{ type: 'boolean' }, { type: 'string', enum: ['a'] }, { type: 'integer' }, { type: ['string', 'null'] }, { type: 'array' }, { type: 'object' }].map(settingControl)).toEqual(['toggle', 'picker', 'number', 'text', 'list', 'json']);
	});

	it('lists the sections in their order, with every setting and its control, choices, scope and flags', () => {
		const model = settingSections(sections);
		expect(model.map(section => section.title)).toEqual(['%section.account%', '%section.agents%']);
		expect(model[1].settings).toEqual([
			{ key: 'gemini.agents.ownBranch', label: 'Own branch', help: 'Start new agents on a branch of their own.', control: 'toggle', default: false, scope: 'window', advanced: false },
			{ key: 'gemini.agents.defaultMode', label: 'Default mode', help: 'What agents may do.', control: 'picker', default: 'default', choices: [{ value: 'default', label: 'default', help: 'Asks' }, { value: 'autoEdit', label: 'autoEdit', help: 'Edits' }, { value: 'yolo', label: 'yolo', help: 'Runs' }], scope: 'window', advanced: false },
			{ key: 'gemini.projects.maxRunningThreads', label: 'Max running threads', help: 'Threads at once.', control: 'number', default: 3, minimum: 1, maximum: 8, scope: 'window', advanced: true },
			{ key: 'gemini.agents.mergeBack', label: 'Merge back', help: '', control: 'toggle', default: true, scope: 'window', advanced: false, deprecated: 'Use Try in Workspace.' },
		]);
		expect(model[0].settings.map(setting => [setting.key, setting.control, setting.scope])).toEqual([['gemini.cliPath', 'text', 'machine'], ['gemini.index.include', 'list', 'window']]);
	});

	it('hides advanced and deprecated settings until searched for, and searches keys, labels, help and choices', () => {
		const model = settingSections(sections);
		expect(filterSettings(model, '').flatMap(section => section.settings.map(setting => setting.key))).toEqual(['gemini.cliPath', 'gemini.index.include', 'gemini.agents.ownBranch', 'gemini.agents.defaultMode']);
		expect(filterSettings(model, 'threads').flatMap(section => section.settings.map(setting => setting.key))).toEqual(['gemini.projects.maxRunningThreads']);
		expect(filterSettings(model, 'merge back').flatMap(section => section.settings.map(setting => setting.key))).toEqual(['gemini.agents.mergeBack']);
		expect(filterSettings(model, 'yolo').flatMap(section => section.settings.map(setting => setting.key))).toEqual(['gemini.agents.defaultMode']);
		expect(filterSettings(model, 'nothing like this')).toEqual([]);
	});

	it('names a choice by its item label when the contribution gives one', () => {
		const [section] = settingSections([{ title: 'T', properties: { 'gemini.a': { type: 'string', enum: ['x', 'y'], enumItemLabels: ['Ex', 'Why'], default: 'x', description: 'Picks.' } } }]);
		expect(section.settings[0].choices).toEqual([{ value: 'x', label: 'Ex' }, { value: 'y', label: 'Why' }]);
	});

	it('resolves %key% strings, titles a section without its Gemini prefix, and gives it an anchor', () => {
		const strings = { 'configuration.accountTitle': 'Gemini: Account and CLI', 'configuration.a': 'Where the `gemini` command is.' };
		expect(resolveNls('%configuration.a%', strings)).toBe('Where the `gemini` command is.');
		expect(resolveNls('%configuration.missing%', strings)).toBe('%configuration.missing%');
		expect([sectionTitle('%configuration.accountTitle%', strings), sectionTitle('Gemini: Team Tools', {}), sectionTitle('Plain', {})]).toEqual(['Account and CLI', 'Team Tools', 'Plain']);
		expect([sectionId('%configuration.accountTitle%'), sectionId('%configuration.indexTitle%'), sectionId('Gemini: Team Tools'), sectionId('%%')]).toEqual(['account', 'index', 'gemini-team-tools', 'section']);
	});

	it('splits help into text and code: backticks, #gemini.key# references, links as their text, emphasis as words', () => {
		expect(helpSegments('Use `pnpm` here. See #gemini.cliPath# and [the guide](https://example.com), **always**.')).toEqual([
			{ text: 'Use ' }, { text: 'pnpm', code: true }, { text: ' here. See ' }, { text: 'gemini.cliPath', code: true }, { text: ' and the guide, always.' },
		]);
		expect(helpSegments('')).toEqual([]);
	});

	it('writes to the user\'s settings, or the workspace\'s for a resource-scoped setting with a folder open, never a machine one', () => {
		expect([settingTarget('resource', true), settingTarget('resource', false), settingTarget('window', true), settingTarget('machine', true), settingTarget('application', true)]).toEqual(['workspace', 'global', 'global', 'global', 'global']);
	});

	it('takes a control\'s value only when it fits the contribution', () => {
		const row = (control: SettingRow['control'], more: Partial<SettingRow> = {}): SettingRow => ({ key: 'gemini.x', label: 'X', help: '', control, default: undefined, scope: 'window', advanced: false, ...more });
		expect([
			parseSettingValue(row('toggle'), true), parseSettingValue(row('toggle'), 'true'),
			parseSettingValue(row('number', { minimum: 1, maximum: 8, default: 3 }), '4'), parseSettingValue(row('number', { minimum: 1, maximum: 8, default: 3 }), 9), parseSettingValue(row('number', { default: 3 }), 2.6), parseSettingValue(row('number', { default: 0.5 }), 2.6), parseSettingValue(row('number'), 'abc'),
			parseSettingValue(row('picker', { choices: [{ value: 'a', label: 'a' }] }), 'a'), parseSettingValue(row('picker', { choices: [{ value: 'a', label: 'a' }] }), 'b'),
			parseSettingValue(row('text'), 'hi'), parseSettingValue(row('text'), 1),
			parseSettingValue(row('list'), [' a ', '', 'b']), parseSettingValue(row('list'), ['a', 1]), parseSettingValue(row('list'), 'a'),
			parseSettingValue(row('json'), { a: 1 }), parseSettingValue(row('json'), [1]), parseSettingValue(row('json'), null),
		]).toEqual([
			{ value: true }, undefined,
			{ value: 4 }, undefined, { value: 3 }, { value: 2.6 }, undefined,
			{ value: 'a' }, undefined,
			{ value: 'hi' }, undefined,
			{ value: ['a', 'b'] }, undefined, undefined,
			{ value: { a: 1 } }, undefined, undefined,
		]);
	});

	it('uses a written label in place of the generated one, and marks a setting whose change restarts the agent', () => {
		const [section] = settingSections([{ title: 'T', properties: { 'gemini.approval.allowYolo': { type: 'boolean', default: false, tags: ['restartsAgent'] }, 'gemini.index.maxFileSizeKb': { type: 'number', default: 1024 }, 'gemini.cli.checkForUpdates': { type: 'boolean' }, 'gemini.app.checkForUpdates': { type: 'boolean' } } }], { 'gemini.approval.allowYolo': { label: 'Allow YOLO mode' }, 'gemini.app.checkForUpdates': { label: 'Check for GeminiCode updates' } });
		expect(section.settings.map(setting => [setting.label, setting.restarts])).toEqual([['Allow YOLO mode', true], ['Max file size kb', undefined], ['Check for updates', undefined], ['Check for GeminiCode updates', undefined]]);
	});

	it('lays a better-fitting control over a setting, still checking a new value as the contribution stores it', () => {
		const custom = { value: null, label: 'Custom', ask: true as const };
		const [section] = settingSections([{
			title: 'T', properties: {
				'gemini.inlineEdit.model': { type: 'string', default: 'latestFlash' },
				'gemini.audit.keepDays': { type: 'number', default: 90, minimum: 0 },
				'gemini.agents.branchDefaults': { type: 'object', default: {} },
			},
		}], {
			'gemini.inlineEdit.model': { control: 'picker', otherLabel: '{0}', choices: [{ value: 'latestFlash', label: 'Newest Flash' }, custom] },
			'gemini.audit.keepDays': { control: 'picker', otherLabel: '{0} days', choices: [{ value: 7, label: '7 days' }, { value: 90, label: '90 days' }] },
			'gemini.agents.branchDefaults': { control: 'fields', fields: [{ name: 'prefix', label: 'Branch prefix', control: 'text' }] },
		});
		const [model, days, defaults] = section.settings;
		expect({
			controls: section.settings.map(setting => [setting.control, setting.stored]),
			typed: [parseSettingValue(model, 'gemini-3-pro'), parseSettingValue(model, null)],
			days: [parseSettingValue(days, 45), parseSettingValue(days, -1)],
			fields: [parseSettingValue(defaults, { prefix: 'team/' }), parseSettingValue(defaults, 'team/')],
			shown: [choicesFor(model, 'latestFlash')?.map(choice => choice.label), choicesFor(model, 'gemini-3-pro')?.map(choice => choice.label), choicesFor(days, 45)?.map(choice => choice.label), choicesFor({ choices: [{ value: 'a', label: 'A' }] }, 'b')?.map(choice => choice.label)],
		}).toEqual({
			controls: [['picker', 'text'], ['picker', 'number'], ['fields', 'json']],
			typed: [{ value: 'gemini-3-pro' }, undefined],
			days: [{ value: 45 }, undefined],
			fields: [{ value: { prefix: 'team/' } }, undefined],
			shown: [['Newest Flash', 'Custom'], ['Newest Flash', 'gemini-3-pro', 'Custom'], ['7 days', '90 days', '45 days'], ['A']],
		});
	});

	it('offers "not set" as a first choice where that is not the default, clearing the entry for it and writing any other choice, the default included', () => {
		const [section] = settingSections([{ title: 'T', properties: { 'gemini.agents.defaultMode': { type: 'string', enum: ['default', 'autoEdit'], default: 'default' }, 'gemini.chat.sendWith': { type: 'string', enum: ['enter', 'cmdEnter'], default: 'enter' } } }], { 'gemini.agents.defaultMode': { unsetLabel: 'Follow the Gemini CLI' } });
		const [mode, sendWith] = section.settings;
		expect({
			choices: mode.choices?.map(choice => choice.value),
			follow: parseSettingValue(mode, null),
			chosen: parseSettingValue(mode, 'default'),
			refused: parseSettingValue(mode, 'yolo'),
			written: [settingEntry(mode, undefined, false), settingEntry(mode, 'default', false), settingEntry(sendWith, 'enter', false), settingEntry(sendWith, 'enter', true), settingEntry(sendWith, 'cmdEnter', false)],
		}).toEqual({
			choices: [null, 'default', 'autoEdit'],
			follow: { value: undefined },
			chosen: { value: 'default' },
			refused: undefined,
			written: [undefined, 'default', undefined, 'enter', 'cmdEnter'],
		});
	});

	it('shows a section\'s advanced settings once its line was pressed, and keeps a section that has only advanced ones for that line', () => {
		const model = [
			{ id: 'agents', settings: settingSections(sections)[1].settings },
			{ id: 'cli', settings: [{ key: 'gemini.cliPath', label: 'Path', help: '', advanced: true }] },
		];
		const keys = (expanded?: ReadonlySet<string>) => filterSettings(model, '', expanded).map(section => [section.id, ...section.settings.map(setting => setting.key)]);
		expect({ closed: keys(), open: keys(new Set(['agents'])), counts: model.map(advancedCount) }).toEqual({
			closed: [['agents', 'gemini.agents.ownBranch', 'gemini.agents.defaultMode'], ['cli']],
			open: [['agents', 'gemini.agents.ownBranch', 'gemini.agents.defaultMode', 'gemini.projects.maxRunningThreads'], ['cli']],
			counts: [1, 1],
		});
	});

	it('searches the sections the page builds itself by title, hint and rows', () => {
		const own = [
			{ title: 'MCP servers', hint: 'Tools agents can use.', rows: ['jira Personal stdio', 'gitlab Personal http'] },
			{ title: 'Trusted Folders', hint: 'Where the Gemini CLI loads a folder\'s own settings.', rows: ['~/code/shop Trusted'] },
			{ title: 'Gemini CLI', hint: 'Your own settings.', rows: ['Send usage statistics', 'Keep saved chats for'] },
		];
		expect(['', 'mcp', 'MCP gitlab', 'trust', 'usage statistics', 'none'].map(query => filterSections(own, query).map(section => section.shown ? section.rows.map(Number).join('') : '-'))).toEqual([
			['11', '1', '11'], ['11', '-', '-'], ['01', '-', '-'], ['-', '1', '-'], ['-', '-', '10'], ['-', '-', '-'],
		]);
	});

	it('finds where a link into the page lands: a setting by its key, with or without the prefix, or a section', () => {
		const model = [{ id: 'agents', settings: [{ key: 'gemini.agents.ownBranch' }] }, { id: 'safety', settings: [{ key: 'gemini.approval.allowYolo' }] }];
		expect(['gemini.approval.allowYolo', 'agents.ownBranch', 'safety', 'loads', 'gemini.nothing'].map(target => revealTarget(model, target, ['loads']))).toEqual([
			{ section: 'safety', key: 'gemini.approval.allowYolo' }, { section: 'agents', key: 'gemini.agents.ownBranch' }, { section: 'safety' }, { section: 'loads' }, undefined,
		]);
	});

	it('says which bounds a number field broke, for the note under it', () => {
		expect([numberProblem({ minimum: 1 }, '0'), numberProblem({ minimum: 1, maximum: 8 }, '9'), numberProblem({ maximum: 8 }, '9'), numberProblem({}, 'abc'), numberProblem({ minimum: 1 }, ''), numberProblem({ minimum: 1, maximum: 8 }, '8'), numberProblem({}, '2.5')]).toEqual([
			'atLeast', 'between', 'atMost', 'number', 'atLeast', undefined, undefined,
		]);
	});

	it('models every setting GeminiCode contributes', () => {
		const { contributes } = JSON.parse(readFileSync(path.join(__dirname, '..', '..', 'package.json'), 'utf8')) as { contributes: { configuration: ContributedSection[] } };
		const model = settingSections(contributes.configuration);
		const all = model.flatMap(section => section.settings);
		expect(all.length).toBe(contributes.configuration.reduce((n, section) => n + Object.keys(section.properties).length, 0));
		expect(all.filter(setting => !setting.help).map(setting => setting.key)).toEqual([]);
		expect(model.map(section => section.title)).toHaveLength(10);
	});
});

describe('settings model, names', () => {
	it('names two settings with the same label by their group, and shows a backticked setting reference as its key', () => {
		const model = settingSections([{ title: 'A', properties: { 'gemini.cli.checkForUpdates': { type: 'boolean', description: 'x' }, 'gemini.app.checkForUpdates': { type: 'boolean', description: 'y' }, 'gemini.mcp.allowedServers': { type: 'array', description: 'z' } } }]);
		expect(model[0].settings.map(setting => setting.label)).toEqual(['CLI: Check for updates', 'GeminiCode: Check for updates', 'Allowed servers']);
		expect(helpSegments('Off when `#gemini.approval.allowYolo#` turns it off.')).toEqual([{ text: 'Off when ' }, { text: 'gemini.approval.allowYolo', code: true }, { text: ' turns it off.' }]);
	});
});
