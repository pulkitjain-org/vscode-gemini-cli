/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The messages between the Appearance page (webview-src/appearance.ts) and its
// host (appearance.ts). Types only.

/** What the page marks as chosen. */
export interface AppearanceChoices {
	/** The colour theme the window shows. */
	readonly theme: string;
	/** The code font's id, when the editor's font is one of the page's. */
	readonly font?: string;
	readonly icons: string | null;
	/** Whether the window follows the system's light and dark, so the theme changes with it. */
	readonly followsSystem: boolean;
}

export interface AppearanceView {
	readonly themes: readonly { readonly id: string; readonly label: string; readonly kind: 'dark' | 'light' }[];
	readonly fonts: readonly { readonly id: string; readonly label: string; readonly family: string }[];
	readonly icons: readonly { readonly id: string | null; readonly label: string }[];
	/** A few file names with GeminiCode's icon for each, as data: URIs for a dark and a light window. */
	readonly files: readonly { readonly name: string; readonly dark: string; readonly light: string }[];
	readonly choices: AppearanceChoices;
}

export type ToAppearance =
	| { readonly type: 'view'; readonly view: AppearanceView }
	/** A setting or the window's theme changed: the page marks the new choices where it stands. */
	| { readonly type: 'choices'; readonly choices: AppearanceChoices };

export type FromAppearance =
	| { readonly type: 'theme'; readonly id: string }
	| { readonly type: 'font'; readonly id: string }
	| { readonly type: 'icons'; readonly id: string | null }
	| { readonly type: 'moreThemes' }
	/** The page has loaded: on opening, and again each time it is shown after being hidden. */
	| { readonly type: 'ready' };

export interface AppearanceStrings {
	readonly title: string;
	readonly subtitle: string;
	readonly theme: string;
	readonly followsSystem: string;
	readonly moreThemes: string;
	readonly font: string;
	readonly icons: string;
}
