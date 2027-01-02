import { describe, expect, it, vi } from 'vitest';
import { EntityInfo, EntityPermissionType, UserInfo, type BaseEntity, type RunViewParams } from '@memberjunction/core';
import { GenericDatabaseProvider } from '../GenericDatabaseProvider.js';
import { BuildRLSViewGraph } from '../rlsViewGraph.js';
import { SENSITIVE_RLS_ENTITY_NAMES } from '../rlsEnforcementDriver.js';

class TestRLSCacheProvider extends GenericDatabaseProvider {
    public TestEntities: EntityInfo[] = [];
    public override get PlatformKey(): 'sqlserver' | 'postgresql' {
        return 'sqlserver';
    }
    public QuoteIdentifier(name: string): string {
        return `[${name}]`;
    }
    public QuoteSchemaAndView(schema: string, obj: string): string {
        return `[${schema}].[${obj}]`;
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
    public SetRLSGraphForTest(graph: ReturnType<typeof BuildRLSViewGraph>, verifiedNative: Set<string>, stamp: string): void {
        (this as unknown as { _rlsViewGraphState: { graph: unknown } })._rlsViewGraphState.graph = graph;
        (this as unknown as { _verifiedRLSCatalogStamp: string })._verifiedRLSCatalogStamp = stamp;
        (this as unknown as { _verifiedNativeReadEntities: Set<string> })._verifiedNativeReadEntities = verifiedNative;
        (this as unknown as { _verifiedNativeReadEntitiesRef: EntityInfo[] })._verifiedNativeReadEntitiesRef = this.TestEntities;
        this.EnableRLSSessionStamping = true;
    }
    public ExposeComputeRunViewRLSWhereClause(params: RunViewParams, user?: UserInfo): string {
        return this.ComputeRunViewRLSWhereClause(params, user);
    }
    public ExposeResolveDatasetItemScope(
        datasetName: string,
        item: Record<string, unknown>,
        contextUser?: UserInfo
    ): { Filter: string; RowFilter: string; Refusal: string | null } {
        return (
            this as unknown as {
                resolveDatasetItemScope: (
                    ds: string,
                    item: Record<string, unknown>,
                    filters: undefined,
                    user: UserInfo | undefined
                ) => { Filter: string; RowFilter: string; Refusal: string | null };
            }
        ).resolveDatasetItemScope(datasetName, item, undefined, contextUser);
    }
    protected override async ExecuteSQL(): Promise<Array<Record<string, unknown>>> {
        return [];
    }
}

describe('F-06 / F-25 / F-20 / M11: GenericDatabaseProvider cache key, RLS view graph, SENSITIVE_RLS_ENTITY_NAMES, and MJ_Metadata filtering', () => {
    const alice = new UserInfo(null, {
        ID: '11111111-1111-1111-1111-111111111111',
        Name: 'Alice',
        Email: 'alice@example.com',
        Type: 'User',
    });
    const bob = new UserInfo(null, {
        ID: '22222222-2222-2222-2222-222222222222',
        Name: 'Bob',
        Email: 'bob@example.com',
        Type: 'User',
    });

    it('F-25: partitions ComputeRunViewRLSWhereClause when an AllowCaching=1 view joins a native-RLS table via _rlsViewGraph', () => {
        const provider = new TestRLSCacheProvider();
        const apiKeyEntity = new EntityInfo({
            ID: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
            Name: 'MJ: API Keys',
            SchemaName: '__mj',
            BaseTable: 'APIKey',
            BaseView: 'vwAPIKeys',
        });
        vi.spyOn(apiKeyEntity, 'GetUserPermisions').mockReturnValue({
            CanRead: true,
            CanCreate: false,
            CanUpdate: false,
            CanDelete: false,
        });
        vi.spyOn(apiKeyEntity, 'UserExemptFromRowLevelSecurity').mockReturnValue(false);
        vi.spyOn(apiKeyEntity, 'GetEffectiveRowFilterWhereClause').mockImplementation((u) => `[UserID] = '${u.ID}'`);

        const scopeEntity = new EntityInfo({
            ID: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
            Name: 'MJ: API Key Scopes',
            SchemaName: '__mj',
            BaseTable: 'APIKeyScope',
            BaseView: 'vwAPIKeyScopes',
            AllowCaching: true,
        });
        vi.spyOn(scopeEntity, 'GetEffectiveRowFilterWhereClause').mockReturnValue('');

        provider.TestEntities = [apiKeyEntity, scopeEntity];
        const stamp = 'stamp-1';
        const graph = BuildRLSViewGraph(
            {
                Platform: 'sqlserver',
                CatalogStamp: stamp,
                Edges: [
                    { SrcSchema: '__mj', SrcObject: 'vwAPIKeyScopes', SrcType: 'V', RefSchema: '__mj', RefObject: 'APIKeyScope', RefType: 'U' },
                    { SrcSchema: '__mj', SrcObject: 'vwAPIKeyScopes', SrcType: 'V', RefSchema: '__mj', RefObject: 'APIKey', RefType: 'U' },
                ],
                Policies: [
                    { TableSchema: '__mj', TableName: 'APIKey', PolicyName: 'MJ_RLS_APIKey', IsMJPolicy: true },
                ],
                Annotations: [],
            },
            provider.TestEntities
        );
        provider.SetRLSGraphForTest(graph, new Set(['MJ: API Keys']), stamp);

        const aliceClause = provider.ExposeComputeRunViewRLSWhereClause({ EntityName: 'MJ: API Key Scopes' }, alice);
        const bobClause = provider.ExposeComputeRunViewRLSWhereClause({ EntityName: 'MJ: API Key Scopes' }, bob);
        expect(aliceClause).toContain('posture:');
        expect(bobClause).toContain('posture:');
        expect(aliceClause).not.toBe(bobClause);
    });

    it('F-06: resolves ViewEntity without EntityName in GenericDatabaseProvider.ComputeRunViewRLSWhereClause', () => {
        const provider = new TestRLSCacheProvider();
        const conv = new EntityInfo({
            ID: 'cccccccc-cccc-cccc-cccc-cccccccccccc',
            Name: 'MJ: Conversations',
            SchemaName: '__mj',
            BaseTable: 'Conversation',
            BaseView: 'vwConversations',
        });
        vi.spyOn(conv, 'GetEffectiveRowFilterWhereClause').mockReturnValue(`[UserID] = '${alice.ID}'`);
        provider.TestEntities = [conv];

        const viewEntity = {
            Get: (field: string) => (field === 'EntityID' ? conv.ID : null),
        } as unknown as BaseEntity;
        const clause = provider.ExposeComputeRunViewRLSWhereClause({ ViewEntity: viewEntity }, alice);
        expect(clause).toBe(`[UserID] = '${alice.ID}'`);
    });

    it('M11: scopes MJ: Dashboards for standard users and hides Dashboards/Queries from scope-limited guests in MJ_Metadata', () => {
        const provider = new TestRLSCacheProvider();
        const guest = new UserInfo(null, {
            ID: '273910DF-28F1-45C1-A8F8-6E9AD8E5F008',
            Name: 'Anon',
            Email: 'anon@example.com',
            Type: 'User',
        });
        guest.IsMagicLinkAnonymous = true;

        const guestDash = provider.ExposeResolveDatasetItemScope(
            'MJ_Metadata',
            { Code: 'Dashboards', Entity: 'MJ: Dashboards', WhereClause: '' },
            guest
        );
        expect(guestDash.Filter).toBe('1=0');

        const guestQueries = provider.ExposeResolveDatasetItemScope(
            'MJ_Metadata',
            { Code: 'Queries', Entity: 'MJ: Queries', WhereClause: '' },
            guest
        );
        expect(guestQueries.Filter).toBe('1=0');

        const aliceDash = provider.ExposeResolveDatasetItemScope(
            'MJ_Metadata',
            { Code: 'Dashboards', Entity: 'MJ: Dashboards', WhereClause: '' },
            alice
        );
        expect(aliceDash.RowFilter).toContain(alice.ID);
        expect(aliceDash.RowFilter).toContain('ResourcePermission');
    });

    it('F-20: includes Inbox, Calendar Availability, COS Policy/Ledger/Bridge, Conversation Skills/Compaction, Push Devices, OAuth Tokens, and Artifact sub-entities in SENSITIVE_RLS_ENTITY_NAMES', () => {
        for (const name of [
            'MJ: Inbox Accounts',
            'MJ: Inbox Threads',
            'MJ: Inbox Messages',
            'MJ: Inbox Categories',
            'MJ: Inbox Entity Links',
            'MJ: Inbox Rules',
            'MJ: Calendar Availability Accounts',
            'MJ: Calendar Availability Projections',
            'MJ: AI Agent Channel Policy Rules',
            'MJ: AI Agent Channel Rate Ledgers',
            'MJ: AI Agent Session Bridges',
            'MJ: AI Agent User Policy Projects',
            'MJ: Conversation Skills',
            'MJ: Conversation Compaction Runs',
            'MJ: Project Record Links',
            'MJ: User Push Devices',
            'MJ: O Auth Tokens',
            'MJ: Artifact Renditions',
            'MJ: Artifact Working States',
            'MJ: Artifact Guest Share Links',
            'MJ: Artifact Uses',
        ]) {
            expect(SENSITIVE_RLS_ENTITY_NAMES.has(name), `${name} missing from SENSITIVE_RLS_ENTITY_NAMES`).toBe(true);
        }
    });
});
