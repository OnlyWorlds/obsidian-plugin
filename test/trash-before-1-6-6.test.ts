/**
 * `fileManager.trashFile` exists only from Obsidian 1.6.6, and manifest.json declares an older minAppVersion. On an older
 * Obsidian every place the plugin trashes a note or a folder threw, and the note or folder stayed. Each now falls back to
 * `vault.trash(file, true)`: the system trash, or the vault's `.trash` where that is not allowed, never a permanent delete.
 */
import "./support/obsidian-shim"; // MUST stay first: routes `obsidian` to the mock
import { test } from "node:test";
import assert from "node:assert/strict";
import type { App, TFile } from "obsidian";
import { makeApp, __modals, __notices, type MockVault } from "./support/obsidian-mock";
import { DeleteElementCommand } from "../Commands/DeleteElementCommand";
import { renameCountedCategoryFolders } from "../vault/plain-folders";
import { moveToTrash } from "../vault/trash";
import { KNOWN_OF_LINE, isKnownOfNote } from "../sync/known-of";

const W = "OnlyWorlds/Worlds/Barovia";
const E = `${W}/Elements`;
const STRAHD = "019e5800-0000-7000-8000-0000000000a1";
const CASTLE = "019e5800-0000-7000-8000-0000000000a2";
const KEEP = "019e5800-0000-7000-8000-0000000000a3";
const loc = (id: string, name: string) => `---\nid: ${id}\nname: ${name}\n---\n\n### Description\n\n${name}.\n`;

/** A mock app as an Obsidian before 1.6.6 has it: no `fileManager.trashFile`; `vault.trash` records its calls and removes the file. */
function olderObsidian() {
	const { app, vault, mock } = makeApp();
	delete (mock.fileManager as Partial<typeof mock.fileManager>).trashFile;
	const calls: [string, boolean][] = [];
	(vault as MockVault & { trash(f: TFile, system: boolean): Promise<void> }).trash = async (f: TFile, system: boolean) => {
		calls.push([f.path, system]);
		await vault.delete(f as never);
	};
	return { app, vault, calls };
}

async function confirmDelete(app: App, file: TFile): Promise<void> {
	(app as unknown as { workspace: { getActiveFile(): TFile | null } }).workspace.getActiveFile = () => file;
	__modals.length = 0;
	__notices.length = 0;
	const plugin = { settings: { apiKey: "" }, buildV2Client: async () => null };
	await new DeleteElementCommand(app, plugin as never).execute();
	const modal = __modals.pop() as unknown as { onConfirm(): Promise<void> | void } | undefined;
	assert.ok(modal, "no confirm dialog");
	await modal.onConfirm();
	await new Promise((r) => setImmediate(r));
}

test("★ Delete element in a local-only world, on an Obsidian with no trashFile: the note goes to the trash", async () => {
	const { app, vault, calls } = olderObsidian();
	await vault.seed(`${W}/World.md`, "# World Overview: Barovia\n\n- **Name:** Barovia\n- **API Key:** local\n");
	const file = (await vault.seed(`${E}/Location/Castle.md`, loc(CASTLE, "Castle"))) as unknown as TFile;
	await confirmDelete(app, file);
	assert.deepEqual(calls, [[file.path, true]], "the note was not trashed: " + __notices.join(" | "));
	assert.equal(vault.contentAt(file.path), undefined);
	assert.ok(__notices.some((n) => n.startsWith("Note moved to trash")), __notices.join(" | "));
});

test("★ Delete element on a known-of note, on an Obsidian with no trashFile: the note goes to the trash", async () => {
	const { app, vault, calls } = olderObsidian();
	await vault.seed(`${W}/World.md`, "# World Overview: Barovia\n\n- **Name:** Barovia\n- **API Key:** ow_k_test\n");
	const known = `---\nname: Strahd\nid: ${STRAHD}\n---\n\n${KNOWN_OF_LINE}\n\n### Description\n\nX.\n`;
	const file = (await vault.seed(`${E}/Character/Strahd.md`, known)) as unknown as TFile;
	assert.ok(isKnownOfNote(known), "the seeded note is no known-of note: fix the fixture");
	await confirmDelete(app, file);
	assert.deepEqual(calls, [[file.path, true]]);
	assert.ok(__notices.some((n) => n.includes("nothing was deleted on onlyworlds.com")), __notices.join(" | "));
});

test("★ the emptied counted type folder, on an Obsidian with no trashFile, goes to the trash", async () => {
	const { app, vault, calls } = olderObsidian();
	(app as unknown as { realRenames: boolean }).realRenames = true;
	await vault.seed(`${E}/Location/Keep.md`, loc(KEEP, "Keep"));
	await vault.seed(`${E}/Location (2)/Castle.md`, loc(CASTLE, "Castle"));
	await renameCountedCategoryFolders(app, "Barovia");
	assert.deepEqual(calls, [[`${E}/Location (2)`, true]]);
});

test("where trashFile exists it is used, and vault.trash is not", async () => {
	const { app, vault, mock } = makeApp();
	const file = (await vault.seed(`${E}/Location/Castle.md`, loc(CASTLE, "Castle"))) as unknown as TFile;
	let older = 0;
	(vault as MockVault & { trash(): Promise<void> }).trash = async () => { older++; };
	await moveToTrash(app, file);
	assert.deepEqual(mock.trashed, [file.path]);
	assert.equal(older, 0);
});
