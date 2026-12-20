/**
 * The three names an operating system writes into any folder a person opens or zips (`__MACOSX`, `.DS_Store`,
 * `Thumbs.db`) are never part of a world (folder format spec §4.7, OW-4): a reader ignores a path with a segment that
 * is exactly one of them, at any depth, `records/` included; a writer never emits one. The world-file door already
 * holds this (the SDK's reader drops them); these rows hold the folder import and Export as OnlyWorlds folder to it,
 * through the REAL commands on the in-memory vault, beside a record file that must still travel byte for byte.
 */
import "./support/obsidian-shim"; // MUST stay first: routes `obsidian` to the mock
import { test } from "node:test";
import assert from "node:assert/strict";
import type { App } from "obsidian";
import { makeApp, __modals, type MockVault } from "./support/obsidian-mock";
import { ImportFolderCommand } from "../Commands/ImportFolderCommand";
import { ExportFolderCommand } from "../Commands/ExportFolderCommand";
import { isOsJunkPath, recordsOption } from "../vault/records";
import { readRecordsTree } from "../vault/records-store";

const WORLD = { id: "0199b000-0000-7000-8000-0000000000aa", name: "Ledgerhold", format_version: "0.3.32" };
const CHAR = { id: "0199b000-0000-7000-8000-0000000000c1", type: "character", name: "Ireena" };
const LEDGER = new Uint8Array([0, 1, 2, 250, 251, 252]);
const enc = (s: string) => new TextEncoder().encode(s);

/** A world folder whose records/ carries the three names beside a real file, and look-alikes that are not them. */
async function seedFolder(vault: MockVault, dir: string): Promise<void> {
	await vault.seed(`${dir}/world.json`, JSON.stringify(WORLD, null, 2) + "\n");
	await vault.seed(`${dir}/elements/character/ireena--000000c1.json`, JSON.stringify(CHAR, null, 2) + "\n");
	await vault.seedBinary(`${dir}/records/lab/ledger.bin`, LEDGER);
	await vault.seedBinary(`${dir}/records/lab/Thumbs.db`, enc("thumbs"));
	await vault.seedBinary(`${dir}/records/lab/.DS_Store`, enc("finder"));
	await vault.seedBinary(`${dir}/records/__MACOSX/lab/._ledger.bin`, enc("resource fork"));
	await vault.seedBinary(`${dir}/records/Thumbs.db/inside.txt`, enc("a folder named Thumbs.db goes with what is under it"));
	// Compared as written, no folding: these are a producer's files and travel.
	await vault.seedBinary(`${dir}/records/lab/thumbs.db`, enc("lower case"));
	await vault.seedBinary(`${dir}/records/lab/.DS_Store.bak`, enc("a longer name"));
}

function importReport(): { records?: string | null } {
	const m = __modals.filter((x) => x.constructor.name === "ImportReportModal").pop() as unknown as { result: { records?: string | null } } | undefined;
	assert.ok(m, "no import report opened");
	return m.result;
}

/** Every path on the vault's disk under a prefix (notes, dot-files, binaries), relative to it. */
function under(vault: MockVault, prefix: string): string[] {
	return [...vault.files.keys(), ...vault.dotfiles.keys()].filter((p) => p.startsWith(prefix)).map((p) => p.slice(prefix.length)).sort();
}

const KEPT = ["records/lab/.DS_Store.bak", "records/lab/ledger.bin", "records/lab/thumbs.db"];

test("isOsJunkPath: a segment exactly one of the three names, at any depth; no folding, no prefix or suffix match", () => {
	for (const p of ["records/lab/Thumbs.db", "records/lab/.DS_Store", "records/__MACOSX/lab/._a", "records/Thumbs.db/x", "media/.DS_Store", "__MACOSX"]) {
		assert.equal(isOsJunkPath(p), true, p);
	}
	for (const p of ["records/lab/thumbs.db", "records/lab/.ds_store", "records/lab/.DS_Store.bak", "records/lab/x.DS_Store", "records/__macosx/a", "records/lab/ledger.bin", "records/RECORDS.json"]) {
		assert.equal(isOsJunkPath(p), false, p);
	}
});

