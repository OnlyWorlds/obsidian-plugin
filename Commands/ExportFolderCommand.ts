import { App, Modal, Notice, Platform, Setting, TFile, TFolder, normalizePath } from "obsidian";
import { v7 as uuidv7 } from "uuid";
import { writeWorldFile } from "@onlyworlds/sdk";
import { applyMobileModal } from "../Modals/mobile";
import { droppedLinksLine, droppedLinksOf, droppedLinksTrailer, ownConflictMessage, readElement, readRefusal } from "../vault/element-file";
import { bodyFieldForCategory, getCategorySchema, isOldSpanNote, parseRawFrontmatterScalars, withEmptyPair } from "../vault/element-transform";
import { inUnreadFolder, isElementId, isUnderElements, typeOfPlace, worldNotePath } from "../vault/category-folder";
import { isHiddenId, isStubNote, type HiddenListHost } from "../sync/hidden-on-server";
import { readWorldIdMarker, writeWorldIdMarker } from "../vault/world-id-marker";
import { readFolderSidecar } from "../vault/folder-sidecar";
import { readRecordsTree, worldRecordsRoot, writeRecordFiles } from "../vault/records-store";
import {
	INCLUDE_EVERY_RECORD,
	INCLUDE_PRIVATE_RECORDS,
	planRecords,
	recordsOption,
	recordsReportLines,
	recordsSwitchDesc,
	type RecordsOption,
	type RecordsPlan,
} from "../vault/records";
import { buildWorldJson, exportedAsFromMe, pluginProducer, serverWorldId, type ExportedAs, type ServerWorld } from "../vault/world-json";
import { V2Client } from "../client-v2";
import { worldFileApiKey } from "../vault/world-key";
import { LOCAL_WORLD_KEY_TOKEN } from "../vault/world-key-core";
import {
	worldFolderName,
	planElementPaths,
	refuseFileNames,
	fileNameWhy,
	isPlainFileId,
	escapesFolder,
	buildFolderElementBody,
	folderServerFields,
	wikilinksToOwMentions,
	type ElementRef,
} from "../vault/folder-format";
import {
	joinExternal,
	checkExternalTarget,
	ATLAS_OPEN_MARKERS,
	type ExportDestination,
} from "./export-plan";

/**
 * Export as OnlyWorlds folder (S9 Phase C / Rail 2, + S9 destination picker).
 *
 * Walks a world's element notes and writes a conformant OnlyWorlds folder — the
 * Track H standard Atlas reads directly. The user chooses WHERE it lands (R1):
 *   - (default) IN THE VAULT — `OW-folder-export/<slug>-<id8>/`, vault API. The
 *     zero-friction, mobile-safe default; the user moves it into Atlas by hand.
 *   - CHOOSE A FOLDER… — a real OS directory (e.g. their Atlas root), written
 *     with node fs/promises + absolute paths (R2) so the bytes actually escape
 *     the vault sandbox. Desktop-only; hidden on mobile (no Atlas there).
 *
 * The serialization (world.json + element bodies + ow:// prose) is identical for
 * both destinations — only the SINK differs (vault.create vs fs.writeFile). See
 * planFiles(): it produces the in-memory file list once; a sink writes it.
 *
 * THE ELECTRON UNKNOWN (disclosed): the native directory picker is reached by
 * probing several known renderer paths at runtime (pickDirectoryNative). Obsidian
 * dropped Electron's `remote` module years ago, and `@electron/remote` is not
 * bundled into plugins, so no single path is guaranteed. If none resolves we FALL
 * BACK to a paste-absolute-path modal — an acceptable ship (brief R1 / gate note).
 *
 * Conformance (R1, from the gold-standard writer azgaar-converter/src/folder.js):
 *   - world.json carries id + name + every key the world has: World.md's
 *     lines, plus what an import kept in the folder sidecar (spec §4.1);
 *   - all 22 types under elements/<type>/ (spec §4).
 *     Export never writes into an existing folder (both sinks refuse), so an
 *     old export's spatial/ copy can never sit beside a new elements/ one;
 *   - every element body carries `type`; no timestamp is minted, and the
 *     server/sync fields an import carried go back out as received (spec
 *     §4.1, §4.2, §5); a downloaded note's seven
 *     server keys go out as Download wrote them, a null one as null (3.10);
 *   - folder = <slug>-<id8>, files = spec §3.2: <slug>--<id-tail>.json (slug
 *     cap 40), <full-id>.json for an unsluggable name, and the full-id
 *     fallback on a same-type collision.
 *
 * Prose (R3): note body -> description (story for Narrative); [[WikiLink]] ->
 * [Label](ow://type/uuid) where the name resolves. Extension fields round-trip
 * verbatim (R4) — carried by readElement/the transform, never touched here.
 *
 * World identity: World.md carries no world UUID. A downloaded world's
 * world.json.id is the server's, recorded by Download (3.8.0); any other
 * world's is the persisted per-vault world id (readWorldIdMarker), minted once
 * if absent, and the report says so. A stable id keeps re-exports the SAME
 * world in Atlas. Provenance (spec §4.2): `source` and the producer line on a
 * downloaded world, the producer line on a world made in the vault, an
 * imported world's lines as it came (vault/world-json.ts buildWorldJson).
 *
 * Records (spec §4.5 rules 6 and 11, §4.7 OW-8): the
 * world's `records/` (where the import put it, vault/records-store.ts) goes
 * out byte for byte, `RECORDS.json` whole, except the producer directories
 * its manifest marks private, which stay out whole unless the person turns
 * on Include private records. A manifest that cannot be read carries no
 * producer's records unless the person turns on Include every record, and
 * `RECORDS.json` travels either way; the report says which happened
 * (vault/records.ts planRecords, Amendment A).
 */
