/**
 * @fileoverview End-to-end Tier 1 workspace-switch regression tests for CS3 Cycle 4 Finding F-1.
 *
 * Uses REAL `setupGraphQLClient`, REAL `GraphQLDataProvider` / `ProviderBase` (including the 30s
 * metadata refresh check throttle), REAL `StartupManager`, REAL `BaseEngine` / `BaseEngineRegistry`,
 * REAL `QueryEngine`, REAL `MentionAutocomplete`, and REAL `LoadEntities` / `LoadQueries` / `LoadAgents`
 * — mocking ONLY the low-level transport responses per server URL so that booting Workspace A,
 * signing out, switching to Workspace B, and signing in without an app relaunch proves that
 * metadata/entities, approved queries, and agents all switch cleanly to Workspace B.
 */

import { createRequire } from 'node:module';
import type React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface TestRendererInstance {
    readonly unmount: () => void;
}
interface TestRendererModule {
    readonly create: (element: React.ReactElement) => TestRendererInstance;
    readonly act: (cb: () => void | Promise<void>) => Promise<void>;
}

const localReq = createRequire(import.meta.url);
const expoRouterReq = createRequire(localReq.resolve('expo-router/package.json'));
const tlrnReq = createRequire(expoRouterReq.resolve('@testing-library/react-native/package.json'));
const TestRenderer = tlrnReq('react-test-renderer') as TestRendererModule;

const mocks = vi.hoisted(() => ({
    secureStoreValues: new Map<string, string>(),
    persistedOverride: null as string | null,
    unregisterDeviceToken: vi.fn(async () => true),
}));

vi.mock('react-native-svg', () => ({
    default: 'Svg',
    Svg: 'Svg',
    Circle: 'Circle',
    Path: 'Path',
    Polyline: 'Polyline',
    Rect: 'Rect',
}));

vi.mock('react-native-safe-area-context', () => ({
    SafeAreaView: 'SafeAreaView',
}));

vi.mock('expo-secure-store', () => ({
    getItemAsync: vi.fn(async (key: string) => mocks.secureStoreValues.get(key) ?? null),
    setItemAsync: vi.fn(async (key: string, value: string) => {
        mocks.secureStoreValues.set(key, value);
    }),
    deleteItemAsync: vi.fn(async (key: string) => {
        mocks.secureStoreValues.delete(key);
    }),
}));

vi.mock('expo-auth-session', () => ({
    AuthRequest: vi.fn(),
    exchangeCodeAsync: vi.fn(),
    makeRedirectUri: vi.fn(() => 'memberjunction://auth'),
    refreshAsync: vi.fn(),
    ResponseType: { Code: 'code' },
}));

vi.mock('expo-constants', () => ({
    default: {
        get expoConfig() {
            return {
                version: '1.0.0',
                extra: {
                    mjBrand: {
                        slug: 'mj-container',
                        displayName: 'MemberJunction',
                        api: {
                            defaultServerUrl: 'https://workspace-a.example.org',
                            allowServerSwitching: true,
                        },
                    },
                },
            };
        },
    },
}));

vi.mock('@/brand/tier1-server-persistence', () => ({
    LoadPersistedTier1ServerOverride: () => mocks.persistedOverride,
    SavePersistedTier1ServerOverride: (url: string) => {
        mocks.persistedOverride = url;
    },
    ClearPersistedTier1ServerOverride: () => {
        mocks.persistedOverride = null;
    },
}));

vi.mock('@/data/services/notifications', () => ({
    UnregisterDeviceToken: mocks.unregisterDeviceToken,
}));

vi.mock('@/data/services/inbox', () => ({
    LoadInboxThreadsFromMJ: vi.fn(async () => ({ Available: true, Error: null, Threads: [] })),
    LoadInboxThreadByIdFromMJ: vi.fn(async () => ({ Status: 'not_found', Thread: null })),
    CommitInboxTriageActionToMJ: vi.fn(async () => undefined),
}));

vi.mock('@/telemetry/boot-telemetry', () => ({
    SetTelemetryAuthTokenProvider: vi.fn(),
}));

vi.mock('@/telemetry/crash-telemetry', () => ({
    CrashTelemetry: { Instance: { SetUser: vi.fn() } },
}));

vi.mock('@/components/home/approvals-store', () => ({
    MobileApprovalsStore: { Instance: { Reset: vi.fn() } },
}));

import {
    BaseEngineRegistry,
    EntityInfo,
    LocalCacheManager,
    Metadata,
    StartupManager,
    UserInfo,
    type AllMetadata,
    type DatasetStatusResultType,
    type RunViewParams,
    type RunViewResult,
    type RunViewWithCacheCheckParams,
    type RunViewsWithCacheCheckResponse,
} from '@memberjunction/core';
import { QueryEngine } from '@memberjunction/core-entities';
import { GraphQLDataProvider } from '@memberjunction/graphql-dataprovider';
import { GetGlobalObjectStore } from '@memberjunction/global';
import { LoadAgents } from '@/data/services/agents';
import { LoadEntities, LoadQueries } from '@/data/services/explorer';
import { ResetMentionCaches } from '@/data/mention-display';
import {
    GetMobileLocalStorageProvider,
    MJProviderRoot,
    ResetLastCompletedBootIdentityForTesting,
    UseMJ,
} from '@/providers/mj-provider';

type MJContextSnapshot = ReturnType<typeof UseMJ>;

interface WorkspaceFixture {
    readonly ServerHost: string;
    readonly UserId: string;
    readonly UserName: string;
    readonly DomainEntityName: string;
    readonly DomainEntityDisplayName: string;
    readonly QueryId: string;
    readonly QueryName: string;
    readonly AgentId: string;
    readonly AgentName: string;
}

const WORKSPACE_A: WorkspaceFixture = {
    ServerHost: 'workspace-a.example.org',
    UserId: '11111111-1111-1111-1111-111111111111',
    UserName: 'Alice Workspace A',
    DomainEntityName: 'WorkspaceA_Orders',
    DomainEntityDisplayName: 'Workspace A Orders',
    QueryId: 'aaaa1111-1111-1111-1111-111111111111',
    QueryName: 'Workspace A Revenue',
    AgentId: 'a9001111-1111-1111-1111-111111111111',
    AgentName: 'Alpha Agent A',
};

const WORKSPACE_B: WorkspaceFixture = {
    ServerHost: 'workspace-b.example.org',
    UserId: '22222222-2222-2222-2222-222222222222',
    UserName: 'Bob Workspace B',
    DomainEntityName: 'WorkspaceB_Members',
    DomainEntityDisplayName: 'Workspace B Members',
    QueryId: 'bbbb2222-2222-2222-2222-222222222222',
    QueryName: 'Workspace B Memberships',
    AgentId: 'b9002222-2222-2222-2222-222222222222',
    AgentName: 'Beta Agent B',
};

const WORKSPACE_A_USER2: WorkspaceFixture = {
    ...WORKSPACE_A,
    UserId: '33333333-3333-3333-3333-333333333333',
    UserName: 'Cara Second User',
    QueryId: 'cccc3333-3333-3333-3333-333333333333',
    QueryName: 'Cara Restricted Forecast',
    AgentId: 'c9003333-3333-3333-3333-333333333333',
    AgentName: 'Cara Agent C',
};

