/**
 * The hidden mark on a create (keel #3284: the world file now says which elements were hidden; docs "Creating an element
 * hidden"). A note holding the boolean `hidden: true` creates its element hidden, in the create's own transaction, so what its
 * source kept private never shows, even for a moment, to a reader who cannot see hidden elements.
 *
 * Only a create carries it. A PATCH never does (keel ignores it there, and an existing element is hidden and unhidden only by
 * its own route), so the mark is added at the three places that create (Upload world's /bulk, Save's single create, Save's
 * create-first /bulk) and nowhere else. `false`, a person's own `hidden: text` and an absent key send nothing: an open create
 * is the default, and `hidden: false` on the wire would be a second way to say it. No Obsidian import, so the tests reach it.
 */

/** The element as a create sends it: with `hidden: true` when the note holds the mark, else the same object. */
export function withCreateMark<T extends Record<string, unknown>>(element: T, hidden: unknown): T | (T & { hidden: true }) {
	return hidden === true ? { ...element, hidden: true } : element;
}

/**
 * Why keel refused a create's `hidden: true`, in the plugin's words, or null when the refusal is something else.
 * `403 hidden_not_allowed`: only the world's owner or a co-builder creates a hidden element, so a contributor's or a guest's key
 * is refused that element (the rest of the batch is the batch's own answer). `422` with `param` `hidden`: the server has the
 * hidden mark switched off. Either way nothing was created; the note keeps its mark.
 */
export function hiddenCreateWhy(code: unknown, param: unknown, status?: unknown): string | null {
	if (code === "hidden_not_allowed") {
		return "it is marked hidden, and only the world's owner or a co-builder can create a hidden element: with this key it was not created. Ask the owner, or remove the hidden property to create it open (everyone in the world then sees it)";
	}
	if (param === "hidden" && (status === 422 || code === "invalid_request")) {
		return "it is marked hidden, and onlyworlds.com does not take hidden elements right now: it was not created. Try again later, or remove the hidden property to create it open (everyone in the world then sees it)";
	}
	return null;
}
