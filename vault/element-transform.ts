/**
 * Pure element-transform logic — NO Obsidian imports.
 *
 * This module holds the serialization/parsing logic that the frontmatter flip
 * depends on, factored out so it can be unit-tested under plain `node --test`
 * (see test/element-transform.test.ts). The Obsidian-facing wiring lives in
 * vault/element-file.ts and calls into here.
 *
 * Everything here operates on plain JS values (strings, objects, arrays) — the
 * YAML string <-> object boundary is Obsidian's job (parseYaml/stringifyYaml /
 * processFrontMatter), not this module's.
 *
 * The @onlyworlds/sdk import is plain data (FIELD_SCHEMA) with no runtime deps,
 * so it stays pure. Since 3.10 the SDK is 4.x (standard 00.33.00): ESM only,
 * bundled into main.js by esbuild, and a whole-number field's type is
 * `integer` (it was `number` through 3.x).
 */

import { FIELD_SCHEMA } from "@onlyworlds/sdk";
import { decodeHtmlEntities } from "../Scripts/htmlEntities";
import SERVER_FIELDS_FILE from "./server-fields.json";

/** Field descriptor shape as exported by the SDK's FIELD_SCHEMA. */
export interface SchemaField {
	type: "text" | "integer" | "single_link" | "multi_link";
	target?: string;
	required?: boolean;
}

type CategorySchema = Record<string, SchemaField>;

/**
 * Extension-field namespaces that MUST round-trip verbatim (R3, the round-trip law).
 * Any frontmatter key starting with one of these is foreign, READ-ONLY data —
 * the plugin never rewrites or drops it. Atlas self-healing depends on it.
 * Kept in sync with keel's EXTENSION_FIELD_NAMESPACES.
 */
export const EXTENSION_NAMESPACES = ["atlas_", "shadow_", "x_"] as const;

export function isExtensionKey(key: string): boolean {
	return EXTENSION_NAMESPACES.some((ns) => key.startsWith(ns));
}

/**
 * The user's own custom fields: `x_` only. Only these become body sections;
 * `atlas_` and `shadow_` are tools' namespaces and stay in the frontmatter
 * verbatim (spec §3.3, foreign fields are read-only).
 */
export function isUserCustomKey(key: string): boolean {
	return key.startsWith(EXTENSION_NAMESPACES[2]);
}

/**
 * The one key a person's own properties cross in (the Markdown profile,
 * sentence 4): each entry under its own name, so nothing a person types can
 * land on a tool's or a profile's `x_` key. Sent whole at a save; written
 * back into the note as properties of those names, never as `x_` copies.
 */
export const OWN_PROPERTIES_KEY = "x_properties";

/** True when `key` is an own property of `obj` (not one of Object.prototype's: `constructor`, `toString`...). */
export function hasOwn(obj: object, key: string): boolean {
	return Object.prototype.hasOwnProperty.call(obj, key);
}

/** Set an own property of `obj` even for a name like `__proto__` or `constructor`, which a plain assignment treats as the prototype's. */
export function setOwn(obj: Record<string, unknown>, key: string, value: unknown): void {
	Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true });
}

/** A plain JSON object: not null, not a list. */
function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The `x_` keys a body heading would be read as if it were a section copy of a
 * tool's key in this frontmatter (`atlas_color` -> `x_color`). Older plugin
 * versions wrote such copies; readElement consumes them instead of adopting
 * them as user fields.
 */
export function toolShadowHeadings(frontmatter: Record<string, unknown>): Set<string> {
	const out = new Set<string>();
	for (const k of Object.keys(frontmatter)) {
		if (!isExtensionKey(k) || isUserCustomKey(k)) continue;
		out.add(`${EXTENSION_NAMESPACES[2]}${headingToFieldKey(stripExtensionPrefix(k))}`);
	}
	return out;
}

/**
 * The two server keys a note never writes, each with why. A note with a key of
 * this name holds a person's own property, which crosses in `x_properties` like
 * any other. Every other server key the standard lists is one the note keeps.
 */
export const NOT_KEPT_IN_NOTE: Readonly<Record<string, string>> = {
	type: "the note's folder says its type; `type` is a common property of a person's own in a vault",
	doors: "served on a member's read only, never in the feed or a world file: the site's trail, not the note's",
};

/**
 * The server's own keys on an element body (keel sets them): when it was made
 * and last changed, its change number, who made and changed it, through which
 * door and which client (keel D72). The names are the standard's, read from
 * `server_fields.json` (schema-dist serial 155, vendored byte for byte beside
 * this file), less the two a note never writes (NOT_KEPT_IN_NOTE): a key a
 * later serial adds is kept like these at that serial's repin. Download writes
 * them into the note under these names, as the folder spec §4 has an element
 * body carry every key the server serves (3.10); they are read-only: a save
 * never sends one (NON_PAYLOAD_KEYS), and the stale-save guard reads its own
 * record (vault/change-seq-index.ts), never the note's `change_seq`.
 */
export const SERVER_FIELDS: readonly string[] = SERVER_FIELDS_FILE.server_fields
	.map((f) => f.name)
	.filter((name) => !hasOwn(NOT_KEPT_IN_NOTE, name));

/**
 * The standard's marks (`server_fields.json` `marks`): `hidden` (HIDDEN_KEY),
 * `known_of` (sync/known-of.ts) and `x_served_trimmed` (SERVED_TRIMMED_KEY).
 * None is a field and none is sent; `hidden` is the one read by its value
 * (isHiddenMarkValue), so every other mark, one a later serial adds included,
 * is in NON_PAYLOAD_KEYS. test/serial-153-server-fields holds the three
 * constants to the file.
 */
export const MARKS: readonly string[] = SERVER_FIELDS_FILE.marks.map((m) => m.name);

/**
 * The keys a tool sends back with a write (`server_fields.json` `sent_back`, serial 155): `left_out_seal` (LEFT_OUT_SEAL_KEY).
 * None is a field of the world: never sent as one, never adopted into `x_properties` (NON_PAYLOAD_KEYS). The one this plugin
 * knows travels apart from the fields (withLeftOutSeal); a key a later serial adds is only kept out of the fields until its repin.
 */
export const SENT_BACK: readonly string[] = SERVER_FIELDS_FILE.sent_back.map((m) => m.name);

/**
 * The seal (keel D364, D365, D366; the dist README under "Reading schema.json"): an opaque string in a whole body served to a
 * reader who is not served all of the world, naming, sealed, the ids that copy left out. A seal and the values it came with are
 * one copy, so it lives where the values live, in the note's front matter: the pull writes it with the values in the note's one
 * write, and a read that carries none takes an old one away (writeElementNote owns the key). An update of the note sends it back
 * byte for byte (withLeftOutSeal); a create never does. Never refreshed from a write's answer: a save rewrites only the server's
 * keys (withServerFieldLines), never the values, so never the seal. Not a field (NON_PAYLOAD_KEYS), not a section, not a custom
 * field. The folder export carries it as the note holds it (a file keeps the seal with its copy's values); Copy world
 * leaves it out, as it leaves out the server's keys (a copy of the world's fields), and Paste world's write takes a note's
 * old seal away with the values it replaces.
 */
export const LEFT_OUT_SEAL_KEY = "left_out_seal";

/** The seal a value holds: a string that is not empty (the folder check's rule), else none. */
export function leftOutSealOf(value: unknown): string | undefined {
	return typeof value === "string" && value !== "" ? value : undefined;
}

/** `body` with the note's seal beside its fields, for an update (PATCH) only; no seal, `body` as it is. */
export function withLeftOutSeal(body: Record<string, unknown>, seal: string | undefined): Record<string, unknown> {
	return seal === undefined ? body : { ...body, [LEFT_OUT_SEAL_KEY]: seal };
}

const SERVER_FIELD_SET: ReadonlySet<string> = new Set(SERVER_FIELDS);

/**
 * The hidden mark: keel serves `hidden: true` on an element its owner hid, to
 * the readers who still see it, and leaves the key out otherwise. The note of
 * such an element carries the property `hidden: true`, which the pull writes
 * just above the server's keys and takes away when the element arrives
 * without it. A boolean under that name is the profile's key, never a
 * person's own: never sent (on a create it would make the element hidden),
 * never adopted into `x_properties`; the folder export writes the mark back as
 * the note holds it. Any other value (`hidden: behind the curtain`) is a
 * person's own property, read and kept as every other one.
 */
export const HIDDEN_KEY = "hidden";

/** True when `value`, under HIDDEN_KEY, is the hidden mark's (a boolean), not a person's own property. */
export function isHiddenMarkValue(value: unknown): value is boolean {
	return typeof value === "boolean";
}

/**
 * The trim mark: keel serves `x_served_trimmed: ["characters", "narrator"]` on a
 * Message (and a lens's anchor fields) it served to a guest or a contributor
 * with an id left out, naming the fields the trim changed the meaning of. It is
 * a mark, not a field of the world, whatever its prefix (the folder spec), and
 * keel refuses any write that carries it (422 served_trimmed_not_writable). The
 * pull writes it as served, just above the server's keys, and takes it away
 * when the element arrives without it; a save never sends it (NON_PAYLOAD_KEYS);
 * the folder export writes it back as the note holds it. keel re-merges on a
 * write only the ids still hidden from the writer (remerge_hidden), so the fields
 * the mark names are never in an update (servedTrimmedFields).
 */
export const SERVED_TRIMMED_KEY = "x_served_trimmed";

/**
 * The fields a note's trim mark names that are fields of its type (`characters`, `narrator`; a lens's anchors), in the
 * mark's order. A field so named holds only what this reader was shown, so an update never sends it: sent back after
 * the reader's view changed (an id unhidden since the pull), it would drop that id from the world, and keel re-merges
 * only the ids still hidden. A create sends it (nothing on the server to keep; an empty `characters` would address
 * every member). Anything else under the key (a string, a name the type lacks) names nothing.
 */
export function servedTrimmedFields(value: unknown, category: string): string[] {
	if (!Array.isArray(value)) return [];
	const schema = getCategorySchema(category);
	if (!schema) return [];
	const out: string[] = [];
	for (const name of value) {
		if (typeof name !== "string") continue;
		// A lens's trimmed `notes` hold nothing: they ride inside its `x_lens`, and keel puts back the notes its writer is not served
		// so an update may send the extension as shown. Only a link field is trimmed (a Message's addressing, a lens's
		// anchors); a mark naming text, a number or the lens's notes names no field to hold.
		const isLink = hasOwn(schema, name) && (schema[name].type === "single_link" || schema[name].type === "multi_link");
		if (isLink && !out.includes(name)) out.push(name);
	}
	return out;
}

/**
 * True when a note's trim mark makes it a reader's partial copy, which is never created on the server: it names a field held back
 * (servedTrimmedFields), or it names a lens's `notes` (nothing of the lens is held back for those, since keel keeps the notes a
 * write leaves out, but the copy is still partial).
 */
export function holdsTrimMark(value: unknown, category: string): boolean {
	if (servedTrimmedFields(value, category).length > 0) return true;
	return Array.isArray(value) && value.includes("notes") && normalizeCategory(category) === "construct";
}

/** True for one of the server's keys a note keeps (SERVER_FIELDS). */
export function isServerField(key: string): boolean {
	return SERVER_FIELD_SET.has(key);
}

/**
 * The server's keys a note keeps of an element body, in SERVER_FIELDS order:
 * each one the body sets, a null or empty one left out (R3). The one rule,
 * for Download (apiDataToFrontmatter) and for a save's answer
 * (withServerFieldLines).
 */
export function serverFieldsFrom(data: Record<string, unknown>): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const key of SERVER_FIELDS) {
		if (key in data && !isEmptyFieldValue(data[key])) out[key] = data[key];
	}
	return out;
}

/** True when `body` is an element body that carries any of the server's keys (a save's answer worth refreshing from). */
export function carriesServerFields(body: unknown): body is Record<string, unknown> {
	return !!body && typeof body === "object" && !Array.isArray(body) && SERVER_FIELDS.some((k) => k in (body as Record<string, unknown>));
}

/**
 * `content` (a whole note) with its server keys replaced by `data`'s, by
 * serverFieldsFrom's rule, written by serializeFrontmatter as Download writes
 * them, last in the block (3.10: a save
 * left `change_seq` at the pulled number, and the folder export wrote that
 * stale number, or a hand-typed `created_at`, as the server's). Only those
 * lines change: every other line of the block, and the body, stay byte for
 * byte. A server key typed by hand anywhere in the block, its continuation
 * lines included, is replaced by the server's value; one the server leaves
 * null leaves the note. A note whose block is not at byte 0, or has no close,
 * is returned as it is.
 */
export function withServerFieldLines(content: string, data: Record<string, unknown>): string {
	if (!content.startsWith("---")) return content;
	const close = frontmatterClose(content);
	if (!close) return content;
	const lines = content.slice(0, close.end).split("\n");
	const cr = lines[0].endsWith("\r") ? "\r" : "";
	const kept: string[] = [lines[0]];
	let dropping = false;
	for (const line of lines.slice(1)) {
		const bare = line.endsWith("\r") ? line.slice(0, -1) : line;
		// A key's continuation: an indented line, or a `- ` list item under it.
		if (dropping && bare.trim() !== "" && /^([ \t]|- |-$)/.test(bare)) continue;
		dropping = false;
		const key = /^([A-Za-z0-9_]+)[ \t]*:/.exec(bare)?.[1];
		if (key && isServerField(key)) {
			dropping = true;
			continue;
		}
		kept.push(line);
	}
	const fresh = serializeFrontmatter(serverFieldsFrom(data)).split("\n").slice(1, -1).map((l) => `${l}${cr}`);
	return [...kept, ...fresh].join("\n") + content.slice(close.end);
}

/**
 * The server's keys a note's frontmatter carries, in SERVER_FIELDS order:
 * what the folder export writes back beside the element's fields.
 */
export function serverFieldsOf(frontmatter: Record<string, unknown>): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const key of SERVER_FIELDS) {
		if (key in frontmatter) out[key] = dateToFieldString(frontmatter[key]);
	}
	return out;
}

/** Meta keys that never belong in an outbound API payload. */
// `known_of` marks a stub (the folder spec §4.4): never a field,
// never adopted as `x_known_of`; keel refuses it in a write body with a 422.
// `known_of_written` is the stub writer's record of what it wrote:
// the plugin's bookkeeping, never a field, never sent or exported.
// `world`, `world_id` and `position` are no key the plugin writes on an element's note
// and no field of any type: a person who types one owns it, so it crosses in
// `x_properties` like any own property (the profile, point 16).
// The server's keys (SERVER_FIELDS) are the server's to set: never sent,
// never adopted as `x_created_at` (3.10). `hidden` is not here: only a boolean
// under it is the hidden mark (isHiddenMarkValue). The trim mark
// (SERVED_TRIMMED_KEY) is keel's to add, refused on any write: never sent; so
// is every other mark the standard lists (MARKS). The seal (LEFT_OUT_SEAL_KEY) and any
// other key a tool sends back (SENT_BACK) is no field: never in the fields, never
// adopted; an update adds the seal apart (withLeftOutSeal).
const NON_PAYLOAD_KEYS = new Set([
	"id", "aliases", "tags", "known_of", "known_of_written",
	SERVED_TRIMMED_KEY,
	...MARKS.filter((m) => m !== HIDDEN_KEY),
	...SENT_BACK,
	...SERVER_FIELDS,
]);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * If `value` is a `[[Name]]` or `[[Name|Alias]]` wikilink string, return the
 * target Name (the identity part, before any pipe). Otherwise null. Whitespace
 * inside the brackets is trimmed. Used on READ to turn readable link fields back
 * into ids (R1).
 */
