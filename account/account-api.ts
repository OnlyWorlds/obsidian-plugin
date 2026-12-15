import { requestUrl, RequestUrlParam } from "obsidian";
import { OwApiError, OwV2Client } from "@onlyworlds/sdk";
import { V2ApiError } from "../client-v2";
import { ACCOUNT_TOKEN_REVOKED, PASTED_TOKEN_REVOKED, isRevokedAnswer } from "../vault/revoked-words";

/**
 * Signing a vault in with an OnlyWorlds account.
 *
 * The credential is an account token (`ow_a_`, made on onlyworlds.com in
 * Account settings under Account tokens), sent as `Authorization: Bearer`. It
 * never goes on a world route: the account lists its worlds, and each world
 * this vault downloads gets its own key, minted on the account and named for
 * the vault, which then works like any pasted key (World.md, Save Element,
 * auto-sync, the PIN asked only for a write).
 *
 * Routes, as keel's OpenAPI document declares them (accounts/api.py):
 *   GET  /api/v2/account                        the profile (username)
 *   GET  /api/v2/account/worlds                 owned and member worlds
 *   POST /api/v2/account/worlds                 create a world {name, pin?, key_name?}
 *        (through the SDK's createAccountWorld since 3.11)
 *   POST /api/v2/account/worlds/{id}/keys       mint a key {scope, name}; for a
 *        member keel binds it to their own membership (409 pin_required when a
 *        member without an account PIN asks for a write key)
 *
 * Reference: Lantern's src/account.ts, which does the same on a phone.
 */

export const API_V2 = "https://www.onlyworlds.com/api/v2";

export interface AccountWorldKey {
	name: string;
	last4: string;
	scope: string;
	revoked: boolean;
}

export interface AccountWorld {
	id: string;
	name: string;
	/** keel's recorded value: "owner", or "collaborator" for a membership. */
	role: "owner" | "collaborator";
	/** A membership's role; absent for the owner. A guest is a player. */
	member_role?: "co_builder" | "contributor" | "guest";
	public_read?: boolean;
	/** last4s only (a member sees only their own keys); never a full key. */
	keys?: AccountWorldKey[];
}

export interface MintedKey {
	key: string;
	/** The key's id on the account (for revoking it), when keel says it. */
	id?: string;
	scope: "write" | "read";
	/** A member whose account has no PIN yet: keel refused the write key, so this one reads. */
	readForWantOfPin: boolean;
}

/** How owRequest waits before its one retry; tests replace `sleep`. */
export const owTiming = {
	sleep: (ms: number): Promise<void> => new Promise((resolve) => window.setTimeout(resolve, ms)),
};

const RETRY_CAP_MS = 10_000;

/** Retry-After as milliseconds (seconds or an HTTP date), capped at 10 s; null when absent or unreadable. */
export function retryAfterMs(headers: Record<string, string> | undefined): number | null {
	if (!headers) return null;
	const raw = Object.entries(headers).find(([k]) => k.toLowerCase() === "retry-after")?.[1];
	if (raw === undefined || String(raw).trim() === "") return null;
	const s = String(raw).trim();
	let ms: number;
	if (/^\d+(\.\d+)?$/.test(s)) ms = Number(s) * 1000;
	else {
		const at = Date.parse(s);
		if (Number.isNaN(at)) return null;
		ms = at - Date.now();
	}
	return Math.min(Math.max(0, ms), RETRY_CAP_MS);
}

/**
 * One request to keel's v2 surface over Obsidian's requestUrl. Errors are
 * keel's envelope, as V2ApiError. A 429 or 503 that carries Retry-After is
 * retried once after that wait, capped at 10 s.
 */
