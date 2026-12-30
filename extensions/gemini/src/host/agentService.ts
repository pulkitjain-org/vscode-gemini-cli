/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { isModeAllowed, takesAway } from '../acp/toolPolicy';
import { AgentClient, AgentClientState, WaitAbortedError } from '../acp/agentClient';
import { AgentCommand, includeDirectoryArgs } from '../acp/agentProcess';
import { AgentRuntime, AgentRuntimeState } from '../acp/agentRuntime';
import { AgentError, AgentErrorInfo, errorMessage, parseCliRetry } from '../acp/errors';
import { markCliInUse } from '../acp/cliInstall';
import { patchCliBundle, type CliPatchMemo } from '../acp/cliPatches';
import { provideRipgrep } from '../acp/cliRipgrep';
import { appRipgrep } from '../acp/index/ripgrepPath';
import { createFileHandlers, type WriteGuard } from '../acp/fileAccess';
import { PermissionBroker } from '../acp/permissions';
import { CliResolution, isOlderThan } from '../acp/cliResolution';
import { FolderTrust } from './folderTrust';
import { samePath } from '../acp/fsUtil';
import { readSettingsFile } from '../acp/projectSettings';
import { McpDiagnostics, McpProblem } from '../acp/mcpDiagnostics';
import { MIN_CLI_VERSION } from '../acp/protocol';
import { AgentSidecar } from '../acp/sidecar';
import { AgentStatus, describeAgentStatus, describeRuntimeStatus } from '../acp/status';
import { isTeamWriteToolCall } from '../acp/teamTools';
import { background } from './background';
import { agentErrorText } from './chatStatus';
import { agentLaunchSettings, configSection, getAgentCommand, getApprovalPolicy, getCliResolution, getManagedCliDir, getProjectSettings, getWorkspaceCwd, includedFolderPaths } from './configuration';
import { sessionModel, sessionModelList } from './modelPreference';
import { extensionChunk } from './lazyFeature';
import { agentFileAccessPolicy, WorkspaceFileSystem } from './workspaceFileSystem';

/** A process that cannot close sessions, holding this many and idle this long, is restarted to free them (`recycleIfIdle`). */
const recycleSessions = 8;
const recycleIdleMs = 30 * 60 * 1000;
const recycleCheckMs = 60 * 1000;
const patchedCliKey = 'gemini.cli.patchedFiles';

/** How long the first agent process of a launch took, from its spawn. */
export interface StartupTimes {
	/** When it was spawned (ms since the epoch). */
	readonly spawnedAt: number;
	/** Spawn to the `initialize` answer. */
	readonly processReadyMs: number;
	/** Spawn to the first session open on it. */
	readonly firstSessionMs: number;
}

/**
 * The VS Code side of the agent: starts the sidecar on first use, logs it,
 * restarts it when settings change, and turns failures into messages with a way
 * out.
 */
export class AgentService implements vscode.Disposable {

	private readonly sidecar: AgentSidecar;
	/** The agent process; every chat session shares it. */
	readonly runtime: AgentRuntime;
	/** The workspace's file requests for every session, with the access policy applied. */
	/** The agents' file reads and writes, each session held to its own folder (`agentFileAccessPolicy`). */
	readonly files = createFileHandlers(new WorkspaceFileSystem(), sessionId => agentFileAccessPolicy(this.runtime.folderOf(sessionId) ?? getWorkspaceCwd()), (...args) => this.writeGuard?.(...args));
	/** Debug mode's phase guard on every session's writes, while its bundle is loaded. */
	writeGuard: WriteGuard | undefined;
	/**
	 * A session of the service's own, opened only when something asks for it
	 * (`ensureReady`), such as Sign In: the status comes from
	 * the process and every chat's sessions, so no session opens per process start.
	 */
	readonly client: AgentClient;
	/** The agent's permission requests, answered in the chat view. */
	readonly permissions = new PermissionBroker();
	private readonly disposables: vscode.Disposable[] = [];
	private started = false;
	/** Why the agent was not started at all; cleared on the next start. */
	private blocked: AgentErrorInfo | undefined;
	private _cli: CliResolution | undefined;
	/** The managed CLI versions this window's processes were started with since the shared one last started. */
	private readonly managedInUse = new Set<string>();
	/** The agent version last warned about, so a restart does not warn again. */
	private warnedVersion: string | undefined;
	/** The missing pinned version last offered for install. */
	private offeredVersion: string | undefined;
	private idleRestart: { dispose(): void } | undefined;
	/** Since when no prompt has run, in ms since the epoch, for recycling a process full of sessions. */
	private idleSince = Date.now();
	private readonly recycleTimer: ReturnType<typeof setInterval>;
	/** The last restart made to free sessions, for the status bar's menu. */
	private _lastRecycle: { readonly at: number; readonly sessions: number } | undefined;
	/** The approval settings as last read, to tell a change that takes a permission away. */
	private policy = getApprovalPolicy();
	/** The --include-directories the running process was started with. */
	private includedFolders = '';

