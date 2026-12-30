/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The Settings page (src/host/settingsPage.ts): every gemini.* setting from
// the extension's contribution, in its sections, with a side index and a
// search box; among them the sections the page builds itself, the Gemini
// CLI's own settings and what every agent loads. The frame is built once;
// each view from the host patches the settings rows in place and redraws the
// page's own sections, so a change never loses the search or the focused
// control. The search covers both kinds.

import type { CliReport, ContextCostView, ExtensionView, FromSettingsPage, HookView, McpServerView, MemoryFileView, PreferencesView, RulesFileView, SettingRowView, SettingSectionView, SettingsPageView, SkillView, SubagentView, ToSettingsPage, TrustRowView, TrustView } from '../src/host/panelProtocol';
import type { SettingsPageStrings } from '../src/host/panelStrings';
import { advancedCount, filterSections, filterSettings, helpSegments, numberProblem, sameValue, type SettingChoice } from '../src/acp/settingsModel';
import { Menu } from './menu';
import { button, el, format, icon } from './panelDom';
import { bootPage } from './panelBoot';
import { selectMenu, type SelectMenu } from './selectMenu';
import { settingsSection } from './settingsStorage';
import { setTip } from './tooltip';

const { strings, post, main: page, start } = bootPage<ToSettingsPage, FromSettingsPage, SettingsPageStrings>();

/** A one-line detail that may be cut with an ellipsis: the whole text is its tooltip. */
function cut(className: string, text: string): HTMLElement {
	const node = el('span', className, text);
	setTip(node, text);
	return node;
}

/** A section the page builds itself; the search reads its title, hint and rows (`applyFilter`). */
function section(title: string, hint: string, action?: HTMLElement): HTMLElement {
	return settingsSection(title, hint, action, 'own-section');
}

interface MoreRow {
	readonly icon?: string;
	readonly name: string;
	run(): void;
}

/**
 * The page's one menu of further actions, opened under whichever ... button
 * was pressed: a setting's, an extension's or the header's. What is seldom
 * wanted or hard to take back (Reset, Uninstall, Restart Agent) waits in it,
 * a step away from the controls beside it.
 */
const openMore = (() => {
	const element = el('div', 'settings-more-menu');
	element.hidden = true;
	// An anchor of its own, so no button gets the menu's own click handler.
	const hiddenAnchor = el('span');
	hiddenAnchor.hidden = true;
	document.body.append(element, hiddenAnchor);
	let state: { readonly anchor: HTMLElement; readonly rows: readonly MoreRow[] } | undefined;
	const menu = new Menu({
		element,
		anchor: hiddenAnchor,
		label: strings.more,
		// Under its button, or over it near the bottom, its right edge on the button's.
		onOpen: () => {
			const box = (state?.anchor ?? hiddenAnchor).getBoundingClientRect();
			const width = Math.min(220, innerWidth - 16);
			element.style.width = `${width}px`;
			element.style.left = `${Math.max(8, Math.min(box.right - width, innerWidth - width - 8))}px`;
			const below = innerHeight - box.bottom > 120;
			element.style.top = below ? `${box.bottom + 4}px` : 'auto';
			element.style.bottom = below ? 'auto' : `${innerHeight - box.top + 4}px`;
		},
		returnFocus: () => state?.anchor.isConnected ? state.anchor : document.body,
		sections: () => [{
			rows: (state?.rows ?? []).map(row => ({
				...row.icon ? { icon: row.icon } : {},
				name: row.name,
				run: () => {
					menu.close();
					row.run();
				},
			})),
		}],
		empty: () => '',
		tip: setTip,
	});
	return (anchor: HTMLElement, rows: readonly MoreRow[]) => {
		if (menu.isOpenFrom(anchor)) {
			menu.close();
			return;
		}
		state = { anchor, rows };
		menu.setAnchor(anchor);
		menu.open();
	};
})();

/** A ... button that opens the menu with `rows`, read when it is pressed; `label` says whose actions they are. */
function moreButton(label: string, rows: () => readonly MoreRow[]): HTMLButtonElement {
	const node = button('icon-button more', '', () => openMore(node, rows()), 'ellipsis', strings.more);
	node.setAttribute('aria-label', label ? `${strings.more}: ${label}` : strings.more);
	return node;
}

/** Shows `on` on a switch made by `switchButton`. */
function setSwitch(toggle: HTMLButtonElement, on: boolean): void {
	toggle.classList.toggle('on', on);
	toggle.setAttribute('aria-checked', String(on));
}

/** An on/off switch; `onChange` gets the new state. */
function switchButton(on: boolean, label: string, title: string, onChange: (on: boolean) => void): HTMLButtonElement {
	const toggle = el('button', 'switch');
	toggle.type = 'button';
	toggle.setAttribute('role', 'switch');
	toggle.setAttribute('aria-label', label);
	setTip(toggle, title);
	setSwitch(toggle, on);
	toggle.addEventListener('click', () => {
		const next = !toggle.classList.contains('on');
		setSwitch(toggle, next);
		onChange(next);
	});
	return toggle;
}

function serverRow(server: McpServerView): HTMLElement {
	const row = el('div', `row server${server.enabled ? '' : ' off'}`);
	const toggle = switchButton(server.enabled, `${strings.enable}: ${server.name}`, strings.enable, enabled => post({ type: 'toggle', name: server.name, enabled }));
	const main = el('div', 'row-main');
	const title = el('div', 'row-title');
	title.append(el('span', 'name', server.name), el('span', 'tag', server.scope), cut('tag subtle', server.transport));
	main.append(title, el('div', 'row-detail mono', server.target));
	if (server.problem) {
		const problem = el('div', 'row-problem');
		problem.append(icon('error'), el('span', undefined, format(strings.failed, server.problem)));
		main.append(problem);
	}
	row.append(toggle, main);
	if (server.transport !== 'stdio') {
		// Remote servers may need an OAuth sign-in, which the CLI runs in a terminal.
		row.append(button('icon-button', '', () => post({ type: 'signIn', name: server.name }), 'sign-in', `${strings.signIn}: ${server.name}`));
	}
	row.append(button('icon-button', '', () => post({ type: 'openFile', path: server.file, server: server.name }), 'go-to-file', strings.edit));
	return row;
}

