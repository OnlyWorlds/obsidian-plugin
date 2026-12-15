/**
 * Serial 161: a multi-link's order is part of its value (the standard's ruling; `fixtures/folder-reader/multi-link-order`, the case
 * file and its two folders the standard's bytes, sha256 prefix held below). A tool that decides whether a list changed compares it
 * place by place, and a writer that reads a list writes it back in the order it read.
 *
 * The plugin's side (#2954): a Save or an Upload sends a reorder alone; an untouched list is still not sent. The held-links record
 * keeps the order the note was pulled or saved with beside its sorted ids; an entry an older build wrote has no order, and its
 * field is compared as a set until the next pull or save records one.
 */
import "./support/obsidian-shim"; // MUST stay first: routes `obsidian` to the mock
import { test } from "node:test";
import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import type { App } from "obsidian";
import { makeApp, type MockVault } from "./support/obsidian-mock";
import { harnessSave } from "./support/save-harness";
import { harnessUpload } from "./support/upload-harness";
import { ImportFolderCommand } from "../Commands/ImportFolderCommand";
import { ExportFolderCommand } from "../Commands/ExportFolderCommand";
import { readElement } from "../vault/element-file";
import { diffPayload } from "../vault/element-transform";
import { entryToRecord, heldAt, withoutUnchangedLinks } from "../vault/held-links-core";
import { readHeldLinks } from "../vault/held-links";

// --- the standard's case file --------------------------------------------------------------------------------------------

const DIR = path.join(__dirname, "..", "..", "test", "fixtures", "folder-reader");
const CASES = "multi-link-order.cases.json";
const HASH = "46ad70d45e70";
const raw = fs.readFileSync(path.join(DIR, CASES));
assert.ok(crypto.createHash("sha256").update(raw).digest("hex").startsWith(HASH), "the case file is not the published bytes");
const cases = JSON.parse(raw.toString("utf8")) as {
	folders: { name: string; a: string; b: string; equal: boolean }[];
	bodies: { name: string; a: Record<string, unknown>; b: Record<string, unknown>; equal: boolean }[];
};
const REL = "elements/character/kassad--000000c1.json";

function filesUnder(dir: string, base = dir): string[] {
	return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? filesUnder(path.join(dir, e.name), base) : [path.relative(base, path.join(dir, e.name)).split(path.sep).join("/")]));
}

async function exportWorld(app: App, vault: MockVault, world: string): Promise<Record<string, string>> {
	const before = new Set(vault.files.keys());
	const cmd = new ExportFolderCommand(app) as unknown as { exportWorld(w: string, d: { kind: "vault" }): Promise<void> };
	await cmd.exportWorld(world, { kind: "vault" });
	const out: Record<string, string> = {};
	for (const [p, e] of vault.files) if (!before.has(p) && p.startsWith("OW-folder-export/")) out[p.split("/").slice(2).join("/")] = e.content;
	return out;
}

/** Import one of the case folders into a fresh vault; return Kassad's note, his read fields and the exported body. */
async function trip(folder: string) {
	const { app, vault } = makeApp();
	for (const rel of filesUnder(path.join(DIR, folder))) await vault.seed(`in/w/${rel}`, fs.readFileSync(path.join(DIR, folder, rel), "utf8"));
	await (new ImportFolderCommand(app) as unknown as { importFolder(dir: string): Promise<void> }).importFolder("in/w");
	const notePath = [...vault.files.keys()].find((p) => p.includes("/Elements/Character/"))!;
	const note = vault.contentAt(notePath) ?? "";
	const read = (await readElement(app, app.vault.getAbstractFileByPath(notePath) as never)) as { fields: Record<string, unknown> };
	const body = JSON.parse((await exportWorld(app, vault, "Hyperion"))[REL]) as Record<string, unknown>;
	return { note, fields: read.fields, body };
}

for (const row of cases.folders) {
	test(`serial 161, folders: ${row.name}`, async () => {
		assert.equal(row.equal, false);
		const a = await trip(row.a);
		const b = await trip(row.b);
		const [wa, wb] = [a.fields.traits, b.fields.traits] as string[][];
		assert.notDeepEqual(a.note, b.note, "the two folders make two notes: the order is kept in the note");
		assert.notDeepEqual(a.body.traits, b.body.traits, "the two exports differ in Kassad's traits");
		assert.deepEqual([...(a.body.traits as string[])].sort(), [...(b.body.traits as string[])].sort(), "the same three ids");
		assert.equal(wa.length, 3);
		assert.equal(wb.length, 3);
		// A writer that reads a folder and writes it back writes the list in the order it read it.
		const fileA = JSON.parse(fs.readFileSync(path.join(DIR, row.a, REL), "utf8")) as { traits: string[] };
		const fileB = JSON.parse(fs.readFileSync(path.join(DIR, row.b, REL), "utf8")) as { traits: string[] };
		assert.deepEqual(a.body.traits, fileA.traits);
		assert.deepEqual(b.body.traits, fileB.traits);
	});
}

