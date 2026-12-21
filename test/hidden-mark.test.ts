/**
 * The hidden mark on a note: keel serves `hidden: true` on an element its owner hid, to the readers who still see it
 * (the owner's pull), and leaves the key out otherwise. The note of such an element carries the property
 * `hidden: true`, and the mark goes back to the folder as it came. It is the profile's key, never a person's own.
 *
 * - The pull writes it, just above the server's seven, and takes it away when the element arrives unhidden.
 * - No update sends it from a note: not Save's PATCH, not auto-sync, not Upload's PATCH, not Copy's data; nor does it ride
 *   inside `x_properties`. A create does (3.36.0, keel #3284): Save's create, its create-first /bulk and Upload's /bulk send
 *   `hidden: true` for a note that holds it, so the element is made hidden (test/hidden-create.test.ts holds those rows).
 * - The folder export writes it from the note; Import puts it in the note, not the carried copy, so a round trip
 *   keeps it and never adds it. An older import's carried copy (its note never held the mark) is still written, unless
 *   the note says `hidden: false` (which the next pull removes again: the pull writes only `true`).
 * - A note the pull wrote with the mark is no edit: the next pull copies nothing, and a save of it is marked.
 *
 * Not here: sync/hidden-on-server.ts (elements hidden FROM this reader, stubbed), which this does not change.
 */
import "./support/obsidian-shim"; // MUST stay first: routes `obsidian` to the mock
import "./support/bare-paths";
import { test } from "node:test";
import assert from "node:assert/strict";
import type { App, TFile } from "obsidian";
import { makeApp, setRequestUrl, __notices, type MockVault } from "./support/obsidian-mock";
import { DownloadWorldCommand } from "../Commands/DownloadWorldCommand";
import { ExportFolderCommand } from "../Commands/ExportFolderCommand";
import { ImportFolderCommand } from "../Commands/ImportFolderCommand";
import { CopyWorldCommand } from "../Commands/CopyWorldCommand";
import { WorldService } from "../Scripts/WorldService";
import { AutoSyncEngine } from "../sync/auto-sync";
import { V2ApiError } from "../client-v2";
import { readElement } from "../vault/element-file";
import { readFolderSidecar, writeFolderSidecar } from "../vault/folder-sidecar";
import { apiDataToFrontmatter, frontmatterToPayloadFields, getCategorySchema } from "../vault/element-transform";
import { buildFolderElementBody, parseFolderElementBody, serverEmptyValue } from "../vault/folder-format";
import { markKey, noteMark } from "../vault/note-mark-core";
import { harnessSave } from "./support/save-harness";
import { harnessUpload } from "./support/upload-harness";

const WID = "019e0000-0000-7000-8000-0000000007ee";
const ZEL = "019e0000-0000-7000-8000-0000000007c1";
const IRE = "019e0000-0000-7000-8000-0000000007c2";
const KOL = "019e0000-0000-7000-8000-0000000007c3";
const ZEL_NOTE = "OnlyWorlds/Worlds/Barovia/Elements/Character/Zelraun.md";

/** A hidden element as keel serves it to the owner: its own change_seq, the mark. */
const zel = (over: Record<string, unknown> = {}) => ({
	type: "character", id: ZEL, name: "Zelraun", description: "A noble.", height: 182, change_seq: 7, updated_at: "2026-12-01T10:00:00Z", changed_via: "key", hidden: true, ...over,
});
const upsert = (element: Record<string, unknown>, rowSeq?: number) => ({
	op: "upsert", type: "character", id: element.id, change_seq: rowSeq ?? element.change_seq, updated_at: "x", element,
});

async function download(app: App, changes: unknown[], head: number): Promise<string[]> {
	setRequestUrl((r) => {
		const path = new URL(r.url).pathname.replace(/^\/api\/v2/, "").replace(/\/$/, "");
		if (path === "/world") return { status: 200, json: { id: WID, name: "Barovia", description: "" } };
		if (path === "/changes") return { status: 200, json: { cursor: `c${head}`, has_more: false, head, changes } };
		return { status: 404, json: {} };
	});
	__notices.length = 0;
	const plugin = { settings: { syncCursors: {} }, saveSettings: async () => {} };
	await new DownloadWorldCommand(app, { version: "t" }, plugin as never).downloadWithKey("ow_k_test", "1234");
	return [...__notices];
}

const fmOf = (content: string) => content.split("\n---\n")[0].replace(/^---\n/, "");
const keptCopies = (vault: MockVault) => [...vault.files.keys()].filter((p) => p.includes("/Kept edits/"));
const noHidden = (body: Record<string, unknown> | undefined, label: string) => {
	assert.ok(body, `${label}: nothing was sent`);
	assert.ok(!("hidden" in body), `${label}: hidden was sent: ${JSON.stringify(body)}`);
	assert.ok(!("x_hidden" in body), `${label}: x_hidden was sent: ${JSON.stringify(body)}`);
	const group = body.x_properties as Record<string, unknown> | undefined;
	assert.ok(!group || !("hidden" in group), `${label}: hidden rode inside x_properties: ${JSON.stringify(body)}`);
};

