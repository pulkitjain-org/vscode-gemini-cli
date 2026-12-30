/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// GEMINI-FORK: the search popup, from the search button in the title bar:
// one box over the agents, what their chats say and the window's files. The
// Gemini extension finds the rows (`_gemini.search`) and opens the one chosen
// (`_gemini.searchOpen`); this draws them, in the middle of the window, as
// the New agent popup is drawn (geminiNewAgentDialog.ts): a webview cannot
// float over the window, and Quick Open lists one kind of thing at a time.
// A query that starts with `>` hands over to the Command Palette.

import { $, addDisposableListener, append, clearNode, EventHelper, EventType } from '../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../base/browser/keyboardEvent.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { KeyCode, KeyMod } from '../../../../base/common/keyCodes.js';
import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { ResultKind } from '../../../../platform/keybinding/common/keybindingResolver.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { geminiSearchKinds, geminiSearchLabelParts, geminiSearchMove, geminiSearchNextScope, geminiSearchRows, GeminiSearchKind, GeminiSearchResults, GeminiSearchRow, GeminiSearchScope } from '../common/geminiSearchModel.js';
import './geminiSearch.css';

/** The command the title bar's search button runs. */
export const geminiSearchCommandId = 'gemini.search';

/** How long after the last key the extension is asked. */
const typingDelayMs = 120;

/** The commands a key may still run while the popup is open, as in the New agent popup. */
const popupCommands: ReadonlySet<string> = new Set([
	'undo',
	'redo',
	'workbench.action.quit',
	'workbench.action.reloadWindow',
	'copy',
	'cut',
	'editor.action.selectAll',
	'editor.action.clipboardCopyAction',
	'editor.action.clipboardCutAction',
	'editor.action.clipboardPasteAction',
]);

const kindIcon: { readonly [kind in GeminiSearchKind]: ThemeIcon } = { agents: Codicon.sparkle, chats: Codicon.comment, files: Codicon.file };

function kindName(kind: GeminiSearchKind): string {
	return kind === 'agents' ? localize('gemini.search.agents', "Agents") : kind === 'chats' ? localize('gemini.search.chats', "Chats") : localize('gemini.search.files', "Files");
}

class GeminiSearchAction extends Action2 {
	constructor() {
		super({ id: geminiSearchCommandId, title: localize2('gemini.search.title', "Search Agents, Chats and Files"), icon: Codicon.search, f1: false });
	}
	run(accessor: ServicesAccessor): void {
		const layoutService = accessor.get(ILayoutService);
		const commandService = accessor.get(ICommandService);
		const quickInputService = accessor.get(IQuickInputService);
		const keybindingService = accessor.get(IKeybindingService);
		// One box at a time: Quick Open or the Command Palette, if open, closes.
		void quickInputService.cancel();
		showSearch(layoutService.activeContainer, {
			search: async query => await commandService.executeCommand<GeminiSearchResults>('_gemini.search', query),
			open: target => void commandService.executeCommand('_gemini.searchOpen', target).then(undefined, () => undefined),
			commands: rest => quickInputService.quickAccess.show(`>${rest}`),
			// A key that would run a workbench command behind the popup goes nowhere.
			holdShortcut: event => {
				const resolved = keybindingService.softDispatch(event, layoutService.activeContainer);
				if (resolved.kind === ResultKind.KbFound && resolved.commandId && !popupCommands.has(resolved.commandId)) {
					EventHelper.stop(event, true);
				}
			},
		});
	}
}

registerAction2(GeminiSearchAction);

interface SearchHost {
	/** The extension's rows for a query; undefined when it has none to give, such as before it has started. */
	search(query: string): Promise<GeminiSearchResults | undefined>;
	open(target: unknown): void;
	/** Opens the Command Palette with `rest` typed. */
	commands(rest: string): void;
	holdShortcut(event: StandardKeyboardEvent): void;
}

let closeOpen: (() => void) | undefined;

