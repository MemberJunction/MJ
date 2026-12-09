import { describe, it, expect, vi, beforeEach } from 'vitest';
import { RunView, type RunViewResult, type UserInfo } from '@memberjunction/core';
import type { MJCompanyIntegrationEntity, MJIntegrationObjectEntity, MJIntegrationObjectFieldEntity } from '@memberjunction/core-entities';
import { IntegrationEngineBase } from '@memberjunction/integration-engine-base';
import { BaseRESTIntegrationConnector, type RESTAuthContext, type RESTResponse, type PaginationState } from '../BaseRESTIntegrationConnector.js';
import type { FetchContext } from '../BaseIntegrationConnector.js';

function makeObject(overrides: Partial<MJIntegrationObjectEntity>): MJIntegrationObjectEntity {
    return {
        ID: 'io-1',
        Name: 'catalog',
        APIPath: '/catalog',
        SupportsPagination: false,
        PaginationType: 'None',
        DefaultPageSize: 100,
        ResponseDataKey: null,
        IncrementalWatermarkField: null,
        Configuration: null,
        ...overrides,
    } as unknown as MJIntegrationObjectEntity;
}

function makeRunViewResult<T>(results: T[]): RunViewResult<T> {
    return {
        Success: true,
        Results: results,
        UserViewGridState: null,
        ErrorMessage: '',
        ExecutionTime: 0,
        TotalRowCount: results.length,
        RowCount: results.length,
    };
}

class StubRESTConnector extends BaseRESTIntegrationConnector {
    public LastRequestHeaders: Record<string, string> | undefined;
    public RequestCount = 0;

    constructor(
        private readonly obj: MJIntegrationObjectEntity,
        private readonly responder: (headers: Record<string, string>) => RESTResponse,
        private readonly parentFilterOverride?: string,
    ) {
        super();
    }

    public get IntegrationName(): string { return 'StubREST'; }
    protected GetCachedObject(): MJIntegrationObjectEntity { return this.obj; }
    protected GetCachedFields(): MJIntegrationObjectFieldEntity[] {
        return [{ Name: 'id', IsPrimaryKey: true } as unknown as MJIntegrationObjectFieldEntity];
    }
    protected async Authenticate(): Promise<RESTAuthContext> { return { Token: 'tok' } as RESTAuthContext; }
    protected BuildHeaders(): Record<string, string> { return { Accept: 'application/json' }; }
    protected GetBaseURL(): string { return 'https://api.example.test'; }
    protected override GetParentExtraFilter(
        parentObj: MJIntegrationObjectEntity,
        childObj: MJIntegrationObjectEntity,
        ctx: FetchContext,
    ): string | undefined {
        return this.parentFilterOverride ?? super.GetParentExtraFilter(parentObj, childObj, ctx);
    }
    protected async MakeHTTPRequest(_a: RESTAuthContext, _url: string, _method: string, headers: Record<string, string>): Promise<RESTResponse> {
        this.RequestCount++;
        this.LastRequestHeaders = { ...headers };
        return this.responder(headers);
    }
    protected NormalizeResponse(body: unknown): Record<string, unknown>[] {
        return Array.isArray(body) ? body as Record<string, unknown>[] : [];
    }
    protected ExtractPaginationInfo(): PaginationState {
        return { HasMore: false };
    }
}

const baseCtx: FetchContext = {
    CompanyIntegration: { IntegrationID: 'int-1' } as unknown as MJCompanyIntegrationEntity,
    ObjectName: 'catalog',
    WatermarkValue: null,
    BatchSize: 100,
    ContextUser: {} as UserInfo,
};

