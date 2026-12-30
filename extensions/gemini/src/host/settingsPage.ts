/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { CliExtension, isExtensionSource, parseExtensionList, parseMemoryList, runCliCommands } from '../acp/cliCommands';
import { CliPreference, cliTunings, CliTuningKey, defaultKeepChats, isCliTuning, isCliTuningKey, isKeepChats, keepChatsChoices, keepChatsForever, readCliPreferences, setCliPreference } from '../acp/cliPreferences';
import { geminiDir } from '../acp/directRequest';
import { appendMemory } from '../acp/memory';
import { errorMessage } from '../acp/errors';
import { addHook, disabledHooks, HookEvent, hookEvents, hooksIn, setHookEnabled, toolEvents } from '../acp/hooks';
import { addMcpServer, disabledServers, isServerEnabled, mcpServersIn, readSettingsFile, rulesFileNames, serverConfigFrom, setServerEnabled } from '../acp/projectSettings';
import { disabledSkills, loadSkills, setSkillEnabled, skillFolders, skillSlug, skillTemplate } from '../acp/skills';
import { acknowledgementsFile, acknowledgeSubagent, isAcknowledged, readAcknowledgements, subagentsFolder } from '../acp/subagentFiles';
import { loadSubagents, setSubagentEnabled, subagentEnabled, subagentHash, subagentTemplate, type Subagent } from '../acp/subagents';
import type { AuditLog } from '../acp/auditLog';
import { ownTrustRules, readTrustRules, staleTrustRules, type TrustLevel, type TrustRule } from '../acp/trustedFolders';
import { trustRows, type TrustRow } from '../acp/trustRows';
import type { AgentService } from './agentService';
import { configSection, type getAgentCommand, getWorkspaceCwd, workspaceFolderPaths } from './configuration';
import { developerToolsOn } from './developerTools';
import { tildify } from './displayText';
import { CliReport, ContextCostView, ExtensionView, FromSettingsPage, HookView, McpServerView, MemoryFileView, PreferencesView, RulesFileView, SettingRowView, SettingSectionView, SettingsPageView, SkillView, SubagentView, ToSettingsPage, TrustRowView, TrustView } from './panelProtocol';
import { SettingsPageStrings } from './panelStrings';
import type { forgetSkills } from './teamCommands';
import { defaultBranchPrefix } from './branchDefaults';
import { PagePanel, PageShell, SinglePage } from './pagePanel';
import { agentSetupTabs, agentSetupTabsLabel, agentSetupTitle, openAgentSetupTab } from './agentSetupTabs';
import { ContextCost, heavyReadings, measureCalls } from '../acp/contextCost';
import type { ContextMeasures } from './chat/chatContext';
import { showError } from './errorNotice';
import { choicesFor, ContributedSection, ownSectionsOrder, parseSettingValue, resolveNls, revealTarget, sameValue, sectionId, sectionTitle, SettingChoice, settingEntry, SettingPresentation, SettingRow, settingSections, settingTarget } from '../acp/settingsModel';

const viewType = 'gemini.projectSettings';
/** The extension's own id, whose `packageJSON` holds the contributed settings. */
const extensionId = 'gemini-fork.gemini';

/** A contributed section as the page lists it: its anchor, its title and its settings, with every `%key%` resolved. */
interface ResolvedSection {
	readonly id: string;
	readonly title: string;
	/** Its place among the sections, which decides whether it comes before or after the ones the page builds itself. */
	readonly order: number;
	readonly settings: readonly SettingRow[];
}

/** The sections the page builds itself, which a link into the page may name: Gemini CLI, What agents load and Trusted Folders. */
const ownSections = ['cli', 'loads', 'trust'];

/**
 * Project Helpers: what every Gemini agent loads when it starts. MCP servers,
 * skills, hooks and rules come from the Gemini CLI's own files, which the page
 * edits so the terminal CLI sees the same. Extensions and memory come from the
 * CLI itself (/extensions list, /memory list), asked in one hidden session when
 * the agent is already running (on open, when it starts, after a change) or when
 * the user presses Refresh, which starts it. Files are read when the page is
 * shown and after each change.
 */
/**
 * What Project Helpers takes from the extension's own bundle: the page runs
 * from a bundle of its own (src/pages.ts), whose copies of these modules'
 * state would be empty.
 */
/** What Context per model call reads and measures, per folder (ContextMeasures in chatContext.ts). */
export type SettingsContextCost = Pick<ContextMeasures, 'cost' | 'servers' | 'view' | 'measure' | 'onDidChange'>;

export interface SettingsHost {
	/** The command that starts the CLI, for its subcommands in a terminal. */
	readonly getAgentCommand: typeof getAgentCommand;
	/** Drops the cached skills, so a skill turned on or off shows in the next list. */
	readonly forgetSkills: typeof forgetSkills;
	/** What the Storage section measures and cleans up; without it, the section isn't shown. */
	/** The team tools' audit log, where Trusted Folders records each change; without it, changes are only logged. */
	readonly audit?: AuditLog;
}

export class SettingsPage implements vscode.Disposable {

	private readonly page = new SinglePage<ToSettingsPage, FromSettingsPage>(() => this.create());
	/** The files the page shows; the only ones it may open or create. */
	private files = new Set<string>();
	/** The project subagents the page shows as needing approval, by file: what Approve would acknowledge. */
	private approvals = new Map<string, { readonly root: string; readonly project: string; readonly agent: Subagent }>();
	/** The extension and memory lists the CLI last reported. */
	private extensions: CliReport<ExtensionView> = { state: 'loading' };
	private memory: CliReport<MemoryFileView> = { state: 'loading' };
	/** Counts CLI refreshes, so an older answer never replaces a newer one. */
	private cliGeneration = 0;
	/** Counts builds of the page's view: several can run at once, and one that started earlier may finish later with older settings. */
	private viewGeneration = 0;
	private terminal: vscode.Terminal | undefined;
	/** The CLI's lists changed while the page was hidden. */
	private cliStale = false;
	private readonly disposables: vscode.Disposable[] = [];

	/** The folder Context per model call shows, when the user picked one of a multi-root window's. */
	private contextFolder: string | undefined;
	/** The contributed settings, read once from the extension's package.json and package.nls.json. */
	private contributed: Promise<readonly ResolvedSection[]> | undefined;
	/** The section or setting a link into the page named, shown once the page has its view. */
	private wanted: string | undefined;

	/** `contextCost` measures what every model call carries in each folder and keeps the results (chatContext.ts). */
	constructor(private readonly extensionUri: vscode.Uri, private readonly service: AgentService, private readonly host: SettingsHost, private readonly contextCost?: SettingsContextCost) {
		this.disposables.push(
			// A measure started here or from a chat's usage popover.
			...contextCost ? [contextCost.onDidChange(folder => folder === this.measuredFolder() && void this.update())] : [],
			// A setting changed here, or in the editor's own Settings: every row shows its value in effect.
			vscode.workspace.onDidChangeConfiguration(e => e.affectsConfiguration(configSection) && void this.update()),
			// A notice that mentions a setting passes its key, or a section's id, and the page opens there.
			vscode.commands.registerCommand('gemini.projectSettings', (target?: unknown) => this.show(typeof target === 'string' ? target : undefined)),
			vscode.commands.registerCommand('gemini.newSkill', () => this.newSkill()),
			service.onDidChangeMcpProblems(() => void this.update()),
			// GeminiCode's own trust changes and edits to the file elsewhere, such as the terminal's CLI.
			service.trust.onDidChange(() => void this.update()),
			// The CLI could not be asked while the agent was not running; ask now.
			// Each ask opens a CLI session, so a hidden page asks once it shows again.
			service.runtime.onDidChangeState(state => state.kind === 'ready' && this.page.page && this.refreshCliWhenShown()),
			vscode.window.onDidCloseTerminal(terminal => {
				if (terminal === this.terminal) {
					// An install, update or removal finished.
					this.terminal = undefined;
					this.refreshCliWhenShown();
				}
			}),
		);
	}

	/** Opens the page, at `target` when given: a setting's key or a section's id. */
	show(target?: string): void {
		this.wanted = target;
		if (this.page.show()) {
			if (target) {
				void this.update();
			}
			return;
		}
		void this.refreshCli();
		void this.forgetGoneFolders();
	}

	private create(): PagePanel<ToSettingsPage, FromSettingsPage> {
		const page = new PagePanel<ToSettingsPage, FromSettingsPage>(this.extensionUri, { viewType, title: agentSetupTitle('loads'), icon: new vscode.ThemeIcon('server-environment'), openTab: tab => void openAgentSetupTab(tab).then(() => this.page.dispose()) }, this.shell(), message => this.onMessage(message));
		page.onDidChangeVisibility(visible => {
			if (visible && this.cliStale) {
				this.cliStale = false;
				void this.refreshCli();
			} else if (page.active) {
				void this.update();
			}
		});
		return page;
	}

	private refreshCliWhenShown(): void {
		if (this.page.page?.visible) {
			void this.refreshCli();
		} else {
			this.cliStale = true;
		}
	}

	dispose(): void {
		this.page.dispose();
		vscode.Disposable.from(...this.disposables).dispose();
	}

	private async update(): Promise<void> {
		const page = this.page.page;
		if (!page?.visible) {
			return;
		}
		const generation = ++this.viewGeneration;
		const view = await this.build();
		if (this.page.page !== page || generation !== this.viewGeneration) {
			return;
		}
		this.files = new Set([
			...view.servers.map(s => s.file), ...view.rules.map(r => r.path), ...view.skills.flatMap(s => [s.file, s.settingsFile]), ...view.subagents.flatMap(s => [s.file, s.settingsFile]), ...view.hooks.map(h => h.file),
			...view.memory.state === 'ready' ? view.memory.items.map(m => m.path) : [],
		]);
		page.post({ type: 'view', view });
		const wanted = this.wanted && revealTarget(view.settings, this.wanted, ownSections);
		this.wanted = undefined;
		if (wanted) {
			page.post({ type: 'reveal', ...wanted });
		}
	}

