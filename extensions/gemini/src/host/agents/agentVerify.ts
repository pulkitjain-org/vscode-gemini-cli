/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Verify, for the agents in this window: runs a repository's checks on an
// agent's work, shows the result in the Changes panel (through
// agentVerifyState.ts), sends failures back to the agent, and keeps doing so
// while "Keep going until checks pass" is on. The decisions are verify.ts's;
// this asks, runs and sends. Loaded from dist/agentWork.js the first time
// checks run.
//
// Nothing here blocks a chat or refuses anything: a run starts after a turn
// ends, a new turn stops it, and Try, Merge Back and Open Merge Request go
// ahead whatever the result.

import { promises as fs } from 'node:fs';
import * as vscode from 'vscode';
import { defaultProtected, protectedAmong } from '../../acp/checksConfig';
import { rememberSetupScript, setupScriptConsent } from '../../acp/setupConsent';
import { teamDefaultsFile } from '../../acp/teamDefaults';
import { failedRun, failurePrompt, nextRound, plannedTests, roundLimit, type AcceptedTests, type VerifyResult } from '../../acp/verify';
import { handoffNote, type RunPhase } from '../../acp/runPhase';
import { testFirstBuildPrompt, type TestFirstState } from '../../acp/testFirst';
import { failedChecks } from '../../acp/lessonSignals';
import type { LessonAbout, LessonSignal } from '../../acp/lessonStore';
import { approveTests, verifyFolder } from '../../acp/verifyRun';
import { startOf } from '../../acp/worktreeApply';
import type { VerifyAction } from '../panelProtocol';
import type { AgentVerifyState, VerifyEntry } from './agentVerifyState';

/** The command sets the user allowed, by hash, as a repository's setup script is remembered. */
const allowedKey = 'gemini.verify.allowed';

export interface VerifyPlace {
	/** Where the agent works. */
	readonly folder: string;
	readonly title: string;
	/** Its own branch, with the repository it was made from and what it was made from. */
	readonly worktree?: { readonly repository: string; readonly branch: string; readonly base: string };
	/** The agent is contained: its checks run what it wrote, so they run in a sandbox too (checkSandbox.ts). */
	readonly contained?: boolean;
}

export interface AgentVerifyHost {
	readonly state: AgentVerifyState;
	readonly globalState: vscode.Memento;
	place(id: string): VerifyPlace | undefined;
	busy(id: string): boolean;
	/** Where agent `id`, started with Test First, stands; and keeping where it stands now. */
	testFirst(id: string): TestFirstState | undefined;
	setTestFirst(id: string, testFirst: TestFirstState): void;
	/** Agent `id`'s test changes the user accepted and the tests its approved plan named; and keeping them. `accepted`: Accept Test Changes just did, so a Run stopped for the checks goes on. */
	tests(id: string): AcceptedTests | undefined;
	setTests(id: string, tests: AcceptedTests, accepted: boolean): void;
	/** Opens agent `id`'s changes to `files`, relative to the repository's top folder. */
	showTests(id: string, files: readonly string[]): Promise<void>;
	/**
	 * Starts agent `id`'s next step (runPhase.ts): a new session that lists that step's tools and is given `handoff`
	 * in place of the conversation so far, then `text` as its first prompt. The chat says so with `notice`.
	 * False when the agent has no chat here.
	 */
	nextStep(id: string, phase: RunPhase, notice: string, handoff: string, text: string): Promise<boolean>;
	/** Sends `text` to the agent as a turn of its own, after a running one; false when it has no chat here. */
	send(id: string, text: string): boolean;
	/** The editor's errors in the files changed in `folder`, in a few lines, when it has any. */
	errors(folder: string): Promise<string | undefined>;
	/** Agent `id`'s row in the Changes panel changed. */
	changed(id: string): void;
	/** Whether Run would ask before running `command` in `folder` (riskyCommand.ts, which the extension's own bundle has). */
	risky(command: string, folder: string): boolean;
	/** Lessons: the checks failed on agent `id`'s work. */
	lesson?(id: string, make: (about: LessonAbout) => readonly LessonSignal[]): void;
	/** `gemini.verify.maxRounds`. */
	maxRounds(): number;
	/**
	 * The checks came to rest for agent `id`, for a Run to go on from (agentRun.ts): `result` once they passed, or failed with no
	 * round left or sent; undefined when they could not run or were not allowed to. Not called while failures are sent back.
	 */
	settled(id: string, result: VerifyResult | undefined): void;
	/** A result for a project's thread, in a line for its coordinator. */
	report(id: string, text: string): void;
	log(message: string): void;
}

