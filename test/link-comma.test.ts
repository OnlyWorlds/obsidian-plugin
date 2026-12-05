/**
 * A wikilink to a note whose name holds a comma is one link (found by a round trip over a large world):
 * the link reader split every string on a comma, so `"[[Lindioi, the height of Gela]]"` read as `[[Lindioi` and
 * `the height of Gela]]`, neither of which is a wikilink, so both went to the platform as they were and a Save was
 * refused whole ("not a valid UUID"; seen in a real vault on 3.27.0).
 * A comma-joined list of ids (the span era's shape) still splits.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { frontmatterToPayloadFields, normalizeLinkValue } from "../vault/element-transform";

const LONG = "[[Lindioi, the height of Gela]]";
const A = "00000000-0000-7000-8000-0000000000a1";
const B = "00000000-0000-7000-8000-0000000000a2";

test("★ a wikilink whose name holds a comma is one link, single and multi", () => {
	assert.equal(normalizeLinkValue(LONG, "single_link"), LONG);
	assert.deepEqual(normalizeLinkValue(LONG, "multi_link"), [LONG]);
	assert.deepEqual(normalizeLinkValue([LONG, "[[Gela]]"], "multi_link"), [LONG, "[[Gela]]"]);
});

test("a comma-joined string of links splits between the links, never inside one", () => {
	assert.deepEqual(normalizeLinkValue(`[[Gela]], ${LONG}`, "multi_link"), ["[[Gela]]", LONG]);
	assert.deepEqual(normalizeLinkValue(`${LONG},[[Gela|the town]]`, "multi_link"), [LONG, "[[Gela|the town]]"]);
});

test("the span era's comma-joined ids still split", () => {
	assert.deepEqual(normalizeLinkValue(`${A}, ${B}`, "multi_link"), [A, B]);
	assert.equal(normalizeLinkValue(`${A}, ${B}`, "single_link"), A);
	assert.deepEqual(normalizeLinkValue("a,b", "multi_link"), ["a", "b"]);
});

test("★ the outbound fields carry the id of a comma-named note, not a left-out link", () => {
	const ids: Record<string, string> = { "Lindioi, the height of Gela": A, Gela: B };
	const opts = { resolveNameToId: (n: string) => ids[n] ?? null, omitFieldOnUnresolved: true };
	const single = frontmatterToPayloadFields({ name: "Eve", birthplace: LONG }, "character", opts);
	assert.equal(single.birthplace, A);
	const multi = frontmatterToPayloadFields({ name: "Eve", friends: [LONG, "[[Gela]]"] }, "character", opts);
	assert.deepEqual(multi.friends, [A, B]);
	const loc = frontmatterToPayloadFields({ name: "Cal", parent_location: LONG }, "location", opts);
	assert.equal(loc.parent_location, A);
});

test("an unresolved comma-named link leaves its field out and is reported by its whole name", () => {
	const unresolved: string[] = [];
	const out = frontmatterToPayloadFields({ name: "Eve", birthplace: LONG }, "character", { resolveNameToId: () => null, omitFieldOnUnresolved: true, unresolved });
	assert.ok(!("birthplace" in out));
	assert.deepEqual(unresolved, ["Lindioi, the height of Gela"]);
});

test("an alias that holds a comma stays inside its link", () => {
	assert.deepEqual(normalizeLinkValue("[[A|b, c]], [[B]]", "multi_link"), ["[[A|b, c]]", "[[B]]"]);
	assert.equal(normalizeLinkValue("[[A|b, c]]", "single_link"), "[[A|b, c]]");
});
