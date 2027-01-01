import { App, type CachedMetadata, Notice, TFile, TFolder, normalizePath, parseYaml } from "obsidian";
import type VaultSpotlightPlugin from "../main";
import { PromptModal } from "./PromptModal";
import { itemFile, type ResultItem } from "./resultTypes";
import { batchReason } from "../core/batchReason.mjs";
import {
	addTagToTags,
	coercePropertyValue,
	hasTag,
	normalizeTag,
	removeInlineTag,
	removeTagAtOffsets,
	removeTagFromTags,
	tagsKey,
} from "../core/frontmatterTags.mjs";
import { localStamp, matchFolderPath } from "../core/createTarget.mjs";
import { collectFileTags } from "../search/metadata";
import { buildMocMarkdown, buildResultMarkdown } from "../core/resultMarkdown.mjs";

/**
 * What the batch/export operations need from the modal. Kept minimal so the
 * file-mutation logic stays decoupled from modal rendering and input state.
 */
export interface BatchOpsContext {
	app: App;
	plugin: VaultSpotlightPlugin;
	/** Items an action applies to: checked results, else the full result list. */
	resultItems(): ResultItem[];
	/** How many results are checked (0 = the action applies to every result). */
	checkedCount(): number;
	/** The query to stamp into exported notes. */
	exportQuery(): string;
	close(): void;
	runSearch(): void;
	closeActionPalette(): void;
}

/**
 * Thrown inside a processFrontMatter callback to cancel its write when the
 * properties hold nothing to change (processFrontMatter re-serialises the whole
 * block otherwise, dropping comments and reshaping lists). Not a failure.
 */
class NothingToRemove extends Error {}

/**
 * Drop a leading byte-order mark from the note. processFrontMatter does not see
 * the properties of a note that starts with one: it hands its callback an empty
 * object and writes a second properties block above the real one. Obsidian
 * drops the mark itself the next time it saves the note; a note without one is
 * returned unchanged, which writes nothing.
 */
async function dropLeadingBom(ctx: BatchOpsContext, file: TFile): Promise<void> {
	await ctx.app.vault.process(file, (content) => (content.charCodeAt(0) === 0xfeff ? content.slice(1) : content));
}

function filesForBatch(ctx: BatchOpsContext): TFile[] {
	// Dedupe by path: content mode yields one row per matching line, so without
	// this a note with 15 hits got 15 parallel frontmatter writes and the notice
	// over-counted ("tag added to 15 notes" for one note).
	const seen = new Set<string>();
	const files: TFile[] = [];
	for (const item of ctx.resultItems()) {
		const file = itemFile(item);
		if (!file || seen.has(file.path)) continue;
		seen.add(file.path);
		files.push(file);
	}
	return files;
}

/**
 * Apply `op` to every file, isolating failures: one unwritable/locked note
 * can't abort the rest or surface as an unhandled promise rejection, and the
 * user always gets a summary (including how many failed). An `op` that
 * resolves `false` found nothing to do for its note: it is in neither count.
 */
async function runBatch(
	files: TFile[],
	op: (file: TFile) => Promise<void | false>,
	verb: string,
	noun = "note"
): Promise<void> {
	const outcomes = await Promise.allSettled(files.map((file) => op(file)));
	const reasons: string[] = [];
	let untouched = 0;
	outcomes.forEach((o, i) => {
		if (o.status === "rejected") reasons.push(batchReason(files[i].path, o.reason));
		else if (o.value === false) untouched++;
	});
	const failed = reasons.length;
	const ok = outcomes.length - failed - untouched;
	// The first reason is shown (one line, with the note's path); all are logged.
	notifyBatchSummary(verb, ok, failed, noun, reasons[0]);
	if (failed > 0) {
		console.error(`[VaultSpotlight] ${verb}: ${failed} of ${outcomes.length} file(s) failed.`, reasons);
	}
}

/**
 * "Vault Spotlight: <verb> N <noun>(s)[ (M failed)]." — the one summary format
 * every batch op reports through, so the parallel (runBatch) and the sequential
 * (batchMoveFiles) paths can't drift in wording or pluralisation.
 */
