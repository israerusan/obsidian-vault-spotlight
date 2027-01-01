// Any code unit outside 7-bit ASCII. Gates the lowercase/fold fast paths: within
// ASCII, an equal-length transform is guaranteed to be a 1:1 index map; outside it,
// it is not (final sigma, cancelling fold expand/contract) — see lowerWithMap/foldWithMap.
const NON_ASCII = /[^\x00-\x7f]/;

// Greek final sigma: whole-string toLowerCase() turns a word-final Σ into ς, while
// per-character lowercasing always yields σ, and users type either form. Fold ς→σ
// on BOTH sides (length-preserving, so index maps are unaffected) so "ΟΔΟΣ",
// "οδος" and "οδός" all compare equal.
function foldFinalSigma(s) {
	return s.indexOf("ς") === -1 ? s : s.replace(/ς/g, "σ");
}

export function fuzzyMatch(query, text, options = {}) {
	// An empty/whitespace-only query is "no match", not a zero-score match: every
	// caller treats a falsy return as "skip", but a truthy {score:0} object would
	// pass that guard and add a spurious zero-relevance hit (e.g. FileSearcher would
	// set primaryMatch="filename" for an empty name: term). Return null so the
	// empty case can never masquerade as a match.
	if (!query || !String(query).trim()) {
		return null;
	}

	const ignoreDiacritics = options.ignoreDiacritics === true;
	const q = foldFinalSigma((ignoreDiacritics ? stripDiacritics(query) : String(query)).toLowerCase());
	// When folding diacritics, positions in the folded string no longer line up
	// with the original (decomposed NFD combining marks collapse away, so every
	// character after an accent shifts). Match against the folded text but keep a
	// folded→original index map so the highlight indices we return point at the
	// right characters of the ORIGINAL string.
	// Both paths keep a transformed→original index map so highlight indices point
	// at the right characters of the ORIGINAL string. Plain toLowerCase() is not
	// length-preserving either (e.g. "İ" U+0130 lowercases to "i" + combining dot),
	// so without a map every index after such a char would shift — and can run past
	// the string end. lowerWithMap handles that the same way foldWithMap handles NFD.
	const transformed = ignoreDiacritics ? foldWithMap(text) : lowerWithMap(text);
	const t = transformed.folded;
	const indexMap = transformed.map;
	let qi = 0;
	let lastMatch = -1;
	let score = 0;
	const indices = [];

	for (let ti = 0; ti < t.length && qi < q.length; ti++) {
		if (t[ti] === q[qi]) {
			// indexMap is null on the fast path (length-preserving transform), where the
			// folded index IS the original index — see lowerWithMap/foldWithMap.
			indices.push(indexMap ? indexMap[ti] : ti);
			if (lastMatch === ti - 1) {
				score += 8;
			} else if (ti === 0 || /[\s\-_/]/.test(t[ti - 1] ?? "")) {
				score += 12;
			} else {
				score += 4;
			}
			if (ti < 6) score += 2;
			lastMatch = ti;
			qi++;
		}
	}

	if (qi < q.length) {
		// Strict subsequence failed. Fall back to a bounded edit-distance check
		// so a small typo ("dashbaord" → "dashboard") still matches. Compare the
		// query against each word of the text; keep it cheap by only trying when
		// the query is long enough to make a typo meaningful.
		// Callers matching whole paths opt out (typos: false): one edit away from
		// a FOLDER name would otherwise match every file inside it.
		return options.typos === false ? null : typoFallback(q, t);
	}

	// When the query also occurs as one contiguous run, highlight THAT run
	// (preferring one that starts a word) instead of the leftmost scattered
	// letters, and score it at least as high as the scattered alignment.
	const at = contiguousStart(t, q);
	if (at !== -1) {
		let run = 0;
		const runIndices = [];
		for (let k = 0; k < q.length; k++) {
			const ti = at + k;
			runIndices.push(indexMap ? indexMap[ti] : ti);
			if (k > 0) run += 8;
			else if (ti === 0 || /[\s\-_/]/.test(t[ti - 1])) run += 12;
			else run += 4;
			if (ti < 6) run += 2;
		}
		score = Math.max(score, run) + 20;
		if (at === 0) score += 30;
		return { score, indices: runIndices };
	}

	return { score, indices };
}

/** Start of the best contiguous occurrence of q in t: the first at a word start, else the first. */
function contiguousStart(t, q) {
	let first = -1;
	let from = 0;
	for (;;) {
		const at = t.indexOf(q, from);
		if (at === -1) return first;
		if (at === 0 || /[\s\-_/]/.test(t[at - 1])) return at;
		if (first === -1) first = at;
		from = at + 1;
	}
}

/**
 * Diacritic-fold + lowercase a string one ORIGINAL code unit at a time, tracking
 * which original index each folded output character came from. A decomposed
 * accent (base char + combining mark) collapses to a single folded char, and a
 * bare combining mark folds to nothing — both stay correctly mapped so match
 * indices can be translated back to the original string for highlighting.
 */
function foldWithMap(value) {
	const str = String(value);
	// Fast path: fold the whole string at once and skip the per-character index map.
	// Restricted to ASCII: outside ASCII, a length-preserving fold can still shift
	// indices when an expansion and a contraction cancel out (e.g. a base char that
	// keeps a non-diacritic combining mark alongside a standalone diacritic that folds
	// to nothing), which would misplace highlight marks. No ASCII code point expands
	// under stripDiacritics+lowercase, so within ASCII equal length ⇒ a true 1:1 map.
	// Any non-ASCII text falls through to the already-correct mapped path.
	const bulk = stripDiacritics(str).toLowerCase();
	if (bulk.length === str.length && !NON_ASCII.test(str)) return { folded: bulk, map: null };
	let folded = "";
	const map = [];
	for (let i = 0; i < str.length; i++) {
		const piece = foldFinalSigma(stripDiacritics(str[i]).toLowerCase());
		for (let j = 0; j < piece.length; j++) {
			folded += piece[j];
			map.push(i);
		}
	}
	return { folded, map };
}

