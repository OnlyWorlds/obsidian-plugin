/**
 * A generic link's pair leaves the reader whole or not at all (#3058).
 *
 * keel takes a generic link's type and target both or neither (a 400 or a 422 "element_type and element_id must be set together"), and
 * the refusal fails the note's other edits with it. 3.34.3 sent the empty pair for a type beside no target. The other shapes still
 * sent half a pair: a target beside a blank or missing type section, and a lone half left when the other was left out (an unresolved
 * or ambiguous name). The reader now guarantees the pair is whole or absent, names a target with no type (the note, the target and
 * what to write), and Export as folder and Copy world refuse such a note by name instead of writing it without its target.
 */
import "./support/obsidian-shim"; // MUST stay first: routes `obsidian` to the mock
import "./support/bare-paths";
import { test } from "node:test";
import assert from "node:assert/strict";
import type { App } from "obsidian";
import { makeApp, __modals, __notices, type MockVault } from "./support/obsidian-mock";
import { harnessSave } from "./support/save-harness";
import { harnessUpload } from "./support/upload-harness";
import { ExportFolderCommand } from "../Commands/ExportFolderCommand";
import { CopyWorldCommand } from "../Commands/CopyWorldCommand";
import { WorldService } from "../Scripts/WorldService";
import { ambiguousLinksMessage } from "../Commands/SaveElementCommand";
import { pairWhole, toV2WireKeys } from "../vault/element-transform";

const ANA = "019e0000-0000-7000-8000-0000000009a1";
const ANA_PLACE = "019e0000-0000-7000-8000-0000000009a2";
const PIN = "019e0000-0000-7000-8000-0000000009c1";
const MAP = "019e0000-0000-7000-8000-0000000009c2";

const note = (id: string, name: string) => `---\nname: ${name}\nid: ${id}\n---\n\n### Description\n\nAbout ${name}.\n`;
/** A Pin note: `type` null leaves the Element type section out altogether; "" leaves it blank. */
const pinNote = (target: string, type: string | null, description = "A pin, edited.") =>
	`---\nname: Here\nid: ${PIN}\nmap: "[[Old map]]"\nelement_id:${target ? ` ${target}` : ""}\n---\n\n### Description\n\n${description}\n${type === null ? "" : `\n### Element type\n\n${type}\n`}`;
const pinOnServer = { name: "Here", description: "A pin.", map: MAP, element_type: "character", element_id: ANA, change_seq: 5 };
/** What the world holds for the Pin in `save()`: a pair that differs from the note's, so a half that travels is a diff and goes out. */
const pinOnServerAlt = { ...pinOnServer, element_type: "location", element_id: ANA_PLACE };
const ANA_LINK = '"[[Ana]]"';
const cast = { "Map/Old map.md": note(MAP, "Old map"), "Character/Ana.md": note(ANA, "Ana") };
const bothHalves = (o: Record<string, unknown>) => "element_id" in o || "element_type" in o;
const loneHalf = (o: Record<string, unknown>) => "element_id" in o !== "element_type" in o;

// --- the pure layer ----------------------------------------------------------------------------------------------------

test("pairWhole: a target with no type loses both halves; a lone half goes; an emptied lone target is the empty pair; whole and empty pairs stay", () => {
	const typeless = [
		{ element_id: ANA, element_type: "" },
		{ element_id: ANA, element_type: "  " },
		{ element_id: ANA },
	];
	for (const f of typeless) {
		const r = pairWhole("pin", { name: "P", map: MAP, ...f });
		assert.deepEqual(r.fields, { name: "P", map: MAP }, JSON.stringify(f));
		assert.equal(r.typeless, true, JSON.stringify(f));
	}
	assert.deepEqual(pairWhole("pin", { name: "P", element_type: "character" }).fields, { name: "P" }, "a lone type goes (its target was left out)");
	assert.deepEqual(pairWhole("pin", { name: "P", element_type: "" }).fields, { name: "P" }, "a lone blank type goes");
	assert.equal(pairWhole("pin", { name: "P", element_type: "character" }).typeless, false);
	assert.deepEqual(pairWhole("pin", { name: "P", element_id: null }).fields, { name: "P", element_id: null, element_type: "" }, "an emptied lone target is the empty pair");
	assert.deepEqual(pairWhole("pin", { name: "P", element_id: "" }).fields, { name: "P", element_id: "", element_type: "" });
	for (const same of [
		{ element_id: ANA, element_type: "character" },
		{ element_id: null, element_type: "" },
		{ element_id: "", element_type: "" },
		{ element_id: null, element_type: "location" },
		{ name: "P" },
	]) {
		const r = pairWhole("pin", same);
		assert.equal(r.fields, same, JSON.stringify(same));
		assert.equal(r.typeless, false, JSON.stringify(same));
	}
	const input = { element_id: ANA, element_type: "" };
	pairWhole("pin", input);
	assert.deepEqual(input, { element_id: ANA, element_type: "" }, "the input is not changed");
	assert.equal(pairWhole("character", { element_id: ANA, element_type: "" }).typeless, false, "a category with no generic pair");
});

