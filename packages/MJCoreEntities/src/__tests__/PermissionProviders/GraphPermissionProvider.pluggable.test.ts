import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
    GranteeType,
    IMetadataProvider,
    NormalizedPermission,
    PermissionAction,
    PermissionCheckResult,
    PermissionProviderBase,
    RowLevelSecurityFilterInfo,
    UserInfo,
} from '@memberjunction/core';
import { ClassRegistration, MJGlobal, RegisterClass, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    GraphPermissionProvider,
    GRAPH_PERMISSION_PROVIDER_KEY,
    GetGraphPermissionProvider,
    HasCustomGraphPermissionProvider,
} from '../../custom/PermissionProviders/GraphPermissionProvider';
import {
    GRAPH_ACCESSIBLE_EDGES_RLS_FILTER_ID,
    GRAPH_MAX_STORED_EDGES_PER_STEP,
    GraphEngine,
    UI_ACCESSIBLE_GRAPHS_RLS_FILTER_ID,
} from '../../graph/GraphEngine';
import { CanonGraphEngine } from '../../engines/CanonGraphEngine';
import {
    CanonMetadataRows,
    FakeGraphProvider,
    IDS,
    MakeUser,
    NODE,
    StandardEntitySpecs,
    StoredEdge,
} from '../graph/graphTestFixtures';

interface InternalClassFactory {
    _registrations?: ClassRegistration[];
    _registrationCache?: Map<unknown, unknown>;
}

function getFactoryInternals(): InternalClassFactory {
    return MJGlobal.Instance.ClassFactory as unknown as InternalClassFactory;
}

function removeGraphPermissionRegistrations(): void {
    const factory = getFactoryInternals();
    if (!Array.isArray(factory._registrations)) {
        return;
    }
    const targetKey = GRAPH_PERMISSION_PROVIDER_KEY.toLowerCase();
    const kept = factory._registrations.filter(
        (r) => !(r.BaseClass === PermissionProviderBase && r.Key?.trim().toLowerCase() === targetKey),
    );
    factory._registrations.length = 0;
    factory._registrations.push(...kept);
    factory._registrationCache?.clear();
}

@RegisterClass(PermissionProviderBase, GRAPH_PERMISSION_PROVIDER_KEY)
class DecoratorRegisteredTestGraphPermissionProvider extends GraphPermissionProvider {
    public override async CheckPermission(
        user: UserInfo,
        resourceType: string,
        resourceId: string | null,
        action: PermissionAction,
        provider?: IMetadataProvider,
    ): Promise<PermissionCheckResult> {
        if (resourceId && UUIDsEqual(resourceId, IDS.GraphCanon)) {
            return {
                Allowed: false,
                DomainName: 'Graphs',
                Reason: 'Denied by decorator-registered tenant override',
            };
        }
        return super.CheckPermission(user, resourceType, resourceId, action, provider);
    }

    public override async GetDirectUserDeniedGraphIds(
        user: UserInfo,
        graphIds: readonly string[],
        provider?: IMetadataProvider,
    ): Promise<UUIDSet> {
        const denied = await super.GetDirectUserDeniedGraphIds(user, graphIds, provider);
        for (const id of graphIds) {
            if (UUIDsEqual(id, IDS.GraphNetwork)) {
                denied.Add(id);
            }
        }
        return denied;
    }
}

let savedRegistrations: ClassRegistration[] | undefined;
/** One fake for the whole file: GraphEngine binds the first provider it is configured with. */
const sharedProvider = new FakeGraphProvider();

