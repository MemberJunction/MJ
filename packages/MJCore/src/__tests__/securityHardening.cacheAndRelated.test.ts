import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EntityInfo, EntityPermissionType, type EntityPermissionInfo } from '../generic/entityInfo';
import { ProviderType, type IMetadataProvider, type RunViewParams } from '../generic/interfaces';
import { LocalCacheManager } from '../generic/localCacheManager';
import { RegisterPostRunViewProtectedEntity, ClearPostRunViewProtectedEntities } from '../generic/dataHooks';
import { ProviderBase } from '../generic/providerBase';
import { RelatedRecordCollection } from '../generic/relatedRecordCollection';
import { BaseEngineRegistry } from '../generic/baseEngineRegistry';
import type { BaseEntity } from '../generic/baseEntity';
import { UserInfo } from '../generic/securityInfo';

class TestCacheProvider extends ProviderBase {
    public TestEntities: EntityInfo[] = [];
    public override get TrustLocalCacheCompletely(): boolean {
        return true;
    }
    public override get Entities(): EntityInfo[] {
        return this.TestEntities;
    }
    public override EntityByName(name: string): EntityInfo | undefined {
        const lower = name.trim().toLowerCase();
        return this.TestEntities.find(e => e.Name.trim().toLowerCase() === lower);
    }
    public override EntityByID(id: string): EntityInfo | undefined {
        const lower = id.trim().toLowerCase();
        return this.TestEntities.find(e => e.ID.trim().toLowerCase() === lower);
    }
    public ExposeIsServerCacheAllowedForEntity(params: RunViewParams): boolean {
        return this.IsServerCacheAllowedForEntity(params);
    }
    public ExposeComputeRunViewRLSWhereClause(params: RunViewParams, user?: UserInfo): string {
        return this.ComputeRunViewRLSWhereClause(params, user);
    }
}

function makeFakeViewEntity(entityId: string): BaseEntity {
    return {
        Get: (field: string) => (field === 'EntityID' ? entityId : null),
    } as unknown as BaseEntity;
}

function makeEntity(opts: {
    id: string;
    name: string;
    allowCaching?: boolean;
    trustServerCache?: boolean;
    rlsClause?: string;
    canRead?: boolean;
    flsDenied?: Set<string>;
}): EntityInfo {
    const entity = new EntityInfo({
        ID: opts.id,
        Name: opts.name,
        SchemaName: '__mj',
        BaseTable: opts.name.replace(/\W+/g, ''),
        BaseView: `vw${opts.name.replace(/\W+/g, '')}`,
        AllowCaching: opts.allowCaching ?? true,
        TrustServerCacheCompletely: opts.trustServerCache ?? true,
        EnableFieldLevelSecurity: (opts.flsDenied?.size ?? 0) > 0,
    });
    vi.spyOn(entity, 'GetEffectiveRowFilterWhereClause').mockReturnValue(opts.rlsClause ?? '');
    vi.spyOn(entity, 'UserExemptFromRowLevelSecurity').mockReturnValue(!(opts.rlsClause && opts.rlsClause.length > 0));
    vi.spyOn(entity, 'GetUserPermisions').mockReturnValue({
        CanRead: opts.canRead ?? true,
        CanCreate: false,
        CanUpdate: false,
        CanDelete: false,
    } as unknown as EntityPermissionInfo);
    if (opts.flsDenied && opts.flsDenied.size > 0) {
        Object.defineProperty(entity, 'EffectiveReadFieldSecurityApplies', { get: () => true });
        vi.spyOn(entity, 'GetEffectiveDeniedReadFields').mockReturnValue(opts.flsDenied);
    }
    return entity;
}