	/**
	 * Asks the CLI for its extensions and memory files, then shows them. Only
	 * when the agent is running, unless `start` (the user pressed Refresh): the
	 * page alone never starts the CLI.
	 */
	private async refreshCli(start = false): Promise<void> {
		const generation = ++this.cliGeneration;
		if (!start && this.service.runtime.state.kind !== 'ready') {
			const message = vscode.l10n.t("The agent is not running. Press Refresh to start it and ask the Gemini CLI.");
			this.extensions = { state: 'unavailable', message };
			this.memory = { state: 'unavailable', message };
			await this.update();
			return;
		}
		this.extensions = { state: 'loading' };
		this.memory = { state: 'loading' };
		void this.update();
		let extensions: CliReport<ExtensionView>;
		let memory: CliReport<MemoryFileView>;
		try {
			if (start) {
				await this.service.ensureReady();
			}
			const [extensionsReply, memoryReply] = await runCliCommands(this.service.runtime, getWorkspaceCwd(), ['/extensions list', '/memory list']);
			extensions = extensionsReply === undefined ? notOffered('/extensions') : { state: 'ready', items: parseExtensionList(extensionsReply).map(extensionView) };
			memory = memoryReply === undefined ? notOffered('/memory') : { state: 'ready', items: await Promise.all(parseMemoryList(memoryReply).map(memoryView)) };
		} catch (err) {
			const message = vscode.l10n.t("The Gemini CLI did not answer: {0}", errorMessage(err));
			extensions = { state: 'unavailable', message };
			memory = { state: 'unavailable', message };
		}
		if (generation !== this.cliGeneration) {
			return;
		}
		this.extensions = extensions;
		this.memory = memory;
		await this.update();
	}

	private personalSettings(): string {
		return path.join(geminiDir(), 'settings.json');
	}

	private async build(): Promise<SettingsPageView> {
		const dir = geminiDir();
		const trust = this.trustView();
		const personal = await readSettingsFile(this.personalSettings());
		const folders = vscode.workspace.workspaceFolders ?? [];
		const projects = await Promise.all(folders.map(async folder => {
			const file = path.join(folder.uri.fsPath, '.gemini', 'settings.json');
			return { folder, file, settings: await readSettingsFile(file) };
		}));
		const disabled = await disabledServers(path.join(dir, 'mcp-server-enablement.json'));
		const problems = new Map(this.service.mcpProblems.filter(p => p.server).map(p => [p.server!, p.message]));
		const personalLabel = vscode.l10n.t("Personal");
		const servers: McpServerView[] = [];
		const seen = new Set<string>();
		// A project's server of the same name replaces the personal one, as in the CLI.
		for (const { folder, file, settings } of projects) {
			for (const server of mcpServersIn(settings, file)) {
				seen.add(server.name);
				servers.push(this.serverView(server, folder.name, disabled, problems));
			}
		}
		for (const server of mcpServersIn(personal, this.personalSettings())) {
			if (!seen.has(server.name)) {
				servers.push(this.serverView(server, personalLabel, disabled, problems));
			}
		}

		const home = path.dirname(dir);
		// skills.disabled is merged across files like hooksConfig.disabled; see the toggleSkill message.
		const skillsOff = disabledSkills(personal);
		const skills: SkillView[] = (await loadSkills(skillFolders(undefined, home))).map(s => ({
			name: s.name, description: s.description, scope: personalLabel, file: s.file, enabled: !skillsOff.has(s.name.toLowerCase()), settingsFile: this.personalSettings(),
		}));
		// The CLI loads a project's skills only in a trusted folder.
		for (const { folder, file, settings } of vscode.workspace.isTrusted ? projects : []) {
			const off = new Set([...skillsOff, ...disabledSkills(settings)]);
			const project = await loadSkills(skillFolders(folder.uri.fsPath, home).filter(f => !f.personal));
			skills.push(...project.map(s => ({ name: s.name, description: s.description, scope: folder.name, file: s.file, enabled: !off.has(s.name.toLowerCase()), settingsFile: file })));
		}

		// The CLI reads a project's subagents first, in a trusted folder that is not the home folder, and only the files
		// the user acknowledged; then the user's own. A project's settings win over the user's for the same agent.
		const subagentView = (agent: Subagent, scope: string, settingsFile: string, enabled: boolean): SubagentView => ({
			name: agent.name, description: agent.description, scope, file: agent.file, settingsFile,
			enabled: enabled && !agent.problem,
			...agent.problem ? { problem: subagentProblem(agent.problem) } : {},
		});
		const subagents: SubagentView[] = (await loadSubagents(subagentsFolder(home), true))
			.map(a => subagentView(a, personalLabel, this.personalSettings(), subagentEnabled(personal, a.name) ?? true));
		const approvals = new Map<string, { readonly root: string; readonly project: string; readonly agent: Subagent }>();
		const acknowledged = await readAcknowledgements(acknowledgementsFile(dir));
		for (const { folder, file, settings } of vscode.workspace.isTrusted ? projects : []) {
			const root = folder.uri.fsPath;
			if (path.resolve(root) === path.resolve(home)) {
				continue;
			}
			for (const agent of await loadSubagents(subagentsFolder(root), false)) {
				const view = subagentView(agent, folder.name, file, subagentEnabled(settings, agent.name) ?? subagentEnabled(personal, agent.name) ?? true);
				if (!agent.problem && !isAcknowledged(acknowledged, root, agent)) {
					approvals.set(agent.file, { root, project: folder.name, agent });
					subagents.push({ ...view, needsApproval: true });
				} else {
					subagents.push(view);
				}
			}
		}
		this.approvals = approvals;

		// hooksConfig.disabled is merged across files, so a hook off in either is off;
		// switching one on removes it from both lists (see the toggleHook message).
		const personalOff = disabledHooks(personal);
		const hooks: HookView[] = hooksIn(personal, this.personalSettings(), personalOff).map(h => ({ ...h, scope: personalLabel }));
		for (const { folder, file, settings } of projects) {
			const off = new Set([...personalOff, ...disabledHooks(settings)]);
			hooks.push(...hooksIn(settings, file, off).map(h => ({ ...h, scope: folder.name })));
		}

		const rules: RulesFileView[] = [];
		for (const { folder, settings } of projects) {
			const name = plainFileName(rulesFileNames({ ...personal, ...settings })[0]);
			const file = path.join(folder.uri.fsPath, name);
			rules.push(await rulesView(folders.length > 1 ? vscode.l10n.t("Project rules ({0})", folder.name) : vscode.l10n.t("Project rules"), file, name));
		}
		const personalRules = path.join(dir, plainFileName(rulesFileNames(personal)[0]));
		rules.push(await rulesView(vscode.l10n.t("Personal rules"), personalRules, tildify(personalRules)));
		const folder = this.measuredFolder();
		const cost = this.contextCost?.cost(folder);
		return {
			settings: await this.settingsView(readCliPreferences(personal).defaultApprovalMode),
			servers,
			skills, subagents, hooks, extensions: this.extensions, memory: this.memory, rules, preferences: this.preferencesView(personal),
			contextCost: await this.contextCostView(folder, cost),
			// Measuring costs model calls: a developer's button. The measures the chat made still show.
			developer: developerToolsOn(),
			trust: await trust,
		};
	}

	/**
	 * The contributed sections, from the running extension's package.json (or
	 * the file, outside the extension host), with every `%key%` resolved from
	 * package.nls.json: built once, so the page never drifts from what is contributed.
	 */
	private contributedSettings(): Promise<readonly ResolvedSection[]> {
		return this.contributed ??= (async () => {
			const read = (file: string) => fs.readFile(path.join(this.extensionUri.fsPath, file), 'utf8');
			const packageJson = (vscode.extensions.getExtension(extensionId)?.packageJSON ?? JSON.parse(await read('package.json'))) as { readonly contributes?: { readonly configuration?: ContributedSection | readonly ContributedSection[] } };
			const strings: Readonly<Record<string, string>> = await read('package.nls.json').then(text => JSON.parse(text) as Readonly<Record<string, string>>, () => ({}));
			const configuration = packageJson.contributes?.configuration ?? [];
			const contributed = Array.isArray(configuration) ? configuration : [configuration as ContributedSection];
			// A label the contribution's own strings give (`configuration.<key>.label`) comes first, then the page's written one.
			const written: Record<string, SettingPresentation> = { ...settingWording() };
			for (const key of contributed.flatMap(section => Object.keys(section.properties))) {
				const label = strings[`configuration.${key.replace(/^gemini\./, '')}.label`];
				if (label) {
					written[key] = { ...written[key], label };
				}
			}
			return settingSections(contributed, written).map(section => ({
				id: sectionId(section.title),
				title: sectionTitle(section.title, strings),
				order: section.order,
				settings: section.settings.map(setting => ({
					...setting,
					help: resolveNls(setting.help, strings),
					...setting.choices ? { choices: setting.choices.map(choice => ({ ...choice, label: resolveNls(choice.label, strings), ...choice.help ? { help: resolveNls(choice.help, strings) } : {} })) } : {},
					...setting.deprecated ? { deprecated: resolveNls(setting.deprecated, strings) } : {},
				})),
			}));
		})();
	}

