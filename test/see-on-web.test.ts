/**
 * See it on the web: which request gets an answer, the page's own script against a stand-in browser, the real listener
 * (Node's http, a free port) and the command over the real export. Nothing here reaches the network.
 */
import "./support/obsidian-shim"; // MUST stay first: routes `obsidian` to the mock
import { test } from "node:test";
import assert from "node:assert/strict";
import * as http from "node:http";
import * as vm from "node:vm";
import { readWorldFile } from "@onlyworlds/sdk";
import { Platform, __modals, __notices, __requests, makeApp, setRequestUrl } from "./support/obsidian-mock";
import { ExportFolderCommand } from "../Commands/ExportFolderCommand";
import { ImportFolderCommand } from "../Commands/ImportFolderCommand";
import { SeeOnWebCommand, openInSystemBrowser } from "../Commands/SeeOnWebCommand";
import { readFolderSidecar, writeFolderSidecar } from "../vault/folder-sidecar";
import { BRING_ORIGIN, BRING_WAIT_MS, COMMON_HEADERS, PAGE_HTML, PAGE_SCRIPT, PAGE_WORDS, answerFor, worldFileName } from "../web/see-on-web-core";
import { serveWorld, type WorldToHandOver } from "../web/see-on-web-server";

// The installed @types/node (16) does not know afterEach.
const { afterEach } = require("node:test") as { afterEach(f: () => void): void };

/** What each test opened, closed after it whether it passed or not. */
const open: { close?(): void; stop?(): void }[] = [];
afterEach(() => {
	for (const o of open.splice(0)) (o.close ?? o.stop)?.call(o);
});
async function serve(world: WorldToHandOver, timeoutMs = 5_000) {
	const l = await serveWorld(world, { timeoutMs });
	open.push(l);
	return l;
}

const TOKEN = "t".repeat(64);
const at = { port: 5000, token: TOKEN, worldGiven: false };
const ask = (url: string, more: Partial<{ method: string; host: string }> = {}) => ({ method: "GET", host: "127.0.0.1:5000", url, ...more });

// --- which request gets what --------------------------------------------------

test("★ the page, its script, its style, the world and the word back: each at its one path and method", () => {
	assert.equal(answerFor(ask(`/${TOKEN}/`), at), "page");
	assert.equal(answerFor(ask(`/${TOKEN}/page.js`), at), "script");
	assert.equal(answerFor(ask(`/${TOKEN}/page.css`), at), "style");
	assert.equal(answerFor(ask(`/${TOKEN}/world`), at), "world");
	assert.equal(answerFor(ask(`/${TOKEN}/got`, { method: "POST" }), at), "got");
	for (const [url, method] of [[`/${TOKEN}/got`, "GET"], [`/${TOKEN}/world`, "POST"], [`/${TOKEN}/world`, "HEAD"], [`/${TOKEN}/`, "OPTIONS"], [`/${TOKEN}/other`, "GET"], [`/${TOKEN}`, "GET"]]) {
		assert.equal(answerFor(ask(url, { method }), at), "refused", `${method} ${url}`);
	}
});

test("★ without the token nothing answers, and an unset token opens nothing", () => {
	for (const url of ["/", "/world", "/page.js", "/favicon.ico", `/${"u".repeat(64)}/world`, `/${TOKEN.slice(1)}/world`, `http://127.0.0.1:5000/${TOKEN}/world`]) {
		assert.equal(answerFor(ask(url), at), "refused", url);
	}
	assert.equal(answerFor(ask("//world"), { ...at, token: "" }), "refused");
	assert.equal(answerFor({ method: "GET", host: "127.0.0.1:5000", url: undefined }, at), "refused");
});

test("★ a Host header that is not this listener's own address is refused (DNS rebinding)", () => {
	for (const host of ["evil.example", "evil.example:5000", "localhost:5000", "127.0.0.1", "127.0.0.1:5001", "127.0.0.1:5000.evil.example", "[::1]:5000", ""]) {
		assert.equal(answerFor(ask(`/${TOKEN}/world`, { host }), at), "refused", host);
	}
	assert.equal(answerFor({ method: "GET", host: undefined, url: `/${TOKEN}/` }, at), "refused");
});

