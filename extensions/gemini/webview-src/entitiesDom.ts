/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Stands in for the `entities` package in the webview bundles (esbuild.webview.mts). markdown-it
// asks it to decode one named reference at a time, `&name;`, and handles numeric ones itself, so
// the browser's own table does the work and the package's 32 KB table is not shipped.

const named = /^&[a-z][a-z0-9]{1,31};$/i;
const seen = new Map<string, string>();
/** What is used of a textarea, named here so the tests' type check, which has no DOM library, reads this module too. */
interface TextBox {
	innerHTML: string;
	value: string;
}
let box: TextBox | undefined;

/** What the one named reference stands for, or the text unchanged when it is not one the browser knows. */
function decode(text: string): string {
	if (!named.test(text)) {
		return text;
	}
	const known = seen.get(text);
	if (known !== undefined) {
		return known;
	}
	// A textarea's content is text only: nothing in it is parsed as markup or run.
	box ??= (globalThis as unknown as { document: { createElement(tag: string): TextBox } }).document.createElement('textarea');
	box.innerHTML = text;
	const decoded = box.value;
	seen.set(text, decoded);
	return decoded;
}

export const decodeHTML = decode;
export const decodeHTMLStrict = decode;
