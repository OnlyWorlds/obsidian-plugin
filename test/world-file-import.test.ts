/**
 * The world file import: a `.owworld` (folder format spec §4.7) read by the SDK's own reader and imported through the
 * folder import's own path, against the REAL command through the in-memory vault (test/support/obsidian-mock.ts).
 *
 * ★ The file under test is one the live create page of onlyworlds.com wrote (`test/fixtures/front/saltmere.owworld`,
 * saved unchanged from the page's own download, signed out: a world with a Narrative, an Event and a Character, one
 * top folder, the `mimetype` marker, `x_strand` in world.json), checked against its sha256 first. The equivalence
 * row imports schema-dist's pass-good world file and the same world unpacked into a folder, and the two vaults must
 * hold the same bytes.
 */
import "./support/obsidian-shim"; // MUST stay first: routes `obsidian` to the mock
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { App } from "obsidian";
import { OwWorldFileError, readWorldFile, writeWorldFile } from "@onlyworlds/sdk";
import { makeApp, __hidden, __modals, __noticeDurations, __notices, type MockVault } from "./support/obsidian-mock";
import { ImportFolderCommand, LEFT_OUT_NAMED, READING_NOTICE_BYTES } from "../Commands/ImportFolderCommand";
import { readWorldFileParts, worldFileRefusal } from "../vault/world-file-import";
import { readFolderSidecar } from "../vault/folder-sidecar";
import { readWorldIdMarker } from "../vault/world-id-marker";

const FIXTURES = join(__dirname, "..", "..", "test", "fixtures");
const SALTMERE_SHA = "b7d6c0809e012813e35fb82e855bd8b159c4f30e0f2e2ecd25b1bc19e1f7a35d";
const enc = (s: string) => new TextEncoder().encode(s);

function crc32(data: Uint8Array): number {
	let c = 0xffffffff;
	for (const byte of data) {
		c ^= byte;
		for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
	}
	return (c ^ 0xffffffff) >>> 0;
}

/** A plain zip of stored entries, as any zip tool makes one: for the shapes the SDK's writer refuses to make. */
function storedZip(entries: [string, Uint8Array][]): Uint8Array {
	const local: Buffer[] = [];
	const central: Buffer[] = [];
	let offset = 0;
	for (const [name, data] of entries) {
		const n = Buffer.from(name, "utf8");
		const crc = crc32(data);
		const head = Buffer.alloc(30);
		head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(0x0800, 6);
		head.writeUInt32LE(crc, 14); head.writeUInt32LE(data.length, 18); head.writeUInt32LE(data.length, 22); head.writeUInt16LE(n.length, 26);
		local.push(head, n, Buffer.from(data));
		const dir = Buffer.alloc(46);
		dir.writeUInt32LE(0x02014b50, 0); dir.writeUInt16LE(20, 4); dir.writeUInt16LE(20, 6); dir.writeUInt16LE(0x0800, 8);
		dir.writeUInt32LE(crc, 16); dir.writeUInt32LE(data.length, 20); dir.writeUInt32LE(data.length, 24); dir.writeUInt16LE(n.length, 28);
		dir.writeUInt32LE(offset, 42);
		central.push(dir, n);
		offset += 30 + n.length + data.length;
	}
	const cd = Buffer.concat(central);
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
	end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
	return new Uint8Array(Buffer.concat([...local, cd, end]));
}

function fixture(rel: string, sha?: string): Uint8Array {
	const bytes = new Uint8Array(readFileSync(join(FIXTURES, rel)));
	if (sha) assert.equal(createHash("sha256").update(bytes).digest("hex"), sha, `${rel} drifted from the file the page wrote`);
	return bytes;
}

async function importFile(app: App, bytes: Uint8Array, label = "world.owworld"): Promise<void> {
	await (new ImportFolderCommand(app) as unknown as { importWorldFile(b: Uint8Array, l: string): Promise<void> }).importWorldFile(bytes, label);
}

/** Every path on the vault's disk (notes, dot-files, binaries) -> its bytes. */
async function everything(vault: MockVault, prefix = ""): Promise<Map<string, string>> {
	const out = new Map<string, string>();
	for (const p of [...vault.files.keys(), ...vault.dotfiles.keys()].sort()) {
		if (!p.startsWith(prefix)) continue;
		out.set(p, Buffer.from((await vault.bytesAt(p)) as Uint8Array).toString("base64"));
	}
	return out;
}

