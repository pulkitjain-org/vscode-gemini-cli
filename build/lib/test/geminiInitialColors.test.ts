/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const root = path.join(import.meta.dirname, '..', '..', '..');

/** The entries of the map exported as `name` in `source`. */
function mapOf(source: string, name: string): Record<string, string> {
	const body = new RegExp(`export const ${name} = \\{([\\s\\S]*?)\\n\\};`).exec(source)![1];
	return Object.fromEntries([...body.matchAll(/'([^']+)': '([^']+)'/g)].map(match => [match[1], match[2]]));
}

test('the first-paint colours are the GeminiCode themes\' own, for every key upstream paints first', () => {
	const themes = path.join(root, 'src', 'vs', 'workbench', 'services', 'themes', 'common');
	const fork = fs.readFileSync(path.join(themes, 'geminiInitialColors.ts'), 'utf8');
	const upstream = fs.readFileSync(path.join(themes, 'workbenchThemeService.ts'), 'utf8');
	for (const [kind, file] of [['DARK', 'geminicode-dark.json'], ['LIGHT', 'geminicode-light.json']]) {
		const theme = JSON.parse(fs.readFileSync(path.join(root, 'extensions', 'gemini', 'themes', file), 'utf8').replace(/^\s*\/\/.*$/gm, '')).colors as Record<string, string>;
		const keys = Object.keys(mapOf(upstream, `COLOR_THEME_${kind}_INITIAL_COLORS`));
		assert.deepStrictEqual(mapOf(fork, `GEMINI_${kind}_INITIAL_COLORS`), Object.fromEntries(keys.map(key => [key, theme[key]])));
	}
});
