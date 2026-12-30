/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Performance budgets. Each check times the work GeminiCode does on the path a
// user waits on (a keystroke, a streamed chunk, switching agents) and fails
// when it is over budget, so a change that slows one down shows up in CI
// rather than in use. Budgets are well above what a laptop measures, so a slow
// CI runner stays green; what they catch is work growing with the transcript
// or the bundle growing by a library. The agent start, which runs the real CLI,
// is timed by scripts/perf-first-reply.mts.

// @vitest-environment happy-dom

import { existsSync, readdirSync, statSync } from 'node:fs';
import * as path from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { AgentClient, type AgentClientState } from '../../src/acp/agentClient';
import { AgentsModel, archiveAfterMs, isArchived, warmThreads } from '../../src/acp/agents';
import { wakeThreadLines, type ThreadInfo } from '../../src/acp/projectHub';
import { AgentRuntime } from '../../src/acp/agentRuntime';
import { AgentSidecar } from '../../src/acp/sidecar';
import { ChatTranscript, type TranscriptItem } from '../../src/acp/chatTranscript';
import { SessionUpdateAdapter } from '../../src/acp/sessionUpdates';
import { TextDeltas } from '../../src/acp/textDeltas';
import { matchCommands, mentionAt, slashQuery } from '../../webview-src/chatLogic';
import { scanStreaming } from '../../webview-src/streaming';
import { fakeAgentCommand, waitFor } from '../helpers';
import { page, sendToPage, showChatPage, startScript } from '../webview/pages';
import { limitMs, medianMs } from '../timing';

/**
 * Bundle size budgets in bytes, minified: every script in media/ and dist/ has one. KaTeX and the
 * highlighter load on demand and are not part of the chat view's first paint. Sizes in the comments
 * are as of the latest change to a budget.
 */
