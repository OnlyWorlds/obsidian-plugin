/**
 * Migrate and an old span-layout note's link fields. A link it cannot carry in full (a name no element note carries,
 * or more than one, a note of another type, text typed without brackets, a second link in a single-link field) means
 * the note is not converted: it stays as it is, named in the report. What Migrate does convert is written so that the
 * next Save sends the same elements the old note named. Each test runs the real command over an in-memory vault.
 */
import "./support/obsidian-shim"; // MUST stay first: routes `obsidian` to the mock
import "./support/bare-paths";
import { test } from "node:test";
import assert from "node:assert/strict";
import type { App } from "obsidian";
import { makeApp, __modals, __notices, type MockVault } from "./support/obsidian-mock";
import { W, E } from "./support/four-notes";
import { MigrateWorldCommand } from "../Commands/MigrateWorldCommand";
import { harnessSave } from "./support/save-harness";

const STRAHD = "019e5800-0000-7000-8000-0000000000d1";
const IREENA = "019e5800-0000-7000-8000-0000000000d2";
const IREENA_TWIN = "019e5800-0000-7000-8000-0000000000d3";
const ISMARK = "019e5800-0000-7000-8000-0000000000d4";
const KREZK = "019e5800-0000-7000-8000-0000000000d5";
const GUILD = "019e5800-0000-7000-8000-0000000000d6";
const ELSEWHERE = "019e5800-0000-7000-8000-0000000000d7";
const ELDER = "019e5800-0000-7000-8000-0000000000d8";
const ON_SERVER = [IREENA, IREENA_TWIN, ISMARK, KREZK, GUILD, ELDER];

const FIELD = (label: string, value: string, cls = "text-field", tip = "Text") => `- <span class="${cls}" data-tooltip="${tip}">${label}</span>: ${value}`;
const MULTI = (label: string, value: string, type: string) => FIELD(label, value, "multi-link-field", `Multi ${type}`);
const SINGLE = (label: string, value: string, type: string) => FIELD(label, value, "single-link-field", `Single ${type}`);
const span = (id: string, name: string, ...lines: string[]) => ["## Base", FIELD("Id", id), FIELD("Name", name), ...lines, ""].join("\n");
const fm = (id: string, name: string) => `---\nid: ${id}\nname: ${name}\n---\n\n### Description\n\n${name}.\n`;

async function vaultWith(notes: Record<string, string>) {
	const { app, vault } = makeApp();
	await vault.seed(`${W}/World.md`, "# World Overview: W\n\n- **Name:** W\n- **API Key:** ow_k_test\n");
	for (const [p, t] of Object.entries(notes)) await vault.seed(`${E}/${p}`, t);
	return { app: app as unknown as App, vault: vault as MockVault };
}

type Report = { converted: string[]; left: { path: string; reason: string }[] };
async function migrate(notes: Record<string, string>) {
	const { app, vault } = await vaultWith(notes);
	__modals.length = 0;
	__notices.length = 0;
	await (new MigrateWorldCommand(app) as unknown as { migrateWorld(w: string): Promise<void> }).migrateWorld("W");
	const m = __modals.at(-1) as unknown as { result?: Report } | undefined;
	const after: Record<string, string> = {};
	for (const rel of Object.keys(notes)) after[rel] = vault.contentAt(`${E}/${rel}`) ?? "";
	return { report: m?.result ?? null, notices: [...__notices], after };
}

/** Save Strahd's note from the vault Migrate left, over a server copy of Strahd that holds `held`: the update Save sends. */
async function saveStrahd(notes: Record<string, string>, held: Record<string, unknown>) {
	const s = await harnessSave({
		notes,
		save: "Character/Strahd.md",
		// Every element the note links to is on the server already, so the one request is Strahd's update.
		server: { [STRAHD]: { name: "Strahd", description: "", ...held, change_seq: 5 }, ...Object.fromEntries(ON_SERVER.map((id) => [id, { name: "linked" }])) },
	});
	assert.equal(s.sent.length, 1, "nothing sent: " + JSON.stringify(s.result) + " " + s.notices.join(" | "));
	return { body: s.sent[0], notices: s.notices };
}

// --- Migrate: what it converts, the next Save sends as the old note named it ------------------------------------------

test("★ Migrate resolves links to notes in front matter as well as old ones, and the next Save sends every one", async () => {
	const m = await migrate({
		"Character/Strahd.md": span(STRAHD, "Strahd", MULTI("Friends", "[[Ismark]], [[Ireena]]", "Character"), SINGLE("Birthplace", "[[Krezk]]", "Location")),
		"Character/Ismark.md": fm(ISMARK, "Ismark"), // migrated before, or pulled in today's layout
		"Character/Ireena.md": span(IREENA, "Ireena"), // still old: converted in the same run
		"Location/Krezk.md": fm(KREZK, "Krezk"),
	});
	assert.ok(m.report?.converted.includes(`${E}/Character/Strahd.md`), JSON.stringify(m.report) + m.notices.join(" | "));
	const { body } = await saveStrahd(m.after, { friends: [], birthplace: null });
	assert.deepEqual(body.friends, [ISMARK, IREENA], JSON.stringify(body) + "\n" + m.after["Character/Strahd.md"]);
	assert.equal(body.birthplace, KREZK, JSON.stringify(body));
});