// --- the pull ---------------------------------------------------------------------

test("★ Download writes hidden: true on a hidden element's note, just above the server's keys; the reader never sends it", async () => {
	const { app, vault } = makeApp();
	await download(app, [upsert(zel())], 7);
	const content = vault.contentAt(ZEL_NOTE) ?? "";
	assert.ok(fmOf(content).endsWith('rivals: []\nhidden: true\nupdated_at: "2026-12-01T10:00:00Z"\nchange_seq: 7\nchanged_via: key'), content);
	assert.match(content, /\nheight: 182\n/);
	const parsed = await readElement(app, vault.getAbstractFileByPath(ZEL_NOTE) as unknown as TFile);
	assert.equal(parsed?.hidden, true);
	noHidden(parsed?.fields, "the reader's fields");
});

test("★ an unhide's Download takes the property away; a second hidden pull leaves it, and neither copies the note", async () => {
	const { app, vault } = makeApp();
	await download(app, [upsert(zel())], 7);
	// Pulled again, the element changed elsewhere and still hidden: the note was the pull's own, so nothing is copied.
	const again = await download(app, [upsert(zel({ description: "A noble, changed.", change_seq: 8 }))], 8);
	assert.match(vault.contentAt(ZEL_NOTE) ?? "", /\nhidden: true\n/);
	assert.deepEqual(keptCopies(vault), [], "the pull took the mark for an edit and copied the note");
	assert.ok(!again.some((n) => /Kept edits|copied/i.test(n)), again.join(" | "));
	// The unhide's row: the act's place in the feed, the element's own number where it was, no `hidden`.
	const { hidden: _h, ...unhidden } = zel({ description: "A noble, changed.", change_seq: 8 });
	const after = await download(app, [upsert(unhidden, 9)], 9);
	const content = vault.contentAt(ZEL_NOTE) ?? "";
	assert.ok(!/^hidden:/m.test(fmOf(content)), `the mark stayed after the unhide:\n${content}`);
	assert.deepEqual(keptCopies(vault), []);
	assert.ok(!after.some((n) => /Kept edits|copied/i.test(n)), after.join(" | "));
});

test("★ the pull writes the mark after a person's own keys, where a save's refresh leaves it (just above the seven)", async () => {
	const { app, vault } = makeApp();
	await download(app, [upsert(zel())], 7);
	const e = vault.files.get(ZEL_NOTE);
	if (!e) throw new Error("no note");
	e.content = e.content.replace("height: 182\n", "height: 182\ntags:\n  - court\n");
	await download(app, [upsert(zel({ change_seq: 8 }))], 8);
	assert.ok(fmOf(vault.contentAt(ZEL_NOTE) ?? "").endsWith("tags:\n  - court\nhidden: true\nupdated_at: \"2026-12-01T10:00:00Z\"\nchange_seq: 8\nchanged_via: key"), vault.contentAt(ZEL_NOTE));
});

test("★ an x_properties entry named hidden: text is written as a property; a boolean one, or one on a hidden element, stays in the group", () => {
	// Not the mark: a property of the person's own, as every other entry.
	const text = apiDataToFrontmatter({ id: IRE, name: "Ireena", x_properties: { hidden: "behind the curtain", mood: "dark" } }, "character", IRE);
	assert.equal(text.hidden, "behind the curtain");
	assert.ok(!("x_properties" in text), JSON.stringify(text));
	// A boolean would read as the mark: it stays in the group.
	const flag = apiDataToFrontmatter({ id: IRE, name: "Ireena", x_properties: { hidden: true, mood: "dark" } }, "character", IRE);
	assert.ok(!("hidden" in flag), JSON.stringify(flag));
	assert.deepEqual(flag.x_properties, { hidden: true });
	// A hidden element: the mark takes the property's place, the entry stays in the group.
	const both = apiDataToFrontmatter({ id: ZEL, name: "Zelraun", hidden: true, x_properties: { hidden: "behind the curtain", mood: "dark" } }, "character", ZEL);
	assert.equal(both.hidden, true);
	assert.deepEqual(both.x_properties, { hidden: "behind the curtain" });
	// Each group goes back whole.
	assert.deepEqual(frontmatterToPayloadFields(text, "character"), { name: "Ireena", x_properties: { hidden: "behind the curtain", mood: "dark" } });
	assert.deepEqual(frontmatterToPayloadFields(flag, "character"), { name: "Ireena", x_properties: { hidden: true, mood: "dark" } });
	assert.deepEqual(frontmatterToPayloadFields(both, "character"), { name: "Zelraun", x_properties: { hidden: "behind the curtain", mood: "dark" } });
});

// --- a person's own `hidden` (not a boolean): as at 3.24.8 ---------------------------------

