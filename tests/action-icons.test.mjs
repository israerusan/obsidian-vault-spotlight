import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { iconForAction } from "../src/core/actionIcons.mjs";

assert.equal(iconForAction("open"), "arrow-up-right");
assert.equal(iconForAction("copy-link"), "link");
assert.equal(iconForAction("batch-unstar"), "star-off");
assert.equal(iconForAction("run-capture"), "plus-circle");

assert.equal(iconForAction("open-base-kanban"), "layout-dashboard", "open-base-* ids share one icon");
assert.equal(iconForAction("open-base-"), "layout-dashboard");

assert.equal(iconForAction("no-such-action"), "bolt", "unknown ids fall back to bolt");
assert.equal(iconForAction("constructor"), "bolt", "prototype keys must not resolve");
assert.equal(iconForAction("__proto__"), "bolt");
assert.equal(iconForAction("toString"), "bolt");
assert.equal(iconForAction(undefined), "bolt");
assert.equal(iconForAction(null), "bolt");
assert.equal(iconForAction(42), "bolt");

// Every id the action builders emit must have its own icon, so a newly added action
// cannot silently fall back to the generic bolt.
const source = readFileSync(new URL("../src/spotlight/actionBuilders.ts", import.meta.url), "utf8");
const ids = new Set();
for (const match of source.matchAll(/\bid:\s*"([^"]+)"/g)) ids.add(match[1]);
for (const match of source.matchAll(/^\s*\["([a-z][a-z0-9-]*)",\s*"/gm)) ids.add(match[1]);
assert.ok(ids.size >= 25, `expected to find the builder ids, found ${ids.size}`);
for (const id of ids) {
	assert.notEqual(iconForAction(id), "bolt", `action id "${id}" has no dedicated icon`);
}

console.log("action-icons tests passed");