function showSearch(container: HTMLElement, host: SearchHost): void {
	// The button again closes it, as Escape does.
	if (closeOpen) {
		closeOpen();
		return;
	}
	const disposables = new DisposableStore();
	const previousFocus = container.ownerDocument.activeElement as HTMLElement | null;
	const block = append(container, $('.monaco-dialog-modal-block.gemini-search-block'));
	const popup = append(block, $('.gemini-search', { role: 'dialog', 'aria-modal': 'true', 'aria-label': localize('gemini.search.label', "Search agents, chats and files") }));

	const top = append(popup, $('.top'));
	append(top, $(`span.icon${ThemeIcon.asCSSSelector(Codicon.search)}`, { 'aria-hidden': 'true' }));
	const input = append(top, $('input', {
		type: 'text', spellcheck: 'false', autocomplete: 'off', role: 'combobox', 'aria-expanded': 'true', 'aria-controls': 'gemini-search-list', 'aria-autocomplete': 'list',
		placeholder: localize('gemini.search.placeholder', "Search agents, chats and files"),
	})) as HTMLInputElement;
	append(top, $('span.key', { 'aria-hidden': 'true' }, 'esc'));
	const chips = append(popup, $('.chips', { role: 'tablist' }));
	const list = append(popup, $('.list#gemini-search-list', { role: 'listbox' }));
	const footer = append(popup, $('.footer'));
	append(footer, $('span', undefined, localize('gemini.search.keys', "\u2191\u2193 to move, Return to open, Tab for the next kind")));
	append(footer, $('span.commands', undefined, localize('gemini.search.commandsHint', "> runs a command")));

	let results: GeminiSearchResults | undefined;
	let scope: GeminiSearchScope = 'all';
	let rows: GeminiSearchRow[] = [];
	let selected = -1;
	let run = 0;
	let timer: ReturnType<typeof setTimeout> | undefined;

	const close = () => {
		closeOpen = undefined;
		disposables.dispose();
		block.remove();
	};
	closeOpen = () => {
		close();
		previousFocus?.focus();
	};
	disposables.add(toDisposable(() => clearTimeout(timer)));

	const select = (index: number, reveal: boolean) => {
		list.children[selected]?.classList.remove('selected');
		list.children[selected]?.setAttribute('aria-selected', 'false');
		selected = index;
		const row = list.children[index] as HTMLElement | undefined;
		row?.classList.add('selected');
		row?.setAttribute('aria-selected', 'true');
		if (row) {
			input.setAttribute('aria-activedescendant', row.id);
			if (reveal) {
				row.scrollIntoView({ block: 'nearest' });
			}
		} else {
			input.removeAttribute('aria-activedescendant');
		}
	};

	const choose = (index: number) => {
		const row = rows[index];
		if (row?.type === 'more') {
			setScope(row.kind);
		} else if (row?.type === 'hit') {
			// What it opens takes the focus, not what had it before.
			close();
			host.open(row.hit.open);
		}
	};

	const setScope = (next: GeminiSearchScope) => {
		scope = next;
		render();
		input.focus();
	};

	const render = () => {
		clearNode(chips);
		clearNode(list);
		selected = -1;
		const query = input.value.trim();
		chips.classList.toggle('hidden', !results);
		if (!results) {
			rows = [];
			append(list, $('.note', undefined, localize('gemini.search.hint', "Find an agent by its name, a message in any agent's chat, or a file.")));
			return;
		}
		// A kind that the new query finds nothing of is no longer the scope.
		if (scope !== 'all' && !results[scope].length) {
			scope = 'all';
		}
		const found = results;
		const chip = (id: GeminiSearchScope, label: string) => {
			const button = append(chips, $('button.chip', { type: 'button', role: 'tab', tabindex: '-1', 'aria-selected': String(scope === id) }, label));
			button.classList.toggle('on', scope === id);
			button.onclick = () => setScope(id);
		};
		chip('all', localize('gemini.search.all', "All"));
		for (const kind of geminiSearchKinds) {
			if (found[kind].length) {
				chip(kind, localize('gemini.search.chip', "{0} {1}", kindName(kind), Math.max(found.totals[kind], found[kind].length)));
			}
		}
		rows = geminiSearchRows(found, scope);
		if (!rows.length) {
			append(list, $('.note', undefined, localize('gemini.search.none', "Nothing has \"{0}\".", query)));
			return;
		}
		rows.forEach((row, index) => {
			if (row.type === 'heading') {
				append(list, $('.heading', { role: 'presentation' }, kindName(row.kind)));
				return;
			}
			const element = append(list, $('.row', { role: 'option', id: `gemini-search-row-${index}`, 'aria-selected': 'false' }));
			if (row.type === 'more') {
				append(element, $(`span.icon${ThemeIcon.asCSSSelector(Codicon.ellipsis)}`, { 'aria-hidden': 'true' }));
				append(element, $('span.label.more', undefined, row.kind === 'agents' ? localize('gemini.search.moreAgents', "{0} more agents", row.count)
					: row.kind === 'chats' ? localize('gemini.search.moreChats', "{0} more in chats", row.count) : localize('gemini.search.moreFiles', "{0} more files", row.count)));
			} else {
				append(element, $(`span.icon${ThemeIcon.asCSSSelector(kindIcon[row.kind])}`, { 'aria-hidden': 'true' }));
				const label = append(element, $('span.label'));
				for (const part of geminiSearchLabelParts(row.hit.label, found.terms)) {
					label.appendChild(part.match ? $('span.match', undefined, part.text) : label.ownerDocument.createTextNode(part.text));
				}
				if (row.hit.detail) {
					append(element, $('span.detail', undefined, row.hit.detail));
				}
			}
			element.onmousemove = () => {
				if (selected !== index) {
					select(index, false);
				}
			};
			element.onclick = () => choose(index);
		});
		select(geminiSearchMove(rows, -1, 1), false);
	};

	const searchNow = async () => {
		const query = input.value.trim();
		const mine = ++run;
		if (!query || query.startsWith('>')) {
			results = undefined;
			render();
			return;
		}
		let found: GeminiSearchResults | undefined;
		try {
			found = await host.search(query);
		} catch {
			// The extension has not started, or its command failed: nothing to list.
		}
		if (mine === run && closeOpen) {
			results = found ?? { terms: [], agents: [], chats: [], files: [], totals: { agents: 0, chats: 0, files: 0 } };
			render();
		}
	};

	disposables.add(addDisposableListener(input, EventType.INPUT, () => {
		clearTimeout(timer);
		timer = setTimeout(() => void searchNow(), typingDelayMs);
	}));
	disposables.add(addDisposableListener(block, EventType.MOUSE_DOWN, e => {
		if (e.target === block) {
			closeOpen?.();
		} else if (e.target !== input) {
			// A click on a row or a chip leaves the cursor in the box.
			e.preventDefault();
		}
	}));
	disposables.add(addDisposableListener(popup, EventType.KEY_DOWN, e => {
		const event = new StandardKeyboardEvent(e);
		if (event.equals(KeyCode.Escape)) {
			EventHelper.stop(e, true);
			closeOpen?.();
		} else if (event.equals(KeyCode.DownArrow) || event.equals(KeyCode.UpArrow)) {
			e.preventDefault();
			select(geminiSearchMove(rows, selected, event.equals(KeyCode.DownArrow) ? 1 : -1), true);
		} else if (event.equals(KeyCode.Tab) || event.equals(KeyMod.Shift | KeyCode.Tab)) {
			// The focus stays in the box: Tab goes through the kinds.
			e.preventDefault();
			if (results) {
				setScope(geminiSearchNextScope(results, scope, event.shiftKey ? -1 : 1));
			}
		} else if (event.equals(KeyCode.Enter)) {
			e.preventDefault();
			const query = input.value.trim();
			if (query.startsWith('>')) {
				close();
				host.commands(query.slice(1).trimStart());
			} else {
				choose(selected);
			}
		} else {
			host.holdShortcut(event);
		}
	}));
	render();
	input.focus();
}
