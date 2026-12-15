/**
 * Obsidian runs in a window, and the plugin calls `window.setTimeout` and `window.clearTimeout` (a popout window has its own timers).
 * Node has no `window`: `npm test` loads this first (`node --import`) so those calls find the process's own timers.
 */
const g = globalThis as unknown as { window?: unknown };
if (g.window === undefined) g.window = globalThis;

export {};
