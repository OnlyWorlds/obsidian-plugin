/**
 * The rules that replace guessing (round 6): an old span note is a note of
 * the plugin's old layout and nothing else; Copy writes over only a note it
 * marked as its own; Update never chooses between two prose copies of a
 * field; Copy and Upload read a note's identity from its own bytes; Update
 * checks each note again when the confirmed run starts. Built on a cold read's
 * reproductions; each runs through the real command and an in-memory vault.
 */
import "./support/obsidian-shim"; // MUST stay first: routes `obsidian` to the mock
import "./support/bare-paths";
import { test } from "node:test";
import assert from "node:assert/strict";
import type { App, TFile } from "obsidian";
import { makeApp, __modals, __notices, type MockVault } from "./support/obsidian-mock";
import { harnessUpload } from "./support/upload-harness";
import { harnessSave } from "./support/save-harness";
import { elementNoteType, readElement } from "../vault/element-file";
import { W, E } from "./support/four-notes";
import { MigrateWorldCommand } from "../Commands/MigrateWorldCommand";
import { UpdateWorldFormatCommand } from "../Commands/UpdateWorldFormatCommand";
import { CopyWorldCommand, COPY_OUTPUT_MARKER } from "../Commands/CopyWorldCommand";
import { WorldService } from "../Scripts/WorldService";

const A = "019e0000-0000-7000-8000-0000000000a1";

const FIELD = (label: string, value: string, cls = "text-field", tip = "Text") =>
	`- <span class="${cls}" data-tooltip="${tip}">${label}</span>: ${value}`;

type MigrationReport = { converted: string[]; failed: { path: string; reason: string }[]; left: { path: string; reason: string }[] };
async function migrate(app: App): Promise<MigrationReport | null> {
	__modals.length = 0;
	__notices.length = 0;
	await (new MigrateWorldCommand(app) as unknown as { migrateWorld(w: string): Promise<void> }).migrateWorld("W");
	return (__modals.at(-1) as unknown as { result?: MigrationReport } | undefined)?.result ?? null;
}
async function seedAll(vault: MockVault, notes: Record<string, string>): Promise<void> {
	await vault.seed(`${W}/World.md`, "# World Overview: W\n\n- **Name:** W\n");
	for (const [p, t] of Object.entries(notes)) await vault.seed(p, t);
}
function assertUnchanged(vault: MockVault, notes: Record<string, string>): void {
	for (const [p, t] of Object.entries(notes)) assert.equal(vault.contentAt(p), t, `${p} was rewritten:\n${vault.contentAt(p)}`);
}
async function copyData(app: App): Promise<Record<string, Record<string, unknown>[]>> {
	// null: nothing was copied (every element note is still in the old layout), so no data and a notice.
	return ((await new CopyWorldCommand(app, {} as never, new WorldService(app)).collectWorldData(W)) ?? {}) as Record<string, Record<string, unknown>[]>;
}

// --- 1 an old span note is the plugin's old layout and nothing else ---------------------------

const WITH_EXAMPLE = [
	"## Base",
	FIELD("Id", A),
	FIELD("Name", "Bob"),
	FIELD("Description", "My actual chapter."),
	"Example: `" + FIELD("Description", "EXAMPLE ONLY") + "`",
	"",
].join("\n");

test("★ a note with old span lines and a line of anything else is the person's own: never copied, uploaded or migrated as an element", async () => {
	const { app, vault } = makeApp();
	const notes = { [`${E}/Character/Bob.md`]: WITH_EXAMPLE };
	await seedAll(vault, notes);
	const data = await copyData(app);
	assert.deepEqual(data.Character, [], "Copy: " + JSON.stringify(data.Character));
	const up = await harnessUpload({ notes: { "Character/Bob.md": WITH_EXAMPLE }, changes: [] });
	assert.deepEqual([...up.bulkSent, ...Object.values(up.patches)], [], "Upload: " + JSON.stringify(up));
	const r = await migrate(app);
	assertUnchanged(vault, notes);
	assert.deepEqual(r?.converted ?? [], [], JSON.stringify(r));
	const named = (r?.left ?? []).some((l) => l.path === `${E}/Character/Bob.md`) || __notices.some((n) => n.includes(`${E}/Character/Bob.md`));
	assert.ok(named, "an old-looking note left without a word: " + JSON.stringify(r) + " " + __notices.join(" | "));
});

const ESCAPED = ["## Base", FIELD("Id", A), FIELD("Name", "Bob"), FIELD("Description", "Carved a literal \\` in stone."), FIELD("Physicality", "Carries a \\` shaped staff.", "string"), ""].join("\n");

