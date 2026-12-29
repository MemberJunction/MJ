/**
 * user-views-platform.checks.ts — the 'user-views-platform' bundle (UVP1–UVP6, IT237):
 * deterministic server-side integration tests for PR #7533 (Data Explorer, User Views,
 * L0 @memberjunction/viewing-core, pluggable ViewTypes, FLS-safe Smart Filters,
 * Query Builder User View CoreActions, UserInfoEngine preferences, and viewing ComponentSpecs).
 */
import { ActionEngineServer } from '@memberjunction/actions';
import { ActionParam } from '@memberjunction/actions-base';
import {
    FieldSecuritySQLGate,
    RunView,
    UserInfo,
    type CompositeFilterDescriptor,
} from '@memberjunction/core';
import {
    CreateUserViewAction,
    ListUserViewsAction,
    UpdateUserViewAction,
} from '@memberjunction/core-actions';
import {
    MJApplicationEntityType,
    MJComponentEntityType,
    MJResourcePermissionEntity,
    MJUserNotificationEntity,
    MJUserSettingEntity,
    MJUserViewEntityExtended,
    MJViewTypeEntityType,
    ResourcePermissionEngine,
    UserInfoEngine,
} from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import {
    Assert,
    AssertEqual,
    IntegrationCheckContext,
    IntegrationCheckRegistry,
    NamedCheck,
} from '@memberjunction/testing-integration';
import {
    BuildEntityFieldEditEligibilityCache,
    CanInlineEditField,
    FilterPillAdapter,
    HasExtendedFilterNodes,
    ViewerQueryPlanner,
    ViewTypeRegistryCore,
    type ExtendedCompositeFilterDescriptor,
} from '@memberjunction/viewing-core';

// Ensure @RegisterClass side effects for the three User View CoreActions are active
void CreateUserViewAction;
void UpdateUserViewAction;
void ListUserViewsAction;

interface NavItemShape {
    Label?: string;
    DriverClass?: string;
}

interface ParsedComponentSpec {
    name?: string;
    language?: string;
    type?: string;
    dataRequirements?: {
        views?: ReadonlyArray<{ entityName?: string }>;
    };
}

function getOutputParamValue(params: ActionParam[] | undefined, name: string): unknown {
    return params?.find((p) => p.Name.toLowerCase() === name.toLowerCase())?.Value;
}

// ─── UVP1: Pluggable MJ: View Types Metadata & ViewTypeRegistryCore ───────────

async function checkUvp1ViewTypesMetadata(ctx: IntegrationCheckContext): Promise<void> {
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const vtRes = await rv.RunView<MJViewTypeEntityType>(
        {
            EntityName: 'MJ: View Types',
            OrderBy: 'Sequence ASC',
            ResultType: 'simple',
        },
        ctx.User,
    );
    Assert(vtRes.Success, `UVP1: RunView on MJ: View Types failed: ${vtRes.ErrorMessage}`);

    const expectedTypes: ReadonlyArray<{ Name: string; DriverClass: string }> = [
        { Name: 'Grid', DriverClass: 'GridViewType' },
        { Name: 'Cards', DriverClass: 'CardsViewType' },
        { Name: 'Timeline', DriverClass: 'TimelineViewType' },
        { Name: 'Map', DriverClass: 'MapViewType' },
        { Name: 'Calendar', DriverClass: 'CalendarViewType' },
        { Name: 'Cluster', DriverClass: 'ClusterViewType' },
        { Name: 'TagCloud', DriverClass: 'TagCloudViewType' },
        { Name: 'Kanban', DriverClass: 'KanbanViewType' },
        { Name: 'Chart', DriverClass: 'ChartViewType' },
        { Name: 'Pivot', DriverClass: 'PivotViewType' },
    ];

    for (const expected of expectedTypes) {
        const row = vtRes.Results.find((r) => r.Name === expected.Name);
        Assert(row !== undefined, `UVP1: MJ: View Types must include '${expected.Name}'`);
        AssertEqual(row!.DriverClass, expected.DriverClass, `UVP1: ${expected.Name} DriverClass`);
        Assert(Boolean(row!.IsActive), `UVP1: ${expected.Name} must be active`);
    }

    // Verify L0 ViewTypeRegistryCore loads the active View Types cleanly from the live provider
    await ViewTypeRegistryCore.Instance.Config(true, ctx.User, ctx.Provider);
    Assert(
        ViewTypeRegistryCore.Instance.ViewTypes.length >= expectedTypes.length,
        `UVP1: ViewTypeRegistryCore loaded ${ViewTypeRegistryCore.Instance.ViewTypes.length} rows, expected >= ${expectedTypes.length}`,
    );
    const hasKanban = ViewTypeRegistryCore.Instance.ViewTypes.some((v) => v.DriverClass === 'KanbanViewType');
    const hasChart = ViewTypeRegistryCore.Instance.ViewTypes.some((v) => v.DriverClass === 'ChartViewType');
    const hasPivot = ViewTypeRegistryCore.Instance.ViewTypes.some((v) => v.DriverClass === 'PivotViewType');
    Assert(hasKanban && hasChart && hasPivot, 'UVP1: ViewTypeRegistryCore must include Kanban, Chart, and Pivot');
}