/**
 * Lowercase a string one ORIGINAL code unit at a time, tracking which original
 * index each lowercased output character came from. Same shape as foldWithMap
 * (so callers can treat both uniformly), but without the diacritic strip. This
 * keeps highlight indices aligned when a character's lowercase form is longer
 * than one code unit (e.g. "İ" → "i" + U+0307), which a bulk toLowerCase() would
 * silently shift.
 */
function lowerWithMap(value) {
	const str = String(value);
	// Fast path: lowercase the whole string at once and skip the per-character index
	// map. An equal-length result is a 1:1 index map (the only length-changing
	// lowercase in the BMP is İ). The one difference from per-character lowercasing is
	// Greek context-sensitive final sigma (Σ→ς), which foldFinalSigma normalises away,
	// so non-ASCII text keeps the fast path instead of a per-character concatenation.
	const bulk = str.toLowerCase();
	if (bulk.length === str.length) return { folded: foldFinalSigma(bulk), map: null };
	let folded = "";
	const map = [];
	for (let i = 0; i < str.length; i++) {
		const piece = foldFinalSigma(str[i].toLowerCase());
		for (let j = 0; j < piece.length; j++) {
			folded += piece[j];
			map.push(i);
		}
	}
	return { folded, map };
}

/**
 * Returns a low-scoring match (no highlight indices) when the query is within a
 * small edit distance of any word in the text, otherwise null. Tolerance scales
 * with query length: ~1 typo per 4 characters, and never for very short queries
 * where a single edit would match almost anything.
 */
function typoFallback(q, text) {
	const ql = q.length;
	if (ql < 4) return null;
	const tolerance = ql <= 5 ? 1 : ql <= 9 ? 2 : 3;
	const n = text.length;
	let best = tolerance + 1;
	// Walk the (already lowercased) text word by word without splitting it, so a
	// keystroke over a big vault allocates nothing per file.
	let start = 0;
	for (let i = 0; i <= n; i++) {
		if (i < n && !isSeparator(text.charCodeAt(i))) continue;
		const len = i - start;
		// Skip words whose length is too different to ever be within tolerance.
		if (len > 0 && Math.abs(len - ql) <= tolerance) {
			const d = wordDistance(q, text, start, len, tolerance);
			if (d < best) best = d;
			if (best === 0) break;
		}
		start = i + 1;
	}
	if (best > tolerance) return null;
	// Rank below any genuine subsequence match; penalise each edit.
	return { score: Math.max(1, 8 - best * 2), indices: [] };
}

// Word separators, as the class /[\s\-_/]/.
const SEPARATOR = /[\s\-_/]/;
function isSeparator(code) {
	// ASCII fast path; anything else defers to the same regex class.
	if (code < 128) return code === 32 || code === 45 || code === 95 || code === 47 || (code >= 9 && code <= 13);
	return SEPARATOR.test(String.fromCharCode(code));
}

// Reused DP rows for wordDistance (grown on demand; never shrunk).
let rowA = new Uint16Array(64);
let rowB = new Uint16Array(64);

/**
 * boundedLevenshtein(a, text.slice(start, start + bl), max) without slicing:
 * charCodeAt over two typed-array rows, same early exit once the row minimum
 * exceeds `max`.
 */
function wordDistance(a, text, start, bl, max) {
	const al = a.length;
	if (rowA.length <= bl) {
		rowA = new Uint16Array(bl * 2 + 1);
		rowB = new Uint16Array(bl * 2 + 1);
	}
	let prev = rowA;
	let curr = rowB;
	for (let j = 0; j <= bl; j++) prev[j] = j;
	for (let i = 1; i <= al; i++) {
		curr[0] = i;
		let rowMin = i;
		const ac = a.charCodeAt(i - 1);
		for (let j = 1; j <= bl; j++) {
			const cost = ac === text.charCodeAt(start + j - 1) ? 0 : 1;
			let v = prev[j] + 1;
			const ins = curr[j - 1] + 1;
			if (ins < v) v = ins;
			const sub = prev[j - 1] + cost;
			if (sub < v) v = sub;
			curr[j] = v;
			if (v < rowMin) rowMin = v;
		}
		if (rowMin > max) return max + 1;
		const tmp = prev;
		prev = curr;
		curr = tmp;
	}
	return prev[bl];
}

// Internal: exposed only so tests can compare them with the reference versions.
export const typoFallbackInternal = typoFallback;
export const lowerWithMapInternal = lowerWithMap;

/** Levenshtein distance, short-circuiting once it provably exceeds `max`. */
export function boundedLevenshtein(a, b, max) {
	const al = a.length;
	const bl = b.length;
	if (Math.abs(al - bl) > max) return max + 1;
	let prev = new Array(bl + 1);
	let curr = new Array(bl + 1);
	for (let j = 0; j <= bl; j++) prev[j] = j;
	for (let i = 1; i <= al; i++) {
		curr[0] = i;
		let rowMin = curr[0];
		for (let j = 1; j <= bl; j++) {
			const cost = a[i - 1] === b[j - 1] ? 0 : 1;
			curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
			if (curr[j] < rowMin) rowMin = curr[j];
		}
		// Whole row already over budget → distance can only grow.
		if (rowMin > max) return max + 1;
		[prev, curr] = [curr, prev];
	}
	return prev[bl];
}

function stripDiacritics(value) {
	return String(value).normalize("NFD").replace(/\p{Diacritic}+/gu, "");
}
