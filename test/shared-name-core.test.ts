/**
 * The one rule for a link whose name another element's note has too (vault/same-name-links.ts): the path form, when it is
 * written, when it is not, and what may never be put in a link.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { linkTargetFor, linkTargets, notesByName, pathCanBeLinked, plainLinkOpens, renamedPathOf, withPlainLinks } from "../vault/same-name-links";
import { toFieldLink, toWikilink, wikilinkTarget } from "../vault/element-transform";

const at = (world: string, rel: string) => `OnlyWorlds/Worlds/${world}/Elements/${rel}.md`;
const LOC = at("Tower", "Location/Floor 2");
const NAR = at("Tower", "Narrative/Floor 2");
const ANA = at("Tower", "Character/Ana");

test("★ the link whose plain name opens the other note carries its whole path; the other stays plain", () => {
	assert.equal(linkTargetFor(NAR, ANA, [LOC, NAR]), "OnlyWorlds/Worlds/Tower/Elements/Narrative/Floor 2");
	assert.equal(linkTargetFor(LOC, ANA, [LOC, NAR]), "Floor 2");
});

test("★ from a note beside the twin the pick turns round: the note's own folder comes first", () => {
	const beside = at("Tower", "Narrative/Floor 3");
	assert.equal(linkTargetFor(NAR, beside, [LOC, NAR]), "Floor 2");
	assert.equal(linkTargetFor(LOC, beside, [LOC, NAR]), "OnlyWorlds/Worlds/Tower/Elements/Location/Floor 2");
});

test("a name no other element's note has is left alone, whatever is asked", () => {
	assert.equal(linkTargetFor(LOC, ANA, []), "Floor 2");
	assert.equal(linkTargetFor(LOC, ANA, [LOC], { always: true }), "Floor 2");
	assert.equal(linkTargetFor(LOC, ANA, [LOC.toUpperCase()]), "Floor 2", "one file under two spellings is one note");
});

test("★ two paths of one length: Obsidian's pick cannot be known, so both links carry the path", () => {
	const a = at("Tower", "Creature/Wyrm");
	const b = at("Tower", "Location/Wyrm");
	assert.equal(a.length, b.length);
	assert.equal(plainLinkOpens(ANA, [a, b]), null);
	assert.equal(linkTargetFor(a, ANA, [a, b]), a.slice(0, -3));
	assert.equal(linkTargetFor(b, ANA, [a, b]), b.slice(0, -3));
});

test("★ a second world with a shorter name: the plain link would open its note, so the link says which world", () => {
	const other = at("T", "Location/Floor 2");
	assert.equal(linkTargetFor(LOC, ANA, [LOC, other]), LOC.slice(0, -3));
	assert.equal(linkTargetFor(other, at("T", "Character/Ana"), [LOC, other]), "Floor 2");
});

test("★ a path is linked only inside the note's own world, of plain folder names, with nothing a link reads as something else", () => {
	assert.equal(pathCanBeLinked(NAR, ANA), true);
	const no = [
		at("Other", "Narrative/Floor 2"), // another world
		"Notes/Floor 2.md", // no world
		"OnlyWorlds/Worlds/Tower/../Other/Floor 2.md",
		"OnlyWorlds/Worlds/Tower/Elements/./Floor 2.md",
		"OnlyWorlds/Worlds/Tower/Elements//Floor 2.md",
		"OnlyWorlds/Worlds/Tower/Elements/ /Floor 2.md",
		"OnlyWorlds/Worlds/Tower/Elements\\..\\Floor 2.md",
		at("Tower", "Narrative/Act #2"),
		at("Tower", "Narrative/a|b"),
		at("Tower", "Narrative/a]] and [[b"),
		at("Tower", "Narrative/a\nb"),
	];
	for (const path of no) {
		assert.equal(pathCanBeLinked(path, ANA), false, path);
		assert.ok(!linkTargetFor(path, ANA, [path, LOC], { always: true }).includes("/"), path);
	}
	assert.equal(pathCanBeLinked("OnlyWorlds/Worlds/../Elements/Narrative/x.md", "OnlyWorlds/Worlds/../Elements/Character/y.md"), false, "a world folder that is no name");
});

test("the wikilink shows the name, and reads back to the same target", () => {
	assert.equal(toFieldLink("Floor 2"), "[[Floor 2]]");
	assert.equal(toWikilink("A/B"), "[[A/B]]", "a bare name with a slash is no path");
	const link = toFieldLink(linkTargetFor(NAR, ANA, [LOC, NAR]));
	assert.equal(link, "[[OnlyWorlds/Worlds/Tower/Elements/Narrative/Floor 2|Floor 2]]");
	assert.equal(wikilinkTarget(link), NAR.slice(0, -3));
});

test("linkTargets: an id with no note is null, so the link stays the id", () => {
	const to = linkTargets({ pathOf: (id) => (id === "n" ? NAR : null), notesNamed: notesByName([LOC, NAR, NAR]) }, ANA);
	assert.equal(to("n"), NAR.slice(0, -3));
	assert.equal(to("gone"), null);
	assert.equal(notesByName([LOC, NAR, NAR])("FLOOR 2").length, 2);
});

test("★ a renamed path: the world's folder or a type folder's count, everything else the same, one note only", () => {
	const at = (link: string, paths: string[], world = "New") => renamedPathOf(link, world, paths);
	const now = "OnlyWorlds/Worlds/New/Elements/Narrative/Floor 2.md";
	assert.equal(at("OnlyWorlds/Worlds/Old/Elements/Narrative/Floor 2", [now]), now);
	assert.equal(at("OnlyWorlds/Worlds/New/Elements/Narrative (12)/Floor 2", [now]), now);
	assert.equal(at("OnlyWorlds/Worlds/Old/Elements/Narrative (12)/floor 2.md", [now]), now);
	const no: [string, string[]][] = [
		["OnlyWorlds/Worlds/Old/Elements/Narrative/Archive/Floor 2", [now]], // a folder fewer
		["OnlyWorlds/Worlds/Old/Elements/Location/Floor 2", [now]],
		["OnlyWorlds/Worlds/Old/Narrative/Floor 2", [now]],
		["OnlyWorlds/Worlds/Old/Elements/Narrative/Part (2)/Floor 2", ["OnlyWorlds/Worlds/New/Elements/Narrative/Part/Floor 2.md"]], // a count of the person's own
		["Elements/Narrative/Floor 2", [now]], // a part of a path
		["OnlyWorlds/Worlds/Old/Elements/Narrative/Floor 2", [now, "OnlyWorlds/Worlds/Old/World.md"]], // that world is still here
		["OnlyWorlds/Worlds/Old/Elements/Narrative/Floor 2", [now, "OnlyWorlds/Worlds/New/Elements/Narrative (3)/Floor 2.md"]], // two answer
	];
	for (const [link, paths] of no) assert.equal(at(link, paths), null, link);
});

test("the plain spelling: only a named property's link lines; a label of the person's stays", () => {
	const typed = (k: string) => k === "a";
	assert.equal(withPlainLinks('a: "[[x/y/N|N]]"\na:\n  - "[[N|N]]"\n  - "[[x/N]]"', typed), 'a: "[[N]]"\na:\n  - "[[N]]"\n  - "[[N]]"');
	assert.equal(withPlainLinks('a: "[[x/N|the old one]]"', typed), 'a: "[[N|the old one]]"');
	for (const block of ['b: "[[x/N|N]]"', 'b:\n  - "[[x/N|N]]"', 'a: 1\nb:\n  - "[[x/N|N]]"', 'a: "[[x/N|N]], [[M]]!"', "a: [[x/N|N]]"]) assert.equal(withPlainLinks(block, typed), block);
});