// ─── UVP2: Consolidated Apps Metadata & UserInfoEngine Layout Prefs ───────────

async function checkUvp2ConsolidatedAppsAndUserSettings(ctx: IntegrationCheckContext): Promise<void> {
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const appsRes = await rv.RunView<MJApplicationEntityType>(
        {
            EntityName: 'MJ: Applications',
            ExtraFilter: "Name IN ('Library', 'File Browser', 'Credentials', 'Permissions', 'Login Studio')",
            ResultType: 'simple',
        },
        ctx.User,
    );
    Assert(appsRes.Success, `UVP2: RunView on MJ: Applications failed: ${appsRes.ErrorMessage}`);

    const libraryApp = appsRes.Results.find((a) => a.Name === 'Library');
    Assert(libraryApp !== undefined, 'UVP2: Library application must exist');
    const libraryNav: NavItemShape[] = libraryApp!.DefaultNavItems ? JSON.parse(libraryApp!.DefaultNavItems) : [];
    Assert(
        libraryNav.some((item) => item.DriverClass === 'FileBrowserResource'),
        'UVP2: Library DefaultNavItems must include consolidated FileBrowserResource',
    );

    for (const retiredName of ['File Browser', 'Credentials', 'Permissions', 'Login Studio']) {
        const retired = appsRes.Results.find((a) => a.Name === retiredName);
        Assert(retired !== undefined, `UVP2: Retired application '${retiredName}' row must remain intact`);
        AssertEqual(retired!.Status, 'Deprecated', `UVP2: '${retiredName}' Status must be Deprecated`);
    }

    // Exercise zero-localStorage preference persistence via UserInfoEngine (MJ: User Settings)
    const testKey = `mj.dataExplorer.layout.it237.${Date.now()}`;
    const payload = JSON.stringify({ density: 'compact', detailWidth: 440, navCollapsed: false });
    await UserInfoEngine.Instance.Config(true, ctx.User, ctx.Provider);
    try {
        const saved = await UserInfoEngine.Instance.SetSetting(testKey, payload, ctx.User);
        Assert(saved, 'UVP2: UserInfoEngine.SetSetting must succeed');
        const verifyRes = await rv.RunView<{ ID: string; Value: string }>(
            {
                EntityName: 'MJ: User Settings',
                ExtraFilter: `UserID = '${ctx.User.ID}' AND Setting = '${testKey}'`,
                ResultType: 'simple',
            },
            ctx.User,
        );
        Assert(verifyRes.Success, `UVP2: RunView on MJ: User Settings failed: ${verifyRes.ErrorMessage}`);
        AssertEqual(verifyRes.Results.length, 1, 'UVP2: Exactly 1 MJ: User Settings row must persist');
        AssertEqual(verifyRes.Results[0].Value, payload, 'UVP2: Persisted MJ: User Settings payload must round-trip');
    } finally {
        const cleanupRes = await rv.RunView<{ ID: string }>(
            {
                EntityName: 'MJ: User Settings',
                ExtraFilter: `UserID = '${ctx.User.ID}' AND Setting = '${testKey}'`,
                ResultType: 'simple',
            },
            ctx.User,
        );
        for (const row of cleanupRes.Results ?? []) {
            const settingEntity = await ctx.Provider.GetEntityObject<MJUserSettingEntity>('MJ: User Settings', ctx.User);
            if (await settingEntity.Load(row.ID)) {
                await settingEntity.Delete();
            }
        }
    }
}

