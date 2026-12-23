import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { ActionParam, ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import {
    EntityInfo,
    IMetadataProvider,
    RunViewParams,
    UserInfo,
} from '@memberjunction/core';
import {
    DashboardEngine,
    MJDashboardEntityExtended,
    type DashboardUserPermissions,
} from '@memberjunction/core-entities';
import { AgentUserPolicyEngine, type OpenResourceCommand } from '@memberjunction/ai-core-plus';
import {
    ARTIFACT_PART_TYPE_ID,
    COMPONENT_PART_TYPE_ID,
    ParseDashboardConfig,
    QUERY_PART_TYPE_ID,
    VIEW_PART_TYPE_ID,
    WEB_URL_PART_TYPE_ID,
} from '@memberjunction/dashboards-core';

const { runViewMock } = vi.hoisted(() => ({
    runViewMock: vi.fn(),
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    class MockRunView {
        public static FromMetadataProvider(): MockRunView {
            return new MockRunView();
        }
        public RunView(params: RunViewParams, contextUser?: UserInfo): Promise<unknown> {
            return runViewMock(params, contextUser);
        }
    }
    return {
        ...actual,
        LogError: vi.fn(),
        RunView: MockRunView,
    };
});

import { CreateDashboardAction } from '../custom/dashboards/create-dashboard.action';
import { UpdateDashboardAction } from '../custom/dashboards/update-dashboard.action';
import { GetDashboardAction } from '../custom/dashboards/get-dashboard.action';
import { ListDashboardsAction } from '../custom/dashboards/list-dashboards.action';
import { SearchDashboardSourcesAction } from '../custom/dashboards/search-dashboard-sources.action';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_USER_ID = '22222222-2222-4222-8222-222222222222';
const DASHBOARD_ID_1 = '33333333-3333-4333-8333-333333333331';
const DASHBOARD_ID_2 = '33333333-3333-4333-8333-333333333332';
const ARTIFACT_ID_1 = '44444444-4444-4444-8444-444444444441';
const QUERY_ID_1 = '55555555-5555-4555-8555-555555555551';
const VIEW_ID_1 = '66666666-6666-4666-8666-666666666661';
const ROLE_ID = '77777777-7777-4777-8777-777777777771';

function buildUser(id = USER_ID, type: 'User' | 'Owner' = 'User'): UserInfo {
    return new UserInfo(null, {
        ID: id,
        Name: `User ${id.slice(0, 6)}`,
        Email: `${id.slice(0, 6)}@example.com`,
        IsActive: true,
        Type: type,
        UserRoles: [{ UserID: id, RoleID: ROLE_ID, Role: 'Standard' }],
    });
}

interface MockDashboardEntity {
    ID: string;
    Name: string;
    Description: string | null;
    CategoryID: string | null;
    Category: string | null;
    UserID: string;
    User: string | null;
    Type: 'Config' | 'Code' | 'Dynamic Code';
    Scope: 'Global' | 'App';
    ApplicationID: string | null;
    DriverClass: string | null;
    UIConfigDetails: string;
    __mj_CreatedAt: Date;
    __mj_UpdatedAt: Date;
    ContextCurrentUser: UserInfo | null;
    LatestResult: { CompleteMessage: string } | null;
    NewRecord: ReturnType<typeof vi.fn>;
    Load: ReturnType<typeof vi.fn>;
    Save: ReturnType<typeof vi.fn>;
}

function createMockDashboardEntity(overrides: Partial<MockDashboardEntity> = {}): MockDashboardEntity {
    const entity: MockDashboardEntity = {
        ID: overrides.ID ?? DASHBOARD_ID_1,
        Name: overrides.Name ?? '',
        Description: overrides.Description ?? null,
        CategoryID: overrides.CategoryID ?? null,
        Category: overrides.Category ?? null,
        UserID: overrides.UserID ?? USER_ID,
        User: overrides.User ?? 'User 111111',
        Type: overrides.Type ?? 'Config',
        Scope: overrides.Scope ?? 'Global',
        ApplicationID: overrides.ApplicationID ?? null,
        DriverClass: overrides.DriverClass ?? null,
        UIConfigDetails: overrides.UIConfigDetails ?? '{}',
        __mj_CreatedAt: overrides.__mj_CreatedAt ?? new Date('2026-12-01T00:00:00.000Z'),
        __mj_UpdatedAt: overrides.__mj_UpdatedAt ?? new Date('2026-12-10T00:00:00.000Z'),
        ContextCurrentUser: null,
        LatestResult: null,
        NewRecord: vi.fn(() => true),
        Load: vi.fn(async () => true),
        Save: vi.fn(async () => true),
    };
    return entity;
}

function makeProvider(options: {
    canCreate?: boolean;
    canUpdate?: boolean;
    canRead?: boolean;
    entities?: Array<{ ID: string; Name: string; DisplayName?: string | null; Description?: string | null; CanRead?: boolean }>;
    entityFactory?: (entityName: string) => unknown;
} = {}): IMetadataProvider {
    const canCreate = options.canCreate ?? true;
    const canUpdate = options.canUpdate ?? true;
    const canRead = options.canRead ?? true;

    const dashEntityInfo = {
        ID: 'E-DASH',
        Name: 'MJ: Dashboards',
        DisplayName: 'Dashboards',
        Description: 'Dashboards entity',
        GetUserPermisions: () => ({ CanRead: canRead, CanCreate: canCreate, CanUpdate: canUpdate, CanDelete: true }),
    } as unknown as EntityInfo;

    const extraEntities = (options.entities ?? []).map((e) => ({
        ID: e.ID,
        Name: e.Name,
        DisplayName: e.DisplayName ?? e.Name,
        Description: e.Description ?? null,
        GetUserPermisions: () => ({ CanRead: e.CanRead ?? true, CanCreate: false, CanUpdate: false, CanDelete: false }),
    })) as unknown as EntityInfo[];

    const allEntities = [dashEntityInfo, ...extraEntities];

    return {
        Entities: allEntities,
        EntityByName: (name: string) => allEntities.find((e) => e.Name.toLowerCase() === name.toLowerCase()),
        GetEntityObject: vi.fn(async (entityName: string) => {
            if (options.entityFactory) {
                return options.entityFactory(entityName);
            }
            return createMockDashboardEntity();
        }),
    } as unknown as IMetadataProvider;
}

function makeParams(
    inputs: Record<string, unknown>,
    options: {
        user?: UserInfo | null;
        provider?: IMetadataProvider;
        context?: Record<string, unknown>;
    } = {}
): RunActionParams {
    const actionParams: ActionParam[] = Object.entries(inputs).map(([Name, Value]) => ({
        Name,
        Value,
        Type: 'Input',
    }));
    const params: RunActionParams & { Provider?: IMetadataProvider } = {
        Action: {} as RunActionParams['Action'],
        Params: actionParams,
        ContextUser: (options.user === undefined ? buildUser() : options.user) as UserInfo,
        Context: options.context,
        Provider: options.provider,
    };
    return params;
}

function getOutput(params: RunActionParams, name: string): unknown {
    const found = params.Params.find((p) => p.Name.toLowerCase() === name.toLowerCase() && (p.Type === 'Output' || p.Type === 'Both'));
    return found?.Value;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const runAction = (action: any, params: RunActionParams): Promise<ActionResultSimple> => action.InternalRunAction(params);

describe('Dashboard CoreActions', () => {
    let permsSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        runViewMock.mockReset();
        vi.spyOn(AgentUserPolicyEngine.Instance, 'IsActiveExecutingAgentReadOnly').mockReturnValue(false);
        permsSpy = vi.spyOn(DashboardEngine.Instance, 'GetDashboardPermissions').mockImplementation(
            (dashboardId: string, userId: string): DashboardUserPermissions => ({
                DashboardID: dashboardId,
                CanRead: true,
                CanEdit: userId === USER_ID,
                CanDelete: userId === USER_ID,
                CanShare: userId === USER_ID,
                IsOwner: userId === USER_ID,
                PermissionSource: userId === USER_ID ? 'owner' : 'none',
            })
        );
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    describe('Create Dashboard', () => {
        it('creates a Golden Layout Config dashboard with validated panels and emits OpenResourceCommand', async () => {
            const created = createMockDashboardEntity({ ID: DASHBOARD_ID_1 });
            const provider = makeProvider({ entityFactory: () => created });
            const params = makeParams(
                {
                    Name: 'Executive Revenue Overview',
                    Description: 'Q4 revenue KPIs and infographic',
                    Panels: [
                        {
                            Title: 'Q4 Revenue Infographic',
                            PartType: 'Artifact',
                            Config: { artifactId: ARTIFACT_ID_1, versionNumber: 2, showHeader: true },
                        },
                        {
                            Title: 'Top Accounts Query',
                            PartType: 'Query',
                            Config: { queryId: QUERY_ID_1, showParameterControls: true },
                        },
                        {
                            Title: 'Open Deals',
                            PartType: 'View',
                            Config: { viewId: VIEW_ID_1, entityName: 'Deals', displayMode: 'cards' },
                        },
                    ],
                },
                { provider }
            );

            const result = await runAction(new CreateDashboardAction(), params);

            expect(result.Success, result.Message).toBe(true);
            expect(created.Save).toHaveBeenCalledTimes(1);
            expect(created.Name).toBe('Executive Revenue Overview');
            expect(created.Type).toBe('Config');
            expect(created.Scope).toBe('Global');
            expect(created.UserID).toBe(USER_ID);

            const parsed = ParseDashboardConfig(created.UIConfigDetails);
            expect(parsed.LayoutMode).toBe('golden-layout');
            expect(parsed.Panels).toHaveLength(3);
            expect(parsed.Panels[0].PartTypeID).toBe(ARTIFACT_PART_TYPE_ID);
            expect(parsed.Panels[1].PartTypeID).toBe(QUERY_PART_TYPE_ID);
            expect(parsed.Panels[2].PartTypeID).toBe(VIEW_PART_TYPE_ID);

            expect(getOutput(params, 'DashboardID')).toBe(DASHBOARD_ID_1);
            expect(getOutput(params, 'LayoutMode')).toBe('golden-layout');
            expect(getOutput(params, 'PanelCount')).toBe(3);
            expect(getOutput(params, 'DeepLinkUrl')).toBe(`/app/Dashboards/dashboard/${DASHBOARD_ID_1}`);

            const cmd = getOutput(params, 'OpenResourceCommand') as OpenResourceCommand;
            expect(cmd).toMatchObject({
                type: 'open:resource',
                resourceType: 'Dashboard',
                resourceId: DASHBOARD_ID_1,
            });
        });

        it('creates a Card Grid Config dashboard with colSpan, rowSpan, and Component/Artifact parts', async () => {
            const created = createMockDashboardEntity({ ID: DASHBOARD_ID_2 });
            const provider = makeProvider({ entityFactory: () => created });
            const params = makeParams(
                {
                    Name: 'Sales Bento Board',
                    LayoutMode: 'card-grid',
                    Columns: 12,
                    GapPx: 16,
                    Panels: [
                        {
                            Title: 'Pipeline Chart',
                            PartType: 'Artifact',
                            Config: { artifactId: ARTIFACT_ID_1 },
                            ColSpan: 6,
                            RowSpan: 3,
                        },
                        {
                            Title: 'Active Accounts Widget',
                            PartType: 'Component',
                            Config: { componentName: 'AccountsSummaryCard', componentNamespace: 'CRM' },
                            ColSpan: 6,
                            RowSpan: 3,
                        },
                    ],
                },
                { provider }
            );

            const result = await runAction(new CreateDashboardAction(), params);

            expect(result.Success, result.Message).toBe(true);
            const raw = JSON.parse(created.UIConfigDetails);
            expect(raw.layoutMode).toBe('card-grid');
            expect(raw.cardGrid.columns).toBe(12);
            expect(raw.cardGrid.globalLayout.placements).toHaveLength(2);
            expect(raw.cardGrid.globalLayout.placements[0].colSpan).toBe(6);
            expect(raw.cardGrid.globalLayout.placements[1].widgetRef.componentName).toBe('AccountsSummaryCard');

            const parsed = ParseDashboardConfig(created.UIConfigDetails);
            expect(parsed.LayoutMode).toBe('card-grid');
            expect(parsed.Panels).toHaveLength(2);
            expect(parsed.Panels[1].PartTypeID).toBe(COMPONENT_PART_TYPE_ID);
            expect(getOutput(params, 'LayoutMode')).toBe('card-grid');
        });

        it('rejects invalid panel configuration before saving', async () => {
            const created = createMockDashboardEntity();
            const provider = makeProvider({ entityFactory: () => created });
            const params = makeParams(
                {
                    Name: 'Broken URL Dashboard',
                    Panels: [
                        {
                            Title: 'Unsafe Frame',
                            PartType: 'WebURL',
                            Config: { url: 'javascript:alert(1)' },
                        },
                    ],
                },
                { provider }
            );

            const result = await runAction(new CreateDashboardAction(), params);

            expect(result.Success).toBe(false);
            expect(result.ResultCode).toBe('INVALID_PANEL_CONFIG');
            expect(created.Save).not.toHaveBeenCalled();
        });

        it('refuses save and emits DraftDashboardSpec under read-only ToolPolicy', async () => {
            const created = createMockDashboardEntity();
            const provider = makeProvider({ entityFactory: () => created });
            const params = makeParams(
                {
                    Name: 'Draft Board',
                    Panels: [{ Title: 'Docs Link', PartType: 'WebURL', Config: { url: 'https://example.com' } }],
                },
                { provider, context: { ToolPolicy: 'read-only' } }
            );

            const result = await runAction(new CreateDashboardAction(), params);

            expect(result.Success).toBe(false);
            expect(result.ResultCode).toBe('POLICY_DENIED');
            expect(created.Save).not.toHaveBeenCalled();
            expect(getOutput(params, 'DraftDashboardSpec')).toMatchObject({
                Name: 'Draft Board',
                LayoutMode: 'golden-layout',
            });
        });

        it('refuses creation when ContextUser lacks MJ: Dashboards Create permission', async () => {
            const provider = makeProvider({ canCreate: false });
            const params = makeParams({ Name: 'No Perm Board' }, { provider });

            const result = await runAction(new CreateDashboardAction(), params);

            expect(result.Success).toBe(false);
            expect(result.ResultCode).toBe('PERMISSION_DENIED');
        });

        it('resolves Position.relativeTo by panel title and defers WidthPct/HeightPct until all panels are placed', async () => {
            const created = createMockDashboardEntity({ ID: DASHBOARD_ID_1 });
            const provider = makeProvider({ entityFactory: () => created });
            const params = makeParams(
                {
                    Name: 'Actions & Entities Explorer',
                    LayoutMode: 'golden-layout',
                    Panels: [
                        {
                            Title: 'Actions Summary',
                            PartType: 'Query',
                            WidthPct: 50,
                            HeightPct: 50,
                            Config: { queryId: QUERY_ID_1, showHeader: false },
                        },
                        {
                            Title: 'Entities Summary',
                            PartType: 'Query',
                            Position: { relativeTo: 'Actions Summary', placement: 'right' },
                            Config: { queryId: QUERY_ID_1 },
                        },
                        {
                            Title: 'MJ Actions View',
                            PartType: 'View',
                            Position: { relativeTo: 'Actions Summary', placement: 'below' },
                            Config: { entityName: 'MJ: Actions' },
                        },
                    ],
                },
                { provider }
            );

            const result = await runAction(new CreateDashboardAction(), params);

            expect(result.Success, result.Message).toBe(true);
            expect(created.Save).toHaveBeenCalledTimes(1);
            const parsed = ParseDashboardConfig(created.UIConfigDetails);
            expect(parsed.Panels).toHaveLength(3);
        });

        it('accepts compact: true on View panels for embedded dashboard chrome', async () => {
            const created = createMockDashboardEntity({ ID: DASHBOARD_ID_1 });
            const provider = makeProvider({ entityFactory: () => created });
            const params = makeParams(
                {
                    Name: 'Compact Views Board',
                    Panels: [
                        {
                            Title: 'MJ Actions',
                            PartType: 'View',
                            Config: { entityName: 'MJ: Actions', compact: true },
                        },
                    ],
                },
                { provider }
            );

            const result = await runAction(new CreateDashboardAction(), params);

            expect(result.Success, result.Message).toBe(true);
            const parsed = ParseDashboardConfig(created.UIConfigDetails);
            expect(parsed.Panels[0]?.Config['compact']).toBe(true);
        });
    });

    describe('Update Dashboard', () => {
        it('adds, resizes, and updates panels incrementally on an existing Golden Layout dashboard', async () => {
            const initial = createMockDashboardEntity({ ID: DASHBOARD_ID_1 });
            const createProvider = makeProvider({ entityFactory: () => initial });
            const createParams = makeParams(
                {
                    Name: 'Ops Dashboard',
                    Panels: [
                        {
                            PanelID: 'p-query',
                            Title: 'Daily Runs',
                            PartType: 'Query',
                            Config: { queryId: QUERY_ID_1 },
                        },
                    ],
                },
                { provider: createProvider }
            );
            const createdRes = await runAction(new CreateDashboardAction(), createParams);
            expect(createdRes.Success).toBe(true);

            initial.Save.mockClear();
            const updateProvider = makeProvider({ entityFactory: () => initial });
            const updateParams = makeParams(
                {
                    DashboardID: DASHBOARD_ID_1,
                    AddPanels: [
                        {
                            PanelID: 'p-art',
                            Title: 'Summary Graphic',
                            PartType: 'Artifact',
                            Config: { artifactId: ARTIFACT_ID_1 },
                            Position: { relativeTo: 'p-query', placement: 'right' },
                        },
                    ],
                    ResizePanels: [{ panelId: 'p-art', widthPct: 40 }],
                    UpdatePanels: [{ panelId: 'p-query', title: 'Daily Runs (Live)', config: { autoRefreshSeconds: 60 } }],
                },
                { provider: updateProvider }
            );

            const updateRes = await runAction(new UpdateDashboardAction(), updateParams);

            expect(updateRes.Success, updateRes.Message).toBe(true);
            expect(initial.Save).toHaveBeenCalledTimes(1);
            const parsed = ParseDashboardConfig(initial.UIConfigDetails);
            expect(parsed.Panels).toHaveLength(2);
            const queryPanel = parsed.Panels.find((p) => p.Id === 'p-query');
            expect(queryPanel?.Title).toBe('Daily Runs (Live)');
            expect(queryPanel?.Config['autoRefreshSeconds']).toBe(60);
        });

        it('refuses editing when user lacks edit permission on the dashboard', async () => {
            permsSpy.mockReturnValue({
                DashboardID: DASHBOARD_ID_1,
                CanRead: true,
                CanEdit: false,
                CanDelete: false,
                CanShare: false,
                IsOwner: false,
                PermissionSource: 'direct',
            });
            const existing = createMockDashboardEntity({ ID: DASHBOARD_ID_1, UserID: OTHER_USER_ID });
            const provider = makeProvider({ entityFactory: () => existing });
            const params = makeParams({ DashboardID: DASHBOARD_ID_1, Name: 'Hijacked' }, { provider });

            const result = await runAction(new UpdateDashboardAction(), params);

            expect(result.Success).toBe(false);
            expect(result.ResultCode).toBe('PERMISSION_DENIED');
            expect(existing.Save).not.toHaveBeenCalled();
        });

        it('refuses editing non-Config (Code) dashboards', async () => {
            const existing = createMockDashboardEntity({ ID: DASHBOARD_ID_1, Type: 'Code', DriverClass: 'EntityAdmin' });
            const provider = makeProvider({ entityFactory: () => existing });
            const params = makeParams({ DashboardID: DASHBOARD_ID_1, Name: 'Cannot Edit Code' }, { provider });

            const result = await runAction(new UpdateDashboardAction(), params);

            expect(result.Success).toBe(false);
            expect(result.ResultCode).toBe('UNSUPPORTED_DASHBOARD_TYPE');
            expect(existing.Save).not.toHaveBeenCalled();
        });
    });

    describe('Get Dashboard & List Dashboards', () => {
        it('returns parsed panels, layout tree, access rights, and OpenResourceCommand from Get Dashboard', async () => {
            const created = createMockDashboardEntity({ ID: DASHBOARD_ID_1 });
            const provider = makeProvider({ entityFactory: () => created });
            await runAction(
                new CreateDashboardAction(),
                makeParams(
                    {
                        Name: 'Status Board',
                        Panels: [{ PanelID: 'p1', Title: 'Website', PartType: 'WebURL', Config: { url: 'https://memberjunction.org' } }],
                    },
                    { provider }
                )
            );

            const getParams = makeParams({ DashboardID: DASHBOARD_ID_1 }, { provider });
            const res = await runAction(new GetDashboardAction(), getParams);

            expect(res.Success, res.Message).toBe(true);
            expect(getOutput(getParams, 'LayoutMode')).toBe('golden-layout');
            const panels = getOutput(getParams, 'Panels') as Array<{ Id: string; PartTypeID: string }>;
            expect(panels).toHaveLength(1);
            expect(panels[0].PartTypeID).toBe(WEB_URL_PART_TYPE_ID);
            expect(getOutput(getParams, 'Access')).toMatchObject({ CanRead: true, CanEdit: true, IsOwner: true });
            expect(getOutput(getParams, 'OpenResourceCommand')).toMatchObject({
                type: 'open:resource',
                resourceType: 'Dashboard',
                resourceId: DASHBOARD_ID_1,
            });
        });

        it('filters inaccessible dashboards in List Dashboards', async () => {
            permsSpy.mockImplementation((dashboardId: string): DashboardUserPermissions => ({
                DashboardID: dashboardId,
                CanRead: dashboardId === DASHBOARD_ID_1,
                CanEdit: dashboardId === DASHBOARD_ID_1,
                CanDelete: false,
                CanShare: false,
                IsOwner: dashboardId === DASHBOARD_ID_1,
                PermissionSource: dashboardId === DASHBOARD_ID_1 ? 'owner' : 'none',
            }));

            runViewMock.mockResolvedValue({
                Success: true,
                Results: [
                    createMockDashboardEntity({ ID: DASHBOARD_ID_1, Name: 'Sales Overview', UserID: USER_ID }),
                    createMockDashboardEntity({ ID: DASHBOARD_ID_2, Name: 'Private Board', UserID: OTHER_USER_ID }),
                ],
            });

            const provider = makeProvider();
            const listParams = makeParams({ SearchText: '' }, { provider });
            const res = await runAction(new ListDashboardsAction(), listParams);

            expect(res.Success, res.Message).toBe(true);
            const list = getOutput(listParams, 'Dashboards') as Array<{ DashboardID: string; Name: string }>;
            expect(list).toHaveLength(1);
            expect(list[0].DashboardID).toBe(DASHBOARD_ID_1);
            expect(getOutput(listParams, 'TotalCount')).toBe(1);
        });
    });

    describe('Search Dashboard Sources', () => {
        it('searches artifacts, views, queries, entities, and components with ranked suggestedConfig', async () => {
            runViewMock.mockImplementation(async (rvParams: RunViewParams) => {
                if (rvParams.EntityName === 'MJ: Artifacts') {
                    return {
                        Success: true,
                        Results: [
                            { ID: ARTIFACT_ID_1, Name: 'Revenue Breakdown', Description: 'Monthly SVG', Type: 'SVG Image' },
                            { ID: '44444444-4444-4444-8444-444444444449', Name: 'Revenue Audio', Description: 'Podcast', Type: 'Audio' },
                        ],
                    };
                }
                if (rvParams.EntityName === 'MJ: User Views') {
                    return {
                        Success: true,
                        Results: [
                            { ID: VIEW_ID_1, Name: 'Revenue Deals', Description: 'Open deals', Entity: 'Deals', EntityID: 'E-DEALS' },
                        ],
                    };
                }
                if (rvParams.EntityName === 'MJ: Queries') {
                    return {
                        Success: true,
                        Results: [
                            { ID: QUERY_ID_1, Name: 'Revenue By Month', Description: 'SQL', Category: 'Finance' },
                        ],
                    };
                }
                if (rvParams.EntityName === 'MJ: Components') {
                    return {
                        Success: true,
                        Results: [
                            { ID: 'C-1', Name: 'RevenueTile', Namespace: 'Sales', Version: '1.0.0', Description: 'KPI tile' },
                        ],
                    };
                }
                return { Success: true, Results: [] };
            });

            const provider = makeProvider({
                entities: [
                    { ID: 'E-DEALS', Name: 'Deals', DisplayName: 'Revenue Deals', Description: 'Sales deals', CanRead: true },
                    { ID: 'E-SECRET', Name: 'RevenueSecrets', DisplayName: 'Revenue Secrets', Description: 'Restricted', CanRead: false },
                ],
            });

            const searchParams = makeParams({ Query: 'Revenue', Limit: 5 }, { provider });
            const res = await runAction(new SearchDashboardSourcesAction(), searchParams);

            expect(res.Success, res.Message).toBe(true);
            const results = getOutput(searchParams, 'Results') as Array<{
                kind: string;
                id: string;
                name: string;
                fitsDashboard: boolean;
                suggestedConfig: Record<string, unknown>;
            }>;

            const svgArtifact = results.find((r) => r.kind === 'artifact' && r.id === ARTIFACT_ID_1);
            expect(svgArtifact?.fitsDashboard).toBe(true);
            expect(svgArtifact?.suggestedConfig).toMatchObject({ type: 'Artifact', artifactId: ARTIFACT_ID_1 });

            const audioArtifact = results.find((r) => r.kind === 'artifact' && r.name === 'Revenue Audio');
            expect(audioArtifact?.fitsDashboard).toBe(false);

            const viewHit = results.find((r) => r.kind === 'view');
            expect(viewHit?.suggestedConfig).toMatchObject({ type: 'View', viewId: VIEW_ID_1, entityName: 'Deals' });

            const queryHit = results.find((r) => r.kind === 'query');
            expect(queryHit?.suggestedConfig).toMatchObject({ type: 'Query', queryId: QUERY_ID_1 });

            const entityHits = results.filter((r) => r.kind === 'entity');
            expect(entityHits.map((e) => e.name)).toEqual(['Revenue Deals']);

            const compHit = results.find((r) => r.kind === 'component');
            expect(compHit?.suggestedConfig).toMatchObject({
                type: 'Component',
                componentName: 'RevenueTile',
                componentNamespace: 'Sales',
                componentVersion: '1.0.0',
            });
        });
    });

    describe('Update Dashboard (Card Grid incremental)', () => {
        it('adds, updates colSpan/title, and removes placements on a Card Grid dashboard', async () => {
            const board = createMockDashboardEntity({ ID: DASHBOARD_ID_2 });
            const provider = makeProvider({ entityFactory: () => board });
            await runAction(
                new CreateDashboardAction(),
                makeParams(
                    {
                        Name: 'Card Grid Ops',
                        LayoutMode: 'card-grid',
                        Panels: [
                            { PanelID: 'c1', Title: 'Chart 1', PartType: 'Artifact', Config: { artifactId: ARTIFACT_ID_1 }, ColSpan: 6, RowSpan: 2 },
                            { PanelID: 'c2', Title: 'Query 1', PartType: 'Query', Config: { queryId: QUERY_ID_1 }, ColSpan: 6, RowSpan: 2 },
                        ],
                    },
                    { provider }
                )
            );

            const updateParams = makeParams(
                {
                    DashboardID: DASHBOARD_ID_2,
                    AddPanels: [
                        { PanelID: 'c3', Title: 'Deals Table', PartType: 'View', Config: { viewId: VIEW_ID_1, entityName: 'Deals' }, ColSpan: 12, RowSpan: 3 },
                    ],
                    UpdatePanels: [{ panelId: 'c1', title: 'Primary Chart', colSpan: 8 }],
                    RemovePanelIDs: ['c2'],
                },
                { provider }
            );

            const res = await runAction(new UpdateDashboardAction(), updateParams);
            expect(res.Success, res.Message).toBe(true);

            const parsed = ParseDashboardConfig(board.UIConfigDetails);
            expect(parsed.LayoutMode).toBe('card-grid');
            expect(parsed.Panels.map((p) => p.Id)).toEqual(['c1', 'c3']);
            expect(parsed.Panels[0].Title).toBe('Primary Chart');
            expect(parsed.Panels[0].ColSpan).toBe(8);
        });
    });

    describe('Dashboards Expert metadata & prompt contracts', () => {
        const repoRoot = path.resolve(__dirname, '../../../../..');

        it('registers all 5 Dashboard actions with unique primaryKey IDs in metadata/actions/.dashboard-actions.json', () => {
            const raw = fs.readFileSync(path.join(repoRoot, 'metadata/actions/.dashboard-actions.json'), 'utf8');
            const actions = JSON.parse(raw) as Array<{ fields: { Name: string; DriverClass: string }; primaryKey: { ID: string } }>;
            expect(actions.map((a) => a.fields.Name)).toEqual([
                'Create Dashboard',
                'Update Dashboard',
                'Get Dashboard',
                'List Dashboards',
                'Search Dashboard Sources',
            ]);
            const allIds = raw.match(/"ID":\s*"([^"]+)"/g) ?? [];
            expect(new Set(allIds).size).toBe(allIds.length);
        });

        it('wires Dashboards Expert with server-side Dashboard actions, agent orchestration, and Infographic Agent sub-agent', () => {
            const agentRaw = fs.readFileSync(path.join(repoRoot, 'metadata/agents/.dashboards-expert-agent.json'), 'utf8');
            const [agent] = JSON.parse(agentRaw) as Array<{
                fields: { AgentTypePromptParams?: Record<string, unknown> };
                relatedEntities: {
                    'MJ: AI Agent Actions'?: Array<{ fields: { ActionID: string } }>;
                    'MJ: AI Agent Relationships'?: Array<{ fields: { SubAgentID: string } }>;
                };
            }>;

            expect(agent.fields.AgentTypePromptParams?.['enableTaskGraphs']).toBe(true);
            const actionLookups = (agent.relatedEntities['MJ: AI Agent Actions'] ?? []).map((a) => a.fields.ActionID);
            for (const required of [
                'Create Dashboard',
                'Update Dashboard',
                'Get Dashboard',
                'List Dashboards',
                'Search Dashboard Sources',
                'Find Candidate Agents',
                'Execute Agent',
                'List Workspace Artifacts',
            ]) {
                expect(actionLookups).toContain(`@lookup:MJ: Actions.Name=${required}`);
            }

            const relLookups = (agent.relatedEntities['MJ: AI Agent Relationships'] ?? []).map((r) => r.fields.SubAgentID);
            expect(relLookups).toContain('@lookup:MJ: AI Agents.Name=Infographic Agent');

            const infographicDoc = JSON.parse(
                fs.readFileSync(path.join(repoRoot, 'metadata/agents/.infographic-agent.json'), 'utf8')
            ) as Array<{ fields: Record<string, unknown> }>;
            expect(infographicDoc[0].fields['InvocationMode']).toBe('Any');
            expect(infographicDoc[0].fields['ArtifactCreationMode']).toBe('Always');
            expect(infographicDoc[0].fields['DefaultArtifactTypeID']).toBe('@lookup:MJ: Artifact Types.Name=SVG Image');
        });

        it('documents both Open Dashboard Tab Mode and Conversation Mode in the Dashboards Expert prompt', () => {
            const promptText = fs.readFileSync(
                path.join(repoRoot, 'metadata/prompts/templates/dashboards-expert/dashboards-expert.template.md'),
                'utf8'
            );
            expect(promptText).toContain('GetDashboardState');
            expect(promptText).toContain('RequestSaveDashboard');
            expect(promptText).toContain('Create Dashboard');
            expect(promptText).toContain('Update Dashboard');
            expect(promptText).toContain('card-grid');
            expect(promptText).toContain('OpenResourceCommand');
            expect(promptText).toContain('continuation');
            expect(promptText).toContain('Execute Agent');
            expect(promptText).toContain('Infographic Agent');
            expect(promptText).toContain('NEVER call `Codesmith Agent`');
        });
    });
});
