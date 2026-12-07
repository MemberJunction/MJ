/**
 * @fileoverview Canon Metric Threshold Trigger evaluation service
 * (Wave 8 Slice 8.2 / Decisions A55, A56, A60, A61, S10, S13/S19, and Post-Merge Q7).
 *
 * Evaluates active `MJ: Graph Metric Triggers` for a graph:
 * 1. Resolves the measuring query: explicit `trigger.QueryID` OR an approved `Measures` edge
 *    pointing to `trigger.GraphConceptID` (`SourceEntity = 'MJ: Queries'`, `Status = 'Approved'`).
 * 2. Executes the measuring query strictly as `trigger.RunAsUserID` (Decision S10 — never escalates
 *    to SystemUser for query execution!).
 * 3. Extracts numeric `trigger.ValueFieldName` from row 0 and compares via {@link EvaluateMetricThreshold}.
 * 4. Persists `MJ: Graph Metric Trigger Events` inside `ServerEngine` authority (`GRAPH_METRIC_TRIGGER_WRITE_EVENT_OPERATION`):
 *    - Threshold crossed -> raises ONE `Breached` (`Status = 'Open'`) event (suppressing repeats inside `CooldownMinutes`
 *      and keeping one open event once breached across sweeps), dispatches notifications strictly to recipients who
 *      hold graph `Read` permission (Q7 — skipping non-readers cleanly), executes optional `ActionID` as `RunAsUserID`,
 *      and records notified recipients, skipped recipients with reasons, and action execution results on the event.
 *    - Returned within bounds after an open breach -> raises ONE `Recovered` (`Status = 'Resolved'`, S13/S19) event
 *      and transitions the prior open breach to `Resolved`.
 *    - Missing query, query execution failure, or non-numeric field -> raises ONE `Error` (`Status = 'Resolved'`, S13/S19).
 *
 * @module @memberjunction/core-actions
 */

