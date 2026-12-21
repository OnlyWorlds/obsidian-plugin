import { App, Modal, Notice, Platform, Setting, TFile, normalizePath } from "obsidian";
import { elementNotesNamed, ownFrontmatterId, pickNoteForId, writeElement } from "../vault/element-file";
import { noteNameOf, type LinkPlan } from "../vault/same-name-links";
import { mayBeElementNote } from "../vault/category-folder";
import { recordHeldLinks } from "../vault/held-links";
import { isKnownOfElement } from "../sync/known-of";
import { bodyFieldForCategory, getCategorySchema, normalizeCategory } from "../vault/element-transform";
import { sanitizeFileName } from "../Scripts/WorldService";
import { readWorldIdMarker, writeWorldIdMarker } from "../vault/world-id-marker";
import { readFolderSidecar, writeFolderSidecar } from "../vault/folder-sidecar";
import { renderWorldMd, worldJsonToKeep } from "../vault/world-json";
import { safeWorldFolderName } from "../vault/world-name";
import { readRecordsTree, worldRecordsRoot, writeRecordFiles } from "../vault/records-store";
import { isOsJunkPath, RECORDS_DIR, type RecordFile } from "../vault/records";
import { readWorldFileParts, worldFileRefusal } from "../vault/world-file-import";
import { applyMobileModal } from "../Modals/mobile";
import {
	parseFolderElementBody,
	typeFromFolderPath,
	owMentionsToWikilinks,
	isUuid,
	textTooDeep,
	type ElementRef,
} from "../vault/folder-format";

/** A note in the target world's folder that holds an id, the id, and whether it was read from the disk (else the metadata cache). */
type HeldNote = { file: TFile; id: string; onDisk: boolean };

/** A picked world file this large (compressed) gets a notice while it unpacks. */
export const READING_NOTICE_BYTES = 8 * 1024 * 1024;
/** How many stray files under elements/ and spatial/ the report's left-out line names before it counts the rest. */
export const LEFT_OUT_NAMED = 8;

/**
 * The left-out line's names: every folder and root file by name (there are few, and a `media/` is what a person
 * looks for), then the stray files under elements/ and spatial/, the first few by path and the rest counted.
 */
export function leftOutNames(leftOut: string[]): string[] {
	const inRead = (p: string) => p.startsWith("elements/") || p.startsWith("spatial/");
	const strays = leftOut.filter(inRead);
	const named = strays.length > LEFT_OUT_NAMED + 1 ? [...strays.slice(0, LEFT_OUT_NAMED), `${strays.length - LEFT_OUT_NAMED} more under elements/ or spatial/`] : strays;
	return [...leftOut.filter((p) => !inRead(p)), ...named];
}

/**
 * Where an import reads a world from: a folder in the vault, or a world file's entries (`.owworld`). Both are read
 * by one import, so a world arrives the same way from either.
 */
interface ImportSource {
	/** How the report names one of its files (`rel` is relative to the world's folder). */
	where(rel: string): string;
	/** world.json's text; null when there is none. */
	worldJson(): Promise<string | null>;
	/** The element files under elements/ and the legacy spatial/. */
	elements(): { rel: string; read: () => Promise<string> }[];
	/** Whether it has a records/. */
	hasRecords(): Promise<boolean>;
	/** records/ byte for byte, and the names of entries left out as links to other places on the disk. Throws a cause. */
	records(): Promise<{ files: RecordFile[]; links: string[] }>;
	/** What the source held that the import does not read (a world file's media/, a tool's dot-folder), for the report. */
	leftOut: string[];
}

/**
 * Import OnlyWorlds folder (S9 Phase C / Rail 2).
 *
 * Reads a conformant OnlyWorlds folder the user has placed anywhere INSIDE the
 * vault (R2 — folder picker over any folder containing a world.json), and mints
 * frontmatter element notes through Phase B's writeElement. Deterministic inverse
 * of export: same ids, same field vocabulary, ow:// -> [[wikilink]] (R3),
 * extension fields verbatim (R4 — carried by writeElement/the transform).
 *
 * Safety (R5):
 *   - NEVER overwrites an existing note silently. If an element id already exists
 *     in the target world's notes, skip + count it.
 *   - Creates a NEW world folder under OnlyWorlds/Worlds/<world name> if absent.
 *   - If a world of that name exists but with a DIFFERENT world id, ABORT with a
 *     clear message (never merge two worlds). The target world's id is recorded
 *     in a `.ow-world-id` marker note on first import so the check is stable.
 *
 * World fields (spec §4.1 no-drop): a world new to this
 * vault gets a World.md showing its description, time settings and units, and
 * the world.json itself (minus `api`) is kept in the folder sidecar so the
 * export writes every key back. An existing World.md or sidecar is never
 * overwritten.
 *
 * Records (spec §4.5): the folder's `records/` is copied
 * whole into the world's folder, byte for byte (importRecords), and the
 * folder export writes it back from there.
 */