function report(): { created: string[]; skipped: string[]; failed: { path: string; reason: string }[]; records?: string | null; leftOut?: string | null } {
	const m = __modals.filter((x) => x.constructor.name === "ImportReportModal").pop() as unknown as { result: ReturnType<typeof report> } | undefined;
	assert.ok(m, "no import report opened");
	return m.result;
}

const NARRATIVE = "01a290b7-ded0-76b4-870e-caa1d591776d";
const EVENT = "01a290b7-e454-7914-beb0-40d8db38cc19";
const MARA = "01a290b7-e9ca-7f8f-a891-45bf520fb57f";
const SALTMERE_ID = "01a290b7-ded1-7336-900c-f4fb6655ce2f";

test("★ the file the live create page wrote (Saltmere) arrives as three notes in its world, the links by name, the world's id and x_strand kept", async () => {
	const { app, vault } = makeApp();
	__modals.length = 0;
	await importFile(app, fixture("front/saltmere.owworld", SALTMERE_SHA), "saltmere.owworld");
	const r = report();
	assert.deepEqual([r.created.length, r.skipped.length, r.failed.length], [3, 0, 0], JSON.stringify(r.failed));
	const base = "OnlyWorlds/Worlds/Saltmere";
	const story = vault.contentAt(`${base}/Elements/Narrative/The sea took our city.md`) ?? "";
	assert.match(story, new RegExp(`^id: ${NARRATIVE}$`, "m"));
	assert.match(story, /^protagonist: "\[\[Mara\]\]"$/m, "the protagonist must name Mara's note");
	assert.match(story, /^ {2}- "\[\[The flood\]\]"$/m, "the events must name the flood's note");
	assert.match(vault.contentAt(`${base}/Elements/Event/The flood.md`) ?? "", new RegExp(`^id: ${EVENT}$`, "m"));
	assert.match(vault.contentAt(`${base}/Elements/Character/Mara.md`) ?? "", new RegExp(`^id: ${MARA}$`, "m"));
	assert.ok(vault.contentAt(`${base}/World.md`), "no World.md");
	// The world's identity and its strand mark travel to the folder export through the marker and the sidecar.
	assert.equal(await readWorldIdMarker(app as unknown as App, "Saltmere"), SALTMERE_ID, "the world's id marker");
	const sidecar = await readFolderSidecar(app as unknown as App, "Saltmere");
	assert.deepEqual((sidecar.world as Record<string, unknown> | undefined)?.x_strand, { narrative: NARRATIVE, event: EVENT, location: null }, "world.json's x_strand, kept whole for the export");
	const all = await everything(vault, base);
	// Nothing of the file's own wrapping is written as a note or a file: the top folder, the marker.
	assert.ok(![...all.keys()].some((p) => p.includes("saltmere/") || p.endsWith("mimetype")), [...all.keys()].join("\n"));
	assert.equal(r.leftOut ?? null, null, "the page's file holds nothing the import leaves out");
});

test("★ a world file and the same world unpacked into a folder import to the same bytes (pass-good: three elements, media/, records/ with dot-files)", async () => {
	const bytes = fixture("owworld/pass-good.owworld");
	const fromFile = makeApp();
	__modals.length = 0;
	await importFile(fromFile.app, bytes, "pass-good.owworld");
	const fileReport = report();

	const fromFolder = makeApp();
	for (const f of readWorldFile(bytes).files) await fromFolder.vault.seedBinary(`in/abbey/${f.path}`, f.data);
	__modals.length = 0;
	await (new ImportFolderCommand(fromFolder.app) as unknown as { importFolder(d: string): Promise<void> }).importFolder("in/abbey");
	const folderReport = report();

	assert.equal(fileReport.created.length, 3);
	assert.deepEqual(fileReport.created.sort(), folderReport.created.sort());
	assert.equal(fileReport.records, folderReport.records);
	assert.match(fileReport.records ?? "", /^5 record files kept in records\/, byte for byte$/);
	const a = await everything(fromFile.vault, "OnlyWorlds/");
	const b = await everything(fromFolder.vault, "OnlyWorlds/");
	assert.deepEqual([...a.keys()], [...b.keys()], "the two imports wrote different files");
	for (const [p, bytesA] of a) assert.equal(bytesA, b.get(p), `${p} differs between the file and the folder import`);
	// media/ is in the file and the folder alike; the folder import never read it, and the file's report says so.
	assert.equal(fileReport.leftOut, "Not brought in (the import reads world.json, elements/, spatial/ and records/): media/");
	assert.equal(folderReport.leftOut ?? null, null);
});

