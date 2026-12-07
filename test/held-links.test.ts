/**
 * A link field is sent only when the person changed it (vault/held-links-core.ts).
 *
 * A contributor or a guest pulls a note whose `friends` lacks an element hidden from them ([V]); the world's owner unhides it
 * (the world holds [V, X], the element's change_seq does not move); the person edits only the description and saves. Save sent
 * every field differing from the world as it is now, so friends [V] went out and X was taken out of the world; Upload world sent
 * every field the note holds, with the same result. Now each note's link ids are recorded when it is pulled or saved
 * (`.ow-held-links.json`), and Save and Upload send a link field only when the note's ids differ from that record.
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
import { heldBackDiffering, heldLinksOf, linkIdsIn, linksToRecord, withoutUnchangedLinks } from "../vault/held-links-core";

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
const anaOnServer = (extra: Record<string, unknown> = {}) => ({ name: "Ana", description: "About Ana.", friends: [VEE, XAN], change_seq: 5, ...extra });
const readJson = async (app: App, path: string) => JSON.parse((await app.vault.adapter.read(path)) as string);

// --- the pure layer ---------------------------------------------------------------------------------------------------

test("linkIdsIn: ids, lists and the server's { id } stubs, sorted and once; [] for an empty value", () => {
	assert.deepEqual(linkIdsIn([VEE, ANA, VEE]), [ANA, VEE]);
	assert.deepEqual(linkIdsIn([{ id: VEE, name: "Vee" }, ANA]), [ANA, VEE]);
	assert.deepEqual(linkIdsIn(VEE), [VEE]);
	for (const v of [null, undefined, "", [], {}]) assert.deepEqual(linkIdsIn(v), [], JSON.stringify(v));
});

test("heldLinksOf: only the type's link fields, each a key the fields hold", () => {
	assert.deepEqual(heldLinksOf("character", { name: "Ana", friends: [VEE], location: null, description: "x", x_ally: VEE }), { friends: [VEE], location: [] });
});

test("withoutUnchangedLinks: a field holding the recorded ids is left out, an edited or emptied one stays; no record, nothing left out", () => {
	const payload = { name: "Ana", friends: [VEE], location: null, rivals: [WEN] };
	const out = withoutUnchangedLinks("character", payload, { friends: [VEE], location: [LOC], rivals: [] });
	assert.deepEqual(out.payload, { name: "Ana", location: null, rivals: [WEN] }, "the emptied location and the edited rivals are sent");
	assert.deepEqual(out.heldBack, ["friends"]);
	assert.equal(withoutUnchangedLinks("character", payload, undefined).payload, payload);
	assert.equal(withoutUnchangedLinks("character", payload, {}).payload, payload, "a field with no entry is sent as before");
	assert.deepEqual(heldBackDiffering(payload, ["friends"], { friends: [VEE, XAN] }), ["friends"]);
	assert.deepEqual(heldBackDiffering(payload, ["friends"], { friends: [{ id: VEE }] }), []);
});

test("withoutUnchangedLinks: the generic pair goes whole (element_type leaves with element_id)", () => {
	const out = withoutUnchangedLinks("pin", { name: "P", element_type: "", element_id: null, map: MAP }, { element_id: [], map: [] });
	assert.deepEqual(out.payload, { name: "P", map: MAP });
});

test("linksToRecord: what the payload holds over the prior record; a field it leaves out keeps its entry", () => {
	assert.deepEqual(linksToRecord("character", { name: "Ana", friends: [WEN, VEE] }, { friends: [VEE], location: [LOC] }), { friends: [VEE, WEN], location: [LOC] });
});

// --- Save -------------------------------------------------------------------------------------------------------------

test("★ Save: a description edit leaves friends as the world holds it, a link unhidden since the pull included", async () => {
	const r = await harnessSave({
		notes: { ...cast, "Character/Ana.md": note(ANA, "Ana", friends("Vee"), "About Ana, edited."), [HELD]: JSON.stringify({ [ANA]: { friends: [VEE] } }) },
		save: "Character/Ana.md",
		seqs: { [ANA]: 5 },
		server: { [ANA]: anaOnServer() },
	});
	assert.equal(r.result.ok, true, r.notices.join(" | "));
	assert.equal(r.sent.length, 1);
	assert.equal(r.sent[0].description, "About Ana, edited.");
	assert.ok(!("friends" in r.sent[0]), `friends must not be sent: ${JSON.stringify(r.sent[0])}`);
	assert.deepEqual((await readJson(r.app, HELD_PATH))[ANA], { friends: [VEE] });
});

test("★ Save: a renamed target is no change (ids are compared, not names)", async () => {
	const r = await harnessSave({
		notes: { "Character/Vee the Bold.md": note(VEE, "Vee the Bold"), "Character/Ana.md": note(ANA, "Ana", friends("Vee the Bold"), "About Ana, edited."), [HELD]: JSON.stringify({ [ANA]: { friends: [VEE] } }) },
		save: "Character/Ana.md",
		seqs: { [ANA]: 5 },
		server: { [ANA]: anaOnServer() },
	});
	assert.ok(!("friends" in r.sent[0]), JSON.stringify(r.sent[0]));
});

test("★ Save: a single link and a Pin's generic pair, empty at the pull and filled in the world since, are not cleared", async () => {
	const ana = await harnessSave({
		notes: { "Character/Ana.md": note(ANA, "Ana", "location:\n", "About Ana, edited."), [HELD]: JSON.stringify({ [ANA]: { location: [] } }) },
		save: "Character/Ana.md",
		seqs: { [ANA]: 5 },
		server: { [ANA]: { name: "Ana", description: "About Ana.", location: LOC, change_seq: 5 } },
	});
	assert.equal(ana.sent.length, 1, ana.notices.join(" | "));
	assert.ok(!("location" in ana.sent[0]), JSON.stringify(ana.sent[0]));

	const pin = await harnessSave({
		notes: {
			"Map/Old map.md": note(MAP, "Old map"),
			"Pin/Here.md": `---\nname: Here\nid: ${PIN}\nmap: "[[Old map]]"\nelement_id:\n---\n\n### Description\n\nA pin, edited.\n\n### Element type\n\n`,
			[HELD]: JSON.stringify({ [PIN]: { map: [MAP], element_id: [] } }),
		},
		save: "Pin/Here.md",
		seqs: { [PIN]: 5 },
		server: { [PIN]: { name: "Here", description: "A pin.", map: MAP, element_type: "character", element_id: ANA, change_seq: 5 } },
	});
	assert.equal(pin.sent.length, 1, pin.notices.join(" | "));
	assert.equal(pin.sent[0].description, "A pin, edited.");
	assert.ok(!("element_id" in pin.sent[0]) && !("element_type" in pin.sent[0]), JSON.stringify(pin.sent[0]));
});

test("★ trap 1: a held-back field differing from a world that moved past the note's number: refused as stale, the number kept", async () => {
	const r = await harnessSave({
		notes: { ...cast, "Character/Ana.md": note(ANA, "Ana", friends("Vee")), [HELD]: JSON.stringify({ [ANA]: { friends: [VEE] } }) },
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
		notes: { ...cast, "Character/Ana.md": note(ANA, "Ana", friends("Vee")), [HELD]: JSON.stringify({ [ANA]: { friends: [VEE] } }) },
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
		notes: { ...cast, "Character/Ana.md": note(ANA, "Ana", friends("Vee", "Wen")), [HELD]: JSON.stringify({ [ANA]: { friends: [VEE] } }) },
		save: "Character/Ana.md",
		seqs: { [ANA]: 5 },
		server: { [ANA]: anaOnServer(), [VEE]: { name: "Vee" }, [WEN]: { name: "Wen" } },
		answer: { [ANA]: { id: ANA, ...anaOnServer({ friends: [VEE, WEN, XAN], change_seq: 6 }) } },
	});
	assert.equal(r.sent.length, 1, r.notices.join(" | "));
	assert.deepEqual(r.sent[0].friends, [VEE, WEN]);
	assert.deepEqual((await readJson(r.app, HELD_PATH))[ANA], { friends: [VEE, WEN] }, "the note's links, not the answer's [V, W, X]");
});

test("★ trap 4: a link field the person emptied is a change and is sent", async () => {
	const r = await harnessSave({
		notes: { "Character/Ana.md": note(ANA, "Ana", "friends: []\nlocation:\n"), [HELD]: JSON.stringify({ [ANA]: { friends: [VEE], location: [LOC] } }) },
		save: "Character/Ana.md",
		seqs: { [ANA]: 5 },
		server: { [ANA]: anaOnServer({ location: LOC }) },
	});
	assert.equal(r.sent.length, 1, r.notices.join(" | "));
	assert.deepEqual(r.sent[0].friends, []);
	assert.equal(r.sent[0].location, null);
	assert.deepEqual((await readJson(r.app, HELD_PATH))[ANA], { friends: [], location: [] });
});

test("★ trap 5: a link left out as deleted is not recorded, and the shorter list it leaves is not sent over the world's", async () => {
	const r = await harnessSave({
		notes: { ...cast, "Character/Dee.md": note(DEE, "Dee"), "Character/Ana.md": note(ANA, "Ana", friends("Vee", "Dee"), "About Ana, edited."), [HELD]: JSON.stringify({ [ANA]: { friends: [VEE] } }) },
		save: "Character/Ana.md",
		seqs: { [ANA]: 5 },
		server: { [ANA]: anaOnServer() },
		gone: [DEE],
	});
	assert.equal(r.sent.length, 1, r.notices.join(" | "));
	assert.ok(!("friends" in r.sent[0]), `friends less Dee is the pulled [V]: not sent over [V, X]: ${JSON.stringify(r.sent[0])}`);
	assert.deepEqual((await readJson(r.app, HELD_PATH))[ANA], { friends: [VEE] }, "Dee never travelled: not recorded");
});

test("★ trap 5: a link left out as hidden is not recorded, so once in view again the next save sends it", async () => {
	const first = await harnessSave({
		notes: { ...cast, "Character/Ana.md": note(ANA, "Ana", friends("Vee", "Wen")), [HELD]: JSON.stringify({ [ANA]: { friends: [VEE] } }) },
		save: "Character/Ana.md",
		manual: false,
		seqs: { [ANA]: 5 },
		server: { [ANA]: anaOnServer({ friends: [VEE] }) },
		deleted: [WEN],
		hidden: [WEN],
	});
	assert.deepEqual(first.sent, [], first.notices.join(" | "));
	assert.deepEqual((await readJson(first.app, HELD_PATH))[ANA], { friends: [VEE] });
	const again = await harnessSave({
		notes: { ...cast, "Character/Ana.md": note(ANA, "Ana", friends("Vee", "Wen")), [HELD]: JSON.stringify((await readJson(first.app, HELD_PATH))) },
		save: "Character/Ana.md",
		manual: false,
		seqs: { [ANA]: 5 },
		server: { [ANA]: anaOnServer({ friends: [VEE] }) },
	});
	assert.deepEqual(again.sent[0]?.friends, [VEE, WEN], again.notices.join(" | "));
});

test("Save with no record, or no recorded number, sends a differing link field as before", async () => {
	for (const o of [{ held: undefined, seqs: { [ANA]: 5 } }, { held: { [ANA]: { friends: [VEE] } }, seqs: undefined }]) {
		const r = await harnessSave({
			notes: { ...cast, "Character/Ana.md": note(ANA, "Ana", friends("Vee"), "About Ana, edited."), ...(o.held ? { [HELD]: JSON.stringify(o.held) } : {}) },
			save: "Character/Ana.md",
			seqs: o.seqs,
			server: { [ANA]: anaOnServer() },
		});
		assert.deepEqual(r.sent[0]?.friends, [VEE], JSON.stringify(o));
	}
});

test("★ Save: an element it creates has no record of its links", async () => {
	const r = await harnessSave({
		notes: { ...cast, "Character/Ana.md": note(ANA, "Ana", friends("Vee")), [HELD]: JSON.stringify({ [ANA]: { friends: [] }, [VEE]: { friends: [] } }) },
		save: "Character/Ana.md",
		server: { [VEE]: { name: "Vee" } },
	});
	assert.equal(r.result.ok, true, r.notices.join(" | "));
	assert.deepEqual(await readJson(r.app, HELD_PATH), { [VEE]: { friends: [] } });
});

// --- Upload world -----------------------------------------------------------------------------------------------------

const upsert = (id: string, name: string, seq: number) => ({ op: "upsert", type: "character", id, change_seq: seq, element: { id, name } });

test("★ Upload: a link field holding the ids its note was pulled with is not sent; an edited one is, and recorded as the note holds it", async () => {
	const r = await harnessUpload({
		notes: { ...cast, "Character/Ana.md": note(ANA, "Ana", friends("Vee")), "Character/Bo.md": note(XAN, "Bo", friends("Vee", "Wen")) },
		changes: [upsert(ANA, "Ana", 5), upsert(VEE, "Vee", 2), upsert(WEN, "Wen", 3), upsert(XAN, "Bo", 4)],
		seqs: { [ANA]: 5, [VEE]: 2, [WEN]: 3, [XAN]: 4 },
		heldLinks: { [ANA]: { friends: [VEE] }, [XAN]: { friends: [VEE] } },
		answerSeq: () => 9,
	});
	assert.ok(r.patches[ANA], r.notices.join(" | "));
	assert.ok(!("friends" in r.patches[ANA]), JSON.stringify(r.patches[ANA]));
	assert.deepEqual(r.patches[XAN].friends, [VEE, WEN]);
	assert.deepEqual(r.heldRecord[ANA], { friends: [VEE] });
	assert.deepEqual(r.heldRecord[XAN], { friends: [VEE, WEN] });
});

test("★ Upload trap 5: a link stripped as deleted is not recorded and the shorter list is not sent; a created note has no record", async () => {
	const r = await harnessUpload({
		notes: { ...cast, "Character/Ana.md": note(ANA, "Ana", friends("Vee") + `  - ${DEE}\n`), "Character/New.md": note(LOC, "New", friends("Vee")) },
		changes: [upsert(ANA, "Ana", 5), upsert(VEE, "Vee", 2), upsert(WEN, "Wen", 3), upsert(DEE, "Dee", 4), { op: "delete", type: "character", id: DEE, change_seq: 6 }],
		seqs: { [ANA]: 5 },
		heldLinks: { [ANA]: { friends: [VEE] }, [LOC]: { friends: [] } },
		answerSeq: () => 9,
	});
	assert.ok(r.patches[ANA], r.notices.join(" | "));
	assert.ok(!("friends" in r.patches[ANA]), JSON.stringify(r.patches[ANA]));
	assert.deepEqual(r.heldRecord[ANA], { friends: [VEE] });
	assert.ok(r.bulkSent.some((e) => e.id === LOC));
	assert.ok(!(LOC in r.heldRecord), JSON.stringify(r.heldRecord));
});

test("Upload with no recorded number sends every link field as before", async () => {
	const r = await harnessUpload({
		notes: { ...cast, "Character/Ana.md": note(ANA, "Ana", friends("Vee")) },
		changes: [upsert(ANA, "Ana", 5), upsert(VEE, "Vee", 2), upsert(WEN, "Wen", 3)],
		heldLinks: { [ANA]: { friends: [VEE] } },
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
	assert.deepEqual((await readJson(app, `${W}/.ow-held-links.json`))[ANA], { friends: [VEE] });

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
