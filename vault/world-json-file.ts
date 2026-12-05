import { App, normalizePath } from "obsidian";
import { readFolderSidecar } from "./folder-sidecar";
import { buildWorldJson, pluginProducer, serverWorldId } from "./world-json";

/**
 * The world's own `world.json`, written into the world's folder at every pull (the Markdown profile, point 10:
 * a vault without it has no world's folder, and the plugin is the only writer of it).
 *
 * It is built from what the pull just recorded, the sidecar's server block (`GET /world`'s body as served), the way
 * the folder export builds the same file but with no World.md line read: a line a person edited in World.md is not
 * the world the server holds, and the pull does not carry it. It never holds an `api` block or a key. A world with
 * no server world recorded gets none: a world made in the vault is not a pulled one.
 *
 * Adapter I/O: the file sits in the world's folder beside World.md, outside Elements/, so no note listener reads it.
 * The Import folder picker passes over a folder that holds `.ow-world-id` (the pulled world's own), so this file
 * never makes the world offer itself for import.
 */
export function worldJsonPath(world: string): string {
	return normalizePath(`OnlyWorlds/Worlds/${world}/world.json`);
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
	await app.vault.adapter.write(worldJsonPath(world), JSON.stringify(json, null, 2) + "\n");
	return true;
}
