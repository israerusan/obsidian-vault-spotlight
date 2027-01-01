export function normalizeTag(raw: unknown): string;
export function tagsValueToList(value: unknown): string[];
export function addTagToTags(value: unknown, rawTag: string): string[];
export function removeTagFromTags(value: unknown, rawTag: string): string[] | null;
export function removeInlineTag(markdown: string, rawTag: string): string;
/** Remove the tag at these character offsets (from Obsidian's metadata cache); null when there are none to trust (no cache, or stale). */
export function removeTagAtOffsets(
	markdown: string,
	rawTag: string,
	offsets: number[] | null,
	cacheEnd?: number,
	listRanges?: Array<[number, number]>,
	cacheVerified?: boolean,
	/** Filled in: `kept` counts tags left in place to preserve the note's structure. */
	stats?: { kept?: number }
): string | null;
