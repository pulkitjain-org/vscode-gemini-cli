/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Subagents: the Gemini CLI's custom agents, one Markdown file each, whose
// front matter names the agent and says what it is for and whose body is its
// system prompt. Mirrors gemini-cli 0.74 (`loadAgentsFromDirectory`,
// `AgentRegistry.loadAgents`): it reads *.md, but for names starting with
// "_", under the project's .gemini/agents (in a trusted folder) and then
// under ~/.gemini/agents; the first agent of a name wins, so a project's
// replaces the user's own. The model hands a task to one with its
// `invoke_agent` tool. `agents.overrides.<name>.enabled` in a settings file
// switches one off.
//
// A project's agent loads only once its file is acknowledged
// (subagentFiles.ts, which also has the part of this every window loads).
// This module loads with the Settings page (dist/pages.js) and with the first
// "@" in a folder that has subagents (dist/onDemand.js).

import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { isRecord } from './fsUtil';
import { readSettingsFile, updateSettingsFile } from './projectSettings';
import { acknowledgementsFile, isAcknowledged, readAcknowledgements, subagentsFolder } from './subagentFiles';

/** Why the CLI would not load a file: no front matter, no valid name, no description, or a key it does not know. */
export type SubagentProblem =
	| { readonly kind: 'frontmatter' | 'name' | 'description' }
	| { readonly kind: 'key'; readonly key: string };

export interface Subagent {
	/** Its name, or its file's name when the file has no valid one. */
	readonly name: string;
	readonly description: string;
	readonly file: string;
	/** Whether it is the user's own (home folder) rather than the project's. */
	readonly personal: boolean;
	/** The SHA-256 of its file, which an acknowledgement records. */
	readonly hash: string;
	readonly problem?: SubagentProblem;
}

/** A definition is a page or two; larger files are not read. */
const maxFileBytes = 256 * 1024;
const maxPerFolder = 200;

/** Reads the subagents in `folder`, sorted by name. Remote (A2A) agents are left out. */
export async function loadSubagents(folder: string, personal: boolean): Promise<Subagent[]> {
	let entries;
	try {
		entries = await fs.readdir(folder, { withFileTypes: true });
	} catch {
		return [];
	}
	const names = entries.filter(e => e.isFile() && !e.name.startsWith('_') && e.name.endsWith('.md')).map(e => e.name).sort().slice(0, maxPerFolder);
	const found: Subagent[] = [];
	for (const name of names) {
		const file = path.join(folder, name);
		try {
			if ((await fs.stat(file)).size > maxFileBytes) {
				continue;
			}
			const text = await fs.readFile(file, 'utf8');
			const parsed = parseSubagent(text);
			if (parsed.remote) {
				continue;
			}
			found.push({
				name: parsed.problem?.kind === 'frontmatter' || parsed.problem?.kind === 'name' ? name : parsed.name,
				description: parsed.description, file, personal, hash: subagentHash(text),
				...parsed.problem ? { problem: parsed.problem } : {},
			});
		} catch {
			// Unreadable: not listed.
		}
	}
	return found.sort((a, b) => a.name.localeCompare(b.name));
}

/** The hash the CLI records for an acknowledged file: SHA-256 of its text, in hex. */
export function subagentHash(text: string): string {
	return createHash('sha256').update(text).digest('hex');
}

export interface ParsedSubagent {
	readonly name: string;
	readonly description: string;
	/** A remote agent, by its `kind`, its agent card, or a list of them. */
	readonly remote: boolean;
	readonly problem?: SubagentProblem;
}

/**
 * The name and description from a definition's YAML front matter, and the
 * first reason the CLI would refuse the file. Reads top-level keys with
 * plain, quoted, folded (`>`) and literal (`|`) values; the CLI's own check
 * also covers the values of the other keys, which this does not.
 */
