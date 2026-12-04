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
// The CLI turns this on from the settings file of the session's folder
// (`security.toolSandboxing`), read when a session opens, so GeminiCode
// writes that one setting into the copy and keeps the file out of the
// agent's commits. What the sandbox bounds and what it does not is measured
// in FINDINGS.md ("The CLI's sandboxes on macOS"): it bounds what shell
// commands write, not what they read, and not the agent's own file edits.
// Editor-free.

import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { isRecord } from './fsUtil';
import { updateSettingsFile } from './projectSettings';
import { knownModes, type SessionChoice, type SessionSettings } from './sessionSettings';
import { excludeNote } from './containmentExclude';
import { git } from './worktrees';

/** The picker's entry for YOLO with containment. Not a mode of the CLI's: the session is in YOLO. */
export const containedModeId = 'yolo-contained';

/** Where the sandbox was measured. Elsewhere it is not offered. */
export function containmentSupported(platform: NodeJS.Platform = process.platform): boolean {
	return platform === 'darwin';
}

/**
 * The session's settings as the pickers show them: with the contained entry
 * after YOLO when it is `offered`, and as the current one when the session
 * is in YOLO and contained. Containment stays through the other modes. A session without YOLO is offered neither.
 */
export function withContainedMode(settings: SessionSettings, state: { readonly offered: boolean; readonly on: boolean }, entry: Pick<SessionChoice, 'name' | 'description'> & { readonly suffix: string; readonly leaves: string }): SessionSettings {
	const mode = settings.mode;
	const at = mode?.available.findIndex(choice => choice.id === knownModes.yolo) ?? -1;
	if (!mode || at < 0 || !(state.offered || state.on)) {
		return settings;
	}
	// While contained, every mode's name says so, and plain YOLO says that it is the way out.
	const named = state.on
		? mode.available.map(choice => choice.id === knownModes.yolo ? { ...choice, description: entry.leaves } : { ...choice, name: `${choice.name}${entry.suffix}` })
		: mode.available;
	const available = [...named.slice(0, at + 1), { id: containedModeId, name: entry.name, description: entry.description }, ...named.slice(at + 1)];
	return { ...settings, mode: { ...mode, available, currentId: state.on && mode.currentId === knownModes.yolo ? containedModeId : mode.currentId } };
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

/** A folder's settings without what containment adds, so two folders that differ only in it compare equal. */
export function withoutContainment(settings: Record<string, unknown>): Record<string, unknown> {
	const copy = { ...settings };
	setToolSandboxing(copy, false);
	return copy;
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
 * thread's is the user's own folder) or the file is not one the CLI could
 * read. Safe to repeat: every session's open does.
 */
export async function applyContainment(cwd: string, on: boolean): Promise<ContainmentRefusal | undefined> {
	const folder = path.join(cwd, '.gemini');
	const file = containedSettingsFile(cwd);
	const link = async (target: string) => (await fs.lstat(target).catch(() => undefined))?.isSymbolicLink() ?? false;
	if (await link(folder) || await link(file)) {
		return 'linked';
	}
	const exists = await fs.stat(file).then(() => true, () => false);
	if (!on && !exists) {
		return undefined;
	}
	await fs.mkdir(folder, { recursive: true });
	if (!await updateSettingsFile(file, settings => setToolSandboxing(settings, on))) {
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