for (const row of cases.bodies) {
	test(`serial 161, bodies: ${row.name}`, () => {
		const same = Object.keys(diffPayload(row.a, row.b)).length === 0;
		assert.equal(same, row.equal, "the plugin's compare says whether the two bodies are one value");
	});
}

// --- Save and Upload -----------------------------------------------------------------------------------------------------

const ANA = "019e0000-0000-7000-8000-0000000009a1";
const VEE = "019e0000-0000-7000-8000-0000000009a2";
const WEN = "019e0000-0000-7000-8000-0000000009a4";
const XAN = "019e0000-0000-7000-8000-0000000009a3";
const HELD = "~/.ow-held-links.json";
const HELD_PATH = "OnlyWorlds/Worlds/W/.ow-held-links.json";

const note = (id: string, name: string, links = "", description = `About ${name}.`) =>
	`---\nname: ${name}\nid: ${id}\n${links}---\n\n### Description\n\n${description}\n`;
const friends = (...names: string[]) => `friends:\n${names.map((n) => `  - "[[${n}]]"\n`).join("")}`;
const cast = { "Character/Vee.md": note(VEE, "Vee"), "Character/Wen.md": note(WEN, "Wen") };
const castOnServer = { [VEE]: { name: "Vee" }, [WEN]: { name: "Wen" } };
const ana = (list: string[], extra: Record<string, unknown> = {}) => ({ [ANA]: { id: ANA, name: "Ana", description: "About Ana.", friends: list, change_seq: 5, ...extra } });
const sortedOf = (ids: string[]) => [...ids].sort();
/** A record an older build wrote: the sorted ids, no order. */
const oldRecord = (seq: number, ids: string[]) => ({ [HELD]: JSON.stringify({ [ANA]: { seq, links: { friends: sortedOf(ids) } } }) });
/** A record this build writes. */
const newRecord = (seq: number, order: string[]) => ({ [HELD]: JSON.stringify({ [ANA]: { seq, links: { friends: sortedOf(order) }, order: { friends: order } } }) });
const save = (noteText: string, held: Record<string, string>, server: string[]) =>
	harnessSave({
		notes: { ...cast, "Character/Ana.md": noteText, ...held },
		save: "Character/Ana.md",
		seqs: { [ANA]: 5 },
		server: { ...castOnServer, ...ana(server) },
		answer: ana(server, { change_seq: 6 }),
	});

test("★ Save: a reorder alone is sent, in the order the note holds", async () => {
	const r = await save(note(ANA, "Ana", friends("Wen", "Vee")), newRecord(5, [VEE, WEN]), [VEE, WEN]);
	assert.equal(r.result.ok, true, r.notices.join(" | "));
	assert.equal(r.sent.length, 1, JSON.stringify(r.sent));
	assert.deepEqual(r.sent[0].friends, [WEN, VEE]);
	const entry = (await readHeldLinks(r.app, "W"))[ANA];
	assert.deepEqual(entry.order?.friends, [WEN, VEE], "the landed save records the new order");
	assert.deepEqual(entry.links.friends, sortedOf([VEE, WEN]));
});

test("★ Save: an untouched list is not sent, in the world's order (ordered record)", async () => {
	const r = await save(note(ANA, "Ana", friends("Wen", "Vee")), newRecord(5, [WEN, VEE]), [WEN, VEE]);
	assert.equal(r.result.ok, true, r.notices.join(" | "));
	assert.deepEqual(r.sent, [], JSON.stringify(r.sent));
});

test("★ Save: a record an older build wrote, the world holding the ids it names: the order is compared with the world's", async () => {
	const same = await save(note(ANA, "Ana", friends("Wen", "Vee")), oldRecord(5, [VEE, WEN]), [WEN, VEE]);
	assert.equal(same.result.ok, true, same.notices.join(" | "));
	assert.deepEqual(same.sent, [], "the note lists them as the world does: nothing to send");
	assert.deepEqual((await readHeldLinks(same.app, "W"))[ANA].order?.friends, [WEN, VEE], "the save records the order, so the next reorder is seen");
	// The cold read's blocker: a note an older build pulled, then reordered by the person, was held back as a set and recorded as if the world held its order.
	const moved = await save(note(ANA, "Ana", friends("Wen", "Vee")), oldRecord(5, [VEE, WEN]), [VEE, WEN]);
	assert.equal(moved.result.ok, true, moved.notices.join(" | "));
	assert.deepEqual(moved.sent[0]?.friends, [WEN, VEE], "the reorder reaches the world");
	assert.deepEqual((await readHeldLinks(moved.app, "W"))[ANA].order?.friends, [WEN, VEE]);
});

