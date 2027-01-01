import assert from "assert";
import { fuzzyMatch } from "../src/core/fuzzy.mjs";
import { parseAdvancedQuery, parseContentQuery } from "../src/core/advancedQuery.mjs";

// --- fuzzyMatch (the real implementation, not a copy) ---

const meeting = fuzzyMatch("meet", "Team Meeting Notes");
assert.ok(meeting && meeting.score > 0, "fuzzy match should score meeting");
assert.ok(meeting.indices.length === 4, "fuzzy match should return highlight indices");

const miss = fuzzyMatch("zzqx", "Team Meeting Notes");
assert.equal(miss, null, "non-matching query returns null");

const prefix = fuzzyMatch("team", "Team Meeting Notes");
const scattered = fuzzyMatch("tmn", "Team Meeting Notes");
assert.ok(prefix && scattered && prefix.score > scattered.score, "prefix match should outrank scattered match");

const typo = fuzzyMatch("dashbaord", "Dashboard");
assert.ok(typo && typo.score > 0, "typo within tolerance should still match");
assert.deepEqual(typo.indices, [], "typo fallback returns no highlight indices");

const shortTypo = fuzzyMatch("dax", "dog");
assert.equal(shortTypo, null, "short queries get no typo tolerance");

// An empty (or whitespace-only) query is "no match", not a truthy zero-score
// object: callers treat a falsy return as "skip", and a {score:0} would slip
// through that guard as a spurious zero-relevance hit.
assert.equal(fuzzyMatch("", "Anything"), null, "empty query is not a match");
assert.equal(fuzzyMatch("   ", "Anything"), null, "whitespace-only query is not a match");

// --- diacritic folding keeps highlight indices aligned to the ORIGINAL string ---
// Accented strings are assembled from char codes so the precomposed vs
// decomposed distinction is unambiguous in source (an editor could otherwise
// silently normalize a literal accent and defeat the point of the test).
const ACUTE_E = String.fromCharCode(0x00e9); // precomposed "é"
const COMBINING_ACUTE = String.fromCharCode(0x0301); // combining accent

// Precomposed: "caf" + é + " note". Folding the accent to "e" is
// length-preserving, but the returned indices must still index the ORIGINAL
// string ("note" at 5..8).
const precomposedText = "caf" + ACUTE_E + " note";
const precomposed = fuzzyMatch("note", precomposedText, { ignoreDiacritics: true });
assert.ok(precomposed && precomposed.score > 0, "precomposed accent matches when folding");
assert.deepEqual(precomposed.indices, [5, 6, 7, 8], "indices map onto the original precomposed string");

// Decomposed: "cafe" + combining acute + " note". The mark collapses away when
// folded, so a naive folded index is off by one; the map must land the
// highlight on "note" (original offsets 6..9), NOT the shifted " not". This is
// the macOS-supplied (NFD) filename case from the review.
const decomposedText = "cafe" + COMBINING_ACUTE + " note";
const decomposed = fuzzyMatch("note", decomposedText, { ignoreDiacritics: true });
assert.ok(decomposed && decomposed.score > 0, "decomposed accent matches when folding");
assert.deepEqual(decomposed.indices, [6, 7, 8, 9], "folded->original index map corrects the NFD shift");
assert.deepEqual(
	decomposed.indices.map((i) => decomposedText[i]),
	["n", "o", "t", "e"],
	"highlights the real characters, not shifted ones"
);

// The non-folded path is unchanged: an accented query matches its own text.
const noFold = fuzzyMatch("caf" + ACUTE_E, precomposedText);
assert.ok(noFold && noFold.score > 0, "non-folded path unaffected");

// --- parseAdvancedQuery (backs tokenizeQuery; prefixes are stripped upstream) ---

const parsed = parseAdvancedQuery("project #work @status:done");
assert.deepEqual(parsed.textTokens, ["project"]);
assert.deepEqual(parsed.tags, ["work"]);
assert.deepEqual(parsed.properties, [{ key: "status", value: "done" }]);

// textTokensRaw mirrors textTokens but preserves the ORIGINAL case, so the
// "Create <name>" dead-end row builds a filename with the user's capitalization
// (and without the filter fragments) instead of force-lowercasing it.
const cased = parseAdvancedQuery("Meeting Notes 2026 #project");
assert.deepEqual(cased.textTokens, ["meeting", "notes", "2026"], "textTokens stay lowercased for matching");
assert.deepEqual(cased.textTokensRaw, ["Meeting", "Notes", "2026"], "textTokensRaw preserves typed case and drops the #tag");
assert.equal(cased.textTokensRaw.join(" "), "Meeting Notes 2026", "create-row name keeps case, strips filters");