	private readonly onDidChangeStatusEmitter = new vscode.EventEmitter<AgentStatus>();
	readonly onDidChangeStatus = this.onDidChangeStatusEmitter.event;

	/** The error last shown as a notification, so a status that repeats it does not show it again. */
	private shownError: string | undefined;
	/** When the first agent process of this launch started, became ready, and served its first session. */
	private startup: { spawnedAt?: number; readyAt?: number; sessionAt?: number } = {};
	private readonly onDidStartEmitter = new vscode.EventEmitter<StartupTimes>();
	/** Fires once per launch, when the first session opens: how long the first agent process took. */
	readonly onDidStart = this.onDidStartEmitter.event;

	/** MCP servers that fail to start, read from the CLI's debug log; unset in tests. */
	private readonly mcpDiagnostics: McpDiagnostics | undefined;
	private _mcpProblems: McpProblem[] = [];
	private readonly onDidChangeMcpProblemsEmitter = new vscode.EventEmitter<void>();
	/** Fires when an MCP server fails, or the agent restarts and they start afresh. */
	readonly onDidChangeMcpProblems = this.onDidChangeMcpProblemsEmitter.event;

	/** The folder the agent process starts in, whose project settings it reads once. */
	private readonly processFolder = getWorkspaceCwd();

	/** Folder trust for agents: the first-use question, and changes reaching the running agents. */
	readonly trust: FolderTrust;

