/**
 * Every Enter a modal acts on is also consumed. A modal that closes (or moves focus) on Enter without
 * preventDefault() lets the keystroke land in whatever takes focus next: with a note open behind
 * "Create element", blank lines were typed above its frontmatter and its Properties broke (3.38.1).
 *
 * ⚑ A source scan: it reads each `key === 'Enter'` branch in Modals/ for a preventDefault call. It does
 * not run Obsidian; the walk fleet/obsidian_enter_walk.py does.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "fs";
import * as path from "path";

const MODALS = path.resolve(__dirname, "..", "..", "Modals");

test("every Enter branch in a modal calls preventDefault", () => {
	let branches = 0;
	const bare: string[] = [];
	for (const name of fs.readdirSync(MODALS).filter((f) => f.endsWith(".ts"))) {
		const lines = fs.readFileSync(path.join(MODALS, name), "utf8").split(/\r?\n/);
		lines.forEach((line, i) => {
			if (!/\.key === ['"]Enter['"]/.test(line)) return;
			branches++;
			// the branch: this line and what follows, up to the listener's own close
			const rest = lines.slice(i, i + 20).join("\n");
			const body = rest.slice(0, rest.search(/\n\s*\}\);/) + 1 || rest.length);
			if (!/\.preventDefault\(\)/.test(body)) bare.push(`${name}:${i + 1}`);
		});
	}
	assert.ok(branches >= 10, `read only ${branches} Enter branches: the scan is blind`);
	assert.deepEqual(bare, []);
});
