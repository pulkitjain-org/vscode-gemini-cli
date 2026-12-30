/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Appearance: one page to pick the colour theme, the code font and the file
// icons. Every pick applies at once. Loaded the first time the page opens
// (src/pages.ts); the page itself is webview-src/appearance.ts.

import { existsSync, promises as fs } from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { availableCodeFonts, codeFontOf, codeFonts, themeIds } from '../acp/appearance';
import { errorMessage } from '../acp/errors';
import type { AppearanceChoices, AppearanceStrings, AppearanceView, FromAppearance, ToAppearance } from './appearanceProtocol';
import { PagePanel, SinglePage } from './pagePanel';

const iconThemes = [
	{ id: 'geminicode-icons', label: () => vscode.l10n.t("GeminiCode") },
	{ id: 'vs-seti', label: () => vscode.l10n.t("Seti") },
	{ id: null, label: () => vscode.l10n.t("None") },
] as const;

/** The files the page shows GeminiCode's icons on: the icon's name in `icons/`, and the file's. */
const sampleFiles = [['folder-src', 'src'], ['typescript', 'checkout.ts'], ['json', 'package.json'], ['gemini', 'GEMINI.md']] as const;

export class Appearance implements vscode.Disposable {

	private readonly page = new SinglePage<ToAppearance, FromAppearance>(() => this.create());
	private files: Promise<AppearanceView['files']> | undefined;
	private readonly disposables: vscode.Disposable[] = [];

	constructor(private readonly extensionUri: vscode.Uri) {
		this.disposables.push(
			vscode.commands.registerCommand('gemini.appearance', () => this.show()),
			vscode.workspace.onDidChangeConfiguration(e => {
				if (this.page.page && ['workbench.colorTheme', 'workbench.iconTheme', 'editor.fontFamily', 'window.autoDetectColorScheme', 'workbench.preferredDarkColorTheme', 'workbench.preferredLightColorTheme'].some(key => e.affectsConfiguration(key))) {
					this.postChoices();
				}
			}),
			// The OS switching light and dark changes the theme shown while the settings stay put.
			vscode.window.onDidChangeActiveColorTheme(() => this.postChoices()),
		);
	}

	dispose(): void {
		this.page.dispose();
		vscode.Disposable.from(...this.disposables).dispose();
	}

	/** Opens the page, or brings it to the front. */
	show(): void {
		this.page.show();
	}

	private create(): PagePanel<ToAppearance, FromAppearance> {
		const title = vscode.l10n.t("Appearance");
		const strings: AppearanceStrings = {
			title,
			subtitle: vscode.l10n.t("Each choice applies at once."),
			theme: vscode.l10n.t("Theme"),
			followsSystem: vscode.l10n.t("Follows the system when your Mac switches between light and dark."),
			moreThemes: vscode.l10n.t("More Themes..."),
			font: vscode.l10n.t("Code font"),
			icons: vscode.l10n.t("File icons"),
		};
		return new PagePanel<ToAppearance, FromAppearance>(this.extensionUri, {
			viewType: 'gemini.appearance', title, icon: vscode.Uri.joinPath(this.extensionUri, 'media', 'gemini.svg'),
		}, {
			script: 'appearance.js', styles: ['appearance.css'], title, bodyClass: 'settings-page appearance-page', mainClass: 'settings', strings,
		}, message => this.onMessage(message), err => void vscode.window.showErrorMessage(errorMessage(err)));
	}

	private postChoices(): void {
		this.page.post({ type: 'choices', choices: this.choices() });
	}

	private choices(): AppearanceChoices {
		const workbench = vscode.workspace.getConfiguration('workbench');
		return {
			theme: shownTheme(),
			font: codeFontOf(vscode.workspace.getConfiguration('editor').get<string>('fontFamily'))?.id,
			icons: workbench.get<string | null>('iconTheme', null),
			followsSystem: !!vscode.workspace.getConfiguration('window').get<boolean>('autoDetectColorScheme'),
		};
	}

	/** GeminiCode's icons for the sample files, read once: the page's policy loads images as data: only. */
	private sampleIcons(): Promise<AppearanceView['files']> {
		const icon = (kind: string, name: string) => fs.readFile(path.join(this.extensionUri.fsPath, 'icons', kind, `${name}.svg`))
			.then(svg => `data:image/svg+xml;base64,${svg.toString('base64')}`, () => '');
		return this.files ??= Promise.all(sampleFiles.map(async ([name, file]) => ({ name: file, dark: await icon('dark', name), light: await icon('light', name) })));
	}

	private async postView(): Promise<void> {
		const files = await this.sampleIcons();
		this.page.post({
			type: 'view',
			view: {
				themes: [
					{ id: 'GeminiCode Dark', label: vscode.l10n.t("Dark"), kind: 'dark' },
					{ id: 'GeminiCode Light', label: vscode.l10n.t("Light"), kind: 'light' },
				],
				fonts: availableCodeFonts(existsSync).map(({ id, label, family }) => ({ id, label, family })),
				icons: iconThemes.map(theme => ({ id: theme.id, label: theme.label() })),
				files,
				choices: this.choices(),
			},
		});
	}

	private async onMessage(message: FromAppearance): Promise<void> {
		switch (message.type) {
			case 'theme':
				if ((themeIds as readonly string[]).includes(message.id)) {
					// A pick here is the theme to show: following the OS would undo it.
					if (vscode.workspace.getConfiguration('window').get<boolean>('autoDetectColorScheme')) {
						await vscode.workspace.getConfiguration('window').update('autoDetectColorScheme', false, vscode.ConfigurationTarget.Global);
					}
					await setOrReset('workbench', 'colorTheme', message.id);
				}
				break;
			case 'font': {
				const font = codeFonts.find(f => f.id === message.id);
				if (font) {
					await setOrReset('editor', 'fontFamily', font.family);
				}
				break;
			}
			case 'icons':
				if (iconThemes.some(theme => theme.id === message.id)) {
					await setOrReset('workbench', 'iconTheme', message.id);
				}
				break;
			case 'moreThemes':
				await vscode.commands.executeCommand('workbench.action.selectTheme');
				break;
			case 'ready':
				// A hidden page is reloaded from its first HTML when shown again, and misses the changes made meanwhile.
				await this.postView();
				break;
		}
	}
}

/**
 * The colour theme on screen: `workbench.colorTheme`, unless the window
 * follows the OS, when it is the preferred theme for the light or dark the
 * window shows. Between GeminiCode's own two, the one the window shows wins.
 */
function shownTheme(): string {
	const workbench = vscode.workspace.getConfiguration('workbench');
	const kind = vscode.window.activeColorTheme.kind;
	const light = kind === vscode.ColorThemeKind.Light || kind === vscode.ColorThemeKind.HighContrastLight;
	const setting = vscode.workspace.getConfiguration('window').get<boolean>('autoDetectColorScheme')
		? workbench.get<string>(light ? 'preferredLightColorTheme' : 'preferredDarkColorTheme')
		: workbench.get<string>('colorTheme');
	// Ours by name but not what the window shows (the setting yet to apply, say): the window is right.
	if (setting === 'GeminiCode Dark' || setting === 'GeminiCode Light') {
		return light ? 'GeminiCode Light' : 'GeminiCode Dark';
	}
	return setting ?? '';
}

/** Sets a setting for the user, or removes their value when `value` is the default. */
async function setOrReset(section: string, key: string, value: string | null): Promise<void> {
	const config = vscode.workspace.getConfiguration(section);
	const isDefault = config.inspect(key)?.defaultValue === value;
	await config.update(key, isDefault ? undefined : value, vscode.ConfigurationTarget.Global);
}
