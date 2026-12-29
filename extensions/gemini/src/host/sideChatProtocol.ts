/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The messages between an agent's Side Chat page (webview-src/sideChatPage.ts)
// and its host (sideChatPage.ts).

import type { SideExchange } from '../acp/sideChat';
import type { SideThreadRow } from '../acp/sideChats';

/** The question being answered, or the one that could not be. */
export interface SidePending {
	readonly question: string;
	readonly readCode: boolean;
	/** The answer so far, or why there is none. */
	readonly text: string;
	readonly failed: boolean;
}

export interface SideChatView {
	/** The current thread, oldest first. */
	readonly exchanges: readonly SideExchange[];
	readonly pending?: SidePending;
	/** Every thread with a question in it, newest first, for Earlier. */
	readonly threads: readonly SideThreadRow[];
	readonly current: number;
	/** Whether Read the code too is offered. */
	readonly readsCode: boolean;
}

export type ToSideChat =
	| { readonly type: 'view'; readonly view: SideChatView }
	/** The pending answer so far. */
	| { readonly type: 'progress'; readonly text: string };

export type FromSideChat =
	| { readonly type: 'ready' }
	| { readonly type: 'ask'; readonly question: string; readonly readCode?: boolean }
	| { readonly type: 'stop' }
	/** Asks the question that failed again. */
	| { readonly type: 'retry' }
	| { readonly type: 'newThread' }
	| { readonly type: 'openThread'; readonly id: number }
	| { readonly type: 'removeThread'; readonly id: number }
	/** The exchange at `index` of the current thread, into the agent's message box. */
	| { readonly type: 'sendToAgent'; readonly index: number }
	/** A fork of the agent that starts with that exchange's question. */
	| { readonly type: 'fork'; readonly index: number }
	/** Closes the page; its threads stay with the agent. */
	| { readonly type: 'close' };

export interface SideChatStrings {
	readonly title: string;
	readonly note: string;
	readonly newThread: string;
	readonly earlier: string;
	/** Back from Earlier to the current thread. */
	readonly back: string;
	readonly noEarlier: string;
	readonly close: string;
	/** `{0}` questions, and `{1}` the day of the latest. */
	readonly threadMeta: string;
	readonly oneQuestion: string;
	readonly remove: string;
	readonly emptyTitle: string;
	readonly empty: string;
	readonly placeholder: string;
	readonly ask: string;
	readonly answering: string;
	readonly stop: string;
	readonly retry: string;
	readonly sendToAgent: string;
	readonly sendToAgentTip: string;
	readonly fork: string;
	readonly forkTip: string;
	readonly copy: string;
	readonly copied: string;
	readonly readCode: string;
	readonly readCodeTip: string;
}
