import { App, Notice, TFile, normalizePath } from 'obsidian';
import type OnlyWorldsPlugin from '../main';
import { elementNotesNamed, sameButForLinkSpelling, elementNoteType, likelyMisnamedMessage, noteIdIn, ownConflictMessage, trimmedCreateRefusal, parseRawFrontmatter, flushOpenEditors, readElement, readRefusal, renderElementNote, withOneCopy } from '../vault/element-file';
import type { LinkPlan } from '../vault/same-name-links';
import { LOCAL_WORLD_SYNC_MESSAGE, READ_ONLY_WORLD_MESSAGE, resolveWorldKey } from '../vault/world-key';
import { categoryOfFolder, isNoteNameFor, sanitizeFileName, WorldService } from '../Scripts/WorldService';
import { isUnderElements, mayBeElementNote } from '../vault/category-folder';
import { bulkSlotWhy, isStaleWrite, toV2Payload, V2ApiError } from '../client-v2';
import { withCreateMark, hiddenCreateWhy } from '../vault/hidden-create-core';
import { changeSeqOf, heldKey, PASTED_SEQ, readChangeSeqIndex, recordChangeSeqs } from '../vault/change-seq-index';
import { readServedLensNotes, recordServedLensNotes } from '../vault/served-lens-notes';
import { keysToRecord, lensAsKept, noteKeysOf, withNoteNulls } from '../vault/served-lens-notes-core';
import { readHeldLinks, recordHeldLinks } from '../vault/held-links';
import { entryToRecord, heldAt, heldBackDiffering, keepUnsent, withoutUnchangedLinks, withWorldHolds } from '../vault/held-links-core';
import { groupKeysById, groupMarkEntries, markKey, noteMark, sameUpToLayout, valueMark } from '../vault/note-mark-core';
import { staleSaveMessage, unguardedSaveMessage } from '../sync/stale-save';
import { carriesServerFields, dependsOnKeptMessage, diffPayload, GENERIC_PAIR_KEYS, getCategorySchema, holdsGroup, holdsTrimMark, isOldSpanNote, keepServerEscapes, LEFT_OUT_SEAL_KEY, leftOutSealOf, withGroupCleared, withLeftOutSeal, withServerFieldLines } from '../vault/element-transform';
import { CreateFirstModal, cannotTellLine, type CannotTellReason, type CreateFirstItem } from '../Modals/CreateFirstModal';
import { forgetDeleted, readDeletedOnServer, storedDeleted, type DeletedListClient, type DeletedView } from '../sync/deleted-on-server';
import { HIDDEN_NOT_SAVED, LEFT_VIEW_NOT_SAVED, isHiddenId, isLeftViewId, isStubNote } from '../sync/hidden-on-server';
import { KNOWN_OF_NOT_SAVED, LAST_KNOWN_NOT_SAVED, isLastKnownId } from '../sync/known-of';
import { confirm } from '../Modals/ConfirmModal';
import { chooseCopy } from '../Modals/ChooseCopyModal';
import { keepCopy } from '../vault/kept-copy';
import { asOwnRename } from '../vault/own-renames';

// Define the structure for element data (adapt as needed based on actual fields)
interface ElementData {
    id?: string; // ID is handled separately for the URL path
    name?: string;
    [key: string]: unknown; // Allow other fields
}

// Define the structure for world file data (adapt as needed)
interface WorldFileData {
    api_key?: string;
    [key: string]: unknown;
}

/**
 * What a save did. `ok` is true only when the server holds the note's state
 * afterwards (created, updated, or already equal); every early return and every
 * refused call is `ok: false` with the reason the user was shown. Auto-sync sets
 * its status from this — a failure must never end on "synced".
 */
export type SaveResult =
    | { ok: true; outcome: 'created' | 'updated' | 'unchanged' }
    /** `local`: nothing is wrong, the note is never sent (a known-of note): auto-sync stays idle. */
    | { ok: false; reason: string; local?: true; pinCancelled?: true };

/**
 * The Notice for [[links]] a save left out because no element id answers
 * them: a name no note of this world carries, or a note this field cannot
 * link (no id yet, or another type than the field takes). `noteNames` holds
 * the world's note file names in lower case. Round C, 10: it named "Export
 * World", which resolves links the same way and so never helps.
 */
export function unresolvedLinksMessage(links: string[], noteNames: Set<string>, oldLayout = false): string {
    const leaf = (l: string) => l.slice(l.lastIndexOf('/') + 1).replace(/\.md$/i, '').toLowerCase();
    const list = (xs: string[]) => xs.slice(0, 3).join(', ') + (xs.length > 3 ? ` +${xs.length - 3} more` : '');
    const missing = links.filter((l) => !noteNames.has(leaf(l)));
    const noted = links.filter((l) => noteNames.has(leaf(l)));
    const parts = [`Not saved to those links: ${list(links)}.`];
    if (missing.length) parts.push(`No note in this world is named ${list(missing)}: create it or correct the link.`);
    // A note in the old layout resolves only links to notes that have front matter, so beside another old-layout
    // note saving again never helps. No command is named: each one that rewrites such a note can drop a link.
    const stuck = oldLayout && noted.length > 0;
    if (stuck) parts.push(`This note is in the old layout and cannot link ${list(noted)}; the link on onlyworlds.com is left as it is.`);
    else if (noted.length) parts.push(`${list(noted)} ${noted.length === 1 ? 'has a note' : 'have notes'} with no element id yet, or of another type than the field takes.`);
    if (!stuck || missing.length) parts.push('Then save again.');
    return parts.join(' ');
}

/**
 * The Notice for links left out because their name matches several types, or (`typeless`) because the note names a target and its
 * Element type section is blank or missing: keel takes a generic link's type and target both or neither, so neither goes.
 */
export function ambiguousLinksMessage(links: string[], typeless: Array<{ note: string; target: string }> = []): string {
    const names = [...new Set(links)];
    const list = (xs: string[]) => xs.slice(0, 3).join(', ') + (xs.length > 3 ? ` +${xs.length - 3} more` : '');
    if (typeless.length === 0) {
        return `Not saved to those links: ${list(names)}. ` +
            `${names.length === 1 ? 'That name matches' : 'Those names match'} notes of more than one type — ` +
            `rename one of the notes, then save again.`;
    }
    // Each typeless target accounts for one entry of `links`; what is left matches several types.
    const rest = [...links];
    for (const t of typeless) {
        const at = rest.indexOf(t.target);
        if (at >= 0) rest.splice(at, 1);
    }
    const several = [...new Set(rest)];
    const shown = names.filter((n) => several.includes(n) || typeless.some((t) => t.target === n)).map((n) => (n === 'its target' ? 'a target given by id' : n));
    const parts = [`Not saved to those links: ${list(shown)}.`];
    if (several.length) parts.push(`${list(several)} ${several.length === 1 ? 'matches' : 'match'} notes of more than one type — rename one of the notes.`);
    const notes = [...new Set(typeless.map((t) => t.note))];
    const one = typeless.length === 1 ? typeless[0] : null;
    parts.push(one
        ? `The note "${one.note}" links ${one.target === 'its target' ? 'a target' : one.target}, but its Element type section does not name a type: write one there (for example character).`
        : `The notes ${list(notes.map((n) => `"${n}"`))} link a target but their Element type sections do not name a type: write one in each (for example character).`);
    parts.push('Then save again.');
    return parts.join(' ');
}

/**
 * What the create-first walk found: the targets to create, in order, and
 * those left out because the change feed reported them deleted.
 */
interface CreateFirstPlan {
    firsts: PendingCreate[];
    leftOut: CreateFirstItem[];
    /** More than MAX_CREATE_FIRST targets: none is created. */
    overflow?: boolean;
    /** This device cannot tell a never-uploaded note from a deleted one (the feed read failed, the server was restored, or keel asks for a re-read). */
    cannotTell?: boolean;
    cannotTellReason?: CannotTellReason;
    /** The ids of `leftOut`: stripped from this save's link fields. */
    leftOutIds?: string[];
    /** A target that cannot be sent whole (an unclosed code fence): nothing is created or saved, and this says why. */
    refused?: string;
    /** Targets created first whose own [[links]] no element id answers, each with those links (round C, 14). */
    targetLinks?: string[];
}

const NO_PLAN: CreateFirstPlan = { firsts: [], leftOut: [] };

/** The world id the key names, "" when it cannot be read (a 410's recreate takes it off the deleted list). */
async function worldIdOf(client: { getWorld(): Promise<Record<string, unknown>> }): Promise<string> {
    try {
        const id = (await client.getWorld()).id;
        return typeof id === 'string' ? id : '';
    } catch {
        return '';
    }
}

/** Note path and key of each likely-misnamed key auto-sync has named this session (round C, 4). */
const misnamedShown = new Set<string>();
/** Notes whose trim-mark notice auto-sync has shown this session (a manual Save always shows it). */
const trimmedShown = new Set<string>();
/** Notes auto-sync has told this session that a note with the trim mark is never created (a manual Save always tells). */
const trimmedCreateShown = new Set<string>();
/** Notes whose create keel refused for the hidden mark, said once a session by auto-sync (the refusal stands until the person acts). */
const hiddenCreateShown = new Set<string>();

/** Note paths whose read refusal (readRefusal: an unclosed fence, a heading twice) auto-sync has shown this session (the fix round, item 1). */
const readRefusalShown = new Set<string>();
/** Notes whose id another note holds, said once a session per note by auto-sync. */
const duplicateShown = new Set<string>();

/** Note paths whose kept Depends on lines auto-sync has named this session. */
const dependsOnShown = new Set<string>();
/** Per note, the targets with no type that auto-sync has named this session: said once per note and target, not at every pause in typing. */
const typelessShown = new Map<string, string>();

/** Note paths whose hidden refusal auto-sync has shown this session. */
const hiddenShown = new Set<string>();

/** Note paths whose left-view refusal auto-sync has shown this session. */
const leftViewShown = new Set<string>();

/** Note paths whose known-of notice auto-sync has shown this session. */
const knownOfShown = new Set<string>();

/**
 * Element ids whose stale-save notice auto-sync has shown this session:
 * once per element, not at every pause; a save of that
 * element that lands clears it, so a later conflict is said again.
 */