function skillRow(skill: SkillView): HTMLElement {
	const row = el('div', `row skill${skill.enabled ? '' : ' off'}`);
	const toggle = switchButton(skill.enabled, `${strings.enableSkill}: ${skill.name}`, strings.enableSkill, enabled => post({ type: 'toggleSkill', file: skill.settingsFile, name: skill.name, enabled }));
	const main = el('div', 'row-main');
	const title = el('div', 'row-title');
	title.append(icon('mortar-board'), el('span', 'name', `/${skill.name}`), el('span', 'tag', skill.scope));
	main.append(title, el('div', 'row-detail', skill.description));
	row.append(toggle, main, button('icon-button', '', () => post({ type: 'openFile', path: skill.file }), 'go-to-file', strings.open));
	return row;
}

function subagentRow(agent: SubagentView): HTMLElement {
	const row = el('div', `row subagent${agent.enabled ? '' : ' off'}`);
	const toggle = switchButton(agent.enabled, `${strings.enableSubagent}: ${agent.name}`, strings.enableSubagent, enabled => post({ type: 'toggleSubagent', file: agent.settingsFile, name: agent.name, enabled }));
	// A file the CLI would not load has nothing to switch.
	toggle.disabled = !!agent.problem;
	const main = el('div', 'row-main');
	const title = el('div', 'row-title');
	title.append(icon('hubot'), el('span', 'name', agent.problem ? agent.name : `@${agent.name}`), el('span', 'tag', agent.scope));
	if (agent.needsApproval) {
		title.append(el('span', 'tag warn', strings.needsApproval));
	}
	main.append(title);
	if (agent.description) {
		main.append(el('div', 'row-detail', agent.description));
	}
	if (agent.problem) {
		const problem = el('div', 'row-problem');
		problem.append(icon('error'), el('span', undefined, agent.problem));
		main.append(problem);
	} else if (agent.needsApproval) {
		main.append(el('div', 'row-detail', strings.approvalHint));
	}
	row.append(toggle, main);
	if (agent.needsApproval) {
		row.append(button('secondary', strings.approve, () => post({ type: 'approveSubagent', file: agent.file })));
	}
	row.append(button('icon-button', '', () => post({ type: 'openFile', path: agent.file }), 'go-to-file', `${strings.open}: ${agent.name}`));
	return row;
}

/** Reset on a Gemini CLI setting that differs from the CLI's own default: in the row's menu, as a GeminiCode setting's is. */
function preferenceReset(key: string, label: string): HTMLElement {
	return moreButton(label, () => [{ icon: 'discard', name: strings.reset, run: () => post({ type: 'resetPreference', key }) }]);
}

/** A setting with a switch, its name and what it does; `reset` is its key when it differs from the default. */
function preferenceRow(label: string, hint: string, on: boolean, onChange: (on: boolean) => void, reset?: string): HTMLElement {
	const row = el('div', `row preference${on ? '' : ' off'}`);
	const main = el('div', 'row-main');
	const title = el('div', 'row-title');
	title.append(el('span', 'name', label));
	main.append(title, el('div', 'row-detail', hint));
	row.append(switchButton(on, label, label, onChange), main);
	if (reset) {
		row.append(preferenceReset(reset, label));
	}
	return row;
}

/** The preference selects' menus, disposed with the next render. */
const preferenceMenus: SelectMenu[] = [];

/** A preference with a few values, as a themed select; the menus are disposed with the next render. `reset` is its key when it differs from the default. */
function selectRow(id: string, label: string, hint: string, choices: readonly { readonly value: string; readonly label: string }[], current: string, onChange: (value: string) => void, reset?: string): HTMLElement {
	const row = el('div', 'row preference');
	const main = el('div', 'row-main');
	const title = el('div', 'row-title');
	const name = el('label', 'name', label);
	name.htmlFor = id;
	title.append(name);
	main.append(title, el('div', 'row-detail', hint));
	const select = el('select', 'select');
	select.id = id;
	for (const choice of choices) {
		const option = el('option', undefined, choice.label);
		option.value = choice.value;
		option.selected = choice.value === current;
		select.append(option);
	}
	select.addEventListener('change', () => onChange(select.value));
	const menu = selectMenu(select, label);
	preferenceMenus.push(menu);
	row.append(main, menu.element);
	if (reset) {
		row.append(preferenceReset(reset, label));
	}
	return row;
}

function preferencesSection(preferences: PreferencesView): HTMLElement {
	for (const menu of preferenceMenus.splice(0)) {
		menu.dispose();
	}
	const node = section(strings.preferences, format(strings.preferencesHint, preferences.display));
	node.id = 'section-cli';
	const changed = (key: string) => preferences.changed.includes(key) ? key : undefined;
	const list = el('div', 'rows');
	list.append(
		preferenceRow(strings.permanentApproval, strings.permanentApprovalHint, preferences.permanentApproval, value => post({ type: 'setPreference', key: 'permanentApproval', value }), changed('permanentApproval')),
		preferenceRow(strings.planRouting, strings.planRoutingHint, preferences.planRouting, value => post({ type: 'setPreference', key: 'planRouting', value }), changed('planRouting')),
		preferenceRow(strings.usageStatistics, strings.usageStatisticsHint, preferences.usageStatistics, value => post({ type: 'setPreference', key: 'usageStatistics', value }), changed('usageStatistics')),
	);
	list.append(selectRow('keep-chats', strings.keepChats, strings.keepChatsHint, preferences.keepChatsChoices, preferences.keepChats, value => post({ type: 'setPreference', key: 'keepChats', value }), changed('keepChats')));
	// The numbers the CLI is tuned by: their words and choices are the host's.
	for (const row of preferences.tuning) {
		list.append(selectRow(`tuning-${row.key}`, row.label, row.hint, row.choices, row.current, value => post({ type: 'setPreference', key: row.key, value: Number(value) }), changed(row.key)));
	}
	node.append(list);
	return node;
}

