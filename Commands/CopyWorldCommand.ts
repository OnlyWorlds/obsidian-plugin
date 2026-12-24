import { Category } from 'enums';
import { ValidateCopyResultModal } from 'Modals/ValidateCopyResultModal';
import { WorldSelectionModal } from 'Modals/WorldSelectionModal';
import { App, normalizePath, Notice, PluginManifest, TFile, TFolder } from 'obsidian';
import { WorldService } from 'Scripts/WorldService';
import { ValidateWorldCommand } from './ValidateWorldCommand';
import { decodeHtmlEntities } from '../Scripts/htmlEntities';
import { droppedLinksLine, droppedLinksOf, droppedLinksTrailer, duplicateIds, notUuidIdRefusal, oldLayoutRefusal, ownConflictMessage, ownFrontmatterId, readElement, readRefusal, unreadableStopMessage, unparsedNoteRefusal, worldElementNotesFromBytes } from '../vault/element-file';
import { isOldSpanNote, oldSpanNoteIdOnly, withEmptyPair } from '../vault/element-transform';
import { isHiddenId, isStubNote, type HiddenListHost } from '../sync/hidden-on-server';
import { parseWorldUnits } from '../vault/world-units';

/** One Copy's reading of a world's element notes (worldElementNotesFromBytes): each note's type, bytes and front-matter id. */
type ListedNote = { file: TFile; category: string; content: string; id: string | null };

export class CopyWorldCommand {
    app: App;
    manifest: PluginManifest;
    worldService: WorldService;

    /** The plugin's settings, for the hidden lists; absent, only stubs are known. */
    private host: HiddenListHost | null;

    /** Auto-sync's self-write guard, called before the World Data File is written. */
    private markSelfWrite: ((path: string) => void) | null;

    constructor(app: App, manifest: PluginManifest, worldService: WorldService, host?: HiddenListHost, markSelfWrite?: (path: string) => void) {
        this.app = app;
        this.manifest = manifest;
        this.worldService = worldService;
        this.host = host ?? null;
        this.markSelfWrite = markSelfWrite ?? null;
    }

    async execute() {
        const activeWorldName = await this.worldService.getWorldName(); // Fetch the active world name
        const worldFolders = await this.getWorldFolders();
        
        // If only one world exists, skip the selection modal
        if (worldFolders.length === 1) {
            await this.processWorldCopy(worldFolders[0]);
            return;
        }
        
        // If multiple worlds exist, show selection modal
        new WorldSelectionModal(this.app, async (worldFolder: string) => {
            await this.processWorldCopy(worldFolder);
        }, activeWorldName).open(); // Pass the active world name to the modal
    }

    async processWorldCopy(worldFolder: string) {
        const validator = new ValidateWorldCommand(this.app, this.manifest, this.worldService, false);
        await validator.execute(worldFolder); 

        const validationModal = new ValidateCopyResultModal(this.app, validator.errors, validator.elementCount, validator.errorCount, worldFolder, validator.unreadProperties);
        validationModal.setExportCallback(async () => {
            if (validator.errorCount === 0) {
                await this.copyWorldData(worldFolder); // Only copy data if there are no errors
            }
        });
        validationModal.open();
    }

