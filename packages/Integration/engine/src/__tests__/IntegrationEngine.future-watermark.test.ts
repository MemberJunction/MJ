import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { UserInfo } from '@memberjunction/core';
import type {
    MJCompanyIntegrationEntity,
    MJIntegrationEntity,
} from '@memberjunction/core-entities';
import type {
    ICompanyIntegrationEntityMap,
    ICompanyIntegrationFieldMap,
} from '../entity-types.js';
import type {
    BaseIntegrationConnector,
    FetchContext,
    FetchBatchResult,
    ConnectionTestResult,
    ExternalObjectSchema,
    ExternalFieldSchema,
} from '../BaseIntegrationConnector.js';
import type { ExternalRecord, WatermarkType } from '../types.js';
import {
    IntegrationEngine,
    ClampFutureWatermark,
    DEFAULT_FUTURE_WATERMARK_TOLERANCE_MS,
} from '../IntegrationEngine.js';
import { ConnectorFactory } from '../ConnectorFactory.js';
import { WatermarkService } from '../WatermarkService.js';
import { SyncLogger } from '../SyncLogger.js';

let mockRunViewsFn: ReturnType<typeof vi.fn>;
let mockRunViewFn: ReturnType<typeof vi.fn>;
let mockEntityInstances: Map<string, ReturnType<typeof createMockEntity>>;

const fanOutToRunView = async (params: Array<Record<string, unknown>>, contextUser?: unknown) =>
    Promise.all(params.map(p => mockRunViewFn(p, contextUser)));

function createMockEntity(overrides: Record<string, unknown> = {}) {
    const data: Record<string, unknown> = { ...overrides };
    return {
        NewRecord: vi.fn(),
        Save: vi.fn().mockResolvedValue(true),
        get LatestResult() { return { CompleteMessage: '' }; },
        Delete: vi.fn().mockResolvedValue(true),
        InnerLoad: vi.fn().mockResolvedValue(true),
        Get: vi.fn((field: string) => data[field]),
        Set: vi.fn((field: string, value: unknown) => { data[field] = value; }),
        get ID() { return data['ID'] ?? 'generated-id'; },
        set ID(v: string) { data['ID'] = v; },
        get PrimaryKey() {
            return { KeyValuePairs: [{ FieldName: 'ID', Value: data['ID'] ?? 'generated-id' }] };
        },
        set CompanyIntegrationID(v: string) { data['CompanyIntegrationID'] = v; },
        set RunByUserID(v: string) { data['RunByUserID'] = v; },
        set StartedAt(v: Date) { data['StartedAt'] = v; },
        set EndedAt(v: Date | undefined) { data['EndedAt'] = v; },
        set Status(v: string) { data['Status'] = v; },
        set TotalRecords(v: number) { data['TotalRecords'] = v; },
        set ConfigData(v: string) { data['ConfigData'] = v; },
        set ErrorLog(v: string | undefined) { data['ErrorLog'] = v; },
        set CompanyIntegrationRunID(v: string) { data['CompanyIntegrationRunID'] = v; },
        set EntityID(v: string) { data['EntityID'] = v; },
        set RecordID(v: string) { data['RecordID'] = v; },
        set Action(v: string) { data['Action'] = v; },
        set IsSuccess(v: boolean) { data['IsSuccess'] = v; },
        set ExternalSystemRecordID(v: string) { data['ExternalSystemRecordID'] = v; },
        set EntityRecordID(v: string) { data['EntityRecordID'] = v; },
        _data: data,
    };
}

