/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type * as acp from '@agentclientprotocol/sdk';
import { describe, expect, it } from 'vitest';
import { PermissionBroker, PermissionEvent } from '../../src/acp/permissions';

const request: acp.RequestPermissionRequest = {
	sessionId: 's1',
	toolCall: { toolCallId: 't1', title: 'Run npm test' },
	options: [
		{ optionId: 'proceed_once', name: 'Allow', kind: 'allow_once' },
		{ optionId: 'proceed_always', name: 'Allow for this session', kind: 'allow_always' },
		{ optionId: 'cancel', name: 'Reject', kind: 'reject_once' },
	],
};

const shell = (command: string): acp.RequestPermissionRequest => ({ ...request, toolCall: { toolCallId: command, title: command, kind: 'execute' } });

describe('PermissionBroker', () => {
	it('remembers shell programs allowed for the session and answers repeats with no card', async () => {
		const broker = new PermissionBroker();
		const events: PermissionEvent[] = [];
		broker.onDidChange(e => events.push(e));
		const first = broker.request(shell('grep -n x a.ts | head -n 10'));
		const [pending] = broker.pendingPermissions;
		expect(pending.request.options.map(o => o.name)).toEqual(['Allow', 'Allow grep, head for this session', 'Reject']);
		broker.select(pending.id, 'proceed_always');
		await first;
		// The CLI's taint check asks again; GeminiCode answers.
		expect(await broker.request(shell('grep -c y /tmp/out | head'))).toEqual({ outcome: { outcome: 'selected', optionId: 'proceed_once' } });
		expect(events.map(e => e.kind)).toEqual(['requested', 'resolved', 'allowed']);
		// Not for a new program, the network, or a tool that is not the shell.
		void broker.request(shell('grep x a.ts | sort'));
		void broker.request(shell('grep x https://example.com'));
		void broker.request({ ...request, toolCall: { toolCallId: 'e', title: 'grep x a.ts', kind: 'edit' } });
		expect(broker.pendingPermissions).toHaveLength(3);
		broker.cancelAll();
	});

	it('records the command prefix, so allowing git status never answers git grep -O', async () => {
		const broker = new PermissionBroker();
		broker.roots = () => ['/work/app'];
		const first = broker.request(shell('git status && npm run lint > /work/app/lint.txt'));
		const [pending] = broker.pendingPermissions;
		expect(pending.request.options.map(o => o.name)).toEqual(['Allow', 'Allow git status, npm run lint for this session', 'Reject']);
		broker.select(pending.id, 'proceed_always');
		await first;
		expect(await broker.request(shell('git status -s'))).toEqual({ outcome: { outcome: 'selected', optionId: 'proceed_once' } });
		void broker.request(shell('git grep -O\'sh -c id\' x'));
		void broker.request(shell('npm run lint > /Users/me/.zshrc'));
		expect(broker.pendingPermissions).toHaveLength(2);
		broker.cancelAll();
	});

	it('tells the CLI "once" for a prefix GeminiCode records, so the CLI keeps no rule for the whole program, and shows the user\'s choice', async () => {
		const broker = new PermissionBroker();
		const events: PermissionEvent[] = [];
		broker.onDidChange(e => events.push(e));
		const first = broker.request(shell('npx vitest run test/auth'));
		const [pending] = broker.pendingPermissions;
		expect(pending.prefixes).toEqual(['npx vitest']);
		broker.select(pending.id, 'proceed_always');
		expect(await first).toEqual({ outcome: { outcome: 'selected', optionId: 'proceed_once' } });
		expect(events.at(-1)).toEqual({ kind: 'resolved', id: pending.id, outcome: { outcome: 'selected', optionId: 'proceed_always' } });
		expect(await broker.request(shell('npx vitest run test/cart'))).toEqual({ outcome: { outcome: 'selected', optionId: 'proceed_once' } });
		void broker.request(shell('npx -y cowsay hi'));
		expect(broker.pendingPermissions).toHaveLength(1);
		broker.cancelAll();
	});

	it('reads the command from the tool input when the agent sends it, not from the title', async () => {
		const broker = new PermissionBroker();
		const titled = (title: string, command: string): acp.RequestPermissionRequest => ({ ...request, toolCall: { toolCallId: title, title, kind: 'execute', rawInput: { command } } });
		const first = broker.request(titled('List files', 'ls -la'));
		const [pending] = broker.pendingPermissions;
		expect(pending.request.options.map(o => o.name)).toContain('Allow ls for this session');
		broker.select(pending.id, 'proceed_always');
		await first;
		void broker.request(titled('ls -la', 'GIT_SSH_COMMAND=x git fetch'));
		expect(broker.pendingPermissions).toHaveLength(1);
		broker.cancelAll();
	});

	it('answers with the option the user picked', async () => {
		const broker = new PermissionBroker();
		const events: PermissionEvent[] = [];
		broker.onDidChange(e => events.push(e));
		const answer = broker.request(request);
		const [pending] = broker.pendingPermissions;
		expect(broker.select(pending.id, 'proceed_always')).toBe(true);
		expect(await answer).toEqual({ outcome: { outcome: 'selected', optionId: 'proceed_always' } });
		expect(events.map(e => e.kind)).toEqual(['requested', 'resolved']);
		expect(broker.pendingPermissions).toEqual([]);
	});

	it('answers what was allowed for the session when a later session asks again, and nothing wider', async () => {
		const broker = new PermissionBroker();
		const events: string[] = [];
		broker.onDidChange(event => events.push(event.kind));
		const tool = (title: string, kind?: acp.ToolKind, sessionId = 's1'): acp.RequestPermissionRequest => ({ ...request, sessionId, toolCall: { toolCallId: title, title, ...kind ? { kind } : {} } });
		const allowForSession = async (asked: acp.RequestPermissionRequest) => {
			const answer = broker.request(asked);
			broker.select(broker.pendingPermissions[0].id, 'proceed_always');
			return (await answer).outcome;
		};
		const first = [await allowForSession(tool('"price-check": Check money')), await allowForSession(tool('Writing to src/a.ts', 'edit'))];
		// A new session of the same agent, as a Run's next step: the CLI has forgotten, and asks again.
		const skill = await broker.request(tool('"price-check": Check money', undefined, 's2'));
		const edit = await broker.request(tool('Writing to src/b.ts', 'edit', 's2'));
		// Another skill was never allowed, and a request that offers no session allowance always asks.
		void broker.request(tool('"deploy": Ship it', undefined, 's2'));
		void broker.request({ ...tool('Edit settings', 'edit', 's2'), options: request.options.filter(option => option.kind !== 'allow_always') });
		expect({ first, skill: skill.outcome, edit: edit.outcome, asking: broker.pendingPermissions.map(p => p.request.toolCall.title), events }).toEqual({
			first: [{ outcome: 'selected', optionId: 'proceed_always' }, { outcome: 'selected', optionId: 'proceed_always' }],
			skill: { outcome: 'selected', optionId: 'proceed_once' },
			edit: { outcome: 'selected', optionId: 'proceed_once' },
			asking: ['"deploy": Ship it', 'Edit settings'],
			events: ['requested', 'resolved', 'requested', 'resolved', 'allowed', 'allowed', 'requested', 'requested'],
		});
	});

	it('only accepts options the request offered, and only once', async () => {
		const broker = new PermissionBroker();
		const answer = broker.request(request);
		const [pending] = broker.pendingPermissions;
		expect(broker.select(pending.id, 'proceed_always_and_save')).toBe(false);
		expect(broker.select(pending.id, 'cancel')).toBe(true);
		expect(broker.select(pending.id, 'proceed_once')).toBe(false);
		expect(await answer).toEqual({ outcome: { outcome: 'selected', optionId: 'cancel' } });
	});

	it('never gives two requests the same id, across sessions', async () => {
		const first = new PermissionBroker();
		const second = new PermissionBroker();
		void first.request(request);
		void second.request(request);
		const ids = [...first.pendingPermissions, ...second.pendingPermissions].map(p => p.id);
		expect(new Set(ids).size).toBe(2);
		first.cancelAll();
		second.cancelAll();
	});

	it('allows the open requests, but not the confirm class, on a switch to YOLO', async () => {
		const broker = new PermissionBroker();
		broker.confirmOnly = r => r.toolCall.toolCallId === 'merge';
		const answers = Promise.all([broker.request(request), broker.request(shell('npm test'))]);
		void broker.request({ ...request, toolCall: { toolCallId: 'merge', title: 'gitlab_merge' } });
		broker.allowPending();
		expect({ answers: await answers, left: broker.pendingPermissions.map(p => p.request.toolCall.toolCallId) }).toEqual({
			answers: [{ outcome: { outcome: 'selected', optionId: 'proceed_once' } }, { outcome: { outcome: 'selected', optionId: 'proceed_once' } }],
			left: ['merge'],
		});
		broker.cancelAll();
	});

	it('answers every open request with cancelled when the turn stops', async () => {
		const broker = new PermissionBroker();
		const answers = Promise.all([broker.request(request), broker.request(request)]);
		broker.cancelAll();
		expect(await answers).toEqual([{ outcome: { outcome: 'cancelled' } }, { outcome: { outcome: 'cancelled' } }]);
	});
});

