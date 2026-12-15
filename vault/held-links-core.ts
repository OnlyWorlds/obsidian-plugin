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
 *
 * A multi-link's order is part of its value (the standard's ruling, serial 161), so an entry also keeps, per field, the ids in the
 * order the note was pulled or saved with (`order`, beside the sorted `links`, which older builds read). A field with an `order`
 * is held back only when the note still lists its ids in that order, so a reorder alone is the person's change; a field with none
 * (an entry an older build wrote) is compared as a set, as it always was, until a pull records its order, or a Save that holds
 * the world's own copy beside it does (Upload reads no copy of the world: a note an older build pulled has a reorder sent by
 * Save, not by Upload, until its next pull).
 */
import { GENERIC_PAIR_KEYS, getCategorySchema } from "./element-transform";

/** Per link field, the sorted ids it held; a Pin's `element_type` is kept beside its `element_id`, as its one value. */
export type HeldLinks = Record<string, string[]>;

/** One element's record: the links its note held, and the change_seq the note was at then. Used only at that very number. */
export interface HeldEntry {
	seq: number;
	links: HeldLinks;
	/** The ids of a field in the order the note held them; a field it lacks was recorded by an older build (sorted only). */
	order?: HeldLinks;
}

/** What an entry says at the note's own number: the sorted ids per field, and the ordered ids of the fields that have them. */
export interface HeldView {
	links: HeldLinks;
	order: HeldLinks;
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

/** The ids a link value holds in the order it lists them, one per place (a place listed twice stays twice); [] for an empty one. */
export function linkOrderIn(value: unknown): string[] {
	const out: string[] = [];
	const one = (v: unknown) => {
		const id = typeof v === "string" ? v : v && typeof v === "object" && !Array.isArray(v) ? (v as { id?: unknown }).id : undefined;
		if (typeof id === "string" && id) out.push(id);
	};
	if (Array.isArray(value)) value.forEach(one);
	else one(value);
	return out;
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

/** The ids of each link field of `type` that `fields` holds, in the order each lists them (the keys heldLinksOf records). */
export function heldOrderOf(type: string, fields: Record<string, unknown>): HeldLinks {
	const out: HeldLinks = {};
	for (const [key, value] of Object.entries(fields)) {
		if (isRecorded(type, key)) out[key] = linkOrderIn(value);
	}
	return out;
}

/**
 * The links an entry records, only when it was written at `seq`, the number the note is at now. An entry at any other number
 * (a record write that failed or was cut short after the number moved, a record copied apart from the numbers) is no record:
 * the note's links are sent as before.
 */
export function heldAt(entry: HeldEntry | undefined, seq: number | null): HeldView | undefined {
	return entry && seq !== null && entry.seq === seq ? { links: entry.links, order: entry.order ?? {} } : undefined;
}

/**
 * `payload` without each link field whose ids are the ones `held` records for it: the note holds what it was pulled or saved
 * with, so the field is not the person's change and the world keeps its own. The generic pair is held back only whole, when
 * each half the payload holds equals its record (keel refuses one half alone, and a changed type is a change). `heldBack`
 * names the keys left out, and `unordered` those of them whose record has no order (an entry an older build wrote): the
 * note's order is no claim about the world's for them, so a caller records their ids and no order. No record: the payload as it came.
 *
 * A field with a recorded order is the note's own only while it lists the ids in that order. One without is compared as a set,
 * unless `world` (the element as the world holds it now, read before the write) holds exactly the ids the record names: then
 * the world's copy has no link beyond what the note was shown (a link still hidden from this reader is not in a copy read as
 * them, and keel puts it back at the end of the list on a write), the field is left to the place by place compare with the
 * world, and a reorder alone is seen even in a note an older build pulled.
 */
export function withoutUnchangedLinks(
	type: string,
	payload: Record<string, unknown>,
	held: HeldView | undefined,
	world?: Record<string, unknown> | null
): { payload: Record<string, unknown>; heldBack: string[]; unordered: string[] } {
	if (!held) return { payload, heldBack: [], unordered: [] };
	const has = (o: HeldLinks, key: string) => Object.prototype.hasOwnProperty.call(o, key);
	const same = (key: string) => {
		if (!has(held.links, key)) return false;
		if (has(held.order, key)) return sameIds(linkOrderIn(payload[key]), held.order[key]);
		if (!sameIds(linkIdsIn(payload[key]), held.links[key])) return false;
		return GENERIC_PAIR_KEYS.has(key) || !world || !sameIds(linkIdsIn(world[key]), held.links[key]);
	};
	const keys = Object.keys(payload).filter((key) => isRecorded(type, key));
	const pair = keys.filter((key) => GENERIC_PAIR_KEYS.has(key));
	const heldBack = [
		...keys.filter((key) => !GENERIC_PAIR_KEYS.has(key) && same(key)),
		...(pair.length > 0 && pair.every(same) ? pair : []),
	];
	if (heldBack.length === 0) return { payload, heldBack, unordered: [] };
	const out: Record<string, unknown> = { ...payload };
	for (const key of heldBack) delete out[key];
	return { payload: out, heldBack, unordered: heldBack.filter((key) => !GENERIC_PAIR_KEYS.has(key) && !has(held.order, key)) };
}

/** The keys of `heldBack` whose ids in `payload` differ from the world's, in number, kind or place: the world holds a link the note was never shown, lacks one it was, or has them in another order. */
export function heldBackDiffering(payload: Record<string, unknown>, heldBack: readonly string[], world: Record<string, unknown> | null | undefined): string[] {
	return heldBack.filter((key) => !sameIds(linkOrderIn(payload[key]), linkOrderIn(world?.[key])));
}

/**
 * What a save or an upload that landed records at the number it leaves the note at: the ids each link field of `sendable`
 * holds. `sendable` is the note's payload with every link that could not travel already taken out (a deleted, hidden or
 * out-of-view target; a field with a link no id answers is left out whole), so a link the world never got is never recorded as
 * one it holds. A field `sendable` leaves out keeps its entry from `prior` only when `prior` was written at this same number
 * (the world has not moved, so what the note was pulled or saved with still stands); across a number change it has none. No
 * number: no entry. `unordered` names the fields a caller held back on an entry with no order (withoutUnchangedLinks): their ids
 * are recorded as before and no order, since the note's order is no claim about the world's.
 */
export function entryToRecord(type: string, sendable: Record<string, unknown>, seq: number | null, prior?: HeldEntry, unordered: readonly string[] = []): HeldEntry | null {
	if (seq === null) return null;
	const keptLinks = prior && prior.seq === seq ? prior.links : {};
	const keptOrder = prior && prior.seq === seq ? prior.order ?? {} : {};
	const order = { ...keptOrder, ...heldOrderOf(type, sendable) };
	for (const key of unordered) delete order[key];
	const links = { ...keptLinks, ...heldLinksOf(type, sendable) };
	return Object.keys(order).length > 0 ? { seq, links, order } : { seq, links };
}
