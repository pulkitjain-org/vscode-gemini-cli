/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// GEMINI-FORK: what GeminiCode's About dialog says, in place of upstream's
// createNativeAboutDialogDetails (dialog.ts), which stays as upstream wrote it.
// GeminiCode's own version comes first when a release build stamped it into
// product.json. There is no ElectronBuildId (only Microsoft's Electron sets it)
// and there are no Copilot runtime lines; the Gemini CLI is named instead: the
// copy in use when the Gemini extension reports one, else the one bundled at
// build time.

import { raceTimeout } from '../../../base/common/async.js';
import { fromNow } from '../../../base/common/date.js';
import { isLinuxSnap } from '../../../base/common/platform.js';
import { process } from '../../../base/parts/sandbox/electron-browser/globals.js';
import { localize } from '../../../nls.js';
import { ICommandService } from '../../commands/common/commands.js';
import { INativeHostService, IOSProperties } from '../../native/common/native.js';
import { IProductService } from '../../product/common/productService.js';

export interface IGeminiAboutDialogDetails {
	readonly title: string;
	readonly details: string;
	readonly detailsToCopy: string;
}

/** What product.json carries for GeminiCode beyond upstream's fields. */
interface IGeminiProduct {
	readonly geminiCodeVersion?: string;
	readonly geminiCliVersion?: string;
}

/** How long the dialog waits for the Gemini extension to name the CLI in use. */
const cliVersionTimeoutMs = 500;

export function createGeminiAboutDialogDetails(productService: IProductService, osProps: IOSProperties, runningGeminiCliVersion?: string): IGeminiAboutDialogDetails {
	const geminiProduct: IProductService & IGeminiProduct = productService;
	let version = productService.version;
	if (productService.target) {
		version = `${version} (${productService.target} setup)`;
	} else if (productService.darwinUniversalAssetId) {
		version = `${version} (Universal)`;
	}
	if (geminiProduct.geminiCodeVersion) {
		version = `${geminiProduct.geminiCodeVersion} (Code - OSS ${version})`;
	}
	const geminiCliVersion = runningGeminiCliVersion || geminiProduct.geminiCliVersion || 'Unknown';

	const getDetails = (useAgo: boolean): string => {
		return localize({ key: 'geminiAboutDetail', comment: ['Electron, Chromium, Node.js, V8 and Gemini CLI are product names that need no translation'] },
			"Version: {0}\nCommit: {1}\nDate: {2}\nGemini CLI: {3}\nElectron: {4}\nChromium: {5}\nNode.js: {6}\nV8: {7}\nOS: {8}",
			version,
			productService.commit || 'Unknown',
			productService.date ? `${productService.date}${useAgo ? ' (' + fromNow(new Date(productService.date), true) + ')' : ''}` : 'Unknown',
			geminiCliVersion,
			process.versions.electron,
			process.versions.chrome,
			process.versions.node,
			process.versions.v8,
			`${osProps.type} ${osProps.arch} ${osProps.release}${isLinuxSnap ? ' snap' : ''}`
		);
	};

	return {
		title: productService.nameLong,
		details: getDetails(true),
		detailsToCopy: getDetails(false),
	};
}

/** The About dialog's text, with the Gemini CLI the extension has in use; the dialog never waits long for it. */
export async function geminiAboutDialogDetails(productService: IProductService, nativeHostService: INativeHostService, commandService: ICommandService): Promise<IGeminiAboutDialogDetails> {
	const [osProperties, geminiCliVersion] = await Promise.all([
		nativeHostService.getOSProperties(),
		raceTimeout(commandService.executeCommand<string>('_gemini.cliVersion').catch(() => undefined), cliVersionTimeoutMs),
	]);
	return createGeminiAboutDialogDetails(productService, osProperties, typeof geminiCliVersion === 'string' ? geminiCliVersion : undefined);
}
