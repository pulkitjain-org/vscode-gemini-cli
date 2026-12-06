/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Ignore rules in .gitignore syntax, for `.geminiignore` and the
// `gemini.index.exclude` setting (git applies `.gitignore` itself, through
// `git ls-files`). A pattern with no slash but a trailing one matches a name
// at any depth; one with a slash is anchored to the folder; `*` stays within
// a path segment, `**` crosses them; `!` re-includes; the last match wins.
// As in git, nothing under an ignored folder can be re-included.
//
// A pattern is matched step by step over the set of places in the path it can
// have reached, never by a regular expression made from it: a repository's
// own ignore file can hold `a*a*a*a*a*a*a*a*b`, which makes a backtracking
// matcher take seconds on one long name. The work here is at most the
// pattern's length times the path's.

/** One step of a pattern. */
type Step =
	/** This character. */
	| { readonly kind: 'char'; readonly code: number }
	/** `?`: one character that is not a slash. */
	| { readonly kind: 'one' }
	/** `[a-z]`, `[!a]`: one character of the class. */
	| { readonly kind: 'class'; readonly of: RegExp }
	/** `*`: any run with no slash in it. */
	| { readonly kind: 'star' }
	/** `**`: any run. */
	| { readonly kind: 'globstar' }
	/** A globstar with its slash, and the start of a pattern for a name at any depth: nothing, or any run that ends with a slash. */
	| { readonly kind: 'folders' };

interface Rule {
	readonly steps: readonly Step[];
	/** The text of a pattern with no wildcard, which is compared as it is. */
	readonly literal: string | undefined;
	/** The characters every match ends with: most paths fail on them, before any step is taken. */
	readonly suffix: string;
	readonly anchored: boolean;
	readonly negated: boolean;
	readonly directoryOnly: boolean;
}

const slash = 47;

export class IgnoreRules {

	private readonly rules: readonly Rule[];

	constructor(patterns: readonly string[]) {
		this.rules = patterns.map(parseRule).filter((rule): rule is Rule => !!rule);
	}

	get empty(): boolean {
		return this.rules.length === 0;
	}

	/** Whether the folder-relative file `relative` (with `/` separators) is ignored. */
	ignores(relative: string): boolean {
		if (!this.rules.length) {
			return false;
		}
		const segments = relative.split('/');
		for (let i = 1; i < segments.length; i++) {
			if (this.matches(segments.slice(0, i).join('/'), true)) {
				return true;
			}
		}
		return this.matches(relative, false);
	}

	private matches(relative: string, directory: boolean): boolean {
		let ignored = false;
		for (const rule of this.rules) {
			if ((!rule.directoryOnly || directory) && ruleMatches(rule, relative)) {
				ignored = !rule.negated;
			}
		}
		return ignored;
	}
}

function ruleMatches(rule: Rule, relative: string): boolean {
	if (rule.literal !== undefined) {
		if (rule.anchored) {
			return relative === rule.literal;
		}
		const before = relative.length - rule.literal.length;
		return relative.endsWith(rule.literal) && (before === 0 || relative.charCodeAt(before - 1) === slash);
	}
	return relative.endsWith(rule.suffix) && stepsMatch(rule.steps, relative);
}

const whitespace = /\s/;

/** `line` without its trailing whitespace, except a space a backslash escapes. */
function withoutTrailingSpace(line: string): string {
	let end = line.length;
	while (end > 0 && whitespace.test(line[end - 1])) {
		end--;
	}
	if (end > 0 && end < line.length && line[end - 1] === '\\') {
		end++;
	}
	return line.slice(0, end);
}

