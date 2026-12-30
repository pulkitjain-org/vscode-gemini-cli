/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Containment, for an agent that works in its own copy: the CLI wraps each
// shell command of the session in the system's sandbox (`sandbox-exec` on
// macOS), which lets it write only in the copy, the temp folders and, for a
// git command, the repository's .git. The session runs in YOLO, so nothing
// asks but a command that wants to reach further, and that one always does.
//
// Sandboxed is the same sandbox for a session in Auto Edit: a policy file the
// copy's settings name (`policyPaths`) lets the CLI run the session's shell
// commands without asking. The CLI still asks for a command that wants to
// reach further, for a build command after a build file was edited, and for
// command substitution; GeminiCode answers none of them for the user, since
// a request that widens the sandbox can look like any other (FINDINGS.md).
//
// The CLI turns this on from the settings file of the session's folder
// (`security.toolSandboxing`), read when a session opens, so GeminiCode
// writes that one setting into the copy and keeps the file out of the
// agent's commits. What the sandbox bounds and what it does not is measured
// in FINDINGS.md ("The CLI's sandboxes on macOS"): it bounds what shell
// commands write, not what they read, and not the agent's own file edits.
// Editor-free.

import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { isRecord, writeFileAtomic } from './fsUtil';
import { editSettingsText, readSettingsFile, stripJsonComments, updateSettingsFile } from './projectSettings';
import { knownModes, type SessionChoice, type SessionSettings } from './sessionSettings';
import { shellToolName } from './toolPolicy';
import { excludeNote } from './containmentExclude';
import { git } from './worktrees';

/** The picker's entry for YOLO with containment. Not a mode of the CLI's: the session is in YOLO. */
export const containedModeId = 'yolo-contained';

/** The picker's entry for Sandboxed. Not a mode of the CLI's: the session is in Auto Edit, with the policy below. */
export const sandboxedModeId = 'sandboxed';

/** The file GeminiCode keeps the Sandboxed policy in, in a folder of its own outside every copy. */
export const sandboxedPolicyName = 'sandboxed.toml';

/**
 * The policy a Sandboxed session's settings name: the CLI runs its shell commands without asking, in
 * Auto Edit alone, so Default and Plan ask as ever. Redirection is allowed with it, since the sandbox
 * bounds where a command writes however it writes. In the CLI's user tier: GeminiCode's own policy
 * (toolPolicy.ts), which denies and asks, outranks it.
 */
export function sandboxedPolicy(): string {
	return [
		'# Written by GeminiCode for agents in Sandboxed mode. Changes are overwritten.',
		'',
		'[[rule]]',
		`toolName = "${shellToolName}"`,
		'decision = "allow"',
		'priority = 100',
		`modes = ["${knownModes.autoEdit}"]`,
		'allowRedirection = true',
		'',
	].join('\n');
}

/** Writes the Sandboxed policy into `dir` when it is not there as it should be, and returns the file. */
export async function prepareSandboxedPolicy(dir: string): Promise<string> {
	const file = path.join(dir, sandboxedPolicyName);
	const content = sandboxedPolicy();
	if (await fs.readFile(file, 'utf8').catch(() => undefined) !== content) {
		await fs.mkdir(dir, { recursive: true });
		await writeFileAtomic(file, content);
	}
	return file;
}

/** Where the sandbox was measured. Elsewhere it is not offered. */
export function containmentSupported(platform: NodeJS.Platform = process.platform): boolean {
	return platform === 'darwin';
}

/** What the pickers are told about an agent's containment. `sandboxed` is never on without `on`. */
export interface ContainedState {
	/** Whether "YOLO, contained" is offered. */
	readonly offered: boolean;
	readonly on: boolean;
	/** Whether "Sandboxed" is offered. */
	readonly sandboxedOffered?: boolean;
	readonly sandboxed?: boolean;
}

