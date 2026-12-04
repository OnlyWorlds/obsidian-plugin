/**
 * Keys out of the vault's files (#2633, ruled 2026-12-04): where Obsidian has a secret store, the account token, the
 * API key, a typed PIN (and the account name that rides with the token) live there and data.json holds them blank;
 * where it has none, nothing changes. The store is a fake with the real one's shape: app-wide and per device, ids
 * lowercase letters, digits and dashes. A vault's scope lives in that vault's own local storage on that device, never
 * in data.json.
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
	refusedNotice,
	scopeOf,
	secretBackendOf,
	secretId,
	type SecretBackend,
} from "../settings/secret-keeper";
import { TOKEN_IN_STORE_NOTE, TOKEN_REFUSED_NOTE, TOKEN_STORAGE_NOTE, tokenStorageNote } from "../account/account-api";

const KEY = "ow_k_7f3a9c21d4e85b60";
const PIN = "4821";
const TOKEN = "ow_a_91ce0b77aa31f2c4d85e";

/** Obsidian's SecretStorage as far as the plugin sees it: one map per device, ids checked. */
class FakeStore implements SecretBackend {
	map = new Map<string, string>();
	calls = 0;
	getSecret(id: string): string | null {
		return this.map.has(id) ? (this.map.get(id) as string) : null;
	}
	setSecret(id: string, secret: string): void {
		if (!/^[a-z0-9-]+$/.test(id)) throw new Error("bad id " + id);
		this.calls++;
		this.map.set(id, secret);
	}
	deleteSecret(id: string): void {
		this.calls++;
		this.map.delete(id);
	}
}

/** A device: its store and one vault's local storage (a copied or synced vault is another vault there). */
function device(store: unknown = new FakeStore()) {
	const ls = new Map<string, unknown>();
	return {
		store,
		ls,
		app: {
			secretStorage: store,
			loadLocalStorage: (k: string) => (ls.has(k) ? ls.get(k) : null),
			saveLocalStorage: (k: string, d: unknown) => void (d === null ? ls.delete(k) : ls.set(k, d)),
		},
	};
}
/** The same device's store seen from another vault (a copy opened on the same computer). */
const otherVault = (d: ReturnType<typeof device>) => device(d.store);

function plain(over: Record<string, unknown> = {}) {
	return { apiKey: KEY, apiPin: PIN, accountToken: TOKEN, accountUsername: "ada", defaultWorld: "Hyperion", ...over };
}
function blank(over: Record<string, unknown> = {}) {
	return { ...plain({ apiKey: "", apiPin: "", accountToken: "", accountUsername: "" }), ...over };
}
const bytes = (o: unknown) => JSON.stringify(o);
const names = (store: FakeStore) => [...store.map.keys()];

test("★ a vault with its keys in plain text moves them to the store on first start, and data.json then holds none of them", () => {
	const d = device();
	const open = openSettings(d.app, plain());
	assert.deepEqual(open.report.moved, ["apiKey", "apiPin", "accountToken", "accountUsername"]);
	assert.equal(open.save, true);
	assert.ok(open.keeper);
	// the plugin keeps reading its settings in memory
	assert.equal(open.settings.apiKey, KEY);
	assert.equal(open.settings.accountToken, TOKEN);
	assert.equal(open.settings.accountUsername, "ada");
	const onDisk = diskForm(open.settings, open.keeper);
	for (const secret of [KEY, PIN, TOKEN]) assert.equal(bytes(onDisk).includes(secret), false, "a secret is still in data.json");
	assert.equal(onDisk.accountUsername, "", "the name rides with the token");
	assert.equal(onDisk.defaultWorld, "Hyperion", "the rest is untouched");
	// the scope is this vault's, on this device, and not in the file
	const scope = scopeOf(d.app) as string;
	assert.match(scope, /^[0-9a-f]{12}$/);
	assert.equal(bytes(onDisk).includes(scope), false);
	for (const f of SECRET_FIELDS) assert.ok(names(d.store as FakeStore).includes(secretId(scope, f)));
});