function hookRow(hook: HookView): HTMLElement {
	const row = el('div', `row hook${hook.enabled ? '' : ' off'}`);
	const toggle = switchButton(hook.enabled, `${strings.enableHook}: ${hook.name}`, strings.enableHook, enabled => post({ type: 'toggleHook', file: hook.file, name: hook.name, enabled }));
	const main = el('div', 'row-main');
	const title = el('div', 'row-title');
	title.append(el('span', 'name', hook.event), el('span', 'tag', hook.scope));
	if (hook.matcher) {
		title.append(cut('tag subtle mono', format(strings.hookMatcher, hook.matcher)));
	}
	main.append(title, el('div', 'row-detail mono', hook.command));
	row.append(toggle, main, button('icon-button', '', () => post({ type: 'openFile', path: hook.file, needle: JSON.stringify(hook.command) }), 'go-to-file', strings.edit));
	return row;
}

function extensionRow(extension: ExtensionView): HTMLElement {
	const row = el('div', `row extension${extension.active ? '' : ' off'}`);
	const toggle = switchButton(extension.active, `${strings.enableExtension}: ${extension.name}`, strings.enableExtension, on => post({ type: 'extension', action: on ? 'enable' : 'disable', name: extension.name }));
	const main = el('div', 'row-main');
	const title = el('div', 'row-title');
	title.append(el('span', 'name', extension.name), cut('tag subtle', extension.version));
	if (extension.detail) {
		title.append(el('span', 'tag', extension.detail));
	}
	main.append(title, el('div', 'row-detail mono', extension.source ?? ''));
	// Uninstall waits in the menu, a step away from Update.
	row.append(toggle, main,
		button('icon-button', '', () => post({ type: 'extension', action: 'update', name: extension.name }), 'cloud-download', strings.updateExtension),
		moreButton(extension.name, () => [{ icon: 'trash', name: strings.uninstallExtension, run: () => post({ type: 'extension', action: 'uninstall', name: extension.name }) }]));
	return row;
}

/** A context file this large is worth trimming: every model call carries it (contextCost.ts `largeRuleFileBytes`). */
const largeRuleFileCharacters = 20 * 1024;

function memoryRow(file: MemoryFileView): HTMLElement {
	const row = el('div', 'row memory');
	const main = el('div', 'row-main');
	const title = el('div', 'row-title');
	title.append(icon('book'), el('span', 'name mono', file.display));
	if (file.characters) {
		title.append(el('span', `tag tokens${file.characters > largeRuleFileCharacters ? ' heavy' : ''}`, format(strings.characters, file.characters.toLocaleString())));
	}
	main.append(title, el('div', 'row-detail', file.preview ?? ''));
	row.append(main, button('icon-button', '', () => post({ type: 'openFile', path: file.path }), 'go-to-file', strings.open));
	return row;
}

/** Rows for a list the CLI reports: a spinner while it answers, its message if it cannot. */
function cliRows<T>(report: CliReport<T>, row: (item: T) => HTMLElement, empty: string): HTMLElement {
	const list = el('div', 'rows');
	if (report.state === 'loading') {
		const loading = el('p', 'empty');
		const spinner = icon('loading');
		spinner.classList.add('codicon-modifier-spin');
		loading.append(spinner, el('span', undefined, ` ${strings.loading}`));
		list.append(loading);
	} else if (report.state === 'unavailable') {
		const problem = el('p', 'empty row-problem');
		problem.append(icon('warning'), el('span', undefined, ` ${report.message}`));
		list.append(problem);
	} else {
		list.append(...report.items.map(row));
		if (!report.items.length) {
			list.append(el('p', 'empty', empty));
		}
	}
	return list;
}

function listOf<T>(items: readonly T[], row: (item: T) => HTMLElement, empty: string): HTMLElement {
	const list = el('div', 'rows');
	list.append(...items.map(row));
	if (!items.length) {
		list.append(el('p', 'empty', empty));
	}
	return list;
}

function rulesRow(rules: RulesFileView): HTMLElement {
	const row = el('div', `row rules${rules.exists ? '' : ' off'}`);
	const main = el('div', 'row-main');
	const title = el('div', 'row-title');
	title.append(icon('book'), el('span', 'name', rules.label), cut('tag subtle mono', rules.display));
	main.append(title, el('div', 'row-detail', rules.exists ? rules.preview ?? '' : strings.missing));
	row.append(main, rules.exists
		? button('secondary', strings.open, () => post({ type: 'openFile', path: rules.path }), 'go-to-file')
		: button('secondary', strings.create, () => post({ type: 'createRules', path: rules.path }), 'add'));
	return row;
}

function trustRow(rule: TrustRowView): HTMLElement {
	const row = el('div', 'row trust');
	const main = el('div', 'row-main');
	const folder = el('div', 'row-title trust-folder', rule.folder);
	setTip(folder, rule.folder);
	main.append(folder);
	if (rule.detail) {
		main.append(el('div', 'row-detail', rule.detail));
	}
	row.append(main, el('span', `trust-status ${rule.tone}`, rule.status));
	const key = rule.rule;
	if (key) {
		const remove = button('secondary', strings.removeTrust, () => post({ type: 'removeTrust', rule: key }));
		remove.setAttribute('aria-label', `${strings.removeTrust}: ${rule.folder}`);
		row.append(remove);
	} else {
		// GeminiCode's own rules have no Remove; the empty cell keeps the columns in line.
		row.append(el('span'));
	}
	return row;
}

/** Trusted Folders: a row per rule of the Gemini CLI's trust file, and the buttons that add one. */
function trustSection(trust: TrustView): HTMLElement {
	const node = section(strings.trust, strings.trustHint);
	node.classList.add('trust-section');
	if (trust.state !== 'ready') {
		const line = el('p', `hint trust-note${trust.state === 'unreadable' ? ' problem' : ''}`);
		line.append(icon(trust.state === 'off' ? 'info' : 'warning'), el('span', undefined, trust.message));
		node.append(line);
		return node;
	}
	// Never Trust stands apart from the two that trust, at the row's far end and in the warning colour.
	const actions = el('div', 'section-actions trust-actions');
	actions.append(
		button('primary', strings.trustFolder, () => post({ type: 'trustFolder', kind: 'folder' })),
		button('secondary', strings.trustParent, () => post({ type: 'trustFolder', kind: 'parent' })),
		el('span', 'actions-spacer'),
		button('quiet never-trust', strings.neverTrust, () => post({ type: 'trustFolder', kind: 'never' })));
	node.append(listOf(trust.rows, trustRow, strings.noTrust), actions);
	return node;
}