/** The pickers' words for containment. */
export interface ContainedWords extends Pick<SessionChoice, 'name' | 'description'> {
	/** After the name of a mode that stays contained. */
	readonly suffix: string;
	/** Plain YOLO's description while contained. */
	readonly leaves: string;
	/** The Sandboxed entry, and plain Auto Edit's description while sandboxed. */
	readonly sandboxed: Pick<SessionChoice, 'name' | 'description'> & { readonly leaves: string };
}

/**
 * The session's settings as the pickers show them: with the Sandboxed entry after Auto Edit and
 * the contained one after YOLO where each is offered, and as the current one when the session is
 * in that mode and the agent in that state. Containment stays through the other modes, whose
 * names then say so; the plain twin of each entry is the way out, and its description says that.
 */
export function withContainedMode(settings: SessionSettings, state: ContainedState, words: ContainedWords): SessionSettings {
	const mode = settings.mode;
	const has = (id: string) => !!mode?.available.some(choice => choice.id === id);
	const contained = has(knownModes.yolo) && (state.offered || state.on);
	const sandboxed = has(knownModes.autoEdit) && (!!state.sandboxedOffered || !!state.sandboxed);
	if (!mode || !(contained || sandboxed)) {
		return settings;
	}
	const stays = (choice: SessionChoice): SessionChoice => state.on ? { ...choice, name: `${choice.name}${words.suffix}` } : choice;
	const available = mode.available.flatMap((choice): SessionChoice[] => {
		if (choice.id === knownModes.yolo) {
			return [
				state.on ? { ...choice, description: words.leaves, described: true } : choice,
				...contained ? [{ id: containedModeId, name: words.name, description: words.description, described: true as const }] : [],
			];
		}
		if (choice.id === knownModes.autoEdit) {
			return [
				state.sandboxed ? { ...choice, description: words.sandboxed.leaves, described: true } : stays(choice),
				...sandboxed ? [{ id: sandboxedModeId, name: words.sandboxed.name, description: words.sandboxed.description, described: true as const }] : [],
			];
		}
		return [stays(choice)];
	});
	const currentId = state.on && mode.currentId === knownModes.yolo ? containedModeId
		: state.sandboxed && mode.currentId === knownModes.autoEdit ? sandboxedModeId
			: mode.currentId;
	return { ...settings, mode: { ...mode, available, currentId } };
}

/** `settings` with the per-command sandbox on or off, and nothing else touched. */
export function setToolSandboxing(settings: Record<string, unknown>, on: boolean): void {
	const security = isRecord(settings.security) ? { ...settings.security } : {};
	if (on) {
		security.toolSandboxing = true;
	} else {
		delete security.toolSandboxing;
	}
	if (Object.keys(security).length) {
		settings.security = security;
	} else {
		delete settings.security;
	}
}

/**
 * `settings` with the folder's own `.env` left unread by the CLI, or read again. In a folder it
 * trusts the CLI loads the first `.env` it finds from the session's folder upwards into its own
 * process, which the sandbox is not around: every MCP server and hook it starts afterwards has
 * those variables. A contained agent's shell can write that file, as any in its copy.
 */
export function setLocalEnvIgnored(settings: Record<string, unknown>, on: boolean): void {
	const advanced = isRecord(settings.advanced) ? { ...settings.advanced } : {};
	if (on) {
		advanced.ignoreLocalEnv = true;
	} else {
		delete advanced.ignoreLocalEnv;
	}
	if (Object.keys(advanced).length) {
		settings.advanced = advanced;
	} else {
		delete settings.advanced;
	}
}

/** `settings` with the Sandboxed policy `file` among the policy files they name, or not, and no other entry touched. */
export function setSandboxedPolicy(settings: Record<string, unknown>, file: string, on: boolean): void {
	const others = Array.isArray(settings.policyPaths) ? settings.policyPaths.filter(each => each !== file) : [];
	if (on || others.length) {
		settings.policyPaths = on ? [...others, file] : others;
	} else {
		delete settings.policyPaths;
	}
}

/** The Sandboxed policy file, and whether a copy's settings are to name it. Left out, the settings' policy files are not touched. */
export interface SandboxedPolicy {
	readonly file: string;
	readonly on: boolean;
}

