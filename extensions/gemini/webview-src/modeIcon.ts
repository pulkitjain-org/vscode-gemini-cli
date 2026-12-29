/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** Whether a mode runs shell commands without asking: YOLO, and the two that hold them to the agent's copy. */
export function runsCommands(id: string): boolean {
	return id === 'yolo' || id === 'yolo-contained' || id === 'sandboxed';
}

/** What a picker says under a mode's name: the host's own words where it described the mode for this session's state, else `details`' for the mode. */
export function modeDetailOf(choice: { readonly id: string; readonly description?: string; readonly described?: true }, details: Readonly<Record<string, string>>): string | undefined {
	return choice.described ? choice.description : details[choice.id] ?? choice.description;
}

/** A codicon for each of gemini-cli's approval modes, shared by the chat and Agent Home. */
export function modeIcon(id: string): string {
	switch (id) {
		case 'default': return 'shield';
		case 'autoEdit': return 'edit';
		case 'plan': return 'checklist';
		case 'yolo': return 'warning';
		// The two modes whose commands run in the sandbox (containment.ts).
		case 'sandboxed':
		case 'yolo-contained': return 'lock';
		default: return 'circle-large-outline';
	}
}