let contextFolderMenu: SelectMenu | undefined;

/** Context per model call: the total, one row per test prompt as the CLI reported it, and what accounts for much of it; in a multi-root window, for the folder picked. */
function contextSection(cost: ContextCostView, developer: boolean): HTMLElement {
	const measuring = cost.state === 'measuring';
	const measure = button('secondary', measuring ? strings.measuring : cost.total === undefined ? strings.measure : strings.measureAgain, () => post({ type: 'measureContext' }), measuring ? 'loading' : 'pulse');
	measure.disabled = measuring;
	if (measuring) {
		measure.querySelector('.codicon')?.classList.add('codicon-modifier-spin');
	}
	const actions = el('div', 'section-actions');
	contextFolderMenu?.dispose();
	contextFolderMenu = undefined;
	if (cost.folders) {
		const select = el('select', 'select');
		select.setAttribute('aria-label', strings.contextFolder);
		for (const folder of cost.folders) {
			const option = el('option', undefined, folder.name);
			option.value = folder.path;
			option.selected = folder.path === cost.folderPath;
			select.append(option);
		}
		select.addEventListener('change', () => post({ type: 'contextFolder', folder: select.value }));
		contextFolderMenu = selectMenu(select, strings.contextFolder);
		actions.append(contextFolderMenu.element);
	}
	if (developer) {
		actions.append(measure);
	}
	const node = section(strings.contextTitle, format(strings.contextHint, cost.folder), actions);
	// What measuring takes from the quota, before the button is pressed.
	const note = el('p', 'hint context-note');
	note.append(icon('info'), el('span', undefined, cost.note));
	node.append(note);
	const list = el('div', 'rows context-cost');
	if (cost.total !== undefined) {
		const head = el('div', 'row context-total');
		const main = el('div', 'row-main');
		main.append(el('div', 'row-title name', format(strings.contextTotal, cost.total.toLocaleString())), el('div', 'row-detail', cost.measured ?? ''));
		head.append(main);
		list.append(head);
		for (const reading of cost.readings) {
			const row = el('div', 'row context-part');
			const main2 = el('div', 'row-main');
			main2.append(el('div', 'row-title', reading.label));
			row.append(main2, el('span', 'mono', reading.tokens.toLocaleString()));
			list.append(row);
		}
		for (const tip of cost.tips) {
			const row = el('div', 'row context-tip');
			row.append(icon('lightbulb'), el('span', undefined, tip));
			list.append(row);
		}
	} else {
		list.append(el('p', 'empty', strings.contextNone));
	}
	if (cost.error) {
		const problem = el('p', 'empty row-problem');
		problem.append(icon('warning'), el('span', undefined, ` ${cost.error}`));
		list.append(problem);
	}
	node.append(list);
	return node;
}

/** A setting's control: the element to put in the row, and how the row as the host last sent it shows in it. */
interface RowControl {
	readonly element: HTMLElement;
	set(row: SettingRowView): void;
	/** Lets go of what the control holds outside its row, such as a menu's document listeners. */
	dispose?(): void;
}

/** A text or number field; the value goes to the host when it is committed (change), not on every keystroke. A number that cannot be saved is marked, with `note` saying what can. */
function fieldControl(row: SettingRowView, note: (text: string | undefined) => void): RowControl {
	const input = el('input', 'setting-field');
	input.type = row.control === 'number' ? 'number' : 'text';
	input.setAttribute('aria-label', row.label);
	if (row.control === 'number') {
		if (row.minimum !== undefined) {
			input.min = String(row.minimum);
		}
		if (row.maximum !== undefined) {
			input.max = String(row.maximum);
		}
		input.step = Number.isInteger(row.default) ? '1' : 'any';
	}
	const mark = (text: string | undefined) => {
		input.classList.toggle('invalid', !!text);
		input.setAttribute('aria-invalid', String(!!text));
		note(text);
	};
	input.addEventListener('change', () => {
		if (row.control !== 'number') {
			post({ type: 'setSetting', key: row.key, value: input.value });
			return;
		}
		const problem = numberProblem(row, input.value);
		mark(problem === 'between' ? format(strings.numberBetween, row.minimum!, row.maximum!)
			: problem === 'atLeast' ? format(strings.numberAtLeast, row.minimum!)
				: problem === 'atMost' ? format(strings.numberAtMost, row.maximum!)
					: problem ? strings.numberAny : undefined);
		if (!problem) {
			post({ type: 'setSetting', key: row.key, value: Number(input.value) });
		}
	});
	return {
		element: input,
		set: ({ value }) => {
			// Never under the user's typing: the host's value comes back once the change is saved.
			if (document.activeElement !== input) {
				input.value = value === undefined || value === null ? '' : String(value);
				// The value in effect is in the field again, so there is nothing left to mark.
				if (input.classList.contains('invalid')) {
					mark(undefined);
				}
			}
		},
	};
}

/** A themed select over `choices`, which may change with the value in effect; a choice's help is its row's tooltip, and the chosen one's the button's. */
function choicePicker(label: string, onPick: (choice: SettingChoice) => void): { readonly element: HTMLElement; set(choices: readonly SettingChoice[], value: unknown): void; dispose(): void } {
	const select = el('select', 'select');
	select.setAttribute('aria-label', label);
	let shown: readonly SettingChoice[] = [];
	let current = '';
	select.addEventListener('change', () => {
		const choice = shown[Number(select.value)];
		if (choice?.ask) {
			// Nothing is chosen until the host has asked for the value: the button keeps saying what is in effect.
			select.value = current;
			menu.sync();
		}
		if (choice) {
			onPick(choice);
		}
	});
	const menu = selectMenu(select, label);
	return {
		element: menu.element,
		set: (choices, value) => {
			if (!sameValue(choices, shown)) {
				shown = choices;
				select.replaceChildren(...choices.map((choice, i) => {
					const option = el('option', undefined, choice.label);
					option.value = String(i);
					if (choice.help) {
						option.dataset.tip = choice.help;
					}
					return option;
				}));
			}
			const index = choices.findIndex(choice => !choice.ask && sameValue(choice.value, value));
			current = index >= 0 ? String(index) : '';
			select.value = current;
			menu.sync();
		},
		dispose: () => menu.dispose(),
	};
}