import {
    DatabaseProviderBase,
    LogError,
    RunInEntityTransaction,
    RunQuery,
    RunView,
    ServerOperationScopeManager,
    UserInfo,
    UserRoleInfo,
    WellKnownUserSource,
    type IMetadataProvider,
} from '@memberjunction/core';
import {
    EvaluateMetricThreshold,
    GRAPH_METRIC_TRIGGER_EVENTS_ENTITY,
    GRAPH_METRIC_TRIGGER_WRITE_EVENT_OPERATION,
    GRAPH_METRIC_TRIGGERS_ENTITY,
    GraphEngine,
    MJActionEntity,
    MJGraphEntity,
    MJGraphMetricTriggerEntity,
    MJGraphMetricTriggerEventEntity,
    MJUserNotificationEntity,
    QueryEngine,
    ResourceTypeEngine,
    UserInfoEngine,
} from '@memberjunction/core-entities';
import { ActionEngineServer } from '@memberjunction/actions';
import { ActionEngineBase, RunActionParams, type ActionParam } from '@memberjunction/actions-base';
import { NotificationEngine, type NotificationResult, type SendNotificationParams } from '@memberjunction/notifications';
import { EscapeSQLString, IsValidUUID, SafeJSONParse, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';

const GRAPH_EDGES_ENTITY = 'MJ: Graph Edges';
const GRAPH_CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const QUERIES_ENTITY = 'MJ: Queries';
const USERS_ENTITY = 'MJ: Users';
const USER_ROLES_ENTITY = 'MJ: User Roles';
const USER_NOTIFICATIONS_ENTITY = 'MJ: User Notifications';
const RECORDS_RESOURCE_TYPE_NAME = 'Records';

/** Seeded `MJ: User Notification Types` row name for Canon metric trigger breaches. */
export const CANON_METRIC_TRIGGER_NOTIFICATION_TYPE = 'Canon Metric Trigger';

// Leaves margin inside MJ: User Notifications.Title (nvarchar(255)).
const NOTIFICATION_TITLE_MAX_CHARS = 250;
// Milliseconds in one minute for CooldownMinutes threshold arithmetic.
const MILLISECONDS_PER_MINUTE = 60_000;

/** Source field(s) that nominated a notification recipient on a trigger. */
export type MetricNotificationSource = 'NotifyUserID' | 'NotifyRoleID';

/** Recorded audit entry for a user notified on a metric breach. */
export interface MetricTriggerNotifiedRecipientRecord {
    readonly UserID: string;
    readonly Sources: readonly MetricNotificationSource[];
    readonly RoleID: string | null;
    readonly NotificationID: string | null;
    readonly DeliveryChannels: {
        readonly InApp: boolean;
        readonly Email: boolean;
        readonly SMS: boolean;
    };
    readonly UsedDirectFallback: boolean;
}

/** Recorded audit entry for a nominated user or role skipped on a metric breach (Decision Q7). */
export interface MetricTriggerSkippedRecipientRecord {
    readonly TargetType: 'User' | 'Role';
    readonly UserID: string | null;
    readonly RoleID: string | null;
    readonly Sources: readonly MetricNotificationSource[];
    readonly Reason: string;
}

/** Summary of notification delivery and Q7 permission filtering for a single breach event. */
export interface MetricTriggerNotificationDispatchSummary {
    readonly HasTargets: boolean;
    readonly CandidateCount: number;
    readonly NotifiedCount: number;
    readonly SkippedCount: number;
    readonly Notified: readonly MetricTriggerNotifiedRecipientRecord[];
    readonly Skipped: readonly MetricTriggerSkippedRecipientRecord[];
}

/** Summary of optional breach action execution run strictly as `trigger.RunAsUserID`. */
export interface MetricTriggerActionExecutionRecord {
    readonly ActionID: string;
    readonly ActionName: string | null;
    readonly ExecutedAsUserID: string;
    readonly Attempted: boolean;
    readonly Success: boolean;
    readonly ResultCode: string | null;
    readonly ActionExecutionLogID: string | null;
    readonly Message: string;
}

/** Optional caller-supplied query executor override for deterministic unit testing. */
export type MetricQueryExecutor = (params: {
    readonly QueryID: string;
    readonly Parameters: Record<string, unknown>;
    readonly RunAsUser: UserInfo;
    readonly Provider: IMetadataProvider;
}) => Promise<{ readonly Success: boolean; readonly Results?: readonly Record<string, unknown>[]; readonly ErrorMessage?: string }>;

/** Optional caller-supplied notification sender override for deterministic unit testing. */
export type MetricNotificationSender = (params: {
    readonly SendParams: SendNotificationParams;
    readonly SysUser: UserInfo;
    readonly Provider: IMetadataProvider;
}) => Promise<NotificationResult>;

/** Optional caller-supplied action executor override for deterministic unit testing. */
export type MetricActionExecutor = (params: {
    readonly ActionID: string;
    readonly Trigger: MJGraphMetricTriggerEntity;
    readonly Graph: MJGraphEntity;
    readonly EventID: string;
    readonly QueryID: string;
    readonly MeasuredValue: number;
    readonly ScheduledJobRunID: string | null;
    readonly RunAsUser: UserInfo;
    readonly SysUser: UserInfo;
    readonly Provider: IMetadataProvider;
}) => Promise<MetricTriggerActionExecutionRecord>;

/** Input for {@link EvaluateCanonMetricTriggersForGraph}. */
export interface EvaluateCanonMetricTriggersInput {
    readonly GraphID: string;
    readonly TriggerID?: string | null;
    readonly ScheduledJobRunID?: string | null;
    readonly QueryExecutor?: MetricQueryExecutor;
    readonly NotificationSender?: MetricNotificationSender;
    readonly ActionExecutor?: MetricActionExecutor;
}

/** Per-trigger evaluation outcome. */
export interface MetricTriggerEvaluationOutcome {
    readonly TriggerID: string;
    readonly TriggerName: string;
    readonly GraphConceptID: string;
    readonly QueryID: string | null;
    readonly MeasuredValue: number | null;
    readonly Outcome: 'Breached' | 'CooldownSuppressed' | 'StillBreached' | 'Recovered' | 'WithinThreshold' | 'Error';
    readonly EventID: string | null;
    readonly Message: string;
    readonly NotificationSummary?: MetricTriggerNotificationDispatchSummary;
    readonly ActionExecution?: MetricTriggerActionExecutionRecord | null;
}

/** Aggregate result of {@link EvaluateCanonMetricTriggersForGraph}. */
export interface EvaluateCanonMetricTriggersResult {
    readonly GraphID: string;
    readonly GraphName: string;
    readonly EvaluatedCount: number;
    readonly BreachedCount: number;
    readonly RecoveredCount: number;
    readonly ErrorCount: number;
    readonly Outcomes: readonly MetricTriggerEvaluationOutcome[];
}

interface CandidateRecipient {
    readonly UserID: string;
    readonly Sources: Set<MetricNotificationSource>;
    RoleID: string | null;
}

interface UserRow {
    ID: string;
    Name: string;
    FirstName?: string | null;
    LastName?: string | null;
    Email?: string | null;
    Type?: UserInfo['Type'];
    IsActive?: boolean | number | null;
}

interface UserRoleRow {
    UserID: string;
    RoleID: string;
    Role?: string | null;
}

function parseQueryParameters(raw: string | null | undefined): Record<string, unknown> {
    if (!raw || !raw.trim()) {
        return {};
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch (parseErr: unknown) {
        // Running the query with no parameters would measure something other than what the trigger
        // describes. The caller reports this trigger as an Error for the sweep.
        const msg = parseErr instanceof Error ? parseErr.message : String(parseErr);
        throw new Error(`QueryParameters is not valid JSON: ${msg}`);
    }
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
    }
    throw new Error('QueryParameters must be a JSON object.');
}

function extractNumericField(row: Record<string, unknown>, fieldName: string): number | null {
    if (fieldName in row) {
        const val = row[fieldName];
        if (typeof val === 'number' && Number.isFinite(val)) return val;
        if (typeof val === 'string' && val.trim().length > 0) {
            const num = Number(val);
            if (Number.isFinite(num)) return num;
        }
    }
    const lower = fieldName.toLowerCase();
    for (const [k, val] of Object.entries(row)) {
        if (k.toLowerCase() === lower) {
            if (typeof val === 'number' && Number.isFinite(val)) return val;
            if (typeof val === 'string' && val.trim().length > 0) {
                const num = Number(val);
                if (Number.isFinite(num)) return num;
            }
        }
    }
    return null;
}

function providersTargetDifferentStore(
    configuredProvider: IMetadataProvider | undefined,
    targetProvider: IMetadataProvider,
): boolean {
    if (!configuredProvider || configuredProvider === targetProvider) {
        return false;
    }
    const configuredConn = configuredProvider.InstanceConnectionString?.trim();
    const targetConn = targetProvider.InstanceConnectionString?.trim();
    if (configuredConn && targetConn) {
        return configuredConn !== targetConn;
    }
    // Partial test mocks without InstanceConnectionString still fall back to reference inequality.
    return true;
}

function isMissingNotificationTypeError(errorMessage: string | null | undefined): boolean {
    return Boolean(errorMessage && errorMessage.toLowerCase().includes('notification type not found'));
}

async function ensureGraphEngineConfigured(user: UserInfo, provider: IMetadataProvider): Promise<void> {
    const needsRefresh =
        GraphEngine.Instance.Loaded &&
        providersTargetDifferentStore(GraphEngine.Instance.ProviderToUse, provider);
    await GraphEngine.Instance.Config(needsRefresh, user, provider);
}

async function ensureQueryEngineReady(
    queryId: string,
    sysUser: UserInfo,
    provider: IMetadataProvider,
): Promise<void> {
    const needsProviderRefresh =
        QueryEngine.Instance.Loaded &&
        providersTargetDifferentStore(QueryEngine.Instance.ProviderToUse, provider);
    await QueryEngine.Instance.Config(needsProviderRefresh, sysUser, provider);
    if (!QueryEngine.Instance.Queries.some((q) => UUIDsEqual(q.ID, queryId))) {
        // Pick up newly approved queries or Query Permissions added after engine startup.
        await QueryEngine.Instance.Config(true, sysUser, provider);
    }
}

async function resolveMeasuringQueryId(
    trigger: MJGraphMetricTriggerEntity,
    sysUser: UserInfo,
    provider: IMetadataProvider,
): Promise<string | null> {
    if (trigger.QueryID && trigger.QueryID.trim().length > 0) {
        return trigger.QueryID.trim();
    }
    await ensureGraphEngineConfigured(sysUser, provider);
    const measuresType = GraphEngine.Instance.EdgeTypes.find(
        (et) => et.Name.trim().toLowerCase() === 'measures',
    );
    const queriesEntity = provider.EntityByName(QUERIES_ENTITY);
    if (!measuresType || !queriesEntity) {
        return null;
    }
    const conceptsEntity = provider.EntityByName(GRAPH_CONCEPTS_ENTITY);
    const targetEntityClause = conceptsEntity
        ? `AND [TargetEntityID] = '${EscapeSQLString(conceptsEntity.ID)}' `
        : '';
    const res = await RunView.FromMetadataProvider(provider).RunView<{ SourceRecordID: string }>(
        {
            EntityName: GRAPH_EDGES_ENTITY,
            ExtraFilter:
                `[GraphID] = '${EscapeSQLString(trigger.GraphID)}' ` +
                `AND [EdgeTypeID] = '${EscapeSQLString(measuresType.ID)}' ` +
                `AND [SourceEntityID] = '${EscapeSQLString(queriesEntity.ID)}' ` +
                targetEntityClause +
                `AND [TargetRecordID] = '${EscapeSQLString(trigger.GraphConceptID)}' ` +
                `AND [Status] = 'Approved'`,
            Fields: ['SourceRecordID'],
            OrderBy: 'Weight DESC, __mj_CreatedAt ASC',
            MaxRows: 1,
            ResultType: 'simple',
            BypassCache: true,
        },
        sysUser,
    );
    if (!res.Success) {
        throw new Error(
            `Could not resolve Measures edge query for trigger '${trigger.ID}': ${res.ErrorMessage || 'unknown error'}`,
        );
    }
    const first = Array.isArray(res.Results) ? res.Results[0] : undefined;
    return first?.SourceRecordID ?? null;
}

/**
 * Loads live user rows and ALL of their role memberships directly from DB (`sysUser`),
 * ensuring newly provisioned test users, role changes, and deactivated accounts are accurate.
 */
async function loadLiveUsersWithRoles(
    userIds: readonly string[],
    sysUser: UserInfo,
    provider: IMetadataProvider,
): Promise<{ readonly Loaded: boolean; readonly UsersById: UUIDMap<UserInfo> }> {
    const usersById = new UUIDMap<UserInfo>();
    const validIds = Array.from(new Set(userIds.filter((id) => IsValidUUID(id))));
    if (validIds.length === 0) {
        return { Loaded: true, UsersById: usersById };
    }
    const inList = validIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
    const rv = RunView.FromMetadataProvider(provider);
    const [usersRes, rolesRes] = await Promise.all([
        rv.RunView<UserRow>(
            {
                EntityName: USERS_ENTITY,
                ExtraFilter: `[ID] IN (${inList})`,
                Fields: ['ID', 'Name', 'FirstName', 'LastName', 'Email', 'Type', 'IsActive'],
                IgnoreMaxRows: true,
                ResultType: 'simple',
                BypassCache: true,
            },
            sysUser,
        ),
        rv.RunView<UserRoleRow>(
            {
                EntityName: USER_ROLES_ENTITY,
                ExtraFilter: `[UserID] IN (${inList})`,
                Fields: ['UserID', 'RoleID', 'Role'],
                IgnoreMaxRows: true,
                ResultType: 'simple',
                BypassCache: true,
            },
            sysUser,
        ),
    ]);
    if (!usersRes.Success || !rolesRes.Success) {
        LogError(
            `EvaluateCanonMetricTriggersForGraph: failed loading user/role records: ${usersRes.ErrorMessage || rolesRes.ErrorMessage || 'unknown error'}`,
        );
        return { Loaded: false, UsersById: usersById };
    }
    const rolesByUser = new UUIDMap<UserRoleInfo[]>();
    for (const roleRow of rolesRes.Results ?? []) {
        if (!roleRow.UserID || !roleRow.RoleID) {
            continue;
        }
        const list = rolesByUser.Get(roleRow.UserID) ?? [];
        list.push(
            new UserRoleInfo({
                UserID: roleRow.UserID,
                RoleID: roleRow.RoleID,
                Role: roleRow.Role ?? '',
            }),
        );
        rolesByUser.Set(roleRow.UserID, list);
    }
    for (const userRow of usersRes.Results ?? []) {
        if (!userRow.ID) {
            continue;
        }
        const isActive = userRow.IsActive === true || userRow.IsActive === 1;
        const userInfo = new UserInfo(provider, {
            ID: userRow.ID,
            Name: userRow.Name,
            FirstName: userRow.FirstName ?? undefined,
            LastName: userRow.LastName ?? undefined,
            Email: userRow.Email ?? undefined,
            Type: userRow.Type ?? 'User',
            IsActive: isActive,
            UserRoles: rolesByUser.Get(userRow.ID) ?? [],
        });
        usersById.Set(userRow.ID, userInfo);
    }
    return { Loaded: true, UsersById: usersById };
}

async function resolveRunAsUser(
    runAsUserId: string,
    sysUser: UserInfo,
    provider: IMetadataProvider,
): Promise<UserInfo | null> {
    if (!IsValidUUID(runAsUserId)) {
        return null;
    }
    const loaded = await loadLiveUsersWithRoles([runAsUserId], sysUser, provider);
    if (!loaded.Loaded) {
        return null;
    }
    const resolved = loaded.UsersById.Get(runAsUserId);
    if (resolved) {
        // ADV-8: Refuse inactive RunAsUserID so disabled accounts cannot evaluate triggers.
        return resolved.IsActive ? resolved : null;
    }
    if (UUIDsEqual(sysUser.ID, runAsUserId)) {
        return sysUser.IsActive ? sysUser : null;
    }
    return null;
}

async function defaultQueryExecutor(
    params: {
        readonly QueryID: string;
        readonly Parameters: Record<string, unknown>;
        readonly RunAsUser: UserInfo;
        readonly Provider: IMetadataProvider;
    },
    sysUser: UserInfo,
): Promise<{ readonly Success: boolean; readonly Results?: readonly Record<string, unknown>[]; readonly ErrorMessage?: string }> {
    // Ensure QueryEngine has loaded queries & Query Permissions for this provider before RunQuery executes strictly as RunAsUser.
    await ensureQueryEngineReady(params.QueryID, sysUser, params.Provider);
    // ADV-8: Always route RunQuery through the supplied DatabaseProviderBase rather than the global provider.
    const rq = params.Provider instanceof DatabaseProviderBase ? new RunQuery(params.Provider) : new RunQuery();
    const res = await rq.RunQuery(
        {
            QueryID: params.QueryID,
            Parameters: params.Parameters,
        },
        params.RunAsUser,
    );
    return {
        Success: res.Success,
        Results: Array.isArray(res.Results) ? (res.Results as Record<string, unknown>[]) : [],
        ErrorMessage: res.ErrorMessage,
    };
}

async function isEventTypeInsideCooldown(
    trigger: MJGraphMetricTriggerEntity,
    eventType: 'Error',
    sysUser: UserInfo,
    provider: IMetadataProvider,
): Promise<boolean> {
    const cooldownMs = Math.max(0, trigger.CooldownMinutes) * MILLISECONDS_PER_MINUTE;
    if (cooldownMs <= 0) {
        return false;
    }
    const res = await RunView.FromMetadataProvider(provider).RunView<{ TriggeredAt: Date | string }>(
        {
            EntityName: GRAPH_METRIC_TRIGGER_EVENTS_ENTITY,
            ExtraFilter: `[MetricTriggerID] = '${EscapeSQLString(trigger.ID)}' AND [EventType] = '${eventType}'`,
            Fields: ['TriggeredAt'],
            OrderBy: 'TriggeredAt DESC',
            MaxRows: 1,
            ResultType: 'simple',
            BypassCache: true,
        },
        sysUser,
    );
    const latest = res.Success && Array.isArray(res.Results) ? res.Results[0] : undefined;
    if (!latest) {
        return false;
    }
    return Date.now() - new Date(latest.TriggeredAt).getTime() < cooldownMs;
}

async function persistTriggerEvent(
    params: {
        readonly Trigger: MJGraphMetricTriggerEntity;
        readonly QueryID: string | null;
        readonly ScheduledJobRunID: string | null;
        readonly EventType: MJGraphMetricTriggerEventEntity['EventType'];
        readonly MeasuredValue: number | null;
        readonly Status: MJGraphMetricTriggerEventEntity['Status'];
        readonly Details: Record<string, unknown>;
        readonly ResolveOpenBreachEventIDs?: readonly string[];
    },
    sysUser: UserInfo,
    provider: IMetadataProvider,
): Promise<string> {
    return ServerOperationScopeManager.Instance.RunWithAuthority(
        {
            operationKey: GRAPH_METRIC_TRIGGER_WRITE_EVENT_OPERATION,
            allowedEntities: [GRAPH_METRIC_TRIGGER_EVENTS_ENTITY],
            source: 'ServerEngine',
            userId: sysUser.ID,
        },
        async () => {
            return RunInEntityTransaction(provider instanceof DatabaseProviderBase ? provider : undefined, async () => {
                const ev = await provider.GetEntityObject<MJGraphMetricTriggerEventEntity>(
                    GRAPH_METRIC_TRIGGER_EVENTS_ENTITY,
                    sysUser,
                );
                ev.NewRecord();
                ev.MetricTriggerID = params.Trigger.ID;
                ev.GraphID = params.Trigger.GraphID;
                ev.QueryID = params.QueryID;
                ev.ScheduledJobRunID = params.ScheduledJobRunID;
                ev.EventType = params.EventType;
                ev.MeasuredValue = params.MeasuredValue;
                ev.ThresholdValue = params.Trigger.ThresholdValue;
                ev.UpperThresholdValue = params.Trigger.UpperThresholdValue ?? null;
                ev.ComparisonOperator = params.Trigger.ComparisonOperator;
                ev.Severity = params.Trigger.Severity;
                ev.Status = params.EventType === 'Breached' ? params.Status : 'Resolved'; // S13/S19
                ev.Details = JSON.stringify(params.Details);
                ev.TriggeredAt = new Date();

                if (!(await ev.Save())) {
                    const msg = ev.LatestResult?.CompleteMessage ?? 'Failed to persist metric trigger event.';
                    LogError(`EvaluateCanonMetricTriggersForGraph: ${msg}`);
                    throw new Error(msg);
                }

                // ADV-9: Resolve EVERY non-Resolved Breached event for this trigger and fail loudly on save failure.
                for (const openId of params.ResolveOpenBreachEventIDs ?? []) {
                    const prior = await provider.GetEntityObject<MJGraphMetricTriggerEventEntity>(
                        GRAPH_METRIC_TRIGGER_EVENTS_ENTITY,
                        sysUser,
                    );
                    if (await prior.Load(openId)) {
                        prior.Status = 'Resolved';
                        if (!(await prior.Save())) {
                            const msg =
                                prior.LatestResult?.CompleteMessage ??
                                `Failed resolving prior open breach event '${openId}'.`;
                            LogError(`EvaluateCanonMetricTriggersForGraph: ${msg}`);
                            throw new Error(msg);
                        }
                    }
                }
                return ev.ID;
            });
        },
    );
}

async function updateTriggerEventDetails(
    eventId: string,
    details: Record<string, unknown>,
    sysUser: UserInfo,
    provider: IMetadataProvider,
): Promise<void> {
    await ServerOperationScopeManager.Instance.RunWithAuthority(
        {
            operationKey: GRAPH_METRIC_TRIGGER_WRITE_EVENT_OPERATION,
            allowedEntities: [GRAPH_METRIC_TRIGGER_EVENTS_ENTITY],
            source: 'ServerEngine',
            userId: sysUser.ID,
            targetRecordId: eventId,
        },
        async () => {
            const ev = await provider.GetEntityObject<MJGraphMetricTriggerEventEntity>(
                GRAPH_METRIC_TRIGGER_EVENTS_ENTITY,
                sysUser,
            );
            const loaded = await ev.Load(eventId);
            if (!loaded) {
                const msg = `Failed loading metric trigger event '${eventId}' to record dispatch details.`;
                LogError(`EvaluateCanonMetricTriggersForGraph: ${msg}`);
                throw new Error(msg);
            }
            ev.Details = JSON.stringify(details);
            if (!(await ev.Save())) {
                const msg =
                    ev.LatestResult?.CompleteMessage ??
                    `Failed saving dispatch details on metric trigger event '${eventId}'.`;
                LogError(`EvaluateCanonMetricTriggersForGraph: ${msg}`);
                throw new Error(msg);
            }
        },
    );
}

async function resolveRecordsResourceTypeId(
    sysUser: UserInfo,
    provider: IMetadataProvider,
): Promise<string | undefined> {
    try {
        const needsRefresh =
            ResourceTypeEngine.Instance.Loaded &&
            providersTargetDifferentStore(ResourceTypeEngine.Instance.ProviderToUse, provider);
        await ResourceTypeEngine.Instance.Config(needsRefresh, sysUser, provider);
        return ResourceTypeEngine.Instance.ByName(RECORDS_RESOURCE_TYPE_NAME)?.ID;
    } catch {
        return undefined;
    }
}

function isNotificationEngineBoundToDifferentStore(provider: IMetadataProvider): boolean {
    return (
        (NotificationEngine.Instance.Loaded &&
            providersTargetDifferentStore(NotificationEngine.Instance.ProviderToUse, provider)) ||
        (UserInfoEngine.Instance.Loaded &&
            providersTargetDifferentStore(UserInfoEngine.Instance.ProviderToUse, provider))
    );
}

async function prepareNotificationEngineOnce(
    sysUser: UserInfo,
    provider: IMetadataProvider,
): Promise<{ readonly UseEngine: boolean }> {
    if (isNotificationEngineBoundToDifferentStore(provider)) {
        return { UseEngine: false };
    }
    const hasTriggerType =
        UserInfoEngine.Instance.Loaded &&
        UserInfoEngine.Instance.NotificationTypes.some(
            (t) => t.Name.trim().toLowerCase() === CANON_METRIC_TRIGGER_NOTIFICATION_TYPE.toLowerCase(),
        );
    const needsRefresh = UserInfoEngine.Instance.Loaded && !hasTriggerType;
    await NotificationEngine.Instance.Config(needsRefresh, sysUser, provider);
    return { UseEngine: !isNotificationEngineBoundToDifferentStore(provider) };
}

async function defaultNotificationSender(params: {
    readonly SendParams: SendNotificationParams;
    readonly SysUser: UserInfo;
    readonly Provider: IMetadataProvider;
}): Promise<NotificationResult> {
    return NotificationEngine.Instance.SendNotification(params.SendParams, params.SysUser);
}

async function writeDirectInAppNotification(
    sendParams: SendNotificationParams,
    sysUser: UserInfo,
    provider: IMetadataProvider,
): Promise<{ readonly Saved: boolean; readonly NotificationID: string | null; readonly ErrorMessage?: string }> {
    try {
        const notification = await provider.GetEntityObject<MJUserNotificationEntity>(
            USER_NOTIFICATIONS_ENTITY,
            sysUser,
        );
        notification.NewRecord();
        notification.UserID = sendParams.userId;
        notification.Title = sendParams.title;
        notification.Message = sendParams.message;
        notification.Unread = true;
        if (sendParams.resourceTypeId) {
            notification.ResourceTypeID = sendParams.resourceTypeId;
        }
        if (sendParams.resourceRecordId) {
            notification.ResourceRecordID = sendParams.resourceRecordId;
        }
        if (sendParams.resourceConfiguration) {
            notification.ResourceConfiguration = JSON.stringify(sendParams.resourceConfiguration);
        }
        if (!(await notification.Save())) {
            const msg = notification.LatestResult?.CompleteMessage ?? 'Direct in-app notification save returned false.';
            LogError(`EvaluateCanonMetricTriggersForGraph: ${msg}`);
            return { Saved: false, NotificationID: null, ErrorMessage: msg };
        }
        return { Saved: true, NotificationID: notification.ID };
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`EvaluateCanonMetricTriggersForGraph: direct in-app notification threw: ${msg}`);
        return { Saved: false, NotificationID: null, ErrorMessage: msg };
    }
}

