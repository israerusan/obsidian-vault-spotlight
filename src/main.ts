import { Notice, Plugin, TFile, normalizePath } from "obsidian";
import { SerialWriter, loadSettingsFile } from "./settingsStore";
import { hasUserContent } from "./core/settingsAdoption.mjs";
import {
	DEFAULT_SETTINGS,
	MAX_CUSTOM_SEARCHES,
	MAX_RECENT_COMMANDS,
	MAX_RECENT_SEARCHES,
	VaultSpotlightSettingTab,
	type CustomSearch,
	type VaultSpotlightSettings,
} from "./settings";
import { MODE_ORDER, SpotlightModal, type SpotlightMode } from "./spotlight/SpotlightModal";
import { LicenseManager } from "./license/LicenseManager";
import { resolveLicenseTransition } from "./core/licenseTransition.mjs";
import { coerceOpenCount, nextOpenCount } from "./core/onboarding.mjs";
import { ContentSearcher } from "./search/ContentSearcher";
import { normalizeProfiles } from "./core/searchProfiles.mjs";
import { normalizeRankingSettings } from "./core/ranking.mjs";
import { normalizeWorkflowPresets } from "./core/workflowPresets.mjs";
import { buildSavedWorkflows, normalizeSavedWorkflows } from "./core/savedWorkflows.mjs";
import { normalizeSnippets } from "./core/snippets.mjs";
import {
	normalizeEscapeChar,
	normalizeModePrefixes,
	previousFilePath,
	pushRecentCommand,
	reconcileEscapeChar,
} from "./core/modeTriggers.mjs";

const MAX_FRECENCY_ENTRIES = 500;

export interface VaultSpotlightApi {
	/** Open the Spotlight modal, optionally with a prefilled query and mode. */
	open: (query?: string, mode?: string) => void;
	/** Content search across the vault (Pro). Resolves [] on the free tier. */
	search: (query: string) => Promise<
		Array<{ path: string; basename: string; line: number; snippet: string; score: number; engine: string }>
	>;
	isProActive: () => boolean;
}

function isSpotlightMode(value: unknown): value is SpotlightMode {
	return typeof value === "string" && (MODE_ORDER as string[]).includes(value);
}

export default class VaultSpotlightPlugin extends Plugin {
	settings: VaultSpotlightSettings = DEFAULT_SETTINGS;
	contentSearcher!: ContentSearcher;
	private activeSpotlight: SpotlightModal | null = null;
	private saveTimer: number | null = null;
	private api: VaultSpotlightApi | null = null;
	// Flipped true by onLayoutReady. The vault listeners are registered eagerly (so
	// onunload always cleans them up) but no-op until this is set, which suppresses
	// the "create" flood Obsidian fires while loading the vault.
	private layoutReady = false;

	async onload(): Promise<void> {
		await this.loadSettings();
		await this.refreshLicense();

		this.contentSearcher = new ContentSearcher(this.app, this.settings.ripgrepCommand);

		this.addRibbonIcon("search", "Vault Spotlight", () => this.openSpotlight());
		// No default hotkey (per Obsidian plugin guidelines — avoids conflicts);
		// users bind their own under Settings → Hotkeys.
		this.addCommand({
			id: "open-spotlight",
			name: "Open spotlight",
			callback: () => this.openSpotlight(),
		});
		this.addCommand({
			id: "search-contents",
			name: "Search file contents",
			callback: () => this.openSpotlight("", "content"),
		});
		this.addCommand({
			id: "go-to-heading",
			name: "Go to heading",
			callback: () => this.openSpotlight("", "headings"),
		});
		this.addCommand({
			id: "run-action",
			name: "Search and run Obsidian actions",
			callback: () => this.openSpotlight("", "commands"),
		});
		this.addCommand({
			id: "go-to-symbol",
			name: "Go to symbol in active note",
			callback: () => this.openSpotlight("", "symbols"),
		});
		this.addCommand({
			id: "open-editors",
			name: "Switch between open editors",
			callback: () => this.openSpotlight("", "editors"),
		});
		this.addCommand({
			id: "browse-folders",
			name: "Browse folders",
			callback: () => this.openSpotlight("", "folders"),
		});
		this.addCommand({
			id: "browse-links",
			name: "Browse backlinks and outlinks",
			callback: () => this.openSpotlight("", "links"),
		});
		this.addCommand({
			id: "switch-to-last-file",
			name: "Switch to last file",
			callback: () => void this.switchToLastFile(),
		});

		this.addCommand({
			id: "toggle-star-current-file",
			name: "Toggle star on current file",
			checkCallback: (checking) => {
				if (!this.settings.isPro) return false;
				const file = this.app.workspace.getActiveFile();
				if (!file) return false;
				if (!checking) this.toggleStar(file.path);
				return true;
			},
		});

		// Command-exposed saved workflows (migrated from the old custom searches) are
		// a Pro feature; don't leave their commands live if the license has lapsed.
		if (this.settings.isPro) {
			this.registerSavedWorkflowCommands();
		}

		// Ignore Obsidian's initial-load event storm until the workspace is ready
		// (it fires "create" for every file during vault load). The listeners
		// themselves are registered eagerly below — NOT inside this callback — so
		// their registerEvent cleanup is always captured by onunload. Registering
		// inside onLayoutReady risks a leak: if the plugin is disabled before layout
		// is ready, onunload runs first and drains its cleanup list, then this
		// callback fires and attaches listeners bound to a dead instance that are
		// never removed.
		this.app.workspace.onLayoutReady(() => {
			this.layoutReady = true;
		});
		// Maintain the content index incrementally instead of wiping it on every
		// edit (which forced a full-vault re-read on the next search). Each handler
		// no-ops until layoutReady to skip the startup flood.
		this.registerEvent(
			this.app.vault.on("modify", (file) => {
				if (this.layoutReady && file instanceof TFile) void this.contentSearcher.updateFile(file);
			})
		);
		this.registerEvent(
			this.app.vault.on("create", (file) => {
				if (this.layoutReady && file instanceof TFile) void this.contentSearcher.updateFile(file);
			})
		);
		this.registerEvent(
			this.app.vault.on("delete", (file) => {
				if (!this.layoutReady) return;
				this.contentSearcher.removeFile(file.path);
				this.untrackPath(file.path);
			})
		);
		this.registerEvent(
			this.app.vault.on("rename", (file, oldPath) => {
				if (!this.layoutReady) return;
				this.contentSearcher.removeFile(oldPath);
				if (file instanceof TFile) void this.contentSearcher.updateFile(file);
				this.renamePath(oldPath, file.path);
			})
		);
		this.registerEvent(
			this.app.workspace.on("file-open", (file) => {
				if (this.layoutReady && file) this.trackRecent(file.path);
			})
		);

		// obsidian://vault-spotlight?vault=...&query=...&mode=content opens the
		// modal from outside Obsidian (browser extensions, launchers, scripts).
		this.registerObsidianProtocolHandler("vault-spotlight", (params) => {
			const mode = isSpotlightMode(params.mode) ? params.mode : "files";
			this.openSpotlight(params.query ?? "", mode);
		});

		// Public API for other plugins and scripts (Omnisearch-style global).
		this.api = this.createApi();
		(window as unknown as Record<string, unknown>).vaultSpotlight = this.api;

		this.settingsTab = new VaultSpotlightSettingTab(this.app, this);
		this.addSettingTab(this.settingsTab);
	}

