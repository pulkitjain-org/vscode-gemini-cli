/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { describe, expect, it } from 'vitest';
import { snapshotFor } from '../../src/acp/teamSnapshot';

describe('snapshotFor', () => {
	it('keeps a repository\'s sources only for the repository they were read for', () => {
		const saved = { tickets: { at: 1 }, reviews: { at: 2 }, mine: { at: 3 }, releases: { at: 4 }, quality: { at: 5 }, snyk: { at: 6 } };
		const own = { tickets: { at: 1 }, reviews: { at: 2 }, mine: { at: 3 } };
		expect({
			same: snapshotFor(saved, '/work/checkout', '/work/checkout'),
			other: snapshotFor(saved, '/work/checkout', '/work/billing'),
			// Saved by a version that did not say for which repository, and a window with no folder.
			unknown: snapshotFor(saved, undefined, '/work/checkout'),
			noFolder: snapshotFor(saved, undefined, undefined),
		}).toEqual({ same: saved, other: own, unknown: own, noFolder: own });
	});
});