    async copyWorldData(worldFolder: string) {
        const worldFolderPath = normalizePath(`OnlyWorlds/Worlds/${worldFolder}`);
        const worldFilePath = `${worldFolderPath}/World.md`;
        const worldDataPath = `${worldFolderPath}/World Data File.md`; 

        // Retrieve the 'World.md' file as a TFile instance
        const worldFile = this.app.vault.getAbstractFileByPath(worldFilePath) as TFile | null;
    
        if (worldFile instanceof TFile) {
            try {
                const worldData = await this.collectWorldData(worldFolderPath); // Assuming this collects data correctly
                // The collection stopped and said why (World.md or a note could not be read): nothing is written or copied.
                if (worldData === null) return;
                const worldDataJSON = JSON.stringify(worldData, null, 4);
    
                // The World Data File is written only when it is absent, or when its
                // first line is the mark Copy writes (COPY_OUTPUT_MARKER): Copy never
                // writes over a note it cannot show it wrote. An older copy's output
                // has no mark and is refused like any other note; the notice says to
                // delete it once. The write is marked as the plugin's own first, so
                // auto-sync never reads the JSON as a note's prose.
                const worldDataFile = this.app.vault.getAbstractFileByPath(worldDataPath) as TFile | null;
                const output = `${COPY_OUTPUT_MARKER}\n${worldDataJSON}`;
                let kept = false;
                if (worldDataFile instanceof TFile) {
                    const text = await this.app.vault.read(worldDataFile);
                    if (text.replace(/^\uFEFF/, '').split(/\r?\n/, 1)[0] !== COPY_OUTPUT_MARKER) {
                        kept = true;
                    } else {
                        this.markSelfWrite?.(worldDataPath);
                        await this.app.vault.modify(worldDataFile, output);
                    }
                } else {
                    this.markSelfWrite?.(worldDataPath);
                    await this.app.vault.create(worldDataPath, output);
                }

                // Copy to clipboard: the world's JSON alone, never the mark.
                void navigator.clipboard.writeText(worldDataJSON);

                // Modal confirmation removed
                new Notice(kept
                    ? `World ${worldFolder} copied to clipboard. World Data File.md was not overwritten: Copy world did not write it (its first line is not Copy world's mark). If it is an older copy's output, delete it once and copy again; otherwise rename or move it.`
                    : `World ${worldFolder} copied to clipboard.`, kept ? 15000 : undefined);
            } catch (error) {
                console.error('Error during world data processing:', error);
                new Notice('Could not process world data.');
            }
        } else {
            new Notice('World file does not exist.');
        }
    }
    
    
    async collectWorldData(worldFolder: string) {
        const fs = this.app.vault.adapter;
        let worldData: Record<string, any> = {};  // Change from any[] to any for flexible indexing
        
        // Extract world name from folder path
        const worldName = worldFolder.split('/').pop() || 'Unknown World';
        // console.log(`Collecting world data for: ${worldName}`);
    
        // Path to the 'World' file inside the selected world folder
        const worldFilePath = normalizePath(`${worldFolder}/World.md`); 
        // Read the 'World' file content and parse it
        try {
            const worldFileContent = await fs.read(worldFilePath); 
            const worldInfo = this.parseWorldFile(worldFileContent);
            const units = parseWorldUnits(worldFileContent);

            // Add missing fields with default values to match mobile app format
            const completeWorldInfo = {
                id: worldInfo.id || this.generateUUID(),
                user: worldInfo.user || worldInfo.user_id || 'default_user_id',
                name: worldInfo.name || 'OnlyWorld',
                description: worldInfo.description || '',
                version: worldInfo.version || '00.30',
                image_url: worldInfo.image_url || worldInfo.image || 'default_image_url',
                focus_text: worldInfo.focus_text || '',
                time_format_names: worldInfo.time_format_names || [],
                time_format_equivalents: worldInfo.time_format_equivalents || [],
                time_basic_unit: worldInfo.time_basic_unit || 'Year',
                time_current: worldInfo.time_current || 0,
                time_range_min: worldInfo.time_range_min || 0,
                time_range_max: worldInfo.time_range_max || 100,
                length_unit: units.length_unit ?? '',
                mass_unit: units.mass_unit ?? '',
                distance_unit: units.distance_unit ?? '',
                api_key: worldInfo.api_key || '0000000000'
            };
            
            worldData['World'] = completeWorldInfo;
        } catch (error) {
            console.error('Error reading World file:', error);
            const msg = error instanceof Error ? error.message : String(error);
            new Notice('Could not read the World file: ' + msg);
            // The copy stops: nothing is written to World Data File.md or the clipboard.
            return null;
        }
    
        // Notes left out because a code fence typed open swallows a heading:
        // copied, the swallowed field would come back empty from Paste World.
        // Named once the walk is done.
        const refused: string[] = [];
        const droppedLinkLines: string[] = [];

        // The world's element notes wherever they sit in its folder, each of the
        // type its folder decides, else its `type` property (the Markdown
        // profile); every other note is the person's own and is not copied.
        // Each note is read once, and everything below is decided from those
        // bytes: never the metadata cache, never a second read.
        const { notes: elementNotes, unreadable, damaged } = await worldElementNotesFromBytes(this.app, worldName);
        // A note that could not be read stops the copy: its id is unknown, so no
        // duplicate count over the rest can be shown whole. Nothing is copied.
        if (unreadable.length > 0) {
            new Notice(unreadableStopMessage(unreadable, 'nothing was copied'), 15000);
            return null;
        }

        for (const { file, category, content } of damaged) {
            // A known-of note is copied as its stub, so a damaged one is missed and is named.
            if (isStubNote(content)) continue;
            const refusal = unparsedNoteRefusal(`${category} "${file.path}"`, content, 'copied');
            if (refusal) refused.push(refusal);
        }

        // Hidden by the world's owner: a stub, or an id on a hidden list, is
        // never copied as an element, and so holds no id among the copied notes.
        const hidden = (content: string): boolean => {
            if (isStubNote(content)) return true;
            const ownId = ownFrontmatterId(content);
            return !!(ownId && this.host && isHiddenId(this.host.settings, ownId));
        };
        // Two notes holding one id are both refused, by note (the Markdown profile, sentence 1), as Upload world
        // refuses them: a copy kept in an archive folder must not stand for the element in the pasted world, and
        // neither is the element's to choose. Counted over every listed note before any other refusal, so a note
        // refused for something else never makes its twin look unique. Each note counts by the id Copy emits for it, as
        // readElement reads it from the same bytes; an old span note is never copied, so it counts for nothing here.
        const counted = elementNotes.filter(n => !hidden(n.content));
        // An old-layout note is refused whole below, but its id still counts: a front-matter note that holds the same id
        // (an archive copy) must not be copied over the element.
        const twins = duplicateIds(counted.map(n => (isOldSpanNote(n.content) ? oldSpanNoteIdOnly(n.content) : n.id)));
        const twinRefusal = (category: string, name: unknown, id: string) =>
            `${category} "${String(name ?? id)}" not copied: another note holds the same id. Keep one of them, then try again.`;

        let oldSkipped = 0;
        // Iterate over categories to collect their data
        for (const categoryKey in Category) {
            const category = Category[categoryKey];
            if (isNaN(Number(category))) {
                const notes = elementNotes.filter(n => n.category === category);

                const categoryData = await Promise.all(notes.map(async ({ file, content: fileContent, id: listedId }) => {
                    if (hidden(fileContent)) return {};
                    // Frontmatter notes are read by the shared reader; a note in the old layout (isOldSpanNote: no
                    // front matter, every line a span field or group line) is named and left out below; any other
                    // note is read by its front matter, or is the person's own.
                    const unparsed = unparsedNoteRefusal(`${category} "${file.basename}"`, fileContent, 'copied');
                    if (unparsed) {
                        refused.push(unparsed);
                        return {};
                    }
                    // A note in the old layout is left out whole and named: Copy has one reader, readElement, and
                    // Migrate world is the road that carries an old note across.
                    if (isOldSpanNote(fileContent)) {
                        // Span lines with no Id line show the old format and are no element: skipped in silence, as before.
                        if (!oldSpanNoteIdOnly(fileContent)) return {};
                        refused.push(oldLayoutRefusal(`${category} "${file.basename}"`, 'copied'));
                        oldSkipped++;
                        return {};
                    }
                    let parsedElement: Record<string, any>;
                    if (file instanceof TFile) {
                        const parsed = await readElement(this.app, file, { content: fileContent });
                        // An id that is no lower-case UUID never makes an element (sentence 1): left out and named.
                        const notUuid = parsed && notUuidIdRefusal(`${category} "${parsed.name}"`, listedId, 'copied');
                        if (notUuid) {
                            refused.push(notUuid);
                            return {};
                        }
                        if (parsed && listedId && twins.has(listedId)) {
                            refused.push(twinRefusal(category, parsed.name, listedId));
                            return {};
                        }
                        // Never copied cut short (a fence that never closes, a heading twice).
                        const refusal = parsed && readRefusal(parsed, parsed.name, 'not copied');
                        if (refusal) {
                            refused.push(refusal);
                            return {};
                        }
                        // id rides OUTSIDE parsed.fields — without it the copied
                        // JSON loses element identity and paste-dedupe breaks
                        // (gate finding, 2026-07-16).
                        // A known-of note is copied as the stub it is:
                        // `known_of: true` and only what it keeps, no field
                        // filled in (the folder spec §4.4 rule 1).
                        if (parsed?.knownOf) return withEmptyPair({ id: parsed.id, ...parsed.fields, ...parsed.heldTrimmed, ...(parsed.servedTrimmed != null ? { x_served_trimmed: parsed.servedTrimmed } : {}), ...(parsed.hidden === true ? { hidden: true } : {}), known_of: true });
                        // A note with no id is the person's own (the Markdown profile): never
                        // copied as an element under an id made up for it.
                        if (!parsed) return {};
                        // A target beside a blank or missing Element type is half a pair: copied without it the link would be lost unseen.
                        if (parsed.typelessLinks?.length) {
                            const target = parsed.typelessLinks[0].target;
                            refused.push(`${category} "${parsed.name}" links ${target === 'its target' ? 'a target' : target} and its Element type section does not name a type, so it is not copied: write one (for example character), then copy again.`);
                            return {};
                        }
                        // Two values for one own property (mood beside x_properties.mood): neither is the copy's to choose.
                        if (parsed.ownConflicts) {
                            refused.push(ownConflictMessage(`${category} "${parsed.name}"`, parsed.ownConflicts, 'not copied'));
                            return {};
                        }
                        // A link no note answers, or a name matching several types, is left out of the read and copied as nothing: the note
                        // is still copied, and one notice after the sweep names each. After every refusal: a refused note is not named.
                        const dropped = droppedLinksOf(parsed);
                        if (dropped) droppedLinkLines.push(droppedLinksLine(`${category} "${parsed.name}"`, dropped, isOldSpanNote(fileContent)));
                        // The fields a trim mark names go with the copy, and the mark with them: the pasted note stays a partial
                        // copy, never created and never sending those fields, until a Download replaces it.
                        parsedElement = { id: parsed.id, ...parsed.fields, ...parsed.heldTrimmed, ...(parsed.servedTrimmed != null ? { x_served_trimmed: parsed.servedTrimmed } : {}), ...(parsed.hidden === true ? { hidden: true } : {}) };
                    } else {
                        return {};
                    }
                    return this.addMissingElementFields(withEmptyPair(parsedElement), category);
                }));
    
                // Filter out empty entries
                worldData[category] = categoryData.filter(item => Object.keys(item).length > 0);
            }
        }
        
      //  console.log(`Final world data: ${JSON.stringify(worldData)}`);
        for (const r of refused) new Notice(r, 15000);
        if (droppedLinkLines.length > 0) {
            // The notice shows the first five; every one is in the console.
            const shown = droppedLinkLines.slice(0, 5).join(' ') + (droppedLinkLines.length > 5 ? ` And ${droppedLinkLines.length - 5} more notes (all named in the console).` : '');
            if (droppedLinkLines.length > 5) console.warn('[OnlyWorlds] Copy world, links left out:\n' + droppedLinkLines.join('\n'));
            new Notice(`${shown} ${droppedLinksTrailer('copy')}`, 20000);
        }
        // Every element note is still in the old layout: nothing to copy, and the last complete copy is not written over with an empty one.
        const copied = Object.entries(worldData).reduce((n, [category, items]) => n + (category !== 'World' && Array.isArray(items) ? items.length : 0), 0);
        if (oldSkipped > 0 && copied === 0) {
            new Notice('Nothing was copied: every element note is still in the old layout. Run Migrate world first, then try again.', 15000);
            return null;
        }
        return worldData;
    }
    