/**
 * Whether a shell request in a Sandboxed session is the one that wants out of the sandbox. The
 * CLI offers no "allow for the session" on that one, and does on its others (gemini-cli 0.74).
 * It decides only what the card is told, never an answer: a command that widens the sandbox
 * after a build file was edited carries the session-wide option too.
 */
export function wantsOutOfSandbox(request: { readonly toolCall: { readonly kind?: string | null }; readonly options: readonly { readonly kind: string }[] }): boolean {
	return request.toolCall.kind === 'execute' && !request.options.some(option => option.kind === 'allow_always');
}

/**
 * Whether a request in a contained session must reach the user although the
 * session is in YOLO. The CLI itself asks for nothing in YOLO but a shell
 * command that wants wider permissions than the sandbox gives (more paths,
 * the network), and that request names no such thing: it looks like any
 * shell request. So every shell request there is one.
 */
export function asksWhenContained(request: { readonly toolCall: { readonly kind?: string | null } }): boolean {
	return request.toolCall.kind === 'execute';
}

/** The settings file the CLI reads for a session in `cwd`. */
export function containedSettingsFile(cwd: string): string {
	return path.join(cwd, '.gemini', 'settings.json');
}

/** Why an agent's copy cannot be contained, or undefined when it can. */
export type ContainmentRefusal = 'linked' | 'invalid';

/**
 * Turns the per-command sandbox on or off for the sessions opened in `cwd`,
 * an agent's own copy, and keeps the settings file out of what the agent
 * commits: a file git tracks is marked skip-worktree in the copy's own
 * index, and one it does not is named in the repository's info/exclude.
 * Refuses, changing nothing, when `.gemini` there is a link (a project
 * thread's is the user's own folder), when its `policies` folder is one, or
 * when the file is not one the CLI could read. With `policy`, the settings also name the Sandboxed policy file, or
 * no longer do. The copy's own `.env` is left unread while it is on (`setLocalEnvIgnored`). Safe to repeat: every session's open does.
 */
export async function applyContainment(cwd: string, on: boolean, policy?: SandboxedPolicy): Promise<ContainmentRefusal | undefined> {
	const folder = path.join(cwd, '.gemini');
	const file = containedSettingsFile(cwd);
	const link = async (target: string) => (await fs.lstat(target).catch(() => undefined))?.isSymbolicLink() ?? false;
	// A linked policies folder too: the restore before a session leaves another folder's files alone, so it
	// would put nothing back, and the agent's own shell can make that link.
	if (await link(folder) || await link(file) || (on && await link(path.join(folder, 'policies')))) {
		return 'linked';
	}
	const exists = await fs.stat(file).then(() => true, () => false);
	if (!on && !exists) {
		return undefined;
	}
	await fs.mkdir(folder, { recursive: true });
	const showPrefix = async () => (await git(cwd, ['rev-parse', '--show-prefix'])).trim();
	// Off: a repository whose own settings leave `.env` unread keeps that.
	const theirs = on ? false : await git(cwd, ['show', `HEAD:${await showPrefix()}.gemini/settings.json`]).then(text => {
		const value: unknown = JSON.parse(stripJsonComments(text) || '{}');
		return isRecord(value) && isRecord(value.advanced) && value.advanced.ignoreLocalEnv === true;
	}, () => false);
	const change = (settings: Record<string, unknown>) => {
		setToolSandboxing(settings, on);
		setLocalEnvIgnored(settings, on || theirs);
		if (policy) {
			setSandboxedPolicy(settings, policy.file, on && policy.on);
		}
	};
	if (!await updateSettingsFile(file, change)) {
		return 'invalid';
	}
	const tracked = await git(cwd, ['ls-files', '--error-unmatch', '--', file]).then(() => true, () => false);
	if (tracked) {
		await git(cwd, ['update-index', on ? '--skip-worktree' : '--no-skip-worktree', '--', file]).catch(() => undefined);
		if (!on) {
			// Taking the setting out can leave the layout a little different: when nothing else differs, the file is the commit's again.
			const squeezed = (text: string) => text.replace(/\s+/g, '');
			const prefix = (await git(cwd, ['rev-parse', '--show-prefix'])).trim();
			const committed = await git(cwd, ['show', `HEAD:${prefix}.gemini/settings.json`]).catch(() => undefined);
			if (committed !== undefined && squeezed(committed) === squeezed(await fs.readFile(file, 'utf8'))) {
				await git(cwd, ['checkout', '--', file]).catch(() => undefined);
			}
		}
		return undefined;
	}
	if (!on) {
		// Ours alone, and now empty: nothing of it stays.
		const text = await fs.readFile(file, 'utf8').catch(() => '');
		if (/^\s*\{\s*\}\s*$/.test(text)) {
			await fs.rm(file, { force: true });
			await fs.rmdir(folder).catch(() => undefined);
		}
		return undefined;
	}
	if (await git(cwd, ['check-ignore', '-q', '--', file]).then(() => true, () => false)) {
		return undefined;
	}
	// A copy shares its repository's info/exclude, so the line names this one file, as every copy has it.
	const prefix = (await git(cwd, ['rev-parse', '--show-prefix'])).trim();
	const line = `/${prefix}.gemini/settings.json`;
	const exclude = path.resolve(cwd, (await git(cwd, ['rev-parse', '--git-path', 'info/exclude'])).trim());
	const before = await fs.readFile(exclude, 'utf8').catch(() => '');
	if (!before.split(/\r?\n/).includes(line)) {
		await fs.mkdir(path.dirname(exclude), { recursive: true });
		await fs.writeFile(exclude, `${before}${before && !before.endsWith('\n') ? '\n' : ''}${excludeNote}\n${line}\n`);
	}
	return undefined;
}

