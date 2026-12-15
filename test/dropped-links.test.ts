/**
 * A link no note answers is named by every path that reads it (#3061).
 *
 * The read leaves a link field out when a `[[Name]]` in it resolves to no note (or to notes of several types). Save and Upload keep
 * the world's value; Export as folder wrote the field as the empty value (a folder upload then clears the world's link) and Copy
 * world copied it as nothing, both without a word. Both still write the note, since refusing it would break every link to it in
 * the folder (a cold read's finding), and now name each link once: the report's lines for the folder, one notice for the copy.
 * Upload, which sends nothing for the field, names it too.
 */
import "./support/obsidian-shim"; // MUST stay first: routes `obsidian` to the mock
import "./support/bare-paths";
import { test } from "node:test";
import assert from "node:assert/strict";
import type { App } from "obsidian";
import { makeApp, __modals, __notices, type MockVault } from "./support/obsidian-mock";
import { harnessUpload } from "./support/upload-harness";
import { ExportFolderCommand } from "../Commands/ExportFolderCommand";
import { CopyWorldCommand } from "../Commands/CopyWorldCommand";
import { WorldService } from "../Scripts/WorldService";
import { droppedLinksLine, droppedLinksOf, droppedLinksTrailer } from "../vault/element-file";

const IRE = "019e0000-0000-7000-8000-0000000007a1";
const VAL = "019e0000-0000-7000-8000-0000000007a2";
const BRAVE = "019e0000-0000-7000-8000-0000000007a3";
const ANA_C = "019e0000-0000-7000-8000-0000000007a4";
const ANA_L = "019e0000-0000-7000-8000-0000000007a5";
const STRAHD = "019e0000-0000-7000-8000-0000000007a9";

const note = (id: string, name: string, props = "") => `---\nname: ${name}\nid: ${id}\n${props}---\n\n### Description\n\nAbout ${name}.\n`;
const W = "OnlyWorlds/Worlds/W";
const EL = `${W}/Elements`;

async function seed(vault: MockVault, files: Record<string, string>) {
	await vault.seed(`${W}/World.md`, "# World Overview: W\n\n- **Name:** W\n");
	for (const [p, c] of Object.entries(files)) await vault.seed(`${EL}/${p}`, c);
}
const reportLines = () => (__modals.at(-1) as unknown as { linkLines?: string[] })?.linkLines ?? [];

async function exportOf(files: Record<string, string>) {
	const { app, vault } = makeApp();
	await seed(vault, files);
	const before = new Set(vault.files.keys());
	__modals.length = 0;
	await (new ExportFolderCommand(app) as unknown as { exportWorld(world: string, dest: { kind: "vault" }): Promise<void> }).exportWorld("W", { kind: "vault" });
	const out = [...vault.files.keys()].filter((p) => !before.has(p) && p.startsWith("OW-folder-export/"));
	const json = (type: string, id: string): Record<string, unknown> | null => {
		const key = out.find((p) => p.includes(`/elements/${type}/`) && p.endsWith(".json") && vault.files.get(p)!.content.includes(`"id": "${id}"`));
		return key ? JSON.parse(vault.files.get(key)!.content) : null;
	};
	return { out, json, lines: reportLines() };
}
async function copyOf(files: Record<string, string>) {
	const { app, vault } = makeApp();
	await seed(vault, files);
	__notices.length = 0;
	const data = ((await new CopyWorldCommand(app as App, {} as never, new WorldService(app as App)).collectWorldData(W)) ?? {}) as Record<string, Record<string, unknown>[]>;
	return { characters: data.Character ?? [], notices: [...__notices] };
}

const base = { "Location/Vallaki.md": note(VAL, "Vallaki"), "Trait/Brave.md": note(BRAVE, "Brave") };
const ireena = (props: string) => ({ ...base, "Character/Ireena.md": note(IRE, "Ireena", props) });
const named = (lines: string[]) => lines.length > 0;

// --- the pure layer ----------------------------------------------------------------------------------------------------

