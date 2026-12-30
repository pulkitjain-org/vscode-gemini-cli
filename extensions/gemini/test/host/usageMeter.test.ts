/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { describe, expect, it, vi } from 'vitest';
vi.mock('vscode', () => import('./vscodeStub'));
import type { ModelQuota } from '../../src/acp/directRequest';
import { UsageMeter } from '../../src/host/usageMeter';

describe('the usage meter\'s reading on request', () => {
	it('is kept for a minute, except for a turn that just failed on its quota, which reads again after any read under way', async () => {
		let reads = 0;
		const answers: ((quota: ModelQuota[]) => void)[] = [];
		const client = { quota: () => new Promise<ModelQuota[]>(resolve => (reads++, answers.push(resolve))) };
		const meter = new UsageMeter(client as never, { debug: () => undefined } as never);
		const quota = (used: number): ModelQuota[] => [{ model: 'gemini-3-pro', used }] as ModelQuota[];
		const first = meter.refresh();
		answers[0](quota(0.5));
		const cached = await meter.refresh();
		const fresh = meter.refresh(true);
		await Promise.resolve();
		answers[1](quota(0.9));
		// That read is still under way, and was asked before this failure: one more follows it.
		const followed = meter.refresh(true);
		await new Promise(resolve => setTimeout(resolve));
		answers[2](quota(1));
		const used = (reading: Awaited<typeof first>) => reading.kind === 'ok' ? reading.quota[0].used : reading.kind;
		expect({ first: used(await first), cached: used(cached), fresh: used(await fresh), followed: used(await followed), reads }).toEqual({ first: 0.5, cached: 0.5, fresh: 0.9, followed: 1, reads: 3 });
		meter.dispose();
	});
});