/**
 * Whether the sandbox setting is in the file the CLI reads for a session in `cwd`. Read back
 * after it was written and before the session opens: a session opened without it runs in YOLO
 * with no sandbox, under a label that says otherwise. With `policyFile`, a Sandboxed agent's: the
 * settings must name it too.
 */
export async function containmentInEffect(cwd: string, policyFile?: string): Promise<boolean> {
	const settings = await readSettingsFile(containedSettingsFile(cwd));
	return isRecord(settings.security) && settings.security.toolSandboxing === true
		&& isRecord(settings.advanced) && settings.advanced.ignoreLocalEnv === true
		&& (!policyFile || (Array.isArray(settings.policyPaths) && settings.policyPaths.includes(policyFile)));
}

/** What `restoreContainedSettings` put back. */
export interface RestoredSettings {
	/** `.gemini/settings.json` was not what the copy started with, plus the sandbox setting. */
	readonly settings: boolean;
	/** The files under `.gemini/policies` that were added, changed or removed. */
	readonly policies: readonly string[];
	/** The `.gemini/.env` files, in the session's folder and those above it in the copy, that were added, changed or removed. */
	readonly env: readonly string[];
}

/**
 * Puts a contained copy's `.gemini/settings.json` and `.gemini/policies` back to what the copy
 * started from (`base`, the commit its branch was made from), with the sandbox setting. The CLI
 * reads both when a session opens and runs what they name (hooks, MCP servers, tool commands,
 * rules that allow without asking) outside the sandbox, and the sandbox lets the agent's shell
 * commands write them, as it does any file in the copy. So before each session of a contained
 * agent opens, they are what they were, plus the Sandboxed policy file (`policyFile`) for an agent
 * in that mode. So is `.gemini/.env`, there and in the copy's folders above: the CLI loads the
 * first one it finds into its own process, and no setting turns that off as one does for a plain
 * `.env`. Returns what it had to put back, for the user to be told.
 */