export const bundleBudgets: Readonly<Record<string, number>> = {
	// The chat view: about 238 KB, all GeminiCode's own code apart from the Markdown splitter it shares.
	// Writing the bundles as UTF-8 rather than escaping non-ASCII text took about 21 KB off; reactions,
	// the queue strip and the trace readout added most of what came after. The review fixes took it to about
	// 255 KB: notices with Retry and the stall notice, prefix approvals answered from the keyboard, trimmed tool
	// output, the mode, Build and Commit menus, the context breakdown and the @ picker's new groups. The project
	// settings panel moved to a chunk of its own (media/projectSettings.js), taking it to about 249 KB.
	// Named character references are decoded by the page itself (entitiesDom.ts), not by a 32 KB table: about 228 KB.
	'media/chat.js': 236_000,
	// Home's startup script, about 26 KB: Preview's renderer, the menus and the popups are files of their own.
	// The dashboard (cards, banners), the composer and the themed tooltips take most of it.
	'media/home.js': 30_000,
	// The Changes panel, about 12 KB; about 16.7 KB with Verify's card (the repository's checks on the agent's work), whose
	// words all come from the host.
	// Keeping keyboard focus across a redraw, moving it to the next hunk after Keep or Undo, and reusing unchanged cards: about 19.3 KB.
	'media/changes.js': 20_000,
	// The team flows, about 32 KB: Open Merge Request, Move Ticket and Log Time, Review and Checks, with the
	// review's comments, threads and suggested changes. Loaded only with a flow's page.
	// The select menu's headings and the options' tips added about 1 KB. A second reader's review (what a finding
	// rests on, Send to Agent and Dismiss, the files left unread) added about 0.9 KB.
	// Names for the tick boxes and fields, a long comment's Show more, a failed read of the threads with Retry, and reused cards: about 40.4 KB.
	'media/teamFlow.js': 41_500,
	// Settings, about 19.4 KB before 1.8; every contributed setting on the page, with its control, search and the side index, added about 7 KB.
	// The shared menu closing when the window loses focus or its button is redrawn: about 28.1 KB.
	// Subagents: their rows under Loads, with Approve and the reason a file is not loaded, added about 1.1 KB where
	// 0.4 KB was left: the budget went up by 1 KB for it.
	// The page's own names for settings and their menu (Copy Setting ID, Reset to Default), search over the sections
	// the page builds itself, the advanced settings behind a line per section, a field per property and a picker
	// where a text box took magic words, the note under a number that cannot be saved, and opening at a named
	// setting: about 35.3 KB. The budget went up by 6.5 KB for them.
	'media/settings.js': 36_000,
	// The Appearance page, about 2.6 KB: it was a script inside the page's own HTML, drawn again on every pick.
	'media/appearance.js': 3_000,
	// Connections, about 17.5 KB: the Jira sites after the first and Confluence's per-site Connect dialog added about 4 KB.
	// The themed tooltip module and keepFocus took it to about 20.7 KB.
	'media/connections.js': 21_500,
	// The Review Page for Confluence drafts, about 27 KB: the in-place editor, its floating toolbar, the marked changes
	// and the merge when the page changed meanwhile. The Markdown parser comes from draftMarkdown.js, loaded on open.
	// Keeping what Markdown can't write (mentions, macros, tables) with the agent's version beside it, checking pasted
	// attributes and normalizing for Confluence added about 6 KB.
	'media/confluenceReview.js': 29_000,
	// Plan Review's page, about 11 KB; its Markdown comes from draftMarkdown.js.
	'media/planReview.js': 14_000,
	// An agent's Files page: Recents, search and the folder tree, about 6 KB.
	'media/agentFiles.js': 7_000,
	// The audit log page, about 8 KB.
	// The Storage section (settingsStorage.ts, with its select menu) moved here from Agent Setup's Loads tab, about 7 KB.
	// The same menu change: about 18.6 KB.
	'media/auditLog.js': 19_000,
	// The Index page, about 19 KB: workspaces' indexes, attached docs, the Add Docs and Files Left Out popups,
	// with the shared select menu and tooltips.
	'media/indexPage.js': 22_000,
	// The rich Jira comment box, about 22.5 KB, loaded the first time a page opens one.
	// The themed Visible-to menu (menu.ts and selectMenu.ts) took it to about 31 KB.
	'media/commentBox.js': 32_000,
	// About 158 KB.
	'media/highlight.js': 180_000,
	// About 265 KB, loaded only when a reply has math.
	'media/katex.js': 290_000,
	// About 110 KB, loaded the first time a draft is shown as Markdown.
	// About 79 KB without the table of named character references.
	'media/draftMarkdown.js': 86_000,
	// Home's Show All list and Customize menu, loaded the first time either opens.
	'media/homePopups.js': 5_000,
	// Add Figma Design, about 11 KB with its copy of the link parser, loaded the first time a chat opens it from the + menu
	// or a design's chip.
	'media/figmaDesign.js': 13_000,
	// A project thread's card, with its try steps, ⋯ menu, Try chevron menu and first-try guide, about 7 KB, loaded the
	// first time a project chat shows a card. The Try chevron's menu (tryChoiceMenu.ts) added about 1 KB.
	'media/threadCard.js': 8_000,
	// Project settings, about 12 KB with their own copy of the settings logic, loaded the first time a project chat opens them.
	'media/projectSettings.js': 13_000,
	// The side question panel (/btw), about 4 KB, loaded the first time a side question is asked.
	'media/sideChat.js': 5_000,
	// An agent's Side Chat page: its thread, the Earlier list and the message box, about 7 KB; its Markdown comes from draftMarkdown.js.
	'media/sideChatPage.js': 8_000,
	// Debug mode's bar and its reproduce, verify, rounds and clean-up cards, about 5 KB, loaded the first time a chat enters Debug mode.
	'media/debugCard.js': 7_000,
	// Debug mode's Evidence page, about 11 KB: its table and filters, about 4 KB, and the themed select menus with the menu class.
	'media/evidence.js': 13_000,
	// The Lessons page, about 12 KB: the change, the evidence and the buttons, about 4 KB, and the themed select menu with the menu class.
	'media/lessons.js': 13_500,
	// Home's menus (+, folder, mode, From Your Tools, a row's "...", an agent card's Try chevron) with the menu class,
	// about 10 KB, loaded once Home has settled or on the first click on a menu's button. The Try chevron's menu added about 1 KB.
	'media/homeMenus.js': 11_000,
	// The Changes panel's Try chevron menu with the menu class, about 6 KB, loaded on the first click on the chevron.
	'media/changesMenu.js': 7_500,
	// The same menu change: about 7.2 KB.
	'media/connectionsMenu.js': 7_500,
	// The emoji picker, about 97 KB, loaded the first time a reaction button is hovered or focused: about 88 KB
	// of emoji data (1,923 emoji with their names and three search words each) and its own code.
	'media/emojiPicker.js': 105_000,
	// The extension host's bundle, about 1,061 KB: GeminiCode's own code, the ACP SDK and zod with its English
	// messages only (esbuild.mts). Project Helpers, Connections, the audit log, Run Benchmark and the trace
	// recorder moved to dist/pages.js and dist/onDemand.js, about 60 KB.
	// More than one Jira site (routing a ticket to its site, Home's tickets by site) and Confluence's connection
	// and agent tools' definitions added about 13 KB; Confluence's client, calls, drafts and Review Page are in dist/confluence.js.
	// The Index page moving to dist/pages.js took it from about 1,206 KB to about 1,187 KB. Side questions, the
	// language servers' tools and research added about 18 KB; the docs crawler moving to dist/onDemand.js took 9 KB off.
	// The ACP SDK and zod (about 250 KB) moved to dist/connection.js, loaded when the first agent process starts:
	// from about 1,212 KB to about 955 KB.
	// The 1.8 review: ask rules for every team write, network git commands and variable expansion in approvals, the Run
	// button's wrapper and download checks, the folder processes' restart handling and the restart hold, about 4 KB net
	// once the CLI installer moved to dist/onDemand.js.
	// The team flows (teamFlows.ts with checksBranch.ts and what only they use of teamFlowLogic.ts and releaseMerge.ts), about 45 KB,
	// moved to dist/onDemand.js, loaded with their first command: about 974 KB. The reviews in progress stay here.
	// Phase 1 of 2.0 brought it to 999 KB; Make It Yours (appearance.ts) moved to dist/pages.js, about 9 KB: about 991 KB.
	// An open merge request review (reviewSession.ts with what only it uses of reviewDraft.ts, teamFlowLogic.ts and
	// releaseMerge.ts), about 33 KB, moved to dist/review.js, loaded when the first review opens: about 962 KB, and the
	// budget came down with it.
	// Accept Test Changes and the tests a plan names (the two buttons on the checks' card, what a Plan mode turn is told,
	// and the record of what was accepted) added about 2 KB where 1 KB was left: the budget went up by 1 KB for them.
	// The 2.0 review's safety work added about 13 KB that every window needs before its first approval, session or
	// removal: reading a command as the shell does (sessionApprovals.ts), what always asks (permissions.ts), a contained
	// copy's settings put back (containment.ts), the counts and the git hardening every "does this copy hold work" check
	// shares (worktrees.ts), wider redaction (redact.ts), and the marks and sweeps that keep copies from being lost or
	// left (copyBusy.ts, setupLeftovers.ts, verifyScratch.ts). The contained agent's turn guard (gitGuard.ts, about 5 KB
	// with its messages) went to dist/onDemand.js. The budget went up by 14 KB for the rest.
	// How a side question is answered moved to dist/onDemand.js, about 2.3 KB: about 987.6 KB.
	// Sandboxed mode (its entries in the mode picker, its policy file and settings, the switch into and out of it and
	// its notices) added about 3.6 KB where 2.4 KB was left: the budget went up by 2 KB for it.
	// Resume at Reset: the wait itself loads from dist/onDemand.js; what stays here (the notice's two buttons and its
	// note in the transcript, the agent's waiting state for the Agents pane and Home) added about 2 KB where 0.8 KB was
	// left: the budget went up by 2 KB for it.
	// Lessons: its store, its counting, its card's rows and its page load from dist/pages.js; what stays here (the
	// calls that record a signal, the undo event, the card's place on Home and the commands' stand-ins) added about
	// 2 KB where 0.8 KB was left: the budget went up by 2 KB for it.
	// Subagents: reading and listing them loads from dist/pages.js and dist/onDemand.js; what stays here (the CLI's
	// record of approved files, dropped with a removed worktree, the check for an agents folder, and the @ menu's
	// rows and strings) added about 2 KB where 0.8 KB was left: the budget went up by 2 KB for it.
	// The search popup's chats and agents: the search loads from dist/onDemand.js; what stays here (the two commands,
	// what the search asks of the pane, and the chat told which message to show) added about 0.9 KB where 0.1 KB was left: the budget
	// went up by 1 KB for it.
	// The review of 2.0's safety and lost-work fixes: asking about a change to the repository's hooks between turns, the
	// CLI's own .env put back in a contained copy, a session refused where its sandbox cannot be had, the composer's
	// draft kept across agents, new files told from empty ones, and the warnings before work would go, added about
	// 6.1 KB where under 0.1 KB was left: the budget went up by 7 KB for them.
	// The review's reliability fixes: a mark of the CLI versions a live window runs and one launch for the shared and
	// a folder's own process (1.6 KB), one row redrawn where every row was (0.7 KB), git's time limit, the lesson
	// store's duplicates and other windows' writes, and smaller ones, added about 4.6 KB where 1 KB was left: the
	// budget went up by 5 KB for them.
	'dist/extension.js': 1_011_000,
	// The agent's connection with the ACP SDK and zod (English messages only), and the benchmark's own ACP client,
	// about 254 KB (src/connection.ts), loaded when the first agent process starts, seconds after activation.
	// ACP SDK 2.7.0 took it to about 154 KB.
	'dist/connection.js': 170_000,
	// Project Helpers and Connections, about 96 KB, loaded the first time one is opened (src/pages.ts): their own code
	// and their copy of jsonc-parser (about 17 KB), which edits the Gemini CLI's settings files keeping their comments.
	// Project Helpers' Storage section, with the storage measuring and Clean Up's list, is about 9 KB of it.
	// Adding and removing Jira sites and turning Confluence on for one (siteConnections.ts) added about 8 KB to Connections.
	// Plan Review's host side (planReviewPage.ts, planReview.ts, planReviewStore.ts), about 13 KB, loaded the first time a plan is reviewed.
	// The team flows' page (teamFlowPanel.ts: Log Time, Move, Open Merge Request, Run Checks, a merge request review), about 9 KB,
	// moved here from dist/extension.js and loaded with the first flow opened.
	// An agent's Files page (agentFilesPage.ts, agentFiles.ts), about 7 KB, loaded the first time one opens.
	// Sync Design System on Figma's row in Connections added about 0.4 KB. The Index page with its docs suggestions
	// (indexPage.ts, docs/suggest.ts), about 21 KB, moved here from dist/extension.js.
	// The Storage section's host (storageSection.ts) moved to dist/onDemand.js with the audit page, about 10 KB.
	// 1.8's Settings page, every contributed setting with its control and the model that reads them (settingsModel.ts),
	// took it to about 160.3 KB. The team tools' table (teamTools.ts), about 9 KB, which only its server's name was
	// needed from, is left out: about 153 KB. Make It Yours (appearance.ts), about 10 KB, moved here from
	// dist/extension.js, which was at its budget: about 165 KB.
	// An agent's Side Chat page (sideChatPage.ts, sideChats.ts), about 7 KB with its strings, loaded the first time one
	// opens: about 177 KB. The budget went up by 7 KB for it.
	// Lessons (lessonsPage.ts, lessonsData.ts, lessons.ts, lessonGroups.ts, lessonStore.ts), about 16 KB with its
	// strings: the store, what recurred, Home's rows, the draft's request and the page's host: about 193 KB. The
	// budget went up by 16 KB for it.
	// Subagents on the Settings page (subagents.ts, and settingsPage.ts' list, New Subagent, switch and Approve),
	// about 8 KB with its strings where 1.5 KB was left: about 201.5 KB. The budget went up by 7 KB for it.
	// Lessons' store and Home's rows of it moved to dist/lessonsData.js, about 4.5 KB: about 198.5 KB, and the budget
	// came down by 2.5 KB.
	// A written name and control for each setting, and the Settings page's menus and confirmations, less the
	// Appearance page's own styles and script (now media/appearance.css and media/appearance.js): about 200.3 KB.
	// The budget went up by 1.5 KB for them.
	'dist/pages.js': 201_000,
	// Lessons' store, what recurred and Home's rows of it, about 7.7 KB (src/lessonsData.ts), loaded with the first
	// signal or the first card: Home's second draw asks for the rows in every window that has a signal, and from
	// dist/pages.js that loaded about 200 KB while the agent was starting.
	'dist/lessonsData.js': 8_500,
	// Confluence, about 27 KB, loaded the first time an agent or a page uses it (src/confluence.ts): its client, the
	// agents' calls, the drafts and the Review Page's host, with publishing only the changes kept (draftReview.ts,
	// blockMerge.ts) and the page's localized strings.
	'dist/confluence.js': 29_000,
	// Debug mode, about 115 KB, loaded the first time one of its commands runs or a start finds a Debug mode that did not end
	// (src/debug.ts): the debugger bridge and its logic, marked lines, one agent's Debug mode with its record, the endpoint,
	// the picked log file, the Evidence page's host, and the geminicode-debug server's tools; its own copies of the pure
	// modules they share with the extension. Only its commands and route (debugEntry.ts, under 1 KB) are in dist/extension.js.
	'dist/debug.js': 125_000,
	// The audit log, Run Benchmark and the trace recorder, about 31 KB, loaded the first time
	// one of their commands runs (src/onDemand.ts). Finding or cloning a merge request's repository (reviewClone.ts,
	// cloneSearch.ts) moved here from dist/extension.js: about 44 KB. Merge Back and Try in Workspace (agentMerge.ts,
	// agentTries.ts, worktreeApply.ts), a project chat's strings (projectStrings.ts) and Figma's client (figma.ts),
	// about 44 KB, loaded the first time an agent's work is tried or merged, a project chat opens, or Figma is checked.
	// Check Agent with the CLI contract it reads (checkAgent.ts, cli/contract.ts), about 5 KB, moved here from
	// dist/extension.js, and rebuilding a plan the CLI deleted (sessionReplay.ts), about 1 KB. Try in Workspace's batched git reads,
	// links, line endings and per-agent action queue (worktreeApply.ts, tryState.ts) added about 14 KB.
	// Sync Design System and the design system's reads for Figma (designSystemSync.ts, designSystem.ts, designTokens.ts)
	// added about 9 KB; the pilot's export, removed, had been about 3 KB. The language servers' adapter for agents'
	// index tools (editorToolsHost.ts), about 4 KB, loaded the first time an agent asks one. The research engine
	// (research.ts), about 9 KB, loaded with the first side question that reads the code. The docs crawler (docs/crawler.ts), about 9 KB,
	// moved here from dist/extension.js and loaded with the first docs fetch.
	// The CLI installer with its streamed download and tar reader (cliInstall.ts), about 9 KB, moved here from
	// dist/extension.js: it runs only when a copy is installed. What Clean Up may offer of the agents' folders, with the
	// folders a removal left behind (worktreeCleanup.ts), about 4.5 KB, moved here from dist/extension.js.
	// The team flows, about 53 KB with their own copies of the GitLab and Jira helpers they call, moved here from
	// dist/extension.js: about 237 KB. Verify (agentVerify.ts, verifyRun.ts, verify.ts and the output tail they share with
	// Run), about 11 KB, loads with the first run of a repository's checks: about 248 KB.
	// At 255,998 of 256,000 bytes, with nothing in it by accident, it was split: previewing, merging and checking an
	// agent's work moved to dist/agentWork.js, which left about 192 KB, and the budget came down with it.
	// The 2.0 review: the contained agent's turn guard (containedGuard.ts, gitGuard.ts), about 5.8 KB, loads here with the
	// first contained agent; Clean Up's second reading and the other windows' in-use marks, the checks' detached checkout
	// and this bundle's copy of the git helpers they use added about 5.8 KB more. The budget went up by 8 KB for them.
	// The merge request panel moved here from the extension's own bundle, about 8 KB: about 224 KB.
	// How a side question is answered (chat/sideAnswer.ts with sideChat.ts' prompt and the workers' progress lines), about
	// 4 KB, moved here from the extension's own bundle, which was 105 bytes from its budget, and loads with the first
	// side question: about 231 KB. The budget went up by 4 KB for it.
	// Resume at Reset (chatResume.ts, quotaResume.ts and this bundle's copy of the failed turn's notices) added about
	// 4 KB where 1.1 KB was left: the budget went up by 4 KB for it.
	// Subagents for the chat's @ menu and a message that names one (subagents.ts), loaded where there is an agents
	// folder, and the names the tool policy may allow (the CLI's tool names, kept out of the startup bundle), added
	// about 5.3 KB where 1.1 KB was left: the budget went up by 5 KB for it.
	// The search popup's rows (chatSearch.ts, searchEverything.ts and universalSearch.ts) added about 4.2 KB where 0.9 KB was left: the budget
	// went up by 4 KB for it.
	// The same review (a fork's merge request refused or fetched by its own ref, Move Ticket's defaults written where
	// they were read, commit ids checked) added about 1.9 KB where 0.1 KB was left: the budget went up by 2 KB for it.
	// The review's reliability fixes (searches sharing their reads and released when idle, Resume at Reset waiting for
	// a busy chat, drafts with a time limit, redirects keeping their Range) added about 2.2 KB where 0.2 KB was left:
	// the budget went up by 2.5 KB for them.
	'dist/onDemand.js': 249_500,
	// An agent's finished work, about 72 KB, loaded the first time it is previewed, taken, merged or checked
	// (src/agentWork.ts): agentTries.ts, agentMerge.ts and agentVerify.ts with worktreeApply.ts, tryState.ts, verifyRun.ts
	// and its own copies of the git helpers they share with dist/onDemand.js, about 15 KB. It moved out of
	// dist/onDemand.js, which was at its budget; what Phase 1 and Runs add to an agent's work lands here.
	// Removing an agent (agentRemoval.ts: Remove's dialogs, a project's threads, a workspace's row), about 7.5 KB, moved here from
	// dist/extension.js, which had 1.5 KB left; ending a session, which every closed tab does, stayed there (agentStop.ts).
	// Runs (agentRun.ts, agentRunView.ts, run.ts) added about 9 KB: about 99 KB, and the budget went up by 6 KB for them.
	// Accept Test Changes and the tests a plan names (agentVerify.ts, verifyRun.ts, the Run's card and report) added about
	// 3.3 KB where 0.7 KB was left: the budget went up by 3 KB for them.
	// What removing an agent now takes along (the tests approved for a branch that stays, and the last contained
	// copy's line of info/exclude) added about 0.7 KB where 0.1 KB was left: the budget went up by 1 KB for it.
	// The 2.0 review: the sandbox the checks run in for a contained agent (checkSandbox.ts), committing a copy before its
	// branch is kept and the one path every removal ends in (agentRemoval.ts), and this bundle's copy of the git helpers
	// added about 5.3 KB where 0.4 KB was left: the budget went up by 6 KB for them.
	// Subagents: carrying the workspace's approved files to an agent's worktree when its session opens
	// (subagentFiles.ts) added about 1.6 KB where 0.6 KB was left: the budget went up by 1 KB for it.
	// The same review (submodules reported as not applied, git run with the hardened environment, commits off the
	// copy's branch counted) added about 1.1 KB where under 0.1 KB was left: the budget went up by 1.5 KB for it.
	// The review's reliability fixes (git's time limit and one status read per copy, in this bundle's copy of the git
	// helpers) added about 0.7 KB where 0.4 KB was left: the budget went up by 0.5 KB for them.
	'dist/agentWork.js': 115_000,
	// A merge request's review once it is open, about 50 KB, loaded when the first one opens (src/review.ts):
	// reviewSession.ts with the draft's logic, the reviewer's prompts and its own copies of the git helpers. It moved
	// out of dist/extension.js, which was within 6 KB of its budget; what review both ways (Phase 2) adds lands here.
	// Lessons: telling the store which findings the user turned down as a reading ends added about 0.3 KB where
	// 0.1 KB was left: the budget went up by 0.5 KB for it.
	// The same review (a fork's head fetched by the request's ref, commit ids checked before git reads them) added
	// about 0.35 KB where 0.3 KB was left: the budget went up by 0.5 KB for it.
	// The review's reliability fixes (Post's warnings shown, git's time limit) added about 0.7 KB where 0.4 KB was
	// left: the budget went up by 0.5 KB for them.
	'dist/review.js': 73_500,
	// The indexer process, about 66 KB: parsing, SQLite queries and docs conversion, forked on first use, never
	// loaded in the extension host.
	'dist/indexer.js': 120_000,
};

