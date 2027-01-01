// A slice edge must not fall between the two halves of a surrogate pair (an emoji),
// or the result shows a lone, unrenderable half.
function safeEnd(text, end) {
	if (end < text.length && end > 0) {
		const unit = text.charCodeAt(end - 1);
		if (unit >= 0xd800 && unit <= 0xdbff) return end - 1;
	}
	return end;
}

function safeStart(text, start) {
	if (start > 0 && start < text.length) {
		const unit = text.charCodeAt(start);
		if (unit >= 0xdc00 && unit <= 0xdfff) return start + 1;
	}
	return start;
}

/** The first `max` UTF-16 units of `text`, never ending on half of a surrogate pair. */
export function truncateSafe(text, max) {
	const value = String(text ?? "");
	return value.length <= max ? value : value.slice(0, safeEnd(value, max));
}

function lineStart(text, index) {
	if (index <= 0) return 0;
	const at = text.lastIndexOf("\n", index - 1);
	return at === -1 ? 0 : at + 1;
}

function lineEnd(text, index) {
	const at = text.indexOf("\n", index);
	return at === -1 ? text.length : at;
}

function firstNeedleIndex(haystack, needles) {
	const lower = haystack.toLowerCase();
	let best = -1;
	for (const needle of needles) {
		const clean = String(needle ?? "").trim().toLowerCase();
		if (!clean) continue;
		const at = lower.indexOf(clean);
		if (at !== -1 && (best === -1 || at < best)) best = at;
	}
	return best;
}

/** Offset where the 1-based `line` starts, or -1 when the text has no such line. */
function offsetOfLine(text, line) {
	if (!Number.isInteger(line) || line < 1) return -1;
	let offset = 0;
	for (let n = 1; n < line; n++) {
		const at = text.indexOf("\n", offset);
		if (at === -1) return -1;
		offset = at + 1;
	}
	return offset;
}

/**
 * Cut the part of a long note to render in the preview pane. The window centres on,
 * in order: the start of the selected `line` (1-based) when the caller knows it, the
 * first occurrence of `focusText`, then the earliest of the search `terms`. A stray
 * earlier term therefore cannot pull the window away from the line the user picked.
 */
export function buildPreviewExcerpt(content, { focusText = "", terms = [], line, maxChars = 10000, contextChars = 2500 } = {}) {
	const text = String(content ?? "");
	if (text.length <= maxChars) return text;

	let hit = offsetOfLine(text, line);
	if (hit === -1) hit = firstNeedleIndex(text, [focusText]);
	if (hit === -1) hit = firstNeedleIndex(text, terms);
	if (hit === -1) return text.slice(0, safeEnd(text, maxChars));

	let start = Math.max(0, hit - contextChars);
	let end = Math.min(text.length, start + maxChars);
	if (end === text.length) start = Math.max(0, end - maxChars);

	// Snap each edge to a whole line for a clean excerpt — but only when the
	// newline is close. A huge single-line note (minified/pasted blob) has no
	// newline near the window, so snapping would expand it to the WHOLE line
	// (hundreds of KB handed to MarkdownRenderer on the UI thread). Each edge is
	// judged on its own, so one long line on one side doesn't stop the other side
	// snapping.
	const snappedStart = lineStart(text, start);
	const snappedEnd = lineEnd(text, end);
	if (start - snappedStart <= contextChars) start = snappedStart;
	if (snappedEnd - end <= contextChars) end = snappedEnd;

	// A window edge that was not snapped to a line can still sit inside an emoji.
	start = safeStart(text, start);
	end = safeEnd(text, end);

	const prefix = start > 0 ? "…\n" : "";
	const suffix = end < text.length ? "\n…" : "";
	return `${prefix}${text.slice(start, end).trimStart()}${suffix}`;
}

/**
 * Text fragments of one Markdown source line that survive rendering as a single
 * run of text, longest first (at most 3). The raw line never equals one rendered
 * text node: its block marker (list bullet, task box, quote, heading hashes) is
 * gone and inline markup splits it into several nodes, so the preview looks for
 * these unmarked pieces instead.
 */