test("★ the world is given once; the page still answers after", () => {
	assert.equal(answerFor(ask(`/${TOKEN}/world`), { ...at, worldGiven: true }), "refused");
	assert.equal(answerFor(ask(`/${TOKEN}/`), { ...at, worldGiven: true }), "page");
});

test("the headers: no CORS, nothing that cuts the two tabs apart, and a policy that runs only the page's own script", () => {
	const names = Object.keys(COMMON_HEADERS).map((h) => h.toLowerCase());
	assert.ok(!names.some((h) => h.startsWith("access-control-")));
	assert.ok(!names.includes("cross-origin-opener-policy"), "with one, the page loses the tab it opened");
	assert.match(COMMON_HEADERS["Content-Security-Policy"], /^default-src 'none'; script-src 'self';/);
	assert.ok(!/unsafe|\*/.test(COMMON_HEADERS["Content-Security-Policy"]));
});

test("the page: one button, and it says the world is not sent until the person chooses to", () => {
	assert.equal(PAGE_HTML.match(/<button/g)?.length, 1);
	assert.match(PAGE_WORDS.lead, /not sent over the internet until you choose to/);
	assert.ok(!/<script(?![^>]* src=)/.test(PAGE_HTML), "no inline script: the policy would refuse it");
	assert.equal(BRING_ORIGIN, "https://bring.onlyworlds.com");
	assert.equal(BRING_WAIT_MS, 10_000);
	assert.equal(worldFileName("The Ferry Town"), "The Ferry Town.owworld");
});

// --- the page's script ----------------------------------------------------------

/** The page's script in a browser of stand-ins: the elements it touches, one openable tab, a clock the test moves. */
async function openPage(opts: { popup?: boolean; world?: { status?: number; name?: string; left?: string } } = {}) {
	const els: Record<string, any> = {};
	for (const id of ["go", "save", "say", "file", "left"]) {
		els[id] = { textContent: "", hidden: id === "save", disabled: id === "go", on: {} as Record<string, () => void>, addEventListener(t: string, f: () => void) { this.on[t] = f; } };
	}
	const posted: { data: any; to: string }[] = [];
	const tab = { postMessage: (data: unknown, to: string) => posted.push({ data, to }) };
	const opened: string[] = [];
	const fetched: string[] = [];
	const timers = new Map<number, { f: () => void; ms: number }>();
	let nextTimer = 1;
	let onMessage: (e: unknown) => void = () => undefined;
	const blob = { the: "file" };
	const status = opts.world?.status ?? 200;
	const headers: Record<string, string> = { "X-World-File": encodeURIComponent(opts.world?.name ?? "W.owworld"), "X-Left-Out": opts.world?.left ?? "0" };
	vm.runInNewContext(PAGE_SCRIPT, {
		document: { getElementById: (id: string) => els[id] },
		window: { open: (url: string) => (opened.push(url), opts.popup === false ? null : tab) },
		addEventListener: (_: string, f: (e: unknown) => void) => (onMessage = f),
		fetch: async (url: string) => (fetched.push(url), { ok: status === 200, status, headers: { get: (h: string) => headers[h] ?? null }, blob: async () => blob }),
		setTimeout: (f: () => void, ms: number) => (timers.set(nextTimer, { f, ms }), nextTimer++),
		clearTimeout: (id: number) => timers.delete(id),
		URL: { createObjectURL: (b: unknown) => (assert.equal(b, blob), "blob:x") },
	});
	await new Promise((r) => setTimeout(r, 5));
	return {
		els, posted, tab, opened, fetched, blob,
		press: () => els.go.on.click(),
		message: (data: unknown, from: { origin?: string; source?: unknown } = {}) => onMessage({ data, origin: BRING_ORIGIN, source: tab, ...from }),
		timers: () => [...timers.values()].map((t) => t.ms),
		tick: () => { for (const [id, t] of [...timers]) { timers.delete(id); t.f(); } },
	};
}