vi.mock('@memberjunction/core', async () => {
    const actual = await vi.importActual<typeof import('@memberjunction/core')>('@memberjunction/core');
    const { createOwnershipProviderSurface } = await vi.importActual<
        typeof import('./helpers/ownershipProviderSurface.js')
    >('./helpers/ownershipProviderSurface.js');
    return {
        ...actual,
        RunView: class MockRunView {
            RunViews(...args: unknown[]) { return mockRunViewsFn(...args); }
            RunView(...args: unknown[]) { return mockRunViewFn(...args); }
        },
        Metadata: (() => {
            class MockMetadata {
                static Provider: {
                    BeginTransaction: ReturnType<typeof vi.fn>;
                    CommitTransaction: ReturnType<typeof vi.fn>;
                    RollbackTransaction: ReturnType<typeof vi.fn>;
                    Entities: { Name: string; FirstPrimaryKey: { Name: string } }[];
                    EntityByName: (name: string) => { Name: string; FirstPrimaryKey: { Name: string } } | undefined;
                    GetEntityObject: (...args: unknown[]) => Promise<unknown>;
                };
                get Entities() {
                    return [{ Name: 'Contacts', FirstPrimaryKey: { Name: 'ID' } }];
                }
                EntityByName(name: string) {
                    return this.Entities.find(e => e.Name === name);
                }
                async GetEntityObject(entityName: string) {
                    const entity = createMockEntity({ ID: `new-${entityName}-id`, __entityName: entityName });
                    mockEntityInstances.set(entityName, entity);
                    return entity;
                }
            }
            MockMetadata.Provider = {
                ...createOwnershipProviderSurface(),
                BeginTransaction: vi.fn().mockResolvedValue(undefined),
                CommitTransaction: vi.fn().mockResolvedValue(undefined),
                RollbackTransaction: vi.fn().mockResolvedValue(undefined),
                Entities: [{ Name: 'Contacts', FirstPrimaryKey: { Name: 'ID' } }],
                EntityByName(name: string) {
                    return this.Entities.find(e => e.Name === name);
                },
                GetEntityObject(...args: unknown[]) {
                    return MockMetadata.prototype.GetEntityObject.apply(new MockMetadata(), args as [string]);
                },
            };
            return MockMetadata;
        })(),
        CompositeKey: class MockCompositeKey {
            KeyValuePairs: Array<{ FieldName: string; Value: string }> = [];
        },
    };
});

vi.mock('@memberjunction/global', async () => {
    const actual = await vi.importActual<typeof import('@memberjunction/global')>('@memberjunction/global');
    return {
        ...actual,
        MJGlobal: {
            Instance: {
                ClassFactory: {
                    GetRegistration: vi.fn().mockReturnValue({}),
                    CreateInstance: vi.fn(),
                },
            },
        },
    };
});

const contextUser = { ID: 'user-1' } as UserInfo;

function createConnector(
    fetch: (ctx: FetchContext) => Promise<FetchBatchResult>,
    opts: { monotonic?: boolean } = {},
): BaseIntegrationConnector {
    return {
        TestConnection: vi.fn<[MJCompanyIntegrationEntity, UserInfo], Promise<ConnectionTestResult>>().mockResolvedValue({
            Success: true, Message: 'OK',
        }),
        DiscoverObjects: vi.fn<[MJCompanyIntegrationEntity, UserInfo], Promise<ExternalObjectSchema[]>>().mockResolvedValue([]),
        DiscoverFields: vi.fn<[MJCompanyIntegrationEntity, string, UserInfo], Promise<ExternalFieldSchema[]>>().mockResolvedValue([]),
        FetchChanges: vi.fn<[FetchContext], Promise<FetchBatchResult>>().mockImplementation(fetch),
        GetDefaultFieldMappings: vi.fn().mockReturnValue([]),
        RateLimitPolicy: null,
        ExtractRetryAfterMs: vi.fn().mockReturnValue(undefined),
        PostProcessRecord: (r: ExternalRecord) => r,
        StableOrderingKey: () => null,
        MaxConcurrencyHint: null,
        FetchChangesTimeoutMs: null,
        MonotonicWatermark: opts.monotonic ?? false,
        WatermarkLookbackSeconds: 0,
    } as unknown as BaseIntegrationConnector;
}

function createMockCompanyIntegration(configuration: string = '{}'): MJCompanyIntegrationEntity {
    return {
        Get: vi.fn((field: string) => {
            if (field === 'ID') return 'ci-1';
            if (field === 'Configuration') return configuration;
            return null;
        }),
        ID: 'ci-1',
        IntegrationID: 'int-1',
        Configuration: configuration,
    } as unknown as MJCompanyIntegrationEntity;
}