/** The plugin as the export uses it: its hidden lists, its manifest, and the PIN it holds for saves. */
type ExportHost = HiddenListHost & {
	manifest?: { id?: string; version?: string };
	pinCache?: { peek(): string | null };
};

/** One file of an export: text (world.json, an element) or bytes (a record), each written as it is. */
type PlannedFile = { rel: string; content: string } | { rel: string; data: Uint8Array };

/** What the person chose beside the destination. */
export interface ExportOptions {
	/**
	 * The records switch (off by default): carry the producers RECORDS.json
	 * marks private, or, when RECORDS.json cannot be read, every producer.
	 */
	includePrivateRecords?: boolean;
	/** Ask the server nothing: `exported_as` (the slice a key reads) stays out, as it does when the server does not answer. */
	offline?: boolean;
	/** The files are packed as one world file: an element it would not hold (a file name that starts with a dot) is refused by name. */
	packed?: boolean;
}

/** A world packed as one world file, with what the export left out on the way. */
export interface PackedWorld {
	bytes: Uint8Array;
	failed: { path: string; reason: string }[];
	hidden: number;
	idNote: string | null;
	records: RecordsPlan | null;
	linkLines: string[];
}

export class ExportFolderCommand {
	private app: App;
	/**
	 * The plugin: its settings, for the hidden lists (absent,
	 * only stubs are known), and its manifest, for the producer line (absent,
	 * none is written).
	 */
	private host: ExportHost | null;

	constructor(app: App, host?: ExportHost) {
		this.app = app;
		this.host = host ?? null;
	}

	async execute(): Promise<void> {
		const worlds = this.getWorldFolders();
		if (worlds.length === 0) {
			new Notice("No OnlyWorlds worlds found in this vault.");
			return;
		}
		new WorldPickModal(this.app, worlds, (world) => {
			void (async () => {
				let option: RecordsOption | null = null;
				try {
					option = recordsOption(await readRecordsTree(this.app, worldRecordsRoot(world), []));
				} catch {
					option = null;
				}
				new DestinationPickModal(this.app, option, (dest, opts) => void this.exportWorld(world, dest, opts)).open();
			})();
		}).open();
	}

	getWorldFolders(): string[] {
		const root = this.app.vault.getAbstractFileByPath(normalizePath("OnlyWorlds/Worlds"));
		if (!(root instanceof TFolder)) return [];
		return root.children.filter((c): c is TFolder => c instanceof TFolder).map((f) => f.name);
	}

	/**
	 * Every note in the world's folder that may be an element note, wherever it
	 * sits (the Markdown profile, sentence 1): a note in a dot-folder or in
	 * `records/` is never read, and neither is the world's own `World.md`.
	 */
	private elementFilesFor(world: string): TFile[] {
		const prefix = `OnlyWorlds/Worlds/${world}/`;
		return this.app.vault.getMarkdownFiles().filter((f) => {
			if (!f.path.startsWith(prefix)) return false;
			const parts = worldNotePath(f.path);
			if (!parts || inUnreadFolder(parts.folders)) return false;
			return !(parts.folders.length === 0 && parts.file.toLowerCase() === "world.md");
		});
	}

	/**
	 * world.json (spec §4.1): World.md's lines plus what an
	 * import kept in the folder sidecar, so every key the world carries goes out
	 * (vault/world-json.ts buildWorldJson says which source wins).
	 */
	private async buildWorldJson(
		world: string,
		worldId: string,
		characterName: (id: string) => string | null = () => null,
		offline = false
	): Promise<Record<string, unknown>> {
		let worldMd: string | null = null;
		const file = this.app.vault.getAbstractFileByPath(
			normalizePath(`OnlyWorlds/Worlds/${world}/World.md`)
		);
		if (file instanceof TFile) {
			try {
				worldMd = await this.app.vault.read(file);
			} catch {
				worldMd = null;
			}
		}
		const sidecar = await readFolderSidecar(this.app, world);
		return buildWorldJson({
			worldId,
			worldName: world,
			worldMd,
			kept: sidecar.world ?? null,
			server: sidecar.server ?? null,
			producer: pluginProducer(this.host?.manifest),
			exportedAt: new Date().toISOString(),
			exportedAs: offline ? null : await this.exportedAs(world, sidecar.server ?? null, characterName),
		});
	}

