/**
 * A note left as a stub because its element is hidden holds an id and no
 * name. It is never sent, so Validate must not count its missing name as an
 * error: an error holds back the whole world's Upload and Copy.
 */
import "./support/obsidian-shim"; // MUST stay first: routes `obsidian` to the mock
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeApp } from "./support/obsidian-mock";
import { WorldService } from "../Scripts/WorldService";
import { ValidateWorldCommand } from "../Commands/ValidateWorldCommand";
import { isStubNote, stubNote } from "../sync/hidden-on-server";
import { ExportWorldCommand } from "../Commands/ExportWorldCommand";
import { V2Client } from "../client-v2";

const W = "OnlyWorlds/Worlds/W";
const ID = "019a0000-0000-7000-8000-0000000000f1";

test("a hidden element's stub, as the plugin writes it, is no Validate error", async () => {
	const stub = stubNote(`---\nname: Gela\nid: ${ID}\n---\n\n### Description\n\nA city.\n`, "Location");
	assert.ok(isStubNote(stub), "the writer's output is a stub");
	const { app, vault } = makeApp();
	await vault.seed(`${W}/World.md`, "# World Overview: W\n");
	await vault.seed(`${W}/Elements/Location/Gela.md`, stub);
	const cmd = new ValidateWorldCommand(app, {} as never, new WorldService(app), false);
	await cmd.execute("W");
	assert.equal(cmd.errorCount, 0, JSON.stringify(cmd.errors));
});

const FRIEND = "019a0000-0000-7000-8000-0000000000f2";

async function uploadWithStub(latest: "upsert" | "hidden"): Promise<Record<string, unknown>[]> {
	const proto = V2Client.prototype as unknown as Record<string, unknown>;
	const saved = Object.fromEntries(["changesWalk", "bulkCreate", "update", "getWorld", "patchWorld"].map((k) => [k, proto[k]]));
	const { app, vault } = makeApp();
	await vault.seed(`${W}/World.md`, "# World Overview: W\n\n- **API Key:** ow_k_test\n");
	await vault.seed(`${W}/Elements/Character/Gela.md`, stubNote(`---\nname: Gela\nid: ${ID}\n---\n\nA friend.\n`, "Character"));
	await vault.seed(`${W}/Elements/Character/Ireena.md`, `---\nname: Ireena\nid: ${FRIEND}\nfriends:\n  - ${ID}\n---\n\n### Description\n\nHer friend.\n`);
	const row = (id: string, seq: number, op: string, reason?: string) => ({ id, type: "character", op, reason, change_seq: seq });
	const changes = [row(FRIEND, 1, "upsert"), row(ID, 2, "delete", "hidden"), ...(latest === "upsert" ? [row(ID, 3, "upsert")] : [])];
	const sent: Record<string, unknown>[] = [];
	proto.changesWalk = async () => ({ changes, cursor: null, head: 3 });
	proto.bulkCreate = async () => ({ errors: false, items: [] });
	proto.update = async (_t: string, _id: string, body: Record<string, unknown>) => {
		sent.push(body);
		return {};
	};
	const cmd = new ExportWorldCommand(app, {} as never, new WorldService(app));
	try {
		const { data, run } = await cmd.collectRun("W");
		await (cmd as unknown as { uploadViaV2(pin: number, w: string, d: unknown, r: unknown): Promise<void> }).uploadViaV2(1234, "W", data, run);
	} finally {
		Object.assign(proto, saved);
	}
	return sent;
}

test("a link to a stub's element is kept once the world serves that element again", async () => {
	const sent = await uploadWithStub("upsert");
	assert.equal(sent.length, 1, "only Ireena is sent, never the stub");
	assert.deepEqual(sent[0].friends, [ID]);
});

test("a link to an element still hidden is left out, as before", async () => {
	const sent = await uploadWithStub("hidden");
	assert.deepEqual(sent[0].friends, []);
});
