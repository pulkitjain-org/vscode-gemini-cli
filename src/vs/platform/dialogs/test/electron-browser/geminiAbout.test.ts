/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// GEMINI-FORK: tests for electron-browser/geminiAbout.ts.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { IOSProperties } from '../../../native/common/native.js';
import product from '../../../product/common/product.js';
import { IProductService } from '../../../product/common/productService.js';
import { createGeminiAboutDialogDetails } from '../../electron-browser/geminiAbout.js';

suite('GeminiAbout', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const osProperties: IOSProperties = {
		type: 'Test OS',
		release: '1.0',
		arch: 'test-arch',
		platform: 'test',
		cpus: []
	};

	/** The lines the dialog shows for a product, without the ones that differ by machine. */
	function lines(extra: object, runningCli?: string): string[] {
		const productService: IProductService = { _serviceBrand: undefined, ...product, version: '1.148.0', target: undefined, darwinUniversalAssetId: undefined, commit: 'abc', date: undefined, ...extra };
		return createGeminiAboutDialogDetails(productService, osProperties, runningCli).detailsToCopy.split('\n').filter(line => !/^(Electron|Chromium|Node\.js|V8): /.test(line));
	}

	test('names GeminiCode\'s version first and the Gemini CLI in use, and no Copilot runtime', () => {
		assert.deepStrictEqual({
			release: lines({ geminiCodeVersion: '2.0.0', geminiCliVersion: '0.40.0' }, '0.41.2'),
			releaseBeforeTheExtensionAnswers: lines({ geminiCodeVersion: '2.0.0', geminiCliVersion: '0.40.0' }),
			devBuild: lines({}),
		}, {
			release: ['Version: 2.0.0 (Code - OSS 1.148.0)', 'Commit: abc', 'Date: Unknown', 'Gemini CLI: 0.41.2', 'OS: Test OS test-arch 1.0'],
			releaseBeforeTheExtensionAnswers: ['Version: 2.0.0 (Code - OSS 1.148.0)', 'Commit: abc', 'Date: Unknown', 'Gemini CLI: 0.40.0', 'OS: Test OS test-arch 1.0'],
			devBuild: ['Version: 1.148.0', 'Commit: abc', 'Date: Unknown', 'Gemini CLI: Unknown', 'OS: Test OS test-arch 1.0'],
		});
	});
});