test("★ Migrate reads an old note's every field, a backtick in a value included; Copy and Upload leave the note out whole and name it", async () => {
	const { app, vault } = makeApp();
	await seedAll(vault, { [`${E}/Character/Bob.md`]: ESCAPED });
	const data = await copyData(app);
	assert.deepEqual(data.Character ?? [], [], "Copy: " + JSON.stringify(data.Character));
	assert.ok(__notices.some((n) => /Character "Bob" was not copied: it is still in the old layout\. Run Migrate world first/.test(n)), __notices.join(" | "));
	assert.ok(__notices.some((n) => /Nothing was copied: every element note is still in the old layout/.test(n)), __notices.join(" | "));
	const up = await harnessUpload({ notes: { "Character/Bob.md": ESCAPED }, changes: [] });
	assert.deepEqual([...up.bulkSent, ...Object.values(up.patches)], [], "Upload: " + JSON.stringify(up));
	assert.ok(up.notices.some((n) => /still in the old layout and not sent: .*Character "Bob"/.test(n)), up.notices.join(" | "));
	const r = await migrate(app);
	assert.deepEqual(r?.converted, [`${E}/Character/Bob.md`], JSON.stringify(r));
	assert.match(vault.contentAt(`${E}/Character/Bob.md`) ?? "", /Carries a \\` shaped staff\./);
});

// --- 2 Migrate writes every field of an old note --------------------------------------------

test("★ Migrate writes every text field of an old note into its body, and one its type no longer has as a section of its own", async () => {
	const { app, vault } = makeApp();
	const path = `${E}/Character/Bob.md`;
	await seedAll(vault, {
		[path]: ["## Base", FIELD("Id", A), FIELD("Name", "Bob"), FIELD("Description", "A man."), "", "## Constitution", FIELD("Physicality", "Carries a \\` shaped staff.", "string"), FIELD("Psychology", "Restless.", "text-field"), ""].join("\n"),
	});
	const r = await migrate(app);
	assert.deepEqual(r?.converted, [path], JSON.stringify(r));
	const text = vault.contentAt(path) ?? "";
	assert.match(text, /### Physicality\n\nCarries a \\` shaped staff\./, text);
	assert.match(text, /### Psychology\n\nRestless\./, text);
	assert.match(text, /### Description\n\nA man\./, text);
});

// --- 3 Copy writes over only a note it marked as its own ---------------------------------------

function withClipboard(): void {
	Object.defineProperty(globalThis, "navigator", { value: { clipboard: { writeText: async () => {} } }, configurable: true, writable: true });
}

test("★ Copy world writes World Data File.md only when it is absent or carries Copy's own marker on its first line", async () => {
	withClipboard();
	const { app, vault } = makeApp();
	const chapter = '{"World":{"chapter":"The only copy of my chapter"}}';
	await seedAll(vault, { [`${W}/World Data File.md`]: chapter });
	const copy = new CopyWorldCommand(app, {} as never, new WorldService(app));
	__notices.length = 0;
	await copy.copyWorldData("W");
	assert.equal(vault.contentAt(`${W}/World Data File.md`), chapter, "a note Copy did not mark was overwritten");
	assert.ok(__notices.some((n) => /World Data File/.test(n) && /not overwritten/.test(n)), __notices.join(" | "));
	// absent: written, its first line the marker; then that note is Copy's to write again
	await app.vault.delete(app.vault.getAbstractFileByPath(`${W}/World Data File.md`)!);
	await copy.copyWorldData("W");
	const first = vault.contentAt(`${W}/World Data File.md`) ?? "";
	assert.equal(first.split("\n")[0], COPY_OUTPUT_MARKER, first.slice(0, 200));
	await app.vault.modify(app.vault.getAbstractFileByPath(`${W}/World Data File.md`) as TFile, `${COPY_OUTPUT_MARKER}\n{"old": true}`);
	await copy.copyWorldData("W");
	assert.doesNotMatch(vault.contentAt(`${W}/World Data File.md`) ?? "", /"old"/);
});

// --- 4 Update never chooses between two prose copies --------------------------------------------

async function update(app: App): Promise<void> {
	__notices.length = 0;
	const cmd = new UpdateWorldFormatCommand(app) as unknown as { buildPlan(w: string): Promise<unknown>; apply(p: unknown): Promise<void> };
	await cmd.apply(await cmd.buildPlan("W"));
}

test("★ Update world format refuses a text property beside a section of the same field, an empty section too", async () => {
	const { app, vault } = makeApp();
	const notes = { [`${W}/Drafts/Kai.md`]: `---\nid: ${A}\ntype: character\nname: Kai\nphysicality: "The only copy of my portrait"\n---\n\n### Description\n\nA guard.\n\n### Physicality\n\n` };
	await seedAll(vault, notes);
	await update(app);
	assertUnchanged(vault, notes);
	assert.ok(__notices.some((n) => /Kai not updated/.test(n)), __notices.join(" | "));
});

test("★ Update world format refuses a text property when the body holds prose outside every section", async () => {
	const { app, vault } = makeApp();
	const notes = { [`${W}/Drafts/Zel.md`]: `---\nid: ${A}\ntype: character\nname: Zel\ndescription: Summary\n---\n\nMy only preamble chapter.\n\n### Description\n\nSummary\n` };
	await seedAll(vault, notes);
	await update(app);
	assertUnchanged(vault, notes);
	assert.ok(__notices.some((n) => /Zel not updated/.test(n)), __notices.join(" | "));
});

// --- 5 Copy and Upload read identity from the note's bytes --------------------------------------

test("★ Copy and Upload never take a note for an element by a stale metadata cache", async () => {
	const diary = `---\nid: false\n---\n\n### Description\n\nA new private chapter.\n`;
	const stale = { frontmatter: { id: A, name: "Diary", type: "character" } };
	const { app, vault, cache } = makeApp();
	await seedAll(vault, { [`${W}/Drafts/Diary.md`]: diary });
	const c = cache as unknown as { getFileCache(f: { path: string }): unknown };
	const get = c.getFileCache.bind(c);
	c.getFileCache = (f: { path: string }) => (f.path.endsWith("Diary.md") ? stale : get(f));
	const data = await copyData(app);
	assert.deepEqual(data.Character, [], "Copy: " + JSON.stringify(data.Character));
	const proto = (await import("./support/obsidian-mock")).MockMetadataCache.prototype as unknown as { getFileCache(f: { path: string }): unknown };
	const orig = proto.getFileCache;
	proto.getFileCache = function (this: unknown, f: { path: string }) {
		return f.path.endsWith("Diary.md") ? stale : orig.call(this, f);
	};
	try {
		const up = await harnessUpload({ notes: { "Character/Ireena.md": `---\nname: Ireena\nid: 019e0000-0000-7000-8000-0000000000b1\n---\n\n### Description\n\nA noble.\n`, "Drafts/Diary.md": diary }, changes: [] });
		const ids = [...up.bulkSent.map((e) => String(e.id)), ...Object.keys(up.patches)];
		assert.ok(!ids.includes(A), "Upload sent a note of the person's own under a stale cache's id: " + JSON.stringify(up.bulkSent));
	} finally {
		proto.getFileCache = orig;
	}
});

// --- 6 Update checks each note again when the confirmed run starts -------------------------------

test("★ Update world format leaves a note that stopped being an element after the plan was made", async () => {
	const { app, vault } = makeApp();
	const path = `${W}/Drafts/Kai.md`;
	await seedAll(vault, { [path]: `---\nid: ${A}\ntype: character\nname: Kai\n---\n\nA guard.\n` });
	const cmd = new UpdateWorldFormatCommand(app) as unknown as { buildPlan(w: string): Promise<{ notes: unknown[] }>; apply(p: unknown): Promise<void> };
	const plan = await cmd.buildPlan("W");
	assert.equal(plan.notes.length, 1);
	const mine = `---\nid: false\ntype: character\nname: Kai\n---\n\nA guard.\n`;
	await app.vault.modify(app.vault.getAbstractFileByPath(path) as TFile, mine);
	__notices.length = 0;
	await cmd.apply(plan);
	assert.equal(vault.contentAt(path), mine, "a note that is no element any more was rewritten");
	assert.ok(__notices.some((n) => /Kai not updated/.test(n)), __notices.join(" | "));
});

// --- 7 text above the first section beside a Description section -------------------------------

test("★ Update world format refuses a note with text above its first section and a Description section, and names it", async () => {
	const { app, vault } = makeApp();
	const notes = { [`${E}/Character/Pell.md`]: `---\nname: Pell\nid: ${A}\n---\n\nMy preamble, the only copy.\n\n### Description\n\nA guard.\n` };
	await seedAll(vault, notes);
	await update(app);
	assertUnchanged(vault, notes);
	assert.ok(__notices.some((n) => /Pell not updated/.test(n)), __notices.join(" | "));
});

// --- 8 Save reads a note only through the one reader: no fallback of its own ------------------

const B = "019e0000-0000-7000-8000-0000000000b2";
const RESEARCH = [
	"Private research.",
	"",
	"```markdown",
	"## Base",
	FIELD("Id", A),
	FIELD("Name", "Example"),
	FIELD("Description", "EXAMPLE ONLY"),
	"```",
	"",
	"My conclusion.",
	"",
].join("\n");
const BOB = `---\nname: Bob\nid: ${A}\n---\n\n### Description\n\nBob's real chapter.\n`;
const OLD = (id: string, name: string, description: string) => ["## Base", FIELD("Id", id), FIELD("Name", name), FIELD("Description", description), ""].join("\n");

test("★ Save sends nothing for a note of the person's own that quotes old span markup, by auto-sync or by hand", async () => {
	const notes = { "Character/Research.md": RESEARCH, "Character/Bob.md": BOB };
	const server = { [A]: { name: "Bob", description: "Bob's real chapter." } };
	const auto = await harnessSave({ notes, save: "Character/Research.md", server, manual: false });
	assert.deepEqual(auto.calls, [], "auto-sync called the server for a note of the person's own: " + auto.calls.join(" | "));
	assert.deepEqual(auto.sent, []);
	assert.deepEqual(auto.notices, [], "auto-sync spoke about a note of the person's own: " + auto.notices.join(" | "));
	assert.equal(auto.vault.contentAt(`${E}/Character/Bob.md`), BOB);
	assert.equal(auto.vault.contentAt(`${E}/Character/Research.md`), RESEARCH);
	const byHand = await harnessSave({ notes, save: "Character/Research.md", server, manual: true });
	assert.deepEqual(byHand.calls, [], byHand.calls.join(" | "));
	assert.ok(byHand.notices.some((n) => /not a valid OnlyWorlds element note/.test(n)), byHand.notices.join(" | "));
});

test("Save still saves a genuine old span note, and refuses one whose id another note holds before any call", async () => {
	const saved = await harnessSave({
		notes: { "Character/Old.md": OLD(B, "Old", "New text.") },
		save: "Character/Old.md",
		server: { [B]: { name: "Old", description: "Server text." } },
		manual: false,
	});
	assert.deepEqual(saved.calls, [`get character ${B}`, `update character ${B}`], saved.calls.join(" | ") + " :: " + saved.notices.join(" | "));
	assert.equal(saved.sent[0]?.description, "New text.", JSON.stringify(saved.sent));
	const twin = await harnessSave({
		notes: { "Character/Old.md": OLD(A, "Old", "New text."), "Character/Bob.md": BOB },
		save: "Character/Old.md",
		server: { [A]: { name: "Bob", description: "Bob's real chapter." } },
		manual: false,
	});
	assert.deepEqual(twin.calls, [], twin.calls.join(" | "));
	assert.ok(twin.notices.some((n) => /holds the same id/.test(n)), twin.notices.join(" | "));
	assert.equal(twin.vault.contentAt(`${E}/Character/Bob.md`), BOB);
});

// --- 9 Update leaves an old span note to Migrate ---------------------------------------------------

test("★ Update world format leaves an old span note byte for byte and names Migrate; Migrate then converts it, and a 3.0 note in the same run is updated", async () => {
	const { app, vault } = makeApp();
	const old = `${E}/Character/Old.md`;
	const kai = `${E}/Character/Kai.md`;
	const kaiText = `---\nname: Kai\nid: ${B}\nphysicality: Tall.\n---\n\nA guard.\n`;
	await seedAll(vault, { [old]: OLD(A, "Old", "Original."), [kai]: kaiText });
	await update(app);
	assert.equal(vault.contentAt(old), OLD(A, "Old", "Original."), `Update rewrote an old span note:\n${vault.contentAt(old)}`);
	assert.ok(__notices.some((n) => /Old not updated/.test(n) && /Migrate world notes to frontmatter/.test(n)), __notices.join(" | "));
	const updated = vault.contentAt(kai) ?? "";
	assert.notEqual(updated, kaiText, "the 3.0 note was not updated");
	assert.match(updated, /### Physicality\n\nTall\./, updated);
	assert.match(updated, /### Description\n\nA guard\./, updated);
	const r = await migrate(app);
	assert.deepEqual(r?.converted, [old], JSON.stringify(r));
	const read = await readElement(app, app.vault.getAbstractFileByPath(old) as TFile, { fromBytes: true });
	assert.equal(read?.id, A, vault.contentAt(old));
	assert.equal(read?.name, "Old");
	assert.equal(read?.fields.description, "Original.");
});

// --- 10 Copy and Upload read each note once, from its bytes -----------------------------------------

const C = "019e0000-0000-7000-8000-0000000000c3";
const CHAPTER = `---\nid: ${A}\nname: Chapter\ntype: narrative\n---\n\n### Story\n\nThe only copy of my chapter.\n`;
const OLD_TWIN = `---\nid: ${A}\nname: Old\ntype: narrative\n---\n\n### Story\n\nAn obsolete draft.\n`;
const SPAN_CHAPTER = ["## Base", FIELD("Id", A), FIELD("Name", "Chapter"), FIELD("Story", "The only copy of my chapter."), ""].join("\n");
const MISFILED = `---\nid: ${B}\nname: Misfiled\ntype: location\n---\n\n### Description\n\nIn the wrong drawer.\n`;
const STALE_TYPE = { frontmatter: { id: A, name: "Chapter", type: "character" } };
const NO_ID = { frontmatter: { name: "Chapter" } };
const holds = (data: Record<string, unknown>, id: string) =>
	Object.entries(data).filter(([k, v]) => k !== "World" && Array.isArray(v) && (v as { id?: unknown }[]).some((e) => e.id === id)).map(([k]) => k);
const pick = (entries: Record<string, unknown>, path: string) => Object.entries(entries).find(([end]) => path.endsWith(end))?.[1];

/** Copy's data, with the metadata cache answering `entries` (by the end of a note's path) in place of what the notes hold. */
async function copyWithCache(notes: Record<string, string>, entries: Record<string, unknown>) {
	const { app, vault, cache } = makeApp();
	await seedAll(vault, notes);
	const c = cache as unknown as { getFileCache(f: { path: string }): unknown };
	const get = c.getFileCache.bind(c);
	c.getFileCache = (f: { path: string }) => pick(entries, f.path) ?? get(f);
	__notices.length = 0;
	const data = await copyData(app);
	return { data, vault, notices: [...__notices] };
}

/** An upload, with the metadata cache answering `entries` the same way. */
async function uploadWithCache(notes: Record<string, string>, entries: Record<string, unknown>) {
	const proto = (await import("./support/obsidian-mock")).MockMetadataCache.prototype as unknown as { getFileCache(f: { path: string }): unknown };
	const orig = proto.getFileCache;
	proto.getFileCache = function (this: unknown, f: { path: string }) {
		return pick(entries, f.path) ?? orig.call(this, f);
	};
	try {
		return await harnessUpload({ notes, changes: [] });
	} finally {
		proto.getFileCache = orig;
	}
}
const sentIds = (up: Awaited<ReturnType<typeof harnessUpload>>) => [...up.bulkSent.map((e) => String(e.id)), ...Object.keys(up.patches)];

test("★ Copy world takes a note's type from its bytes alone: a stale cache's type changes nothing, and a type property in a type folder is still the folder's", async () => {
	const notes = { [`${W}/Drafts/Chapter.md`]: CHAPTER, [`${E}/Character/Misfiled.md`]: MISFILED };
	const r = await copyWithCache(notes, { "Drafts/Chapter.md": STALE_TYPE });
	assert.deepEqual(holds(r.data, A), ["Narrative"], "Copy: " + JSON.stringify(r.data));
	assert.equal((r.data.Narrative[0] as { story?: unknown }).story, "The only copy of my chapter.");
	assert.ok(!r.notices.some((n) => /Chapter/.test(n)), r.notices.join(" | "));
	assert.deepEqual(holds(r.data, B), ["Character"], "Misfiled: " + JSON.stringify(r.data));
	assertUnchanged(r.vault, notes);
});

test("★ Copy world copies a note whose bytes hold an id and a type though the cache shows no id", async () => {
	const r = await copyWithCache({ [`${W}/Drafts/Chapter.md`]: CHAPTER }, { "Drafts/Chapter.md": NO_ID });
	assert.deepEqual(holds(r.data, A), ["Narrative"], "Copy: " + JSON.stringify(r.data));
});

test("★ Copy world refuses both notes that hold one id, whatever the cache says of either", async () => {
	const r = await copyWithCache({ [`${E}/Drafts/Chapter.md`]: CHAPTER, [`${E}/Archive/Old.md`]: OLD_TWIN }, { "Drafts/Chapter.md": STALE_TYPE });
	assert.deepEqual(holds(r.data, A), [], "Copy: " + JSON.stringify(r.data));
	assert.ok(r.notices.some((n) => /"Chapter" not copied: another note holds the same id/.test(n)), r.notices.join(" | "));
	assert.ok(r.notices.some((n) => /"Old" not copied: another note holds the same id/.test(n)), r.notices.join(" | "));
});

test("★ Copy world copies no element from an old span note, outside the type folders or in one; the one in its type folder is named", async () => {
	const r = await copyWithCache(
		{ [`${W}/Drafts/Chapter.md`]: SPAN_CHAPTER, [`${E}/Character/Real.md`]: OLD(C, "Real", "A real old note.") },
		{ "Drafts/Chapter.md": STALE_TYPE },
	);
	assert.deepEqual(holds(r.data, A), [], "Copy: " + JSON.stringify(r.data));
	assert.deepEqual(holds(r.data, C), [], "Real: " + JSON.stringify(r.data));
	assert.ok(r.notices.some((n) => /Character "Real" was not copied: it is still in the old layout/.test(n)), r.notices.join(" | "));
	assert.ok(!r.notices.some((n) => /Chapter/.test(n)), "a note outside the type folders is the person's own: " + r.notices.join(" | "));
});

test("★ Upload world takes a note's type from its bytes alone: a stale cache's type changes nothing, and a type property in a type folder is still the folder's", async () => {
	const up = await uploadWithCache({ "Drafts/Chapter.md": CHAPTER, "Character/Misfiled.md": MISFILED }, { "Drafts/Chapter.md": STALE_TYPE });
	assert.equal(up.bulkTypes[A], "narrative", JSON.stringify(up.bulkTypes) + " " + up.notices.join(" | "));
	assert.equal(up.bulkSent.find((e) => e.id === A)?.story, "The only copy of my chapter.");
	assert.equal(up.bulkTypes[B], "character", JSON.stringify(up.bulkTypes));
});

test("★ Upload world sends a note whose bytes hold an id and a type though the cache shows no id", async () => {
	const up = await uploadWithCache({ "Drafts/Chapter.md": CHAPTER }, { "Drafts/Chapter.md": NO_ID });
	assert.equal(up.bulkTypes[A], "narrative", JSON.stringify(up.bulkTypes) + " " + up.notices.join(" | "));
});

test("★ Upload world sends neither of two notes that hold one id, whatever the cache says of either", async () => {
	const up = await uploadWithCache({ "Drafts/Chapter.md": CHAPTER, "Archive/Old.md": OLD_TWIN }, { "Drafts/Chapter.md": STALE_TYPE });
	assert.ok(!sentIds(up).includes(A), "Upload sent a note whose id another note holds: " + JSON.stringify(up.bulkSent));
	assert.ok(up.notices.some((n) => /another note holds the same id/.test(n)), up.notices.join(" | "));
});

test("★ Upload world sends no element from an old span note, outside the type folders or in one; the one in its type folder is named", async () => {
	const up = await uploadWithCache({ "Drafts/Chapter.md": SPAN_CHAPTER, "Character/Real.md": OLD(C, "Real", "A real old note.") }, { "Drafts/Chapter.md": STALE_TYPE });
	assert.ok(!sentIds(up).includes(A), "Upload sent an old span note outside the type folders: " + JSON.stringify(up.bulkTypes));
	assert.ok(!sentIds(up).includes(C), "Upload sent an old span note: " + JSON.stringify(up.bulkSent));
	assert.ok(up.notices.some((n) => /still in the old layout and not sent: .*Character "Real"/.test(n)), up.notices.join(" | "));
});

// --- 11 Copy and Upload count duplicate ids before any other refusal --------------------------------

const D = "019e0000-0000-7000-8000-0000000000d4";
const FENCED = (id: string) => `---\nid: ${id}\nname: Fenced\n---\n\n### Description\n\nA.\n\n### Background\n\n~~~\ncode\n\n### Physicality\n\nTall.\n`;
const CONFLICT = `---\nid: ${A}\nname: Moody\nmood: tense\nx_properties:\n  mood: calm\n---\n\n### Description\n\nA.\n`;
const CLEAN = (id: string, name: string) => `---\nid: ${id}\nname: ${name}\n---\n\n### Description\n\nClean.\n`;

/** An upload, with every failure the summary lists (the notice names the first; the console holds them all). */
async function uploadFailures(notes: Record<string, string>) {
	const failures: string[] = [];
	const orig = console.error;
	console.error = (...args: unknown[]) => {
		if (args[0] === "Upload failures:" && Array.isArray(args[1])) failures.push(...(args[1] as string[]));
	};
	try {
		const up = await harnessUpload({ notes, changes: [] });
		return { up, failures };
	} finally {
		console.error = orig;
	}
}

test("★ Copy world refuses both notes that hold one id when one of them is also refused for an open fence; a fenced note alone is refused for its fence", async () => {
	const r = await copyWithCache({ [`${E}/Character/Fenced.md`]: FENCED(A), [`${E}/Character/Twin.md`]: CLEAN(A, "Twin") }, {});
	assert.deepEqual(holds(r.data, A), [], "Copy: " + JSON.stringify(r.data));
	assert.ok(r.notices.some((n) => /"Fenced" not copied: another note holds the same id/.test(n)), r.notices.join(" | "));
	assert.ok(r.notices.some((n) => /"Twin" not copied: another note holds the same id/.test(n)), r.notices.join(" | "));
	const alone = await copyWithCache({ [`${E}/Character/Fenced.md`]: FENCED(D), [`${E}/Character/Clean.md`]: CLEAN(C, "Clean") }, {});
	assert.deepEqual(holds(alone.data, D), [], "Copy: " + JSON.stringify(alone.data));
	assert.ok(alone.notices.some((n) => /Fenced not copied: the code fence/.test(n)), alone.notices.join(" | "));
	assert.deepEqual(holds(alone.data, C), ["Character"], "Clean: " + JSON.stringify(alone.data));
});

test("★ Upload world sends neither of two notes that hold one id when one is also refused for an open fence or an own-property conflict; a fenced note alone is refused for its fence", async () => {
	for (const [label, other] of [["fence", FENCED(A)], ["own-property conflict", CONFLICT]] as const) {
		const { up, failures } = await uploadFailures({ "Character/Other.md": other, "Character/Twin.md": CLEAN(A, "Twin") });
		assert.ok(!sentIds(up).includes(A), `${label}: Upload sent a note whose id another note holds: ` + JSON.stringify(up.bulkSent));
		assert.equal(failures.filter((f) => /not sent: another note holds the same id/.test(f)).length, 2, `${label}: ` + failures.join(" | "));
		assert.ok(failures.some((f) => /"Twin" not sent: another note holds the same id/.test(f)), `${label}: ` + failures.join(" | "));
	}
	const { up, failures } = await uploadFailures({ "Character/Fenced.md": FENCED(D), "Character/Clean.md": CLEAN(C, "Clean") });
	assert.ok(!sentIds(up).includes(D), JSON.stringify(up.bulkSent));
	assert.ok(failures.some((f) => /"Fenced" not sent: the code fence/.test(f)), failures.join(" | "));
	assert.equal(up.bulkTypes[C], "character", JSON.stringify(up.bulkTypes));
});

// --- 11b An id that is no lower-case UUID under Elements/ (2026-12-02): the finder lists the note, Copy and Upload leave it out and name it ---

const OWN_NOTE = "---\nname: Mine\n---\n\n### Description\n\nMy own note, no id yet.\n";
const NOT_UUID_NOTES = {
	"Character/Checklist.md": CLEAN("checklist-7", "Checklist"),
	"Character/Upper.md": CLEAN(A.toUpperCase(), "Upper"),
	"Character/Clean.md": CLEAN(C, "Clean"),
	"Character/Mine.md": OWN_NOTE,
};

test("★ the finder still lists a note under Elements/ whatever its id (Save, Download and Delete read it), and a note outside Elements/ only with a UUID", () => {
	assert.ok(elementNoteType(`${E}/Character/Checklist.md`, { id: "checklist-7" }), "Elements/ is the plugin's own folder");
	assert.ok(elementNoteType(`${E}/Character/Mine.md`, undefined), "a note with no id yet is the new-note road");
	assert.equal(elementNoteType(`${W}/Character/Checklist.md`, { id: "checklist-7" }), null);
});

test("★ Copy world leaves out a note under Elements/ whose id is not a lower-case UUID (a capital UUID too) and names each; a note with no id is the person's own and is not named", async () => {
	const r = await copyWithCache(Object.fromEntries(Object.entries(NOT_UUID_NOTES).map(([k, v]) => [`${E}/${k}`, v])), {});
	assert.deepEqual(holds(r.data, "checklist-7"), [], "Copy: " + JSON.stringify(r.data));
	assert.deepEqual(holds(r.data, A.toUpperCase()), [], "Copy: " + JSON.stringify(r.data));
	assert.deepEqual(holds(r.data, C), ["Character"], "Copy: " + JSON.stringify(r.data));
	assert.ok(r.notices.some((n) => /Character "Checklist" not copied: its id "checklist-7" is not a lower-case UUID/.test(n)), r.notices.join(" | "));
	assert.ok(r.notices.some((n) => new RegExp(`Character "Upper" not copied: its id "${A.toUpperCase()}" is not a lower-case UUID`).test(n)), r.notices.join(" | "));
	assert.ok(r.notices.some((n) => /Character "Upper" not copied.*Write the id in lower case\./.test(n)), "a capital UUID is told to be written in lower case: " + r.notices.join(" | "));
	assert.ok(r.notices.some((n) => /Character "Checklist" not copied.*take the id line out\./.test(n)), "another id is told to be replaced or removed: " + r.notices.join(" | "));
	assert.ok(!r.notices.some((n) => /Mine/.test(n)), r.notices.join(" | "));
});

test("★ Upload world sends no note under Elements/ whose id is not a lower-case UUID (a capital UUID too) and names each; a note with no id is the person's own and is not named", async () => {
	const { up, failures } = await uploadFailures(NOT_UUID_NOTES);
	assert.ok(!sentIds(up).includes("checklist-7") && !sentIds(up).includes(A.toUpperCase()) && !sentIds(up).includes(A), JSON.stringify(up.bulkSent));
	assert.equal(up.bulkTypes[C], "character", JSON.stringify(up.bulkTypes));
	assert.ok(failures.some((f) => /Character "Checklist" not sent: its id "checklist-7" is not a lower-case UUID/.test(f)), failures.join(" | "));
	assert.ok(failures.some((f) => new RegExp(`Character "Upper" not sent: its id "${A.toUpperCase()}" is not a lower-case UUID`).test(f)), failures.join(" | "));
	assert.ok(!failures.some((f) => /Mine/.test(f)), failures.join(" | "));
});

test("★ the old span layout under Elements/ is left out whole by Copy and Upload, whatever its id, and named", async () => {
	const span = (id: string) => ["## Base", FIELD("Id", id), FIELD("Name", "Old one"), FIELD("Description", "Old."), ""].join("\n");
	const r = await copyWithCache({ [`${E}/Character/Old.md`]: span("checklist-7"), [`${E}/Character/Good.md`]: span(C) }, {});
	assert.deepEqual(holds(r.data, "checklist-7"), [], JSON.stringify(r.data));
	assert.deepEqual(holds(r.data, C), [], JSON.stringify(r.data));
	assert.ok(r.notices.some((n) => /"Old" was not copied: it is still in the old layout/.test(n)), r.notices.join(" | "));
	assert.ok(r.notices.some((n) => /"Good" was not copied: it is still in the old layout/.test(n)), r.notices.join(" | "));
	const { up, failures } = await uploadFailures({ "Character/Old.md": span("checklist-7"), "Character/Good.md": span(C) });
	assert.ok(!sentIds(up).includes("checklist-7") && !sentIds(up).includes(C), JSON.stringify(up.bulkSent));
	assert.ok(failures.some((f) => /"Old" was not sent: it is still in the old layout/.test(f)), failures.join(" | "));
	assert.ok(failures.some((f) => /"Good" was not sent: it is still in the old layout/.test(f)), failures.join(" | "));
});

// --- 12 The id counted is the id each command emits; a note that cannot be read is named ------------

const ANN = `---\nid: ${A}\nname: Ann\n---\n\n### Description\n\nThe real Ann.\n`;
const ANN_OLD = (label: string) => ["## Base", FIELD("Name", "Ann (old)"), FIELD(label, A), ""].join("\n");
const ANN_NOTES = (label: string) => ({ "Character/Ann.md": ANN, "Character/Archive/Ann old.md": ANN_OLD(label) });
const inElements = (notes: Record<string, string>) => Object.fromEntries(Object.entries(notes).map(([k, v]) => [`${E}/${k}`, v]));

/** Runs `fn` with every read of a note whose path ends in `end` throwing, as a file deleted mid-run or a sync placeholder does. */
async function withUnreadable<T>(end: string, fn: () => Promise<T>): Promise<T> {
	const proto = (await import("./support/obsidian-mock")).MockVault.prototype as unknown as { read(f: { path: string }): Promise<string> };
	const orig = proto.read;
	proto.read = function (this: unknown, f: { path: string }) {
		if (f.path.endsWith(end)) return Promise.reject(new Error("ENOENT: no such file"));
		return orig.call(this, f);
	};
	try {
		return await fn();
	} finally {
		proto.read = orig;
	}
}

test("★ Copy world counts an old span note's id, though it copies nothing of it: a front-matter note that holds the same id is not copied over the element, and the old note is named", async () => {
	for (const label of ["Id", "Id ", "id"]) {
		const r = await copyWithCache(inElements(ANN_NOTES(label)), {});
		assert.deepEqual(holds(r.data, A), [], `${label}: ` + JSON.stringify(r.data));
		assert.ok(r.notices.some((n) => /"Ann" not copied: another note holds the same id/.test(n)), `${label}: ` + r.notices.join(" | "));
		assert.ok(r.notices.some((n) => /"Ann old" was not copied: it is still in the old layout/.test(n)), `${label}: ` + r.notices.join(" | "));
	}
});

test("★ Upload world counts an old span note's id, though it sends nothing of it: a front-matter note that holds the same id is not sent over the element, and the old note is named", async () => {
	for (const label of ["Id", "Id ", "id"]) {
		const { up, failures } = await uploadFailures(ANN_NOTES(label));
		assert.ok(!sentIds(up).includes(A), `${label}: Upload sent a note whose id another note holds: ` + JSON.stringify(up.bulkSent));
		assert.ok(failures.some((f) => /"Ann" not sent: another note holds the same id/.test(f)), `${label}: ` + failures.join(" | "));
		assert.ok(failures.some((f) => /"Ann old" was not sent: it is still in the old layout/.test(f)), `${label}: ` + failures.join(" | "));
	}
});

/** Copy world run whole (World Data File.md and the clipboard), with every read of a note ending in `end` throwing. */
async function copyRunUnreadable(notes: Record<string, string>, end: string) {
	const clipboard: string[] = [];
	Object.defineProperty(globalThis, "navigator", { value: { clipboard: { writeText: async (t: string) => void clipboard.push(t) } }, configurable: true, writable: true });
	const { app, vault } = makeApp();
	await seedAll(vault, notes);
	__notices.length = 0;
	await withUnreadable(end, () => new CopyWorldCommand(app, {} as never, new WorldService(app)).copyWorldData("W"));
	return { clipboard, vault, notices: [...__notices] };
}

test("★ Copy world stops when a note cannot be read: nothing copied, World Data File.md and the clipboard untouched, the note named by its path", async () => {
	const r = await copyRunUnreadable({ [`${E}/Character/Clean.md`]: CLEAN(C, "Clean"), [`${E}/Character/Broken.md`]: CLEAN(D, "Broken") }, "Character/Broken.md");
	assert.deepEqual(r.clipboard, [], "copied to the clipboard: " + r.clipboard.join(""));
	assert.equal(r.vault.contentAt(`${W}/World Data File.md`), undefined, "World Data File.md was written");
	assert.ok(r.notices.some((n) => n.includes(`${E}/Character/Broken.md`) && /could not be read/.test(n) && /nothing was copied/.test(n)), r.notices.join(" | "));
	// The second look's vault: a note nobody could read may hold its twin's id, so the readable twin is not copied either.
	const s1 = await copyRunUnreadable({ [`${E}/Character/Ann.md`]: ANN, [`${E}/Character/Archive/Ann.md`]: CLEAN(A, "Ann") }, "Character/Archive/Ann.md");
	assert.deepEqual(s1.clipboard, [], "copied to the clipboard: " + s1.clipboard.join(""));
	assert.ok(s1.notices.some((n) => n.includes(`${E}/Character/Archive/Ann.md`) && /nothing was copied/.test(n)), s1.notices.join(" | "));
});

test("★ Upload world stops when a note cannot be read: no request leaves, nothing counted as failed, the note named by its path", async () => {
	for (const [notes, end] of [
		[{ "Character/Clean.md": CLEAN(C, "Clean"), "Character/Broken.md": CLEAN(D, "Broken") }, "Character/Broken.md"],
		[{ "Character/Ann.md": ANN, "Character/Archive/Ann.md": CLEAN(A, "Ann") }, "Character/Archive/Ann.md"],
	] as const) {
		const { up, failures } = await withUnreadable(end, () => uploadFailures(notes));
		assert.deepEqual(up.calls, [], `${end}: requests left: ` + up.calls.join(" | "));
		assert.deepEqual(failures, [], `${end}: ` + failures.join(" | "));
		assert.ok(up.notices.some((n) => n.includes(`${E}/${end}`) && /could not be read/.test(n) && /nothing was sent/.test(n)), `${end}: ` + up.notices.join(" | "));
		assert.ok(!up.notices.some((n) => /failed|Upload complete/.test(n)), `${end}: ` + up.notices.join(" | "));
	}
});

test("Two Upload collections started together on one command each finish on their own reading of the notes", async () => {
	const { app, vault } = makeApp();
	const path = `${E}/Character/Clean.md`;
	const clean = (text: string) => `---\nid: ${C}\nname: Clean\n---\n\n### Description\n\n${text}\n`;
	await seedAll(vault, { [path]: clean("First reading."), [`${E}/Character/Real.md`]: OLD(B, "Real", "A real old note.") });
	const { ExportWorldCommand } = await import("../Commands/ExportWorldCommand");
	const cmd = new ExportWorldCommand(app, {} as never, new WorldService(app), { settings: {} } as never);
	// Run A is held inside its collection, at its read of the last note (Real.md), after it read the others, until run B is done.
	const proto = (await import("./support/obsidian-mock")).MockVault.prototype as unknown as { read(f: { path: string }): Promise<string> };
	const origRead = proto.read;
	let release!: () => void;
	const gate = new Promise<void>((r) => (release = r));
	let held!: () => void;
	const reached = new Promise<void>((r) => (held = r));
	let first = true;
	proto.read = async function (this: unknown, f: { path: string }) {
		const text = await origRead.call(this, f);
		if (first && f.path.endsWith("/Real.md")) {
			first = false;
			held();
			await gate;
		}
		return text;
	};
	type Data = Record<string, { id?: unknown; description?: unknown }[]>;
	let b: Data, a: Data;
	try {
		const runA = cmd.collectWorldData("W");
		await reached;
		await app.vault.modify(app.vault.getAbstractFileByPath(path) as TFile, clean("Second reading."));
		b = (await cmd.collectWorldData("W")) as Data;
		release();
		a = (await runA) as Data;
	} finally {
		proto.read = origRead;
	}
	const text = (data: typeof a) => data.Character?.find((e) => e.id === C)?.description;
	assert.equal(text(b), "Second reading.", JSON.stringify(b.Character));
	assert.equal(text(a), "First reading.", "run A finished on another run's reading: " + JSON.stringify(a.Character));
});

test("★ Copy world stops when World.md cannot be read: the clipboard and World Data File.md are untouched; a normal copy writes both", async () => {
	const run = async (seed: Record<string, string>, worldUnreadable: boolean) => {
		const clipboard: string[] = [];
		Object.defineProperty(globalThis, "navigator", { value: { clipboard: { writeText: async (t: string) => void clipboard.push(t) } }, configurable: true, writable: true });
		const { app, vault } = makeApp();
		await seedAll(vault, { [`${E}/Character/Clean.md`]: CLEAN(C, "Clean"), ...seed });
		if (worldUnreadable) {
			const read = vault.adapter.read;
			vault.adapter.read = async (p: string) => {
				if (p.endsWith("/World.md")) throw new Error("ENOENT: no such file");
				return read(p);
			};
		}
		__notices.length = 0;
		await new CopyWorldCommand(app, {} as never, new WorldService(app)).copyWorldData("W");
		return { clipboard, vault, notices: [...__notices] };
	};
	const absent = await run({}, true);
	assert.deepEqual(absent.clipboard, [], "copied to the clipboard: " + absent.clipboard.join(""));
	assert.equal(absent.vault.contentAt(`${W}/World Data File.md`), undefined, "World Data File.md was written");
	assert.ok(absent.notices.some((n) => /Could not read the World file/.test(n)), absent.notices.join(" | "));
	const marked = `${COPY_OUTPUT_MARKER}\n{"kept": true}`;
	const kept = await run({ [`${W}/World Data File.md`]: marked }, true);
	assert.deepEqual(kept.clipboard, [], "copied to the clipboard: " + kept.clipboard.join(""));
	assert.equal(kept.vault.contentAt(`${W}/World Data File.md`), marked, "World Data File.md was rewritten");
	const normal = await run({}, false);
	assert.equal(normal.clipboard.length, 1, normal.notices.join(" | "));
	assert.match(normal.clipboard[0], new RegExp(C));
	assert.equal(normal.vault.contentAt(`${W}/World Data File.md`)?.split("\n")[0], COPY_OUTPUT_MARKER);
});

test("★ Two Upload runs on one command keep their own lists: a note one run refuses is not another's, and the second run's start does not clear the first's", async () => {
	const { app, vault } = makeApp();
	const twin1 = `${E}/Character/Twin one.md`;
	const twin2 = `${E}/Character/Twin two.md`;
	await seedAll(vault, { [twin1]: CLEAN(C, "Twin one"), [twin2]: CLEAN(C, "Twin two"), [`${E}/Character/Real.md`]: CLEAN(B, "Real") });
	const { ExportWorldCommand } = await import("../Commands/ExportWorldCommand");
	const cmd = new ExportWorldCommand(app, {} as never, new WorldService(app), { settings: {} } as never);
	// Run A is held inside its collection after it read the notes (both twins hold C) until run B is done.
	const proto = (await import("./support/obsidian-mock")).MockVault.prototype as unknown as { read(f: { path: string }): Promise<string> };
	const origRead = proto.read;
	let release!: () => void;
	const gate = new Promise<void>((r) => (release = r));
	let held!: () => void;
	const reached = new Promise<void>((r) => (held = r));
	let first = true;
	proto.read = async function (this: unknown, f: { path: string }) {
		const text = await origRead.call(this, f);
		if (first && f.path.endsWith("/Real.md")) {
			first = false;
			held();
			await gate;
		}
		return text;
	};
	let b!: Awaited<ReturnType<typeof cmd.collectRun>>, a!: Awaited<ReturnType<typeof cmd.collectRun>>;
	try {
		const runA = cmd.collectRun("W");
		await reached;
		// Run B starts after the second twin was given an id of its own, and finishes whole.
		await app.vault.modify(app.vault.getAbstractFileByPath(twin2) as TFile, CLEAN(A, "Twin two"));
		b = await cmd.collectRun("W");
		release();
		a = await runA;
	} finally {
		proto.read = origRead;
	}
	assert.deepEqual(b.run.refusedNotes, [], "run B holds a note only run A refused: " + b.run.refusedNotes.join(" | "));
	assert.equal(a.run.refusedNotes.filter((f: string) => /another note holds the same id/.test(f)).length, 2, "run A lost or shared its refusals: " + a.run.refusedNotes.join(" | "));
	assert.notEqual(a.run, b.run);
});

test("★ Copy world on a world whose element notes are all still in the old layout writes nothing and leaves the last complete copy and the clipboard alone", async () => {
	const clipboard: string[] = [];
	Object.defineProperty(globalThis, "navigator", { value: { clipboard: { writeText: async (t: string) => void clipboard.push(t) } }, configurable: true, writable: true });
	const { app, vault } = makeApp();
	const previous = `${COPY_OUTPUT_MARKER}\n{"Character": [{"id": "${A}", "name": "Kept"}]}`;
	await seedAll(vault, { [`${E}/Character/Old.md`]: OLD(A, "Old", "Old prose."), [`${W}/World Data File.md`]: previous });
	__notices.length = 0;
	await new CopyWorldCommand(app, {} as never, new WorldService(app)).copyWorldData("W");
	assert.equal(vault.contentAt(`${W}/World Data File.md`), previous, "the last complete copy was written over");
	assert.deepEqual(clipboard, [], "the clipboard was replaced: " + clipboard.join(""));
	assert.ok(__notices.some((n) => /Nothing was copied/.test(n)), __notices.join(" | "));
});

test("★ Migrate writes only the sections the old note held, so the next Upload cannot clear text the old note never had", async () => {
	const { app, vault } = makeApp();
	await seedAll(vault, { [`${E}/Character/Real.md`]: OLD(C, "Real", "A real old note.") });
	const r = await migrate(app);
	assert.deepEqual(r?.converted, [`${E}/Character/Real.md`], JSON.stringify(r));
	const text = vault.contentAt(`${E}/Character/Real.md`) ?? "";
	assert.match(text, /### Description\n\nA real old note\./, text);
	assert.ok(!/### Background/.test(text), "a section for a field the old note never had: " + text);
	const up = await harnessUpload({ notes: { "Character/Real.md": text }, changes: [{ op: "upsert", type: "character", id: C, change_seq: 3, updated_at: "x", element: { id: C, name: "Real", background: "keep me" } }] });
	const sentBack = [...up.bulkSent, ...Object.values(up.patches)];
	assert.ok(sentBack.length > 0 && !sentBack.some((e) => "background" in e), "Upload cleared server text the note never held: " + JSON.stringify(sentBack));
});

test("★ a draft outside the type folders holding a value no reader can decode does not stop Migrate: it is named, the other note converts", async () => {
	const { app, vault } = makeApp();
	const bad = ["## Base", FIELD("Id", B), FIELD("Name", "Bad"), FIELD("Description", "Example &#1114112;"), ""].join("\n");
	await seedAll(vault, { [`${E}/Character/Real.md`]: OLD(C, "Real", "A real old note."), [`${E}/Drafts/Bad.md`]: bad });
	const r = await migrate(app);
	assert.deepEqual(r?.converted, [`${E}/Character/Real.md`], JSON.stringify(r));
	assert.ok((r?.left ?? []).some((l) => l.path === `${E}/Drafts/Bad.md` && /could not be read/.test(l.reason)), JSON.stringify(r));
});

test("★ an old note with span lines and no Id line is skipped in silence by Copy and Upload, as before: it is no element", async () => {
	const noId = ["## Base", FIELD("Name", "Example"), FIELD("Description", "A template."), ""].join("\n");
	const r = await copyWithCache({ [`${E}/Character/Example.md`]: noId, [`${E}/Character/Real.md`]: CLEAN(C, "Real") }, {});
	assert.deepEqual(holds(r.data, C), ["Character"], JSON.stringify(r.data));
	assert.ok(!r.notices.some((n) => /Example/.test(n)), r.notices.join(" | "));
	const { up, failures } = await uploadFailures({ "Character/Example.md": noId, "Character/Real.md": CLEAN(C, "Real") });
	assert.equal(up.bulkTypes[C], "character", JSON.stringify(up.bulkTypes));
	assert.ok(!failures.some((f) => /Example/.test(f)) && !up.notices.some((n) => /old layout/.test(n)), failures.join(" | ") + " | " + up.notices.join(" | "));
});

test("★ an old note and a front-matter note of one id and one name: the duplicate is still explained beside the migration line", async () => {
	const { up, failures } = await uploadFailures({ "Character/Ann.md": ANN_OLD("Id"), "Character/Archive/Ann.md": ANN });
	assert.ok(failures.some((f) => /another note holds the same id/.test(f)), failures.join(" | "));
	assert.ok(up.notices.some((n) => /another note holds the same id/.test(n)), up.notices.join(" | "));
});

test("★ a note Migrate cannot read stays a link target by its file name, so a link to it is never written to another element of that name", async () => {
	const { app, vault } = makeApp();
	const bad = ["## Base", FIELD("Id", A), FIELD("Name", "Old"), FIELD("Description", "Example &#1114112;"), ""].join("\n");
	const other = `---\nid: ${B}\nname: Old\n---\n\n### Description\n\nThe other.\n`;
	const source = ["## Base", FIELD("Id", C), FIELD("Name", "Source"), `- <span class="multi-link-field" data-tooltip="Multi Character">Friends</span>: [[Old]]`, ""].join("\n");
	await seedAll(vault, { [`${E}/Character/Old.md`]: bad, [`${E}/Character/Old (2).md`]: other, [`${E}/Character/Source.md`]: source });
	await migrate(app);
	const text = vault.contentAt(`${E}/Character/Source.md`) ?? "";
	assert.ok(!text.includes("[[Old (2)]]") && !text.includes(B), "the link went to the other element named Old: " + text);
});

test("★ an old note whose Id label is bold still counts for the duplicate check: an archive copy of its id is sent by neither command", async () => {
	const old = ["## Base", FIELD("**Id**", A), FIELD("Name", "Ann old"), ""].join("\n");
	const r = await copyWithCache({ [`${E}/Character/Ann old.md`]: old, [`${E}/Character/Archive/Ann.md`]: ANN }, {});
	assert.deepEqual(holds(r.data, A), [], JSON.stringify(r.data));
	const { up, failures } = await uploadFailures({ "Character/Ann old.md": old, "Character/Archive/Ann.md": ANN });
	assert.ok(!sentIds(up).includes(A), JSON.stringify(up.bulkSent));
	assert.ok(failures.some((f) => /another note holds the same id/.test(f)), failures.join(" | "));
});

test("★ Migrate leaves a note whose Id label its reader does not take as the person's own, as before (no id, no conversion; held by the gate and by the converter, so a break of the gate alone stays green)", async () => {
	const { app, vault } = makeApp();
	const odd = ["## Base", FIELD("**Id**", A), FIELD("Name", "Odd"), FIELD("Description", "Odd note."), ""].join("\n");
	await seedAll(vault, { [`${E}/Character/Odd.md`]: odd });
	const r = await migrate(app);
	assert.deepEqual(r?.converted ?? [], [], JSON.stringify(r));
	assert.equal(vault.contentAt(`${E}/Character/Odd.md`), odd);
});
