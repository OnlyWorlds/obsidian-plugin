import { App, normalizePath } from "obsidian";
import type { HeldLinks } from "./held-links-core";

/**
 * `.ow-held-links.json` inside a world folder: per element id, the ids each link field held when its note was last pulled or
 * saved (held-links-core.ts says what Save and Upload do with them). Written by Download (each note it writes), by every Save
 * and Upload that lands, and cleared by Delete, a create, a hidden stub, Paste and Import; read by Save and Upload. Adapter I/O
 * only, like the change_seq index (change-seq-index.ts): a dot file fires no vault event and no auto-sync, and writes to one
 * world's file are queued one after another. A missing or unreadable file is an empty one: no record means every link field
 * that differs from the world is sent, as before the record existed.
 */
export type HeldLinksRecord = Record<string, HeldLinks>;

function filePath(world: string): string {
	return normalizePath(`OnlyWorlds/Worlds/${world}/.ow-held-links.json`);
}

function clean(parsed: unknown): HeldLinksRecord {
	const out: HeldLinksRecord = {};
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return out;
	for (const [id, fields] of Object.entries(parsed as Record<string, unknown>)) {
		if (!fields || typeof fields !== "object" || Array.isArray(fields)) continue;
		const entry: HeldLinks = {};
		for (const [key, ids] of Object.entries(fields as Record<string, unknown>)) {
			if (Array.isArray(ids) && ids.every((i) => typeof i === "string")) entry[key] = ids;
		}
		out[id] = entry;
	}
	return out;
}

/** The world's record, or an empty one when absent or unreadable. */
export async function readHeldLinks(app: App, world: string): Promise<HeldLinksRecord> {
	const path = filePath(world);
	try {
		if (!(await app.vault.adapter.exists(path))) return {};
		return clean(JSON.parse(await app.vault.adapter.read(path)));
	} catch {
		return {};
	}
}

const queues = new WeakMap<App, Map<string, Promise<void>>>();

/**
 * Record the held links of elements: an object sets the id's entry, null clears it. The file is written only when an entry
 * changes. Queued per world; never throws (a failed write is logged, and the element then has no record, so its link fields
 * are sent as before).
 */
export function recordHeldLinks(app: App, world: string, entries: Record<string, HeldLinks | null>): Promise<void> {
	if (Object.keys(entries).length === 0) return Promise.resolve();
	let byWorld = queues.get(app);
	if (!byWorld) {
		byWorld = new Map();
		queues.set(app, byWorld);
	}
	const prev = byWorld.get(world) ?? Promise.resolve();
	const next = prev.then(async () => {
		try {
			const index = await readHeldLinks(app, world);
			let changed = false;
			for (const [id, links] of Object.entries(entries)) {
				if (links === null) {
					if (id in index) {
						delete index[id];
						changed = true;
					}
				} else if (JSON.stringify(index[id]) !== JSON.stringify(links)) {
					index[id] = links;
					changed = true;
				}
			}
			if (changed) await app.vault.adapter.write(filePath(world), JSON.stringify(index, null, 1) + "\n");
		} catch (error) {
			console.error(`OnlyWorlds: could not record the held links for ${world}`, error);
		}
	});
	byWorld.set(world, next);
	return next;
}