test("a world file's api block never reaches the vault: the reader cuts it", async () => {
	const KEY = "ow_live_SECRET_" + "x".repeat(24);
	// A hand-made zip: the SDK's writer cuts the api block itself, so a file it made would carry no key to cut.
	const bytes = storedZip([
		["keyed/world.json", enc(JSON.stringify({ id: SALTMERE_ID, name: "Keyed", api: { key: KEY, pin: "1234" } }))],
		["keyed/elements/character/mara.json", enc(JSON.stringify({ id: MARA, type: "character", name: "Mara" }))],
		["keyed/.env", enc(`OW_KEY=${KEY}\n`)],
	]);
	assert.ok(Buffer.from(bytes).includes(KEY), "the file under test carries the key");
	const parts = readWorldFileParts(bytes);
	assert.ok(!parts.worldJson.includes(KEY) && !parts.worldJson.includes("1234"), "the reader handed world.json over with its api block");
	assert.deepEqual(parts.leftOut, [".env"]);
	const { app, vault } = makeApp();
	__modals.length = 0;
	await importFile(app, bytes);
	assert.equal(report().created.length, 1);
	const text = [...(await everything(vault)).values()].map((b) => Buffer.from(b, "base64").toString("utf8")).join("\n");
	assert.ok(!text.includes(KEY), "the world file's key was written into the vault");
	assert.ok(!text.includes("1234"), "the world file's pin was written into the vault");
});

test("a refused file writes nothing and says why: not a zip, empty, no world, two worlds, a path out of its folder", async () => {
	const cases: [string, Uint8Array, RegExp][] = [
		["not a zip", enc("this is not a zip"), /^Nothing was imported: the file is not a world file, or it is damaged/],
		["empty", new Uint8Array(0), /^Nothing was imported: the file is not a world file, or it is damaged/],
		["a zip with no world", storedZip([["notes.txt", enc("hi")]]), /^Nothing was imported: the file holds no world/],
		["two worlds", storedZip([["a/world.json", enc(JSON.stringify({ id: SALTMERE_ID, name: "A" }))], ["b/world.json", enc(JSON.stringify({ id: MARA, name: "B" }))]]), /^Nothing was imported: the file holds more than one world/],
		["a path out of its folder", storedZip([["w/world.json", enc(JSON.stringify({ id: SALTMERE_ID, name: "W" }))], ["w/elements/../../evil.json", enc("{}")]]), /^Nothing was imported: the file holds an entry a world file may not hold/],
	];
	for (const [name, bytes, want] of cases) {
		const { app, vault } = makeApp();
		__notices.length = 0;
		__modals.length = 0;
		await importFile(app, bytes);
		assert.equal((await everything(vault)).size, 0, `${name}: something was written`);
		assert.deepEqual([...vault.folders.keys()].filter((f) => f.startsWith("OnlyWorlds")), [], `${name}: a folder was made`);
		assert.equal(__modals.length, 0, `${name}: a report opened`);
		assert.match(__notices.join("\n"), want, `${name}: ${__notices.join(" | ")}`);
	}
});

