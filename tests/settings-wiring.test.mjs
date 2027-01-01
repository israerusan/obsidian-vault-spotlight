// The REAL plugin class's settings load/save (src/main.ts), not just the pure
// settingsStore module: a corrupt data.json is copied aside before defaults
// load, an unreadable one blocks every save for the session, and a failed save
// tells the user. Obsidian's loadData/saveData hide all three (the harness
// mock behaves like them), so switching main.ts back to them fails this test.
import assert from "assert";
import { pathToFileURL } from "node:url";
import { buildHarness } from "./harness/build.mjs";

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

uninstallWindow();
console.log("settings wiring tests passed");
