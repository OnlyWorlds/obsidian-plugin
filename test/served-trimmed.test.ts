/**
 * The trim mark and a key no list names (the folder spec's own-fields rule).
 *
 * - keel serves `x_served_trimmed: ["characters", "narrator"]` on a Message it
 *   served to a guest or a contributor with an id left out, and refuses any
 *   write that carries it (422 served_trimmed_not_writable). The pull writes it
 *   as served, just above the server's keys; a save never sends it; a later
 *   pull without it takes it away; the folder export writes it back.
 *   On 3.29.0 the key was read as a custom `x_` field and sent back.
 * - A body key that is neither a field of the type nor an extension key
 *   (`server_tenth_key`) is no field of the world: the pull leaves it out of
 *   the note, so no save can send it.
 */
import "./support/obsidian-shim"; // MUST stay first: routes `obsidian` to the mock
import "./support/bare-paths";
import { test } from "node:test";
import assert from "node:assert/strict";
import type { App, TFile } from "obsidian";
import { makeApp, setRequestUrl, __notices } from "./support/obsidian-mock";
import { DownloadWorldCommand } from "../Commands/DownloadWorldCommand";
import { ExportFolderCommand } from "../Commands/ExportFolderCommand";
import { readElement } from "../vault/element-file";
import { SERVED_TRIMMED_KEY, apiDataToFrontmatter, frontmatterToPayloadFields, getCategorySchema, servedTrimmedFields } from "../vault/element-transform";
import { harnessSave } from "./support/save-harness";

const WID = "019e0000-0000-7000-8000-0000000007ee";
const LETTER = "019e0000-0000-7000-8000-0000000007b1";
const IRE = "019e0000-0000-7000-8000-0000000007c1";
const STRAHD = "019e0000-0000-7000-8000-0000000007c2";

const SERVED = {
	created_at: "2026-12-05T10:00:00Z",
	updated_at: "2026-12-05T10:00:00Z",
	change_seq: 12,
	changed_via: "key",
};

/** A Message as keel serves it to a guest who cannot see one of its recipients. */
const TRIMMED_LETTER = {
	type: "narrative", id: LETTER, name: "A letter", supertype: "Message", story: "Come to the castle.",
	characters: [IRE], [SERVED_TRIMMED_KEY]: ["characters"], ...SERVED,
};

const upsert = (type: string, element: Record<string, unknown>) => ({
	op: "upsert", type, id: element.id, change_seq: element.change_seq, updated_at: element.updated_at, element,
});

async function download(app: App, changes: unknown[], head: number): Promise<void> {
	setRequestUrl((r) => {
		const path = new URL(r.url).pathname.replace(/^\/api\/v2/, "").replace(/\/$/, "");
		if (path === "/world") return { status: 200, json: { id: WID, name: "Barovia", description: "" } };
		if (path === "/changes") return { status: 200, json: { cursor: `c${head}`, has_more: false, head, changes } };
		return { status: 404, json: {} };
	});
	__notices.length = 0;
	const plugin = { settings: { syncCursors: {} }, saveSettings: async () => {} };
	await new DownloadWorldCommand(app, { version: "t" }, plugin as never).downloadWithKey("ow_k_test", "1234");
}

function noteOf(app: App, id: string): { file: TFile; content: string } {
	const vault = app.vault as unknown as { getMarkdownFiles(): TFile[]; files: Map<string, { content: string }> };
	for (const f of vault.getMarkdownFiles()) {
		const content = vault.files.get(f.path)?.content ?? "";
		if (content.includes(`id: ${id}`)) return { file: f, content };
	}
	throw new Error(`no note for ${id}`);
}

function fmOf(content: string): string {
	return content.split("\n---\n")[0].replace(/^---\n/, "");
}

const IRE_BODY = { type: "character", id: IRE, name: "Ireena", ...SERVED };

// --- the trim mark ----------------------------------------------------------------

test("the Message's fields the mark names are the Narrative's links (the case is the real shape)", () => {
	const schema = getCategorySchema("narrative");
	assert.equal(schema?.characters?.type, "multi_link");
	assert.equal(schema?.narrator?.type, "single_link");
});