test("what a file holds beyond world.json, elements/, spatial/ and records/ is named in the report and never written", async () => {
	const files = [
		{ path: "world.json", data: enc(JSON.stringify({ id: SALTMERE_ID, name: "Wider" })) },
		{ path: "elements/character/mara.json", data: enc(JSON.stringify({ id: MARA, type: "character", name: "Mara" })) },
		{ path: "spatial/location/coast.json", data: enc(JSON.stringify({ id: EVENT, type: "location", name: "Coast" })) },
		{ path: "media/map.png", data: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) },
		{ path: ".atlas/state.json", data: enc("{}") },
		{ path: "notes.txt", data: enc("hi") },
		{ path: "elements/README.txt", data: enc("what this folder is") },
		{ path: "elements/.trash/mara-old.json", data: enc(JSON.stringify({ id: MARA, type: "character", name: "Mara the old" })) },
		{ path: "elements/character/._mara.json", data: new Uint8Array([0, 5, 22, 7]) },
	];
	// A hand-made zip: the SDK's writer carries only a folder's parts, so a stray file at the world's root is a zip tool's.
	const bytes = storedZip(files.map((f) => [`wider/${f.path}`, f.data] as [string, Uint8Array]));
	const parts = readWorldFileParts(bytes);
	assert.deepEqual(parts.elements.map((e) => e.rel).sort(), ["elements/character/mara.json", "spatial/location/coast.json"]);
	assert.deepEqual(parts.leftOut, [".atlas/", "elements/.trash/mara-old.json", "elements/README.txt", "elements/character/._mara.json", "media/", "notes.txt"]);
	const { app, vault } = makeApp();
	__modals.length = 0;
	await importFile(app, bytes);
	const r = report();
	assert.equal(r.created.length, 2, "the legacy spatial/ element was not read");
	assert.equal(r.leftOut, "Not brought in (the import reads world.json, elements/, spatial/ and records/): .atlas/, media/, notes.txt, elements/.trash/mara-old.json, elements/README.txt, elements/character/._mara.json");
	assert.deepEqual(r.failed, [], "a Mac's ._ file was read as an element");
	// The dot-folder's stale copy (it sorts first) is never read: Mara's note is the live one, as from a folder in the vault.
	assert.ok(vault.contentAt("OnlyWorlds/Worlds/Wider/Elements/Character/Mara.md"), "Mara's note is not where it belongs");
	assert.ok(!vault.contentAt("OnlyWorlds/Worlds/Wider/Elements/Character/Mara the old.md"), "the .trash copy was imported");
	assert.ok(![...(await everything(vault)).keys()].some((p) => /map\.png|state\.json|notes\.txt/.test(p)));
});

test("a failed element is named by the file and its path inside it", async () => {
	const files = [
		{ path: "world.json", data: enc(JSON.stringify({ id: SALTMERE_ID, name: "Broken" })) },
		{ path: "elements/character/mara.json", data: enc(JSON.stringify({ id: MARA, type: "character", name: "Mara" })) },
		{ path: "elements/character/bad.json", data: enc("{not json") },
	];
	const { app } = makeApp();
	__modals.length = 0;
	await importFile(app, writeWorldFile(files, "broken"), "broken.owworld");
	const r = report();
	assert.equal(r.created.length, 1);
	assert.deepEqual(r.failed.map((f) => f.path), ["broken.owworld: elements/character/bad.json"]);
});

test("the refusal sentence for each cause the reader names, and for anything else thrown", () => {
	assert.match(worldFileRefusal(new OwWorldFileError("not_a_world", "x", "not_json")), /world\.json is not valid JSON/);
	assert.match(worldFileRefusal(new OwWorldFileError("not_a_world", "x", "too_deep")), /nests more than 200 levels/);
	assert.match(worldFileRefusal(new OwWorldFileError("not_a_world", "x")), /holds no world/);
	assert.match(worldFileRefusal(new OwWorldFileError("too_many", "x")), /more entries than a world file may/);
	assert.match(worldFileRefusal(new OwWorldFileError("too_big", "x")), /larger than a world file may be/);
	assert.match(worldFileRefusal(new OwWorldFileError("name_case", "World.json")), /in another case \(World\.json\)/);
	assert.match(worldFileRefusal(new OwWorldFileError("unsafe_path", "a/../b")), /may not hold \(a\/\.\.\/b\)/);
	assert.match(worldFileRefusal(new Error("boom")), /could not be read \(boom\)/);
});

test("a picked file that cannot be read (a sync service's placeholder, a phone's provider) says so and writes nothing", async () => {
	const { app, vault } = makeApp();
	__notices.length = 0;
	__modals.length = 0;
	const cmd = new ImportFolderCommand(app) as unknown as { readAndImport(n: string, r: () => Promise<Uint8Array>): Promise<void> };
	await cmd.readAndImport("saltmere.owworld", async () => {
		throw new Error("not downloaded");
	});
	assert.match(__notices.join("\n"), /^Nothing was imported: saltmere\.owworld could not be read \(not downloaded\)\.$/m);
	assert.equal((await everything(vault)).size, 0);
	assert.equal(__modals.length, 0);
});

