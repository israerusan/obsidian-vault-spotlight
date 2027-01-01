import assert from "assert";
import { parseAdvancedQuery } from "../src/core/advancedQuery.mjs";
import { addTagToTags, coercePropertyValue, hasTag, removeInlineTag, removeTagAtOffsets, removeTagFromTags, tagsKey, tagsValueToList } from "../src/core/frontmatterTags.mjs";
import { buildMocMarkdown } from "../src/core/resultMarkdown.mjs";

const parsed = parseAdvancedQuery('"launch plan" -archive in:Projects name:roadmap tag:client prop:status=active modified:7d created:30d is:starred ext:md');
assert.deepEqual(parsed.phrases, ["launch plan"], "quoted phrases should be parsed");
assert.deepEqual(parsed.exclusions, ["archive"], "negative tokens should be parsed");
assert.deepEqual(parsed.folderIncludes, ["projects"], "in: folder filters should be parsed");
assert.deepEqual(parsed.nameTerms, ["roadmap"], "name: terms should be parsed");
assert.deepEqual(parsed.tags, ["client"], "tag: should map to tag filters");
assert.deepEqual(parsed.properties, [{ key: "status", value: "active" }], "prop: should map to property filters");
assert.equal(parsed.modifiedDays, 7, "modified:N should parse days");
assert.equal(parsed.createdDays, 30, "created:N should parse days");
assert.equal(parsed.isStarred, true, "is:starred should parse");
assert.deepEqual(parsed.extFilters, ["md"], "ext: should parse");

// Tag-list helpers are used inside app.fileManager.processFrontMatter, which
// owns the YAML serialization — they only transform the tags VALUE, so both
// inline and block-style frontmatter survive untouched.
assert.deepEqual(tagsValueToList(["work", "client"]), ["work", "client"], "array tags pass through");
assert.deepEqual(tagsValueToList("work, client"), ["work", "client"], "comma-string tags are split");
assert.deepEqual(tagsValueToList("#work"), ["work"], "hash prefixes are stripped");
assert.deepEqual(tagsValueToList(undefined), [], "missing tags become an empty list");

assert.deepEqual(removeTagFromTags(["work", "client"], "client"), ["work"], "should remove tag from list");
assert.equal(removeTagFromTags(["client"], "Client"), null, "emptied list signals property deletion");
assert.deepEqual(removeTagFromTags(["work"], "missing"), ["work"], "removing an absent tag is a no-op");