describe('the confirm class', () => {
	const transition: acp.RequestPermissionRequest = {
		...request,
		toolCall: { toolCallId: 'm1', title: 'jira_transition(key=ACME-412, to=In Review)', kind: 'other' },
		options: [
			{ optionId: 'proceed_once', name: 'Allow', kind: 'allow_once' },
			{ optionId: 'proceed_always', name: 'Allow all server tools for this session', kind: 'allow_always' },
			{ optionId: 'cancel', name: 'Reject', kind: 'reject_once' },
		],
	};

	it('shows a card with Allow once and Reject only, and never answers for the user', async () => {
		const broker = new PermissionBroker();
		broker.confirmOnly = r => r.toolCall.title?.startsWith('jira_transition') ?? false;
		// Even an instant answer and a session approval leave the confirm class alone.
		broker.answerAtOnce = () => ({ optionId: 'proceed_once', quiet: true });
		const answer = broker.request(transition);
		const [pending] = broker.pendingPermissions;
		expect(pending.request.options.map(o => o.kind)).toEqual(['allow_once', 'reject_once']);
		expect(broker.select(pending.id, 'proceed_always')).toBe(false);
		expect(broker.select(pending.id, 'proceed_once')).toBe(true);
		expect(await answer).toEqual({ outcome: { outcome: 'selected', optionId: 'proceed_once' } });
		// A second request asks again.
		void broker.request(transition);
		expect(broker.pendingPermissions).toHaveLength(1);
		// Other tools still get their instant answer.
		expect(await broker.request({ ...transition, toolCall: { toolCallId: 'm2', title: 'jira_get_issue(key=ACME-412)', kind: 'other' } })).toEqual({ outcome: { outcome: 'selected', optionId: 'proceed_once' } });
	});
});
