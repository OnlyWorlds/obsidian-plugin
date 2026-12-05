/**
 * `position`, `world` and `world_id` typed on an element note are the person's own properties and cross in `x_properties`
 * (the Markdown profile, point 16, ruled 2026-12-02); `known_of` and `known_of_written` are still never one. Through the real
 * SaveElementCommand on an in-memory vault and server, and through the writer, so a property typed returns to the note.
 */
import "./support/obsidian-shim"; // MUST stay first: routes `obsidian` to the mock
import { test } from "node:test";
import assert from "node:assert/strict";
import { harnessSave } from "./support/save-harness";
import { apiDataToFrontmatter, frontmatterToPayloadFields } from "../vault/element-transform";

const ID = "0199c000-0000-7000-8000-0000000000c1";
const note = (fm: string) => `---\nname: Ireena\nid: ${ID}\n${fm}---\n\n### Description\n\nA noble.\n`;
const server = { [ID]: { name: "Ireena", description: "A noble." } };

const TYPED: Record<string, string> = { position: "captain", world: "Barovia", world_id: "my-own-id" };

for (const [key, value] of Object.entries(TYPED)) {
	test(`★ ${key} typed on a note is sent in x_properties, never as a field or an x_ key`, async () => {
		const r = await harnessSave({ notes: { "Character/Ireena.md": note(`${key}: ${value}\n`) }, save: "Character/Ireena.md", server });
		assert.equal(r.sent.length, 1, r.notices.join(" | "));
		assert.deepEqual(r.sent[0].x_properties, { [key]: value });
		for (const k of [key, `x_${key}`]) assert.equal(k in r.sent[0], false, `${k} sent as a field`);
	});

	test(`${key} in the arriving group is written to the note as a property and the group is empty`, () => {
		const fm = apiDataToFrontmatter({ id: ID, name: "Ireena", x_properties: { [key]: value } }, "character", ID);
		assert.equal(fm[key], value);
		assert.equal("x_properties" in fm, false, JSON.stringify(fm));
	});

	test(`${key}: a pull then the payload of the note it wrote is the same group`, () => {
		const group = { [key]: value, mood: "tense" };
		const fm = apiDataToFrontmatter({ id: ID, name: "Ireena", x_properties: group }, "character", ID);
		assert.deepEqual(frontmatterToPayloadFields(fm, "character").x_properties, group);
	});
}

test("all three typed at once cross together and are reported", () => {
	const adopted: Array<{ from: string; to: string }> = [];
	const out = frontmatterToPayloadFields({ id: ID, name: "Ireena", ...TYPED }, "character", { adopted });
	assert.deepEqual(out.x_properties, TYPED);
	assert.deepEqual(adopted.map((a) => a.from).sort(), ["position", "world", "world_id"]);
});

test("★ known_of_written typed on a note never crosses and is never reported as the person's own", () => {
	const adopted: Array<{ from: string; to: string }> = [];
	const out = frontmatterToPayloadFields({ id: ID, name: "Ireena", known_of_written: "x" }, "character", { adopted });
	assert.equal("x_properties" in out, false, JSON.stringify(out));
	assert.equal("known_of_written" in out, false);
	assert.deepEqual(adopted, []);
});

test("★ known_of typed on a note never crosses either (the stub's mark, not a property)", () => {
	const adopted: Array<{ from: string; to: string }> = [];
	const out = frontmatterToPayloadFields({ id: ID, name: "Ireena", known_of: true }, "character", { adopted });
	assert.equal("x_properties" in out, false, JSON.stringify(out));
	assert.deepEqual(adopted, []);
});

test("★ known_of_written inside an arriving group stays a kept entry: not a property of the note", () => {
	const fm = apiDataToFrontmatter({ id: ID, name: "Ireena", x_properties: { known_of_written: "x", mood: "tense" } }, "character", ID);
	assert.equal("known_of_written" in fm, false, JSON.stringify(fm));
	assert.deepEqual(fm.x_properties, { known_of_written: "x" });
	assert.equal(fm.mood, "tense");
});