/**
 * An element file of an OnlyWorlds folder: `.json` under `<dir>/elements/` or the legacy `<dir>/spatial/` (spec §4: a reader
 * SHOULD accept both). Obsidian lowercases the extension, so `M.JSON` reports `json`: the name decides (the share rulings).
 * The one predicate the picker and importFolder both ask, so a folder the picker offers is one the import can read.
 * A path under the folder with a segment named `__MACOSX`, `.DS_Store` or `Thumbs.db` is an operating system's, never an
 * element (spec §4.7 OW-4), as the world-file door's reader has it.
 */
export function isFolderElementFile(f: { extension: string; name: string; path: string }, dir: string): boolean {
	return (
		f.extension === "json" &&
		f.name.endsWith(".json") &&
		(f.path.startsWith(`${dir}/elements/`) || f.path.startsWith(`${dir}/spatial/`)) &&
		!isOsJunkPath(f.path.slice(dir.length + 1))
	);
}

export class ImportFolderCommand {
	private app: App;
	private markSelfWrite: (path: string) => void;

	constructor(app: App, markSelfWrite: (path: string) => void = () => {}) {
		this.app = app;
		this.markSelfWrite = markSelfWrite;
	}

	async execute(): Promise<void> {
		const candidates = await this.findWorldFolders();
		if (candidates.length === 0) {
			new Notice(
				"No OnlyWorlds folder found in this vault. Place a folder containing a " +
					"world.json anywhere in the vault, then run this again.",
				10000
			);
			return;
		}
		new FolderPickModal(this.app, candidates, (dir) => void this.importFolder(dir)).open();
	}

	/**
	 * Any vault folder directly containing a world.json is an import candidate,
	 * except one inside a world's `records/` (a folder's, or a world's in the
	 * vault): a producer's own `world.json` there is its data (spec §4.7 OW-5,
	 * §4.5 rule 6a), never a second world. A folder that holds `.ow-world-id` is a
	 * world this vault already carries (a pulled or an imported one): its own
	 * world.json (written when a pull changed the world) is not an offer to import
	 * it again, unless element JSON sits under its elements/ or spatial/.
	 */
	private async findWorldFolders(): Promise<string[]> {
		const dirs = new Set<string>();
		for (const f of this.app.vault.getFiles()) {
			if (f.name.toLowerCase() === "world.json") {
				const dir = f.parent?.path ?? "";
				// Don't offer our own export root's parent by mistake — the export
				// subfolders themselves are valid, only the bare filename matters.
				dirs.add(dir);
			}
		}
		const inRecords = (dir: string): boolean => {
			const segs = dir.split("/");
			for (let i = 0; i < segs.length; i++) {
				if (segs[i] !== RECORDS_DIR) continue;
				const owner = segs.slice(0, i).join("/");
				if (dirs.has(owner) || /^OnlyWorlds\/Worlds\/[^/]+$/.test(owner)) return true;
			}
			return false;
		};
		const out: string[] = [];
		const files = this.app.vault.getFiles(); // once, for every held folder below
		for (const d of [...dirs].filter((d) => !inRecords(d)).sort()) {
			// A world this vault holds (its marker is a dotfile: the adapter sees it, the vault index does not) is
			// offered only when the folder carries element JSON to import: a pulled world's own folder holds notes
			// and the world.json a pull wrote, and an export dropped into it still has its elements/.
			if (await this.app.vault.adapter.exists(normalizePath(`${d}/.ow-world-id`)) && !files.some((f) => isFolderElementFile(f, d))) continue;
			out.push(d);
		}
		return out;
	}

