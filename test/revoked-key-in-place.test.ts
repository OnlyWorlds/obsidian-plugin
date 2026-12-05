/**
 * Download from the account, for a world the vault holds under a key revoked on onlyworlds.com: the new key replaces the
 * revoked one in that world's own World.md and the pull lands in that folder, instead of a second copy "Name (1)" beside
 * a folder that keeps the dead key. Both pieces of evidence are required: the folder's recorded server world id is the
 * world's, and its key answers 401 `key_revoked`. Anything less leaves every folder as it was and keeps the old way.
 * Every call goes through the mock's requestUrl, answered by `keel` below; nothing reaches the network.
 */
import "./support/obsidian-shim"; // MUST stay first: routes `obsidian` to the mock
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeApp, setRequestUrl, __requests, __notices, type MockRequest, type MockResponse } from "./support/obsidian-mock";
import type { AccountWorld } from "../account/account-api";
import { DownloadWorldCommand } from "../Commands/DownloadWorldCommand";
import { DEFAULT_SETTINGS, type OnlyWorldsPluginSettings } from "../settings/settings";
import type OnlyWorldsPlugin from "../main";

const V2 = "https://www.onlyworlds.com/api/v2";
const TOKEN = "ow_a_testtoken";
const OWNED = "019a0000-0000-7000-8000-0000000000a1";
const OTHER = "019a0000-0000-7000-8000-0000000000b2";
const CHAR = "019a0000-0000-7000-8000-0000000000d4";
const HYPERION: AccountWorld = { id: OWNED, name: "Hyperion", role: "owner", public_read: false, keys: [] };
const MINTED = "ow_w_minted_hyperion";
const OLD = "ow_w_old_hyperion";

const pathOf = (url: string): string => new URL(url).pathname.replace(/^\/api\/v2/, "").replace(/\/$/, "");
const refusal = (code: string): MockResponse => ({ status: 401, json: { error: { type: "authentication_error", code, message: "keel's own words" } } });

/**
 * keel: every key opens Hyperion except those named. `refused` answers a key's GET /world and /changes with a 401 of
 * that code; `broken` answers 500. The mint gives MINTED (id k1); a DELETE of a key answers 204.
 */
function keel(o: { refused?: Record<string, string>; broken?: string[] } = {}): void {
	setRequestUrl((r: MockRequest) => {
		const path = pathOf(r.url);
		const key = r.headers["API-Key"] ?? "";
		if (path === "/world" || path === "/changes") {
			if (o.refused?.[key]) return refusal(o.refused[key]);
			if (o.broken?.includes(key)) return { status: 500, json: { error: { message: "boom" } } };
		}
		if (r.method === "GET" && path === "/world") return { status: 200, json: { id: OWNED, name: "Hyperion", description: "", time_range_current: 0 } };
		if (r.method === "GET" && path === "/changes") {
			return {
				status: 200,
				json: {
					cursor: "c1",
					has_more: false,
					head: 1,
					changes: [{ op: "upsert", type: "character", id: CHAR, change_seq: 1, updated_at: "2026-10-16T00:00:00Z", element: { id: CHAR, name: "Hero of Hyperion" } }],
				},
			};
		}
		if (r.method === "POST" && path === `/account/worlds/${OWNED}/keys`) {
			return { status: 201, json: { id: "k1", name: "obsidian: Test Vault", last4: MINTED.slice(-4), scope: "WRITE", revoked: false, key: MINTED } };
		}
		if (r.method === "DELETE" && path.startsWith(`/account/worlds/${OWNED}/keys/`)) return { status: 204 };
		return { status: 599, json: { error: { message: `unstubbed ${r.method} ${path}` } } };
	});
}

function fakePlugin(app: unknown): OnlyWorldsPlugin {
	const settings: OnlyWorldsPluginSettings = { ...DEFAULT_SETTINGS, syncCursors: {}, accountToken: TOKEN, accountUsername: "tess" };
	return {
		app,
		settings,
		saveSettings: async () => {},
		autoSync: null,
		pinCache: { get: async () => { throw new Error("the PIN was asked"); }, clear: () => {} },
	} as unknown as OnlyWorldsPlugin;
}

const worldMdPath = (folder: string) => `OnlyWorlds/Worlds/${folder}/World.md`;
const keyIn = (vault: { contentAt(p: string): string | undefined }, folder: string): string | undefined =>
	/^- \*\*API Key:\*\* (.+)$/m.exec(vault.contentAt(worldMdPath(folder)) ?? "")?.[1]?.trim();
const deletes = () => __requests.filter((r) => r.method === "DELETE").map((r) => pathOf(r.url));
const mints = () => __requests.filter((r) => r.method === "POST" && pathOf(r.url) === `/account/worlds/${OWNED}/keys`);
const keysSentTo = (path: string) => __requests.filter((r) => r.url.startsWith(V2) && pathOf(r.url) === path).map((r) => r.headers["API-Key"]);

/** A vault holding Hyperion, downloaded with each of `keys` in turn (each a folder of its own), the id marker recorded. */
async function vaultHolding(keys: string[]) {
	const { app, vault } = makeApp();
	const cmd = new DownloadWorldCommand(app, { version: "test" }, fakePlugin(app));
	const folders: string[] = [];
	for (const k of keys) {
		keel();
		const f = await cmd.downloadWithKey(k, "");
		assert.ok(f, `the setup download with ${k}`);
		folders.push(f);
	}
	__notices.length = 0;
	return { app, vault, cmd, folders };
}

