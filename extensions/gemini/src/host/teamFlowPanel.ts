/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { errorMessage } from '../acp/errors';
import type { FlowRecordStore } from '../acp/flowRecords';
import { FromTeamFlow, TeamFlowState, TeamFlowStrings, TeamFlowView, ToTeamFlow } from './teamFlowProtocol';
import { PagePanel, PageShell } from './pagePanel';

const teamFlowViewType = 'gemini.teamFlow';

/** How to start the flow again after a quit: the store, the command that opens it and its arguments. */
export interface FlowRecording {
	readonly store: FlowRecordStore;
	readonly command: string;
	readonly args: readonly unknown[];
	readonly about?: string;
	/** What the user had typed and ticked when the flow was cut off, to put back (a reopened flow). */
	readonly restore?: Readonly<Record<string, string | number | boolean>>;
}

/** How long after the last keystroke the typed fields are saved to the flow's record. */
const saveFieldsMs = 600;

/**
 * One team flow (Open Merge Request, Move Ticket, Review, Checks) as an editor tab drawn by webview-src/teamFlow.ts. The
 * host holds the state: `update` re-renders the page, while what the user
 * types comes back with `set` and is kept in `fields` without a re-render.
 * An action runs one at a time, with `busy` shown, and its error on the page.
 * With `recording`, a record of the flow sits on disk until it finishes or
 * is closed, so a flow cut off by a quit shows on Home as unfinished.
 */
export class TeamFlowPanel<V extends TeamFlowView> implements vscode.Disposable {

	private readonly page: PagePanel<ToTeamFlow, FromTeamFlow>;
	private state: TeamFlowState;
	/** What the user typed or ticked, by field. */
	readonly fields = new Map<string, unknown>();
	private running = false;
	readonly onDidDispose: vscode.Event<void>;
	private readonly onDidSetFieldEmitter = new vscode.EventEmitter<string>();
	/** A field the user typed in or ticked, by name; the page isn't re-rendered. */
	readonly onDidSetField = this.onDidSetFieldEmitter.event;
	private disposed = false;
	private record: Promise<string> | undefined;
	/** Saves the typed fields to the record, a moment after the last change. */
	private saveFields: () => void = () => undefined;
	private saveTimer: ReturnType<typeof setTimeout> | undefined;
	/** A state change not yet sent to the page; changes made in one go go as one. */
	private postTimer: ReturnType<typeof setTimeout> | undefined;
	/** Fields to put back into the first view, for a reopened flow. */
	private restore: Readonly<Record<string, string | number | boolean>> | undefined;

	constructor(
		extensionUri: vscode.Uri,
		title: string,
		icon: 'jira' | 'gitlab' | 'sonar' | 'snyk' | 'figma',
		loading: string,
		private readonly onAction: (action: string, value: unknown) => Promise<void> | void,
		column: vscode.ViewColumn = vscode.ViewColumn.Active,
		recording?: FlowRecording,
	) {
		const media = vscode.Uri.joinPath(extensionUri, 'media');
		this.state = { loading };
		this.page = new PagePanel<ToTeamFlow, FromTeamFlow>(extensionUri, { viewType: teamFlowViewType, title, icon: vscode.Uri.joinPath(media, 'tools', `${icon}.svg`), column, retainContextWhenHidden: true }, shell(), message => this.onMessage(message));
		this.onDidDispose = this.page.onDidDispose;
		this.page.onDidDispose(() => {
			this.disposed = true;
			clearTimeout(this.saveTimer);
			clearTimeout(this.postTimer);
			void this.closeRecord();
			this.onDidSetFieldEmitter.dispose();
		});
		if (recording) {
			this.record = recording.store.open({ command: recording.command, args: recording.args, title, ...recording.about ? { about: recording.about } : {} }).then(id => {
				// Closed before the record was written: take it back.
				if (this.disposed) {
					void recording.store.close(id);
				}
				return id;
			}, () => '');
			this.closeRecord = async () => {
				const id = await this.record;
				if (id) {
					await recording.store.close(id);
				}
			};
			this.saveFields = () => {
				clearTimeout(this.saveTimer);
				this.saveTimer = setTimeout(async () => {
					const id = await this.record;
					if (id && !this.disposed) {
						await recording.store.saveFields(id, plainFields(this.fields)).catch(() => undefined);
					}
				}, saveFieldsMs);
			};
			if (recording.restore) {
				this.restore = recording.restore;
				for (const [name, value] of Object.entries(recording.restore)) {
					this.fields.set(name, value);
				}
				this.saveFields();
			}
		}
	}

	/** Removes the flow's record: it finished, or it was closed. */
	private closeRecord: () => Promise<void> = async () => undefined;

	get isDisposed(): boolean {
		return this.disposed;
	}

