import assert from "assert";
import {
	describeCaptureTarget,
	cycleMode,
	getDrillPrefixMatch,
	getHelpSections,
	getModifierLabel,
	getPreviewFocusText,
	getShortcutHints,
} from "../src/core/modalCopy.mjs";

// --- Capture descriptions ---------------------------------------------------
assert.equal(
	describeCaptureTarget({ hasText: false, targetLabel: "2026-07-03" }),
	"Type a note, then press Enter to capture",
	"empty capture prompt is instructional"
);
assert.equal(
	describeCaptureTarget({ hasText: true, targetLabel: "2026-07-03", mode: "append" }),
	"Append to 2026-07-03",
	"append mode is described plainly"
);
assert.equal(
	describeCaptureTarget({ hasText: true, targetLabel: "Inbox.md", mode: "prepend" }),
	"Prepend to Inbox.md",
	"prepend mode is described plainly"
);
assert.equal(
	describeCaptureTarget({ hasText: true, targetLabel: "2026-07-03", mode: "prepend", heading: "## Log" }),
	"Capture under Log in 2026-07-03",
	"heading placement wins over prepend wording"
);

// --- Mode cycling -----------------------------------------------------------
assert.equal(cycleMode("files", { isPro: false, direction: 1 }), "symbols", "free users skip locked modes on Tab");
assert.equal(cycleMode("symbols", { isPro: false, direction: -1 }), "files", "free users can reverse-cycle with Shift+Tab");
assert.equal(cycleMode("capture", { isPro: false, direction: 1 }), "files", "free cycle wraps cleanly");
assert.equal(cycleMode("files", { isPro: true, direction: -1 }), "snippets", "pro reverse cycle includes all modes");

// --- Drill-in prefix matching ----------------------------------------------
const customPrefixes = { symbols: "$$", links: "~~" };
assert.deepEqual(
	getDrillPrefixMatch("$", customPrefixes),
	{ mode: null, pending: true },
	"partial multi-character drill prefix waits for another key"
);
assert.deepEqual(
	getDrillPrefixMatch("$$", customPrefixes),
	{ mode: "symbols", pending: false },
	"full custom symbols prefix triggers drill-in"
);
assert.deepEqual(
	getDrillPrefixMatch("~~", customPrefixes),
	{ mode: "links", pending: false },
	"full custom links prefix triggers drill-in"
);

// --- Preview focus ----------------------------------------------------------
assert.equal(getPreviewFocusText({ kind: "content", snippet: "matched passage here" }), "matched passage here");
assert.equal(getPreviewFocusText({ kind: "content", snippet: "…middle of a long line…" }), "middle of a long line", "windowed snippet ellipses are stripped so focus text is verbatim note text");
assert.equal(getPreviewFocusText({ kind: "heading", heading: "Roadmap" }), "Roadmap");
assert.equal(getPreviewFocusText({ kind: "symbol", text: "Implementation" }), "Implementation");
assert.equal(getPreviewFocusText({ kind: "file" }), "", "plain file rows do not force preview focus text");

// --- Shortcut hints ---------------------------------------------------------
const fmt = (hints) => hints.map((hint) => `${hint.keys.join("+")}:${hint.label}`);

assert.deepEqual(
	fmt(getShortcutHints({ itemKind: "calc", defaultNewTab: false })),
	["↑+↓:navigate", "↵:copy", "Shift+↵:insert", "Ctrl+K:actions", "Tab:switch mode"],
	"calc hints match actual copy/insert behavior"
);

const fileChips = ["↑+↓:navigate", "↵:open", "Cmd+↵:same tab", "Cmd+K:actions", "Tab:switch mode"];
assert.deepEqual(
	fmt(getShortcutHints({ itemKind: "file", defaultNewTab: true, modifierLabel: "Cmd" })),
	fileChips,
	"file hints: navigate, open, one secondary, actions, switch mode, with the platform modifier"
);
assert.deepEqual(
	fmt(getShortcutHints({ itemKind: "file", defaultNewTab: true, isPro: true, modifierLabel: "Cmd" })),
	fileChips,
	"Pro and free show the same file footer (star and check live in the help overlay)"
);