test("★ Download: a trimmed Message's note carries the mark as served, just above the server's keys; the reader keeps it out of the fields", async () => {
	const { app } = makeApp();
	await download(app, [upsert("character", IRE_BODY), upsert("narrative", TRIMMED_LETTER)], 12);
	const { file, content } = noteOf(app, LETTER);
	const fm = fmOf(content);
	assert.match(fm, /\nx_served_trimmed:\n {2}- characters\ncreated_at: /, fm);
	assert.ok(!content.includes("Served trimmed"), "the mark became a body section");
	const parsed = await readElement(app, file);
	assert.ok(parsed);
	assert.ok(!(SERVED_TRIMMED_KEY in parsed.fields), `the mark is in the fields a save sends: ${JSON.stringify(parsed.fields)}`);
	assert.deepEqual(parsed.servedTrimmed, ["characters"]);
	assert.ok(!("characters" in parsed.fields), "the list the mark names is in the fields an update sends");
	assert.deepEqual(parsed.heldTrimmed, { characters: [IRE] });
});

// Green on 3.29.0 too (the save sends only what differs from its read, and the read carries the same mark): it guards the edit and the kept mark.
test("Save: an edited trimmed Message, the server's mark unchanged, sends the edit, never the mark, and the note keeps it", async () => {
	const note =
		`---\nname: A letter\nid: ${LETTER}\nsupertype: Message\ncharacters:\n  - "[[Ireena]]"\nx_served_trimmed:\n  - characters\n` +
		`created_at: "2026-12-05T10:00:00Z"\nupdated_at: "2026-12-05T10:00:00Z"\nchange_seq: 12\nchanged_via: key\n---\n\n### Story\n\nCome to the castle at once.\n`;
	const r = await harnessSave({
		notes: {
			"Narrative/A letter.md": note,
			"Character/Ireena.md": `---\nname: Ireena\nid: ${IRE}\n---\n\n### Description\n\n`,
		},
		save: "Narrative/A letter.md",
		server: { [LETTER]: { ...TRIMMED_LETTER }, [IRE]: { ...IRE_BODY } },
	});
	assert.equal(r.result.ok, true, JSON.stringify(r.result));
	assert.ok(r.sent.length > 0, "nothing was sent");
	for (const body of r.sent) {
		assert.ok(!(SERVED_TRIMMED_KEY in body), `the mark was sent: ${JSON.stringify(body)}`);
		assert.ok(!JSON.stringify(body).includes("served_trimmed"), `the mark rode inside another key: ${JSON.stringify(body)}`);
	}
	assert.ok(r.sent.some((b) => b.story === "Come to the castle at once."), JSON.stringify(r.sent));
	// The note keeps its mark after the save.
	const after = r.vault.files.get(r.files["Narrative/A letter.md"].path)?.content ?? "";
	assert.match(after, /\nx_served_trimmed:\n {2}- characters\n/, after);
});

const MARKED_NOTE =
	`---\nname: A letter\nid: ${LETTER}\nsupertype: Message\ncharacters:\n  - "[[Ireena]]"\nx_served_trimmed:\n  - characters\n` +
	`created_at: "2026-12-05T10:00:00Z"\nupdated_at: "2026-12-05T10:00:00Z"\nchange_seq: 12\nchanged_via: key\n---\n\n### Story\n\nCome to the castle at once.\n`;
const IRE_NOTE = `---\nname: Ireena\nid: ${IRE}\n---\n\n### Description\n\n`;

test("★ Save after the view changed (Strahd unhidden: the server serves the Message whole, to both): neither the mark nor the trimmed list is sent, and the person is told", async () => {
	const { [SERVED_TRIMMED_KEY]: _gone, ...whole } = TRIMMED_LETTER;
	const r = await harnessSave({
		notes: { "Narrative/A letter.md": MARKED_NOTE, "Character/Ireena.md": IRE_NOTE },
		save: "Narrative/A letter.md",
		server: { [LETTER]: { ...whole, characters: [IRE, STRAHD] }, [IRE]: { ...IRE_BODY }, [STRAHD]: { ...IRE_BODY, id: STRAHD, name: "Strahd" } },
	});
	assert.equal(r.result.ok, true, JSON.stringify(r.result));
	for (const body of r.sent) {
		assert.ok(!JSON.stringify(body).includes("served_trimmed"), `the mark was sent: ${JSON.stringify(body)}`);
		assert.ok(!("characters" in body), `the trimmed list was sent and would drop Strahd: ${JSON.stringify(body)}`);
	}
	assert.ok(r.sent.some((b) => b.story === "Come to the castle at once."), JSON.stringify(r.sent));
	const told = r.notices.find((n) => n.includes('"characters" not sent'));
	assert.ok(told && told.includes('"A letter"'), JSON.stringify(r.notices));
});

