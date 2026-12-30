/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// @vitest-environment happy-dom

// The Settings page (webview-src/settings.ts): every contributed section in
// the side index and on the page, the search, Reset, the messages a control
// sends, and rows patched in place.

import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { HTMLButtonElement, HTMLElement, HTMLInputElement } from 'happy-dom';
import type { SettingRowView, SettingSectionView, SettingsPageView } from '../../src/host/panelProtocol';
import type { SettingsPageStrings } from '../../src/host/panelStrings';
import { hostExport, page, posted, sendToPage, startScript } from './pages';

function row(key: string, more: Partial<SettingRowView> = {}): SettingRowView {
	return { key, label: key.split('.').pop()!, help: `About ${key}.`, control: 'toggle', value: false, default: false, target: 'global', modified: false, advanced: false, ...more };
}

const sections: SettingSectionView[] = [
	{ id: 'account', title: 'Account and CLI', settings: [row('gemini.cliPath', { control: 'text', value: '', default: '', help: 'Where the `gemini` command is.' })] },
	{ id: 'agents', title: 'Agents', settings: [row('gemini.agents.ownBranch'), row('gemini.projects.maxRunningThreads', { control: 'number', value: 3, default: 3, minimum: 1, maximum: 8, advanced: true })] },
	{ id: 'chat', title: 'Chat', settings: [row('gemini.chat.sendWith', { control: 'picker', value: 'enter', default: 'enter', choices: [{ value: 'enter', label: 'Enter', help: 'Enter sends.' }, { value: 'ctrlEnter', label: 'Ctrl+Enter' }] })] },
	{ id: 'browser', title: 'Browser', settings: [row('gemini.browser.enabled', { value: true, default: true })] },
	{ id: 'index', title: 'Workspace Index and Docs', settings: [row('gemini.index.include', { control: 'list', value: ['src/**'], default: [], target: 'workspace', modified: true })] },
	{ id: 'team', title: 'Team Tools', settings: [row('gemini.team.runTeamServers', { value: true, default: true })] },
	{ id: 'safety', title: 'Safety and Limits', settings: [row('gemini.approval.allowYolo', { value: false, default: false }), row('gemini.mcp.allowedServers', { control: 'list', value: ['github'], default: [], modified: true })] },
	{ id: 'developer', title: 'Developer', settings: [row('gemini.developer.showTools', { value: true, default: false, modified: true }), row('gemini.old', { deprecated: 'Use gemini.developer.showTools.' })] },
];

function view(settings: readonly SettingSectionView[] = sections): SettingsPageView {
	return {
		settings,
		servers: [], skills: [], subagents: [], hooks: [], rules: [],
		extensions: { state: 'unavailable', message: 'Not running.' },
		memory: { state: 'unavailable', message: 'Not running.' },
		preferences: { defaultApprovalMode: 'default', defaultApprovalModeChoices: [{ value: 'default', label: 'Default' }], permanentApproval: true, planRouting: true, usageStatistics: false, keepChats: '30d', keepChatsChoices: [{ value: '30d', label: '30 days' }], tuning: [{ key: 'requestTimeoutMs', label: 'Wait for the model to start answering', hint: 'How long the Gemini CLI waits.', current: '60000', choices: [{ value: '60000', label: '60 s (the CLI\'s default)' }, { value: '180000', label: '180 s' }] }], display: '~/.gemini/settings.json' },
		contextCost: { state: 'none', folder: 'shop', folderPath: '/code/shop', readings: [], tips: [], note: 'Measuring costs model calls.' },
		developer: false,
		trust: { state: 'off', message: 'Folder trust is off.' },
	};
}

let strings: SettingsPageStrings;

