// The REAL plugin class's settings load/save (src/main.ts), not just the pure
// settingsStore module: a corrupt data.json is copied aside before defaults
// load, an unreadable one blocks every save for the session, and a failed save
// tells the user. Obsidian's loadData/saveData hide all three (the harness
// mock behaves like them), so switching main.ts back to them fails this test.
import assert from "assert";
import { pathToFileURL } from "node:url";
import { buildHarness } from "./harness/build.mjs";
import { hasUserContent } from "../src/core/settingsAdoption.mjs";

const outfile = await buildHarness();
const h = await import(pathToFileURL(outfile).href);
const { VaultSpotlightPlugin, Notice, installWindow, uninstallWindow } = h;
installWindow();

const DIR = ".obsidian/plugins/vault-spotlight";
function makeApp(files, { readFails = false, writeFails = false } = {}) {
	const disk = new Map(Object.entries(files));
	const writes = [];
	const adapter = {
		exists: async (p) => disk.has(p),
		read: async (p) => {
			if (readFails) throw new Error("EBUSY");
			return disk.get(p);
		},
		write: async (p, d) => {
			if (writeFails) throw new Error("EPERM");
			writes.push(p);
			disk.set(p, d);
		},
	};
	return { app: { vault: { adapter } }, disk, writes };
}
const plugin = (app) => new VaultSpotlightPlugin(app, { id: "vault-spotlight", dir: DIR });

// Truncated file: an exact copy is kept, defaults load, the user is told.
{
	Notice.reset();
	const broken = '{"recentPaths": ["a.md"], "licenseKey": "ab';
	const { app, disk } = makeApp({ [`${DIR}/data.json`]: broken });
	const p = plugin(app);
	await p.loadSettings();
	const backups = [...disk.keys()].filter((k) => k.includes("data.unreadable-"));
	assert.equal(backups.length, 1, "the unreadable file is copied aside");
	assert.equal(disk.get(backups[0]), broken, "…byte for byte");
	assert.deepEqual(p.settings.recentPaths, [], "defaults are in use");
	assert.ok(Notice.messages.some((m) => m.includes("could not be read")), "the user is told");
	await p.saveSettings();
	assert.ok(JSON.parse(disk.get(`${DIR}/data.json`)), "saving works again after the copy");
}

// Unreadable file: nothing is written this session (the first save would
// replace the only copy with defaults).
{
	Notice.reset();
	const { app, writes } = makeApp({ [`${DIR}/data.json`]: '{"isPro":false}' }, { readFails: true });
	const p = plugin(app);
	await p.loadSettings();
	await p.saveSettings();
	assert.deepEqual(writes, [], "no write after an unreadable load");
	assert.ok(Notice.messages.some((m) => m.includes("nothing will be saved")), "the user is told");
}

// A failed save is reported, not swallowed.
{
	Notice.reset();
	const { app } = makeApp({}, { writeFails: true });
	const p = plugin(app);
	await p.loadSettings();
	await p.saveSettings();
	assert.ok(Notice.messages.some((m) => m.includes("could not be saved")), "a failed save shows a notice");
}

// Saved settings round-trip through the adapter.
{
	const { app, disk } = makeApp({});
	const p = plugin(app);
	await p.loadSettings();
	p.settings.recentPaths = ["x.md"];
	await p.saveSettings();
	const again = plugin(app);
	await again.loadSettings();
	assert.deepEqual(again.settings.recentPaths, ["x.md"], "what was saved loads back");
	assert.ok(disk.has(`${DIR}/data.json`));
}

