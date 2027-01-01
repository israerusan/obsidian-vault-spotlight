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

// Where Obsidian ends a tag: whitespace, ASCII punctuation other than _ / -,
// or general/supplemental punctuation. Anything else (an emoji, an accent mark,
// another letter) continues it into a DIFFERENT tag ("#work🔥", "#café").
const TAG_END = `(?=[\\s!"#$%&'()*+,.:;<=>?@^\`{|}~\\[\\]\\\\\\u2000-\\u206F\\u2E00-\\u2E7F]|$)`;

/**
 * What replaces one tag occurrence (with the whitespace before it, `lead`, and
 * the spaces/tabs after it, `trail`) so the prose still reads right. `after` is
 * the next character; `linePrefix` is the line's text before `lead`.
 */
function tagReplacement(lead, trail, after, linePrefix) {
	if (after === undefined || after === "\n" || after === "\r") {
		// End of a line: drop the tag and the space before it, but keep two or
		// more trailing spaces (a Markdown hard break).
		return trail.length >= 2 ? trail : "";
	}
	// "a #tag, b" -> "a, b": no space left before SENTENCE punctuation. Before
	// an apostrophe, quote or bracket the space stays ("see #work's" would
	// otherwise glue words together), and so does the space after a list or
	// quote marker ("- #tag, b" -> "- , b", not "-, b", which is no list item).
	if (trail === "") {
		if (BLOCK_PREFIX.test(linePrefix)) return lead;
		return /^[,.;:!?)\]}]/.test(after) ? "" : lead;
	}
	// "a #tag b" -> "a b"; "#tag b" -> "b".
	return lead;
}

// Only block markup before the tag on its line: quote markers, a list bullet
// or number, a task box.
const BLOCK_PREFIX = /^(?:[ \t]*(?:>|[-*+](?=[ \t]|$)|\d+[.)](?=[ \t]|$)|\[.\](?=[ \t]|$)))*[ \t]*$/;

const lineBefore = (text, index) => text.slice(text.lastIndexOf("\n", index - 1) + 1, index);

/**
 * Remove the tag at the given offsets: where Obsidian's metadata cache found
 * it, so code blocks, inline code, callouts and links are excluded by
 * Obsidian's own parser rather than a second one. Returns null when the text
 * doesn't match the offsets (the cache is stale), so the caller can fall back
 * to removeInlineTag instead of editing the wrong characters.
 */
export function removeTagAtOffsets(markdown, rawTag, offsets) {
	const tag = normalizeTag(rawTag);
	let text = String(markdown ?? "");
	if (!tag) return text;
	const at = new RegExp(`#${escapeRegExp(tag)}${TAG_END}([ \\t]*)`, "iuy");
	// Right to left, so earlier offsets stay valid as text is cut.
	const sorted = [...new Set(offsets)].sort((a, b) => b - a);
	for (const off of sorted) {
		if (!Number.isInteger(off) || off < 0 || off >= text.length) return null;
		at.lastIndex = off;
		const m = at.exec(text);
		if (!m) return null;
		const prev = off > 0 ? text[off - 1] : "\n";
		const isBreak = prev === "\n" || prev === "\r";
		if (!isBreak && !/\s/.test(prev)) return null; // Obsidian never reports that
		const lead = isBreak ? "" : prev;
		const start = off - lead.length;
		const end = off + m[0].length;
		text = text.slice(0, start) + tagReplacement(lead, m[1], text[end], lineBefore(text, start)) + text.slice(end);
	}
	return text;
}

/**
 * Fallback for when Obsidian's cache can't be used (see removeTagAtOffsets):
 * strip inline `#tag` occurrences by reading the text, cautiously. Matching is
 * case-insensitive like Obsidian's tag pane, and a tag ends where Obsidian
 * ends one ("#work," loses the tag and keeps the comma; "#work-log",
 * "#work/area" and "#work🔥" are different tags and stay). Left alone:
 * frontmatter (edited through processFrontMatter), fenced code blocks
 * (including inside callouts and list items), inline code, and, because an
 * inline code span can wrap over lines, every line with an unmatched
 * backtick. When unsure it keeps the tag: a missed tag is a nuisance, a
 * deleted word of code is damage. Lines without the tag come back byte for
 * byte (Markdown hard breaks survive).
 */
export function removeInlineTag(markdown, rawTag) {
	const tag = normalizeTag(rawTag);
	const text = String(markdown ?? "");
	if (!tag) return text;
	// Only at the start of a line or after whitespace, as Obsidian reads tags:
	// "[[#client]]" and "[intro](#client)" are links to a heading, not tags.
	const re = new RegExp(`(^|\\s)#${escapeRegExp(tag)}${TAG_END}([ \\t]*)`, "giu");
	const fm = text.match(FRONTMATTER);
	const head = fm ? fm[0] : "";
	const lines = text.slice(head.length).split("\n");
	// An open fence and the blockquote depth it opened at: a fence inside a
	// callout ends with the callout, closed or not, and only a line at that
	// depth can close it ("> > ```" inside a callout's code is content).
	let fence = null;
	let fenceDepth = 0;
	// Set by an unmatched backtick: an inline code span may run on through the
	// rest of the paragraph, so nothing is touched until a blank line.
	let unsure = false;
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		const quote = line.match(/^(?:[ \t]*>)+/);
		const depth = quote ? (quote[0].match(/>/g) || []).length : 0;
		const inner = quote ? line.slice(quote[0].length) : line;
		if (inner.trim() === "") unsure = false;
		if (fence && depth < fenceDepth) fence = null;
		if (fence) {
			const close = inner.match(/^\s*(`{3,}|~{3,})\s*$/);
			if (depth === fenceDepth && close && close[1][0] === fence[0] && close[1].length >= fence.length) fence = null;
			continue;
		}
		// A fence can open after list markers too ("- ```", "> - ```").
		const open = inner.match(/^(?:\s*(?:[-*+]|\d+[.)])(?=\s))*\s*(`{3,}|~{3,})/);
		if (open) {
			fence = open[1];
			fenceDepth = depth;
			unsure = false;
			continue;
		}
		if (unsure) continue;
		const parts = splitCodeSpans(line);
		if (parts === null) {
			unsure = true;
			continue;
		}
		for (let p = 0; p < parts.length; p += 2) {
			const last = p === parts.length - 1;
			const strip = (segment) =>
				segment.replace(re, (m, lead, trail, offset, whole) => {
					const after = whole[offset + m.length];
					// Right before inline code: keep one separating space.
					if (after === undefined && !last) return lead;
					const prefix = parts.slice(0, p).join("") + whole.slice(0, offset);
					return tagReplacement(lead, trail, after, prefix);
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
 * (CommonMark), so ``a ` #tag`` is one span. Returns null when a backtick run
 * has no closer on the line: that may open a span that wraps onto the next
 * line, so the caller leaves the line alone.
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
		if (close === -1) return null;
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
