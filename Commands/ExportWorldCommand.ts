import { ValidateExportResultModal } from '../Modals/ValidateExportResultModal';
import { WorldPinSelectionModal } from '../Modals/WorldPinSelectionModal';
import { App, normalizePath, Notice, PluginManifest, TFile } from 'obsidian';
import { WorldService, sanitizeFileName } from '../Scripts/WorldService';
import { Category } from '../enums';
import { ValidateWorldCommand } from './ValidateWorldCommand';
import { decodeHtmlEntities } from '../Scripts/htmlEntities';
import { bulkSlotWhy, heldSameType, isStaleWrite, toV2Payload, V2ApiError, V2Client } from '../client-v2';
import { withCreateMark } from '../vault/hidden-create-core';
import { changeSeqOf, heldKey, readChangeSeqIndex, recordChangeSeqs } from '../vault/change-seq-index';
import { readServedLensNotes, recordServedLensNotes } from '../vault/served-lens-notes';
import { noteKeysOf } from '../vault/served-lens-notes-core';
import { readHeldLinks, recordHeldLinks, type HeldLinksRecord } from '../vault/held-links';
import { entryToRecord, heldAt, withoutUnchangedLinks, withWorldHolds, type HeldEntry } from '../vault/held-links-core';
import { groupKeysById, groupMarkClears, holdsUnsavedEdits, markKey } from '../vault/note-mark-core';
import { staleUploadMessage } from '../sync/stale-save';
import { LOCAL_WORLD_SYNC_MESSAGE, READ_ONLY_WORLD_MESSAGE, resolveWorldKey, splitWorldsByWrite } from '../vault/world-key';
import { duplicateIds, notUuidIdRefusal, oldLayoutRefusal, ownConflictMessage, trimmedCreateRefusal, readElement, readRefusal, unreadableStopMessage, unparsedNoteRefusal, ownFrontmatterId, worldElementNotesFromBytes } from '../vault/element-file';
import { diffPayload, keepServerEscapes, holdsGroup, holdsTrimMark, isOldSpanNote, oldSpanNoteIdOnly, parseRawFrontmatterScalars, servedTrimmedFields, splitNote, withGroupCleared, withLeftOutSeal } from '../vault/element-transform';
import { parseWorldUnits, pushWorldUnits, WORLD_UNIT_FIELDS, WorldUnits } from '../vault/world-units';
import type OnlyWorldsPlugin from '../main';
import { ambiguousLinksMessage, withoutLinks } from './SaveElementCommand';
import { confirm } from '../Modals/ConfirmModal';
import { forgetDeleted } from '../sync/deleted-on-server';
import { isStubNote } from '../sync/hidden-on-server';
import { isKnownOfNote, isLastKnownId } from '../sync/known-of';
import { isRevokedAnswer, WORLD_KEY_REVOKED } from '../vault/revoked-words';

/** An element id as a link value holds it. */
const ELEMENT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One upload's reading of a world's element notes (worldElementNotesFromBytes): each note's type, bytes and front-matter id. */
type ListedNote = { file: TFile; type: string; content: string; id: string | null };

/**
 * The listed notes of one type, wherever they sit in the world's folder: a
 * note's place decides its type (the first folder named for one of the 22, in
 * either spelling), and only a note outside every type folder is read by its
 * `type` property, with an id that is a UUID.
 */
function notesOfType(listing: ListedNote[], type: string): ListedNote[] {
    const want = type.toLowerCase();
    return listing.filter((n) => n.type === want);
}

/** One upload's state, from collection to its summary. A run of its own, so two uploads that overlap on one command never mix their lists. */
export class UploadRun {
    /** Generic-link names left out because they match several types (row 2). */
    ambiguousLinks: string[] = [];
    /** One entry per note and link no note answers: the field is left out of the send, so the world keeps its value. */
    unresolvedLinks: string[] = [];
    typelessLinks: Array<{ note: string; target: string }> = [];
    /** Notes this sweep does not send whole (an unclosed code fence), each with why (round C, 1). */
    refusedNotes: string[] = [];
    /** Notes whose `### Depends on` holds lines a person wrote: kept in the note, never sent, named in the summary. */
    dependsOnKept: string[] = [];
    /** The ids of this sweep's stubs: notes of elements hidden by the world's owner, never sent. */
    stubIds = new Set<string>();
    /** Ids of notes left out because their properties do not parse: named, and not counted as only on the server. */
    unparsedIds = new Set<string>();
    /** Each note left out because it is still in the old layout: its id (when one reads) and `Type "note name"`. */
    oldLayoutNotes: { id: string | null; label: string }[] = [];
    /** Damaged notes that no folder types, by path: said by their own notice, outside the failed count. */
    damagedNotes: string[] = [];
    /** Every id written anywhere in a left-out old note: the deleted list keeps what such a note links, as it did while the note was read. */
    heldInOldNotes = new Set<string>();
    /** The exact refusal line of each old note left out (the failures notice leaves these to their own notice). */
    oldLayoutMessages = new Set<string>();
    /** Each stub's `Type "note name"`, to name a link left out to it. */
    stubNames = new Map<string, string>();
    /** The ids of this sweep's known-of notes: never sent. */
    knownOfIds = new Set<string>();
    /** Each known-of note's `Type "note name"`, to name a link left out to it. */
    knownOfNames = new Map<string, string>();
    /** The fields each note's trim mark names (servedTrimmedFields), by id: readElement keeps them out of its fields, so no update sends them, and a marked note is never created. */
    trimmedNames = new Map<string, string[]>();
    /** The ids of the notes whose trim mark makes them a reader's partial copy (holdsTrimMark): never created. */
    trimmedMarked = new Set<string>();
    /** Ids of notes holding `hidden: true`: their create sends the mark (hidden-create-core.ts); an update never does. */
    hiddenMarked = new Set<string>();
    /** Each marked note's `Type "note name"`, for the summary and a refused create. */
    trimmedLabels = new Map<string, string>();
    /** The world's change_seq index as it stood before this run read any note: the If-Match of each PATCH, so a Save made while the upload waits is refused as stale, never overwritten. */
    knownSeqs: Record<string, number> | null = null;
    /** The ids each note's link fields held when it was last pulled or saved, read with the numbers (held-links-core.ts). */
    heldLinks: HeldLinksRecord | null = null;
    /** The bytes each sent note was read from, by id: an upload keeps a note's mark only when these still hash to it (nobody typed into the note since the pull or save that wrote it). */
    sentBytes = new Map<string, string>();
    /** Each note's seal (`left_out_seal`), by id, read from the same bytes as its fields: an update sends it back, a create never. */
    seals = new Map<string, string>();
}

export class ExportWorldCommand {
    app: App;
    manifest: PluginManifest;
    worldService: WorldService;
    plugin: OnlyWorldsPlugin | null;
    constructor(app: App, manifest: PluginManifest, worldService: WorldService, plugin?: OnlyWorldsPlugin) {
        this.app = app;
        this.manifest = manifest;
        this.worldService = worldService;
        this.plugin = plugin ?? null;
    }