	/**
	 * `debugLog` is where the agent writes its debug log, read for MCP failures the CLI does not report over ACP;
	 * `state` keeps folder trust's Not Now answers.
	 */
	constructor(private readonly log: vscode.LogOutputChannel, debugLog?: string, private readonly state?: vscode.Memento) {
		this.trust = new FolderTrust(state, {
			runningTurns: () => this.runtime.runningTurns,
			reloadWhenIdle: () => this.started && this.restartWhenIdle('restarting so the agents get the new folder trust'),
			restartNow: () => this.started && this.restart(),
			log: message => this.log.info(message),
		});
		this.mcpDiagnostics = debugLog ? new McpDiagnostics(debugLog) : undefined;
		this.sidecar = new AgentSidecar({ command: () => this.agentCommand(), cwd: this.processFolder });
		this.runtime = new AgentRuntime(this.sidecar, {
			fileSystem: this.files,
			log: message => log.debug(message),
			// The ACP SDK sits in a bundle of its own (src/connection.ts), loaded when the first agent process starts.
			connectionModule: async () => extensionChunk<typeof import('../acp/agentConnection')>('connection')(),
			folderProcess: {
				needed: cwd => this.needsOwnProcess(cwd),
				// A contained agent's copy: on the shared process its reopened session would run with no sandbox.
				required: async cwd => {
					const settings = await readSettingsFile(path.join(cwd, '.gemini', 'settings.json'));
					const security = settings.security;
					return typeof security === 'object' && security !== null && (security as { toolSandboxing?: unknown }).toolSandboxing === true;
				},
				sidecar: cwd => {
					// Its own debug log, followed while it runs: its MCP servers fail without a word over ACP, as the shared process's do.
					let diagnostics: McpDiagnostics | undefined;
					const endLog = () => {
						const ended = diagnostics;
						diagnostics = undefined;
						ended?.dispose();
						// The log goes with the process, and its folder once no other window's log is in it.
						void (ended && fs.rm(ended.file, { force: true }).then(() => fs.rmdir(path.dirname(ended.file))).catch(() => undefined));
					};
					// No restart of its own: a process that stops is ended by the runtime, and its chats reopen their sessions on a fresh one with the next prompt.
					const sidecar = new AgentSidecar({
						command: () => {
							endLog();
							diagnostics = this.mcpDiagnostics && this.follow(new McpDiagnostics(path.join(path.dirname(this.mcpDiagnostics.file), createHash('sha1').update(cwd).digest('hex').slice(0, 16), path.basename(this.mcpDiagnostics.file))));
							return this.launchCommand(diagnostics, false);
						},
						cwd,
						restartDelaysMs: [],
					});
					sidecar.onStderr(line => log.info(`[agent ${path.basename(cwd)}] ${line}`));
					sidecar.onDidChangeState(state => {
						if (state.kind === 'stopped') {
							endLog();
						}
						if (state.kind === 'failed') {
							log.warn(`The agent process for ${cwd} stopped (${state.reason}: ${state.message})`);
							void vscode.window.showWarningMessage(vscode.l10n.t("The agent process for {0} stopped: {1}. Its chats reopen their sessions on a fresh process with the next prompt.", path.basename(cwd), state.message));
						}
					});
					return sidecar;
				},
			},
		});
		this.client = new AgentClient(this.runtime, {
			cwd: getWorkspaceCwd(),
			openLater: true,
			requestPermission: params => this.permissions.request(params),
			preferredModel: sessionModel,
			modelList: sessionModelList,
			isModeAllowed: modeId => isModeAllowed(getApprovalPolicy(), modeId),
			alwaysAsks: isTeamWriteToolCall,
			onDidWriteFile: filePath => this.permissions.approvals.noteWrite(filePath),
			explainFileError: sessionId => this.files.lastDenial(sessionId),
			createdByWrite: filePath => this.files.wasCreated(filePath),
		});

		// Redirects into the agent's folders may be approved for the session; others always ask.
		this.permissions.roots = () => agentFileAccessPolicy(getWorkspaceCwd()).roots;
		this.permissions.alwaysAsks = isTeamWriteToolCall;
		this.disposables.push(
			this.onDidChangeStatusEmitter,
			this.onDidStartEmitter,
			this.onDidChangeStatus(status => this.onStatus(status)),
			this.sidecar.onDidChangeState(() => this.fireStatus()),
			this.runtime.onDidChangeState(state => this.onRuntimeState(state)),
			this.runtime.onDidChangeSessionHealth(health => {
				if (health.opened && this.startup.readyAt !== undefined && this.startup.sessionAt === undefined) {
					this.startup.sessionAt = Date.now();
					const { spawnedAt = 0, readyAt, sessionAt } = this.startup;
					this.onDidStartEmitter.fire({ spawnedAt, processReadyMs: readyAt - spawnedAt, firstSessionMs: sessionAt - spawnedAt });
				}
				this.fireStatus();
			}),
			this.client.onDidChangeState(state => {
				// A request from an agent that is gone can no longer be answered.
				if (state.kind !== 'ready') {
					this.permissions.cancelAll();
					// What the session allowed ends with it.
					this.permissions.endSession();
				}
				if (state.kind === 'ready') {
					this.log.info(`Session ${state.sessionId} ready`);
				} else if (state.kind === 'error' && this.runtime.state.kind === 'ready') {
					// Its own session failed, such as for Sign In: say why, as for the agent.
					this.showOnce(state.error);
				}
			}),
			this.sidecar.onStderr(line => log.info(`[agent] ${line}`)),
			this.onDidChangeMcpProblemsEmitter,
			...(this.mcpDiagnostics ? [this.follow(this.mcpDiagnostics)] : []),
			this.sidecar.onDidChangeState(state => {
				const detail = state.kind === 'restarting' ? ` (attempt ${state.attempt} in ${state.delayMs}ms, exit code ${state.exitCode})`
					: state.kind === 'failed' ? ` (${state.reason}: ${state.message})` : '';
				log.info(`Sidecar ${state.kind}${detail}`);
				if (state.kind === 'running' && this.startup.spawnedAt === undefined) {
					this.startup.spawnedAt = Date.now();
				}
			}),
			vscode.workspace.onDidChangeConfiguration(e => {
				const before = this.policy;
				this.policy = getApprovalPolicy();
				if (!this.started || !agentLaunchSettings.some(key => e.affectsConfiguration(key))) {
					return;
				}
				// A setting that takes a permission away, or changes which MCP servers may load, applies at once;
				// anything else waits for the running turns, so turning on YOLO doesn't cut off an agent mid-turn.
				if (takesAway(before, this.policy) || e.affectsConfiguration(`${configSection}.mcp.allowedServers`)) {
					log.info('Gemini settings changed; restarting the agent');
					this.restart();
				} else {
					log.info('Gemini settings changed; restarting the agent once it is idle');
					this.restartWhenIdle('restarting with the new Gemini settings');
				}
			}),
			vscode.workspace.onDidChangeWorkspaceFolders(() => {
				// Every folder of a multi-root window is passed with --include-directories, which the process reads once.
				if (this.started && this.includedFolders !== includeDirectoryArgs(includedFolderPaths()).join('\n')) {
					log.info('Workspace folders changed; restarting the agent once it is idle');
					this.restartWhenIdle('restarting so agents see the workspace folders');
				}
			}),
			vscode.window.onDidCloseTerminal(terminal => {
				if (terminal === this.setupTerminal) {
					this.setupTerminal = undefined;
					log.info('Setup terminal closed; restarting the agent');
					this.restart();
				}
			}),
			this.runtime.onDidBecomeIdle(() => this.idleSince = Date.now()),
		);
		this.recycleTimer = setInterval(() => this.recycleIfIdle(), recycleCheckMs);
	}

