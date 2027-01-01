import assert from "assert";
import { fuzzyMatch } from "../src/core/fuzzy.mjs";
import {
  STARTER_WORKFLOWS,
  createWorkflowPreset,
  ensureStarterWorkflows,
  normalizeWorkflowPresets,
} from "../src/core/workflowPresets.mjs";
import {
  normalizeRankingSettings,
  resolveRankingMode,
} from "../src/core/ranking.mjs";
import { buildFileDecorations } from "../src/core/resultDecorators.mjs";
import {
	buildPreviewExcerpt,
	buildSnippetWindow,
	previewAnchorSource,
	previewAnchorsForLine,
	truncateSafe,
} from "../src/core/previewWindow.mjs";

const presets = normalizeWorkflowPresets([
  { id: "weekly", name: "Weekly review", query: 'tag:weekly modified:7d', mode: "files", pinned: true, rankingMode: "recency" },
  { id: "bad", name: "", query: 42, mode: "nope" },
]);
assert.equal(presets.length, 2, "workflow normalization should keep valid-ish objects and coerce defaults");
assert.equal(presets[0].rankingMode, "recency", "workflow ranking overrides should survive normalization");
assert.equal(presets[1].mode, "files", "invalid workflow modes should fall back to files");
assert.equal(presets[1].name, "Untitled workflow", "blank workflow names should be repaired");

// Two presets whose ids slugify to the same value must not keep a shared id —
// settings pin/remove match by id, so Remove-one would otherwise delete both.
const dupWorkflows = normalizeWorkflowPresets([
  { id: "meeting", name: "Meeting", mode: "files" },
  { id: "Meeting!", name: "Meeting", mode: "files" },
  { id: "meeting", name: "Meeting", mode: "files" },
]);
assert.equal(new Set(dupWorkflows.map((w) => w.id)).size, 3, "colliding workflow ids are re-minted unique");

const starterOnly = ensureStarterWorkflows([]);
assert.equal(starterOnly.length, STARTER_WORKFLOWS.length, "starter workflows should appear when the user has none");
assert.equal(ensureStarterWorkflows(presets).length, presets.length, "real workflows should suppress starter examples");


const created = createWorkflowPreset("Client triage", "content", "> acme", {
  pinned: true,
  profileId: "research",
  rankingMode: "metadata",
});
assert.equal(created.name, "Client triage");
assert.equal(created.mode, "content");
assert.equal(created.pinned, true);
assert.equal(created.profileId, "research");
assert.equal(created.rankingMode, "metadata");

const ranking = normalizeRankingSettings({ mode: "filename", preferOpenFiles: false, ignoreDiacritics: true });
assert.equal(ranking.mode, "filename", "ranking mode should normalize");
assert.equal(ranking.preferOpenFiles, false, "explicit ranking toggles should survive normalization");
assert.equal(ranking.preferStarredFiles, true, "missing ranking toggles should default on");
assert.equal(resolveRankingMode(ranking, "alias"), "alias", "workflow/profile override should win over global ranking mode");
assert.equal(resolveRankingMode(ranking, undefined), "filename", "global ranking mode should be used when no override exists");

const plainAccent = fuzzyMatch("resume", "Résumé");
const ignoredAccent = fuzzyMatch("resume", "Résumé", { ignoreDiacritics: true });
assert.ok(plainAccent && plainAccent.indices.length === 0, "without ignoreDiacritics, accent-only matches should fall back to low-confidence typo scoring");
assert.ok(ignoredAccent && ignoredAccent.indices.length > 0, "ignoreDiacritics should enable direct highlighted fuzzy matches");
assert.ok(ignoredAccent && plainAccent && ignoredAccent.score > plainAccent.score, "accent-insensitive direct matches should outrank typo fallback matches");

const decor = buildFileDecorations({
  parentPath: "Clients/Acme",
  modifiedLabel: "2d ago",
  fileKind: "pdf",
  isStarred: true,
  isBookmarked: false,
  isRecent: false,
  primaryMatch: "alias",
  aliasMatched: true,
  tags: ["client", "urgent"],
  aliases: ["Acme Deck"],
});
assert.ok(decor.badges.includes("Starred"), "decorations should expose starred state");
assert.ok(decor.badges.includes("PDF"), "decorations should expose non-markdown type badges");
assert.equal(decor.reason, "Matched alias", "decorations should produce a human-readable match reason");
assert.equal(decor.reasonNotable, true, "an alias match is a notable reason");
assert.equal(
  buildFileDecorations({ parentPath: "A", primaryMatch: "filename" }).reasonNotable,
  false,
  "the plain filename match is not a notable reason"
);
assert.ok(decor.meta.includes("Clients/Acme"), "decorations should include folder context");
assert.ok(decor.meta.includes("#client"), "decorations should include tags in the meta line");

// Greek final sigma: ς and σ compare equal whichever side has which.
assert.ok(fuzzyMatch("ΟΔΟΣ", "ΟΔΟΣ")?.indices.length === 4, "uppercase Greek word matches itself with highlights");
assert.ok(fuzzyMatch("οδος", "ΟΔΟΣ")?.indices.length === 4, "lowercase σ query matches a final Σ");
assert.ok(fuzzyMatch("κεντρικη οδος", "ΚΕΝΤΡΙΚΗ ΟΔΟΣ"), "multi-word Greek title matches");