describe('GraphPermissionProvider pluggable ClassFactory seam', () => {
    beforeEach(() => {
        const factory = getFactoryInternals();
        savedRegistrations = Array.isArray(factory._registrations) ? [...factory._registrations] : undefined;
    });

    afterEach(() => {
        vi.restoreAllMocks();
        const factory = getFactoryInternals();
        if (Array.isArray(savedRegistrations) && factory._registrations) {
            factory._registrations.length = 0;
            factory._registrations.push(...savedRegistrations);
            factory._registrationCache?.clear();
        }
    });

    it('resolves the registered subclass via @RegisterClass(PermissionProviderBase, GRAPH_PERMISSION_PROVIDER_KEY)', () => {
        expect(HasCustomGraphPermissionProvider()).toBe(true);
        const resolved = GetGraphPermissionProvider();
        expect(resolved).toBeInstanceOf(GraphPermissionProvider);
        expect(resolved).toBeInstanceOf(DecoratorRegisteredTestGraphPermissionProvider);
    });

    it('falls back to the stock GraphPermissionProvider without throwing when no registration is present on @RequiresSubclass base', () => {
        removeGraphPermissionRegistrations();
        expect(MJGlobal.Instance.ClassFactory.GetAllRegistrations(PermissionProviderBase, GRAPH_PERMISSION_PROVIDER_KEY)).toEqual([]);
        expect(HasCustomGraphPermissionProvider()).toBe(false);

        const resolved = GetGraphPermissionProvider();
        expect(resolved).toBeInstanceOf(GraphPermissionProvider);
        expect(resolved).not.toBeInstanceOf(DecoratorRegisteredTestGraphPermissionProvider);

        // Registering only the stock GraphPermissionProvider still reports HasCustomGraphPermissionProvider() === false.
        MJGlobal.Instance.ClassFactory.Register(
            PermissionProviderBase,
            GraphPermissionProvider,
            GRAPH_PERMISSION_PROVIDER_KEY,
        );
        expect(HasCustomGraphPermissionProvider()).toBe(false);
    });

    it('picks up a late ClassFactory override and routes both GraphEngine.CheckGraphPermission and FilterReadableGraphs through it', async () => {
        const checkCalls: Array<{ UserID: string; GraphID: string | null; Action: PermissionAction }> = [];
        const adminDenyCalls: Array<{ UserID: string; GraphIDs: readonly string[] }> = [];

        class RuntimeTenantGraphPermissionProvider extends GraphPermissionProvider {
            public override async CheckPermission(
                user: UserInfo,
                resourceType: string,
                resourceId: string | null,
                action: PermissionAction,
                provider?: IMetadataProvider,
            ): Promise<PermissionCheckResult> {
                checkCalls.push({ UserID: user.ID, GraphID: resourceId, Action: action });
                if (resourceId && UUIDsEqual(resourceId, IDS.GraphCanon)) {
                    return {
                        Allowed: false,
                        DomainName: 'Graphs',
                        Reason: 'Tenant override denied MJ Canon',
                    };
                }
                return super.CheckPermission(user, resourceType, resourceId, action, provider);
            }

            public override async GetDirectUserDeniedGraphIds(
                user: UserInfo,
                graphIds: readonly string[],
                provider?: IMetadataProvider,
            ): Promise<UUIDSet> {
                adminDenyCalls.push({ UserID: user.ID, GraphIDs: [...graphIds] });
                const denied = await super.GetDirectUserDeniedGraphIds(user, graphIds, provider);
                for (const id of graphIds) {
                    if (UUIDsEqual(id, IDS.GraphNetwork)) {
                        denied.Add(id);
                    }
                }
                return denied;
            }
        }

        removeGraphPermissionRegistrations();
        MJGlobal.Instance.ClassFactory.Register(
            PermissionProviderBase,
            GraphPermissionProvider,
            GRAPH_PERMISSION_PROVIDER_KEY,
        );
        MJGlobal.Instance.ClassFactory.Register(
            PermissionProviderBase,
            RuntimeTenantGraphPermissionProvider,
            GRAPH_PERMISSION_PROVIDER_KEY,
        );

        const resolved = GetGraphPermissionProvider();
        expect(resolved).toBeInstanceOf(RuntimeTenantGraphPermissionProvider);

        const memberUser = MakeUser('u-member-seam', ['Analyst']);
        const adminUser = MakeUser('u-admin-seam', ['Administrator']);
        const specs = [
            ...StandardEntitySpecs(),
            {
                ID: '22222222-2222-4222-8222-222222222299',
                Name: 'MJ: Graph Permissions',
                Fields: [
                    { ID: 'gp-f1', Name: 'GraphID' },
                    { ID: 'gp-f2', Name: 'UserID' },
                    { ID: 'gp-f3', Name: 'RoleID' },
                    { ID: 'gp-f4', Name: 'PermissionLevel' },
                ],
            },
        ];
        const fakeProvider = sharedProvider.Reset(
            {
                ...CanonMetadataRows(),
                'MJ: Graph Permissions': [
                    {
                        ID: 'gp-allow-canon-analyst',
                        GraphID: IDS.GraphCanon,
                        UserID: null,
                        RoleID: 'role-Analyst',
                        PermissionLevel: 'Read',
                    },
                    {
                        ID: 'gp-allow-network-analyst',
                        GraphID: IDS.GraphNetwork,
                        UserID: null,
                        RoleID: 'role-Analyst',
                        PermissionLevel: 'Read',
                    },
                ],
            },
            specs,
        );
        await GraphEngine.Instance.Config(true, memberUser, fakeProvider);

        // Non-admin CheckGraphPermission routes through custom CheckPermission even when stock MJ: Graph Permissions grants Read.
        const memberCanonAllowed = await GraphEngine.Instance.CheckGraphPermission(
            memberUser,
            IDS.GraphCanon,
            'Read',
            fakeProvider,
        );
        expect(memberCanonAllowed).toBe(false);
        expect(checkCalls).toContainEqual({
            UserID: memberUser.ID,
            GraphID: IDS.GraphCanon,
            Action: 'Read',
        });

        const memberNetworkAllowed = await GraphEngine.Instance.CheckGraphPermission(
            memberUser,
            IDS.GraphNetwork,
            'Read',
            fakeProvider,
        );
        expect(memberNetworkAllowed).toBe(true);

        // Admin FilterReadableGraphs batches through custom GetDirectUserDeniedGraphIds and excludes IDS.GraphNetwork.
        const readableForAdmin = await GraphEngine.Instance.FilterReadableGraphs(
            GraphEngine.Instance.Graphs,
            adminUser,
            undefined,
            fakeProvider,
        );
        expect(adminDenyCalls).toHaveLength(1);
        expect(adminDenyCalls[0].UserID).toBe(adminUser.ID);
        expect(readableForAdmin.map((g) => g.ID)).toEqual([IDS.GraphCanon]);
    });

    it('bypasses all 3 stock RLS-equivalence fast-paths in GraphEngine and CanonGraphEngine whenever a custom GraphPermissionProvider is registered', async () => {
        const analyst = MakeUser('u-analyst-rls-guard', ['Analyst']);
        const specs = [
            ...StandardEntitySpecs(),
            {
                ID: '22222222-2222-4222-8222-222222222299',
                Name: 'MJ: Graph Permissions',
                Fields: [
                    { ID: 'gp-f1', Name: 'GraphID' },
                    { ID: 'gp-f2', Name: 'UserID' },
                    { ID: 'gp-f3', Name: 'RoleID' },
                    { ID: 'gp-f4', Name: 'PermissionLevel' },
                ],
            },
        ];
        const fakeProvider = sharedProvider.Reset(
            {
                ...CanonMetadataRows(),
                'MJ: Graph Edges': [
                    StoredEdge(
                        IDS.GraphCanon,
                        IDS.EdgeTypeRelated,
                        'Related To',
                        NODE.Concept(IDS.ConceptOpenAr),
                        NODE.Account('acc-rls-guard'),
                        0.8,
                    ),
                ],
                Accounts: [{ ID: 'acc-rls-guard', Name: 'RLS Guard Account' }],
                'MJ: Graph Permissions': [
                    {
                        ID: 'gp-analyst-canon-guard',
                        GraphID: IDS.GraphCanon,
                        UserID: analyst.ID,
                        RoleID: null,
                        PermissionLevel: 'Read',
                    },
                ],
            },
            specs,
        );

        const graphsEntity = fakeProvider.EntityByName('MJ: Graphs')!;
        vi.spyOn(graphsEntity, 'UserExemptFromRowLevelSecurity').mockReturnValue(false);
        vi.spyOn(graphsEntity, 'GetUserRowLevelSecurityInfo').mockReturnValue([
            new RowLevelSecurityFilterInfo({ ID: UI_ACCESSIBLE_GRAPHS_RLS_FILTER_ID, Name: 'UI: Accessible Graphs' }),
        ]);

        const edgeEntity = fakeProvider.EntityByName('MJ: Graph Edges')!;
        vi.spyOn(edgeEntity, 'UserExemptFromRowLevelSecurity').mockReturnValue(false);
        vi.spyOn(edgeEntity, 'GetUserRowLevelSecurityInfo').mockReturnValue([
            new RowLevelSecurityFilterInfo({ ID: GRAPH_ACCESSIBLE_EDGES_RLS_FILTER_ID, Name: 'Graph: Accessible Edges' }),
        ]);

        await GraphEngine.Instance.Config(true, analyst, fakeProvider);

        // 1. Stock provider only -> all 3 fast-paths stay active (skipping redundant RunView / FilterNodesForUser calls).
        removeGraphPermissionRegistrations();
        MJGlobal.Instance.ClassFactory.Register(
            PermissionProviderBase,
            GraphPermissionProvider,
            GRAPH_PERMISSION_PROVIDER_KEY,
        );
        expect(HasCustomGraphPermissionProvider()).toBe(false);

        fakeProvider.ReadLog = [];
        const stockResolved = await CanonGraphEngine.Instance.ResolveReadableActiveGraphs(
            ['MJ Canon', 'Member Network'],
            analyst,
            { Provider: fakeProvider },
        );
        expect(stockResolved.map((g) => g.ID)).toEqual([IDS.GraphCanon]);
        expect(fakeProvider.ReadsOf('MJ: Graphs')).toEqual([]);

        fakeProvider.ReadLog = [];
        const stockScoped = await CanonGraphEngine.Instance.GetGraphsForScopes([], analyst, {
            IncludeOrgWide: true,
            Provider: fakeProvider,
        });
        expect(stockScoped.map((g) => g.ID)).toEqual([IDS.GraphCanon]);
        // Only the initial org-wide scope query runs; FilterNodesForUser is skipped on the fast-path.
        expect(fakeProvider.ReadsOf('MJ: Graphs')).toHaveLength(1);

        fakeProvider.ReadLog = [];
        const stockSubgraphFirst = await GraphEngine.Instance.Subgraph(
            'MJ Canon',
            [NODE.Concept(IDS.ConceptOpenAr)],
            { Depth: 1 },
            analyst,
            fakeProvider,
        );
        expect(stockSubgraphFirst.Nodes.map((n) => n.RecordID)).toContain('acc-rls-guard');
        expect(fakeProvider.ReadsOf('MJ: Graph Edges')).toHaveLength(1);
        expect(fakeProvider.ReadsOf('MJ: Graph Edges')[0].MaxRows).toBe(100_000);

        // 2. Custom GraphPermissionProvider registered -> all 3 fast-paths MUST be bypassed so PreRunView hooks run.
        class PassthroughCustomGraphPermissionProvider extends GraphPermissionProvider {}
        MJGlobal.Instance.ClassFactory.Register(
            PermissionProviderBase,
            PassthroughCustomGraphPermissionProvider,
            GRAPH_PERMISSION_PROVIDER_KEY,
        );
        expect(HasCustomGraphPermissionProvider()).toBe(true);

        fakeProvider.ReadLog = [];
        const customResolved = await CanonGraphEngine.Instance.ResolveReadableActiveGraphs(
            ['MJ Canon', 'Member Network'],
            analyst,
            { Provider: fakeProvider },
        );
        expect(customResolved.map((g) => g.ID)).toEqual([IDS.GraphCanon]);
        expect(fakeProvider.ReadsOf('MJ: Graphs').length).toBeGreaterThan(0);

        fakeProvider.ReadLog = [];
        const customScoped = await CanonGraphEngine.Instance.GetGraphsForScopes([], analyst, {
            IncludeOrgWide: true,
            Provider: fakeProvider,
        });
        expect(customScoped.map((g) => g.ID)).toEqual([IDS.GraphCanon]);
        // Initial org-wide scope query PLUS FilterNodesForUser RunView on MJ: Graphs.
        expect(fakeProvider.ReadsOf('MJ: Graphs').length).toBeGreaterThan(1);

        fakeProvider.ReadLog = [];
        const customSubgraph = await GraphEngine.Instance.Subgraph(
            'MJ Canon',
            [NODE.Concept(IDS.ConceptOpenAr)],
            { Depth: 1 },
            analyst,
            fakeProvider,
        );
        expect(customSubgraph.Nodes.map((n) => n.RecordID)).toContain('acc-rls-guard');
        const customEdgeReads = fakeProvider.ReadsOf('MJ: Graph Edges');
        expect(customEdgeReads.length).toBeGreaterThan(0);
        expect(customEdgeReads[0].MaxRows).toBe(GRAPH_MAX_STORED_EDGES_PER_STEP);
        expect(customEdgeReads[0].UserID).toBe(analyst.ID);
    });

    it('throws a clear error from GetGraphPermissionProvider() if an unrelated PermissionProviderBase class is registered under GRAPH_PERMISSION_PROVIDER_KEY', () => {
        class UnrelatedPermissionProvider extends PermissionProviderBase {
            readonly DomainName = 'Unrelated';
            readonly Description = 'Does not extend GraphPermissionProvider';
            readonly SupportedGranteeTypes: GranteeType[] = ['User'];
            readonly SupportedActions: PermissionAction[] = ['Read'];
            readonly SupportsDeny = false;
            public async CheckPermission(): Promise<PermissionCheckResult> {
                return { Allowed: false, DomainName: this.DomainName, Reason: 'unrelated' };
            }
            public async GetUserResources(): Promise<NormalizedPermission[]> {
                return [];
            }
            public async GetResourcePermissions(): Promise<NormalizedPermission[]> {
                return [];
            }
            public async GetEffectivePermissions(): Promise<NormalizedPermission[]> {
                return [];
            }
        }

        removeGraphPermissionRegistrations();
        MJGlobal.Instance.ClassFactory.Register(
            PermissionProviderBase,
            UnrelatedPermissionProvider,
            GRAPH_PERMISSION_PROVIDER_KEY,
        );

        expect(() => GetGraphPermissionProvider()).toThrow(/does not extend GraphPermissionProvider/);
    });

    it('source guard: production packages never instantiate `new GraphPermissionProvider(` directly outside GraphPermissionProvider.ts', () => {
        const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../../');
        const packagesRoot = path.join(repoRoot, 'packages');
        const violations: string[] = [];

        const scanDir = (dir: string): void => {
            for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
                if (
                    entry.name === 'node_modules' ||
                    entry.name === 'dist' ||
                    entry.name === '__tests__' ||
                    entry.name === 'integration-test-suite'
                ) {
                    continue;
                }
                const fullPath = path.join(dir, entry.name);
                if (entry.isDirectory()) {
                    scanDir(fullPath);
                } else if (
                    entry.isFile() &&
                    entry.name.endsWith('.ts') &&
                    !entry.name.endsWith('.test.ts') &&
                    !entry.name.endsWith('.spec.ts') &&
                    !entry.name.endsWith('.d.ts') &&
                    entry.name !== 'GraphPermissionProvider.ts'
                ) {
                    const content = fs.readFileSync(fullPath, 'utf8');
                    if (content.includes('new GraphPermissionProvider(')) {
                        violations.push(path.relative(repoRoot, fullPath));
                    }
                }
            }
        };

        scanDir(packagesRoot);
        expect(violations).toEqual([]);
    });
});
