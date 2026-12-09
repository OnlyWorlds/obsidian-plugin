/**
 * The plugin names itself to keel (OW Obsidian #2811; Keel #2810 counts worlds written by a client
 * that is not ours, and an unnamed client reads as a stranger's tool). Every request V2Client sends
 * carries `X-OW-Client: obsidian`: the name is the client's claim about itself, lower case letters,
 * digits and hyphens, 1 to 32 characters, no version (keel's rule). Header only: no permission and
 * no door changes with it.
 */
import "./support/obsidian-shim"; // MUST stay first: routes `obsidian` to the mock
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setRequestUrl, __requests } from "./support/obsidian-mock";
import { V2Client, CLIENT_NAME } from "../client-v2";

const ID = "0199c000-0000-7000-8000-0000000000e1";

function headerOf(r: { headers?: Record<string, string> }, name: string): string | undefined {
	const h = r.headers ?? {};
	const k = Object.keys(h).find((x) => x.toLowerCase() === name.toLowerCase());
	return k === undefined ? undefined : h[k];
}

test("★ the name follows keel's rule and is the one the plugin is known by", () => {
	assert.equal(CLIENT_NAME, "obsidian");
	assert.match(CLIENT_NAME, /^[a-z0-9-]{1,32}$/);
});

test("★ every method of V2Client sends X-OW-Client: obsidian, reads and writes alike", async () => {
	const c = new V2Client("ow_k_test", "1234");
	const calls: Array<[string, () => Promise<unknown>]> = [
		["getWorld", () => c.getWorld()],
		["patchWorld", () => c.patchWorld({ name: "x" })],
		["get", () => c.get("character", ID)],
		["create", () => c.create("character", { id: ID, name: "Kolyan" })],
		["update", () => c.update("character", ID, { name: "Kolyan" })],
		["deleteElement", () => c.deleteElement("character", ID)],
		["me", () => c.me()],
		["bulkCreate", () => c.bulkCreate([{ type: "character", element: { id: ID, name: "Kolyan" } }])],
		["changesPage", () => c.changesPage()],
	];
	for (const [name, call] of calls) {
		__requests.length = 0;
		setRequestUrl(() => ({ status: 200, json: {} }));
		try {
			await call();
		} catch {
			/* a shape the empty answer does not fit: the request was still sent and recorded */
		}
		assert.ok(__requests.length >= 1, `${name} sent no request`);
		for (const r of __requests) {
			assert.equal(headerOf(r, "X-OW-Client"), "obsidian", `${name}: ${r.method} ${r.url} carries no X-OW-Client: obsidian`);
		}
	}
});

test("the key and the pin are still sent beside it, and no other header is added", async () => {
	__requests.length = 0;
	setRequestUrl(() => ({ status: 200, json: {} }));
	await new V2Client("ow_k_test", "1234").getWorld().catch(() => undefined);
	const h = __requests[0].headers ?? {};
	assert.deepEqual(Object.keys(h).map((k) => k.toLowerCase()).sort(), ["api-key", "api-pin", "content-type", "x-ow-client"]);
});

test("V2Client has one place that calls requestUrl (so one header covers every method)", () => {
	const src = readFileSync(join(__dirname, "..", "..", "client-v2.ts"), "utf8");
	assert.equal((src.match(/await requestUrl\(/g) ?? []).length, 1);
});