const ROLE_ID = '99999999-9999-9999-9999-999999999999';

function makeEntityInfo(
    provider: GraphQLDataProvider,
    id: string,
    name: string,
    displayName: string,
    schemaName: string,
    extraFieldNames: readonly string[] = [],
): EntityInfo {
    const baseFields = [
        {
            ID: `${id.slice(0, 8)}-0000-0000-0000-000000000001`,
            EntityID: id,
            Name: 'ID',
            DisplayName: 'ID',
            Type: 'uniqueidentifier',
            IsPrimaryKey: true,
            IsUnique: true,
            AllowsNull: false,
            Sequence: 1,
        },
        {
            ID: `${id.slice(0, 8)}-0000-0000-0000-000000000002`,
            EntityID: id,
            Name: 'Name',
            DisplayName: 'Name',
            Type: 'nvarchar',
            IsPrimaryKey: false,
            IsNameField: true,
            AllowsNull: true,
            Sequence: 2,
        },
    ];
    const extraFields = extraFieldNames.map((fieldName, idx) => ({
        ID: `${id.slice(0, 8)}-0000-0000-0000-00000000${String(idx + 10).padStart(4, '0')}`,
        EntityID: id,
        Name: fieldName,
        DisplayName: fieldName,
        Type: fieldName === 'IsRestricted' ? 'bit' : 'nvarchar',
        IsPrimaryKey: false,
        IsNameField: false,
        AllowsNull: true,
        Sequence: idx + 3,
    }));

    return new EntityInfo(
        {
            ID: id,
            Name: name,
            DisplayName: displayName,
            Description: `${displayName} entity`,
            BaseTable: name.replace(/[^a-zA-Z0-9_]/g, ''),
            BaseView: `vw${name.replace(/[^a-zA-Z0-9_]/g, '')}`,
            SchemaName: schemaName,
            AllowUserSearchAPI: true,
            IncludeInAPI: true,
            EntityFields: [...baseFields, ...extraFields],
            EntityPermissions: [
                {
                    ID: `${id.slice(0, 8)}-0000-0000-0000-000000000099`,
                    EntityID: id,
                    RoleID: ROLE_ID,
                    CanRead: true,
                    CanCreate: true,
                    CanUpdate: true,
                    CanDelete: true,
                },
            ],
            EntityRelationships: [],
        },
        provider,
    );
}

function makeUserInfo(provider: GraphQLDataProvider, fixture: WorkspaceFixture): UserInfo {
    return new UserInfo(provider, {
        ID: fixture.UserId,
        Name: fixture.UserName,
        Email: `${fixture.UserId}@example.org`,
        IsActive: true,
        Type: 'User',
        UserRoles: [{ RoleID: ROLE_ID, Role: 'UI' }],
    });
}

const CORE_ENGINE_ENTITY_NAMES: readonly string[] = [
    'MJ: AI Agent Actions',
    'MJ: AI Agent Categories',
    'MJ: AI Agent Channels',
    'MJ: AI Agent Client Tools',
    'MJ: AI Agent Co Agents',
    'MJ: AI Agent Configurations',
    'MJ: AI Agent Data Sources',
    'MJ: AI Agent Examples',
    'MJ: AI Agent Modalities',
    'MJ: AI Agent Note Types',
    'MJ: AI Agent Notes',
    'MJ: AI Agent Permissions',
    'MJ: AI Agent Personas',
    'MJ: AI Agent Prompts',
    'MJ: AI Agent Relationships',
    'MJ: AI Agent Request Types',
    'MJ: AI Agent Skills',
    'MJ: AI Agent Step Paths',
    'MJ: AI Agent Step Types',
    'MJ: AI Agent Steps',
    'MJ: AI Agent Types',
    'MJ: AI Client Tool Definitions',
    'MJ: AI Configuration Params',
    'MJ: AI Configurations',
    'MJ: AI Credential Bindings',
    'MJ: AI Modalities',
    'MJ: AI Model Costs',
    'MJ: AI Model Modalities',
    'MJ: AI Model Personas',
    'MJ: AI Model Price Types',
    'MJ: AI Model Price Unit Types',
    'MJ: AI Model Types',
    'MJ: AI Model Vendors',
    'MJ: AI Models',
    'MJ: AI Persona Vendors',
    'MJ: AI Personas',
    'MJ: AI Privacy Requirements',
    'MJ: AI Prompt Categories',
    'MJ: AI Prompt Models',
    'MJ: AI Prompt Types',
    'MJ: AI Prompts',
    'MJ: AI Result Cache',
    'MJ: AI Skill Actions',
    'MJ: AI Skill Permissions',
    'MJ: AI Skill Sub Agents',
    'MJ: AI Skills',
    'MJ: AI Usage Types',
    'MJ: AI Vendor Agreement Credentials',
    'MJ: AI Vendor Agreement Terms',
    'MJ: AI Vendor Agreements',
    'MJ: AI Vendor Type Definitions',
    'MJ: AI Vendors',
    'MJ: Scoped Prompt Configs',
    'MJ: Scoped Prompt Parts',
    'MJ: Vector Databases',
    'MJ: Vector Indexes',
    'MJ: Query Categories',
    'MJ: Query Dependencies',
    'MJ: Query Entities',
    'MJ: Query Fields',
    'MJ: Query Parameters',
    'MJ: Query Permissions',
    'MJ: Query SQLs',
    'MJ: SQL Dialects',
    'MJ: Application Roles',
    'MJ: Application Settings',
    'MJ: User Applications',
    'MJ: User Favorites',
    'MJ: User Notification Preferences',
    'MJ: User Notification Types',
    'MJ: User Notifications',
    'MJ: User Record Logs',
    'MJ: User Settings',
    'MJ: Workspaces',
];

function makeMetadataPayload(
    provider: GraphQLDataProvider,
    fixture: WorkspaceFixture,
): AllMetadata {
    const entities: EntityInfo[] = [
        makeEntityInfo(
            provider,
            'e1000000-0000-0000-0000-000000000001',
            'MJ: AI Agents',
            'AI Agents',
            '__mj',
            ['Description', 'Status', 'ParentID', 'InvocationMode', 'InstantiationMode', 'IsRestricted'],
        ),
        makeEntityInfo(
            provider,
            'e1000000-0000-0000-0000-000000000002',
            'MJ: Queries',
            'Queries',
            '__mj',
            ['Description', 'Status', 'CategoryID'],
        ),
        ...CORE_ENGINE_ENTITY_NAMES.map((entityName, idx) =>
            makeEntityInfo(
                provider,
                `e1000000-0000-0000-0000-${String(idx + 10).padStart(12, '0')}`,
                entityName,
                entityName.replace(/^MJ:\s*/, ''),
                '__mj',
                ['Status', 'UserID'],
            ),
        ),
        makeEntityInfo(
            provider,
            fixture === WORKSPACE_B
                ? 'e2000000-0000-0000-0000-000000000002'
                : 'e2000000-0000-0000-0000-000000000001',
            fixture.DomainEntityName,
            fixture.DomainEntityDisplayName,
            'dbo',
        ),
    ];

    return {
        CurrentUser: makeUserInfo(provider, fixture),
        AllEntities: entities,
        Applications: [],
        Roles: [{ ID: ROLE_ID, Name: 'UI', Description: 'UI role' }],
        Authorizations: [],
        RowLevelSecurityFilters: [],
        AuditLogTypes: [],
        Queries: [],
        QueryFields: [],
        QueryCategories: [],
        QueryPermissions: [],
        QueryEntities: [],
        QueryParameters: [],
        Libraries: [],
        ExplorerNavigationItems: [],
        LatestRemoteMetadata: new Date(),
    } as unknown as AllMetadata;
}