describe('bundle size', () => {
	const root = path.join(__dirname, '..', '..');
	// Locally a bundle that is not built is skipped; CI builds them all first (gemini-ci.yml), so there a missing one fails.
	const ci = !!process.env.CI;
	for (const [file, budget] of Object.entries(bundleBudgets)) {
		const full = path.join(root, file);
		it.skipIf(!ci && !existsSync(full))(`${file} is within ${budget / 1000} KB`, () => {
			expect(existsSync(full), `${file} is not built: run node esbuild.mts and node esbuild.webview.mts`).toBe(true);
			expect(statSync(full).size).toBeLessThanOrEqual(budget);
		});
	}

	it.skipIf(!ci && !['media', 'dist'].every(dir => existsSync(path.join(root, dir))))('has a budget for every script in media/ and dist/', () => {
		const built = ['media', 'dist'].flatMap(dir => existsSync(path.join(root, dir)) ? readdirSync(path.join(root, dir)).filter(name => name.endsWith('.js')).map(name => `${dir}/${name}`) : []);
		expect(built.filter(file => !Object.hasOwn(bundleBudgets, file))).toEqual([]);
	});
});

describe('a project with 500 threads', () => {
	// A project used for a long time: 500 threads, all but 20 merged, most of those long ago.
	let now = 1_000;
	const model = new AgentsModel(undefined, () => now);
	const workspace = model.addWorkspace('/work/shop').id;
	model.addAgent(workspace, 'Shop', undefined, 'c', { role: 'coordinator' });
	const threads: ThreadInfo[] = [];
	for (let i = 0; i < 500; i++) {
		now += 60 * 60 * 1000;
		const id = model.addAgent(workspace, `Thread ${i} with a title of usual length`, { folder: `/w/t${i}`, cwd: `/w/t${i}`, branch: `gemini/thread-${i}`, base: 'main' }, `t${i}`, { role: 'thread', coordinator: 'c', byCoordinator: true }).id;
		model.recordPrompt(id, 'Do the work');
		model.setChanges(id, { files: 3, added: 40, removed: 12 });
		if (i < 480) {
			model.setThreadResolved(id, true);
		}
		threads.push({ id, title: `Thread ${i}`, state: 'done', byCoordinator: true, ...(i < 480 ? { resolved: true } : {}) });
	}
	now += archiveAfterMs;

	it('opens it starting only a few threads, and lists the rest quickly', () => {
		expect(warmThreads(model.threadsOf('c'))).toHaveLength(6);
		const ms = medianMs(51, () => {
			const all = model.threadsOf('c');
			warmThreads(all);
			all.filter(record => !isArchived(record, now));
		});
		expect(ms).toBeLessThan(limitMs(5));
	});

	it('keeps the coordinator\'s wake short', () => {
		const lines = wakeThreadLines(threads);
		expect(lines.length).toBeLessThanOrEqual(20 + 10 + 1);
		expect(medianMs(51, () => wakeThreadLines(threads))).toBeLessThan(limitMs(2));
	});

	it('saves the agent list quickly', () => {
		const json = JSON.stringify(model.snapshot());
		expect(json.length).toBeLessThan(250_000);
		expect(medianMs(21, () => {
			model.recordPrompt('t499', 'One more note');
			JSON.stringify(model.snapshot());
		})).toBeLessThan(limitMs(10));
	});
});

