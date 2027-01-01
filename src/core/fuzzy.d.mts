export interface FuzzyMatchOptions {
	ignoreDiacritics?: boolean;
	/** False skips the edit-distance fallback: only a real subsequence matches. Default true. */
	typos?: boolean;
}

export interface FuzzyMatchResult {
	score: number;
	indices: number[];
}

export function fuzzyMatch(query: string, text: string, options?: FuzzyMatchOptions): FuzzyMatchResult | null;
export function boundedLevenshtein(a: string, b: string, max: number): number;
/** Internal, exported for tests only: the typo fallback over an already-lowercased text. */
export function typoFallbackInternal(q: string, text: string): FuzzyMatchResult | null;
/** Internal, exported for tests only: lowercase with a folded-to-original index map (null = identity). */
export function lowerWithMapInternal(value: string): { folded: string; map: number[] | null };
