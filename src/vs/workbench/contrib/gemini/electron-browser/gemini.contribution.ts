/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// GEMINI-FORK: what the Gemini extension needs from the workbench that the
// extension API does not offer: OS notifications, the Dock badge, agent tab
// descriptions and the code fonts that ship with GeminiCode. The window modes
// are in geminiModes.ts, and the themed menus in geminiContextMenu.ts.

import './geminiFonts.css';
import './geminiSoft.css';
import './geminiModes.js';
import './geminiBrowser.js';
import './geminiNewAgentDialog.js';
import './geminiSearch.js';
import './geminiAgentGroups.js';
import './geminiMarkdownComments.js';
import './geminiContextMenu.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { FontMeasurements } from '../../../../editor/browser/config/fontMeasurements.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { FocusMode, INativeHostService } from '../../../../platform/native/common/native.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IHostService } from '../../../services/host/browser/host.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { IWorkbenchColorTheme, IWorkbenchThemeService } from '../../../services/themes/common/workbenchThemeService.js';
import { WebviewInput } from '../../webviewPanel/browser/webviewEditorInput.js';
import { walkthroughs } from '../../welcomeGettingStarted/common/gettingStartedContent.js';
import { localize } from '../../../../nls.js';

/**
 * GeminiCode's window defaults, which must hold from the first frame: an
 * extension's defaults arrive only once its host has started, after the layout
 * is drawn and the startup page has decided what to open. Without these a
 * first launch would show upstream's onboarding (which names VS Code and offers
 * a GitHub Copilot sign-in) and its Setup walkthrough, then move the activity
 * bar. The editor's defaults stay in the Gemini extension's package.json.
 */
Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerDefaultConfigurations([{
	overrides: {
		'chat.disableAIFeatures': true,
		'workbench.welcomePage.experimentalOnboarding': false,
		'workbench.startupEditor': 'none',
		'workbench.editor.empty.hint': 'hidden',
		'workbench.activityBar.location': 'top',
		'workbench.secondarySideBar.defaultVisibility': 'hidden',
		'workbench.experimental.modernUIEditorTabStyle': 'pill',
		'workbench.browser.showInTitleBar': true,
	},
}]);

/**
 * Upstream's Setup walkthrough under GeminiCode's name. The text is set here,
 * under the fork's own keys, so upstream's file and the translations of its
 * strings stay as they are; the walkthroughs are read when the first window
 * service asks for them, after this module has loaded.
 */
const setupWalkthrough = walkthroughs.find(walkthrough => walkthrough.id === 'Setup');
if (setupWalkthrough) {
	setupWalkthrough.title = localize('gemini.walkthrough.setup.title', "Get started with GeminiCode");
	setupWalkthrough.walkthroughPageTitle = localize('gemini.walkthrough.setup.pageTitle', "Set up GeminiCode");
}

/** The code fonts in geminiFonts.css. */
const bundledFonts = ['JetBrains Mono', 'Geist Mono'];

/**
 * Loads a bundled code font as soon as the editor font names it. Editors
 * measure their font when they open; a font still loading would be measured
 * as its fallback, so the measurements are taken again once it has loaded.
 */
class GeminiCodeFonts extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.geminiCodeFonts';

	constructor(@IConfigurationService private readonly configurationService: IConfigurationService) {
		super();
		this.load();
		this._register(configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration('editor.fontFamily') || e.affectsConfiguration('terminal.integrated.fontFamily')) {
				this.load();
			}
		}));
	}

	private load(): void {
		const families = `${this.configurationService.getValue('editor.fontFamily')} ${this.configurationService.getValue('terminal.integrated.fontFamily')}`;
		const fonts = bundledFonts.filter(name => families.includes(name)).flatMap(name => [`400 13px '${name}'`, `700 13px '${name}'`]);
		if (!fonts.length) {
			return;
		}
		// `document.fonts.check` answers true for faces that have not loaded, so compare statuses instead.
		const loaded = new Set([...mainWindow.document.fonts].filter(face => face.status === 'loaded'));
		Promise.all(fonts.map(font => mainWindow.document.fonts.load(font))).then(faces => {
			if (faces.flat().some(face => !loaded.has(face))) {
				FontMeasurements.clearAllFontInfos();
			}
		}, () => undefined);
	}
}

registerWorkbenchContribution2(GeminiCodeFonts.ID, GeminiCodeFonts, WorkbenchPhase.BlockStartup);

/**
 * Marks every workbench window with `gemini-soft` while GeminiCode Dark or
 * Light is on, for geminiSoft.css: a stable class rather than a match on the
 * theme's class name, which would restyle on every class change.
 */