const staleShown = new Set<string>();

/** Element ids whose unguarded first save (no recorded change_seq) has been said this session. */
const unguardedShown = new Set<string>();

/** Per note path, the save running now: the next save of that note waits for it. */
const saveChains = new Map<TFile | null, Promise<void>>();

// Element ids whose new name auto-sync saved without renaming the note live
// in the plugin's data (settings.pendingRenames, per world folder), so the
// next Save Element renames the note, even when nothing else changed and
// after a restart (the fix round, item 6: N7).

/** What auto-sync adds to its saved notice when the note keeps its old name. */
const KEEPS_OLD_NAME = ' The note keeps its old name; Save element renames it.';

/** Why a save stopped before its creates: a target refused, past the cap, or the dialog cancelled. */
function stopMessage(plan: CreateFirstPlan): string {
    if (plan.refused) return `${plan.refused} Nothing was created or saved.`;
    return plan.overflow ? OVERFLOW_MESSAGE : CANCELLED_MESSAGE;
}

/** The most link targets one save creates first. */
const MAX_CREATE_FIRST = 50;

/** Past the cap: nothing is created, Upload World sends the group. */
const OVERFLOW_MESSAGE =
    `More than ${MAX_CREATE_FIRST} linked notes are not on onlyworlds.com yet, so nothing was created or saved. ` +
    'Run Upload world to send them all, then save this note again.';

/** What a cancelled create-first dialog leaves the user with. */
const CANCELLED_MESSAGE = 'Save cancelled: nothing was created or saved.';

/** A local note created before the note that links to it. */
interface PendingCreate {
    type: string;
    id: string;
    name: string;
    payload: Record<string, unknown>;
    /** The note holds `hidden: true`: its create sends the mark (hidden-create-core.ts). */
    hidden?: true;
}

/** "Created Location "Vallaki", Trait "Brave" first." — what a save created before the note itself. */
export function createdFirstMessage(firsts: { type: string; name: string }[]): string {
    const shown = firsts.slice(0, 3).map((f) => `${capitalize(f.type)} "${f.name}"`).join(', ');
    const more = firsts.length > 3 ? ` +${firsts.length - 3} more` : '';
    return `Created ${shown}${more} first.`;
}

/** What a save adds to its notice about the create-first batch: replaced ids and targets' links left out (round C, 14). */
function createFirstNotes(replaced: string[], plan: CreateFirstPlan): string {
    const parts: string[] = [];
    if (replaced.length > 0) {
        const one = replaced.length === 1;
        parts.push(
            `${replaced.join(', ')} ${one ? 'was' : 'were'} already on onlyworlds.com (made meanwhile, perhaps on another device) ` +
            `and ${one ? 'was' : 'were'} replaced by ${one ? 'its note' : 'their notes'} here.`
        );
    }
    if (plan.targetLinks?.length) {
        parts.push(`Links not sent, as no element id answers them: ${plan.targetLinks.join('; ')}. Fix them and save those notes.`);
    }
    return parts.length ? ` ${parts.join(' ')}` : '';
}

/**
 * Auto-sync's addition to keel's refusal of a link to an element it does not
 * have (400 invalid_link, elements/resolve.py): the manual Save creates such
 * targets first, auto-sync never does.
 */
function missingLinkHint(error: unknown, manual: boolean): string {
    if (manual || !(error instanceof V2ApiError) || error.code !== 'invalid_link') return '';
    return ' A link names an element onlyworlds.com does not have: Save element creates it first if it is new, or leaves it out if it was deleted there.';
}

function capitalize(s: string): string {
    return s.charAt(0).toUpperCase() + s.slice(1);
}

/** The element ids a payload's link fields hold, by its type's schema; `keep` filters by field and id. */
function linkIdsOf(
    type: string,
    payload: Record<string, unknown>,
    keep?: (key: string, id: string) => boolean
): string[] {
    const schema = getCategorySchema(type);
    if (!schema) return [];
    const ids: string[] = [];
    for (const [key, value] of Object.entries(payload)) {
        const def = schema[key];
        if (!def || (def.type !== 'single_link' && def.type !== 'multi_link')) continue;
        for (const v of Array.isArray(value) ? value : [value]) {
            if (typeof v === 'string' && v && (!keep || keep(key, v))) ids.push(v);
        }
    }
    return ids;
}

/**
 * `fields` with the given element ids taken out of its link fields: a single
 * link holding one is dropped from the payload (the server keeps its value), a
 * multi-link loses it from its list. Other fields are untouched, except that a generic link's pair (`element_type` and `element_id`) goes
 * whole when its id is dropped: keel refuses one half alone, so a PATCH carrying the type by itself would fail the note's other edits too.
 */
export function withoutLinks(type: string, fields: Record<string, unknown>, ids: string[] | undefined): Record<string, unknown> {
    if (!ids || ids.length === 0) return fields;
    const drop = new Set(ids);
    const schema = getCategorySchema(type);
    const out: Record<string, unknown> = {};
    let pairDropped = false;
    for (const [key, value] of Object.entries(fields)) {
        const def = schema?.[key];
        if (def?.type === 'single_link' && typeof value === 'string' && drop.has(value)) {
            if (GENERIC_PAIR_KEYS.has(key)) pairDropped = true;
            continue;
        }
        out[key] = def?.type === 'multi_link' && Array.isArray(value)
            ? value.filter((v) => !(typeof v === 'string' && drop.has(v)))
            : value;
    }
    if (pairDropped) for (const key of GENERIC_PAIR_KEYS) delete out[key];
    return out;
}

/**
 * The walk's targets with every left-out id taken out of their own links, at
 * the last moment before the /bulk: an id is left out wherever the walk met
 * it, and a later sibling can add one after a target was found (once,
 * Barovia went with deleted Vallaki's id and sank Ireena's save).
 */
function strippedFirsts(plan: CreateFirstPlan): PendingCreate[] {
    return plan.firsts.map((f) => ({ ...f, payload: withoutLinks(f.type, f.payload, plan.leftOutIds) }));
}

/** What a save says when a field the note's trim mark names differs from the world's: it was not sent (servedTrimmedFields). */
export function trimmedNotSentMessage(label: string, fields: string[]): string {
    const list = fields.map((f) => `"${f}"`).join(' and ');
    const them = fields.length === 1 ? 'it' : 'them';
    return `${label}: ${list} not sent. You were shown ${them} with someone hidden from you, so onlyworlds.com keeps its own; Download world to see what it holds now.`;
}

/** The notice for links a save left out because their targets were deleted (N5) or hidden by the world's owner. */
function leftOutNotice(plan: CreateFirstPlan): void {
    const say = (items: CreateFirstItem[], why: string) => {
        if (items.length === 0) return;
        const lines = items.map((i) => `${capitalize(i.type)} "${i.name}"`).join(', ');
        new Notice(`${lines} ${items.length === 1 ? 'was' : 'were'} ${why}: the link is left out of this save, and the note keeps it.`, 12000);
    };
    say(plan.leftOut.filter((i) => !i.hidden && !i.leftView), 'deleted on onlyworlds.com');
    say(plan.leftOut.filter((i) => i.hidden), "hidden by the world's owner");
    say(plan.leftOut.filter((i) => i.leftView), 'no longer in your view');
}

/**
 * `{ hidden: true }` for an id the world's owner hid, `{ leftView: true }` for
 * one a role reset left out of view, else nothing: a deleted item keeps its
 * shape.
 */
function hiddenMark(hidden: Set<string> | undefined, id: string, leftView?: Set<string>): { hidden?: true; leftView?: true } {
    if (hidden?.has(id)) return { hidden: true };
    return leftView?.has(id) ? { leftView: true } : {};
}

/** True when a server link value (an id, a list of ids, or stubs) already holds `id`. */
function linkHolds(value: unknown, id: string): boolean {
    const holds = (v: unknown) => v === id || (!!v && typeof v === 'object' && (v as { id?: unknown }).id === id);
    return Array.isArray(value) ? value.some(holds) : holds(value);
}

export class SaveElementCommand {
    app: App;
    plugin: OnlyWorldsPlugin;

    constructor(app: App, plugin: OnlyWorldsPlugin) {
        this.app = app;
        this.plugin = plugin;
    }

    /**
     * Save ONE note to the server. The caller names the note: the Save command
     * passes the active file, auto-sync passes the file whose timer fired.
     *
     * ⚑ Never read `workspace.getActiveFile()` in here. Auto-sync used to swap
     * the active note and let this method read it back; timers for several
     * notes edited in the same second then all saved whichever note was active
     * (one id hit ten times, seven never).
     */
    async execute(activeFile: TFile | null, opts: { manual?: boolean } = {}): Promise<SaveResult> {
        // One save of a note at a time: a second save of a
        // note whose PATCH is still in flight (the person's Save element over
        // auto-sync's, or the next pause's) waits for it, then reads the
        // change_seq it recorded. Otherwise both read the same number and the
        // second is refused as stale over the person's own write.
        // The note is the file, not its path: Obsidian keeps the same TFile through a rename.
        const key = activeFile instanceof TFile ? activeFile : null;
        const run = (saveChains.get(key) ?? Promise.resolve()).then(() => this.saveOne(activeFile, opts));
        const tail = run.then(() => undefined, () => undefined);
        saveChains.set(key, tail);
        try {
            return await run;
        } finally {
            if (saveChains.get(key) === tail) saveChains.delete(key);
        }
    }

