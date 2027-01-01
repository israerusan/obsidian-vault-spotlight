import { App, TFile } from "obsidian";
import { compareContentRows, MAX_INDEXED_LINE_LEN, type ContentSearchResult } from "./ContentSearcher";
import { parseContentQuery } from "../core/advancedQuery.mjs";

interface ChildProcessModule {
	execFile: (
		command: string,
		args: string[],
		options: Record<string, unknown>,
		callback: (
			error: (Error & { code?: number | string; killed?: boolean }) | null,
			stdout: string,
			stderr?: string
		) => void
	) => { kill: () => boolean };
}

function getChildProcess(): ChildProcessModule | null {
	try {
		// Desktop only: Electron exposes require on the window; on mobile this
		// is undefined and the caller falls back to the in-memory index.
		const req = (window as unknown as { require?: (id: string) => unknown }).require;
		if (!req) return null;
		return req("child_process") as ChildProcessModule;
	} catch {
		return null;
	}
}

function getEnv(name: string): string {
	try {
		const proc = (window as unknown as { process?: { env?: Record<string, string | undefined> } })
			.process;
		return proc?.env?.[name] ?? "";
	} catch {
		return "";
	}
}

/**
 * Places `rg` commonly lives when it isn't on PATH, tried in order after the
 * configured command fails. VS Code bundles ripgrep, so many users have a
 * working binary without knowing it.
 */
function candidateCommands(configured: string): string[] {
	const candidates = [configured];
	if (configured !== "rg") candidates.push("rg");
	const home = getEnv("USERPROFILE") || getEnv("HOME");
	const localAppData = getEnv("LOCALAPPDATA");
	if (localAppData) {
		candidates.push(
			`${localAppData}\\Microsoft\\WinGet\\Links\\rg.exe`,
			`${localAppData}\\Programs\\Microsoft VS Code\\resources\\app\\node_modules\\@vscode\\ripgrep\\bin\\rg.exe`
		);
	}
	if (home) {
		candidates.push(`${home}\\scoop\\shims\\rg.exe`);
	}
	candidates.push(
		"C:\\ProgramData\\chocolatey\\bin\\rg.exe",
		"/opt/homebrew/bin/rg",
		"/usr/local/bin/rg",
		"/usr/bin/rg"
	);
	return Array.from(new Set(candidates));
}

/**
 * Whether an exit-code-2 run of rg failed only on paths it could not walk: every
 * non-empty stderr line is a per-path traversal error (a dangling link or a
 * link loop), not a bad pattern, bad flag or other failure of the run itself.
 *
 * With --follow, one such path makes rg exit 2 although stdout still holds every
 * match from the paths it could read. Using that output is safe: the skipped
 * paths are ones Obsidian cannot index either, so the index search would not
 * find anything there. Falling back instead would pay a full rg scan and then the
 * index search on every keystroke.
 */
export function isTraversalOnlyFailure(stderr: string): boolean {
	const lines = stderr.split(/\r?\n/).filter((line) => line.trim() !== "");
	return lines.length > 0 && lines.every((line) => line.includes("(os error ") || line.includes("File system loop found"));
}

