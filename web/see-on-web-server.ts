import * as http from "http";
import { randomBytes } from "crypto";
import type { AddressInfo } from "net";
import { COMMON_HEADERS, PAGE_CSS, PAGE_HTML, PAGE_SCRIPT, answerFor, handOverUrl, worldHeaders } from "./see-on-web-core";

/**
 * The desktop half of See it on the web: one listener for one world. Desktop only (it needs Node's http); the plugin
 * loads this file with a dynamic import, never on mobile.
 *
 * Binds 127.0.0.1 only, on a port the system picks, under a token made for this one run. What gets an answer is
 * decided in see-on-web-core.ts (answerFor). It gives the world out once and closes when the page says it arrived, on
 * the timer, or when the plugin closes it.
 */

export interface WorldToHandOver {
	bytes: Uint8Array;
	/** The file's name, `.owworld` included. */
	name: string;
	/** How many notes and links the export left out; the page says so. */
	leftOut: number;
}

export interface HandOver {
	url: string;
	port: number;
	/** Resolves once, with why the listener closed. Never rejects. */
	done: Promise<"got" | "timeout" | "closed">;
	close(): void;
}

export function serveWorld(world: WorldToHandOver, opts: { timeoutMs: number }): Promise<HandOver> {
	return new Promise<HandOver>((resolve, reject) => {
		const token = randomBytes(32).toString("hex");
		const fileHeaders = worldHeaders(world.name, world.leftOut); // here, not in the request: a name no header can hold refuses the run
		let worldGiven = false;
		let bytes: Uint8Array | null = world.bytes;
		let end!: (why: "got" | "timeout" | "closed") => void;
		const done = new Promise<"got" | "timeout" | "closed">((res) => (end = res));
		let closed = false;
		let timer: number | undefined;

		const server = http.createServer((req, res) => {
			const port = (server.address() as AddressInfo | null)?.port ?? 0;
			const send = (status: number, headers: Record<string, string>, body?: string | Uint8Array): void => {
				res.writeHead(status, { ...COMMON_HEADERS, ...headers });
				res.end(body);
			};
			switch (answerFor({ method: req.method, host: req.headers.host, url: req.url }, { port, token, worldGiven })) {
				case "page":
					return send(200, { "Content-Type": "text/html; charset=utf-8" }, PAGE_HTML);
				case "script":
					return send(200, { "Content-Type": "text/javascript; charset=utf-8" }, PAGE_SCRIPT);
				case "style":
					return send(200, { "Content-Type": "text/css; charset=utf-8" }, PAGE_CSS);
				case "world": {
					worldGiven = true;
					const body = bytes as Uint8Array;
					bytes = null;
					return send(200, fileHeaders, body);
				}
				case "got":
					res.on("finish", () => close("got"));
					return send(204, {});
				default:
					return send(404, { "Content-Type": "text/plain" }, "Not found");
			}
		});

		const close = (why: "got" | "timeout" | "closed"): void => {
			if (closed) return;
			closed = true;
			if (timer) window.clearTimeout(timer);
			server.close();
			(server as unknown as { closeAllConnections?: () => void }).closeAllConnections?.();
			end(why);
		};
		server.on("error", (e) => {
			close("closed");
			reject(e); // before the listener is up; after it, the promise is settled and this does nothing
		});
		server.listen(0, "127.0.0.1", () => {
			const port = (server.address() as AddressInfo).port;
			timer = window.setTimeout(() => close("timeout"), opts.timeoutMs);
			resolve({ url: handOverUrl(port, token), port, done, close: () => close("closed") });
		});
	});
}
