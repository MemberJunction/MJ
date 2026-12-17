/**
 * Finding 78: the run gate's wait for the D55 recording never includes time queued behind background
 * recordings. The gate's recording is foreground: it takes no write slot, and a background recording of
 * the same item that is still queued is started at once. The cap on concurrent writes still applies to
 * background recordings.
 *
 * Runs the real `CanonFingerprintRecording`, the real `CanonFingerprintRecorderServer` and the real
 * `GetQueryApprovalStateAsync`; only the query entity and the database are stand-ins.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Metadata, UserInfo, type ProviderBase, type RunViewParams } from '@memberjunction/core';
import {
    CanonFingerprintRecording,
    ComputeQueryFingerprintAsync,
    GetQueryApprovalStateAsync,
    MarkFingerprintRecordedAfterApproval,
    type CanonMemberEvaluation,
    type QueryDefinitionRows,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';

const { store, held } = vi.hoisted(() => ({
    /** Stored ApprovedFingerprint by query ID. */
    store: new Map<string, string>(),
    /** Background recordings for these IDs hang until `held.release()`. */
    held: { ids: new Set<string>(), release: (): void => undefined, promise: Promise.resolve() },
}));

vi.mock('../custom/MJQueryEntityServer.server', () => {
    class MockQueryServer {
        public ID = '';
        public IsSaved = true;
        public LatestResult = { Success: true, CompleteMessage: '' };
        public FingerprintToRecord = '';
        public async RecordMissingApprovedFingerprintAsync(): Promise<boolean> {
            if (held.ids.has(this.ID)) {
                await held.promise;
            }
            store.set(this.ID, this.FingerprintToRecord);
            return true;
        }
    }
    return { MJQueryEntityServer: MockQueryServer };
});
vi.mock('../custom/MJComponentEntityServer.server', () => ({ MJComponentEntityServer: class {} }));
vi.mock('../custom/MJUserViewEntityServer.server', () => ({ MJUserViewEntityServer: class {} }));
vi.mock('../custom/MJDashboardEntityServer.server', () => ({ MJDashboardEntityServer: class {} }));

import '../custom/canon/CanonFingerprintRecorderServer';
import { MJQueryEntityServer } from '../custom/MJQueryEntityServer.server';

const DEFINITION = { SQL: 'SELECT 1 AS Answer', UsesTemplate: false, ExternalDataSourceID: null };
const ROWS: QueryDefinitionRows = { SQLs: [], Parameters: [] };
const TARGET = '99999999-9999-4999-8999-999999999999';
const NOT_RECORDED: CanonMemberEvaluation = { State: 'Approved', IsFingerprinted: true, FingerprintNotRecorded: true };

let recordedFingerprint = '';

/** A database provider whose independent instances load mock query rows that record `recordedFingerprint`. */
function serverProvider(): ProviderBase {
    const instance = {
        GetEntityObject: async <T,>(_entityName: string, key: { GetValueByIndex(i: number): string }): Promise<T> => {
            const row = Reflect.construct(MJQueryEntityServer, []) as MJQueryEntityServer & { ID: string; FingerprintToRecord: string };
            row.ID = key.GetValueByIndex(0);
            row.FingerprintToRecord = recordedFingerprint;
            return row as T;
        },
        ReleaseIndependentInstance: async (): Promise<void> => undefined,
    };
    const provider = { CreateIndependentInstance: async () => instance };
    return provider as Partial<ProviderBase> as ProviderBase;
}

/** The caller's provider: re-reads the stored approval of a query from `store`. */
function callerProvider(): ProviderBase {
    const provider = {
        RunView: async <T,>(params: RunViewParams) => {
            const id = /ID='([^']+)'/.exec(params.ExtraFilter ?? '')?.[1] ?? '';
            return { Success: true, Results: [{ Status: 'Approved', ApprovedFingerprint: store.get(id) ?? null }] as T[], ErrorMessage: '' };
        },
    };
    return provider as Partial<ProviderBase> as ProviderBase;
}

/** Fills the background queue: four writes that hang (holding every slot) and four more queued behind them. */
function fillBackgroundQueue(): void {
    for (let i = 0; i < 8; i++) {
        const id = `11111111-1111-4111-8111-00000000000${i}`;
        held.ids.add(id);
        CanonFingerprintRecording.Instance.RequestIfNeeded(NOT_RECORDED, 'MJ: Queries', id);
    }
}

describe('Finding 78: the run gate never waits behind background recordings', () => {
    const originalProvider = Metadata.Provider;
    const systemUser = new UserInfo(null, { ID: 'sys-0078', Name: 'System', Email: 'sys@example.com', Type: 'Owner' });

    beforeEach(async () => {
        store.clear();
        held.ids.clear();
        held.promise = new Promise<void>((resolve) => { held.release = resolve; });
        recordedFingerprint = MarkFingerprintRecordedAfterApproval(await ComputeQueryFingerprintAsync(DEFINITION, ROWS));
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(systemUser);
        Metadata.Provider = serverProvider();
        CanonFingerprintRecording.Instance.Reset();
    });

    afterEach(async () => {
        held.release();
        await CanonFingerprintRecording.Instance.WhenIdle();
        Metadata.Provider = originalProvider;
        vi.restoreAllMocks();
    });

    const gate = () => GetQueryApprovalStateAsync(
        { ...DEFINITION, ID: TARGET, Status: 'Approved', ApprovedFingerprint: null },
        ROWS,
        { Provider: callerProvider(), RecordMissingFingerprint: true, RecordingWaitMs: 300 },
    );

    it('with every slot taken and more queued, the gate\'s own recording starts at once and the query is Current', async () => {
        fillBackgroundQueue();
        expect(await gate()).toBe('Current');
        // The background recordings are still held: the cap still applies to them.
        expect(store.size).toBe(1);
    });

    it('a background recording of the same query, still queued, is started at once when the gate waits for it', async () => {
        fillBackgroundQueue();
        // Queued behind the four held writes and the four waiting ones.
        CanonFingerprintRecording.Instance.RequestIfNeeded(NOT_RECORDED, 'MJ: Queries', TARGET);
        expect(await gate()).toBe('Current');
        expect(store.get(TARGET)).toBe(recordedFingerprint);
    });
});
