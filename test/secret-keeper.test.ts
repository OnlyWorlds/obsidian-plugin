/**
 * Keys out of the vault's files (#2633, ruled 2026-12-04): where Obsidian has a secret store, the account token, the
 * API key and a typed PIN live there and data.json holds them blank; where it has none, nothing changes. The store is
 * a fake with the real one's shape: app-wide, no delete, ids lowercase letters, digits and dashes.
 */
import "./support/obsidian-shim"; // MUST stay first: routes `obsidian` to the mock
import { test } from "node:test";
import assert from "node:assert/strict";
import {
	SECRET_FIELDS,
	SecretKeeper,
	diskForm,
	keptWhere,
	movedNotice,
	newScope,
	openSettings,
	secretBackendOf,
	secretId,
	type SecretBackend,
	type SecretValues,
} from "../settings/secret-keeper";
import { TOKEN_IN_STORE_NOTE, TOKEN_STORAGE_NOTE, tokenStorageNote } from "../account/account-api";

const KEY = "ow_k_7f3a9c21d4e85b60";
const PIN = "4821";
const TOKEN = "ow_a_91ce0b77aa31f2c4d85e";

/** Obsidian's SecretStorage as far as the plugin sees it: one map for the whole app, ids checked, no delete. */
class FakeStore implements SecretBackend {
	map = new Map<string, string>();
	sets = 0;
	getSecret(id: string): string | null {
		return this.map.has(id) ? (this.map.get(id) as string) : null;
	}
	setSecret(id: string, secret: string): void {
		if (!/^[a-z0-9-]+$/.test(id)) throw new Error("bad id " + id);
		this.sets++;
		this.map.set(id, secret);
	}
}

function plain(over: Partial<SecretValues> = {}) {
	return { apiKey: KEY, apiPin: PIN, accountToken: TOKEN, secretScope: "", accountUsername: "ada", defaultWorld: "Hyperion", ...over };
}
function blank(over: Record<string, unknown> = {}) {
	return { ...plain({ apiKey: "", apiPin: "", accountToken: "" }), ...over };
}
const appOf = (store: unknown) => ({ secretStorage: store });
const bytes = (o: unknown) => JSON.stringify(o);

test("★ a vault with its keys in plain text moves all three to the store on first start, and data.json then holds none of them", () => {
	const store = new FakeStore();
	const open = openSettings(appOf(store), plain());
	assert.deepEqual(open.report.moved, ["apiKey", "apiPin", "accountToken"]);
	assert.equal(open.save, true);
	assert.ok(open.keeper);
	// the plugin keeps reading its settings in memory
	assert.equal(open.settings.apiKey, KEY);
	assert.equal(open.settings.accountToken, TOKEN);
	const onDisk = diskForm(open.settings, open.keeper);
	for (const secret of [KEY, PIN, TOKEN]) assert.equal(bytes(onDisk).includes(secret), false, "a secret is still in data.json");
	// the rest of the settings is untouched
	assert.equal(onDisk.defaultWorld, "Hyperion");
	assert.equal(onDisk.accountUsername, "ada");
	assert.match(onDisk.secretScope, /^[0-9a-f]{12}$/);
	// and the store holds them under this vault's ids
	for (const f of SECRET_FIELDS) assert.ok([...store.map.keys()].includes(secretId(open.settings.secretScope, f)));
});

test("★ the next start reads them back from the store, data.json blank: signed in, and nothing is written", () => {
	const store = new FakeStore();
	const first = openSettings(appOf(store), plain());
	const disk = diskForm(first.settings, first.keeper);
	const before = store.sets;
	const second = openSettings(appOf(store), { ...disk });
	assert.equal(second.settings.apiKey, KEY);
	assert.equal(second.settings.apiPin, PIN);
	assert.equal(second.settings.accountToken, TOKEN);
	assert.equal(second.save, false, "a plain restart writes nothing");
	assert.deepEqual(second.report.moved, []);
	diskForm(second.settings, second.keeper);
	assert.equal(store.sets, before, "a save with nothing changed gives the store nothing");
});

