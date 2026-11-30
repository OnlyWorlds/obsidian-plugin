/**
 * Paste world writes over an element's note as Download does, so it keeps a copy as Download does: a note it is about to
 * replace and cannot prove unchanged since the plugin last wrote or saved it (its bytes do not hash to the id's mark, or there
 * is no mark, or the index cannot be read) is copied whole into Kept edits/ first, and the copies are named in one notice. It
 * records no mark: a mark claims the world holds those bytes, and a pasted note was never sent, so the next pull copies it.
 * It finds an element's note where Download does, in any folder of the world.
 */
import "./support/obsidian-shim"; // MUST stay first: routes `obsidian` to the mock
import "./support/bare-paths";
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeApp, __notices, __modals } from "./support/obsidian-mock";
import type { MockVault } from "./support/obsidian-mock";
import { DownloadWorldCommand } from "../Commands/DownloadWorldCommand";
import { PasteWorldCommand } from "../Commands/PasteWorldCommand";
import { asKeptCopy, markKey, noteMark } from "../vault/note-mark-core";

const W = "OnlyWorlds/Worlds/W";
const ELEMENTS = `${W}/Elements`;
const NOTE = `${ELEMENTS}/Character/Ireena.md`;
const OTHER_NOTE = `${ELEMENTS}/Character/Kolyan.md`;
const SEQ = `${W}/.ow-seq.json`;
const KEPT = `${W}/Kept edits/`;
const ID = "019a0000-0000-7000-8000-0000000001f1";
const OTHER = "019a0000-0000-7000-8000-0000000001f2";

type Vaultish = { create(p: string, c: string): Promise<unknown> };

async function world() {
	const { app, vault } = makeApp();
	await vault.seed(`${W}/World.md`, "# World Overview: W\n\n- **API Key:** ow_k_test\n");
	await vault.createFolder(ELEMENTS);
	return { app, vault, dl: new DownloadWorldCommand(app, {}), paste: new PasteWorldCommand(app, {} as never) };
}
const el = (description: string) => ({ Character: [{ id: ID, name: "Ireena", description }] });
const index = (vault: MockVault): Record<string, number> => JSON.parse(vault.dotfiles.get(SEQ) ?? "{}");
const copies = (vault: MockVault) => [...vault.files.keys()].filter((p) => p.startsWith(KEPT));
function typeInto(vault: MockVault, path: string, text: string): void {
	const e = vault.files.get(path);
	if (!e) throw new Error(`no note at ${path}`);
	e.content = e.content.replace("### Description\n\n", `### Description\n\n${text} `);
}

test("★ Paste world copies a note typed into before it writes over it and names it in one notice", async () => {
	const { vault, dl, paste } = await world();
	await dl.generateElementNotes(ELEMENTS, el("A noble."), false);
	typeInto(vault, NOTE, "Typed by a person.");
	const typed = vault.contentAt(NOTE) ?? "";
	__notices.length = 0;
	await paste.generateElementNotes(ELEMENTS, el("Pasted over."), false);
	assert.match(vault.contentAt(NOTE) ?? "", /Pasted over\./, "the pasted copy was not written");
	const made = copies(vault);
	assert.equal(made.length, 1, `Paste world wrote over a typed note with no copy: ${JSON.stringify(made)}`);
	assert.equal(vault.contentAt(made[0]), asKeptCopy(typed), "the copy is not the note as it was");
	const said = __notices.filter((n) => n.includes("could not tell were unedited"));
	assert.equal(said.length, 1, __notices.join(" | "));
	assert.match(said[0], /^Paste world /, said[0]);
	assert.match(said[0], /Character "Ireena"/, said[0]);
});

test("★ Paste world records no mark: the world never held the pasted bytes", async () => {
	const { vault, dl, paste } = await world();
	await dl.generateElementNotes(ELEMENTS, el("A noble."), false);
	await paste.generateElementNotes(ELEMENTS, el("Pasted over."), false);
	assert.notEqual(index(vault)[markKey(ID)], noteMark(vault.contentAt(NOTE) ?? ""), "Paste world marked the pasted bytes as the world's");
});

test("Paste world writes over a note that matches its mark with no copy", async () => {
	const { vault, dl, paste } = await world();
	await dl.generateElementNotes(ELEMENTS, el("A noble."), false);
	await paste.generateElementNotes(ELEMENTS, el("Pasted over."), false);
	assert.match(vault.contentAt(NOTE) ?? "", /Pasted over\./);
	assert.deepEqual(copies(vault), []);
});

test("Paste world copies a note with no mark, and one under an index that cannot be read", async () => {
	for (const index of ["{}\n", '{"half": 1, ']) {
		const { vault, dl, paste } = await world();
		await dl.generateElementNotes(ELEMENTS, el("A noble."), false);
		vault.dotfiles.set(SEQ, index);
		await paste.generateElementNotes(ELEMENTS, el("Pasted over."), false);
		assert.equal(copies(vault).length, 1, `no copy under the index ${JSON.stringify(index)}`);
		assert.match(vault.contentAt(NOTE) ?? "", /Pasted over\./);
	}
});

