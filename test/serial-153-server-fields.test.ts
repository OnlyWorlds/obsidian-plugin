/**
 * Serial 153 (schema-dist v0.34.1-dist.153): the server's keys a note keeps and the marks a save never sends are read
 * from the standard's `server_fields.json`, vendored byte for byte at vault/server-fields.json; the mark constants and
 * the extension prefixes stay literals here, held to the file. The standard's own-fields cases
 * (fixtures/folder-reader/own-fields.cases.json) run through the plugin's real pull and save.
 *
 * - The vendored bytes are the published ones (sha256 prefix below).
 * - SERVER_FIELDS is the file's nine less NOT_KEPT_IN_NOTE (`type`, `doors`), and is the seven this plugin kept
 *   through 3.29.1: a later serial that adds a key or a mark turns this red at its repin, where the choice is made.
 * - A save sends no server key and no mark; a `type` or `doors` a person writes is their own and crosses.
 * - Round trip, each case: Download writes the note, Save creates from it; what it sends holds every own field (an
 *   empty one included) and no body key outside them. A stub and a trimmed Message are never created: nothing is sent.
 * - Pull, each case: the keys the note shows as fields are the case's `own_fields` that hold a value. Properties are
 *   read from the pull's frontmatter; a text section is judged by the plugin's own predicates (the type's text fields,
 *   writesAsSection), so the round trip is the measure that reads the body.
 *
 * Serial 155 (v0.34.1-dist.155) adds `sent_back`, the keys a tool sends back with a write (`left_out_seal`, the seal), and a
 * fifteenth case: a Character served with a seal, whose own fields leave it out. The seal's own story is test/left-out-seal.
 */
import "./support/obsidian-shim"; // MUST stay first: routes `obsidian` to the mock
import "./support/bare-paths";
import { test } from "node:test";
import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import {
	SERVER_FIELDS,
	NOT_KEPT_IN_NOTE,
	MARKS,
	HIDDEN_KEY,
	SERVED_TRIMMED_KEY,
	SENT_BACK,
	LEFT_OUT_SEAL_KEY,
	EXTENSION_NAMESPACES,
	apiDataToFrontmatter,
	frontmatterToPayloadFields,
	bodyFieldForCategory,
	bodyTextFields,
	writesAsSection,
	isEmptyFieldValue,
	getCategorySchema,
} from "../vault/element-transform";
import { KNOWN_OF_KEY } from "../sync/known-of";
import { makeApp, setRequestUrl } from "./support/obsidian-mock";
import { DownloadWorldCommand } from "../Commands/DownloadWorldCommand";
import { harnessSave, HARNESS_WID } from "./support/save-harness";

const ROOT = path.join(__dirname, "..", "..");
const readPublished = (rel: string, prefix: string) => {
	const raw = fs.readFileSync(path.join(ROOT, rel));
	const hash = crypto.createHash("sha256").update(raw).digest("hex");
	assert.ok(hash.startsWith(prefix), `${rel}: not the published bytes (sha256 ${hash.slice(0, 8)}, published ${prefix})`);
	return JSON.parse(raw.toString("utf8"));
};
const FILE = readPublished("vault/server-fields.json", "9a0203ad");
const CASES = readPublished("test/fixtures/folder-reader/own-fields.cases.json", "42615c91");

test("153: SERVER_FIELDS is the file's server keys less the two a note never writes", () => {
	const names: string[] = FILE.server_fields.map((f: { name: string }) => f.name);
	assert.equal(names.length, 9);
	for (const k of Object.keys(NOT_KEPT_IN_NOTE)) assert.ok(names.includes(k), `NOT_KEPT_IN_NOTE names ${k}, which the file does not list`);
	assert.deepEqual([...SERVER_FIELDS], names.filter((n) => !(n in NOT_KEPT_IN_NOTE)));
	assert.deepEqual(
		[...SERVER_FIELDS],
		["created_at", "updated_at", "change_seq", "created_by", "changed_by", "changed_via", "changed_client"],
		"the file adds a server key: decide whether the note keeps it (NOT_KEPT_IN_NOTE), then update this list",
	);
});

test("153: the three mark constants and the three prefixes are the file's", () => {
	const marks: string[] = FILE.marks.map((m: { name: string }) => m.name);
	assert.deepEqual([...MARKS], marks);
	assert.deepEqual(
		[...marks].sort(),
		[HIDDEN_KEY, KNOWN_OF_KEY, SERVED_TRIMMED_KEY].sort(),
		"the file's marks moved: a new mark is never sent, so a person's own property of that name stops crossing: decide first",
	);
	assert.deepEqual([...EXTENSION_NAMESPACES].sort(), [...FILE.extension_prefixes].sort());
	assert.equal(EXTENSION_NAMESPACES[2], "x_", "the code reads EXTENSION_NAMESPACES[2] as the person's own prefix");
});

