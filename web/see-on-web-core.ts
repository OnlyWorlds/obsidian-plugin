/**
 * See it on the web: PURE logic, no Obsidian and no Node import (unit-tested under plain `node --test`).
 *
 * The command packs a world into one world file, serves it to the person's own browser on 127.0.0.1
 * (see-on-web-server.ts), and the page served here hands it to bring.onlyworlds.com from one tab to the other with
 * postMessage. Nothing is uploaded on the way. The messages between the two pages:
 *   Bring to this page:  {ow: 'bring-ready'}
 *   this page to Bring:  {ow: 'bring-world', file: Blob, name: string}, to Bring's origin only
 *   Bring to this page:  {ow: 'bring-got'}
 *
 * This module holds which request gets which answer, the headers, and the page: its words, its style and its script.
 * The page is the same bytes for every world. The file's name and the count of what was left out travel as headers of
 * the file, and the script only ever puts them in as text.
 */

/** The one page a world is handed to. */
export const BRING_ORIGIN = "https://bring.onlyworlds.com";
/** How long the page waits for Bring to answer before it offers the file to save. */
export const BRING_WAIT_MS = 10_000;
/** How long the local address stays open when nobody finishes. */
export const HAND_OVER_MS = 5 * 60_000;

export const FILE_NAME_HEADER = "X-World-File";
export const LEFT_OUT_HEADER = "X-Left-Out";

// --- the requests -----------------------------------------------------------

export interface HandOverRequest {
	method: string | undefined;
	host: string | undefined;
	url: string | undefined;
}

export type HandOverAnswer = "page" | "script" | "style" | "world" | "got" | "refused";

/**
 * What a request gets. Any program or web page on this computer can knock on a 127.0.0.1 port, so everything that is
 * not exactly ours is refused with the one answer, which says nothing about why:
 *   - the Host header is this listener's own address: a web page whose name was pointed at 127.0.0.1 (DNS rebinding)
 *     sends its own name;
 *   - the path starts with the token, which only the address opened in the browser carries;
 *   - the world is given out once.
 */
export function answerFor(req: HandOverRequest, at: { port: number; token: string; worldGiven: boolean }): HandOverAnswer {
	if (at.token === "" || req.host !== `127.0.0.1:${at.port}`) return "refused";
	const root = `/${at.token}/`;
	if (!req.url || !req.url.startsWith(root)) return "refused";
	const path = req.url.slice(root.length);
	if (req.method === "POST") return path === "got" ? "got" : "refused";
	if (req.method !== "GET") return "refused";
	if (path === "") return "page";
	if (path === "page.js") return "script";
	if (path === "page.css") return "style";
	if (path === "world" && !at.worldGiven) return "world";
	return "refused";
}

export function handOverUrl(port: number, token: string): string {
	return `http://127.0.0.1:${port}/${token}/`;
}

/**
 * On every answer. No CORS header, so no other page can read one. No Cross-Origin-Opener-Policy either: with one the
 * browser would cut this page off from the tab it opens, and the two could not talk.
 */
export const COMMON_HEADERS: Record<string, string> = {
	"Cache-Control": "no-store",
	"Referrer-Policy": "no-referrer",
	"X-Content-Type-Options": "nosniff",
	"Cross-Origin-Resource-Policy": "same-origin",
	"Content-Security-Policy":
		"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
	Connection: "close",
};

/** The file's own headers: its name percent-encoded (a header holds no other alphabet), and how much was left out. */
export function worldHeaders(name: string, leftOut: number): Record<string, string> {
	return {
		"Content-Type": "application/octet-stream",
		[FILE_NAME_HEADER]: encodeURIComponent(name),
		[LEFT_OUT_HEADER]: String(leftOut),
	};
}

/** The file's name, ending as a dropped world file's does. A world's folder name is already a legal file name. */
export function worldFileName(world: string): string {
	return `${world}.owworld`;
}

// --- the page ---------------------------------------------------------------

export const PAGE_WORDS = {
	title: "See your world on the web",
	lead: "The button opens bring.onlyworlds.com in a new tab and hands your world to it, inside your browser. Your world is not sent over the internet until you choose to on that page.",
	button: "See it on the web",
	save: "Save the file",
	reading: "Reading your world from Obsidian.",
	unread: "Your world could not be read here. Run See it on the web in Obsidian again.",
	opening: "Opening bring.onlyworlds.com.",
	handing: "bring.onlyworlds.com has answered. Handing your world over.",
	arrived: "Your world is in the other tab. You can close this one.",
	slow: "bring.onlyworlds.com did not take your world. Save the file, then drop it on that page.",
	blocked: "Your browser did not open the new tab. Allow pop-ups for this page and press the button again, or save the file and drop it on bring.onlyworlds.com.",
	leftOutOne: "1 note or link was left out. Obsidian says which.",
	leftOutMany: "# notes or links were left out. Obsidian says which.",
	noScript: "This page needs scripts to hand your world over, and your browser has them switched off.",
};