	onunload(): void {
		this.unloaded = true;
		if (this.externalRetry !== null) {
			window.clearTimeout(this.externalRetry);
			this.externalRetry = null;
		}
		// Close any open modal so its self-managed metadataCache listener and
		// pending focus timers are released with the plugin.
		this.activeSpotlight?.close();
		this.activeSpotlight = null;
		this.contentSearcher?.dispose();
		// Identity check: only remove the global if it's still OUR object — a
		// second instance (e.g. a BRAT beta copy) may have claimed it since.
		const globals = window as unknown as Record<string, unknown>;
		if (this.api && globals.vaultSpotlight === this.api) delete globals.vaultSpotlight;
		this.api = null;
		this.flushSave();
	}

	/**
	 * Public API exposed as `globalThis.vaultSpotlight` so other plugins,
	 * scripts, and external tools can build on Spotlight.
	 */
	private createApi(): VaultSpotlightApi {
		return {
			open: (query = "", mode = "files") => {
				// The object outlives the plugin in other scripts' references.
				if (this.unloaded) return;
				// Coerce the query: external callers can pass a non-string (number,
				// object) into this documented, stable contract, and the modal's
				// downstream .trim()/string ops would throw on it.
				const q = typeof query === "string" ? query : String(query ?? "");
				this.openSpotlight(q, isSpotlightMode(mode) ? mode : "files");
			},
			search: async (query: string) => {
				// Content search is a Pro feature; the API honors the same gate and
				// resolves [] on the free tier (the documented contract — no console
				// noise on a normal, non-error code path).
				if (this.unloaded || !this.settings.isPro) {
					return [];
				}
				// Same coercion as open(): a non-string from an external caller would
				// otherwise reject inside ContentSearcher (query.trim) instead of
				// resolving per the contract.
				const q = typeof query === "string" ? query : String(query ?? "");
				const results = await this.contentSearcher.search(q, {
					useRipgrep: true,
					includeCanvas: this.settings.includeCanvas,
					includeBases: this.settings.includeBases,
					excludeFolders: this.settings.excludeFolders,
				});
				return results.map((r) => ({
					path: r.file.path,
					basename: r.file.basename,
					line: r.line,
					snippet: r.snippet,
					score: r.score,
					engine: r.engine,
				}));
			},
			isProActive: () => this.settings.isPro,
		};
	}

	openSpotlight(initialQuery = "", initialMode: SpotlightMode = "files"): void {
		// Count opens (capped) to drive first-run onboarding density. The cap means a
		// long-time user's data.json stops being rewritten once past it.
		const next = nextOpenCount(this.settings.openCount);
		if (next !== this.settings.openCount) {
			this.settings.openCount = next;
			void this.saveSettings();
		}
		this.activeSpotlight?.close();
		this.activeSpotlight = new SpotlightModal(this.app, this, initialQuery, initialMode);
		this.activeSpotlight.open();
	}

	onSpotlightClosed(modal: SpotlightModal): void {
		if (this.activeSpotlight === modal) {
			this.activeSpotlight = null;
		}
	}

