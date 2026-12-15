/**
 * A link field is sent only when the person changed it (vault/held-links-core.ts).
 *
 * A contributor or a guest pulls a note whose `friends` lacks an element hidden from them ([V]); the world's owner unhides it
 * (the world holds [V, X], the element's change_seq does not move); the person edits only the description and saves. Save sent
 * every field differing from the world as it is now, so friends [V] went out and X was taken out of the world; Upload world sent
 * every field the note holds, with the same result. Now each note's link ids are recorded when it is pulled or saved, with the
 * change_seq it was at (`.ow-held-links.json`), and Save and Upload send a link field only when the note's ids differ from an
 * entry at the note's own number.
 */
import "./support/obsidian-shim"; // MUST stay first: routes `obsidian` to the mock
import { test } from "node:test";
import assert from "node:assert/strict";
import type { App, TFile } from "obsidian";
import { makeApp, setRequestUrl, __notices, __requests } from "./support/obsidian-mock";
import { harnessSave } from "./support/save-harness";
import { harnessUpload } from "./support/upload-harness";
import { DownloadWorldCommand } from "../Commands/DownloadWorldCommand";
import { SaveElementCommand } from "../Commands/SaveElementCommand";
import { V2Client } from "../client-v2";
import { entryToRecord, heldAt, heldBackDiffering, heldLinksOf, linkIdsIn, withoutUnchangedLinks } from "../vault/held-links-core";

const ANA = "019e0000-0000-7000-8000-0000000009a1";
const VEE = "019e0000-0000-7000-8000-0000000009a2";
const XAN = "019e0000-0000-7000-8000-0000000009a3";
const WEN = "019e0000-0000-7000-8000-0000000009a4";
const DEE = "019e0000-0000-7000-8000-0000000009a5";
const LOC = "019e0000-0000-7000-8000-0000000009b1";
const PIN = "019e0000-0000-7000-8000-0000000009c1";
const MAP = "019e0000-0000-7000-8000-0000000009c2";

const HELD = "~/.ow-held-links.json";
const HELD_PATH = "OnlyWorlds/Worlds/W/.ow-held-links.json";
const SEQ_PATH = "OnlyWorlds/Worlds/W/.ow-seq.json";
const STALE = "changed on onlyworlds.com since this note was pulled";

const note = (id: string, name: string, links = "", description = `About ${name}.`) =>
	`---\nname: ${name}\nid: ${id}\n${links}---\n\n### Description\n\n${description}\n`;
const friends = (...names: string[]) => `friends:\n${names.map((n) => `  - "[[${n}]]"\n`).join("")}`;
const cast = {
	"Character/Vee.md": note(VEE, "Vee"),
	"Character/Wen.md": note(WEN, "Wen"),
};
const castOnServer = { [VEE]: { name: "Vee" }, [WEN]: { name: "Wen" } };
const anaOnServer = (extra: Record<string, unknown> = {}) => ({ name: "Ana", description: "About Ana.", friends: [VEE, XAN], change_seq: 5, ...extra });
const answered = (extra: Record<string, unknown>) => ({ [ANA]: { id: ANA, ...anaOnServer(extra) } });
const readJson = async (app: App, path: string) => JSON.parse((await app.vault.adapter.read(path)) as string);
/** A record entry: the links, at the change_seq the note was at. */
const at = (seq: number, links: Record<string, string[]>) => ({ seq, links });
/** A record a build with the order writes: the ids as given are the note's order, `links` holds them sorted. */
const atO = (seq: number, links: Record<string, string[]>) => ({ seq, links: Object.fromEntries(Object.entries(links).map(([k, v]) => [k, [...v].sort()])), order: links });
/** What heldAt gives for an entry an older build wrote (sorted ids, no order). */
const view = (links: Record<string, string[]>, order: Record<string, string[]> = {}) => ({ links, order });
const heldFile = (entries: Record<string, unknown>) => ({ [HELD]: JSON.stringify(entries) });

/** Makes every write of the held-links record fail, as a full disk or a locked file would. */
function failRecordWrites(app: App): void {
	const adapter = app.vault.adapter as unknown as { write(p: string, t: string): Promise<void> };
	const write = adapter.write.bind(adapter);
	adapter.write = async (p: string, t: string) => {
		if (p.endsWith(".ow-held-links.json")) throw new Error("disk full");
		return write(p, t);
	};
}

// --- the pure layer ---------------------------------------------------------------------------------------------------