test("★ a pull after a paste copies the pasted note: only this vault holds what was pasted", async () => {
	const { vault, dl, paste } = await world();
	await paste.generateElementNotes(ELEMENTS, { Character: [{ id: ID, name: "Ireena", description: "Pasted." }, { id: OTHER, name: "Kolyan", description: "Pasted too." }] }, false);
	assert.ok(vault.contentAt(NOTE) && vault.contentAt(OTHER_NOTE));
	const r = await dl.generateElementNotes(ELEMENTS, { Character: [{ id: ID, name: "Ireena", description: "From the world." }, { id: OTHER, name: "Kolyan", description: "From the world too." }] }, false);
	assert.deepEqual(r.copied, ['Character "Ireena"', 'Character "Kolyan"'], "the pull wrote over pasted notes with no copy");
	assert.ok(copies(vault).some((p) => /Pasted\./.test(vault.contentAt(p) ?? "")));
});

test("★ a copy Paste world cannot write stops it before that note: the note is not changed, and the notice says so", async () => {
	const { app, vault, dl, paste } = await world();
	await dl.generateElementNotes(ELEMENTS, { Character: [{ id: ID, name: "Ireena", description: "A noble." }, { id: OTHER, name: "Kolyan", description: "A priest." }] }, false);
	typeInto(vault, OTHER_NOTE, "Typed by a person.");
	const typed = vault.contentAt(OTHER_NOTE);
	const v = app.vault as unknown as Vaultish;
	const create = v.create.bind(v);
	v.create = async (p, c) => {
		if (p.startsWith(KEPT)) throw new Error("the disk is full");
		return create(p, c);
	};
	__notices.length = 0;
	const r = await paste.generateElementNotes(ELEMENTS, { Character: [{ id: ID, name: "Ireena", description: "Pasted." }, { id: OTHER, name: "Kolyan", description: "Pasted too." }] }, false);
	assert.equal(vault.contentAt(OTHER_NOTE), typed, "the note whose copy failed was changed");
	assert.match(vault.contentAt(NOTE) ?? "", /Pasted\./);
	assert.match(r.stopped ?? "", /^Paste world stopped at Character "Kolyan"/, r.stopped ?? "no stop");
	assert.match(r.stopped ?? "", /not changed/);
});

test("★ a write Paste world cannot make (not a copy) is said in a notice, not lost in an unawaited rejection", async () => {
	const { app, vault, dl } = await world();
	await dl.generateElementNotes(ELEMENTS, { Character: [{ id: ID, name: "Ireena", description: "A noble." }, { id: OTHER, name: "Kolyan", description: "A priest." }] }, false);
	const v = app.vault as unknown as { process(f: unknown, fn: (d: string) => string): Promise<string> };
	const process = v.process.bind(v);
	v.process = async (f, fn) => {
		if ((f as { path: string }).path === OTHER_NOTE) throw new Error("the disk is full");
		return process(f, fn);
	};
	__modals.length = 0;
	__notices.length = 0;
	await new PasteWorldCommand(app, {} as never).execute();
	const modal = __modals[__modals.length - 1] as unknown as { onSubmit(json: unknown): unknown };
	await Promise.resolve(modal.onSubmit({
		World: { api_key: "ow_k_test", name: "W" },
		Character: [{ id: ID, name: "Ireena", description: "Pasted." }, { id: OTHER, name: "Kolyan", description: "Pasted too." }],
	}));
	assert.match(vault.contentAt(NOTE) ?? "", /Pasted\./);
	assert.match(vault.contentAt(OTHER_NOTE) ?? "", /A priest\./);
	const said = __notices.find((n) => n.includes('Character "Kolyan"')) ?? "";
	assert.match(said, /^Paste world stopped at Character "Kolyan": the note could not be written \(the disk is full\)/, __notices.join(" | "));
});

const CAST = `${W}/Cast/Ireena.md`;
const castNote = (description: string) => `---\nname: Ireena\nid: ${ID}\ntype: character\n---\n\n### Description\n\n${description}\n`;

test("★ a note outside the type folders is found as Download finds it: Paste world copies it and writes it where it is", async () => {
	const { vault, paste } = await world();
	await vault.seed(CAST, castNote("Typed by a person, in a folder of their own."));
	await paste.generateElementNotes(ELEMENTS, el("Pasted over."), false);
	assert.match(vault.contentAt(CAST) ?? "", /Pasted over\./, "the note outside the type folders was not written");
	assert.equal(vault.contentAt(NOTE), undefined, "a second note was made in the type folder");
	assert.equal(copies(vault).length, 1);
	assert.match(vault.contentAt(copies(vault)[0]) ?? "", /Typed by a person/);
});

test("★ a whole note outside the type folders is read for its state: a known-of element pasted over it keeps the whole note", async () => {
	const { vault, paste } = await world();
	await vault.seed(CAST, castNote("Everything I knew of her."));
	const before = vault.contentAt(CAST);
	await paste.generateElementNotes(ELEMENTS, { Character: [{ id: ID, name: "Ireena", description: "A noble.", known_of: true }] }, false);
	assert.equal(vault.contentAt(CAST), before, "a known-of stub was written over a whole note");
	assert.equal(vault.contentAt(NOTE), undefined);
});

