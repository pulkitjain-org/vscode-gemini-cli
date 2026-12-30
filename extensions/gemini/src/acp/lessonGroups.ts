/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Lessons: which of a repository's signals (lessonStore.ts) are the same thing
// happening again, and which have happened often enough to offer as a lesson.
// Home reads this on every rebuild, so it is small and apart from the draft
// and the save (lessons.ts), which load with the page.

import type { LessonFile, LessonKind, LessonPattern, LessonSignal } from './lessonStore';

/** How many times, from different sources, something happens before it is offered as a lesson. */
export const lessonThreshold = 3;

export interface LessonGroup {
	/** Stable while the group's first signal stays: Home's buttons name the group by it. */
	readonly id: string;
	readonly kind: LessonKind;
	readonly sub?: string;
	readonly title: string;
	/** How many sources it came from; for a check, how many agents. */
	readonly count: number;
	/** The agents it happened to, by name. */
	readonly agents: readonly string[];
	/** Its signals, oldest first. */
	readonly signals: readonly LessonSignal[];
}

const stopWords = new Set(['the', 'and', 'for', 'not', 'are', 'was', 'with', 'that', 'this', 'from', 'into', 'when', 'does', 'did', 'has', 'have', 'its', 'but', 'can', 'should', 'instead']);

/** The words a finding's title is compared by: lower case, three letters or more, without the common ones. */
export function titleWords(title: string): Set<string> {
	return new Set(title.toLowerCase().split(/[^a-z0-9]+/).filter(word => word.length >= 3 && !stopWords.has(word)));
}

/** Whether two findings' titles say the same: at least two words in common, and most of the shorter title's words. */
export function similarTitles(a: string, b: string): boolean {
	const one = titleWords(a);
	const other = titleWords(b);
	const shared = [...one].filter(word => other.has(word)).length;
	return shared >= 2 && shared / Math.min(one.size, other.size) >= 0.6;
}

/** Whether `signal` is of the kind `pattern` stands for. Findings match by their words; a check and an undone file match exactly. */
export function matchesPattern(signal: LessonPattern, pattern: LessonPattern): boolean {
	if (signal.kind !== pattern.kind || (signal.sub ?? '') !== (pattern.sub ?? '')) {
		return false;
	}
	return signal.kind === 'finding' ? similarTitles(signal.title, pattern.title) : signal.title === pattern.title;
}

function groupId(pattern: LessonPattern): string {
	const title = pattern.kind === 'finding' ? [...titleWords(pattern.title)].sort().join('-') : pattern.title;
	let hash = 0x811c9dc5;
	for (const char of `${pattern.kind}\n${pattern.sub ?? ''}\n${title}`) {
		hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193);
	}
	return (hash >>> 0).toString(36);
}

/**
 * What a signal counts as coming from. A check's source is the agent and the
 * tree it ran on, and Verify runs again on each tree the agent leaves: one
 * agent failing a check and both retries is one agent that failed it, not
 * three occasions.
 */
function origin(signal: LessonSignal): string {
	return signal.kind === 'check' ? signal.source.replace(/:[^:]*$/, '') : signal.source;
}

/**
 * What has recurred in a repository: the signals put together by what they
 * are about, those the user said Never to left out, and only the groups that
 * came from `lessonThreshold` sources or more. The group seen last comes first.
 */
export function lessonGroups(file: Pick<LessonFile, 'signals' | 'never'>): LessonGroup[] {
	const groups: LessonSignal[][] = [];
	for (const signal of [...file.signals].sort((a, b) => a.at - b.at)) {
		if (file.never.some(pattern => matchesPattern(signal, pattern))) {
			continue;
		}
		const group = groups.find(members => matchesPattern(signal, members[0]));
		if (group) {
			group.push(signal);
		} else {
			groups.push([signal]);
		}
	}
	return groups
		.map((signals): LessonGroup => {
			const first = signals[0];
			return {
				id: groupId(first), kind: first.kind, title: first.title, signals,
				...first.sub ? { sub: first.sub } : {},
				count: new Set(signals.map(origin)).size,
				agents: [...new Set(signals.flatMap(signal => signal.agent ?? []))],
			};
		})
		.filter(group => group.count >= lessonThreshold)
		.sort((a, b) => b.signals[b.signals.length - 1].at - a.signals[a.signals.length - 1].at);
}

/** The file without `group`'s signals: after a save, the same thing counts from nothing again. */
export function withoutGroup(file: LessonFile, group: LessonGroup): LessonFile {
	const gone = new Set(group.signals);
	const pattern = group.signals[0];
	return { ...file, signals: file.signals.filter(signal => !gone.has(signal) && !matchesPattern(signal, pattern)) };
}

/** The file with `group` under Never: its signals go, and its like is not counted again. */
export function neverGroup(file: LessonFile, group: LessonGroup): LessonFile {
	const pattern: LessonPattern = { kind: group.kind, title: group.title, ...group.sub ? { sub: group.sub } : {} };
	return { ...withoutGroup(file, group), never: [...file.never, pattern] };
}
