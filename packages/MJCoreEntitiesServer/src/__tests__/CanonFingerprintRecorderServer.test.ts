/**
 * D55 tests for `CanonFingerprintRecorderServer`:
 * - Finding 76: each recording runs on its own independent instance of the evaluation's provider
 *   (or the server's), never on the instance it was called from, so its transactional write never
 *   joins or rolls back with another unit of work; the instance is released afterwards; with no
 *   provider that can make one, nothing is written.
 * - Bounds concurrent fingerprint writes so cold-start graph evaluations do not exhaust the pool.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Metadata, ProviderBase, UserInfo } from '@memberjunction/core';
import { UserCache } from '@memberjunction/generic-database-provider';

const { serverRecords, requestRecords, concurrencyState } = vi.hoisted(() => ({
    serverRecords: [] as Array<{ EntityName: string; RecordID: string }>,
    requestRecords: [] as Array<{ EntityName: string; RecordID: string }>,
    concurrencyState: { current: 0, peak: 0 },
}));

vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return { ...actual, RegisterClass: () => <T>(target: T) => target };
});

vi.mock('../custom/MJQueryEntityServer.server', () => {
    class MockQueryServer {
        public IsSaved = true;
        public LatestResult = { Success: true, CompleteMessage: '' };
        public EntityName = 'MJ: Queries';
        public RecordID = '';
        public async RecordMissingApprovedFingerprintAsync(): Promise<boolean> {
            concurrencyState.current++;
            concurrencyState.peak = Math.max(concurrencyState.peak, concurrencyState.current);
            try {
                await new Promise((resolve) => setTimeout(resolve, 15));
                return true;
            } finally {
                concurrencyState.current--;
            }
        }
    }
    return { MJQueryEntityServer: MockQueryServer };
});

vi.mock('../custom/MJComponentEntityServer.server', () => ({ MJComponentEntityServer: class {} }));
vi.mock('../custom/MJUserViewEntityServer.server', () => ({ MJUserViewEntityServer: class {} }));
vi.mock('../custom/MJDashboardEntityServer.server', () => ({ MJDashboardEntityServer: class {} }));

import { CanonFingerprintRecorderServer } from '../custom/canon/CanonFingerprintRecorderServer';
import { MJQueryEntityServer } from '../custom/MJQueryEntityServer.server';

/** A provider that loads records into `sink` and counts transactions begun on it. */
interface FakeProvider {
    GetEntityObject: ProviderBase['GetEntityObject'];
    BeginTransaction: ReturnType<typeof vi.fn>;
    Instances: FakeProvider[];
    Released: boolean;
    CreateIndependentInstance?: () => Promise<FakeProvider>;
    ReleaseIndependentInstance: () => Promise<void>;
}

function makeProvider(sink: Array<{ EntityName: string; RecordID: string }>, opts: { independent?: boolean } = {}): FakeProvider {
    const provider: FakeProvider = {
        GetEntityObject: (async <T>(entityName: string, key: { GetValueByIndex(i: number): string }) => {
            const recordId = typeof key.GetValueByIndex === 'function' ? key.GetValueByIndex(0) : '';
            sink.push({ EntityName: entityName, RecordID: recordId });
            return Reflect.construct(MJQueryEntityServer, []) as T;
        }) as ProviderBase['GetEntityObject'],
        BeginTransaction: vi.fn(),
        Instances: [],
        Released: false,
        ReleaseIndependentInstance: async () => {
            provider.Released = true;
        },
    };
    if (opts.independent !== false) {
        provider.CreateIndependentInstance = async () => {
            const child = makeProvider(sink, { independent: false });
            provider.Instances.push(child);
            return child;
        };
    }
    return provider;
}

function asMetadataProvider(provider: FakeProvider): ProviderBase {
    return provider as Partial<ProviderBase> as ProviderBase;
}

describe('CanonFingerprintRecorderServer (D55/1.1)', () => {
    const originalProvider = Metadata.Provider;
    const systemUser = new UserInfo(null, { ID: 'sys-0001', Name: 'System', Email: 'sys@example.com', Type: 'Owner' });

    beforeEach(() => {
        serverRecords.length = 0;
        requestRecords.length = 0;
        concurrencyState.current = 0;
        concurrencyState.peak = 0;
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(systemUser);
    });

    afterEach(() => {
        Metadata.Provider = originalProvider;
        vi.restoreAllMocks();
    });

    it('records on its own independent instance of the evaluation\'s provider, never on that provider, and releases it (Finding 76)', async () => {
        const serverProvider = makeProvider(serverRecords);
        Metadata.Provider = asMetadataProvider(serverProvider);
        const requestProvider = makeProvider(requestRecords);
        const recorder = new CanonFingerprintRecorderServer();

        const written = await recorder.RecordMissingFingerprint({
            EntityName: 'MJ: Queries',
            RecordID: '11111111-1111-4111-8111-111111111111',
            Provider: asMetadataProvider(requestProvider),
        });

        expect(written).toBe(true);
        // Loaded through a fresh instance of the evaluation's provider (same database), not through either shared one.
        expect(requestProvider.Instances).toHaveLength(1);
        expect(requestRecords).toHaveLength(1);
        expect(requestProvider.BeginTransaction).not.toHaveBeenCalled();
        expect(serverProvider.Instances).toHaveLength(0);
        expect(serverProvider.BeginTransaction).not.toHaveBeenCalled();
        expect(requestProvider.Instances[0].Released).toBe(true);
        expect(requestProvider.Released).toBe(false);
    });

    it('uses an independent instance of the server provider when the evaluation\'s provider cannot make one', async () => {
        const serverProvider = makeProvider(serverRecords);
        Metadata.Provider = asMetadataProvider(serverProvider);
        const requestProvider = makeProvider(requestRecords, { independent: false });
        const recorder = new CanonFingerprintRecorderServer();

        expect(await recorder.RecordMissingFingerprint({
            EntityName: 'MJ: Queries',
            RecordID: '11111111-1111-4111-8111-111111111112',
            Provider: asMetadataProvider(requestProvider),
        })).toBe(true);
        expect(serverProvider.Instances).toHaveLength(1);
        expect(serverProvider.Instances[0].Released).toBe(true);
        expect(requestRecords).toHaveLength(0);
    });

    it('records nothing when no provider can make an independent instance (never falls back to a shared one)', async () => {
        Metadata.Provider = asMetadataProvider(makeProvider(serverRecords, { independent: false }));
        const recorder = new CanonFingerprintRecorderServer();
        expect(await recorder.RecordMissingFingerprint({
            EntityName: 'MJ: Queries',
            RecordID: '11111111-1111-4111-8111-111111111113',
            Provider: asMetadataProvider(makeProvider(requestRecords, { independent: false })),
        })).toBe(false);
        expect(serverRecords).toHaveLength(0);
        expect(requestRecords).toHaveLength(0);
    });

    it('bounds concurrent fingerprint writes to a small batch size', async () => {
        Metadata.Provider = asMetadataProvider(makeProvider(serverRecords));
        const recorder = new CanonFingerprintRecorderServer();

        const requests = Array.from({ length: 10 }, (_, idx) =>
            recorder.RecordMissingFingerprint({
                EntityName: 'MJ: Queries',
                RecordID: `11111111-1111-4111-8111-11111111110${idx}`,
            }),
        );
        const results = await Promise.all(requests);

        expect(results.every(Boolean)).toBe(true);
        expect(serverRecords).toHaveLength(10);
        expect(concurrencyState.peak).toBeGreaterThan(1);
        expect(concurrencyState.peak).toBeLessThanOrEqual(4);
    });
});