const extParsed = parseAdvancedQuery("report ext:pdf ext:canvas");
assert.deepEqual(extParsed.extFilters, ["pdf", "canvas"]);
assert.deepEqual(extParsed.textTokens, ["report"]);

// A ">" that survives prefix-stripping (e.g. escaped "!>foo") is literal text,
// not a mode trigger — the double-strip bug regression test.
const literal = parseAdvancedQuery(">foo");
assert.deepEqual(literal.textTokens, [">foo"], "leading > must not be re-stripped");

const zeroDays = parseAdvancedQuery("notes modified:0");
assert.equal(zeroDays.modifiedDays, 1, "modified:0 should clamp to the last 24 hours, not exclude everything");

// Highlight indices must stay anchored to the ORIGINAL string even when a char's
// lowercase form is longer than one code unit (Turkish "İ" U+0130 → "i" + U+0307).
// A bulk toLowerCase() would shift every index after such a char (and overrun end).
const turkishI = fuzzyMatch("stan", "İstanbul");
assert.deepEqual(turkishI.indices, [1, 2, 3, 4], "İstanbul: 'stan' highlights s,t,a,n (not shifted right)");
const leadingI = fuzzyMatch("a", "İa");
assert.deepEqual(leadingI.indices, [1], "İa: 'a' highlights index 1, not an out-of-range 2");
assert.ok(
	fuzzyMatch("stan", "İstanbul").indices.every((i) => i < "İstanbul".length),
	"no highlight index may exceed the original string length"
);

// The lowercase/fold fast path is guarded to ASCII only: outside ASCII an
// equal-length transform is NOT a 1:1 index map, and taking the fast path there
// would change matches or misplace highlights. These pin the two proven cases.
//
// Greek context-sensitive final sigma: "ΑΣ".toLowerCase() === "ας" (final sigma
// U+03C2, same length), but a typed σ is U+03C3. A whole-string-lowercase fast
// path would make this miss; the per-character path folds Σ→σ and matches.
const finalSigma = fuzzyMatch("σ", "ΑΣ");
assert.ok(finalSigma && finalSigma.indices.length === 1 && finalSigma.indices[0] === 1, "Greek final sigma Σ still matches a typed σ");

// A composed char that folds to a non-diacritic combining mark (kept) beside a
// standalone diacritic that folds to nothing: net length is preserved, yet the
// original indices shift. The highlight for 'x' must point at its real index (1),
// not slide onto the trailing mark.
const cancel = fuzzyMatch("x", "آx´", { ignoreDiacritics: true });
assert.ok(cancel && cancel.indices.length === 1 && cancel.indices[0] === 1, "cancelling fold expand/contract keeps the highlight on the real char");

// --- Boolean OR (parseAdvancedQuery) ---

// No OR: orClauses is null and every flat field is populated exactly as before,
// so existing consumers are byte-for-byte unchanged.
const noOr = parseAdvancedQuery("foo bar");
assert.equal(noOr.orClauses, null, "a query without OR has orClauses null");
assert.deepEqual(noOr.textTokens, ["foo", "bar"], "no-OR flat fields unchanged");

// OR splits into clauses; flat fields mirror clause 0; orClauses holds all.
const orQuery = parseAdvancedQuery("foo OR bar");
assert.ok(Array.isArray(orQuery.orClauses) && orQuery.orClauses.length === 2, "foo OR bar -> two clauses");
assert.deepEqual(orQuery.orClauses[0].textTokens, ["foo"], "clause 0 is foo");
assert.deepEqual(orQuery.orClauses[1].textTokens, ["bar"], "clause 1 is bar");
assert.deepEqual(orQuery.textTokens, ["foo"], "flat fields mirror clause 0");

// AND survives inside a clause: (foo AND bar) OR baz.
const mixed = parseAdvancedQuery("foo bar OR baz");
assert.equal(mixed.orClauses.length, 2, "foo bar OR baz -> two clauses");
assert.deepEqual(mixed.orClauses[0].textTokens, ["foo", "bar"], "clause 0 keeps AND");
assert.deepEqual(mixed.orClauses[1].textTokens, ["baz"], "clause 1 is baz");

// Filters split across clauses too.
const tagOr = parseAdvancedQuery("tag:a OR tag:b");
assert.deepEqual(tagOr.orClauses[0].tags, ["a"], "tag clause 0");
assert.deepEqual(tagOr.orClauses[1].tags, ["b"], "tag clause 1");

// A quoted "OR" is a literal phrase, not a separator.
const quotedOr = parseAdvancedQuery('"OR" note');
assert.equal(quotedOr.orClauses, null, "quoted OR does not split");
assert.deepEqual(quotedOr.phrases, ["or"], "quoted OR is a phrase");
assert.deepEqual(quotedOr.textTokens, ["note"], "note stays a text token");

