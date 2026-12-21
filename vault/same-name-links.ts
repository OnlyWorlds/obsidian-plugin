/**
 * How a link names its note when another element's note has the same file name: PURE logic, NO Obsidian imports
 * (unit-tested under `npm test`). Every writer of a typed link field asks here (`linkTargetFor`), so they agree.
 *
 * A Location and a Narrative both named "Floor 2" are both `Floor 2.md`, in two folders. `[[Floor 2]]` uploads right (a link
 * field names its type), but Obsidian's graph and a click open one of the two for every such link. So where the plain name
 * opens ANOTHER element's note, the link is written with its folder and the file name as label:
 *
 *     [[OnlyWorlds/Worlds/Tower/Elements/Narrative/Floor 2|Floor 2]]
 *
 * and everywhere else it stays `[[Floor 2]]`, byte for byte what was written before. Only a link field that takes one type is
 * written so: a tool's key, a Pin's `element_id`, the `### Depends on` lines and prose keep the bare name.
 *
 * ★ Why the note's whole path in the vault, and not `Elements/Narrative/Floor 2`. Obsidian (read in 1.15.1,
 * `metadataCache.getLinkpathDest`) takes a link's last segment, lists every note of that file name, and then:
 *   1. a note whose whole vault path is the link's text wins, whatever else matches (case ignored);
 *   2. else each note whose path ENDS with the text matches: those whose path starts with the linking note's folder first, and
 *      within each group the shortest path first.
 * A path from `Elements/` is read by step 2, so with two worlds in one vault it opens the one whose folder name is shorter, from
 * either world. The whole path is step 1: one note, always. It is also the text Obsidian itself writes for a name that is not
 * unique (`fileToLinktext`), so its own link update on a rename or a move finds and keeps this form, the label with it. A
 * relative path (`../Narrative/Floor 2`) would open the right note too, but the standard's Markdown profile reads a path by its
 * end, so another reader of the vault would find no note.
 */
import { categoryFolderType, typeNamed, worldNotePath } from "./category-folder";

/** The element notes (vault paths) that have this file name, in any world of the vault: file name without `.md`, case ignored. */
export type NotesNamed = (name: string) => readonly string[];

/** What a writer of links knows of the vault: the note each element has, and the notes that share a file name. */
export interface LinkPlan {
	/** The vault path of the note `id` has (or will have when this run ends), or null: the link then stays the id. */
	pathOf(id: string): string | null;
	notesNamed: NotesNamed;
}

/** A note's file name without its folders and `.md`: what a plain link holds. */
export function noteNameOf(path: string): string {
	return path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, "");
}

function folderOf(path: string): string {
	const slash = path.lastIndexOf("/");
	return slash < 0 ? "" : path.slice(0, slash);
}

/**
 * Which of `paths` (notes of one file name) a plain `[[name]]` in the note at `source` opens in Obsidian: step 2 above. Null when
 * two are equally near and equally long: Obsidian then takes the one it listed first, which no reader of the vault can know.
 */
export function plainLinkOpens(source: string, paths: readonly string[]): string | null {
	const from = folderOf(source).toLowerCase();
	const near = paths.filter((p) => p.toLowerCase().startsWith(from));
	const pool = near.length > 0 ? near : paths;
	const shortest = Math.min(...pool.map((p) => p.length));
	const first = pool.filter((p) => p.length === shortest);
	return first.length === 1 ? first[0] : null;
}

/**
 * True when a link in the note at `source` may hold the whole path of `target`. A path comes from the vault or from a plan made
 * of names other people wrote, so it is checked here, last: it lies in the linking note's own world, every segment is a plain
 * name, and it holds nothing a link reads as something else (`#` starts a heading, `|` a label).
 */
