import { App, TFile } from "obsidian";
import { WORKER_SOURCE } from "../core/workerSource.mjs";

export interface WorkerIndexRow {
	path: string;
	line: number;
	snippet: string;
	score: number;
}

/**
 * A worker scan that didn't answer within the deadline. Distinct from a genuine
 * worker failure (onerror/postMessage throw) so the caller can fall back for a
 * single query WITHOUT permanently retiring a worker that's merely slow (a GC/OS
 * pause or one heavy scan on a huge vault) — see ContentSearcher.searchVaultIndex.
 */
export class WorkerTimeoutError extends Error {}

/**
 * Off-main-thread content index. File reads still happen on the main thread
 * (only it can touch the vault); the retained text and the scan live in the
 * worker. Callers must be ready for `search` to reject (worker died) and
 * fall back to an in-process index.
 */
/** A worker scan should answer in well under a second; if nothing comes back
 * in this window the worker is presumed dead (killed without an error event —
 * e.g. OS memory pressure) and the caller falls back to the in-process index.
 *
 * The FIRST search after a (re)build is generous: the worker may still be
 * draining a large queue of posted "set" messages on a big vault. Once one scan
 * has answered we know the worker is live and responsive, so subsequent searches
 * use a much tighter deadline — a silent death then falls back in ~3s instead of
 * freezing content mode on the loading skeleton for a full 15s. */
const COLD_SEARCH_TIMEOUT_MS = 15000;
const WARM_SEARCH_TIMEOUT_MS = 3000;

/**
 * A search dropped because its caller moved on. Rejected (not resolved []) so
 * ContentSearcher doesn't count it as "the worker answered" — that reset the
 * timeout streak and kept a dead worker from ever being retired.
 */
export class WorkerSupersededError extends Error {
	constructor() {
		super("content search superseded");
	}
}

export class WorkerIndex {
	private built = false;
	private buildPromise: Promise<void> | null = null;
	// Set once a scan has answered since the last (re)build; lets steady-state
	// searches use the tighter WARM timeout. Reset by invalidate() so the first
	// search after a rebuild gets the generous COLD deadline again.
	private warm = false;
	// Bumped by invalidate(); a build that started under an older epoch must
	// not mark the index as complete (a mid-build "clear" wiped its early files).
	private epoch = 0;
	private nextId = 1;
	private pending = new Map<number, { resolve: (rows: WorkerIndexRow[]) => void; reject: (err: Error) => void }>();

	/** Returns null when Workers/Blob URLs aren't available in this environment. */
	static create(app: App): WorkerIndex | null {
		let url: string | null = null;
		try {
			url = URL.createObjectURL(new Blob([WORKER_SOURCE], { type: "text/javascript" }));
			const worker = new Worker(url);
			return new WorkerIndex(app, worker, url);
		} catch {
			// Don't leak the object URL when the Worker constructor itself throws.
			if (url) URL.revokeObjectURL(url);
			return null;
		}
	}

	private constructor(
		private app: App,
		private worker: Worker,
		private blobUrl: string
	) {
		this.worker.onmessage = (evt: MessageEvent) => {
			const msg = evt.data as { type?: string; id?: number; results?: WorkerIndexRow[] };
			if (msg?.type !== "results" || typeof msg.id !== "number") return;
			const entry = this.pending.get(msg.id);
			if (!entry) {
				// A reply for a search that already timed out: the worker is alive,
				// just slower than the WARM deadline on this vault. Drop back to the
				// COLD deadline so the next scans get time to answer, instead of a
				// consistently-slow-but-healthy worker timing out repeatedly and
				// being retired for the session (pushing every scan onto the main
				// thread).
				this.warm = false;
				return;
			}
			this.pending.delete(msg.id);
			entry.resolve(msg.results ?? []);
		};
		// An error with nothing pending would otherwise be lost, and the next search
		// would post to a dead worker and wait out its whole timeout. Remember it.
		this.worker.onerror = () => {
			this.dead = true;
			this.failPending(new Error("content index worker error"));
		};
		this.worker.onmessageerror = () => {
			this.dead = true;
			this.failPending(new Error("content index worker message error"));
		};
	}

	/**
	 * Stream every markdown file into the worker once, coalescing concurrent
	 * callers. Message ordering guarantees a search posted afterwards sees the
	 * complete index.
	 */
	private ensureBuilt(): Promise<void> {
		if (this.buildPromise) return this.buildPromise;
		if (this.built) return Promise.resolve();
		const epoch = this.epoch;
		const build: Promise<void> = (async () => {
			for (const file of this.app.vault.getMarkdownFiles()) {
				// invalidate()/dispose() mid-build: stop posting into a cleared or
				// terminated worker.
				if (epoch !== this.epoch) return;
				try {
					const content = await this.app.vault.cachedRead(file);
					if (epoch !== this.epoch) return;
					this.worker.postMessage({ type: "set", path: file.path, content });
				} catch {
					// Skip a file that vanished or is unreadable mid-build.
				}
			}
			// invalidate() during the build wiped some of what was just posted;
			// leave built=false so the next caller triggers a fresh full build.
			if (epoch === this.epoch) this.built = true;
		})().finally(() => {
			// Identity check: invalidate() may already have dropped this promise and
			// a fresh build started — don't clobber the newer one.
			if (this.buildPromise === build) this.buildPromise = null;
		});
		this.buildPromise = build;
		return build;
	}