test("linkIdsIn: ids, lists and the server's { id } stubs, sorted and once; [] for an empty value", () => {
	assert.deepEqual(linkIdsIn([VEE, ANA, VEE]), [ANA, VEE]);
	assert.deepEqual(linkIdsIn([{ id: VEE, name: "Vee" }, ANA]), [ANA, VEE]);
	assert.deepEqual(linkIdsIn(VEE), [VEE]);
	for (const v of [null, undefined, "", [], {}]) assert.deepEqual(linkIdsIn(v), [], JSON.stringify(v));
});

test("heldLinksOf: only the type's link fields and a Pin's element_type, each a key the fields hold", () => {
	assert.deepEqual(heldLinksOf("character", { name: "Ana", friends: [VEE], location: null, description: "x", x_ally: VEE }), { friends: [VEE], location: [] });
	assert.deepEqual(heldLinksOf("pin", { name: "P", element_type: "character", element_id: ANA, x: 3 }), { element_type: ["character"], element_id: [ANA] });
});

test("withoutUnchangedLinks: a field holding the recorded ids is left out, an edited or emptied one stays; no record, nothing left out", () => {
	const payload = { name: "Ana", friends: [VEE], location: null, rivals: [WEN] };
	const out = withoutUnchangedLinks("character", payload, view({ friends: [VEE], location: [LOC], rivals: [] }));
	assert.deepEqual(out.payload, { name: "Ana", location: null, rivals: [WEN] }, "the emptied location and the edited rivals are sent");
	assert.deepEqual(out.heldBack, ["friends"]);
	assert.equal(withoutUnchangedLinks("character", payload, undefined).payload, payload);
	assert.equal(withoutUnchangedLinks("character", payload, view({})).payload, payload, "a field with no entry is sent as before");
	assert.deepEqual(heldBackDiffering(payload, ["friends"], { friends: [VEE, XAN] }), ["friends"]);
	assert.deepEqual(heldBackDiffering(payload, ["friends"], { friends: [{ id: VEE }] }), []);
});

test("withoutUnchangedLinks: the generic pair is held back only whole, when both halves equal the record", () => {
	const pin = { name: "P", element_type: "", element_id: null, map: MAP };
	assert.deepEqual(withoutUnchangedLinks("pin", pin, view({ element_id: [], element_type: [], map: [] })).payload, { name: "P", map: MAP });
	assert.deepEqual(withoutUnchangedLinks("pin", pin, view({ element_id: [], map: [] })).payload, pin, "a half with no record: the pair is sent");
	const typed = { name: "P", element_type: "location", element_id: ANA };
	assert.deepEqual(withoutUnchangedLinks("pin", typed, view({ element_id: [ANA], element_type: ["character"] })).payload, typed, "a changed type is a change");
});

test("heldAt: an entry is used only at the number it was written at; entryToRecord: the sendable links, at the number, nothing else", () => {
	assert.deepEqual(heldAt(at(5, { friends: [VEE] }), 5), view({ friends: [VEE] }));
	assert.equal(heldAt(at(5, { friends: [VEE] }), 6), undefined);
	assert.equal(heldAt(at(5, { friends: [VEE] }), null), undefined);
	assert.equal(heldAt(undefined, 5), undefined);
	assert.deepEqual(entryToRecord("character", { name: "Ana", friends: [WEN, VEE] }, 6), atO(6, { friends: [WEN, VEE] }), "the sorted ids and the note's own order");
	assert.equal(entryToRecord("character", { friends: [VEE] }, null), null);
});

// --- Save -------------------------------------------------------------------------------------------------------------

test("★ Save: a description edit leaves friends as the world holds it, a link unhidden since the pull included", async () => {
	const r = await harnessSave({
		notes: { ...cast, "Character/Ana.md": note(ANA, "Ana", friends("Vee"), "About Ana, edited."), ...heldFile({ [ANA]: at(5, { friends: [VEE] }) }) },
		save: "Character/Ana.md",
		seqs: { [ANA]: 5 },
		server: { [ANA]: anaOnServer() },
		answer: answered({ description: "About Ana, edited.", change_seq: 6 }),
	});
	assert.equal(r.result.ok, true, r.notices.join(" | "));
	assert.equal(r.sent.length, 1);
	assert.equal(r.sent[0].description, "About Ana, edited.");
	assert.ok(!("friends" in r.sent[0]), `friends must not be sent: ${JSON.stringify(r.sent[0])}`);
	assert.deepEqual((await readJson(r.app, HELD_PATH))[ANA], at(6, { friends: [VEE] }));
});