function formatBreachNotificationTitle(trigger: MJGraphMetricTriggerEntity): string {
    const raw = `Metric breach (${trigger.Severity}): ${trigger.Name}`;
    return raw.length > NOTIFICATION_TITLE_MAX_CHARS ? raw.slice(0, NOTIFICATION_TITLE_MAX_CHARS) : raw;
}

function formatBreachNotificationMessage(
    trigger: MJGraphMetricTriggerEntity,
    graph: MJGraphEntity,
    measuredValue: number,
): string {
    const bounds =
        trigger.UpperThresholdValue != null
            ? `${trigger.ThresholdValue} .. ${trigger.UpperThresholdValue}`
            : `${trigger.ThresholdValue}`;
    return `${graph.Name}: Metric trigger '${trigger.Name}' measured ${measuredValue} (${trigger.ComparisonOperator} ${bounds}; field '${trigger.ValueFieldName}').`;
}

async function collectNotificationCandidates(
    trigger: MJGraphMetricTriggerEntity,
    sysUser: UserInfo,
    provider: IMetadataProvider,
    skipped: MetricTriggerSkippedRecipientRecord[],
): Promise<CandidateRecipient[]> {
    const candidates = new UUIDMap<CandidateRecipient>();
    const addCandidate = (userId: string, source: MetricNotificationSource, roleId: string | null): void => {
        const existing = candidates.Get(userId);
        if (existing) {
            existing.Sources.add(source);
            if (!existing.RoleID && roleId) {
                existing.RoleID = roleId;
            }
            return;
        }
        candidates.Set(userId, {
            UserID: userId,
            Sources: new Set<MetricNotificationSource>([source]),
            RoleID: roleId,
        });
    };

    const notifyUserId = trigger.NotifyUserID?.trim();
    if (notifyUserId && IsValidUUID(notifyUserId)) {
        addCandidate(notifyUserId, 'NotifyUserID', null);
    } else if (notifyUserId) {
        skipped.push({
            TargetType: 'User',
            UserID: notifyUserId,
            RoleID: null,
            Sources: ['NotifyUserID'],
            Reason: 'NotifyUserID is not a valid UUID.',
        });
    }

    const notifyRoleId = trigger.NotifyRoleID?.trim();
    if (notifyRoleId && IsValidUUID(notifyRoleId)) {
        const roleMembersRes = await RunView.FromMetadataProvider(provider).RunView<{ UserID: string }>(
            {
                EntityName: USER_ROLES_ENTITY,
                ExtraFilter: `[RoleID] = '${EscapeSQLString(notifyRoleId)}'`,
                Fields: ['UserID'],
                IgnoreMaxRows: true,
                ResultType: 'simple',
                BypassCache: true,
            },
            sysUser,
        );
        if (!roleMembersRes.Success) {
            const msg = roleMembersRes.ErrorMessage || 'unknown error';
            LogError(`EvaluateCanonMetricTriggersForGraph: failed reading members of NotifyRoleID '${notifyRoleId}': ${msg}`);
            skipped.push({
                TargetType: 'Role',
                UserID: null,
                RoleID: notifyRoleId,
                Sources: ['NotifyRoleID'],
                Reason: `NotifyRoleID lookup failed; skipped fail-closed (${msg}).`,
            });
        } else {
            const uniqueMemberIds = new UUIDSet(
                (roleMembersRes.Results ?? []).map((r) => r.UserID).filter((id) => IsValidUUID(id)),
            );
            if (uniqueMemberIds.Size === 0) {
                skipped.push({
                    TargetType: 'Role',
                    UserID: null,
                    RoleID: notifyRoleId,
                    Sources: ['NotifyRoleID'],
                    Reason: 'NotifyRoleID has no assigned users.',
                });
            } else {
                for (const memberId of uniqueMemberIds) {
                    addCandidate(memberId, 'NotifyRoleID', notifyRoleId);
                }
            }
        }
    } else if (notifyRoleId) {
        skipped.push({
            TargetType: 'Role',
            UserID: null,
            RoleID: notifyRoleId,
            Sources: ['NotifyRoleID'],
            Reason: 'NotifyRoleID is not a valid UUID.',
        });
    }

    return Array.from(candidates.Values());
}