export function wikilinkTarget(value: unknown): string | null {
	if (typeof value !== "string") return null;
	// The name may hold single brackets (`[[The [Lost] City]]`, which the pull
	// writes); two links in one string are not one link, so no inner `[[` or `]]`.
	const m = /^\[\[([\s\S]+)\]\]$/.exec(value.trim());
	if (!m || m[1].includes("[[") || m[1].includes("]]")) return null;
	const inner = m[1];
	const name = (inner.includes("|") ? inner.slice(0, inner.indexOf("|")) : inner).trim();
	return name.length ? name : null;
}

/** Wrap a display name as a `[[Name]]` wikilink string (WRITE side, R1). */
export function toWikilink(name: string): string {
	return `[[${name}]]`;
}

/**
 * The link of a typed link field to a note, from what linkTargetFor (same-name-links.ts) names it by: `[[Name]]` for its file
 * name, `[[folders/Name|Name]]` for its path, the label the note's file name.
 */
export function toFieldLink(target: string): string {
	const slash = target.lastIndexOf("/");
	return slash < 0 ? toWikilink(target) : `[[${target}|${target.slice(slash + 1)}]]`;
}

/**
 * A value is "empty" for R3 omit-purposes when it is null/undefined, an empty
 * or whitespace-only string, or an empty array. Numbers (incl. 0) and booleans
 * (incl. false) are NEVER empty — they are real values.
 */
export function isEmptyFieldValue(value: unknown): boolean {
	if (value == null) return true;
	if (typeof value === "string") return value.trim().length === 0;
	if (Array.isArray(value)) return value.length === 0;
	return false;
}

/**
 * Resolver injected by the Obsidian layer so the pure transform can render link
 * fields readably. Maps an element id -> its display name (or null when the id
 * has no local note — a dangling/cross-world link the raw id must survive as).
 */
export type IdToName = (id: string) => string | null;

/**
 * Resolver injected by the Obsidian layer so the pure transform can turn a
 * `[[Name]]` link value back into an id. Path-aware resolution (same-name
 * disambiguation) lives in the caller; this fn just maps a resolved Name -> id,
 * or null when the name resolves to no element / an element without an id.
 */
export type NameToId = (name: string, target?: string) => string | null | typeof AMBIGUOUS_LINK;

/**
 * What a NameToId returns when a name in a GENERIC-target link field (target
 * `any`, e.g. a Pin's `element_id`) matches notes of more than one type. The
 * link is never guessed: it is left out and reported (ReadLinkOptions.ambiguous).
 */
export const AMBIGUOUS_LINK: unique symbol = Symbol("ambiguous-link");

/**
 * Render a single already-normalized link id as its readable frontmatter form:
 * `[[Name]]` when the resolver knows the id, else the raw id (dangling/cross-world
 * links are never lost). A value that is already a `[[wikilink]]` is passed
 * through untouched (idempotent re-write).
 */
function renderLinkId(id: string, resolve?: IdToName): string {
	if (!resolve) return id;
	if (wikilinkTarget(id) != null) return id; // already readable
	const name = resolve(id);
	return name ? toWikilink(name) : id;
}

/** True for a link field of the schema that takes one type (`narratives`), never one that takes any (a Pin's `element_id`). */
export function isTypedLinkField(field: SchemaField | undefined): boolean {
	return (field?.type === "single_link" || field?.type === "multi_link") && field.target !== undefined && field.target !== "any";
}

/** Lowercase, trim a category string ("Character" -> "character"). */
export function normalizeCategory(category: string): string {
	return category.toLowerCase().trim();
}

/**
 * The note body maps to `story` for Narrative, `description` for every other
 * type (R5, Titus's ruling 2026-07-13 §7.3). On read body -> this field; on
 * write this field -> body.
 */
export function bodyFieldForCategory(category: string): "story" | "description" {
	return normalizeCategory(category) === "narrative" ? "story" : "description";
}

// --- body sections (v3.2 format) ---------------------------------------------
//
// TEXT fields live in the BODY under `## Heading` sections; frontmatter carries
// base + numbers + links only. Rationale (2026-08-22): Obsidian's Properties
// panel cannot group or collapse (its docs list nested YAML as unsupported), and
// a one-line property input is the wrong instrument for prose. Markdown headings
// fold natively — which is what the 1.x span format got right and 3.0 lost.
//
// This is a PLUGIN-LOCAL layout choice, not a format change: the OnlyWorlds
// folder format is JSON per element, and Atlas never reads markdown. What
// crosses any boundary is field VALUES, unchanged.

/**
 * The heading level field sections are WRITTEN at. `###` rather than `##`:
 * a note is 3-7 sections of usually-short prose, and h2 renders large enough
 * to dominate the content it labels (Titus, 2026-08-22).
 *
 * ★ READING takes ONLY this level as a field boundary. Any other heading in a
 * field's text (`#`, `##`, `####` and deeper) is the user's prose and stays in
 * that field. Reading `##` as a boundary too split a description at a
 * `## Notes` line into an `x_notes` field, and let a `## Background` line in a
 * description be overwritten by the real Background section.
 * Every released 3.2+ build writes `###` (3.2.0 onward).
 */
const SECTION_HEADING = "###";

/** `political_climate` -> `Political Climate`. The heading a text field gets. */
export function fieldToHeading(key: string): string {
	return key
		.split("_")
		.map((w) => (w.length ? w[0].toUpperCase() + w.slice(1) : w))
		.join(" ");
}

/** `## Political Climate` / `political climate` / `Political_Climate` -> `political_climate`. */
export function headingToFieldKey(heading: string): string {
	return heading.trim().toLowerCase().replace(/\s+/g, "_");
}

/**
 * Base identity keys that stay in FRONTMATTER even though the schema types them
 * `text` (§2 ordering ruling). They are short classifiers and a URL, not prose:
 * `supertype`/`subtype` are one-word categories, `image_url` is a link, and
 * `name`/`id` are identity. A `## Supertype` section holding the word "noble"
 * would be absurd, and these are the fields a reader scans first.
 *
 * NOTE this is NOT the rejected "scalar-ish text field" exception list (Q2 ruled
 * all text fields to the body, including map.background_color). This is the base
 * block, which §2 already places in frontmatter by name.
 */
const BASE_FRONTMATTER_KEYS = new Set(["name", "id", "supertype", "subtype", "image_url"]);

/**
 * The text fields of a category, in schema order — these are the body sections.
 * The body field (description/story) is FIRST and always present, then the rest
 * in schema order. Custom `x_` text fields are appended by the caller.
 */
export function bodyTextFields(category: string): string[] {
	const schema = getCategorySchema(category);
	const bodyField = bodyFieldForCategory(category);
	if (!schema) return [bodyField];
	const rest = Object.entries(schema)
		.filter(([k, def]) => def.type === "text" && k !== bodyField && !BASE_FRONTMATTER_KEYS.has(k))
		.map(([k]) => k);
	return [bodyField, ...rest];
}

/**
 * Whether `key`, an `x_` key holding `value`, is written as a body section ONLY, once (the Markdown profile, OPEN 15 as ruled
 * 2026-11-28): a string `x_` key whose section reads back as the same key. A key with a capital or a doubled underscore
 * (`x_NPC_list` would come back `x_npc_list`), an element id (a link, kept as a property), one whose label is not a clean custom heading, or one whose label is a field the
 * type already has (`x_reputation` on a Character), or one a tool's key shadows (`x_color` beside `atlas_color`), stays a property and is written once there, like any other foreign key.
 */
export function writesAsSection(key: string, value: unknown, category: string, siblings?: Iterable<string>): boolean {
	if (typeof value !== "string" || !isUserCustomKey(key) || key === OWN_PROPERTIES_KEY || key === DEPENDS_ON_CUSTOM_KEY || key === SERVED_TRIMMED_KEY) return false;
	// An element id is a link, written as one property (extensionLinksOut), never as a section's text.
	if (UUID_RE.test(value)) return false;
	const words = stripExtensionPrefix(key);
	if (!words) return false;
	// A tool's key beside it (`atlas_color` beside `x_color`) gives the same heading, and the reader takes that section for the tool's
	// old copy unless the person's property is there to claim it (toolShadowHeadings): the key stays a property.
	if (siblings) for (const s of siblings) if (isExtensionKey(s) && !isUserCustomKey(s) && `${EXTENSION_NAMESPACES[2]}${headingToFieldKey(stripExtensionPrefix(s))}` === key) return false;
	const label = fieldToHeading(words);
	if (!readsAsCustomField(label)) return false;
	const back = headingToFieldKey(label);
	if (`${EXTENSION_NAMESPACES[2]}${back}` !== key) return false;
	return !bodyTextFields(category).includes(back);
}

/**
 * Whether a note's property for an `x_` key and the same key's section hold different text (the twin check). `resolved` is the
 * property as the reader took it (an element id for a link), `section` the section's text. Line endings and trailing space do
 * not count. An empty property is an empty text; a number or a boolean is its text; anything else (a date, a list, an object) is
 * no text the section can equal.
 */
export function twinTextsDiffer(property: unknown, resolved: unknown, section: string): boolean {
	const plain = (s: string) => s.replace(/\r\n/g, "\n").trimEnd();
	if (typeof property === "string" && plain(property) === plain(section)) return false;
	const held = typeof resolved === "string" ? resolved : property;
	if (held === null || held === undefined) return plain(section) !== "";
	if (typeof held === "string") return plain(held) !== plain(section);
	if (typeof held === "number" || typeof held === "boolean") return String(held) !== plain(section);
	return true;
}

/** The `###` headings a body already holds, as the person typed them, by the field key each reads as (the first of a key). */
export function heldHeadingsOf(body: string): Map<string, string> {
	const held = new Map<string, string>();
	for (const span of bodySpans(body)) {
		if (span.heading === null) continue;
		const key = headingToFieldKey(span.heading);
		if (!held.has(key)) held.set(key, span.heading);
	}
	return held;
}

/**
 * Render an element's body: one `## Heading` section per text field, in schema
 * order, INCLUDING empty ones — the empty section IS the scaffold, and is the
 * whole reason a user can discover a field exists.
 *
 * `extraTextFields` carries custom `x_` text fields (rendered without the
 * prefix: `x_looks` -> `## Looks`).
 */
export function buildElementBody(
	values: Record<string, unknown>,
	category: string,
	extraTextFields: string[] = [],
	/**
	 * Restrict the schema fields rendered (Manage-fields). Order still comes from
	 * the schema, never from this list — a note added to and removed from many
	 * times still reads canonically. Omit for the full scaffold.
	 */
	onlyFields?: string[],
	/**
	 * The headings the note already holds, by the key each reads as (heldHeadingsOf): a section keeps the heading its note has
	 * (`### My notes`), and only a heading written new takes the label's capitals.
	 */
	heldHeadings?: Map<string, string>
): string {
	const schemaKeys = onlyFields
		? bodyTextFields(category).filter((k) => onlyFields.includes(k))
		: bodyTextFields(category);
	const keys = [...schemaKeys, ...extraTextFields];
	const parts: string[] = [];
	for (const key of keys) {
		const words = isExtensionKey(key) ? stripExtensionPrefix(key) : key;
		// A held heading is used only where the reader would still take it for the field: a custom field's heading must pass the
		// reader's own test (`My<tab>notes` would not, and its text would go into the description).
		const heldHeading = heldHeadings?.get(headingToFieldKey(words));
		const label = heldHeading !== undefined && (!isExtensionKey(key) || readsAsCustomField(heldHeading)) ? heldHeading : fieldToHeading(words);
		const raw = values[key];
		// The value as it is, never trimmed: sectionValue
		// strips exactly the layout written here and nothing of the value. A
		// value line that would read as a `###` heading is escaped (round C, 1).
		const text = escapeSectionValue(typeof raw === "string" ? raw : raw == null ? "" : String(raw));
		// An EMPTY section still gets its blank line: the gap is where the user
		// types, and without it the cursor lands against the next heading.
		parts.push(`${SECTION_HEADING} ${label}\n\n${text ? `${text}\n` : ""}`);
	}
	return parts.join("\n");
}

/** An open code fence: its character (a backtick or a tilde) and the length of its opening run. */
interface OpenFence {
	char: string;
	len: number;
}

/**
 * A line that opens a code fence, by Markdown's rule (CommonMark 4.5): at most
 * three spaces of indent, then three or more backticks or tildes; a backtick
 * fence's info string holds no backtick. Four spaces or a tab is indented
 * code, not a fence. The line's own CR, if any, is not part of it.
 */
function fenceOpens(line: string): OpenFence | null {
	const m = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line.endsWith("\r") ? line.slice(0, -1) : line);
	if (!m || (m[1][0] === "`" && m[2].includes("`"))) return null;
	return { char: m[1][0], len: m[1].length };
}

/** A line that closes `open`: the same indent rule, a run of its character at least as long, nothing after it but spaces. */
function fenceCloses(line: string, open: OpenFence): boolean {
	const m = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line.endsWith("\r") ? line.slice(0, -1) : line);
	return !!m && m[1][0] === open.char && m[1].length >= open.len;
}

/** A `###` field heading line, its CR stripped: the parser's one boundary. */
const SECTION_HEADING_LINE = /^###[ \t]+(.+?)\s*$/;
/** A value line that would read as a `###` field heading, or one already escaped. */
const HEADING_LIKE_LINE = /^\\*###[ \t]/;
/** A value line escaped by escapeSectionValue. */
const ESCAPED_HEADING_LINE = /^\\+###[ \t]/;
/** A fence line with one or more backslashes before its run, after at most three spaces: an escaped fence, or one typed so. */
const ESCAPED_FENCE_LINE = /^( {0,3})\\+(`{3,}|~{3,})/;

/**
 * Each line of a value as a fence reads it: a fence line of a block that
 * closes, a line inside one, an opening line that never closes ("unmatched"),
 * or a line outside every block. An unmatched opener is read as a plain line
 * and the walk goes on from the line after it, which is how the value reads
 * once that line is escaped, so escape and unescape agree.
 */
function fenceKinds(lines: string[]): Array<"outside" | "fence" | "inside" | "unmatched"> {
	const kinds: Array<"outside" | "fence" | "inside" | "unmatched"> = lines.map(() => "outside");
	let i = 0;
	while (i < lines.length) {
		const open = fenceOpens(lines[i]);
		if (!open) {
			i++;
			continue;
		}
		let j = i + 1;
		while (j < lines.length && !fenceCloses(lines[j], open)) j++;
		if (j >= lines.length) {
			kinds[i] = "unmatched";
			i++;
			continue;
		}
		kinds[i] = kinds[j] = "fence";
		for (let k = i + 1; k < j; k++) kinds[k] = "inside";
		i = j + 1;
	}
	return kinds;
}

/** `value` with `f` applied to each line by its fence kind; line endings kept (split on LF, a CR stays on its line). */
function mapValueLines(value: string, f: (line: string, kind: "outside" | "fence" | "inside" | "unmatched") => string): string {
	const lines = value.split("\n");
	const kinds = fenceKinds(lines);
	return lines.map((line, i) => f(line, kinds[i])).join("\n");
}

/** `line` with one more backslash after its indent (an escaped fence line). */
function addFenceBackslash(line: string): string {
	const indent = /^ {0,3}/.exec(line)?.[0].length ?? 0;
	return `${line.slice(0, indent)}\\${line.slice(indent)}`;
}

/**
 * A text value as its section writes it, so the note reads back exactly
 * this value (round C, 1; the fix round, item 1):
 * - a line outside a code block that starts with `### ` (or with
 *   backslashes and then `### `) gets one more leading backslash, so it is
 *   never read as a field heading;
 * - a fence line that never closes in the value (an odd `~~~` scene break)
 *   gets a backslash before its run, so it opens no block that would swallow
 *   the next field; a fence line already led by backslashes gets one more.
 * Both are Markdown's own escapes, so the note shows each line as typed.
 * Lines inside a block that closes are kept as they are.
 */
