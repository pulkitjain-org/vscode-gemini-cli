/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { errorMessage } from '../acp/errors';
import { samePath } from '../acp/fsUtil';
import type { GitLabClient, GitLabDiffFile, GitLabDiscussion, GitLabMr } from '../acp/gitlab';
import { jiraKeyIn } from '../acp/jira';
import { diffFiles, fetchBranches, fetchMergeRequestHead, reviewWorktree } from '../acp/releaseMerge';
import { addFixReplies, commentableRanges, draftFieldPattern, editableText, fileLabels, findingsToSend, foldFields, Hunk, inOneHunk, lineInDiff, mergeFindings, moveDraft, parseHunks, postItems, ReviewDraft, shortPath, splitSuggestion, threadPlace, threadsToFix, withoutPosted } from '../acp/reviewDraft';
import { type LocalChanges, newLocalReview, reviewKey, type SavedReview } from '../acp/reviewStore';
import { verifyForReader } from '../acp/verify';
import { snapshotTree, startOf } from '../acp/worktreeApply';
import { findingsForAgent, localReviewPrompt, type MrThreadForFix, notReviewed, parseReviewFindings, parseSuggestion, reviewPrompt, reviewSummary, suggestPrompt } from '../acp/teamFlowLogic';
import { git, type inRepository } from '../acp/worktrees';
import { tildify } from './displayText';
import type { AgentsView } from './agentsView';
import type { ChatController } from './chatController';
import { agentColumn } from './editorPlacement';
import { DiffThread, ReviewComments, ReviewDiffHost } from './reviewComments';
import { ReviewDiffs, reviewDiffTitle } from './reviewDiffs';
import type { TeamConnections } from './teamConnections';
import type { TeamFlowPanel } from './teamFlowPanel';
import type { ReviewCommentView, ReviewThreadView, ReviewView } from './teamFlowProtocol';
import { openTeamLink } from './teamLinks';
import { showError } from './errorNotice';

/** What a review needs from the team flows around it. */
export interface ReviewDeps {
	readonly extensionUri: vscode.Uri;
	readonly tools: TeamConnections;
	readonly agents: AgentsView;
	readonly diffs: ReviewDiffs;
	readonly comments: ReviewComments;
	gitlab(): GitLabClient;
	/** The clone of `project` to check out from; for the review of merge request `askFor`, asks the user when none is found. Undefined when they cancel. */
	cloneOf(project: string, gitlab: GitLabClient, askFor?: number, mode?: 'author'): Promise<{ folder: string; remote: string } | undefined>;
	/** The Pipeline, Quality gate, ticket and Approvals rows beside the review. */
	side(mr: GitLabMr, ticket: string | undefined, folder: string): Promise<ReviewView['side']>;
	/** The review changed: its draft, or it was posted or discarded. */
	changed(): void;
	/** Something was posted to GitLab: what the app shows of the merge request elsewhere is out of date. */
	posted(): void;
	/** The review is over: posted or discarded, with its page closed. */
	ended(session: ReviewSession): void;
	/** Remove Reviewer and Checkout after Post: ends the review, then removes its reviewer agent with its worktree and branch. */
	removeReviewer(session: ReviewSession): Promise<void>;
	/** An approval ends the review for good: removes its reviewer agent with its checkout and review/ branch, and leaves the page open. Resolves whether there was one to remove. */
	removeReviewerNow(session: ReviewSession): Promise<boolean>;
	/**
	 * Address Comments' Fix with Gemini: an agent on the merge request's branch fixes `threads` and commits, GeminiCode pushes, and the
	 * agent drafts its replies. `started` hears the agent's id as soon as it works. Resolves with the prompt the agent's last reply
	 * answers; with no prompt when nothing was pushed; undefined when the user cancelled.
	 */
	fixThreads(project: string, iid: number, threads: readonly MrThreadForFix[], started: (agentId: string, yours?: string) => void): Promise<{ readonly agentId: string; readonly prompt?: string } | undefined>;
	/** The extension bundle's repository lock: this class loads from dist/review.js, which has its own copy of the module. */
	readonly inRepository: typeof inRepository;
	/** The pages' bundle, as the extension bundle loads it. */
	pages(): typeof import('../pages');
}

/** How long after the last keystroke on the page the draft is saved and the diff's threads redrawn. */
const typingDelayMs = 500;

/**
 * What a second reader's review starts from: an agent's changes since its
 * branch started (or since the last commit, for an agent in the workspace
 * folder), or the uncommitted changes in a repository's folder. Undefined
 * when there is nothing changed to read.
 */
export async function localReviewStart(of: LocalChanges, agents: Pick<AgentsView, 'readerTarget'>): Promise<ReturnType<typeof newLocalReview> | undefined> {
	const target = of.agent !== undefined ? agents.readerTarget(of.agent) : undefined;
	if (of.agent !== undefined && !target) {
		throw new Error(vscode.l10n.t("That agent is gone, so its changes can't be read."));
	}
	const folder = target?.folder ?? of.folder!;
	const repository = target?.repository ?? folder;
	const base = (target?.branch ? await startOf(repository, target.branch, target.from) : undefined) ?? (await git(folder, ['rev-parse', 'HEAD'])).trim();
	const head = await snapshotTree(folder);
	if (!(await diffFiles(repository, base, head)).length) {
		return undefined;
	}
	return newLocalReview({
		folder, repository, title: target?.title ?? (folder.split(/[\\/]/).filter(Boolean).pop() ?? folder),
		...of.agent !== undefined ? { agent: of.agent } : {}, ...target?.branch ? { branch: target.branch } : {},
	}, { baseSha: base, headSha: head });
}

/** The local branch a review of merge request `iid` checks out: GeminiCode's own, so it may be reset to a new head. */
function reviewBranch(iid: number, sourceBranch: string): string {
	return `review/${iid}-${sourceBranch.replace(/[^\w.-]+/g, '-')}`.slice(0, 60);
}

/** Waits until the agent's turn, if one runs, is over. */
function whenIdle(controller: ChatController): Promise<void> {
	if (!controller.activity.busy) {
		return Promise.resolve();
	}
	return new Promise(resolve => {
		const listener = controller.onDidChangeActivity(activity => {
			if (!activity.busy) {
				listener.dispose();
				resolve();
			}
		});
	});
}

/** The agent's reply to its last prompt, when that prompt is `prompt`. */
function replyTo(controller: ChatController, prompt?: string): string | undefined {
	const items = controller.conversation;
	const lastUser = items.map(i => i.kind).lastIndexOf('user');
	const asked = items[lastUser];
	if (prompt !== undefined && (!asked || asked.kind !== 'user' || asked.text.trim() !== prompt.trim())) {
		return undefined;
	}
	return items.slice(lastUser + 1).flatMap(i => i.kind === 'agent' ? [i.text] : []).join('\n');
}

/**
 * One merge request review: the draft (saved as it changes, so it outlives
 * its page and the app), the Review page while it is open, the draft's
 * comments and the merge request's threads in the diffs, and the reviewer
 * agent Gemini reviews with. Nothing reaches GitLab until the user posts.
 */
export class ReviewSession implements vscode.Disposable, ReviewDiffHost {

