import { App, TFile } from "obsidian";
import { RipgrepSearcher } from "./RipgrepSearcher";
import { CanvasSearcher } from "./CanvasSearcher";
import { BaseSearcher } from "./BaseSearcher";
import { WorkerIndex, WorkerSupersededError, WorkerTimeoutError } from "./WorkerIndex";
import { isPathExcluded, normalizeExcludeFolders } from "./vaultFiles";
import { parseContentQuery } from "../core/advancedQuery.mjs";
import { buildSnippetWindow } from "../core/previewWindow.mjs";

export interface ContentSearchResult {
	file: TFile;
	line: number;
	snippet: string;
	score: number;
	engine: "ripgrep" | "vault" | "canvas" | "base";
	/**
	 * Char offsets within `snippet` covering the matched query terms, filled in
	 * centrally by ContentSearcher.search (the engines don't compute it). Optional
	 * so the per-engine result builders don't each have to.
	 */
	matchIndices?: number[];
}

/**
 * Char positions in `snippet` (case-insensitive) covered by any query token, so
 * the list can highlight the hit the same way the filename and preview modes do.
 */
export function snippetMatchIndices(snippet: string, tokens: string[]): number[] {
	if (tokens.length === 0) return [];
	const low = snippet.toLowerCase();
	// Lowercasing is not length-preserving for U+0130 ("İ" becomes "i" + U+0307, the
	// only such BMP character), so positions in `low` drift right of the original
	// after each one. Map each lowercased position back to its source character.
	let map: number[] | null = null;
	if (low.length !== snippet.length) {
		map = [];
		for (let i = 0; i < snippet.length; i++) {
			map.push(i);
			if (snippet.charCodeAt(i) === 0x130) map.push(i);
		}
		// Some other length change we can't map: mark nothing rather than the wrong text.
		if (map.length !== low.length) return [];
	}
	const marked = new Set<number>();
	for (const token of tokens) {
		if (!token) continue;
		let from = 0;
		for (;;) {
			const at = low.indexOf(token, from);
			if (at === -1) break;
			for (let k = at; k < at + token.length; k++) marked.add(map ? map[k] : k);
			from = at + token.length;
		}
	}
	return Array.from(marked).sort((a, b) => a - b);
}

/**
 * Deterministic ordering shared by every content-engine sort: score desc, then
 * path, then line. Scores are coarse buckets (many rows tie), so without a stable
 * tiebreak the final top-N would depend on iteration order — which differs between
 * the worker (Map insertion order) and the in-process fallback (live getMarkdownFiles
 * order). That would make results depend on Worker availability, which the worker
 * contract forbids. Plain `<`/`>` (not localeCompare) so it's locale-independent and
 * matches the identical comparator inlined in workerSource.mjs.
 */
export function compareContentRows(a: ContentSearchResult, b: ContentSearchResult): number {
	return (
		b.score - a.score ||
		(a.file.path < b.file.path ? -1 : a.file.path > b.file.path ? 1 : 0) ||
		a.line - b.line
	);
}

/**
 * Cap each indexed line's length. A single machine-generated multi-MB line (a
 * minified export, a data: URI, a giant JSON blob) would otherwise be retained
 * whole for the session and `toLowerCase()`d on every debounced keystroke — the
 * only content path on mobile, where the worker/ripgrep may be unavailable.
 * Matches past this column are lost, mirroring ripgrep's `--max-columns` intent.
 * 20,000 is far past any hand-written paragraph (a whole page written as one
 * line is ~5,000 characters; at 2,000 a word near the end of a long paragraph
 * simply could not be found) while still bounding machine-generated blobs.
 * MUST stay identical to the cap inlined in core/workerSource.mjs so the worker
 * and in-process indexes retain (and match) the exact same text.
 */
export const MAX_INDEXED_LINE_LEN = 20000;

/** Consecutive worker-scan timeouts tolerated before the worker is retired. */
const MAX_WORKER_TIMEOUTS = 3;

/** Split file content into lines, truncating any pathologically long line. */
function splitIndexedLines(content: string): string[] {
	const lines = content.split("\n");
	for (let i = 0; i < lines.length; i++) {
		if (lines[i].length > MAX_INDEXED_LINE_LEN) lines[i] = lines[i].slice(0, MAX_INDEXED_LINE_LEN);
	}
	return lines;
}