function parseRule(line: string): Rule | undefined {
	let text = withoutTrailingSpace(line);
	if (!text || text.startsWith('#')) {
		return undefined;
	}
	const negated = text.startsWith('!');
	if (negated) {
		text = text.slice(1);
	}
	const directoryOnly = text.endsWith('/');
	if (directoryOnly) {
		text = text.slice(0, -1);
	}
	const anchored = text.includes('/');
	text = text.replace(/^\//, '');
	if (!text) {
		return undefined;
	}
	let steps: Step[];
	try {
		steps = globSteps(text);
	} catch {
		// Not a glob that makes sense (`[z-a]`): it matches its own text.
		steps = [];
		for (let i = 0; i < text.length; i++) {
			steps.push({ kind: 'char', code: text.charCodeAt(i) });
		}
	}
	let literal: string | undefined = '';
	let suffix = '';
	for (const step of steps) {
		if (step.kind === 'char') {
			suffix += String.fromCharCode(step.code);
			literal = literal === undefined ? undefined : literal + String.fromCharCode(step.code);
		} else {
			suffix = '';
			literal = undefined;
		}
	}
	if (literal === undefined && !anchored) {
		// A name at any depth: the pattern starts at the path's start or after any slash.
		steps.unshift({ kind: 'folders' });
	}
	return { steps, literal, suffix, anchored, negated, directoryOnly };
}

/** `**` segments kept in one pattern; more of them (each can try every position) count as `*`. */
const maxGlobstars = 2;

/** `source` with runs of `**` written once, since they say no more than one does. */
function withoutRepeatedGlobstars(source: string): string {
	const glob = source.replace(/\*{3,}/g, '**').replace(/(?:\*\*\/)+/g, '**/');
	let end = glob.length;
	while (end >= 6 && glob.startsWith('/**/**', end - 6)) {
		end -= 3;
	}
	return glob.slice(0, end);
}

/** The steps of a glob. Throws on a character class that is not one (`[z-a]`). */
function globSteps(source: string): Step[] {
	const glob = withoutRepeatedGlobstars(source);
	const steps: Step[] = [];
	let globstars = 0;
	for (let i = 0; i < glob.length; i++) {
		const char = glob[i];
		if (char === '*') {
			if (glob[i + 1] === '*' && globstars++ >= maxGlobstars) {
				steps.push({ kind: 'star' });
				i++;
			} else if (glob[i + 1] === '*') {
				const slashAfter = glob[i + 2] === '/';
				steps.push({ kind: slashAfter ? 'folders' : 'globstar' });
				i += slashAfter ? 2 : 1;
			} else {
				steps.push({ kind: 'star' });
			}
		} else if (char === '?') {
			steps.push({ kind: 'one' });
		} else if (char === '[') {
			const end = glob.indexOf(']', i + 1);
			if (end > i) {
				// One character against a class is the only thing a regular expression is asked here, which takes no searching.
				steps.push({ kind: 'class', of: new RegExp(`[${glob.slice(i + 1, end).replace(/^!/, '^').replace(/\\/g, '\\\\')}]`) });
				i = end;
			} else {
				steps.push({ kind: 'char', code: char.charCodeAt(0) });
			}
		} else if (char === '\\' && i + 1 < glob.length) {
			steps.push({ kind: 'char', code: glob.charCodeAt(++i) });
		} else {
			steps.push({ kind: 'char', code: char.charCodeAt(0) });
		}
	}
	return steps;
}

// Which places in the path the steps so far can have reached, and where the
// next step can reach from them. Both are empty between two matches.
let reached = new Uint8Array(256);
let reachable = new Uint8Array(256);

/** Whether `steps` match the whole of `text`. Each step looks once at each place the one before could reach, so nothing is tried twice. */
function stepsMatch(steps: readonly Step[], text: string): boolean {
	const length = text.length;
	if (reached.length <= length) {
		reached = new Uint8Array(length * 2 + 1);
		reachable = new Uint8Array(length * 2 + 1);
	}
	let from = reached;
	let to = reachable;
	// The first and last place set in `from`.
	let low = 0;
	let high = 0;
	from[0] = 1;
	for (const step of steps) {
		let first = -1;
		let last = -1;
		switch (step.kind) {
			case 'star': {
				let open = false;
				for (let at = low; at <= length; at++) {
					if (at <= high && from[at]) {
						from[at] = 0;
						open = true;
					} else if (at > high && !open) {
						break;
					}
					if (open) {
						to[at] = 1;
						first = first < 0 ? at : first;
						last = at;
						open = at < length && text.charCodeAt(at) !== slash;
					}
				}
				break;
			}
			case 'globstar':
				from.fill(0, low, high + 1);
				to.fill(1, low, length + 1);
				first = low;
				last = length;
				break;
			case 'folders': {
				let seen = false;
				for (let at = low; at <= length; at++) {
					const here = at <= high && from[at] === 1;
					if (here) {
						from[at] = 0;
					}
					if (here || (seen && text.charCodeAt(at - 1) === slash)) {
						to[at] = 1;
						first = first < 0 ? at : first;
						last = at;
					}
					seen = seen || here;
				}
				break;
			}
			default:
				for (let at = low; at <= high; at++) {
					if (!from[at]) {
						continue;
					}
					from[at] = 0;
					if (at < length && takes(step, text, at)) {
						to[at + 1] = 1;
						first = first < 0 ? at + 1 : first;
						last = at + 1;
					}
				}
		}
		if (first < 0) {
			return false;
		}
		[from, to] = [to, from];
		low = first;
		high = last;
	}
	const matched = from[length] === 1;
	from.fill(0, low, high + 1);
	return matched;
}

/** Whether a step that takes one character takes the one at `at`. */
function takes(step: Step, text: string, at: number): boolean {
	switch (step.kind) {
		case 'char': return text.charCodeAt(at) === step.code;
		case 'one': return text.charCodeAt(at) !== slash;
		case 'class': return step.of.test(text[at]);
		default: return false;
	}
}
