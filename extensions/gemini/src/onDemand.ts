/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Tools used rarely and never on a path anyone waits on, in a bundle of their
// own (dist/onDemand.js, out/onDemand.js), loaded the first time one of their
// commands runs (`LazyFeature`, src/host/lazyFeature.ts).
//
// This bundle has its own copy of every module it imports. A module that
// keeps state (configuration.ts, modelPreference.ts, traceCommand.ts'
// recording) must be the extension bundle's, so what these
// tools need of it comes in through their constructors, never an import;
// test/perf/chunks.test.ts checks that. Check Agent is here too, with the CLI
// contract it reads, and rebuilding a plan the CLI deleted (sessionReplay.ts).
// Previewing, merging and checking an agent's work are in a bundle of their
// own (src/agentWork.ts).

export { AuditPage } from './host/auditPage';
export { BenchmarkCommand } from './host/benchmarkCommand';
export { checkAgent } from './host/checkAgent';
export { DesignSystemSync } from './host/designSystemSync';
export { EditorToolsHost } from './host/editorToolsHost';
export { ResearchRun } from './acp/research';
// How a side question is answered, for /btw's panel and the Side Chat page: loaded with the first one.
export { sideAnswer } from './host/chat/sideAnswer';
export { crawl } from './acp/docs/crawler';
export { designSystemNoteFor } from './acp/designSystem';
export { figmaDesignSystem } from './acp/designTokens';
export { TraceRecorder } from './host/traceRecorder';
// The team flows: starting on a ticket, opening and merging a merge request, moving a ticket, the checks and a review's start.
export { TeamFlows } from './host/teamFlows';
export { cloneFor } from './host/reviewClone';
export { FigmaDesktop } from './acp/figma';
export { pickAssignee } from './host/assigneePicker';
export { forkCardStrings, projectStrings } from './host/chat/projectStrings';
export { rebuildSessionFile } from './acp/sessionReplay';
// Subagents for the chat's @ menu and a message that names one: read where there is an agents folder.
export { availableSubagents, mentionedSubagent, subagentPrompt, subagentRuleNames } from './acp/subagents';
// The search popup's answers (agents, chats and files) and opening the row chosen: loaded with the first search.
export { UniversalSearch } from './host/universalSearch';
// The CLI installer: the streamed download and its tar reader, used only when a copy is installed.
export { installCli } from './acp/cliInstall';
// What Clean Up may offer of the agents' folders, and the folders a removal left behind: read by Settings' Storage section and after a removal that failed.
export { cleanupRefusal, cleanupWorktrees, rememberLeftover, retryLeftovers } from './acp/worktreeCleanup';
// The one Clean Up, for Project Settings' button; Settings' Storage section (with the audit page, above) runs the same.
export { cleanUp } from './host/storageSection';
// What holds a contained agent to its copy between sessions and turns: loaded with the first contained agent.
export { ContainedGuard } from './host/agents/containedGuard';
// Resume at Reset: a chat's wait for the quota's reset, loaded with the first quota failure.
export { ChatResume } from './host/chat/chatResume';
// The merge request panel of the Changes panel: loaded the first time it is drawn with GitLab or a checks server connected.
export { MrPanel } from './host/mrPanel';
