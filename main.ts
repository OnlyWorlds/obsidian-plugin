import { V2Client } from './client-v2';
import { CopyWorldCommand } from 'Commands/CopyWorldCommand';
import { ManageFieldsCommand } from 'Commands/ManageFieldsCommand';
import { UpdateWorldFormatCommand } from 'Commands/UpdateWorldFormatCommand';
import { CreateElementCommand } from 'Commands/CreateElementCommand';
import { CreateWorldCommand } from 'Commands/CreateWorldCommand';
import { DownloadWorldCommand } from 'Commands/DownloadWorldCommand';
import { JoinWorldCommand } from './Commands/JoinWorldCommand';
import { ExportWorldCommand } from 'Commands/ExportWorldCommand';
import { PasteWorldCommand } from 'Commands/PasteWorldCommand';
import { RenameWorldCommand } from 'Commands/RenameWorldCommand';
import { SaveElementCommand } from './Commands/SaveElementCommand';
import { DeleteElementCommand } from './Commands/DeleteElementCommand';
import { MigrateWorldCommand } from './Commands/MigrateWorldCommand';
import { ExportFolderCommand } from './Commands/ExportFolderCommand';
import { ImportFolderCommand } from './Commands/ImportFolderCommand';
import { SeeOnWebCommand } from './Commands/SeeOnWebCommand';
import { ValidateWorldCommand } from 'Commands/ValidateWorldCommand';
import { WriteBasesFileCommand } from './Commands/WriteBasesFileCommand';
import { DrawRelationshipsCommand } from './Commands/DrawRelationshipsCommand';
import { Category } from 'enums';
import Handlebars from 'handlebars';
import { NameChanger } from 'Listeners/NameChanger';
import { NoteLinker } from './Listeners/NoteLinker';
import { CreateElementModal } from 'Modals/CreateElementModal';
import { Platform, Plugin, TFile, normalizePath, Notice } from 'obsidian';
import { WorldService } from 'Scripts/WorldService';
import { PinCache } from './auth/pin-cache';
import { DEFAULT_SETTINGS, OnlyWorldsPluginSettings } from './settings/settings';
import { OnlyWorldsSettingTab } from './settings/settings-tab';
import { migrateSettingsNote } from './settings/settings-note';
import { AutoSyncEngine } from './sync/auto-sync';
import { SyncRibbon } from './sync/ribbon';
import { SyncStatusBar } from './sync/status-bar';
import { UnitDisplay } from './vault/unit-display';
import { FoldEmptyProperties } from './vault/fold-empty';
import { openSignIn, registerAccountCommands } from './account/sign-in';
import { registerWaymarkCommands } from './Commands/WaymarkCommands';
import { WaymarkMark } from './Listeners/WaymarkMark';
import { handleSchemeReturn, makeBrowserEnv } from './account/browser-env';
import { SIGN_IN_ACTION, type BrowserSignInEnv } from './account/browser-sign-in';
import { SECRET_FIELDS, SecretKeeper, diskForm, movedNotice, needsScrub, openSettings, refusedNotice, type KeeperReport, type SecretValues } from './settings/secret-keeper';

export default class OnlyWorldsPlugin extends Plugin {
    noteLinker: NoteLinker;
    nameChanger: NameChanger;
    worldService: WorldService;
    settings: OnlyWorldsPluginSettings;
    /** Present when this Obsidian has a secret store: the token, key and PIN live there, not in data.json. */
    secretKeeper: SecretKeeper | null = null;
    pinCache: PinCache;
    statusBar: SyncStatusBar | null = null;
    ribbon: SyncRibbon | null = null;
    autoSync: AutoSyncEngine | null = null;
    foldEmpty?: FoldEmptyProperties;
    waymarkMark: WaymarkMark | null = null;
      async onload(): Promise<void> {

        await this.loadSettings();
        WorldService.defaultWorldProvider = () => this.settings.defaultWorld;
        this.pinCache = new PinCache(this.app, () => this.settings.apiPin);
        this.addSettingTab(new OnlyWorldsSettingTab(this.app, this));

        if (this.settings.showStatusBar && !Platform.isMobile) {
            this.statusBar = new SyncStatusBar(this.addStatusBarItem());
        }

        this.ribbon = new SyncRibbon(this.app, this);
        this.ribbon.register();

        this.autoSync = new AutoSyncEngine(this.app, this);
        this.autoSync.registerListeners();

        // World units beside unit-bearing numbers in Properties (display only).
        new UnitDisplay(this.app, this).register();
        // The empty fields of an element note behind one line (display only).
        this.foldEmpty = new FoldEmptyProperties(this.app, this, () => this.settings.foldEmptyFields);
        this.foldEmpty.register();

        this.worldService = new WorldService(this.app);
        this.registerHandlebarsHelpers();

       this.nameChanger = new NameChanger(this.app, (ref) => this.registerEvent(ref));
       this.nameChanger.setupNameChangeListener();
        this.noteLinker = new NoteLinker(this.app,  this.worldService, this.manifest);  

 

      this.setupCommands();
      const delayed = window.setTimeout(() => { 
        this.callDelayedFunctions();
    }, 500);
      this.register(() => window.clearTimeout(delayed));  


      }
  

