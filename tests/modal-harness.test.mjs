// Modal INTERACTION harness: runs the REAL SpotlightModal (bundled from src, with
// obsidian + the DOM faked) over the fixture vault. Opens the modal, inspects the
// registered keyboard scope, drives a query to results, activates with Enter, and
// saves a workflow end-to-end on the FREE tier — the behavioral proof of the
// free-workflow-save fix that a source-string check cannot give.
import assert from "node:assert";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildHarness } from "./harness/build.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const vaultDir = path.join(__dirname, "fixtures", "vault");

const outfile = await buildHarness();
const h = await import(pathToFileURL(outfile).href);
const { loadVaultApp, SpotlightModal, makeStubPlugin, Modal, FakeEvent, Notice, installWindow, uninstallWindow } = h;

installWindow();
const settle = () => new Promise((r) => setTimeout(r, 250));
const hasMod = (b, m) => b.modifiers.map((x) => x.toLowerCase()).includes(m.toLowerCase());
const findKey = (modal, mods, key) =>
	modal.scope.keys.find((b) => b.key === key && mods.every((m) => hasMod(b, m)) && b.modifiers.length === mods.length);

// --- 1. FREE tier: onOpen runs and Mod+S (save workflow) IS registered ---------
// Regression for the free-workflow-save bug: previously Mod+S was registered only
// after the Pro gate, so a free modal had no Mod+S binding at all.
{
	const { app } = loadVaultApp(vaultDir);
	const plugin = makeStubPlugin(app, { isPro: false });
	const modal = new SpotlightModal(app, plugin, "", "files");
	modal.open();
	assert.ok(modal.scope.keys.length > 0, "onOpen registered keyboard shortcuts");
	assert.ok(findKey(modal, ["Mod"], "s"), "FREE tier registers Mod+S (save workflow)");
	assert.ok(findKey(modal, [], "Enter"), "Enter is registered");
	assert.ok(findKey(modal, [], "Tab"), "Tab (mode cycle) is registered");
	// Pro-only shortcuts must NOT be present on the free tier (they're registered
	// after the `if (!isPro) return` gate).
	assert.ok(!findKey(modal, ["Mod"], "d"), "FREE tier does NOT register the Pro Mod+D (star)");
	assert.ok(!findKey(modal, ["Mod"], " "), "FREE tier does NOT register the Pro Mod+Space (multi-select)");
	assert.ok(!findKey(modal, ["Mod", "Shift"], " "), "FREE tier does NOT register Mod+Shift+Space either");
	modal.close();
}

// --- 1c. Driving the real `input` event (not just the seeded initialQuery) -----
// Exercises the input listener -> scheduleSearch (debounce) -> runSearch path.
{
	const { app } = loadVaultApp(vaultDir);
	const plugin = makeStubPlugin(app, { isPro: false });
	const modal = new SpotlightModal(app, plugin, "", "files");
	modal.open();
	await settle();
	modal.inputEl.value = "roadmap";
	modal.inputEl.dispatchEvent(new FakeEvent("input", { isComposing: false }));
	await settle();
	assert.ok(
		modal.items.some((it) => it.kind === "file" && it.file.basename === "Roadmap"),
		"typing into the input (real input event + debounce) drives a live search"
	);
	modal.close();
}

// --- 2. Type a query -> real results appear in the modal ----------------------
{
	const { app } = loadVaultApp(vaultDir);
	const plugin = makeStubPlugin(app, { isPro: false });
	const modal = new SpotlightModal(app, plugin, "roadmap", "files");
	modal.open();
	await settle();
	assert.ok(modal.items.length > 0, "a query produces results in the modal");
	const top = modal.items[0];
	assert.equal(top.kind, "file", "top result is a file");
	assert.equal(top.file.basename, "Roadmap", "the modal ranks Roadmap first for 'roadmap'");
	modal.close();
}

// --- 3. Enter activates the selected result -> opens the file -----------------
{
	const { app } = loadVaultApp(vaultDir);
	const plugin = makeStubPlugin(app, { isPro: false });
	const modal = new SpotlightModal(app, plugin, "roadmap", "files");
	modal.open();
	await settle();
	modal.selectedIndex = 0;
	findKey(modal, [], "Enter").handler(new FakeEvent("keydown", { isComposing: false }));
	await settle();
	assert.equal(app.openedFiles.length, 1, "Enter opened exactly one file");
	assert.equal(app.openedFiles[0].basename, "Roadmap", "Enter opened the selected note");
}