export class AgentVerify implements vscode.Disposable {

	private output: vscode.OutputChannel | undefined;

	constructor(private readonly host: AgentVerifyHost) { }

	dispose(): void {
		this.output?.dispose();
	}

	private get channel(): vscode.OutputChannel {
		return this.output ??= vscode.window.createOutputChannel(vscode.l10n.t("Gemini Checks"));
	}

	/** A button of the Changes panel's Verify row. */
	async act(id: string, action: VerifyAction): Promise<void> {
		const entry = this.host.state.of(id);
		switch (action) {
			case 'run':
				return this.run(id, false);
			case 'stop':
				entry.stop?.();
				return;
			case 'output':
				this.channel.show(true);
				return;
			case 'send':
				if (entry.result && !await this.sendFailures(id, entry.result)) {
					void vscode.window.showInformationMessage(vscode.l10n.t("Open the agent's chat to send it the failures."));
				}
				return;
			case 'approve':
				return this.approve(id);
			case 'accept':
				return this.accept(id);
			case 'tests':
				return this.host.showTests(id, [...new Set([...entry.result?.protectedChanged ?? [], ...entry.result?.accepted ?? [], ...entry.result?.plannedChanged ?? []])]);
			case 'goal':
				entry.goal = entry.goal ? undefined : { rounds: 0 };
				entry.note = undefined;
				this.host.changed(id);
				if (entry.goal && !this.host.busy(id)) {
					await this.run(id, false);
				}
		}
	}

	/** From the composer: keep going until a command the user names passes. */
	async askGoal(id: string): Promise<void> {
		const entry = this.host.state.of(id);
		const place = this.host.place(id);
		if (!place) {
			return;
		}
		if (entry.goal) {
			const off = vscode.l10n.t("Turn Off");
			const change = vscode.l10n.t("Change the Command");
			const pick = await vscode.window.showInformationMessage(vscode.l10n.t("\"{0}\" keeps going until its checks pass: {1}", place.title, entry.config?.commands.join(' && ') ?? ''), off, change);
			if (pick === off) {
				entry.goal = undefined;
				entry.note = undefined;
				this.host.changed(id);
			}
			if (pick !== change) {
				return;
			}
		}
		const repository = entry.own ? '' : entry.config?.commands.join(' && ') ?? '';
		const typed = (await vscode.window.showInputBox({
			title: vscode.l10n.t("Keep Going Until a Command Passes"),
			prompt: vscode.l10n.t("After each turn, GeminiCode runs this in the agent's folder and sends its failures back to the agent, at most {0} times.", this.maxRounds()),
			value: entry.config?.commands.join(' && ') ?? '',
			placeHolder: 'npm test',
			ignoreFocusOut: true,
		}))?.trim();
		if (!typed) {
			return;
		}
		if (typed !== repository) {
			// The user's own command: it runs as typed, after the same question a risky Run asks.
			if (this.host.risky(typed, place.folder)) {
				const run = vscode.l10n.t("Run After Each Turn");
				if (await vscode.window.showWarningMessage(vscode.l10n.t("This command may delete or overwrite files, or reach outside the agent's folder."), { modal: true, detail: typed }, run) !== run) {
					return;
				}
			}
			entry.config = { commands: [typed], protected: entry.config?.protected ?? defaultProtected(), afterTurn: 'never' };
			entry.own = true;
			entry.result = undefined;
		}
		entry.goal = { rounds: 0 };
		entry.note = undefined;
		this.host.changed(id);
		if (!this.host.busy(id)) {
			await this.run(id, false);
		}
	}

	/** A turn started: a run in progress describes files about to change, and the user's own prompt starts the goal's rounds over. */
	turnStarted(id: string): void {
		const entry = this.host.state.peek(id);
		if (!entry) {
			return;
		}
		entry.stop?.();
		if (!entry.sent && entry.goal) {
			entry.goal = { rounds: 0 };
			entry.note = undefined;
		}
		entry.sent = false;
	}

