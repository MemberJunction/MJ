/**
 * Pure L0 process-wide global object store helper.
 *
 * Uses `globalThis` by default (which is identical to `window` in browsers and `global` in Node,
 * matching `@memberjunction/global`'s `GetGlobalObjectStore()`), while allowing an optional host
 * provider override when embedded in a custom sandbox or runtime.
 */

export type ArtifactsGlobalStore = Record<string, unknown>;

let customStoreProvider: (() => ArtifactsGlobalStore | null) | null = null;

/**
 * Registers an optional host provider for the shared global object store (pass `null` to restore
 * the default `globalThis` backing store).
 */
export function RegisterArtifactsGlobalStoreProvider(
    provider: (() => ArtifactsGlobalStore | null) | null
): void {
    customStoreProvider = provider;
}

/**
 * Returns the process-wide global object store shared across module instances.
 */
export function GetArtifactsGlobalStore(): ArtifactsGlobalStore {
    if (customStoreProvider) {
        const provided = customStoreProvider();
        if (provided) {
            return provided;
        }
    }
    return globalThis as unknown as ArtifactsGlobalStore;
}
