/**
 * A link to a note Obsidian has not indexed yet resolves from that note's bytes. Right after a Download, the notes it
 * wrote are on disk but not in the metadata cache, and the link resolver read the target's id from the cache only: the
 * folder export wrote a link field as null or [] and said nothing, Upload and Copy left the field out without a word,
 * Save left it out and named a link that was fine, and every one of them sent a tool's list of links (`x_allies`) as
 * `[[Name]]` text in place of its ids, which a Save or an Upload writes over the ids the world holds. Each test runs
 * the real command over an in-memory vault whose cache is frozen before the Download, so it knows none of the notes
 * the Download writes.
 */
import "./support/obsidian-shim"; // MUST stay first: routes `obsidian` to the mock
import "./support/bare-paths";
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { App } from "obsidian";
import { makeApp, __notices } from "./support/obsidian-mock";
import { DownloadWorldCommand } from "../Commands/DownloadWorldCommand";
import { ExportFolderCommand } from "../Commands/ExportFolderCommand";
import { ExportWorldCommand } from "../Commands/ExportWorldCommand";
import { CopyWorldCommand } from "../Commands/CopyWorldCommand";
import { SaveElementCommand } from "../Commands/SaveElementCommand";
import { WorldService } from "../Scripts/WorldService";

const W = "OnlyWorlds/Worlds/W";
const ELEMENTS = `${W}/Elements`;
const LOC = "019a0000-0000-7000-8000-0000000004a1";
const GELON = "019a0000-0000-7000-8000-0000000004a2";
const ANN = "019a0000-0000-7000-8000-0000000004a3";
const DATA = {
	Location: [{ id: LOC, name: "Syracuse" }],
	Character: [
		{ id: GELON, name: "Gelon", location: LOC, friends: [ANN], x_allies: [ANN, LOC] },
		{ id: ANN, name: "Ann" },
	],
};