test("★ the folder import leaves the three names out of records/ at any depth; the record and the look-alikes arrive byte for byte", async () => {
	const { app, vault } = makeApp();
	await seedFolder(vault, "in/ledgerhold");
	__modals.length = 0;
	await (new ImportFolderCommand(app as unknown as App) as unknown as { importFolder(d: string): Promise<void> }).importFolder("in/ledgerhold");
	const base = "OnlyWorlds/Worlds/Ledgerhold/";
	assert.deepEqual(under(vault, `${base}records/`).map((p) => `records/${p}`), KEPT);
	assert.deepEqual(await vault.bytesAt(`${base}records/lab/ledger.bin`), LEDGER);
	assert.equal(importReport().records, "3 record files kept in records/, byte for byte");
});

test("★ Export as OnlyWorlds folder never emits the three names, even from a vault an older import filled with them", async () => {
	const { app, vault } = makeApp();
	await seedFolder(vault, "in/ledgerhold");
	await (new ImportFolderCommand(app as unknown as App) as unknown as { importFolder(d: string): Promise<void> }).importFolder("in/ledgerhold");
	// What 3.35.0's folder import left in the vault: the names beside the record.
	const held = "OnlyWorlds/Worlds/Ledgerhold/records";
	await vault.seedBinary(`${held}/lab/Thumbs.db`, enc("thumbs"));
	await vault.seedBinary(`${held}/lab/.DS_Store`, enc("finder"));
	await vault.seedBinary(`${held}/__MACOSX/lab/._ledger.bin`, enc("resource fork"));
	const cmd = new ExportFolderCommand(app as unknown as App) as unknown as { exportWorld(w: string, d: { kind: "vault" }): Promise<void> };
	await cmd.exportWorld("Ledgerhold", { kind: "vault" });
	const out = [...vault.files.keys(), ...vault.dotfiles.keys()].filter((p) => p.startsWith("OW-folder-export/") && p.includes("/records/"));
	const rel = out.map((p) => p.slice(p.indexOf("/records/") + 1)).sort();
	assert.deepEqual(rel, KEPT);
	const ledger = out.find((p) => p.endsWith("/records/lab/ledger.bin"));
	assert.deepEqual(await vault.bytesAt(ledger as string), LEDGER);
});

test("the three names are skipped unread: a junk file the disk will not read (Windows holds Thumbs.db open) stops nothing", async () => {
	const { app, vault } = makeApp();
	await seedFolder(vault, "in/ledgerhold");
	const read = vault.adapter.readBinary;
	vault.adapter.readBinary = async (p: string) => {
		if (isOsJunkPath(p)) throw new Error(`EBUSY ${p}`);
		return read(p);
	};
	__modals.length = 0;
	await (new ImportFolderCommand(app as unknown as App) as unknown as { importFolder(d: string): Promise<void> }).importFolder("in/ledgerhold");
	assert.equal(importReport().records, "3 record files kept in records/, byte for byte");
	assert.deepEqual(await vault.bytesAt("OnlyWorlds/Worlds/Ledgerhold/records/lab/ledger.bin"), LEDGER);
});

