/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Agent worktrees: an agent can work on its own branch in its own folder
// (`git worktree`), so agents running side by side never edit the same files.
// The folders live under ~/.geminicode/worktrees rather than inside the
// repository, so the open workspace's search, file watchers and language
// servers don't see every file twice.

import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { comparablePath, samePath, writeFileAtomic } from './fsUtil';
import { cliHome } from './cli/formats';
import { stopProcessGroup } from './processStop';
import { acknowledgementsFile, dropAcknowledgements } from './subagentFiles';
import { testFirstRef } from './testFirst';

/** An agent's own branch and folder. Plain data, kept with the agent. */
export interface AgentWorktree {
	/** The worktree's top folder. */
	readonly folder: string;
	/** Where the agent runs: the workspace's place inside the worktree. */
	readonly cwd: string;
	readonly branch: string;
	/** The branch (or short commit) it was made from, which Merge Back merges into by default. */
	readonly base: string;
}

/** What went wrong with a git command that talks to a server, in terms the user can act on. */
export type GitNetworkProblem = 'vpn' | 'signIn' | 'timeout';

export class GitError extends Error {
	constructor(message: string, readonly stderr: string, readonly problem?: GitNetworkProblem) {
		super(message);
	}
}

/** The git commands that talk to a server, which get a time limit and an ssh that never prompts. */
const networkCommands: readonly string[] = ['fetch', 'push', 'pull', 'ls-remote', 'clone'];
/** How long a git command that talks to a server may take. */
const networkGitTimeoutMs = 60_000;
/** The ssh git uses for those, unless the user set their own: no prompt to hang on, and a quick give-up on a host that doesn't answer. */
const batchSsh = 'ssh -o BatchMode=yes -o ConnectTimeout=10';

