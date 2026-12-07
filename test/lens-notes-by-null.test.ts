/**
 * keel #717 (D361, 2026-12-07): a Construct's `x_lens.notes` keeps every note a write leaves out; a note leaves only when a write
 * names its key with null. The plugin's side (OW Obsidian #2752): the hold on a trimmed lens's whole `x_lens` is gone (the keys of a
 * lens the mark names `notes` for are sent as the note holds them), and a Save sends a null for each note it was served at the pull
 * (`.ow-lens-notes.json`) that its note no longer holds. A lens with no record sends no null; Upload sends none.
 */
import "./support/obsidian-shim"; // MUST stay first: routes `obsidian` to the mock
import { test } from "node:test";
import assert from "node:assert/strict";
import { keysToRecord, lensAsKept, noteKeysOf, withNoteNulls } from "../vault/served-lens-notes-core";
import { holdsTrimMark } from "../vault/element-transform";
import { harnessSave } from "./support/save-harness";

const LENS = "019e0000-0000-7000-8000-0000000007d1";
const A = "019e0000-0000-7000-8000-0000000007c1";
const B = "019e0000-0000-7000-8000-0000000007c2";
const C = "019e0000-0000-7000-8000-0000000007c3";
const SIDECAR = "~/.ow-lens-notes.json";
const SIDECAR_PATH = "OnlyWorlds/Worlds/W/.ow-lens-notes.json";
const NOTE = "Construct/A lens.md";

test("noteKeysOf: the keys of x_lens.notes, sorted; null when there is no notes object", () => {
	assert.deepEqual(noteKeysOf({ notes: { [B]: "b", [A]: "a" }, depth: 2 }), [A, B]);
	assert.deepEqual(noteKeysOf({ notes: {} }), []);
	for (const v of [null, undefined, "x", [], { depth: 1 }, { notes: null }, { notes: [A] }, { notes: "n" }]) assert.equal(noteKeysOf(v), null, JSON.stringify(v));
});

test("withNoteNulls: a null under each served key the note no longer holds, and nothing else changes", () => {
	const payload = { name: "L", x_lens: { depth: 2, notes: { [A]: "a" } } };
	const out = withNoteNulls(payload, [A, B, C]);
	assert.deepEqual(out.x_lens, { depth: 2, notes: { [A]: "a", [B]: null, [C]: null } });
	assert.equal(out.name, "L");
	assert.deepEqual(payload.x_lens, { depth: 2, notes: { [A]: "a" } }, "the argument is never changed");
});

test("withNoteNulls: no record, no notes object, no x_lens, or every key still there: the payload as it came", () => {
	const held = { x_lens: { notes: { [A]: "a" } } };
	assert.equal(withNoteNulls(held, undefined), held);
	assert.equal(withNoteNulls(held, null), held);
	assert.equal(withNoteNulls(held, []), held);
	assert.equal(withNoteNulls(held, [A]), held, "nothing removed");
	const nullNotes = { x_lens: { notes: null } };
	assert.equal(withNoteNulls(nullNotes, [A]), nullNotes, "keel keeps every stored note when `notes` is no object");
	const odd = { x_lens: { notes: "n" } };
	assert.equal(withNoteNulls(odd, [A]), odd);
	const none = { name: "L" };
	assert.equal(withNoteNulls(none, [A]), none);
	assert.deepEqual(withNoteNulls({ x_lens: { notes: { [A]: null } } }, [A]).x_lens, { notes: { [A]: null } }, "a key the note holds, even as null, is the person's own");
});

const lensNote = (notes: Record<string, string>) =>
	`---\nname: A lens\nid: ${LENS}\nsupertype: Lens\nx_lens: ${JSON.stringify({ depth: 1, notes })}\n---\n\n### Description\n\nWho to watch.\n`;
const SERVED = { created_at: "2026-12-05T10:00:00Z", updated_at: "2026-12-05T10:00:00Z", change_seq: 7, changed_via: "key" };
const world = (notes: Record<string, string>) => ({ type: "construct", id: LENS, name: "A lens", supertype: "Lens", description: "Who to watch.", x_lens: { depth: 1, notes }, ...SERVED });

