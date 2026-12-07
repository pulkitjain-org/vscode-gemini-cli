/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Runs, for the agents in this window: takes an agent started as a Run from
// its build through the repository's checks, a second reader and the fix
// rounds, to ready or to where it stops. The decisions are run.ts's; this
// reports what happened, does what they say, and keeps the Run on the
// agent's record. Loaded from dist/agentWork.js with the first Run's first
// turn end.
//
// A Run blocks nothing and refuses nothing. It acts between turns only: the
// user can type to the agent at any step, and Preview, Take and Open Merge
// Request go ahead whatever its card says.

import * as vscode from 'vscode';
import { advance, runReport, sortFindings, type RunChecks, type RunEvent, type RunState } from '../../acp/run';
import { handoffNote, type RunPhase } from '../../acp/runPhase';
import { findingsForAgent } from '../../acp/teamFlowLogic';
import type { VerifyResult } from '../../acp/verify';
import { snapshotTree, startOf } from '../../acp/worktreeApply';
import { git } from '../../acp/worktrees';
import type { VerifyPlace } from './agentVerify';
import type { RunCardAction } from '../panelProtocol';

/** A second reader's pass over an agent's changes, as the reviews hand it to a Run. */
export interface RunReadingHost {
	/** The git tree it read. */
	readonly tree?: string;
	/** Whether the reader's reply could be read as findings. */
	readonly read: boolean;
	readonly findings: readonly { readonly kind?: string; readonly checked: boolean; readonly title?: string; readonly comment: string; readonly file?: string; readonly line?: number; readonly trigger?: string }[];
	/** Ends the review: its page, its draft and its reader go, so none piles up. */
	end(): Promise<void>;
}

export interface AgentRunHost {
	run(id: string): RunState | undefined;
	setRun(id: string, run: RunState | undefined): void;
	title(id: string): string;
	/** Where the agent works, and its own branch when it has one. */
	place(id: string): VerifyPlace | undefined;
	/** `gemini.verify.maxRounds`, as Verify reads it. */
	maxRounds(): number;
	/**
	 * Runs the repository's checks on agent `id`'s work, sending their failures back as "Keep going until checks pass" does;
	 * how they end comes through `checked`. `edited`: the turn before changed files. False when the repository names no checks.
	 */
	check(id: string, edited: boolean): Promise<boolean>;
	/** The commands of the repository's checks, for the card. */
	commands(id: string): readonly string[] | undefined;
	/** Has a second reader read agent `id`'s changes; undefined when there is nothing changed, or no reader could start. */
	read(id: string): Promise<RunReadingHost | undefined>;
	/** Ends a reading of agent `id`'s changes that is still going, with its reader: the Run it was for has ended. */
	endReading(id: string): Promise<void>;
	/** Opens the review of agent `id`'s changes, where the reader's findings are. */
	showFindings(id: string): Promise<void>;
	/** The files agent `id` changed, relative to its folder. */
	changedFiles(id: string): readonly string[];
	/** Starts the agent's next step in a new session (runPhase.ts), as Approve Tests does; false when it has no chat here. */
	nextStep(id: string, phase: RunPhase, notice: string, handoff: string, text: string): Promise<boolean>;
	/** Whether the chat is in Plan mode. */
	planMode(id: string): boolean;
	open(id: string): void;
	/** A Run's end for a project's thread, in a line for its coordinator; nothing for any other agent. */
	report(id: string, text: string): void;
	/** The agent's row and its Changes panel changed. */
	changed(id: string): void;
	log(message: string): void;
}

export class AgentRun {

	/** The agents whose reader is reading: a second request for the same agent waits for nothing. */
	private readonly reading = new Set<string>();

	constructor(private readonly host: AgentRunHost) { }

	/** Whether a reader is reading agent `id`'s changes for its Run now. */
	isReading(id: string): boolean {
		return this.reading.has(id);
	}

	/** A turn of agent `id` ended. */
	async turnEnded(id: string, edited: boolean): Promise<void> {
		const plan = this.host.planMode(id);
		const run = this.host.run(id);
		// A turn can change files with shell commands alone, which no file request shows: where the Run waits on a turn that builds, the folder's tree says.
		if (!edited && !plan && run && (run.step === 'plan' || run.step === 'implement' || run.step === 'fix')) {
			edited = await this.moved(id, run).catch(() => false);
		}
		return this.on(id, { type: 'turn', edited, plan });
	}

	/** Whether the agent's folder differs from what the Run last checked, or, before any check, from where its branch started. */
	private async moved(id: string, run: RunState): Promise<boolean> {
		const place = this.host.place(id);
		if (!place) {
			return false;
		}
		let before = run.checks?.tree ?? run.readings?.at(-1)?.tree;
		if (!before) {
			const base = place.worktree ? await startOf(place.worktree.repository, place.worktree.branch, place.worktree.base) : 'HEAD';
			before = base && (await git(place.folder, ['rev-parse', `${base}^{tree}`])).trim();
		}
		return !!before && await snapshotTree(place.folder) !== before;
	}

	/** Approve Tests, for a Run started with Test First. */
	testsApproved(id: string): Promise<void> {
		return this.on(id, { type: 'testsApproved' });
	}