test("★ the script hands the file to Bring's origin once, when Bring's own tab is ready, and reports that it arrived", async () => {
	const p = await openPage();
	assert.equal(p.els.go.disabled, false);
	assert.equal(p.posted.length, 0);
	p.press();
	assert.deepEqual(p.opened, ["https://bring.onlyworlds.com/"]);
	p.message({ ow: "bring-ready" });
	p.message({ ow: "bring-ready" });
	assert.equal(p.posted.length, 1, "one hand-over");
	assert.equal(p.posted[0].to, "https://bring.onlyworlds.com", "to that origin, never '*'");
	assert.equal(p.posted[0].data.ow, "bring-world");
	assert.equal(p.posted[0].data.file, p.blob);
	assert.equal(p.posted[0].data.name, "W.owworld");
	assert.deepEqual(p.fetched, ["world"]);
	p.message({ ow: "bring-got" });
	assert.equal(p.els.say.textContent, PAGE_WORDS.arrived);
	assert.deepEqual(p.fetched, ["world", "got"]);
	assert.deepEqual(p.timers(), [], "no save offer after it arrived");
});

test("★ a message from another origin is ignored, and so is one from a tab this page did not open", async () => {
	const p = await openPage();
	p.message({ ow: "bring-ready" }, { source: null });
	p.message({ ow: "bring-ready" });
	assert.equal(p.posted.length, 0, "nothing was opened yet");
	p.press();
	for (const origin of ["https://evil.example", "https://www.onlyworlds.com", "http://bring.onlyworlds.com", "https://bring.onlyworlds.com.evil.example", "null"]) p.message({ ow: "bring-ready" }, { origin });
	assert.equal(p.posted.length, 0, "another origin");
	p.message({ ow: "bring-ready" }, { source: { postMessage() { throw new Error("posted to a stranger"); } } });
	p.message({ ow: "bring-ready" }, { source: null });
	assert.equal(p.posted.length, 0, "another tab");
	for (const odd of [null, "bring-ready", 7, {}, { ow: "bring-got" }]) p.message(odd);
	assert.equal(p.posted.length, 0);
	assert.deepEqual(p.fetched, ["world"], "a got before the hand-over closes nothing");
});

test("★ Bring silent for ten seconds: the file is offered to save, and a late answer still gets it and the page says so", async () => {
	const p = await openPage({ world: { name: "Zürich & <b>.owworld" } });
	p.press();
	assert.deepEqual(p.timers(), [10_000]);
	assert.equal(p.els.save.hidden, true);
	p.tick();
	assert.equal(p.els.say.textContent, PAGE_WORDS.slow);
	assert.equal(p.els.save.hidden, false);
	assert.equal(p.els.save.href, "blob:x");
	assert.equal(p.els.save.download, "Zürich & <b>.owworld");
	assert.equal(p.els.go.hidden, true);
	p.message({ ow: "bring-ready" });
	assert.equal(p.posted.length, 1);
	assert.equal(p.els.say.textContent, PAGE_WORDS.handing, "no longer that the world was not taken");
	assert.equal(p.els.save.hidden, true);
	assert.deepEqual(p.timers(), [10_000], "ready but never got: it waits again");
	p.tick();
	assert.equal(p.els.say.textContent, PAGE_WORDS.slow, "and says so again, with the file to save");
	assert.equal(p.els.save.hidden, false);
	p.message({ ow: "bring-got" });
	assert.equal(p.els.say.textContent, PAGE_WORDS.arrived);
	assert.equal(p.els.save.hidden, true);
});

test("a blocked tab keeps the button and offers the file; a world that cannot be read says so; what was left out is counted", async () => {
	const blocked = await openPage({ popup: false });
	blocked.press();
	assert.equal(blocked.els.say.textContent, PAGE_WORDS.blocked);
	assert.equal(blocked.els.save.hidden, false);
	assert.ok(!blocked.els.go.hidden && !blocked.els.go.disabled);
	const used = await openPage({ world: { status: 404 } });
	assert.equal(used.els.say.textContent, PAGE_WORDS.unread);
	assert.equal(used.els.go.hidden, true);
	assert.equal((await openPage({ world: { left: "1" } })).els.left.textContent, PAGE_WORDS.leftOutOne);
	assert.equal((await openPage({ world: { left: "12" } })).els.left.textContent, "12 notes or links were left out. Obsidian says which.");
	assert.equal((await openPage()).els.left.textContent, "");
});

