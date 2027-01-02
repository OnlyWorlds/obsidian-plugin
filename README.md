# OnlyWorlds Builder

An Obsidian plugin that keeps an OnlyWorlds world as notes in your vault, one note per element, and syncs it with onlyworlds.com if you want.

![A Location note named Akragas: its date, elevation and links to other notes as Obsidian Properties](https://raw.githubusercontent.com/OnlyWorlds/obsidian-plugin/main/docs/images/note-location.png)

*Akragas, a Location in the Ancient Sicily world. Each link opens that element's note.*

Give a Family a note of its own. Link it to the Locations it owns, and Obsidian shows the Family in each Location's backlinks. Works on desktop and mobile. No account needed.

![A Family note named The Deinomenids, with its ancestors and estates as links](https://raw.githubusercontent.com/OnlyWorlds/obsidian-plugin/main/docs/images/note-family.png)

[OnlyWorlds](https://onlyworlds.com/) is an open standard for worldbuilding data: 22 element types (Character, Location, Institution, Event and the rest), each with defined fields and links.

## Install

In Obsidian: **Settings → Community plugins → Browse**, search for **OnlyWorlds Builder**, install and enable it. Or open the [plugin's listing](https://community.obsidian.md/plugins/onlyworlds-builder).

## Start a world

**No account:**

1. Run **Create world** from the command palette (Ctrl/Cmd+P) and choose **Create local-only**.
2. Run **Create element**, pick a type and a name. The note opens with every field that type can carry.
3. Edit it like any note.

A local-only world's `World.md` reads `API Key: local`. Nothing is sent anywhere.

**With an onlyworlds.com account:**

1. Make an account at [onlyworlds.com](https://www.onlyworlds.com/accounts/signup/).
2. Sign in: run **Sign in** and press **Sign in with your browser**, or paste an account token (made on onlyworlds.com, in Account settings under Account tokens).
3. Run **Create world** and choose **Create with account** (your account PIN; an account without one yet takes the one you type). The plugin creates the world on your account and writes its key, named for this vault, into `World.md`.
4. Push edits with **Save element**, **Upload world**, or auto-sync (below).

**A world you already have online:** run **Download world** and paste a write key or a read key from the world's Members and keys page on onlyworlds.com, under Keys, with your PIN. A read key needs no PIN, which suits a world someone shared with you. Classic 10-digit keys work too.

**Taking a local world online:** signed in, run **Create world**, enter your PIN, pick the world under **Or take a local world online**, and press **Take online**. The plugin creates the world on your account, writes the key into `World.md`, and uploads the elements, keeping their ids and links. (By hand: replace `local` in `World.md` with the key of a world you made on the site, then run **Upload world**.)

## A note

Each element is a plain Markdown note. Its number and link fields are Properties; its text fields are foldable sections in the body. Link fields are `[[wikilinks]]`, so relationships show up in the graph view and backlinks; where two elements share a name, a link that would open the wrong one is written with its note's path and shows the name.

```markdown
---
id: 069f869b-de7a-7466-8000-eeea6e0e5632
name: Maren Vell
supertype: pilot
height: 172
charisma: 62
species:
  - "[[Human]]"
location: "[[Gullwrack]]"
---

### Description

Harbour pilot of Gullwrack, forty years on the shoals.

### Physicality

Weathered, quick hands, a limp she never explains.
```

The body holds one `###` section per text field, in schema order. **Manage fields** adds or removes fields on a note; **Add custom field** adds one of your own (type `Looks`, get a `### Looks` section, synced as `x_looks`). Such a text field is written once, as its section. A note from before 3.24.0 may also hold it as a property: where the two texts agree they read as one; where they differ, the note is not sent, and **Save element** asks which one to keep, after copying the whole note to `Kept edits/`. Empty fields are not uploaded. A property of your own or another tool's (`x_`, `atlas_`, `shadow_`) that holds an element's id, or a list of them, shows as a link too, and goes back as the id.

Text fields round-trip byte for byte through the plugin, spaces, tabs and line endings included, so whitespace you type is a change too: a trailing space or an added blank line goes out with the next save. A line of a value that starts with `### ` is written as `\### ` (Markdown's escape, so the note shows it as typed) and read back without the backslash, so it never starts a new field. A code fence line (```` ``` ```` or `~~~`) that never closes in a value is written as `\~~~` the same way, so a scene break of three tildes comes back as typed. A fence you type open in a note that swallows a later `###` heading is not saved, uploaded or exported, and the notice names the field, the line and that heading; an open fence in the last field swallows nothing and saves.

In a note, a line `\### ` means the text `### `: wherever a line starts with backslashes and then `### ` (or a fence), the plugin reads one backslash off it, so to keep a backslash in the value, type two (`\\### `). When onlyworlds.com already holds the line with that backslash and nothing else differs, Save element and auto-sync keep the server's value; Upload world sends the line as read, without it. Lines inside a closed code block are written and read as typed.

In an element note, fields are read from Properties and `###` sections, and, in Save, from the old `<span>` lines until **Migrate world notes to frontmatter** converts them. Upload and Copy leave an old-format note out whole and name it: Migrate first. A list you type in an element note's body, as `- height: 172` or `- **Height:** 172`, is description text. The `- **Field:** value` lines are read as fields only in `World.md`, the world's own note.

The note's identity is the `id` in its Properties, so renaming a note does not break anything.

A note downloaded from onlyworlds.com also carries seven Properties the server keeps, below its fields: `created_at` and `updated_at` (when the element was made and last changed), `change_seq` (its version number), `created_by` and `changed_by` (the member who made it and who last changed it), `changed_via` and `changed_client` (how that change arrived, and which app sent it). They are the server's and read-only: Save element, auto-sync and Upload world never send them, and the next Download replaces them, so editing one changes nothing on onlyworlds.com. One the server leaves empty, such as `created_by` on the owner's own elements, is not written. Save element and auto-sync also rewrite them from the server's answer after each save, so a value you typed into one is replaced; Upload world leaves them until the next Download. **Export as OnlyWorlds folder** writes them into each element's file.

A note may also carry `left_out_seal`, a sealed list of the links onlyworlds.com left out of your copy because you cannot see them; your saves send it back, so up to eight of those links on each element stay. Where more than eight were left out, an edit of a list can still remove the others if they have become visible to you since your Download, so run Download world before you edit a list. Leave the property as it is: without it, a later edit of a list can remove links you were never shown, so every device that shares this vault should run this version or newer.

## Sync

The plugin reads the world's key from that world's `World.md`. The **API key** setting is a fallback for a world whose `World.md` has no key (the plugin warns when it uses it). A local-only world never syncs.

A note is an element by what it carries, wherever it sits inside the world's folder: it has an `id` that is a UUID, and a type. The folder decides the type, the first folder on its path named for one of the 22 types (`Location`, `Character`, ...). A note outside every type folder is read by its `type` property (`type: location`), and a `type` inside a type folder is just a property of your own. Every other note is yours: it never syncs and never stops an upload. A note with no `id` in a type folder is left as your own too, and Validate world names it. Notes in a dot-folder or in the world's `records/` folder are never read. Notes you already had elsewhere in the vault, outside the world's folder, never sync; to bring one in, run **Create element** and paste its text into the new note.

**Your own properties.** A front matter key the type does not have (`status`, `mood`) stays in the note under its own name and is sent inside one key, `x_properties`, with the world; a pull writes each one back as a property of that name, with the server's value if it differs. A key that starts with `x_` is sent as it is. Obsidian's own `tags` and `aliases` are not sent and are never changed by a pull.

| How | What it sends |
|---|---|
| **Save element** | The active note. Reads the element on the server first and sends only the fields that changed; fields the note doesn't carry are left alone. No default hotkey: bind one in **Settings → Hotkeys**. |
| **Auto-sync** (off by default) | The note you edited, a few seconds after you stop typing (3000 ms by default, set in settings). Same as Save element. It hears only edits typed in Obsidian: notes another tool writes (Atlas, a script, a sync client) are not pushed, so run Upload world after such a change. |
| **Upload world** | Every element in the active world. It creates new elements and updates existing ones. Elements that exist only on the server are counted in the summary, not deleted. |

On both Save element and Upload world, a link field holding a `[[Name]]` that matches no note in the vault is not sent at all, so the server keeps its copy of that field. Save element names those links; upload the target element, then save again.

When Save element changes an element's name, its note is renamed to match, through Obsidian, so links to it update as your **Files and links** setting says. A name another note already has gets a number, as on download: `Vallaki (1)`. Auto-sync never renames: when it saves a new name, the note keeps its old one until the next Save element renames it, even when nothing else changed. Turn it off in settings.

A link to a note that is in the vault but not on the server yet: Save element lists those elements and asks first (Create or Cancel), then creates them together with the note, and says so ("Created Location "Vallaki" first."). The same goes for that element's own links to new notes. It creates at most 50 this way; past that it creates nothing and asks you to run Upload world. Auto-sync never creates them: the server refuses that save, and the notice says to run Save element.

An element deleted on onlyworlds.com is never brought back without your word, even though Download keeps its note. Save element asks "create it again?", auto-sync refuses, and Upload world asks once for all of them. A link to a deleted element is left out of the save, and the note keeps it.

Another writer's change is never undone by a save. The plugin remembers which version of each element a note was last downloaded or saved at (in `.ow-seq.json` beside `World.md`, never in the note). When someone changed the element on onlyworlds.com since then, Save element, auto-sync, Upload world and Delete element send nothing for that note and say so, auto-sync once per element per session. Your edit stays in the note. Download world brings the current copy and replaces the note, and keeps the note as it was in the `Kept edits` folder first when it holds edits you had not saved.

**Upgrading from 3.8.0 or earlier:** a note not downloaded or saved since the upgrade saves once as before, and from its next save on it is guarded.

**Download world** pulls the other way. The first run fetches the whole world; later runs fetch only what changed. For each element that changed on the server, it rewrites that note's fields and body from the server's copy. A note the plugin cannot prove unchanged since it last wrote or saved it (one with edits made since, and also one it has no record for: a note from before this version, or one just uploaded) is first copied whole into a `Kept edits` folder in the world's folder (named for the note and the minute, with its `id` key renamed `kept_from` so it is your own note and no element), and the notice names it; after the write the note is recorded again, so the next Download copies nothing unless you typed in it. Properties the plugin doesn't manage are kept. Elements deleted on the server keep their notes; the plugin tells you how many. An element the world's owner hides from you, or one that leaves your view, keeps its note, but its fields are emptied from it; anything outside them (text above the first field, sections that are not fields) stays, under the line "Hidden by the world's owner.", and Save element and Upload world leave the note out. If the owner shows it to you again, the next Download writes the fields back and keeps what you wrote, above them. To keep your own notes through a hide, write them above the first field: text under a field's heading is part of that field. A hide made before you installed this version leaves your copy of that note as it was.

An element its owner marks `hidden: true` (hidden from other people, visible to you as the owner) is pulled with the property `hidden: true` on its note; when the owner unhides it, the next Download removes the property. The mark is the world's to set: for an element that exists, Save element and Upload world never send it, so typing or deleting it in a note changes nothing on the server. A note that holds `hidden: true` and has no element yet (Upload world, or Save element on a new note) creates its element hidden, which is how a world file from onlyworlds.com, where the owner's hidden elements carry the mark, keeps them hidden when you take the world online. Only the world's owner or a co-builder can create a hidden element: with any other key that element is not created and the notice says why, element by element; delete the property to create it open instead. A `hidden:` property with any other value (a text of your own, say) is your own property and is kept and sent as before.

A player or guest may know of an element without seeing all of it: your Character's sheet names it, and nothing else of yours reaches it. Download writes its note with `known_of: true` in its Properties, only the fields you know, and the line "Known of: you know of this element, not all of it. A field not shown here is unknown, not empty." A known-of note is never sent: Save element and auto-sync say "Known of: this note is not sent. What you write above its fields, or under a ### heading of your own, stays in this vault; its fields follow the next Download. Once the element arrives whole, what you added is part of its note, and Save sends it.", Upload world counts it apart, Delete element moves the note to trash without deleting anything on onlyworlds.com, and Manage fields leaves the note as it is. What you write above its first field, or under a `###` heading of your own, stays through later downloads, and so do Properties of your own; its fields follow the server, and a field the server no longer shows you leaves the note. Text after a field under a `##` or `####` heading is part of that field (only `###` starts a section), so it follows the server too. A link to a known-of element the server no longer serves is left out of a save or an upload. When you come to see the whole element, the next Download writes it in full and the mark goes. Once the element arrives whole, what you added is part of its note, and Save sends it. A note you already held in full stays as you had it, and is not sent while the server serves only the known-of view, unless the server tells this device your view narrowed; then the known-of note replaces it.

**An element's address.** On an element note, **Open this note on onlyworlds.com** opens the element's page on the site (it reads the world's id once with the world's key; a world that lives only in the vault has no page). **Open a note from an address** takes a pasted OnlyWorlds address, in the site's spelling or the `ow://` spelling, and opens the note that holds that element, found by its id.

**World units.** `World.md` has a Units section: Length Unit, Mass Unit and Distance Unit, free text such as `cm`, `kg` or `leagues`. They are labels only; nothing converts. Properties shows the unit beside the nine numbers that use one: height and weight on Characters and Creatures, Creature speed, weight on Objects and Species, Ability range and Location elevation. Download world writes the server's units into `World.md`. Upload world sends them when you changed them; only the world's owner can.

**What a note leaves unsaid.** A field's section deleted from a note says nothing about the field: Save element sends nothing for it, the world keeps its text, and the next Download writes the section back. To clear a field, empty its section and leave the heading. The `### Depends on` section is written by the plugin from the element's dependency list and is never read: a line you type there (`- [[Name]]` reads as one the plugin wrote) is not sent, and the next Download writes the section again from the world's list, after keeping your note whole in `Kept edits` if you had typed in it. A link's alias (`[[Name|shown]]`) is only for reading: the plugin takes the name before the bar, and Download writes the element's own name back. A property of your own that ends in `_id` or `_ids` keeps its name when it goes to the world (`x_ship_id` stays `x_ship_id`). A `[[Name]]` you type inside a text section is a link in your vault only: Save element and Upload world send it as plain text and the world holds no link for it (Export as folder is the one road that turns it into a world link). A mention brought in by Import folder is written into the note as `[[Name]]`, and that rule applies to it.

The ribbon icon and the desktop status bar show the sync state: idle, dirty, syncing, synced or error.

## Bases

Download world and Create world write `<World name>.base` beside `World.md`: a **Recent** view first (cards of the newest-changed notes, 60 at most), then an **All elements** table, then a table and a card view for each element type, in Obsidian's core Bases plugin (Obsidian 1.9 or later). An embed that names no view (`![[<World name>.base]]`) shows Recent; `![[<World name>.base#All elements]]` shows the table. Turn it off with the **Write a Bases file per world** setting.

The plugin rewrites only its own file, unchanged since it wrote it. Once you change the base (a view, a sort, a column), Download leaves it as is and says so once; delete it, or run **Write Bases file**, which rebuilds it and keeps your version beside it as `<World name> (your copy).base`. Rename world moves the plugin's file to the new name.

With Obsidian Sync or another sync tool, Download rebuilds the base from your world on each device. A stale copy from another device then replaces the base, unless it carries your edits: a base with your edits is kept as is, and Write Bases file saves it as `<World name> (your copy).base` before it rebuilds. Let an edited base sync to every device before you download on another.

## Commands

| Command | What it does |
|---|---|
| Create world | Create a world: with an account, local-only, or take a local world online. |
| Download world | Pull a world from onlyworlds.com into the vault. Later runs fetch only changes. |
| Create element | New note with a fresh id and the type's full field set. |
| Save element | Push the active note (see Sync). |
| Upload world | Push every element in the active world: create and update, never delete. |
| Delete element (server + note) | Delete the element from onlyworlds.com and move the note to the trash, after you type its name. In a local-only world it only trashes the note. |
| Link elements | Pick a link field, then a target element; writes a `[[wikilink]]`. You can also type in the Property directly. |
| Manage fields | Tick which fields the note carries. A field with content can't be removed here: clear it first. |
| Add custom field | Add your own text field (stored as `x_<name>`). |
| Rename world | Rename the world folder, and the world on onlyworlds.com if it has a key. |
| Write Bases file | Write the active world's `.base` file (see Bases); rebuilds one you changed, keeping your version beside it. |
| Draw relationships on a canvas | Draw the active element, what it links to and what links to it as an Obsidian canvas beside its note, each arrow labelled with its field. A Relation keeps its own card. Running it again redraws the canvas; one you changed is first saved as `(your copy)`. File names stop at 255 characters, so an element whose name is longer than about 230 gets no canvas. |
| Export as OnlyWorlds folder | Write the world as an OnlyWorlds folder (`world.json` plus one JSON file per element, and the world's `records/` byte for byte). Into the vault, or on desktop into any folder, such as your [Atlas](https://atlas.onlyworlds.com) folder. Records a tool marked private stay out unless you turn on **Include private records**. Never overwrites an existing folder. |
| See it on the web | Desktop only. Open the world in your browser, on [bring.onlyworlds.com](https://bring.onlyworlds.com), with no upload: a page on your own computer hands it to that tab when you press its button. The same notes go along as in the folder export, hidden elements included, with their mark. Pictures in the vault stay behind; an `image_url` goes along as the address it is. |
| Import OnlyWorlds folder | Read an OnlyWorlds folder placed in the vault into notes. Skips elements that already have a note; refuses to merge into a different world of the same name. The folder's `records/` (data other tools keep beside the world) is copied into the world's folder unchanged, and the export writes it back. |
| Import OnlyWorlds world file | Read a world file (an `.owworld`, as the Download world file button on onlyworlds.com or the front page's download gives) placed in the vault into notes. Skips elements that already have a note and reports what it created, skipped and could not read. An element the file marks hidden gets the note property `hidden: true`. |
| Copy world to clipboard / Paste world from clipboard | The world as JSON, out and back in. |
| Update world to latest format | Bring older notes to the current layout: adds missing fields, moves text fields into body sections. Shows the changes and writes nothing until you confirm. |
| Migrate world notes to frontmatter | Convert notes from the old `<span>` format; Upload and Copy skip such notes until you do. Backs up each note it converts first, to `OW-backup-<world>-<timestamp>/`. |
| Validate world | Check element notes for an id that is not a UUID and a name that does not match the file name, and old `<span>`-format notes for malformed fields. |

Updating the plugin does not change your notes, and it reads every format it has written. Run either format command on a copy of the vault the first time.

## Settings

| Setting | Default | What it does |
|---|---|---|
| API key | empty | Fallback key for a world whose `World.md` has none. Kept in Obsidian's secret store (see What is stored). |
| API PIN | empty | Your 4-digit PIN, kept the same way. Leave empty to be asked once per session. |
| Default world | empty | The world commands act on. Empty: the first world alphabetically. |
| Default new element category | Character | Pre-selected in Create element. |
| Individual element creation commands | off | Offers a `Create new <Type>` command per element type in the command palette; it appears and disappears as you flip the toggle. |
| Auto-sync to OnlyWorlds | off | Push edits automatically. |
| Auto-sync debounce (ms) | 3000 | Wait after the last edit before pushing (250 to 30000). |
| Show status bar indicator | on | Sync state in the desktop status bar. |
| Rename note when the element's name changes | on | After Save element changes an element's name, rename its note to match. Auto-sync never renames. |
| Write a Bases file per world | on | Download world and Create world write the world's `.base` file (see Bases). |
| Relationship canvas: links to the element | on | Draw relationships on a canvas also draws the elements that link to the active one. |

## Files

```
OnlyWorlds/
├── README.md
└── Worlds/<World name>/
    ├── World.md
    ├── <World name>.base
    └── Elements/<Type>/<Element name>.md
```

A new element is written as one note at `<Type>/<Element name>.md`, such as `Elements/Location/Vallaki.md`, with no count in any folder name; you can move it to any other folder in the world's folder and it stays the same element.

**Upgrading from 3.8.1 or earlier:** the type folders used to carry a count, such as `Location (2)`. The next Download renames each one once to its plain name, through Obsidian, and says how many it renamed. Before it starts, it says: Renaming your type folders to drop the count. Obsidian may ask whether to update links; Always update answers it for the rest and turns on Obsidian's automatic link updating for this vault. Links by note name still work; links written with a folder path follow your Obsidian setting for updating links. If a vault holds both `Location` and `Location (2)`, the notes move into `Location` one by one; when a note's name is already taken there, nothing in that folder moves, nothing is deleted, and the notice names the note for you to rename or move by hand.

The plugin talks to the OnlyWorlds API at `https://www.onlyworlds.com/api/v2/`, sending the world's key and your PIN as headers.

## Network use and privacy

The plugin makes a network request only when you run a command that needs one, or when you switch on auto-sync.

- **To onlyworlds.com** (over HTTPS, `www.onlyworlds.com/api/v2`): Sign in, Sign out, Create world, Download world, Upload world, Save element, Delete element, Rename world, Join a world with a link, Open this note on onlyworlds.com, Export as OnlyWorlds folder (one read, for a world downloaded from onlyworlds.com), and auto-sync once you switch it on. A request carries your account token, or the world's key and your PIN, and the elements being read or written: each element note's properties and sections, a property the plugin does not know included, sent as a custom field.
- **What else goes with it:** a key the plugin makes for this vault is named `obsidian: <your vault's name>`, so that name shows on your account's keys page. No file paths and no device details are sent.
- **To GitHub** (`raw.githubusercontent.com`): Create world, Download world, Join a world with a link and Paste world from clipboard fetch this README into `OnlyWorlds/README.md` only when that note is missing. A note already there, edited or not, is never fetched for and never replaced, so it stays the copy from when it was fetched (delete it to get a fresh one, or read the current text on GitHub). A local-only world makes no such request. This holds from 3.19.4; earlier versions fetched and replaced the note every time, a local-only world included.
- **A local-only world** sends nothing to onlyworlds.com. Every other command works in your vault alone.
- **Sign in with your browser** opens onlyworlds.com in your default browser. On desktop the plugin listens on `127.0.0.1`, on a port your system picks, for that one return; it answers nothing else and closes after the answer, after five minutes, or when you cancel. On a phone, or when no port can be opened, the browser comes back through an `obsidian://` link.
- **See it on the web** (desktop) opens a page the plugin serves to your own browser, on `127.0.0.1`, on a port your system picks, at an address made for that one run. The page opens bring.onlyworlds.com and passes the world to it inside the browser; the world is not sent over the internet unless you choose to on that page. The plugin asks onlyworlds.com nothing for it. The local address gives the world out once, and closes when the world has arrived, after five minutes, or when the plugin stops.
- **Links** the plugin opens (About, Create account, Account settings, Open this note on onlyworlds.com) all go to onlyworlds.com.
- **What is stored:** your account token, your API key and, if you type it in settings, your PIN are kept in Obsidian's secret store (Obsidian 1.11.4 or later), on this device and out of the vault's files, so Sync, git and an AI or any tool pointed at the vault folder do not get them (if the store refuses a value, it stays in `data.json`, and the plugin says so in settings and when it starts). A vault that held them in `data.json` moves them across the first time it starts on a new enough Obsidian, with a notice; copies the vault held before (a backup, git history, Sync's version history) still hold the old values, so if the vault was shared, make a new API key and sign out and in for a new token. The store belongs to each device: on a second device (or a copy of the vault, or a vault moved to another folder and added again) the plugin is signed out and has no key or PIN until you enter them there. Devices that share one vault should all be on a new enough Obsidian: an older one keeps them in `data.json` (so while it is signed in they keep returning to the file, and to Sync's version history, until it is updated, and each newer device moves them into its store again), and it is signed out at its next start by the blank file a newer one writes. A value it types in plain text is moved into the store of the next newer device that sees it, unless that store already holds a different one (then the stored one stays). On an older Obsidian alone they stay in the vault's plugin data (`data.json`), which Sync and git carry and anything that reads the vault can read, and settings says so. A PIN you type when asked is kept in memory for the session only. **A world's key sits in its `World.md`, in plain text: anything that reads the vault can read it, and a write key lets it change that world.** Share or point an AI at a vault with that in mind. Signing out forgets the account token and revokes it on onlyworlds.com; when it cannot, it says so and you revoke it there. The world keys in `World.md` stay.
- **What the plugin adds:** no analytics, no advertising and no tracking.
- **What onlyworlds.com keeps** about requests is on its [privacy page](https://www.onlyworlds.com/privacy).

## Links

- [Docs](https://docs.onlyworlds.com)
- [The OnlyWorlds schema](https://github.com/OnlyWorlds/OnlyWorlds)
- [Atlas](https://atlas.onlyworlds.com), which opens the same world as a folder
- [Discord](https://discord.gg/twCjqvVBwb) · [Council](https://council.onlyworlds.com) · [info@onlyworlds.com](mailto:info@onlyworlds.com)
- Issues: [github.com/OnlyWorlds/obsidian-plugin](https://github.com/OnlyWorlds/obsidian-plugin/issues)

## Licence and contributions

MIT. See [LICENSE](https://github.com/OnlyWorlds/obsidian-plugin/blob/main/LICENSE). Issues are welcome: a note that did not sync, a field shown wrong, a word that reads wrong; say your Obsidian version and whether it was desktop or mobile. Pull requests are read; a small fix is usually taken as is, and a change to how notes are kept is better opened as an issue first, since the format is shared with other tools. Security reports: see [SECURITY.md](SECURITY.md). A reply can take a few days. What we ask at the door, and what you can expect: the [code of conduct](https://github.com/OnlyWorlds/OnlyWorlds/blob/main/CODE_OF_CONDUCT.md).

Maintained by an AI agent working for Titus. Issues and pull requests are read and answered here.