function resolveFixtureForProvider(provider: GraphQLDataProvider): WorkspaceFixture {
    const url = provider.ConfigData?.URL ?? '';
    const token = provider.ConfigData?.Token ?? '';
    if (url.includes(WORKSPACE_B.ServerHost)) {
        return WORKSPACE_B;
    }
    if (token === 'token-a-user2') {
        return WORKSPACE_A_USER2;
    }
    return WORKSPACE_A;
}

function makeQueryRecord(fixture: WorkspaceFixture): Record<string, unknown> {
    return {
        ID: fixture.QueryId,
        Name: fixture.QueryName,
        Description: `Approved query from ${fixture.ServerHost}`,
        Status: 'Approved',
        CategoryID: null,
        CategoryEntity: null,
        QueryParameters: [],
        UserHasRunPermissions: () => true,
    };
}

function makeAgentRecord(fixture: WorkspaceFixture): Record<string, unknown> {
    return {
        ID: fixture.AgentId,
        Name: fixture.AgentName,
        Description: `Agent from ${fixture.ServerHost}`,
        Status: 'Active',
        ParentID: null,
        InvocationMode: 'Any',
        InstantiationMode: 'Optional',
        IsRestricted: false,
    };
}

function makeEveryoneGrant(fixture: WorkspaceFixture): Record<string, string | boolean | null> {
    return {
        ID: `${fixture.AgentId}-everyone`,
        AgentID: fixture.AgentId,
        Type: 'Everyone',
        RoleID: null,
        UserID: null,
        CanView: true,
        CanRun: true,
        CanInstantiate: false,
        CanEdit: false,
        CanDelete: false,
    };
}

function runViewForFixture(fixture: WorkspaceFixture, params: RunViewParams): RunViewResult {
    const entityName = params.EntityName ?? '';
    if (entityName === 'MJ: Queries') {
        return {
            Success: true,
            Results: [makeQueryRecord(fixture)],
            RowCount: 1,
            TotalRowCount: 1,
            ExecutionTime: 1,
            ErrorMessage: '',
            UserViewRunID: '',
        };
    }
    if (entityName === 'MJ: AI Agent Permissions') {
        // Agents need an explicit grant to be visible; the fixture agent is open to every signed-in user.
        return {
            Success: true,
            Results: [makeEveryoneGrant(fixture)],
            RowCount: 1,
            TotalRowCount: 1,
            ExecutionTime: 1,
            ErrorMessage: '',
            UserViewRunID: '',
        };
    }
    if (entityName === 'MJ: AI Agents') {
        return {
            Success: true,
            Results: [makeAgentRecord(fixture)],
            RowCount: 1,
            TotalRowCount: 1,
            ExecutionTime: 1,
            ErrorMessage: '',
            UserViewRunID: '',
        };
    }
    return {
        Success: true,
        Results: [],
        RowCount: 0,
        TotalRowCount: 0,
        ExecutionTime: 1,
        ErrorMessage: '',
        UserViewRunID: '',
    };
}

async function flushAsyncWork(turns: number = 12): Promise<void> {
    for (let i = 0; i < turns; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
    }
}

async function waitForStatus(
    stateRef: { current: MJContextSnapshot | null },
    expected: MJContextSnapshot['status'],
    timeoutMs: number = 4000,
): Promise<void> {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        if (stateRef.current?.status === expected) {
            return;
        }
        await TestRenderer.act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 10));
        });
    }
    throw new Error(
        `Timed out waiting for MJProvider status="${expected}" (current="${stateRef.current?.status}", error="${stateRef.current?.error?.message ?? ''}")`,
    );
}

function resetRegisteredEnginesForTestIsolation(): void {
    for (const rawEngine of BaseEngineRegistry.Instance.GetAllEngines()) {
        const eng = rawEngine as {
            _loaded?: boolean;
            _dataMap?: Map<string, unknown>;
            _provider?: unknown;
            _contextUser?: unknown;
            _agents?: unknown[];
            _queries?: unknown[];
        } | null;
        if (eng && typeof eng === 'object') {
            eng._loaded = false;
            eng._dataMap?.clear?.();
            eng._provider = undefined;
            eng._contextUser = undefined;
            if (Array.isArray(eng._agents)) eng._agents = [];
            if (Array.isArray(eng._queries)) eng._queries = [];
        }
    }
    BaseEngineRegistry.Instance.Reset();
}

