/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The search popup's chats (host/universalSearch.ts): one search over every agent's saved conversation
// (transcriptStore.ts' files). It reads what the user wrote and what the
// agent answered, not thoughts or tool output. The whole phrase is looked
// for first, ignoring case and runs of spaces; a message that has every
// word of it counts too, after those. The files are small (a chat keeps
// its last 300 items), so they are read as they are, each once until it
// changes, and nothing is indexed.

import { readFile, stat } from 'node:fs/promises';
import * as path from 'node:path';
import type { TranscriptItem } from './chatTranscript';

/** How much of a message a result shows, the match about a third of the way in. */
const snippetLength = 110;
const snippetLead = 36;
/** How much of a message's start goes with a match, for the chat to find the message when its id has changed. */
const fingerprintLength = 120;

/** A message that matched. */
export interface ChatMatch {
	readonly itemId: string;
	readonly who: 'user' | 'agent';
	/** The message in one line around the match, with an ellipsis where it is cut. */
	readonly snippet: string;
	/** The message's start, spaces squashed. */
	readonly fingerprint: string;
	/** When its turn's prompt was sent; unset for a chat replayed from the CLI's session, which has no times. */
	readonly at?: number;
	/** Whether the whole phrase is in it, rather than its words apart. */
	readonly phrase: boolean;
}

/** One chat's matches: the whole phrase first, then the newest first. */
export interface ChatHits {
	readonly agent: string;
	readonly matches: readonly ChatMatch[];
}

export interface ChatSearchResult {
	/** The chats with a match: those with the whole phrase first, then by their newest match. */
	readonly chats: readonly ChatHits[];
	/** How many chats were read. */
	readonly searched: number;
	/** The phrase and its words as they were looked for, for the chat to mark. */
	readonly terms: readonly string[];
}

interface Message {
	readonly itemId: string;
	readonly who: 'user' | 'agent';
	/** The text with each run of spaces as one. */
	readonly text: string;
	readonly lower: string;
	readonly at?: number;
}

/** A run of spaces as one, and none at the ends. */
function squash(text: string): string {
	return text.replace(/\s+/g, ' ').trim();
}

/** The phrase as it is looked for, and its words (letters, digits and `_`, as the workspace index splits a query). */
export function searchTerms(query: string): { readonly phrase: string; readonly words: readonly string[] } {
	const phrase = squash(query).toLowerCase();
	return { phrase, words: [...new Set(phrase.match(/[\p{L}\p{N}_]+/gu) ?? [])] };
}

/** What a chat's items say, in order: the prompts and the answers that have words. */
export function messagesOf(items: readonly TranscriptItem[]): Message[] {
	const messages: Message[] = [];
	let at: number | undefined;
	for (const item of items) {
		if (item.kind !== 'user' && item.kind !== 'agent') {
			continue;
		}
		if (item.kind === 'user') {
			at = item.at;
		}
		const text = squash(item.text);
		if (text) {
			messages.push({ itemId: item.id, who: item.kind, text, lower: text.toLowerCase(), ...(at === undefined ? {} : { at }) });
		}
	}
	return messages;
}

/** `text` around `[start, start + length)`, cut at word ends where it can be. */
export function snippetOf(text: string, start: number, length: number): string {
	if (text.length <= snippetLength) {
		return text;
	}
	let from = Math.max(0, Math.min(start - snippetLead, text.length - snippetLength));
	if (from > 0) {
		const space = text.indexOf(' ', from);
		from = space !== -1 && space < start ? space + 1 : from;
	}
	let to = Math.min(text.length, Math.max(from + snippetLength, start + length));
	if (to < text.length) {
		const space = text.lastIndexOf(' ', to);
		to = space > start + length ? space : to;
	}
	return `${from > 0 ? '\u2026' : ''}${text.slice(from, to)}${to < text.length ? '\u2026' : ''}`;
}

/** The messages `query` is in: the whole phrase first, then every word of it; the newest first in each. */
export function matchMessages(messages: readonly Message[], query: string): ChatMatch[] {
	const { phrase, words } = searchTerms(query);
	if (!phrase) {
		return [];
	}
	const whole: ChatMatch[] = [];
	const apart: ChatMatch[] = [];
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i];
		let start = message.lower.indexOf(phrase);
		let length = phrase.length;
		const isPhrase = start !== -1;
		if (!isPhrase) {
			if (words.length < 2 || !words.every(word => message.lower.includes(word))) {
				continue;
			}
			start = Math.min(...words.map(word => message.lower.indexOf(word)));
			length = words.find(word => message.lower.startsWith(word, start))?.length ?? 0;
		}
		const text = message.text;
		(isPhrase ? whole : apart).push({
			itemId: message.itemId, who: message.who, fingerprint: text.slice(0, fingerprintLength),
			...(message.at === undefined ? {} : { at: message.at }), phrase: isPhrase,
			// Cut when a row shows it: one letter is in nearly every message, and a handful are listed.
			get snippet() { return snippetOf(text, start, length); },
		});
	}
	return [...whole, ...apart];
}