test("★ one folder holds the world under a revoked key: the new key replaces it in that World.md, the pull lands there, no 'Hyperion (1)'", async () => {
	const { vault, cmd } = await vaultHolding([OLD]);
	assert.equal(vault.dotfiles.get("OnlyWorlds/Worlds/Hyperion/.ow-world-id")?.includes(OWNED), true, "the setup recorded the id");
	keel({ refused: { [OLD]: "key_revoked" } });
	const out = await cmd.downloadAccountWorld(HYPERION);
	assert.equal(out, "Hyperion", __notices.join(" / "));
	assert.equal(keyIn(vault, "Hyperion"), MINTED);
	assert.equal(vault.getAbstractFileByPath("OnlyWorlds/Worlds/Hyperion (1)"), null, "a second copy was made");
	assert.equal(mints().length, 1);
	assert.deepEqual(deletes(), [], "nothing is revoked");
	// The pull ran with the new key (the GETs with the old one are the search for the folder).
	assert.ok(keysSentTo("/changes").length > 0);
	assert.ok(keysSentTo("/changes").every((k) => k === MINTED), JSON.stringify(keysSentTo("/changes")));
	assert.equal(keysSentTo("/world").at(-1), MINTED);
	assert.equal(vault.getMarkdownFiles().filter((f) => f.path.includes("Hero of Hyperion")).length, 1, "the note is not duplicated");
	assert.ok(__notices.includes("The revoked key in the World.md of Hyperion was replaced by a new key made for this vault."), JSON.stringify(__notices));
});

test("★ the World.md write fails: the minted key is revoked, the user is told, nothing is downloaded", async () => {
	const { vault, cmd } = await vaultHolding([OLD]);
	const modify = vault.modify.bind(vault);
	vault.modify = async (file, content) => {
		if (file.path === worldMdPath("Hyperion")) throw new Error("disk full");
		return modify(file, content);
	};
	keel({ refused: { [OLD]: "key_revoked" } });
	assert.equal(await cmd.downloadAccountWorld(HYPERION), null);
	assert.deepEqual(deletes(), [`/account/worlds/${OWNED}/keys/k1`]);
	assert.equal(keyIn(vault, "Hyperion"), OLD);
	assert.equal(vault.getAbstractFileByPath("OnlyWorlds/Worlds/Hyperion (1)"), null);
	assert.deepEqual(keysSentTo("/changes"), [], "a pull ran");
	assert.ok(
		__notices.includes("Hyperion was not downloaded: the revoked key in the World.md of Hyperion could not be replaced. The new key made for it was revoked."),
		JSON.stringify(__notices),
	);
});

test("★ the key is in World.md and the pull after it fails: the key is kept, not revoked", async () => {
	const { vault, cmd } = await vaultHolding([OLD]);
	keel({ refused: { [OLD]: "key_revoked" }, broken: [MINTED] });
	assert.equal(await cmd.downloadAccountWorld(HYPERION), null);
	assert.equal(keyIn(vault, "Hyperion"), MINTED);
	assert.deepEqual(deletes(), [], "a key a World.md holds was revoked");
});

test("a revoked key in a folder whose recorded id is another world's: that folder is untouched, the world comes down as before", async () => {
	const { vault, cmd } = await vaultHolding([OLD]);
	await vault.adapter.write("OnlyWorlds/Worlds/Hyperion/.ow-world-id", `world_id: ${OTHER}\nOnlyWorlds folder identity marker (do not edit).\n`);
	keel({ refused: { [OLD]: "key_revoked" } });
	assert.equal(await cmd.downloadAccountWorld(HYPERION), "Hyperion (1)");
	assert.equal(keyIn(vault, "Hyperion"), OLD);
	assert.equal(keyIn(vault, "Hyperion (1)"), MINTED);
	assert.ok(!__notices.some((n) => /was replaced/.test(n)));
});

test("a folder with no recorded id is no evidence: untouched", async () => {
	const { vault, cmd } = await vaultHolding([OLD]);
	vault.dotfiles.delete("OnlyWorlds/Worlds/Hyperion/.ow-world-id");
	keel({ refused: { [OLD]: "key_revoked" } });
	assert.equal(await cmd.downloadAccountWorld(HYPERION), "Hyperion (1)");
	assert.equal(keyIn(vault, "Hyperion"), OLD);
});

test("a 401 that is not key_revoked is no evidence: the folder is untouched", async () => {
	const { vault, cmd } = await vaultHolding([OLD]);
	keel({ refused: { [OLD]: "invalid_key" } });
	assert.equal(await cmd.downloadAccountWorld(HYPERION), "Hyperion (1)");
	assert.equal(keyIn(vault, "Hyperion"), OLD);
	assert.equal(keyIn(vault, "Hyperion (1)"), MINTED);
	assert.ok(!__notices.some((n) => /was replaced/.test(n)));
});

test("two folders hold the world under revoked keys: none is replaced (no guess), the world comes down as before", async () => {
	const OLD2 = "ow_w_old2_hyperion";
	const { vault, cmd, folders } = await vaultHolding([OLD, OLD2]);
	assert.deepEqual(folders, ["Hyperion", "Hyperion (1)"]);
	keel({ refused: { [OLD]: "key_revoked", [OLD2]: "key_revoked" } });
	assert.equal(await cmd.downloadAccountWorld(HYPERION), "Hyperion (2)");
	assert.equal(keyIn(vault, "Hyperion"), OLD);
	assert.equal(keyIn(vault, "Hyperion (1)"), OLD2);
	assert.equal(keyIn(vault, "Hyperion (2)"), MINTED);
	assert.ok(!__notices.some((n) => /was replaced/.test(n)));
});
