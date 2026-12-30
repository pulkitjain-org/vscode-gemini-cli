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
	/** A finding's comment, cut short; the end of what a failed command printed, when no test report names what failed. */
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
/** The most of a failed command's output kept with its signal. */
export const maxCheckOutput = 2_000;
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
	const detail = text(value.detail, kind === 'check' ? maxCheckOutput : maxText);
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

/** Whether `a` says again what `b` says: the same thing, of the same source, about the same agent. */
function sameSignal(a: LessonSignal, b: LessonSignal): boolean {
	return a.kind === b.kind && a.title === b.title && a.source === b.source && a.agent === b.agent && a.sub === b.sub;
}

/** Enough of a file to tell that it changed: signals come and go at its ends, and a save or a Never takes some away. */
function markOf(file: Pick<LessonFile, 'signals' | 'never'>): string {
	return `${file.signals.length} ${file.never.length} ${file.signals[0]?.at} ${file.signals[file.signals.length - 1]?.at}`;
}

export class LessonStore {

	private readonly queue = new KeyedQueue();
	private readonly cached = new Map<string, { readonly at: number; readonly file: Promise<LessonFile> }>();
	private readonly changed = new Set<() => void>();
	/** Each repository's file as this window last found it (`markOf`), to tell when another window has changed it. */
	private readonly seen = new Map<string, string>();

	constructor(readonly dir: string, private readonly now: () => number = Date.now) { }

	/** Calls `listener` after each write of this store's own, and when a read finds that another window has written. */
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
		const file = this.load(folder).then((read): LessonFile => {
			const found = read ?? { version: lessonFileVersion, folder, signals: [], never: [] };
			// A write of this window's own since the read began has told the listeners already, and of a newer file.
			if (this.cached.get(folder)?.file === file) {
				const mark = markOf(found);
				const before = this.seen.get(folder);
				this.seen.set(folder, mark);
				// Another window saved a lesson, said Never or recorded a signal: what this one shows of the repository is out of date.
				if (before !== undefined && before !== mark) {
					this.tell();
				}
			}
			return found;
		});
		this.cached.set(folder, { at: now, file });
		return file;
	}

	private tell(): void {
		for (const listener of this.changed) {
			listener();
		}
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
			await this.update(folder, file => {
				// One kept already counts no more for being kept twice, and would push another signal out at the cap.
				const fresh = valid.filter((item, i) => !file.signals.some(kept => sameSignal(kept, item)) && !valid.slice(0, i).some(earlier => sameSignal(earlier, item)));
				return fresh.length ? { ...file, signals: [...file.signals, ...fresh] } : file;
			}).catch(() => undefined);
		}
	}

	/**
	 * Changes the repository's file, one change at a time; old signals and those past the cap go with each write.
	 * Nothing is written, and no listener told, when `change` gives the file back as it got it.
	 */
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
			const before = current ?? { version: lessonFileVersion, folder, signals: [], never: [] };
			const next = change(before);
			if (next === before) {
				return;
			}
			const oldest = this.now() - keepLessonSignalMs;
			const written: LessonFile = {
				version: lessonFileVersion, folder,
				signals: next.signals.filter(item => item.at >= oldest).slice(-maxLessonSignals),
				never: next.never.slice(-maxNever),
			};
			await writeJsonAtomic(target, written, { indent: '\t', newline: false });
			this.cached.delete(folder);
			this.seen.set(folder, markOf(written));
			this.tell();
		});
	}
}