export async function owRequest<T>(
	method: string,
	path: string,
	opts: { token?: string; body?: unknown } = {}
): Promise<T> {
	const headers: Record<string, string> = { "Content-Type": "application/json" };
	if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
	const req: RequestUrlParam = { url: `${API_V2}${path}`, method, headers, throw: false };
	if (opts.body !== undefined) req.body = JSON.stringify(opts.body);

	let response = await requestUrl(req);
	if (response.status === 429 || response.status === 503) {
		const wait = retryAfterMs(response.headers);
		if (wait !== null) {
			await owTiming.sleep(wait);
			response = await requestUrl(req);
		}
	}
	if (response.status >= 400) {
		let code = `http_${response.status}`;
		let message = `API error ${response.status}`;
		let docUrl: string | null = null;
		let param: string | null = null;
		try {
			const parsed = JSON.parse(response.text) as {
				error?: { code?: string; message?: string; doc_url?: string; param?: string };
			} | null;
			const e = parsed && typeof parsed === "object" ? parsed.error : undefined;
			if (e) {
				code = e.code ?? code;
				message = e.message ?? message;
				docUrl = e.doc_url ?? null;
				param = e.param ?? null;
			}
		} catch {
			/* not keel's envelope: the status says enough */
		}
		const err = new V2ApiError(response.status, code, message, docUrl);
		(err as V2ApiError & { param: string | null }).param = param;
		throw err;
	}
	if (response.status === 204) return undefined as unknown as T;
	return response.json as T;
}

export function isAccountToken(token: string): boolean {
	return token.trim().startsWith("ow_a_");
}

export const NOT_A_TOKEN = "That is not an account token. Account tokens start with ow_a_.";

/**
 * `fetch` over Obsidian's requestUrl, for the SDK's client:
 * requestUrl is not held to the browser's cross-origin rules, as every other
 * request of the plugin is not, and a 429 or 503 carrying Retry-After is
 * retried once as owRequest retries it. Only what the SDK reads of an answer
 * is given: ok, status, a header by name, the text, the JSON. Headers come as
 * a plain object, a Headers instance or name-value pairs; a body that is not
 * a string is refused before anything is sent, never dropped.
 */
export function plainHeaders(headers: HeadersInit | undefined): Record<string, string> {
	const out: Record<string, string> = {};
	if (!headers) return out;
	if (typeof Headers !== "undefined" && headers instanceof Headers) {
		headers.forEach((value, name) => (out[name] = value));
	} else if (Array.isArray(headers)) {
		for (const [name, value] of headers) out[name] = value;
	} else {
		for (const [name, value] of Object.entries(headers)) out[name] = String(value);
	}
	return out;
}

export const requestUrlFetch = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
	const body = init?.body;
	if (body !== undefined && body !== null && typeof body !== "string") {
		throw new TypeError("requestUrlFetch sends only a string body; this request was not sent.");
	}
	const req: RequestUrlParam = {
		url: typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,
		method: init?.method ?? "GET",
		headers: plainHeaders(init?.headers),
		throw: false,
	};
	if (typeof body === "string") req.body = body;
	let res = await requestUrl(req);
	if (res.status === 429 || res.status === 503) {
		const wait = retryAfterMs(res.headers);
		if (wait !== null) {
			await owTiming.sleep(wait);
			res = await requestUrl(req);
		}
	}
	const text = res.text ?? "";
	const headers = res.headers ?? {};
	return {
		ok: res.status >= 200 && res.status < 300,
		status: res.status,
		headers: { get: (name: string) => Object.entries(headers).find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1] ?? null },
		text: async () => text,
		json: async () => JSON.parse(text) as unknown,
	} as unknown as Response;
}) as typeof fetch;

/** `signedIn`: the token is the one this vault already holds (its sign-in ended), not one just pasted. */
function networkWords(e: unknown, fallback: string, signedIn = false): Error {
	if (e instanceof V2ApiError || e instanceof OwApiError) {
		if (isRevokedAnswer(e)) return new Error(signedIn ? ACCOUNT_TOKEN_REVOKED : PASTED_TOKEN_REVOKED);
		if (e.status === 401) return new Error("OnlyWorlds does not know that token: it was revoked, or copied wrong. Make a new one on onlyworlds.com, in Account settings under Account tokens.");
		if (e.status === 429) return new Error("Too many requests. Try again in a minute.");
		return new Error(e.message || fallback);
	}
	if (e instanceof Error && e.message) return new Error(`${fallback} (${e.message})`);
	return new Error(fallback);
}