	get view(): V | undefined {
		return this.state.view as V | undefined;
	}

	/**
	 * Shows `view` in place of the one there, keeping what the page is busy
	 * with. For a view built whole each time: merged into the old one
	 * (`update`), a part that no longer applies, such as a banner, would stay.
	 */
	show(view: V): void {
		this.replace({ ...this.state, loading: undefined, view });
	}

	/** Changes the view and re-renders. */
	update(change: Partial<V>): void {
		const view: V = Object.assign({}, this.state.view as V, change);
		this.replace({ ...this.state, loading: undefined, view });
	}

	/** Replaces the whole state and re-renders. */
	private replace(state: TeamFlowState): void {
		if (this.disposed) {
			return;
		}
		this.state = state;
		if ((state.view as { done?: unknown } | undefined)?.done) {
			// The flow did what it was for; a quit now leaves nothing to pick up.
			void this.closeRecord();
		}
		this.post();
	}

	setView(view: V): void {
		// A reopened flow: what the user had typed and ticked goes back into the fields the view shows under the same names.
		const restore = this.restore;
		this.restore = undefined;
		const shown = view as unknown as Readonly<Record<string, unknown>>;
		const restored = restore ? Object.fromEntries(Object.entries(restore).filter(([name, value]) => Object.keys(shown).includes(name) && typeof shown[name] === typeof value)) : {};
		this.replace({ view: { ...view, ...restored } });
	}

	fail(error: unknown): void {
		this.replace({ ...this.state, loading: undefined, busy: undefined, error: errorMessage(error) });
	}

	field<T>(name: string, fallback: T): T {
		return this.fields.has(name) ? this.fields.get(name) as T : fallback;
	}

	/** Runs `work` with `busy` shown; shows its error on the page. One at a time. */
	async busy(label: string, work: () => Promise<void>): Promise<void> {
		if (this.running || this.disposed) {
			return;
		}
		this.running = true;
		this.replace({ ...this.state, busy: label, error: undefined });
		try {
			await work();
			if (!this.disposed && this.state.busy === label) {
				this.replace({ ...this.state, busy: undefined });
			}
		} catch (err) {
			this.fail(err);
		} finally {
			this.running = false;
		}
	}

	/** The tab itself, for whoever places or titles it. */
	get panel(): vscode.WebviewPanel {
		return this.page.panel;
	}

	dispose(): void {
		this.page.dispose();
	}

	/**
	 * Sends the state once the changes made in one go are done: an action
	 * that shows Busy and changes the view at once, or a view changed field
	 * by field, re-renders the page once rather than once for each change.
	 */
	private post(): void {
		this.postTimer ??= setTimeout(() => this.postNow());
	}

	private postNow(): void {
		clearTimeout(this.postTimer);
		this.postTimer = undefined;
		if (!this.disposed) {
			this.page.post({ type: 'state', state: this.state });
		}
	}

	/** Sends the page something besides its state, which it takes without a re-render; after the state it goes with. */
	send(message: Exclude<ToTeamFlow, { type: 'state' }>): void {
		if (!this.disposed) {
			if (this.postTimer) {
				this.postNow();
			}
			this.page.post(message);
		}
	}

	private onMessage(message: FromTeamFlow): void {
		switch (message.type) {
			case 'ready':
				this.postNow();
				return;
			case 'set':
				this.fields.set(message.field, message.value);
				this.saveFields();
				this.onDidSetFieldEmitter.fire(message.field);
				return;
			case 'act':
				if (message.action === 'close') {
					this.dispose();
					return;
				}
				Promise.resolve(this.onAction(message.action, message.value)).catch(err => this.fail(err));
				return;
		}
	}
}

/** The fields a record can hold: text, numbers and switches. */
function plainFields(fields: ReadonlyMap<string, unknown>): Record<string, string | number | boolean> {
	return Object.fromEntries([...fields].filter((entry): entry is [string, string | number | boolean] => ['string', 'number', 'boolean'].includes(typeof entry[1])));
}