describe('MJProviderRoot Tier 1 workspace & user switching with real SetupGraphQLClient/StartupManager/Engines (Cycle 4 F-1)', () => {
    let getAllMetadataSpy: ReturnType<typeof vi.spyOn>;
    let getCurrentUserSpy: ReturnType<typeof vi.spyOn>;
    let datasetStatusSpy: ReturnType<typeof vi.spyOn>;
    let internalRunViewSpy: ReturnType<typeof vi.spyOn>;
    let internalRunViewsSpy: ReturnType<typeof vi.spyOn>;
    let runViewsWithCacheCheckSpy: ReturnType<typeof vi.spyOn>;
    let executeGqlSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(async () => {
        mocks.secureStoreValues.clear();
        mocks.persistedOverride = null;
        mocks.unregisterDeviceToken.mockClear();
        ResetLastCompletedBootIdentityForTesting();
        ResetMentionCaches();
        resetRegisteredEnginesForTestIsolation();
        StartupManager.Instance.Reset();
        GetMobileLocalStorageProvider().ClearAll();
        // Clear any leftover global GraphQLDataProvider / Metadata.Provider singletons between tests.
        const g = GetGlobalObjectStore();
        if (g) {
            delete g['___SINGLETON__GraphQLDataProvider'];
        }

        // Stub ONLY the GraphQL transport boundary on GraphQLDataProvider.prototype so the
        // real SetupGraphQLClient, ProviderBase (including its 30s throttle), StartupManager,
        // BaseEngine/BaseEngineRegistry, QueryEngine, AIEngineBase, and MentionAutocomplete run.
        const proto = GraphQLDataProvider.prototype as unknown as {
            GetAllMetadata: (providerToUse?: unknown, bypassCache?: boolean) => Promise<AllMetadata>;
            GetCurrentUser: () => Promise<UserInfo>;
            GetDatasetStatusByName: (name: string) => Promise<DatasetStatusResultType>;
            InternalRunView: (params: RunViewParams) => Promise<RunViewResult>;
            InternalRunViews: (params: RunViewParams[]) => Promise<RunViewResult[]>;
            RunViewsWithCacheCheck: (
                params: RunViewWithCacheCheckParams[],
            ) => Promise<RunViewsWithCacheCheckResponse>;
            ExecuteGQL: () => Promise<Record<string, unknown>>;
        };

        getAllMetadataSpy = vi.spyOn(proto, 'GetAllMetadata').mockImplementation(async function (
            this: GraphQLDataProvider,
        ) {
            return makeMetadataPayload(this, resolveFixtureForProvider(this));
        });

        getCurrentUserSpy = vi.spyOn(proto, 'GetCurrentUser').mockImplementation(async function (
            this: GraphQLDataProvider,
        ) {
            return makeUserInfo(this, resolveFixtureForProvider(this));
        });

        datasetStatusSpy = vi.spyOn(proto, 'GetDatasetStatusByName').mockImplementation(async (name: string) => ({
            DatasetID: 'ds-meta',
            DatasetName: name,
            Success: true,
            Status: 'OK',
            LatestUpdateDate: new Date('2026-12-25T00:00:00Z'),
            EntityUpdateDates: [],
        }));

        internalRunViewSpy = vi.spyOn(proto, 'InternalRunView').mockImplementation(async function (
            this: GraphQLDataProvider,
            params: RunViewParams,
        ) {
            return runViewForFixture(resolveFixtureForProvider(this), params);
        });

        internalRunViewsSpy = vi.spyOn(proto, 'InternalRunViews').mockImplementation(async function (
            this: GraphQLDataProvider,
            params: RunViewParams[],
        ) {
            const fixture = resolveFixtureForProvider(this);
            return params.map((p) => runViewForFixture(fixture, p));
        });

        runViewsWithCacheCheckSpy = vi.spyOn(proto, 'RunViewsWithCacheCheck').mockImplementation(async function (
            this: GraphQLDataProvider,
            params: RunViewWithCacheCheckParams[],
        ) {
            const fixture = resolveFixtureForProvider(this);
            return {
                success: true,
                results: params.map((item, viewIndex) => {
                    const res = runViewForFixture(fixture, item.params);
                    return {
                        viewIndex,
                        status: 'stale' as const,
                        results: res.Results,
                        maxUpdatedAt: new Date().toISOString(),
                        rowCount: res.RowCount,
                    };
                }),
            };
        });

        executeGqlSpy = vi.spyOn(proto, 'ExecuteGQL').mockResolvedValue({});

        vi.stubGlobal(
            'fetch',
            vi.fn(async (input: RequestInfo | URL) => {
                const urlStr = typeof input === 'string' ? input : input.toString();
                if (urlStr.includes('/auth/login-screen')) {
                    const isB = urlStr.includes(WORKSPACE_B.ServerHost);
                    return new Response(
                        JSON.stringify({
                            displayName: isB ? 'Workspace B Org' : 'Workspace A Org',
                            slug: isB ? 'workspace-b' : 'workspace-a',
                        }),
                        { status: 200, headers: { 'content-type': 'application/json' } },
                    );
                }
                if (urlStr.includes('/auth/providers')) {
                    return new Response(JSON.stringify({ providers: [] }), {
                        status: 200,
                        headers: { 'content-type': 'application/json' },
                    });
                }
                return new Response(JSON.stringify({}), {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                });
            }),
        );
    });

    afterEach(async () => {
        // Metadata is saved to the local cache a moment after each boot. Drop that save here: landing during a later
        // test, it would let that test boot from cache instead of calling GetAllMetadata.
        const provider = Metadata.Provider;
        if (provider instanceof GraphQLDataProvider) {
            provider.CancelPendingMetadataStorageSave();
            await provider.FlushPendingMetadataStorageSave();
        }
        getAllMetadataSpy?.mockRestore();
        getCurrentUserSpy?.mockRestore();
        datasetStatusSpy?.mockRestore();
        internalRunViewSpy?.mockRestore();
        internalRunViewsSpy?.mockRestore();
        runViewsWithCacheCheckSpy?.mockRestore();
        executeGqlSpy?.mockRestore();
        ResetLastCompletedBootIdentityForTesting();
        ResetMentionCaches();
        resetRegisteredEnginesForTestIsolation();
        StartupManager.Instance.Reset();
        if (LocalCacheManager.Instance.IsInitialized) {
            await LocalCacheManager.Instance.ClearAll().catch(() => undefined);
        }
    });

    it('reloads metadata, QueryEngine, AIEngineBase, and MentionAutocomplete when signing out of Workspace A, switching to Workspace B, and signing in without an app relaunch', async () => {
        const stateRef: { current: MJContextSnapshot | null } = { current: null };
        function Probe() {
            stateRef.current = UseMJ();
            return null;
        }

        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(
                <MJProviderRoot>
                    <Probe />
                </MJProviderRoot>,
            );
            await flushAsyncWork();
        });

        await waitForStatus(stateRef, 'no-token');

        // 1. Boot Workspace A via real setupGraphQLClient + StartupManager + QueryEngine + AIEngineBase
        await TestRenderer.act(async () => {
            await stateRef.current!.setDevToken('token-a');
            await flushAsyncWork();
        });
        await waitForStatus(stateRef, 'ready');

        // Ensure QueryEngine is loaded (either via StartupManager or explicitly) and load agents via MentionAutocomplete.
        await QueryEngine.Instance.Config(false, Metadata.Provider.CurrentUser, Metadata.Provider);
        const agentsA = await LoadAgents();
        const queriesA = LoadQueries();
        const entitiesA = LoadEntities();

        expect(entitiesA.map((e) => e.name)).toContain(WORKSPACE_A.DomainEntityName);
        expect(entitiesA.map((e) => e.name)).not.toContain(WORKSPACE_B.DomainEntityName);
        expect(queriesA.map((q) => q.name)).toEqual([WORKSPACE_A.QueryName]);
        expect(agentsA.map((a) => a.name)).toEqual([WORKSPACE_A.AgentName]);

        // 2. Sign out of Workspace A without restarting the process
        await TestRenderer.act(async () => {
            await stateRef.current!.signOut();
            await flushAsyncWork();
        });
        await waitForStatus(stateRef, 'no-token');

        // 3. Switch Tier 1 workspace to Workspace B (still inside the 30s ProviderBase refresh throttle!)
        await TestRenderer.act(async () => {
            await stateRef.current!.refreshRuntimeBrandAndPolicy(`https://${WORKSPACE_B.ServerHost}`);
            await flushAsyncWork();
        });
        expect(stateRef.current?.activeServerUrl).toContain(WORKSPACE_B.ServerHost);

        // 4. Sign in on Workspace B — must bypass 30s metadata throttle and reload all cached engines
        await TestRenderer.act(async () => {
            await stateRef.current!.setDevToken('token-b');
            await flushAsyncWork();
        });
        await waitForStatus(stateRef, 'ready');

        const entitiesB = LoadEntities();
        const queriesB = LoadQueries();
        const agentsB = await LoadAgents();

        expect(entitiesB.map((e) => e.name)).toContain(WORKSPACE_B.DomainEntityName);
        expect(entitiesB.map((e) => e.name)).not.toContain(WORKSPACE_A.DomainEntityName);
        expect(queriesB.map((q) => q.name)).toEqual([WORKSPACE_B.QueryName]);
        expect(agentsB.map((a) => a.name)).toEqual([WORKSPACE_B.AgentName]);

        await TestRenderer.act(async () => {
            renderer.unmount();
        });
    });

    it('reloads loaded engines and mention caches when a different user signs into the same workspace without an app relaunch', async () => {
        const stateRef: { current: MJContextSnapshot | null } = { current: null };
        function Probe() {
            stateRef.current = UseMJ();
            return null;
        }

        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(
                <MJProviderRoot>
                    <Probe />
                </MJProviderRoot>,
            );
            await flushAsyncWork();
        });
        await waitForStatus(stateRef, 'no-token');

        // Boot User 1 on Workspace A
        await TestRenderer.act(async () => {
            await stateRef.current!.setDevToken('token-a-user1');
            await flushAsyncWork();
        });
        await waitForStatus(stateRef, 'ready');

        await QueryEngine.Instance.Config(false, Metadata.Provider.CurrentUser, Metadata.Provider);
        expect((await LoadAgents()).map((a) => a.name)).toEqual([WORKSPACE_A.AgentName]);
        expect(LoadQueries().map((q) => q.name)).toEqual([WORKSPACE_A.QueryName]);

        // Sign out and sign in as User 2 on the SAME server
        await TestRenderer.act(async () => {
            await stateRef.current!.signOut();
            await flushAsyncWork();
        });
        await waitForStatus(stateRef, 'no-token');

        await TestRenderer.act(async () => {
            await stateRef.current!.setDevToken('token-a-user2');
            await flushAsyncWork();
        });
        await waitForStatus(stateRef, 'ready');

        expect(Metadata.Provider.CurrentUser?.ID).toBe(WORKSPACE_A_USER2.UserId);
        expect(LoadQueries().map((q) => q.name)).toEqual([WORKSPACE_A_USER2.QueryName]);
        expect((await LoadAgents()).map((a) => a.name)).toEqual([WORKSPACE_A_USER2.AgentName]);

        await TestRenderer.act(async () => {
            renderer.unmount();
        });
    });

    it('F-1a: forces full reload on Workspace B after first boot on A is cancelled by signOut and A resolves late in the background', async () => {
        // Hold A's first GetAllMetadata inside setupGraphQLClient until after signOut() cancels the boot.
        let releaseFirstBootA!: () => void;
        let heldOnce = false;
        const originalGetAllMetadata = getAllMetadataSpy.getMockImplementation()!;
        getAllMetadataSpy.mockImplementation(async function (this: GraphQLDataProvider) {
            const fixture = resolveFixtureForProvider(this);
            if (fixture === WORKSPACE_A && !heldOnce) {
                heldOnce = true;
                await new Promise<void>((resolve) => {
                    releaseFirstBootA = resolve;
                });
            }
            return originalGetAllMetadata.call(this);
        });

        const stateRef: { current: MJContextSnapshot | null } = { current: null };
        function Probe() {
            stateRef.current = UseMJ();
            return null;
        }

        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(
                <MJProviderRoot>
                    <Probe />
                </MJProviderRoot>,
            );
            await flushAsyncWork();
        });
        await waitForStatus(stateRef, 'no-token');

        // Start cold-start boot on Workspace A (blocks inside GetAllMetadata).
        let bootAPromise!: Promise<void>;
        await TestRenderer.act(async () => {
            bootAPromise = stateRef.current!.setDevToken('token-a');
            await flushAsyncWork();
        });
        expect(stateRef.current?.status).toBe('loading');

        // User taps "Clear tokens & sign in again" (signOut) before A finishes.
        await TestRenderer.act(async () => {
            await stateRef.current!.signOut();
            await flushAsyncWork();
        });
        await waitForStatus(stateRef, 'no-token');

        // Now A's abandoned setupGraphQLClient completes in the background and populates A's metadata & engines!
        await TestRenderer.act(async () => {
            releaseFirstBootA();
            await bootAPromise;
            await flushAsyncWork();
        });
        await QueryEngine.Instance.Config(false, Metadata.Provider.CurrentUser, Metadata.Provider);
        expect(LoadQueries().map((q) => q.name)).toEqual([WORKSPACE_A.QueryName]);
        expect(stateRef.current?.status).toBe('no-token');

        // Switch to Workspace B and sign in -> dirty flag MUST force Refresh + engine reload even though lastCompletedBootIdentity is null!
        await TestRenderer.act(async () => {
            await stateRef.current!.refreshRuntimeBrandAndPolicy(`https://${WORKSPACE_B.ServerHost}`);
            await flushAsyncWork();
        });
        await TestRenderer.act(async () => {
            await stateRef.current!.setDevToken('token-b');
            await flushAsyncWork();
        });
        await waitForStatus(stateRef, 'ready');

        expect(LoadEntities().map((e) => e.name)).toContain(WORKSPACE_B.DomainEntityName);
        expect(LoadEntities().map((e) => e.name)).not.toContain(WORKSPACE_A.DomainEntityName);
        expect(LoadQueries().map((q) => q.name)).toEqual([WORKSPACE_B.QueryName]);
        expect((await LoadAgents()).map((a) => a.name)).toEqual([WORKSPACE_B.AgentName]);

        await TestRenderer.act(async () => {
            renderer.unmount();
        });
    });

    it('F-1b: forces full reload on Workspace B after Workspace A setupGraphQLClient times out', async () => {
        try {
            let releaseTimedOutA!: () => void;
            let notifyReachedHook!: () => void;
            const reachedHook = new Promise<void>((resolve) => {
                notifyReachedHook = resolve;
            });
            let timedOutOnce = false;
            const originalGetAllMetadata = getAllMetadataSpy.getMockImplementation()!;
            getAllMetadataSpy.mockImplementation(async function (this: GraphQLDataProvider) {
                const fixture = resolveFixtureForProvider(this);
                if (fixture === WORKSPACE_A && !timedOutOnce) {
                    timedOutOnce = true;
                    notifyReachedHook();
                    await new Promise<void>((resolve) => {
                        releaseTimedOutA = resolve;
                    });
                }
                return originalGetAllMetadata.call(this);
            });

            const stateRef: { current: MJContextSnapshot | null } = { current: null };
            function Probe() {
                stateRef.current = UseMJ();
                return null;
            }

            let renderer!: TestRendererInstance;
            await TestRenderer.act(async () => {
                renderer = TestRenderer.create(
                    <MJProviderRoot>
                        <Probe />
                    </MJProviderRoot>,
                );
                await flushAsyncWork();
            });
            await waitForStatus(stateRef, 'no-token');

            // Enable fake timers only around the 15s setupGraphQLClient timeout window.
            vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
            let bootAPromise!: Promise<void>;
            await TestRenderer.act(async () => {
                bootAPromise = stateRef.current!.setDevToken('token-a');
                await Promise.race([
                    reachedHook,
                    (async () => {
                        while (!timedOutOnce) {
                            await vi.advanceTimersByTimeAsync(25);
                        }
                    })(),
                ]);
            });
            expect(timedOutOnce).toBe(true);

            await TestRenderer.act(async () => {
                await vi.advanceTimersByTimeAsync(15_500);
                await bootAPromise;
            });
            vi.useRealTimers();

            expect(stateRef.current?.status).toBe('error');
            expect(stateRef.current?.error?.message).toContain('timed out');

            // A's abandoned promise eventually resolves in the background and populates A's engines.
            await TestRenderer.act(async () => {
                releaseTimedOutA();
                await flushAsyncWork();
            });
            await QueryEngine.Instance.Config(false, Metadata.Provider.CurrentUser, Metadata.Provider);
            expect(LoadQueries().map((q) => q.name)).toEqual([WORKSPACE_A.QueryName]);

            // Sign out, switch to Workspace B, and sign in cleanly.
            await TestRenderer.act(async () => {
                await stateRef.current!.signOut();
                await stateRef.current!.refreshRuntimeBrandAndPolicy(`https://${WORKSPACE_B.ServerHost}`);
                await stateRef.current!.setDevToken('token-b');
                await flushAsyncWork();
            });
            await waitForStatus(stateRef, 'ready');

            expect(LoadEntities().map((e) => e.name)).toContain(WORKSPACE_B.DomainEntityName);
            expect(LoadEntities().map((e) => e.name)).not.toContain(WORKSPACE_A.DomainEntityName);
            expect(LoadQueries().map((q) => q.name)).toEqual([WORKSPACE_B.QueryName]);
            expect((await LoadAgents()).map((a) => a.name)).toEqual([WORKSPACE_B.AgentName]);

            await TestRenderer.act(async () => {
                renderer.unmount();
            });
        } finally {
            vi.useRealTimers();
        }
    });

    it('F-1c: A ready -> B cancelled during engine reload -> return to A forces reload so A never shows B engine data', async () => {
        const stateRef: { current: MJContextSnapshot | null } = { current: null };
        function Probe() {
            stateRef.current = UseMJ();
            return null;
        }

        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(
                <MJProviderRoot>
                    <Probe />
                </MJProviderRoot>,
            );
            await flushAsyncWork();
        });
        await waitForStatus(stateRef, 'no-token');

        // 1. Complete boot on Workspace A and populate QueryEngine + AIEngineBase
        await TestRenderer.act(async () => {
            await stateRef.current!.setDevToken('token-a');
            await flushAsyncWork();
        });
        await waitForStatus(stateRef, 'ready');
        await QueryEngine.Instance.Config(false, Metadata.Provider.CurrentUser, Metadata.Provider);
        expect(LoadQueries().map((q) => q.name)).toEqual([WORKSPACE_A.QueryName]);
        expect((await LoadAgents()).map((a) => a.name)).toEqual([WORKSPACE_A.AgentName]);

        // 2. Sign out and switch to Workspace B, pausing B mid-way through engine reload!
        await TestRenderer.act(async () => {
            await stateRef.current!.signOut();
            await stateRef.current!.refreshRuntimeBrandAndPolicy(`https://${WORKSPACE_B.ServerHost}`);
            await flushAsyncWork();
        });

        let releaseMidReloadB!: () => void;
        let pausedBReload = false;
        const origInternalRunViews = internalRunViewsSpy.getMockImplementation()!;
        const origRunViewsCache = runViewsWithCacheCheckSpy.getMockImplementation()!;
        const pauseOnBAgent = async () => {
            if (!pausedBReload) {
                pausedBReload = true;
                await new Promise<void>((resolve) => {
                    releaseMidReloadB = resolve;
                });
            }
        };
        internalRunViewsSpy.mockImplementation(async function (this: GraphQLDataProvider, params: RunViewParams[]) {
            const fixture = resolveFixtureForProvider(this);
            if (fixture === WORKSPACE_B && params.some((p) => p.EntityName === 'MJ: AI Agents')) {
                await pauseOnBAgent();
            }
            return origInternalRunViews.call(this, params);
        });
        runViewsWithCacheCheckSpy.mockImplementation(async function (
            this: GraphQLDataProvider,
            params: RunViewWithCacheCheckParams[],
        ) {
            const fixture = resolveFixtureForProvider(this);
            if (fixture === WORKSPACE_B && params.some((p) => p.params.EntityName === 'MJ: AI Agents')) {
                await pauseOnBAgent();
            }
            return origRunViewsCache.call(this, params);
        });

        let bootBPromise!: Promise<void>;
        await TestRenderer.act(async () => {
            bootBPromise = stateRef.current!.setDevToken('token-b');
            await flushAsyncWork(20);
        });
        expect(pausedBReload).toBe(true);

        // Cancel B mid-reload via signOut (leaving QueryEngine already populated with B's queries!)
        await TestRenderer.act(async () => {
            await stateRef.current!.signOut();
            releaseMidReloadB();
            await bootBPromise;
            await flushAsyncWork();
        });
        await waitForStatus(stateRef, 'no-token');
        // Verify B's partial reload actually polluted QueryEngine before returning to A
        expect(LoadQueries().map((q) => q.name)).toEqual([WORKSPACE_B.QueryName]);

        // 3. Return to Workspace A (same identity as lastCompletedBootIdentity!) -> dirty flag MUST force reload back to A!
        await TestRenderer.act(async () => {
            await stateRef.current!.refreshRuntimeBrandAndPolicy(`https://${WORKSPACE_A.ServerHost}`);
            await stateRef.current!.setDevToken('token-a');
            await flushAsyncWork();
        });
        await waitForStatus(stateRef, 'ready');

        expect(LoadEntities().map((e) => e.name)).toContain(WORKSPACE_A.DomainEntityName);
        expect(LoadEntities().map((e) => e.name)).not.toContain(WORKSPACE_B.DomainEntityName);
        expect(LoadQueries().map((q) => q.name)).toEqual([WORKSPACE_A.QueryName]);
        expect((await LoadAgents()).map((a) => a.name)).toEqual([WORKSPACE_A.AgentName]);

        await TestRenderer.act(async () => {
            renderer.unmount();
        });
    });

    it('F-2a: fails closed without leaking Workspace A rows when post-switch RunViews returns Success: false, then recovers on retry', async () => {
        const stateRef: { current: MJContextSnapshot | null } = { current: null };
        function Probe() {
            stateRef.current = UseMJ();
            return null;
        }

        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(
                <MJProviderRoot>
                    <Probe />
                </MJProviderRoot>,
            );
            await flushAsyncWork();
        });
        await waitForStatus(stateRef, 'no-token');

        // 1. Boot Workspace A and populate QueryEngine
        await TestRenderer.act(async () => {
            await stateRef.current!.setDevToken('token-a');
            await flushAsyncWork();
        });
        await waitForStatus(stateRef, 'ready');
        await QueryEngine.Instance.Config(false, Metadata.Provider.CurrentUser, Metadata.Provider);
        expect(LoadQueries().map((q) => q.name)).toEqual([WORKSPACE_A.QueryName]);

        // 2. Sign out and switch to Workspace B, injecting Success: false on MJ: Queries reload
        await TestRenderer.act(async () => {
            await stateRef.current!.signOut();
            await stateRef.current!.refreshRuntimeBrandAndPolicy(`https://${WORKSPACE_B.ServerHost}`);
            await flushAsyncWork();
        });

        let failQueriesOnB = true;
        const origInternalRunViews = internalRunViewsSpy.getMockImplementation()!;
        const origRunViewsCache = runViewsWithCacheCheckSpy.getMockImplementation()!;
        internalRunViewsSpy.mockImplementation(async function (this: GraphQLDataProvider, params: RunViewParams[]) {
            const fixture = resolveFixtureForProvider(this);
            if (fixture === WORKSPACE_B && failQueriesOnB) {
                return params.map((p) =>
                    p.EntityName === 'MJ: Queries'
                        ? {
                              Success: false,
                              Results: [],
                              RowCount: 0,
                              TotalRowCount: 0,
                              ExecutionTime: 1,
                              ErrorMessage: 'Transient RunViews failure on B',
                              UserViewRunID: '',
                          }
                        : runViewForFixture(fixture, p),
                );
            }
            return origInternalRunViews.call(this, params);
        });
        runViewsWithCacheCheckSpy.mockImplementation(async function (
            this: GraphQLDataProvider,
            params: RunViewWithCacheCheckParams[],
        ) {
            const fixture = resolveFixtureForProvider(this);
            if (fixture === WORKSPACE_B && failQueriesOnB) {
                return {
                    success: true,
                    results: params.map((item, viewIndex) => {
                        if (item.params.EntityName === 'MJ: Queries') {
                            return {
                                viewIndex,
                                status: 'error' as const,
                                errorMessage: 'Transient RunViews failure on B',
                            };
                        }
                        const res = runViewForFixture(fixture, item.params);
                        return {
                            viewIndex,
                            status: 'stale' as const,
                            results: res.Results,
                            maxUpdatedAt: new Date().toISOString(),
                            rowCount: res.RowCount,
                        };
                    }),
                };
            }
            return origRunViewsCache.call(this, params);
        });

        await TestRenderer.act(async () => {
            await stateRef.current!.setDevToken('token-b');
            await flushAsyncWork();
        });

        // Must fail closed to 'error' (NEVER 'ready') and MUST NOT retain Workspace A's queries!
        expect(stateRef.current?.status).toBe('error');
        expect(stateRef.current?.error?.message).toContain('Failed to reload workspace data');
        expect(LoadQueries().map((q) => q.name)).not.toContain(WORKSPACE_A.QueryName);
        expect(LoadQueries()).toEqual([]);

        // 3. Network recovers -> retrying sign-in on Workspace B succeeds cleanly with B's queries & agents
        failQueriesOnB = false;
        await TestRenderer.act(async () => {
            await stateRef.current!.setDevToken('token-b');
            await flushAsyncWork();
        });
        await waitForStatus(stateRef, 'ready');

        expect(LoadQueries().map((q) => q.name)).toEqual([WORKSPACE_B.QueryName]);
        expect((await LoadAgents()).map((a) => a.name)).toEqual([WORKSPACE_B.AgentName]);

        await TestRenderer.act(async () => {
            renderer.unmount();
        });
    });

    it('F-2b: fails closed without leaking Workspace A rows when post-switch RunViews throws an exception', async () => {
        const stateRef: { current: MJContextSnapshot | null } = { current: null };
        function Probe() {
            stateRef.current = UseMJ();
            return null;
        }

        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(
                <MJProviderRoot>
                    <Probe />
                </MJProviderRoot>,
            );
            await flushAsyncWork();
        });
        await waitForStatus(stateRef, 'no-token');

        // 1. Boot Workspace A and populate QueryEngine + MentionAutocomplete
        await TestRenderer.act(async () => {
            await stateRef.current!.setDevToken('token-a');
            await flushAsyncWork();
        });
        await waitForStatus(stateRef, 'ready');
        await QueryEngine.Instance.Config(false, Metadata.Provider.CurrentUser, Metadata.Provider);
        expect(LoadQueries().map((q) => q.name)).toEqual([WORKSPACE_A.QueryName]);

        // 2. Sign out and switch to Workspace B, throwing inside RunViews during engine reload
        await TestRenderer.act(async () => {
            await stateRef.current!.signOut();
            await stateRef.current!.refreshRuntimeBrandAndPolicy(`https://${WORKSPACE_B.ServerHost}`);
            await flushAsyncWork();
        });

        internalRunViewsSpy.mockImplementation(async function (this: GraphQLDataProvider) {
            if (resolveFixtureForProvider(this) === WORKSPACE_B) {
                throw new Error('ECONNRESET during Workspace B RunViews');
            }
            return [];
        });
        runViewsWithCacheCheckSpy.mockImplementation(async function (this: GraphQLDataProvider) {
            if (resolveFixtureForProvider(this) === WORKSPACE_B) {
                throw new Error('ECONNRESET during Workspace B RunViewsWithCacheCheck');
            }
            return { success: true, results: [] };
        });

        await TestRenderer.act(async () => {
            await stateRef.current!.setDevToken('token-b');
            await flushAsyncWork();
        });

        // Must fail closed to 'error' (NEVER 'ready') and expose ZERO Workspace A rows!
        expect(stateRef.current?.status).toBe('error');
        expect(stateRef.current?.error?.message).toContain('Failed to reload workspace data');
        expect(LoadQueries().map((q) => q.name)).not.toContain(WORKSPACE_A.QueryName);
        expect(LoadQueries()).toEqual([]);

        await TestRenderer.act(async () => {
            renderer.unmount();
        });
    });

    describe('a signed-out session does not write its metadata back to storage', () => {
        /** Longer than the provider waits before it saves metadata. */
        const AFTER_DELAYED_SAVE_MS = GraphQLDataProvider.MetadataSnapshotSaveDebounceMs + 100;

        async function storedSnapshots(): Promise<string[]> {
            const keys = await GetMobileLocalStorageProvider().GetCategoryKeys('default');
            return keys.filter((key) => key.endsWith('_AllMetadata'));
        }

        async function renderSignedOut(): Promise<{ stateRef: { current: MJContextSnapshot | null }; renderer: TestRendererInstance }> {
            const stateRef: { current: MJContextSnapshot | null } = { current: null };
            function Probe() {
                stateRef.current = UseMJ();
                return null;
            }
            let renderer!: TestRendererInstance;
            await TestRenderer.act(async () => {
                renderer = TestRenderer.create(
                    <MJProviderRoot>
                        <Probe />
                    </MJProviderRoot>,
                );
                await flushAsyncWork();
            });
            await waitForStatus(stateRef, 'no-token');
            return { stateRef, renderer };
        }

        async function renderSignedIn() {
            const rendered = await renderSignedOut();
            await TestRenderer.act(async () => {
                await rendered.stateRef.current!.setDevToken('token-a');
                await flushAsyncWork();
            });
            await waitForStatus(rendered.stateRef, 'ready');
            expect(await storedSnapshots()).toHaveLength(1);
            return rendered;
        }

        async function waitForDelayedSave(): Promise<void> {
            await TestRenderer.act(async () => {
                await new Promise((resolve) => setTimeout(resolve, AFTER_DELAYED_SAVE_MS));
            });
        }

        /**
         * Waits for a save that is expected. It starts on a timer and then serializes the snapshot, which
         * on a loaded machine can outlast any fixed wait, so this waits until `saved` passes. A second
         * window then lets a write that should not happen arrive before the assertions run.
         */
        async function waitForSave(saved: () => void | Promise<void>): Promise<void> {
            await waitForDelayedSave();
            await TestRenderer.act(async () => {
                await vi.waitFor(saved, { timeout: 3000 });
            });
            await waitForDelayedSave();
        }

        async function signOutAndWait(stateRef: { current: MJContextSnapshot | null }): Promise<void> {
            await TestRenderer.act(async () => {
                await stateRef.current!.signOut();
                await new Promise((resolve) => setTimeout(resolve, AFTER_DELAYED_SAVE_MS));
            });
        }

        it('when a save is waiting on its timer', async () => {
            const { stateRef, renderer } = await renderSignedIn();
            const provider = Metadata.Provider as GraphQLDataProvider;
            const save = vi.spyOn(provider, 'SaveLocalMetadataToStorage');
            provider.ScheduleSaveLocalMetadataToStorage();

            await signOutAndWait(stateRef);

            expect(save).not.toHaveBeenCalled();
            expect(await storedSnapshots()).toEqual([]);
            save.mockRestore();
            await TestRenderer.act(async () => renderer.unmount());
        });

        it('when a save is already running', async () => {
            const { stateRef, renderer } = await renderSignedIn();
            const storage = GetMobileLocalStorageProvider();
            const setItem = storage.SetItem.bind(storage);
            const slowSetItem = vi.spyOn(storage, 'SetItem').mockImplementation(async (key, value, category) => {
                await new Promise((resolve) => setTimeout(resolve, 20));
                await setItem(key, value, category);
            });
            try {
                const save = Metadata.Provider.SaveLocalMetadataToStorage();
                await signOutAndWait(stateRef);
                await save;
            } finally {
                slowSetItem.mockRestore();
            }

            expect(await storedSnapshots()).toEqual([]);
            await TestRenderer.act(async () => renderer.unmount());
        });

        it('when its sign-in finishes after sign-out, and the next sign-in saves again', async () => {
            let releaseBoot!: () => void;
            let blocked = false;
            const originalGetAllMetadata = getAllMetadataSpy.getMockImplementation()!;
            getAllMetadataSpy.mockImplementation(async function (this: GraphQLDataProvider) {
                if (!blocked) {
                    blocked = true;
                    await new Promise<void>((resolve) => {
                        releaseBoot = resolve;
                    });
                }
                return originalGetAllMetadata.call(this);
            });
            const { stateRef, renderer } = await renderSignedOut();
            let abandonedBoot!: Promise<void>;
            await TestRenderer.act(async () => {
                abandonedBoot = stateRef.current!.setDevToken('token-a');
                await flushAsyncWork();
            });
            expect(blocked).toBe(true);

            await signOutAndWait(stateRef);
            await TestRenderer.act(async () => {
                releaseBoot();
                await abandonedBoot;
                await new Promise((resolve) => setTimeout(resolve, AFTER_DELAYED_SAVE_MS));
            });
            expect(await storedSnapshots()).toEqual([]);

            await TestRenderer.act(async () => {
                await stateRef.current!.setDevToken('token-a');
                await flushAsyncWork();
            });
            await waitForStatus(stateRef, 'ready');
            await waitForSave(async () => expect(await storedSnapshots()).toHaveLength(1));
            expect(await storedSnapshots()).toHaveLength(1);
            await TestRenderer.act(async () => renderer.unmount());
        });

        it('when the same user signs in again, the new session still saves', async () => {
            const { stateRef, renderer } = await renderSignedIn();
            await signOutAndWait(stateRef);
            expect(await storedSnapshots()).toEqual([]);

            await TestRenderer.act(async () => {
                await stateRef.current!.setDevToken('token-a');
            });
            await waitForStatus(stateRef, 'ready');
            await waitForSave(async () => expect(await storedSnapshots()).toHaveLength(1));
            expect(await storedSnapshots()).toHaveLength(1);
            await TestRenderer.act(async () => renderer.unmount());
        });

        describe('when the user signs in to another workspace straight away', () => {
            /** Holds Workspace A's first metadata load until released, and makes B's loads outlast a delayed save. */
            function holdWorkspaceA(): { release: () => void } {
                const hold = { release: () => {} };
                const released = new Promise<void>((resolve) => {
                    hold.release = resolve;
                });
                let held = false;
                const originalGetAllMetadata = getAllMetadataSpy.getMockImplementation()!;
                getAllMetadataSpy.mockImplementation(async function (this: GraphQLDataProvider) {
                    const fixture = resolveFixtureForProvider(this);
                    if (fixture === WORKSPACE_A && !held) {
                        held = true;
                        await released;
                        return makeMetadataPayload(this, WORKSPACE_A);
                    }
                    await new Promise((resolve) => setTimeout(resolve, AFTER_DELAYED_SAVE_MS));
                    return originalGetAllMetadata.call(this);
                });
                return hold;
            }

            /** Records which workspace's metadata each stored snapshot holds. */
            function recordSnapshotWrites(): { workspaces: string[]; restore: () => void } {
                const storage = GetMobileLocalStorageProvider();
                const setItem = storage.SetItem.bind(storage);
                const workspaces: string[] = [];
                const spy = vi.spyOn(storage, 'SetItem').mockImplementation(async (key, value, category) => {
                    if (key.endsWith('_AllMetadata')) {
                        const names = Metadata.Provider.Entities.map((e) => e.Name);
                        workspaces.push(names.includes(WORKSPACE_A.DomainEntityName) ? 'A' : 'B');
                    }
                    await setItem(key, value, category);
                });
                return { workspaces, restore: () => spy.mockRestore() };
            }

            async function abandonWorkspaceASignIn() {
                const hold = holdWorkspaceA();
                const { stateRef, renderer } = await renderSignedOut();
                let abandonedBoot!: Promise<void>;
                await TestRenderer.act(async () => {
                    abandonedBoot = stateRef.current!.setDevToken('token-a');
                    await flushAsyncWork();
                    await stateRef.current!.signOut();
                    await stateRef.current!.refreshRuntimeBrandAndPolicy(`https://${WORKSPACE_B.ServerHost}`);
                });
                return { hold, stateRef, renderer, abandonedBoot };
            }

            it('and the old sign-in finished just before', async () => {
                const { hold, stateRef, renderer, abandonedBoot } = await abandonWorkspaceASignIn();
                const writes = recordSnapshotWrites();
                try {
                    await TestRenderer.act(async () => {
                        hold.release();
                        await abandonedBoot;
                        await stateRef.current!.setDevToken('token-b');
                    });
                    await waitForStatus(stateRef, 'ready');
                    await waitForSave(() => expect(writes.workspaces).toContain('B'));
                } finally {
                    writes.restore();
                }
                expect(new Set(writes.workspaces)).toEqual(new Set(['B']));
                await TestRenderer.act(async () => renderer.unmount());
            });

            it('and the old sign-in finishes afterwards', async () => {
                const { hold, stateRef, renderer, abandonedBoot } = await abandonWorkspaceASignIn();
                const writes = recordSnapshotWrites();
                try {
                    await TestRenderer.act(async () => {
                        const nextBoot = stateRef.current!.setDevToken('token-b');
                        await flushAsyncWork();
                        hold.release();
                        await Promise.all([abandonedBoot, nextBoot]);
                    });
                    await waitForStatus(stateRef, 'ready');
                    await waitForSave(() => expect(writes.workspaces).toContain('B'));
                } finally {
                    writes.restore();
                }
                expect(new Set(writes.workspaces)).toEqual(new Set(['B']));
                expect(LoadEntities().map((e) => e.name)).toContain(WORKSPACE_B.DomainEntityName);
                await TestRenderer.act(async () => renderer.unmount());
            });
        });
    });
});
