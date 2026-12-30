/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// What holds a contained agent to its copy outside the CLI's own sandbox:
// its copy's CLI settings put back before each session opens, and the
// repository's git hooks and settings put back after each turn (gitGuard.ts).
// Most agents are never contained, so this loads with the first one that is
// (dist/onDemand.js), not with the window.

import * as vscode from 'vscode';
import type { AgentsModel } from '../../acp/agents';
import type { applyContainment, containmentInEffect, restoreContainedSettings } from '../../acp/containment';
import { errorMessage } from '../../acp/errors';
import { changedGitGuard, restoreGitGuard, snapshotGitGuard, type GitGuardSnapshot } from '../../acp/gitGuard';
import { knownModes } from '../../acp/sessionSettings';
import { setGitHardened } from '../../acp/worktrees';

export class ContainedGuard {

	/** What each contained agent's repository held when its turn started. */
	private readonly guards = new Map<string, Promise<GitGuardSnapshot | undefined>>();
	/** What each one's repository held when its last turn ended, to tell what changed before the next. */
	private readonly settled = new Map<string, GitGuardSnapshot>();

	constructor(
		private readonly model: Pick<AgentsModel, 'agent' | 'setContained'>,
		/** The extension bundle's own, which has the settings reader they need: a second copy here would be most of this bundle's share. */
		private readonly containment: {
			readonly applyContainment: typeof applyContainment; readonly containmentInEffect: typeof containmentInEffect; readonly restoreContainedSettings: typeof restoreContainedSettings;
			/** The Sandboxed policy file, written when it is not there. */
			readonly policyFile: () => Promise<string | undefined>;
		},
		private readonly log: (message: string) => void,
	) { }

	/**
	 * Before a contained agent's session opens: its copy's settings are put back, the sandbox setting
	 * (and, for an agent in Sandboxed, the policy file's name) is written and read back, and GeminiCode's
	 * own git in the copy is hardened. When any of it fails the agent is no longer contained, and its
	 * session opens in Default, not in YOLO or Auto Edit.
	 */
	async prepare(id: string, cwd: string, setMode: (modeId: string) => void): Promise<void> {
		const record = this.model.agent(id);
		if (!record) {
			return;
		}
		setGitHardened(cwd, true);
		let problem: string | undefined;
		try {
			const policy = await this.containment.policyFile();
			const named = record.sandboxed ? policy : undefined;
			if (record.sandboxed && !policy) {
				throw new Error(vscode.l10n.t("the policy file for Sandboxed could not be written"));
			}
			const restored = record.worktree?.base ? await this.containment.restoreContainedSettings(cwd, record.worktree.base, named) : undefined;
			if (restored?.settings || restored?.policies.length || restored?.env.length) {
				const files = [...restored.settings ? ['.gemini/settings.json'] : [], ...restored.policies, ...restored.env].join(', ');
				this.log(`Containment: put back ${files} in ${cwd}`);
				void vscode.window.showWarningMessage(vscode.l10n.t("\"{0}\" is contained, and its copy's Gemini CLI settings had changed: {1}. They were put back to what the copy started with before its session opened, since the CLI runs what they name, and takes the variables they set, outside the sandbox. To change them, change them in your own folder.", record.title, files));
			}
			const refused = await this.containment.applyContainment(cwd, true, policy ? { file: policy, on: !!record.sandboxed } : undefined);
			problem = refused === 'linked' ? vscode.l10n.t("the .gemini folder in its copy, or the policies folder in it, is a link to another folder")
				: refused === 'invalid' ? vscode.l10n.t(".gemini/settings.json in its copy is not valid JSON")
					: await this.containment.containmentInEffect(cwd, named) ? undefined : vscode.l10n.t("the sandbox setting could not be read back from .gemini/settings.json in its copy");
		} catch (err) {
			problem = errorMessage(err);
		}
		if (problem) {
			this.model.setContained(id, false);
			setGitHardened(cwd, false);
			setMode(knownModes.default);
			this.log(`Containment: ${cwd} is no longer contained: ${problem}`);
			void vscode.window.showWarningMessage(record.sandboxed
				? vscode.l10n.t("\"{0}\" is no longer sandboxed, and its session opens in Default: {1}.", record.title, problem)
				: vscode.l10n.t("\"{0}\" is no longer contained, and its session opens in Default, not in YOLO: {1}.", record.title, problem));
		}
	}

	/** Notes the repository's hooks and settings when a contained agent's turn starts, and puts back what changed when it ends. */
	async turn(id: string, cwd: string, busy: boolean): Promise<void> {
		if (busy) {
			if (this.model.agent(id)?.contained) {
				const previous = this.settled.get(id);
				this.guards.set(id, (async () => {
					// A change since the last turn ended is not undone unasked: it may be the user's own. It is not
					// taken as given either, since a process the agent left running can write the shared .git after
					// the turn's check.
					const changed = previous ? await changedGitGuard(previous).catch(() => []) : [];
					if (previous && changed.length) {
						this.askAboutChange(id, previous, changed);
					}
					return snapshotGitGuard(cwd);
				})().catch(err => {
					this.log(`Containment: could not note the repository's hooks and settings: ${errorMessage(err)}`);
					return undefined;
				}));
			} else {
				this.settled.delete(id);
			}
			return;
		}
		const pending = this.guards.get(id);
		this.guards.delete(id);
		const snapshot = await pending;
		if (!snapshot) {
			return;
		}
		this.settled.set(id, snapshot);
		const undone = await restoreGitGuard(snapshot).catch(err => {
			this.log(`Containment: could not check the repository's hooks and settings: ${errorMessage(err)}`);
			return [];
		});
		if (undone.length) {
			this.log(`Containment: put back ${undone.join(', ')} in ${snapshot.commonDir}`);
			void vscode.window.showWarningMessage(vscode.l10n.t("During the last turn of \"{0}\", which is contained, the repository's git hooks or settings changed: {1}. They were put back, since your own git would run them outside the sandbox. If the change was yours, make it again.", this.model.agent(id)?.title ?? '', undone.join(', ')));
		}
	}

	/** Tells the user what changed in the shared .git between two turns of a contained agent, and puts it back when they say so. */
	private askAboutChange(id: string, previous: GitGuardSnapshot, changed: readonly string[]): void {
		this.log(`Containment: changed between turns in ${previous.commonDir}: ${changed.join(', ')}`);
		const putBack = vscode.l10n.t("Put Back");
		void vscode.window.showWarningMessage(vscode.l10n.t("Since the last turn of \"{0}\", which is contained, the repository's git hooks or settings changed: {1}. If the change was yours, nothing needs doing. A process the agent left running can make such a change too, and your own git would run it outside the sandbox.", this.model.agent(id)?.title ?? '', changed.join(', ')), putBack).then(async choice => {
			if (choice !== putBack) {
				return;
			}
			const undone = await restoreGitGuard(previous).catch(() => []);
			this.log(`Containment: put back ${undone.join(', ')} in ${previous.commonDir}`);
			// The turn under way is checked against what was put back, not against what it started with.
			if (this.guards.has(id)) {
				this.guards.set(id, Promise.resolve(previous));
			} else {
				this.settled.set(id, previous);
			}
		});
	}
}