/**
 * Dispatches at most one notification per unique candidate (`NotifyUserID` / `NotifyRoleID`)
 * who holds graph `Read` permission (Decision Q7). Non-readers and inactive/unknown principals
 * receive zero notifications and every skip is recorded with its reason.
 */
async function dispatchBreachNotifications(
    params: {
        readonly Trigger: MJGraphMetricTriggerEntity;
        readonly Graph: MJGraphEntity;
        readonly EventID: string;
        readonly MeasuredValue: number;
        readonly ScheduledJobRunID: string | null;
        readonly NotificationSender?: MetricNotificationSender;
    },
    sysUser: UserInfo,
    provider: IMetadataProvider,
): Promise<MetricTriggerNotificationDispatchSummary> {
    const hasTargets = Boolean(params.Trigger.NotifyUserID?.trim() || params.Trigger.NotifyRoleID?.trim());
    if (!hasTargets) {
        return {
            HasTargets: false,
            CandidateCount: 0,
            NotifiedCount: 0,
            SkippedCount: 0,
            Notified: [],
            Skipped: [],
        };
    }

    const skipped: MetricTriggerSkippedRecipientRecord[] = [];
    const notified: MetricTriggerNotifiedRecipientRecord[] = [];
    const candidates = await collectNotificationCandidates(params.Trigger, sysUser, provider, skipped);

    if (candidates.length === 0) {
        return {
            HasTargets: true,
            CandidateCount: 0,
            NotifiedCount: 0,
            SkippedCount: skipped.length,
            Notified: notified,
            Skipped: skipped,
        };
    }

    const { Loaded, UsersById } = await loadLiveUsersWithRoles(
        candidates.map((c) => c.UserID),
        sysUser,
        provider,
    );
    if (!Loaded) {
        for (const candidate of candidates) {
            skipped.push({
                TargetType: 'User',
                UserID: candidate.UserID,
                RoleID: candidate.RoleID,
                Sources: Array.from(candidate.Sources),
                Reason: 'Recipient lookup failed; skipped fail-closed.',
            });
        }
        return {
            HasTargets: true,
            CandidateCount: candidates.length,
            NotifiedCount: 0,
            SkippedCount: skipped.length,
            Notified: notified,
            Skipped: skipped,
        };
    }

    await ensureGraphEngineConfigured(sysUser, provider);
    const recordsResourceTypeId = await resolveRecordsResourceTypeId(sysUser, provider);
    // Configure NotificationEngine / UserInfoEngine at most once per dispatch rather than per recipient.
    const enginePlan = params.NotificationSender
        ? { UseEngine: true }
        : await prepareNotificationEngineOnce(sysUser, provider);
    const sendNotification = params.NotificationSender ?? defaultNotificationSender;
    const title = formatBreachNotificationTitle(params.Trigger);
    const message = formatBreachNotificationMessage(params.Trigger, params.Graph, params.MeasuredValue);

    for (const candidate of candidates) {
        const sources = Array.from(candidate.Sources);
        const candidateUser =
            UsersById.Get(candidate.UserID) ?? (UUIDsEqual(sysUser.ID, candidate.UserID) ? sysUser : undefined);
        if (!candidateUser || !candidateUser.IsActive) {
            skipped.push({
                TargetType: 'User',
                UserID: candidate.UserID,
                RoleID: candidate.RoleID,
                Sources: sources,
                Reason: candidateUser ? 'Recipient user is inactive.' : 'Recipient user was not found.',
            });
            continue;
        }

        const canReadGraph = await GraphEngine.Instance.CanUserReadGraph(
            candidateUser,
            params.Trigger.GraphID,
            provider,
        );
        if (!canReadGraph) {
            skipped.push({
                TargetType: 'User',
                UserID: candidate.UserID,
                RoleID: candidate.RoleID,
                Sources: sources,
                Reason: `Recipient lacks Read permission on graph '${params.Graph.Name}' (Q7).`,
            });
            continue;
        }

        const sendParams: SendNotificationParams = {
            userId: candidate.UserID,
            typeNameOrId: CANON_METRIC_TRIGGER_NOTIFICATION_TYPE,
            title,
            message,
            resourceTypeId: recordsResourceTypeId,
            resourceRecordId: params.EventID,
            resourceConfiguration: {
                Entity: GRAPH_METRIC_TRIGGER_EVENTS_ENTITY,
                RecordID: params.EventID,
                GraphID: params.Trigger.GraphID,
                MetricTriggerID: params.Trigger.ID,
                EventID: params.EventID,
            },
            templateData: {
                graphId: params.Trigger.GraphID,
                graphName: params.Graph.Name,
                triggerId: params.Trigger.ID,
                triggerName: params.Trigger.Name,
                eventId: params.EventID,
                severity: params.Trigger.Severity,
                measuredValue: params.MeasuredValue,
                thresholdValue: params.Trigger.ThresholdValue,
                upperThresholdValue: params.Trigger.UpperThresholdValue ?? '',
                comparisonOperator: params.Trigger.ComparisonOperator,
                scheduledJobRunId: params.ScheduledJobRunID ?? '',
            },
        };

        if (!enginePlan.UseEngine) {
            const directRes = await writeDirectInAppNotification(sendParams, sysUser, provider);
            if (directRes.Saved) {
                notified.push({
                    UserID: candidate.UserID,
                    Sources: sources,
                    RoleID: candidate.RoleID,
                    NotificationID: directRes.NotificationID,
                    DeliveryChannels: { InApp: true, Email: false, SMS: false },
                    UsedDirectFallback: true,
                });
            } else {
                skipped.push({
                    TargetType: 'User',
                    UserID: candidate.UserID,
                    RoleID: candidate.RoleID,
                    Sources: sources,
                    Reason: `Notification delivery failed on provider-bound fallback (${directRes.ErrorMessage || 'unknown error'}).`,
                });
            }
            continue;
        }

        let engineRes: NotificationResult | null = null;
        let engineError: string | null = null;
        try {
            engineRes = await sendNotification({ SendParams: sendParams, SysUser: sysUser, Provider: provider });
        } catch (err: unknown) {
            engineError = err instanceof Error ? err.message : String(err);
        }

        if (engineRes?.success) {
            const { inApp, email, sms } = engineRes.deliveryChannels;
            if (!inApp && !email && !sms) {
                skipped.push({
                    TargetType: 'User',
                    UserID: candidate.UserID,
                    RoleID: candidate.RoleID,
                    Sources: sources,
                    Reason: 'Recipient opted out or all delivery channels disabled by notification configuration.',
                });
                continue;
            }
            notified.push({
                UserID: candidate.UserID,
                Sources: sources,
                RoleID: candidate.RoleID,
                NotificationID: engineRes.inAppNotificationId ?? null,
                DeliveryChannels: { InApp: inApp, Email: email, SMS: sms },
                UsedDirectFallback: false,
            });
            continue;
        }

        const failureMessage = engineError ?? (engineRes?.errors ?? []).join('; ');
        if (!isMissingNotificationTypeError(failureMessage)) {
            // Fail closed on non-missing-type NotificationEngine errors so opt-outs / scoped denies
            // and configured channel policies are never bypassed.
            skipped.push({
                TargetType: 'User',
                UserID: candidate.UserID,
                RoleID: candidate.RoleID,
                Sources: sources,
                Reason: `Notification delivery failed (${failureMessage || 'unknown error'}).`,
            });
            continue;
        }

        // Notification type unavailable: fall back to direct in-app row.
        const fallback = await writeDirectInAppNotification(sendParams, sysUser, provider);
        if (fallback.Saved) {
            notified.push({
                UserID: candidate.UserID,
                Sources: sources,
                RoleID: candidate.RoleID,
                NotificationID: fallback.NotificationID,
                DeliveryChannels: { InApp: true, Email: false, SMS: false },
                UsedDirectFallback: true,
            });
        } else {
            skipped.push({
                TargetType: 'User',
                UserID: candidate.UserID,
                RoleID: candidate.RoleID,
                Sources: sources,
                Reason: `Notification delivery failed (${failureMessage || 'unknown error'}; fallback: ${fallback.ErrorMessage || 'unknown error'}).`,
            });
        }
    }

    return {
        HasTargets: true,
        CandidateCount: candidates.length,
        NotifiedCount: notified.length,
        SkippedCount: skipped.length,
        Notified: notified,
        Skipped: skipped,
    };
}

