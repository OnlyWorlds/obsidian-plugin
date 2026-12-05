/**
 * A revoked key or token says so (401 `key_revoked`), in words that name the way back. The Download notice and the account
 * check run through the real code on a stubbed keel that answers `key_revoked` to every call; a 401 with another code keeps
 * the words it had. Upload's notice shares the helper and the constant and is not run end to end here.
 */
import "./support/obsidian-shim"; // MUST stay first: routes `obsidian` to the mock
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeApp, setRequestUrl, __notices } from "./support/obsidian-mock";
import { DownloadWorldCommand } from "../Commands/DownloadWorldCommand";
import { checkAccountToken, listAccountWorlds } from "../account/account-api";
import { ACCOUNT_TOKEN_REVOKED, PASTED_TOKEN_REVOKED, WORLD_KEY_REVOKED, isRevokedAnswer } from "../vault/revoked-words";

const TOKEN = "ow_a_revoked0000000000000000000000000000";
const answer = (code: string) => ({ error: { type: "authentication_error", code, message: "keel's own words" } });

async function download(code: string) {
	setRequestUrl(() => ({ status: 401, json: answer(code) }));
	const { app } = makeApp();
	const plugin = { settings: { syncCursors: {}, deletedOnServer: {} }, saveSettings: async () => {} };
	__notices.length = 0;
	const out = await new DownloadWorldCommand(app, { version: "t" }, plugin as never).downloadWithKey("ow_k_revoked", "");
	return { out, notices: [...__notices] };
}

test("★ Download with a revoked world key says it was revoked and where to make a new one", async () => {
	const r = await download("key_revoked");
	assert.equal(r.out, null);
	assert.ok(r.notices.includes(`Download failed: ${WORLD_KEY_REVOKED}`), JSON.stringify(r.notices));
	assert.ok(!r.notices.some((n) => /Invalid PIN or API key/.test(n)), "the wrong words are gone");
});

test("a 401 with another code keeps the words it had (a wrong key or PIN is not a revoked one)", async () => {
	const r = await download("invalid_key");
	assert.ok(r.notices.includes("Download failed: Invalid PIN or API key."), JSON.stringify(r.notices));
	assert.ok(!r.notices.some((n) => /revoked/.test(n)));
});

test("★ a revoked account token says the sign-in ended in the world list, and that a pasted token was revoked in the check", async () => {
	setRequestUrl(() => ({ status: 401, json: answer("key_revoked") }));
	await assert.rejects(checkAccountToken(TOKEN), (e: Error) => e.message === PASTED_TOKEN_REVOKED);
	await assert.rejects(listAccountWorlds(TOKEN), (e: Error) => e.message === ACCOUNT_TOKEN_REVOKED);
});

test("a 401 for an unknown token keeps its words: revoked or copied wrong", async () => {
	setRequestUrl(() => ({ status: 401, json: answer("invalid_key") }));
	await assert.rejects(checkAccountToken(TOKEN), (e: Error) => /revoked, or copied wrong/.test(e.message));
});

test("the decision: only a 401 with the code key_revoked", () => {
	assert.equal(isRevokedAnswer({ status: 401, code: "key_revoked" }), true);
	assert.equal(isRevokedAnswer({ status: 403, code: "key_revoked" }), false);
	assert.equal(isRevokedAnswer({ status: 401, code: "invalid_key" }), false);
	assert.equal(isRevokedAnswer({ status: 401 }), false);
	assert.equal(isRevokedAnswer(null), false);
	assert.equal(isRevokedAnswer(new Error("x")), false);
});

test("both sentences name the way back", () => {
	assert.match(WORLD_KEY_REVOKED, /Make a new key on onlyworlds\.com/);
	assert.match(ACCOUNT_TOKEN_REVOKED, /press Sign out, then Sign in again/);
	assert.match(PASTED_TOKEN_REVOKED, /Make a new one on onlyworlds\.com/);
});