      callDelayedFunctions(){
        void this.carryOverSettingsNote();

      }

    registerHandlebarsHelpers() {
      if (typeof Handlebars === 'undefined') {
        console.error("Handlebars is not available.");
        return;
      }
    
      // Emits [[id]] tokens; linkifyContent() then rewrites each id to [[Name]].
      // The v1-dialect GET expands links as stub objects {id, name, ...} (single)
      // or arrays of stubs (multi), so pull .id off stubs before tokenizing.
      const toId = (v: unknown): string | null => {
        if (v == null) return null;
        if (typeof v === 'string') return v.trim();
        if (typeof v === 'object' && 'id' in (v as Record<string, unknown>)) {
          const id = (v as Record<string, unknown>).id;
          return typeof id === 'string' ? id.trim() : null;
        }
        return null;
      };
      Handlebars.registerHelper('linkify', (ids: unknown) => {
        if (!ids) return '';

        // Array of ids or stubs
        if (Array.isArray(ids)) {
          return ids.map(toId).filter((id): id is string => !!id).map(id => `[[${id}]]`).join(', ');
        }
        // Single stub object
        if (typeof ids === 'object') {
          const id = toId(ids);
          return id ? `[[${id}]]` : '';
        }
        // Comma-separated string (legacy format)
        return String(ids).split(',').map(id => id.trim()).filter(id => !!id).map(id => `[[${id}]]`).join(', ');
      });

      // Add helper for formatting arrays consistently
      Handlebars.registerHelper('formatArray', (arr: string | string[]) => {
        if (!arr) return '';
        
        // Handle both string and array formats
        if (Array.isArray(arr)) {
          // If arr is already an array, join with commas
          return arr.join(', ');
        } else {
          // If arr is already a string, return as is
          return arr;
        }
      });
    }