assert.deepEqual(
	fmt(getShortcutHints({ itemKind: "command" })),
	["↑+↓:navigate", "↵:run", "Ctrl+K:actions", "Tab:switch mode"],
	"command hints"
);

assert.deepEqual(
	fmt(getShortcutHints({ itemKind: null })),
	["↑+↓:navigate", "↵:open", "Ctrl+↵:new tab", "Tab:switch mode"],
	"no selection falls back to open + new tab, without an actions chip"
);

// "save search" (Mod+S) needs a query and sits right before the mode chip.
assert.deepEqual(
	fmt(getShortcutHints({ itemKind: "file", hasQuery: true })),
	["↑+↓:navigate", "↵:open", "Ctrl+↵:new tab", "Ctrl+K:actions", "Ctrl+S:save search", "Tab:switch mode"],
	"a non-empty query adds save search before switch mode"
);
assert.deepEqual(
	fmt(getShortcutHints({ itemKind: "file", hasQuery: false })),
	fmt(getShortcutHints({ itemKind: "file" })),
	"hasQuery defaults to false"
);
assert.deepEqual(
	fmt(getShortcutHints({ itemKind: "calc", hasQuery: true })),
	["↑+↓:navigate", "↵:copy", "Shift+↵:insert", "Ctrl+K:actions", "Ctrl+S:save search", "Tab:switch mode"],
	"calc with a query"
);

// Everything the footer dropped is still in the complete help overlay.
{
	const help = getHelpSections({ isPro: true, modifierLabel: "Ctrl" }).flatMap((s) => s.entries);
	const has = (keys, label) => help.some((e) => e.keys.join("+") === keys && label.test(e.label));
	assert.ok(has("Shift+↵", /new note/i), "help lists new note");
	assert.ok(has("Shift+Tab", /previous mode/i), "help lists previous mode");
	assert.ok(has("Alt+↵", /actions menu/i), "help lists the result actions menu");
	assert.ok(has("Ctrl+D", /star/i), "help lists star");
	assert.ok(has("Ctrl+Space", /check/i), "help lists check");
	assert.ok(has("Ctrl+S", /workflow/i), "help lists save workflow");
}

// The Mac names Alt "Option" and shows the Cmd+Shift+Space check alias; Windows/Linux
// keep Ctrl+Space. The footer no longer carries the check chip on either.
{
	const macHelp = getHelpSections({ isPro: true, modifierLabel: "Cmd" }).flatMap((s) => s.entries).map((e) => e.keys.join("+"));
	assert.ok(macHelp.includes("Option+↵") && macHelp.includes("Cmd+Option+↵"), "Mac help names the Option key");
	assert.ok(!macHelp.some((k) => k.split("+").includes("Alt")), "Mac help never says Alt");
	assert.ok(macHelp.includes("Cmd+Shift+Space"), "Mac help shows the multi-select key that works on a Mac");
	const winHelp = getHelpSections({ isPro: true, modifierLabel: "Ctrl" }).flatMap((s) => s.entries).map((e) => e.keys.join("+"));
	assert.ok(winHelp.includes("Alt+↵") && winHelp.includes("Ctrl+Space"), "Windows help keeps Alt and Ctrl+Space");
}

assert.deepEqual(
	fmt(getShortcutHints({ itemKind: "history", defaultNewTab: false })),
	["↑+↓:navigate", "↵:search again", "Tab:switch mode"],
	"history hints avoid dead shortcuts like new note or actions"
);

assert.equal(getModifierLabel("MacIntel"), "Cmd", "mac platforms render Cmd");
assert.equal(getModifierLabel("Win32"), "Ctrl", "non-mac platforms render Ctrl");

console.log("modal copy tests passed");