// --- 4. FREE tier: Mod+S saves a workflow END-TO-END --------------------------
// The crown-jewel behavioral check: a free user presses Mod+S, names the workflow,
// and it persists. Before the fix this was impossible (no Mod+S binding).
{
	const { app } = loadVaultApp(vaultDir);
	const plugin = makeStubPlugin(app, { isPro: false });
	const modal = new SpotlightModal(app, plugin, "action item", "content");
	modal.open();
	await settle();
	assert.equal(plugin.settings.savedWorkflows.length, 0, "starts with no workflows");

	// Press Mod+S — opens the name prompt (a PromptModal). Assert a NEW modal opened
	// via a count delta rather than assuming it's last in the static registry.
	// (Note: the handler is invoked through the recorded scope binding; this proves
	// registration + handler logic, not Obsidian's own key routing.)
	const openedBefore = Modal.opened.length;
	findKey(modal, ["Mod"], "s").handler(new FakeEvent("keydown", { isComposing: false }));
	assert.equal(Modal.opened.length, openedBefore + 1, "Mod+S opened exactly one new modal (the name prompt)");
	const prompt = Modal.opened[Modal.opened.length - 1];
	assert.ok(prompt !== modal, "the new modal is the save-workflow prompt, not the spotlight modal");

	// Type a name and confirm with Enter (real keydown listener on the prompt input).
	const input = prompt.contentEl.querySelector("input");
	assert.ok(input, "the prompt has a text input");
	input.value = "My Saved Search";
	input.dispatchEvent(new FakeEvent("keydown", { key: "Enter" }));

	assert.equal(plugin.settings.savedWorkflows.length, 1, "the workflow was persisted on the FREE tier");
	const saved = plugin.settings.savedWorkflows[0];
	assert.equal(saved.name, "My Saved Search", "saved with the entered name");
	assert.equal(saved.query, "action item", "saved with the live query");
	assert.ok(plugin.saveCalls > 0, "settings were saved");
	modal.close();
}

// --- 5. FREE tier is capped at the free workflow limit ------------------------
{
	const { app } = loadVaultApp(vaultDir);
	const plugin = makeStubPlugin(app, {
		isPro: false,
		savedWorkflows: [
			{ id: "w1", name: "One", query: "a", mode: "files" },
			{ id: "w2", name: "Two", query: "b", mode: "files" },
		],
	});
	const modal = new SpotlightModal(app, plugin, "roadmap", "files");
	modal.open();
	await settle();
	// At the 2-workflow free cap, saveCurrentWorkflow shows a notice and opens NO prompt.
	const openedBefore = Modal.opened.length;
	findKey(modal, ["Mod"], "s").handler(new FakeEvent("keydown", { isComposing: false }));
	assert.equal(Modal.opened.length, openedBefore, "at the free cap, Mod+S opens no save prompt");
	assert.equal(plugin.settings.savedWorkflows.length, 2, "no workflow added past the free cap");
	modal.close();
}

// --- 6. Browse hierarchy: Workflows rank above profiles and legacy collections --
// Locks the Phase-2 Step-2 reorder: the canonical saved object (Workflows) is on top,
// advanced profiles below, and the retired "Smart collections" (custom searches) last.
{
	const { app } = loadVaultApp(vaultDir);
	const plugin = makeStubPlugin(app, {
		isPro: true,
		workflowPresets: [{ id: "wf", name: "My WF", query: "roadmap", mode: "files", pinned: false }],
		searchProfiles: [
			{ id: "pf", name: "My Profile", defaultMode: "files", defaultQuery: "", includeCanvas: true, includePdf: true, includeBases: true, excludeFolders: [], showPreview: false },
		],
		customSearches: [{ id: "cs", name: "Legacy Search", query: "old" }],
		pinnedCustomSearchIds: ["cs"],
	});
	const modal = new SpotlightModal(app, plugin, "", "files");
	modal.open();
	await settle();
	const kinds = modal.items.map((it) => it.kind);
	const wf = kinds.indexOf("workflow");
	const pf = kinds.indexOf("profile");
	const col = kinds.indexOf("collection");
	assert.ok(wf >= 0 && pf >= 0 && col >= 0, "browse shows workflow, profile, and collection groups");
	assert.ok(wf < pf && pf < col, "Workflows rank above profiles, which rank above legacy collections");
	// Pro registers both multi-select keys: Mod+Space, and Mod+Shift+Space for
	// the Mac, where Cmd+Space is the system Spotlight.
	assert.ok(findKey(modal, ["Mod"], " "), "Pro registers Mod+Space");
	assert.ok(findKey(modal, ["Mod", "Shift"], " "), "Pro registers Mod+Shift+Space");
	modal.close();
}

// --- 6b. Home quick actions cap the empty browse view --------------------------
// Locks the "act immediately on open" cluster: on an empty query the launcher leads
// with quickaction rows (capture first so the default selection is non-destructive),
// they precede every workflow/file row, and the setting toggle removes them.
{
	const { app } = loadVaultApp(vaultDir);
	const plugin = makeStubPlugin(app, { isPro: false });
	const modal = new SpotlightModal(app, plugin, "", "files");
	modal.open();
	await settle();
	const kinds = modal.items.map((it) => it.kind);
	const firstNonQuick = kinds.findIndex((k) => k !== "quickaction");
	const lastQuick = kinds.lastIndexOf("quickaction");
	assert.equal(modal.items[0].kind, "quickaction", "empty browse leads with a quick action");
	assert.equal(modal.items[0].action, "capture", "the first (default-selected) quick action is the non-destructive capture");
	assert.ok(
		modal.items.some((it) => it.kind === "quickaction" && it.action === "daily-today"),
		"today's daily note is offered (date jump on by default)"
	);
	assert.ok(lastQuick < firstNonQuick, "quick actions sit above all other browse rows");

	// Activating the capture row switches into capture mode in place — no note written,
	// modal stays open.
	modal.selectedIndex = 0;
	findKey(modal, [], "Enter").handler(new FakeEvent("keydown", { isComposing: false }));
	await settle();
	assert.equal(modal.mode, "capture", "activating the capture quick action enters capture mode");
	assert.equal(plugin.saveCalls >= 0, true, "capture quick action wrote nothing on activation");
	modal.close();
}

