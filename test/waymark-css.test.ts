/**
 * The Waymark's stylesheet rides in the plugin's one styles.css (Obsidian loads no other): the block between the two
 * marker lines is the installed SDK's waymark.css, byte for byte but line endings. An SDK bump that changes it fails
 * here until `node Scripts/waymark-css.mjs` (which `npm run build` runs) writes it again.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const BEGIN = "/* ---- @onlyworlds/sdk waymark.css: begin (written by Scripts/waymark-css.mjs from the installed SDK; do not edit) ---- */";
const END = "/* ---- @onlyworlds/sdk waymark.css: end ---- */";
const lf = (s: string) => s.replace(/\r\n/g, "\n");

test("styles.css carries the installed SDK's waymark.css whole, once, between its markers", () => {
	const styles = lf(readFileSync("styles.css", "utf8"));
	const sdk = lf(readFileSync(require.resolve("@onlyworlds/sdk/waymark.css"), "utf8")).replace(/\n+$/, "");
	assert.equal(styles.split(BEGIN).length, 2, "one begin marker");
	assert.equal(styles.split(END).length, 2, "one end marker");
	const block = styles.slice(styles.indexOf(BEGIN) + BEGIN.length + 1, styles.indexOf(END) - 1);
	assert.ok(sdk.length > 1000, "coverage: the SDK's stylesheet was read");
	assert.equal(block, sdk);
	assert.match(block, /\.ow-waymark--paper/, "both grounds are in it");
});

test("the mark's host rules show it only beside a shown inline title", () => {
	const styles = lf(readFileSync("styles.css", "utf8"));
	assert.match(styles, /body:not\(\.show-inline-title\) \.ow-mark-host \{\n\tdisplay: none;/);
	assert.match(styles, /\.show-inline-title \.inline-title:has\(\+ \.ow-mark-host\)/);
	assert.match(styles, /\.ow-mark-host \{\n\tposition: absolute;\n\tleft: var\(--ow-mark-x, 0\);\n\ttop: var\(--ow-mark-y, 0\);/, "placed by placeMark's two variables");
});
