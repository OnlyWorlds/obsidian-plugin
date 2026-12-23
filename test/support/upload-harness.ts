/**
 * An Upload World harness for the round C tests: the REAL ExportWorldCommand
 * (collect + upload) over the in-memory vault, the v2 client's network
 * methods stubbed on its prototype; every dialog answered with `answer`.
 */
import { makeApp, __notices, __modals } from "./obsidian-mock";
import { WorldService } from "../../Scripts/WorldService";
import { ExportWorldCommand } from "../../Commands/ExportWorldCommand";
import { V2ApiError, V2Client } from "../../client-v2";

export const UPLOAD_WID = "019a0000-0000-7000-8000-0000000000ee";

type Proto = Record<string, unknown>;

export interface UploadOpts {
	/** Notes, relative to world W's Elements folder. */
	notes: Record<string, string>;
	/** The change feed from the epoch. */
	changes: unknown[];
	/** The plugin's deleted list for the world. */
	deleted?: string[];
	/** The plugin's hidden list for the world. */
	hidden?: string[];
	/** The plugin's left-view list for the world. */
	leftView?: string[];
	/** The plugin's last-known list for the world. */
	lastKnown?: string[];
	answer?: boolean;
	/** The world's change_seq index (`.ow-seq.json`). */
	seqs?: Record<string, number>;
	/** The world's record of served lens notes (`.ow-lens-notes.json`). */
	lensNotes?: Record<string, string[]>;
	/** The world's record of the links each note was pulled or saved with (`.ow-held-links.json`). */
	heldLinks?: Record<string, { seq: number; links: Record<string, string[]>; order?: Record<string, string[]> }>;
	/** Ids whose PATCH keel refuses with 412 (changed since the note was pulled). */
	stale?: string[];
	/** Ids whose PATCH keel refuses as another's element: 403 `not_author`, or the code given. */
	notAuthor?: string[];
	notAuthorCode?: string;
	/** The change_seq a PATCH answers with, per id. */
	answerSeq?: (id: string) => number | undefined;
	/** The `x_properties` a PATCH answers with, per id (the group the world holds after it). */
	answerGroup?: (id: string) => unknown;
	/** Ids keel answers 409 id_conflict for in a create-only /bulk (held there already). */
	conflict?: string[];
	/** The words of a 409 id_conflict slot (default: the same-type words, the element exists). */
	conflictMsg?: string;
	/** Ids whose create keel refuses for the hidden mark in a /bulk slot: 403 hidden_not_allowed, or 422 with param `hidden` when `off`. */
	markRefused?: string[];
	markOff?: boolean;
	/** Runs between the collection and the upload (a Save made while the upload waits). */
	afterCollect?: (app: ReturnType<typeof makeApp>["app"], vault: ReturnType<typeof makeApp>["vault"]) => Promise<void>;
}