export interface ContentSearchOptions {
	useRipgrep: boolean;
	includeCanvas: boolean;
	includeBases?: boolean;
	excludeFolders?: string[];
	limit?: number;
	/**
	 * False once the CALLER no longer wants this result (the modal started a
	 * newer search, cleared the query or closed). Checked before each engine
	 * starts, so an obsolete search never runs ripgrep (which would kill the
	 * newer search's process) or queues a worker scan. Callers that omit it (the
	 * public search() API) always get their results.
	 */
	isCurrent?: () => boolean;
}

export class ContentSearcher {
	private index = new Map<string, string[]>();
	private indexBuilt = false;
	private buildPromise: Promise<void> | null = null;
	// Bumped by invalidate(); a build that started under an older epoch must not
	// mark the index complete (a mid-build clear wiped its early files). Mirrors
	// the guard in WorkerIndex so both index paths survive a concurrent reset.
	private indexEpoch = 0;
	private ripgrep: RipgrepSearcher;
	private canvas: CanvasSearcher;
	private bases: BaseSearcher;
	// undefined = not tried yet; null = unavailable or died → in-process fallback.
	private workerIndex: WorkerIndex | null | undefined = undefined;
	// Consecutive worker-scan timeouts. A single timeout is likely transient (GC/OS
	// pause, one heavy scan) and must NOT kill the worker for the whole session, so
	// we only retire it after several in a row. Reset on any successful scan.
	private workerTimeouts = 0;
	private disposed = false;

	constructor(private app: App, ripgrepCommand = "rg") {
		this.ripgrep = new RipgrepSearcher(app, ripgrepCommand);
		this.canvas = new CanvasSearcher(app);
		this.bases = new BaseSearcher(app);
	}

	private getWorkerIndex(): WorkerIndex | null {
		if (this.workerIndex === undefined) {
			this.workerIndex = WorkerIndex.create(this.app);
		}
		return this.workerIndex;
	}

	/** Permanently drop a failed worker and use the in-process index instead. */
	private retireWorker(): void {
		this.workerIndex?.dispose();
		this.workerIndex = null;
	}

	setRipgrepCommand(command: string): void {
		// Kill any process the old searcher still has running before dropping it.
		this.ripgrep.dispose();
		this.ripgrep = new RipgrepSearcher(this.app, command);
	}

	async search(query: string, options: ContentSearchOptions): Promise<ContentSearchResult[]> {
		if (!query.trim()) return [];
		// An older query still awaiting the canvas/bases stage must not go on to
		// start ripgrep — that would kill the NEWER query's rg process (the
		// searcher runs one at a time) and leave the newer query empty — nor queue
		// a full worker scan nobody will see. A superseded search returns [].
		const callerWants = options.isCurrent;
		const isCurrent = (): boolean => !this.disposed && (callerWants ? callerWants() : true);
		// Positive int, else 40 — MUST match the worker's clamp (workerSource.mjs)
		// so 0/negative/NaN can't throw (results.length = -1) or differ by engine.
		const limit = Math.max(1, Math.floor(options.limit ?? 40)) || 40;
		const excluded = normalizeExcludeFolders(options.excludeFolders);
		// DNF groups: AND within a group, OR across groups. `tokens` is the flat
		// union used only for snippet highlighting so a row matched via one OR
		// alternative still highlights that alternative's terms.
		const { groups, tokens } = parseContentQuery(query);
		if (groups.length === 0) return [];

		// Canvas and Bases hold structure ripgrep can't parse line-by-line — a
		// canvas note is a single line of JSON, a base is a YAML view/filter
		// block. They always go through their node/YAML-aware searchers and merge
		// into whichever text engine ran for markdown, rather than through rg
		// globs that would mangle (or drop) the matches.
		const extraLimit = Math.max(10, Math.floor(limit / 2));
		const extras: ContentSearchResult[] = [];
		if (options.includeCanvas) {
			extras.push(...(await this.canvas.search(groups, extraLimit, excluded)));
		}
		if (options.includeBases) {
			extras.push(...(await this.bases.search(groups, extraLimit, excluded)));
		}

		if (!isCurrent()) return [];
		// A non-null ripgrep result means rg ran — trust it even when empty, so a
		// legitimate no-match query doesn't trigger a full-vault index build.
		let base: ContentSearchResult[] | null = null;
		if (options.useRipgrep) {
			base = await this.ripgrep.search(query, {
				excludeFolders: options.excludeFolders,
				limit,
				// Only a caller that can go stale (the modal) lets rg replace its process.
				isCurrent: callerWants ? isCurrent : undefined,
			});
		}
		if (!isCurrent()) return [];
		if (base === null) base = await this.searchVaultIndex(groups, limit, excluded, isCurrent);

		const results = extras.length === 0 ? base : this.mergeResults(base, extras, limit);
		// Window + annotate in one place so every engine's rows display and
		// highlight identically (engines return the whole trimmed line).
		for (const result of results) {
			result.snippet = buildSnippetWindow(result.snippet, tokens);
			result.matchIndices = snippetMatchIndices(result.snippet, tokens);
		}
		return results;
	}