test("★ Save: a renamed target is no change (ids are compared, not names)", async () => {
	const r = await harnessSave({
		notes: { "Character/Vee the Bold.md": note(VEE, "Vee the Bold"), "Character/Ana.md": note(ANA, "Ana", friends("Vee the Bold"), "About Ana, edited."), ...heldFile({ [ANA]: at(5, { friends: [VEE] }) }) },
		save: "Character/Ana.md",
		seqs: { [ANA]: 5 },
		server: { [ANA]: anaOnServer() },
	});
	assert.ok(!("friends" in r.sent[0]), JSON.stringify(r.sent[0]));
});

const pinNote = (elementId: string, elementType: string) =>
	`---\nname: Here\nid: ${PIN}\nmap: "[[Old map]]"\nelement_id:${elementId ? ` ${elementId}` : ""}\n---\n\n### Description\n\nA pin, edited.\n\n### Element type\n\n${elementType}\n`;
const pinOnServer = { name: "Here", description: "A pin.", map: MAP, element_type: "character", element_id: ANA, change_seq: 5 };

test("★ Save: a single link and a Pin's generic pair, empty at the pull and filled in the world since, are not cleared", async () => {
	const ana = await harnessSave({
		notes: { "Character/Ana.md": note(ANA, "Ana", "location:\n", "About Ana, edited."), ...heldFile({ [ANA]: at(5, { location: [] }) }) },
		save: "Character/Ana.md",
		seqs: { [ANA]: 5 },
		server: { [ANA]: { name: "Ana", description: "About Ana.", location: LOC, change_seq: 5 } },
	});
	assert.equal(ana.sent.length, 1, ana.notices.join(" | "));
	assert.ok(!("location" in ana.sent[0]), JSON.stringify(ana.sent[0]));

	const pin = await harnessSave({
		notes: { "Map/Old map.md": note(MAP, "Old map"), "Pin/Here.md": pinNote("", ""), ...heldFile({ [PIN]: at(5, { map: [MAP], element_id: [], element_type: [] }) }) },
		save: "Pin/Here.md",
		seqs: { [PIN]: 5 },
		server: { [PIN]: pinOnServer },
	});
	assert.equal(pin.sent.length, 1, pin.notices.join(" | "));
	assert.equal(pin.sent[0].description, "A pin, edited.");
	assert.ok(!("element_id" in pin.sent[0]) && !("element_type" in pin.sent[0]), JSON.stringify(pin.sent[0]));
});

test("★ Save: a Pin whose element_type alone changed sends the pair whole", async () => {
	const r = await harnessSave({
		notes: { "Map/Old map.md": note(MAP, "Old map"), "Pin/Here.md": pinNote(ANA, "location"), ...heldFile({ [PIN]: at(5, { map: [MAP], element_id: [ANA], element_type: ["character"] }) }) },
		save: "Pin/Here.md",
		seqs: { [PIN]: 5 },
		server: { [PIN]: pinOnServer },
	});
	assert.equal(r.sent.length, 1, r.notices.join(" | "));
	assert.equal(r.sent[0].element_type, "location", JSON.stringify(r.sent[0]));
	assert.equal(r.sent[0].element_id, ANA);
});

test("★ trap 1: a held-back field differing from a world that moved past the note's number: refused as stale, the number kept", async () => {
	const r = await harnessSave({
		notes: { ...cast, "Character/Ana.md": note(ANA, "Ana", friends("Vee")), ...heldFile({ [ANA]: at(5, { friends: [VEE] }) }) },
		save: "Character/Ana.md",
		seqs: { [ANA]: 5 },
		server: { [ANA]: anaOnServer({ change_seq: 6 }) }, // another writer added X at 6
	});
	assert.equal(r.result.ok, false);
	assert.deepEqual(r.sent, []);
	assert.ok(r.notices.some((n) => n.includes(STALE)), r.notices.join(" | "));
	assert.equal((await readJson(r.app, SEQ_PATH))[ANA], 5, "the note does not adopt 6: its next edit of friends must not pass If-Match");
});

test("★ trap 1: the same at the note's own number (an unhide does not move it) is up to date, nothing sent", async () => {
	const r = await harnessSave({
		notes: { ...cast, "Character/Ana.md": note(ANA, "Ana", friends("Vee")), ...heldFile({ [ANA]: at(5, { friends: [VEE] }) }) },
		save: "Character/Ana.md",
		seqs: { [ANA]: 5 },
		server: { [ANA]: anaOnServer() },
	});
	assert.deepEqual(r.result, { ok: true, outcome: "unchanged" });
	assert.deepEqual(r.sent, []);
	assert.equal((await readJson(r.app, SEQ_PATH))[ANA], 5);
});