export function parseSubagent(text: string): ParsedSubagent {
	const match = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
	if (!match) {
		return { name: '', description: '', remote: false, problem: { kind: 'frontmatter' } };
	}
	const lines = match[1].split(/\r?\n/);
	const fields = new Map<string, string>();
	let list = false;
	for (let i = 0; i < lines.length; i++) {
		if (/^-(\s|$)/.test(lines[i])) {
			list = true;
		}
		const field = /^([A-Za-z_][\w-]*):(?:\s+(.*))?$/.exec(lines[i]);
		if (!field) {
			continue;
		}
		const raw = (field[2] ?? '').trim();
		// A comment ends a plain value; inside quotes a "#" is text.
		const first = /^["']/.test(raw) ? raw : raw.replace(/(^|\s+)#.*$/, '').trim();
		const parts = /^[|>][+-]?$/.test(first) ? [] : [first];
		while (i + 1 < lines.length && /^[ \t]+\S/.test(lines[i + 1])) {
			parts.push(lines[++i].trim());
		}
		fields.set(field[1], unquote(parts.filter(Boolean).join(' ')));
	}
	const name = fields.get('name') ?? '';
	const description = fields.get('description') ?? '';
	if (list || fields.get('kind') === 'remote' || fields.has('agent_card_url') || fields.has('agent_card_json')) {
		return { name, description, remote: true };
	}
	// The keys the CLI accepts in a local agent's front matter; it rejects a file with any other.
	const unknown = [...fields.keys()].find(key => !/^(?:kind|name|description|display_name|tools|mcp_servers|model|temperature|max_turns|timeout_mins)$/.test(key));
	const problem: SubagentProblem | undefined = !/^[a-z0-9-_]+$/.test(name) ? { kind: 'name' }
		: !description ? { kind: 'description' }
			: unknown ? { kind: 'key', key: unknown }
				: undefined;
	return { name, description, remote: false, ...problem ? { problem } : {} };
}

function unquote(value: string): string {
	const quoted = /^(["'])([\s\S]*)\1$/.exec(value);
	return quoted ? quoted[2] : value;
}

/** What `agents.overrides.<name>.enabled` says in a settings object; undefined when it says nothing. */
export function subagentEnabled(settings: Record<string, unknown>, name: string): boolean | undefined {
	const overrides = isRecord(settings.agents) && isRecord(settings.agents.overrides) ? settings.agents.overrides : {};
	const own = overrides[name];
	return isRecord(own) && typeof own.enabled === 'boolean' ? own.enabled : undefined;
}

/**
 * Switches a subagent on or off in `file`. Off writes `enabled: false`; on
 * removes the key, since an agent with no override is on, and leaves the
 * agent's other overrides. False when the file isn't valid JSON.
 */
export function setSubagentEnabled(file: string, name: string, enabled: boolean): Promise<boolean> {
	return updateSettingsFile(file, settings => {
		const agents = isRecord(settings.agents) ? settings.agents : {};
		const overrides = isRecord(agents.overrides) ? { ...agents.overrides } : {};
		const own: Record<string, unknown> = isRecord(overrides[name]) ? overrides[name] : {};
		const { enabled: _was, ...rest } = own;
		if (!enabled) {
			overrides[name] = { ...rest, enabled: false };
		} else if (Object.keys(rest).length) {
			overrides[name] = rest;
		} else {
			delete overrides[name];
		}
		if (Object.keys(overrides).length) {
			settings.agents = { ...agents, overrides };
		} else {
			const { overrides: _none, ...others } = agents;
			if (Object.keys(others).length) {
				settings.agents = others;
			} else {
				delete settings.agents;
			}
		}
	});
}

/** A new subagent's file: front matter, then a system prompt to fill in. */
export function subagentTemplate(name: string, description: string): string {
	return [
		'---',
		`name: ${name}`,
		`description: ${description.replace(/\s+/g, ' ').trim()}`,
		'# Optional: tools (a list; every tool when left out), model, temperature, max_turns, timeout_mins.',
		'---',
		'',
		`You are ${name}, a subagent: another agent hands you one task and reads only your answer.`,
		'',
		'## What you do',
		'',
		'Describe the one job this subagent does, and what it leaves alone.',
		'',
		'## How you work',
		'',
		'1. The first thing to do.',
		'2. The next.',
		'',
		'## What you return',
		'',
		'Say what the answer holds: what you found or changed, and anything left undone.',
		'',
	].join('\n');
}

/** The prompt a subagent picked from the "@" menu sends: hand the task over, then the words typed with it. */
export function subagentPrompt(name: string, task: string): string {
	const hand = `Use the invoke_agent tool to hand this task to the "${name}" subagent. Put everything it needs to know in the prompt you send it.`;
	return task.trim() ? `${hand}\n\n${task.trim()}` : hand;
}

/**
 * The subagent `text` asks for with "@name", if `names` has it: the first such
 * word that stands alone, so an e-mail address or "@types/node" is not one.
 */
export function mentionedSubagent(text: string, names: readonly string[]): string | undefined {
	for (const match of text.matchAll(/(?:^|\s)@([a-z0-9_-]+)(?=$|[\s.,;:!?)])/g)) {
		if (names.includes(match[1])) {
			return match[1];
		}
	}
	return undefined;
}

/**
 * The subagents a session in `root` would load, by name: the project's that
 * are acknowledged, in a trusted folder that is not the home folder, then the
 * user's own; none the CLI would refuse or that a settings file switches off.
 */
export async function availableSubagents(root: string | undefined, geminiDir: string, trusted: boolean): Promise<Subagent[]> {
	const home = path.dirname(geminiDir);
	const personal = await readSettingsFile(path.join(geminiDir, 'settings.json'));
	const inProject = !!root && trusted && path.resolve(root) !== path.resolve(home);
	const settings = inProject ? await readSettingsFile(path.join(root, '.gemini', 'settings.json')) : {};
	const on = (agent: Subagent) => !agent.problem && (subagentEnabled(settings, agent.name) ?? subagentEnabled(personal, agent.name) ?? true);
	const found = new Map<string, Subagent>();
	if (inProject) {
		const record = await readAcknowledgements(acknowledgementsFile(geminiDir));
		for (const agent of await loadSubagents(subagentsFolder(root), false)) {
			if (on(agent) && isAcknowledged(record, root, agent)) {
				found.set(agent.name, agent);
			}
		}
	}
	for (const agent of await loadSubagents(subagentsFolder(home), true)) {
		if (on(agent) && !found.has(agent.name)) {
			found.set(agent.name, agent);
		}
	}
	return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The CLI's own tools by name (gemini-cli 0.74, `ALL_BUILTIN_TOOL_NAMES` and its one legacy alias). A subagent
 * of one of these names gets no rule: the rule would switch off that tool's prompts.
 */
const cliToolNames: readonly string[] = [
	'glob', 'write_todos', 'write_file', 'google_web_search', 'web_fetch', 'replace', 'run_shell_command', 'grep_search', 'search_file_content',
	'read_many_files', 'read_file', 'list_directory', 'activate_skill', 'ask_user', 'tracker_create_task', 'tracker_update_task', 'tracker_get_task',
	'tracker_list_tasks', 'tracker_add_dependency', 'tracker_visualize', 'get_internal_docs', 'enter_plan_mode', 'exit_plan_mode', 'update_topic',
	'complete_task', 'invoke_agent', 'read_mcp_resource', 'list_mcp_resources',
];

/**
 * The subagent names a rule may allow: the CLI's own slugs, none that is or could be a tool's name. An MCP
 * tool is `mcp_<server>_<tool>` and a discovered one `discovered_tool_<name>`, both of which a slug can spell.
 */
export function subagentRuleNames(names: readonly string[]): string[] {
	return [...new Set(names)]
		.filter(name => /^[a-z0-9-_]+$/.test(name) && !cliToolNames.includes(name) && !name.startsWith('mcp_') && !name.startsWith('discovered_tool_'))
		.sort();
}