/** Check a token against keel (GET /account) and say who it is. Sends nothing for a non-token. */
export async function checkAccountToken(token: string): Promise<{ username: string }> {
	const t = token.trim();
	if (!isAccountToken(t)) throw new Error(NOT_A_TOKEN);
	let me: { username?: string };
	try {
		me = await owRequest<{ username?: string }>("GET", "/account", { token: t });
	} catch (e) {
		throw networkWords(e, "Signing in did not work. Try again.");
	}
	return { username: me?.username || "your account" };
}

export function signedInLabel(username: string): string {
	return `Signed in as ${username}`;
}

interface AccountStore {
	settings: { accountToken: string; accountUsername: string };
	saveSettings(): Promise<void>;
}

/** Check the token, then keep it and its username. Nothing is kept for a token keel refuses. */
export async function signIn(store: AccountStore, token: string): Promise<string> {
	const t = token.trim();
	const { username } = await checkAccountToken(t);
	store.settings.accountToken = t;
	store.settings.accountUsername = username;
	await store.saveSettings();
	return username;
}

/**
 * Where the token lives, said under it in settings. Obsidian's secret store (app.secretStorage) arrived in
 * 1.11.4 and this plugin's minAppVersion is 1.4.0: where the store is there the token lives in it, out of the
 * vault's files (settings/secret-keeper.ts); on an older Obsidian it stays in plugin data, and the user is told
 * so. Sign-out revokes it either way.
 */
export const TOKEN_STORAGE_NOTE =
	"The token is stored in this vault's plugin data (data.json), which Obsidian Sync and git carry with the vault, " +
	"and anything that reads the vault can read it; Obsidian 1.11.4 or later keeps it in its secret store instead. " +
	"Signing out revokes it on onlyworlds.com.";
export const TOKEN_IN_STORE_NOTE =
	"The token is kept in Obsidian's secret store on this device, not in the vault's files, so Sync, git and a tool pointed at the vault do not carry it. " +
	"Signing out revokes it on onlyworlds.com.";

export const TOKEN_REFUSED_NOTE =
	"Obsidian's secret store did not take the token, so it is in this vault's plugin data (data.json), which Sync and git carry and anything that reads the vault can read. " +
	"Signing out revokes it on onlyworlds.com.";

/** The sentence for the store as this Obsidian has it: in it, refused by it (the token stays in data.json), or none (an older Obsidian). */
export function tokenStorageNote(store: { secretKeeper?: { keeps(field: "accountToken"): boolean } | null }): string {
	if (!store.secretKeeper) return TOKEN_STORAGE_NOTE;
	return store.secretKeeper.keeps("accountToken") ? TOKEN_IN_STORE_NOTE : TOKEN_REFUSED_NOTE;
}

/**
 * Forget the token, then revoke it on onlyworlds.com (best effort: GET
 * /account/tokens, the row with its last four, DELETE it, the token itself as
 * the Bearer). The token is forgotten even when the revoke fails, and the
 * message says to revoke it by hand. The world keys already in World.md stay:
 * they are the worlds', not the token's.
 */
export async function signOut(store: AccountStore): Promise<{ revoked: boolean; message: string }> {
	const token = store.settings.accountToken.trim();
	store.settings.accountToken = "";
	store.settings.accountUsername = "";
	await store.saveSettings();
	const byHand =
		"Signed out. The token could not be revoked from here: revoke it on onlyworlds.com, in Account settings under Account tokens.";
	if (!isAccountToken(token)) return { revoked: false, message: byHand };
	try {
		const listed = await owRequest<{ data?: Array<{ id: string; last4: string; revoked: boolean }> }>("GET", "/account/tokens", { token });
		const mine = (listed?.data ?? []).filter((t) => !t.revoked && t.last4 === token.slice(-4));
		if (mine.length !== 1) return { revoked: false, message: byHand };
		await owRequest("DELETE", `/account/tokens/${encodeURIComponent(mine[0].id)}`, { token });
		return { revoked: true, message: "Signed out, and the token was revoked on onlyworlds.com." };
	} catch (e) {
		if (isRevokedAnswer(e)) return { revoked: true, message: "Signed out. That token was already revoked on onlyworlds.com." };
		return { revoked: false, message: byHand };
	}
}

