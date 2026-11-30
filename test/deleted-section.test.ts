/**
 * A note that lacks a field's section says nothing about that field; an emptied section says the field is empty (README, "What a
 * note leaves unsaid"). Pinned so the sentence in the README stays true.
 */
import "./support/obsidian-shim"; // MUST stay first: routes `obsidian` to the mock
import { test } from "node:test";
import assert from "node:assert/strict";
import { harnessSave } from "./support/save-harness";
import { getCategorySchema } from "../vault/element-transform";

const ID = "0199c000-0000-7000-8000-0000000000b2";
const whole = (over: Record<string, unknown>): Record<string, unknown> => ({
	...Object.fromEntries(Object.keys(getCategorySchema("character") ?? {}).map((k) => [k, null])),
	id: ID,
	name: "Ireena",
	...over,
});
const note = (physicality: string | null) =>
	`---\nname: Ireena\nid: ${ID}\nchange_seq: 5\n---\n\n### Description\n\nA noble.\n\n${physicality === null ? "" : `### Physicality\n\n${physicality}\n\n`}### Mentality\n\n\n`;
const save = (physicality: string | null) =>
	harnessSave({
		notes: { "Character/Ireena.md": note(physicality), "~/.ow-seq.json": JSON.stringify({ [ID]: 5 }) },
		save: "Character/Ireena.md",
		server: { [ID]: whole({ description: "A noble.", physicality: "Tall.", change_seq: 5 }) },
		answer: { [ID]: whole({ description: "A noble.", physicality: "Tall.", change_seq: 6 }) },
	});

test("★ a deleted section sends nothing for its field: the world keeps the text", async () => {
	const r = await save(null);
	assert.equal(r.sent.length, 1, r.notices.join(" | "));
	assert.equal("physicality" in (r.sent[0] as Record<string, unknown>), false, JSON.stringify(r.sent));
});

test("the control: an emptied section clears the world's field (the run can send it)", async () => {
	const r = await save("");
	assert.equal(r.sent.length, 1, r.notices.join(" | "));
	assert.equal((r.sent[0] as Record<string, unknown>).physicality, "", JSON.stringify(r.sent));
});