beforeAll(async () => {
	strings = (await hostExport<() => SettingsPageStrings>('src/host/settingsPage.ts', 'settingsPageStrings'))();
	page.document.body.className = 'settings-page setup-page';
	page.document.body.innerHTML = `<main id="page" class="settings"></main><script type="module" data-strings='${JSON.stringify(strings).replace(/'/g, '&#39;')}'></script>`;
	let saved: unknown;
	Object.assign(globalThis, {
		acquireVsCodeApi: () => ({ postMessage: (message: { type: string }) => posted.push(message), getState: () => saved, setState: (state: unknown) => saved = state }),
	});
	await startScript('settings');
	posted.length = 0;
	sendToPage({ type: 'view', view: view() });
});

const main = () => page.document.getElementById('page') as HTMLElement;
const visibleRows = () => [...main().querySelectorAll('.row.setting')].filter(node => !(node as HTMLElement).hidden && !(node.closest('section') as HTMLElement).hidden).map(node => (node as HTMLElement).dataset.key);
const search = () => main().querySelector('.settings-search') as HTMLInputElement;

describe('the Settings page', () => {
	it('draws the lists under what agents load again only when something in them changed, not for a changed setting', () => {
		const first = main().querySelector('.settings-loads')!.children[1];
		sendToPage({ type: 'view', view: view(sections.map(section => section.id === 'browser' ? { ...section, settings: [row('gemini.browser.enabled', { value: false, default: true, modified: true })] } : section)) });
		const afterSetting = main().querySelector('.settings-loads')!.children[1];
		sendToPage({ type: 'view', view: { ...view(), developer: true } });
		const afterLists = main().querySelector('.settings-loads')!.children[1];
		sendToPage({ type: 'view', view: view() });
		expect({ kept: afterSetting === first, redrawn: afterLists !== first }).toEqual({ kept: true, redrawn: true });
	});

	it('lists every section in the side index and on the page, then Loads and the other Agent Setup pages', () => {
		const links = [...main().querySelectorAll('.settings-index .index-link')].map(link => ({ text: link.textContent, section: (link as HTMLElement).dataset.section, tab: (link as HTMLElement).dataset.tab }));
		expect({
			links,
			headings: [...main().querySelectorAll('.settings-sections h2')].map(h => h.textContent),
			loads: [...main().querySelectorAll('.settings-loads h2')].map(h => h.textContent).slice(0, 3),
			title: main().querySelector('h1')?.textContent,
		}).toEqual({
			links: [
				...sections.map(section => ({ text: section.title, section: section.id, tab: undefined })),
				{ text: 'Loads', section: 'loads', tab: undefined },
				{ text: 'Index & Docs', section: undefined, tab: 'index' },
				{ text: 'Connections', section: undefined, tab: 'connections' },
				{ text: 'Storage & Audit', section: undefined, tab: 'audit' },
			],
			headings: sections.map(section => section.title),
			loads: ['Loads', 'Context per model call', 'MCP servers'],
			title: strings.title,
		});
	});

	it('shows each setting with its key, help with code, and the control its kind calls for; advanced and deprecated ones wait for a search', () => {
		const cliPath = main().querySelector('.row.setting[data-key="gemini.cliPath"]')!;
		expect({
			visible: visibleRows(),
			name: cliPath.querySelector('.name')?.textContent,
			key: cliPath.querySelector('.tag.mono')?.textContent,
			help: [...cliPath.querySelectorAll('.setting-help > *')].map(node => `${node.tagName.toLowerCase()}:${node.textContent}`),
			controls: ['gemini.cliPath', 'gemini.agents.ownBranch', 'gemini.projects.maxRunningThreads', 'gemini.chat.sendWith', 'gemini.index.include'].map(key => {
				const node = main().querySelector(`.row.setting[data-key="${key}"]`)!;
				return node.querySelector('.switch') ? 'switch' : node.querySelector('select') ? 'select' : node.querySelector('.setting-list') ? 'list' : (node.querySelector('input') as HTMLInputElement).type;
			}),
			entries: [...main().querySelectorAll('.row.setting[data-key="gemini.index.include"] .entry input')].map(input => (input as HTMLInputElement).value),
			workspaceNote: main().querySelector('.row.setting[data-key="gemini.index.include"] .row-note')?.textContent,
		}).toEqual({
			visible: ['gemini.cliPath', 'gemini.agents.ownBranch', 'gemini.chat.sendWith', 'gemini.browser.enabled', 'gemini.index.include', 'gemini.team.runTeamServers', 'gemini.approval.allowYolo', 'gemini.mcp.allowedServers', 'gemini.developer.showTools'],
			name: 'cliPath',
			key: 'gemini.cliPath',
			help: ['span:Where the ', 'code:gemini', 'span: command is.'],
			controls: ['text', 'switch', 'number', 'select', 'list'],
			entries: ['src/**'],
			workspaceNote: 'Saved for this workspace',
		});
	});

	it('filters by search, hiding Loads and showing advanced and deprecated settings that match', () => {
		search().value = 'threads';
		search().dispatchEvent(new page.Event('input'));
		const matched = { rows: visibleRows(), loadsHidden: (main().querySelector('.settings-loads') as HTMLElement).hidden, links: [...main().querySelectorAll('.settings-index .index-link')].filter(link => !(link as HTMLElement).hidden).map(link => link.textContent) };
		search().value = 'old';
		search().dispatchEvent(new page.Event('input'));
		const deprecated = visibleRows();
		search().value = 'nothing like this';
		search().dispatchEvent(new page.Event('input'));
		const none = { rows: visibleRows(), message: (main().querySelector('.settings-no-matches') as HTMLElement).hidden ? undefined : main().querySelector('.settings-no-matches')?.textContent };
		search().value = '';
		search().dispatchEvent(new page.Event('input'));
		expect({ matched, deprecated, none, back: visibleRows().length, loadsBack: (main().querySelector('.settings-loads') as HTMLElement).hidden }).toEqual({
			matched: { rows: ['gemini.projects.maxRunningThreads'], loadsHidden: true, links: ['Agents'] },
			deprecated: ['gemini.old'],
			none: { rows: [], message: 'No settings match "nothing like this".' },
			back: 9,
			loadsBack: false,
		});
	});

	it('shows Reset only on a changed setting', () => {
		const reset = (key: string) => (main().querySelector(`.row.setting[data-key="${key}"] .reset`) as HTMLElement).hidden;
		expect({
			yoloNoteHidden: (main().querySelector('.row.setting[data-key="gemini.approval.allowYolo"] .row-note') as HTMLElement).hidden,
			yolo: reset('gemini.approval.allowYolo'),
			servers: reset('gemini.mcp.allowedServers'),
			showTools: reset('gemini.developer.showTools'),
		}).toEqual({ yoloNoteHidden: true, yolo: true, servers: false, showTools: false });
	});

	it('posts a setting\'s new value when a control changes, and Reset', () => {
		posted.length = 0;
		(main().querySelector('.row.setting[data-key="gemini.agents.ownBranch"] .switch') as HTMLButtonElement).click();
		const sendWith = main().querySelector('.row.setting[data-key="gemini.chat.sendWith"] select') as unknown as { value: string; dispatchEvent(event: unknown): void };
		sendWith.value = '1';
		sendWith.dispatchEvent(new page.Event('change'));
		const threads = main().querySelector('.row.setting[data-key="gemini.projects.maxRunningThreads"] input') as HTMLInputElement;
		threads.value = '5';
		threads.dispatchEvent(new page.Event('change'));
		const entry = main().querySelector('.row.setting[data-key="gemini.index.include"] .entry input') as HTMLInputElement;
		entry.value = 'lib/**';
		entry.dispatchEvent(new page.Event('change'));
		(main().querySelector('.row.setting[data-key="gemini.developer.showTools"] .reset') as HTMLButtonElement).click();
		(main().querySelector('.settings-index .index-link[data-tab="connections"]') as HTMLButtonElement).click();
		expect(posted).toEqual([
			{ type: 'setSetting', key: 'gemini.agents.ownBranch', value: true },
			{ type: 'setSetting', key: 'gemini.chat.sendWith', value: 'ctrlEnter' },
			{ type: 'setSetting', key: 'gemini.projects.maxRunningThreads', value: 5 },
			{ type: 'setSetting', key: 'gemini.index.include', value: ['lib/**'] },
			{ type: 'resetSetting', key: 'gemini.developer.showTools' },
			{ type: 'openTab', tab: 'connections' },
		]);
	});

	it('offers the numbers the CLI is tuned by with the host\'s words, and posts a pick as a number', () => {
		sendToPage({ type: 'view', view: view() });
		// The page's own menu takes the id; the select behind it holds the choice.
		const row = (main().querySelector('#tuning-requestTimeoutMs') as HTMLElement).closest('.row') as HTMLElement;
		const select = row.querySelector('select') as unknown as { value: string; querySelectorAll(selector: string): Iterable<{ textContent: string }>; dispatchEvent(event: unknown): void };
		posted.length = 0;
		select.value = '180000';
		select.dispatchEvent(new page.Event('change'));
		expect({ label: row.querySelector('.name')!.textContent, hint: row.querySelector('.row-detail')!.textContent, options: Array.from(select.querySelectorAll('option')).map(option => option.textContent), posted }).toEqual({
			label: 'Wait for the model to start answering', hint: 'How long the Gemini CLI waits.', options: ['60 s (the CLI\'s default)', '180 s'],
			posted: [{ type: 'setPreference', key: 'requestTimeoutMs', value: 180000 }],
		});
	});

	it('patches rows in place when the host sends the view again, keeping the search', () => {
		const before = main().querySelector('.row.setting[data-key="gemini.agents.ownBranch"]')!;
		search().value = 'branch';
		search().dispatchEvent(new page.Event('input'));
		const changed = sections.map(section => ({ ...section, settings: section.settings.map(setting => setting.key === 'gemini.agents.ownBranch' ? { ...setting, value: true, modified: true } : setting) }));
		sendToPage({ type: 'view', view: view(changed) });
		const after = main().querySelector('.row.setting[data-key="gemini.agents.ownBranch"]')!;
		expect({
			same: before === after,
			on: after.querySelector('.switch')?.getAttribute('aria-checked'),
			reset: (after.querySelector('.reset') as HTMLElement).hidden,
			search: search().value,
			visible: visibleRows(),
		}).toEqual({ same: true, on: 'true', reset: false, search: 'branch', visible: ['gemini.agents.ownBranch'] });
	});

	it('lists Context per model call\'s readings as the CLI reported them, one row per test prompt, with the tips in words', () => {
		search().value = '';
		search().dispatchEvent(new page.Event('input'));
		sendToPage({
			type: 'view', view: {
				...view(), developer: true, contextCost: {
					state: 'ready', folder: 'shop', folderPath: '/code/shop', total: 64_740, measured: '2 hours ago, counted with gemini-3.1-flash-lite',
					readings: [{ label: 'Empty folder', tokens: 9_620 }, { label: 'This folder', tokens: 32_209 }, { label: 'This folder with gitlab', tokens: 52_743 }, { label: 'Everything agents get', tokens: 64_740 }],
					tips: ['gitlab accounts for much of it.'],
					note: 'Runs 5 test prompts.',
				},
			},
		});
		const section = main().querySelector('.context-cost')!.closest('section')!;
		expect({
			total: section.querySelector('.context-total .row-title')?.textContent,
			rows: [...section.querySelectorAll('.context-part')].map(row => [row.querySelector('.row-title')?.textContent, row.querySelector('.mono')?.textContent]),
			tips: [...section.querySelectorAll('.context-tip')].map(row => row.textContent),
			note: section.querySelector('.context-note span')?.textContent,
			bar: section.querySelector('.context-bar'),
		}).toEqual({
			total: '64,740 tokens in every model call',
			rows: [['Empty folder', '9,620'], ['This folder', '32,209'], ['This folder with gitlab', '52,743'], ['Everything agents get', '64,740']],
			tips: ['gitlab accounts for much of it.'],
			note: 'Runs 5 test prompts.',
			bar: null,
		});
	});
});