test("★ the next start reads them back from the store, data.json blank: signed in, and nothing is written", () => {
	const d = device();
	const first = openSettings(d.app, plain());
	const disk = diskForm(first.settings, first.keeper);
	const before = (d.store as FakeStore).calls;
	const second = openSettings(d.app, { ...disk });
	assert.equal(second.settings.apiKey, KEY);
	assert.equal(second.settings.apiPin, PIN);
	assert.equal(second.settings.accountToken, TOKEN);
	assert.equal(second.settings.accountUsername, "ada");
	assert.equal(second.save, false, "a plain restart writes nothing");
	assert.deepEqual(second.report.moved, []);
	diskForm(second.settings, second.keeper);
	assert.equal((d.store as FakeStore).calls, before, "a save with nothing changed gives the store nothing");
});

test("a fresh vault on a new Obsidian: no notice and no write; its scope is made in the vault's local storage", () => {
	const d = device();
	const open = openSettings(d.app, blank());
	assert.equal(open.save, false);
	assert.equal(open.report.moved.length, 0);
	assert.match(String(d.ls.get("onlyworlds-secret-scope")), /^[0-9a-f]{12}$/);
	assert.equal((d.store as FakeStore).calls, 0);
});

test("a key typed later goes to the store, not the file; a second, different key replaces the first", () => {
	const d = device();
	const open = openSettings(d.app, blank());
	open.settings.apiKey = KEY;
	assert.equal(diskForm(open.settings, open.keeper).apiKey, "");
	const id = secretId(open.keeper!.scope, "apiKey");
	assert.equal((d.store as FakeStore).map.get(id), KEY);
	open.settings.apiKey = "ow_k_second0000000000";
	assert.equal(diskForm(open.settings, open.keeper).apiKey, "");
	assert.equal((d.store as FakeStore).map.get(id), "ow_k_second0000000000");
});

test("★ signing out takes the token and the name out of the store, and the next start is signed out", () => {
	const d = device();
	const open = openSettings(d.app, plain());
	open.settings.accountToken = "";
	open.settings.accountUsername = "";
	const disk = diskForm(open.settings, open.keeper);
	const store = d.store as FakeStore;
	assert.equal(store.getSecret(secretId(open.keeper!.scope, "accountToken")), null, "taken out, not left as an empty entry");
	const again = openSettings(d.app, { ...disk });
	assert.equal(again.settings.accountToken, "");
	assert.equal(again.settings.apiKey, KEY, "the others stay");
});

test("a store with no deleteSecret forgets a value as the empty string", () => {
	const store = new FakeStore();
	delete (store as { deleteSecret?: unknown }).deleteSecret;
	Object.defineProperty(store, "deleteSecret", { value: undefined });
	const d = device(store);
	const open = openSettings(d.app, plain());
	open.settings.accountToken = "";
	diskForm(open.settings, open.keeper);
	assert.equal(store.getSecret(secretId(open.keeper!.scope, "accountToken")), "");
	assert.equal(openSettings(d.app, blank()).settings.accountToken, "");
});

test("★ a store that throws leaves the keys in data.json, says which, and a later save with a working store moves them", () => {
	const inner = new FakeStore();
	let broken = true;
	const backend: SecretBackend = {
		getSecret: (id) => inner.getSecret(id),
		setSecret: (id, v) => {
			if (broken) throw new Error("keychain locked");
			inner.setSecret(id, v);
		},
	};
	const d = device(backend);
	const open = openSettings(d.app, plain());
	assert.deepEqual(open.report.refused, ["apiKey", "apiPin", "accountToken", "accountUsername"]);
	assert.deepEqual(open.report.moved, []);
	assert.equal(open.keeper!.allKept, false);
	const disk = diskForm(open.settings, open.keeper);
	assert.equal(disk.apiKey, KEY, "never lost");
	assert.equal(disk.accountToken, TOKEN);
	assert.equal(tokenStorageNote({ secretKeeper: open.keeper }), TOKEN_REFUSED_NOTE, "and the words say the store did not take it, not that the person should upgrade");
	assert.match(keptWhere({ secretKeeper: open.keeper }, "apiKey"), /did not take it/);
	broken = false;
	const healed = diskForm(open.settings, open.keeper);
	assert.equal(healed.apiKey, "");
	assert.equal(inner.map.get(secretId(open.keeper!.scope, "apiKey")), KEY);
	assert.equal(open.keeper!.allKept, true);
});