test("★ Save: a record an older build wrote, the world holding a link the note was never shown: held back as a set, and no order recorded", async () => {
	// Xan was hidden at the pull and is in view since (the world's number did not move): the reorder must not carry the shorter list over Xan.
	const r = await save(note(ANA, "Ana", friends("Wen", "Vee")), oldRecord(5, [VEE, WEN]), [VEE, XAN, WEN]);
	assert.equal(r.result.ok, true, r.notices.join(" | "));
	assert.deepEqual(r.sent, [], JSON.stringify(r.sent));
	const entry = (await readHeldLinks(r.app, "W"))[ANA];
	assert.deepEqual(entry.links.friends, sortedOf([VEE, WEN]));
	assert.equal(entry.order, undefined, "the note's order claims nothing about the world's: none recorded");
});

test("★ Save: a link left out as deleted, on an older entry the world has outgrown: the second hold-back records no order either", async () => {
	// Round two's find: the first hold-back sees Dee in the note's ids and holds nothing; with Dee left out the second one holds friends back as a set.
	const DEE = "019e0000-0000-7000-8000-0000000009a5";
	const r = await harnessSave({
		notes: { ...cast, "Character/Dee.md": note(DEE, "Dee"), "Character/Ana.md": note(ANA, "Ana", friends("Wen", "Vee", "Dee"), "About Ana, edited."), ...oldRecord(5, [VEE, WEN]) },
		save: "Character/Ana.md",
		seqs: { [ANA]: 5 },
		server: { ...castOnServer, ...ana([VEE, XAN, WEN]) },
		gone: [DEE],
		answer: ana([VEE, XAN, WEN], { description: "About Ana, edited.", change_seq: 6 }),
	});
	assert.equal(r.sent.length, 1, r.notices.join(" | "));
	assert.ok(!("friends" in r.sent[0]), JSON.stringify(r.sent[0]));
	const entry = (await readHeldLinks(r.app, "W"))[ANA];
	assert.deepEqual(entry.links.friends, sortedOf([VEE, WEN]));
	assert.equal(entry.order, undefined, "the reorder never went out: the note's order is not the world's");
});

test("the record file: an order beside no entry of its own (an inherited name) is dropped", async () => {
	const { app } = makeApp();
	await app.vault.adapter.write(HELD_PATH, JSON.stringify({ [ANA]: { seq: 5, links: {}, order: { toString: [] , constructor: [] } } }));
	const entry = (await readHeldLinks(app, "W"))[ANA];
	assert.equal(entry.order, undefined, JSON.stringify(entry));
});

test("the record file: an order that lists an id twice is kept (its ids, once each and sorted, are the entry's)", async () => {
	const { app } = makeApp();
	const kept = { [ANA]: { seq: 5, links: { friends: sortedOf([VEE, WEN]) }, order: { friends: [VEE, WEN, VEE] } } };
	await app.vault.adapter.write(HELD_PATH, JSON.stringify(kept));
	assert.deepEqual((await readHeldLinks(app, "W"))[ANA], kept[ANA]);
});

test("★ Save: another writer's reorder (the world moved on) is stale for an untouched list; the number is kept", async () => {
	const r = await harnessSave({
		notes: { ...cast, "Character/Ana.md": note(ANA, "Ana", friends("Vee", "Wen")), ...newRecord(5, [VEE, WEN]) },
		save: "Character/Ana.md",
		seqs: { [ANA]: 5 },
		server: { ...castOnServer, ...ana([WEN, VEE], { change_seq: 6 }) },
	});
	assert.equal(r.result.ok, false);
	assert.deepEqual(r.sent, []);
	assert.ok(r.notices.some((n) => n.includes("changed on onlyworlds.com since this note was pulled")), r.notices.join(" | "));
});

test("★ Save: a list that holds an id twice is compared place by place too", async () => {
	const r = await save(note(ANA, "Ana", friends("Vee", "Vee", "Wen")), newRecord(5, [VEE, WEN, VEE]), [VEE, WEN, VEE]);
	assert.equal(r.result.ok, true, r.notices.join(" | "));
	assert.equal(r.sent.length, 1, "the same ids with one moved place is a change");
});

test("★ Save: an edited list and a description edit alongside it are both sent; a held list stays out", async () => {
	const r = await save(note(ANA, "Ana", friends("Wen", "Vee"), "About Ana, edited."), newRecord(5, [WEN, VEE]), [WEN, VEE]);
	assert.equal(r.sent.length, 1);
	assert.equal(r.sent[0].description, "About Ana, edited.");
	assert.ok(!("friends" in r.sent[0]), JSON.stringify(r.sent[0]));
});

