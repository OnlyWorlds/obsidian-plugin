/**
 * Serial 150's three case files (folder-writer fixtures, published by the standard), replayed through this plugin's real
 * Export as OnlyWorlds folder: every case is one export of notes into an empty folder, passed by writing exactly the
 * paths a written case gives, or by writing no file for the ids a refused case names and naming them. The files are the
 * standard's bytes (their sha256 prefix held below); a difference is printed per case and fails the test.
 */
import "./support/obsidian-shim"; // MUST stay first: routes `obsidian` to the mock
import { test } from "node:test";
import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { makeApp } from "./support/obsidian-mock";
import { ExportFolderCommand } from "../Commands/ExportFolderCommand";

const DIR = path.join(__dirname, "..", "..", "test", "fixtures", "folder-writer");
const HASH: Record<string, string> = {
	"id-tail": "9684866e",
	"unsafe-ids": "e7adc2d8",
	"case-collide": "8786bbaf",
	"one-id-twice": "3d1b6af8",
};
const W = "OnlyWorlds/Worlds/W";
const TYPE: Record<string, string> = { character: "Character", location: "Location" };

type El = { type?: string; id: string; name: string };
const load = (name: string) => {
	const raw = fs.readFileSync(path.join(DIR, `${name}.cases.json`));
	assert.ok(crypto.createHash("sha256").update(raw).digest("hex").startsWith(HASH[name]), `${name}: not the published bytes`);
	return JSON.parse(raw.toString("utf8"));
};
const filesUnder = (root: string, at = root): string[] =>
	fs.readdirSync(at, { withFileTypes: true }).flatMap((e) =>
		e.isDirectory() ? filesUnder(root, path.join(at, e.name)) : [path.relative(root, path.join(at, e.name)).replace(/\\/g, "/")]);

async function run(elements: El[]) {
	const { app, vault } = makeApp();
	await vault.seed(`${W}/World.md`, "# World Overview: W\n");
	let i = 0;
	for (const el of elements) {
		const type = TYPE[el.type ?? "character"];
		await vault.seed(`${W}/Elements/${type}/n${i++}.md`, `---\nname: ${JSON.stringify(el.name)}\nid: ${JSON.stringify(el.id)}\n---\n\n### Description\n\nx\n`);
	}
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "ow-s150-"));
	const dest = path.join(root, "out");
	fs.mkdirSync(dest, { recursive: true });
	const cmd = new ExportFolderCommand(app) as any;
	const real = cmd.planFiles.bind(cmd);
	let failed: { path: string; reason: string }[] = [];
	cmd.planFiles = async (...args: unknown[]) => {
		const plan = await real(...args);
		failed = plan?.failed ?? [];
		return plan;
	};
	let threw = "";
	try { await cmd.exportWorld("W", { kind: "external", dir: dest }); } catch (e) { threw = String(e); }
	const written = filesUnder(dest).filter((f) => f.includes("elements/")).map((f) => f.slice(f.indexOf("elements/"))).sort();
	fs.rmSync(root, { recursive: true, force: true });
	return { written, failed, threw };
}

const diffs: string[] = [];
const tally: Record<string, { pass: number; total: number }> = {};
const count = (file: string, ok: boolean, what: string) => {
	const t = (tally[file] ??= { pass: 0, total: 0 });
	t.total++;
	if (ok) t.pass++;
	else diffs.push(`${file}: ${what}`);
};
const show = (s: string) => JSON.stringify(s);
const ids = (els: El[]) => els.map((e) => e.id).join(" | ");

async function written(file: string, cases: { elements: El[]; paths: string[] }[]) {
	for (const c of cases) {
		const r = await run(c.elements);
		const want = [...c.paths].sort();
		count(file, JSON.stringify(r.written) === JSON.stringify(want) && !r.threw,
			`written ${show(ids(c.elements))}: wanted ${show(want.join(","))}, got ${show(r.written.join(","))}${r.threw ? " threw " + r.threw : ""}`);
	}
}
const COMPANION: El = { id: "019e0000-0000-7000-8000-0000000000a1", name: "Zed" };
const COMPANION_PATH = "elements/character/zed--000000a1.json";
// An element with no id is not an element here: its note is listed as the person's own and left alone, so the case's empty id
// cannot be named; it passes when the note is listed so.
const named = (r: { failed: { path: string; reason: string }[] }, id: string) =>
	id === "" ? r.failed.some((f) => /no id, so it is left as your own note/.test(f.reason)) : r.failed.some((f) => f.reason.includes(JSON.stringify(id)));
/**
 * A refused case runs beside one element that writes, so the export has a plan to report on (an export with nothing left
 * to write ends in a notice that names only the first refusal). Passed: no file for the case's ids, the companion written.
 * Named (a second count): every id of the case appears in a refusal's note path or reason.
 */
