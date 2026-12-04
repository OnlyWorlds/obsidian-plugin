/**
 * Keeps the account token, the API key and a typed-in PIN out of the vault's files where Obsidian has its own
 * secret store (`app.secretStorage`, Obsidian 1.11.4 on; this plugin's floor is 1.4.0, so it is found by looking,
 * never by a version number). A vault is a folder a person may point an AI, git or Sync at; data.json sits inside it.
 *
 * The plugin keeps reading `settings.apiKey`, `settings.apiPin` and `settings.accountToken` in memory, as before.
 * Only the file changes: `diskForm` blanks those three when the store holds them, `openSettings` fills them back from
 * the store at start, and a vault that still has them in plain text moves them across on its first start.
 *
 * A value leaves data.json only after the store read it back whole in the same session, and a store that refuses,
 * throws or reads back something else leaves that value in data.json, so the plugin behaves as it did. (A read-back
 * proves this session's write, not that the store's backend keeps it across a restart: a person whose store drops it
 * is signed out, and `secretsKept` below is what lets the next start say so.)
 *
 * The store belongs to the whole Obsidian app and to this device, and Sync does not carry it. Its ids carry a scope
 * that is kept in this vault's own local storage (`app.loadLocalStorage`), never in data.json: a vault synced to
 * another device, or copied, gets a scope of its own there, so one device's scope is never changed by another's file.
 * data.json keeps one non-secret thing about the secrets, `secretsKept`: the names of the fields held in a store, so
 * a device that finds one of them empty can tell the person to enter it there.
 */

/** `accountUsername` is not secret: it rides with the token so a synced file never pairs one device's token with another's name. */
export const SECRET_FIELDS = ["apiKey", "apiPin", "accountToken", "accountUsername"] as const;
export type SecretField = (typeof SECRET_FIELDS)[number];

/** The calls of Obsidian's SecretStorage the plugin uses; `deleteSecret` is there at runtime, not in the typings. */
export interface SecretBackend {
	getSecret(id: string): string | null;
	setSecret(id: string, secret: string): void;
	deleteSecret?(id: string): void;
}

export type SecretValues = Record<SecretField, string>;

/** What data.json holds beside the three (blank when a store keeps them). */
export interface KeptSettings extends SecretValues {
	secretsKept: string[];
}

/** The store, when this Obsidian has one that answers like one; null otherwise. */
export function secretBackendOf(app: unknown): SecretBackend | null {
	const s = (app as { secretStorage?: Partial<SecretBackend> } | null | undefined)?.secretStorage;
	if (!s || typeof s.getSecret !== "function" || typeof s.setSecret !== "function") return null;
	return s as SecretBackend;
}

const ID_WORD: Record<SecretField, string> = { apiKey: "api-key", apiPin: "api-pin", accountToken: "account-token", accountUsername: "account-username" };

/** A secret id is lowercase letters, digits and dashes. */
export function secretId(scope: string, field: SecretField): string {
	return `onlyworlds-${scope}-${ID_WORD[field]}`;
}

/** A new vault scope: 12 lowercase hex characters. */
export function newScope(random: () => number = Math.random): string {
	let s = "";
	for (let i = 0; i < 12; i++) s += Math.floor(random() * 16).toString(16);
	return s;
}

const SCOPE_KEY = "onlyworlds-secret-scope";

/** This vault's scope on this device, from the vault's own local storage (made there on the first start); null where the app has none. */
export function scopeOf(app: unknown): string | null {
	const a = app as { loadLocalStorage?: (k: string) => unknown; saveLocalStorage?: (k: string, d: unknown) => void } | null | undefined;
	if (!a || typeof a.loadLocalStorage !== "function" || typeof a.saveLocalStorage !== "function") return null;
	try {
		const have = a.loadLocalStorage(SCOPE_KEY);
		if (typeof have === "string" && /^[0-9a-f]{12}$/.test(have)) return have;
		const made = newScope();
		a.saveLocalStorage(SCOPE_KEY, made);
		return made;
	} catch {
		return null;
	}
}