// ─── UVP3: FLS Pill Suppression, SQL Gate & PR #7481 Extended AST ─────────────

async function checkUvp3FlsScrubbingAndExtendedAst(ctx: IntegrationCheckContext): Promise<void> {
    const agentsEntity = ctx.Provider.EntityByName('MJ: AI Agents');
    if (!agentsEntity) {
        throw new Error('UVP3: MJ: AI Agents entity metadata must exist');
    }

    // 1. FLS pill suppression: denied fields must be omitted from FilterPillAdapter output
    const mixedFilter: ExtendedCompositeFilterDescriptor = {
        logic: 'and',
        filters: [
            { field: 'Status', operator: 'eq', value: 'Active' },
            { field: 'Description', operator: 'contains', value: 'secret' },
            {
                related: { kind: 'forward', field: 'TypeID' },
                quantifier: 'any',
                where: { logic: 'and', filters: [{ field: 'Name', operator: 'eq', value: 'Loop' }] },
            },
            {
                list: { listId: '11111111-2222-3333-4444-555555555555' },
                quantifier: 'any',
            },
            {
                field: '__mj_UpdatedAt',
                operator: 'gte',
                value: { relative: 'last', amount: 30, unit: 'days' },
            },
        ],
    };

    Assert(HasExtendedFilterNodes(mixedFilter), 'UVP3: HasExtendedFilterNodes must detect related/list/relative nodes');

    const pills = FilterPillAdapter.ToPills(mixedFilter, {
        EntityInfo: agentsEntity,
        DeniedFields: new Set(['Description']),
        ResolveListName: () => 'Priority Agents',
    });

    AssertEqual(pills.length, 4, 'UVP3: Denied field Description must be suppressed from pills (5 -> 4)');
    Assert(
        !pills.some((p) => p.Field === 'Description'),
        'UVP3: Suppressed Description field must not appear in rendered pills',
    );
    Assert(
        pills.some((p) => p.Kind === 'related' && p.RelatedEntity === 'TypeID'),
        'UVP3: Forward related filter without explicit relatedEntity must fall back cleanly to field name',
    );
    Assert(
        pills.some((p) => p.Kind === 'list' && p.Label.includes('Priority Agents')),
        'UVP3: List filter pill must resolve list name cleanly',
    );

    const afterRemove = FilterPillAdapter.RemovePill(mixedFilter, [0]);
    AssertEqual(afterRemove.filters.length, 4, 'UVP3: RemovePill must return new AST without removed node');

    // 2. ViewerQueryPlanner FLS field-list omission + FieldSecuritySQLGate sanity check
    const flsPlan = ViewerQueryPlanner.Plan({
        EntityInfo: agentsEntity,
        User: ctx.User,
        HostColumnFields: ['ID', 'Name', 'Status', 'Description'],
        DeniedReadFields: new Set(['Description']),
        MaxRows: 5,
    });
    Assert(
        !(flsPlan.DataParams.Fields ?? []).includes('Description'),
        'UVP3: ViewerQueryPlanner must omit denied read fields from planned DataParams.Fields',
    );
    Assert(
        flsPlan.OmittedFields.includes('Description'),
        'UVP3: ViewerQueryPlanner must report denied fields in OmittedFields',
    );

    const safeViolation = FieldSecuritySQLGate.FindViolation("([Status] = 'Active')", {
        TargetEntity: agentsEntity,
        User: ctx.User,
        Dialect: 'sqlserver',
        Catalog: ctx.Provider.Entities,
    });
    AssertEqual(safeViolation, null, 'UVP3: FieldSecuritySQLGate must permit clean Status filter for Owner');
}

// ─── UVP4: Query Builder User View CoreActions End-to-End ─────────────────────