test("Save with the server's mark unchanged and the lists equal says nothing about the trimmed field", async () => {
	const r = await harnessSave({
		notes: { "Narrative/A letter.md": MARKED_NOTE, "Character/Ireena.md": IRE_NOTE },
		save: "Narrative/A letter.md",
		server: { [LETTER]: { ...TRIMMED_LETTER }, [IRE]: { ...IRE_BODY } },
	});
	assert.equal(r.result.ok, true, JSON.stringify(r.result));
	assert.ok(!r.notices.some((n) => n.includes("not sent")), JSON.stringify(r.notices));
});

test("★ Save as a create (the element is not on the server): a marked note is never created, refused before any question", async () => {
	const r = await harnessSave({
		notes: { "Narrative/A letter.md": MARKED_NOTE, "Character/Ireena.md": IRE_NOTE },
		save: "Narrative/A letter.md",
		server: { [IRE]: { ...IRE_BODY } },
	});
	assert.equal(r.result.ok, false, JSON.stringify(r.result));
	assert.deepEqual(r.sent, [], `something was sent: ${JSON.stringify(r.sent)}`);
	assert.ok(r.notices.some((n) => n.includes('Narrative "A letter" was not created') && n.includes("delete its x_served_trimmed property")), JSON.stringify(r.notices));
});

test("auto-sync says a marked note is not created once a session; a manual Save says it every time", async () => {
	const run = (manual: boolean) => harnessSave({
		notes: { "Narrative/A letter.md": MARKED_NOTE, "Character/Ireena.md": IRE_NOTE },
		save: "Narrative/A letter.md",
		manual,
		server: { [IRE]: { ...IRE_BODY } },
	});
	const told = (n: string[]) => n.filter((x) => x.includes("was not created")).length;
	const a = await run(false);
	const b = await run(false);
	assert.equal(told(a.notices) + told(b.notices), 1, `${JSON.stringify(a.notices)} ${JSON.stringify(b.notices)}`);
	assert.equal(b.result.ok, false, "the second auto-sync went through");
	assert.equal(told((await run(true)).notices), 1);
});

test("★ Save of a new note linking a marked note not on the server: the save stops and names the target, nothing created", async () => {
	const UMB = "019e0000-0000-7000-8000-0000000007d2";
	const umbrella = `---\nname: Umbrella\nid: ${UMB}\nsupertype: Lens\nnarratives:\n  - "[[A letter]]"\n---\n\n### Description\n\nWhat the letter is about.\n`;
	const r = await harnessSave({
		notes: { "Construct/Umbrella.md": umbrella, "Narrative/A letter.md": MARKED_NOTE, "Character/Ireena.md": IRE_NOTE },
		save: "Construct/Umbrella.md",
		server: { [IRE]: { ...IRE_BODY } },
	});
	assert.ok(!r.sent.some((b) => b.story || b.name === "A letter"), `the marked target was created: ${JSON.stringify(r.sent)}`);
	assert.ok(r.notices.some((n) => n.includes('Narrative "A letter" was not created')), JSON.stringify(r.notices));
});

test("★ Save where only a held field differs: the not-sent notice, never 'already up to date'", async () => {
	const { [SERVED_TRIMMED_KEY]: _gone, ...whole } = TRIMMED_LETTER;
	const note = MARKED_NOTE.replace("Come to the castle at once.", "Come to the castle.");
	const r = await harnessSave({
		notes: { "Narrative/A letter.md": note, "Character/Ireena.md": IRE_NOTE },
		save: "Narrative/A letter.md",
		server: { [LETTER]: { ...whole, characters: [IRE, STRAHD] }, [IRE]: { ...IRE_BODY }, [STRAHD]: { ...IRE_BODY, id: STRAHD, name: "Strahd" } },
	});
	assert.deepEqual(r.sent, [], JSON.stringify(r.sent));
	assert.ok(r.notices.some((n) => n.includes('"characters" not sent')), JSON.stringify(r.notices));
	assert.ok(!r.notices.some((n) => n.includes("already up to date")), JSON.stringify(r.notices));
});