    async execute() {
        const activeWorldName = await this.worldService.getWorldName(); // Fetch the active world name

        // A read-key world can never upload: say so before any PIN is asked.
        // A world picked in the modal is checked again in
        // the upload itself.
        if (activeWorldName && (await resolveWorldKey(this.app, activeWorldName, this.plugin?.settings.apiKey)).readOnly) {
            new Notice(READ_ONLY_WORLD_MESSAGE, 8000);
            return;
        }

        // The picker offers only worlds this vault can write to, and a vault
        // whose every world is read-only is refused here, before any PIN or
        // dialog. Same split as Rename World.
        const { writable, readOnly } = await splitWorldsByWrite(this.app, this.plugin?.settings.apiKey);
        if (writable.length === 0 && readOnly.length > 0) {
            new Notice(READ_ONLY_WORLD_MESSAGE, 8000);
            return;
        }

        // A vault whose writable worlds are all kept only in the vault has
        // nothing online: say how to take one online before any PIN is asked
        // (such a person has none). A local world picked beside online ones is
        // answered the same way in runExport.
        const sources = await Promise.all(writable.map(w => resolveWorldKey(this.app, w, this.plugin?.settings.apiKey)));
        if (sources.length > 0 && sources.every(r => r.source === 'local-world')) {
            new Notice(LOCAL_WORLD_SYNC_MESSAGE, 12000);
            return;
        }

        // If a PIN is cached/persisted AND we have an active world, skip the picker.
        // A local-only active world has nothing to upload: the picker, on an
        // online one, and no PIN asked before it (the picker asks its own).
        const activeLocal = sources[writable.indexOf(activeWorldName)]?.source === 'local-world';
        const cachedPin = this.plugin && !activeLocal ? await this.plugin.pinCache.get() : null;
        if (cachedPin && activeWorldName) {
            const pinNum = parseInt(cachedPin, 10);
            if (!isNaN(pinNum)) {
                await this.runExport(pinNum, activeWorldName);
                return;
            }
        }

        // A world with its own key before one that would borrow the settings key.
        const own = sources.findIndex(r => r.source === 'world-file');
        const onlineChoice = writable[own >= 0 ? own : sources.findIndex(r => r.source !== 'local-world')];

        const picker = new WorldPinSelectionModal(this.app, async (pin: number, worldFolder: string) => {
            await this.runExport(pin, worldFolder);
        }, activeLocal ? onlineChoice : activeWorldName);
        picker.worlds = writable;
        picker.readOnlyLeftOut = readOnly.length > 0;
        picker.open();
    }

    /** Validate a world and, on errors, show them. Returns true when clean.
     *  Lets the take-online flow gate BEFORE creating anything server-side. */
    async validateFor(worldFolder: string): Promise<boolean> {
        const validator = new ValidateWorldCommand(this.app, this.manifest, this.worldService, false);
        await validator.execute(worldFolder);
        if (validator.errorCount > 0) {
            new ValidateExportResultModal(this.app, validator.errors, validator.elementCount, validator.errorCount, worldFolder, validator.unreadProperties).open();
            return false;
        }
        return true;
    }

    /** Public entry with a known PIN + world — used by the take-a-local-world-online
     *  flow to chain the upload right after linking. skipPreview uploads directly
     *  after a silent re-validation: the user already confirmed via TAKE ONLINE,
     *  and the preview's overwrite warning is meaningless for a just-born world. */
    async executeFor(pin: number, worldFolder: string, opts?: { skipPreview?: boolean }): Promise<void> {
        if (opts?.skipPreview) {
            if (!(await this.validateFor(worldFolder))) return;
            const { data: worldData, run } = await this.collectRun(worldFolder);
            if (!worldData || Object.keys(worldData).length === 0) return;
            await this.uploadViaV2(pin, worldFolder, worldData, run);
            return;
        }
        await this.runExport(pin, worldFolder);
    }

    private async runExport(pin: number, worldFolder: string): Promise<void> {
        // Before the preview, which says it will overwrite a world on onlyworlds.com.
        if ((await resolveWorldKey(this.app, worldFolder, this.plugin?.settings.apiKey)).source === 'local-world') {
            new Notice(LOCAL_WORLD_SYNC_MESSAGE, 12000);
            return;
        }
        const validator = new ValidateWorldCommand(this.app, this.manifest, this.worldService, false);
        await validator.execute(worldFolder);

        const validationModal = new ValidateExportResultModal(this.app, validator.errors, validator.elementCount, validator.errorCount, worldFolder, validator.unreadProperties);

        validationModal.setExportCallback(async () => {
            if (validator.errorCount === 0) {
                const { data: worldData, run } = await this.collectRun(worldFolder);
                if (!worldData || Object.keys(worldData).length === 0) return;
                await this.uploadViaV2(pin, worldFolder, worldData, run);
            }
        });

        validationModal.open();
    }

