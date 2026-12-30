/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Every page's stylesheet draws from media/tokens.css: sizes, radii, shadows
// and durations come from the scale, never from a number of its own, so the
// pages read as one. The third-party sheets (KaTeX, codicons) are theirs.

import { readdirSync, readFileSync } from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

const media = path.join(__dirname, '..', '..', 'media');
const own = readdirSync(media).filter(file => file.endsWith('.css') && !/^(katex|codicon|tokens)/.test(file));
const webviewSrc = path.join(__dirname, '..', '..', 'webview-src');

/** Each rule in `css` as its selector on one line and its body, without comments. */
function rules(css: string): { selector: string; body: string }[] {
	return [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(match => ({ selector: match[1].trim().replace(/\s+/g, ' '), body: match[2] }));
}

/** Each declaration in `css` with the property named, without comments. */
function declarations(css: string, property: string): string[] {
	const pattern = new RegExp(`(?<![\\w-])${property}\\s*:\\s*([^;}]+)`, 'g');
	return [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(pattern)].map(match => match[1].trim());
}

describe('design tokens', () => {
	it('declares the scale once', () => {
		const tokens = readFileSync(path.join(media, 'tokens.css'), 'utf8');
		for (const token of ['--gc-text-md', '--gc-space-4', '--gc-radius-md', '--gc-radius-pill', '--gc-control', '--gc-menu-row', '--gc-focus-ring', '--gc-shadow', '--gc-motion', '--gc-motion-slow', '--gc-spin', '--gc-loop', '--gc-icon', '--gc-icon-sm']) {
			expect(tokens, token).toContain(`${token}:`);
		}
	});

	it('loads tokens.css on every page whose own HTML loads panels.css', () => {
		// Without it every size in panels.css is unset and the page falls back to the browser's 16px (the Changes panel did).
		const host = path.join(__dirname, '..', '..', 'src', 'host');
		const pages = readdirSync(host, { recursive: true, encoding: 'utf8' }).filter(file => file.endsWith('.ts'));
		const missing = pages.filter(file => {
			const source = readFileSync(path.join(host, file), 'utf8');
			return source.includes('\'panels.css\'') && !source.includes('\'tokens.css\'');
		});
		expect(missing).toEqual([]);
	});

	it.each(own)('%s uses a whole-value token as the whole value', file => {
		// --gc-hairline is a width, a style and a colour: with a second style or colour after it ("var(--gc-hairline) solid ...")
		// the declaration is invalid and the browser drops it, which left Debug mode with no borders at all.
		const css = readFileSync(path.join(media, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
		const offenders = [...css.matchAll(/(?<![\w-])(border(?:-(?:top|right|bottom|left|inline|block)(?:-(?:start|end))?)?|outline)\s*:\s*([^;}]*var\(--gc-hairline\)[^;}]*)/g)]
			.filter(match => match[2].trim() !== 'var(--gc-hairline)')
			.map(match => `${match[1]}: ${match[2].trim()}`);
		expect(offenders).toEqual([]);
	});

	it.each(own.filter(file => file !== 'glass.css'))('%s defines no control, radius alias or focus ring of its own', file => {
		// The pill, the button set, the switch and the tabs are tokens.css's, as is the focus ring; a page adds colour modifiers
		// (`.plan-pill.cm`, `.permission-actions button.reject`) and scoped sizes (`.dash-row > button.secondary`) only.
		// glass.css is the one sheet that restyles them, for every page at once.
		const css = readFileSync(path.join(media, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
		const shared = /^(button)?\.(pill|dash-pill|state-pill|plan-pill|permission-pill|primary|secondary|quiet|link-button|link|icon-button|small|switch|menu-switch|tabs|tab|page-tab|composer-tab)(:hover(:not\(:disabled\))?|:disabled|::(before|after)|\.(ok|warn|error|info|muted|active|on)|\[aria-selected="true"\])?$/;
		const selectors = [...css.matchAll(/([^{}]+)\{[^{}]*\}/g)].flatMap(match => match[1].split(',').map(selector => selector.trim().replace(/\s+/g, ' ')));
		const offenders = [
			...selectors.filter(selector => shared.test(selector)).map(selector => `control: ${selector}`),
			...selectors.filter(selector => /:focus(-visible)?$/.test(selector) && new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^{]*\\{[^}]*outline:\\s*(?!\\s*none)`).test(css)).map(selector => `focus ring: ${selector}`),
			...declarations(css, '--gemini-radius(-small|-large)?').map(value => `radius alias: ${value}`),
		];
		expect(offenders).toEqual([]);
	});

	it.each(own)('%s writes no size, radius, shadow or duration of its own', file => {
		const css = readFileSync(path.join(media, file), 'utf8');
		// Absolute sizes come from the scale. A size relative to its text (em, %) is for text inside running text only: rendered
		// Markdown, a key cap, a superscript. Anywhere else it multiplies with its parent's and lands between the scale's steps
		// (the chat had 43 such sizes, three greys of 12.75, 13.5 and 13.8px side by side).
		const literal = (value: string) => /^-?\d/.test(value) && !/(em|%)$/.test(value) && !/^0(px)?$/.test(value);
		const inText = /\.markdown|\.composer-preview|\.plan-content|\.review-content|\.adf-|(^|[\s,>])kbd\b/;
		const relative = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
			.filter(match => /(?<![\w-])font-size\s*:\s*[\d.]+(em|%)/.test(match[2]) && !/font-size\s*:\s*1em/.test(match[2]) && !inText.test(match[1]))
			.map(match => `relative font-size: ${match[1].trim().replace(/\s+/g, ' ')}`);
		// Spacing is written as the scale's tokens (4, 8, 12, 16, 24 and 32), with 1 to 3px left for optical nudges and a
		// step of the scale pulled back as a negative margin. A page's gutter (40, 48, 56) has no token; the two other
		// values are the ones the chat had before the scale. A raw 8px or a new in-between value fails here.
		const offScale = ['gap', 'row-gap', 'column-gap', 'padding(?:-[a-z-]+)?', 'margin(?:-[a-z-]+)?']
			.flatMap(property => declarations(css, property))
			.filter(value => (value.match(/(?<![\w.(-])-?\d+(\.\d+)?px(?![\w.])/g) ?? []).some(length => !/^(-?[0-3]|-(4|8|12|16|24|32)|18|20|40|48|56)px$/.test(length)))
			.map(value => `spacing: ${value}`);
		// One duration for what moves once, one for what pops, one turn and one cycle for what keeps moving.
		const animations = declarations(css, 'animation').filter(value => /(?<![\w-])[\d.]+m?s\b/.test(value)).map(value => `animation: ${value}`);
		// An icon is 16px in a row and 12px beside a pill's or a button's small text; the chat's empty view draws its mark large.
		const icons = rules(css)
			.filter(rule => /(codicon[\w-]*|-icon)$/.test(rule.selector) && !rule.selector.endsWith('.empty-icon'))
			.flatMap(rule => declarations(rule.body, 'font-size').filter(value => !/^var\(--gc-icon(-sm)?\)( !important)?$/.test(value)).map(value => `icon size: ${rule.selector} ${value}`));
		// The faintest colour is for what is not read: an icon, a separator, a control that is off. Text takes the muted one.
		const faint = rules(css)
			.filter(rule => /(?<![\w-])color\s*:\s*var\(--gemini-faint\)/.test(rule.body) && !/(\.codicon|-icon\.\w+|-sep|-reset|\.sign|::before|:disabled)$/.test(rule.selector))
			.map(rule => `faint text: ${rule.selector}`);
		// One opacity for a control that is off.
		const disabled = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
			.filter(match => /:disabled/.test(match[1]) && /opacity\s*:\s*(?!0?\.5\b|1\b)[\d.]+/.test(match[2]))
			.map(match => `disabled opacity: ${match[1].trim().replace(/\s+/g, ' ')}`);
		const offenders = [
			...relative,
			...offScale,
			...animations,
			...icons,
			...faint,
			...disabled,
			...declarations(css, 'font-size').filter(literal).map(value => `font-size: ${value}`),
			...declarations(css, 'border-radius').filter(value => /\d/.test(value) && !value.includes('var(') && !/^(0|50%)$/.test(value)).map(value => `border-radius: ${value}`),
			...declarations(css, 'box-shadow').filter(value => !value.includes('var(--gc-') && value !== 'none').map(value => `box-shadow: ${value}`),
			...declarations(css, 'transition').filter(value => /\d+m?s/.test(value)).map(value => `transition: ${value}`),
			...declarations(css, 'transition-duration').filter(value => /\d/.test(value)).map(value => `transition-duration: ${value}`),
		];
		expect(offenders).toEqual([]);
	});

	it('scrolls smoothly from script only for people who have not asked for less motion', () => {
		// A scripted smooth scroll ignores the Reduce Motion setting unless the script reads it.
		const offenders = readdirSync(webviewSrc).filter(file => file.endsWith('.ts')).flatMap(file => readFileSync(path.join(webviewSrc, file), 'utf8').split('\n')
			.filter(line => /behavior:\s*'smooth'/.test(line))
			.map(line => `${file}: ${line.trim()}`));
		expect(offenders).toEqual([]);
	});
});