      setupCommands() {
        this.registerIndividualCreationCommands();
        // 2.3.0: Download World pulls via the v2 /changes cursor walk —
        // incremental after the first download (watermark in settings.syncCursors).
        // 2.2.0 had restored this pull path on the legacy worldsync route.
        const downloadWorldCommand = new DownloadWorldCommand(this.app, this.manifest, this);
        const sendWorldCommand = new ExportWorldCommand(this.app, this.manifest, this.worldService, this);
        // Signed in, Create World online goes through the account.
        const createWorldCommand = new CreateWorldCommand(this.app, this.manifest, sendWorldCommand, () =>
            this.settings.accountToken
                ? { token: this.settings.accountToken, username: this.settings.accountUsername }
                : null,
            () => this.settings.writeBasesFile !== false,
            // Signed out, Create with account opens the Sign in dialog first.
            (then) => openSignIn(this, { then })
        );
        const writeBasesFileCommand = new WriteBasesFileCommand(this.app, this);
        const drawRelationshipsCommand = new DrawRelationshipsCommand(this.app, () => this.settings.canvasIncomingLinks !== false);
        const joinWorldCommand = new JoinWorldCommand(this.app, this, downloadWorldCommand);
        const validateWorldCommand = new ValidateWorldCommand(this.app, this.manifest, this.worldService, true);
        const pasteWorldCommand = new PasteWorldCommand(this.app, this.manifest, this, (p) => this.autoSync?.markSelfWrite(p));
        const copyWorldCommand = new CopyWorldCommand(this.app, this.manifest, this.worldService, this, (p) => this.autoSync?.markSelfWrite(p));
        const renameWorldCommand = new RenameWorldCommand(this.app, this.manifest, this);
        const saveElementCommand = new SaveElementCommand(this.app, this);


             // Register a command to convert nodes and send as world data
        this.addCommand({
            id: 'export-world',
            name: 'Upload world',
            callback: () => sendWorldCommand.execute(),
        });

             // Pull an existing API world into the vault (counterpart to Upload)
        this.addCommand({
            id: 'download-world',
            name: 'Download world',
            callback: () => downloadWorldCommand.execute(),
        });

             // A join link (person, player); no default hotkey
        this.addCommand({
            id: 'join-world-link',
            name: 'Join a world with a link',
            callback: () => joinWorldCommand.execute(),
        });

             // Register a command to create a new world and OW file structures
        this.addCommand({
            id: 'create-world',
            name: 'Create world',
            callback: () => createWorldCommand.execute(),
        });

        // Sign in with an account token; Create account opens the sign-up page.
        registerAccountCommands(this);
        registerWaymarkCommands(this);
        this.waymarkMark = new WaymarkMark(this);
        this.waymarkMark.register();
        this.registerObsidianProtocolHandler(SIGN_IN_ACTION, (params) => {
          void handleSchemeReturn(this, params as unknown as Record<string, string>);
        });
      

        this.addCommand({
          id: 'create-element',
          name: 'Create element',
          callback: () => {
              let createElementModal = new CreateElementModal(
                  this.app, 
                  (worldName, category, elementName) => {
                      void new CreateElementCommand(this.app, this.manifest, this.worldService).execute(category, elementName, worldName);
                  },
                  this.worldService,
                  this.settings.defaultCategory
              );
              createElementModal.open();
          }
      });
  
      this.addCommand({
        id: 'validate-world',
        name: 'Validate world',
        callback: () => validateWorldCommand.execute(),
    });
      // A table and cards per element type in Obsidian's core Bases
      this.addCommand({
        id: 'write-bases-file',
        name: 'Write Bases file',
        callback: () => writeBasesFileCommand.execute(),
    });
      // The active element's links on an Obsidian canvas, labelled by field
      this.addCommand({
        id: 'draw-relationships-canvas',
        name: 'Draw relationships on a canvas',
        callback: () => drawRelationshipsCommand.execute(),
    });
    this.addCommand({
      id: 'paste-world',
      name: 'Paste world from clipboard',
      callback: () => pasteWorldCommand.execute(),
  });
      this.addCommand({
        id: 'copy-world',
        name: 'Copy world to clipboard',
        callback: () => copyWorldCommand.execute(),
    });
      this.addCommand({
        id: 'rename-world',
        name: 'Rename world',
        callback: () => renameWorldCommand.execute(),
    });
   
    this.addCommand({
      id: 'save-element',
      name: 'Save element',
      // No default hotkey — Obsidian guidelines recommend letting users bind their own
      // to avoid conflicts. Suggest Ctrl/Cmd+Shift+S in the README/docs.
      // manual: only this command creates link targets first.
      callback: () => saveElementCommand.execute(this.app.workspace.getActiveFile(), { manual: true }),
  });

    const deleteElementCommand = new DeleteElementCommand(this.app, this);
    this.addCommand({
      id: 'delete-element',
      name: 'Delete element (server + note)',
      callback: () => deleteElementCommand.execute(),
  });

    const migrateWorldCommand = new MigrateWorldCommand(this.app, (p) => this.autoSync?.markSelfWrite(p));
    this.addCommand({
      id: 'migrate-world-frontmatter',
      name: 'Migrate world notes to frontmatter',
      callback: () => migrateWorldCommand.execute(),
  });

    // v3.2: bring a world's notes up to the current format — adds whatever
    // fields are missing and moves text fields into body sections. Dry-run
    // first; nothing is written until the user confirms.
    const updateWorldFormatCommand = new UpdateWorldFormatCommand(this.app, (p) => this.autoSync?.markSelfWrite(p));
    this.addCommand({
      id: 'update-world-format',
      name: 'Update world to latest format',
      callback: async () => {
          const worldName = await this.worldService.getActiveWorldName();
          if (!worldName) { new Notice('No world found.'); return; }
          void updateWorldFormatCommand.execute(worldName);
      },
  });

    const exportFolderCommand = new ExportFolderCommand(this.app, this);
    this.addCommand({
      id: 'export-onlyworlds-folder',
      name: 'Export as OnlyWorlds folder',
      callback: () => exportFolderCommand.execute(),
  });

    // Hands the world to bring.onlyworlds.com from one browser tab to another. Not offered on mobile.
    const seeOnWebCommand = new SeeOnWebCommand(this.app, exportFolderCommand);
    this.register(() => seeOnWebCommand.stop());
    this.addCommand({
      id: 'see-on-web',
      name: 'See it on the web',
      checkCallback: (checking: boolean) => seeOnWebCommand.check(checking),
  });

    const importFolderCommand = new ImportFolderCommand(this.app, (p) => this.autoSync?.markSelfWrite(p));
    this.addCommand({
      id: 'import-onlyworlds-folder',
      name: 'Import OnlyWorlds folder',
      callback: () => importFolderCommand.execute(),
  });
    this.addCommand({
      id: 'import-onlyworlds-world-file',
      name: 'Import OnlyWorlds world file (.owworld)',
      callback: () => importFolderCommand.executeWorldFile(),
  });


    // Type folders carry no count (the profile's
    // `<Type>/<Name>.md`); Download renames an older vault's once.

    this.registerEvent(
      this.app.workspace.on('active-leaf-change', leaf => this.noteLinker.handleLeafChange(leaf))
  );

  this.addCommand({
      id: 'link-elements',
      name: 'Link elements',
      callback: () => { void this.noteLinker.linkActiveNote(); }
  });

  // v3.2: text fields live in the body as `## Heading` sections, so which
  // fields a note carries is editable — both directions, plus custom fields.
  this.addCommand({
      id: 'manage-fields',
      name: 'Manage fields',
      callback: () => {
          void new ManageFieldsCommand(this.app, (p) => this.autoSync?.markSelfWrite(p)).execute();
      }
  });

  this.addCommand({
      id: 'add-custom-field',
      name: 'Add custom field',
      callback: () => {
          void new ManageFieldsCommand(this.app, (p) => this.autoSync?.markSelfWrite(p)).addCustomField();
      }
  });

    }

   
    /**
     * The old OnlyWorlds/Settings.md note, retired (3.18, 2026-11-03): its values move into the settings once, and the note
     * says where they went. The settings pane is the only place from now on.
     */
    async carryOverSettingsNote() {
      try {
        const vault = this.app.vault;
        const result = await migrateSettingsNote(
          {
            exists: (p) => vault.adapter.exists(normalizePath(p)),
            read: (p) => vault.adapter.read(normalizePath(p)),
            write: async (p, c) => {
              const f = vault.getAbstractFileByPath(normalizePath(p));
              if (f instanceof TFile) await vault.modify(f, c);
              else await vault.adapter.write(normalizePath(p), c);
            },
          },
          this.settings,
          Object.keys(Category).filter((k) => isNaN(Number(k))),
        );
        if (result.settings) {
          Object.assign(this.settings, result.settings);
          await this.saveSettings();
        }
        if (result.notice) new Notice(result.notice);
      } catch (error) {
        console.error("Carrying the old settings note over failed; it is tried again next start.", error);
      }
    }

