import { App, Notice, Platform } from "obsidian";
import { ExportFolderCommand, ExportReportModal, WorldPickModal } from "./ExportFolderCommand";
import { HAND_OVER_MS, worldFileName } from "../web/see-on-web-core";
import type { HandOver } from "../web/see-on-web-server";

/**
 * Open an address in the system's browser. `_external` is the name Obsidian's own "Open in default browser" uses: with
 * any other name an http address goes to Obsidian's Web viewer when that core plugin is on.
 */
export function openInSystemBrowser(url: string): void {
	window.open(url, "_external");
}

/**
 * See it on the web: hand a world to bring.onlyworlds.com in the person's browser, with no upload.
 *
 * The world is packed by the folder export (ExportFolderCommand.worldFile: the same notes, the same refusals), served
 * once on 127.0.0.1 (web/see-on-web-server.ts) and passed on by the page there. Desktop only: a phone has no listener,
 * so the command is not offered on one and Node's http is never loaded.
 */
export class SeeOnWebCommand {
	private live: HandOver | null = null;
	/** Counts the runs, and `stop` moves it: a run that was overtaken while it packed or bound opens nothing. */
	private run = 0;

	constructor(private app: App, private exporter: ExportFolderCommand, private open: (url: string) => void = openInSystemBrowser) {}

	/** Obsidian's checkCallback: absent from the palette on mobile. */
	check(checking: boolean): boolean {
		if (Platform.isMobile) return false;
		if (!checking) this.execute();
		return true;
	}

	execute(): void {
		const worlds = this.exporter.getWorldFolders();
		if (worlds.length === 0) {
			new Notice("No OnlyWorlds worlds found in this vault.");
			return;
		}
		if (worlds.length === 1) {
			void this.show(worlds[0]);
			return;
		}
		new WorldPickModal(this.app, worlds, (world) => void this.show(world), {
			title: "See it on the web",
			text: "Pick a world to open in your browser.",
			button: "Open",
		}).open();
	}

	async show(world: string): Promise<void> {
		if (Platform.isMobile) return;
		this.stop(); // one world at a time: an earlier address closes
		const run = this.run;
		const packed = await this.exporter.worldFile(world);
		if (!packed) return;
		const leftOut = packed.failed.length + packed.linkLines.length + packed.hidden;
		let live: HandOver;
		try {
			const { serveWorld } = await import("../web/see-on-web-server");
			live = await serveWorld({ bytes: packed.bytes, name: worldFileName(world), leftOut }, { timeoutMs: HAND_OVER_MS });
		} catch (e) {
			new Notice(`${world} was not opened in your browser: no local address could be opened (${e instanceof Error ? e.message : String(e)}).`, 10000);
			return;
		}
		if (run !== this.run) { // stopped, or overtaken by a later run, while this one packed
			live.close();
			return;
		}
		this.live = live;
		void live.done.then(() => {
			if (this.live === live) this.live = null;
		});
		this.open(live.url);
		new Notice(`${world} is ready in your browser.`);
		if (leftOut > 0 || (packed.records?.leftOut.length ?? 0) > 0) ExportReportModal.forWeb(this.app, world, packed).open();
	}

	/** Close the local address, on unload and before another run. */
	stop(): void {
		this.run++;
		this.live?.close();
		this.live = null;
	}
}
