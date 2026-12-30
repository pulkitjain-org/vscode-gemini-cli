/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The tokens the Gemini CLI used today, from the chat files it writes
// (~/.gemini/tmp/<project>/chats/session-*.jsonl): each of the model's
// messages carries the counts the API reported for its request. They are the
// CLI's own numbers, so they may be shown; nothing here estimates. Every
// project's chats count, the terminal's too: the day's use is the account's
// on this Mac, not one agent's.
//
// Read only: a file changed today is read and summed once, and after that
// only what the CLI appended to it is read. Home asks every minute, in every
// window, so a reading costs a stat per chat file and the new lines of the
// chats that are running.

import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { cliHome } from './cli/formats';

export interface DailyTokens {
	/** Requests to the model: one message with token counts each. */
	readonly requests: number;
	/** Tokens sent, cached ones included. */
	readonly input: number;
	/** Of `input`, the tokens the API served from its cache. */
	readonly cached: number;
	/** Tokens of the replies, with the model's thinking. */
	readonly output: number;
}

/** A chat file larger than this is not read: 64 MB is hundreds of long sessions in one file, and reading it would stall the extension host. */
const maxFileBytes = 64 * 1024 * 1024;

const none = (): DailyTokens => ({ requests: 0, input: 0, cached: 0, output: 0 });

function add(a: DailyTokens, b: DailyTokens): DailyTokens {
	return { requests: a.requests + b.requests, input: a.input + b.input, cached: a.cached + b.cached, output: a.output + b.output };
}

/** The first and last moments of `now`'s day, on this Mac's clock. */
export function dayOf(now: Date): { readonly from: number; readonly to: number } {
	const from = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
	return { from, to: new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime() };
}

/**
 * Adds the model's messages in `text` between `from` and `to` to `byId`. A
 * message written twice (the CLI rewrites one as its reply grows) counts
 * once, as it was last written. Lines that are not a message with token
 * counts and a time are skipped. `unnamed` numbers the messages with no id;
 * the next number is returned.
 */
function collect(text: string, from: number, to: number, byId: Map<string, DailyTokens>, unnamed = 0): number {
	for (const line of text.split('\n')) {
		if (!line.includes('"tokens"')) {
			continue;
		}
		let record: unknown;
		try {
			record = JSON.parse(line);
		} catch {
			continue;
		}
		const message = record as { type?: unknown; id?: unknown; timestamp?: unknown; tokens?: Record<string, unknown> };
		const at = typeof message.timestamp === 'string' ? Date.parse(message.timestamp) : NaN;
		if (message.type !== 'gemini' || !message.tokens || typeof message.tokens !== 'object' || !(at >= from && at < to)) {
			continue;
		}
		const count = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
		const tokens = message.tokens;
		byId.set(typeof message.id === 'string' ? message.id : `#${unnamed++}`, {
			requests: 1, input: count(tokens.input), cached: count(tokens.cached), output: count(tokens.output) + count(tokens.thoughts),
		});
	}
	return unnamed;
}

/** What the model's messages in one chat file add up to between `from` and `to` (see `collect`). */
export function tokensIn(text: string, from: number, to: number): DailyTokens {
	const byId = new Map<string, DailyTokens>();
	collect(text, from, to, byId);
	return [...byId.values()].reduce(add, none());
}

/** One chat file as last read: its messages of the day, and how far it was read. */
interface ReadFile {
	readonly from: number;
	readonly size: number;
	readonly mtime: number;
	/** Where the first line not read whole starts. */
	readonly offset: number;
	readonly byId: Map<string, DailyTokens>;
	readonly unnamed: number;
	readonly tokens: DailyTokens;
}

/** How many projects' chat folders are listed at a time. */
const foldersAtOnce = 16;
/** How many chat files are read at a time: the first reading of a day takes each whole, and one may be tens of megabytes. */
const filesAtOnce = 4;

/** A chat file changed today, as `stat` found it. */
interface ChatFile {
	readonly file: string;
	readonly size: number;
	readonly mtime: number;
}

/** Reads the day's tokens, keeping each file's messages and reading only what was appended since. */
export class DailyTokenReader {

	private readonly files = new Map<string, ReadFile>();

	/** `home` is the CLI's folder: `~/.gemini`, or the one under `GEMINI_CLI_HOME`. */
	constructor(private readonly home = cliHome()) { }

