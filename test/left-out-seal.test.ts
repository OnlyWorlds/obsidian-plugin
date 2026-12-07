/**
 * The seal (`left_out_seal`, schema-dist serial 155's `sent_back`; keel D364, D365, D366): an opaque string in a whole body
 * served to a reader who is not served all of the world, naming, sealed, the ids that copy left out. A write made from that
 * copy carries it back, and keel then keeps the ids the copy left out. The one rule: a seal and the values it came with are one
 * copy. So the note keeps the seal in its front matter, written by the pull in the same write as the values:
 *
 * - keep: Download writes the seal byte for byte with the values; a newer read's seal comes in even when no field differs; a
 *   read with none takes the old one away; a pull that does not take the values (a stub) holds none.
 * - send: Save's and Upload's updates carry the note's seal byte for byte; a note with none sends no key; a create sends none.
 * - no refresh: a save never takes the seal (nor the values) from what it is answered, and a differing seal in the answer does
 *   not keep the note from being marked as the world's copy.
 * - a save with nothing to send never writes a seal. On an element that moved past the note's number it takes no read (no
 *   number, no links record, no server lines) when a seal is in play or a link went uncompared: the next edit is refused as
 *   stale and Download writes values and seal together. At the note's own number the note's seal is left as it is.
 * - Folder export and import carry it byte for byte; Copy world leaves it out, as it leaves out the server's keys, and Paste
 *   world's write takes a note's old seal away with the values it replaces.
 * - Never a field, a person's property, a section or a validation error.
 */
import "./support/obsidian-shim"; // MUST stay first: routes `obsidian` to the mock
import "./support/bare-paths";
import { test } from "node:test";
import assert from "node:assert/strict";
import type { App, TFile } from "obsidian";
import { makeApp, setRequestUrl, __notices, type MockVault } from "./support/obsidian-mock";
import { harnessSave } from "./support/save-harness";
import { harnessUpload } from "./support/upload-harness";
import { DownloadWorldCommand } from "../Commands/DownloadWorldCommand";
import { SaveElementCommand } from "../Commands/SaveElementCommand";
import { ExportFolderCommand } from "../Commands/ExportFolderCommand";
import { ImportFolderCommand } from "../Commands/ImportFolderCommand";
import { V2Client } from "../client-v2";
import { readElement } from "../vault/element-file";
import { buildFolderElementBody } from "../vault/folder-format";
import { stubNote } from "../sync/hidden-on-server";
import { markKey, noteMark } from "../vault/note-mark-core";
import {
	LEFT_OUT_SEAL_KEY,
	apiDataToFrontmatter,
	frontmatterToPayloadFields,
	getCategorySchema,
	serializeFrontmatter,
	withServerFieldLines,
} from "../vault/element-transform";
import { parseRawFrontmatter } from "../vault/element-file";

const WID = "019e0000-0000-7000-8000-00000000a5ee";
const ANA = "019e0000-0000-7000-8000-00000000a5a1";
const VEE = "019e0000-0000-7000-8000-00000000a5a2";
const XAN = "019e0000-0000-7000-8000-00000000a5a3";
const WEN = "019e0000-0000-7000-8000-00000000a5a4";
const NEW = "019e0000-0000-7000-8000-00000000a5a5";

/** Two seals as the platform would serve them: opaque, base64url, padded to one length. */
const SEAL_1 = "AAECAwQFBgcICQoLDA0ODw";
const SEAL_2 = "EBESExQVFhcYGRobHB0eHw";

const W = "OnlyWorlds/Worlds/Barovia";
const ELEMENTS = `${W}/Elements`;
const ANA_NOTE = `${ELEMENTS}/Character/Ana.md`;

const SERVED = { created_at: "2026-12-07T10:00:00Z", updated_at: "2026-12-07T10:00:00Z", change_seq: 5, changed_via: "key" };
const anaBody = (extra: Record<string, unknown> = {}) => ({ type: "character", id: ANA, name: "Ana", description: "About Ana.", friends: [VEE], ...SERVED, ...extra });
const upsert = (element: Record<string, unknown>) => ({ op: "upsert", type: "character", id: element.id, change_seq: element.change_seq, updated_at: "x", element });

/** A full pull through the real Download, the feed holding `changes`. */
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

function fmOf(content: string): Record<string, unknown> {
	return parseRawFrontmatter(content) ?? {};
}

/** The pull's own note writer over world W (what Download calls for each element it writes). */
async function pullWorld() {
	const { app, vault } = makeApp();
	await vault.seed(`OnlyWorlds/Worlds/W/World.md`, "# World Overview: W\n\n- **API Key:** ow_k_test\n");
	await vault.createFolder("OnlyWorlds/Worlds/W/Elements");
	const dl = new DownloadWorldCommand(app, {});
	const pull = (body: Record<string, unknown>) => dl.generateElementNotes("OnlyWorlds/Worlds/W/Elements", { Character: [body] }, false);
	return { app, vault, pull, note: () => vault.contentAt("OnlyWorlds/Worlds/W/Elements/Character/Ana.md") ?? "" };
}

const kept = (vault: MockVault, world = "W") => [...vault.files.keys()].filter((p) => p.startsWith(`OnlyWorlds/Worlds/${world}/Kept edits/`));

// --- keep -------------------------------------------------------------------------------------------------------------

test("★ keep: Download writes the seal into the note's front matter, byte for byte, in the one write that writes the values", async () => {
	const { app } = makeApp();
	await download(app, [upsert({ type: "character", id: VEE, name: "Vee", ...SERVED }), upsert(anaBody({ left_out_seal: SEAL_1 }))], 5);
	const content = (app.vault as unknown as MockVault).contentAt(ANA_NOTE) ?? "";
	assert.equal(fmOf(content)[LEFT_OUT_SEAL_KEY], SEAL_1, content);
	// Beside the marks, above the server's keys, where a save's refresh of those keys leaves it.
	assert.match(content, new RegExp(`\\nleft_out_seal: ${SEAL_1}\\ncreated_at: `), content);
	const parsed = await readElement(app, (app.vault as unknown as MockVault).getAbstractFileByPath(ANA_NOTE) as unknown as TFile);
	assert.equal(parsed?.leftOutSeal, SEAL_1);
	assert.ok(parsed && !(LEFT_OUT_SEAL_KEY in parsed.fields), "the seal is no field");
	assert.equal(parsed?.fields.x_properties, undefined, "the seal is no property of the person's");
});