	/**
	 * The set of saved objects that register a `custom-search-<id>` command (so a
	 * user's existing hotkeys survive). Sourced from savedWorkflows (exposeAsCommand)
	 * unioned with any legacy customSearches not yet migrated — de-duped by id, which
	 * is preserved verbatim through the migration so the command id and its hotkey
	 * stay valid.
	 */
	private savedWorkflowCommandSources(): Array<{ id: string; name: string; query: string; mode: SpotlightMode }> {
		const byId = new Map<string, { id: string; name: string; query: string; mode: SpotlightMode }>();
		for (const w of this.settings.savedWorkflows) {
			if (w.exposeAsCommand) {
				byId.set(w.id, { id: w.id, name: w.name, query: w.query, mode: isSpotlightMode(w.mode) ? w.mode : "files" });
			}
		}
		for (const search of this.settings.customSearches) {
			if (!byId.has(search.id)) byId.set(search.id, { id: search.id, name: search.name, query: search.query, mode: "files" });
		}
		return [...byId.values()];
	}

	registerSavedWorkflowCommands(): void {
		for (const source of this.savedWorkflowCommandSources()) this.registerCustomSearchCommand(source);
	}

	registerCustomSearchCommand(search: { id: string; name: string; query: string; mode?: SpotlightMode }): void {
		this.addCommand({
			id: `custom-search-${search.id}`,
			name: search.name,
			callback: () => this.openSpotlight(search.query, search.mode ?? "files"),
		});
	}

	/** Revoke a `custom-search-<id>` command when its saved workflow is removed. */
	unregisterSavedWorkflowCommand(id: string): void {
		const commands = (
			this.app as unknown as { commands?: { removeCommand?: (id: string) => void } }
		).commands;
		commands?.removeCommand?.(`${this.manifest.id}:custom-search-${id}`);
	}

	deleteCustomSearch(id: string): void {
		this.settings.customSearches = this.settings.customSearches.filter((s) => s.id !== id);
		this.settings.pinnedCustomSearchIds = this.settings.pinnedCustomSearchIds.filter((pinnedId) => pinnedId !== id);
		const commands = (
			this.app as unknown as { commands?: { removeCommand?: (id: string) => void } }
		).commands;
		commands?.removeCommand?.(`${this.manifest.id}:custom-search-${id}`);
		void this.saveSettings();
	}

	togglePinnedCollection(id: string): boolean {
		if (!this.settings.isPro) return false;
		if (this.settings.pinnedCustomSearchIds.includes(id)) {
			this.settings.pinnedCustomSearchIds = this.settings.pinnedCustomSearchIds.filter((pinnedId) => pinnedId !== id);
			void this.saveSettings();
			return false;
		}
		this.settings.pinnedCustomSearchIds = [id, ...this.settings.pinnedCustomSearchIds.filter((pinnedId) => pinnedId !== id)];
		void this.saveSettings();
		return true;
	}

	trackRecent(path: string): void {
		if (this.settings.recentPaths[0] !== path) {
			const recent = this.settings.recentPaths.filter((p) => p !== path);
			recent.unshift(path);
			this.settings.recentPaths = recent.slice(0, this.settings.maxRecent);
		}
		this.bumpFrecency(path);
		this.scheduleSave();
	}

	/** Open the most recent file that isn't the active one (quick file toggle). */
	async switchToLastFile(): Promise<void> {
		const active = this.app.workspace.getActiveFile();
		const path = previousFilePath(this.settings.recentPaths, active?.path ?? "");
		const file = path ? this.app.vault.getAbstractFileByPath(path) : null;
		if (!(file instanceof TFile)) {
			new Notice("Vault Spotlight: no previous file yet.");
			return;
		}
		try {
			await this.app.workspace.getLeaf(false).openFile(file);
			this.trackRecent(file.path);
		} catch (err) {
			console.error("[VaultSpotlight] switch to last file failed", err);
			new Notice("Vault Spotlight: could not open the previous file.");
		}
	}

	/** Record an executed command so it resurfaces on an empty command query. */
	trackCommand(id: string): void {
		this.settings.recentCommandIds = pushRecentCommand(this.settings.recentCommandIds, id, MAX_RECENT_COMMANDS);
		this.scheduleSave();
	}

	/** Record a query in the recent-searches list (most-recent first, de-duped). */
	trackSearch(query: string): void {
		const q = query.trim();
		if (!q) return;
		const next = this.settings.recentSearches.filter((s) => s.toLowerCase() !== q.toLowerCase());
		next.unshift(q);
		this.settings.recentSearches = next.slice(0, MAX_RECENT_SEARCHES);
		this.scheduleSave();
	}

	/**
	 * File paths from Obsidian's core Bookmarks plugin (flattened across groups).
	 * The bookmarks API isn't in the public typings, so it's read defensively and
	 * returns [] whenever the plugin is disabled or the shape is unexpected.
	 */
	getBookmarkedPaths(): string[] {
		try {
			const internal = (
				this.app as unknown as {
					internalPlugins?: {
						getPluginById?: (id: string) => { instance?: { getBookmarks?: () => unknown[] } } | null;
					};
				}
			).internalPlugins;
			const instance = internal?.getPluginById?.("bookmarks")?.instance;
			const bookmarks = instance?.getBookmarks?.();
			if (!Array.isArray(bookmarks)) return [];

			const paths: string[] = [];
			const walk = (items: unknown[]): void => {
				for (const raw of items) {
					const item = raw as { type?: string; path?: string; items?: unknown[] };
					if (item?.type === "file" && typeof item.path === "string") {
						paths.push(item.path);
					} else if (Array.isArray(item?.items)) {
						walk(item.items);
					}
				}
			};
			walk(bookmarks);
			return paths;
		} catch {
			return [];
		}
	}

