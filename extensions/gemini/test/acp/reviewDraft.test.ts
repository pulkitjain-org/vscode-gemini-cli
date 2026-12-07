/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { describe, expect, it } from 'vitest';
import {
	addFixReplies, commentableRanges, evidenceLine, findingsToSend, mergeFindings as mergeReaderFindings, commentBody, DraftComment, editableText, fileLabels, foldFields, inOneHunk, lineInDiff, mergeFindings, moveDraft, parseHunks,
	postItems, relocate, ReviewDraft, mapLine, parseLineChanges, shortPath, splitSuggestion, threadPlace, threadsToFix, withoutPosted,
} from '../../src/acp/reviewDraft';

// Lines 10 to 14 of the new version: 10 and 11 unchanged, 12 and 13 added, 14 unchanged; old line 12 removed.
const diff = [
	'@@ -10,4 +10,5 @@ export function checkout() {',
	' const a = 1;',
	' const b = 2;',
	'-const c = 3;',
	'+const c = 4;',
	'+const d = 5;',
	' return a;',
	'@@ -40,2 +41,0 @@',
	'-gone();',
	'-gone();',
].join('\n');

describe('review draft', () => {
	it('reads the diff: which new lines take a comment, and their old lines', () => {
		const hunks = parseHunks(diff);
		expect({
			ranges: commentableRanges(hunks),
			added: lineInDiff(hunks, 12),
			unchanged: lineInDiff(hunks, 14),
			outside: lineInDiff(hunks, 30),
			oneHunk: [inOneHunk(hunks, 12, 13), inOneHunk(hunks, 13, 20)],
		}).toEqual({
			ranges: [{ start: 10, end: 14 }],
			added: { added: true },
			unchanged: { added: false, oldLine: 13 },
			outside: undefined,
			oneHunk: [true, false],
		});
	});

	it('keeps the user\'s comments and Gemini\'s edited ones when Gemini reads its review again', () => {
		const draft: ReviewDraft = {
			comments: [
				{ id: 'f1-0', by: 'gemini', kind: 'bug', file: 'a.ts', line: 3, title: 'Old', comment: 'Untouched', checked: true },
				{ id: 'f1-1', by: 'gemini', kind: 'nit', file: 'a.ts', line: 9, title: 'Kept', comment: 'Edited by me', checked: true, edited: true },
				{ id: 'y1', by: 'you', comment: 'Mine', checked: true },
			],
			replies: [{ id: 'g', discussion: 'd1', by: 'gemini', text: 'Old reply', resolve: false, checked: false }],
		};
		const merged = mergeFindings(draft, [
			{ kind: 'nit', file: 'a.ts', line: 9, title: 'Kept', comment: 'Repeats the edited one' },
			{ kind: 'nit', file: 'b.ts', line: 4, endLine: 5, title: 'New', comment: 'Rename it', suggestion: 'const total = 1;' },
			{ kind: 'question', title: 'Reply', comment: 'Agreed with Tom.', discussion: 'd1' },
		], 'f2', (file, line) => `${file}:${line}`);
		expect(merged).toEqual({
			comments: [
				draft.comments[1],
				draft.comments[2],
				{ id: 'f2-1', by: 'gemini', kind: 'nit', file: 'b.ts', line: 4, endLine: 5, title: 'New', comment: 'Rename it', checked: false, suggestion: { text: 'const total = 1;', by: 'gemini', include: true }, anchor: 'b.ts:4' },
			],
			replies: [{ id: 'f2-2', discussion: 'd1', by: 'gemini', text: 'Agreed with Tom.', resolve: false, checked: false }],
		});
	});

	it('puts a fix agent\'s replies in the author\'s draft, ticked and resolving, and keeps the author\'s own', () => {
		const draft: ReviewDraft = {
			comments: [{ id: 'y1', by: 'you', comment: 'Mine', checked: true }],
			replies: [
				{ id: 'r1', discussion: 'd1', by: 'you', text: 'My words', resolve: false, checked: true },
				{ id: 'f1-0', discussion: 'd2', by: 'gemini', text: 'From an earlier fix', resolve: true, checked: true },
				{ id: 'f1-1', discussion: 'd3', by: 'gemini', text: 'Edited by me', resolve: true, checked: true, edited: true },
				{ id: 'f1-2', discussion: 'd9', by: 'gemini', text: 'Another thread, untouched', resolve: true, checked: false },
			],
		};
		const replies = [
			{ discussion: 'd1', text: 'Trimmed in 4f2a91c0.' },
			{ discussion: 'd2', text: ' Renamed in 4f2a91c0. ' },
			{ discussion: 'd3', text: 'Gemini again' },
			{ discussion: 'd4', text: 'Added the test in 4f2a91c0.' },
			{ discussion: 'd4', text: 'Twice' },
			{ discussion: 'd5', text: '  ' },
			{ discussion: 'd7', text: 'A thread nobody sent' },
		];
		expect(addFixReplies(draft, replies, new Set(['d1', 'd2', 'd3', 'd4', 'd5']), 'f2')).toEqual({
			comments: draft.comments,
			replies: [
				draft.replies[0],
				draft.replies[2],
				draft.replies[3],
				{ id: 'f2-1', discussion: 'd2', by: 'gemini', text: 'Renamed in 4f2a91c0.', resolve: true, checked: true },
				{ id: 'f2-3', discussion: 'd4', by: 'gemini', text: 'Added the test in 4f2a91c0.', resolve: true, checked: true },
			],
		});
	});

	it('takes in what the user typed and ticked on the page', () => {
		const draft: ReviewDraft = {
			comments: [{ id: 'c', by: 'gemini', kind: 'bug', comment: 'Before', checked: true, file: 'a.ts', line: 2, suggestion: { text: 'x', by: 'gemini', include: true } }],
			replies: [{ id: 'r', discussion: 'd', by: 'you', text: '', resolve: false, checked: true }],
		};
		const fields = new Map<string, unknown>([['comment:c', 'After'], ['check:c', false], ['include:c', false], ['reply:r', 'Done in 4f2a'], ['resolve:r', true]]);
		expect(foldFields(draft, name => fields.get(name))).toEqual({
			comments: [{ id: 'c', by: 'gemini', kind: 'bug', comment: 'After', checked: false, file: 'a.ts', line: 2, suggestion: { text: 'x', by: 'gemini', include: false }, edited: true }],
			replies: [{ id: 'r', discussion: 'd', by: 'you', text: 'Done in 4f2a', resolve: true, checked: true }],
		});
	});

	it('writes a suggestion as GitLab\'s block over the comment\'s lines, and reads it back from the editor', () => {
		const comment: DraftComment = { id: 'c', by: 'you', file: 'a.ts', line: 12, endLine: 13, comment: 'Use the constant.', checked: true, suggestion: { text: 'const c = LIMIT;\nconst d = `x`;', by: 'you', include: true } };
		expect(commentBody(comment)).toBe('Use the constant.\n\n```suggestion:-0+1\nconst c = LIMIT;\nconst d = `x`;\n```');
		expect(commentBody({ ...comment, suggestion: { text: 'a ``` b', by: 'you', include: true } })).toBe('Use the constant.\n\n````suggestion:-0+1\na ``` b\n````');
		expect(commentBody({ ...comment, suggestion: { ...comment.suggestion!, include: false } })).toBe('Use the constant.');
		expect(splitSuggestion(editableText(comment))).toEqual({ comment: 'Use the constant.', suggestion: 'const c = LIMIT;\nconst d = `x`;' });
		expect(splitSuggestion('Just a comment.')).toEqual({ comment: 'Just a comment.' });
	});

	it('shortens long paths and tells files with the same name apart', () => {
		expect(shortPath('cms-vca-ui/apps/i18n/fea/myaccount/en.xml')).toBe('…/fea/myaccount/en.xml');
		expect(shortPath('src/a.ts')).toBe('src/a.ts');
		const labels = fileLabels(['ui/fea/myaccount/.content.xml', 'ui/components/myaccount/.content.xml', 'ui/myaccount-title-revamp/.content.xml', 'ui/en.xml']);
		expect([...labels.values()]).toEqual([
			{ dir: 'fea/myaccount/', name: '.content.xml' },
			{ dir: 'components/myaccount/', name: '.content.xml' },
			{ dir: 'myaccount-title-revamp/', name: '.content.xml' },
			{ dir: '', name: 'en.xml' },
		]);
	});

	it('follows a comment\'s line to a newer commit, and flags it when the line changed', () => {
		const lines = ['import x;', '', 'const a = 1;', 'const b = 2;'];
		expect([relocate(1, 'const a = 1;', lines), relocate(3, 'const a = 1;', lines), relocate(2, 'const z = 9;', lines)]).toEqual([
			{ line: 3, changed: false },
			{ line: 3, changed: false },
			{ line: 2, changed: true },
		]);
		const draft: ReviewDraft = {
			comments: [
				{ id: 'moved', by: 'you', file: 'a.ts', line: 1, endLine: 2, anchor: 'const a = 1;', comment: 'x', checked: true },
				{ id: 'changed', by: 'you', file: 'a.ts', line: 4, anchor: 'const b = 3;', comment: 'y', checked: true },
			],
			replies: [],
		};
		expect(moveDraft(draft, () => lines).comments).toEqual([
			{ id: 'moved', by: 'you', file: 'a.ts', line: 3, endLine: 4, anchor: 'const a = 1;', comment: 'x', checked: true },
			{ id: 'changed', by: 'you', file: 'a.ts', line: 4, anchor: 'const b = 3;', comment: 'y', checked: false, lineChanged: true },
		]);
	});

	it('posts ticked comments on their lines, then replies, and drops what was posted', () => {
		const hunks = parseHunks(diff);
		const draft: ReviewDraft = {
			comments: [
				{ id: 'added', by: 'you', file: 'a.ts', line: 12, comment: 'On an added line', checked: true },
				{ id: 'context', by: 'gemini', file: 'a.ts', line: 14, comment: 'On an unchanged line', checked: true },
				{ id: 'outside', by: 'you', file: 'a.ts', line: 30, comment: 'Not in the diff', checked: true },
				{ id: 'general', by: 'you', comment: 'Overall fine', checked: true },
				{ id: 'unticked', by: 'gemini', comment: 'Nit', checked: false },
			],
			replies: [
				{ id: 'r1', discussion: 'd1', by: 'you', text: 'Fixed', resolve: true, checked: true },
				{ id: 'r2', discussion: 'd2', by: 'you', text: '', resolve: true, checked: true },
				{ id: 'r3', discussion: 'd3', by: 'gemini', text: 'Maybe', resolve: false, checked: false },
			],
		};
		const items = postItems(draft, file => file === 'a.ts' ? hunks : undefined);
		expect(items).toEqual([
			{ kind: 'comment', id: 'added', file: 'a.ts', line: 12, text: 'On an added line' },
			{ kind: 'comment', id: 'context', file: 'a.ts', line: 14, oldLine: 13, text: 'On an unchanged line' },
			{ kind: 'comment', id: 'outside', text: '**a.ts:30**\n\nNot in the diff' },
			{ kind: 'comment', id: 'general', text: 'Overall fine' },
			{ kind: 'reply', id: 'r1', discussion: 'd1', text: 'Fixed', resolve: true },
			{ kind: 'resolve', id: 'r2', discussion: 'd2' },
		]);
		expect(withoutPosted(draft, new Set(['added', 'context', 'r1']))).toEqual({ comments: draft.comments.slice(2), replies: draft.replies.slice(1) });
	});

	it('places a thread on its line only when it was written on the shown version', () => {
		expect([
			threadPlace({ path: 'a.ts', line: 12, headSha: 'abc' }, 'abc'),
			threadPlace({ path: 'a.ts', line: 12, headSha: 'old' }, 'abc'),
			threadPlace({ path: 'a.ts', oldLine: 12, headSha: 'abc' }, 'abc'),
			threadPlace({}, 'abc'),
		]).toEqual([
			{ file: 'a.ts', line: 12 },
			{ file: 'a.ts', line: 12, outdated: true },
			{ file: 'a.ts', removedLine: true },
			{},
		]);
	});
});