describe('keystroke', () => {
	it('matches "/" commands and "@" mentions in well under a frame', () => {
		const commands = Array.from({ length: 600 }, (_, i) => ({ name: `command-${i}-${i % 7 ? 'review' : 'deploy'}` }));
		const text = 'Please look at this file and then '.repeat(40) + '/rev';
		const ms = medianMs(201, () => {
			slashQuery(text, text.length, text.length);
			mentionAt(text, text.length, text.length);
			matchCommands(commands, 'rev');
		});
		expect(ms).toBeLessThan(limitMs(2));
	});
});

describe('streaming', () => {
	it('handles a chunk of a long reply without redoing the whole reply', () => {
		const transcript = new ChatTranscript(() => 0);
		const adapter = new SessionUpdateAdapter();
		const deltas = new TextDeltas();
		transcript.addPrompt('Explain the code');
		const paragraph = 'Some words in a paragraph of the reply, with `code` and **bold**. '.repeat(4) + '\n\n';
		// Grow the reply to about 60 KB first, then time single chunks.
		for (let i = 0; i < 200; i++) {
			transcript.apply(adapter.adapt({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: paragraph } }));
		}
		deltas.reset(transcript.items);
		const reply = () => transcript.items[transcript.items.length - 1] as Extract<TranscriptItem, { kind: 'user' | 'agent' | 'thought' }>;
		let scanned = scanStreaming(reply().text);
		const ms = medianMs(201, () => {
			transcript.apply(adapter.adapt({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'one more chunk ' } }));
			deltas.toUpdates([reply()]);
			scanned = scanStreaming(reply().text, scanned.stableEnd);
		});
		expect(ms).toBeLessThan(limitMs(2));
	});
});

