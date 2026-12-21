import { App, Editor, MarkdownView, Notice, PluginManifest, TFile, WorkspaceLeaf } from 'obsidian';
import { WorldService } from 'Scripts/WorldService';
import { ElementSelectionModal } from '../Modals/ElementSelectionModal';
import { FieldSelectionModal, LinkFieldChoice } from '../Modals/FieldSelectionModal';
import { getCategorySchema, linkEntries, normalizeCategory, splitLinkString, toFieldLink, toWikilink, wikilinkTarget } from '../vault/element-transform';
import { sanitizeFileName } from 'Scripts/WorldService';
import { categoryFolderType, isInCategoryFolder } from '../vault/category-folder';
import { buildWikilinkResolver, elementNotesNamed, flushOpenEditors, parseRawFrontmatter } from '../vault/element-file';
import { linkTargetFor, noteNameOf } from '../vault/same-name-links';
import { PickerChange, PickerRow, pickerValue, setFrontMatterKeyChecked, withoutBom } from '../vault/frontmatter-edit';

/**
 * NoteLinker (Phase B — frontmatter).
 *
 * The link system now reads structured frontmatter via metadataCache and the
 * SDK FIELD_SCHEMA, not rendered-HTML span markup (which killed the four
 * archaeology brittleness classes at the root: HTML-regex detection, span id
 * scraping, filename-collision link resolution, comma-joined multi values).
 *
 * "Link Elements" on an element note:
 *   1. resolves the element's category from its path,
 *   2. offers its single_link / multi_link fields (from FIELD_SCHEMA),
 *   3. shows a picker of target-type elements (by name, storing id),
 *   4. writes the link into the one key's own lines (THE WRITE RULE: never
 *      processFrontMatter) — single_link as a string, multi_link as a YAML list:
 *      the entries the field holds stay as they are, those the person unticked go,
 *      those they ticked are added; never a comma-joined string (R4).
 *
 * Body [[wikilinks]] are left untouched — they remain prose cross-references.
 */
export class NoteLinker {
	public currentEditor: Editor | null = null;
	private app: App;
	private worldService: WorldService;
	private manifest: PluginManifest;

	constructor(app: App, worldService: WorldService, manifest: PluginManifest) {
		this.app = app;
		this.worldService = worldService;
		this.manifest = manifest;
	}

	handleLeafChange(leaf: WorkspaceLeaf | null) {
		if (leaf && leaf.view instanceof MarkdownView) {
			this.currentEditor = leaf.view.editor;
		} else {
			this.currentEditor = null;
		}
	}

	/** Category (lowercase singular) for a path, or null if not an element note. */
	private categoryForPath(path: string): string | null {
		const m = /^OnlyWorlds\/Worlds\/([^/]+)\/Elements\/([^/]+)\/.+\.md$/i.exec(path);
		if (!m) return null;
		return normalizeCategory(categoryFolderType(m[2]));
	}

	/** The link fields (single/multi) for a category, derived from FIELD_SCHEMA. */
	private linkFieldsFor(category: string, file: TFile): LinkFieldChoice[] {
		// Through the plugin's view of the schema, so a field the API refuses
		// (relation.relations in SDK 2.2.2) is never offered as a link target.
		const schema = getCategorySchema(category) as Record<string, { type: string; target?: string }> | null;
		if (!schema) return [];
		const fm = this.app.metadataCache.getFileCache(file)?.frontmatter ?? {};
		const out: LinkFieldChoice[] = [];
		for (const [key, def] of Object.entries(schema)) {
			if (def.type === 'single_link' || def.type === 'multi_link') {
				// Count current links so the modal can show empty vs filled.
				const v = (fm as Record<string, unknown>)[key];
				const count = Array.isArray(v)
					? v.filter((x) => x != null && x !== '').length
					: (v != null && v !== '' ? 1 : 0);
				out.push({
					key,
					label: key.charAt(0).toUpperCase() + key.slice(1).replace(/_/g, ' '),
					multi: def.type === 'multi_link',
					target: def.target ?? key,
					count,
				});
			}
		}
		return out;
	}

	/**
	 * Entry point for the "Link Elements" command. Opens the field picker, then
	 * the element picker, then writes ids into frontmatter.
	 */
	public async linkActiveNote(): Promise<void> {
		const file = this.app.workspace.getActiveFile();
		if (!(file instanceof TFile)) {
			new Notice('Open an element note first.');
			return;
		}
		const category = this.categoryForPath(file.path);
		if (!category) {
			new Notice('This note is not an OnlyWorlds element.');
			return;
		}
		const fields = this.linkFieldsFor(category, file);
		if (fields.length === 0) {
			new Notice(`No link fields for ${category}.`);
			return;
		}

		new FieldSelectionModal(this.app, category, fields, (choice) => {
			void this.pickAndLink(file, choice);
		}).open();
	}