	readonly key: string;
	private flow: TeamFlowPanel<ReviewView> | undefined;
	private mr: GitLabMr | undefined;
	private files: readonly GitLabDiffFile[] = [];
	private readonly hunks = new Map<string, Hunk[]>();
	private discussions: readonly GitLabDiscussion[] = [];
	/** Why the merge request's threads could not be read, when the last read of them failed: the page says so, never that there are none. */
	private threadsError: string | undefined;
	private side: ReviewView['side'] = [];
	private approvedByMe = false;
	private done: string | undefined;
	/** After Post, until the user keeps or removes them: offer to remove the reviewer and its checkout. */
	private offerRemove = false;
	/** After an approval: the reviewer and its checkout were removed with it. */
	private cleaned = false;
	private moved: { readonly head: string; readonly text: string } | undefined;
	private viewRev = 0;
	private readonly suggesting = new Set<string>();
	private readonly suggestNotes = new Map<string, string>();
	/** Address Comments: the threads an agent is fixing or is about to, those already sent to it, and what came of a fix that left no reply. */
	private readonly fixing = new Set<string>();
	/** The user's own checkout, while the fixing agent works in it and not in a copy. */
	private fixingIn: string | undefined;
	private readonly fixSent = new Set<string>();
	private readonly fixNotes = new Map<string, string>();
	/** The reviewer's requests run one after another. */
	private queue: Promise<unknown> = Promise.resolve();
	private typingTimer: ReturnType<typeof setTimeout> | undefined;
	private persisting: Promise<unknown> = Promise.resolve();
	private posted = false;
	private disposed = false;
	private ticketKey: string | undefined;

	constructor(private saved: SavedReview, private readonly deps: ReviewDeps) {
		this.key = reviewKey(saved.project, saved.iid);
	}

	get review(): SavedReview {
		return this.saved;
	}

	get agentId(): string | undefined {
		return this.saved.agentId;
	}

	/** Address Comments: the user's own merge request, read as its author. */
	private get author(): boolean {
		return this.saved.mode === 'author';
	}

	/** A second reader's review of an agent's changes or the user's own: no merge request, and nothing is posted. */
	private get local(): SavedReview['local'] {
		return this.saved.local;
	}

	/** The draft with what the user typed on the page taken in. */
	get draft(): ReviewDraft {
		const fields = this.flow?.fields;
		return fields ? foldFields(this.saved.draft, name => fields.get(name)) : this.saved.draft;
	}

	// --- Opening

	/** Shows the Review page, opening it again when it was closed. */
	async show(): Promise<void> {
		if (this.flow && !this.flow.isDisposed) {
			this.flow.panel.reveal(this.flow.panel.viewColumn);
			// Opened again from the picker: a local review's files may have changed while its page stood open.
			if (this.local && await this.checkMoved()) {
				this.render();
			}
			return;
		}
		this.openPanel();
		this.render();
		await this.place();
	}

	/** Reads the merge request, its diff and threads, and whether the source branch moved; then draws. */
	async load(): Promise<void> {
		if (this.local) {
			return this.loadLocal();
		}
		const gitlab = this.deps.gitlab();
		const { project, iid } = this.saved;
		const [mr, files] = await Promise.all([gitlab.mr(project, iid), gitlab.diffs(project, iid), this.readThreads()]);
		this.mr = mr;
		this.approvedByMe = !!mr.approvals?.approvedByMe;
		this.ticketKey = reviewTicket(mr, (await this.deps.tools.defaults(this.saved.repository)).jira?.projects);
		const head = mr.diffRefs?.headSha;
		if (!this.saved.refs && mr.diffRefs) {
			this.saved = { ...this.saved, refs: mr.diffRefs };
			this.setFiles(files);
			await this.ensureCommits();
			await this.fillLargeDiffs();
		} else if (head && this.saved.refs && head !== this.saved.refs.headSha) {
			// Keep showing the version the draft was written on until the user refreshes.
			this.moved = { head, text: await this.movedText(head) };
			this.setFiles(await this.filesAt(this.saved.refs.headSha, files));
		} else {
			this.setFiles(files);
			await this.ensureCommits();
			await this.fillLargeDiffs();
		}
		this.render();
		void this.deps.side(mr, this.ticketKey, this.saved.repository).then(side => {
			this.side = side;
			this.render();
		}, () => undefined);
	}

	/**
	 * A second reader's review: the changes are read from git in the folder
	 * that has them, from the commit they start at to the folder as it was
	 * when the review started (a tree, so uncommitted work counts). When the
	 * folder changed since, the page says so and Refresh moves the draft.
	 */
	private async loadLocal(): Promise<void> {
		const { repository, refs } = this.saved;
		if (!refs) {
			return;
		}
		this.mr = {
			projectId: 0, project: this.saved.project, iid: this.saved.iid, title: this.saved.title, author: '', sourceBranch: this.saved.source, targetBranch: this.saved.target,
			draft: false, url: '', updatedAt: '', reviewers: [], description: '', state: 'opened', diffRefs: refs,
		};
		this.setFiles(await diffFiles(repository, refs.baseSha, refs.headSha));
		await this.checkMoved();
		this.side = this.localSide();
		this.render();
	}

	/** Whether a local review's files are still the ones it read; sets the banner that offers Refresh, and resolves whether that changed. */
	private async checkMoved(): Promise<boolean> {
		const refs = this.saved.refs;
		const local = this.local;
		if (!refs || !local || this.posted) {
			return false;
		}
		const now = await snapshotTree(local.folder).catch(() => refs.headSha);
		const was = this.moved?.head;
		this.moved = now === refs.headSha ? undefined : { head: now, text: vscode.l10n.t("The files changed since this review started. Your draft stays; Refresh reads them as they are now.") };
		return this.moved?.head !== was;
	}

	/** The Verify row beside a second reader's review of an agent's changes. */
	private localSide(): ReviewView['side'] {
		const result = this.local?.agent ? this.deps.agents.readerTarget(this.local.agent)?.verify : undefined;
		if (!result || result.status === 'stopped') {
			return [];
		}
		const pill = result.status === 'passed' ? { text: vscode.l10n.t("Passed"), tone: 'ok' as const } : result.status === 'weakened' ? { text: vscode.l10n.t("Weakened"), tone: 'warn' as const } : { text: vscode.l10n.t("Failed"), tone: 'error' as const };
		return [{ tool: 'review', label: vscode.l10n.t("Verify"), detail: vscode.l10n.t("The reader was told this result"), pill }];
	}

	/** Starts the second reader: an agent in Plan mode in the folder with the changes, in a session of its own. */
	private async startReader(): Promise<void> {
		const local = this.local!;
		const refs = this.saved.refs;
		if (!refs) {
			return;
		}
		const target = local.agent ? this.deps.agents.readerTarget(local.agent) : undefined;
		const previous = this.saved.agentId && this.deps.agents.agentPlace(this.saved.agentId) ? this.saved.agentId : undefined;
		let agentId = previous;
		if (!agentId) {
			const reader = await this.deps.agents.startReader(local.folder, this.title(), { ...local.agent ? { agent: local.agent } : {}, quiet: this.quiet });
			if (!reader.plan) {
				// Without Plan mode (an older CLI, or turned off by policy) the reader could change the files it reads: it is sent nothing.
				throw new Error(vscode.l10n.t("Plan mode isn't available, so the reader could change files. It was started and sent nothing: pick a mode in its chat and ask it yourself."));
			}
			agentId = reader.id;
		} else if (!this.quiet) {
			await this.deps.agents.open(agentId);
		}
		this.saved = { ...this.saved, agentId, state: 'reviewing' };
		this.persist();
		this.render();
		await this.place();
		const files = this.files.map(f => ({ path: f.newPath, ...f.newFile ? { added: true } : {}, ...f.deletedFile ? { deleted: true } : {} }));
		const context = await this.deps.agents.index?.contextPack(this.saved.repository, files.map(f => f.path)).catch(() => undefined);
		const verify = verifyForReader(target?.verify, refs.headSha);
		const prompt = localReviewPrompt({ base: refs.baseSha, files, ...target ? { agent: target.title } : {}, ...verify ? { verify } : {}, ...context ? { context } : {} });
		const controller = this.deps.agents.controllerOf(agentId);
		await this.run(async () => {
			await controller?.send(prompt);
			await this.readReview();
		});
	}

	/** A Run's reading: the page and the reader's chat stay closed until the user opens them. */
	quiet = false;

