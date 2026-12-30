/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// What the search popup asks of the extension (`_gemini.search` and
// `_gemini.searchOpen`; the workbench's geminiSearch.ts draws the popup):
// the agents a query names, the messages that have it in every agent's saved
// chat (chatSearch.ts) and the window's files by name, each as a row ready to
// show; and opening the row chosen.

import * as vscode from 'vscode';
import { ChatSearch, type ChatMatch } from '../acp/chatSearch';
import type { TranscriptItem } from '../acp/chatTranscript';
import type { FileMatch } from '../acp/folderFiles';
import { chatMessageHits, matchAgents, plainSnippet, type SearchedAgent } from '../acp/searchEverything';
import { relativeTime } from './displayText';

/** How many rows of each kind go to the popup; `totals` says how many there are. */
const shownAgents = 20;
const shownChats = 50;
const shownFiles = 30;
/** How much of an agent's title stands beside a chat's match. */
const detailTitleLength = 28;

/** What a row opens, handed back by the popup as it was sent. */
export type SearchTarget =
	| { readonly kind: 'agent'; readonly agent: string }
	| { readonly kind: 'chat'; readonly agent: string; readonly itemId: string; readonly fingerprint: string; readonly terms: readonly string[] }
	| { readonly kind: 'file'; readonly path: string };

/** A row of the popup: `label` is what the query's words are marked in. */
export interface SearchRow {
	readonly label: string;
	readonly detail: string;
	readonly open: SearchTarget;
}

/** The popup's rows for a query, by kind; the same shape as the workbench's `GeminiSearchResults`. */
export interface SearchRows {
	/** The phrase, then its words, as they were looked for. */
	readonly terms: readonly string[];
	readonly agents: readonly SearchRow[];
	readonly chats: readonly SearchRow[];
	readonly files: readonly SearchRow[];
	readonly totals: { readonly agents: number; readonly chats: number; readonly files: number };
}

export interface UniversalSearchHost {
	/** Every agent in the pane, in any project. */
	agents(): readonly SearchedAgent[];
	/** The conversation of an agent open in this window. */
	conversation(agent: string): readonly TranscriptItem[] | undefined;
	/** The window's files whose name or path has the query. */
	files(query: string, limit: number): Promise<readonly FileMatch[]>;
	openAgent(agent: string): Promise<void>;
	/** Opens the agent's chat at the message; `terms` are marked in it. */
	openAt(agent: string, match: Pick<ChatMatch, 'itemId' | 'fingerprint'>, terms: readonly string[]): Promise<void>;
}

const short = (title: string) => title.length > detailTitleLength ? `${title.slice(0, detailTitleLength - 1).trimEnd()}\u2026` : title;

export class UniversalSearch {

	private readonly chats: ChatSearch;
	/** Counts the searches: the popup asks again with each key and drops the answers a later one overtook. */
	private asked = 0;

	constructor(directory: string, private readonly host: UniversalSearchHost) {
		this.chats = new ChatSearch(directory);
	}

	async search(query: string): Promise<SearchRows> {
		const agents = this.host.agents();
		const byId = new Map(agents.map(agent => [agent.id, agent]));
		const now = Date.now();
		const asked = ++this.asked;
		const [found, files] = await Promise.all([
			this.chats.search(agents.map(agent => agent.id), query, agent => this.host.conversation(agent), () => asked === this.asked),
			query.trim() ? this.host.files(query.trim(), shownFiles + 1).catch(() => []) : [],
		]);
		const named = matchAgents(agents, query);
		const messages = chatMessageHits(found, byId);
		return {
			terms: found.terms,
			agents: named.slice(0, shownAgents).map(agent => ({
				label: agent.title,
				detail: [agent.project, relativeTime(agent.updatedAt, now)].filter(Boolean).join(' \u00b7 '),
				open: { kind: 'agent', agent: agent.id },
			})),
			chats: messages.slice(0, shownChats).map(({ agent, match }) => ({
				label: match.who === 'user' ? vscode.l10n.t("You: {0}", plainSnippet(match.snippet)) : vscode.l10n.t("Gemini: {0}", plainSnippet(match.snippet)),
				detail: [short(byId.get(agent)?.title ?? ''), match.at === undefined ? '' : relativeTime(match.at, now)].filter(Boolean).join(' \u00b7 '),
				open: { kind: 'chat', agent, itemId: match.itemId, fingerprint: match.fingerprint, terms: found.terms },
			})),
			files: files.slice(0, shownFiles).map(file => ({
				label: file.relative,
				detail: vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders.length > 1 ? vscode.workspace.getWorkspaceFolder(vscode.Uri.file(file.path))?.name ?? '' : '',
				open: { kind: 'file', path: file.path },
			})),
			// The file list stops one past what is shown: more than that is "more", not a count.
			totals: { agents: named.length, chats: messages.length, files: files.length },
		};
	}

	/** Opens what a row stands for; anything else the popup might send is ignored. */
	async open(target: SearchTarget | undefined): Promise<void> {
		if (target?.kind === 'agent' && typeof target.agent === 'string') {
			await this.host.openAgent(target.agent);
		} else if (target?.kind === 'chat' && typeof target.agent === 'string' && typeof target.itemId === 'string' && typeof target.fingerprint === 'string') {
			await this.host.openAt(target.agent, target, Array.isArray(target.terms) ? target.terms.filter(term => typeof term === 'string') : []);
		} else if (target?.kind === 'file' && typeof target.path === 'string') {
			await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(target.path));
		}
	}
}
