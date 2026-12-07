/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The Connections page (src/host/connectionsPage.ts): the team's tools, each
// with its logo and state, and an in-page dialog to connect one.

import type { TeamToolId } from '../src/acp/teamHttp';
import type { ConnectionRowView, ConnectionsStrings, ConnectionsView, FromConnections, JiraSiteRowView, ToConnections } from '../src/host/connectionsProtocol';
import { button, el, format, icon, keepFocus } from './panelDom';
import { bootPage } from './panelBoot';
import { toolLogo } from './toolLogos';
// The themed tooltips of the dialogs' Close and Sync Design System: the buttons mark theirs, this shows them.
import './tooltip';

const { strings, post, main: page, start } = bootPage<ToConnections, FromConnections, ConnectionsStrings>();
const repoMenuUrl = document.querySelector<HTMLScriptElement>('script[data-strings]')?.dataset.connectionsMenu;
let repoMenu: Promise<import('./connectionsMenu').RepoMenu> | undefined;

let view: ConnectionsView | undefined;
/** The open Connect dialog, if any. */
let dialog: { readonly tool: TeamToolId; readonly node: HTMLElement; readonly result: HTMLElement; readonly submit: HTMLButtonElement; readonly returnFocus: HTMLElement | null } | undefined;

/** A Jira site after the first, for the dialog: its id, or none to add one. */
type SiteTarget = Partial<Pick<JiraSiteRowView, 'id' | 'name' | 'url' | 'email'>>;

function stateClass(row: Pick<ConnectionRowView, 'kind' | 'tool'>): string {
	switch (row.kind) {
		case 'connected':
			return 'ok';
		case 'checking':
		case 'off':
			return 'idle';
		case 'unreachable':
			return row.tool === 'figma' ? 'idle' : 'warn';
		default:
			return 'error';
	}
}

function logoTile(tool: TeamToolId, size = 20): HTMLElement {
	const tile = el('div', 'tool-tile');
	tile.append(toolLogo(tool, size));
	return tile;
}

function toolRow(row: ConnectionRowView): HTMLElement {
	const node = el('div', `row tool-row${row.saved ? '' : ' not-connected'}`);
	node.dataset.tool = row.tool;
	const main = el('div', 'row-main');
	const title = el('div', 'row-title');
	title.append(el('span', 'name', row.name), ...row.sites?.length && row.siteName ? [el('span', 'tag', row.siteName)] : [], statePill(row), ...row.pills.map(pill => el('span', 'tag', pill)));
	main.append(title);
	if (row.detail) {
		main.append(el('div', 'row-detail', row.detail));
	}
	if (row.token) {
		main.append(el('div', 'row-detail', row.token));
	}
	const actions = el('div', 'row-actions');
	if (!row.saved && row.kind === 'checking') {
		// Connecting Snyk or Figma: the check runs; the row shows its answer.
		const busy = button('', strings.checking, () => undefined);
		busy.prepend(spinner());
		busy.disabled = true;
		actions.append(busy);
	} else if (!row.saved && row.tool === 'confluence') {
		const connectButton = button('', strings.connect, () => openConfluenceDialog(row));
		connectButton.disabled = !row.choices?.length;
		actions.append(connectButton);
	} else if (!row.saved) {
		const connectButton = button('', strings.connect, () => {
			if (!row.needsToken) {
				connectButton.disabled = true;
				connectButton.replaceChildren(spinner(), el('span', undefined, strings.checking));
			}
			connect(row);
		});
		actions.append(connectButton);
	} else {
		if (row.kind === 'unreachable' && row.tool === 'figma') {
			actions.append(button('', strings.openFigma, () => post({ type: 'openFigma' })));
		} else if (row.kind !== 'connected' && row.kind !== 'checking') {
			actions.append(button('', strings.tryAgain, () => post({ type: 'refresh', tool: row.tool })));
		}
		if (row.designSystem && row.kind === 'connected') {
			const repos = row.designSystemRepos;
			const sync = button('', strings.syncDesignSystem, () => {
				if (!repos?.length) {
					post({ type: 'syncDesignSystem' });
					return;
				}
				// Several repositories name a design system: ask which in the page's own menu.
				// eslint-disable-next-line eslint-js/no-restricted-syntax
				repoMenu ??= (repoMenuUrl ? import(/* webpackIgnore: true */ repoMenuUrl) as Promise<typeof import('./connectionsMenu')> : Promise.reject(new Error('no menu'))).then(module => module.createRepoMenu(strings.syncWhich));
				void repoMenu.then(menu => menu.toggle(sync, repos, folder => post({ type: 'syncDesignSystem', folder })), () => {
					repoMenu = undefined;
					post({ type: 'syncDesignSystem' });
				});
			}, undefined, row.designSystem);
			actions.append(sync);
		}
		if (row.needsToken) {
			actions.append(button('quiet', strings.replaceToken, () => openDialog(row)));
		}
		actions.append(button('quiet', strings.disconnect, () => post({ type: 'disconnect', tool: row.tool })));
		if (row.sites && row.tool === 'jira') {
			actions.append(button('quiet', strings.addSite, () => openDialog(row, {}), 'add'));
		}
		if (row.choices?.length) {
			actions.append(button('quiet', strings.confluenceAnother, () => openConfluenceDialog(row), 'add'));
		}
	}
	if (row.sites?.length) {
		const sites = el('div', 'site-rows');
		row.sites.forEach(site => sites.append(siteRow(row, site)));
		main.append(sites);
	}
	const logo = el('span', 'tool-mark');
	logo.append(toolLogo(row.tool, 22));
	node.append(logo, main, actions);
	return node;
}

