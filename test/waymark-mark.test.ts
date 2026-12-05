/**
 * The mark beside an element note's title: what mountWaymark is handed for one note (account/waymark.ts
 * markOptionsFor), read through the SDK's own openersFor so the rows it draws are checked, not only the options.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { TOOLS, openersFor, typeWord } from "@onlyworlds/sdk";
import { PLUGIN_CLIENT, markOptionsFor, siteAddressOf, type MarkOptions } from "../account/waymark";

const WORLD = "0695db52-5433-7332-8000-db7fe10da375";
const ELEMENT = "0695db83-afd7-76ee-8000-00f4295f8866";
const AT = "2026-12-05T16:01:14.138956+00:00";
const SERVER = { server: "https://www.onlyworlds.com", world: { id: WORLD, name: "Moppetopia" } as Record<string, unknown> };
const base = {
	server: SERVER,
	siteOrigin: "https://www.onlyworlds.com",
	worldFolder: "Moppetopia folder",
	type: "Character",
	frontmatter: { id: ELEMENT, name: "Fluffington", created_at: AT } as Record<string, unknown>,
	basename: "Fluffington file",
	hiddenIds: [] as string[],
	goneIds: [] as string[],
	phone: false,
	light: false,
};

function rowsOf(o: MarkOptions) {
	return openersFor(TOOLS, "element", { form: "human", world: WORLD, type: o.element.type, id: o.element.id },
		{ tool: o.tool, audience: "member", signedIn: o.signedIn, browser: o.browser, phone: o.phone }, { element: o.element });
}

test("a downloaded world's element note gets the mark as a member in a desktop app, the world and element as served", () => {
	assert.deepEqual(markOptionsFor(base), {
		world: { id: WORLD, name: "Moppetopia" },
		element: { id: ELEMENT, type: "character", name: "Fluffington" },
		reader: "member",
		tool: PLUGIN_CLIENT,
		browser: false,
		signedIn: null,
		phone: false,
		ground: "dark",
	});
	assert.equal(markOptionsFor({ ...base, light: true })?.ground, "paper");
	assert.equal(markOptionsFor({ ...base, phone: true })?.phone, true);
	assert.equal(markOptionsFor({ ...base, server: { ...SERVER, server: "https://www.onlyworlds.com/" } })?.world.id, WORLD, "a trailing slash is the same server");
});

test("no mark: a world made in the vault, another server, no world id, no note id, or an id the profile refuses", () => {
	assert.ok(markOptionsFor(base), "control: the base note has a mark");
	assert.equal(markOptionsFor({ ...base, server: undefined }), null);
	assert.equal(markOptionsFor({ ...base, server: null }), null);
	assert.equal(markOptionsFor({ ...base, server: { ...SERVER, server: "https://staging.example.com" } }), null);
	assert.equal(markOptionsFor({ ...base, server: { server: SERVER.server, world: { name: "x" } } }), null);
	assert.equal(markOptionsFor({ ...base, frontmatter: { name: "Fluffington", created_at: AT } }), null);
	assert.equal(markOptionsFor({ ...base, frontmatter: { id: "abc", created_at: AT } }), null, "an id that is not a UUID: no address, no mark");
	assert.equal(markOptionsFor({ ...base, server: { server: SERVER.server, world: { id: "moppetopia" } } }), null, "a world slug, not an id");
	assert.equal(markOptionsFor({ ...base, type: "Spaceship" }), null, "a type the standard does not have");
});

test("an id written in capitals is handed over in lower case, so the menu still lists the tools", () => {
	const o = markOptionsFor({ ...base, frontmatter: { id: ELEMENT.toUpperCase(), name: "Fluffington", created_at: AT } })!;
	assert.equal(o.element.id, ELEMENT);
	assert.ok(rowsOf(o).length > 1, "rows beyond the site's own");
	assert.deepEqual(rowsOf(o).map((r) => r.id), rowsOf(markOptionsFor(base)!).map((r) => r.id));
});

test("the names fall back: the world's folder without a served name, the file's name without a name property", () => {
	const o = markOptionsFor({ ...base, server: { server: SERVER.server, world: { id: WORLD, name: "  " } }, frontmatter: { id: ELEMENT, change_seq: 3 } });
	assert.equal(o?.world.name, "Moppetopia folder");
	assert.equal(o?.element.name, "Fluffington file");
});

test("an element its owner hid from this reader gets no mark: the server answers it 404 to this reader", () => {
	assert.ok(markOptionsFor(base), "control: the shown element has a mark");
	assert.equal(markOptionsFor({ ...base, hiddenIds: [ELEMENT.toUpperCase()] }), null);
	assert.ok(markOptionsFor({ ...base, hiddenIds: ["0695db83-afd7-76ee-8000-000000000000"] }), "another id hidden: this one keeps its mark");
});

test("in the desktop app a tool that needs an account says it opens in the browser; the site's own row leads", () => {
	const rows = rowsOf(markOptionsFor(base)!);
	assert.equal(rows[0].id, "onlyworlds");
	assert.equal(rows[0].href, siteAddressOf(WORLD, "Character", ELEMENT));
	assert.equal(rows.find((r) => r.id === "atlas")?.state, "Opens in your browser");
	assert.equal(rows.find((r) => r.id === "little-lens")?.state, null, "a tool that needs nothing opens as it is");
});

test("no mark for a note the server never answered for, or whose element it no longer serves", () => {
	assert.ok(markOptionsFor(base), "control: created_at alone is enough");
	assert.ok(markOptionsFor({ ...base, frontmatter: { id: ELEMENT, name: "F", change_seq: 0 } }), "change_seq alone, even 0, is enough");
	assert.equal(markOptionsFor({ ...base, frontmatter: { id: ELEMENT, name: "F" } }), null, "made here, never saved");
	assert.equal(markOptionsFor({ ...base, goneIds: [ELEMENT.toUpperCase()] }), null, "deleted on the server or out of view");
	assert.ok(markOptionsFor({ ...base, goneIds: ["0695db83-afd7-76ee-8000-000000000000"] }), "another id gone: this one keeps its mark");
});

test("a note carrying the hidden mark itself (hidden: true) is marked hidden for the menu: tools that skip hidden elements drop out", () => {
	const o = markOptionsFor({ ...base, frontmatter: { id: ELEMENT, name: "F", created_at: AT, hidden: true } })!;
	const shown = markOptionsFor(base)!;
	assert.equal(o.element.hidden, true);
	assert.equal("hidden" in shown.element, false);
	const ids = (x: MarkOptions) => rowsOf(x).map((r) => r.id);
	assert.ok(ids(shown).includes("little-lens") && ids(shown).includes("tangle"), "control: both offered for the shown element");
	assert.ok(!ids(o).includes("little-lens") && !ids(o).includes("tangle"), "both skip hidden elements");
	assert.ok(ids(o).includes("atlas"));
	assert.equal("hidden" in markOptionsFor({ ...base, frontmatter: { id: ELEMENT, name: "F", created_at: AT, hidden: false } })!.element, false, "hidden: false is not the mark");
});

test("the world's own type words (x_names) ride to the menu; anything else in its body does not", () => {
	const names = { version: 1, types: { character: { one: "Hero", many: "Heroes" } } };
	assert.equal(typeWord({ x_names: names }, "character"), "Hero", "control: the SDK reads this shape");
	const o = markOptionsFor({ ...base, server: { server: SERVER.server, world: { id: WORLD, name: "Moppetopia", x_names: names, secret_thing: 1 } } })!;
	assert.deepEqual(o.world, { id: WORLD, name: "Moppetopia", x_names: names });
	assert.deepEqual(markOptionsFor(base)!.world, { id: WORLD, name: "Moppetopia" }, "none: no key");
	assert.deepEqual(markOptionsFor({ ...base, server: { server: SERVER.server, world: { id: WORLD, name: "M", x_names: ["x"] } } })!.world, { id: WORLD, name: "M" }, "not an object: left out");
});