const inlineStripped = removeInlineTag("Body #client here\nAnd #client", "client");
assert.ok(!inlineStripped.includes("#client"), "should remove inline tag occurrences");
assert.ok(inlineStripped.includes("Body") && inlineStripped.includes("here"), "should keep surrounding text");
assert.ok(removeInlineTag("See #clients list", "client").includes("#clients"), "must not clip longer tags");
// 2.18: only real inline tags. Frontmatter, fenced and inline code are left alone,
// case doesn't matter, punctuation ends a tag, and untouched lines keep their bytes.
{
	const note = [
		"---",
		'title: "#client meeting"',
		"---",
		"Met #Client, then #client-log and #client/acme.",
		"hard break here  ",
		"```",
		"#client",
		"```",
		"keep `#client` in code",
		"(#client) end #client",
		"Go to [[#client]], [[#client|alias]] or [intro](#client).",
	].join("\n");
	const out = removeInlineTag(note, "client").split("\n");
	assert.equal(out[1], 'title: "#client meeting"', "frontmatter text is untouched");
	assert.equal(out[3], "Met, then #client-log and #client/acme.", "case-insensitive; punctuation ends the tag; longer tags stay");
	assert.equal(out[4], "hard break here  ", "a Markdown hard break on another line survives");
	assert.equal(out[6], "#client", "fenced code is untouched");
	assert.equal(out[8], "keep `#client` in code", "inline code is untouched");
	assert.equal(out[9], "(#client) end", "a tag at the end of a line goes; text glued to ( is not a tag");
	assert.equal(out[10], "Go to [[#client]], [[#client|alias]] or [intro](#client).", "heading links and anchors are untouched");
	assert.equal(removeInlineTag("#client first", "client"), "first", "a tag at the start of a line goes with its space");
	assert.equal(removeInlineTag("#client #client x #Client", "client"), "x", "back-to-back tags all go");
	assert.equal(removeInlineTag("a #client b  ", "client"), "a b  ", "a hard break on the edited line survives");
	assert.equal(removeInlineTag("a #client  ", "client"), "a  ", "…also when the tag ends the line");
	assert.equal(removeInlineTag("``code ` #client`` stays", "client"), "``code ` #client`` stays", "a double-backtick span holding a backtick is code");
	// The text fallback is cautious: after an unmatched backtick (a code span
	// may wrap onto later lines) the rest of the paragraph is left alone.
	for (const keep of [
		"a ` #client b",
		"- unmatched ` mark\n- #client text ` end",
		"> quote `x\nafter #client `",
		"- `a\n- #client `b",
		"> text `\n> # Heading #client\n> text `",
		"> `a\n#client b`",
		"text `a\n2. #client b`",
		"x ` | y\n--|--\n`#client` | z",
	]) {
		assert.equal(removeInlineTag(keep, "client"), keep, `unsure, so kept: ${JSON.stringify(keep)}`);
	}
	assert.equal(removeInlineTag("a ` b\n\nc #client", "client"), "a ` b\n\nc", "a blank line ends the caution");
	const doc = "```markdown\n> [!note]\n> ```js\n> x\n> ```\n#client example\n```\nreal #client";
	assert.equal(removeInlineTag(doc, "client"), "```markdown\n> [!note]\n> ```js\n> x\n> ```\n#client example\n```\nreal", "a quoted fence inside a top-level code block is content");
	assert.equal(removeInlineTag("> - ```\n>   #client\n>   ```\nout #client", "client"), "> - ```\n>   #client\n>   ```\nout", "a fence after a list marker");
	assert.equal(removeInlineTag("- #client, d", "client"), "- , d", "the space after a list marker stays");
	assert.equal(removeInlineTag("`code\n#client\ncode`", "client"), "`code\n#client\ncode`", "an inline code span wrapped over lines is code");
	assert.equal(removeInlineTag("a\n#client\nb", "client"), "a\nb", "a line holding only the tag goes, so the paragraph stays whole");
	// Obsidian's tag terminators: an emoji or accent mark makes a different tag.
	for (const other of ["a #client🔥 b", "a #client\u0301 b", "a #clientx b"]) {
		assert.equal(removeInlineTag(other, "client"), other, `a different tag is untouched: ${JSON.stringify(other)}`);
	}
	assert.equal(removeInlineTag("see #client's notes", "client"), "see 's notes", "before an apostrophe the space stays");
	assert.equal(removeInlineTag("a #client. b", "client"), "a. b", "before sentence punctuation the space goes");
	assert.equal(removeInlineTag("a #client  \r\nb", "client"), "a  \r\nb", "a hard break on a CRLF line survives");
	const callout = "> [!example]\n> ```bash\n> echo #client\n> ```\n> text #client";
	assert.equal(removeInlineTag(callout, "client"), "> [!example]\n> ```bash\n> echo #client\n> ```\n> text", "code in a callout is untouched");
	assert.equal(removeInlineTag("> ```\n> #client code\nOutside #client", "client"), "> ```\n> #client code\nOutside", "an unclosed fence in a callout ends with the callout");
	assert.equal(removeInlineTag("> # Head #client\n> body", "client"), "> # Head\n> body", "a heading inside a callout is its own block");
	assert.equal(removeInlineTag("- a ` b\n- `#client` c", "client"), "- a ` b\n- `#client` c", "real code in the next list item stays code");
	assert.equal(removeInlineTag("| x ` | y |\n| `#client` | z |", "client"), "| x ` | y |\n| `#client` | z |", "table rows are separate blocks");
	assert.equal(removeInlineTag("> ```\n> > ```\n> #client\n> ```\nout #client", "client"), "> ```\n> > ```\n> #client\n> ```\nout", "a deeper quoted fence line inside a callout's code is content");
	assert.equal(removeInlineTag("a\n#client, b", "client"), "a\n, b", "a wrapped line keeps its break");
	assert.equal(removeInlineTag("x #client\r\ny", "client"), "x\r\ny", "CRLF line ends are kept");
	assert.equal(removeInlineTag("# Title #client\ntext", "client"), "# Title\ntext", "a tag in a heading goes");
	assert.equal(removeInlineTag("`a\n\n#client b", "client"), "`a\n\nb", "a blank line ends a paragraph, so no span crosses it");
}

