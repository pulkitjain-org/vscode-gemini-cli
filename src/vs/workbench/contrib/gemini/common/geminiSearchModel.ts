/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// GEMINI-FORK: what the search popup (electron-browser/geminiSearch.ts) lists
// for the rows the Gemini extension found: its sections, which row the arrow
// keys take, and where a query's words are in a row.

/** A row the extension found: `label` is what the query's words are marked in, `open` what it hands back to open it. */
export interface GeminiSearchHit {
	readonly label: string;
	readonly detail: string;
	readonly open: unknown;
}

export type GeminiSearchKind = 'agents' | 'chats' | 'files';
export type GeminiSearchScope = 'all' | GeminiSearchKind;

/** The extension's answer to `_gemini.search`. */
export interface GeminiSearchResults {
	/** The phrase, then its words, as they were looked for. */
	readonly terms: readonly string[];
	readonly agents: readonly GeminiSearchHit[];
	readonly chats: readonly GeminiSearchHit[];
	readonly files: readonly GeminiSearchHit[];
	/** How many there are of each; the lists hold the first of them. */
	readonly totals: { readonly [kind in GeminiSearchKind]: number };
}

export type GeminiSearchRow =
	| { readonly type: 'heading'; readonly kind: GeminiSearchKind }
	| { readonly type: 'hit'; readonly kind: GeminiSearchKind; readonly hit: GeminiSearchHit }
	/** The rest of a section: choosing it shows that kind alone. */
	| { readonly type: 'more'; readonly kind: GeminiSearchKind; readonly count: number };

/** The sections in the order they are listed, and how many rows of each All shows. */
export const geminiSearchKinds: readonly GeminiSearchKind[] = ['agents', 'chats', 'files'];
const shownInAll: { readonly [kind in GeminiSearchKind]: number } = { agents: 3, chats: 5, files: 5 };

/** The popup's rows: under All a few of each kind, each under its heading with a row for the rest; under one kind, all the extension sent. */
export function geminiSearchRows(results: GeminiSearchResults, scope: GeminiSearchScope): GeminiSearchRow[] {
	const rows: GeminiSearchRow[] = [];
	for (const kind of geminiSearchKinds) {
		const hits = results[kind];
		if (!hits.length || (scope !== 'all' && scope !== kind)) {
			continue;
		}
		const shown = scope === 'all' ? hits.slice(0, shownInAll[kind]) : hits;
		if (scope === 'all') {
			rows.push({ type: 'heading', kind });
		}
		rows.push(...shown.map(hit => ({ type: 'hit' as const, kind, hit })));
		const rest = Math.max(results.totals[kind], hits.length) - shown.length;
		if (rest > 0 && scope === 'all') {
			rows.push({ type: 'more', kind, count: rest });
		}
	}
	return rows;
}

/** The row `delta` rows from `current` that can be chosen, around the ends; -1 when none can. */
export function geminiSearchMove(rows: readonly GeminiSearchRow[], current: number, delta: 1 | -1): number {
	for (let step = 1; step <= rows.length; step++) {
		const index = (((current + delta * step) % rows.length) + rows.length) % rows.length;
		if (rows[index].type !== 'heading') {
			return index;
		}
	}
	return -1;
}

/** The scope `delta` chips along, around the ends, past the kinds with nothing found. */
export function geminiSearchNextScope(results: GeminiSearchResults | undefined, scope: GeminiSearchScope, delta: 1 | -1): GeminiSearchScope {
	const scopes: GeminiSearchScope[] = ['all', ...geminiSearchKinds.filter(kind => results?.[kind].length)];
	const at = Math.max(0, scopes.indexOf(scope));
	return scopes[(at + delta + scopes.length) % scopes.length];
}

/**
 * `label` in pieces, the query's words apart from the rest: the whole phrase
 * wherever it is, ignoring case and with any run of spaces between its
 * words; when it is nowhere, each of its words.
 */
export function geminiSearchLabelParts(label: string, terms: readonly string[]): { readonly text: string; readonly match: boolean }[] {
	const escape = (term: string) => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	const [phrase, ...words] = terms.filter(Boolean);
	const patterns = phrase ? [new RegExp(escape(phrase).replace(/ /g, '\\s+'), 'giu'), ...(words.length ? [new RegExp(words.map(escape).join('|'), 'giu')] : [])] : [];
	for (const pattern of patterns) {
		const parts: { text: string; match: boolean }[] = [];
		let at = 0;
		for (const found of label.matchAll(pattern)) {
			if (!found[0]) {
				continue;
			}
			if (found.index > at) {
				parts.push({ text: label.slice(at, found.index), match: false });
			}
			parts.push({ text: found[0], match: true });
			at = found.index + found[0].length;
		}
		if (parts.length) {
			if (at < label.length) {
				parts.push({ text: label.slice(at), match: false });
			}
			return parts;
		}
	}
	return label ? [{ text: label, match: false }] : [];
}
