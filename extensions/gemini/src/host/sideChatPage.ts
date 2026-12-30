/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// An agent's Side Chat page, opened from the Side Chat link of its chat's
// side column, in the agent's side group: side questions about the agent's
// conversation as a thread that stays, answered while the agent keeps
// working and never added to its history. The threads are kept with the
// agent (src/acp/sideChats.ts) and forgotten with it. `/btw`'s panel in the
// chat (chat/chatSide.ts) is the quick way to ask one question; both answer
// the same way (chat/sideAnswer.ts), through the agent's chat. In
// dist/pages.js, loaded the first time a Side Chat opens: what it needs of
// the agents comes through `SideChatHost`.

import * as vscode from 'vscode';
import { sideHistory, sideSteeringDraft, type SideExchange } from '../acp/sideChat';
import { currentThread, readSideChats, type SideChats, sideChatsKey, threadRows, withCurrent, withExchange, withNewThread, withoutThread } from '../acp/sideChats';
import type { SideAnswer } from './chat/sideAnswer';
import { PagePanel, PageShell } from './pagePanel';
import type { FromSideChat, SideChatStrings, SidePending, ToSideChat } from './sideChatProtocol';

/** What the page asks of the agent's chat (`ChatSide`). */
export interface SideChatAgent {
	readonly readsCode: boolean;
	answer(question: string, earlier: readonly SideExchange[], readCode: boolean, signal: AbortSignal, onText: (text: string) => void): Promise<SideAnswer>;
	/** Puts `text` in the agent's message box. */
	draft(text: string): void;
	/** Forks the agent into one that starts with `question`. */
	fork(question: string): void;
}

/** What an agent's Side Chat page needs of the agents. */
export interface SideChatHost {
	readonly extensionUri: vscode.Uri;
	/** Where each agent's side chats are kept. */
	readonly state: vscode.Memento;
	/** The agent's side column, where the page opens. */
	column(agentId: string): Promise<vscode.ViewColumn>;
	/** The agent's chat; undefined while the agent is not running in this window. */
	chat(agentId: string): SideChatAgent | undefined;
	/** Brings the agent's chat to the front, for Send to Agent. */
	showChat(agentId: string): void;
	/** The agent's page opened or closed, which its chat's side column shows. */
	changed(agentId: string): void;
}

export class SideChatPages implements vscode.Disposable {

	/** Each agent's page, so the Side Chat link shows the same one again. */
	private readonly pages = new Map<string, SideChatPage>();

	constructor(private readonly host: SideChatHost) { }

	/** Opens `agentId`'s Side Chat in its side group, or shows it again; `exchange` joins its current thread. */
	async open(agentId: string, exchange?: SideExchange): Promise<void> {
		let page = this.pages.get(agentId);
		if (page) {
			page.reveal();
		} else {
			const column = await this.host.column(agentId);
			// Two clicks in a row: the first one's page is the page.
			page = this.pages.get(agentId);
			if (!page) {
				const made = page = new SideChatPage(this.host, agentId, column);
				this.pages.set(agentId, made);
				made.onDidDispose(() => {
					this.pages.delete(agentId);
					this.host.changed(agentId);
				});
				this.host.changed(agentId);
			}
		}
		if (exchange) {
			page.add(exchange);
		}
	}

	isOpen(agentId: string): boolean {
		return this.pages.has(agentId);
	}

	/** Closes `agentId`'s page, when the agent goes. */
	close(agentId: string): void {
		this.pages.get(agentId)?.dispose();
	}

	dispose(): void {
		for (const page of [...this.pages.values()]) {
			page.dispose();
		}
		this.pages.clear();
	}
}

class SideChatPage implements vscode.Disposable {

	private readonly page: PagePanel<ToSideChat, FromSideChat>;
	readonly onDidDispose: vscode.Event<void>;
	private chats: SideChats;
	private pending: SidePending | undefined;
	/** The question being answered. */
	private running: AbortController | undefined;

	constructor(private readonly host: SideChatHost, private readonly agentId: string, column: vscode.ViewColumn) {
		this.chats = readSideChats(host.state.get(sideChatsKey(agentId)), Date.now());
		this.page = new PagePanel<ToSideChat, FromSideChat>(host.extensionUri, { viewType: 'gemini.sideChat', title: vscode.l10n.t("Side Chat"), icon: new vscode.ThemeIcon('comment'), column: { viewColumn: column, preserveFocus: false }, retainContextWhenHidden: true }, shell(), message => this.onMessage(message));
		this.onDidDispose = this.page.onDidDispose;
		this.page.onDidDispose(() => this.stop());
	}

	reveal(): void {
		this.page.reveal();
	}

	dispose(): void {
		this.page.dispose();
	}

	/** An exchange `/btw`'s panel answered, continued here. */
	add(exchange: SideExchange): void {
		const last = currentThread(this.chats).exchanges.at(-1);
		if (last?.question !== exchange.question || last.answer !== exchange.answer) {
			this.save(withExchange(this.chats, exchange, Date.now()));
		}
		this.postView();
	}