/** What a network git command's stderr means, when it is a usual failure: no route (the VPN), or no sign-in. */
export function gitNetworkProblem(stderr: string): GitNetworkProblem | undefined {
	if (/Permission denied \(|Authentication failed|terminal prompts disabled|could not read (Username|Password)|Host key verification failed|HTTP Basic: Access denied|returned error: 40[13]/i.test(stderr)) {
		return 'signIn';
	}
	if (/Could not resolve host|Operation timed out|Connection timed out|Connection refused|Network is unreachable|No route to host|ssh: connect to host|unable to access .*: (Failed to connect|Couldn't connect)/i.test(stderr)) {
		return 'vpn';
	}
	return undefined;
}

/** The plain words for a network problem. */
function gitNetworkMessage(problem: GitNetworkProblem): string {
	switch (problem) {
		case 'vpn': return 'Git couldn\'t reach the server. Check your VPN.';
		case 'signIn': return 'Git couldn\'t sign in to the server. Sign in with git once in a terminal (run git fetch there), then try again.';
		case 'timeout': return `Git got no answer from the server within ${networkGitTimeoutMs / 1000} s. Check your VPN.`;
	}
}

/** Whether the user set an ssh for git themselves (in the environment, or core.sshCommand), which is then left alone. */
async function ownSsh(cwd: string): Promise<boolean> {
	if (process.env.GIT_SSH_COMMAND || process.env.GIT_SSH) {
		return true;
	}
	return new Promise(resolve => execFile('git', ['config', '--get', 'core.sshCommand'], { cwd, env: { ...process.env, LC_ALL: 'C' } }, (err, stdout) => resolve(!err && !!String(stdout).trim())));
}

/**
 * Names the folders of contained agents, in this process's environment: git run there by GeminiCode runs
 * nothing the repository's settings name. Kept in the environment, not in a variable of this module, since
 * the bundles loaded on first use each carry their own copy of this module and must agree.
 */
const hardenedVariable = 'GEMINICODE_GIT_HARDENED';

function hardenedFolders(env: NodeJS.ProcessEnv = process.env): string[] {
	return (env[hardenedVariable] ?? '').split(path.delimiter).filter(Boolean);
}

/**
 * Marks `folder`, a contained agent's copy, as one where GeminiCode's own git runs no hook and no
 * file-system monitor. The sandbox lets a contained agent's git commands write the repository's
 * shared `.git` (a commit needs to), so a hook or a `core.fsmonitor` program written there would
 * otherwise run, outside the sandbox, the next time GeminiCode asks git for the copy's status.
 */
export function setGitHardened(folder: string, on: boolean): void {
	const key = path.resolve(folder);
	const folders = [...hardenedFolders().filter(each => each !== key), ...on ? [key] : []];
	if (folders.length) {
		process.env[hardenedVariable] = folders.join(path.delimiter);
	} else {
		delete process.env[hardenedVariable];
	}
}

/** The settings git is given, above the repository's own, when it runs in a hardened folder. */
const hardenedSettings: readonly (readonly [string, string])[] = [['core.fsmonitor', 'false'], ['core.hooksPath', '/dev/null'], ['diff.external', ''], ['core.pager', 'cat']];

/**
 * The environment that gives git `hardenedSettings` when `cwd` is in a hardened folder, after any
 * settings the user's own environment already passes this way; empty elsewhere.
 */
export function hardenedGitEnv(cwd: string, env: NodeJS.ProcessEnv = process.env): Record<string, string> {
	const resolved = path.resolve(cwd);
	if (!hardenedFolders().some(folder => resolved === folder || resolved.startsWith(`${folder}${path.sep}`))) {
		return {};
	}
	const first = Math.max(0, Number.parseInt(env.GIT_CONFIG_COUNT ?? '0', 10) || 0);
	const added: Record<string, string> = { GIT_CONFIG_COUNT: String(first + hardenedSettings.length) };
	for (const [i, [key, value]] of hardenedSettings.entries()) {
		added[`GIT_CONFIG_KEY_${first + i}`] = key;
		added[`GIT_CONFIG_VALUE_${first + i}`] = value;
	}
	return added;
}

/**
 * How long a git command that stays on this machine may take. Far longer than
 * any does: it ends one held by a hook or a signing prompt that never
 * returns, behind which every later command in the repository would wait.
 */
const localGitTimeoutMs = 10 * 60_000;

/**
 * Runs git in `cwd`; rejects with its stderr. A command that talks to a
 * server (fetch, push...) is given up after `networkGitTimeoutMs`, runs ssh
 * in batch mode unless the user set their own, and fails in plain words for
 * the usual problems (no VPN, no sign-in); the raw stderr stays on the error.
 * Any other is ended after `localGitTimeoutMs`, or `timeoutMs` for one known
 * to take longer, and says so.
 */
export async function git(cwd: string, args: readonly string[], timeoutMs?: number): Promise<string> {
	const network = networkCommands.includes(args[0]);
	const ssh = network && !await ownSsh(cwd) ? { GIT_SSH_COMMAND: batchSsh } : {};
	const timeout = timeoutMs ?? (network ? networkGitTimeoutMs : localGitTimeoutMs);
	return new Promise((resolve, reject) => {
		execFile('git', args, { cwd, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C', ...ssh, ...hardenedGitEnv(cwd) }, timeout }, (err, stdout, stderr) => {
			if (err) {
				const raw = String(stderr);
				const detail = (raw.trim() || err.message).split('\n').filter(line => !/^hint:/.test(line)).join('\n');
				const problem = network ? (err.killed ? 'timeout' : gitNetworkProblem(raw)) : undefined;
				// Ended by the time limit, not by too much output, which also ends it. The error names the command alone, without its options or a commit's message.
				const timedOut = !network && err.killed && err.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER';
				reject(new GitError(problem ? gitNetworkMessage(problem) : timedOut ? `git ${args.find((arg, i) => !arg.startsWith('-') && args[i - 1] !== '-c')} timed out after ${timeout / 1000} s and was stopped. A hook or a signing prompt may be waiting for an answer.` : detail, raw || detail, problem));
			} else {
				resolve(String(stdout));
			}
		});
	});
}

/** The top folder of the repository `folder` is in, or undefined outside one. */
export async function repositoryRoot(folder: string): Promise<string | undefined> {
	try {
		return (await git(folder, ['rev-parse', '--show-toplevel'])).trim() || undefined;
	} catch {
		return undefined;
	}
}

/**
 * `folder`'s path inside its repository ('' at the top). Asked of Git rather
 * than worked out from `repositoryRoot`, which is the real path: through a
 * symlink (such as /tmp on macOS) the two would not line up.
 */
export async function folderInRepository(folder: string): Promise<string> {
	return (await git(folder, ['rev-parse', '--show-prefix'])).trim().replace(/\/$/, '');
}

/**
 * Where agent worktrees for `repository` go: ~/.geminicode/worktrees/<repository name>-<its path's hash>.
 * The folder is trusted along with its repository, so it is one repository's
 * alone: two repositories with the same folder name never share one.
 */
export function worktreesHome(repository: string, home: string = os.homedir()): string {
	return path.join(home, '.geminicode', 'worktrees', `${path.basename(repository) || 'repository'}-${createHash('sha256').update(comparablePath(repository)).digest('hex').slice(0, 8)}`);
}

/**
 * Where worktrees went before a repository's folder carried its path:
 * ~/.geminicode/worktrees/<repository name>, shared by every repository of
 * that name. Worktrees made there stay; its trust rule is never written
 * again, only removed.
 */
export function sharedWorktreesHome(repository: string, home: string = os.homedir()): string {
	return path.join(home, '.geminicode', 'worktrees', path.basename(repository) || 'repository');
}

/**
 * Where a project's coordinator runs: an empty folder of its own, so it has
 * no code to read and hands the work to threads, which run in worktrees.
 */
export function coordinatorHome(project: string, home: string = os.homedir()): string {
	return path.join(projectsHome(home), project.replace(/[^\w.-]+/g, '-'));
}

/** The folder that holds every coordinator's own folder. */
export function projectsHome(home: string = os.homedir()): string {
	return path.join(home, '.geminicode', 'projects');
}

/**
 * Where merge request reviews check out the branch they review:
 * ~/.geminicode/reviews/<repository name>. Never trusted for the Gemini CLI
 * (`ownTrustRules`), so a merge request's own Gemini settings, hooks and MCP
 * servers never run.
 */
export function reviewsHome(repository: string, home: string = os.homedir()): string {
	return path.join(allReviewsHome(home), path.basename(repository) || 'repository');
}

/** The folder that holds every repository's review checkouts. */
export function allReviewsHome(home: string = os.homedir()): string {
	return path.join(home, '.geminicode', 'reviews');
}

/** A free folder name in `parent` for `branch`: its last part, with -2, -3... if taken. */
export async function freeFolder(parent: string, branch: string): Promise<string> {
	const name = branch.split('/').pop()?.replace(/[^\w.-]+/g, '-') || 'agent';
	for (let n = 1; ; n++) {
		const candidate = path.join(parent, n === 1 ? name : `${name}-${n}`);
		try {
			await fs.access(candidate);
		} catch {
			return candidate;
		}
	}
}

/** The folder where `branch` is checked out, if the repository or one of its worktrees has it. */
export async function checkoutOf(repository: string, branch: string): Promise<string | undefined> {
	const text = await git(repository, ['worktree', 'list', '--porcelain']);
	let folder: string | undefined;
	for (const line of text.split('\n')) {
		if (line.startsWith('worktree ')) {
			folder = line.slice('worktree '.length).trim();
		} else if (line.trim() === `branch refs/heads/${branch}` && folder) {
			return folder;
		}
	}
	return undefined;
}

/**
 * The branches checked out in the copies GeminiCode made for agents, threads
 * and reviews of `repository` (`isAgentFolder`). Git refuses to check one out
 * anywhere else while its copy stands, so a list of branches to switch to
 * leaves them out.
 */
export async function branchesInAgentCopies(repository: string, home?: string): Promise<Set<string>> {
	const text = await git(repository, ['worktree', 'list', '--porcelain']).catch(() => '');
	const held = new Set<string>();
	let agents = false;
	for (const line of text.split('\n')) {
		if (line.startsWith('worktree ')) {
			agents = isAgentFolder(line.slice('worktree '.length).trim(), home);
		} else if (agents && line.startsWith('branch refs/heads/')) {
			held.add(line.slice('branch refs/heads/'.length).trim());
		}
	}
	return held;
}

/** Whether `branch` already exists in `repository`. */
export async function branchExists(repository: string, branch: string): Promise<boolean> {
	try {
		await git(repository, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]);
		return true;
	} catch {
		return false;
	}
}

/**
 * Makes a new branch from what `repository` has checked out, in a new folder.
 * `subfolder` is the workspace's path inside the repository, for the agent's `cwd`.
 */
export async function createWorktree(repository: string, branch: string, subfolder = '', home?: string): Promise<AgentWorktree> {
	const base = await currentBranch(repository);
	const parent = worktreesHome(repository, home);
	await fs.mkdir(parent, { recursive: true });
	const folder = await freeFolder(parent, branch);
	await git(repository, ['worktree', 'add', '--quiet', '-b', branch, folder, 'HEAD']);
	return { folder, cwd: path.join(folder, subfolder), branch, base };
}

/** The main checkout of the repository `folder` is in, when `folder` is in a worktree of it; `folder`'s own top otherwise. */
export async function mainRepository(folder: string): Promise<string> {
	const common = (await git(folder, ['rev-parse', '--path-format=absolute', '--git-common-dir'])).trim();
	return path.basename(common) === '.git' ? path.dirname(common) : (await git(folder, ['rev-parse', '--show-toplevel'])).trim();
}

/** What `folder`'s repository is in the middle of, which a fork can't carry: a merge, rebase, cherry-pick or revert. */
/**
 * Why `repository` cannot take a merge now: no branch checked out (a merge
 * onto a detached HEAD lands on no branch), or a merge, rebase, cherry-pick
 * or revert still in progress. Undefined when it can.
 */
export async function mergeRefusal(repository: string): Promise<'detached' | 'merge' | 'rebase' | 'cherry-pick' | 'revert' | undefined> {
	const head = (await git(repository, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
	if (head === 'HEAD') {
		return 'detached';
	}
	return unfinishedOperation(repository);
}

export async function unfinishedOperation(folder: string): Promise<'merge' | 'rebase' | 'cherry-pick' | 'revert' | undefined> {
	const marks = [['MERGE_HEAD', 'merge'], ['rebase-merge', 'rebase'], ['rebase-apply', 'rebase'], ['CHERRY_PICK_HEAD', 'cherry-pick'], ['REVERT_HEAD', 'revert']] as const;
	for (const [mark, operation] of marks) {
		const file = (await git(folder, ['rev-parse', '--path-format=absolute', '--git-path', mark])).trim();
		if (await pathExists(file)) {
			return operation;
		}
	}
	return undefined;
}

/**
 * Makes a new branch from what `parent` (a workspace folder or another
 * agent's worktree) has checked out, in a folder of its own, with `parent`'s
 * uncommitted changes and untracked files copied in; `parent` itself is left
 * as it is. `subfolder` is the agent's place inside the repository, for its
 * `cwd`. Rejects, leaving nothing behind, when `parent` is in the middle of a
 * merge or rebase, or when its changes can't be copied.
 */
export async function createWorktreeFrom(parent: string, branch: string, subfolder = '', home?: string): Promise<AgentWorktree> {
	const top = (await git(parent, ['rev-parse', '--show-toplevel'])).trim();
	const operation = await unfinishedOperation(top);
	if (operation) {
		throw new Error(`${path.basename(top)} is in the middle of a ${operation}; finish or abort it first.`);
	}
	const base = await currentBranch(top);
	// A tracked file whose time changed and whose content did not (a touch, a copied repository) makes
	// `stash create` fail with no message until the index is refreshed.
	await git(top, ['update-index', '-q', '--refresh']).catch(() => undefined);
	// A commit of the uncommitted changes, made without touching the folder or the stash list; empty when there are none.
	const changes = (await git(top, ['stash', 'create'])).trim();
	const untracked = (await git(top, ['ls-files', '--others', '--exclude-standard', '-z'])).split('\0').filter(Boolean);
	const repository = await mainRepository(top);
	const folders = worktreesHome(repository, home);
	await fs.mkdir(folders, { recursive: true });
	const folder = await freeFolder(folders, branch);
	await git(top, ['worktree', 'add', '--quiet', '-b', branch, folder, 'HEAD']);
	const worktree: AgentWorktree = { folder, cwd: path.join(folder, subfolder), branch, base };
	try {
		if (changes) {
			await git(folder, ['stash', 'apply', '--quiet', changes]);
		}
		for (const file of untracked) {
			await fs.mkdir(path.dirname(path.join(folder, file)), { recursive: true });
			await fs.cp(path.join(top, file), path.join(folder, file), { recursive: true, verbatimSymlinks: true });
		}
	} catch (err) {
		await removeWorktree(top, worktree, true).catch(() => undefined);
		throw err;
	}
	return worktree;
}

/** One repository's worktree in a thread that works in several, side by side in the thread's own folder. */
export interface RepoWorktree extends AgentWorktree {
	/** The repository's key in its project, which is also its folder's name in the thread's folder. */
	readonly key: string;
	/** The repository it was made from. */
	readonly repository: string;
}

/** Where a project's multi-repository threads keep their folders: ~/.geminicode/threads/<project>. */
export function threadsHome(project: string, home: string = os.homedir()): string {
	return path.join(allThreadsHome(home), project.replace(/[^\w.-]+/g, '-'));
}

/** The folder that holds every project's multi-repository thread folders. */
export function allThreadsHome(home: string = os.homedir()): string {
	return path.join(home, '.geminicode', 'threads');
}

/** Makes a new branch from what `repository` has checked out, at `folder` exactly, which must not exist yet. */
export async function createWorktreeAt(repository: string, branch: string, folder: string): Promise<AgentWorktree> {
	const base = await currentBranch(repository);
	await fs.mkdir(path.dirname(folder), { recursive: true });
	await git(repository, ['worktree', 'add', '--quiet', '-b', branch, folder, 'HEAD']);
	return { folder, cwd: folder, branch, base };
}

/** Folders a thread's agent never needs to search, whatever each repository's own ignore files say. */
const threadIgnores = ['node_modules/', 'dist/', 'build/', 'out/', 'target/', '.next/', '.nuxt/', '.output/', 'coverage/', '.turbo/', '.cache/', '.gradle/', '__pycache__/', '.venv/', 'vendor/'];

/**
 * The rules file a multi-repository thread's folder gets: which folder is
 * which repository, that they share one branch, and the project's memory.
 * The folder itself is not a repository, so this is GeminiCode's to write.
 */
export function threadGuide(repos: readonly { readonly key: string; readonly about?: string }[], branch: string, memory?: string): string {
	const lines = [
		'# This thread\'s repositories',
		'',
		`This folder holds one Git worktree for each repository this thread works in, all on the branch \`${branch}\`:`,
		'',
		...repos.map(repo => `- \`${repo.key}/\`${repo.about ? `: ${repo.about}` : ''}`),
		'',
		'This folder is not a repository itself. Run git, builds and tests inside a repository\'s folder (for example `cd ' + (repos[0]?.key ?? 'repo') + '` or `git -C ' + (repos[0]?.key ?? 'repo') + ' status`), and say which repository each change is in.',
		'If the work needs another of the project\'s repositories, call the add_repo tool rather than looking for it elsewhere on disk.',
	];
	if (memory?.trim()) {
		lines.push('', '# Project memory', '', 'From the project\'s settings, written or approved by the user:', '', memory.trim());
	}
	return `${lines.join('\n')}\n`;
}

/** Writes a multi-repository thread's GEMINI.md and .geminiignore into its folder. */
export async function writeThreadGuide(folder: string, guide: string): Promise<void> {
	await fs.mkdir(folder, { recursive: true });
	await writeFileAtomic(path.join(folder, 'GEMINI.md'), guide);
	await writeFileAtomic(path.join(folder, '.geminiignore'), `${threadIgnores.join('\n')}\n`);
}

export interface WorktreeStatus {
	/** Files changed in the worktree and not committed. */
	readonly uncommitted: number;
	/**
	 * Commits on the agent's branch that `into` does not have; when `into`
	 * is gone, commits no other branch or remote has. Undefined when git
	 * could not count them, which callers treat as work that would be lost.
	 */
	readonly commits: number | undefined;
}

/**
 * Every uncommitted change in `folder` by name and state, as git lists them. It walks the whole
 * tree, so one that needs it twice (Clean Up: the count, and what the copy holds) reads it once.
 */
export function copyStatus(folder: string): Promise<string> {
	return git(folder, ['status', '--porcelain=v1', '-z', '--untracked-files=normal']);
}

/**
 * How many files in `folder` are changed and not committed, new files included. The one count behind
 * every "does this copy hold work" question: it never depends on the user's own git settings
 * (`status.showUntrackedFiles=no` hides new files from a plain `git status`, and a copy holding
 * only new files then read as empty).
 */
export async function uncommittedCount(folder: string, status: (folder: string) => Promise<string> = copyStatus): Promise<number> {
	const entries = (await status(folder)).split('\0');
	let count = 0;
	for (let i = 0; i < entries.length; i++) {
		if (!entries[i]) {
			continue;
		}
		count++;
		// A rename or a copy is followed by the path it came from.
		if (/^[RC]|^.[RC]/.test(entries[i])) {
			i++;
		}
	}
	return count;
}

export async function worktreeStatus(worktree: AgentWorktree, into: string, status?: (folder: string) => Promise<string>): Promise<WorktreeStatus> {
	const [uncommitted, onBranch, elsewhere] = await Promise.all([
		uncommittedCount(worktree.folder, status),
		unmergedCommits(worktree.folder, worktree.branch, into),
		offBranchCommits(worktree.folder, worktree.branch, into),
	]);
	return { uncommitted, commits: onBranch === undefined || elsewhere === undefined ? undefined : onBranch + elsewhere };
}

/**
 * How many commits the copy has checked out that neither its recorded `branch` nor `into` has: an
 * agent that detached, or switched to a branch of its own making, and committed there. Counted on
 * the branch alone, such a copy read as empty and was removed with them. 0 on the branch itself;
 * undefined when git could not count them.
 */
async function offBranchCommits(folder: string, branch: string, into: string): Promise<number | undefined> {
	const count = async (args: readonly string[]) => Number((await git(folder, ['rev-list', '--count', 'HEAD', '--not', ...args])).trim());
	// `into` may be gone: then against the branch alone, which counts more, never less.
	return count([branch, into]).catch(() => count([branch])).catch(() => undefined);
}

/** What a merge into `repository`'s checked-out branch meets there. */
export interface MergeTargetStatus {
	/** Commits `into` has that `branch` lacks; undefined when they could not be counted. */
	readonly behind: number | undefined;
	/** Files with uncommitted changes in the checkout. */
	readonly dirty: number;
}

/** How far `into` moved on from `branch`, and the uncommitted work in `repository`, for the question before a merge. */
export async function mergeTargetStatus(repository: string, branch: string, into: string): Promise<MergeTargetStatus> {
	const [dirty, behind] = await Promise.all([
		uncommittedCount(repository).catch(() => 0),
		git(repository, ['rev-list', '--count', `${branch}..${into}`]).then(count => Number(count.trim()), () => undefined),
	]);
	return { behind, dirty };
}

/**
 * How many commits of `branch` are not in `into`. When `into` is gone
 * (deleted or renamed since the agent started), the commits no other branch
 * or remote has, which is what deleting the branch would lose; undefined
 * when that cannot be counted either. Never 0 for a count that failed.
 * A branch that is its own target (an agent fixing a merge request on the
 * request's own branch) is counted against what it tracks, since against
 * itself it always has nothing; with nothing tracked the count is unknown.
 */
async function unmergedCommits(folder: string, branch: string, into: string): Promise<number | undefined> {
	const count = async (args: readonly string[]) => Number((await git(folder, ['rev-list', '--count', ...args])).trim());
	if (into === branch) {
		return count([`${branch}@{upstream}..${branch}`]).catch(() => undefined);
	}
	try {
		return await count([`${into}..${branch}`]);
	} catch {
		// --exclude names a branch as --branches lists it, without refs/heads/; branch names can't hold glob characters.
		return count([branch, '--not', `--exclude=${branch}`, '--branches', '--remotes']).catch(() => undefined);
	}
}

/**
 * Commits everything in the worktree, running no hook: the commit is
 * GeminiCode's, on an agent's behalf, and a hook in the checkout may be
 * the agent's own work.
 */
export async function commitAll(folder: string, message: string): Promise<void> {
	await git(folder, ['add', '-A']);
	await git(folder, ['-c', 'core.hooksPath=/dev/null', 'commit', '--quiet', '--no-verify', '-m', message]);
}

export type MergeResult =
	| { readonly kind: 'merged' }
	| { readonly kind: 'conflicts'; readonly files: readonly string[] };

/**
 * Merges the agent's branch into what `repository` has checked out. On
 * conflicts the merge is left in progress for the user to finish in Source
 * Control; any other failure (such as local changes in the way) rejects.
 */
export async function mergeBranch(repository: string, branch: string): Promise<MergeResult> {
	try {
		await git(repository, ['merge', '--no-ff', '--no-edit', branch]);
		return { kind: 'merged' };
	} catch (err) {
		const files = (await git(repository, ['diff', '--name-only', '--diff-filter=U']).catch(() => '')).split('\n').filter(Boolean);
		if (files.length) {
			return { kind: 'conflicts', files };
		}
		throw err;
	}
}

/** The branch `repository` has checked out, or a short commit when detached. */
export async function currentBranch(repository: string): Promise<string> {
	const head = (await git(repository, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
	return head === 'HEAD' ? (await git(repository, ['rev-parse', '--short', 'HEAD'])).trim() : head;
}

/** How long `removeWorktree` waits before asking git a second time. */
const removeRetryMs = 400;

/** Whether `folder` is one GeminiCode made for an agent: inside ~/.geminicode/worktrees, reviews or threads, below the folder that groups it. */
export function isAgentFolder(folder: string, home: string = os.homedir()): boolean {
	const parts = path.relative(path.join(home, '.geminicode'), folder).split(path.sep);
	return parts.length >= 3 && ['worktrees', 'reviews', 'threads'].includes(parts[0]) && !parts.includes('..');
}

/**
 * Whether `worktree` is a checkout GeminiCode made of a merge request to review it: under the
 * reviews folder, on a `review/` branch. Told by where it is, not by the branch's name alone:
 * an agent of the user's on a branch they named `review/...` is an agent like any other, and
 * its commits are its work.
 */
export function isReviewCheckout(worktree: Pick<AgentWorktree, 'folder' | 'branch'>, home: string = os.homedir()): boolean {
	const relative = path.relative(allReviewsHome(home), worktree.folder);
	return worktree.branch.startsWith('review/') && !!relative && !relative.startsWith('..') && !path.isAbsolute(relative);
}

/**
 * Makes git forget the worktree it still lists at `folder` once that folder is gone, so the folder
 * or its branch can be used again. Only that one: `git worktree prune` drops every worktree whose
 * folder is away, the user's own on a drive that is not mounted included.
 */
export async function forgetMissingWorktree(repository: string, folder: string): Promise<void> {
	if (await pathExists(folder)) {
		return;
	}
	const common = path.resolve(repository, (await git(repository, ['rev-parse', '--git-common-dir'])).trim());
	const home = path.join(common, 'worktrees');
	const wanted = path.resolve(folder);
	const real = await fs.realpath(path.dirname(wanted)).then(parent => path.join(parent, path.basename(wanted)), () => wanted);
	for (const name of await fs.readdir(home).catch(() => [] as string[])) {
		const listed = (await fs.readFile(path.join(home, name, 'gitdir'), 'utf8').catch(() => '')).trim();
		const at = listed ? path.dirname(path.resolve(home, name, listed)) : undefined;
		if (at && (samePath(at, wanted) || samePath(at, real))) {
			await fs.rm(path.join(home, name), { recursive: true, force: true });
		}
	}
}

/**
 * A new copy for an agent whose copy and branch were removed when its work
 * was taken: the same branch name and folder, started from what `repository`
 * has checked out now, which holds the taken work once it is committed there.
 * Rejects when the branch or the folder exists again.
 */
export async function rebuildWorktree(repository: string, worktree: AgentWorktree): Promise<AgentWorktree> {
	const base = await currentBranch(repository);
	// Git still lists the removed folder until it is forgotten, and refuses to add it again meanwhile.
	await forgetMissingWorktree(repository, worktree.folder);
	await fs.mkdir(path.dirname(worktree.folder), { recursive: true });
	await git(repository, ['worktree', 'add', '--quiet', '-b', worktree.branch, worktree.folder, 'HEAD']);
	return { ...worktree, base };
}

/**
 * An agent that carries on after its work was merged starts from the merged
 * result: its branch moves to `into`, which holds all of it. Only for a copy
 * with nothing `into` lacks (`copySpent`), for which this loses nothing. The
 * branch's start is then `into` as it was (`startOf` reads the reset from the
 * reflog), so a later preview applies only what the agent does from here on,
 * not the merged work a second time.
 */
export async function continueFrom(worktree: AgentWorktree, into: string): Promise<void> {
	await git(worktree.folder, ['reset', '--quiet', '--hard', into]);
}

/**
 * Deletes the worktree's folder and, with `deleteBranch`, its branch, even
 * with unmerged work. The worktree says which repository it belongs to, so
 * one whose workspace has moved still goes; `repository` is used when it
 * can't. Git gives up half way when something still writes in the folder,
 * having dropped its own record of the worktree: it is asked once more, and
 * what is then left of a folder GeminiCode made (`isAgentFolder`) is deleted
 * as plain files. Rejects when the folder is still there.
 */
export async function removeWorktree(repository: string, worktree: AgentWorktree, deleteBranch: boolean, home: string = os.homedir()): Promise<void> {
	const folder = worktree.folder;
	if (await isCheckout(folder)) {
		repository = await mainRepository(folder).catch(() => repository);
	}
	// Forced twice: a locked worktree goes too.
	const remove = () => git(repository, ['worktree', 'remove', '--force', '--force', folder]);
	try {
		await remove().catch(() => new Promise(resolve => setTimeout(resolve, removeRetryMs)).then(remove));
	} catch (err) {
		if (await pathExists(folder)) {
			if (!isAgentFolder(folder, home)) {
				throw err;
			}
			await fs.rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
		}
		// Gone from disk: git forgets it.
		await forgetMissingWorktree(repository, folder).catch(() => undefined);
	}
	if (deleteBranch && await branchExists(repository, worktree.branch).catch(() => false)) {
		await git(repository, ['branch', '-D', worktree.branch]);
	}
	if (deleteBranch) {
		await forgetApprovedTests(repository, worktree.branch);
	}
	// The approvals of the project's subagents carried to this worktree go with it (subagents.ts).
	await dropAcknowledgements(acknowledgementsFile(home === os.homedir() ? cliHome() : path.join(home, '.gemini')), folder).catch(() => undefined);
}

/** Drops what Test First kept for `branch`'s approved tests: the branch is gone, or the agent whose tests they were. Most branches have none. */
export function forgetApprovedTests(repository: string, branch: string): Promise<void> {
	return git(repository, ['update-ref', '-d', testFirstRef(branch)]).then(() => undefined, () => undefined);
}

/**
 * Puts back a worktree whose folder was removed (Clean Up Merged Folders),
 * at the same place and on its branch as the branch now stands. Resolves
 * false when the branch is gone too; does nothing when the folder is there
 * and still a checkout.
 */
export async function restoreWorktree(repository: string, worktree: AgentWorktree): Promise<boolean> {
	if (await isCheckout(worktree.folder)) {
		return true;
	}
	if (!await branchExists(repository, worktree.branch)) {
		return false;
	}
	// Git still lists the removed folder until it is forgotten, and refuses to add it again meanwhile.
	await forgetMissingWorktree(repository, worktree.folder);
	await fs.mkdir(path.dirname(worktree.folder), { recursive: true });
	await git(repository, ['worktree', 'add', '--quiet', worktree.folder, worktree.branch]);
	return true;
}

/** Whether `folder` is the top of a checkout: not gone, and not a plain folder left behind (git would answer for a repository above it). */
async function isCheckout(folder: string): Promise<boolean> {
	try {
		const [top, real] = await Promise.all([git(folder, ['rev-parse', '--show-toplevel']), fs.realpath(folder)]);
		return top.trim() === real;
	} catch {
		return false;
	}
}

/** The bytes the files under `folder` take, symbolic links not followed; 0 when it is gone. */
export async function folderSize(folder: string): Promise<number> {
	let total = 0;
	const folders = [folder];
	// A few folders at a time: a worktree's node_modules can hold a hundred thousand files.
	while (folders.length) {
		const batch = folders.splice(0, 16);
		await Promise.all(batch.map(async each => {
			const entries = await fs.readdir(each, { withFileTypes: true }).catch(() => []);
			for (const entry of entries) {
				const full = path.join(each, entry.name);
				if (entry.isDirectory()) {
					folders.push(full);
				} else if (entry.isFile()) {
					total += await fs.lstat(full).then(stat => stat.size, () => 0);
				}
			}
		}));
	}
	return total;
}

/** The script a repository keeps for setting up a new agent worktree, relative to its top folder. */
export const setupScriptFile = path.join('.gemini', 'worktree-setup.sh');

/** The setup a new worktree gets, and, when it is the repository's own script, that script. */
export interface WorktreeSetup {
	readonly command: string;
	/** The repository's `.gemini/worktree-setup.sh`, which runs only once the user allowed its content (setupConsent.ts). */
	readonly script?: { readonly file: string; readonly content: string };
}

/**
 * The setup to run in a new worktree: the `gemini.agents.worktreeSetup` command when set, else
 * the repository's own `.gemini/worktree-setup.sh` when it has one, with its content. Undefined when neither.
 */
export async function worktreeSetup(repository: string, configured: string | undefined): Promise<WorktreeSetup | undefined> {
	if (configured?.trim()) {
		return { command: configured.trim() };
	}
	const file = path.join(repository, setupScriptFile);
	const content = await fs.readFile(file, 'utf8').catch(() => undefined);
	// From the repository, so a script not yet committed (and so not in the worktree) still runs.
	return content === undefined ? undefined : { command: `sh ${shellQuote(file)}`, script: { file, content } };
}

/** The command of `worktreeSetup`, for a caller that runs it as it is. */
export async function worktreeSetupCommand(repository: string, configured: string | undefined): Promise<string | undefined> {
	return (await worktreeSetup(repository, configured))?.command;
}

function shellQuote(value: string): string {
	return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * Runs `command` through the shell in the new worktree's top folder, with
 * GEMINI_SOURCE_REPOSITORY naming the repository it came from (to copy files
 * such as .env that Git does not carry). Resolves with the exit code; the
 * output goes to `onOutput` as it comes. `signal` stops it, with everything
 * it started (an install still running, say): it runs in a process group of
 * its own.
 */
export function runWorktreeSetup(command: string, worktree: AgentWorktree, repository: string, onOutput: (text: string) => void, signal?: AbortSignal): Promise<number> {
	return new Promise(resolve => {
		const child = spawn(command, {
			cwd: worktree.folder,
			shell: process.env.SHELL || true,
			env: { ...process.env, GEMINI_SOURCE_REPOSITORY: repository, GEMINI_WORKTREE: worktree.folder, GEMINI_BRANCH: worktree.branch },
			detached: process.platform !== 'win32',
		});
		const stop = () => stopProcessGroup(child);
		if (signal?.aborted) {
			stop();
		}
		signal?.addEventListener('abort', stop, { once: true });
		child.stdout.on('data', data => onOutput(String(data)));
		child.stderr.on('data', data => onOutput(String(data)));
		child.on('error', err => {
			onOutput(`${err.message}\n`);
			resolve(-1);
		});
		child.on('close', code => {
			signal?.removeEventListener('abort', stop);
			resolve(code ?? -1);
		});
	});
}

/** `branch`, or `branch-2`, `branch-3`... when taken in any of `repositories`. */
export async function freeBranchName(repositories: readonly string[], branch: string): Promise<string> {
	for (let n = 1; ; n++) {
		const candidate = n === 1 ? branch : `${branch}-${n}`;
		if (!(await Promise.all(repositories.map(repository => branchExists(repository, candidate)))).some(Boolean)) {
			return candidate;
		}
	}
}

/** Removes a multi-repository thread's worktrees, then its folder, which GeminiCode made and holds nothing else of the user's. */
export async function removeThreadFolder(repos: readonly RepoWorktree[], folder: string, deleteBranch: boolean, home: string = os.homedir()): Promise<void> {
	const results = await Promise.allSettled(repos.map(repo => removeWorktree(repo.repository, repo, deleteBranch, home)));
	if (path.dirname(path.dirname(folder)) === allThreadsHome(home)) {
		await fs.rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
	}
	const failed = results.find(result => result.status === 'rejected');
	if (failed) {
		throw failed.reason;
	}
}

/**
 * The folders a project needs trusted: the coordinators' own, which hold
 * nothing; the repository's threads' worktrees; and with several
 * repositories, the folders that hold a worktree of each.
 */
export function projectFolders(repository: string, threads: boolean, home: string = os.homedir()): string[] {
	return [projectsHome(home), worktreesHome(repository, home), ...threads ? [allThreadsHome(home)] : []];
}

/**
 * `task` on every item, `size` at a time, in order: enough in flight for a
 * long list of worktrees to be looked at quickly, without a git process per
 * item at once.
 */
export async function inBatches<T, R>(items: readonly T[], size: number, task: (item: T) => Promise<R>): Promise<R[]> {
	const results: R[] = [];
	for (let start = 0; start < items.length; start += size) {
		results.push(...await Promise.all(items.slice(start, start + size).map(task)));
	}
	return results;
}

/** Whether `folder` exists. */
export async function pathExists(folder: string): Promise<boolean> {
	try {
		await fs.stat(folder);
		return true;
	} catch {
		return false;
	}
}

/** Runs tasks one at a time per key, each once the last one queued under its key has ended, however it ended. */
export class TurnQueue {

	/** The last task queued under each key, while it runs. */
	private readonly tails = new Map<string, Promise<void>>();

	run<T>(key: string, task: () => Promise<T>): Promise<T> {
		const previous = this.tails.get(key) ?? Promise.resolve();
		const next = previous.catch(() => undefined).then(task);
		const tail = next.then(() => undefined, () => undefined);
		this.tails.set(key, tail);
		void tail.then(() => {
			if (this.tails.get(key) === tail) {
				this.tails.delete(key);
			}
		});
		return next;
	}
}

/**
 * The key a repository's git writes queue under: its main checkout's real
 * path, so a worktree of it, a symlink to it and the folder itself share one.
 */
async function repositoryKey(folder: string): Promise<string> {
	const main = await mainRepository(folder).catch(() => folder);
	return fs.realpath(main).catch(() => main);
}

const repositoryQueue = new TurnQueue();

/**
 * Runs `task` once every git write queued for the repository `folder` is in
 * has ended: adding a worktree, merging, committing and pushing take turns
 * per repository, whichever part of GeminiCode asks (Projects, the team
 * flows, Merge Back). `folder` may name several repositories, locked in a
 * fixed order so two callers can't wait on each other. Never nest a call for a repository the
 * task already holds.
 */
export async function inRepository<T>(folder: string | readonly string[], task: () => Promise<T>): Promise<T> {
	const keys = [...new Set(await Promise.all((typeof folder === 'string' ? [folder] : folder).map(repositoryKey)))].sort();
	const run = (index: number): Promise<T> => index < keys.length ? repositoryQueue.run(keys[index], () => run(index + 1)) : task();
	return run(0);
}
