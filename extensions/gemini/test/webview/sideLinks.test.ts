/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// @vitest-environment happy-dom

// The side column of an agent's chat: its links in order, and Side Chat,
// which opens the view's own side question panel and asks the host for nothing.

import { beforeAll, describe, expect, it } from 'vitest';
import type { HTMLButtonElement } from 'happy-dom';
import { page, posted, sendToPage, showChatPage, startScript } from './pages';

const { document } = page;
const links = () => [...document.querySelectorAll('#side-links .side-link')] as unknown as HTMLButtonElement[];

beforeAll(async () => {
	await showChatPage();
	await startScript('chat');
	sendToPage({ type: 'reset', items: [], busy: false, status: { phase: 'ready', text: '' }, settings: {} });
	sendToPage({ type: 'sideLinks', links: { place: 'shop', added: 3, removed: 1 } });
});

describe('the side column', () => {
	it('ends with Side Chat, after the agent\'s own links', () => {
		expect(links().map(link => link.getAttribute('aria-label'))).toEqual(['Changes', 'Browser', 'Terminal', 'Files', 'Side Chat']);
	});

	it('opens a link of the agent\'s through the host, and Side Chat in the view', () => {
		const before = posted.length;
		const [, , , files, sideChat] = links();
		files.click();
		sideChat.click();
		expect(posted.slice(before)).toEqual([{ type: 'openSideLink', link: 'files' }]);
	});
});