test("★ only a boolean under hidden is the mark: a person's hidden: text is sent in x_properties, true and false are not sent", () => {
	assert.deepEqual(frontmatterToPayloadFields({ id: IRE, name: "Ireena", hidden: "behind the curtain" }, "character"), { name: "Ireena", x_properties: { hidden: "behind the curtain" } });
	assert.deepEqual(frontmatterToPayloadFields({ id: IRE, name: "Ireena", hidden: 3 }, "character"), { name: "Ireena", x_properties: { hidden: 3 } });
	assert.deepEqual(frontmatterToPayloadFields({ id: IRE, name: "Ireena", hidden: true }, "character"), { name: "Ireena" });
	assert.deepEqual(frontmatterToPayloadFields({ id: IRE, name: "Ireena", hidden: false }, "character"), { name: "Ireena" });
});

test("★ a bare `hidden:` (the key with no value) is no mark and no property: no writer sends it, in either shape", () => {
	// The standard's sentence (4 Dec 2026): false, or the key with no value, reads as no mark, and a writer writes neither.
	for (const empty of [null, undefined]) {
		assert.deepEqual(frontmatterToPayloadFields({ id: IRE, name: "Ireena", hidden: empty }, "character"), { name: "Ireena" }, `hidden: ${String(empty)}`);
	}
	// with a person's own x_properties beside it: the group is theirs, the bare key adds nothing to it
	assert.deepEqual(frontmatterToPayloadFields({ id: IRE, name: "Ireena", hidden: null, x_properties: { mood: "dark" } }, "character"), { name: "Ireena", x_properties: { mood: "dark" } });
});

const IRE_OWN = `---\nname: Ireena\nid: ${IRE}\nhidden: behind the curtain\ntags:\n  - court\n---\n\n### Description\n\nA noble, edited.\n`;

test("★ Save sends a person's own hidden: text inside x_properties, as before", async () => {
	const r = await harnessSave({
		notes: { "Character/Ireena.md": IRE_OWN },
		save: "Character/Ireena.md",
		server: { [IRE]: { name: "Ireena", description: "A noble." } },
	});
	assert.equal(r.result.ok, true, JSON.stringify(r.result));
	assert.deepEqual(r.sent, [{ description: "A noble, edited.", x_properties: { hidden: "behind the curtain" } }]);
});

test("★ a pull of an unhidden element keeps a person's own hidden: text where it stands", async () => {
	const { app, vault } = makeApp();
	const path = "OnlyWorlds/Worlds/Barovia/Elements/Character/Ireena.md";
	const ire = (seq: number) => ({ type: "character", id: IRE, name: "Ireena", description: "A noble.", change_seq: seq });
	await download(app, [upsert(ire(3))], 3);
	const e = vault.files.get(path);
	if (!e) throw new Error("no note");
	e.content = e.content.replace("\nchange_seq: 3\n", "\nhidden: behind the curtain\ntags:\n  - court\nchange_seq: 3\n");
	await download(app, [upsert(ire(4))], 4);
	assert.ok(fmOf(vault.contentAt(path) ?? "").endsWith("rivals: []\nhidden: behind the curtain\ntags:\n  - court\nchange_seq: 4"), vault.contentAt(path));
});

test("★ the folder export writes a person's own hidden: text in x_properties, never as the mark", async () => {
	const { app, vault } = makeApp();
	await vault.seed("OnlyWorlds/Worlds/Barovia/World.md", "- **API Key:** ow_k_test\n");
	await vault.seed("OnlyWorlds/Worlds/Barovia/Elements/Character/Ireena.md", IRE_OWN);
	const ire = (await exported(app, "Barovia")).find((b) => b.id === IRE);
	assert.ok(ire && !("hidden" in ire), JSON.stringify(ire));
	assert.deepEqual(ire.x_properties, { hidden: "behind the curtain" });
});

test("★ a hidden element arrives over a note whose own hidden: text the world's group holds: the text stays, in x_properties", async () => {
	const { app, vault } = makeApp();
	const group = { x_properties: { hidden: "behind the curtain" } };
	await download(app, [upsert(zel({ hidden: undefined, ...group }))], 7);
	assert.match(vault.contentAt(ZEL_NOTE) ?? "", /\nhidden: behind the curtain\n/);
	await download(app, [upsert(zel(group), 8)], 8);
	const content = vault.contentAt(ZEL_NOTE) ?? "";
	assert.match(fmOf(content), /\nx_properties: \{"hidden":"behind the curtain"\}\n/, content);
	assert.match(fmOf(content), /\nhidden: true\n/, content);
	assert.deepEqual(keptCopies(vault), [], "the pull's own note was copied");
	const parsed = await readElement(app, vault.getAbstractFileByPath(ZEL_NOTE) as unknown as TFile);
	assert.deepEqual(parsed?.fields.x_properties, { hidden: "behind the curtain" }, "the next save would not send the text back");
});

