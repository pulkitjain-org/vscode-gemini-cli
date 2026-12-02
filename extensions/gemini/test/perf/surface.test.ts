/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Surface budgets: how much of GeminiCode a user can see at once. Each count
// comes from package.json or Home's markup, and a change that adds a command
// to the palette, a setting, a row to a right-click menu or a control to
// Home fails here, as a bundle growing by a library fails the size budgets.
// Raise a budget on purpose, with the reason in its comment; the aim is for
// them to fall (ARCHITECTURE.md, design rules: one place per job).

import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.join(__dirname, '..', '..');

interface Contributions {
	readonly commands: readonly { readonly command: string }[];
	readonly menus: Record<string, readonly { readonly command: string; readonly when?: string; readonly group?: string }[]>;
	readonly configuration: readonly { readonly properties: Record<string, { readonly deprecationMessage?: string }> }[];
}

const contributes = (JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as { contributes: Contributions }).contributes;

/** The budgets, with the count as of the latest change to each. */
export const surfaceBudgets = {
	// Commands in the palette with developer tools off: 49 as of 1.7; 46 in 1.8, when Troubleshoot took in sign-in, setup, the
	// project id, the log and the restart, and Report a Problem came in.
	paletteCommands: 46,
	// Commands the palette adds with gemini.developer.showTools on: 8.
	developerCommands: 8,
	// Settings that are not deprecated: 47 as of 1.7; 48 with gemini.debugMode.enabled, which turns Debug mode on;
	// 49 in 1.9 with gemini.verify.maxRounds, the bound on what "Keep going until checks pass" may spend by itself.
	// 50 with gemini.agents.idleCopyDays in 2.0: how long an agent's copy with untaken work sits before Home lists it.
	settings: 50,
	// Right-click entries an agent row shows at the top level: 12 as of 1.7; 6 in 1.8, the rest under More.
	agentRowMenu: 6,
	// Right-click entries on a workspace row: 7 as of 1.7; 5 in 1.8, the index's under Index.
	workspaceRowMenu: 5,
	// Buttons in Home's own markup, its cards' and menus' aside: 13 as of 1.7; 10 in 1.8, when the tool logos, refresh, the index icon and the button row went; 11 when Refresh came back beside the gear, out of its menu.
	homeControls: 11,
} as const;

function paletteWhen(command: string): string | undefined {
	return contributes.menus.commandPalette.find(entry => entry.command === command)?.when;
}

describe('surface budgets', () => {
	const visible = contributes.commands.filter(({ command }) => paletteWhen(command) !== 'false');
	const developer = visible.filter(({ command }) => paletteWhen(command)?.includes('config.gemini.developer.showTools'));

	it('keeps the command palette within budget', () => {
		expect(visible.length - developer.length).toBeLessThanOrEqual(surfaceBudgets.paletteCommands);
		expect(developer.length).toBeLessThanOrEqual(surfaceBudgets.developerCommands);
	});

	it('keeps the settings within budget', () => {
		const settings = contributes.configuration.flatMap(section => Object.values(section.properties)).filter(setting => !setting.deprecationMessage);
		expect(settings.length).toBeLessThanOrEqual(surfaceBudgets.settings);
	});

	it('keeps the Agents list\'s right-click menus within budget', () => {
		const entries = contributes.menus['view/item/context'].filter(entry => !entry.group?.startsWith('inline'));
		// Entries in the same slot are alternatives a row shows one of (Remove Agent, or Remove Project on a project's row).
		const on = (row: RegExp) => new Set(entries.filter(entry => row.test(entry.when ?? '')).map(entry => entry.group)).size;
		expect(on(/viewItem =~ \/\^agent|viewItem =~ \/\\\.(project|changes|forkable|worktree|trying)/)).toBeLessThanOrEqual(surfaceBudgets.agentRowMenu);
		expect(on(/viewItem =~ \/\^workspace/)).toBeLessThanOrEqual(surfaceBudgets.workspaceRowMenu);
	});

	it('keeps Home\'s own controls within budget', () => {
		const markup = readFileSync(path.join(root, 'src', 'host', 'agentHome.ts'), 'utf8');
		expect((markup.match(/<button\b/g) ?? []).length).toBeLessThanOrEqual(surfaceBudgets.homeControls);
	});
});