function entityMapRow(id: string, entity: string, externalObjectName: string): ICompanyIntegrationEntityMap {
    return {
        Get: vi.fn((f: string) => f === 'ID' ? id : null),
        ID: id,
        CompanyIntegrationID: 'ci-1',
        EntityID: `entity-${id}`,
        ConflictResolution: 'SourceWins',
        DeleteBehavior: 'SoftDelete',
        Entity: entity,
        ExternalObjectName: externalObjectName,
        SyncEnabled: true,
        Status: 'Active',
        SyncDirection: 'Pull',
    } as unknown as ICompanyIntegrationEntityMap;
}

function wireConfigMocks(
    companyIntegration: MJCompanyIntegrationEntity,
    integration: MJIntegrationEntity,
    entityMaps: ICompanyIntegrationEntityMap[] = [entityMapRow('em-1', 'Contacts', 'CourseParticipant')],
): void {
    mockRunViewsFn.mockResolvedValueOnce([
        { Success: true, Results: [companyIntegration] },
        { Success: true, Results: entityMaps },
        { Success: true, Results: [integration] },
        { Success: true, Results: [{ DriverClass: 'TestConnector' }] },
    ]);

    mockRunViewFn.mockImplementation(async (params: Record<string, unknown>) => {
        const entityName = params['EntityName'] as string;
        if (entityName === 'MJ: Company Integration Field Maps') {
            return {
                Success: true,
                Results: [{
                    SourceFieldName: 'Name',
                    DestinationFieldName: 'Name',
                    TransformPipeline: null,
                    IsKeyField: true,
                    Status: 'Active',
                    Priority: 0,
                } as unknown as ICompanyIntegrationFieldMap],
            };
        }
        return { Success: true, Results: [] };
    });
}