const moc = buildMocMarkdown([
	{ link: "[[Projects/Roadmap]]", folder: "Projects", tags: ["client"], snippet: "Launch plan" },
	{ link: "[[Meetings/Kickoff]]", folder: "Meetings", tags: ["client"], snippet: "Kickoff notes" },
], { title: "Client Index", groupBy: "folder", includeSnippets: true });
assert.ok(moc.includes("# Client Index"), "MOC should include title");
assert.ok(moc.includes("## Projects") && moc.includes("## Meetings"), "MOC should group by folder");
assert.ok(moc.includes("Launch plan"), "MOC should include snippets when requested");

assert.deepEqual(addTagToTags(["client"], "client"), ["client"], "adding existing tag should be idempotent");
assert.deepEqual(addTagToTags(["Client"], "client"), ["Client"], "idempotence is case-insensitive");
assert.deepEqual(addTagToTags(undefined, "client"), ["client"], "should create the tags list when missing");
assert.deepEqual(addTagToTags(["work"], "client"), ["work", "client"], "should append new tags");

// removeTagAtOffsets: the batch action's main path, at the offsets Obsidian's
// metadata cache reports. This note and its offsets are what Obsidian 1.15
// reported live (code in callouts, inline code, a span across list items,
// [[#heading]] links and "#vsprobe🔥" are not tags, so they aren't listed).
{
	const note =
		"---\ntags: [vsprobe]\n---\n> [!example]\n> ```bash\n> echo #vsprobe\n> ```\n> text #vsprobe\n\n- a ` b\n- `#vsprobe` c\n- #VSprobe, d\nsee #vsprobe's #vsprobe🔥 [[#vsprobe]] `x #vsprobe`";
	assert.equal(
		removeTagAtOffsets(note, "vsprobe", [76, 111, 127]),
		"---\ntags: [vsprobe]\n---\n> [!example]\n> ```bash\n> echo #vsprobe\n> ```\n> text\n\n- a ` b\n- `#vsprobe` c\n- , d\nsee 's #vsprobe🔥 [[#vsprobe]] `x #vsprobe`",
		"only the reported occurrences go"
	);
	assert.equal(removeTagAtOffsets("#a #a x", "a", [3, 0]), "x", "several offsets, any order");
	assert.equal(removeTagAtOffsets("x #a  \r\ny", "a", [2]), "x  \r\ny", "a CRLF hard break survives");
	assert.equal(removeTagAtOffsets("x #a", "a", []), "x #a", "no offsets, no change");
	assert.equal(removeTagAtOffsets("x #ab", "a", [2]), null, "stale: a longer tag there now");
	assert.equal(removeTagAtOffsets("x #a", "a", [9]), null, "stale: past the end");
	assert.equal(removeTagAtOffsets("x#a", "a", [1]), null, "stale: not a tag boundary");
	assert.equal(removeTagAtOffsets("hello #a", "a", [1]), null, "stale: text moved");
	assert.equal(removeTagAtOffsets("`  #a`", "a", [3]), null, "stale: the offset is in inline code now");
	assert.equal(removeTagAtOffsets("```\n #a\n```", "a", [5]), null, "stale: the offset is in a code block now");
	assert.equal(removeTagAtOffsets("---\ntags: x\n---\n #a", "a", [1]), null, "stale: the offset is in frontmatter");
	assert.equal(removeTagAtOffsets("hello #a", "a", null), null, "no cache: fall back");
	// cacheEnd: the cache's last section end, matching the text's length without
	// trailing blank lines (values as Obsidian 1.15 reported them live).
	assert.equal(removeTagAtOffsets("a #t\n\n", "t", [2], 4), "a\n\n", "fresh: trailing blank lines don't count");
	assert.equal(removeTagAtOffsets("# H\n\n- a\n- #t   \n\n\n", "t", [11], 16), "# H\n\n- a\n-   \n\n\n", "fresh: trailing spaces on the last line count");
	assert.equal(removeTagAtOffsets("a #t and #t", "t", [2], 4), null, "stale: a tag typed since");
	assert.equal(removeTagAtOffsets("`x\n #t\n`", "t", [4], 3), null, "stale: an offset now inside a wrapped code span");
	assert.equal(removeTagAtOffsets("    #t", "t", [4], 2), null, "stale: an offset now inside indented code");
	assert.equal(removeTagAtOffsets("plain", "t", [], 5), "plain", "fresh and no such tag: nothing to do");
	// An indented line is trusted only inside a list item the cache knows.
	assert.equal(removeTagAtOffsets("    #t", "t", [4], 6), null, "same-length edit into indented code: refused");
	// A nested child item holding only the tag goes: a bare "-" inside the
	// parent's text would underline it into a heading.
	assert.equal(removeTagAtOffsets("- a\n\t- #t", "t", [7], 9, [[0, 3], [4, 9]]), "- a", "a nested tag-only item goes");
	assert.equal(removeTagAtOffsets("- Project\n\t- #t\n- next", "t", [13], 22, [[0, 9], [10, 15], [16, 22]]), "- Project\n- next", "…in the middle of a list too");
	assert.equal(removeInlineTag("- Project\n  - #t\n- next", "t"), "- Project\n- next", "space-nested, text scan");
	assert.equal(removeInlineTag("1. parent\n   1. #t", "t"), "1. parent", "ordered nested");
	assert.equal(removeInlineTag("> - Project\n>   - #t", "t"), "> - Project", "nested in a quote");
	assert.equal(removeTagAtOffsets("- a\n\t- #t x", "t", [7], 11, [[0, 3], [4, 11]]), "- a\n\t- x", "a nested item with other text keeps its text");
	// Dropping a line never turns body text into frontmatter.
	assert.equal(removeInlineTag("#t\n---\nSome text\n---\nmore", "t"), "\n---\nSome text\n---\nmore", "text scan: the emptied first line stays");
	assert.equal(removeTagAtOffsets("#t\n---\nSome text\n---\nmore", "t", [0], 25), "\n---\nSome text\n---\nmore", "offsets: the same");
	assert.equal(removeTagAtOffsets("#t\nbody", "t", [0], 7), "body", "a tag-only first line goes");
	// A nested tag-only item with lines nested under it stays (dropping it would
	// hand them to the parent).
	const kids = "- parent\n  - #t\n    child\n- next";
	assert.equal(removeTagAtOffsets(kids, "t", [13], kids.length, [[0, 8], [9, 25], [26, 32]]), kids, "offsets: children keep their item");
	assert.equal(removeInlineTag(kids, "t"), kids, "text scan: the same");
	// A quoted tag-only line with a lazy continuation after it keeps the quote.
	assert.equal(removeInlineTag("> #t\ncontinued", "t"), "> #t\ncontinued", "lazy quote continuation: tag stays");
	assert.equal(removeTagAtOffsets("> #t\ncontinued", "t", [2], 14), "> #t\ncontinued", "…on the offsets path too");
	assert.equal(removeInlineTag("> a\n> #t\n> b", "t"), "> a\n> b", "a quoted line with a quoted next line still goes");
	// Children past a blank line count too.
	const looseKids = "- parent\n  - #t\n\n    child\n- next";
	assert.equal(removeInlineTag(looseKids, "t"), looseKids, "loose nested item keeps its tag");
	assert.equal(removeTagAtOffsets(looseKids, "t", [13], looseKids.length, [[0, 8], [9, 25], [26, 32]]), looseKids, "…offsets path");
	// Round-10 minors.
	assert.equal(removeInlineTag("# Heading\n#t\n    indented\n", "t"), "# Heading\n#t\n    indented\n", "under a heading: no new indented code");
	assert.equal(removeInlineTag("#t <div>\nfoo\n", "t"), "#t <div>\nfoo\n", "no new HTML block");
	assert.equal(removeInlineTag("#t $$x$$\n", "t"), "#t $$x$$\n", "no new display math");
	assert.ok(removeInlineTag("$$\n#t\n$$\n", "t").includes("#t"), "the text scan leaves $$ math alone");
	assert.ok(removeInlineTag("%%\n#t\n%%\n", "t").includes("#t"), "…and %% comments");
	assert.equal(removeInlineTag("$$\nx\n$$\nafter #t", "t"), "$$\nx\n$$\nafter", "math ends at its closer");
	assert.ok(removeInlineTag("    $$\n\n```\n$$\n#t\n```", "t").includes("#t"), "an indented $$ is code, not a math opener");
	assert.equal(removeInlineTag("$$ #t $$", "t"), "$$ #t $$", "one-line display math");
	{
		// A cache proven fresh is trusted where the text scan would hesitate.
		const t = "Some text\n    #x more\n\nclean #x here\n";
		const o = [t.indexOf("#x more"), t.indexOf("#x here")];
		assert.equal(removeTagAtOffsets(t, "x", o, t.trimEnd().length, []), null, "unverified: refused");
		assert.equal(removeTagAtOffsets(t, "x", o, t.trimEnd().length, [], true), "Some text\n    more\n\nclean here\n", "verified: Obsidian decides");
		assert.equal(removeTagAtOffsets(t, "x", [o[0] + 1], t.trimEnd().length, [], true), null, "verified still checks the tag is there");
		const stats = {};
		const q = "> #t\ncontinued";
		assert.equal(removeTagAtOffsets(q, "t", [2], q.length, [], true, stats), q, "lazy quote line kept");
		assert.equal(stats.kept, 1, "…and counted, so the batch can say so");
		const { batchReason } = await import("../src/core/batchReason.mjs");
		assert.equal(batchReason("a.md", new Error("boom")), "a.md: boom");
		assert.equal(batchReason("a.md", new Error("a.md: already said")), "a.md: already said", "no double path");
		assert.equal(
			batchReason("a.md", new Error("YAMLException: bad indentation (3:1)\n\n 2 | secret: x\n---^")),
			"a.md: bad indentation (3:1)",
			"one line, no class name, no frontmatter excerpt"
		);
		assert.equal(
			batchReason("a.md", new Error("EACCES: permission denied, open 'C:\\Users\\someone\\vault\\a.md'")),
			"a.md: EACCES: permission denied, open '…'",
			"no absolute path (it would show the account name)"
		);
		assert.equal(batchReason("a.md", { odd: 1 }), "a.md: unknown error", "never [object Object]");
		assert.equal(batchReason("a.md", "x".repeat(300)).length, "a.md: ".length + 158, "capped");
		const none = {};
		removeTagAtOffsets("a #t b", "t", [2], 6, [], true, none);
		assert.equal(none.kept, undefined, "a plain removal keeps nothing");
	}
	assert.ok(removeInlineTag("> $$\n```\n$$\n#t\n```", "t").includes("#t"), "a $$ block in a quote ends with the quote");
	assert.equal(removeInlineTag("\uFEFF---\ntitle: \"hello #t world\"\n---\nbody #t", "t"), "\uFEFF---\ntitle: \"hello #t world\"\n---\nbody", "BOM frontmatter is frontmatter");
	// Obsidian reads tags in %% comments (verified live), so the cache path removes them there.
	assert.equal(removeTagAtOffsets("%%\n#t x\n%%", "t", [3], 10), "%%\nx\n%%", "a %% comment tag Obsidian reported");
	assert.equal(removeTagAtOffsets("$$\n#t x\n$$", "t", [3], 10), null, "a $$ offset is refused (Obsidian never reports one)");
	const tabKids = "- a\n\t- #t\n\t\t- child\n- b";
	assert.equal(removeTagAtOffsets(tabKids, "t", [7], tabKids.length, [[0, 3], [4, 19], [10, 19], [20, 23]]), tabKids, "tab-nested children too");
	// A tag-only line opening a paragraph above an indented line stays (else
	// that line would become an indented code block).
	assert.equal(removeInlineTag("text\n\n#t\n    continued line", "t"), "text\n\n#t\n    continued line", "no new indented code");
	// Text-scan fence and backtick caution.
	assert.ok(removeInlineTag("- ```\n  code\n```\n#t text\n```", "t").includes("#t text"), "a column-0 fence ends the list item's fence and opens a new one");
	assert.ok(removeInlineTag("press <kbd>x</kbd> then `run\n#t now` x `y`", "t").includes("#t now"), "a backtick opened on an HTML line");
	// The text scan leaves a paragraph alone after inline HTML (it may run on).
	assert.ok(removeInlineTag("text <code>\n#t\n</code>", "t").includes("#t"), "multi-line inline HTML");
	assert.equal(removeInlineTag("a <br>\nb\n\nc #t", "t"), "a <br>\nb\n\nc", "…until the paragraph ends");
	assert.equal(removeTagAtOffsets("x <code>a</code> #t", "t", [17], 19), "x <code>a</code>", "a line with inline HTML: Obsidian decides");
	// Markup survives on both paths: headings, callout titles, emphasis, and no
	// bare "-" left under a paragraph (that would make it a setext heading).
	const both = (input, offsets, expected, why) => {
		assert.equal(removeTagAtOffsets(input, "t", offsets), expected, `offsets: ${why}`);
		assert.equal(removeInlineTag(input, "t"), expected, `text scan: ${why}`);
	};
	both("## #t, notes", [3], "## , notes", "a heading keeps the space after ##");
	both("> ## #t: x", [5], "> ## : x", "a quoted heading too");
	both("> [!note] #t, x", [10], "> [!note] , x", "a callout title keeps its space");
	both("**important #t**", [12], "**important**", "bold still closes");
	both("*it #t* x", [4], "*it* x", "italic still closes");
	both("~~old #t~~", [6], "~~old~~", "strikethrough still closes");
	both("==hl #t==", [5], "==hl==", "highlight still closes");
	both("Title\n- #t", [8], "Title\n- #t", "no setext underline: the tag stays");
	both("- a\n- #t", [6], "- a\n-", "under a list item a bare marker is just an empty item");
	both("para\n\n- #t", [8], "para\n\n-", "after a blank line too");
	// A line's block structure never changes: the tag stays instead.
	both("#t - call Bob", [0], "#t - call Bob", "no new list item");
	both("#t 2024. year", [0], "#t 2024. year", "no new ordered list");
	both("#t > x", [0], "#t > x", "no new quote");
	both("#t # x", [0], "#t # x", "no new heading");
	both("a\n\n#t ---", [3], "a\n\n#t ---", "no new rule");
	both("#t ```js", [0], "#t ```js", "no new fence");
	both("- #t - x", [2], "- #t - x", "no new nested list");
	both("text\n1. #t", [8], "text\n1. #t", "no empty ordered item merging into a paragraph");
	both("#t notes", [0], "notes", "ordinary text after a line-start tag is fine");
	// A line holding only the tag goes entirely, so its paragraph stays whole.
	both("para\n#t\nmore", [5], "para\nmore", "the line goes");
	both("para\r\n#t\r\nmore", [6], "para\r\nmore", "CRLF: the line goes with its \\r\\n");
	both("para\r\n#t", [6], "para", "CRLF: the last line goes with the break before it");
	both("> a\n> #t\n> b", [6], "> a\n> b", "a quoted line too");
	both("- a\n- #t", [6], "- a\n-", "a list item stays (as an empty item)");
	// CRLF fences are fences.
	for (const keep of ["~~~\r\n#t in code\r\n~~~\r\n", "Notes\r\n\r\n```bash\r\necho hi\r\n\r\ngit commit #t\r\n```\r\n"]) {
		assert.ok(removeInlineTag(keep, "t").includes("#t"), `CRLF code is kept: ${JSON.stringify(keep)}`);
	}
	assert.equal(removeTagAtOffsets("~~~\r\n#t in code\r\n~~~\r\n", "t", [5]), null, "a stale offset in CRLF code is refused");
}

