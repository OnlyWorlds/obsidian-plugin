import { OwAddressError, elementAddress, parseOwLink } from '@onlyworlds/sdk';

/**
 * The address of an element, and the way back from one: the pure half of the two address
 * commands (Commands/WaymarkCommands.ts). Nothing here touches Obsidian or the network, so
 * the test build compiles it. The spellings are the SDK's (one profile, written and read
 * by `elementAddress` and `parseOwLink`), never this file's own.
 */

/** What a user reads when the note's world has no key of its own and the vault holds more than one world. */
export const WORLD_NOT_TELLABLE = "This note's world has no key of its own, and this vault holds more than one world, so the plugin cannot tell which world the key in Settings opens. Add the world's key to its World.md, then try again.";

/**
 * May the key that was found be used to read this note's world id? Its own World.md key always;
 * the key in Settings only when the vault holds a single world (with two, it could be the other's).
 */
export function keyFitsWorld(resolved: { ownWorld: boolean }, worldsInVault: number): boolean {
	return resolved.ownWorld || worldsInVault <= 1;
}

/** What a user reads when a note has no element id yet. */
export const NOT_AN_ELEMENT = 'This note has no OnlyWorlds id yet. Save it once, then try again.';

/** A world that lives only in this vault has no page on the site. */
export const LOCAL_HAS_NO_PAGE = 'This world lives only in this vault, so it has no page on onlyworlds.com.';

/** The text is not an address of ours. */
export const NOT_AN_ADDRESS =
	'That is not an OnlyWorlds address. One looks like https://www.onlyworlds.com/w/<world>/<type>/<element>, or ow://<world>/<type>/<element>. '
	+ 'The address in your browser bar is not one: on the element\'s page, use the mark beside its name (Open with), then Copy link.';

/** The address names a whole world or a lens or moment of one, not a single element. */
export const NOT_ONE_ELEMENT = 'That address is not for one element.';

/** The element is not in this vault. */
export function noNoteFor(type: string): string {
	return `No note in this vault holds that ${type}.`;
}

/** The site's page for an element: the address profile's human form, from the world's id and the note's own. */
export function siteAddressOf(worldId: string, folderType: string, elementId: string): string {
	return elementAddress({ form: 'human', world: worldId, type: folderType.trim().toLowerCase(), id: elementId });
}

/** The element id a note's frontmatter holds, or null (no id yet, or not a string). */
export function noteIdOf(frontmatter: Record<string, unknown> | null | undefined): string | null {
	const id = frontmatter?.id;
	return typeof id === 'string' && id.trim() ? id.trim() : null;
}

export type ReadAddress = { ok: true; type: string; id: string } | { ok: false; reason: string };

/**
 * A paste that begins `www.onlyworlds.com/w/` (the address without its scheme, as a browser bar or a chat often
 * shows it) gains `https://` before it reaches the reader. Input hygiene, not a reading: the reader still refuses
 * http and every other host, and decides everything else.
 */
export function withScheme(text: string): string {
	const t = text.trim();
	return /^www\.onlyworlds\.com\/w\//i.test(t) ? `https://${t}` : text;
}

/**
 * One pasted address (either form: the site's page or the `ow://` text), read whole by the SDK.
 * A world's own address, or one that reads through a lens or at a moment, is not one element's.
 */
export function readAddress(text: string): ReadAddress {
	let reading;
	try {
		reading = parseOwLink(withScheme(text));
	} catch (e) {
		if (e instanceof OwAddressError) return { ok: false, reason: NOT_AN_ADDRESS };
		throw e;
	}
	if (!reading.type || !reading.id || reading.lens || reading.moment !== null) {
		return { ok: false, reason: NOT_ONE_ELEMENT };
	}
	return { ok: true, type: reading.type, id: reading.id };
}

export interface AddressedNote {
	path: string;
	/** The type its folder holds, as the folder is named (`Character`). */
	type: string;
	id: string;
}

/** The note that holds the element: by id, and of that type (an id alone is one element, the type guards a stray copy). */
export function pickNote(notes: AddressedNote[], wanted: { type: string; id: string }): AddressedNote | null {
	const type = wanted.type.toLowerCase();
	const id = wanted.id.toLowerCase();
	return notes.find((n) => n.id.toLowerCase() === id && n.type.trim().toLowerCase() === type) ?? null;
}

// ---------------------------------------------------------------------------
// The mark beside an element note's title: what `mountWaymark` is handed
// ---------------------------------------------------------------------------

/** The client name the plugin's sign-in sends; a tools row with this client would say "You are here". */
export const PLUGIN_CLIENT = 'obsidian';