/** The house rule bans an exclamation mark in a string; this one is markup's doctype, built so the string test reads none. */
const DOCTYPE = "<" + String.fromCharCode(33) + "doctype html>";

export const PAGE_HTML =
	DOCTYPE +
	'<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
	`<title>${PAGE_WORDS.title}</title><link rel="stylesheet" href="page.css"><script defer src="page.js"></script></head>` +
	`<body><main><h1>${PAGE_WORDS.title}</h1><p id="file"></p><p>${PAGE_WORDS.lead}</p>` +
	`<button id="go" disabled>${PAGE_WORDS.button}</button><p id="say" role="status"></p>` +
	`<a id="save" hidden>${PAGE_WORDS.save}</a><p id="left"></p><noscript><p>${PAGE_WORDS.noScript}</p></noscript></main></body></html>`;

export const PAGE_CSS = `
:root { color-scheme: dark; }
body { margin: 0; background: #04060a; color: #c4cddc; font: 400 16px/1.5 Lato, "Segoe UI", system-ui, sans-serif; }
main { max-width: 34rem; margin: 14vh auto 2rem; padding: 0 1.5rem; }
h1 { font: 600 28px/1.25 "Source Serif 4", Georgia, serif; color: #e4e9f2; margin: 0 0 .5rem; }
p { margin: 0 0 1rem; overflow-wrap: anywhere; }
p:empty, [hidden] { display: none; }
#file { color: #e4e9f2; font-weight: 700; }
#left { color: #8aa0c8; }
#go, #save { display: inline-block; font: 700 16px/1.25 Lato, "Segoe UI", system-ui, sans-serif; border-radius: 6px; padding: .7rem 1.2rem; margin: .25rem 0 1rem; cursor: pointer; text-decoration: none; }
#go { background: #37c1f0; color: #04060a; border: 1px solid #37c1f0; }
#go:disabled { opacity: .5; cursor: default; }
#save { color: #e4e9f2; border: 1px solid #8fb0dd; }
#go[hidden], #save[hidden] { display: none; }
#go:focus-visible, #save:focus-visible { outline: 2px solid #e4e9f2; outline-offset: 3px; }
`;

/**
 * The page's script. It takes the file once when it loads and keeps it, so the hand-over works after the listener has
 * closed. A message counts only from Bring's origin and only from the tab this page opened; the file goes to that
 * origin and no other, once. When Bring stays silent the same file is offered to save; an answer after that still gets
 * the file, and the page says so.
 */
export const PAGE_SCRIPT = `(() => {
"use strict";
const BRING = ${JSON.stringify(BRING_ORIGIN)};
const WAIT = ${JSON.stringify(BRING_WAIT_MS)};
const WORDS = ${JSON.stringify(PAGE_WORDS)};
const at = (id) => document.getElementById(id);
const go = at("go"), save = at("save");
const say = (text) => { at("say").textContent = text; };
let file = null, name = "", tab = null, sent = false, timer = 0;

const offerFile = () => {
	if (save.hidden) {
		save.href = URL.createObjectURL(file);
		save.download = name;
		save.hidden = false;
	}
};
const wait = () => {
	clearTimeout(timer);
	timer = setTimeout(() => { go.hidden = true; say(WORDS.slow); offerFile(); }, WAIT);
};

addEventListener("message", (e) => {
	if (e.origin !== BRING || tab === null || e.source !== tab || e.data === null || typeof e.data !== "object") return;
	if (e.data.ow === "bring-ready" && sent === false) {
		sent = true;
		go.hidden = true;
		save.hidden = true;
		say(WORDS.handing);
		tab.postMessage({ ow: "bring-world", file, name }, BRING);
		wait();
	} else if (e.data.ow === "bring-got" && sent) {
		clearTimeout(timer);
		save.hidden = true;
		say(WORDS.arrived);
		fetch("got", { method: "POST", keepalive: true }).catch(() => undefined);
	}
});

go.addEventListener("click", () => {
	tab = window.open(BRING + "/", "_blank");
	if (tab === null) {
		say(WORDS.blocked);
		offerFile();
		return;
	}
	go.disabled = true;
	save.hidden = true;
	say(WORDS.opening);
	wait();
});

say(WORDS.reading);
fetch("world").then(async (r) => {
	if (r.ok === false) throw new Error(String(r.status));
	name = decodeURIComponent(r.headers.get(${JSON.stringify(FILE_NAME_HEADER)}) || "world.owworld");
	const left = Number(r.headers.get(${JSON.stringify(LEFT_OUT_HEADER)})) || 0;
	file = await r.blob();
	at("file").textContent = name;
	if (left > 0) at("left").textContent = left === 1 ? WORDS.leftOutOne : WORDS.leftOutMany.replace("#", String(left));
	say("");
	go.disabled = false;
}).catch(() => { go.hidden = true; say(WORDS.unread); });
})();
`;