// The text scan's caution: it never touches code it can't rule out.
{
	for (const keep of [
		"para\n\n    echo #t",
		"\\`a` #t `b`",
		"```x``` is inline\n\n```\necho #t\n```",
		"```\n    ```\necho #t\n```",
		"<pre>\n#t\n</pre>",
		"<div>\n#t\n</div>",
		"```\n\t```\n#t\n```",
		"text\n\n    > #t\n",
		"text <code> #t </code>",
		"a <kbd>#t</kbd> b",
		"> quote\n>     code #t",
	]) {
		const out = removeInlineTag(keep, "t");
		assert.ok(out.includes("#t"), `code is kept: ${JSON.stringify(keep)} -> ${JSON.stringify(out)}`);
	}
	assert.equal(removeInlineTag("```x``` is inline #t", "t"), "```x``` is inline", "inline triple backticks are a code span, not a fence");
	assert.equal(removeInlineTag("<pre>x</pre>\n\nafter #t", "t"), "<pre>x</pre>\n\nafter", "a one-line <pre> ends on its line");
	assert.equal(removeInlineTag("- ```\n  #t\n  ```\nout #t", "t"), "- ```\n  #t\n  ```\nout", "a list fence closes at its own indent");
	assert.equal(removeTagAtOffsets("a ` b\n- `x` #a y", "a", [12]), "a ` b\n- `x` y", "after an unmatched backtick the text can't tell: Obsidian decides");
}

