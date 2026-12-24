/**
 * Upload world on a world kept only in the vault (found on a phone, 3.38.3): it asked for a PIN the person does not
 * have, then said the upload would overwrite a world on onlyworlds.com that does not exist.
 */
import "./support/obsidian-shim"; // MUST stay first: routes `obsidian` to the mock
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeApp, __notices } from "./support/obsidian-mock";
import { ExportWorldCommand } from "../Commands/ExportWorldCommand";
import { LOCAL_WORLD_SYNC_MESSAGE } from "../vault/world-key";

const worldNote = (key: string) => `# World Overview: W\n\n- **API Key:** ${key}\n`;

async function vaultOf(worlds: Record<string, string>, active: string, pin: string | null = null) {
	const { app, vault } = makeApp();
	for (const [name, key] of Object.entries(worlds)) await vault.seed(`OnlyWorlds/Worlds/${name}/World.md`, worldNote(key));
	let asked = 0;
	const plugin = { settings: { apiKey: "" }, pinCache: { get: async () => { asked++; return pin; } } };
	const command = new ExportWorldCommand(app as never, {} as never, { getWorldName: async () => active } as never, plugin as never);
	__notices.length = 0;
	return {
		command,
		pick: (w: string) => (command as unknown as { runExport(pin: number, w: string): Promise<void> }).runExport(1234, w),
		asked: () => asked,
	};
}

test("★ Upload world in a vault of local-only worlds asks no PIN and says how to take one online", async () => {
	const t = await vaultOf({ Mine: "local", Other: "Local" }, "Mine");
	await t.command.execute();
	assert.equal(t.asked(), 0, "a PIN was asked of a person who has none");
	assert.deepEqual([...__notices], [LOCAL_WORLD_SYNC_MESSAGE]);
});

test("★ a local-only world picked beside an online one gets no overwrite preview", async () => {
	const t = await vaultOf({ Mine: "local", Online: "ow_w_0123456789" }, "Online");
	await t.pick("Mine");
	assert.deepEqual([...__notices], [LOCAL_WORLD_SYNC_MESSAGE]);
});

test("a vault with an online world still goes on to the PIN", async () => {
	const t = await vaultOf({ Mine: "local", Online: "ow_w_0123456789" }, "Online");
	await t.command.execute().catch(() => {}); // past the PIN the picker may need a real DOM
	assert.equal(t.asked(), 1);
	assert.ok(!__notices.includes(LOCAL_WORLD_SYNC_MESSAGE));
});

test("★ with a PIN kept and a local-only world active beside an online one, the upload is not started on the local one", async () => {
	const t = await vaultOf({ Mine: "local", Online: "ow_w_0123456789" }, "Mine", "1234");
	await t.command.execute().catch(() => {}); // the picker may need a real DOM
	assert.ok(!__notices.includes(LOCAL_WORLD_SYNC_MESSAGE), "it went straight to the local world");
});