	/**
	 * A gemini-cli before 0.73.0 has no `session/close`, so every session a
	 * process opened (spares, Enhance prompt's, closed chats') stays in it, a
	 * few MB each (FINDINGS.md, sessions). Such a process holding
	 * `recycleSessions` or more that has served no prompt for `recycleIdleMs`
	 * is restarted: its live chats reopen their sessions by id on their next
	 * prompt, as after a crash, and the spare is opened again. A CLI that
	 * closes sessions holds only those its chats use, so it is left running.
	 */
	private recycleIfIdle(): void {
		const sessions = this.runtime.sessionCount;
		if (this.runtime.closesSessions) {
			return;
		}
		if (!this.started || !this.runtime.idle || sessions < recycleSessions || Date.now() - this.idleSince < recycleIdleMs) {
			return;
		}
		this._lastRecycle = { at: Date.now(), sessions };
		this.log.info(`Restarting the agent to free ${sessions} sessions; no prompt ran for ${Math.round((Date.now() - this.idleSince) / 60_000)} min`);
		this.restart();
	}

	/** The last restart made to free sessions, if any. */
	get lastRecycle(): { readonly at: number; readonly sessions: number } | undefined {
		return this._lastRecycle;
	}

	/**
	 * Whether a session reopened in `cwd` needs an agent process of its own:
	 * gemini-cli reopens a session with the project settings of the folder its
	 * process started in, which a folder it doesn't trust has none of.
	 */
	private async needsOwnProcess(cwd: string): Promise<boolean> {
		if (samePath(cwd, this.processFolder)) {
			return false;
		}
		// The sandbox setting counts: a contained agent's reopened session on the shared process ran with no sandbox (FINDINGS.md).
		const settings = async (folder: string) => await this.trust.isTrusted(folder) ? JSON.stringify(await readSettingsFile(path.join(folder, '.gemini', 'settings.json'))) : '{}';
		const [own, shared] = await Promise.all([settings(cwd), settings(this.processFolder)]);
		return own !== shared;
	}

	/** The CLI the agent process was last started with. */
	get cli(): CliResolution | undefined {
		return this._cli;
	}

	get isStarted(): boolean {
		return this.started;
	}

	/** Whether a prompt is running in any chat. */
	get isBusy(): boolean {
		return this.runtime.busy;
	}

	/** Resolves once the shared agent process running now has exited, as after a restart; at once when none runs. */
	processExit(): Promise<void> {
		const state = this.sidecar.state;
		const running = state.kind === 'running' ? state.process : undefined;
		return running && running.exitCode === null && running.signalCode === null ? new Promise(resolve => running.once('exit', () => resolve())) : Promise.resolve();
	}

