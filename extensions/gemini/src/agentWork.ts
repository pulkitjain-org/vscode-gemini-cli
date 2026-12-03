/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// What is done with an agent's finished work, in a bundle of its own
// (dist/agentWork.js, out/agentWork.js): previewing it in the workspace,
// taking or merging it, and running the repository's checks on it. Loaded the
// first time one of them is used (`extensionChunk`, src/host/lazyFeature.ts):
// most windows never do.
//
// These were in dist/onDemand.js until it reached its size budget; they are
// the part of it that grows with the agents' work, and nothing else there
// needs them. Like that bundle, this one has its own copy of every module it
// imports, so a module that keeps state (configuration.ts, the repository
// lock) must be the extension bundle's and comes in through a constructor,
// never an import; test/perf/chunks.test.ts checks that.

export { AgentMerge } from './host/agents/agentMerge';
export { AgentTries } from './host/agents/agentTries';
// Verify: running a repository's checks on an agent's work, and sending their failures back.
export { AgentVerify } from './host/agents/agentVerify';
// Runs: what takes an agent from its build through the checks, a second reader and the fix rounds.
export { AgentRun } from './host/agents/agentRun';
export { runView } from './host/agents/agentRunView';
// Remove and its dialogs: an agent's copy and branch, a project with its threads, a workspace's row.
export { AgentRemoval } from './host/agents/agentRemoval';
