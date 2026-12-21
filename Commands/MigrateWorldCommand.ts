import { App, Modal, Notice, Setting, TFile, TFolder, normalizePath } from 'obsidian';
import {
	hasOldSpanIdLine,
	oldSpanNoteIdOnly,
	legacyLinkPath,
	parseSpanNote,
	serializeFrontmatter,
	spanFieldsToFrontmatter,
	normalizeCategory,
	apiDataToFrontmatter,
	bodyFieldForCategory,
	buildElementBody,
	getCategorySchema,
	hasOwn,
	isExtensionKey,
	writesAsSection,
	inLineEndingsOf,
	joinNote,
	splitNote,
	holdsTypedLinkText,
	type ParsedSpanNote,
} from '../vault/element-transform';
import { isElementId, isUnderElements, mayBeElementNote } from '../vault/category-folder';
import { elementNotesNamed, elementNoteType, ownFrontmatterId, parseRawFrontmatter } from '../vault/element-file';
import { linkTargetFor } from '../vault/same-name-links';

interface MigrationResult {
	converted: string[];
	skipped: string[]; // already frontmatter
	failed: { path: string; reason: string }[];
	backupFolder: string;
	/**
	 * Old span notes not converted, each with why: outside the type folders under Elements/, or holding a link
	 * Migrate cannot carry in full (linkProblems). Named so none is left without a word.
	 */
	left: { path: string; reason: string }[];
}

/** An element note of the world a span `[[link]]` can name: an old span note by its Id and Name lines, a note in front matter by its id and name. */
export interface LinkTarget {
	path: string;
	basename: string;
	id: string;
	name: string | null;
	/** The note's type, lower case; null for an old note outside the type folders. */
	type: string | null;
}

/**
 * The element a span `[[link]]` names, as Migrate reads it: by file name first (case ignored, as today's reader
 * matches it), then by name. Two different ids for one key is `ambiguous`, never a guess; no note is null. Text that
 * names nothing so is read as a note's whole path in the vault (legacyLinkPath), as the reader does.
 */
export function spanLinkResolver(targets: LinkTarget[]): (link: string) => LinkTarget | 'ambiguous' | null {
	const byFile = new Map<string, LinkTarget[]>();
	const byName = new Map<string, LinkTarget[]>();
	const add = (m: Map<string, LinkTarget[]>, k: string, t: LinkTarget) => m.set(k, [...(m.get(k) ?? []), t]);
	for (const t of targets) {
		add(byFile, t.basename.toLowerCase(), t);
		if (t.name) add(byName, t.name, t);
	}
	const one = (ts: LinkTarget[]) => (new Set(ts.map((t) => t.id)).size === 1 ? ts[0] : 'ambiguous' as const);
	const byNames = (link: string) => {
		const files = byFile.get(link.toLowerCase());
		if (files) return one(files);
		const named = byName.get(link);
		return named ? one(named) : null;
	};
	return (link: string) => {
		const held = byNames(link);
		if (held !== null) return held;
		const path = legacyLinkPath(link);
		return path === null ? null : targets.find((t) => t.path.replace(/\.md$/i, '').toLowerCase() === path) ?? null;
	};
}

/**
 * Each link field of an old note Migrate cannot carry in full, as `key: "what it holds" (why)`: text that is not
 * a [[link]], a second link in a single-link field, a link that names no element note, or more than one, or a note
 * of a type the field does not take. A field the type does not have (the person's own, or an extension key) takes
 * the type its tooltip names. A `[[uuid]]` is the id itself. An emptied field (empty, None, [[]]) is no problem.
 */
