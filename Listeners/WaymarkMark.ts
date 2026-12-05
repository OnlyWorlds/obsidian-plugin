import { MarkdownView, Platform, TFile } from 'obsidian';
import { mountWaymark, type OwWaymark } from '@onlyworlds/sdk/waymark';
import type OnlyWorldsPlugin from '../main';
import { V2_ORIGIN } from '../client-v2';
import { elementNoteType } from '../vault/element-file';
import { readFolderSidecar, sidecarPath, type FolderSidecar } from '../vault/folder-sidecar';
import { markOptionsFor, type MarkOptions } from '../account/waymark';

/** One drawn mark: the host span after a title, the component's disposer, what it was drawn from, and what places it. */
interface Mounted {
	host: HTMLElement;
	dispose: OwWaymark;
	key: string;
	watch: ResizeObserver;
	onInput: () => void;
}

/** The space between the title's last letter and the mark, in px. */
const MARK_GAP = 6;

/** A title that is not the view's own: an embedded note's (hidden by Obsidian, but in the DOM) or a hover preview's. */
const NOT_THE_VIEWS_TITLE = '.markdown-embed, .internal-embed, .hover-popover, .popover';

/**
 * Put the host at the end of the title's text: the editor's title is a flex item (blockified, a line of its own), so no
 * inline display can follow it, and the host is placed absolutely instead, from the last line box of the title's text,
 * relative to the host's own offset parent (scroll offset included), through two CSS variables the stylesheet reads.
 * Measured left to right: a title written right to left is a known limit.
 */
export function placeMark(title: HTMLElement, host: HTMLElement): void {
	const parent = host.offsetParent as HTMLElement | null;
	if (!parent) return;
	const range = title.doc.createRange();
	range.selectNodeContents(title);
	const rects = range.getClientRects();
	const last = rects.length ? rects[rects.length - 1] : null;
	const t = title.getBoundingClientRect();
	const p = parent.getBoundingClientRect();
	const lineTop = last ? last.top : t.top;
	const lineHeight = last ? last.height : t.height;
	const right = last ? last.right : t.left;
	const x = right - p.left + parent.scrollLeft - parent.clientLeft + MARK_GAP;
	const y = lineTop - p.top + parent.scrollTop - parent.clientTop + (lineHeight - host.offsetHeight) / 2;
	host.setCssProps({ '--ow-mark-x': `${Math.round(x)}px`, '--ow-mark-y': `${Math.round(y)}px` });
}

/** The class of the span the mark is drawn into: a sibling after the inline title, never inside it. */
export const MARK_HOST_CLASS = 'ow-mark-host';

/**
 * The OnlyWorlds mark beside an element note's title, drawn by the SDK's own component
 * (`mountWaymark`, @onlyworlds/sdk/waymark), so its Open with rows, Copy link and look are the site's.
 *
 * A Markdown view's own inline title (Obsidian moves the one element between the editor and reading view; an embedded
 * note's or a hover preview's title is never taken) gets a span after it, and the mark is mounted in that span: the
 * inline title is editable and its text renames the file, so nothing is put inside it. The marks are redrawn when the
 * layout, the open file, an open note's properties, the window's size or the theme change, and only where what they are
 * drawn from changed. A note gets no mark when markOptionsFor says so (a world made in the vault, another server, no
 * id). The setting `showWaymark` turns every mark off; a mobile vault draws none until the mark is walked on a phone. After unload nothing is drawn again (a pass waiting on a read
 * stops at its next step).
 */
export class WaymarkMark {
	private mounted = new Map<HTMLElement, Mounted>();
	private running = false;
	private again = false;
	private stopped = false;
	private timer: number | null = null;
	/** Each world's server block, kept while its sidecar file's modification time and size stay the same. */
	private servers = new Map<string, { stamp: string; server: FolderSidecar['server'] }>();

	constructor(private plugin: OnlyWorldsPlugin) {}

	register(): void {
		const { workspace, metadataCache } = this.plugin.app;
		const soon = () => this.schedule();
		this.plugin.registerEvent(workspace.on('layout-change', soon));
		this.plugin.registerEvent(workspace.on('active-leaf-change', soon));
		this.plugin.registerEvent(workspace.on('file-open', soon));
		this.plugin.registerEvent(workspace.on('css-change', soon));
		this.plugin.registerEvent(workspace.on('resize', soon));
		// Only a note open in a view can change a mark: a Download writing hundreds of notes redraws nothing.
		this.plugin.registerEvent(metadataCache.on('changed', (file) => {
			if (this.isOpen(file)) soon();
		}));
		// The ground follows the theme class on the body itself: 'css-change' can fire before the class flips, and then the
		// mark kept the old ground (a walk, 12-05). Only a change between light and dark asks for a pass (the body's class
		// also changes on every window focus).
		let light = document.body.classList.contains('theme-light');
		const themeWatch = new MutationObserver(() => {
			const now = document.body.classList.contains('theme-light');
			if (now !== light) {
				light = now;
				soon();
			}
		});
		themeWatch.observe(document.body, { attributes: true, attributeFilter: ['class'] });
		this.plugin.register(() => themeWatch.disconnect());
		workspace.onLayoutReady(soon);
		this.plugin.register(() => {
			this.stopped = true;
			if (this.timer !== null) window.clearTimeout(this.timer);
			this.clearAll();
		});
	}

	private isOpen(file: TFile): boolean {
		return this.plugin.app.workspace.getLeavesOfType('markdown').some((l) => l.view instanceof MarkdownView && l.view.file?.path === file.path);
	}

	/** Redraw shortly: events come in bursts (a file open fires three), and a property edit fires on every pause. */
	schedule(): void {
		if (this.stopped) return;
		if (this.timer !== null) window.clearTimeout(this.timer);
		this.timer = window.setTimeout(() => {
			this.timer = null;
			void this.refresh();
		}, 150);
	}

