// Fixture-vault INTERACTION harness: bundles the real src/search/*.ts (obsidian
// aliased to a mock) and drives the actual searchers over an on-disk fixture vault
// — "type a query, verify the results" — rather than scanning source strings.
// Catches the search-layer regressions the string-scan tests could not (per-engine
// ordering, ripgrep recall/column parity, diacritics, exclusions).
import assert from "node:assert";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import { buildHarness } from "./harness/build.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const vaultDir = path.join(__dirname, "fixtures", "vault");

const outfile = await buildHarness();
const h = await import(pathToFileURL(outfile).href);
const { loadVaultApp, FileSearcher, ContentSearcher, HeadingSearcher, SymbolSearcher } = h;

const { app } = loadVaultApp(vaultDir);

// --- helpers ------------------------------------------------------------------
function fileSearch(overrides = {}) {
	return new FileSearcher(app).search({
		textTokens: [],
		phrases: [],
		exclusions: [],
		folderIncludes: [],
		pathTerms: [],
		nameTerms: [],
		tags: [],
		properties: [],
		extFilters: [],
		recentPaths: [],
		starredPaths: [],
		includeCanvas: false,
		includePdf: false,
		includeBases: false,
		limit: 50,
		...overrides,
	});
}
const content = new ContentSearcher(app, "rg");
const keyOf = (r) => `${r.file.path}:${r.line}`;

/** Write a throwaway one-file vault with `nLines` dense "gadget sprocket" lines. */
function makeDenseVault(nLines) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vs-recall-"));
	const body = Array.from({ length: nLines }, (_, i) => `gadget sprocket line ${i + 1}`).join("\n");
	fs.writeFileSync(path.join(dir, "Dense.md"), `# Dense\n\n${body}\n`);
	return dir;
}

// --- 1. File search: type a query, get the right note -------------------------
{
	const results = fileSearch({ textTokens: ["roadmap"] });
	assert.ok(results.length > 0, "file search for 'roadmap' returns something");
	assert.equal(results[0].file.basename, "Roadmap", "'roadmap' ranks Roadmap.md first");
}

// --- 1b. Ranking: prefix/full basename match beats a mid-word substring match --
{
	// Both "Launch.md" and "Pre-Launch Checklist.md" fuzzy-match "launch" on the
	// basename, but "Launch" is a full prefix match and must rank above the note
	// where "launch" appears mid-name. Catches a basename-scoring regression that a
	// single-candidate query cannot.
	const results = fileSearch({ textTokens: ["launch"] });
	const launchers = results.filter((r) => ["Launch", "Pre-Launch Checklist"].includes(r.file.basename));
	assert.equal(launchers.length, 2, "both launch-named notes match");
	assert.equal(launchers[0].file.basename, "Launch", "the full-prefix match ranks above the mid-word match");
}

// --- 2. Alias match (frontmatter aliases: [Brainstorm]) -----------------------
{
	const results = fileSearch({ textTokens: ["brainstorm"] });
	const ideas = results.find((r) => r.file.basename === "Ideas");
	assert.ok(ideas, "alias 'brainstorm' matches Ideas.md");
	assert.ok(ideas.aliasMatched, "the Ideas hit is flagged as an alias match");
}

// --- 3. Tag filter (tags: [meeting]) ------------------------------------------
{
	const results = fileSearch({ tags: ["meeting"] });
	assert.ok(
		results.some((r) => r.file.basename === "Meeting Notes"),
		"tag filter #meeting returns the meeting note"
	);
	assert.ok(
		!results.some((r) => r.file.basename === "Ideas"),
		"tag filter #meeting excludes non-meeting notes"
	);
}

// --- 4. Folder exclusion ------------------------------------------------------
{
	const browse = fileSearch({ excludeFolders: ["Archive"] });
	assert.ok(
		!browse.some((r) => r.file.path.startsWith("Archive/")),
		"excludeFolders hides Archive/* from file search"
	);
}