// Legacy profiles missing from savedWorkflows: folded in for Pro (they showed
// in Browse with no way to delete them), left alone for free users (who never
// saw them, or deleted them in 2.17), and "isPro": "false" is not Pro.
{
	const legacy = (isPro) =>
		JSON.stringify({
			isPro,
			savedWorkflows: [{ id: "kept", name: "Kept", query: "a", mode: "files" }],
			searchProfiles: [{ id: "orphan", name: "Orphan", defaultMode: "content", defaultQuery: "x" }],
		});
	for (const [isPro, expectFold] of [[true, true], [false, false], ["false", false]]) {
		const { app } = makeApp({ [`${DIR}/data.json`]: legacy(isPro) });
		const p = plugin(app);
		await p.loadSettings();
		const ids = p.settings.savedWorkflows.map((w) => w.id);
		assert.equal(ids.includes("orphan"), expectFold, `orphan profile folded=${expectFold} for isPro=${JSON.stringify(isPro)}`);
		assert.ok(ids.includes("kept"), "existing workflows are kept");
	}
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const wf = (id) => ({ id, name: id, query: "q", mode: "files" });

// 1. A purchase link stored by an earlier release is replaced by the current one.
{
	const fs = await import("node:fs");
	const src = fs.readFileSync(new URL("../src/settings.ts", import.meta.url), "utf8");
	const current = src.match(/purchaseUrl:\s*"([^"]+)"/)[1];
	const { app } = makeApp({ [`${DIR}/data.json`]: JSON.stringify({ purchaseUrl: "https://buymeacoffee.com/vaultspotlight" }) });
	const p = plugin(app);
	await p.loadSettings();
	assert.equal(p.settings.purchaseUrl, current, "the stored (old) purchase link does not stick");
}

// 2. A newer data.json delivered by sync is adopted, not overwritten.
{
	const { app, disk, writes } = makeApp({});
	const p = plugin(app);
	await p.loadSettings();
	disk.set(`${DIR}/data.json`, JSON.stringify({ licenseKey: "", savedWorkflows: [wf("synced")] }));
	await p.onExternalSettingsChange();
	assert.ok(p.settings.savedWorkflows.some((w) => w.id === "synced"), "memory has the synced workflow");
	assert.deepEqual(writes, [], "adopting writes nothing");
	await p.saveSettings();
	assert.ok(
		JSON.parse(disk.get(`${DIR}/data.json`)).savedWorkflows.some((w) => w.id === "synced"),
		"the next save keeps the synced workflow",
	);
	// A pending scheduled save would write the stale state: adoption cancels it.
	const { app: app2, disk: disk2, writes: writes2 } = makeApp({});
	const q = plugin(app2);
	await q.loadSettings();
	q.scheduleSave();
	assert.notEqual(q.saveTimer, null, "a save is pending");
	disk2.set(`${DIR}/data.json`, JSON.stringify({ savedWorkflows: [wf("synced")] }));
	await q.onExternalSettingsChange();
	assert.equal(q.saveTimer, null, "the pending save is cancelled, not flushed");
	await sleep(30);
	assert.deepEqual(writes2, [], "no write happened");
}
// A half-written file changes nothing and leaves no backup.
{
	const { app, disk, writes } = makeApp({ [`${DIR}/data.json`]: JSON.stringify({ recentPaths: ["keep.md"] }) });
	const p = plugin(app);
	await p.loadSettings();
	disk.set(`${DIR}/data.json`, '{"broken');
	await p.onExternalSettingsChange();
	assert.deepEqual(p.settings.recentPaths, ["keep.md"], "memory is unchanged");
	assert.equal([...disk.keys()].filter((k) => k.includes("data.unreadable-")).length, 0, "no backup file");
	assert.deepEqual(writes, []);
	p.onunload(); // clears the pending retry
}
// Our own write coming back is recognised.
{
	const { app } = makeApp({});
	const p = plugin(app);
	await p.loadSettings();
	p.settings.recentPaths = ["saved.md"];
	await p.saveSettings();
	p.settings.recentPaths = ["newer-in-memory.md"];
	await p.onExternalSettingsChange();
	assert.deepEqual(p.settings.recentPaths, ["newer-in-memory.md"], "own write is not re-adopted over newer memory");
}