function buildActionParamsForBreach(
    action: MJActionEntity,
    breachValues: Readonly<Record<string, unknown>>,
): ActionParam[] {
    const paramDefs = ActionEngineServer.Instance.ActionParams.filter((p) => UUIDsEqual(p.ActionID, action.ID));
    const lowerMap = new Map<string, unknown>();
    for (const [k, v] of Object.entries(breachValues)) {
        lowerMap.set(k.toLowerCase(), v);
    }

    return paramDefs.map((def) => {
        const lowerName = def.Name.trim().toLowerCase();
        let value: unknown = null;
        if ((def.Type === 'Input' || def.Type === 'Both') && lowerMap.has(lowerName)) {
            value = lowerMap.get(lowerName);
        } else if (def.ValueType === 'Simple Object' && def.DefaultValue) {
            value = SafeJSONParse(def.DefaultValue) ?? def.DefaultValue;
        } else {
            value = def.DefaultValue ?? null;
        }
        return {
            Name: def.Name,
            Type: def.Type,
            Value: value,
        };
    });
}

async function defaultActionExecutor(params: {
    readonly ActionID: string;
    readonly Trigger: MJGraphMetricTriggerEntity;
    readonly Graph: MJGraphEntity;
    readonly EventID: string;
    readonly QueryID: string;
    readonly MeasuredValue: number;
    readonly ScheduledJobRunID: string | null;
    readonly RunAsUser: UserInfo;
    readonly SysUser: UserInfo;
    readonly Provider: IMetadataProvider;
}): Promise<MetricTriggerActionExecutionRecord> {
    const priorContextUser = ActionEngineServer.Instance.ContextUser;
    let overrodeContextUser = false;
    const ensureSystemActionContextUser = (): void => {
        const current = ActionEngineServer.Instance.ContextUser;
        if (!current || !UUIDsEqual(current.ID, params.SysUser.ID)) {
            ActionEngineServer.Instance.ContextUser = params.SysUser;
            overrodeContextUser = true;
        }
    };
    try {
        const needsRefresh =
            ActionEngineServer.Instance.Loaded &&
            providersTargetDifferentStore(ActionEngineBase.Instance.ProviderToUse, params.Provider);
        await ActionEngineServer.Instance.Config(needsRefresh, params.SysUser, params.Provider);
        // Ensure ActionExecutionLog saves execute under SysUser while the action runs strictly as RunAsUser.
        ensureSystemActionContextUser();

        let actionEntity = ActionEngineServer.Instance.Actions.find((a) => UUIDsEqual(a.ID, params.ActionID));
        if (!actionEntity) {
            await ActionEngineServer.Instance.Config(true, params.SysUser, params.Provider);
            ensureSystemActionContextUser();
            actionEntity = ActionEngineServer.Instance.Actions.find((a) => UUIDsEqual(a.ID, params.ActionID));
        }

        if (!actionEntity) {
            const msg = `Configured ActionID '${params.ActionID}' was not found.`;
            LogError(`EvaluateCanonMetricTriggersForGraph: ${msg}`);
            return {
                ActionID: params.ActionID,
                ActionName: null,
                ExecutedAsUserID: params.RunAsUser.ID,
                Attempted: false,
                Success: false,
                ResultCode: 'ACTION_NOT_FOUND',
                ActionExecutionLogID: null,
                Message: msg,
            };
        }

        if (actionEntity.Status !== 'Active') {
            const msg = `Configured action '${actionEntity.Name}' (${actionEntity.ID}) is not Active (status '${actionEntity.Status}').`;
            LogError(`EvaluateCanonMetricTriggersForGraph: ${msg}`);
            return {
                ActionID: actionEntity.ID,
                ActionName: actionEntity.Name,
                ExecutedAsUserID: params.RunAsUser.ID,
                Attempted: false,
                Success: false,
                ResultCode: 'ACTION_INACTIVE',
                ActionExecutionLogID: null,
                Message: msg,
            };
        }

        const breachValues: Record<string, unknown> = {
            TriggerID: params.Trigger.ID,
            TriggerName: params.Trigger.Name,
            EventID: params.EventID,
            GraphID: params.Trigger.GraphID,
            GraphName: params.Graph.Name,
            GraphConceptID: params.Trigger.GraphConceptID,
            QueryID: params.QueryID,
            MeasuredValue: params.MeasuredValue,
            ThresholdValue: params.Trigger.ThresholdValue,
            UpperThresholdValue: params.Trigger.UpperThresholdValue ?? null,
            ComparisonOperator: params.Trigger.ComparisonOperator,
            Severity: params.Trigger.Severity,
            ScheduledJobRunID: params.ScheduledJobRunID,
        };

        const runParams = new RunActionParams();
        runParams.Action = actionEntity;
        runParams.ContextUser = params.RunAsUser;
        runParams.Filters = [];
        runParams.Params = buildActionParamsForBreach(actionEntity, breachValues);
        runParams.Provider = params.Provider;
        runParams.Context = {
            ScheduledJobRunID: params.ScheduledJobRunID ?? undefined,
            MetricTriggerBreach: breachValues,
        };

        const actionResult = await ActionEngineServer.Instance.RunAction(runParams);
        if (actionResult.LogEntryPersisted) {
            await actionResult.LogEntryPersisted;
        }
        const logEntrySaveFailed = actionResult.LogEntry?.IsSaved === false;
        if (logEntrySaveFailed) {
            const logErr = actionResult.LogEntry?.LatestResult?.CompleteMessage ?? 'ActionExecutionLog save did not complete.';
            LogError(`EvaluateCanonMetricTriggersForGraph: breach action '${actionEntity.ID}' ActionExecutionLog persistence failed: ${logErr}`);
        }
        const baseMessage = actionResult.Message ?? '';
        const finalMessage = logEntrySaveFailed
            ? (baseMessage ? `${baseMessage} (ActionExecutionLog persistence failed)` : 'ActionExecutionLog persistence failed')
            : baseMessage;
        return {
            ActionID: actionEntity.ID,
            ActionName: actionEntity.Name,
            ExecutedAsUserID: params.RunAsUser.ID,
            Attempted: true,
            Success: actionResult.Success,
            ResultCode: actionResult.Result?.ResultCode ?? actionResult.ResultCode ?? null,
            ActionExecutionLogID: logEntrySaveFailed ? null : (actionResult.LogEntry?.ID ?? null),
            Message: finalMessage,
        };
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`EvaluateCanonMetricTriggersForGraph: breach action '${params.ActionID}' failed: ${msg}`);
        return {
            ActionID: params.ActionID,
            ActionName: null,
            ExecutedAsUserID: params.RunAsUser.ID,
            Attempted: true,
            Success: false,
            ResultCode: 'ACTION_EXECUTION_ERROR',
            ActionExecutionLogID: null,
            Message: msg,
        };
    } finally {
        if (overrodeContextUser) {
            ActionEngineServer.Instance.ContextUser = priorContextUser;
        }
    }
}