	private onMessage(message: FromSideChat): void {
		switch (message.type) {
			case 'ready':
				this.postView();
				break;
			case 'ask':
				void this.ask(message.question, message.readCode === true);
				break;
			case 'retry':
				if (this.pending?.failed) {
					void this.ask(this.pending.question, this.pending.readCode);
				}
				break;
			case 'stop':
				this.stop();
				this.postView();
				break;
			case 'newThread':
				this.show(withNewThread(this.chats, Date.now()));
				break;
			case 'openThread':
				if (message.id === this.chats.current) {
					// Back to the thread already open: its question being answered carries on.
					this.postView();
				} else {
					this.show(withCurrent(this.chats, message.id));
				}
				break;
			case 'removeThread':
				// Removing another thread leaves the question being answered alone.
				if (message.id === this.chats.current) {
					this.show(withoutThread(this.chats, message.id, Date.now()));
				} else {
					this.save(withoutThread(this.chats, message.id, Date.now()));
					this.postView();
				}
				break;
			case 'sendToAgent': {
				const exchange = currentThread(this.chats).exchanges[message.index];
				const chat = this.host.chat(this.agentId);
				if (exchange && chat) {
					chat.draft(sideSteeringDraft(exchange));
					this.host.showChat(this.agentId);
				}
				break;
			}
			case 'fork': {
				const exchange = currentThread(this.chats).exchanges[message.index];
				if (exchange) {
					this.host.chat(this.agentId)?.fork(exchange.question);
				}
				break;
			}
			case 'close':
				this.dispose();
				break;
		}
	}

	/** Another thread, or a new one: the question being answered belonged to the one before. */
	private show(chats: SideChats): void {
		this.stop();
		this.save(chats);
		this.postView();
	}

	private save(chats: SideChats): void {
		if (chats !== this.chats) {
			this.chats = chats;
			void this.host.state.update(sideChatsKey(this.agentId), chats);
		}
	}

	/** Asks `question` in the current thread; one at a time, so a new question stops the one before. */
	private async ask(question: string, readCode: boolean): Promise<void> {
		question = question.trim();
		if (!question) {
			return;
		}
		this.stop();
		const chat = this.host.chat(this.agentId);
		if (!chat) {
			this.pending = { question, readCode, text: vscode.l10n.t("Open the agent's chat to ask about it."), failed: true };
			this.postView();
			return;
		}
		const running = this.running = new AbortController();
		this.pending = { question, readCode, text: '', failed: false };
		this.postView();
		const earlier = currentThread(this.chats).exchanges.slice(-sideHistory);
		const result = await chat.answer(question, earlier, readCode, running.signal, text => {
			if (this.running === running) {
				this.pending = { question, readCode, text, failed: false };
				this.page.post({ type: 'progress', text });
			}
		});
		if (this.running !== running) {
			return;
		}
		this.running = undefined;
		if (!result) {
			this.pending = undefined;
		} else if (result.error !== undefined) {
			this.pending = { question, readCode, text: result.error, failed: true };
		} else {
			this.pending = undefined;
			this.save(withExchange(this.chats, { question, answer: result.answer }, Date.now()));
		}
		this.postView();
	}

	/** Stops the question being answered and drops it, with one that failed. */
	private stop(): void {
		this.running?.abort();
		this.running = undefined;
		this.pending = undefined;
	}

	private postView(): void {
		this.page.post({
			type: 'view',
			view: {
				exchanges: currentThread(this.chats).exchanges,
				...this.pending ? { pending: this.pending } : {},
				threads: threadRows(this.chats),
				current: this.chats.current,
				readsCode: this.host.chat(this.agentId)?.readsCode ?? false,
			},
		});
	}
}

function shell(): PageShell {
	// The Markdown renderer is a chunk of its own (media/draftMarkdown.js), loaded by the page's script.
	return { script: 'sideChatPage.js', styles: ['sideChatPage.css'], title: vscode.l10n.t("Side Chat"), bodyClass: 'side-chat-page', strings: sideChatStrings(), media: { 'draft-markdown': 'draftMarkdown.js' }, loadsMedia: true };
}

export function sideChatStrings(): SideChatStrings {
	return {
		title: vscode.l10n.t("Side Chat"),
		note: vscode.l10n.t("The agent keeps working"),
		newThread: vscode.l10n.t("New Side Chat"),
		earlier: vscode.l10n.t("Earlier Side Chats"),
		back: vscode.l10n.t("Back to the Side Chat"),
		close: vscode.l10n.t("Close Side Chat"),
		noEarlier: vscode.l10n.t("Side chats you had with this agent show up here."),
		threadMeta: vscode.l10n.t("{0} questions \u00b7 {1}"),
		oneQuestion: vscode.l10n.t("1 question \u00b7 {0}"),
		remove: vscode.l10n.t("Remove This Side Chat"),
		emptyTitle: vscode.l10n.t("Ask about this chat"),
		empty: vscode.l10n.t("Ask about the conversation so far: what the agent changed, why it chose something, what's left. It answers from the chat alone, without stopping the agent or adding to its history. What you ask here is kept with the agent."),
		placeholder: vscode.l10n.t("Ask about this chat"),
		ask: vscode.l10n.t("Ask"),
		answering: vscode.l10n.t("Answering..."),
		stop: vscode.l10n.t("Stop"),
		retry: vscode.l10n.t("Try Again"),
		sendToAgent: vscode.l10n.t("Send to Agent"),
		sendToAgentTip: vscode.l10n.t("Put the question and this answer in the message box, to edit and send to the agent"),
		fork: vscode.l10n.t("Fork into Agent"),
		forkTip: vscode.l10n.t("Look into it with tools, in a fork of this agent that starts with this question"),
		copy: vscode.l10n.t("Copy"),
		copied: vscode.l10n.t("Copied the answer"),
		readCode: vscode.l10n.t("Read the code too"),
		readCodeTip: vscode.l10n.t("Read-only workers read the agent's folder in parallel and report with sources. Slower than an answer from the chat, and uses more of your quota."),
	};
}