	/** Every contributed setting with its value in effect, and where a change goes; `cliMode` is the Gemini CLI's own default approval mode, which an unset mode follows. */
	private async settingsView(cliMode: string): Promise<SettingSectionView[]> {
		const sections = await this.contributedSettings();
		const config = vscode.workspace.getConfiguration();
		const workspaceOpen = !!vscode.workspace.workspaceFolders?.length;
		const has = (section: ResolvedSection, key: string) => section.settings.some(setting => setting.key === key);
		const audit = agentSetupTabs('loads').find(tab => tab.id === 'audit');
		return sections.map(section => {
			const links = [
				...has(section, 'gemini.notifications') ? [{ id: 'appearance', label: vscode.l10n.t("Appearance") }] : [],
				...audit && has(section, 'gemini.audit.keepDays') ? [{ id: audit.id, label: audit.label }] : [],
			];
			return {
				id: section.id,
				title: section.title,
				...section.order > ownSectionsOrder ? { below: true as const } : {},
				...has(section, 'gemini.approval.allowYolo') ? { trust: true as const } : {},
				...links.length ? { links } : {},
				settings: section.settings.map((setting): SettingRowView => {
					// Where "not set" is a choice of its own, the value is what a settings file holds, never the default.
					const info = setting.unset ? config.inspect(setting.key) : undefined;
					const value = setting.unset ? info?.workspaceFolderValue ?? info?.workspaceValue ?? info?.globalValue ?? null : config.get(setting.key);
					const choices = setting.unset && setting.choices
						? [{ value: null, label: vscode.l10n.t("Follow the Gemini CLI ({0})", setting.choices.find(choice => choice.value === cliMode)?.label ?? cliMode) }, ...setting.choices.slice(1)]
						: choicesFor(setting, value);
					const held = value !== null && typeof value === 'object' ? value as Readonly<Record<string, unknown>> : {};
					return {
						key: setting.key,
						label: setting.label,
						help: setting.help,
						control: setting.control,
						value,
						default: setting.default,
						...choices ? { choices } : {},
						...setting.fields ? { fields: setting.fields.map(field => field.choices ? { ...field, choices: choicesFor({ choices: field.choices, otherLabel: '{0}' }, held[field.name]) } : field) } : {},
						...setting.minimum !== undefined ? { minimum: setting.minimum } : {},
						...setting.maximum !== undefined ? { maximum: setting.maximum } : {},
						target: settingTarget(setting.scope, workspaceOpen),
						modified: setting.unset ? value !== null : !sameValue(value, setting.default),
						advanced: setting.advanced,
						...setting.restarts ? { restarts: true as const } : {},
						...setting.deprecated ? { deprecated: setting.deprecated } : {},
					};
				}),
			};
		});
	}

	/** A row's control changed: the value, checked against the contribution, goes to the user's or the workspace's settings. */
	private async setSetting(key: string, value: unknown): Promise<void> {
		const setting = (await this.contributedSettings()).flatMap(section => section.settings).find(each => each.key === key);
		if (!setting) {
			return;
		}
		const config = vscode.workspace.getConfiguration();
		const parsed = parseSettingValue(setting, value);
		if (!parsed) {
			return;
		}
		const workspace = settingTarget(setting.scope, !!vscode.workspace.workspaceFolders?.length) === 'workspace';
		await config.update(key, settingEntry(setting, parsed.value, workspace), workspace ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global);
	}

	/** A picker's choice that asks, such as "Custom model...": the value is typed into an input box, then saved as any other; `field` is the property of an object setting it goes to. */
	private async askSetting(key: string, field?: string): Promise<void> {
		const setting = (await this.contributedSettings()).flatMap(section => section.settings).find(each => each.key === key);
		const part = field === undefined ? undefined : setting?.fields?.find(each => each.name === field);
		if (!setting || (field !== undefined && !part)) {
			return;
		}
		const now = vscode.workspace.getConfiguration().get<unknown>(key);
		const held = now !== null && typeof now === 'object' ? now as Readonly<Record<string, unknown>> : {};
		const current = part ? held[part.name] : now;
		const typed = await vscode.window.showInputBox({
			title: part ? vscode.l10n.t("{0}: {1}", setting.label, part.label) : setting.label,
			prompt: vscode.l10n.t("A model's name, as the Gemini CLI knows it"),
			value: typeof current === 'string' && !(part?.choices ?? setting.choices)?.some(choice => choice.value === current) ? current : '',
			validateInput: value => value.trim() ? undefined : vscode.l10n.t("Enter a model's name."),
		});
		if (typed?.trim()) {
			await this.setSetting(key, part ? { ...held, [part.name]: typed.trim() } : typed.trim());
		}
	}

	/** Restart Agent: at once while nothing runs; while agents work, only after the user agreed to stop their turns. */
	private async restartAgent(): Promise<void> {
		const working = this.service.runtime.runningTurns;
		if (working > 0) {
			const restart = vscode.l10n.t("Restart");
			const answer = await vscode.window.showWarningMessage(vscode.l10n.t("Restart the agent?"), {
				modal: true,
				detail: working === 1
					? vscode.l10n.t("1 agent is working. Restarting stops its turn; its chat stays.")
					: vscode.l10n.t("{0} agents are working. Restarting stops their turns; their chats stay.", working),
			}, restart);
			if (answer !== restart) {
				return;
			}
		}
		this.service.restart();
	}

	/** Reset: the setting leaves the user's settings and the workspace's, so the default applies again. */
	private async resetSetting(key: string): Promise<void> {
		const setting = (await this.contributedSettings()).flatMap(section => section.settings).find(each => each.key === key);
		if (!setting) {
			return;
		}
		const config = vscode.workspace.getConfiguration();
		await config.update(key, undefined, vscode.ConfigurationTarget.Global);
		if (vscode.workspace.workspaceFolders?.length && config.inspect(key)?.workspaceValue !== undefined) {
			await config.update(key, undefined, vscode.ConfigurationTarget.Workspace);
		}
	}

	/** Trusted Folders: every rule of the Gemini CLI's trust file, in plain words. */
	private async trustView(): Promise<TrustView> {
		const trust = this.service.trust;
		if (!await trust.applies()) {
			return { state: 'off', message: vscode.l10n.t("Folder trust is off in your Gemini CLI settings, so agents trust every folder.") };
		}
		let rules: TrustRule[];
		try {
			rules = await readTrustRules(trust.file);
		} catch {
			return { state: 'unreadable', message: vscode.l10n.t("{0} can't be read as JSON, so GeminiCode won't change it.", tildify(trust.file)) };
		}
		// A rule GeminiCode didn't write, or wrote at another level, says so: it came from the terminal or a hand edit.
		const outside = (row: TrustRow) => !!row.rule && rules.some(rule => rule.path === row.rule && trust.addedOutside(rule));
		return {
			state: 'ready', rows: (await trustRows(rules, ownTrustRules())).map(row => {
				const view = trustRowView(row);
				return !outside(row) ? view : { ...view, detail: view.detail ? vscode.l10n.t("{0} \u00b7 Added in the terminal or by hand", view.detail) : vscode.l10n.t("Added in the terminal or by hand") };
			}),
		};
	}

	/** Takes out of the trust file the rules of folders that are gone, such as a test run's temporary ones, before the list shows them. */
	private async forgetGoneFolders(): Promise<void> {
		try {
			const stale = await staleTrustRules(await readTrustRules(this.service.trust.file));
			if (stale.length) {
				await this.service.trust.forget(stale.map(rule => rule.path));
			}
		} catch (err) {
			this.service.writeLog(`Could not remove gone folders' trust rules: ${errorMessage(err)}`);
		}
	}

	/** Trust Folder..., Trust a Parent Folder... or Never Trust a Folder...: asks for the folder, then writes its rule. */
	private async trustFolder(kind: 'folder' | 'parent' | 'never'): Promise<void> {
		const workspace = vscode.workspace.workspaceFolders?.find(each => each.uri.scheme === 'file')?.uri;
		const [title, openLabel] = kind === 'folder' ? [vscode.l10n.t("Trust Folder"), vscode.l10n.t("Trust")]
			: kind === 'parent' ? [vscode.l10n.t("Trust a Parent Folder"), vscode.l10n.t("Trust Everything in It")]
				: [vscode.l10n.t("Never Trust a Folder"), vscode.l10n.t("Never Trust")];
		const picked = await vscode.window.showOpenDialog({
			title, openLabel, canSelectFiles: false, canSelectFolders: true, canSelectMany: false,
			// A parent folder is usually the one that holds this window's repository.
			...workspace ? { defaultUri: kind === 'parent' ? vscode.Uri.file(path.dirname(workspace.fsPath)) : workspace } : {},
		});
		const folder = picked?.[0]?.fsPath;
		if (!folder) {
			return;
		}
		const level: TrustLevel = kind === 'never' ? 'DO_NOT_TRUST' : 'TRUST_FOLDER';
		const shown = tildify(folder);
		await this.changeTrust(folder, level, kind === 'folder' ? `Trust ${shown}` : kind === 'parent' ? `Trust ${shown} and everything in it` : `Never trust ${shown}`);
	}

	/** Remove on a row: only a rule the section shows as removable, read again from the file. */
	private async removeTrust(rule: string): Promise<void> {
		const rows = await trustRows(await readTrustRules(this.service.trust.file), ownTrustRules());
		if (rows.some(row => row.rule === rule)) {
			await this.changeTrust(rule, undefined, `Remove the trust rule for ${tildify(rule)}`);
		}
	}

	/** Writes a rule through FolderTrust, which logs it and lets the agents pick it up, recording it in the audit log too. */
	private async changeTrust(folder: string, level: TrustLevel | undefined, effect: string): Promise<void> {
		const write = () => this.service.trust.set(folder, level);
		const audit = this.host.audit;
		await (audit ? audit.record({ caller: 'ui', tool: 'folder_trust', ref: folder, effect }, write) : write());
	}

	/** The folder Context per model call shows: the one picked, while it is still in the window, else the first, where new agents start. */
	private measuredFolder(): string {
		return this.contextFolder && workspaceFolderPaths().includes(this.contextFolder) ? this.contextFolder : getWorkspaceCwd();
	}