	/** The world file command: pick a `.owworld` (in the vault, or anywhere through the system's picker) and import it. */
	async executeWorldFile(): Promise<void> {
		const inVault = this.app.vault.getFiles().filter((f) => f.extension === "owworld").map((f) => f.path).sort();
		new WorldFilePickModal(
			this.app,
			inVault,
			async (path) => {
				const file = this.app.vault.getAbstractFileByPath(path);
				if (!(file instanceof TFile)) {
					new Notice(`Nothing was imported: ${path} is no longer in the vault.`, 10000);
					return;
				}
				await this.readAndImport(file.name, async () => new Uint8Array(await this.app.vault.readBinary(file)));
			},
			async (file) => this.readAndImport(file.name, async () => new Uint8Array(await file.arrayBuffer()))
		).open();
	}

	/** Read a picked file's bytes, then import them; a read that fails (a file a sync service has not downloaded, a phone's provider) says so. */
	async readAndImport(name: string, read: () => Promise<Uint8Array>): Promise<void> {
		let bytes: Uint8Array;
		try {
			bytes = await read();
		} catch (e) {
			new Notice(`Nothing was imported: ${name} could not be read (${e instanceof Error ? e.message : String(e)}).`, 12000);
			return;
		}
		// A large file takes a moment to unpack, on a phone most: say what is happening. The unpack is synchronous, so
		// the notice gets a moment to paint before it starts (a timer, not a frame: a frame waits while the window is
		// hidden), and stays until the import has finished.
		if (bytes.length <= READING_NOTICE_BYTES) return this.importWorldFile(bytes, name);
		const reading = new Notice(`Reading ${name}…`, 0);
		await new Promise<void>((done) => window.setTimeout(done, 50));
		try {
			await this.importWorldFile(bytes, name);
		} finally {
			reading.hide();
		}
	}

	/**
	 * A world file's bytes, read by the SDK's reader (vault/world-file-import.ts) and imported exactly as a folder
	 * is: the same checks, the same notes, records/ the same way. A refused file writes nothing.
	 */
	async importWorldFile(bytes: Uint8Array, label: string): Promise<void> {
		let parts;
		try {
			parts = readWorldFileParts(bytes);
		} catch (e) {
			new Notice(`Nothing was imported: ${worldFileRefusal(e)}.`, 12000);
			return;
		}
		const { worldJson, elements, records, leftOut } = parts;
		await this.importFrom({
			where: (rel) => `${label}: ${rel}`,
			worldJson: async () => worldJson,
			elements: () => elements.map((el) => ({ rel: el.rel, read: async () => el.text })),
			hasRecords: async () => records.length > 0,
			records: async () => ({ files: records, links: [] }),
			leftOut,
		});
	}

	private async importFolder(dir: string): Promise<void> {
		const source = normalizePath(`${dir}/${RECORDS_DIR}`);
		await this.importFrom({
			where: (rel) => `${dir}/${rel}`,
			worldJson: async () => {
				const worldFile = this.app.vault.getAbstractFileByPath(normalizePath(`${dir}/world.json`));
				return worldFile instanceof TFile ? this.app.vault.read(worldFile) : null;
			},
			elements: () =>
				this.app.vault
					.getFiles()
					.filter((f) => isFolderElementFile(f, dir))
					.map((f) => ({ rel: f.path.slice(dir.length + 1), read: () => this.app.vault.read(f) })),
			hasRecords: () => this.app.vault.adapter.exists(source),
			records: async () => {
				const links: string[] = [];
				const files = await readRecordsTree(this.app, source, links);
				return { files, links: links.map((l) => (l === source ? "records/ itself" : l.slice(source.length + 1))) };
			},
			leftOut: [],
		});
	}