// --- the listener -----------------------------------------------------------------

type Reply = { status: number; headers: http.IncomingHttpHeaders; body: Buffer };
function send(port: number, path: string, opts: { host?: string; method?: string } = {}): Promise<Reply> {
	return new Promise((resolve, reject) => {
		const req = http.request({ host: "127.0.0.1", port, path, method: opts.method ?? "GET", headers: { host: opts.host ?? `127.0.0.1:${port}`, origin: "https://evil.example" }, agent: false }, (res) => {
			const parts: Buffer[] = [];
			res.on("data", (c: Buffer) => parts.push(c));
			res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(parts) }));
		});
		req.on("error", reject);
		req.end();
	});
}
const isShut = (port: number): Promise<boolean> => send(port, "/").then(() => false, (e: NodeJS.ErrnoException) => e.code === "ECONNREFUSED");
const WORLD: WorldToHandOver = { bytes: new Uint8Array([80, 75, 3, 4, 250]), name: "Zürich <b>.owworld", leftOut: 2 };

test("★ the listener: an address nobody can guess, and everything else is one plain 404", async () => {
	const l = await serve(WORLD);
	const other = await serve(WORLD);
	const token = new URL(l.url).pathname.slice(1, -1);
	assert.match(token, /^[0-9a-f]{64}$/);
	assert.notEqual(new URL(other.url).pathname, `/${token}/`, "a new token each run");
	for (const path of ["/", "/world", "/page.js", `/${"0".repeat(64)}/world`, new URL(other.url).pathname + "world"]) {
		const r = await send(l.port, path);
		assert.deepEqual([r.status, r.body.toString()], [404, "Not found"], path);
	}
	for (const host of ["evil.example", `evil.example:${l.port}`, `localhost:${l.port}`]) {
		assert.equal((await send(l.port, `/${token}/world`, { host })).status, 404, host);
		assert.equal((await send(l.port, `/${token}/`, { host })).status, 404, host);
		assert.equal((await send(l.port, `/${token}/got`, { host, method: "POST" })).status, 404, host);
	}
	const page = await send(l.port, `/${token}/`);
	assert.deepEqual([page.status, page.body.toString()], [200, PAGE_HTML]);
	const script = await send(l.port, `/${token}/page.js`);
	assert.equal(script.body.toString(), PAGE_SCRIPT);
	assert.ok(!script.body.toString().includes("rich") && !page.body.toString().includes("rich"), "the world's name is in neither");
	assert.equal((await send(l.port, `/${token}/page.css`)).status, 200);
	// None of the refused asks above used the world up.
	const world = await send(l.port, `/${token}/world`);
	assert.equal(world.status, 200);
	assert.deepEqual([...world.body], [...WORLD.bytes]);
	assert.equal(decodeURIComponent(String(world.headers["x-world-file"])), WORLD.name);
	assert.equal(world.headers["x-left-out"], "2");
	for (const r of [page, script, world]) assert.deepEqual(Object.keys(r.headers).filter((h) => h.startsWith("access-control-")), []);
});

test("★ the listener gives the world out once", async () => {
	const l = await serve(WORLD);
	const path = new URL(l.url).pathname + "world";
	assert.equal((await send(l.port, path)).status, 200);
	assert.equal((await send(l.port, path)).status, 404);
});

test("★ the listener closes when the page says the world arrived", async () => {
	const l = await serve(WORLD);
	assert.equal((await send(l.port, new URL(l.url).pathname + "got", { method: "POST" })).status, 204);
	assert.equal(await l.done, "got");
	assert.ok(await isShut(l.port));
});

test("★ the listener closes on its timer, and when it is told to", async () => {
	const timed = await serve(WORLD, 40);
	assert.ok(!(await isShut(timed.port)));
	assert.equal(await Promise.race([timed.done, new Promise((r) => setTimeout(r, 2_000, "still open"))]), "timeout");
	assert.ok(await isShut(timed.port));
	const told = await serve(WORLD);
	told.close();
	told.close();
	assert.equal(await told.done, "closed");
	assert.ok(await isShut(told.port));
});

