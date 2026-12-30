/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Lessons (gemini/docs/guide/agents.md#lessons): Home's card lists what recurred in a
// repository; Draft Lesson opens this page, asks the quick model for one rule
// from the evidence, and shows the change a save would make to the
// repository's rules file, the user's own, or a new skill. Approve writes the
// file; nothing is written before it, and nothing is drafted unasked.

import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { geminiDir } from '../acp/directRequest';
import { errorMessage } from '../acp/errors';
import { writeFileAtomic } from '../acp/fsUtil';
import { lessonGroups, neverGroup, withoutGroup, type LessonGroup } from '../acp/lessonGroups';
import { cleanRule, lessonDiff, lessonRequest, lessonSkill, parseLesson, withLesson, type LessonDraft, type LessonTarget } from '../acp/lessons';
import type { LessonSignal, LessonStore } from '../acp/lessonStore';
import { readSettingsFile, rulesFileNames } from '../acp/projectSettings';
import { tildify } from './displayText';
import type { FromLessons, LessonsStrings, LessonsView, ToLessons } from './lessonsProtocol';
import { lessonSummary } from './lessonText';
import { PagePanel } from './pagePanel';

export interface LessonsDeps {
	readonly extensionUri: vscode.Uri;
	readonly store: LessonStore;
	/** One question to the quick model: a direct request, else the CLI. */
	ask(system: string, prompt: string, signal: AbortSignal): Promise<string>;
	/** Writes a file in the workspace through the editor, so an open one shows the change and one undo takes it back; creates it when missing. */
	write(file: string, text: string): Promise<void>;
	/** Restarts the agent process, so the chats that are open read the rules again. */
	restart(): void;
}

/** What a save would write. */
interface LessonChange {
	readonly file: string;
	readonly before: string;
	readonly after: string;
}

interface OpenLesson {
	readonly folder: string;
	readonly group: LessonGroup;
	state: LessonsView['state'];
	target: LessonTarget;
	draft?: LessonDraft;
	/** The rule as the user edited it, as typed. */
	edited?: string;
	note?: string;
	stop?: AbortController;
}

const viewType = 'gemini.lessons';

export class Lessons implements vscode.Disposable {

	private page: PagePanel<ToLessons, FromLessons> | undefined;
	private open: OpenLesson | undefined;
	private ready = false;
	private readonly disposables: vscode.Disposable[];

	constructor(private readonly deps: LessonsDeps) {
		const ids = (run: (folder: string, id: string) => Promise<void>) => (folder?: unknown, id?: unknown) => typeof folder === 'string' && typeof id === 'string' ? run(folder, id) : undefined;
		this.disposables = [
			vscode.commands.registerCommand('gemini.lessons.draft', ids((folder, id) => this.show(folder, id, true))),
			vscode.commands.registerCommand('gemini.lessons.evidence', ids((folder, id) => this.show(folder, id, false))),
			vscode.commands.registerCommand('gemini.lessons.never', ids(async (folder, id) => {
				const group = await this.group(folder, id);
				if (group) {
					await this.never(folder, group);
				}
			})),
		];
	}

	private async group(folder: string, id: string): Promise<LessonGroup | undefined> {
		return lessonGroups(await this.deps.store.read(folder)).find(group => group.id === id);
	}

	private async show(folder: string, id: string, draft: boolean): Promise<void> {
		const group = await this.group(folder, id);
		if (!group) {
			void vscode.window.showInformationMessage(vscode.l10n.t("That lesson is no longer waiting."));
			return;
		}
		const same = this.open?.folder === folder && this.open.group.id === id;
		if (!same) {
			this.close();
			this.open = { folder, group, state: 'evidence', target: 'repository' };
			this.ready = false;
			const title = vscode.l10n.t("Lesson");
			const page = this.page = new PagePanel<ToLessons, FromLessons>(this.deps.extensionUri, {
				viewType, title, icon: new vscode.ThemeIcon('lightbulb'),
			}, {
				script: 'lessons.js', styles: ['lessons.css'], title, bodyClass: 'lessons-page', strings: lessonsStrings(),
			}, message => this.onMessage(message), err => void vscode.window.showErrorMessage(errorMessage(err)));
			page.onDidChangeVisibility(visible => visible && void this.update());
			page.onDidDispose(() => {
				if (this.page === page) {
					this.open?.stop?.abort();
					this.open = undefined;
					this.page = undefined;
				}
			});
		} else {
			this.page?.reveal();
		}
		if (draft && this.open?.state === 'evidence') {
			await this.draft();
		}
	}

	private close(): void {
		const page = this.page;
		this.open?.stop?.abort();
		this.open = undefined;
		this.page = undefined;
		page?.dispose();
	}

	private async onMessage(message: FromLessons): Promise<void> {
		const open = this.open;
		if (!open) {
			return;
		}
		switch (message.type) {
			case 'ready':
				this.ready = true;
				return this.update();
			case 'draft':
				return this.draft();
			case 'target':
				if (message.target === 'repository' || message.target === 'own' || message.target === 'skill') {
					open.target = message.target;
				}
				return this.update();
			case 'rule':
				open.edited = String(message.rule).slice(0, 4_000);
				return this.update();
			case 'approve':
				return this.approve(open);
			case 'notNow':
				return this.close();
			case 'never':
				return this.never(open.folder, open.group);
		}
	}

	/** Asks for the rule. One request, started by the user's click; a second click while it is out does nothing. */
	private async draft(): Promise<void> {
		const open = this.open;
		if (!open || open.state === 'drafting') {
			return;
		}
		const stop = open.stop = new AbortController();
		open.state = 'drafting';
		open.note = undefined;
		void this.update();
		try {
			const rules = await fs.readFile(path.join(open.folder, await this.rulesName(open.folder)), 'utf8').catch(() => '');
			const { system, prompt } = lessonRequest(open.group, rules);
			const draft = parseLesson(await this.deps.ask(system, prompt, stop.signal));
			if (stop.signal.aborted) {
				return;
			}
			open.draft = draft;
			open.edited = undefined;
			open.state = draft ? 'draft' : 'failed';
			open.note = draft ? undefined : vscode.l10n.t("Gemini found no rule worth keeping in this. Try again, or choose Never to stop counting it.");
		} catch (err) {
			if (stop.signal.aborted) {
				return;
			}
			open.state = 'failed';
			open.note = vscode.l10n.t("The rule could not be drafted: {0}", errorMessage(err));
		}
		await this.update();
	}

	/** The repository's rules file name: its own `context.fileName`, else the user's, else GEMINI.md. */
	private async rulesName(folder?: string): Promise<string> {
		const personal = await readSettingsFile(path.join(geminiDir(), 'settings.json'));
		const project = folder ? await readSettingsFile(path.join(folder, '.gemini', 'settings.json')) : {};
		return path.basename(rulesFileNames({ ...personal, ...project })[0]);
	}

	private rule(open: OpenLesson): string {
		return cleanRule(open.edited ?? open.draft?.rule ?? '');
	}

	/** What Approve would write for the target chosen, read from the files as they are now. */
	private async change(open: OpenLesson): Promise<LessonChange | undefined> {
		const rule = this.rule(open);
		if (!open.draft || !rule) {
			return undefined;
		}
		if (open.target === 'skill') {
			const skill = lessonSkill({ title: open.draft.title, rule });
			const base = path.join(open.folder, '.gemini', 'skills');
			// A skill of that name is someone's already: this one takes the next free name.
			let name = skill.name;
			for (let i = 2; await fs.access(path.join(base, name)).then(() => true, () => false); i++) {
				name = `${skill.name}-${i}`;
			}
			return { file: path.join(base, name, 'SKILL.md'), before: '', after: skill.text.replace(`name: ${skill.name}`, `name: ${name}`) };
		}
		const file = open.target === 'own' ? path.join(geminiDir(), await this.rulesName()) : path.join(open.folder, await this.rulesName(open.folder));
		// With unsaved edits in an editor, those are what the lesson is added to: built from the disk, the new text would replace them.
		const before = unsavedText(file) ?? await fs.readFile(file, 'utf8').catch(() => '');
		return { file, before, after: withLesson(before, rule) };
	}

	private async view(open: OpenLesson): Promise<LessonsView> {
		const change = open.state === 'draft' ? await this.change(open) : undefined;
		const own = tildify(path.join(geminiDir(), await this.rulesName()));
		return {
			title: open.draft ? vscode.l10n.t("Lesson: {0}", open.draft.title) : open.group.title,
			about: lessonSummary(open.group),
			state: open.state,
			...open.note ? { note: open.note } : {},
			targets: [
				{ id: 'repository', label: vscode.l10n.t("Repository rules: {0}", await this.rulesName(open.folder)) },
				{ id: 'own', label: vscode.l10n.t("Your own: {0}", own) },
				{ id: 'skill', label: vscode.l10n.t("A new skill in {0}", '.gemini/skills') },
			],
			target: open.target,
			...open.draft ? { rule: open.edited ?? open.draft.rule } : {},
			...change ? { file: displayPath(open.folder, change.file), diff: lessonDiff(change.before, change.after) } : {},
			evidence: open.group.signals.slice(-12).map(evidenceLine),
		};
	}

	private async update(): Promise<void> {
		const open = this.open;
		if (open && this.ready && this.page?.visible) {
			const view = await this.view(open);
			if (this.open === open) {
				this.page?.post({ type: 'view', view });
			}
		}
	}

	private async approve(open: OpenLesson): Promise<void> {
		const change = await this.change(open);
		if (!change) {
			return;
		}
		try {
			if (open.target === 'repository' || unsavedText(change.file) !== undefined) {
				// Through the editor, which holds the file's text when it is open.
				await this.deps.write(change.file, change.after);
			} else {
				await fs.mkdir(path.dirname(change.file), { recursive: true });
				await writeFileAtomic(change.file, change.after);
			}
		} catch (err) {
			void vscode.window.showErrorMessage(vscode.l10n.t("The lesson was not saved: {0}", errorMessage(err)));
			return;
		}
		// Saved: the same thing counts from nothing again.
		await this.deps.store.update(open.folder, file => withoutGroup(file, open.group));
		this.close();
		const openFile = vscode.l10n.t("Open File");
		const restart = vscode.l10n.t("Restart Agent");
		const choice = await vscode.window.showInformationMessage(vscode.l10n.t("Saved to {0}. New agents read it.", displayPath(open.folder, change.file)), openFile, restart);
		if (choice === openFile) {
			await vscode.window.showTextDocument(vscode.Uri.file(change.file));
		} else if (choice === restart) {
			this.deps.restart();
		}
	}

	private async never(folder: string, group: LessonGroup): Promise<void> {
		await this.deps.store.update(folder, file => neverGroup(file, group));
		if (this.open?.folder === folder && this.open.group.id === group.id) {
			this.close();
		}
	}

	dispose(): void {
		this.close();
		vscode.Disposable.from(...this.disposables).dispose();
	}
}

/** A file as the page names it: inside the repository by its path there, else with the home folder as ~. */
function displayPath(folder: string, file: string): string {
	const inside = path.relative(folder, file);
	return inside && !inside.startsWith('..') && !path.isAbsolute(inside) ? inside.split(path.sep).join('/') : tildify(file);
}

/** One time it happened: when, to which agent, what, and where. */
function evidenceLine(signal: LessonSignal): string {
	const day = new Date(signal.at).toLocaleDateString(vscode.env.language, { day: 'numeric', month: 'short' });
	const place = signal.kind === 'check' ? signal.sub !== signal.title ? signal.sub : undefined
		: signal.file && signal.file !== signal.title ? signal.line ? `${signal.file}:${signal.line}` : signal.file : undefined;
	const what = place ? vscode.l10n.t("{0} ({1})", signal.title, place) : signal.title;
	return signal.agent ? vscode.l10n.t("{0}, agent \"{1}\": {2}", day, signal.agent, what) : vscode.l10n.t("{0}: {1}", day, what);
}

function lessonsStrings(): LessonsStrings {
	return {
		saveTo: vscode.l10n.t("Save to"),
		evidence: vscode.l10n.t("Evidence"),
		draft: vscode.l10n.t("Draft Lesson"),
		drafting: vscode.l10n.t("Drafting a rule from the evidence..."),
		tryAgain: vscode.l10n.t("Try Again"),
		approve: vscode.l10n.t("Approve"),
		edit: vscode.l10n.t("Edit Before Saving"),
		doneEditing: vscode.l10n.t("Done Editing"),
		rule: vscode.l10n.t("The rule"),
		notNow: vscode.l10n.t("Not Now"),
		never: vscode.l10n.t("Never"),
		change: vscode.l10n.t("The change a save would make"),
		nothingSaved: vscode.l10n.t("Nothing is saved until you approve."),
	};
}

/** The text of `file` in an editor that has unsaved edits to it; undefined when there is none. */
function unsavedText(file: string): string | undefined {
	return vscode.workspace.textDocuments.find(document => document.isDirty && document.uri.scheme === 'file' && document.uri.fsPath === file)?.getText();
}
