/**
 * OnlyWorlds Folder Format serializers — the Phase C folder bridge.
 *
 * PURE logic only: NO Obsidian imports (unit-tested under plain `node --test`,
 * like element-transform.ts). The Obsidian-facing wiring — vault walking, file
 * I/O, folder pickers, report modals — lives in Commands/{Export,Import}Folder-
 * Command.ts and calls into here.
 *
 * The format is the Track H "OnlyWorlds folder" standard (Atlas is the reference
 * implementation; other tools write it too, and so does this plugin). The four
 * live-proven Atlas-ingest conformance facts, transcribed faithfully from the
 * gold-standard writer (azgaar-converter/src/folder.js, live-tested against Atlas
 * 2026-07-14) — folder.js WINS on any disagreement (R1, disclosed in the report):
 *
 *   (a) world.json carries `id` + `name` (+ world meta).
 *   (b) all 22 types live under elements/<type>/, map/pin/zone/marker included
 *       (spec §4, ruled 2026-07-28). The import still
 *       reads the legacy spatial/<type>/ layout, which Atlas through v1.0 and
 *       this plugin through 3.3 wrote.
 *   (c) every element body carries in-file `type` (the FOLDER dialect only; it
 *       never rides the API/bulk). No timestamp is minted: server and sync
 *       fields an import carried are written back as received, nothing else
 *       (spec §4.1/§5).
 *   (d) folder name = <slug>-<first 8 chars of world id>; element files follow
 *       spec §3.2's RECOMMENDED profile (slugify, filenameFor,
 *       planElementPaths). Filename = presentation,
 *       id = identity: the import reads any filename (§3.1).
 *
 * ow:// mention scheme (R3): body prose carries element references as
 * `[Label](ow://<type>/<uuid>)`. On export a `[[WikiLink]]` becomes that form
 * when the name resolves to a known element; unresolvable stays a literal
 * `[[name]]`. On import the reverse; an ow:// whose uuid does not resolve is
 * KEPT VERBATIM (never destroy a reference).
 */
import { getCategorySchema, isExtensionKey, HIDDEN_KEY, LEFT_OUT_SEAL_KEY, SERVER_FIELDS, type SchemaField } from "./element-transform";
import { nfc, simpleCaseFold } from "@onlyworlds/sdk";

/**
 * The server's keys a note carries (SERVER_FIELDS), as a folder body writes
 * them (3.10): keel serves all seven on every element, and
 * a note leaves out only the null ones (R3), so for a whole note that carries
 * any of them, each one it lacks goes out `null`, as the server serves it
 * (spec §5: a writer that read a field writes it as the server serves it).
 * A note that carries none (made in the vault, or downloaded before 3.10)
 * gets none: nothing is minted. A known-of stub keeps only what it carries
 * (§4.4 rule 1: what it leaves out is unknown, never null).
 */
export function folderServerFields(fromNote: Record<string, unknown>, knownOf = false): Record<string, unknown> {
	if (Object.keys(fromNote).length === 0) return {};
	if (knownOf) return { ...fromNote };
	const out: Record<string, unknown> = {};
	for (const key of SERVER_FIELDS) out[key] = key in fromNote ? fromNote[key] : null;
	return out;
}

/**
 * The four types the legacy `spatial/<type>/` layout held. Export no longer
 * writes there (spec §4: `elements/<type>/` for all 22); a reader SHOULD still
 * accept `spatial/{map,pin,zone,marker}/`, and the import does.
 */
export const SPATIAL_TYPES = new Set(["map", "pin", "zone", "marker"]);