	private bumpFrecency(path: string): void {
		const fr = this.settings.fileFrecency;
		// Own-key lookup: a path like "constructor" or "__proto__" would otherwise
		// resolve to an inherited Object.prototype member and be mutated in place.
		if (path === "__proto__") return;
		const entry = Object.prototype.hasOwnProperty.call(fr, path) ? fr[path] : { count: 0, last: 0 };
		entry.count += 1;
		entry.last = Date.now();
		fr[path] = entry;
		this.pruneFrecency();
	}

	private pruneFrecency(): void {
		const keys = Object.keys(this.settings.fileFrecency);
		if (keys.length <= MAX_FRECENCY_ENTRIES) return;
		const sorted = keys.sort(
			(a, b) => this.settings.fileFrecency[b].last - this.settings.fileFrecency[a].last
		);
		const next: Record<string, { count: number; last: number }> = {};
		for (const key of sorted.slice(0, MAX_FRECENCY_ENTRIES)) {
			next[key] = this.settings.fileFrecency[key];
		}
		this.settings.fileFrecency = next;
	}

	toggleStar(path: string): boolean {
		if (!this.settings.isPro) return false;
		if (this.settings.starredPaths.includes(path)) {
			this.settings.starredPaths = this.settings.starredPaths.filter((p) => p !== path);
			void this.saveSettings();
			return false;
		}
		// Adding past the cap would silently drop the oldest star (a batch star of
		// 60 results would wipe 20 hand-picked ones): refuse and say so instead.
		if (this.settings.starredPaths.length >= this.settings.maxStarred) {
			const now = Date.now();
			if (now - this.lastStarLimitNotice > 5000) {
				this.lastStarLimitNotice = now;
				new Notice(`Vault Spotlight: you can star up to ${this.settings.maxStarred} files. Unstar one first.`);
			}
			return false;
		}
		const starred = this.settings.starredPaths.filter((p) => p !== path);
		starred.unshift(path);
		this.settings.starredPaths = starred.slice(0, this.settings.maxStarred);
		void this.saveSettings();
		return true;
	}

	isStarred(path: string): boolean {
		return this.settings.starredPaths.includes(path);
	}

	private untrackPath(path: string): void {
		// Every vault delete lands here (a folder of 300 notes is 300 calls): an
		// untracked path must not rewrite data.json.
		if (
			!this.settings.recentPaths.includes(path) &&
			!this.settings.starredPaths.includes(path) &&
			!Object.prototype.hasOwnProperty.call(this.settings.fileFrecency, path)
		) {
			return;
		}
		this.settings.recentPaths = this.settings.recentPaths.filter((p) => p !== path);
		this.settings.starredPaths = this.settings.starredPaths.filter((p) => p !== path);
		delete this.settings.fileFrecency[path];
		this.scheduleSave();
	}

	private renamePath(oldPath: string, newPath: string): void {
		const swap = (arr: string[]) => arr.map((p) => (p === oldPath ? newPath : p));
		this.settings.recentPaths = swap(this.settings.recentPaths);
		this.settings.starredPaths = swap(this.settings.starredPaths);
		const fr = this.settings.fileFrecency;
		// Own-key check, and never a "__proto__" target: an inherited member like
		// "constructor" must not be copied into the map. The old entry is dropped
		// either way, so a rename to "__proto__" loses the entry instead of leaving
		// it under a path that no longer exists.
		if (Object.prototype.hasOwnProperty.call(fr, oldPath)) {
			if (newPath !== "__proto__") fr[newPath] = fr[oldPath];
			delete fr[oldPath];
		}
		this.scheduleSave();
	}

	/**
	 * Re-verify the license key (offline) and cache the result.
	 *
	 * `persistUnchanged` is for the settings tab, where the key TEXT was just
	 * edited: it must be saved even when the Pro status didn't flip, or an
	 * invalid/typo'd key silently vanishes on the next restart. Startup calls
	 * leave it false so an unchanged verification never writes data.json.
	 */
	/**
	 * Profiles and smart collections created AFTER the one-time migration (the
	 * old "Save current setup as profile" action kept writing the legacy list)
	 * showed in Browse with no way to edit or delete them. Fold any that
	 * savedWorkflows doesn't have yet into it, by id. Pro only: legacy rows were
	 * Pro-only in Browse, so for a free user a fold would bring back entries they
	 * never saw (or deleted in 2.17). Returns whether anything was added.
	 */
	private foldLegacyWorkflows(): boolean {
		if (!this.settings.isPro) return false;
		const have = new Set(this.settings.savedWorkflows.map((w) => w.id));
		const legacyIds = new Set([
			...this.settings.searchProfiles.map((p) => p.id),
			...this.settings.customSearches.map((c) => c.id),
		]);
		const orphans = normalizeSavedWorkflows(
			buildSavedWorkflows({
				searchProfiles: this.settings.searchProfiles,
				customSearches: this.settings.customSearches,
				pinnedCustomSearchIds: this.settings.pinnedCustomSearchIds,
			})
		).filter((w) => legacyIds.has(w.id) && !have.has(w.id));
		if (orphans.length === 0) return false;
		this.settings.savedWorkflows = normalizeSavedWorkflows([...this.settings.savedWorkflows, ...orphans]);
		return true;
	}

