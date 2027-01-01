import { App, Component, MarkdownRenderer, Menu, TFile, setIcon } from "obsidian";
import { buildPreviewExcerpt, previewAnchorSource, previewAnchorsForLine } from "../core/previewWindow.mjs";
import { copyToClipboard } from "./batchOps";

/** Host hooks the pane needs from the modal (kept tiny, batchOps-style). */
export interface PreviewHost {
	/** Close the modal — called when the user follows an internal link. */
	close(): void;
}

/**
 * The Pro live-preview pane beside the results list: debounced rendering of
 * the highlighted note, scrolled to the first matched term. Links in the body
 * are clickable (internal links follow via the workspace, external links open
 * in the browser) and the header offers a copy menu — both so a Pro user can
 * act on a result without opening the note first.
 */
export class PreviewPane {
	private el: HTMLDivElement | null = null;
	private component: Component | null = null;
	// Child component owning the on-screen render's embeds/post-processors. Each
	// render gets its own child so the previous one can be unloaded on swap —
	// sharing `component` across renders kept every detached render alive until
	// the modal closed.
	private renderChild: Component | null = null;
	private timer: number | null = null;
	// Bumped on every update() so a slower async read from an earlier selection
	// can't render into the pane after a newer selection replaced it.
	private token = 0;
	// The note currently rendered — the source path for resolving relative
	// internal links clicked in the body.
	private currentFile: TFile | null = null;

	constructor(
		private app: App,
		private host: PreviewHost
	) {}

	mount(parent: HTMLElement): void {
		this.el = parent.createDiv({ cls: "vault-spotlight-preview" });
		this.component = new Component();
		this.component.load();
		// One delegated listener on the persistent pane element (survives the
		// per-render .empty()/swap of its children) handles every link click.
		this.el.addEventListener("click", (evt) => this.handleLinkClick(evt));
	}

	get isMounted(): boolean {
		return this.el !== null && this.component !== null;
	}

	/** Debounced: render `file` (markdown only) and highlight/scroll to the relevant passage. */
	update(file: TFile | null, options: { terms?: string[]; focusText?: string; line?: number } = {}): void {
		if (!this.el || !this.component) return;
		if (this.timer !== null) window.clearTimeout(this.timer);
		const previewEl = this.el;
		const component = this.component;
		const token = ++this.token;
		const terms = Array.isArray(options.terms) ? options.terms : [];
		const focusText = typeof options.focusText === "string" ? options.focusText : "";
		const line = typeof options.line === "number" ? options.line : undefined;

		this.timer = window.setTimeout(() => {
			this.timer = null;
			// The empty/non-markdown states render instantly, so clearing up front
			// costs no visible flash.
			if (!file) {
				this.currentFile = null;
				this.releaseRenderChild(component);
				previewEl.empty();
				renderPreviewEmpty(previewEl, "eye", "Nothing selected", "Pick a result and its note previews here, scrolled to the match.");
				return;
			}
			if (file.extension !== "md") {
				this.currentFile = null;
				this.releaseRenderChild(component);
				previewEl.empty();
				renderPreviewEmpty(
					previewEl,
					"file-x",
					`No preview for ${file.extension.toUpperCase()} files`,
					"Live preview is available for Markdown notes. Press ↵ to open this file instead."
				);
				return;
			}
			// Stage the new preview in a DETACHED container and swap it in only once
			// its markdown has rendered. Arrowing between notes therefore never strobes
			// the pane empty→content — the previously-rendered note stays on screen
			// until the replacement is ready. The token/component/isConnected guards
			// still ensure a slower read from an older selection can't win the swap.
			const staged = previewEl.ownerDocument.createElement("div");
			const header = staged.createDiv({ cls: "vault-spotlight-preview-header" });
			header.createDiv({ cls: "vault-spotlight-preview-title", text: file.basename });
			// Copy menu: act on the note (contents / link / path) without opening it.
			const copyBtn = header.createEl("button", {
				cls: "vault-spotlight-preview-copy",
				attr: { "aria-label": "Copy…", title: "Copy…" },
			});
			setIcon(copyBtn, "copy");
			const bodyEl = staged.createDiv({ cls: "vault-spotlight-preview-body markdown-rendered" });
			let child: Component | null = null;
			const dropChild = () => {
				if (child && child !== this.renderChild) component.removeChild(child);
				child = null;
			};
			void this.app.vault
				.cachedRead(file)
				.then((content) => {
					if (this.token !== token || this.component !== component || !previewEl.isConnected) return;
					// Wire the copy button to the just-read contents; the button node
					// survives the swap below, so this closure stays valid.
					copyBtn.onclick = (evt) => {
						evt.stopPropagation();
						this.showCopyMenu(evt, file, content);
					};
					const excerpt = buildPreviewExcerpt(content, { focusText, terms, line });
					child = component.addChild(new Component());
					return MarkdownRenderer.render(this.app, excerpt, bodyEl, file.path, child).then(() => content);
				})
				.then((content) => {
					if (this.token !== token || this.component !== component || !previewEl.isConnected) {
						// Lost the race: this render never reaches the screen, release it now.
						dropChild();
						return;
					}
					if (content === undefined) {
						dropChild();
						return;
					}
					// The new render takes over; unload the one it replaces.
					this.releaseRenderChild(component);
					this.renderChild = child;
					// Replacement is fully rendered — swap it in, then highlight/scroll
					// on the now-connected nodes so scrollIntoView actually moves.
					previewEl.empty();
					while (staged.firstChild) previewEl.appendChild(staged.firstChild);
					// Record what's on screen so link clicks resolve relative to it.
					this.currentFile = file;
					// The selected line's own text (when the row knows its line and the note
					// still has the hit there) locates the spot in the rendered body far
					// better than the bare search terms.
					const hit = highlightFirstMatch(previewEl, {
						focusText,
						terms,
						anchors: previewAnchorsForLine(previewAnchorSource(content, line, focusText, terms)),
					});
					hit?.scrollIntoView({ block: "center" });
				})
				.catch(() => {
					dropChild();
					if (this.token !== token || !previewEl.isConnected) return;
					this.currentFile = null;
					// The pane is being emptied, so whatever render was on screen
					// (possibly this one, if it failed after the swap) goes too.
					this.releaseRenderChild(component);
					previewEl.empty();
					renderPreviewEmpty(previewEl, "alert-triangle", "Preview unavailable", "This note couldn't be read. Try selecting it again.");
				});
		}, 120);
	}

