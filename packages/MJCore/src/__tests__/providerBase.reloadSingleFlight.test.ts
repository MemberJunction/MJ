import { describe, it, expect, vi, afterEach } from 'vitest';
import { ProviderConfigDataBase, AllMetadata } from '../generic/interfaces';
import { TestMetadataProvider } from './mocks/TestMetadataProvider';

function deferred<T = void>(): { promise: Promise<T>; resolve: (value: T) => void } {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>(r => { resolve = r; });
    return { promise, resolve };
}

describe('ProviderBase reloadStaleCachedMetadata single-flight serialization', () => {
    const testConfig = new ProviderConfigDataBase({}, '__mj', [], [], true);

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('serializes backgroundValidateAndRefresh full reload with concurrent Refresh()', async () => {
        const provider = new TestMetadataProvider();
        await provider.Config(testConfig);

        const firstFetchStarted = deferred();
        const releaseFirstFetch = deferred();
        let activeFetches = 0;
        let maxConcurrentFetches = 0;
        let callIndex = 0;

        const baseGetAllMetadata = TestMetadataProvider.prototype.GetAllMetadata;
        vi.spyOn(provider, 'GetAllMetadata').mockImplementation(async function (this: TestMetadataProvider, ...args) {
            const myCall = ++callIndex;
            activeFetches++;
            maxConcurrentFetches = Math.max(maxConcurrentFetches, activeFetches);
            try {
                const res = await baseGetAllMetadata.apply(this, args);
                const tagged = {
                    ...res,
                    AllEntities: [...res.AllEntities],
                    __version: myCall,
                } as AllMetadata & { __version: number };
                if (myCall === 1) {
                    firstFetchStarted.resolve();
                    await releaseFirstFetch.promise;
                }
                return tagged;
            } finally {
                activeFetches--;
            }
        });

        vi.spyOn(provider as never, 'RefreshRemoteMetadataTimestamps' as never).mockResolvedValue(true as never);
        vi.spyOn(provider, 'LocalMetadataObsolete').mockReturnValue(true);
        vi.spyOn(provider, 'MetadataRefreshScope').mockReturnValue({ Kind: 'full', Reason: 'Entities changed' });
        (provider as unknown as { _lastRefreshCheckAt: number })._lastRefreshCheckAt = 0;

        const bgPromise = provider.backgroundValidateAndRefresh();
        await firstFetchStarted.promise;

        // While background full reload is in flight, an explicit Refresh() must wait on the
        // single-flight lock rather than running GetAllMetadata concurrently.
        const refreshPromise = provider.Refresh();
        await new Promise(resolve => setTimeout(resolve, 10));

        try {
            expect(maxConcurrentFetches).toBe(1);
        } finally {
            releaseFirstFetch.resolve();
            await Promise.all([bgPromise, refreshPromise]);
        }

        expect(maxConcurrentFetches).toBe(1);
        const adopted = (provider as unknown as { _localMetadata: AllMetadata & { __version?: number } })._localMetadata;
        expect(adopted.__version).toBe(callIndex);
    });

    it('serializes preValidateAndRefresh full reload when ReloadMetadata is already in flight', async () => {
        const provider = new TestMetadataProvider();
        await provider.Config(testConfig);
        // Clear the cold-boot skip and throttle so preValidateAndRefresh runs a check.
        (provider as unknown as { _configLoadedFromServer: boolean })._configLoadedFromServer = false;
        (provider as unknown as { _lastRefreshCheckAt: number })._lastRefreshCheckAt = 0;

        const firstFetchStarted = deferred();
        const releaseFirstFetch = deferred();
        let activeFetches = 0;
        let maxConcurrentFetches = 0;
        let callIndex = 0;

        const baseGetAllMetadata = TestMetadataProvider.prototype.GetAllMetadata;
        vi.spyOn(provider, 'GetAllMetadata').mockImplementation(async function (this: TestMetadataProvider, ...args) {
            const myCall = ++callIndex;
            activeFetches++;
            maxConcurrentFetches = Math.max(maxConcurrentFetches, activeFetches);
            try {
                const res = await baseGetAllMetadata.apply(this, args);
                if (myCall === 1) {
                    firstFetchStarted.resolve();
                    await releaseFirstFetch.promise;
                }
                return res;
            } finally {
                activeFetches--;
            }
        });

        vi.spyOn(provider as never, 'RefreshRemoteMetadataTimestamps' as never).mockResolvedValue(true as never);
        vi.spyOn(provider, 'LocalMetadataObsolete').mockReturnValue(true);
        vi.spyOn(provider, 'MetadataRefreshScope').mockReturnValue({ Kind: 'full', Reason: 'Entities changed' });

        const refreshPromise = provider.Refresh();
        await firstFetchStarted.promise;

        const preValidatePromise = provider.preValidateAndRefresh();
        await new Promise(resolve => setTimeout(resolve, 10));

        try {
            expect(maxConcurrentFetches).toBe(1);
        } finally {
            releaseFirstFetch.resolve();
            await Promise.all([refreshPromise, preValidatePromise]);
        }

        expect(maxConcurrentFetches).toBe(1);
    });

    it('does not claim the cold-boot preValidate skip after backgroundValidateAndRefresh full reload', async () => {
        const provider = new TestMetadataProvider();
        vi.spyOn(provider as never, 'RefreshRemoteMetadataTimestamps' as never).mockResolvedValue(true as never);
        vi.spyOn(provider, 'LocalMetadataObsolete').mockReturnValue(true);

        await provider.backgroundValidateAndRefresh();

        const checkSpy = vi.spyOn(provider, 'CheckToSeeIfRefreshNeeded');
        await provider.preValidateAndRefresh();

        expect(checkSpy).toHaveBeenCalledTimes(1);
    });
});
