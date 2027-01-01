// Pure result-building for the Spotlight search orchestration: turn each searcher's
// raw output (and the plugin settings) into the modal's ResultItem list. Extracted
// from SpotlightModal.runSearch so the "how results become list items" concern is
// isolated and independently readable/testable; the modal keeps the async lifecycle
// (debounce, the searchGeneration race-guard, rendering). No Obsidian/DOM access.
import type { CommandResult } from "../search/CommandSearcher";
import type { ContentSearchResult } from "../search/ContentSearcher";
import type { HeadingResult } from "../search/HeadingSearcher";
import type { SymbolResult } from "../search/SymbolSearcher";
import type { EditorResult } from "../search/EditorSearcher";
import type { FileSearchResult } from "../search/FileSearcher";
import type { ResultItem, SpotlightMode } from "./resultTypes";
import type { RankingMode } from "../core/ranking.mjs";
import type { VaultSpotlightSettings } from "../settings";
import { STARTER_WORKFLOWS } from "../core/workflowPresets.mjs";
import { FREE_WORKFLOW_LIMIT } from "../core/featureGates.mjs";
import { normalizeSavedWorkflows, resolveSavedWorkflows } from "../core/savedWorkflows.mjs";

/** Command rows, with recently-run commands floated to the top on an empty query. */
export function buildCommandItems(
	results: CommandResult[],
	recentIds: string[],
	isEmptyQuery: boolean,
	limit: number
): ResultItem[] {
	let ordered = results;
	if (isEmptyQuery && recentIds.length > 0) {
		const byId = new Map(results.map((r) => [r.id, r]));
		const recent = recentIds.map((id) => byId.get(id)).filter((r): r is CommandResult => !!r);
		const recentSet = new Set(recent.map((r) => r.id));
		ordered = [...recent, ...results.filter((r) => !recentSet.has(r.id))];
	}
	const recentSet = new Set(isEmptyQuery ? recentIds : []);
	return ordered.slice(0, limit).map((r) => ({
		kind: "command" as const,
		id: r.id,
		name: r.name,
		matchIndices: r.matchIndices,
		isRecent: recentSet.has(r.id),
	}));
}

export function buildContentItems(results: ContentSearchResult[]): ResultItem[] {
	return results.map((r) => ({
		kind: "content" as const,
		file: r.file,
		line: r.line,
		snippet: r.snippet,
		score: r.score,
		engine: r.engine,
		matchIndices: r.matchIndices ?? [],
	}));
}

export function buildHeadingItems(results: HeadingResult[]): ResultItem[] {
	return results.map((r) => ({
		kind: "heading" as const,
		file: r.file,
		line: r.line,
		heading: r.heading,
		level: r.level,
		score: r.score,
		matchIndices: r.matchIndices,
	}));
}

export function buildSymbolItems(results: SymbolResult[]): ResultItem[] {
	return results.map((r) => ({
		kind: "symbol" as const,
		file: r.file,
		line: r.line,
		text: r.text,
		symbolType: r.symbolType,
		level: r.level,
		matchIndices: r.matchIndices,
	}));
}

export function buildEditorItems(results: EditorResult[]): ResultItem[] {
	return results.map((r) => ({
		kind: "editor" as const,
		leaf: r.leaf,
		file: r.file,
		title: r.title,
		viewType: r.viewType,
		isActive: r.isActive,
		isPinned: r.isPinned,
		matchIndices: r.matchIndices,
	}));
}

export function buildFileItems(results: FileSearchResult[]): ResultItem[] {
	return results.map((r) => ({
		kind: "file" as const,
		file: r.file,
		score: r.score,
		matchIndices: r.matchIndices,
		modifiedLabel: r.modifiedLabel,
		fileKind: r.fileKind,
		primaryMatch: r.primaryMatch,
		aliasMatched: r.aliasMatched,
		tags: r.tags,
		aliases: r.aliases,
		isRecent: r.isRecent,
		isStarred: r.isStarred,
		isBookmarked: r.isBookmarked,
	}));
}

/**
 * The saved-object rows shown above the file list in Browse, most-canonical first:
 * Workflows (the primary saved object) on top, then advanced Search profiles, then
 * the legacy "Smart collections" (retired custom searches) last. Free shows only the
 * user's own workflows (capped); Pro is unlimited and gets curated starters seeded.
 */
export function buildSavedObjectItems(settings: VaultSpotlightSettings, isPro: boolean): ResultItem[] {
	// Read the unified list (savedWorkflows unioned with any legacy workflowPresets
	// not yet migrated). Pro seeds curated starters when the list is empty; free
	// shows the user's own workflows capped at the free limit.
	const resolved = resolveSavedWorkflows(settings.savedWorkflows, settings.workflowPresets);
	const workflowSource = isPro
		? resolved.length > 0
			? resolved
			: normalizeSavedWorkflows(STARTER_WORKFLOWS)
		: resolved.slice(0, FREE_WORKFLOW_LIMIT);
	const workflowItems: ResultItem[] = workflowSource
		.slice()
		.sort((a, b) => Number(b.pinned) - Number(a.pinned) || Number(b.starter ?? false) - Number(a.starter ?? false) || a.name.localeCompare(b.name))
		.map((workflow) => ({
			kind: "workflow" as const,
			id: workflow.id,
			name: workflow.name,
			query: workflow.query,
			// normalizeSavedWorkflows validated these against the mode/ranking unions,
			// so the narrowing casts are sound.
			mode: workflow.mode as SpotlightMode,
			// SavedWorkflow has no profileId (scope is inlined); the legacy field on the
			// ResultItem stays for the read-through window.
			profileId: "",
			isPinned: workflow.pinned ?? false,
			isStarter: workflow.starter ?? false,
			rankingMode: workflow.rankingMode as RankingMode | undefined,
		}));

	// Legacy profiles/collections are kept on disk for the migration window, but
	// each one also lives in savedWorkflows under the same id: listing both gave
	// Browse a "Workflow: X" and a "Search profile: X" for the same thing.
	const workflowIds = new Set(resolved.map((w) => w.id));
	const profileItems: ResultItem[] =
		isPro && settings.searchProfiles.length > 0
			? settings.searchProfiles.filter((p) => !workflowIds.has(p.id)).map((searchProfile) => ({
					kind: "profile" as const,
					id: searchProfile.id,
					name: searchProfile.name,
					defaultMode: searchProfile.defaultMode,
					defaultQuery: searchProfile.defaultQuery,
					isActive: searchProfile.id === settings.activeProfileId,
				}))
			: [];

	let collectionItems: ResultItem[] = [];
	if (isPro && settings.customSearches.length > 0) {
		const pinned = new Set(settings.pinnedCustomSearchIds);
		collectionItems = settings.customSearches
			.filter((search) => !workflowIds.has(search.id))
			.sort((a, b) => Number(pinned.has(b.id)) - Number(pinned.has(a.id)) || a.name.localeCompare(b.name))
			.map((search) => ({
				kind: "collection" as const,
				id: search.id,
				name: search.name,
				query: search.query,
				isPinned: pinned.has(search.id),
			}));
	}

	return [...workflowItems, ...profileItems, ...collectionItems];
}
