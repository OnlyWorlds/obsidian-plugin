import { App, EventRef, Notice, TFile } from 'obsidian';
import { flushOpenEditors, parseRawFrontmatter } from '../vault/element-file';
import { setFrontMatterKeyChecked, withoutBom } from '../vault/frontmatter-edit';
import { isOwnRename } from '../vault/own-renames';

/**
 * NameChanger (Phase B — frontmatter).
 *
 * When a user renames an element note, keep the frontmatter `name` in sync with
 * the new filename. Only touches element notes that carry a frontmatter id, and
 * only when the current `name` still matched the OLD filename (so a deliberate,
 * different display name the user set by hand is left alone). Legacy span notes
 * are not rewritten here — they migrate via the Migrate command.
 *
 * A rename the plugin makes itself (a pull naming a note for the server's name, a Save giving a note
 * its new name) is not this listener's: it would be a second writer beside that write (asOwnRename).
 * The listener is registered through the plugin (`register`), so it is removed when the plugin unloads.
 */
export class NameChanger {
	private app: App;

	private register: (ref: EventRef) => void;

	constructor(app: App, register: (ref: EventRef) => void = () => {}) {
		this.app = app;
		this.register = register;
	}

	setupNameChangeListener() {
		this.register(this.app.vault.on('rename', async (file, oldPath) => {
			if (!(file instanceof TFile) || file.extension !== 'md') return;
			if (isOwnRename(file.path)) return; // asked before any await: the event fires inside the rename call
			if (!/^OnlyWorlds\/Worlds\/[^/]+\/Elements\//i.test(file.path)) return;

			const oldName = oldPath.split('/').pop()?.replace(/\.md$/, '');
			const newName = file.basename;
			if (!oldName || oldName === newName) return;

			const fm = this.app.metadataCache.getFileCache(file)?.frontmatter;
			if (!fm || typeof fm.id !== 'string') return; // not a migrated element note

			// Only auto-update when the stored name tracked the old filename.
			if (typeof fm.name === 'string' && fm.name !== oldName) return;

			// THE WRITE RULE: the one key set in its own line, in one process of the note as it is, never processFrontMatter on an element note.
			// Properties this cannot rewrite one key of (not YAML, a layout it does not read) are left as they are.
			try {
				try {
					await flushOpenEditors(this.app, file);
				} catch (e) {
					new Notice(`Name not synchronized to ${newName}: the open note did not save first (${e instanceof Error ? e.message : String(e)}). Set the name property by hand.`, 12000);
					return;
				}
				let wrote = false;
				let refused = false;
				const parse = (c: string) => parseRawFrontmatter(withoutBom(c));
				await this.app.vault.process(file, (cur) => {
					// The name is read again from the note as it is now (the cache lags typing): only a name that still tracked the old file name is set.
					const held = parse(cur)?.name;
					if (typeof held !== 'string' || held !== oldName) return cur; // only a text name that still tracked the old file name
					const next = setFrontMatterKeyChecked(withoutBom(cur), 'name', newName, parse);
					if (next === null) {
						refused = true;
						return cur;
					}
					wrote = next !== withoutBom(cur);
					return wrote && cur.startsWith('\uFEFF') ? '\uFEFF' + next : wrote ? next : cur;
				});
				if (refused) {
					// Said: a rename of the plugin's own is not seen here, so this one is the person's.
					new Notice(`Name not synchronized to ${newName}: the properties of ${file.basename} could not be edited safely. Set the name property by hand.`, 12000);
					return;
				}
				if (!wrote) return;
			} catch (e) {
				new Notice(`Name not synchronized to ${newName}: ${e instanceof Error ? e.message : String(e)}. Set the name property by hand.`, 12000);
				return;
			}
			new Notice('Name synchronized to: ' + newName);
		}));
	}
}