// --- the command, over the real export ---------------------------------------------

const ID = (n: number) => `019e0000-0000-7000-8000-00000000000${n}`;
const note = (name: string, id: string, more = "", text = "x") => `---\nname: ${name}\nid: ${id}\n${more}---\n\n### Description\n\n${text}\n`;
const MANIFEST = { id: "onlyworlds-builder", version: "9.9.9" };

async function vaultWith(worlds: Record<string, Record<string, string>>) {
	const { app, vault } = makeApp();
	for (const [w, notes] of Object.entries(worlds)) {
		await vault.seed(`OnlyWorlds/Worlds/${w}/World.md`, `# World Overview: ${w}\n\n- **API Key:** ow_w_secretsecretsecret\n`);
		for (const [p, t] of Object.entries(notes)) await vault.seed(`OnlyWorlds/Worlds/${w}/Elements/${p}.md`, t);
	}
	const exporter = new ExportFolderCommand(app, { settings: {}, manifest: MANIFEST } as never);
	const opened: string[] = [];
	const cmd = new SeeOnWebCommand(app, exporter, (url) => opened.push(url));
	open.push(cmd);
	return { app, exporter, opened, cmd };
}
/** Wait for a condition the command reaches on its own. */
async function until(what: () => boolean): Promise<void> {
	for (let i = 0; i < 200 && !what(); i++) await new Promise((r) => setTimeout(r, 10));
	assert.ok(what(), "waited two seconds for it");
}
const textOf = (files: { path: string; data: Uint8Array }[], re: RegExp) => JSON.parse(new TextDecoder().decode(files.find((f) => re.test(f.path))?.data));

test("★ the world file is the folder export's: a hidden element goes along with its mark, a refused note stays out and is named, a picture stays text, and it says it came from Obsidian", async () => {
	const { exporter } = await vaultWith({ W: {
		"Character/Ada": note("Ada", ID(1), "image_url: https://example.com/ada.png\n", "![[ada.png]] met [[Bob]]."),
		"Character/Bob": note("Bob", ID(2), "hidden: true\n"),
		"Character/Twin": note("Twin", ID(3)),
		"Character/Twin again": note("Twin again", ID(3)),
	} });
	const before = __requests.length;
	const packed = await exporter.worldFile("W");
	assert.ok(packed);
	assert.equal(__requests.length, before, "nothing was asked of the server");
	const read = readWorldFile(packed.bytes);
	assert.equal(read.name, "W");
	assert.deepEqual(read.world.producer, { tool: "onlyworlds-builder", version: "9.9.9", input: "obsidian-vault" });
	assert.ok(!new TextDecoder("latin1").decode(packed.bytes).includes("secretsecret") && !JSON.stringify(read.world).includes("secretsecret"), "the key stays home");
	assert.deepEqual(read.files.map((f) => f.path), ["elements/character/ada--00000001.json", "elements/character/bob--00000002.json", "world.json"]);
	assert.equal(textOf(read.files, /bob/).hidden, true);
	const ada = textOf(read.files, /ada/);
	assert.equal(ada.image_url, "https://example.com/ada.png");
	assert.equal(ada.description, `![[ada.png]] met [Bob](ow://character/${ID(2)}).`);
	assert.deepEqual(packed.failed.map((f) => f.path.split("/").pop()), ["Twin.md", "Twin again.md"]);
});

test("★ a downloaded world with a key is packed without asking the server anything, where the folder export asks once", async () => {
	const { app, exporter } = await vaultWith({ W: { "Character/Ada": note("Ada", ID(1)) } });
	await writeFolderSidecar(app, "W", { server: { server: "https://www.onlyworlds.com", world: { id: ID(9), name: "W" } } });
	setRequestUrl(() => ({ status: 200, json: { world: { id: ID(9) }, kind: "owner", role: "owner" } }));
	const packed = await exporter.worldFile("W");
	assert.ok(packed);
	assert.deepEqual(__requests, []);
	const world = readWorldFile(packed.bytes).world;
	assert.equal(world.id, ID(9), "the server's world id");
	assert.equal("exported_as" in world, false);
	assert.equal((world.producer as { input: string }).input, "obsidian-vault", "from Obsidian, a downloaded world too");
	await (exporter as unknown as { exportWorld(w: string, d: { kind: "vault" }): Promise<void> }).exportWorld("W", { kind: "vault" });
	assert.equal(__requests.length, 1, "this world is one the folder export asks about");
});