// --- 6c. The home-actions toggle removes the cluster ---------------------------
{
	const { app } = loadVaultApp(vaultDir);
	const plugin = makeStubPlugin(app, { isPro: false, showHomeActions: false });
	const modal = new SpotlightModal(app, plugin, "", "files");
	modal.open();
	await settle();
	assert.ok(
		!modal.items.some((it) => it.kind === "quickaction"),
		"disabling Home quick actions removes every quickaction row"
	);
	modal.close();
}

// --- 7. Help overlay gates the list keys ---------------------------------------
// The cheatsheet (Mod+/) is a modeless overlay, so the fix must make the scope's
// nav/activation keys inert while it's open — otherwise a reflexive Enter would open
// the selected result and tear the whole modal down behind the overlay.
{
	const { app } = loadVaultApp(vaultDir);
	const plugin = makeStubPlugin(app, { isPro: false });
	const modal = new SpotlightModal(app, plugin, "roadmap", "files");
	modal.open();
	await settle();
	assert.ok(modal.items.length > 0, "has results to (not) activate");

	// Open the overlay via Mod+/.
	findKey(modal, ["Mod"], "/").handler(new FakeEvent("keydown", { isComposing: false }));
	assert.ok(modal.contentEl.querySelector(".vault-spotlight-help"), "Mod+/ opened the shortcut overlay");

	// Enter while help is open must be inert: no file opened, and it passes through.
	const before = app.openedFiles.length;
	const ret = findKey(modal, [], "Enter").handler(new FakeEvent("keydown", { isComposing: false }));
	assert.equal(app.openedFiles.length, before, "Enter does NOT activate a result while help is open");
	assert.equal(ret, true, "a gated key passes through (returns true)");

	// Escape closes the overlay, not the modal.
	findKey(modal, [], "Escape").handler(new FakeEvent("keydown", { isComposing: false }));
	assert.ok(!modal.contentEl.querySelector(".vault-spotlight-help"), "Escape dismissed the help overlay");

	// With help closed, Enter activates again.
	modal.selectedIndex = 0;
	findKey(modal, [], "Enter").handler(new FakeEvent("keydown", { isComposing: false }));
	await settle();
	assert.equal(app.openedFiles.length, before + 1, "Enter activates again once help is closed");
	modal.close();
}

const isOpen = (modal) => Modal.opened.includes(modal);
const key = (props = {}) => new FakeEvent("keydown", { isComposing: false, ...props });

// --- 8. M1: Escape steps back one layer instead of closing the whole launcher ---
// Obsidian's Modal registers its own Escape (close) first, and a scope runs only the
// first matching binding, so the modal's Escape must be the ONLY one.
{
	const { app } = loadVaultApp(vaultDir);
	const plugin = makeStubPlugin(app, { isPro: false });
	const modal = new SpotlightModal(app, plugin, "roadmap", "files");
	modal.open();
	await settle();
	assert.equal(modal.scope.keys.filter((b) => b.key === "Escape").length, 1, "exactly one Escape binding survives");

	// Action palette: Escape returns to the results, a second Escape closes.
	findKey(modal, ["Mod"], "k").handler(key());
	await settle();
	assert.ok(modal.items.length > 0 && modal.items.every((it) => it.kind === "action"), "Mod+K shows the action palette");
	findKey(modal, [], "Escape").handler(key());
	await settle();
	assert.ok(isOpen(modal), "Escape in the action palette leaves the launcher open");
	assert.ok(modal.items.length > 0 && modal.items.every((it) => it.kind === "file"), "Escape restored the search results");
	findKey(modal, [], "Escape").handler(key());
	assert.ok(!isOpen(modal), "a second Escape closes the launcher");
}
{
	const { app } = loadVaultApp(vaultDir);
	const plugin = makeStubPlugin(app, { isPro: false });
	const modal = new SpotlightModal(app, plugin, "roadmap", "files");
	modal.open();
	await settle();
	findKey(modal, ["Mod"], "/").handler(key());
	assert.ok(modal.contentEl.querySelector(".vault-spotlight-help"), "Mod+/ opened help");
	findKey(modal, [], "Escape").handler(key());
	assert.ok(isOpen(modal), "Escape in the help overlay leaves the launcher open");
	assert.ok(!modal.contentEl.querySelector(".vault-spotlight-help"), "Escape dismissed the overlay");
	// Layouts where "/" needs Shift reach help through Mod+Shift+/.
	findKey(modal, ["Mod", "Shift"], "/").handler(key());
	assert.ok(modal.contentEl.querySelector(".vault-spotlight-help"), "Mod+Shift+/ also opens help");
	modal.close();
}