    private parseWorldFile(content: string): Record<string, any> {
        const data: Record<string, any> = {};
    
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
                let value = match[2].trim();
                
                // Fix field name mappings to match mobile app format
                if (key === 'time_formats') {
                    key = 'time_format_names';
                } else if (key === 'basic_time_unit') {
                    key = 'time_basic_unit';
                } else if (key === 'current_time') {
                    key = 'time_current';
                }
                
                // Handle HTML entity decoding (incl. apostrophe forms &#x27;/&#39;/&apos;)
                value = decodeHtmlEntities(value);
                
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
                } else if (this.isWorldNumericField(key)) {
                    // Convert numeric fields to numbers
                    const numValue = parseFloat(value);
                    data[key] = isNaN(numValue) ? 0 : numValue;
                } else {
                    data[key] = value;
                }
            }
        });
    
        return data;
    }
    
    
    
    private extractWorldName(filePath: string): string {
        const pathParts = filePath.split('/');
        const worldIndex = pathParts.indexOf('Worlds');
        if (worldIndex !== -1 && pathParts.length > worldIndex + 1) {
            return pathParts[worldIndex + 1];
        }
        return "Unknown World";  // Default if the world name cannot be determined
    }
    
    toSnakeCase(input: string): string {
        return input.toLowerCase().replace(/\s+/g, '_').replace(/\(|\)|,/g, '');
    }
    
    // Helper method for World file numeric fields (minimal hardcoding for World-specific fields only)
    private isWorldNumericField(key: string): boolean {
        const worldNumericFields = [
            'time_current', 'time_range_min', 'time_range_max'
        ];
        return worldNumericFields.includes(key);
    }
    
    // Helper method to generate UUID
    private generateUUID(): string {
        return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function(c) {
            const r = Math.random() * 16 | 0;
            const v = c == 'x' ? r : (r & 0x3 | 0x8);
            return v.toString(16);
        });
    }
    
    // Simplified method to ensure essential fields exist without hardcoding category schemas
    private addMissingElementFields(element: Record<string, any>, category: string): Record<string, any> {
        // Only ensure absolutely essential fields exist
        const result: Record<string, any> = {
            id: element.id || this.generateUUID(),
            name: element.name || 'Unnamed',
            description: element.description || '',
            supertype: element.supertype || 'None',
            subtype: element.subtype || 'None',
            image_url: element.image_url || element.image || '',
            ...element // Spread all existing parsed fields
        };
        
        // Handle special case field name mappings for TTRPG stats
        if (element.str !== undefined) {
            result.STR = element.str;
            delete result.str; // Remove lowercase version
        }
        if (element.dex !== undefined) {
            result.DEX = element.dex;
            delete result.dex; // Remove lowercase version
        }
        if (element.con !== undefined) {
            result.CON = element.con;
            delete result.con; // Remove lowercase version
        }
        if (element.int !== undefined) {
            result.INT = element.int;
            delete result.int; // Remove lowercase version
        }
        if (element.wis !== undefined) {
            result.WIS = element.wis;
            delete result.wis; // Remove lowercase version
        }
        if (element.cha !== undefined) {
            result.CHA = element.cha;
            delete result.cha; // Remove lowercase version
        }
        
        // Remove invalid 'world' field that shouldn't be in elements
        delete result.world;
        
        return result;
    }
    
    async getWorldFolders(): Promise<string[]> { 
        const worldsPath = normalizePath('OnlyWorlds/Worlds/');
        const worldsFolder = this.app.vault.getAbstractFileByPath(worldsPath);

        if (!(worldsFolder instanceof TFolder)) {
            console.error('Expected worlds folder not found.');
            return [];  
        }

        return worldsFolder.children
            .filter(child => child instanceof TFolder && child.children.some(file => file instanceof TFile && file.name === "World.md"))
            .map(folder => folder.name);
    }

    // Helper method to get WorldTyping data
    private getWorldTypingData(): Record<string, string> {
        return {
            ability_string: "A special skill or capacity in an entity to perform actions",
            ability_grouping: "Mechanics(activation,duration,potency,range,effects,challenges,talents,requisites)World(prevalence,tradition,source,locus,systems,instruments)",
            character_string: "An actor with agency and autonomy",
            character_grouping: "Constitution(physicality,mentality,height,weight,species,traits,abilities)Origins(background,motivations,birth_date,birthplace,languages)World(reputation,location,objects,institutions)Personality(charisma,coercion,competence,compassion,creativity,courage)Social(family,friends,rivals)TTRPG(level,STR,DEX,CON,INT,WIS,CHA,hit_points)",
            collective_string: "A group of actors regarded as a whole and defined by a common feature or goal",
            collective_grouping: "Formation(composition,count,formation_date,operator,equipment)Dynamics(activity,disposition,state,abilities,symbolism)World(species,characters,creatures,phenomena)",
            construct_string: "An abstract concept or theoretical entity devised or described by a mind",
            construct_grouping: "Nature(rationale,history,status,reach,start_date,end_date,founder,custodian)Involves(characters,objects,locations,species,creatures,institutions,traits,collectives,zones,abilities,phenomena,languages,families,relations,titles,constructs,events)",
            creature_string: "A living being with instinctual behaviour",
            creature_grouping: "Biology(appearance,weight,height,species)Behaviour(habits,demeanor,traits,abilities,languages)World(status,birth_date,location,zone)TTRPG(challenge_rating,hit_points,armor_class,speed,actions)",
            event_string: "A significant occurrence within the world's timeline",
            event_grouping: "Nature(history,challenges,consequences,start_date,end_date,triggers)Involves(characters,objects,locations,species,creatures,institutions,traits,collectives,zones,abilities,phenomena,languages,families,relations,titles,constructs)",
            family_string: "Kinship groupings, related by blood or affinity",
            family_grouping: "Identity(spirit,history,traditions,traits,abilities,languages,ancestors)World(reputation,estates,governs,heirlooms,creatures)",
            institution_string: "A structure of purpose and execution for actors to operate in or with",
            institution_grouping: " Foundation(doctrine,founding_date,parent_institution,dominion)Claims(zones,objects,creatures)World(status,allies,adversaries,constructs)Operation(characters,locations,collectives,titles,events)",
            language_string: "Words, rules, and the art of stringing them together",
            language_grouping: "Structure(phonology,grammar,lexicon,writing,classification)World(status,spread,dialects,species)",
            law_string: "The fine print in the world's contract",
            law_grouping: "Code(declaration,purpose,date,parent_law,penalties)World(author,locations,zones,prohibitions,adjudicators,enforcers,employers)",
            location_string: "A defined area or place, significant within its context",
            location_grouping: "Setting(form,function,founding_date,parent_location,populations)Politics(political_climate,primary_power,governing_title,secondary_powers,zone,rival,partner)Production(extraction_methods,extraction_goods,industry_methods,industry_goods)Commerce(infrastructure,extraction_markets,industry_markets,currencies)Construction(architecture,buildings,building_methods)World(customs,founders,cults,delicacies)Defense(defensibility,elevation,fighters,defensive_objects)",
            map_string: "A visual representation of a stretch of terrain",
            map_grouping: "Group(field)",
            object_string: "The stuff of the physical realm",
            object_grouping: "Form(aesthetics,weight,amount,parent_object,materials,technology,components)Function(utility,effects,abilities,consumes)World(origins,location,titles,claimants,language,affinities)",
            phenomenon_string: "A remarkable or extraordinary occurrence",
            phenomenon_grouping: "Mechanics(expression,effects,duration,catalysts,empowerments)World(mythology,system,triggers,wielders,environments)",
            pin_string: "Map placement component",
            pin_grouping: "Group(field)",
            relation_string: "Strings that tie the elements together ",
            relation_grouping: "Nature(background,start_date,end_date,intensity,actor,events)Involves(characters,objects,locations,species,creatures,institutions,traits,collectives,zones,abilities,phenomena,languages,families,titles,constructs,narratives)",
            species_string: "Classifications of organisms sharing common characteristics",
            species_grouping: " Biology(appearance,life_span,weight,nourishment,reproduction,adaptations)Psychology(instincts,sociality,temperament,communication,aggression,traits)World(role,parent_species,locations,zones,affinities,predators)",
            title_string: "Mandate(authority,eligibility,grant_date,revoke_date,issuer,body,superior_title,holders,symbols)World(status,history,characters,institutions,families,zones,locations,objects,constructs,laws,collectives,creatures,phenomena,species,languages)",
            title_grouping: "Mandate(authority,eligibility,grant_date,revoke_date,issuer,body,superior_title,holders,symbols)World(status,history,characters,institutions,families,zones,locations,objects,constructs,laws,collectives,creatures,phenomena,species,languages)",
            trait_string: "An inherent quality or characteristic",
            trait_grouping: "Qualitative(social_effects,physical_effects,functional_effects,personality_effects,behaviour_effects)Quantitative(charisma,coercion,competence,compassion,creativity,courage)World(significance,anti_trait,empowered_abilities,characters,creatures)",
            zone_string: "A designated area",
            zone_grouping: "Scope(role,start_date,end_date,phenomena,linked_zones)World(context,populations,titles,principles)"
        };
    }
     
}

/**
 * The first line of every World Data File.md Copy world writes: an Obsidian comment, hidden in
 * reading view. Copy writes over that note only when its first line is this mark, so it never
 * replaces a note it cannot show it wrote.
 */
export const COPY_OUTPUT_MARKER = '%% Copy world output: Copy world writes this note again at every copy, and anything written in it is replaced. %%';