describe('ClampFutureWatermark', () => {
    const ceilingMs = Date.parse('2026-12-11T00:05:14.000Z');

    it('clamps a future offset timestamp while preserving its offset', () => {
        const r = ClampFutureWatermark('2026-12-10T23:09:17-06:00', ceilingMs);
        expect(r.Clamped).toBe(true);
        expect(r.Value).toBe('2026-12-10T18:05:14-06:00');
        expect(r.LeadMs).toBe(Date.parse('2026-12-10T23:09:17-06:00') - ceilingMs);
    });

    it('clamps a future positive-offset timestamp while preserving its offset', () => {
        const r = ClampFutureWatermark('2026-12-11T10:35:14+05:30', ceilingMs);
        expect(r.Clamped).toBe(true);
        expect(r.Value).toBe('2026-12-11T05:35:14+05:30');
    });

    it('clamps a future UTC timestamp to the ceiling ISO string', () => {
        const r = ClampFutureWatermark('2026-12-11T05:09:17.000Z', ceilingMs);
        expect(r.Clamped).toBe(true);
        expect(r.Value).toBe('2026-12-11T00:05:14.000Z');
    });

    it('clamps a future zoneless ISO timestamp (treated as UTC)', () => {
        const r = ClampFutureWatermark('2026-12-11T06:00:00', ceilingMs);
        expect(r.Clamped).toBe(true);
        expect(r.Value).toBe('2026-12-11T00:05:14.000Z');
    });

    it('leaves timestamps within tolerance or in the past untouched', () => {
        const withinTolerance = new Date(ceilingMs + DEFAULT_FUTURE_WATERMARK_TOLERANCE_MS - 1000).toISOString();
        expect(ClampFutureWatermark(withinTolerance, ceilingMs)).toEqual({
            Value: withinTolerance,
            Clamped: false,
            LeadMs: 0,
        });

        const past = '2026-12-10T16:37:09-06:00';
        expect(ClampFutureWatermark(past, ceilingMs)).toEqual({
            Value: past,
            Clamped: false,
            LeadMs: 0,
        });
    });

    it('leaves non-timestamp and date-only watermarks untouched', () => {
        for (const raw of ['not-a-date', 'cursor-123', '2026-12-20', '9999999999']) {
            expect(ClampFutureWatermark(raw, ceilingMs)).toEqual({
                Value: raw,
                Clamped: false,
                LeadMs: 0,
            });
        }
    });

    it('rejects long whitespace-padded invalid values in linear time (no ReDoS)', () => {
        const malicious = `2026-12-10T23:09:17${'\t'.repeat(50_000)}!`;
        const start = performance.now();
        const r = ClampFutureWatermark(malicious, ceilingMs);
        const elapsedMs = performance.now() - start;
        expect(r).toEqual({ Value: malicious, Clamped: false, LeadMs: 0 });
        expect(elapsedMs).toBeLessThan(100);
    });

    it('returns unchanged when ceilingMs, toleranceMs, or referenceNowMs is non-finite', () => {
        const future = '2026-12-11T05:09:17.000Z';
        const past = '2026-12-10T00:00:00.000Z';
        expect(ClampFutureWatermark(future, Number.NaN)).toEqual({ Value: future, Clamped: false, LeadMs: 0 });
        expect(ClampFutureWatermark(past, ceilingMs, Number.NaN)).toEqual({ Value: past, Clamped: false, LeadMs: 0 });
        expect(ClampFutureWatermark(future, ceilingMs, DEFAULT_FUTURE_WATERMARK_TOLERANCE_MS, Number.NaN)).toEqual({
            Value: future,
            Clamped: false,
            LeadMs: 0,
        });
    });

    it('detects future lead against referenceNowMs while clamping back to ceilingMs', () => {
        const mapStartMs = Date.parse('2026-12-11T00:05:00.000Z');
        const thirtyMinutesLaterMs = Date.parse('2026-12-11T00:35:00.000Z');

        // Legitimate record written 30 minutes into a long sync is NOT in the future
        const liveRecord = '2026-12-11T00:35:00.000Z';
        expect(
            ClampFutureWatermark(liveRecord, mapStartMs, DEFAULT_FUTURE_WATERMARK_TOLERANCE_MS, thirtyMinutesLaterMs),
        ).toEqual({
            Value: liveRecord,
            Clamped: false,
            LeadMs: 0,
        });

        // Genuinely future record (6h ahead of current wall clock) clamps back to mapStartMs
        const genuinelyFuture = '2026-12-11T06:35:00.000Z';
        const clamped = ClampFutureWatermark(
            genuinelyFuture,
            mapStartMs,
            DEFAULT_FUTURE_WATERMARK_TOLERANCE_MS,
            thirtyMinutesLaterMs,
        );
        expect(clamped).toEqual({
            Value: '2026-12-11T00:05:00.000Z',
            Clamped: true,
            LeadMs: 6 * 3600 * 1000,
        });
    });
});