export async function harnessUpload(o: UploadOpts) {
	const proto = V2Client.prototype as unknown as Proto;
	const saved: Proto = {};
	for (const k of ["changesWalk", "bulkCreate", "update", "getWorld", "patchWorld"]) saved[k] = proto[k];
	const { app, vault } = makeApp();
	await vault.seed("OnlyWorlds/Worlds/W/World.md", "# World Overview: W\n\n- **API Key:** ow_k_test\n");
	for (const [rel, c] of Object.entries(o.notes)) await vault.seed(`OnlyWorlds/Worlds/W/Elements/${rel}`, c);
	const bulkSent: Record<string, unknown>[] = [];
	const bulkOpts: unknown[] = [];
	const patches: Record<string, Record<string, unknown>> = {};
	/** Every request the stubbed client was asked for, in order. */
	const calls: string[] = [];
	proto.getWorld = async () => (calls.push("getWorld"), { id: UPLOAD_WID, name: "W" });
	proto.changesWalk = async () => (calls.push("changesWalk"), { changes: o.changes, cursor: "c9", head: 9 });
	const bulkTypes: Record<string, string> = {};
	proto.bulkCreate = async (items: { type?: string; element: Record<string, unknown> }[], opts?: unknown) => {
		calls.push("bulkCreate");
		bulkOpts.push(opts);
		bulkSent.push(...items.map((i) => i.element));
		for (const i of items) bulkTypes[String(i.element.id)] = String(i.type);
		const held = (i: { element: Record<string, unknown> }) => o.conflict?.includes(String(i.element.id));
		const markRefusal = (i: { element: Record<string, unknown> }) => o.markRefused?.includes(String(i.element.id)) && i.element.hidden === true;
		return {
			errors: items.some((i) => held(i) || markRefusal(i)),
			items: items.map((i) => markRefusal(i)
				? (o.markOff ? { status: 422, id: i.element.id, error: { type: "invalid_request", code: "invalid_request", param: "hidden", message: "hidden is not available" } } : { status: 403, id: i.element.id, error: { type: "permission_error", code: "hidden_not_allowed", message: "Your key cannot create hidden elements." } })
				: held(i)
				? { status: 409, id: i.element.id, error: { type: "invalid_request", code: "id_conflict", message: o.conflictMsg ?? `An element with id ${i.element.id} already exists. Use PUT to upsert, or POST without an id.` } }
				: { status: 201, id: i.element.id }),
		};
	};
	if (o.seqs) await vault.adapter.write("OnlyWorlds/Worlds/W/.ow-seq.json", JSON.stringify(o.seqs));
	if (o.lensNotes) await vault.adapter.write("OnlyWorlds/Worlds/W/.ow-lens-notes.json", JSON.stringify(o.lensNotes));
	if (o.heldLinks) await vault.adapter.write("OnlyWorlds/Worlds/W/.ow-held-links.json", JSON.stringify(o.heldLinks));
	const ifMatch: Record<string, number | null | undefined> = {};
	proto.update = async (_t: string, id: string, b: Record<string, unknown>, opts?: { ifMatch?: number | null }) => {
		calls.push(`update ${id}`);
		ifMatch[id] = opts?.ifMatch;
		if (o.stale?.includes(id)) throw new V2ApiError(412, "precondition_failed", "The element has changed since change_seq 4 (now 5).", null);
		if (o.notAuthor?.includes(id)) throw new V2ApiError(403, o.notAuthorCode ?? "not_author", "You can change only the elements you created in this world.", null);
		patches[id] = b;
		const seq = o.answerSeq?.(id);
		const group = o.answerGroup?.(id);
		return seq === undefined ? {} : { id, change_seq: seq, ...(group === undefined ? {} : { x_properties: group }) };
	};
	proto.patchWorld = async () => (calls.push("patchWorld"), {});
	const plugin = {
		settings: { apiKey: "", deletedOnServer: { [UPLOAD_WID]: o.deleted ?? [] } as Record<string, string[]>, hiddenOnServer: { [UPLOAD_WID]: o.hidden ?? [] } as Record<string, string[]>, leftView: { [UPLOAD_WID]: o.leftView ?? [] } as Record<string, string[]>, lastKnown: { [UPLOAD_WID]: o.lastKnown ?? [] } as Record<string, string[]>, syncCursors: {} },
		saveSettings: async () => {},
		pinCache: { get: async () => null },
	};
	const cmd = new ExportWorldCommand(app, {} as never, new WorldService(app), plugin as never);
	__notices.length = 0;
	__modals.length = 0;
	let done = false;
	try {
		const { data, run: uploadRun } = await cmd.collectRun("W");
		// As the export callback does: a collection that stopped (nothing collected) sends nothing.
		if (!data || Object.keys(data).length === 0) done = true;
		if (!done) await o.afterCollect?.(app, vault);
		const run = done ? Promise.resolve() : (cmd as unknown as { uploadViaV2(pin: number, w: string, d: unknown, r: unknown): Promise<void> })
			.uploadViaV2(1234, "W", data, uploadRun)
			.finally(() => (done = true));
		while (!done) {
			await new Promise((r) => setImmediate(r));
			for (const m of __modals.splice(0)) {
				const d = m as unknown as { choose?: (b: boolean) => void };
				if (typeof d.choose === "function") d.choose(o.answer ?? false);
			}
		}
		await run;
	} finally {
		for (const [k, v] of Object.entries(saved)) proto[k] = v;
	}
	const seqFile = vault.dotfiles.get("OnlyWorlds/Worlds/W/.ow-seq.json");
	const lensFile = vault.dotfiles.get("OnlyWorlds/Worlds/W/.ow-lens-notes.json");
	const heldFile = vault.dotfiles.get("OnlyWorlds/Worlds/W/.ow-held-links.json");
	return { calls, bulkSent, bulkTypes, bulkOpts, patches, ifMatch, lensRecord: (lensFile ? JSON.parse(lensFile) : {}) as Record<string, string[]>, heldRecord: (heldFile ? JSON.parse(heldFile) : {}) as Record<string, { seq: number; links: Record<string, string[]> }>, seqIndex: (seqFile ? JSON.parse(seqFile) : {}) as Record<string, number>, notices: [...__notices], settings: plugin.settings };
}