test("droppedLinksOf and its sentences: each link named once, a typeless target left to its own sentence, no loss is null", () => {
	assert.equal(droppedLinksOf({ unresolvedLinks: [], ambiguousLinks: [] }), null);
	assert.equal(droppedLinksOf({ unresolvedLinks: [], ambiguousLinks: ["its target"], typelessLinks: [{ note: "Here", target: "its target" }] }), null, "a typeless target is refused by its own sentence");
	const d = droppedLinksOf({ unresolvedLinks: ["A", "B", "A"], ambiguousLinks: ["Ana"] })!;
	assert.deepEqual(d, { unresolved: ["A", "B"], several: ["Ana"] });
	assert.equal(droppedLinksLine('Character "Ireena"', d), 'Character "Ireena": A, B match no element note of this world; Ana matches element notes of more than one type; the field holding them is left out whole.');
	assert.equal(droppedLinksLine('Character "Ireena"', { unresolved: ["Nowhere"], several: [] }), 'Character "Ireena": Nowhere matches no element note of this world; the field holding it is left out whole.');
	assert.match(droppedLinksLine('Character "Ireena"', d, true), /old layout.*run Migrate world first\.$/);
	assert.match(droppedLinksTrailer("export"), /^These notes are still written, without those fields\..*then export again\. Uploading the folder can clear those fields on onlyworlds\.com\.$/);
	assert.match(droppedLinksTrailer("copy"), /^These notes are still copied, without those fields\..*then copy again\.$/);
	assert.doesNotMatch(droppedLinksTrailer("copy"), /Uploading/);
});

// --- Export as folder --------------------------------------------------------------------------------------------------

test("★ Export as folder: a link to a note that is not there is named in the report, and the note is written with its other links", async () => {
	const r = await exportOf(ireena('birthplace: "[[Nowhere]]"\ntraits:\n  - "[[Brave]]"\n'));
	const ire = r.json("character", IRE);
	assert.ok(ire, "the note was not written: " + JSON.stringify(r.out));
	assert.ok(!ire!.birthplace, "the empty value is what the folder holds: " + JSON.stringify(ire));
	assert.deepEqual(ire!.traits, [BRAVE]);
	assert.deepEqual(r.lines, ['Character "Ireena": Nowhere matches no element note of this world; the field holding it is left out whole.']);
});

test("★ Export as folder: one missing name in a list loses the whole list, and the line says the field, not the link", async () => {
	const r = await exportOf(ireena('traits:\n  - "[[Brave]]"\n  - "[[Gone]]"\n'));
	const ire = r.json("character", IRE);
	assert.ok(ire, JSON.stringify(r.out));
	assert.deepEqual(ire!.traits, [], "the list that resolved is not written when one name fails: " + JSON.stringify(ire!.traits));
	assert.equal(r.lines.length, 1);
	assert.match(r.lines[0], /Gone matches no element note of this world; the field holding it is left out whole\.$/);
});

test("★ Export as folder: a name that matches notes of two types (an extension key's link) is named, and the note is written", async () => {
	const r = await exportOf({
		"Character/Ana.md": note(ANA_C, "Ana"),
		"Location/Ana.md": note(ANA_L, "Ana"),
		"Character/Ireena.md": note(IRE, "Ireena", 'x_ally: "[[Ana]]"\n'),
	});
	assert.ok(r.json("character", IRE), JSON.stringify(r.out));
	assert.ok(r.lines.some((l) => /Ana matches element notes of more than one type/.test(l)), r.lines.join(" | "));
});

test("★ Export as folder: a note losing a link is still written, a note linking to it keeps its target, and the report counts it", async () => {
	const r = await exportOf({
		...ireena('birthplace: "[[Nowhere]]"\n'),
		"Location/Vallaki.md": note(VAL, "Vallaki", 'x_ally: "[[Ireena]]"\n'),
	});
	assert.ok(r.json("character", IRE), JSON.stringify(r.out));
	const val = r.json("location", VAL);
	assert.ok(val && JSON.stringify(val).includes(IRE), "Vallaki's link to the note lost its target: " + JSON.stringify(val));
	assert.equal(r.lines.length, 1, r.lines.join(" | "));
});

test("★ Export as folder: a Pin whose target is missing says the field is left out whole (its type goes with it)", async () => {
	const r = await exportOf({
		"Map/Old map.md": note("019e0000-0000-7000-8000-0000000007c1", "Old map"),
		"Pin/Here.md": `---\nname: Here\nid: 019e0000-0000-7000-8000-0000000007c2\nmap: "[[Old map]]"\nelement_id: "[[Nobody]]"\n---\n\n### Element type\n\ncharacter\n`,
	});
	assert.equal(r.lines.length, 1, r.lines.join(" | "));
	assert.match(r.lines[0], /^Pin "Here": Nobody matches no element note of this world; the field holding it is left out whole\.$/);
});

test("★ Export as folder: a note refused later (an id held twice) is not named, and a known-of stub names nothing", async () => {
	const dup = await exportOf({
		...base,
		"Character/Ireena.md": note(IRE, "Ireena", 'birthplace: "[[Nowhere]]"\n'),
		"Character/Twin.md": note(IRE, "Twin"),
	});
	assert.equal(dup.json("character", IRE), null, "both notes holding one id are refused: " + JSON.stringify(dup.out));
	assert.deepEqual(dup.lines, [], "a note that is not written is named as written: " + dup.lines.join(" | "));
	const stub = await exportOf({ ...base, "Character/Ireena.md": note(IRE, "Ireena", 'known_of: true\nbirthplace: "[[Nowhere]]"\n') });
	assert.deepEqual(stub.lines, [], "a stub's missing fields are unknown, never written empty: " + stub.lines.join(" | "));
});

