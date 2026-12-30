/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// @vitest-environment happy-dom

// The Settings page (webview-src/settings.ts): every contributed section in
// the side index and on the page with the page's own among them, the search
// over both, the rows' menus, the messages a control sends, and rows patched
// in place.

import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { Element, HTMLButtonElement, HTMLElement, HTMLInputElement } from 'happy-dom';
import type { SettingRowView, SettingSectionView, SettingsPageView } from '../../src/host/panelProtocol';
import type { SettingsPageStrings } from '../../src/host/panelStrings';
import { hostExport, page, posted, sendToPage, startScript } from './pages';

function row(key: string, more: Partial<SettingRowView> = {}): SettingRowView {
	return { key, label: key.split('.').pop()!, help: `About ${key}.`, control: 'toggle', value: false, default: false, target: 'global', modified: false, advanced: false, ...more };
}

const sections: SettingSectionView[] = [
	{ id: 'account', title: 'Account', settings: [row('gemini.cliPath', { control: 'text', value: '', default: '', help: 'Where the `gemini` command is.', label: 'Gemini CLI path', restarts: true })] },
	{ id: 'agents', title: 'Agents', settings: [row('gemini.agents.ownBranch'), row('gemini.projects.maxRunningThreads', { control: 'number', value: 3, default: 3, minimum: 1, maximum: 8, advanced: true })] },
	{ id: 'safety', title: 'Permissions and safety', trust: true, settings: [row('gemini.approval.allowYolo', { value: false, default: false }), row('gemini.mcp.allowedServers', { control: 'list', value: ['github'], default: [], modified: true })] },
	{ id: 'chat', title: 'Chat', settings: [row('gemini.chat.sendWith', { control: 'picker', value: 'enter', default: 'enter', choices: [{ value: 'enter', label: 'Enter', help: 'Enter sends.' }, { value: 'ctrlEnter', label: 'Ctrl+Enter' }] })] },
	{ id: 'notifications', title: 'Notifications and window', links: [{ id: 'appearance', label: 'Appearance' }], settings: [row('gemini.keepAwake', { value: true, default: true })] },
	{ id: 'browser', title: 'Browser', settings: [row('gemini.browser.enabled', { value: true, default: true })] },
	{ id: 'index', title: 'Index and docs', settings: [row('gemini.index.include', { control: 'list', value: ['src/**'], default: [], target: 'workspace', modified: true })] },
	{ id: 'team', title: 'Team tools', settings: [row('gemini.team.runTeamServers', { value: true, default: true })] },
	{ id: 'storage', title: 'Storage', below: true, links: [{ id: 'audit', label: 'Storage & Audit' }], settings: [row('gemini.audit.keepDays', { control: 'picker', value: 90, default: 90, choices: [{ value: 7, label: '7 days' }, { value: 90, label: '90 days' }] })] },
	{ id: 'developer', title: 'Developer', below: true, settings: [row('gemini.developer.showTools', { value: true, default: false, modified: true }), row('gemini.old', { deprecated: 'Use gemini.developer.showTools.' })] },
];

