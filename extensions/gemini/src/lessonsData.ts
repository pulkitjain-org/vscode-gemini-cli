/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Lessons' store and Home's rows of it, in a bundle of its own (dist/lessonsData.js,
// out/lessonsData.js), loaded with the first signal or the first card
// (`extensionChunk`, src/host/lazyFeature.ts). Home's second draw asks for the rows in
// every window that has a signal, while the agent is starting: from dist/pages.js that
// loaded every page's host for a few kilobytes of store and grouping. The Lessons page
// stays in dist/pages.js and is handed this store.

export { LessonsData } from './host/lessonsData';