export async function listAccountWorlds(token: string): Promise<AccountWorld[]> {
	try {
		const res = await owRequest<{ data?: AccountWorld[] }>("GET", "/account/worlds", { token });
		return Array.isArray(res?.data) ? res.data : [];
	} catch (e) {
		throw networkWords(e, "Your worlds could not be read. Try again.", true);
	}
}

/** The role in words, as the world list shows it. */
export function roleWords(w: AccountWorld): string {
	if (w.role === "owner") return "Owner";
	if (w.member_role === "co_builder") return "Co-builder";
	if (w.member_role === "contributor") return "Contributor";
	if (w.member_role === "guest") return "Player";
	return "Member";
}

/** The name a minted key carries on the account's keys page, so it can be found and revoked there. */
export function vaultKeyName(vaultName: string): string {
	return `obsidian: ${vaultName}`;
}

/**
 * Mint this vault's key for a world on the account: a write key for an owner,
 * a co-builder or a contributor (keel binds a member's key to their own
 * membership on the same route), a read key for a player (guest). A member
 * whose account has no PIN yet is refused a write key (409 pin_required) and
 * reads until they set one, as on Lantern.
 */
export async function mintVaultKey(token: string, world: AccountWorld, vaultName: string): Promise<MintedKey> {
	const name = vaultKeyName(vaultName);
	const path = `/account/worlds/${encodeURIComponent(world.id)}/keys`;
	const mint = async (scope: "write" | "read", readForWantOfPin: boolean): Promise<MintedKey> => {
		const k = await owRequest<{ key: string; id?: string }>("POST", path, { token, body: { scope, name } });
		return { key: k.key, id: k.id, scope, readForWantOfPin };
	};
	if (world.member_role === "guest") return mint("read", false);
	try {
		return await mint("write", false);
	} catch (e) {
		if (e instanceof V2ApiError && e.code === "pin_required" && world.role !== "owner") {
			return mint("read", true);
		}
		throw networkWords(e, `A key for ${world.name} could not be made. Try again.`, true);
	}
}

/** True when the account's role on `world` can write: the owner, a co-builder, a contributor. */
export function canWrite(world: AccountWorld): boolean {
	return world.role === "owner" || world.member_role === "co_builder" || world.member_role === "contributor";
}

/**
 * Mint a WRITE key for this vault, or null when keel refuses it for want of an
 * account PIN (409 pin_required). Never falls back to a read key: the caller
 * already holds one.
 */
export async function mintWriteKey(token: string, world: AccountWorld, vaultName: string): Promise<MintedKey | null> {
	const path = `/account/worlds/${encodeURIComponent(world.id)}/keys`;
	try {
		const k = await owRequest<{ key: string; id?: string }>("POST", path, {
			token,
			body: { scope: "write", name: vaultKeyName(vaultName) },
		});
		return { key: k.key, id: k.id, scope: "write", readForWantOfPin: false };
	} catch (e) {
		if (e instanceof V2ApiError && e.code === "pin_required") return null;
		throw networkWords(e, `A key for ${world.name} could not be made. Try again.`, true);
	}
}

/**
 * Revoke one of the account's keys on `worldId`: by its id when known, else
 * every live key with this last4 (and scope, when given) except `keepId`.
 * Returns how many were revoked; 0 when the account does not list the key
 * (a player link's key is the link's, not the account's).
 */