	/** Why the current key was rejected, or "". In memory only, never persisted. */
	licenseError = "";

	async refreshLicense(persistUnchanged = false): Promise<boolean> {
		// The decision (next state + whether to persist / resync commands) is pure
		// and unit-tested in core/licenseTransition; this method just applies it.
		const verifyResult = this.settings.licenseKey ? LicenseManager.verify(this.settings.licenseKey) : null;
		this.licenseError =
			this.settings.licenseKey && verifyResult && !verifyResult.valid
				? verifyResult.error || "This key is not valid."
				: "";
		const transition = resolveLicenseTransition(
			{ isPro: this.settings.isPro, email: this.settings.licenseEmail },
			this.settings.licenseKey,
			verifyResult,
			persistUnchanged
		);
		this.settings.isPro = transition.isPro;
		this.settings.licenseEmail = transition.email;
		// Pro activated this session: fold legacy rows now, not at the next load.
		const folded = transition.isPro ? this.foldLegacyWorkflows() : false;
		const retired = this.retireHiddenActiveProfile();
		if (transition.persist || folded || retired) await this.saveSettings();
		if (transition.syncCommands) this.syncCustomSearchCommands();
		return transition.changed;
	}

	/**
	 * Custom-search commands are Pro-only and are registered once at startup
	 * (onload). When the license flips at runtime, reconcile them without a
	 * restart: register them when Pro turns on, revoke them when it lapses — so a
	 * lapsed license can't leave a live Pro command (and its hotkey) in the
	 * palette, and a freshly-entered key resurfaces saved searches immediately.
	 */
	private syncCustomSearchCommands(): void {
		if (this.settings.isPro) {
			this.registerSavedWorkflowCommands();
			return;
		}
		for (const source of this.savedWorkflowCommandSources()) {
			this.unregisterSavedWorkflowCommand(source.id);
		}
	}

	async loadSettings(): Promise<void> {
		this.applyStoredSettings(await this.readStoredSettings());
		this.settingsLoaded = true;
	}

	/**
	 * Obsidian calls this when data.json changes on disk outside this instance
	 * (Obsidian Sync or any sync client delivering another device's save). Without
	 * it memory stays stale and the next scheduled save writes the old state over
	 * the synced file.
	 *
	 * Invariants: this path never writes a backup file, never loads defaults,
	 * never shows a notice, and never saves on its own (`refreshLicense` saves
	 * only when the verified status differs from the file). A file it cannot read
	 * or parse is left alone: a half-written file is normal while a sync client is
	 * writing, and gets one more look shortly after.
	 */
	async onExternalSettingsChange(): Promise<void> {
		await this.adoptExternalSettings(false);
	}

	private async adoptExternalSettings(isRetry: boolean): Promise<void> {
		// Obsidian registers the plugin before awaiting onload, so the hook can fire
		// before the first load has finished; that load owns memory until it is done.
		if (this.unloaded || this.holdWrites || !this.settingsLoaded) return;
		const dir = this.settingsDir();
		if (!dir) return;
		const seq = ++this.externalSeq;
		let text: string;
		try {
			text = await this.app.vault.adapter.read(`${dir}/data.json`);
		} catch {
			if (!isRetry) this.retryExternalSettings();
			return;
		}
		// A newer notification owns the result.
		if (this.unloaded || seq !== this.externalSeq) return;
		// Our own write coming back.
		if (text === this.lastSettingsText || text === this.writingSettingsText) return;
		// A write of ours is in flight and will land after this file, so there is
		// nothing to adopt now. But another device's file may have replaced ours in
		// that window, so look again once the write settles.
		if (this.writingSettingsText !== null) {
			this.externalRecheck = true;
			return;
		}
		let data: unknown;
		try {
			data = JSON.parse(text);
		} catch {
			if (!isRetry) this.retryExternalSettings();
			return;
		}
		if (data === null || typeof data !== "object" || Array.isArray(data)) return;
		// A fresh install on another device writes an all-defaults file, and a sync
		// client delivers it here. Adopting it would wipe this device's workflows,
		// stars and license key, and the next save would make that permanent. Keep
		// memory and let this device's state go back to the file.
		if (!hasUserContent(data) && hasUserContent(this.settings)) {
			this.scheduleSave();
			return;
		}
		// Cancel WITHOUT flushing: a flush would write the stale state this method
		// exists to stop.
		if (this.saveTimer !== null) {
			window.clearTimeout(this.saveTimer);
			this.saveTimer = null;
		}
		const before = this.savedWorkflowCommandSources();
		this.applyStoredSettings(data);
		this.lastSettingsText = text;
		for (const source of before) this.unregisterSavedWorkflowCommand(source.id);
		await this.refreshLicense();
		// The plugin may have been disabled during the await above.
		if (this.unloaded) return;
		if (this.settings.isPro) this.registerSavedWorkflowCommands();
		this.contentSearcher?.setRipgrepCommand(this.settings.ripgrepCommand);
		// Obsidian's own redraw is disabled (see the tab's update()), so show what
		// was adopted when the tab is on screen.
		const tab = this.settingsTab;
		if (tab?.containerEl.isConnected) tab.display();
	}

