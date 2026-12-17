import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
    IMetadataProvider,
    PermissionAction,
    PermissionCheckResult,
    PermissionProviderBase,
    UserInfo,
} from '@memberjunction/core';
import { ClassRegistration, MJGlobal, RegisterClass, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    GraphPermissionProvider,
    GRAPH_PERMISSION_PROVIDER_KEY,
    GetGraphPermissionProvider,
} from '../../custom/PermissionProviders/GraphPermissionProvider';
import { GraphEngine } from '../../graph/GraphEngine';
import {
    CanonMetadataRows,
    FakeGraphProvider,
    IDS,
    MakeUser,
    StandardEntitySpecs,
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
        const resolved = GetGraphPermissionProvider();
        expect(resolved).toBeInstanceOf(GraphPermissionProvider);
        expect(resolved).toBeInstanceOf(DecoratorRegisteredTestGraphPermissionProvider);
    });

    it('falls back to the stock GraphPermissionProvider without throwing when no registration is present on @RequiresSubclass base', () => {
        removeGraphPermissionRegistrations();
        expect(MJGlobal.Instance.ClassFactory.GetAllRegistrations(PermissionProviderBase, GRAPH_PERMISSION_PROVIDER_KEY)).toEqual([]);

        const resolved = GetGraphPermissionProvider();
        expect(resolved).toBeInstanceOf(GraphPermissionProvider);
        expect(resolved).not.toBeInstanceOf(DecoratorRegisteredTestGraphPermissionProvider);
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
        const fakeProvider = new FakeGraphProvider().Reset(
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
});
