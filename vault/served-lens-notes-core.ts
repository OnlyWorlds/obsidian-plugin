/**
 * The notes of a lens a reader was served: PURE logic, NO Obsidian imports (unit-tested under `npm test`).
 *
 * The ruling of 2026-12-07 (D361): a Construct's `x_lens.notes` keeps every note a write leaves out; a note leaves only when a write
 * names its key with null. The rule for a tool: send null only for a note you were served and your person removed, worked out
 * against what you read, never against the world's current state (a note that came into view or was added since the pull was
 * never the person's to remove). So the plugin keeps, per lens, the keys of the notes its note held when it was last pulled or
 * saved (`.ow-lens-notes.json`, vault/served-lens-notes.ts), and a save sends null for each of those the note no longer holds.
 *
 * Upload keeps none and sends none: it has no pulled copy to compare with, so it adds and changes notes and never removes one.
 */

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value);
}

/** The keys of the notes an `x_lens` holds (its `notes` object), sorted; null when it holds no `notes` object. */
export function noteKeysOf(xLens: unknown): string[] | null {
	if (!isPlainObject(xLens) || !isPlainObject(xLens.notes)) return null;
	return Object.keys(xLens.notes).sort();
}

/**
 * What a landed save records for a lens: the keys its `x_lens.notes` holds; null (the record goes) when `x_lens` is there with no
 * `notes` at all, which a save with every served note nulled leaves; undefined (the record stays) for anything a half-typed line can
 * be (a `notes` of null or a string, no `x_lens`, an `x_lens` that is no object): a pause in the middle of a deletion must not forget
 * what the person was served.
 */
export function keysToRecord(xLens: unknown): string[] | null | undefined {
	if (!isPlainObject(xLens)) return undefined;
	if (xLens.notes === undefined) return null;
	return isPlainObject(xLens.notes) ? Object.keys(xLens.notes).sort() : undefined;
}

/**
 * `payload` with a null under each key of `served` that its `x_lens.notes` no longer holds: the person removed that note since the
 * pull. The payload is returned as it came (the same object) when nothing is to be removed: no record, no `x_lens`, a `notes` that is
 * no object (keel keeps every stored note then), or every served key still there. A `notes` left out of an `x_lens` that is there counts
 * as none held. Never changes its argument.
 */
export function withNoteNulls(payload: Record<string, unknown>, served: readonly string[] | null | undefined): Record<string, unknown> {
	if (!served || served.length === 0) return payload;
	const xLens = payload.x_lens;
	if (!isPlainObject(xLens)) return payload;
	// `notes` left out of an `x_lens` the person holds, having been served notes, is every one of them removed; a `notes` that is no object is nothing keel acts on.
	const notes = xLens.notes === undefined ? {} : xLens.notes;
	if (!isPlainObject(notes)) return payload;
	const removed = served.filter((k) => !Object.prototype.hasOwnProperty.call(notes, k));
	if (removed.length === 0) return payload;
	const withNulls: Record<string, unknown> = { ...notes };
	for (const k of removed) withNulls[k] = null;
	return { ...payload, x_lens: { ...xLens, notes: withNulls } };
}

/**
 * `payload` as keel would store it over the world's own `x_lens`: its `notes` laid over the world's (a key with a string sets, a key
 * with null removes, a note the payload leaves out stays). Only to decide whether a save changes anything, never what is sent: a lens
 * whose note merely lacks a note the world holds (no null can be sent for it) changes nothing, so it is not a change to send each time.
 */
export function lensAsKept(payload: Record<string, unknown>, worldXLens: unknown): Record<string, unknown> {
	const xLens = payload.x_lens;
	if (!isPlainObject(xLens) || !isPlainObject(worldXLens) || !isPlainObject(worldXLens.notes)) return payload;
	// keel keeps every stored note for a `notes` left out or null, as for an empty one; a `notes` of any other kind it refuses, and is no change to judge
	const sent = xLens.notes === undefined || xLens.notes === null ? {} : xLens.notes;
	if (!isPlainObject(sent)) return payload;
	const merged: Record<string, unknown> = { ...worldXLens.notes };
	for (const [k, v] of Object.entries(sent)) {
		if (v === null) delete merged[k];
		else merged[k] = v;
	}
	return { ...payload, x_lens: { ...xLens, notes: merged } };
}