test("★ a store that takes the write and reads back something else is refused like a throw (a lying store)", () => {
	const lying: SecretBackend = { getSecret: () => null, setSecret: () => undefined };
	const open = openSettings(device(lying).app, plain());
	assert.deepEqual(open.report.moved, []);
	assert.equal(open.report.refused.length, 4);
	assert.equal(diskForm(open.settings, open.keeper).accountToken, TOKEN);
});

test("one field refused, the rest kept: only the refused one stays in the file", () => {
	const inner = new FakeStore();
	const backend: SecretBackend = {
		getSecret: (id) => inner.getSecret(id),
		setSecret: (id, v) => {
			if (id.endsWith("api-pin")) throw new Error("no");
			inner.setSecret(id, v);
		},
	};
	const open = openSettings(device(backend).app, plain());
	assert.deepEqual(open.report.refused, ["apiPin"]);
	const disk = diskForm(open.settings, open.keeper);
	assert.equal(disk.apiKey, "");
	assert.equal(disk.accountToken, "");
	assert.equal(disk.apiPin, PIN);
});

test("★ a store whose read throws at start reads as empty, and no later save of what was not changed touches the store (a read failure never wipes it)", () => {
	const inner = new FakeStore();
	const first = device(inner);
	const moved = openSettings(first.app, plain());
	const disk = diskForm(moved.settings, moved.keeper);
	let reading = false;
	let writes = 0;
	const backend: SecretBackend = {
		getSecret: (id) => {
			if (reading) throw new Error("locked");
			return inner.getSecret(id);
		},
		setSecret: (id, v) => {
			writes++;
			inner.setSecret(id, v);
		},
		deleteSecret: (id) => {
			writes++;
			inner.deleteSecret(id);
		},
	};
	const d = device(backend);
	d.ls.set("onlyworlds-secret-scope", first.ls.get("onlyworlds-secret-scope"));
	reading = true;
	const open = openSettings(d.app, { ...disk });
	assert.equal(open.settings.accountToken, "");
	diskForm(open.settings, open.keeper); // an unrelated save
	assert.equal(writes, 0, "nothing was given to the store for a value nobody changed");
	reading = false;
	assert.equal(inner.getSecret(secretId(first.ls.get("onlyworlds-secret-scope") as string, "accountToken")), TOKEN);
});

test("★ two vaults on one device never see each other's keys; a copy of a vault opened on the same device starts with none of the original's", () => {
	const a = device();
	const first = openSettings(a.app, plain());
	const diskA = diskForm(first.settings, first.keeper);
	const b = otherVault(a);
	const second = openSettings(b.app, plain({ apiKey: "ow_k_other000000000000", accountToken: "ow_a_other0000000000000", accountUsername: "bob" }));
	assert.notEqual(second.keeper!.scope, first.keeper!.scope);
	const aAgain = openSettings(a.app, { ...diskA });
	assert.equal(aAgain.settings.apiKey, KEY);
	assert.equal(aAgain.settings.accountUsername, "ada");
	// the copy: the original's blank data.json, in a vault this device has not met
	const copy = openSettings(otherVault(a).app, { ...diskA });
	assert.equal(copy.settings.apiKey, "");
	assert.equal(copy.settings.accountToken, "");
});

