import assert from "assert";
import { parseAdvancedQuery } from "../src/core/advancedQuery.mjs";
import { addTagToTags, removeInlineTag, removeTagFromTags, tagsValueToList } from "../src/core/frontmatterTags.mjs";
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
	assert.equal(removeInlineTag("a ` #client b", "client"), "a ` b", "an unclosed backtick is plain text");
	assert.equal(removeInlineTag("`code\n#client\ncode`", "client"), "`code\n#client\ncode`", "an inline code span wrapped over lines is code");
	assert.equal(removeInlineTag("a\n#client\nb", "client"), "a\n\nb", "a tag alone on a line leaves the line (not a join)");
	// Obsidian's tag terminators: an emoji or accent mark makes a different tag.
	for (const other of ["a #client🔥 b", "a #client\u0301 b", "a #clientx b"]) {
		assert.equal(removeInlineTag(other, "client"), other, `a different tag is untouched: ${JSON.stringify(other)}`);
	}
	assert.equal(removeInlineTag("see #client's notes", "client"), "see 's notes", "before an apostrophe the space stays");
	assert.equal(removeInlineTag("a #client. b", "client"), "a. b", "before sentence punctuation the space goes");
	assert.equal(removeInlineTag("a #client  \r\nb", "client"), "a  \r\nb", "a hard break on a CRLF line survives");
	const callout = "> [!example]\n> ```bash\n> echo #client\n> ```\n> text #client";
	assert.equal(removeInlineTag(callout, "client"), "> [!example]\n> ```bash\n> echo #client\n> ```\n> text", "code in a callout is untouched");
	assert.equal(removeInlineTag("- unmatched ` mark\n- #client text ` end", "client"), "- unmatched ` mark\n- text ` end", "a code span doesn't reach across list items");
	assert.equal(removeInlineTag("> ```\n> #client code\nOutside #client", "client"), "> ```\n> #client code\nOutside", "an unclosed fence in a callout ends with the callout");
	assert.equal(removeInlineTag("> quote `x\nafter #client `", "client"), "> quote `x\nafter `", "a code span doesn't reach out of a blockquote");
	assert.equal(removeInlineTag("> # Head #client\n> body", "client"), "> # Head\n> body", "a heading inside a callout is its own block");
	assert.equal(removeInlineTag("- a ` b\n- `#client` c", "client"), "- a ` b\n- `#client` c", "real code in the next list item stays code");
	assert.equal(removeInlineTag("- `a\n- #client `b", "client"), "- `a\n- `b", "a real tag after an unclosed backtick in the previous item goes");
	assert.equal(removeInlineTag("| x ` | y |\n| `#client` | z |", "client"), "| x ` | y |\n| `#client` | z |", "table rows are separate blocks");
	assert.equal(removeInlineTag("a\n#client, b", "client"), "a\n, b", "a wrapped line keeps its break");
	assert.equal(removeInlineTag("x #client\r\ny", "client"), "x\r\ny", "CRLF line ends are kept");
	assert.equal(removeInlineTag("# Title #client\ntext", "client"), "# Title\ntext", "a tag in a heading goes");
	assert.equal(removeInlineTag("`a\n\n#client b`", "client"), "`a\n\nb`", "a blank line ends a paragraph, so no span crosses it");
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

console.log("workflow core tests passed");
