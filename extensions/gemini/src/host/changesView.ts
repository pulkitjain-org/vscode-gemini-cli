/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as path from 'node:path';
import * as vscode from 'vscode';
import { AgentChanges, EditedFile, formatCounts } from '../acp/agentChanges';
import type { TryChoice, VerifyAction, VerifyView } from './panelProtocol';

const changesViewId = 'gemini.agentChanges';
/** Read-only documents holding a file's text from before an agent's first edit. */
const originalScheme = 'gemini-agent-original';

/** The agent whose changes the view shows. */
export interface ChangesSource {
	readonly agentId: string;
	readonly title: string;
	readonly folder: string;
	readonly changes: AgentChanges;
	/** Where the agent's files and diffs open: beside its tab, so its chat stays in view. */
	editorColumn(): Promise<vscode.ViewColumn>;
	/** Opens a Markdown file the agent created in the rich Markdown editor, where the user edits it and comments for the agent; false when it can't. */
	openMarkdown?(file: string): Promise<boolean>;
	/** Makes the agent's editor group the active one, for editors that open only there. */
	focusEditors(): Promise<void>;
	/** A turn is running. */
	busy(): boolean;
	/** The repository's checks on the agent's work (Verify), when it names any. */
	verify?(): VerifyView | undefined;
	/** The agent's Run, as a card like the checks'. */
	run?(): VerifyView | undefined;
	verifyAct?(action: VerifyAction): Promise<void>;
	/** The agent's own branch, when it works in a worktree. */
	readonly branch?: string;
	/** Commits the changed files on a new branch (agents in the workspace folder). */
	commit?(): Promise<void>;
	/** The Try button (agents on their own branch): Try in Workspace, Merge Back or Open Merge Request, as remembered for the repository (`tryChoices.ts`). */
	mergeBack?(): Promise<void>;
	/** The branch a merge goes into: what the user's folder has checked out, when known. */
	mergeInto?(): string | undefined;
	/** What the Try button does now. */
	tryChoice?(): 'try' | 'merge' | 'mr';
	/** A pick from the menu of the chevron beside it: remember the choice, then run it. */
	chooseTry?(choice: TryChoice): Promise<void>;
	/** Whether the chevron's menu offers Open Merge Request (GitLab is connected). */
	mergeRequests?(): boolean;
	/** Its work is being tried in the user's checkout: Keep Changes and Take Back instead of Merge Back. */
	readonly trying?: boolean;
	keep?(): Promise<void>;
	takeBack?(): Promise<void>;
}

/**
 * The Changes view: the files the agent in front edited, each opening a diff
 * from before the agent's first edit to the file on disk, and all of them
 * together in the multi-diff editor. A native view below the Agents pane, so it
 * resizes like any other. Files and diffs open beside the agent's tab.
 */
export class ChangesView implements vscode.TreeDataProvider<EditedFile>, vscode.TextDocumentContentProvider, vscode.Disposable {

	private source: ChangesSource | undefined;
	private sourceListener: { dispose(): void } | undefined;
	private readonly tree: vscode.TreeView<EditedFile>;
	private readonly disposables: vscode.Disposable[] = [];

	private readonly onDidChangeTreeDataEmitter = new vscode.EventEmitter<void>();
	readonly onDidChangeTreeData = this.onDidChangeTreeDataEmitter.event;

	/** `lookup` finds an agent's changes by id, for documents opened from an earlier source. */
	constructor(private readonly lookup: (agentId: string) => AgentChanges | undefined) {
		this.tree = vscode.window.createTreeView(changesViewId, { treeDataProvider: this });
		this.disposables.push(
			this.tree,
			this.onDidChangeTreeDataEmitter,
			vscode.workspace.registerTextDocumentContentProvider(originalScheme, this),
			vscode.commands.registerCommand('gemini.changes.openAll', () => this.source && this.openAll(this.source)),
			vscode.commands.registerCommand('gemini.changes.clear', () => this.source?.changes.clear()),
		);
		this.update();
	}

