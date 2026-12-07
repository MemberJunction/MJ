import { describe, it, expect, vi, beforeEach } from 'vitest';
import { RunView, type UserInfo } from '@memberjunction/core';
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
    it('captures response ETag as NewWatermark on initial sync and sends If-None-Match on subsequent sync (304 short-circuit)', async () => {
        const obj = makeObject({ Configuration: JSON.stringify({ useETag: true }) });
        const connector = new StubRESTConnector(obj, (headers) => {
            if (headers['If-None-Match'] === '"etag-v1"') {
                return { Status: 304, Body: null, Headers: {} };
            }
            return { Status: 200, Body: [{ id: '1', name: 'Widget' }], Headers: { etag: '"etag-v1"' } };
        });

        // Initial run: no watermark -> no If-None-Match, gets 200 + NewWatermark
        const first = await connector.FetchChanges(baseCtx);
        expect(connector.LastRequestHeaders?.['If-None-Match']).toBeUndefined();
        expect(first.Records).toHaveLength(1);
        expect(first.NewWatermark).toBe('"etag-v1"');
        expect(first.HasMore).toBe(false);

        // Incremental run: sends If-None-Match, receives 304 -> 0 records, preserves watermark
        const second = await connector.FetchChanges({ ...baseCtx, WatermarkValue: '"etag-v1"' });
        expect(connector.LastRequestHeaders?.['If-None-Match']).toBe('"etag-v1"');
        expect(second.Records).toEqual([]);
        expect(second.HasMore).toBe(false);
        expect(second.NewWatermark).toBe('"etag-v1"');
    });

    it('also activates ETag mode when IncrementalWatermarkField is ETag', async () => {
        const obj = makeObject({ IncrementalWatermarkField: 'ETag' });
        const connector = new StubRESTConnector(obj, () => ({
            Status: 200,
            Body: [{ id: 'a' }],
            Headers: { etag: 'W/"abc"' },
        }));

        const res = await connector.FetchChanges(baseCtx);
        expect(res.NewWatermark).toBe('W/"abc"');
    });

    it('does not send If-None-Match or emit NewWatermark when ETag mode is disabled', async () => {
        const obj = makeObject({});
        const connector = new StubRESTConnector(obj, () => ({
            Status: 200,
            Body: [{ id: '1' }],
            Headers: { etag: '"ignored"' },
        }));

        const res = await connector.FetchChanges({ ...baseCtx, WatermarkValue: '"prev"' });
        expect(connector.LastRequestHeaders?.['If-None-Match']).toBeUndefined();
        expect(res.NewWatermark).toBeUndefined();
    });
});

describe('BaseRESTIntegrationConnector — Parent hot/cold ExtraFilter hook', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
    });

    it('applies Configuration.parentExtraFilter when loading synced parent IDs for template-var child objects', async () => {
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
                return { Success: true, Results: [{ EntityID: 'ent-events', Entity: 'Cvent Events' }] } as never;
            }
            capturedFilters.push(params.ExtraFilter);
            return { Success: true, Results: [{ id: 'ev-hot-1' }] } as never;
        });

        const connector = new StubRESTConnector(childObj, () => ({
            Status: 200,
            Body: [{ id: 'sess-1' }],
            Headers: {},
        }));

        const res = await connector.FetchChanges({ ...baseCtx, ObjectName: 'Sessions' });
        expect(res.Records).toHaveLength(1);
        expect(capturedFilters).toEqual(["(Status = 'Active' OR EndDate >= '2026-11-01')"]);
    });
});