// Lowercase "or" is an ordinary text token (natural language), not a separator.
const lowerOr = parseAdvancedQuery("cats or dogs");
assert.equal(lowerOr.orClauses, null, "lowercase or does not split");
assert.deepEqual(lowerOr.textTokens, ["cats", "or", "dogs"], "lowercase or is text");

// Empty trailing/leading/double OR collapses to no-OR.
assert.equal(parseAdvancedQuery("foo OR").orClauses, null, "trailing OR collapses");
assert.equal(parseAdvancedQuery("OR foo").orClauses, null, "leading OR collapses");
assert.deepEqual(parseAdvancedQuery("foo OR").textTokens, ["foo"], "trailing OR keeps foo");

// --- parseContentQuery (content-engine DNF split) ---

assert.deepEqual(parseContentQuery("a OR b").groups, [["a"], ["b"]], "a OR b -> two groups");
assert.deepEqual(parseContentQuery("a OR b").tokens, ["a", "b"], "union of tokens for highlighting");
assert.deepEqual(parseContentQuery("a b").groups, [["a", "b"]], "a b -> one AND group");
assert.deepEqual(parseContentQuery("A OR B").groups, [["a"], ["b"]], "uppercase OR separates, tokens lowercased");
assert.deepEqual(parseContentQuery("cats or dogs").groups, [["cats", "or", "dogs"]], "lowercase or is a token");
assert.deepEqual(parseContentQuery("   ").groups, [], "blank query -> no groups");
assert.deepEqual(parseContentQuery("foo OR").groups, [["foo"]], "trailing OR drops the empty group");
// Quoted phrases: the quote marks are syntax, not part of the token.
assert.deepEqual(parseContentQuery('"launch plan"').groups, [["launch plan"]], "quoted phrase is one token without quotes");
assert.deepEqual(parseContentQuery('"Launch Plan" q3').groups, [["launch plan", "q3"]], "phrase + word AND group");
assert.deepEqual(parseContentQuery('cats "OR" dogs').groups, [["cats", "or", "dogs"]], 'quoted "OR" stays a literal term');
assert.deepEqual(parseContentQuery('"a b" OR c').groups, [["a b"], ["c"]], "phrase in an OR group");
assert.deepEqual(parseContentQuery('"unclosed phr').groups, [["unclosed phr"]], "unclosed quote: rest is the phrase");
assert.deepEqual(parseContentQuery('say"hi').groups, [['say"hi']], "mid-word quote stays literal");
assert.deepEqual(parseContentQuery('""').groups, [], "empty quotes -> no groups");

// --- Contiguous-run highlight (S4) ---
// The query occurring as a run wins over the leftmost scattered letters, and the
// run scores at least what the scattered alignment did.
assert.deepEqual(
	fuzzyMatch("plan", "Project launch plan").indices,
	[15, 16, 17, 18],
	"'plan' highlights the word 'plan', not P..l a..n scattered over three words"
);
{
	const stripe = fuzzyMatch("api", "Stripe payment API");
	const rapid = fuzzyMatch("api", "Rapid prototyping");
	assert.ok(stripe && rapid && stripe.score > rapid.score, "'api' ranks the note containing the word API above a scattered match");
	assert.deepEqual(stripe.indices, [15, 16, 17], "'api' highlights the API word");
	// A word-start occurrence beats an earlier mid-word one.
	assert.deepEqual(fuzzyMatch("plan", "explanation plan").indices, [12, 13, 14, 15], "a word-start run is preferred over a mid-word one");
	// Only a scattered subsequence exists: unchanged leftmost alignment.
	assert.deepEqual(fuzzyMatch("tmn", "Team Meeting Notes").indices, [0, 3, 10], "no contiguous run: leftmost alignment kept");
	// Typo results still carry no indices.
	assert.deepEqual(fuzzyMatch("dashbaord", "Dashboard").indices, [], "typo match keeps indices: []");
}

// --- typos: false (S6) ---
assert.equal(fuzzyMatch("test", "Rest API/Auth.md", { typos: false }), null, "typos:false returns null instead of a typo match");
assert.ok(fuzzyMatch("test", "Rest API/Auth.md"), "…while the default still tolerates the one-edit folder name");
assert.ok(fuzzyMatch("dashbaord", "Dashboard"), "default typo tolerance is unchanged");
assert.ok(fuzzyMatch("api", "Rest API/Auth.md", { typos: false }), "typos:false still matches a real subsequence");
{
	// Greek and Turkish matching stays intact on the optimised paths.
	const sigma = fuzzyMatch("οδοσ", "ΟΔΟΣ");
	assert.ok(sigma && sigma.indices.length === 4, "Greek final sigma: ΟΔΟΣ matches οδοσ");
	const istanbul = fuzzyMatch("stan", String.fromCharCode(0x130) + "stanbul");
	assert.deepEqual(istanbul.indices, [1, 2, 3, 4], "Turkish İ keeps highlights aligned");
}