    /**
     * One "Create new <Category>" command per element type. They are always registered and shown only while the
     * setting is on, so the toggle applies at once, in both directions, with no reload.
     */
    registerIndividualCreationCommands() {
      Object.keys(Category).filter(key => isNaN(Number(key))).forEach(category => {
          this.addCommand({
              id: `create-new-${category.toLowerCase()}`,
              name: `Create new ${category}`,
              checkCallback: (checking: boolean) => {
                  if (!this.settings.individualElementCommands) return false;
                  if (checking) return true;
                  let createElementModal = new CreateElementModal(
                      this.app,
                      (worldName, cat, elementName) => {
                          void new CreateElementCommand(this.app, this.manifest, this.worldService).execute(cat, elementName, worldName);
                      },
                      this.worldService,
                      category // Pre-select this specific category
                  );
                  createElementModal.open();
                  return true;
              }
          });
      });
  }


  /**
   * Sign in with your browser: the environment the Sign in dialog runs it in (account/browser-env.ts).
   * Offered on desktop and on a phone. Desktop returns through a one-request loopback listener; a phone
   * returns through the obsidian:// link (the parked record finishes the sign-in even when Obsidian was
   * closed while the browser was open). The paste field stays on both.
   */
  browserEnv(): BrowserSignInEnv | null {
    return makeBrowserEnv(this);
  }

