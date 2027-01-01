// WorkerIndex's scan queue (src/search/WorkerIndex.ts), against a fake Worker
// that answers each scan on demand: only one scan runs at a time, a waiting
// search whose caller moved on gets [] without a scan, searches without an
// isCurrent (the public API) all run, a stale search never starts the first
// scan after a cold build, and dispose() rejects what's waiting.
import assert from "assert";
import { pathToFileURL } from "node:url";
import { buildHarness } from "./harness/build.mjs";

const outfile = await buildHarness();
const h = await import(pathToFileURL(outfile).href);
const { WorkerIndex, installWindow, uninstallWindow } = h;
installWindow();

// A worker that records scans and answers them only when told to.
const scans = [];
class FakeWorker {
	constructor() {
		this.onmessage = null;
	}
	postMessage(msg) {
		if (msg.type === "search") scans.push(msg);
	}
	answer(msg) {
		this.onmessage({ data: { type: "results", id: msg.id, results: [{ path: `${msg.groups[0][0]}.md`, line: 1, snippet: "", score: 1 }] } });
	}
	terminate() {}
}
globalThis.Worker = FakeWorker;
globalThis.URL.createObjectURL = () => "blob:fake";
globalThis.URL.revokeObjectURL = () => {};

const app = { vault: { getMarkdownFiles: () => [], cachedRead: async () => "" } };
const tick = () => new Promise((r) => setTimeout(r, 0));

// One scan at a time; a waiting search that went stale is answered [] unscanned.
{
	scans.length = 0;
	const idx = WorkerIndex.create(app);
	const worker = idx.worker;
	// The modal's generation: each keystroke bumps it, retiring older searches.
	let gen = 1;
	const a = idx.search([["a"]], 10, [], () => gen === 1);
	await tick();
	gen = 2;
	const b = idx.search([["b"]], 10, [], () => gen === 2);
	await tick();
	gen = 3; // typed again while "b" waits: "b" is now stale
	const c = idx.search([["c"]], 10, [], () => gen === 3);
	await tick();
	assert.equal(scans.length, 1, "only one scan runs at a time");
	worker.answer(scans[0]);
	assert.deepEqual((await a).map((r) => r.path), ["a.md"], "the running scan still answers");
	await assert.rejects(b, /superseded/, "a waiting search that went stale is dropped (not a fake 'answer') …");
	assert.equal(scans.length, 2, "… without a scan; the current one runs next");
	assert.deepEqual(scans[1].groups, [["c"]]);
	worker.answer(scans[1]);
	assert.deepEqual((await c).map((r) => r.path), ["c.md"]);
	idx.dispose();
}

// Searches without isCurrent (the public API) all run, in order.
{
	scans.length = 0;
	const idx = WorkerIndex.create(app);
	const worker = idx.worker;
	const x = idx.search([["x"]], 10, []);
	const y = idx.search([["y"]], 10, []);
	await tick();
	worker.answer(scans[0]);
	await x;
	await tick();
	worker.answer(scans[1]);
	assert.deepEqual([(await x)[0].path, (await y)[0].path], ["x.md", "y.md"], "both API searches answered");
	idx.dispose();
}

// A search made stale while the cold build runs never starts its scan.
{
	scans.length = 0;
	let releaseRead;
	const slowApp = {
		vault: {
			getMarkdownFiles: () => [{ path: "n.md" }],
			cachedRead: () => new Promise((r) => (releaseRead = () => r("text"))),
		},
	};
	const idx = WorkerIndex.create(slowApp);
	let gen = 1;
	const a = idx.search([["a"]], 10, [], () => gen === 1);
	await tick();
	gen = 2;
	releaseRead();
	await assert.rejects(a, /superseded/, "stale after the build: dropped, no scan");
	assert.equal(scans.length, 0, "no scan was posted");
	idx.dispose();
}

// dispose() rejects the running and the waiting searches.
{
	scans.length = 0;
	const idx = WorkerIndex.create(app);
	const a = idx.search([["a"]], 10, []);
	await tick();
	const b = idx.search([["b"]], 10, []);
	await tick();
	idx.dispose();
	await assert.rejects(a, /disposed/);
	await assert.rejects(b, /disposed/);
	assert.equal(scans.length, 1, "the waiting search was not started on the dead worker");
}

// A worker error with nothing pending is remembered: the next search fails at
// once instead of posting to a dead worker and arming a timeout.
for (const handler of ["onerror", "onmessageerror"]) {
	scans.length = 0;
	const idx = WorkerIndex.create(app);
	const realSetTimeout = globalThis.window.setTimeout;
	let timersArmed = 0;
	globalThis.window.setTimeout = (...args) => {
		timersArmed++;
		return realSetTimeout(...args);
	};
	try {
		idx.worker[handler]({});
		const outcome = await Promise.race([
			idx.search([["a"]], 10, []).then(
				() => "resolved",
				(err) => err.message
			),
			new Promise((r) => setTimeout(() => r("still waiting"), 200)),
		]);
		assert.equal(outcome, "content index worker failed", `${handler} with nothing pending: the next search rejects immediately`);
		assert.equal(timersArmed, 0, `${handler}: no scan timeout was armed`);
		assert.equal(scans.length, 0, `${handler}: nothing was posted to the dead worker`);
	} finally {
		globalThis.window.setTimeout = realSetTimeout;
		idx.dispose();
	}
}

// After dispose() a search also fails at once.
{
	const idx = WorkerIndex.create(app);
	idx.dispose();
	await assert.rejects(idx.search([["a"]], 10, []), /worker failed/, "search on a disposed index rejects");
}

uninstallWindow();
console.log("worker queue tests passed");