/** An enum setting, or one the host gave choices, as a themed select; a choice that asks goes to the host, which asks for the value. */
function pickerControl(row: SettingRowView): RowControl {
	const picker = choicePicker(row.label, choice => post(choice.ask ? { type: 'askSetting', key: row.key } : { type: 'setSetting', key: row.key, value: choice.value }));
	return { element: picker.element, set: next => picker.set(next.choices ?? [], next.value), dispose: () => picker.dispose() };
}

/** An object setting as a labelled control per property; a change sends the whole object, without the properties left empty or off. */
function fieldsControl(row: SettingRowView): RowControl {
	const list = el('div', 'setting-fields');
	let held: Readonly<Record<string, unknown>> = {};
	const send = (name: string, value: unknown) => {
		const next: Record<string, unknown> = { ...held, [name]: value };
		if (value === '' || value === false) {
			delete next[name];
		}
		held = next;
		post({ type: 'setSetting', key: row.key, value: next });
	};
	const setters: ((next: SettingRowView) => void)[] = [];
	const disposals: (() => void)[] = [];
	(row.fields ?? []).forEach((field, i) => {
		const line = el('label', 'setting-field-line');
		const name = el('span', 'setting-field-name', field.label);
		const label = `${row.label}: ${field.label}`;
		if (field.control === 'toggle') {
			const toggle = switchButton(false, label, field.label, on => send(field.name, on));
			line.append(name, toggle);
			setters.push(() => setSwitch(toggle, held[field.name] === true));
		} else if (field.control === 'picker') {
			const picker = choicePicker(label, choice => choice.ask ? post({ type: 'askSetting', key: row.key, field: field.name }) : send(field.name, choice.value));
			line.append(name, picker.element);
			setters.push(next => picker.set(next.fields?.[i]?.choices ?? [], held[field.name] ?? ''));
			disposals.push(() => picker.dispose());
		} else {
			const input = el('input', 'setting-field');
			input.type = 'text';
			input.setAttribute('aria-label', label);
			input.placeholder = field.placeholder ?? '';
			input.addEventListener('change', () => send(field.name, input.value.trim()));
			line.append(name, input);
			setters.push(() => {
				if (document.activeElement !== input) {
					input.value = typeof held[field.name] === 'string' ? held[field.name] as string : '';
				}
			});
		}
		list.append(line);
	});
	return {
		element: list,
		set: next => {
			held = next.value !== null && typeof next.value === 'object' ? next.value as Readonly<Record<string, unknown>> : {};
			setters.forEach(set => set(next));
		},
		dispose: () => disposals.forEach(dispose => dispose()),
	};
}

/** An array of strings as one line per entry, each removable, and Add. */
function listControl(row: SettingRowView): RowControl {
	const list = el('div', 'setting-list');
	const entries = el('div', 'setting-entries');
	const add = button('secondary', strings.addEntry, () => {
		entries.append(entry(''));
		entries.querySelector<HTMLInputElement>('.entry:last-child input')?.focus();
	}, 'add');
	list.append(entries, add);
	let shown: string[] = [];
	const values = () => [...entries.querySelectorAll('input')].map(input => input.value.trim()).filter(Boolean);
	const send = () => post({ type: 'setSetting', key: row.key, value: values() });
	function entry(value: string): HTMLElement {
		const line = el('div', 'entry');
		const input = el('input');
		input.type = 'text';
		input.value = value;
		input.placeholder = strings.entryPlaceholder;
		input.setAttribute('aria-label', row.label);
		input.addEventListener('change', send);
		const remove = button('icon-button', '', () => {
			line.remove();
			send();
		}, 'close', strings.removeEntry);
		line.append(input, remove);
		return line;
	}
	return {
		element: list,
		set: ({ value }) => {
			const next = Array.isArray(value) ? value.map(String) : [];
			if (list.contains(document.activeElement) || sameValue(next, shown)) {
				return;
			}
			shown = next;
			entries.replaceChildren(...next.map(entry));
		},
	};
}

/** An object setting as JSON in a textarea; text that does not parse is marked and not sent. */
function jsonControl(row: SettingRowView, note: (text: string | undefined) => void): RowControl {
	const area = el('textarea', 'setting-json mono');
	area.setAttribute('aria-label', row.label);
	area.rows = 4;
	area.spellcheck = false;
	area.addEventListener('change', () => {
		try {
			const value = JSON.parse(area.value) as unknown;
			area.classList.remove('invalid');
			note(undefined);
			post({ type: 'setSetting', key: row.key, value });
		} catch {
			area.classList.add('invalid');
			note(strings.invalidJson);
		}
	});
	return {
		element: area,
		set: ({ value }) => {
			if (document.activeElement !== area) {
				area.value = JSON.stringify(value ?? {}, null, 2);
				area.classList.remove('invalid');
			}
		},
	};
}

interface SettingRowNode {
	readonly node: HTMLElement;
	/** Shows the row as the host last sent it, touching only what changed. */
	apply(row: SettingRowView): void;
	/** For a row that is gone: its control's menu stops listening to the document. */
	dispose(): void;
}