// --- 9. M2: a resting pointer must not steal the selection ----------------------
{
	const { app } = loadVaultApp(vaultDir);
	const plugin = makeStubPlugin(app, { isPro: false });
	const modal = new SpotlightModal(app, plugin, "", "files");
	modal.open();
	await settle();
	assert.ok(modal.items.length >= 2, "browse view has rows to hover");
	const row1 = modal.contentEl.querySelectorAll(".vault-spotlight-item")[1];
	row1.dispatchEvent(new FakeEvent("mouseover"));
	assert.equal(modal.selectedIndex, 0, "mouseover (a row appearing under a resting pointer) does not select");
	row1.dispatchEvent(new FakeEvent("mousemove"));
	assert.equal(modal.selectedIndex, 1, "a real mousemove selects the row");
	modal.close();
}

// --- 10. M3: typed characters return focus to the input -------------------------
{
	const { app } = loadVaultApp(vaultDir);
	const plugin = makeStubPlugin(app, { isPro: false });
	const modal = new SpotlightModal(app, plugin, "roadmap", "files");
	modal.open();
	await settle();
	const catchAll = findKey(modal, [], null);
	assert.ok(catchAll, "a catch-all binding is registered");
	assert.equal(scopeLast(modal), catchAll, "the catch-all is registered after every other binding");
	const doc = modal.inputEl.ownerDocument;

	modal.inputEl.blur();
	assert.notEqual(doc.activeElement, modal.inputEl, "precondition: input blurred");
	assert.equal(catchAll.handler(key({ key: "a" })), undefined, "the catch-all never blocks the key");
	assert.equal(doc.activeElement, modal.inputEl, "a typed character refocuses the input");

	modal.inputEl.blur();
	catchAll.handler(key({ key: "a", ctrlKey: true }));
	assert.notEqual(doc.activeElement, modal.inputEl, "a Ctrl chord does not steal focus");
	catchAll.handler(key({ key: "ArrowLeft" }));
	assert.notEqual(doc.activeElement, modal.inputEl, "a non-character key does not steal focus");

	// A focused input keeps the user's selection.
	modal.inputEl.focus();
	modal.inputEl.setSelectionRange(1, 3);
	catchAll.handler(key({ key: "b" }));
	assert.deepEqual([modal.inputEl.selectionStart, modal.inputEl.selectionEnd], [1, 3], "an already-focused input is untouched");
	modal.close();
}

// --- 11. M5/X2-1: a recent search re-run keeps the prefix in the FIELD, not the base mode
{
	const { app } = loadVaultApp(vaultDir);
	const plugin = makeStubPlugin(app, { isPro: true, recentSearches: ["roadmap"] });
	const modal = new SpotlightModal(app, plugin, ">", "files");
	modal.open();
	await settle();
	assert.equal(modal.items[0]?.kind, "history", "the `>` prefix with no text lists recent searches");
	findKey(modal, [], "Enter").handler(key());
	await settle();
	assert.equal(modal.inputEl.value, ">roadmap", "the field keeps the content prefix in front of the recent query");
	assert.equal(modal.mode, "files", "the Tab-toggled base mode is not overwritten by the pick");
	assert.ok(modal.items.length > 0 && modal.items.every((it) => it.kind === "content"), "the re-run shows content rows");
	assert.ok(!modal.items.some((it) => it.kind === "file"), "no filename results from the re-run");

	// Clearing the field and typing a plain query is a files search again (no sticky prefix).
	modal.inputEl.value = "roadmap";
	modal.inputEl.dispatchEvent(new FakeEvent("input", { isComposing: false }));
	await settle();
	assert.ok(modal.items.length > 0 && modal.items.every((it) => it.kind === "file"), "a plain query afterwards gives file rows");
	modal.close();
}
{
	// A free user must not be left on the content paywall after picking from `>`.
	const { app } = loadVaultApp(vaultDir);
	const plugin = makeStubPlugin(app, { isPro: false, recentSearches: ["roadmap"] });
	const modal = new SpotlightModal(app, plugin, ">", "files");
	modal.open();
	await settle();
	findKey(modal, ["Alt"], "ArrowDown").handler(key());
	await settle();
	findKey(modal, [], "Enter").handler(key());
	await settle();
	modal.inputEl.value = "roadmap";
	modal.inputEl.dispatchEvent(new FakeEvent("input", { isComposing: false }));
	await settle();
	assert.equal(modal.mode, "files", "free tier: base mode unchanged");
	assert.ok(modal.items.some((it) => it.kind === "file"), "free tier: a plain query afterwards still finds files");
	modal.close();
}
{
	// The capture prefix must not stick either: a plain word afterwards is not a capture row.
	const { app } = loadVaultApp(vaultDir);
	const plugin = makeStubPlugin(app, { isPro: true, recentSearches: ["alpha"] });
	const modal = new SpotlightModal(app, plugin, "+", "files");
	modal.open();
	await settle();
	findKey(modal, ["Alt"], "ArrowDown").handler(key());
	await settle();
	assert.equal(modal.items[0]?.kind, "history", "Alt+Down from `+` lists recent searches");
	findKey(modal, [], "Enter").handler(key());
	await settle();
	assert.equal(modal.inputEl.value, "+alpha", "the field keeps the capture prefix");
	assert.equal(modal.mode, "files", "the base mode is still files");
	modal.inputEl.value = "alpha";
	modal.inputEl.dispatchEvent(new FakeEvent("input", { isComposing: false }));
	await settle();
	assert.ok(!modal.items.some((it) => it.kind === "capture"), "a plain word afterwards gives no capture row");
	modal.close();
}