test("★ Save: a note served at the pull and removed from the note goes out as its key with null; the kept ones stay as they are", async () => {
	const r = await harnessSave({
		notes: { [NOTE]: lensNote({ [A]: "watch a" }), [SIDECAR]: JSON.stringify({ [LENS]: [A, B] }) },
		save: NOTE,
		seqs: { [LENS]: 7 },
		server: { [LENS]: world({ [A]: "watch a", [B]: "watch b" }) },
	});
	assert.equal(r.sent.length, 1, r.notices.join(" | "));
	assert.deepEqual((r.sent[0].x_lens as Record<string, unknown>).notes, { [A]: "watch a", [B]: null });
	const rec = JSON.parse((await r.vault.adapter.read(SIDECAR_PATH)) as string);
	assert.deepEqual(rec[LENS], [A], "the record follows the note: only what the person holds is served to them");
});

test("★ Save: a note that came into view since the pull is never nulled (it was never served to the person)", async () => {
	// pulled with A and B; the world holds C as well now; the note holds A only: B is the person's removal, C is not
	const r = await harnessSave({
		notes: { [NOTE]: lensNote({ [A]: "watch a" }), [SIDECAR]: JSON.stringify({ [LENS]: [A, B] }) },
		save: NOTE,
		seqs: { [LENS]: 7 },
		server: { [LENS]: world({ [A]: "watch a", [B]: "watch b", [C]: "watch c" }) },
	});
	assert.deepEqual((r.sent[0].x_lens as Record<string, unknown>).notes, { [A]: "watch a", [B]: null });
});

test("Save with no record sends no null: a note the note lacks stays in the world, and nothing is sent (red on a plugin that nulls from the world's state)", async () => {
	const r = await harnessSave({
		notes: { [NOTE]: lensNote({ [A]: "watch a" }) },
		save: NOTE,
		seqs: { [LENS]: 7 },
		server: { [LENS]: world({ [A]: "watch a", [B]: "watch b" }) },
	});
	assert.equal(r.sent.length, 0, JSON.stringify(r.sent));
});

test("Save with no record and a real change to the lens sends the lens as the note holds it, no null", async () => {
	const note = lensNote({ [A]: "watch a" }).replace('"depth":1', '"depth":2');
	const r = await harnessSave({
		notes: { [NOTE]: note },
		save: NOTE,
		seqs: { [LENS]: 7 },
		server: { [LENS]: world({ [A]: "watch a", [B]: "watch b" }) },
	});
	assert.equal(r.sent.length, 1, r.notices.join(" | "));
	assert.deepEqual(r.sent[0].x_lens, { depth: 2, notes: { [A]: "watch a" } });
});

test("Save with the note as pulled sends nothing and keeps the record", async () => {
	const r = await harnessSave({
		notes: { [NOTE]: lensNote({ [A]: "watch a", [B]: "watch b" }), [SIDECAR]: JSON.stringify({ [LENS]: [A, B] }) },
		save: NOTE,
		seqs: { [LENS]: 7 },
		server: { [LENS]: world({ [A]: "watch a", [B]: "watch b" }) },
	});
	assert.equal(r.sent.length, 0, JSON.stringify(r.sent));
	assert.deepEqual(JSON.parse((await r.vault.adapter.read(SIDECAR_PATH)) as string), { [LENS]: [A, B] }, "the record stays as it was");
});

test("★ Save with no recorded number sends no null (a note with no pulled copy to compare with; red when the number is not asked)", async () => {
	const r = await harnessSave({
		notes: { [NOTE]: lensNote({ [A]: "watch a" }), [SIDECAR]: JSON.stringify({ [LENS]: [A, B] }) },
		save: NOTE,
		server: { [LENS]: world({ [A]: "watch a", [B]: "watch b" }) },
	});
	assert.equal(r.sent.length, 0, JSON.stringify(r.sent));
});

test("★ a refused save (the element moved on) writes no record and sends nothing", async () => {
	const r = await harnessSave({
		notes: { [NOTE]: lensNote({ [A]: "watch a" }), [SIDECAR]: JSON.stringify({ [LENS]: [A, B] }) },
		save: NOTE,
		seqs: { [LENS]: 6 },
		server: { [LENS]: world({ [A]: "watch a", [B]: "watch b" }) },
	});
	assert.equal(r.sent.length, 0, JSON.stringify(r.sent));
	assert.deepEqual(JSON.parse((await r.vault.adapter.read(SIDECAR_PATH)) as string), { [LENS]: [A, B] });
});

