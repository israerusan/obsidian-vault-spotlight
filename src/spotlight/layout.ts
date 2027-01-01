import { setIcon, type TFile } from "obsidian";
import { createExternalLink, DEFAULT_SETTINGS } from "../settings";
import { getDrillPrefixMatch, type HelpSection } from "../core/modalCopy.mjs";
import { itemFile, type ResultItem, type SpotlightMode } from "./resultTypes";

/** The stable DOM nodes the modal keeps references to after onOpen builds them. */
export interface SpotlightLayoutRefs {
	modeBadgeEl: HTMLSpanElement;
	helpBtn: HTMLButtonElement;
	inputEl: HTMLInputElement;
	hintEl: HTMLDivElement;
	bodyEl: HTMLDivElement;
	resultsEl: HTMLDivElement;
	footerEl: HTMLDivElement;
	shortcutsEl: HTMLDivElement;
	statusEl: HTMLSpanElement;
}

export interface SpotlightLayoutOptions {
	isPro: boolean;
	initialQuery: string;
	purchaseUrl: string;
	/** Pre-formatted `Unlock …` CTA lead (holds PRO_UNLOCK_SUMMARY). */
	proUnlockLead: string;
}

/**
 * Build the static Spotlight modal scaffold — header, combobox input, results
 * listbox, footer (shortcut chips + aria-live status), and the free-tier Pro CTA —
 * and return the nodes the modal wires behaviour onto. Pure DOM assembly extracted
 * from onOpen; event listeners, focus, and the first search stay in the modal.
 */
export function buildSpotlightLayout(
	contentEl: HTMLElement,
	opts: SpotlightLayoutOptions
): SpotlightLayoutRefs {
	contentEl.addClass("vault-spotlight-modal");

	const header = contentEl.createDiv({ cls: "vault-spotlight-header" });
	const titleRow = header.createDiv({ cls: "vault-spotlight-title-row" });
	titleRow.createDiv({ cls: "vault-spotlight-title", text: "Vault Spotlight" });
	// Badge + help button share the right side of the title row.
	const titleAside = titleRow.createDiv({ cls: "vault-spotlight-title-aside" });
	// A real, focusable button (it lives in the header, not inside the listbox) so
	// the shortcut cheatsheet is reachable by mouse and assistive tech, not only by
	// the Mod+/ key — the fix for discoverability collapsing after the first opens.
	const helpBtn = titleAside.createEl("button", {
		cls: "vault-spotlight-help-btn",
		// tabindex -1: Obsidian focuses the first focusable control after onOpen, and
		// this button would win over the search input. It stays clickable and Mod+/
		// still opens the sheet.
		attr: {
			type: "button",
			tabindex: "-1",
			"aria-label": "Keyboard shortcuts",
			"aria-haspopup": "dialog",
			"aria-expanded": "false",
		},
	});
	setIcon(helpBtn, "keyboard");
	// Polite live region so cycling modes (Tab) is announced to screen readers
	// as the badge text changes (Files → Commands → Content …).
	const modeBadgeEl = titleAside.createSpan({
		cls: "vault-spotlight-mode-badge",
		text: "Files",
		attr: { "aria-live": "polite" },
	});

	const inputWrap = header.createDiv({ cls: "vault-spotlight-input-wrap" });
	const searchIcon = inputWrap.createSpan({ cls: "vault-spotlight-search-icon" });
	setIcon(searchIcon, "search");
	searchIcon.setAttr("aria-hidden", "true");

	const inputEl = inputWrap.createEl("input", {
		type: "text",
		placeholder: "Search notes, tags, or properties…",
		attr: {
			spellcheck: "false",
			autocomplete: "off",
			autofocus: "true",
			role: "combobox",
			"aria-expanded": "true",
			"aria-autocomplete": "list",
			"aria-controls": "vault-spotlight-listbox",
			"aria-label": "Vault Spotlight search",
		},
	});
	inputEl.value = opts.initialQuery;

	const hintEl = header.createDiv({ cls: "vault-spotlight-hint" });

	const bodyEl = contentEl.createDiv({ cls: "vault-spotlight-body" });
	const resultsEl = bodyEl.createDiv({
		cls: "vault-spotlight-results",
		attr: {
			role: "listbox",
			id: "vault-spotlight-listbox",
			"aria-label": "Search results",
		},
	});

	const footerEl = contentEl.createDiv({ cls: "vault-spotlight-footer" });
	// The shortcut chips are rebuilt per selection, but the aria-live status
	// node is created ONCE and kept stable — assistive tech only announces
	// mutations to a live region that already existed in the a11y tree, so
	// recreating it on every keystroke would swallow "N results"/"N selected".
	const shortcutsEl = footerEl.createDiv({ cls: "vault-spotlight-shortcuts" });
	const statusEl = footerEl.createSpan({
		cls: "vault-spotlight-status",
		attr: { role: "status", "aria-live": "polite" },
	});

	if (!opts.isPro) {
		const cta = contentEl.createDiv({ cls: "vault-spotlight-pro-cta" });
		const lead = cta.createDiv({ cls: "vault-spotlight-pro-cta-lead" });
		const ctaIcon = lead.createDiv({ cls: "vault-spotlight-pro-cta-icon" });
		setIcon(ctaIcon, "sparkles");
		ctaIcon.setAttr("aria-hidden", "true");
		lead.createDiv({ cls: "vault-spotlight-pro-cta-text", text: opts.proUnlockLead });
		createExternalLink(cta, {
			cls: "vault-spotlight-pro-btn",
			text: "Get Pro",
			url: opts.purchaseUrl,
			fallback: DEFAULT_SETTINGS.purchaseUrl,
		});
	}

	return { modeBadgeEl, helpBtn, inputEl, hintEl, bodyEl, resultsEl, footerEl, shortcutsEl, statusEl };
}

