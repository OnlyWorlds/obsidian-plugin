/**
 * The world's own world.json, written at every Download and by no other command (the Markdown profile, point 10, ruled
 * 2026-12-02), and the Import folder picker passing over a world the vault already carries. A real DownloadWorldCommand on
 * an in-memory vault and a stubbed keel; the import-onto-its-own-world case is the run written down in the last test.
 */
import "./support/obsidian-shim"; // MUST stay first: routes `obsidian` to the mock
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeApp, setRequestUrl, __notices, type MockVault } from "./support/obsidian-mock";
import type { App, TFile } from "obsidian";
import { DownloadWorldCommand } from "../Commands/DownloadWorldCommand";
import { ImportFolderCommand, isFolderElementFile } from "../Commands/ImportFolderCommand";

const WID = "019e0000-0000-7000-8000-0000000000ee";
const VALLAKI = "019e0000-0000-7000-8000-0000000000a1";
const FOLDER = "OnlyWorlds/Worlds/Barovia";

type World = Record<string, unknown>;

async function download(app: App, world: World, manifest: unknown = { id: "onlyworlds", version: "9.9.9" }) {
	const plugin = { settings: { syncCursors: {} as Record<string, unknown>, deletedOnServer: {} as Record<string, string[]> }, saveSettings: async () => {} };
	setRequestUrl((r) => {
		const path = new URL(r.url).pathname.replace(/^\/api\/v2/, "").replace(/\/$/, "");
		if (path === "/world") return { status: 200, json: world };
		if (path === "/changes") return { status: 200, json: { cursor: "c9", has_more: false, head: 9, changes: [{ op: "upsert", type: "location", id: VALLAKI, change_seq: 1, updated_at: "x", element: { id: VALLAKI, name: "Vallaki" } }] } };
		return { status: 404, json: {} };
	});
	await new DownloadWorldCommand(app, manifest, plugin as never).downloadWithKey("ow_k_test", "1234");
}

/** world.json as written: through the vault index when it is indexed, else the adapter's own files. */
const worldJsonText = (vault: MockVault): string =>
	vault.contentAt(`${FOLDER}/world.json`) ?? (vault as unknown as { dotfiles: Map<string, string> }).dotfiles.get(`${FOLDER}/world.json`) ?? "";
const worldJson = (vault: MockVault): Record<string, unknown> => JSON.parse(worldJsonText(vault) || "null") as Record<string, unknown>;

test("★ a Download leaves a world.json: the server's world body, the server's id, a source and the producer line", async () => {
	const { app, vault } = makeApp();
	await download(app, { id: WID, name: "Barovia", description: "Mist.", origin: "https://example.test/o", time_range_current: 3 });
	const j = worldJson(vault);
	assert.equal(j.id, WID);
	assert.equal(j.name, "Barovia");
	assert.equal(j.description, "Mist.");
	assert.equal(j.time_current, 3);
	assert.equal(j.origin, "https://example.test/o");
	assert.equal((j.source as { world: string }).world, WID);
	assert.deepEqual(j.producer, { tool: "onlyworlds", version: "9.9.9", input: "obsidian-vault" });
	assert.ok(typeof j.format_version === "string");
});

test("★ the world.json holds no api block and no key, whatever the server's body carried", async () => {
	const { app, vault } = makeApp();
	await download(app, { id: WID, name: "Barovia", api: { api_key: "ow_k_SECRET", sync: true }, api_key: "ow_k_SECRET2" });
	const text = worldJsonText(vault);
	assert.ok(text.length > 0, "no world.json written");
	assert.ok(!/SECRET/.test(text), text);
	assert.equal("api" in JSON.parse(text), false);
	assert.equal("api_key" in JSON.parse(text), false);
});

test("★ every Download writes it again: a world body that changed shows in the next world.json", async () => {
	const { app, vault } = makeApp();
	await download(app, { id: WID, name: "Barovia", description: "Mist." });
	await download(app, { id: WID, name: "Barovia", description: "Fog." });
	assert.equal(worldJson(vault).description, "Fog.");
});

test("★ a line a person edited in World.md is not in the world.json: it holds the server's world", async () => {
	const { app, vault } = makeApp();
	await download(app, { id: WID, name: "Barovia", description: "Mist." });
	const mdFile = app.vault.getAbstractFileByPath(`${FOLDER}/World.md`) as TFile;
	const md = await app.vault.read(mdFile);
	assert.match(md, /Mist\./);
	await app.vault.modify(mdFile, md.replace("Mist.", "My own words."));
	await download(app, { id: WID, name: "Barovia", description: "Mist." });
	assert.match(await app.vault.read(mdFile), /My own words\./, "the pull leaves the person's line");
	assert.equal(worldJson(vault).description, "Mist.");
});

test("a Download whose manifest is unknown writes no producer line, never a guessed one", async () => {
	const { app, vault } = makeApp();
	await download(app, { id: WID, name: "Barovia" }, null);
	assert.equal("producer" in worldJson(vault), false);
});