// 3. A legacy profile folded into savedWorkflows cannot stay active (no row to clear it).
{
	const data = (workflows) =>
		JSON.stringify({
			isPro: false,
			searchProfiles: [{ id: "writing", name: "Writing", defaultMode: "content", defaultQuery: "x" }],
			activeProfileId: "writing",
			savedWorkflows: workflows,
		});
	const folded = makeApp({ [`${DIR}/data.json`]: data([wf("writing")]) });
	const p = plugin(folded.app);
	await p.loadSettings();
	assert.equal(p.settings.activeProfileId, "", "an active profile that lives on as a workflow is retired");
	const control = makeApp({ [`${DIR}/data.json`]: data([wf("other")]) });
	const c = plugin(control.app);
	await c.loadSettings();
	assert.equal(c.settings.activeProfileId, "writing", "an unfolded active profile stays active");
}

// 4. Starring past the cap refuses instead of silently dropping the oldest star.
{
	Notice.reset();
	const { app } = makeApp({});
	const p = plugin(app);
	await p.loadSettings();
	p.settings.isPro = true;
	p.settings.maxStarred = 3;
	p.settings.starredPaths = ["c.md", "b.md", "a.md"];
	assert.equal(p.toggleStar("new.md"), false);
	assert.equal(p.settings.starredPaths.length, 3, "nothing was dropped");
	assert.ok(p.isStarred("a.md"), "the oldest star survives");
	assert.ok(!p.isStarred("new.md"));
	p.toggleStar("new2.md");
	assert.equal(Notice.messages.filter((m) => m.includes("star up to 3")).length, 1, "the notice is throttled");
	assert.equal(p.toggleStar("a.md"), false, "unstarring still works at the cap");
	assert.equal(p.toggleStar("new.md"), true, "and frees a slot");
}

// 6. Deleting untracked paths does not rewrite data.json; renaming an inherited name adds nothing.
{
	const { app, writes } = makeApp({});
	const p = plugin(app);
	await p.loadSettings();
	for (let i = 0; i < 300; i++) p.untrackPath(`folder/note-${i}.md`);
	await sleep(10);
	assert.deepEqual(writes, [], "no write for untracked deletes");
	assert.equal(p.saveTimer, null, "no save scheduled either");
	p.settings.recentPaths = ["tracked.md"];
	p.untrackPath("tracked.md");
	assert.deepEqual(p.settings.recentPaths, []);
	assert.notEqual(p.saveTimer, null, "a tracked delete schedules one save");
	window.clearTimeout(p.saveTimer);
	p.saveTimer = null;
	p.renamePath("constructor", "x.md");
	assert.ok(!Object.prototype.hasOwnProperty.call(p.settings.fileFrecency, "x.md"), "no frecency entry from an inherited key");
	window.clearTimeout(p.saveTimer);
	p.saveTimer = null;
}

// 9. Hand-edited non-string license fields do not break loading.
{
	const { app } = makeApp({ [`${DIR}/data.json`]: JSON.stringify({ licenseKey: { toString: 1 }, licenseEmail: 5 }) });
	const p = plugin(app);
	await p.loadSettings();
	assert.equal(p.settings.licenseKey, "");
	assert.equal(p.settings.licenseEmail, "");
	await p.refreshLicense();
}

// 10. A rejected key leaves a reason in memory, never on disk.
{
	const { app, disk } = makeApp({});
	const p = plugin(app);
	await p.loadSettings();
	p.settings.licenseKey = "abc";
	await p.refreshLicense(true);
	assert.notEqual(p.licenseError, "", "a rejected key has a reason");
	p.settings.licenseKey = "";
	await p.refreshLicense(true);
	assert.equal(p.licenseError, "");
	p.settings.licenseKey = "abc";
	await p.refreshLicense(true);
	assert.ok(!disk.get(`${DIR}/data.json`).includes("licenseError"), "never persisted");
}

// ---------------------------------------------------------------------------
// Adoption of an outside data.json: guards, races and tab behaviour. The fake
// adapter below can hold a read or a write open until the test releases it, and
// the retry timer is driven through a replacement window.setTimeout.
// ---------------------------------------------------------------------------
const tick = () => new Promise((r) => setImmediate(r));
const FILE = `${DIR}/data.json`;
const fileWith = (fields) => JSON.stringify(fields);

