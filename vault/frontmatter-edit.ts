import { serializeFrontmatter } from "./element-transform";

/** A note as Vault.process hands it: the raw bytes, a byte-order mark included, which Vault.read and the metadata cache have taken off. */
export const withoutBom = (content: string): string => content.replace(/^\uFEFF/, "");

/**
 * True when a line holds a `#` at all. A comment among the key's lines would be deleted with them, and the parse check cannot see a
 * comment, so the lines are not told apart by guessing where YAML puts quotes: any `#` and the edit is refused (safe: a name that holds
 * one, which Obsidian's own links do not allow, is edited by hand).
 */
function holdsComment(line: string): boolean {
	return line.includes("#");
}

/**
 * Set ONE top-level key of a note's front matter and leave every other byte of the note as it was (THE WRITE RULE: the caller writes the
 * result in one `vault.process`, never `processFrontMatter`, which can leave blank lines above the `---` and so stop the block being
 * front matter).
 *
 * The block must start at byte 0 (after a byte-order mark): a note whose block does not is not front matter to Obsidian, and is not
 * ours to repair here. The key's own lines are replaced where they are: its line and the lines that belong to it (indented lines, a
 * block list at the key's own indent, blank lines between). A key the note does not hold goes before the closing `---`. `value` is
 * written as the plugin writes a field (serializeFrontmatter): a list as a block list, null as an empty value. Each line keeps the
 * line ending of the line it replaces (the block's own for a new key).
 *
 * Returns null when there is no block, the key is held twice (the person's YAML is not ours to choose between), or the key's own
 * lines hold a comment (it would be deleted with them, and the parsed value does not show it).
 * That text edit knows nothing of YAML: shapes it cannot read (a comment at column 0 between the key and its items, a flow list that
 * runs over lines, a line inside a quoted string that looks like the key) come out wrong, so use `setFrontMatterKeyChecked`.
 */
export function setFrontMatterKey(content: string, key: string, value: string | string[] | null): string | null {
	const bom = content.startsWith("﻿") ? "﻿" : "";
	const text = content.slice(bom.length);
	const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
	const at = (i: number): string => lines[i] ?? "";
	if (lines.length < 2 || !/^---[ \t]*\r?\n$/.test(at(0))) return null;
	let close = -1;
	for (let i = 1; i < lines.length; i++) {
		if (/^(---|\.\.\.)[ \t]*\r?\n?$/.test(at(i))) { close = i; break; }
	}
	if (close < 0) return null;
	const eolOf = (line: string): string => (line.endsWith("\r\n") ? "\r\n" : line.endsWith("\n") ? "\n" : "");
	const own = new RegExp(`^(["']?)${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\1[ \\t]*:`);
	const held: number[] = [];
	for (let i = 1; i < close; i++) if (own.test(at(i))) held.push(i);
	if (held.length > 1) return null;
	const written = serializeFrontmatter({ [key]: value }).split("\n").slice(1, -1);
	if (held.length === 0) {
		const eol = eolOf(at(0)) || "\n";
		lines.splice(close, 0, ...written.map((l) => l + eol));
	} else {
		const start = held[0] ?? 1;
		const eol = eolOf(at(start)) || eolOf(at(0)) || "\n";
		let end = start + 1;
		while (end < close && (/^[ \t]+\S/.test(at(end)) || /^-(\s|$)/.test(at(end)) || at(end).trim() === "")) end++;
		while (end > start + 1 && at(end - 1).trim() === "") end--;
		for (let i = start; i < end; i++) if (holdsComment(at(i))) return null;
		// The key's last line may be the note's last line with no ending: the lines after it carry the endings.
		lines.splice(start, end - start, ...written.map((l) => l + eol));
	}
	return bom + lines.join("");
}

/**
 * setFrontMatterKey, checked: the edit stands only when `parse` reads the result as the note's own properties with that one key set.
 * Every other key reads as it did (by value), and the key reads as `value` (null: empty). Anything else is null and nothing is written:
 * an edit that cannot be shown to change only the one key is not made. `parse` is the plugin's YAML read of the block (null: not YAML).
 */