/**
 * Keys of a folder element body that a note has no home for: anything that is
 * not `id`, `name` or `type`, not a schema field of the element's type and not
 * an extension key. In practice the server's and Atlas's own fields
 * (`created_at`, `updated_at`, `change_seq`, `created_by`, `local_updated_at`,
 * `server_updated_at`, `image_media_id`). The import's note leaves them out
 * (an upload must never send them; a Download writes the server's seven into
 * its notes since 3.10, never sent either), so the import keeps them in the folder
 * sidecar and the export writes them back as received (spec §4.1: a writer MUST
 * NOT drop data it has, MUST NOT synthesize a timestamp it does not have;
 * §4.2/§5: server fields kept as received).
 *
 * An unknown type (no schema) carries nothing here: the note passes every key
 * of an unknown type through as it is.
 *
 * The hidden mark, `hidden: true`, is no carried key: it stays with the
 * element, so the note carries it (HIDDEN_KEY) and the export writes it from
 * there. Only an older import's carried copy (a note that never held the mark)
 * is still written by the export, unless the note says `hidden: false`.
 *
 * Nor is the seal (`left_out_seal`): it goes with the values it came with, so
 * the note holds it beside them, a later update of the note sends it, and the
 * export writes it from the note. A carried copy is never written
 * (buildFolderElementBody): it could sit beside values a later Download wrote.
 */
export function splitCarriedFields(
	type: string,
	payload: Record<string, unknown>
): { payload: Record<string, unknown>; carried: Record<string, unknown> } {
	const schema = getCategorySchema(type);
	if (!schema) return { payload: { ...payload }, carried: {} };
	const kept: Record<string, unknown> = {};
	const carried: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(payload)) {
		if (k === "id" || k === "name" || isExtensionKey(k) || k in schema || (k === HIDDEN_KEY && v === true) || k === LEFT_OUT_SEAL_KEY) kept[k] = v;
		else carried[k] = v;
	}
	return { payload: kept, carried };
}

/** Spec §3.2: the slug is capped at 40 chars (trued to Atlas's SLUG_MAX_LEN). */
export const SLUG_MAX_LEN = 40;

/**
 * Slugify a name for filesystem use, spec §3.2's RECOMMENDED profile, the same
 * steps as Atlas's `slugify` (fs-utils.ts): NFKD, drop combining marks,
 * lowercase, non-alphanumeric runs to one `-`, trim `-`, then cut to the cap
 * and strip a trailing `-` (cut first, then strip: ruled 2026-09-28).
 */
export function slugify(name: string, max = SLUG_MAX_LEN): string {
	return String(name)
		.normalize("NFKD")
		.replace(/[̀-ͯ]/g, "") // strip combining diacritics
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, max)
		.replace(/-+$/g, "");
}

/**
 * True when `id` can be part of one plain file name: not empty, not `.` or `..`, and holding no `/`, no `\`, no `:`
 * and no control character. A writer names a file from the id (spec §3.2), so any other id could name a path; on
 * Windows a colon names a drive, or a hidden stream of another file.
 */
export function isPlainFileId(id: string): boolean {
	return id !== "" && id !== "." && id !== ".." && !/[/\\:\u0000-\u001f\u007f]/.test(id);
}

/** True when the relative path `rel` could leave the folder it is written under: absolute, a drive, or a `.`, `..` or empty part. */
export function escapesFolder(rel: string): boolean {
	return /^[A-Za-z]:/.test(rel) || rel.split(/[/\\]/).some((part) => part === "" || part === "." || part === "..");
}

const ID_TAIL_LEN = 8;

/**
 * Id tail (spec §3.2, ruled 2026-11-30): the last eight code points of the id (never UTF-16 units: a unit count cuts a
 * character above U+FFFF in half), or the whole id when it has eight or fewer. When that cut begins with `-` or holds
 * `--`, the tail is cut instead from the id with every `-` removed (all of what is left when that is eight or fewer),
 * so the `--` between slug and tail stays the one separator. Nothing is normalised.
 */
export function idTail(id: string): string {
	const points = Array.from(id);
	if (points.length <= ID_TAIL_LEN) return id;
	const raw = points.slice(-ID_TAIL_LEN).join("");
	if (!raw.startsWith("-") && !raw.includes("--")) return raw;
	const compact = Array.from(id.split("-").join(""));
	return (compact.length <= ID_TAIL_LEN ? compact : compact.slice(-ID_TAIL_LEN)).join("");
}