	/** The checks settled for agent `id`: `result` as they ended, undefined when they could not run or were not allowed to. */
	checked(id: string, result: VerifyResult | undefined): Promise<void> {
		if (result?.status === 'stopped') {
			// Stopped by the user or by a new turn: the Run stays where it is, and its card offers the step again.
			return Promise.resolve();
		}
		const checks: RunChecks | undefined = result && {
			status: result.status as RunChecks['status'], tree: result.tree,
			...this.host.commands(id) ? { commands: this.host.commands(id) } : {},
			...result.tests ? { tests: { passed: result.tests.passed, failed: result.tests.failedCount } } : {},
			...result.accepted?.length ? { accepted: result.accepted.length } : {}, ...result.plannedChanged?.length ? { planned: result.plannedChanged.length } : {},
			...result.tests?.named ? { named: { passed: result.tests.named.passed, failed: result.tests.named.failed.length + result.tests.named.missing.length } } : {},
		};
		return this.on(id, { type: 'checks', checks });
	}

	/** A button of the Run's card. */
	async act(id: string, action: RunCardAction): Promise<void> {
		switch (action) {
			case 'end':
				this.host.setRun(id, undefined);
				this.host.changed(id);
				// Its reader read in the background, for the Run alone: it goes with the Run, where it would wait unseen.
				if (this.reading.has(id)) {
					await this.host.endReading(id).catch(err => this.host.log(`Run: ${err instanceof Error ? err.message : String(err)}`));
				}
				return;
			case 'findings':
				return this.host.showFindings(id);
			case 'resume':
				return this.on(id, { type: 'resume' });
		}
	}

	private async on(id: string, event: RunEvent): Promise<void> {
		const run = this.host.run(id);
		if (!run) {
			return;
		}
		const next = advance(run, event, this.host.maxRounds());
		if (next.run !== run) {
			this.host.setRun(id, next.run);
			this.host.changed(id);
		}
		try {
			switch (next.action) {
				case 'check':
					if (!await this.host.check(id, event.type !== 'turn' || event.edited)) {
						await this.on(id, { type: 'checks', checks: { status: 'none' } });
					}
					break;
				case 'read':
					await this.read(id);
					break;
				case 'tell':
					this.tell(id, next.run);
					break;
			}
		} catch (err) {
			this.host.log(`Run: ${err instanceof Error ? err.message : String(err)}`);
		}
	}

	/** The reader's pass, and what follows it: a fix round, ready, or a stop. */
	private async read(id: string): Promise<void> {
		if (this.reading.has(id)) {
			return;
		}
		this.reading.add(id);
		let reading: RunReadingHost | undefined;
		try {
			reading = await this.host.read(id);
		} catch (err) {
			this.host.log(`Run: the second reader could not read ${this.host.title(id)}: ${err instanceof Error ? err.message : String(err)}`);
		} finally {
			this.reading.delete(id);
		}
		const run = this.host.run(id);
		if (run?.step !== 'review') {
			// Ended, or moved on by the user, while the reader read. Ending the Run ended its reader; moved on, nothing waits for the reader any more, so it and its saved review go now.
			if (run) {
				await this.host.endReading(id).catch(err => this.host.log(`Run: ${err instanceof Error ? err.message : String(err)}`));
			}
			return;
		}
		if (!reading?.read) {
			return this.on(id, { type: 'reading', reading: undefined });
		}
		const sorted = sortFindings(reading.findings);
		const next = advance(run, { type: 'reading', reading: { ...reading.tree ? { tree: reading.tree } : {}, files: this.host.changedFiles(id).length, sendable: sorted.sendable, open: sorted.open } }, this.host.maxRounds());
		this.host.setRun(id, next.run);
		this.host.changed(id);
		if (next.action === 'fix') {
			const handoff = handoffNote({
				phase: 'fix',
				...next.run.key ? { ticket: { key: next.run.key } } : {},
				changed: this.host.changedFiles(id),
				...next.run.checks && next.run.checks.status !== 'none' ? { checks: `${next.run.checks.commands?.join(' && ') ?? 'The checks'}: ${next.run.checks.status}.` } : {},
			});
			const notice = vscode.l10n.t("A second agent read the changes. The fix starts in a new session, which is told what it found and not the conversation above.");
			if (await this.host.nextStep(id, 'fix', notice, handoff, findingsForAgent(sorted.send))) {
				// The work goes on in the agent's chat, as after Send to Agent: the review is over.
				await reading.end().catch(() => undefined);
			} else {
				// No chat to send them to: the review stays open, and Send to Agent there does it once the chat is.
				this.host.log(`Run: ${this.host.title(id)} has no chat here, so the reader's findings wait in its review.`);
			}
			return;
		}
		// Nothing left for the user: the review goes. With findings left, it stays open for them.
		if (!sorted.open.length && !sorted.sendable.length) {
			await reading.end().catch(() => undefined);
		}
		this.tell(id, next.run);
	}

	private tell(id: string, run: RunState): void {
		this.host.report(id, runReport(run));
		const title = this.host.title(id);
		const show = vscode.l10n.t("Show");
		const text = run.step === 'ready'
			? vscode.l10n.t("\"{0}\" is ready: checked and read by a second agent.", title)
			: vscode.l10n.t("The Run of \"{0}\" stopped and needs you. Its card in Changes says where.", title);
		void (run.step === 'ready' ? vscode.window.showInformationMessage(text, show) : vscode.window.showWarningMessage(text, show)).then(pick => {
			if (pick === show) {
				this.host.open(id);
			}
		});
	}
}
