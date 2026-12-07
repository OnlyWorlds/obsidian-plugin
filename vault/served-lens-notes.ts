import { App, normalizePath } from "obsidian";

/**
 * `.ow-lens-notes.json` inside a world folder: per lens id, the keys of the notes its note held when it was last pulled or saved
 * (served-lens-notes-core.ts says what a save does with them). Written by Download (each lens note it writes) and by every Save
 * that lands; read by Save only. Adapter I/O only, like the change_seq index (change-seq-index.ts): a dot file fires no vault event
 * and no auto-sync, and writes to one world's file are queued one after another. A missing or unreadable file is an empty one: no
 * record means no null is sent, which leaves a note in the world, never takes one out.
 */
export type ServedLensNotes = Record<string, string[]>;

function filePath(world: string): string {
	return normalizePath(`OnlyWorlds/Worlds/${world}/.ow-lens-notes.json`);
}

function clean(parsed: unknown): ServedLensNotes {
	const out: ServedLensNotes = {};
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return out;
	for (const [id, keys] of Object.entries(parsed as Record<string, unknown>)) {
		if (Array.isArray(keys) && keys.every((k) => typeof k === "string")) out[id] = keys as string[];
	}
	return out;
}

/** The world's record, or an empty one when absent or unreadable. */
export async function readServedLensNotes(app: App, world: string): Promise<ServedLensNotes> {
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
 * Record the served keys of lenses: an array sets the id's entry, null clears it. The file is written only when an entry changes.
 * Queued per world; never throws (a failed write is logged, and the lens then has no record, so no null is sent for it).
 */
export function recordServedLensNotes(app: App, world: string, entries: Record<string, string[] | null>): Promise<void> {
	if (Object.keys(entries).length === 0) return Promise.resolve();
	let byWorld = queues.get(app);
	if (!byWorld) {
		byWorld = new Map();
		queues.set(app, byWorld);
	}
	const prev = byWorld.get(world) ?? Promise.resolve();
	const next = prev.then(async () => {
		try {
			const index = await readServedLensNotes(app, world);
			let changed = false;
			for (const [id, keys] of Object.entries(entries)) {
				if (keys === null) {
					if (id in index) {
						delete index[id];
						changed = true;
					}
				} else if (JSON.stringify(index[id]) !== JSON.stringify(keys)) {
					index[id] = keys;
					changed = true;
				}
			}
			if (changed) await app.vault.adapter.write(filePath(world), JSON.stringify(index, null, 1) + "\n");
		} catch (error) {
			console.error(`OnlyWorlds: could not record the served lens notes for ${world}`, error);
		}
	});
	byWorld.set(world, next);
	return next;
}
