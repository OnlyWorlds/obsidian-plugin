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
	"unsafe-ids": "97638af1",
	"case-collide": "7fec915c",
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
	id === "" ? r.failed.some((f) => /no id, so it is left as your own note/.test(f.reason)) : r.failed.some((f) => `${f.path} ${f.reason}`.includes(JSON.stringify(id)) || `${f.path} ${f.reason}`.includes(id));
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

test("serial 150 replay: id-tail, unsafe-ids and case-collide through Export as OnlyWorlds folder", async () => {
	const tail = load("id-tail");
	await written("id-tail", tail.written.map((c: any) => ({ elements: [{ id: c.id, name: c.name }], paths: [c.path] })));
	const unsafe = load("unsafe-ids");
	await written("unsafe-ids", unsafe.written.map((c: any) => ({ elements: [{ id: c.id, name: c.name }], paths: [c.path] })));
	await refused("unsafe-ids", unsafe.refused.map((c: any) => ({ elements: [{ id: c.id, name: c.name }] })));
	// Rule 1 (h58 #39319): the id as <id>.json is checked whatever the element's name, so a refused id stays refused with one.
	// And Skeld's second case (#39358): the bad character sits before the tail, so the named file would be `bob--onger-id.json`.
	const named1 = [...unsafe.refused.filter((c: any) => c.id !== "").map((c: any) => c.id as string), "a*b-longer-id"];
	await refused("unsafe-ids with a name", named1.map((id) => ({ elements: [{ id, name: "Bob" }] })));
	const collide = load("case-collide");
	await written("case-collide", collide.written);
	await refused("case-collide", collide.refused);
	console.log(Object.entries(tally).map(([k, v]) => `${k} ${v.pass}/${v.total}`).join(" · "));
	for (const d of diffs) console.log("DIFF " + d);
	assert.deepEqual(diffs, []);
});
