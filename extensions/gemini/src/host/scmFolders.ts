/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Source Control lists the user's own checkout, never the folders GeminiCode
// makes for agents, threads and reviews: their work shows in the Changes
// panel. The built-in git extension opens a repository for any file shown in
// an editor, and takes a worktree of an open repository without asking, so
// every agent on its own branch became a repository in Source Control as soon
// as one of its files opened. The fork's git extension now ignores those
// folders (`shouldRepositoryBeIgnored`, extensions/git/src/model.ts); this
// closes any that is open all the same, such as one a window had open before.

import * as vscode from 'vscode';
import { isAgentFolder } from '../acp/worktrees';

interface GitRepository {
	readonly rootUri: vscode.Uri;
}

interface GitApi {
	readonly repositories: readonly GitRepository[];
	readonly onDidOpenRepository: vscode.Event<GitRepository>;
}

interface GitExtension {
	readonly enabled: boolean;
	getAPI(version: 1): GitApi;
}

/** Closes every repository the git extension has, or opens later, in a folder GeminiCode made. Resolves once it is watching. */
export async function keepAgentFoldersOutOfSourceControl(subscriptions: vscode.Disposable[], log: vscode.LogOutputChannel): Promise<void> {
	const extension = vscode.extensions.getExtension<GitExtension>('vscode.git');
	// The git extension starts with the window, so this waits for it and starts nothing.
	const exports = extension && (extension.isActive ? extension.exports : await extension.activate());
	if (!exports?.enabled) {
		return;
	}
	const api = exports.getAPI(1);
	const close = (repository: GitRepository): void => {
		if (repository.rootUri.scheme === 'file' && isAgentFolder(repository.rootUri.fsPath)) {
			log.info(`Source Control: closing ${repository.rootUri.fsPath}, an agent's folder`);
			// `git.close` finds the repository from its root; it is open, so nothing is asked.
			void vscode.commands.executeCommand('git.close', repository.rootUri).then(undefined, err => log.warn(`Source Control: could not close ${repository.rootUri.fsPath}: ${String(err)}`));
		}
	};
	subscriptions.push(api.onDidOpenRepository(close));
	api.repositories.forEach(close);
}
