/**
 * The renames the plugin makes itself (a pull renaming a note to the server's name, a Save giving a note its new name): the rename
 * listener (NameChanger) must not act on them. It sets the note's `name` to the new file name, and in a pull that is a second writer
 * beside the pull's own write of the whole note. A path is marked for the length of the rename call only; the listener asks at the top
 * of its handler, before any await, because the event fires inside the call.
 */
const own = new Set<string>();

/** Run `fn` (the rename call) with `newPath` marked as the plugin's own rename; the mark is gone when it ends, however it ends. */
export async function asOwnRename<T>(newPath: string | string[], fn: () => Promise<T>): Promise<T> {
	const paths = Array.isArray(newPath) ? newPath : [newPath]; // the path as given and as Obsidian normalizes it
	for (const p of paths) own.add(p);
	try {
		return await fn();
	} finally {
		for (const p of paths) own.delete(p);
	}
}

/** True while `path` is the target of a rename the plugin is making. */
export function isOwnRename(path: string): boolean {
	return own.has(path);
}