	private async searchVaultIndex(
		groups: string[][],
		limit: number,
		excluded: string[],
		isCurrent: () => boolean = () => true
	): Promise<ContentSearchResult[]> {
		// Preferred path: the index lives in a web worker, so the per-keystroke
		// scan (and the retained vault text) stays off the main thread.
		const worker = this.getWorkerIndex();
		if (worker) {
			try {
				const rows = await worker.search(groups, limit, excluded, isCurrent);
				// A scan came back: the worker is alive and responsive, so clear the
				// timeout streak.
				this.workerTimeouts = 0;
				const results: ContentSearchResult[] = [];
				for (const row of rows) {
					const file = this.app.vault.getAbstractFileByPath(row.path);
					if (!(file instanceof TFile)) continue;
					results.push({
						file,
						line: row.line,
						snippet: row.snippet,
						score: row.score,
						engine: "vault",
					});
				}
				return results;
			} catch (err) {
				// Plugin unload rejects pending searches too — that's shutdown,
				// not a worker failure; don't kick off a full-vault index build
				// for a result nobody will see.
				// Superseded: the worker is fine, it just skipped an obsolete scan. A
				// real failure or timeout on a stale search still counts below (and
				// retires a dead worker); only the fallback scan is skipped when stale.
				if (this.disposed || err instanceof WorkerSupersededError) return [];
				if (err instanceof WorkerTimeoutError) {
					// The worker was too slow to answer, but it's probably still
					// alive (a GC/OS pause, or one legitimately heavy scan on a huge
					// vault). Fall back in-process for THIS query but keep the worker;
					// only retire it once several scans in a row have timed out — a
					// worker that's genuinely wedged. Retiring on the first timeout
					// would drop the off-thread index for the rest of the session and
					// run every later content search on the main thread.
					this.workerTimeouts++;
					if (this.workerTimeouts >= MAX_WORKER_TIMEOUTS) {
						console.warn(
							`[VaultSpotlight] content index worker timed out ${this.workerTimeouts}× in a row — retiring it, using in-process index`
						);
						this.retireWorker();
					}
				} else {
					// A real worker failure (onerror / message error / postMessage
					// throw): retire immediately.
					console.warn("[VaultSpotlight] content index worker failed, falling back in-process", err);
					this.retireWorker();
				}
			}
		}

		if (!isCurrent()) return [];
		await this.ensureIndex();
		if (!isCurrent()) return [];
		const results: ContentSearchResult[] = [];
		// Bound memory without dropping the true top matches: a one-character
		// query ("e") matches nearly every line in the vault. Whenever the
		// working set grows past a soft cap, sort and keep only the current
		// top `limit`. Everything discarded scored below all kept rows, so it can
		// never belong in the final top-`limit` — the result is identical to
		// collecting everything and slicing, but memory stays O(limit).
		const softCap = Math.max(limit * 10, 500);

		for (const file of this.app.vault.getMarkdownFiles()) {
			if (isPathExcluded(file.path, excluded)) continue;
			const lines = this.index.get(file.path);
			if (!lines) continue;

			for (let i = 0; i < lines.length; i++) {
				const line = lines[i];
				const low = line.toLowerCase();
				// DNF: keep the line if it satisfies ANY group (OR across groups),
				// with every token in that group present (AND within a group). MUST
				// stay identical to the same test inlined in core/workerSource.mjs.
				if (!groups.some((g) => g.every((tk) => low.includes(tk)))) continue;
				results.push({
					file,
					line: i + 1,
					// Whole trimmed line (already capped at MAX_INDEXED_LINE_LEN);
					// search() cuts the display window. MUST match workerSource.mjs.
					snippet: line.trim(),
					// Gentle early-line preference with a floor — a match on line
					// 5000 must still rank, never go negative.
					score: Math.max(1, 100 - Math.floor(i / 10)),
					engine: "vault",
				});
				if (results.length >= softCap) {
					results.sort(compareContentRows);
					results.length = limit;
				}
			}
		}

		return results.sort(compareContentRows).slice(0, limit);
	}