export function escapeSectionValue(value: string): string {
	if (!value.includes("###") && !value.includes("```") && !value.includes("~~~")) return value;
	return mapValueLines(value, (line, kind) => {
		if (kind === "unmatched") return addFenceBackslash(line);
		if (kind !== "outside") return line;
		if (HEADING_LIKE_LINE.test(line)) return `\\${line}`;
		if (ESCAPED_FENCE_LINE.test(line)) return addFenceBackslash(line);
		return line;
	});
}

/** The inverse of escapeSectionValue: one backslash off each escaped line outside a block, so a value reads back byte for byte. */
export function unescapeSectionValue(value: string): string {
	if (!value.includes("###") && !value.includes("```") && !value.includes("~~~")) return value;
	return mapValueLines(value, (line, kind) => {
		if (kind !== "outside") return line;
		if (ESCAPED_HEADING_LINE.test(line)) return line.slice(1);
		const m = ESCAPED_FENCE_LINE.exec(line);
		return m ? `${m[1]}${line.slice(m[1].length + 1)}` : line;
	});
}

/**
 * True when `read` is exactly what the read makes of `server`'s value, and
 * differs from it: a line a note from before the escape holds as typed
 * (`\### x` on disk and on the server alike), which the reversible read now
 * takes one backslash off (the amendment to items 1 and 3). The read's own
 * rule, fence-aware by construction: inside a closed code block it removes
 * nothing, so a backslash gone there is the user's own edit and is sent.
 */
export function onlyEscapesRemoved(read: string, server: string): boolean {
	return read !== server && unescapeSectionValue(server) === read;
}

/**
 * `changed` (a read-before-PATCH diff) less every text value that differs
 * from the server's only by the backslashes the read took off
 * (onlyEscapesRemoved): the server's value is kept, so a typed `\###` line
 * never loses its backslash on onlyworlds.com.
 */
export function keepServerEscapes(changed: Record<string, unknown>, server: Record<string, unknown>): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(changed)) {
		const was = server[key];
		if (typeof value === "string" && typeof was === "string" && onlyEscapesRemoved(value, was)) continue;
		out[key] = value;
	}
	return out;
}

/**
 * The line ending of the body's last `###` section heading, the one
 * sectionValue reads that section's layout by; `\n` when there is none. A
 * CRLF inside a value says nothing about the layout (a
 * CRLF anywhere in the body used to pick `\r\n` and corrupted the last value).
 */
function lastSectionEol(body: string): string {
	let eol = "\n";
	let fence: OpenFence | null = null;
	for (const raw of body.split("\n")) {
		const cr = raw.endsWith("\r");
		const line = cr ? raw.slice(0, -1) : raw;
		if (fence) {
			if (fenceCloses(line, fence)) fence = null;
			continue;
		}
		fence = fenceOpens(line);
		if (!fence && SECTION_HEADING_LINE.test(line)) eol = cr ? "\r\n" : "\n";
	}
	return eol;
}

/**
 * A body with one more, empty `### Label` section at its end (Add Custom
 * Field). The last value already there keeps its trailing whitespace: the body
 * is closed with the layout's blank line only where it lacks one, which reads
 * back the same value (sectionValue), instead of being trimmed.
 */
export function appendBodySection(body: string, label: string): string {
	const eol = lastSectionEol(body);
	let b = body.trim() ? body : "";
	if (b && !b.endsWith(eol + eol)) b += b.endsWith(eol) ? eol : eol + eol;
	return `${b}${SECTION_HEADING} ${label}\n\n`;
}

/**
 * Split a note into its frontmatter block and its body — the ONE place that
 * decides where one ends and the other begins.
 *
 * ⚑ Tolerant of leading whitespace on READ, strict on WRITE. A note whose
 * `---` is preceded by blank lines is not valid frontmatter to Obsidian (it
 * renders the YAML as plain text), and a naive `content.startsWith("---")`
 * check reports "no frontmatter" — so the next rewrite writes the whole thing
 * as BODY and the corruption becomes permanent and self-perpetuating. Found
 * 2026-08-22 on a real note (`first char`) that had acquired three leading
 * newlines: every later edit pushed the frontmatter further into the body.
 *
 * So: recognise the block wherever it starts, and always re-emit it at byte 0.
 */
export function splitNote(content: string): { frontmatter: string; body: string } {
	const lead = /^\s*/.exec(content)?.[0].length ?? 0;
	const rest = content.slice(lead);
	if (!rest.startsWith("---")) return { frontmatter: "", body: content };
	const close = frontmatterClose(rest);
	if (!close) return { frontmatter: "", body: content };
	// The block ends at the closing `---`; the body is what follows it, with the
	// blank line(s) that separate them consumed so callers get the body itself
	// rather than the gap. joinNote re-inserts exactly one separator.
	// `close.end` indexes the "\n" before the closing "---", so the block runs
	// to end+4 (a trailing space on that line is dropped on the rewrite), and
	// the body starts after the newline that terminates that line.
	const body = rest.slice(close.after).replace(/^\r?\n/, "").replace(/^[ \t]*\r?\n/, "");
	return { frontmatter: rest.slice(0, close.end + 4), body };
}

/**
 * Where a note's frontmatter block closes, the note starting with its opening
 * `---`: `end` indexes the "\n" before the closing `---` line, `after` is just
 * past that line's `---` and the spaces or tabs after it (its line ending not
 * included); null when there is no closing line. The closing line is `---`
 * with trailing whitespace allowed and nothing else (the fix round, item 7:
 * N8, a `--- ` close put a blank line at the head of the description). Every
 * reader of the block finds its end here.
 */
export function frontmatterClose(content: string): { end: number; after: number } | null {
	const re = /\n---[ \t]*(?=\r?\n|$)/g;
	re.lastIndex = 3;
	const m = re.exec(content);
	return m ? { end: m.index, after: m.index + m[0].length } : null;
}

/**
 * Every element id (a UUID) a note's frontmatter block holds, its own id
 * and raw-id link values alike, read without a YAML parse: what the deleted
 * list keeps for a note (the fix round, item 8).
 */
export function idsInFrontmatter(content: string): string[] {
	return splitNote(content).frontmatter.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi) ?? [];
}

/**
 * Serialize a frontmatter object to a `---` block, in key order.
 *
 * We emit this ourselves rather than going through Obsidian's
 * `processFrontMatter` because that call is async, owns the whole file, and on
 * a note with an empty body left blank lines above the `---` — which stops it
 * being frontmatter at all. Owning the bytes removes the failure class.
 *
 * Covers exactly the value shapes the schema produces: string, number, null,
 * boolean, and arrays of strings (link lists). Anything else — a nested object
 * from an `x_` extension key — is emitted as JSON on one line, which is valid
 * YAML and round-trips through every reader.
 *
 * ★ An ARRAY is a block list only when every item is a string, number or
 * boolean — the shapes `yamlScalar` can write. An array holding an object, an
 * array or a null (an `x_` list of recipe rows, `[1, "two", null]`) is emitted
 * as one-line JSON like any other structure. Sending those items through
 * `yamlScalar` wrote every object as the string "[object Object]" and every
 * null as "" — Sikelia's `x_inputs`/`x_wants` were destroyed on import (hop 9,
 * 2026-09-23). Link lists keep their block form, so existing notes don't churn.
 */
export function serializeFrontmatter(fm: Record<string, unknown>): string {
	const lines: string[] = ["---"];
	for (const [rawKey, value] of Object.entries(fm)) {
		const key = yamlKey(rawKey);
		if (value === null || value === undefined) {
			lines.push(`${key}:`);
		} else if (value instanceof Date || (typeof value === "number" && !Number.isFinite(value))) {
			lines.push(`${key}: ${yamlFlow(value)}`);
		} else if (Array.isArray(value)) {
			if (value.length === 0) lines.push(`${key}: []`);
			else if (!value.every(isBlockListItem)) lines.push(`${key}: ${structure(value)}`);
			else {
				lines.push(`${key}:`);
				for (const item of value) lines.push(`  - ${yamlScalar(item)}`);
			}
		} else if (typeof value === "object") {
			lines.push(`${key}: ${structure(value)}`);
		} else {
			lines.push(`${key}: ${yamlScalar(value)}`);
		}
	}
	lines.push("---");
	return lines.join("\n");
}

/**
 * A list or map on one line: JSON, as it always was, unless it holds a value
 * JSON cannot carry (a date a YAML reader made, a number that is infinite or
 * not a number). Then YAML's flow form, which can: JSON's strings and quoted
 * keys, the date as the plain date, `.inf` and `.nan` as YAML spells them.
 * JSON stays for everything else, so no other note's bytes change.
 */
function structure(value: unknown): string {
	return needsYaml(value) ? yamlFlow(value) : JSON.stringify(value);
}

function needsYaml(value: unknown): boolean {
	if (value instanceof Date) return true;
	if (typeof value === "number") return !Number.isFinite(value);
	if (Array.isArray(value)) return value.some(needsYaml);
	if (value && typeof value === "object") return Object.values(value).some(needsYaml);
	return false;
}

/** One value in YAML's flow form (see `structure`). */
function yamlFlow(value: unknown): string {
	if (value instanceof Date) {
		const s = dateToFieldString(value);
		return typeof s === "string" ? s : "null";
	}
	if (typeof value === "number") {
		if (Number.isNaN(value)) return ".nan";
		if (!Number.isFinite(value)) return value > 0 ? ".inf" : "-.inf";
		return String(value);
	}
	if (Array.isArray(value)) return `[${value.map(yamlFlow).join(", ")}]`;
	if (value && typeof value === "object") {
		return `{${Object.entries(value).map(([k, v]) => `${JSON.stringify(k)}: ${yamlFlow(v)}`).join(", ")}}`;
	}
	return JSON.stringify(value ?? null);
}

/**
 * A property name as a YAML key: bare when it reads back as the same string, else double-quoted (JSON's quoting is
 * YAML's). A person's own property may be named anything (`Ireena's sword`, `HP/MP`, `a: b`, `#x`, `0x10`, `yes`).
 */
/** A name YAML reads as a number (`0x10`, `1e3`, `0o17`, `1.5`): written quoted, or it comes back renamed. */
const NUMBER_LIKE = /^[-+]?(?:\d[\d_]*(?:\.[\d_]*)?(?:[eE][-+]?\d+)?|0[xob][0-9a-f_]+|\.\d+)$/i;

export function yamlKey(key: string): string {
	return isPlainKeyName(key) && !NUMBER_LIKE.test(key) ? key : JSON.stringify(key);
}

/** An array item `yamlScalar` writes faithfully (see serializeFrontmatter). */
function isBlockListItem(item: unknown): boolean {
	return (
		typeof item === "string" ||
		typeof item === "boolean" ||
		(typeof item === "number" && Number.isFinite(item))
	);
}

/**
 * Write a scalar so YAML reads back the SAME value. A string stays plain only
 * when no parser could take it for anything else; otherwise it is double-quoted
 * with escapes.
 *
 * ★ Obsidian's parser is js-yaml 4 (read off the shipped asar, hop 10). Plain
 * `2024-01-01` came back a timestamp, `1e3` the number 1000, and ` #` started
 * a comment that cut the value; a raw newline inside quotes broke the whole
 * block, so the note could not be read and the save failed.
 * Quoting more than strictly needed costs nothing: quoted
 * and plain read back as the same string.
 */