test("★ a hidden element arrives over a note with a bare `hidden:` line: the mark takes its place and no empty entry is moved into x_properties", async () => {
	const { app, vault } = makeApp();
	await download(app, [upsert(zel({ hidden: undefined }))], 7);
	const e = vault.files.get(ZEL_NOTE);
	if (!e) throw new Error("no note");
	e.content = e.content.replace("height: 182\n", "height: 182\nhidden:\n");
	await download(app, [upsert(zel({ change_seq: 8 }), 8)], 8);
	const content = vault.contentAt(ZEL_NOTE) ?? "";
	assert.match(fmOf(content), /\nhidden: true\n/, content);
	assert.ok(!/x_properties/.test(fmOf(content)), `an empty hidden was moved into the group:\n${content}`);
	const parsed = await readElement(app, vault.getAbstractFileByPath(ZEL_NOTE) as unknown as TFile);
	noHidden(parsed?.fields, "the next save's fields");
});

test("★ a world group entry hidden: null stays in the group (a bare hidden: line is never sent, so written as one the next save would drop it)", () => {
	const plain = apiDataToFrontmatter({ id: IRE, name: "Ireena", x_properties: { hidden: null, mood: "dark" } }, "character", IRE);
	assert.ok(!("hidden" in plain), JSON.stringify(plain));
	assert.deepEqual(plain.x_properties, { hidden: null });
	assert.deepEqual(frontmatterToPayloadFields(plain, "character"), { name: "Ireena", x_properties: { hidden: null, mood: "dark" } });
	// Over a hidden element too, the mark takes the top-level place and the null entry stays in the group.
	const both = apiDataToFrontmatter({ id: ZEL, name: "Zelraun", hidden: true, x_properties: { hidden: null, mood: "dark" } }, "character", ZEL);
	assert.equal(both.hidden, true);
	assert.deepEqual(both.x_properties, { hidden: null });
	assert.deepEqual(frontmatterToPayloadFields(both, "character"), { name: "Zelraun", x_properties: { hidden: null, mood: "dark" } });
});

test("★ a hidden element arrives over a note whose own hidden: text was typed and never saved: the text is in the Kept edits copy", async () => {
	const { app, vault } = makeApp();
	const { hidden: _h, ...visible } = zel();
	await download(app, [upsert(visible)], 7);
	const e = vault.files.get(ZEL_NOTE);
	if (!e) throw new Error("no note");
	e.content = e.content.replace("\nheight: 182\n", "\nheight: 182\nhidden: behind the curtain\n");
	await download(app, [upsert(zel(), 8)], 8);
	assert.match(fmOf(vault.contentAt(ZEL_NOTE) ?? ""), /\nhidden: true\n/);
	const copies = keptCopies(vault);
	assert.equal(copies.length, 1, JSON.stringify(copies));
	assert.match(vault.contentAt(copies[0]) ?? "", /\nhidden: behind the curtain\n/);
});

// --- the mark takes the place of a person's own `hidden: text` -----------------------

const T = "behind the curtain";
/** Zelraun as keel serves it while not hidden (no `hidden` key), with `over` on top. */
const visible = (over: Record<string, unknown> = {}) => {
	const { hidden: _h, ...rest } = zel(over);
	return rest;
};
const fmNow = (vault: MockVault) => fmOf(vault.contentAt(ZEL_NOTE) ?? "");
const groupOf = async (app: App) => (await readElement(app, (app.vault as unknown as MockVault).getAbstractFileByPath(ZEL_NOTE) as unknown as TFile))?.fields.x_properties;
/** Type into the note's front matter, below `height`. */
function typeProps(vault: MockVault, lines: string): void {
	const e = vault.files.get(ZEL_NOTE);
	if (!e) throw new Error("no note");
	e.content = e.content.replace("\nheight: 182\n", `\nheight: 182\n${lines}`);
}
/** The element as keel serves it on a read: every field of its type, the unset ones as keel's empty. */
const served = (el: Record<string, unknown>) => ({
	...Object.fromEntries(Object.entries(getCategorySchema("character") ?? {}).map(([k, def]) => [k, serverEmptyValue(def)])),
	...el,
});

test("★ case 1, group absent: the world's hidden: text the note held moves into its x_properties; nothing is copied", async () => {
	const { app, vault } = makeApp();
	await download(app, [upsert(visible({ x_properties: { hidden: T } }))], 7);
	assert.match(fmNow(vault), new RegExp(`\\nhidden: ${T}\\n`));
	await download(app, [upsert(zel(), 8)], 8);
	assert.match(fmNow(vault), /\nx_properties: \{"hidden":"behind the curtain"\}\nhidden: true\nupdated_at: /, fmNow(vault));
	assert.deepEqual(await groupOf(app), { hidden: T });
	assert.deepEqual(keptCopies(vault), []);
});

