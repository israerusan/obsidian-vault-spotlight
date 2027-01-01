import type { App } from "obsidian";

interface HotkeyManagerLike {
	printHotkeyForCommand?: (commandId: string) => unknown;
}

/**
 * The hotkey Obsidian shows for a command in its own palette ("Ctrl + P"), or
 * "" when the command has none. `hotkeyManager.printHotkeyForCommand` is not
 * in the public typings, so it is feature-detected and any failure means "no
 * hotkey": the row simply renders without one.
 */
export function commandHotkeyLabel(app: App, commandId: string): string {
	try {
		const manager = (app as unknown as { hotkeyManager?: HotkeyManagerLike }).hotkeyManager;
		const print = manager?.printHotkeyForCommand;
		if (typeof print !== "function") return "";
		const label: unknown = print.call(manager, commandId);
		return typeof label === "string" ? label : "";
	} catch {
		return "";
	}
}