test("a recorded key the world no longer holds is not nulled, with or without another change in the lens", async () => {
	const same = await harnessSave({
		notes: { [NOTE]: lensNote({ [A]: "watch a" }), [SIDECAR]: JSON.stringify({ [LENS]: [A, B] }) },
		save: NOTE,
		seqs: { [LENS]: 7 },
		server: { [LENS]: world({ [A]: "watch a" }) },
	});
	assert.equal(same.sent.length, 0, JSON.stringify(same.sent));
	assert.deepEqual(JSON.parse((await same.vault.adapter.read(SIDECAR_PATH)) as string), { [LENS]: [A] }, "the record follows the note");
	const changed = await harnessSave({
		notes: { [NOTE]: lensNote({ [A]: "watch a" }).replace('"depth":1', '"depth":2'), [SIDECAR]: JSON.stringify({ [LENS]: [A, B] }) },
		save: NOTE,
		seqs: { [LENS]: 7 },
		server: { [LENS]: world({ [A]: "watch a" }) },
	});
	assert.equal(changed.sent.length, 1, changed.notices.join(" | "));
	assert.deepEqual(changed.sent[0].x_lens, { depth: 2, notes: { [A]: "watch a" } }, "no null for a note the world does not hold");
});

test("★ a save that lands in the middle of a deletion (the note's `notes` of null, or no x_lens) neither sends a null nor forgets what the person was served", async () => {
	const mid = (xLensLine: string) => `---\nname: A lens\nid: ${LENS}\nsupertype: Lens\n${xLensLine}---\n\n### Description\n\nWho to watch.\n`;
	for (const line of ['x_lens: {"depth":1,"notes":null}\n', ""]) {
		const r = await harnessSave({
			notes: { [NOTE]: mid(line), [SIDECAR]: JSON.stringify({ [LENS]: [A, B] }) },
			save: NOTE,
			seqs: { [LENS]: 7 },
			server: { [LENS]: world({ [A]: "watch a", [B]: "watch b" }) },
		});
		assert.equal(r.sent.length, 0, `${line}: ${JSON.stringify(r.sent)}`);
		assert.deepEqual(JSON.parse((await r.vault.adapter.read(SIDECAR_PATH)) as string), { [LENS]: [A, B] }, `the record must stay for: ${line || "(no x_lens)"}`);
	}
});

test("keysToRecord: the keys when `notes` is an object; null (the record goes) when `notes` is left out of an x_lens; undefined (the record stays) for anything half-typed", () => {
	assert.deepEqual(keysToRecord({ notes: { [B]: "b", [A]: "a" } }), [A, B]);
	assert.deepEqual(keysToRecord({ notes: {} }), []);
	assert.equal(keysToRecord({ depth: 1 }), null);
	for (const v of [undefined, null, "x", [], { notes: null }, { notes: "n" }, { notes: [A] }]) assert.equal(keysToRecord(v), undefined, JSON.stringify(v));
});

test("★ a lens copy whose mark names only its notes is still a reader's partial copy: Save never creates it", async () => {
	assert.equal(holdsTrimMark(["notes"], "construct"), true);
	assert.equal(holdsTrimMark(["characters"], "construct"), true);
	assert.equal(holdsTrimMark(["notes"], "narrative"), false);
	assert.equal(holdsTrimMark(["story"], "narrative"), false);
	assert.equal(holdsTrimMark("notes", "construct"), false);
	const note =
		`---\n` + `name: A lens\n` + `id: ${LENS}\n` + `supertype: Lens\n` + `x_lens: ${JSON.stringify({ depth: 1, notes: { [A]: "watch a" } })}\n` +
		`x_served_trimmed:\n  - notes\n---\n\n### Description\n\nWho to watch.\n`;
	const r = await harnessSave({ notes: { [NOTE]: note }, save: NOTE, server: {} });
	assert.equal(r.result.ok, false, JSON.stringify(r.result));
	assert.equal(r.sent.length, 0, JSON.stringify(r.sent));
});

test("★ Save: the whole `x_lens` of a lens whose mark names its notes is sent as the note holds it (the hold is gone), the anchors the mark names stay out", async () => {
	const note =
		`---\nname: A lens\nid: ${LENS}\nsupertype: Lens\nx_lens: ${JSON.stringify({ depth: 3, notes: { [A]: "watch a" } })}\n` +
		`x_served_trimmed:\n  - notes\n---\n\n### Description\n\nWho to watch.\n`;
	const r = await harnessSave({
		notes: { [NOTE]: note, [SIDECAR]: JSON.stringify({ [LENS]: [A] }) },
		save: NOTE,
		seqs: { [LENS]: 7 },
		server: { [LENS]: world({ [A]: "watch a", [B]: "hidden from this reader" }) },
	});
	assert.equal(r.sent.length, 1, r.notices.join(" | "));
	assert.deepEqual(r.sent[0].x_lens, { depth: 3, notes: { [A]: "watch a" } });
	assert.ok(!JSON.stringify(r.sent[0]).includes("served_trimmed"));
});