    /**
     * v2 upload sweep (replaces the legacy worldsync/store full-replace).
     * Per element: exists on server → PATCH; local-only → created via /bulk
     * (atomic, server-side FK resolution handles cross-links in first pushes).
     * Elements that exist ONLY on the server are reported, never deleted —
     * the full-replace delete class is gone by design.
     */
    private async uploadViaV2(pin: number, worldFolder: string, worldData: Record<string, unknown>, run: UploadRun): Promise<void> {
        const resolved = await resolveWorldKey(this.app, worldFolder, this.plugin?.settings.apiKey);
        if (resolved.source === 'local-world') {
            new Notice(LOCAL_WORLD_SYNC_MESSAGE, 8000);
            return;
        }
        if (resolved.readOnly) {
            new Notice(READ_ONLY_WORLD_MESSAGE, 8000);
            return;
        }
        if (!resolved.apiKey) {
            new Notice('Upload failed: no API key found in World.md or settings.');
            return;
        }
        if (!resolved.ownWorld) {
            new Notice('Warning: using the plugin settings key (no key in this world\'s World.md). Verify it belongs to this world.', 10000);
        }
        const client = new V2Client(resolved.apiKey, String(pin), { onPinRefused: () => this.plugin?.pinCache.refuse(String(pin)) });

        try {
            // Server element index — ids that exist right now (deletes drop out).
            const serverIds = new Set<string>();
            const walk = await client.changesWalk();
            const latestOp = new Map<string, string>();
            for (const change of walk.changes) latestOp.set(change.id, change.op);
            // What the feed last called each element (an upsert before its
            // delete), to name a deleted link target no note here holds.
            const feedName = new Map<string, string>();
            for (const change of walk.changes) {
                const name = (change as { element?: { name?: unknown } }).element?.name;
                if (typeof name === 'string' && name) feedName.set(change.id, `${change.type.charAt(0).toUpperCase()}${change.type.slice(1)} "${name}"`);
            }
            for (const [id, op] of latestOp) if (op === 'upsert') serverIds.add(id);

            // Hidden by the world's owner: a hidden row's id,
            // an id on a hidden list the walk does not show again, and every
            // stub. Never created, never updated, and links to them left out.
            const hiddenIds = new Set<string>(run.stubIds);
            for (const change of walk.changes) {
                if (change.op === 'delete' && change.reason === 'hidden') hiddenIds.add(change.id);
                else if (!run.stubIds.has(change.id)) hiddenIds.delete(change.id);
            }
            for (const list of Object.values(this.plugin?.settings.hiddenOnServer ?? {})) {
                for (const id of list) if (latestOp.get(id) !== 'upsert') hiddenIds.add(id);
            }
            let hiddenSkipped = run.stubIds.size;
            // Kept by a role (or no-reason) reset: keel answers the id 404, and
            // the note is never created again until the feed names it.
            const leftViewIds = new Set<string>();
            for (const list of Object.values(this.plugin?.settings.leftView ?? {})) {
                for (const id of list) if (!latestOp.has(id) && !hiddenIds.has(id)) leftViewIds.add(id);
            }
            let leftViewSkipped = 0;
            let lastKnownSkipped = 0;

            // Partition local elements.
            const toCreate: { type: string; element: Record<string, unknown> }[] = [];
            /** `unstripped`: the payload as the note holds it, kept when a strip below took a link out of it (the record is compared with that too). */
            const toUpdate: { type: string; id: string; payload: Record<string, unknown>; unstripped?: Record<string, unknown> }[] = [];
            for (const category in worldData) {
                if (category === 'World') continue;
                const elements = worldData[category];
                if (!Array.isArray(elements)) continue;
                const type = category.toLowerCase();
                for (const raw of elements) {
                    const element = toV2Payload(raw as Record<string, unknown>);
                    const id = element.id ? String(element.id) : null;
                    if (!id) continue; // no identity — validator should have caught it
                    if (hiddenIds.has(id)) {
                        hiddenSkipped++;
                        continue;
                    }
                    if (leftViewIds.has(id)) {
                        leftViewSkipped++;
                        continue;
                    }
                    // A whole note kept as last known over a stub keel now
                    // serves: never sent, counted with the known-of notes.
                    if (this.plugin && isLastKnownId(this.plugin.settings, id)) {
                        lastKnownSkipped++;
                        continue;
                    }
                    if (serverIds.has(id)) {
                        const { id: _id, ...patchFields } = element;
                        toUpdate.push({ type, id, payload: patchFields });
                    } else {
                        toCreate.push({ type, element });
                    }
                }
            }
            const localIds = new Set<string>();
            // The ids the deleted list keeps: each note's own, and every id
            // its fields hold (a raw-id link to an element with no note
            // here), so a save leaves such a link out (the fix round, item 8).
            const guarded = new Set<string>();
            for (const category in worldData) {
                if (category === 'World') continue;
                const elements = worldData[category];
                if (!Array.isArray(elements)) continue;
                for (const raw of elements) {
                    const id = (raw as Record<string, unknown>).id;
                    if (id) localIds.add(String(id));
                    for (const v of Object.values(raw as Record<string, unknown>).flat()) {
                        if (typeof v === 'string' && ELEMENT_ID.test(v)) guarded.add(v);
                    }
                }
            }
            for (const id of localIds) guarded.add(id);
            // A note this run left out whole (an old-layout note, a note whose properties could not be read) still holds
            // its id: the deleted list keeps it, as it did while the note was read.
            for (const id of run.unparsedIds) guarded.add(id);
            for (const id of run.heldInOldNotes) guarded.add(id);
            const serverOnly = [...serverIds].filter(id => !localIds.has(id) && !run.knownOfIds.has(id) && !run.unparsedIds.has(id) && !run.stubIds.has(id)).length;

            // Deleted on onlyworlds.com: the walk's own deletes, plus the list a
            // save or Download kept. Their kept notes are never recreated
            // without the user's word.
            // A note with the trim mark is a reader's partial copy: never created (trimmedCreateRefusal), refused and named, and
            // its id left out of every other note's links, as a deleted one is, so their updates still land. Before the deleted question, so it never asks about one.
            const trimmedRefused: string[] = [];
            const trimmedIds: string[] = [];
            for (let i = toCreate.length - 1; i >= 0; i--) {
                const id = String(toCreate[i].element.id ?? '');
                if (!run.trimmedMarked.has(id)) continue;
                trimmedRefused.push(trimmedCreateRefusal(run.trimmedLabels.get(id) ?? id));
                trimmedIds.push(id);
                toCreate.splice(i, 1);
            }
            const leftOut = await this.askAboutDeleted(client, latestOp, serverIds, toCreate, guarded, new Set([...hiddenIds, ...leftViewIds]), run.hiddenMarked);
            for (const id of leftOut.ids) {
                const at = toCreate.findIndex(i => String(i.element.id) === id);
                if (at >= 0) toCreate.splice(at, 1);
            }
            // And out of every note's links, new and existing alike: keel
            // refuses a payload linking an element it does not have, all its
            // other fields with it. That is every id
            // deleted on onlyworlds.com and not being created again, whether a
            // note here holds it or not (round C, 5). The notes keep them.
            let linksStripped = 0;
            const strippedIds = new Set<string>();
            const strippedTargets = new Set<string>();
            /** A create keel refused (a held id of the same type is not one: that element exists and the link resolves): its id is out of the world, id to the words that name it. */
            const refusedCreates = new Map<string, string>();
            /** The creates the strip below already counted in `linksStripped`: a second strip of the same note is not a second note. */
            const countedCreates = new Set<string>();
            // A known-of note keel does not serve (out of view, or never on
            // this world's server): a link to it is refused, so it is left out.
            // One keel serves stays linked.
            const knownOfAbsent = [...run.knownOfIds].filter(id => !serverIds.has(id));
            // A stub whose element the feed serves again (unhidden since the pull) is still not sent, but a link to it stays: keel
            // puts back only links to what is still hidden, so a link left out here would be removed.
            const stripIds = [...[...leftOut.deleted].filter(id => !leftOut.recreate.has(id)), ...[...hiddenIds].filter(id => latestOp.get(id) !== 'upsert'), ...leftViewIds, ...knownOfAbsent, ...trimmedIds];
            // The targets a strip took out of the fields `keys` of a payload (a link still in `out` is not one).
            const strippedFrom = (fields: Record<string, unknown>, out: Record<string, unknown>, keys: readonly string[]): string[] => {
                const kept = new Set(Object.values(out).flat());
                return keys.flatMap(key => [fields[key]].flat()).filter((v): v is string => typeof v === 'string' && (stripIds.includes(v) || refusedCreates.has(v)) && !kept.has(v));
            };
            if (stripIds.length > 0) {
                const strip = (type: string, fields: Record<string, unknown>) => {
                    const out = withoutLinks(type, fields, stripIds);
                    return JSON.stringify(out) === JSON.stringify(fields) ? fields : out;
                };
                for (const item of toCreate) {
                    const out = strip(item.type, item.element);
                    if (out === item.element) continue;
                    linksStripped++;
                    countedCreates.add(String(item.element.id));
                    for (const id of strippedFrom(item.element, out, Object.keys(item.element))) strippedTargets.add(id);
                    item.element = out;
                }
                // An update is counted below, once the held-back compare says which of the fields a strip changed still travel.
                for (const item of toUpdate) {
                    const before = item.payload;
                    item.payload = strip(item.type, item.payload);
                    if (item.payload !== before) item.unstripped = before;
                }
            }

            const trimmedLeft = toUpdate.filter((u) => (run.trimmedNames.get(u.id) ?? []).length > 0).length;

            // Progress feedback — the sweep can run for a minute on a big world.
            new Notice(`Uploading ${toCreate.length + toUpdate.length} elements (${toCreate.length} new, ${toUpdate.length} existing)...`);

            // Creates first (/bulk — FK targets exist before updates run; links
            // among the batch's own items resolve server-side).
            //
            // ★ Count what keel ANSWERED, item by item. /bulk is HTTP 200 always,
            // non-atomic by default, with one result per item in request order:
            // { errors, items: [{ status: 201 created | 200 replaced | <error>,
            // id, error? }] } (keel core/bulk_api.py BulkResult). Counting
            // toCreate.length reported every refused item as created.
            // An item with no result is a failure, never a guess.
            let created = 0;
            let replaced = 0;
            const landed: string[] = [];
            const failures: string[] = [...run.refusedNotes, ...trimmedRefused];
            if (toCreate.length > 0) {
                const body = await client.bulkCreate(toCreate.map((item) => run.hiddenMarked.has(String(item.element.id)) ? { ...item, element: withCreateMark(item.element, true) } : item), { createOnly: true });
                const results = Array.isArray(body?.items) ? (body.items as unknown[]) : [];
                toCreate.forEach((item, i) => {
                    const r = (results[i] ?? null) as { status?: unknown; error?: { message?: unknown } } | null;
                    const status = typeof r?.status === 'number' ? r.status : null;
                    if (status === 201) {
                        created++;
                        landed.push(String(item.element.id));
                    } else if (status === 200) {
                        replaced++; // create_only (3.19.3) makes keel answer 409 for a held id; a 200 would be a replace
                        landed.push(String(item.element.id));
                    } else {
                        const name = item.element.name ? String(item.element.name) : String(item.element.id);
                        const why = bulkSlotWhy(r);
                        failures.push(`${item.type} "${name}": ${why}`);
                        if (r && !heldSameType(r)) refusedCreates.set(String(item.element.id), `${item.type.charAt(0).toUpperCase()}${item.type.slice(1)} "${name}" (not created)`);
                    }
                });
            }

            // A create keel refused is not in the world, and keel drops a link to it from a sibling of the same /bulk that landed (a
            // 201 with the field emptied, 21 Dec on production with a contributor's key: the notice said "1 failed" and nothing of the
            // link). The note keeps the link; the notice names it, and its mark is cleared as for any other link left out. An update
            // that links it is refused whole by keel (400 invalid_link, every other edit with it), so the link is left out of its payload
            // as a link to a deleted element is, and the loop below counts the note and names the target.
            if (refusedCreates.size > 0) {
                const refusedIds = [...refusedCreates.keys()];
                const landedSet = new Set(landed);
                for (const item of toCreate) {
                    const id = String(item.element.id);
                    if (!landedSet.has(id)) continue;
                    const out = withoutLinks(item.type, item.element, refusedIds);
                    if (JSON.stringify(out) === JSON.stringify(item.element)) continue;
                    const kept = new Set(Object.values(out).flat());
                    const lost = Object.values(item.element).flat().filter((v): v is string => typeof v === 'string' && refusedCreates.has(v) && !kept.has(v));
                    if (lost.length === 0) continue;
                    if (!countedCreates.has(id)) linksStripped++;
                    strippedIds.add(id);
                    for (const t of lost) strippedTargets.add(t);
                }
                for (const item of toUpdate) {
                    const out = withoutLinks(item.type, item.payload, refusedIds);
                    if (JSON.stringify(out) === JSON.stringify(item.payload)) continue;
                    if (!item.unstripped) item.unstripped = item.payload;
                    item.payload = out;
                }
            }

            // Updates, per element; collect failures instead of aborting the sweep.
            // Each PATCH carries the change_seq its note was last pulled or
            // saved at as If-Match: an element another
            // writer changed since is refused (412), not reverted, and named.
            const knownSeqs = run.knownSeqs ?? await readChangeSeqIndex(this.app, worldFolder);
            const heldRecord = run.heldLinks ?? await readHeldLinks(this.app, worldFolder);
            // What each update sends of its link fields, and what it records: the one reading of the record both the mark below and the
            // request after it stand on. A throw here is left to the update's own try, which names the note.
            const planOf = (item: typeof toUpdate[number]) => {
                // As Save does: a note with no group, whose number and mark agree (it showed the group the world holds), clears it.
                const knownSeq = knownSeqs[item.id] ?? null;
                // As Save does: a link field whose ids are the ones its note was pulled or saved with is left out, so a link the world
                // holds and the note was never shown stays. Only an entry at the If-Match number, which keel checks before it writes.
                // The compare is made on the list the note holds as well as on the one a strip left: a target hidden since the
                // pull is in the record, so the shorter list would read as the person's edit and send the world's own element out.
                // On an entry with no order that compare is a set's, so a reorder alone of such a note is held back while a target in it is hidden.
                const held = heldAt(heldRecord[item.id], knownSeq);
                const left = withoutUnchangedLinks(item.type, item.payload, held);
                const whole = item.unstripped ? withoutUnchangedLinks(item.type, item.unstripped, held) : left;
                const wholeBack = new Set(whole.heldBack);
                const linkSendable = Object.fromEntries(Object.entries(left.payload).filter(([key]) => !wholeBack.has(key)));
                const unordered = [...new Set([...left.unordered, ...whole.unordered])];
                // A field held back was not sent: it is recorded as the note was pulled or saved with it (hidden ids included), the baseline, not a read of the world.
                const recordFrom = item.unstripped ? { ...item.payload, ...Object.fromEntries(Object.entries(item.unstripped).filter(([key]) => wholeBack.has(key))) } : item.payload;
                return { knownSeq, held, wholeBack, linkSendable, unordered, recordFrom };
            };
            // A link left out as hidden or out of view is still the world's (keel puts it back): the entry keeps it where the note was
            // pulled or saved with it. One left out as deleted, or never in the entry, is not kept.
            // The feed's last word on an id decides: a delete with no hidden reason is gone for the world, whatever a stored list still says.
            const goneIds = new Set<string>();
            for (const change of walk.changes) {
                if (change.op === 'delete' && (change.reason === undefined || change.reason === 'deleted')) goneIds.add(change.id);
                else goneIds.delete(change.id);
            }
            const worldHolds = new Set([...[...hiddenIds].filter(id => latestOp.get(id) !== 'upsert'), ...leftViewIds, ...knownOfAbsent.filter(id => !latestOp.has(id))].filter(id => !goneIds.has(id)));
            const plans = new Map<string, ReturnType<typeof planOf>>();
            for (const item of toUpdate) {
                try { plans.set(item.id, planOf(item)); } catch { /* the update's own try reports it */ }
                const plan = plans.get(item.id);
                if (!item.unstripped || !plan) continue;
                // A strip changed these fields. One the compare holds back is not sent: the note holds what the world holds, and the world
                // loses nothing. One that goes (or is dropped whole) replaces or leaves out a link the note still holds: its mark goes
                // (before any request, so a write that lands and then fails to answer clears it too) and the notice names the targets.
                const changed = Object.keys(item.unstripped).filter(key => JSON.stringify(item.unstripped?.[key]) !== JSON.stringify(item.payload[key]) && !plan.wholeBack.has(key));
                if (changed.length === 0) continue;
                strippedIds.add(item.id);
                linksStripped++;
                for (const id of strippedFrom(item.unstripped, item.payload, changed)) strippedTargets.add(id);
            }
            const strippedNames = [...strippedTargets].map(id => refusedCreates.get(id) ?? leftOut.nameOf.get(id) ?? run.stubNames.get(id) ?? run.knownOfNames.get(id) ?? run.trimmedLabels.get(id) ?? feedName.get(id)
                ?? (hiddenIds.has(id) ? `an element hidden by the world's owner (${id})`
                    : leftViewIds.has(id) ? `an element no longer in your view (${id})` : `an element deleted there (${id})`));
            // /bulk answers no change_seq: a number kept for a created id is not its own.
            const seqs: Record<string, number | null> = {};
            for (const id of strippedIds) seqs[markKey(id)] = null;
            const knownGroups = groupKeysById(knownSeqs);
            for (const id of landed) { seqs[id] = null; seqs[heldKey(id)] = null; seqs[markKey(id)] = null; Object.assign(seqs, groupMarkClears(id, knownGroups)); }
            // An upload claims nothing about the bytes it sent: what it sends can leave out a value the note holds (a link that
            // resolves to nothing, a number the server rounds), so a mark made from it could stand for text the world does not
            // hold. It only keeps a mark that already matches: a note whose bytes are still what the last pull or save left has no
            // unsaved edit, so the next pull has nothing to copy. A note typed into since (or with no mark) loses its mark, as before.
            const keptMark = (id: string): number | null => {
                const bytes = run.sentBytes.get(id);
                const held = knownSeqs[markKey(id)];
                return bytes !== undefined && !strippedIds.has(id) && typeof held === 'number' && !holdsUnsavedEdits(bytes, held) ? held : null;
            };
            const stale: string[] = [];
            let updated = 0;
            const progressEvery = 50;
            // The notes an update sent for a lens: what the person holds now, added to what the record already says they were served.
            const sentLensKeys: Record<string, string[]> = {};
            // The links each update that landed records: what its note holds, less the links stripped above (they never travelled).
            const heldEntries: Record<string, HeldEntry | null> = Object.fromEntries([...landed].map((id) => [id, null]));
            // An element this key may not change, where the compare finds nothing to send (Save's "already up to date" compare),
            // is not counted as a failure. The compare cannot see everything a person may have removed or rewritten, so every
            // such element is still named: nothing keel refused goes unsaid.
            const worldElement = new Map<string, Record<string, unknown>>();
            for (const change of walk.changes) {
                const element = (change as { element?: unknown }).element;
                if (change.op === 'upsert' && element) worldElement.set(change.id, element as Record<string, unknown>);
            }
            const wouldChangeNothing = (item: typeof toUpdate[number]): boolean => {
                const held = worldElement.get(item.id);
                return held !== undefined
                    && Object.keys(keepServerEscapes(diffPayload(withGroupCleared(item.unstripped ?? item.payload, true), held), held)).length === 0;
            };
            const notUpdated: Array<{ name: string; type: string; rank: number }> = [];
            // 2: the note's bytes differ from what the last pull or save left. 1: no mark, so it cannot be told. 0: untouched.
            const editRank = (id: string): number => {
                const bytes = run.sentBytes.get(id);
                const held = knownSeqs[markKey(id)];
                return bytes === undefined || typeof held !== 'number' ? 1 : holdsUnsavedEdits(bytes, held) ? 2 : 0;
            };
            for (const item of toUpdate) {
                const name = item.payload.name ? String(item.payload.name) : item.id;
                try {
                    const { knownSeq, held, linkSendable, unordered, recordFrom } = plans.get(item.id) ?? planOf(item);
                    const body = withGroupCleared(linkSendable, knownSeq !== null && knownSeqs[heldKey(item.id)] === knownSeq);
                    // As Save does: the note's seal, byte for byte, beside the fields read from the same bytes (none: no key).
                    const saved = await client.update(item.type, item.id, withLeftOutSeal(body, run.seals.get(item.id)), { ifMatch: knownSeq });
                    seqs[item.id] = changeSeqOf(saved);
                    heldEntries[item.id] = withWorldHolds(item.type, entryToRecord(item.type, recordFrom, seqs[item.id], heldRecord[item.id], unordered), held, (_key, id) => worldHolds.has(id));
                    const sentKeys = noteKeysOf(body.x_lens);
                    if (sentKeys) sentLensKeys[item.id] = sentKeys;
                    seqs[heldKey(item.id)] = holdsGroup(item.payload) ? changeSeqOf(saved) : null;
                    const mark = keptMark(item.id);
                    seqs[markKey(item.id)] = mark; // the note is not refreshed: its mark stays only where it still matches
                    // The group marks stand on the same condition: a note nobody typed into still holds each property as the last
                    // pull or save recorded it, so the next pull can still tell an entry another client removed from one typed.
                    if (mark === null) Object.assign(seqs, groupMarkClears(item.id, knownGroups));
                    updated++;
                    if (updated % progressEvery === 0) {
                        new Notice(`Uploading... ${updated}/${toUpdate.length}`);
                    }
                } catch (e) {
                    if (isStaleWrite(e)) {
                        stale.push(`${item.type.charAt(0).toUpperCase()}${item.type.slice(1)} "${name}"`);
                        continue;
                    }
                    if (e instanceof V2ApiError && e.status === 403 && e.code === 'not_author' && wouldChangeNothing(item)) {
                        notUpdated.push({ name, type: item.type, rank: editRank(item.id) });
                        continue;
                    }
                    failures.push(`${item.type} "${name}": ${e instanceof Error ? e.message : String(e)}`);
                }
            }
            await recordChangeSeqs(this.app, worldFolder, seqs);
            // A created id has no pulled copy: no record of served lens notes (Upload sends no null, and a later Save has nothing to compare with).
            const lensRecord = await readServedLensNotes(this.app, worldFolder);
            const lensEntries: Record<string, string[] | null> = Object.fromEntries([...landed].map((id) => [id, null]));
            // An update that landed adds the notes it sent to the lens's record (Upload sends no null): a note added here can be removed by a later Save.
            for (const [id, keys] of Object.entries(sentLensKeys)) lensEntries[id] = [...new Set([...(lensRecord[id] ?? []), ...keys])].sort();
            await recordServedLensNotes(this.app, worldFolder, lensEntries);
            // A created id has no pulled copy either: no record of its links, so its next save sends every one that differs.
            await recordHeldLinks(this.app, worldFolder, heldEntries);

            // The world's own units (standard 00.31.00): sent only when World.md
            // changed them. Never aborts the sweep: the elements already landed.
            let unitsNote = '';
            try {
                const sentUnits = await pushWorldUnits(client, this.localWorldUnits(worldData));
                if (Object.keys(sentUnits).length > 0) unitsNote = ' World units updated.';
            } catch (e) {
                const why = e instanceof V2ApiError && e.status === 403
                    ? 'only the world\'s owner can change them'
                    : (e instanceof Error ? e.message : String(e));
                console.error('Upload: world units not sent:', e);
                unitsNote = ` World units not sent: ${why}.`;
            }

            const failedNote = failures.length > 0 ? `, ${failures.length} failed` : '';
            let summary = `Upload complete: ${created} created, ${updated + replaced} updated${failedNote}.${unitsNote}`;
            if (notUpdated.length > 0) {
                const n = notUpdated.length;
                notUpdated.sort((a, b) => b.rank - a.rank);
                summary += ` This key may not change ${n} element${n === 1 ? '' : 's'}, not updated: ${notUpdated.slice(0, 3).map(e => e.name).join(', ')}${n > 3 ? ` +${n - 3} more (all named in the console)` : ''}.`;
                console.warn('[OnlyWorlds] Upload, not updated (this key may not change them):\n' + notUpdated.map(e => `${e.type} "${e.name}"${e.rank === 2 ? ' (changed since the last pull or save)' : ''}`).join('\n'));
            }
            if (serverOnly > 0) {
                summary += ` ${serverOnly} element${serverOnly === 1 ? '' : 's'} exist only on the server (not deleted).`;
            }
            if (trimmedLeft > 0) {
                summary += ` ${trimmedLeft} note${trimmedLeft === 1 ? '' : 's'} you were shown with someone hidden kept ${trimmedLeft === 1 ? 'its' : 'their'} recipients, sender or lens anchors as onlyworlds.com holds them (not sent).`;
            }
            if (linksStripped > 0) {
                summary += ` Links to ${strippedNames.join(', ')} left out of ${linksStripped} note${linksStripped === 1 ? '' : 's'}.`;
            }
            if (hiddenSkipped > 0) {
                summary += ` ${hiddenSkipped} note${hiddenSkipped === 1 ? '' : 's'} hidden by the world's owner ${hiddenSkipped === 1 ? 'was' : 'were'} not sent.`;
            }
            if (leftViewSkipped > 0) {
                summary += ` ${leftViewSkipped} note${leftViewSkipped === 1 ? '' : 's'} no longer in your view ${leftViewSkipped === 1 ? 'was' : 'were'} not sent.`;
            }
            const knownOfSkipped = run.knownOfIds.size + lastKnownSkipped;
            if (knownOfSkipped > 0) {
                summary += ` ${knownOfSkipped} known-of note${knownOfSkipped === 1 ? ' was' : 's were'} not sent.`;
            }
            if (run.dependsOnKept.length > 0) {
                const n = run.dependsOnKept.length;
                const shown = run.dependsOnKept.slice(0, 3).join(', ') + (n > 3 ? ` +${n - 3} more` : '');
                summary += ` Your lines under "Depends on" in ${shown} were kept in ${n === 1 ? 'the note' : 'those notes'}, not sent.`;
            }
            new Notice(summary, 8000);
            if (stale.length > 0) new Notice(staleUploadMessage(stale), 15000);
            if (leftOut.names.length > 0) {
                new Notice(`Left out, deleted on onlyworlds.com: ${leftOut.names.join(', ')}. Their notes are kept.`, 12000);
            }
            const recreated = landed.filter(id => leftOut.recreate.has(id));
            if (this.plugin && recreated.length > 0) await forgetDeleted(this.plugin, leftOut.worldId, recreated);
            if (run.ambiguousLinks.length > 0) {
                new Notice(ambiguousLinksMessage(run.ambiguousLinks, run.typelessLinks), 15000);
            }
            if (run.unresolvedLinks.length > 0) {
                const names = [...new Set(run.unresolvedLinks)];
                console.warn('[OnlyWorlds] Upload, links not sent:\n' + names.join('\n'));
                new Notice(`Not sent, because they match no element note of this world: ${names.slice(0, 3).join('; ')}${names.length > 3 ? `; +${names.length - 3} more (all named in the console)` : ''}. The field holding each link is not sent (a note onlyworlds.com already has keeps its value). Create the note or correct the link, then upload again.`, 15000);
            }
            if (run.oldLayoutNotes.length > 0) {
                const shown = run.oldLayoutNotes.slice(0, 5).map(n => n.label).join(', ');
                const more = run.oldLayoutNotes.length - 5;
                new Notice(`${run.oldLayoutNotes.length} note${run.oldLayoutNotes.length === 1 ? ' is' : 's are'} still in the old layout and not sent: ${shown}${more > 0 ? ` and ${more} more (named in the console)` : ''}. Run Migrate world first, then upload again.`, 15000);
            }
            if (run.damagedNotes.length > 0) {
                const n = run.damagedNotes.length;
                if (n > 3) console.warn('[OnlyWorlds] Upload, notes not read:\n' + run.damagedNotes.join('\n'));
                new Notice(`${n} note${n === 1 ? '' : 's'} could not be read and ${n === 1 ? 'was' : 'were'} not sent: ${run.damagedNotes.slice(0, 3).join(', ')}${n > 3 ? ` and ${n - 3} more (all named in the console)` : ''}. Fix the lines between the two ---, and leave nothing above the first one. Delete a spare copy instead.`, 15000);
            }
            if (failures.length > 0) {
                console.error('Upload failures:', failures);
                // The old notes were named by their own notice above: this one counts and names what else failed.
                const unexplained = failures.filter(f => !run.oldLayoutMessages.has(f));
                if (unexplained.length > 0) new Notice(`${unexplained.length} element${unexplained.length === 1 ? '' : 's'} failed — first: ${unexplained[0]}`, 15000);
            }
        } catch (error) {
            console.error('Upload error:', error);
            if (error instanceof V2ApiError) {
                if (isRevokedAnswer(error)) {
                    new Notice(`Upload failed: ${WORLD_KEY_REVOKED}`, 12000);
                } else if (error.status === 401 || error.status === 403) {
                    new Notice('Upload failed: Invalid PIN or API key, or the key lacks write access.');
                } else {
                    new Notice(`Upload failed: ${error.message}`, 15000);
                }
            } else {
                new Notice(`Error during upload: ${error instanceof Error ? error.message : 'Unknown error'}`);
            }
        }
    }

    
    
    