async function checkUvp4UserViewCoreActions(ctx: IntegrationCheckContext): Promise<void> {
    await ActionEngineServer.Instance.Config(false, ctx.User, ctx.Provider);

    const createAction = ActionEngineServer.Instance.Actions.find((a) => a.Name === 'Create User View');
    const updateAction = ActionEngineServer.Instance.Actions.find((a) => a.Name === 'Update User View');
    const listAction = ActionEngineServer.Instance.Actions.find((a) => a.Name === 'List User Views');
    Assert(createAction !== undefined, 'UVP4: Create User View action must be registered in metadata');
    Assert(updateAction !== undefined, 'UVP4: Update User View action must be registered in metadata');
    Assert(listAction !== undefined, 'UVP4: List User Views action must be registered in metadata');

    const uniqueName = `IT237 User View ${Date.now()}`;
    let createdViewId: string | null = null;
    let createdSharePermId: string | null = null;
    let shareRecipientUserId: string | null = null;

    try {
        // 1. Create User View with structured FilterStateJson (dry-run + save)
        const createRes = await ActionEngineServer.Instance.RunAction({
            Action: createAction!,
            ContextUser: ctx.User,
            Provider: ctx.Provider,
            Filters: [],
            Params: [
                { Name: 'Name', Value: uniqueName, Type: 'Input' },
                { Name: 'EntityName', Value: 'MJ: AI Agents', Type: 'Input' },
                { Name: 'Description', Value: 'Created by IT237 integration test', Type: 'Input' },
                { Name: 'ViewTypeName', Value: 'Grid', Type: 'Input' },
                {
                    Name: 'FilterStateJson',
                    Value: JSON.stringify({
                        logic: 'and',
                        filters: [{ field: 'Status', operator: 'eq', value: 'Active' }],
                    }),
                    Type: 'Input',
                },
            ],
        });
        Assert(createRes.Success, `UVP4: Create User View failed: ${createRes.Message}`);

        const viewId = getOutputParamValue(createRes.Params, 'ViewID');
        Assert(typeof viewId === 'string' && viewId.length > 0, 'UVP4: Create User View must emit ViewID');
        createdViewId = viewId as string;

        const deepLink = getOutputParamValue(createRes.Params, 'DeepLinkUrl');
        const directUrl = getOutputParamValue(createRes.Params, 'DirectViewUrl');
        Assert(typeof deepLink === 'string' && deepLink.includes('/app/data-explorer'), 'UVP4: DeepLinkUrl must target /app/data-explorer');
        Assert(typeof directUrl === 'string' && directUrl.includes('/resource/view/'), 'UVP4: DirectViewUrl must target /resource/view/');

        // 2. List User Views finds the created view
        const listRes = await ActionEngineServer.Instance.RunAction({
            Action: listAction!,
            ContextUser: ctx.User,
            Provider: ctx.Provider,
            Filters: [],
            Params: [
                { Name: 'EntityName', Value: 'MJ: AI Agents', Type: 'Input' },
                { Name: 'SearchText', Value: uniqueName, Type: 'Input' },
            ],
        });
        Assert(listRes.Success, `UVP4: List User Views failed: ${listRes.Message}`);
        const views = getOutputParamValue(listRes.Params, 'Views') as Array<{ ViewID?: string; ID?: string; Name?: string }> | undefined;
        Assert(Array.isArray(views) && views.some((v) => UUIDsEqual(v.ViewID ?? v.ID, createdViewId)), 'UVP4: List User Views must include newly created view');

        // 3. Update User View switches ViewTypeName to Kanban & updates Description
        const updateRes = await ActionEngineServer.Instance.RunAction({
            Action: updateAction!,
            ContextUser: ctx.User,
            Provider: ctx.Provider,
            Filters: [],
            Params: [
                { Name: 'ViewID', Value: createdViewId, Type: 'Input' },
                { Name: 'Description', Value: 'Updated by IT237 to Kanban', Type: 'Input' },
                { Name: 'ViewTypeName', Value: 'Kanban', Type: 'Input' },
            ],
        });
        Assert(updateRes.Success, `UVP4: Update User View failed: ${updateRes.Message}`);
        AssertEqual(
            getOutputParamValue(updateRes.Params, 'ViewTypeName'),
            'Kanban',
            'UVP4: Update User View must switch ViewTypeName to Kanban',
        );

        // 4. Invalid filter fails closed via dry-run (INVALID_FILTER)
        const invalidRes = await ActionEngineServer.Instance.RunAction({
            Action: createAction!,
            ContextUser: ctx.User,
            Provider: ctx.Provider,
            Filters: [],
            Params: [
                { Name: 'Name', Value: `${uniqueName} Invalid`, Type: 'Input' },
                { Name: 'EntityName', Value: 'MJ: AI Agents', Type: 'Input' },
                {
                    Name: 'FilterStateJson',
                    Value: JSON.stringify({
                        logic: 'and',
                        filters: [{ field: 'NonExistentField_IT237', operator: 'eq', value: 'x' }],
                    }),
                    Type: 'Input',
                },
            ],
        });
        Assert(!invalidRes.Success, 'UVP4: Create User View with unknown field must fail closed');
        AssertEqual(invalidRes.Result?.ResultCode, 'INVALID_FILTER', 'UVP4: Invalid filter must return INVALID_FILTER');

        // 5. Sharing the User View as a Person user creates an MJ: User Notifications row for the recipient user
        //    (Note: Owner/System-type grantors have origin='System' which MJ's scoped config intentionally quiets.)
        const rv = RunView.FromMetadataProvider(ctx.Provider);
        const personUsersRes = await rv.RunView<{ ID: string; Name: string; Email: string; Type: string }>(
            {
                EntityName: 'MJ: Users',
                ExtraFilter: "Type = 'User' AND IsActive = 1",
                OrderBy: 'Name ASC',
                MaxRows: 2,
                ResultType: 'simple',
            },
            ctx.User,
        );
        Assert(personUsersRes.Success, `UVP4: Query for person users failed: ${personUsersRes.ErrorMessage}`);
        if (personUsersRes.Results.length >= 2 && createdViewId) {
            const grantorRow = personUsersRes.Results[0];
            const grantorUserId = grantorRow.ID;
            shareRecipientUserId = personUsersRes.Results[1].ID;

            // Transfer view ownership to the Person grantor and act as that grantor so
            // MJResourcePermissionEntityServer enforces owner authorization AND dispatches a Person-origin notification
            const viewToShare = await ctx.Provider.GetEntityObject<MJUserViewEntityExtended>('MJ: User Views', ctx.User);
            Assert(await viewToShare.Load(createdViewId), 'UVP4: Failed to load created view for share test');
            viewToShare.UserID = grantorUserId;
            Assert(await viewToShare.Save(), `UVP4: Failed to assign grantor UserID on view: ${viewToShare.LatestResult?.Message ?? ''}`);

            const grantorUser = new UserInfo(ctx.Provider, {
                ID: grantorRow.ID,
                Name: grantorRow.Name,
                Email: grantorRow.Email,
                Type: 'User',
                IsActive: true,
                UserRoles: ctx.User.UserRoles,
            });

            const permEngine = ResourcePermissionEngine.GetProviderInstance<ResourcePermissionEngine>(
                ctx.Provider,
                ResourcePermissionEngine,
            ) as ResourcePermissionEngine;
            await permEngine.Config(false, ctx.User, ctx.Provider);
            const userViewsRtId = permEngine.ResourceTypeIdByName('User Views');
            Assert(Boolean(userViewsRtId), 'UVP4: Resource type "User Views" must be registered');

            const permEntity = await ctx.Provider.GetEntityObject<MJResourcePermissionEntity>('MJ: Resource Permissions', grantorUser);
            permEntity.NewRecord();
            permEntity.ResourceTypeID = userViewsRtId!;
            permEntity.ResourceRecordID = createdViewId;
            permEntity.Type = 'User';
            permEntity.UserID = shareRecipientUserId;
            permEntity.PermissionLevel = 'View';
            permEntity.Status = 'Approved';
            permEntity.SharedByUserID = grantorUserId;
            const permSaved = await permEntity.Save();
            Assert(permSaved, `UVP4: Saving User View share permission failed: ${permEntity.LatestResult?.Message ?? ''}`);
            createdSharePermId = permEntity.ID;

            // Share notification dispatch runs fire-and-forget; poll briefly (up to 3s) for the created notification row
            const SHARE_NOTIFY_POLL_ATTEMPTS = 15;
            const SHARE_NOTIFY_POLL_DELAY_MS = 200;
            let matchedNotifications: Array<{ ID: string; ResourceRecordID: string | null; Title: string }> = [];
            for (let attempt = 0; attempt < SHARE_NOTIFY_POLL_ATTEMPTS; attempt++) {
                const notifRes = await rv.RunView<{ ID: string; ResourceRecordID: string | null; Title: string }>(
                    {
                        EntityName: 'MJ: User Notifications',
                        ExtraFilter: `UserID = '${shareRecipientUserId}' AND ResourceRecordID = '${createdViewId}'`,
                        ResultType: 'simple',
                    },
                    ctx.User,
                );
                if (notifRes.Success && notifRes.Results.length > 0) {
                    matchedNotifications = notifRes.Results;
                    break;
                }
                await new Promise((resolve) => setTimeout(resolve, SHARE_NOTIFY_POLL_DELAY_MS));
            }
            Assert(
                matchedNotifications.length > 0,
                `UVP4: Sharing User View ${createdViewId} with user ${shareRecipientUserId} must create an MJ: User Notifications row`,
            );
        }
    } finally {
        if (shareRecipientUserId && createdViewId) {
            const rvCleanup = RunView.FromMetadataProvider(ctx.Provider);
            const notifCleanupRes = await rvCleanup.RunView<{ ID: string }>(
                {
                    EntityName: 'MJ: User Notifications',
                    ExtraFilter: `UserID = '${shareRecipientUserId}' AND ResourceRecordID = '${createdViewId}'`,
                    ResultType: 'simple',
                },
                ctx.User,
            );
            for (const row of notifCleanupRes.Results ?? []) {
                const notifEntity = await ctx.Provider.GetEntityObject<MJUserNotificationEntity>('MJ: User Notifications', ctx.User);
                if (await notifEntity.Load(row.ID)) {
                    await notifEntity.Delete();
                }
            }
        }
        if (createdSharePermId) {
            const permCleanup = await ctx.Provider.GetEntityObject<MJResourcePermissionEntity>('MJ: Resource Permissions', ctx.User);
            if (await permCleanup.Load(createdSharePermId)) {
                await permCleanup.Delete();
            }
        }
        if (createdViewId) {
            const viewEntity = await ctx.Provider.GetEntityObject<MJUserViewEntityExtended>('MJ: User Views', ctx.User);
            if (await viewEntity.Load(createdViewId)) {
                await viewEntity.Delete();
            }
        }
    }
}