test("★ a hidden stub outside the type folders is found and never written over by Paste world", async () => {
	const { vault, paste } = await world();
	const stub = `---\nname:\nid: ${ID}\ntype: character\n---\n\nHidden by the world's owner.\n\nMy notes on her.\n`;
	await vault.seed(CAST, stub);
	await paste.generateElementNotes(ELEMENTS, el("An old copy."), false);
	assert.equal(vault.contentAt(CAST), stub, "a pasted old copy was written over a hidden stub");
	assert.equal(vault.contentAt(NOTE), undefined);
});

// #2454: a Save sends the index's number as If-Match. A pasted note's text is the clipboard's, possibly older than the world's, so
// the number the note was pulled at no longer describes its bytes: a Save would send the older text under a number that still matches.
test("★ #2454 Paste world takes the number off each note it replaces, so a Save of older text is refused, not matched", async () => {
	const { vault, dl, paste } = await world();
	await dl.generateElementNotes(ELEMENTS, { Character: [{ id: ID, name: "Ireena", description: "A noble." }, { id: OTHER, name: "Kolyan", description: "A priest." }] }, false);
	vault.dotfiles.set(SEQ, JSON.stringify({ ...index(vault), [ID]: 7, [OTHER]: 9 }));
	// Only Ireena is in the clipboard; Kolyan's note is not replaced.
	await paste.generateElementNotes(ELEMENTS, el("Older text."), false);
	assert.match(vault.contentAt(NOTE) ?? "", /Older text\./);
	assert.equal(index(vault)[ID], 0, "the replaced note still carries the number its older bytes were not pulled at");
	assert.equal(index(vault)[OTHER], 9, "a note Paste world did not replace lost its number");
});

test("#2454 a paste that leaves a note's bytes as they were keeps its number", async () => {
	const { vault, dl, paste } = await world();
	await dl.generateElementNotes(ELEMENTS, el("A noble."), false);
	await paste.generateElementNotes(ELEMENTS, el("A noble."), false);
	vault.dotfiles.set(SEQ, JSON.stringify({ ...index(vault), [ID]: 7 }));
	const note = vault.contentAt(NOTE) ?? "";
	await paste.generateElementNotes(ELEMENTS, el("A noble."), false);
	assert.equal(vault.contentAt(NOTE), note, "the same paste changed the note");
	assert.equal(index(vault)[ID], 7, "a paste that left the note's bytes as they were took its number");
});

test("★ #2454 a note Paste world makes for an id that holds a number, or none, takes the number 0 too", async () => {
	const { vault, paste } = await world();
	vault.dotfiles.set(SEQ, JSON.stringify({ [ID]: 7 }));
	await paste.generateElementNotes(ELEMENTS, { Character: [{ id: ID, name: "Ireena", description: "Older." }, { id: OTHER, name: "Kolyan", description: "New here." }] }, false);
	assert.equal(index(vault)[ID], 0, "a note made for an id that held a number kept it: the note could be saved under it");
	assert.equal(index(vault)[OTHER], 0, "a note made for an id with no number can be saved with no check at all");
});

test("★ #2454 a paste stopped at a later note leaves the notes it wrote before at 0", async () => {
	const { app, vault, dl, paste } = await world();
	await dl.generateElementNotes(ELEMENTS, { Character: [{ id: ID, name: "Ireena", description: "A noble." }, { id: OTHER, name: "Kolyan", description: "A priest." }] }, false);
	vault.dotfiles.set(SEQ, JSON.stringify({ ...index(vault), [ID]: 7, [OTHER]: 9 }));
	typeInto(vault, OTHER_NOTE, "Typed by a person.");
	const v = app.vault as unknown as Vaultish;
	const create = v.create.bind(v);
	v.create = async (p, c) => {
		if (p.startsWith(KEPT)) throw new Error("the disk is full");
		return create(p, c);
	};
	const r = await paste.generateElementNotes(ELEMENTS, { Character: [{ id: ID, name: "Ireena", description: "Pasted." }, { id: OTHER, name: "Kolyan", description: "Pasted too." }] }, false);
	assert.match(r.stopped ?? "", /^Paste world stopped at Character "Kolyan"/);
	assert.equal(index(vault)[ID], 0, "the note written before the stop kept its number");
	assert.equal(index(vault)[OTHER], 9, "the note the stop left unchanged lost its number");
});

test("#2454 a paste of more notes than one batch records every 0", async () => {
	const { vault, paste } = await world();
	const ids = Array.from({ length: 60 }, (_, i) => `019a0000-0000-7000-8000-${String(i + 1).padStart(12, "0")}`);
	await paste.generateElementNotes(ELEMENTS, { Character: ids.map((id, i) => ({ id, name: `Guard ${i}`, description: "x" })) }, false);
	const zeros = ids.filter((id) => index(vault)[id] === 0).length;
	assert.equal(zeros, 60, `${zeros} of 60 notes took the 0`);
});
