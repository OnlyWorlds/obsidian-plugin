/**
 * Export as OnlyWorlds folder: what a file may be named from an id (folder spec §3.2, rulings of 2026-11-28 and
 * 2026-11-30). The id tail counts code points with the ruled dash rule; a final file name a disk would refuse, or two of
 * one type that are one name once folded (NFC, then simple case folding), are not written and are named.
 */
import "./support/obsidian-shim"; // MUST stay first: routes `obsidian` to the mock
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { makeApp } from "./support/obsidian-mock";
import { ExportFolderCommand } from "../Commands/ExportFolderCommand";
import { fileNameWhy, filenameFor, foldName, idTail, planElementPaths, refuseFileNames } from "../vault/folder-format";

const W = "OnlyWorlds/Worlds/W";
const GOOD = "019e0000-0000-7000-8000-0000000000a1";
const note = (name: string, id: string) => `---\nname: ${name}\nid: ${JSON.stringify(id)}\n---\n\n### Description\n\nx\n`;

const filesUnder = (root: string, at = root): string[] =>
	fs.readdirSync(at, { withFileTypes: true }).flatMap((e) =>
		e.isDirectory() ? filesUnder(root, path.join(at, e.name)) : [path.relative(root, path.join(at, e.name)).replace(/\\/g, "/")]);

async function exportOut(notes: Record<string, string>) {
	const { app, vault } = makeApp();
	await vault.seed(`${W}/World.md`, "# World Overview: W\n");
	for (const [p, t] of Object.entries(notes)) await vault.seed(`${W}/Elements/Character/${p}.md`, t);
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "ow-names-"));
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
	await cmd.exportWorld("W", { kind: "external", dir: dest });
	const written = filesUnder(dest).filter((f) => /\/elements\/character\//.test(f)).map((f) => f.split("/").pop() as string).sort();
	fs.rmSync(root, { recursive: true, force: true });
	return { written, failed };
}

// --- the tail ----------------------------------------------------------------

test("★ the id tail is the last eight code points, with the ruled dash rule (the folder spec's five cases)", () => {
	assert.equal(idTail("a1234567\u{1F600}"), "1234567\u{1F600}");
	assert.equal(idTail("a\u{1F600}1234567"), "\u{1F600}1234567");
	assert.equal(idTail("ab-cd-ef-gh1"), "d-ef-gh1");
	assert.equal(idTail("abcd-efghijk"), "defghijk");
	assert.equal(idTail("abc--defghij"), "cdefghij");
});

test("★ a short id is its own tail, dashes kept; the dash rule works only where a cut was made", () => {
	assert.equal(filenameFor({ id: "a--b", name: "Bob" }), "bob--a--b.json");
	assert.equal(filenameFor({ id: "-a", name: "Bob" }), "bob---a.json");
	assert.equal(filenameFor({ id: "zzzza--bcdef", name: "Bob" }), "bob--zzabcdef.json");
});

test("the tail: a short id is whole, a UUID gives its last eight hex, and no cut leaves half a character", () => {
	assert.equal(idTail("abc"), "abc");
	assert.equal(idTail("12345678"), "12345678");
	assert.equal(idTail(GOOD), "000000a1");
	for (const id of ["a\u{1F600}1234567", "\u{1F600}\u{1F600}\u{1F600}\u{1F600}\u{1F600}\u{1F600}\u{1F600}\u{1F600}\u{1F600}", "x\u{1F600}-y\u{1F600}-z\u{1F600}"]) {
		assert.equal(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(idTail(id)), false, JSON.stringify(id));
	}
	// The `--` between slug and tail stays the one separator: a tail never begins with a dash or holds two.
	for (const id of ["abcd-efghijk", "abc--defghij", "x-----------", "a-b-c-d-e-f-g-h-i"]) {
		const tail = idTail(id);
		assert.equal(tail.startsWith("-") || tail.includes("--"), false, `${id} -> ${tail}`);
	}
});

// --- the name ----------------------------------------------------------------