export function linkProblems(
	parsed: ParsedSpanNote,
	category: string,
	resolve: (link: string) => LinkTarget | 'ambiguous' | null
): string[] {
	const schema = getCategorySchema(category) ?? {};
	const problems: string[] = [];
	for (const f of parsed.fields) {
		const field = hasOwn(schema, f.key) ? schema[f.key] : undefined;
		const schemaLink = field?.type === 'single_link' || field?.type === 'multi_link';
		const spanLink = f.kind === 'single_link' || f.kind === 'multi_link';
		if (!schemaLink && !spanLink) continue;
		const why: string[] = [];
		if (field && schemaLink !== spanLink) why.push(spanLink ? `the type's ${f.key} is no link field` : 'not written as a link field');
		if (holdsTypedLinkText(f.raw)) why.push('text that is not a [[link]]');
		if ((field ? field.type : f.kind) === 'single_link' && f.linkNames.length > 1) why.push('a second link in a single-link field');
		const target = field && schemaLink ? field.target : f.target;
		for (const n of f.linkNames) {
			if (isElementId(n.toLowerCase())) continue;
			const t = resolve(n);
			if (t === null) why.push(`${n} names no element note`);
			else if (t === 'ambiguous') why.push(`${n} names more than one element`);
			else if (!t.type || (target !== 'any' && t.type !== target)) why.push(`${n} is ${t.type ? `a ${t.type}` : 'outside the type folders'}, and the field takes ${target === 'any' ? 'an element' : `a ${target ?? 'link'}`}`);
		}
		if (why.length > 0) problems.push(`${f.key}: "${f.raw}" (${why.join('; ')})`);
	}
	return problems;
}

/**
 * Migrate a world's element notes from the legacy <span> body format to YAML
 * frontmatter (S9 Phase B / R2).
 *
 * Sequence:
 *   1. Full backup of the world's element notes into
 *      OW-backup-<world>-<timestamp>/ inside the vault. Abort entirely if the
 *      backup fails — nothing is touched.
 *   2. Convert each span note to frontmatter (idempotent: notes already in
 *      frontmatter are skipped).
 *   3. Report modal: N converted / N skipped / N failed (with filenames).
 *
 * Reversibility is the backup folder (stated in the report).
 */
export class MigrateWorldCommand {
	private app: App;
	private markSelfWrite: (path: string) => void;

	/**
	 * markSelfWrite: auto-sync's self-write guard. Migration MUST be local-only —
	 * without this, a user with auto-sync enabled would mass-PATCH every migrated
	 * note to the server, and a mis-migrated note would ship upstream where the
	 * backup folder can't undo it (the server write breaks reversibility).
	 */
	constructor(app: App, markSelfWrite: (path: string) => void = () => {}) {
		this.app = app;
		this.markSelfWrite = markSelfWrite;
	}

	async execute(): Promise<void> {
		const worlds = this.getWorldFolders();
		if (worlds.length === 0) {
			new Notice('No OnlyWorlds worlds found in this vault.');
			return;
		}
		new WorldPickModal(this.app, worlds, (world) => void this.migrateWorld(world)).open();
	}

	private getWorldFolders(): string[] {
		const worldsPath = normalizePath('OnlyWorlds/Worlds');
		const root = this.app.vault.getAbstractFileByPath(worldsPath);
		if (!(root instanceof TFolder)) return [];
		return root.children.filter((c): c is TFolder => c instanceof TFolder).map((f) => f.name);
	}

