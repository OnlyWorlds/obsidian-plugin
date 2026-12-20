import { App, normalizePath } from "obsidian";
import { isOsJunkPath, RECORDS_DIR, type RecordFile } from "./records";

/**
 * Where a world's `records/` lives in the vault: inside the
 * world's folder, as `OnlyWorlds/Worlds/<world>/records/`, the same tree the
 * folder had, so the person sees their records beside World.md and Elements/,
 * a world renamed or moved in the vault takes them along, and the export finds
 * them where the import put them.
 *
 * Adapter I/O only, as bytes (readBinary/writeBinary): nothing is decoded,
 * re-encoded or renamed, so every record arrives and leaves byte for byte.
 * The adapter and not the vault: a producer's dot-files (`records/lab/.cursor`)
 * are files Obsidian's index never lists, and only the adapter reads, lists and
 * writes them. No other part of the plugin reads under `records/` (element
 * scans look under `Elements/`).
 */
export function worldRecordsRoot(world: string): string {
	return normalizePath(`OnlyWorlds/Worlds/${world}/${RECORDS_DIR}`);
}

/**
 * True when the vault path is a symbolic link (desktop: `lstat` on its real path). Obsidian lists and reads through a link, so a
 * `records/` entry that links to a file elsewhere on the disk would be copied into the world and sent on in an export. On mobile,
 * or where the adapter has no disk path, the check cannot be made and this answers false.
 */
export function isSymlink(app: App, path: string): boolean {
	const adapter = app.vault.adapter as { getFullPath?: (p: string) => string };
	if (typeof adapter.getFullPath !== "function" || typeof require !== "function") return false;
	try {
		const fs = require("fs") as typeof import("fs");
		return fs.lstatSync(adapter.getFullPath(path)).isSymbolicLink();
	} catch {
		return false;
	}
}

/**
 * Every file under `root`, recursively, dot-files included, as full vault paths sorted by code unit. A link (a file or a
 * folder) is not followed: it is left out, and pushed to `links` when the caller asks for them.
 */
export async function listTree(app: App, root: string, links?: string[]): Promise<string[]> {
	const out: string[] = [];
	const walk = async (dir: string): Promise<void> => {
		const listed = await app.vault.adapter.list(dir);
		for (const f of listed.files) {
			if (isSymlink(app, f)) links?.push(normalizePath(f));
			else out.push(f);
		}
		for (const sub of listed.folders) {
			if (isSymlink(app, sub)) links?.push(normalizePath(sub));
			else await walk(sub);
		}
	};
	if (!(await app.vault.adapter.exists(root))) return [];
	// The root itself may be the link (a `records/` that points elsewhere): nothing under it is read.
	if (isSymlink(app, normalizePath(root))) {
		links?.push(normalizePath(root));
		return [];
	}
	await walk(normalizePath(root));
	links?.sort();
	return out.map((p) => normalizePath(p)).sort();
}

/**
 * The records under `root` (a folder's or a world's `records/`), each as
 * `records/<...>` relative to root's parent, its bytes as stored. `__MACOSX`, `.DS_Store` and `Thumbs.db` at any depth
 * are left out unread (`isOsJunkPath`). A link in the tree is left out, never followed;
 * `links` receives each one's vault path.
 */
export async function readRecordsTree(app: App, root: string, links?: string[]): Promise<RecordFile[]> {
	const base = normalizePath(root);
	const files: RecordFile[] = [];
	const left: string[] = links ?? [];
	const paths = await listTree(app, base, left);
	// A link named like an operating system's file is that file: ignored, not named as a link left out. Only links under
	// this root are judged: an entry the caller put in the list before is its own.
	const kept = left.filter((l) => !(l.startsWith(`${base}/`) && isOsJunkPath(`${RECORDS_DIR}/${l.slice(base.length + 1)}`)));
	left.splice(0, left.length, ...kept);
	// A manifest that is a link cannot be read as the world's own: left out it would read as "no manifest", and every private
	// producer would travel. The records are not read at all until the link is replaced by the file itself.
	if (left.includes(`${base}/RECORDS.json`)) {
		throw new Error("records/RECORDS.json is a link to another place on the disk: replace it with the file itself, and nothing private is sent by guess");
	}
	for (const path of paths) {
		const rel = `${RECORDS_DIR}/${path.slice(base.length + 1)}`;
		// An operating system's own files are never part of a world (spec §4.7 OW-4): not read, so neither the folder
		// import nor the export carries one, whatever an older import left in the vault.
		if (isOsJunkPath(rel)) continue;
		files.push({ rel, data: new Uint8Array(await app.vault.adapter.readBinary(path)) });
	}
	return files;
}

/** Make `dir` and every missing parent, one segment at a time, through the adapter (a dot-folder too). */
export async function ensureAdapterDir(app: App, dir: string): Promise<void> {
	const norm = normalizePath(dir);
	if (!norm || norm === "/") return;
	let cur = "";
	for (const seg of norm.split("/")) {
		cur = cur ? `${cur}/${seg}` : seg;
		if (!(await app.vault.adapter.exists(cur))) await app.vault.adapter.mkdir(cur);
	}
}

/** Write record files under `parent` (each at `<parent>/<rel>`), byte for byte. */
export async function writeRecordFiles(app: App, parent: string, files: RecordFile[]): Promise<void> {
	for (const f of files) {
		const full = normalizePath(`${parent}/${f.rel}`);
		await ensureAdapterDir(app, full.substring(0, full.lastIndexOf("/")));
		await app.vault.adapter.writeBinary(full, f.data.slice().buffer);
	}
}