function gatedApp(files) {
	const disk = new Map(Object.entries(files));
	const ctl = { deferReads: false, deferWrites: false, failReads: false, reads: 0 };
	const pendingReads = [];
	const pendingWrites = [];
	const removed = [];
	const adapter = {
		exists: async (p) => disk.has(p),
		read: (p) => {
			ctl.reads++;
			if (ctl.failReads) return Promise.reject(new Error("EBUSY"));
			if (ctl.deferReads) return new Promise((resolve) => pendingReads.push(resolve));
			return Promise.resolve(disk.get(p));
		},
		write: (p, d) => {
			if (!ctl.deferWrites) {
				disk.set(p, d);
				return Promise.resolve();
			}
			return new Promise((resolve) => pendingWrites.push({ d, land: () => disk.set(p, d), resolve }));
		},
	};
	const app = {
		vault: { adapter, on: () => ({}) },
		workspace: { onLayoutReady() {}, on: () => ({}), getActiveFile: () => null },
		commands: { removeCommand: (id) => removed.push(id) },
	};
	return { app, disk, ctl, pendingReads, pendingWrites, removed };
}
async function ready(files = {}) {
	const g = gatedApp(files);
	const p = plugin(g.app);
	await p.loadSettings();
	return { ...g, p };
}
/** Replace window.setTimeout so a test can see, and fire, the timers the plugin arms. */
function fakeTimers() {
	const realSet = window.setTimeout;
	const realClear = window.clearTimeout;
	const timers = [];
	window.setTimeout = (fn, ms) => {
		timers.push({ fn, ms, live: true });
		return timers.length;
	};
	window.clearTimeout = (id) => {
		if (timers[id - 1]) timers[id - 1].live = false;
	};
	return {
		live: () => timers.filter((t) => t.live),
		fire: (t) => {
			t.live = false;
			t.fn();
		},
		restore() {
			window.setTimeout = realSet;
			window.clearTimeout = realClear;
		},
	};
}
const cancelSave = (p) => {
	if (p.saveTimer !== null) window.clearTimeout(p.saveTimer);
	p.saveTimer = null;
};

// hasUserContent: what counts as "the user made or paid for this".
{
	assert.equal(hasUserContent({}), false);
	assert.equal(hasUserContent(JSON.parse(fileWith({ licenseKey: "", savedWorkflows: [], snippets: [], searchAliases: "", starredPaths: [] }))), false, "a defaults-shaped record");
	const single = {
		licenseKey: "abc.def",
		savedWorkflows: [wf("a")],
		customSearches: [{ id: "c", name: "c", query: "q" }],
		searchProfiles: [{ id: "p" }],
		workflowPresets: [{ id: "w" }],
		snippets: [{ id: "s", name: "s", body: "b" }],
		starredPaths: ["a.md"],
		searchAliases: "nyc = new york",
	};
	for (const [key, value] of Object.entries(single)) {
		assert.equal(hasUserContent({ [key]: value }), true, `${key} alone is user content`);
	}
	assert.equal(hasUserContent({ licenseKey: "   " }), false, "a blank key is nothing");
	assert.equal(hasUserContent({ searchAliases: "  \n" }), false, "blank alias text is nothing");
	assert.equal(
		hasUserContent({
			recentPaths: ["a.md"],
			fileFrecency: { "a.md": { count: 3, last: 1 } },
			recentSearches: ["q"],
			recentCommandIds: ["x"],
			openCount: 40,
			isPro: true,
			showPreview: true,
			excludeFolders: ["Archive"],
		}),
		false,
		"ranking data and toggles are not user content",
	);
	for (const garbage of [null, undefined, 5, "text", [], [wf("a")], true]) {
		assert.equal(hasUserContent(garbage), false, `${JSON.stringify(garbage)} is not a record`);
	}
	assert.equal(hasUserContent({ licenseKey: 5, savedWorkflows: "x", snippets: { length: 3 }, starredPaths: null, searchAliases: [] }), false, "wrong-typed fields are ignored");
}

