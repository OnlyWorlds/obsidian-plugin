/**
 * A link to one of two elements of one name, of different types, opens the right note in Obsidian, uploads the same id, and
 * churns nothing: the real commands over an in-memory vault whose link resolver follows Obsidian's own (obsidian-mock.ts).
 */
import "./support/obsidian-shim"; // MUST stay first: routes `obsidian` to the mock
import "./support/bare-paths";
import { test } from "node:test";
import assert from "node:assert/strict";
import type { App, TFile } from "obsidian";
import { makeApp, __notices, __modals, type MockVault } from "./support/obsidian-mock";
import { harnessSave } from "./support/save-harness";
import { WorldService } from "../Scripts/WorldService";
import { DownloadWorldCommand } from "../Commands/DownloadWorldCommand";
import { ExportWorldCommand } from "../Commands/ExportWorldCommand";
import { ExportFolderCommand } from "../Commands/ExportFolderCommand";
import { ImportFolderCommand } from "../Commands/ImportFolderCommand";
import { MigrateWorldCommand } from "../Commands/MigrateWorldCommand";
import { PasteWorldCommand } from "../Commands/PasteWorldCommand";
import { NoteLinker } from "../Listeners/NoteLinker";
import { readFileSync, readdirSync } from "node:fs";
import { gatherRelationshipGraph } from "../vault/relationship-graph";
import { buildWikilinkResolver, elementNotesNamed, elementNoteType, parseElementPath, parseRawFrontmatter, readElement, sameButForLinkSpelling } from "../vault/element-file";
import { AMBIGUOUS_LINK, getCategorySchema, isTypedLinkField, joinNote, serializeFrontmatter, toFieldLink, wikilinkTarget } from "../vault/element-transform";
import { linkTargetFor, noteNameOf } from "../vault/same-name-links";
import { markKey, noteMark } from "../vault/note-mark-core";

const id = (n: string) => `019a0000-0000-7000-8000-00000000${n}`;
const LOC = id("0a01");
const NAR = id("0a02");
const ANA = id("0a03");
const PLOT = id("0a04");
const REL = id("0a05");
const PIN = id("0a06");
const TOWER = {
	Location: [{ id: LOC, name: "Floor 2" }],
	Narrative: [{ id: NAR, name: "Floor 2" }, { id: PLOT, name: "The climb", parent_narrative: NAR, locations: [LOC] }],
	Character: [{ id: ANA, name: "Ana", location: LOC, x_first_seen: NAR, x_spine_depends_on: [NAR, LOC] }],
	Relation: [{ id: REL, name: "Way up", narratives: [NAR, PLOT], locations: [LOC] }],
	Pin: [{ id: PIN, name: "Pin", element_type: "narrative", element_id: NAR }],
};
const SEQ_FILE = "OnlyWorlds/Worlds/W/.ow-seq.json";
const elementsOf = (w: string) => `OnlyWorlds/Worlds/${w}/Elements`;
const pathLink = (w: string, type: string, name = "Floor 2") => `[[${elementsOf(w)}/${type}/${name}|${name}]]`;

async function newWorld(vault: MockVault, w: string) {
	await vault.seed(`OnlyWorlds/Worlds/${w}/World.md`, `# World Overview: ${w}\n\n- **Name:** ${w}\n- **API Key:** ow_k_${w}\n`);
	await vault.createFolder(elementsOf(w));
}
async function downloaded(w = "W", data: Record<string, unknown[]> = TOWER) {
	const { app, vault } = makeApp();
	await newWorld(vault, w);
	const dl = new DownloadWorldCommand(app, {});
	await dl.generateElementNotes(elementsOf(w), data, false);
	return { app: app as unknown as App, vault, dl };
}
const texts = (vault: MockVault) => Object.fromEntries([...vault.files.entries()].map(([p, f]) => [p, f.content]));
const kept = (vault: MockVault) => [...vault.files.keys()].filter((p) => p.includes("/Kept edits/"));

/** Every link in the typed link fields of the world's notes: the id of the note Obsidian opens for it, by note and field. */
function opened(app: App, vault: MockVault, w: string): Record<string, Record<string, string[]>> {
	const out: Record<string, Record<string, string[]>> = {};
	for (const [path, { content }] of vault.files) {
		if (!path.startsWith(`${elementsOf(w)}/`)) continue;
		const open = (link: string) => {
			const dest = app.metadataCache.getFirstLinkpathDest(link, path);
			return dest ? String(app.metadataCache.getFileCache(dest)?.frontmatter?.id) : "none";
		};
		const fm = parseRawFrontmatter(content) ?? {};
		const keys: Record<string, string[]> = {};
		const schema = getCategorySchema(parseElementPath(path)!.category.toLowerCase())!;
		for (const [k, v] of Object.entries(fm)) {
			if (!isTypedLinkField(schema[k])) continue;
			const links = (Array.isArray(v) ? v : [v]).map(wikilinkTarget).filter((l): l is string => l !== null);
			if (links.length > 0) keys[k] = links.map(open);
		}
		out[String(fm.name)] = { ...(out[String(fm.name)] ?? {}), ...keys };
	}
	return out;
}
const RIGHT = {
	"The climb": { parent_narrative: [NAR], locations: [LOC] },
	Ana: { location: [LOC] },
	"Way up": { narratives: [NAR, PLOT], locations: [LOC] },
	Pin: {},
	"Floor 2": {},
};

async function collected(app: App, w: string): Promise<Map<string, Record<string, unknown>>> {
	const data = (await new ExportWorldCommand(app, {} as never, new WorldService(app)).collectWorldData(w)) as Record<string, Record<string, unknown>[]>;
	return new Map(Object.entries(data).filter(([k, l]) => k !== "World" && Array.isArray(l)).flatMap(([, l]) => l.map((e) => [String(e.id), e] as const)));
}