/** The world.json of the folder export's one folder in the vault, as text. */
async function exportedWorldJson(app: any, exporter: ExportFolderCommand, world: string): Promise<string> {
	await (exporter as unknown as { exportWorld(w: string, d: { kind: "vault" }): Promise<void> }).exportWorld(world, { kind: "vault" });
	const paths = [...app.vault.files.keys()].filter((p: string) => /^OW-folder-export\/[^/]+\/world\.json$/.test(p));
	assert.equal(paths.length, 1);
	return app.vault.adapter.read(paths[0]);
}

test("★ a key an imported world.json carried reaches neither the world file nor the folder export, from a new import or from what an older one kept", async () => {
	const secrets = { api: { key: "ow_w_importedsecret" }, api_key: "ow_w_importedsecret" };
	const { app, exporter } = await vaultWith({});
	await (app.vault as any).seed("in/w/world.json", JSON.stringify({ id: ID(8), name: "W", ...secrets, x_mood: "kept" }));
	await (app.vault as any).seed("in/w/elements/character/ada--00000001.json", JSON.stringify({ id: ID(1), type: "character", name: "Ada" }));
	await (new ImportFolderCommand(app) as unknown as { importFolder(d: string): Promise<void> }).importFolder("in/w");
	const sidecar = await readFolderSidecar(app, "W");
	assert.equal(sidecar.world?.x_mood, "kept");
	assert.ok(!JSON.stringify(sidecar).includes("importedsecret"), "the import keeps no key");
	// What an import before this one left in the vault.
	const older = await vaultWith({ W: { "Character/Ada": note("Ada", ID(1)) } });
	await writeFolderSidecar(older.app, "W", { world: { id: ID(8), name: "W", ...secrets, x_mood: "kept" } });
	for (const at of [{ app, exporter }, older]) {
		const packed = await at.exporter.worldFile("W");
		assert.ok(packed);
		for (const text of [JSON.stringify(textOf(readWorldFile(packed.bytes).files, /^world\.json$/)), await exportedWorldJson(at.app, at.exporter, "W")]) {
			assert.ok(!text.includes("importedsecret"), text);
			const world = JSON.parse(text);
			assert.equal(world.x_mood, "kept", "the rest of what it carried goes out");
			assert.ok(!("api" in world) && !("api_key" in world));
		}
	}
});

test("★ an element whose file name would start with a dot, which a world file never holds, is named as left out; every other planned element is in the file", async () => {
	const { exporter } = await vaultWith({ W: {
		"Character/Ada": note("Ada", ID(1), "", "met [[東京]]."),
		"Character/東京": note("東京", ".abc"),
		"Character/Bob": note("Bob", ".def"),
	} });
	const packed = await exporter.worldFile("W");
	assert.ok(packed);
	assert.deepEqual(readWorldFile(packed.bytes).files.map((f) => f.path), ["elements/character/ada--00000001.json", "elements/character/bob--.def.json", "world.json"]);
	assert.deepEqual(packed.failed.map((f) => f.path), ["OnlyWorlds/Worlds/W/Elements/Character/東京.md"]);
	assert.match(packed.failed[0].reason, /"\.abc\.json" starts with a dot/);
	assert.match(textOf(readWorldFile(packed.bytes).files, /ada/).description, /\[\[東京\]\]/, "no link to an element that is not there");
	// Nothing but such an element: no empty world is handed over.
	const alone = await vaultWith({ W: { "Character/東京": note("東京", ".abc") } });
	assert.equal(await alone.exporter.worldFile("W"), null);
	assert.match(String(__notices[__notices.length - 1]), /starts with a dot/);
});

