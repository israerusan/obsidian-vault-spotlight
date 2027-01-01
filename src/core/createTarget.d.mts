export interface AdvancedQueryLike {
	folderIncludes: string[];
	textTokensRaw: string[];
	pathTerms?: string[];
	nameTerms?: string[];
	tags?: string[];
	properties?: unknown[];
	extFilters?: string[];
	exclusions?: string[];
	modifiedDays?: number | null;
	createdDays?: number | null;
	isStarred?: boolean;
	isBookmarked?: boolean;
	hasFilterTokens?: boolean;
	/** OR alternatives; every clause is checked for filters and contributes words. */
	orClauses?: AdvancedQueryLike[] | null;
}

export function resolveCreateTarget(
	parsed: AdvancedQueryLike,
	listFolderPaths: () => Iterable<string>
): { folder: string | null; name: string; hasFilters: boolean };

export function hasQueryFilters(parsed: AdvancedQueryLike): boolean;

/**
 * The entry of `paths` equal to `wanted`, else (unless `caseInsensitive` is false)
 * the first equal ignoring case, else null.
 */
export function matchFolderPath(wanted: string, paths: Iterable<string>, caseInsensitive?: boolean): string | null;

/** Local-time "YYYY-MM-DD HH-mm" (withTime) or "YYYY-MM-DD", for export file names. */
export function localStamp(date: Date, withTime: boolean): string;

export function normalizeFolder(path: string | null | undefined): string;
