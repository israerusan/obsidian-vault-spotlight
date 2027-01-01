export function normalizeTag(raw: unknown): string;
export function tagsValueToList(value: unknown): string[];
export function addTagToTags(value: unknown, rawTag: string): string[];
export function removeTagFromTags(value: unknown, rawTag: string): string[] | null;
export function removeInlineTag(markdown: string, rawTag: string): string;
/** Remove the tag at these character offsets (from Obsidian's metadata cache); null if the text no longer matches them. */
export function removeTagAtOffsets(markdown: string, rawTag: string, offsets: number[]): string | null;