	/** One more look at data.json a second later; it never re-arms itself. */
	private retryExternalSettings(): void {
		if (this.externalRetry !== null) window.clearTimeout(this.externalRetry);
		this.externalRetry = window.setTimeout(() => {
			this.externalRetry = null;
			void this.adoptExternalSettings(true);
		}, 1000);
	}

	private applyStoredSettings(data: unknown): void {
		const loaded =
			data !== null && typeof data === "object" ? (data as Partial<VaultSpotlightSettings>) : {};
		// Strip a JSON-injected "__proto__" key before the assign below. JSON.parse
		// makes it an own property, and Object.assign copies own keys via [[Set]] —
		// which for "__proto__" invokes the prototype setter and re-points
		// this.settings' prototype (a prototype-pollution vector on a corrupt/hostile
		// data.json). Own DEFAULT_SETTINGS keys still shadow reads, so isPro can't be
		// spoofed, but we don't want the tainted prototype at all.
		if (Object.prototype.hasOwnProperty.call(loaded, "__proto__")) {
			delete (loaded as Record<string, unknown>)["__proto__"];
		}
		this.settings = Object.assign({}, DEFAULT_SETTINGS, loaded);
		// The purchase link is not user-editable, so a stored value can only be an
		// out-of-date default from an earlier release.
		this.settings.purchaseUrl = DEFAULT_SETTINGS.purchaseUrl;
		// Used as strings everywhere; a hand-edited non-string would make onload throw.
		if (typeof this.settings.licenseKey !== "string") this.settings.licenseKey = "";
		if (typeof this.settings.licenseEmail !== "string") this.settings.licenseEmail = "";

		// A hand-edited "isPro": "false" is truthy; only a real true counts (the
		// license check at startup re-derives it anyway, but the migration below
		// runs first).
		this.settings.isPro = this.settings.isPro === true;
		if (!Array.isArray(this.settings.recentPaths)) this.settings.recentPaths = [];
		if (!Array.isArray(this.settings.starredPaths)) this.settings.starredPaths = [];
		if (!Array.isArray(this.settings.pinnedCustomSearchIds)) this.settings.pinnedCustomSearchIds = [];
		this.settings.workflowPresets = normalizeWorkflowPresets(this.settings.workflowPresets);
		this.settings.searchProfiles = normalizeProfiles(this.settings.searchProfiles);
		this.settings.ranking = normalizeRankingSettings(this.settings.ranking);
		if (typeof this.settings.searchAliases !== "string") this.settings.searchAliases = "";
		if (!this.settings.searchProfiles.some((profile) => profile.id === this.settings.activeProfileId)) {
			this.settings.activeProfileId = "";
		}
		// Entries must be strings too: every search path calls .trim() on them, so a
		// hand-edited `[null]` would make every query fail with "Search failed".
		this.settings.excludeFolders = Array.isArray(this.settings.excludeFolders)
			? this.settings.excludeFolders.filter((f): f is string => typeof f === "string")
			: [];
		if (!Array.isArray(this.settings.recentSearches)) {
			this.settings.recentSearches = [];
		} else {
			this.settings.recentSearches = this.settings.recentSearches
				.filter((s): s is string => typeof s === "string" && s.trim().length > 0)
				.slice(0, MAX_RECENT_SEARCHES);
		}
		// Clone unconditionally: Object.assign above is shallow, so when data.json
		// has no fileFrecency this field still points at DEFAULT_SETTINGS' shared
		// object. bumpFrecency() mutates it in place, which would otherwise leak
		// one session's frecency into the module singleton on disable/re-enable.
		if (this.settings.fileFrecency === null || typeof this.settings.fileFrecency !== "object" || Array.isArray(this.settings.fileFrecency)) {
			this.settings.fileFrecency = {};
		} else {
			// Validate each entry's SHAPE too, not just the container's. A corrupt
			// data.json with a primitive/null value (e.g. `"a.md": 5`) would crash
			// bumpFrecency's `entry.count += 1` (write to a number) or pruneFrecency's
			// `[b].last` sort (deref of null) on the very next file open. Rebuild with
			// only well-formed {count, last} entries.
			const clean: Record<string, { count: number; last: number }> = {};
			for (const [key, value] of Object.entries(this.settings.fileFrecency)) {
				const entry = value as { count?: unknown; last?: unknown } | null;
				if (
					key !== "__proto__" &&
					entry !== null &&
					typeof entry === "object" &&
					Number.isFinite(entry.count) &&
					Number.isFinite(entry.last)
				) {
					clean[key] = { count: entry.count as number, last: entry.last as number };
				}
			}
			this.settings.fileFrecency = clean;
		}
		// Enforce the entry cap on load too (not only after bumpFrecency): a corrupt
		// or hostile data.json with, say, 100k frecency keys would otherwise load
		// whole and be re-serialized on every save, self-healing only on the next
		// file open. Trim it to the top MAX_FRECENCY_ENTRIES by recency now.
		this.pruneFrecency();
		this.settings.modePrefixes = normalizeModePrefixes(this.settings.modePrefixes);
		this.settings.escapeChar = normalizeEscapeChar(this.settings.escapeChar);
		// The escape char is checked before mode prefixes, so if it equals one it
		// would silently make that mode unreachable. Reconcile to the default (or
		// a free spare) when the user's escape char collides with a live prefix.
		this.settings.escapeChar = reconcileEscapeChar(this.settings.escapeChar, this.settings.modePrefixes);
		this.settings.defaultNewTab = this.settings.defaultNewTab === true;
		// Coerce the remaining boolean toggles the same way (Object.assign copies a
		// corrupt data.json value like `"false"` — a truthy string — verbatim, which
		// would then drive behavior). Defaults: showModifiedTime/useFrecency and the
		// file-type includes are on, showPreview is off.
		this.settings.showModifiedTime = this.settings.showModifiedTime !== false;
		this.settings.showKeyboardHints = this.settings.showKeyboardHints !== false;
		this.settings.useFrecency = this.settings.useFrecency !== false;
		this.settings.showPreview = this.settings.showPreview === true;
		this.settings.includeCanvas = this.settings.includeCanvas !== false;
		this.settings.includePdf = this.settings.includePdf !== false;
		this.settings.includeBases = this.settings.includeBases !== false;
		// Delight-layer settings: coerce to safe shapes.
		this.settings.enableCalculator = this.settings.enableCalculator !== false;
		this.settings.enableDateJump = this.settings.enableDateJump !== false;
		this.settings.showHomeActions = this.settings.showHomeActions !== false;
		if (typeof this.settings.currencyRates !== "string") this.settings.currencyRates = "";
		if (typeof this.settings.captureInboxPath !== "string") this.settings.captureInboxPath = "";
		if (typeof this.settings.captureHeading !== "string") this.settings.captureHeading = "";
		this.settings.captureMode = this.settings.captureMode === "prepend" ? "prepend" : "append";
		this.settings.snippets = normalizeSnippets(this.settings.snippets);
		// Onboarding + schema marker: coerce defensively (old data.json lacks them;
		// Object.assign already supplied the defaults, this guards corrupt values).
		this.settings.openCount = coerceOpenCount(this.settings.openCount);
		this.settings.onboardingDismissed = this.settings.onboardingDismissed === true;
		this.settings.schemaVersion = Number.isInteger(this.settings.schemaVersion) ? this.settings.schemaVersion : 1;
		this.settings.recentCommandIds = (Array.isArray(this.settings.recentCommandIds) ? this.settings.recentCommandIds : [])
			.filter((id): id is string => typeof id === "string" && id.length > 0)
			.slice(0, MAX_RECENT_COMMANDS);

		// Coerce the caps so a corrupt data.json (NaN/0/negative) can't make
		// slice(0, cap) silently wipe recents/stars.
		this.settings.maxRecent = coercePositiveInt(this.settings.maxRecent, DEFAULT_SETTINGS.maxRecent);
		this.settings.maxStarred = coercePositiveInt(this.settings.maxStarred, DEFAULT_SETTINGS.maxStarred);

		// Drop malformed custom-search entries and enforce the cap.
		if (!Array.isArray(this.settings.customSearches)) {
			this.settings.customSearches = [];
		} else {
			this.settings.customSearches = this.settings.customSearches
				.filter(
					(s): s is CustomSearch =>
						!!s &&
						typeof s.id === "string" &&
						s.id.length > 0 &&
						typeof s.name === "string" &&
						typeof s.query === "string"
				)
				.slice(0, MAX_CUSTOM_SEARCHES);
		}
		const customSearchIds = new Set(this.settings.customSearches.map((search) => search.id));
		this.settings.pinnedCustomSearchIds = this.settings.pinnedCustomSearchIds
			.filter((id): id is string => typeof id === "string" && customSearchIds.has(id));
		// workflowPresets was already capped by normalizeWorkflowPresets() above.

		// Consolidate the saved-search concepts into one savedWorkflows list. Always
		// normalize what's on disk; then, ONLY when the field was ABSENT from disk (a
		// pre-consolidation data.json — distinguished from a user who deliberately
		// emptied the list), build it once from the now-validated legacy arrays. The
		// legacy arrays are kept (read-through window); MAX_SAVED_WORKFLOWS (100) is the
		// sum of the legacy caps, so nothing is truncated. Ids are reused verbatim so a
		// migrated custom search keeps its custom-search-<id> command and hotkey.
		this.settings.savedWorkflows = normalizeSavedWorkflows(this.settings.savedWorkflows);
		// Treat a corrupt non-array (e.g. null) like absent, so legacy data still migrates.
		if (!Array.isArray(loaded.savedWorkflows)) {
			this.settings.savedWorkflows = normalizeSavedWorkflows(buildSavedWorkflows(this.settings));
			if (this.settings.schemaVersion < 1) this.settings.schemaVersion = 1;
		} else {
			this.foldLegacyWorkflows();
		}
		this.retireHiddenActiveProfile();

		// Enforce caps against what was loaded from disk.
		this.settings.recentPaths = this.settings.recentPaths.slice(0, this.settings.maxRecent);
		this.settings.starredPaths = this.settings.starredPaths.slice(0, this.settings.maxStarred);
	}