test("★ keep: a newer read's seal comes in when no field differs; a read with none takes it away; neither is a copy to Kept edits", async () => {
	const { vault, pull, note } = await pullWorld();
	await pull(anaBody({ left_out_seal: SEAL_1 }));
	assert.equal(fmOf(note())[LEFT_OUT_SEAL_KEY], SEAL_1);
	// The same element at the same change_seq (an unhide moves no number), served with another seal.
	const second = await pull(anaBody({ left_out_seal: SEAL_2 }));
	assert.equal(fmOf(note())[LEFT_OUT_SEAL_KEY], SEAL_2, "the newer read's seal was not taken");
	assert.deepEqual(second.copied, [], "a seal that moved is no edit of the person's");
	const seq = JSON.parse(vault.dotfiles.get("OnlyWorlds/Worlds/W/.ow-seq.json") ?? "{}") as Record<string, number>;
	assert.equal(seq[markKey(ANA)], noteMark(note()), "the note's mark is not the bytes the pull wrote");
	// A read that carries none (the reader sees everything now): the old seal goes with the values it came with.
	await pull(anaBody());
	assert.ok(!(LEFT_OUT_SEAL_KEY in fmOf(note())), `a stale seal stayed: ${note()}`);
	assert.deepEqual(kept(vault), []);
});

