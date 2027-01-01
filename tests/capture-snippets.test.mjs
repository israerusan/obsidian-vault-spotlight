import assert from "assert";
import { insertCapture, captureNotePath } from "../src/core/capture.mjs";
import { normalizeSnippets, createSnippet, expandSnippet } from "../src/core/snippets.mjs";

// --- Capture: append --------------------------------------------------------
assert.equal(insertCapture("", "first"), "first\n", "append to empty note");
assert.equal(insertCapture("a\n", "b"), "a\nb\n", "append keeps single separation");
assert.equal(insertCapture("a", "b"), "a\nb\n", "append adds missing newline");
assert.equal(insertCapture("a\n\n\n", "b"), "a\nb\n", "append collapses trailing blanks");

// --- Capture: prepend (frontmatter-aware) -----------------------------------
assert.equal(insertCapture("body", "top", { mode: "prepend" }), "top\n\nbody", "prepend to top");
const fm = "---\ntag: x\n---\nbody\n";
const prepended = insertCapture(fm, "note", { mode: "prepend" });
assert.ok(prepended.startsWith("---\ntag: x\n---\n"), "prepend preserves frontmatter block");
assert.ok(prepended.includes("note"), "prepend inserts text after frontmatter");
assert.ok(prepended.indexOf("note") < prepended.indexOf("body"), "prepended text precedes body");

// --- Capture: under heading -------------------------------------------------
const doc = "# Journal\n\n## Log\n- existing\n\n## Tasks\n- todo\n";
const underLog = insertCapture(doc, "- new entry", { heading: "Log" });
assert.ok(/- existing\n- new entry/.test(underLog), "insert at end of the Log section");
assert.ok(underLog.indexOf("- new entry") < underLog.indexOf("## Tasks"), "stays within its section");

// 2.18: YAML comments in the frontmatter are not headings. Capturing under "Log"
// used to land between them and break the note's properties.
{
	const fmDoc = "---\n# Log\n# Other\nstatus: active\n---\nbody\n";
	const out = insertCapture(fmDoc, "new entry", { heading: "Log" });
	assert.ok(out.startsWith("---\n# Log\n# Other\nstatus: active\n---\n"), "frontmatter is byte-for-byte intact");
	assert.ok(out.endsWith("## Log\nnew entry\n"), "the capture goes under a new body heading");
	// A fence opened inside a YAML block scalar must not hide the body heading.
	const fenced = insertCapture("---\nnote: |\n  ```\n---\n# Log\nold\n", "new", { heading: "Log" });
	assert.equal(fenced, "---\nnote: |\n  ```\n---\n# Log\nold\nnew\n", "a ``` in the frontmatter doesn't open a body fence");
	const both = insertCapture("---\n# Log\n---\n# Log\nold\n", "new", { heading: "Log" });
	assert.equal(both, "---\n# Log\n---\n# Log\nold\nnew\n", "a real body heading of the same name is used");
}
const missing = insertCapture("# Journal\n", "- captured", { heading: "Inbox" });
assert.ok(missing.includes("## Inbox"), "missing heading is created");
assert.ok(missing.includes("- captured"), "capture preserved when heading missing");

// heading match ignores leading hashes and case
const hashHeading = insertCapture("## log\n- a\n", "- b", { heading: "## Log" });
assert.ok(/- a\n- b/.test(hashHeading), "heading match ignores case and hashes");

// A "# heading" inside a fenced code block must not fool section detection.
const fenced = "## Log\n- a\n\n```\n# not a heading\n```\n\n## Next\n- b\n";
const fencedResult = insertCapture(fenced, "- c", { heading: "Log" });
assert.ok(fencedResult.indexOf("- c") > fencedResult.indexOf("# not a heading"), "capture goes past the code fence");
assert.ok(fencedResult.indexOf("- c") < fencedResult.indexOf("## Next"), "capture stays before the real next heading");
assert.ok(fencedResult.includes("```\n# not a heading\n```"), "code fence content is untouched");
// A ``` line inside a ```` fence is content, not the closer (CommonMark).
{
	const doc4 = "# Log\n- a\n\n````md\n```\n# Log\n````\n\n# Next\n- b\n";
	const out = insertCapture(doc4, "- c", { heading: "Log" });
	assert.ok(out.includes("````md\n```\n# Log\n````"), "four-backtick fence content untouched");
	assert.ok(out.indexOf("- c") > out.lastIndexOf("````") && out.indexOf("- c") < out.indexOf("# Next"), "capture lands after the real fence, before # Next");
}
// Prepend to a note that ends right at the frontmatter closer.
assert.equal(insertCapture("---\ntitle: x\n---", "hello", { mode: "prepend" }), "---\ntitle: x\n---\nhello\n", "prepend after an unterminated closer keeps the closer on its own line");
assert.equal(insertCapture("---\ntitle: x\n---\n", "hello", { mode: "prepend" }), "---\ntitle: x\n---\nhello\n", "prepend to frontmatter-only note");
assert.ok(insertCapture("---\na: 1\n---bar\nbody", "hi", { mode: "prepend" }).startsWith("hi\n"), "a ---bar line is not a frontmatter closer");