    /** Collects the world's notes into upload data, with the run that holds this upload's state. */
    async collectRun(worldFolder: string) {
        const run = new UploadRun();
        // Read before any note's text: a note saved after this read carries a newer number than the text collected here.
        run.knownSeqs = await readChangeSeqIndex(this.app, worldFolder);
        run.heldLinks = await readHeldLinks(this.app, worldFolder);
        const data = await this.collectInto(worldFolder, run);
        return { data, run };
    }

    /** The upload data alone, for callers that need no run. */
    async collectWorldData(worldFolder: string) {
        return (await this.collectRun(worldFolder)).data;
    }

    private async collectInto(worldFolder: string, run: UploadRun) {
        const fs = this.app.vault.adapter;
        let worldData: Record<string, unknown> = {};
    
        // Path to the 'World' file inside the selected world folder
        const worldFilePath = normalizePath(`OnlyWorlds/Worlds/${worldFolder}/World.md`);
    
        // Read the 'World' file content and parse it
        try {
            const worldFileContent = await fs.read(worldFilePath); 
            const worldInfo = this.parseWorldFile(worldFileContent);
            // The unit lines are read by their own tolerant parser: a present
            // line is a value ("" = not set), an absent line stays absent.
            worldData['World'] = { ...worldInfo, ...parseWorldUnits(worldFileContent) }; // Directly assign the object, not in an array
        } catch (error) {
            console.error('Error reading World file:', error);
            const msg = error instanceof Error ? error.message : String(error);
            new Notice('Could not read the World file: ' + msg);
            return {}; // Stop further processing if the World file cannot be read
        }
    
        // Two notes holding one id are both refused, by note (the Markdown profile, sentence 1): a copy kept in an
        // archive folder must not overwrite the element, and neither is the element's to choose. Counted over every
        // listed note before any other refusal, so a note refused for something else never makes its twin look
        // unique. A known-of note and a hidden element's stub are never sent, so they hold no id among the sent notes.
        // Each note counts by the id Upload sends for it, as readElement reads it from the same bytes; an old span
        // note is never sent, so it counts for nothing here (it is named and left out below).
        // The listing is this run's own, passed to every reader of it: two uploads on this one command never share it.
        const { notes: listedNotes, unreadable, damaged } = await worldElementNotesFromBytes(this.app, worldFolder);
        const listing: ListedNote[] = listedNotes.map(({ file, category, content, id }) => ({ file, type: category.toLowerCase(), content, id }));
        // A note that could not be read stops the upload before any request: its id is unknown, so no duplicate
        // count over the rest can be shown whole. Named by its path; the caller sends nothing for an empty result.
        if (unreadable.length > 0) {
            new Notice(unreadableStopMessage(unreadable, 'nothing was sent'), 15000);
            return {};
        }
        // Named by path (it may share its name with a healthy note) and left out; it decides nothing about other notes.
        for (const { file, content } of damaged) {
            // Its id is held here either way, so its element is not counted as only on the server.
            run.unparsedIds.add(String(ownFrontmatterId(content)).replace(/^["']|["']$/g, ''));
            // A hidden element's stub and a known-of note are never sent, damaged or not: nothing to ask for.
            if (isStubNote(content) || isKnownOfNote(content)) continue;
            run.damagedNotes.push(file.path);
        }
        const counted = listing.filter((n) => !isKnownOfNote(n.content) && !isStubNote(n.content));
        // An old-layout note is refused whole below, but its id still counts: a front-matter note that holds the same id
        // (an archive copy) must not be sent over the element, as before (the Markdown profile, sentence 1).
        const twins = duplicateIds(counted.map((n) => (isOldSpanNote(n.content) ? oldSpanNoteIdOnly(n.content) : n.id)));
        const twinRefusal = (category: string, name: unknown, id: string) =>
            `${category} "${String(name ?? id)}" not sent: another note holds the same id. Keep one of them, then try again.`;

        // Iterate over categories to collect their data
        for (const categoryKey in Category) {
            const category = Category[categoryKey];
            if (isNaN(Number(category))) {
                // The type's notes, wherever they sit in the world's folder (the Markdown profile, sentences 1 and 2).
                // Each note was read once, and everything below is decided from those bytes.
                const notes = notesOfType(listing, category);

                const categoryData = await Promise.all(notes.map(async ({ file, content: fileContent, id: listedId }) => {
                    // Phase B: frontmatter notes read via the shared element reader
                    // (id + typed fields + extension namespaces preserved); a note still
                    // in the old layout was named and left out above.
                    if (isKnownOfNote(fileContent) && !isStubNote(fileContent)) {
                        // Known of: a stub of the server's element, never sent
                        // (the folder spec §4.4 rule 3). Links to
                        // it are real and travel; it is counted in the summary.
                        const id = parseRawFrontmatterScalars(splitNote(fileContent).frontmatter, ['id']).id;
                        if (id) {
                            run.knownOfIds.add(id);
                            run.knownOfNames.set(id, `${category} "${file.basename}"`);
                        }
                        return {};
                    }
                    if (isStubNote(fileContent)) {
                        // Hidden by the world's owner: the stub holds no field
                        // of the element, and is never sent.
                        const id = parseRawFrontmatterScalars(splitNote(fileContent).frontmatter, ['id']).id;
                        if (id) {
                            run.stubIds.add(id);
                            run.stubNames.set(id, `${category} "${file.basename}"`);
                        }
                        return {};
                    }
                    const unparsed = unparsedNoteRefusal(`${category} "${file.basename}"`, fileContent, 'sent');
                    if (unparsed) {
                        run.refusedNotes.push(unparsed);
                        run.unparsedIds.add(String(ownFrontmatterId(fileContent)).replace(/^["']|["']$/g, ''));
                        return {};
                    }
                    // A note in the old layout (isOldSpanNote: no front matter, every line a span field or group line)
                    // is never read here: Upload has one reader, readElement, and Migrate world is the road that
                    // carries an old note across. The note is left out whole and named, never sent short; its id
                    // is not the server's to count as missing. Any other note is read by its front matter, or is
                    // the person's own, so a quoted Id line is never sent as an id.
                    if (isOldSpanNote(fileContent)) {
                        // Span lines with no Id line show the old format and are no element: skipped in silence, as before.
                        const oldId = oldSpanNoteIdOnly(fileContent);
                        if (!oldId) return {};
                        const refusal = oldLayoutRefusal(`${category} "${file.basename}"`, 'sent');
                        run.refusedNotes.push(refusal);
                        run.oldLayoutMessages.add(refusal);
                        if (oldId) run.unparsedIds.add(oldId);
                        // The ids written in it, entities decoded first (`&#45;` is a dash); text no reader can decode is scanned as written.
                        const written = fileContent.split(/\r?\n/).map((line) => { try { return decodeHtmlEntities(line); } catch { return line; } }).join('\n');
                        for (const held of written.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi) ?? []) run.heldInOldNotes.add(held.toLowerCase());
                        run.oldLayoutNotes.push({ id: oldId, label: `${category} "${file.basename}"` });
                        return {};
                    }
                    if (file instanceof TFile) {
                        const parsed = await readElement(this.app, file, { content: fileContent });
                        // id rides OUTSIDE parsed.fields — without it the upload
                        // sweep's `if (!id) continue` silently skips every
                        // frontmatter element (gate finding, 2026-07-16).
                        // An id that is no lower-case UUID never makes an element (sentence 1): left out and named.
                        const notUuid = parsed && notUuidIdRefusal(`${category} "${parsed.name}"`, listedId, 'sent');
                        if (notUuid) {
                            run.refusedNotes.push(notUuid);
                            return {};
                        }
                        if (parsed && listedId && twins.has(listedId)) {
                            run.refusedNotes.push(twinRefusal(category, parsed.name, listedId));
                            return {};
                        }
                        // Never sent cut short (a fence that never closes, a heading twice): named in the summary instead.
                        const refusal = parsed && readRefusal(parsed, `${category} "${parsed.name}"`);
                        if (refusal) {
                            run.refusedNotes.push(refusal);
                            return {};
                        }
                        if (parsed?.ownConflicts) {
                            run.refusedNotes.push(ownConflictMessage(`${category} "${parsed.name}"`, parsed.ownConflicts));
                            return {};
                        }
                        if (parsed) {
                            run.ambiguousLinks.push(...parsed.ambiguousLinks);
                            for (const name of new Set(parsed.unresolvedLinks)) run.unresolvedLinks.push(`${category} "${parsed.name}": ${name}`);
                            run.typelessLinks.push(...(parsed.typelessLinks ?? []));
                            if (parsed.dependsOnKept) run.dependsOnKept.push(file.basename);
                            run.sentBytes.set(String(parsed.id), fileContent);
                            if (parsed.hidden === true) run.hiddenMarked.add(String(parsed.id));
                            if (parsed.leftOutSeal !== undefined) run.seals.set(String(parsed.id), parsed.leftOutSeal);
                            const names = servedTrimmedFields(parsed.servedTrimmed, parsed.category);
                            if (names.length > 0) run.trimmedNames.set(String(parsed.id), names);
                            if (holdsTrimMark(parsed.servedTrimmed, parsed.category)) {
                                run.trimmedMarked.add(String(parsed.id));
                                run.trimmedLabels.set(String(parsed.id), `${category} "${parsed.name}"`);
                            }
                            return { id: parsed.id, ...parsed.fields };
                        }
                    }
                    return {};
                }));
    
                // Filter out empty entries
                worldData[category] = categoryData.filter(item => Object.keys(item).length > 0);
            }
        }

        // Add debug logging at the end of the method, before returning the data
        try {
         //   console.log("WORLD DATA COLLECTION COMPLETE - Raw data structure:");
         //   console.log(JSON.stringify(worldData, null, 2));
            
            return worldData;
        } catch (error) {
            console.error("Error collecting world data:", error);
            new Notice("Error collecting world data: " + (error instanceof Error ? error.message : "Unknown error"));
            return null;
        }
    }
    
    /**
     * The new elements of this sweep that were deleted on onlyworlds.com: the
     * walk's own latest delete for an id, or an id in the deleted list a save or
     * Download kept (settings.deletedOnServer). The list is brought up to the
     * walk (a full walk from the epoch, so it is current) and kept. When any is
     * about to be created, one dialog asks "create them again?": Create again
     * keeps them in the batch (`recreate`), Leave out returns them (`ids`,
     * named in `names`).
     */
    private async askAboutDeleted(
        client: V2Client,
        latestOp: Map<string, string>,
        serverIds: Set<string>,
        toCreate: { type: string; element: Record<string, unknown> }[],
        guardedIds: Set<string>,
        hiddenIds: Set<string> = new Set(),
        markedIds: Set<string> = new Set()
    ): Promise<{ ids: string[]; names: string[]; recreate: Set<string>; worldId: string; deleted: Set<string>; nameOf: Map<string, string> }> {
        const none = { ids: [], names: [], recreate: new Set<string>(), worldId: '', deleted: new Set<string>(), nameOf: new Map<string, string>() };
        let worldId = '';
        try {
            worldId = String((await client.getWorld()).id ?? '');
        } catch {
            worldId = '';
        }
        const deleted = new Set<string>();
        for (const id of (worldId && this.plugin?.settings.deletedOnServer?.[worldId]) || []) {
            if (!serverIds.has(id)) deleted.add(id);
        }
        for (const [id, op] of latestOp) {
            if (op === 'delete') deleted.add(id);
            else deleted.delete(id);
        }
        // A hidden id is never offered back, nor kept on the deleted list.
        for (const id of hiddenIds) deleted.delete(id);
        if (worldId && this.plugin) {
            // Kept: only ids with a note in this vault or linked from one, the
            // ones the list guards (the fix round, item 8).
            this.plugin.settings.deletedOnServer = {
                ...(this.plugin.settings.deletedOnServer ?? {}),
                [worldId]: [...deleted].filter(id => guardedIds.has(id)),
            };
            try { await this.plugin.saveSettings(); } catch { /* the list is right for this sweep */ }
        }
        const again = toCreate.filter(i => deleted.has(String(i.element.id)));
        if (again.length === 0) return { ...none, worldId, deleted };
        const names = again.map(i => `${i.type.charAt(0).toUpperCase()}${i.type.slice(1)} "${String(i.element.name ?? i.element.id)}"${markedIds.has(String(i.element.id)) ? ' (hidden)' : ''}`);
        const one = again.length === 1;
        const yes = await confirm(
            this.app,
            `${one ? '1 element was' : `${again.length} elements were`} deleted on onlyworlds.com: create ${one ? 'it' : 'them'} again?`,
            [...names, `Their notes are still in the vault. Creating ${one ? 'it' : 'them'} again brings ${one ? 'it' : 'them'} back for everyone in the world${again.some(i => markedIds.has(String(i.element.id))) ? ' (a note marked hidden comes back hidden: only the owner and co-builders see it)' : ''}; Leave out uploads everything else.`],
            'Create again',
            'Leave out'
        );
        const ids = again.map(i => String(i.element.id));
        const nameOf = new Map(ids.map((id, n) => [id, names[n]]));
        return yes
            ? { ids: [], names: [], recreate: new Set(ids), worldId, deleted, nameOf }
            : { ids, names, recreate: new Set<string>(), worldId, deleted, nameOf };
    }

    /** The unit fields collectWorldData read from World.md (absent stays absent). */
    private localWorldUnits(worldData: Record<string, unknown>): WorldUnits {
        const world = worldData['World'];
        const units: WorldUnits = {};
        if (!world || typeof world !== 'object') return units;
        for (const field of WORLD_UNIT_FIELDS) {
            const v = (world as Record<string, unknown>)[field];
            if (typeof v === 'string') units[field] = v;
        }
        return units;
    }

    private parseWorldFile(content: string): Record<string, string | string[]> {
        const data: Record<string, string | string[]> = {};
    
        const sectionPattern = /^##\s*(.+)$/; // Pattern to identify sections
        const keyValuePattern = /- \*\*(.*?):\*\* (.*)/; // Pattern for key-value pairs
    
        const lines = content.split('\n');
        lines.forEach(line => {
            const sectionMatch = line.match(sectionPattern);
            if (sectionMatch) {
                return;
            }
    
            const match = line.match(keyValuePattern);
            if (match) {
                let key = this.toSnakeCase(match[1].replace(/\*\*/g, ''));
                const value = match[2].trim();
                
                // Special handling for image field
                if (key === 'image' || key === 'image_url') {
                    // If the image value is 'None', set it to empty string
                    if (value === 'None' || value === 'No image set') {
                        data[key] = '';
                    } else {
                        data[key] = value;
                    }
                } else if (key === 'time_format_names' || key === 'time_format_equivalents') {
                    // Support both formats:
                    // 1. If the value is already a JSON array string (starts with '[')
                    if (value.startsWith('[') && value.endsWith(']')) {
                        try {
                            // Parse as JSON array
                            data[key] = JSON.parse(value);
                        } catch {
                            // If parsing fails, fall back to comma-separated string
                            data[key] = value.split(',').map(item => item.trim());
                        }
                    } else {
                        // 2. Parse as comma-separated string
                        data[key] = value.split(',').map(item => item.trim());
                    }
                } else {
                    data[key] = value;
                }
            }
        });
    
        return data;
    }
    
    
    
    // Helper method to convert strings to snake_case
    toSnakeCase(input: string): string {
        return input.toLowerCase().replace(/\s+/g, '_').replace(/\(|\)|,/g, '');
    }
}