test("★ Upload: an update leaves out the mark and the fields it names; a marked note not on the server is not created, and other notes' links to it are left out", async () => {
	const { harnessUpload } = await import("./support/upload-harness");
	const OTHER = "019e0000-0000-7000-8000-0000000007b2";
	const other = MARKED_NOTE.replace(`id: ${LETTER}`, `id: ${OTHER}`).replace("name: A letter", "name: Another letter");
	const r = await harnessUpload({
		notes: { "Narrative/A letter.md": MARKED_NOTE, "Narrative/Another letter.md": other, "Character/Ireena.md": IRE_NOTE },
		changes: [upsert("narrative", { ...TRIMMED_LETTER }), upsert("character", IRE_BODY)],
	});
	const patch = r.patches[LETTER] as Record<string, unknown> | undefined;
	assert.ok(patch, `the letter was not sent: ${JSON.stringify(r.calls)}`);
	assert.ok(!JSON.stringify(patch).includes("served_trimmed"), JSON.stringify(patch));
	assert.ok(!("characters" in patch), `an update sent the trimmed list: ${JSON.stringify(patch)}`);
	assert.equal(patch.story, "Come to the castle at once.");
	const created = JSON.stringify(r.bulkSent ?? []);
	assert.ok(!created.includes(OTHER), `the marked letter was created: ${created}`);
	assert.ok(r.notices.join(" | ").includes('Narrative "Another letter" was not created'), JSON.stringify(r.notices));
});

test("★ Upload: an update linking a refused marked note leaves that link out, so the update still lands", async () => {
	const { harnessUpload } = await import("./support/upload-harness");
	const OTHER = "019e0000-0000-7000-8000-0000000007b2";
	const LENS = "019e0000-0000-7000-8000-0000000007d3";
	const other = MARKED_NOTE.replace(`id: ${LETTER}`, `id: ${OTHER}`).replace("name: A letter", "name: Another letter");
	const lens = `---\nname: A lens\nid: ${LENS}\nsupertype: Lens\nnarratives:\n  - "[[Another letter]]"\n---\n\n### Description\n\nEdited.\n`;
	const r = await harnessUpload({
		notes: { "Narrative/Another letter.md": other, "Construct/A lens.md": lens, "Character/Ireena.md": IRE_NOTE },
		changes: [upsert("construct", { type: "construct", id: LENS, name: "A lens", supertype: "Lens", ...SERVED }), upsert("character", IRE_BODY)],
	});
	const patch = r.patches[LENS] as Record<string, unknown> | undefined;
	assert.ok(patch, `the lens was not sent: ${JSON.stringify(r.calls)}`);
	assert.ok(!JSON.stringify(patch).includes(OTHER), `the update still links the refused note: ${JSON.stringify(patch)}`);
	assert.equal(patch.description, "Edited.");
	assert.ok(r.notices.some((n) => n.includes('Links to Narrative "Another letter" left out')), `the left-out link is not named as the refused note: ${JSON.stringify(r.notices)}`);
});

test("Upload: a marked note deleted on onlyworlds.com is refused by the trim rule before the deleted question, whatever that answer", async () => {
	const { harnessUpload } = await import("./support/upload-harness");
	const OTHER = "019e0000-0000-7000-8000-0000000007b2";
	const other = MARKED_NOTE.replace(`id: ${LETTER}`, `id: ${OTHER}`).replace("name: A letter", "name: Another letter");
	const r = await harnessUpload({
		notes: { "Narrative/Another letter.md": other, "Character/Ireena.md": IRE_NOTE },
		changes: [upsert("character", IRE_BODY)],
		deleted: [OTHER],
		answer: false,
	});
	assert.ok(!JSON.stringify(r.bulkSent ?? []).includes(OTHER), JSON.stringify(r.bulkSent));
	assert.ok(r.notices.join(" | ").includes('Narrative "Another letter" was not created'), `the deleted question took it, not the trim rule: ${JSON.stringify(r.notices)}`);
});

test("★ the payload reader never sends the mark, whatever its value, and never adopts it into the person's own properties", () => {
	for (const value of [["characters"], ["characters", "narrator"], "characters", [], null, { a: 1 }]) {
		const out = frontmatterToPayloadFields({ id: LETTER, name: "A letter", [SERVED_TRIMMED_KEY]: value }, "narrative");
		assert.deepEqual(out, { name: "A letter" }, `value ${JSON.stringify(value)}`);
	}
});

