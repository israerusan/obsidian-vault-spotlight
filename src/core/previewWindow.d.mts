export function buildPreviewExcerpt(
	content: string,
	args?: { focusText?: string; terms?: string[]; line?: number; maxChars?: number; contextChars?: number }
): string;

export function previewAnchorsForLine(lineText: string): string[];

export function previewAnchorSource(content: string, line: number | undefined, focusText: string, terms: string[]): string;

export function truncateSafe(text: string, max: number): string;

export function buildSnippetWindow(line: string, tokens: string[], args?: { width?: number; lead?: number }): string;