test("★ traps 2 and 3: an edited field is sent as the note holds it, and the record is the note's, never the answer's", async () => {
	const r = await harnessSave({
		notes: { ...cast, "Character/Ana.md": note(ANA, "Ana", friends("Vee", "Wen")), ...heldFile({ [ANA]: at(5, { friends: [VEE] }) }) },
		save: "Character/Ana.md",
		seqs: { [ANA]: 5 },
		server: { [ANA]: anaOnServer(), ...castOnServer },
		answer: answered({ friends: [VEE, WEN, XAN], change_seq: 6 }),
	});
	assert.equal(r.sent.length, 1, r.notices.join(" | "));
	assert.deepEqual(r.sent[0].friends, [VEE, WEN]);
	assert.deepEqual((await readJson(r.app, HELD_PATH))[ANA], atO(6, { friends: [VEE, WEN] }), "the note's links, not the answer's [V, W, X]");
});

test("★ trap 4: a link field the person emptied is a change and is sent", async () => {
	const r = await harnessSave({
		notes: { "Character/Ana.md": note(ANA, "Ana", "friends: []\nlocation:\n"), ...heldFile({ [ANA]: at(5, { friends: [VEE], location: [LOC] }) }) },
		save: "Character/Ana.md",
		seqs: { [ANA]: 5 },
		server: { [ANA]: anaOnServer({ location: LOC }) },
		answer: answered({ friends: [], change_seq: 6 }),
	});
	assert.equal(r.sent.length, 1, r.notices.join(" | "));
	assert.deepEqual(r.sent[0].friends, []);
	assert.equal(r.sent[0].location, null);
	assert.deepEqual((await readJson(r.app, HELD_PATH))[ANA], atO(6, { friends: [], location: [] }));
});

test("★ trap 5: a link left out as deleted is not recorded, and the shorter list it leaves is not sent over the world's", async () => {
	const r = await harnessSave({
		notes: { ...cast, "Character/Dee.md": note(DEE, "Dee"), "Character/Ana.md": note(ANA, "Ana", friends("Vee", "Dee"), "About Ana, edited."), ...heldFile({ [ANA]: at(5, { friends: [VEE] }) }) },
		save: "Character/Ana.md",
		seqs: { [ANA]: 5 },
		server: { [ANA]: anaOnServer() },
		gone: [DEE],
		answer: answered({ description: "About Ana, edited.", change_seq: 6 }),
	});
	assert.equal(r.sent.length, 1, r.notices.join(" | "));
	assert.ok(!("friends" in r.sent[0]), `friends less Dee is the pulled [V]: not sent over [V, X]: ${JSON.stringify(r.sent[0])}`);
	assert.deepEqual((await readJson(r.app, HELD_PATH))[ANA], at(6, { friends: [VEE] }), "Dee never travelled: not recorded; the entry had no order and the world holds a link the note was not shown: none recorded");
});

test("★ Save (#3040): a field held back keeps its whole record when another field's link is left out", async () => {
	// friends holds Vee and Dee as pulled (held back); rivals names Dee, hidden from this reader since (hiding moves no change number): Dee is left out of rivals only.
	const rivals = (...names: string[]) => `rivals:\n${names.map((n) => `  - "[[${n}]]"\n`).join("")}`;
	const r = await harnessSave({
		notes: { ...cast, "Character/Dee.md": note(DEE, "Dee"), "Character/Ana.md": note(ANA, "Ana", friends("Vee", "Dee") + rivals("Dee"), "About Ana, edited."), ...heldFile({ [ANA]: atO(5, { friends: [VEE, DEE], rivals: [] }) }) },
		save: "Character/Ana.md",
		seqs: { [ANA]: 5 },
		server: { [ANA]: anaOnServer({ friends: [VEE] }) },
		manual: false,
		deleted: [DEE],
		hidden: [DEE],
		answer: answered({ description: "About Ana, edited.", change_seq: 6 }),
	});
	assert.equal(r.sent.length, 1, r.notices.join(" | "));
	assert.ok(!("friends" in r.sent[0]), `friends was not touched: ${JSON.stringify(r.sent[0])}`);
	const rec = (await readJson(r.app, HELD_PATH))[ANA];
	assert.deepEqual(rec?.order?.friends, [VEE, DEE], `the world still holds Dee in friends; Dee was left out of rivals only: ${JSON.stringify(rec)}`);
	assert.deepEqual(rec?.order?.rivals, [], JSON.stringify(rec));
});