/** The chats in the order they are listed: one with the whole phrase before one without, then the newer match first. */
export function rankChats(chats: readonly ChatHits[]): ChatHits[] {
	const newest = (chat: ChatHits) => Math.max(0, ...chat.matches.map(match => match.at ?? 0));
	return [...chats].sort((a, b) => Number(b.matches[0].phrase) - Number(a.matches[0].phrase) || newest(b) - newest(a));
}

/** How many chat files are read at a time. */
const readsAtOnce = 8;
/** How long after the last search the chats' text is kept. */
const keepMs = 60_000;

/** Runs `run` after `ms`, unless what it returns is called first. */
type Later = (run: () => void, ms: number) => () => void;

const later: Later = (run, ms) => {
	const timer = setTimeout(run, ms);
	// Nothing waits for it: it must not keep the process alive.
	timer.unref();
	return () => clearTimeout(timer);
};

/**
 * The search over the saved chats in `directory`. A chat's messages are kept
 * from one search to the next, and read again when its file has changed; a
 * minute after the last search they are let go, since the popup is closed by
 * then and every chat's text would stay in memory until the window does.
 */
export class ChatSearch {

	private readonly read = new Map<string, { readonly mtimeMs: number; readonly size: number; readonly messages: readonly Message[] }>();
	/** The files being read: searches that overlap (one a key) share the read, not each their own. */
	private readonly reading = new Map<string, Promise<readonly Message[]>>();
	/** The open chats as last flattened, by how many items they had and how long the last was, which is all that changes as an answer streams. */
	private readonly open = new Map<string, { readonly key: string; readonly messages: readonly Message[] }>();
	private forget: (() => void) | undefined;

	constructor(private readonly directory: string, private readonly after: Later = later) { }

	/** How many chats' messages are held, for the tests. */
	get kept(): number {
		return this.read.size + this.open.size;
	}

	/**
	 * Searches the chats of `agents`. `live` gives the conversation of an agent
	 * open in this window, which may be ahead of its file. An agent whose
	 * session started before its chat was shown has none yet: its file is read.
	 * `current` says whether the answer is still wanted: once a later key has
	 * overtaken the search, no more files are read for it and what it returns
	 * is not whole.
	 */
	async search(agents: readonly string[], query: string, live: (agent: string) => readonly TranscriptItem[] | undefined = () => undefined, current: () => boolean = () => true): Promise<ChatSearchResult> {
		const { phrase, words } = searchTerms(query);
		this.forget?.();
		this.forget = undefined;
		const found: (ChatHits | undefined)[] = [];
		let next = 0;
		// A few at a time: the files are parsed on the process that also serves the chats that are streaming.
		await Promise.all(Array.from({ length: Math.min(readsAtOnce, agents.length) }, async () => {
			while (next < agents.length && current()) {
				const at = next++;
				const agent = agents[at];
				const open = live(agent);
				const matches = matchMessages(open?.length ? this.opened(agent, open) : await this.messages(agent), query);
				if (matches.length) {
					// The order the files were read in is no order: the same search lists the same way.
					found[at] = { agent, matches };
				}
			}
		}));
		this.forget ??= this.after(() => {
			this.read.clear();
			this.open.clear();
		}, keepMs);
		return { chats: rankChats(found.filter(chat => !!chat)), searched: agents.length, terms: phrase ? [phrase, ...words.filter(word => word !== phrase)] : [] };
	}

	/** An open chat's messages, flattened again only when it has changed. */
	private opened(agent: string, items: readonly TranscriptItem[]): readonly Message[] {
		const last = items[items.length - 1] as { readonly id: string; readonly text?: string };
		const key = `${items.length} ${last.text?.length} ${last.id}`;
		const known = this.open.get(agent);
		if (known?.key === key) {
			return known.messages;
		}
		const messages = messagesOf(items);
		this.open.set(agent, { key, messages });
		return messages;
	}

	/** The saved chat's messages; none when it has no file, or one that cannot be read. Never changes the file. */
	private messages(agent: string): Promise<readonly Message[]> {
		let reading = this.reading.get(agent);
		if (!reading) {
			reading = this.load(agent).finally(() => this.reading.delete(agent));
			this.reading.set(agent, reading);
		}
		return reading;
	}

	private async load(agent: string): Promise<readonly Message[]> {
		const file = path.join(this.directory, `${agent}.json`);
		try {
			const { mtimeMs, size } = await stat(file);
			const known = this.read.get(agent);
			if (known && known.mtimeMs === mtimeMs && known.size === size) {
				return known.messages;
			}
			const stored = JSON.parse(await readFile(file, 'utf8')) as { readonly items?: unknown };
			const items = Array.isArray(stored?.items) ? stored.items.filter((item): item is TranscriptItem => !!item && typeof item === 'object' && typeof (item as TranscriptItem).id === 'string' && typeof (item as { text?: unknown }).text === 'string') : [];
			const messages = messagesOf(items);
			this.read.set(agent, { mtimeMs, size, messages });
			return messages;
		} catch {
			this.read.delete(agent);
			return [];
		}
	}
}