test("★ fileNameWhy refuses what a disk may refuse, and passes what it holds", () => {
	for (const ok of ["bob--000000a1.json", `${GOOD}.json`, "a.b.json", "con--e1.json", "名.json", "x-y.json", "a b.json"]) {
		assert.equal(fileNameWhy(ok), null, ok);
	}
	const bad = [
		"a<b.json", "a>b.json", "a\"b.json", "a|b.json", "a?b.json", "a*b.json", "a:b.json", "a\u0001b.json", "a\u007fb.json", "a\u0085b.json",
		"NUL.json", "nul.json", "con.json", "COM1.json", "lpt9.json", "Aux.x.json", "a.", "a ", ".", "..", "", "a/b.json", "a\\b.json",
		`${"x".repeat(251)}.json`, // 256 bytes
	];
	for (const no of bad) assert.notEqual(fileNameWhy(no), null, JSON.stringify(no));
	// 255 bytes is the cap, in bytes: 85 three-byte characters and ".json" is 260; 83 and ".json" is 254.
	assert.equal(fileNameWhy(`${"名".repeat(83)}.json`), null);
	assert.notEqual(fileNameWhy(`${"名".repeat(85)}.json`), null);
});

test("★ a lone surrogate in a name is refused: a disk writes it as one character, so two such ids would share a file", () => {
	assert.notEqual(fileNameWhy("bob--aaaaaaa\ud800.json"), null);
	assert.notEqual(fileNameWhy("\udc00.json"), null);
	assert.equal(fileNameWhy("bob--aaaaaa\u{1F600}.json"), null);
	const els = [
		{ type: "character", id: "x\ud800", name: "" },
		{ type: "character", id: "x\ud801", name: "" },
	];
	assert.deepEqual([...refuseFileNames(els, planElementPaths(els)).keys()].sort(), ["x\ud800", "x\ud801"]);
});

test("the short name goes to the lower id in code point order, as the packages order, not in UTF-16 unit order", () => {
	const fullwidth = "Ａ-abcdefgh"; // U+FF21: below U+1F600 as a code point, above its surrogate unit
	const emoji = "\u{1F600}-abcdefgh";
	const paths = planElementPaths([
		{ type: "character", id: emoji, name: "Bob" },
		{ type: "character", id: fullwidth, name: "Bob" },
	]);
	// Both tails are `abcdefgh`: the lower id keeps the short name, the other takes its full id.
	assert.equal(paths.get(fullwidth), "elements/character/bob--abcdefgh.json");
	assert.equal(paths.get(emoji), `elements/character/bob--${emoji}.json`);
});

test("a collision of three or a plain equal name is not blamed on case alone", () => {
	const els = [
		{ type: "character", id: "a-bcdefghi", name: "Bob" },
		{ type: "character", id: "bcdefghi", name: "Bob" },
	];
	const refused = refuseFileNames(els, planElementPaths(els));
	assert.equal(refused.size, 2);
	assert.match(refused.get("bcdefghi") as string, /the same name as, or one name once folded/);
});

test("foldName is NFC then simple case folding", () => {
	assert.equal(foldName("Ab1.json"), foldName("aB1.JSON"));
	assert.equal(foldName("Ä1"), foldName("ä1".replace("a", "A")));
	assert.equal(foldName("K"), foldName("k")); // the Kelvin sign folds to k
	assert.notEqual(foldName("ß"), foldName("ss")); // simple, not full, folding
});

// --- the plan ----------------------------------------------------------------

type Case = { elements: { type: string; id: string; name: string }[]; paths?: string[] };
const FIXTURE = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "test", "fixtures", "case-collide.cases.json"), "utf8")) as { refused: Case[]; written: Case[] };

test("★ the shared case cases: every refused pair is refused by id, every written set is written under its paths", () => {
	assert.ok(FIXTURE.refused.length >= 14 && FIXTURE.written.length >= 7);
	FIXTURE.refused.forEach((c, i) => {
		const paths = planElementPaths(c.elements);
		const refused = refuseFileNames(c.elements, paths);
		assert.deepEqual([...refused.keys()].sort(), c.elements.map((e) => e.id).sort(), `refused case ${i}: ${JSON.stringify(c.elements)}`);
		for (const e of c.elements) {
			for (const other of c.elements.filter((o) => o.id !== e.id)) assert.ok((refused.get(e.id) as string).includes(JSON.stringify(other.id)), `case ${i} names ${other.id}`);
		}
	});
	FIXTURE.written.forEach((c, i) => {
		const paths = planElementPaths(c.elements);
		assert.equal(refuseFileNames(c.elements, paths).size, 0, `written case ${i}: ${JSON.stringify(c.elements)}`);
		assert.deepEqual([...paths.values()].sort(), [...(c.paths as string[])].sort(), `written case ${i}`);
	});
});

