/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { parseTraceFile, renderTrace, summarizeTrace, traceEnv } from '../acp/traceRecording';
import type { AgentService } from './agentService';
import type { setAgentEnvOverride } from './configuration';
import type { setTraceFile } from './traceCommand';

/**
 * What the recorder changes in the extension's own bundle: it runs from a
 * bundle of its own (src/onDemand.ts), whose copies of these modules' state
 * would be other ones.
 */
export interface TraceHost {
	/** The trace file the chat's per-turn readout reads (traceCommand.ts). */
	readonly setTraceFile: typeof setTraceFile;
	/** The environment the next agent process starts with. */
	readonly setAgentEnvOverride: typeof setAgentEnvOverride;
	/** The folder traces are written to: the extension's global storage, where Settings' Storage section counts and cleans them. */
	readonly dir: string;
}

/**
 * Gemini: Record Performance Trace. Restarts the agent once with the CLI's
 * own telemetry writing to a file in the extension's global storage, and on Stop restarts
 * it again without, then opens a summary of where each turn's time went.
 * Nothing leaves the Mac. The file holds timings and token counts, the CLI's
 * system prompt and tool declarations, and no prompt or reply text.
 */
export class TraceRecorder implements vscode.Disposable {

	private file: string | undefined;
	private readonly disposables: vscode.Disposable[] = [];

	constructor(private readonly service: AgentService, private readonly log: vscode.LogOutputChannel, private readonly host: TraceHost) {
		this.disposables.push(vscode.commands.registerCommand('gemini.recordTrace', () => this.file ? this.stop() : this.start()));
	}

	get recording(): string | undefined {
		return this.file;
	}

	dispose(): void {
		if (this.file) {
			this.host.setTraceFile(undefined);
			this.host.setAgentEnvOverride({});
		}
		vscode.Disposable.from(...this.disposables).dispose();
	}

	private async start(): Promise<void> {
		const stamp = new Date().toISOString().slice(0, 16).replace('T', '-').replace(':', '');
		const file = path.join(this.host.dir, `geminicode-trace-${stamp}.jsonl`);
		this.file = file;
		this.host.setTraceFile(file);
		await fs.mkdir(this.host.dir, { recursive: true }).catch(() => undefined);
		this.host.setAgentEnvOverride(traceEnv(file));
		this.log.info(`Recording a performance trace to ${file}`);
		this.service.restart();
		const stop = vscode.l10n.t("Stop Recording");
		const choice = await vscode.window.showInformationMessage(vscode.l10n.t("Recording a performance trace to {0}. Use the agent as usual, then stop the recording to see where the time went.", file), stop);
		if (choice === stop && this.file === file) {
			await this.stop();
		}
	}

	private async stop(): Promise<void> {
		const file = this.file;
		if (!file) {
			return;
		}
		this.file = undefined;
		this.host.setTraceFile(undefined);
		this.host.setAgentEnvOverride({});
		this.log.info('Stopping the performance trace; the agent restarts without telemetry once it is idle');
		// The CLI flushes its export as it exits, which is once the running turns end: read before that, the file is missing or stops mid-turn.
		const exited = this.service.processExit();
		this.service.restartWhenIdle('restarting without telemetry');
		await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: vscode.l10n.t("Stopping the recording once the agent's turn ends..."), cancellable: true },
			(_progress, token) => Promise.race([exited, new Promise<void>(resolve => token.onCancellationRequested(() => resolve()))]));
		let text = '';
		try {
			text = await fs.readFile(file, 'utf8');
		} catch {
			void vscode.window.showWarningMessage(vscode.l10n.t("No trace was written to {0}. Send a prompt while the recording is on, then stop it.", file));
			return;
		}
		const summary = renderTrace(summarizeTrace(parseTraceFile(text)), file);
		const summaryFile = file.replace(/\.jsonl$/, '.md');
		await fs.writeFile(summaryFile, summary);
		const doc = await vscode.workspace.openTextDocument(summaryFile);
		await vscode.window.showTextDocument(doc, { preview: false });
		void vscode.commands.executeCommand('markdown.showPreviewToSide', doc.uri);
	}
}
