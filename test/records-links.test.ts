/**
 * A link inside a world's `records/` is never followed: Obsidian lists and reads through a link, so one that points at a
 * file elsewhere on the disk would be copied into the world and out again in an export. The reader runs on a real disk
 * here (a temp folder with real links), through an adapter that reads it.
 */
import "./support/obsidian-shim"; // MUST stay first: routes `obsidian` to the mock
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { isSymlink, listTree, readRecordsTree } from "../vault/records-store";

const MARK = "SECRET-MARKER-9f3a2c";

/** An app whose adapter reads a real folder, the way Obsidian's desktop adapter does: it follows links when it lists and reads. */
function diskApp(base: string) {
	const full = (p: string) => path.join(base, ...p.split("/"));
	const adapter = {
		getFullPath: full,
		exists: async (p: string) => fs.existsSync(full(p)),
		list: async (p: string) => {
			const out = { files: [] as string[], folders: [] as string[] };
			for (const e of fs.readdirSync(full(p))) {
				const rel = `${p}/${e}`;
				(fs.statSync(full(rel)).isDirectory() ? out.folders : out.files).push(rel);
			}
			return out;
		},
		readBinary: async (p: string) => {
			const b = fs.readFileSync(full(p));
			return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
		},
	};
	return { vault: { adapter } } as any;
}

function world() {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "ow-links-"));
	const base = path.join(root, "vault");
	const rec = path.join(base, "records");
	fs.mkdirSync(path.join(rec, "lab"), { recursive: true });
	fs.writeFileSync(path.join(rec, "lab", "plain.txt"), "a record");
	fs.writeFileSync(path.join(root, "secret.txt"), MARK);
	fs.mkdirSync(path.join(root, "outdir"));
	fs.writeFileSync(path.join(root, "outdir", "x.txt"), MARK);
	return { root, base, rec };
}

test("★ a file link and a folder link in records/ are left out and named, never read", async (t) => {
	const { root, base, rec } = world();
	try {
		try {
			fs.symlinkSync(path.join(root, "secret.txt"), path.join(rec, "lab", "link.txt"), "file");
			fs.symlinkSync(path.join(root, "outdir"), path.join(rec, "dirlink"), "junction");
		} catch (e) {
			t.skip(`links cannot be made here: ${(e as Error).message}`);
			return;
		}
		const app = diskApp(base);
		const links: string[] = [];
		const files = await readRecordsTree(app, "records", links);
		assert.deepEqual(files.map((f) => f.rel), ["records/lab/plain.txt"]);
		assert.equal(files.some((f) => Buffer.from(f.data).toString().includes(MARK)), false);
		assert.deepEqual(links, ["records/dirlink", "records/lab/link.txt"]);
		assert.equal(isSymlink(app, "records/lab/link.txt"), true);
		assert.equal(isSymlink(app, "records/lab/plain.txt"), false);
		// The control: read the same tree as Obsidian does, following links, and the secret is there.
		const followed = listTree({ vault: { adapter: { ...app.vault.adapter, getFullPath: undefined } } } as any, "records");
		assert.deepEqual(await followed, ["records/dirlink/x.txt", "records/lab/link.txt", "records/lab/plain.txt"]);
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("★ a manifest that is a link stops the read: left out it would read as no manifest, and every private producer would travel", async (t) => {
	const { root, base, rec } = world();
	try {
		fs.writeFileSync(path.join(root, "manifest.json"), JSON.stringify([{ producer: "lab", private: true }]));
		try {
			fs.symlinkSync(path.join(root, "manifest.json"), path.join(rec, "RECORDS.json"), "file");
		} catch (e) {
			t.skip(`links cannot be made here: ${(e as Error).message}`);
			return;
		}
		await assert.rejects(() => readRecordsTree(diskApp(base), "records", []), /RECORDS\.json is a link/);
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("★ a records/ folder that is itself a link is not read, and is named", async (t) => {
	const { root, base } = world();
	try {
		const real = path.join(root, "outdir");
		fs.rmSync(path.join(base, "records"), { recursive: true, force: true });
		try {
			fs.symlinkSync(real, path.join(base, "records"), "junction");
		} catch (e) {
			t.skip(`links cannot be made here: ${(e as Error).message}`);
			return;
		}
		const links: string[] = [];
		const files = await readRecordsTree(diskApp(base), "records", links);
		assert.deepEqual(files, []);
		assert.deepEqual(links, ["records"]);
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("a tree with no link reads whole, and the links list stays empty", async () => {
	const { root, base } = world();
	try {
		const links: string[] = [];
		const files = await readRecordsTree(diskApp(base), "records", links);
		assert.deepEqual(files.map((f) => f.rel), ["records/lab/plain.txt"]);
		assert.deepEqual(links, []);
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test("a link named __MACOSX or .DS_Store is an operating system's: ignored, never named as a link left out", async (t) => {
	const { root, base, rec } = world();
	try {
		try {
			fs.symlinkSync(path.join(root, "outdir"), path.join(rec, "__MACOSX"), "junction");
			fs.symlinkSync(path.join(root, "secret.txt"), path.join(rec, "lab", ".DS_Store"), "file");
			// A link INSIDE a folder of the three names: the whole path is the operating system's, not only its last segment.
			fs.mkdirSync(path.join(rec, "Thumbs.db"));
			fs.symlinkSync(path.join(root, "secret.txt"), path.join(rec, "Thumbs.db", "link.txt"), "file");
		} catch (e) {
			t.skip(`links cannot be made here: ${(e as Error).message}`);
			return;
		}
		const links: string[] = ["elsewhere/__MACOSX/kept-by-the-caller"];
		const files = await readRecordsTree(diskApp(base), "records", links);
		assert.deepEqual(files.map((f) => f.rel), ["records/lab/plain.txt"]);
		assert.deepEqual(links, ["elsewhere/__MACOSX/kept-by-the-caller"]);
		assert.ok(!files.some((f) => Buffer.from(f.data).toString().includes(MARK)));
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});