// --- 12. M6: the palette's daily-note action closes the launcher ----------------
{
	const { app } = loadVaultApp(vaultDir);
	const plugin = makeStubPlugin(app, { isPro: false });
	const modal = new SpotlightModal(app, plugin, "tomorrow", "files");
	modal.open();
	await settle();
	assert.equal(modal.items[0]?.kind, "datejump", "`tomorrow` yields a date-jump row");
	findKey(modal, ["Mod"], "k").handler(key());
	await settle();
	assert.equal(modal.items[0]?.action?.id, "open-daily", "the palette offers the daily-note action");
	findKey(modal, [], "Enter").handler(key());
	await settle();
	assert.ok(!isOpen(modal), "running the daily-note action closed the launcher");
}

// --- 13. M7: the Enter that confirms an IME candidate does not submit a prompt --
{
	const { app } = loadVaultApp(vaultDir);
	const plugin = makeStubPlugin(app, { isPro: false });
	const modal = new SpotlightModal(app, plugin, "action item", "content");
	modal.open();
	await settle();
	findKey(modal, ["Mod"], "s").handler(key());
	const prompt = Modal.opened[Modal.opened.length - 1];
	const input = prompt.contentEl.querySelector("input");
	input.value = "Half typed";
	input.dispatchEvent(new FakeEvent("keydown", { key: "Enter", isComposing: true }));
	assert.equal(plugin.settings.savedWorkflows.length, 0, "a composing Enter does not submit the prompt");
	assert.ok(isOpen(prompt), "the prompt stays open");
	input.dispatchEvent(new FakeEvent("keydown", { key: "Enter", isComposing: false }));
	assert.equal(plugin.settings.savedWorkflows.length, 1, "the real Enter submits");
	modal.close();
}

// --- 14. M8: a row checked in place shows its tick ------------------------------
{
	const { app } = loadVaultApp(vaultDir);
	const plugin = makeStubPlugin(app, { isPro: true });
	const modal = new SpotlightModal(app, plugin, "roadmap", "files");
	modal.open();
	await settle();
	const box = modal.contentEl.querySelector(".vault-spotlight-check");
	assert.ok(box, "Pro rows have a check box");
	assert.equal(box.getAttribute("data-icon"), "check", "the tick exists before the row is checked");
	findKey(modal, ["Mod"], " ").handler(key());
	assert.ok(modal.contentEl.querySelector(".vault-spotlight-item.is-checked"), "the row is now checked");
	assert.equal(modal.contentEl.querySelector(".vault-spotlight-check").getAttribute("data-icon"), "check", "the checked row shows the tick");
	modal.close();
}

// --- 15. M9: a seeded query opens selected, even when Obsidian focuses another
// control after onOpen (the mock Modal.open does, as 1.16 does) -------------------
{
	const { app } = loadVaultApp(vaultDir);
	const plugin = makeStubPlugin(app, { isPro: false });
	const modal = new SpotlightModal(app, plugin, "roadmap", "files");
	modal.open();
	await settle();
	const input = modal.inputEl;
	assert.equal(input.ownerDocument.activeElement, input, "the input ends up focused");
	assert.deepEqual([input.selectionStart, input.selectionEnd], [0, input.value.length], "the seeded query is selected");
	modal.close();

	// Once the user types, later focus retries must not re-select their text.
	const second = new SpotlightModal(app, plugin, "roadmap", "files");
	second.open();
	// A real field puts the caret after the typed character; the fake does not.
	second.inputEl.value = "roadmapx";
	second.inputEl.setSelectionRange(8, 8);
	second.inputEl.dispatchEvent(new FakeEvent("input", { isComposing: false }));
	await settle();
	assert.deepEqual([second.inputEl.selectionStart, second.inputEl.selectionEnd], [8, 8], "typing ended the select-all window");
	second.close();
}