async function dispatchBreachAction(
    params: {
        readonly Trigger: MJGraphMetricTriggerEntity;
        readonly Graph: MJGraphEntity;
        readonly EventID: string;
        readonly QueryID: string;
        readonly MeasuredValue: number;
        readonly ScheduledJobRunID: string | null;
        readonly RunAsUser: UserInfo;
        readonly ActionExecutor?: MetricActionExecutor;
    },
    sysUser: UserInfo,
    provider: IMetadataProvider,
): Promise<MetricTriggerActionExecutionRecord | null> {
    const actionId = params.Trigger.ActionID?.trim();
    if (!actionId) {
        return null;
    }
    if (!IsValidUUID(actionId)) {
        const msg = `Configured ActionID '${actionId}' is not a valid UUID.`;
        LogError(`EvaluateCanonMetricTriggersForGraph: ${msg}`);
        return {
            ActionID: actionId,
            ActionName: null,
            ExecutedAsUserID: params.RunAsUser.ID,
            Attempted: false,
            Success: false,
            ResultCode: 'INVALID_ACTION_ID',
            ActionExecutionLogID: null,
            Message: msg,
        };
    }
    const executeAction = params.ActionExecutor ?? defaultActionExecutor;
    return executeAction({
        ActionID: actionId,
        Trigger: params.Trigger,
        Graph: params.Graph,
        EventID: params.EventID,
        QueryID: params.QueryID,
        MeasuredValue: params.MeasuredValue,
        ScheduledJobRunID: params.ScheduledJobRunID,
        RunAsUser: params.RunAsUser,
        SysUser: sysUser,
        Provider: provider,
    });
}