// --- Snippets: normalize ----------------------------------------------------
assert.deepEqual(normalizeSnippets(null), [], "non-array normalizes to empty");
const normalized = normalizeSnippets([
	{ id: "a", name: "Sig", body: "Best," },
	{ name: "", body: "x" }, // dropped: no name
	{ name: "Draft", body: "" }, // kept: empty body is a WIP snippet, not data loss
]);
assert.equal(normalized.length, 2, "only nameless snippets are dropped");
assert.equal(normalized[0].name, "Sig", "valid snippet kept");
assert.equal(normalized[1].name, "Draft", "empty-body snippet survives reload");

const created = createSnippet("Greeting", "Hi {{cursor}}");
assert.ok(created.id.length > 0 && created.name === "Greeting", "createSnippet builds a record");
// The id counter restarts on every launch; existing ids must never be re-minted.
{
	const first = createSnippet("Snippet 1", "");
	const taken = [first.id, `sn-9-${Number(first.id.split("-")[2]) + 1}`, `sn-9-${Number(first.id.split("-")[2]) + 2}`];
	const next = createSnippet("Snippet 2", "", taken);
	assert.ok(!taken.includes(next.id), "createSnippet skips ids already in use");
}

// --- Snippets: placeholder expansion ---------------------------------------
const ctx = { date: "2026-07-03", time: "15:30", clipboard: "PASTED", selection: "SEL" };
assert.equal(expandSnippet("On {{date}} at {{time}}", ctx).text, "On 2026-07-03 at 15:30", "date/time expand");
assert.equal(expandSnippet("Paste: {{clipboard}}", ctx).text, "Paste: PASTED", "clipboard expands");
assert.equal(expandSnippet("{{selection}} wrapped", ctx).text, "SEL wrapped", "selection expands");
assert.equal(expandSnippet("no placeholders").text, "no placeholders", "plain body unchanged");
assert.equal(expandSnippet("{{unknown}}").text, "{{unknown}}", "unknown placeholder left intact");
assert.equal(expandSnippet("empty {{clipboard}}").text, "empty ", "missing ctx value → empty string");

// --- Snippets: cursor offset ------------------------------------------------
const cur = expandSnippet("Dear {{cursor}},\nBody");
assert.equal(cur.text, "Dear ,\nBody", "cursor token removed");
assert.equal(cur.cursorOffset, 5, "cursor offset at token position");
assert.equal(expandSnippet("no cursor").cursorOffset, 9, "offset defaults to end when no cursor token");
const both = expandSnippet("{{date}}-{{cursor}}", { date: "2026" });
assert.equal(both.text, "2026-", "date resolves before cursor offset is computed");
assert.equal(both.cursorOffset, 5, "offset accounts for expanded placeholders");
// A literal {{cursor}} arriving via clipboard/selection must not steal the caret.
const clipCursor = expandSnippet("Paste {{clipboard}} end", { clipboard: "x {{cursor}} y" });
assert.equal(clipCursor.text, "Paste x {{cursor}} y end", "clipboard {{cursor}} is kept literal");
assert.equal(clipCursor.cursorOffset, clipCursor.text.length, "no real cursor token → caret at end");
// Only the first {{cursor}} anchors; extras in the body are dropped.
const multi = expandSnippet("a{{cursor}}b{{cursor}}c");
assert.equal(multi.text, "abc", "extra cursor tokens removed");
assert.equal(multi.cursorOffset, 1, "first cursor token anchors the caret");

