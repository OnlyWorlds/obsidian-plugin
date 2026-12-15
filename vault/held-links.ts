import { App, normalizePath } from "obsidian";
import type { HeldEntry, HeldLinks } from "./held-links-core";

/**
 * `.ow-held-links.json` inside a world folder: per element id, the ids each link field held when its note was last pulled or
 * saved, with the change_seq it was at then (held-links-core.ts says what Save and Upload do with them). Written by Download (each note it writes), by every Save
 * and Upload that lands, and cleared by Delete, a create, a hidden stub, Paste and Import; read by Save and Upload. Adapter I/O
 * only, like the change_seq index (change-seq-index.ts): a dot file fires no vault event and no auto-sync, and writes to one
 * world's file are queued one after another. A missing or unreadable file is an empty one, and an entry at another number than
 * the note's is none: no record means every link field that differs from the world is sent, as before the record existed.
 */
export type HeldLinksRecord = Record<string, HeldEntry>;

function filePath(world: string): string {
	return normalizePath(`OnlyWorlds/Worlds/${world}/.ow-held-links.json`);
}

function clean(parsed: unknown): HeldLinksRecord {
	const out: HeldLinksRecord = {};
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return out;
	for (const [id, raw] of Object.entries(parsed as Record<string, unknown>)) {
		const { seq, links, order } = (raw && typeof raw === "object" ? raw : {}) as { seq?: unknown; links?: unknown; order?: unknown };
		if (typeof seq !== "number" || !Number.isInteger(seq) || !links || typeof links !== "object" || Array.isArray(links)) continue;
		const held: HeldLinks = {};
		for (const [key, ids] of Object.entries(links as Record<string, unknown>)) {
			if (Array.isArray(ids) && ids.every((i) => typeof i === "string")) held[key] = ids;
		}
		// An order stands only beside the sorted ids it is an ordering of: any other is none, and the field is compared as a set.
		const ordered: HeldLinks = {};
		if (order && typeof order === "object" && !Array.isArray(order)) {
			for (const [key, ids] of Object.entries(order as Record<string, unknown>)) {
				const sorted = Object.prototype.hasOwnProperty.call(held, key) ? held[key] : undefined;   // an own entry only: `toString` is no field
				if (!Array.isArray(sorted) || !Array.isArray(ids) || !ids.every((i) => typeof i === "string")) continue;
				const once = [...new Set(ids)].sort();
				if (once.length === sorted.length && once.every((i, n) => i === sorted[n])) ordered[key] = ids;
			}
		}
		out[id] = Object.keys(ordered).length > 0 ? { seq, links: held, order: ordered } : { seq, links: held };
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
 * Record the held links of elements: an entry sets the id's, null clears it. The file is written only when an entry changes.
 * Queued per world; never throws. A failed write is logged and leaves the entry that was there, at the number it was written
 * at: once the note's number has moved past it, it is no record (heldAt), and the note's link fields are sent as before.
 */
export function recordHeldLinks(app: App, world: string, entries: Record<string, HeldEntry | null>): Promise<void> {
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
			for (const [id, entry] of Object.entries(entries)) {
				if (entry === null) {
					if (id in index) {
						delete index[id];
						changed = true;
					}
				} else if (JSON.stringify(index[id]) !== JSON.stringify(entry)) {
					index[id] = entry;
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