/** Windows device names (the archive's OW-22): a name whose part before its first dot is one is refused. */
const DEVICE_NAMES = new Set(["CON", "PRN", "AUX", "NUL", ...[1, 2, 3, 4, 5, 6, 7, 8, 9].flatMap((i) => [`COM${i}`, `LPT${i}`])]);
/** The longest file name any disk we write to keeps: 255 bytes of UTF-8 (a limit of this writer, not of the spec). */
const FILE_NAME_MAX_BYTES = 255;

/** True when the text holds a high surrogate with no low one after it, or a low one with no high one before it. */
function hasLoneSurrogate(text: string): boolean {
	for (let i = 0; i < text.length; i++) {
		const c = text.charCodeAt(i);
		if (c >= 0xd800 && c <= 0xdbff) {
			const next = text.charCodeAt(i + 1);
			if (next >= 0xdc00 && next <= 0xdfff) i++;
			else return true;
		} else if (c >= 0xdc00 && c <= 0xdfff) return true;
	}
	return false;
}

/** Code point order (the packages' order), not UTF-16 unit order: the two differ above U+FFFF. */
function byCodePoint(a: string, b: string): number {
	const x = Array.from(a);
	const y = Array.from(b);
	const n = Math.min(x.length, y.length);
	for (let i = 0; i < n; i++) {
		const d = (x[i].codePointAt(0) as number) - (y[i].codePointAt(0) as number);
		if (d !== 0) return d;
	}
	return x.length - y.length;
}

/**
 * Why a file name (one segment, `<slug>--<tail>.json` or `<id>.json`) would not land on every disk, or null: the
 * archive's OW-22 (a control character, one of `<>:"|?*`, a trailing dot or space, a Windows device name as the
 * base name), a path separator, or more than 255 bytes (not with `checkLength` off: the id as `<id>.json` is checked by the
 * archive's name check alone, serial 150 rule 2). A name that fails is not written (spec §3.2, ruled 2026-11-28).
 */
