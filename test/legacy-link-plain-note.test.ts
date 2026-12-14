/**
 * An old span-layout note's link fields are read by name through the vault link resolver (buildVaultLinkResolver). It took
 * the front matter `id` of ANY note in the world's folder that also held a `name`, so a plain note of the person's own
 * (`id: note-42`, another plugin's id) went to the world as that id. A link goes back as an id only where the note it
 * names is an element note (elementNoteType), the rule the resolver of today's notes already keeps; the element notes it
 * found before (under Elements/ with any id the plugin wrote, or a moved note with its UUID in a type folder) still resolve.
 */
import "./support/obsidian-shim"; // MUST stay first: routes `obsidian` to the mock
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeApp } from "./support/obsidian-mock";
import { readElement } from "../vault/element-file";

const W = "OnlyWorlds/Worlds/Barovia";
const E = `${W}/Elements`;
const STRAHD = "019e5700-0000-7000-8000-0000000000d1";
const KOLYAN = "019e5700-0000-7000-8000-0000000000d3";
const ISMARK = "019e5700-0000-7000-8000-0000000000d4";
const KREZK = "019e5700-0000-7000-8000-0000000000d5";
const OLD_ID = "rahadin-7"; // an id an earlier writer put on a note under Elements/: the plugin's own, whatever its shape
const FIELD = (label: string, value: string, cls = "text-field", tip = "Text") => `- <span class="${cls}" data-tooltip="${tip}">${label}</span>: ${value}`;
const span = (id: string, name: string, friends: string, birthplace: string) =>
	[
		"## Base",
		FIELD("Id", id),
		FIELD("Name", name),
		FIELD("Friends", friends, "multi-link-field", "Multi Character"),
		FIELD("Birthplace", birthplace, "single-link-field", "Single Location"),
		"",
	].join("\n");
const fm = (id: string, name: string) => `---\nid: ${id}\nname: ${name}\n---\n\n### Description\n\n${name}.\n`;

async function readStrahd(friends: string, birthplace: string) {
	const { app, vault } = makeApp();
	await vault.seed(`${W}/World.md`, "# World Overview: Barovia\n\n- **Name:** Barovia\n");
	const strahd = await vault.seed(`${E}/Character/Strahd.md`, span(STRAHD, "Strahd", friends, birthplace));
	// Element notes: one under Elements/, one a person moved into a type folder outside it, one with an older id under Elements/.
	await vault.seed(`${E}/Character/Ismark.md`, fm(ISMARK, "Ismark"));
	await vault.seed(`${W}/Character/Kolyan.md`, fm(KOLYAN, "Kolyan"));
	await vault.seed(`${E}/Character/Rahadin.md`, fm(OLD_ID, "Rahadin"));
	await vault.seed(`${W}/Location/Krezk.md`, fm(KREZK, "Krezk"));
	// Plain notes of the person's own that hold an `id` and a `name`: in the world's folder, in a type-named folder outside
	// Elements/, and under Elements/ outside every type folder.
	await vault.seed(`${W}/Reading notes.md`, `---\nid: note-42\nname: Reading notes\n---\n\nBooks.\n`);
	await vault.seed(`${W}/Character/Sheet.md`, `---\nid: sheet-7\nname: Sheet\n---\n\nA character sheet.\n`);
	await vault.seed(`${E}/Loose.md`, `---\nid: 019e5700-0000-7000-8000-0000000000e9\nname: Loose\n---\n\nNo type, no type folder.\n`);
	const el = await readElement(app as never, strahd as never);
	assert.ok(el, "the old span note reads as an element");
	return { ...el.fields, unresolved: el.unresolvedLinks } as Record<string, unknown>;
}

test("★ an old span note's link to a plain note that holds an id and a name is no element's id", async () => {
	const fields = await readStrahd("[[Ismark]], [[Reading notes]], [[Sheet]], [[Loose]]", "[[Reading notes]]");
	assert.equal(fields.friends, undefined, "a field holding links to no element goes out at all: " + JSON.stringify(fields.friends));
	assert.equal(fields.birthplace, undefined, "a single link to a plain note goes out: " + JSON.stringify(fields.birthplace));
	assert.deepEqual(fields.unresolved, ["Reading notes", "Sheet", "Loose", "Reading notes"]);
});

test("the element notes it found before still resolve: under Elements/ with any id, and a moved note in a type folder outside it", async () => {
	const fields = await readStrahd("[[Ismark]], [[Kolyan]], [[Rahadin]]", "[[Krezk]]");
	assert.deepEqual(fields.friends, [ISMARK, KOLYAN, OLD_ID]);
	assert.equal(fields.birthplace, KREZK, "an element note outside Elements/, by its UUID and its type folder");
});

test("★ a link field an old span note cannot resolve in full is left out and named, never sent short or as a clear", async () => {
	// Ireena is another old span note: no front matter, so no link resolves to it here.
	const short = await readStrahd("[[Ismark]], [[Ireena]]", "[[Ireena]]");
	assert.equal(short.friends, undefined, "a shortened list clears the server's link: " + JSON.stringify(short.friends));
	assert.equal(short.birthplace, undefined, "a null clears the server's link: " + JSON.stringify(short.birthplace));
	assert.deepEqual(short.unresolved, ["Ireena", "Ireena"]);
	// Text that is no link at all is left out too, and named.
	const typed = await readStrahd("Ismark, Kolyan", "Krezk");
	assert.equal(typed.friends, undefined);
	assert.equal(typed.birthplace, undefined);
	assert.deepEqual(typed.unresolved, ["Ismark, Kolyan", "Krezk"]);
});

test("★ a single-link field holding a second link that resolves to nothing is left out, not sent as the first", async () => {
	const fields = await readStrahd("[[Ismark]]", "[[Krezk]], [[Nowhere]]");
	assert.equal(fields.birthplace, undefined, JSON.stringify(fields.birthplace));
	assert.deepEqual(fields.unresolved, ["Nowhere"]);
});

test("an emptied link field of an old span note still clears", async () => {
	for (const empty of ["", "None", "[[]]"]) {
		const fields = await readStrahd(empty, empty);
		assert.deepEqual(fields.friends, [], `friends for ${JSON.stringify(empty)}`);
		assert.equal(fields.birthplace, null, `birthplace for ${JSON.stringify(empty)}`);
		assert.deepEqual(fields.unresolved, []);
	}
});
