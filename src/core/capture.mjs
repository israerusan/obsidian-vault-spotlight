/**
 * Quick-capture text insertion. Pure string transforms so the modal only has to
 * read the file, call one of these, and write it back — and so the section/
 * frontmatter edge cases are unit-tested rather than discovered in a live vault.
 */

// The closing `---` must be a line of its own (end of line or end of file), so
// a "---bar" line isn't mistaken for the closer. The body is optional (lazily) so
// an empty `---` / `---` block closes at the second rule rather than a later one,
// and a leading byte-order mark still counts as the start of the note.
const FRONTMATTER = /^\uFEFF?---\r?\n(?:[\s\S]*?\r?\n)??---[ \t]*(?:\r?\n|$)/;

/** Normalize a heading string ("## Log", "log") to its comparable text. */
function headingText(line) {
	const match = line.match(/^(#{1,6})\s+(.*?)\s*$/);
	return match ? { level: match[1].length, text: match[2].toLowerCase() } : null;
}

/**
 * Mark which lines sit inside a fenced code block (``` or ~~~), so a "# not a
 * heading" line inside a fence is never treated as a Markdown heading.
 */
function fencedLines(lines) {
	const inFence = new Array(lines.length).fill(false);
	let fence = null; // the active fence { ch, len }, or null
	for (let i = 0; i < lines.length; i++) {
		if (fence === null) {
			const open = lines[i].match(/^\s*(`{3,}|~{3,})/);
			if (open) {
				fence = { ch: open[1][0], len: open[1].length };
				inFence[i] = true;
			}
		} else {
			inFence[i] = true;
			// CommonMark: a closing fence is the same character, at least as long as
			// the opener, with nothing but whitespace after it. So a ``` line inside
			// a ```` block is content, not the end of the block.
			const close = lines[i].match(/^\s*(`{3,}|~{3,})\s*$/);
			if (close && close[1][0] === fence.ch && close[1].length >= fence.len) fence = null;
		}
	}
	return inFence;
}

/** Append `text` to the end of `existing`, guaranteeing clean separation. */
function appendToEnd(existing, text, eol = "\n") {
	if (existing.trim().length === 0) return `${text}${eol}`;
	const trimmedEnd = existing.replace(/\s*$/, "");
	return `${trimmedEnd}${eol}${text}${eol}`;
}

/** Insert `text` at the top, after a YAML frontmatter block if one exists. */
function prependToTop(existing, text, eol = "\n") {
	const startsWithBreak = (s) => s.startsWith("\n") || s.startsWith("\r\n");
	const fm = existing.match(FRONTMATTER);
	if (fm) {
		// A note that ends right at the closing `---` (no trailing newline) must
		// still get the capture on its own line, or the closer becomes "---text"
		// and the frontmatter stops parsing.
		const head = fm[0].endsWith("\n") ? fm[0] : `${fm[0]}${eol}`;
		const rest = existing.slice(fm[0].length);
		if (rest.length === 0) return `${head}${text}${eol}`;
		return `${head}${text}${eol}${startsWithBreak(rest) ? "" : eol}${rest}`;
	}
	return `${text}${eol}${startsWithBreak(existing) ? "" : eol}${existing}`;
}

/**
 * Insert `text` at the end of the section owned by `heading`. When the heading
 * is missing, the capture is appended under a freshly created heading so it is
 * never silently dropped.
 */
function insertUnderHeading(existing, text, heading, eol = "\n") {
	const wanted = heading.replace(/^#+\s*/, "").trim().toLowerCase();
	const lines = existing.split("\n");
	// YAML comments ("# Log") inside the frontmatter look like headings. Mark the
	// whole block as off-limits, or the capture lands inside the properties and
	// Obsidian can no longer parse them. Fences are computed on the body only, so
	// a ``` inside a YAML value can't "open" a fence over the real headings.
	const fm = existing.match(FRONTMATTER);
	const fmLines = fm ? Math.min(fm[0].replace(/\r?\n$/, "").split("\n").length, lines.length) : 0;
	const inFence = [...new Array(fmLines).fill(true), ...fencedLines(lines.slice(fmLines))];
	let headingLine = -1;
	let headingLevel = 0;
	for (let i = 0; i < lines.length; i++) {
		if (inFence[i]) continue;
		const h = headingText(lines[i]);
		if (h && h.text === wanted) {
			headingLine = i;
			headingLevel = h.level;
			break;
		}
	}
	if (headingLine === -1) {
		const withHeading = appendToEnd(existing, `## ${heading.replace(/^#+\s*/, "").trim()}`, eol);
		return appendToEnd(withHeading.replace(/\r?\n$/, ""), text, eol);
	}

	// Find the end of the section: the next heading of the same or higher level
	// (ignoring headings that live inside fenced code blocks).
	let end = lines.length;
	for (let i = headingLine + 1; i < lines.length; i++) {
		if (inFence[i]) continue;
		const h = headingText(lines[i]);
		if (h && h.level <= headingLevel) {
			end = i;
			break;
		}
	}
	// Trim trailing blank lines inside the section, then insert.
	let insertAt = end;
	while (insertAt > headingLine + 1 && lines[insertAt - 1].trim() === "") insertAt--;
	// Lines keep their trailing "\r" (split on "\n" only), so the inserted line
	// carries its own in a CRLF note. The last line of a note with no trailing
	// newline has none, so give it one or the join below writes a bare "\n".
	if (eol === "\r\n" && insertAt > 0 && !lines[insertAt - 1].endsWith("\r")) lines[insertAt - 1] += "\r";
	lines.splice(insertAt, 0, eol === "\r\n" ? `${text}\r` : text);
	return lines.join("\n").replace(/\s*$/, "") + eol;
}

/**
 * Produce new file content with `text` captured into `existing`.
 *
 * @param {string} existing current file content ("" for a new note)
 * @param {string} text the captured line
 * @param {{ mode?: "append" | "prepend", heading?: string }} [options]
 */
export function insertCapture(existing, text, options = {}) {
	const original = typeof existing === "string" ? existing : "";
	const line = String(text ?? "").trim();
	if (line.length === 0) return original;
	// Work on the note without its byte-order mark and put it back afterwards, so
	// it stays the first character and the properties stay properties.
	const bom = original.startsWith("\uFEFF") ? "\uFEFF" : "";
	const base = bom ? original.slice(1) : original;
	// A note whose first line break is CRLF gets CRLF breaks, not a mixed file.
	const firstBreak = base.indexOf("\n");
	const eol = firstBreak > 0 && base[firstBreak - 1] === "\r" ? "\r\n" : "\n";
	let result;
	if (options.heading && options.heading.trim().length > 0) {
		result = insertUnderHeading(base, line, options.heading, eol);
	} else {
		result = options.mode === "prepend" ? prependToTop(base, line, eol) : appendToEnd(base, line, eol);
	}
	return bom + result;
}

/**
 * The vault path a capture's "Inbox note" setting resolves to: trimmed, with
 * backslashes as slashes, no leading or trailing slash, and a `.md` extension
 * (Obsidian hides files with other extensions, so a bare "Inbox" would write to
 * a file nobody can see). Returns "" when nothing usable is left.
 *
 * @param {string} raw
 */
export function captureNotePath(raw) {
	const path = String(raw ?? "")
		.trim()
		.replace(/\\/g, "/")
		.replace(/^\/+|\/+$/g, "")
		.trim();
	if (path.length === 0) return "";
	return /\.md$/i.test(path) ? path : `${path}.md`;
}
