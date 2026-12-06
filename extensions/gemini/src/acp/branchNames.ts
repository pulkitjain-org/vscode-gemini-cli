/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Branch names for Create Branch & Commit.

/** A branch name such as "gemini/fix-login-redirect" from an agent's title; `prefix` replaces "gemini/". */
export function branchNameFrom(title: string, prefix = 'gemini/'): string {
	const slug = title.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
	return `${prefix}${slug || 'changes'}`;
}

/** The common rules of `git check-ref-format --branch`. */
export function isValidBranchName(name: string): boolean {
	return !!name && !name.startsWith('-') && !name.startsWith('/') && !name.endsWith('/') && !name.endsWith('.') && !name.endsWith('.lock')
		&& !name.includes('..') && !name.includes('//') && !name.includes('@{') && name !== '@'
		&& !/[\x00-\x20~^:?*[\\\x7f]/.test(name) && !name.split('/').some(part => part.startsWith('.'));
}

/**
 * Whether `name` can be the branch of an agent's own copy: a valid name that is not one of
 * GeminiCode's own `review/` branches, which it makes for a merge request's review and resets
 * to the request's branch each time.
 */
export function isAgentBranchName(name: string): boolean {
	return isValidBranchName(name) && !/^review\//i.test(name);
}
