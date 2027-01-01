import type { KeymapEventHandler, Scope } from "obsidian";

/**
 * True while a keydown belongs to an IME composition (`isComposing` is set for every
 * key typed inside the candidate window, including the Enter that commits one).
 * One helper so the scope and the prompt dialogs share the same rule. Safari/iOS
 * report that committing Enter as keyCode 229 instead, but the deprecated `keyCode`
 * trips the review lint, so it is deliberately not checked.
 */
export function isImeEvent(evt: KeyboardEvent): boolean {
	return evt.isComposing;
}

/**
 * The keyboard actions the Spotlight scope drives. SpotlightModal constructs this
 * (binding its own private methods) so the keyboard concern lives in ONE place and
 * the modal doesn't have to expose internals. The keymap only knows "key → action".
 */
export interface SpotlightKeymapActions {
	moveSelection(delta: number): void;
	selectFirst(): void;
	selectLast(): void;
	pageMove(delta: 1 | -1): void;
	activateDefault(): void;
	activatePreferredTab(): void;
	activateSplit(): void;
	openContextMenuForSelection(): void;
	createFromQuery(): void;
	openActionPalette(): void;
	showHistory(): void;
	escape(): void;
	cycleMode(delta: 1 | -1): void;
	saveWorkflow(): void;
	toggleHelp(): void;
	// Pro-only (registered after the isPro gate below):
	toggleCheck(): void;
	toggleStarSelected(): void;
	/** Put typing focus back on the search input when it has drifted elsewhere. */
	refocusInput(): void;
}

/**
 * Register every Spotlight keyboard shortcut on the modal's Scope. Extracted from
 * SpotlightModal.registerScopeShortcuts() verbatim (same bindings, same order, same
 * IME/composition guards) so the keyboard layer is isolated and testable on its own;
 * the modal interaction harness exercises the resulting registrations.
 *
 * The modal's Scope is pushed onto Obsidian's keymap while the modal is open, so
 * these fire regardless of which element inside the modal holds DOM focus. Typed
 * characters are left untouched so they flow into the focused input natively. While
 * an IME candidate window is open (evt.isComposing) the keys belong to
 * the composition — navigating or activating would discard the in-progress text — so
 * every handler returns `true` (pass-through) during composition.
 */