function yamlScalar(value: unknown): string {
	if (typeof value === "number" || typeof value === "boolean") return String(value);
	const s = String(value ?? "");
	if (s === "") return '""';
	if (
		/^\s|\s$/.test(s) ||
		// a leading indicator character (flow, anchor, tag, block, quote, comment)
		/^[-?:,[\]{}#&*!|>'"%@`]/.test(s) ||
		// a leading digit, sign or dot: ints, floats, 1e3, 0x1F, .5, .inf, dates.
		// A uuid stays plain (it parses as no other type, and every element
		// note's `id:` line would otherwise churn).
		(/^[+.\d]/.test(s) && !UUID_RE.test(s)) ||
		// a mapping indicator or a comment start inside the value, or a trailing colon
		/:\s|\s#|:$/.test(s) ||
		// any control character, newlines included
		/[\x00-\x1f\x7f]/.test(s) ||
		// YAML 1.1 and 1.2 booleans and nulls
		/^(true|false|null|yes|no|on|off|y|n|~)$/i.test(s)
	) {
		return yamlDoubleQuoted(s);
	}
	return s;
}

/** A YAML double-quoted scalar: backslash, quote and control characters escaped. */
function yamlDoubleQuoted(s: string): string {
	const body = s
		.replace(/\\/g, "\\\\")
		.replace(/"/g, '\\"')
		.replace(/\n/g, "\\n")
		.replace(/\r/g, "\\r")
		.replace(/\t/g, "\\t")
		.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, (c) => `\\x${c.charCodeAt(0).toString(16).padStart(2, "0")}`);
	return `"${body}"`;
}

/**
 * A Date that YAML made out of a string field, back to the string. js-yaml
 * reads a plain `2024-01-01` as a timestamp; a date-only value (UTC midnight)
 * returns as `YYYY-MM-DD`, exactly as typed. A value with a time cannot be
 * recovered byte for byte and returns as its ISO form. Anything else passes
 * through.
 */
export function dateToFieldString(value: unknown): unknown {
	if (!(value instanceof Date) || Number.isNaN(value.getTime())) return value;
	const iso = value.toISOString();
	return iso.endsWith("T00:00:00.000Z") ? iso.slice(0, 10) : iso;
}

/**
 * The value of a schema TEXT field as the string the user typed, where
 * recoverable: a hand-typed `supertype: 5` or `subtype: true` parses as a
 * number or boolean and goes to the server as "5" / "true", never as 5 / true.
 * Dates as dateToFieldString. Only for text fields:
 * link, number and extension values pass through untouched.
 */
export function textFieldString(value: unknown): unknown {
	if (typeof value === "number" || typeof value === "boolean") return String(value);
	return dateToFieldString(value);
}

/**
 * Reassemble a note. The frontmatter block ALWAYS lands at byte 0 with exactly
 * one newline after it — never leading blank lines, whatever the input had.
 */
export function joinNote(frontmatter: string, body: string): string {
	const fm = frontmatter.trim();
	const b = body.replace(/^\s*\n/, "");
	if (!fm) return b;
	return `${fm}\n\n${b.replace(/^\n+/, "")}`;
}

/**
 * `text` in the line endings of the note it replaces: a note written with
 * CRLF throughout is written back with CRLF throughout, so a rewrite never
 * changes every line of it (a whole-note diff in a vault kept in git). A note
 * with LF, or with mixed endings, gets `text` as it is.
 */
export function inLineEndingsOf(original: string, text: string): string {
	const crlfOnly = original.includes("\r\n") && !/(^|[^\r])\n/.test(original);
	return crlfOnly ? text.replace(/\r?\n/g, "\r\n") : text;
}

/** `x_looks` -> `looks`. Only strips the namespace, never other content. */
export function stripExtensionPrefix(key: string): string {
	for (const ns of EXTENSION_NAMESPACES) {
		if (key.startsWith(ns)) return key.slice(ns.length);
	}
	return key;
}

export interface ParsedBody {
	/** field key -> section text, for headings matching a schema text field */
	fields: Record<string, string>;
	/**
	 * Headings that matched no schema text field, in document order, with their
	 * content and original heading text. NEVER discarded — the caller folds these
	 * back into the body field so no prose is ever lost (§R2 never-drop).
	 */
	unknown: Array<{ heading: string; text: string }>;
	/** Content appearing BEFORE the first `##` heading. Also never discarded. */
	preamble: string;
	/**
	 * A code fence that never closes and swallows a `###` heading, which was
	 * read as its text: the section it opened in (null: before the first
	 * heading), its line, 1-based in the body, and the first heading it
	 * swallows. A caller that sends values refuses the note (round C, 1): the
	 * values after it would be cut short. An open fence that swallows no
	 * heading is only its own section's text, and is not reported (the fix
	 * round, item 1).
	 */
	unclosedFence?: { heading: string | null; line: number; swallows: string };
	/**
	 * Headings that start two sections or more, read as one field key (two
	 * `### Description`, or `### Looks` and `### looks`), each as first typed, in
	 * document order. `fields` keeps only the last such section's text, so a
	 * caller that rebuilds the body or sends the field from them refuses the
	 * note rather than drop the earlier text. Absent when no heading repeats.
	 */
	repeated?: string[];
}

/**
 * A section's value from its raw text: everything after the heading line's own
 * line ending up to the next heading line. buildElementBody writes
 * `### Heading` EOL, EOL (the blank line), the value, EOL, and one more EOL
 * before the next heading (writeElement adds that last one after the final
 * section). Exactly that layout is stripped, so the value comes back byte for
 * byte: its own edge whitespace, CRLF and lone CR included (it used
 * to be trimmed and CRLF folded to LF).
 *
 * A value line that starts with `### `, and a fence line that never closes in
 * its value, are written escaped (`\### `, `\~~~`: escapeSectionValue) and
 * unescaped here, so neither starts a field or swallows one (round C, 1; the
 * fix round, item 1). A fence typed open in a note that swallows a later
 * heading is reported by parseElementBody, and Save, Upload World and the
 * folder export refuse the note rather than send it cut short.
 *
 * EOL is the heading line's own ending, so a note saved with CRLF throughout
 * by another editor strips CRLF layout the same way. An empty section is
 * nothing, one EOL or two.
 */
function sectionValue(raw: string, eol: string): string {
	if (raw === "" || raw === eol || raw === eol + eol) return "";
	let v = raw.startsWith(eol) ? raw.slice(eol.length) : raw;
	if (v.endsWith(eol + eol)) v = v.slice(0, -2 * eol.length);
	else if (v.endsWith(eol)) v = v.slice(0, -eol.length);
	return unescapeSectionValue(v);
}

/**
 * The text before a body's first `###` heading as a value: byte for byte,
 * less the blank line (or the line ending) that sets the heading apart; "" when
 * it is whitespace only (round C, 2: it used to be trimmed).
 */
function preambleValue(raw: string, eol: string): string {
	if (!raw.trim()) return "";
	if (raw.endsWith(eol + eol)) return raw.slice(0, -2 * eol.length);
	if (raw.endsWith(eol)) return raw.slice(0, -eol.length);
	return raw;
}

/**
 * Parse a note body into its `###` field sections.
 *
 * Only `###` (SECTION_HEADING, the level the plugin writes) starts a section;
 * `#`, `##`, `####` and deeper belong to the prose of whatever section they sit
 * in, so a user's own structure survives. A fenced code block is skipped so a
 * heading inside ``` never splits a section.
 *
 * Each section's text is its value exactly (sectionValue): the body is walked
 * by offsets with every line ending kept, never split and re-joined (row 16).
 */
export function parseElementBody(body: string, category: string): ParsedBody {
	const known = new Set(bodyTextFields(category));
	const fields: Record<string, string> = {};
	const unknown: Array<{ heading: string; text: string }> = [];

	let current: { heading: string; start: number; eol: string } | null = null;
	let preambleEnd = body.length;
	let sawHeading = false;
	// The open fence (Markdown's rule: fenceOpens, fenceCloses), where it
	// opened, and the first heading it swallowed.
	let fence: OpenFence | null = null;
	let fenceAt: { heading: string | null; line: number } | null = null;
	let swallows: string | null = null;
	let lineNo = 0;
	let firstHeadingEol = "\n";
	// Each section's field key, with the heading it was first typed as.
	const seen = new Map<string, string>();
	const repeated: string[] = [];

	const flush = (end: number) => {
		if (!current) return;
		const text = sectionValue(body.slice(current.start, end), current.eol);
		const key = headingToFieldKey(current.heading);
		const first = seen.get(key);
		if (first === undefined) seen.set(key, current.heading.trim());
		else if (!repeated.includes(first)) repeated.push(first);
		if (known.has(key)) {
			fields[key] = text;
		} else {
			unknown.push({ heading: current.heading, text });
		}
		current = null;
	};

	let pos = 0;
	for (;;) {
		const nl = body.indexOf("\n", pos);
		const next = nl < 0 ? body.length : nl + 1;
		let line = body.slice(pos, nl < 0 ? body.length : nl);
		const cr = line.endsWith("\r");
		if (cr) line = line.slice(0, -1);
		lineNo++;
		let m: RegExpExecArray | null = null;
		if (fence) {
			if (fenceCloses(line, fence)) fence = fenceAt = swallows = null;
			else if (swallows === null) swallows = SECTION_HEADING_LINE.exec(line)?.[1] ?? null;
		} else {
			fence = fenceOpens(line);
			if (fence) fenceAt = { heading: current ? (current as { heading: string }).heading : null, line: lineNo };
			// Only `###` is a section boundary (row 1): `#`, `##` and `####`+
			// are prose and stay inside the section they sit in.
			else m = SECTION_HEADING_LINE.exec(line);
		}
		if (m) {
			sawHeading = true;
			if (current) flush(pos);
			else {
				preambleEnd = pos;
				firstHeadingEol = cr ? "\r\n" : "\n";
			}
			current = { heading: m[1], start: next, eol: cr ? "\r\n" : "\n" };
		}
		if (nl < 0) break;
		pos = next;
	}
	flush(body.length);

	// A body with no field heading at all IS the body field's value (a hand-made
	// or 3.0/3.1 note): its bytes are kept, but for the file's final line ending
	// (a trim here once showed up as a strip on the server). Prose before a first heading is the description too (round C,
	// 2): its bytes are kept, but for the one blank line (or line ending)
	// before that heading, the layout's; a preamble of whitespace alone is
	// layout, not a value. Either is a value read from the note, so its
	// escaped lines lose one backslash, as a section's do (the fix round,
	// item 3: a `\###` line read two ways).
	const preamble = unescapeSectionValue(
		!sawHeading ? body.replace(/\r?\n$/, "") : preambleValue(body.slice(0, preambleEnd), firstHeadingEol)
	);
	const parsed: ParsedBody = fence && fenceAt && swallows !== null
		? { fields, unknown, preamble, unclosedFence: { ...fenceAt, swallows } }
		: { fields, unknown, preamble };
	if (repeated.length > 0) parsed.repeated = repeated;
	return parsed;
}

/**
 * What a command says of a note it leaves because a heading starts two of its
 * sections: which heading, that only one would be kept, and what to do.
 * `verb` is the command's own word ("not updated", "not saved"), `outcome`
 * what it left as it was ("Nothing was changed."; "" says nothing more, as a
 * summary of many notes does).
 */
export function repeatedHeadingMessage(name: string, headings: string[], verb: string, outcome = "Nothing was changed."): string {
	const shown = headings.map((h) => `"${h}"`).join(", ");
	const one = headings.length === 1;
	return `${name} ${verb}: ${one ? "the heading" : "the headings"} ${shown} ${one ? "is" : "are each"} there twice, and only one of the two sections would be kept. Keep one, then try again.${outcome ? ` ${outcome}` : ""}`;
}

/**
 * True when an unknown `###` heading reads as a custom TEXT field (`### Looks`
 * -> `x_looks`) rather than as prose structure: a clean token of at most three
 * words, no punctuation. readElement's rule, kept in one place so the hidden
 * stub (sync/hidden-on-server.ts) empties exactly the sections a save sends.
 */
export function readsAsCustomField(heading: string): boolean {
	const h = heading.trim();
	return /^[A-Za-z][A-Za-z0-9 _-]{0,40}$/.test(h) && h.split(/\s+/).length <= 3;
}

/** One stretch of a note body: the text before the first `###` heading (heading null), or one `###` section from its heading line to the next. */
export interface BodySpan {
	/** The section's heading text, or null for the text before the first heading. */
	heading: string | null;
	/** Offsets into the body: the heading line's start (or 0) up to the next heading line's start (or the end). */
	start: number;
	end: number;
	/** The heading line's own line ending ("\n" for the text before the first heading). */
	eol: string;
}

/**
 * The body cut at its `###` field headings by parseElementBody's own rule
 * (only `###` is a boundary; a heading inside a code fence is not), as byte
 * offsets, so a caller can keep any stretch byte for byte. The first span is
 * always the text before the first heading, possibly empty; a body with no
 * heading is that one span.
 */
export function bodySpans(body: string): BodySpan[] {
	const spans: BodySpan[] = [{ heading: null, start: 0, end: body.length, eol: "\n" }];
	let fence: OpenFence | null = null;
	let pos = 0;
	for (;;) {
		const nl = body.indexOf("\n", pos);
		const next = nl < 0 ? body.length : nl + 1;
		let line = body.slice(pos, nl < 0 ? body.length : nl);
		const cr = line.endsWith("\r");
		if (cr) line = line.slice(0, -1);
		if (fence) {
			if (fenceCloses(line, fence)) fence = null;
		} else {
			fence = fenceOpens(line);
			const m = fence ? null : SECTION_HEADING_LINE.exec(line);
			if (m) {
				spans[spans.length - 1].end = pos;
				spans.push({ heading: m[1], start: pos, end: body.length, eol: cr ? "\r\n" : "\n" });
			}
		}
		if (nl < 0) break;
		pos = next;
	}
	return spans;
}

/**
 * The spine profile's dependency list (schema-dist `profiles/spine.md`,
 * serial 61): "`x_spine_depends_on` | a list of element ids in this world,
 * set on the dependent only | a value that is not a list is not stated;
 * non-string entries are dropped; an empty list is stated (no dependencies),
 * unlike an empty address list; whether an id resolves is the world's audit,
 * never the reader's."
 *
 * The key rides in the frontmatter verbatim, as every extension key does
 * (apiDataToFrontmatter), so the graph draws nothing for it. A note whose
 * element carries it gains one generated section at Download, last in the
 * body: `### Depends on`, one `[[note]]` line per id.
 *
 * ★ The section is owned by its HEADING ALONE: a `###` section headed
 * "Depends on" (trimmed, any case) is the plugin's in every note, whether or
 * not its frontmatter still carries the list. Every reader drops it
 * (withoutDependsOn), so it is never read as a field and never sent, and
 * only the writer puts it there, from the key. Owning it by the key as well
 * leaked: a person who deleted the key from Properties and saved would have
 * sent the section as a custom field `x_depends_on`. So "Depends on" is no
 * custom field's heading (Manage Fields refuses it).
 *
 * ★ Nothing a person wrote is dropped without a word: lines of their own
 * under the heading are kept by the writer after the generated list, and a
 * save that finds them says the section is not sent (dependsOnOwnText,
 * dependsOnKeptMessage).
 */
export const DEPENDS_ON_KEY = "x_spine_depends_on";
export const DEPENDS_ON_HEADING = "Depends on";
/** The custom key a `### Depends on` section would read as, were it not the plugin's: never written as a section of its own. */
export const DEPENDS_ON_CUSTOM_KEY = "x_depends_on";

/** The list's ids as the profile reads them: null when the value is not a list; non-string entries dropped. */
export function dependsOnIds(value: unknown): string[] | null {
	if (!Array.isArray(value)) return null;
	return value.filter((v): v is string => typeof v === "string");
}

/**
 * The generated section for a list, in buildElementBody's layout: the
 * heading, a blank line, then one line per id in the list's order,
 * `- [[<note name>]]` when `resolve` names the id's note, else
 * `- (not in this vault: <id>)`, so a gap is seen, never dropped. When
 * `realName` gives the element's own name and it differs from the note's
 * (a name a file name cannot hold: `@onlyworlds/sdk` is the note
 * `@onlyworlds-sdk`), the line is `- [[<note name>|<real name>]]`: it points
 * at the note by its file name and shows the real name. A name the same as
 * its note's stays `- [[<name>]]`. "" when
 * the value is no list or holds no id (an empty list is stated by the
 * frontmatter, not by a heading) and `own` is empty. `own` is a person's
 * text from the note's last section (dependsOnOwnText), written after the
 * list and one blank line; with no list, the heading holds it alone.
 */
export function dependsOnSection(value: unknown, resolve: IdToName, own = "", realName?: IdToName): string {
	const ids = dependsOnIds(value) ?? [];
	const lines = ids.map((id) => {
		const name = resolve(id);
		// One line each, whatever the id holds: a line break in it could
		// otherwise open a heading of its own.
		return name ? `- ${dependsOnLink(name, realName?.(id) ?? null)}` : `- (not in this vault: ${id.replace(/[\r\n]+/g, " ")})`;
	});
	// What a person wrote under the heading is kept, after the generated list
	// and one blank line: never dropped, never sent (dependsOnOwnText).
	const parts = [lines.join("\n"), own].filter((p) => p);
	if (parts.length === 0) return "";
	return `${SECTION_HEADING} ${DEPENDS_ON_HEADING}\n\n${parts.join("\n\n")}\n`;
}

/**
 * One dependency's link: `[[note]]`, or `[[note|real name]]` when the
 * element's own name differs from its note's. A real name that would break
 * the line (a bracket or a line break in it) is not used as the alias: the
 * link is then the plain one, as it was.
 */
function dependsOnLink(noteName: string, real: string | null): string {
	if (real && real !== noteName && !/[[\]\r\n]/.test(real)) return `[[${noteName}|${real}]]`;
	return toWikilink(noteName);
}

/**
 * An extension key's value with its element ids as links (3.13.0), for the
 * WRITE side: a uuid `resolve` names becomes `[[note]]` (`[[note|real name]]`
 * where the element's own name differs from its note's, as a `### Depends on`
 * line), a list of uuids a list of links. The rule takes the whole value or
 * nothing: a value that is not a uuid, or a list with one entry that is not,
 * is returned as it came, so free text is never rewritten. A uuid `resolve`
 * does not name stays the bare id (never `[[Unknown]]`, never dropped). No
 * `resolve`: the value as it came.
 */
export function extensionLinksOut(value: unknown, resolve?: IdToName, realName?: IdToName): unknown {
	if (!resolve) return value;
	const one = (id: string): string => {
		const name = resolve(id);
		return name ? dependsOnLink(name, realName?.(id) ?? null) : id;
	};
	if (typeof value === "string") return UUID_RE.test(value) ? one(value) : value;
	if (Array.isArray(value) && value.length > 0 && value.every((v) => typeof v === "string" && UUID_RE.test(v))) {
		return value.map((v) => one(v as string));
	}
	return value;
}

/** What extensionLinksIn returns for a key the save leaves out. */
const LEFT_OUT: unique symbol = Symbol("left-out");

/**
 * The READ side of extensionLinksOut: an extension key whose whole value is
 * links and bare uuids, at least one a link, goes back as ids (a single
 * string for one link, a list for a list). Each `[[note]]` resolves against
 * notes of any type, as a generic link field does (no type is named).
 *
 * A link no element answers counts only beside an element id: when another
 * link in the value resolved, or a bare id stands in it, the value is a list
 * of ids with a gap, so the gap is reported (`unresolved`) and, on the upload
 * path, the whole key is left out, the server keeping its value rather than
 * a shortened list. When no link resolves and no id stands beside them, the
 * value is links to ordinary notes (`x_sources: "[[Reading notes]]"`) and
 * goes as it came, as before 3.13.0, with no report. A name matching notes
 * of more than one type is always reported (`ambiguous`) and leaves the key
 * out. Anything else (a link beside a word, free text, a note from before
 * 3.13.0 with bare ids, no resolver) goes as it came.
 */
function extensionLinksIn(value: unknown, opts: ReadLinkOptions): unknown {
	const resolve = opts.resolveNameToId;
	if (!resolve) return value;
	const whole: unknown[] | null = typeof value === "string" ? [value] : Array.isArray(value) && value.length > 0 ? value : null;
	if (!whole) return value;
	const isLink = (v: unknown) => wikilinkTarget(v) != null;
	if (!whole.every((v) => isLink(v) || (typeof v === "string" && UUID_RE.test(v)))) return value;
	if (!whole.some(isLink)) return value;
	const unresolved: string[] = [];
	const ambiguous: string[] = [];
	let elementIds = 0;
	const ids = whole.map((v) => {
		const target = wikilinkTarget(v);
		if (target == null) {
			elementIds++;
			return v; // a bare id, as it is
		}
		const id = resolve(target, "any");
		if (id === AMBIGUOUS_LINK) {
			ambiguous.push(target);
			return null;
		}
		if (!id) {
			unresolved.push(target);
			return null;
		}
		elementIds++;
		return id;
	});
	// Links to ordinary notes only: the value as it came, never left out.
	if (ambiguous.length === 0 && unresolved.length > 0 && elementIds === 0) return value;
	if (ambiguous.length > 0 || unresolved.length > 0) {
		opts.ambiguous?.push(...ambiguous);
		opts.unresolved?.push(...unresolved);
		return opts.omitFieldOnUnresolved ? LEFT_OUT : value;
	}
	return typeof value === "string" ? ids[0] : ids;
}

/** A line the writer puts in the section: `- [[…]]` (or `- [[note|name]]`) or `- (not in this vault: …)`. */
const DEPENDS_ON_GENERATED_LINE = /^- (?:\[\[[^\]\n]*\]\]|\(not in this vault: [^\n]*\))$/;