test("153: a save sends no server key and no mark; a person's own `type` and `doors` cross", () => {
	const fm: Record<string, unknown> = { id: "019a0000-0000-7000-8000-0000000000aa", name: "Sol", type: "villain", doors: "the red ones" };
	for (const k of SERVER_FIELDS) fm[k] = k === "change_seq" ? 7 : "2026-12-06T09:00:00+00:00";
	fm[KNOWN_OF_KEY] = false;
	fm[SERVED_TRIMMED_KEY] = ["characters"];
	const out = frontmatterToPayloadFields(fm, "character");
	for (const k of [...SERVER_FIELDS, KNOWN_OF_KEY, SERVED_TRIMMED_KEY]) assert.ok(!(k in out), `${k} was sent`);
	assert.deepEqual(out.x_properties, { type: "villain", doors: "the red ones" });
});

test("155: the file's sent_back list is the seal, never a field: not sent, not adopted, not a server key or a mark", () => {
	assert.deepEqual(FILE.sent_back.map((k: { name: string }) => k.name), [LEFT_OUT_SEAL_KEY], "the file sends back a new key: decide where it lives and when it goes");
	assert.deepEqual([...SENT_BACK], [LEFT_OUT_SEAL_KEY]);
	assert.ok(!SERVER_FIELDS.includes(LEFT_OUT_SEAL_KEY) && !MARKS.includes(LEFT_OUT_SEAL_KEY), "a seal refreshed from a write's answer as a server key is the move D364 forbids");
	const out = frontmatterToPayloadFields({ id: "019a0000-0000-7000-8000-0000000000aa", name: "Sol", [LEFT_OUT_SEAL_KEY]: "AAECAwQFBgcICQoLDA0ODw" }, "character");
	assert.ok(!(LEFT_OUT_SEAL_KEY in out), "the seal is no field");
	assert.equal(out.x_properties, undefined, "the seal is no property of the person's");
});

type Case = { name: string; type: string; body: Record<string, unknown>; own_fields: string[] };

const TYPE_FOLDER = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

async function pullNote(c: Case): Promise<{ path: string; content: string }> {
	const { app } = makeApp();
	const element = { ...c.body, id: c.body.id };
	setRequestUrl((r) => {
		const p = new URL(r.url).pathname.replace(/^\/api\/v2/, "").replace(/\/$/, "");
		if (p === "/world") return { status: 200, json: { id: HARNESS_WID, name: "W", description: "" } };
		if (p === "/changes") return { status: 200, json: { cursor: "c1", has_more: false, head: 1, changes: [{ op: "upsert", type: c.type, id: element.id, change_seq: 1, element }] } };
		return { status: 404, json: {} };
	});
	const plugin = { settings: { syncCursors: {} }, saveSettings: async () => {} };
	await new DownloadWorldCommand(app, { version: "t" }, plugin as never).downloadWithKey("ow_k_test", "1234");
	const vault = app.vault as unknown as { files: Map<string, { content: string }> };
	for (const [p, f] of vault.files) if (p.includes("/Elements/") && f.content.includes(`id: ${element.id}`)) return { path: p.split("/Elements/")[1], content: f.content };
	throw new Error(`${c.name}: the pull wrote no note`);
}

test("153: the own-fields cases, round trip: the real pull writes the note, the real save creates from it", async () => {
	const cases: Case[] = CASES.cases;
	const failures: string[] = [];
	let created = 0;
	for (const c of cases) {
		const { path: rel, content } = await pullNote(c);
		assert.ok(rel.startsWith(`${TYPE_FOLDER(c.type)}/`), `${c.name}: written under ${rel}`);
		const marked = c.body[KNOWN_OF_KEY] === true || c.body[SERVED_TRIMMED_KEY] != null && !(Array.isArray(c.body[SERVED_TRIMMED_KEY]) && (c.body[SERVED_TRIMMED_KEY] as unknown[]).length === 0);
		const r = await harnessSave({ notes: { [rel]: content }, save: rel, server: {} });
		if (marked) {
			// A stub or a trimmed element is never created from its note: nothing is sent.
			if (r.sent.length) failures.push(`${c.name}\n    a marked note was created: ${JSON.stringify(Object.keys(r.sent[0]))}`);
			continue;
		}
		if (r.sent.length !== 1) { failures.push(`${c.name}\n    sent ${r.sent.length} bodies`); continue; }
		created++;
		// Download seeds every field of the type, so a create also sends the type's fields the body did not hold, empty:
		// fields of the type, never a key of the body misread. Wrong: a body key that is not an own field, or a key no type lists.
		const schema = getCategorySchema(c.type) ?? {};
		const sentKeys = Object.keys(r.sent[0]);
		const extra = sentKeys.filter((k) => !c.own_fields.includes(k) && (k in c.body || !(k in schema)));
		const missing = c.own_fields.filter((k) => !sentKeys.includes(k));
		if (extra.length || missing.length) failures.push(`${c.name}\n    sent, not own fields: ${JSON.stringify(extra)}\n    own fields not sent: ${JSON.stringify(missing)}`);
	}
	assert.deepEqual(failures, [], failures.join("\n"));
	assert.equal(created, 13, "13 of the 15 cases are created (the stub and the trimmed Message are not)");
});

