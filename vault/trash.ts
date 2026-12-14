import type { App, TAbstractFile } from "obsidian";

/**
 * Move a note or a folder to the trash. `fileManager.trashFile` follows the
 * person's own trash setting, but Obsidian has it only from 1.6.6 and the
 * manifest's minAppVersion is older. Before it, `vault.trash(file, true)`:
 * the system trash, or the vault's `.trash` folder where the system trash is
 * not allowed. That older API cannot read the person's setting, so it always
 * takes a trash the file can be brought back from, never a permanent delete.
 */
export async function moveToTrash(app: App, file: TAbstractFile): Promise<void> {
	const fileManager = app.fileManager as Partial<App["fileManager"]>;
	if (typeof fileManager.trashFile === "function") {
		await app.fileManager.trashFile(file);
		return;
	}
	await app.vault.trash(file, true);
}