test("★ a later pull without the mark takes it away; one with it writes it again", async () => {
	const { app } = makeApp();
	await download(app, [upsert("character", IRE_BODY), upsert("narrative", TRIMMED_LETTER)], 12);
	assert.match(noteOf(app, LETTER).content, /\nx_served_trimmed:/);
	const { [SERVED_TRIMMED_KEY]: _gone, ...whole } = TRIMMED_LETTER;
	await download(app, [upsert("narrative", { ...whole, characters: [IRE, STRAHD], change_seq: 13 }), upsert("character", { ...IRE_BODY, id: STRAHD, name: "Strahd" })], 13);
	const fm = fmOf(noteOf(app, LETTER).content);
	assert.ok(!fm.includes("x_served_trimmed"), `a stale mark stayed: ${fm}`);
	await download(app, [upsert("narrative", { ...TRIMMED_LETTER, [SERVED_TRIMMED_KEY]: ["characters", "narrator"], change_seq: 14 })], 14);
	assert.match(fmOf(noteOf(app, LETTER).content), /\nx_served_trimmed:\n {2}- characters\n {2}- narrator\ncreated_at: /);
});

test("★ the folder export writes the mark back as served (a folder keeps it, only a send leaves it out)", async () => {
	const { app } = makeApp();
	await download(app, [upsert("character", IRE_BODY), upsert("narrative", TRIMMED_LETTER)], 12);
	const plan = await (new ExportFolderCommand(app as never) as unknown as { planFiles(w: string, id: string): Promise<{ files: { rel: string; content: string }[] }> }).planFiles("Barovia", WID);
	const bodies = plan.files.filter((f) => f.rel.startsWith("elements/")).map((f) => JSON.parse(f.content) as Record<string, unknown>);
	const letter = bodies.find((b) => b.id === LETTER);
	assert.ok(letter, "the letter was not exported");
	assert.deepEqual(letter[SERVED_TRIMMED_KEY], ["characters"]);
	assert.deepEqual(letter.characters, [IRE], "the export lost the list the mark names");
	assert.ok(!(SERVED_TRIMMED_KEY in (bodies.find((b) => b.id === IRE) ?? {})), "a mark was minted for an untrimmed element");
});

test("★ a body section headed Served trimmed is prose: never read as the mark's key, never sent under it, its text kept", async () => {
	const { app, vault } = makeApp();
	const f = await vault.seed(
		"OnlyWorlds/Worlds/Barovia/Elements/Narrative/A letter.md",
		`---\nname: A letter\nid: ${LETTER}\n---\n\n### Story\n\nEdited prose.\n\n### Served trimmed\n\nMy private prose.\n`
	);
	const read = await readElement(app, f as unknown as TFile);
	assert.ok(read);
	assert.ok(!(SERVED_TRIMMED_KEY in read.fields), JSON.stringify(read.fields));
	assert.match(String(read.fields.story), /My private prose\./, "the section's text was dropped");
});