describe('F-06 / X9: RunView cache-key and ViewEntity-only entity resolution', () => {
    const user = new UserInfo(null, { ID: '11111111-1111-1111-1111-111111111111', Name: 'Alice', Email: 'a@example.com' });

    beforeEach(() => {
        ClearPostRunViewProtectedEntities();
        vi.restoreAllMocks();
    });

    it('fails closed in IsServerCacheAllowedForEntity when ViewID/ViewName cannot resolve EntityInfo', () => {
        const provider = new TestCacheProvider();
        provider.TestEntities = [
            makeEntity({ id: '99999999-1111-1111-1111-111111111111', name: 'MJ: Users' }),
        ];
        expect(provider.ExposeIsServerCacheAllowedForEntity({ ViewID: '22222222-2222-2222-2222-222222222222' })).toBe(false);
        expect(provider.ExposeIsServerCacheAllowedForEntity({ ViewName: 'Private View' })).toBe(false);
        expect(provider.ExposeIsServerCacheAllowedForEntity({ EntityName: 'Does Not Exist' })).toBe(false);
    });

    it('resolves EntityInfo from ViewEntity in IsServerCacheAllowedForEntity and rejects AllowCaching=false / PostRunView / Record Changes', () => {
        const provider = new TestCacheProvider();
        const noCacheEntity = makeEntity({
            id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
            name: 'MJ: Conversations',
            allowCaching: false,
        });
        const recordChanges = makeEntity({
            id: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
            name: 'MJ: Record Changes',
            allowCaching: true,
        });
        const postRunViewEntity = makeEntity({
            id: 'cccccccc-cccc-cccc-cccc-cccccccccccc',
            name: 'MJ: Inbox Messages',
            allowCaching: true,
        });
        RegisterPostRunViewProtectedEntity('MJ: Inbox Messages');
        provider.TestEntities = [noCacheEntity, recordChanges, postRunViewEntity];

        expect(provider.ExposeIsServerCacheAllowedForEntity({ ViewEntity: makeFakeViewEntity(noCacheEntity.ID) })).toBe(false);
        expect(provider.ExposeIsServerCacheAllowedForEntity({ ViewEntity: makeFakeViewEntity(recordChanges.ID) })).toBe(false);
        expect(provider.ExposeIsServerCacheAllowedForEntity({ ViewEntity: makeFakeViewEntity(postRunViewEntity.ID) })).toBe(false);
    });

    it('computes per-user RLS clause when ViewEntity is supplied without EntityName (X9)', () => {
        const provider = new TestCacheProvider();
        const conv = makeEntity({
            id: 'dddddddd-dddd-dddd-dddd-dddddddddddd',
            name: 'MJ: Conversations',
            rlsClause: "[UserID] = '11111111-1111-1111-1111-111111111111'",
        });
        provider.TestEntities = [conv];

        const clause = provider.ExposeComputeRunViewRLSWhereClause(
            { ViewEntity: makeFakeViewEntity(conv.ID) },
            user
        );
        expect(clause).toBe("[UserID] = '11111111-1111-1111-1111-111111111111'");
    });

    it('skips server cache write in LocalCacheManager.SetRunViewResult for ViewEntity targeting AllowCaching=false or unresolved ViewID', async () => {
        const lcm = LocalCacheManager.Instance;
        const setSpy = vi.fn(async () => {});
        const fakeStorage = {
            GetItem: vi.fn(async () => null),
            SetItem: setSpy,
            RemoveItem: vi.fn(async () => {}),
            ClearCategory: vi.fn(async () => {}),
            GetCategoryKeys: vi.fn(async () => []),
            GetCategorySize: vi.fn(async () => 0),
        };
        await lcm.Initialize(fakeStorage, { enabled: true });
        setSpy.mockClear();
        const provider = new TestCacheProvider();
        const noCacheEntity = makeEntity({
            id: 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee',
            name: 'MJ: Credentials',
            allowCaching: false,
        });
        provider.TestEntities = [noCacheEntity];
        const isAllowedSpy = vi.spyOn(lcm, 'IsCachingEnabledForEntity').mockReturnValue(false);
        await lcm.SetRunViewResult(
            'Unknown|vw:1',
            { ViewEntity: makeFakeViewEntity(noCacheEntity.ID) },
            [{ ID: '1' }],
            '2027-01-01T00:00:00Z',
            undefined,
            1,
            provider
        );
        expect(isAllowedSpy).toHaveBeenCalledWith(noCacheEntity);
        expect(setSpy).not.toHaveBeenCalled();

        // Unresolved ViewID-only request on a trusting server cache also fails closed
        await lcm.SetRunViewResult(
            'Unknown|vw:missing',
            { ViewID: '99999999-0000-0000-0000-000000000000' },
            [{ ID: '1' }],
            '2027-01-01T00:00:00Z',
            undefined,
            1,
            provider
        );
        expect(setSpy).not.toHaveBeenCalled();
    });
});

