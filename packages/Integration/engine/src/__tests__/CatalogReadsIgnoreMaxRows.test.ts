import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
    ENTITY_COMPANY_INTEGRATION_OBJECTS,
    ENTITY_COMPANY_INTEGRATION_OBJECT_FIELDS,
    IntegrationEngineBase,
} from '@memberjunction/integration-engine-base';

type CapturedRunViewParams = {
    EntityName: string;
    ExtraFilter?: string;
    ResultType?: string;
    BypassCache?: boolean;
    IgnoreMaxRows?: boolean;
};

const calls: CapturedRunViewParams[] = [];

vi.mock('@memberjunction/core', async (orig) => {
    const actual = await orig<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        LogError: () => {},
        RunView: class {
            async RunView(p: CapturedRunViewParams) {
                calls.push(p);
                return { Success: true, Results: [] };
            }
        },
        Metadata: class {
            static get Provider() {
                return { EntityByName: (n: string) => ({ Name: n }) };
            }
        },
    };
});

const { EvictCatalogScope, LoadCatalogScope, WarmCatalogObject, WithCatalogScope } = await import('../CatalogScope.js');
const { PerConnectionCatalogWriter, SharedCatalogWriter } = await import('../CatalogWriter.js');
const { CompanyIntegrationCatalogStore } = await import('../CompanyIntegrationCatalogStore.js');
const { Metadata: MockedMetadata } = await import('@memberjunction/core');

const CI_ID = 'CCCCCCCC-0000-0000-0000-000000000001';
const INT_ID = 'AAAAAAAA-1111-2222-3333-444444444444';
const OBJ_ID = 'BBBBBBBB-0000-0000-0000-000000000001';
const USER = { ID: 'u-1' } as never;

beforeEach(() => {
    calls.length = 0;
    EvictCatalogScope();
    vi.spyOn(IntegrationEngineBase.Instance, 'ProviderToUse', 'get').mockImplementation(() => MockedMetadata.Provider as never);
});

describe('per-connection catalog reads set IgnoreMaxRows: true so UserViewMaxRows cannot truncate wide catalogs', () => {
    it('CatalogScope.LoadCatalogScope reads all objects without entity row cap', async () => {
        await LoadCatalogScope(CI_ID, USER);
        const objCall = calls.find(c => c.EntityName === ENTITY_COMPANY_INTEGRATION_OBJECTS);
        expect(objCall).toBeDefined();
        expect(objCall?.IgnoreMaxRows).toBe(true);
    });

    it('CatalogScope.WarmCatalogObject reads all fields without entity row cap', async () => {
        await WithCatalogScope(CI_ID, async () => {
            await WarmCatalogObject(OBJ_ID, USER);
        }, USER);
        const fieldCall = calls.find(c => c.EntityName === ENTITY_COMPANY_INTEGRATION_OBJECT_FIELDS);
        expect(fieldCall).toBeDefined();
        expect(fieldCall?.IgnoreMaxRows).toBe(true);
    });

    it('CatalogWriter ObjectsInScope, FieldsForObject, and KeyedObjectIDs all set IgnoreMaxRows: true', async () => {
        const writer = new PerConnectionCatalogWriter({} as never, CI_ID, INT_ID, USER, new Date(0));
        await writer.ObjectsInScope();
        await writer.FieldsForObject(OBJ_ID);
        await writer.KeyedObjectIDs([OBJ_ID]);

        expect(calls).toHaveLength(3);
        for (const call of calls) {
            expect(call.IgnoreMaxRows).toBe(true);
        }
    });

    it('SharedCatalogWriter reads also set IgnoreMaxRows: true', async () => {
        const writer = new SharedCatalogWriter({} as never, INT_ID, USER);
        await writer.ObjectsInScope();
        await writer.FieldsForObject(OBJ_ID);

        expect(calls).toHaveLength(2);
        for (const call of calls) {
            expect(call.IgnoreMaxRows).toBe(true);
        }
    });

    it('CompanyIntegrationCatalogStore ObjectsForConnection and FieldsForObject set IgnoreMaxRows: true', async () => {
        const store = new CompanyIntegrationCatalogStore(USER);
        await store.ObjectsForConnection(CI_ID);
        await store.FieldsForObject(OBJ_ID);

        expect(calls).toHaveLength(2);
        for (const call of calls) {
            expect(call.IgnoreMaxRows).toBe(true);
        }
    });
});
