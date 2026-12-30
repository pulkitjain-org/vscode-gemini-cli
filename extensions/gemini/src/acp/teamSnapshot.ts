/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** The sources of Home's team data that are one repository's; the others are the user's own, whichever folder is open. */
const repositorySources: readonly string[] = ['releases', 'quality', 'snyk'];

/**
 * `snapshot`, kept for the repository at `savedFor`, as a window on `repository` may show it:
 * without the repository's sources when they were read for another one, for none, or by a
 * version that did not say for which. The snapshot is shared by every window, so without this
 * a window shows another repository's Snyk result and release branches until its own arrive.
 */
export function snapshotFor<T extends object>(snapshot: T, savedFor: string | undefined, repository: string | undefined): T {
	if (repository !== undefined && savedFor === repository) {
		return snapshot;
	}
	return Object.fromEntries(Object.entries(snapshot).filter(([source]) => !repositorySources.includes(source))) as T;
}
