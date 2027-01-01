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
assert.deepEqual(good, { kind: "ok", data: { isPro: true }, text: '{"isPro":true}' });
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

// Coalescing: 50 saves requested while one write is in flight become ONE more
// write, carrying the newest state.
{
	const seen = [];
	let release;
	const gate = new Promise((r) => (release = r));
	let first = true;
	const cw = new SerialWriter(async (d) => {
		seen.push(d);
		if (first) {
			first = false;
			await gate;
		}
	});
	let live = "s0";
	const started = cw.write(() => live);
	await new Promise((r) => setTimeout(r, 5)); // the first write is now in flight
	const joined = [];
	for (let i = 1; i <= 50; i++) {
		live = `s${i}`;
		joined.push(cw.write(() => live));
	}
	release();
	await Promise.all([started, ...joined]);
	assert.equal(seen.length, 2, "50 overlapping saves make exactly one more write");
	assert.equal(seen[1], "s50", "…which carries the newest state");
}

// A failing shared write rejects to every caller that joined it, and the next
// write still runs.
{
	const seen = [];
	let release;
	const gate = new Promise((r) => (release = r));
	let call = 0;
	const fw = new SerialWriter(async (d) => {
		call++;
		if (call === 1) await gate;
		if (call === 2) throw new Error("ENOSPC");
		seen.push(d);
	});
	const started = fw.write(() => "a");
	await new Promise((r) => setTimeout(r, 5));
	const joiners = [fw.write(() => "b"), fw.write(() => "c"), fw.write(() => "d")];
	const settled = Promise.allSettled(joiners);
	release();
	await started;
	const results = await settled;
	assert.ok(results.every((r) => r.status === "rejected" && /ENOSPC/.test(String(r.reason))), "every joiner sees the failure");
	await fw.write(() => "e");
	assert.equal(seen[seen.length - 1], "e", "a later write still runs after a shared failure");
}

// A parse failure with `retry` gets one more read: a file caught mid-write loads.
{
	const reads = ['{"a":', '{"a":1}'];
	const io = disk({});
	io.files.set(`${DIR}/data.json`, "");
	io.read = () => Promise.resolve(reads.shift());
	const waits = [];
	const out = await loadSettingsFile(io, DIR, 7, { wait: async (ms) => void waits.push(ms) });
	assert.deepEqual(out, { kind: "ok", data: { a: 1 }, text: '{"a":1}' }, "ok carries the text that parsed");
	assert.deepEqual(waits, [250], "waits the default delay once");
	assert.equal([...io.files.keys()].filter((k) => k.includes("unreadable")).length, 0, "no backup is written");
}
// Still broken on the second read: the LATEST text is backed up.
{
	const reads = ['{"a":', '{"a":1'];
	const io = disk({});
	io.files.set(`${DIR}/data.json`, "");
	io.read = () => Promise.resolve(reads.shift());
	const out = await loadSettingsFile(io, DIR, 7, { wait: async () => {}, delayMs: 1 });
	assert.equal(out.kind, "recovered");
	assert.equal(io.files.get(out.backupPath), '{"a":1', "the backup holds the second text");
}
// The second read throwing is "unreadable".
{
	let n = 0;
	const io = disk({});
	io.files.set(`${DIR}/data.json`, "");
	io.read = () => (n++ === 0 ? Promise.resolve("{") : Promise.reject(new Error("EBUSY")));
	const out = await loadSettingsFile(io, DIR, 7, { wait: async () => {} });
	assert.equal(out.kind, "unreadable");
}

// A missing file is ok with no data and no text.
{
	const out = await loadSettingsFile(disk({}), DIR, 1, { wait: async () => {} });
	assert.equal(out.kind, "ok");
	assert.equal(out.data, null);
	assert.ok(!("text" in out), "no text for a file that does not exist");
}
// A READ that throws once (a sync client or antivirus holding the file) is retried.
{
	let n = 0;
	const waits = [];
	const io = disk({});
	io.files.set(`${DIR}/data.json`, "");
	io.read = () => (n++ === 0 ? Promise.reject(new Error("EBUSY")) : Promise.resolve('{"a":1}'));
	const out = await loadSettingsFile(io, DIR, 7, { wait: async (ms) => void waits.push(ms) });
	assert.equal(out.kind, "ok");
	assert.equal(out.data.a, 1);
	assert.equal(out.text, '{"a":1}');
	assert.equal(n, 2, "read twice");
	assert.deepEqual(waits, [250], "waits the default delay between the reads");
}
// A first read failure then a half-written second read still gets the parse retry.
{
	const reads = [new Error("EBUSY"), '{"a":', '{"a":2}'];
	const io = disk({});
	io.files.set(`${DIR}/data.json`, "");
	io.read = () => {
		const next = reads.shift();
		return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
	};
	const out = await loadSettingsFile(io, DIR, 7, { wait: async () => {}, delayMs: 1 });
	assert.equal(out.kind, "ok");
	assert.equal(out.data.a, 2, "a successful second read goes through the parse retry too");
}
// Both reads throw: unreadable (and nothing is backed up).
{
	const io = disk({});
	io.files.set(`${DIR}/data.json`, "");
	io.read = () => Promise.reject(new Error("EBUSY"));
	const out = await loadSettingsFile(io, DIR, 7, { wait: async () => {} });
	assert.equal(out.kind, "unreadable");
	assert.equal([...io.files.keys()].filter((k) => k.includes("unreadable-")).length, 0);
}
// Without `retry` a read failure is final after one attempt.
{
	let n = 0;
	const io = disk({});
	io.files.set(`${DIR}/data.json`, "");
	io.read = () => {
		n++;
		return Promise.reject(new Error("EBUSY"));
	};
	const out = await loadSettingsFile(io, DIR, 7);
	assert.equal(out.kind, "unreadable");
	assert.equal(n, 1, "no second read without retry");
	assert.equal(out.error.message, "EBUSY", "the reported error is the read's own");
}
// exists() throwing is unreadable, with or without retry.
{
	const io = disk({});
	io.exists = () => Promise.reject(new Error("EIO"));
	assert.equal((await loadSettingsFile(io, DIR, 7, { wait: async () => {} })).kind, "unreadable");
}

console.log("settings-store tests passed");