test("★ case 1, stable: the next pull changes nothing; a save sends nothing new, an edit alone; unhiding gives the property back", async () => {
	const { app, vault } = makeApp();
	await download(app, [upsert(visible({ x_properties: { hidden: T } }))], 7);
	await download(app, [upsert(zel(), 8)], 8);
	const after = vault.contentAt(ZEL_NOTE) ?? "";
	// The next pull, the element as it was.
	await download(app, [upsert(zel(), 9)], 9);
	assert.equal(vault.contentAt(ZEL_NOTE), after, "the next pull rewrote the note");
	assert.deepEqual(keptCopies(vault), []);
	// The next save: the world holds the group with the text.
	const server = { [ZEL]: served({ ...zel(), x_properties: { hidden: T } }) };
	const same = await harnessSave({ notes: { "Character/Zelraun.md": after }, save: "Character/Zelraun.md", server });
	assert.deepEqual(same.result, { ok: true, outcome: "unchanged" }, JSON.stringify(same.result) + same.notices.join(" | "));
	assert.deepEqual(same.sent, [], JSON.stringify(same.sent));
	const edited = await harnessSave({
		notes: { "Character/Zelraun.md": after.replace("A noble.", "A noble, edited.") },
		save: "Character/Zelraun.md",
		server,
		answer: { [ZEL]: { ...server[ZEL], description: "A noble, edited.", change_seq: 8 } },
	});
	assert.equal(edited.result.ok, true, JSON.stringify(edited.result));
	assert.deepEqual(edited.sent, [{ description: "A noble, edited." }]);
	// Nothing duplicated: the text once, in the group, in the saved note.
	const saved = edited.vault.contentAt("OnlyWorlds/Worlds/W/Elements/Character/Zelraun.md") ?? "";
	assert.equal(saved.split(T).length - 1, 1, saved);
	// And marked: the world's render of its answer is the note, so the next pull copies nothing.
	const seqs = JSON.parse(edited.vault.dotfiles.get("OnlyWorlds/Worlds/W/.ow-seq.json") ?? "{}") as Record<string, number>;
	assert.equal(seqs[markKey(ZEL)], noteMark(saved), saved);
	// Unhidden, the group arriving: the text is a property again, once, and the mark is gone.
	await download(app, [upsert(visible({ x_properties: { hidden: T } }), 10)], 10);
	assert.match(fmNow(vault), new RegExp(`\\nhidden: ${T}\\n`));
	assert.ok(!/x_properties|hidden: true/.test(fmNow(vault)), fmNow(vault));
	assert.deepEqual(keptCopies(vault), []);
});

test("★ case 1, unhidden with no group: the text stays in the note's x_properties, the mark goes, nothing is copied", async () => {
	const { app, vault } = makeApp();
	await download(app, [upsert(visible({ x_properties: { hidden: T } }))], 7);
	await download(app, [upsert(zel(), 8)], 8);
	await download(app, [upsert(visible(), 9)], 9);
	assert.ok(!/hidden: true/.test(fmNow(vault)), fmNow(vault));
	assert.deepEqual(await groupOf(app), { hidden: T });
	assert.deepEqual(keptCopies(vault), []);
});

test("★ case 2, group without hidden: a hidden: text typed into the note moves into its x_properties (and the edited note is copied)", async () => {
	const { app, vault } = makeApp();
	await download(app, [upsert(visible())], 7);
	typeProps(vault, `hidden: ${T}\n`);
	await download(app, [upsert(zel({ x_properties: { mood: "dark" } }), 8)], 8);
	assert.match(fmNow(vault), /\nmood: dark\n/);
	assert.deepEqual(await groupOf(app), { hidden: T, mood: "dark" });
	assert.equal(keptCopies(vault).length, 1);
});

test("case 2, group without hidden: the world's own entry, removed by the world, leaves the note as any removed entry does", async () => {
	const { app, vault } = makeApp();
	await download(app, [upsert(visible({ x_properties: { hidden: T, mood: "dark" } }))], 7);
	await download(app, [upsert(zel({ x_properties: { mood: "dark" } }), 8)], 8);
	assert.ok(!fmNow(vault).includes(T), fmNow(vault));
	assert.deepEqual(await groupOf(app), { mood: "dark" });
	assert.deepEqual(keptCopies(vault), []);
});

test("case 3, group with the same value: the text is in x_properties once, nothing is copied", async () => {
	const { app, vault } = makeApp();
	await download(app, [upsert(visible({ x_properties: { hidden: T } }))], 7);
	await download(app, [upsert(zel({ x_properties: { hidden: T } }), 8)], 8);
	assert.equal(fmNow(vault).split(T).length - 1, 1, fmNow(vault));
	assert.deepEqual(await groupOf(app), { hidden: T });
	assert.deepEqual(keptCopies(vault), []);
});

test("case 4, group with another value: the world's new value replaces its old one; a text typed and not saved is in the Kept edits copy", async () => {
	// The world changed its own entry: the note held the world's last value, as an unhidden pull replaces it.
	const a = makeApp();
	await download(a.app, [upsert(visible({ x_properties: { hidden: T } }))], 7);
	await download(a.app, [upsert(zel({ x_properties: { hidden: "in the cellar" } }), 8)], 8);
	assert.deepEqual(await groupOf(a.app), { hidden: "in the cellar" });
	assert.deepEqual(keptCopies(a.vault), []);
	// The person typed the text: the note differs from what the last pull wrote, so the pull copies it first.
	const b = makeApp();
	await download(b.app, [upsert(visible())], 7);
	typeProps(b.vault, `hidden: ${T}\n`);
	await download(b.app, [upsert(zel({ x_properties: { hidden: "in the cellar" } }), 8)], 8);
	assert.deepEqual(await groupOf(b.app), { hidden: "in the cellar" });
	const copies = keptCopies(b.vault);
	assert.equal(copies.length, 1);
	assert.match(b.vault.contentAt(copies[0]) ?? "", new RegExp(`\\nhidden: ${T}\\n`));
});