function view(settings: readonly SettingSectionView[] = sections): SettingsPageView {
	return {
		settings,
		servers: [{ name: 'jira', scope: 'Personal', transport: 'stdio', target: 'npx jira-mcp', file: '/home/.gemini/settings.json', enabled: true }, { name: 'gitlab', scope: 'Personal', transport: 'http', target: 'https://gitlab.example.com/mcp', file: '/home/.gemini/settings.json', enabled: true }],
		skills: [], subagents: [], hooks: [], rules: [],
		extensions: { state: 'unavailable', message: 'Not running.' },
		memory: { state: 'unavailable', message: 'Not running.' },
		preferences: { defaultApprovalMode: 'default', permanentApproval: true, planRouting: true, usageStatistics: false, keepChats: '30d', keepChatsChoices: [{ value: '30d', label: '30 days' }], tuning: [{ key: 'requestTimeoutMs', label: 'Wait for the model to start answering', hint: 'How long the Gemini CLI waits.', current: '60000', choices: [{ value: '60000', label: '60 s (the CLI\'s default)' }, { value: '180000', label: '180 s' }] }], display: '~/.gemini/settings.json', changed: ['usageStatistics'] },
		contextCost: { state: 'none', folder: 'shop', folderPath: '/code/shop', readings: [], tips: [], note: 'Measuring costs model calls.' },
		developer: false,
		trust: { state: 'ready', rows: [{ folder: '~/code/shop', status: 'Trusted', tone: 'ok', rule: '/home/code/shop' }] },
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
const type = (text: string) => {
	search().value = text;
	search().dispatchEvent(new page.Event('input'));
};
const shown = (selector: string) => [...main().querySelectorAll(selector)].filter(node => !(node as HTMLElement).hidden && !(node.closest('[hidden]'))).map(node => node.textContent);
/** Opens the menu behind a row's or the header's "..." button and returns its rows' names. */
const menuOf = (more: Element) => {
	(more as HTMLButtonElement).click();
	return [...page.document.querySelectorAll('.settings-more-menu .menu-row')] as HTMLElement[];
};
const rowOf = (key: string) => main().querySelector(`.row.setting[data-key="${key}"]`)!;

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

	it('lists the sections in the page\'s order, in the side index and on the page: the Gemini CLI and what agents load between Team tools and Storage', () => {
		const links = [...main().querySelectorAll('.settings-index .index-link')].map(link => ({ text: link.textContent, section: (link as HTMLElement).dataset.section, tab: (link as HTMLElement).dataset.tab }));
		expect({
			links,
			headings: [...main().querySelectorAll('.settings-sections > section > .section-header h2, .settings-cli h2, .settings-loads-header h2')].map(h => h.textContent),
			loads: [...main().querySelectorAll('.settings-loads h2')].map(h => h.textContent),
			trustIn: main().querySelector('.trust-section')?.closest('section[id]')?.id,
			title: main().querySelector('h1')?.textContent,
		}).toEqual({
			links: [
				...sections.slice(0, 8).map(section => ({ text: section.title, section: section.id, tab: undefined })),
				{ text: 'Gemini CLI', section: 'cli', tab: undefined },
				{ text: 'What agents load', section: 'loads', tab: undefined },
				...sections.slice(8).map(section => ({ text: section.title, section: section.id, tab: undefined })),
				{ text: 'Index & Docs', section: undefined, tab: 'index' },
				{ text: 'Connections', section: undefined, tab: 'connections' },
				{ text: 'Storage & Audit', section: undefined, tab: 'audit' },
			],
			headings: [...sections.slice(0, 8).map(section => section.title), 'Gemini CLI', 'What agents load', 'Storage', 'Developer'],
			loads: ['What agents load', 'Rules', 'Memory', 'Skills', 'Subagents', 'MCP servers', 'Hooks', 'Extensions', 'Context per model call'],
			trustIn: 'section-safety',
			title: strings.title,
		});
	});

	it('shows each setting with its written name and no key, a badge when it restarts the agent, help with code, and the control its kind calls for', () => {
		const cliPath = rowOf('gemini.cliPath');
		expect({
			visible: visibleRows(),
			name: cliPath.querySelector('.name')?.textContent,
			tags: [...cliPath.querySelectorAll('.tag')].map(tag => tag.textContent),
			keyShown: main().querySelector('.settings-sections')!.textContent!.includes('gemini.cliPath'),
			help: [...cliPath.querySelectorAll('.setting-help > *')].map(node => `${node.tagName.toLowerCase()}:${node.textContent}`),
			controls: ['gemini.cliPath', 'gemini.agents.ownBranch', 'gemini.projects.maxRunningThreads', 'gemini.chat.sendWith', 'gemini.index.include'].map(key => {
				const node = rowOf(key);
				return node.querySelector('.switch') ? 'switch' : node.querySelector('select') ? 'select' : node.querySelector('.setting-list') ? 'list' : (node.querySelector('input') as HTMLInputElement).type;
			}),
			entries: [...main().querySelectorAll('.row.setting[data-key="gemini.index.include"] .entry input')].map(input => (input as HTMLInputElement).value),
			workspaceNote: rowOf('gemini.index.include').querySelector('.row-note')?.textContent,
		}).toEqual({
			visible: ['gemini.cliPath', 'gemini.agents.ownBranch', 'gemini.approval.allowYolo', 'gemini.mcp.allowedServers', 'gemini.chat.sendWith', 'gemini.keepAwake', 'gemini.browser.enabled', 'gemini.index.include', 'gemini.team.runTeamServers', 'gemini.audit.keepDays', 'gemini.developer.showTools'],
			name: 'Gemini CLI path',
			tags: [strings.restartsAgent],
			keyShown: false,
			help: ['span:Where the ', 'code:gemini', 'span: command is.'],
			controls: ['text', 'switch', 'number', 'select', 'list'],
			entries: ['src/**'],
			workspaceNote: 'Saved for this workspace',
		});
	});

	it('searches the settings by key and words, and the page\'s own sections by title, hint and rows', () => {
		const state = () => ({ rows: visibleRows(), own: shown('.own-section h2'), ownRows: shown('.own-section .rows > .row .name, .own-section .trust-folder'), links: shown('.settings-index .index-link'), message: shown('.settings-no-matches')[0] });
		type('threads');
		const advanced = state();
		type('gemini.old');
		const deprecated = state().rows;
		type('mcp');
		const mcp = state();
		type('mcp gitlab');
		const oneServer = state().ownRows;
		type('trust');
		const trust = state();
		type('usage statistics');
		const cli = state();
		type('nothing like this');
		const none = state();
		type('');
		expect({ advanced, deprecated, mcp, oneServer, trust, cli, none, back: visibleRows().length, ownBack: shown('.own-section h2').length }).toEqual({
			advanced: { rows: ['gemini.projects.maxRunningThreads'], own: [], ownRows: [], links: ['Agents'], message: undefined },
			deprecated: ['gemini.old'],
			mcp: { rows: ['gemini.mcp.allowedServers'], own: ['Trusted Folders', 'MCP servers', 'Extensions'], ownRows: ['~/code/shop', 'jira', 'gitlab'], links: ['Permissions and safety', 'What agents load'], message: undefined },
			oneServer: ['gitlab'],
			trust: { rows: [], own: ['Trusted Folders', 'Gemini CLI', 'MCP servers', 'Hooks'], ownRows: ['~/code/shop', strings.permanentApproval, 'jira', 'gitlab'], links: ['Permissions and safety', 'Gemini CLI', 'What agents load'], message: undefined },
			cli: { rows: [], own: ['Gemini CLI'], ownRows: [strings.usageStatistics], links: ['Gemini CLI'], message: undefined },
			none: { rows: [], own: [], ownRows: [], links: [], message: 'No settings match "nothing like this".' },
			back: 11,
			ownBack: 10,
		});
	});

	it('shows a section\'s advanced settings from its Show advanced line, and hides them again', () => {
		const line = main().querySelector('#section-agents .show-advanced') as HTMLButtonElement;
		const before = { text: line.textContent, others: shown('.show-advanced').length, threads: (rowOf('gemini.projects.maxRunningThreads') as HTMLElement).hidden };
		line.click();
		const open = { text: line.textContent, threads: (rowOf('gemini.projects.maxRunningThreads') as HTMLElement).hidden };
		line.click();
		expect({ before, open, after: (rowOf('gemini.projects.maxRunningThreads') as HTMLElement).hidden }).toEqual({
			before: { text: strings.showAdvancedOne, others: 1, threads: true },
			open: { text: strings.hideAdvanced, threads: false },
			after: true,
		});
	});

	it('offers Copy Setting ID in every row\'s menu, and Reset only on a changed setting', () => {
		const names = (key: string) => {
			const rows = menuOf(rowOf(key).querySelector('.more')!).map(row => row.querySelector('.menu-name')?.textContent ?? row.textContent);
			(rowOf(key).querySelector('.more') as HTMLButtonElement).click();
			return rows;
		};
		expect({
			yoloNoteHidden: (rowOf('gemini.approval.allowYolo').querySelector('.row-note') as HTMLElement).hidden,
			yolo: names('gemini.approval.allowYolo'),
			showTools: names('gemini.developer.showTools'),
		}).toEqual({ yoloNoteHidden: true, yolo: [strings.copySettingId], showTools: [strings.copySettingId, strings.reset] });
	});

	it('posts a setting\'s new value when a control changes, and what the menus and links ask for', () => {
		posted.length = 0;
		(rowOf('gemini.agents.ownBranch').querySelector('.switch') as HTMLButtonElement).click();
		const sendWith = rowOf('gemini.chat.sendWith').querySelector('select') as unknown as { value: string; dispatchEvent(event: unknown): void };
		sendWith.value = '1';
		sendWith.dispatchEvent(new page.Event('change'));
		const threads = rowOf('gemini.projects.maxRunningThreads').querySelector('input') as HTMLInputElement;
		threads.value = '5';
		threads.dispatchEvent(new page.Event('change'));
		const entry = rowOf('gemini.index.include').querySelector('.entry input') as HTMLInputElement;
		entry.value = 'lib/**';
		entry.dispatchEvent(new page.Event('change'));
		const menu = menuOf(rowOf('gemini.developer.showTools').querySelector('.more')!);
		menu[1].click();
		menuOf(rowOf('gemini.developer.showTools').querySelector('.more')!)[0].click();
		(main().querySelector('#section-notifications .section-links button') as HTMLButtonElement).click();
		(main().querySelector('#section-storage .section-links button') as HTMLButtonElement).click();
		menuOf(main().querySelector('.settings-header .more')!)[0].click();
		menuOf(main().querySelector('.settings-cli .more')!)[0].click();
		(main().querySelector('.settings-index .index-link[data-tab="connections"]') as HTMLButtonElement).click();
		expect({ posted: [...posted], restartButton: main().querySelector('.settings-header .secondary'), cliResets: main().querySelectorAll('.settings-cli .more').length }).toEqual({
			posted: [
				{ type: 'setSetting', key: 'gemini.agents.ownBranch', value: true },
				{ type: 'setSetting', key: 'gemini.chat.sendWith', value: 'ctrlEnter' },
				{ type: 'setSetting', key: 'gemini.projects.maxRunningThreads', value: 5 },
				{ type: 'setSetting', key: 'gemini.index.include', value: ['lib/**'] },
				{ type: 'resetSetting', key: 'gemini.developer.showTools' },
				{ type: 'copySettingId', key: 'gemini.developer.showTools' },
				{ type: 'appearance' },
				{ type: 'openTab', tab: 'audit' },
				{ type: 'restart' },
				{ type: 'resetPreference', key: 'usageStatistics' },
				{ type: 'openTab', tab: 'connections' },
			],
			restartButton: null,
			cliResets: 1,
		});
	});

	it('marks a number that cannot be saved and says what can, sending nothing, until a number that fits is typed', () => {
		const node = rowOf('gemini.projects.maxRunningThreads');
		const input = node.querySelector('input') as HTMLInputElement;
		const enter = (text: string) => {
			posted.length = 0;
			input.value = text;
			input.dispatchEvent(new page.Event('change'));
			return { invalid: input.classList.contains('invalid'), note: (node.querySelector('.row-note') as HTMLElement).hidden ? undefined : node.querySelector('.row-note')?.textContent, posted: [...posted] };
		};
		expect([enter('0'), enter(''), enter('4')]).toEqual([
			{ invalid: true, note: 'Enter a whole number from 1 to 8.', posted: [] },
			{ invalid: true, note: 'Enter a whole number from 1 to 8.', posted: [] },
			{ invalid: false, note: undefined, posted: [{ type: 'setSetting', key: 'gemini.projects.maxRunningThreads', value: 4 }] },
		]);
	});

	it('shows a picker\'s choices as the host sends them, the value in effect first among them, and asks the host for a choice that is typed', () => {
		const model = (value: unknown, choices: { value: unknown; label: string; ask?: true }[]) => sections.map(section => section.id === 'chat' ? { ...section, settings: [...section.settings, row('gemini.inlineEdit.model', { control: 'picker', value, default: 'latestFlash', choices })] } : section);
		const custom = { value: null, label: 'Custom model\u2026', ask: true as const };
		sendToPage({ type: 'view', view: view(model(null, [{ value: null, label: 'Follow the Gemini CLI (Auto Edit)' }, { value: 'default', label: 'Default' }, custom])) });
		const select = () => rowOf('gemini.inlineEdit.model').querySelector('select') as unknown as { value: string; dispatchEvent(event: unknown): void };
		const text = () => rowOf('gemini.inlineEdit.model').querySelector('.select-menu-text')?.textContent;
		const unset = text();
		posted.length = 0;
		select().value = '1';
		select().dispatchEvent(new page.Event('change'));
		select().value = '2';
		select().dispatchEvent(new page.Event('change'));
		const afterAsk = select().value;
		sendToPage({ type: 'view', view: view(model('gemini-3-pro', [{ value: 'latestFlash', label: 'Newest Flash' }, { value: 'gemini-3-pro', label: 'gemini-3-pro' }, custom])) });
		const typed = text();
		sendToPage({ type: 'view', view: view() });
		expect({ unset, posted: [...posted], afterAsk, typed }).toEqual({
			unset: 'Follow the Gemini CLI (Auto Edit)',
			posted: [{ type: 'setSetting', key: 'gemini.inlineEdit.model', value: 'default' }, { type: 'askSetting', key: 'gemini.inlineEdit.model' }],
			afterAsk: '0',
			typed: 'gemini-3-pro',
		});
	});

	it('edits an object setting as a field per property, sending the whole object without what is empty or off', () => {
		const fields = [{ name: 'prefix', label: 'Branch prefix', control: 'text' as const, placeholder: 'gemini/' }, { name: 'model', label: 'Model', control: 'picker' as const, choices: [{ value: '', label: 'The default model' }, { value: null, label: 'Custom model\u2026', ask: true as const }] }, { name: 'planFirst', label: 'Plan first', control: 'toggle' as const }];
		const withDefaults = (value: unknown) => sections.map(section => section.id === 'agents' ? { ...section, settings: [...section.settings, row('gemini.agents.branchDefaults', { control: 'fields', value, default: {}, fields })] } : section);
		sendToPage({ type: 'view', view: view(withDefaults({ prefix: 'team/', planFirst: true })) });
		const node = rowOf('gemini.agents.branchDefaults');
		const prefix = node.querySelector('input') as HTMLInputElement;
		const labels = [...node.querySelectorAll('.setting-field-name')].map(name => name.textContent);
		const before = { prefix: prefix.value, plan: node.querySelector('.switch')?.getAttribute('aria-checked'), json: node.querySelector('textarea') };
		posted.length = 0;
		(node.querySelector('.switch') as HTMLButtonElement).click();
		prefix.value = '';
		prefix.dispatchEvent(new page.Event('change'));
		const select = node.querySelector('select') as unknown as { value: string; dispatchEvent(event: unknown): void };
		select.value = '1';
		select.dispatchEvent(new page.Event('change'));
		const sent = [...posted];
		sendToPage({ type: 'view', view: view() });
		expect({ labels, before, sent }).toEqual({
			labels: ['Branch prefix', 'Model', 'Plan first'],
			before: { prefix: 'team/', plan: 'true', json: null },
			sent: [
				{ type: 'setSetting', key: 'gemini.agents.branchDefaults', value: { prefix: 'team/' } },
				{ type: 'setSetting', key: 'gemini.agents.branchDefaults', value: {} },
				{ type: 'askSetting', key: 'gemini.agents.branchDefaults', field: 'model' },
			],
		});
	});

	it('opens at the setting a link named: its advanced row shown, marked and focused, the search cleared', () => {
		type('branch');
		sendToPage({ type: 'reveal', section: 'agents', key: 'gemini.projects.maxRunningThreads' });
		const node = rowOf('gemini.projects.maxRunningThreads') as HTMLElement;
		const at = { search: search().value, hidden: node.hidden, marked: node.classList.contains('revealed'), focused: page.document.activeElement === node.querySelector('input'), current: main().querySelector('.index-link[aria-current="true"]')?.textContent };
		sendToPage({ type: 'reveal', section: 'developer', key: 'gemini.old' });
		const deprecated = { search: search().value, rows: visibleRows() };
		sendToPage({ type: 'reveal', section: 'loads' });
		const section = { search: search().value, current: main().querySelector('.index-link[aria-current="true"]')?.textContent };
		(main().querySelector('#section-agents .show-advanced') as HTMLButtonElement).click();
		expect({ at, deprecated, section }).toEqual({
			at: { search: '', hidden: false, marked: true, focused: true, current: 'Agents' },
			deprecated: { search: 'gemini.old', rows: ['gemini.old'] },
			section: { search: '', current: 'What agents load' },
		});
	});

	it('keeps Uninstall in an extension\'s menu and Never Trust apart from the buttons that trust', () => {
		sendToPage({ type: 'view', view: { ...view(), extensions: { state: 'ready', items: [{ name: 'conductor', version: '1.4.2', active: true }] } } });
		const extension = main().querySelector('.row.extension')!;
		posted.length = 0;
		const menu = menuOf(extension.querySelector('.more')!);
		const names = menu.map(row => row.querySelector('.menu-name')?.textContent ?? row.textContent);
		menu[0].click();
		const actions = [...main().querySelector('.trust-actions')!.children].map(node => node.className.includes('spacer') ? '|' : node.textContent);
		const sent = [...posted];
		sendToPage({ type: 'view', view: view() });
		expect({ buttons: [...extension.querySelectorAll('button:not(.switch)')].map(b => b.getAttribute('aria-label')), names, sent, actions }).toEqual({
			buttons: [strings.updateExtension, `${strings.more}: conductor`],
			names: [strings.uninstallExtension],
			sent: [{ type: 'extension', action: 'uninstall', name: 'conductor' }],
			actions: [strings.trustFolder, strings.trustParent, '|', strings.neverTrust],
		});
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
			modified: after.classList.contains('modified'),
			search: search().value,
			visible: visibleRows(),
		}).toEqual({ same: true, on: 'true', modified: true, search: 'branch', visible: ['gemini.agents.ownBranch'] });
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

describe('the Settings page\'s words', () => {
	it('has a written label for every setting GeminiCode contributes, bar the renamed ones', async () => {
		const wording = (await hostExport<() => Record<string, { label?: string }>>('src/host/settingsPage.ts', 'settingWording'))();
		const { contributes } = JSON.parse(readFileSync(path.join(__dirname, '..', '..', 'package.json'), 'utf8')) as { contributes: { configuration: { properties: Record<string, { deprecationMessage?: string }> }[] } };
		const keys = contributes.configuration.flatMap(section => Object.entries(section.properties).filter(([, setting]) => !setting.deprecationMessage).map(([key]) => key));
		expect({ unlabelled: keys.filter(key => !wording[key]?.label), unknown: Object.keys(wording).filter(key => !keys.includes(key)) }).toEqual({ unlabelled: [], unknown: [] });
	});
});

describe('the Settings page\'s controls', () => {
	it('let a picker row\'s menu go with the row, and set no native title', () => {
		// The document listeners a view's arrival removes: the page's own sections draw their menus again each time; a row gone removes its own on top.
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
