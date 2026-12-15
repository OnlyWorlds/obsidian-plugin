/**
 * Obsidian runs in a window, and the plugin calls `window.setTimeout` and `window.clearTimeout` (the main window's timers:
 * not `activeWindow`, whose timers die with a popout that closes). Node has no `window`: `npm test` loads this first
 * (`node --import`) so those calls find the process's own timers. A single compiled test run by hand needs the same flag:
 * `node --import ./test-dist/test/support/window-shim.js --test test-dist/test/NAME.test.js`.
 */
const g = globalThis as unknown as { window?: unknown };
if (g.window === undefined) g.window = globalThis;

export {};