/** A world downloaded while the cache is frozen: every note the Download writes is on disk and unknown to the cache. */
async function downloadedUnindexed() {
	const made = makeApp();
	const { app, vault, cache } = made;
	await vault.seed(`${W}/World.md`, "# World Overview: W\n\n- **API Key:** ow_k_test\n");
	await vault.createFolder(ELEMENTS);
	cache.freeze();
	await new DownloadWorldCommand(app, {}).generateElementNotes(ELEMENTS, DATA, false);
	const gelon = `${ELEMENTS}/Character/Gelon.md`;
	assert.match(vault.contentAt(gelon) ?? "", /location: "?\[\[Syracuse\]\]/, "the Download did not write the link: " + vault.contentAt(gelon));
	assert.equal(app.metadataCache.getFileCache(app.vault.getAbstractFileByPath(`${ELEMENTS}/Location/Syracuse.md`) as never), null, "the cache knows the new note");
	return made;
}

const filesUnder = (root: string, at = root): string[] =>
	fs.readdirSync(at, { withFileTypes: true }).flatMap((e) =>
		e.isDirectory() ? filesUnder(root, path.join(at, e.name)) : [path.join(at, e.name)]);

test("★ a folder export right after a Download writes each link as the note holds it, though the cache has not indexed the target", async () => {
	const { app } = await downloadedUnindexed();
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "ow-unindexed-"));
	try {
		const dest = path.join(root, "out");
		fs.mkdirSync(dest, { recursive: true });
		__notices.length = 0;
		await (new ExportFolderCommand(app as App) as any).exportWorld("W", { kind: "external", dir: dest });
		const els = filesUnder(dest).filter((f) => /[\\/]elements[\\/]/.test(f)).map((f) => JSON.parse(fs.readFileSync(f, "utf8")));
		const gelon = els.find((e) => e.id === GELON);
		assert.ok(gelon, "Gelon was not exported: " + JSON.stringify(els.map((e) => e.id)) + " " + __notices.join(" | "));
		assert.equal(gelon.location, LOC, "the link was written as " + JSON.stringify(gelon.location));
		assert.deepEqual(gelon.friends, [ANN], "the link list was written as " + JSON.stringify(gelon.friends));
		assert.deepEqual(gelon.x_allies, [ANN, LOC], "the tool's links were written as " + JSON.stringify(gelon.x_allies));
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("★ Upload right after a Download sends each link as the note holds it", async () => {
	const { app } = await downloadedUnindexed();
	const data = (await new ExportWorldCommand(app as App, {} as never, new WorldService(app as App)).collectWorldData("W")) as Record<string, Record<string, unknown>[]>;
	const gelon = (data.Character ?? []).find((e) => e.id === GELON);
	assert.ok(gelon, JSON.stringify(data.Character));
	assert.equal(gelon.location, LOC, "Upload left the field as " + JSON.stringify(gelon));
	assert.deepEqual(gelon.friends, [ANN], JSON.stringify(gelon));
	assert.deepEqual(gelon.x_allies, [ANN, LOC], "Upload would send the tool's links as " + JSON.stringify(gelon.x_allies));
});

test("★ Copy world right after a Download copies each link as the note holds it", async () => {
	const { app } = await downloadedUnindexed();
	const data = (await new CopyWorldCommand(app as App, {} as never, new WorldService(app as App)).collectWorldData(W)) as Record<string, Record<string, unknown>[]>;
	const gelon = (data.Character ?? []).find((e) => e.id === GELON);
	assert.ok(gelon, JSON.stringify(data.Character));
	assert.equal(gelon.location, LOC, "Copy left the field as " + JSON.stringify(gelon));
	assert.deepEqual(gelon.friends, [ANN], JSON.stringify(gelon));
	assert.deepEqual(gelon.x_allies, [ANN, LOC], "Copy kept the tool's links as " + JSON.stringify(gelon.x_allies));
});

test("★ Save right after a Download sends each link the note holds and names none of them", async () => {
	const { app } = await downloadedUnindexed();
	const sent: Record<string, unknown>[] = [];
	const client = {
		get: async (_t: string, id: string) => ({ id, name: id === GELON ? "Gelon" : "x" }),
		update: async (_t: string, _id: string, body: Record<string, unknown>) => {
			sent.push(body);
			return { id: GELON, name: "Gelon", ...body };
		},
		create: async () => ({}),
	};
	const plugin = { settings: { apiKey: "" }, buildV2Client: async () => client };
	__notices.length = 0;
	const file = app.vault.getAbstractFileByPath(`${ELEMENTS}/Character/Gelon.md`);
	await new SaveElementCommand(app as App, plugin as never).execute(file as never);
	assert.ok(!__notices.some((n) => /Not saved to those links/.test(n)), __notices.join(" | "));
	assert.equal(sent.length, 1, "nothing was sent: " + __notices.join(" | "));
	const body = sent[0];
	// The tool's key goes as the ids its links name, never as their text.
	assert.deepEqual(body.x_allies, [ANN, LOC], "Save sent the tool's links as " + JSON.stringify(body.x_allies));
	// A link field the note was pulled with may be left out as unchanged; any that travels carries the right id.
	if ("location" in body) assert.equal(body.location, LOC, JSON.stringify(body));
	if ("friends" in body) assert.deepEqual(body.friends, [ANN], JSON.stringify(body));
});

test("a link to a name no note holds is still left out, its field never shortened", async () => {
	const { app, vault } = await downloadedUnindexed();
	const gelon = `${ELEMENTS}/Character/Gelon.md`;
	await vault.modify(app.vault.getAbstractFileByPath(gelon) as never, (vault.contentAt(gelon) ?? "").replace('location: "[[Syracuse]]"', 'location: "[[Nowhere]]"'));
	const data = (await new ExportWorldCommand(app as App, {} as never, new WorldService(app as App)).collectWorldData("W")) as Record<string, Record<string, unknown>[]>;
	const el = (data.Character ?? []).find((e) => e.id === GELON);
	assert.ok(el && !("location" in el), JSON.stringify(el));
	assert.deepEqual(el?.friends, [ANN], JSON.stringify(el));
});

test("a note the cache knows is not read for its links: Upload reads each note once", async () => {
	const { app, vault, cache } = await downloadedUnindexed();
	cache.indexed = null; // Obsidian has caught up
	const reads: Record<string, number> = {};
	const orig = vault.read.bind(vault);
	(vault as unknown as { read: (f: { path: string }) => Promise<string> }).read = (f) => {
		reads[f.path] = (reads[f.path] ?? 0) + 1;
		return orig(f as never);
	};
	const data = (await new ExportWorldCommand(app as App, {} as never, new WorldService(app as App)).collectWorldData("W")) as Record<string, Record<string, unknown>[]>;
	const gelon = (data.Character ?? []).find((e) => e.id === GELON);
	assert.equal(gelon?.location, LOC, JSON.stringify(gelon));
	assert.deepEqual(Object.entries(reads).filter(([, n]) => n > 1), [], "notes read more than once: " + JSON.stringify(reads));
});

import { linkTargetsFromBytes } from "../vault/element-file";

test("★ a link typed without quotes names its target for the bytes read too, single or in a list, as the quoted form does", async () => {
	const { app } = await downloadedUnindexed();
	const gelon = `${ELEMENTS}/Character/Gelon.md`;
	const quoted = [...(await linkTargetsFromBytes(app as App, gelon, { location: "[[Syracuse]]" })).keys()];
	assert.deepEqual(quoted, [`${ELEMENTS}/Location/Syracuse.md`], "the control: the quoted form reads the unindexed note");
	for (const fm of [{ location: [["Syracuse"]] }, { friends: [[["Ann"]]], location: [["Syracuse"]] }, { x_allies: [[["Syracuse"]]] }]) {
		const keys = [...(await linkTargetsFromBytes(app as App, gelon, fm)).keys()];
		assert.ok(keys.includes(`${ELEMENTS}/Location/Syracuse.md`), `${JSON.stringify(fm)}: ${JSON.stringify(keys)}`);
	}
	const both = [...(await linkTargetsFromBytes(app as App, gelon, { friends: [[["Ann"]]] })).keys()];
	assert.deepEqual(both, [`${ELEMENTS}/Character/Ann.md`]);
});
