/**
 * The hidden mark on a create (3.36.0, keel #3284: the world file from onlyworlds.com now says which elements were hidden).
 * A note holding the boolean `hidden: true` creates its element hidden: Upload world's /bulk, Save's single create and
 * Save's create-first /bulk send `hidden: true` for it. Nothing else sends it.
 *
 * - Only `true` travels: an unmarked note, `hidden: false`, a person's own `hidden: text` (a property of theirs) send no key.
 * - A PATCH never carries it, for any note; an element that exists is hidden and unhidden by its own route only.
 * - keel's refusals are named per element, in the plugin's words: `403 hidden_not_allowed` (a key below co-builder) and the
 *   `422` with param `hidden` (the server has the mark off). Nothing was created, and the note keeps its mark.
 */
import "./support/obsidian-shim"; // MUST stay first: routes `obsidian` to the mock
import "./support/bare-paths";
import { test } from "node:test";
import assert from "node:assert/strict";
import { harnessSave } from "./support/save-harness";
import { harnessUpload } from "./support/upload-harness";
import { withCreateMark, hiddenCreateWhy } from "../vault/hidden-create-core";
import { bulkSlotWhy } from "../client-v2";

const A = "019e0000-0000-7000-8000-0000000009a1"; // marked
const B = "019e0000-0000-7000-8000-0000000009a2"; // not marked
const C = "019e0000-0000-7000-8000-0000000009a3"; // hidden: false
const D = "019e0000-0000-7000-8000-0000000009a4"; // a person's own hidden: text
const E = "019e0000-0000-7000-8000-0000000009a5"; // exists on the server, marked

const note = (name: string, id: string, fm = "") => `---\nname: ${name}\nid: ${id}\n${fm}---\n\n### Description\n\nText of ${name}.\n`;

const UPLOAD_NOTES = {
	"Character/Aldra.md": note("Aldra", A, "hidden: true\n"),
	"Character/Bren.md": note("Bren", B),
	"Character/Cass.md": note("Cass", C, "hidden: false\n"),
	"Character/Dov.md": note("Dov", D, "hidden: behind the curtain\n"),
};

// --- the core ---------------------------------------------------------------------

test("withCreateMark adds hidden: true for true and nothing for anything else, leaving the element alone", () => {
	const el = { id: A, name: "Aldra" };
	assert.deepEqual(withCreateMark(el, true), { id: A, name: "Aldra", hidden: true });
	assert.deepEqual(el, { id: A, name: "Aldra" }, "the element was changed in place");
	for (const v of [false, undefined, null, "true", 1, "behind the curtain"]) assert.equal(withCreateMark(el, v), el, `${String(v)} sent the mark`);
});