    private async saveOne(activeFile: TFile | null, opts: { manual?: boolean }): Promise<SaveResult> {
        // The Save Element command passes manual; auto-sync never does. Only a
        // manual save creates link targets first (row 8).
        const manual = opts.manual === true;
        if (!activeFile || !(activeFile instanceof TFile)) {
            return this.fail("No active file selected or it's not a valid file.");
        }

        // 1. Validate Path and Extract Info. The note is read once, and its id,
        // type and name come from those bytes, never the metadata cache: a cache
        // that still holds an id the note no longer carries would send the new
        // text under that id.
        // ★ The change numbers are read BEFORE the text that is sent (as Upload does). This save sends the number as If-Match: read
        // after the text, across the PIN prompt and the client, it could be the number a pull recorded meanwhile, paired with the
        // text from before that pull, and the old text would go over what the pull brought. Read first, a pull in between leaves
        // the number old and the save is refused as stale.
        const placed = await this.extractPathInfo(activeFile.path, await this.app.vault.read(activeFile));
        if (!placed) {
            return this.fail("The current file is not a valid OnlyWorlds element note.");
        }
        const seqIndex = await readChangeSeqIndex(this.app, placed.worldName);
        // Read with the numbers, before the text: the keys a lens note held when it was last pulled or saved (served-lens-notes-core.ts).
        const servedAll = await readServedLensNotes(this.app, placed.worldName);
        // And the ids each link field held then (held-links-core.ts): a field the note still holds as it was pulled or saved is not sent.
        const heldAll = await readHeldLinks(this.app, placed.worldName);
        const content = await this.app.vault.read(activeFile);
        const pathInfo = await this.extractPathInfo(activeFile.path, content);
        if (!pathInfo || pathInfo.worldName !== placed.worldName) {
            return this.fail("The current file is not a valid OnlyWorlds element note.");
        }
        const { worldName, category } = pathInfo;

        // 2. Read the note with the one reader: front matter, or an old span note by its one grammar.
        let elementData: ElementData | null = null;
        const v2 = await readElement(this.app, activeFile, { content });
        if (v2?.id && (isHiddenId(this.plugin.settings, v2.id) || isStubNote(content))) return this.hiddenRefusal(activeFile, manual);
        // Two notes holding one id are both refused, by note (the Markdown profile, sentence 1): neither is the element's to choose.
        const twin = v2?.id ? await this.otherNoteHolding(worldName, v2.id, activeFile.path) : null;
        if (twin) {
            const reason = `${v2!.name} not saved: ${twin.replace(/^OnlyWorlds\/Worlds\/[^/]+\//i, '')} holds the same id. Keep one of the two notes, then try again.`;
            if (!manual && duplicateShown.has(activeFile.path)) return { ok: false, reason };
            if (!manual) duplicateShown.add(activeFile.path);
            return this.fail(reason, 15000);
        }
        // A known-of note is never sent, by any path (the folder spec §4.4
        // rule 3): before any read of the server, so no create,
        // re-create or update can follow.
        if (v2?.knownOf) return this.knownOfRefusal(activeFile, manual);
        // A whole note kept as last known: keel serves its element as a stub
        // now, and a diff against that stub would read its blanks as values
        // (rule 2). Refused up front, as a known-of note is.
        if (v2?.id && isLastKnownId(this.plugin.settings, v2.id)) return this.knownOfRefusal(activeFile, manual, LAST_KNOWN_NOT_SAVED);
        if (v2 && v2.id) {
            // A fence that never closes swallowed the sections after it (round
            // C, 1), or a field's heading typed twice keeps only the last
            // section: the note is refused, never sent cut short, by the one
            // check every sending reader asks (readRefusal).
            // Auto-sync says it once a session per note, not at every pause;
            // the status bar still shows the error (the fix round, item 1).
            const refusal = readRefusal(v2, v2.name, 'not saved', 'Nothing was sent.');
            if (refusal) {
                // A key held twice is the one refusal Save element can mend, by asking the person; auto-sync never asks.
                if (manual && v2.twinTexts && !readRefusal({ ...v2, twinTexts: undefined }, v2.name)) {
                    const mended = await this.keepOneCopy(activeFile, content, v2.twinTexts, v2.name, worldName);
                    if (mended !== true) return this.fail(mended, 15000);
                    return this.saveOne(activeFile, opts);
                }
                if (!manual && readRefusalShown.has(activeFile.path)) return { ok: false, reason: refusal };
                if (!manual) readRefusalShown.add(activeFile.path);
                return this.fail(refusal, 15000);
            }
            // A name the note holds as a property and again inside its own
            // x_properties: refused by name, never sent with one of the two picked.
            if (v2.ownConflicts) return this.fail(ownConflictMessage(v2.name, v2.ownConflicts), 15000);
            elementData = { id: v2.id, ...v2.fields };
            // A key one slip from a link field went out as x_<key>: say which
            // field it likely meant, correct nothing (round C, 4). Auto-sync
            // says it once a session per note and key, not at every pause.
            const slips = (v2.likelyMisnamed ?? []).filter((s) => {
                if (manual) return true;
                const seen = `${activeFile.path}|${s.key}`;
                if (misnamedShown.has(seen)) return false;
                misnamedShown.add(seen);
                return true;
            });
            if (slips.length > 0) new Notice(likelyMisnamedMessage(v2.category, slips), 12000);
            // Lines a person wrote under the generated `### Depends on`: never
            // sent, kept in the note, and said, never dropped without a word.
            // Auto-sync says it once a session per note.
            if (v2.dependsOnKept && (manual || !dependsOnShown.has(activeFile.path))) {
                if (!manual) dependsOnShown.add(activeFile.path);
                new Notice(dependsOnKeptMessage(activeFile.basename), 12000);
            }
            // A [[Name]] no element id answers is left out, its whole field
            // omitted so the server's copy is not stripped. Saying nothing
            // means "saved" while the link did not travel: name the links and
            // the fix. Upload World resolves links the same way, so it never
            // helps here and is not named (round C, 10).
            if (v2.unresolvedLinks.length > 0) {
                new Notice(unresolvedLinksMessage([...new Set(v2.unresolvedLinks)], this.worldNoteNames(worldName), isOldSpanNote(content)), 12000);
            }
            // A generic link field (a Pin's element) whose name matches notes of
            // more than one type is never guessed: left out, and named here.
            // A target with no type is said by auto-sync once a session per note (the pair stays out of every save until the type is written).
            const typelessAll = v2.typelessLinks ?? [];
            const typelessKey = typelessAll.map((t) => t.target).join('|');
            if (typelessAll.length === 0) typelessShown.delete(activeFile.path); // fixed: a later break is said again
            const typeless = typelessAll.filter(() => manual || typelessShown.get(activeFile.path) !== typelessKey);
            const links = [...v2.ambiguousLinks];
            for (const t of typelessAll) {
                const at = links.indexOf(t.target);
                if (!typeless.includes(t) && at >= 0) links.splice(at, 1);
            }
            if (links.length > 0) {
                if (!manual && typeless.length > 0) typelessShown.set(activeFile.path, typelessKey);
                new Notice(ambiguousLinksMessage(links, typeless), 12000);
            }
        } else {
            // readElement is the one reader: it reads an old span note too, by
            // the one grammar (isOldSpanNote), so its id passed the checks above.
            // Any other note is the person's own and nothing is sent: auto-sync
            // says nothing, the Save command says it is no element note.
            const reason = "The current file is not a valid OnlyWorlds element note.";
            if (!manual) return { ok: false, reason, local: true };
            return this.fail(reason);
        }

        const elementUuid = elementData.id;
        if (!elementUuid) {
            console.error("Missing ID in parsed data:", elementData);
            return this.fail("Could not find element ID in the note after parsing.");
        }
        if (!v2?.id && isHiddenId(this.plugin.settings, elementUuid)) return this.hiddenRefusal(activeFile, manual);

        // Remove ID from payload as it's in the URL path
        delete elementData.id;

        // 3. Resolve API Key. THIS world's World.md wins — in a multi-world vault
        // the settings key may belong to a different world, and the API routes a
        // write to whatever world the key names (a save under world B's folder
        // with world A's settings key lands the element in world A — the
        // wrong-world class, hit live 2026-07-12). Settings key is fallback ONLY
        // when the world carries no key of its own; the fallback warns.
        const resolved = await resolveWorldKey(this.app, worldName, this.plugin.settings.apiKey);
        if (resolved.source === 'local-world') {
            // Explicit local-only world: the note is already saved in the vault;
            // never fall through to the settings key (wrong-world class).
            return this.fail(LOCAL_WORLD_SYNC_MESSAGE, 8000);
        }
        if (resolved.readOnly) {
            // A read key can never write: refuse before any PIN.
            return this.fail(READ_ONLY_WORLD_MESSAGE, 8000);
        }
        const apiKey = resolved.apiKey ?? undefined;
        if (!apiKey) {
            return this.fail("Error getting API key: no API key in this world's World.md or in plugin settings.");
        }
        if (!resolved.ownWorld) {
            new Notice(`This world has no API key of its own; using your default key. Add its key to World.md to be sure edits land in the right world.`, 8000);
        }

        // 4. Build v2 client (pulls cached PIN, or prompts once per session)
        const client = await this.plugin.buildV2Client(apiKey);
        if (!client) {
            this.fail("Save cancelled: PIN not provided."); // the notice
            return { ok: false, reason: "Save cancelled: PIN not provided.", pinCancelled: true };
        }

        // 5. v2 wire payload: bare link names (suffixes stripped), world stripped.
        const type = category.toLowerCase();
        const payload = toV2Payload(elementData as Record<string, unknown>);
        const label = elementData.name || elementUuid;

        // 6. Read-before-PATCH (R7): fetch current server state, send only the
        // fields that actually changed. This leaves server-only fields (incl.
        // extension namespaces the note may not carry) untouched, instead of a
        // wholesale overwrite from the local parse. A GET 404 means the element
        // was never pushed — create it (the server preserves client-supplied ids).
        //
        // The change_seq this note was last pulled or saved at:
        // sent as If-Match, so a note pulled before another writer's
        // change is refused (412) instead of reverting it. None recorded (a
        // vault from before 3.8.1, a note never saved): saved as before, once,
        // and the answer's change_seq is recorded for the next save.
        const knownSeq = seqIndex[elementUuid] ?? null;
        // Only a note marked as holding the world's group at this very number clears it by having none (an older plugin that renews the number leaves the mark behind).
        const groupHeld = knownSeq !== null && seqIndex[heldKey(elementUuid)] === knownSeq;
        let current: Record<string, unknown> | null = null;
        try {
            current = await client.get(type, elementUuid);
        } catch (error) {
            const gone = this.isGone(error);
            if (gone || this.isNotFound(error)) {
                // A note with the trim mark is a reader's partial copy: never created, refused before any question (trimmedCreateRefusal).
                if (holdsTrimMark(v2?.servedTrimmed, category)) {
                    const why = trimmedCreateRefusal(`${category} "${label}"`);
                    if (!manual && trimmedCreateShown.has(activeFile.path)) return { ok: false, reason: why };
                    if (!manual) trimmedCreateShown.add(activeFile.path);
                    return this.fail(why, 15000);
                }
                try {
                    // A 404 is "never uploaded" or "deleted on the server". The
                    // deleted list, with the feed read on from the session's
                    // cursor (or Download's, or the start), tells them apart:
                    // a deleted element is never recreated by auto-sync, and
                    // only on the user's word by Save Element.
                    // A 410 is keel saying this
                    // world deleted it: no feed read.
                    // A note a role reset kept: keel answers its id 404, and
                    // it is never created again.
                    if (!gone && isLeftViewId(this.plugin.settings, elementUuid)) return this.leftViewRefusal(activeFile, manual);
                    const view = gone ? null : await readDeletedOnServer(this.plugin, client);
                    // The feed says the world's owner hid it: never created
                    // again, never asked.
                    if (view?.hidden.has(elementUuid)) return this.hiddenRefusal(activeFile, manual);
                    let recreated = false;
                    if (!view || view.ids.has(elementUuid)) {
                        if (!manual) {
                            return this.fail(`${label} was deleted on onlyworlds.com; Save element can create it again.`, 10000);
                        }
                        const again = await confirm(
                            this.app,
                            `${capitalize(type)} "${label}" was deleted on onlyworlds.com: create it again?`,
                            [v2?.hidden === true ? "Creating it again brings it back hidden, as its note says: only the world's owner and co-builders see it." : 'Creating it again brings it back for everyone in the world.'],
                            'Create again'
                        );
                        if (!again) return this.fail(CANCELLED_MESSAGE);
                        recreated = true;
                    } else if (!view.known) {
                        // This device cannot tell "never uploaded" from "deleted".
                        // A failed feed read: auto-sync
                        // waits for its next tick. A restored server or keel's
                        // resync_required: auto-sync points to Download World.
                        // The manual Save asks, saying why. (A device with no
                        // stored cursor reads the feed from the start, 3b68635,
                        // so it can tell.)
                        if (!manual && view.reason === 'failed') {
                            return this.fail(
                                `Could not check onlyworlds.com for a delete of ${label}; not created this time. Auto-sync tries again on the next edit.`,
                                8000
                            );
                        }
                        if (!manual && view.reason === 'rewound') {
                            return this.fail(
                                `onlyworlds.com was restored from a backup since this device's last Download, so ${label} was not created: run Download world.`,
                                10000
                            );
                        }
                        if (!manual && view.reason === 'resync') {
                            return this.fail(
                                `onlyworlds.com asks this device to read the world again, so ${label} was not created: Download world to catch up.`,
                                10000
                            );
                        }
                        if (manual) {
                            const go = await confirm(
                                this.app,
                                `Create ${capitalize(type)} "${label}" on onlyworlds.com?`,
                                [cannotTellLine(view.reason)],
                                'Create'
                            );
                            if (!go) return this.fail(CANCELLED_MESSAGE);
                        }
                    }
                    // Link targets that are notes in this vault but not on the
                    // server go first, or keel refuses the note (row 8).
                    // Only the manual Save walks: auto-sync
                    // leaves keel's refusal and says how to get past it.
                    // Auto-sync walks nothing, but leaves out a link to an
                    // element the view this 404 read names deleted, a note
                    // here or not.
                    const plan = manual
                        ? await this.unsyncedTargets(client, worldName, elementUuid, type, payload, undefined, view ?? undefined)
                        : this.leftOutOf(worldName, type, payload, () => true, view?.ids ?? new Set(), view?.hidden, view?.leftView);
                    if (!(await this.approveCreateFirst(String(label), plan))) {
                        return this.fail(stopMessage(plan), plan.refused ? 15000 : plan.overflow ? 12000 : undefined);
                    }
                    const firsts = plan.firsts;
                    // A link to a deleted element is left out of what is sent;
                    // the note keeps it.
                    const sendPayload = withoutLinks(type, payload, plan.leftOutIds);
                    leftOutNotice(plan);
                    new Notice(`Creating ${category} "${label}"...`);
                    if (firsts.length > 0) {
                        const together = await this.createTogether(client, [
                            ...strippedFirsts(plan),
                            { type, id: elementUuid, name: String(label), payload: sendPayload, ...(v2?.hidden === true ? { hidden: true as const } : {}) },
                        ]);
                        if (together.refused) return this.fail(`Could not create ${category}: ${together.refused}`, 12000);
                        // /bulk answers no change_seq: any number kept for these ids is not theirs now.
                        await this.recordSeqs(worldName, [...firsts.map((f) => f.id), elementUuid], null);
                        await this.forgetServedNotes(worldName, [...firsts.map((f) => f.id), elementUuid]);
                        await this.forgetHeldLinks(worldName, [...firsts.map((f) => f.id), elementUuid]);
                        if (recreated) await forgetDeleted(this.plugin, view?.worldId ?? (await worldIdOf(client)), [elementUuid]);
                        const extra = createFirstNotes(together.replaced, plan);
                        new Notice(`${createdFirstMessage(firsts)} ${category} created.${extra}`, extra ? 15000 : 8000);
                        return { ok: true, outcome: 'created' };
                    }
                    const created = await client.create(type, withCreateMark({ id: elementUuid, ...sendPayload }, v2?.hidden));
                    await this.forgetServedNotes(worldName, [elementUuid]);
                    await this.forgetHeldLinks(worldName, [elementUuid]);
                    await this.recordSeqs(worldName, [elementUuid], changeSeqOf(created), holdsGroup(payload));
                    await this.refreshServerFields(activeFile, created, content, worldName, elementUuid, category, v2.unresolvedLinks.length > 0 || v2.ambiguousLinks.length > 0 || (plan.leftOutIds?.length ?? 0) > 0);
                    if (recreated) await forgetDeleted(this.plugin, view?.worldId ?? (await worldIdOf(client)), [elementUuid]);
                    new Notice(`${category} created.`);
                    return { ok: true, outcome: 'created' };
                } catch (createError) {
                    console.error('Error during v2 create fallback:', createError);
                    const msg = createError instanceof Error ? createError.message : 'Unknown error';
                    const hiddenWhy = createError instanceof V2ApiError ? hiddenCreateWhy(createError.code, createError.param, createError.status) : null;
                    const said = `Could not create ${category}: ${hiddenWhy ?? msg}${missingLinkHint(createError, manual)}`;
                    if (hiddenWhy && !manual) {
                        if (hiddenCreateShown.has(activeFile.path)) return { ok: false, reason: said };
                        hiddenCreateShown.add(activeFile.path);
                    }
                    return this.fail(said, 10000);
                }
            }
            console.error('Error during v2 GET (read-before-PATCH):', error);
            const msg = error instanceof Error ? error.message : 'Unknown error';
            return this.fail(`Could not save ${category}: ${msg}`, 10000);
        }

        // A value that differs from the server's only by a backslash the
        // read took off a `###` or fence line (a note from before the escape
        // holds `\### x` as typed) keeps the server's value (the keeper's
        // amendment to items 1 and 3).
        // A lens's note the person removed since the pull goes out as its key with null (a note leaves only so); worked out
        // against the keys the note held when it was pulled or saved, never against the world's now. No record: no null.
        // Only with the number the save sends as If-Match (a note with none has no pulled copy to compare with), and only for a key the world still holds.
        const worldNoteKeys = noteKeysOf(current?.x_lens) ?? [];
        const servedNotes = knownSeq !== null ? servedAll[elementUuid]?.filter((k) => worldNoteKeys.includes(k)) : undefined;
        const keepServed = async (): Promise<void> => {
            const keys = keysToRecord(payload.x_lens);
            if (keys !== undefined) await recordServedLensNotes(this.app, worldName, { [elementUuid]: keys });
        };
        // A link field whose ids are those the note was pulled or saved with is not the person's change: left out, so a link the
        // world holds and the note was never shown (an element hidden from this reader at the pull, in view again since) stays.
        // Only an entry written at the number the save sends as If-Match: any other is no record, and the links go as before.
        const linkRecord = heldAt(heldAll[elementUuid], knownSeq);
        const { payload: sendable, heldBack, unordered } = withoutUnchangedLinks(type, payload, linkRecord, current);
        // The fields held back on an entry with no order: from this call, and from the second one below when links are left out.
        const unorderedKeys = new Set(unordered);
        // The links a landed save records at the number it leaves the note at: what the note holds, less every link that did not
        // travel; never the server's answer. No number recorded: no entry.
        // A field held back above was not sent, so it keeps the baseline the note was pulled or saved with, a link left out of ANOTHER field in it too:
        // only the fields that were sent or left to the second pass are cut by the left-out ids.
        // An id the entry (at this very number) held and the reader's copy lacks is still the world's: not deleted (a delete moves the
        // number), so hidden or out of view, and keel puts it back. The entry keeps it in a field the write SENT, appended
        // as keel puts it; a field the write did not send keeps the entry's own order, so a reorder the strip left unsent stays the
        // person's change. Not a link the note added while the target was hidden, which the entry never held.
        const worldAtRecord = linkRecord !== undefined && knownSeq !== null && changeSeqOf(current) === knownSeq;
        const keepLinks = async (seq: number | null, plan?: CreateFirstPlan, sent: readonly string[] = []): Promise<void> => {
            const heldWhole = new Set(heldBack);
            const cut = withoutLinks(type, payload, plan?.leftOutIds);
            const sendableOnly = { ...cut, ...Object.fromEntries(Object.entries(payload).filter(([key]) => heldWhole.has(key))) };
            const sentKeys = new Set(sent);
            let entry = entryToRecord(type, sendableOnly, seq, heldAll[elementUuid], [...unorderedKeys]);
            if (worldAtRecord) {
                const shownNow = (key: string, id: string) => linkHolds(current?.[key], id);
                entry = keepUnsent(type, entry, linkRecord, current, (key) => sentKeys.has(key) || heldWhole.has(key), shownNow);
                entry = withWorldHolds(type, entry, linkRecord, (key, id) => sentKeys.has(key) && !shownNow(key, id));
            }
            await recordHeldLinks(this.app, worldName, { [elementUuid]: entry });
        };
        const withNulls = withNoteNulls(sendable, servedNotes);
        // Whether the lens changes is judged as keel would store it (a note the note lacks stays, unless a null removes it); what goes out is the lens as the note holds it, with the nulls.
        let changed = keepServerEscapes(diffPayload(withGroupCleared(lensAsKept(withNulls, current?.x_lens), groupHeld), current ?? {}), current ?? {});
        if (changed.x_lens !== undefined && withNulls.x_lens !== undefined) changed = { ...changed, x_lens: withNulls.x_lens };
        // A field the trim mark names is never in an update: say so when the note's differs from the world's.
        const heldDiffers = current && v2?.heldTrimmed ? Object.keys(diffPayload(toV2Payload(v2.heldTrimmed), current)) : [];
        const trimmedSeen = `${activeFile.path}\u0000${heldDiffers.join(',')}`;
        if (heldDiffers.length > 0 && (manual || !trimmedShown.has(trimmedSeen))) {
            if (!manual) trimmedShown.add(trimmedSeen);
            new Notice(trimmedNotSentMessage(`${category} "${label}"`, heldDiffers), 12000);
        }
        // The note holds what the server holds: it is current at the server's change_seq.
        const serverSeq = changeSeqOf(current);
        if (Object.keys(changed).length === 0) {
            // A link field left out above that differs from the world's, on an element that moved past this note's number: another
            // writer may have changed it. The note does not take the new number, or the person's next edit of that field would pass
            // If-Match and take the other writer's link out; refused as stale, as a save that sent the field would be.
            if (serverSeq !== null && serverSeq !== knownSeq && heldBackDiffering(payload, heldBack, current).length > 0) {
                return this.staleRefusal(elementUuid, category, String(label), manual);
            }
            await keepServed();
            // The note takes this read (its number, its links' record, the server's lines) only where it can be that read. On an
            // element that moved past the note's number it is not, when a seal is in play (the note's belongs to its older read,
            // the read's to values the note does not hold) or when a link field went uncompared (unresolved or ambiguous): its
            // next edit is refused as stale, and Download writes the values and the seal together. With
            // no seal on either side and every link compared, the note takes the read as before. A note with no number takes it
            // too: left without one, its next save would go unguarded.
            const anotherRead = knownSeq !== null && serverSeq !== null && serverSeq !== knownSeq
                && (v2.leftOutSeal !== undefined || leftOutSealOf(current?.[LEFT_OUT_SEAL_KEY]) !== undefined || v2.unresolvedLinks.length > 0 || v2.ambiguousLinks.length > 0);
            if (!anotherRead) {
                await keepLinks(serverSeq);
                if (serverSeq !== null) await this.recordSeqs(worldName, [elementUuid], serverSeq, holdsGroup(payload));
                await this.refreshServerFields(activeFile, current, content, worldName, elementUuid, category, v2.unresolvedLinks.length > 0 || v2.ambiguousLinks.length > 0);
            } else if (knownSeq !== PASTED_SEQ) {
                // Declined, the note is put at 0, as Paste world puts a note it wrote: still refused as stale, and Download
                // fetches its row from the start of the feed whatever this device's cursor says (a vault synced between devices
                // shares the cursor and not the numbers). The mark and the links record stay. A group mark goes to 0 with the number:
                // the note still holds that group, and removing its last property must stay a change, refused as stale.
                await recordChangeSeqs(this.app, worldName, { [elementUuid]: PASTED_SEQ, ...(groupHeld ? { [heldKey(elementUuid)]: PASTED_SEQ } : {}) });
            }
            const renameNote = await this.pendingRenameNote(activeFile, worldName, elementUuid, elementData.name, manual);
            // A field held back (the trim mark) that differs is not up to date: the not-sent notice said so, or said it already.
            if (heldDiffers.length === 0 || renameNote) new Notice(`${category} "${label}" already up to date.${renameNote}`, renameNote ? 8000 : undefined);
            return { ok: true, outcome: 'unchanged' };
        }
        // The element moved past the change_seq this note was pulled or saved
        // at: the If-Match below would be refused (412), so nothing is sent,
        // the create-first walk included.
        if (knownSeq !== null && serverSeq !== null && serverSeq !== knownSeq) {
            return this.staleRefusal(elementUuid, category, String(label), manual);
        }

        try {
            new Notice(`Saving ${category} "${label}"...`);
            // A link this save adds may name a note not on the server yet:
            // create those first (row 8). Only ids the server's copy lacks are
            // looked up, so an unchanged link costs nothing.
            // Auto-sync walks nothing, but leaves out a link to an element the
            // stored deleted list names, without a feed read (third read, 4).
            const addedLink = (key: string, id: string) => !linkHolds(current?.[key], id);
            const plan = manual
                ? await this.unsyncedTargets(client, worldName, elementUuid, type, changed, addedLink)
                : await this.storedLeftOut(client, worldName, type, changed, addedLink);
            let firstNote = '';
            let firstExtra = '';
            if (!(await this.approveCreateFirst(String(label), plan))) {
                return this.fail(stopMessage(plan), plan.refused ? 15000 : plan.overflow ? 12000 : undefined);
            }
            const firsts = plan.firsts;
            // A link to a deleted element is left out of the PATCH, so keel
            // does not refuse the note's other edits; the note keeps the link.
            // What then equals the server's copy is
            // not sent at all.
            // A field that, its left-out links taken away, holds the ids it was pulled or saved with is not sent either: what it
            // would send is the shorter list again.
            const second = plan.leftOutIds?.length
                ? withoutUnchangedLinks(type, diffPayload(withoutLinks(type, changed, plan.leftOutIds), current ?? {}), linkRecord, current)
                : null;
            for (const key of second?.unordered ?? []) unorderedKeys.add(key);
            const toSend = second ? second.payload : changed;
            leftOutNotice(plan);
            if (Object.keys(toSend).length === 0) {
                // The stale check above lets only a note with no number, a read with no number, or a read at the note's own number
                // come here: the read never moves a numbered note's number on this path, so the path above's condition never holds.
                await keepServed();
                await keepLinks(serverSeq, plan, Object.keys(toSend));
                if (serverSeq !== null) await this.recordSeqs(worldName, [elementUuid], serverSeq, holdsGroup(payload));
                await this.refreshServerFields(activeFile, current, content, worldName, elementUuid, category, v2.unresolvedLinks.length > 0 || v2.ambiguousLinks.length > 0 || (plan.leftOutIds?.length ?? 0) > 0);
                const renameNote = await this.pendingRenameNote(activeFile, worldName, elementUuid, elementData.name, manual);
                if (heldDiffers.length === 0 || renameNote) new Notice(`${category} "${label}" already up to date.${renameNote}`, renameNote ? 8000 : undefined);
                return { ok: true, outcome: 'unchanged' };
            }
            if (firsts.length > 0) {
                const together = await this.createTogether(client, strippedFirsts(plan));
                if (together.refused) return this.fail(`${category} "${label}" not saved: ${together.refused}`, 12000);
                await this.recordSeqs(worldName, firsts.map((f) => f.id), null);
                await this.forgetServedNotes(worldName, firsts.map((f) => f.id));
                await this.forgetHeldLinks(worldName, firsts.map((f) => f.id));
                firstExtra = createFirstNotes(together.replaced, plan);
                firstNote = `${createdFirstMessage(firsts)}${firstExtra} `;
            }
            // The note's seal, byte for byte, beside the fields it came with (none recorded: no key). Never on a create.
            const saved = await client.update(type, elementUuid, withLeftOutSeal(toSend, v2.leftOutSeal), { ifMatch: knownSeq });
            // What the note holds is what it was shown at the world's copy now: the next removal is worked out against it.
            await keepServed();
            await keepLinks(changeSeqOf(saved), plan, Object.keys(toSend));
            // The answer's change_seq guards the next save; an answer without
            // one clears the old number, which is no longer the element's.
            await this.recordSeqs(worldName, [elementUuid], changeSeqOf(saved), holdsGroup(payload));
            // The note's seven server keys follow the answer; the guard
            // above reads its own record.
            await this.refreshServerFields(activeFile, saved, content, worldName, elementUuid, category, v2.unresolvedLinks.length > 0 || v2.ambiguousLinks.length > 0 || (plan.leftOutIds?.length ?? 0) > 0);
            // Sent without the check (no number recorded yet): said once per element.
            if (knownSeq === null && !unguardedShown.has(elementUuid)) {
                unguardedShown.add(elementUuid);
                new Notice(unguardedSaveMessage(category, String(label)), 12000);
            }
            // Only the manual Save renames: auto-sync fires at every pause while
            // a name is typed, and each rename can rewrite every linking note.
            // Auto-sync records the rename it did not make,
            // and the next Save Element makes it (the fix round, item 6).
            let renameNote = '';
            if (manual && typeof changed.name === 'string') {
                await this.setPendingRename(worldName, elementUuid, false);
                const renamed = await this.renameToName(activeFile, changed.name, elementUuid);
                renameNote = renamed ? ` Note renamed to "${renamed}".` : '';
            } else if (manual) {
                renameNote = await this.pendingRenameNote(activeFile, worldName, elementUuid, elementData.name, manual);
            } else if (typeof changed.name === 'string' && this.wouldRename(activeFile, changed.name, elementUuid)) {
                await this.setPendingRename(worldName, elementUuid, true);
                renameNote = KEEPS_OLD_NAME;
            }
            new Notice(`${firstNote}${category} saved.${renameNote}`, firstExtra ? 15000 : firstNote || renameNote ? 8000 : undefined);
            return { ok: true, outcome: 'updated' };
        } catch (error) {
            // keel's 412: the element moved between the read above and the
            // PATCH. Nothing was written; nothing is retried or merged.
            if (isStaleWrite(error)) return this.staleRefusal(elementUuid, category, String(label), manual);
            console.error('Error during v2 update call:', error);
            const msg = error instanceof Error ? error.message : 'Unknown error';
            return this.fail(`Could not save ${category}: ${msg}${missingLinkHint(error, manual)}`, 10000);
        }
    }