export function fileNameWhy(name: string, checkLength = true): string | null {
	if (name === "" || name === "." || name === "..") return "it is empty, . or ..";
	if (/[/\\]/.test(name)) return "it holds a path separator";
	// eslint-disable-next-line no-control-regex -- the control characters are the point
	if (/[<>:"|?*\u0000-\u001f\u007f-\u009f]/.test(name)) return "it holds a control character or one of < > : \" | ? *";
	if (hasLoneSurrogate(name)) return "it holds half of a character (a lone surrogate), which a disk writes as another character";
	if (/[. ]$/.test(name)) return "it ends in a dot or a space";
	if (DEVICE_NAMES.has(name.split(".")[0].toUpperCase())) return "it is a Windows device name";
	if (checkLength && new TextEncoder().encode(name).length > FILE_NAME_MAX_BYTES) return `it is longer than ${FILE_NAME_MAX_BYTES} bytes`;
	return null;
}

/** The folder format's one name fold (the archive's OW-18): NFC, then simple case folding, both at Unicode 15.1, never the runtime's own. */
export function foldName(name: string): string {
	return simpleCaseFold(nfc(name));
}

/**
 * Element filename, spec §3.2: `<slug>--<tail>.json`; `fullId` gives the
 * collision fallback `<slug>--<full-id>.json` (Atlas's elementFilenameFullId).
 * An empty or unsluggable name is `<full-id>.json` either way.
 */
export function filenameFor(element: { id: string; name?: unknown }, fullId = false): string {
	const slug = slugify(typeof element.name === "string" ? element.name : "");
	if (!slug) return `${element.id}.json`;
	return `${slug}--${fullId ? element.id : idTail(element.id)}.json`;
}

/**
 * Folder name for a world: `<slug>-<first 8 chars of world id>` (R1d). The
 * spec leaves a world folder's name to the tool (presentation, §4 archives);
 * the cap stays at 60 so an existing export's folder keeps its name.
 */
export function worldFolderName(worldName: string, worldId: string): string {
	// Letters and digits only (a UUID has nothing else but its dashes): the id is read from a file in the vault.
	const head = worldId.replace(/[^0-9a-zA-Z]/g, "").slice(0, 8);
	const slug = slugify(worldName, 60);
	return slug ? `${slug}-${head}` : `world-${head}`;
}

/** Relative path (inside the world folder) for an element JSON file: elements/<type>/ for every type (spec §4). */
export function elementRelPath(type: string, element: { id: string; name?: unknown }, fullId = false): string {
	return `elements/${type}/${filenameFor(element, fullId)}`;
}

/**
 * Every element's relative path for one export, with spec §3.2's writer
 * collision rule (a MUST): two elements of one type whose short names coincide
 * (compared by `foldName`, so a disk that ignores case, NTFS or APFS, cannot join them) would share a file and the
 * second write would destroy the first. Ids go in ascending order; the first
 * keeps the short name and every later one falls back to the full id, so the
 * choice is the same on every run and in every writer (Atlas's open-time tidy
 * walks ids the same way).
 */
export function planElementPaths(
	elements: { type: string; id: string; name?: unknown }[]
): Map<string, string> {
	const byType = new Map<string, { type: string; id: string; name?: unknown }[]>();
	for (const el of elements) {
		const list = byType.get(el.type) ?? [];
		list.push(el);
		byType.set(el.type, list);
	}
	const out = new Map<string, string>();
	for (const [type, list] of byType) {
		const occupied = new Set<string>();
		for (const el of [...list].sort((a, b) => byCodePoint(a.id, b.id))) {
			let rel = elementRelPath(type, el);
			if (occupied.has(foldName(rel))) rel = elementRelPath(type, el, true);
			occupied.add(foldName(rel));
			out.set(el.id, rel);
		}
	}
	return out;
}

/**
 * Elements whose planned file may not be written, id to the reason (spec §3.2, ruled 2026-11-28): a final name that
 * fails `fileNameWhy`, and two of one type whose final names are one name under `foldName` (a disk that ignores
 * case keeps one file for both: neither is written, and each reason names the other id). The collision rule has
 * already run, so what is left here is a full-id name that folds onto another's.
 */
export function refuseFileNames(
	elements: { type: string; id: string }[],
	paths: Map<string, string>
): Map<string, string> {
	const refused = new Map<string, string>();
	const groups = new Map<string, string[]>();
	for (const el of elements) {
		const rel = paths.get(el.id);
		if (rel === undefined) continue;
		const file = rel.slice(rel.lastIndexOf("/") + 1);
		const why = fileNameWhy(file);
		if (why) {
			refused.set(el.id, `its file name ${JSON.stringify(file)} would not land on every disk (${why}), so it is not exported`);
			continue;
		}
		const key = `${el.type}/${foldName(file)}`;
		groups.set(key, [...(groups.get(key) ?? []), el.id]);
	}
	for (const ids of groups.values()) {
		if (ids.length < 2) continue;
		for (const id of ids) {
			const others = ids.filter((o) => o !== id).map((o) => JSON.stringify(o)).join(" and ");
			const file = (paths.get(id) as string).split("/").pop();
			refused.set(id, `its file name ${JSON.stringify(file)} is the same name as, or one name once folded (NFC, then simple case folding) with, the name of the element with id ${others}, so one file would hold them (on a disk that ignores case too); none of them is exported`);
		}
	}
	return refused;
}

// --- ow:// <-> wikilink prose translation (R3) --------------------------------

const WIKILINK_RE = /\[\[([^\]]+?)\]\]/g;
// [Label](ow://type/uuid) — label may contain anything but a closing bracket.
const OW_MENTION_RE = /\[([^\]]*)\]\(ow:\/\/([a-z_]+)\/([0-9a-fA-F-]{36})\)/g;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** An element as seen by prose translation: enough to build/resolve a mention. */
export interface ElementRef {
	id: string;
	name: string;
	type: string; // lowercase singular
}