function statePill(row: Pick<ConnectionRowView, 'kind' | 'tool' | 'label'>): HTMLElement {
	const state = el('span', `state-pill ${stateClass(row)}`);
	state.append(el('span', 'state-dot'), el('span', undefined, row.label));
	return state;
}

/** A Jira site after the first: its name, address and state, with its own token. */
function siteRow(row: ConnectionRowView, site: JiraSiteRowView): HTMLElement {
	const node = el('div', 'site-row');
	node.dataset.site = site.id;
	const main = el('div', 'row-main');
	const title = el('div', 'row-title');
	title.append(el('span', 'name', site.name), el('span', 'tag', hostOf(site.url)), statePill({ ...site, tool: row.tool }));
	main.append(title);
	if (site.detail) {
		main.append(el('div', 'row-detail', site.detail));
	}
	const actions = el('div', 'row-actions');
	if (site.kind !== 'connected' && site.kind !== 'checking') {
		actions.append(button('', strings.tryAgain, () => post({ type: 'refresh', tool: row.tool })));
	}
	if (row.tool === 'confluence') {
		// Its token is the Jira site's: replaced there.
		actions.append(button('quiet', strings.disconnect, () => post({ type: 'removeConfluence', id: site.id })));
	} else {
		actions.append(
			button(site.kind === 'auth' ? 'primary' : 'quiet', strings.replaceToken, () => openDialog(row, site)),
			button('quiet', strings.removeSite, () => post({ type: 'removeSite', id: site.id })),
		);
	}
	node.append(main, actions);
	return node;
}

function hostOf(url: string): string {
	try {
		return new URL(url).host;
	} catch {
		return url;
	}
}

/** Confluence's Connect dialog: which Jira site's account to use; Confluence on Cloud shares it. */
function openConfluenceDialog(row: ConnectionRowView): void {
	closeDialog();
	const returnFocus = document.activeElement as HTMLElement | null;
	const backdrop = el('div', 'dialog-backdrop');
	const box = el('div', 'dialog');
	box.setAttribute('role', 'dialog');
	box.setAttribute('aria-modal', 'true');
	box.setAttribute('aria-labelledby', 'connect-confluence');
	const head = el('div', 'dialog-head');
	const title = el('h2', undefined, strings.confluenceTitle);
	title.id = 'connect-confluence';
	head.append(logoTile('confluence', 18), title, button('icon-button', '', closeDialog, 'close', strings.close));
	const body = el('div', 'dialog-body');
	body.append(el('p', 'hint', strings.confluenceText));
	const options = el('div', 'choice-list');
	options.setAttribute('role', 'radiogroup');
	let chosen = row.choices?.find(choice => !choice.problem)?.id;
	for (const choice of row.choices ?? []) {
		const option = el('label', `choice${choice.problem ? ' off' : ''}`);
		const radio = el('input');
		radio.type = 'radio';
		radio.name = 'confluence-site';
		radio.disabled = !!choice.problem;
		radio.checked = choice.id === chosen;
		radio.addEventListener('change', () => chosen = choice.id);
		const text = el('span', 'choice-text');
		text.append(el('strong', undefined, format(strings.useJiraAccount, choice.name)), el('span', 'mono hint', choice.host));
		if (choice.problem) {
			text.append(el('span', 'choice-problem', choice.problem));
		}
		option.append(radio, text);
		options.append(option);
	}
	body.append(options);
	const result = el('div', 'dialog-result');
	result.setAttribute('role', 'status');
	body.append(result);
	const foot = el('div', 'dialog-foot');
	const submit = button('primary', strings.connect, () => {
		if (!chosen || !dialog) {
			return;
		}
		dialog.result.className = 'dialog-result checking';
		dialog.result.replaceChildren(spinner(), el('span', undefined, strings.checking));
		dialog.submit.disabled = true;
		post({ type: 'connectConfluence', id: chosen });
	});
	submit.disabled = !chosen;
	foot.append(el('span', 'spacer'), button('', strings.cancel, closeDialog), submit);
	box.append(head, body, foot);
	box.addEventListener('keydown', event => {
		if (event.key === 'Escape') {
			event.preventDefault();
			closeDialog();
		}
	});
	backdrop.addEventListener('mousedown', event => event.target === backdrop && closeDialog());
	backdrop.append(box);
	document.body.append(backdrop);
	dialog = { tool: 'confluence', node: backdrop, result, submit, returnFocus };
	(box.querySelector<HTMLInputElement>('input:checked') ?? submit).focus();
}