test("ambiguousLinksMessage: the several-types sentence is as it was; a typeless target names the note and what to write", () => {
	assert.equal(ambiguousLinksMessage(["Ana"]), "Not saved to those links: Ana. That name matches notes of more than one type — rename one of the notes, then save again.");
	const one = ambiguousLinksMessage(["Ana"], [{ note: "Here", target: "Ana" }]);
	assert.match(one, /The note "Here" links Ana, but its Element type section does not name a type/);
	assert.doesNotMatch(one, /more than one type/);
	const both = ambiguousLinksMessage(["Ana", "Bo"], [{ note: "Here", target: "Ana" }]);
	assert.match(both, /Bo matches notes of more than one type/, both);
	assert.match(both, /The note "Here" links Ana/);
	const same = ambiguousLinksMessage(["Ana", "Ana"], [{ note: "Here", target: "Ana" }]);
	assert.match(same, /Ana matches notes of more than one type/, "a name typeless in one note and ambiguous in another keeps both sentences: " + same);
	const byId = ambiguousLinksMessage(["its target"], [{ note: "Here", target: "its target" }]);
	assert.match(byId, /links a target, but/);
	assert.doesNotMatch(byId, /its target/);
	assert.match(ambiguousLinksMessage(["Ana", "Bo"], [{ note: "Here", target: "Ana" }, { note: "There", target: "Bo" }]), /The notes "Here", "There" link a target/);
});

// --- Save and Upload ---------------------------------------------------------------------------------------------------

async function save(notes: Record<string, string>, opts: { manual?: boolean; file?: string } = {}) {
	return harnessSave({
		notes: { ...cast, ...notes },
		save: opts.file ?? "Pin/Here.md", manual: opts.manual ?? true, seqs: { [PIN]: 5 },
		server: { [PIN]: pinOnServerAlt },
		answer: { [PIN]: { id: PIN, ...pinOnServerAlt, description: "A pin, edited.", change_seq: 6 } },
	});
}

test("★ Save: a target beside a blank type is not sent, the note's other edit is, and the notice names the note and what to write", async () => {
	const r = await save({ "Pin/Here.md": pinNote(ANA_LINK, "") });
	assert.equal(r.sent.length, 1, r.notices.join(" | "));
	assert.equal(r.sent[0].description, "A pin, edited.", "the other edit travels");
	assert.ok(!bothHalves(r.sent[0]), `neither half is sent: ${JSON.stringify(r.sent[0])}`);
	assert.ok(r.notices.some((n) => /The note "Here" links Ana, but its Element type section does not name a type/.test(n)), r.notices.join(" | "));
});

test("★ Save: a target and no Element type section at all is the same: neither half is sent, the note is named", async () => {
	const r = await save({ "Pin/Here.md": pinNote(ANA_LINK, null) });
	assert.equal(r.sent.length, 1, r.notices.join(" | "));
	assert.ok(!bothHalves(r.sent[0]), `no lone element_id: ${JSON.stringify(r.sent[0])}`);
	assert.ok(r.notices.some((n) => /links Ana, but its Element type section does not name a type/.test(n)), r.notices.join(" | "));
});