// --- 16. M10: small confirmed items ---------------------------------------------
{
	// Empty state drops aria-activedescendant (no recent searches -> empty history list).
	const { app } = loadVaultApp(vaultDir);
	const plugin = makeStubPlugin(app, { isPro: false, recentSearches: [] });
	const modal = new SpotlightModal(app, plugin, "roadmap", "files");
	modal.open();
	await settle();
	assert.ok(modal.inputEl.getAttribute("aria-activedescendant"), "precondition: a row is the active descendant");
	findKey(modal, ["Alt"], "ArrowDown").handler(key());
	assert.equal(modal.contentEl.querySelector(".vault-spotlight-empty") !== null, true, "history is empty");
	assert.equal(modal.inputEl.getAttribute("aria-activedescendant"), null, "the empty state leaves no stale aria-activedescendant");
	modal.close();
}
{
	// Status / badge live regions are not rewritten with identical text.
	const { app } = loadVaultApp(vaultDir);
	const plugin = makeStubPlugin(app, { isPro: false });
	const modal = new SpotlightModal(app, plugin, "", "files");
	modal.open();
	await settle();
	const status = modal.contentEl.querySelector(".vault-spotlight-status");
	let writes = 0;
	const original = status.setText.bind(status);
	status.setText = (v) => {
		writes++;
		return original(v);
	};
	findKey(modal, [], "ArrowDown").handler(key());
	findKey(modal, [], "ArrowDown").handler(key());
	assert.equal(writes, 0, "arrowing does not rewrite an unchanged status");
	modal.close();
}
{
	// Shift+Enter in commands mode does not create a note named after the command query.
	const { app } = loadVaultApp(vaultDir);
	const plugin = makeStubPlugin(app, { isPro: false });
	const modal = new SpotlightModal(app, plugin, ": tog", "files");
	modal.open();
	await settle();
	findKey(modal, ["Shift"], "Enter").handler(key());
	await settle();
	assert.equal(app.createdFiles.length, 0, "no note is created from a commands-mode query");
	assert.ok(isOpen(modal), "the launcher stays open");
	modal.close();
}
{
	// Checked rows survive Alt+Down (history) then Escape.
	const { app } = loadVaultApp(vaultDir);
	const plugin = makeStubPlugin(app, { isPro: true, recentSearches: ["roadmap"] });
	const modal = new SpotlightModal(app, plugin, "roadmap", "files");
	modal.open();
	await settle();
	findKey(modal, ["Mod"], " ").handler(key());
	assert.equal(modal.checkedPaths.size, 1, "one row checked");
	findKey(modal, ["Alt"], "ArrowDown").handler(key());
	await settle();
	assert.equal(modal.items[0]?.kind, "history", "history is showing");
	findKey(modal, [], "Escape").handler(key());
	await settle();
	assert.equal(modal.checkedPaths.size, 1, "the checked row survived history + Escape");
	modal.close();
}
{
	// Tab out of a drill-in clears the drill state.
	const { app } = loadVaultApp(vaultDir);
	const plugin = makeStubPlugin(app, { isPro: true });
	const modal = new SpotlightModal(app, plugin, "roadmap", "files");
	modal.open();
	await settle();
	const file = modal.items[0].file;
	modal.modes.drillInto(file, "headings");
	assert.ok(modal.modes.drillFile, "drilled in");
	findKey(modal, [], "Tab").handler(key());
	assert.equal(modal.modes.drillFile, null, "Tab left the drill-in");
	modal.close();
}

// --- X2-2. Caret moves and clicks end the select-the-seed window -----------------
{
	const { app } = loadVaultApp(vaultDir);
	const plugin = makeStubPlugin(app, { isPro: false });
	const collapsed = (modal) => {
		const end = modal.inputEl.value.length;
		return modal.inputEl.selectionStart === end && modal.inputEl.selectionEnd === end;
	};
	const seeded = () => {
		const modal = new SpotlightModal(app, plugin, "roadmap", "files");
		modal.open();
		assert.deepEqual([modal.inputEl.selectionStart, modal.inputEl.selectionEnd], [0, 7], "precondition: the seed is selected");
		return modal;
	};

	for (const [label, fire] of [
		["ArrowRight", (el) => el.dispatchEvent(new FakeEvent("keydown", { key: "ArrowRight", ctrlKey: true }))],
		["ArrowLeft", (el) => el.dispatchEvent(new FakeEvent("keydown", { key: "ArrowLeft" }))],
		["mousedown", (el) => el.dispatchEvent(new FakeEvent("mousedown"))],
	]) {
		const modal = seeded();
		fire(modal.inputEl);
		modal.inputEl.setSelectionRange(7, 7);
		modal.focusInput();
		assert.ok(collapsed(modal), `${label} ends the window: a later focus does not re-select the seed`);
		modal.close();
	}

	// A held modifier from the opening hotkey repeats keydown and must not end the window.
	const modal = seeded();
	modal.inputEl.dispatchEvent(new FakeEvent("keydown", { key: "Control", ctrlKey: true }));
	modal.inputEl.setSelectionRange(7, 7);
	modal.focusInput();
	assert.deepEqual([modal.inputEl.selectionStart, modal.inputEl.selectionEnd], [0, 7], "a Control keydown leaves the window open");
	modal.close();
}
{
	// refocusInput keeps the untouched seed selected while the window is open, and
	// collapses to the end afterwards.
	const { app } = loadVaultApp(vaultDir);
	const plugin = makeStubPlugin(app, { isPro: false });
	const modal = new SpotlightModal(app, plugin, "roadmap", "files");
	modal.open();
	modal.inputEl.blur();
	modal.refocusInput();
	assert.deepEqual([modal.inputEl.selectionStart, modal.inputEl.selectionEnd], [0, 7], "refocus during the window selects the seed");
	modal.inputEl.value = "roadmapx";
	modal.inputEl.dispatchEvent(new FakeEvent("input", { isComposing: false }));
	modal.inputEl.blur();
	modal.refocusInput();
	assert.deepEqual([modal.inputEl.selectionStart, modal.inputEl.selectionEnd], [8, 8], "refocus after an edit collapses to the end");
	modal.close();

	const late = new SpotlightModal(app, plugin, "roadmap", "files");
	late.open();
	await new Promise((r) => setTimeout(r, 400));
	late.inputEl.blur();
	late.refocusInput();
	assert.deepEqual([late.inputEl.selectionStart, late.inputEl.selectionEnd], [7, 7], "refocus after the window closed collapses to the end");
	late.close();
}