async function refused(file: string, cases: { elements: El[] }[]) {
	for (const c of cases) {
		const r = await run([...c.elements, COMPANION]);
		count(file + " refused", JSON.stringify(r.written) === JSON.stringify([COMPANION_PATH]) && !r.threw,
			`refused ${show(ids(c.elements))}: wrote ${show(r.written.join(","))}${r.threw ? " threw " + r.threw : ""}`);
		count(file + " named", c.elements.every((e) => named(r, e.id)), `named ${show(ids(c.elements))}: refusals read ${show(r.failed.map((f) => f.reason).join(" / ").slice(0, 160))}`);
	}
}

/**
 * A refused case whose elements may hold a bystander (serial 156): the ids the case's message names (its first two quoted ids) must be
 * refused and named by a refusal, the companion written, and the number of element files must be every element not refused plus the
 * companion. A refused element is read from its note's place (`n<i>.md`, the order the notes are seeded in).
 */
async function refusedByNote(file: string, cases: { elements: El[]; message?: string }[]) {
	for (const c of cases) {
		const r = await run([...c.elements, COMPANION]);
		const refusedIdx = new Set(r.failed.map((f) => Number(/n(\d+)\.md$/.exec(f.path)?.[1])).filter((n) => Number.isInteger(n) && n < c.elements.length));
		const refusedIds = new Set([...refusedIdx].map((i) => c.elements[i].id));
		const quoted = [...(c.message ?? "").matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => JSON.parse(`"${m[1]}"`) as string).slice(0, 2);
		const namedOk = quoted.length === 2 && quoted.every((id) => refusedIds.has(id) && named(r, id));
		const wroteOk = r.written.includes(COMPANION_PATH) && r.written.length === c.elements.length - refusedIdx.size + 1 && !r.threw;
		count(file + " refused", namedOk && wroteOk,
			`refused ${show(ids(c.elements))}: message names ${show(quoted.join(" | "))}; refused ${show([...refusedIds].join(" | "))}; wrote ${show(r.written.join(","))}${r.threw ? " threw " + r.threw : ""}`);
	}
}

test("serial 150 replay: id-tail, unsafe-ids and case-collide through Export as OnlyWorlds folder", async () => {
	const tail = load("id-tail");
	await written("id-tail", tail.written.map((c: any) => ({ elements: [{ id: c.id, name: c.name }], paths: [c.path] })));
	const unsafe = load("unsafe-ids");
	await written("unsafe-ids", unsafe.written.map((c: any) => ({ elements: [{ id: c.id, name: c.name }], paths: [c.path] })));
	await refused("unsafe-ids", unsafe.refused.map((c: any) => ({ elements: [{ id: c.id, name: c.name }] })));
	// Rule 1 (the standard's ruling of 2026-11-30): the id as <id>.json is checked whatever the element's name, so a refused id stays refused with one.
	// And the second case of 2026-11-30: the bad character sits before the tail, so the named file would be `bob--onger-id.json`.
	const named1 = [...unsafe.refused.filter((c: any) => c.id !== "").map((c: any) => c.id as string), "a*b-longer-id"];
	await refused("unsafe-ids with a name", named1.map((id) => ({ elements: [{ id, name: "Bob" }] })));
	const collide = load("case-collide");
	await written("case-collide", collide.written);
	// Serial 156's cases hold a bystander beside the colliding elements: the standard's writer refuses the whole folder, naming the
	// first two colliding ids; this export refuses by note and writes the rest. So a refused case here passes when the ids its message
	// names are refused and named, no file is written for them, and every other element is written or refused by the same rule.
	await refusedByNote("case-collide", collide.refused);
	// Serial 156: one id under two types is written under none of them. The plugin refuses both notes by id alone before it plans a path
	// (a person's notes, naming the notes and not the id: the standard's ruling, OW Council #2798), so only the refused cases run here; the
	// written ones (one id twice in one type, as last given) are for a writer handed elements, which this export is not.
	const twice = load("one-id-twice");
	for (const c of twice.refused as { elements: El[] }[]) {
		const r = await run([...c.elements, COMPANION]);
		count("one-id-twice refused", JSON.stringify(r.written) === JSON.stringify([COMPANION_PATH]) && !r.threw,
			`refused ${show(ids(c.elements))}: wrote ${show(r.written.join(","))}${r.threw ? " threw " + r.threw : ""}`);
		count("one-id-twice named", r.failed.length >= c.elements.length && r.failed.every((f) => /another note holds the same id/.test(f.reason) || !f.reason), `named ${show(ids(c.elements))}: refusals read ${show(r.failed.map((f) => f.reason).join(" / ").slice(0, 160))}`);
	}
	console.log(Object.entries(tally).map(([k, v]) => `${k} ${v.pass}/${v.total}`).join(" · "));
	for (const d of diffs) console.log("DIFF " + d);
	assert.deepEqual(diffs, []);
});