test("★ Save: a blank type and a name that matches two types sends no lone element_type (keel 422s it and fails the other edit)", async () => {
	const r = await save({ "Location/Ana.md": note(ANA_PLACE, "Ana"), "Pin/Here.md": pinNote(ANA_LINK, "") });
	assert.equal(r.sent.length, 1, r.notices.join(" | "));
	assert.ok(!bothHalves(r.sent[0]), `a lone half was sent: ${JSON.stringify(r.sent[0])}`);
	assert.equal(r.sent[0].description, "A pin, edited.");
});

test("★ Save: a type written beside a link that resolves to no note sends no lone element_type", async () => {
	const r = await save({ "Pin/Here.md": pinNote('"[[Nobody]]"', "character") });
	assert.equal(r.sent.length, 1, r.notices.join(" | "));
	assert.ok(!bothHalves(r.sent[0]), `a lone half was sent: ${JSON.stringify(r.sent[0])}`);
	assert.equal(r.sent[0].description, "A pin, edited.");
});

test("★ Save: a target emptied in a note with no type section is the empty pair, never a lone null id", async () => {
	const r = await save({ "Pin/Here.md": pinNote("", null) });
	assert.equal(r.sent.length, 1, r.notices.join(" | "));
	assert.ok(!loneHalf(r.sent[0]), `a lone half was sent: ${JSON.stringify(r.sent[0])}`);
	assert.ok(!r.sent[0].element_id && !r.sent[0].element_type, JSON.stringify(r.sent[0]));
});

test("★ Save: control, the same Pin with its type written sends the whole pair and says nothing about a type", async () => {
	const r = await harnessSave({
		notes: { ...cast, "Pin/Here.md": pinNote(ANA_LINK, "character") },
		save: "Pin/Here.md", manual: true, seqs: { [PIN]: 5 },
		server: { [PIN]: { ...pinOnServer, element_type: "location", element_id: ANA_PLACE }, [ANA]: { name: "Ana" } },
	});
	assert.equal(r.sent.length, 1, r.notices.join(" | "));
	assert.equal(r.sent[0].element_type, "character");
	assert.equal(r.sent[0].element_id, ANA);
	assert.ok(!r.notices.some((n) => /Element type section/.test(n)), r.notices.join(" | "));
});

test("★ Save: auto-sync says a target with no type once a session per note, not at every pause; the pair stays out of every save", async () => {
	const first = await save({ "Pin/Sync.md": pinNote(ANA_LINK, "") }, { manual: false, file: "Pin/Sync.md" });
	assert.ok(first.notices.some((n) => /The note "Sync" links Ana/.test(n)), first.notices.join(" | "));
	const second = await save({ "Pin/Sync.md": pinNote(ANA_LINK, "", "A pin, edited again.") }, { manual: false, file: "Pin/Sync.md" });
	assert.ok(!second.notices.some((n) => /Element type section/.test(n)), "said again: " + second.notices.join(" | "));
	assert.ok(second.sent.every((o) => !bothHalves(o)), JSON.stringify(second.sent));
	const manual = await save({ "Pin/Sync.md": pinNote(ANA_LINK, "", "A pin, edited a third time.") }, { manual: true, file: "Pin/Sync.md" });
	assert.ok(manual.notices.some((n) => /The note "Sync" links Ana/.test(n)), "a manual Save always says it: " + manual.notices.join(" | "));
});

test("★ Upload: a target beside a blank type is not sent, the other edit is, and the notice names the note", async () => {
	const r = await harnessUpload({
		notes: { ...cast, "Pin/Here.md": pinNote(ANA_LINK, "") },
		changes: [
			{ op: "upsert", type: "map", id: MAP, change_seq: 1, element: { id: MAP, name: "Old map" } },
			{ op: "upsert", type: "character", id: ANA, change_seq: 1, element: { id: ANA, name: "Ana" } },
			{ op: "upsert", type: "pin", id: PIN, change_seq: 5, element: { id: PIN, ...pinOnServer } },
		],
		seqs: { [PIN]: 5 },
		answerSeq: () => 9,
	});
	assert.ok(r.patches[PIN], r.notices.join(" | "));
	assert.equal(r.patches[PIN].description, "A pin, edited.");
	assert.ok(!bothHalves(r.patches[PIN]), JSON.stringify(r.patches[PIN]));
	assert.ok(r.notices.some((n) => /The note "Here" links Ana, but its Element type section does not name a type/.test(n)), r.notices.join(" | "));
});

