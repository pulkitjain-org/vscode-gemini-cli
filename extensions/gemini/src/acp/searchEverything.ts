/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The search popup's agents and chats (the workbench's geminiSearch.ts draws
// it; host/universalSearch.ts answers it): which agents a query names, and
// the chats' matches (chatSearch.ts) as one list, a message that several
// chats share listed once.

import { searchTerms, type ChatMatch, type ChatSearchResult } from './chatSearch';

/** An agent the popup can find, by its title or by what its chat says. */
export interface SearchedAgent {
	readonly id: string;
	readonly title: string;
	/** Its workspace folder's name. */
	readonly project: string;
	readonly createdAt: number;
	readonly updatedAt: number;
}

/** A chat's message that matched, with the agent it is in. */
export interface ChatMessageHit {
	readonly agent: string;
	readonly match: ChatMatch;
}

/**
 * A match's snippet without the marks of the answer's Markdown, which a row shows as they are: emphasis (`**`,
 * `***`), code ticks and a heading's `#`s. Single `*` and `_` stay: they are as often a product or a name.
 */
export function plainSnippet(snippet: string): string {
	return snippet.replace(/\*{2,3}|`+/g, '').replace(/(^|\s)#{1,6}\s+/g, '$1').replace(/\s{2,}/g, ' ');
}

/** The agents whose title has the whole phrase, then those with every word of it; the latest used first in each. */
export function matchAgents(agents: readonly SearchedAgent[], query: string): SearchedAgent[] {
	const { phrase, words } = searchTerms(query);
	if (!phrase) {
		return [];
	}
	const latestFirst = (a: SearchedAgent, b: SearchedAgent) => b.updatedAt - a.updatedAt;
	const whole: SearchedAgent[] = [];
	const apart: SearchedAgent[] = [];
	for (const agent of agents) {
		const title = agent.title.replace(/\s+/g, ' ').toLowerCase();
		if (title.includes(phrase)) {
			whole.push(agent);
		} else if (words.length > 1 && words.every(word => title.includes(word))) {
			apart.push(agent);
		}
	}
	return [...whole.sort(latestFirst), ...apart.sort(latestFirst)];
}

/**
 * The chats' matches as one list: messages with the whole phrase first, then
 * the newest first. A fork starts with its parent's conversation, so the same
 * message (who said it, when its turn began, how it starts) is in both chats:
 * it is listed once, under the agent made first.
 */
export function chatMessageHits(result: ChatSearchResult, agents: ReadonlyMap<string, SearchedAgent>): ChatMessageHit[] {
	const hits: ChatMessageHit[] = [];
	const shared = new Map<string, number>();
	const madeAt = (agent: string) => agents.get(agent)?.createdAt ?? Number.MAX_SAFE_INTEGER;
	for (const chat of result.chats) {
		for (const match of chat.matches) {
			const key = match.at === undefined ? undefined : `${match.who} ${match.at} ${match.fingerprint}`;
			const known = key === undefined ? undefined : shared.get(key);
			if (known === undefined) {
				if (key !== undefined) {
					shared.set(key, hits.length);
				}
				hits.push({ agent: chat.agent, match });
			} else if (madeAt(chat.agent) < madeAt(hits[known].agent)) {
				hits[known] = { agent: chat.agent, match };
			}
		}
	}
	// A stable sort: within the same time, the order the chats were listed in.
	return hits.sort((a, b) => Number(b.match.phrase) - Number(a.match.phrase) || (b.match.at ?? 0) - (a.match.at ?? 0));
}