	/**
	 * The slice a downloaded world's key reads (spec §4.2 `exported_as`):
	 * one GET /me with the key this world's World.md holds.
	 * An `ow_` key reads with no PIN (and a member key's wrong PIN would be
	 * refused); a classic 10-digit key on a world with a PIN is refused a read
	 * without it, so it sends the PIN the plugin already holds for saves,
	 * never prompting for one. Null, and nothing said, when the world has
	 * no key (a folder opened with none, a local world), when /me does not
	 * answer, or when it answers for another world: absent, never guessed.
	 * A guest's Character is named from this world's notes, else by one read
	 * of that Character.
	 */
	private async exportedAs(
		world: string,
		server: ServerWorld | null,
		characterName: (id: string) => string | null
	): Promise<ExportedAs | null> {
		const serverId = serverWorldId(server);
		if (!serverId) return null;
		let key: string | null = null;
		try {
			key = (await worldFileApiKey(this.app, world))?.trim() ?? null;
		} catch {
			key = null;
		}
		if (!key || key.toLowerCase() === LOCAL_WORLD_KEY_TOKEN) return null;
		try {
			const pin = key.startsWith("ow_") ? "" : this.host?.pinCache?.peek() ?? "";
			const client = new V2Client(key, pin);
			const me = await client.me();
			if ((me.world as { id?: unknown } | undefined)?.id !== serverId) return null;
			const id = typeof me.character === "string" ? me.character : null;
			let fetched: string | null = null;
			if (id && characterName(id) === null) {
				try {
					const c = await client.get("character", id);
					fetched = typeof c.name === "string" ? c.name : null;
				} catch {
					fetched = null;
				}
			}
			return exportedAsFromMe(me, (cid) => characterName(cid) ?? (cid === id ? fetched : null));
		} catch (error) {
			console.warn("OnlyWorlds: /me did not answer; the export carries no exported_as.", error);
			return null;
		}
	}