describe('threadsToFix', () => {
	it('leaves out threads that are resolved, answered or marked to resolve in the draft, or already with an agent', () => {
		const threads = [{ id: 'd1' }, { id: 'd2', resolved: true }, { id: 'd3' }, { id: 'd4' }, { id: 'd5' }, { id: 'd6' }];
		const draft: ReviewDraft = {
			comments: [],
			replies: [
				{ id: 'r1', discussion: 'd3', text: 'Kept on purpose.', resolve: false, checked: true, by: 'you' },
				{ id: 'r2', discussion: 'd4', text: '', resolve: true, checked: true, by: 'you' },
			],
		};
		expect(threadsToFix(threads, draft, new Set(['d5']))).toEqual(['d1', 'd6']);
	});
});

describe('findingsToSend', () => {
	it('sends an agent only the ticked findings that say something', () => {
		const finding = (id: string, checked: boolean, comment: string): DraftComment => ({ id, by: 'gemini', kind: 'bug', title: id, comment, checked });
		const draft: ReviewDraft = { comments: [finding('a', true, 'Off by one.'), finding('b', false, 'A nit.'), finding('c', true, '  ')], replies: [] };
		expect(findingsToSend(draft).map(c => c.id)).toEqual(['a']);
	});
});

describe('a second reader\'s findings, checked against the file', () => {
	const file = ['import { now } from "./clock";', '', 'export function open(end: number) {', '\tif (now() >= end - 1000) {', '\t\treturn false;', '\t}', '\treturn true;', '}', '', '\tif (now() >= end - 1000) {'];

	it('finds quoted code whatever its indentation, nearest the line the reader gave', () => {
		expect([
			evidenceLine(file, 'if (now() >= end - 1000) {', 3),
			evidenceLine(file, 'if (now() >= end - 1000) {', 9),
			evidenceLine(file, '  if (now() >= end - 1000) {\n    return false;', 1),
			evidenceLine(file, 'now() >= end', 1),
			evidenceLine(file, 'if (now() > end) {', 4),
			evidenceLine(undefined, 'x', 1),
		]).toEqual([4, 10, 4, 4, undefined, undefined]);
	});

	it('puts a finding on the line its code is on, and leaves one whose code is not in the file unticked and marked', () => {
		const draft: ReviewDraft = { comments: [], replies: [] };
		const merged = mergeReaderFindings(draft, [
			{ kind: 'bug', file: 'src/open.ts', line: 6, title: 'Early', comment: 'Ends early.', trigger: 'The last second.', evidence: 'if (now() >= end - 1000) {' },
			{ kind: 'shouldFix', file: 'src/open.ts', line: 2, title: 'Invented', comment: 'Not there.', evidence: 'if (never) {' },
			{ kind: 'shouldFix', file: 'src/open.ts', line: 7, title: 'No quote', comment: 'No evidence given.' },
			{ kind: 'question', title: 'General', comment: 'Why now?' },
		], 'f1', (_file, line) => file[line - 1], () => file);
		expect(merged.comments.map(c => ({ title: c.title, line: c.line, checked: c.checked, unchecked: !!c.unchecked, anchor: c.anchor, trigger: c.trigger }))).toEqual([
			{ title: 'Early', line: 4, checked: true, unchecked: false, anchor: '\tif (now() >= end - 1000) {', trigger: 'The last second.' },
			{ title: 'Invented', line: 2, checked: false, unchecked: true, anchor: '', trigger: undefined },
			{ title: 'No quote', line: 7, checked: false, unchecked: true, anchor: '\treturn true;', trigger: undefined },
			{ title: 'General', line: undefined, checked: true, unchecked: false, anchor: undefined, trigger: undefined },
		]);
	});

	it('follows a line through git\'s diff between two heads, so a line like "}" is never moved to its nearest twin', () => {
		// Old: 1 a() {, 2 x;, 3 }, 4 b() {, 5 y;, 6 }.  New: a header line added, a()'s body rewritten, b() untouched.
		const diff = ['diff --git a/a.ts b/a.ts', '@@ -0,0 +1 @@', '+// header', '@@ -2,2 +3,3 @@', '-x;', '-}', '+x1;', '+x2;', '+}'].join('\n');
		const changes = parseLineChanges(diff);
		const lines = ['// header', 'a() {', 'x1;', 'x2;', '}', 'b() {', 'y;', '}'];
		expect({
			changes,
			mapped: [1, 2, 3, 4, 6].map(line => mapLine(line, changes)),
			// The "}" that closed a() was rewritten: flagged where it was, not moved to the "}" of b().
			rewritten: relocate(3, '}', lines, changes),
			untouched: relocate(6, '}', lines, changes),
			// Without git's diff: only a line that is in the file once moves; a repeated one is flagged.
			guessed: [relocate(3, '}', lines), relocate(5, 'y;', lines), relocate(5, '}', lines)],
		}).toEqual({
			changes: [{ oldStart: 0, oldCount: 0, newStart: 1, newCount: 1 }, { oldStart: 2, oldCount: 2, newStart: 3, newCount: 3 }],
			mapped: [{ line: 2, changed: false }, { line: 3, changed: true }, { line: 3, changed: true }, { line: 6, changed: false }, { line: 8, changed: false }],
			rewritten: { line: 3, changed: true },
			untouched: { line: 8, changed: false },
			guessed: [{ line: 3, changed: true }, { line: 7, changed: false }, { line: 5, changed: false }],
		});
		const draft: ReviewDraft = { comments: [{ id: 'c', by: 'you', file: 'a.ts', line: 3, anchor: '}', comment: 'Close it later', checked: true }, { id: 'd', by: 'you', file: 'a.ts', line: 5, endLine: 6, anchor: 'y;', comment: 'Why y?', checked: true }], replies: [] };
		expect(moveDraft(draft, () => lines, () => changes).comments.map(c => ({ id: c.id, line: c.line, endLine: c.endLine, checked: c.checked, lineChanged: !!c.lineChanged }))).toEqual([
			{ id: 'c', line: 3, endLine: undefined, checked: false, lineChanged: true },
			{ id: 'd', line: 7, endLine: 8, checked: true, lineChanged: false },
		]);
	});

	it('checks a merge request\'s findings by their quoted code too, and checks nothing against a file that could not be read', () => {
		const lines = ['a();', 'if (now() > end) {', '\treturn;', '}'];
		const merged = mergeFindings({ comments: [], replies: [] }, [
			{ kind: 'bug', file: 'a.ts', line: 4, title: 'Off by lines', comment: 'Wrong test.', evidence: 'if (now() > end) {' },
			{ kind: 'bug', file: 'gone.ts', line: 9, title: 'Unreadable', comment: 'Kept as given.', evidence: 'x' },
		], 'f1', undefined, file => file === 'a.ts' ? lines : undefined);
		expect(merged.comments.map(c => ({ title: c.title, line: c.line, checked: c.checked, unchecked: !!c.unchecked }))).toEqual([
			{ title: 'Off by lines', line: 2, checked: true, unchecked: false },
			{ title: 'Unreadable', line: 9, checked: true, unchecked: false },
		]);
	});
});