test("★ case 5, the note's own x_properties: the text joins it; one that already holds hidden keeps its own, the text in the Kept edits copy", async () => {
	const a = makeApp();
	await download(a.app, [upsert(visible())], 7);
	typeProps(a.vault, `hidden: ${T}\nx_properties:\n  mood: dark\n`);
	await download(a.app, [upsert(zel(), 8)], 8);
	assert.deepEqual(await groupOf(a.app), { mood: "dark", hidden: T });
	assert.match(fmNow(a.vault), /\nhidden: true\n/);
	const b = makeApp();
	await download(b.app, [upsert(visible())], 7);
	typeProps(b.vault, `hidden: ${T}\nx_properties:\n  hidden: mine\n`);
	await download(b.app, [upsert(zel(), 8)], 8);
	assert.deepEqual(await groupOf(b.app), { hidden: "mine" });
	const copies = keptCopies(b.vault);
	assert.equal(copies.length, 1);
	assert.match(b.vault.contentAt(copies[0]) ?? "", new RegExp(`\\nhidden: ${T}\\n`));
});

// --- every send path --------------------------------------------------------------

const ZEL_PULLED = (desc: string) =>
	`---\nname: Zelraun\nid: ${ZEL}\nheight: 182\nhidden: true\nchange_seq: 7\n---\n\n### Description\n\n${desc}\n`;

test("★ Save of an edited hidden element's note PATCHes the edit and no mark, not in x_properties either", async () => {
	const r = await harnessSave({
		notes: { "Character/Zelraun.md": ZEL_PULLED("A noble, edited.") },
		save: "Character/Zelraun.md",
		server: { [ZEL]: { name: "Zelraun", description: "A noble.", height: 182, hidden: true, change_seq: 7 } },
	});
	assert.equal(r.result.ok, true, JSON.stringify(r.result));
	assert.deepEqual(r.sent, [{ description: "A noble, edited." }]);
});

test("★ Save of a note never uploaded, carrying hidden: true, creates it with the mark: the element is made hidden, and the mark is no x_properties entry", async () => {
	const r = await harnessSave({ notes: { "Character/Zelraun.md": ZEL_PULLED("A noble.") }, save: "Character/Zelraun.md", feed: [], cursor: { cursor: "c1", head: 1 } });
	assert.equal(r.result.ok, true, JSON.stringify(r.result));
	assert.ok(r.calls.some((c) => c.startsWith("create")), r.calls.join(" | "));
	assert.equal(r.sent.length, 1);
	assert.equal(r.sent[0].hidden, true, JSON.stringify(r.sent[0]));
	assert.ok(!("x_hidden" in r.sent[0]) && !("hidden" in ((r.sent[0].x_properties as object | undefined) ?? {})), JSON.stringify(r.sent[0]));
});

test("★ Save's create-first /bulk sends a linked target's note with its mark", async () => {
	const r = await harnessSave({
		notes: {
			"Character/Ireena.md": `---\nname: Ireena\nid: ${IRE}\nfriends:\n  - "[[Kolyan]]"\n---\n\n### Description\n\nA noble.\n`,
			"Character/Kolyan.md": `---\nname: Kolyan\nid: ${KOL}\nhidden: true\n---\n\n### Description\n\nA burgomaster.\n`,
		},
		save: "Character/Ireena.md",
		server: { [IRE]: { name: "Ireena", description: "A noble." } },
	});
	assert.ok(r.calls.includes("bulk"), r.calls.join(" | "));
	const kol = r.sent.find((b) => b.id === KOL);
	assert.equal(kol?.hidden, true, JSON.stringify(kol));
	assert.ok(!("x_hidden" in (kol ?? {})), JSON.stringify(kol));
});

