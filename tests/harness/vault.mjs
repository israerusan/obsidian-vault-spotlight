// Loads a real on-disk fixture vault into a fake Obsidian `App`: an in-memory
// Vault (file list + cachedRead) and a MetadataCache built by actually parsing the
// markdown (frontmatter, headings, inline tags, links). Runs inside the bundle so
// its TFile instances are the SAME class the searchers import (instanceof checks).
import fs from "node:fs";
import path from "node:path";
import { TFile, TFolder } from "obsidian";

// Obsidian follows symlinked/junction folders, so the fake vault does too. `ancestors`
// holds the real paths of the directories being walked, so a link loop ends.
function walk(dir, base, out, ancestors = new Set()) {
	const real = fs.realpathSync(dir);
	if (ancestors.has(real)) return;
	ancestors.add(real);
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		const abs = path.join(dir, entry.name);
		let isDir = entry.isDirectory();
		let isFile = entry.isFile();
		if (entry.isSymbolicLink()) {
			try {
				const target = fs.statSync(abs);
				isDir = target.isDirectory();
				isFile = target.isFile();
			} catch {
				continue; // dangling link
			}
		}
		if (isDir) {
			walk(abs, base, out, ancestors);
		} else if (isFile) {
			const rel = path.relative(base, abs).split(path.sep).join("/");
			out.push({ rel, abs });
		}
	}
	ancestors.delete(real);
}

/** Minimal YAML-ish frontmatter: scalars, inline [a, b] arrays, and `- item` blocks. */
function parseFrontmatter(lines) {
	const fm = {};
	let lastKey = null;
	for (const line of lines) {
		const listItem = line.match(/^\s*-\s+(.*)$/);
		if (listItem && lastKey) {
			if (!Array.isArray(fm[lastKey])) fm[lastKey] = [];
			fm[lastKey].push(stripQuotes(listItem[1].trim()));
			continue;
		}
		const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
		if (!kv) continue;
		const key = kv[1];
		const value = kv[2].trim();
		lastKey = key;
		if (value === "") {
			fm[key] = []; // a block list (`- item` lines) may follow
		} else if (value.startsWith("[") && value.endsWith("]")) {
			fm[key] = value
				.slice(1, -1)
				.split(",")
				.map((v) => stripQuotes(v.trim()))
				.filter((v) => v.length > 0);
		} else {
			fm[key] = stripQuotes(value);
		}
	}
	return fm;
}

function stripQuotes(v) {
	if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
		return v.slice(1, -1);
	}
	return v;
}

function pos(line) {
	return { start: { line, col: 0, offset: 0 }, end: { line, col: 0, offset: 0 } };
}

/** Parse markdown into an Obsidian-shaped CachedMetadata. */
export function parseMarkdown(content) {
	const lines = content.split("\n");
	let bodyStart = 0;
	let frontmatter;
	if (lines[0] === "---") {
		const end = lines.indexOf("---", 1);
		if (end !== -1) {
			frontmatter = parseFrontmatter(lines.slice(1, end));
			bodyStart = end + 1;
		}
	}

	const headings = [];
	const tags = [];
	const links = [];
	for (let i = bodyStart; i < lines.length; i++) {
		const line = lines[i];
		const h = line.match(/^(#{1,6})\s+(.+?)\s*$/);
		if (h) {
			headings.push({ heading: h[2], level: h[1].length, position: pos(i) });
			continue;
		}
		for (const m of line.matchAll(/(?:^|\s)#([A-Za-z0-9][A-Za-z0-9_/-]*)/g)) {
			tags.push({ tag: `#${m[1]}`, position: pos(i) });
		}
		for (const m of line.matchAll(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g)) {
			links.push({ link: m[1].trim(), displayText: (m[2] ?? m[1]).trim(), original: m[0], position: pos(i) });
		}
	}

	const cache = { headings, tags, links, embeds: [], blocks: {}, sections: [] };
	if (frontmatter) cache.frontmatter = frontmatter;
	return cache;
}

/**
 * Build a fake `App` over a fixture vault directory.
 * @param {string} vaultDir absolute path to the fixture vault root
 */
export function loadVaultApp(vaultDir) {
	const found = [];
	walk(vaultDir, vaultDir, found);
	found.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));

	const files = [];
	const byPath = new Map();
	const contentByPath = new Map();
	const cacheByPath = new Map();
	let mtime = 1_000_000; // deterministic, ascending

	for (const { rel, abs } of found) {
		const content = fs.readFileSync(abs, "utf8");
		const file = new TFile(rel, (mtime += 1000), 900_000);
		files.push(file);
		byPath.set(rel, file);
		contentByPath.set(rel, content);
		if (file.extension === "md") cacheByPath.set(rel, parseMarkdown(content));
	}

	// Folders (root + every directory holding a file) so folder mode, folder browse,
	// and folder-targeted note creation have something real to resolve against.
	const root = new TFolder("/");
	const folders = [root];
	const folderFor = (dir) => {
		if (!dir) return root;
		const existing = byPath.get(dir);
		if (existing instanceof TFolder) return existing;
		const folder = new TFolder(dir);
		const slash = dir.lastIndexOf("/");
		folder.parent = folderFor(slash === -1 ? "" : dir.slice(0, slash));
		folder.parent.children.push(folder);
		folders.push(folder);
		byPath.set(dir, folder);
		return folder;
	};
	for (const file of files) {
		const slash = file.path.lastIndexOf("/");
		file.parent = folderFor(slash === -1 ? "" : file.path.slice(0, slash));
		file.parent.children.push(file);
	}

	const noop = () => {};
	const openedFiles = [];
	const createdFiles = []; // test-visible record of vault.create() paths
	const leaf = {
		openFile: (file) => {
			openedFiles.push(file);
			return Promise.resolve();
		},
		setViewState: () => Promise.resolve(),
		view: null,
	};
	const app = {
		openedFiles, // test-visible record of workspace.openFile() calls
		createdFiles,
		fileManager: {
			// Obsidian's default "new note location" — the vault root in the fixture.
			getNewFileParent: () => root,
			generateMarkdownLink: (file) => `[[${file.basename}]]`,
		},
		vault: {
			getFiles: () => files.slice(),
			getAllLoadedFiles: () => [...folders, ...files],
			create: (p) => {
				const file = new TFile(p, (mtime += 1000), mtime);
				const slash = p.lastIndexOf("/");
				file.parent = folderFor(slash === -1 ? "" : p.slice(0, slash));
				files.push(file);
				byPath.set(p, file);
				contentByPath.set(p, "");
				createdFiles.push(p);
				return Promise.resolve(file);
			},
			getMarkdownFiles: () => files.filter((f) => f.extension === "md"),
			getAbstractFileByPath: (p) => byPath.get(p) ?? null,
			cachedRead: (file) => Promise.resolve(contentByPath.get(file.path) ?? ""),
			read: (file) => Promise.resolve(contentByPath.get(file.path) ?? ""),
			adapter: { basePath: vaultDir },
			on: () => ({}),
			off: noop,
			offref: noop,
		},
		metadataCache: {
			getFileCache: (file) => cacheByPath.get(file.path) ?? null,
			getCache: (p) => cacheByPath.get(p) ?? null,
			on: () => ({}),
			offref: noop,
		},
		workspace: {
			getActiveFile: () => null,
			getMostRecentLeaf: () => leaf,
			getLeaf: () => leaf,
			iterateAllLeaves: noop,
			setActiveLeaf: noop,
			revealLeaf: () => Promise.resolve(),
			getActiveViewOfType: () => null,
			on: () => ({}),
			offref: noop,
		},
	};
	return { app, files, byPath };
}