test("a mark that arrives as a string (a hand-made folder) is one property, never also a section, and is never sent", async () => {
	const { app } = makeApp();
	await download(app, [upsert("character", IRE_BODY), upsert("narrative", { ...TRIMMED_LETTER, [SERVED_TRIMMED_KEY]: "characters" })], 12);
	const { file, content } = noteOf(app, LETTER);
	assert.ok(!/^#+ Served trimmed/m.test(content), `the mark became a section: ${content}`);
	assert.match(fmOf(content), /\nx_served_trimmed: characters\n/);
	const read = await readElement(app, file);
	assert.ok(read && !JSON.stringify(read.fields).includes("served_trimmed"), JSON.stringify(read?.fields));
});

// --- creates, links, notices -------------------------------------------------------

test("★ servedTrimmedFields: only link fields; a lens's trimmed notes hold nothing (keel keeps them, #714); text, numbers and unknown names name nothing", () => {
	assert.deepEqual(servedTrimmedFields(["characters", "narrator"], "narrative"), ["characters", "narrator"]);
	assert.deepEqual(servedTrimmedFields(["story", "supertype", "id", "name", "nonsense", 3], "narrative"), []);
	assert.deepEqual(servedTrimmedFields(["characters", "notes"], "construct"), ["characters"]);
	assert.deepEqual(servedTrimmedFields(["notes"], "construct"), [], "keel puts back the notes this reader is not served: nothing of the lens is held for them");
	assert.deepEqual(servedTrimmedFields(["notes"], "narrative"), [], "notes is a lens's only");
	assert.deepEqual(servedTrimmedFields("characters", "narrative"), []);
});

test("★ Save as a create, every recipient hidden (keel served `characters: []` with the mark): refused, nothing sent", async () => {
	const note = MARKED_NOTE.replace(`characters:\n  - "[[Ireena]]"\n`, "");
	const r = await harnessSave({
		notes: { "Narrative/A letter.md": note, "Character/Ireena.md": IRE_NOTE },
		save: "Narrative/A letter.md",
		server: { [IRE]: { ...IRE_BODY } },
	});
	assert.equal(r.result.ok, false, JSON.stringify(r.result));
	assert.ok(!r.sent.some((b) => b.story), `the letter was created: ${JSON.stringify(r.sent)}`);
	assert.ok(r.notices.some((n) => n.includes('Narrative "A letter" was not created')), JSON.stringify(r.notices));
});

test("★ auto-sync says the trimmed field was not sent once a session; a manual Save says it every time", async () => {
	const { [SERVED_TRIMMED_KEY]: _gone, ...whole } = TRIMMED_LETTER;
	const run = (manual: boolean) => harnessSave({
		notes: { "Narrative/A letter.md": MARKED_NOTE, "Character/Ireena.md": IRE_NOTE },
		save: "Narrative/A letter.md",
		manual,
		server: { [LETTER]: { ...whole, characters: [IRE, STRAHD] }, [IRE]: { ...IRE_BODY }, [STRAHD]: { ...IRE_BODY, id: STRAHD, name: "Strahd" } },
	});
	const told = (n: string[]) => n.filter((x) => x.includes('"characters" not sent')).length;
	const a = await run(false);
	const b = await run(false);
	assert.equal(told(a.notices) + told(b.notices), 1, `${JSON.stringify(a.notices)} ${JSON.stringify(b.notices)}`);
	assert.equal(told((await run(true)).notices), 1);
	assert.equal(told((await run(true)).notices), 1);
});

test("★ Upload: a create that would go out with no recipients is refused and named; the summary says what updates left to the world", async () => {
	const { harnessUpload } = await import("./support/upload-harness");
	const EMPTY = "019e0000-0000-7000-8000-0000000007b3";
	const empty = MARKED_NOTE.replace(`id: ${LETTER}`, `id: ${EMPTY}`).replace("name: A letter", "name: Empty letter").replace(`characters:\n  - "[[Ireena]]"\n`, "");
	const r = await harnessUpload({
		notes: { "Narrative/A letter.md": MARKED_NOTE, "Narrative/Empty letter.md": empty, "Character/Ireena.md": IRE_NOTE },
		changes: [upsert("narrative", { ...TRIMMED_LETTER }), upsert("character", IRE_BODY)],
	});
	assert.ok(!JSON.stringify(r.bulkSent).includes(EMPTY), `the empty letter was created: ${JSON.stringify(r.bulkSent)}`);
	const all = r.notices.join(" | ");
	assert.ok(all.includes('Narrative "Empty letter" was not created'), all);
	assert.ok(/1 note you were shown with someone hidden kept its recipients, sender or lens anchors as onlyworlds\.com holds them \(not sent\)/.test(all), all);
});

test("★ Upload: a lens whose mark names its notes sends x_lens (keel keeps the notes it is not served); the anchors the mark names stay out", async () => {
	const { harnessUpload } = await import("./support/upload-harness");
	const LENS = "019e0000-0000-7000-8000-0000000007d1";
	const lens =
		`---\nname: A lens\nid: ${LENS}\nsupertype: Lens\ncharacters:\n  - "[[Ireena]]"\nx_lens:\n  notes:\n    ${IRE}: watch her\n` +
		`x_served_trimmed:\n  - characters\n  - notes\n---\n\n### Description\n\nWho to watch, now more closely.\n`;
	const r = await harnessUpload({
		notes: { "Construct/A lens.md": lens, "Character/Ireena.md": IRE_NOTE },
		changes: [upsert("construct", { type: "construct", id: LENS, name: "A lens", supertype: "Lens", characters: [IRE], x_lens: { notes: { [IRE]: "watch her" } }, [SERVED_TRIMMED_KEY]: ["characters", "notes"], ...SERVED }), upsert("character", IRE_BODY)],
	});
	const patch = r.patches[LENS] as Record<string, unknown> | undefined;
	assert.ok(patch, `the lens was not sent: ${JSON.stringify(r.calls)}`);
	assert.deepEqual(patch.x_lens, { notes: { [IRE]: "watch her" } }, JSON.stringify(patch));
	assert.ok(!("characters" in patch) && !JSON.stringify(patch).includes("served_trimmed"), JSON.stringify(patch));
	assert.equal(patch.description, "Who to watch, now more closely.");
});

test("★ Copy world carries the mark with the held fields, so Paste back keeps the note's updates from sending them", async () => {
	const { CopyWorldCommand } = await import("../Commands/CopyWorldCommand");
	const { WorldService } = await import("../Scripts/WorldService");
	const { app } = makeApp();
	await download(app, [upsert("character", IRE_BODY), upsert("narrative", TRIMMED_LETTER)], 12);
	const data = (await new CopyWorldCommand(app as never, {} as never, new WorldService(app as never)).collectWorldData("OnlyWorlds/Worlds/Barovia")) as Record<string, Record<string, unknown>[]>;
	const letter = Object.values(data).flat().find((e) => e && e.id === LETTER);
	assert.ok(letter, JSON.stringify(Object.keys(data)));
	assert.deepEqual(letter[SERVED_TRIMMED_KEY], ["characters"]);
	assert.deepEqual(letter.characters, [IRE]);
});

// --- a key no list names ---------------------------------------------------------

test("★ the pull leaves a key no list names out of the note (`server_tenth_key`); the seven and the type's fields stay", () => {
	const fm = apiDataToFrontmatter({ ...IRE_BODY, height: 170, server_tenth_key: "a value", server_tenth_list: ["x"] }, "character", IRE);
	assert.ok(!("server_tenth_key" in fm) && !("server_tenth_list" in fm), JSON.stringify(fm));
	assert.ok(!Object.keys(fm).some((k) => k.includes("tenth")), JSON.stringify(fm));
	assert.equal(fm.height, 170);
	assert.equal(fm.change_seq, 12);
});

test("★ Download then Save: a body with a tenth key gives a note that never sends it", async () => {
	const { app } = makeApp();
	await download(app, [upsert("character", { ...IRE_BODY, height: 170, server_tenth_key: "a value" })], 12);
	const { file, content } = noteOf(app, IRE);
	assert.ok(!content.includes("tenth"), content);
	const parsed = await readElement(app, file);
	assert.ok(parsed);
	assert.ok(!JSON.stringify(parsed.fields).includes("tenth"), JSON.stringify(parsed.fields));
});

test("★ Download records the keys of the notes a lens was served with (.ow-lens-notes.json); a lens without notes clears its entry (keel #717)", async () => {
	const LENS = "019e0000-0000-7000-8000-0000000007d9";
	const { app } = makeApp();
	const lens = { type: "construct", id: LENS, name: "A lens", supertype: "Lens", x_lens: { depth: 1, notes: { [IRE]: "watch her" } }, ...SERVED };
	await download(app, [upsert("character", IRE_BODY), upsert("construct", lens)], 12);
	const path = "OnlyWorlds/Worlds/Barovia/.ow-lens-notes.json";
	assert.deepEqual(JSON.parse(await app.vault.adapter.read(path)), { [LENS]: [IRE] });
	await download(app, [upsert("construct", { ...lens, change_seq: 13, x_lens: { depth: 1 } })], 13);
	assert.deepEqual(JSON.parse(await app.vault.adapter.read(path)), {}, "a pull of the lens without notes takes its record away");
	await download(app, [upsert("construct", { ...lens, change_seq: 14 })], 14);
	assert.deepEqual(JSON.parse(await app.vault.adapter.read(path)), { [LENS]: [IRE] }, "recorded again");
	await download(app, [{ op: "delete", type: "construct", id: LENS, change_seq: 15, updated_at: SERVED.updated_at }], 15);
	assert.deepEqual(JSON.parse(await app.vault.adapter.read(path)), {}, "a deleted lens's record goes with its number");
});
