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
	// Only at the start of a line or after whitespace, as Obsidian reads tags:
	// "[[#client]]" and "[intro](#client)" are links to a heading, not tags.
	const re = new RegExp(`(^|\\s)#${escapeRegExp(tag)}(?![\\p{L}\\p{N}_/\\-])([ \\t]*)`, "giu");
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
		const parts = splitCodeSpans(line);
		for (let p = 0; p < parts.length; p += 2) {
			const last = p === parts.length - 1;
			const strip = (segment) =>
				segment.replace(re, (m, lead, trail, offset, whole) => {
					if (offset + m.length === whole.length) {
						// Before inline code: keep one separating space.
						if (!last) return lead;
						// End of line: drop the tag and the space before it, but keep
						// two or more trailing spaces (a Markdown hard break).
						return trail.length >= 2 ? trail : "";
					}
					// "a #tag, b" -> "a, b": no space left before the punctuation.
					if (trail === "") return "";
					// "a #tag b" -> "a b"; "#tag b" -> "b".
					return lead;
				});
			// Repeat until stable: a match consumes the space after the tag, which
			// is the next tag's leading boundary, so "#tag #tag" needs two passes.
			let before;
			do {
				before = parts[p];
				parts[p] = strip(parts[p]);
			} while (parts[p] !== before);
		}
		lines[i] = parts.join("");
	}
	return head + lines.join("\n");
}

/**
 * Split a line into [prose, code, prose, code, …, prose]. A code span opens
 * with a run of N backticks and closes at the next run of EXACTLY N
 * (CommonMark), so ``a ` #tag`` is one span; a run with no closer is text.
 */
function splitCodeSpans(line) {
	const parts = [];
	let prose = "";
	let i = 0;
	while (i < line.length) {
		if (line[i] !== "`") {
			prose += line[i++];
			continue;
		}
		let n = 0;
		while (line[i + n] === "`") n++;
		let j = i + n;
		let close = -1;
		while (j < line.length) {
			if (line[j] !== "`") {
				j++;
				continue;
			}
			let m = 0;
			while (line[j + m] === "`") m++;
			if (m === n) {
				close = j;
				break;
			}
			j += m;
		}
		if (close === -1) {
			prose += line.slice(i, i + n);
			i += n;
			continue;
		}
		parts.push(prose, line.slice(i, close + n));
		prose = "";
		i = close + n;
	}
	parts.push(prose);
	return parts;
}

function escapeRegExp(value) {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
