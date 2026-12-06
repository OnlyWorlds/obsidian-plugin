/**
 * Serial 153 (schema-dist v0.34.1-dist.153): the server's keys, the marks and the extension prefixes come from the
 * standard's `server_fields.json`, vendored byte for byte at vault/server-fields.json, in place of the lists this plugin
 * kept by hand; and the standard's own-fields cases (fixtures/folder-reader/own-fields.cases.json) replayed through
 * the plugin's real pull.
 *
 * - The vendored bytes are the published ones (sha256 prefix below).
 * - SERVER_FIELDS is the file's nine less NOT_KEPT_IN_NOTE (`type`, `doors`), and is the seven this plugin kept
 *   through 3.29.1: a later serial that adds a key turns this red at its repin, where the note's choice is made.
 * - The three mark constants and the three prefixes are the file's.
 * - A save sends no server key and no mark; a `type` or `doors` a person writes is their own and crosses.
 * - Each case: the keys the pulled note shows as fields (its properties, the type's text sections, a string `x_`
 *   key's own section) are exactly the case's `own_fields` that hold a value (R3: a note leaves an empty value out),
 *   and a save of that note sends no key outside `own_fields`.
 */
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

const ROOT = path.join(__dirname, "..", "..");
const readPublished = (rel: string, prefix: string) => {
	const raw = fs.readFileSync(path.join(ROOT, rel));
	const hash = crypto.createHash("sha256").update(raw).digest("hex");
	assert.ok(hash.startsWith(prefix), `${rel}: not the published bytes (sha256 ${hash.slice(0, 8)}, published ${prefix})`);
	return JSON.parse(raw.toString("utf8"));
};
const FILE = readPublished("vault/server-fields.json", "7b1fca53");
const CASES = readPublished("test/fixtures/folder-reader/own-fields.cases.json", "fe9bd8e5");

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
	assert.deepEqual([...marks].sort(), [HIDDEN_KEY, KNOWN_OF_KEY, SERVED_TRIMMED_KEY].sort());
	assert.deepEqual([...EXTENSION_NAMESPACES].sort(), [...FILE.extension_prefixes].sort());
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

type Case = { name: string; type: string; body: Record<string, unknown>; own_fields: string[] };

test("153: the own-fields cases, replayed through the pull", () => {
	const cases: Case[] = CASES.cases;
	assert.equal(cases.length, 14, "the published file holds 14 cases");
	const marks = new Set(MARKS);
	const failures: string[] = [];
	for (const c of cases) {
		const body = c.body;
		const keys = Object.keys(body);
		const fm = apiDataToFrontmatter(body, c.type, String(body.id ?? ""), {});
		const schema = getCategorySchema(c.type) ?? {};
		const sections = new Set([bodyFieldForCategory(c.type), ...bodyTextFields(c.type)]);
		const shown = keys.filter((k) => {
			if (marks.has(k) || SERVER_FIELDS.includes(k)) return false;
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
