export function insertCapture(
	existing: string,
	text: string,
	options?: { mode?: "append" | "prepend"; heading?: string }
): string;

/** The vault path for the "Inbox note" setting, always ending in .md; "" when empty. */
export function captureNotePath(raw: string): string;