test("★ Download: every link opens the element's own note in Obsidian, and only the ones that would not carry a path", async () => {
	const { app, vault } = await downloaded();
	assert.deepEqual(opened(app, vault, "W"), RIGHT);
	const ana = vault.contentAt(`${elementsOf("W")}/Character/Ana.md`)!;
	assert.match(ana, /^location: "\[\[Floor 2\]\]"$/m, ana);
	const climb = vault.contentAt(`${elementsOf("W")}/Narrative/The climb.md`)!;
	assert.match(climb, /^parent_narrative: "\[\[Floor 2\]\]"$/m, climb);
	assert.ok(climb.includes(`  - "${pathLink("W", "Location")}"`), climb);
});

test("★ Upload and Copy read the path links back to the ids they came from", async () => {
	const { app } = await downloaded();
	const by = await collected(app, "W");
	assert.equal(by.get(ANA)?.location, LOC);
	assert.equal(by.get(PLOT)?.parent_narrative, NAR);
	assert.deepEqual(by.get(PLOT)?.locations, [LOC]);
	assert.deepEqual(by.get(REL)?.narratives, [NAR, PLOT]);
	assert.deepEqual(by.get(REL)?.locations, [LOC]);
	assert.equal(by.get(PIN)?.element_id, NAR);
});

test("★ a second Download writes no byte and keeps no copy, with the notes in the cache or not", async () => {
	for (const cold of [false, true]) {
		const { app, vault, dl } = await downloaded();
		const before = texts(vault);
		(app.metadataCache as unknown as { coldCache: boolean }).coldCache = cold;
		let writes = 0;
		const process = vault.process.bind(vault);
		vault.process = (async (f: never, fn: (c: string) => string) => process(f, (c: string) => { const n = fn(c); if (n !== c) writes++; return n; })) as never;
		await dl.generateElementNotes(elementsOf("W"), TOWER, false);
		assert.equal(writes, 0, `cold ${cold}`);
		assert.deepEqual(texts(vault), before);
		assert.deepEqual(kept(vault), []);
	}
});

test("★ a pull of a few elements decides as the whole pull did, from the notes already in the vault", async () => {
	const { vault, dl } = await downloaded();
	const before = texts(vault);
	await dl.generateElementNotes(elementsOf("W"), { Relation: TOWER.Relation }, false);
	assert.deepEqual(texts(vault), before);
});

test("★ the first pull after the update respells a link in a note an older plugin wrote, and keeps no copy of it", async () => {
	const { vault, dl } = await downloaded();
	const path = `${elementsOf("W")}/Relation/Way up.md`;
	const now = vault.contentAt(path)!;
	const old = now.replace(pathLink("W", "Narrative"), "[[Floor 2]]");
	assert.notEqual(old, now);
	vault.files.get(path)!.content = old;
	const index = JSON.parse(vault.dotfiles.get(SEQ_FILE)!) as Record<string, number>;
	vault.dotfiles.set(SEQ_FILE, JSON.stringify({ ...index, [markKey(REL)]: noteMark(old) }));
	await dl.generateElementNotes(elementsOf("W"), TOWER, false);
	assert.equal(vault.contentAt(path), now);
	assert.deepEqual(kept(vault), []);
});

test("★ two worlds of the same names in one vault: each world's links open and upload its own notes", async () => {
	const { app, vault } = makeApp();
	const swap = (s: string) => s.replace(/019a0000-/g, "019b0000-");
	const B = JSON.parse(swap(JSON.stringify(TOWER))) as typeof TOWER;
	for (const [w, data] of [["Long name", TOWER], ["B", B]] as const) {
		await newWorld(vault, w);
		await new DownloadWorldCommand(app, {}).generateElementNotes(elementsOf(w), data, false);
	}
	// The first world was written before the second was there: its next pull meets the second world's names.
	await new DownloadWorldCommand(app, {}).generateElementNotes(elementsOf("Long name"), TOWER, false);
	assert.deepEqual(kept(vault), []);
	const a = app as unknown as App;
	assert.deepEqual(opened(a, vault, "Long name"), RIGHT);
	assert.deepEqual(opened(a, vault, "B"), JSON.parse(swap(JSON.stringify(RIGHT))));
	assert.equal((await collected(a, "Long name")).get(PIN)?.element_id, NAR);
	assert.deepEqual((await collected(a, "B")).get(swap(REL))?.narratives, [swap(NAR), swap(PLOT)]);
});

const holder = (fields: string) => `---\nname: Way up\nid: ${REL}\n${fields}---\n\n### Description\n\nUp.\n`;
const PLACES = {
	"Location/Floor 2.md": `---\nname: Floor 2\nid: ${LOC}\n---\n\n### Description\n\n\n`,
	"Narrative/Floor 2.md": `---\nname: Floor 2\nid: ${NAR}\n---\n\n### Story\n\n\n`,
};
async function vaultOf(w: string, notes: Record<string, string>) {
	const { app, vault } = makeApp();
	await newWorld(vault, w);
	const files: Record<string, TFile> = {};
	for (const [rel, text] of Object.entries(notes)) files[rel] = (await vault.seed(`${elementsOf(w)}/${rel}`, text)) as unknown as TFile;
	return { app: app as unknown as App, vault, files };
}
const narrativesOf = async (app: App, file: TFile) => {
	const read = await readElement(app, file);
	return { ids: read?.fields.narratives, unresolved: read?.unresolvedLinks };
};

test("★ a note an older plugin wrote, plain links and all, reads as it did", async () => {
	const { app, files } = await vaultOf("W", { ...PLACES, "Relation/Way up.md": holder('locations:\n  - "[[Floor 2]]"\nnarratives:\n  - "[[Floor 2]]"\n') });
	const read = await readElement(app, files["Relation/Way up.md"]);
	assert.deepEqual([read?.fields.locations, read?.fields.narratives], [[LOC], [NAR]]);
});

test("★ a path whose world or type folder was renamed outside Obsidian names no note: the field is left out and named", async () => {
	for (const old of ["OnlyWorlds/Worlds/Old name/Elements/Narrative/Floor 2", "OnlyWorlds/Worlds/W/Elements/Narrative (12)/Floor 2"]) {
		const { app, files } = await vaultOf("W", { ...PLACES, "Relation/Way up.md": holder(`narratives:\n  - "[[${old}|Floor 2]]"\n`) });
		assert.deepEqual(await narrativesOf(app, files["Relation/Way up.md"]), { ids: undefined, unresolved: [old] }, old);
	}
});