/** One gemini.* setting: its written name, a badge when changing it restarts the agent, its help, a note when it is saved for the workspace or cannot be saved, its control and its menu (Copy Setting ID, Reset). */
function settingRow(first: SettingRowView): SettingRowNode {
	const node = el('div', `row setting ${first.control}`);
	node.dataset.key = first.key;
	const main = el('div', 'row-main');
	const title = el('div', 'row-title');
	title.append(el('span', 'name', first.label));
	if (first.restarts) {
		title.append(el('span', 'tag warn', strings.restartsAgent));
	}
	if (first.advanced) {
		title.append(el('span', 'tag', strings.advanced));
	}
	if (first.deprecated) {
		title.append(el('span', 'tag', strings.deprecated));
	}
	const help = el('div', 'row-detail setting-help');
	for (const segment of helpSegments(first.deprecated ?? first.help)) {
		help.append(el(segment.code ? 'code' : 'span', undefined, segment.text));
	}
	const note = el('div', 'row-note');
	const noteIcon = icon('root-folder');
	const noteText = el('span');
	note.append(noteIcon, noteText);
	main.append(title, help, note);
	let problem: string | undefined;
	const setNote = (target: SettingRowView['target']) => {
		const text = problem ?? (target === 'workspace' ? strings.savedInWorkspace : '');
		noteText.textContent = text;
		noteIcon.className = `codicon codicon-${problem ? 'warning' : 'root-folder'}`;
		note.classList.toggle('problem', !!problem);
		note.hidden = !text;
	};
	let shown = first;
	const setProblem = (text: string | undefined) => {
		problem = text;
		setNote(shown.target);
	};
	const control: RowControl = first.control === 'toggle'
		? (() => {
			const toggle = switchButton(false, first.label, first.label, on => post({ type: 'setSetting', key: first.key, value: on }));
			return { element: toggle, set: ({ value }) => setSwitch(toggle, value === true) };
		})()
		: first.control === 'picker' ? pickerControl(first)
			: first.control === 'list' ? listControl(first)
				: first.control === 'fields' ? fieldsControl(first)
					: first.control === 'json' ? jsonControl(first, setProblem)
						: fieldControl(first, setProblem);
	// The key is for whoever edits settings.json or reports a problem; Reset shows once there is something to reset.
	const more = moreButton(first.label, () => [
		{ icon: 'copy', name: strings.copySettingId, run: () => post({ type: 'copySettingId', key: first.key }) },
		...shown.modified ? [{ icon: 'discard', name: strings.reset, run: () => post({ type: 'resetSetting', key: first.key }) }] : [],
	]);
	const side = el('div', 'setting-control');
	side.append(control.element);
	if (first.control === 'toggle') {
		node.append(control.element, main, more);
	} else {
		node.append(main, side, more);
	}
	return {
		node,
		apply: row => {
			shown = row;
			control.set(row);
			node.classList.toggle('modified', row.modified);
			setNote(row.target);
		},
		dispose: () => control.dispose?.(),
	};
}

/** The page's frame, built once: the header with the search box and its menu, the side index, and the sections in the page's order. */
interface Frame {
	readonly search: HTMLInputElement;
	readonly index: HTMLElement;
	readonly content: HTMLElement;
	/** The contributed sections above the page's own. */
	readonly sections: HTMLElement;
	/** The Gemini CLI's own settings. */
	readonly cli: HTMLElement;
	/** What agents load: rules, memory, skills and the rest. */
	readonly loads: HTMLElement;
	/** The contributed sections below the page's own. */
	readonly below: HTMLElement;
	readonly noMatches: HTMLElement;
}

let frame: Frame | undefined;
/** The settings as the host last sent them, which the search filters. */
let lastSettings: readonly SettingSectionView[] = [];
const sectionNodes = new Map<string, HTMLElement>();
const rowNodes = new Map<string, SettingRowNode>();
/** The side index's links to sections on this page, by the section's id (`cli` and `loads` for the page's own). */
const indexLinks = new Map<string, HTMLButtonElement>();
/** The sections whose "Show advanced" line was pressed, by id. */
const expanded = new Set<string>();

function buildFrame(): Frame {
	const header = el('header', 'settings-header');
	const text = el('div');
	text.append(el('h1', undefined, strings.title), el('p', 'hint', strings.subtitle));
	const actions = el('div', 'section-actions');
	const search = el('input', 'settings-search');
	search.type = 'search';
	search.placeholder = strings.search;
	search.setAttribute('aria-label', strings.search);
	search.addEventListener('input', applyFilter);
	search.addEventListener('keydown', event => {
		if (event.key === 'Escape' && search.value) {
			search.value = '';
			applyFilter();
		}
	});
	// Restart Agent stops every working agent's turn: in the menu, not a button beside the search box; the host asks first while any works.
	actions.append(search, moreButton('', () => [{ icon: 'debug-restart', name: strings.restart, run: () => post({ type: 'restart' }) }]));
	header.append(text, actions);
	const layout = el('div', 'settings-layout');
	const index = el('nav', 'settings-index');
	index.setAttribute('aria-label', strings.sideIndex);
	const content = el('div', 'settings-content');
	const sections = el('div', 'settings-sections');
	const noMatches = el('p', 'empty settings-no-matches');
	noMatches.hidden = true;
	const cli = el('div', 'settings-cli');
	const loads = el('div', 'settings-loads');
	loads.id = 'section-loads';
	const below = el('div', 'settings-sections settings-below');
	content.append(sections, cli, loads, below, noMatches);
	layout.append(index, content);
	page.replaceChildren(header, layout);
	return { search, index, content, sections, cli, loads, below, noMatches };
}

/** A section of this page by its id: a contributed one, or one of the page's own. */
function sectionNode(id: string): HTMLElement | null | undefined {
	return id === 'loads' ? frame?.loads : id === 'cli' ? frame?.cli : id === 'trust' ? frame?.content.querySelector<HTMLElement>('.trust-section') : sectionNodes.get(id);
}