test("★ Upload: a note with no type section and an unchanged target sends no lone element_id (it failed on every Upload)", async () => {
	const r = await harnessUpload({
		notes: { ...cast, "Pin/Here.md": pinNote(ANA_LINK, null) },
		changes: [
			{ op: "upsert", type: "map", id: MAP, change_seq: 1, element: { id: MAP, name: "Old map" } },
			{ op: "upsert", type: "character", id: ANA, change_seq: 1, element: { id: ANA, name: "Ana" } },
			{ op: "upsert", type: "pin", id: PIN, change_seq: 5, element: { id: PIN, ...pinOnServer } },
		],
		seqs: { [PIN]: 5 },
		answerSeq: () => 9,
	});
	assert.ok(!r.patches[PIN] || !loneHalf(r.patches[PIN]), JSON.stringify(r.patches[PIN]));
});

// --- Export as folder --------------------------------------------------------------------------------------------------

const W = "OnlyWorlds/Worlds/W";
const EL = `${W}/Elements`;

async function exportWorld(app: App, vault: MockVault): Promise<string[]> {
	const before = new Set(vault.files.keys());
	const cmd = new ExportFolderCommand(app) as unknown as { exportWorld(world: string, dest: { kind: "vault" }): Promise<void> };
	await cmd.exportWorld("W", { kind: "vault" });
	return [...vault.files.keys()].filter((p) => !before.has(p) && p.startsWith("OW-folder-export/")).map((p) => p.split("/").slice(2).join("/"));
}
const failedOf = () => (__modals.at(-1) as unknown as { failed?: { path: string; reason: string }[] })?.failed ?? [];
function exportedJson(vault: MockVault, rel: string): Record<string, unknown> {
	const key = [...vault.files.keys()].find((k) => k.startsWith("OW-folder-export/") && k.endsWith("/" + rel))!;
	return JSON.parse(vault.files.get(key)!.content);
}
async function exportPin(pin: string) {
	const { app, vault } = makeApp();
	await vault.seed(`${EL}/Map/Old map.md`, note(MAP, "Old map"));
	await vault.seed(`${EL}/Character/Ana.md`, note(ANA, "Ana"));
	await vault.seed(`${EL}/Pin/Here.md`, pin);
	const out = await exportWorld(app, vault);
	const rel = out.find((p) => p.startsWith("elements/pin/"));
	return { out, json: rel ? exportedJson(vault, rel.split("/").slice(1).join("/")) : null, failed: failedOf() };
}

for (const [what, pin] of [["a blank type", pinNote(ANA_LINK, "")], ["no type section", pinNote(ANA_LINK, null)]] as const) {
	test(`★ Export as folder: a Pin with a target and ${what} is refused by name, never written without its target`, async () => {
		const r = await exportPin(pin);
		assert.equal(r.json, null, "the half-pair Pin was written: " + JSON.stringify(r.out));
		const why = r.failed.find((f) => f.path.endsWith("Pin/Here.md"));
		assert.ok(why && /Element type section does not name a type/.test(why.reason) && /Ana/.test(why.reason), JSON.stringify(r.failed));
	});
}

test("★ Export as folder: a Pin whose target was emptied, and one whose link resolves to no note, are written as the empty pair, never a half pair; a whole pair is whole", async () => {
	for (const [pin, why] of [[pinNote("", "location"), "emptied target"], [pinNote('"[[Nobody]]"', "character"), "unresolved link"], [pinNote("", null), "emptied, no section"]] as const) {
		const r = await exportPin(pin);
		assert.ok(r.json, `${why}: not written: ${JSON.stringify(r.out)} ${JSON.stringify(r.failed)}`);
		assert.ok(!r.json!.element_id && !r.json!.element_type, `${why}: a half pair: ${JSON.stringify(r.json)}`);
	}
	const whole = await exportPin(pinNote(ANA_LINK, "character"));
	assert.equal(whole.json?.element_type, "character");
	assert.equal(whole.json?.element_id, ANA);
});

// --- Copy world --------------------------------------------------------------------------------------------------------