test("★ a path to a note of another type is refused, not guessed; the end of a path, which no writer here makes, reads as it always did", async () => {
	const { app, vault, files } = await vaultOf("Long name", {
		...PLACES,
		"Relation/Way up.md": holder('narratives:\n  - "[[Elements/Narrative/Floor 2|Floor 2]]"\n'),
		"Relation/Wrong.md": holder(`narratives:\n  - "${pathLink("Long name", "Location")}"\n`).replace(REL, PLOT),
	});
	await vault.seed(`${elementsOf("B")}/Narrative/Floor 2.md`, `---\nname: Floor 2\nid: ${id("0bbb")}\n---\n`);
	assert.deepEqual((await narrativesOf(app, files["Relation/Way up.md"])).ids, [id("0bbb")], "Obsidian's own answer: the world of the shorter name");
	const wrong = await narrativesOf(app, files["Relation/Wrong.md"]);
	assert.equal(wrong.ids, undefined);
	assert.deepEqual(wrong.unresolved, [`${elementsOf("Long name")}/Location/Floor 2`]);
});

test("a path that climbs out of the world reads no element", async () => {
	const { app, vault, files } = await vaultOf("W", { ...PLACES, "Relation/Way up.md": holder('narratives:\n  - "[[../../../../../Secret/Narrative/Key|Floor 2]]"\n') });
	await vault.seed("Secret/Narrative/Key.md", `---\nname: Key\nid: ${id("0ccc")}\n---\n`);
	const read = await narrativesOf(app, files["Relation/Way up.md"]);
	assert.equal(read.ids, undefined);
	assert.equal(read.unresolved?.length, 1);
});

// --- a save, and what the next pull takes for an edit --------------------------------------------------------------------

const whole = (over: Record<string, unknown>) => ({ ...Object.fromEntries(Object.keys(getCategorySchema("relation") ?? {}).map((k) => [k, getCategorySchema("relation")?.[k].type === "text" ? "" : null])), id: REL, name: "Way up", ...over });
async function saved(fields: string, world: Record<string, unknown>) {
	// The note as a pull writes it, but for the links under test.
	const sections = Object.entries(getCategorySchema("relation") ?? {}).filter(([k, d]) => d.type === "text" && !["name", "id", "supertype", "subtype", "image_url", "description"].includes(k));
	const label = (k: string) => k.split("_").map((w) => w[0].toUpperCase() + w.slice(1)).join(" ");
	const note = `---\nname: Way up\nid: ${REL}\n${fields}change_seq: 5\n---\n\n### Description\n\nUp.\n${sections.map(([k]) => `\n### ${label(k)}\n\n\n`).join("")}`;
	const r = await harnessSave({
		notes: { ...PLACES, "Relation/Way up.md": note, "~/.ow-seq.json": JSON.stringify({ [REL]: 5 }) },
		save: "Relation/Way up.md",
		server: { [REL]: whole({ description: "Up.", ...world, change_seq: 5 }), [LOC]: { name: "Floor 2" }, [NAR]: { name: "Floor 2" } },
		answer: { [REL]: whole({ description: "Up.", ...world, change_seq: 6 }) },
	});
	const text = r.vault.contentAt("OnlyWorlds/Worlds/W/Elements/Relation/Way up.md") ?? "";
	const mark = (JSON.parse(r.vault.dotfiles.get(SEQ_FILE) ?? "{}") as Record<string, number>)[markKey(REL)];
	return { sent: r.sent, text, marked: mark === noteMark(text), said: r.notices.join(" | ") + text };
}

test("★ a save of a note with nothing changed sends nothing and marks it, in either spelling of its links", async () => {
	for (const link of [pathLink("W", "Narrative"), "[[Floor 2]]", "[[Floor 2|Floor 2]]"]) {
		const r = await saved(`narratives:\n  - "${link}"\n`, { narratives: [NAR] });
		assert.equal(r.sent.length, 0, link + JSON.stringify(r.sent));
		assert.equal(r.marked, true, `${link}: the next pull would keep a copy of an unedited note. ${r.said}`);
	}
});

test("★ a label of the person's own is an edit no world holds: the note gets no mark", async () => {
	const r = await saved('narratives:\n  - "[[Floor 2|the second floor]]"\n', { narratives: [NAR] });
	assert.equal(r.marked, false, r.said);
});

test("★ a link that names the other element of that name is an edit, never a spelling", async () => {
	// A tool's key takes any type: the note names the Location, the world still answers the Narrative.
	const r = await saved(`x_seen: "${pathLink("W", "Location")}"\n`, { x_seen: NAR });
	assert.equal(r.marked, false, r.said);
});

// --- the other writers ------------------------------------------------------------------------------------------------------

test("★ Import folder: link fields open the right note and export their ids; prose keeps the bare name, with no path of this vault", async () => {
	const { app, vault } = makeApp();
	const story = `From [Floor 2](ow://location/${LOC}) to [Floor 2](ow://narrative/${NAR}), [ the end ](ow://narrative/${NAR}).`;
	await vault.seed("in/t/world.json", JSON.stringify({ id: id("0eee"), name: "Tower" }));
	for (const [type, list] of Object.entries(TOWER)) {
		for (const el of list) {
			const file = `in/t/elements/${type.toLowerCase()}/${el.name.toLowerCase().replace(/ /g, "-")}--${el.id.slice(-8)}.json`;
			await vault.seed(file, JSON.stringify({ type: type.toLowerCase(), ...el, ...(el.id === ANA ? { description: story } : {}) }));
		}
	}
	const a = app as unknown as App;
	await (new ImportFolderCommand(a) as unknown as { importFolder(d: string): Promise<void> }).importFolder("in/t");
	assert.deepEqual(opened(a, vault, "Tower"), RIGHT);
	const ana = vault.contentAt(`${elementsOf("Tower")}/Character/Ana.md`)!;
	assert.ok(ana.includes("From [[Floor 2]] to [[Floor 2]], [[Floor 2| the end ]]."), ana);
	const plan = await (new ExportFolderCommand(a) as unknown as { planFiles(w: string, i: string): Promise<{ files: { rel: string; content: string }[] }> }).planFiles("Tower", id("0eee"));
	const out = plan.files.filter((f) => f.rel !== "world.json").map((f) => JSON.parse(f.content) as Record<string, unknown>);
	assert.equal(out.find((e) => e.id === PIN)?.element_id, NAR);
	assert.deepEqual(out.find((e) => e.id === PLOT)?.locations, [LOC]);
});