// --- Inbox note path: always a visible .md note ------------------------------
assert.equal(captureNotePath("Inbox"), "Inbox.md", "extensionless inbox gets .md");
assert.equal(captureNotePath("Notes/Inbox"), "Notes/Inbox.md", "folder path gets .md");
assert.equal(captureNotePath("Inbox.md"), "Inbox.md", ".md is kept");
assert.equal(captureNotePath("INBOX.MD"), "INBOX.MD", ".md is matched case-insensitively");
assert.equal(captureNotePath("  "), "", "blank is empty");
assert.equal(captureNotePath("/Inbox/"), "Inbox.md", "leading and trailing slashes are stripped");
assert.equal(captureNotePath("Notes\\Inbox"), "Notes/Inbox.md", "backslashes become slashes");
assert.equal(captureNotePath("/"), "", "a lone slash is empty");

// --- Capture: BOM, empty frontmatter, CRLF ------------------------------------
{
	const bomNote = "\uFEFF---\nstatus: open\n---\nbody\n";
	const pre = insertCapture(bomNote, "CAP", { mode: "prepend" });
	assert.equal(pre, "\uFEFF---\nstatus: open\n---\nCAP\n\nbody\n", "prepend keeps the BOM first and the properties intact");
	assert.equal(insertCapture(bomNote, "CAP"), "\uFEFF---\nstatus: open\n---\nbody\nCAP\n", "append keeps the BOM first");
	assert.equal(
		insertCapture(bomNote, "CAP", { heading: "Log" }),
		"\uFEFF---\nstatus: open\n---\nbody\n## Log\nCAP\n",
		"heading capture keeps the BOM first"
	);

	const emptyFm = "---\n---\n# Title\n---\nrule\n";
	assert.equal(
		insertCapture(emptyFm, "CAP", { mode: "prepend" }),
		"---\n---\nCAP\n\n# Title\n---\nrule\n",
		"prepend lands after the empty properties block, not after a later rule"
	);
	assert.equal(insertCapture(emptyFm, "CAP"), "---\n---\n# Title\n---\nrule\nCAP\n", "append to an empty-properties note");

	const crlf = "---\r\nstatus: open\r\n---\r\nbody\r\n";
	const crlfPre = insertCapture(crlf, "CAP", { mode: "prepend" });
	assert.equal(crlfPre, "---\r\nstatus: open\r\n---\r\nCAP\r\n\r\nbody\r\n", "CRLF prepend stays all CRLF");
	assert.ok(!/(?<!\r)\n/.test(crlfPre), "no bare LF in the CRLF prepend result");
	const crlfApp = insertCapture("a\r\nb\r\n", "c");
	assert.equal(crlfApp, "a\r\nb\r\nc\r\n", "CRLF append stays all CRLF");
	const crlfHead = insertCapture("# Log\r\nx\r\n# Other\r\n", "CAP", { heading: "Log" });
	assert.equal(crlfHead, "# Log\r\nx\r\nCAP\r\n# Other\r\n", "CRLF heading insert stays all CRLF");
	assert.ok(!/(?<!\r)\n/.test(crlfHead), "no bare LF in the CRLF heading result");
	assert.ok(!/(?<!\r)\n/.test(insertCapture("a\r\nb", "c", { heading: "New" })), "CRLF note with a missing heading stays all CRLF");
	// The section's last line is the file's last line, with no trailing newline.
	assert.equal(
		insertCapture("# Log\r\nitem", "CAP", { heading: "Log" }),
		"# Log\r\nitem\r\nCAP\r\n",
		"CRLF note ending mid-section gets CRLF before the capture"
	);
	assert.equal(
		insertCapture("# Log\nitem", "CAP", { heading: "Log" }),
		"# Log\nitem\nCAP\n",
		"an LF note ending mid-section is unchanged"
	);
}

// --- Snippets: CRLF clipboard keeps the caret offset right ------------------
{
	const crlfSnippet = expandSnippet("{{clipboard}}{{cursor}}!", { clipboard: "a\r\nb" });
	assert.equal(crlfSnippet.text, "a\nb!", "CRLF in a substituted value becomes LF");
	assert.equal(crlfSnippet.cursorOffset, 3, "caret offset counts the line break once");
	assert.equal(expandSnippet("{{selection}}", { selection: "x\ry" }).text, "x\ny", "a lone CR becomes LF");
}

console.log("capture + snippets tests passed");
