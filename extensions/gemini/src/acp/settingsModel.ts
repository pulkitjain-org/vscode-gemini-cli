/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The Settings page's model, built from the extension's own contributed
// configuration (package.json), so the page lists every setting and never
// drifts from it: its sections in order, each setting with the control that
// edits it, and what is advanced or deprecated. The page's own words and
// better-fitting controls are laid over it (`SettingPresentation`), and its
// search, its "Show advanced" lines and the links into it are worked out here.

export interface ContributedSetting {
	readonly type?: string | readonly string[];
	readonly default?: unknown;
	readonly enum?: readonly unknown[];
	readonly enumDescriptions?: readonly string[];
	/** The choices' names, when they are not the values themselves. */
	readonly enumItemLabels?: readonly string[];
	readonly description?: string;
	readonly markdownDescription?: string;
	readonly deprecationMessage?: string;
	readonly markdownDeprecationMessage?: string;
	readonly tags?: readonly string[];
	readonly scope?: string;
	readonly minimum?: number;
	readonly maximum?: number;
}

export interface ContributedSection {
	readonly title: string;
	readonly order?: number;
	readonly properties: Readonly<Record<string, ContributedSetting>>;
}

/** `fields` is an object setting drawn as a control per property. */
export type SettingControl = 'toggle' | 'picker' | 'number' | 'text' | 'list' | 'json' | 'fields';

export interface SettingChoice {
	readonly value: unknown;
	readonly label: string;
	readonly help?: string;
	/** Picking it asks for a value to type, such as a model's name, instead of setting one. */
	readonly ask?: true;
}

/** One property of an object setting, with a control of its own. */
export interface SettingField {
	readonly name: string;
	readonly label: string;
	readonly control: 'toggle' | 'text' | 'picker';
	readonly choices?: readonly SettingChoice[];
	readonly placeholder?: string;
}

/**
 * What the page shows for a setting in place of what its contribution alone
 * gives: a written label, and a control that fits it better than its type
 * does. The value is still checked against the contribution.
 */
export interface SettingPresentation {
	readonly label?: string;
	readonly control?: 'picker' | 'fields';
	readonly choices?: readonly SettingChoice[];
	readonly fields?: readonly SettingField[];
	/** The label of a first choice that stands for no entry at all, where that differs from the default's. */
	readonly unsetLabel?: string;
	/** The label of a value in effect that is none of the choices; `{0}` is the value. */
	readonly otherLabel?: string;
}

export interface SettingRow {
	/** The full key, `gemini.agents.ownBranch`. */
	readonly key: string;
	/** The written label, else the key's last part as words: "Own branch". */
	readonly label: string;
	/** The description, with Markdown's code marks left as they are. */
	readonly help: string;
	readonly control: SettingControl;
	readonly default: unknown;
	readonly choices?: readonly SettingChoice[];
	readonly fields?: readonly SettingField[];
	/** The control the contribution's type calls for, when the page shows another: what a new value is checked as. */
	readonly stored?: SettingControl;
	/** The first choice, whose value is null, clears the setting; any other is written even when it is the default. */
	readonly unset?: true;
	readonly otherLabel?: string;
	readonly minimum?: number;
	readonly maximum?: number;
	/** `machine`, `window`, `resource` or `application`; window when unsaid. */
	readonly scope: string;
	/** Hidden until searched for or until its section's "Show advanced" is pressed. */
	readonly advanced: boolean;
	/** Changing it restarts the agent (the `restartsAgent` tag). */
	readonly restarts?: true;
	/** Read for a release more, under its message; hidden unless searched for. */
	readonly deprecated?: string;
}

export interface SettingSection {
	/** The section's title key or text as contributed, `%section.agents%` or "Agents". */
	readonly title: string;
	readonly order: number;
	readonly settings: readonly SettingRow[];
}