	/** A turn ended, having edited files or not. */
	async turnEnded(id: string, edited: boolean): Promise<void> {
		const entry = this.host.state.peek(id);
		if (!entry?.config || entry.stop) {
			return;
		}
		if (this.host.testFirst(id)?.stage === 'tests') {
			// The tests it just wrote: run them now, so the row says whether they fail before it asks for approval.
			if (edited) {
				await this.run(id, true);
			}
		} else if (entry.goal) {
			if (edited || !entry.result || entry.stale) {
				await this.run(id, true);
			} else {
				if (entry.result.status !== 'passed') {
					entry.note = vscode.l10n.t("Stopped: the last round changed no file.");
					this.host.changed(id);
				}
				this.host.settled(id, entry.result);
			}
		} else if (edited && (entry.config.afterTurn === 'always' || this.host.testFirst(id))) {
			await this.run(id, true);
		}
	}

	/** Where the agent's branch started: what its tests are new since, and what the second pass compares with. An agent in the workspace folder: what is committed. */
	private async base(place: VerifyPlace): Promise<string | undefined> {
		return place.worktree ? startOf(place.worktree.repository, place.worktree.branch, place.worktree.base) : 'HEAD';
	}

	/** Approve Tests: the test files the agent wrote become the ones its work must pass, and it is told to build. */
	private async approve(id: string): Promise<void> {
		const entry = this.host.state.of(id);
		const place = this.host.place(id);
		const testFirst = this.host.testFirst(id);
		if (!place || testFirst?.stage !== 'tests' || entry.stop) {
			return;
		}
		if (this.host.busy(id)) {
			void vscode.window.showInformationMessage(vscode.l10n.t("The agent is still working. Approve its tests when the turn ends."));
			return;
		}
		let approved;
		try {
			const base = await this.base(place);
			if (!base) {
				throw new Error(vscode.l10n.t("where the agent's branch started is not known"));
			}
			approved = await approveTests(place.folder, base, entry.config?.protected ?? defaultProtected(), place.worktree?.branch);
		} catch (err) {
			void vscode.window.showErrorMessage(vscode.l10n.t("The tests could not be approved: {0}", err instanceof Error ? err.message : String(err)));
			return;
		}
		if (!approved.files.length) {
			void vscode.window.showInformationMessage(vscode.l10n.t("The agent changed no test file, so there is nothing to approve. Ask it in its chat to write the tests."));
			return;
		}
		// The names come from a run of exactly these files; an older run's would be another version's.
		const fresh = entry.result && entry.result.tree === approved.tree ? entry.result : undefined;
		const named = fresh?.tests?.failed;
		const failed = fresh && failedRun(fresh);
		this.host.setTestFirst(id, { key: testFirst.key, stage: 'approved', files: approved.files, tree: approved.tree, ...named?.length ? { named } : {} });
		entry.result = undefined;
		entry.note = undefined;
		this.host.changed(id);
		// The build is a step of its own: a new session that knows where the tests are, not how they came to be written.
		const handoff = handoffNote({
			phase: 'implement',
			ticket: { key: testFirst.key, summary: place.title.startsWith(`${testFirst.key} `) ? place.title.slice(testFirst.key.length + 1) : undefined },
			approvedTests: { files: approved.files, ...named?.length ? { named } : {} },
			...failed ? { checks: `${failed.command} exited with ${failed.exitCode} on the approved tests, before anything was built.` } : {},
		});
		const notice = vscode.l10n.t("The tests are approved. The build starts in a new session, which is told where the approved tests are and not the conversation above.");
		if (!await this.host.nextStep(id, 'implement', notice, handoff, testFirstBuildPrompt(testFirst.key, approved.files))) {
			void vscode.window.showInformationMessage(vscode.l10n.t("The tests are approved. Open the agent's chat and tell it to build."));
		}
	}