export interface KeeperReport {
	/** Fields that were in data.json in plain text and are now in the store only. */
	moved: SecretField[];
	/** Fields whose plain text in data.json matched what the store already held: scrubbed from the file, nothing new to say. */
	scrubbed: SecretField[];
	/** Fields whose plain text differed from a value the store already held: the store's wins (every save of this plugin blanks the file, so a plain value beside a stored one is the stale one) and the file is scrubbed. */
	kept: SecretField[];
	/** Fields the store would not take (threw, or read back different): still in data.json, as before. */
	refused: SecretField[];
	/** Fields data.json says a store held, that this device's store does not have (Sync brought the file; the secrets stayed on the other device). */
	missing: SecretField[];
}

/**
 * One vault's keeper. Hold it for the session: it remembers what the store was last given, so a save writes only
 * what changed.
 */
export class SecretKeeper {
	private given: Partial<Record<SecretField, string>> = {};
	/** Fields whose value data.json must keep because the store refused them. */
	private onDisk = new Set<SecretField>();

	constructor(
		private backend: SecretBackend,
		readonly scope: string
	) {}

	/** Is this field's value in the store (and so blank on disk)? */
	keeps(field: SecretField): boolean {
		return !this.onDisk.has(field);
	}

	/** Every field is in the store: nothing secret is left in data.json. */
	get allKept(): boolean {
		return this.onDisk.size === 0;
	}

	private put(field: SecretField, value: string): boolean {
		const id = secretId(this.scope, field);
		try {
			// A forgotten value is taken out of the store where the store can (an empty entry would sit in its list), else it is the empty string.
			if (value === "" && typeof this.backend.deleteSecret === "function") this.backend.deleteSecret(id);
			else this.backend.setSecret(id, value);
			const back = this.backend.getSecret(id);
			if ((back ?? "") !== value) return false;
		} catch {
			return false;
		}
		this.given[field] = value;
		return true;
	}

	/**
	 * At start: `data` is what data.json held. Fills `values` from the store; where data.json holds a value in
	 * plain text it is put in the store first (a value written by a writer with no store is the newer one) and
	 * counts as moved once read back.
	 */
	fromDisk(data: Partial<SecretValues>): { values: SecretValues; report: KeeperReport } {
		const values = { apiKey: "", apiPin: "", accountToken: "", accountUsername: "" } as SecretValues;
		const report: KeeperReport = { moved: [], scrubbed: [], kept: [], refused: [], missing: [] };
		for (const f of SECRET_FIELDS) {
			const raw = data[f];
			const plain = typeof raw === "string" ? raw : "";
			let stored = "";
			try {
				stored = this.backend.getSecret(secretId(this.scope, f)) ?? "";
			} catch {
				stored = "";
			}
			if (plain && stored && plain !== stored) {
				values[f] = stored;
				this.given[f] = stored;
				report.kept.push(f);
			} else if (plain && plain === stored) {
				values[f] = stored;
				this.given[f] = stored;
				report.scrubbed.push(f);
			} else if (plain) {
				values[f] = plain;
				if (this.put(f, plain)) report.moved.push(f);
				else {
					this.onDisk.add(f);
					report.refused.push(f);
				}
			} else {
				values[f] = stored;
				this.given[f] = stored;
			}
		}
		return { values, report };
	}

	/**
	 * At save: gives the store what changed since it was last given, and returns `values` as data.json should
	 * hold them (kept fields blank, refused fields as they are).
	 */
	toDisk(values: SecretValues): SecretValues {
		const out = { ...values };
		for (const f of SECRET_FIELDS) {
			const v = values[f] ?? "";
			if (this.given[f] !== v || this.onDisk.has(f)) {
				if (this.put(f, v)) this.onDisk.delete(f);
				else this.onDisk.add(f);
			}
			if (!this.onDisk.has(f)) out[f] = "";
		}
		return out;
	}
}

/**
 * The settings as the plugin holds them after start: `loaded` is what data.json gave (with defaults); where this
 * Obsidian has a store, the three secrets come from it (and a vault's first start moves plain ones across).
 * `save` is true when data.json should be written now (values moved, or a field that was kept elsewhere is missing here).
 */