// Preview excerpt honours maxChars on a giant single-line note.
{
	const blob = "x".repeat(200000) + " needle " + "y".repeat(200000);
	const ex = buildPreviewExcerpt(blob, { terms: ["needle"] });
	assert.ok(ex.length <= 10000 + 10, "single-line note excerpt stays within budget (got " + ex.length + ")");
	assert.ok(ex.includes("needle"), "excerpt still contains the hit");
	const lined = Array.from({ length: 2000 }, (_, i) => "line " + i + " " + "z".repeat(20)).join("\n");
	const ex2 = buildPreviewExcerpt(lined, { terms: ["line 1500 "] });
	assert.ok(ex2.includes("line 1500 ") && ex2.startsWith("…\nline "), "multi-line excerpt still snaps to whole lines");
}

// Content snippet window: keep the prefix when the match is visible, else centre on it.
{
	const short = "a short line with needle";
	assert.equal(buildSnippetWindow(short, ["needle"]), short, "short lines are returned whole");
	const early = "needle " + "x".repeat(300);
	assert.equal(buildSnippetWindow(early, ["needle"]), early.slice(0, 160), "early match keeps the old prefix behaviour");
	const late = "y".repeat(500) + " needle " + "z".repeat(500);
	const w = buildSnippetWindow(late, ["needle"]);
	assert.ok(w.includes("needle") && w.startsWith("…") && w.endsWith("…"), "late match is windowed with ellipses");
	assert.equal(w.length, 162, "window is width + two ellipses");
	const tail = "y".repeat(500) + " needle";
	const wt = buildSnippetWindow(tail, ["needle"]);
	assert.ok(wt.endsWith("needle") && wt.startsWith("…") && wt.length === 161, "match at the end: window ends at the line end");
	assert.equal(buildSnippetWindow("q".repeat(300), ["absent"]), "q".repeat(160), "no match falls back to the prefix");
}

// Preview excerpt: the selected line wins over stray earlier terms.
{
	const filler = (n, tag) => Array.from({ length: n }, (_, i) => tag + " filler line " + i + " " + "w".repeat(30)).join("\n");
	const note = ["# Title", "invoice mentioned early", filler(400, "a"), "the chosen invoice line", filler(400, "b")].join("\n");
	assert.ok(note.length > 10000, "fixture is a long note");
	const chosenLine = note.split("\n").indexOf("the chosen invoice line") + 1;
	const withLine = buildPreviewExcerpt(note, { focusText: "the chosen invoice line", terms: ["invoice"], line: chosenLine });
	assert.ok(withLine.includes("the chosen invoice line"), "excerpt contains the selected line");
	assert.ok(!withLine.includes("invoice mentioned early"), "excerpt is centred on the selected line, not the stray early term");

	// Duplicated text earlier in the note: the line number, not the text, decides.
	const dup = ["the chosen invoice line", filler(400, "a"), "the chosen invoice line", filler(400, "b")].join("\n");
	const dupLine = dup.split("\n").lastIndexOf("the chosen invoice line") + 1;
	const dupEx = buildPreviewExcerpt(dup, { focusText: "the chosen invoice line", terms: ["invoice"], line: dupLine });
	assert.ok(dupEx.includes("b filler line 0 "), "a duplicated earlier copy of the text does not win over the line number");
	assert.ok(!dupEx.includes("a filler line 0 "), "the early duplicate's neighbourhood is not shown");

	// Without a line, focusText beats an earlier stray term.
	const noLine = buildPreviewExcerpt(note, { focusText: "the chosen invoice line", terms: ["invoice"] });
	assert.ok(noLine.includes("the chosen invoice line"), "focusText beats an earlier stray term");
	// An invalid line falls through to focusText.
	const badLine = buildPreviewExcerpt(note, { focusText: "the chosen invoice line", terms: ["invoice"], line: 99999 });
	assert.ok(badLine.includes("the chosen invoice line"), "an out-of-range line falls back to focusText");
}

// Anchors: the unmarked fragments of a source line, longest first.
assert.deepEqual(
	previewAnchorsForLine("- [ ] finalize **budget** with finance"),
	["with finance", "finalize", "budget"],
	"block marker and inline markup are stripped; fragments are longest-first"
);
assert.deepEqual(previewAnchorsForLine("## Heading here"), ["Heading here"], "heading hashes are stripped");
assert.deepEqual(previewAnchorsForLine("> 1. quoted item"), ["quoted item"], "quote + ordered marker are stripped");
assert.deepEqual(previewAnchorsForLine("a **b** c"), [], "fragments under 4 characters are dropped");