	async read(now = new Date()): Promise<DailyTokens> {
		const { from, to } = dayOf(now);
		const tmp = path.join(this.home, 'tmp');
		const projects = await fs.readdir(tmp).catch(() => [] as string[]);
		const changed: ChatFile[] = [];
		for (let i = 0; i < projects.length; i += foldersAtOnce) {
			changed.push(...(await Promise.all(projects.slice(i, i + foldersAtOnce).map(project => this.changedToday(path.join(tmp, project, 'chats'), from)))).flat());
		}
		const seen = new Set(changed.map(chat => chat.file));
		for (const file of [...this.files.keys()]) {
			if (!seen.has(file)) {
				this.files.delete(file);
			}
		}
		let total = none();
		for (let i = 0; i < changed.length; i += filesAtOnce) {
			total = (await Promise.all(changed.slice(i, i + filesAtOnce).map(chat => this.readFile(chat, from, to)))).reduce(add, total);
		}
		return total;
	}

	/** The chat files in `chats` that may hold something of today. Only `stat`: nothing is read here. */
	private async changedToday(chats: string, from: number): Promise<ChatFile[]> {
		const names = (await fs.readdir(chats).catch(() => [] as string[])).filter(name => /^session-.*\.jsonl$/.test(name));
		return (await Promise.all(names.map(async (name): Promise<ChatFile[]> => {
			const file = path.join(chats, name);
			const stat = await fs.stat(file).catch(() => undefined);
			// A file last written before today has nothing of today in it.
			return !stat || stat.mtimeMs < from || stat.size > maxFileBytes ? [] : [{ file, size: stat.size, mtime: stat.mtimeMs }];
		}))).flat();
	}

	private async readFile({ file, size, mtime }: ChatFile, from: number, to: number): Promise<DailyTokens> {
		const kept = this.files.get(file);
		if (kept && kept.from === from && kept.size === size && kept.mtime === mtime) {
			return kept.tokens;
		}
		// Only what was appended, unless the day turned or the file was written anew.
		const grown = kept && kept.from === from && size >= kept.size ? kept : undefined;
		const read = await readFrom(file, grown?.offset ?? 0, size);
		const byId = grown?.byId ?? new Map<string, DailyTokens>();
		const unnamed = collect(read.whole, from, to, byId, grown?.unnamed ?? 0);
		// A last line with no line end may still be growing: it counts now, and is read again next time.
		const withLast = read.rest ? new Map(byId) : byId;
		if (read.rest) {
			collect(read.rest, from, to, withLast, unnamed);
		}
		const tokens = [...withLast.values()].reduce(add, none());
		this.files.set(file, { from, size, mtime, offset: read.offset, byId, unnamed, tokens });
		return tokens;
	}
}

/** `file` from byte `offset` to `size`: its whole lines, the unfinished last line, and where that one starts. */
async function readFrom(file: string, offset: number, size: number): Promise<{ readonly whole: string; readonly rest: string; readonly offset: number }> {
	const length = Math.max(0, size - offset);
	if (!length) {
		return { whole: '', rest: '', offset };
	}
	const handle = await fs.open(file, 'r').catch(() => undefined);
	if (!handle) {
		return { whole: '', rest: '', offset };
	}
	try {
		const buffer = Buffer.alloc(length);
		const { bytesRead } = await handle.read(buffer, 0, length, offset);
		const bytes = buffer.subarray(0, bytesRead);
		// Cut at a line end, which is one byte in UTF-8, so no character is split.
		const end = bytes.lastIndexOf(0x0A) + 1;
		return { whole: bytes.subarray(0, end).toString('utf8'), rest: bytes.subarray(end).toString('utf8'), offset: offset + end };
	} catch {
		return { whole: '', rest: '', offset };
	} finally {
		await handle.close().catch(() => undefined);
	}
}

/** A count as a person reads it: 950, 12.4K, 3.1M. */
export function shortCount(value: number): string {
	if (value < 1_000) {
		return String(Math.round(value));
	}
	const [scaled, unit] = value < 999_500 ? [value / 1_000, 'K'] : [value / 1_000_000, 'M'];
	return `${scaled < 100 ? scaled.toFixed(1).replace(/\.0$/, '') : Math.round(scaled)}${unit}`;
}