/**
 * What a person wrote inside a `### Depends on` section (as withoutDependsOn
 * takes it out): every line that is not the heading, not a generated line
 * and not one of the blank lines at its edges, in order; "" when the section
 * holds only what the writer puts there. The writer keeps this text under
 * the heading at the next pull, so a second pull finds the same text and
 * never doubles it; the save names the note, since the section is not sent.
 * A hand-typed `- [[Name]]` line reads as a generated one.
 */
export function dependsOnOwnText(section: string): string {
	const kept = section
		.split("\n")
		.map((l) => l.replace(/\r$/, ""))
		.filter((l) => {
			const heading = SECTION_HEADING_LINE.exec(l);
			if (heading && isDependsOnHeading(heading[1])) return false;
			return !DEPENDS_ON_GENERATED_LINE.test(l.trim());
		});
	while (kept.length && !kept[0].trim()) kept.shift();
	while (kept.length && !kept[kept.length - 1].trim()) kept.pop();
	return kept.join("\n");
}

/**
 * The Notice for a save that found a person's lines under `### Depends on`
 * (in the shape Manage Fields uses for the same heading): nothing of the
 * section is sent, and the lines stay in the note.
 */
export function dependsOnKeptMessage(noteName: string): string {
	return `"${DEPENDS_ON_HEADING}" is the section the plugin writes from a dependency list, so it is not sent. Your lines under it in "${noteName}" were kept in the note.`;
}

/** True when a `###` heading is the generated section's: "Depends on", trimmed, in any case. */
export function isDependsOnHeading(heading: string): boolean {
	return heading.trim().toLowerCase() === DEPENDS_ON_HEADING.toLowerCase();
}

/**
 * The body without its generated `### Depends on` section(s), every other
 * byte as it is, and the section text taken out (heading line to the next
 * heading, or the end); a body with none is returned whole with "" taken.
 * Whatever a person typed inside the section goes with it: the section is
 * recognised by its heading alone, never by what it holds or by the note's
 * frontmatter. That text is no field, but it is never lost: the writer keeps
 * it under the heading (dependsOnOwnText) and the save names the note.
 */
export function withoutDependsOn(body: string): { body: string; section: string } {
	let kept = "";
	let section = "";
	for (const span of bodySpans(body)) {
		const text = body.slice(span.start, span.end);
		if (span.heading !== null && isDependsOnHeading(span.heading)) section += text;
		else kept += text;
	}
	return section ? { body: kept, section } : { body, section: "" };
}

/**
 * `body` with `section` (a generated section, as taken out by
 * withoutDependsOn) put back last, one blank line before its heading. For
 * the commands that rebuild a body locally (Manage Fields, Update World
 * Format): they rebuild the fields and leave the section as it was.
 */
export function withDependsOn(body: string, section: string): string {
	if (!section) return body;
	if (!body.trim()) return section;
	const gap = body.endsWith("\n\n") ? "" : body.endsWith("\n") ? "\n" : "\n\n";
	return `${body}${gap}${section}`;
}

/**
 * The level a salvaged heading is written at in the description: `####`, one below the `###` sections, so in Obsidian's Outline it is a child of
 * Description and the sections after it stay top-level. At `##` it read as the parent of every later section (a real Outline, the pull of two
 * elements, 2026-12-02), and folding it hid them. Any level but `###` stays inside its section when read, so the text reads back as it was.
 */
export const SALVAGED_HEADING = "####";

/**
 * Turn a parsed body into the field values to upload.
 *
 * ★ Never-drop (R2): unknown sections and any preamble are appended to the body
 * field (description/story) with their headings intact, rather than discarded.
 * A user who renames `## Background` to `## Backstory` loses nothing — the prose
 * lands in description and is visible, instead of vanishing.
 */
export function bodyToFieldValues(
	body: string,
	category: string,
	/**
	 * Custom field keys the note is known to carry (`x_looks`). A section whose
	 * heading matches one of these becomes that field instead of being salvaged
	 * into description — this is what makes a user-added field a real field
	 * rather than stray prose. Callers that don't track custom fields can omit
	 * it and get the pure never-drop behaviour.
	 */
	knownCustomKeys: string[] = []
): Record<string, string> {
	const parsed = parseElementBody(body, category);
	const bodyField = bodyFieldForCategory(category);
	const out: Record<string, string> = { ...parsed.fields };
	const customByHeading = new Map(
		knownCustomKeys.map((k) => [headingToFieldKey(stripExtensionPrefix(k)), k])
	);

	const salvage: string[] = [];
	if (parsed.preamble) salvage.push(parsed.preamble);
	for (const u of parsed.unknown) {
		const customKey = customByHeading.get(headingToFieldKey(u.heading));
		if (customKey) {
			out[customKey] = u.text;
			continue;
		}
		salvage.push(u.text ? `${SALVAGED_HEADING} ${u.heading}\n\n${u.text}` : `${SALVAGED_HEADING} ${u.heading}`);
	}
	if (salvage.length) {
		// The body field's own value leads unaltered; salvage follows it (row 16).
		const existing = out[bodyField] ? [out[bodyField]] : [];
		out[bodyField] = [...existing, ...salvage].join("\n\n");
	}
	return out;
}

/**
 * Fields the SDK through 3.x (2.2.2, standard 00.30.00) declared that the API
 * does not have. keel 422s them ("Unknown field: relations", measured on the
 * wire 2026-10-10, hop 10), and a 422 on one field fails the whole save. The
 * 4.x FIELD_SCHEMA no longer carries `relation.relations` (SDK 4.0.1), so
 * nothing scaffolds it now; the list stays because notes written before 3.10
 * may still carry the key, and it must be neither sent nor adopted as
 * `x_relations`.
 */
export const API_DROPPED_FIELDS: Readonly<Record<string, readonly string[]>> = {
	relation: ["relations"],
};

/**
 * The generic link pair (Pin: `element_type` + `element_id`) keeps its wire
 * names on v2; only the v1 link suffixes (`location_id`, `abilities_ids`) are
 * stripped. keel 422s `element` ("Unknown field: element", measured 2026-10-10).
 */
export const GENERIC_PAIR_KEYS: ReadonlySet<string> = new Set(["element_type", "element_id"]);

const schemaCache = new Map<string, CategorySchema | null>();

export function getCategorySchema(category: string): CategorySchema | null {
	const cat = normalizeCategory(category);
	if (schemaCache.has(cat)) return schemaCache.get(cat)!;
	// An own key only: `constructor` or `__proto__` as a typed type is no category.
	const raw = hasOwn(FIELD_SCHEMA, cat) ? (FIELD_SCHEMA as Record<string, CategorySchema>)[cat] : null;
	const dropped = API_DROPPED_FIELDS[cat];
	let schema = raw;
	if (raw && dropped && dropped.length) {
		schema = Object.fromEntries(
			Object.entries(raw).filter(([key]) => !dropped.includes(key))
		) as CategorySchema;
	}
	schemaCache.set(cat, schema);
	return schema;
}

/** True when `a` and `b` are one edit apart: an insertion, deletion, substitution or swap of two neighbours. */
function oneEditApart(a: string, b: string): boolean {
	if (a === b || Math.abs(a.length - b.length) > 1) return false;
	if (a.length === b.length) {
		const diff: number[] = [];
		for (let i = 0; i < a.length && diff.length <= 2; i++) if (a[i] !== b[i]) diff.push(i);
		if (diff.length === 1) return true;
		return diff.length === 2 && diff[1] === diff[0] + 1 && a[diff[0]] === b[diff[1]] && a[diff[1]] === b[diff[0]];
	}
	const [s, l] = a.length < b.length ? [a, b] : [b, a];
	let i = 0;
	while (i < s.length && s[i] === l[i]) i++;
	return s.slice(i) === l.slice(i + 1);
}

/** True when one is the other's plural: `+s`, `+es`, or `y` to `ies`. */
function pluralSlip(a: string, b: string): boolean {
	const one = (x: string, y: string) => y === `${x}s` || y === `${x}es` || (x.endsWith("y") && y === `${x.slice(0, -1)}ies`);
	return one(a, b) || one(b, a);
}

/**
 * The link field of `category` a frontmatter key most likely meant, or null:
 * the same name in another case, one edit away, or a plural/singular slip
 * (`friend`, `freinds`, `Rivals` for `friends`, `rivals`). Such a key is not a
 * field, so it is sent as an `x_` field; the caller names the likely field and
 * corrects nothing (round C, 4).
 *
 * The notice exists for a link that would silently miss, so the candidates
 * are only the type's link fields, and a slip keeps the key's first letter
 * (`factions` is no slip for a Creature's `actions`).
 * Exactly one candidate is named; several or none, nothing (the fix round,
 * item 5).
 */
export function likelyLinkField(category: string, key: string): string | null {
	const schema = getCategorySchema(category);
	if (!schema) return null;
	const k = key.toLowerCase();
	const candidates: string[] = [];
	for (const [field, def] of Object.entries(schema)) {
		if (def.type !== "single_link" && def.type !== "multi_link") continue;
		if (k[0] !== field[0]) continue;
		if (k === field || oneEditApart(k, field) || pluralSlip(k, field)) candidates.push(field);
	}
	return candidates.length === 1 ? candidates[0] : null;
}

/** True when the API refuses this key for the category (see API_DROPPED_FIELDS). */
export function isApiDroppedField(category: string, key: string): boolean {
	return (API_DROPPED_FIELDS[normalizeCategory(category)] ?? []).includes(key);
}

/**
 * v2 wire keys: v1 link suffixes stripped (`location_id` -> `location`,
 * `abilities_ids` -> `abilities`), the generic pair kept, `world`/`world_id`
 * dropped (world identity is the API key). The transport's toV2Payload calls this.
 */
export function toV2WireKeys(element: Record<string, unknown>): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(element)) {
		if (key === "world" || key === "world_id") continue;
		// An extension key (x_, atlas_, shadow_) is no schema link field: `x_ship_id` stays `x_ship_id`, never `x_ship` (a second key).
		if (GENERIC_PAIR_KEYS.has(key) || isExtensionKey(key)) {
			out[key] = value;
		} else if (key.endsWith("_ids") || key.endsWith("_id")) {
			// A stripped suffix names a link field. `id` and `world` are no link field: `id_id` is a text
			// field somebody labelled so, and must never become the element's own id (counted before, sent after).
			const stripped = key.slice(0, key.endsWith("_ids") ? -4 : -3);
			if (stripped === "id" || stripped === "world") continue;
			out[stripped] = value;
		} else {
			out[key] = value;
		}
	}
	// The wire's last word on the pair: both halves or neither (keel refuses one alone, on a create too). A reader that lets one through
	// costs the note its other edits, so it goes here, whatever the reader missed.
	const wire = withEmptyPair(out);
	if ((wire.element_type !== undefined) !== (wire.element_id !== undefined)) { // JSON leaves an undefined value out: it is no half
		delete wire.element_type;
		delete wire.element_id;
	}
	return wire;
}

/**
 * A generic link whose target the note emptied is the empty pair, `("", null)`: a type beside no id is refused (keel answers 400:
 * both or neither), and the note's type section still names the old type. An empty string is no id (keel's UUID column refuses it).
 * Applied to a copy; the wire (toV2WireKeys) and the folder export both write the pair through it.
 */
export function withEmptyPair<T extends Record<string, unknown>>(fields: T): T {
	const out: Record<string, unknown> = { ...fields };
	if ("element_id" in out && (out.element_id === undefined || out.element_id === "")) out.element_id = null;
	if ("element_id" in out && out.element_id === null && typeof out.element_type === "string" && out.element_type !== "") out.element_type = "";
	return out as T;
}