async function copyPin(pin: string) {
	const { app, vault } = makeApp();
	await vault.seed(`${W}/World.md`, "# World Overview: W\n\n- **Name:** W\n");
	await vault.seed(`${EL}/Map/Old map.md`, note(MAP, "Old map"));
	await vault.seed(`${EL}/Character/Ana.md`, note(ANA, "Ana"));
	await vault.seed(`${EL}/Pin/Here.md`, pin);
	__notices.length = 0;
	const data = ((await new CopyWorldCommand(app as App, {} as never, new WorldService(app as App)).collectWorldData(W)) ?? {}) as Record<string, Record<string, unknown>[]>;
	return { pins: data.Pin ?? [], notices: [...__notices] };
}

test("★ Copy world: a Pin with a target and a blank type is left out and named, never copied without its target; a whole pair copies whole", async () => {
	const r = await copyPin(pinNote(ANA_LINK, ""));
	assert.equal(r.pins.length, 0, "copied without its target: " + JSON.stringify(r.pins));
	assert.ok(r.notices.some((n) => /Pin "Here" links Ana and its Element type section does not name a type, so it is not copied/.test(n)), r.notices.join(" | "));
	const whole = await copyPin(pinNote(ANA_LINK, "character"));
	assert.equal(whole.pins.length, 1);
	assert.equal(whole.pins[0].element_id, ANA);
	assert.equal(whole.pins[0].element_type, "character");
});

// --- the second round's shapes -----------------------------------------------------------------------------------------

test("pairWhole: a target the note holds counts even when it resolved to nothing; a type that names none of the 22 is no type; a type is sent in lower case", () => {
	assert.equal(pairWhole("pin", { name: "P" }, true).typeless, true, "the id was left out as ambiguous and no type section: named");
	assert.deepEqual(pairWhole("pin", { name: "P", element_type: "" }, true).fields, { name: "P" }, "the lone blank type goes with it");
	assert.equal(pairWhole("pin", { element_id: ANA, element_type: "char" }).typeless, true, "half a type is no type");
	const whole = { element_id: ANA, element_type: " Character " };
	assert.deepEqual(pairWhole("pin", whole).fields, { element_id: ANA, element_type: "character" }, "keel 422s `Character`");
	assert.deepEqual(whole, { element_id: ANA, element_type: " Character " }, "the input is not changed");
	assert.equal(pairWhole("pin", { name: "P" }, false).typeless, false);
	for (const word of ["constructor", "__proto__", "toString"]) assert.equal(pairWhole("pin", { element_id: ANA, element_type: word }).typeless, true, `${word} is no type`);
});

test("toV2WireKeys: the wire's last word on the pair: one half alone never goes, whatever the reader missed", () => {
	assert.deepEqual(toV2WireKeys({ name: "P", element_type: "character" }), { name: "P" });
	assert.deepEqual(toV2WireKeys({ name: "P", element_id: ANA }), { name: "P" });
	assert.deepEqual(toV2WireKeys({ name: "P", element_type: "character", element_id: ANA }), { name: "P", element_type: "character", element_id: ANA });
	assert.deepEqual(toV2WireKeys({ name: "P", element_type: "location", element_id: null }), { name: "P", element_type: "", element_id: null });
	// a key holding `undefined` is left out by JSON: it counts as absent, so it is no half of a pair
	assert.deepEqual(JSON.parse(JSON.stringify(toV2WireKeys({ name: "P", element_type: undefined, element_id: ANA }))), { name: "P" });
	assert.deepEqual(JSON.parse(JSON.stringify(toV2WireKeys({ name: "P", element_type: "character", element_id: undefined }))), { name: "P", element_type: "", element_id: null });
});

test("★ Save: a type written as Character goes to keel as character, so the notice's advice works", async () => {
	const r = await harnessSave({
		notes: { ...cast, "Pin/Here.md": pinNote(ANA_LINK, "Character") },
		save: "Pin/Here.md", manual: true, seqs: { [PIN]: 5 },
		server: { [PIN]: { ...pinOnServer, element_type: "location", element_id: ANA_PLACE }, [ANA]: { name: "Ana" } },
	});
	assert.equal(r.sent.length, 1, r.notices.join(" | "));
	assert.equal(r.sent[0].element_type, "character", JSON.stringify(r.sent[0]));
	assert.equal(r.sent[0].element_id, ANA);
});

