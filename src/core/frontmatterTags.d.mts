export function normalizeTag(raw: unknown): string;
export function tagsValueToList(value: unknown): string[];
export function addTagToTags(value: unknown, rawTag: string): string[];
export function removeTagFromTags(value: unknown, rawTag: string): string[] | null;
/** Whether the tags value holds the tag (case-insensitive; same comparison as removeTagFromTags). */
export function hasTag(value: unknown, rawTag: string): boolean;
/** The frontmatter key Obsidian reads tags from: the first own key matching /^tags$/i, else "tags". */
export function tagsKey(fm: Record<string, unknown> | null | undefined): string;
/** The value stored for a typed property value: boolean, number, or text (quotes keep text). */
export function coercePropertyValue(raw: string): string | number | boolean;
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
