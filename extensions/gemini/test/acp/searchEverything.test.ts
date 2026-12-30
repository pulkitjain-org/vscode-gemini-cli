/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { describe, expect, it } from 'vitest';
import type { ChatMatch } from '../../src/acp/chatSearch';
import { chatMessageHits, matchAgents, plainSnippet, type SearchedAgent } from '../../src/acp/searchEverything';

const agent = (id: string, title: string, createdAt: number, updatedAt = createdAt): SearchedAgent => ({ id, title, project: 'shop', createdAt, updatedAt });
const match = (itemId: string, at: number | undefined, phrase: boolean, fingerprint = 'the SOW says so', who: 'user' | 'agent' = 'agent'): ChatMatch =>
	({ itemId, who, snippet: fingerprint, fingerprint, ...(at === undefined ? {} : { at }), phrase });

describe('searchEverything', () => {
	it('finds agents by their title: the whole phrase, then every word, the latest used first', () => {
		const agents = [agent('a', 'SOW   review for reporting', 1, 5), agent('b', 'Review the reporting SOW', 2, 9), agent('c', 'Cart totals', 3), agent('d', 'Draft: sow review', 4, 7)];
		expect([
			matchAgents(agents, 'sow review').map(found => found.id),
			matchAgents(agents, 'SOW').map(found => found.id),
			matchAgents(agents, 'review totals'),
			matchAgents(agents, '  '),
		]).toEqual([['d', 'a', 'b'], ['b', 'd', 'a'], [], []]);
	});

	it('shows a snippet without its Markdown marks', () => {
		expect([
			plainSnippet('\u2026**Requirements & Initial SOW Scope** The ***vca*** job in `ci.yml`\u2026'),
			plainSnippet('## Scope ### Out of scope: 2 * 3 and snake_case stay'),
		]).toEqual([
			'\u2026Requirements & Initial SOW Scope The vca job in ci.yml\u2026',
			'Scope Out of scope: 2 * 3 and snake_case stay',
		]);
	});

	it('lists the chats\' matches as one list, a message a fork shares with its parent once, under the parent', () => {
		const agents = new Map([agent('parent', 'CI setup', 1), agent('fork', 'CI setup', 2), agent('other', 'Cart', 3)].map(each => [each.id, each]));
		const hits = chatMessageHits({
			chats: [
				{ agent: 'fork', matches: [match('f9', 900, true, 'only in the fork'), match('f1', 100, true), match('f0', 50, false, 'sow, they say')] },
				{ agent: 'parent', matches: [match('p1', 100, true), match('p5', 500, true, 'only in the parent'), match('p0', 50, false, 'sow, they say')] },
				{ agent: 'other', matches: [match('o1', undefined, true), match('o2', undefined, true)] },
			],
			searched: 3,
			terms: ['sow'],
		}, agents);
		expect(hits.map(hit => `${hit.agent}:${hit.match.itemId}`)).toEqual(['fork:f9', 'parent:p5', 'parent:p1', 'other:o1', 'other:o2', 'parent:p0']);
	});
});