export function setFrontMatterKeyChecked(
	content: string,
	key: string,
	value: string | string[] | null,
	parse: (content: string) => Record<string, unknown> | null
): string | null {
	const next = setFrontMatterKey(content, key, value);
	if (next === null) return null;
	const before = parse(content);
	const after = parse(next);
	if (!before || !after) return null;
	const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
	const others = new Set([...Object.keys(before), ...Object.keys(after)]);
	others.delete(key);
	for (const k of others) if (!same(before[k], after[k])) return null;
	const wanted = Array.isArray(value) ? value : value === null ? null : value;
	return same(after[key], wanted) ? next : null;
}

/**
 * The picker's new value for a multi-link field, from the note as it is NOW and what the person did in the picker: the entries the
 * field holds stay where they are, in their own text, except those whose note the person unticked (`removed`: ids); a link they ticked
 * that the field does not already hold (by the note it resolves to) goes on the end. `entries` is each current entry's text and the id
 * it resolves to (null: no note answers it, so it can never be unticked and is kept). Nothing is rebuilt from the picker's list, so a
 * link the person typed since the picker opened stays, one they deleted is not written back, and the order is as the note has it.
 */
export function pickerValue(
	entries: Array<{ text: string; id: string | null }>,
	removed: Set<string>,
	added: Array<{ id: string; link: string }>
): string[] {
	// An id is compared in lower case: keel reads one in either case, so a bare id typed in capitals is the same element.
	const gone = new Set([...removed].map((id) => id.toLowerCase()));
	const kept = entries.filter((e) => e.id === null || !gone.has(e.id.toLowerCase()));
	const present = new Set(kept.map((e) => e.id?.toLowerCase()).filter((id): id is string => id !== undefined));
	const out = kept.map((e) => e.text);
	for (const a of added) {
		const id = a.id.toLowerCase();
		if (present.has(id)) continue;
		present.add(id);
		out.push(a.link);
	}
	return out;
}

/** A row the picker lists: the element's name, its id, and the file name of its note (what a link to it is written with). */
export type PickerRow = { name: string; id: string; file?: string; path?: string };

/**
 * What the person did in a picker, against how it opened: the rows they ticked that the field did not hold, and the rows they unticked.
 * A single link's pick says what it is instead: `picked` (the field is to be this row) or `cleared` (the field is to be empty); the
 * writer compares that with the note as it is when it writes, never with how the picker opened.
 */
export type PickerChange = { added: PickerRow[]; removed: PickerRow[]; picked?: PickerRow; cleared?: boolean };

/**
 * What the person did in a picker, read from the picker's own state and nothing else: `start` is the ids the field held when it opened
 * (ticked), `rows` what it lists, `selected` what is ticked now. A row ticked that did not start ticked is added; a row that started
 * ticked and is not ticked now is removed. A link the picker never lists (a bare id, a note of another type) is in neither: it can
 * never be unticked in it. Ids compare without case (keel reads either). Nothing toggled, or toggled back, is an empty change.
 */
export function pickerChange(start: Set<string>, rows: PickerRow[], selected: Set<string>): PickerChange {
	const was = new Set([...start].map((id) => id.toLowerCase()));
	const now = new Set([...selected].map((id) => id.toLowerCase()));
	const seen = new Set<string>();
	const added: PickerRow[] = [];
	const removed: PickerRow[] = [];
	for (const r of rows) {
		const id = r.id.toLowerCase();
		if (seen.has(id)) continue;
		seen.add(id);
		if (now.has(id) && !was.has(id)) added.push(r);
		else if (was.has(id) && !now.has(id)) removed.push(r);
	}
	return { added, removed };
}

/** A single link's Clear: the field is to be empty, whatever it holds when the write happens (the person pressed Clear on what they saw); `removed` names what the picker opened with, for the notice. */
export function clearChange(start: Set<string>): PickerChange {
	return { added: [], removed: [...start].map((id) => ({ id, name: id })), cleared: true };
}
