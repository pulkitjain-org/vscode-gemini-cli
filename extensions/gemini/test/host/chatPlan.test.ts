/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { describe, expect, it, vi } from 'vitest';
vi.mock('vscode', () => import('./vscodeStub'));
import { ChatPlan } from '../../src/host/chat/chatPlan';

/** A chat in Plan mode whose latest turn wrote the plan at `planFile`; `log` gets what approving it did. */
function planned(planFile: string | undefined, session: { busy?: boolean; refusesMode?: boolean } = {}) {
	const log: string[] = [];
	const state = { mode: 'plan' };
	const client = {
		cwd: '/work/shop',
		settings: { get mode() { return { currentId: state.mode, available: [{ id: 'default', name: 'Default' }, { id: 'autoEdit', name: 'Auto Edit' }, { id: 'plan', name: 'Plan' }] }; } },
		setMode: async (id: string) => {
			if (!session.refusesMode) {
				state.mode = id;
			}
		},
	};
	const transcript = { items: [{ id: 'end', kind: 'turnEnd', ...planFile ? { planFile } : {} }] };
	const settings = { modeBeforePlan: 'default', change: async (set: () => Promise<void>) => set() };
	const plan = new ChatPlan(
		{ client } as never, transcript as never, settings as never,
		{ planApproved: file => { log.push(`approved ${file}`); } },
		{ isBusy: () => !!session.busy, retryItemId: () => 'end', send: async text => { log.push(`send ${text}`); }, startPrompt: async () => undefined },
	);
	return { plan, log, mode: () => state.mode };
}

describe('approving a plan', () => {
	// Outside the CLI's own folder, so the plan is read where it is and never rebuilt.
	const file = '/work/shop/plans/checkout.md';

	it('makes the tests the plan names the agent\'s to change when the user approves it, before the build is sent', async () => {
		const chat = planned(file);
		expect([await chat.plan.buildPlan('end'), chat.mode(), chat.log]).toEqual([true, 'default', [`approved ${file}`, 'send Carry out the plan above.']]);
	});

	it('names no tests when a project\'s coordinator approves it: the build goes ahead all the same', async () => {
		const chat = planned(file);
		expect([await chat.plan.approvePlan(), chat.mode(), chat.log]).toEqual([true, 'default', ['send Carry out the plan above.']]);
	});

	it('names none for a turn that wrote no plan, a turn that is not the latest, a busy chat, or a mode the session refused', async () => {
		const none = planned(undefined);
		const stale = planned(file);
		const busy = planned(file, { busy: true });
		const refused = planned(file, { refusesMode: true });
		expect([
			[await none.plan.buildPlan('end'), none.log], [await stale.plan.buildPlan('earlier'), stale.log],
			[await busy.plan.buildPlan('end'), busy.log], [await refused.plan.buildPlan('end'), refused.log, refused.mode()],
		]).toEqual([[true, ['send Carry out the plan above.']], [false, []], [false, []], [false, [], 'plan']]);
	});
});