	/**
	 * Build the complete in-memory file list for a world export: world.json plus
	 * every element body, each as { rel, content } with the same bytes regardless
	 * of sink. Returns null (with a Notice) when there is nothing to write.
	 */
	private async planFiles(
		world: string,
		worldId: string,
		opts: ExportOptions = {}
	): Promise<{
		files: PlannedFile[];
		failed: { path: string; reason: string }[];
		hidden: number;
		records: RecordsPlan | null;
		linkLines: string[];
	} | null> {
		const files = this.elementFilesFor(world);
		if (files.length === 0) {
			new Notice(`No element notes found in ${world}.`);
			return null;
		}

		// Pass 1 — read every element (frontmatter, span-tolerant) and build a
		// note path -> ref index for wikilink resolution: a `[[link]]` names the
		// note Obsidian resolves it to, never an element by name alone, so two
		// same-name twins keep their own ids (round C, 3).
		const elements: { type: string; payload: Record<string, unknown>; path: string; server: Record<string, unknown>; notHidden?: true }[] = [];
		const failed: { path: string; reason: string }[] = [];
		const byPath = new Map<string, ElementRef>();
		const droppedLinks = new Map<string, string>();
		// This world's notes by file name (lower case), for a link Obsidian
		// resolves to no element note of this world (the fix round, item 2).
		const byName = new Map<string, ElementRef[]>();
		// Element notes of this world refused for an open fence: a link that
		// lands on one is left as written, never sent to a same-name note.
		const refusedPaths = new Set<string>();
		// Hidden by the world's owner: a stub, or an id on a
		// hidden list, is no element to carry; counted on its own line.
		let hidden = 0;
		for (const file of files) {
			try {
				const text = await this.app.vault.read(file);
				if (isStubNote(text)) {
					hidden++;
					refusedPaths.add(file.path);
					continue;
				}
				// The front matter from these bytes too, never the metadata cache: right after a Download the cache still holds the
				// old properties, and an element written from two copies of the note is in neither.
				const parsed = await readElement(this.app, file, { content: text });
				if (!parsed || !parsed.id) {
					// Outside every type folder and with no element id a note is the
					// person's own (sentence 1): left as it is, no failure. One with
					// an element id and no type to read it by is named; a note in a
					// type folder without an id, as before.
					if (!(isUnderElements(file.path) && typeOfPlace(file.path))) {
						// Not in the plugin's own type folders: the person's own note, unless it holds an element id and no type to read it by.
						const hasId = isElementId(parseRawFrontmatterScalars(text, ["id"]).id);
						if (hasId && !typeOfPlace(file.path)) failed.push({ path: file.path, reason: "not in a type folder, and its type property names none of the 22 types" });
						else if (hasId) failed.push({ path: file.path, reason: "its front matter could not be read" });
						// else: the person's own note (no element id, no type folder), left as it is.
						continue;
					}
					failed.push({ path: file.path, reason: "no id, so it is left as your own note (it could be made an element), or unreadable" });
					continue;
				}
				// A note outside the 22 type folders has no type to export under: the folder's own name
				// must never become a type (a `places` folder in a folder export reads as no valid world).
				if (!getCategorySchema(parsed.category)) {
					failed.push({ path: file.path, reason: `not in a type folder (the folder "${parsed.category}" is none of the 22 types)` });
					continue;
				}
				if (this.host && isHiddenId(this.host.settings, parsed.id)) {
					hidden++;
					refusedPaths.add(file.path);
					continue;
				}
				if (parsed.ownConflicts) {
					failed.push({ path: file.path, reason: ownConflictMessage(parsed.name, parsed.ownConflicts, "not exported") });
					refusedPaths.add(file.path);
					continue;
				}
				// A target beside a blank Element type is half a pair: a folder holding it is refused by a folder upload (keel: both or
				// neither), and writing the note without its target would lose the link unseen. Named, never written.
				if (parsed.typelessLinks?.length) {
					const target = parsed.typelessLinks[0].target;
					failed.push({ path: file.path, reason: `it links ${target === "its target" ? "a target" : target} and its Element type section does not name a type, so it is not exported: write one (for example character), then export again` });
					refusedPaths.add(file.path);
					continue;
				}
				// A link no note answers, or a name that matches several types, is left out of the read and written as the empty value (a
				// folder upload then clears the world's link): the note is still written, so its links stay whole, and the report names each.
				// A known-of stub keeps only its keys (its missing fields are unknown, never written empty), so it names nothing.
				const dropped = parsed.knownOf ? null : droppedLinksOf(parsed);
				if (dropped) droppedLinks.set(file.path, droppedLinksLine(`${parsed.category[0].toUpperCase()}${parsed.category.slice(1)} "${parsed.name}"`, dropped, isOldSpanNote(text)));
				// Never written cut short (round C, 1): a fence that never closes, a heading twice.
				const refusal = readRefusal(parsed, parsed.name);
				if (refusal) {
					failed.push({ path: file.path, reason: refusal });
					refusedPaths.add(file.path);
					continue;
				}
				// A known-of note is written as the stub it is: `known_of: true`
				// and only what it keeps (the folder spec §4.4 rule 1).
				const payload: Record<string, unknown> = withEmptyPair({ ...parsed.fields, ...parsed.heldTrimmed, id: parsed.id, name: parsed.name });
				if (parsed.knownOf) payload.known_of = true;
				// The hidden mark goes out as the note holds it. A note with no boolean under `hidden` says nothing: what an older import
				// carried goes out (buildFolderElementBody), so an upgrade never un-hides an element. A note that says false is not hidden.
				if (parsed.hidden === true) payload.hidden = true;
				// The trim mark, as the pull wrote it: a folder keeps it as served (the folder spec 4.4, rule 6); only a send leaves it out.
				if (parsed.servedTrimmed != null) payload.x_served_trimmed = parsed.servedTrimmed;
				// The seal, byte for byte, with the values it came with (folder format 0.3.29): the note's, never an import's carried copy.
				if (parsed.leftOutSeal !== undefined) payload.left_out_seal = parsed.leftOutSeal;
				// The server's keys the note carries go out beside its fields (3.10).
				const server = folderServerFields(parsed.serverFields, parsed.knownOf);
				elements.push({ type: parsed.category, payload, path: file.path, server, ...(parsed.hidden === false ? { notHidden: true as const } : {}) });
				const ref = { id: parsed.id, name: parsed.name, type: parsed.category };
				byPath.set(file.path, ref);
				const key = file.basename.toLowerCase();
				byName.set(key, [...(byName.get(key) ?? []), ref]);
			} catch (e) {
				failed.push({ path: file.path, reason: e instanceof Error ? e.message : String(e) });
			}
		}
		// Two notes holding one id are both refused, by note (the Markdown profile, sentence 1): neither is the element's to choose.
		const idCount = new Map<string, number>();
		for (const el of elements) idCount.set(String(el.payload.id), (idCount.get(String(el.payload.id)) ?? 0) + 1);
		for (const el of [...elements]) {
			if ((idCount.get(String(el.payload.id)) ?? 0) < 2) continue;
			failed.push({ path: el.path, reason: "another note holds the same id, so neither is exported" });
			refusedPaths.add(el.path);
			elements.splice(elements.indexOf(el), 1);
			byPath.delete(el.path);
		}
		// A file is named from the id (§3.2): one that could name a path is not written, by note.
		const idFailedBefore = failed.length;
		for (const el of [...elements]) {
			const id = String(el.payload.id);
			const idWhy = isPlainFileId(id) ? fileNameWhy(`${id}.json`, false) : "it is empty, . or .., or holds a path separator, a colon or a control character";
			if (idWhy === null) continue;
			failed.push({ path: el.path, reason: `its id ${JSON.stringify(id)} would not make a file name (${idWhy}), so it is not exported` });
			refusedPaths.add(el.path);
			elements.splice(elements.indexOf(el), 1);
			byPath.delete(el.path);
		}
		if (elements.length === 0) {
			const idRefused = failed.slice(idFailedBefore);
			new Notice(idRefused.length > 0
				? `Export aborted — no element of ${world} has an id that can name a file (${idRefused.length} left out for that). First: ${idRefused[0].path} — ${idRefused[0].reason}${idFailedBefore > 0 ? ` ${idFailedBefore} other note${idFailedBefore === 1 ? ' was' : 's were'} also left out before this (a duplicate id, no id, or not in a type folder).` : ''}`
				: `Export aborted — no readable elements in ${world}.`, 15000);
			return null;
		}

		// Pass 2 — translate prose, build folder bodies, plan relative paths. No
		// timestamp is minted; what an import carried goes back out (row 6).
		const sidecar = await readFolderSidecar(this.app, world);
		const carriedById = sidecar.elements ?? {};
		const orderById = sidecar.order ?? {};
		// A guest's Character, for `exported_as`, named as its note names it.
		const characters = new Map<string, string>();
		for (const el of elements) {
			if (el.type.toLowerCase() === "character" && typeof el.payload.name === "string") characters.set(String(el.payload.id), el.payload.name);
		}
		const worldJson = await this.buildWorldJson(world, worldId, (id) => characters.get(id) ?? null, opts.offline === true);
		const planned: PlannedFile[] = [
			{ rel: "world.json", content: JSON.stringify(worldJson, null, 2) + "\n" },
		];
		// Filenames per spec §3.2, with its writer collision rule (row 14).
		const paths = planElementPaths(
			elements.map((el) => ({ type: el.type, id: String(el.payload.id), name: el.payload.name }))
		);
		// A final name a disk would refuse, or two that are one name once folded, is not written: by note, with its reason (§3.2).
		const failedBefore = failed.length;
		const unwritable = refuseFileNames(elements.map((el) => ({ type: el.type, id: String(el.payload.id) })), paths);
		for (const el of [...elements]) {
			const id = String(el.payload.id);
			const file = (paths.get(id) as string).split("/").pop() as string;
			// The SDK's world file writer leaves out a name that starts with a dot and says nothing (an id such as `.abc`, under a name that gives no slug).
			const why = unwritable.get(id) ?? (opts.packed && file.startsWith(".") ? `its file name ${JSON.stringify(file)} starts with a dot, and a world file holds no such element, so it is not exported (its id starts with the dot, and its name has no letter a to z and no number to put before it)` : undefined);
			if (why === undefined) continue;
			failed.push({ path: el.path, reason: why });
			refusedPaths.add(el.path);
			elements.splice(elements.indexOf(el), 1);
			byPath.delete(el.path);
		}
		if (elements.length === 0) {
			const refusedNow = failed.slice(failedBefore);
			const first = refusedNow.length > 0 ? ` First: ${refusedNow[0].path} — ${refusedNow[0].reason}` : "";
			new Notice(`Export aborted — no element of ${world} has a file name that can be written (${refusedNow.length} left out for that).${first}`, 15000);
			return null;
		}
		for (const el of elements) {
			const bodyField = bodyFieldForCategory(el.type);
			const payload = { ...el.payload };
			if (typeof payload[bodyField] === "string") {
				payload[bodyField] = wikilinksToOwMentions(
					payload[bodyField],
					(n) => {
						const dest = this.app.metadataCache.getFirstLinkpathDest(n, el.path);
						const picked = dest ? byPath.get(dest.path) : undefined;
						if (picked) return picked;
						if (dest && refusedPaths.has(dest.path)) return null;
						// Obsidian's pick is no element note of this world: in a
						// vault with two worlds (Copy World, then Paste World) it
						// can land on the other world's note, or on a plain note
						// with no id inside this one. Then this world's own element
						// note by that name answers, when exactly one does, as the
						// save's resolver does (buildWikilinkResolver); never a guess.
						const named = byName.get((n.split("/").pop() ?? n).replace(/\.md$/i, "").toLowerCase()) ?? [];
						return named.length === 1 ? named[0] : null;
					}
				);
			}
			// What an import carried, then the server's keys the note holds:
			// the note's are the newer pull's and win (3.10).
			const body = buildFolderElementBody(
				el.type,
				payload,
				{ ...(carriedById[String(el.payload.id)] ?? {}), ...(el.notHidden ? { hidden: undefined } : {}), ...el.server },
				orderById[String(el.payload.id)]
			);
			const rel = paths.get(String(el.payload.id)) as string;
			planned.push({ rel, content: JSON.stringify(body, null, 2) + "\n" });
		}
		// The world's records, as held, minus private producers unless asked.
		const links: string[] = [];
		const held = await readRecordsTree(this.app, worldRecordsRoot(world), links);
		for (const link of links) failed.push({ path: link, reason: "a link to another place on the disk, not a file of this world, so it is not exported" });
		const records = held.length > 0 ? planRecords(held, opts.includePrivateRecords === true) : null;
		if (records) planned.push(...records.files);
		// The last wall, for every file of every kind: nothing is written that could land outside the export folder.
		const outside = planned.find((f) => escapesFolder(f.rel));
		if (outside) throw new Error(`${outside.rel} would be written outside the export folder, so nothing was exported`);
		// A note refused later (an id twice, a name a disk would refuse) is no longer written: only the written ones are named.
		const linkLines = elements.filter((el) => droppedLinks.has(el.path)).map((el) => droppedLinks.get(el.path)!);
		if (linkLines.length > 0) console.warn("[OnlyWorlds] Export as folder, links left out:\n" + linkLines.join("\n"));
		return { files: planned, failed, hidden, records, linkLines };
	}