// X3-2. A fresh device's defaults file does not wipe this device's content.
{
	const { p, disk } = await ready();
	p.settings.savedWorkflows = [wf("mine")];
	p.settings.licenseKey = "some-key";
	disk.set(FILE, fileWith({ licenseKey: "", savedWorkflows: [], snippets: [], recentPaths: ["theirs.md"] }));
	await p.onExternalSettingsChange();
	assert.ok(p.settings.savedWorkflows.some((w) => w.id === "mine"), "the workflow survives a defaults file");
	assert.equal(p.settings.licenseKey, "some-key", "so does the license key");
	assert.deepEqual(p.settings.recentPaths, [], "nothing else was adopted either");
	assert.notEqual(p.saveTimer, null, "a save is scheduled to put this device's state back in the file");
	cancelSave(p);
}
{
	const { p, disk } = await ready();
	disk.set(FILE, fileWith({ recentPaths: ["theirs.md"] }));
	await p.onExternalSettingsChange();
	assert.deepEqual(p.settings.recentPaths, ["theirs.md"], "a device with no content adopts a defaults-like file as before");
	assert.equal(p.saveTimer, null, "and schedules nothing");
}

// X3-5 / seq: of two overlapping notifications the older read resolving last is not applied.
{
	const { p, ctl, pendingReads } = await ready();
	ctl.deferReads = true;
	const first = p.onExternalSettingsChange();
	const second = p.onExternalSettingsChange();
	await tick();
	assert.equal(pendingReads.length, 2, "both reads are in flight");
	pendingReads[1](fileWith({ recentPaths: ["newer.md"] }));
	await second;
	assert.deepEqual(p.settings.recentPaths, ["newer.md"]);
	pendingReads[0](fileWith({ recentPaths: ["older.md"] }));
	await first;
	assert.deepEqual(p.settings.recentPaths, ["newer.md"], "the older read is dropped");
}
// Unloading during the read: nothing is applied.
{
	const { p, ctl, pendingReads } = await ready();
	ctl.deferReads = true;
	const pending = p.onExternalSettingsChange();
	p.onunload();
	pendingReads[0](fileWith({ recentPaths: ["late.md"] }));
	await pending;
	assert.deepEqual(p.settings.recentPaths, [], "a plugin that was unloaded mid-read adopts nothing");
}

// X3-5 / X3-3b: a notification during our own write.
{
	// Our write lands last: nothing is adopted, and the re-look finds our own text.
	const { p, ctl, disk, pendingWrites } = await ready();
	p.settings.recentPaths = ["mine.md"];
	ctl.deferWrites = true;
	const saved = p.saveSettings();
	await tick();
	assert.equal(pendingWrites.length, 1, "our write is in flight");
	disk.set(FILE, fileWith({ recentPaths: ["theirs.md"] }));
	await p.onExternalSettingsChange();
	assert.deepEqual(p.settings.recentPaths, ["mine.md"], "nothing is adopted while our write is in flight");
	pendingWrites[0].land();
	pendingWrites[0].resolve();
	await saved;
	await sleep(10);
	assert.deepEqual(p.settings.recentPaths, ["mine.md"], "our write landed last, so the re-look adopts nothing");
	assert.deepEqual(JSON.parse(disk.get(FILE)).recentPaths, ["mine.md"]);
}
{
	// The other device's file lands after ours: the notification set aside during the write is acted on.
	const { p, ctl, disk, pendingWrites } = await ready();
	p.settings.recentPaths = ["mine.md"];
	ctl.deferWrites = true;
	const saved = p.saveSettings();
	await tick();
	disk.set(FILE, fileWith({ recentPaths: ["theirs.md"] }));
	await p.onExternalSettingsChange();
	assert.deepEqual(p.settings.recentPaths, ["mine.md"]);
	pendingWrites[0].resolve(); // ours settles without replacing the synced file
	await saved;
	await sleep(10);
	assert.deepEqual(p.settings.recentPaths, ["theirs.md"], "the file that arrived mid-write is adopted once the write settles");
}
{
	// The notification is our own in-flight text: recognised, and no re-look is queued.
	const { p, ctl, pendingWrites } = await ready();
	p.settings.recentPaths = ["mine.md"];
	ctl.deferWrites = true;
	const saved = p.saveSettings();
	await tick();
	pendingWrites[0].land();
	const before = ctl.reads;
	await p.onExternalSettingsChange();
	assert.equal(ctl.reads, before + 1, "the notification read the file once");
	pendingWrites[0].resolve();
	await saved;
	await sleep(10);
	assert.equal(ctl.reads, before + 1, "our own text during the write queues no second look");
}

