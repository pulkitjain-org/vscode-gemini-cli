/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// GEMINI-FORK: the two window modes. Agents mode is the agent list on the
// left, the agent's chat in the middle and its Changes on the right, with no
// activity bar; Editor mode is the classic layout. Each mode remembers which
// parts were open, and switching only shows and hides parts, so it is instant.
// Agents mode always shows the Gemini view, and Changes on the right unless the
// user put another view there; when the user opens any other view in the side
// bar the window switches to Editor mode with that view open, while a view that
// opens by itself (Run and Debug on a breakpoint) gives the side bar back to
// Gemini. A folder opened for the first time takes the layout the user last
// chose. Switches run one after another, so each saves a layout that is whole.
// The title bar carries the switch right after the window controls. In Agents
// mode the agents' tabs move into the title bar as one capsule (geminiTitleTabs.ts)
// and show each agent's state; in Editor mode the editors keep their own tab row
// and the title bar shows a pill for each agent that is working or waiting.
// Agent states come from the Gemini extension through `_gemini.setAgentStatus`.
// GEMINI-FORK: what the user reads calls the modes layouts ("Agents layout",
// "Editor layout"), as "mode" also names the approval modes; the command ids,
// the context key and the code keep "mode".

import './geminiModes.css';
import { $, addDisposableListener, append, clearNode, EventType } from '../../../../base/browser/dom.js';
import { BaseActionViewItem, IBaseActionViewItemOptions } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { getDefaultHoverDelegate } from '../../../../base/browser/ui/hover/hoverDelegateFactory.js';
import { IAction } from '../../../../base/common/actions.js';
import { Sequencer } from '../../../../base/common/async.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { KeyCode, KeyMod } from '../../../../base/common/keyCodes.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../nls.js';
import { IActionViewItemService } from '../../../../platform/actions/browser/actionViewItemService.js';
import { Action2, MenuId, MenuRegistry, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpr, IContextKey, IContextKeyService, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { KeybindingWeight } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IViewDescriptorService, ViewContainerLocation } from '../../../common/views.js';
import { IWorkbenchLayoutService, Parts } from '../../../services/layout/browser/layoutService.js';
import { ILifecycleService, LifecyclePhase } from '../../../services/lifecycle/common/lifecycle.js';
import { IPaneCompositePartService } from '../../../services/panecomposite/browser/panecomposite.js';
import { TitleBarLeadingActionsGroup } from '../../../browser/parts/titlebar/titlebarActions.js';
import { GeminiTitleTabs } from './geminiTitleTabs.js';
import { geminiSearchCommandId } from './geminiSearch.js';
import { holdsAgents } from './geminiAgentGroups.js';
import { setGeminiTabRowPolicy } from '../../../browser/parts/editor/geminiTabRows.js';
import { GeminiMode as Mode, initialGeminiMode, isUsersViewOpen } from '../common/geminiModeState.js';

/** Which parts a mode shows. */
interface ModeLayout {
	readonly sideBar: boolean;
	readonly sideBarContainer?: string;
	readonly auxiliaryBar: boolean;
	readonly auxiliaryBarContainer?: string;
	readonly panel: boolean;
}

export interface AgentStatus {
	readonly id: string;
	readonly title: string;
	readonly state: 'working' | 'waiting' | 'done' | 'error';
	/** What it does or wants, such as "Wants to run npm test". */
	readonly detail?: string;
}

const geminiContainer = 'workbench.view.extension.gemini';
/** The Changes panel on the right, contributed by the Gemini extension. */
const changesContainer = 'workbench.view.extension.geminiChanges';
const explorerContainer = 'workbench.view.explorer';
const activityBarLocation = 'workbench.activityBar.location';
/** Agents mode draws the editor tabs in the title bar; see {@link GeminiModes.setMode}. */
const editorShowTabs = 'workbench.editor.showTabs';
/** The settings Agents mode sets in memory, in {@link GeminiModes.setMode}. */
const agentsModeSettings = [activityBarLocation, editorShowTabs];
/** On the workbench's windows while in Agents mode, for geminiModes.css and geminiGlass.css. */
const agentsModeClass = 'gemini-agents-mode';