	/**
	 * Accept Test Changes: the agent's changes to the tests that were there before are right, the user says. Those files as they
	 * are now become the ones its work must pass, as Approve Tests does it, so the result the checks just gave counts as passed.
	 * Only the card's button comes here: no agent and no coordinator can.
	 */
	private async accept(id: string): Promise<void> {
		const entry = this.host.state.of(id);
		const place = this.host.place(id);
		const result = entry.result;
		if (this.host.busy(id)) {
			void vscode.window.showInformationMessage(vscode.l10n.t("The agent is still working. Accept its test changes when the turn ends."));
			return;
		}
		if (place && !entry.stop && !result) {
			// A Run's card outlives the window and the checks' result does not: there is nothing at hand to accept yet.
			await this.run(id, false);
			void vscode.window.showInformationMessage(vscode.l10n.t("The checks ran again, since their last result was not kept. Read what they say now, then accept the test changes."));
			return;
		}
		if (!place || entry.stop || result?.status !== 'weakened') {
			return;
		}
		let accepted;
		try {
			const base = await this.base(place);
			if (!base) {
				throw new Error(vscode.l10n.t("where the agent's branch started is not known"));
			}
			accepted = await approveTests(place.folder, base, entry.config?.protected ?? defaultProtected(), place.worktree?.branch);
		} catch (err) {
			void vscode.window.showErrorMessage(vscode.l10n.t("The test changes could not be accepted: {0}", err instanceof Error ? err.message : String(err)));
			return;
		}
		if (accepted.tree !== result.tree) {
			// What is accepted is what the checks ran on and the user could read, never a later version.
			entry.stale = true;
			this.host.changed(id);
			void vscode.window.showInformationMessage(vscode.l10n.t("The agent's files changed since the checks ran. Run the checks again, then accept its test changes."));
			return;
		}
		const { originalRuns: _runs, originalTests: _tests, ...rest } = result;
		const own = this.host.testFirst(id)?.files ?? [];
		entry.result = { ...rest, status: 'passed', protectedChanged: [], accepted: accepted.files.filter(file => !own.includes(file)) };
		entry.note = undefined;
		if (entry.goal) {
			entry.goal = { rounds: 0 };
		}
		this.host.report(id, `The user accepted its changes to the tests (${result.protectedChanged.join(', ')}), so the checks passed: ${entry.config?.commands.join(' && ') ?? ''}.`);
		this.host.setTests(id, { ...this.host.tests(id), files: accepted.files, tree: accepted.tree }, true);
		this.host.changed(id);
	}

	/**
	 * The user approved the plan in `file`: the test files it lists under "Tests to change" are the agent's to change, and no
	 * other test. A plan approved later replaces the list.
	 */
	async planApproved(id: string, file: string): Promise<void> {
		const text = await fs.readFile(file, 'utf8').catch(() => '');
		const planned = protectedAmong(plannedTests(text), this.host.state.peek(id)?.config?.protected ?? defaultProtected());
		const { planned: before, ...rest } = this.host.tests(id) ?? {};
		if (planned.length || before?.length) {
			this.host.setTests(id, { ...rest, ...planned.length ? { planned } : {} }, false);
		}
	}

	private maxRounds(): number {
		return roundLimit(this.host.maxRounds());
	}

	private async run(id: string, automatic: boolean): Promise<void> {
		const entry = this.host.state.of(id);
		const place = this.host.place(id);
		const config = entry.config;
		if (!config || !place || entry.stop) {
			return;
		}
		const testFirst = this.host.testFirst(id);
		const accepted = this.host.tests(id);
		if (!vscode.workspace.isTrusted) {
			entry.note = vscode.l10n.t("Checks run only in a trusted workspace.");
			this.host.changed(id);
			this.host.settled(id, undefined);
			return;
		}
		if (!entry.own && !await this.allowed(entry, automatic)) {
			this.host.settled(id, undefined);
			return;
		}
		const abort = new AbortController();
		entry.stop = () => abort.abort();
		entry.note = undefined;
		this.host.changed(id);
		const channel = this.channel;
		channel.appendLine(`\n# ${place.title}: ${place.folder}`);
		let result: VerifyResult | undefined;
		try {
			// The second pass compares with where the agent's branch started; an agent in the workspace folder, with what is committed.
			const base = await this.base(place);
			result = await verifyFolder({
				folder: place.folder, commands: config.commands, protected: config.protected, base, signal: abort.signal, onOutput: text => channel.append(text),
				...config.report ? { report: config.report } : {}, ...testFirst ? { testFirst } : {}, ...accepted ? { accepted } : {}, ...place.contained ? { contained: true } : {},
			});
		} catch (err) {
			entry.note = vscode.l10n.t("The checks could not run: {0}", err instanceof Error ? err.message : String(err));
			this.host.log(`Verify: ${entry.note}`);
		} finally {
			entry.stop = undefined;
		}
		if (result) {
			entry.result = result;
			entry.stale = false;
			// Tests that wait for approval are meant to fail.
			if (result.status === 'failed' && testFirst?.stage !== 'tests') {
				this.host.lesson?.(id, about => failedChecks(result, { agentId: id, ...about }));
			}
			channel.appendLine(`# ${result.status}`);
		}
		this.host.changed(id);
		// Tests that wait for approval are meant to fail: nothing to report to a coordinator, and no failures to send back.
		if (!result || result.status === 'stopped' || testFirst?.stage === 'tests') {
			if (testFirst?.stage !== 'tests') {
				this.host.settled(id, result);
			}
			return;
		}
		const failed = failedRun(result);
		this.host.report(id, result.status === 'passed'
			? `Checks passed: ${config.commands.join(' && ')}.`
			: result.status === 'weakened'
				? `Checks pass only with its changes to the tests, and fail with the original ${result.protectedChanged.join(', ')}.`
				: `Checks failed: ${failed?.command ?? ''} exited with ${failed?.exitCode ?? -1}.`);
		if (entry.goal) {
			await this.followGoal(id, entry, result);
		} else {
			this.host.settled(id, result);
		}
	}