	/**
	 * The same export as one world file (`.owworld`, spec §4.7) in memory, packed by the SDK's writer: the files of
	 * planFiles, with the same refusals, and nothing asked of the server. A hidden element travels with its mark, as in
	 * the folder (the file is the person's own copy); private records stay out. Null, with a Notice, when there is
	 * nothing to pack, when RECORDS.json does not say which records are private, or when it cannot be packed.
	 */
	async worldFile(world: string): Promise<PackedWorld | null> {
		try {
			const { worldId, idNote } = await this.worldIdFor(world);
			const plan = await this.planFiles(world, worldId, { offline: true, packed: true });
			if (!plan) return null;
			if (plan.records?.manifest === "unreadable") {
				// Never advise removing RECORDS.json alone: without one every record travels, the private ones too.
				new Notice(`${world} was not opened in your browser: its records/RECORDS.json cannot be read, so which records are private is not known. Correct that file, or move the whole records folder out of the world's folder, then run See it on the web again.`, 15000);
				return null;
			}
			const { files, ...left } = plan;
			const encoder = new TextEncoder();
			const bytes = writeWorldFile(
				files.map((f) => ({ path: f.rel, data: "data" in f ? f.data : encoder.encode(f.content) })),
				worldFolderName(world, worldId)
			);
			return { bytes, ...left, idNote };
		} catch (e) {
			new Notice(`${world} was not packed into a world file: ${e instanceof Error ? e.message : String(e)}`, 10000);
			return null;
		}
	}

	private async exportWorld(world: string, dest: ExportDestination, opts: ExportOptions = {}): Promise<void> {
		const { worldId, idNote } = await this.worldIdFor(world);
		const folderName = worldFolderName(world, worldId);

		let plan;
		try {
			plan = await this.planFiles(world, worldId, opts);
		} catch (e) {
			new Notice(`Export failed: ${e instanceof Error ? e.message : String(e)}`, 10000);
			return;
		}
		if (!plan) return;
		const report = { ...plan, idNote };

		if (dest.kind === "external") {
			await this.writeExternal(world, folderName, dest.dir, report);
		} else {
			await this.writeVault(world, folderName, report);
		}
	}