test("★ Sync: a file written on one device opened on another has no secrets there and no name without its token; the first device keeps its own pair", () => {
	const laptop = device();
	const l = openSettings(laptop.app, plain());
	const fileFromLaptop = diskForm(l.settings, l.keeper);
	const phone = device();
	const p = openSettings(phone.app, { ...fileFromLaptop });
	assert.equal(p.settings.accountToken, "");
	assert.equal(p.settings.apiKey, "");
	assert.equal(p.settings.accountUsername, "", "no name without its token");
	assert.equal(p.save, false, "nothing to write: the phone is simply signed out");
	// the phone signs in as bob and its file reaches the laptop: the laptop keeps ada with her own token
	p.settings.accountToken = "ow_a_bob00000000000000";
	p.settings.accountUsername = "bob";
	const fileFromPhone = diskForm(p.settings, p.keeper);
	const back = openSettings(laptop.app, { ...fileFromPhone });
	assert.equal(back.settings.accountToken, TOKEN);
	assert.equal(back.settings.accountUsername, "ada");
	assert.equal(back.settings.apiKey, KEY);
});

test("★ a file that changes under a running plugin: plain text that arrived is moved and scrubbed from the secrets alone (fromDisk), a newer typed value stays", () => {
	const d = device();
	const open = openSettings(d.app, plain());
	open.settings.apiKey = "ow_k_typed00000000000";
	diskForm(open.settings, open.keeper);
	// an older Obsidian's save arrives: the old key and a new PIN in plain text
	const { values, report } = open.keeper!.fromDisk({ apiKey: KEY, apiPin: "9999", accountToken: "", accountUsername: "" });
	assert.equal(values.accountToken, TOKEN, "a field the file holds blank is read from the store");
	assert.equal(values.apiKey, "ow_k_typed00000000000", "the store's newer key wins over the file's older one");
	assert.equal(values.apiPin, PIN, "a different plain PIN beside one the store holds: the store's wins too");
	assert.deepEqual(report.kept.sort(), ["apiKey", "apiPin"]);
});

test("★ plain text beside a value the store already holds: the store's wins and the file is scrubbed; the same value is scrubbed without a notice", () => {
	const d = device();
	const first = openSettings(d.app, plain());
	diskForm(first.settings, first.keeper);
	// an older data.json (Sync, a git restore) with the key as it was, while the store holds a newer one
	first.settings.apiKey = "ow_k_newer00000000000";
	diskForm(first.settings, first.keeper);
	const stale = blank({ apiKey: KEY, accountToken: TOKEN });
	const again = openSettings(d.app, stale);
	assert.deepEqual(again.report.kept, ["apiKey"]);
	assert.deepEqual(again.report.scrubbed, ["accountToken"]);
	assert.deepEqual(again.report.moved, [], "nothing new to say");
	assert.equal(again.settings.apiKey, "ow_k_newer00000000000", "the newer typed value is not overwritten");
	assert.equal(again.save, true, "and the file is rewritten without the plain text");
	assert.equal(diskForm(again.settings, again.keeper).apiKey, "");
	assert.equal(bytes(diskForm(again.settings, again.keeper)).includes(KEY), false);
});

test("an Obsidian with no secret store, a half one, or no local storage changes nothing: the keys stay in data.json, no keeper", () => {
	const ls = { loadLocalStorage: () => null, saveLocalStorage: () => undefined };
	for (const app of [{ ...ls }, { ...ls, secretStorage: undefined }, { ...ls, secretStorage: {} }, { ...ls, secretStorage: { getSecret: () => null } }, { secretStorage: new FakeStore() }, null, undefined]) {
		const open = openSettings(app, plain());
		assert.equal(open.keeper, null);
		assert.equal(open.save, false);
		assert.equal(diskForm(open.settings, open.keeper).apiKey, KEY);
		assert.equal(diskForm(open.settings, open.keeper).accountToken, TOKEN);
	}
	assert.equal(secretBackendOf({ secretStorage: {} }), null);
});