function notifyBatchSummary(verb: string, ok: number, failed: number, noun = "note", firstReason?: string): void {
	const base = `Vault Spotlight: ${verb} ${ok} ${noun}${ok === 1 ? "" : "s"}`;
	if (failed === 0) new Notice(`${base}.`);
	else new Notice(`${base} (${failed} failed${firstReason ? `: ${firstReason}` : ""}).`, firstReason ? 10000 : undefined);
}

function markdownFilesForBatch(ctx: BatchOpsContext): TFile[] {
	return filesForBatch(ctx).filter((file) => file.extension === "md");
}

/** "1 note" / "12 notes" — used in batch prompts so the affected count is visible. */
function countLabel(n: number, noun = "note"): string {
	return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

/**
 * The line under a batch prompt's title. With nothing checked a batch action
 * applies to EVERY result, which a user who only highlighted one row doesn't
 * expect — so say so, plainly, before anything is written.
 */
function scopeDesc(ctx: BatchOpsContext, n: number, noun = "note"): string {
	return ctx.checkedCount() > 0
		? `Applies to the ${countLabel(n, noun)} you checked.`
		: `Nothing is checked, so this applies to all ${countLabel(n, noun)} in the results. Check results first to limit it.`;
}

export function resultsAsMarkdown(ctx: BatchOpsContext): string {
	const rows = ctx.resultItems().map((item) => {
		const file = itemFile(item);
		if (!file) return null;
		let suffix = "";
		if (item.kind === "content") suffix = ` — L${item.line}: ${item.snippet}`;
		else if (item.kind === "heading") suffix = ` — ${"#".repeat(item.level)} ${item.heading}`;
		return { link: ctx.app.fileManager.generateMarkdownLink(file, ""), suffix };
	}).filter(Boolean) as Array<{ link: string; suffix?: string }>;
	return buildResultMarkdown(rows);
}

export function copyResultsAsMarkdown(ctx: BatchOpsContext): void {
	const markdown = resultsAsMarkdown(ctx);
	if (!markdown) {
		new Notice("Vault Spotlight: no results to copy.");
		return;
	}
	copyToClipboard(markdown, "Results copied");
}

export async function exportResultsToNote(ctx: BatchOpsContext): Promise<void> {
	const markdown = resultsAsMarkdown(ctx);
	if (!markdown) {
		new Notice("Vault Spotlight: no results to export.");
		return;
	}
	const stamp = localStamp(new Date(), true);
	// The query goes in as inline code: written raw, "#work" would tag the
	// export note itself and pull it into the very search it records.
	const query = ctx.exportQuery();
	const note = `# Vault Spotlight search results\n\nQuery: ${query ? asInlineCode(query) : "Browse"}\n\n${markdown}\n`;
	await createExportNote(ctx, `Search results ${stamp}.md`, note, "results exported");
}

/**
 * `text` as a Markdown code span: the fence is one backtick longer than the
 * longest run inside, and a space pads the text when it starts or ends with a
 * backtick (which would otherwise merge into the fence).
 */
function asInlineCode(text: string): string {
	const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
	const fence = "`".repeat(longest + 1);
	const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
	return `${fence}${pad}${text}${pad}${fence}`;
}

export function batchAddTag(ctx: BatchOpsContext): void {
	const files = markdownFilesForBatch(ctx);
	if (files.length === 0) {
		new Notice("Vault Spotlight: select Markdown notes first.");
		return;
	}
	new PromptModal(ctx.app, {
		title: `Add tag to ${countLabel(files.length)}`,
		desc: scopeDesc(ctx, files.length),
		placeholder: "e.g. project/alpha",
		cta: "Add tag",
		onSubmit: (raw) => {
			const cleaned = normalizeTag(raw);
			if (!cleaned) return;
			// processFrontMatter handles YAML serialization (inline AND
			// block-style tag lists) — never edit frontmatter text by hand.
			void runBatch(
				files,
				async (file) => {
					const cache = ctx.app.metadataCache.getFileCache(file);
					const existing = cache ? collectFileTags(cache) : new Set<string>();
					// Already tagged (frontmatter or inline) — leave the note untouched.
					if (existing.has(cleaned.toLowerCase())) return;
					await dropLeadingBom(ctx, file);
					await ctx.app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
						// Obsidian reads the first key matching /^tags$/i ("Tags" too).
						const key = tagsKey(fm);
						fm[key] = addTagToTags(fm[key], cleaned);
					});
				},
				"tag added to"
			);
		},
	}).open();
}