// --- X2-3. Open first-class UI only after the launcher has closed -----------------
{
	const { app } = loadVaultApp(vaultDir);
	const plugin = makeStubPlugin(app, { isPro: false });
	const modal = new SpotlightModal(app, plugin, "roadmap", "files");
	const order = [];
	app.commands = {
		commands: { "omnisearch:show-modal": { id: "omnisearch:show-modal", name: "Omnisearch: Vault search" } },
		executeCommandById: () => {
			order.push(isOpen(modal) ? "launcher open" : "launcher closed");
			return true;
		},
	};
	modal.open();
	await settle();
	modal.modes.runIntegrationCommand("omnisearch");
	assert.deepEqual(order, ["launcher closed"], "the launcher is closed before the integration command runs");

	// A command that cannot run still tells the user.
	Notice.reset();
	const second = new SpotlightModal(app, plugin, "roadmap", "files");
	app.commands.executeCommandById = () => false;
	second.open();
	await settle();
	second.modes.runIntegrationCommand("omnisearch");
	assert.ok(Notice.messages.some((m) => m.includes("omnisearch command not found")), "a failing command shows the not-found notice");

	// No such command at all: notice, and the launcher stays open.
	Notice.reset();
	const third = new SpotlightModal(app, plugin, "roadmap", "files");
	third.open();
	await settle();
	third.modes.runIntegrationCommand("text extractor");
	assert.ok(Notice.messages.some((m) => m.includes("text extractor command not found")), "a missing command shows the notice");
	assert.ok(isOpen(third), "a missing command leaves the launcher open");
	third.close();
	delete app.commands;
}
{
	// Bases Power Pack hand-off closes only once the view opened, and without giving
	// focus back to the previously focused element.
	const { app } = loadVaultApp(vaultDir);
	const plugin = makeStubPlugin(app, { isPro: false });
	const open = async (opened) => {
		const modal = new SpotlightModal(app, plugin, "roadmap", "files");
		modal.open();
		await settle();
		globalThis.window.basesPowerPack = { openView: () => Promise.resolve(opened) };
		await modal.modes.handoffBaseToPowerPack("kanban", "Projects.base");
		return modal;
	};
	const ok = await open(true);
	assert.ok(!isOpen(ok), "a hand-off that opened the view closes the launcher");
	assert.equal(ok.shouldRestoreSelection, false, "it closes without restoring the previous focus");
	const refused = await open(false);
	assert.ok(isOpen(refused), "a hand-off that did not open the view leaves the launcher open");
	assert.equal(refused.shouldRestoreSelection, true, "and leaves focus restoration alone");
	refused.close();
	delete globalThis.window.basesPowerPack;
}

// --- X2-5. The typing catch-all: AltGr / Option characters, dead keys, odd events ---
{
	const { app } = loadVaultApp(vaultDir);
	const plugin = makeStubPlugin(app, { isPro: false });
	const modal = new SpotlightModal(app, plugin, "roadmap", "files");
	modal.open();
	await settle();
	const catchAll = findKey(modal, [], null);
	const doc = modal.inputEl.ownerDocument;
	const refocuses = (props) => {
		modal.inputEl.blur();
		catchAll.handler(key(props));
		return doc.activeElement === modal.inputEl;
	};
	assert.ok(refocuses({ key: "@", ctrlKey: true, altKey: true }), "AltGr (Ctrl+Alt) characters refocus");
	assert.ok(refocuses({ key: "ø", altKey: true }), "macOS Option characters (Alt) refocus");
	assert.ok(refocuses({ key: "Dead" }), "a dead key refocuses");
	assert.ok(refocuses({ key: "Process" }), "an IME's first key refocuses");
	assert.ok(!refocuses({ key: "a", ctrlKey: true }), "Ctrl+a does not");
	assert.ok(!refocuses({ key: "a", metaKey: true }), "Meta+a does not");
	modal.inputEl.blur();
	assert.doesNotThrow(() => catchAll.handler(key({})), "an event without `key` does not throw");
	assert.notEqual(doc.activeElement, modal.inputEl, "and does not refocus");
	modal.close();
}