export function pathCanBeLinked(target: string, source: string): boolean {
	const to = worldNotePath(target);
	const from = worldNotePath(source);
	if (!to || !from || to.worldName !== from.worldName) return false;
	if (target.split("/").some((s) => s === "" || s === "." || s === ".." || s !== s.trim())) return false;
	// eslint-disable-next-line no-control-regex
	return !/[#|\\\x00-\x1f]|\[\[|\]\]/.test(target);
}

/**
 * The text a link in the note at `source` names the note at `target` by: its file name, or its whole path (no `.md`) when the
 * file name opens another of `named` (the element notes with that file name; `target` may be among them) or could open either.
 * `always`: the path wherever the name is shared, for a writer whose reader refuses a shared name (Migrate world). A path that
 * may not be linked (pathCanBeLinked) leaves the file name, as before.
 */
export function linkTargetFor(target: string, source: string, named: readonly string[], opts: { always?: boolean } = {}): string {
	const name = noteNameOf(target);
	const others = named.filter((p) => p.toLowerCase() !== target.toLowerCase());
	if (others.length === 0) return name;
	if (!opts.always && plainLinkOpens(source, [target, ...others]) === target) return name;
	return pathCanBeLinked(target, source) ? target.replace(/\.md$/i, "") : name;
}

/** The link text of an element's note for links written in the note at `source`: null when the element has no note. */
export function linkTargets(plan: LinkPlan, source: string): (id: string) => string | null {
	return (id) => {
		const path = plan.pathOf(id);
		return path === null ? null : linkTargetFor(path, source, plan.notesNamed(noteNameOf(path)));
	};
}

/** `paths` as a NotesNamed; a path given twice (case ignored) counts once. */
export function notesByName(paths: Iterable<string>): NotesNamed {
	const byName = new Map<string, Map<string, string>>();
	for (const path of paths) {
		const key = noteNameOf(path).toLowerCase();
		const held = byName.get(key) ?? new Map<string, string>();
		held.set(path.toLowerCase(), path);
		byName.set(key, held);
	}
	return (name) => [...(byName.get(name.toLowerCase())?.values() ?? [])];
}

/** A vault path from below its world's folder, lower case, a type folder's old count off: `elements/narrative/floor 2`; null outside a world. */
function placeInWorld(path: string): { world: string; place: string } | null {
	const parts = worldNotePath(path);
	if (!parts) return null;
	const at = parts.folders[0]?.toLowerCase() === "elements" ? 1 : 0;
	const folders = parts.folders.map((f, i) => (i === at && typeNamed(f) ? categoryFolderType(f) : f));
	return { world: parts.worldName.toLowerCase(), place: [...folders, noteNameOf(parts.file)].join("/").toLowerCase() };
}

/**
 * The one note a link's whole vault path meant before a folder on it was renamed outside Obsidian, or null. Two renames are read,
 * nothing looser: the world's folder (the link's world has no note left in the vault) and the count an older plugin kept in a type
 * folder's name (`Narrative (12)`). Everything else below the world's folder must be the same, folder by folder, and one note
 * only may match: a path to a note that was deleted or moved never takes a namesake. `paths`: every note of the vault.
 */
export function renamedPathOf(link: string, world: string, paths: readonly string[]): string | null {
	const meant = placeInWorld(`${link.replace(/\.md$/i, "")}.md`);
	if (!meant) return null;
	const places = paths.map((path) => ({ path, at: placeInWorld(path) }));
	const here = world.toLowerCase();
	if (meant.world !== here && places.some((p) => p.at?.world === meant.world)) return null;
	const found = places.filter((p) => p.at?.world === here && p.at.place === meant.place);
	return found.length === 1 ? found[0].path : null;
}

/** A wikilink with a path it carries cut to the file name, and a label that only repeats that name cut: `[[a/b/X|X]]`, `[[X|X]]` and `[[X]]` are one. */
function plainSpelling(link: string): string {
	const inner = link.slice(2, -2);
	const pipe = inner.indexOf("|");
	const name = noteNameOf(pipe < 0 ? inner : inner.slice(0, pipe));
	const label = pipe < 0 ? name : inner.slice(pipe + 1);
	return label === name ? `[[${name}]]` : `[[${name}|${label}]]`;
}

/**
 * A front matter block with the links of the properties `takes` names in their plain spelling: only a line that holds one quoted
 * link and nothing else, as the plugin writes them (`location: "[[X]]"`, `  - "[[X]]"`). Two notes equal after this differ in the
 * spelling of those links at most; whether each still names the same element is the caller's to ask of the reader.
 */
export function withPlainLinks(block: string, takes: (key: string) => boolean): string {
	let key = "";
	return block
		.split("\n")
		.map((line) => {
			const top = /^([A-Za-z_][\w]*):/.exec(line);
			if (top) key = top[1];
			else if (!/^\s*- /.test(line)) key = "";
			if (!takes(key)) return line;
			return line.replace(/^(\s*- |\w+: )"(\[\[.+\]\])"$/, (_all, before: string, link: string) => `${before}"${plainSpelling(link)}"`);
		})
		.join("\n");
}