describe('the Settings page\'s controls', () => {
	it('let a picker row\'s menu go with the row, and set no native title', () => {
		// The document listeners a view's arrival removes: the Loads sections draw their own menus again each time; a row gone removes its own on top.
		const removals = (next: SettingsPageView) => {
			const removed = vi.spyOn(page.document, 'removeEventListener');
			sendToPage({ type: 'view', view: next });
			const types = removed.mock.calls.map(([type]) => type);
			removed.mockRestore();
			return { mousedown: types.filter(type => type === 'mousedown').length, scroll: types.filter(type => type === 'scroll').length };
		};
		sendToPage({ type: 'view', view: view() });
		const same = removals(view());
		const fewer = removals(view(sections.filter(section => section.id !== 'chat')));
		const titled = main().querySelectorAll('[title]').length;
		sendToPage({ type: 'view', view: view() });
		const picker = main().querySelector('[data-key="gemini.chat.sendWith"] .select-menu-button') as HTMLElement;
		expect({ gone: { mousedown: fewer.mousedown - same.mousedown, scroll: fewer.scroll - same.scroll }, titled, picker: picker.dataset.tip }).toEqual({ gone: { mousedown: 1, scroll: 1 }, titled: 0, picker: 'Enter sends.' });
	});

	it('lists subagents with a switch each, Approve on a project file not yet approved, and the reason on a file the CLI would refuse', () => {
		sendToPage({
			type: 'view', view: {
				...view(), subagents: [
					{ name: 'test-writer', description: 'Writes tests.', scope: 'Personal', file: '/home/.gemini/agents/test-writer.md', enabled: true, settingsFile: '/home/.gemini/settings.json' },
					{ name: 'api-reviewer', description: 'Reviews handlers.', scope: 'shop', file: '/code/shop/.gemini/agents/api-reviewer.md', enabled: true, settingsFile: '/code/shop/.gemini/settings.json', needsApproval: true },
					{ name: 'notes.md', description: '', scope: 'Personal', file: '/home/.gemini/agents/notes.md', enabled: false, settingsFile: '/home/.gemini/settings.json', problem: 'Not loaded: the file has no description.' },
				],
			},
		});
		const rows = [...main().querySelectorAll('.row.subagent')];
		posted.length = 0;
		(rows[0].querySelector('.switch') as HTMLButtonElement).click();
		[...rows[1].querySelectorAll('button')].find(b => b.textContent === strings.approve)!.click();
		const shown = rows.map(row => ({
			name: row.querySelector('.name')?.textContent,
			tags: [...row.querySelectorAll('.tag')].map(tag => tag.textContent),
			lines: [...row.querySelectorAll('.row-detail, .row-problem')].map(line => line.textContent),
			off: (row.querySelector('.switch') as HTMLButtonElement).disabled,
			buttons: [...row.querySelectorAll('button:not(.switch):not(.icon-button)')].map(b => b.textContent),
		}));
		sendToPage({ type: 'view', view: view() });
		expect({ shown, posted: [...posted], empty: main().querySelector('.row.subagent') === null }).toEqual({
			shown: [
				{ name: '@test-writer', tags: ['Personal'], lines: ['Writes tests.'], off: false, buttons: [] },
				{ name: '@api-reviewer', tags: ['shop', strings.needsApproval], lines: ['Reviews handlers.', strings.approvalHint], off: false, buttons: [strings.approve] },
				{ name: 'notes.md', tags: ['Personal'], lines: ['Not loaded: the file has no description.'], off: true, buttons: [] },
			],
			posted: [
				{ type: 'toggleSubagent', file: '/home/.gemini/settings.json', name: 'test-writer', enabled: false },
				{ type: 'approveSubagent', file: '/code/shop/.gemini/agents/api-reviewer.md' },
			],
			empty: true,
		});
	});
});
