/**
 * A link in a tool's key (`x_`, `atlas_`, `shadow_`) names no type, so the resolver answers for "any" type. Its fallback to
 * Obsidian's own resolution took the `id` property of ANY note, so a plain note of the person's that happens to hold an `id`
 * (`id: 42`, another plugin's id) went to the world as that id, and the text of the link was gone. A link goes back as an id only
 * where the note it names is an element note (elementNoteType); every other note's link stays as written, as before 3.13.0.
 */
import "./support/obsidian-shim"; // MUST stay first: routes `obsidian` to the mock
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeApp } from "./support/obsidian-mock";
import { buildWikilinkResolver } from "../vault/element-file";
import { frontmatterToPayloadFields } from "../vault/element-transform";

const W = "OnlyWorlds/Worlds/Barovia";
const KREZK = "019e5600-0000-7000-8000-0000000000c1";
const VALLAKI = "019e5600-0000-7000-8000-0000000000c2";
const ARGYN = "019e5600-0000-7000-8000-0000000000c3";
const PLAIN_ID = "note-42"; // a string: a bare `id: 42` is a number in YAML and the resolver never took it

const el = (id: string, name: string) => `---\nid: ${id}\nname: ${name}\n---\n\n## Description\n\nA place called ${name}.\n`;

async function vaultWith() {
	const { app, vault } = makeApp();
	await vault.seed(`${W}/World.md`, `# World Overview: Barovia\n\n- **Name:** Barovia\n- **API Key:** ow_k_test\n`);
	await vault.seed(`${W}/Elements/Location/Krezk.md`, el(KREZK, "Krezk"));
	await vault.seed(`${W}/Elements/Location/Vallaki.md`, el(VALLAKI, "Vallaki"));
	// An element note a person moved out of Elements/, into a type-named folder of the world: still an element's, by its UUID.
	await vault.seed(`${W}/Location/Argynvostholt.md`, el(ARGYN, "Argynvostholt"));
	// Plain notes of the person's own that hold an `id` property: in the world, beside it, and in no world at all.
	await vault.seed(`${W}/Reading notes.md`, `---\nid: ${PLAIN_ID}\ntags: [reading]\n---\n\nBooks.\n`);
	await vault.seed(`${W}/Elements/Reading in elements.md`, `---\nid: ${PLAIN_ID}\n---\n\nA stray note in the folder.\n`);
	await vault.seed(`Journal/Essay.md`, `---\nid: ${PLAIN_ID}\n---\n\nAn essay.\n`);
	await vault.seed(`Journal/Typed essay.md`, `---\nid: ${KREZK}\ntype: Location\n---\n\nA note outside every world that borrows an element's id and type.\n`);
	// Obsidian resolves a path-qualified link by its path; the mock matches basenames only, so this file adds the path.
	const cache = app.metadataCache as unknown as { getFirstLinkpathDest(p: string, s: string): unknown };
	const byBasename = cache.getFirstLinkpathDest.bind(cache);
	cache.getFirstLinkpathDest = (p: string, s: string) =>
		vault.getMarkdownFiles().find((f) => f.path.toLowerCase() === `${String(p).toLowerCase().replace(/\.md$/, "")}.md`) ?? byBasename(p, s);
	return { app, vault, resolve: buildWikilinkResolver(app as never, `${W}/Elements/Location/Krezk.md`) };
}

test("★ a link to a plain note that holds an id is no element's id, whatever the key names", async () => {
	const { resolve } = await vaultWith();
	assert.equal(resolve("Reading notes", "any"), null, "a plain note in the world, by its name");
	assert.equal(resolve(`${W}/Reading notes`, "any"), null, "the same, by its path");
	assert.equal(resolve("Essay", "any"), null, "a plain note outside every world");
	assert.equal(resolve("Journal/Essay", "any"), null, "the same, by its path");
	assert.equal(resolve("Typed essay", "any"), null, "outside every world a note is no element's, its type property or not");
});

test("the links that were right stay right: element notes in Elements/ or in a type folder, by name and by path", async () => {
	const { resolve } = await vaultWith();
	assert.equal(resolve("Vallaki", "any"), VALLAKI);
	assert.equal(resolve(`${W}/Elements/Location/Vallaki`, "any"), VALLAKI, "a path-qualified link goes through Obsidian's resolution and is checked there too");
	assert.equal(resolve("Argynvostholt", "any"), ARGYN, "an element note outside Elements/");
	assert.equal(resolve(`${W}/Location/Argynvostholt`, "any"), ARGYN);
	assert.equal(resolve("Vallaki", "location"), VALLAKI, "a typed link field is as before");
	assert.equal(resolve("Reading notes", "location"), null, "a typed link field never took a plain note");
});

test("through the payload: a key holding links to plain notes goes as text; beside an element link it is reported and left out", async () => {
	const { resolve } = await vaultWith();
	const unresolved: string[] = [];
	const out = frontmatterToPayloadFields(
		{
			id: KREZK, name: "Krezk",
			x_sources: "[[Reading notes]]",
			x_reading: ["[[Reading notes]]", "[[Essay]]"],
			x_places: ["[[Vallaki]]", "[[Argynvostholt]]"],
			atlas_capital: "[[Vallaki]]",
			x_mixed: ["[[Vallaki]]", "[[Reading notes]]"],
		},
		"location",
		{ resolveNameToId: resolve, unresolved, omitFieldOnUnresolved: true }
	);
	assert.equal(out.x_sources, "[[Reading notes]]", "the text stays");
	assert.deepEqual(out.x_reading, ["[[Reading notes]]", "[[Essay]]"]);
	assert.deepEqual(out.x_places, [VALLAKI, ARGYN]);
	assert.equal(out.atlas_capital, VALLAKI);
	assert.ok(!("x_mixed" in out), "an element link and a plain note's: a gap beside an element id, the key is left out and the server keeps its value");
	assert.deepEqual(unresolved, ["Reading notes"]);
});
