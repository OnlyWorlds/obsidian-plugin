/**
 * The links a note was pulled or saved with: PURE logic, NO Obsidian imports (unit-tested under `npm test`).
 *
 * A reader can be served a link field with an element left out (hidden from them). When that element comes back into view the
 * world's list grows while the element's change_seq stays where it was, so a save that sent every link field differing from the
 * world's would send the shorter list the note was pulled with and take the element out. So the plugin keeps, per element, the
 * ids each link field held when its note was last pulled or saved (`.ow-held-links.json`, vault/held-links.ts), and Save and
 * Upload send a link field only when the note's ids differ from that record: a field the person did not touch is left as the
 * world holds it. Ids are compared, never names, so a renamed target is no change. Each entry carries the change_seq the note
 * was at when it was written, and is used only while the note is at that number. No usable entry for an element or a field: the
 * field is sent as before.
 */
import { GENERIC_PAIR_KEYS, getCategorySchema } from "./element-transform";

/** Per link field, the sorted ids it held; a Pin's `element_type` is kept beside its `element_id`, as its one value. */
export type HeldLinks = Record<string, string[]>;

/** One element's record: the links its note held, and the change_seq the note was at then. Used only at that very number. */
export interface HeldEntry {
	seq: number;
	links: HeldLinks;
}

function isLinkField(type: string, key: string): boolean {
	const schema = getCategorySchema(type);
	if (!schema || !Object.prototype.hasOwnProperty.call(schema, key)) return false;
	return schema[key].type === "single_link" || schema[key].type === "multi_link";
}

/** A key the record keeps: a link field, or a half of the generic pair (its `element_type` is text, held with its `element_id`). */
function isRecorded(type: string, key: string): boolean {
	if (!GENERIC_PAIR_KEYS.has(key)) return isLinkField(type, key);
	const schema = getCategorySchema(type);
	return !!schema && Object.prototype.hasOwnProperty.call(schema, key);
}

/** The ids a link value holds (an id, a list of ids, or the server's `{ id }` stubs), sorted, each once; [] for an empty one. */
export function linkIdsIn(value: unknown): string[] {
	const out = new Set<string>();
	const one = (v: unknown) => {
		if (typeof v === "string") {
			if (v) out.add(v);
		} else if (v && typeof v === "object" && !Array.isArray(v)) {
			const id = (v as { id?: unknown }).id;
			if (typeof id === "string" && id) out.add(id);
		}
	};
	if (Array.isArray(value)) value.forEach(one);
	else one(value);
	return [...out].sort();
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
	return a.length === b.length && a.every((x, i) => x === b[i]);
}

/** The ids of each link field of `type` that `fields` holds, and a Pin's `element_type` (a key it leaves out has no entry). */
export function heldLinksOf(type: string, fields: Record<string, unknown>): HeldLinks {
	const out: HeldLinks = {};
	for (const [key, value] of Object.entries(fields)) {
		if (isRecorded(type, key)) out[key] = linkIdsIn(value);
	}
	return out;
}

/**
 * The links an entry records, only when it was written at `seq`, the number the note is at now. An entry at any other number
 * (a record write that failed or was cut short after the number moved, a record copied apart from the numbers) is no record:
 * the note's links are sent as before.
 */
export function heldAt(entry: HeldEntry | undefined, seq: number | null): HeldLinks | undefined {
	return entry && seq !== null && entry.seq === seq ? entry.links : undefined;
}

/**
 * `payload` without each link field whose ids are the ones `held` records for it: the note holds what it was pulled or saved
 * with, so the field is not the person's change and the world keeps its own. The generic pair is held back only whole, when
 * each half the payload holds equals its record (keel refuses one half alone, and a changed type is a change). `heldBack`
 * names the keys left out. No record: the payload as it came.
 */
export function withoutUnchangedLinks(
	type: string,
	payload: Record<string, unknown>,
	held: HeldLinks | undefined
): { payload: Record<string, unknown>; heldBack: string[] } {
	if (!held) return { payload, heldBack: [] };
	const same = (key: string) => Object.prototype.hasOwnProperty.call(held, key) && sameIds(linkIdsIn(payload[key]), held[key]);
	const keys = Object.keys(payload).filter((key) => isRecorded(type, key));
	const pair = keys.filter((key) => GENERIC_PAIR_KEYS.has(key));
	const heldBack = [
		...keys.filter((key) => !GENERIC_PAIR_KEYS.has(key) && same(key)),
		...(pair.length > 0 && pair.every(same) ? pair : []),
	];
	if (heldBack.length === 0) return { payload, heldBack };
	const out: Record<string, unknown> = { ...payload };
	for (const key of heldBack) delete out[key];
	return { payload: out, heldBack };
}

/** The keys of `heldBack` whose ids in `payload` differ from the world's: the world holds a link the note was never shown, or lacks one it was. */
export function heldBackDiffering(payload: Record<string, unknown>, heldBack: readonly string[], world: Record<string, unknown> | null | undefined): string[] {
	return heldBack.filter((key) => !sameIds(linkIdsIn(payload[key]), linkIdsIn(world?.[key])));
}

/**
 * What a save or an upload that landed records at the number it leaves the note at: the ids each link field of `sendable`
 * holds. `sendable` is the note's payload with every link that could not travel already taken out (a deleted, hidden or
 * out-of-view target; a field with a link no id answers is left out whole), so a link the world never got is never recorded as
 * one it holds. A field `sendable` leaves out keeps its entry from `prior` only when `prior` was written at this same number
 * (the world has not moved, so what the note was pulled or saved with still stands); across a number change it has none. No
 * number: no entry.
 */
export function entryToRecord(type: string, sendable: Record<string, unknown>, seq: number | null, prior?: HeldEntry): HeldEntry | null {
	if (seq === null) return null;
	const kept = prior && prior.seq === seq ? prior.links : {};
	return { seq, links: { ...kept, ...heldLinksOf(type, sendable) } };
}