// Batch add/remove tag must use the key Obsidian reads ("Tags", "TAGS"), not just "tags".
assert.equal(tagsKey({ Title: 1, Tags: [] }), "Tags", "a differently-cased tags key is the tags key");
assert.equal(tagsKey({}), "tags", "no tags key: the lowercase default");
assert.equal(tagsKey({ TAGS: 1, tags: 2 }), "TAGS", "the first matching key wins");
assert.equal(tagsKey(undefined), "tags", "no frontmatter object: the default");

// hasTag compares exactly as removeTagFromTags does, so the properties step can skip notes it would not change.
assert.ok(hasTag(["a", "b"], "a"), "array membership");
assert.ok(hasTag("a, b", "b"), "comma string membership");
assert.ok(hasTag(["#Work"], "work"), "case and # are normalised like removeTagFromTags");
assert.ok(hasTag(["a"], "#A"), "the wanted tag is normalised too");
assert.ok(!hasTag(["ab"], "a"), "a longer tag is not the tag");
assert.ok(!hasTag(["a/b"], "a"), "a nested tag is not the tag");
assert.ok(!hasTag(undefined, "a"), "no tags value");
for (const [value, tag] of [[["a", "b"], "a"], ["x, Y", "y"], [["z"], "a"], [undefined, "a"], [["ab"], "a"]]) {
	// "Removal would change the list" is exactly "the list shrinks".
	const after = removeTagFromTags(value, tag);
	assert.equal(hasTag(value, tag), (after === null ? 0 : after.length) !== tagsValueToList(value).length, "hasTag agrees with whether removal changes anything");
}

