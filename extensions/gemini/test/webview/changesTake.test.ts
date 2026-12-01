/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// @vitest-environment happy-dom

// The Changes panel's button for an agent on its own branch: it says what it
// does, a merge names the branch it goes into, and a preview offers the two
// ways out of it. The chevron's menu keeps previewing and taking apart.

import { beforeAll, describe, expect, it } from 'vitest';
import type { HTMLElement } from 'happy-dom';
import type { ChangesPanelView } from '../../src/host/panelProtocol';
import type { TryChoiceStrings } from '../../src/host/panelStrings';
import { hostExport, page, posted, sendToPage, showChangesPage, startScript } from './pages';

const { document } = page;

const view = (agent: Partial<ChangesPanelView['agent']>): ChangesPanelView => ({ agent: { title: 'Login fix', busy: false, canCommit: false, branch: 'gemini/login-fix', ...agent }, totals: { files: 1, added: 1, removed: 0 }, files: [{ path: '/copies/shop/login-fix/src/login.ts', name: 'login.ts', dir: 'src', created: false, added: 1, removed: 0 }] });
const labelled = () => ([...document.querySelector('.actions')!.querySelectorAll('button')] as HTMLElement[]).map(button => button.textContent!.trim()).filter(Boolean);
const show = (agent: Partial<ChangesPanelView['agent']>) => {
	sendToPage({ type: 'view', view: view(agent) });
	return labelled();
};

beforeAll(async () => {
	await showChangesPage();
	await startScript('changes');
});

describe('the Changes panel\'s button for an agent on its own branch', () => {
	it('says what it does, and a merge names the branch it goes into once that is known', () => {
		expect({
			untilAPickIsMade: show({}).at(-1),
			merge: show({ tryChoice: 'merge', into: 'feature/login' }).at(-1),
			mergeBranchNotReadYet: show({ tryChoice: 'merge' }).at(-1),
			mergeRequest: show({ tryChoice: 'mr', mergeRequests: true }).at(-1),
		}).toEqual({ untilAPickIsMade: 'Preview in Workspace', merge: 'Merge into feature/login', mergeBranchNotReadYet: 'Merge into Your Branch', mergeRequest: 'Open Merge Request' });
	});

	it('offers the two ways out of a preview, and posts the one clicked', () => {
		const buttons = show({ trying: true, tryChoice: 'merge', into: 'main' }).slice(-2);
		posted.length = 0;
		for (const button of ([...document.querySelector('.actions')!.querySelectorAll('button')] as HTMLElement[]).filter(button => button.textContent!.trim()).slice(-2)) {
			button.click();
		}
		expect({ buttons, posted }).toEqual({ buttons: ['Stop Preview', 'Take Changes'], posted: [{ type: 'takeBack' }, { type: 'keepTried' }] });
	});
});

describe('the chevron\'s menu', () => {
	it('lists previewing under one heading and the ways to take under another, with a merge request only when GitLab is connected', async () => {
		const strings = (await hostExport<() => TryChoiceStrings>('src/host/agents/tryChoices.ts', 'tryChoiceStrings'))();
		// The page modules are written against the DOM's types, so they load as scripts do (`startScript`), typed here by what the test uses.
		const { Menu } = await startScript('menu');
		const { createTryChoiceMenu } = await startScript('tryChoiceMenu') as unknown as { createTryChoiceMenu(menu: unknown, strings: TryChoiceStrings): { toggle(anchor: unknown, current: string, mergeRequests: boolean, pick: (choice: string) => void): void } };
		const menu = createTryChoiceMenu(Menu, strings);
		const anchor = document.createElement('button');
		document.body.append(anchor);
		const picked: string[] = [];
		const open = (mergeRequests: boolean) => {
			menu.toggle(anchor, 'merge', mergeRequests, choice => picked.push(choice));
			const shown = document.querySelector('.try-choice-menu')!;
			const read = { headings: [...shown.querySelectorAll('.menu-heading')].map(node => node.textContent), rows: [...shown.querySelectorAll('.menu-name')].map(node => node.textContent) };
			menu.toggle(anchor, 'merge', mergeRequests, choice => picked.push(choice));
			return read;
		};
		expect({ withGitLab: open(true), without: open(false) }).toEqual({
			withGitLab: { headings: ['Preview, and stop any time', 'Take, once'], rows: ['Preview in Workspace', 'Merge into Your Branch', 'Open Merge Request...'] },
			without: { headings: ['Preview, and stop any time', 'Take, once'], rows: ['Preview in Workspace', 'Merge into Your Branch'] },
		});
	});
});