test("withNoteNulls: `notes` left out of an x_lens the person holds, having been served notes, removes every served one; a `notes` of null is nothing keel acts on", () => {
	assert.deepEqual(withNoteNulls({ x_lens: { depth: 2 } }, [A, B]).x_lens, { depth: 2, notes: { [A]: null, [B]: null } });
	const nul = { x_lens: { notes: null } };
	assert.equal(withNoteNulls(nul, [A]), nul);
});

test("lensAsKept: the payload's notes laid over the world's (a string sets, a null removes, a note left out stays); anything else as it came", () => {
	const world = { depth: 1, notes: { [A]: "a", [B]: "b" } };
	assert.deepEqual(lensAsKept({ x_lens: { depth: 1, notes: { [A]: "a" } } }, world).x_lens, { depth: 1, notes: { [A]: "a", [B]: "b" } });
	assert.deepEqual(lensAsKept({ x_lens: { depth: 1, notes: { [A]: "A2", [B]: null } } }, world).x_lens, { depth: 1, notes: { [A]: "A2" } });
	assert.deepEqual(lensAsKept({ x_lens: { depth: 1 } }, world).x_lens, { depth: 1, notes: { [A]: "a", [B]: "b" } });
	assert.deepEqual(lensAsKept({ x_lens: { depth: 1, notes: null } }, world).x_lens, { depth: 1, notes: { [A]: "a", [B]: "b" } });
	const p = { x_lens: { notes: "n" } };
	assert.equal(lensAsKept(p, world), p);
	const q = { name: "L" };
	assert.equal(lensAsKept(q, world), q);
	assert.equal(lensAsKept({ x_lens: { notes: { [A]: "a" } } }, undefined).x_lens !== undefined, true);
});

test("★ Save: the person deleted the whole `notes` of a lens they were served notes of: every served note goes out as null", async () => {
	const note = `---\n` + `name: A lens\n` + `id: ${LENS}\n` + `supertype: Lens\n` + `x_lens: ${JSON.stringify({ depth: 1 })}\n---\n\n### Description\n\nWho to watch.\n`;
	const r = await harnessSave({
		notes: { [NOTE]: note, [SIDECAR]: JSON.stringify({ [LENS]: [A, B] }) },
		save: NOTE,
		seqs: { [LENS]: 7 },
		server: { [LENS]: world({ [A]: "watch a", [B]: "watch b" }) },
	});
	assert.equal(r.sent.length, 1, r.notices.join(" | "));
	assert.deepEqual(r.sent[0].x_lens, { depth: 1, notes: { [A]: null, [B]: null } });
});

test("★ Upload: a lens update that lands adds the notes it sent to the lens's record (a note added there can be removed by a later Save); a created lens has none", async () => {
	const { harnessUpload } = await import("./support/upload-harness");
	const r = await harnessUpload({
		notes: { [NOTE]: lensNote({ [A]: "watch a", [C]: "watch c" }) },
		changes: [{ op: "upsert", type: "construct", id: LENS, change_seq: 7, updated_at: "2026-12-05T10:00:00Z", element: world({ [A]: "watch a", [B]: "watch b" }) }],
		seqs: { [LENS]: 7 },
		lensNotes: { [LENS]: [A, B] },
	});
	assert.ok(r.patches[LENS], `the lens was not sent: ${JSON.stringify(r.calls)}`);
	assert.deepEqual(r.lensRecord[LENS], [A, B, C], "the record adds what was sent to what it held (B, which the note lacks, is still served)");
	assert.ok(!JSON.stringify(r.patches[LENS]).includes("null"), "Upload sends no null");
});

test("★ Upload: a lens copy whose mark names only its notes is never created, and is named", async () => {
	const { harnessUpload } = await import("./support/upload-harness");
	const note =
		`---\n` + `name: A lens\n` + `id: ${LENS}\n` + `supertype: Lens\n` + `x_lens: ${JSON.stringify({ depth: 1, notes: { [A]: "watch a" } })}\n` +
		`x_served_trimmed:\n  - notes\n---\n\n### Description\n\nWho to watch.\n`;
	const r = await harnessUpload({ notes: { [NOTE]: note }, changes: [] });
	assert.ok(!JSON.stringify(r.bulkSent).includes(LENS), `the lens was created: ${JSON.stringify(r.bulkSent)}`);
	assert.ok(r.notices.join(" | ").includes('Construct "A lens" was not created'), r.notices.join(" | "));
});