function connect(row: ConnectionRowView): void {
	if (row.needsToken) {
		openDialog(row);
	} else {
		// Snyk and Figma need no token: turn on and check.
		post({ type: 'connect', tool: row.tool });
	}
}

function permissionRow(title: string, detail: string, answer: string, tools: readonly TeamToolId[]): HTMLElement {
	const node = el('div', 'row permission-row');
	const main = el('div', 'row-main');
	const heading = el('div', 'row-title');
	heading.append(el('span', 'name', title));
	const logos = el('span', 'permission-logos');
	tools.forEach(tool => logos.append(toolLogo(tool, 13)));
	heading.append(logos);
	main.append(heading, el('div', 'row-detail', detail));
	node.append(main, el('span', 'tag', answer));
	return node;
}

/** Draws the page for `view`; a view arrives with every state tick, so focus stays on the control the user had. */
function render(): void {
	if (view) {
		keepFocus(page, draw);
	}
}

function draw(): void {
	if (!view) {
		return;
	}
	page.replaceChildren();
	const header = el('header', 'settings-header');
	const intro = el('div');
	intro.append(el('h1', undefined, strings.title), el('p', 'hint', strings.subtitle));
	const headerActions = el('div', 'section-actions');
	headerActions.append(button('', strings.checkAll, () => post({ type: 'checkAll' }), 'refresh'));
	header.append(intro, headerActions);
	page.append(header);

	if (view.teamServers) {
		// The repository runs its own Jira and GitLab servers in the CLI: say what that means, and open the file.
		const card = el('section', 'team-servers');
		card.append(el('h2', undefined, format(strings.teamServersTitle, view.teamServers.file, view.teamServers.servers.map(s => s.name).join(', '))), el('p', 'hint', strings.teamServersText));
		const list = el('ul', 'team-server-list');
		for (const server of view.teamServers.servers) {
			const item = el('li');
			// The file either lists the tools it keeps or the ones it leaves out.
			const tools = server.included ? format(strings.teamServerIncluded, String(server.included)) : server.excluded ? format(strings.teamServerExcluded, String(server.excluded)) : '';
			item.append(el('strong', undefined, server.name), el('span', 'mono', ` · ${[format(strings.teamServerLine, server.image ?? '', server.tokenEnv.map(v => `$${v}`).join(', ')), tools].filter(Boolean).join(' · ')}`));
			list.append(item);
		}
		const actions = el('div', 'row-actions');
		actions.append(button('primary', strings.takeOverServers, () => post({ type: 'takeOverTeamServers' })), button('', strings.openSettings, () => post({ type: 'openTeamServers' })));
		card.append(list, actions);
		page.append(card);
	}

	if (view.allowlist) {
		const note = el('div', 'allowlist-note');
		const text = format(strings.allowlistExcluded, view.allowlist.file, 'geminicode-tools');
		const body = el('div', 'allowlist-text');
		body.append(icon('warning'), el('span', undefined, text));
		const actions = el('div', 'row-actions');
		actions.append(button('primary', strings.removeExclusion, () => post({ type: 'allowlist' })));
		actions.append(button('quiet', strings.openFile, () => post({ type: 'openAllowlistFile' })));
		note.append(body, actions);
		page.append(note);
	}

	const tools = el('section', 'settings-section');
	const toolsHeader = el('div', 'section-header');
	const toolsText = el('div');
	const hint = el('p', 'hint');
	if (view.defaultsFile) {
		const link = el('a', 'mono', view.defaultsFile);
		link.href = '#';
		link.addEventListener('click', event => {
			event.preventDefault();
			post({ type: 'openDefaults' });
		});
		const [before, after] = strings.defaultsHint.split('{0}');
		hint.append(before ?? '', link, after ?? '');
	} else {
		hint.textContent = strings.toolsHint;
	}
	toolsText.append(el('h2', undefined, strings.tools), hint);
	toolsHeader.append(toolsText);
	const rows = el('div', 'rows');
	view.rows.forEach(row => rows.append(toolRow(row)));
	tools.append(toolsHeader, rows);
	page.append(tools);

	const permissions = el('section', 'settings-section');
	const permissionsHeader = el('div', 'section-header');
	const permissionsText = el('div');
	permissionsText.append(el('h2', undefined, strings.permissions), el('p', 'hint', strings.permissionsHint));
	permissionsHeader.append(permissionsText);
	const permissionRows = el('div', 'rows');
	permissionRows.append(
		permissionRow(strings.reads, strings.readsDetail, strings.alwaysAllowed, ['jira', 'confluence', 'gitlab', 'sonar', 'snyk', 'figma']),
		permissionRow(strings.writes, strings.writesDetail, strings.askEachTime, ['jira', 'gitlab']),
		permissionRow(strings.confirmWrites, strings.confirmWritesDetail, strings.askOnceOnly, ['jira', 'gitlab']),
	);
	permissions.append(permissionsHeader, permissionRows);
	page.append(permissions);
}