/** The chat's real page under happy-dom, started once for the tests that time the view. */
let chatPageShown: Promise<void> | undefined;
function chatPage(): Promise<void> {
	return chatPageShown ??= (async () => {
		await showChatPage();
		await startScript('chat');
	})();
}

describe('agent switch', () => {
	it('snapshots a long transcript for the view quickly', () => {
		const transcript = new ChatTranscript(() => 0);
		const adapter = new SessionUpdateAdapter();
		for (let turn = 0; turn < 150; turn++) {
			transcript.addPrompt(`Question ${turn}`);
			transcript.apply(adapter.adapt({ sessionUpdate: 'tool_call', toolCallId: `t${turn}`, title: 'Read file', kind: 'read', status: 'completed' }));
			transcript.apply(adapter.adapt({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'An answer of moderate length. '.repeat(40) } }));
		}
		const deltas = new TextDeltas();
		const ms = medianMs(51, () => {
			deltas.reset(transcript.items);
			JSON.stringify(transcript.items);
		});
		expect(ms).toBeLessThan(limitMs(25));
	});

	it('opens a 300-turn chat in the view drawing only its latest items', async () => {
		// The chat's real page under happy-dom: the view draws the latest 60 items and a slot per older turn
		// (webview-src/virtualBlocks.ts), so opening costs the same however long the chat is. Before the slots,
		// the view drew 30 items at once (about 12 ms here) and the other 1,170 in idle time, about 490 ms more.
		await chatPage();
		const items: TranscriptItem[] = [];
		for (let turn = 0; turn < 300; turn++) {
			items.push({ id: `u${turn}`, kind: 'user', text: `Question ${turn}` });
			items.push({ id: `t${turn}`, kind: 'toolCall', title: 'Read file', toolKind: 'read', status: 'completed', locations: [], details: [] });
			items.push({ id: `a${turn}`, kind: 'agent', text: 'An answer of moderate length, with `code` and **bold**. '.repeat(40) });
			items.push({ id: `e${turn}`, kind: 'turnEnd', durationMs: 4000 });
		}
		const transcript = page.document.getElementById('transcript')!;
		const reset = () => sendToPage({ type: 'reset', items, busy: false, status: { phase: 'ready', text: '' }, settings: {} });
		// Drawing the latest 60 items: about 30 ms on a laptop and about 112 ms on CI's runner, with happy-dom's DOM. The count
		// below is what holds the view to its latest items on any machine; the time catches only a return to drawing all 1,200.
		const ms = medianMs(11, reset);
		expect(ms).toBeLessThan(300);
		const drawn = [...transcript.children].filter(child => !child.classList.contains('turn-slot'));
		expect(drawn.length).toBeLessThanOrEqual(80);
		expect(transcript.querySelectorAll('.turn-slot').length).toBe(285);
	});
});

