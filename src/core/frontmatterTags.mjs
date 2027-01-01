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

/**
 * Whether the tags value holds `rawTag` (case-insensitive), compared exactly as
 * removeTagFromTags does, so "would removing it change anything" and "does it
 * remove anything" always agree.
 */
export function hasTag(value, rawTag) {
	const tag = normalizeTag(rawTag).toLowerCase();
	return tagsValueToList(value).some((entry) => entry.toLowerCase() === tag);
}

/**
 * The frontmatter key Obsidian reads tags from: the first own key matching
 * /^tags$/i ("Tags", "TAGS"), else "tags".
 */
export function tagsKey(fm) {
	return Object.keys(fm ?? {}).find((key) => /^tags$/i.test(key)) ?? "tags";
}

/**
 * The value a "key=value" property prompt stores: true/false become booleans
 * and plain decimal numbers become numbers (so checkbox and number properties
 * aren't flagged and compare correctly). A number must round-trip exactly, so
 * "007", "1.0" and "1e5" stay text. A value wrapped in one matching pair of
 * quotes is stored as its inner text, which is how to keep "true" or "3" as text.
 */
export function coercePropertyValue(raw) {
	const text = String(raw ?? "");
	if (text === "true") return true;
	if (text === "false") return false;
	if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(text) && String(Number(text)) === text) return Number(text);
	if (text.length >= 2 && (text[0] === '"' || text[0] === "'") && text[text.length - 1] === text[0]) {
		return text.slice(1, -1);
	}
	return text;
}

// (A file may start with a byte-order mark before its frontmatter, and the
// block may be empty: "---\n---\n". The lazy optional group lets the closer be
// the very next line, as Obsidian reads it.)
const FRONTMATTER = /^\uFEFF?---\r?\n(?:[\s\S]*?\r?\n)??---[ \t]*(?:\r?\n|$)/;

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
		// The space after "##", "-", ">" or "[!note]" is what makes them markup.
		if (BLOCK_PREFIX.test(linePrefix)) return lead;
		// Before a closing emphasis marker the space must go too: "**a #tag**"
		// -> "**a**", because "**a **" no longer renders as bold.
		return /^[,.;:!?)\]}*_~=]/.test(after) ? "" : lead;
	}
	// "a #tag b" -> "a b"; "#tag b" -> "b".
	return lead;
}

