import { App, MarkdownView, Plugin, TFile } from "obsidian";
import { parseElementPath } from "./element-file";

/**
 * An element note's Properties, without the wall of empty fields: the empty ones and the id sit behind one
 * line ("31 empty fields"), and one press shows them all.
 *
 * Display only. Nothing here writes to the vault: rows get the class `ow-folded` and styles.css hides them.
 *
 * ★ The fold is for reading. Obsidian's property editor moves, selects and deletes by the rows it holds,
 * hidden or not, so the fold never tries to steer around them: the first key that walks or selects the rows,
 * a Shift+click, or a typed key that a folded row already has, OPENS it, before Obsidian acts. A row the
 * person has been in does not fold again while the note stays open. (A first build stepped the arrows over hidden rows itself: Delete could then remove rows
 * that were still selected above the fold, and Tab stuck.)
 *
 * The Properties DOM (`.metadata-property[data-property-key]`, `.metadata-add-button`) is not a public API.
 * Every step is guarded: if Obsidian changes it, the selectors match nothing and the panel is untouched.
 */

const FOLD_CLASS = "ow-fold";
const SHOW_CLASS = "ow-show-empty";
const ROW_CLASS = "ow-folded";
const TOGGLE_CLASS = "ow-fold-toggle";
const USED_ATTR = "data-ow-used";

/** Keys that walk, select or remove property rows when a row, not a text field, has the focus. */
const ROW_KEYS = new Set(["Tab", "ArrowUp", "ArrowDown", "Home", "End", "Delete", "Backspace", "j", "k"]);

const isEmpty = (v: unknown): boolean => v === null || v === undefined || v === "" || (Array.isArray(v) && v.length === 0);

/**
 * Which of a panel's rows fold, given their keys and the note's frontmatter. A key folds only when the
 * frontmatter holds it and every spelling of it (case aside) is empty. `count` is the empty fields; with none,
 * nothing folds (the id would be hidden with no line to show it).
 */
export function foldPlan(rowKeys: string[], frontmatter: Record<string, unknown> | null | undefined): { folded: Set<string>; count: number } {
	const folded = new Set<string>();
	if (!frontmatter) return { folded, count: 0 };
	const empty = new Map<string, boolean>();
	for (const [k, v] of Object.entries(frontmatter)) {
		const key = k.toLowerCase();
		empty.set(key, (empty.get(key) ?? true) && isEmpty(v));
	}
	for (const raw of rowKeys) {
		const key = raw.toLowerCase();
		if (key === "name" || key === "id") continue;
		if (empty.get(key) === true) folded.add(key);
	}
	const count = folded.size;
	if (count > 0 && rowKeys.some((k) => k.toLowerCase() === "id")) folded.add("id");
	return { folded, count };
}

interface Watch {
	observer: MutationObserver;
	listeners: AbortController;
}

export class FoldEmptyProperties {
	private watched = new Map<HTMLElement, Watch>();
	private timer: number | null = null;
	/** The note each panel was last folded for, as the file itself: a rename keeps the fold as it stands. */
	private shownFor = new WeakMap<HTMLElement, TFile>();

	constructor(private app: App, private plugin: Plugin, private enabled: () => boolean) {}

	register(): void {
		const soon = () => this.refreshSoon();
		this.plugin.registerEvent(this.app.workspace.on("file-open", soon));
		this.plugin.registerEvent(this.app.workspace.on("active-leaf-change", soon));
		this.plugin.registerEvent(this.app.workspace.on("layout-change", soon));
		this.plugin.registerEvent(this.app.metadataCache.on("changed", soon));
		this.app.workspace.onLayoutReady(soon);
		this.plugin.register(() => this.teardown());
	}

	/** A pending refresh is not pushed back by the next event: a long run of changes must not starve it. */
	refreshSoon(): void {
		if (this.timer !== null) return;
		this.timer = window.setTimeout(() => {
			this.timer = null;
			this.refresh();
		}, 50);
	}