// Typed property values keep their type unless quoted.
assert.strictEqual(coercePropertyValue("true"), true);
assert.strictEqual(coercePropertyValue("false"), false);
assert.strictEqual(coercePropertyValue("3"), 3);
assert.strictEqual(coercePropertyValue("-2.5"), -2.5);
assert.strictEqual(coercePropertyValue("007"), "007", "leading zeros stay text");
assert.strictEqual(coercePropertyValue("1.0"), "1.0", "a number that doesn't round-trip stays text");
assert.strictEqual(coercePropertyValue("1e5"), "1e5", "exponents stay text");
assert.strictEqual(coercePropertyValue("True"), "True", "only lowercase true/false");
assert.strictEqual(coercePropertyValue('"true"'), "true", "quotes keep a boolean as text");
assert.strictEqual(coercePropertyValue("'3'"), "3", "single quotes keep a number as text");
assert.strictEqual(coercePropertyValue('"'), '"', "a lone quote is text");
assert.strictEqual(coercePropertyValue("active"), "active");
assert.strictEqual(coercePropertyValue(""), "");

// Frontmatter detection follows Obsidian: an empty block counts, so a later "---" rule is body text.
{
	const empty = "---\n---\nbody #a\n\n---\n\nmore #a";
	assert.equal(removeInlineTag(empty, "a"), "---\n---\nbody\n\n---\n\nmore", "empty block: text after it is body, not properties");
	// Through removeTagAtOffsets with a hand-built offset (the cache-driven path).
	const at = empty.indexOf("#a");
	assert.equal(removeTagAtOffsets(empty, "a", [at]), "---\n---\nbody\n\n---\n\nmore #a", "empty block: the body offset is editable");
	assert.equal(
		removeInlineTag("\uFEFF---\n---\nbody #a\n---\nmore #a", "a"),
		"\uFEFF---\n---\nbody\n---\nmore",
		"BOM + empty block"
	);
	assert.equal(
		removeInlineTag("\uFEFF---\ntags: [a]\n---\nbody #a", "a"),
		"\uFEFF---\ntags: [a]\n---\nbody",
		"BOM + frontmatter: properties untouched, body edited"
	);
	assert.equal(
		removeInlineTag("---\r\ntags: [a]\r\n---\r\nbody #a\r\n", "a"),
		"---\r\ntags: [a]\r\n---\r\nbody\r\n",
		"CRLF block"
	);
	assert.equal(removeInlineTag("---\r\n---\r\nbody #a\r\n", "a"), "---\r\n---\r\nbody\r\n", "CRLF empty block");
}

console.log("workflow core tests passed");