	private async contextCostView(folder: string, cost: ContextCost | undefined): Promise<ContextCostView> {
		// One row per test prompt, each the input tokens the CLI reported: nothing is worked out from them.
		const label = (reading: ContextCost['readings'][number]): string => {
			switch (reading.kind) {
				case 'empty': return vscode.l10n.t("Empty folder");
				case 'folder': return vscode.l10n.t("This folder");
				case 'server': return vscode.l10n.t("This folder with {0}", reading.server ?? '');
				case 'geminicode': return vscode.l10n.t("This folder with GeminiCode's tools");
				case 'all': return vscode.l10n.t("Everything agents get");
			}
		};
		const readings: ContextCostView['readings'] = cost ? cost.readings.map(reading => ({ label: label(reading), tokens: reading.tokens })) : [];
		const heavy = cost ? heavyReadings(cost) : { servers: [], context: false };
		const tips = [
			...heavy.servers.map(server => vscode.l10n.t("{0} accounts for much of it: turn it off below when agents don't need it, or list only the tools they use in its includeTools.", server)),
			...heavy.context ? [vscode.l10n.t("The context files account for much of it: rules needed only for some tasks can move into skills, which load only when a task calls for them.")] : [],
		];
		const { state, error } = this.contextCost?.view(folder) ?? { state: 'none' };
		// Measuring is a model call per test prompt: say what it takes before anyone asks.
		const servers = (await this.contextCost?.servers(folder).catch(() => undefined))?.length ?? cost?.readings.filter(reading => reading.kind === 'server').length ?? 0;
		const note = vscode.l10n.t("Runs {0} test prompts against the lightest Gemini model; they count against your quota like any other call.", measureCalls(servers));
		const folders = vscode.workspace.workspaceFolders?.filter(each => each.uri.scheme === 'file') ?? [];
		return {
			state,
			folder: folders.find(each => each.uri.fsPath === folder)?.name ?? (path.basename(folder) || folder),
			folderPath: folder,
			...folders.length > 1 ? { folders: folders.map(each => ({ path: each.uri.fsPath, name: each.name })) } : {},
			...cost ? { total: cost.total, measured: cost.model ? vscode.l10n.t("{0}, counted with {1}", relativeAgo(cost.measuredAt), cost.model) : relativeAgo(cost.measuredAt) } : {},
			readings,
			tips,
			note,
			...error ? { error: vscode.l10n.t("Couldn't measure: {0}", error) } : {},
		};
	}

	private preferencesView(personal: Record<string, unknown>): PreferencesView {
		const preferences = readCliPreferences(personal);
		const labels: Record<string, string> = {
			'7d': vscode.l10n.t("7 days"),
			'30d': vscode.l10n.t("30 days"),
			'90d': vscode.l10n.t("90 days"),
			[keepChatsForever]: vscode.l10n.t("Until I delete them"),
		};
		const values = keepChatsChoices.includes(preferences.keepChats) ? keepChatsChoices : [...keepChatsChoices, preferences.keepChats];
		const defaults = readCliPreferences({});
		return {
			...preferences,
			keepChatsChoices: values.map(value => ({ value, label: value === defaultKeepChats ? vscode.l10n.t("{0} (default)", labels[value]) : labels[value] ?? value })),
			tuning: tuningRows(preferences),
			display: tildify(this.personalSettings()),
			changed: resettablePreferences.filter(key => preferences[key] !== defaults[key]),
		};
	}

	private serverView(server: ReturnType<typeof mcpServersIn>[number], scope: string, disabled: ReadonlySet<string>, problems: ReadonlyMap<string, string>): McpServerView {
		const enabled = isServerEnabled(disabled, server.name);
		const problem = enabled ? problems.get(server.name) : undefined;
		return { ...server, scope, enabled, ...(problem ? { problem } : {}) };
	}

	private async onMessage(message: FromSettingsPage): Promise<void> {
		try {
			switch (message.type) {
				case 'ready':
					break;
				case 'measureContext':
					// Measured only when asked: one model call per part.
					void this.contextCost?.measure(this.measuredFolder(), true);
					return;
				case 'contextFolder':
					if (workspaceFolderPaths().includes(message.folder)) {
						this.contextFolder = message.folder;
						await this.update();
					}
					return;
				case 'restart':
					await this.restartAgent();
					return;
				case 'toggle':
					await setServerEnabled(path.join(geminiDir(), 'mcp-server-enablement.json'), message.name, message.enabled);
					this.offerRestart(message.enabled
						? vscode.l10n.t("\"{0}\" is on for new agents.", message.name)
						: vscode.l10n.t("\"{0}\" is off for new agents.", message.name));
					break;
				case 'connections':
					await vscode.commands.executeCommand('gemini.connections');
					return;
				case 'addServer':
					await this.addServer();
					break;
				case 'newSkill':
					await this.newSkill();
					break;
				case 'newSubagent':
					await this.newSubagent();
					break;
				case 'toggleSubagent':
					if (!this.files.has(message.file)) {
						return;
					}
					await this.toggleSubagent(message.file, message.name, message.enabled);
					break;
				case 'approveSubagent':
					await this.approveSubagent(message.file);
					break;
				case 'addHook':
					await this.addHook();
					break;
				case 'toggleHook':
					if (!this.files.has(message.file)) {
						return;
					}
					if (!await setHookEnabled(message.file, message.name, message.enabled)) {
						await this.cannotRewrite(message.file, '"hooksConfig"');
					} else if (message.enabled && message.file !== this.personalSettings()) {
						// The CLI merges the disabled lists, so a project hook the personal list switches off stays off until it leaves that list too.
						const personal = this.personalSettings();
						if (disabledHooks(await readSettingsFile(personal)).has(message.name) && !await setHookEnabled(personal, message.name, true)) {
							await this.cannotRewrite(personal, '"hooksConfig"');
						}
					}
					break;
				case 'toggleSkill':
					if (!this.files.has(message.file)) {
						return;
					}
					await this.toggleSkill(message.file, message.name, message.enabled);
					break;
				case 'signIn':
					await this.signIn(message.name);
					return;
				case 'setPreference':
					await this.setPreference(message.key, message.value);
					break;
				case 'resetPreference': {
					// Back to the CLI's own default, written as the value so the file's other keys stay as they are.
					const key = resettablePreferences.find(each => each === message.key);
					if (key) {
						await this.setPreference(key, readCliPreferences({})[key]);
					}
					break;
				}
				case 'installExtension':
					await this.installExtension();
					return;
				case 'extension':
					if (!isExtensionAction(message.action)) {
						return;
					}
					await this.extensionAction(message.action, message.name);
					return;
				case 'addMemory':
					await this.addMemory();
					return;
				case 'refreshMemory':
					await this.refreshCli(true);
					return;
				case 'openFile':
					if (!this.files.has(message.path)) {
						return;
					}
					await openAt(message.path, message.server ? `"${message.server}"` : message.needle);
					return;
				case 'trustFolder':
					await this.trustFolder(message.kind);
					break;
				case 'removeTrust':
					await this.removeTrust(message.rule);
					break;
				case 'setSetting':
					await this.setSetting(message.key, message.value);
					break;
				case 'resetSetting':
					await this.resetSetting(message.key);
					break;
				case 'askSetting':
					await this.askSetting(message.key, message.field);
					break;
				case 'copySettingId':
					if ((await this.contributedSettings()).some(section => section.settings.some(setting => setting.key === message.key))) {
						await vscode.env.clipboard.writeText(message.key);
					}
					return;
				case 'appearance':
					await vscode.commands.executeCommand('gemini.appearance');
					return;
				case 'openTab':
					// Answered by the page shell (PagePanel) before it reaches here.
					return;
				case 'createRules':
					if (!this.files.has(message.path)) {
						return;
					}
					await fs.mkdir(path.dirname(message.path), { recursive: true });
					await fs.writeFile(message.path, `# ${vscode.l10n.t("Rules for Gemini")}\n\n`, { flag: 'wx' }).catch(() => undefined);
					await openAt(message.path);
					break;
			}
		} catch (err) {
			void showError(errorMessage(err));
		}
		await this.update();
	}

	private async addServer(): Promise<void> {
		const name = await vscode.window.showInputBox({
			title: vscode.l10n.t("Add MCP Server (1/2)"),
			prompt: vscode.l10n.t("A short name for the server"),
			placeHolder: 'github',
			validateInput: value => /^[\w.-]+$/.test(value.trim()) ? undefined : vscode.l10n.t("Use letters, numbers, dots, dashes and underscores."),
		});
		if (!name) {
			return;
		}
		const target = await vscode.window.showInputBox({
			title: vscode.l10n.t("Add MCP Server (2/2)"),
			prompt: vscode.l10n.t("The command that starts the server, or its URL"),
			placeHolder: 'npx -y @modelcontextprotocol/server-github',
			validateInput: value => value.trim() ? undefined : vscode.l10n.t("Enter a command or a URL."),
		});
		if (!target) {
			return;
		}
		const file = this.personalSettings();
		if (await addMcpServer(file, name.trim(), serverConfigFrom(target))) {
			this.offerRestart(vscode.l10n.t("Added \"{0}\". New agents can use its tools.", name.trim()));
		} else {
			await this.cannotRewrite(file, '"mcpServers"');
		}
	}

	/** Where to put a new skill, hook or memory: a project folder, or the user's own. */
	private async pickScope(title: string, personalDetail: string, projectDetail: (folder: string) => string): Promise<{ readonly folder?: string } | undefined> {
		const folders = vscode.workspace.workspaceFolders ?? [];
		const items = [
			...folders.map(f => ({ label: f.name, description: vscode.l10n.t("Project"), detail: projectDetail(f.uri.fsPath), folder: f.uri.fsPath as string | undefined })),
			{ label: vscode.l10n.t("Personal"), description: '', detail: personalDetail, folder: undefined },
		];
		const pick = items.length === 1 ? items[0] : await vscode.window.showQuickPick(items, { title, placeHolder: vscode.l10n.t("Who it is for") });
		return pick ? { folder: pick.folder } : undefined;
	}