/** What the mark of one note is drawn from, all read by the wiring (Listeners/WaymarkMark.ts). */
export interface MarkInputs {
	/** The world folder's sidecar server block: the origin a Download read from and `GET /world`'s body as served. */
	server: { server?: unknown; world?: Record<string, unknown> } | null | undefined;
	/** The origin the plugin speaks to (client-v2's `V2_ORIGIN`); a world pulled from any other has no mark. */
	siteOrigin: string;
	/** The world's folder name, the world's name when its body carries none. */
	worldFolder: string;
	/** The note's type as its place or its property decides (`Character`). */
	type: string;
	frontmatter: Record<string, unknown> | null | undefined;
	/** The note's file name without `.md`, its name when the frontmatter has none. */
	basename: string;
	/** The ids the world's owner hid from this reader (settings' `hiddenOnServer[worldId]`): the server answers them 404 to this reader, so no mark. */
	hiddenIds: readonly string[];
	/** The ids the server no longer serves to this reader: deleted there, or out of the reader's view (`deletedOnServer`, `leftView`). */
	goneIds: readonly string[];
	phone: boolean;
	/** True on Obsidian's light theme: the mark is drawn in its dark ink on paper. */
	light: boolean;
}

/** The options `mountWaymark` takes for one note, in the shape its declaration names. */
export interface MarkOptions {
	/** `x_names`, when the world's body holds them as an object, words the type in the menu (the SDK reads them). */
	world: { id: string; name: string; x_names?: Record<string, unknown> };
	element: { id: string; type: string; name: string; hidden?: true };
	reader: 'member';
	tool: string;
	browser: false;
	signedIn: null;
	phone: boolean;
	ground: 'dark' | 'paper';
}

/**
 * The mark's options for one note, or null when the note gets no mark: a world never pulled (made in the vault), one
 * pulled from another server, a note with no id, or an id or world id the address profile refuses. A note the server
 * has never answered for (no `created_at` or `change_seq`, the server's own fields that Download and a landed save
 * write: a note made here and not saved yet) or whose element it no longer serves (deleted, out of view) gets none
 * either: its page and every tool's link would find nothing. The plugin holds
 * the world by a key, so the reader is a member; a desktop app cannot see the browser's sign-in (`browser: false`,
 * `signedIn: null`), so a tool that needs an account says it opens in the browser. An element its owner hid from
 * this reader gets no mark (the server answers it 404 to this reader); a note's own `hidden: true` carries `hidden`,
 * so a tool that skips hidden elements is not offered.
 */
export function markOptionsFor(i: MarkInputs): MarkOptions | null {
	const server = i.server;
	if (!server || typeof server.server !== 'string' || server.server.replace(/\/+$/, '') !== i.siteOrigin) return null;
	const body = server.world;
	const worldId = typeof body?.id === 'string' ? body.id.trim() : '';
	const id = noteIdOf(i.frontmatter);
	if (!worldId || !id) return null;
	const fm = i.frontmatter ?? {};
	if (fm.created_at == null && fm.change_seq == null) return null;
	if ([...i.goneIds, ...i.hiddenIds].some((g) => g.toLowerCase() === id.toLowerCase())) return null;
	try {
		siteAddressOf(worldId, i.type, id);
	} catch (e) {
		if (e instanceof OwAddressError) return null;
		throw e;
	}
	const worldName = typeof body?.name === 'string' && body.name.trim() ? body.name.trim() : i.worldFolder;
	const fmName = i.frontmatter?.name;
	const name = typeof fmName === 'string' && fmName.trim() ? fmName.trim() : i.basename;
	const lowerId = id.toLowerCase();
	// The SDK reads an element id in lower case only (its openersFor gives no rows for one in capitals), as every address does.
	const element: MarkOptions['element'] = { id: lowerId, type: i.type.trim().toLowerCase(), name };
	// The note's own boolean `hidden` is the element's hidden mark as its owner sees it (kept in front matter:
	// vault/element-file.ts): a tool that skips hidden elements is not offered.
	if (fm.hidden === true) element.hidden = true;
	const xn = body?.x_names;
	const xNames = xn && typeof xn === 'object' && !Array.isArray(xn) ? (xn as Record<string, unknown>) : null;
	return {
		world: xNames ? { id: worldId, name: worldName, x_names: xNames } : { id: worldId, name: worldName },
		element,
		reader: 'member',
		tool: PLUGIN_CLIENT,
		browser: false,
		signedIn: null,
		phone: i.phone,
		ground: i.light ? 'paper' : 'dark',
	};
}