test("a downgrade after the move: the file holds them blank, the old Obsidian reads them as not set, nothing throws", () => {
	const d = device();
	const first = openSettings(d.app, plain());
	const disk = diskForm(first.settings, first.keeper);
	const old = openSettings({}, { ...disk });
	assert.equal(old.settings.accountToken, "");
	assert.equal(old.settings.apiKey, "");
});

test("secret ids are valid for the store; a scope is stable in a vault's local storage and differs between vaults", () => {
	const scope = newScope();
	const ids = SECRET_FIELDS.map((f) => secretId(scope, f));
	for (const id of ids) assert.match(id, /^[a-z0-9-]+$/);
	assert.equal(new Set(ids).size, 4);
	const d = device();
	assert.equal(scopeOf(d.app), scopeOf(d.app));
	assert.notEqual(scopeOf(d.app), scopeOf(device().app));
	d.ls.set("onlyworlds-secret-scope", "not a scope");
	assert.match(scopeOf(d.app) as string, /^[0-9a-f]{12}$/, "a damaged value is replaced");
});

test("the words: what moved, that the store is this device's and old copies remain; what a store refused; where each field is kept", () => {
	const moved = movedNotice(["apiKey", "accountToken", "accountUsername"]);
	assert.match(moved, /API key, account token out of/);
	assert.match(moved, /on another device .* sign in and enter them again/);
	assert.match(moved, /git history/);
	assert.doesNotMatch(moved, /account name/);
	assert.match(moved, /make a new API key and sign out and sign in again for a new token/);
	assert.doesNotMatch(movedNotice(["apiPin"]), /new API key|new token/, "a PIN alone needs no renewing advice");
	assert.match(refusedNotice(["apiPin"]), /did not take your PIN/);
	const d = device();
	const open = openSettings(d.app, plain());
	assert.equal(tokenStorageNote({ secretKeeper: open.keeper }), TOKEN_IN_STORE_NOTE);
	assert.match(keptWhere({ secretKeeper: open.keeper }, "apiKey"), /secret store on this device/);
	assert.match(keptWhere({ secretKeeper: null }, "apiKey"), /1\.11\.4/);
	assert.equal(tokenStorageNote({ secretKeeper: null }), TOKEN_STORAGE_NOTE);
});

test("a keeper holds every field until the store refuses one, and refuses it on the write that fails", () => {
	const inner = new FakeStore();
	let refuse = false;
	const k = new SecretKeeper(
		{
			getSecret: (id) => inner.getSecret(id),
			setSecret: (id, v) => {
				if (refuse) throw new Error("no");
				inner.setSecret(id, v);
			},
		},
		"abcabcabcabc"
	);
	assert.ok(SECRET_FIELDS.every((f) => k.keeps(f)));
	assert.equal(k.allKept, true);
	const v = { apiKey: KEY, apiPin: "", accountToken: "", accountUsername: "" };
	assert.equal(k.toDisk(v).apiKey, "");
	refuse = true;
	assert.equal(k.toDisk({ ...v, apiKey: "ow_k_changed0000000000" }).apiKey, "ow_k_changed0000000000");
	assert.equal(k.keeps("apiKey"), false);
	assert.equal(k.keeps("apiPin"), true);
});

test("★ a refused write clears the value the store held before it, so the old token cannot win at the next start", () => {
	const inner = new FakeStore();
	let broken = false;
	const backend: SecretBackend = {
		getSecret: (id) => inner.getSecret(id),
		setSecret: (id, v) => {
			if (broken) throw new Error("keychain locked");
			inner.setSecret(id, v);
		},
		deleteSecret: (id) => inner.deleteSecret(id),
	};
	const d = device(backend);
	const open = openSettings(d.app, plain());
	diskForm(open.settings, open.keeper);
	broken = true; // the person signs in again with a new token while the store will not write
	open.settings.accountToken = "ow_a_new00000000000000";
	const disk = diskForm(open.settings, open.keeper);
	assert.equal(disk.accountToken, "ow_a_new00000000000000", "kept in the file, as before");
	assert.equal(inner.getSecret(secretId(open.keeper!.scope, "accountToken")), null, "and the revoked old token is not left in the store");
	broken = false;
	const next = openSettings(d.app, { ...disk });
	assert.equal(next.settings.accountToken, "ow_a_new00000000000000", "so the next start takes the new one, not the old");
	assert.deepEqual(next.report.moved.includes("accountToken"), true);
});

