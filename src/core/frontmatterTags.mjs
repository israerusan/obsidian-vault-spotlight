export function normalizeTag(raw) {
	return String(raw ?? "").replace(/^#/, "").trim().replace(/\s+/g, "-");
}

/**
 * Frontmatter `tags` values arrive in several shapes: missing, a single
 * string ("work"), a comma-joined string ("work, client"), or an array
 * (inline or block style — YAML parsing has already flattened both).
 * Normalize them all to a clean string array.
 */
export function tagsValueToList(value) {
	if (value === null || value === undefined) return [];
	const entries = Array.isArray(value) ? value : String(value).split(",");
	return entries
		.map((entry) => normalizeTag(entry))
		.filter(Boolean);
}

/**
 * Returns the tags list with `rawTag` appended, or the unchanged list when it
 * is already present (case-insensitive). Meant to be used inside
 * `app.fileManager.processFrontMatter`, which handles YAML serialization —
 * never edit frontmatter text by hand (block-style lists would be corrupted).
 */
export function addTagToTags(value, rawTag) {
	const tag = normalizeTag(rawTag);
	const list = tagsValueToList(value);
	if (!tag || list.some((entry) => entry.toLowerCase() === tag.toLowerCase())) return list;
	return [...list, tag];
}

/**
 * Returns the tags list without `rawTag` (case-insensitive), or `null` when
 * the removal empties the list — the caller should delete the property.
 */
export function removeTagFromTags(value, rawTag) {
	const tag = normalizeTag(rawTag).toLowerCase();
	const list = tagsValueToList(value).filter((entry) => entry.toLowerCase() !== tag);
	return list.length > 0 ? list : null;
}

const FRONTMATTER = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;

/**
 * Strip inline `#tag` occurrences from note text. Only real tags go: the
 * frontmatter (edited through processFrontMatter instead), fenced code blocks
 * and inline code spans are left alone, matching is case-insensitive like
 * Obsidian's tag pane (#Work is #work), and a tag ends where Obsidian's tag
 * characters end, so "#work," loses the tag and keeps the comma while
 * "#work-log" and "#work/area" are different tags and are kept. Lines without
 * the tag are returned byte for byte (Markdown hard breaks survive).
 */
export function removeInlineTag(markdown, rawTag) {
	const tag = normalizeTag(rawTag);
	const text = String(markdown ?? "");
	if (!tag) return text;
	const re = new RegExp(`(^|[\\s(\\[])#${escapeRegExp(tag)}(?![\\p{L}\\p{N}_/\\-])([ \\t]*)`, "giu");
	const fm = text.match(FRONTMATTER);
	const head = fm ? fm[0] : "";
	const lines = text.slice(head.length).split("\n");
	let fence = null;
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		const marker = line.match(/^\s*(`{3,}|~{3,})/);
		if (fence) {
			if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && /^\s*[`~]+\s*$/.test(line)) fence = null;
			continue;
		}
		if (marker) {
			fence = marker[1];
			continue;
		}
		// Split off inline code spans; only the prose between them is edited.
		const parts = line.split(/(`+[^`]*?`+)/);
		let changed = false;
		for (let p = 0; p < parts.length; p += 2) {
			const next = parts[p].replace(re, (m, lead, trail, offset, whole) => {
				changed = true;
				const atEnd = offset + m.length === whole.length;
				// "a #tag b" -> "a b"; "#tag b" -> "b"; "a #tag" -> "a";
				// "a #tag, b" -> "a, b" (no space left before the comma).
				if (atEnd) return p === parts.length - 1 ? "" : lead;
				if (trail === "" && /\s/.test(lead)) return "";
				return lead;
			});
			parts[p] = next;
		}
		if (changed) lines[i] = parts.join("").replace(/[ \t]+$/, "");
	}
	return head + lines.join("\n");
}

function escapeRegExp(value) {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
