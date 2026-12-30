/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The Appearance page (src/host/appearance.ts): the colour theme, the code font
// and the file icons, each a set of choices that apply at once. The page is
// drawn once; a pick, or a change made elsewhere, only marks the chosen ones
// again, so keyboard focus stays on the option that was picked.

import type { AppearanceChoices, AppearanceStrings, AppearanceView, FromAppearance, ToAppearance } from '../src/host/appearanceProtocol';
import { bootPage } from './panelBoot';
import { el, icon } from './panelDom';

const { strings, post, main, start } = bootPage<ToAppearance, FromAppearance, AppearanceStrings>();

/** Marks the choices on the page as drawn; nothing until the first view. */
let mark: ((choices: AppearanceChoices) => void) | undefined;

function draw(view: AppearanceView): void {
	const marks: ((choices: AppearanceChoices) => void)[] = [];

	/** A set of choices under its heading, named by it for screen readers. */
	const section = (heading: string, className: string) => {
		const box = el('div', className);
		box.setAttribute('role', 'group');
		box.setAttribute('aria-label', heading);
		const node = el('section', 'settings-section');
		node.append(el('h2', undefined, heading), box);
		return { node, box };
	};

	/** One choice: a button that is pressed while `chosen` holds, and posts `message` when clicked. */
	const choice = (className: string, chosen: (choices: AppearanceChoices) => boolean, message: FromAppearance) => {
		const node = el('button', className);
		node.type = 'button';
		node.addEventListener('click', () => post(message));
		marks.push(choices => {
			const on = chosen(choices);
			node.classList.toggle('chosen', on);
			node.setAttribute('aria-pressed', String(on));
		});
		return node;
	};

	const themes = section(strings.theme, 'appearance-themes');
	const follows = el('p', 'hint', strings.followsSystem);
	marks.push(choices => follows.hidden = !choices.followsSystem);
	themes.box.before(follows);
	for (const theme of view.themes) {
		const card = choice(`appearance-theme ${theme.kind}`, choices => choices.theme === theme.id, { type: 'theme', id: theme.id });
		// A sketch of the theme: its side bar, and lines of text on its editor.
		const preview = el('span', 'appearance-preview');
		const lines = el('span', 'appearance-lines');
		lines.append(el('i', 'w70'), el('i', 'w45 on'), el('i', 'w85'), el('i', 'w60'));
		preview.append(el('span', 'appearance-side'), lines);
		preview.setAttribute('aria-hidden', 'true');
		const name = el('span', 'appearance-theme-name');
		name.append(el('span', undefined, theme.label), icon('check'));
		card.append(preview, name);
		themes.box.append(card);
	}
	const more = el('button', 'link-button appearance-more', strings.moreThemes);
	more.type = 'button';
	more.addEventListener('click', () => post({ type: 'moreThemes' }));
	themes.node.append(more);

	const fonts = section(strings.font, 'appearance-seg');
	for (const font of view.fonts) {
		const node = choice('', choices => choices.font === font.id, { type: 'font', id: font.id });
		node.textContent = font.label;
		// Each font's name in the font itself.
		node.style.fontFamily = font.family;
		fonts.box.append(node);
	}

	const icons = section(strings.icons, 'appearance-seg');
	for (const theme of view.icons) {
		const node = choice('', choices => choices.icons === theme.id, { type: 'icons', id: theme.id });
		node.textContent = theme.label;
		icons.box.append(node);
	}
	// GeminiCode's icons on a few files, for a dark and a light window; the names alone under another icon theme.
	const files = el('div', 'appearance-files');
	for (const file of view.files) {
		const row = el('span');
		for (const kind of ['dark', 'light'] as const) {
			const image = el('img', kind);
			image.src = file[kind];
			image.alt = '';
			row.append(image);
		}
		row.append(file.name);
		files.append(row);
	}
	marks.push(choices => files.classList.toggle('plain', choices.icons !== 'geminicode-icons'));
	icons.node.append(files);

	mark = choices => marks.forEach(apply => apply(choices));
	mark(view.choices);
	main.replaceChildren(el('h1', undefined, strings.title), el('p', 'hint', strings.subtitle), themes.node, fonts.node, icons.node);
}

start(message => {
	if (message.type === 'view') {
		draw(message.view);
	} else if (message.type === 'choices') {
		mark?.(message.choices);
	}
});