// X3-5: recording lastSettingsText on adoption: the same file notified twice is applied once.
{
	const { p, disk } = await ready();
	disk.set(FILE, fileWith({ recentPaths: ["synced.md"] }));
	await p.onExternalSettingsChange();
	assert.deepEqual(p.settings.recentPaths, ["synced.md"]);
	p.settings.recentPaths = ["edited-after.md"];
	await p.onExternalSettingsChange();
	assert.deepEqual(p.settings.recentPaths, ["edited-after.md"], "the same file is not applied twice");
}
// X3-3c: the text loaded at startup counts as this device's own: a byte-identical notification is ignored.
{
	const { p } = await ready({ [FILE]: fileWith({ recentPaths: ["loaded.md"] }) });
	p.settings.recentPaths = ["opened-since.md"];
	p.scheduleSave();
	await p.onExternalSettingsChange();
	assert.deepEqual(p.settings.recentPaths, ["opened-since.md"], "memory is not reverted to the file it was loaded from");
	assert.notEqual(p.saveTimer, null, "the pending save is not cancelled");
	cancelSave(p);
}

// X3-5 / retry: a half-written file is looked at again once, a second time only by the timer.
{
	const { p, disk } = await ready({ [FILE]: fileWith({ recentPaths: ["keep.md"] }) });
	const timers = fakeTimers();
	try {
		disk.set(FILE, '{"half');
		await p.onExternalSettingsChange();
		assert.equal(timers.live().length, 1, "one retry is armed");
		assert.equal(timers.live()[0].ms, 1000, "a second later");
		assert.deepEqual(p.settings.recentPaths, ["keep.md"]);
		disk.set(FILE, fileWith({ recentPaths: ["whole.md"] }));
		timers.fire(timers.live()[0]);
		await sleep(10);
		assert.deepEqual(p.settings.recentPaths, ["whole.md"], "the whole file is adopted by the retry");
	} finally {
		timers.restore();
	}
}
{
	// Still broken when the retry runs: it does not arm another.
	const { p, disk } = await ready({ [FILE]: fileWith({ recentPaths: ["keep.md"] }) });
	const timers = fakeTimers();
	try {
		disk.set(FILE, '{"half');
		await p.onExternalSettingsChange();
		assert.equal(timers.live().length, 1);
		timers.fire(timers.live()[0]);
		await sleep(10);
		assert.equal(timers.live().length, 0, "a retry that still fails arms no further retry");
		assert.deepEqual(p.settings.recentPaths, ["keep.md"]);
	} finally {
		timers.restore();
	}
}
{
	// The same for a read that throws.
	const { p, ctl } = await ready({ [FILE]: fileWith({ recentPaths: ["keep.md"] }) });
	const timers = fakeTimers();
	try {
		ctl.failReads = true;
		await p.onExternalSettingsChange();
		assert.equal(timers.live().length, 1, "a failed read arms the retry");
		timers.fire(timers.live()[0]);
		await sleep(10);
		assert.equal(timers.live().length, 0, "and the retry does not re-arm");
	} finally {
		timers.restore();
	}
}