export function registerSpotlightScope(
	scope: Scope,
	isPro: boolean,
	actions: SpotlightKeymapActions,
	// True while the help overlay is open. Every navigation/activation/mode key
	// becomes inert (pass-through) in that state so a reflexive Enter can't open a
	// result and tear the modal down behind the cheatsheet. Only Escape (which closes
	// the overlay) and Mod+/ (which toggles it) stay live — see the two handlers below.
	isHelpOpen: () => boolean = () => false
): void {
	// Obsidian's Modal registers its own Escape (close) before we get here, and a
	// scope runs only the first matching binding, so ours would never fire and
	// Escape could not step back one layer. `keys` is not in the public typings:
	// when it is missing, Escape simply keeps closing the modal.
	const existing = (scope as unknown as { keys?: unknown }).keys;
	if (Array.isArray(existing)) {
		for (const binding of (existing as unknown[]).slice()) {
			if ((binding as { key?: unknown }).key === "Escape") scope.unregister(binding as KeymapEventHandler);
		}
	}

	scope.register([], "ArrowDown", (evt) => {
		if (isImeEvent(evt) || isHelpOpen()) return true;
		evt.preventDefault();
		actions.moveSelection(1);
		return false;
	});
	scope.register([], "ArrowUp", (evt) => {
		if (isImeEvent(evt) || isHelpOpen()) return true;
		evt.preventDefault();
		actions.moveSelection(-1);
		return false;
	});
	// Alt+↓ summons the recent-search history — the same gesture that opens the
	// recent list in a browser search box or SAP field. Mode-agnostic and transient:
	// the searcher fills the list with past queries, and typing (or Escape) restores
	// the live search. Registered with the plain ArrowDown handler above so a bare
	// ↓ still moves the selection (the modifiers arrays match exactly).
	scope.register(["Alt"], "ArrowDown", (evt) => {
		if (isImeEvent(evt) || isHelpOpen()) return true;
		evt.preventDefault();
		actions.showHistory();
		return false;
	});
	// Jump-to-ends and page navigation for long lists; defer during IME composition.
	scope.register([], "Home", (evt) => {
		if (isImeEvent(evt) || isHelpOpen()) return true;
		evt.preventDefault();
		actions.selectFirst();
		return false;
	});
	scope.register([], "End", (evt) => {
		if (isImeEvent(evt) || isHelpOpen()) return true;
		evt.preventDefault();
		actions.selectLast();
		return false;
	});
	scope.register([], "PageDown", (evt) => {
		if (isImeEvent(evt) || isHelpOpen()) return true;
		evt.preventDefault();
		actions.pageMove(1);
		return false;
	});
	scope.register([], "PageUp", (evt) => {
		if (isImeEvent(evt) || isHelpOpen()) return true;
		evt.preventDefault();
		actions.pageMove(-1);
		return false;
	});
	// Emacs-style aliases so hands never leave the home row.
	scope.register(["Ctrl"], "n", (evt) => {
		if (isImeEvent(evt) || isHelpOpen()) return true;
		evt.preventDefault();
		actions.moveSelection(1);
		return false;
	});
	scope.register(["Ctrl"], "p", (evt) => {
		if (isImeEvent(evt) || isHelpOpen()) return true;
		evt.preventDefault();
		actions.moveSelection(-1);
		return false;
	});
	scope.register([], "Enter", (evt) => {
		// Enter confirms the IME candidate mid-composition — don't activate + close.
		if (isImeEvent(evt) || isHelpOpen()) return true;
		evt.preventDefault();
		actions.activateDefault();
		return false;
	});
	// Ctrl+Enter flips the default open target: new tab normally, current tab when
	// "open in new tab by default" is on.
	scope.register(["Mod"], "Enter", (evt) => {
		if (isImeEvent(evt) || isHelpOpen()) return true;
		evt.preventDefault();
		actions.activatePreferredTab();
		return false;
	});
	scope.register(["Mod", "Alt"], "Enter", (evt) => {
		if (isImeEvent(evt) || isHelpOpen()) return true;
		evt.preventDefault();
		actions.activateSplit();
		return false;
	});
	scope.register(["Alt"], "Enter", (evt) => {
		if (isImeEvent(evt) || isHelpOpen()) return true;
		evt.preventDefault();
		actions.openContextMenuForSelection();
		return false;
	});
	scope.register(["Shift"], "Enter", (evt) => {
		// A held Shift while committing an IME candidate must not fire createFromQuery.
		if (isImeEvent(evt) || isHelpOpen()) return true;
		evt.preventDefault();
		actions.createFromQuery();
		return false;
	});
	scope.register(["Mod"], "k", (evt) => {
		if (isImeEvent(evt) || isHelpOpen()) return true;
		evt.preventDefault();
		actions.openActionPalette();
		return false;
	});
	scope.register([], "Escape", (evt) => {
		// Escape cancels the IME composition first; only unwind modal state when there
		// is no active composition to dismiss. Stays live while help is open — it is
		// how the overlay is dismissed (actions.escape() closes it first).
		if (isImeEvent(evt)) return true;
		evt.preventDefault();
		actions.escape();
		return false;
	});
	scope.register([], "Tab", (evt) => {
		if (isImeEvent(evt) || isHelpOpen()) return true;
		evt.preventDefault();
		actions.cycleMode(1);
		return false;
	});
	scope.register(["Shift"], "Tab", (evt) => {
		if (isImeEvent(evt) || isHelpOpen()) return true;
		evt.preventDefault();
		actions.cycleMode(-1);
		return false;
	});

	// Mod+S saves the current search as a workflow — registered for ALL tiers, NOT
	// behind the Pro gate below. Workflows are free up to the free limit, and
	// saveWorkflow() itself shows the upgrade notice at the cap. Gating this behind
	// Pro (as it once was) made the advertised free "save a workflow" path unreachable.
	scope.register(["Mod"], "s", (evt) => {
		if (isImeEvent(evt) || isHelpOpen()) return true;
		evt.preventDefault();
		actions.saveWorkflow();
		return false;
	});

	// Mod+/ toggles the shortcut cheatsheet — registered for ALL tiers (help must
	// never be Pro-gated). A bare "?" can't be used: it's a typeable query character,
	// so binding it would make notes with "?" in the name unsearchable.
	const toggleHelp = (evt: KeyboardEvent): boolean => {
		// Stays live while help is open so Mod+/ toggles the overlay closed again.
		if (isImeEvent(evt)) return true;
		evt.preventDefault();
		actions.toggleHelp();
		return false;
	};
	scope.register(["Mod"], "/", toggleHelp);
	// "/" needs Shift on German, Nordic, French, Spanish and Italian layouts, so the
	// chord arrives as Mod+Shift+/ there.
	scope.register(["Mod", "Shift"], "/", toggleHelp);

	if (isPro) registerProShortcuts(scope, actions, isHelpOpen);

	// Catch-all, registered LAST so it only sees keys nothing above handled. Once
	// focus has left the input (a click in the preview pane, a drag on the list
	// scrollbar, a click on an action row) arrows still work through this scope but
	// typed characters would go nowhere; this sends them back to the input. It
	// returns undefined so it never blocks the key from anything else.
	scope.register(null, null, (evt) => {
		// Some synthetic events carry no `key` at all.
		if (typeof evt.key !== "string") return;
		// Ctrl and Meta chords are shortcuts, not typing. But Windows delivers AltGr
		// characters (@, [, ~, Polish letters) as Ctrl+Alt and macOS Option characters
		// as Alt, so Alt alone, and Ctrl together with Alt, still count as typing.
		if (isImeEvent(evt) || isHelpOpen() || evt.metaKey || (evt.ctrlKey && !evt.altKey)) return;
		// "Dead" (accent keys) and "Process" (an IME's first key) start a character too.
		if (evt.key.length === 1 || evt.key === "Backspace" || evt.key === "Dead" || evt.key === "Process") {
			actions.refocusInput();
		}
	});
}

function registerProShortcuts(scope: Scope, actions: SpotlightKeymapActions, isHelpOpen: () => boolean): void {
	// Mod+Space checks a row. macOS keeps Cmd+Space for its own Spotlight, so
	// Obsidian never sees it there: Mod+Shift+Space does the same everywhere, and
	// the Mac hints show that one (modalCopy selectKeys). Clicking or tapping the
	// check box at the row's left works too (layout.ts).
	const toggleCheck = (evt: KeyboardEvent): boolean => {
		if (isImeEvent(evt) || isHelpOpen()) return true;
		evt.preventDefault();
		actions.toggleCheck();
		return false;
	};
	scope.register(["Mod"], " ", toggleCheck);
	scope.register(["Mod", "Shift"], " ", toggleCheck);
	scope.register(["Mod"], "d", (evt) => {
		if (isImeEvent(evt) || isHelpOpen()) return true;
		evt.preventDefault();
		actions.toggleStarSelected();
		return false;
	});
}
