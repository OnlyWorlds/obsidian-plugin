/**
 * Text typed while a Save waits on the network. After keel answers, Save writes the server's lines into the note
 * (refreshServerFields). Typing that only an open editor holds is on no disk, and that write's reload of the editor would
 * end it (as flushOpenEditors says), so the editor is saved first, as a pull does.
 */
import "./support/obsidian-shim"; // MUST stay first: routes `obsidian` to the mock
import { test } from "node:test";
import assert from "node:assert/strict";
import type { App as MockApp, MockVault } from "./support/obsidian-mock";
import { harnessSave } from "./support/save-harness";
import { getCategorySchema } from "../vault/element-transform";
import { markKey } from "../vault/note-mark-core";

const ID = "0199c000-0000-7000-8000-0000000000d4";
const NOTE = "Character/Ireena.md";
const PATH = `OnlyWorlds/Worlds/W/Elements/${NOTE}`;
const SEQ_FILE = "OnlyWorlds/Worlds/W/.ow-seq.json";
const TYPED = "Typed while the save waited.";
const EMPTY = "\n### Physicality\n\n\n### Mentality\n\n\n### Background\n\n\n### Motivations\n\n\n### Reputation\n\n\n";
const pulled = (description: string, seq = 5) => `---\nname: Ireena\nid: ${ID}\nchange_seq: ${seq}\n---\n\n### Description\n\n${description}\n${EMPTY}`;
const whole = (over: Record<string, unknown>): Record<string, unknown> => ({
	...Object.fromEntries(Object.keys(getCategorySchema("character") ?? {}).map((k) => [k, null])),
	id: ID,
	name: "Ireena",
	...over,
});
const seqOf = (vault: MockVault): Record<string, number> => JSON.parse(vault.dotfiles.get(SEQ_FILE) ?? "{}");

/**
 * An editor open on the note holding `text` unsaved, whose view reloads from the disk when another writer changes the
 * note (the reload the mock does not model on its own): its unsaved text is then gone.
 */
function openReloadingEditor(app: unknown, text: (disk: string) => string) {
	const mock = app as MockApp;
	const vault = mock.vault;
	const editor = mock.openEditor(PATH, text(vault.contentAt(PATH) ?? ""));
	const modify = vault.modify.bind(vault);
	vault.modify = async (file, content) => {
		await modify(file, content);
		if (file.path === PATH && content !== editor.pending) editor.pending = null;
	};
	return editor;
}

test("★ text an open editor holds, typed while the save waited, is saved before Save writes the server's lines", async () => {
	let editor: { saves: number; pending: string | null } | null = null;
	const r = await harnessSave({
		notes: { [NOTE]: pulled("A noble, edited."), "~/.ow-seq.json": JSON.stringify({ [ID]: 5 }) },
		save: NOTE,
		server: { [ID]: { name: "Ireena", description: "A noble.", change_seq: 5 } },
		answer: { [ID]: whole({ description: "A noble, edited.", change_seq: 6 }) },
		during: async ({ app }) => {
			editor = openReloadingEditor(app, (disk) => disk.replace("A noble, edited.", `A noble, edited. ${TYPED}`));
		},
	});
	assert.equal(r.sent.length, 1, r.notices.join(" | "));
	const disk = r.vault.contentAt(PATH) ?? "";
	const held = (editor as { pending: string | null } | null)?.pending ?? "";
	assert.ok(disk.includes(TYPED) || held.includes(TYPED), "the typed text is on no disk and in no editor: " + disk);
	assert.ok(disk.includes(TYPED), "the editor was not saved before the write: " + disk);
	assert.match(disk, /change_seq: 6/, "the server's lines were not written: " + disk);
	assert.equal(markKey(ID) in seqOf(r.vault), false, "a note holding text the world never got was marked: " + JSON.stringify(seqOf(r.vault)));
});

test("the control: no editor open, nothing typed, the save writes the server's lines and marks the note", async () => {
	const r = await harnessSave({
		notes: { [NOTE]: pulled("A noble, edited."), "~/.ow-seq.json": JSON.stringify({ [ID]: 5 }) },
		save: NOTE,
		server: { [ID]: { name: "Ireena", description: "A noble.", change_seq: 5 } },
		answer: { [ID]: whole({ description: "A noble, edited.", change_seq: 6 }) },
	});
	assert.equal(r.sent.length, 1, r.notices.join(" | "));
	assert.match(r.vault.contentAt(PATH) ?? "", /change_seq: 6/);
	assert.equal(markKey(ID) in seqOf(r.vault), true, JSON.stringify(seqOf(r.vault)));
});
