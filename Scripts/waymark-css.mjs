/**
 * Writes the SDK's Waymark stylesheet (@onlyworlds/sdk/waymark.css) into styles.css, between its two marker lines.
 * Obsidian loads one styles.css per plugin, so the component's look rides in it; the block is the SDK's bytes, never
 * edited here (test/waymark-css.test.ts fails when the block and the installed SDK's file differ, so an SDK bump
 * that changes the stylesheet fails the suite until this runs). `npm run build` runs it first.
 *
 * Keeps styles.css's own line endings; the hand-written rules above the block are untouched.
 * Usage: node Scripts/waymark-css.mjs [--check]   (--check: exit 1 when the block is stale, write nothing)
 */
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";

export const BEGIN = "/* ---- @onlyworlds/sdk waymark.css: begin (written by Scripts/waymark-css.mjs from the installed SDK; do not edit) ---- */";
export const END = "/* ---- @onlyworlds/sdk waymark.css: end ---- */";

const require = createRequire(import.meta.url);
const sdkCssPath = require.resolve("@onlyworlds/sdk/waymark.css");

const styles = readFileSync("styles.css", "utf8");
const eol = styles.includes("\r\n") ? "\r\n" : "\n";
const sdkCss = readFileSync(sdkCssPath, "utf8").replace(/\r\n/g, "\n").replace(/\n+$/, "").split("\n").join(eol);
const block = BEGIN + eol + sdkCss + eol + END;

const b = styles.indexOf(BEGIN);
const e = styles.indexOf(END);
if (styles.split(BEGIN).length > 2 || styles.split(END).length > 2) {
	console.error("styles.css holds the Waymark block more than once (a merge?): keep one by hand.");
	process.exit(2);
}
if ((b === -1) !== (e === -1) || (b !== -1 && e < b)) {
	console.error("styles.css holds one Waymark marker without the other, or out of order: fix by hand.");
	process.exit(2);
}
const next = b === -1
	? styles.replace(/(\r?\n)*$/, "") + eol + eol + block + eol
	: styles.slice(0, b) + block + styles.slice(e + END.length);

if (process.argv.includes("--check")) {
	if (next !== styles) {
		console.error("styles.css's Waymark block is stale: run node Scripts/waymark-css.mjs");
		process.exit(1);
	}
	console.log("styles.css's Waymark block matches the installed SDK.");
} else if (next !== styles) {
	writeFileSync("styles.css", next, "utf8");
	console.log("styles.css: Waymark block written from " + sdkCssPath);
} else {
	console.log("styles.css: Waymark block already current.");
}
