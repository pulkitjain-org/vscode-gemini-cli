/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// @vitest-environment happy-dom

// The Appearance page is drawn once. A pick comes back from the host as the
// new choices, which mark the options where they stand: the option the user
// picked from the keyboard is still the one with focus.

import { beforeAll, describe, expect, it } from 'vitest';
import type { HTMLElement } from 'happy-dom';
import type { AppearanceChoices, AppearanceStrings, AppearanceView } from '../../src/host/appearanceProtocol';
import { page, posted, sendToPage, startScript } from './pages';

const { document } = page;

const strings: AppearanceStrings = { title: 'Appearance', subtitle: 'Each choice applies at once.', theme: 'Theme', followsSystem: 'Follows the system.', moreThemes: 'More Themes...', font: 'Code font', icons: 'File icons' };

const choices: AppearanceChoices = { theme: 'GeminiCode Dark', font: 'jetbrains', icons: 'geminicode-icons', followsSystem: true };

const view: AppearanceView = {
	themes: [{ id: 'GeminiCode Dark', label: 'Dark', kind: 'dark' }, { id: 'GeminiCode Light', label: 'Light', kind: 'light' }],
	fonts: [{ id: 'jetbrains', label: 'JetBrains Mono', family: 'JetBrains Mono' }, { id: 'menlo', label: 'Menlo', family: 'Menlo' }],
	icons: [{ id: 'geminicode-icons', label: 'GeminiCode' }, { id: 'vs-seti', label: 'Seti' }, { id: null, label: 'None' }],
	files: [{ name: 'src', dark: 'data:image/svg+xml;base64,AA==', light: 'data:image/svg+xml;base64,AA==' }],
	choices,
};

const group = (name: string) => [...document.querySelectorAll(`[role="group"][aria-label="${name}"] button`)] as HTMLElement[];
const pressed = (name: string) => group(name).filter(button => button.getAttribute('aria-pressed') === 'true').map(button => button.textContent?.trim());

beforeAll(async () => {
	document.body.className = 'settings-page appearance-page';
	document.body.innerHTML = `<main id="page" class="settings"></main><script type="module" data-strings='${JSON.stringify(strings)}'></script>`;
	Object.assign(globalThis, {
		acquireVsCodeApi: () => ({ postMessage: (message: { type: string }) => posted.push(message), getState: () => undefined, setState: () => undefined }),
	});
	await startScript('appearance');
	sendToPage({ type: 'view', view });
	posted.length = 0;
});

describe('the Appearance page', () => {
	it('draws the heading, the theme\'s hint and each set with its chosen option pressed', () => {
		expect({
			heading: document.querySelector('h1')?.textContent,
			sections: [...document.querySelectorAll('h2')].map(node => node.textContent),
			hint: (document.querySelector('.settings-section .hint') as HTMLElement).hidden,
			theme: pressed('Theme'), font: pressed('Code font'), icons: pressed('File icons'),
			plain: document.querySelector('.appearance-files')?.classList.contains('plain'),
		}).toEqual({
			heading: 'Appearance', sections: ['Theme', 'Code font', 'File icons'], hint: false,
			theme: ['Dark'], font: ['JetBrains Mono'], icons: ['GeminiCode'], plain: false,
		});
	});

	it('posts each pick', () => {
		posted.length = 0;
		group('Theme')[1].click();
		group('Code font')[1].click();
		group('File icons')[2].click();
		(document.querySelector('.appearance-more') as HTMLElement).click();
		expect(posted).toEqual([{ type: 'theme', id: 'GeminiCode Light' }, { type: 'font', id: 'menlo' }, { type: 'icons', id: null }, { type: 'moreThemes' }]);
	});

	it('keeps focus on the picked option when its pick comes back as the new choices', () => {
		const seti = group('File icons')[1];
		seti.focus();
		sendToPage({ type: 'choices', choices: { ...choices, theme: 'GeminiCode Light', icons: 'vs-seti', followsSystem: false } });
		expect({
			focused: document.activeElement === seti, connected: seti.isConnected,
			theme: pressed('Theme'), icons: pressed('File icons'),
			hint: (document.querySelector('.settings-section .hint') as HTMLElement).hidden,
			plain: document.querySelector('.appearance-files')?.classList.contains('plain'),
		}).toEqual({ focused: true, connected: true, theme: ['Light'], icons: ['Seti'], hint: true, plain: true });
	});
});