/** Scrolls `node` to the top of the view, at once for someone who asked for less motion. */
function scrollTo(node: HTMLElement | null | undefined, block: ScrollLogicalPosition = 'start'): void {
	node?.scrollIntoView({ block, behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

/** Scrolls to a section of this page and marks its link. */
function goTo(id: string): void {
	scrollTo(sectionNode(id));
	markIndex(id);
}

function markIndex(id: string): void {
	for (const [each, link] of indexLinks) {
		link.classList.toggle('active', each === id);
		link.setAttribute('aria-current', each === id ? 'true' : 'false');
	}
}

/** The side index, in the page's order: the contributed sections with the page's own among them, then the other Settings tabs. */
function buildIndex(index: HTMLElement, sections: readonly SettingSectionView[]): void {
	indexLinks.clear();
	const link = (id: string, label: string) => {
		const node = button('index-link', label, () => goTo(id));
		node.dataset.section = id;
		indexLinks.set(id, node);
		return node;
	};
	index.replaceChildren(
		...sections.filter(section => !section.below).map(section => link(section.id, section.title)),
		link('cli', strings.preferences),
		link('loads', strings.loads),
		...sections.filter(section => section.below).map(section => link(section.id, section.title)),
		...strings.otherPages.map(tab => {
			const node = button('index-link other', tab.label, () => post({ type: 'openTab', tab: tab.id }), 'link-external');
			node.dataset.tab = tab.id;
			return node;
		}),
	);
	markIndex(sections[0]?.id ?? 'cli');
}

/** A contributed section's node: its heading, its rows, the line that shows its advanced settings, its links, and room for Trusted Folders. */
function contributedSection(section: SettingSectionView): HTMLElement {
	const node = el('section', 'settings-section');
	node.id = `section-${section.id}`;
	const header = el('div', 'section-header');
	header.append(el('h2', undefined, section.title));
	const advanced = button('link-button show-advanced', '', () => {
		if (!expanded.delete(section.id)) {
			expanded.add(section.id);
		}
		applyFilter();
	});
	advanced.append(el('span'));
	node.append(header, el('div', 'rows'), advanced, el('div', 'section-links'), el('div', 'section-extra'));
	return node;
}

/** The settings sections as the host sent them: rows patched in place, new ones made, gone ones removed. */
function patchSettings(sections: readonly SettingSectionView[]): void {
	const f = frame!;
	const shape = (list: readonly SettingSectionView[]) => list.map(section => `${section.id}${section.below ? '+' : ''}`).join();
	if (shape(sections) !== shape(lastSettings)) {
		buildIndex(f.index, sections);
	}
	lastSettings = sections;
	const keep = new Set<string>();
	const place = (container: HTMLElement, list: readonly SettingSectionView[]) => list.forEach((section, i) => {
		let node = sectionNodes.get(section.id);
		if (!node) {
			node = contributedSection(section);
			sectionNodes.set(section.id, node);
		}
		if (container.children[i] !== node) {
			container.insertBefore(node, container.children[i] ?? null);
		}
		const rows = node.querySelector('.rows')!;
		section.settings.forEach((row, j) => {
			keep.add(row.key);
			let entry = rowNodes.get(row.key);
			if (!entry) {
				entry = settingRow(row);
				rowNodes.set(row.key, entry);
			}
			if (rows.children[j] !== entry.node) {
				rows.insertBefore(entry.node, rows.children[j] ?? null);
			}
			entry.apply(row);
		});
		const links = node.querySelector('.section-links')!;
		const wanted = (section.links ?? []).map(link => link.id).join();
		if (links.getAttribute('data-links') !== wanted) {
			links.setAttribute('data-links', wanted);
			links.replaceChildren(...(section.links ?? []).map(link => button('link-button', link.label, () => post(link.id === 'appearance' ? { type: 'appearance' } : { type: 'openTab', tab: link.id }), 'arrow-right')));
		}
	});
	place(f.sections, sections.filter(section => !section.below));
	place(f.below, sections.filter(section => section.below));
	for (const [key, entry] of rowNodes) {
		if (!keep.has(key)) {
			entry.node.remove();
			entry.dispose();
			rowNodes.delete(key);
		}
	}
	const ids = new Set(sections.map(section => section.id));
	for (const [id, node] of sectionNodes) {
		if (!ids.has(id)) {
			node.remove();
			sectionNodes.delete(id);
		}
	}
	applyFilter();
}

/**
 * Shows only what the search box matches. Empty, every section shows without
 * its deprecated settings, and without its advanced ones until its "Show
 * advanced" line is pressed. The page's own sections are searched by their
 * title, hint and rows, so "mcp" finds the MCP servers and "trust" the
 * Trusted Folders.
 */
function applyFilter(): void {
	const f = frame;
	if (!f) {
		return;
	}
	const query = f.search.value.trim();
	const shown = filterSettings(lastSettings, query, expanded);
	const rows = new Set(shown.flatMap(section => section.settings.map(setting => setting.key)));
	const sections = new Set(shown.map(section => section.id));
	for (const [key, entry] of rowNodes) {
		entry.node.hidden = !rows.has(key);
	}
	const own = [...f.content.querySelectorAll<HTMLElement>('.own-section')];
	const ownRows = own.map(node => [...node.querySelectorAll<HTMLElement>('.rows > .row')]);
	const matched = filterSections(own.map((node, i) => ({ title: node.querySelector('h2')?.textContent ?? '', hint: node.querySelector('.hint')?.textContent ?? '', rows: ownRows[i].map(row => row.textContent ?? '') })), query);
	own.forEach((node, i) => {
		node.hidden = !matched[i].shown;
		ownRows[i].forEach((row, j) => row.hidden = !matched[i].rows[j]);
	});
	for (const section of lastSettings) {
		const node = sectionNodes.get(section.id)!;
		const count = query ? 0 : advancedCount(section);
		const advanced = node.querySelector<HTMLElement>('.show-advanced')!;
		advanced.hidden = !count;
		advanced.querySelector('span')!.textContent = expanded.has(section.id) ? strings.hideAdvanced : count === 1 ? strings.showAdvancedOne : format(strings.showAdvanced, count);
		advanced.setAttribute('aria-expanded', String(expanded.has(section.id)));
		const anyRow = section.settings.some(setting => rows.has(setting.key));
		// A box with no row in it is not drawn; a section found only by what the page put in it, Trusted Folders, still shows.
		node.querySelector<HTMLElement>('.rows')!.hidden = !anyRow;
		node.querySelector<HTMLElement>('.section-links')!.hidden = !!query;
		node.hidden = !sections.has(section.id) && !node.querySelector('.own-section:not([hidden])');
	}
	for (const group of [f.cli, f.loads]) {
		group.hidden = !group.querySelector('.own-section:not([hidden])');
	}
	for (const [id, link] of indexLinks) {
		link.hidden = !!sectionNode(id)?.hidden;
	}
	for (const link of f.index.querySelectorAll<HTMLElement>('.index-link.other')) {
		link.hidden = !!query;
	}
	f.noMatches.hidden = !query || shown.length > 0 || matched.some(each => each.shown);
	f.noMatches.textContent = format(strings.noMatches, query);
}

/** Opens the page where a link into it pointed: a section, or a setting's row, shown even when it is advanced or deprecated, marked, with its control focused. */
function reveal(section: string, key?: string): void {
	const f = frame;
	if (!f) {
		return;
	}
	f.search.value = '';
	const entry = key ? rowNodes.get(key) : undefined;
	if (!entry || !key) {
		applyFilter();
		goTo(section);
		return;
	}
	expanded.add(section);
	applyFilter();
	if (entry.node.hidden) {
		// Deprecated: only a search shows it.
		f.search.value = key;
		applyFilter();
	}
	for (const each of f.content.querySelectorAll('.row.revealed')) {
		each.classList.remove('revealed');
	}
	entry.node.classList.add('revealed');
	scrollTo(entry.node, 'center');
	markIndex(section);
	entry.node.querySelector<HTMLElement>('.switch, .select-menu-button, input, textarea')?.focus({ preventScroll: true });
}

/** Marks the section at the top of the view as the page scrolls. */
function followScroll(): void {
	const top = window.scrollY + 80;
	let current: string | undefined;
	let at = -1;
	for (const id of indexLinks.keys()) {
		const node = sectionNode(id);
		// The lowest one that has reached the top.
		if (node && !node.hidden && node.offsetTop <= top && node.offsetTop >= at) {
			current = id;
			at = node.offsetTop;
		}
	}
	if (current) {
		markIndex(current);
	}
}

window.addEventListener('scroll', followScroll, { passive: true });

/** The page's own sections, drawn again with each view: the Gemini CLI's settings, what agents load, and Trusted Folders in the section the host put it in. */
function drawLoads(view: SettingsPageView): void {
	const f = frame!;
	// Jira, GitLab, SonarQube, Snyk and Figma are connected on their own page, not added as servers.
	const serverActions = el('div', 'section-actions');
	serverActions.append(button('secondary', strings.connections, () => post({ type: 'connections' }), 'plug'), button('primary', strings.addServer, () => post({ type: 'addServer' }), 'add'));
	const servers = section(strings.servers, strings.serversHint, serverActions);
	servers.append(listOf(view.servers, serverRow, strings.noServers));

	const skills = section(strings.skills, strings.skillsHint, button('secondary', strings.newSkill, () => post({ type: 'newSkill' }), 'add'));
	skills.append(listOf(view.skills, skillRow, strings.noSkills));

	const subagents = section(strings.subagents, strings.subagentsHint, button('secondary', strings.newSubagent, () => post({ type: 'newSubagent' }), 'add'));
	subagents.append(listOf(view.subagents, subagentRow, strings.noSubagents));

	const hooks = section(strings.hooks, strings.hooksHint, button('secondary', strings.addHook, () => post({ type: 'addHook' }), 'add'));
	hooks.append(listOf(view.hooks, hookRow, strings.noHooks));

	const extensions = section(strings.extensions, strings.extensionsHint, button('secondary', strings.installExtension, () => post({ type: 'installExtension' }), 'cloud-download'));
	extensions.append(cliRows(view.extensions, extensionRow, strings.noExtensions));

	const memoryActions = el('div', 'section-actions');
	memoryActions.append(
		button('icon-button', '', () => post({ type: 'refreshMemory' }), 'refresh', strings.refresh),
		button('secondary', strings.addMemory, () => post({ type: 'addMemory' }), 'add'));
	const memory = section(strings.memory, strings.memoryHint, memoryActions);
	memory.append(cliRows(view.memory, memoryRow, strings.noMemory));

	const rules = section(strings.rules, strings.rulesHint);
	const rulesList = el('div', 'rows');
	rulesList.append(...view.rules.map(rulesRow));
	rules.append(rulesList);

	const heading = el('div', 'section-header settings-loads-header');
	heading.append(el('h2', undefined, strings.loads));

	// Trusted Folders belongs with the permissions: in the section the host names, else with what agents load.
	const trust = trustSection(view.trust);
	const trustHost = view.settings.find(each => each.trust);
	const trustHolder = trustHost && sectionNodes.get(trustHost.id)?.querySelector('.section-extra');

	// Re-drawing replaces every element of these sections; keep keyboard focus on the same control.
	const focused = document.activeElement instanceof HTMLElement && document.activeElement.closest('.own-section') ? document.activeElement.getAttribute('aria-label') ?? document.activeElement.textContent : undefined;
	f.cli.replaceChildren(preferencesSection(view.preferences));
	f.loads.replaceChildren(heading, rules, memory, skills, subagents, servers, hooks, extensions, contextSection(view.contextCost, view.developer), ...trustHolder ? [] : [trust]);
	trustHolder?.replaceChildren(trust);
	if (focused) {
		[...f.content.querySelectorAll<HTMLElement>('.own-section button')].find(b => (b.getAttribute('aria-label') ?? b.textContent) === focused)?.focus();
	}
	applyFilter();
}

/** What the page's own sections were last drawn from. */
let drawnLoads = '';

function render(view: SettingsPageView): void {
	frame ??= buildFrame();
	patchSettings(view.settings);
	// A changed setting sends the whole view again: the page's own sections are drawn again only when something in them changed, or Trusted Folders moved.
	const from = JSON.stringify({ ...view, settings: view.settings.find(each => each.trust)?.id });
	if (from !== drawnLoads) {
		drawnLoads = from;
		drawLoads(view);
	}
}

start(message => {
	if (message.type === 'view') {
		render(message.view);
	} else if (message.type === 'reveal') {
		reveal(message.section, message.key);
	}
});