test("★ the folder export reads a path and label in prose, and keeps the label", async () => {
	const said = `See [[${elementsOf("W")}/Narrative/Floor 2|the climb]].`;
	const { app } = await vaultOf("W", { ...PLACES, "Relation/Way up.md": holder("").replace("Up.", said) });
	const plan = await (new ExportFolderCommand(app) as unknown as { planFiles(w: string, i: string): Promise<{ files: { rel: string; content: string }[] }> }).planFiles("W", id("0eee"));
	const up = plan.files.find((f) => f.rel.includes("/relation/"))!;
	assert.match((JSON.parse(up.content) as { description: string }).description, new RegExp(`^See \\[the climb\\]\\(ow://narrative/${NAR}\\)\\.`));
});

test("a hidden element Paste world does not write takes no file name from its twin", async () => {
	const { app, vault } = makeApp();
	await newWorld(vault, "W");
	const host = { settings: { hiddenOnServer: { w: [LOC] }, leftView: {} } };
	const twins = { Location: [{ id: LOC, name: "Floor 2" }, { id: PLOT, name: "Floor 2" }] };
	await new PasteWorldCommand(app as unknown as App, {} as never, host as never).generateElementNotes(elementsOf("W"), twins, false);
	assert.deepEqual([...vault.files.keys()].filter((p) => p.includes("/Location/")), [`${elementsOf("W")}/Location/Floor 2.md`]);
});

test("★ Paste world: links open the right note, a twin of one type by its own file name too", async () => {
	const { app, vault } = makeApp();
	await newWorld(vault, "W");
	const TWIN = id("0a07");
	const data = { ...TOWER, Location: [...TOWER.Location, { id: TWIN, name: "Floor 2" }], Family: [{ id: id("0a08"), name: "Kin", estates: [TWIN, LOC] }] };
	const a = app as unknown as App;
	await new PasteWorldCommand(a, {} as never).generateElementNotes(elementsOf("W"), data, false);
	const now = opened(a, vault, "W");
	assert.deepEqual(now, { ...RIGHT, Kin: { estates: [TWIN, LOC] } });
	const by = await collected(a, "W");
	assert.deepEqual(by.get(id("0a08"))?.estates, [TWIN, LOC]);
	assert.equal(by.get(PIN)?.element_id, NAR);
});

test("★ Migrate: an old note's link to a note whose file name is shared is written with the path", async () => {
	const { app, vault, files } = await vaultOf("W", {
		"Location/Floor 2.md": element(LOC, "Floor 2"),
		"Narrative/Floor 2.md": element(NAR, "The climb up"), // renamed since: the old note names it by its name
		"Relation/Way up.md": oldNote(REL, "Way up", SPAN("Narratives", "[[The climb up]]", "multi-link-field", "Multi Narrative")),
	});
	__modals.length = 0;
	__notices.length = 0;
	await (new MigrateWorldCommand(app) as unknown as { migrateWorld(w: string): Promise<void> }).migrateWorld("W");
	const text = vault.contentAt(`${elementsOf("W")}/Relation/Way up.md`)!;
	assert.ok(text.includes(`  - "${pathLink("W", "Narrative")}"`), text + __notices.join(" | "));
	assert.deepEqual((await narrativesOf(app, files["Relation/Way up.md"])).ids, [NAR]);
});

test("★ the picker writes as a pull does, and ticks a plain link by the field's type", async () => {
	const { app, vault, files } = await vaultOf("W", { ...PLACES, "Relation/Way up.md": holder("narratives: []\n") });
	const file = files["Relation/Way up.md"];
	(app.workspace as unknown as { getActiveViewOfType: () => null }).getActiveViewOfType = () => null;
	const linker = new NoteLinker(app, {} as never, {} as never) as unknown as {
		writeLink(f: TFile, c: unknown, change: unknown): Promise<void>;
		currentLinkedIds(f: TFile, c: unknown): Set<string>;
	};
	const field = { key: "narratives", label: "Narratives", multi: true, target: "narrative", count: 0 };
	await linker.writeLink(file, field, { added: [{ id: NAR, name: "Floor 2", file: "Floor 2", path: `${elementsOf("W")}/Narrative/Floor 2.md` }], removed: [] });
	const text = vault.contentAt(file.path)!;
	assert.ok(text.includes(`  - "${pathLink("W", "Narrative")}"`), text);
	assert.deepEqual([...linker.currentLinkedIds(file, field)], [NAR]);
	await vault.modify(file as never, holder('narratives:\n  - "[[Floor 2]]"\n'));
	assert.deepEqual([...linker.currentLinkedIds(file, field)], [NAR], "an older plugin's plain link, which Obsidian alone reads as the Location");
});

test("the relationships canvas draws a path link to its note", async () => {
	const { app } = await downloaded();
	const file = app.vault.getAbstractFileByPath(`${elementsOf("W")}/Relation/Way up.md`) as TFile;
	const graph = await gatherRelationshipGraph(app, file, { incoming: false });
	const to = graph?.outgoing.filter((l) => l.field === "narratives").map((l) => (l.to.kind === "file" ? l.to.id : l.to.text));
	assert.deepEqual(to, [NAR, PLOT]);
});

