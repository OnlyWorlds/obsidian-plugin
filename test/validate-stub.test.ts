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