// Only block markup before the tag on its line: quote markers, a heading's
// "#" run, a list bullet or number, a task box, a callout's "[!type]".
const BLOCK_PREFIX =
	/^(?:[ \t]*(?:>|#{1,6}(?=[ \t]|$)|[-*+](?=[ \t]|$)|\d+[.)](?=[ \t]|$)|\[.\](?=[ \t]|$)|\[![^\]]*\][+-]?(?=[ \t]|$)))*[ \t]*$/;

/** Whether an edit made text that wasn't frontmatter start with a frontmatter block. */
const becomesFrontmatter = (before, after) => !FRONTMATTER.test(before) && FRONTMATTER.test(after);

// (index 0 is special: lastIndexOf("\n", -1) still looks at position 0.)
const lineStart = (text, index) => (index === 0 ? 0 : text.lastIndexOf("\n", index - 1) + 1);
const lineBefore = (text, index) => text.slice(lineStart(text, index), index);

const MARKUP_TOKEN = /^[ \t]*(>|#{1,6}(?=[ \t]|$)|[-*+](?=[ \t]|$)|\d+[.)](?=[ \t]|$)|\[.\](?=[ \t]|$)|\[![^\]]*\][+-]?(?=[ \t]|$))/;

/**
 * The block markup a line starts with, as a comparable string: quote markers,
 * heading level, list and task markers, a callout's [!type], and whether the
 * rest is a fence or a thematic break ("---").
 */
function blockSignature(line) {
	let rest = line.replace(/\r$/, "");
	const tokens = [];
	for (let m = MARKUP_TOKEN.exec(rest); m; m = MARKUP_TOKEN.exec(rest)) {
		tokens.push(m[1].replace(/^\d+/, "1").replace(/^\[.\]$/, "[ ]"));
		rest = rest.slice(m[0].length);
	}
	if (/^[ \t]*(?:`{3,}|~{3,})/.test(rest)) tokens.push("fence");
	else if (/^[ \t]*([-*_])(?:[ \t]*\1){2,}[ \t]*$/.test(rest)) tokens.push("rule");
	// An HTML block, display math or a comment block starting the line.
	else if (/^[ \t]{0,3}<[a-zA-Z/!?]/.test(rest)) tokens.push("html");
	else if (/^[ \t]*(?:\$\$|%%)/.test(rest)) tokens.push("math");
	return tokens.join(" ");
}

/**
 * What to do with a line after a tag was cut from it, so the note keeps its
 * structure: "edit" (use the new line), "drop" (the line held only the tag:
 * remove it, or the empty line left behind would split its paragraph), or
 * "keep" (leave the tag: the edit would change what the line is, e.g.
 * "#todo - call Bob" becoming a list item, or a bare "-" under a paragraph
 * turning that paragraph into a heading).
 */
function settleLine(oldLine, newLine, prevLine, following = []) {
	const bare = newLine.replace(/\r$/, "");
	const strip = (l) => l.replace(/^(?:[ \t]*>)+/, "").replace(/\r$/, "");
	const nextLine = following[0];
	// The next line with content, past blank lines (which a list item can hold).
	const nextContent = following.find((l) => strip(l).trim() !== "");
	const oldSig = blockSignature(oldLine);
	// Only the tag was there (with no list or task marker to keep as an item).
	if (/^(?:[ \t]*>)*[ \t]*$/.test(bare) && !/[-*+1\]]/.test(oldSig.replace(/\[![^\]]*\]/g, ""))) {
		// Opening a paragraph whose next line is indented 4+ columns: without
		// the tag that line would start an indented code block. Keep the tag.
		// "Blank" here means no paragraph runs on from above: a blank line, or a
		// heading, rule or fence line (which each end a paragraph).
		const prevInnerLine = prevLine === undefined ? "" : strip(prevLine);
		const prevBlank = prevInnerLine.trim() === "" || /^(?:#|fence|rule)/.test(blockSignature(prevInnerLine));
		const nextInner = nextLine === undefined ? "" : nextLine.replace(/^(?:[ \t]*>)+/, "").replace(/\r$/, "");
		if (prevBlank && nextInner.trim() !== "" && columns(nextInner.match(/^[ \t]*/)[0]) >= 4) return "keep";
		// A quoted line whose next line continues the quote lazily (no ">" of
		// its own): without this line's marker that text would leave the quote.
		const quoteDepth = (l) => ((l.match(/^(?:[ \t]*>)+/) || [""])[0].match(/>/g) || []).length;
		if (nextInner.trim() !== "" && quoteDepth(nextLine) < quoteDepth(oldLine)) return "keep";
		return "drop";
	}
	if (blockSignature(newLine) !== oldSig) return "keep";
	if (/^(?:[ \t]*>)*[ \t]*(?:-+|=+|[*+]|\d+[.)])[ \t]*$/.test(bare) && prevLine !== undefined) {
		const prevInner = prevLine.replace(/^(?:[ \t]*>)+/, "");
		if (prevInner.trim() !== "") {
			const prevItem = prevInner.match(/^([ \t]*)(?:[-*+]|\d+[.)])(?:[ \t]|$)/);
			// Under a paragraph line a bare marker would be a setext underline,
			// or an empty ordered item merging into that paragraph.
			if (!prevItem) return "keep";
			// Under a list item it is an empty sibling item, unless it is nested
			// deeper: then it sits inside that item's text and would underline
			// it into a heading. A child item holding only the tag goes.
			const indent = columns(bare.replace(/^(?:[ \t]*>)+/, "").match(/^[ \t]*/)[0]);
			if (indent > columns(prevItem[1])) {
				// …unless lines nested under it follow: dropping it would hand them
				// to the parent item. Then the tag stays.
				const under = nextContent === undefined ? "" : strip(nextContent);
				if (under !== "" && columns(under.match(/^[ \t]*/)[0]) > indent) return "keep";
				return "drop";
			}
		}
	}
	return "edit";
}

/** The width of leading text in columns, a tab reaching the next multiple of 4 (CommonMark). */
function columns(s) {
	let col = 0;
	for (const ch of s) col = ch === "\t" ? col + 4 - (col % 4) : col + 1;
	return col;
}

const lineAt = (text, index) => {
	const start = lineStart(text, index);
	const end = text.indexOf("\n", index);
	return [start, end === -1 ? text.length : end];
};

/**
 * Remove the tag at the given offsets: where Obsidian's metadata cache found
 * it, so code blocks, inline code, callouts and links are excluded by
 * Obsidian's own parser rather than a second one. Returns null, so the caller
 * falls back to removeInlineTag instead of editing the wrong characters, when
 * `offsets` is null (no cache for the file), or the cache describes another
 * version of the text, or the text doesn't hold the tag at an offset, or holds
 * it inside code by the text's own reading.
 *
 * `cacheEnd` is where the cache's last section ends. Obsidian puts it at the
 * end of the text without its trailing blank lines, so a text whose length
 * doesn't fit it has changed since the cache was built (a stale cache could
 * otherwise point into code, or miss a tag typed since). `listRanges` are the
 * cache's list items as [start, end) offsets: an offset on an indented line is
 * trusted only inside one. With `cacheVerified` (the caller proved the cache
 * describes exactly this text) those code checks are skipped: they exist only
 * to catch a stale cache, and Obsidian's reading is the one that counts.
 */
export function removeTagAtOffsets(markdown, rawTag, offsets, cacheEnd, listRanges = [], cacheVerified = false, stats) {
	const tag = normalizeTag(rawTag);
	let text = String(markdown ?? "");
	if (!tag) return text;
	if (!Array.isArray(offsets)) return null; // no cache for this file
	if (typeof cacheEnd === "number") {
		const shortest = text.trimEnd().length;
		const longest = text.replace(/(?:\r?\n[ \t]*)+$/, "").length;
		if (cacheEnd < shortest || cacheEnd > longest) return null;
	}
	// A stale cache could point at `#tag` text that is now inside code: check
	// each offset against the current text too, and bail out if it is.
	const layout = classifyLines(text);
	const at = new RegExp(`#${escapeRegExp(tag)}${TAG_END}([ \\t]*)`, "iuy");
	// Right to left, so earlier offsets stay valid as text is cut.
	const sorted = [...new Set(offsets)].sort((a, b) => b - a);
	for (const off of sorted) {
		if (!Number.isInteger(off) || off < 0 || off >= text.length) return null;
		at.lastIndex = off;
		const m = at.exec(text);
		if (!m || (!cacheVerified && !offsetInProse(layout, off, listRanges))) return null;
		const prev = off > 0 ? text[off - 1] : "\n";
		const isBreak = prev === "\n" || prev === "\r";
		if (!isBreak && !/\s/.test(prev)) return null; // Obsidian never reports that
		const lead = isBreak ? "" : prev;
		const start = off - lead.length;
		const end = off + m[0].length;
		const [os, oe] = lineAt(text, off);
		const next = text.slice(0, start) + tagReplacement(lead, m[1], text[end], lineBefore(text, start)) + text.slice(end);
		const [ls, le] = lineAt(next, start);
		const prevLine = ls === 0 ? undefined : lineBefore(next, ls - 1);
		const following = le < next.length ? next.slice(le + 1).split("\n", 50) : [];
		const verdict = settleLine(text.slice(os, oe), next.slice(ls, le), prevLine, following);
		if (verdict === "keep") {
			// Left in place: removing it would change the note's structure.
			if (stats) stats.kept = (stats.kept ?? 0) + 1;
			continue;
		}
		if (verdict === "edit") {
			text = next;
			continue;
		}
		// "drop": the line goes with one line break (the one after it, or for the
		// last line the one before it, with its \r).
		let cut;
		if (le < next.length) cut = next.slice(0, ls) + next.slice(le + 1);
		else if (ls > 0) cut = next.slice(0, next[ls - 2] === "\r" ? ls - 2 : ls - 1);
		else cut = "";
		// Never let a "---" rule move to the top and turn body text into
		// frontmatter: leave the emptied line in place instead.
		text = becomesFrontmatter(text, cut) ? next : cut;
	}
	return text;
}

/**
 * Read a note line by line the way both removal paths need it. Returns the
 * frontmatter `head`, the body `lines`, and per line either "code" (a fence
 * line or inside a fenced block), "skip" (an HTML block, or indented 4+
 * spaces: indented code or a nested list the text can't tell apart),
 * "unsure" (inline code may be open from an earlier line), or the
 * [prose, code, prose, …] parts of the line.
 */
function classifyLines(text) {
	const fm = text.match(FRONTMATTER);
	const head = fm ? fm[0] : "";
	const lines = text.slice(head.length).split("\n");
	const kinds = [];
	// An open fence and the blockquote depth it opened at: a fence inside a
	// callout ends with the callout, closed or not, and only a line at that
	// depth can close it ("> > ```" inside a callout's code is content).
	let fence = null;
	let fenceDepth = 0;
	let fenceIndent = 0;
	let fenceInList = false;
	let mathBlock = null;
	let mathDepth = 0;
	// Lines the text scan skips can still open an inline code span that runs
	// on into the next lines.
	const skipped = (kind, raw) => {
		if (splitCodeSpans(raw) === null) unsure = true;
		kinds.push(kind);
	};
	// Set by an unmatched backtick: an inline code span may run on through the
	// rest of the paragraph, until a blank line.
	let unsure = false;
	// An HTML block: until a blank line, or for <pre>/<script>/<style>/
	// <textarea> until its closing tag.
	let html = null;
	for (const rawLine of lines) {
		// CRLF notes: classify without the \r ("```bash\r" must still open a fence).
		const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
		const quote = line.match(/^(?:[ \t]*>)+/);
		const depth = quote ? (quote[0].match(/>/g) || []).length : 0;
		const inner = quote ? line.slice(quote[0].length) : line;
		const blank = inner.trim() === "";
		if (blank) unsure = false;
		if (fence && depth < fenceDepth) fence = null;
		// A fence opened inside a list item ends with the item: a line indented
		// less than the item's content leaves it (and is read afresh below).
		if (fence && fenceInList && depth === fenceDepth && !blank && columns(inner.match(/^[ \t]*/)[0]) < fenceIndent) {
			fence = null;
		}
		if (fence) {
			// A closing fence may be indented up to 3 spaces past its opener.
			const close = inner.match(/^([ \t]*)(`{3,}|~{3,})[ \t]*\r?$/);
			if (
				depth === fenceDepth &&
				close &&
				columns(close[1]) <= fenceIndent + 3 &&
				close[2][0] === fence[0] &&
				close[2].length >= fence.length
			) {
				fence = null;
			}
			kinds.push("code");
			continue;
		}
		if (html) {
			if (html === "blank" ? blank : html.test(inner)) html = null;
			skipped("html", rawLine);
			continue;
		}
		// $$ display math (Obsidian doesn't read tags there: code) and %%
		// comment blocks (it does: the text scan skips them, the cache decides).
		// Like a fence, a block opened inside a quote ends with the quote.
		if (mathBlock && depth < mathDepth) mathBlock = null;
		if (mathBlock) {
			if (inner.includes(mathBlock)) mathBlock = null;
			kinds.push(mathBlock === "$$" || inner.includes("$$") ? "code" : "html");
			continue;
		}
		// Indented 4+ columns before anything else (a "    > x" line is indented
		// code, not a quote): an indented code block, or a deeper list level the
		// text can't tell apart.
		if (!blank && columns(line.match(/^[ \t]*/)[0]) >= 4) {
			skipped("indent", rawLine);
			continue;
		}
		// A fence can open after list markers too ("- ```", "> - ```"), with at
		// most 3 spaces before it; a backtick fence's info string can't hold a
		// backtick ("```x``` inline" is inline code, not a fence).
		const open = inner.match(/^((?:[ \t]*(?:[-*+]|\d+[.)])(?=[ \t]))*([ \t]*))(`{3,}|~{3,})(.*)$/);
		if (open && columns(open[2]) <= 3 && !(open[3][0] === "`" && open[4].includes("`"))) {
			fence = open[3];
			fenceDepth = depth;
			fenceIndent = columns(open[1]);
			fenceInList = open[1].length > open[2].length;
			unsure = false;
			kinds.push("code");
			continue;
		}
		// Only now (after the indent and fence checks: "    $$" is indented
		// code) can a line open a $$ or %% block.
		const delim = inner.match(/^[ \t]{0,3}(\$\$|%%)/);
		if (delim && !inner.slice(inner.indexOf(delim[1]) + 2).includes(delim[1])) {
			mathBlock = delim[1];
			mathDepth = depth;
			kinds.push(delim[1] === "$$" ? "code" : "html");
			continue;
		}
		const tagOpen = inner.match(/^[ \t]{0,3}<(\/?)([a-zA-Z][\w-]*|!--)?/);
		if (tagOpen) {
			const name = (tagOpen[2] || "").toLowerCase();
			const raw = ["pre", "script", "style", "textarea"].includes(name) && !tagOpen[1];
			html = raw ? new RegExp(`</${name}>`, "i") : "blank";
			if (raw && html.test(inner.slice(inner.indexOf(">") + 1))) html = null;
			skipped("html", rawLine);
			continue;
		}
		// Indented within a quote ("> " then 4+ columns): the same.
		if (!blank && quote && columns(inner.match(/^[ \t]*/)[0]) >= 5) {
			skipped("indent", rawLine);
			continue;
		}
		// Display math on one line ("$$ x $$"): Obsidian reads no tags in it.
		if (line.includes("$$")) {
			skipped("html", rawLine);
			continue;
		}
		// Inline HTML anywhere on the line (<code>, <kbd>, …) may hold code.
		// An element opened here can run on over the next lines ("<code>\n…"),
		// so the rest of the paragraph is left alone as well.
		if (/<\/?[a-zA-Z][\w-]*(?:\s[^>]*)?>/.test(line)) {
			html = "blank";
			skipped("html", rawLine);
			continue;
		}
		if (unsure) {
			kinds.push("unsure");
			continue;
		}
		// The raw line (with its \r): these parts are joined back into the note.
		const parts = splitCodeSpans(rawLine);
		if (parts === null) unsure = true;
		kinds.push(parts === null ? "unsure" : parts);
	}
	return { head, lines, kinds };
}

/**
 * Whether the character at `offset` is, as far as the text shows, in prose:
 * not frontmatter, not a fenced block, not inline code on its line. Where the
 * text alone can't tell ("unsure", "html") it defers to the cache; an indented
 * line counts only inside a list item the cache knows (a nested item, not an
 * indented code block a same-length edit could have put there).
 */
function offsetInProse(layout, offset, listRanges) {
	let pos = layout.head.length;
	if (offset < pos) return false;
	for (let i = 0; i < layout.lines.length; i++) {
		const len = layout.lines[i].length;
		if (offset <= pos + len) {
			const kind = layout.kinds[i];
			if (kind === "code") return false;
			if (kind === "unsure" || kind === "html") return true;
			if (kind === "indent") return listRanges.some(([s, e]) => offset >= s && offset < e);
			let col = offset - pos;
			for (let p = 0; p < kind.length; p++) {
				if (col < kind[p].length) return p % 2 === 0;
				col -= kind[p].length;
			}
			return true;
		}
		pos += len + 1;
	}
	return false;
}

/**
 * Text-only removal, with no Obsidian cache to go by. Batch remove tag never
 * edits a note with it (it waits for a fresh cache instead of guessing); it
 * only uses it as a detector when the cache's freshness can't be proven (a
 * tag the scan still finds after the offsets edit fails the note). It is also
 * the tested reference for classifyLines.
 *
 * Strips inline `#tag` occurrences by reading the text, cautiously. Matching is
 * case-insensitive like Obsidian's tag pane, and a tag ends where Obsidian
 * ends one ("#work," loses the tag and keeps the comma; "#work-log",
 * "#work/area" and "#work🔥" are different tags and stay). Left alone:
 * frontmatter (edited through processFrontMatter), fenced code blocks
 * (including inside callouts and list items), inline code, and, because an
 * inline code span can wrap over lines, every line from an unmatched
 * backtick to the end of its paragraph. When unsure it keeps the tag: a
 * missed tag is a nuisance, a deleted word of code is damage. Lines without
 * the tag come back byte for byte (Markdown hard breaks survive).
 */
export function removeInlineTag(markdown, rawTag) {
	const tag = normalizeTag(rawTag);
	const text = String(markdown ?? "");
	if (!tag) return text;
	// Only at the start of a line or after whitespace, as Obsidian reads tags:
	// "[[#client]]" and "[intro](#client)" are links to a heading, not tags.
	const re = new RegExp(`(^|\\s)#${escapeRegExp(tag)}${TAG_END}([ \\t]*)`, "giu");
	const { head, lines, kinds } = classifyLines(text);
	const dropped = new Map(); // line index -> its edited (emptied) text
	for (let i = 0; i < lines.length; i++) {
		const parts = kinds[i];
		if (!Array.isArray(parts)) continue;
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
		const edited = parts.join("");
		if (edited === lines[i]) continue;
		// The line above as the note will read: the nearest line not dropped.
		let above = i - 1;
		while (dropped.has(above)) above--;
		const verdict = settleLine(lines[i], edited, above < 0 ? undefined : lines[above], lines.slice(i + 1, i + 51));
		if (verdict === "edit") lines[i] = edited;
		else if (verdict === "drop") dropped.set(i, edited);
	}
	const kept = lines.filter((_, i) => !dropped.has(i));
	// Dropping the last line leaves the one before it ending in a stray \r.
	if (dropped.has(lines.length - 1) && kept.length > 0) kept[kept.length - 1] = kept[kept.length - 1].replace(/\r$/, "");
	const out = head + kept.join("\n");
	if (!becomesFrontmatter(text, out)) return out;
	// A drop moved a "---" rule to the top: leave the emptied lines in place.
	for (const [i, edited] of dropped) lines[i] = edited;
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
		// A backslash-escaped backtick is a literal character, not a span.
		if (line[i] === "\\") {
			prose += line.slice(i, i + 2);
			i += 2;
			continue;
		}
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