test("a fresh vault on a new Obsidian gets a scope, no notice, and a save that writes the scope", () => {
	const store = new FakeStore();
	const open = openSettings(appOf(store), blank());
	assert.equal(open.report.moved.length, 0);
	assert.equal(open.save, true);
	assert.match(open.settings.secretScope, /^[0-9a-f]{12}$/);
	assert.equal(store.sets, 0);
});

test("a key typed later goes to the store, not the file; a second, different key replaces the first", () => {
	const store = new FakeStore();
	const open = openSettings(appOf(store), blank());
	open.settings.apiKey = KEY;
	assert.equal(diskForm(open.settings, open.keeper).apiKey, "");
	assert.equal(store.map.get(secretId(open.settings.secretScope, "apiKey")), KEY);
	open.settings.apiKey = "ow_k_second0000000000";
	assert.equal(diskForm(open.settings, open.keeper).apiKey, "");
	assert.equal(store.map.get(secretId(open.settings.secretScope, "apiKey")), "ow_k_second0000000000");
});

test("signing out forgets the token in the store (no delete there: the empty string), and the next start is signed out", () => {
	const store = new FakeStore();
	const open = openSettings(appOf(store), plain());
	open.settings.accountToken = "";
	const disk = diskForm(open.settings, open.keeper);
	assert.equal(store.map.get(secretId(open.settings.secretScope, "accountToken")), "");
	const again = openSettings(appOf(store), { ...disk });
	assert.equal(again.settings.accountToken, "");
	assert.equal(again.settings.apiKey, KEY, "the others stay");
});

test("★ a store that throws leaves the keys in data.json, says which, and a later save with a working store moves them", () => {
	const store = new FakeStore();
	let broken = true;
	const backend: SecretBackend = {
		getSecret: (id) => store.getSecret(id),
		setSecret: (id, v) => {
			if (broken) throw new Error("keychain locked");
			store.setSecret(id, v);
		},
	};
	const open = openSettings(appOf(backend), plain());
	assert.deepEqual(open.report.refused, ["apiKey", "apiPin", "accountToken"]);
	assert.deepEqual(open.report.moved, []);
	assert.equal(open.keeper!.allKept, false);
	const disk = diskForm(open.settings, open.keeper);
	assert.equal(disk.apiKey, KEY, "never lost");
	assert.equal(disk.accountToken, TOKEN);
	assert.equal(tokenStorageNote({ secretKeeper: open.keeper }), TOKEN_STORAGE_NOTE, "and the words say it is in the file");
	broken = false;
	const healed = diskForm(open.settings, open.keeper);
	assert.equal(healed.apiKey, "");
	assert.equal(store.map.get(secretId(open.settings.secretScope, "apiKey")), KEY);
	assert.equal(open.keeper!.allKept, true);
});

test("★ a store that takes the write and reads back something else is refused like a throw (a lying store)", () => {
	const lying: SecretBackend = { getSecret: () => null, setSecret: () => undefined };
	const open = openSettings(appOf(lying), plain());
	assert.deepEqual(open.report.moved, []);
	assert.equal(open.report.refused.length, 3);
	assert.equal(diskForm(open.settings, open.keeper).accountToken, TOKEN);
	assert.equal(open.save, true, "the scope is still written");
});

test("one field refused, two kept: only the refused one stays in the file", () => {
	const store = new FakeStore();
	const backend: SecretBackend = {
		getSecret: (id) => store.getSecret(id),
		setSecret: (id, v) => {
			if (id.endsWith("api-pin")) throw new Error("no");
			store.setSecret(id, v);
		},
	};
	const open = openSettings(appOf(backend), plain());
	assert.deepEqual(open.report.moved, ["apiKey", "accountToken"]);
	assert.deepEqual(open.report.refused, ["apiPin"]);
	const disk = diskForm(open.settings, open.keeper);
	assert.equal(disk.apiKey, "");
	assert.equal(disk.accountToken, "");
	assert.equal(disk.apiPin, PIN);
});

test("a store whose read throws at start is read as empty: signed out, nothing thrown", () => {
	const backend: SecretBackend = {
		getSecret: () => {
			throw new Error("locked");
		},
		setSecret: () => undefined,
	};
	const open = openSettings(appOf(backend), blank({ secretScope: "abc123abc123" }));
	assert.equal(open.settings.accountToken, "");
});