describe('F-26: RelatedRecordCollection.findCachedRecords donor guards', () => {
    const user = new UserInfo(null, { ID: '11111111-1111-1111-1111-111111111111', Name: 'Alice', Email: 'a@example.com' });

    function makeOwner(provider: Partial<IMetadataProvider>, contextUser?: UserInfo): BaseEntity {
        return {
            IsSaved: true,
            EntityInfo: { Name: 'MJ: AI Agents' },
            FirstPrimaryKey: { Name: 'ID', Value: '99999999-9999-9999-9999-999999999999' },
            ProviderToUse: provider,
            ContextCurrentUser: contextUser,
        } as unknown as BaseEntity;
    }

    function makeCollection(owner: BaseEntity, relatedEntity: string): RelatedRecordCollection<BaseEntity> {
        return new RelatedRecordCollection<BaseEntity>(owner, {
            Name: 'SubAgents',
            RelatedEntity: relatedEntity,
            RelatedEntityJoinField: 'ParentID',
            Load: 'lazy',
            Source: 'cache',
        });
    }

    beforeEach(() => {
        ClearPostRunViewProtectedEntities();
        vi.restoreAllMocks();
    });

    it('refuses BaseEngine donor reuse when child entity has effective RLS for caller on a Database provider', () => {
        const childEntity = makeEntity({
            id: '10101010-1010-1010-1010-101010101010',
            name: 'MJ: AI Agents',
            rlsClause: "[OwnerUserID] = '11111111-1111-1111-1111-111111111111'",
        });
        const provider: Partial<IMetadataProvider> = {
            ProviderType: ProviderType.Database,
            InstanceConnectionString: 'conn-A',
            EntityByName: () => childEntity,
        };
        const findSpy = vi.spyOn(BaseEngineRegistry.Instance, 'FindCachedEntity').mockReturnValue([
            {
                engine: { ProviderToUse: { InstanceConnectionString: 'conn-A' } },
                config: { EntityName: 'MJ: AI Agents', PropertyName: '_agents', ResultType: 'entity_object' },
                records: [{ Get: () => '99999999-9999-9999-9999-999999999999' }],
            } as unknown as ReturnType<typeof BaseEngineRegistry.Instance.FindCachedEntity>[number],
        ]);

        const col = makeCollection(makeOwner(provider, user), 'MJ: AI Agents');
        expect(() => col.Items).toThrow(); // lazy cache-miss throws instead of serving system donor
        expect(findSpy).not.toHaveBeenCalled();
    });

    it('refuses BaseEngine donor reuse when child entity has active read FLS denials for caller', () => {
        const childEntity = makeEntity({
            id: '20202020-2020-2020-2020-202020202020',
            name: 'MJ: AI Agents',
            flsDenied: new Set(['secretconfig']),
        });
        const provider: Partial<IMetadataProvider> = {
            ProviderType: ProviderType.Database,
            InstanceConnectionString: 'conn-A',
            EntityByName: () => childEntity,
        };
        const findSpy = vi.spyOn(BaseEngineRegistry.Instance, 'FindCachedEntity');

        const col = makeCollection(makeOwner(provider, user), 'MJ: AI Agents');
        expect(() => col.Items).toThrow();
        expect(findSpy).not.toHaveBeenCalled();
    });

    it('refuses BaseEngine donor from a different InstanceConnectionString', () => {
        const childEntity = makeEntity({
            id: '30303030-3030-3030-3030-303030303030',
            name: 'MJ: AI Agent Types',
        });
        const provider: Partial<IMetadataProvider> = {
            ProviderType: ProviderType.Database,
            InstanceConnectionString: 'conn-A',
            EntityByName: () => childEntity,
        };
        vi.spyOn(BaseEngineRegistry.Instance, 'FindCachedEntity').mockReturnValue([
            {
                engine: { ProviderToUse: { InstanceConnectionString: 'conn-B' } },
                config: { EntityName: 'MJ: AI Agent Types', PropertyName: '_types', ResultType: 'entity_object' },
                records: [{ Get: () => '99999999-9999-9999-9999-999999999999' }],
            } as unknown as ReturnType<typeof BaseEngineRegistry.Instance.FindCachedEntity>[number],
        ]);

        const col = makeCollection(makeOwner(provider, user), 'MJ: AI Agent Types');
        expect(() => col.Items).toThrow();
    });
});