export function openSettings<T extends KeptSettings>(
	app: unknown,
	loaded: T
): { settings: T; keeper: SecretKeeper | null; report: KeeperReport; save: boolean } {
	const none: KeeperReport = { moved: [], scrubbed: [], kept: [], refused: [], missing: [] };
	const backend = secretBackendOf(app);
	const scope = backend ? scopeOf(app) : null;
	if (!backend || !scope) return { settings: loaded, keeper: null, report: none, save: false };
	const settings = { ...loaded };
	const keeper = new SecretKeeper(backend, scope);
	const read = keeper.fromDisk(settings);
	Object.assign(settings, read.values);
	const kept = Array.isArray(loaded.secretsKept) ? loaded.secretsKept : [];
	const missing = SECRET_FIELDS.filter((f) => f !== "accountUsername" && kept.includes(f) && !settings[f]);
	const r = read.report;
	return { settings, keeper, report: { ...r, missing }, save: r.moved.length + r.scrubbed.length + r.kept.length + missing.length > 0 };
}

/** What data.json should hold for these settings: the secrets blank where the store keeps them, and which ones it keeps. */
export function diskForm<T extends KeptSettings>(settings: T, keeper: SecretKeeper | null): T {
	if (!keeper) return settings;
	const held = keeper.toDisk({ apiKey: settings.apiKey, apiPin: settings.apiPin, accountToken: settings.accountToken, accountUsername: settings.accountUsername });
	return { ...settings, ...held, secretsKept: SECRET_FIELDS.filter((f) => f !== "accountUsername" && keeper.keeps(f) && !!settings[f]) };
}

/** The sentence under a secret field in settings: where this Obsidian keeps it. */
export function keptWhere(host: { secretKeeper?: { keeps(field: SecretField): boolean } | null }, field: SecretField): string {
	if (host.secretKeeper?.keeps(field)) return "Kept in Obsidian's secret store on this device, not in the vault's files.";
	if (host.secretKeeper) return "Obsidian's secret store did not take it, so it is in this vault's plugin data (data.json), which Sync and git carry and anything that reads the vault can read.";
	return "Stored in this vault's plugin data (data.json), which Sync and git carry and anything that reads the vault can read; Obsidian 1.11.4 or later keeps it in its secret store instead.";
}

const NAMES: Record<SecretField, string> = { apiKey: "API key", apiPin: "PIN", accountToken: "account token", accountUsername: "account name" };
const list = (fields: SecretField[]) => fields.filter((f) => f !== "accountUsername").map((f) => NAMES[f]).join(", ");

/** The words for a first move, shown once (it can only happen when data.json had a value in plain text). */
export function movedNotice(moved: SecretField[]): string {
	return (
		`OnlyWorlds moved your ${list(moved)} out of this vault's files into Obsidian's secret store, so a tool pointed at the vault cannot read it from there. ` +
		`The store belongs to this device: on another device, enter it again. Copies the vault held before (a backup, git history, Sync's version history) still hold the old values: ` +
		`if the vault was shared, make a new API key, or sign out and sign in for a new token.`
	);
}

/** A store that would not take a value: said at start, so the settings words are not the only place. */
export function refusedNotice(refused: SecretField[]): string {
	return `Obsidian's secret store did not take your ${list(refused)}, so ${refused.length > 1 ? "they stay" : "it stays"} in this vault's plugin data (data.json), where anything that reads the vault can read ${refused.length > 1 ? "them" : "it"}.`;
}

/** The words for a device whose file says a store held a secret this device's store does not have (shown once; the file is then rewritten without it). */
export function missingNotice(missing: SecretField[]): string {
	return (
		`The ${list(missing)} for this vault ${missing.length > 1 ? "are" : "is"} kept in Obsidian's secret store on another device, and this device's store does not have ${missing.length > 1 ? "them" : "it"}. ` +
		`Sign in or enter ${missing.length > 1 ? "them" : "it"} in OnlyWorlds settings here.`
	);
}