	/**
	 * The world id an export writes (spec §4.1: a portable copy keeps the
	 * world `id`). A downloaded world's is the server's, which Download
	 * recorded in the folder sidecar; else the persisted per-vault id; else
	 * one is minted and persisted, so re-exports stay the SAME world in Atlas
	 * and the import guard does not trip on its own earlier import. A mint, or
	 * a world holding a server key whose id no Download has recorded yet (one
	 * downloaded before 3.8.0), gets a line in the report.
	 */
	private async worldIdFor(world: string): Promise<{ worldId: string; idNote: string | null }> {
		const fromServer = serverWorldId((await readFolderSidecar(this.app, world)).server);
		if (fromServer) return { worldId: fromServer, idNote: null };
		let worldId = await readWorldIdMarker(this.app, world);
		const minted = !worldId;
		if (!worldId) {
			worldId = uuidv7();
			await writeWorldIdMarker(this.app, world, worldId);
		}
		let key: string | null = null;
		try {
			key = await worldFileApiKey(this.app, world);
		} catch {
			key = null;
		}
		if (key && key.trim() && key.trim().toLowerCase() !== LOCAL_WORLD_KEY_TOKEN) {
			return { worldId, idNote: "This world's server id is not recorded yet: download the world again, then export, to keep it." };
		}
		return { worldId, idNote: minted ? "New world id: this world has no server id in this vault." : null };
	}

	/** Vault sink (default): unchanged behavior — vault API under OW-folder-export/. */
	private async writeVault(
		world: string,
		folderName: string,
		plan: { files: PlannedFile[]; failed: { path: string; reason: string }[]; hidden: number; idNote: string | null; records: RecordsPlan | null; linkLines: string[] }
	): Promise<void> {
		const root = normalizePath(`OW-folder-export/${folderName}`);
		if (this.app.vault.getAbstractFileByPath(root)) {
			new Notice(
				`An export folder named ${folderName} already exists. Move or delete it first.`,
				8000
			);
			return;
		}
		try {
			await this.ensureVaultFolder(root);
			for (const f of plan.files) {
				if ("data" in f) {
					// A record: bytes through the adapter, a dot-file included.
					await writeRecordFiles(this.app, root, [f]);
					continue;
				}
				const full = normalizePath(`${root}/${f.rel}`);
				await this.ensureVaultFolder(full.substring(0, full.lastIndexOf("/")));
				await this.app.vault.create(full, f.content);
			}
		} catch (e) {
			new Notice(`Export failed: ${e instanceof Error ? e.message : String(e)}`, 10000);
			return;
		}
		new ExportReportModal(this.app, world, {
			kind: "vault",
			display: `OW-folder-export/${folderName}/`,
		}, plan.files.length, plan.failed, plan.hidden, plan.idNote, recordsReportLines(plan.records), plan.linkLines).open();
	}

	/**
	 * External sink (R2): node fs/promises + ABSOLUTE paths so the write escapes
	 * the vault sandbox. R3 preflight: refuse if the target already exists or the
	 * chosen dir holds an open Atlas world (.atlas / lock).
	 */
	private async writeExternal(
		world: string,
		folderName: string,
		destDir: string,
		plan: { files: PlannedFile[]; failed: { path: string; reason: string }[]; hidden: number; idNote: string | null; records: RecordsPlan | null; linkLines: string[] }
	): Promise<void> {
		const fs = require("fs/promises") as typeof import("fs/promises");
		const path = require("path") as typeof import("path");

		const target = joinExternal(destDir, folderName, path.sep);

		// R3 preflight — cheap probes, then pure refusal logic.
		let targetExists = false;
		try {
			await fs.stat(target);
			targetExists = true;
		} catch {
			/* absent — good */
		}
		let destHasAtlasLock = false;
		try {
			const entries = await fs.readdir(destDir);
			const markers = new Set<string>(ATLAS_OPEN_MARKERS);
			destHasAtlasLock = entries.some((e) => markers.has(e));
		} catch {
			/* dir unreadable/absent — checkExternalTarget will not flag atlas-open */
		}
		const verdict = checkExternalTarget(folderName, targetExists, destHasAtlasLock);
		if (!verdict.ok) {
			new Notice(verdict.message, 10000);
			return;
		}

		try {
			for (const f of plan.files) {
				const full = path.join(target, ...f.rel.split("/"));
				await fs.mkdir(path.dirname(full), { recursive: true });
				if ("data" in f) await fs.writeFile(full, f.data);
				else await fs.writeFile(full, f.content, "utf8");
			}
		} catch (e) {
			new Notice(
				`Export failed writing to ${target}: ${e instanceof Error ? e.message : String(e)}`,
				10000
			);
			return;
		}
		new ExportReportModal(this.app, world, {
			kind: "external",
			display: target,
		}, plan.files.length, plan.failed, plan.hidden, plan.idNote, recordsReportLines(plan.records), plan.linkLines).open();
	}

	private async ensureVaultFolder(path: string): Promise<void> {
		const norm = normalizePath(path);
		if (!norm || this.app.vault.getAbstractFileByPath(norm)) return;
		const parts = norm.split("/");
		let cur = "";
		for (const p of parts) {
			cur = cur ? `${cur}/${p}` : p;
			if (!this.app.vault.getAbstractFileByPath(cur)) {
				await this.app.vault.createFolder(cur);
			}
		}
	}
}

