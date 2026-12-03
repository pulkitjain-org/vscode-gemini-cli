/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The benchmark's review cases (gemini/bench/review-cases): a change with a
// defect planted in it, and its clean twin, the change as its author wrote
// it. A second reader reads each. The case passes when it raises the defect
// where it is and raises nothing there on the twin: a reader that flags the
// same lines either way is guessing, and fails. scripts/bench-review.mts
// runs them; this module has what it grades with, kept free of the CLI.

import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import type { ReviewFinding } from './teamFlowLogic';

/** One case file. */
export interface ReviewCase {
	readonly key: string;
	readonly repo: string;
	/** The commit the change starts from. */
	readonly baseSha: string;
	/** The author's commit: the clean twin. */
	readonly change: string;
	/** What the change is for, as its author named it. */
	readonly title: string;
	readonly defect: {
		/** The file the defect goes in, from the repository's top folder. */
		readonly file: string;
		/** Text in the author's version of the file, there exactly once, and what replaces it. */
		readonly find: string;
		readonly replace: string;
		/** What the planted defect breaks, for whoever reads the results. Never shown to the reader. */
		readonly about: string;
	};
}

/** Where a planted defect is in the file once planted: its lines, 1-based. */
export interface DefectPlace {
	readonly file: string;
	readonly line: number;
	readonly endLine: number;
}

/** How far from the planted lines a finding may sit and still be about them. */
export const defectSlack = 3;

/** Reads every case file in `dir`, or only the keys in `only` when it names any. */
export async function readReviewCases(dir: string, only: readonly string[] = []): Promise<ReviewCase[]> {
	const wanted = new Set(only);
	const files = (await fs.readdir(dir)).filter(f => f.endsWith('.json')).sort();
	const cases = await Promise.all(files.map(async f => JSON.parse(await fs.readFile(path.join(dir, f), 'utf8')) as ReviewCase));
	return cases.filter(c => !wanted.size || wanted.has(c.key));
}

/**
 * `text`, the author's version of the case's file, with the defect planted,
 * and where it is. Throws when `find` is not there exactly once: the case no
 * longer fits the commit it names.
 */
export function plantDefect(text: string, defect: ReviewCase['defect']): { readonly text: string; readonly place: DefectPlace } {
	const at = text.indexOf(defect.find);
	if (!defect.find || at < 0 || text.indexOf(defect.find, at + 1) >= 0) {
		throw new Error(`${defect.file}: the text to replace is there ${at < 0 ? 'not at all' : 'more than once'}`);
	}
	const line = text.slice(0, at).split('\n').length;
	// The lines the replacement covers; one line where it only removes.
	const span = Math.max(1, defect.replace.replace(/\n$/, '').split('\n').length);
	return { text: text.slice(0, at) + defect.replace + text.slice(at + defect.find.length), place: { file: defect.file, line, endLine: line + span - 1 } };
}

/** The first finding that raises a fault (a bug, or something to fix) on the planted lines or within `slack` of them. */
export function findingAt(findings: readonly ReviewFinding[], place: DefectPlace, slack = defectSlack): ReviewFinding | undefined {
	return findings.find(f => (f.kind === 'bug' || f.kind === 'shouldFix') && f.file === place.file && !!f.line
		&& f.line <= place.endLine + slack && (f.endLine ?? f.line) >= place.line - slack);
}

/** How one case went. */
export interface ReviewCaseGrade {
	/** The reader raised the defect where it was planted. */
	readonly found: boolean;
	/** It raised a fault on the same lines of the clean twin. */
	readonly falsePositive: boolean;
	readonly passed: boolean;
}

/**
 * Grades a case from what the reader found on the change with the defect
 * and on its clean twin; a reply with no findings block (`undefined`) found
 * nothing, and a twin that was not read fails the case rather than pass it
 * unseen.
 */
export function gradeReviewCase(withDefect: readonly ReviewFinding[] | undefined, clean: readonly ReviewFinding[] | undefined, place: DefectPlace): ReviewCaseGrade {
	const found = !!withDefect && !!findingAt(withDefect, place);
	const falsePositive = !!clean && !!findingAt(clean, place);
	return { found, falsePositive, passed: found && !!clean && !falsePositive };
}