test("★ names other people wrote never make a path that leaves the world's folder", async () => {
	const evil = "../../../../Secret";
	const { app, vault } = await downloaded("W", {
		Location: [{ id: LOC, name: evil }],
		Narrative: [{ id: NAR, name: evil }],
		Relation: [{ id: REL, name: "Way up", narratives: [NAR], locations: [LOC] }],
	});
	assert.ok([...vault.files.keys()].every((p) => p.startsWith("OnlyWorlds/")), [...vault.files.keys()].join(", "));
	const text = vault.contentAt(`${elementsOf("W")}/Relation/Way up.md`)!;
	for (const [, link] of text.matchAll(/\[\[([^|\]]+)/g)) assert.ok(!link.split("/").includes("..") && (!link.includes("/") || link.startsWith(`${elementsOf("W")}/`)), link);
	assert.deepEqual((await collected(app, "W")).get(REL)?.narratives, [NAR]);
});

// --- found by a review: each failed before its fix --------------------------------------------------------------------------

const SPAN = (label: string, value: string, cls = "text-field", tip = "Text") => `- <span class="${cls}" data-tooltip="${tip}">${label}</span>: ${value}`;
const oldNote = (n: string, name: string, ...lines: string[]) => ["## Base", SPAN("Id", n), SPAN("Name", name), ...lines, ""].join("\n");
const element = (n: string, name: string, more = "") => `---\nname: ${name}\nid: ${n}\n${more}---\n\n### Description\n\n\n`;

test("★ an old note's link that is an element's whole name, slash and all, is never read as a path: the reader and Migrate agree", async () => {
	const { app, files } = await vaultOf("W", {
		"Narrative/A-B.md": element(NAR, "A/B"),
		"Narrative/A/B.md": element(PLOT, "B"),
		"Relation/Way up.md": oldNote(REL, "Way up", SPAN("Narratives", "[[A/B]]", "multi-link-field", "Multi Narrative")),
	});
	const file = files["Relation/Way up.md"];
	assert.deepEqual((await narrativesOf(app, file)).ids, [NAR], "before Migrate");
	await (new MigrateWorldCommand(app) as unknown as { migrateWorld(w: string): Promise<void> }).migrateWorld("W");
	assert.ok((await app.vault.read(file)).startsWith("---"), "not migrated");
	assert.deepEqual((await narrativesOf(app, file)).ids, [NAR], "after Migrate");
});

test("★ an old note's link is read by name alone, as it always was: a path or a label in it is left out and named", async () => {
	const read = async (link: string) => {
		const { app, files } = await vaultOf("W", { ...PLACES, "Relation/Way up.md": oldNote(REL, "Way up", SPAN("Narratives", `[[${link}]]`, "multi-link-field", "Multi Narrative")) });
		const r = await narrativesOf(app, files["Relation/Way up.md"]);
		return r.ids ?? r.unresolved;
	};
	const at = elementsOf("W");
	for (const link of [`${at}/Narrative/Floor 2|Floor 2`, `${at}/Location/Floor 2|Floor 2`, "Floor 2|the climb", "Narrative/Floor 2"]) assert.deepEqual(await read(link), [link]);
});

test("★ a path to a note that is gone never takes a namesake from another folder: the field is left out and named", async () => {
	for (const [gone, at] of [["Elements/Narrative/Archive/Floor 2", "W"], ["Elements/Narrative/Archive/Floor 2", "Old"], ["Elements/My stories/Floor 2", "Old"], ["Narrative/Floor 2", "Old"], ["Elements/Location/Floor 2", "Old"]]) {
		const link = `OnlyWorlds/Worlds/${at}/${gone}`;
		const { app, files } = await vaultOf("W", { ...PLACES, "Relation/Way up.md": holder(`narratives:\n  - "[[${link}|Floor 2]]"\n`) });
		assert.deepEqual(await narrativesOf(app, files["Relation/Way up.md"]), { ids: undefined, unresolved: [link] }, link);
	}
});

test("★ a path into a world that is still in the vault is no renamed world's: nothing of this one answers for it", async () => {
	const link = `${elementsOf("B")}/Narrative/Floor 2`;
	const { app, vault, files } = await vaultOf("W", { ...PLACES, "Relation/Way up.md": holder(`narratives:\n  - "[[${link}|Floor 2]]"\n`) });
	await newWorld(vault, "B");
	assert.deepEqual(await narrativesOf(app, files["Relation/Way up.md"]), { ids: undefined, unresolved: [link] });
});

test("★ a tool's key, a Pin's target and the Depends on lines hold the bare name, as they always did", async () => {
	const { vault } = await downloaded();
	const ana = vault.contentAt(`${elementsOf("W")}/Character/Ana.md`)!;
	assert.match(ana, /^x_first_seen: "\[\[Floor 2\]\]"$/m, ana);
	assert.match(ana, /^x_spine_depends_on:\n {2}- "\[\[Floor 2\]\]"\n {2}- "\[\[Floor 2\]\]"$/m, ana);
	assert.ok(ana.endsWith("### Depends on\n\n- [[Floor 2]]\n- [[Floor 2]]\n\n"), ana);
	assert.match(vault.contentAt(`${elementsOf("W")}/Pin/Pin.md`)!, /^element_id: "\[\[Floor 2\]\]"$/m);
});

test("★ a changed line under Depends on, or a changed tool's key, is an edit: no spelling of it passes", async () => {
	const { app, vault, files } = await vaultOf("W", { ...PLACES, "Relation/Way up.md": holder("") });
	const at = (type: string) => pathLink("W", type);
	const depends = (l: string) => holder(`x_spine_depends_on:\n  - ${NAR}\n`) + `\n### Depends on\n\n- ${l}\n`;
	const seen = (l: string) => holder(`x_seen: "${l}"\n`);
	void vault;
	for (const note of [depends, seen]) {
		assert.equal(await sameButForLinkSpelling(app, files["Relation/Way up.md"], note(at("Narrative")), note(at("Location"))), false);
		assert.equal(await sameButForLinkSpelling(app, files["Relation/Way up.md"], note("[[Floor 2]]"), note(at("Narrative"))), false);
		// A name one note holds, which the reader can answer: the line is still compared as it stands.
		assert.equal(await sameButForLinkSpelling(app, files["Relation/Way up.md"], note("[[Way up]]"), note("[[Way up|Way up]]")), false);
	}
	const field = (l: string) => holder(`narratives:\n  - "${l}"\n`);
	assert.equal(await sameButForLinkSpelling(app, files["Relation/Way up.md"], field("[[Floor 2]]"), field(at("Narrative"))), true, "the control: a typed field's two spellings");
});

test("★ a second Download in a world whose folder has brackets doubles no line", async () => {
	const { vault, dl } = await downloaded("W [1]");
	const before = texts(vault);
	await dl.generateElementNotes(elementsOf("W [1]"), TOWER, false);
	assert.deepEqual(texts(vault), before);
	assert.equal(before[`${elementsOf("W [1]")}/Character/Ana.md`].match(/^- \[\[/gm)?.length, 2);
});

test("★ the label is the note's file name, never the element's name, in every writer", async () => {
	// `Act: One` cannot be a file name: its notes are `Act- One.md`, one a type, and the second Narrative `Act- One (1).md`.
	const TWIN = id("0a07");
	const LOC2 = id("0a09");
	const name = "Act: One";
	const data = { Location: [{ id: LOC, name }, { id: LOC2, name }], Narrative: [{ id: NAR, name }, { id: TWIN, name }], Relation: [{ id: REL, name: "Way up", narratives: [NAR, TWIN] }] };
	const want = (w: string) => ["Act- One", "Act- One (1)"].map((n) => `  - "${pathLink(w, "Narrative", n)}"`).join("\n");
	const relation = (vault: MockVault, w: string) => vault.contentAt(`${elementsOf(w)}/Relation/Way up.md`)!;
	const d = await downloaded("W", data);
	assert.ok(relation(d.vault, "W").includes(want("W")), relation(d.vault, "W"));

	const p = makeApp();
	await newWorld(p.vault, "W");
	await new PasteWorldCommand(p.app as unknown as App, {} as never).generateElementNotes(elementsOf("W"), data, false);
	assert.ok(relation(p.vault, "W").includes(want("W")), relation(p.vault, "W"));

	const i = makeApp();
	await i.vault.seed("in/t/world.json", JSON.stringify({ id: id("0eee"), name: "Tower" }));
	for (const [type, list] of Object.entries(data)) for (const el of list) await i.vault.seed(`in/t/elements/${type.toLowerCase()}/${el.id}.json`, JSON.stringify({ type: type.toLowerCase(), ...el }));
	await (new ImportFolderCommand(i.app as unknown as App) as unknown as { importFolder(x: string): Promise<void> }).importFolder("in/t");
	assert.ok(relation(i.vault, "Tower").includes(want("Tower")), relation(i.vault, "Tower"));

	const act = (n: string) => element(n, `"${name}"`);
	const m = await vaultOf("W", {
		"Location/Act- One.md": act(LOC),
		"Narrative/Act- One.md": act(NAR),
		"Relation/Way up.md": oldNote(REL, "Way up", SPAN("Narratives", "[[Act- One]]", "multi-link-field", "Multi Narrative")),
		"Relation/Picked.md": element(PLOT, "Picked", "narratives: []\n"),
	});
	(m.app.workspace as unknown as { getActiveViewOfType: () => null }).getActiveViewOfType = () => null;
	const linker = new NoteLinker(m.app, {} as never, {} as never) as unknown as { writeLink(f: TFile, c: unknown, change: unknown): Promise<void> };
	const row = { id: NAR, name, file: "Act- One", path: `${elementsOf("W")}/Narrative/Act- One.md` };
	await linker.writeLink(m.files["Relation/Picked.md"], { key: "narratives", label: "Narratives", multi: true, target: "narrative", count: 0 }, { added: [row], removed: [] });
	const picked = m.vault.contentAt(`${elementsOf("W")}/Relation/Picked.md`)!;
	assert.ok(picked.includes(`  - "${pathLink("W", "Narrative", "Act- One")}"`), picked);
});

test("★ a deleted note's path never takes the namesake in the type's other folder", async () => {
	const gone = `${elementsOf("W")}/Narrative (2)/Floor 2`;
	const { app, files } = await vaultOf("W", {
		...PLACES,
		"Narrative (2)/Other.md": element(PLOT, "Other"),
		"Relation/Way up.md": holder(`narratives:\n  - "[[${gone}|Floor 2]]"\n`),
	});
	assert.deepEqual(await narrativesOf(app, files["Relation/Way up.md"]), { ids: undefined, unresolved: [gone] });
});

test("★ a path into a world this vault does not hold names nothing here", async () => {
	const link = `${elementsOf("B")}/Narrative/Floor 2`;
	const { app, files } = await vaultOf("W", { ...PLACES, "Relation/Way up.md": holder(`narratives:\n  - "[[${link}|Floor 2]]"\n`) });
	assert.deepEqual(await narrativesOf(app, files["Relation/Way up.md"]), { ids: undefined, unresolved: [link] });
});

test("★ the picker never writes a bare name that opens another note: where the path cannot be a path link, Obsidian's own text, as before", async () => {
	const B2 = id("0b02");
	const { app, vault, files } = await vaultOf("W", { ...PLACES, "Narrative/Archive #1/Floor 2.md": element(B2, "Floor 2"), "Relation/Way up.md": holder("narratives: []\n") });
	(app.workspace as unknown as { getActiveViewOfType: () => null }).getActiveViewOfType = () => null;
	(app.metadataCache as unknown as { fileToLinktext: (f: TFile) => string }).fileToLinktext = (f) => f.path.replace(/\.md$/, ""); // Obsidian's text for a name that is not unique
	const file = files["Relation/Way up.md"];
	const at = `${elementsOf("W")}/Narrative/Archive #1/Floor 2`;
	const linker = new NoteLinker(app, {} as never, {} as never) as unknown as { writeLink(f: TFile, c: unknown, change: unknown): Promise<void> };
	await linker.writeLink(file, { key: "narratives", label: "Narratives", multi: true, target: "narrative", count: 0 }, { added: [{ id: B2, name: "Floor 2", file: "Floor 2", path: `${at}.md` }], removed: [] });
	assert.ok(vault.contentAt(file.path)!.includes(`  - "[[${at}]]"`), vault.contentAt(file.path));
	assert.deepEqual((await narrativesOf(app, file)).ids, [B2]);
});

test("★ where a world's folder cannot stand in a link, every writer writes what it always wrote", async () => {
	const w = "W #1";
	const plain = /^narratives:\n {2}- "\[\[Floor 2\]\]"\n {2}- "\[\[The climb\]\]"$/m;
	const at = `${elementsOf(w)}/Relation/Way up.md`;
	const d = await downloaded(w);
	assert.match(d.vault.contentAt(at)!, plain);
	const p = makeApp();
	await newWorld(p.vault, w);
	const HID = id("0a0a");
	const data = { ...TOWER, Narrative: [...TOWER.Narrative, { id: HID, name: "Kept back" }], Relation: [{ ...TOWER.Relation[0], narratives: [NAR, PLOT, HID] }] };
	const host = { settings: { hiddenOnServer: { w: [HID] }, leftView: {} } };
	await new PasteWorldCommand(p.app as unknown as App, {} as never, host as never).generateElementNotes(elementsOf(w), data, false);
	assert.match(p.vault.contentAt(at)!, /^narratives:\n {2}- "\[\[Floor 2\]\]"\n {2}- "\[\[The climb\]\]"\n {2}- "\[\[Kept back\]\]"$/m, "an element Paste writes no note for keeps its name too");
	const m = await vaultOf(w, { ...PLACES, "Relation/Way up.md": oldNote(REL, "Way up", SPAN("Narratives", "[[Floor 2]]", "multi-link-field", "Multi Narrative")) });
	await (new MigrateWorldCommand(m.app) as unknown as { migrateWorld(x: string): Promise<void> }).migrateWorld(w);
	const migrated = m.vault.contentAt(at)!;
	assert.ok(!migrated.startsWith("---") || migrated.includes(`  - ${NAR}\n`), migrated);
});

test("★ Paste world names a twin by its own file name, but not where its path cannot stand in a link: there it writes what it always wrote", async () => {
	const TWIN = id("0a07");
	const data = { Location: [{ id: LOC, name: "Gela" }, { id: TWIN, name: "Gela" }], Family: [{ id: id("0a08"), name: "Kin", estates: [TWIN] }] };
	for (const [w, name] of [["W", "Gela (1)"], ["W #1", "Gela"]]) {
		const { app, vault } = makeApp();
		await newWorld(vault, w);
		await new PasteWorldCommand(app as unknown as App, {} as never).generateElementNotes(elementsOf(w), data, false);
		const kin = vault.contentAt(`${elementsOf(w)}/Family/Kin.md`)!;
		assert.ok(kin.includes(`  - "[[${name}]]"`), kin);
	}
});

test("★ Paste world never writes a file name the reader takes for another: `Bridge.md.md` keeps the element's name, as before", async () => {
	const { app, vault } = await vaultOf("W", { "Location/Bridge.md.md": element(LOC, "Old Bridge"), "Location/Bridge.md": element(id("0b02"), "Bridge") });
	const data = { Location: [{ id: LOC, name: "Old Bridge" }], Family: [{ id: id("0a08"), name: "Kin", estates: [LOC] }] };
	await new PasteWorldCommand(app, {} as never).generateElementNotes(elementsOf("W"), data, false);
	const kin = vault.contentAt(`${elementsOf("W")}/Family/Kin.md`)!;
	assert.ok(kin.includes('  - "[[Old Bridge]]"'), kin);
});

test("★ a field with one link no path can name is written whole as before: mending its other links would send that one's wrong id", async () => {
	const B = id("0b02");
	// On disk the first is a renamed file, so its old text names nothing and a save leaves the field out; `Bridge.md` reads as the note Bridge.
	const { app, vault } = await vaultOf("W", { "Location/Old mill.md": element(LOC, "Mill"), "Location/Bridge.md": element(id("0b03"), "Bridge") });
	const data = { Location: [{ id: LOC, name: "Mill" }, { id: B, name: "Bridge.md" }], Family: [{ id: id("0a08"), name: "Kin", estates: [LOC, B] }] };
	await new PasteWorldCommand(app, {} as never).generateElementNotes(elementsOf("W"), data, false);
	const kin = `${elementsOf("W")}/Family/Kin.md`;
	assert.ok(vault.contentAt(kin)!.includes('  - "[[Mill]]"\n  - "[[Bridge.md]]"\n'), vault.contentAt(kin));
	const read = await readElement(app, app.vault.getAbstractFileByPath(kin) as TFile);
	assert.equal(read?.fields.estates, undefined);
});

test("★ over odd file names, a link this rule writes reads back as its own note, or the rule leaves the link to the old text", async () => {
	const LEAVES = ["Floor 2", "floor 2", "Floor 2.md", "Floor 2.MD", "Floor 2 ", " Floor 2", "\u00a0Floor 2", "Floor 2\u3000", "map.png", "map", "v1.2", "St. Mary", "A, B", "A, B]", "[A", "A]", "A]]", "a|b", "a#b", "a^b", "a%20b", "İx", "Straße", "e\u0301", "é", "x\u2028y", "x\u0085y", "it's", 'say "x"', "- [ ] x", "..", ".", "..."];
	let seed = 99;
	const below = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
	const seen = { path: 0, bare: 0, left: 0 };
	for (let v = 0; v < 500; v++) {
		const { app, vault } = makeApp();
		const at = new Map<string, string>();
		const near = below(LEAVES.length);
		for (let i = 0; i < 7; i++) {
			const leaf = LEAVES[i < 4 ? (near + below(4)) % LEAVES.length : below(LEAVES.length)];
			const path = `${elementsOf("W")}/${["Location", "Narrative", "Narrative/Part"][below(3)]}/${leaf}.md`.normalize("NFC"); // as the vault holds it
			if (at.has(path)) continue;
			at.set(path, id(`2${String(i).padStart(3, "0")}`));
			await vault.seed(path, element(at.get(path)!, "x"));
		}
		if (below(2)) await vault.seed("Pictures/map.png", "a picture");
		const source = `${elementsOf("W")}/Relation/Way up.md`;
		const file = (await vault.seed(source, holder(""))) as unknown as TFile;
		const a = app as unknown as App;
		const named = await elementNotesNamed(a);
		for (const [path, want] of at) {
			const text = linkTargetFor(path, source, named(noteNameOf(path)));
			if (text === null) { seen.left++; continue; }
			const field = path.includes("/Location/") ? "locations" : "narratives";
			await vault.modify(file as never, joinNote(serializeFrontmatter({ name: "Way up", id: REL, [field]: [toFieldLink(text)] }), "\n"));
			const read = (await readElement(a, file))?.fields[field];
			// A bare name two notes of the type hold is the old text, whatever it reads as; a path is this rule's own, and must be right.
			if (text.includes("/")) assert.deepEqual(read, [want], `${JSON.stringify(text)} in ${JSON.stringify([...at.keys()])}`);
			else if (Array.isArray(read)) assert.deepEqual(read, [want], `bare ${JSON.stringify(text)} in ${JSON.stringify([...at.keys()])}`);
			seen[text.includes("/") ? "path" : "bare"]++;
		}
	}
	assert.ok(seen.path > 200 && seen.bare > 200 && seen.left > 200, JSON.stringify(seen));
});

test("★ the plugin renames nothing behind Obsidian's back: every rename goes through fileManager.renameFile, which updates links", () => {
	const calls: string[] = [];
	const walk = (dir: string): void => {
		for (const e of readdirSync(dir, { withFileTypes: true })) {
			if (e.isDirectory()) walk(`${dir}/${e.name}`);
			else if (e.name.endsWith(".ts")) for (const [call] of readFileSync(`${dir}/${e.name}`, "utf8").matchAll(/[\w.]+\.(?:rename|renameFile)\(|adapter\s*\.(?:rename|copy)\(|vault\s*\.copy\(/g)) calls.push(`${e.name}: ${call}`);
		}
	};
	for (const dir of ["Commands", "Listeners", "Modals", "Scripts", "account", "auth", "settings", "sync", "vault"]) walk(dir);
	assert.ok(calls.length >= 6, calls.join("\n"));
	assert.deepEqual(calls.filter((c) => !c.endsWith("fileManager.renameFile(")), []);
});

// --- no link a note could already hold reads as another element --------------------------------------------------------------

/** The reader of 3.36.2 (`buildWikilinkResolver`), kept here as it was, with the metadata cache warm: what every link meant before. */
function readerOf3362(app: App, source: string, world: string): (name: string, target: string) => string | null | typeof AMBIGUOUS_LINK {
	const fmOf = (f: TFile) => app.metadataCache.getFileCache(f)?.frontmatter as Record<string, unknown> | undefined;
	const typeOf = (f: TFile) => elementNoteType(f.path, fmOf(f))?.category.toLowerCase() ?? null;
	const idOf = (f: TFile) => (typeof fmOf(f)?.id === "string" ? String(fmOf(f)!.id) : null);
	const obsidian = (name: string, target: string) => {
		const dest = app.metadataCache.getFirstLinkpathDest(name, source);
		if (!dest || (target === "any" ? typeOf(dest) === null : typeOf(dest) !== target)) return null;
		return idOf(dest);
	};
	return (name, target) => {
		if (name.includes("/")) return obsidian(name, target);
		const leaf = name.replace(/\.md$/i, "").toLowerCase();
		const matches = app.vault.getMarkdownFiles().filter((f) => f.path.startsWith(`OnlyWorlds/Worlds/${world}/`) && f.basename.toLowerCase() === leaf && typeOf(f) !== null && (target === "any" || typeOf(f) === target));
		if (target === "any" && new Set(matches.map(typeOf)).size > 1) return AMBIGUOUS_LINK;
		return matches.length === 1 ? idOf(matches[0]) : obsidian(name, target);
	};
}

test("★ over generated vaults, every link reads exactly what 3.36.2 read", async () => {
	let seed = 20261222;
	const below = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
	const pick = <T>(xs: readonly T[]): T => xs[below(xs.length)];
	const WORLDS = ["W", "Tower", "A long name"];
	const FOLDERS = ["Elements/Location", "Elements/Narrative", "Elements/Narrative (2)", "Elements/Narrative/Archive", "Elements/Location/A", "Elements/My stories", "Narrative", "Notes"];
	const NAMES = ["Floor 2", "floor 2", "B", "A-B", "Act #2", "Twin (1)"];
	const seen = { same: 0, nothing: 0 };
	for (let v = 0; v < 400; v++) {
		const { app, vault } = makeApp();
		const at = new Map<string, string>();
		for (let i = 0; i < 3 + below(8); i++) {
			const path = `OnlyWorlds/Worlds/${pick(WORLDS.slice(0, 2))}/${pick(FOLDERS)}/${pick(NAMES)}.md`;
			if ([...at.keys()].some((p) => p.toLowerCase() === path.toLowerCase())) continue;
			at.set(path, id(`1${String(i).padStart(3, "0")}`));
			await vault.seed(path, `---\nname: x\nid: ${at.get(path)}\ntype: narrative\n---\n`);
		}
		const a = app as unknown as App;
		const source = "OnlyWorlds/Worlds/W/Elements/Relation/Way up.md";
		const now = buildWikilinkResolver(a, source);
		const before = readerOf3362(a, source, "W");
		const links = [...at.keys()].flatMap((p) => {
			const whole = p.slice(0, -3);
			const parts = whole.split("/");
			return [parts[parts.length - 1], whole, `${whole}.md`, `/${whole}`, parts.slice(3).join("/"), parts.slice(-2).join("/"), `../${parts.slice(4).join("/")}`, `../../../${parts.slice(2).join("/")}`, whole.toUpperCase()];
		});
		for (let i = 0; i < 12; i++) links.push(`OnlyWorlds/Worlds/${pick(WORLDS)}/${pick(FOLDERS)}/${pick(NAMES)}`, `${pick(FOLDERS)}/${pick(NAMES)}`, "A/B");
		for (const link of links) {
			for (const target of ["narrative", "location", "any"]) {
				const was = before(link, target);
				const is = now(link, target);
				assert.equal(is, was, `${link} as ${target}, in ${[...at.keys()].join(", ")}`);
				seen[was === null ? "nothing" : "same"]++;
			}
		}
	}
	assert.ok(seen.same > 1000 && seen.nothing > 1000, JSON.stringify(seen));
});