// --- 4b. File search Boolean OR: union of clauses ------------------------------
{
	const orClause = (o) => ({
		textTokens: [],
		phrases: [],
		exclusions: [],
		folderIncludes: [],
		pathTerms: [],
		nameTerms: [],
		tags: [],
		properties: [],
		extFilters: [],
		isStarred: false,
		isBookmarked: false,
		modifiedDays: null,
		createdDays: null,
		...o,
	});
	// "roadmap OR launch": a file matching EITHER clause is returned.
	const results = fileSearch({
		orClauses: [orClause({ textTokens: ["roadmap"] }), orClause({ textTokens: ["launch"] })],
	});
	assert.ok(results.some((r) => r.file.basename === "Roadmap"), "OR clause A (roadmap) is returned");
	assert.ok(results.some((r) => r.file.basename === "Launch"), "OR clause B (launch) is returned");
	// Non-vacuous: neither single clause alone returns the other's match.
	const roadmapOnly = fileSearch({ textTokens: ["roadmap"] });
	assert.ok(!roadmapOnly.some((r) => r.file.basename === "Launch"), "single 'roadmap' clause does not match Launch");
}

// --- 5. Heading search + diacritics plumbing (regression for the diacritics fix) --
{
	const launch = new HeadingSearcher(app).search("launch", { limit: 50 });
	assert.ok(launch.some((r) => r.heading === "Launch plan"), "heading search finds 'Launch plan'");

	const isCafe = (r) => r.file.basename.normalize("NFC") === "Café".normalize("NFC");
	const folded = new HeadingSearcher(app).search("cafe", { ignoreDiacritics: true, limit: 50 });
	const cafe = folded.find((r) => isCafe(r) && r.heading.normalize("NFC") === "Café".normalize("NFC"));
	assert.ok(cafe, "with ignoreDiacritics, 'cafe' matches the '## Café' heading");
	assert.ok(cafe.matchIndices.length > 0, "the folded match highlights real characters (fold actually applied)");

	// Negative complement: with folding OFF (the default), "cafe" only reaches
	// "Café" via the typo fallback, which returns NO highlight indices. If this
	// still produced indices, folding would be silently on regardless of the flag.
	const unfolded = new HeadingSearcher(app).search("cafe", { ignoreDiacritics: false, limit: 50 });
	const unfoldedCafe = unfolded.find((r) => isCafe(r) && r.heading.normalize("NFC") === "Café".normalize("NFC"));
	assert.ok(
		!unfoldedCafe || unfoldedCafe.matchIndices.length === 0,
		"without ignoreDiacritics the fold is genuinely off (no real subsequence highlight)"
	);
}

// --- 6. Symbol outline (active-note structure) --------------------------------
{
	const roadmap = app.vault.getMarkdownFiles().find((f) => f.basename === "Roadmap");
	const outline = new SymbolSearcher(app).search(roadmap, "", 100);
	const headings = outline.filter((s) => s.symbolType === "heading").map((s) => s.text);
	assert.deepEqual(
		headings,
		["Roadmap", "Launch plan", "Risks"],
		"symbol outline lists headings in document order"
	);
}

// --- 7. Content search: multi-token AND, in-process fallback ------------------
{
	const results = await content.search("action item", { useRipgrep: false, includeCanvas: false });
	assert.ok(results.length >= 2, "'action item' matches both notes that use the phrase");
	for (const r of results) {
		const low = r.snippet.toLowerCase();
		assert.ok(low.includes("action") && low.includes("item"), "every content hit contains BOTH tokens (line-level AND)");
	}
	// Non-vacuous AND: Signals.md has "action" and "item" on SEPARATE lines, so an
	// OR (or broken AND) would surface it. A correct line-level AND must not.
	assert.ok(
		!results.some((r) => r.file.path === "Signals.md"),
		"a note with the tokens on different lines is NOT an 'action item' match (real AND)"
	);
	// …and prove that line IS in the index: a single-token search does find it.
	const single = await content.search("action", { useRipgrep: false, includeCanvas: false });
	assert.ok(
		single.some((r) => r.file.path === "Signals.md"),
		"the 'action'-only line is indexed and returned for a single-token query"
	);
}