// ─── UVP5: ViewerQueryPlanner Live RunView + GridEditSessionCore ──────────────

async function checkUvp5ViewerQueryPlannerAndEditSession(ctx: IntegrationCheckContext): Promise<void> {
    const agentsEntity = ctx.Provider.EntityByName('MJ: AI Agents');
    if (!agentsEntity) {
        throw new Error('UVP5: MJ: AI Agents entity metadata must exist');
    }

    const draftFilter: CompositeFilterDescriptor = {
        logic: 'and',
        filters: [{ field: 'Status', operator: 'eq', value: 'Active' }],
    };

    const plan = ViewerQueryPlanner.Plan({
        EntityInfo: agentsEntity,
        User: ctx.User,
        DraftFilter: draftFilter,
        HostColumnFields: ['ID', 'Name', 'Status'],
        MaxRows: 10,
        HasDraftChanges: true,
    });

    AssertEqual(plan.DataParams.EntityName, 'MJ: AI Agents', 'UVP5: Planned EntityName');
    AssertEqual(plan.WireFormat, 'columnar', 'UVP5: Planned WireFormat must default to columnar');
    Assert(plan.CountFingerprint.length > 0, 'UVP5: CountFingerprint must be computed');

    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const dataRes = await rv.RunView<Record<string, unknown>>(plan.DataParams, ctx.User);
    Assert(dataRes.Success, `UVP5: Planned DataParams RunView failed: ${dataRes.ErrorMessage}`);

    const aggParams = ViewerQueryPlanner.BuildAggregateParams({
        EntityInfo: agentsEntity,
        Filter: draftFilter,
        HasDraftChanges: true,
        Aggregates: [{ expression: 'COUNT(*)', alias: 'totalActive' }],
    });
    const aggRes = await rv.RunView(aggParams, ctx.User);
    Assert(aggRes.Success, `UVP5: Planned AggregateParams RunView failed: ${aggRes.ErrorMessage}`);
    Assert((aggRes.AggregateResults?.length ?? 0) === 1, 'UVP5: Aggregate query must return 1 result');

    // GridEditSessionCore eligibility on live EntityInfo
    const cache = BuildEntityFieldEditEligibilityCache(agentsEntity, ctx.User);
    Assert(!CanInlineEditField(cache, 'ID').editable, 'UVP5: Primary key ID must never be inline-editable');
    Assert(CanInlineEditField(cache, 'Description').editable, 'UVP5: Standard Description field must be inline-editable for Owner');
}

