/**
 * Export as OnlyWorlds folder reads each note once: its front matter and its sections come from the same bytes, never the
 * front matter from Obsidian's metadata cache and the sections from the disk. Right after a Download, before Obsidian has
 * indexed what it wrote, the cache still holds the note's old properties, and an export read that way wrote one element
 * from two copies of it.
 */
import "./support/obsidian-shim"; // MUST stay first: routes `obsidian` to the mock
import "./support/bare-paths";
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { makeApp } from "./support/obsidian-mock";
import { DownloadWorldCommand } from "../Commands/DownloadWorldCommand";
import { ExportFolderCommand } from "../Commands/ExportFolderCommand";

const W = "OnlyWorlds/Worlds/W";
const ELEMENTS = `${W}/Elements`;
const ID = "019a0000-0000-7000-8000-0000000003a1";

const filesUnder = (root: string, at = root): string[] =>
	fs.readdirSync(at, { withFileTypes: true }).flatMap((e) =>
		e.isDirectory() ? filesUnder(root, path.join(at, e.name)) : [path.join(at, e.name)]);

test("★ an export right after a Download writes the element as the note now holds it, properties and sections from one copy", async () => {
	const { app, vault, cache } = makeApp();
	await vault.seed(`${W}/World.md`, "# World Overview: W\n");
	await vault.createFolder(ELEMENTS);
	const dl = new DownloadWorldCommand(app, {});
	await dl.generateElementNotes(ELEMENTS, { Character: [{ id: ID, name: "Ireena", supertype: "noble", description: "A noble." }] }, false);
	// Obsidian indexed that copy; the next Download's write is not indexed yet when the export runs.
	cache.freeze();
	await dl.generateElementNotes(ELEMENTS, { Character: [{ id: ID, name: "Ireena", supertype: "priest", description: "A priest." }] }, false);
	const note = [...vault.files.keys()].find((p) => p.startsWith(`${ELEMENTS}/Character/`)) ?? "";
	assert.match(vault.contentAt(note) ?? "", /supertype: priest[\s\S]*A priest\./, "the second Download did not land: " + vault.contentAt(note));

	const root = fs.mkdtempSync(path.join(os.tmpdir(), "ow-one-read-"));
	try {
		const dest = path.join(root, "out");
		fs.mkdirSync(dest, { recursive: true });
		await (new ExportFolderCommand(app) as any).exportWorld("W", { kind: "external", dir: dest });
		const written = filesUnder(dest).filter((f) => /[\\/]elements[\\/]character[\\/]/.test(f));
		assert.equal(written.length, 1, written.join(", "));
		const el = JSON.parse(fs.readFileSync(written[0], "utf8"));
		assert.equal(el.description, "A priest.");
		assert.equal(el.supertype, "priest", "the properties came from the cache's older copy, the sections from the disk: " + JSON.stringify(el));
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});