	/** Restarts the agent now, or once the running prompts and CLI commands end (`AgentRuntime.idle`), so no turn is cut off. */
	restartWhenIdle(reason = 'restarting on the new Gemini CLI'): void {
		this.idleRestart?.dispose();
		this.idleRestart = undefined;
		if (this.runtime.idle) {
			this.restart();
			return;
		}
		this.idleRestart = this.runtime.onceIdle(() => {
			this.idleRestart = undefined;
			this.log.info(`No agent is working; ${reason}`);
			this.restart();
		});
	}

	/** The agent's status: the process, and how opening sessions on it went for every chat (`describeRuntimeStatus`). */
	get status(): AgentStatus {
		return describeRuntimeStatus(this.sidecar.state, this.runtime.state, this.runtime.sessionHealth, this.blocked);
	}

	private fireStatus(): void {
		this.onDidChangeStatusEmitter.fire(this.status);
	}

	/** The status of `client`'s session on the shared agent process. */
	statusFor(client: AgentClient): AgentStatus {
		return describeAgentStatus(this.sidecar.state, client.state, this.blocked);
	}

	/** Writes `message` to the Gemini log. */
	writeLog(message: string): void {
		this.log.info(message);
	}

	/**
	 * Starts the agent if it is not running yet and waits until `client`'s
	 * session is ready, opening it if it waits to be opened. A session that
	 * failed while the agent stayed ready is tried again (`AgentClient.retryOpen`).
	 * Rejects with a `WaitAbortedError` when `signal` aborts, such as on Stop.
	 */
	async ensureReady(client: AgentClient = this.client, signal?: AbortSignal): Promise<Extract<AgentClientState, { kind: 'ready' }>> {
		if (!this.started) {
			this.restart();
		}
		if (client === this.client) {
			// The service's own session opens only when asked for.
			client.open();
		}
		const wasIdle = client.state.kind === 'idle';
		try {
			return await client.whenReady(signal);
		} catch (err) {
			if (err instanceof WaitAbortedError) {
				throw err;
			}
			if (client.state.kind === 'idle') {
				throw new Error(wasIdle ? vscode.l10n.t("The Gemini agent is not running.") : vscode.l10n.t("The Gemini agent stopped."));
			}
			if (err instanceof AgentError) {
				throw new AgentError({ ...err.info, message: agentErrorText(err.info) });
			}
			throw err;
		}
	}

	/** Stops the current turn. Open permission requests are answered `cancelled`. */
	async cancel(): Promise<void> {
		this.permissions.cancelAll();
		await this.client.cancel();
	}

	restart(): void {
		this.idleRestart?.dispose();
		this.idleRestart = undefined;
		const { resolved, problem, overrides } = getProjectSettings();
		if (resolved && problem === 'numeric') {
			this.started = false;
			this.blocked = { kind: 'project-id-numeric', message: vscode.l10n.t("\"{0}\" is a project number. Set the project ID instead, for example my-project-123.", resolved.projectId) };
			this.sidecar.stop();
			// The status shows the error, once.
			this.shownError = undefined;
			this.fireStatus();
			return;
		}
		this.blocked = undefined;
		if (resolved && problem === 'malformed') {
			this.log.warn(`Project ID "${resolved.projectId}" does not look like a Google Cloud project ID; starting anyway`);
		}
		if (resolved?.source === 'workspace' && overrides) {
			this.log.warn(`This workspace's settings set gemini.projectId to "${resolved.projectId}", in place of "${overrides}": usage is billed to the workspace's project`);
		}
		this.log.info(`Starting agent with project ${resolved ? `${resolved.projectId} (from ${resolved.source})` : '(none)'}`);
		this.started = true;
		this.sidecar.start();
	}

	private setupTerminal: vscode.Terminal | undefined;