test("hiddenCreateWhy names the two refusals and no other", () => {
	assert.match(hiddenCreateWhy("hidden_not_allowed", null, 403) ?? "", /only the world's owner or a co-builder/);
	assert.match(hiddenCreateWhy("invalid_request", "hidden", 422) ?? "", /does not take hidden elements right now/);
	assert.equal(hiddenCreateWhy("invalid_request", "name", 422), null);
	assert.equal(hiddenCreateWhy("id_conflict", null, 409), null);
	assert.equal(hiddenCreateWhy(undefined, undefined, undefined), null);
	assert.match(bulkSlotWhy({ status: 403, error: { code: "hidden_not_allowed", message: "x" } }), /co-builder/);
	assert.equal(bulkSlotWhy({ status: 422, error: { code: "invalid_request", param: "name", message: "name is required" } }), "name is required");
});

// --- Upload world ------------------------------------------------------------------

test("★ Upload's /bulk create carries hidden: true for the marked note only; false, text and none send no key", async () => {
	const r = await harnessUpload({ notes: UPLOAD_NOTES, changes: [], answer: true });
	const by = (id: string) => r.bulkSent.find((b) => b.id === id);
	assert.equal(by(A)?.hidden, true, JSON.stringify(by(A)));
	for (const id of [B, C, D]) assert.ok(!("hidden" in (by(id) ?? { hidden: 1 })), `${id}: ${JSON.stringify(by(id))}`);
	// the person's own text is a property of theirs, sent inside x_properties as before
	assert.deepEqual((by(D)?.x_properties as Record<string, unknown> | undefined)?.hidden, "behind the curtain");
	assert.equal(r.bulkSent.length, 4);
});

test("★ Upload's PATCH never carries the mark, marked note or not; the create beside it does", async () => {
	const r = await harnessUpload({
		notes: { "Character/Eli.md": note("Eli", E, "hidden: true\n"), "Character/Aldra.md": note("Aldra", A, "hidden: true\n") },
		changes: [{ op: "upsert", type: "character", id: E, change_seq: 4, updated_at: "x", element: { type: "character", id: E, name: "Eli", change_seq: 4, hidden: true } }],
		answer: true,
	});
	assert.ok(r.patches[E], "no PATCH for the existing element");
	assert.ok(!("hidden" in r.patches[E]), JSON.stringify(r.patches[E]));
	assert.equal(r.bulkSent.find((b) => b.id === A)?.hidden, true);
	assert.ok(!r.bulkSent.some((b) => b.id === E), "the existing element was created again");
});

test("★ a create keel refuses for the mark is named per element, in the plugin's words; the others land", async () => {
	const r = await harnessUpload({ notes: UPLOAD_NOTES, changes: [], answer: true, markRefused: [A] });
	const said = r.notices.join(" | ");
	assert.match(said, /character "Aldra": it is marked hidden, and only the world's owner or a co-builder can create a hidden element/, said);
	assert.match(said, /remove the hidden property to create it open/, said);
	assert.doesNotMatch(said, /Your key cannot create hidden elements/, "keel's own text reached the person");
	// the others landed: the summary counts them, and the three unmarked bodies went without the key (a name match could not fail: the notice names only the first failure)
	assert.match(said, /Upload complete: 3 created, 0 updated, 1 failed/, said);
	for (const id of [B, C, D]) assert.ok(!("hidden" in (r.bulkSent.find((b) => b.id === id) ?? { hidden: 1 })), id);
	assert.equal(r.bulkSent.find((b) => b.id === A)?.hidden, true);
});

const LINKING = {
	"Character/Aldra.md": note("Aldra", A, "hidden: true\n"),
	"Character/Bren.md": `---\nname: Bren\nid: ${B}\nfriends:\n  - "[[Aldra]]"\n---\n\n### Description\n\nText of Bren.\n`,
	"Character/Cass.md": note("Cass", C),
};

test("★ a sibling that landed with a link to a create keel refused is told: keel emptied the link, the note keeps it", async () => {
	// 21 Dec on production, a contributor's key: the bulk answered 403 for the marked one and 201 for the sibling, whose friends came back [].
	const r = await harnessUpload({ notes: LINKING, changes: [], answer: true, markRefused: [A] });
	const said = r.notices.join(" | ");
	assert.match(said, /Upload complete: 2 created, 0 updated, 1 failed\./, said);
	assert.match(said, /Links to Character "Aldra" \(not created\) left out of 1 note\./, said);
});

test("a create keel answers 409 for with the same type held there is not a lost link (the element exists)", async () => {
	const r = await harnessUpload({ notes: LINKING, changes: [], answer: true, conflict: [A] });
	const said = r.notices.join(" | ");
	assert.match(said, /Upload complete: 2 created, 0 updated, 1 failed/, said);
	assert.doesNotMatch(said, /left out/, said);
});

test("a 409 whose id is another type's, or another world's, leaves no element: the link to it is told", async () => {
	for (const conflictMsg of ["An element with id X already exists as a location in this world.", "id X is already used by an element in another world."]) {
		const r = await harnessUpload({ notes: LINKING, changes: [], answer: true, conflict: [A], conflictMsg });
		assert.match(r.notices.join(" | "), /Links to Character "Aldra" \(not created\) left out of 1 note\./, conflictMsg + " :: " + r.notices.join(" | "));
	}
});

test("★ a note that already exists and now links the refused one is sent without that link, not refused whole, and says so once", async () => {
	// keel answers 400 invalid_link to an update naming an element that was never made, and every other edit of the note goes with it
	const r = await harnessUpload({
		notes: {
			"Character/Aldra.md": note("Aldra", A, "hidden: true\n"),
			"Character/Eli.md": `---\nname: Eli\nid: ${E}\nfriends:\n  - "[[Aldra]]"\n---\n\n### Description\n\nEli, edited here.\n`,
		},
		changes: [{ op: "upsert", type: "character", id: E, change_seq: 4, updated_at: "x", element: { type: "character", id: E, name: "Eli", description: "Eli.", change_seq: 4 } }],
		answer: true,
		markRefused: [A],
	});
	const said = r.notices.join(" | ");
	assert.ok(r.patches[E], "no PATCH for the existing note: " + said);
	assert.ok(!JSON.stringify(r.patches[E]).includes(A), "the PATCH still names the refused id: " + JSON.stringify(r.patches[E]));
	assert.match(String(r.patches[E].description), /Eli, edited here/, JSON.stringify(r.patches[E]));
	assert.match(said, /Links to Character "Aldra" \(not created\) left out of 1 note\./, said);
});

test("the held-links record of an update that dropped the refused link says what travelled, no more", async () => {
	const r = await harnessUpload({
		notes: {
			"Character/Aldra.md": note("Aldra", A, "hidden: true\n"),
			"Character/Eli.md": `---\nname: Eli\nid: ${E}\nfriends:\n  - "[[Aldra]]"\n---\n\n### Description\n\nEli, edited here.\n`,
		},
		changes: [{ op: "upsert", type: "character", id: E, change_seq: 4, updated_at: "x", element: { type: "character", id: E, name: "Eli", description: "Eli.", change_seq: 4 } }],
		answer: true,
		markRefused: [A],
		seqs: { [E]: 4 },
		heldLinks: { [E]: { seq: 4, links: {} } },
		answerSeq: () => 5,
	});
	assert.ok(r.patches[E], "no PATCH");
	assert.ok(!JSON.stringify(r.heldRecord[E] ?? {}).includes(A), "the record says the world holds the refused id: " + JSON.stringify(r.heldRecord[E]));
});

test("a created note whose links were already left out before the send is one note, not two", async () => {
	const r = await harnessUpload({
		notes: {
			"Character/Aldra.md": note("Aldra", A, "hidden: true\n"),
			"Character/Bren.md": `---\nname: Bren\nid: ${B}\nfriends:\n  - "[[Aldra]]"\n  - "[[Ghost]]"\n---\n\n### Description\n\nText of Bren.\n`,
			"Character/Ghost.md": note("Ghost", D),
		},
		changes: [{ op: "delete", type: "character", id: D, change_seq: 5, updated_at: "x", reason: "hidden" }],
		answer: true,
		markRefused: [A],
	});
	const said = r.notices.join(" | ");
	// both links are really left out of the one note: the strip before the send (Ghost, hidden since the pull) and the refusal (Aldra)
	assert.match(said, /Links to an element hidden by the world's owner \(.*\), Character "Aldra" \(not created\) left out of 1 note\./, said);
	assert.doesNotMatch(said, /left out of 2 notes/, said);
});

test("★ a server with the mark off (422, param hidden) is named the same way", async () => {
	const r = await harnessUpload({ notes: UPLOAD_NOTES, changes: [], answer: true, markRefused: [A], markOff: true });
	assert.match(r.notices.join(" | "), /character "Aldra": it is marked hidden, and onlyworlds\.com does not take hidden elements right now/);
});

// --- Save --------------------------------------------------------------------------

test("★ Save's single create sends hidden: true for a marked note, nothing for the others", async () => {
	const fed = { feed: [] as { id: string; op: string }[], cursor: { cursor: "c1", head: 1 } };
	const marked = await harnessSave({ notes: { "Character/Aldra.md": UPLOAD_NOTES["Character/Aldra.md"] }, save: "Character/Aldra.md", ...fed });
	assert.equal(marked.result.ok, true, JSON.stringify(marked.result));
	assert.equal(marked.sent[0].hidden, true, JSON.stringify(marked.sent));
	for (const [rel, id] of [["Character/Bren.md", B], ["Character/Cass.md", C], ["Character/Dov.md", D]] as const) {
		const r = await harnessSave({ notes: { [rel]: UPLOAD_NOTES[rel] }, save: rel, ...fed });
		assert.equal(r.result.ok, true, `${id} ${JSON.stringify(r.result)}`);
		assert.ok(!("hidden" in r.sent[0]), `${id}: ${JSON.stringify(r.sent[0])}`);
	}
});

test("★ Save's PATCH never carries the mark", async () => {
	const r = await harnessSave({
		notes: { "Character/Eli.md": note("Eli", E, "hidden: true\n").replace("Text of Eli.", "Edited.") },
		save: "Character/Eli.md",
		server: { [E]: { name: "Eli", description: "Text of Eli.", hidden: true, change_seq: 4 } },
	});
	assert.equal(r.result.ok, true, JSON.stringify(r.result));
	assert.ok(r.calls.some((c) => c.startsWith("update")), r.calls.join(" | "));
	assert.ok(r.sent.every((b) => !("hidden" in b)), JSON.stringify(r.sent));
});

test("★ a create-first target carries its own mark, and the note saved carries its own, each from its own note", async () => {
	const r = await harnessSave({
		notes: {
			"Character/Aldra.md": `---\nname: Aldra\nid: ${A}\nhidden: true\nfriends:\n  - "[[Bren]]"\n  - "[[Dov]]"\n---\n\n### Description\n\nText of Aldra.\n`,
			"Character/Bren.md": note("Bren", B),
			"Character/Dov.md": note("Dov", D, "hidden: true\n"),
		},
		save: "Character/Aldra.md",
		feed: [],
		cursor: { cursor: "c1", head: 1 },
	});
	assert.equal(r.result.ok, true, JSON.stringify(r.result));
	assert.ok(r.calls.includes("bulk"), r.calls.join(" | "));
	const sent = (id: string) => r.sent.find((b) => b.id === id);
	assert.equal(sent(A)?.hidden, true, JSON.stringify(sent(A)));
	assert.equal(sent(D)?.hidden, true, JSON.stringify(sent(D)));
	assert.ok(!("hidden" in (sent(B) ?? { hidden: 1 })), JSON.stringify(sent(B)));
});

test("★ a single create keel refuses for the mark says why, in the plugin's words", async () => {
	const r = await harnessSave({ notes: { "Character/Aldra.md": UPLOAD_NOTES["Character/Aldra.md"] }, save: "Character/Aldra.md", feed: [], cursor: { cursor: "c1", head: 1 }, markRefused: true });
	assert.equal(r.result.ok, false);
	const said = JSON.stringify(r.result) + " | " + r.notices.join(" | ");
	assert.match(said, /Could not create Character: it is marked hidden, and only the world's owner or a co-builder/, said);
	assert.doesNotMatch(said, /Your key cannot create hidden elements/, said);
});

test("★ a create-first batch with a marked target keel refuses names the target and writes nothing", async () => {
	const r = await harnessSave({
		notes: {
			"Character/Aldra.md": `---\nname: Aldra\nid: ${A}\nfriends:\n  - "[[Dov]]"\n---\n\n### Description\n\nText of Aldra.\n`,
			"Character/Dov.md": note("Dov", D, "hidden: true\n"),
		},
		save: "Character/Aldra.md",
		feed: [],
		cursor: { cursor: "c1", head: 1 },
		markRefused: true,
	});
	assert.equal(r.result.ok, false);
	const said = JSON.stringify(r.result) + " | " + r.notices.join(" | ");
	assert.match(said, /Character "Dov": it is marked hidden, and only the world's owner or a co-builder/, said);
});

// --- after the cold read ------------------------------------------------------------

import { CopyWorldCommand } from "../Commands/CopyWorldCommand";
import { PasteWorldCommand } from "../Commands/PasteWorldCommand";
import { WorldService } from "../Scripts/WorldService";
import { makeApp } from "./support/obsidian-mock";
import { itemLabel, leftOutLines } from "../Modals/CreateFirstModal";
import type { App } from "obsidian";

test("★ Copy world carries the mark, and Paste world writes it back to the note: a world moved by the clipboard keeps its hidden elements hidden", async () => {
	const src = makeApp();
	await src.vault.seed("OnlyWorlds/Worlds/W/World.md", "- **API Key:** ow_k_test\n- **Name:** W\n");
	await src.vault.seed("OnlyWorlds/Worlds/W/Elements/Character/Aldra.md", UPLOAD_NOTES["Character/Aldra.md"]);
	await src.vault.seed("OnlyWorlds/Worlds/W/Elements/Character/Bren.md", UPLOAD_NOTES["Character/Bren.md"]);
	const data = (await new CopyWorldCommand(src.app as App, {} as never, new WorldService(src.app as App), { settings: { hiddenOnServer: {} } }).collectWorldData("OnlyWorlds/Worlds/W")) as Record<string, Record<string, unknown>[]>;
	const el = (id: string) => (data.Character ?? []).find((e) => e.id === id);
	assert.equal(el(A)?.hidden, true, JSON.stringify(el(A)));
	assert.ok(!("hidden" in (el(B) ?? { hidden: 1 })), JSON.stringify(el(B)));
	assert.ok(!("hidden" in ((el(A)?.x_properties as object | undefined) ?? {})), "the mark rode inside x_properties");
	// into another vault, by Paste world's own writer
	const dst = makeApp();
	await dst.vault.seed("OnlyWorlds/Worlds/V/World.md", "- **API Key:** ow_k_test\n");
	await dst.vault.createFolder("OnlyWorlds/Worlds/V/Elements");
	await new PasteWorldCommand(dst.app, {} as never).generateElementNotes("OnlyWorlds/Worlds/V/Elements", data, false);
	const text = (name: string) => [...dst.vault.files.entries()].find(([p]) => p.endsWith(`/${name}.md`))?.[1].content ?? "";
	assert.match(text("Aldra"), /^hidden: true$/m, text("Aldra"));
	assert.doesNotMatch(text("Bren"), /^hidden:/m, text("Bren"));
	// and that note, uploaded to a world that lacks it, creates it hidden
	const up = await harnessUpload({ notes: { "Character/Aldra.md": text("Aldra") }, changes: [], answer: true });
	assert.equal(up.bulkSent.find((b) => b.id === A)?.hidden, true);
});

test("★ auto-sync says a refused hidden create once a session for the note; Save element says it each time", async () => {
	const fed = { feed: [] as { id: string; op: string }[], cursor: { cursor: "c1", head: 1 } };
	const one = (manual: boolean) => harnessSave({ notes: { "Character/Aldra.md": UPLOAD_NOTES["Character/Aldra.md"] }, save: "Character/Aldra.md", ...fed, markRefused: true, manual });
	const first = await one(false);
	const second = await one(false);
	assert.match(first.notices.join(" | "), /only the world's owner or a co-builder/, "the first auto-sync said nothing");
	assert.equal(second.notices.filter((n) => /co-builder/.test(n)).length, 0, `auto-sync said it again: ${second.notices.join(" | ")}`);
	assert.equal(second.result.ok, false);
	const manual = await one(true);
	assert.match(manual.notices.join(" | "), /co-builder/, "Save element did not say it");
});

test("the create-first list marks a target that is created hidden; a left-out line is unchanged", () => {
	assert.equal(itemLabel({ type: "character", name: "Dov", createdHidden: true }), 'Character "Dov" (hidden)');
	assert.equal(itemLabel({ type: "character", name: "Dov" }), 'Character "Dov"');
	assert.match(leftOutLines([{ type: "character", name: "Dov", hidden: true }])[0], /hidden by the world's owner and is left out/);
});

test("★ Save's create-first dialog is handed which targets are created hidden: the marked one, not the open one", async () => {
	const r = await harnessSave({
		notes: {
			"Character/Aldra.md": `---\nname: Aldra\nid: ${A}\nfriends:\n  - "[[Bren]]"\n  - "[[Dov]]"\n---\n\n### Description\n\nText of Aldra.\n`,
			"Character/Bren.md": note("Bren", B),
			"Character/Dov.md": note("Dov", D, "hidden: true\n"),
		},
		save: "Character/Aldra.md",
		feed: [],
		cursor: { cursor: "c1", head: 1 },
	});
	const asked = r.asked.find((m) => Array.isArray((m as { items?: unknown }).items)) as { items: { name: string; createdHidden?: boolean }[] } | undefined;
	assert.ok(asked, "no create-first dialog was shown");
	const by = Object.fromEntries(asked.items.map((i) => [i.name, i.createdHidden === true]));
	assert.deepEqual(by, { Bren: false, Dov: true });
});