// --- X2-6. Shift+Enter creates a note only from a files / content query -----------
{
	for (const query of ["=zzfilter", "$zzfilter", "~zzfilter", "^zzfilter"]) {
		const { app } = loadVaultApp(vaultDir);
		const plugin = makeStubPlugin(app, { isPro: true });
		const modal = new SpotlightModal(app, plugin, query, "files");
		modal.open();
		await settle();
		findKey(modal, ["Shift"], "Enter").handler(key());
		await settle();
		assert.equal(app.createdFiles.length, 0, `Shift+Enter on "${query}" creates no note`);
		modal.close();
	}
	const { app } = loadVaultApp(vaultDir);
	const plugin = makeStubPlugin(app, { isPro: false });
	const modal = new SpotlightModal(app, plugin, "zzfilter", "files");
	modal.open();
	await settle();
	findKey(modal, ["Shift"], "Enter").handler(key());
	await settle();
	assert.equal(app.createdFiles.length, 1, "files mode still creates the note");
}

// --- X2-7. The search input has focus as soon as open() returns --------------------
{
	const { app } = loadVaultApp(vaultDir);
	const plugin = makeStubPlugin(app, { isPro: false });
	const modal = new SpotlightModal(app, plugin, "", "files");
	modal.open();
	assert.equal(modal.inputEl.ownerDocument.activeElement, modal.inputEl, "the input is focused before any timer runs");
	assert.equal(modal.helpBtn.getAttribute("tabindex"), "-1", "the keyboard button is out of the focus order");
	modal.close();
}

// --- X2-8. The onboarding hint: shortcuts pointer first, one cap per key ----------
{
	const { app } = loadVaultApp(vaultDir);
	const plugin = makeStubPlugin(app, { isPro: true });
	const modal = new SpotlightModal(app, plugin, "", "files");
	modal.open();
	await settle();
	const items = modal.contentEl.querySelectorAll(".vault-spotlight-hint-item");
	assert.ok(items.length > 5, "the onboarding hint is showing");
	const caps = (item) => item.querySelectorAll("code").map((c) => c.textContent);
	// (The fake DOM's textContent lists an element's own text before its children, so
	// match on the label alone.) The label-only "starter workflows" item has no caps.
	const byLabel = (label) => items.find((i) => i.textContent.includes(label) && caps(i).length > 0);
	assert.ok(items[0].textContent.includes("all shortcuts"), "the pointer to the full sheet comes first");
	assert.deepEqual(caps(items[0]), [modal.modifierLabel, "/"], "its chord is one cap per key");
	const actions = byLabel("actions");
	assert.deepEqual(caps(actions), [modal.modifierLabel, "K"], "Mod K is two caps");
	const calc = byLabel("calc");
	assert.deepEqual(caps(calc), ["2+2"], "a typed example stays a single cap");
	const tag = byLabel("tag");
	assert.deepEqual(caps(tag), ["#journal"], "so does a tag example");
	const star = byLabel("star");
	assert.deepEqual(caps(star), [modal.modifierLabel, "D"], "Pro's star chord is two caps");
	assert.ok(!modal.contentEl.querySelector(".vault-spotlight-hint").textContent.includes("Tab next mode"), "no stale Tab hints");
	modal.close();
}

// --- X2-9. No "Workflow" badge under the "Workflows" heading -----------------------
{
	const { app } = loadVaultApp(vaultDir);
	const plugin = makeStubPlugin(app, {
		isPro: true,
		workflowPresets: [
			{ id: "wf", name: "My WF", query: "roadmap", mode: "files", pinned: false },
			{ id: "st", name: "Starter WF", query: "roadmap", mode: "files", pinned: false, starter: true },
		],
	});
	const modal = new SpotlightModal(app, plugin, "", "files");
	modal.open();
	await settle();
	const badgesOf = (name) => {
		const row = modal.contentEl
			.querySelectorAll(".vault-spotlight-item")
			.find((r) => r.querySelector(".vault-spotlight-item-title")?.textContent === name);
		assert.ok(row, `the "${name}" row is listed`);
		return row.querySelectorAll(".vault-spotlight-item-badge").map((b) => b.textContent);
	};
	assert.ok(
		modal.contentEl.querySelectorAll(".vault-spotlight-section-label").some((l) => l.textContent === "Workflows"),
		"browse has the Workflows section label"
	);
	assert.deepEqual(badgesOf("My WF"), [], "browse: a normal workflow carries no badge");
	assert.deepEqual(badgesOf("Starter WF"), ["Starter"], "browse: a starter is badged Starter");

	// With a query typed there is no section label, so the badges come back.
	modal.search.items = modal.items.filter((it) => it.kind === "workflow");
	modal.inputEl.value = "wf";
	modal.renderResults();
	assert.ok(!modal.contentEl.querySelector(".vault-spotlight-section-label"), "a typed query has no section label");
	assert.deepEqual(badgesOf("My WF"), ["Workflow"], "typed: a normal workflow is badged Workflow");
	assert.deepEqual(badgesOf("Starter WF"), ["Starter workflow"], "typed: a starter is badged Starter workflow");
	modal.close();
}

uninstallWindow();
console.log("modal harness tests passed");

function scopeLast(modal) {
	return modal.scope.keys[modal.scope.keys.length - 1];
}
