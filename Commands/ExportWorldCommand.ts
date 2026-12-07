import { ValidateExportResultModal } from '../Modals/ValidateExportResultModal';
import { WorldPinSelectionModal } from '../Modals/WorldPinSelectionModal';
import { App, normalizePath, Notice, PluginManifest, TFile } from 'obsidian';
import { WorldService, sanitizeFileName } from '../Scripts/WorldService';
import { Category } from '../enums';
import { ValidateWorldCommand } from './ValidateWorldCommand';
import { decodeHtmlEntities } from '../Scripts/htmlEntities';
import { bulkSlotWhy, isStaleWrite, toV2Payload, V2ApiError, V2Client } from '../client-v2';
import { changeSeqOf, heldKey, readChangeSeqIndex, recordChangeSeqs } from '../vault/change-seq-index';
import { readServedLensNotes, recordServedLensNotes } from '../vault/served-lens-notes';
import { noteKeysOf } from '../vault/served-lens-notes-core';
import { readHeldLinks, recordHeldLinks, type HeldLinksRecord } from '../vault/held-links';
import { entryToRecord, heldAt, withoutUnchangedLinks, type HeldEntry } from '../vault/held-links-core';
import { groupKeysById, groupMarkClears, holdsUnsavedEdits, markKey } from '../vault/note-mark-core';
import { staleUploadMessage } from '../sync/stale-save';
import { LOCAL_WORLD_SYNC_MESSAGE, READ_ONLY_WORLD_MESSAGE, resolveWorldKey, splitWorldsByWrite } from '../vault/world-key';
import { duplicateIds, emittedIdKey, notUuidIdRefusal, ownConflictMessage, trimmedCreateRefusal, readElement, readRefusal, unreadableStopMessage, unparsedNoteRefusal, ownFrontmatterId, worldElementNotesFromBytes } from '../vault/element-file';
import { holdsGroup, holdsTrimMark, isOldSpanNote, parseRawFrontmatterScalars, servedTrimmedFields, splitNote, withGroupCleared, withLeftOutSeal } from '../vault/element-transform';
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
    /** Link fields omitted from the current sweep because a link couldn't be
     *  resolved locally (server values preserved) — surfaced in the summary. */
    skippedLinkFields = 0;
    /** Generic-link names left out because they match several types (row 2). */
    ambiguousLinks: string[] = [];
    /** Notes this sweep does not send whole (an unclosed code fence), each with why (round C, 1). */
    refusedNotes: string[] = [];
    /** Notes whose `### Depends on` holds lines a person wrote: kept in the note, never sent, named in the summary. */
    dependsOnKept: string[] = [];
    /** The ids of this sweep's stubs: notes of elements hidden by the world's owner, never sent. */
    stubIds = new Set<string>();
    /** Ids of notes left out because their properties do not parse: named, and not counted as only on the server. */
    unparsedIds = new Set<string>();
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

        // If a PIN is cached/persisted AND we have an active world, skip the picker.
        const cachedPin = this.plugin ? await this.plugin.pinCache.get() : null;
        if (cachedPin && activeWorldName) {
            const pinNum = parseInt(cachedPin, 10);
            if (!isNaN(pinNum)) {
                await this.runExport(pinNum, activeWorldName);
                return;
            }
        }

        const picker = new WorldPinSelectionModal(this.app, async (pin: number, worldFolder: string) => {
            await this.runExport(pin, worldFolder);
        }, activeWorldName);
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
            new ValidateExportResultModal(this.app, validator.errors, validator.elementCount, validator.errorCount, worldFolder).open();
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
        const validator = new ValidateWorldCommand(this.app, this.manifest, this.worldService, false);
        await validator.execute(worldFolder);

        const validationModal = new ValidateExportResultModal(this.app, validator.errors, validator.elementCount, validator.errorCount, worldFolder);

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
            const toUpdate: { type: string; id: string; payload: Record<string, unknown> }[] = [];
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
            const leftOut = await this.askAboutDeleted(client, latestOp, serverIds, toCreate, guarded, new Set([...hiddenIds, ...leftViewIds]));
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
            // A known-of note keel does not serve (out of view, or never on
            // this world's server): a link to it is refused, so it is left out.
            // One keel serves stays linked.
            const knownOfAbsent = [...run.knownOfIds].filter(id => !serverIds.has(id));
            // A stub whose element the feed serves again (unhidden since the pull) is still not sent, but a link to it stays: keel
            // puts back only links to what is still hidden, so a link left out here would be removed.
            const stripIds = [...[...leftOut.deleted].filter(id => !leftOut.recreate.has(id)), ...[...hiddenIds].filter(id => latestOp.get(id) !== 'upsert'), ...leftViewIds, ...knownOfAbsent, ...trimmedIds];
            if (stripIds.length > 0) {
                const strip = (type: string, fields: Record<string, unknown>) => {
                    const out = withoutLinks(type, fields, stripIds);
                    if (JSON.stringify(out) === JSON.stringify(fields)) return fields;
                    linksStripped++;
                    const kept = new Set(Object.values(out).flat());
                    for (const v of Object.values(fields).flat()) {
                        if (typeof v === 'string' && stripIds.includes(v) && !kept.has(v)) strippedTargets.add(v);
                    }
                    return out;
                };
                for (const item of toCreate) item.element = strip(item.type, item.element);
                for (const item of toUpdate) {
                    const before = item.payload;
                    item.payload = strip(item.type, item.payload);
                    // A PATCH of a stripped payload replaces the field: the world loses a link the note still holds, so the note's mark goes
                    // (before any request, so a write that lands and then fails to answer clears it too).
                    if (item.payload !== before) strippedIds.add(item.id);
                }
            }
            const strippedNames = [...strippedTargets].map(id => leftOut.nameOf.get(id) ?? run.stubNames.get(id) ?? run.knownOfNames.get(id) ?? run.trimmedLabels.get(id) ?? feedName.get(id)
                ?? (hiddenIds.has(id) ? `an element hidden by the world's owner (${id})`
                    : leftViewIds.has(id) ? `an element no longer in your view (${id})` : `an element deleted there (${id})`));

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
                const body = await client.bulkCreate(toCreate, { createOnly: true });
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
                    }
                });
            }

            // Updates, per element; collect failures instead of aborting the sweep.
            // Each PATCH carries the change_seq its note was last pulled or
            // saved at as If-Match: an element another
            // writer changed since is refused (412), not reverted, and named.
            const knownSeqs = run.knownSeqs ?? await readChangeSeqIndex(this.app, worldFolder);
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
            const heldRecord = run.heldLinks ?? await readHeldLinks(this.app, worldFolder);
            // The links each update that landed records: what its note holds, less the links stripped above (they never travelled).
            const heldEntries: Record<string, HeldEntry | null> = Object.fromEntries([...landed].map((id) => [id, null]));
            for (const item of toUpdate) {
                const name = item.payload.name ? String(item.payload.name) : item.id;
                try {
                    // As Save does: a note with no group, whose number and mark agree (it showed the group the world holds), clears it.
                    const knownSeq = knownSeqs[item.id] ?? null;
                    // As Save does: a link field whose ids are the ones its note was pulled or saved with is left out, so a link the world
                    // holds and the note was never shown stays. Only an entry at the If-Match number, which keel checks before it writes.
                    const linkSendable = withoutUnchangedLinks(item.type, item.payload, heldAt(heldRecord[item.id], knownSeq)).payload;
                    const body = withGroupCleared(linkSendable, knownSeq !== null && knownSeqs[heldKey(item.id)] === knownSeq);
                    // As Save does: the note's seal, byte for byte, beside the fields read from the same bytes (none: no key).
                    const saved = await client.update(item.type, item.id, withLeftOutSeal(body, run.seals.get(item.id)), { ifMatch: knownSeq });
                    seqs[item.id] = changeSeqOf(saved);
                    heldEntries[item.id] = entryToRecord(item.type, item.payload, seqs[item.id], heldRecord[item.id]);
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
            if (run.skippedLinkFields > 0) {
                new Notice(`${run.skippedLinkFields} link field${run.skippedLinkFields === 1 ? '' : 's'} skipped (unresolvable links) — server values kept. See console for details.`, 10000);
            }
            if (run.ambiguousLinks.length > 0) {
                new Notice(ambiguousLinksMessage(run.ambiguousLinks), 15000);
            }
            if (failures.length > 0) {
                console.error('Upload failures:', failures);
                new Notice(`${failures.length} element${failures.length === 1 ? '' : 's'} failed — first: ${failures[0]}`, 15000);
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
        // Each note counts by the id Upload sends for it: a front-matter note's, as readElement reads it from the same
        // bytes; an old span note's, as Upload's own span parser reads it, so every old span note is parsed once here
        // and the pass below uses that result.
        // The listing is this run's own, passed to every reader of it: two uploads on this one command never share it.
        const { notes: listedNotes, unreadable } = await worldElementNotesFromBytes(this.app, worldFolder);
        const listing: ListedNote[] = listedNotes.map(({ file, category, content, id }) => ({ file, type: category.toLowerCase(), content, id }));
        // A note that could not be read stops the upload before any request: its id is unknown, so no duplicate
        // count over the rest can be shown whole. Named by its path; the caller sends nothing for an empty result.
        if (unreadable.length > 0) {
            new Notice(unreadableStopMessage(unreadable, 'nothing was sent'), 15000);
            return {};
        }
        const counted = listing.filter((n) => !isKnownOfNote(n.content) && !isStubNote(n.content));
        const oldParsed = new Map<TFile, Record<string, unknown>>();
        for (const n of counted) if (isOldSpanNote(n.content)) oldParsed.set(n.file, await this.parseTemplate(n.content, listing, run));
        const twins = duplicateIds(counted.map((n) => (oldParsed.has(n.file) ? emittedIdKey(oldParsed.get(n.file)?.id) : n.id)));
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
                    // (id + typed fields + extension namespaces preserved); legacy
                    // span notes still fall through to the span parser so a mixed,
                    // partly-migrated world uploads correctly either way.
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
                    // The span reader takes only a note in the old layout and nothing else
                    // (isOldSpanNote): no front matter, and every line a span field or group
                    // line. Any other note is read by its front matter, or is the person's
                    // own, so a quoted Id line is never sent as an id.
                    const oldSpanNote = isOldSpanNote(fileContent);
                    if (!oldSpanNote && file instanceof TFile) {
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
                            if (parsed.dependsOnKept) run.dependsOnKept.push(file.basename);
                            run.sentBytes.set(String(parsed.id), fileContent);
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
                    // Parsed once, before the count: the id counted is the id sent.
                    const old = oldSpanNote ? oldParsed.get(file) : undefined;
                    if (!old) return {};
                    const oldId = emittedIdKey(old.id);
                    const oldNotUuid = notUuidIdRefusal(`${category} "${String(old.name ?? oldId)}"`, oldId, 'sent');
                    if (oldNotUuid) {
                        run.refusedNotes.push(oldNotUuid);
                        return {};
                    }
                    if (oldId && twins.has(oldId)) {
                        run.refusedNotes.push(twinRefusal(category, old.name, oldId));
                        return {};
                    }
                    return old;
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
        hiddenIds: Set<string> = new Set()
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
        const names = again.map(i => `${i.type.charAt(0).toUpperCase()}${i.type.slice(1)} "${String(i.element.name ?? i.element.id)}"`);
        const one = again.length === 1;
        const yes = await confirm(
            this.app,
            `${one ? '1 element was' : `${again.length} elements were`} deleted on onlyworlds.com: create ${one ? 'it' : 'them'} again?`,
            [...names, `Their notes are still in the vault. Creating ${one ? 'it' : 'them'} again brings ${one ? 'it' : 'them'} back for everyone in the world; Leave out uploads everything else.`],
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
        let currentSection: string | null = null;
        const data: Record<string, string | string[]> = {};
    
        const sectionPattern = /^##\s*(.+)$/; // Pattern to identify sections
        const keyValuePattern = /- \*\*(.*?):\*\* (.*)/; // Pattern for key-value pairs
    
        const lines = content.split('\n');
        lines.forEach(line => {
            const sectionMatch = line.match(sectionPattern);
            if (sectionMatch) {
                currentSection = this.toSnakeCase(sectionMatch[1]);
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
                        } catch (e) {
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
    
    
    
    private async extractLinkedIds(linkedText: string, lineText: string, listing: ListedNote[]): Promise<string[] | null> {
        const linkPattern = /\[\[(.*?)\]\]/g;
        const ids: string[] = [];
        let match;
    
        // Extract the element type from the surrounding line context
        const elementTypeMatch = /data-tooltip="(Single|Multi) ([^"]+)"/.exec(lineText);
        const elementType = elementTypeMatch ? elementTypeMatch[2] : null; 
    
        if (!elementType) {
            console.error("Element type not found in the linked text");
            return ids;
        }
    
        let unresolved = 0;
        while ((match = linkPattern.exec(linkedText)) !== null) {
            const linkedName = match[1];

            // A uuid-shaped link IS the id (download writes [[<id>]] when it
            // can't resolve a name) — pass it through, identity preserved.
            if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(linkedName)) {
                ids.push(linkedName);
                continue;
            }

            // Search for the element by name content instead of constructing file path
            const elementId = await this.findElementIdByName(linkedName, elementType, listing);
            if (elementId) {
                ids.push(elementId);
            } else {
                unresolved++;
                console.error(`Linked file not found: ${linkedName}`);
            }
        }
        // Any unresolved link poisons the whole field: pushing a REDUCED list
        // would silently strip server-side links (the 2.3.0 smoke test class).
        // Returning null tells the caller to OMIT the field — server value wins.
        if (unresolved > 0) {
            console.warn(`Link field skipped (${unresolved} unresolved) — server value preserved.`);
            return null;
        }
        return ids;
    }
    
    private async findElementIdByName(elementName: string, elementType: string, listing: ListedNote[]): Promise<string | null> {
        const notes = notesOfType(listing, elementType);

        for (const { file, content: fileContent } of notes) {
            try {
                const { name, id } = this.parseElement(fileContent);

                // Match by name content rather than filename. Compare sanitized
                // forms too: wikilinks carry the FILENAME form (illegal chars
                // replaced), while the note's Name field keeps the exact name.
                if (name === elementName ||
                    (name && sanitizeFileName(name) === sanitizeFileName(elementName))) {
                    return id;
                }
            } catch (error) {
                console.error(`Error reading file ${file.path}:`, error);
            }
        }

        return null;
    }
    
    /** An old span note's fields; its [[links]] resolve against this run's listing (`listing`). */
    async parseTemplate(content: string, listing: ListedNote[], run: UploadRun): Promise<Record<string, unknown>> {
        let currentSection: string | null = null;
        const data: Record<string, unknown> = {};

        const sectionPattern = /^##\s*(.+)$/; // Pattern to identify sections
        // Capture the tooltip so link/number fields are typed like SaveElementCommand.
        const keyValuePattern = /- <span class="[^"]+" data-tooltip="([^"]+)">(.+?)<\/span>:\s*(.*)/; // tooltip, key, value

        const lines = content.split('\n');
        for (const line of lines) {
            const sectionMatch = line.match(sectionPattern);
            if (sectionMatch) {
                currentSection = this.toSnakeCase(sectionMatch[1]);
                continue;
            }

            const match = line.match(keyValuePattern);
            if (match) {
                const tooltip = match[1].trim();
                const originalKey = match[2].replace(/\*\*/g, '');
                let key = this.toSnakeCase(originalKey);
                // Decode entities from pre-noEscape notes so names/text ship raw,
                // and [[wikilink]] display text matches the target note's name.
                const value = decodeHtmlEntities(match[3].trim());

                // Special handling for TTRPG stats - use uppercase keys
                const ttrpgStats = ['str', 'dex', 'con', 'int', 'wis', 'cha'];
                if (ttrpgStats.includes(key.toLowerCase())) {
                    key = key.toUpperCase();
                }

                const lowerTooltip = tooltip.toLowerCase();
                // --- Links: ship as <field>_id / <field>_ids (UUIDs, never names) ---
                if (lowerTooltip.startsWith('single ') || lowerTooltip.startsWith('multi ')) {
                    const ids = value ? await this.extractLinkedIds(value, line, listing) : [];
                    // A non-wikilink value in a link field can't be resolved to a UUID here
                    // (extractLinkedIds only matches [[Name]]). Never ship a raw name.
                    if (value && !value.includes('[[')) {
                        console.warn(`Link field "${key}" holds a non-wikilink value; nulling instead of shipping a name: "${value}"`);
                    }
                    if (ids === null) {
                        // Unresolved link(s) inside the field — OMIT it so the
                        // PATCH can't strip server-side links.
                        run.skippedLinkFields++;
                    } else if (lowerTooltip.startsWith('single ')) {
                        data[`${key}_id`] = ids.length > 0 ? ids[0] : null;
                    } else {
                        data[`${key}_ids`] = ids;
                    }
                }
                // --- Numbers ---
                else if (lowerTooltip === 'number' || ttrpgStats.includes(key.toLowerCase()) || key.match(/^[A-Z]{3}$/)) {
                    const num = parseInt(value, 10);
                    if (!isNaN(num) && /^\d+$/.test(value)) {
                        data[key] = num;
                    } else {
                        data[key] = value === '' ? null : value;
                    }
                }
                // --- Image fields ---
                else if (key === 'image' || key === 'image_url') {
                    if (value === 'None' || value === 'No image set') {
                        data[key] = '';
                    } else {
                        data[key] = value;
                    }
                }
                // --- Text (default) ---
                else {
                    // Empty fields ship as null, never "" — the API
                    // 422s "" on integer fields (height, weight, dates),
                    // while null reads as "no value" for every kind.
                    // SaveElementCommand's parser already does this.
                    data[key] = value === '' ? null : value;
                }
            }
        }

        return data;
    }
    
    
    
    private parseElement(content: string): { name: string, id: string } {
        // Adjust the regex to capture the full ID including dashes
        const idMatch = content.match(/<span class="text-field" data-tooltip="Text">Id<\/span>:\s*([^\r\n<]+)/);
        const nameMatch = content.match(/<span class="text-field" data-tooltip="Text">Name<\/span>:\s*([^\r\n<]+)/);
        
        const id = idMatch ? idMatch[1].trim() : "Unknown Id";
        // Decode so the name matches decoded [[wikilink]] text in findElementIdByName
        // even for target notes still escaped on disk.
        const name = nameMatch ? decodeHtmlEntities(nameMatch[1].trim()) : "Unnamed Element";

        return { id, name };
    }

    // stop at dash 
    // private parseElement(content: string): { id: string } {
    //     const idMatch = content.match(/<span class="text-field" data-tooltip="Text">ID<\/span>:\s*([^<\r\n-]+)/);
    //     const id = idMatch ? idMatch[1].trim() : "Unknown ID";
    //     return { id };
    // }

  
    // Helper method to convert strings to snake_case
    toSnakeCase(input: string): string {
        return input.toLowerCase().replace(/\s+/g, '_').replace(/\(|\)|,/g, '');
    }
}