	/** Shows `source`'s changes; `undefined` empties the view. */
	show(source: ChangesSource | undefined): void {
		if (source?.agentId === this.source?.agentId && source?.title === this.source?.title) {
			return;
		}
		this.sourceListener?.dispose();
		this.source = source;
		this.sourceListener = source?.changes.onDidChange(() => this.update());
		this.update();
	}

	/** Opens every file `source` changed in the multi-diff editor; with `only`, those of them whose path ends with one of its entries, when any does. */
	async openAll(source: ChangesSource, only?: readonly string[]): Promise<void> {
		const all = source.changes.files;
		const some = only ? all.filter(file => only.some(each => file.path.replaceAll('\\', '/').endsWith(`/${each}`))) : [];
		const files = some.length ? some : all;
		if (!files.length) {
			void vscode.window.showInformationMessage(vscode.l10n.t("{0} has not changed any files.", source.title));
			return;
		}
		const resources = files.map(file => {
			const uri = vscode.Uri.file(file.path);
			return [uri, file.created || file.original === undefined ? undefined : this.originalUri(source.agentId, file), uri];
		});
		// The multi-diff editor opens in the active group only.
		await source.focusEditors();
		await vscode.commands.executeCommand('vscode.changes', vscode.l10n.t("Changes by {0}", source.title), resources);
	}

	// --- Tree

	getTreeItem(file: EditedFile): vscode.TreeItem {
		const item = new vscode.TreeItem(vscode.Uri.file(file.path));
		const folder = this.source?.folder;
		const relativeDir = folder ? path.relative(folder, path.dirname(file.path)) : path.dirname(file.path);
		const counts = formatCounts(file);
		item.description = relativeDir && !relativeDir.startsWith('..') ? `${counts}  ${relativeDir}` : counts;
		item.tooltip = file.created ? vscode.l10n.t("{0} (new file)", file.path) : file.path;
		item.command = { command: 'gemini.agents.openChanges', title: vscode.l10n.t("Open Changes"), arguments: [file] };
		item.contextValue = 'file';
		return item;
	}

	getChildren(file?: EditedFile): EditedFile[] {
		return file || !this.source ? [] : [...this.source.changes.files];
	}

	// --- Originals

	provideTextDocumentContent(uri: vscode.Uri): string {
		const [, agentId] = uri.path.split('/');
		return this.lookup(agentId)?.file(uri.query)?.original ?? '';
	}

	dispose(): void {
		this.sourceListener?.dispose();
		vscode.Disposable.from(...this.disposables).dispose();
	}

	/** Opens the file's diff, from its row. */
	async openFile(file: EditedFile): Promise<void> {
		const uri = vscode.Uri.file(file.path);
		const source = this.source;
		const viewColumn = await source?.editorColumn();
		if (!source || file.original === undefined) {
			await vscode.commands.executeCommand('vscode.open', uri, { viewColumn });
			return;
		}
		const name = path.basename(file.path);
		const title = file.created ? vscode.l10n.t("{0} (new, by {1})", name, source.title) : vscode.l10n.t("{0} (changes by {1})", name, source.title);
		await vscode.commands.executeCommand('vscode.diff', this.originalUri(source.agentId, file), uri, title, { preview: true, viewColumn });
	}

	private originalUri(agentId: string, file: EditedFile): vscode.Uri {
		// The file name stays last so the editor picks the right language.
		return vscode.Uri.from({ scheme: originalScheme, path: `/${agentId}/${path.basename(file.path)}`, query: file.path });
	}

	private update(): void {
		const totals = this.source?.changes.totals;
		this.tree.description = this.source?.title;
		this.tree.message = !this.source
			? vscode.l10n.t("Open an agent to see the files it changed.")
			: totals?.files ? undefined : vscode.l10n.t("{0} has not changed any files yet.", this.source.title);
		this.tree.badge = totals?.files ? { value: totals.files, tooltip: vscode.l10n.t("{0} files changed", totals.files) } : undefined;
		void vscode.commands.executeCommand('setContext', 'gemini.agentHasChanges', !!totals?.files);
		this.onDidChangeTreeDataEmitter.fire();
	}
}