/**
 * EXPORT prose: `[[Name]]` -> `[Name](ow://<type>/<uuid>)` when the name resolves
 * to a known element; an unresolved `[[name]]` is left as a literal (never
 * fabricate a reference), byte for byte. A wikilink of the `[[Name|Alias]]`
 * form keeps Alias as the visible label, exactly as written (everything after
 * the first pipe, spaces and an empty alias included), and resolves on Name.
 * A label is never trimmed or altered.
 */
export function wikilinksToOwMentions(
	body: string,
	resolveName: (name: string) => ElementRef | null
): string {
	return body.replace(WIKILINK_RE, (whole, inner: string) => {
		const pipe = inner.indexOf("|");
		const target = (pipe < 0 ? inner : inner.slice(0, pipe)).trim();
		const ref = resolveName(target);
		if (!ref) return whole; // unresolvable — keep literal [[...]]
		const label = pipe < 0 ? ref.name : inner.slice(pipe + 1);
		return `[${label}](ow://${ref.type}/${ref.id})`;
	});
}

/**
 * IMPORT prose: `[Label](ow://type/uuid)` -> `[[Name]]` when the uuid resolves to
 * a known element; an unresolved mention is KEPT VERBATIM (R3 — never destroy a
 * reference). When the resolved name differs from the label, an alias is kept so
 * the visible text is preserved: `[[Name|Label]]`. The label is never trimmed
 * or altered: `[ Name ]` keeps its spaces as
 * `[[Name| Name ]]`, and an empty label stays empty as `[[Name|]]`.
 */
export function owMentionsToWikilinks(
	body: string,
	resolveId: (id: string) => ElementRef | null
): string {
	return body.replace(OW_MENTION_RE, (whole, label: string, _type: string, id: string) => {
		const ref = resolveId(id);
		if (!ref) return whole; // unresolvable — keep the ow:// form verbatim
		return label !== ref.name ? `[[${ref.name}|${label}]]` : `[[${ref.name}]]`;
	});
}

// --- element body <-> folder JSON --------------------------------------------

/**
 * What the server serves for an unset field (keel elements/serialize.py
 * `serialize`): `""` for text, `[]` for a multi-link, `null` for a single
 * link and for a number. Reading folds absent, `null` and `""` as one value
 * (spec §5); writing uses the server's own form.
 */
export function serverEmptyValue(def: SchemaField): unknown {
	if (def.type === "multi_link") return [];
	if (def.type === "text") return "";
	return null;
}

/**
 * Build an element's folder-dialect JSON body from its API-shaped payload.
 *
 * `payload` is API-shaped (snake_case fields, links as ids, extension keys
 * present, body-field description/story included). `type` leads and always
 * reflects the true element type; any stray `type` in the payload is
 * overwritten. `carried` is what an import kept for this element
 * (splitCarriedFields), written back after the payload as received. `order`
 * is the source file's key order, when the element came from a folder.
 *
 * No timestamp is minted (spec §4.1: a writer MUST NOT synthesize
 * `local_updated_at`/`created_at` it does not have; §5: new files carry
 * neither sync stamp).
 *
 * Every field of the type is written, as the server serves it (spec §5,
 * ruled 2026-10-12): a field the note left out because
 * it was empty (frontmatter omits empties) goes out as the server's empty,
 * from serverEmptyValue. The note may omit; the folder drops nothing.
 */