	/**
	 * Follow a link clicked in the rendered body. Internal links jump through the
	 * workspace (closing the modal, like activating a result); external links open
	 * in the browser. Anything else falls through to the default behavior.
	 */
	private handleLinkClick(evt: MouseEvent): void {
		// Duck-typed rather than `instanceof HTMLElement`: in a popout window the
		// target belongs to that window's realm, so the main-window HTMLElement
		// check failed and every preview link click was ignored.
		const target = evt.target as Element | null;
		if (!target || typeof target.closest !== "function") return;
		const anchor = target.closest("a");
		if (!anchor) return;

		if (anchor.classList.contains("internal-link")) {
			evt.preventDefault();
			// MarkdownRenderer resolves the display text into data-href; fall back to
			// href for links it didn't rewrite.
			const linktext = anchor.getAttribute("data-href") ?? anchor.getAttribute("href") ?? "";
			if (!linktext) return;
			const sourcePath = this.currentFile?.path ?? "";
			// New pane on Cmd/Ctrl-click, mirroring Obsidian's own link behavior.
			const newLeaf = evt.metaKey || evt.ctrlKey;
			this.host.close();
			void this.app.workspace.openLinkText(linktext, sourcePath, newLeaf);
			return;
		}

		if (anchor.classList.contains("external-link")) {
			const href = anchor.getAttribute("href") ?? "";
			// Only take over schemes we know how to open; anything else keeps the
			// default behaviour instead of being swallowed by preventDefault.
			if (!/^(https?:\/\/|mailto:|obsidian:\/\/)/i.test(href)) return;
			evt.preventDefault();
			// Open in the pane's own window so popout modals open links correctly.
			anchor.ownerDocument.defaultView?.open(href, "_blank");
		}
	}

	/** Copy menu for the previewed note: contents, a link to it, or its path. */
	private showCopyMenu(evt: MouseEvent, file: TFile, content: string): void {
		const menu = new Menu();
		menu.addItem((item) =>
			item
				.setTitle("Copy contents")
				.setIcon("clipboard-type")
				.onClick(() => copyToClipboard(content, "note contents copied"))
		);
		menu.addItem((item) =>
			item
				.setTitle("Copy link to note")
				.setIcon("link")
				// generateMarkdownLink honors the user's wikilink/markdown link setting.
				.onClick(() => copyToClipboard(this.app.fileManager.generateMarkdownLink(file, ""), "link copied"))
		);
		menu.addItem((item) =>
			item
				.setTitle("Copy path")
				.setIcon("folder")
				.onClick(() => copyToClipboard(file.path, "path copied"))
		);
		menu.showAtMouseEvent(evt);
	}