test("★ Export as folder: control, every link resolving writes the note whole and the report names no link", async () => {
	const r = await exportOf(ireena('birthplace: "[[Vallaki]]"\ntraits:\n  - "[[Brave]]"\n'));
	assert.equal(r.json("character", IRE)?.birthplace, VAL);
	assert.ok(!named(r.lines), r.lines.join(" | "));
});

test("★ Export as folder: a link only to ordinary notes is the value as it came, named nowhere; beside an element it is named", async () => {
	const plain = await exportOf({ ...ireena('x_sources: "[[Reading notes]]"\n'), "Reading notes.md": "Some reading.\n" });
	assert.ok(plain.json("character", IRE), JSON.stringify(plain.out));
	assert.ok(!named(plain.lines), plain.lines.join(" | "));
	const mixed = await exportOf({ ...ireena('x_sources:\n  - "[[Brave]]"\n  - "[[Reading notes]]"\n'), "Reading notes.md": "Some reading.\n" });
	assert.ok(mixed.lines.some((l) => /Reading notes matches no element note/.test(l)), mixed.lines.join(" | "));
});

// --- Copy world --------------------------------------------------------------------------------------------------------

test("★ Copy world: a link to a note that is not there is named in one notice for the sweep, and the notes are copied", async () => {
	const r = await copyOf({
		...ireena('birthplace: "[[Nowhere]]"\n'),
		"Character/Strahd.md": note(STRAHD, "Strahd", 'traits:\n  - "[[Brave]]"\n  - "[[Gone]]"\n'),
	});
	assert.equal(r.characters.length, 2, JSON.stringify(r.characters));
	const said = r.notices.filter((n) => /still copied, without those fields/.test(n));
	assert.equal(said.length, 1, "one notice for the sweep, not one per note: " + r.notices.join(" | "));
	assert.match(said[0], /Character "Ireena": Nowhere matches no element note of this world; the field holding it is left out whole\./);
	assert.match(said[0], /Character "Strahd": Gone matches no element note of this world; the field holding it is left out whole\./);
	assert.match(said[0], /then copy again\.$/);
	assert.equal(r.characters.find((c) => c.id === STRAHD)?.traits, undefined, "the whole list is left out of the copy");
});

test("★ Copy world: a note refused for another reason is not also named as copied", async () => {
	const r = await copyOf({ ...ireena('birthplace: "[[Nowhere]]"\nmood: tense\nx_properties:\n  mood: calm\n') });
	assert.equal(r.characters.length, 0, JSON.stringify(r.characters));
	assert.ok(r.notices.some((n) => /not copied/.test(n)), r.notices.join(" | "));
	assert.ok(!r.notices.some((n) => /still copied/.test(n)), "a refused note was named as copied: " + r.notices.join(" | "));
});

test("★ Copy world: control, every link resolving copies the note whole and no notice names a link", async () => {
	const r = await copyOf(ireena('birthplace: "[[Vallaki]]"\ntraits:\n  - "[[Brave]]"\n'));
	assert.equal(r.characters.length, 1);
	assert.equal(r.characters[0].birthplace, VAL);
	assert.ok(!r.notices.some((n) => /still copied/.test(n)), r.notices.join(" | "));
});

// --- Upload ------------------------------------------------------------------------------------------------------------

test("★ Upload: a link no note answers sends nothing for the field and the summary names it", async () => {
	const r = await harnessUpload({
		notes: { ...base, "Character/Ireena.md": note(IRE, "Ireena", 'birthplace: "[[Nowhere]]"\n').replace("About Ireena.", "Edited.") },
		changes: [
			{ op: "upsert", type: "location", id: VAL, change_seq: 1, element: { id: VAL, name: "Vallaki" } },
			{ op: "upsert", type: "trait", id: BRAVE, change_seq: 1, element: { id: BRAVE, name: "Brave" } },
			{ op: "upsert", type: "character", id: IRE, change_seq: 5, element: { id: IRE, name: "Ireena", description: "Old.", birthplace: VAL, change_seq: 5 } },
		],
		seqs: { [IRE]: 5 },
		answerSeq: () => 9,
	});
	assert.ok(r.patches[IRE], "Ireena was not sent at all: " + r.notices.join(" | "));
	assert.ok(!("birthplace" in r.patches[IRE]), JSON.stringify(r.patches[IRE]));
	assert.ok(r.notices.some((n) => /Not sent, because they match no element note of this world: Character "Ireena": Nowhere\./.test(n)), r.notices.join(" | "));
});
