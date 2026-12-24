import { App, MarkdownView, Plugin, TFile } from "obsidian";
import { parseElementPath } from "./element-file";

/**
 * An element note's Properties, without the wall of empty fields: the empty ones and the id sit behind one
 * line ("31 empty fields"), and one press shows them all.
 *
 * Display only. Nothing here writes to the vault: rows get the class `ow-folded` and styles.css hides them. A
 * field that holds something is not folded, and a row the person is in is never hidden (`:focus-within`), so
 * "Add property" and typing into a shown field work as before.
 *
 * The Properties DOM (`.metadata-property[data-property-key]`, `.metadata-add-button`) is not a public API.
 * Every step is guarded: if Obsidian changes it, the selectors match nothing and the panel is untouched.
 */

const FOLD_CLASS = "ow-fold";
const SHOW_CLASS = "ow-show-empty";
const ROW_CLASS = "ow-folded";
const TOGGLE_CLASS = "ow-fold-toggle";

const isEmpty = (v: unknown): boolean => v === null || v === undefined || v === "" || (Array.isArray(v) && v.length === 0);

/**
 * Which of a panel's rows fold, given their keys and the note's frontmatter. `count` is the empty fields; with
 * none, nothing folds (the id would be hidden with no line to show it).
 */
export function foldPlan(rowKeys: string[], frontmatter: Record<string, unknown> | null | undefined): { folded: Set<string>; count: number } {
	const folded = new Set<string>();
	if (!frontmatter) return { folded, count: 0 };
	const values = new Map(Object.entries(frontmatter).map(([k, v]) => [k.toLowerCase(), v]));
	for (const raw of rowKeys) {
		const key = raw.toLowerCase();
		if (key === "" || key === "name" || key === "id") continue;
		if (isEmpty(values.get(key))) folded.add(key);
	}
	const count = folded.size;
	if (count > 0 && rowKeys.some((k) => k.toLowerCase() === "id")) folded.add("id");
	return { folded, count };
}

export class FoldEmptyProperties {
	private observers = new Map<HTMLElement, MutationObserver>();
	private timer: number | null = null;
	private keyed = new WeakSet<HTMLElement>();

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

	refreshSoon(): void {
		if (this.timer !== null) window.clearTimeout(this.timer);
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
					if (!element || !file) {
						this.clear(panel);
						continue;
					}
					live.add(panel);
					this.keys(panel);
					// The same panel serves the next note of the tab: it starts folded.
					if (panel.getAttribute("data-ow-fold") !== file.path) {
						panel.setAttribute("data-ow-fold", file.path);
						panel.classList.remove(SHOW_CLASS);
					}
					this.mark(panel, file);
					this.observe(panel, file);
				}
			}
			for (const [panel, obs] of this.observers) {
				if (!live.has(panel) || !panel.isConnected) {
					obs.disconnect();
					this.observers.delete(panel);
				}
			}
		} catch (e) {
			console.warn("OnlyWorlds: folding empty fields skipped", e);
		}
	}

	/**
	 * The arrow keys walk the rows, and a folded row cannot take the focus: without this they stop dead above the
	 * first one. From a focused row, step over the folded ones; otherwise Obsidian's own handling runs.
	 */
	private keys(panel: HTMLElement): void {
		if (this.keyed.has(panel)) return;
		this.keyed.add(panel);
		this.plugin.registerDomEvent(panel, "keydown", (e: KeyboardEvent) => {
			const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
			const at = e.target as HTMLElement;
			if (!step || !panel.classList.contains(FOLD_CLASS)) return;
			const rows = Array.from(panel.querySelectorAll<HTMLElement>(".metadata-property"));
			// "Add property" stands below the rows: coming up from it starts past the last one.
			const fromAdd = step === -1 && !!at.classList?.contains("metadata-add-button");
			const from = fromAdd ? rows.length : rows.indexOf(at);
			if (from < 0) return;
			let to = from + step;
			while (rows[to] && rows[to].getClientRects().length === 0) to += step;
			if (to === from + step) return;
			e.preventDefault();
			e.stopPropagation();
			(rows[to] ?? (step === 1 ? panel.querySelector<HTMLElement>(".metadata-add-button") : null))?.focus();
		}, { capture: true });
	}

	/** Idempotent: it writes only what differs, so the observer it runs under settles. */
	private mark(panel: HTMLElement, file: TFile): void {
		const rows = Array.from(panel.querySelectorAll<HTMLElement>(".metadata-property[data-property-key]"));
		const keys = rows.map((r) => r.getAttribute("data-property-key") ?? "");
		const { folded, count } = foldPlan(keys, this.app.metadataCache.getFileCache(file)?.frontmatter);
		rows.forEach((row, i) => {
			const fold = folded.has(keys[i].toLowerCase());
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

	private observe(panel: HTMLElement, file: TFile): void {
		this.observers.get(panel)?.disconnect();
		const obs = new MutationObserver(() => this.mark(panel, file));
		obs.observe(panel, { childList: true, subtree: true });
		this.observers.set(panel, obs);
	}

	private clear(panel: HTMLElement): void {
		this.observers.get(panel)?.disconnect();
		this.observers.delete(panel);
		panel.querySelector(`.${TOGGLE_CLASS}`)?.remove();
		panel.classList.remove(FOLD_CLASS, SHOW_CLASS);
		panel.removeAttribute("data-ow-fold");
		for (const row of Array.from(panel.querySelectorAll<HTMLElement>(`.${ROW_CLASS}`))) row.classList.remove(ROW_CLASS);
	}

	private teardown(): void {
		if (this.timer !== null) window.clearTimeout(this.timer);
		for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
			if (!(leaf.view instanceof MarkdownView)) continue;
			for (const panel of Array.from(leaf.view.containerEl.querySelectorAll<HTMLElement>(".metadata-container"))) this.clear(panel);
		}
		for (const obs of this.observers.values()) obs.disconnect();
		this.observers.clear();
	}
}
