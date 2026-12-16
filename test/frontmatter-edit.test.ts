/**
 * The picker and the rename listener write one key through the plugin's one writer, and the picker applies what the person did (#3066).
 *
 * `processFrontMatter` is forbidden on an element note (THE WRITE RULE): it can leave blank lines above the `---`, and a block not at
 * byte 0 stops being front matter. The Link elements picker and the rename listener used it. They now set the one key's lines in
 * place (setFrontMatterKey), write only an edit that reads back as the same properties with that one key set
 * (setFrontMatterKeyChecked), and write once, in one `vault.process` of the note as it is then. The picker also replaced the whole
 * field from the ids it lists and from the cache it opened on: a link it does not list, or typed since, was dropped. It now applies
 * the person's unticks and ticks to the field as the note holds it then (pickerValue).
 */
import "./support/obsidian-shim"; // MUST stay first: routes `obsidian` to the mock
import "./support/bare-paths";
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeApp, __notices, parseYaml } from "./support/obsidian-mock";
import { NoteLinker } from "../Listeners/NoteLinker";
import { NameChanger } from "../Listeners/NameChanger";
import { WorldService } from "../Scripts/WorldService";
import { parseRawFrontmatter } from "../vault/element-file";
import { asOwnRename, isOwnRename } from "../vault/own-renames";
import { clearChange, pickerChange, pickerValue, setFrontMatterKey, setFrontMatterKeyChecked, type PickerChange, type PickerRow } from "../vault/frontmatter-edit";

const ID = "019e0000-0000-7000-8000-0000000007f1";
const NOTE = `---\nname: Bob\nid: ${ID}\nfriends:\n  - "[[Ana]]"\n  - "[[Zed]]"\nlocation: "[[Keats]]"\nmood: tense # kept\n---\n\n### Description\n\nBob.\n`;
const parse = (c: string): Record<string, unknown> | null => {
	if (!c.startsWith("---")) return null;
	const end = c.indexOf("\n---", 3);
	if (end < 0) return null;
	try {
		const v = parseYaml(c.slice(3, end + 1));
		return v && typeof v === "object" ? (v as Record<string, unknown>) : null;
	} catch {
		return null;
	}
};

// --- the pure layer ----------------------------------------------------------------------------------------------------

test("setFrontMatterKey: a block list is replaced in place and every other byte is as it was", () => {
	const out = setFrontMatterKey(NOTE, "friends", ["[[Vee]]", "[[Ana]]"])!;
	assert.equal(out, NOTE.replace('friends:\n  - "[[Ana]]"\n  - "[[Zed]]"\n', 'friends:\n  - "[[Vee]]"\n  - "[[Ana]]"\n'));
});