function field(label: string, hint: string, input: HTMLInputElement, trailing?: HTMLElement): HTMLElement {
	const node = el('label', 'dialog-field');
	node.append(el('span', 'field-label', label), el('span', 'hint', hint));
	const box = el('div', 'field-box');
	box.append(input);
	if (trailing) {
		box.append(trailing);
	}
	node.append(box);
	return node;
}

function input(type: string, value: string, placeholder: string, autocomplete: AutoFill): HTMLInputElement {
	const node = el('input');
	node.type = type;
	node.value = value;
	node.placeholder = placeholder;
	node.autocomplete = autocomplete;
	node.spellcheck = false;
	return node;
}

/** The Connect dialog for `row`, or for one of Jira's other sites (`site`, empty to add one). */
function openDialog(row: ConnectionRowView, site?: SiteTarget): void {
	closeDialog();
	const returnFocus = document.activeElement as HTMLElement | null;
	const backdrop = el('div', 'dialog-backdrop');
	const box = el('div', 'dialog');
	box.setAttribute('role', 'dialog');
	box.setAttribute('aria-modal', 'true');
	const titleId = `connect-${row.tool}`;
	box.setAttribute('aria-labelledby', titleId);

	const head = el('div', 'dialog-head');
	const title = el('h2', undefined, site && !site.id ? strings.addSite : format(strings.connectTitle, site?.name ?? row.name));
	title.id = titleId;
	head.append(logoTile(row.tool, 18), title, button('icon-button', '', closeDialog, 'close', strings.close));

	const server = input('url', site ? site.url ?? '' : row.url ?? '', row.tool === 'jira' ? 'https://your-site.atlassian.net' : `https://${row.tool === 'sonar' ? 'sonar' : 'gitlab'}.example.internal`, 'off');
	const serverHint = [row.urlFromDefaults ? format(strings.serverHintDefaults, view?.defaultsFile ?? '') : format(strings.serverHint, row.name), row.tool === 'jira' ? '' : format(strings.serverHintVpn, row.name)].filter(Boolean).join(' ');
	const email = input('email', site ? site.email ?? row.email ?? '' : row.email ?? '', 'you@company.com', 'email');
	const name = input('text', site ? site.name ?? '' : row.siteName ?? '', '', 'off');
	const token = input('password', '', '', 'off');
	const create = button('link-button', strings.createToken, () => post({ type: 'createToken', tool: row.tool, url: server.value.trim() || undefined }), 'link-external');
	create.disabled = row.tool !== 'jira' && !server.value.trim();
	server.addEventListener('input', () => create.disabled = row.tool !== 'jira' && !server.value.trim());
	const tokenHint = row.tool === 'jira' ? strings.tokenHintJira : row.tool === 'gitlab' ? strings.tokenHintGitlab : strings.tokenHintSonar;

	const body = el('div', 'dialog-body');
	if (row.tool === 'jira' && (site || row.sites?.length)) {
		body.append(field(strings.siteName, strings.siteNameHint, name));
	}
	body.append(field(strings.server, serverHint, server));
	if (row.tool === 'jira') {
		body.append(field(strings.email, strings.emailHint, email));
	}
	body.append(field(strings.token, tokenHint, token, create));
	const result = el('div', 'dialog-result');
	result.setAttribute('role', 'status');
	const note = el('div', 'keychain-note');
	note.append(icon('lock'), el('span', undefined, format(strings.keychainNote, row.name)));
	body.append(result, note);

	const foot = el('div', 'dialog-foot');
	const submit = button('primary', strings.connect, () => submitDialog(row, site, { name, server, email, token }));
	foot.append(el('span', 'spacer'), button('', strings.cancel, closeDialog), submit);

	box.append(head, body, foot);
	box.addEventListener('keydown', event => {
		if (event.key === 'Escape') {
			event.preventDefault();
			closeDialog();
		} else if (event.key === 'Enter' && (event.target as HTMLElement).tagName === 'INPUT') {
			event.preventDefault();
			submit.click();
		} else if (event.key === 'Tab') {
			// Keep focus inside the dialog.
			const focusable = [...box.querySelectorAll<HTMLElement>('input, button:not(:disabled)')];
			const first = focusable[0];
			const last = focusable[focusable.length - 1];
			if (event.shiftKey && document.activeElement === first) {
				event.preventDefault();
				last.focus();
			} else if (!event.shiftKey && document.activeElement === last) {
				event.preventDefault();
				first.focus();
			}
		}
	});
	backdrop.addEventListener('mousedown', event => event.target === backdrop && closeDialog());
	backdrop.append(box);
	document.body.append(backdrop);
	dialog = { tool: row.tool, node: backdrop, result, submit, returnFocus };
	(site && !site.id ? name : server.value ? row.tool === 'jira' && !email.value ? email : token : server).focus();
}