	/**
	 * What Migrate does with each note of the world's folder, read once.
	 *
	 * An old span note is a note in the plugin's old layout and nothing else
	 * (isOldSpanNote: no front matter, every line a span field or group line).
	 * It is converted only where the plugin wrote such notes, in a type folder
	 * under `Elements/`; one anywhere else in the world's folder is left as it
	 * is and reported, so the person can move it into its type's folder. A note
	 * with no front matter that has an old `Id` line among other lines is the
	 * person's own and is reported too, so no old-looking note is left without
	 * a word. An element note in front matter is counted as skipped. A note
	 * that cannot be read stops the run before anything is backed up or changed.
	 */
	private async survey(world: string): Promise<{
		convert: Array<{ file: TFile; category: string; content: string }>;
		skipped: string[];
		left: { path: string; reason: string }[];
		unreadable: string[];
		/** Every element note a link can name, old (converted or left) and in front matter. */
		targets: LinkTarget[];
		/** How many notes of the world's folder carry each file name, case ignored: an element's or the person's own. */
		fileNames: Map<string, number>;
	}> {
		const out = {
			convert: [] as Array<{ file: TFile; category: string; content: string }>, skipped: [] as string[], left: [] as { path: string; reason: string }[],
			unreadable: [] as string[], targets: [] as LinkTarget[], fileNames: new Map<string, number>(),
		};
		for (const file of this.app.vault.getMarkdownFiles()) {
			if (!mayBeElementNote(file.path, world)) continue;
			const fileName = file.basename.toLowerCase();
			out.fileNames.set(fileName, (out.fileNames.get(fileName) ?? 0) + 1);
			let content: string;
			try {
				content = await this.app.vault.read(file);
			} catch {
				out.unreadable.push(file.path);
				continue;
			}
			const block = splitNote(content).frontmatter;
			if (block) {
				const fmId = ownFrontmatterId(content);
				const fm = parseRawFrontmatter(block);
				const type = fmId ? elementNoteType(file.path, fm ?? { id: fmId }) : null;
				if (fmId && type) {
					out.skipped.push(file.path); // already frontmatter: idempotent
					out.targets.push({ path: file.path, basename: file.basename, id: fmId, name: typeof fm?.name === 'string' ? fm.name : null, type: normalizeCategory(type.category) });
				}
				continue;
			}
			if (!oldSpanNoteIdOnly(content, true)) {
				if (hasOldSpanIdLine(content)) out.left.push({ path: file.path, reason: 'old span lines among other lines: read as your own, not converted' });
				continue; // the person's own note
			}
			let span: ReturnType<typeof parseSpanNote>;
			try {
				span = parseSpanNote(content);
			} catch {
				// One value no reader can decode (an entity naming no character): this note is named and left as it is, and the rest go on.
				out.left.push({ path: file.path, reason: 'a value in it could not be read (an entity that names no character): fix or remove it, then run Migrate again' });
				// Still a link target by its file name and id, so no link of another note falls through to a different element of that name.
				const heldId = oldSpanNoteIdOnly(content, true);
				const heldPlace = isUnderElements(file.path) ? elementNoteType(file.path, {}) : null;
				if (heldId) out.targets.push({ path: file.path, basename: file.basename, id: heldId, name: null, type: heldPlace ? normalizeCategory(heldPlace.category) : null });
				continue;
			}
			const place = isUnderElements(file.path) ? elementNoteType(file.path, {}) : null;
			if (span.id) out.targets.push({ path: file.path, basename: file.basename, id: span.id, name: span.name, type: place ? normalizeCategory(place.category) : null });
			if (place) out.convert.push({ file, category: normalizeCategory(place.category), content });
			else out.left.push({ path: file.path, reason: 'an old note outside the type folders under Elements/: move it into its type\'s folder there, then run Migrate again' });
		}
		return out;
	}