// A snippet window never cuts an emoji (surrogate pair) in half.
{
	const lone = (str) => /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(str.replace(/^…|…$/g, ""));
	// The window starts 40 characters before the match: put the emoji across that edge, and
	// (second text) across the far edge 160 characters on.
	const startCut = "y".repeat(300) + "😀" + "x".repeat(39) + "needle" + "z".repeat(300);
	const endCut = "y".repeat(300) + "needle" + "z".repeat(113) + "😀" + "q".repeat(300);
	for (const [name, text] of [["start", startCut], ["end", endCut]]) {
		const w = buildSnippetWindow(text, ["needle"]);
		assert.ok(w.includes("needle"), "window keeps the match (" + name + " cut)");
		assert.ok(!lone(w), "no lone surrogate at the " + name + " of the window");
	}
	const early = "needle " + "x".repeat(152) + "\u{1F600}" + "x".repeat(50);
	assert.ok(!lone(buildSnippetWindow(early, ["needle"])), "prefix branch never ends with a lone high surrogate");
}

// --- X2-4: preview anchors only hold text that is rendered ---------------------------
{
	const link = previewAnchorsForLine("[the docs](https://example.com/setup/guide) for setup");
	assert.ok(link.includes("the docs") && link.includes("for setup"), "a markdown link gives its label and the text around it");
	assert.ok(!link.some((a) => a.includes("example.com") || a.includes("guide")), "the link target is never an anchor");

	const wiki = previewAnchorsForLine("met [[People/Dana Whitfield|Dana]] at lunch");
	assert.ok(wiki.includes("Dana") && wiki.includes("met") === false, "a wikilink gives its alias (and `met` is under the length floor)");
	assert.ok(!wiki.some((a) => a.includes("People")), "the wikilink target is not an anchor when an alias exists");
	assert.ok(previewAnchorsForLine("see [[Roadmap]] soon").includes("Roadmap"), "a bare wikilink gives its target");

	const tag = previewAnchorsForLine("ship the release #urgent today");
	assert.ok(tag.includes("ship the release") && tag.includes("today"), "a tag splits the line");
	assert.ok(!tag.some((a) => a.includes("urgent")), "the tag is not part of any anchor");

	const url = previewAnchorsForLine("read https://example.com/a/b now please");
	assert.ok(url.includes("read") && url.includes("now please"), "a bare URL splits the line and is dropped");
	assert.ok(!url.some((a) => a.includes("example")), "no anchor holds the URL");

	assert.deepEqual(previewAnchorsForLine("![[diagram.png]] ![alt text](pics/a.png)"), [], "embeds and images contribute nothing");
	assert.ok(previewAnchorsForLine("# Heading words here").includes("Heading words here"), "a heading marker is still stripped");
	assert.ok(previewAnchorsForLine("write C#sharp code now").some((a) => a.includes("C#sharp")), "a # inside a word is not a tag");
}

// --- X2-4: previewAnchorSource falls back when the line is stale ---------------------
{
	const content = "first line\nthe roadmap is here\nthird";
	assert.equal(previewAnchorSource(content, 2, "the roadmap is here", ["roadmap"]), "the roadmap is here", "a line holding the focus text is used");
	assert.equal(previewAnchorSource(content, 2, "gone text", ["ROADMAP"]), "the roadmap is here", "a line holding a term (any case) is used");
	assert.equal(previewAnchorSource(content, 1, "the roadmap is here", ["roadmap"]), "the roadmap is here", "a stale line falls back to the focus text");
	assert.equal(previewAnchorSource(content, 9, "focus", ["roadmap"]), "focus", "a missing line falls back to the focus text");
	assert.equal(previewAnchorSource(content, undefined, "focus", []), "focus", "no line falls back to the focus text");
	assert.equal(previewAnchorSource(content, 1, "", [""]), "", "empty needles never match a line");
}

// --- X2-4: cuts never leave half of an emoji ------------------------------------------
{
	const lone = (str) => /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(str.replace(/^…\n|\n…$/g, ""));
	const blob = "a" + "\u{1F600}".repeat(8000);
	const noHit = buildPreviewExcerpt(blob, { focusText: "nothing", terms: [] });
	assert.ok(!lone(noHit), "the no-hit fallback does not end on a lone high surrogate");
	assert.ok(noHit.length <= 10000, "and stays within the cap");
	// A hit inside an emoji-only blob with no newline to snap to: depending on the parity
	// of the characters around the hit, one or both window edges land inside a pair.
	for (const [before, after] of [[0, 0], [0, 1], [1, 0], [1, 1]]) {
		const mid = "\u{1F600}".repeat(6000) + "x".repeat(before) + "needle" + "x".repeat(after) + "\u{1F600}".repeat(6000);
		const out = buildPreviewExcerpt(mid, { focusText: "needle", terms: [] });
		assert.ok(out.includes("needle"), "the window keeps the hit (" + before + "," + after + ")");
		assert.ok(!lone(out), "neither window edge splits an emoji (" + before + "," + after + ")");
	}
	assert.equal(truncateSafe("abcdef", 3), "abc", "truncateSafe cuts plain text at the limit");
	assert.equal(truncateSafe("ab", 3), "ab", "and leaves short text alone");
	assert.equal(truncateSafe("ab\u{1F600}cd", 3), "ab", "and backs off a cut that would split a pair");
	assert.equal(truncateSafe(undefined, 3), "", "and tolerates a missing value");
}

console.log("phase1 core tests passed");