test("an element file under a folder named like the three names is not an element (the world-file door's reader agrees)", async () => {
	const { app, vault } = makeApp();
	await seedFolder(vault, "in/ledgerhold");
	const ghost = { id: "0199b000-0000-7000-8000-0000000000c2", type: "character", name: "Ghost" };
	const shade = { id: "0199b000-0000-7000-8000-0000000000c3", type: "character", name: "Shade" };
	await vault.seed("in/ledgerhold/elements/Thumbs.db/character/ghost--000000c2.json", JSON.stringify(ghost) + "\n");
	await vault.seed("in/ledgerhold/elements/__MACOSX/character/shade--000000c3.json", JSON.stringify(shade) + "\n");
	await (new ImportFolderCommand(app as unknown as App) as unknown as { importFolder(d: string): Promise<void> }).importFolder("in/ledgerhold");
	const notes = under(vault, "OnlyWorlds/Worlds/Ledgerhold/Elements/");
	assert.deepEqual(notes, ["Character/Ireena.md"]);
});

test("a records/ holding nothing but the three names keeps no records/ and says nothing about records", async () => {
	const { app, vault } = makeApp();
	await vault.seed("in/macworld/world.json", JSON.stringify(WORLD, null, 2) + "\n");
	await vault.seed("in/macworld/elements/character/ireena--000000c1.json", JSON.stringify(CHAR, null, 2) + "\n");
	await vault.seedBinary("in/macworld/records/.DS_Store", enc("finder"));
	await vault.seedBinary("in/macworld/records/__MACOSX/lab/._a", enc("fork"));
	__modals.length = 0;
	await (new ImportFolderCommand(app as unknown as App) as unknown as { importFolder(d: string): Promise<void> }).importFolder("in/macworld");
	assert.equal(importReport().records ?? null, null);
	assert.deepEqual(under(vault, "OnlyWorlds/Worlds/Ledgerhold/records/"), []);
	assert.equal(await vault.adapter.exists("OnlyWorlds/Worlds/Ledgerhold/records"), false);
});

test("an unreadable RECORDS.json beside only __MACOSX asks no switch: __MACOSX is not a producer", async () => {
	const { app, vault } = makeApp();
	await vault.seedBinary("w/records/RECORDS.json", enc("{ not json"));
	await vault.seedBinary("w/records/__MACOSX/lab/._x", enc("fork"));
	const files = await readRecordsTree(app as unknown as App, "w/records", []);
	assert.deepEqual(files.map((f) => f.rel), ["records/RECORDS.json"]);
	assert.equal(recordsOption(files), null);
	// Its twin with a real producer beside it still asks.
	await vault.seedBinary("w/records/lab/x.bin", enc("x"));
	assert.deepEqual(recordsOption(await readRecordsTree(app as unknown as App, "w/records", [])), { kind: "unreadable" });
});

test("a world folder that sits under a vault folder named __MACOSX or Thumbs.db imports: only the path inside the world is judged", async () => {
	for (const dir of ["__MACOSX/ledgerhold", "Thumbs.db/ledgerhold"]) {
		const { app, vault } = makeApp();
		await seedFolder(vault, dir);
		__modals.length = 0;
		await (new ImportFolderCommand(app as unknown as App) as unknown as { importFolder(d: string): Promise<void> }).importFolder(dir);
		assert.deepEqual(under(vault, "OnlyWorlds/Worlds/Ledgerhold/Elements/"), ["Character/Ireena.md"], dir);
		assert.equal(importReport().records, "3 record files kept in records/, byte for byte", dir);
	}
});

test("a records/ holding only a link still names the link: an empty file list alone does not silence the report", async () => {
	const { app } = makeApp();
	__modals.length = 0;
	const cmd = new ImportFolderCommand(app as unknown as App) as unknown as { importFrom(s: unknown): Promise<void> };
	await cmd.importFrom({
		where: (rel: string) => `in/${rel}`,
		worldJson: async () => JSON.stringify(WORLD),
		elements: () => [{ rel: "elements/character/ireena--000000c1.json", read: async () => JSON.stringify(CHAR) }],
		hasRecords: async () => true,
		records: async () => ({ files: [], links: ["lab/link.txt"] }),
		leftOut: [],
	});
	assert.equal(importReport().records, "0 record files kept in records/, byte for byte; 1 link to other places on the disk left out (lab/link.txt)");
});