/**
 * Whether Obsidian's metadata cache for `file` was built from the version on
 * disk now: its record's mtime and size match the file's. Right after a write
 * they differ until Obsidian re-parses. The record (metadataCache.fileCache)
 * isn't public API, so when it's missing this returns undefined ("can't
 * tell") and callers rely on their other staleness checks.
 */
function cacheMatchesFile(app: App, file: TFile): boolean | undefined {
	const stamp = cacheStamp(app, file);
	return stamp === undefined ? undefined : stamp.mtime === file.stat.mtime && stamp.size === file.stat.size;
}

/** The mtime and size of the file version the cache was built from, if Obsidian exposes them. */
function cacheStamp(app: App, file: TFile): { mtime: number; size: number } | undefined {
	const records = (app.metadataCache as unknown as { fileCache?: Record<string, { mtime?: unknown; size?: unknown }> })
		.fileCache;
	const record = records?.[file.path];
	if (!record || typeof record.mtime !== "number" || typeof record.size !== "number") return undefined;
	return { mtime: record.mtime, size: record.size };
}

/**
 * The note's metadata cache once it describes the file on disk: right away
 * when it already does (unless `mustWait`), else after Obsidian re-reads the
 * note (its "changed" event), giving up after a few seconds. Null if there is
 * still none.
 */
async function freshFileCache(app: App, file: TFile, mustWait = false, timeoutMs = 3000): Promise<CachedMetadata | null> {
	const current = app.metadataCache.getFileCache(file);
	if (!mustWait && current && cacheMatchesFile(app, file) !== false) return current;
	await new Promise<void>((resolve) => {
		let settled = false;
		const timer = window.setTimeout(done, timeoutMs);
		const ref = app.metadataCache.on("changed", (changed) => {
			if (changed.path === file.path) done();
		});
		function done(): void {
			if (settled) return;
			settled = true;
			window.clearTimeout(timer);
			app.metadataCache.offref(ref);
			resolve();
		}
	});
	const after = app.metadataCache.getFileCache(file);
	return after && cacheMatchesFile(app, file) !== false ? after : null;
}