	/** New Skill: a folder with a SKILL.md from a template, opened to fill in. */
	private async newSkill(): Promise<void> {
		const title = vscode.l10n.t("New Skill");
		const scope = await this.pickScope(title, tildify(path.join(geminiDir(), 'skills')), folder => path.join(path.basename(folder), '.gemini', 'skills'));
		if (!scope) {
			return;
		}
		const base = scope.folder ? path.join(scope.folder, '.gemini', 'skills') : path.join(geminiDir(), 'skills');
		const name = await vscode.window.showInputBox({
			title: `${title} (1/2)`,
			prompt: vscode.l10n.t("A short name, such as release-notes or db-migrations"),
			validateInput: async value => {
				const slug = skillSlug(value);
				if (!slug) {
					return vscode.l10n.t("Use letters and numbers.");
				}
				return await fs.access(path.join(base, slug)).then(() => vscode.l10n.t("{0} already exists.", slug), () => undefined);
			},
		});
		if (!name) {
			return;
		}
		const description = await vscode.window.showInputBox({
			title: `${title} (2/2)`,
			prompt: vscode.l10n.t("When Gemini should use it, in one sentence; Gemini reads this to decide"),
			placeHolder: vscode.l10n.t("Use when writing a database migration for this project."),
			validateInput: value => value.trim() ? undefined : vscode.l10n.t("Say when to use it."),
		});
		if (!description) {
			return;
		}
		const slug = skillSlug(name);
		const file = path.join(base, slug, 'SKILL.md');
		await fs.mkdir(path.dirname(file), { recursive: true });
		try {
			await fs.writeFile(file, skillTemplate(slug, description), { flag: 'wx' });
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== 'EEXIST') {
				throw err;
			}
			// Made since the name was checked, perhaps in another window: open it rather than overwrite it.
			void vscode.window.showWarningMessage(vscode.l10n.t("The \"{0}\" skill already exists.", slug));
			await openAt(file);
			return;
		}
		await openAt(file, '## When to use');
		this.offerRestart(vscode.l10n.t("Created the \"{0}\" skill. New agents can use it; it is also in the / menu.", slug));
		await this.update();
	}

	/** New Subagent: a definition from a template in the agents folder, opened to fill in. */
	private async newSubagent(): Promise<void> {
		const title = vscode.l10n.t("New Subagent");
		const scope = await this.pickScope(title, tildify(subagentsFolder(path.dirname(geminiDir()))), folder => path.join(path.basename(folder), '.gemini', 'agents'));
		if (!scope) {
			return;
		}
		const base = subagentsFolder(scope.folder ?? path.dirname(geminiDir()));
		const name = await vscode.window.showInputBox({
			title: `${title} (1/2)`,
			prompt: vscode.l10n.t("A short name, such as test-writer or api-reviewer"),
			validateInput: async value => {
				const slug = skillSlug(value);
				if (!slug) {
					return vscode.l10n.t("Use letters and numbers.");
				}
				return await fs.access(path.join(base, `${slug}.md`)).then(() => vscode.l10n.t("{0} already exists.", slug), () => undefined);
			},
		});
		if (!name) {
			return;
		}
		const description = await vscode.window.showInputBox({
			title: `${title} (2/2)`,
			prompt: vscode.l10n.t("What to hand it, in one sentence; Gemini reads this to decide"),
			placeHolder: vscode.l10n.t("Writes unit tests for a change and runs them."),
			validateInput: value => value.trim() ? undefined : vscode.l10n.t("Say what it is for."),
		});
		if (!description) {
			return;
		}
		const slug = skillSlug(name);
		const file = path.join(base, `${slug}.md`);
		await fs.mkdir(base, { recursive: true });
		try {
			await fs.writeFile(file, subagentTemplate(slug, description), { flag: 'wx' });
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== 'EEXIST') {
				throw err;
			}
			// Made since the name was checked, perhaps in another window: open it rather than overwrite it.
			void vscode.window.showWarningMessage(vscode.l10n.t("The \"{0}\" subagent already exists.", slug));
			await openAt(file);
			return;
		}
		await openAt(file, '## What you do');
		if (scope.folder) {
			// A project's file loads only once approved as it is, and this one is still a template.
			void vscode.window.showInformationMessage(vscode.l10n.t("Created the \"{0}\" subagent. Fill it in, then approve it on the Settings page.", slug));
		} else {
			this.offerRestart(vscode.l10n.t("Created the \"{0}\" subagent. New agents can hand it work; it is also in the @ menu.", slug));
		}
		await this.update();
	}

	/** Switches a subagent on or off in the settings file of its scope. */
	private async toggleSubagent(file: string, name: string, enabled: boolean): Promise<void> {
		if (!await setSubagentEnabled(file, name, enabled)) {
			await this.cannotRewrite(file, '"agents"');
			return;
		}
		const personal = this.personalSettings();
		// A project's file says nothing once the agent is on there, so the personal file's "off" would still apply.
		if (enabled && file !== personal && subagentEnabled(await readSettingsFile(personal), name) === false && !await setSubagentEnabled(personal, name, true)) {
			await this.cannotRewrite(personal, '"agents"');
			return;
		}
		this.offerRestart(enabled
			? vscode.l10n.t("\"{0}\" is on for new agents.", name)
			: vscode.l10n.t("\"{0}\" is off for new agents.", name));
	}

	/**
	 * Approve: records the project's file, as the page showed it, in the CLI's
	 * own acknowledgements, which only the CLI's terminal interface asks for.
	 */
	private async approveSubagent(file: string): Promise<void> {
		const pending = this.approvals.get(file);
		if (!pending) {
			return;
		}
		const { root, project, agent } = pending;
		const approve = vscode.l10n.t("Approve");
		const open = vscode.l10n.t("Open File");
		const answer = await vscode.window.showWarningMessage(
			vscode.l10n.t("Let agents in {0} use the \"{1}\" subagent?", project, agent.name),
			{ modal: true, detail: vscode.l10n.t("Its file comes with the project and gives the subagent its instructions and tools. Read it before you approve. If the file changes, it needs approval again.") },
			approve, open);
		if (answer === open) {
			await openAt(file);
			return;
		}
		if (answer !== approve) {
			return;
		}
		const now = await fs.readFile(file, 'utf8').then(subagentHash, () => undefined);
		if (now !== agent.hash) {
			void vscode.window.showWarningMessage(vscode.l10n.t("The \"{0}\" subagent's file changed since the page showed it, so it was not approved.", agent.name));
			await this.update();
			return;
		}
		await acknowledgeSubagent(acknowledgementsFile(geminiDir()), root, agent);
		this.offerRestart(vscode.l10n.t("Approved \"{0}\". New agents in {1} can hand it work.", agent.name, project));
	}

	private async addHook(): Promise<void> {
		const title = vscode.l10n.t("Add Hook");
		const descriptions: Record<HookEvent, string> = {
			SessionStart: vscode.l10n.t("When an agent starts"),
			BeforeAgent: vscode.l10n.t("After you send a prompt, before Gemini works on it"),
			BeforeModel: vscode.l10n.t("Before each request to the model"),
			AfterModel: vscode.l10n.t("After each reply from the model"),
			BeforeToolSelection: vscode.l10n.t("Before the model picks its tools"),
			BeforeTool: vscode.l10n.t("Before a tool runs; can block it"),
			AfterTool: vscode.l10n.t("After a tool runs, such as formatting an edited file"),
			Notification: vscode.l10n.t("When the agent needs your attention"),
			AfterAgent: vscode.l10n.t("When a turn ends"),
			PreCompress: vscode.l10n.t("Before the conversation is summarised"),
			SessionEnd: vscode.l10n.t("When an agent stops"),
		};
		const event = await vscode.window.showQuickPick(hookEvents.map(e => ({ label: e, description: descriptions[e] })), { title: `${title} (1/3)`, placeHolder: vscode.l10n.t("When it runs") });
		if (!event) {
			return;
		}
		let matcher: string | undefined;
		if (toolEvents.has(event.label)) {
			matcher = await vscode.window.showInputBox({
				title: `${title} (2/3)`,
				prompt: vscode.l10n.t("Which tools it runs for, as a regular expression of tool names; empty for every tool"),
				placeHolder: 'write_file|replace',
				validateInput: value => {
					try {
						new RegExp(value);
						return undefined;
					} catch {
						return vscode.l10n.t("This is not a valid regular expression.");
					}
				},
			});
			if (matcher === undefined) {
				return;
			}
		}
		const command = await vscode.window.showInputBox({
			title: `${title} (3/3)`,
			prompt: vscode.l10n.t("The shell command to run. It gets the event as JSON on standard input."),
			placeHolder: 'npx prettier --write .',
			validateInput: value => value.trim() ? undefined : vscode.l10n.t("Enter a command."),
		});
		if (!command) {
			return;
		}
		const scope = await this.pickScope(title, tildify(this.personalSettings()), folder => path.join(path.basename(folder), '.gemini', 'settings.json'));
		if (!scope) {
			return;
		}
		const file = scope.folder ? path.join(scope.folder, '.gemini', 'settings.json') : this.personalSettings();
		if (await addHook(file, event.label as HookEvent, command.trim(), matcher?.trim() || undefined)) {
			this.offerRestart(vscode.l10n.t("Added a {0} hook. It runs in new agents.", event.label));
		} else {
			await this.cannotRewrite(file, '"hooks"');
		}
	}

	/** Switches a skill on or off in the settings file of its scope. */
	private async toggleSkill(file: string, name: string, enabled: boolean): Promise<void> {
		if (!await setSkillEnabled(file, name, enabled)) {
			await this.cannotRewrite(file, '"skills"');
			return;
		}
		if (enabled && file !== this.personalSettings()) {
			// The CLI merges the disabled lists, so a project skill the personal list switches off stays off until it leaves that list too.
			const personal = this.personalSettings();
			if (disabledSkills(await readSettingsFile(personal)).has(name.toLowerCase()) && !await setSkillEnabled(personal, name, true)) {
				await this.cannotRewrite(personal, '"skills"');
				return;
			}
		}
		this.host.forgetSkills();
		this.offerRestart(enabled
			? vscode.l10n.t("\"{0}\" is on for new agents.", name)
			: vscode.l10n.t("\"{0}\" is off for new agents.", name));
	}

	/**
	 * Signs in to a remote MCP server with the CLI's own /mcp auth, in a
	 * terminal: over ACP the CLI cannot open the browser flow, and it keeps the
	 * tokens where every agent reads them.
	 */
	private async signIn(name: string): Promise<void> {
		const view = await this.build();
		const server = view.servers.find(s => s.name === name);
		if (!server || server.transport === 'stdio' || !/^[\w.-]+$/.test(name)) {
			return;
		}
		void this.runInTerminal(vscode.l10n.t("Sign In to {0}", name), ['-i', `/mcp auth ${name}`],
			vscode.l10n.t("Finish signing in to \"{0}\" in your browser, then type /quit here. Restart the agent to use the server.", name));
	}

	private async setPreference(key: CliPreference, value: unknown): Promise<void> {
		const file = this.personalSettings();
		let written: boolean;
		if (key === 'keepChats') {
			if (typeof value !== 'string' || !isKeepChats(value)) {
				return;
			}
			written = await setCliPreference(file, key, value);
		} else if ((key === 'permanentApproval' || key === 'planRouting' || key === 'usageStatistics') && typeof value === 'boolean') {
			written = await setCliPreference(file, key, value);
		} else if (isCliTuningKey(key) && isCliTuning(key, value)) {
			written = await setCliPreference(file, key, value);
		} else {
			return;
		}
		if (!written) {
			await this.cannotRewrite(file, isCliTuningKey(key) ? `"${cliTunings()[key].path[0]}"` : key === 'keepChats' ? '"general"' : key === 'permanentApproval' ? '"security"' : key === 'planRouting' ? '"general"' : '"privacy"');
			return;
		}
		this.offerRestart(vscode.l10n.t("Saved to {0}. New agents use it.", tildify(file)));
	}

	/** Install runs the CLI's own installer in a terminal, where it shows its security warning and asks before installing. */
	private async installExtension(): Promise<void> {
		const source = await vscode.window.showInputBox({
			title: vscode.l10n.t("Install Gemini CLI Extension"),
			prompt: vscode.l10n.t("A GitHub repository URL or a local folder. Browse extensions at geminicli.com/extensions."),
			placeHolder: 'https://github.com/gemini-cli-extensions/security',
			validateInput: value => isExtensionSource(value) ? undefined : vscode.l10n.t("Enter a URL or a path, without spaces or quotes."),
		});
		if (source) {
			void this.runInTerminal(vscode.l10n.t("Install Extension"), ['extensions', 'install', source.trim()]);
		}
	}

	private async extensionAction(action: 'enable' | 'disable' | 'update' | 'uninstall', name: string): Promise<void> {
		if (!/^[\w.@-]+$/.test(name)) {
			return;
		}
		if (action === 'update' || action === 'uninstall') {
			// These can ask questions (consent, settings), which only a terminal can answer.
			void this.runInTerminal(action === 'update' ? vscode.l10n.t("Update Extension") : vscode.l10n.t("Uninstall Extension"), ['extensions', action, name]);
			return;
		}
		await this.service.ensureReady();
		const [reply] = await runCliCommands(this.service.runtime, getWorkspaceCwd(), [`/extensions ${action} ${name}`]);
		if (reply === undefined) {
			throw new Error(vscode.l10n.t("This Gemini CLI has no {0} command.", '/extensions'));
		}
		await this.refreshCli();
		this.offerRestart(reply.trim() || name);
	}

	private async runInTerminal(name: string, args: readonly string[], message = vscode.l10n.t("Answer the Gemini CLI's questions here. Settings updates when it finishes; restart the agent to use the change.")): Promise<void> {
		const command = await this.host.getAgentCommand({ subcommand: args });
		this.terminal?.dispose();
		this.terminal = vscode.window.createTerminal({
			name: vscode.l10n.t("Gemini: {0}", name),
			shellPath: command.shell ? 'cmd.exe' : command.command,
			shellArgs: command.shell ? ['/c', command.command, ...command.args] : [...command.args],
			env: command.env as Record<string, string>,
			cwd: getWorkspaceCwd(),
			message,
		});
		this.terminal.show();
	}

	/** Add Memory: a line in a GEMINI.md file, which every new agent reads. */
	private async addMemory(): Promise<void> {
		const text = await vscode.window.showInputBox({
			title: vscode.l10n.t("Add Memory"),
			prompt: vscode.l10n.t("Something Gemini should always remember, such as \"Use pnpm, not npm\""),
			validateInput: value => value.trim() ? undefined : vscode.l10n.t("Enter what to remember."),
		});
		if (!text) {
			return;
		}
		const personal = await readSettingsFile(this.personalSettings());
		const scope = await this.pickScope(vscode.l10n.t("Add Memory"), tildify(path.join(geminiDir(), plainFileName(rulesFileNames(personal)[0]))), folder => path.join(path.basename(folder), plainFileName(rulesFileNames(personal)[0])));
		if (!scope) {
			return;
		}
		const file = path.join(scope.folder ?? geminiDir(), plainFileName(rulesFileNames(personal)[0]));
		await appendMemory(file, text.trim());
		await this.refreshCli();
		this.offerRestart(vscode.l10n.t("Saved to {0}. New agents remember it.", tildify(file)));
	}

	private async cannotRewrite(file: string, needle: string): Promise<void> {
		void vscode.window.showWarningMessage(vscode.l10n.t("{0} isn't valid JSON, so GeminiCode won't rewrite it. Make the change under {1} yourself.", tildify(file), needle));
		await openAt(file, needle);
	}

	private offerRestart(message: string): void {
		const restart = vscode.l10n.t("Restart Agent");
		void vscode.window.showInformationMessage(message, restart).then(choice => {
			if (choice === restart) {
				void this.restartAgent();
			}
		});
	}

	private shell(): PageShell {
		const strings = settingsPageStrings();
		return { script: 'settings.js', styles: [], title: strings.title, bodyClass: 'settings-page setup-page', mainClass: 'settings', strings, tabs: agentSetupTabs('loads'), tabsLabel: agentSetupTabsLabel() };
	}
}

