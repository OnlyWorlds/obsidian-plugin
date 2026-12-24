/**
 * A note in a type folder whose front matter holds an id and does not parse:
 * Upload, Copy and Validate name it. It was left out with no word, and
 * Upload's summary counted its element as existing only on the server.
 */
import "./support/obsidian-shim"; // MUST stay first: routes `obsidian` to the mock
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeApp, __notices } from "./support/obsidian-mock";
import { WorldService } from "../Scripts/WorldService";
import { ExportWorldCommand } from "../Commands/ExportWorldCommand";
import { ValidateWorldCommand } from "../Commands/ValidateWorldCommand";
import { unparsedNoteRefusal } from "../vault/element-file";
import { V2Client } from "../client-v2";
import { unreadNotesLine } from "../Modals/unread-notes";

const W = "OnlyWorlds/Worlds/W";
const GOOD = "019a0000-0000-7000-8000-0000000000e1";
const BAD = "019a0000-0000-7000-8000-0000000000e2";
const note = (id: string, name: string, extra = "") => `---\nname: ${name}\nid: ${id}\n${extra}---\n\n### Description\n\nA city.\n`;
const BROKEN = note(BAD, "Gela", 'x_lens: {,"a": 1}\n');

async function seeded() {
	const { app, vault } = makeApp();
	await vault.seed(`${W}/World.md`, "# World Overview: W\n\n- **API Key:** ow_k_test\n");
	await vault.seed(`${W}/Elements/Location/Akragas.md`, note(GOOD, "Akragas"));
	await vault.seed(`${W}/Elements/Location/Gela.md`, BROKEN);
	return app;
}

test("the refusal names only a block that does not parse and holds an id", () => {
	assert.match(String(unparsedNoteRefusal('Location "Gela"', BROKEN, "sent")), /Location "Gela" was not sent: its properties could not be read/);
	assert.equal(unparsedNoteRefusal("x", note(GOOD, "Akragas"), "sent"), null);
	assert.equal(unparsedNoteRefusal("x", "---\ntags: {,a}\n---\n\nMy own note.\n", "sent"), null);
	assert.equal(unparsedNoteRefusal("x", "No front matter at all.\n", "sent"), null);
});

test("Upload names the note and does not count its element as only on the server", async () => {
	const proto = V2Client.prototype as unknown as Record<string, unknown>;
	const saved = { ...Object.fromEntries(["changesWalk", "bulkCreate", "update", "getWorld", "patchWorld"].map((k) => [k, proto[k]])) };
	const app = await seeded();
	const onServer = [GOOD, BAD].map((id, i) => ({ id, type: "location", op: "upsert", change_seq: i + 1 }));
	proto.changesWalk = async () => ({ changes: onServer, cursor: null, head: 2 });
	proto.bulkCreate = async () => ({ errors: false, items: [] });
	proto.update = async () => ({});
	const cmd = new ExportWorldCommand(app, {} as never, new WorldService(app));
	const { data, run } = await cmd.collectRun("W");
	__notices.length = 0;
	try {
		await (cmd as unknown as { uploadViaV2(pin: number, w: string, d: unknown, r: unknown): Promise<void> }).uploadViaV2(1234, "W", data, run);
	} finally {
		Object.assign(proto, saved);
	}
	const all = __notices.join(" | ");
	assert.match(all, /Location "Gela" was not sent: its properties could not be read/);
	assert.match(all, /1 failed/);
	assert.doesNotMatch(all, /only on the server/);
});

test("Validate names the note and adds no error, so the rest of the world can still be uploaded", async () => {
	const app = await seeded();
	const cmd = new ValidateWorldCommand(app, {} as never, new WorldService(app), true);
	__notices.length = 0;
	await cmd.execute("W");
	assert.equal(cmd.errorCount, 0);
	assert.deepEqual(cmd.unreadProperties, ["(Location) Gela"]);
	assert.match(__notices.join(" | "), /Gela: its properties could not be read, so Upload and Copy leave it out/);
});

test("when the broken line is the name itself, Validate still adds no error", async () => {
	const { app, vault } = makeApp();
	await vault.seed(`${W}/World.md`, "# World Overview: W\n");
	await vault.seed(`${W}/Elements/Location/Gela.md`, `---\nname: Gela: the city\nid: ${BAD}\n---\n`);
	const cmd = new ValidateWorldCommand(app, {} as never, new WorldService(app), false);
	await cmd.execute("W");
	assert.equal(cmd.errorCount, 0, JSON.stringify(cmd.errors));
	assert.deepEqual(cmd.unreadProperties, ["(Location) Gela"]);
});

test("a broken note with Windows line endings is named too", () => {
	assert.match(String(unparsedNoteRefusal("x", BROKEN.replace(/\n/g, "\r\n"), "copied")), /was not copied/);
});