	private refresh(): void {
		try {
			const live = new Set<HTMLElement>();
			for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
				const view = leaf.view;
				if (!(view instanceof MarkdownView)) continue;
				const file = view.file;
				const element = this.enabled() && file && parseElementPath(file.path);
				for (const panel of Array.from(view.containerEl.querySelectorAll<HTMLElement>(".metadata-container"))) {
					// An embedded note's panel is another note's, not this view's.
					if (panel.closest(".markdown-embed")) continue;
					if (!element) {
						this.clear(panel);
						continue;
					}
					live.add(panel);
					this.watch(panel, view);
					this.mark(panel, view.file);
				}
			}
			for (const panel of Array.from(this.watched.keys())) {
				if (!live.has(panel) || !panel.isConnected) this.unwatch(panel);
			}
		} catch (e) {
			console.warn("OnlyWorlds: folding empty fields skipped", e);
		}
	}

	private watch(panel: HTMLElement, view: MarkdownView): void {
		if (this.watched.has(panel)) return;
		// The file is read at each call: a tab that opens another note keeps its panel.
		const observer = new MutationObserver(() => this.mark(panel, view.file));
		observer.observe(panel, { childList: true, subtree: true });
		const listeners = new AbortController();
		const on = <K extends keyof HTMLElementEventMap>(type: K, fn: (e: HTMLElementEventMap[K]) => void) =>
			panel.addEventListener(type, fn, { capture: true, signal: listeners.signal });
		on("keydown", (e) => this.onKey(panel, e));
		// `click`, not `mousedown`: opening on the press would move a link out from under a Ctrl+click.
		on("click", (e) => {
			// Not on the fold line itself: its own click would close what this opened.
			if (e.shiftKey && !(e.target as HTMLElement).classList?.contains(TOGGLE_CLASS)) this.open(panel);
		});
		on("focusin", (e) => {
			(e.target as HTMLElement).closest?.(".metadata-property")?.setAttribute(USED_ATTR, "");
		});
		on("input", (e) => {
			const at = e.target as HTMLInputElement;
			// "Add property" naming a key a folded row has: Obsidian points at that row, so it must show.
			if (!at.classList?.contains("metadata-property-key-input")) return;
			const typed = at.value.trim().toLowerCase();
			const taken = Array.from(panel.querySelectorAll<HTMLElement>(`.${ROW_CLASS}`)).some((r) => r.getAttribute("data-property-key")?.toLowerCase() === typed);
			if (taken) this.open(panel);
		});
		this.watched.set(panel, { observer, listeners });
	}

	private onKey(panel: HTMLElement, e: KeyboardEvent): void {
		const at = e.target as HTMLElement;
		if (at.classList?.contains(TOGGLE_CLASS)) return;
		const typing = !!at.matches?.("input, textarea, [contenteditable='true']");
		const walks = typing ? e.key === "Tab" : ROW_KEYS.has(e.key) || e.ctrlKey || e.metaKey;
		if (walks && e.key !== "Control" && e.key !== "Meta") this.open(panel);
	}

	private open(panel: HTMLElement): void {
		if (!panel.classList.contains(FOLD_CLASS) || panel.classList.contains(SHOW_CLASS)) return;
		panel.classList.add(SHOW_CLASS);
		const toggle = panel.querySelector<HTMLElement>(`.${TOGGLE_CLASS}`);
		if (toggle) this.label(panel, toggle);
	}

	/** Idempotent: it writes only what differs, so the observer it runs under settles. */
	private mark(panel: HTMLElement, file: TFile | null): void {
		if (!file || !parseElementPath(file.path)) return;
		// The same panel serves the next note of the tab: it starts folded.
		if (this.shownFor.get(panel) !== file) {
			this.shownFor.set(panel, file);
			panel.classList.remove(SHOW_CLASS);
			for (const row of Array.from(panel.querySelectorAll<HTMLElement>(`[${USED_ATTR}]`))) row.removeAttribute(USED_ATTR);
		}
		const rows = Array.from(panel.querySelectorAll<HTMLElement>(".metadata-property[data-property-key]"));
		const keys = rows.map((r) => r.getAttribute("data-property-key") ?? "");
		const { folded, count } = foldPlan(keys, this.app.metadataCache.getFileCache(file)?.frontmatter);
		rows.forEach((row, i) => {
			const key = keys[i].toLowerCase();
			const fold = folded.has(key) && !row.hasAttribute(USED_ATTR);
			if (row.classList.contains(ROW_CLASS) !== fold) row.classList.toggle(ROW_CLASS, fold);
		});
		const addButton = panel.querySelector<HTMLElement>(".metadata-add-button");
		let toggle = panel.querySelector<HTMLElement>(`.${TOGGLE_CLASS}`);
		if (count === 0 || !addButton?.parentElement) {
			toggle?.remove();
			panel.classList.remove(FOLD_CLASS);
			return;
		}
		if (!toggle) {
			const made = addButton.parentElement.createEl("button", { cls: TOGGLE_CLASS });
			addButton.parentElement.insertBefore(made, addButton);
			made.addEventListener("click", () => {
				panel.classList.toggle(SHOW_CLASS);
				// "Hide empty fields" means all of them, the visited ones too.
				if (!panel.classList.contains(SHOW_CLASS)) {
					for (const row of Array.from(panel.querySelectorAll<HTMLElement>(`[${USED_ATTR}]`))) row.removeAttribute(USED_ATTR);
					this.mark(panel, this.shownFor.get(panel) ?? null);
				}
				this.label(panel, made);
			});
			toggle = made;
		}
		toggle.setAttribute("data-ow-count", String(count));
		this.label(panel, toggle);
		panel.classList.add(FOLD_CLASS);
	}

	private label(panel: HTMLElement, toggle: HTMLElement): void {
		const n = Number(toggle.getAttribute("data-ow-count"));
		const open = panel.classList.contains(SHOW_CLASS);
		const text = open ? "▾ Hide empty fields" : `▸ ${n} empty field${n === 1 ? "" : "s"}`;
		if (toggle.textContent !== text) toggle.textContent = text;
		toggle.setAttribute("aria-expanded", String(open));
	}

	private unwatch(panel: HTMLElement): void {
		const w = this.watched.get(panel);
		if (!w) return;
		w.observer.disconnect();
		w.listeners.abort();
		this.watched.delete(panel);
	}

	private clear(panel: HTMLElement): void {
		this.unwatch(panel);
		panel.querySelector(`.${TOGGLE_CLASS}`)?.remove();
		panel.classList.remove(FOLD_CLASS, SHOW_CLASS);
		this.shownFor.delete(panel);
		for (const row of Array.from(panel.querySelectorAll<HTMLElement>(`[${USED_ATTR}]`))) row.removeAttribute(USED_ATTR);
		for (const row of Array.from(panel.querySelectorAll<HTMLElement>(`.${ROW_CLASS}`))) row.classList.remove(ROW_CLASS);
	}

	private teardown(): void {
		if (this.timer !== null) window.clearTimeout(this.timer);
		for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
			if (!(leaf.view instanceof MarkdownView)) continue;
			for (const panel of Array.from(leaf.view.containerEl.querySelectorAll<HTMLElement>(".metadata-container"))) this.clear(panel);
		}
		for (const panel of Array.from(this.watched.keys())) this.unwatch(panel);
	}
}