	/** A legacy profile that has been folded into savedWorkflows has no row left to
	 * clear it from, so it must not stay active: its scope would override the
	 * global search settings with nothing on screen to say why. The scope itself
	 * stays available as the folded workflow. */
	private retireHiddenActiveProfile(): boolean {
		const id = this.settings.activeProfileId;
		if (!id || !this.settings.savedWorkflows.some((w) => w.id === id)) return false;
		this.settings.activeProfileId = "";
		return true;
	}

	private scheduleSave(): void {
		if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
		this.saveTimer = window.setTimeout(() => {
			this.saveTimer = null;
			void this.saveSettings();
		}, 1500);
	}

	private flushSave(): void {
		if (this.saveTimer !== null) {
			window.clearTimeout(this.saveTimer);
			this.saveTimer = null;
			void this.saveSettings();
		}
	}

	/**
	 * True when data.json exists but could neither be read nor copied aside.
	 * Every save is then skipped for the session: the first one would replace
	 * the user's only copy of their workflows, pins and license with defaults.
	 */
	private holdWrites = false;
	/** One write at a time, newest state last (see SerialWriter): overlapping
	 * saves (e.g. per-keystroke license checks) can't land out of order. */
	private settingsWriter: SerialWriter | null = null;
	/** Throttles the save-failure notice: a failing disk fails every save. */
	private lastSaveFailureNotice = 0;
	/** Text of the data.json write in flight, and of the last one that landed. A
	 * change notification whose file matches either is our own write coming back. */
	private writingSettingsText: string | null = null;
	private lastSettingsText: string | null = null;
	/** Orders overlapping external reads: only the newest may be applied. */
	private externalSeq = 0;
	private externalRetry: number | null = null;
	/** Set when a notification arrived while a write of ours was in flight; the
	 * write's completion looks at data.json again. */
	private externalRecheck = false;
	/** False until the first loadSettings() finishes: the hook can fire earlier. */
	private settingsLoaded = false;
	/** The tab registered in onload, redrawn when an outside change is adopted. */
	private settingsTab: VaultSpotlightSettingTab | null = null;
	private unloaded = false;
	/** Throttles the star-limit notice: a batch star would otherwise show one per file. */
	private lastStarLimitNotice = 0;
	/** Fallback chain for hosts without a plugin folder (tests). */
	private savePromise: Promise<void> = Promise.resolve();

