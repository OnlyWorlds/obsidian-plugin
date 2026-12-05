import { App, normalizePath } from "obsidian";
import { readFolderSidecar } from "./folder-sidecar";
import { buildWorldJson, pluginProducer, serverWorldId } from "./world-json";

/**
 * The world's own `world.json`, written into the world's folder at every pull that changed the world (the Markdown profile,
 * point 10: a vault without it has no world's folder, and the plugin is the only writer of it).
 *
 * It is built from what the pull just recorded, the sidecar's server block (`GET /world`'s body as served), the way
 * the folder export builds the same file but with no World.md line read: a line a person edited in World.md is not
 * the world the server holds, and the pull does not carry it. It never holds an `api` block or a key. A world with
 * no server world recorded gets none: a world made in the vault is not a pulled one.
 *
 * Adapter I/O: the file sits in the world's folder beside World.md, outside Elements/, so no note listener reads it.
 * The Import folder picker passes over a folder that holds `.ow-world-id` (the pulled world's own) unless element JSON
 * sits under its elements/ or spatial/, so this file never makes the world offer itself for import.
 */
export function worldJsonPath(world: string): string {
	return normalizePath(`OnlyWorlds/Worlds/${world}/world.json`);
}

/** True when two world.json bodies differ at most in `source.at`, the pull's clock. */
function sameButForClock(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
	const bare = (o: Record<string, unknown>): string => {
		const src = o.source && typeof o.source === "object" && !Array.isArray(o.source) ? { ...(o.source as Record<string, unknown>) } : o.source;
		if (src && typeof src === "object") delete (src as Record<string, unknown>).at;
		return JSON.stringify({ ...o, source: src });
	};
	return bare(a) === bare(b);
}

/** Write the world's world.json from the sidecar's server block. Returns false when there is no server world to write. */
export async function writeWorldJsonFile(
	app: App,
	world: string,
	manifest: { id?: unknown; version?: unknown } | null | undefined,
	now: string = new Date().toISOString()
): Promise<boolean> {
	const sidecar = await readFolderSidecar(app, world);
	const id = serverWorldId(sidecar.server);
	if (!id || !sidecar.server) return false;
	const json = buildWorldJson({
		worldId: id,
		worldName: world,
		worldMd: null,
		kept: null,
		server: sidecar.server,
		producer: pluginProducer(manifest),
		exportedAt: now,
	});
	const path = worldJsonPath(world);
	// Written again only when the world changed: `source.at` is the pull's clock, so a pull of an unchanged world
	// would rewrite the file (a changed file for a git vault or a sync tool) and say nothing new.
	try {
		if (await app.vault.adapter.exists(path)) {
			const held = JSON.parse(await app.vault.adapter.read(path)) as Record<string, unknown>;
			if (sameButForClock(held, json)) return true;
		}
	} catch {
		// unreadable or not JSON: it is replaced below
	}
	await app.vault.adapter.write(path, JSON.stringify(json, null, 2) + "\n");
	return true;
}