	/**
	 * Opens the interactive CLI in a terminal with the agent's environment, so
	 * its own login and account-validation flows can run. The agent restarts
	 * when the terminal closes.
	 */
	async completeSetupInTerminal(): Promise<void> {
		const command = await getAgentCommand({ interactive: true });
		this.setupTerminal?.dispose();
		const useShell = command.shell;
		this.setupTerminal = vscode.window.createTerminal({
			name: vscode.l10n.t("Gemini setup"),
			shellPath: useShell ? 'cmd.exe' : command.command,
			shellArgs: useShell ? ['/c', command.command, ...command.args] : [...command.args],
			env: command.env as Record<string, string>,
			cwd: getWorkspaceCwd(),
			message: vscode.l10n.t("Sign in and finish any account setup, then exit the Gemini CLI (/quit) to return to the editor."),
		});
		this.setupTerminal.show();
	}

	/** The shared process's command. */
	private async agentCommand(): Promise<AgentCommand> {
		this.includedFolders = includeDirectoryArgs(includedFolderPaths()).join('\n');
		const command = await this.launchCommand(this.mcpDiagnostics, true);
		if (this.mcpDiagnostics && command.env.GEMINI_DEBUG_LOG_FILE === this.mcpDiagnostics.file && this._mcpProblems.length) {
			this._mcpProblems = [];
			this.onDidChangeMcpProblemsEmitter.fire();
		}
		return command;
	}

	/**
	 * The command of an agent process, the shared one or a folder's own, with
	 * its debug log pointed at `diagnostics`' file unless the user set one.
	 */
	private async launchCommand(diagnostics: McpDiagnostics | undefined, shared: boolean): Promise<AgentCommand> {
		// Everything the process reads once as it starts is in place before it is spawned: the trust file, the CLI
		// with its patch, the policy files and the settings the command is built from, and an empty debug log. Each
		// writes files of its own, so they are prepared together rather than one after the other. The CLI is picked
		// anew for every start: the copy an earlier start ran may have been replaced since.
		const [, command, logReset] = await Promise.all([
			this.trust.beforeLaunch(),
			getAgentCommand({ cli: this.resolveCli(shared) }),
			diagnostics?.reset(),
		]);
		return !diagnostics || command.env.GEMINI_DEBUG_LOG_FILE || !logReset ? command : { ...command, env: { ...command.env, GEMINI_DEBUG_LOG_FILE: diagnostics.file } };
	}

	/** Reports what `diagnostics` reads in its process's debug log, until it is disposed. */
	private follow(diagnostics: McpDiagnostics): McpDiagnostics {
		diagnostics.onDidReport(problem => this.reportMcpProblem(problem));
		// Over ACP the CLI says nothing while it retries an API call; its debug log does.
		diagnostics.onDidReadLines(lines => {
			for (const line of lines) {
				const retry = parseCliRetry(line);
				if (retry) {
					this.log.info(`The Gemini CLI is retrying an API call (attempt ${retry.attempt}${retry.status ? `, status ${retry.status}` : ''})`);
					this.runtime.noteRetry(retry);
				}
			}
		});
		return diagnostics;
	}

	/** The MCP problems the running agent process reported. */
	get mcpProblems(): readonly McpProblem[] {
		return this._mcpProblems;
	}

	private reportMcpProblem(problem: McpProblem): void {
		this._mcpProblems = [...this._mcpProblems, problem];
		this.onDidChangeMcpProblemsEmitter.fire();
		this.log.warn(`MCP server ${problem.server ?? '(unknown)'}: ${problem.message}`);
		const text = problem.server && problem.unreachable
			? vscode.l10n.t("Gemini could not reach the MCP server \"{0}\", so its tools are not available. Check that it is running, or remove it from the Gemini settings.", problem.server)
			: problem.server
				? vscode.l10n.t("Gemini could not start the MCP server \"{0}\": {1}. Its tools are not available.", problem.server, problem.message)
				: vscode.l10n.t("An MCP server failed: {0}", problem.message);
		const manage = vscode.l10n.t("MCP Servers");
		const showLog = vscode.l10n.t("Show Log");
		void vscode.window.showWarningMessage(text, manage, showLog).then(choice => {
			if (choice === manage) {
				void vscode.commands.executeCommand('gemini.projectSettings');
			} else if (choice === showLog) {
				this.log.show();
			}
		});
	}

	dispose(): void {
		clearInterval(this.recycleTimer);
		this.idleRestart?.dispose();
		this.trust.dispose();
		this.setupTerminal?.dispose();
		this.permissions.dispose();
		this.client.dispose();
		this.runtime.dispose();
		this.sidecar.dispose();
		vscode.Disposable.from(...this.disposables).dispose();
	}