describe('streaming in the view', () => {
	// The chat's real page under happy-dom. A reply's unfinished tail is drawn whole on each
	// update, so a tail with no blank line in it costs more with every row: 400 rows drawn 400 times is 80,000 rows
	// drawn. The view spaces its draws by what the last one cost (webview-src/streamingReply.ts, `renderGap`), so the
	// whole stream costs a few draws however many updates carry it.
	const stream = async (id: string, head: string, row: (i: number) => string) => {
		sendToPage({ type: 'reset', items: [{ id: `u-${id}`, kind: 'user', text: 'Go' }, { id, kind: 'agent', text: head }], busy: true, status: { phase: 'ready', text: '' }, settings: {} });
		const started = performance.now();
		for (let i = 0; i < 400; i++) {
			sendToPage({ type: 'items', items: [{ kind: 'append', id, append: row(i) }] });
		}
		const ms = performance.now() - started;
		// The draw the view put off comes within its longest wait.
		await new Promise(resolve => setTimeout(resolve, 1_100));
		return ms;
	};
	const transcript = () => page.document.getElementById('transcript')!;
	beforeAll(() => chatPage());

	it('streams a 400-row table without drawing it 400 times', async () => {
		const ms = await stream('table', '| File | Lines | Note |\n| --- | --- | --- |\n', i => `| src/module${i}.ts | ${i * 3} | Changed in step ${i}, with \`code\` |\n`);
		expect(transcript().querySelectorAll('tbody tr').length).toBe(400);
		expect(ms).toBeLessThan(limitMs(1_500));
	});

	it('streams a 400-item list without drawing it 400 times', async () => {
		const ms = await stream('list', 'The steps:\n', i => `- Step ${i}: update **module${i}** and its \`test\`\n`);
		expect(transcript().querySelectorAll('li').length).toBe(400);
		expect(ms).toBeLessThan(limitMs(1_500));
	});

	it('streams a 400-line code block by adding its lines', async () => {
		const ms = await stream('fence', '```ts\n', i => `export const value${i} = compute(${i}, 'argument');\n`);
		expect(transcript().querySelector('pre code')!.textContent!.split('\n').length).toBe(401);
		expect(ms).toBeLessThan(limitMs(500));
	});
});

