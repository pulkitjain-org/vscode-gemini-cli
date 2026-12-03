/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Reads the test reports a repository's checks write (JUnit XML, which most
// runners can write), so Verify can name the tests that failed where an exit
// code only says that some did. Editor-free. It reads what it needs from the
// XML and nothing else: test cases, where they are, and whether each passed.

export type TestStatus = 'passed' | 'failed' | 'skipped';

export interface TestCase {
	/** As the report names it: its class or suite, then its own name. */
	readonly name: string;
	/** The file the report says it is in, when it says. */
	readonly file?: string;
	readonly status: TestStatus;
}

/** What a run's reports say, in names Verify can show and compare. */
export interface TestSummary {
	readonly passed: number;
	readonly skipped: number;
	/** The failing tests' names, the first `maxNames` of them. */
	readonly failed: readonly string[];
	readonly failedCount: number;
	/** Test First: tests in the agent's new files that pass before anything is built. */
	readonly alreadyPass?: readonly string[];
	/** Test First, after approval: the approved tests that pass now, fail now, or are in no report. */
	readonly named?: { readonly passed: number; readonly failed: readonly string[]; readonly missing: readonly string[] };
}

/** How many names a result keeps: enough to read, not a suite's whole list. */
export const maxNames = 50;

/** A report larger than this is not read: a result must not hold a suite's whole output. */
export const maxReportBytes = 8 * 1024 * 1024;

function unescapeXml(text: string): string {
	return text.replace(/&(lt|gt|quot|apos|amp|#(\d+)|#x([0-9a-fA-F]+));/g, (_all, name: string, dec?: string, hex?: string) => {
		switch (name) {
			case 'lt': return '<';
			case 'gt': return '>';
			case 'quot': return '"';
			case 'apos': return '\'';
			case 'amp': return '&';
			default: return String.fromCodePoint(dec ? Number(dec) : parseInt(hex ?? '0', 16));
		}
	});
}

function attributes(tag: string): Record<string, string> {
	const found: Record<string, string> = {};
	for (const match of tag.matchAll(/([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
		found[match[1]] = unescapeXml(match[2] ?? match[3] ?? '');
	}
	return found;
}

/** The test cases of one JUnit XML report. Anything that is not one is skipped, never guessed. */
export function parseJUnit(xml: string): TestCase[] {
	const cases: TestCase[] = [];
	// The suite a case is in names its file where the case itself does not (Vitest, Jest).
	let suite: Record<string, string> = {};
	const tags = /<(testsuite|testcase)\b([^>]*?)(\/?)>|<\/testcase>|<(failure|error|skipped)\b/g;
	let open: { name: string; file?: string; status: TestStatus } | undefined;
	const close = () => {
		if (open) {
			cases.push({ name: open.name, status: open.status, ...open.file ? { file: open.file } : {} });
			open = undefined;
		}
	};
	for (const match of xml.matchAll(tags)) {
		if (match[1] === 'testsuite') {
			close();
			suite = attributes(match[2]);
		} else if (match[1] === 'testcase') {
			close();
			const a = attributes(match[2]);
			const group = a.classname && a.classname !== a.name ? a.classname : '';
			const file = a.file ?? suite.file ?? [a.classname, suite.name].find(each => each && /[\\/]|\.[a-z]{1,4}$/i.test(each));
			open = { name: [group, a.name ?? ''].filter(Boolean).join(' > '), status: 'passed', ...file ? { file: file.replace(/\\/g, '/') } : {} };
			if (match[3]) {
				close();
			}
		} else if (match[4] && open) {
			// A failure after a skip does not happen; an error is a failure to the reader.
			open.status = match[4] === 'skipped' ? 'skipped' : 'failed';
		} else {
			close();
		}
	}
	close();
	return cases.filter(each => each.name);
}

/** Whether a report's `file` (absolute, or relative to anywhere) is `path`, a file relative to the repository's top folder. */
function sameFile(reported: string | undefined, path: string): boolean {
	return !!reported && (reported === path || reported.endsWith(`/${path}`) || path.endsWith(`/${reported}`));
}

/**
 * What `cases` say. With `newFiles` (Test First, before approval) it lists
 * the tests in those files that already pass; with `named` (after approval)
 * it says where each approved test stands now.
 */
export function summarizeTests(cases: readonly TestCase[], options: { readonly newFiles?: readonly string[]; readonly named?: readonly string[] } = {}): TestSummary {
	const failed = cases.filter(each => each.status === 'failed').map(each => each.name);
	const summary = {
		passed: cases.filter(each => each.status === 'passed').length,
		skipped: cases.filter(each => each.status === 'skipped').length,
		failed: failed.slice(0, maxNames),
		failedCount: failed.length,
	};
	if (options.named) {
		const status = new Map<string, TestStatus>();
		for (const each of cases) {
			// A name twice in a run (two projects, a retry): failed if it failed anywhere.
			if (status.get(each.name) !== 'failed') {
				status.set(each.name, each.status);
			}
		}
		return {
			...summary,
			named: {
				passed: options.named.filter(name => status.get(name) === 'passed').length,
				failed: options.named.filter(name => status.get(name) === 'failed'),
				missing: options.named.filter(name => status.get(name) === undefined || status.get(name) === 'skipped'),
			},
		};
	}
	if (options.newFiles) {
		const files = options.newFiles;
		const alreadyPass = cases.filter(each => each.status === 'passed' && files.some(file => sameFile(each.file, file))).map(each => each.name);
		return { ...summary, alreadyPass: alreadyPass.slice(0, maxNames) };
	}
	return summary;
}