    /**
     * The link targets of `payload` that are notes in this world without an
     * element on the server, each after its own such targets (depth-first,
     * one visited set, so a cycle ends). The note being saved is visited
     * first and never returned. A target that is no note here, or that the
     * server already has (or answers with anything but 404), is left alone.
     * `keep` narrows the payload's own links (the update path: only the ids
     * the server's copy lacks).
     */
    private async unsyncedTargets(
        client: { get(type: string, id: string): Promise<Record<string, unknown>> } & DeletedListClient,
        worldName: string,
        rootId: string,
        rootType: string,
        rootPayload: Record<string, unknown>,
        keep?: (key: string, id: string) => boolean,
        known?: DeletedView
    ): Promise<CreateFirstPlan> {
        const out: PendingCreate[] = [];
        const leftOut: CreateFirstItem[] = [];
        const leftOutIds: string[] = [];
        const visited = new Set<string>([rootId]);
        let index: Map<string, TFile> | null = null;
        let view: DeletedView | null = known ?? null;
        let overflow = false;
        let refused: string | undefined;
        const targetLinks: string[] = [];
        let found = 0;
        const visit = async (type: string, payload: Record<string, unknown>, filter?: typeof keep): Promise<void> => {
            for (const id of linkIdsOf(type, payload, filter)) {
                if (overflow) return;
                if (visited.has(id)) continue;
                visited.add(id);
                index = index ?? this.worldNoteIndex(worldName);
                const file = index.get(id);
                if (!file) {
                    // A raw id with no note here: nothing to create, but one
                    // the feed reports deleted is left out and named, as
                    // Upload World does, or keel refuses the whole save (the
                    // fix round, item 8).
                    view = view ?? (await readDeletedOnServer(this.plugin, client));
                    if (view.ids.has(id)) {
                        leftOut.push({ type: 'element', name: id, ...hiddenMark(view.hidden, id, view.leftView) });
                        leftOutIds.push(id);
                    }
                    continue;
                }
                const parsed = await readElement(this.app, file);
                if (!parsed || parsed.id !== id) continue;
                try {
                    await client.get(parsed.category, id);
                    continue; // already on the server
                } catch (error) {
                    // A 410: keel says this world deleted it, so it is left
                    // out as a feed-reported delete is, with no feed read.
                    // Any other non-404 stays "on the server".
                    if (this.isGone(error)) {
                        leftOut.push({ type: parsed.category, name: parsed.name });
                        leftOutIds.push(id);
                        continue;
                    }
                    if (!this.isNotFound(error)) continue;
                }
                // A 404 is "never pushed" or "deleted": an id the change feed
                // reported deleted is never recreated.
                // The first 404 reads the feed on from the session's cursor (or
                // Download's, or the start), so a delete no Download has seen
                // yet counts too (second read, N3; delta read, low 1).
                view = view ?? (await readDeletedOnServer(this.plugin, client));
                if (view.ids.has(id)) {
                    leftOut.push({ type: parsed.category, name: parsed.name, ...hiddenMark(view.hidden, id, view.leftView) });
                    leftOutIds.push(id);
                    continue;
                }
                // A stub is never created first, even with the hidden list
                // lost: its fields are not the element's.
                if (await this.isHidden(file, id)) {
                    leftOut.push({ type: parsed.category, name: file.basename, hidden: true });
                    leftOutIds.push(id);
                    continue;
                }
                // A known-of target is never created from its stub. One keel
                // serves stays linked (the GET above answered); one it answers
                // 404 for, not deleted, is out of this reader's view: the link
                // is left out, or keel refuses the whole save.
                if (parsed.knownOf) {
                    leftOut.push({ type: parsed.category, name: parsed.name, leftView: true });
                    leftOutIds.push(id);
                    continue;
                }
                // A cap, not a sweep: past it the whole group is Upload World's
                // (keel's /bulk takes at most 1000).
                // Counted when found, before walking into it: a target joins
                // `out` only on the way back out, so counting `out` let a chain
                // run past the cap.
                if (++found > MAX_CREATE_FIRST) {
                    overflow = true;
                    return;
                }
                // A target whose fence never closes, or whose heading starts
                // two sections, would be created cut short (round C, 1): the
                // save stops and names it.
                const targetRefusal = readRefusal(parsed, `${capitalize(parsed.category)} "${parsed.name}"`);
                if (targetRefusal) {
                    refused = targetRefusal;
                    overflow = true;
                    return;
                }
                if (parsed.ownConflicts) {
                    refused = ownConflictMessage(`${capitalize(parsed.category)} "${parsed.name}"`, parsed.ownConflicts);
                    overflow = true;
                    return;
                }
                // A target with the trim mark is a reader's partial copy: never created, so the save stops and names it.
                if (holdsTrimMark(parsed.servedTrimmed, parsed.category)) {
                    refused = trimmedCreateRefusal(`${capitalize(parsed.category)} "${parsed.name}"`);
                    overflow = true;
                    return;
                }
                const targetPayload = toV2Payload(parsed.fields);
                await visit(parsed.category, targetPayload);
                if (overflow) return;
                out.push({ type: parsed.category, id, name: parsed.name, payload: targetPayload, ...(parsed.hidden === true ? { hidden: true as const } : {}) });
                const dropped = [...new Set([...parsed.unresolvedLinks, ...parsed.ambiguousLinks])];
                if (dropped.length > 0) targetLinks.push(`${capitalize(parsed.category)} "${parsed.name}" (${dropped.join(', ')})`);
            }
        };
        await visit(rootType, rootPayload, keep);
        if (refused) return { firsts: [], leftOut, leftOutIds, refused };
        return { firsts: out, leftOut, leftOutIds, overflow, targetLinks, cannotTell: view ? !view.known : false, cannotTellReason: view?.reason };
    }