test("155: the own-fields cases, through an update: the real pull writes the note, a person edits it, the real save sends own fields and the seal", async () => {
	const cases: Case[] = CASES.cases;
	const failures: string[] = [];
	let updated = 0;
	let sealed = 0;
	for (const c of cases) {
		const { path: rel, content } = await pullNote(c);
		// One edit by hand: a line at the end of the note's last section.
		const edited = `${content.replace(/\r?\n$/, "")}\nEdited by hand.\n`;
		const id = String(c.body.id);
		const r = await harnessSave({ notes: { [rel]: edited }, save: rel, server: { [id]: { ...c.body } } });
		if (c.body[KNOWN_OF_KEY] === true) {
			// A stub is never sent, by any path.
			if (r.sent.length) failures.push(`${c.name}\n    a known-of note was sent: ${JSON.stringify(r.sent[0])}`);
			continue;
		}
		if (r.sent.length !== 1 || !r.calls.includes(`update ${c.type} ${id}`)) { failures.push(`${c.name}\n    no one update: ${JSON.stringify(r.calls)}`); continue; }
		updated++;
		const { [LEFT_OUT_SEAL_KEY]: seal, ...fields } = r.sent[0];
		const schema = getCategorySchema(c.type) ?? {};
		const extra = Object.keys(fields).filter((k) => !c.own_fields.includes(k) && (k in c.body || !(k in schema)));
		if (extra.length) failures.push(`${c.name}\n    sent, not own fields: ${JSON.stringify(extra)}`);
		const served = typeof c.body[LEFT_OUT_SEAL_KEY] === "string" && c.body[LEFT_OUT_SEAL_KEY] !== "" ? c.body[LEFT_OUT_SEAL_KEY] : undefined;
		if (seal !== served || (served === undefined && LEFT_OUT_SEAL_KEY in r.sent[0])) failures.push(`${c.name}\n    seal sent ${JSON.stringify(seal)}, served ${JSON.stringify(served)}`);
		if (served !== undefined) sealed++;
	}
	assert.deepEqual(failures, [], failures.join("\n"));
	assert.equal(updated, 14, "14 of the 15 cases are updated (the stub is not)");
	assert.equal(sealed, 1, "the one case served with a seal sends it back");
});

test("153: the own-fields cases, replayed through the pull", () => {
	const cases: Case[] = CASES.cases;
	assert.equal(cases.length, 15, "the published file holds 15 cases");
	const marks = new Set(MARKS);
	const failures: string[] = [];
	for (const c of cases) {
		const body = c.body;
		const keys = Object.keys(body);
		const fm = apiDataToFrontmatter(body, c.type, String(body.id ?? ""), {});
		const schema = getCategorySchema(c.type) ?? {};
		const sections = new Set([bodyFieldForCategory(c.type), ...bodyTextFields(c.type)]);
		const shown = keys.filter((k) => {
			if (marks.has(k) || SERVER_FIELDS.includes(k) || SENT_BACK.includes(k)) return false;
			if (k in fm) return true;
			if (isEmptyFieldValue(body[k])) return false;
			if (sections.has(k) && k in schema) return true; // a text field of the type: its own section
			return writesAsSection(k, body[k], c.type, keys); // a string `x_` key: its own section
		});
		const expected = c.own_fields.filter((k) => !isEmptyFieldValue(body[k]));
		if (JSON.stringify(shown) !== JSON.stringify(expected)) failures.push(`${c.name}\n    shown    ${JSON.stringify(shown)}\n    expected ${JSON.stringify(expected)}`);
		// What a save of the pulled note would send: a mark or a server key the note shows is never sent as a field.
		const sent = Object.keys(frontmatterToPayloadFields(fm, c.type)).filter((k) => !c.own_fields.includes(k));
		if (sent.length) failures.push(`${c.name}\n    sent, not own fields: ${JSON.stringify(sent)}`);
	}
	assert.deepEqual(failures, [], failures.join("\n"));
});