// X3-5: the hook does nothing after a failed load (holdWrites), after unload, or before the first load.
{
	const g = gatedApp({ [FILE]: fileWith({ recentPaths: ["disk.md"] }) });
	g.ctl.failReads = true;
	const p = plugin(g.app);
	await p.loadSettings(); // both reads fail: writes are held for the session
	g.ctl.failReads = false;
	const before = g.ctl.reads;
	await p.onExternalSettingsChange();
	assert.equal(g.ctl.reads, before, "no read while writes are held");
	assert.deepEqual(p.settings.recentPaths, [], "nothing adopted while writes are held");
}
{
	const { p, ctl, disk } = await ready();
	p.onunload();
	disk.set(FILE, fileWith({ recentPaths: ["late.md"] }));
	const before = ctl.reads;
	await p.onExternalSettingsChange();
	assert.equal(ctl.reads, before, "no read after unload");
	assert.deepEqual(p.settings.recentPaths, []);
}
{
	const g = gatedApp({ [FILE]: fileWith({ recentPaths: ["disk.md"] }) });
	const p = plugin(g.app);
	await p.onExternalSettingsChange();
	assert.equal(g.ctl.reads, 0, "the hook is ignored before the first load");
	// And while the first load sits in its retry wait.
	const g2 = gatedApp({ [FILE]: fileWith({ recentPaths: ["disk.md"] }) });
	g2.ctl.failReads = true;
	const q = plugin(g2.app);
	const loading = q.loadSettings();
	await tick();
	g2.ctl.failReads = false;
	const before = g2.ctl.reads;
	await q.onExternalSettingsChange();
	assert.equal(g2.ctl.reads, before, "the hook does not read while loadSettings is still retrying");
	await loading;
	assert.deepEqual(q.settings.recentPaths, ["disk.md"], "the load itself succeeded on its retry");
}

// X3-5: arrays and null are not settings.
{
	for (const text of ["[1,2]", "null"]) {
		const { p, disk } = await ready();
		p.settings.recentPaths = ["keep.md"];
		p.scheduleSave();
		disk.set(FILE, text);
		await p.onExternalSettingsChange();
		assert.deepEqual(p.settings.recentPaths, ["keep.md"], `${text} is rejected`);
		assert.notEqual(p.saveTimer, null, `${text} does not cancel the pending save`);
		cancelSave(p);
	}
}

// X3-5: saved-workflow commands follow the adopted file; the ripgrep command reaches the searcher.
{
	const { p, disk, removed } = await ready();
	const added = [];
	const rg = [];
	p.addCommand = (c) => void added.push(c.id);
	p.contentSearcher = { setRipgrepCommand: (c) => void rg.push(c), dispose() {} };
	p.refreshLicense = async () => {
		p.settings.isPro = true;
		return true;
	};
	p.settings.savedWorkflows = [{ ...wf("old"), exposeAsCommand: true }];
	disk.set(FILE, fileWith({ ripgrepCommand: "/opt/bin/rg", savedWorkflows: [{ ...wf("new"), exposeAsCommand: true }] }));
	await p.onExternalSettingsChange();
	assert.deepEqual(removed, ["vault-spotlight:custom-search-old"], "the old workflow's command is removed");
	assert.deepEqual(added, ["custom-search-new"], "the adopted workflow's command is registered");
	assert.deepEqual(rg, ["/opt/bin/rg"], "the ripgrep command is handed to the content searcher");
}
{
	// Free after adoption: the old command goes and none is registered.
	const { p, disk, removed } = await ready();
	const added = [];
	p.addCommand = (c) => void added.push(c.id);
	p.refreshLicense = async () => false;
	p.settings.savedWorkflows = [{ ...wf("old"), exposeAsCommand: true }];
	disk.set(FILE, fileWith({ savedWorkflows: [{ ...wf("new"), exposeAsCommand: true }] }));
	await p.onExternalSettingsChange();
	assert.deepEqual(removed, ["vault-spotlight:custom-search-old"]);
	assert.deepEqual(added, [], "no Pro command without Pro");
}
// X3-3a: a plugin disabled during the license check registers nothing.
{
	const { p, disk } = await ready();
	const added = [];
	const rg = [];
	p.addCommand = (c) => void added.push(c.id);
	p.contentSearcher = { setRipgrepCommand: (c) => void rg.push(c), dispose() {} };
	p.refreshLicense = async () => {
		p.settings.isPro = true;
		await tick();
		p.onunload();
		return true;
	};
	disk.set(FILE, fileWith({ savedWorkflows: [{ ...wf("new"), exposeAsCommand: true }] }));
	await p.onExternalSettingsChange();
	assert.deepEqual(added, [], "no command is registered on an unloaded plugin");
	assert.deepEqual(rg, [], "and the content searcher is left alone");
}
// The license is re-verified after adoption: isPro in a file without a key does not stick.
{
	const { p, disk } = await ready();
	disk.set(FILE, fileWith({ isPro: true, licenseKey: "" }));
	await p.onExternalSettingsChange();
	assert.equal(p.settings.isPro, false, "Pro status comes from the key, not from the file");
}