	private async importFrom(src: ImportSource): Promise<void> {
		// 1. world.json — identity + name (R1a).
		let worldMeta: Record<string, unknown>;
		try {
			const text = await src.worldJson();
			if (text === null) {
				new Notice("world.json not found in the selected folder.");
				return;
			}
			if (textTooDeep(text)) {
				new Notice("world.json nests more than 200 levels deep, so nothing was imported.", 8000);
				return;
			}
			worldMeta = JSON.parse(text);
		} catch (e) {
			new Notice(`world.json is not valid JSON: ${e instanceof Error ? e.message : String(e)}`);
			return;
		}
		const worldId = worldMeta.id;
		const worldName = typeof worldMeta.name === "string" && worldMeta.name.trim()
			? worldMeta.name.trim()
			: null;
		if (!isUuid(worldId) || !worldName) {
			new Notice("world.json must carry a valid `id` (uuid) and `name`.", 8000);
			return;
		}

		// 2. Target world folder — create if absent; abort on id mismatch (R5).
		// The folder is one safe path segment of the name;
		// the world keeps its real name in World.md and on export.
		const targetWorld = safeWorldFolderName(worldName);
		const existingId = await this.readWorldIdMarker(targetWorld);
		if (existingId && existingId !== worldId) {
			new Notice(
				`A world named "${targetWorld}" already exists with a different id. ` +
					"Import aborted — two different worlds must not be merged.",
				12000
			);
			return;
		}

		// 3. Collect element JSON files under elements/ and the legacy spatial/
		//    (spec §4: a reader SHOULD accept both; identity is the id inside).
		const elementFiles = src.elements();
		if (elementFiles.length === 0) {
			new Notice("No element JSON files found (elements/ or spatial/), so nothing was imported.");
			return;
		}

		// Pass 1 — parse every element, build the id -> ref index for ow:// resolution.
		const parsed: { type: string; payload: Record<string, unknown>; carried: Record<string, unknown>; rel: string; order: string[] }[] = [];
		const idIndex = new Map<string, ElementRef>();
		const failed: { path: string; reason: string }[] = [];
		// spec §4 (v0.3.8) "one id, one file": an id in both layouts is read from
		// its elements/ copy, never the newer local_updated_at; the other copy is
		// listed in the summary. Two copies in one layout:
		// the first by path, so every run reads the same one.
		const slotById = new Map<string, number>();
		const duplicates: { id: string; read: string; ignored: string }[] = [];
		const preferred = (a: string, b: string): boolean => {
			const ae = a.startsWith("elements/");
			const be = b.startsWith("elements/");
			return ae !== be ? ae : a < b;
		};
		for (const file of elementFiles) {
			const rel = file.rel; // relative to the world's folder
			try {
				const text = await file.read();
				if (textTooDeep(text)) {
					failed.push({ path: src.where(rel), reason: "nested more than 200 levels deep, so not read" });
					continue;
				}
				const json = JSON.parse(text) as Record<string, unknown>;
				// Fallback type from the file's place: elements/<type>/file, or a
				// flat elements/<type>_<slug>.json. A declared
				// `type` in the body wins (spec §4).
				const { type, payload, carried } = parseFolderElementBody(json, typeFromFolderPath(rel) ?? "");
				// An unknown type would be filed under a folder named after it
				// (mark 4: `Character_twin-01.json/`), its links left as uuids.
				if (!getCategorySchema(type)) {
					failed.push({
						path: src.where(rel),
						reason: type
							? `unknown element type "${type}"`
							: "no element type: put the file under elements/<type>/ or give it a type",
					});
					continue;
				}
				const id = payload.id;
				const name = payload.name;
				if (!isUuid(id) || typeof name !== "string") {
					failed.push({ path: src.where(rel), reason: "missing valid id or name" });
					continue;
				}
				const slot = slotById.get(id);
				if (slot !== undefined) {
					const other = parsed[slot].rel;
					if (!preferred(rel, other)) {
						duplicates.push({ id, read: other, ignored: rel });
						continue;
					}
					duplicates.push({ id, read: rel, ignored: other });
					parsed[slot] = { type, payload, carried, rel, order: Object.keys(json) };
				} else {
					slotById.set(id, parsed.length);
					parsed.push({ type, payload, carried, rel, order: Object.keys(json) });
				}
				idIndex.set(id, { id, name, type });
			} catch (e) {
				failed.push({ path: src.where(rel), reason: e instanceof Error ? e.message : String(e) });
			}
		}
		if (parsed.length === 0) {
			new Notice("Import aborted — no readable elements.");
			return;
		}

		// Existing element ids in the target world, wherever their notes sit (R5 skip-existing).
		const held = await this.worldElementIds(targetWorld);
		const existingIds = new Set(held.map((n) => n.id));

		// Plan every note's path before writing any, and render link fields as
		// wikilinks from that plan, as Download does. The
		// metadata cache is not consulted: it is cold for notes written moments
		// ago in this run, so links came in as raw uuids (hop 9: 43%).
		const notePaths = await this.planNotePaths(targetWorld, parsed, existingIds, held);
		const idToName = (id: string) => (notePaths.has(id) ? noteNameOf(notePaths.get(id)!) : null);
		const links: LinkPlan = { pathOf: (id) => notePaths.get(id) ?? null, notesNamed: await elementNotesNamed(this.app, notePaths.values()) };
		// The elements' own names, for the `### Depends on` lines (shown where
		// they differ from the note's name).
		const realNames = new Map<string, string>();
		for (const el of parsed) {
			if (typeof el.payload.name === "string" && el.payload.name) realNames.set(String(el.payload.id), el.payload.name);
		}

		// Pass 2 — translate prose ow:// -> [[wikilink]], mint notes via writeElement.
		const result = { created: [] as string[], skipped: [] as string[], failed, duplicates };
		const notePathOwner = new Map<string, string>(); // note path -> element id, this run
		let createdMarker = existingId !== null;
		let wroteWorldFields = false;
		const carriedById = new Map<string, Record<string, unknown>>();
		const orderById = new Map<string, string[]>();
		for (const el of parsed) {
			const id = String(el.payload.id);
			if (existingIds.has(id)) {
				result.skipped.push(id);
				continue;
			}
			try {
				const payload = { ...el.payload };
				const bodyField = bodyFieldForCategory(el.type);
				if (typeof payload[bodyField] === "string") {
					// A mention names the note its element will have, a twin by
					// its `(1)` basename, never the bare name two notes share
					// (round C, 3): `[[Twin (1)|Twin]]`, the label kept. Never
					// the note's path, as a link field may (same-name-links.ts):
					// prose is sent to the server as it stands, and this vault's
					// folders are no part of the text.
					payload[bodyField] = owMentionsToWikilinks(
						payload[bodyField],
						(i) => {
							const ref = idIndex.get(i);
							const note = idToName(i);
							return ref && note ? { ...ref, name: note } : ref ?? null;
						}
					);
				}
				const planned = notePaths.get(id);
				// A `known_of` file is a stub: written as a known-of note, never
				// a whole one (the folder spec §4.4 rule 2). The
				// note carries the mark, so the sidecar does not.
				const knownOf = isKnownOfElement(el.carried);
				if (knownOf) {
					el.carried = Object.fromEntries(Object.entries(el.carried).filter(([k]) => k !== "known_of"));
				}
				const file = await writeElement(this.app, targetWorld, el.type, id, payload, {
					markSelfWrite: this.markSelfWrite,
					fileName: planned?.split("/").pop(),
					idToName,
					links,
					idToRealName: (target) => realNames.get(target) ?? null,
					knownOf,
				});
				// "created" must only ever count notes that still exist. writeElement
				// never hands two elements one path any more, but if it ever did, the
				// element whose note was overwritten is lost — report it as failed,
				// never as created (hop 9: 35 in, 34 out, "35 created").
				const prior = notePathOwner.get(file.path);
				if (prior !== undefined && prior !== id) {
					result.created = result.created.filter((c) => c !== prior);
					result.failed.push({ path: prior, reason: `its note ${file.path} was overwritten by ${id}` });
				}
				notePathOwner.set(file.path, id);
				result.created.push(id);
				carriedById.set(id, el.carried);
				orderById.set(id, el.order);
				existingIds.add(id);
				// Stamp the world-id marker once, after the first successful write
				// (so the folder exists) — makes the id-mismatch guard stable.
				if (!createdMarker) {
					await this.writeWorldIdMarker(targetWorld, worldId);
					createdMarker = true;
				}
				if (!wroteWorldFields) {
					await this.writeWorldFields(targetWorld, worldMeta);
					wroteWorldFields = true;
				}
			} catch (e) {
				result.failed.push({ path: id, reason: e instanceof Error ? e.message : String(e) });
			}
		}

		// A note an import wrote was pulled from no world: no record of its links (vault/held-links.ts), whatever one an earlier note of that id left.
		await recordHeldLinks(this.app, targetWorld, Object.fromEntries(result.created.map((id) => [id, null])));

		// What each created element carried that its note has no home for (server
		// and sync fields), and its file's key order (spec
		// §5: an export writes keys as received), kept for the
		// folder export. Skipped elements keep whatever an earlier import recorded.
		if (carriedById.size > 0) {
			const sidecar = await readFolderSidecar(this.app, targetWorld);
			const elements = { ...(sidecar.elements ?? {}) };
			const order = { ...(sidecar.order ?? {}) };
			for (const id of result.created) {
				const carried = carriedById.get(id);
				if (carried && Object.keys(carried).length > 0) elements[id] = carried;
				else delete elements[id];
				const keys = orderById.get(id);
				if (keys) order[id] = keys;
			}
			sidecar.elements = elements;
			sidecar.order = order;
			await writeFolderSidecar(this.app, targetWorld, sidecar);
		}

		const records = await this.importRecords(src, targetWorld);
		const leftOut = src.leftOut.length > 0 ? `Not brought in (the import reads world.json, elements/, spatial/ and records/): ${leftOutNames(src.leftOut).join(", ")}` : null;

		new ImportReportModal(this.app, targetWorld, { ...result, records, leftOut }).open();
	}