	/** What a second reader's review is called: on its page, its agent and its diffs. */
	private title(): string {
		return this.local?.agent ? vscode.l10n.t("Review of {0}", this.saved.title) : vscode.l10n.t("Review of my changes in {0}", this.saved.title);
	}

	/** Starts Gemini's review: the reviewer's checkout, the agent, and the prompt. */
	async startReviewer(): Promise<void> {
		if (this.local) {
			return this.startReader();
		}
		const mr = this.mr;
		if (!mr) {
			return;
		}
		const { repository, remote, iid } = this.saved;
		// The ticket's text goes in the prompt: in its untrusted checkout the reviewer has no MCP tools to read it.
		const jira = this.ticketKey ? this.deps.tools.connectors.jira : undefined;
		const issue = jira && this.ticketKey ? jira.issue(this.ticketKey).catch(() => undefined) : undefined;
		// The target too, so the reviewer diffs against today's target: its shell can't sign in to fetch it.
		await fetchBranches(repository, remote, [mr.targetBranch]).catch(() => undefined);
		// The worktree on the review's branch, this review's or an earlier one's of the same merge request, moved to the new head.
		// One in the agents' trusted worktrees folder is made again in the untrusted reviews folder, unless an agent's record still has it.
		const branch = reviewBranch(iid, mr.sourceBranch);
		const inUse = (folder: string) => this.deps.agents.summaries().some(a => !!a.worktree && samePath(a.worktree.folder, folder));
		const worktree = await this.deps.inRepository(repository, () => reviewWorktree(repository, remote, mr.sourceBranch, branch, { inUse, ...mr.fromFork ? { mergeRequest: iid } : {} }));
		// Read-only from its session's first tool list: what the reviewer finds goes out only when the user posts it.
		this.deps.tools.markReadOnlyFolder(worktree.cwd);
		// The reviewer of an earlier review of this merge request works there already: it reviews again, so no second agent shares its folder.
		const previous = [this.saved.agentId, ...this.deps.agents.summaries().filter(a => a.worktree?.branch === branch && a.folder === repository).map(a => a.id)]
			.find(id => !!id && !!this.deps.agents.agentPlace(id));
		const agentId = previous ?? await this.deps.agents.startTeamAgent({ folder: repository, title: vscode.l10n.t("Review !{0} {1}", iid, mr.title), worktree, text: '' });
		if (!agentId) {
			throw new Error(vscode.l10n.t("The reviewer couldn't start."));
		}
		if (previous) {
			await this.deps.agents.open(previous);
		}
		this.saved = { ...this.saved, agentId, worktree, state: 'reviewing' };
		this.persist();
		this.render();
		await this.place();
		const controller = this.deps.agents.controllerOf(agentId);
		// Threads that could not be read when the page opened are read once more; the reviewer is told when they still can't be, so it never takes "none" for an answer.
		if (this.threadsError) {
			await this.readThreads();
		}
		const threads = this.threadsError ? 'unread' as const : this.discussions.filter(d => !d.resolved).map(d => ({ id: d.id, author: d.notes[0].author, body: d.notes.map(n => n.body).join('\n'), path: d.notes[0].path, line: d.notes[0].line }));
		const read = await issue;
		const ticket = this.ticketKey ? { key: this.ticketKey, ...read ? { text: `${read.summary}\n\n${read.description}`.trim() } : {} } : undefined;
		// In its untrusted checkout the reviewer has no index tools either: what the index knows around the changed files comes with the prompt.
		const files = this.files.map(f => f.newPath);
		const context = await this.deps.agents.index?.contextPack(repository, files).catch(() => undefined);
		const prompt = reviewPrompt({ iid, title: mr.title, url: mr.url, author: mr.author, sourceBranch: mr.sourceBranch, targetBranch: mr.targetBranch, description: mr.description }, ticket, remote, files, threads, context);
		await this.run(async () => {
			await controller?.send(prompt);
			await this.readReview();
		});
	}

	/** A review reopened while Gemini was still reviewing: its findings are read once the reviewer's turn ends. */
	async resume(): Promise<void> {
		const controller = this.saved.state === 'reviewing' && this.saved.agentId ? this.deps.agents.controllerOf(this.saved.agentId) : undefined;
		if (controller) {
			await this.run(async () => {
				await whenIdle(controller);
				await this.readReview();
			});
		}
	}

	/** Shows `error` on the page. */
	fail(error: unknown): void {
		if (this.flow && !this.flow.isDisposed) {
			this.flow.fail(error);
		} else {
			void showError(errorMessage(error));
		}
	}

	/** Reads Gemini's findings from the reviewer's last reply into the draft. */
	async readReview(): Promise<void> {
		const controller = this.saved.agentId ? this.deps.agents.controllerOf(this.saved.agentId) : undefined;
		const reply = controller ? replyTo(controller) ?? '' : '';
		const findings = parseReviewFindings(reply);
		const head = this.head;
		const anchorFiles = [...new Set((findings ?? []).flatMap(f => f.file ? [f.file] : []))];
		const lines = new Map(await Promise.all(anchorFiles.map(async file => [file, await this.deps.diffs.lines(this.saved.repository, head, file)] as const)));
		const rev = this.saved.rev + 1;
		// Findings are checked against the file as git has it: the code each one quotes must be there, and puts the finding on its line.
		// A merge request's file that reads as empty is one whose commit the clone does not have: it checks nothing.
		const fileLines = (file: string) => {
			const have = lines.get(file);
			return this.local || have?.some(line => line) ? have : undefined;
		};
		const left = this.local ? notReviewed(reply) : [];
		this.change(draft => findings ? mergeFindings(draft, findings, `f${rev}`, (file, line) => lines.get(file)?.[line - 1], fileLines) : draft, {
			rev, state: findings ? 'ready' : 'unparsed', summary: reviewSummary(reply), notReviewed: left,
		});
	}

	// --- The diff (ReviewDiffHost)

	private get head(): string {
		return this.saved.refs?.headSha ?? '';
	}

	private fileOf(uri: vscode.Uri): GitLabDiffFile | undefined {
		const at = this.deps.diffs.parse(uri);
		return at && at.repository === this.saved.repository && at.sha === this.head ? this.files.find(f => f.newPath === at.file && !f.deletedFile) : undefined;
	}

	commentable(uri: vscode.Uri): readonly { readonly start: number; readonly end: number }[] | undefined {
		const file = this.fileOf(uri);
		return file ? commentableRanges(this.hunks.get(file.newPath) ?? []) : undefined;
	}