/**
 * Build the in-modal keyboard-shortcut overlay from pure section data and return
 * its root (mounted by the caller). The overlay is a modeless dialog laid over the
 * modal; a close button and the section list are the whole surface. Keeping the DOM
 * assembly here (like buildSpotlightLayout) leaves the modal owning only state.
 */
export function renderHelpOverlay(
	container: HTMLElement,
	sections: HelpSection[],
	opts: { onClose: () => void; onDismissHints?: (() => void) | null }
): HTMLDivElement {
	const overlay = container.createDiv({
		cls: "vault-spotlight-help",
		attr: { role: "dialog", "aria-label": "Keyboard shortcuts", "aria-modal": "false" },
	});
	const panel = overlay.createDiv({ cls: "vault-spotlight-help-panel" });
	const head = panel.createDiv({ cls: "vault-spotlight-help-head" });
	head.createSpan({ cls: "vault-spotlight-help-title", text: "Keyboard shortcuts" });
	const closeBtn = head.createEl("button", {
		cls: "vault-spotlight-help-close",
		attr: { type: "button", "aria-label": "Close shortcuts" },
	});
	setIcon(closeBtn, "x");
	closeBtn.addEventListener("click", () => opts.onClose());

	const grid = panel.createDiv({ cls: "vault-spotlight-help-grid" });
	for (const section of sections) {
		const col = grid.createDiv({ cls: "vault-spotlight-help-section" });
		col.createDiv({ cls: "vault-spotlight-help-section-title", text: section.title });
		for (const entry of section.entries) {
			// A mode whose trigger is (defensively) empty would render an empty keycap;
			// skip it so the cheatsheet never shows a blank key.
			const keys = entry.keys.filter((k) => k && k.length > 0);
			if (keys.length === 0) continue;
			const row = col.createDiv({ cls: "vault-spotlight-help-row" });
			const keysEl = row.createSpan({ cls: "vault-spotlight-help-keys" });
			keys.forEach((key, i) => {
				if (i > 0) keysEl.appendText(" ");
				keysEl.createEl("kbd", { text: key });
			});
			const labelEl = row.createSpan({ cls: "vault-spotlight-help-label", text: entry.label });
			if (entry.proOnly) labelEl.createSpan({ cls: "vault-spotlight-pro-pill", text: "Pro" });
		}
	}

	const foot = panel.createDiv({ cls: "vault-spotlight-help-foot" });
	if (opts.onDismissHints) {
		const dismiss = foot.createEl("button", {
			cls: "vault-spotlight-help-dismiss",
			attr: { type: "button" },
			text: "Hide inline hints",
		});
		dismiss.addEventListener("click", () => opts.onDismissHints?.());
	}
	foot.createSpan({ cls: "vault-spotlight-help-foot-hint", text: "Esc to close" });
	return overlay;
}