test("★ auto-sync's save of a note carrying the mark sends no mark", async () => {
	const { app, vault } = makeApp();
	await vault.seed("OnlyWorlds/Worlds/W/World.md", "- **API Key:** ow_k_test\n");
	const file = await vault.seed("OnlyWorlds/Worlds/W/Elements/Character/Zelraun.md", ZEL_PULLED("A noble, edited."));
	(app as unknown as { workspace: unknown }).workspace = { getActiveFile: () => file, openLinkText: async () => {} };
	const sent: Record<string, unknown>[] = [];
	const client = {
		getWorld: async () => ({ id: WID }),
		changesWalk: async () => ({ changes: [], cursor: null, head: 0 }),
		get: async (_t: string, id: string) => {
			if (id === ZEL) return { id, name: "Zelraun", description: "A noble.", height: 182, hidden: true, change_seq: 7 };
			throw new V2ApiError(404, "not_found", "API Error 404", null);
		},
		create: async (_t: string, body: Record<string, unknown>) => (sent.push(body), body),
		update: async (_t: string, _id: string, body: Record<string, unknown>) => (sent.push(body), {}),
	};
	const plugin = { settings: { apiKey: "", debounceMs: 5, autoSync: true }, setSyncStatus: () => {}, buildV2Client: async () => client };
	const engine = new AutoSyncEngine(app as App, plugin as never);
	(engine as unknown as { scheduleSync(f: unknown): void }).scheduleSync(file);
	await new Promise((r) => setTimeout(r, 60));
	assert.deepEqual(sent, [{ description: "A noble, edited." }]);
});

test("★ Upload sends no mark in a PATCH and the mark in a /bulk create", async () => {
	const r = await harnessUpload({
		notes: {
			"Character/Zelraun.md": ZEL_PULLED("A noble, edited."),
			"Character/Kolyan.md": `---\nname: Kolyan\nid: ${KOL}\nhidden: true\n---\n\n### Description\n\nA burgomaster.\n`,
		},
		changes: [upsert(zel())],
		answer: true,
	});
	noHidden(r.patches[ZEL], "the PATCH");
	assert.equal(r.bulkSent.find((b) => b.id === KOL)?.hidden, true, JSON.stringify(r.bulkSent));
});

test("★ Copy World's data carries the mark at the top level of the element (a world moved by the clipboard stays hidden when taken online), not inside x_properties", async () => {
	const { app, vault } = makeApp();
	await vault.seed("OnlyWorlds/Worlds/W/World.md", "- **API Key:** ow_k_test\n- **Name:** W\n");
	await vault.seed("OnlyWorlds/Worlds/W/Elements/Character/Zelraun.md", ZEL_PULLED("A noble."));
	const host = { settings: { hiddenOnServer: {} } };
	const data = (await new CopyWorldCommand(app as App, {} as never, new WorldService(app as App), host).collectWorldData("OnlyWorlds/Worlds/W")) as Record<string, Record<string, unknown>[]>;
	const copied = (data.Character ?? []).find((e) => e.id === ZEL);
	assert.equal(copied?.hidden, true, JSON.stringify(copied));
	assert.ok(!("hidden" in ((copied?.x_properties as object | undefined) ?? {})), "the mark rode inside x_properties");
	assert.ok(!("x_hidden" in (copied ?? {})), JSON.stringify(copied));
});

// --- the save's mark --------------------------------------------------------------

test("★ a saved hidden element's note, as the pull wrote it, is marked when the world answers with the mark", async () => {
	const note = `---\nname: Zelraun\nid: ${ZEL}\ntags:\n  - court\nhidden: true\nchange_seq: 7\n---\n\n### Description\n\nA noble, edited.\n` +
		"\n### Physicality\n\n\n### Mentality\n\n\n### Background\n\n\n### Motivations\n\n\n### Reputation\n\n\n";
	const whole = { ...Object.fromEntries(Object.keys(getCategorySchema("character") ?? {}).map((k) => [k, null])), id: ZEL, name: "Zelraun" };
	const r = await harnessSave({
		notes: { "Character/Zelraun.md": note, "~/.ow-seq.json": JSON.stringify({ [ZEL]: 7, [markKey(ZEL)]: 1 }) },
		save: "Character/Zelraun.md",
		server: { [ZEL]: { name: "Zelraun", description: "A noble.", physicality: "", mentality: "", background: "", motivations: "", reputation: "", hidden: true, change_seq: 7 } },
		answer: { [ZEL]: { ...whole, description: "A noble, edited.", hidden: true, change_seq: 8 } },
	});
	assert.deepEqual(r.sent, [{ description: "A noble, edited." }]);
	const bytes = r.vault.contentAt("OnlyWorlds/Worlds/W/Elements/Character/Zelraun.md") ?? "";
	const seqs = JSON.parse(r.vault.dotfiles.get("OnlyWorlds/Worlds/W/.ow-seq.json") ?? "{}") as Record<string, number>;
	assert.equal(seqs[markKey(ZEL)], noteMark(bytes), "the note was not marked: the next pull would copy it\n" + bytes);
});

// --- the folder ---------------------------------------------------------------------

type Plan = { files: { rel: string; content: string }[] };
async function exported(app: App, world: string): Promise<Record<string, unknown>[]> {
	const plan = await (new ExportFolderCommand(app as never) as unknown as { planFiles(w: string, id: string): Promise<Plan> }).planFiles(world, WID);
	return plan.files.filter((f) => f.rel.startsWith("elements/")).map((f) => JSON.parse(f.content) as Record<string, unknown>);
}

