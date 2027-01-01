import { App, MarkdownView, Notice, TFile, moment, normalizePath } from "obsidian";
import type VaultSpotlightPlugin from "../main";
import { fillDailyTemplate } from "../core/dailyTemplate.mjs";
import { captureNotePath, insertCapture } from "../core/capture.mjs";
import { expandSnippet } from "../core/snippets.mjs";
import { copyToClipboard } from "./batchOps";
import type { ResultItem } from "./resultTypes";

/**
 * Same pinned-callable `moment` view the modal uses — keeps `moment(...)` typed
 * under `esModuleInterop` (Obsidian re-exports it as a namespace). We only format.
 */
const formatMoment = moment as unknown as (input?: number) => { format(fmt?: string): string };

/**
 * What the capture / daily-note / calc / snippet execution needs from the modal.
 * Deliberately tiny (the same shape as BatchOpsContext) so these vault-writing side
 * effects stay decoupled from modal rendering and selection state.
 */
export interface CaptureHost {
	app: App;
	plugin: VaultSpotlightPlugin;
	close(): void;
	recordSearch(): void;
}

/**
 * The "delight" execution cluster extracted from SpotlightModal: opening/creating
 * dated daily notes (honoring Daily Notes / Periodic Notes config + templates),
 * quick capture, snippet insertion, and calculator copy/insert. Pure parsing lives
 * in core (fillDailyTemplate, insertCapture, expandSnippet); this owns the Obsidian
 * vault/workspace side effects.
 */
export class CaptureController {
	constructor(private host: CaptureHost) {}

	private get app(): App {
		return this.host.app;
	}

	/** Daily-note folder + moment format + template from core or Periodic Notes. */
	dailyNoteConfig(): { folder: string; format: string; template: string; periodic: boolean } {
		const internal = (
			this.app as unknown as {
				internalPlugins?: {
					getPluginById?: (
						id: string
					) => { instance?: { options?: { folder?: string; format?: string; template?: string } } } | null;
				};
			}
		).internalPlugins;
		const opts = internal?.getPluginById?.("daily-notes")?.instance?.options;
		if (opts && (opts.format || opts.folder !== undefined)) {
			return {
				folder: (opts.folder ?? "").trim(),
				format: (opts.format || "YYYY-MM-DD").trim(),
				template: (opts.template ?? "").trim(),
				periodic: false,
			};
		}
		const periodic = (
			this.app as unknown as {
				plugins?: { plugins?: Record<string, { settings?: { daily?: { folder?: string; format?: string; template?: string } } }> };
			}
		).plugins?.plugins?.["periodic-notes"];
		const pd = periodic?.settings?.daily;
		if (pd && (pd.format || pd.folder)) {
			return {
				folder: (pd.folder ?? "").trim(),
				format: (pd.format || "YYYY-MM-DD").trim(),
				template: (pd.template ?? "").trim(),
				periodic: true,
			};
		}
		return { folder: "", format: "YYYY-MM-DD", template: "", periodic: false };
	}

	resolveDatePath(ms: number): { path: string; exists: boolean } {
		const config = this.dailyNoteConfig();
		const { format } = config;
		let folder = config.folder;
		// Core Daily notes with no folder set creates the note wherever "Default
		// location for new notes" points; Periodic Notes uses the vault root.
		if (!folder && !config.periodic) {
			const parent = (
				this.app.fileManager as unknown as { getNewFileParent?: (sourcePath: string) => { path: string } | null }
			).getNewFileParent?.("");
			if (parent && parent.path !== "/") folder = parent.path;
		}
		const name = formatMoment(ms).format(format);
		const path = normalizePath(folder ? `${folder}/${name}.md` : `${name}.md`);
		const exists = this.app.vault.getAbstractFileByPath(path) instanceof TFile;
		return { path, exists };
	}

	/**
	 * Build the initial content for a NEW daily note by expanding the user's
	 * configured Daily Notes / Periodic Notes template. Returns "" when no template
	 * is configured or the file doesn't exist. A template that exists but can't be
	 * READ throws TemplateReadError instead: creating the note blank and reporting
	 * success left a template-less daily note the user had to notice and fix.
	 */
	private async dailyTemplateContent(ms: number): Promise<string> {
		const { format, template } = this.dailyNoteConfig();
		if (!template) return "";
		const rel = template.endsWith(".md") ? template : `${template}.md`;
		const file = this.app.vault.getAbstractFileByPath(normalizePath(rel));
		if (!(file instanceof TFile)) return "";
		let raw: string;
		try {
			raw = await this.app.vault.cachedRead(file);
		} catch (err) {
			throw new TemplateReadError(file.path, err);
		}
		const when = formatMoment(ms);
		const title = when.format(format);
		return fillDailyTemplate(raw, (kind, fmt) => {
			if (kind === "title") return title;
			if (kind === "time") return when.format(fmt || "HH:mm");
			return when.format(fmt || "YYYY-MM-DD");
		});
	}

	/** Create the parent folder chain for `filePath` if it doesn't exist yet. */
	private async ensureFolder(filePath: string): Promise<void> {
		const slash = filePath.lastIndexOf("/");
		if (slash === -1) return;
		const dir = filePath.slice(0, slash);
		if (!dir || this.app.vault.getAbstractFileByPath(dir)) return;
		try {
			await this.app.vault.createFolder(dir);
		} catch {
			// Already created by a concurrent op — safe to ignore.
		}
	}