test("★ Save: a blank type beside a name that matches two types is named as a missing type, not as 'rename a note'", async () => {
	const r = await save({ "Location/Ana.md": note(ANA_PLACE, "Ana"), "Pin/Here.md": pinNote(ANA_LINK, "") });
	assert.ok(r.notices.some((n) => /The note "Here" links Ana, but its Element type section does not name a type/.test(n)), r.notices.join(" | "));
	assert.ok(!r.notices.some((n) => /more than one type/.test(n)), r.notices.join(" | "));
	const none = await save({ "Location/Ana.md": note(ANA_PLACE, "Ana"), "Pin/Here.md": pinNote(ANA_LINK, null) });
	assert.ok(none.notices.some((n) => /does not name a type/.test(n)), "no section: " + none.notices.join(" | "));
});

test("★ Save: auto-sync says it again when the person fixes the type and breaks it again, and when the target changes", async () => {
	const file = "Pin/Rearm.md";
	const said = (r: { notices: string[] }) => r.notices.some((n) => /does not name a type/.test(n));
	assert.ok(said(await save({ [file]: pinNote(ANA_LINK, "") }, { manual: false, file })), "first");
	assert.ok(!said(await save({ [file]: pinNote(ANA_LINK, "", "edit two") }, { manual: false, file })), "same break, once");
	assert.ok(!said(await save({ [file]: pinNote(ANA_LINK, "character", "edit three") }, { manual: false, file })), "fixed");
	assert.ok(said(await save({ [file]: pinNote(ANA_LINK, "", "edit four") }, { manual: false, file })), "broken again: said again");
	assert.ok(said(await save({ "Location/Bo.md": note(ANA_PLACE, "Bo"), [file]: pinNote('"[[Bo]]"', "", "edit five") }, { manual: false, file })), "another target: said");
});

test("★ Export as folder and Copy world: a blank type beside a name that matches two types is refused by name, never written without its target", async () => {
	const { app, vault } = makeApp();
	await vault.seed(`${EL}/Map/Old map.md`, note(MAP, "Old map"));
	await vault.seed(`${EL}/Character/Ana.md`, note(ANA, "Ana"));
	await vault.seed(`${EL}/Location/Ana.md`, note(ANA_PLACE, "Ana"));
	await vault.seed(`${EL}/Pin/Here.md`, pinNote(ANA_LINK, ""));
	const out = await exportWorld(app, vault);
	assert.ok(!out.some((p) => p.startsWith("elements/pin/")), "written: " + JSON.stringify(out));
	assert.ok(failedOf().some((f) => f.path.endsWith("Pin/Here.md") && /does not name a type/.test(f.reason)), JSON.stringify(failedOf()));
	const copied = makeApp();
	await copied.vault.seed(`${W}/World.md`, "# World Overview: W\n\n- **Name:** W\n");
	await copied.vault.seed(`${EL}/Character/Ana.md`, note(ANA, "Ana"));
	await copied.vault.seed(`${EL}/Location/Ana.md`, note(ANA_PLACE, "Ana"));
	await copied.vault.seed(`${EL}/Pin/Here.md`, pinNote(ANA_LINK, ""));
	__notices.length = 0;
	const data = ((await new CopyWorldCommand(copied.app as App, {} as never, new WorldService(copied.app as App)).collectWorldData(W)) ?? {}) as Record<string, unknown[]>;
	assert.equal((data.Pin ?? []).length, 0, JSON.stringify(data.Pin));
	assert.ok(__notices.some((n) => /Pin "Here" links Ana and its Element type section does not name a type/.test(n)), __notices.join(" | "));
});

test("★ Save: an old-layout (span) Pin with a target and no type sends no half pair either", async () => {
	const FIELD = (label: string, value: string, cls = "text-field", tip = "Text") => `- <span class="${cls}" data-tooltip="${tip}">${label}</span>: ${value}`;
	const span = ["## Base", FIELD("Id", PIN), FIELD("Name", "Here"), FIELD("Description", "A pin, edited."), FIELD("Element Id", ANA, "single-link-field", "Single Any"), FIELD("Element Type", ""), ""].join("\n");
	const r = await save({ "Pin/Here.md": span });
	assert.ok(r.sent.length >= 1, r.notices.join(" | "));
	for (const o of r.sent) assert.ok(!bothHalves(o), `a half pair was sent: ${JSON.stringify(o)}`);
});
