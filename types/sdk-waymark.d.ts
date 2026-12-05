/**
 * The SDK's Waymark subpath (@onlyworlds/sdk/waymark) for TypeScript's "node" module resolution, which does not read
 * a package's exports map. esbuild reads the map itself and never this file; the declarations are the SDK's own.
 */
declare module '@onlyworlds/sdk/waymark' {
	export * from '@onlyworlds/sdk/dist/waymark';
}
