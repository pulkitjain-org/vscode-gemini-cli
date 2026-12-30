/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// What Lessons (lessons.ts) counts, kept per repository: a second reader's
// finding the user left out, a check that failed in Verify, an agent's edit
// the user undid. One JSON file per repository folder, shared by the windows.
// Only this file is in the extension's own bundle: recording a signal must not
// load the rest.

import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { isRecord, KeyedQueue, writeJsonAtomic } from './fsUtil';

export type LessonKind = 'finding' | 'check' | 'undo';

export interface LessonSignal {
	readonly kind: LessonKind;
	/** When it happened, in ms since the epoch. */
	readonly at: number;
	/** A finding's title, a check's failing test or else its command, an undone edit's file. */
	readonly title: string;
	/** A finding's kind (bug, shouldFix), a check's command. */
	readonly sub?: string;
	/** A finding's comment, cut short. */
	readonly detail?: string;
	readonly file?: string;
	readonly line?: number;
	/** The agent's name, for the evidence. */
	readonly agent?: string;
	/** What it came from (a review, an agent's tree, a turn): signals of one source count once. */
	readonly source: string;
}

/** What a recorder is told of the agent it happened to. */
export interface LessonAbout {
	readonly agent?: string;
	readonly at: number;
}

/** What Never keeps: enough of a group to know its like again. */
export interface LessonPattern {
	readonly kind: LessonKind;
	readonly sub?: string;
	readonly title: string;
}

export interface LessonFile {
	readonly version: 1;
	readonly folder: string;
	readonly signals: readonly LessonSignal[];
	readonly never: readonly LessonPattern[];
}

/** Undos by one agent within this long count once. */
export const undoWindowMs = 60 * 60 * 1000;

/** The user undid an agent's edits to `files` (paths in the repository): one signal a file, twenty at most. */
export function undoneEdits(files: readonly string[], about: { readonly source: string; readonly agent?: string; readonly at: number }): LessonSignal[] {
	return [...new Set(files)].slice(0, 20).map(file => ({ kind: 'undo' as const, at: about.at, title: file, file, source: about.source, ...about.agent ? { agent: about.agent } : {} }));
}

export const lessonFileVersion = 1 as const;
/** The most signals kept for a repository; the oldest go first. */
export const maxLessonSignals = 400;
/** How long a signal counts. */
export const keepLessonSignalMs = 120 * 24 * 60 * 60 * 1000;
const maxNever = 200;
const maxText = 400;
/** How long a read is served again: Home asks on every rebuild. */
const readTtlMs = 5_000;

function text(value: unknown, max = maxText): string | undefined {
	return typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : undefined;
}

function signal(value: unknown): LessonSignal | undefined {
	if (!isRecord(value)) {
		return undefined;
	}
	const kind = value.kind;
	const title = text(value.title);
	const source = text(value.source);
	if ((kind !== 'finding' && kind !== 'check' && kind !== 'undo') || !title || !source || typeof value.at !== 'number') {
		return undefined;
	}
	const sub = text(value.sub);
	const detail = text(value.detail);
	const file = text(value.file);
	const agent = text(value.agent);
	return {
		kind, at: value.at, title, source,
		...sub ? { sub } : {}, ...detail ? { detail } : {}, ...file ? { file } : {}, ...agent ? { agent } : {},
		...typeof value.line === 'number' ? { line: value.line } : {},
	};
}

function pattern(value: unknown): LessonPattern | undefined {
	const read = signal({ ...isRecord(value) ? value : {}, at: 0, source: 'never' });
	return read ? { kind: read.kind, title: read.title, ...read.sub ? { sub: read.sub } : {} } : undefined;
}

/** What a stored file says, or undefined for one this version can't read (a newer format, or not JSON). */
export function parseLessonFile(raw: string, folder: string): LessonFile | undefined {
	let value: unknown;
	try {
		value = JSON.parse(raw);
	} catch {
		return undefined;
	}
	if (!isRecord(value) || value.version !== lessonFileVersion || value.folder !== folder) {
		return undefined;
	}
	const list = (items: unknown) => Array.isArray(items) ? items : [];
	return {
		version: lessonFileVersion, folder,
		signals: list(value.signals).flatMap(item => signal(item) ?? []),
		never: list(value.never).flatMap(item => pattern(item) ?? []),
	};
}

export class LessonStore {

	private readonly queue = new KeyedQueue();
	private readonly cached = new Map<string, { readonly at: number; readonly file: Promise<LessonFile> }>();
	private readonly changed = new Set<() => void>();

	constructor(readonly dir: string, private readonly now: () => number = Date.now) { }

	/** Calls `listener` after each write of this store's own. */
	onDidChange(listener: () => void): { dispose(): void } {
		this.changed.add(listener);
		return { dispose: () => this.changed.delete(listener) };
	}

	private path(folder: string): string {
		return path.join(this.dir, `${createHash('sha1').update(folder).digest('hex')}.json`);
	}

	/** What is kept for the repository in `folder`; nothing when there is no file, or one this version can't read. */
	read(folder: string): Promise<LessonFile> {
		const now = this.now();
		const hit = this.cached.get(folder);
		if (hit && now - hit.at < readTtlMs) {
			return hit.file;
		}
		const file = this.load(folder).then((read): LessonFile => read ?? { version: lessonFileVersion, folder, signals: [], never: [] });
		this.cached.set(folder, { at: now, file });
		return file;
	}

	private async load(folder: string): Promise<LessonFile | undefined> {
		try {
			return parseLessonFile(await fs.readFile(this.path(folder), 'utf8'), folder);
		} catch {
			return undefined;
		}
	}

	/** Records what just happened in the repository in `folder`. Never throws: a lesson is not worth failing the action it watched. */
	async add(folder: string, signals: readonly LessonSignal[]): Promise<void> {
		const valid = signals.flatMap(item => signal(item) ?? []);
		if (valid.length) {
			await this.update(folder, file => ({ ...file, signals: [...file.signals, ...valid] })).catch(() => undefined);
		}
	}

	/** Changes the repository's file, one change at a time; old signals and those past the cap go with each write. */
	update(folder: string, change: (file: LessonFile) => LessonFile): Promise<void> {
		return this.queue.run(folder, async () => {
			this.cached.delete(folder);
			const target = this.path(folder);
			const raw = await fs.readFile(target, 'utf8').catch(() => undefined);
			const current = raw === undefined ? undefined : parseLessonFile(raw, folder);
			if (raw !== undefined && !current && /"version"\s*:\s*(?!1\b)\d+/.test(raw)) {
				// A file of a newer version is that version's to write; a broken one is replaced.
				return;
			}
			const next = change(current ?? { version: lessonFileVersion, folder, signals: [], never: [] });
			const oldest = this.now() - keepLessonSignalMs;
			await writeJsonAtomic(target, {
				version: lessonFileVersion, folder,
				signals: next.signals.filter(item => item.at >= oldest).slice(-maxLessonSignals),
				never: next.never.slice(-maxNever),
			} satisfies LessonFile, { indent: '\t', newline: false });
			this.cached.delete(folder);
			for (const listener of this.changed) {
				listener();
			}
		});
	}
}