	private async migrateWorld(world: string): Promise<void> {
		const found = await this.survey(world);
		if (found.unreadable.length > 0) {
			new Notice(`Migration aborted: ${found.unreadable.join(', ')} could not be read. Nothing was backed up or changed.`, 15000);
			return;
		}
		// A note with a link Migrate cannot carry in full is not converted: it stays as it is, byte for byte, and the
		// report names the field and its text, so the person can correct it and run Migrate again.
		const resolve = spanLinkResolver(found.targets);
		const carried = found.convert.filter((n) => {
			const problems = linkProblems(parseSpanNote(n.content), n.category, resolve);
			if (problems.length > 0) found.left.push({ path: n.file.path, reason: `not converted, a link it cannot carry: ${problems.join('; ')}. Correct the link, then run Migrate again` });
			return problems.length === 0;
		});
		const files = carried.map((n) => n.file);
		const surveyed = new Map(carried.map((n) => [n.file.path, n]));
		if (files.length === 0) {
			const left = found.left.length
				? ` ${found.left.length} old note${found.left.length === 1 ? ' was' : 's were'} left as ${found.left.length === 1 ? 'it is' : 'they are'}: ${found.left.map((l) => `${l.path} (${l.reason})`).join('; ')}.`
				: '';
			new Notice(`No old notes to migrate in ${world}.${left}`, left ? 15000 : 5000);
			return;
		}

		// 1. BACKUP FIRST — abort entirely on any failure.
		const ts = new Date().toISOString().replace(/[:.]/g, '-');
		const backupFolder = `OW-backup-${world}-${ts}`;
		try {
			await this.backupNotes(files, world, backupFolder);
		} catch (e) {
			const reason = e instanceof Error ? e.message : String(e);
			new Notice(`Migration aborted — backup failed: ${reason}`, 10000);
			return;
		}

		// The resolvers: a span [[link]] to the id linkProblems found for it, and an id back to the `[[file name]]`
		// the migrated note links by. A file name is written only where today's reader takes it to that same id: one
		// note holds the id, it is in front matter after this run, and no other note of the world's folder has its
		// file name (case ignored), so twins and renamed files never send another element. Anywhere else the raw id
		// is written, which every reader takes as itself; but a typed link field names the note by its path there, with
		// the name as label (same-name-links.ts), which no other note answers to.
		const idOf = (link: string) => {
			const t = resolve(link);
			return t && t !== 'ambiguous' ? t.id : null;
		};
		const inFrontmatter = new Set([...found.skipped, ...files.map((f) => f.path)]);
		const holders = new Map<string, LinkTarget[]>();
		for (const t of found.targets) holders.set(t.id, [...(holders.get(t.id) ?? []), t]);
		const noteOf = (id: string) => {
			const held = holders.get(id) ?? [];
			const t = held.length === 1 ? held[0] : null;
			return t && inFrontmatter.has(t.path) && !/\.md$/i.test(t.basename) ? t : null;
		};
		const alone = (t: LinkTarget) => found.fileNames.get(t.basename.toLowerCase()) === 1;
		const idToName = (id: string) => {
			const t = noteOf(id);
			return t && alone(t) ? t.basename : null;
		};
		const notesNamed = await elementNotesNamed(this.app);
		const fieldLinkFrom = (source: string) => (id: string) => {
			const t = noteOf(id);
			const text = t ? linkTargetFor(t.path, source, notesNamed(t.basename), { always: !alone(t) }) : null;
			return text?.includes('/') ? text : idToName(id);
		};

		const result: MigrationResult = {
			converted: [], skipped: found.skipped, failed: [], backupFolder, left: found.left,
		};

		for (const file of files) {
			try {
				const content = await this.app.vault.read(file);
				const was = surveyed.get(file.path);
				if (!was || content !== was.content) {
					result.left.push({ path: file.path, reason: 'changed while Migrate ran: run Migrate again' });
					continue;
				}
				const category = was.category;
				const parsed = parseSpanNote(content);
				if (!parsed.id) {
					result.failed.push({ path: file.path, reason: 'no id found in span note' });
					continue;
				}
				const { frontmatter, bodyValue } = spanFieldsToFrontmatter(parsed, category, idOf);
				await this.writeFrontmatterNote(file, content, category, parsed.id, frontmatter, bodyValue, idToName, fieldLinkFrom(file.path));
				result.converted.push(file.path);
			} catch (e) {
				result.failed.push({ path: file.path, reason: e instanceof Error ? e.message : String(e) });
			}
		}

		new MigrationReportModal(this.app, world, result).open();
	}

	/** Copy each element note into OW-backup-<world>-<ts>/ preserving structure. */
	private async backupNotes(files: TFile[], world: string, backupFolder: string): Promise<void> {
		await this.ensureFolder(backupFolder);
		for (const f of files) {
			const content = await this.app.vault.read(f);
			// Mirror the path under Elements/ into the backup folder.
			const rel = f.path.replace(`OnlyWorlds/Worlds/${world}/`, '');
			const dest = normalizePath(`${backupFolder}/${rel}`);
			await this.ensureFolder(dest.substring(0, dest.lastIndexOf('/')));
			await this.app.vault.create(dest, content);
		}
	}

	private async ensureFolder(path: string): Promise<void> {
		const norm = normalizePath(path);
		if (!norm || this.app.vault.getAbstractFileByPath(norm)) return;
		// Create parent chain segment by segment.
		const parts = norm.split('/');
		let cur = '';
		for (const p of parts) {
			cur = cur ? `${cur}/${p}` : p;
			if (!this.app.vault.getAbstractFileByPath(cur)) {
				await this.app.vault.createFolder(cur);
			}
		}
	}