export function previewAnchorsForLine(lineText) {
	const rest = String(lineText ?? "").replace(/^\s*(?:>\s*)*(?:[-*+]\s+(?:\[[^\]]\]\s+)?|\d+[.)]\s+|#{1,6}\s+)?/, "");
	// Only the text the preview actually renders can match, and each link, tag or URL
	// is its own element there, so it splits the line. "|" is one of the split
	// characters below and stands for that boundary.
	const rendered = rest
		// Embeds and images render as media, not text.
		.replace(/!\[\[[^\]]*\]\]/g, "|")
		.replace(/!\[[^\]]*\]\([^)]*\)/g, "|")
		// A link shows its label, never its target: [text](target), [[target|alias]], [[target]].
		.replace(/\[([^\]]*)\]\([^)]*\)/g, "|$1|")
		.replace(/\[\[[^\]|]*\|([^\]]*)\]\]/g, "|$1|")
		.replace(/\[\[([^\]]*)\]\]/g, "|$1|")
		.replace(/https?:\/\/[^\s)>\]]+/g, "|")
		// #tag tokens (a tag needs a non-digit; a leading # mid-word is not one).
		.replace(/(^|\s)#[\p{L}\p{N}_/-]*[\p{L}_/-][\p{L}\p{N}_/-]*/gu, "$1|");
	return rendered
		.split(/[*_`~=[\]()!|<>\\]+/)
		.map((part) => part.trim())
		.filter((part) => part.length >= 4)
		.sort((a, b) => b.length - a.length)
		.slice(0, 3);
}

/**
 * The source text the preview should anchor its highlight on. `line` is the result's
 * 1-based line at search time; when the note has changed since, that line may no
 * longer hold the hit, so it is used only while it still contains `focusText` or one
 * of the query `terms` (case-insensitive, empty strings ignored). Otherwise the
 * row's own `focusText` is the anchor.
 */
export function previewAnchorSource(content, line, focusText, terms) {
	const focus = String(focusText ?? "");
	if (!Number.isInteger(line) || line < 1) return focus;
	const text = String(content ?? "").split("\n")[line - 1];
	if (text === undefined) return focus;
	const low = text.toLowerCase();
	const needles = [focus, ...(Array.isArray(terms) ? terms : [])]
		.map((needle) => String(needle ?? "").toLowerCase())
		.filter((needle) => needle.length > 0);
	return needles.some((needle) => low.includes(needle)) ? text : focus;
}

/**
 * Cut a content-search row's display snippet out of its (trimmed, capped) line.
 * Every engine (in-process, worker, ripgrep, canvas, base) returns the whole
 * trimmed line and ContentSearcher windows it here, in ONE place, so the rule
 * can't drift between engines. Previously each engine kept the first 160
 * characters, so a match past column 160 showed a snippet without the match
 * (and nothing highlighted).
 *
 * A match inside the first `width` characters keeps the original behaviour (the
 * line's prefix). Otherwise the window starts `lead` characters before the first
 * matching token, with "…" marking the cut ends.
 */
export function buildSnippetWindow(line, tokens, { width = 160, lead = 40 } = {}) {
	const text = String(line ?? "");
	if (text.length <= width) return text;
	const low = text.toLowerCase();
	let at = -1;
	let len = 0;
	for (const token of Array.isArray(tokens) ? tokens : []) {
		if (!token) continue;
		const i = low.indexOf(token);
		if (i !== -1 && (at === -1 || i < at)) {
			at = i;
			len = token.length;
		}
	}
	if (at === -1 || at + len <= width) return text.slice(0, safeEnd(text, width));
	let start = Math.max(0, at - lead);
	let end = Math.min(text.length, start + width);
	if (end === text.length) start = Math.max(0, end - width);
	end = safeEnd(text, end);
	start = safeStart(text, start);
	return `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
}