test("★ the Import picker passes over the pulled world's own folder, and still offers an exported folder", async () => {
	const { app, vault } = makeApp();
	await download(app, { id: WID, name: "Barovia" });
	await vault.seed("Drop/barovia/world.json", JSON.stringify({ id: WID, name: "Barovia" }));
	const c = await (new ImportFolderCommand(app) as unknown as { findWorldFolders(): Promise<string[]> }).findWorldFolders();
	assert.deepEqual(c, ["Drop/barovia"]);
});

test("★ a pull of an unchanged world leaves world.json byte for byte as it was, the pull's clock aside", async () => {
	const { app, vault } = makeApp();
	await download(app, { id: WID, name: "Barovia", description: "Mist." });
	const first = worldJsonText(vault);
	await new Promise((r) => setTimeout(r, 15));
	await download(app, { id: WID, name: "Barovia", description: "Mist." });
	assert.equal(worldJsonText(vault), first);
});

test("★ an export dropped inside the pulled world's own folder is still offered: it has elements to import", async () => {
	const { app, vault } = makeApp();
	await download(app, { id: WID, name: "Barovia" });
	await vault.seed(`${FOLDER}/Updated export/world.json`, JSON.stringify({ id: WID, name: "Barovia" }));
	await vault.seed(`${FOLDER}/Updated export/elements/location/vallaki.json`, JSON.stringify({ id: VALLAKI, type: "location", name: "Vallaki" }));
	const c = await (new ImportFolderCommand(app) as unknown as { findWorldFolders(): Promise<string[]> }).findWorldFolders();
	assert.deepEqual(c, [`${FOLDER}/Updated export`]);
});

test("★ a held world's own folder with a world.json and element JSON beside it is offered (an export dropped into it)", async () => {
	const { app, vault } = makeApp();
	await download(app, { id: WID, name: "Barovia" });
	await vault.seed(`${FOLDER}/elements/location/vallaki.json`, JSON.stringify({ id: VALLAKI, type: "location", name: "Vallaki" }));
	const c = await (new ImportFolderCommand(app) as unknown as { findWorldFolders(): Promise<string[]> }).findWorldFolders();
	assert.deepEqual(c, [FOLDER]);
});

test("★ a held folder whose only JSON is named M.JSON is not offered: the picker asks the question importFolder asks", async () => {
	const { app, vault } = makeApp();
	await download(app, { id: WID, name: "Barovia" });
	await vault.seed(`${FOLDER}/elements/location/VALLAKI.JSON`, JSON.stringify({ id: VALLAKI, type: "location", name: "Vallaki" }));
	const c = await (new ImportFolderCommand(app) as unknown as { findWorldFolders(): Promise<string[]> }).findWorldFolders();
	assert.deepEqual(c, []);
});

test("the one predicate: .json under elements/ or spatial/ of the folder, the name deciding, and nothing else", () => {
	const f = (path: string, extension = "json") => ({ extension, name: path.split("/").pop() ?? "", path });
	assert.equal(isFolderElementFile(f("d/elements/a.json"), "d"), true);
	assert.equal(isFolderElementFile(f("d/spatial/a.json"), "d"), true);
	assert.equal(isFolderElementFile(f("d/elements/A.JSON"), "d"), false);
	assert.equal(isFolderElementFile(f("d/elements/a.md", "md"), "d"), false);
	assert.equal(isFolderElementFile(f("d/other/a.json"), "d"), false);
	assert.equal(isFolderElementFile(f("e/elements/a.json"), "d"), false);
});

test("an import onto its own world (the run, 2026-12-05): the note the vault holds stays, nothing is said, world.json stays as the pull left it", async () => {
	const { app, vault } = makeApp();
	await download(app, { id: WID, name: "Barovia", description: "Mist." });
	const before = worldJson(vault);
	await vault.seed("Drop/barovia/world.json", JSON.stringify({ id: WID, name: "Barovia", description: "From the folder" }));
	await vault.seed("Drop/barovia/elements/location/vallaki.json", JSON.stringify({ id: VALLAKI, type: "location", name: "Vallaki", description: "Folder copy" }));
	const note = vault.contentAt(`${FOLDER}/Elements/Location/Vallaki.md`) ?? "";
	assert.match(note, new RegExp(`id: ${VALLAKI}`));
	__notices.length = 0;
	await (new ImportFolderCommand(app) as unknown as { importFolder(d: string): Promise<void> }).importFolder("Drop/barovia");
	assert.equal(vault.contentAt(`${FOLDER}/Elements/Location/Vallaki.md`), note, "the held note is not rewritten");
	assert.deepEqual(worldJson(vault), before, "the import does not write the world's world.json");
	assert.deepEqual(__notices.filter((n) => /abort|different id/i.test(n)), []);
});