/**
 * Evaluates all active `MJ: Graph Metric Triggers` (or a single `TriggerID`) in a Canon graph.
 * Caller must hold `Approve` (or Owner/System) on the graph to invoke sweeps.
 */
export async function EvaluateCanonMetricTriggersForGraph(
    input: EvaluateCanonMetricTriggersInput,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<EvaluateCanonMetricTriggersResult> {
    if (input.TriggerID?.trim() && !IsValidUUID(input.TriggerID.trim())) {
        throw new Error(`Invalid TriggerID UUID '${input.TriggerID}'.`);
    }
    if (input.ScheduledJobRunID?.trim() && !IsValidUUID(input.ScheduledJobRunID.trim())) {
        throw new Error(`Invalid ScheduledJobRunID UUID '${input.ScheduledJobRunID}'.`);
    }
    await ensureGraphEngineConfigured(contextUser, provider);
    const graph = await GraphEngine.Instance.GetGraphForUser(input.GraphID, contextUser, undefined, provider, 'Read');
    if (!graph) {
        throw new Error(`Graph '${input.GraphID}' does not exist or caller lacks access.`);
    }
    const sysUser = (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? contextUser;
    const isSystemOrOwner =
        UUIDsEqual(sysUser.ID, contextUser.ID) ||
        contextUser.Type?.trim().toLowerCase() === 'owner' ||
        (await GraphEngine.Instance.CanUserApproveGraph(contextUser, graph.ID, provider));
    if (!isSystemOrOwner) {
        throw new Error(`Access denied: evaluating metric triggers on graph '${graph.Name}' requires Approve or Owner.`);
    }

    const rv = RunView.FromMetadataProvider(provider);
    const triggerFilter = input.TriggerID
        ? `[GraphID] = '${EscapeSQLString(graph.ID)}' AND [ID] = '${EscapeSQLString(input.TriggerID)}' AND [IsActive] = 1`
        : `[GraphID] = '${EscapeSQLString(graph.ID)}' AND [IsActive] = 1`;

    const triggersRes = await rv.RunView<MJGraphMetricTriggerEntity>(
        {
            EntityName: GRAPH_METRIC_TRIGGERS_ENTITY,
            ExtraFilter: triggerFilter,
            ResultType: 'entity_object',
            IgnoreMaxRows: true,
            BypassCache: true,
        },
        sysUser,
    );
    if (!triggersRes.Success) {
        // A failed read is not "no triggers": report it instead of a clean, empty sweep.
        throw new Error(`Could not load metric triggers for graph '${graph.ID}': ${triggersRes.ErrorMessage || 'unknown error'}`);
    }
    const triggers = Array.isArray(triggersRes.Results) ? triggersRes.Results : [];
    const executeQuery: MetricQueryExecutor =
        input.QueryExecutor ?? ((queryParams) => defaultQueryExecutor(queryParams, sysUser));

    const outcomes: MetricTriggerEvaluationOutcome[] = [];
    let breachedCount = 0;
    let recoveredCount = 0;
    let errorCount = 0;

    for (const trigger of triggers) {
        let committedEventId: string | null = null;
        let resolvedQueryId: string | null = trigger.QueryID ?? null;
        const recordTriggerError = async (
            targetTrigger: MJGraphMetricTriggerEntity,
            queryId: string | null,
            errMsg: string,
            details: Record<string, unknown>,
        ): Promise<void> => {
            // ADV-9: Rate-limit repeated Error events inside CooldownMinutes so misconfigured triggers do not flood events.
            if (await isEventTypeInsideCooldown(targetTrigger, 'Error', sysUser, provider)) {
                outcomes.push({
                    TriggerID: targetTrigger.ID,
                    TriggerName: targetTrigger.Name,
                    GraphConceptID: targetTrigger.GraphConceptID,
                    QueryID: queryId,
                    MeasuredValue: null,
                    Outcome: 'CooldownSuppressed',
                    EventID: null,
                    Message: `Error suppressed by ${targetTrigger.CooldownMinutes}m cooldown window: ${errMsg}`,
                });
                return;
            }
            const eventId = await persistTriggerEvent(
                {
                    Trigger: targetTrigger,
                    QueryID: queryId,
                    ScheduledJobRunID: input.ScheduledJobRunID ?? null,
                    EventType: 'Error',
                    MeasuredValue: null,
                    Status: 'Resolved',
                    Details: {
                        ...details,
                        scheduledJobRunId: input.ScheduledJobRunID ?? null,
                    },
                },
                sysUser,
                provider,
            );
            committedEventId = eventId;
            errorCount += 1;
            outcomes.push({
                TriggerID: targetTrigger.ID,
                TriggerName: targetTrigger.Name,
                GraphConceptID: targetTrigger.GraphConceptID,
                QueryID: queryId,
                MeasuredValue: null,
                Outcome: 'Error',
                EventID: eventId,
                Message: errMsg,
            });
        };

        try {
            const queryId = await resolveMeasuringQueryId(trigger, sysUser, provider);
            if (!queryId) {
                await recordTriggerError(
                    trigger,
                    null,
                    'No measuring query resolved.',
                    { error: 'No explicit QueryID or approved Measures edge query found for this metric concept.' },
                );
                continue;
            }
            resolvedQueryId = queryId;

            const runAsUser = await resolveRunAsUser(trigger.RunAsUserID, sysUser, provider);
            if (!runAsUser) {
                await recordTriggerError(
                    trigger,
                    queryId,
                    'RunAsUser could not be resolved or is inactive.',
                    { error: `Configured RunAsUserID '${trigger.RunAsUserID}' could not be resolved or is inactive (Decision S10).` },
                );
                continue;
            }

            const qRes = await executeQuery({
                QueryID: queryId,
                Parameters: parseQueryParameters(trigger.QueryParameters),
                RunAsUser: runAsUser,
                Provider: provider,
            });
            if (!qRes.Success || !qRes.Results || qRes.Results.length === 0) {
                const errMsg = qRes.ErrorMessage || 'Measuring query returned no rows.';
                await recordTriggerError(trigger, queryId, errMsg, { error: errMsg, runAsUserId: runAsUser.ID });
                continue;
            }

            const measuredValue = extractNumericField(qRes.Results[0], trigger.ValueFieldName);
            if (measuredValue === null) {
                const errMsg = `Field '${trigger.ValueFieldName}' missing or non-numeric in measuring query result.`;
                await recordTriggerError(trigger, queryId, errMsg, {
                    error: errMsg,
                    valueFieldName: trigger.ValueFieldName,
                });
                continue;
            }

            // ADV-9: Query latest Breached event (any status, for cooldown) AND all non-Resolved Breached events (for recovery cleanup).
            const [latestBreachRes, openBreachesRes] = await Promise.all([
                rv.RunView<{
                    ID: string;
                    Status: MJGraphMetricTriggerEventEntity['Status'];
                    TriggeredAt: Date | string;
                }>(
                    {
                        EntityName: GRAPH_METRIC_TRIGGER_EVENTS_ENTITY,
                        ExtraFilter: `[MetricTriggerID] = '${EscapeSQLString(trigger.ID)}' AND [EventType] = 'Breached'`,
                        Fields: ['ID', 'Status', 'TriggeredAt'],
                        OrderBy: 'TriggeredAt DESC',
                        MaxRows: 1,
                        ResultType: 'simple',
                        BypassCache: true,
                    },
                    sysUser,
                ),
                rv.RunView<{ ID: string }>(
                    {
                        EntityName: GRAPH_METRIC_TRIGGER_EVENTS_ENTITY,
                        ExtraFilter: `[MetricTriggerID] = '${EscapeSQLString(trigger.ID)}' AND [EventType] = 'Breached' AND [Status] <> 'Resolved'`,
                        Fields: ['ID'],
                        IgnoreMaxRows: true,
                        ResultType: 'simple',
                        BypassCache: true,
                    },
                    sysUser,
                ),
            ]);
            // A failed read must not be mistaken for "no prior breach": that would write a duplicate
            // breach or skip a recovery. Throw so this trigger is reported as an Error for this sweep.
            if (!latestBreachRes.Success || !openBreachesRes.Success) {
                throw new Error(
                    `Could not read prior events for trigger '${trigger.ID}': ${latestBreachRes.ErrorMessage || openBreachesRes.ErrorMessage || 'unknown error'}`,
                );
            }
            const latestBreach = Array.isArray(latestBreachRes.Results) ? latestBreachRes.Results[0] : undefined;
            const openBreachIds = (Array.isArray(openBreachesRes.Results) ? openBreachesRes.Results : []).map((r) => r.ID);
            const hasOpenBreach = openBreachIds.length > 0;

            const isBreached = EvaluateMetricThreshold(
                measuredValue,
                trigger.ComparisonOperator,
                trigger.ThresholdValue,
                trigger.UpperThresholdValue,
            );

            if (isBreached) {
                const cooldownMs = Math.max(0, trigger.CooldownMinutes) * MILLISECONDS_PER_MINUTE;
                const lastMs = latestBreach ? new Date(latestBreach.TriggeredAt).getTime() : 0;
                // ADV-9: Cooldown applies from the latest Breached event regardless of its current Status.
                if (latestBreach && cooldownMs > 0 && Date.now() - lastMs < cooldownMs) {
                    outcomes.push({
                        TriggerID: trigger.ID,
                        TriggerName: trigger.Name,
                        GraphConceptID: trigger.GraphConceptID,
                        QueryID: queryId,
                        MeasuredValue: measuredValue,
                        Outcome: 'CooldownSuppressed',
                        EventID: null,
                        Message: `Breach suppressed by ${trigger.CooldownMinutes}m cooldown window.`,
                    });
                    continue;
                }
                // One breach stays one event until it recovers. UX_GraphMetricTrigEvt_OpenBreach allows a
                // single Open or Acknowledged breach per trigger, so inserting another one after the
                // cooldown fails and used to surface as an Error on every sweep.
                if (hasOpenBreach) {
                    outcomes.push({
                        TriggerID: trigger.ID,
                        TriggerName: trigger.Name,
                        GraphConceptID: trigger.GraphConceptID,
                        QueryID: queryId,
                        MeasuredValue: measuredValue,
                        Outcome: 'StillBreached',
                        EventID: openBreachIds[0] ?? null,
                        Message: `Threshold still breached (${measuredValue}); the existing breach event remains open.`,
                    });
                    continue;
                }

                // Persist the Open Breached event BEFORE dispatching notifications/action so unique-open
                // constraints prevent duplicate side effects and notifications can deep-link to eventId.
                const eventId = await persistTriggerEvent(
                    {
                        Trigger: trigger,
                        QueryID: queryId,
                        ScheduledJobRunID: input.ScheduledJobRunID ?? null,
                        EventType: 'Breached',
                        MeasuredValue: measuredValue,
                        Status: 'Open',
                        Details: {
                            valueFieldName: trigger.ValueFieldName,
                            runAsUserId: runAsUser.ID,
                            measuredValue,
                            scheduledJobRunId: input.ScheduledJobRunID ?? null,
                        },
                    },
                    sysUser,
                    provider,
                );
                committedEventId = eventId;

                const notificationSummary = await dispatchBreachNotifications(
                    {
                        Trigger: trigger,
                        Graph: graph,
                        EventID: eventId,
                        MeasuredValue: measuredValue,
                        ScheduledJobRunID: input.ScheduledJobRunID ?? null,
                        NotificationSender: input.NotificationSender,
                    },
                    sysUser,
                    provider,
                );

                const actionExecution = await dispatchBreachAction(
                    {
                        Trigger: trigger,
                        Graph: graph,
                        EventID: eventId,
                        QueryID: queryId,
                        MeasuredValue: measuredValue,
                        ScheduledJobRunID: input.ScheduledJobRunID ?? null,
                        RunAsUser: runAsUser,
                        ActionExecutor: input.ActionExecutor,
                    },
                    sysUser,
                    provider,
                );

                await updateTriggerEventDetails(
                    eventId,
                    {
                        valueFieldName: trigger.ValueFieldName,
                        runAsUserId: runAsUser.ID,
                        measuredValue,
                        scheduledJobRunId: input.ScheduledJobRunID ?? null,
                        notifications: notificationSummary,
                        actionExecution,
                    },
                    sysUser,
                    provider,
                );

                breachedCount += 1;
                outcomes.push({
                    TriggerID: trigger.ID,
                    TriggerName: trigger.Name,
                    GraphConceptID: trigger.GraphConceptID,
                    QueryID: queryId,
                    MeasuredValue: measuredValue,
                    Outcome: 'Breached',
                    EventID: eventId,
                    Message: `Threshold breached (${measuredValue} ${trigger.ComparisonOperator} ${trigger.ThresholdValue}).`,
                    NotificationSummary: notificationSummary,
                    ActionExecution: actionExecution,
                });
            } else if (hasOpenBreach) {
                const eventId = await persistTriggerEvent(
                    {
                        Trigger: trigger,
                        QueryID: queryId,
                        ScheduledJobRunID: input.ScheduledJobRunID ?? null,
                        EventType: 'Recovered',
                        MeasuredValue: measuredValue,
                        Status: 'Resolved',
                        Details: {
                            valueFieldName: trigger.ValueFieldName,
                            recoveredFromEventIds: openBreachIds,
                            measuredValue,
                            scheduledJobRunId: input.ScheduledJobRunID ?? null,
                        },
                        ResolveOpenBreachEventIDs: openBreachIds,
                    },
                    sysUser,
                    provider,
                );
                committedEventId = eventId;
                recoveredCount += 1;
                outcomes.push({
                    TriggerID: trigger.ID,
                    TriggerName: trigger.Name,
                    GraphConceptID: trigger.GraphConceptID,
                    QueryID: queryId,
                    MeasuredValue: measuredValue,
                    Outcome: 'Recovered',
                    EventID: eventId,
                    Message: `Metric returned within bounds (${measuredValue}); resolved ${openBreachIds.length} open breach(es).`,
                });
            } else {
                outcomes.push({
                    TriggerID: trigger.ID,
                    TriggerName: trigger.Name,
                    GraphConceptID: trigger.GraphConceptID,
                    QueryID: queryId,
                    MeasuredValue: measuredValue,
                    Outcome: 'WithinThreshold',
                    EventID: null,
                    Message: `Measured value ${measuredValue} within bounds.`,
                });
            }
        } catch (triggerErr: unknown) {
            // ADV-5: Isolate per-trigger failures so one broken trigger never aborts the rest of the graph sweep.
            const errMsg = triggerErr instanceof Error ? triggerErr.message : String(triggerErr);
            LogError(`EvaluateCanonMetricTriggersForGraph: trigger '${trigger.ID}' failed: ${errMsg}`);
            errorCount += 1;
            outcomes.push({
                TriggerID: trigger.ID,
                TriggerName: trigger.Name,
                GraphConceptID: trigger.GraphConceptID,
                QueryID: resolvedQueryId,
                MeasuredValue: null,
                Outcome: 'Error',
                EventID: committedEventId,
                Message: errMsg,
            });
        }
    }

    return {
        GraphID: graph.ID,
        GraphName: graph.Name,
        EvaluatedCount: triggers.length,
        BreachedCount: breachedCount,
        RecoveredCount: recoveredCount,
        ErrorCount: errorCount,
        Outcomes: outcomes,
    };
}