test("★ trap 5: a link left out as hidden is not recorded, so once in view again the next save sends it", async () => {
	const first = await harnessSave({
		notes: { ...cast, "Character/Ana.md": note(ANA, "Ana", friends("Vee", "Wen")), ...heldFile({ [ANA]: at(5, { friends: [VEE] }) }) },
		save: "Character/Ana.md",
		manual: false,
		seqs: { [ANA]: 5 },
		server: { [ANA]: anaOnServer({ friends: [VEE] }) },
		deleted: [WEN],
		hidden: [WEN],
	});
	assert.deepEqual(first.sent, [], first.notices.join(" | "));
	assert.deepEqual((await readJson(first.app, HELD_PATH))[ANA], atO(5, { friends: [VEE] }));
	const again = await harnessSave({
		notes: { ...cast, "Character/Ana.md": note(ANA, "Ana", friends("Vee", "Wen")), ...heldFile(await readJson(first.app, HELD_PATH)) },
		save: "Character/Ana.md",
		manual: false,
		seqs: { [ANA]: 5 },
		server: { [ANA]: anaOnServer({ friends: [VEE] }) },
	});
	assert.deepEqual(again.sent[0]?.friends, [VEE, WEN], again.notices.join(" | "));
});

test("★ a record write that fails after a landed Save leaves an entry at the old number: the person's reversal is sent", async () => {
	// Pulled at 5 with [V]; the person adds Wen and saves (6), and the record's write fails.
	const add = await harnessSave({
		notes: { ...cast, "Character/Ana.md": note(ANA, "Ana", friends("Vee", "Wen")), ...heldFile({ [ANA]: at(5, { friends: [VEE] }) }) },
		save: "Character/Ana.md",
		seqs: { [ANA]: 5 },
		server: { [ANA]: anaOnServer({ friends: [VEE] }), ...castOnServer },
		answer: answered({ friends: [VEE, WEN], change_seq: 6 }),
		during: async ({ app }) => failRecordWrites(app),
	});
	assert.deepEqual(add.sent[0]?.friends, [VEE, WEN], add.notices.join(" | "));
	assert.equal((await readJson(add.app, SEQ_PATH))[ANA], 6);
	const left = await readJson(add.app, HELD_PATH);
	assert.deepEqual(left[ANA], at(5, { friends: [VEE] }), "the write failed: the old entry stands");
	// Then the person takes Wen out again: the note is [V] as the stale entry says, but the world holds [V, W] at 6.
	const undo = await harnessSave({
		notes: { ...cast, "Character/Ana.md": note(ANA, "Ana", friends("Vee")), ...heldFile(left) },
		save: "Character/Ana.md",
		seqs: { [ANA]: 6 },
		server: { [ANA]: anaOnServer({ friends: [VEE, WEN], change_seq: 6 }), ...castOnServer },
	});
	assert.deepEqual(undo.result, { ok: true, outcome: "updated" }, undo.notices.join(" | "));
	assert.deepEqual(undo.sent[0]?.friends, [VEE]);
});

test("★ a save with nothing to send while a link field is uncompared (a half-typed link) takes no newer number: the fixed link is refused as stale", async () => {
	// Pulled [V, W] at 5; another writer removes W (6); the note holds V, W and a typo no note answers, so friends is never compared.
	const notes = (fr: string) => ({ ...cast, "Character/Xan.md": note(XAN, "Xan"), "Character/Ana.md": note(ANA, "Ana", fr) });
	const typo = await harnessSave({
		notes: { ...notes(friends("Vee", "Wen", "Xann")), ...heldFile({ [ANA]: at(5, { friends: [VEE, WEN] }) }) },
		save: "Character/Ana.md",
		seqs: { [ANA]: 5 },
		server: { [ANA]: anaOnServer({ friends: [VEE], change_seq: 6 }), ...castOnServer },
	});
	assert.deepEqual(typo.sent, [], typo.notices.join(" | "));
	assert.equal(typo.result.ok, true);
	assert.equal((await readJson(typo.app, SEQ_PATH))[ANA], 0, "the note took a read one of its fields was never compared with (declined, it is put at 0)");
	const entry = (await readJson(typo.app, HELD_PATH))[ANA];
	assert.deepEqual(entry, at(5, { friends: [VEE, WEN] }), "the links record moved with no number");
	// The person fixes the typo: the note is still at 5, so the save is refused as stale and W, which the other writer removed, is not sent back.
	const fixed = await harnessSave({
		notes: { ...notes(friends("Vee", "Wen", "Xan")), ...heldFile({ [ANA]: entry }) },
		save: "Character/Ana.md",
		seqs: { [ANA]: 0 },
		server: { [ANA]: anaOnServer({ friends: [VEE], change_seq: 6 }), ...castOnServer, [XAN]: { name: "Xan" } },
	});
	assert.deepEqual(fixed.sent, [], fixed.notices.join(" | "));
	assert.ok(fixed.notices.some((n) => n.includes(STALE)), fixed.notices.join(" | "));
});

