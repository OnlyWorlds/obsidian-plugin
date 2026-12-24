import "./support/obsidian-shim"; // MUST stay first: routes `obsidian` to the mock
import { test } from "node:test";
import assert from "node:assert/strict";
import { foldPlan } from "../vault/fold-empty";

const rows = ["name", "id", "supertype", "location", "family", "STR", "level"];

test("★ empty fields and the id fold, and the count is the empty fields", () => {
	const p = foldPlan(rows, { name: "Ines", id: "x", supertype: "pilot", location: "", family: [], STR: null, level: 0 });
	assert.deepEqual([...p.folded].sort(), ["family", "id", "location", "str"]);
	assert.equal(p.count, 3);
});

test("name never folds, filled or not; a row without a key never folds", () => {
	const p = foldPlan(["name", ""], { name: "" });
	assert.equal(p.folded.size, 0);
});

test("with nothing empty the id stays: there would be no line to show it", () => {
	const p = foldPlan(["name", "id", "supertype"], { name: "a", id: "x", supertype: "b" });
	assert.equal(p.folded.size, 0);
	assert.equal(p.count, 0);
});

test("★ two spellings of one key: it folds only when both are empty", () => {
	assert.equal(foldPlan(["Location", "location"], { Location: "[[Harbor]]", location: "" }).folded.size, 0);
	assert.equal(foldPlan(["Location", "location"], { Location: "", location: null }).count, 1);
});

test("no frontmatter read yet: nothing folds", () => {
	assert.equal(foldPlan(rows, undefined).folded.size, 0);
});