test("a large picked file shows a notice that stays, waits a moment before the unpack so it can paint, and hides it after; a small one shows none (the paint itself is the app's)", async () => {
	const big = storedZip([
		["big/world.json", enc(JSON.stringify({ id: SALTMERE_ID, name: "Big" }))],
		["big/elements/character/mara.json", enc(JSON.stringify({ id: MARA, type: "character", name: "Mara" }))],
		["big/media/huge.bin", new Uint8Array(READING_NOTICE_BYTES + 1)],
	]);
	const cmd = (app: App) => new ImportFolderCommand(app) as unknown as { readAndImport(n: string, r: () => Promise<Uint8Array>): Promise<void> };
	for (const [bytes, name, shown] of [[big, "big.owworld", true], [fixture("front/saltmere.owworld", SALTMERE_SHA), "saltmere.owworld", false]] as const) {
		const { app } = makeApp();
		__notices.length = 0;
		__noticeDurations.length = 0;
		__hidden.length = 0;
		__modals.length = 0;
		// Every timer the import sets, with how many reports were open then: the wait must come before the report.
		const timers: { ms: number; reports: number }[] = [];
		const real = window.setTimeout;
		(window as unknown as { setTimeout: unknown }).setTimeout = (fn: () => void, ms?: number) => {
			timers.push({ ms: ms ?? 0, reports: __modals.length });
			return real(fn, ms);
		};
		try {
			await cmd(app).readAndImport(name, async () => bytes);
		} finally {
			(window as unknown as { setTimeout: unknown }).setTimeout = real;
		}
		assert.equal(report().failed.length, 0);
		const at = __notices.indexOf(`Reading ${name}…`);
		assert.equal(at >= 0, shown, `${name}: ${__notices.join(" | ")}`);
		if (shown) assert.equal(__noticeDurations[at], 0, "the reading notice times out on its own before the import ends");
		assert.equal(timers.some((t) => t.ms >= 50 && t.reports === 0), shown, `${name}: the wait before the unpack (${JSON.stringify(timers)})`);
		assert.deepEqual(__hidden, shown ? [`Reading ${name}…`] : [], `${name}: the reading notice was left up`);
	}
});

test("the left-out line names the first entries and counts the rest", async () => {
	const strays: [string, Uint8Array][] = Array.from({ length: LEFT_OUT_NAMED + 4 }, (_, i) => [`many/elements/character/m${String(i).padStart(2, "0")}.json.meta`, enc("x")]);
	const bytes = storedZip([
		["many/world.json", enc(JSON.stringify({ id: SALTMERE_ID, name: "Many" }))],
		["many/elements/character/mara.json", enc(JSON.stringify({ id: MARA, type: "character", name: "Mara" }))],
		["many/media/map.png", new Uint8Array([1])],
		...strays,
	]);
	const { app } = makeApp();
	__modals.length = 0;
	await importFile(app, bytes);
	const line = report().leftOut ?? "";
	const names = strays.slice(0, LEFT_OUT_NAMED).map(([p]) => p.slice("many/".length));
	// The folder is named however many strays there are: it is what a person looks for.
	assert.equal(line, `Not brought in (the import reads world.json, elements/, spatial/ and records/): media/, ${names.join(", ")}, 4 more under elements/ or spatial/`);
	// One past the cap is named, not counted: "and 1 more" would be longer than the name.
	const one = storedZip([["one/world.json", enc(JSON.stringify({ id: SALTMERE_ID, name: "One" }))], ["one/elements/character/mara.json", enc(JSON.stringify({ id: MARA, type: "character", name: "Mara" }))], ...strays.slice(0, LEFT_OUT_NAMED + 1).map(([p, d]) => [p.replace("many/", "one/"), d] as [string, Uint8Array])]);
	const second = makeApp();
	__modals.length = 0;
	await importFile(second.app, one);
	assert.ok(!/ more$/.test(report().leftOut ?? ""), report().leftOut ?? "");
});

test("a vault file picked in the dialog that is gone by then says so and writes nothing", async () => {
	const { app, vault } = makeApp();
	__notices.length = 0;
	__modals.length = 0;
	await new ImportFolderCommand(app).executeWorldFile();
	const picker = __modals.pop() as unknown as { onPickVault(p: string): Promise<void> };
	await picker.onPickVault("Downloads/gone.owworld");
	assert.match(__notices.join("\n"), /^Nothing was imported: Downloads\/gone\.owworld is no longer in the vault\.$/m);
	assert.equal((await everything(vault)).size, 0);
});