	async openOrCreateDatedNote(ms: number): Promise<void> {
		const { path } = this.resolveDatePath(ms);
		try {
			let file = this.app.vault.getAbstractFileByPath(path);
			if (!(file instanceof TFile)) {
				await this.ensureFolder(path);
				file = await this.app.vault.create(path, await this.dailyTemplateContent(ms));
			}
			if (file instanceof TFile) {
				await this.app.workspace.getLeaf(false).openFile(file);
				this.host.plugin.trackRecent(file.path);
			}
		} catch (err) {
			console.error("[VaultSpotlight] open daily note failed", err);
			new Notice(
				err instanceof TemplateReadError
					? `Vault Spotlight: the daily note wasn't created because its template "${err.path}" could not be read.`
					: "Vault Spotlight: could not open the daily note. See the developer console for the cause."
			);
		}
	}

	async runCapture(item: Extract<ResultItem, { kind: "capture" }>): Promise<void> {
		const text = item.text.trim();
		if (!text) {
			new Notice("Vault Spotlight: type something to capture.");
			return;
		}
		const settings = this.host.plugin.settings;
		const now = Date.now();
		// Test the inbox path for emptiness BEFORE normalizePath: in Obsidian
		// normalizePath("") returns "/", which would slip past a check made after it.
		const inboxPath = captureNotePath(settings.captureInboxPath);
		const path =
			item.target === "inbox"
				? inboxPath
					? normalizePath(inboxPath)
					: ""
				: this.resolveDatePath(now).path;
		if (!path) {
			new Notice("Vault Spotlight: no capture target configured.");
			return;
		}
		this.host.recordSearch();
		this.host.close();
		try {
			await this.ensureFolder(path);
			let file = this.app.vault.getAbstractFileByPath(path);
			// A brand-new daily note gets the configured daily template so a capture
			// doesn't land in a blank file where a templated note was expected.
			if (!(file instanceof TFile)) {
				// Read only when creating: an unreadable template must not block a
				// capture into a daily note that already exists.
				const initial = item.target === "daily" ? await this.dailyTemplateContent(now) : "";
				file = await this.app.vault.create(path, initial);
			}
			// The path exists but is a folder (or the create returned nothing
			// usable): fail loudly so the catch below reports it and keeps the text.
			if (!(file instanceof TFile)) throw new Error(`capture target ${path} is not a note`);
			// vault.process is an atomic read-modify-write, so a sync or another
			// plugin writing the note between our read and write can't be clobbered
			// (same pattern batchOps uses).
			const opts = {
				mode: settings.isPro ? settings.captureMode : "append",
				heading: settings.isPro ? settings.captureHeading : "",
			};
			await this.app.vault.process(file, (existing) => insertCapture(existing, text, opts));
			new Notice(`Vault Spotlight: captured to ${file.basename}.`);
		} catch (err) {
			console.error("[VaultSpotlight] capture failed", err);
			// The modal is already closed, so the notice carries the text: a failed
			// capture must never silently lose what the user typed.
			const reason =
				err instanceof TemplateReadError
					? `the daily-note template "${err.path}" could not be read`
					: "see the developer console for the cause";
			new Notice(`Vault Spotlight: capture failed (${reason}). Not saved: "${text}"`, 15000);
		}
	}

	async insertSnippet(item: Extract<ResultItem, { kind: "snippet" }>): Promise<void> {
		const editor = this.app.workspace.getActiveViewOfType(MarkdownView)?.editor ?? null;
		const selection = editor?.getSelection() ?? "";
		let clipboard = "";
		if (item.body.includes("{{clipboard}}")) {
			try {
				clipboard = await navigator.clipboard.readText();
			} catch {
				clipboard = "";
			}
		}
		const { text, cursorOffset } = expandSnippet(item.body, {
			date: formatMoment().format("YYYY-MM-DD"),
			time: formatMoment().format("HH:mm"),
			clipboard,
			selection,
		});
		this.host.close();
		if (editor) {
			const from = editor.getCursor("from");
			editor.replaceSelection(text);
			const caret = editor.offsetToPos(editor.posToOffset(from) + cursorOffset);
			editor.setCursor(caret);
			editor.focus();
		} else {
			void copyToClipboard(text, "Snippet copied");
		}
	}

	copyCalcResult(item: Extract<ResultItem, { kind: "calc" }>): void {
		void copyToClipboard(item.result, `Copied ${item.result}`);
		this.host.close();
	}

	insertCalcResult(item: Extract<ResultItem, { kind: "calc" }>): void {
		const editor = this.app.workspace.getActiveViewOfType(MarkdownView)?.editor;
		if (!editor) {
			this.copyCalcResult(item);
			return;
		}
		this.host.close();
		editor.replaceSelection(item.result);
		editor.focus();
	}
}

/** The configured daily-note template exists but could not be read. */
class TemplateReadError extends Error {
	constructor(
		readonly path: string,
		readonly cause: unknown
	) {
		super(`could not read template ${path}`);
	}
}