test("★ keep: a pull over a note typed into writes the new values with their seal; Kept edits/ holds the old values with theirs", async () => {
	const { app, vault, pull, note } = await pullWorld();
	await pull(anaBody({ left_out_seal: SEAL_1 }));
	await app.vault.modify(app.vault.getAbstractFileByPath("OnlyWorlds/Worlds/W/Elements/Character/Ana.md") as never, note().replace("About Ana.", "About Ana, typed."));
	const typed = note();
	await pull(anaBody({ description: "About Ana, the world's.", change_seq: 6, left_out_seal: SEAL_2 }));
	assert.match(note(), /About Ana, the world's\./);
	assert.equal(fmOf(note())[LEFT_OUT_SEAL_KEY], SEAL_2);
	const made = kept(vault);
	assert.equal(made.length, 1, JSON.stringify(made));
	const copy = vault.contentAt(made[0]) ?? "";
	assert.equal(copy, typed.replace(`id: ${ANA}`, `kept_from: ${ANA}`), "the copy is the note as it was, its seal with its values");
	assert.equal(fmOf(copy)[LEFT_OUT_SEAL_KEY], SEAL_1);
});

test("keep: a hidden element's stub holds no seal (its values are gone); a whole note kept as last known keeps its own", async () => {
	const whole = `---\nname: Ana\nid: ${ANA}\nfriends:\n  - "[[Vee]]"\nleft_out_seal: ${SEAL_1}\nchange_seq: 5\n---\n\n### Description\n\nAbout Ana.\n`;
	const stub = stubNote(whole, "character");
	assert.ok(!stub.includes(LEFT_OUT_SEAL_KEY), stub);
	assert.match(stub, /\nchange_seq: 5\n/, "the other keys stay as written");
	// A whole note a stub arrives over with no reset is kept whole, as last known, and never sent: its seal stays with its values.
	const { pull, note } = await pullWorld();
	await pull(anaBody({ left_out_seal: SEAL_1 }));
	const whole1 = note();
	await pull({ type: "character", id: ANA, name: "Ana", known_of: true, change_seq: 6 });
	assert.equal(note(), whole1);
});

test("keep: any seal string reads back as the same string (YAML never takes it for a number, a date or a flag)", () => {
	for (const seal of [SEAL_1, "-AB_c-d", "123456", "1e5", "0x1F", "2026-12-07", "true", "no", "~", "a: b", "x #y", "AA==", " lead"]) {
		const fm = apiDataToFrontmatter({ id: ANA, name: "Ana", left_out_seal: seal }, "character", ANA);
		const back = parseRawFrontmatter(`${serializeFrontmatter(fm)}\n`) ?? {};
		assert.equal(back[LEFT_OUT_SEAL_KEY], seal, `${JSON.stringify(seal)} came back as ${JSON.stringify(back[LEFT_OUT_SEAL_KEY])}`);
	}
	for (const notSeal of ["", null, 7, ["a"], { a: 1 }]) {
		const fm = apiDataToFrontmatter({ id: ANA, name: "Ana", left_out_seal: notSeal }, "character", ANA);
		assert.ok(!(LEFT_OUT_SEAL_KEY in fm), `${JSON.stringify(notSeal)} written as a seal`);
	}
});

// --- send -------------------------------------------------------------------------------------------------------------

const anaNote = (seal: string | null, description = "About Ana, edited.", friendsLines = `friends:\n  - "[[Vee]]"\n`) =>
	`---\nname: Ana\nid: ${ANA}\n${friendsLines}${seal === null ? "" : `left_out_seal: ${seal}\n`}change_seq: 5\n---\n\n### Description\n\n${description}\n`;
const vee = { "Character/Vee.md": `---\nname: Vee\nid: ${VEE}\n---\n\n### Description\n\nVee.\n` };

test("★ send: Save's update carries the note's seal, byte for byte, beside the fields", async () => {
	const r = await harnessSave({
		notes: { ...vee, "Character/Ana.md": anaNote(SEAL_1) },
		save: "Character/Ana.md",
		seqs: { [ANA]: 5 },
		server: { [ANA]: { name: "Ana", description: "About Ana.", friends: [VEE], change_seq: 5 } },
	});
	assert.equal(r.result.ok, true, r.notices.join(" | "));
	assert.ok(r.calls.includes(`update character ${ANA}`), JSON.stringify(r.calls));
	assert.equal(r.sent.length, 1);
	assert.deepEqual(r.sent[0], { description: "About Ana, edited.", left_out_seal: SEAL_1 });
});

test("★ send: a note with no seal sends no key; nor does an empty one, which is no property of the person's either", async () => {
	for (const seal of [null, '""']) {
		const r = await harnessSave({
			notes: { ...vee, "Character/Ana.md": anaNote(seal) },
			save: "Character/Ana.md",
			seqs: { [ANA]: 5 },
			server: { [ANA]: { name: "Ana", description: "About Ana.", friends: [VEE], change_seq: 5 } },
		});
		assert.equal(r.sent.length, 1, r.notices.join(" | "));
		assert.deepEqual(r.sent[0], { description: "About Ana, edited." }, `seal ${seal}: ${JSON.stringify(r.sent[0])}`);
	}
});

test("★ create sends none: Save creates a note's element without its seal; a save with nothing to send sends nothing", async () => {
	const created = await harnessSave({ notes: { ...vee, "Character/Ana.md": anaNote(SEAL_1) }, save: "Character/Ana.md", server: { [VEE]: { name: "Vee" } } });
	assert.ok(created.calls.includes("create character"), JSON.stringify(created.calls));
	assert.equal(created.sent.length, 1);
	assert.ok(!(LEFT_OUT_SEAL_KEY in created.sent[0]), JSON.stringify(created.sent[0]));
	const same = await harnessSave({
		notes: { ...vee, "Character/Ana.md": anaNote(SEAL_1, "About Ana.") },
		save: "Character/Ana.md",
		seqs: { [ANA]: 5 },
		server: { [ANA]: { name: "Ana", description: "About Ana.", friends: [VEE], change_seq: 5 } },
	});
	assert.deepEqual(same.sent, [], "a seal alone is no change: nothing is sent");
	assert.equal(same.result.ok && same.result.outcome, "unchanged");
});

const feedOf = (...ids: string[]) => ids.map((id) => ({ op: "upsert", type: "character", id, change_seq: 5, updated_at: "x", element: { type: "character", id, name: "x", change_seq: 5 } }));

test("★ send: Upload's update carries each note's seal; a note with none sends no key; a create (bulk) sends none", async () => {
	const r = await harnessUpload({
		notes: {
			...vee,
			"Character/Ana.md": anaNote(SEAL_1),
			"Character/Wen.md": `---\nname: Wen\nid: ${WEN}\n---\n\n### Description\n\nWen.\n`,
			"Character/New.md": `---\nname: New\nid: ${NEW}\nleft_out_seal: ${SEAL_2}\n---\n\n### Description\n\nNew.\n`,
		},
		changes: feedOf(ANA, VEE, WEN),
		seqs: { [ANA]: 5, [VEE]: 5, [WEN]: 5 },
	});
	assert.equal(r.patches[ANA]?.[LEFT_OUT_SEAL_KEY], SEAL_1, JSON.stringify(r.patches[ANA]));
	assert.ok(r.patches[WEN] && !(LEFT_OUT_SEAL_KEY in r.patches[WEN]), JSON.stringify(r.patches[WEN]));
	const made = r.bulkSent.find((b) => b.id === NEW);
	assert.ok(made, JSON.stringify(r.calls));
	assert.ok(!(LEFT_OUT_SEAL_KEY in made), JSON.stringify(made));
});

// --- the whole story over a small keel ----------------------------------------------------------------------------------

/**
 * A small keel for one reader: Ana's friends are stored [Vee, Xan] with Xan hidden from the reader, so a whole read serves
 * [Vee] and a seal naming Xan. An update that carries a seal it minted keeps the stored ids the seal names (D364 R2); one
 * that carries none is stored as sent (the loss D364 closes).
 */
function smallKeel() {
	const stored = new Map<string, Record<string, unknown>>([
		[ANA, { type: "character", id: ANA, name: "Ana", description: "About Ana.", friends: [VEE, XAN], ...SERVED }],
		[VEE, { type: "character", id: VEE, name: "Vee", ...SERVED }],
		[WEN, { type: "character", id: WEN, name: "Wen", ...SERVED }],
	]);
	const hidden = new Set<string>([XAN]);
	const minted = new Map<string, string[]>();
	const patches: Record<string, unknown>[] = [];
	const serve = (el: Record<string, unknown>) => {
		const friends = Array.isArray(el.friends) ? (el.friends as string[]) : null;
		if (!friends) return el;
		const left = friends.filter((i) => hidden.has(i));
		if (left.length === 0) return { ...el, friends };
		const seal = left.length === 1 && left[0] === XAN ? SEAL_1 : SEAL_2;
		minted.set(seal, left);
		return { ...el, friends: friends.filter((i) => !hidden.has(i)), left_out_seal: seal };
	};
	setRequestUrl((r) => {
		const path = new URL(r.url).pathname.replace(/^\/api\/v2/, "").replace(/\/$/, "");
		if (path === "/world") return { status: 200, json: { id: WID, name: "Barovia", description: "" } };
		if (path === "/changes") {
			const changes = [...stored.values()].map((e) => upsert(serve(e)));
			return { status: 200, json: { cursor: "c1", has_more: false, head: 5, changes } };
		}
		const m = /^\/character\/([0-9a-f-]+)$/.exec(path);
		const el = m ? stored.get(m[1]) : undefined;
		if (m && el && r.method === "GET") return { status: 200, json: serve(el) };
		if (m && el && r.method === "PATCH") {
			const body = JSON.parse(r.body ?? "{}") as Record<string, unknown>;
			patches.push(body);
			const { left_out_seal: seal, ...fields } = body;
			const next: Record<string, unknown> = { ...el, ...fields, change_seq: 6 };
			if (Array.isArray(fields.friends)) {
				const named = typeof seal === "string" ? minted.get(seal) ?? [] : [];
				const before = el.friends as string[];
				const back = [...before.filter((i) => hidden.has(i)), ...named].filter((i, n, all) => before.includes(i) && !(fields.friends as string[]).includes(i) && all.indexOf(i) === n);
				next.friends = [...(fields.friends as string[]), ...back];
			}
			stored.set(m[1], next);
			// The answer: the element as it is now, served to this reader (the seal of a new read, never the note's to take).
			return { status: 200, json: { ...serve(next), left_out_seal: SEAL_2 } };
		}
		return { status: 404, json: { error: { code: "not_found", message: "Not found." } } };
	});
	return { stored, hidden, patches };
}

test("★ Download, an unhide, an edit of the list, Save: the seal goes back with the values it came with and Xan stays in the world", async () => {
	const keel = smallKeel();
	const { app } = makeApp();
	const plugin = {
		settings: { apiKey: "", deletedOnServer: {}, hiddenOnServer: {}, leftView: {}, lastKnown: {}, syncCursors: {} as Record<string, unknown>, knownOnServer: {} },
		saveSettings: async () => {},
		buildV2Client: async () => new V2Client("ow_k_test", "1234"),
	};
	await new DownloadWorldCommand(app, { version: "t" } as never, plugin as never).downloadWithKey("ow_k_test", "1234");
	const vault = app.vault as unknown as MockVault;
	const pulled = vault.contentAt(ANA_NOTE) ?? "";
	assert.equal(fmOf(pulled)[LEFT_OUT_SEAL_KEY], SEAL_1, pulled);
	// The owner unhides Xan: the world's list is [Vee, Xan], Ana's change_seq does not move. The person adds Wen to the list.
	keel.hidden.delete(XAN);
	vault.files.get(ANA_NOTE)!.content = pulled.replace(`  - "[[Vee]]"\n`, `  - "[[Vee]]"\n  - "[[Wen]]"\n`);
	__notices.length = 0;
	const file = vault.getAbstractFileByPath(ANA_NOTE) as unknown as TFile;
	const result = await new SaveElementCommand(app, plugin as never).execute(file, { manual: true });
	assert.deepEqual(result, { ok: true, outcome: "updated" }, __notices.join(" | "));
	assert.equal(keel.patches.length, 1);
	assert.equal(keel.patches[0][LEFT_OUT_SEAL_KEY], SEAL_1, `the update did not carry the note's seal: ${JSON.stringify(keel.patches[0])}`);
	assert.deepEqual(keel.stored.get(ANA)!.friends, [VEE, WEN, XAN], "Xan, left out of the copy the note was made from, left the world");
	// No refresh: the answer carried another seal; the note keeps its own, with its own values.
	const after = vault.contentAt(ANA_NOTE) ?? "";
	assert.equal(fmOf(after)[LEFT_OUT_SEAL_KEY], SEAL_1, `the seal was refreshed from the answer: ${after}`);
	assert.deepEqual(fmOf(after).friends, ["[[Vee]]", "[[Wen]]"], "the note's values were rewritten from the answer");
	assert.equal(fmOf(after).change_seq, 6, "the server's keys follow the answer as before");
});

test("★ no refresh: a save answered with every field and another seal leaves the note's seal and values, and marks the note as the world's", async () => {
	// A whole body, every field of the type, as keel serves it: a note the pull wrote from it.
	const schema = getCategorySchema("character") ?? {};
	const full: Record<string, unknown> = {};
	for (const [k, def] of Object.entries(schema)) full[k] = def.type === "multi_link" ? [] : def.type === "integer" || def.type === "single_link" ? null : "";
	const body = { ...full, type: "character", id: ANA, name: "Ana", description: "About Ana.", ...SERVED, left_out_seal: SEAL_1 };
	const { app } = makeApp();
	await download(app, [upsert(body)], 5);
	const pulled = (app.vault as unknown as MockVault).contentAt(ANA_NOTE) ?? "";
	const edited = pulled.replace("About Ana.", "About Ana, edited.");
	const answer = { ...body, description: "About Ana, edited.", change_seq: 6, updated_at: "2026-12-07T11:00:00Z", left_out_seal: SEAL_2 };
	const r = await harnessSave({
		notes: { "Character/Ana.md": edited },
		save: "Character/Ana.md",
		seqs: { [ANA]: 5 },
		server: { [ANA]: { ...body } },
		answer: { [ANA]: answer },
	});
	assert.equal(r.result.ok, true, r.notices.join(" | "));
	assert.equal(r.sent[0][LEFT_OUT_SEAL_KEY], SEAL_1);
	const after = r.vault.contentAt("OnlyWorlds/Worlds/W/Elements/Character/Ana.md") ?? "";
	assert.equal(after, withServerFieldLines(edited, answer), "a save changes the server's lines and nothing else of the note");
	assert.equal(fmOf(after)[LEFT_OUT_SEAL_KEY], SEAL_1);
	const seq = JSON.parse(r.vault.dotfiles.get("OnlyWorlds/Worlds/W/.ow-seq.json") ?? "{}") as Record<string, number>;
	assert.equal(seq[markKey(ANA)], noteMark(after), "a seal that differs in the answer kept the note from being marked: the next pull would copy it to Kept edits");
});

// --- a save with nothing to send, on an element that moved past the note -------------------------------------------------

const ZED = "019e0000-0000-7000-8000-00000000a5a6";

/**
 * A keel for one contributor that checks If-Match and keeps a feed with a cursor: a write or an unhide adds a row past the
 * head, and a walk from a cursor serves only the rows after it. Each whole body of Ana carries a fresh seal naming the ids it
 * left out (with `sealEveryBody`, one naming none too). An update carrying a seal it minted keeps the stored ids the seal names
 * and the ids hidden from the writer now (D364 R2).
 */
function guardedKeel(ana: { friends: string[]; seq: number; x_properties?: Record<string, unknown> }, hiddenIds: string[], sealEveryBody: boolean) {
	const full: Record<string, unknown> = {};
	for (const [k, def] of Object.entries(getCategorySchema("character") ?? {})) full[k] = def.type === "multi_link" ? [] : def.type === "integer" || def.type === "single_link" ? null : "";
	const SERVED_AT = { created_at: "2026-12-07T10:00:00Z", updated_at: "2026-12-07T10:00:00Z", changed_via: "key" };
	const stored = new Map<string, Record<string, unknown>>([
		[ANA, { ...full, type: "character", id: ANA, name: "Ana", description: "About Ana.", friends: ana.friends, change_seq: ana.seq, ...(ana.x_properties ? { x_properties: ana.x_properties } : {}), ...SERVED_AT }],
		...[VEE, WEN, ZED].map((id): [string, Record<string, unknown>] => [id, { type: "character", id, name: id === VEE ? "Vee" : id === WEN ? "Wen" : "Zed", change_seq: 1, ...SERVED_AT }]),
	]);
	const hidden = new Set<string>(hiddenIds);
	const minted = new Map<string, string[]>();
	const rowOf = new Map<string, number>();
	let head = 0;
	for (const id of stored.keys()) rowOf.set(id, ++head);
	let n = 0;
	const patches: Record<string, unknown>[] = [];
	const serve = (el: Record<string, unknown>) => {
		if (el.id !== ANA) return el;
		const friends = el.friends as string[];
		const left = friends.filter((i) => hidden.has(i));
		const out: Record<string, unknown> = { ...el, friends: friends.filter((i) => !hidden.has(i)) };
		if (left.length > 0 || sealEveryBody) {
			const seal = `U0VBTC${++n}x${left.length}`;
			minted.set(seal, left);
			out.left_out_seal = seal;
		}
		return out;
	};
	const write = (id: string, next: Record<string, unknown>) => {
		stored.set(id, next);
		rowOf.set(id, ++head);
	};
	setRequestUrl((r) => {
		const url = new URL(r.url);
		const path = url.pathname.replace(/^\/api\/v2/, "").replace(/\/$/, "");
		if (path === "/world") return { status: 200, json: { id: WID, name: "Barovia", description: "" } };
		if (path === "/changes") {
			const since = Number((url.searchParams.get("since") ?? "c0").slice(1));
			const changes = [...stored.values()]
				.filter((e) => !hidden.has(String(e.id)) && (rowOf.get(String(e.id)) ?? 0) > since)
				.sort((a, b) => (rowOf.get(String(a.id)) ?? 0) - (rowOf.get(String(b.id)) ?? 0))
				.map((e) => upsert(serve(e)));
			return { status: 200, json: { cursor: `c${head}`, has_more: false, head, changes } };
		}
		const m = /^\/character\/([0-9a-f-]+)$/.exec(path);
		const el = m && !hidden.has(m[1]) ? stored.get(m[1]) : undefined;
		if (m && el && r.method === "GET") return { status: 200, json: serve(el) };
		if (m && el && r.method === "PATCH") {
			const ifMatch = (r.headers ?? {})["If-Match"];
			if (ifMatch !== undefined && ifMatch !== `"${el.change_seq}"`) return { status: 412, json: { error: { code: "precondition_failed", message: "moved" } } };
			const body = JSON.parse(r.body ?? "{}") as Record<string, unknown>;
			patches.push(body);
			const { left_out_seal: seal, ...fields } = body;
			const next: Record<string, unknown> = { ...el, ...fields, change_seq: (el.change_seq as number) + 1 };
			if (Array.isArray(fields.friends)) {
				const named = typeof seal === "string" ? minted.get(seal) ?? [] : [];
				const sent = fields.friends as string[];
				next.friends = [...sent, ...(el.friends as string[]).filter((i) => !sent.includes(i) && (hidden.has(i) || named.includes(i)))];
			}
			write(m[1], next);
			return { status: 200, json: serve(next) };
		}
		return { status: 404, json: { error: { code: "not_found", message: "Not found." } } };
	});
	return {
		stored,
		minted,
		patches,
		/** Another writer changes Ana (her number moves, a feed row is added). */
		change: (fields: Record<string, unknown>) => {
			const el = stored.get(ANA)!;
			write(ANA, { ...el, ...fields, change_seq: (el.change_seq as number) + 1 });
		},
		/** The owner unhides an element: a feed row for it, no number of Ana's moves. */
		unhide: (id: string) => {
			hidden.delete(id);
			rowOf.set(id, ++head);
		},
	};
}

/** One contributor's vault over the keel: the real Download and Save, one plugin (its cursor kept between pulls). */
async function contributorVault() {
	const { app } = makeApp();
	const p = {
		settings: { apiKey: "", deletedOnServer: {}, hiddenOnServer: {}, leftView: {}, lastKnown: {}, syncCursors: {} as Record<string, unknown>, knownOnServer: {} },
		saveSettings: async () => {},
		buildV2Client: async () => new V2Client("ow_k_test", "1234"),
	};
	const vault = app.vault as unknown as MockVault;
	const pull = () => new DownloadWorldCommand(app, { version: "t" } as never, p as never).downloadWithKey("ow_k_test", "1234");
	await pull();
	const file = () => vault.getAbstractFileByPath(ANA_NOTE) as unknown as TFile;
	const save = async (manual = true) => {
		__notices.length = 0;
		const result = await new SaveElementCommand(app, p as never).execute(file(), { manual });
		return { result, notices: [...__notices] };
	};
	const note = () => vault.contentAt(ANA_NOTE) ?? "";
	const set = (content: string) => {
		vault.files.get(ANA_NOTE)!.content = content;
	};
	const seqs = () => JSON.parse(vault.dotfiles.get(`${W}/.ow-seq.json`) ?? "{}") as Record<string, number>;
	return { app, vault, pull, save, note, set, seqs, plugin: p };
}

const addWen = (content: string) => content.replace(`  - "[[Vee]]"\n`, `  - "[[Vee]]"\n  - "[[Wen]]"\n`);
const STALE_WAY_OUT = /changed on onlyworlds\.com since this note was pulled, so nothing was saved\. Your edit is still in the note\. Download world brings the current copy/;

test("★ Zed added while hidden, a save with nothing to send, Zed unhidden, Wen added: refused as stale, Download, the edit again keeps Zed", async () => {
	// Pulled at 5, nothing hidden in the list (no seal). The owner adds Zed, hidden from this reader (6): the read's seal names him.
	const keel = guardedKeel({ friends: [VEE], seq: 5 }, [ZED], false);
	const v = await contributorVault();
	keel.change({ friends: [VEE, ZED] });
	const noop = await v.save();
	assert.deepEqual(noop.result, { ok: true, outcome: "unchanged" }, noop.notices.join(" | "));
	assert.ok(noop.notices.some((x) => x.includes('"Ana" already up to date')), noop.notices.join(" | "));
	assert.equal(v.seqs()[ANA], 0, "the note took a read whose seal it does not hold: it is put at 0, so Download fetches its row whatever the cursor");
	keel.unhide(ZED);
	v.set(addWen(v.note()));
	const refused = await v.save();
	assert.equal(refused.result.ok, false);
	assert.ok(refused.notices.some((x) => STALE_WAY_OUT.test(x)), `the refusal does not name the way out: ${refused.notices.join(" | ")}`);
	assert.equal(keel.patches.length, 0);
	await v.pull();
	assert.equal(v.seqs()[ANA], 6, "Download did not bring the element's number");
	assert.match(v.note(), /\[\[Zed\]\]/, `Download did not write the world's list: ${v.note()}`);
	assert.ok(kept(v.vault, "Barovia").length === 1, "the edit the refusal kept in the note was not copied to Kept edits/ before Download wrote over it");
	v.set(addWen(v.note()));
	const edit = await v.save();
	assert.deepEqual(edit.result, { ok: true, outcome: "updated" }, edit.notices.join(" | "));
	assert.deepEqual([...(keel.stored.get(ANA)!.friends as string[])].sort(), [VEE, WEN, ZED].sort(), "Zed left the world");
});

test("★ an unresolved link, an unhide, another writer's link: auto-sync's save with nothing to send takes no read, and Wen and Zed stay", async () => {
	// Pulled at 5 with Zed hidden: the note's seal names him. The person adds a link to a note not made yet.
	const keel = guardedKeel({ friends: [VEE, ZED], seq: 5 }, [ZED], true);
	const v = await contributorVault();
	v.set(v.note().replace(`  - "[[Vee]]"\n`, `  - "[[Vee]]"\n  - "[[Nobody]]"\n`));
	assert.deepEqual((await v.save(false)).result, { ok: true, outcome: "unchanged" });
	// The owner unhides Zed; another writer adds Wen (6). Auto-sync saves the note again: friends is left out, never compared.
	keel.unhide(ZED);
	keel.change({ friends: [VEE, ZED, WEN] });
	assert.deepEqual((await v.save(false)).result, { ok: true, outcome: "unchanged" });
	assert.equal(v.seqs()[ANA], 0, "the note took a read it was never compared with: it is put at 0, so Download fetches its row whatever the cursor");
	// The person removes the link to Nobody: friends is [Vee] again, and goes out only if the note is at the world's number.
	v.set(v.note().replace(`  - "[[Nobody]]"\n`, ""));
	const refused = await v.save();
	assert.ok(refused.notices.some((x) => STALE_WAY_OUT.test(x)), refused.notices.join(" | "));
	assert.equal(keel.patches.length, 0, JSON.stringify(keel.patches));
	await v.pull();
	assert.equal(v.seqs()[ANA], 6);
	v.set(v.note().replace("About Ana.", "About Ana, edited."));
	assert.deepEqual((await v.save()).result, { ok: true, outcome: "updated" });
	assert.deepEqual(keel.stored.get(ANA)!.friends, [VEE, ZED, WEN], "Wen or Zed left the world");
});

test("★ Paste world, a save with nothing to send, an unhide, an edit: the pasted note takes no read, and the link stays", async () => {
	const { CopyWorldCommand } = await import("../Commands/CopyWorldCommand");
	const { PasteWorldCommand } = await import("../Commands/PasteWorldCommand");
	const { WorldService } = await import("../Scripts/WorldService");
	// Pulled at 5 with Zed hidden; the world copied and pasted back: the note holds the clipboard's values, no seal, number 0.
	const keel = guardedKeel({ friends: [VEE, ZED], seq: 5 }, [ZED], false);
	const v = await contributorVault();
	const data = await new CopyWorldCommand(v.app as never, {} as never, new WorldService(v.app as never)).collectWorldData(W);
	await new PasteWorldCommand(v.app, {} as never).generateElementNotes(ELEMENTS, data, false);
	assert.equal(v.seqs()[ANA], 0);
	assert.ok(!(LEFT_OUT_SEAL_KEY in fmOf(v.note())), v.note());
	assert.deepEqual((await v.save()).result, { ok: true, outcome: "unchanged" });
	assert.equal(v.seqs()[ANA], 0, "the pasted note took the read's number without the read's seal");
	keel.unhide(ZED);
	v.set(addWen(v.note()));
	const refused = await v.save();
	assert.ok(refused.notices.some((x) => STALE_WAY_OUT.test(x)), refused.notices.join(" | "));
	// Download brings a pasted note's row from the start (its number is 0), whatever the cursor.
	await v.pull();
	assert.equal(v.seqs()[ANA], 5);
	assert.match(v.note(), /\[\[Zed\]\]/, v.note());
	v.set(addWen(v.note()));
	assert.deepEqual((await v.save()).result, { ok: true, outcome: "updated" });
	assert.deepEqual([...(keel.stored.get(ANA)!.friends as string[])].sort(), [VEE, WEN, ZED].sort(), "Zed left the world");
});

test("a declined read, then the last own property deleted: refused as stale, never 'already up to date'", async () => {
	const keel = guardedKeel({ friends: [VEE, ZED], seq: 5, x_properties: { status: "draft" } }, [ZED], true);
	const v = await contributorVault();
	assert.match(v.note(), /^status: draft\r?$/m, v.note());
	keel.change({});
	assert.deepEqual((await v.save()).result, { ok: true, outcome: "unchanged" });
	assert.equal(v.seqs()[ANA], 0);
	v.set(v.note().replace(/^status: draft\r?\n/m, ""));
	const removed = await v.save();
	assert.ok(removed.notices.some((x) => STALE_WAY_OUT.test(x)), `the removal went unsaid: ${removed.notices.join(" | ")}`);
	assert.equal((removed.result as { ok: boolean }).ok, false);
});

test("only the note holds a seal, the number moved: the note takes no read, and Download writes the read's values with no seal", async () => {
	// Pulled at 5 with Zed hidden: the note's seal names him. The owner takes Zed out of the list (6): the read is [Vee], no seal.
	const keel = guardedKeel({ friends: [VEE, ZED], seq: 5 }, [ZED], false);
	const v = await contributorVault();
	assert.ok(fmOf(v.note())[LEFT_OUT_SEAL_KEY] !== undefined, v.note());
	keel.change({ friends: [VEE] });
	assert.deepEqual((await v.save()).result, { ok: true, outcome: "unchanged" });
	assert.equal(v.seqs()[ANA], 0, "the note took a newer read beside a seal that is not that read's: it is put at 0, so Download fetches its row whatever the cursor");
	await v.pull();
	assert.equal(v.seqs()[ANA], 6);
	assert.ok(!(LEFT_OUT_SEAL_KEY in fmOf(v.note())), v.note());
	assert.deepEqual(kept(v.vault, "Barovia"), [], "a note nobody typed into was copied to Kept edits/");
});

test("★ a vault synced between devices (the cursor shared, the numbers not): the declined note is fetched whatever the cursor, and the edit keeps Zed", async () => {
	const keel = guardedKeel({ friends: [VEE, ZED], seq: 5 }, [ZED], true);
	const a = await contributorVault();
	const b = await contributorVault();
	// On B: an edit saved (Ana at 6), then a Download: B's cursor is past Ana's row.
	b.set(b.note().replace("About Ana.", "About Ana, from B."));
	assert.deepEqual((await b.save()).result, { ok: true, outcome: "updated" });
	await b.pull();
	// The note and the plugin's data (its cursor) sync to A; A's numbers (.ow-seq.json) do not: A's note is at 5.
	a.set(b.note());
	a.plugin.settings.syncCursors = JSON.parse(JSON.stringify(b.plugin.settings.syncCursors));
	// A's auto-sync on the synced file: nothing to send, the element past A's number, a seal on both sides: the read is declined.
	assert.deepEqual((await a.save(false)).result, { ok: true, outcome: "unchanged" });
	assert.equal(a.seqs()[ANA], 0, "the declined note kept a number no Download past the cursor would ever replace");
	keel.unhide(ZED);
	a.set(addWen(a.note()));
	const refused = await a.save();
	assert.ok(refused.notices.some((x) => STALE_WAY_OUT.test(x)), refused.notices.join(" | "));
	await a.pull();
	assert.equal(a.seqs()[ANA], 6, "Download did not fetch the note's row: the note stays refused for ever");
	assert.match(a.note(), /\[\[Zed\]\]/, a.note());
	a.set(addWen(a.note()));
	const edit = await a.save();
	assert.deepEqual(edit.result, { ok: true, outcome: "updated" }, edit.notices.join(" | "));
	assert.deepEqual([...(keel.stored.get(ANA)!.friends as string[])].sort(), [VEE, WEN, ZED].sort(), "Zed left the world");
	assert.equal(keel.stored.get(ANA)!.description, "About Ana, from B.");
});

test("★ the number stays, the seal stays: after an unhide the read's seal no longer names Zed, and the note never showed him", async () => {
	// Pulled at 5 with Zed hidden: the note's seal names Zed. The owner unhides Zed; Ana's number stays 5. Every body has a seal.
	const keel = guardedKeel({ friends: [VEE, ZED], seq: 5 }, [ZED], true);
	const v = await contributorVault();
	const pulled = v.note();
	const sealOfFive = fmOf(pulled)[LEFT_OUT_SEAL_KEY];
	assert.deepEqual(keel.minted.get(String(sealOfFive)), [ZED], pulled);
	keel.unhide(ZED);
	assert.deepEqual((await v.save()).result, { ok: true, outcome: "unchanged" });
	assert.equal(fmOf(v.note())[LEFT_OUT_SEAL_KEY], sealOfFive, `the note took the seal of a read whose values it does not hold: ${v.note()}`);
	assert.equal(v.seqs()[ANA], 5);
	v.set(addWen(v.note()));
	const edit = await v.save();
	assert.deepEqual(edit.result, { ok: true, outcome: "updated" }, edit.notices.join(" | "));
	assert.equal(keel.patches[0]?.[LEFT_OUT_SEAL_KEY], sealOfFive);
	assert.deepEqual(keel.stored.get(ANA)!.friends, [VEE, WEN, ZED], "Zed, never shown in the note, left the world");
});

test("control: no seal on either side and every link compared, the number moved: the note takes the read, as 3.31.0 did", async () => {
	const keel = guardedKeel({ friends: [VEE], seq: 5 }, [], false);
	const v = await contributorVault();
	// The person adds Wen; another writer adds Wen too (6). The note now holds what the world holds.
	v.set(addWen(v.note()));
	keel.change({ friends: [VEE, WEN] });
	const r = await v.save();
	assert.deepEqual(r.result, { ok: true, outcome: "unchanged" }, r.notices.join(" | "));
	assert.equal(v.seqs()[ANA], 6, "the note did not take the read's number");
	assert.equal(fmOf(v.note()).change_seq, 6, "the server's lines were not refreshed");
	assert.ok(!(LEFT_OUT_SEAL_KEY in fmOf(v.note())));
	assert.equal(keel.patches.length, 0);
});

// --- folders, Copy and Paste ------------------------------------------------------------------------------------------

async function exportFiles(app: App): Promise<Record<string, string>> {
	const plan = await (new ExportFolderCommand(app as never) as unknown as { planFiles(w: string, id: string): Promise<{ files: { rel: string; content: string }[] }> }).planFiles("Barovia", WID);
	return Object.fromEntries(plan.files.filter((f) => f.rel.startsWith("elements/")).map((f) => [f.rel, f.content]));
}

test("★ folder export and import carry the seal byte for byte: export, import into a fresh vault, export again", async () => {
	const { app } = makeApp();
	await download(app, [upsert({ type: "character", id: VEE, name: "Vee", ...SERVED }), upsert(anaBody({ left_out_seal: SEAL_1 }))], 5);
	const first = await exportFiles(app);
	const anaRel = Object.keys(first).find((rel) => (JSON.parse(first[rel]) as { id?: string }).id === ANA);
	assert.ok(anaRel, JSON.stringify(Object.keys(first)));
	const anaFile = JSON.parse(first[anaRel]) as Record<string, unknown>;
	assert.equal(anaFile[LEFT_OUT_SEAL_KEY], SEAL_1, first[anaRel]);
	assert.ok(!(LEFT_OUT_SEAL_KEY in (JSON.parse(first[Object.keys(first).find((k) => k !== anaRel)!]) as object)), "a seal was minted for an element served without one");

	const fresh = makeApp();
	await fresh.vault.seed("in/barovia/world.json", JSON.stringify({ id: WID, name: "Barovia" }, null, 2) + "\n");
	for (const [rel, content] of Object.entries(first)) await fresh.vault.seed(`in/barovia/${rel}`, content);
	await (new ImportFolderCommand(fresh.app) as unknown as { importFolder(dir: string): Promise<void> }).importFolder("in/barovia");
	const imported = fresh.vault.contentAt(ANA_NOTE) ?? "";
	assert.equal(fmOf(imported)[LEFT_OUT_SEAL_KEY], SEAL_1, `the import left the seal out of the note: ${imported}`);
	const sidecar = [...fresh.vault.dotfiles.entries()].find(([p]) => p.includes(".ow-folder"))?.[1] ?? "";
	assert.ok(!sidecar.includes(SEAL_1), "the import carried the seal apart from the note's values");
	const again = await exportFiles(fresh.app);
	assert.equal(again[anaRel], first[anaRel], "the element's file did not come back byte for byte");
});

test("the folder export never writes an import's carried seal: the seal goes only with the note's values", () => {
	const body = buildFolderElementBody("character", { id: ANA, name: "Ana" }, { change_seq: 5, left_out_seal: SEAL_1 });
	assert.ok(!(LEFT_OUT_SEAL_KEY in body), JSON.stringify(body));
	assert.equal(body.change_seq, 5, "the other carried keys still go out");
	const own = buildFolderElementBody("character", { id: ANA, name: "Ana", left_out_seal: SEAL_2 }, { left_out_seal: SEAL_1 });
	assert.equal(own[LEFT_OUT_SEAL_KEY], SEAL_2);
});

test("★ Copy world leaves the seal out, as it leaves the server's keys; Paste world's write takes a note's old seal away with its values", async () => {
	const { CopyWorldCommand } = await import("../Commands/CopyWorldCommand");
	const { PasteWorldCommand } = await import("../Commands/PasteWorldCommand");
	const { WorldService } = await import("../Scripts/WorldService");
	const { app } = makeApp();
	await download(app, [upsert({ type: "character", id: VEE, name: "Vee", ...SERVED }), upsert(anaBody({ left_out_seal: SEAL_1 }))], 5);
	const data = (await new CopyWorldCommand(app as never, {} as never, new WorldService(app as never)).collectWorldData(W)) as Record<string, Record<string, unknown>[]>;
	const ana = Object.values(data).flat().find((e) => e && e.id === ANA);
	assert.ok(ana, JSON.stringify(Object.keys(data)));
	assert.ok(!(LEFT_OUT_SEAL_KEY in ana) && !("change_seq" in ana), `the copy carries a key that is no field of the world: ${JSON.stringify(ana)}`);
	// Pasted back over the note: the clipboard's values, and no seal beside them.
	ana.description = "About Ana, pasted.";
	await new PasteWorldCommand(app, {} as never).generateElementNotes(ELEMENTS, data, false);
	const after = (app.vault as unknown as MockVault).contentAt(ANA_NOTE) ?? "";
	assert.match(after, /About Ana, pasted\./);
	assert.ok(!(LEFT_OUT_SEAL_KEY in fmOf(after)), `the pulled seal stayed beside the pasted values: ${after}`);
	// An element another tool put on the clipboard with its own seal is written with it, as a pull writes one: one copy.
	await new PasteWorldCommand(app, {} as never).generateElementNotes(ELEMENTS, { Character: [{ ...ana, left_out_seal: SEAL_2 }] }, false);
	assert.equal(fmOf((app.vault as unknown as MockVault).contentAt(ANA_NOTE) ?? "")[LEFT_OUT_SEAL_KEY], SEAL_2);
});

// --- never a field --------------------------------------------------------------------------------------------------------

test("never a field: the payload reader leaves it out whatever it holds; Validate world counts it no error", async () => {
	for (const value of [SEAL_1, "", null, 7, ["a"]]) {
		const out = frontmatterToPayloadFields({ id: ANA, name: "Ana", [LEFT_OUT_SEAL_KEY]: value }, "character");
		assert.deepEqual(out, { name: "Ana" }, `value ${JSON.stringify(value)}`);
	}
	const { ValidateWorldCommand } = await import("../Commands/ValidateWorldCommand");
	const { WorldService } = await import("../Scripts/WorldService");
	const { app } = makeApp();
	await download(app, [upsert(anaBody({ left_out_seal: SEAL_1, friends: [] }))], 5);
	const v = new ValidateWorldCommand(app as never, {} as never, new WorldService(app as never), false);
	await v.execute("Barovia");
	assert.equal(v.errorCount, 0, JSON.stringify(v.errors));
});
