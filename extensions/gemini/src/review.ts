/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// A merge request's review once it is open, in a bundle of its own
// (dist/review.js, out/review.js): its page, its draft, the threads in the
// diffs and its reviewer. Loaded the first time a review opens
// (`extensionChunk`, src/host/lazyFeature.ts): most windows never open one.
//
// The reviews in progress (src/host/reviews.ts), the diffs' documents and the
// comment controller stay in the extension bundle: Home lists the reviews,
// and a reviewer agent only reads from the window's start. Like the other
// bundles loaded on first use, this one has its own copy of every module it
// imports, so a module that keeps state (the repository lock, the folder the
// bundles load from) must be the extension bundle's and comes in through
// `ReviewDeps`, never an import; test/perf/chunks.test.ts checks that.

export { localReviewStart, ReviewSession } from './host/reviewSession';