// --- 7b. Content search Boolean OR: union, in-process fallback ----------------
{
	// "action OR item" is the DNF complement of test 7's AND: every returned line
	// contains action OR item, and Signals.md (tokens on SEPARATE lines) now IS a
	// match because each of its lines satisfies one group.
	const results = await content.search("action OR item", { useRipgrep: false, includeCanvas: false });
	assert.ok(results.length > 0, "'action OR item' returns matches");
	for (const r of results) {
		const low = r.snippet.toLowerCase();
		assert.ok(low.includes("action") || low.includes("item"), "every OR hit contains at least one alternative");
	}
	assert.ok(
		results.some((r) => r.file.path === "Signals.md"),
		"a note with the tokens on different lines IS an 'action OR item' match (union, unlike AND)"
	);
}

// --- 8. Recall: a dense single file is not per-file truncated (fallback) ------
{
	const results = await content.search("widget", { useRipgrep: false, includeCanvas: false, limit: 50 });
	const fromRecall = results.filter((r) => r.file.path === "Recall.md");
	assert.equal(fromRecall.length, 12, "all 12 'widget' lines in Recall.md are returned (no per-file cap)");
}

// --- 8b. Recall boundary (the review's missing coverage): a dense single file
// returns up to the FULL requested limit, far beyond the old per-file caps (single
// 4 / multi 40). NOTE the bounded residual: a file with more than max(limit*10, 500)
// anchor-only lines BEFORE a late multi-token match can still be omitted under rg's
// --max-count — a known, documented limitation, not a silent one.
{
	const dir = makeDenseVault(55);
	try {
		const dense = new ContentSearcher(loadVaultApp(dir).app, "rg");
		const single = await dense.search("gadget", { useRipgrep: false, limit: 50 });
		assert.equal(single.length, 50, "fallback single-token: dense file yields the full limit (old cap was 4)");
		assert.ok(single.every((r) => r.file.path === "Dense.md"), "all matches come from the one dense file");
		const multi = await dense.search("gadget sprocket", { useRipgrep: false, limit: 50 });
		assert.equal(multi.length, 50, "fallback multi-token: dense file yields the full limit (old cap was 40)");
		dense.dispose();
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
}

// --- 9. Long-line retention: a match past column 500 survives (line cap 20000) --
{
	const results = await content.search("sentinelword", { useRipgrep: false, includeCanvas: false });
	assert.ok(
		results.some((r) => r.file.path === "Wide.md"),
		"a token in columns 501-2000 of a long line is still found (fallback line cap is 2000)"
	);
	// …and its snippet is windowed around the match (not the line's first 160
	// chars of padding), so the hit is visible and highlighted.
	const wide = results.find((r) => r.file.path === "Wide.md");
	assert.ok(wide.snippet.toLowerCase().includes("sentinelword"), "wide-line snippet contains the match");
	assert.ok(wide.snippet.length <= 162, "wide-line snippet stays at display width (+ ellipses)");
	assert.ok((wide.matchIndices ?? []).length > 0, "wide-line snippet has highlight indices");
}

// --- 10. Canvas + Base structure search --------------------------------------
{
	const canvas = await content.search("widget", { useRipgrep: false, includeCanvas: true });
	assert.ok(canvas.some((r) => r.engine === "canvas"), "canvas node text is searchable");

	const base = await content.search("revenue", { useRipgrep: false, includeBases: true });
	assert.ok(base.some((r) => r.engine === "base"), "base view/formula text is searchable");
}

// --- 11. Exclusion applies to content search too ------------------------------
{
	const results = await content.search("launch", { useRipgrep: false, excludeFolders: ["Archive"] });
	assert.ok(results.length > 0, "'launch' still matches non-excluded notes");
	assert.ok(!results.some((r) => r.file.path.startsWith("Archive/")), "Archive/* is excluded from content search");
}

// --- 12. Deterministic ordering (compareContentRows is stable) ----------------
{
	const a = (await content.search("launch", { useRipgrep: false })).map(keyOf);
	const b = (await content.search("launch", { useRipgrep: false })).map(keyOf);
	assert.deepEqual(a, b, "identical queries return identically-ordered results");
}

// --- 13. Ripgrep integration: recall, column-parity, and ordering vs fallback --
// Probe rg availability INDEPENDENTLY (not via the searcher) so the ripgrep-specific
// regression coverage can't silently no-op: if rg is installed, the checks are
// mandatory; only a genuinely rg-less machine skips them (loudly).
const rgInstalled = (() => {
	try {
		return spawnSync("rg", ["--version"], { encoding: "utf8" }).status === 0;
	} catch {
		return false;
	}
})();

if (rgInstalled) {
	// Give the bundle a `window.require`/`window.process` so RipgrepSearcher can
	// feature-detect child_process and shell out to rg against the fixture vault.
	globalThis.window = { require: createRequire(import.meta.url), process };
	const rgSearcher = new ContentSearcher(app, "rg");

	const viaRg = await rgSearcher.search("action item", { useRipgrep: true, includeCanvas: false });
	assert.ok(
		viaRg.some((r) => r.engine === "ripgrep"),
		"rg is installed, so ContentSearcher must actually use ripgrep — not silently fall back"
	);
	// Ordered parity (not just set): rg and the fallback must agree on order too,
	// which is exactly what the shared (score, path, line) comparator guarantees.
	const viaFallback = await content.search("action item", { useRipgrep: false, includeCanvas: false });
	assert.deepEqual(
		viaRg.map(keyOf),
		viaFallback.map(keyOf),
		"ripgrep and the in-process fallback return identically-ordered results"
	);

	// Boolean OR parity: rg maps OR to multiple `-e` fixed-string anchors plus a
	// per-group post-filter, which must reproduce the in-process fallback's DNF
	// exactly — same rows, same order (the shared compareContentRows comparator).
	const rgOr = await rgSearcher.search("action OR item", { useRipgrep: true, includeCanvas: false });
	assert.ok(rgOr.some((r) => r.engine === "ripgrep"), "OR search ran through ripgrep");
	assert.ok(rgOr.some((r) => r.file.path === "Signals.md"), "rg OR returns the cross-line Signals.md match");
	const fallbackOr = await content.search("action OR item", { useRipgrep: false, includeCanvas: false });
	assert.deepEqual(
		rgOr.map(keyOf),
		fallbackOr.map(keyOf),
		"ripgrep OR and the in-process fallback return identically-ordered results"
	);

	// Recall fix (#3): with the old per-file --max-count of 4, rg would return only
	// 4 of Recall.md's 12 'widget' lines. (Empirically fails when the fix is reverted.)
	const rgWidget = await rgSearcher.search("widget", { useRipgrep: true, includeCanvas: false, limit: 50 });
	assert.ok(rgWidget.some((r) => r.engine === "ripgrep"), "widget search ran through ripgrep");
	assert.equal(
		rgWidget.filter((r) => r.file.path === "Recall.md").length,
		12,
		"ripgrep returns all 12 dense matches from one file (per-file cap raised)"
	);

	// Column-parity fix (#4): both tokens sit past column 500; with the old
	// --max-columns of 500 they'd fall outside rg's preview and the AND filter drops them.
	const rgWide = await rgSearcher.search("sentinelword deepmatch", { useRipgrep: true, includeCanvas: false });
	assert.ok(rgWide.some((r) => r.engine === "ripgrep"), "wide-line search ran through ripgrep");
	assert.ok(
		rgWide.some((r) => r.file.path === "Wide.md"),
		"ripgrep finds a multi-token match past column 500 (--max-columns aligned to 2000)"
	);

	// Recall boundary under REAL rg: a dense single file returns the full limit
	// through ripgrep too — the old per-file caps (4 single / 40 multi) truncated it.
	const denseDir = makeDenseVault(55);
	try {
		const denseRg = new ContentSearcher(loadVaultApp(denseDir).app, "rg");
		const dSingle = await denseRg.search("gadget", { useRipgrep: true, limit: 50 });
		assert.ok(dSingle.some((r) => r.engine === "ripgrep"), "dense single-token ran through rg");
		assert.equal(dSingle.length, 50, "rg single-token: dense file yields the full limit (old cap was 4)");
		const dMulti = await denseRg.search("gadget sprocket", { useRipgrep: true, limit: 50 });
		assert.equal(dMulti.length, 50, "rg multi-token: dense file yields the full limit (old cap was 40)");
		denseRg.dispose();
	} finally {
		fs.rmSync(denseDir, { recursive: true, force: true });
	}

	// 2.18 exact multi-word mode: a file with 600 lines holding only the longest
	// word, then ONE line with both words. The old anchor + post-filter approach
	// let rg's per-file cap fill with anchor-only lines and return nothing.
	const lateDir = fs.mkdtempSync(path.join(os.tmpdir(), "vs-late-"));
	try {
		const filler = Array.from({ length: 600 }, (_, i) => `sprocketlong filler ${i}`).join("\n");
		fs.writeFileSync(path.join(lateDir, "Late.md"), `# Late\n\n${filler}\ngadget and sprocketlong together\n`);
		// Regex meta characters in words stay literal in exact mode.
		fs.writeFileSync(path.join(lateDir, "Meta.md"), "notes on c++ (beta) release\nc+ beta only\n");
		// A word past column 2,000 of an ordinary long paragraph (old line cap).
		fs.writeFileSync(path.join(lateDir, "Long.md"), `${"word ".repeat(1200)}farpastcolumn end\n`);
		// 7,000 CJK characters (21,000 UTF-8 bytes) then a word: inside the 20,000
		// CHARACTER cap, past a 20,000 BYTE one. Both engines must find and show it.
		fs.writeFileSync(path.join(lateDir, "Cjk.md"), `${"漢".repeat(7000)} cjkneedle\n`);
		fs.writeFileSync(path.join(lateDir, "Overlap.md"), "a foobar line\nplain\n");
		fs.writeFileSync(
			path.join(lateDir, "Five.md"),
			`${Array.from({ length: 600 }, (_, i) => `quintessential ${i}`).join("\n")}\nalpha beta gamma delta quintessential\n`
		);
		// The vault is loaded from disk here, so every fixture is written above.
		const lateRg = new ContentSearcher(loadVaultApp(lateDir).app, "rg");
		const late = await lateRg.search("gadget sprocketlong", { useRipgrep: true, limit: 10 });
		assert.ok(late.some((r) => r.engine === "ripgrep"), "late-match search ran through rg");
		assert.equal(late.length, 1, "rg finds the one line with both words after 600 anchor-only lines");
		assert.equal(late[0].line, 603, "…and it is the right line");
		const reversed = await lateRg.search("sprocketlong gadget", { useRipgrep: true, limit: 10 });
		assert.equal(reversed.length, 1, "word order in the query doesn't matter");
		// Overlapping and repeated words: "foo oob" is in "foobar" (the fallback's
		// includes() says so), and so is "foo foo". The first exact-regex version
		// required separate occurrences and found neither.
		for (const q of ["foo oob", "oob foo", "foo foo", "bar foobar"]) {
			for (const useRipgrep of [true, false]) {
				const hits = await lateRg.search(q, { useRipgrep, limit: 10 });
				assert.deepEqual(hits.map((r) => `${r.file.path}:${r.line}`), ["Overlap.md:1"], `"${q}" matches the overlapping line (useRipgrep=${useRipgrep})`);
			}
		}
		// Five words, one line with all of them after 600 lines holding only one.
		const five = await lateRg.search("alpha beta gamma delta quintessential", { useRipgrep: true, limit: 10 });
		assert.deepEqual(five.map((r) => r.line), [601], "a five-word match after 600 anchor-only lines is found");
		const meta = await lateRg.search("c++ (beta)", { useRipgrep: true, limit: 10 });
		assert.deepEqual(meta.map((r) => r.line), [1], "c++ and (beta) match literally under rg");
		// If the regex escaping were wrong, rg would reject the pattern and the
		// search would quietly fall back to the in-process index.
		assert.ok(meta.every((r) => r.engine === "ripgrep"), "…through ripgrep's regex path, not a fallback");
		const metaFallback = await lateRg.search("c++ (beta)", { useRipgrep: false, limit: 10 });
		assert.deepEqual(metaFallback.map((r) => r.line), [1], "…same as the fallback");
		for (const useRipgrep of [true, false]) {
			const far = await lateRg.search("farpastcolumn", { useRipgrep, limit: 10 });
			assert.equal(far.length, 1, `a word at column 6,000 is found (useRipgrep=${useRipgrep})`);
			assert.ok(far[0].snippet.includes("farpastcolumn"), "…and its snippet shows it");
		}
		for (const useRipgrep of [true, false]) {
			const cjk = await lateRg.search("cjkneedle", { useRipgrep, limit: 10 });
			assert.equal(cjk.length, 1, `a word after 7,000 CJK characters is found (useRipgrep=${useRipgrep})`);
			assert.ok(cjk[0].snippet.includes("cjkneedle"), `…and its snippet shows it (useRipgrep=${useRipgrep})`);
		}
		lateRg.dispose();
	} finally {
		fs.rmSync(lateDir, { recursive: true, force: true });
	}

	// A superseded search must not go on to run ripgrep (where it would kill a
	// newer search's process). A's canvas stage is held until B has finished;
	// then A resumes. Before the fix A ran rg and returned its rows.
	{
		const slow = new ContentSearcher(app, "rg");
		const realCanvas = slow.canvas;
		let releaseA;
		const gateA = new Promise((r) => (releaseA = r));
		let calls = 0;
		slow.canvas = {
			search: async (...args) => {
				if (calls++ === 0) await gateA;
				return realCanvas.search(...args);
			},
		};
		// The modal's generation counter, as SearchController passes it.
		let gen = 0;
		const current = (g) => () => g === gen;
		const a = slow.search("widget", { useRipgrep: true, includeCanvas: true, limit: 50, isCurrent: current(++gen) });
		const rb = await slow.search("launch", { useRipgrep: true, includeCanvas: true, limit: 50, isCurrent: current(++gen) });
		releaseA();
		const ra = await a;
		assert.ok(rb.length > 0, "the newer search gets its results");
		assert.deepEqual(ra, [], "the superseded search stops instead of running rg");
		// The public search() API passes no isCurrent: overlapping calls both
		// answer, on the index AND under ripgrep (a new rg run used to kill the
		// previous one, so the first call came back empty).
		for (const useRipgrep of [false, true]) {
			const [x, y] = await Promise.all([
				slow.search("widget", { useRipgrep, limit: 50 }),
				slow.search("launch", { useRipgrep, limit: 50 }),
			]);
			assert.ok(x.length > 0 && y.length > 0, `overlapping API searches both get results (useRipgrep=${useRipgrep})`);
		}
		slow.dispose();
	}

	rgSearcher.dispose();
	delete globalThis.window;
	console.log("  (ripgrep engine used: recall + column + ordered-parity all enforced against rg)");
} else {
	console.log("  (rg not installed on this machine — ripgrep-specific checks skipped)");
}

content.dispose();
console.log("vault harness tests passed");