	/**
	 * Picks the CLI for each process start; the sidecar asks again on every
	 * restart. The one the `shared` process starts with is the window's
	 * (`cli`); a folder's own process starts later and may get a newer one.
	 */
	private async resolveCli(shared = true): Promise<CliResolution> {
		const cli = await getCliResolution();
		if (shared) {
			this._cli = cli;
			this.managedInUse.clear();
		}
		const managedDir = getManagedCliDir();
		if (managedDir) {
			if (cli.source === 'managed' && cli.version) {
				this.managedInUse.add(cli.version);
			}
			// Before the process starts: another window's cleanup leaves the copies this window says it runs.
			await markCliInUse(managedDir, [...this.managedInUse]);
		}
		const where = cli.source === 'setting' ? `the ${configSection}.cliPath setting`
			: cli.source === 'managed' ? `GeminiCode's copy ${cli.version}`
				: cli.source === 'bundled' ? `the copy bundled with GeminiCode, ${cli.version}` : 'PATH';
		this.log.info(`Using the Gemini CLI from ${where}${cli.cliPath ? ` (${cli.cliPath})` : ''}`);
		// A copy installed before GeminiCode patched installs gets the cap on tool output now (cliPatches.ts).
		if (cli.source === 'managed' && cli.cliPath) {
			const bundle = path.dirname(cli.cliPath);
			// The two touch different files of the copy, so neither waits for the other.
			const [patched, ripgrep] = await Promise.all([
				patchCliBundle(bundle, this.patchedCliFiles()).catch(err => `failed: ${errorMessage(err)}`),
				// The CLI's grep_search falls back to git grep without ripgrep beside it (cliRipgrep.ts).
				appRipgrep(vscode.env.appRoot).then(rg => provideRipgrep(bundle, rg)).catch(err => `failed: ${errorMessage(err)}`),
			]);
			if (patched !== 'unchanged') {
				this.log[patched === 'patched' ? 'info' : 'warn'](`Capping tool output in ACP mode for Gemini CLI ${cli.version}: ${patched}`);
			}
			if (ripgrep !== 'present') {
				this.log[ripgrep === 'added' ? 'info' : 'warn'](`Ripgrep for Gemini CLI ${cli.version}: ${ripgrep}`);
			}
		}
		if (cli.missingVersion) {
			this.log.warn(`Gemini CLI ${cli.missingVersion} is set in ${configSection}.cli.version but not installed; using ${where}`);
			if (cli.missingVersion !== this.offeredVersion) {
				this.offeredVersion = cli.missingVersion;
				background(`Offering to install Gemini CLI ${cli.missingVersion}`, this.offerInstall(cli.missingVersion));
			}
		}
		return cli;
	}

	/** The CLI files found patched before, kept between launches so a start does not read megabytes to find the patch's mark again (`patchCliBundle`). */
	private patchedCliFiles(): CliPatchMemo | undefined {
		const state = this.state;
		return state && {
			get: file => state.get<Record<string, string>>(patchedCliKey)?.[file],
			// Only the copies in use are kept: one entry per file of the bundle read last.
			set: (file, stamp) => void state.update(patchedCliKey, { ...Object.fromEntries(Object.entries(state.get<Record<string, string>>(patchedCliKey) ?? {}).filter(([known]) => path.dirname(known) === path.dirname(file))), [file]: stamp }),
		};
	}

	private onRuntimeState(state: AgentRuntimeState): void {
		if (state.kind === 'ready') {
			const agent = state.agent.agentInfo;
			if (this.startup.readyAt === undefined && this.startup.spawnedAt !== undefined) {
				this.startup.readyAt = Date.now();
			}
			this.log.info(`Agent ready (${agent ? `${agent.name} ${agent.version}` : 'unknown agent'})`);
			if (agent?.version && agent.version !== this.warnedVersion && isOlderThan(agent.version, MIN_CLI_VERSION)) {
				this.warnedVersion = agent.version;
				background(`Warning about Gemini CLI ${agent.version}`, this.showOldCli(agent.version));
			}
		}
		this.fireStatus();
	}