test("a broken note outside every type folder is named by Upload too", async () => {
	const { app, vault } = makeApp();
	await vault.seed(`${W}/World.md`, "# World Overview: W\n\n- **API Key:** ow_k_test\n");
	await vault.seed(`${W}/Elements/Location/Akragas.md`, note(GOOD, "Akragas"));
	// blank lines above the front matter, and a line that does not parse: both outside Elements/
	await vault.seed(`${W}/Notes/Gela.md`, "\n\n" + note(BAD, "Gela", "type: location\n"));
	await vault.seed(`${W}/Himera.md`, note("019a0000-0000-7000-8000-0000000000e3", "Himera", 'type: location\nx_lens: {,"a": 1}\n'));
	await vault.seed(`${W}/Mine.md`, "\n\nid: just my own words\n");
	const { run } = await new ExportWorldCommand(app, {} as never, new WorldService(app)).collectRun("W");
	const refused = (run as unknown as { damagedNotes: string[] }).damagedNotes.join(" | ");
	assert.match(refused, /Notes\/Gela\.md/);
	assert.match(refused, /W\/Himera\.md/);
	assert.doesNotMatch(refused, /Mine/);
});

test("Validate's dialog says which notes it could not read, and does not say No issues", async () => {
	assert.equal(unreadNotesLine([]), "");
	assert.match(unreadNotesLine(["(Location) Gela"]), /^1 note could not be read, so Upload and Copy leave it out: \(Location\) Gela\./);
	assert.match(unreadNotesLine(["a", "b", "c", "d", "e", "f", "g"]), /^7 notes .*: a, b, c, d, e and 2 more\./);
});

test("a damaged stub or copy outside every type folder does not speak for the healthy note", async () => {
	const { app, vault } = makeApp();
	await vault.seed(`${W}/World.md`, "# World Overview: W\n\n- **API Key:** ow_k_test\n");
	await vault.seed(`${W}/Elements/Location/Akragas.md`, note(GOOD, "Akragas"));
	await vault.seed(`${W}/Archive/Akragas.md`, "\n" + note(GOOD, "Akragas", "type: location\nknown_of: true\n"));
	const { data, run } = await new ExportWorldCommand(app, {} as never, new WorldService(app)).collectRun("W");
	const r = run as unknown as { refusedNotes: string[]; damagedNotes: string[]; stubIds: Set<string>; knownOfIds: Set<string> };
	assert.equal(r.stubIds.size + r.knownOfIds.size, 0);
	// a damaged known-of copy is never sent anyway: nothing is asked of the person, and nothing counts as failed. Its id is still held.
	assert.deepEqual([...r.refusedNotes, ...r.damagedNotes], []);
	assert.equal((run as unknown as { unparsedIds: Set<string> }).unparsedIds.has(GOOD), true);
	assert.match(JSON.stringify(data), new RegExp(GOOD));
});

test("Validate names a note outside every type folder with both damages", async () => {
	const { app, vault } = makeApp();
	await vault.seed(`${W}/World.md`, "# World Overview: W\n");
	await vault.seed(`${W}/Notes/Gela.md`, "\n\n" + note(BAD, "Gela", 'type: location\nx_lens: {,"a": 1}\n'));
	const cmd = new ValidateWorldCommand(app, {} as never, new WorldService(app), false);
	await cmd.execute("W");
	assert.deepEqual(cmd.unreadProperties, ["(Location) OnlyWorlds/Worlds/W/Notes/Gela.md"]);
});

test("a damaged archive copy does not count as a failure, and does not stand in front of one", async () => {
	const proto = V2Client.prototype as unknown as Record<string, unknown>;
	const saved = { ...Object.fromEntries(["changesWalk", "bulkCreate", "update", "getWorld", "patchWorld"].map((k) => [k, proto[k]])) };
	const { app, vault } = makeApp();
	await vault.seed(`${W}/World.md`, "# World Overview: W\n\n- **API Key:** ow_k_test\n");
	await vault.seed(`${W}/Elements/Location/Akragas.md`, note(GOOD, "Akragas"));
	await vault.seed(`${W}/Archive/Akragas.md`, "\n" + note(GOOD, "Akragas", "type: location\n"));
	proto.changesWalk = async () => ({ changes: [{ id: GOOD, type: "location", op: "upsert", change_seq: 1 }], cursor: null, head: 1 });
	proto.bulkCreate = async () => ({ errors: false, items: [] });
	proto.update = async () => ({});
	const cmd = new ExportWorldCommand(app, {} as never, new WorldService(app));
	const { data, run } = await cmd.collectRun("W");
	__notices.length = 0;
	try {
		await (cmd as unknown as { uploadViaV2(pin: number, w: string, d: unknown, r: unknown): Promise<void> }).uploadViaV2(1234, "W", data, run);
	} finally {
		Object.assign(proto, saved);
	}
	const all = __notices.join(" | ");
	assert.match(all, /1 updated\./);
	assert.doesNotMatch(all, /failed/);
	assert.match(all, /1 note could not be read and was not sent: OnlyWorlds\/Worlds\/W\/Archive\/Akragas\.md/);
});