/** The page's words, which the page reads from its script tag; exported so the page's tests run with the strings the app ships. @public: the page tests read it by name (`hostExport`). */
export function settingsPageStrings(): SettingsPageStrings {
	const tabs = agentSetupTabs('loads');
	return {
		contextTitle: vscode.l10n.t("Context per model call"),
		contextHint: vscode.l10n.t("What every model call sends before your prompt in {0}. A large context makes every step of an agent slower and uses more of your quota."),
		measure: vscode.l10n.t("Measure"),
		measureAgain: vscode.l10n.t("Measure Again"),
		measuring: vscode.l10n.t("Measuring\u2026"),
		contextFolder: vscode.l10n.t("Folder"),
		contextNone: vscode.l10n.t("Not measured yet."),
		contextTotal: vscode.l10n.t("{0} tokens in every model call"),
		characters: vscode.l10n.t("{0} characters"),
		title: vscode.l10n.t("Settings"),
		subtitle: vscode.l10n.t("Every GeminiCode setting, and what every Gemini agent loads when it starts, shared with the gemini command in your terminal. Changes to what agents load apply to new agents."),
		restart: vscode.l10n.t("Restart Agent"),
		servers: vscode.l10n.t("MCP servers"),
		serversHint: vscode.l10n.t("Tools agents can use, such as GitHub, a database or your docs. A project's servers load once you trust its folder."),
		addServer: vscode.l10n.t("Add Server"),
		connections: vscode.l10n.t("Connections"),
		noServers: vscode.l10n.t("No MCP servers yet."),
		edit: vscode.l10n.t("Edit in Settings"),
		enable: vscode.l10n.t("Use this server"),
		failed: vscode.l10n.t("Failed to start: {0}"),
		skills: vscode.l10n.t("Skills"),
		skillsHint: vscode.l10n.t("Know-how Gemini loads when a task calls for it, such as how to cut a release. Pick one from the / menu to use it now."),
		newSkill: vscode.l10n.t("New Skill"),
		noSkills: vscode.l10n.t("No skills yet."),
		subagents: vscode.l10n.t("Subagents"),
		subagentsHint: vscode.l10n.t("Helpers an agent can hand part of a task to, each with its own instructions and tools. Pick one from the @ menu to use it now."),
		newSubagent: vscode.l10n.t("New Subagent"),
		noSubagents: vscode.l10n.t("No subagents yet."),
		enableSubagent: vscode.l10n.t("Use this subagent"),
		needsApproval: vscode.l10n.t("Needs approval"),
		approvalHint: vscode.l10n.t("This project's file is new or has changed. Agents do not load it until you approve it."),
		approve: vscode.l10n.t("Approve"),
		hooks: vscode.l10n.t("Hooks"),
		hooksHint: vscode.l10n.t("Commands the CLI runs at set points, such as a formatter after every edit. A project's hooks run once you trust its folder."),
		addHook: vscode.l10n.t("Add Hook"),
		noHooks: vscode.l10n.t("No hooks yet."),
		hookMatcher: vscode.l10n.t("for {0}"),
		enableHook: vscode.l10n.t("Run this hook"),
		extensions: vscode.l10n.t("Extensions"),
		extensionsHint: vscode.l10n.t("Gemini CLI extensions bundle commands, MCP servers, skills and rules. Installing one runs the CLI's installer in a terminal."),
		installExtension: vscode.l10n.t("Install"),
		noExtensions: vscode.l10n.t("No extensions installed."),
		enableExtension: vscode.l10n.t("Use this extension"),
		updateExtension: vscode.l10n.t("Update"),
		uninstallExtension: vscode.l10n.t("Uninstall\u2026"),
		memory: vscode.l10n.t("Memory"),
		memoryHint: vscode.l10n.t("The GEMINI.md files the CLI loads for this folder, from your home folder down to subfolders and extensions."),
		addMemory: vscode.l10n.t("Add Memory"),
		refresh: vscode.l10n.t("Refresh"),
		noMemory: vscode.l10n.t("No GEMINI.md files in use."),
		loading: vscode.l10n.t("Asking the Gemini CLI..."),
		rules: vscode.l10n.t("Rules"),
		rulesHint: vscode.l10n.t("Instructions every agent follows, such as how to build, test and write code here."),
		open: vscode.l10n.t("Open"),
		create: vscode.l10n.t("Create"),
		missing: vscode.l10n.t("Not created yet"),
		enableSkill: vscode.l10n.t("Use this skill"),
		signIn: vscode.l10n.t("Sign In"),
		preferences: vscode.l10n.t("Gemini CLI"),
		preferencesHint: vscode.l10n.t("Your own settings in {0}. A project's .gemini/settings.json can override them."),
		permanentApproval: vscode.l10n.t("Allow for all future sessions"),
		permanentApprovalHint: vscode.l10n.t("Permission prompts offer to allow a tool or command from now on, so trusted commands such as npm test stop asking in every new chat."),
		planRouting: vscode.l10n.t("Plan with Pro, build with Flash"),
		planRoutingHint: vscode.l10n.t("In Plan mode, the model on Auto plans with Pro and carries out the plan with Flash. Turn off to keep one model throughout."),
		usageStatistics: vscode.l10n.t("Send usage statistics"),
		usageStatisticsHint: vscode.l10n.t("The Gemini CLI sends anonymous usage statistics to Google to improve it."),
		keepChats: vscode.l10n.t("Keep saved chats for"),
		keepChatsHint: vscode.l10n.t("The Gemini CLI deletes saved chats older than this, so they no longer show under Restore Session."),
		trust: vscode.l10n.t("Trusted Folders"),
		trustHint: vscode.l10n.t("Where the Gemini CLI loads a folder's own settings, hooks and MCP servers. Shared with the terminal."),
		trustFolder: vscode.l10n.t("Trust Folder\u2026"),
		trustParent: vscode.l10n.t("Trust a Parent Folder\u2026"),
		neverTrust: vscode.l10n.t("Never Trust a Folder\u2026"),
		removeTrust: vscode.l10n.t("Remove"),
		noTrust: vscode.l10n.t("No trusted folders yet."),
		search: vscode.l10n.t("Search settings"),
		noMatches: vscode.l10n.t("No settings match \"{0}\"."),
		sideIndex: vscode.l10n.t("Settings sections"),
		loads: vscode.l10n.t("What agents load"),
		otherPages: tabs.filter(tab => tab.id !== 'loads').map(tab => ({ id: tab.id, label: tab.label })),
		savedInWorkspace: vscode.l10n.t("Saved for this workspace"),
		reset: vscode.l10n.t("Reset to Default"),
		advanced: vscode.l10n.t("Advanced"),
		deprecated: vscode.l10n.t("Deprecated"),
		addEntry: vscode.l10n.t("Add"),
		removeEntry: vscode.l10n.t("Remove"),
		entryPlaceholder: vscode.l10n.t("New entry"),
		invalidJson: vscode.l10n.t("Not valid JSON; the last valid value is kept."),
		numberBetween: vscode.l10n.t("Enter a whole number from {0} to {1}."),
		numberAtLeast: vscode.l10n.t("Enter a whole number, {0} or more."),
		numberAtMost: vscode.l10n.t("Enter a whole number, {0} or less."),
		numberAny: vscode.l10n.t("Enter a number."),
		restartsAgent: vscode.l10n.t("Restarts the agent"),
		more: vscode.l10n.t("More Actions"),
		copySettingId: vscode.l10n.t("Copy Setting ID"),
		showAdvanced: vscode.l10n.t("Show {0} Advanced Settings"),
		showAdvancedOne: vscode.l10n.t("Show 1 Advanced Setting"),
		hideAdvanced: vscode.l10n.t("Hide Advanced Settings"),
	};
}

