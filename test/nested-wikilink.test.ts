/**
 * An unquoted `[[Name]]` in a note's properties is read by YAML as a list of a list (`[["Name"]]`), and went to keel as the bare name
 * (a 422 "not a valid UUID" that fails the save). It reads as the link it is: `[[Name]]`, resolved like the quoted form.
 */
import "./support/obsidian-shim"; // MUST stay first: routes `obsidian` to the mock
import { test } from "node:test";
import assert from "node:assert/strict";
import { frontmatterToPayloadFields } from "../vault/element-transform";

const ANA = "019e0000-0000-7000-8000-0000000009a1";
const VEE = "019e0000-0000-7000-8000-0000000009a2";
const byName = (name: string): string | null => ({ Ana: ANA, Vee: VEE }[name] ?? null);

test("★ a single link written unquoted ([[Ana]], YAML: a list of a list) resolves to Ana's id, like the quoted form", () => {
	const quoted = frontmatterToPayloadFields({ name: "Bob", location: "[[Ana]]" }, "character", { resolveNameToId: byName });
	const unquoted = frontmatterToPayloadFields({ name: "Bob", location: [["Ana"]] }, "character", { resolveNameToId: byName });
	assert.deepEqual(unquoted, quoted);
	assert.equal(unquoted.location, ANA);
});

test("★ a list of unquoted links resolves each, in order; an alias is kept out of the name", () => {
	const quoted = frontmatterToPayloadFields({ name: "Bob", friends: ["[[Ana]]", "[[Vee|my friend]]"] }, "character", { resolveNameToId: byName });
	const unquoted = frontmatterToPayloadFields({ name: "Bob", friends: [[["Ana"]], [["Vee|my friend"]]] }, "character", { resolveNameToId: byName });
	assert.deepEqual(unquoted, quoted);
	assert.deepEqual(unquoted.friends, [ANA, VEE]);
});

test("a nested list that is no single link stays as it was read (a pair of coordinates, a comma inside the brackets)", () => {
	const unresolved: string[] = [];
	const coords = frontmatterToPayloadFields({ name: "Bob", location: [12.3, 45.6] }, "character", { resolveNameToId: byName, unresolved });
	assert.ok(!("location" in coords), "another plugin's coordinates are left out, never read as a link: " + JSON.stringify(coords));
});

// --- through the real reader and Save -----------------------------------------------------------------------------------

import { harnessSave } from "./support/save-harness";
const LOC = "019e0000-0000-7000-8000-0000000009b1";
const BOB = "019e0000-0000-7000-8000-0000000009b2";
const bobNote = (links: string) => `---\nname: Bob\nid: ${BOB}\n${links}---\n\n### Description\n\nBob, edited.\n`;

test("★ Save: an unquoted [[Place]] in a property goes to onlyworlds.com as the place's id, never the bare name", async () => {
	for (const links of ["location: [[Mill]]\n", 'location: "[[Mill]]"\n']) {
		const r = await harnessSave({
			notes: { "Location/Mill.md": `---\nname: Mill\nid: ${LOC}\n---\n\n### Description\n\nA mill.\n`, "Character/Bob.md": bobNote(links) },
			save: "Character/Bob.md", manual: true, seqs: { [BOB]: 5 },
			server: { [BOB]: { name: "Bob", description: "Bob.", change_seq: 5 }, [LOC]: { name: "Mill" } },
		});
		assert.equal(r.sent.length, 1, r.notices.join(" | "));
		assert.equal(r.sent[0].location, LOC, `${links.trim()}: ${JSON.stringify(r.sent[0])}`);
	}
});