test("★ a half-typed link saved at the same number keeps the field's entry: deleting it again sends nothing over the world's", async () => {
	// Pulled [V] at 5; the world holds [V, X] at 5 (X unhidden since); the person half-types a link and auto-sync saves.
	const typing = await harnessSave({
		notes: { ...cast, "Character/Ana.md": note(ANA, "Ana", friends("Vee", "Xa")), ...heldFile({ [ANA]: at(5, { friends: [VEE] }) }) },
		save: "Character/Ana.md",
		manual: false,
		seqs: { [ANA]: 5 },
		server: { [ANA]: anaOnServer() },
	});
	assert.deepEqual(typing.sent, [], typing.notices.join(" | "));
	const entry = (await readJson(typing.app, HELD_PATH))[ANA];
	assert.deepEqual(entry, at(5, { friends: [VEE] }), "same number: the field's entry carries forward");
	// They delete the half-typed link and edit the description.
	const undo = await harnessSave({
		notes: { ...cast, "Character/Ana.md": note(ANA, "Ana", friends("Vee"), "About Ana, edited."), ...heldFile({ [ANA]: entry }) },
		save: "Character/Ana.md",
		seqs: { [ANA]: 5 },
		server: { [ANA]: anaOnServer() },
	});
	assert.equal(undo.sent.length, 1, undo.notices.join(" | "));
	assert.ok(!("friends" in undo.sent[0]), `friends [V] must not go over [V, X]: ${JSON.stringify(undo.sent[0])}`);
});

test("Save with no record, no recorded number, or an entry at another number sends a differing link field as before", async () => {
	const cases = [
		{ held: undefined, seqs: { [ANA]: 5 } },
		{ held: { [ANA]: at(5, { friends: [VEE] }) }, seqs: undefined },
		{ held: { [ANA]: at(4, { friends: [VEE] }) }, seqs: { [ANA]: 5 } },
	];
	for (const o of cases) {
		const r = await harnessSave({
			notes: { ...cast, "Character/Ana.md": note(ANA, "Ana", friends("Vee"), "About Ana, edited."), ...(o.held ? heldFile(o.held) : {}) },
			save: "Character/Ana.md",
			seqs: o.seqs,
			server: { [ANA]: anaOnServer() },
		});
		assert.deepEqual(r.sent[0]?.friends, [VEE], JSON.stringify(o));
	}
});

test("★ Save: an element it creates has no record of its links", async () => {
	const r = await harnessSave({
		notes: { ...cast, "Character/Ana.md": note(ANA, "Ana", friends("Vee")), ...heldFile({ [ANA]: at(5, { friends: [] }), [VEE]: at(2, { friends: [] }) }) },
		save: "Character/Ana.md",
		server: { [VEE]: { name: "Vee" } },
	});
	assert.equal(r.result.ok, true, r.notices.join(" | "));
	assert.deepEqual(await readJson(r.app, HELD_PATH), { [VEE]: at(2, { friends: [] }) }, "an entry an older build wrote is left as it was");
});

// --- Upload world -----------------------------------------------------------------------------------------------------

const upsert = (id: string, name: string, seq: number) => ({ op: "upsert", type: "character", id, change_seq: seq, element: { id, name } });
const feed = [upsert(ANA, "Ana", 5), upsert(VEE, "Vee", 2), upsert(WEN, "Wen", 3)];

test("★ Upload: a link field holding the ids its note was pulled with is not sent; an edited one is, and recorded as the note holds it", async () => {
	const r = await harnessUpload({
		notes: { ...cast, "Character/Ana.md": note(ANA, "Ana", friends("Vee")), "Character/Bo.md": note(XAN, "Bo", friends("Vee", "Wen")) },
		changes: [...feed, upsert(XAN, "Bo", 4)],
		seqs: { [ANA]: 5, [VEE]: 2, [WEN]: 3, [XAN]: 4 },
		heldLinks: { [ANA]: at(5, { friends: [VEE] }), [XAN]: at(4, { friends: [VEE] }) },
		answerSeq: () => 9,
	});
	assert.ok(r.patches[ANA], r.notices.join(" | "));
	assert.ok(!("friends" in r.patches[ANA]), JSON.stringify(r.patches[ANA]));
	assert.deepEqual(r.patches[XAN].friends, [VEE, WEN]);
	assert.deepEqual(r.heldRecord[ANA], at(9, { friends: [VEE] }));
	assert.deepEqual(r.heldRecord[XAN], atO(9, { friends: [VEE, WEN] }));
});