export function batchRemoveTag(ctx: BatchOpsContext): void {
	const files = markdownFilesForBatch(ctx);
	if (files.length === 0) {
		new Notice("Vault Spotlight: select Markdown notes first.");
		return;
	}
	new PromptModal(ctx.app, {
		title: `Remove tag from ${countLabel(files.length)}`,
		desc: scopeDesc(ctx, files.length),
		placeholder: "e.g. project/alpha",
		cta: "Remove tag",
		onSubmit: (raw) => {
			const cleaned = normalizeTag(raw);
			if (!cleaned) return;
			let keptNotes = 0;
			void runBatch(
				files,
				async (file) => {
					// Body tags first, while Obsidian's cache still describes the file
					// (the frontmatter edit below shifts every offset). Remove exactly
					// the occurrences Obsidian parsed as this tag, so code blocks,
					// inline code and callouts are decided by Obsidian's own parser.
					// Never a guess: with no fresh cache for this note (it was just
					// edited and Obsidian hasn't re-read it) wait for one, and if the
					// text still doesn't match it, leave the note alone and count it
					// as failed.
					const wanted = cleaned.toLowerCase();
					let keptHere = 0;
					let bodyBefore: string | null = null;
					let bodyAfter: string | null = null;
					let bodyTagRemoved = false;
					for (let attempt = 0; ; attempt++) {
						// A retry waits for Obsidian to re-read the note (it just changed).
						const cache = await freshFileCache(ctx.app, file, attempt > 0);
						if (!cache) throw new Error(`Obsidian hasn't indexed ${file.path} yet; try again in a moment.`);
						// The file version this cache describes, to hold the write to it.
						const stamp = cacheStamp(ctx.app, file);
						const offsets = (cache.tags ?? [])
							.filter((t) => normalizeTag(t.tag).toLowerCase() === wanted)
							.map((t) => t.position.start.offset);
						const sections = cache.sections ?? [];
						const cacheEnd = sections.length > 0 ? sections[sections.length - 1].position.end.offset : undefined;
						const listRanges = (cache.listItems ?? []).map(
							(li): [number, number] => [li.position.start.offset, li.position.end.offset]
						);
						let stale = false;
						let mismatch = false;
						await ctx.app.vault.process(file, (content) => {
							// processFrontMatter below throws on YAML it can't parse; find
							// that out now, before the body is written, so a note is never
							// left half-edited (throwing here cancels this write too).
							const fm = /^\uFEFF?---\r?\n(?:([\s\S]*?)\r?\n)??---[ \t]*(?:\r?\n|$)/.exec(content);
							if (fm) {
								try {
									parseYaml(fm[1] ?? "");
								} catch {
									throw new Error(`${file.path}: its properties (YAML) can't be read; the note was left alone.`);
								}
							}
							// Still the same cache, for the same file version? (Obsidian may
							// have re-read the note while this write was queued.)
							const stampMatches = stamp !== undefined && stamp.mtime === file.stat.mtime && stamp.size === file.stat.size;
							const sameCache =
								ctx.app.metadataCache.getFileCache(file) === cache && (stamp === undefined || stampMatches);
							if (!sameCache) {
								stale = true;
								return content;
							}
							// Proven fresh: Obsidian's reading decides (the text-side code
							// checks only exist to catch a stale cache).
							// vault.process hands over the raw text, a leading BOM included;
							// the cache's offsets count from after it.
							const bom = content.startsWith("\uFEFF") ? "\uFEFF" : "";
							const text = content.slice(bom.length);
							const stats: { kept?: number } = {};
							const out = removeTagAtOffsets(text, cleaned, offsets, cacheEnd, listRanges, stampMatches, stats);
							if (out === null) {
								if (stampMatches) mismatch = true;
								else stale = true;
								return content;
							}
							// Freshness unprovable (Obsidian didn't expose the cache's file
							// version): a same-length edit could hide a tag the cache never
							// saw. The text scan, used only to detect, must find none left.
							if (!stampMatches && removeInlineTag(out, cleaned) !== out) {
								mismatch = true;
								return content;
							}
							// The note is written WITHOUT its byte-order mark, because
							// processFrontMatter below does not see the properties of a note
							// that starts with one. The rollback restores `content`, mark
							// included.
							bodyBefore = content;
							bodyAfter = out;
							bodyTagRemoved = out !== text;
							keptHere = stats.kept ?? 0;
							return out;
						});
						if (mismatch) {
							throw new Error(`${file.path}: its text doesn't match where Obsidian found the tag; the note was left alone.`);
						}
						if (!stale) break;
						// The note changed under us: once more with the re-read cache.
						if (attempt >= 1) throw new Error(`${file.path} kept changing; its body tags were left alone.`);
					}
					let propsChanged = true;
					try {
						let nothingInProps = false;
						await ctx.app.fileManager
							.processFrontMatter(file, (fm: Record<string, unknown>) => {
								const key = tagsKey(fm);
								// Not in the properties: cancel the write rather than have
								// Obsidian re-serialise them for nothing.
								if (!hasTag(fm[key], cleaned)) {
									nothingInProps = true;
									throw new NothingToRemove();
								}
								const next = removeTagFromTags(fm[key], cleaned);
								if (next === null) delete fm[key];
								else fm[key] = next;
							})
							.catch((err: unknown) => {
								// Nothing was written, so there is nothing to roll back: the
								// body edit (if any) was right and stays. Any other error
								// takes the rollback path below.
								if (err instanceof NothingToRemove || nothingInProps) propsChanged = false;
								else throw err;
							});
					} catch (err) {
						// Don't leave the note half-edited: put the body back, unless it
						// has been changed again since.
						const before = bodyBefore;
						const after = bodyAfter;
						if (before !== null && after !== null && before !== after) {
							let restored = false;
							try {
								await ctx.app.vault.process(file, (content) => {
									restored = content === after;
									return restored ? before : content;
								});
							} catch (rollbackErr) {
								throw new Error(
									`${file.path}: body tags were removed but the tags property couldn't be updated, and putting the body back failed too (${batchReason(file.path, rollbackErr).slice(file.path.length + 2)})`
								);
							}
							if (!restored) {
								throw new Error(
									`${file.path}: body tags were removed but the tags property couldn't be updated, and the note changed in between, so it wasn't rolled back (${batchReason(file.path, err).slice(file.path.length + 2)})`
								);
							}
						}
						throw err;
					}
					if (keptHere > 0) keptNotes++;
					// Neither the body nor the properties held the tag: not a change.
					return !propsChanged && !bodyTagRemoved ? false : undefined;
				},
				"tag removed from"
			).then(() => {
				// Said, not hidden: a tag left where removing it would reshape the note.
				if (keptNotes > 0) {
					new Notice(
						`Vault Spotlight: #${cleaned} was kept in ${countLabel(keptNotes)}, where removing it would change the note's layout (a quote, list or code block). Remove those by hand.`
					);
				}
			});
		},
	}).open();
}