	async add(uri: vscode.Uri, line: number, endLine: number, text: string, suggest: boolean): Promise<string | undefined> {
		const file = this.fileOf(uri);
		if (!file) {
			return undefined;
		}
		const lines = await this.deps.diffs.lines(this.saved.repository, this.head, file.newPath);
		const typed = splitSuggestion(text);
		const suggestion = typed.suggestion ?? (suggest ? lines.slice(line - 1, endLine).join('\n') : undefined);
		if (!typed.comment && suggestion === undefined) {
			return undefined;
		}
		const id = `y${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
		this.change(draft => ({
			...draft,
			comments: [...draft.comments, {
				id, by: 'you', file: file.newPath, line, comment: typed.comment, checked: true, anchor: lines[line - 1] ?? '',
				...endLine > line ? { endLine } : {},
				...suggestion !== undefined ? { suggestion: { text: suggestion, by: 'you', include: true } } : {},
			}],
		}));
		return id;
	}

	reply(discussion: string, text: string, resolve: boolean): void {
		this.change(draft => {
			const existing = draft.replies.find(r => r.discussion === discussion);
			if (existing) {
				return { ...draft, replies: draft.replies.map(r => r === existing ? { ...r, text: text.trim() ? text : r.text, resolve: resolve || r.resolve, checked: true, ...r.by === 'gemini' ? { edited: true } : {} } : r) };
			}
			const id = `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
			return { ...draft, replies: [...draft.replies, { id, discussion, by: 'you', text, resolve, checked: true }] };
		});
	}

	edit(id: string, text: string): void {
		this.change(draft => ({
			comments: draft.comments.map(c => {
				if (c.id !== id) {
					return c;
				}
				const typed = splitSuggestion(text);
				const suggestion = typed.suggestion === undefined ? undefined : { text: typed.suggestion, by: typed.suggestion === c.suggestion?.text ? c.suggestion.by : 'you' as const, include: c.suggestion?.include ?? true };
				const { suggestion: _old, ...rest } = c;
				return { ...rest, comment: typed.comment, ...suggestion ? { suggestion } : {}, ...c.by === 'gemini' ? { edited: true } : {} };
			}),
			replies: draft.replies.map(r => r.id === id ? { ...r, text, ...r.by === 'gemini' ? { edited: true } : {} } : r),
		}));
	}

	remove(id: string): void {
		this.change(draft => ({ comments: draft.comments.filter(c => c.id !== id), replies: draft.replies.filter(r => r.id !== id) }));
	}

	async askSuggestion(id: string): Promise<void> {
		const comment = this.draft.comments.find(c => c.id === id);
		const agentId = this.saved.agentId;
		if (!comment?.file || !comment.line || !agentId) {
			return;
		}
		if (!this.deps.agents.agentPlace(agentId)) {
			void vscode.window.showWarningMessage(vscode.l10n.t("The reviewer agent was removed. Press Ask Gemini Again on the Review page first."));
			return;
		}
		// After a restart the reviewer runs again once its tab opens.
		if (!this.deps.agents.controllerOf(agentId)) {
			await this.deps.agents.open(agentId);
		}
		const controller = this.deps.agents.controllerOf(agentId);
		if (!controller) {
			return;
		}
		const { file, line } = comment;
		const endLine = comment.endLine ?? line;
		this.suggesting.add(id);
		this.suggestNotes.delete(id);
		this.render();
		void this.run(async () => {
			const prompt = suggestPrompt(file, line, endLine, comment.comment);
			try {
				await whenIdle(controller);
				await controller.send(prompt);
				const answer = parseSuggestion(replyTo(controller, prompt) ?? '');
				this.suggesting.delete(id);
				if (typeof answer === 'string') {
					this.change(draft => ({ ...draft, comments: draft.comments.map(c => c.id === id ? { ...c, suggestion: { text: answer, by: 'gemini', include: true } } : c) }));
					return;
				}
				this.suggestNotes.set(id, vscode.l10n.t("Gemini didn't suggest a change for these lines. The comment is unchanged."));
			} catch (err) {
				this.suggesting.delete(id);
				this.suggestNotes.set(id, errorMessage(err));
			}
			this.render();
		});
	}

	openPage(): void {
		void this.show();
	}

	// --- The page

	private openPanel(): void {
		const { iid } = this.saved;
		// A tab in the active group (Home's), not a split beside Home; it moves beside its reviewer once that runs.
		const flow = new (this.deps.pages().TeamFlowPanel<ReviewView>)(this.deps.extensionUri, this.local ? this.title() : this.author ? vscode.l10n.t("Comments on !{0}", iid) : vscode.l10n.t("Review !{0}", iid), 'gitlab', this.local ? vscode.l10n.t("Reading the changes...") : vscode.l10n.t("Reading !{0}...", iid), (action, value) => this.act(action, value), vscode.ViewColumn.Active);
		this.flow = flow;
		this.viewRev++;
		flow.onDidSetField(name => {
			if (draftFieldPattern.test(name)) {
				this.typed();
			}
		});
		flow.onDidDispose(() => {
			clearTimeout(this.typingTimer);
			// What was typed last stays in the draft.
			this.saved = { ...this.saved, draft: foldFields(this.saved.draft, name => flow.fields.get(name)) };
			this.persist();
			if (this.flow === flow) {
				this.flow = undefined;
			}
			// An author's page with nothing drafted and no fix under way leaves nothing to come back to.
			if (this.author && !this.posted && !this.fixing.size && !this.saved.draft.comments.length && !this.saved.draft.replies.length) {
				this.posted = true;
				void this.persisting.then(() => this.deps.tools.reviews.remove(this.saved.project, this.saved.iid)).then(() => this.deps.changed(), () => undefined);
			}
			if (this.posted) {
				this.deps.ended(this);
			}
		});
	}

	/** Moves the page into the reviewer's side group, when its agent runs. */
	private async place(): Promise<void> {
		const agentId = this.saved.agentId;
		const flow = this.flow;
		if (!flow || !agentId || !this.deps.agents.agentPlace(agentId)) {
			return;
		}
		const column = await agentColumn(agentId, undefined);
		if (flow.panel.viewColumn === column) {
			return;
		}
		// A page moved to another group opens there as a preview, which the next diff would replace: keep it.
		flow.panel.reveal(column, false);
		await vscode.commands.executeCommand('workbench.action.keepEditor');
	}

	/** The user typed or ticked on the page: the draft is saved and the diff's threads follow, a moment later. */
	private typed(): void {
		clearTimeout(this.typingTimer);
		this.typingTimer = setTimeout(() => {
			this.saved = { ...this.saved, draft: this.draft };
			this.persist();
			this.showThreads();
		}, typingDelayMs);
	}

	/** Changes the draft (with what was typed taken in) and anything else saved, then saves and redraws. */
	private change(update: (draft: ReviewDraft) => ReviewDraft, extra: Partial<SavedReview> = {}): void {
		const draft = update(this.draft);
		for (const name of [...this.flow?.fields.keys() ?? []].filter(n => draftFieldPattern.test(n))) {
			this.flow!.fields.delete(name);
		}
		this.saved = { ...this.saved, ...extra, draft };
		this.viewRev++;
		this.persist();
		this.render();
	}

	private persist(): void {
		if (this.posted || this.disposed) {
			return;
		}
		const review = this.saved;
		this.persisting = this.persisting.then(() => this.deps.tools.reviews.save(review)).then(saved => {
			this.saved = { ...this.saved, createdAt: saved.createdAt, updatedAt: saved.updatedAt };
		}, () => undefined);
		this.deps.changed();
	}

	/** Runs the reviewer's requests one after another. */
	private run(work: () => Promise<void>): Promise<void> {
		const next = this.queue.then(work, work);
		this.queue = next.catch(() => undefined);
		return next;
	}

	/** Redraws the page and the diff's threads. */
	render(): void {
		this.showThreads();
		const flow = this.flow;
		if (!flow || flow.isDisposed) {
			return;
		}
		void this.view().then(view => {
			if (flow.isDisposed) {
				return;
			}
			if (flow.view) {
				// The view is built whole: merging it into the old one kept a banner or a notice that no longer applied.
				flow.show(view);
			} else {
				flow.setView(view);
			}
		}, err => flow.fail(err));
	}

	private async view(): Promise<ReviewView> {
		const s = this.saved;
		const mr = this.mr;
		const draft = this.draft;
		const labels = fileLabels(this.files.map(f => f.newPath));
		const comments: ReviewCommentView[] = await Promise.all(draft.comments.map(async c => {
			const hunks = c.file ? this.hunks.get(c.file) : undefined;
			const end = c.endLine ?? c.line ?? 0;
			const onLine = !!(c.line && hunks && lineInDiff(hunks, c.line));
			const canSuggest = !this.local && !!(c.line && hunks && inOneHunk(hunks, c.line, end) && onLine);
			const old = c.suggestion && c.file && c.line ? (await this.deps.diffs.lines(s.repository, this.head, c.file)).slice(c.line - 1, end).join('\n') : '';
			const lineText = c.line ? `:${c.line}${c.endLine ? `\u2013${c.endLine}` : ''}` : '';
			return {
				id: c.id, by: c.by, comment: c.comment, checked: c.checked, onLine, canSuggest,
				...c.kind ? { kind: c.kind } : {},
				...c.title ? { title: c.title } : {},
				...c.file ? { where: `${shortPath(c.file)}${lineText}`, path: `${c.file}${lineText}` } : {},
				...c.lineChanged ? { lineChanged: true } : {},
				...c.suggestion ? { suggestion: { ...c.suggestion, old } } : {},
				...this.suggesting.has(c.id) ? { suggesting: true } : {},
				...c.trigger ? { trigger: c.trigger } : {},
				...c.evidence ? { evidence: c.evidence } : {},
				...c.unchecked ? { unchecked: true } : {},
			};
		}));
		const replies = new Map(draft.replies.map(r => [r.discussion, r]));
		const threads: ReviewThreadView[] = this.discussions.filter(d => !d.resolved || replies.has(d.id)).map(d => {
			const place = threadPlace(d.notes[0], this.head);
			const reply = replies.get(d.id);
			return {
				id: d.id,
				onLine: !!(place.line && !place.outdated && this.files.some(f => f.newPath === place.file)),
				resolvable: !!d.resolvable,
				notes: d.notes.map(n => ({ author: n.author, body: n.body, when: n.createdAt ? new Date(n.createdAt).toLocaleDateString(vscode.env.language, { month: 'short', day: 'numeric' }) : '' })),
				url: `${mr?.url ?? s.url}#note_${d.notes[0].id}`,
				...place.file ? { where: `${shortPath(place.file)}${place.line ? `:${place.line}` : ''}`, path: `${place.file}${place.line ? `:${place.line}` : ''}` } : {},
				...place.outdated ? { outdated: true } : {},
				...place.removedLine ? { removedLine: true } : {},
				...reply ? { reply: { id: reply.id, by: reply.by, text: reply.text, resolve: reply.resolve, checked: reply.checked } } : {},
				...this.fixing.has(d.id) ? { fixing: true, ...this.fixingIn ? { fixingIn: tildify(this.fixingIn) } : {} } : {},
				...this.fixNotes.has(d.id) ? { fixNote: this.fixNotes.get(d.id) } : {},
			};
		});
		const fixAgent = s.fixAgentId && this.deps.agents.agentPlace(s.fixAgentId) ? s.fixAgentId : undefined;
		const agentGone = !!s.agentId && !this.deps.agents.agentPlace(s.agentId);
		const total = Number.parseInt(mr?.changes ?? '', 10);
		return {
			kind: 'review', project: s.project, ...this.author ? { author: true } : {},
			...this.local ? { local: { title: this.title(), ...this.sendTarget() ? { sendTo: this.sendTarget()!.title } : {} } } : {},
			...s.notReviewed?.length ? { notReviewed: s.notReviewed } : {},
			mr: { iid: s.iid, title: mr?.title ?? s.title, url: mr?.url ?? s.url, author: mr?.author ?? s.author, source: mr?.sourceBranch ?? s.source, target: mr?.targetBranch ?? s.target, files: this.files.length, ...this.head ? { head: this.head.slice(0, 7) } : {} },
			state: !mr ? 'preparing' : s.state,
			summary: s.summary,
			comments: comments.map(c => this.suggestNotes.has(c.id) ? { ...c, suggestNote: this.suggestNotes.get(c.id) } : c),
			threads,
			resolvedThreads: this.discussions.filter(d => d.resolved && d.resolvable && !replies.has(d.id)).length,
			...this.threadsError && !this.local ? { threadsError: vscode.l10n.t("Couldn't read this merge request's threads: {0}", this.threadsError) } : {},
			rev: this.viewRev,
			side: this.side,
			files: this.files.map(f => {
				const label = labels.get(f.newPath)!;
				let added = 0;
				let removed = 0;
				for (const hunk of this.hunks.get(f.newPath) ?? []) {
					added += hunk.lines.filter(l => l.type === 'added').length;
					removed += hunk.lines.filter(l => l.type === 'removed').length;
				}
				return { path: f.newPath, dir: label.dir, name: label.name, added, removed, comments: draft.comments.filter(c => c.file === f.newPath).length };
			}),
			...total > this.files.length ? { moreFiles: total - this.files.length } : {},
			...s.agentId && !agentGone ? { agentId: s.agentId } : fixAgent ? { agentId: fixAgent } : {},
			...agentGone ? { agentGone } : {},
			...this.moved ? { moved: this.moved.text } : {},
			approvedByMe: this.approvedByMe,
			...this.done ? { done: this.done } : {},
			...this.done && this.offerRemove ? leftoverOf(this.saved.agentId && this.deps.agents.agentPlace(this.saved.agentId)) : {},
			...this.done && this.cleaned ? { cleaned: vscode.l10n.t("The reviewer agent and its checkout were removed. Ask Gemini Again starts a new one if you review this merge request once more.") } : {},
		};
	}

	/** The draft's comments and the merge request's threads in the diffs. */
	private showThreads(): void {
		if (this.disposed) {
			return;
		}
		if (!this.head || this.posted) {
			this.deps.comments.hide(this.key);
			return;
		}
		const { repository } = this.saved;
		const draft = this.draft;
		const agentAlive = !!this.saved.agentId && !!this.deps.agents.agentPlace(this.saved.agentId);
		const kindNames: Record<string, string> = { bug: vscode.l10n.t("Bug"), shouldFix: vscode.l10n.t("Should fix"), nit: vscode.l10n.t("Nit"), question: vscode.l10n.t("Question") };
		const threads: DiffThread[] = [];
		for (const c of draft.comments) {
			const file = c.file && c.line ? this.files.find(f => f.newPath === c.file && !f.deletedFile) : undefined;
			if (!file || !c.line) {
				continue;
			}
			const hunks = this.hunks.get(file.newPath) ?? [];
			const preview = c.suggestion?.include ? `\n\n${vscode.l10n.t("Suggested change:")}\n\n\`\`\`\`\n${c.suggestion.text}\n\`\`\`\`` : '';
			threads.push({
				id: `c:${c.id}`, uri: this.deps.diffs.uri(repository, this.head, file.newPath), line: c.line, ...c.endLine ? { endLine: c.endLine } : {}, kind: 'draft',
				label: c.checked ? vscode.l10n.t("In your review") : vscode.l10n.t("In your review, not ticked"),
				comments: [{
					id: c.id,
					author: c.by === 'gemini' ? 'Gemini' : vscode.l10n.t("You"),
					...c.kind ? { label: kindNames[c.kind] } : {},
					body: `${c.title && c.by === 'gemini' ? `**${c.title}**\n\n` : ''}${c.comment}${preview}`,
					editText: editableText(c),
					askable: agentAlive && inOneHunk(hunks, c.line, c.endLine ?? c.line),
				}],
			});
		}
		const replies = new Map(draft.replies.map(r => [r.discussion, r]));
		for (const d of this.discussions) {
			const place = threadPlace(d.notes[0], this.head);
			const file = place.file && place.line && !place.outdated ? this.files.find(f => f.newPath === place.file && !f.deletedFile) : undefined;
			if (!file || !place.line) {
				continue;
			}
			const reply = replies.get(d.id);
			threads.push({
				id: `g:${d.id}`, uri: this.deps.diffs.uri(repository, this.head, file.newPath), line: place.line, kind: 'gitlab', resolved: d.resolved,
				...d.resolved && d.resolvedBy ? { label: vscode.l10n.t("Resolved by {0}", d.resolvedBy) } : {},
				comments: [
					...d.notes.map(n => ({ id: String(n.id), author: n.author, body: n.body, ...n.createdAt ? { timestamp: new Date(n.createdAt) } : {} })),
					...reply ? [{
						id: reply.id, author: reply.by === 'gemini' ? 'Gemini' : vscode.l10n.t("You"),
						label: reply.resolve ? (reply.text.trim() ? vscode.l10n.t("Draft reply, resolves the thread") : vscode.l10n.t("Draft: resolve the thread")) : vscode.l10n.t("Draft reply"),
						body: reply.text || vscode.l10n.t("Resolve the thread."), editText: reply.text,
					}] : [],
				],
			});
		}
		this.deps.comments.show(this.key, this, threads);
	}

	// --- What the page asks

	private async act(action: string, value: unknown): Promise<void> {
		const id = typeof value === 'string' ? value : '';
		switch (action) {
			case 'openAgent': {
				const agent = this.saved.agentId ?? this.saved.fixAgentId;
				return agent ? this.deps.agents.open(agent) : undefined;
			}
			case 'fix':
				return this.fix([id]);
			case 'fixAll':
				// Every open thread the user has not answered yet, in one turn: comments on linked code get one fix.
				return this.fix(threadsToFix(this.discussions, this.draft, this.fixing));
			case 'openGitLab':
				return this.local ? undefined : void openTeamLink(this.mr?.url ?? this.saved.url);
			case 'readAgain':
				// After a restart the reviewer runs again once its tab opens.
				if (this.saved.agentId && !this.deps.agents.controllerOf(this.saved.agentId)) {
					await this.deps.agents.open(this.saved.agentId);
				}
				return this.readReview();
			case 'askAgain':
				return this.flow?.busy(vscode.l10n.t("Starting the reviewer..."), () => this.startReviewer());
			case 'openDiff': {
				const c = this.draft.comments.find(c => c.id === id);
				return c?.file ? this.openDiff(c.file, c.line) : undefined;
			}
			case 'openFile':
				return this.openDiff(id);
			case 'openThread': {
				const d = this.discussions.find(d => d.id === id);
				const place = d && threadPlace(d.notes[0], this.head);
				if (place?.file && place.line && !place.outdated) {
					return this.openDiff(place.file, place.line);
				}
				return void openTeamLink(`${this.mr?.url ?? this.saved.url}#note_${d?.notes[0].id ?? ''}`);
			}
			case 'addComment':
				return this.change(draft => ({ ...draft, comments: [...draft.comments, { id: `y${Date.now().toString(36)}`, by: 'you', comment: '', checked: true }] }));
			case 'deleteComment':
			case 'deleteReply':
				return this.remove(id);
			case 'reply':
				return this.reply(id, '', false);
			case 'resolve':
				return this.reply(id, '', true);
			case 'addSuggestion': {
				const c = this.draft.comments.find(c => c.id === id);
				if (!c?.file || !c.line) {
					return;
				}
				const lines = await this.deps.diffs.lines(this.saved.repository, this.head, c.file);
				const text = lines.slice(c.line - 1, c.endLine ?? c.line).join('\n');
				return this.change(draft => ({ ...draft, comments: draft.comments.map(x => x.id === id ? { ...x, suggestion: { text, by: 'you', include: true } } : x) }));
			}
			case 'removeSuggestion':
				return this.change(draft => ({
					...draft, comments: draft.comments.map(c => {
						if (c.id !== id) {
							return c;
						}
						const { suggestion: _removed, ...rest } = c;
						return rest;
					}),
				}));
			case 'askSuggestion':
				return this.askSuggestion(id);
			case 'refresh':
				return this.flow?.busy(this.local ? vscode.l10n.t("Reading the files as they are now...") : vscode.l10n.t("Reading the new commits..."), () => this.local ? this.refreshLocal() : this.refresh());
			case 'post':
				return this.local ? undefined : this.flow?.busy(vscode.l10n.t("Posting to GitLab..."), () => this.post(id));
			case 'send':
				return this.local ? this.flow?.busy(vscode.l10n.t("Sending the findings..."), () => this.send()) : undefined;
			case 'dismiss':
				return this.local ? this.dismiss() : undefined;
			case 'retryThreads':
				return this.local ? undefined : this.flow?.busy(vscode.l10n.t("Reading the threads again..."), async () => {
					await this.readThreads();
					this.render();
				});
			case 'retrySide':
				return this.local ? undefined : this.flow?.busy(vscode.l10n.t("Reading GitLab again..."), () => this.readSide());
			case 'removeReviewer':
				return this.flow?.busy(vscode.l10n.t("Removing the reviewer..."), () => this.deps.removeReviewer(this));
			case 'keepReviewer':
				this.offerRemove = false;
				return this.render();
		}
	}

	private async openDiff(file: string, line?: number): Promise<void> {
		const diff = this.files.find(f => f.newPath === file);
		const refs = this.saved.refs;
		if (!diff || !refs) {
			return;
		}
		const agentId = this.saved.agentId;
		// Into the reviewer's side group, with the reviewer in front; else beside the page.
		const viewColumn = agentId && this.deps.agents.agentPlace(agentId) ? await agentColumn(agentId, undefined, true) : vscode.ViewColumn.Active;
		await this.deps.diffs.open({
			repository: this.saved.repository, base: refs.baseSha, head: refs.headSha, oldPath: diff.oldPath, newPath: diff.newPath,
			newFile: diff.newFile, deletedFile: diff.deletedFile, ...line ? { line } : {},
			title: this.local ? vscode.l10n.t("{0} ({1})", diff.newPath.split('/').pop()!, this.title()) : reviewDiffTitle(diff.newPath, this.saved.iid, this.mr?.targetBranch ?? this.saved.target, this.mr?.sourceBranch ?? this.saved.source),
			viewColumn,
		});
	}

	/** Reads the merge request and the rows beside the review again, after one couldn't be read. */
	private async readSide(): Promise<void> {
		const mr = await this.deps.gitlab().mr(this.saved.project, this.saved.iid);
		this.mr = mr;
		this.approvedByMe = !!mr.approvals?.approvedByMe;
		this.side = await this.deps.side(mr, this.ticketKey, this.saved.repository);
		this.render();
	}

	/** Moves the review to the merge request's newest version: comments follow their lines, those whose line changed are flagged. */
	private async refresh(): Promise<void> {
		const gitlab = this.deps.gitlab();
		const { project, iid, repository } = this.saved;
		const from = this.head;
		const [mr, files] = await Promise.all([gitlab.mr(project, iid), gitlab.diffs(project, iid), this.readThreads()]);
		this.mr = mr;
		this.approvedByMe = !!mr.approvals?.approvedByMe;
		if (!mr.diffRefs) {
			this.moved = undefined;
			return this.render();
		}
		this.saved = { ...this.saved, refs: mr.diffRefs };
		this.setFiles(files);
		await this.ensureCommits();
		await this.fillLargeDiffs();
		const head = mr.diffRefs.headSha;
		const commented = [...new Set(this.draft.comments.flatMap(c => c.file ? [c.file] : []))];
		const lines = new Map(await Promise.all(commented.map(async file => [file, await this.deps.diffs.lines(repository, head, file)] as const)));
		// Git's own diff between the two heads says where each commented line went; without it (the old head is gone after a force push) only a line that can't be mistaken moves.
		const changes = new Map(await Promise.all(commented.map(async file => [file, await this.deps.diffs.changes(repository, from, head, file)] as const)));
		this.moved = undefined;
		this.change(draft => moveDraft(draft, file => lines.get(file), file => changes.get(file)));
	}

	/**
	 * Reads the merge request's threads. A read that fails keeps the threads read before and
	 * records why, so the page shows the failure with Retry in place of "no threads".
	 */
	private async readThreads(): Promise<void> {
		const { project, iid } = this.saved;
		try {
			this.discussions = await this.deps.gitlab().discussions(project, iid);
			this.threadsError = undefined;
		} catch (err) {
			this.threadsError = errorMessage(err);
		}
	}

	/** The agent whose changes a second reader reviewed, while it is still there: the findings go to it. */
	private sendTarget(): { readonly id: string; readonly title: string } | undefined {
		const id = this.local?.agent;
		const place = id ? this.deps.agents.agentPlace(id) : undefined;
		return id && place ? { id, title: place.title } : undefined;
	}

	/** Moves a second reader's review to the folder as it is now: findings follow their lines, those whose line changed are flagged. */
	private async refreshLocal(): Promise<void> {
		const refs = this.saved.refs;
		const local = this.local;
		if (!refs || !local) {
			return;
		}
		const head = await snapshotTree(local.folder);
		this.saved = { ...this.saved, refs: { ...refs, headSha: head } };
		this.setFiles(await diffFiles(this.saved.repository, refs.baseSha, head));
		this.mr = this.mr && { ...this.mr, diffRefs: this.saved.refs };
		const commented = [...new Set(this.draft.comments.flatMap(c => c.file ? [c.file] : []))];
		const lines = new Map(await Promise.all(commented.map(async file => [file, await this.deps.diffs.lines(this.saved.repository, head, file)] as const)));
		const changes = new Map(await Promise.all(commented.map(async file => [file, await this.deps.diffs.changes(this.saved.repository, refs.headSha, head, file)] as const)));
		this.moved = undefined;
		this.side = this.localSide();
		this.change(draft => moveDraft(draft, file => lines.get(file), file => changes.get(file)));
	}

	/**
	 * Send to Agent: the ticked findings go to the agent that wrote the
	 * changes, or to a new agent in the folder for the user's own. The review
	 * is over then: its draft, its page and its reader go, so none piles up.
	 */
	private async send(): Promise<void> {
		this.change(draft => draft);
		const local = this.local!;
		const findings = findingsToSend(this.saved.draft);
		if (!findings.length) {
			return;
		}
		const text = findingsForAgent(findings);
		const target = this.sendTarget();
		let name: string;
		if (target) {
			if (!this.deps.agents.controllerOf(target.id)) {
				await this.deps.agents.open(target.id);
			}
			const controller = this.deps.agents.controllerOf(target.id);
			if (!controller) {
				throw new Error(vscode.l10n.t("{0} couldn't be opened, so nothing was sent.", target.title));
			}
			void controller.send(text);
			name = target.title;
		} else {
			name = vscode.l10n.t("Fix review findings");
			if (!await this.deps.agents.startTeamAgent({ folder: local.folder, title: name, text })) {
				throw new Error(vscode.l10n.t("The agent couldn't start, so nothing was sent."));
			}
		}
		this.posted = true;
		await this.persisting;
		this.noteRejected('sent');
		await this.deps.tools.reviews.remove(this.saved.project, this.saved.iid);
		const removed = await this.deps.removeReviewerNow(this).catch(() => false);
		// The work goes on in that agent's chat: the page closes, and a notice says what was sent.
		const sent = findings.length === 1 ? vscode.l10n.t("Sent 1 finding to {0}.", name) : vscode.l10n.t("Sent {0} findings to {1}.", findings.length, name);
		void vscode.window.showInformationMessage(removed ? vscode.l10n.t("{0} The reader agent was removed.", sent) : sent);
		this.deps.ended(this);
	}

	/** Lessons: the second reader's findings the user turned down, as the review ends. Only a reading of local changes: a merge request's comments are another person's work. */
	private noteRejected(how: 'sent' | 'dismissed'): void {
		if (this.local) {
			this.deps.agents.noteRejected(this.local.agent, this.saved.repository, this.saved.draft, how, this.saved.project);
		}
	}

	/** Dismiss: the review, its draft and its reader go; nothing is sent to anyone. */
	private async dismiss(): Promise<void> {
		this.posted = true;
		await this.persisting;
		this.noteRejected('dismissed');
		await this.deps.tools.reviews.remove(this.saved.project, this.saved.iid);
		await this.deps.removeReviewerNow(this).catch(() => false);
		this.deps.ended(this);
	}

	private async post(mode: string): Promise<void> {
		// An author posts comments and replies: nobody approves, or requests changes on, their own merge request.
		mode = this.author ? 'comments' : mode;
		const gitlab = this.deps.gitlab();
		const { project, iid, repository } = this.saved;
		this.change(draft => draft);
		const items = postItems(this.saved.draft, file => this.hunks.get(file));
		// Comments go on the lines of the version shown: a push since then is looked at first. An author's replies are on no line,
		// and follow a push of their own fix.
		const latest = this.author && !items.some(item => item.kind === 'comment') ? undefined : await gitlab.mr(project, iid, false);
		if (latest?.diffRefs && this.saved.refs && latest.diffRefs.headSha !== this.saved.refs.headSha) {
			this.moved = { head: latest.diffRefs.headSha, text: await this.movedText(latest.diffRefs.headSha) };
			this.render();
			throw new Error(vscode.l10n.t("The source branch has new commits. Press Refresh, check your comments, then post."));
		}
		const mr = { project, mr: String(iid) };
		const refs = this.saved.refs;
		const posted = new Set<string>();
		// A reply that posted while its thread could not be resolved is posted: what failed is said with the result, each reason once.
		const warnings = new Set<string>();
		let comments = 0;
		let replies = 0;
		try {
			for (const item of items) {
				if (item.kind === 'comment') {
					const diff = item.file ? this.files.find(f => f.newPath === item.file) : undefined;
					await this.deps.tools.write('gitlab_reply', {
						...mr, text: item.text,
						...item.file && item.line ? { path: item.file, line: item.line } : {},
						...item.oldLine ? { oldLine: item.oldLine } : {},
						...diff && diff.oldPath !== diff.newPath ? { oldPath: diff.oldPath } : {},
						...refs && item.line ? { baseSha: refs.baseSha, startSha: refs.startSha, headSha: refs.headSha } : {},
					}, repository);
					comments++;
				} else if (item.kind === 'reply') {
					const made = await this.deps.tools.write('gitlab_reply', { ...mr, discussion: item.discussion, text: item.text, resolve: item.resolve }, repository);
					if (made.warning) {
						warnings.add(made.warning);
					}
					replies++;
				} else {
					await this.deps.tools.write('gitlab_resolve', { ...mr, discussion: item.discussion }, repository);
					replies++;
				}
				posted.add(item.id);
			}
		} finally {
			if (posted.size) {
				this.change(draft => withoutPosted(draft, posted));
			}
		}
		if (mode === 'request') {
			await this.deps.tools.write('gitlab_request_changes', { ...mr, text: comments === 1 ? vscode.l10n.t("Requesting changes: see the comment above.") : comments ? vscode.l10n.t("Requesting changes: see the {0} comments above.", comments) : vscode.l10n.t("Requesting changes: see my comments on this merge request.") }, repository);
		} else if (mode === 'approve') {
			await this.deps.tools.write('gitlab_approve', { ...mr, ...this.head ? { sha: this.head } : {} }, repository);
			this.approvedByMe = true;
		}
		const total = comments + replies;
		const one = total === 1;
		const withWarnings = (done: string) => warnings.size ? vscode.l10n.t("{0} {1}", done, [...warnings].join(' ')) : done;
		if (this.author) {
			// The author goes on with the threads that are left: the page and what is still drafted stay.
			this.done = withWarnings(one ? vscode.l10n.t("Posted 1 reply to !{0}.", iid) : vscode.l10n.t("Posted {0} replies to !{1}.", total, iid));
			await this.readThreads();
			this.deps.changed();
			this.deps.posted();
			return this.render();
		}
		this.done = withWarnings(mode === 'approve' ? (total ? (one ? vscode.l10n.t("Approved !{0} and posted 1 comment.", iid) : vscode.l10n.t("Approved !{0} and posted {1} comments.", iid, total)) : vscode.l10n.t("Approved !{0}.", iid))
			: mode === 'request' ? (one ? vscode.l10n.t("Posted 1 comment and requested changes on !{0}.", iid) : vscode.l10n.t("Posted {0} comments and requested changes on !{1}.", total, iid))
				: one ? vscode.l10n.t("Posted 1 comment to !{0}.", iid) : vscode.l10n.t("Posted {0} comments to !{1}.", total, iid));
		// An approval is the review's last word, so its reviewer and checkout go with it; after comments alone, or a request for changes, a second round is likely and they are offered instead.
		this.cleaned = mode === 'approve' && await this.deps.removeReviewerNow(this).catch(() => false);
		this.offerRemove = !this.cleaned;
		// The review is done: its saved draft goes, and the diffs show the merge request's threads as GitLab has them now.
		this.posted = true;
		await this.persisting;
		await this.deps.tools.reviews.remove(project, iid);
		await this.readThreads();
		this.deps.changed();
		this.deps.posted();
		this.render();
	}

	/**
	 * Fix with Gemini on threads of the user's own merge request: one, or
	 * all the open ones together in one turn (Fix All). Threads
	 * pressed while an agent is fixing wait, and go to it together in its
	 * next turn. Its commits are pushed first; its replies then land in the
	 * draft, for the user to read and post.
	 */
	private fix(asked: readonly string[]): void {
		const added = this.author ? asked.filter(id => !this.fixing.has(id) && this.discussions.some(d => d.id === id && !d.resolved)) : [];
		if (!added.length) {
			return;
		}
		for (const id of added) {
			this.fixing.add(id);
			this.fixNotes.delete(id);
		}
		this.render();
		void this.run(async () => {
			const threads: MrThreadForFix[] = this.discussions.filter(d => this.fixing.has(d.id) && !this.fixSent.has(d.id))
				.map(d => ({ id: d.id, author: d.notes[0].author, body: d.notes.length === 1 ? d.notes[0].body : d.notes.map(n => `${n.author}: ${n.body}`).join('\n'), path: d.notes[0].path, line: d.notes[0].line }));
			if (!threads.length) {
				return;
			}
			const ids = new Set(threads.map(t => t.id));
			ids.forEach(sent => this.fixSent.add(sent));
			const note = (text: string, only: (thread: string) => boolean = () => true) => [...ids].filter(only).forEach(thread => this.fixNotes.set(thread, text));
			try {
				const fixed = await this.deps.fixThreads(this.saved.project, this.saved.iid, threads, (agentId, yours) => {
					this.fixingIn = yours;
					this.saved = { ...this.saved, fixAgentId: agentId };
					this.persist();
					this.render();
				});
				if (fixed && !fixed.prompt) {
					note(vscode.l10n.t("Gemini pushed nothing for this thread: it made no commit. Its chat says why."));
				} else if (fixed) {
					const controller = this.deps.agents.controllerOf(fixed.agentId);
					const replies = (parseReviewFindings(controller ? replyTo(controller, fixed.prompt) ?? '' : '') ?? []).flatMap(f => f.discussion ? [{ discussion: f.discussion, text: f.comment }] : []);
					// The diffs and the threads follow the push; a merge request GitLab has not moved yet says so when the page is refreshed.
					await this.refresh().catch(() => undefined);
					const rev = this.saved.rev + 1;
					this.change(draft => addFixReplies(draft, replies, ids, `f${rev}`), { rev });
					note(vscode.l10n.t("Gemini pushed its commits and drafted no reply for this thread. Its chat says what it did."), thread => !this.draft.replies.some(r => r.discussion === thread));
				}
			} catch (err) {
				note(errorMessage(err));
			} finally {
				for (const thread of ids) {
					this.fixing.delete(thread);
					this.fixSent.delete(thread);
				}
				this.render();
			}
		});
	}

	// --- Helpers

	private setFiles(files: readonly GitLabDiffFile[]): void {
		this.files = files;
		this.hunks.clear();
		for (const f of files) {
			this.hunks.set(f.newPath, parseHunks(f.diff));
		}
	}

	/**
	 * A file whose diff GitLab left out as too large gets it from the clone, once the commits are
	 * there: without its hunks no line of it could be commented on, in the editor or when posting.
	 */
	private async fillLargeDiffs(): Promise<void> {
		const refs = this.saved.refs;
		if (!refs || !this.files.some(f => f.tooLarge)) {
			return;
		}
		this.setFiles(await Promise.all(this.files.map(async f => {
			if (!f.tooLarge) {
				return f;
			}
			const text = await git(this.saved.repository, ['diff', '-M', '--unified=3', refs.baseSha, refs.headSha, '--', ...new Set([f.oldPath, f.newPath])]).catch(() => '');
			const at = text.indexOf('\n@@ ');
			return at < 0 ? f : { ...f, diff: text.slice(at + 1) };
		})));
	}

	/** The diff of the version the draft was written on, read from the clone in one git diff, when the merge request moved past it. */
	private async filesAt(head: string, latest: readonly GitLabDiffFile[]): Promise<GitLabDiffFile[]> {
		const refs = this.saved.refs!;
		await this.ensureCommits();
		try {
			return await diffFiles(this.saved.repository, refs.baseSha, head);
		} catch {
			return [...latest];
		}
	}

	/** Fetches the merge request's branches and the commits its diff names, so the diffs can be read from the clone. */
	private async ensureCommits(): Promise<void> {
		const refs = this.saved.refs;
		const { repository, remote } = this.saved;
		await Promise.all([this.fetchSource(), fetchBranches(repository, remote, [this.mr?.targetBranch ?? this.saved.target]).catch(() => undefined)]);
		if (refs) {
			await this.deps.diffs.ensure(repository, remote, [refs.baseSha, refs.headSha]);
		}
	}

	/** Fetches the merge request's source: its branch, or for one from a fork its own head, since the branch is in another project. */
	private async fetchSource(): Promise<void> {
		const { repository, remote, iid } = this.saved;
		await (this.mr?.fromFork ?? this.saved.fork
			? fetchMergeRequestHead(repository, remote, iid)
			: fetchBranches(repository, remote, [this.mr?.sourceBranch ?? this.saved.source])).catch(() => undefined);
	}

	private async movedText(head: string): Promise<string> {
		await this.fetchSource();
		const count = Number((await git(this.saved.repository, ['rev-list', '--count', `${this.head}..${head}`]).catch(() => '')).trim());
		return count > 0
			? vscode.l10n.t("The source branch has new commits since this review ({0}). Your draft stays; comments on lines that changed are labelled.", count)
			: vscode.l10n.t("The source branch changed since this review. Your draft stays; comments on lines that changed are labelled.");
	}

	/** Leaves the review: its page closes and its threads leave the diffs. The saved draft stays unless `discard`. */
	async end(discard: boolean): Promise<void> {
		if (discard) {
			this.posted = true;
			await this.persisting;
			await this.deps.tools.reviews.remove(this.saved.project, this.saved.iid);
		}
		this.dispose();
	}

	dispose(): void {
		if (this.disposed) {
			return;
		}
		clearTimeout(this.typingTimer);
		this.flow?.dispose();
		this.disposed = true;
		this.deps.comments.hide(this.key);
	}
}

/** What Post leaves on this Mac: the reviewer agent and its checkout, as the page says it; nothing once the agent is gone. */
function leftoverOf(place: { readonly branch?: string } | false | undefined | ''): { readonly leftover?: string } {
	if (!place) {
		return {};
	}
	return { leftover: place.branch ? vscode.l10n.t("The reviewer agent and its checkout ({0}) are still on this Mac.", place.branch) : vscode.l10n.t("The reviewer agent and its checkout are still on this Mac.") };
}

/** The Jira ticket the merge request names, among the team's Jira projects. */
function reviewTicket(mr: GitLabMr, projects?: readonly string[]): string | undefined {
	return jiraKeyIn(`${mr.sourceBranch} ${mr.title} ${mr.description}`, projects);
}
