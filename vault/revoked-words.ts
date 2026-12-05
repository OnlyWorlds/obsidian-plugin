/**
 * What a person reads when keel says a key or a token was revoked (401 `key_revoked`): the key was revoked, and where to make
 * a new one. Pure: no Obsidian import, so a test reads the words and the decision.
 *
 * Words only. The plugin does not clear a stored token or open a sign-in on its own because of one: that is a behaviour a person
 * relies on and is not decided here.
 */

/** True for the answer keel gives a revoked key or token: 401 with the code `key_revoked`. */
export function isRevokedAnswer(e: unknown): boolean {
	if (!e || typeof e !== "object") return false;
	const x = e as { status?: unknown; code?: unknown };
	return x.status === 401 && x.code === "key_revoked";
}

/** A world key was revoked: Download and Upload say so instead of "Invalid PIN or API key". */
export const WORLD_KEY_REVOKED =
	"This world's key was revoked on OnlyWorlds. Make a new key on onlyworlds.com, on the world's keys page, and put it in World.md, then try again.";

/** The vault's account token was revoked (Sign out everywhere, a Revoke on the account page): the sign-in ended. */
export const ACCOUNT_TOKEN_REVOKED =
	"Your sign-in ended on OnlyWorlds, so this vault is signed out. Sign in again in the plugin's settings, then try again.";