function shell(): PageShell {
	const strings: TeamFlowStrings = {
		close: vscode.l10n.t("Close"),
		cancel: vscode.l10n.t("Cancel"),
		back: vscode.l10n.t("Back"),
		openIn: vscode.l10n.t("Open in {0}"),
		openMr: vscode.l10n.t("Open Merge Request"),
		title: vscode.l10n.t("Title"),
		description: vscode.l10n.t("Description"),
		regenerate: vscode.l10n.t("Regenerate"),
		generating: vscode.l10n.t("Gemini is writing the description..."),
		descriptionHint: vscode.l10n.t("Written by Gemini from the diff and the ticket. Edit freely; Regenerate replaces it."),
		attachments: vscode.l10n.t("Attachments"),
		attachmentsHint: vscode.l10n.t("Choose what to add to the description."),
		addFile: vscode.l10n.t("Add File..."),
		updateJira: vscode.l10n.t("Update {0}"),
		updateJiraHint: vscode.l10n.t("Opens the Jira step next"),
		deleteBranch: vscode.l10n.t("Delete branch when merged"),
		draft: vscode.l10n.t("Draft"),
		reviewers: vscode.l10n.t("Reviewers"),
		addReviewer: vscode.l10n.t("Add..."),
		searchPeople: vscode.l10n.t("Search people"),
		noPeople: vscode.l10n.t("Nobody matches."),
		pushesAs: vscode.l10n.t("Pushes the branch to {0} as {1}"),
		existingMr: vscode.l10n.t("This branch already has merge request !{0}."),
		moveTicket: vscode.l10n.t("Move Ticket"),
		moveTo: vscode.l10n.t("Move to"),
		noMoves: vscode.l10n.t("The workflow allows no moves from this status."),
		fieldNeeded: vscode.l10n.t("{0} (needed for this move)"),
		choose: vscode.l10n.t("Choose..."),
		comment: vscode.l10n.t("Comment"),
		addComment: vscode.l10n.t("Add a comment"),
		commentHint: vscode.l10n.t("Written by Gemini; edit it before moving."),
		visibleTo: vscode.l10n.t("Visible to {0}"),
		everyone: vscode.l10n.t("Visible to everyone who can see the ticket"),
		move: vscode.l10n.t("Move"),
		moveAndLog: vscode.l10n.t("Move and Log Time"),
		logTime: vscode.l10n.t("Log time"),
		logTimeHint: vscode.l10n.t("Adds a work log to the ticket."),
		timeSpent: vscode.l10n.t("Time spent"),
		timeSpentPlaceholder: vscode.l10n.t("1h 30m"),
		badTime: vscode.l10n.t("Use hours and minutes, such as 1h 30m."),
		date: vscode.l10n.t("Date"),
		workComment: vscode.l10n.t("What you worked on (optional)"),
		logIt: vscode.l10n.t("Log Time"),
		reviewTitle: vscode.l10n.t("Review !{0}"),
		reviewing: vscode.l10n.t("Gemini is reviewing the merge request in a checkout of its own..."),
		preparing: vscode.l10n.t("Checking out the merge request..."),
		unparsed: vscode.l10n.t("The review didn't end with draft comments. Ask the agent to list its findings as the JSON block, then press Read Again."),
		readAgain: vscode.l10n.t("Read Again"),
		geminiReview: vscode.l10n.t("Gemini's review."),
		openDiff: vscode.l10n.t("Open in Diff"),
		yourReview: vscode.l10n.t("Your review"),
		yourReviewHint: vscode.l10n.t("Ticked: {0} from Gemini \u00b7 {1} from you \u00b7 {2} in threads. Posted as you, on their lines."),
		postOne: vscode.l10n.t("Post 1 Comment"),
		postMany: vscode.l10n.t("Post {0} Comments"),
		postReplyOne: vscode.l10n.t("Post 1 Reply"),
		postReplyMany: vscode.l10n.t("Post {0} Replies"),
		postAndRequestOne: vscode.l10n.t("Post 1 Comment and Request Changes"),
		postAndRequestMany: vscode.l10n.t("Post {0} Comments and Request Changes"),
		postAndApproveOne: vscode.l10n.t("Post 1 Comment and Approve"),
		postAndApproveMany: vscode.l10n.t("Post {0} Comments and Approve"),
		approve: vscode.l10n.t("Approve"),
		approved: vscode.l10n.t("You approved it"),
		you: vscode.l10n.t("You"),
		addReviewComment: vscode.l10n.t("Add Comment"),
		deleteComment: vscode.l10n.t("Delete Comment"),
		generalComment: vscode.l10n.t("General comment"),
		lineChanged: vscode.l10n.t("Line changed"),
		lineChangedHint: vscode.l10n.t("This line changed in a newer commit. Check the comment, then tick it to post it."),
		addSuggestion: vscode.l10n.t("Add Suggestion"),
		removeSuggestion: vscode.l10n.t("Remove Suggestion"),
		askSuggestion: vscode.l10n.t("Ask Gemini to Suggest"),
		askSuggestionAgain: vscode.l10n.t("Ask Gemini Again"),
		suggesting: vscode.l10n.t("Gemini is suggesting a change..."),
		includeSuggestion: vscode.l10n.t("Include suggestion"),
		byGemini: vscode.l10n.t("by Gemini"),
		suggestionHint: vscode.l10n.t("The author can apply it in GitLab with one click."),
		threads: vscode.l10n.t("Threads"),
		threadCounts: vscode.l10n.t("Open: {0} \u00b7 Resolved: {1}"),
		threadCountsDrafted: vscode.l10n.t("Open: {0} \u00b7 Reply drafted: {1} \u00b7 Resolved: {2}"),
		outdated: vscode.l10n.t("Outdated"),
		removedLine: vscode.l10n.t("On a removed line"),
		reply: vscode.l10n.t("Reply"),
		resolve: vscode.l10n.t("Resolve"),
		resolveThread: vscode.l10n.t("Resolve thread"),
		fixWithGemini: vscode.l10n.t("Fix with Gemini"),
		fixAllWithGemini: vscode.l10n.t("Fix All with Gemini"),
		sendToAgent: vscode.l10n.t("Send to a New Agent"),
		sendToNamed: vscode.l10n.t("Send to {0}"),
		dismiss: vscode.l10n.t("Dismiss"),
		trigger: vscode.l10n.t("When"),
		evidence: vscode.l10n.t("Rests on"),
		uncheckedFinding: vscode.l10n.t("The code this finding quotes isn't in the file, so it is not ticked. Read it before it goes out."),
		notReviewed: vscode.l10n.t("The reader left these unread: {0}"),
		readerFindings: vscode.l10n.t("Findings"),
		readerReading: vscode.l10n.t("A second agent is reading the changes, in Plan mode..."),
		fixingThread: vscode.l10n.t("Gemini is fixing this. Its commits are pushed first, then its reply appears here."),
		fixingThreadYours: vscode.l10n.t("Gemini is fixing this in your own checkout, {0}, which already has the branch. Its commits are pushed first, then its reply appears here."),
		yourReplies: vscode.l10n.t("Your replies"),
		yourReply: vscode.l10n.t("Your reply"),
		geminiReply: vscode.l10n.t("Gemini's reply"),
		deleteReply: vscode.l10n.t("Delete Reply"),
		refresh: vscode.l10n.t("Refresh"),
		askGeminiAgain: vscode.l10n.t("Ask Gemini Again"),
		moreFiles: vscode.l10n.t("{0} of {1} files shown. The rest are in GitLab."),
		retry: vscode.l10n.t("Retry"),
		includeNamed: vscode.l10n.t("Include {0}"),
		includeReplyTo: vscode.l10n.t("Include the reply to {0}"),
		commentField: vscode.l10n.t("Comment"),
		suggestionField: vscode.l10n.t("Suggested change"),
		showMore: vscode.l10n.t("Show more"),
		showLess: vscode.l10n.t("Show less"),
		removeReviewer: vscode.l10n.t("Remove Reviewer and Checkout"),
		keepReviewer: vscode.l10n.t("Keep for Re-review"),
		files: vscode.l10n.t("Files"),
		noFindings: vscode.l10n.t("Nothing to raise."),
		kindBug: vscode.l10n.t("Bug"),
		kindShouldFix: vscode.l10n.t("Should fix"),
		kindNit: vscode.l10n.t("Nit"),
		kindQuestion: vscode.l10n.t("Question"),
		openAgent: vscode.l10n.t("Open the Agent"),
		openReview: vscode.l10n.t("Open Review"),
		fixMr: vscode.l10n.t("Fix !{0}"),
		reviewerBranch: vscode.l10n.t("This agent reviews !{0}. Its branch is a local copy for the review, so it can't be opened as a new merge request."),
		targetHeading: vscode.l10n.t("Merge into"),
		searchBranches: vscode.l10n.t("Search branches"),
		noBranches: vscode.l10n.t("No branch matches."),
		targetSuggested: vscode.l10n.t("Suggested"),
		targetRecent: vscode.l10n.t("Recently used here"),
		targetRelease: vscode.l10n.t("Release branches"),
		targetOther: vscode.l10n.t("Other branches"),
		fixVersion: vscode.l10n.t("fix version {0}"),
		projectDefault: vscode.l10n.t("project default"),
		describedFor: vscode.l10n.t("Written for {0}. Regenerate to describe it against {1}."),
		checksTitle: vscode.l10n.t("Checks"),
		fix: vscode.l10n.t("Fix"),
		fixAll: vscode.l10n.t("Fix All with This Agent"),
		fixChosen: vscode.l10n.t("Fix {0} with This Agent"),
		fixAllNew: vscode.l10n.t("Fix All with a New Agent"),
		fixChosenNew: vscode.l10n.t("Fix {0} with a New Agent"),
		runAgain: vscode.l10n.t("Run Again"),
		noIssues: vscode.l10n.t("No issues found."),
		fixNote: vscode.l10n.t("No agent works on this branch yet. Fix starts one in this checkout with the findings as its first prompt."),
	};
	return { script: 'teamFlow.js', styles: ['teamFlow.css'], title: 'Team flow', bodyClass: 'team-flow', mainId: 'flow', strings, loadsMedia: true };
}
