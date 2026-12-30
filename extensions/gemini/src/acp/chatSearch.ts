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
		(isPhrase ? whole : apart).push({
			itemId: message.itemId, who: message.who, snippet: snippetOf(message.text, start, length), fingerprint: message.text.slice(0, fingerprintLength),
			...(message.at === undefined ? {} : { at: message.at }), phrase: isPhrase,
		});
	}
	return [...whole, ...apart];
}

/** The chats in the order they are listed: one with the whole phrase before one without, then the newer match first. */
export function rankChats(chats: readonly ChatHits[]): ChatHits[] {
	const newest = (chat: ChatHits) => Math.max(0, ...chat.matches.map(match => match.at ?? 0));
	return [...chats].sort((a, b) => Number(b.matches[0].phrase) - Number(a.matches[0].phrase) || newest(b) - newest(a));
}

/**
 * The search over the saved chats in `directory`. A chat's messages are kept
 * from one search to the next, and read again when its file has changed.
 */
export class ChatSearch {

	private readonly read = new Map<string, { readonly mtimeMs: number; readonly size: number; readonly messages: readonly Message[] }>();

	constructor(private readonly directory: string) { }

	/**
	 * Searches the chats of `agents`. `live` gives the conversation of an agent
	 * open in this window, which may be ahead of its file. An agent whose
	 * session started before its chat was shown has none yet: its file is read.
	 */
	async search(agents: readonly string[], query: string, live: (agent: string) => readonly TranscriptItem[] | undefined = () => undefined): Promise<ChatSearchResult> {
		const { phrase, words } = searchTerms(query);
		const chats: ChatHits[] = [];
		await Promise.all(agents.map(async agent => {
			const open = live(agent);
			const matches = matchMessages(open?.length ? messagesOf(open) : await this.messages(agent), query);
			if (matches.length) {
				chats.push({ agent, matches });
			}
		}));
		// The order the files were read in is no order: the same search lists the same way.
		chats.sort((a, b) => agents.indexOf(a.agent) - agents.indexOf(b.agent));
		return { chats: rankChats(chats), searched: agents.length, terms: phrase ? [phrase, ...words.filter(word => word !== phrase)] : [] };
	}

	/** The saved chat's messages; none when it has no file, or one that cannot be read. Never changes the file. */
	private async messages(agent: string): Promise<readonly Message[]> {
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