/**
 * Keeps the search input focused across the modal's re-renders. Focus is applied
 * immediately and re-tried on the next animation frame + two short timeouts so a
 * just-mounted (or popout-window) input reliably ends up focused. Timers/rAF are
 * scheduled on the input's OWN window (popout-safe) and tracked so a torn-down
 * modal can cancel them. Owns the "select the seeded query" flag.
 */
export class InputFocuser {
	private timers: number[] = [];
	private raf: number | null = null;
	private win: Window = window;
	// The seeded query's text while the select-all window is open, so a retry can
	// tell "still the untouched seed" from "the user has typed since".
	private seed: string | null = null;
	// Select the seeded query on focus so the first keystroke replaces it. Obsidian
	// focuses its own first control (the help button) AFTER onOpen returns and our
	// retries then move focus back, so the flag must outlive the first focus: it
	// stays set for a short window (see focus()) and until the user edits.
	pendingSelectAll = false;

	constructor(private getInput: () => HTMLInputElement | undefined) {}

	clear(): void {
		for (const id of this.timers) this.win.clearTimeout(id);
		this.timers = [];
		if (this.raf !== null) {
			this.win.cancelAnimationFrame(this.raf);
			this.raf = null;
		}
	}

	/** End the select-the-seed window (the user started editing the query). */
	cancelSelectAll(): void {
		this.pendingSelectAll = false;
		this.seed = null;
	}

	/** True while the select-the-seed window is open and `input` still holds the untouched seed. */
	selectsSeed(input: HTMLInputElement): boolean {
		return this.pendingSelectAll && this.seed !== null && input.value === this.seed;
	}

	focus(): void {
		// Drop any focus retries still queued from a previous call so rapid focus()
		// invocations don't stack up and steal focus from a just-opened child modal.
		this.clear();
		const input = this.getInput();
		this.win = input?.ownerDocument.defaultView ?? window;
		if (this.pendingSelectAll && this.seed === null) this.seed = input?.value ?? "";

		const applyFocus = () => {
			const el = this.getInput();
			if (!el?.isConnected) return;
			const selectSeed = this.pendingSelectAll;
			// ownerDocument, not the global document — popout-window safe.
			if (el.ownerDocument.activeElement === el) {
				// Focus came back by another route with the caret collapsed at the end of
				// the untouched seed: repair the selection. Never touch a selection the
				// user made or an edited value.
				const end = el.value.length;
				if (selectSeed && el.value === this.seed && el.selectionStart === end && el.selectionEnd === end) el.select();
				return;
			}
			el.focus({ preventScroll: true });
			if (selectSeed) {
				// Seeded query: select it so the first keystroke replaces the seed
				// (Left/Right still edit in place; Home/End move the result list).
				el.select();
			} else {
				const end = el.value.length;
				el.setSelectionRange(end, end);
			}
		};

		applyFocus();
		this.raf = this.win.requestAnimationFrame(applyFocus);
		this.timers.push(this.win.setTimeout(applyFocus, 0));
		this.timers.push(this.win.setTimeout(applyFocus, 50));
		// Close the select-the-seed window once every retry has had its chance.
		if (this.pendingSelectAll) this.timers.push(this.win.setTimeout(() => this.cancelSelectAll(), 300));
	}
}

/** The view state + intents the delegated list/input listeners drive. */
export interface SpotlightListenerHost {
	modePrefixes(): Parameters<typeof getDrillPrefixMatch>[1];
	rowIndexFromEvent(evt: Event): number | null;
	itemAt(index: number): ResultItem | undefined;
	selectedIndex(): number;
	/** Raw selection set (no drill-arm), used by hover/click before the intent. */
	select(index: number): void;
	refreshSelection(): void;
	allowHover(): void;
	isHoverSuppressed(): boolean;
	toggleStar(path: string): boolean;
	/** Check/uncheck the row at `index` for batch actions (Pro). */
	toggleCheckAt(index: number): void;
	activate(): void;
	openMenuAt(index: number, evt: MouseEvent): void;
	setComposing(value: boolean): void;
	isComposing(): boolean;
	hasNavigated(): boolean;
	resetNavigation(): void;
	scheduleSearch(): void;
	inputValue(): string;
	clearInput(): void;
	drillInto(file: TFile, mode: SpotlightMode): void;
	deferDrillReset(): void;
	clearDrillTimer(): void;
}

/**
 * Wire the modal's delegated pointer listeners (hover/click/star/context-menu are
 * bound ONCE on the list, not per row) and the input's composition + drill-prefix
 * handler. Extracted verbatim from onOpen; all state lives in the host.
 */