/** The key's last part as words: `ownBranch` -> "Own branch", `maxRunningThreads` -> "Max running threads", `cli.version` -> "Cli version". */
export function settingLabel(key: string): string {
	const parts = key.replace(/^gemini\./, '').split('.');
	const words = (parts.length > 2 ? parts.slice(1) : parts.slice(-1)).join(' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();
	return words.charAt(0).toUpperCase() + words.slice(1);
}

export function settingControl(setting: ContributedSetting): SettingControl {
	if (setting.enum?.length) {
		return 'picker';
	}
	const types = Array.isArray(setting.type) ? setting.type : [setting.type];
	if (types.includes('boolean')) {
		return 'toggle';
	}
	if (types.includes('number') || types.includes('integer')) {
		return 'number';
	}
	if (types.includes('array')) {
		return 'list';
	}
	if (types.includes('object')) {
		return 'json';
	}
	return 'text';
}

function row(key: string, setting: ContributedSetting, written: SettingPresentation = {}): SettingRow {
	const deprecated = setting.deprecationMessage ?? setting.markdownDeprecationMessage;
	const control = settingControl(setting);
	const contributed: readonly SettingChoice[] | undefined = setting.enum?.length ? setting.enum.map((value, i) => ({ value, label: setting.enumItemLabels?.[i] ?? String(value), ...setting.enumDescriptions?.[i] ? { help: setting.enumDescriptions[i] } : {} })) : undefined;
	const choices = written.choices ?? contributed;
	return {
		key,
		label: written.label ?? settingLabel(key),
		help: setting.markdownDescription ?? setting.description ?? '',
		control: written.control ?? control,
		...written.control && written.control !== control ? { stored: control } : {},
		default: setting.default,
		...choices ? { choices: written.unsetLabel === undefined ? choices : [{ value: null, label: written.unsetLabel }, ...choices] } : {},
		...written.unsetLabel !== undefined ? { unset: true as const } : {},
		...written.fields ? { fields: written.fields } : {},
		...written.otherLabel !== undefined ? { otherLabel: written.otherLabel } : {},
		...setting.minimum !== undefined ? { minimum: setting.minimum } : {},
		...setting.maximum !== undefined ? { maximum: setting.maximum } : {},
		scope: setting.scope ?? 'window',
		advanced: !!setting.tags?.includes('advanced'),
		...setting.tags?.includes('restartsAgent') ? { restarts: true as const } : {},
		...deprecated ? { deprecated } : {},
	};
}

/** The sections in their contributed order, each setting in its contributed order, with what `written` says of a setting laid over its contribution. */
export function settingSections(configuration: readonly ContributedSection[], written: Readonly<Record<string, SettingPresentation>> = {}): SettingSection[] {
	const sections = configuration
		.map((section, index) => ({ title: section.title, order: section.order ?? index, settings: Object.entries(section.properties).map(([key, setting]) => row(key, setting, written[key])) }))
		.sort((a, b) => a.order - b.order);
	// Two settings with the same label (gemini.cli.checkForUpdates, gemini.app.checkForUpdates) are named by their group too.
	const counts = new Map<string, number>();
	for (const setting of sections.flatMap(section => section.settings)) {
		counts.set(setting.label, (counts.get(setting.label) ?? 0) + 1);
	}
	return sections.map(section => ({ ...section, settings: section.settings.map(setting => (counts.get(setting.label) ?? 0) > 1 && !written[setting.key]?.label ? { ...setting, label: groupedLabel(setting.key) } : setting) }));
}

/** Words in a key that are written in capitals. */
const acronyms: Readonly<Record<string, string>> = { cli: 'CLI', mcp: 'MCP', app: 'GeminiCode' };

/** A setting's label with its group in front: `gemini.cli.checkForUpdates` -> "CLI: Check for updates". */
function groupedLabel(key: string): string {
	const [group] = key.replace(/^gemini\./, '').split('.');
	return `${acronyms[group] ?? group.charAt(0).toUpperCase() + group.slice(1)}: ${settingLabel(key)}`;
}

/** What a search reads of a setting: the model's rows and the page's views both have it. */
export type SearchableSetting = Pick<SettingRow, 'key' | 'label' | 'help' | 'choices' | 'advanced' | 'deprecated'>;

/**
 * Where the sections the page builds itself, Gemini CLI and What agents
 * load, sit among the contributed ones: package.json leaves orders 9 and 10
 * free for them, so a contributed section ordered above this comes after them.
 */
export const ownSectionsOrder = 9;

/** A search's words: every one must be found. */
function searchWords(query: string): string[] {
	return query.toLowerCase().split(/\s+/).filter(Boolean);
}

/**
 * The sections with only the settings `query` matches, by key, label, help
 * or a choice. An empty query shows every section without its deprecated
 * settings, and without its advanced ones unless its id is in `expanded`
 * ("Show advanced" was pressed); a section with nothing but advanced
 * settings stays, empty, so that line has somewhere to show. With a query,
 * sections left empty are left out.
 */
export function filterSettings<S extends { readonly id?: string; readonly settings: readonly SearchableSetting[] }>(sections: readonly S[], query: string, expanded: ReadonlySet<string> = new Set()): S[] {
	const words = searchWords(query);
	if (!words.length) {
		return sections
			.map(section => ({ ...section, settings: section.settings.filter(setting => !setting.deprecated && (!setting.advanced || (section.id !== undefined && expanded.has(section.id)))) }))
			.filter((section, i) => section.settings.length || advancedCount(sections[i]));
	}
	const matches = (setting: SearchableSetting) => {
		const text = [setting.key, setting.label, setting.help, ...(setting.choices ?? []).map(c => c.label)].join(' ').toLowerCase();
		return words.every(word => text.includes(word));
	};
	return sections.map(section => ({ ...section, settings: section.settings.filter(matches) })).filter(section => section.settings.length);
}

/** How many settings a section's "Show advanced" line stands for: deprecated ones wait for a search. */
export function advancedCount(section: { readonly settings: readonly Pick<SettingRow, 'advanced' | 'deprecated'>[] }): number {
	return section.settings.filter(setting => setting.advanced && !setting.deprecated).length;
}

/** A section the page builds itself, such as MCP servers, as a search reads it: its title, its hint and each row's words. */
export interface SearchableSection {
	readonly title: string;
	readonly hint: string;
	readonly rows: readonly string[];
}

/**
 * Which of the page's own sections `query` shows, and which of their rows:
 * a row shows when every word is in it or in its section's title or hint, so
 * a title that matches shows the whole section, and "mcp jira" the one
 * server. An empty query shows everything.
 */
export function filterSections(sections: readonly SearchableSection[], query: string): { readonly shown: boolean; readonly rows: readonly boolean[] }[] {
	const words = searchWords(query);
	return sections.map(section => {
		const heading = `${section.title} ${section.hint}`.toLowerCase();
		const left = words.filter(word => !heading.includes(word));
		const rows = section.rows.map(row => left.every(word => row.toLowerCase().includes(word)));
		return { shown: !left.length || rows.includes(true), rows };
	});
}

/**
 * Where a link into the page lands: a setting, named by its key with or
 * without `gemini.`, in its section, or a section by its id (`others` are
 * the ids of the sections the page builds itself). Undefined when the page
 * has neither.
 */
export function revealTarget(sections: readonly { readonly id: string; readonly settings: readonly Pick<SettingRow, 'key'>[] }[], target: string, others: readonly string[] = []): { readonly section: string; readonly key?: string } | undefined {
	const wanted = target.trim();
	for (const section of sections) {
		const setting = section.settings.find(each => each.key === wanted || each.key === `gemini.${wanted}`);
		if (setting) {
			return { section: section.id, key: setting.key };
		}
	}
	return sections.some(section => section.id === wanted) || others.includes(wanted) ? { section: wanted } : undefined;
}

/**
 * The choices a picker shows for the value in effect: a value that is none
 * of them, set by hand or typed after "Custom", is listed too, before the
 * choice that asks, so the picker never shows blank. Only for a setting
 * with an `otherLabel`; an enum's own choices are all it may hold.
 */
export function choicesFor(setting: Pick<SettingRow, 'choices' | 'otherLabel'>, value: unknown): readonly SettingChoice[] | undefined {
	const choices = setting.choices;
	if (!choices || setting.otherLabel === undefined || value === undefined || value === null || value === '' || choices.some(choice => !choice.ask && sameValue(choice.value, value))) {
		return choices;
	}
	const other: SettingChoice = { value, label: setting.otherLabel.replace('{0}', String(value)) };
	const ask = choices.findIndex(choice => choice.ask);
	return ask < 0 ? [...choices, other] : [...choices.slice(0, ask), other, ...choices.slice(ask)];
}

/**
 * Why a number field's text cannot be saved, as the bounds to name in the
 * note under it: `between`, `atLeast`, `atMost`, or `number` when there are
 * none. Undefined when the text is a number within them.
 */
export function numberProblem(setting: Pick<SettingRow, 'minimum' | 'maximum'>, text: string): 'between' | 'atLeast' | 'atMost' | 'number' | undefined {
	const number = Number(text);
	const { minimum, maximum } = setting;
	if (text.trim() && Number.isFinite(number) && (minimum === undefined || number >= minimum) && (maximum === undefined || number <= maximum)) {
		return undefined;
	}
	return minimum !== undefined && maximum !== undefined ? 'between' : minimum !== undefined ? 'atLeast' : maximum !== undefined ? 'atMost' : 'number';
}

/** `text` with each `%key%` replaced by the string package.nls.json gives it; an unknown key stays as written. */
export function resolveNls(text: string, strings: Readonly<Record<string, string>>): string {
	return text.replace(/%([\w.-]+)%/g, (match, key: string) => strings[key] ?? match);
}

/** A section's title for the page: resolved, without the "Gemini: " every contributed title starts with. */
export function sectionTitle(title: string, strings: Readonly<Record<string, string>>): string {
	return resolveNls(title, strings).replace(/^Gemini:\s*/, '');
}

/** A section's id for anchors: `%configuration.accountTitle%` -> `account`, "Team Tools" -> `team-tools`. */
export function sectionId(title: string): string {
	const key = /^%([\w.-]+)%$/.exec(title)?.[1];
	const base = key ? key.replace(/^configuration\./, '').replace(/Title$/, '') : title;
	return base.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'section';
}

/** A piece of a setting's help: plain text, or code to show as such. */
export interface HelpSegment {
	readonly text: string;
	readonly code?: true;
}

/**
 * A description's Markdown as the page shows it: `code` and `#gemini.key#`
 * references as code, links as their text, emphasis as plain words.
 */
export function helpSegments(help: string): HelpSegment[] {
	const segments: HelpSegment[] = [];
	const plain = (text: string) => {
		const words = text.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\*\*([^*]+)\*\*/g, '$1').replace(/(^|\s)_([^_]+)_(?=\s|$|[.,;:])/g, '$1$2');
		if (words) {
			segments.push({ text: words });
		}
	};
	const pattern = /`([^`]+)`|#(gemini\.[\w.]+)#/g;
	let last = 0;
	for (const match of help.matchAll(pattern)) {
		plain(help.slice(last, match.index));
		// A setting named in backticks too (`#gemini.x#`) shows as the setting's key, without the link marks.
		segments.push({ text: (match[1] ?? match[2]).replace(/^#(gemini\.[\w.]+)#$/, '$1'), code: true });
		last = match.index + match[0].length;
	}
	plain(help.slice(last));
	return segments;
}

/** Whether two setting values are the same, by their JSON. */
export function sameValue(a: unknown, b: unknown): boolean {
	return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

export type SettingTarget = 'global' | 'workspace';

/**
 * Where a change is written: the user's settings for most, the workspace's for
 * a resource-scoped setting when a folder is open; a machine- or
 * application-scoped one never goes into a workspace.
 */
export function settingTarget(scope: string, workspaceOpen: boolean): SettingTarget {
	return scope === 'resource' && workspaceOpen ? 'workspace' : 'global';
}

/**
 * What goes into the settings file for a value `parseSettingValue` took: no
 * entry for the default, as the editor's Settings writes it, so the file
 * stays as small as the user's choices. A workspace's entry is written as
 * it is, since it overrides the user's, and so is a choice of a setting
 * whose "not set" means something else than its default.
 */
export function settingEntry(setting: Pick<SettingRow, 'default' | 'unset'>, value: unknown, workspace: boolean): unknown {
	return !workspace && !setting.unset && sameValue(value, setting.default) ? undefined : value;
}

/** `value` as the setting's control gives it, checked against the contribution; undefined when it does not fit. */
export function parseSettingValue(setting: SettingRow, value: unknown): { readonly value: unknown } | undefined {
	if (setting.unset && (value === null || value === undefined)) {
		return { value: undefined };
	}
	const contributed = setting.unset ? setting.choices?.slice(1) : setting.choices;
	switch (setting.stored ?? setting.control) {
		case 'toggle':
			return typeof value === 'boolean' ? { value } : undefined;
		case 'number': {
			const number = typeof value === 'string' ? Number(value) : value;
			if (typeof number !== 'number' || !Number.isFinite(number)) {
				return undefined;
			}
			if ((setting.minimum !== undefined && number < setting.minimum) || (setting.maximum !== undefined && number > setting.maximum)) {
				return undefined;
			}
			return { value: Number.isInteger(setting.default) && !Number.isInteger(number) ? Math.round(number) : number };
		}
		case 'picker':
			return contributed?.some(choice => !choice.ask && sameValue(choice.value, value)) ? { value } : undefined;
		case 'text':
			return typeof value === 'string' ? { value } : undefined;
		case 'list':
			return Array.isArray(value) && value.every(item => typeof item === 'string') ? { value: value.map(item => item.trim()).filter(Boolean) } : undefined;
		case 'json':
		case 'fields':
			return value !== null && typeof value === 'object' && !Array.isArray(value) ? { value } : undefined;
	}
}