export function buildFolderElementBody(
	type: string,
	payload: Record<string, unknown>,
	carried: Record<string, unknown> = {},
	order?: string[]
): Record<string, unknown> {
	const { type: _stray, ...rest } = payload;
	const body: Record<string, unknown> = { type, ...rest };
	// A known-of stub keeps only its keys: what it leaves out is unknown, never
	// an empty to write (§4.4 rule 1).
	const knownOf = body.known_of === true;
	for (const [k, def] of Object.entries(getCategorySchema(type) ?? {})) {
		if (!knownOf && !(k in body)) body[k] = serverEmptyValue(def);
	}
	for (const [k, v] of Object.entries(carried)) {
		if (k === "type" || k in body) continue; // the note's own value wins
		if (k === LEFT_OUT_SEAL_KEY) continue; // a seal goes only with the note's values (splitCarriedFields)
		body[k] = v;
	}
	if (!order) return body;
	// Key order as received (spec §5): the source file's keys in its order,
	// then any key it did not have, in the plugin's order.
	const ordered: Record<string, unknown> = {};
	for (const k of order) if (k in body) ordered[k] = body[k];
	for (const [k, v] of Object.entries(body)) if (!(k in ordered)) ordered[k] = v;
	return ordered;
}

/**
 * Parse a folder-dialect element JSON body into (type, API-shaped payload,
 * carried). The `type` field is lifted out and returned separately; if absent,
 * `fallbackType` (derived from the containing elements/<type> or legacy
 * spatial/<type> folder) is used. What the note has no home for is split off
 * as `carried` (splitCarriedFields) for the import to keep.
 *
 * Extension keys and every schema field (including description/story) stay in
 * the payload verbatim (R4); the frontmatter writer arbitrates downstream.
 */
export function parseFolderElementBody(
	json: Record<string, unknown>,
	fallbackType: string
): { type: string; payload: Record<string, unknown>; carried: Record<string, unknown> } {
	const { type, ...rest } = json;
	const resolvedType =
		typeof type === "string" && type.trim() ? type.trim().toLowerCase() : fallbackType;
	const { payload, carried } = splitCarriedFields(resolvedType, rest);
	return { type: resolvedType, payload, carried };
}

/**
 * The element type a file's place in the folder says, for a body with no
 * `type` of its own (spec §4: readers fill `type` from the directory, never
 * overriding a declared one). `rel` is the path inside the world folder.
 *   - `elements/<type>/<file>.json` (or legacy `spatial/<type>/`): `<type>`,
 *     when it is one of the element types.
 *   - a file directly in `elements/`, `elements/character_twin-01.json`: the
 *     filename's leading word when it is an element type, followed by `_`,
 *     `-` or the extension. Not the spec's layout, but one a hand-made folder
 *     uses (the mark 4 fixture).
 *   - anything else: null. The caller reports the file, never filing it under
 *     a folder named after the file (mark 4: `Character_twin-01.json/Twin.md`).
 */
export function typeFromFolderPath(rel: string): string | null {
	const parts = rel.split("/");
	const known = (t: string): string | null => {
		const type = t.trim().toLowerCase();
		return type && getCategorySchema(type) ? type : null;
	};
	if (parts.length >= 3) return known(parts[1]);
	if (parts.length === 2) {
		const m = /^([a-z]+)(?:[_-]|\.json$)/i.exec(parts[1]);
		return m ? known(m[1]) : null;
	}
	return null;
}

/** The deepest an object or array may sit in a file that is read (folder format 0.3.25): the file's top object is 1. */
export const MAX_FILE_DEPTH = 200;

/**
 * True when an object or array in `text` sits more than `MAX_FILE_DEPTH` levels deep, counted in the
 * text as each one opens, so a key written twice counts with each of its values. Brackets inside a
 * string are not counted. The SDK's `textTooDeep`, which the pinned version does not export.
 */
export function textTooDeep(text: string): boolean {
	let depth = 0;
	let inString = false;
	for (let i = 0; i < text.length; i++) {
		const c = text[i];
		if (inString) {
			if (c === "\\") i++; // the next character is escaped
			else if (c === '"') inString = false;
		} else if (c === '"') {
			inString = true;
		} else if (c === "{" || c === "[") {
			if (++depth > MAX_FILE_DEPTH) return true;
		} else if (c === "}" || c === "]") {
			depth--;
		}
	}
	return false;
}

/** Is this a valid UUID string (used to validate world.json / mention ids). */
export function isUuid(s: unknown): s is string {
	return typeof s === "string" && UUID_RE.test(s);
}
