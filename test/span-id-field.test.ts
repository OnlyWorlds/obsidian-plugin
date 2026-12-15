/**
 * An old span note's field can never change the id the note is counted and sent under.
 * A text field labelled `Id_id` was read as the link suffix `_id` of a field called `id`, so the wire
 * conversion, which runs after the duplicate count, replaced the note's own id with the field's value.
 * Each test runs the real Upload command over an in-memory vault.
 */
import "./support/obsidian-shim"; // MUST stay first: routes `obsidian` to the mock
import "./support/bare-paths";
import { test } from "node:test";
import assert from "node:assert/strict";
import { harnessUpload, UPLOAD_WID } from "./support/upload-harness";
import { toV2WireKeys } from "../vault/element-transform";

const OLD_ID = "019e0000-0000-7000-8000-0000000000a1";
const BOB_ID = "019e0000-0000-7000-8000-0000000000b2";
const FIELD = (label: string, value: string) => `- <span class="text-field" data-tooltip="Text">${label}</span>: ${value}`;
const BOB = `---\nid: ${BOB_ID}\nname: Bob\n---\n\n### Description\n\nBob prose.\n`;
const OLD = (extra: string[]) => ["## Base", FIELD("Id", OLD_ID), FIELD("Name", "Old"), ...extra, FIELD("Description", "Old prose."), ""].join("\n");
const sent = (up: Awaited<ReturnType<typeof harnessUpload>>): Record<string, unknown>[] => [...up.bulkSent, ...Object.entries(up.patches).map(([id, b]) => ({ id, ...b }))];

test("★ Upload leaves an old span note out whatever a field in it is labelled, and never lets it take Bob's id", async () => {
	for (const label of ["Id_id", "id_id", "Id_ids", "World", "World_id"]) {
		const up = await harnessUpload({ notes: { "Character/Bob.md": BOB, "Character/Old.md": OLD([FIELD(label, BOB_ID)]) }, changes: [] });
		const owners = sent(up).filter((e) => e.id === BOB_ID);
		assert.equal(owners.length, 1, `${label}: Bob's id was sent ${owners.length} times: ` + JSON.stringify(sent(up)));
		assert.equal(owners[0].name, "Bob", `${label}: ` + JSON.stringify(owners));
		assert.ok(!sent(up).some((e) => e.id === OLD_ID), `${label}: the old note was sent: ` + JSON.stringify(sent(up)));
		assert.ok(up.notices.some((n) => /still in the old layout and not sent: .*Character "Old"/.test(n)), `${label}: ` + up.notices.join(" | "));
	}
});

test("the wire conversion never lets a stripped suffix produce the element's own id or its world", () => {
	assert.deepEqual(toV2WireKeys({ id: OLD_ID, id_id: BOB_ID, id_ids: [BOB_ID], world_ids: ["w"], name: "Old" }), { id: OLD_ID, name: "Old" });
	assert.deepEqual(toV2WireKeys({ id_id: BOB_ID, name: "No own id" }), { name: "No own id" }, "order does not matter");
	assert.deepEqual(toV2WireKeys({ element_type: "location", element_id: "abc", location_id: "l1" }), { element_type: "location", element_id: "abc", location: "l1" });
});

test("★ an old span note Upload leaves out still guards its id on the deleted list; a front-matter note's id is guarded as before", async () => {
	const up = await harnessUpload({ notes: { "Character/Bob.md": BOB, "Character/Old.md": OLD([]) }, changes: [], deleted: [OLD_ID, BOB_ID] });
	assert.ok(!sent(up).some((e) => e.id === OLD_ID), "the old note was sent: " + JSON.stringify(sent(up)));
	const kept = (up.settings as unknown as { deletedOnServer: Record<string, string[]> }).deletedOnServer[UPLOAD_WID];
	assert.ok(kept.includes(OLD_ID), "an old note's id fell off the deleted list: " + JSON.stringify(kept));
});

const LINKED_BOB = `---\nid: ${BOB_ID}\nname: Bob\nfriends:\n  - "${OLD_ID}"\n---\n\n### Description\n\nBob prose.\n`;

test("★ a note that links an old note Upload left out is not changed in silence: its link travels as written, for keel to refuse by name, and the old note is named", async () => {
	const up = await harnessUpload({ notes: { "Character/Bob.md": LINKED_BOB, "Character/Old.md": OLD([]) }, changes: [] });
	const bob = sent(up).find((e) => e.id === BOB_ID);
	assert.ok(bob && JSON.stringify(bob).includes(OLD_ID), "Bob's link was cut or Bob withheld: " + JSON.stringify(sent(up)));
	assert.ok(up.notices.some((n) => /1 note is still in the old layout and not sent: Character "Old"/.test(n)), up.notices.join(" | "));
});

test("★ a note that links an old note the server DOES hold is sent with the link", async () => {
	const up = await harnessUpload({ notes: { "Character/Bob.md": LINKED_BOB, "Character/Old.md": OLD([]) }, changes: [{ op: "upsert", type: "character", id: OLD_ID, change_seq: 1, updated_at: "x", element: { id: OLD_ID, name: "Old" } }] });
	const bob = sent(up).find((e) => e.id === BOB_ID);
	assert.ok(bob && JSON.stringify(bob).includes(OLD_ID), "Bob's link to an element the server holds was lost: " + JSON.stringify(sent(up)));
});