/**
 * A generic link's pair (a Pin's `element_type` and `element_id`) leaves the reader whole or not at all: keel takes both or neither, and
 * one refused half fails the note's other edits with it (a 400, or a 422 for one half alone). The reader never guesses the type.
 *   - a target (`holdsTarget`: the note's property holds one, whether or not it resolved to an id) beside a type that names none of
 *     the 22 types (blank, missing, or not a type): both halves go, the world keeps its own pair, and `typeless` is true for the caller
 *     to say. A type is sent as keel takes it, lower case (the person may have written `Character`);
 *   - a lone half (the other was left out, an unresolved or ambiguous name, or the note has no such key): it goes too, since keel
 *     refuses it alone; a lone emptied target becomes the empty pair, which is what the note says;
 *   - a whole pair, an empty pair and a type beside an emptied target are left as they are (the wire writes the last as the empty pair).
 */
export function pairWhole(
	category: string,
	fields: Record<string, unknown>,
	holdsTarget = false
): { fields: Record<string, unknown>; typeless: boolean } {
	const schema = getCategorySchema(category);
	if (!schema || !schema.element_id || !schema.element_type) return { fields, typeless: false };
	const hasId = hasOwn(fields, "element_id");
	const hasType = hasOwn(fields, "element_type");
	if (!hasId && !hasType && !holdsTarget) return { fields, typeless: false };
	const id = fields.element_id;
	const type = fields.element_type;
	const setId = holdsTarget || (typeof id === "string" && id.trim() !== "");
	const setType = typeof type === "string" && getCategorySchema(type) !== null;
	if (setId && !setType) {
		const out = { ...fields };
		delete out.element_id;
		delete out.element_type;
		return { fields: out, typeless: true };
	}
	if (hasId === hasType) {
		// A whole pair: the type goes as keel takes it (`Character` is refused with a 422, `character` is not).
		if (setType && type !== normalizeCategory(type as string)) return { fields: { ...fields, element_type: normalizeCategory(type as string) }, typeless: false };
		return { fields, typeless: false };
	}
	const out = { ...fields };
	if (hasType) delete out.element_type;
	else out.element_type = ""; // a lone target that is empty: the empty pair
	return { fields: out, typeless: false };
}

/**
 * The pieces of a comma-joined link string: a comma inside `[[...]]` belongs to the link's name
 * (`[[Lindioi, the height of Gela]]` is one link), so only a comma outside a pair of double
 * brackets separates. A string with no `[[` splits at every comma, as the span era's id lists did.
 */
export function splitLinkString(v: string): string[] {
	const parts: string[] = [];
	let cur = "";
	let depth = 0;
	for (let i = 0; i < v.length; i++) {
		if (v.startsWith("[[", i)) { depth++; cur += "[["; i++; continue; }
		if (depth > 0 && v.startsWith("]]", i)) { depth--; cur += "]]"; i++; continue; }
		if (v[i] === "," && depth === 0) { parts.push(cur); cur = ""; continue; }
		cur += v[i];
	}
	parts.push(cur);
	return parts.map((s) => s.trim()).filter(Boolean);
}

/**
 * Normalize a link field value to its canonical frontmatter shape.
 * - single_link -> a single id string (or null)
 * - multi_link  -> an array of id strings (never a comma-joined string; R4)
 *
 * Accepts the messy inputs the span era produced: comma-joined strings,
 * stub objects {id,name}, arrays of either, already-clean values.
 */
export function normalizeLinkValue(
	value: unknown,
	kind: "single_link" | "multi_link"
): string | string[] | null {
	const toId = (v: unknown): string | null => {
		if (v == null) return null;
		if (typeof v === "string") {
			const t = v.trim();
			return t.length ? t : null;
		}
		if (typeof v === "object" && v !== null && "id" in (v as Record<string, unknown>)) {
			const id = (v as Record<string, unknown>).id;
			return typeof id === "string" && id.trim().length ? id.trim() : null;
		}
		return null;
	};

	const flatten = (v: unknown): string[] => {
		if (v == null) return [];
		if (Array.isArray(v)) return v.flatMap(flatten);
		if (typeof v === "string" && v.includes(",")) {
			return splitLinkString(v);
		}
		const id = toId(v);
		return id ? [id] : [];
	};

	if (kind === "single_link") {
		const ids = flatten(value);
		return ids.length ? ids[0] : null;
	}
	// multi_link
	return flatten(value);
}

/**
 * Split a raw frontmatter object into the fields that belong in an outbound
 * API payload, preserving extension-namespaced keys verbatim (R3).
 *
 * - Known schema fields: kept, with link fields normalized to id shape.
 * - Extension keys (atlas_/shadow_/x_): kept verbatim, except a whole value
 *   of links to elements, which goes back as ids (extensionLinksIn).
 * - `id` and Obsidian-native meta keys: dropped (id travels in the URL path).
 *   `world`, `world_id` and `position` are the person's own properties and
 *   cross in `x_properties` like any other.
 * - Unknown non-extension keys: dropped (they are not API fields and would
 *   422 the write) — but only for KNOWN categories; unknown categories keep
 *   everything and let the API arbitrate.
 *
 * The body-derived field (description/story) is NOT injected here — the caller
 * owns the body and layers it on top.
 */
/**
 * Options for reading link fields that may carry `[[Name]]` wikilinks (R1).
 *
 * `resolveNameToId` turns a resolved wikilink Name into an element id (path-aware
 * disambiguation is the caller's job — it hands us the winning Name). When
 * absent, wikilink values cannot be resolved and are treated as unresolvable
 * (reported, not guessed) — but raw-uuid link values always pass through, so a
 * vault-less unit test still round-trips id-shaped notes.
 *
 * `unresolved` (optional) collects `[[Name]]` targets that resolved to no id, so
 * the caller can surface the loss (never silently drop a link).
 */
export interface ReadLinkOptions {
	resolveNameToId?: NameToId;
	unresolved?: string[];
	/**
	 * When true, a link field with ANY unresolvable `[[Name]]` is OMITTED from
	 * the output entirely (not shortened). This matches the span-format upload
	 * guard: a full-field PATCH built from a REDUCED id list would silently strip
	 * the server's copy of the dropped link (the "2.3.0 smoke test class"). Set
	 * on the upload/read path; leave off where a partial list is acceptable.
	 */
	omitFieldOnUnresolved?: boolean;
	/**
	 * Collects frontmatter keys adopted as custom fields — a key that is neither
	 * a schema field nor already namespaced gets `x_` prepended so it survives
	 * the upload (the API rejects unknown bare keys outright). Each entry is
	 * `{ from: "mood", to: "x_mood" }`. The caller uses this to rewrite the key
	 * in the note and tell the user what was kept.
	 */
	adopted?: Array<{ from: string; to: string }>;
	/**
	 * Collects `[[Name]]` targets in a generic-target link field (target `any`)
	 * that matched notes of more than one type. Each is left out of the payload
	 * (its field omitted on the upload path) and the caller names it to the user.
	 */
	ambiguous?: string[];
	/**
	 * The type a generic-target link field (target `any`) names, from the note's
	 * own `element_type` (a Pin). When set, that field resolves against notes of
	 * this type only, like any typed link field; absent or empty, the generic
	 * rule applies (ambiguous -> left out and named).
	 */
	genericTargetType?: string;
	/**
	 * Collects the names a note holds twice: as a property of the person's own
	 * and inside a `x_properties` group it also carries. Such a note is refused
	 * by name, never sent with one of the two chosen for the person (the
	 * Markdown profile, sentence 4).
	 */
	ownConflicts?: string[];
}

/**
 * Resolve one link value to an id, tolerating both shapes (R1):
 *   - `[[Name]]` / `[[Name|Alias]]` -> resolved id (or null + reported unresolved)
 *   - a bare id string (uuid or otherwise) -> itself (dangling/unmigrated tolerance)
 *
 * `fieldTarget` is the link field's schema target type (`location`, or `any`
 * for a generic field); the resolver matches the name against notes of that
 * type only, so a Location and a Collective sharing a name never cross.
 */
function linkValueToId(value: unknown, opts: ReadLinkOptions, fieldTarget?: string): string | null {
	const target = wikilinkTarget(value);
	if (target != null) {
		const id = opts.resolveNameToId?.(target, fieldTarget) ?? null;
		if (id === AMBIGUOUS_LINK) {
			opts.ambiguous?.push(target);
			return null;
		}
		if (!id) {
			opts.unresolved?.push(target);
			return null;
		}
		return id;
	}
	// Not a wikilink — a raw id string (or empty). Keep as-is.
	if (typeof value === "string") {
		const t = value.trim();
		return t.length ? t : null;
	}
	return null;
}

/**
 * True when a link field's value holds something no link can be: a number, a
 * boolean, an object without a string `id`, at any depth of a list. Empty
 * values (null, "", whitespace, []) and strings (a wikilink or an id) are link
 * values; a stub object `{id}` is one too (normalizeLinkValue reads it).
 */
export function holdsNonLinkValue(value: unknown): boolean {
	if (value == null || typeof value === "string") return false;
	if (Array.isArray(value)) return value.some(holdsNonLinkValue);
	if (typeof value === "object") return typeof (value as Record<string, unknown>).id !== "string";
	return true;
}

/**
 * `[["Name"]]`: what YAML makes of an unquoted `[[Name]]` (a list holding a list holding the name). A name YAML reads as another
 * type is the same shape: `[[1066]]` (a number), `[[true]]`, `[[2024-01-01]]` (a date) and `[[Null]]` or `[[~]]` (null) are notes
 * named so. They read as the text they were typed as where that is recoverable; a null reads as `[[null]]`, which finds a note called
 * null and else is named as a link no note answers (the field is left out), never "no link", which would clear the world's link.
 */
function unquotedWikilink(value: unknown): string | null {
	if (!(Array.isArray(value) && value.length === 1 && Array.isArray(value[0]) && value[0].length === 1)) return null;
	const inner = value[0][0];
	if (typeof inner === "string") return `[[${inner}]]`;
	if (typeof inner === "number" || typeof inner === "boolean") return `[[${String(inner)}]]`;
	if (inner === null) return "[[null]]";
	if (inner instanceof Date && !Number.isNaN(inner.getTime())) return `[[${String(dateToFieldString(inner))}]]`;
	return null;
}

/**
 * A link property the person typed without quotes (`location: [[Ana]]`, or `- [[Ana]]` in a list) is read by YAML as nested lists and
 * went to the server as the bare name. It reads as the link it is. Anything else (a pair of numbers, a list of names) is left as it was.
 */
export function withUnquotedWikilinks(value: unknown): unknown {
	const whole = unquotedWikilink(value);
	if (whole !== null) return whole;
	return Array.isArray(value) ? value.map((e) => unquotedWikilink(e) ?? e) : value;
}

/**
 * A list of your own (an `x_` key) that already holds links (`"[[Ana]]"` or an id) with entries typed without quotes beside them: those
 * entries read as the links they are. Any other value is returned as it is, whole: a lone `[["Ana"]]`, or a list of names, may be a
 * value a tool holds. Only a text name is taken, never a number, a date or a null.
 */
function withUnquotedLinkEntries(value: unknown): unknown {
	if (!Array.isArray(value)) return value;
	const typedName = (e: unknown): string | null =>
		Array.isArray(e) && e.length === 1 && Array.isArray(e[0]) && e[0].length === 1 && typeof e[0][0] === "string" ? `[[${e[0][0]}]]` : null;
	if (!value.some((e) => wikilinkTarget(e) != null || (typeof e === "string" && UUID_RE.test(e)))) return value;
	return value.map((e) => typedName(e) ?? e);
}

/**
 * The entries of a link property as the text each holds, an unquoted `[[Name]]` read as the link it is (withUnquotedWikilinks). The Link
 * elements picker reads the field's current links through this, so a link typed without quotes is pre-checked and kept, never dropped
 * when another is added (the picker writes the whole field back).
 */
export function linkEntries(raw: unknown): string[] {
	const read = withUnquotedWikilinks(raw);
	const values = Array.isArray(read) ? read : read == null || read === "" ? [] : [read];
	return values.filter((v): v is string => typeof v === "string" && v.trim() !== "");
}

export function frontmatterToPayloadFields(
	frontmatter: Record<string, unknown>,
	category: string,
	opts: ReadLinkOptions = {}
): Record<string, unknown> {
	const schema = getCategorySchema(category);
	const out: Record<string, unknown> = {};
	const bodyField = bodyFieldForCategory(category);
	const fmType = frontmatter.element_type;
	const genericType =
		opts.genericTargetType?.trim() ||
		(typeof fmType === "string" && fmType.trim() ? fmType.trim() : undefined);
	/** A link field's resolution target: `any` narrowed by element_type when the note carries one. */
	const targetOf = (field: SchemaField): string | undefined =>
		field.target === "any" && genericType ? normalizeCategory(genericType) : field.target;
	/** The person's own properties: every key the schema does not know, under its own name. */
	const own: Record<string, unknown> = {};

	for (const [key, rawValue] of Object.entries(frontmatter)) {
		let value = rawValue;
		if (NON_PAYLOAD_KEYS.has(key)) continue;
		if (key === HIDDEN_KEY && (isHiddenMarkValue(value) || value === null || value === undefined)) continue; // the hidden mark, or the key with no value (`hidden:`): never sent
		if (key === bodyField) continue; // body owns this field; skip the fm copy
		if (isApiDroppedField(category, key)) continue; // a scaffold the API refuses: never sent, never adopted
		// A Date here was a string in the note that YAML read as a timestamp
		// (plain `2024-01-01`): it goes back as that string (row 3).
		if (isExtensionKey(key)) {
			// Verbatim, except links to elements, which go back as their ids
			// (3.13.0, extensionLinksIn); a key one of them failed is left out.
			// A link typed without quotes beside links in a list of your own (`- [[Vee]]` under `- "[[Ana]]"`, YAML: a list of a list) is read
			// as the link it is; where it resolves to no element the value goes as written, never as the text of the link. A lone `[["Ana"]]`
			// is left alone: it is also the shape the pull writes for a value a tool holds, and reading it as a link would rewrite that value.
			const typed = dateToFieldString(value);
			const asLink = withUnquotedLinkEntries(typed);
			let v = extensionLinksIn(asLink, opts);
			if (asLink !== typed && v === asLink) v = typed;
			if (v !== LEFT_OUT) out[key] = v;
			continue;
		}
		if (!schema) {
			out[key] = dateToFieldString(value); // unknown category — pass through, API arbitrates
			continue;
		}
		const field = hasOwn(schema, key) ? schema[key] : undefined;
		if (!field) {
			// A key that is neither a schema field nor already namespaced. The API
			// REJECTS these outright ("Unknown field: x") — so historically we
			// dropped them here, silently, and the user's data never left the vault.
			//
			// Instead it is the person's own property (the Markdown profile,
			// sentence 4): it stays in the note under its own name and crosses
			// inside ONE key, `x_properties`, each entry under its own name. No
			// `x_<name>` copy: a person's `home` never lands on a tool's
			// `x_home`. The value rides verbatim (the API accepts any JSON type
			// in an x_ field — probed 2026-08-22). Reported via opts.adopted so
			// the caller can say what it sent and where.
			// A `type` that only repeats the note's own type (its place says the
			// same) is no property of the person's: it does not cross.
			if (key === "type" && typeof value === "string" && normalizeCategory(value) === normalizeCategory(category)) continue;
			setOwn(own, key, dateToFieldString(value));
			opts.adopted?.push({ from: key, to: OWN_PROPERTIES_KEY });
			continue;
		}
		if (field.type === "single_link" || field.type === "multi_link") value = withUnquotedWikilinks(value);
		// A value that is no link at all (another plugin's `location: [12.3,
		// 45.6]`, a number, an object with no id) is LEFT OUT, never read as
		// "no link": sent as null or [] it cleared the element's real link on
		// the server. An empty value still
		// clears, as before.
		if ((field.type === "single_link" || field.type === "multi_link") && holdsNonLinkValue(value)) continue;
		if (field.type === "single_link") {
			// Normalize first (collapses stub objects / arrays / empties to a single
			// value), then resolve the wikilink-or-id to a bare id.
			const norm = normalizeLinkValue(value, "single_link");
			if (norm == null) { out[key] = null; continue; }
			const id = linkValueToId(norm, opts, targetOf(field));
			// A non-null input that resolved to null is unresolved. On the upload
			// path, OMIT the field rather than write null — a null single-link on a
			// full-field PATCH would clear the server's value.
			if (id == null && opts.omitFieldOnUnresolved) continue;
			out[key] = id;
		} else if (field.type === "multi_link") {
			const arr = normalizeLinkValue(value, "multi_link") as string[];
			const ids = arr
				.map((v) => linkValueToId(v, opts, targetOf(field)))
				.filter((v): v is string => v != null);
			// If any input entry didn't resolve, the list is SHORTENED — and a
			// full-field PATCH from a shortened list strips server links. Omit the
			// whole field instead so the server value wins (matches the span guard).
			if (ids.length < arr.length && opts.omitFieldOnUnresolved) continue;
			out[key] = ids;
		} else {
			out[key] = field.type === "text" ? textFieldString(value) : value;
		}
	}
	// The group goes whole. A note that also holds a key `x_properties` of its
	// own (a group written by hand) is read as part of it: the entries typed
	// as properties win over the same name inside it.
	if (Object.keys(own).length > 0) {
		const held = out[OWN_PROPERTIES_KEY];
		const heldGroup = isPlainRecord(held) ? held : {};
		for (const name of Object.keys(own)) if (hasOwn(heldGroup, name)) opts.ownConflicts?.push(name);
		out[OWN_PROPERTIES_KEY] = { ...heldGroup, ...own };
	}
	return out;
}