test("★ Upload trap 5: a link stripped as deleted is not recorded and the shorter list is not sent; a created note has no record", async () => {
	const r = await harnessUpload({
		notes: { ...cast, "Character/Ana.md": note(ANA, "Ana", friends("Vee") + `  - ${DEE}\n`), "Character/New.md": note(LOC, "New", friends("Vee")) },
		changes: [...feed, upsert(DEE, "Dee", 4), { op: "delete", type: "character", id: DEE, change_seq: 6 }],
		seqs: { [ANA]: 5 },
		heldLinks: { [ANA]: at(5, { friends: [VEE] }), [LOC]: at(1, { friends: [] }) },
		answerSeq: () => 9,
	});
	assert.ok(r.patches[ANA], r.notices.join(" | "));
	assert.ok(!("friends" in r.patches[ANA]), JSON.stringify(r.patches[ANA]));
	assert.deepEqual(r.heldRecord[ANA], at(9, { friends: [VEE] }));
	assert.ok(r.bulkSent.some((e) => e.id === LOC));
	assert.ok(!(LOC in r.heldRecord), JSON.stringify(r.heldRecord));
});

test("★ Upload (#3039): a link field the note holds as it was pulled is held back though a target in it is hidden now; the strip is of what is sent", async () => {
	const hiddenVee = { op: "delete", type: "character", id: VEE, change_seq: 6, reason: "hidden" };
	for (const [label, record] of [["with an order", atO(5, { friends: [VEE, WEN] })], ["an older entry, sorted only", at(5, { friends: [VEE, WEN].sort() })]] as const) {
		const r = await harnessUpload({
			notes: { ...cast, "Character/Ana.md": note(ANA, "Ana", friends("Vee", "Wen")) },
			changes: [...feed, hiddenVee],
			seqs: { [ANA]: 5 },
			heldLinks: { [ANA]: record },
			answerSeq: () => 9,
		});
		assert.ok(r.patches[ANA], `${label}: ${r.notices.join(" | ")}`);
		assert.ok(!("friends" in r.patches[ANA]), `${label}: the shorter list went out ${JSON.stringify(r.patches[ANA])}`);
		assert.deepEqual(r.heldRecord[ANA]?.links, { friends: [VEE, WEN].sort() }, `${label}: the record must keep the hidden id the world still holds`);
	}
	// A list that holds ONLY the hidden element: the same, not an emptied list.
	const only = await harnessUpload({
		notes: { ...cast, "Character/Ana.md": note(ANA, "Ana", friends("Vee")) },
		changes: [...feed, hiddenVee],
		seqs: { [ANA]: 5 },
		heldLinks: { [ANA]: atO(5, { friends: [VEE] }) },
		answerSeq: () => 9,
	});
	assert.ok(!("friends" in (only.patches[ANA] ?? {})), `the emptied list went out ${JSON.stringify(only.patches[ANA])}`);
	// A person's own edit of the same field is still sent, the hidden one still taken out of it.
	const edited = await harnessUpload({
		notes: { ...cast, "Character/Ana.md": note(ANA, "Ana", friends("Vee", "Wen", "Bo")), "Character/Bo.md": note(XAN, "Bo") },
		changes: [...feed, upsert(XAN, "Bo", 4), hiddenVee],
		seqs: { [ANA]: 5, [XAN]: 4 },
		heldLinks: { [ANA]: atO(5, { friends: [VEE, WEN] }) },
		answerSeq: () => 9,
	});
	assert.deepEqual(edited.patches[ANA]?.friends, [WEN, XAN], edited.notices.join(" | "));
});

test("★ a record write that fails after a landed Upload leaves an entry at the old number: the person's reversal is sent", async () => {
	const add = await harnessUpload({
		notes: { ...cast, "Character/Ana.md": note(ANA, "Ana", friends("Vee", "Wen")) },
		changes: feed,
		seqs: { [ANA]: 5 },
		heldLinks: { [ANA]: at(5, { friends: [VEE] }) },
		answerSeq: () => 6,
		afterCollect: async (app) => failRecordWrites(app as unknown as App),
	});
	assert.deepEqual(add.patches[ANA]?.friends, [VEE, WEN], add.notices.join(" | "));
	assert.equal(add.seqIndex[ANA], 6);
	assert.deepEqual(add.heldRecord[ANA], at(5, { friends: [VEE] }), "the write failed: the old entry stands");
	const undo = await harnessUpload({
		notes: { ...cast, "Character/Ana.md": note(ANA, "Ana", friends("Vee")) },
		changes: feed,
		seqs: { [ANA]: 6 },
		heldLinks: add.heldRecord,
		answerSeq: () => 7,
	});
	assert.deepEqual(undo.patches[ANA]?.friends, [VEE], undo.notices.join(" | "));
});