test("a store that takes a write and reads back something else is cleared too, not left holding what it had", () => {
	const inner = new FakeStore();
	let lie = false;
	const backend: SecretBackend = {
		getSecret: (id) => (lie ? "something else" : inner.getSecret(id)),
		setSecret: (id, v) => inner.setSecret(id, v),
		deleteSecret: (id) => inner.deleteSecret(id),
	};
	const d = device(backend);
	const open = openSettings(d.app, plain());
	diskForm(open.settings, open.keeper);
	lie = true;
	open.settings.apiKey = "ow_k_changed0000000000";
	diskForm(open.settings, open.keeper);
	assert.equal(inner.getSecret(secretId(open.keeper!.scope, "apiKey")), null);
});

test("a local storage that does not keep the scope gives no keeper (it would sign the person out at every start)", () => {
	const dropping = { secretStorage: new FakeStore(), loadLocalStorage: () => null, saveLocalStorage: () => undefined };
	assert.equal(scopeOf(dropping), null);
	const open = openSettings(dropping, plain());
	assert.equal(open.keeper, null);
	assert.equal(diskForm(open.settings, open.keeper).apiKey, KEY, "the keys stay in data.json as before");
});

test("refusedNotice names only real secrets and counts them: a token refused with its name reads as one thing", () => {
	assert.match(refusedNotice(["accountToken", "accountUsername"]), /did not take your account token, so it stays/);
	assert.match(refusedNotice(["apiKey", "apiPin", "accountUsername"]), /API key, PIN, so they stay/);
});

test("at start a refused move never clears what the store held (only a save's refusal does): a failed read plus an old plain file leaves the stored value", () => {
	const inner = new FakeStore();
	const first = device(inner);
	const opened = openSettings(first.app, plain());
	diskForm(opened.settings, opened.keeper);
	let readFails = true;
	const backend: SecretBackend = {
		getSecret: (id) => {
			if (readFails) throw new Error("locked");
			return inner.getSecret(id);
		},
		setSecret: () => {
			throw new Error("locked");
		},
		deleteSecret: (id) => inner.deleteSecret(id),
	};
	const d = device(backend);
	d.ls.set("onlyworlds-secret-scope", first.ls.get("onlyworlds-secret-scope"));
	const open = openSettings(d.app, blank({ accountToken: "ow_a_oldfromgit00000000" }));
	assert.deepEqual(open.report.refused, ["accountToken"]);
	readFails = false;
	assert.equal(inner.getSecret(secretId(first.ls.get("onlyworlds-secret-scope") as string, "accountToken")), TOKEN, "the good stored token survived the start");
});

test("a field the store refused earlier and takes later (an external file with it in plain text) is marked kept again", () => {
	const inner = new FakeStore();
	let broken = true;
	const backend: SecretBackend = {
		getSecret: (id) => inner.getSecret(id),
		setSecret: (id, v) => {
			if (broken) throw new Error("no");
			inner.setSecret(id, v);
		},
	};
	const d = device(backend);
	const open = openSettings(d.app, blank());
	open.settings.apiKey = KEY;
	diskForm(open.settings, open.keeper);
	assert.equal(open.keeper!.keeps("apiKey"), false);
	broken = false;
	const { report } = open.keeper!.fromDisk({ apiKey: "ow_k_arrived000000000000", apiPin: "", accountToken: "", accountUsername: "" });
	assert.deepEqual(report.moved, ["apiKey"]);
	assert.equal(open.keeper!.keeps("apiKey"), true);
});