// --- Differential: new allocation-free typoFallback / lowerWithMap vs the old ones ---
{
	const { typoFallbackInternal, lowerWithMapInternal, boundedLevenshtein } = await import("../src/core/fuzzy.mjs");

	// Reference copies of the implementations this replaced, verbatim.
	const refFoldFinalSigma = (s) => (s.indexOf("ς") === -1 ? s : s.replace(/ς/g, "σ"));
	const refTypoFallback = (q, text) => {
		if (q.length < 4) return null;
		const tolerance = q.length <= 5 ? 1 : q.length <= 9 ? 2 : 3;
		let best = Infinity;
		for (const word of text.toLowerCase().split(/[\s\-_/]+/)) {
			if (!word) continue;
			if (Math.abs(word.length - q.length) > tolerance) continue;
			const d = boundedLevenshtein(q, word, tolerance);
			if (d < best) best = d;
			if (best === 0) break;
		}
		if (best > tolerance) return null;
		return { score: Math.max(1, 8 - best * 2), indices: [] };
	};
	const NON_ASCII = /[^\x00-\x7f]/;
	const refLowerWithMap = (value) => {
		const str = String(value);
		const bulk = str.toLowerCase();
		if (bulk.length === str.length && !NON_ASCII.test(str)) return { folded: bulk, map: null };
		let folded = "";
		const map = [];
		for (let i = 0; i < str.length; i++) {
			const piece = refFoldFinalSigma(str[i].toLowerCase());
			for (let j = 0; j < piece.length; j++) {
				folded += piece[j];
				map.push(i);
			}
		}
		return { folded, map };
	};

	let seed = 20270101;
	const rnd = (n) => {
		seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
		return Math.floor((seed / 4294967296) * n);
	};
	// Mixed ASCII, accented (precomposed and decomposed), Greek incl. final sigma,
	// Turkish dotted/dotless i, sharp s, and every separator kind.
	const alphabet = [
		..."abcdeiost",
		..."ABCDEIOST",
		"é", "É", "é", "ä", "ñ",
		"α", "ο", "σ", "ς", "Σ", "Δ",
		"İ", "ı", "ß", "ẞ",
		"東", "京",
	];
	const separators = [" ", "-", "_", "/", "\t", " ", "　", "  ", "-"];
	const randomWord = () => {
		let w = "";
		for (let n = 2 + rnd(7); n > 0; n--) w += alphabet[rnd(alphabet.length)];
		return w;
	};
	const randomText = () => {
		let t = randomWord();
		for (let n = rnd(5); n > 0; n--) t += separators[rnd(separators.length)] + randomWord();
		return t;
	};
	// One random edit (substitute / delete / insert) of a word.
	const mutate = (w) => {
		const chars = Array.from(w);
		const at = rnd(chars.length + 1);
		const kind = rnd(3);
		if (kind === 0 && at < chars.length) chars[at] = alphabet[rnd(alphabet.length)];
		else if (kind === 1 && at < chars.length) chars.splice(at, 1);
		else chars.splice(at, 0, alphabet[rnd(alphabet.length)]);
		return chars.join("");
	};

	let pairs = 0;
	let hits = 0;
	for (let n = 0; n < 25000; n++) {
		const original = randomText();
		// The fallback only ever sees already-lowercased, sigma-folded text.
		const text = refLowerWithMap(original).folded;
		const words = text.split(/[\s\-_/]+/).filter(Boolean);
		let q = words.length ? words[rnd(words.length)] : randomWord();
		for (let e = rnd(4); e > 0; e--) q = mutate(q);
		if (rnd(5) === 0) q = randomWord();
		q = refFoldFinalSigma(q.toLowerCase());
		const want = refTypoFallback(q, text);
		const got = typoFallbackInternal(q, text);
		assert.deepEqual(got, want, `typoFallback mismatch for q=${JSON.stringify(q)} text=${JSON.stringify(text)}`);
		pairs++;
		if (want) hits++;

		// lowerWithMap: same folded string; a null map means identity.
		const a = refLowerWithMap(original);
		const b = lowerWithMapInternal(original);
		assert.equal(b.folded, a.folded, `lowerWithMap folded mismatch for ${JSON.stringify(original)}`);
		const ident = (r) => r.map ?? Array.from({ length: r.folded.length }, (_, i) => i);
		assert.deepEqual(ident(b), ident(a), `lowerWithMap index map mismatch for ${JSON.stringify(original)}`);
	}
	assert.ok(pairs >= 20000, "differential covered at least 20,000 pairs");
	assert.ok(hits > 2000 && hits < pairs, `differential is non-trivial (${hits} typo hits of ${pairs})`);
}

console.log("search tests passed");