const modeKey = 'gemini.mode';
/** The layout the user last switched to, in any window of the profile: what a folder opened for the first time gets. */
const lastModeKey = 'gemini.mode.last';
/** Set once the "Switched to Editor mode" hint has been shown. */
const switchHintKey = 'gemini.mode.switchHintShown';
const layoutKey = (mode: Mode) => `gemini.mode.layout.${mode}`;
const defaults: Record<Mode, ModeLayout> = {
	// Changes stays closed until the agent in front changes something (`_gemini.showChanges`).
	agents: { sideBar: true, sideBarContainer: geminiContainer, auxiliaryBar: false, auxiliaryBarContainer: changesContainer, panel: false },
	editor: { sideBar: true, sideBarContainer: explorerContainer, auxiliaryBar: false, panel: false },
};

export const GeminiModeContext = new RawContextKey<Mode>('gemini.mode', 'editor', localize('geminiMode', "Whether GeminiCode is in the Agents or Editor layout"));

/** The window's contribution, for the commands and actions below; gone with it. */
let modes: GeminiModes | undefined;

class GeminiModes extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.geminiModes';

	private readonly context: IContextKey<Mode>;
	private _mode: Mode = 'editor';
	private _agents: readonly AgentStatus[] = [];
	/** Fires when the mode or the agents worth a pill change, for the title bar. */
	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;
	/** Above zero while this class opens views itself, so those opens are not taken as the user's. */
	private applying = 0;
	/** When the user last pressed a key or clicked in one of the workbench's windows. */
	private lastInput = Number.NEGATIVE_INFINITY;
	/** Switches run one at a time: a second one would save the layout the first is still applying. */
	private readonly switches = new Sequencer();

	constructor(
		@IStorageService private readonly storageService: IStorageService,
		@IWorkbenchLayoutService private readonly layoutService: IWorkbenchLayoutService,
		@IPaneCompositePartService private readonly paneCompositeService: IPaneCompositePartService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@ICommandService private readonly commandService: ICommandService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IActionViewItemService actionViewItemService: IActionViewItemService,
		@IInstantiationService instantiationService: IInstantiationService,
		@ILifecycleService lifecycleService: ILifecycleService,
		@IViewDescriptorService private readonly viewDescriptorService: IViewDescriptorService,
		@INotificationService private readonly notificationService: INotificationService,
		@IKeybindingService private readonly keybindingService: IKeybindingService,
		@IWorkspaceContextService workspaceContextService: IWorkspaceContextService,
	) {
		super();
		modes = this;
		this._register(toDisposable(() => {
			if (modes === this) {
				modes = undefined;
			}
		}));
		this.context = GeminiModeContext.bindTo(contextKeyService);
		this._register(actionViewItemService.register(MenuId.TitleBarAdjacentCenter, ModeSwitcherAction.ID, (action, options) =>
			instantiationService.createInstance(ModeSwitcher, this, action, options)));
		this._register(actionViewItemService.register(MenuId.TitleBarAdjacentCenter, TitleTabsAction.ID, (action, options) =>
			instantiationService.createInstance(GeminiTitleTabs, action, options)));
		this._register(Event.runAndSubscribe(layoutService.onDidAddContainer, ({ container, disposables }) => {
			container.classList.toggle(agentsModeClass, this._mode === 'agents');
			// Keys a webview hands on are replayed here as untrusted events: typing in a chat is not input to the workbench.
			const onInput = (e: UIEvent) => {
				if (e.isTrusted) {
					this.lastInput = Date.now();
				}
			};
			disposables.add(addDisposableListener(container, EventType.KEY_DOWN, onInput, true));
			disposables.add(addDisposableListener(container, EventType.MOUSE_DOWN, onInput, true));
		}, { container: layoutService.mainContainer, disposables: this._store }));
		// Adding a folder to a one-folder window turns it into a workspace without a reload: the in-memory
		// settings that hide the activity bar and the tab row are dropped, and storage moves to the new workspace.
		this._register(configurationService.onDidChangeConfiguration(e => {
			if (this._mode === 'agents' && agentsModeSettings.some(key => e.affectsConfiguration(key) && configurationService.inspect(key).memoryValue === undefined)) {
				this.setMode('agents', false);
			}
		}));
		this._register(workspaceContextService.onDidChangeWorkbenchState(() => {
			this.storageService.store(modeKey, this._mode, StorageScope.WORKSPACE, StorageTarget.MACHINE);
			this.setMode(this._mode, false);
		}));
		const saved = this.storageService.get(modeKey, StorageScope.WORKSPACE);
		const mode = initialGeminiMode(saved, this.storageService.get(lastModeKey, StorageScope.PROFILE));
		// The workbench restores the parts as they were left, so only the activity bar needs setting,
		// except the first time, when the parts are still upstream's.
		this.setMode(mode, false);
		if (!saved) {
			this.storageService.store(modeKey, mode, StorageScope.WORKSPACE, StorageTarget.MACHINE);
			lifecycleService.when(LifecyclePhase.Restored).then(() => this.applyLayout(defaults[mode]));
		}
		lifecycleService.when(LifecyclePhase.Restored).then(() => {
			// A window left with another view in the side bar comes back showing Gemini.
			if (this._mode === 'agents' && this.layoutService.isVisible(Parts.SIDEBAR_PART) && this.sideBarContainer() !== geminiContainer) {
				void this.openFixed(geminiContainer, ViewContainerLocation.Sidebar);
			}
			this.closeChanges();
			// The Changes panel comes from the extension, which can register it after the layout is restored.
			this._register(this.viewDescriptorService.onDidChangeViewContainers(({ added }) => {
				if (added.some(({ container }) => container.id === changesContainer)) {
					this.closeChanges();
				}
			}));
			this._register(this.paneCompositeService.onDidPaneCompositeOpen(({ composite, viewContainerLocation }) => {
				if (this._mode === 'agents' && !this.applying && viewContainerLocation === ViewContainerLocation.Sidebar && composite.getId() !== geminiContainer) {
					void this.onOtherViewOpened(composite.getId());
				}
			}));
		});
	}

	get mode(): Mode {
		return this._mode;
	}

	/** The agents worth a pill in the title bar. */
	get agents(): readonly AgentStatus[] {
		return this._agents;
	}

	setAgents(agents: readonly AgentStatus[]): void {
		this._agents = agents;
		this._onDidChange.fire();
	}

	switchTo(mode: Mode): Promise<void> {
		return this.switches.queue(() => this.doSwitchTo(mode));
	}

	/** To the other mode than the one the window is in once the switches before this one are done. */
	toggle(): Promise<void> {
		return this.switches.queue(() => this.doSwitchTo(this._mode === 'agents' ? 'editor' : 'agents'));
	}

	private async doSwitchTo(mode: Mode): Promise<void> {
		// The user's choice, for the folders they open next, whether or not this window changes.
		this.storageService.store(lastModeKey, mode, StorageScope.PROFILE, StorageTarget.MACHINE);
		if (mode === this._mode) {
			return;
		}
		this.storageService.store(layoutKey(this._mode), JSON.stringify(this.currentLayout()), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		this.setMode(mode, true);
		this.storageService.store(modeKey, mode, StorageScope.WORKSPACE, StorageTarget.MACHINE);
		const layout = this.savedLayout(mode);
		// Agents mode remembers only which parts were open; its views are always Gemini and Changes, and
		// Changes opens when the agent in front changes something.
		await this.applyLayout(mode === 'agents'
			? { ...layout, sideBar: true, sideBarContainer: geminiContainer, auxiliaryBar: false, auxiliaryBarContainer: changesContainer }
			: layout);
	}

	/**
	 * Another view opened in the side bar in Agents mode. The user's own open
	 * carries on in Editor mode with it; a view that opened by itself gives the
	 * side bar back to Gemini, and the window stays as the user had it.
	 */
	private async onOtherViewOpened(container: string): Promise<void> {
		const msSinceInput = Date.now() - this.lastInput;
		// A view opened to be used takes the keyboard as it opens; a pane's first view may take it a moment later.
		await Promise.resolve();
		if (isUsersViewOpen(msSinceInput, this.layoutService.hasFocus(Parts.SIDEBAR_PART))) {
			return this.switches.queue(() => this.showInEditorMode(container));
		}
		if (this._mode === 'agents' && !this.applying && this.sideBarContainer() === container) {
			await this.openFixed(geminiContainer, ViewContainerLocation.Sidebar);
		}
	}

	/** The user opened another view in Agents mode: carry on in Editor mode with it open. */
	private async showInEditorMode(container: string): Promise<void> {
		if (this._mode !== 'agents') {
			return;
		}
		// Agents mode is saved as Gemini and Changes, not as the view that pushed Gemini aside.
		this.storageService.store(layoutKey('agents'), JSON.stringify({ ...this.currentLayout(), sideBar: true, sideBarContainer: geminiContainer }), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		this.setMode('editor', true);
		this.storageService.store(modeKey, 'editor', StorageScope.WORKSPACE, StorageTarget.MACHINE);
		const layout = this.savedLayout('editor');
		await this.applyLayout({ ...layout, sideBar: true, sideBarContainer: container });
		this.showSwitchHint(container);
	}

	private showSwitchHint(container: string): void {
		if (this.storageService.getBoolean(switchHintKey, StorageScope.APPLICATION, false)) {
			return;
		}
		this.storageService.store(switchHintKey, true, StorageScope.APPLICATION, StorageTarget.USER);
		const name = this.viewDescriptorService.getViewContainerById(container)?.title.value ?? container;
		const keys = this.keybindingService.lookupKeybinding('gemini.mode.toggle')?.getLabel();
		this.notificationService.prompt(Severity.Info,
			keys
				? localize('gemini.mode.switchedKeys', "Switched to the Editor layout to show {0}. The Agents layout always shows Gemini; press {1} to go back.", name, keys)
				: localize('gemini.mode.switched', "Switched to the Editor layout to show {0}. The Agents layout always shows Gemini.", name),
			[{ label: localize('gemini.mode.backToAgents', "Back to Agents"), run: () => this.switchTo('agents') }]);
	}

	private sideBarContainer(): string | undefined {
		return this.paneCompositeService.getActivePaneComposite(ViewContainerLocation.Sidebar)?.getId();
	}

	/**
	 * A window opens in Agents mode with Changes closed: the right side comes
	 * back closed when it shows Changes, or nothing yet. A view the user put
	 * there is left alone.
	 */
	private closeChanges(): void {
		if (this._mode !== 'agents' || !this.layoutService.isVisible(Parts.AUXILIARYBAR_PART)) {
			return;
		}
		const active = this.paneCompositeService.getActivePaneComposite(ViewContainerLocation.AuxiliaryBar)?.getId();
		if (!active || active === changesContainer) {
			this.layoutService.setPartHidden(true, Parts.AUXILIARYBAR_PART);
		}
	}

	/** Shows Changes on the right in Agents mode, without taking focus: the agent in front started changing files. */
	showChanges(): void {
		if (this._mode !== 'agents' || !this.viewDescriptorService.getViewContainerById(changesContainer)) {
			return;
		}
		this.layoutService.setPartHidden(false, Parts.AUXILIARYBAR_PART);
		void this.openFixed(changesContainer, ViewContainerLocation.AuxiliaryBar);
	}

	private async openFixed(container: string, location: ViewContainerLocation): Promise<void> {
		this.applying++;
		try {
			await this.paneCompositeService.openPaneComposite(container, location);
		} finally {
			this.applying--;
		}
	}

	private setMode(mode: Mode, changed: boolean): void {
		this._mode = mode;
		this.context.set(mode);
		// In memory only, so the user's own settings are untouched and come back in Editor mode.
		// Agents mode has no activity bar and draws the agents' tabs in the title bar; every other group
		// keeps a normal tab row, so a file an agent opens has its name and × (geminiTabRows.ts). Its Command Center is
		// hidden by geminiModes.css rather than by `window.commandCenter`, which the title bar cannot change
		// this early in startup; a search button on the right of the title bar opens the same Quick Open.
		const agents = mode === 'agents';
		void this.configurationService.updateValue(activityBarLocation, agents ? 'hidden' : undefined, ConfigurationTarget.MEMORY);
		setGeminiTabRowPolicy(agents ? holdsAgents : undefined);
		void this.configurationService.updateValue(editorShowTabs, agents ? 'multiple' : undefined, ConfigurationTarget.MEMORY);
		for (const container of this.layoutService.containers) {
			container.classList.toggle(agentsModeClass, agents);
		}
		if (changed) {
			this._onDidChange.fire();
			// Agent Home opens when Agents mode starts with no editors; the extension may not have started yet.
			this.commandService.executeCommand('_gemini.modeChanged', mode).catch(() => undefined);
		}
	}

	private currentLayout(): ModeLayout {
		return {
			sideBar: this.layoutService.isVisible(Parts.SIDEBAR_PART),
			sideBarContainer: this.sideBarContainer(),
			auxiliaryBar: this.layoutService.isVisible(Parts.AUXILIARYBAR_PART),
			auxiliaryBarContainer: this.paneCompositeService.getActivePaneComposite(ViewContainerLocation.AuxiliaryBar)?.getId(),
			panel: this.layoutService.isVisible(Parts.PANEL_PART),
		};
	}

	private savedLayout(mode: Mode): ModeLayout {
		try {
			const saved = JSON.parse(this.storageService.get(layoutKey(mode), StorageScope.WORKSPACE) ?? 'null');
			if (saved && typeof saved.sideBar === 'boolean' && typeof saved.auxiliaryBar === 'boolean' && typeof saved.panel === 'boolean') {
				return saved;
			}
		} catch {
			// Fall back to the defaults.
		}
		return defaults[mode];
	}

	private async applyLayout(layout: ModeLayout): Promise<void> {
		this.applying++;
		try {
			this.layoutService.setPartHidden(!layout.panel, Parts.PANEL_PART);
			this.layoutService.setPartHidden(!layout.auxiliaryBar, Parts.AUXILIARYBAR_PART);
			this.layoutService.setPartHidden(!layout.sideBar, Parts.SIDEBAR_PART);
			await Promise.all([
				layout.sideBar && layout.sideBarContainer ? this.paneCompositeService.openPaneComposite(layout.sideBarContainer, ViewContainerLocation.Sidebar) : undefined,
				layout.auxiliaryBar && layout.auxiliaryBarContainer ? this.paneCompositeService.openPaneComposite(layout.auxiliaryBarContainer, ViewContainerLocation.AuxiliaryBar) : undefined,
			]);
		} finally {
			this.applying--;
		}
	}
}

registerWorkbenchContribution2(GeminiModes.ID, GeminiModes, WorkbenchPhase.BlockRestore);

/** The mode now, for the extension as it starts. */
CommandsRegistry.registerCommand('_gemini.getMode', () => modes?.mode ?? 'editor');

/** The extension shows Changes when the agent in front starts changing files; nothing happens in Editor mode. */
CommandsRegistry.registerCommand('_gemini.showChanges', () => modes?.showChanges());

/** The extension reports the agents worth a pill: working, waiting on the user, or done and unread. */
CommandsRegistry.registerCommand('_gemini.setAgentStatus', (_accessor, agents: readonly AgentStatus[]) => {
	modes?.setAgents(Array.isArray(agents) ? agents.filter(a => typeof a?.id === 'string' && typeof a.title === 'string') : []);
});

class SwitchToAgentsMode extends Action2 {
	constructor() {
		super({
			id: 'gemini.mode.agents',
			title: localize2('gemini.mode.agents', "Switch to Agents Layout"),
			category: localize2('gemini', "Gemini"),
			f1: true,
			precondition: GeminiModeContext.notEqualsTo('agents'),
		});
	}
	run(): Promise<void> | undefined {
		return modes?.switchTo('agents');
	}
}

class SwitchToEditorMode extends Action2 {
	constructor() {
		super({
			id: 'gemini.mode.editor',
			title: localize2('gemini.mode.editor', "Switch to Editor Layout"),
			category: localize2('gemini', "Gemini"),
			f1: true,
			precondition: GeminiModeContext.notEqualsTo('editor'),
		});
	}
	run(): Promise<void> | undefined {
		return modes?.switchTo('editor');
	}
}

class ToggleMode extends Action2 {
	constructor() {
		super({
			id: 'gemini.mode.toggle',
			title: localize2('gemini.mode.toggle', "Switch Between Agents and Editor Layout"),
			category: localize2('gemini', "Gemini"),
			f1: true,
			keybinding: { weight: KeybindingWeight.WorkbenchContrib, primary: KeyMod.CtrlCmd | KeyMod.Alt | KeyCode.KeyM },
		});
	}
	run(): Promise<void> | undefined {
		return modes?.toggle();
	}
}

/** The title bar entry; {@link ModeSwitcher} draws it. */
class ModeSwitcherAction extends Action2 {
	static readonly ID = 'gemini.mode.switcher';
	constructor() {
		super({
			id: ModeSwitcherAction.ID,
			title: localize2('gemini.mode.switcher', "Agents and Editor Layouts"),
			f1: false,
			menu: { id: MenuId.TitleBarAdjacentCenter, order: -2000, when: ContextKeyExpr.true() },
		});
	}
	run(accessor: ServicesAccessor): Promise<unknown> {
		return accessor.get(ICommandService).executeCommand('gemini.mode.toggle');
	}
}

/** The title bar entry for Agents mode's editor tabs; {@link GeminiTitleTabs} draws it. */
class TitleTabsAction extends Action2 {
	static readonly ID = 'gemini.mode.titleTabs';
	constructor() {
		super({
			id: TitleTabsAction.ID,
			title: localize2('gemini.mode.titleTabs', "Open Editors"),
			f1: false,
			menu: { id: MenuId.TitleBarAdjacentCenter, order: -1999, when: GeminiModeContext.isEqualTo('agents') },
		});
	}
	run(): void { }
}

// Agents mode has no Command Center; this button on the right of the title bar opens the search popup
// (geminiSearch.ts): agents, what their chats say and files in one box, and `>` there for commands.
MenuRegistry.appendMenuItem(MenuId.TitleBar, {
	command: { id: geminiSearchCommandId, title: localize2('gemini.mode.search', "Search Agents, Chats and Files"), icon: Codicon.search },
	group: TitleBarLeadingActionsGroup,
	order: 1,
	when: GeminiModeContext.isEqualTo('agents'),
});

registerAction2(TitleTabsAction);
registerAction2(SwitchToAgentsMode);
registerAction2(SwitchToEditorMode);
registerAction2(ToggleMode);
registerAction2(ModeSwitcherAction);

/** How many agent pills fit before the rest fold into "+N". */
const maxPills = 3;

/** The title bar's Home button, the Agents | Editor switch and the agent pills. */
class ModeSwitcher extends BaseActionViewItem {

	private readonly renderStore = this._register(new DisposableStore());
	private pills: HTMLElement | undefined;
	private toggle: HTMLElement | undefined;
	private agentsButton: HTMLElement | undefined;
	private editorButton: HTMLElement | undefined;

	constructor(
		private readonly modes: GeminiModes,
		action: IAction,
		options: IBaseActionViewItemOptions | undefined,
		@ICommandService private readonly commandService: ICommandService,
		@IHoverService private readonly hoverService: IHoverService,
		@IKeybindingService private readonly keybindingService: IKeybindingService,
	) {
		super(undefined, action, options);
		this._register(modes.onDidChange(() => this.update()));
	}

	override render(container: HTMLElement): void {
		super.render(container);
		container.classList.add('gemini-mode-switcher');
		this.homeButton(container);
		const toggle = this.toggle = append(container, $('.gemini-mode-toggle'));
		toggle.setAttribute('role', 'radiogroup');
		toggle.setAttribute('aria-label', localize('gemini.mode.label', "Window layout"));
		// The chosen side's highlight, one element that slides between the two (a transform, run by the compositor).
		append(toggle, $('span.gemini-mode-lens', { 'aria-hidden': 'true' }));
		this.agentsButton = this.modeButton(toggle, 'agents', localize('gemini.mode.agentsLabel', "Agents"));
		this.editorButton = this.modeButton(toggle, 'editor', localize('gemini.mode.editorLabel', "Editor"));
		this.pills = append(container, $('.gemini-agent-pills'));
		this.update();
	}

	// The buttons handle their own clicks.
	override onClick(): void { }

	/** Home, first in the title bar: the extension's Home page, from either mode. */
	private homeButton(parent: HTMLElement): void {
		const label = localize('gemini.home.label', "Home");
		// The icon is a child: the switcher's buttons inherit the title bar's font, which would replace the icon font.
		const button = append(parent, $('button.gemini-home-button', { type: 'button', 'aria-label': label }, $('span.codicon.codicon-home')));
		this._register(addDisposableListener(button, EventType.CLICK, e => {
			e.preventDefault();
			e.stopPropagation();
			void this.commandService.executeCommand('gemini.home');
		}));
		this._register(this.hoverService.setupManagedHover(getDefaultHoverDelegate('element'), button, () => {
			const keys = this.keybindingService.lookupKeybinding('gemini.home')?.getLabel();
			return keys ? localize('gemini.home.hoverKeys', "Open Home ({0})", keys) : localize('gemini.home.hover', "Open Home");
		}));
	}

	private modeButton(parent: HTMLElement, mode: Mode, label: string): HTMLElement {
		const button = append(parent, $('button.gemini-mode-button', { type: 'button', role: 'radio' }, label));
		this._register(addDisposableListener(button, EventType.CLICK, e => {
			e.preventDefault();
			e.stopPropagation();
			void this.commandService.executeCommand(mode === 'agents' ? 'gemini.mode.agents' : 'gemini.mode.editor');
		}));
		const hover = mode === 'agents' ? localize('gemini.mode.agentsHover', "Agents layout: your agents, their chats and their changes") : localize('gemini.mode.editorHover', "Editor layout: the classic layout, with Explorer, Search and Source Control");
		// Read the shortcut on each hover, so a rebinding shows at once.
		this._register(this.hoverService.setupManagedHover(getDefaultHoverDelegate('element'), button, () => {
			const keys = this.keybindingService.lookupKeybinding('gemini.mode.toggle')?.getLabel();
			return keys ? localize('gemini.mode.hoverKeys', "{0} ({1} switches layouts)", hover, keys) : hover;
		}));
		return button;
	}

	private update(): void {
		const current = this.modes.mode;
		this.toggle?.classList.toggle('editor', current === 'editor');
		for (const [button, mode] of [[this.agentsButton, 'agents'], [this.editorButton, 'editor']] as const) {
			button?.classList.toggle('checked', current === mode);
			button?.setAttribute('aria-checked', String(current === mode));
		}
		const pills = this.pills;
		if (!pills) {
			return;
		}
		this.renderStore.clear();
		clearNode(pills);
		// In Agents mode the title bar tabs and the agent list show each agent's state.
		const agents = current === 'agents' ? [] : this.modes.agents;
		const shown = agents.slice(0, maxPills);
		for (const agent of shown) {
			const pill = append(pills, $(`button.gemini-agent-pill.${agent.state}`, { type: 'button' }));
			append(pill, $('span.dot'));
			append(pill, $('span.title', undefined, agent.title));
			const hover = [agent.title, agent.detail ?? stateLabel(agent.state), localize('gemini.mode.openAgent', "Click to open its chat")].join('\n');
			pill.setAttribute('aria-label', hover);
			this.renderStore.add(this.hoverService.setupManagedHover(getDefaultHoverDelegate('element'), pill, hover));
			this.renderStore.add(addDisposableListener(pill, EventType.CLICK, e => {
				e.preventDefault();
				e.stopPropagation();
				void this.commandService.executeCommand('gemini.agents.open', agent.id);
			}));
		}
		const rest = agents.length - shown.length;
		if (rest > 0) {
			const more = append(pills, $('button.gemini-agent-pill.more', { type: 'button' }, `+${rest}`));
			const label = localize('gemini.mode.more', "{0} more agents: click to show them all", rest);
			more.setAttribute('aria-label', label);
			this.renderStore.add(this.hoverService.setupManagedHover(getDefaultHoverDelegate('element'), more, label));
			this.renderStore.add(addDisposableListener(more, EventType.CLICK, e => {
				e.preventDefault();
				e.stopPropagation();
				void this.commandService.executeCommand('workbench.view.extension.gemini');
			}));
		}
	}
}

function stateLabel(agentState: AgentStatus['state']): string {
	switch (agentState) {
		case 'working': return localize('gemini.agent.working', "Working");
		case 'waiting': return localize('gemini.agent.waiting', "Waiting for you");
		case 'done': return localize('gemini.agent.done', "Done");
		case 'error': return localize('gemini.agent.error', "Needs attention");
	}
}