	/**
	 * The folder's `records/` (spec §4.5): copied whole into
	 * the world's folder in the vault (vault/records-store.ts), every producer
	 * directory and `RECORDS.json`, byte for byte, nothing parsed or renamed.
	 * Only into a world folder that exists (some element was written now or
	 * before) and holds no `records/` yet: a re-import never overwrites the
	 * records the vault holds, and never mixes two copies. The report's line.
	 */
	private async importRecords(src: ImportSource, world: string): Promise<string | null> {
		if (!(await src.hasRecords())) return null;
		const target = worldRecordsRoot(world);
		if (!(await this.app.vault.adapter.exists(normalizePath(`OnlyWorlds/Worlds/${world}`)))) return null;
		if (await this.app.vault.adapter.exists(target)) {
			return "records/ is already in this world: the vault's copy is kept as it is, the one being imported was not copied.";
		}
		try {
			const { files, links } = await src.records();
			// A records/ that held nothing but an operating system's files (or nothing at all) has no records to keep or name.
			if (files.length === 0 && links.length === 0) return null;
			await writeRecordFiles(this.app, normalizePath(`OnlyWorlds/Worlds/${world}`), files);
			const left = links.length > 0 ? `; ${links.length} link${links.length === 1 ? "" : "s"} to other places on the disk left out (${links.join(", ")})` : "";
			return `${files.length} record file${files.length === 1 ? "" : "s"} kept in records/, byte for byte${left}`;
		} catch (e) {
			return `records/ could not be copied: ${e instanceof Error ? e.message : String(e)}`;
		}
	}