test("★ an old note whose value no reader can decode does not stop the run, and is still named", async () => {
	const up = await harnessUpload({ notes: { "Character/Bob.md": BOB, "Character/Old.md": OLD([FIELD("Notes", "&#1114112;")]) }, changes: [] });
	assert.ok(sent(up).some((e) => e.id === BOB_ID), "Bob did not travel: " + JSON.stringify(sent(up)));
	assert.ok(up.notices.some((n) => /Character "Old"/.test(n) && /old layout/.test(n)), up.notices.join(" | "));
});

test("★ Upload's notices name every old note it left out, not only the first refusal", async () => {
	const second = ["## Base", FIELD("Id", "019e0000-0000-7000-8000-0000000000c3"), FIELD("Name", "Older"), ""].join("\n");
	const up = await harnessUpload({ notes: { "Character/Bob.md": BOB, "Character/Old.md": OLD([]), "Character/Older.md": second }, changes: [] });
	assert.ok(up.notices.some((n) => /2 notes are still in the old layout/.test(n) && n.includes('Character "Old"') && n.includes('Character "Older"')), up.notices.join(" | "));
});

const CAROL_ID = "019e0000-0000-7000-8000-0000000000c9";
const up1 = (id: string, name: string) => ({ op: "upsert", type: "character", id, change_seq: 1, updated_at: "x", element: { id, name } });

test("★ Upload's one visible old-layout notice says where the names beyond five are, and the failures line names a failure not already explained", async () => {
	const many: Record<string, string> = { "Character/Bob.md": BOB };
	for (let i = 0; i < 6; i++) many[`Character/Old${i}.md`] = ["## Base", FIELD("Id", `019e0000-0000-7000-8000-00000000010${i}`), FIELD("Name", `Old${i}`), ""].join("\n");
	const up = await harnessUpload({ notes: many, changes: [] });
	assert.ok(up.notices.some((n) => /6 notes are still in the old layout/.test(n) && /and 1 more \(named in the console\)/.test(n)), up.notices.join(" | "));
});

test("★ a front-matter note holding an old note's id is not sent over the element: both are named (an archive copy)", async () => {
	const twin = `---\nid: ${OLD_ID}\nname: Archive\n---\n\n### Description\n\nOutdated prose.\n`;
	const up = await harnessUpload({ notes: { "Character/Old.md": OLD([]), "Character/Archive/Old copy.md": twin }, changes: [{ op: "upsert", type: "character", id: OLD_ID, change_seq: 7, updated_at: "x", element: { id: OLD_ID, name: "Old" } }] });
	assert.ok(!sent(up).some((e) => e.id === OLD_ID), "the archive copy overwrote the element: " + JSON.stringify(sent(up)));
});

test("★ ids written in a left-out old note keep their place on the deleted list", async () => {
	const linking = ["## Base", FIELD("Id", OLD_ID), FIELD("Name", "Old"), `- <span class="multi-link-field" data-tooltip="Multi Character">Friends</span>: [[${BOB_ID}]]`, ""].join("\n");
	const up = await harnessUpload({ notes: { "Character/Old.md": linking }, changes: [], deleted: [BOB_ID] });
	const kept = (up.settings as unknown as { deletedOnServer: Record<string, string[]> }).deletedOnServer[UPLOAD_WID];
	assert.ok(kept.includes(BOB_ID), "an id an old note names fell off the deleted list: " + JSON.stringify(kept));
});

test("★ an id written in a left-out old note with an HTML-encoded dash still guards its place on the deleted list", async () => {
	const encoded = BOB_ID.replace("-", "&#45;");
	const linking = ["## Base", FIELD("Id", OLD_ID), FIELD("Name", "Old"), `- <span class="multi-link-field" data-tooltip="Multi Character">Friends</span>: [[${encoded}]]`, ""].join("\n");
	const up = await harnessUpload({ notes: { "Character/Old.md": linking }, changes: [], deleted: [BOB_ID] });
	const kept = (up.settings as unknown as { deletedOnServer: Record<string, string[]> }).deletedOnServer[UPLOAD_WID];
	assert.ok(kept.includes(BOB_ID), "an encoded id an old note names fell off the deleted list: " + JSON.stringify(kept));
});

test("★ one undecodable entity in an old note does not hide its other encoded ids from the deleted list", async () => {
	const encoded = BOB_ID.replace("-", "&#45;");
	const linking = ["## Base", "## Notes &#1114112;", FIELD("Id", OLD_ID), FIELD("Name", "Old"), `- <span class="multi-link-field" data-tooltip="Multi Character">Friends</span>: [[${encoded}]]`, ""].join("\n");
	const up = await harnessUpload({ notes: { "Character/Old.md": linking }, changes: [], deleted: [BOB_ID] });
	const kept = (up.settings as unknown as { deletedOnServer: Record<string, string[]> }).deletedOnServer[UPLOAD_WID];
	assert.ok(kept.includes(BOB_ID), "an id fell off the deleted list: " + JSON.stringify(kept));
});
