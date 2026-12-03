/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { findingAt, gradeReviewCase, plantDefect, readReviewCases, type ReviewCase } from '../../src/acp/benchReview';
import type { ReviewFinding } from '../../src/acp/teamFlowLogic';

const file = 'src/limit.ts';
const text = ['function allow() {', '\tif (now() - start >= windowMs) {', '\t\tcount = 0;', '\t}', '\treturn ++count <= max;', '}', ''].join('\n');
const defect = (find: string, replace: string): ReviewCase['defect'] => ({ file, find, replace, about: 'planted' });
const finding = (kind: ReviewFinding['kind'], line?: number, where = file, endLine?: number): ReviewFinding => ({ kind, title: 't', comment: 'c', file: where, ...line ? { line } : {}, ...endLine ? { endLine } : {} });

describe('the benchmark\'s review cases', () => {
	it('plants a defect where its text is, and says which lines it is on', () => {
		expect({
			changed: plantDefect(text, defect('<= max', '< max')),
			removed: plantDefect(text, defect('\t\tcount = 0;\n', '')).place,
			grown: plantDefect(text, defect('\treturn ++count <= max;', '\tcount++;\n\treturn count < max;')).place,
		}).toEqual({
			changed: { text: text.replace('<= max', '< max'), place: { file, line: 5, endLine: 5 } },
			removed: { file, line: 3, endLine: 3 },
			grown: { file, line: 5, endLine: 6 },
		});
	});

	it('refuses a case whose text is not in the file exactly once', () => {
		expect([
			(() => { try { plantDefect(text, defect('nowhere', 'x')); return ''; } catch (err) { return (err as Error).message; } })(),
			(() => { try { plantDefect(text, defect('count', 'x')); return ''; } catch (err) { return (err as Error).message; } })(),
		]).toEqual(['src/limit.ts: the text to replace is there not at all', 'src/limit.ts: the text to replace is there more than once']);
	});

	it('counts a fault raised on the planted lines or just beside them, in that file only', () => {
		const place = { file, line: 20, endLine: 21 };
		expect([
			!!findingAt([finding('bug', 20)], place),
			!!findingAt([finding('shouldFix', 24)], place),
			!!findingAt([finding('bug', 12, file, 17)], place),
			!!findingAt([finding('bug', 25)], place),
			!!findingAt([finding('bug', 16)], place),
			!!findingAt([finding('nit', 20), finding('question', 21)], place),
			!!findingAt([finding('bug', 20, 'src/other.ts')], place),
			!!findingAt([finding('bug')], place),
		]).toEqual([true, true, true, false, false, false, false, false]);
	});

	it('passes a case only when the defect is raised and the same lines of the clean twin are not', () => {
		const place = { file, line: 5, endLine: 5 };
		expect([
			gradeReviewCase([finding('bug', 5)], [], place),
			gradeReviewCase([finding('bug', 5)], [finding('bug', 40)], place),
			gradeReviewCase([finding('bug', 5)], [finding('shouldFix', 6)], place),
			gradeReviewCase([finding('nit', 5)], [], place),
			gradeReviewCase(undefined, [], place),
			gradeReviewCase([finding('bug', 5)], undefined, place),
		]).toEqual([
			{ found: true, falsePositive: false, passed: true },
			{ found: true, falsePositive: false, passed: true },
			{ found: true, falsePositive: true, passed: false },
			{ found: false, falsePositive: false, passed: false },
			{ found: false, falsePositive: false, passed: false },
			{ found: true, falsePositive: false, passed: false },
		]);
	});

	it('ships cases that read, each with the commit it starts from, the author\'s commit and a defect to plant', async () => {
		const cases = await readReviewCases(path.resolve(__dirname, '..', '..', '..', '..', 'gemini', 'bench', 'review-cases'));
		expect({
			keys: cases.map(c => c.key),
			whole: cases.every(c => /^[0-9a-f]{40}$/.test(c.baseSha) && /^[0-9a-f]{40}$/.test(c.change) && !!c.repo && !!c.title && !!c.defect.file && !!c.defect.find && c.defect.find !== c.defect.replace && !!c.defect.about),
			only: (await readReviewCases(path.resolve(__dirname, '..', '..', '..', '..', 'gemini', 'bench', 'review-cases'), ['RC-133'])).map(c => c.key),
		}).toEqual({ keys: ['RC-131', 'RC-133', 'RC-173'], whole: true, only: ['RC-133'] });
	});
});