function submitDialog(row: ConnectionRowView, site: SiteTarget | undefined, fields: { readonly name: HTMLInputElement; readonly server: HTMLInputElement; readonly email: HTMLInputElement; readonly token: HTMLInputElement }): void {
	const { name, server, email, token } = fields;
	if (!dialog) {
		return;
	}
	dialog.result.className = 'dialog-result checking';
	dialog.result.replaceChildren(icon('loading'), el('span', undefined, strings.checking));
	dialog.result.querySelector('.codicon')?.classList.add('codicon-modifier-spin');
	dialog.submit.disabled = true;
	if (site) {
		post({ type: 'connectSite', ...site.id ? { id: site.id } : {}, name: name.value.trim(), url: server.value.trim(), email: email.value.trim(), token: token.value.trim() });
		return;
	}
	post({ type: 'connect', tool: row.tool, url: server.value.trim(), email: row.tool === 'jira' ? email.value.trim() : undefined, token: token.value.trim(), ...row.tool === 'jira' && name.value.trim() ? { name: name.value.trim() } : {} });
}

function closeDialog(): void {
	if (!dialog) {
		return;
	}
	const { node, returnFocus } = dialog;
	dialog = undefined;
	node.remove();
	returnFocus?.focus();
}

function spinner(): HTMLElement {
	const node = icon('loading');
	node.classList.add('codicon-modifier-spin');
	return node;
}

function showRowError(tool: TeamToolId, text: string): void {
	const row = page.querySelector<HTMLElement>(`.tool-row[data-tool="${tool}"]`);
	if (!row) {
		return;
	}
	row.querySelector('.row-error')?.remove();
	const error = el('div', 'row-detail row-error');
	error.append(icon('error'), el('span', undefined, text));
	row.querySelector('.row-main')?.append(error);
	row.querySelectorAll<HTMLButtonElement>('.row-actions button').forEach(b => b.disabled = false);
}

start(message => {
	switch (message.type) {
		case 'view':
			view = message.view;
			render();
			return;
		case 'connectResult':
			if (dialog?.tool !== message.tool) {
				if (!message.ok) {
					// Snyk and Figma have no dialog: the row says what went wrong.
					showRowError(message.tool, message.message ?? '');
				}
				return;
			}
			if (message.ok) {
				closeDialog();
				return;
			}
			dialog.submit.disabled = false;
			dialog.result.className = 'dialog-result error';
			dialog.result.replaceChildren(icon('error'), el('span', undefined, message.message ?? ''));
			return;
	}
});
