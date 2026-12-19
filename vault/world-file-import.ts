/**
 * A world file (`.owworld`, folder format spec §4.7) opened for the folder import: PURE logic, NO Obsidian imports
 * (unit-tested under plain `node --test`).
 *
 * The file is read by the SDK's own reader (`readWorldFile`), never a second parser: it runs every check of §4.7 on
 * names, kinds, methods and sizes before it inflates anything, strips one top folder, and cuts `world.json`'s `api`
 * block, so no key reaches the vault. This module only sorts what the reader returns into the three parts the folder
 * import reads from a folder in the vault (world.json, the element files, `records/`) and names, by its first
 * segment, everything else the file held (a `media/`, a tool's dot-folder), which the folder import never reads and
 * the report says was left out.
 */
import { readWorldFile, OwWorldFileError } from "@onlyworlds/sdk";
import type { RecordFile } from "./records";

/** The parts of a world file the folder import reads. */
export interface WorldFileParts {
	/** world.json's text as the file holds it, without `api`. */
	worldJson: string;
	/** Element files under `elements/` or the legacy `spatial/`, each relative to the world's folder, as text. */
	elements: { rel: string; text: string }[];
	/** `records/` byte for byte, each `rel` starting `records/`. */
	records: RecordFile[];
	/** The first segment of every other entry the file held (`media/`, `.atlas/`, `notes.txt`), sorted, each once. */
	leftOut: string[];
}

/**
 * An element file of a world folder, by its path relative to the folder (spec §4: a reader SHOULD accept the legacy
 * `spatial/` beside `elements/`). The name decides, as `isFolderElementFile` decides it in the vault: `.json` exactly.
 */
export function isElementRel(rel: string): boolean {
	return rel.endsWith(".json") && (rel.startsWith("elements/") || rel.startsWith("spatial/"));
}

/** What the folder import reads: world.json, the element files, records/. */
function isRead(rel: string): boolean {
	return rel === "world.json" || isElementRel(rel) || rel.startsWith("records/");
}

/** Why a world file was refused, as the end of "Nothing was imported: …", from the reader's own cause. */
export function worldFileRefusal(e: unknown): string {
	if (!(e instanceof OwWorldFileError)) return `the file could not be read (${e instanceof Error ? e.message : String(e)})`;
	switch (e.reason) {
		case "not_openable":
			return "the file is not a world file, or it is damaged (it does not open as a zip)";
		case "not_a_world":
			return e.worldFault === "too_deep"
				? "the file's world.json nests more than 200 levels deep"
				: "the file holds no world (no world.json with an id that reads)";
		case "more_than_one":
			return "the file holds more than one world";
		case "too_big":
		case "too_many":
			return "the file is larger than a world file may be";
		case "name_case":
			return `the file names world.json, elements/ or spatial/ in another case (${e.message})`;
		default:
			return `the file holds an entry a world file may not hold (${e.message})`;
	}
}

/** Read a world file's bytes into the folder import's parts. Throws the reader's `OwWorldFileError` unchanged. */
export function readWorldFileParts(bytes: Uint8Array): WorldFileParts {
	const left = new Set<string>();
	const read = readWorldFile(bytes, {
		skip: (rel) => {
			if (isRead(rel)) return false;
			left.add(rel.includes("/") ? rel.slice(0, rel.indexOf("/") + 1) : rel);
			return true;
		},
	});
	const decode = (data: Uint8Array) => new TextDecoder("utf-8").decode(data);
	let worldJson: string | null = null;
	const elements: { rel: string; text: string }[] = [];
	const records: RecordFile[] = [];
	for (const f of read.files) {
		if (f.path === "world.json") worldJson = decode(f.data);
		else if (isElementRel(f.path)) elements.push({ rel: f.path, text: decode(f.data) });
		else if (f.path.startsWith("records/")) records.push({ rel: f.path, data: f.data });
	}
	// The reader returns world.json whenever it returns at all (not_a_world otherwise); its parsed copy is the fallback.
	if (worldJson === null) worldJson = JSON.stringify(read.world);
	return { worldJson, elements, records, leftOut: [...left].sort() };
}