test("★ the folder export writes hidden: true for a note that carries it, and nothing for one that does not", async () => {
	const { app, vault } = makeApp();
	await download(app, [upsert(zel()), upsert({ type: "character", id: IRE, name: "Ireena", description: "", change_seq: 3 })], 7);
	const bodies = await exported(app, "Barovia");
	assert.equal(bodies.find((b) => b.id === ZEL)?.hidden, true, JSON.stringify(bodies));
	const ire = bodies.find((b) => b.id === IRE);
	assert.ok(ire && !("hidden" in ire), JSON.stringify(ire));
	void vault;
});

test("★ a folder -> vault -> folder round trip keeps hidden: true in the note and the file, and adds it to no other element", async () => {
	const { app, vault } = makeApp();
	await vault.seed("in/b/world.json", JSON.stringify({ id: WID, name: "Barovia" }));
	await vault.seed("in/b/elements/character/zelraun.json", JSON.stringify({ id: ZEL, type: "character", name: "Zelraun", description: "A noble.", hidden: true, change_seq: 7 }));
	await vault.seed("in/b/elements/character/ireena.json", JSON.stringify({ id: IRE, type: "character", name: "Ireena", description: "", change_seq: 3 }));
	await (new ImportFolderCommand(app) as unknown as { importFolder(d: string): Promise<void> }).importFolder("in/b");
	assert.match(vault.contentAt(ZEL_NOTE) ?? "", /\nhidden: true\n/, "the imported note does not carry the mark");
	assert.ok(!/\nhidden:/.test(vault.contentAt("OnlyWorlds/Worlds/Barovia/Elements/Character/Ireena.md") ?? ""));
	const bodies = await exported(app, "Barovia");
	assert.equal(bodies.find((b) => b.id === ZEL)?.hidden, true, JSON.stringify(bodies));
	const ire = bodies.find((b) => b.id === IRE);
	assert.ok(ire && !("hidden" in ire), JSON.stringify(ire));
});

test("★ the import keeps the mark with the element; an older import's carried mark goes out as received", () => {
	const { payload, carried } = parseFolderElementBody({ id: ZEL, type: "character", name: "Zelraun", hidden: true, change_seq: 7 }, "");
	assert.equal(payload.hidden, true);
	assert.deepEqual(carried, { change_seq: 7 });
	// An older import carried it and the note never held it: it goes out, so an upgrade never un-hides an element.
	const body = buildFolderElementBody("character", { id: ZEL, name: "Zelraun" }, { hidden: true, change_seq: 7 });
	assert.equal(body.hidden, true);
	assert.equal(body.change_seq, 7);
});

/** A folder an older import made: the note holds no mark, the sidecar's copy of the element carries `hidden: true`. */
async function olderImport(): Promise<{ app: App; vault: MockVault }> {
	const { app, vault } = makeApp();
	await vault.seed("in/b/world.json", JSON.stringify({ id: WID, name: "Barovia" }));
	await vault.seed("in/b/elements/character/zelraun.json", JSON.stringify({ id: ZEL, type: "character", name: "Zelraun", description: "A noble.", change_seq: 7 }));
	await vault.seed("in/b/elements/character/ireena.json", JSON.stringify({ id: IRE, type: "character", name: "Ireena", description: "", change_seq: 3 }));
	await (new ImportFolderCommand(app) as unknown as { importFolder(d: string): Promise<void> }).importFolder("in/b");
	const sidecar = await readFolderSidecar(app, "Barovia");
	sidecar.elements = { ...(sidecar.elements ?? {}), [ZEL]: { ...(sidecar.elements?.[ZEL] ?? {}), hidden: true } };
	await writeFolderSidecar(app, "Barovia", sidecar);
	assert.ok(!/\nhidden:/.test(vault.contentAt(ZEL_NOTE) ?? ""), "the older import's note holds a mark");
	return { app, vault };
}

test("★ an older import's note that says nothing about hidden exports the carried mark; one that holds the mark says it once; a note that says false is not hidden", async () => {
	const { app, vault } = await olderImport();
	// Nothing said: the carried mark goes out, and on no other element.
	const silent = await exported(app, "Barovia");
	assert.equal(silent.find((b) => b.id === ZEL)?.hidden, true, JSON.stringify(silent));
	assert.ok(!("hidden" in (silent.find((b) => b.id === IRE) ?? {})));
	// The pull's own line (the world still hides it): once, not twice.
	const e = vault.files.get(ZEL_NOTE);
	if (!e) throw new Error("no note");
	const plain = e.content;
	e.content = plain.replace(/^---\n/, "---\nhidden: true\n");
	const said = await exported(app, "Barovia");
	assert.equal(said.find((b) => b.id === ZEL)?.hidden, true);
	// The note says it is not hidden (a line typed; the pull never writes false and removes it at the next Download): the carried copy does not override it.
	e.content = plain.replace(/^---\n/, "---\nhidden: false\n");
	const unhidden = await exported(app, "Barovia");
	assert.ok(!("hidden" in (unhidden.find((b) => b.id === ZEL) ?? {})), JSON.stringify(unhidden.find((b) => b.id === ZEL)));
});