	private async pickAndLink(file: TFile, choice: LinkFieldChoice): Promise<void> {
		const worldName = this.extractWorldName(file.path);
		const selfId = this.app.metadataCache.getFileCache(file)?.frontmatter?.id as string | undefined;

		const fetchElements = () => this.fetchElementsOfType(worldName, choice.target, selfId);
		const elements = await fetchElements();

		// The field's CURRENT links, resolved to ids, so the picker can pre-check
		// them and offer removal. Values are [[Name]] wikilinks or raw ids.
		const preselectedIds = this.currentLinkedIds(file, choice);
		const modal = new ElementSelectionModal(
			this.app,
			elements,
			choice.target,
			choice.label,
			choice.multi,
			preselectedIds,
			// The picker returns what the person toggled against how it opened; writeLink applies exactly that to the note as it is then.
			(change) => void this.writeLink(file, choice, change),
			this.worldService,
			this.manifest,
			fetchElements
		);
		modal.open();
	}

	/** The ids currently linked in the field on `file`, from the metadata cache. Resolves wikilinks as a save
	 *  does (buildWikilinkResolver, by the field's type); keeps bare ids as-is. */
	private currentLinkedIds(file: TFile, choice: LinkFieldChoice): Set<string> {
		const fm = this.app.metadataCache.getFileCache(file)?.frontmatter ?? {};
		const ids = new Set<string>();
		for (const e of this.entriesOf(file, (fm as Record<string, unknown>)[choice.key], choice.target)) if (e.id) ids.add(e.id);
		return ids;
	}

	/** Each entry a link field holds, as its text and the id it resolves to (null: no note answers it). An unquoted [[Name]] is YAML's list
	 *  of a list: read as the link it is. A field that is one string (the old comma-joined form) is its parts; an item of a list never is. */
	private entriesOf(file: TFile, raw: unknown, target: string): Array<{ text: string; id: string | null }> {
		// The field's own type decides which of two notes of one name an entry names, as a save reads it; Obsidian's pick alone
		// showed a link as not ticked, and ticking it then wrote the link twice.
		const resolve = buildWikilinkResolver(this.app, file.path);
		const out: Array<{ text: string; id: string | null }> = [];
		const oneString = typeof raw === 'string';
		for (const entry of linkEntries(raw)) {
			const parts = oneString && wikilinkTarget(entry) == null && entry.includes(',') ? splitLinkString(entry).map((x) => x.trim()).filter(Boolean) : [entry];
			for (const s of parts) {
				const name = wikilinkTarget(s);
				if (name != null) {
					const id = resolve(name, target);
					out.push({ text: s, id: typeof id === 'string' ? id : null });
				} else {
					out.push({ text: s, id: s.toLowerCase() }); // a bare id: element ids are lower case, and keel reads either
				}
			}
		}
		return out;
	}

