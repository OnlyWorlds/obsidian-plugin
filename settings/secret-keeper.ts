/**
 * Keeps the account token, the API key and a typed-in PIN out of the vault's files where Obsidian has its own
 * secret store (`app.secretStorage`, Obsidian 1.11.4 on; this plugin's floor is 1.4.0, so it is found by looking,
 * never by a version number). A vault is a folder a person may point an AI, git or Sync at; data.json sits inside it.
 *
 * The plugin keeps reading `settings.apiKey`, `settings.apiPin` and `settings.accountToken` in memory, as before.
 * Only the file changes: `toDisk` blanks those three when the store holds them, `fromDisk` fills them back from the
 * store at start, and a vault that still has them in plain text moves them across on its first start.
 *
 * Nothing is ever lost to this: a value leaves data.json only after the store read it back whole, and a store that
 * refuses, throws or reads back something else leaves that value in data.json, so the plugin behaves as it did.
 *
 * The store belongs to the whole Obsidian app, not to a vault, and it has no delete: ids carry a scope that is
 * random per vault (kept in data.json, not secret), and a forgotten secret is the empty string.
 */

export const SECRET_FIELDS = ["apiKey", "apiPin", "accountToken"] as const;
export type SecretField = (typeof SECRET_FIELDS)[number];

/** The two calls of Obsidian's SecretStorage the plugin uses. */
export interface SecretBackend {
	getSecret(id: string): string | null;
	setSecret(id: string, secret: string): void;
}

export type SecretValues = Record<SecretField, string>;

/** The store, when this Obsidian has one that answers like one; null otherwise. */
export function secretBackendOf(app: unknown): SecretBackend | null {
	const s = (app as { secretStorage?: Partial<SecretBackend> } | null | undefined)?.secretStorage;
	if (!s || typeof s.getSecret !== "function" || typeof s.setSecret !== "function") return null;
	return s as SecretBackend;
}

const ID_WORD: Record<SecretField, string> = { apiKey: "api-key", apiPin: "api-pin", accountToken: "account-token" };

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

export interface KeeperReport {
	/** Fields that were in data.json in plain text and are now in the store only. */
	moved: SecretField[];
	/** Fields the store would not take (threw, or read back different): still in data.json, as before. */
	refused: SecretField[];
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
			this.backend.setSecret(id, value);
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
		const values = { apiKey: "", apiPin: "", accountToken: "" } as SecretValues;
		const report: KeeperReport = { moved: [], refused: [] };
		for (const f of SECRET_FIELDS) {
			const raw = data[f];
			const plain = typeof raw === "string" ? raw : "";
			if (plain) {
				values[f] = plain;
				if (this.put(f, plain)) report.moved.push(f);
				else {
					this.onDisk.add(f);
					report.refused.push(f);
				}
				continue;
			}
			let stored = "";
			try {
				stored = this.backend.getSecret(secretId(this.scope, f)) ?? "";
			} catch {
				stored = "";
			}
			values[f] = stored;
			this.given[f] = stored;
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
 * `save` is true when data.json should be written now (a first scope, or values that moved).
 */
export function openSettings<T extends SecretValues & { secretScope: string }>(
	app: unknown,
	loaded: T
): { settings: T; keeper: SecretKeeper | null; report: KeeperReport; save: boolean } {
	const report: KeeperReport = { moved: [], refused: [] };
	const backend = secretBackendOf(app);
	if (!backend) return { settings: loaded, keeper: null, report, save: false };
	const settings = { ...loaded };
	let firstScope = false;
	if (!settings.secretScope) {
		settings.secretScope = newScope();
		firstScope = true;
	}
	const keeper = new SecretKeeper(backend, settings.secretScope);
	const read = keeper.fromDisk(settings);
	Object.assign(settings, read.values);
	return { settings, keeper, report: read.report, save: firstScope || read.report.moved.length > 0 };
}

/** What data.json should hold for these settings: the secrets blank where the store keeps them. */
export function diskForm<T extends SecretValues>(settings: T, keeper: SecretKeeper | null): T {
	if (!keeper) return settings;
	const held = keeper.toDisk({ apiKey: settings.apiKey, apiPin: settings.apiPin, accountToken: settings.accountToken });
	return { ...settings, ...held };
}

/** The sentence under a secret field in settings: where this Obsidian keeps it. */
export function keptWhere(host: { secretKeeper?: { keeps(field: SecretField): boolean } | null }, field: SecretField): string {
	return host.secretKeeper?.keeps(field)
		? "Kept in Obsidian's secret store on this device, not in the vault's files."
		: "Stored in this vault's plugin data (data.json), which Sync and git carry and anything that reads the vault can read; Obsidian 1.11.4 or later keeps it in its secret store instead.";
}

/** The words for a first move, shown once (it can only happen when data.json had a value in plain text). */
export function movedNotice(moved: SecretField[]): string {
	const names: Record<SecretField, string> = { apiKey: "API key", apiPin: "PIN", accountToken: "account token" };
	const list = moved.map((f) => names[f]).join(", ");
	return (
		`OnlyWorlds moved your ${list} out of this vault's files into Obsidian's secret store, so a tool pointed at the vault cannot read it. ` +
		`The store belongs to this device: on another device (or after Sync brings the vault there) sign in again.`
	);
}