/**
 * Options for building frontmatter (R1 readability).
 *
 * `resolveIdToName` renders link ids as `[[Name]]` wikilinks (raw id kept when
 * the id has no local note — dangling/cross-world links are never lost). When
 * absent, link fields stay raw ids (today's behavior) so vault-less unit tests
 * still pass.
 */
export interface WriteFrontmatterOptions {
	resolveIdToName?: IdToName;
	/**
	 * Id -> what a link in a TYPED link field names the note by: its file name or, where that would open another element's
	 * note, its path (linkTargets in same-name-links.ts). Only a field of the schema whose target is one type asks it; a tool's
	 * key, a Pin's `element_id` and the `### Depends on` lines hold the bare name, by resolveIdToName. Absent, or null for an id: resolveIdToName.
	 */
	resolveIdToFieldLink?: IdToName;
	/** Keys the written note will hold besides the element's own: the note's front matter keys, which the writer may keep (writesAsSection's siblings). */
	siblingKeys?: string[];
	/**
	 * Id -> the element's own name: an extension key's link shows it as
	 * `[[note|name]]` where it differs from the note's name (extensionLinksOut).
	 */
	resolveIdToRealName?: IdToName;
	/**
	 * Emit EVERY frontmatter field of the category, empty ones included, instead
	 * of only those with values (the R3 empty-omit rule). Set when creating a new
	 * element: the empty properties are the scaffold that makes the fields
	 * discoverable at all. Live-verified 2026-08-22 that Obsidian keeps empty
	 * frontmatter keys across an open/edit/close cycle, so the scaffold sticks.
	 *
	 * Downloads leave this off — a downloaded note shows what the element has.
	 */
	scaffoldEmptyFields?: boolean;
}

/**
 * True when a name can be a bare YAML key and read back as the same name: letters,
 * digits, `_`, spaces and `-` inside it, and not a word YAML reads as a number, a boolean
 * or null. Any other name is double-quoted when written (`yamlKey`).
 */
export function isPlainKeyName(name: string): boolean {
	if (!/^[\p{L}\p{N}_](?:[\p{L}\p{N}_ \-/().']*[\p{L}\p{N}_)'])?$/u.test(name)) return false;
	return !/^[0-9._-]+$/.test(name) && !/^(true|false|null|yes|no|on|off|y|n)$/i.test(name);
}

/** True when a person's own property of this name cannot be a property of the note: the profile writes that key itself. */
function ownNameIsTaken(
	name: string,
	schema: Record<string, SchemaField> | null | undefined,
	bodyField: string,
	content: Record<string, unknown>
): boolean {
	return (
		name === "id" || name === "name" || name === bodyField || name.length > 1024 ||
		NON_PAYLOAD_KEYS.has(name) || isServerField(name) || isExtensionKey(name) ||
		(schema ? hasOwn(schema, name) : false) || hasOwn(content, name)
	);
}

/**
 * Build the frontmatter object to persist for an element, given API data.
 *
 * Layout (R2/R4): `name` first, then real content fields in schema order, then
 * `image_url`, then `id` LAST — Obsidian renders Properties in object-key order,
 * so machine fields sink to the bottom and the readable fields lead. `name` and
 * `id` are always present.
 *
 * Link fields (R1): rendered as `[[Name]]` wikilinks when a resolver is given
 * (single_link -> one string, multi_link -> array of strings), else raw ids.
 *
 * Empty omit (R3): a field whose value is null / "" / [] is dropped — a note
 * carries only fields that have values. NEVER dropped: `id`, `name`, and
 * extension keys (atlas_/shadow_/x_ round-trip verbatim even when empty).
 *
 * The server's keys (SERVER_FIELDS) follow everything else, each one
 * the server set, under its wire name (3.10); a null one is left out, by R3.
 * The hidden mark (HIDDEN_KEY) sits just above them, only when it is true,
 * and the trim mark (SERVED_TRIMMED_KEY) between the two, only when served,
 * then the seal (LEFT_OUT_SEAL_KEY), only when served.
 *
 * The body-derived field (description/story) is excluded — it lives in the body.
 */
export function apiDataToFrontmatter(
	data: Record<string, unknown>,
	category: string,
	elementId: string,
	opts: WriteFrontmatterOptions = {}
): Record<string, unknown> {
	const schema = getCategorySchema(category);
	const bodyField = bodyFieldForCategory(category);
	const resolve = opts.resolveIdToName;
	const fieldLink = opts.resolveIdToFieldLink;
	const linkIn = (field: SchemaField, id: string): string => {
		const at = fieldLink && isTypedLinkField(field) ? fieldLink(id) : null;
		return at === null ? renderLinkId(id, resolve) : toFieldLink(at);
	};

	// Collect content fields first, then assemble in R4 order at the end.
	const content: Record<string, unknown> = {};
	// The server's own keys, as served (3.10). A null is left out, as every
	// other empty field is (R3): `created_by` and `changed_by` are null for
	// the world's owner, `changed_client` until a client names itself.
	const server = serverFieldsFrom(data);
	let imageUrl: unknown = undefined;
	let ownGroup: Record<string, unknown> | null = null;

	for (const [key, value] of Object.entries(data)) {
		if (key === "id" || key === "name") continue;
		if (key === bodyField) continue; // description/story goes to the body
		if (key === "world" || key === "world_id") continue;
		// A group the world has cleared reads back as null: no key in the note, and none kept from before.
		if (key === OWN_PROPERTIES_KEY && value == null) continue;
		if (key === OWN_PROPERTIES_KEY && isPlainRecord(value)) {
			ownGroup = value; // expanded below, once the content's own keys are known
			continue;
		}
		// A string `x_` key whose section reads back as itself is the section's alone (writesAsSection): never written twice.
		if (key === SERVED_TRIMMED_KEY) continue; // the trim mark: written below, beside the hidden mark
		if (key === LEFT_OUT_SEAL_KEY) continue; // the seal: written below, with the values it came with
		if (writesAsSection(key, value, category, [...Object.keys(data), ...(opts.siblingKeys ?? [])])) continue;
		if (isExtensionKey(key)) {
			// An extension key that holds null says what the key left out says: unset (the standard's ruling `extension-null-is-unset`, folder format 0.3.31, serial 158). A reader
			// reads the two alike, so the note gets no line for it. A line a PERSON emptied by hand (`x_mood:`) is another act and still reads as a clear.
			if (value === null) continue;
			// Verbatim, kept even when empty (R3 exception); a whole value of
			// element ids is written as links (3.13.0, extensionLinksOut).
			content[key] = extensionLinksOut(value, resolve, opts.resolveIdToRealName);
			continue;
		}
		if (isServerField(key)) continue; // collected above, by serverFieldsFrom
		if (!schema) {
			// Unknown category — pass through, but still apply the empty-omit rule.
			if (!isEmptyFieldValue(value)) content[key] = value;
			continue;
		}
		const field = hasOwn(schema, key) ? schema[key] : undefined;
		if (!field) {
			// Not a known field and not an extension key. Drop from frontmatter to
			// keep notes clean — the API would not have returned it anyway.
			continue;
		}
		// v3.2: TEXT fields live in the BODY as `## Heading` sections, never in
		// frontmatter — except the base identity keys, which §2 keeps up top.
		if (field.type === "text" && !BASE_FRONTMATTER_KEYS.has(key)) continue;
		let out: unknown;
		if (field.type === "single_link") {
			const norm = normalizeLinkValue(value, "single_link");
			out = typeof norm === "string" ? linkIn(field, norm) : null;
		} else if (field.type === "multi_link") {
			const arr = normalizeLinkValue(value, "multi_link") as string[];
			out = arr.map((id) => linkIn(field, id));
		} else {
			out = value;
		}
		if (isEmptyFieldValue(out)) continue; // R3 omit — but id/name/ext handled above
		if (key === "image_url") {
			imageUrl = out;
		} else {
			content[key] = out;
		}
	}

	// A person's own properties: each entry of the group becomes a property of
	// that name, never an `x_` copy and never a body section. An entry named
	// like a key the profile writes on this note (id, name, a field of the
	// type, a server key, a tool's or an `x_` key) is not written: it is
	// kept in the note's own `x_properties`, so the next save sends the whole
	// group back and the entry is not lost.
	if (ownGroup) {
		const kept: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(ownGroup)) {
			// A name the reader leaves out (a `type` that repeats the note's own type, a field the API refuses) stays in the group: written as a
			// property it would be gone at the next save, and the group with it.
			const repeatsType = k === "type" && typeof v === "string" && normalizeCategory(v) === normalizeCategory(category);
			// An entry named `hidden` that would read as the mark (a boolean), or whose place the mark takes (a hidden element), stays in the group.
			// A null one counts too: the reader leaves a bare `hidden:` out, so written as a property it would be gone at the next save.
			const markTaken = k === HIDDEN_KEY && (isHiddenMarkValue(v) || v === null || data[HIDDEN_KEY] === true);
			if (repeatsType || markTaken || isApiDroppedField(category, k) || ownNameIsTaken(k, schema, bodyField, content)) setOwn(kept, k, v);
			else setOwn(content, k, v);
		}
		if (Object.keys(kept).length > 0) content[OWN_PROPERTIES_KEY] = kept;
	}

	// Scaffold mode: seed every non-text field of the category so a new element
	// shows its whole shape. Runs BEFORE assembly so ordering still applies.
	if (opts.scaffoldEmptyFields && schema) {
		for (const [key, def] of Object.entries(schema)) {
			if (key === "name" || key === "id" || key === bodyField) continue;
			if (def.type === "text" && !BASE_FRONTMATTER_KEYS.has(key)) continue; // body owns it
			if (key === "image_url") {
				if (imageUrl === undefined) imageUrl = "";
				continue;
			}
			if (key in content) continue; // a real value already won
			content[key] = def.type === "multi_link" ? [] : def.type === "integer" ? null : "";
		}
	}

	// v3.2 assembly (§2 ordering ruling): BASE first (name, id, supertype,
	// subtype, image_url), then NUMBER fields, then LINK fields — each in schema
	// order. Numbers before links because numbers are one-line scalars that stay
	// compact while link lists grow, so the identity block stays readable at the
	// top of the Properties panel. Obsidian renders properties in key order, so
	// this assembly IS the panel layout.
	const fm: Record<string, unknown> = {};
	fm.name = typeof data.name === "string" ? data.name : "";
	fm.id = elementId;
	for (const k of ["supertype", "subtype"]) {
		if (k in content) fm[k] = content[k];
	}
	if (imageUrl !== undefined) fm.image_url = imageUrl;

	const schemaForOrder = schema ?? {};
	const rank = (key: string): number => {
		const t = schemaForOrder[key]?.type;
		if (t === "integer") return 0;
		if (t === "single_link" || t === "multi_link") return 1;
		return 2; // extension keys and anything unschema'd trail the known fields
	};
	const remaining = Object.keys(content).filter((k) => k !== "supertype" && k !== "subtype");
	// Stable sort: within a rank, schema order (= insertion order of `content`).
	remaining
		.map((k, i) => ({ k, i, r: rank(k) }))
		.sort((a, b) => a.r - b.r || a.i - b.i)
		.forEach(({ k }) => {
			setOwn(fm, k, content[k]);
		});
	// The hidden mark, only when the element carries it, just above the server's keys.
	if (data[HIDDEN_KEY] === true) fm[HIDDEN_KEY] = true;
	// The trim mark, as served, when the element carries one: between the hidden mark and the server's keys.
	if (hasOwn(data, SERVED_TRIMMED_KEY) && data[SERVED_TRIMMED_KEY] != null) fm[SERVED_TRIMMED_KEY] = data[SERVED_TRIMMED_KEY];
	// The seal, byte for byte, when the body carries one: in the same block as the values it came with.
	const seal = leftOutSealOf(data[LEFT_OUT_SEAL_KEY]);
	if (seal !== undefined) fm[LEFT_OUT_SEAL_KEY] = seal;
	// The server's keys last, in SERVER_FIELDS order: machine fields the
	// person reads least, and never edits (a save sends none of them).
	for (const k of SERVER_FIELDS) {
		if (k in server) fm[k] = server[k];
	}
	return fm;
}

/**
 * Extract requested scalar keys from a raw `---` YAML frontmatter block WITHOUT
 * any YAML library — a dependency-free line scan. Used by the download resolver's
 * disk-scan fallback, which must NOT depend on Obsidian's metadataCache (its
 * cold-cache staleness mid-bulk-write is the S9 bug this fixes).
 *
 * Only top-level `key: value` scalar lines are read; a single layer of matching
 * surrounding quotes is stripped and its escapes read back (the serializer
 * quotes values with YAML-special chars, e.g. a name containing ': ' or ' #'). Nested/list/multiline values are ignored. Returns
 * only the keys in `keys` that were found with a non-empty value.
 */