/** Escape a word for ripgrep's (Rust) regex syntax: exactly its meta characters. */
export function escapeRegex(word: string): string {
	return word.replace(/[\\.+*?()|[\]{}^$#&\-~]/g, "\\$&");
}

/** Every ordering of `items`. */
function permutations<T>(items: T[]): T[][] {
	if (items.length <= 1) return [items];
	const out: T[][] = [];
	items.forEach((item, i) => {
		for (const rest of permutations([...items.slice(0, i), ...items.slice(i + 1)])) out.push([item, ...rest]);
	});
	return out;
}

/** Largest group spelled out as a regex; 5 words = 120 orders. */
const MAX_EXACT_WORDS = 5;
/** Bound on alternatives in one group's regex (overlaps multiply them). */
const MAX_EXACT_ALTERNATIVES = 2000;

/**
 * A ripgrep (Rust) regex matching exactly the lines that contain every word of
 * `words` as a substring, case-insensitively — the fallback's
 * `words.every((w) => line.includes(w))` — or null when the group is too big.
 *
 * Rust regex has no lookahead, so the AND is spelled out. Sort one line's word
 * occurrences by start position: each next one either starts after the text
 * covered so far (`.*` between them), lies inside it, or overlaps its end
 * ("foo" + "oob" -> "foob"). Enumerating every order with those three cases
 * gives literal segments joined by `.*`, one alternative per shape: "foo oob"
 * is `foo.*oob|foob|oob.*foo`, and "foo foo" is `foo`, so overlapping and
 * repeated words match like the fallback.
 */
export function groupPattern(words: string[]): string | null {
	const tokens = Array.from(new Set(words.map((w) => w.toLowerCase()).filter(Boolean)));
	if (tokens.length === 0 || tokens.length > MAX_EXACT_WORDS) return null;
	const shapes = new Map<string, string[]>();
	for (const order of permutations(tokens)) {
		let partial: string[][] = [[order[0]]];
		for (const word of order.slice(1)) {
			const next: string[][] = [];
			for (const segs of partial) {
				const last = segs[segs.length - 1];
				// After what's covered so far.
				next.push([...segs, word]);
				// Inside it.
				if (last.includes(word)) next.push(segs);
				// Overlapping its end by k characters.
				for (let k = Math.min(last.length, word.length) - 1; k >= 1; k--) {
					if (last.endsWith(word.slice(0, k))) next.push([...segs.slice(0, -1), last + word.slice(k)]);
				}
			}
			partial = next;
			if (partial.length > MAX_EXACT_ALTERNATIVES) return null;
		}
		for (const segs of partial) shapes.set(segs.join("\u0000"), segs);
		if (shapes.size > MAX_EXACT_ALTERNATIVES) return null;
	}
	// "\u0130".toLowerCase() is "i" + U+0307, which rg's simple case folding never
	// matches against "\u0130"; accept either spelling.
	return Array.from(shapes.values(), (segs) =>
		segs.map((seg) => escapeRegex(seg).replace(/i\u0307/g, "(?:i\u0307|\u0130)")).join(".*")
	).join("|");
}

export class RipgrepSearcher {
	/** The command that answered `--version`, or null when none did. */
	private resolvedCommand: string | null | undefined = undefined;
	/** In-flight probe, shared so fast typing doesn't launch duplicate cascades. */
	private resolvePromise: Promise<string | null> | null = null;
	/** The modal's in-flight rg process: a newer modal search replaces it. */
	private currentChild: { kill: () => boolean; superseded?: boolean } | null = null;
	/** Every in-flight process (API searches included), killed on dispose(). */
	private children = new Set<{ kill: () => boolean; superseded?: boolean }>();

	constructor(
		private app: App,
		private command: string
	) {}

	async isAvailable(): Promise<boolean> {
		return (await this.resolveCommand()) !== null;
	}

	/**
	 * Try the configured command, then well-known install locations, caching
	 * whichever answers `--version` first.
	 */
	private resolveCommand(): Promise<string | null> {
		if (this.resolvedCommand !== undefined) return Promise.resolve(this.resolvedCommand);
		// Coalesce concurrent callers (fast typing) onto one probe cascade instead
		// of each re-running the serial candidate loop and its `rg --version` spawns.
		if (this.resolvePromise) return this.resolvePromise;
		this.resolvePromise = (async () => {
			const cp = getChildProcess();
			if (!cp) {
				this.resolvedCommand = null;
				return null;
			}
			for (const candidate of candidateCommands(this.command)) {
				const ok = await new Promise<boolean>((resolve) => {
					try {
						cp.execFile(candidate, ["--version"], { timeout: 3000, windowsHide: true }, (error) =>
							resolve(!error)
						);
					} catch {
						resolve(false);
					}
				});
				if (ok) {
					this.resolvedCommand = candidate;
					return candidate;
				}
			}
			this.resolvedCommand = null;
			return null;
		})().finally(() => {
			this.resolvePromise = null;
		});
		return this.resolvePromise;
	}

	/**
	 * Returns matches, or `null` when ripgrep could not run at all (missing
	 * binary, no vault path, or a non-"no-match" error). A `null` return is the
	 * caller's signal to fall back to the in-memory index; an empty array means
	 * ripgrep ran fine and genuinely found nothing — the caller should trust it
	 * and NOT build a full-vault index just to also find nothing.
	 */
	async search(
		query: string,
		options: {
			limit: number;
			excludeFolders?: string[];
			/** False once a newer search started; checked before this one spawns rg. */
			isCurrent?: () => boolean;
		}
	): Promise<ContentSearchResult[] | null> {
		// DNF groups: AND within a group, OR across groups (see parseContentQuery).
		const { groups } = parseContentQuery(query);
		if (groups.length === 0) return [];
		const cp = getChildProcess();
		const command = await this.resolveCommand();
		if (!cp || !command) return null;

		const vaultPath = (this.app.vault.adapter as { basePath?: string }).basePath;
		if (!vaultPath) return null;

		// Anchor rg on the longest (typically most selective) token of EACH group,
		// passed as one `-e` fixed-string pattern per anchor — giving OR at the rg
		// level across groups. Then verify each returned line against the full DNF
		// below, since rg's default regex engine can't express unordered "contains
		// all" per group.
		const anchors = Array.from(new Set(groups.map((g) => g.reduce((a, b) => (b.length >= a.length ? b : a)))));
		// Exact mode: ask rg for lines that contain EVERY word of a group (see
		// groupPattern), so each line rg emits already satisfies the query and the
		// per-file cap can't fill up with anchor-only lines and hide the one line
		// that has all the words (which the anchor + post-filter approach below
		// did in a file with 500+ lines holding only the longest word). Groups too
		// big to spell out (over 5 words) fall back to that approach.
		const groupPatterns = groups.map(groupPattern);
		const exact = groupPatterns.every((p): p is string => p !== null);
		const patterns = exact ? groupPatterns : anchors;
		// Post-filtering is needed whenever a single anchor per line can't prove the
		// whole query: multiple OR groups (a line matching anchor A might not satisfy
		// group A's other tokens) or any group with more than one token.
		const needsPostFilter = groups.length > 1 || groups.some((g) => g.length > 1);

		const args = [
			"-i",
			// Treat the query literally, matching the vault/canvas fallback's
			// String.includes semantics. Without this, regex metacharacters give
			// different (or invalid → empty) results depending on rg availability.
			// Exact mode builds real regexes instead, from escaped words.
			...(exact ? [] : ["--fixed-strings"]),
			"--line-number",
			"--no-heading",
			"--color",
			"never",
			// Obsidian follows symlinked/junction folders, so rg must too. Safe because
			// lines rg emits for paths Obsidian does not know already fail path
			// resolution and are dropped. A dangling link or a link loop makes rg exit
			// 2 even though its matches are complete; see isTraversalOnlyFailure.
			"--follow",
			// Vaults are often git repos with a .gitignore; without this rg
			// silently skips ignored notes that Obsidian itself still indexes,
			// so Pro users would see FEWER results than the free fallback.
			// (Hidden/dot folders stay skipped — matching Obsidian's indexing.)
			"--no-ignore",
			"--max-count",
			// Per-file match cap. It exists only to bound the pipe (a common word in
			// a huge vault), NOT to diversify results — so it must be generous enough
			// that a single dense file isn't truncated below the requested `limit`
			// (the in-process fallback has no per-file cap, so a tight cap here made rg
			// return fewer results for the same query). A multi-word query needs even
			// more anchor hits per file because the all-tokens filter below discards
			// anchor-only lines — so the multi cap mirrors the in-process fallback's
			// own working-set bound (softCap = max(limit*10, 500) in ContentSearcher),
			// meaning a file would need more anchor hits than the fallback ever
			// considers before rg could return fewer results. maxBuffer overflow is
			// handled gracefully downstream.
			// Headroom over `limit` for lines parseOutput discards: matches only past
			// the MAX_INDEXED_LINE_LEN character cut (exact mode), or anchor-only
			// lines (multi-word groups too big for exact mode). A file needs 500+
			// such lines before rg could return fewer results than the fallback.
			exact && !needsPostFilter
				? String(Math.max(options.limit * 2, options.limit + 50))
				: String(Math.max(options.limit * 10, 500)),
			// Cap line length so a minified/one-line file can't blow maxBuffer.
			// `--max-columns-preview` still prints a usable prefix of an over-long line
			// instead of an "omitted" notice, so the AND filter and snippet below see
			// real text. rg counts BYTES, the fallback counts characters, so the rg
			// cap is 4 bytes (the UTF-8 maximum) per character: rg always hands back
			// at least the MAX_INDEXED_LINE_LEN characters the fallback indexes, and
			// parseOutput cuts each line to exactly that many before matching, so a
			// long CJK line matches the same way under both engines.
			"--max-columns",
			String(MAX_INDEXED_LINE_LEN * 4),
			"--max-columns-preview",
			// Markdown only. Canvas (single-line JSON) and Bases (YAML) are
			// searched by their structure-aware searchers in ContentSearcher, not
			// by rg line globs that would mangle their snippets.
			// --iglob: Obsidian lowercases extensions, so README.MD is a note. It stays
			// before the excluding globs below (later globs win).
			"--iglob",
			"*.md",
		];

		for (const folder of options.excludeFolders ?? []) {
			const f = String(folder).trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
			// --iglob (case-insensitive) so excluding "notes" also skips "Notes",
			// matching the in-process fallback, which lowercases both sides. A
			// case-sensitive -g here would leak excluded folders into rg results
			// only, giving different output depending on whether rg resolved.
			// Escape glob metacharacters: the fallback treats the folder as a
			// literal prefix, so "docs[old]" must not become a character class (which
			// leaked docs[old]/ and hid docso/, docsd/ … only when rg was the engine).
			// Backslashes were already turned into "/" above, so escaping is safe.
			const literal = f.replace(/[[\]{}*?!]/g, "\\$&");
			if (f) args.push("--iglob", `!${literal}/**`);
		}

		// One `-e` fixed-string pattern per group anchor gives OR across groups at
		// the rg level. Search "." with cwd=vaultPath so rg emits vault-relative
		// paths that map straight onto TFile.path (no absolute-prefix parsing).
		for (const pattern of patterns) args.push("-e", pattern);
		// Anchor mode is a fixed-string match, so spell the "İ" variant (see
		// groupPattern) as an extra pattern.
		if (!exact) {
			for (const anchor of anchors) {
				if (anchor.includes("i\u0307")) args.push("-e", anchor.replace(/i\u0307/g, "\u0130"));
			}
		}
		args.push("--", ".");

		// Per-group AND post-filter (a line matches if it satisfies ANY group). Run
		// on EVERY line, even when rg's own match proves the query: parseOutput
		// first cuts the line to the fallback's MAX_INDEXED_LINE_LEN characters, and
		// a match rg found past that point doesn't exist for the fallback either.
		const needAnyGroup = groups.map((g) => g.map((t) => t.toLowerCase()));

		// resolveCommand() above may have awaited; if a newer search started
		// meanwhile, stop here rather than kill ITS process below.
		if (options.isCurrent && !options.isCurrent()) return [];
		// A new keystroke supersedes the modal's still-running search: kill it so
		// fast typing can't stack up concurrent full-vault rg processes. Only
		// modal searches (which pass isCurrent) replace each other; a public
		// search() API call neither kills one nor gets killed.
		const fromModal = options.isCurrent !== undefined;
		if (fromModal) this.killModalChild();

		return new Promise<ContentSearchResult[] | null>((resolve) => {
			let child: { kill: () => boolean; superseded?: boolean };
			try {
				child = cp.execFile(
					command,
					args,
					{
						cwd: vaultPath,
						timeout: 8000,
						maxBuffer: 32 * 1024 * 1024,
						windowsHide: true,
					},
					(error, stdout, stderr) => {
						if (this.currentChild === child) this.currentChild = null;
						this.children.delete(child);
						if (!error) {
							resolve(this.parseOutput(String(stdout ?? ""), options.limit, needAnyGroup));
							return;
						}
						// Exit code 1 = ran successfully, no matches. Trust it (return
						// the parsed — usually empty — result, NOT null).
						if (error.code === 1) {
							resolve(this.parseOutput(String(stdout ?? ""), options.limit, needAnyGroup));
							return;
						}
						// Killed because a newer search superseded this one: return
						// empty (the caller's generation check discards it) rather
						// than null, which would trigger a pointless index build.
						if (child.superseded) {
							resolve([]);
							return;
						}
						// Buffer overflow on a very common token ("the", "note"): rg
						// killed the pipe but the stdout we captured is real match
						// lines, and parseOutput slices to `limit` anyway. Use the
						// partial output instead of returning null — otherwise every
						// keystroke for a common query rebuilds a full-vault index,
						// exactly the work rg was meant to avoid.
						if (error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
							resolve(this.parseOutput(String(stdout ?? ""), options.limit, needAnyGroup));
							return;
						}
						// Exit code 2 from unreadable paths only (broken or looping folder
						// links): the matches on stdout are complete for everything
						// Obsidian can index. Any other stderr line keeps the fallback.
						if (error.code === 2 && isTraversalOnlyFailure(String(stderr ?? ""))) {
							resolve(this.parseOutput(String(stdout ?? ""), options.limit, needAnyGroup));
							return;
						}
						// Spawn failure (ENOENT): the cached binary moved or was
						// uninstalled. Clear the cache so the next search re-probes the
						// candidate locations instead of spawn-erroring on every
						// keystroke and silently falling back forever.
						if (error.code === "ENOENT") this.resolvedCommand = undefined;
						// Any other failure (timeout, crash) → fall back.
						resolve(null);
					}
				);
			} catch {
				// Synchronous spawn throw is also a "binary gone" signal — re-probe
				// next time rather than trusting the stale resolved command.
				this.resolvedCommand = undefined;
				resolve(null);
				return;
			}
			this.children.add(child);
			if (fromModal) this.currentChild = child;
		});
	}

	private killModalChild(): void {
		if (this.currentChild) {
			this.currentChild.superseded = true;
			try {
				this.currentChild.kill();
			} catch {
				// Process may have already exited.
			}
			this.children.delete(this.currentChild);
			this.currentChild = null;
		}
	}

	/** Kill every in-flight rg process (plugin unload, or command change). */
	dispose(): void {
		for (const child of this.children) {
			child.superseded = true;
			try {
				child.kill();
			} catch {
				// Process may have already exited.
			}
		}
		this.children.clear();
		this.currentChild = null;
	}

	private parseOutput(
		output: string,
		limit: number,
		needAnyGroup: string[][]
	): ContentSearchResult[] {
		const results: ContentSearchResult[] = [];
		const lines = output.split("\n").filter(Boolean);
		// Built lazily and only when a direct vault lookup misses (rare —
		// rg emits vault-relative paths that normally map straight to TFile.path).
		let suffixMap: Map<string, TFile> | null = null;

		for (const line of lines) {
			const resolved = this.resolveRgLine(line, () => (suffixMap ??= this.buildSuffixMap()));
			if (!resolved) continue;
			const { file, lineNum } = resolved;
			// Drop rg's `--max-columns-preview` marker (appended to lines over 2000
			// BYTES — so a shorter non-ASCII line can carry it too). It isn't note
			// text: left in, it showed in snippets (rg engine only) and could even
			// satisfy the token post-filter below ("omitted", "line").
			// Then cut to the fallback's per-line cap, in characters (see --max-columns).
			const snippet = resolved.snippet
				.replace(/ ?\[\.\.\. omitted end of long line\]\s*$/, "")
				.slice(0, MAX_INDEXED_LINE_LEN);

			// DNF post-filter: keep the line only if what the fallback would index
			// fully satisfies ANY group (every token of that group present) —
			// mirroring the in-process fallback's groups.some(g=>g.every()).
			const low = snippet.toLowerCase();
			if (!needAnyGroup.some((g) => g.every((tk) => low.includes(tk)))) continue;

			results.push({
				file,
				line: lineNum,
				// Whole trimmed line, capped like the index; ContentSearcher windows it.
				snippet: snippet.trim().slice(0, MAX_INDEXED_LINE_LEN),
				// Gentle early-line preference with a floor — never negative, so a
				// late-line match can't sort below everything regardless of relevance.
				// Base 100 (NOT higher) so it matches the in-process/worker markdown
				// score exactly: canvas (90) and base (85) rows merge against whichever
				// engine ran, so a mismatched base here would flip the relative order of
				// a canvas/base hit vs a deep-line markdown hit depending on whether
				// ripgrep happens to be installed. Keep all three markdown paths equal.
				// (lineNum - 1) matches the 0-based loop index the worker/in-process
				// scorers use, so scores don't drift by one at every 10th line.
				score: Math.max(1, 100 - Math.floor((lineNum - 1) / 10)),
				engine: "ripgrep",
			});
		}

		// Same deterministic (score, path, line) comparator the worker and in-process
		// fallback use — so when no Canvas/Base rows are merged (mergeResults would
		// otherwise re-sort), tied ripgrep rows are ordered identically to the
		// fallback rather than by rg's file-walk order.
		return results.sort(compareContentRows).slice(0, limit);
	}

	/**
	 * Parse one `path:line:content` rg output line into a resolved file + line +
	 * snippet. Both the path (colons are legal in filenames on macOS/Linux) and the
	 * content can contain ":<digits>:", so the split point is ambiguous from the
	 * text alone — e.g. `plan:1:draft.md:5:text` could split at `:1:` or `:5:`. Try
	 * each `:<digits>:` boundary left-to-right and take the FIRST whose path
	 * resolves to a real vault file; that disambiguates a colon-in-path from a
	 * colon-in-content. Returns null when nothing resolves (dropped, as before).
	 */
	private resolveRgLine(
		line: string,
		getSuffixMap: () => Map<string, TFile>
	): { file: TFile; lineNum: number; snippet: string } | null {
		const re = /:(\d+):/g;
		let m: RegExpExecArray | null;
		while ((m = re.exec(line)) !== null) {
			const rawPath = line.slice(0, m.index);
			if (!rawPath) continue;
			const normalized = rawPath.replace(/\\/g, "/").replace(/^\.\//, "");
			let file: TFile | undefined;
			const direct = this.app.vault.getAbstractFileByPath(normalized);
			// rg reports paths as the filesystem stores them — NFD on macOS — while
			// Obsidian keys its files in NFC, so "Café.md" missed the direct lookup
			// and the line was dropped (the in-process index still found it).
			const nfc = direct instanceof TFile ? null : this.app.vault.getAbstractFileByPath(normalized.normalize("NFC"));
			if (direct instanceof TFile) {
				file = direct;
			} else if (nfc instanceof TFile) {
				file = nfc;
			} else {
				file = this.findFileBySuffix(getSuffixMap(), normalized.normalize("NFC"));
			}
			if (file) {
				return { file, lineNum: Number(m[1]), snippet: line.slice(m.index + m[0].length) };
			}
		}
		return null;
	}

	private buildSuffixMap(): Map<string, TFile> {
		const map = new Map<string, TFile>();
		for (const file of this.app.vault.getFiles()) {
			map.set(file.path, file);
		}
		return map;
	}

	private findFileBySuffix(fileMap: Map<string, TFile>, path: string): TFile | undefined {
		const suffix = path.replace(/\\/g, "/");
		// rg runs with cwd = vault on ".", so it emits vault-relative paths and the
		// direct lookup normally hits. The only legitimate leftover case is an
		// ABSOLUTE path (older rg invocations) ending in "/<vault path>". A relative
		// miss is a file Obsidian doesn't index (e.g. ignored/readme.md) and must be
		// dropped — binding it to whichever vault "readme.md" came first showed one
		// note's line under another note's name.
		const isAbsolute = /^(\/|[A-Za-z]:\/)/.test(suffix);
		let best: TFile | undefined;
		let bestLen = -1;
		for (const [key, file] of fileMap) {
			// Require a path-separator boundary so "notes.md" can't claim a
			// match that actually lives in "Bar/mynotes.md"; prefer the longest
			// (most specific) key when several vault paths are suffixes.
			const matches = key === suffix || (isAbsolute && suffix.endsWith(`/${key}`));
			if (matches && key.length > bestLen) {
				best = file;
				bestLen = key.length;
			}
		}
		return best;
	}
}