	/** Apply what the person did in the picker to the field, as the note is when the write happens: the entries it holds stay in their own
	 *  text and place, those unticked go, those ticked are added as clickable `[[Name]]` wikilinks written with the element note's own file
	 *  name (what resolves; its `name` property can differ). A single link is replaced by the chosen one. Nothing toggled is nothing written:
	 *  a single link the person picked again keeps its alias, and Done with nothing changed leaves the note alone. 3.0.0: link fields render as names. */
	private async writeLink(file: TFile, choice: LinkFieldChoice, change: PickerChange): Promise<void> {
		const nothing = choice.multi ? change.added.length === 0 && change.removed.length === 0 : !change.picked && !change.cleared;
		if (nothing) {
			new Notice(`${choice.label}: no change`);
			return;
		}
		// Written as a pull writes it (linkTargetFor): the file name of the row's note, or its path with the file name as label where the
		// name opens another element's note. Here Obsidian can be asked too, so a name that a note of the person's own answers to is
		// written with the path as well. Where no path can stand in a link (a `#` in a folder's name), the text Obsidian itself gives,
		// never the bare name of another note. A row with no note to ask about is written with its file name.
		const notesNamed = await elementNotesNamed(this.app);
		const linkOf = (r: PickerRow) => {
			const f = r.path ? this.app.vault.getAbstractFileByPath(r.path) : null;
			const bare = r.file ?? sanitizeFileName(r.name);
			if (!(f instanceof TFile)) return toWikilink(bare);
			const dest = this.app.metadataCache.getFirstLinkpathDest(f.basename, file.path);
			const named = notesNamed(noteNameOf(f.path));
			const elsewhere = dest !== null && dest.path !== f.path;
			const at = linkTargetFor(f.path, file.path, elsewhere ? [...named, dest.path] : named, { always: elsewhere });
			if (at !== null) return toFieldLink(at);
			if (dest?.path === f.path) return toWikilink(f.basename);
			return toWikilink(typeof this.app.metadataCache.fileToLinktext === 'function' ? this.app.metadataCache.fileToLinktext(f, file.path, true) : bare);
		};
		const added = change.added.map((r) => ({ id: r.id, link: linkOf(r) }));
		const removed = new Set(change.removed.map((r) => r.id));
		// THE WRITE RULE: an open editor saved first, then the one key set in its own lines in one process of the note as it is NOW (the
		// metadata cache the picker opened on lags typing), and the result written only when it reads as the same properties with that key set.
		try {
			await flushOpenEditors(this.app, file);
		} catch (e) {
			new Notice(`${choice.label} not changed: the open note did not save first (${e instanceof Error ? e.message : String(e)}). Try again.`, 12000);
			return;
		}
		let refused = false;
		let unchanged = false;
		// Vault.process hands the raw bytes, a byte-order mark included, which the cache and Vault.read have taken off.
		const parse = (c: string) => parseRawFrontmatter(withoutBom(c));
		try {
		await this.app.vault.process(file, (cur) => {
			refused = false; // this callback may run again on the note as it is then
			unchanged = false;
			const fm = parse(cur);
			if (fm === null) {
				refused = true;
				return cur;
			}
			let value: string | string[] | null = null;
			if (!choice.multi) {
				// A single link is the picked row, or empty: compared with what the note holds NOW. The element it already holds is left as it is
				// (its alias stays); a field holding several (the old comma form) becomes the one picked.
				const held = this.entriesOf(file, fm[choice.key], choice.target);
				if (change.cleared) {
					if (held.length === 0) { unchanged = true; return cur; }
				} else if (change.picked) {
					if (held.length === 1 && held[0]!.id?.toLowerCase() === change.picked.id.toLowerCase()) { unchanged = true; return cur; }
					value = linkOf(change.picked);
				}
			} else {
				const entries = this.entriesOf(file, fm?.[choice.key], choice.target);
				const next = pickerValue(entries, removed, added);
				// What the person toggled changes nothing in the note as it is now (a link already deleted by hand, one already held): left as it is.
				if (next.length === entries.length && next.every((v, i) => v === entries[i]!.text)) {
					unchanged = true;
					return cur;
				}
				value = next;
			}
			const next = setFrontMatterKeyChecked(withoutBom(cur), choice.key, value, parse);
			if (next === null) {
				refused = true;
				return cur;
			}
			return cur.startsWith('\uFEFF') ? '\uFEFF' + next : next;
		});
		} catch (e) {
			new Notice(`${choice.label} not changed on ${file.basename}: ${e instanceof Error ? e.message : String(e)}`, 12000);
			return;
		}
		if (unchanged) {
			new Notice(`${choice.label}: no change`);
			return;
		}
		if (refused) {
			new Notice(`${choice.label} not changed on ${file.basename}: its properties could not be edited safely (they are not valid YAML, hold that property twice or in two places, or are laid out, or carry a comment inside it, in a way this cannot rewrite one key of). Edit the property by hand.`, 15000);
			return;
		}
		await this.refreshPropertiesView(file);
		const names = (rows: PickerRow[]) => rows.map((r) => r.name).join(', ');
		new Notice(`${choice.label}: ${choice.multi
			? [change.added.length ? `added ${names(change.added)}` : '', change.removed.length ? `removed ${names(change.removed)}` : ''].filter(Boolean).join('; ')
			: change.picked ? change.picked.name : 'cleared'}`);
	}

	/**
	 * Nudge the Properties panel to repaint after a frontmatter write.
	 * A write to the file updates it, but the open editor's Properties view
	 * lags until metadataCache re-indexes — so a just-linked/unlinked value doesn't
	 * show until you leave and return. If the file is open in the active view,
	 * re-set its view state, which forces a clean re-render of the properties.
	 */
	private async refreshPropertiesView(file: TFile): Promise<void> {
		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		if (!view || view.file?.path !== file.path) return;
		try {
			const leaf = view.leaf;
			const state = leaf.getViewState();
			await leaf.setViewState({ ...state, active: true });
		} catch {
			/* refresh is best-effort — the write already succeeded */
		}
	}

	/** id+name of every element of `target` type in the world (excludes self). */
	private async fetchElementsOfType(
		worldName: string,
		target: string,
		selfId?: string
	): Promise<PickerRow[]> {
		const folder = capitalize(target);
		const elements = `OnlyWorlds/Worlds/${worldName}/Elements`;
		const files = this.app.vault
			.getMarkdownFiles()
			.filter((f) => isInCategoryFolder(f.path, elements, folder));
		const out: PickerRow[] = [];
		for (const f of files) {
			const fm = this.app.metadataCache.getFileCache(f)?.frontmatter;
			const id = fm?.id;
			if (typeof id !== 'string' || id === selfId) continue;
			const name = typeof fm?.name === 'string' ? fm.name : f.basename;
			out.push({ name, id, file: f.basename, path: f.path });
		}
		out.sort((a, b) => a.name.localeCompare(b.name));
		return out;
	}

	private extractWorldName(filePath: string): string {
		const parts = filePath.split('/');
		const i = parts.indexOf('Worlds');
		return i !== -1 && parts.length > i + 1 ? parts[i + 1] : 'Unknown World';
	}
}

function capitalize(s: string): string {
	return s.charAt(0).toUpperCase() + s.slice(1);
}