describe('BaseRESTIntegrationConnector — ETag conditional GET (If-None-Match / 304)', () => {
    it('captures response ETag as NewWatermarkValue + ChangeToken on initial sync and sends If-None-Match on subsequent sync (304 short-circuit)', async () => {
        const obj = makeObject({ Configuration: JSON.stringify({ useETag: true }) });
        const connector = new StubRESTConnector(obj, (headers) => {
            if (headers['If-None-Match'] === '"etag-v1"') {
                return { Status: 304, Body: null, Headers: {} };
            }
            return { Status: 200, Body: [{ id: '1', name: 'Widget' }], Headers: { etag: '"etag-v1"' } };
        });

        // Initial run: no watermark -> no If-None-Match, gets 200 + NewWatermarkValue + NewWatermarkType='ChangeToken'
        const first = await connector.FetchChanges(baseCtx);
        expect(connector.LastRequestHeaders?.['If-None-Match']).toBeUndefined();
        expect(first.Records).toHaveLength(1);
        expect(first.NewWatermarkValue).toBe('"etag-v1"');
        expect(first.NewWatermarkType).toBe('ChangeToken');
        expect(first.HasMore).toBe(false);

        // Incremental run: sends If-None-Match, receives 304 -> 0 records, preserves ChangeToken watermark
        const second = await connector.FetchChanges({ ...baseCtx, WatermarkValue: '"etag-v1"' });
        expect(connector.LastRequestHeaders?.['If-None-Match']).toBe('"etag-v1"');
        expect(second.Records).toEqual([]);
        expect(second.HasMore).toBe(false);
        expect(second.NewWatermarkValue).toBe('"etag-v1"');
        expect(second.NewWatermarkType).toBe('ChangeToken');
    });

    it('also activates ETag mode when IncrementalWatermarkField is ETag', async () => {
        const obj = makeObject({ IncrementalWatermarkField: 'ETag' });
        const connector = new StubRESTConnector(obj, () => ({
            Status: 200,
            Body: [{ id: 'a' }],
            Headers: { etag: 'W/"abc"' },
        }));

        const res = await connector.FetchChanges(baseCtx);
        expect(res.NewWatermarkValue).toBe('W/"abc"');
        expect(res.NewWatermarkType).toBe('ChangeToken');
    });

    it('does not send If-None-Match or emit NewWatermarkValue when ETag mode is disabled', async () => {
        const obj = makeObject({});
        const connector = new StubRESTConnector(obj, () => ({
            Status: 200,
            Body: [{ id: '1' }],
            Headers: { etag: '"ignored"' },
        }));

        const res = await connector.FetchChanges({ ...baseCtx, WatermarkValue: '"prev"' });
        expect(connector.LastRequestHeaders?.['If-None-Match']).toBeUndefined();
        expect(res.NewWatermarkValue).toBeUndefined();
        expect(res.NewWatermarkType).toBeUndefined();
    });

    it('limits ETag mode to flat, non-paginated objects (ignores paginated and template-variable endpoints)', async () => {
        // Paginated object with useETag=true -> must not emit ETag watermark
        const paginatedObj = makeObject({
            SupportsPagination: true,
            PaginationType: 'PageNumber',
            Configuration: JSON.stringify({ useETag: true }),
        });
        const paginatedConnector = new StubRESTConnector(paginatedObj, () => ({
            Status: 200,
            Body: [{ id: '1' }],
            Headers: { etag: '"page-etag"' },
        }));
        const paginatedRes = await paginatedConnector.FetchChanges({ ...baseCtx, WatermarkValue: '"prev"' });
        expect(paginatedConnector.LastRequestHeaders?.['If-None-Match']).toBeUndefined();
        expect(paginatedRes.NewWatermarkValue).toBeUndefined();

        // Template-variable child object with useETag=true -> must not send object-level ETag to per-parent URLs
        const parentObj = makeObject({ ID: 'io-events', Name: 'Events', APIPath: '/events' });
        const childObj = makeObject({
            ID: 'io-sessions',
            Name: 'Sessions',
            APIPath: '/events/{EventID}/sessions',
            Configuration: JSON.stringify({ parentObjectName: 'Events', useETag: true }),
        });
        vi.spyOn(IntegrationEngineBase.Instance, 'GetActiveIntegrationObjects').mockReturnValue([parentObj, childObj]);
        vi.spyOn(IntegrationEngineBase.Instance, 'GetIntegrationObjectByID').mockImplementation((id: string) =>
            id === 'io-events' ? parentObj : childObj
        );
        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params: { EntityName?: string }) => {
            if (params.EntityName === 'MJ: Company Integration Entity Maps') {
                return makeRunViewResult([{ EntityID: 'ent-events', Entity: 'Cvent Events' }]);
            }
            return makeRunViewResult([{ id: 'ev-1' }]);
        });

        const childConnector = new StubRESTConnector(childObj, () => ({
            Status: 200,
            Body: [{ id: 'sess-1' }],
            Headers: { etag: '"child-etag"' },
        }));
        const childRes = await childConnector.FetchChanges({ ...baseCtx, ObjectName: 'Sessions', WatermarkValue: '"prev"' });
        expect(childConnector.LastRequestHeaders?.['If-None-Match']).toBeUndefined();
        expect(childRes.NewWatermarkValue).toBeUndefined();
    });
});

describe('BaseRESTIntegrationConnector — Parent hot/cold ExtraFilter hook', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
    });

    it('applies Configuration.parentExtraFilter on incremental runs and skips it when ctx.IsFullSync is true', async () => {
        const parentObj = makeObject({ ID: 'io-events', Name: 'Events', APIPath: '/events' });
        const childObj = makeObject({
            ID: 'io-sessions',
            Name: 'Sessions',
            APIPath: '/events/{EventID}/sessions',
            Configuration: JSON.stringify({
                parentObjectName: 'Events',
                parentExtraFilter: "Status = 'Active' OR EndDate >= '2026-11-01'",
            }),
        });

        vi.spyOn(IntegrationEngineBase.Instance, 'GetActiveIntegrationObjects').mockReturnValue([parentObj, childObj]);
        vi.spyOn(IntegrationEngineBase.Instance, 'GetIntegrationObjectByID').mockImplementation((id: string) =>
            id === 'io-events' ? parentObj : childObj
        );

        const capturedFilters: Array<string | undefined> = [];
        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params: { EntityName?: string; ExtraFilter?: string }) => {
            if (params.EntityName === 'MJ: Company Integration Entity Maps') {
                return makeRunViewResult([{ EntityID: 'ent-events', Entity: 'Cvent Events' }]);
            }
            capturedFilters.push(params.ExtraFilter);
            return makeRunViewResult([{ id: 'ev-hot-1' }]);
        });

        const connector = new StubRESTConnector(childObj, () => ({
            Status: 200,
            Body: [{ id: 'sess-1' }],
            Headers: {},
        }));

        // Incremental run -> applies parentExtraFilter
        const incRes = await connector.FetchChanges({ ...baseCtx, ObjectName: 'Sessions', IsFullSync: false });
        expect(incRes.Records).toHaveLength(1);
        expect(capturedFilters).toEqual(["(Status = 'Active' OR EndDate >= '2026-11-01')"]);

        // Full sync -> skips parentExtraFilter so orphan sweeps see all parents
        capturedFilters.length = 0;
        const fullRes = await connector.FetchChanges({ ...baseCtx, ObjectName: 'Sessions', IsFullSync: true });
        expect(fullRes.Records).toHaveLength(1);
        expect(capturedFilters).toEqual([undefined]);
    });
});