	private async followGoal(id: string, entry: VerifyEntry, result: VerifyResult): Promise<void> {
		const goal = entry.goal ?? { rounds: 0 };
		switch (nextRound(result, goal, this.maxRounds())) {
			case 'send':
				if (await this.sendFailures(id, result)) {
					entry.goal = { rounds: goal.rounds + 1, sentTree: result.tree };
					this.host.changed(id);
					return;
				}
				break;
			case 'passed':
				entry.goal = { rounds: 0 };
				break;
			case 'limit':
				entry.note = goal.rounds === 1 ? vscode.l10n.t("Stopped after 1 round: the checks still fail.") : vscode.l10n.t("Stopped after {0} rounds: the checks still fail.", goal.rounds);
				break;
			case 'unchanged':
				entry.note = vscode.l10n.t("Stopped: the last round changed no file.");
				break;
			case 'wait':
				this.host.changed(id);
				return;
		}
		this.host.changed(id);
		this.host.settled(id, result);
	}

	private async sendFailures(id: string, result: VerifyResult): Promise<boolean> {
		const place = this.host.place(id);
		const text = place && failurePrompt(result, place.folder, await this.host.errors(place.folder).catch(() => undefined));
		if (!text) {
			return false;
		}
		const entry = this.host.state.of(id);
		entry.sent = true;
		const sent = this.host.send(id, text);
		if (!sent) {
			entry.sent = false;
		}
		return sent;
	}

	/** Whether the repository's commands may run: once the user allowed this exact list, as its setup script is allowed. */
	private async allowed(entry: VerifyEntry, automatic: boolean): Promise<boolean> {
		const commands = entry.config?.commands ?? [];
		const allowed = this.host.globalState.get<string[]>(allowedKey, []);
		const consent = setupScriptConsent(commands.join('\n'), allowed);
		// Run Once lasts for this agent in this window, until the commands change: the goal runs them again after each turn.
		if (!consent.needed || entry.allowedOnce === consent.hash) {
			return true;
		}
		if (automatic && entry.declined) {
			return false;
		}
		const once = vscode.l10n.t("Run Once");
		const remember = vscode.l10n.t("Run and Remember");
		const pick = await vscode.window.showWarningMessage(vscode.l10n.t("Run this repository's checks?"), {
			modal: true,
			detail: vscode.l10n.t("{0} names these commands. They run in your shell, in the agent's folder, with your permissions.\n\n{1}", teamDefaultsFile, commands.join('\n')),
		}, { title: vscode.l10n.t("Don't Run"), isCloseAffordance: true }, { title: once }, { title: remember });
		if (pick?.title === remember) {
			await this.host.globalState.update(allowedKey, rememberSetupScript(allowed, consent.hash));
		}
		const run = pick?.title === once || pick?.title === remember;
		entry.allowedOnce = run ? consent.hash : undefined;
		entry.declined = !run;
		return run;
	}
}
