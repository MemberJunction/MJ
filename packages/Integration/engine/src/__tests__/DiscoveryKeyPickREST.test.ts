import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { UserInfo } from '@memberjunction/core';
import type { MJCompanyIntegrationEntity, MJIntegrationObjectEntity, MJIntegrationObjectFieldEntity } from '@memberjunction/core-entities';
import { IntegrationEngineBase } from '@memberjunction/integration-engine-base';
import { BaseRESTIntegrationConnector, type RESTAuthContext, type RESTResponse, type PaginationState } from '../BaseRESTIntegrationConnector.js';

vi.mock('@memberjunction/core', async () => {
    const actual = await vi.importActual<typeof import('@memberjunction/core')>('@memberjunction/core');
    return {
        ...actual,
        RunView: class {
            async RunView() { return { Success: true, Results: [] as Record<string, unknown>[] }; }
        },
    };
});

const field = (o: Partial<MJIntegrationObjectFieldEntity>) => o as unknown as MJIntegrationObjectFieldEntity;
const object = (id: string, name: string, apiPath: string) =>
    ({ ID: id, Name: name, APIPath: apiPath, SupportsPagination: false, PaginationType: 'None', ResponseDataKey: null }) as unknown as MJIntegrationObjectEntity;

// No object here declares a primary key, so the key always comes from the sampled rows.
const OBJECTS = [
    object('objOrders', 'Orders', '/orders'),
    object('objOpportunities', 'opportunities', '/opportunities'),
    object('objAccount', 'account', '/account'),
    object('objInvoices', 'invoices', '/invoices'),
    object('objLines', 'lines', '/invoices/{invoiceId}/lines'),
    object('objNotes', 'notes', '/notes'),
    object('objItems', 'items', '/notes/{ref}/items'),
];
const FIELDS: Record<string, MJIntegrationObjectFieldEntity[]> = {
    objLines: [
        field({ Name: 'lineId', IsPrimaryKey: true, Status: 'Active', Sequence: 1 }),
        field({ Name: 'invoiceId', RelatedIntegrationObjectID: 'objInvoices', Status: 'Active', Sequence: 2 }),
    ],
    objItems: [
        field({ Name: 'itemId', IsPrimaryKey: true, Status: 'Active', Sequence: 1 }),
        field({ Name: 'ref', RelatedIntegrationObjectID: 'objNotes', Status: 'Active', Sequence: 2 }),
    ],
};

const rows = (count: number, build: (i: number) => Record<string, unknown>) => Array.from({ length: count }, (_v, i) => build(i));
const BODIES: Record<string, Record<string, unknown>[]> = {
    '/orders': rows(60, i => ({ CustomerID: `c-${i}`, Status: i % 2 ? 'open' : 'closed', ID: `o-${i}` })),
    '/opportunities': rows(60, i => ({ AccountId: `a-${i}`, Amount: i % 7, Id: `opp-${i}` })),
    '/account': rows(60, i => ({ aadobjectid: `aad-${i}`, accountid: `acc-${i}`, name: `Org ${i % 5}` })),
    '/invoices': rows(50, i => ({ customerId: `c-${i}`, invoiceId: `inv-${i}` })),
    '/notes': [{ ref: 'a' }, { ref: 'b' }],
};

class TestConnector extends BaseRESTIntegrationConnector {
    public Paths: string[] = [];
    public get IntegrationName(): string { return 'Test'; }
    protected GetCachedObject(_integrationID: string, objectName: string): MJIntegrationObjectEntity {
        const found = OBJECTS.find(o => o.Name === objectName);
        if (!found) throw new Error(`no object ${objectName}`);
        return found;
    }
    protected GetCachedFields(objectID: string): MJIntegrationObjectFieldEntity[] { return FIELDS[objectID] ?? []; }
    protected async Authenticate(): Promise<RESTAuthContext> { return { Token: 't' } as RESTAuthContext; }
    protected BuildHeaders(): Record<string, string> { return {}; }
    protected GetBaseURL(): string { return 'https://api.test'; }
    protected async MakeHTTPRequest(_auth: RESTAuthContext, url: string): Promise<RESTResponse> {
        const path = url.replace('https://api.test', '');
        this.Paths.push(path);
        if (BODIES[path]) return { Status: 200, Body: BODIES[path], Headers: {} } as RESTResponse;
        if (/^\/invoices\/[^/]+\/lines$/.test(path)) return { Status: 200, Body: [{ lineId: `l-${path}` }], Headers: {} } as RESTResponse;
        if (/^\/notes\/[^/]+\/items$/.test(path)) return { Status: 200, Body: [{ itemId: `i-${path}` }], Headers: {} } as RESTResponse;
        return { Status: 404, Body: [], Headers: {} } as RESTResponse;
    }
    protected NormalizeResponse(body: unknown): Record<string, unknown>[] { return Array.isArray(body) ? body as Record<string, unknown>[] : []; }
    protected ExtractPaginationInfo(): PaginationState { return { HasMore: false } as PaginationState; }
}

const companyIntegration = { IntegrationID: 'int1' } as unknown as MJCompanyIntegrationEntity;
const user = {} as UserInfo;

async function discoveredKey(objectName: string): Promise<string[]> {
    const fields = await new TestConnector().DiscoverFieldsViaFetch(companyIntegration, objectName, user, { MaxRecords: 60 });
    return fields.filter(f => f.IsPrimaryKey).map(f => f.Name);
}

describe('BaseRESTIntegrationConnector — key pick on a first discovery with no declared key', () => {
    beforeEach(() => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        vi.spyOn(IntegrationEngineBase, 'Instance', 'get').mockReturnValue({
            GetIntegrationObjectByID: (id: string) => OBJECTS.find(o => o.ID === id),
            GetIntegrationObject: (_integrationID: string, name: string) => OBJECTS.find(o => o.Name === name),
            GetIntegrationObjectFields: (id: string) => FIELDS[id] ?? [],
            GetActiveIntegrationObjects: () => OBJECTS,
        } as unknown as IntegrationEngineBase);
    });

    it('picks the source ID over a unique CustomerID', async () => {
        expect(await discoveredKey('Orders')).toEqual(['ID']);
    });

    it('picks the source Id over a unique AccountId', async () => {
        expect(await discoveredKey('opportunities')).toEqual(['Id']);
    });

    it('passes the object name to the picker, so accountid wins over aadobjectid', async () => {
        expect(await discoveredKey('account')).toEqual(['accountid']);
    });

    it('resolves a parent key with the parent object name, the same way as the object\'s own key', async () => {
        const connector = new TestConnector();
        // 60 child records need all 50 parents, and 50 parent rows is the floor for a proven key.
        await connector.DiscoverFieldsViaFetch(companyIntegration, 'lines', user, { MaxRecords: 60 });
        const childPaths = connector.Paths.filter(p => p.endsWith('/lines'));
        expect(childPaths.length).toBeGreaterThan(0);
        for (const path of childPaths) expect(path).toMatch(/^\/invoices\/inv-\d+\/lines$/);
    });

    it('never uses the content-hash ID that the engine adds as a parent key', async () => {
        const connector = new TestConnector();
        await connector.DiscoverFieldsViaFetch(companyIntegration, 'items', user, { MaxRecords: 5 });
        expect(connector.Paths).toContain('/notes');
        expect(connector.Paths.filter(p => p.endsWith('/items'))).toEqual([]);
    });
});