/** The Gemini CLI settings Reset puts back to the CLI's own default: every one the page offers. */
const resettablePreferences: readonly Exclude<CliPreference, 'defaultApprovalMode'>[] = ['permanentApproval', 'planRouting', 'usageStatistics', 'keepChats', ...Object.keys(cliTunings()) as CliTuningKey[]];

/**
 * The page's own words for the settings, and the controls that fit a few of
 * them better than their type does: a label per setting in place of one made
 * from its key, a picker where a text box wanted magic words or a number had
 * the same few choices as another page, and a field per property where an
 * object was edited as JSON. @public: the page tests read it by name
 * (`hostExport`), to check that every setting has a label.
 */
export function settingWording(): Readonly<Record<string, SettingPresentation>> {
	const custom: SettingChoice = { value: null, label: vscode.l10n.t("Custom model\u2026"), ask: true };
	const days = (count: number): SettingChoice => ({ value: count, label: count ? vscode.l10n.t("{0} days", count) : vscode.l10n.t("Forever") });
	const labels: Readonly<Record<string, string>> = {
		'gemini.projectId': vscode.l10n.t("Google Cloud project"),
		'gemini.cli.checkForUpdates': vscode.l10n.t("Check for Gemini CLI updates"),
		'gemini.app.checkForUpdates': vscode.l10n.t("Check for GeminiCode updates"),
		'gemini.cliPath': vscode.l10n.t("Gemini CLI path"),
		'gemini.cli.version': vscode.l10n.t("Gemini CLI version"),
		'gemini.cli.registry': vscode.l10n.t("npm registry for the Gemini CLI"),
		'gemini.agents.startEarly': vscode.l10n.t("Start the Gemini CLI when GeminiCode opens"),
		'gemini.agents.defaultMode': vscode.l10n.t("Approval mode for new agents"),
		'gemini.agents.ownBranch': vscode.l10n.t("Start each agent on its own branch"),
		'gemini.agents.branchDefaults': vscode.l10n.t("Defaults for agents on a branch"),
		'gemini.agents.worktreeSetup': vscode.l10n.t("Setup command for an agent's copy"),
		'gemini.agents.idleCopyDays': vscode.l10n.t("Days before an unused copy is listed"),
		'gemini.agents.allWorkspaceFolders': vscode.l10n.t("Let agents use every folder of the window"),
		'gemini.projects.enabled': vscode.l10n.t("Projects"),
		'gemini.projects.maxRunningThreads': vscode.l10n.t("Threads at once"),
		'gemini.verify.maxRounds': vscode.l10n.t("Rounds of failed checks sent back"),
		'gemini.debugMode.enabled': vscode.l10n.t("Debug mode"),
		'gemini.approval.allowAutoEdit': vscode.l10n.t("Allow Auto Edit mode"),
		'gemini.approval.allowYolo': vscode.l10n.t("Allow YOLO mode"),
		'gemini.tools.allowShell': vscode.l10n.t("Let agents run shell commands"),
		'gemini.tools.denyEnvironmentCommands': vscode.l10n.t("Block commands that print the environment"),
		'gemini.mcp.allowedServers': vscode.l10n.t("Allowed MCP servers"),
		'gemini.chat.sendWith': vscode.l10n.t("Send a message with"),
		'gemini.chat.foldFinishedWork': vscode.l10n.t("Fold finished work"),
		'gemini.chat.runCommands': vscode.l10n.t("Run on shell blocks"),
		'gemini.chat.reactions.enabled': vscode.l10n.t("Emoji reactions"),
		'gemini.chat.reactions.meanings': vscode.l10n.t("What reactions mean"),
		'gemini.inlineEdit.enabled': vscode.l10n.t("Quick requests"),
		'gemini.inlineEdit.model': vscode.l10n.t("Model for quick requests"),
		'gemini.notifications': vscode.l10n.t("Notifications"),
		'gemini.keepAwake': vscode.l10n.t("Keep the Mac awake while agents work"),
		'gemini.home.openOnStartup': vscode.l10n.t("Open Home on startup"),
		'gemini.layout.showAgentsInNewWorkspaces': vscode.l10n.t("Show the Agents pane in new workspaces"),
		'gemini.usageMeter.enabled': vscode.l10n.t("Usage meter"),
		'gemini.browser.enabled': vscode.l10n.t("Let agents use the browser"),
		'gemini.browser.allowOtherSites': vscode.l10n.t("Let agents open other sites"),
		'gemini.browser.keepSignIns': vscode.l10n.t("Keep agents' sign-ins"),
		'gemini.browser.allowedOrigins': vscode.l10n.t("Allowed sites"),
		'gemini.index.enabled': vscode.l10n.t("Workspace index"),
		'gemini.index.buildOn': vscode.l10n.t("Build the index"),
		'gemini.index.include': vscode.l10n.t("Also index"),
		'gemini.index.exclude': vscode.l10n.t("Leave out of the index"),
		'gemini.index.maxFileSizeKb': vscode.l10n.t("Largest file to index (KB)"),
		'gemini.docs.enabled': vscode.l10n.t("Documentation from the web"),
		'gemini.docs.allowedDomains': vscode.l10n.t("Allowed documentation sites"),
		'gemini.team.openMergeRequestsIn': vscode.l10n.t("Open merge requests in"),
		'gemini.team.runTeamServers': vscode.l10n.t("Run the tools' own MCP servers"),
		'gemini.figma.viewports': vscode.l10n.t("Figma screen sizes"),
		'gemini.audit.keepDays': vscode.l10n.t("Keep the audit log for"),
		'gemini.developer.showTools': vscode.l10n.t("Show developer tools"),
	};
	const controls: Readonly<Record<string, SettingPresentation>> = {
		// Not set, the Gemini CLI's own default applies, which is not this setting's default: a choice of its own, worded with the view.
		'gemini.agents.defaultMode': { unsetLabel: '' },
		// `latestFlash` and `sameAsChat` are words to pick, not to type; any other value is a model's name.
		'gemini.inlineEdit.model': {
			control: 'picker', otherLabel: '{0}',
			choices: [{ value: 'latestFlash', label: vscode.l10n.t("Newest Flash") }, { value: 'sameAsChat', label: vscode.l10n.t("Same as the chat") }, custom],
		},
		'gemini.agents.branchDefaults': {
			control: 'fields',
			fields: [
				{ name: 'prefix', label: vscode.l10n.t("Branch prefix"), control: 'text', placeholder: defaultBranchPrefix },
				{ name: 'model', label: vscode.l10n.t("Model"), control: 'picker', choices: [{ value: '', label: vscode.l10n.t("The default model") }, custom] },
				{ name: 'planFirst', label: vscode.l10n.t("Plan first"), control: 'toggle' },
			],
		},
		// The choices Storage & Audit offers for the same setting.
		'gemini.audit.keepDays': { control: 'picker', otherLabel: vscode.l10n.t("{0} days"), choices: [7, 30, 90, 365, 0].map(days) },
	};
	return Object.fromEntries(Object.keys({ ...labels, ...controls }).map(key => [key, { ...controls[key], ...labels[key] ? { label: labels[key] } : {} }]));
}