describe('enter to send', () => {
	let sidecar: AgentSidecar | undefined;
	let runtime: AgentRuntime | undefined;
	let client: AgentClient | undefined;
	afterEach(() => {
		client?.dispose();
		runtime?.dispose();
		sidecar?.dispose();
	});

	it('gets a prompt to the agent and its first chunk back with little overhead', async () => {
		const chunk = { step: 'update' as const, update: { sessionUpdate: 'agent_message_chunk' as const, content: { type: 'text' as const, text: 'ok' } } };
		sidecar = new AgentSidecar({ command: () => fakeAgentCommand({ turns: Array.from({ length: 12 }, () => [chunk]) }), cwd: undefined, restartDelaysMs: [] });
		runtime = new AgentRuntime(sidecar, {});
		client = new AgentClient(runtime, { cwd: process.cwd(), requestPermission: async () => ({ outcome: { outcome: 'cancelled' } }) });
		const ready = waitFor<AgentClientState>(client.onDidChangeState, s => s.kind === 'ready');
		sidecar.start();
		await ready;
		const times: number[] = [];
		for (let i = 0; i < 11; i++) {
			const start = performance.now();
			const first = waitFor(client.onDidReceiveEvent, e => e.kind === 'text');
			const turn = client.prompt(`prompt ${i}`);
			await first;
			times.push(performance.now() - start);
			await turn;
		}
		// The fake agent answers at once, so this is GeminiCode's own overhead plus one round trip over stdio.
		expect(times.sort((a, b) => a - b)[5]).toBeLessThan(limitMs(30));
	});
});