	/**
	 * The id -> note path map for link rendering, built from the
	 * folder before any note is written:
	 *   - an element this import creates: the note path it will get, the way
	 *     writeElement claims it (`<name>`, or `<name> (N)` from 1 when another
	 *     note, or an earlier element of this run, holds that path, compared
	 *     case-insensitively). Each is then written at exactly that name, so
	 *     the second of two same-named elements is `Twin (1)` and links to it
	 *     read `[[Twin (1)]]`, as Download writes twins;
	 *   - an element the import skips because the vault already has it: that
	 *     note's own path, read from disk;
	 *   - anything else (a target outside the folder): absent, so the link
	 *     stays its uuid.
	 */
	private async planNotePaths(
		world: string,
		parsed: { type: string; payload: Record<string, unknown> }[],
		existingIds: Set<string>,
		held: HeldNote[]
	): Promise<Map<string, string>> {
		const paths = new Map<string, string>();
		const inFolder = new Set(parsed.map((el) => String(el.payload.id)));
		const prefix = `OnlyWorlds/Worlds/${world}/Elements/`;
		// Every file under Elements/ holds its path, element note or not: a new note never takes it.
		const taken = new Set<string>();
		for (const f of this.app.vault.getMarkdownFiles()) {
			if (f.path.startsWith(prefix)) taken.add(f.path.toLowerCase());
		}
		// A skipped element's note, wherever the person keeps it, names its links
		// (of two notes with one id, the one a pull would write to).
		const byId = new Map<string, HeldNote[]>();
		for (const n of held) {
			if (n.onDisk && inFolder.has(n.id) && existingIds.has(n.id)) byId.set(n.id, [...(byId.get(n.id) ?? []), n]);
		}
		const typeOf = new Map(parsed.map((el) => [String(el.payload.id), normalizeCategory(el.type)]));
		for (const [id, notes] of byId) {
			const cat = typeOf.get(id) ?? "";
			const path = pickNoteForId(notes.map((n) => n.file.path), world, cat.charAt(0).toUpperCase() + cat.slice(1));
			const note = notes.find((n) => n.file.path === path);
			if (note) paths.set(id, note.file.path);
		}
		for (const el of parsed) {
			const id = String(el.payload.id);
			if (existingIds.has(id) || paths.has(id)) continue;
			const cat = normalizeCategory(el.type);
			const folder = `${prefix}${cat.charAt(0).toUpperCase()}${cat.slice(1)}`;
			const raw = typeof el.payload.name === "string" && el.payload.name ? el.payload.name : "Untitled";
			const base = sanitizeFileName(raw);
			for (let n = 0; n <= 1000; n++) {
				const leaf = n === 0 ? base : `${base} (${n})`;
				const path = normalizePath(`${folder}/${leaf}.md`);
				if (taken.has(path.toLowerCase())) continue;
				taken.add(path.toLowerCase());
				paths.set(id, path);
				break;
			}
		}
		return paths;
	}

