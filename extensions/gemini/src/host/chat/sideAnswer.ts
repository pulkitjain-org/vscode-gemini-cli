/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// How a side question is answered, for the /btw panel (chatSide.ts) and the
// Side Chat page (sideChatPage.ts) alike: from the conversation by a quick
// request (src/acp/sideChat.ts), or, with Read the code too, by read-only
// workers that read the agent's folder in parallel (src/acp/research.ts),
// whose report is the answer. In dist/onDemand.js, loaded with the first side
// question: what it needs of the chat comes in `SideAsk`.

import * as vscode from 'vscode';
import type { TranscriptItem } from '../../acp/chatTranscript';
import { errorMessage } from '../../acp/errors';
import { defaultConcurrency, ResearchRun, type ResearchProgress } from '../../acp/research';
import { sideChatPrompt, type SideExchange } from '../../acp/sideChat';
import type { ChatEnhancer, ChatResearchHost } from './chatOptions';

export interface SideAsk {
	readonly enhancer: Pick<ChatEnhancer, 'ask'>;
	/** Set where workers can read the agent's folder. */
	readonly research?: ChatResearchHost;
	/** The conversation as the chat shows it. */
	readonly items: readonly TranscriptItem[];
	/** Whether the agent is in the middle of a turn. */
	readonly busy: boolean;
	readonly question: string;
	/** The side questions asked before this one, and their answers. */
	readonly earlier: readonly SideExchange[];
	readonly readCode?: boolean;
	/** Aborted when the question is stopped. */
	readonly signal: AbortSignal;
	/** The answer so far, or the workers' progress. */
	onText(text: string): void;
}

/** The answer, or why there is none; undefined when the question was stopped. */
export type SideAnswer = { readonly answer: string; readonly error?: undefined } | { readonly error: string; readonly answer?: undefined } | undefined;

export async function sideAnswer(ask: SideAsk): Promise<SideAnswer> {
	if (ask.readCode && ask.research) {
		return readCode(ask, ask.research);
	}
	const { system, prompt } = sideChatPrompt({ items: ask.items, question: ask.question, earlier: ask.earlier, busy: ask.busy });
	try {
		const answer = await ask.enhancer.ask(system, prompt, ask.signal, text => ask.signal.aborted || ask.onText(text));
		return ask.signal.aborted ? undefined : { answer };
	} catch (err) {
		// By name: this bundle has no copy of the enhancer's error class to tell it by (test/perf/chunks.test.ts).
		return ask.signal.aborted || (err as Error | undefined)?.name === 'EnhanceCancelledError' ? undefined : { error: vscode.l10n.t("Couldn't answer: {0}", errorMessage(err)) };
	}
}

/** The workers' progress as Markdown: the run's state, then a line per part of the question. */
function progressText(progress: ResearchProgress): string {
	const states: Readonly<Record<string, string>> = {
		planning: vscode.l10n.t("Splitting the question"),
		reading: vscode.l10n.t("Reading"),
		verifying: vscode.l10n.t("Checking the serious findings"),
		merging: vscode.l10n.t("Writing the report"),
		done: vscode.l10n.t("Done"),
		stopped: vscode.l10n.t("Stopped"),
		failed: vscode.l10n.t("Failed"),
	};
	const slices: Readonly<Record<string, string>> = { queued: vscode.l10n.t("queued"), reading: vscode.l10n.t("reading"), done: vscode.l10n.t("done"), failed: vscode.l10n.t("not finished") };
	const lines = progress.slices.map(slice => {
		const detail = slice.state === 'done' ? vscode.l10n.t("{0} findings", slice.findings)
			: slice.state === 'reading' ? vscode.l10n.t("{0} files read", slice.files)
				: slices[slice.state] ?? slice.state;
		return `- ${slice.state === 'done' ? '\u2713' : slice.state === 'failed' ? '\u2717' : '\u25CB'} ${slice.title}: ${detail}`;
	});
	return [`*${states[progress.state] ?? progress.state}* \u00b7 ${vscode.l10n.t("Read-only")}`, ...lines].join('\n');
}

async function readCode(ask: SideAsk, host: ChatResearchHost): Promise<SideAnswer> {
	let last: ResearchProgress = { state: 'planning', slices: [] };
	try {
		const run = new ResearchRun(ask.question, {
			runtime: host.runtime,
			cwd: host.cwd(),
			mcpServers: worker => host.mcpServers(worker),
			release: worker => host.release(worker),
			ask: (system, prompt, signal) => ask.enhancer.ask(system, prompt, signal),
			outline: await host.outline().catch(() => undefined),
			concurrency: defaultConcurrency,
			onProgress: progress => {
				last = progress;
				if (!ask.signal.aborted) {
					ask.onText(progressText(progress));
				}
			},
		});
		if (ask.signal.aborted) {
			return undefined;
		}
		const stop = () => run.stop();
		ask.signal.addEventListener('abort', stop, { once: true });
		const report = await run.run().finally(() => ask.signal.removeEventListener('abort', stop));
		if (ask.signal.aborted) {
			return undefined;
		}
		return last.state === 'stopped' ? { error: report } : { answer: report };
	} catch (err) {
		return ask.signal.aborted ? undefined : { error: vscode.l10n.t("Couldn't read the code: {0}", errorMessage(err)) };
	}
}
