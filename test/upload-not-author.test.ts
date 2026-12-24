/**
 * A contributor's Upload world sends every note the server holds, so keel refuses each element another made (403 `not_author`).
 * One whose note would have changed nothing in the world's element is not a failure of anything the person did: it is counted
 * apart. Anything the note holds that the world does not, and any other refusal, stays a failure, named.
 */
import "./support/obsidian-shim"; // MUST stay first: routes `obsidian` to the mock
import { test } from "node:test";
import assert from "node:assert/strict";
import { harnessUpload } from "./support/upload-harness";
import { markKey, noteMark } from "../vault/note-mark-core";

const A = "019f0000-0000-7000-8000-0000000000b1";
const B = "019f0000-0000-7000-8000-0000000000b2";
const P = "019f0000-0000-7000-8000-0000000000b3";
const Q = "019f0000-0000-7000-8000-0000000000b4";
const note = (id: string, name: string, fm = "", text = "A city.") => `---\nname: ${name}\nid: ${id}\n${fm}---\n\n### Description\n\n${text}\n`;
const up = (id: string, name: string, extra: object = {}) => ({ op: "upsert", type: "location", id, change_seq: 4, element: { id, type: "location", name, description: "A city.", ...extra } });

/** Akragas as given, against the world's copy of it; Gela beside it, always as the world holds it. */
async function run(akragas: string, world: object = {}, code?: string) {
	const gela = note(B, "Gela");
	return harnessUpload({
		notes: { "Location/Akragas.md": akragas, "Location/Gela.md": gela },
		changes: [up(A, "Akragas", world), up(B, "Gela")],
		// both marks match their notes: a pull that kept a person's writing leaves exactly this
		seqs: { [A]: 4, [B]: 4, [markKey(A)]: noteMark(akragas), [markKey(B)]: noteMark(gela) },
		notAuthor: [A, B],
		notAuthorCode: code,
	});
}
const said = (r: { notices: string[] }) => r.notices.join(" | ");

test("★ notes that would change nothing are counted apart, not as failures", async () => {
	const r = await run(note(A, "Akragas"));
	assert.match(said(r), /Upload complete: 0 created, 0 updated\. This key may not change 2 elements, not updated: Akragas, Gela\./, said(r));
	assert.doesNotMatch(said(r), /failed/, said(r));
});

test("★ a property the world holds too changes nothing", async () => {
	const r = await run(note(A, "Akragas", "mine: typed by hand\n"), { x_properties: { mine: "typed by hand" } });
	assert.match(said(r), /This key may not change 2 elements, not updated: Akragas, Gela\./, said(r));
	assert.doesNotMatch(said(r), /failed/, said(r));
});

const changed: [string, string, object][] = [
	["edited text", note(A, "Akragas", "", "A town."), {}],
	["a renamed note", note(A, "Acragas"), {}],
	["a property of the person's", note(A, "Akragas", "mine: typed by hand\n"), {}],
	["a tool's own value", note(A, "Akragas", "atlas_color: blue\n"), {}],
	["another link than the world's", note(A, "Akragas", `parent_location: ${P}\n`), { parent_location: Q }],
	["the world's properties taken out of the note", note(A, "Akragas"), { x_properties: { creed: "gold" } }],
];
for (const [what, akragas, world] of changed) {
	test(`★ ${what}, under a matching mark, is still a failure and named`, async () => {
		const r = await run(akragas, world);
		assert.match(said(r), /1 failed\./, said(r));
		assert.match(said(r), /location "A[kc]ragas": You can change only/, said(r));
		assert.match(said(r), /This key may not change 1 element, not updated: Gela\./, said(r));
	});
}

test("any other 403 stays a failure, changed or not", async () => {
	const r = await run(note(A, "Akragas"), {}, "forbidden");
	assert.match(said(r), /2 failed\./, said(r));
	assert.doesNotMatch(said(r), /not updated/, said(r));
});

test("★ a section the person removed compares equal, and is still named", async () => {
	const bare = `---\nname: Akragas\nid: ${A}\n---\n`;
	const r = await run(bare);
	assert.match(said(r), /not updated: Akragas, Gela\./, said(r));
});

test("past three, the rest are counted", async () => {
	const ids = [A, B, P, Q];
	const names = ["Akragas", "Gela", "Himera", "Selinus"];
	const r = await harnessUpload({
		notes: Object.fromEntries(ids.map((id, i) => [`Location/${names[i]}.md`, note(id, names[i])])),
		changes: ids.map((id, i) => up(id, names[i])),
		notAuthor: ids,
	});
	assert.match(said(r), /This key may not change 4 elements, not updated: [A-Za-z]+, [A-Za-z]+, [A-Za-z]+ \+1 more/, said(r));
});

test("★ an edited note is among the three names, first, and the console gives each its type", async () => {
	const ids = [A, B, P, Q];
	const names = ["Akragas", "Gela", "Himera", "Selinus"];
	const notes = Object.fromEntries(ids.map((id, i) => [`Location/${names[i]}.md`, note(id, names[i])]));
	// Selinus was pulled with more than it holds now; the others are as pulled.
	const seqs = Object.fromEntries(ids.flatMap((id, i) => [[id, 4], [markKey(id), noteMark(i === 3 ? note(id, names[i], "", "A city.\n\nMy own words.") : note(id, names[i]))]]));
	const warned: string[] = [];
	const warn = console.warn;
	console.warn = (...a: unknown[]) => { warned.push(a.map(String).join(" ")); };
	let r: { notices: string[] };
	try {
		r = await harnessUpload({ notes, changes: ids.map((id, i) => up(id, names[i])), seqs, notAuthor: ids });
	} finally {
		console.warn = warn;
	}
	assert.match(said(r), /not updated: Selinus, [A-Za-z]+, [A-Za-z]+ \+1 more/, said(r));
	assert.match(warned.join("\n"), /\nlocation "Selinus" \(changed since the last pull or save\)\nlocation "[A-Za-z]+"\n/);
});