test("★ Save: with no record at the note's number, place by place against the world (no write-back over a held list is claimed)", async () => {
	const same = await save(note(ANA, "Ana", friends("Vee", "Wen")), {}, [VEE, WEN]);
	assert.deepEqual(same.sent, []);
	const other = await save(note(ANA, "Ana", friends("Wen", "Vee")), {}, [VEE, WEN]);
	assert.deepEqual(other.sent[0]?.friends, [WEN, VEE]);
});

test("★ Save: a record at another number is no record: the held order is not used", async () => {
	const r = await save(note(ANA, "Ana", friends("Wen", "Vee")), newRecord(4, [WEN, VEE]), [VEE, WEN]);
	assert.deepEqual(r.sent[0]?.friends, [WEN, VEE], "sent as before: place by place against the world");
});

test("★ Upload: a reorder alone is in the patch; an untouched list, ordered or from an older record, is not", async () => {
	const upsert = (id: string, name: string, seq: number) => ({ op: "upsert", type: "character", id, change_seq: seq, element: { id, name } });
	const r = await harnessUpload({
		notes: {
			...cast,
			"Character/Ana.md": note(ANA, "Ana", friends("Wen", "Vee")),
			"Character/Bo.md": note(XAN, "Bo", friends("Wen", "Vee")),
		},
		changes: [upsert(ANA, "Ana", 5), upsert(XAN, "Bo", 4), upsert(VEE, "Vee", 2), upsert(WEN, "Wen", 3)],
		seqs: { [ANA]: 5, [XAN]: 4, [VEE]: 2, [WEN]: 3 },
		heldLinks: {
			[ANA]: { seq: 5, links: { friends: sortedOf([VEE, WEN]) }, order: { friends: [VEE, WEN] } },
			[XAN]: { seq: 4, links: { friends: sortedOf([VEE, WEN]) } },
		},
		answerSeq: () => 9,
	});
	assert.deepEqual(r.patches[ANA]?.friends, [WEN, VEE], r.notices.join(" | "));
	assert.ok(!("friends" in (r.patches[XAN] ?? {})), "an old record: the set is held back");
	assert.deepEqual(r.heldRecord[ANA], { seq: 9, links: { friends: sortedOf([VEE, WEN]) }, order: { friends: [WEN, VEE] } });
});

// --- the pure layer and the record file ------------------------------------------------------------------------------------

test("withoutUnchangedLinks: a field with an order is held back only at that order; one without, as a set", () => {
	const view = { links: { friends: sortedOf([VEE, WEN]) }, order: { friends: [VEE, WEN] } };
	assert.deepEqual(withoutUnchangedLinks("character", { name: "A", friends: [VEE, WEN] }, view).heldBack, ["friends"]);
	assert.deepEqual(withoutUnchangedLinks("character", { name: "A", friends: [WEN, VEE] }, view).heldBack, [], "a reorder is the person's change");
	assert.deepEqual(withoutUnchangedLinks("character", { name: "A", friends: [WEN, VEE] }, { links: view.links, order: {} }).heldBack, ["friends"], "no order: a set");
	assert.deepEqual(withoutUnchangedLinks("character", { name: "A", friends: [{ id: VEE }, { id: WEN }] }, view).heldBack, ["friends"], "the server's stubs are read in their order");
});

test("entryToRecord: the order is kept beside the sorted ids; a field left out keeps its order only at the same number", () => {
	const first = entryToRecord("character", { name: "A", friends: [WEN, VEE] }, 6)!;
	assert.deepEqual(first, { seq: 6, links: { friends: sortedOf([VEE, WEN]) }, order: { friends: [WEN, VEE] } });
	assert.deepEqual(entryToRecord("character", { name: "A" }, 6, first), first, "same number: carried forward whole");
	assert.deepEqual(entryToRecord("character", { name: "A" }, 7, first), { seq: 7, links: {} }, "another number: none");
	assert.deepEqual(heldAt(first, 6)?.order, { friends: [WEN, VEE] });
});

test("the record file: an order that is not an ordering of its sorted ids is dropped, and the field compared as a set", async () => {
	const { app } = makeApp();
	const bad = { [ANA]: { seq: 5, links: { friends: sortedOf([VEE, WEN]) }, order: { friends: [VEE, XAN], rivals: [VEE] } } };
	await app.vault.adapter.write(HELD_PATH.replace("/.ow-held-links.json", "") + "/.ow-held-links.json", JSON.stringify(bad));
	const entry = (await readHeldLinks(app, "W"))[ANA];
	assert.equal(entry.order, undefined, JSON.stringify(entry));
	assert.deepEqual(entry.links, bad[ANA].links);
});