export function batchSetProperty(ctx: BatchOpsContext): void {
	const files = markdownFilesForBatch(ctx);
	if (files.length === 0) {
		new Notice("Vault Spotlight: select Markdown notes first.");
		return;
	}
	new PromptModal(ctx.app, {
		title: `Set property on ${countLabel(files.length)}`,
		desc: `${scopeDesc(ctx, files.length)} Numbers and true/false are stored as such; quote a value to keep it as text.`,
		placeholder: "key=value, e.g. status=active",
		cta: "Set property",
		onSubmit: (raw) => {
			const sep = raw.indexOf("=");
			if (sep <= 0) {
				new Notice("Vault Spotlight: use key=value.");
				return;
			}
			const key = raw.slice(0, sep).trim();
			const value = coercePropertyValue(raw.slice(sep + 1).trim());
			if (!key) return;
			void runBatch(
				files,
				async (file) => {
					await dropLeadingBom(ctx, file);
					await ctx.app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
						// Reuse an existing key that differs only in case rather
						// than adding a near-duplicate property.
						const existingKey =
							Object.keys(fm).find((k) => k.toLowerCase() === key.toLowerCase()) ?? key;
						fm[existingKey] = value;
					});
				},
				"property set on"
			);
		},
	}).open();
}

export function batchMoveFiles(ctx: BatchOpsContext): void {
	const files = filesForBatch(ctx);
	if (files.length === 0) return;
	new PromptModal(ctx.app, {
		title: `Move ${countLabel(files.length, "file")} to folder`,
		desc: scopeDesc(ctx, files.length, "file"),
		placeholder: "Folder path, e.g. Archive/2026",
		cta: "Move files",
		onSubmit: (raw) => {
			// Test before normalizePath: in the app it turns "" into "/".
			const typed = raw.trim();
			if (!typed) return;
			void (async () => {
				let folder = normalizePath(typed);
				try {
					// A folder typed in another case is the same folder on Windows and
					// macOS (createFolder would throw "already exists"): use its real path.
					const existingPaths = ctx.app.vault
						.getAllLoadedFiles()
						.filter((entry): entry is TFolder => entry instanceof TFolder)
						.map((entry) => entry.path);
					// Obsidian's adapter flags a case-insensitive file system; on a
					// case-sensitive one "archive" and "Archive" are different folders.
					const caseInsensitive = (ctx.app.vault.adapter as { insensitive?: boolean }).insensitive !== false;
					const existing = matchFolderPath(folder, existingPaths, caseInsensitive);
					if (existing !== null) folder = existing;
					else await ctx.app.vault.createFolder(folder);
				} catch (err) {
					console.error("[VaultSpotlight] move: could not create target folder", err);
					new Notice(`Vault Spotlight: could not create the folder "${folder}": ${(err instanceof Error ? err.message : String(err))}`);
					return;
				}
				// Move files one at a time: fileManager.renameFile rewrites
				// backlinks across the vault, so concurrent renames could
				// read-modify-write the same linking note and clobber each other.
				// Isolate per-file failures (a name collision on one) so they
				// don't strand the rest, and report the total.
				let moved = 0;
				let failed = 0;
				let firstReason: string | undefined;
				for (const file of files) {
					try {
						await ctx.app.fileManager.renameFile(file, normalizePath(`${folder}/${file.name}`));
						moved++;
					} catch (err) {
						failed++;
						firstReason ??= batchReason(file.path, err);
						console.error("[VaultSpotlight] move failed", file.path, err);
					}
				}
				notifyBatchSummary("moved", moved, failed, "file", firstReason);
			})();
		},
	}).open();
}