export async function revokeAccountKey(
	token: string,
	worldId: string,
	match: { id?: string; last4?: string; scope?: "read" | "write" },
	keepId?: string
): Promise<number> {
	const path = `/account/worlds/${encodeURIComponent(worldId)}/keys`;
	if (match.id) {
		await owRequest("DELETE", `${path}/${encodeURIComponent(match.id)}`, { token });
		return 1;
	}
	const listed = await owRequest<{ data?: Array<{ id: string; last4: string; scope?: string; revoked: boolean }> }>("GET", path, { token });
	let n = 0;
	for (const k of listed?.data ?? []) {
		if (k.revoked || k.id === keepId || k.last4 !== match.last4) continue;
		if (match.scope && k.scope && k.scope.toLowerCase() !== match.scope) continue;
		await owRequest("DELETE", `${path}/${encodeURIComponent(k.id)}`, { token });
		n++;
	}
	return n;
}

/** POST /account/worlds's 201: the world row (keys as last4s) and its write key, shown once. */
export interface CreatedWorld {
	id: string;
	name: string;
	key?: string;
	keys?: AccountWorldKey[];
}

/** A full write key's secret, as keel shows it once (ow_w_ and more than a prefix). */
export function isFullWriteKey(key: unknown): key is string {
	return typeof key === "string" && /^ow_w_\S{4,}$/.test(key);
}

/**
 * Revoke the keys of a just-created world that are not `keepId`: those whose
 * last4 the create answer listed or its full key ends in (the create route's
 * own key, which keel names nothing). Called once the vault's own key, named
 * for the vault, is in World.md.
 */
export async function revokeCreateKeys(token: string, created: CreatedWorld, keepId: string | undefined): Promise<number> {
	const last4s = (created.keys ?? []).map((k) => k.last4);
	if (isFullWriteKey(created.key)) last4s.push(created.key.slice(-4));
	const path = `/account/worlds/${encodeURIComponent(created.id)}/keys`;
	const listed = await owRequest<{ data?: Array<{ id: string; last4: string; revoked: boolean }> }>("GET", path, { token });
	let n = 0;
	for (const k of listed?.data ?? []) {
		if (k.revoked || k.id === keepId || !last4s.includes(k.last4)) continue;
		await owRequest("DELETE", `${path}/${encodeURIComponent(k.id)}`, { token });
		n++;
	}
	return n;
}

export const NO_PIN_YET =
	"Your account has no PIN yet, so this vault reads the world for now. Set a PIN on onlyworlds.com, in Account settings, then download the world again to write.";

export const REVOKE_BY_HAND = (world: string) =>
	`The old read key for ${world} could not be revoked from here: revoke it on onlyworlds.com, in Account settings under the world's keys.`;

/**
 * Create a world on the account: POST /api/v2/account/worlds through the
 * SDK's createAccountWorld (4.65.0 and later), the account
 * token as the Bearer. keel wants `pin` only from an account that has none yet
 * (it becomes the account PIN) and refuses it from one that has (422, param
 * pin both ways), so the PIN is sent only when keel says the account has none.
 * `keyName` names the world's write key, which keel shows once in `key`.
 */
export async function createAccountWorld(
	token: string,
	name: string,
	pin: string,
	keyName?: string
): Promise<CreatedWorld> {
	const client = new OwV2Client({ apiKey: token, fetch: requestUrlFetch });
	const named = keyName ? { keyName } : {};
	try {
		return (await client.createAccountWorld({ name, ...named })) as CreatedWorld;
	} catch (e) {
		if (e instanceof OwApiError && e.status === 422 && e.param === "pin" && pin) {
			try {
				return (await client.createAccountWorld({ name, pin, ...named })) as CreatedWorld;
			} catch (e2) {
				throw networkWords(e2, "The world could not be created. Try again.", true);
			}
		}
		throw networkWords(e, "The world could not be created. Try again.", true);
	}
}

/**
 * Creating a world on onlyworlds.com goes through the account (the server froze
 * the old email-and-PIN route): signed out, the plugin says so.
 */
/** The Create world dialog's signed-out sentence when it can sign you in itself. */
export const CREATE_SIGN_IN_BELOW =
	"Creating a world on onlyworlds.com goes through your account. Create with account signs you in first; then create it.";

export const CREATE_SIGN_IN_FIRST =
	"Creating a world on onlyworlds.com goes through your account: sign in first (Settings, OnlyWorlds account), then create it again. " +
	"Or create a local-only world: everything stays in your vault.";
