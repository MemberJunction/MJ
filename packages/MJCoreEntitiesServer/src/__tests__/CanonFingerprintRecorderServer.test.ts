/**
 * D55/1.1 non-blocking tests for `CanonFingerprintRecorderServer`:
 * - Executes writes on the server's own provider (`Metadata.Provider`) rather than the caller's
 *   request provider so fingerprint recording never joins or rolls back with a reader's transaction.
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

function makeProvider(sink: Array<{ EntityName: string; RecordID: string }>): ProviderBase {
    const provider: Pick<ProviderBase, 'GetEntityObject'> = {
        GetEntityObject: async <T>(entityName: string, key: { GetValueByIndex(i: number): string }) => {
            const recordId = typeof key.GetValueByIndex === 'function' ? key.GetValueByIndex(0) : '';
            sink.push({ EntityName: entityName, RecordID: recordId });
            const instance = Reflect.construct(MJQueryEntityServer, []) as T;
            return instance;
        },
    };
    return provider as ProviderBase;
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

    it('uses the server Metadata.Provider instead of the evaluation request provider', async () => {
        Metadata.Provider = makeProvider(serverRecords);
        const requestProvider = makeProvider(requestRecords);
        const recorder = new CanonFingerprintRecorderServer();

        const written = await recorder.RecordMissingFingerprint({
            EntityName: 'MJ: Queries',
            RecordID: '11111111-1111-4111-8111-111111111111',
            Provider: requestProvider,
        });

        expect(written).toBe(true);
        expect(serverRecords).toHaveLength(1);
        expect(requestRecords).toHaveLength(0);
    });

    it('bounds concurrent fingerprint writes to a small batch size', async () => {
        Metadata.Provider = makeProvider(serverRecords);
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