export function parseRawFrontmatterScalars(
	content: string,
	keys: readonly string[]
): Record<string, string> {
	const out: Record<string, string> = {};
	if (!content.startsWith("---")) return out;
	const close = frontmatterClose(content);
	if (!close) return out;
	const block = content.slice(3, close.end);
	const wanted = new Set(keys);
	for (const line of block.split(/\r?\n/)) {
		const m = /^([A-Za-z0-9_]+):\s*(.*)$/.exec(line);
		if (!m || !wanted.has(m[1])) continue;
		let val = m[2].trim();
		if (val.startsWith('"') && val.endsWith('"') && val.length >= 2) {
			// The escapes yamlDoubleQuoted writes, read back (row 3).
			val = val.slice(1, -1).replace(/\\(x[0-9a-fA-F]{2}|.)/g, (_, e: string) => {
				if (e.length === 3) return String.fromCharCode(parseInt(e.slice(1), 16));
				return e === "n" ? "\n" : e === "r" ? "\r" : e === "t" ? "\t" : e === "0" ? "\0" : e;
			});
		} else if (val.startsWith("'") && val.endsWith("'") && val.length >= 2) {
			val = val.slice(1, -1).replace(/''/g, "'");
		}
		if (val) out[m[1]] = val;
	}
	return out;
}

/** The payload carries a group with at least one entry: the world's copy of it is what the note shows. */
export function holdsGroup(payload: Record<string, unknown>): boolean {
	const group = payload[OWN_PROPERTIES_KEY];
	return isPlainRecord(group) && Object.keys(group).length > 0;
}

/**
 * A note with no own property and no kept entry has no `x_properties` in its payload, and the world's element may still hold the
 * group it held when the note was pulled or last saved: a save then clears it (`null`, which the element route reads back as null).
 * Only a note saved under an If-Match (its change_seq is known) and marked as holding the world's group (`heldKey`): the element has not
 * moved since the note last showed what the world holds, so a missing group is the person's deletion and never a group the note did not know.
 */
export function withGroupCleared(payload: Record<string, unknown>, guarded: boolean): Record<string, unknown> {
	if (!guarded || hasOwn(payload, OWN_PROPERTIES_KEY)) return payload;
	return { ...payload, [OWN_PROPERTIES_KEY]: null };
}

/**
 * Read-before-PATCH diff (R7). Given the local payload we intend to write and
 * the current server element, return only the fields whose value actually
 * differs — so a save touches exactly what changed and leaves server-only
 * fields (including extension namespaces the note may not carry) untouched.
 *
 * `server` is the v2 element body (bare link ids, extension fields present).
 * A list is compared place by place: its order is part of its value. `name` is always
 * included when present in local (cheap, and it's the human-visible field).
 */
export function diffPayload(
	local: Record<string, unknown>,
	server: Record<string, unknown>
): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(local)) {
		if (!valuesEqual(value, server[key])) {
			out[key] = value;
		}
	}
	// A generic link's pair travels whole: the server refuses one half alone
	// ("element_type and element_id must be set together", measured 2026-11-25
	// on a Pin pointed at another Character), so a changed half brings the other.
	for (const key of GENERIC_PAIR_KEYS) {
		if (key in out) {
			for (const mate of GENERIC_PAIR_KEYS) {
				if (mate !== key && mate in local) out[mate] = local[mate];
			}
		}
	}
	return out;
}

/** JSON with every object's keys sorted: a group read back from the server may list its entries in another order. */
function canonicalJson(value: unknown): string {
	return JSON.stringify(value, (_k, v) =>
		v && typeof v === "object" && !Array.isArray(v)
			? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)))
			: v
	);
}

function valuesEqual(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	if (a == null && b == null) return true;
	if (Array.isArray(a) && Array.isArray(b)) {
		if (a.length !== b.length) return false;
		// A list's order is part of its value (the standard's ruling, serial 161): the same ids in another order are another value.
		return a.every((x, i) => JSON.stringify(x) === JSON.stringify(b[i]));
	}
	if (typeof a === "object" && typeof b === "object" && a && b) {
		return canonicalJson(a) === canonicalJson(b);
	}
	return false;
}

// ---------------------------------------------------------------------------
// Legacy span-format parsing (read tolerance + migration source, R1/R2).
//
// The span format encodes each field as a markdown list line:
//   - <span class="text-field"       data-tooltip="Text">Name</span>: value
//   - <span class="integer"          data-tooltip="Number">Height</span>: 3
//   - <span class="link-field"       data-tooltip="Single Location">Location</span>: [[Home]]
//   - <span class="multi-link-field" data-tooltip="Multi Trait">Traits</span>: [[Brave]], [[Bold]]
//
// Field type comes from the tooltip prefix (Text / Number / Single X / Multi X).
// Link VALUES are [[wikilinks]] to element notes by (sanitized) name — resolving
// them to ids needs the vault, so span parsing returns link fields as the raw
// [[name]] list; the caller resolves names -> ids via the world index.
// ---------------------------------------------------------------------------

export interface ParsedSpanField {
	/** snake_case field key, e.g. "location", "height", "str" */
	key: string;
	/** "text" | "integer" | "single_link" | "multi_link" (a span's `Number` tooltip reads as `integer`, FIELD_SCHEMA's word since SDK 4.0) */
	kind: SchemaField["type"];
	/** raw value string after the colon (undecoded of wikilinks) */
	raw: string;
	/** for link kinds: the [[names]] extracted, in order */
	linkNames: string[];
	/** for link kinds: the type the tooltip names, lowercase (`Multi Character` -> "character") */
	target?: string;
}

export interface ParsedSpanNote {
	id: string | null;
	name: string | null;
	fields: ParsedSpanField[];
	/** true if any span markup was found (i.e. this really is span format) */
	isSpanFormat: boolean;
}

const SPAN_LINE = /^-\s*<span class="([^"]+)"\s+data-tooltip="([^"]+)">([^<]+)<\/span>:\s*(.*)$/;
const WIKILINK = /\[\[(.*?)\]\]/g;
// UUID_RE is declared near the top of the module (shared with the wikilink helpers).

const TTRPG_STATS = new Set(["STR", "DEX", "CON", "INT", "WIS", "CHA"]);

/** "Image url" -> "image_url", "Parent_map" -> "parent_map", "STR" -> "STR". */
export function spanLabelToKey(label: string): string {
	const letters = label.replace(/[^a-zA-Z]/g, "").toUpperCase();
	if (TTRPG_STATS.has(letters)) return letters;
	return label
		.trim()
		.replace(/([a-z])([A-Z])/g, "$1_$2")
		.toLowerCase()
		.replace(/[\s-]+/g, "_")
		.replace(/_+/g, "_");
}

function tooltipKind(tooltip: string): SchemaField["type"] {
	const t = tooltip.trim().toLowerCase();
	if (t.startsWith("single ")) return "single_link";
	if (t.startsWith("multi ")) return "multi_link";
	if (t === "number") return "integer";
	return "text";
}

function extractWikilinks(raw: string): string[] {
	const names: string[] = [];
	let m: RegExpExecArray | null;
	WIKILINK.lastIndex = 0;
	while ((m = WIKILINK.exec(raw)) !== null) {
		const n = m[1].trim();
		if (n) names.push(n);
	}
	return names;
}

/** A field line of the plugin's old span layout: `- <span class="…" data-tooltip="…">Label</span>: value`. */
const OLD_SPAN_FIELD = /^- <span class="[a-z-]+" data-tooltip="[^"]*">[^<]+<\/span>:/;
/** A group line of the old layout: `## Base`, `## Constitution`, ... */
const OLD_SPAN_GROUP = /^## \S/;
/** An old layout's `Id` field line, at the start of a line. */
const OLD_SPAN_ID_LINE = /^- <span class="[a-z-]+" data-tooltip="[^"]*">Id<\/span>:/m;

/**
 * True when a note is in the plugin's old span layout and nothing else: no
 * front matter at all, and every non-blank line a span field line or a
 * `## Group` line, with at least one field line. That is exactly what the old
 * writers wrote (the upstream templates, obsidian_handlebars and
 * obsidian_templates, 2024-07 to 2025-07: group lines, blank lines and field
 * lines; Create element filled the Name and Id lines in place; no title, no
 * front matter). Any other line, prose, a fence, an example in inline code,
 * makes the note the person's own: no reader guesses which of its span lines
 * are the note's. (A value an old writer wrote with a line break runs onto a
 * line of its own, so such a note is the person's own too; Migrate names it.)
 */
export function isOldSpanNote(content: string): boolean {
	const text = content.replace(/^\uFEFF/, "");
	if (splitNote(text).frontmatter) return false;
	let fields = 0;
	for (const raw of text.split("\n")) {
		const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
		if (line.trim() === "") continue;
		if (OLD_SPAN_FIELD.test(line)) fields++;
		else if (!OLD_SPAN_GROUP.test(line)) return false;
	}
	return fields > 0;
}

/** The id an old span note carries in its Id line (`isOldSpanNote`), or null for any other note. */
export function oldSpanNoteId(content: string): string | null {
	return isOldSpanNote(content) ? parseSpanNote(content).id : null;
}

/**
 * The id an old span note's Id line carries, read from that line alone (the label read as parseSpanNote reads it):
 * no other value is decoded, so one a reader cannot decode never takes the id with it. Null for any other note.
 */
export function oldSpanNoteIdOnly(content: string, strictLabel = false): string | null {
	if (!isOldSpanNote(content)) return null;
	let id: string | null = null;
	for (const line of content.split(/\r?\n/)) {
		const m = SPAN_LINE.exec(line.trim());
		// Upload and Copy read the label as the released ones did (bold marks off, case ignored): a note they counted by its id still
		// counts. Migrate reads it as parseSpanNote does (strictLabel): a note it would not convert has no id there.
		if (!m || (strictLabel ? spanLabelToKey(m[3].trim()) : m[3].replace(/\*\*/g, "").trim().toLowerCase()) !== "id") continue;
		let raw = m[4].trim();
		try { raw = decodeHtmlEntities(raw); } catch { /* the id as written */ }
		id = raw.length ? raw : null;
	}
	return id;
}

/** True when a note has an old layout's `Id` line at the start of a line, whatever else it holds (for naming what Migrate leaves). */
export function hasOldSpanIdLine(content: string): boolean {
	return OLD_SPAN_ID_LINE.test(content);
}

/** Detect span format cheaply (used to decide read path / migration eligibility). */
export function isSpanFormat(content: string): boolean {
	return /<span class="(text-field|string|integer|link-field|multi-link-field)"/.test(content);
}

/**
 * Parse a legacy span-format note body into structured fields. Does NOT resolve
 * link names to ids (needs the vault) — link fields carry their [[names]].
 */
export function parseSpanNote(content: string): ParsedSpanNote {
	const lines = content.split(/\r?\n/);
	const fields: ParsedSpanField[] = [];
	let id: string | null = null;
	let name: string | null = null;
	let sawSpan = false;

	for (const line of lines) {
		const m = SPAN_LINE.exec(line.trim());
		if (!m) continue;
		sawSpan = true;
		const label = m[3].trim();
		const tooltip = m[2].trim();
		// Decode HTML entities: pre-2.2.2 notes were written through Handlebars'
		// default escaping, so "The Kid's Family" landed on disk as
		// "The Kid&#x27;s Family". Every text/name/link value must decode or the
		// escaped form migrates verbatim (the corruption this phase must not carry
		// forward). Matches SaveElementCommand/ExportWorldCommand's decode.
		const raw = decodeHtmlEntities(m[4].trim());
		const key = spanLabelToKey(label);

		if (key === "id") {
			id = raw.length ? raw : null;
			continue;
		}
		if (key === "name") {
			name = raw.length ? raw : null;
			// name is also a normal text field; fall through to record it
		}

		const kind = tooltipKind(tooltip);
		const linkNames =
			kind === "single_link" || kind === "multi_link" ? extractWikilinks(raw) : [];
		const target = kind === "single_link" || kind === "multi_link" ? normalizeCategory(tooltip.replace(/^\S+\s*/, "")) : undefined;
		fields.push({ key, kind, raw, linkNames, ...(target ? { target } : {}) });
	}

	return { id, name, fields, isSpanFormat: sawSpan || isSpanFormat(content) };
}

/**
 * The whole vault path an old note's `[[link]]` gives, its label off (lower case, no `.md`), or null when it gives none: what
 * Obsidian leaves in an old note when it updates a link. Asked only after the text as written named no element (a name may hold a
 * `/`), by the reader and by Migrate alike. A part of a path is no path here, and a name with a label stays unread, as ever.
 */
export function legacyLinkPath(written: string): string | null {
	const pipe = written.indexOf("|");
	const path = (pipe < 0 ? written : written.slice(0, pipe)).trim();
	return /^OnlyWorlds\/Worlds\/[^/]+\/./i.test(path) ? path.replace(/\.md$/i, "").toLowerCase() : null;
}

/**
 * True when an old span note's link field holds text outside its `[[links]]` other than commas, spaces and `None`
 * (a name typed without brackets, "and elves"): no link can be read from that text.
 */
export function holdsTypedLinkText(raw: string): boolean {
	const rest = raw.replace(/\[\[.*?\]\]/g, "").replace(/[,\s]/g, "");
	return rest !== "" && rest.toLowerCase() !== "none";
}

/**
 * Convert parsed span fields into a frontmatter object + separated body value,
 * given a link-name -> id resolver. Returns:
 *   - frontmatter: { id, name, ...typed fields } (link fields as ids)
 *   - bodyValue:   the description/story text for the body (may be "")
 *
 * `resolveLink` maps a [[name]] (or a raw uuid) to an element id, or null if
 * unresolvable; unresolvable links are dropped from the id list but the caller
 * is told via `unresolved`.
 */
export function spanFieldsToFrontmatter(
	parsed: ParsedSpanNote,
	category: string,
	resolveLink: (nameOrId: string) => string | null
): { frontmatter: Record<string, unknown>; bodyValue: string; unresolved: string[] } {
	const bodyField = bodyFieldForCategory(category);
	const fm: Record<string, unknown> = {};
	if (parsed.id) fm.id = parsed.id;
	if (parsed.name) fm.name = parsed.name;
	let bodyValue = "";
	const unresolved: string[] = [];

	const resolveOne = (nameOrId: string): string | null => {
		if (UUID_RE.test(nameOrId)) return nameOrId; // already an id
		const resolved = resolveLink(nameOrId);
		if (!resolved) unresolved.push(nameOrId);
		return resolved;
	};

	for (const f of parsed.fields) {
		if (f.key === "id" || f.key === "name") continue;
		if (f.key === bodyField) {
			bodyValue = f.raw;
			continue;
		}
		const isEmpty = !f.raw || f.raw.toLowerCase() === "none";
		switch (f.kind) {
			case "single_link": {
				if (isEmpty || f.linkNames.length === 0) {
					fm[f.key] = null;
					break;
				}
				fm[f.key] = resolveOne(f.linkNames[0]);
				break;
			}
			case "multi_link": {
				const ids = f.linkNames
					.map(resolveOne)
					.filter((v): v is string => !!v);
				fm[f.key] = ids;
				break;
			}
			case "integer": {
				if (isEmpty) {
					fm[f.key] = null;
					break;
				}
				const n = Number(f.raw);
				fm[f.key] = Number.isFinite(n) && /^-?\d+(\.\d+)?$/.test(f.raw) ? n : null;
				break;
			}
			default: {
				// text
				if (isEmpty) {
					fm[f.key] = null;
				} else {
					fm[f.key] = f.raw;
				}
			}
		}
	}

	return { frontmatter: fm, bodyValue, unresolved };
}