	/** One pass at a time; a pass asked for while one runs runs once after it. */
	async refresh(): Promise<void> {
		if (this.running) {
			this.again = true;
			return;
		}
		this.running = true;
		try {
			// At most three passes back to back; anything asked for after that waits for the timer, so the app always gets a turn.
			let passes = 0;
			do {
				this.again = false;
				await this.pass();
			} while (this.again && !this.stopped && ++passes < 3);
		} catch (e) {
			console.error('OnlyWorlds: could not draw the mark', e);
		} finally {
			this.running = false;
			// Also after a throw: a pass asked for while this one ran is never lost.
			if (this.again && !this.stopped) this.schedule();
		}
	}

	private async pass(): Promise<void> {
		const seen = new Set<HTMLElement>();
		// Desktop only until the mark is walked on a phone (the SDK's bottom sheet against Obsidian mobile's navigation bar,
		// touch beside the title): a mobile vault draws none.
		if (this.plugin.settings.showWaymark && !Platform.isMobile) {
			for (const leaf of this.plugin.app.workspace.getLeavesOfType('markdown')) {
				try {
					const view = leaf.view;
					if (!(view instanceof MarkdownView) || !(view.file instanceof TFile)) continue;
					const file = view.file;
					const opts = await this.optionsFor(file, view.containerEl);
					if (this.stopped) return;
					// The read above awaits: the tab may now show another file, be closed, or the setting be off. Draw only
					// what was read for the file it still shows. Nothing is asked of the loop here: the change that moved the
					// tab fired its own event, which asks for the next pass (a pass asked for here looped on a detached tab).
					if (view.file !== file || !view.containerEl.isConnected || !this.plugin.settings.showWaymark) continue;
					const key = opts ? JSON.stringify(opts) : '';
					view.containerEl.querySelectorAll<HTMLElement>('.inline-title').forEach((title) => {
						if (title.closest(NOT_THE_VIEWS_TITLE)) return;
						seen.add(title);
						this.draw(title, opts, key);
					});
				} catch (e) {
					console.error('OnlyWorlds: could not draw the mark in a view', e);
				}
			}
		}
		if (this.stopped) return;
		for (const title of [...this.mounted.keys()]) {
			if (!seen.has(title)) this.unmount(title);
		}
	}

	/** The world's server block, read again only when its sidecar file changed. */
	private async serverOf(world: string): Promise<FolderSidecar['server']> {
		const stat = await this.plugin.app.vault.adapter.stat(sidecarPath(world));
		// The time and the size together: a storage with a coarse clock can keep the time across two quick writes.
		const stamp = stat ? `${stat.mtime}:${stat.size}` : 'none';
		const held = this.servers.get(world);
		if (held && held.stamp === stamp) return held.server;
		const server = stat ? (await readFolderSidecar(this.plugin.app, world)).server : undefined;
		this.servers.set(world, { stamp, server });
		return server;
	}

	private async optionsFor(file: TFile, viewEl: HTMLElement): Promise<MarkOptions | null> {
		const fm = this.plugin.app.metadataCache.getFileCache(file)?.frontmatter;
		const note = elementNoteType(file.path, fm);
		if (!note) return null;
		const server = await this.serverOf(note.worldName);
		const worldId = typeof server?.world?.id === 'string' ? server.world.id : '';
		return markOptionsFor({
			server,
			siteOrigin: V2_ORIGIN,
			worldFolder: note.worldName,
			type: note.category,
			frontmatter: fm,
			basename: file.basename,
			hiddenIds: this.plugin.settings.hiddenOnServer?.[worldId] ?? [],
			goneIds: [...(this.plugin.settings.deletedOnServer?.[worldId] ?? []), ...(this.plugin.settings.leftView?.[worldId] ?? [])],
			phone: Platform.isPhone,
			light: viewEl.doc.body.classList.contains('theme-light'),
		});
	}

	private draw(title: HTMLElement, opts: MarkOptions | null, key: string): void {
		if (this.stopped) return;
		const held = this.mounted.get(title);
		if (held && held.key === key && held.host.isConnected && title.nextElementSibling === held.host) {
			placeMark(title, held.host);
			return;
		}
		if (held) this.unmount(title);
		if (!opts) return;
		// Made in the title's own document (a popout window has its own), never with title.createSpan(): inside the title,
		// the menu's text would become part of the file's name.
		const host = title.doc.createElement('span');
		host.className = MARK_HOST_CLASS;
		title.after(host);
		let dispose: OwWaymark;
		try {
			dispose = mountWaymark(host, opts);
		} catch (e) {
			host.remove();
			console.error('OnlyWorlds: the mark refused this note', e);
			return;
		}
		// Placed again when the title's box changes (a pane resized, the line width, the title wrapping) and as it is typed
		// in. When Obsidian moves the title to the other mode's container, the host is left behind: a pass moves the mark.
		const place = () => {
			if (title.nextElementSibling !== host) this.schedule();
			else placeMark(title, host);
		};
		const watch = new (title.win as Window & typeof globalThis).ResizeObserver(place);
		watch.observe(title);
		title.addEventListener('input', place);
		this.mounted.set(title, { host, dispose, key, watch, onInput: place });
		placeMark(title, host);
	}

	private unmount(title: HTMLElement): void {
		const held = this.mounted.get(title);
		if (!held) return;
		this.mounted.delete(title);
		held.watch.disconnect();
		title.removeEventListener('input', held.onInput);
		try {
			held.dispose();
		} finally {
			held.host.remove();
		}
	}

	clearAll(): void {
		for (const title of [...this.mounted.keys()]) this.unmount(title);
	}
}