	/** The plugin folder, or null outside a real install (then the stock API is used). */
	private settingsDir(): string | null {
		const dir = this.manifest?.dir;
		return dir && this.app.vault?.adapter ? normalizePath(dir) : null;
	}

	/**
	 * data.json through the adapter, NOT `loadData`, which resolves `undefined`
	 * for a corrupt file and so can't tell "unreadable" from "fresh install".
	 * See src/settingsStore.ts.
	 */
	private async readStoredSettings(): Promise<unknown> {
		const dir = this.settingsDir();
		if (!dir) return this.loadData();
		// A parse failure gets one more read: the file may simply be mid-write.
		const outcome = await loadSettingsFile(this.app.vault.adapter, dir, Date.now(), {
			wait: (ms) => new Promise((resolve) => window.setTimeout(resolve, ms)),
		});
		if (outcome.kind === "ok") {
			// The loaded bytes are this device's own state: a change notification for
			// a byte-identical file must not be mistaken for an outside change.
			if (outcome.text !== undefined) this.lastSettingsText = outcome.text;
			return outcome.data;
		}
		console.error("[VaultSpotlight] could not read settings", outcome.error);
		if (outcome.kind === "recovered") {
			new Notice(
				`Vault Spotlight: your settings could not be read, so defaults are in use. The unreadable file was kept as ${outcome.backupPath}.`,
				15000,
			);
		} else {
			this.holdWrites = true;
			new Notice(
				"Vault Spotlight: your settings could not be read. To protect them, nothing will be saved until you reload Obsidian.",
				15000,
			);
		}
		return null;
	}

	async saveSettings(): Promise<void> {
		if (this.holdWrites) return;
		const dir = this.settingsDir();
		if (!dir) {
			this.savePromise = this.savePromise.then(() => this.saveData(this.settings)).catch((err) => {
				console.error("[VaultSpotlight] failed to save settings", err);
			});
			return this.savePromise;
		}
		// Through the adapter, NOT `saveData`, which swallows write errors. Still
		// never rejects to its callers (mostly UI handlers): the failure is
		// reported here instead of vanishing.
		const adapter = this.app.vault.adapter;
		this.settingsWriter ??= new SerialWriter(async (data) => {
			this.writingSettingsText = data;
			try {
				await adapter.write(`${dir}/data.json`, data);
				this.lastSettingsText = data;
			} finally {
				this.writingSettingsText = null;
				// A notification that arrived mid-write was set aside; look at the file
				// now that ours has settled (our own text is recognised and ignored).
				if (this.externalRecheck) {
					this.externalRecheck = false;
					void this.adoptExternalSettings(false);
				}
			}
		});
		try {
			await this.settingsWriter.write(() => JSON.stringify(this.settings, null, 2));
		} catch (err) {
			console.error("[VaultSpotlight] could not save settings", err);
			const now = Date.now();
			if (now - this.lastSaveFailureNotice > 10000) {
				this.lastSaveFailureNotice = now;
				new Notice("Vault Spotlight: your settings could not be saved. See the console for the cause.");
			}
		}
	}
}

function coercePositiveInt(value: unknown, fallback: number, max = 1000): number {
	// Guard NaN/0/negative (→ fallback) AND an absurdly large value (→ clamp): a
	// hostile data.json with maxRecent: 1e9 would otherwise remove the effective
	// growth cap on recentPaths/starredPaths.
	if (!Number.isFinite(value) || (value as number) <= 0) return fallback;
	return Math.min(Math.floor(value as number), max);
}