/**
 * Probe for a reachable native directory picker and, if found, open it.
 * Returns the chosen absolute dir, or null if the user cancelled OR no native
 * dialog API is reachable in this Obsidian/Electron build.
 *
 * We try, in order, the renderer-reachable paths that have appeared across
 * Obsidian/Electron versions. Each is fully guarded — a throw or undefined at any
 * step just moves to the next, and exhausting them returns null so the caller can
 * fall back to the paste-path modal. `showOpenDialog` (async, main-process
 * marshalled) is preferred; `showOpenDialogSync` is the older renderer form.
 */
async function pickDirectoryNative(): Promise<string | null> {
	type DialogLike = {
		showOpenDialog?: (opts: unknown) => Promise<{ canceled: boolean; filePaths: string[] }>;
		showOpenDialogSync?: (opts: unknown) => string[] | undefined;
	};
	const opts = {
		title: "Choose export destination (e.g. your Atlas root)",
		properties: ["openDirectory", "createDirectory"],
	};

	const candidates: (() => DialogLike | undefined)[] = [
		// Modern main-process dialog via @electron/remote, IF a host bundles it.
		() => tryRequire("@electron/remote")?.dialog as DialogLike | undefined,
		// Legacy renderer `remote` (gone in current Electron, kept for old hosts).
		() => tryRequire("electron")?.remote?.dialog as DialogLike | undefined,
		// Some Obsidian builds expose electron on window with a remote bridge.
		() => (window as unknown as { electron?: { remote?: { dialog?: DialogLike } } })
			.electron?.remote?.dialog,
		// Direct renderer dialog (present in a few Electron configurations).
		() => tryRequire("electron")?.dialog as DialogLike | undefined,
	];

	for (const get of candidates) {
		let dialog: DialogLike | undefined;
		try {
			dialog = get();
		} catch {
			continue;
		}
		if (!dialog) continue;
		try {
			if (typeof dialog.showOpenDialog === "function") {
				const res = await dialog.showOpenDialog(opts);
				if (res.canceled || res.filePaths.length === 0) return null;
				return res.filePaths[0];
			}
			if (typeof dialog.showOpenDialogSync === "function") {
				const paths = dialog.showOpenDialogSync(opts);
				return paths && paths.length > 0 ? paths[0] : null;
			}
		} catch {
			// This dialog surfaced but failed to open — try the next candidate.
			continue;
		}
	}
	return null;
}

/** require() that never throws — returns undefined if the module isn't present. */
function tryRequire(id: string): any {
	try {
		return require(id);
	} catch {
		return undefined;
	}
}

/** World picker (export copy). */
export class WorldPickModal extends Modal {
	constructor(
		app: App,
		private worlds: string[],
		private onPick: (world: string) => void,
		private words = {
			title: "Export as OnlyWorlds folder",
			text: "Pick a world to export as a conformant OnlyWorlds folder.",
			button: "Export",
		}
	) {
		super(app);
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.createEl("h2", { text: this.words.title });
		contentEl.createEl("p", {
			text: this.words.text,
			cls: "ow-dialog-small",
		});
		for (const world of this.worlds) {
			new Setting(contentEl).setName(world).addButton((b) =>
				b
					.setButtonText(this.words.button)
					.setCta()
					.onClick(() => {
						this.close();
						this.onPick(world);
					})
			);
		}
	}

	onClose() {
		this.contentEl.empty();
	}
}

/**
 * Destination picker (R1): choose IN THE VAULT (default) or an external folder.
 * The external branch is desktop-only — hidden on mobile (Platform.isMobile),
 * which has no Atlas and no reachable OS picker. Choosing external opens the
 * native picker, falling back to a paste-path modal if none is reachable.
 */
class DestinationPickModal extends Modal {
	/** The records switch (off by default; shown only when the world's records call for one). */
	private includePrivate = false;

	constructor(
		app: App,
		/** What the switch asks about: private producers, or an unreadable RECORDS.json (vault/records.ts recordsOption). */
		private recordsOption: RecordsOption | null,
		private onPick: (dest: ExportDestination, opts: ExportOptions) => void
	) {
		super(app);
	}

	private pick(dest: ExportDestination): void {
		this.onPick(dest, { includePrivateRecords: this.includePrivate });
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.createEl("h2", { text: "Where should the folder go?" });

		const option = this.recordsOption;
		if (option) {
			new Setting(contentEl)
				.setName(option.kind === "private" ? INCLUDE_PRIVATE_RECORDS : INCLUDE_EVERY_RECORD)
				.setDesc(recordsSwitchDesc(option))
				.addToggle((t) => t.setValue(false).onChange((v) => (this.includePrivate = v)));
		}

		new Setting(contentEl)
			.setName("In the vault (default)")
			.setDesc("Writes under OW-folder-export/ in this vault. Move it into your Atlas root after.")
			.addButton((b) =>
				b
					.setButtonText("Use vault")
					.setCta()
					.onClick(() => {
						this.close();
						this.pick({ kind: "vault" });
					})
			);

		if (!Platform.isMobile) {
			new Setting(contentEl)
				.setName("Choose a folder…")
				.setDesc(
					"Write straight into a folder you pick — point it at your Atlas root " +
						"(…/onlyworlds-atlas/) for a one-step handoff."
				)
				.addButton((b) =>
					b.setButtonText("Choose folder").onClick(() => {
						this.close();
						void this.chooseExternal();
					})
				);
		}
	}