  async loadSettings(): Promise<void> {
      const open = openSettings(this.app, Object.assign({}, DEFAULT_SETTINGS, await this.loadData()));
      this.settings = open.settings;
      this.secretKeeper = open.keeper;
      await this.afterOpen(open.save ? () => this.saveSettings() : null, open.report);
  }

  /**
   * Obsidian says data.json changed under us (Sync or git brought a file): only the secrets are read from it. Plain text
   * that arrived (an older Obsidian's save) is moved into the store and scrubbed from the arriving file now, not at the
   * next restart. Every other setting stays as this session holds it in memory, and the file keeps the arriving
   * settings until the next real save; a secret the store refused stands as this session holds it.
   */
  async onExternalSettingsChange(): Promise<void> {
      const keeper = this.secretKeeper;
      if (!keeper) return;
      const data = ((await this.loadData()) ?? {}) as Partial<OnlyWorldsPluginSettings>;
      const { values, report } = keeper.fromDisk(data);
      const mine: SecretValues = { apiKey: this.settings.apiKey, apiPin: this.settings.apiPin, accountToken: this.settings.accountToken, accountUsername: this.settings.accountUsername };
      for (const f of SECRET_FIELDS) if (keeper.keeps(f)) mine[f] = values[f];
      Object.assign(this.settings, mine);
      await this.afterOpen(needsScrub(report) ? () => this.saveData({ ...data, ...keeper.toDisk(mine) }) : null, report);
  }

  /** What a start (or a Sync's new file) owes after the secrets were read: the file written without them, and the notices. A failed write is said in the console; the move is tried again at the next start. */
  private async afterOpen(write: (() => Promise<void>) | null, report: KeeperReport): Promise<void> {
      if (write) {
          try {
              await write();
          } catch (error) {
              console.error("OnlyWorlds: moving the keys into Obsidian's secret store could not be saved; tried again next start.", error);
          }
      }
      const moved = report.moved.filter((f) => f !== 'accountUsername');
      if (moved.length) new Notice(movedNotice(moved), 25000);
      if (report.refused.some((f) => f !== 'accountUsername')) new Notice(refusedNotice(report.refused), 25000);
  }

  async saveSettings(): Promise<void> {
      await this.saveData(diskForm(this.settings, this.secretKeeper));
      // The deleted, out-of-view and hidden lists live in settings: a mark redraws when they change (a Download).
      this.waymarkMark?.schedule();
  }

  /**
   * Centralized sync-status update — routes to status bar (desktop) and ribbon (both).
   */
  setSyncStatus(status: 'idle' | 'dirty' | 'syncing' | 'synced' | 'error', opts?: { error?: string }): void {
      this.statusBar?.setStatus(status, opts);
      this.ribbon?.setStatus(status);
  }

  /**
   * Build the plugin's v2 API client for a given world (client-v2.ts): the
   * settings key unless one is passed, the PIN from its prompt and cache.
   *
   * Returns null if API key or PIN are unavailable (user-cancelled, etc).
   * The caller is responsible for handling the null case. (The SDK's v1
   * client this had a sibling for left with @onlyworlds/sdk 4.0; 3.10.)
   */
  async buildV2Client(apiKey?: string): Promise<V2Client | null> {
      const key = apiKey || this.settings.apiKey;
      if (!key) {
          return null;
      }
      const pin = await this.pinCache.get();
      if (!pin) {
          return null;
      }
      return new V2Client(key, pin, { onPinRefused: () => this.pinCache.refuse(pin) });
  }

  onunload(): void {
      this.pinCache?.clear();
      this.statusBar = null;
      this.ribbon = null;
      this.autoSync = null;
  }
}
