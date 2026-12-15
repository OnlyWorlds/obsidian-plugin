/**
 * An unquoted [[Name]] whose name YAML reads as another type, and one in a tool's own property (#3063, items 1 and 4).
 *
 * `[[1066]]`, `[[true]]`, `[[2024-01-01]]` and `[[Null]]` are notes named so; YAML reads each as a list of a list holding a number, a
 * boolean, a date or null. They were left out unnamed, and the null one read as "no link" and cleared the world's link. A link in a
 * key a tool owns (`x_rival: [[Strahd]]`) went to the server as the nested text over the id it held.
 */
import "./support/obsidian-shim"; // MUST stay first: routes `obsidian` to the mock
import { test } from "node:test";
import assert from "node:assert/strict";
import { frontmatterToPayloadFields } from "../vault/element-transform";

const ANA = "019e0000-0000-7000-8000-0000000009a1";
const YEAR = "019e0000-0000-7000-8000-0000000009a2";
const byName = (name: string): string | null => ({ Ana: ANA, "1066": YEAR, true: YEAR, "2024-01-01": YEAR, null: YEAR }[name] ?? null);
const read = (fm: Record<string, unknown>, unresolved: string[] = []) =>
	frontmatterToPayloadFields({ name: "Bob", ...fm }, "character", { resolveNameToId: byName, unresolved, omitFieldOnUnresolved: true });

test("★ an unquoted link whose name YAML reads as a number, a boolean, a date or null resolves like the quoted one", () => {
	for (const [typed, quoted] of [[1066, "[[1066]]"], [true, "[[true]]"], [new Date("2024-01-01T00:00:00Z"), "[[2024-01-01]]"], [null, "[[null]]"]] as const) {
		const a = read({ location: [[typed]] });
		const b = read({ location: quoted });
		assert.deepEqual(a, b, `${quoted}: ${JSON.stringify(a)} against ${JSON.stringify(b)}`);
		assert.equal(a.location, YEAR, quoted);
	}
	assert.deepEqual(read({ friends: [[[1066]], [["Ana"]]] }).friends, [YEAR, ANA], "inside a list too");
});

test("★ [[Null]] with no note of that name is named and left out, never read as no link (which clears the world's link)", () => {
	const unresolved: string[] = [];
	const out = frontmatterToPayloadFields({ name: "Bob", location: [[null]] }, "character", { resolveNameToId: (n) => (n === "Ana" ? ANA : null), unresolved, omitFieldOnUnresolved: true });
	assert.ok(!("location" in out), "a null went out and clears the link: " + JSON.stringify(out));
	assert.deepEqual(unresolved, ["null"]);
	assert.equal(read({ location: null }).location, null, "control: a link property left empty still clears, as before");
});

test("★ a link typed without quotes beside links in a list of your own (x_) resolves to the id; unresolved it goes as written, never as the link's text", () => {
	assert.deepEqual(read({ x_allies: ["[[Ana]]", [["Ana"]]] }).x_allies, [ANA, ANA], "the typed entry beside a quoted one is the link it is");
	const gap: string[] = [];
	const left = read({ x_allies: ["[[Ana]]", [["Zed"]]] }, gap);
	assert.ok(!("x_allies" in left), "a list with a gap is left out whole, as one written with quotes is: " + JSON.stringify(left.x_allies));
	assert.deepEqual(gap, ["Zed"], "and the gap is named");
	assert.equal(read({ x_rival: "[[Ana]]" }).x_rival, ANA, "control: the quoted form, as before");
});

test("★ a value a tool may hold is never rewritten: a lone [[\"Ana\"]] (the shape the pull writes), lists of names, numbers, null", () => {
	for (const v of [[["Ana"]], [["a", "b"]], ["a", "b"], [[1066]], [[null]], [[["Ana"]], ["Zed"]], 5, "plain"]) {
		assert.deepEqual(read({ x_tool: v }).x_tool, v, JSON.stringify(v));
	}
	assert.deepEqual(read({ x_mixed: ["[[Ana]]", [[1066]]] }).x_mixed, ["[[Ana]]", [[1066]]], "only a text name beside links is read as a link");
});

// --- the Link elements picker reads the field through linkEntries ------------------------------------------------------------

import { linkEntries } from "../vault/element-transform";

test("★ linkEntries: the picker's current links include an unquoted [[Name]], single or in a list, so adding another keeps it", () => {
	assert.deepEqual(linkEntries([["Ana"]]), ["[[Ana]]"]);
	assert.deepEqual(linkEntries([[["Ana"]], "[[Vee]]", [[1066]]]), ["[[Ana]]", "[[Vee]]", "[[1066]]"]);
	assert.deepEqual(linkEntries("[[Ana]]"), ["[[Ana]]"]);
	assert.deepEqual(linkEntries(["[[Ana]]", ANA]), ["[[Ana]]", ANA], "a bare id stays as it is");
	assert.deepEqual(linkEntries(null), []);
	assert.deepEqual(linkEntries(""), []);
	assert.deepEqual(linkEntries([]), []);
});