// ─── UVP6: Shipped Viewing ComponentSpecs & Pure-TS Utilities ─────────────────

async function checkUvp6ViewingComponentSpecs(ctx: IntegrationCheckContext): Promise<void> {
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const names = [
        'UserViewViewer',
        'EntityDataGrid',
        'FilterPillBar',
        'RecordCardGrid',
        'KanbanBoard',
        'PivotMatrix',
        'ViewingQueryHelpers',
        'ViewingFilterHelpers',
    ];
    const inList = names.map((n) => `'${n}'`).join(', ');
    const compRes = await rv.RunView<MJComponentEntityType>(
        {
            EntityName: 'MJ: Components',
            ExtraFilter: `Name IN (${inList})`,
            ResultType: 'simple',
        },
        ctx.User,
    );
    Assert(compRes.Success, `UVP6: RunView on MJ: Components failed: ${compRes.ErrorMessage}`);

    for (const expectedName of names) {
        const row = compRes.Results.find((c) => c.Name === expectedName);
        Assert(row !== undefined, `UVP6: MJ: Components must include shipped viewing component '${expectedName}'`);
        Assert(Boolean(row!.Specification), `UVP6: '${expectedName}' must have a non-empty Specification`);
        const spec: ParsedComponentSpec = JSON.parse(row!.Specification!);
        if (expectedName === 'ViewingQueryHelpers' || expectedName === 'ViewingFilterHelpers') {
            AssertEqual(spec.language, 'ts', `UVP6: '${expectedName}' must declare language='ts'`);
            AssertEqual(spec.type, 'utility', `UVP6: '${expectedName}' must declare type='utility'`);
        } else if (expectedName === 'UserViewViewer') {
            Assert(
                Array.isArray(spec.dataRequirements?.views) || spec.language === 'tsx',
                'UVP6: UserViewViewer must carry valid TSX / views specification',
            );
        }
    }
}