export async function restoreContainedSettings(cwd: string, base: string, policyFile?: string): Promise<RestoredSettings> {
	const file = containedSettingsFile(cwd);
	const isLink = async (target: string) => (await fs.lstat(target).catch(() => undefined))?.isSymbolicLink() ?? false;
	if (await isLink(path.dirname(file)) || await isLink(file) || await isLink(path.join(cwd, '.gemini', 'policies'))) {
		// Another folder's files: not ours to write. `applyContainment` refuses such a copy.
		return { settings: false, policies: [], env: [] };
	}
	const prefix = (await git(cwd, ['rev-parse', '--show-prefix'])).trim();
	const committed = await git(cwd, ['show', `${base}:${prefix}.gemini/settings.json`]).catch(() => undefined);
	const parsed = (text: string): Record<string, unknown> | undefined => {
		try {
			const value: unknown = JSON.parse(stripJsonComments(text) || '{}');
			return isRecord(value) ? value : undefined;
		} catch {
			return undefined;
		}
	};
	const ours = (settings: Record<string, unknown>) => {
		setToolSandboxing(settings, true);
		setLocalEnvIgnored(settings, true);
		if (policyFile) {
			setSandboxedPolicy(settings, policyFile, true);
		}
	};
	const expected = parsed(committed ?? '') ?? {};
	ours(expected);
	const text = await fs.readFile(file, 'utf8').catch(() => '');
	const current = parsed(text);
	let settings = false;
	if (!current || JSON.stringify(current) !== JSON.stringify(expected)) {
		const restored = committed !== undefined ? editSettingsText(committed, ours) : undefined;
		await fs.mkdir(path.dirname(file), { recursive: true });
		await writeFileAtomic(file, restored ?? `${JSON.stringify(expected, undefined, 2)}\n`);
		// A file that was only missing the setting is the usual case (a new copy): nothing of the agent's was undone.
		const before = current ? { ...current } : undefined;
		if (before) {
			ours(before);
		}
		settings = !before || JSON.stringify(before) !== JSON.stringify(expected);
	}
	// Policies: whatever differs from the base, tracked or not, ignored or not.
	const listed = async (args: readonly string[]) => (await git(cwd, args).catch(() => '')).split('\0').filter(Boolean);
	const candidates = [...new Set([
		...await listed(['diff', '--name-only', '--relative', '-z', base, '--', '.gemini/policies']),
		...await listed(['ls-files', '--others', '-z', '--', '.gemini/policies']),
	])];
	const policies: string[] = [];
	for (const each of candidates) {
		const target = path.join(cwd, each);
		const original = await git(cwd, ['show', `${base}:${prefix}${each}`]).catch(() => undefined);
		const now = (await fs.lstat(target).catch(() => undefined))?.isFile() ? await fs.readFile(target, 'utf8') : undefined;
		if (now === original && (original !== undefined || !await fs.lstat(target).then(() => true, () => false))) {
			continue;
		}
		await fs.rm(target, { recursive: true, force: true });
		if (original !== undefined) {
			await fs.mkdir(path.dirname(target), { recursive: true });
			await fs.writeFile(target, original);
		}
		policies.push(each);
	}
	// `.gemini/.env`, from the session's folder up to the top of the copy.
	const env: string[] = [];
	const above = prefix.split('/').filter(Boolean);
	for (let up = 0; up <= above.length; up++) {
		const dir = path.resolve(cwd, ...Array<string>(up).fill('..'));
		const inRepository = [...above.slice(0, above.length - up), '.gemini'].join('/');
		const name = `${'../'.repeat(up)}.gemini/.env`;
		const folder = path.join(dir, '.gemini');
		if (await isLink(folder)) {
			// The session's own folder was looked at above. A link further up that the repository does not have is the agent's: it goes.
			if (up && !(await git(cwd, ['ls-tree', base, '--', `:/${inRepository}`]).catch(() => '')).trim()) {
				await fs.rm(folder, { force: true });
				env.push(name);
			}
			continue;
		}
		const target = path.join(folder, '.env');
		const original = await git(cwd, ['show', `${base}:${inRepository}/.env`]).catch(() => undefined);
		const stat = await fs.lstat(target).catch(() => undefined);
		const now = stat?.isFile() ? await fs.readFile(target, 'utf8') : undefined;
		if (now === original && (original !== undefined || !stat)) {
			continue;
		}
		await fs.rm(target, { recursive: true, force: true });
		if (original !== undefined) {
			await fs.writeFile(target, original);
		}
		env.push(name);
	}
	return { settings, policies, env };
}