    /**
     * Before the creates: ask when there is something to create (the dialog
     * also lists what is left out), else name what is left out in a notice.
     * True means go on with the save.
     */
    private async approveCreateFirst(label: string, plan: CreateFirstPlan): Promise<boolean> {
        if (plan.overflow || plan.refused) return false;
        if (plan.firsts.length > 0) return this.confirmCreateFirst(label, plan);
        return true;
    }

    /**
     * After a save that changed the element's name, give its note that name
     * (before this, the server took the new name and the file kept the old
     * one). Through fileManager.renameFile, so the user's own
     * "update internal links" setting applies. A name another note holds gets
     * the twin suffix Download uses (`Name (1)`, WorldService
     * .generateUniqueFileName). Nothing happens when the setting is off, or
     * when the file already carries the name, a twin's `Name (N)` included.
     * Returns the new basename, or null. A failed rename is logged, never
     * failing a save that landed.
     */
    private async renameToName(file: TFile, name: string, id: string): Promise<string | null> {
        if (!this.wouldRename(file, name, id)) return null;
        const base = sanitizeFileName(name);
        const current = file.basename;
        const folder = file.parent?.path ?? file.path.slice(0, file.path.lastIndexOf('/'));
        // A change of case only is the same file on Windows and macOS: rename straight to it.
        const leaf = current.toLowerCase() === base.toLowerCase()
            ? `${base}.md`
            : await new WorldService(this.app).generateUniqueFileName(folder, name, id);
        const target = normalizePath(`${folder}/${leaf}`);
        try {
            await asOwnRename(target, () => this.app.fileManager.renameFile(file, target));
            return leaf.replace(/\.md$/i, '');
        } catch (error) {
            console.error('[OnlyWorlds] Saved, but the note could not be renamed:', error);
            return null;
        }
    }

