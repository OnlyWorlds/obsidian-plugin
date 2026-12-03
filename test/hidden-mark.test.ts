/**
 * The hidden mark on a note: keel serves `hidden: true` on an element its owner hid, to the readers who still see it
 * (the owner's pull), and leaves the key out otherwise. The note of such an element carries the property
 * `hidden: true`, and the mark goes back to the folder as it came. It is the profile's key, never a person's own.
 *
 * - The pull writes it, just above the server's seven, and takes it away when the element arrives unhidden.
 * - No send path sends it from a note: not Save (update, create, the create-first /bulk), not auto-sync, not Upload
 *   (PATCH and /bulk), not Copy's data; nor does it ride inside `x_properties`.
 * - The folder export writes it from the note; Import puts it in the note, not the carried copy, so a round trip
 *   keeps it and never adds it.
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
import { apiDataToFrontmatter, frontmatterToPayloadFields, getCategorySchema } from "../vault/element-transform";
import { buildFolderElementBody, parseFolderElementBody } from "../vault/folder-format";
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

test("★ Save of a note never uploaded, carrying hidden: true, creates it without the mark (keel would create it hidden)", async () => {
	const r = await harnessSave({ notes: { "Character/Zelraun.md": ZEL_PULLED("A noble.") }, save: "Character/Zelraun.md", feed: [], cursor: { cursor: "c1", head: 1 } });
	assert.equal(r.result.ok, true, JSON.stringify(r.result));
	assert.ok(r.calls.some((c) => c.startsWith("create")), r.calls.join(" | "));
	assert.equal(r.sent.length, 1);
	noHidden(r.sent[0], "create");
});

test("★ Save's create-first /bulk sends a linked target's note without its mark", async () => {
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
	noHidden(kol, "the /bulk target");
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

test("★ Upload sends neither a PATCH nor a /bulk create with the mark", async () => {
	const r = await harnessUpload({
		notes: {
			"Character/Zelraun.md": ZEL_PULLED("A noble, edited."),
			"Character/Kolyan.md": `---\nname: Kolyan\nid: ${KOL}\nhidden: true\n---\n\n### Description\n\nA burgomaster.\n`,
		},
		changes: [upsert(zel())],
		answer: true,
	});
	noHidden(r.patches[ZEL], "the PATCH");
	noHidden(r.bulkSent.find((b) => b.id === KOL), "the /bulk create");
});

test("★ Copy World's data carries no mark, not inside x_properties either", async () => {
	const { app, vault } = makeApp();
	await vault.seed("OnlyWorlds/Worlds/W/World.md", "- **API Key:** ow_k_test\n- **Name:** W\n");
	await vault.seed("OnlyWorlds/Worlds/W/Elements/Character/Zelraun.md", ZEL_PULLED("A noble."));
	const host = { settings: { hiddenOnServer: {} } };
	const data = (await new CopyWorldCommand(app as App, {} as never, new WorldService(app as App), host).collectWorldData("OnlyWorlds/Worlds/W")) as Record<string, Record<string, unknown>[]>;
	const copied = (data.Character ?? []).find((e) => e.id === ZEL);
	noHidden(copied, "Copy World");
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

test("★ the import keeps the mark with the element, not in the carried copy; a carried mark (an older import's) is not written", () => {
	const { payload, carried } = parseFolderElementBody({ id: ZEL, type: "character", name: "Zelraun", hidden: true, change_seq: 7 }, "");
	assert.equal(payload.hidden, true);
	assert.deepEqual(carried, { change_seq: 7 });
	// The note no longer holds the mark (a pull unhid it): what an older import carried does not bring it back.
	const body = buildFolderElementBody("character", { id: ZEL, name: "Zelraun" }, { hidden: true, change_seq: 7 });
	assert.ok(!("hidden" in body), JSON.stringify(body));
	assert.equal(body.change_seq, 7);
});