export function batchSetStarred(ctx: BatchOpsContext, starred: boolean): void {
	const files = filesForBatch(ctx);
	// Count only files whose state actually flipped to the requested one: files
	// already in that state are no-ops, and the star cap can silently refuse a new
	// star — reporting files.length in either case would overstate what happened.
	let changed = 0;
	for (const file of files) {
		if (ctx.plugin.isStarred(file.path) === starred) continue;
		ctx.plugin.toggleStar(file.path);
		if (ctx.plugin.isStarred(file.path) === starred) changed++;
	}
	new Notice(`Vault Spotlight: ${starred ? "starred" : "unstarred"} ${changed} file${changed === 1 ? "" : "s"}.`);
	ctx.runSearch();
}

export function createMocFromResults(ctx: BatchOpsContext): void {
	const rows = ctx.resultItems().map((item) => {
		const file = itemFile(item);
		if (!file) return null;
		return {
			link: ctx.app.fileManager.generateMarkdownLink(file, ""),
			folder: file.parent?.path || "/",
			snippet: item.kind === "content" ? item.snippet : item.kind === "heading" ? item.heading : "",
		};
	}).filter(Boolean) as Array<{ link: string; folder: string; snippet?: string }>;
	if (rows.length === 0) return;
	const stamp = localStamp(new Date(), false);
	const note = buildMocMarkdown(rows, { title: `Vault Spotlight MOC ${stamp}`, groupBy: "folder", includeSnippets: true });
	void createExportNote(ctx, `MOC ${stamp}.md`, note, "MOC created");
}

export function appendLinksToActiveNote(ctx: BatchOpsContext): void {
	const active = ctx.app.workspace.getActiveFile();
	if (!active || active.extension !== "md") {
		new Notice("Vault Spotlight: open a Markdown note first.");
		return;
	}
	const markdown = resultsAsMarkdown(ctx);
	if (!markdown) return;
	void ctx.app.vault
		.process(active, (content) => `${content.trimEnd()}\n\n${markdown}\n`)
		.then(() => new Notice("Vault Spotlight: links appended."))
		.catch((err) => {
			console.error("[VaultSpotlight] append links failed", err);
			new Notice(`Vault Spotlight: could not append the links: ${(err instanceof Error ? err.message : String(err))}`);
		});
}

async function createExportNote(ctx: BatchOpsContext, filename: string, note: string, message: string): Promise<void> {
	// Mirror the error-reporting the other vault-write helpers use (runBatch,
	// batchMoveFiles, renameFile): a failed write must surface a Notice, never a
	// silent unhandled rejection. Reached via `void`/`await` from MOC/export.
	try {
		const dir = "Vault Spotlight Exports";
		const existing = ctx.app.vault.getAbstractFileByPath(dir);
		if (!existing) await ctx.app.vault.createFolder(dir);
		let path = normalizePath(`${dir}/${filename}`);
		let counter = 2;
		while (ctx.app.vault.getAbstractFileByPath(path)) {
			path = normalizePath(`${dir}/${filename.replace(/\.md$/, ` ${counter}.md`)}`);
			counter++;
		}
		const file = await ctx.app.vault.create(path, note);
		ctx.close();
		await ctx.app.workspace.getLeaf(false).openFile(file);
		new Notice(`Vault Spotlight: ${message}.`);
	} catch (err) {
		console.error("[VaultSpotlight] export failed", err);
		new Notice(`Vault Spotlight: could not create the export note: ${(err instanceof Error ? err.message : String(err))}`);
	}
}

export function copyToClipboard(text: string, okMessage: string): void {
	const clip = navigator.clipboard;
	if (clip?.writeText) {
		void clip.writeText(text).then(
			() => new Notice(`Vault Spotlight: ${okMessage}`),
			() => new Notice("Vault Spotlight: copy failed")
		);
	} else {
		new Notice("Vault Spotlight: clipboard unavailable");
	}
}

export function renameFile(app: App, file: TFile): void {
	new PromptModal(app, {
		title: "Rename note",
		initial: file.basename,
		cta: "Rename",
		onSubmit: (name) => {
			const cleaned = name.replace(/[\\/:*?"<>|]/g, "").trim();
			if (!cleaned || cleaned === file.basename) return;
			const dir = file.parent?.path ? `${file.parent.path}/` : "";
			const newPath = normalizePath(`${dir}${cleaned}.${file.extension}`);
			void app.fileManager.renameFile(file, newPath).catch((err) => {
				console.error("[VaultSpotlight] rename failed", err);
				new Notice("Vault Spotlight: rename failed (name may already exist).");
			});
		},
	}).open();
}