	/** Set once the worker errored or was disposed; every later search fails at once. */
	private dead = false;
	/** True while a scan is running in the worker. */
	private scanning = false;
	/**
	 * Searches waiting for the running scan. The worker scans synchronously and
	 * can't be interrupted, so each debounced keystroke used to queue another
	 * full-vault scan behind the last; on a big vault the current query waited
	 * behind obsolete ones (and could time out). Now a waiting search whose
	 * caller has moved on (`isCurrent` false) is answered [] without a scan.
	 * Searches without `isCurrent` (the public API) always run, in order.
	 */
	private queued: Array<{ run: () => void; isCurrent: () => boolean; resolve: (rows: WorkerIndexRow[]) => void; reject: (err: Error) => void }> = [];

	async search(
		groups: string[][],
		limit: number,
		excluded: string[],
		isCurrent: () => boolean = () => true
	): Promise<WorkerIndexRow[]> {
		if (this.dead) throw new Error("content index worker failed");
		await this.ensureBuilt();
		// The worker may have failed while the index was building.
		if (this.dead) throw new Error("content index worker failed");
		// The first search on a cold index waits for the build; a query typed in
		// the meantime makes it obsolete, so don't start its full scan.
		if (!isCurrent()) throw new WorkerSupersededError();
		return new Promise<WorkerIndexRow[]>((resolve, reject) => {
			const run = (): void => this.scan(groups, limit, excluded, resolve, reject);
			if (!this.scanning) {
				run();
				return;
			}
			this.queued.push({ run, isCurrent, resolve, reject });
		});
	}

	private scanDone(): void {
		this.scanning = false;
		while (this.queued.length > 0) {
			const next = this.queued.shift()!;
			if (next.isCurrent()) {
				next.run();
				return;
			}
			next.reject(new WorkerSupersededError());
		}
	}

	private scan(
		groups: string[][],
		limit: number,
		excluded: string[],
		resolve: (rows: WorkerIndexRow[]) => void,
		reject: (err: Error) => void
	): void {
		this.scanning = true;
		{
			const id = this.nextId++;
			// A worker killed by the OS fires no error event — without a timeout
			// this promise would hang forever and content mode would be stuck on
			// the loading skeleton with the fallback path unreachable.
			const timer = window.setTimeout(() => {
				if (this.pending.delete(id)) {
					reject(new WorkerTimeoutError("content index worker timed out"));
					this.scanDone();
				}
			}, this.warm ? WARM_SEARCH_TIMEOUT_MS : COLD_SEARCH_TIMEOUT_MS);
			this.pending.set(id, {
				resolve: (rows) => {
					window.clearTimeout(timer);
					this.warm = true;
					resolve(rows);
					this.scanDone();
				},
				reject: (err) => {
					window.clearTimeout(timer);
					reject(err);
					this.scanDone();
				},
			});
			try {
				this.worker.postMessage({ type: "search", id, groups, limit, excluded });
			} catch (err) {
				window.clearTimeout(timer);
				this.pending.delete(id);
				reject(err instanceof Error ? err : new Error(String(err)));
				this.scanDone();
			}
		}
	}

	async updateFile(file: TFile): Promise<void> {
		if (file.extension !== "md") return;
		if (this.buildPromise) await this.buildPromise;
		// Before the first build there is nothing to maintain — the build will
		// read this file anyway.
		if (!this.built) return;
		try {
			const content = await this.app.vault.cachedRead(file);
			this.worker.postMessage({ type: "set", path: file.path, content });
		} catch {
			this.worker.postMessage({ type: "remove", path: file.path });
		}
	}

	removeFile(path: string): void {
		if (!this.built && !this.buildPromise) return;
		this.worker.postMessage({ type: "remove", path });
	}

	invalidate(): void {
		this.epoch++;
		this.built = false;
		this.warm = false;
		// Drop the stale build so the next search starts a fresh, complete one
		// rather than awaiting it and scanning a half-cleared index (mirrors
		// ContentSearcher.invalidate()).
		this.buildPromise = null;
		this.worker.postMessage({ type: "clear" });
	}

	dispose(): void {
		this.dead = true;
		this.epoch++; // stop any in-flight build loop
		this.buildPromise = null;
		this.failPending(new Error("content index worker disposed"));
		this.worker.terminate();
		URL.revokeObjectURL(this.blobUrl);
	}

	private failPending(error: Error): void {
		// Drop the queued request first: rejecting an in-flight one runs
		// scanDone(), which would otherwise start the queued scan on a dead worker.
		const queued = this.queued;
		this.queued = [];
		for (const entry of queued) entry.reject(error);
		const entries = Array.from(this.pending.values());
		this.pending.clear();
		for (const entry of entries) entry.reject(error);
	}
}