test("setFrontMatterKey: a single value, an empty list, null, a flow list, a quoted key and a key the note lacks", () => {
	assert.equal(setFrontMatterKey(NOTE, "location", "[[Mill]]"), NOTE.replace('location: "[[Keats]]"', 'location: "[[Mill]]"'));
	assert.match(setFrontMatterKey(NOTE, "friends", [])!, /^friends: \[\]$/m);
	assert.match(setFrontMatterKey(NOTE, "location", null)!, /^location:$/m);
	const flow = NOTE.replace('friends:\n  - "[[Ana]]"\n  - "[[Zed]]"', 'friends: ["[[Ana]]", "[[Zed]]"]');
	assert.match(setFrontMatterKey(flow, "friends", ["[[Vee]]"])!, /^friends:\n {2}- "\[\[Vee\]\]"\nlocation:/m);
	const quoted = NOTE.replace("location:", '"location":');
	assert.match(setFrontMatterKey(quoted, "location", "[[Mill]]")!, /^location: "\[\[Mill\]\]"$/m);
	const added = setFrontMatterKey(NOTE, "species", "[[Elf]]")!;
	assert.match(added, /^mood: tense # kept\nspecies: "\[\[Elf\]\]"\n---\n/m);
	const prefix = NOTE.replace("location:", "friends_of: x\nlocation:");
	assert.ok(setFrontMatterKey(prefix, "friends", ["[[Vee]]"])!.includes("friends_of: x\n"), "a key that starts like the key was taken");
});

test("★ setFrontMatterKey: nothing else changes: an empty body, CRLF, mixed endings, a BOM, a missing blank line, a body with its own ---", () => {
	const empty = `---\nname: Bob\nid: ${ID}\n---\n`;
	assert.equal(setFrontMatterKey(empty, "name", "Robert"), `---\nname: Robert\nid: ${ID}\n---\n`);
	const crlf = NOTE.replace(/\n/g, "\r\n");
	assert.equal(setFrontMatterKey(crlf, "location", "[[Mill]]"), crlf.replace('location: "[[Keats]]"', 'location: "[[Mill]]"'));
	const mixed = NOTE.replace("mood: tense # kept\n", "mood: tense # kept\r\n");
	assert.equal(setFrontMatterKey(mixed, "location", "[[Mill]]"), mixed.replace('location: "[[Keats]]"', 'location: "[[Mill]]"'));
	const bom = `﻿${NOTE}`;
	assert.equal(setFrontMatterKey(bom, "location", "[[Mill]]"), bom.replace('location: "[[Keats]]"', 'location: "[[Mill]]"'));
	const tight = NOTE.replace("---\n\n### Description", "---\n### Description");
	assert.equal(setFrontMatterKey(tight, "location", "[[Mill]]"), tight.replace('location: "[[Keats]]"', 'location: "[[Mill]]"'), "the blank line before the body was added");
	const hr = `${NOTE}\n---\n\nbelow a rule\n`;
	assert.ok(setFrontMatterKey(hr, "location", "[[Mill]]")!.endsWith("\n---\n\nbelow a rule\n"));
});

test("setFrontMatterKey: nothing to edit is null: no block, a block not at byte 0, the key twice", () => {
	assert.equal(setFrontMatterKey("just text\n", "name", "x"), null);
	assert.equal(setFrontMatterKey(`\n\n${NOTE}`, "name", "x"), null, "a block not at byte 0 is not front matter, and is not repaired here");
	assert.equal(setFrontMatterKey("---\nname: a\nname: b\n---\n\nbody\n", "name", "x"), null);
});

test("★ setFrontMatterKeyChecked: an edit that cannot be shown to change only the one key is not made", () => {
	const ok = setFrontMatterKeyChecked(NOTE, "friends", ["[[Vee]]"], parse);
	assert.ok(ok && /friends:\n {2}- "\[\[Vee\]\]"\nlocation:/.test(ok));
	// A comment at column 0 between the key and its items: the text edit leaves the old item behind.
	const comment = NOTE.replace('friends:\n  - "[[Ana]]"', 'friends:\n# note\n  - "[[Ana]]"');
	assert.equal(setFrontMatterKeyChecked(comment, "friends", ["[[Vee]]"], parse), null);
	// A line inside a multi-line quoted string that looks like the key.
	const quote = `---\nsummary: "first\nname: inside"\nid: ${ID}\n---\n\nbody\n`;
	assert.equal(setFrontMatterKeyChecked(quote, "name", "Robert", parse), null);
	// A note that is not YAML.
	assert.equal(setFrontMatterKeyChecked("---\nname: [unclosed\n---\n\nbody\n", "name", "x", parse), null);
	// The control the checks stand on: a parser that reads every edit as fine lets the comment case through.
	assert.notEqual(setFrontMatterKeyChecked(comment, "friends", ["[[Vee]]"], () => ({ friends: ["[[Vee]]"] })), null);
});

test("pickerValue: entries stay in place and in their text, unticked ones go, ticked ones are added once at the end, unanswered ones stay", () => {
	const entries = [{ text: "[[Ana]]", id: "a" }, { text: "[[Zed]]", id: null }, { text: "[[Cora|my friend]]", id: "c" }, { text: "bare-id", id: "bare-id" }];
	assert.deepEqual(pickerValue(entries, new Set(["c"]), [{ id: "v", link: "[[Vee]]" }]), ["[[Ana]]", "[[Zed]]", "bare-id", "[[Vee]]"]);
	assert.deepEqual(pickerValue(entries, new Set(), [{ id: "a", link: "[[Ana]]" }, { id: "v", link: "[[Vee]]" }, { id: "v", link: "[[Vee]]" }]), ["[[Ana]]", "[[Zed]]", "[[Cora|my friend]]", "bare-id", "[[Vee]]"], "a link already held is not added again, nor twice");
	assert.deepEqual(pickerValue([], new Set(), []), []);
});

test("★ setFrontMatterKey: a # anywhere in the key's lines is refused (a comment would be deleted, and which # is one is not guessed); other keys' comments stay", () => {
	for (const c of ['friends:\n  - "[[Ana]]"\n  # - "[[Zed]]"\n', 'friends:\n  - "[[Ana]]" # my oldest\n', 'friends: # who\n  - "[[Ana]]"\n', "friends:\n  - [[O'Brien]] # see O'Neil\n", 'friends:\n  - a"b # parked "[[Zed]]"\n']) {
		const note = `---\nname: Bob\n${c}mood: x\n---\n\nBob.\n`;
		assert.equal(setFrontMatterKey(note, "friends", ["[[Vee]]"]), null, JSON.stringify(c));
	}
	const hash = `---\nname: Bob\nfriends:\n  - "[[Chapter #1]]"\nmood: x\n---\n\nBob.\n`;
	assert.equal(setFrontMatterKey(hash, "friends", ["[[Vee]]"]), null, "a # in a quoted name is refused too: nothing is guessed about quotes");
	const other = `---\nname: Bob # his name\nfriends:\n  - "[[Ana]]"\n---\n\nBob.\n`;
	assert.match(setFrontMatterKey(other, "friends", ["[[Vee]]"])!, /^name: Bob # his name$/m, "a comment on another key was touched");
});

test("pickerChange: what was toggled against how the picker opened, from its own rows; a link it never lists is in neither; ids compare without case", () => {
	const rows = [{ name: "Ana", id: "a" }, { name: "Bea", id: "b" }, { name: "Cy", id: "c" }];
	const c = pickerChange(new Set(["A", "b", "OUT"]), rows, new Set(["B", "c"]));
	assert.deepEqual(c.removed.map((r) => r.id), ["a"], "OUT is not listed by the picker, so it can not be unticked in it");
	assert.deepEqual(c.added.map((r) => r.id), ["c"]);
	assert.deepEqual(pickerChange(new Set(["a"]), rows, new Set(["A"])), { added: [], removed: [] }, "a pick in another case is the same element");
	assert.deepEqual(pickerChange(new Set(["a"]), rows, new Set(["a", "b"])).added.map((r) => r.id), ["b"]);
	assert.deepEqual(pickerChange(new Set(), rows, new Set()), { added: [], removed: [] }, "nothing toggled is an empty change");
	assert.deepEqual(pickerChange(new Set(["a"]), rows, new Set(["a"])), { added: [], removed: [] }, "a row left as it was is not a change");
	// Toggled and toggled back: the modal's selected set is the start again.
	assert.deepEqual(pickerChange(new Set(["a"]), rows, new Set(["a"])), { added: [], removed: [] });
	// A row listed twice (a refresh after create) counts once.
	assert.equal(pickerChange(new Set(), [...rows, rows[2]!], new Set(["c"])).added.length, 1);
	assert.deepEqual(clearChange(new Set(["x", "y"])).removed.map((r) => r.id), ["x", "y"], "Clear removes what the field held, listed or not");
});

// --- the real picker write and the real rename listener, over the in-memory vault ----------------------------------------

const BOB = "OnlyWorlds/Worlds/W/Elements/Character/Bob.md";
const ANA = "019e0000-0000-7000-8000-0000000007a1";
const VEE = "019e0000-0000-7000-8000-0000000007a2";

type Linker = { writeLink(file: unknown, choice: unknown, change: PickerChange): Promise<void> };
/** A pick the way the modal makes it: the rows it lists (`offered`, default the ids it opened ticked), the ticked set (`selected`), against the ids it opened with. */
async function pickWrite(linker: Linker, file: unknown, ch: unknown, selected: { name: string; id: string }[], preselected: Set<string> = new Set(), offered: Set<string> = preselected): Promise<void> {
	const names: Record<string, string> = { [ANA]: "Ana", [VEE]: "Vee" };
	const rows = new Map<string, PickerRow>();
	for (const id of offered) rows.set(id, { id, name: names[id] ?? id, file: names[id] ?? id });
	for (const e of selected) rows.set(e.id, { id: e.id, name: e.name, file: e.name });
	await linker.writeLink(file, ch, pickerChange(preselected, [...rows.values()], new Set(selected.map((e) => e.id))));
}
async function setup(content: string) {
	const { app, vault } = makeApp();
	await vault.seed(BOB, content);
	await vault.seed("OnlyWorlds/Worlds/W/Elements/Character/Ana.md", `---\nname: Ana\nid: ${ANA}\n---\n`);
	await vault.seed("OnlyWorlds/Worlds/W/Elements/Character/Vee.md", `---\nname: Vee\nid: ${VEE}\n---\n`);
	const file = vault.files.get(BOB)!.file;
	(app.workspace as unknown as { getActiveViewOfType: () => null }).getActiveViewOfType = () => null; // no open view: the properties repaint is skipped
	const linker = new NoteLinker(app as never, new WorldService(app as never), {} as never) as unknown as Linker;
	return { app, vault, file, linker };
}
const choice = { key: "friends", label: "Friends", multi: true, target: "character", count: 2 };
const bobWith = (friends: string) => `---\nname: Bob\nid: ${ID}\n${friends}mood: tense # kept\n---\n\n### Description\n\nBob.\n`;

test("★ the picker adds a link beside what the field holds, in place and in one write; links it does not list stay", async () => {
	const { vault, file, linker } = await setup(bobWith('friends:\n  - "[[Ana]]"\n  - "[[Zed]]"\n'));
	const writes: string[] = [];
	const real = vault.process.bind(vault);
	vault.process = (async (f: never, fn: (d: string) => string) => { writes.push("process"); return real(f, fn); }) as typeof vault.process;
	const modify = vault.modify.bind(vault);
	let modifies = 0;
	vault.modify = (async (f: never, c: string) => { modifies++; return modify(f, c); }) as typeof vault.modify;
	__notices.length = 0;
	await pickWrite(linker, file, choice, [{ name: "Ana", id: ANA }, { name: "Vee", id: VEE }], new Set([ANA]));
	assert.deepEqual(writes, ["process"], "one write, through process");
	assert.equal(modifies, 1, "the process wrote the note once");
	assert.equal(vault.contentAt(BOB), bobWith('friends:\n  - "[[Ana]]"\n  - "[[Zed]]"\n  - "[[Vee]]"\n'));
	assert.ok(__notices.some((n) => /^Friends: added Vee$/.test(n)), __notices.join(" | "));
});

test("★ the picker writes from the note as it is NOW: a link typed since it opened stays, one deleted by hand is not written back", async () => {
	// The picker opened on a note holding Ana (preselected); since then the person typed Vee and deleted Ana.
	const { vault, file, linker } = await setup(bobWith('friends:\n  - "[[Vee]]"\n'));
	await pickWrite(linker, file, choice, [{ name: "Ana", id: ANA }], new Set([ANA]));
	const out = vault.contentAt(BOB)!;
	assert.match(out, /^friends:\n {2}- "\[\[Vee\]\]"\nmood:/m, "the link typed since was dropped or the deleted one came back: " + out);
});

test("★ the picker unticks only what the person unticked, and keeps the order of the note", async () => {
	const { vault, file, linker } = await setup(bobWith('friends:\n  - "[[Zed]]"\n  - "[[Vee]]"\n  - "[[Ana]]"\n'));
	await pickWrite(linker, file, choice, [{ name: "Vee", id: VEE }], new Set([ANA, VEE]));
	assert.match(vault.contentAt(BOB)!, /^friends:\n {2}- "\[\[Zed\]\]"\n {2}- "\[\[Vee\]\]"\nmood:/m, vault.contentAt(BOB));
});

test("★ the picker leaves a note it cannot edit one key of as it is, and says so", async () => {
	for (const bad of ["---\nname: Bob\nfriends: [unclosed\n---\n\nBob.\n", bobWith('friends:\n# note\n  - "[[Ana]]"\n')]) {
		const { vault, file, linker } = await setup(bad);
		__notices.length = 0;
		await pickWrite(linker, file, choice, [{ name: "Vee", id: VEE }], new Set());
		assert.equal(vault.contentAt(BOB), bad);
		assert.ok(__notices.some((n) => /Friends not changed on Bob: its properties could not be edited safely/.test(n)), __notices.join(" | "));
	}
});

test("★ the picker never removes a link it does not list: a bare id, a note of another type, an unresolved name, the note itself", async () => {
	const KEATS = "019e0000-0000-7000-8000-0000000007b1";
	const BARE = "019e0000-0000-7000-8000-0000000007b2";
	const { vault, file, linker } = await setup(bobWith(`friends:\n  - "[[Ana]]"\n  - ${BARE}\n  - "[[Keats]]"\n  - "[[Zed]]"\n  - "[[Bob]]"\n  - ${ANA.toUpperCase()}\n`));
	await vault.seed("OnlyWorlds/Worlds/W/Elements/Location/Keats.md", `---\nname: Keats\nid: ${KEATS}\n---\n`);
	// The picker lists Characters (not Keats, not Bob himself); Ana and Vee are shown, Ana ticked before and still ticked, Vee newly.
	const before = vault.contentAt(BOB)!;
	await pickWrite(linker, file, choice, [{ name: "Ana", id: ANA }, { name: "Vee", id: VEE }], new Set([ANA, KEATS, BARE, ID]), new Set([ANA, VEE]));
	const out = vault.contentAt(BOB)!;
	assert.equal(out, before.replace(`  - ${ANA.toUpperCase()}\n`, `  - ${ANA.toUpperCase()}\n  - "[[Vee]]"\n`).replace("friends:", "friends:"), out);
});

test("★ a list item with a comma is one entry; only a field that is one string is split (the old comma-joined form)", async () => {
	const a = await setup(bobWith('friends:\n  - "Smith, John"\n  - "[[Ana]] (sister, older)"\n'));
	await pickWrite(a.linker, a.file, choice, [{ name: "Vee", id: VEE }], new Set(), new Set([VEE]));
	assert.match(a.vault.contentAt(BOB)!, /^friends:\n {2}- (?:"Smith, John"|Smith, John)\n {2}- "\[\[Ana\]\] \(sister, older\)"\n {2}- "\[\[Vee\]\]"\nmood:/m, a.vault.contentAt(BOB));
	const b = await setup(bobWith('friends: "[[Ana]], [[Zed]]"\n'));
	await pickWrite(b.linker, b.file, choice, [{ name: "Vee", id: VEE }], new Set([ANA]), new Set([ANA, VEE]));
	assert.match(b.vault.contentAt(BOB)!, /^friends:\n {2}- "\[\[Zed\]\]"\n {2}- "\[\[Vee\]\]"\nmood:/m, b.vault.contentAt(BOB));
});

test("★ a bare id in capitals is one element with its lower-case form: left ticked it stays as typed; unticked it goes, and is not added twice", async () => {
	const keep = await setup(bobWith(`friends:\n  - ${ANA.toUpperCase()}\n`));
	await pickWrite(keep.linker, keep.file, choice, [{ name: "Ana", id: ANA }], new Set([ANA]), new Set([ANA, VEE]));
	assert.equal(keep.vault.contentAt(BOB), bobWith(`friends:\n  - ${ANA.toUpperCase()}\n`), "an entry the person left ticked was rewritten or dropped");
});

test("★ the picker shows a bare id in capitals ticked: the ids it pre-ticks are in lower case, as the modal's own list is", async () => {
	const { file, linker } = await setup(bobWith(`friends:\n  - ${ANA.toUpperCase()}\n`));
	const ids = (linker as unknown as { currentLinkedIds(f: unknown, k: string): Set<string> }).currentLinkedIds(file, "friends");
	assert.deepEqual([...ids], [ANA]);
});

test("★ the picker unticks an element held as a bare id in capitals, and does not add it twice", async () => {
	const { vault, file, linker } = await setup(bobWith(`friends:\n  - ${ANA.toUpperCase()}\n`));
	await pickWrite(linker, file, choice, [{ name: "Vee", id: VEE }], new Set([ANA]), new Set([ANA, VEE]));
	assert.match(vault.contentAt(BOB)!, /^friends:\n {2}- "\[\[Vee\]\]"\nmood:/m, vault.contentAt(BOB));
});

test("★ the picker works on a note with a byte-order mark (Vault.process hands the BOM), and keeps it", async () => {
	const { vault, file, linker } = await setup("\uFEFF" + bobWith('friends:\n  - "[[Ana]]"\n'));
	__notices.length = 0;
	await pickWrite(linker, file, choice, [{ name: "Ana", id: ANA }, { name: "Vee", id: VEE }], new Set([ANA]), new Set([ANA, VEE]));
	assert.equal(vault.contentAt(BOB), "\uFEFF" + bobWith('friends:\n  - "[[Ana]]"\n  - "[[Vee]]"\n'), __notices.join(" | "));
});

test("★ the picker says so when the write itself fails, never silently", async () => {
	const { vault, file, linker } = await setup(bobWith('friends:\n  - "[[Ana]]"\n'));
	vault.process = (async () => { throw new Error("the note is gone"); }) as typeof vault.process;
	__notices.length = 0;
	await pickWrite(linker, file, choice, [{ name: "Vee", id: VEE }], new Set([ANA]), new Set([ANA, VEE]));
	assert.ok(__notices.some((n) => /Friends not changed on Bob: the note is gone/.test(n)), __notices.join(" | "));
});

test("★ the picker says so when the open editor cannot save first, and writes nothing", async () => {
	const content = bobWith('friends:\n  - "[[Ana]]"\n');
	const { app, vault, file, linker } = await setup(content);
	(app as unknown as { openEditor: (p: string, t: string) => void }).openEditor(BOB, content + "typed\n");
	const leaves = (app.workspace as unknown as { getLeavesOfType: (t: string) => { view: { save?: () => Promise<void> } }[] }).getLeavesOfType("markdown");
	assert.ok(leaves.length > 0, "the mock opened no editor: the test would pass without testing the flush");
	for (const l of leaves) l.view.save = () => Promise.reject(new Error("the disk is full"));
	__notices.length = 0;
	await pickWrite(linker, file, choice, [{ name: "Vee", id: VEE }], new Set([ANA]));
	assert.equal(vault.contentAt(BOB), content);
	assert.ok(__notices.some((n) => /Friends not changed: the open note did not save first \(the disk is full\)/.test(n)), __notices.join(" | "));
});

test("★ the rename listener sets the name in place in one process, and leaves properties it cannot edit alone", async () => {
	const { app, vault } = makeApp();
	const NEW = "OnlyWorlds/Worlds/W/Elements/Character/Robert.md";
	await vault.seed(NEW, `---\nname: Bobby\nid: ${ID}\nmood: tense # kept\n---\n`); // the file as the rename left it: its name still the old one
	const handlers: Array<(f: unknown, old: string) => Promise<void>> = [];
	(app.vault as unknown as { on: (n: string, h: (f: unknown, o: string) => Promise<void>) => void }).on = (n, h) => { if (n === "rename") handlers.push(h); };
	new NameChanger(app as never).setupNameChangeListener();
	assert.equal(handlers.length, 1);
	const writes: string[] = [];
	const real = vault.process.bind(vault);
	vault.process = (async (f: never, fn: (d: string) => string) => { writes.push("process"); return real(f, fn); }) as typeof vault.process;
	await handlers[0]!(vault.files.get(NEW)!.file, "OnlyWorlds/Worlds/W/Elements/Character/Bobby.md");
	assert.deepEqual(writes, ["process"]);
	assert.equal(vault.contentAt(NEW), `---\nname: Robert\nid: ${ID}\nmood: tense # kept\n---\n`);
	// Properties the one-key edit cannot be shown safe on are left as they are (the listener does not throw).
	const NEW2 = "OnlyWorlds/Worlds/W/Elements/Character/Cora.md";
	const odd = `---\nname: Bobby\nid: ${ID}\nfriends:\n# note\n  - a\n---\n`;
	await vault.seed(NEW2, odd);
	await handlers[0]!(vault.files.get(NEW2)!.file, "OnlyWorlds/Worlds/W/Elements/Character/Bobby.md");
	assert.ok(vault.contentAt(NEW2)!.includes("name: Cora"), "the name key sits apart from the odd layout and is set: " + vault.contentAt(NEW2));
	assert.equal(parseRawFrontmatter(vault.contentAt(NEW)!)?.name, "Robert");
});

test("★ the rename listener sets a name only if it still tracked the old file name in the note as it is, says when it cannot, and keeps a BOM", async () => {
	const { app, vault } = makeApp();
	const handlers: Array<(f: unknown, old: string) => Promise<void>> = [];
	(app.vault as unknown as { on: (n: string, h: (f: unknown, o: string) => Promise<void>) => void }).on = (n, h) => { if (n === "rename") handlers.push(h); };
	new NameChanger(app as never).setupNameChangeListener();
	const dir = "OnlyWorlds/Worlds/W/Elements/Character/";
	// The cache said the name tracked the old file; the note, as it is now, holds a name the person typed since: it is left alone.
	await vault.seed(`${dir}Robert.md`, `---\nname: Bob the Great\nid: ${ID}\n---\n`);
	const cache = (app.metadataCache as unknown as { getFileCache: (f: unknown) => unknown });
	cache.getFileCache = () => ({ frontmatter: { name: "Bobby", id: ID } });
	__notices.length = 0;
	await handlers[0]!(vault.files.get(`${dir}Robert.md`)!.file, `${dir}Bobby.md`);
	assert.equal(vault.contentAt(`${dir}Robert.md`), `---\nname: Bob the Great\nid: ${ID}\n---\n`, "a name typed since was overwritten");
	// A BOM stays, the name is set.
	await vault.seed(`${dir}Cora.md`, `\uFEFF---\nname: Bobby\nid: ${ID}\n---\n`);
	await handlers[0]!(vault.files.get(`${dir}Cora.md`)!.file, `${dir}Bobby.md`);
	assert.equal(vault.contentAt(`${dir}Cora.md`), `\uFEFF---\nname: Cora\nid: ${ID}\n---\n`);
	// A layout it cannot edit one key of: left as it is, and the person is told.
	const odd = `---\nname: Bobby # his name\nid: ${ID}\n---\n`;
	await vault.seed(`${dir}Dara.md`, odd);
	await handlers[0]!(vault.files.get(`${dir}Dara.md`)!.file, `${dir}Bobby.md`);
	assert.equal(vault.contentAt(`${dir}Dara.md`), odd);
	assert.ok(__notices.some((n) => /Name not synchronized to Dara: .* could not be edited safely/.test(n)), "a refusal is said (a rename of the plugin's own never reaches here): " + __notices.join(" | "));
	// A name that is not text never tracked the file name: left alone.
	await vault.seed(`${dir}Eli.md`, `---\nname: 1066\nid: ${ID}\n---\n`);
	await handlers[0]!(vault.files.get(`${dir}Eli.md`)!.file, `${dir}Bobby.md`);
	assert.equal(vault.contentAt(`${dir}Eli.md`), `---\nname: 1066\nid: ${ID}\n---\n`);
});

// --- #3069: the modal's own toggles, the file name, nothing toggled, the rename listener's own renames --------------------------------

test("★ a ticked link is written with the element note's FILE name, not its name property (the file is what resolves)", async () => {
	const { vault, file, linker } = await setup(bobWith('friends:\n  - "[[Ana]]"\n'));
	await linker.writeLink(file, choice, { added: [{ id: VEE, name: "Vee the Bold", file: "Vee" }], removed: [] });
	assert.match(vault.contentAt(BOB)!, /^friends:\n {2}- "\[\[Ana\]\]"\n {2}- "\[\[Vee\]\]"\nmood:/m, vault.contentAt(BOB));
	// A row with no file name (a stub row) falls back to the sanitized name.
	await linker.writeLink(file, choice, { added: [{ id: "019e0000-0000-7000-8000-0000000007c1", name: "A/b: c" }], removed: [] });
	assert.ok(vault.contentAt(BOB)!.includes('"[[A-b- c]]"'), vault.contentAt(BOB));
});

test("★ Done with nothing toggled writes nothing: no editor flush, no process, the note byte for byte, and says so", async () => {
	const content = bobWith('friends:\n  - "[[Ana|my friend]]"\n  - "[[Zed]]"\n');
	const { app, vault, file, linker } = await setup(content);
	let writes = 0;
	const real = vault.process.bind(vault);
	vault.process = (async (f: never, fn: (d: string) => string) => { writes++; return real(f, fn); }) as typeof vault.process;
	(app.workspace as unknown as { getLeavesOfType: () => unknown[] }).getLeavesOfType = () => { writes++; return []; };
	__notices.length = 0;
	await linker.writeLink(file, choice, pickerChange(new Set([ANA]), [{ id: ANA, name: "Ana" }, { id: VEE, name: "Vee" }], new Set([ANA])));
	assert.equal(writes, 0);
	assert.equal(vault.contentAt(BOB), content);
	assert.ok(__notices.some((n) => /^Friends: no change$/.test(n)), __notices.join(" | "));
});

test("★ a single link picked again keeps its alias; a different pick replaces it; Clear empties it, listed or not", async () => {
	const single = { key: "location", label: "Location", multi: false, target: "location", count: 1 };
	const KEATS = "019e0000-0000-7000-8000-0000000007b1";
	const OTHER = "019e0000-0000-7000-8000-0000000007b3";
	const note = `---\nname: Bob\nid: ${ID}\nlocation: "[[Keats|home]]"\nmood: tense # kept\n---\n\nBob.\n`;
	const rows = [{ id: KEATS, name: "Keats", file: "Keats" }, { id: OTHER, name: "Mill", file: "Mill" }];
	const a = await setup(note);
	await a.vault.seed("OnlyWorlds/Worlds/W/Elements/Location/Keats.md", `---\nname: Keats\nid: ${KEATS}\n---\n`); // the note the held link answers to
	const pick = (start: string, id: string) => ({ ...pickerChange(new Set([start]), rows, new Set([id])), picked: rows.find((r) => r.id === id)! });
	await a.linker.writeLink(a.file, single, pick(KEATS, KEATS));
	assert.equal(a.vault.contentAt(BOB), note, "the alias was lost on a pick of the same element");
	await a.linker.writeLink(a.file, single, pick(KEATS, OTHER));
	assert.equal(a.vault.contentAt(BOB), note.replace('"[[Keats|home]]"', '"[[Mill]]"'));
	const b = await setup(note);
	await b.linker.writeLink(b.file, single, clearChange(new Set(["not-listed-id"])));
	assert.match(b.vault.contentAt(BOB)!, /^location:\nmood:/m, b.vault.contentAt(BOB));
	// Clear on a field that is already empty says no change.
	__notices.length = 0;
	await b.linker.writeLink(b.file, single, clearChange(new Set(["x"])));
	assert.ok(__notices.some((n) => /^Location: no change$/.test(n)), __notices.join(" | "));
});

test("★ the rename listener is registered through the plugin (so it is removed on unload), and ignores a rename the plugin makes itself", async () => {
	const { app, vault } = makeApp();
	const handlers: Array<(f: unknown, old: string) => Promise<void>> = [];
	const ref = { ref: "the event" };
	(app.vault as unknown as { on: (n: string, h: (f: unknown, o: string) => Promise<void>) => unknown }).on = (n, h) => { if (n === "rename") handlers.push(h); return ref; };
	const registered: unknown[] = [];
	new NameChanger(app as never, (r) => registered.push(r)).setupNameChangeListener();
	assert.deepEqual(registered, [ref], "the listener's EventRef was not handed to the plugin: it is never unregistered");
	const dir = "OnlyWorlds/Worlds/W/Elements/Character/";
	await vault.seed(`${dir}Robert.md`, `---\nname: Bobby\nid: ${ID}\n---\n`);
	const f = vault.files.get(`${dir}Robert.md`)!.file;
	// The pull's own rename: the handler is called inside the rename call, and sets nothing.
	await asOwnRename(`${dir}Robert.md`, () => handlers[0]!(f, `${dir}Bobby.md`));
	assert.equal(vault.contentAt(`${dir}Robert.md`), `---\nname: Bobby\nid: ${ID}\n---\n`, "the listener wrote into a note the plugin itself had just renamed");
	// The control: the same call outside the mark writes, and the mark is gone after the call (also when it throws).
	await handlers[0]!(f, `${dir}Bobby.md`);
	assert.equal(vault.contentAt(`${dir}Robert.md`), `---\nname: Robert\nid: ${ID}\n---\n`);
	await assert.rejects(asOwnRename(`${dir}X.md`, () => Promise.reject(new Error("rename failed"))));
	assert.equal(isOwnRename(`${dir}X.md`), false, "the mark outlived a failed rename");
});

test("★ the rename listener says when the open editor cannot save first, and writes nothing", async () => {
	const { app, vault } = makeApp();
	const handlers: Array<(f: unknown, old: string) => Promise<void>> = [];
	(app.vault as unknown as { on: (n: string, h: (f: unknown, o: string) => Promise<void>) => void }).on = (n, h) => { if (n === "rename") handlers.push(h); };
	new NameChanger(app as never).setupNameChangeListener();
	const dir = "OnlyWorlds/Worlds/W/Elements/Character/";
	const content = `---\nname: Bobby\nid: ${ID}\n---\n`;
	await vault.seed(`${dir}Robert.md`, content);
	(app as unknown as { openEditor: (p: string, t: string) => void }).openEditor(`${dir}Robert.md`, content + "typed\n");
	const leaves = (app.workspace as unknown as { getLeavesOfType: (t: string) => { view: { save?: () => Promise<void> } }[] }).getLeavesOfType("markdown");
	assert.ok(leaves.length > 0, "the mock opened no editor: the test would pass without testing the flush");
	for (const l of leaves) l.view.save = () => Promise.reject(new Error("the disk is full"));
	__notices.length = 0;
	await handlers[0]!(vault.files.get(`${dir}Robert.md`)!.file, `${dir}Bobby.md`);
	assert.equal(vault.contentAt(`${dir}Robert.md`), content);
	assert.ok(__notices.some((n) => /Name not synchronized to Robert: the open note did not save first \(the disk is full\)/.test(n)), __notices.join(" | "));
});

test("★ a toggle that changes nothing in the note as it is now writes nothing: a link already deleted by hand, one already held, a flow list left in its layout", async () => {
	const flow = bobWith('friends: ["[[Ana]]", "[[Zed]]"]\n');
	const a = await setup(flow);
	let wrote = 0;
	const real = a.vault.modify.bind(a.vault);
	a.vault.modify = (async (f: never, c: string) => { wrote++; return real(f, c); }) as typeof a.vault.modify;
	__notices.length = 0;
	// The picker opened with Vee ticked; the person unticked Vee, but Vee was deleted from the note by hand since.
	await a.linker.writeLink(a.file, choice, { added: [], removed: [{ id: VEE, name: "Vee", file: "Vee" }] });
	assert.equal(a.vault.contentAt(BOB), flow, "the flow list was rewritten for a toggle that changed nothing");
	assert.equal(wrote, 0);
	assert.ok(__notices.some((n) => /^Friends: no change$/.test(n)), __notices.join(" | "));
	// Ticked, but the field already holds it (typed since the picker opened).
	await a.linker.writeLink(a.file, choice, { added: [{ id: ANA, name: "Ana", file: "Ana" }], removed: [] });
	assert.equal(a.vault.contentAt(BOB), flow);
});

test("★ a single link holding several (the old comma form), picked on one of them, becomes that one, never empty", async () => {
	const single = { key: "location", label: "Location", multi: false, target: "character", count: 2 };
	const note = `---\nname: Bob\nid: ${ID}\nlocation: "[[Ana]], [[Vee]]"\nmood: tense # kept\n---\n\nBob.\n`;
	const { vault, file, linker } = await setup(note);
	const rows = [{ id: ANA, name: "Ana", file: "Ana" }, { id: VEE, name: "Vee", file: "Vee" }];
	// Both rows show ticked; the person picks Ana: the change is "Vee removed", the pick is Ana.
	await linker.writeLink(file, single, { ...pickerChange(new Set([ANA, VEE]), rows, new Set([ANA])), picked: rows[0]! });
	assert.match(vault.contentAt(BOB)!, /^location: "\[\[Ana\]\]"$/m, vault.contentAt(BOB));
});

test("★ a single link picked on the row it showed, when the note holds something else now, is written (the pick is compared with the note, not with the picker's start)", async () => {
	const single = { key: "location", label: "Location", multi: false, target: "character", count: 1 };
	const { vault, file, linker } = await setup(`---\nname: Bob\nid: ${ID}\nlocation: "[[Vee]]"\n---\n\nBob.\n`);
	const rows = [{ id: ANA, name: "Ana", file: "Ana" }];
	await linker.writeLink(file, single, { ...pickerChange(new Set([ANA]), rows, new Set([ANA])), picked: rows[0]! });
	assert.match(vault.contentAt(BOB)!, /^location: "\[\[Ana\]\]"$/m, vault.contentAt(BOB));
});

test("★ a toggle on a note whose properties do not parse says it could not edit, never 'no change'", async () => {
	const bad = "---\nname: Bob\nfriends: [unclosed\n---\n\nBob.\n";
	const { vault, file, linker } = await setup(bad);
	__notices.length = 0;
	await linker.writeLink(file, choice, { added: [], removed: [{ id: VEE, name: "Vee", file: "Vee" }] });
	assert.equal(vault.contentAt(BOB), bad);
	assert.ok(__notices.some((n) => /Friends not changed on Bob: its properties could not be edited safely/.test(n)) && !__notices.some((n) => /no change/.test(n)), __notices.join(" | "));
});

test("★ a ticked link is the bare file name when it resolves to the row's note, and the text Obsidian gives only when another note answers to the name", async () => {
	const { app, vault, file, linker } = await setup(bobWith('friends:\n  - "[[Ana]]"\n'));
	const HEROES = "OnlyWorlds/Worlds/W/Elements/Character/Heroes/Vee.md";
	const OTHER = "OnlyWorlds/Worlds/W/Elements/Character/Vee.md"; // setup seeded this one
	await vault.seed(HEROES, `---\nname: Vee\nid: 019e0000-0000-7000-8000-0000000007d1\n---\n`);
	const mc = app.metadataCache as unknown as { fileToLinktext: (f: { path: string }) => string; getFirstLinkpathDest: (n: string, s: string) => { path: string } | null };
	mc.fileToLinktext = (f) => f.path.replace(/\.md$/, ""); // what Obsidian gives for a name that is not unique: the full path, no extension
	const real = mc.getFirstLinkpathDest.bind(mc);
	mc.getFirstLinkpathDest = (n, s) => (n === "Vee" ? { path: OTHER } : real(n, s)); // "Vee" answers to the note in the type folder
	await linker.writeLink(file, choice, { added: [{ id: "019e0000-0000-7000-8000-0000000007d1", name: "Vee", file: "Vee", path: HEROES }], removed: [] });
	assert.match(vault.contentAt(BOB)!, new RegExp(`^ {2}- "\\[\\[${HEROES.replace(/\.md$/, "").replace(/\//g, "\\/")}\\]\\]"$`, "m"), vault.contentAt(BOB));
	// The row whose bare name does resolve to its own note is written bare.
	await linker.writeLink(file, choice, { added: [{ id: VEE, name: "Vee", file: "Vee", path: OTHER }], removed: [] });
	assert.match(vault.contentAt(BOB)!, /^ {2}- "\[\[Vee\]\]"$/m, vault.contentAt(BOB));
});