test("★ Migrate reads a link by file name before name, and writes it so the next Save sends that same element: twins, renamed files", async () => {
	const m = await migrate({
		"Character/Strahd.md": span(
			STRAHD,
			"Strahd",
			MULTI("Friends", "[[Ireena]]", "Character"), // a twin carries the name too: the file named Ireena is the one
			MULTI("Rivals", "[[Ismark the Lesser]]", "Character"), // the note was renamed since: found by its name
			SINGLE("Birthplace", "[[Krezk]]", "Location") // a note of another type carries the name: the file named Krezk is the one
		),
		"Character/Ireena.md": span(IREENA, "Ireena"),
		"Character/Ireena (1).md": span(IREENA_TWIN, "Ireena"),
		"Character/Ismark.md": span(ISMARK, "Ismark the Lesser"),
		"Character/Archive/Ismark.md": fm(ELDER, "Ismark the Elder"), // a second file of that name: [[Ismark]] could reach either
		"Location/Krezk.md": span(KREZK, "Krezk"),
		"Collective/Krezk Guild.md": fm(GUILD, "Krezk"),
	});
	assert.ok(m.report?.converted.includes(`${E}/Character/Strahd.md`), JSON.stringify(m.report) + m.notices.join(" | "));
	const { body } = await saveStrahd(m.after, { friends: [], rivals: [], birthplace: null });
	assert.deepEqual(body.friends, [IREENA], "another Ireena would be sent: " + JSON.stringify(body) + "\n" + m.after["Character/Strahd.md"]);
	assert.deepEqual(body.rivals, [ISMARK], "the renamed note's link must still reach it: " + JSON.stringify(body) + "\n" + m.after["Character/Strahd.md"]);
	assert.ok(m.after["Character/Strahd.md"].includes(`"[[${E}/Character/Ismark|Ismark]]"`), "a file name two notes carry is written with the note's path: " + m.after["Character/Strahd.md"]);
	assert.equal(body.birthplace, KREZK, JSON.stringify(body));
});

// --- Migrate: what it cannot carry in full, it does not convert -------------------------------------------------------

const BLOCKED: Record<string, [string, string]> = {
	"Character/Unresolved.md": [MULTI("Friends", "[[Ismark]], [[Nowhere]]", "Character"), "Nowhere"],
	"Character/Typed.md": [SINGLE("Birthplace", "Krezk", "Location"), "Krezk"],
	"Character/Mixed.md": [MULTI("Rivals", "[[Ismark]] and Ireena", "Character"), "and Ireena"],
	"Character/Second.md": [SINGLE("Location", "[[Krezk]], [[Nowhere]]", "Location"), "Nowhere"],
	"Character/Wrong type.md": [SINGLE("Birthplace", "[[Ismark]]", "Location"), "Ismark"],
	"Character/Two named.md": [MULTI("Friends", "[[The Twin]]", "Character"), "The Twin"],
	"Character/Own property.md": [MULTI("Allies", "[[Nowhere]]", "Character"), "Nowhere"],
	"Character/Extension.md": [MULTI("X Allies", "Ismark, Ireena", "Character"), "Ismark, Ireena"],
};

test("★ Migrate leaves a note with a link it cannot carry in full as it is, byte for byte, and names the field and its text", async () => {
	const notes: Record<string, string> = {
		"Character/Ismark.md": fm(ISMARK, "Ismark"),
		"Character/Ireena.md": span(IREENA, "Ireena"),
		"Location/Krezk.md": fm(KREZK, "Krezk"),
		"Character/Twin A.md": fm("019e5800-0000-7000-8000-0000000000e1", "The Twin"),
		"Character/Twin B.md": fm("019e5800-0000-7000-8000-0000000000e2", "The Twin"),
	};
	let n = 0;
	for (const [rel, [line]] of Object.entries(BLOCKED)) notes[rel] = span(`019e5800-0000-7000-8000-0000000001${String(n++).padStart(2, "0")}`, rel.slice(10, -3), line);
	const m = await migrate(notes);
	assert.ok(m.report, m.notices.join(" | "));
	assert.ok(m.report.converted.includes(`${E}/Character/Ireena.md`), "a note it can carry is still converted: " + JSON.stringify(m.report));
	for (const [rel, [line, text]] of Object.entries(BLOCKED)) {
		assert.equal(m.after[rel], notes[rel], `${rel} was rewritten:\n${m.after[rel]}`);
		const left = m.report.left.find((l) => l.path === `${E}/${rel}`);
		assert.ok(left, `${rel} is not named: ${JSON.stringify(m.report.left)}`);
		const value = line.slice(line.indexOf("</span>: ") + 9);
		assert.ok(left.reason.includes(value) && left.reason.includes(text), `${rel}: ${left.reason}`);
	}
	assert.equal(m.report.converted.some((p) => Object.keys(BLOCKED).some((rel) => p.endsWith(rel))), false, JSON.stringify(m.report.converted));
});

test("Migrate with only notes it cannot carry backs nothing up and says which, and why", async () => {
	const m = await migrate({ "Character/Strahd.md": span(STRAHD, "Strahd", MULTI("Friends", "[[Nowhere]]", "Character")) });
	assert.equal(m.report, null);
	assert.ok(m.notices.some((x) => x.includes("Strahd.md") && x.includes("[[Nowhere]]")), m.notices.join(" | "));
	assert.equal(m.after["Character/Strahd.md"], span(STRAHD, "Strahd", MULTI("Friends", "[[Nowhere]]", "Character")));
});
