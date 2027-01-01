// data.json is read and written through the adapter (src/settingsStore.ts), so a
// corrupt file is never silently replaced with defaults and a failed save is seen.
import assert from "assert";
import { build } from "esbuild";

const res = await build({ entryPoints: ["src/settingsStore.ts"], bundle: true, write: false, format: "esm", platform: "node" });
const { loadSettingsFile, SerialWriter } = await import("data:text/javascript;base64," + Buffer.from(res.outputFiles[0].text).toString("base64"));

const DIR = ".obsidian/plugins/vault-spotlight";
const disk = (files, { readFails = false, writeFails = false } = {}) => ({
	files: new Map(Object.entries(files)),
	exists(p) {
		return Promise.resolve(this.files.has(p));
	},
	read(p) {
		return readFails ? Promise.reject(new Error("EBUSY")) : Promise.resolve(this.files.get(p));
	},
	write(p, d) {
		if (writeFails) return Promise.reject(new Error("ENOSPC"));
		this.files.set(p, d);
		return Promise.resolve();
	},
});

// Fresh install: no file is not an error.
assert.deepEqual(await loadSettingsFile(disk({}), DIR, 1), { kind: "ok", data: null });
// Valid settings load as-is.
const good = await loadSettingsFile(disk({ [`${DIR}/data.json`]: '{"isPro":true}' }), DIR, 1);
assert.deepEqual(good, { kind: "ok", data: { isPro: true } });
// Truncated: copied aside, byte for byte, before anything can overwrite it.
const trunc = disk({ [`${DIR}/data.json`]: '{"savedFilters": [{"id": "x' });
const rec = await loadSettingsFile(trunc, DIR, 42);
assert.equal(rec.kind, "recovered");
assert.equal(rec.backupPath, `${DIR}/data.unreadable-42.json`);
assert.equal(trunc.files.get(rec.backupPath), '{"savedFilters": [{"id": "x', "the copy is the original bytes");
// Cannot be read, or cannot be copied: the caller must hold writes.
const busy = disk({ [`${DIR}/data.json`]: "{}" }, { readFails: true });
assert.equal((await loadSettingsFile(busy, DIR, 1)).kind, "unreadable");
const full = disk({ [`${DIR}/data.json`]: "{not json" }, { writeFails: true });
assert.equal((await loadSettingsFile(full, DIR, 1)).kind, "unreadable", "no copy kept -> unreadable");

// SerialWriter: one write at a time, each writing the state at its turn.
let inFlight = 0;
let maxInFlight = 0;
const landed = [];
let slow = true;
const w = new SerialWriter(async (d) => {
	inFlight++;
	maxInFlight = Math.max(maxInFlight, inFlight);
	if (slow) {
		slow = false;
		await new Promise((r) => setTimeout(r, 20));
	}
	landed.push(d);
	inFlight--;
});
let state = "v1";
const a = w.write(() => state);
state = "v2";
const b = w.write(() => state);
await Promise.all([a, b]);
assert.equal(maxInFlight, 1, "never two writes at once");
assert.equal(landed[landed.length - 1], "v2", "the newest state lands last");

// A failed write rejects to its caller and does not block the next one.
let failNext = true;
const w2 = new SerialWriter((d) => {
	if (failNext) {
		failNext = false;
		return Promise.reject(new Error("ENOSPC"));
	}
	landed.push(d);
	return Promise.resolve();
});
await assert.rejects(w2.write(() => "x"), /ENOSPC/);
await w2.write(() => "after");
assert.equal(landed[landed.length - 1], "after", "the queue recovers after a failure");

console.log("settings-store tests passed");
