/**
 * Every Enter a modal acts on is also consumed. A modal that closes (or moves focus) on Enter without
 * preventDefault() lets the keystroke land in whatever takes focus next: with a note open behind
 * "Create element", blank lines were typed above its frontmatter and its Properties broke (3.38.1).
 *
 * ⚑ A source scan: it reads each `key === 'Enter'` branch in Modals/ for a preventDefault call. It does
 * not run Obsidian, and it does not read the dialogs in Commands/.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "fs";
import * as path from "path";
import "./support/obsidian-shim";
import { unparsedNoteRefusal } from "../vault/element-file";
import { submitsOnEnter } from "../Modals/enter";
import { Platform } from "./support/obsidian-mock";

const MODALS = path.resolve(__dirname, "..", "..", "Modals");

test("every Enter branch in a modal calls preventDefault", () => {
	let branches = 0;
	const bare: string[] = [];
	/** An Enter read by its key alone also fires while an input method composes. */
	const composing: string[] = [];
	for (const name of fs.readdirSync(MODALS).filter((f) => f.endsWith(".ts"))) {
		const lines = fs.readFileSync(path.join(MODALS, name), "utf8").split(/\r?\n/);
		lines.forEach((line, i) => {
			if (/\.key === ['"]Enter['"]/.test(line) && name !== "enter.ts") composing.push(`${name}:${i + 1}`);
			if (!/if \(submitsOnEnter\(/.test(line)) return;
			branches++;
			// the branch: this line and what follows, up to the listener's own close
			const rest = lines.slice(i, i + 20).join("\n");
			const body = rest.slice(0, rest.search(/\n\s*\}\);/) + 1 || rest.length);
			if (!/\.preventDefault\(\)/.test(body)) bare.push(`${name}:${i + 1}`);
		});
	}
	assert.ok(branches >= 10, `read only ${branches} Enter branches: the scan is blind`);
	assert.deepEqual(bare, []);
	assert.deepEqual(composing, []);
});

test("an Enter that ends a composition does not submit", () => {
	const key = (o: Partial<KeyboardEvent>) => ({ key: "Enter", isComposing: false, keyCode: 13, ...o }) as KeyboardEvent;
	assert.equal(submitsOnEnter(key({})), true);
	assert.equal(submitsOnEnter(key({ isComposing: true })), false);
	assert.equal(submitsOnEnter(key({ keyCode: 229 })), false);
	assert.equal(submitsOnEnter(key({ key: "a" })), false);
	// the Android app is left as it was
	Platform.isAndroidApp = true;
	try {
		assert.equal(submitsOnEnter(key({ isComposing: true })), true);
		assert.equal(submitsOnEnter(key({ key: "a" })), false);
	} finally {
		Platform.isAndroidApp = false;
	}
});

test("a note with blank lines above its front matter is named, not dropped unsaid", () => {
	const damaged = "\n\n---\nid: 01a2a490-4fa8-754b-9ff5-e6857e92c928\nname: Ines\n---\n\n## Description\n";
	assert.match(unparsedNoteRefusal("(Character) Ines", damaged, "sent") ?? "", /was not sent/);
	assert.equal(unparsedNoteRefusal("(Character) Ines", damaged.trimStart(), "sent"), null);
	assert.equal(unparsedNoteRefusal("Notes", "\njust my own words\n", "sent"), null);
});
