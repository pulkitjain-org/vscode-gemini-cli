/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Lessons' store and what Home shows of it, in dist/pages.js with the page:
// the extension's own bundle holds only the calls that reach this
// (`AgentsView.lessons`), so recording a signal and drawing the card load it,
// and a profile where nothing recurred never does.

import * as path from 'node:path';
import * as vscode from 'vscode';
import { lessonGroups } from '../acp/lessonGroups';
import { rejectedFindings } from '../acp/lessonSignals';
import type { ReviewDraft } from '../acp/reviewDraft';
import { LessonStore, undoneEdits, undoWindowMs, type LessonAbout, type LessonSignal } from '../acp/lessonStore';
import type { HomeAction, HomeRow } from './panelProtocol';
import { lessonKindName, lessonSummary } from './lessonText';

const command = (id: string, ...args: unknown[]): HomeAction => ({ kind: 'command', command: id, args });

export class LessonsData {

	readonly store: LessonStore;

	constructor(dir: string) {
		this.store = new LessonStore(dir);
	}

	/** The findings of reading `review` the user turned down, as it ended. */
	rejected(draft: ReviewDraft, how: 'sent' | 'dismissed', review: string, about: LessonAbout): LessonSignal[] {
		return rejectedFindings(draft, how, { ...about, source: `${review}:${about.at}` });
	}

	/** The user undid agent `id`'s edits to `files`, by their paths in the repository. One agent's undos within an hour count once. */
	undone(id: string, files: readonly string[], about: LessonAbout): LessonSignal[] {
		return undoneEdits(files, { ...about, source: `${id}:${Math.floor(about.at / undoWindowMs)}` });
	}

	/** The rows of Home's Lessons card: what recurred in each of `folders`, each with Draft Lesson. */
	async rows(folders: readonly string[]): Promise<HomeRow[]> {
		const read = await Promise.all(folders.map(async folder => ({ folder, groups: lessonGroups(await this.store.read(folder)) })));
		const repositories = read.filter(repository => repository.groups.length);
		return repositories.flatMap(({ folder, groups }) => groups.map((group, i): HomeRow => ({
			icon: 'lightbulb', title: group.title, detail: lessonSummary(group),
			pill: { text: lessonKindName(group.kind), tone: 'muted' },
			button: { label: vscode.l10n.t("Draft Lesson"), action: command('gemini.lessons.draft', folder, group.id), title: vscode.l10n.t("Asks Gemini for one rule from this, and shows it as a change to approve") },
			menu: [
				{ label: vscode.l10n.t("Show Evidence"), action: command('gemini.lessons.evidence', folder, group.id) },
				{ label: vscode.l10n.t("Never"), action: command('gemini.lessons.never', folder, group.id), title: vscode.l10n.t("Removes it, and stops counting its like") },
			],
			open: command('gemini.lessons.evidence', folder, group.id),
			// The repository's name heads its rows when the window has more than one.
			...repositories.length > 1 && i === 0 ? { group: path.basename(folder) } : {},
		})));
	}
}