test("★ a RECORDS.json that cannot be read: nothing is handed over, and the notice says what to do in plain words", async () => {
	for (const manifest of ["{", "{}", '[{"private":true}]']) {
		const { app, cmd, opened } = await vaultWith({ W: { "Character/Ada": note("Ada", ID(1)) } });
		await (app.vault as any).seedBinary("OnlyWorlds/Worlds/W/records/RECORDS.json", new TextEncoder().encode(manifest));
		await (app.vault as any).seedBinary("OnlyWorlds/Worlds/W/records/lab/diary.txt", new TextEncoder().encode("private"));
		await cmd.show("W");
		assert.deepEqual(opened, [], manifest);
		const said = String(__notices[__notices.length - 1]);
		assert.match(said, /^W was not opened in your browser: its records\/RECORDS\.json cannot be read/);
		assert.match(said, /Correct that file, or move the whole records folder out of the world's folder/);
		assert.ok(!/includePrivateRecords|writeWorldFile|OW-8|§/.test(said), said);
	}
});

test("★ the command serves the one world and opens its address; a second run closes the first, and stop closes the last", async () => {
	const { cmd, opened } = await vaultWith({ W: { "Character/Ada": note("Ada", ID(1)), "Character/A": note("A", ID(3)), "Character/B": note("B", ID(3)) } });
	const modals = __modals.length;
	assert.equal(cmd.check(true), true);
	assert.equal(opened.length, 0, "asking whether it is there runs nothing");
	assert.equal(cmd.check(false), true);
	await until(() => opened.length === 1);
	assert.match(opened[0], /^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{64}\/$/);
	const first = new URL(opened[0]);
	const world = await send(Number(first.port), first.pathname + "world");
	assert.equal(readWorldFile(new Uint8Array(world.body)).name, "W");
	assert.equal(world.headers["x-world-file"], "W.owworld");
	assert.equal(world.headers["x-left-out"], "2");
	assert.equal(__modals.length, modals + 1, "Obsidian lists what was left out");
	await cmd.show("W");
	const second = new URL(opened[1]);
	assert.ok(await isShut(Number(first.port)));
	assert.ok(!(await isShut(Number(second.port))));
	cmd.stop();
	assert.ok(await isShut(Number(second.port)));
});

test("★ stopped while the world is being packed: no address opens", async () => {
	const { cmd, opened } = await vaultWith({ W: { "Character/Ada": note("Ada", ID(1)) } });
	const going = cmd.show("W");
	cmd.stop();
	await going;
	assert.deepEqual(opened, []);
});

test("★ on mobile the command is absent and opens nothing", async () => {
	const { cmd, opened } = await vaultWith({ W: { "Character/Ada": note("Ada", ID(1)) } });
	const was = Platform.isMobile;
	Platform.isMobile = true;
	try {
		assert.equal(cmd.check(true), false);
		assert.equal(cmd.check(false), false);
		await cmd.show("W");
		await new Promise((r) => setTimeout(r, 50));
		assert.deepEqual(opened, []);
	} finally {
		Platform.isMobile = was;
	}
});

test("several worlds ask which; no world, or a world with no notes, says so and opens nothing", async () => {
	const two = await vaultWith({ A: { "Character/Ada": note("Ada", ID(1)) }, B: { "Character/Bob": note("Bob", ID(2)) } });
	const modals = __modals.length;
	two.cmd.execute();
	assert.equal(__modals.length, modals + 1);
	assert.deepEqual(two.opened, []);
	const none = await vaultWith({});
	none.cmd.execute();
	assert.equal(__notices[__notices.length - 1], "No OnlyWorlds worlds found in this vault.");
	const empty = await vaultWith({ E: {} });
	await empty.cmd.show("E");
	assert.equal(__notices[__notices.length - 1], "No element notes found in E.");
	assert.deepEqual([...none.opened, ...empty.opened], []);
});

test("★ the address goes to the system's browser, by the name that passes Obsidian's Web viewer by", () => {
	const w = globalThis as unknown as { window: { open?: unknown } };
	const was = w.window.open;
	const calls: unknown[][] = [];
	w.window.open = (...a: unknown[]) => calls.push(a);
	try {
		openInSystemBrowser("http://127.0.0.1:1/t/");
	} finally {
		w.window.open = was;
	}
	assert.deepEqual(calls, [["http://127.0.0.1:1/t/", "_external"]]);
});