class GeminiSoftMarker extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.geminiSoftMarker';

	constructor(
		@IWorkbenchThemeService themeService: IWorkbenchThemeService,
		@ILayoutService private readonly layoutService: ILayoutService,
	) {
		super();
		let theme = themeService.getColorTheme();
		this.mark(theme, [...layoutService.containers]);
		this._register(themeService.onDidColorThemeChange(next => {
			theme = next;
			this.mark(theme, [...this.layoutService.containers]);
		}));
		this._register(layoutService.onDidAddContainer(({ container }) => this.mark(theme, [container])));
	}

	private mark(theme: IWorkbenchColorTheme, containers: readonly HTMLElement[]): void {
		// The theme's id ends with its file's path, as in `themes-geminicode-dark-json`.
		const soft = /themes-geminicode-(dark|light)-json/.test(theme.id);
		for (const container of containers) {
			container.classList.toggle('gemini-soft', soft);
		}
	}
}

registerWorkbenchContribution2(GeminiSoftMarker.ID, GeminiSoftMarker, WorkbenchPhase.BlockStartup);

interface GeminiToast {
	readonly title: string;
	readonly body?: string;
	readonly actions?: readonly string[];
	/** A newer toast with the same key replaces the older one. */
	readonly key?: string;
}

const liveToasts = new Map<string, CancellationTokenSource>();

/**
 * Shows an OS notification and bounces the Dock icon. Resolves when the user
 * clicks it (the window comes to the front) or it goes away, with what they
 * clicked: `{ clicked, actionIndex }`, or `{ supported: false }`.
 */
CommandsRegistry.registerCommand('_gemini.showToast', async (accessor, toast: GeminiToast) => {
	const hostService = accessor.get(IHostService);
	if (typeof toast?.title !== 'string') {
		return { supported: false, clicked: false };
	}
	const key = toast.key ?? toast.title;
	liveToasts.get(key)?.dispose(true);
	const cts = new CancellationTokenSource();
	liveToasts.set(key, cts);
	try {
		await hostService.focus(mainWindow, { mode: FocusMode.Notify });
		const result = await hostService.showToast({ title: toast.title, body: toast.body, actions: toast.actions, dedupeKey: `gemini:${key}` }, cts.token);
		if (result.clicked || typeof result.actionIndex === 'number') {
			await hostService.focus(mainWindow, { mode: FocusMode.Force });
		}
		return { supported: result.supported, clicked: result.clicked, actionIndex: result.actionIndex };
	} finally {
		if (liveToasts.get(key) === cts) {
			liveToasts.delete(key);
		}
		cts.dispose();
	}
});

/** Withdraws the toast with `key`, such as once the agent no longer waits. */
CommandsRegistry.registerCommand('_gemini.hideToast', (_accessor, key: string) => {
	liveToasts.get(key)?.dispose(true);
	liveToasts.delete(key);
});

/** Shows `count` on the Dock icon; 0 clears it. The badge goes with the window. */
CommandsRegistry.registerCommand('_gemini.setApplicationBadge', (accessor, count: number, description: string) => {
	const n = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
	return accessor.get(INativeHostService).setApplicationBadge(n ? { count: n, description: String(description ?? '') } : undefined);
});

interface AgentTab {
	/** The agent's id, also in its tab icon's fragment, as `gemini-agent=<id>`. */
	readonly id?: string;
	readonly title: string;
	/** Shown after the title, such as the agent's line counts; empty for none. */
	readonly description: string;
}

/** The webview type of the Gemini extension's agent tabs, as the workbench names it. */
const agentTabViewType = 'mainThreadWebview-gemini.agent';

/**
 * Sets the description of each agent tab, matched by title. The extension
 * API can set a webview tab's title and icon but not a description.
 */
CommandsRegistry.registerCommand('_gemini.setAgentTabs', (accessor, tabs: readonly AgentTab[]) => {
	const list = Array.isArray(tabs) ? tabs : [];
	const byId = new Map(list.map(tab => [String(tab.id), String(tab.description ?? '')]));
	// Titles can repeat ("New agent"); the id in the icon's fragment can't. The title is only a fallback.
	const byTitle = new Map(list.map(tab => [String(tab.title), String(tab.description ?? '')]));
	for (const editor of accessor.get(IEditorService).editors) {
		if (editor instanceof WebviewInput && editor.viewType === agentTabViewType) {
			const icon = editor.iconPath;
			const fragment = icon && !ThemeIcon.isThemeIcon(icon) ? icon.light.fragment : '';
			const id = fragment.startsWith('gemini-agent=') ? fragment.slice('gemini-agent='.length) : undefined;
			editor.setGeminiDescription((id !== undefined ? byId.get(id) : byTitle.get(editor.getName())) || undefined);
		}
	}
});