	private mergeResults(
		a: ContentSearchResult[],
		b: ContentSearchResult[],
		limit: number
	): ContentSearchResult[] {
		const seen = new Set<string>();
		const merged: ContentSearchResult[] = [];

		for (const result of [...a, ...b].sort(compareContentRows)) {
			const key = `${result.file.path}:${result.line}:${result.snippet}`;
			if (seen.has(key)) continue;
			seen.add(key);
			merged.push(result);
			if (merged.length >= limit) break;
		}

		return merged;
	}

	/** Full reset — use when the ripgrep command or global config changes. */
	invalidate(): void {
		this.workerIndex?.invalidate();
		// Bump the epoch so any in-flight build becomes a no-op (it can't flip
		// indexBuilt for a cleared index), then drop the promise so the next
		// search starts a *fresh, complete* build rather than awaiting the stale
		// one and scanning a half-emptied index.
		this.indexEpoch++;
		this.index.clear();
		this.indexBuilt = false;
		this.buildPromise = null;
	}

	/** Incremental: re-read a single changed/created file into the index. */
	async updateFile(file: TFile): Promise<void> {
		if (file.extension !== "md") return;
		if (this.workerIndex) {
			await this.workerIndex.updateFile(file);
		}
		// If a build is in flight, wait for it so this update lands on the final
		// index instead of racing the builder over the same path.
		if (this.buildPromise) await this.buildPromise;
		// Only maintain incrementally once the index is populated; otherwise the
		// next full build will read it anyway.
		if (!this.indexBuilt) return;
		try {
			const content = await this.app.vault.cachedRead(file);
			this.index.set(file.path, splitIndexedLines(content));
		} catch {
			this.index.delete(file.path);
		}
	}

	/** Incremental: drop a deleted file from the index. */
	removeFile(path: string): void {
		this.workerIndex?.removeFile(path);
		this.index.delete(path);
	}

	/** Release the worker and any in-flight ripgrep process when the plugin unloads. */
	dispose(): void {
		this.disposed = true;
		this.ripgrep.dispose();
		this.workerIndex?.dispose();
		this.workerIndex = null;
		// Release the in-process index too, so the retained vault text isn't kept
		// alive by a lingering reference to the searcher after unload. Bump the
		// epoch so an in-flight build stops instead of refilling it.
		this.indexEpoch++;
		this.buildPromise = null;
		this.index.clear();
		this.indexBuilt = false;
	}

	private ensureIndex(): Promise<void> {
		// The in-flight check MUST come before the built check: during a build
		// the index is partially populated, so any "is it ready?" signal based
		// on contents would hand a second keystroke a half-built index.
		if (this.buildPromise) return this.buildPromise;
		if (this.indexBuilt) return Promise.resolve();
		const epoch = this.indexEpoch;
		const build: Promise<void> = (async () => {
			for (const file of this.app.vault.getMarkdownFiles()) {
				// invalidate()/dispose() mid-build: stop refilling a cleared index
				// (after unload that would re-retain the whole vault's text).
				if (epoch !== this.indexEpoch) return;
				try {
					const content = await this.app.vault.cachedRead(file);
					if (epoch !== this.indexEpoch) return;
					this.index.set(file.path, splitIndexedLines(content));
				} catch {
					// Skip a file that vanished or is unreadable mid-build rather
					// than aborting the whole index.
				}
			}
			// invalidate() during the build wiped some of what was just read;
			// leave indexBuilt false so the next caller triggers a fresh build.
			if (epoch === this.indexEpoch) this.indexBuilt = true;
		})().finally(() => {
			// Identity check: invalidate() may have dropped this promise and a
			// fresh build started — don't clobber the newer one.
			if (this.buildPromise === build) this.buildPromise = null;
		});
		this.buildPromise = build;
		return build;
	}
}