test("a name that fails is refused alone; its neighbour is still written", () => {
	const els = [
		{ type: "character", id: "NUL", name: "" }, // NUL.json
		{ type: "character", id: "ok", name: "" },
		{ type: "character", id: "a*b", name: "" },
		{ type: "character", id: "a*b-longer-id", name: "Bob" }, // the tail `onger-id` is clean: named, it is written
	];
	const refused = refuseFileNames(els, planElementPaths(els));
	assert.deepEqual([...refused.keys()].sort(), ["NUL", "a*b"]);
});

test("the 22 device names are the whole list: an unnamed `com¹` or `com0` is planned to its file and not refused", () => {
	// COM0 and the superscript-digit forms are not among the 22 (folder format 0.3.30): an id is refused for what the list names, never for what resembles it.
	const els = [
		{ type: "character", id: "com¹", name: "" },
		{ type: "character", id: "com0", name: "" },
	];
	const paths = planElementPaths(els);
	assert.equal(paths.get("com¹"), "elements/character/com¹.json");
	assert.equal(paths.get("com0"), "elements/character/com0.json");
	assert.equal(refuseFileNames(els, paths).size, 0);
});

// --- the real export ----------------------------------------------------------

test("★ an export on a real disk leaves out ids no disk holds and writes the rest", async () => {
	const r = await exportOut({
		// Unnamed (no slug), the id is the whole file name; named, only its tail is, so a clean tail is written.
		Nul: note("名", "NUL"),
		Star: note("Star", "a*b"),
		Quest: note("Quest", "what?"),
		Pipe: note("Pipe", "a|b"),
		Quote: note("Quote", "a\"b"),
		Angle: note("Angle", "a<b"),
		Dot: note("字", "a."),
		Space: note("山", "a "),
		Long: note("川", "x".repeat(300)),
		LongNamed: note("Longnamed", "y".repeat(300)),
		Good: note("Good", GOOD),
		Plain: note("Plain", "checklist-7"),
	});
	// An id ending in a dot or a space is no fault: the name ends in `.json`.
	assert.deepEqual(r.written, ["a .json", "a..json", "good--000000a1.json", "longnamed--yyyyyyyy.json", "plain--cklist-7.json"], JSON.stringify(r.written));
	assert.equal(r.failed.length, 7, JSON.stringify(r.failed));
	assert.ok(r.failed.every((f) => /not exported/.test(f.reason)), JSON.stringify(r.failed));
});

test("★ two ids that differ only in case: both left out, each reason names the other; others are written", async () => {
	const r = await exportOut({
		Upper: note("名", "Ab1"),
		Lower: note("字", "ab1"),
		Good: note("Good", GOOD),
	});
	assert.deepEqual(r.written, ["good--000000a1.json"], JSON.stringify(r.written));
	assert.equal(r.failed.length, 2, JSON.stringify(r.failed));
	const upper = r.failed.find((f) => f.path.endsWith("Upper.md"))!;
	const lower = r.failed.find((f) => f.path.endsWith("Lower.md"))!;
	assert.ok(upper.reason.includes(JSON.stringify("ab1")), upper.reason);
	assert.ok(lower.reason.includes(JSON.stringify("Ab1")), lower.reason);
});

test("two named elements whose ids differ in case are both written: the collision rule gives the later one its full id", async () => {
	const r = await exportOut({
		A: note("Bob", "X0000000-1111"),
		B: note("Bob", "x0000000-1111"),
	});
	assert.deepEqual(r.written, ["bob--000-1111.json", "bob--x0000000-1111.json"], JSON.stringify(r.written));
	assert.equal(r.failed.length, 0, JSON.stringify(r.failed));
});

test("a world whose every id is refused is not exported, and the notice names a refusal for its file name", async () => {
	const { __notices } = require("./support/obsidian-mock") as { __notices: string[] };
	__notices.length = 0;
	const r = await exportOut({ Aaa: "no id here\n", Nul: note("名", "NUL"), Star: note("Star", "a*b") });
	assert.deepEqual(r.written, []);
	const aborted = __notices.find((n) => n.startsWith("Export aborted")) ?? "";
	assert.match(aborted, /\(2 left out for that\)/, aborted);
	assert.match(aborted, /1 other note was also left out before this/, aborted); // the note with no id: the notice does not claim the ids are the whole cause
	assert.match(aborted, /First: .*(Nul|Star)\.md — its id "(NUL|a\*b)" would not make a file name/, aborted); // never the note that had no id
});