	private async chooseExternal(): Promise<void> {
		const dir = await pickDirectoryNative();
		if (dir) {
			this.pick({ kind: "external", dir });
			return;
		}
		// No native picker reachable (or cancelled) — offer the paste-path modal.
		new PastePathModal(this.app, (typed) => this.pick({ kind: "external", dir: typed })).open();
	}

	onClose() {
		this.contentEl.empty();
	}
}

/**
 * Fallback when no native directory picker is reachable: the user pastes an
 * absolute path. Empty input cancels. No path validation here — the external
 * sink's fs write surfaces any bad path as a clear failure Notice.
 */
class PastePathModal extends Modal {
	private value = "";
	constructor(app: App, private onSubmit: (dir: string) => void) {
		super(app);
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.createEl("h2", { text: "Paste destination folder" });
		contentEl.createEl("p", {
			text:
				"No system folder picker was available. Paste the ABSOLUTE path of the " +
				"destination folder (e.g. your Atlas root).",
			cls: "ow-dialog-small",
		});

		new Setting(contentEl).setName("Absolute path").addText((t) => {
			t.setPlaceholder("C:\\Users\\you\\Desktop\\TESTOWFOLDER\\onlyworlds-atlas");
			t.onChange((v) => (this.value = v.trim()));
			t.inputEl.addClass("ow-full-width");
		});

		new Setting(contentEl)
			.addButton((b) =>
				b
					.setButtonText("Write here")
					.setCta()
					.onClick(() => {
						if (!this.value) {
							new Notice("Enter an absolute path, or cancel.");
							return;
						}
						this.close();
						this.onSubmit(this.value);
					})
			)
			.addButton((b) => b.setButtonText("Cancel").onClick(() => this.close()));
	}

	onClose() {
		this.contentEl.empty();
	}
}

/** End-of-run report. */
export class ExportReportModal extends Modal {
	constructor(
		app: App,
		private world: string,
		private dest: { kind: "vault" | "external" | "web"; display: string },
		private writtenCount: number,
		private failed: { path: string; reason: string }[],
		private hidden = 0,
		/** The world id's line (a mint, or a server id not recorded yet; ExportFolderCommand.worldIdFor). */
		private idNote: string | null = null,
		/** What happened to the world's records (vault/records.ts recordsReportLines). */
		private recordsLines: string[] = [],
		/** One line per written note that lost a link (droppedLinksLine), after the Skipped list with the sentence that explains them. */
		private linkLines: string[] = []
	) {
		super(app);
	}

	/** The report of a world handed to the browser (Commands/SeeOnWebCommand.ts): no folder was written, so it names none. */
	static forWeb(app: App, world: string, packed: PackedWorld): ExportReportModal {
		const records = packed.records?.leftOut ?? [];
		const recordsLines = records.length > 0 ? [`Records left out: ${records.join(", ")}. Export as OnlyWorlds folder can carry them.`] : [];
		return new ExportReportModal(app, world, { kind: "web", display: "" }, 0, packed.failed, packed.hidden, packed.idNote, recordsLines, packed.linkLines);
	}

	onOpen() {
		const { contentEl } = this;
		const web = this.dest.kind === "web";
		contentEl.empty();
		contentEl.createEl("h2", { text: web ? `Left out — ${this.world}` : `Exported — ${this.world}` });

		const summary = contentEl.createEl("ul");
		if (!web) summary.createEl("li", { text: `${this.writtenCount} files written (incl. world.json)` });
		summary.createEl("li", { text: `${this.failed.length} notes or links skipped (each with its reason below)` });
		if (this.hidden > 0) {
			summary.createEl("li", { text: `${this.hidden} note${this.hidden === 1 ? "" : "s"} hidden by the world's owner, not exported` });
		}
		if (this.idNote) summary.createEl("li", { text: this.idNote });
		for (const line of this.recordsLines) summary.createEl("li", { text: line });

		if (!web) {
			const where = contentEl.createEl("p");
			where.createEl("strong", { text: "Folder: " });
			where.appendText(this.dest.display);
		}

		const next = contentEl.createEl("p", { cls: "ow-dialog-small" });
		if (web) {
			next.appendText("The rest of the world is ready in your browser. Mend these notes and run See it on the web again to take them along.");
		} else if (this.dest.kind === "external") {
			next.appendText("Open Atlas to see it — if you wrote into your Atlas root, it appears on next open.");
		} else {
			next.appendText(
				"To open in Atlas: move this folder into your Atlas root, or re-run export " +
					"and choose that folder directly. (The folder is self-contained — " +
					"world.json + elements/.)"
			);
		}

		if (this.failed.length > 0) {
			contentEl.createEl("h3", { text: "Skipped" });
			const list = contentEl.createEl("ul");
			for (const f of this.failed) list.createEl("li", { text: `${f.path} — ${f.reason}` });
		}

		if (this.linkLines.length > 0) {
			contentEl.createEl("h3", { text: "Links left out" });
			contentEl.createEl("p", {
				text: web
					? "These notes went along without those fields. Your notes keep the links: create the note, correct the link or rename one of the notes, then run See it on the web again."
					: droppedLinksTrailer("export"),
				cls: "ow-dialog-small",
			});
			const list = contentEl.createEl("ul");
			for (const line of this.linkLines.slice(0, 20)) list.createEl("li", { text: line });
			if (this.linkLines.length > 20) list.createEl("li", { text: `and ${this.linkLines.length - 20} more notes (all named in the developer console)` });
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