export const UserViewsPlatformChecks: NamedCheck[] = [
    {
        Id: 'user-views-platform.UVP1',
        Name: 'Pluggable MJ: View Types metadata and L0 ViewTypeRegistryCore parity',
        Fn: checkUvp1ViewTypesMetadata,
    },
    {
        Id: 'user-views-platform.UVP2',
        Name: 'Consolidated Explorer applications metadata and UserInfoEngine layout preference round-trip',
        Fn: checkUvp2ConsolidatedAppsAndUserSettings,
        RequiresMutation: true,
    },
    {
        Id: 'user-views-platform.UVP3',
        Name: 'FLS pill suppression, FieldSecuritySQLGate blocking, and PR #7481 extended AST pill conversion',
        Fn: checkUvp3FlsScrubbingAndExtendedAst,
    },
    {
        Id: 'user-views-platform.UVP4',
        Name: 'Query Builder Create/List/Update User View CoreActions lifecycle and dry-run INVALID_FILTER gate',
        Fn: checkUvp4UserViewCoreActions,
        RequiresMutation: true,
    },
    {
        Id: 'user-views-platform.UVP5',
        Name: 'ViewerQueryPlanner live columnar RunView + aggregates and GridEditSessionCore eligibility',
        Fn: checkUvp5ViewerQueryPlannerAndEditSession,
    },
    {
        Id: 'user-views-platform.UVP6',
        Name: 'Shipped viewing ComponentSpecs and pure-TS utility metadata integrity',
        Fn: checkUvp6ViewingComponentSpecs,
    },
];

for (const check of UserViewsPlatformChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