export function attachSpotlightListeners(
	inputEl: HTMLInputElement,
	resultsEl: HTMLDivElement,
	host: SpotlightListenerHost
): void {
	// Selection follows a REAL pointer move only. Chromium fires `mouseover` (not
	// `mousemove`) on whatever appears under a pointer that is resting, so a
	// re-render beneath a stationary cursor would otherwise steal the selection
	// and Enter would open the wrong row. Keyboard navigation and the programmatic
	// scroll it triggers fire no mousemove either, so the cursor resting over the
	// list can't hijack the keyboard selection.
	resultsEl.addEventListener("mousemove", (evt) => {
		host.allowHover();
		const index = host.rowIndexFromEvent(evt);
		if (index === null || index === host.selectedIndex()) return;
		host.select(index);
		host.refreshSelection();
	});
	// The star toggle stays on mousedown: it must preventDefault to keep focus in
	// the input (a re-search would reset the selection and scroll to the top).
	resultsEl.addEventListener("mousedown", (evt) => {
		// The check box acts on click, but its mousedown must not take focus from
		// the input either, or typing after checking rows goes nowhere.
		if ((evt.target as HTMLElement).closest(".vault-spotlight-check")) {
			evt.preventDefault();
			return;
		}
		const starBtn = (evt.target as HTMLElement).closest<HTMLElement>(".vault-spotlight-star-btn");
		if (!starBtn) return;
		const index = host.rowIndexFromEvent(evt);
		if (index === null) return;
		const item = host.itemAt(index);
		evt.preventDefault();
		evt.stopPropagation();
		if (item?.kind === "file") {
			item.isStarred = host.toggleStar(item.file.path);
			// Hollow star for both states; the is-starred class recolours it.
			setIcon(starBtn, "star");
			const row = starBtn.closest<HTMLElement>(".vault-spotlight-item");
			row?.toggleClass("is-starred", item.isStarred);
		}
	});
	// Activation runs on CLICK, not mousedown, so a touch scroll-drag that starts on
	// a row doesn't activate it before the finger lifts. Star clicks are ignored.
	resultsEl.addEventListener("click", (evt) => {
		const target = evt.target as HTMLElement;
		if (target.closest(".vault-spotlight-star-btn")) return;
		const index = host.rowIndexFromEvent(evt);
		if (index === null) return;
		// The check box checks the row instead of opening it — on a phone it's the
		// only way to build a selection for batch actions.
		if (target.closest(".vault-spotlight-check")) {
			evt.preventDefault();
			evt.stopPropagation();
			host.toggleCheckAt(index);
			return;
		}
		host.select(index);
		host.activate();
	});
	resultsEl.addEventListener("contextmenu", (evt) => {
		const index = host.rowIndexFromEvent(evt);
		if (index === null) return;
		const item = host.itemAt(index);
		// The menu only opens for rows backed by a file (same gate the footer chip
		// uses), so a right-click elsewhere falls through to the default.
		if (!item || !itemFile(item)) return;
		evt.preventDefault();
		host.openMenuAt(index, evt);
	});

	// Track IME composition via composition events rather than reading
	// evt.isComposing off the input event (our pinned lib types it as a plain
	// Event, needing a cast the review flags as redundant). compositionend fires
	// just before the committing input event, so `composing` is already false then.
	inputEl.addEventListener("compositionstart", () => host.setComposing(true));
	inputEl.addEventListener("compositionend", () => host.setComposing(false));
	inputEl.addEventListener("input", () => {
		// Never run drill-in logic mid-IME-composition: an intermediate CJK candidate
		// that transiently equals a mode prefix would otherwise clear the input and
		// drill/redirect, discarding the in-progress text. Just search the interim
		// value; the committing input runs the normal path below.
		if (host.isComposing()) {
			host.resetNavigation();
			host.scheduleSearch();
			return;
		}
		const item = host.itemAt(host.selectedIndex());
		const file = item ? itemFile(item) : null;
		const drill = getDrillPrefixMatch(host.inputValue(), host.modePrefixes());
		host.clearDrillTimer();
		if (host.hasNavigated() && drill.mode && file?.extension === "md") {
			host.clearInput();
			host.drillInto(file, drill.mode);
			return;
		}
		if (host.hasNavigated() && drill.pending) {
			host.deferDrillReset();
			return;
		}
		host.resetNavigation();
		host.scheduleSearch();
	});
}