    /** Record (or clear) a rename auto-sync left for Save Element, in the plugin's data; a failed write keeps it for this run. */
    private async setPendingRename(worldName: string, id: string, pending: boolean): Promise<void> {
        const all = this.plugin.settings.pendingRenames ?? {};
        const list = all[worldName] ?? [];
        if (list.includes(id) === pending) return;
        this.plugin.settings.pendingRenames = {
            ...all,
            [worldName]: pending ? [...list, id] : list.filter((x) => x !== id),
        };
        try {
            await this.plugin.saveSettings?.();
        } catch {
            /* kept in memory for this run */
        }
    }

    /** True when renameToName would rename `file` for `name`: the setting is on and the file does not carry the name yet. */
    private wouldRename(file: TFile, name: string, id: string): boolean {
        if (this.plugin.settings.renameNoteOnNameChange === false) return false;
        const base = sanitizeFileName(name);
        const current = file.basename;
        if (current === base || (current.startsWith(`${base} (`) && /\(\d+\)$/.test(current))) return false;
        // The id forms a name past its numbered twins, or no name, gets
        // (WorldService.noteNameCandidates) are the element's own name too.
        const folder = file.parent?.path ?? file.path.slice(0, file.path.lastIndexOf('/'));
        return !isNoteNameFor(current, name, id, categoryOfFolder(folder));
    }

    /**
     * The manual Save's rename of a note whose new name auto-sync already
     * sent (settings.pendingRenames), and what the notice adds for it; '' when there is
     * none, or on auto-sync (the fix round, item 6).
     */
    private async pendingRenameNote(file: TFile, worldName: string, id: string, name: unknown, manual: boolean): Promise<string> {
        if (!manual || !(this.plugin.settings.pendingRenames?.[worldName] ?? []).includes(id)) return '';
        await this.setPendingRename(worldName, id, false);
        if (typeof name !== 'string' || !name) return '';
        const renamed = await this.renameToName(file, name, id);
        return renamed ? ` Note renamed to "${renamed}".` : '';
    }

    /**
     * Ask before a manual Save creates link targets on onlyworlds.com: the
     * dialog lists each by type and name, Create or Cancel. Resolves true
     * only on Create.
     */
    private confirmCreateFirst(label: string, plan: CreateFirstPlan): Promise<boolean> {
        return new Promise((resolve) => {
            new CreateFirstModal(
                this.app,
                label,
                plan.firsts.map((f) => ({ type: f.type, name: f.name, ...(f.hidden === true ? { createdHidden: true as const } : {}) })),
                plan.leftOut,
                resolve,
                plan.cannotTell === true,
                plan.cannotTellReason ?? 'failed'
            ).open();
        });
    }