	/**
	 * Every id a note in the target world's folder holds (R5), wherever it sits
	 * and whether or not the profile reads it as an element: a note the person
	 * moved out of its type folder, typed or not, is skipped by the import, never
	 * written over (writeElement finds an element's note by id anywhere) and
	 * never given a second note with its id. Each note's id is read from disk
	 * when the metadata cache has none, an entry with no front matter included:
	 * on a re-import before Obsidian has indexed the notes, a cache-only read
	 * missed every id and wrote a second note for each.
	 *
	 * Each note is read from disk too, and both ids are held when the cache is
	 * stale and they differ, so neither is imported over the note. Only the
	 * disk's id names a link target (`onDisk`): a stale cache must never make a
	 * link to one element name the note that now holds another.
	 */
	private async worldElementIds(world: string): Promise<HeldNote[]> {
		const out: HeldNote[] = [];
		for (const file of this.app.vault.getMarkdownFiles()) {
			if (!mayBeElementNote(file.path, world)) continue;
			const fm = this.app.metadataCache.getFileCache(file)?.frontmatter;
			const cached = fm && typeof fm.id === "string" ? fm.id : undefined;
			let onDisk: string | undefined;
			try {
				onDisk = ownFrontmatterId(await this.app.vault.read(file)) ?? undefined;
			} catch {
				/* unreadable note: only the cache's id, if any, is seen */
			}
			if (onDisk) out.push({ file, id: onDisk, onDisk: true });
			if (cached && cached !== onDisk) out.push({ file, id: cached, onDisk: false });
		}
		return out;
	}

	/**
	 * World.md and the sidecar's world block, each only when absent: a re-import
	 * into a world this vault already has never rewrites what the user holds.
	 */
	private async writeWorldFields(world: string, worldJson: Record<string, unknown>): Promise<void> {
		const mdPath = normalizePath(`OnlyWorlds/Worlds/${world}/World.md`);
		if (!this.app.vault.getAbstractFileByPath(mdPath) && !(await this.app.vault.adapter.exists(mdPath))) {
			// World.md shows the real name; the folder is its safe form.
			const realName = typeof worldJson.name === "string" && worldJson.name.trim() ? worldJson.name.trim() : world;
			await this.app.vault.create(mdPath, renderWorldMd(worldJson, realName));
		}
		const sidecar = await readFolderSidecar(this.app, world);
		if (!sidecar.world) {
			sidecar.world = worldJsonToKeep(worldJson);
			await writeFolderSidecar(this.app, world, sidecar);
		}
	}

	// Marker I/O lives in vault/world-id-marker.ts (shared with export — the
	// stable-identity ruling). Adapter-only for the dotfile reasons documented there.
	private readWorldIdMarker(world: string): Promise<string | null> {
		return readWorldIdMarker(this.app, world);
	}

	private writeWorldIdMarker(world: string, worldId: string): Promise<void> {
		return writeWorldIdMarker(this.app, world, worldId);
	}
}