/** Why the CLI would not load a subagent's file. */
function subagentProblem(problem: NonNullable<Subagent['problem']>): string {
	switch (problem.kind) {
		case 'frontmatter': return vscode.l10n.t("Not loaded: the file does not start with front matter between \"---\" lines.");
		case 'name': return vscode.l10n.t("Not loaded: the name must be lowercase letters, numbers, dashes or underscores.");
		case 'description': return vscode.l10n.t("Not loaded: the file has no description.");
		case 'key': return vscode.l10n.t("Not loaded: the CLI does not know the \"{0}\" key.", problem.key);
	}
}

function trustRowView(row: TrustRow): TrustRowView {
	const base = { folder: tildify(row.folder), ...row.rule ? { rule: row.rule } : {} };
	switch (row.kind) {
		case 'trusted':
			return { ...base, status: vscode.l10n.t("Trusted"), tone: 'ok', ...row.worktrees ? { detail: vscode.l10n.t("and its agents' branches in {0}", tildify(path.dirname(row.worktrees))) } : {} };
		case 'branches':
			return { ...base, status: vscode.l10n.t("Trusted"), tone: 'ok', detail: vscode.l10n.t("Agents' branches of {0}", path.basename(row.folder)) };
		case 'subfolders': {
			const names = (row.repositories ?? []).join(', ');
			const detail = !names ? vscode.l10n.t("and everything in it")
				: row.more ? vscode.l10n.t("and everything in it: {0} and {1} more", names, row.more)
					: vscode.l10n.t("and everything in it: {0}", names);
			return { ...base, status: vscode.l10n.t("Trusted, with subfolders"), tone: 'ok', detail };
		}
		case 'never':
			return { ...base, status: vscode.l10n.t("Never trust"), tone: 'warn' };
		case 'ownTrusted':
			return { ...base, status: vscode.l10n.t("Trusted by GeminiCode"), tone: 'muted', detail: vscode.l10n.t("GeminiCode's project coordinators; no repository code") };
		case 'ownNever':
			return { ...base, status: vscode.l10n.t("Never trusted"), tone: 'warn', detail: vscode.l10n.t("Merge request checkouts: other people's code, so their hooks and MCP servers never run") };
	}
}

const extensionActions: ReadonlySet<string> = new Set(['enable', 'disable', 'update', 'uninstall']);

/** Whether a webview message names an extension action the page offers. */
function isExtensionAction(action: unknown): action is 'enable' | 'disable' | 'update' | 'uninstall' {
	return typeof action === 'string' && extensionActions.has(action);
}

/** A list the CLI cannot report because it has no such command. */
function notOffered<T>(command: string): CliReport<T> {
	return { state: 'unavailable', message: vscode.l10n.t("This Gemini CLI has no {0} command.", command) };
}

function extensionView(extension: CliExtension): ExtensionView {
	const parts = [
		extension.mcpServers.length === 1 ? vscode.l10n.t("1 MCP server") : extension.mcpServers.length ? vscode.l10n.t("{0} MCP servers", extension.mcpServers.length) : '',
		extension.skills === 1 ? vscode.l10n.t("1 skill") : extension.skills ? vscode.l10n.t("{0} skills", extension.skills) : '',
		extension.contextFiles.length ? vscode.l10n.t("rules") : '',
		extension.hooks ? vscode.l10n.t("hooks") : '',
	].filter(Boolean);
	return {
		name: extension.name,
		version: extension.version,
		active: extension.active,
		...(extension.source ? { source: extension.kind === 'local' || extension.kind === 'link' ? tildify(extension.source) : extension.source } : {}),
		detail: parts.join(' · '),
	};
}

async function memoryView(file: string): Promise<MemoryFileView> {
	const text = await fs.readFile(file, 'utf8').catch(() => undefined);
	const preview = text === undefined ? undefined : firstLine(text);
	const characters = text === undefined ? 0 : text.length + await importedCharacters(file, text, new Set([file]));
	return { path: file, display: tildify(file), ...(preview ? { preview } : {}), ...characters ? { characters } : {} };
}

/** The size of the files a context file imports with `@path` lines, and theirs in turn, as the CLI expands them. */
async function importedCharacters(file: string, text: string, seen: Set<string>): Promise<number> {
	let total = 0;
	for (const match of text.matchAll(/^@(\S+)\s*$/gm)) {
		const imported = path.resolve(path.dirname(file), match[1]);
		if (seen.has(imported) || seen.size > 50) {
			continue;
		}
		seen.add(imported);
		const content = await fs.readFile(imported, 'utf8').catch(() => undefined);
		if (content !== undefined) {
			total += content.length + await importedCharacters(imported, content, seen);
		}
	}
	return total;
}

/** "2 hours ago", for when the context cost was measured. */
function relativeAgo(at: number): string {
	const minutes = Math.floor((Date.now() - at) / 60_000);
	if (minutes < 1) {
		return vscode.l10n.t("just now");
	}
	if (minutes < 60) {
		return minutes === 1 ? vscode.l10n.t("1 minute ago") : vscode.l10n.t("{0} minutes ago", minutes);
	}
	const hours = Math.floor(minutes / 60);
	if (hours < 24) {
		return hours === 1 ? vscode.l10n.t("1 hour ago") : vscode.l10n.t("{0} hours ago", hours);
	}
	const days = Math.floor(hours / 24);
	return days === 1 ? vscode.l10n.t("yesterday") : vscode.l10n.t("{0} days ago", days);
}

function firstLine(text: string): string | undefined {
	return text.split('\n').map(line => line.replace(/^#+\s*/, '').trim()).find(Boolean)?.slice(0, 120);
}

async function rulesView(label: string, file: string, display: string): Promise<RulesFileView> {
	try {
		const preview = firstLine(await fs.readFile(file, 'utf8'));
		return { label, display, path: file, exists: true, ...(preview ? { preview } : {}) };
	} catch {
		return { label, display, path: file, exists: false };
	}
}

/** Opens a file, with the cursor on the first `needle` when given. */
async function openAt(file: string, needle?: string): Promise<void> {
	const document = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
	const offset = needle ? document.getText().indexOf(needle) : -1;
	const position = offset >= 0 ? document.positionAt(offset) : new vscode.Position(0, 0);
	await vscode.window.showTextDocument(document, { selection: new vscode.Range(position, position) });
}

/** A rules file name from settings, which may come from the repository: never a path that leaves its folder. */
function plainFileName(name: string): string {
	return name && path.basename(name) === name && name !== '..' && name !== '.' ? name : 'GEMINI.md';
}

/** The CLI's tuning numbers as rows of the page: each with its words, the choices, and the value in the user's settings (shown too when set by hand). */
function tuningRows(preferences: Record<CliTuningKey, number>): PreferencesView['tuning'] {
	const words: Record<CliTuningKey, { label: string; hint: string; show: (value: number) => string }> = {
		requestTimeoutMs: {
			label: vscode.l10n.t("Wait for the model to start answering"),
			hint: vscode.l10n.t("How long the Gemini CLI waits before it gives up on a request and tries again. Raise it when long-thinking requests time out."),
			show: value => vscode.l10n.t("{0} s", Math.round(value / 1000)),
		},
		compressionThreshold: {
			label: vscode.l10n.t("Compress the chat at"),
			hint: vscode.l10n.t("The share of the model's context window at which the Gemini CLI summarises the chat so far. Lower compresses sooner and sends less with each request."),
			show: value => vscode.l10n.t("{0}% of the context", Math.round(value * 100)),
		},
		maxAttempts: {
			label: vscode.l10n.t("Tries for each request"),
			hint: vscode.l10n.t("How many times the Gemini CLI tries a request to the model before the turn fails."),
			show: value => String(value),
		},
		toolOutputChars: {
			label: vscode.l10n.t("Most of one tool result the model reads"),
			hint: vscode.l10n.t("A longer result is saved to a file, and the model gets its start and end with the file's path."),
			show: value => vscode.l10n.t("{0} characters", value.toLocaleString('en-US')),
		},
	};
	return (Object.keys(words) as CliTuningKey[]).map(key => {
		const tuning = cliTunings()[key];
		const current = preferences[key];
		const values = tuning.choices.includes(current) ? tuning.choices : [...tuning.choices, current].sort((a, b) => a - b);
		return {
			key, label: words[key].label, hint: words[key].hint, current: String(current),
			choices: values.map(value => ({ value: String(value), label: value === tuning.fallback ? vscode.l10n.t("{0} (the CLI's default)", words[key].show(value)) : words[key].show(value) })),
		};
	});
}
