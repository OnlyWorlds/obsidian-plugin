/**
 * Serial 158's null-extension-key case file (folder-reader fixtures, published by the standard; the ruling `extension-null-is-unset`: an extension key that
 * holds null says what the key left out says, unset, and a reader reads the two alike), replayed through this plugin's real Import
 * folder, a read of the note, and Export folder. The case file and its two folders are the standard's bytes (sha256 prefix held below).
 * Two rows beside them are the plugin's own: a line a person emptied by hand is still a clear, and a value a person kept is untouched.
 */
import "./support/obsidian-shim"; // MUST stay first: routes `obsidian` to the mock
import { test } from "node:test";
import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import type { App } from "obsidian";
import { makeApp, type MockVault } from "./support/obsidian-mock";
import { writeElementNote } from "../vault/element-file";
import { ImportFolderCommand } from "../Commands/ImportFolderCommand";
import { ExportFolderCommand } from "../Commands/ExportFolderCommand";
import { readElement } from "../vault/element-file";

const DIR = path.join(__dirname, "..", "..", "test", "fixtures", "folder-reader");
const CASES = "null-extension-key.cases.json";
const HASH = "f4cbc4e42c81";
const REL = "elements/character/kassad--000000c1.json";

const raw = fs.readFileSync(path.join(DIR, CASES));
assert.ok(crypto.createHash("sha256").update(raw).digest("hex").startsWith(HASH), "the case file is not the published bytes");
const cases = JSON.parse(raw.toString("utf8")) as { folders: { name: string; a: string; b: string; equal: boolean }[] };

async function exportWorld(app: App, vault: MockVault, world: string): Promise<Record<string, string>> {
	const before = new Set(vault.files.keys());
	const cmd = new ExportFolderCommand(app) as unknown as { exportWorld(w: string, d: { kind: "vault" }): Promise<void> };
	await cmd.exportWorld(world, { kind: "vault" });
	const out: Record<string, string> = {};
	for (const [p, e] of vault.files) if (!before.has(p) && p.startsWith("OW-folder-export/")) out[p.split("/").slice(2).join("/")] = e.content;
	return out;
}

/** Import one of the case folders into a fresh vault; return its note's text, its read fields, and the exported element body. */
async function trip(folder: string) {
	const { app, vault } = makeApp();
	await vault.seed("in/w/world.json", fs.readFileSync(path.join(DIR, folder, "world.json"), "utf8"));
	await vault.seed(`in/w/${REL}`, fs.readFileSync(path.join(DIR, folder, REL), "utf8"));
	await (new ImportFolderCommand(app) as unknown as { importFolder(dir: string): Promise<void> }).importFolder("in/w");
	const notePath = [...vault.files.keys()].find((p) => p.includes("/Elements/Character/"))!;
	const note = vault.contentAt(notePath) ?? "";
	const read = (await readElement(app, app.vault.getAbstractFileByPath(notePath) as never)) as { fields: Record<string, unknown> };
	const body = JSON.parse((await exportWorld(app, vault, "Hyperion"))[REL]) as Record<string, unknown>;
	return { note, fields: read.fields, body };
}

for (const row of cases.folders) {
	test(`serial 158, folders: ${row.name}`, async () => {
		const a = await trip(row.a);
		const b = await trip(row.b);
		assert.equal(row.equal, true);
		assert.deepEqual(a.note, b.note, "the two folders make the same note");
		assert.deepEqual(a.fields, b.fields, "a read of the two notes reads alike");
		assert.deepEqual(a.body, b.body, "the two exports are the same body");
		assert.ok(!/^x_mood:/m.test(a.note) && !/^x_properties:/m.test(a.note), "a null extension key makes no note line");
		assert.ok(!("x_mood" in a.fields) && !("x_properties" in a.fields), "a null extension key is not a field of the read");
	});
}

test("a line a person emptied by hand is still a clear (not a null the file carried)", async () => {
	const { app, vault } = makeApp();
	const W = "OnlyWorlds/Worlds/Hyperion";
	await vault.seed(`${W}/World.md`, "# World Overview: Hyperion\n");
	const notePath = `${W}/Elements/Character/Kassad.md`;
	await vault.seed(notePath, "---\nid: 0199b000-0000-7000-8000-0000000000c1\nname: Kassad\nx_mood:\n---\n\n## Description\n\nA soldier.\n");
	const read = (await readElement(app, app.vault.getAbstractFileByPath(notePath) as never)) as { fields: Record<string, unknown> };
	assert.ok("x_mood" in read.fields && read.fields.x_mood === null, "the emptied line reads as a present, null key: the clear");
});

test("a null extension key written over a note that holds a value takes the line away: the old value never goes back", async () => {
	const { app, vault } = makeApp();
	const W = "OnlyWorlds/Worlds/Hyperion";
	const id = "0199b000-0000-7000-8000-0000000000c2";
	await vault.seed(`${W}/World.md`, "# World Overview: Hyperion\n");
	const notePath = `${W}/Elements/Character/Kassad.md`;
	await vault.seed(notePath, `---\nid: ${id}\nname: Kassad\nx_mood: happy\nx_kept: mine\n---\n\n## Description\n\nA soldier.\n`);
	await writeElementNote(app as never, "Hyperion", "Character", id, { id, name: "Kassad", x_mood: null });
	const read = (await readElement(app, app.vault.getAbstractFileByPath(notePath) as never)) as { fields: Record<string, unknown> };
	assert.ok(!("x_mood" in read.fields), "the value the server cleared is still in the note: " + JSON.stringify(read.fields.x_mood));
	assert.equal(read.fields.x_kept, "mine", "a key the data does not name stays");
});
