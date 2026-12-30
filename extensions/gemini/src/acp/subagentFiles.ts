/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The part of subagents (subagents.ts) every window loads: where their files
// are, whether a message may ask for one, and the CLI's record of the
// project files the user approved.
//
// A project's agent loads only once its file is acknowledged: the CLI keeps
// the SHA-256 of each acknowledged file per project root in
// ~/.gemini/acknowledgments/agents.json, and only its terminal interface asks.
// GeminiCode's Approve writes that record, carries it to an agent's own
// worktree, which is a project root of its own to the CLI, and drops it when
// the worktree goes.

import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { isRecord, KeyedQueue, writeJsonAtomic } from './fsUtil';

/** The agents folder under a `.gemini` folder's parent: the user's home, or a project. */
export function subagentsFolder(root: string): string {
	return path.join(root, '.gemini', 'agents');
}

/** Whether the user or the project in `root` has an agents folder: the cheap check before subagents.ts is loaded. */
export async function hasSubagentsFolder(root: string | undefined, geminiDir: string): Promise<boolean> {
	const folders = [path.join(geminiDir, 'agents'), ...root ? [subagentsFolder(root)] : []];
	return (await Promise.all(folders.map(folder => fs.access(folder).then(() => true, () => false)))).some(Boolean);
}

/** Whether `text` has an "@word" that could name a subagent: the cheap check before the folders are read. */
export function mayMentionSubagent(text: string): boolean {
	return /(?:^|\s)@[a-z0-9_-]+(?=$|[\s.,;:!?)])/.test(text);
}

/** A subagent's file as an acknowledgement names it: the agent's name and the SHA-256 of the file. */
export interface AcknowledgedFile {
	readonly name: string;
	readonly hash: string;
}

/** The CLI's record of acknowledged project agents: project root, then agent name, then the file's hash. */
export type Acknowledgements = Record<string, Record<string, string>>;

/** Where the CLI keeps the record, under its own folder (`geminiDir()`). */
export function acknowledgementsFile(geminiDir: string): string {
	return path.join(geminiDir, 'acknowledgments', 'agents.json');
}

/** The record in `file`; empty when the file is missing or not the shape the CLI writes. */
export async function readAcknowledgements(file: string): Promise<Acknowledgements> {
	let parsed: unknown;
	try {
		parsed = JSON.parse(await fs.readFile(file, 'utf8'));
	} catch {
		return {};
	}
	const record: Acknowledgements = {};
	for (const [root, agents] of Object.entries(isRecord(parsed) ? parsed : {})) {
		if (isRecord(agents)) {
			record[root] = Object.fromEntries(Object.entries(agents).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
		}
	}
	return record;
}

/** Whether the CLI would load `agent` in `root`: its file, as it is now, is the one acknowledged. */
export function isAcknowledged(record: Acknowledgements, root: string, agent: AcknowledgedFile): boolean {
	return record[path.resolve(root)]?.[agent.name] === agent.hash;
}

/** The changes to each record, one after another: two read together would each write back without the other's entry. */
const changes = new KeyedQueue();

function changeAcknowledgements(file: string, change: (record: Acknowledgements) => boolean): Promise<void> {
	return changes.run(file, async () => {
		const record = await readAcknowledgements(file);
		if (change(record)) {
			// Two spaces and no final newline, as the CLI writes it.
			await writeJsonAtomic(file, record, { indent: 2, newline: false });
		}
	});
}

/** Records that the user approved `agent`'s file for `root`, as the CLI's own prompt does. */
export function acknowledgeSubagent(file: string, root: string, agent: AcknowledgedFile): Promise<void> {
	return changeAcknowledgements(file, record => {
		const key = path.resolve(root);
		if (record[key]?.[agent.name] === agent.hash) {
			return false;
		}
		record[key] = { ...record[key], [agent.name]: agent.hash };
		return true;
	});
}

/**
 * Copies `from`'s acknowledgements to `to`, an agent's worktree of the same
 * project. An entry approves one exact file, so a copy approves nothing the
 * user has not seen: a file the branch changed still needs approval.
 */
export function carryAcknowledgements(file: string, from: string, to: string): Promise<void> {
	return changeAcknowledgements(file, record => {
		const source = record[path.resolve(from)];
		const key = path.resolve(to);
		if (!source || key === path.resolve(from) || Object.entries(source).every(([name, hash]) => record[key]?.[name] === hash)) {
			return false;
		}
		record[key] = { ...record[key], ...source };
		return true;
	});
}

/** Drops the acknowledgements of `root` and of the folders under it: a worktree that is gone. */
export function dropAcknowledgements(file: string, root: string): Promise<void> {
	return changeAcknowledgements(file, record => {
		const key = path.resolve(root);
		const gone = Object.keys(record).filter(k => k === key || k.startsWith(key + path.sep));
		for (const k of gone) {
			delete record[k];
		}
		return gone.length > 0;
	});
}
