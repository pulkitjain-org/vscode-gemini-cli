/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import type { ChatTranscript } from '../../acp/chatTranscript';
import { errorMessage } from '../../acp/errors';
import { type SideExchange, sideHistory } from '../../acp/sideChat';
import type { SlashCommand } from '../../acp/slashCommands';
import type { FromWebview, ToWebview } from '../chatProtocol';
import { extensionChunk } from '../lazyFeature';
import { sideAbout } from './chatHtml';
import type { ChatControllerOptions } from './chatOptions';
import type { SideAnswer } from './sideAnswer';

/** How a side question is answered (sideAnswer.ts), from dist/onDemand.js with the first one. */
const onDemand = extensionChunk<typeof import('../../onDemand')>('onDemand');

export type SideMessage = Extract<FromWebview, { readonly type: 'sideAsk' | 'sideCancel' }>;

/** The `/btw` command in the "/" menu. */
export function sideCommand(): SlashCommand {
	return { name: 'btw', description: sideAbout(), source: 'app' };
}

/**
 * Side questions: answered from the conversation by a quick request, while
 * the agent keeps working, and never added to its history; with Read the
 * code too, read-only workers read the agent's folder instead
 * (sideAnswer.ts). `/btw`'s exchanges stay here, for later questions, until
 * the chat closes. The agent's Side Chat page (sideChatPage.ts) asks through
 * `answer` and keeps its own.
 */
export class ChatSide {

	private readonly exchanges: SideExchange[] = [];
	private running: AbortController | undefined;
	/** The question being answered, for the panel to be told when it is stopped. */
	private asking: { readonly id: number; readonly question: string } | undefined;
	private nextId = 1;

	constructor(
		private readonly options: ChatControllerOptions,
		private readonly transcript: ChatTranscript,
		private readonly isBusy: () => boolean,
		private readonly post: (message: ToWebview) => void,
		/** Forks the agent into one that starts with `question`. */
		readonly fork: (question: string) => void,
	) { }

	onMessage(message: SideMessage): void {
		switch (message.type) {
			case 'sideAsk':
				void this.ask(message.question, message.readCode);
				break;
			case 'sideCancel': {
				// Stop: the answer under way ends here, and the panel is told, or it went on showing "Answering" with Stop.
				const asking = this.asking;
				this.cancel();
				if (asking) {
					this.post({ type: 'side', ...asking, state: 'error', text: vscode.l10n.t("Stopped.") });
				}
				break;
			}
		}
	}

	/** Opens the side panel in the view, empty or asking `question` at once. */
	open(question?: string): void {
		if (question?.trim()) {
			void this.ask(question);
		} else {
			this.post({ type: 'side', id: 0, state: 'open' });
		}
	}

	/** Whether Read the code too is offered: workers can read the agent's folder. */
	get readsCode(): boolean {
		return !!this.options.research;
	}

	/** Answers `question` about the conversation as it is now, after `earlier`; undefined once `signal` stopped it. */
	async answer(question: string, earlier: readonly SideExchange[], readCode: boolean, signal: AbortSignal, onText: (text: string) => void): Promise<SideAnswer> {
		try {
			return await onDemand().sideAnswer({ enhancer: this.options.enhancer, research: this.options.research, items: this.transcript.items, busy: this.isBusy(), question, earlier, readCode, signal, onText });
		} catch (err) {
			return { error: errorMessage(err) };
		}
	}

	/** Puts `text` in the chat's message box, to edit and send. */
	draft(text: string): void {
		this.post({ type: 'draft', text });
	}

	/** Asks `question`; one at a time, so a new question stops the one before. With `readCode`, workers read the code first. */
	async ask(question: string, readCode = false): Promise<void> {
		question = question.trim();
		if (!question) {
			return;
		}
		this.cancel();
		const running = this.running = new AbortController();
		const id = this.nextId++;
		this.asking = { id, question };
		this.post({ type: 'side', id, state: 'asked', question });
		// The answer streams in as the text so far; posting each piece is cheap next to the model's pace.
		const result = await this.answer(question, this.exchanges, readCode, running.signal, text => this.post({ type: 'side', id, state: 'text', text }));
		if (this.running !== running) {
			return;
		}
		this.running = undefined;
		this.asking = undefined;
		if (!result) {
			return;
		}
		if (result.error !== undefined) {
			this.post({ type: 'side', id, state: 'error', question, text: result.error });
			return;
		}
		this.exchanges.push({ question, answer: result.answer });
		this.exchanges.splice(0, Math.max(0, this.exchanges.length - sideHistory));
		this.post({ type: 'side', id, state: 'done', question, text: result.answer });
	}

	cancel(): void {
		this.running?.abort();
		this.running = undefined;
		this.asking = undefined;
	}

	dispose(): void {
		this.cancel();
	}
}