describe('IntegrationEngine future pull-watermark clamp', () => {
    let engine: IntegrationEngine;
    let watermarkUpdate: ReturnType<typeof vi.spyOn>;
    let capturedWarnings: Array<{ stage: string; code: string; message: string; data?: Record<string, unknown> }>;

    beforeEach(() => {
        vi.clearAllMocks();
        mockRunViewFn = vi.fn().mockResolvedValue({ Success: true, Results: [] });
        mockRunViewsFn = vi.fn().mockImplementation(fanOutToRunView);
        mockEntityInstances = new Map();
        capturedWarnings = [];

        engine = new IntegrationEngine();
        vi.spyOn(WatermarkService.prototype, 'Load').mockResolvedValue(null);
        watermarkUpdate = vi.spyOn(WatermarkService.prototype, 'Update').mockResolvedValue(undefined);
        vi.spyOn(WatermarkService.prototype, 'UpdateProgress').mockResolvedValue(undefined);
        vi.spyOn(WatermarkService.prototype, 'SaveKeysetPosition').mockResolvedValue(undefined);
        vi.spyOn(WatermarkService.prototype, 'ClearKeysetPosition').mockResolvedValue(undefined);

        const origWarning = SyncLogger.prototype.Warning;
        vi.spyOn(SyncLogger.prototype, 'Warning').mockImplementation(function (
            this: SyncLogger,
            stage: string,
            code: string,
            message: string,
            data?: Record<string, unknown>,
        ) {
            capturedWarnings.push({ stage, code, message, data });
            return origWarning.call(this, stage, code, message, data);
        });
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    async function runSync(
        fetch: (ctx: FetchContext) => Promise<FetchBatchResult>,
        opts: {
            fullSync?: boolean;
            monotonic?: boolean;
            configuration?: Record<string, unknown>;
            savedWatermark?: { type: WatermarkType; value: string };
        } = {},
    ) {
        if (opts.savedWatermark) {
            vi.spyOn(WatermarkService.prototype, 'Load').mockResolvedValue({
                WatermarkType: opts.savedWatermark.type,
                WatermarkValue: opts.savedWatermark.value,
            } as unknown as Awaited<ReturnType<WatermarkService['Load']>>);
        }
        const connector = createConnector(fetch, { monotonic: opts.monotonic });
        vi.spyOn(ConnectorFactory, 'Resolve').mockReturnValue(connector);
        wireConfigMocks(
            createMockCompanyIntegration(opts.configuration ? JSON.stringify(opts.configuration) : '{}'),
            { ID: 'int-1', Name: 'NetForum Enterprise' } as MJIntegrationEntity,
        );
        await engine.RunSync('ci-1', contextUser, 'Manual', undefined, undefined, { FullSync: opts.fullSync });
    }

    it('clamps a future offset NewWatermarkValue on incremental sync and emits WATERMARK_FUTURE_CLAMPED once', async () => {
        const nowMs = Date.now();
        const futureMs = nowMs + 5 * 3600 * 1000;
        // Format futureMs at -06:00
        const shifted = new Date(futureMs - 6 * 3600 * 1000);
        const futureOffset = `${shifted.toISOString().slice(0, 19)}-06:00`;
        const prior = new Date(nowMs - 24 * 3600 * 1000).toISOString();

        let page = 0;
        await runSync(
            async () => {
                page++;
                return {
                    Records: [{ ExternalID: `rec-${page}`, ObjectType: 'CourseParticipant', Fields: { Name: `R${page}` } }],
                    HasMore: page === 1,
                    NextPage: page === 1 ? 2 : undefined,
                    NewWatermarkValue: futureOffset,
                };
            },
            { savedWatermark: { type: 'Timestamp', value: prior } },
        );

        expect(watermarkUpdate).toHaveBeenCalledTimes(1);
        const saved = String(watermarkUpdate.mock.calls[0][1]);
        expect(saved).not.toBe(futureOffset);
        expect(saved).toMatch(/-06:00$/);
        expect(Date.parse(saved)).toBeLessThanOrEqual(Date.now());
        expect(Date.parse(saved)).toBeGreaterThanOrEqual(nowMs - 2000);

        const futureWarnings = capturedWarnings.filter(w => w.code === 'WATERMARK_FUTURE_CLAMPED');
        expect(futureWarnings).toHaveLength(1);
        expect(futureWarnings[0].data?.rawWatermark).toBe(futureOffset);
        expect(futureWarnings[0].data?.clampedWatermark).toBe(saved);
        expect(futureWarnings[0].data?.origin).toBe('source');
    }, 30000);

    it('does not let a future NewWatermarkValue push a full-sync watermark into the future', async () => {
        const nowMs = Date.now();
        const futureIso = new Date(nowMs + 6 * 3600 * 1000).toISOString();

        await runSync(
            async () => ({
                Records: [{ ExternalID: 'rec-1', ObjectType: 'CourseParticipant', Fields: { Name: 'R1' } }],
                HasMore: false,
                NewWatermarkValue: futureIso,
            }),
            { fullSync: true, monotonic: false },
        );

        expect(watermarkUpdate).toHaveBeenCalledTimes(1);
        const saved = String(watermarkUpdate.mock.calls[0][1]);
        expect(Date.parse(saved)).toBeLessThanOrEqual(Date.now() + 1000);
        expect(capturedWarnings.filter(w => w.code === 'WATERMARK_FUTURE_CLAMPED')).toHaveLength(1);
    }, 30000);

    it('self-heals an already-poisoned future saved watermark when a clean incremental returns no rows', async () => {
        const nowMs = Date.now();
        const poisonedFuture = new Date(nowMs + 5 * 3600 * 1000).toISOString();

        await runSync(
            async () => ({ Records: [], HasMore: false }),
            { savedWatermark: { type: 'Timestamp', value: poisonedFuture } },
        );

        expect(watermarkUpdate).toHaveBeenCalledTimes(1);
        const saved = String(watermarkUpdate.mock.calls[0][1]);
        expect(Date.parse(saved)).toBeLessThanOrEqual(Date.now());
        expect(Date.parse(saved)).toBeGreaterThanOrEqual(nowMs - 2000);
        const warnings = capturedWarnings.filter(w => w.code === 'WATERMARK_FUTURE_CLAMPED');
        expect(warnings).toHaveLength(1);
        expect(warnings[0].data?.origin).toBe('stored');
        expect(warnings[0].message).toContain('stored watermark');
        expect(warnings[0].message).toContain('full sync');
    }, 30000);

    it('leaves a small clock-skew lead inside the 5-minute tolerance unchanged with no warning', async () => {
        const nowMs = Date.now();
        const slightSkew = new Date(nowMs + 2 * 60 * 1000).toISOString();
        const prior = new Date(nowMs - 3600 * 1000).toISOString();

        await runSync(
            async () => ({
                Records: [{ ExternalID: 'rec-1', ObjectType: 'CourseParticipant', Fields: { Name: 'R1' } }],
                HasMore: false,
                NewWatermarkValue: slightSkew,
            }),
            { savedWatermark: { type: 'Timestamp', value: prior } },
        );

        expect(watermarkUpdate).toHaveBeenCalledTimes(1);
        expect(watermarkUpdate.mock.calls[0][1]).toBe(slightSkew);
        expect(capturedWarnings.filter(w => w.code === 'WATERMARK_FUTURE_CLAMPED')).toHaveLength(0);
    }, 30000);

    it('never clamps non-Timestamp watermarks (e.g. ChangeToken)', async () => {
        const futureLikeToken = '2099-01-01T00:00:00.000Z';

        await runSync(
            async () => ({
                Records: [{ ExternalID: 'rec-1', ObjectType: 'CourseParticipant', Fields: { Name: 'R1' } }],
                HasMore: false,
                NewWatermarkValue: futureLikeToken,
                NewWatermarkType: 'ChangeToken',
            }),
        );

        expect(watermarkUpdate).toHaveBeenCalledTimes(1);
        expect(watermarkUpdate.mock.calls[0][1]).toBe(futureLikeToken);
        expect(capturedWarnings.filter(w => w.code === 'WATERMARK_FUTURE_CLAMPED')).toHaveLength(0);
    }, 30000);

    it('clamps future per-batch watermark on early-exit save (maxBatchesPerMap reached)', async () => {
        const nowMs = Date.now();
        const futureIso = new Date(nowMs + 6 * 3600 * 1000).toISOString();
        const prior = new Date(nowMs - 3600 * 1000).toISOString();

        await runSync(
            async () => ({
                Records: [{ ExternalID: 'rec-1', ObjectType: 'CourseParticipant', Fields: { Name: 'R1' } }],
                HasMore: true,
                NextPage: 2,
                NewWatermarkValue: futureIso,
            }),
            {
                configuration: { maxBatchesPerMap: 1 },
                savedWatermark: { type: 'Timestamp', value: prior },
            },
        );

        expect(watermarkUpdate).toHaveBeenCalledTimes(1);
        const saved = String(watermarkUpdate.mock.calls[0][1]);
        expect(saved).not.toBe(futureIso);
        expect(Date.parse(saved)).toBeLessThanOrEqual(Date.now());
        expect(Date.parse(saved)).toBeGreaterThanOrEqual(nowMs - 2000);
        expect(capturedWarnings.filter(w => w.code === 'WATERMARK_FUTURE_CLAMPED')).toHaveLength(1);
    }, 30000);

    it('clamps future per-batch watermark before persisting the 25-batch mid-run durability floor', async () => {
        const nowMs = Date.now();
        const futureIso = new Date(nowMs + 6 * 3600 * 1000).toISOString();
        const prior = new Date(nowMs - 3600 * 1000).toISOString();

        let page = 0;
        await runSync(
            async () => {
                page++;
                return {
                    Records: [{ ExternalID: `rec-${page}`, ObjectType: 'CourseParticipant', Fields: { Name: `R${page}` } }],
                    HasMore: true,
                    NextPage: page + 1,
                    NewWatermarkValue: futureIso,
                };
            },
            {
                configuration: { maxBatchesPerMap: 25 },
                savedWatermark: { type: 'Timestamp', value: prior },
            },
        );

        // Both the batch-25 durability floor and the early-exit save must carry the clamped value
        expect(watermarkUpdate.mock.calls.length).toBeGreaterThanOrEqual(1);
        for (const call of watermarkUpdate.mock.calls) {
            const saved = String(call[1]);
            expect(saved).not.toBe(futureIso);
            expect(Date.parse(saved)).toBeLessThanOrEqual(Date.now());
            expect(Date.parse(saved)).toBeGreaterThanOrEqual(nowMs - 2000);
        }
        expect(capturedWarnings.filter(w => w.code === 'WATERMARK_FUTURE_CLAMPED')).toHaveLength(1);
    }, 30000);

    it('does not falsely clamp legitimate live timestamps during a long-running sync (>5 minutes)', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const startMs = Date.parse('2026-12-11T00:05:00.000Z');
        vi.setSystemTime(startMs);
        const prior = '2026-12-10T00:00:00.000Z';

        await runSync(
            async () => {
                // Simulate 30 minutes elapsing while this batch runs; a record is updated right now
                const thirtyMinLaterMs = startMs + 30 * 60 * 1000;
                vi.setSystemTime(thirtyMinLaterMs);
                return {
                    Records: [{ ExternalID: 'rec-1', ObjectType: 'CourseParticipant', Fields: { Name: 'R1' } }],
                    HasMore: false,
                    NewWatermarkValue: new Date(thirtyMinLaterMs).toISOString(),
                };
            },
            { savedWatermark: { type: 'Timestamp', value: prior } },
        );

        expect(watermarkUpdate).toHaveBeenCalledTimes(1);
        expect(watermarkUpdate.mock.calls[0][1]).toBe('2026-12-11T00:35:00.000Z');
        expect(capturedWarnings.filter(w => w.code === 'WATERMARK_FUTURE_CLAMPED')).toHaveLength(0);
    }, 30000);

    it('full sync saves mapSyncStartedAtMs (not end time) and parses zoneless values as UTC', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const startMs = Date.parse('2026-12-11T00:05:00.000Z');
        vi.setSystemTime(startMs);

        await runSync(
            async () => {
                vi.setSystemTime(startMs + 10 * 60 * 1000);
                // Zoneless timestamp 1 minute BEFORE startMs in UTC (would appear +5h59m in UTC-6 if parsed locally)
                return {
                    Records: [{ ExternalID: 'rec-1', ObjectType: 'CourseParticipant', Fields: { Name: 'R1' } }],
                    HasMore: false,
                    NewWatermarkValue: '2026-12-11T00:04:00',
                };
            },
            { fullSync: true, monotonic: false },
        );

        expect(watermarkUpdate).toHaveBeenCalledTimes(1);
        expect(watermarkUpdate.mock.calls[0][1]).toBe('2026-12-11T00:05:00.000Z');
    }, 30000);

    it('clean empty fetch with no watermark saves mapSyncStartedAtMs instead of end-of-map time', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const startMs = Date.parse('2026-12-11T00:05:00.000Z');
        vi.setSystemTime(startMs);

        await runSync(
            async () => {
                vi.setSystemTime(startMs + 10 * 60 * 1000);
                return { Records: [], HasMore: false };
            },
        );

        expect(watermarkUpdate).toHaveBeenCalledTimes(1);
        expect(watermarkUpdate.mock.calls[0][1]).toBe('2026-12-11T00:05:00.000Z');
    }, 30000);

    it('does not let an unparseable non-ISO string overwrite fullSyncWatermark lexicographically', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const startMs = Date.parse('2026-12-11T00:05:00.000Z');
        vi.setSystemTime(startMs);

        await runSync(
            async () => ({
                Records: [{ ExternalID: 'rec-1', ObjectType: 'CourseParticipant', Fields: { Name: 'R1' } }],
                HasMore: false,
                NewWatermarkValue: '{"cursor":1}',
            }),
            { fullSync: true, monotonic: false },
        );

        expect(watermarkUpdate).toHaveBeenCalledTimes(1);
        expect(watermarkUpdate.mock.calls[0][1]).toBe('2026-12-11T00:05:00.000Z');
    }, 30000);

    it('still clamps a genuinely future timestamp back to mapSyncStartedAtMs during a long-running sync', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const startMs = Date.parse('2026-12-11T00:05:00.000Z');
        vi.setSystemTime(startMs);
        const prior = '2026-12-10T00:00:00.000Z';

        await runSync(
            async () => {
                const thirtyMinLaterMs = startMs + 30 * 60 * 1000;
                vi.setSystemTime(thirtyMinLaterMs);
                // 6 hours ahead of current wall clock (not just ahead of startMs)
                const sixHoursAhead = new Date(thirtyMinLaterMs + 6 * 3600 * 1000).toISOString();
                return {
                    Records: [{ ExternalID: 'rec-1', ObjectType: 'CourseParticipant', Fields: { Name: 'R1' } }],
                    HasMore: false,
                    NewWatermarkValue: sixHoursAhead,
                };
            },
            { savedWatermark: { type: 'Timestamp', value: prior } },
        );

        expect(watermarkUpdate).toHaveBeenCalledTimes(1);
        expect(watermarkUpdate.mock.calls[0][1]).toBe('2026-12-11T00:05:00.000Z');
        const warnings = capturedWarnings.filter(w => w.code === 'WATERMARK_FUTURE_CLAMPED');
        expect(warnings).toHaveLength(1);
        expect(warnings[0].data?.leadSeconds).toBe(6 * 3600);
        expect(warnings[0].data?.origin).toBe('source');
    }, 30000);

    it('preserves small clock-skew lead (<=5m) on full sync but does not let mid-run edits pull fullSyncWatermark past mapSyncStartedAtMs', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const startMs = Date.parse('2026-12-11T00:05:00.000Z');
        vi.setSystemTime(startMs);

        // Case 1: fast sync with +2m source clock skew -> preserved (D2)
        const slightSkew = new Date(startMs + 2 * 60 * 1000).toISOString();
        await runSync(
            async () => ({
                Records: [{ ExternalID: 'rec-1', ObjectType: 'CourseParticipant', Fields: { Name: 'R1' } }],
                HasMore: false,
                NewWatermarkValue: slightSkew,
            }),
            { fullSync: true, monotonic: false },
        );
        expect(watermarkUpdate).toHaveBeenCalledTimes(1);
        expect(watermarkUpdate.mock.calls[0][1]).toBe(slightSkew);

        // Case 2: 10-minute full sync where last batch contains a row modified at start+8m (<= now)
        // Must stay at mapSyncStartedAtMs so rows modified on earlier pages at start+3m are not skipped.
        watermarkUpdate.mockClear();
        vi.setSystemTime(startMs);
        await runSync(
            async () => {
                vi.setSystemTime(startMs + 10 * 60 * 1000);
                return {
                    Records: [{ ExternalID: 'rec-2', ObjectType: 'CourseParticipant', Fields: { Name: 'R2' } }],
                    HasMore: false,
                    NewWatermarkValue: new Date(startMs + 8 * 60 * 1000).toISOString(),
                };
            },
            { fullSync: true, monotonic: false },
        );
        expect(watermarkUpdate).toHaveBeenCalledTimes(1);
        expect(watermarkUpdate.mock.calls[0][1]).toBe('2026-12-11T00:05:00.000Z');
    }, 30000);
});