	/** Unload the child component owning the currently-displayed render. */
	private releaseRenderChild(component: Component): void {
		if (this.renderChild) {
			component.removeChild(this.renderChild);
			this.renderChild = null;
		}
	}

	unload(): void {
		this.renderChild = null; // unloaded with its parent below
		if (this.timer !== null) {
			window.clearTimeout(this.timer);
			this.timer = null;
		}
		if (this.component) {
			this.component.unload();
			this.component = null;
		}
		// Remove the node too, so a later re-mount (e.g. a profile switch that
		// toggles preview back on) doesn't leave an orphaned pane behind.
		this.el?.remove();
		this.el = null;
		this.currentFile = null;
	}
}

/**
 * Rich empty/error state for the preview pane, mirroring the results list's own
 * empty state (icon tile + title + guidance) so a paid feature never shows a bare
 * line of faint text where a note would be.
 */
function renderPreviewEmpty(target: HTMLElement, icon: string, title: string, desc: string): void {
	const empty = target.createDiv({ cls: "vault-spotlight-empty" });
	const iconWrap = empty.createDiv({ cls: "vault-spotlight-empty-icon" });
	setIcon(iconWrap, icon);
	iconWrap.setAttr("aria-hidden", "true");
	empty.createDiv({ cls: "vault-spotlight-empty-title", text: title });
	empty.createDiv({ cls: "vault-spotlight-empty-desc", text: desc });
}

/**
 * Marks the spot in the rendered note body that the selected result points at and
 * returns the <mark>, or null when nothing matches. Only the body is searched: the
 * pane's header carries the note's title, which would otherwise win for any term
 * the title shares. Pass 1 looks for the selected line's own text (`anchors`, see
 * previewAnchorsForLine, tried in order) and, inside the text node holding it, marks
 * the earliest query term, or the anchor itself when no term is in that node: the
 * anchor is usually the whole line, and marking that would hide what matched. Pass 2,
 * when no anchor is on screen, marks the first occurrence of `focusText` or any term.
 * Walks text nodes so it marks rendered text without disturbing the surrounding
 * markdown structure.
 */
function highlightFirstMatch(
	root: HTMLElement,
	{ focusText, terms, anchors }: { focusText: string; terms: string[]; anchors: string[] }
): HTMLElement | null {
	const body = root.querySelector<HTMLElement>(".vault-spotlight-preview-body");
	if (!body) return null;
	const lower = (list: string[]): string[] => list.map((t) => t.toLowerCase()).filter((t) => t.length > 0);
	const termNeedles = lower(terms);
	const fallbackNeedles = lower([focusText, ...terms]);

	// Use the element's own document, not the global one — the modal may live
	// in a popout window.
	const doc = body.ownerDocument;
	const textNodes: Text[] = [];
	const walker = doc.createTreeWalker(body, NodeFilter.SHOW_TEXT);
	let node: Node | null;
	while ((node = walker.nextNode())) {
		if ((node.nodeValue ?? "").trim()) textNodes.push(node as Text);
	}

	/** Earliest occurrence of any needle in `low`, as [index, length] or null. */
	const earliest = (low: string, list: string[]): [number, number] | null => {
		let idx = -1;
		let len = 0;
		for (const needle of list) {
			const at = low.indexOf(needle);
			if (at !== -1 && (idx === -1 || at < idx)) {
				idx = at;
				len = needle.length;
			}
		}
		return idx === -1 ? null : [idx, len];
	};

	for (const anchor of lower(anchors)) {
		for (const textNode of textNodes) {
			const low = (textNode.nodeValue ?? "").toLowerCase();
			const anchorAt = low.indexOf(anchor);
			if (anchorAt === -1) continue;
			const [idx, len] = earliest(low, termNeedles) ?? [anchorAt, anchor.length];
			return markRange(doc, textNode, idx, len);
		}
	}

	for (const textNode of textNodes) {
		const hit = earliest((textNode.nodeValue ?? "").toLowerCase(), fallbackNeedles);
		if (hit) return markRange(doc, textNode, hit[0], hit[1]);
	}
	return null;
}

/** Wrap `len` characters of `node` from `idx` in a hit <mark>; null if the range can't be wrapped. */
function markRange(doc: Document, node: Text, idx: number, len: number): HTMLElement | null {
	const range = doc.createRange();
	range.setStart(node, idx);
	range.setEnd(node, idx + len);
	const mark = doc.createElement("mark");
	mark.className = "vault-spotlight-preview-hit";
	try {
		range.surroundContents(mark);
		return mark;
	} catch {
		return null;
	}
}