	/**
	 * Overwrite `file` in place with frontmatter + body. In-place (not via
	 * writeElement) so the filename/location is preserved exactly and the
	 * backup remains the sole source of the old bytes.
	 *
	 * ONE write (THE WRITE RULE): the block is built here and joined to the
	 * body, never processFrontMatter. `frontmatter` already excludes the body
	 * field (span parse split it into bodyValue), and apiDataToFrontmatter
	 * normalizes link ids and preserves extension keys. An old note has no
	 * front matter (isOldSpanNote), so the block is the migrated keys alone.
	 */
	private async writeFrontmatterNote(
		file: TFile,
		content: string,
		category: string,
		id: string,
		frontmatter: Record<string, unknown>,
		bodyValue: string,
		idToName: (id: string) => string | null,
		fieldLink: (id: string) => string | null = idToName
	): Promise<void> {
		const fm = apiDataToFrontmatter(frontmatter, category, id, { resolveIdToName: idToName, resolveIdToFieldLink: fieldLink });
		const fmText = serializeFrontmatter(fm);
		// Every text field goes into the body as its section, as writeElement writes
		// a note (apiDataToFrontmatter leaves text fields out of the front matter);
		// a span field the type no longer has keeps its value as a section of its own.
		const schema = getCategorySchema(category) ?? {};
		const values: Record<string, unknown> = { ...frontmatter, [bodyFieldForCategory(category)]: bodyValue };
		const extra: string[] = [];
		for (const [k, v] of Object.entries(frontmatter)) {
			// An `x_` text key apiDataToFrontmatter leaves to its section (writesAsSection) is written as that section.
			if (writesAsSection(k, v, category, Object.keys(frontmatter))) { extra.push(k); continue; }
			if (k === 'id' || k === 'name' || hasOwn(schema, k) || isExtensionKey(k) || v == null || v === '') continue;
			values[`x_${k}`] = typeof v === 'string' ? v : Array.isArray(v) ? v.join(', ') : typeof v === 'number' || typeof v === 'boolean' ? String(v) : JSON.stringify(v);
			extra.push(`x_${k}`);
		}
		// Only the sections the old note held: a section written for a field it never had would read as an emptied field, and the
		// next Upload would clear the world's text for it.
		const body = buildElementBody(values, category, extra, [...Object.keys(frontmatter), bodyFieldForCategory(category)]);
		// The guard is one-shot per path: marked before the one 'modify' so
		// auto-sync never sees a migration write.
		this.markSelfWrite(file.path);
		await this.app.vault.modify(file, inLineEndingsOf(content, joinNote(fmText, `${body}\n`)));
	}
}

/** Minimal world picker for the migration flow (clear, migration-specific copy). */
class WorldPickModal extends Modal {
	private worlds: string[];
	private onPick: (world: string) => void;

	constructor(app: App, worlds: string[], onPick: (world: string) => void) {
		super(app);
		this.worlds = worlds;
		this.onPick = onPick;
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.createEl('h2', { text: 'Migrate world notes to frontmatter' });
		contentEl.createEl('p', {
			text:
				'Converts this world\'s element notes from the old span format to YAML frontmatter. ' +
				'A full backup is made first (OW-backup-<world>-<timestamp>/). Running again is safe — ' +
				'already-migrated notes are skipped.',
			cls: 'ow-dialog-small',
		});
		for (const world of this.worlds) {
			new Setting(contentEl).setName(world).addButton((b) =>
				b
					.setButtonText('Migrate')
					.setCta()
					.onClick(() => {
						this.close();
						this.onPick(world);
					})
			);
		}
	}

	onClose() {
		this.contentEl.empty();
	}
}

/** End-of-run report (R2 step 3). */
class MigrationReportModal extends Modal {
	private world: string;
	private result: MigrationResult;

	constructor(app: App, world: string, result: MigrationResult) {
		super(app);
		this.world = world;
		this.result = result;
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.createEl('h2', { text: `Migration complete — ${this.world}` });

		const summary = contentEl.createEl('ul');
		summary.createEl('li', { text: `${this.result.converted.length} converted` });
		summary.createEl('li', { text: `${this.result.skipped.length} skipped (already frontmatter)` });
		summary.createEl('li', { text: `${this.result.failed.length} failed` });

		const backup = contentEl.createEl('p');
		backup.createEl('strong', { text: 'Backup (undo): ' });
		backup.appendText(`${this.result.backupFolder}/ — restore these files to revert.`);

		if (this.result.failed.length > 0) {
			contentEl.createEl('h3', { text: 'Failed notes' });
			const list = contentEl.createEl('ul');
			for (const f of this.result.failed) {
				list.createEl('li', { text: `${f.path} — ${f.reason}` });
			}
		}

		if (this.result.left.length > 0) {
			contentEl.createEl('h3', { text: 'Old notes left as they are' });
			const list = contentEl.createEl('ul');
			for (const l of this.result.left) {
				list.createEl('li', { text: `${l.path} — ${l.reason}` });
			}
		}

		new Setting(contentEl).addButton((b) =>
			b.setButtonText('Close').setCta().onClick(() => this.close())
		);
	}

	onClose() {
		this.contentEl.empty();
	}
}