// X3-3e: renaming to "__proto__" drops the old frecency entry.
{
	const { p } = await ready();
	p.settings.fileFrecency = { "a.md": { count: 1, last: 1 } };
	p.renamePath("a.md", "__proto__");
	assert.ok(!Object.prototype.hasOwnProperty.call(p.settings.fileFrecency, "a.md"), "the old entry is gone");
	assert.equal(Object.getPrototypeOf(p.settings.fileFrecency), Object.prototype, "the map's prototype is untouched");
	cancelSave(p);
}

// X3-1 / X3-6: the real settings tab, created by the real onload.
{
	const g = gatedApp({});
	const p = plugin(g.app);
	let tab = null;
	p.addSettingTab = (t) => {
		tab = t;
	};
	await p.onload();
	assert.ok(tab, "onload registered a settings tab");
	assert.equal(p.settingsTab, tab, "the plugin keeps its own reference to the tab");
	assert.ok(
		Object.prototype.hasOwnProperty.call(Object.getPrototypeOf(tab), "update"),
		"the tab overrides update(), or Obsidian rebuilds it after every save of ours",
	);
	let draws = 0;
	tab.display = () => void draws++;
	tab.containerEl.ownerDocument.body.appendChild(tab.containerEl);
	assert.ok(tab.containerEl.isConnected);

	p.settings.recentPaths = ["x.md"];
	await p.saveSettings();
	await p.onExternalSettingsChange();
	assert.equal(draws, 0, "our own save coming back does not redraw the tab");

	g.disk.set(FILE, fileWith({ savedWorkflows: [wf("synced")] }));
	await p.onExternalSettingsChange();
	assert.ok(p.settings.savedWorkflows.some((w) => w.id === "synced"));
	assert.equal(draws, 1, "a real adoption redraws the open tab once");

	g.disk.set(FILE, fileWith({ recentPaths: [] }));
	await p.onExternalSettingsChange();
	assert.equal(draws, 1, "a refused fresh-install file does not redraw");
	assert.ok(p.settings.savedWorkflows.some((w) => w.id === "synced"), "and keeps this device's workflow");
	cancelSave(p);

	tab.containerEl.parentNode = null;
	g.disk.set(FILE, fileWith({ savedWorkflows: [wf("synced2")] }));
	await p.onExternalSettingsChange();
	assert.ok(p.settings.savedWorkflows.some((w) => w.id === "synced2"));
	assert.equal(draws, 1, "a tab that is not on screen is not redrawn");

	tab.containerEl.ownerDocument.body.appendChild(tab.containerEl);
	g.disk.set(FILE, '{"half');
	await p.onExternalSettingsChange();
	assert.equal(draws, 1, "an unreadable file does not redraw");

	// X3-6: an emptied escape field is refilled without a "clash" notice.
	p.settings.escapeChar = "!";
	tab.escapeInput = { value: "" };
	Notice.reset();
	tab.resyncTriggerFields("content", "Content search trigger");
	assert.equal(tab.escapeInput.value, "!", "the field shows the stored default");
	assert.deepEqual(Notice.messages, [], "nothing clashed, so nothing is announced");
	tab.escapeInput = { value: "?" };
	tab.resyncTriggerFields("content", "Content search trigger");
	assert.ok(Notice.messages.some((m) => m.includes('"Escape character" is now "!"')), "a real difference is still announced");

	p.onunload(); // also clears the retry the half-written file armed
}

uninstallWindow();
console.log("settings wiring tests passed");