test("Upload with no recorded number sends every link field as before", async () => {
	const r = await harnessUpload({
		notes: { ...cast, "Character/Ana.md": note(ANA, "Ana", friends("Vee")) },
		changes: feed,
		heldLinks: { [ANA]: at(5, { friends: [VEE] }) },
	});
	assert.deepEqual(r.patches[ANA]?.friends, [VEE]);
});

// --- Download, then Save: the whole story over a small keel -----------------------------------------------------------

test("★ Download records each note's links as served; the owner unhides one; a description edit saved keeps it in the world", async () => {
	const WID = "019e0000-0000-7000-8000-0000000009ee";
	const els = new Map<string, Record<string, unknown>>([
		[ANA, { type: "character", id: ANA, name: "Ana", description: "About Ana.", friends: [VEE], change_seq: 5 }],
		[VEE, { type: "character", id: VEE, name: "Vee", change_seq: 2 }],
	]);
	setRequestUrl((r) => {
		const path = new URL(r.url).pathname.replace(/^\/api\/v2/, "").replace(/\/$/, "");
		if (path === "/world") return { status: 200, json: { id: WID, name: "Barovia", description: "" } };
		if (path === "/changes") {
			const changes = [...els.values()].map((e) => ({ op: "upsert", type: "character", id: e.id, change_seq: e.change_seq, updated_at: "x", element: e }));
			return { status: 200, json: { cursor: "c1", has_more: false, head: 5, changes } };
		}
		const m = /^\/character\/([0-9a-f-]+)$/.exec(path);
		const el = m ? els.get(m[1]) : undefined;
		if (m && el && r.method === "GET") return { status: 200, json: el };
		if (m && el && r.method === "PATCH") {
			const next = { ...el, ...(JSON.parse(r.body ?? "{}") as Record<string, unknown>), change_seq: 6 };
			els.set(m[1], next);
			return { status: 200, json: next };
		}
		return { status: 404, json: { error: { code: "not_found", message: "Not found." } } };
	});
	const { app } = makeApp();
	const plugin = {
		settings: { apiKey: "", deletedOnServer: {}, hiddenOnServer: {}, leftView: {}, lastKnown: {}, syncCursors: {} as Record<string, unknown>, knownOnServer: {} },
		saveSettings: async () => {},
		buildV2Client: async () => new V2Client("ow_k_test", "1234"),
	};
	await new DownloadWorldCommand(app, { version: "t" } as never, plugin as never).downloadWithKey("ow_k_test", "1234");
	const W = "OnlyWorlds/Worlds/Barovia";
	assert.deepEqual((await readJson(app, `${W}/.ow-held-links.json`))[ANA], atO(5, { friends: [VEE] }));

	// The owner unhides X: the world's friends grow, Ana's change_seq stays 5.
	els.set(ANA, { ...els.get(ANA)!, friends: [VEE, XAN] });
	const vault = app.vault as unknown as { getMarkdownFiles(): TFile[]; files: Map<string, { content: string }> };
	const file = vault.getMarkdownFiles().find((f) => vault.files.get(f.path)?.content.includes(`id: ${ANA}`));
	assert.ok(file);
	vault.files.get(file.path)!.content = vault.files.get(file.path)!.content.replace("About Ana.", "About Ana, edited.");
	__notices.length = 0;
	__requests.length = 0;
	const result = await new SaveElementCommand(app, plugin as never).execute(file, { manual: true });
	assert.deepEqual(result, { ok: true, outcome: "updated" }, __notices.join(" | "));
	assert.equal(els.get(ANA)!.description, "About Ana, edited.");
	assert.deepEqual(els.get(ANA)!.friends, [VEE, XAN], "X stays in the world");

	// A delete row takes the record away.
	els.delete(ANA);
	setRequestUrl((r) => {
		const path = new URL(r.url).pathname.replace(/^\/api\/v2/, "").replace(/\/$/, "");
		if (path === "/world") return { status: 200, json: { id: WID, name: "Barovia", description: "" } };
		if (path === "/changes") return { status: 200, json: { cursor: "c2", has_more: false, head: 7, changes: [{ op: "delete", type: "character", id: ANA, change_seq: 7, updated_at: "x" }] } };
		return { status: 404, json: {} };
	});
	await new DownloadWorldCommand(app, { version: "t" } as never, plugin as never).downloadWithKey("ow_k_test", "1234");
	assert.ok(!(ANA in (await readJson(app, `${W}/.ow-held-links.json`))));
});