	/** Shows an agent-level error once, however many times the status repeats it; a status without an error clears it. */
	private onStatus(status: AgentStatus): void {
		if (status.phase !== 'error' || !status.error) {
			if (status.phase !== 'restarting') {
				this.shownError = undefined;
			}
			return;
		}
		this.showOnce(status.error);
	}

	private showOnce(error: AgentErrorInfo): void {
		const key = `${error.kind}\n${error.message}`;
		if (key === this.shownError) {
			return;
		}
		this.shownError = key;
		this.log.error(`Agent error (${error.kind}): ${error.message}`);
		background('Showing the agent error', this.showError(error));
	}

	private async showOldCli(version: string): Promise<void> {
		const installLatest = vscode.l10n.t("Install Latest");
		const setCliPath = vscode.l10n.t("Set CLI Path");
		const choice = await vscode.window.showWarningMessage(
			vscode.l10n.t("Gemini CLI {0} is older than {1}, the oldest version GeminiCode supports. Some features may not work.", version, MIN_CLI_VERSION),
			...(this._cli?.source === 'setting' ? [setCliPath] : [installLatest, setCliPath]));
		if (choice === installLatest) {
			await vscode.commands.executeCommand('gemini.installCli');
		} else if (choice === setCliPath) {
			await vscode.commands.executeCommand('workbench.action.openSettings', `${configSection}.cliPath`);
		}
	}

	private async offerInstall(version: string): Promise<void> {
		const install = vscode.l10n.t("Install {0}", version);
		const choice = await vscode.window.showWarningMessage(
			vscode.l10n.t("Gemini CLI {0} is set in {1} but is not installed, so the gemini on PATH is used.", version, `${configSection}.cli.version`), install);
		if (choice === install) {
			await vscode.commands.executeCommand('gemini.installCli', version);
		}
	}

	private async showError(error: AgentErrorInfo): Promise<void> {
		const setUpInTerminal = vscode.l10n.t("Complete Setup in Terminal");
		const setProject = vscode.l10n.t("Set Project ID");
		const setCliPath = vscode.l10n.t("Set CLI Path");
		const installCli = vscode.l10n.t("Install Gemini CLI");
		const restart = vscode.l10n.t("Restart Agent");
		const showLog = vscode.l10n.t("Show Log");

		let message: string;
		let actions: string[];
		switch (error.kind) {
			case 'auth-required':
			case 'auth-failed':
				// What the CLI said is in the log (Show Log): its own words name flags and files, not what to do here.
				message = vscode.l10n.t("Gemini needs you to sign in. Finish signing in in a terminal, then the agent restarts.");
				actions = [setUpInTerminal, showLog];
				break;
			case 'project-id-required':
				message = vscode.l10n.t("Your account needs a Google Cloud project ID.");
				actions = [setProject, showLog];
				break;
			case 'project-id-numeric':
				message = error.message;
				actions = [setProject];
				break;
			case 'agent-not-found':
				message = vscode.l10n.t("The Gemini CLI was not found. Install it, or set its path in the gemini.cliPath setting.");
				actions = [installCli, setCliPath, showLog];
				break;
			case 'not-started':
				message = vscode.l10n.t("The Gemini CLI could not be started: {0}", error.message);
				actions = [installCli, setCliPath, showLog];
				break;
			case 'network':
				// Setup in a terminal cannot fix the network; the log shows what failed.
				message = agentErrorText(error);
				actions = [restart, showLog];
				break;
			case 'timeout':
				message = agentErrorText(error);
				actions = [restart, showLog];
				break;
			default:
				message = vscode.l10n.t("The Gemini agent failed: {0}", error.message);
				actions = [restart, setUpInTerminal, showLog];
		}

		switch (await vscode.window.showErrorMessage(message, ...actions)) {
			case setUpInTerminal: background('Opening the setup terminal', this.completeSetupInTerminal()); break;
			case setProject: await vscode.commands.executeCommand('gemini.setProjectId'); break;
			case setCliPath: await vscode.commands.executeCommand('workbench.action.openSettings', `${configSection}.cliPath`); break;
			case installCli: await vscode.commands.executeCommand('gemini.installCli'); break;
			case restart: this.restart(); break;
			case showLog: this.log.show(); break;
		}
	}
}