    /**
     * Auto-sync's plan: no targets to create, only the links this save adds
     * to elements the stored deleted list names (no feed read), left out of
     * the PATCH and named by their notes.
     */
    private async storedLeftOut(
        client: { getWorld(): Promise<Record<string, unknown>> },
        worldName: string,
        type: string,
        fields: Record<string, unknown>,
        keep: (key: string, id: string) => boolean
    ): Promise<CreateFirstPlan> {
        if (linkIdsOf(type, fields, keep).length === 0) return NO_PLAN;
        const stored = await storedDeleted(this.plugin, client);
        return this.leftOutOf(worldName, type, fields, keep, stored.ids, stored.hidden, stored.leftView);
    }

    /**
     * The plan that leaves out the links of `fields` (narrowed by `keep`) to ids
     * in `deleted`, each named by its note or its id; those in `hidden` are
     * named as hidden by the world's owner.
     */
    private leftOutOf(
        worldName: string,
        type: string,
        fields: Record<string, unknown>,
        keep: (key: string, id: string) => boolean,
        deleted: Set<string>,
        hidden?: Set<string>,
        leftView?: Set<string>
    ): CreateFirstPlan {
        const hit = [...new Set(linkIdsOf(type, fields, keep))].filter((id) => deleted.has(id));
        if (hit.length === 0) return NO_PLAN;
        const index = this.worldNoteIndex(worldName);
        const leftOut = hit.map((id) => {
            const file = index.get(id);
            const cat = file ? this.pathInfoCached(file.path)?.category.toLowerCase() : undefined;
            return { type: cat ?? 'element', name: file?.basename ?? id, ...hiddenMark(hidden, id, leftView) };
        });
        return { firsts: [], leftOut, leftOutIds: hit };
    }

    /** True when the note is a stub, or its id is on a hidden list: never sent. */
    private async isHidden(file: TFile, id: string): Promise<boolean> {
        if (isHiddenId(this.plugin.settings, id)) return true;
        try {
            return isStubNote(await this.app.vault.read(file));
        } catch {
            return false;
        }
    }

    /** A save of a note a role reset kept: refused and said; auto-sync says it once a session per note. */
    private leftViewRefusal(file: TFile, manual: boolean): SaveResult {
        if (!manual && leftViewShown.has(file.path)) return { ok: false, reason: LEFT_VIEW_NOT_SAVED };
        if (!manual) leftViewShown.add(file.path);
        return this.fail(LEFT_VIEW_NOT_SAVED, 8000);
    }

    /**
     * A save of a known-of note: nothing sent, and said; Save Element says it
     * each time it is asked, auto-sync once a session per note. Not an error:
     * the edits are the person's, kept in this vault.
     */
    private knownOfRefusal(file: TFile, manual: boolean, reason: string = KNOWN_OF_NOT_SAVED): SaveResult {
        const local = { ok: false as const, reason, local: true as const };
        if (!manual && knownOfShown.has(file.path)) return local;
        if (!manual) knownOfShown.add(file.path);
        new Notice(reason, 8000);
        return local;
    }

    /**
     * A save from a note pulled before another writer's change:
     * nothing sent, the note untouched, one notice. Save element says it
     * each time; auto-sync once a session per element.
     */
    private staleRefusal(id: string, category: string, label: string, manual: boolean): SaveResult {
        const reason = staleSaveMessage(category, label);
        if (!manual && staleShown.has(id)) return { ok: false, reason };
        if (!manual) staleShown.add(id);
        return this.fail(reason, 15000);
    }

    /** Record `seq` (null clears) as the change_seq of each id's note; a save that landed clears its stale notice. */
    /** Elements this save created have no pulled copy: no record of the lens notes they were served (served-lens-notes-core.ts). */
    private async forgetServedNotes(worldName: string, ids: string[]): Promise<void> {
        await recordServedLensNotes(this.app, worldName, Object.fromEntries(ids.map((id) => [id, null])));
    }

    /** Nor of the links they held: their next save sends every link field that differs from the world (held-links-core.ts). */
    private async forgetHeldLinks(worldName: string, ids: string[]): Promise<void> {
        await recordHeldLinks(this.app, worldName, Object.fromEntries(ids.map((id) => [id, null])));
    }

    private async recordSeqs(worldName: string, ids: string[], seq: number | null, holdsTheGroup = false): Promise<void> {
        const entries: Record<string, number | null> = {};
        for (const id of ids) {
            entries[id] = seq;
            entries[heldKey(id)] = holdsTheGroup && seq !== null ? seq : null;
            entries[markKey(id)] = null; // the note's mark follows the save (refreshServerFields), never the number's
            staleShown.delete(id);
        }
        await recordChangeSeqs(this.app, worldName, entries);
    }

    /** A save of a hidden element: refused and said; auto-sync says it once a session per note. */
    private hiddenRefusal(file: TFile, manual: boolean): SaveResult {
        if (!manual && hiddenShown.has(file.path)) return { ok: false, reason: HIDDEN_NOT_SAVED };
        if (!manual) hiddenShown.add(file.path);
        return this.fail(HIDDEN_NOT_SAVED, 8000);
    }

    /** The file names (lower case) of this world's element notes, for the unresolved-link notice. */
    private worldNoteNames(worldName: string): Set<string> {
        const names = new Set<string>();
        for (const f of this.app.vault.getMarkdownFiles()) {
            if (mayBeElementNote(f.path, worldName)) names.add(f.basename.toLowerCase());
        }
        return names;
    }