test("two vaults share one store and never see each other's keys; one vault's scope is stable across starts", () => {
	const store = new FakeStore();
	const a = openSettings(appOf(store), plain());
	const b = openSettings(appOf(store), plain({ apiKey: "ow_k_other000000000000", accountToken: "ow_a_other0000000000000" }));
	assert.notEqual(a.settings.secretScope, b.settings.secretScope);
	const diskA = diskForm(a.settings, a.keeper);
	const diskB = diskForm(b.settings, b.keeper);
	const aAgain = openSettings(appOf(store), { ...diskA });
	const bAgain = openSettings(appOf(store), { ...diskB });
	assert.equal(aAgain.settings.apiKey, KEY);
	assert.equal(bAgain.settings.apiKey, "ow_k_other000000000000");
	assert.equal(aAgain.settings.secretScope, a.settings.secretScope);
});

test("a data.json that Sync brought from an old Obsidian (plain again) moves in again, and the plain value wins over a stale store", () => {
	const store = new FakeStore();
	const first = openSettings(appOf(store), plain());
	diskForm(first.settings, first.keeper);
	const synced = { ...first.settings, apiKey: "ow_k_newer00000000000", apiPin: "", accountToken: "" };
	const again = openSettings(appOf(store), synced);
	assert.deepEqual(again.report.moved, ["apiKey"]);
	assert.equal(again.settings.apiKey, "ow_k_newer00000000000");
	assert.equal(again.settings.accountToken, TOKEN, "the others still come from the store");
	assert.equal(diskForm(again.settings, again.keeper).apiKey, "");
});

test("★ an Obsidian with no secret store, or a half one, changes nothing: the keys stay in data.json, no scope, no keeper", () => {
	for (const app of [{}, appOf(undefined), appOf({}), appOf({ getSecret: () => null }), null, undefined]) {
		assert.equal(secretBackendOf(app), null);
		const open = openSettings(app, plain());
		assert.equal(open.keeper, null);
		assert.equal(open.save, false);
		assert.equal(open.settings.secretScope, "", "no scope written where there is no store");
		assert.equal(diskForm(open.settings, open.keeper).apiKey, KEY);
		assert.equal(diskForm(open.settings, open.keeper).accountToken, TOKEN);
	}
});

test("a downgrade after the move: the file holds them blank, the old Obsidian reads them as not set, nothing throws", () => {
	const store = new FakeStore();
	const first = openSettings(appOf(store), plain());
	const disk = diskForm(first.settings, first.keeper);
	const old = openSettings({}, { ...disk });
	assert.equal(old.settings.accountToken, "");
	assert.equal(old.settings.apiKey, "");
	assert.equal(old.settings.secretScope, first.settings.secretScope, "the scope is kept for the day the store comes back");
});

test("secret ids are valid for the real store: lowercase letters, digits and dashes, one per field and scope", () => {
	const scope = newScope();
	const ids = SECRET_FIELDS.map((f) => secretId(scope, f));
	for (const id of ids) assert.match(id, /^[a-z0-9-]+$/);
	assert.equal(new Set(ids).size, 3);
	assert.notEqual(newScope(), newScope());
});

test("the words: the notice names what moved and that the store is this device's; settings and the sign-in dialog say where each is", () => {
	const text = movedNotice(["apiKey", "accountToken"]);
	assert.match(text, /API key, account token/);
	assert.match(text, /another device/);
	const store = new FakeStore();
	const open = openSettings(appOf(store), plain());
	assert.equal(tokenStorageNote({ secretKeeper: open.keeper }), TOKEN_IN_STORE_NOTE);
	assert.match(keptWhere({ secretKeeper: open.keeper }, "apiKey"), /secret store on this device/);
	assert.match(keptWhere({ secretKeeper: null }, "apiKey"), /1\.11\.4/);
	assert.equal(tokenStorageNote({ secretKeeper: null }), TOKEN_STORAGE_NOTE);
});

test("a keeper built on its own: keeps() is true for every field until the store refuses one", () => {
	const k = new SecretKeeper(new FakeStore(), "abcabcabcabc");
	assert.ok(SECRET_FIELDS.every((f) => k.keeps(f)));
	assert.equal(k.allKept, true);
});
