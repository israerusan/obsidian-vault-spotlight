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
	// "[[#client]]" and "[intro](#client)" are links to a heading, not tags. The
	// tag ends where Obsidian ends one: whitespace or ASCII punctuation (other
	// than _ / -), or general/supplemental punctuation. Anything else — an
	// emoji, an accent mark, another letter — makes it a DIFFERENT tag
	// ("#work🔥", "#cafe\u0301"), which stays.
	const re = new RegExp(
		`(^|\\s)#${escapeRegExp(tag)}(?=[\\s!"#$%&'()*+,.:;<=>?@^\`{|}~\\[\\]\\\\\\u2000-\\u206F\\u2E00-\\u2E7F]|$)([ \\t]*)`,
		"giu"
	);
	const fm = text.match(FRONTMATTER);
	const head = fm ? fm[0] : "";
	// Inline code can wrap across the lines of a paragraph, so prose is edited a
	// paragraph at a time (consecutive non-blank lines outside fences; a heading
	// is its own paragraph), with code spans found across the whole paragraph.
	const stripProse = (block) => {
		const parts = splitCodeSpans(block);
		for (let p = 0; p < parts.length; p += 2) {
			const last = p === parts.length - 1;
			const strip = (segment) =>
				segment.replace(re, (m, lead, trail, offset, whole) => {
					const after = whole[offset + m.length];
					// A tag at the start of a wrapped line keeps that line break.
					const keepBreak = /[\r\n]/.test(lead) ? lead : "";
					// Before inline code: keep one separating space.
					if (after === undefined && !last) return lead;
					if (after === undefined || after === "\n" || after === "\r") {
						// End of a line: drop the tag and the space before it, but keep
						// two or more trailing spaces (a Markdown hard break).
						return keepBreak + (trail.length >= 2 ? trail : "");
					}
					// "a #tag, b" -> "a, b": no space left before SENTENCE punctuation.
					// Before an apostrophe, quote or bracket the space stays
					// ("see #work's notes" -> "see 's notes" would glue words).
					if (trail === "") return /^[,.;:!?)\]}]/.test(after) ? keepBreak : lead;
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
		return parts.join("");
	};
	const out = [];
	let para = [];
	const flush = () => {
		if (para.length > 0) out.push(stripProse(para.join("\n")));
		para = [];
	};
	// An open fence and the blockquote depth it opened at: a fence inside a
	// callout ends with the callout, closed or not.
	let fence = null;
	let fenceDepth = 0;
	let paraDepth = 0;
	for (const line of text.slice(head.length).split("\n")) {
		// A code block can sit inside a blockquote or callout ("> ```"): test the
		// line without its ">" markers, and track how deep in quotes it is.
		const quote = line.match(/^(?:[ \t]*>)+/);
		const depth = quote ? (quote[0].match(/>/g) || []).length : 0;
		const inner = quote ? line.slice(quote[0].length) : line;
		const marker = inner.match(/^\s*(`{3,}|~{3,})/);
		if (fence && depth < fenceDepth) fence = null;
		if (fence) {
			if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && /^\s*[`~]+\s*$/.test(inner)) fence = null;
			out.push(line);
			continue;
		}
		if (marker) {
			flush();
			fence = marker[1];
			fenceDepth = depth;
			out.push(line);
			continue;
		}
		if (inner.trim() === "") {
			flush();
			out.push(line);
			continue;
		}
		if (/^#{1,6}\s/.test(inner)) {
			flush();
			out.push(stripProse(line));
			continue;
		}
		// A list item, a table row or a change of quote depth starts a new
		// block, so a code span can't reach across it.
		if (/^\s*(?:(?:[-*+]|\d+[.)])\s|\|)/.test(inner) || depth !== paraDepth) flush();
		paraDepth = depth;
		para.push(line);
	}
	flush();
	return head + out.join("\n");
}

/**
 * Split text into [prose, code, prose, code, …, prose]. A code span opens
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
