/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// @vitest-environment happy-dom

import { describe, expect, it } from 'vitest';
import { decodeHTML, decodeHTMLStrict } from '../../webview-src/entitiesDom';

describe('named character references decoded by the page', () => {
	it('decodes one named reference, leaves anything else as it is, and never reads markup', () => {
		expect([
			decodeHTML('&amp;'),
			decodeHTMLStrict('&lt;'),
			decodeHTML('&quot;'),
			decodeHTML('&nosuchname;'),
			decodeHTML('&amp'),
			decodeHTML('<img src=x onerror=alert(1)>&amp;'),
			decodeHTML('&#65;'),
		]).toEqual(['&', '<', '"', '&nosuchname;', '&amp', '<img src=x onerror=alert(1)>&amp;', '&#65;']);
	});
});