    /**
     * This world's element notes by their frontmatter id: only a note Save itself would read as an element's (a person's
     * own note, or a copy with no type, never hides the element's note), the one in Elements/ first, then by path.
     */
    private worldNoteIndex(worldName: string): Map<string, TFile> {
        const index = new Map<string, TFile>();
        const files = this.app.vault.getMarkdownFiles()
            .filter((f) => mayBeElementNote(f.path, worldName))
            .sort((a, b) => Number(isUnderElements(b.path)) - Number(isUnderElements(a.path)) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
        for (const f of files) {
            const fm = this.app.metadataCache.getFileCache(f)?.frontmatter;
            const id = fm?.id;
            if (typeof id === 'string' && !index.has(id) && elementNoteType(f.path, fm)) index.set(id, f);
        }
        return index;
    }

    /**
     * Another element note of this world that holds `id`, if any: two notes with one id are both refused. A
     * front-matter note is known by the cache; a note the cache shows no id for is read from its bytes, since an
     * old span note holds its id in a line of its text, not in front matter. A note that cannot be read is skipped,
     * as the cache skips what it has not read.
     */
    private async otherNoteHolding(worldName: string, id: string, path: string): Promise<string | null> {
        const unknown: TFile[] = [];
        for (const f of this.app.vault.getMarkdownFiles()) {
            if (f.path === path || !mayBeElementNote(f.path, worldName)) continue;
            const fm = this.app.metadataCache.getFileCache(f)?.frontmatter;
            if (fm?.id === id && elementNoteType(f.path, fm)) return f.path;
            // Only a note whose place decides its type can be an old span note (it has no front matter to say).
            if (typeof fm?.id !== 'string' && elementNoteType(f.path, undefined)) unknown.push(f);
        }
        for (const f of unknown) {
            try {
                if (noteIdIn(await this.app.vault.read(f)) === id) return f.path;
            } catch {
                continue;
            }
        }
        return null;
    }

    /**
     * Create these elements in ONE POST /bulk. keel validates every item's
     * links against the batch and the world, to a fixpoint, and applies the
     * survivors in one transaction (elements/bulk.py), so items may link to
     * each other, in a cycle too: no item is created bare and patched after.
     * Sent atomic (round C, 14): one refused item writes none,
     * so a failed save leaves no half of its batch behind. `refused` is null
     * when every item landed, else the refused items with keel's reasons.
     * `replaced` names the items that answered 200: with create_only (sent
     * since 3.19.3) a held id answers 409 in its slot and is refused by name,
     * so a 200 no longer comes back; the branch stays as a guard.
     */
    private async createTogether(
        client: { bulkCreate(items: { type: string; element: Record<string, unknown> }[], opts?: { atomic?: boolean; createOnly?: boolean }): Promise<Record<string, unknown>> },
        items: PendingCreate[]
    ): Promise<{ refused: string | null; replaced: string[] }> {
        const body = await client.bulkCreate(
            items.map((i) => ({ type: i.type, element: withCreateMark({ id: i.id, ...i.payload }, i.hidden) })),
            { atomic: true, createOnly: true }
        );
        const results = Array.isArray(body?.items) ? (body.items as unknown[]) : [];
        const refused: string[] = [];
        const replaced: string[] = [];
        items.forEach((item, i) => {
            const r = (results[i] ?? null) as { status?: unknown; error?: { message?: unknown } } | null;
            const status = typeof r?.status === 'number' ? r.status : null;
            if (status === 201) return;
            if (status === 200) {
                replaced.push(`${capitalize(item.type)} "${item.name}"`);
                return;
            }
            const why = bulkSlotWhy(r);
            refused.push(`${capitalize(item.type)} "${item.name}": ${why}`);
        });
        // An atomic batch reports each slot as it would have gone: `errors`
        // is the word that nothing was written.
        if (refused.length === 0 && body?.errors === true) refused.push('the batch was refused as a whole, nothing was written');
        return { refused: refused.length > 0 ? refused.join('; ') : null, replaced };
    }

    /**
     * Rewrite the note's seven server keys from the element `body` the server
     * answered with (a PATCH's or a create's answer, or the copy read before a
     * save with nothing to send), by Download's rule: nulls left out, written
     * last, never sent (withServerFieldLines). Only those lines change; a
     * hand-typed one takes the server's value. An answer that carries none of
     * them (/bulk's) leaves the note alone. Marked as the plugin's own write,
     * so auto-sync does not save it again. Never fails the save: a write that
     * fails is logged, and the next Download writes them.
     */
    private async refreshServerFields(file: TFile, body: unknown, sent: string, worldName: string, id: string, category: string, partial = false): Promise<void> {
        try {
            // The server's lines are replaced in the bytes the note holds at the write, never in an older read: text typed since
            // stays, and that note is not marked. Text an open editor holds and has not
            // saved is on no disk, and this write's reload of the editor would end it: the editor is saved first, as a pull does.
            await flushOpenEditors(this.app, file);
            await this.app.vault.process(file, (current) => {
                const next = carriesServerFields(body) ? withServerFieldLines(current, body) : current;
                if (next !== current) this.plugin.autoSync?.markSelfWrite(file.path);
                return next;
            });
            // What the note holds when nothing was typed since the save read it: those bytes with the server's lines.
            const unchanged = carriesServerFields(body) ? withServerFieldLines(sent, body) : sent;
            // The note's mark (vault/note-mark-core.ts) claims the world holds these very bytes, so it is recorded only where the
            // pull's own render of the world's answer, made over the note as it is now, is the note byte for byte: a pull would
            // then write nothing the note lacks. A send can leave out what the note holds (a text property beside its section, a
            // decimal keel rounds, a second link in a single-link field, a link to a note not in the world), and a note typed into
            // while the save ran holds what no send carried: those get no mark, and the next pull copies the note before it writes.
            // A save that left a link out (unresolved, ambiguous, or deleted on the server) did not send the note's links: no mark, whatever the render says.
            const noteMarkNow = partial ? null : await this.markIfWorldHolds(file, body, worldName, id, category, unchanged);
            // The group's entries the note holds as the world's (the group marks): only for a note whose entries are still
            // what the save sent, so a value typed while it ran is never taken for the world's.
            const group = body && typeof body === 'object' ? (body as { x_properties?: unknown }).x_properties : null;
            const sentProps = parseRawFrontmatter(sent) ?? {};
            const nowProps = parseRawFrontmatter(await this.app.vault.read(file)) ?? {};
            const same = !!group && typeof group === 'object' && !Array.isArray(group)
                && Object.keys(group).every((k) => !(k in nowProps) || (k in sentProps && valueMark(sentProps[k]) === valueMark(nowProps[k])));
            await recordChangeSeqs(this.app, worldName, {
                [markKey(id)]: noteMarkNow,
                ...groupMarkEntries(id, same ? group : null, nowProps, groupKeysById(await readChangeSeqIndex(this.app, worldName))),
            });
        } catch (error) {
            console.error(`OnlyWorlds: could not refresh the server fields of ${file.path}`, error);
        }
    }

    /**
     * The mark of the note's bytes, or null for none: set only when the writer's own render of the element the world answered
     * with (what a pull writes), made over the note as it stands, is the note: the same lines but for blank lines, trailing
     * spaces and line endings (sameUpToLayout), and the note still holds the bytes the save read (`unchanged`). An answer that is not this element's whole answer or a render that could not be
     * made gives none. A new note's scaffold (the empty fields' keys in its front matter) holds nothing the world lacks, so the
     * render with the scaffold is tried second.
     */
    private async markIfWorldHolds(file: TFile, body: unknown, worldName: string, id: string, category: string, unchanged: string): Promise<number | null> {
        if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
        // Drawn with the note's own seal, never the answer's: a save takes no seal from what it is answered (the seal and the values
        // it came with are one copy), so a seal that differs is no edit of the person's and no reason to leave the note unmarked.
        const { [LEFT_OUT_SEAL_KEY]: _answered, ...answer } = body as Record<string, unknown>;
        const seal = leftOutSealOf((parseRawFrontmatter(unchanged) ?? {})[LEFT_OUT_SEAL_KEY]);
        const world = withLeftOutSeal(answer, seal);
        // The render keeps what the note holds and the answer leaves out (a person's own keys), so an answer that is not the whole
        // element proves nothing about them: only this element's answer, carrying every field of its type, is read.
        if (world.id !== id) return null;
        const schema = getCategorySchema(category);
        if (!schema || Object.keys(schema).some((k) => !(k in world))) return null;
        // Link text as the pull writes it: by the note that holds the id (a renamed note, `Twin (1)`; its path in a typed link field
        // where the name is shared, same-name-links.ts), and the element's own name beside it for an alias.
        const notes = this.worldNoteIndex(worldName);
        const idToName = (target: string) => notes.get(target)?.basename ?? null;
        const links: LinkPlan = { pathOf: (target) => notes.get(target)?.path ?? null, notesNamed: await elementNotesNamed(this.app) };
        const idToRealName = (target: string) => {
            const held = notes.get(target);
            const name = held ? this.app.metadataCache.getFileCache(held)?.frontmatter?.name : null;
            return typeof name === 'string' && name ? name : null;
        };
        for (const scaffoldEmptyFields of [false, true]) {
            const drawn = await renderElementNote(this.app, worldName, category, id, world, file.path, { scaffoldEmptyFields, idToName, links, idToRealName });
            if (!drawn) continue;
            // Only a note nobody typed into since the save read it: what was typed after the read went in no send, and a render
            // can match it anyway (it keeps a property the answer leaves out, so one typed meanwhile is in the render too). Layout
            // (blank lines, trailing spaces) is tolerated, as the save sent every such difference with the text.
            // So is the spelling of a link in a typed link field (a plain `[[Floor 2]]` an older plugin wrote, where this one writes the path): it names
            // the same element, so a note saved with it holds nothing the world lacks, and the next pull makes no copy of it.
            if (drawn.read !== unchanged) continue;
            if (sameUpToLayout(drawn.text, drawn.read) || await sameButForLinkSpelling(this.app, file, drawn.text, drawn.read)) return noteMark(drawn.read);
        }
        return null;
    }

    /**
     * Ask which copy of each doubled key to keep, then write the note once with the others gone. Nothing is written
     * unless every key was answered, the note still holds the bytes the person was asked about, each repaired key reads
     * back as the text they picked with every other field as before, and the whole note is in Kept edits/ first. True
     * when the note was mended, else why it was left as it is.
     */
    private async keepOneCopy(file: TFile, content: string, keys: string[], name: string, worldName: string): Promise<true | string> {
        const read = (text: string) => readElement(this.app, file, { content: text });
        const before = await read(content);
        const held = parseRawFrontmatter(content) ?? {};
        if (!before) return `${name} not saved: the note could not be read. Nothing was changed.`;
        let mended = content;
        const expected: Record<string, unknown> = { ...before.fields };
        for (const key of keys) {
            const property = held[key];
            const section = String(before.fields[key] ?? '');
            const keep = await chooseCopy(this.app, { note: name, key, property, section });
            if (keep === 'cancel') return `${name} not saved: no copy was chosen. Nothing was changed.`;
            if (keep === 'property') expected[key] = property;
            const next = withOneCopy(mended, key, keep);
            if (next === null) return `${name} not saved: the plugin could not remove one copy of ${key} cleanly. Delete one by hand. Nothing was changed.`;
            mended = next;
        }
        const after = await read(mended);
        const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
        const clean = !!after && !after.twinTexts && !readRefusal(after, name)
            && [...new Set([...Object.keys(expected), ...Object.keys(after.fields)])].every((k) => same(expected[k], after.fields[k]));
        if (!clean) return `${name} not saved: removing one copy would change more than that field. Delete one by hand. Nothing was changed.`;
        const changedMeanwhile = `${name} not saved: the note changed while you chose. Nothing was changed. Save again.`;
        try {
            await flushOpenEditors(this.app, file);
            if ((await this.app.vault.read(file)) !== content) return changedMeanwhile;
            await keepCopy(this.app, worldName, name, content, (path) => this.plugin.autoSync?.markSelfWrite(path));
            let wrote = false;
            await this.app.vault.process(file, (current) => {
                wrote = current === content;
                return wrote ? mended : current;
            });
            if (!wrote) return changedMeanwhile;
        } catch (error) {
            return `${name} not saved: the note could not be copied to Kept edits/ and rewritten (${error instanceof Error ? error.message : String(error)}).`;
        }
        new Notice(`The note as it was is kept whole in Kept edits/ in the world's folder.`, 8000);
        return true;
    }

    /** Show the reason (the Notice the user always got) and report the failure. */
    private fail(reason: string, timeout?: number): SaveResult {
        new Notice(reason, timeout);
        return { ok: false, reason };
    }

    // Match a genuine 404 so we don't fall back to create() on other failures.
    // V2ApiError carries the real status; the legacy message check stays as a
    // safety net for any non-V2ApiError wrapping.
    private isNotFound(error: unknown): boolean {
        if (error instanceof V2ApiError) {
            return error.status === 404;
        }
        return error instanceof Error && /^API Error 404\b/.test(error.message);
    }

    // keel answers 410 `gone` on a GET of an id this world deleted as this
    // type (a never-uploaded id, another type, a guest key and v1 still get
    // 404): the server has said "deleted", no feed read needed.
    private isGone(error: unknown): boolean {
        return error instanceof V2ApiError && error.status === 410;
    }

    // The world and type of an element note: its place decides (the first folder below the
    // world's folder named for one of the 22, in either spelling), and only a note outside
    // every type folder is read by its `type` property (the Markdown profile, sentence 2).
    // The front matter comes from the note's own bytes (`content` when the caller has read them), never the
    // cache: a cold cache must not make a note outside the type folders look like no element's, and a stale one
    // must not make a note whose id was taken out look like one.
    async extractPathInfo(filePath: string, content?: string): Promise<{ worldName: string; category: string } | null> {
        let bytes = content;
        if (bytes === undefined) {
            const file = this.app.vault.getAbstractFileByPath(filePath);
            if (file instanceof TFile) {
                try {
                    bytes = await this.app.vault.read(file);
                } catch {
                    bytes = undefined;
                }
            }
        }
        return elementNoteType(filePath, bytes === undefined ? undefined : parseRawFrontmatter(bytes) ?? undefined);
    }

    // The same, from the metadata cache alone, where a caller cannot wait (a map over links).
    private pathInfoCached(filePath: string): { worldName: string; category: string } | null {
        const file = this.app.vault.getAbstractFileByPath(filePath);
        const fm = file instanceof TFile ? this.app.metadataCache.getFileCache(file)?.frontmatter : undefined;
        return elementNoteType(filePath, fm);
    }

    // Parser for World.md
    parseWorldFile(content: string): WorldFileData | null {
        const data: WorldFileData = {};
        const apiKeyRegex = /- \*\*API Key:\*\* (\S+)/; // Match "- **API Key:** <key>" (ow_ or classic)
        const match = content.match(apiKeyRegex);
        if (match && match[1]) {
            data.api_key = match[1].trim();
        }
        return Object.keys(data).length > 0 ? data : null; // Return null if no key found
    }

}
