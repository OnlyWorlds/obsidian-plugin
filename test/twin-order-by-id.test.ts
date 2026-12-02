/**
 * The pull names same-name twins in id order (the Markdown profile, point 24; Skeld's ruling of 2026-12-02): the lowest id takes the plain
 * name, whatever order the world's list arrives in, and a note that already exists keeps its name against a newcomer with a lower id.
 * Run against the REAL DownloadWorldCommand note writer through an in-memory vault.
 */
import "./support/obsidian-shim"; // MUST stay first: routes `obsidian` to the mock
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeApp } from "./support/obsidian-mock";
import { DownloadWorldCommand } from "../Commands/DownloadWorldCommand";

const ELEMENTS = "OnlyWorlds/Worlds/W/Elements";
const LOW = "019a0000-0000-7000-8000-0000000000a1";
const HIGH = "019a0000-0000-7000-8000-0000000000a2";
const HOLDER = "019a0000-0000-7000-8000-0000000000a3";

async function world() {
	const { app, vault } = makeApp();
	await vault.seed("OnlyWorlds/Worlds/W/World.md", "# World Overview: W\n\n- **API Key:** ow_k_test\n");
	await vault.createFolder(ELEMENTS);
	return { dl: new DownloadWorldCommand(app, {}), vault };
}

const idIn = (text: string | null | undefined) => /^id: (\S+)/m.exec(text ?? "")?.[1];

test("★ a fresh pull gives the plain name to the lowest id, whichever the list names first", async () => {
	for (const order of [[LOW, HIGH], [HIGH, LOW]]) {
		const { dl, vault } = await world();
		await dl.generateElementNotes(ELEMENTS, { Character: [...order.map((id) => ({ id, name: "Kit" })), { id: HOLDER, name: "Holder", friends: order }] }, false);
		assert.equal(idIn(vault.contentAt(`${ELEMENTS}/Character/Kit.md`)), LOW, `list order ${order.map((o) => o.slice(-2))}`);
		assert.equal(idIn(vault.contentAt(`${ELEMENTS}/Character/Kit (1).md`)), HIGH);
		// each link names its own element's note, in the list's own order
		const holder = vault.contentAt(`${ELEMENTS}/Character/Holder.md`) ?? "";
		const links = [...holder.matchAll(/\[\[(Kit(?: \(1\))?)\]\]/g)].map((m) => m[1]);
		assert.deepEqual(links, order.map((id) => (id === LOW ? "Kit" : "Kit (1)")), holder);
	}
});

test("★ a note that exists keeps its name against a newcomer with a lower id", async () => {
	const { dl, vault } = await world();
	await dl.generateElementNotes(ELEMENTS, { Character: [{ id: HIGH, name: "Kit" }] }, false);
	assert.equal(idIn(vault.contentAt(`${ELEMENTS}/Character/Kit.md`)), HIGH);
	await dl.generateElementNotes(ELEMENTS, { Character: [{ id: LOW, name: "Kit" }, { id: HIGH, name: "Kit" }] }, false);
	assert.equal(idIn(vault.contentAt(`${ELEMENTS}/Character/Kit.md`)), HIGH, "the existing note was taken from its element");
	assert.equal(idIn(vault.contentAt(`${ELEMENTS}/Character/Kit (1).md`)), LOW);
});