/** Folder picker over world.json-bearing candidates. */
class FolderPickModal extends Modal {
	constructor(app: App, private candidates: string[], private onPick: (dir: string) => void) {
		super(app);
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.createEl("h2", { text: "Import OnlyWorlds folder" });
		contentEl.createEl("p", {
			text:
				"Pick a folder (one containing a world.json) to import as frontmatter notes. " +
				"Existing notes are never overwritten — matching ids are skipped.",
			cls: "ow-dialog-small",
		});
		for (const dir of this.candidates) {
			new Setting(contentEl).setName(dir || "(vault root)").addButton((b) =>
				b
					.setButtonText("Import")
					.setCta()
					.onClick(() => {
						this.close();
						this.onPick(dir);
					})
			);
		}
		applyMobileModal(this);
	}

	onClose() {
		this.contentEl.empty();
	}
}

/**
 * The world file picker: the `.owworld` files already in the vault (Obsidian's file list does not show them), then the
 * system's own file picker for one anywhere else (a download, a phone's files).
 */
class WorldFilePickModal extends Modal {
	constructor(
		app: App,
		private inVault: string[],
		private onPickVault: (path: string) => Promise<void>,
		private onPickFile: (file: File) => Promise<void>
	) {
		super(app);
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.createEl("h2", { text: "Import OnlyWorlds world file" });
		contentEl.createEl("p", {
			text:
				"A world file (.owworld) is a whole world in one file, as the OnlyWorlds site and Atlas download it. " +
				"Its elements become notes; existing notes are never overwritten, matching ids are skipped.",
			cls: "ow-dialog-small",
		});
		for (const path of this.inVault) {
			new Setting(contentEl).setName(path).addButton((b) =>
				b.setButtonText("Import").onClick(() => {
					this.close();
					void this.onPickVault(path);
				})
			);
		}
		const input = contentEl.createEl("input", { type: "file" });
		input.style.display = "none";
		// A phone's picker greys out every file for an extension it has no type for: the filter is the desktop's only.
		if (!Platform.isMobile) input.accept = ".owworld,.zip";
		input.addEventListener("change", () => {
			const file = input.files?.[0];
			if (!file) return;
			this.close();
			void this.onPickFile(file);
		});
		new Setting(contentEl).addButton((b) =>
			b
				.setButtonText("Choose a file")
				.setCta()
				.onClick(() => input.click())
		);
		applyMobileModal(this);
	}

	onClose() {
		this.contentEl.empty();
	}
}

/** End-of-run report (R5 shape: N created / N skipped-existing / N failed). */
class ImportReportModal extends Modal {
	constructor(
		app: App,
		private world: string,
		private result: {
			created: string[];
			skipped: string[];
			failed: { path: string; reason: string }[];
			duplicates: { id: string; read: string; ignored: string }[];
			/** What happened to the folder's records/, in one sentence; null when it has none. */
			records?: string | null;
			/** What the source held that the import does not read, in one sentence; null when nothing. */
			leftOut?: string | null;
		}
	) {
		super(app);
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.createEl("h2", { text: `Imported — ${this.world}` });

		const summary = contentEl.createEl("ul");
		summary.createEl("li", { text: `${this.result.created.length} created` });
		summary.createEl("li", { text: `${this.result.skipped.length} skipped (id already present)` });
		summary.createEl("li", { text: `${this.result.failed.length} failed` });
		if (this.result.duplicates.length > 0) {
			summary.createEl("li", { text: `${this.result.duplicates.length} element(s) found twice: one copy read, the other ignored` });
		}
		if (this.result.records) summary.createEl("li", { text: this.result.records });
		if (this.result.leftOut) summary.createEl("li", { text: this.result.leftOut });

		if (this.result.duplicates.length > 0) {
			contentEl.createEl("h3", { text: "Found twice" });
			const list = contentEl.createEl("ul");
			for (const d of this.result.duplicates) list.createEl("li", { text: `${d.id}: read ${d.read}, ignored ${d.ignored}` });
		}

		if (this.result.failed.length > 0) {
			contentEl.createEl("h3", { text: "Failed elements" });
			const list = contentEl.createEl("ul");
			for (const f of this.result.failed) list.createEl("li", { text: `${f.path} — ${f.reason}` });
		}

		new Setting(contentEl).addButton((b) =>
			b.setButtonText("Close").setCta().onClick(() => this.close())
		);
		applyMobileModal(this);
	}

	onClose() {
		this.contentEl.empty();
	}
}
