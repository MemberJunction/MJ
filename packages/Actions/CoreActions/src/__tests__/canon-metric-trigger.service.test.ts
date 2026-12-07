/**
 * @fileoverview Unit tests for Canon Metric Trigger evaluation service (Slice 4 / Decision Q7):
 * - Breach notifications delivered to graph Read holders and deduplicated across NotifyUserID + NotifyRoleID
 * - Non-readers skipped with zero notifications and recorded on the persisted event's Details
 * - User opt-out honored without fallback; unseeded type falls back to direct in-app row
 * - ActionID executed strictly as trigger.RunAsUserID and recorded on event Details
 * - Measures edge resolution (QueryID = null), StillBreached across cooldown, and save-failure propagation
 */

import { describe, expect, it, vi } from 'vitest';
import {
    RunView,
    WellKnownUserSource,
    type IMetadataProvider,
    type RunViewParams,
    type UserInfo,
} from '@memberjunction/core';
import {
    GRAPH_METRIC_TRIGGER_EVENTS_ENTITY,
    GRAPH_METRIC_TRIGGERS_ENTITY,
    GraphEngine,
    ResourceTypeEngine,
    UserInfoEngine,
    type MJGraphEntity,
    type MJGraphMetricTriggerEntity,
} from '@memberjunction/core-entities';
import { ActionEngineServer } from '@memberjunction/actions';
import { NotificationEngine } from '@memberjunction/notifications';
import {
    CANON_METRIC_TRIGGER_NOTIFICATION_TYPE,
    EvaluateCanonMetricTriggersForGraph,
    type MetricActionExecutor,
    type MetricNotificationSender,
} from '../custom/data/canon-metric-trigger.service';

const GRAPH_ID = '11111111-1111-4111-8111-111111111111';
const CONCEPT_ID = '22222222-2222-4222-8222-222222222222';
const TRIGGER_ID = '33333333-3333-4333-8333-333333333333';
const QUERY_ID = '44444444-4444-4444-8444-444444444444';
const ACTION_ID = '55555555-5555-4555-8555-555555555555';
const JOB_RUN_ID = '66666666-6666-4666-8666-666666666666';
const ROLE_NOTIFY_ID = '77777777-7777-4777-8777-777777777777';
const USER_READER_ID = '88888888-8888-4888-8888-888888888881';
const USER_NON_READER_ID = '88888888-8888-4888-8888-888888888882';
const USER_RUN_AS_ID = '88888888-8888-4888-8888-888888888883';
const USER_SYS_ID = '88888888-8888-4888-8888-888888888889';
const EDGE_TYPE_MEASURES_ID = '99999999-9999-4999-8999-999999999991';
const ENTITY_QUERIES_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const ENTITY_CONCEPTS_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
const RESOURCE_TYPE_RECORDS_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';

interface MockEventRecord {
    ID: string;
    MetricTriggerID: string;
    GraphID: string;
    QueryID: string | null;
    ScheduledJobRunID: string | null;
    EventType: string;
    MeasuredValue: number | null;
    ThresholdValue: number;
    UpperThresholdValue: number | null;
    ComparisonOperator: string;
    Severity: string;
    Status: string;
    Details: string | null;
    TriggeredAt: Date;
    LatestResult?: { CompleteMessage?: string };
    NewRecord(): void;
    Load(id: string): Promise<boolean>;
    Save(): Promise<boolean>;
}

function makeTestHarness(opts?: {
    readonly TriggerOverrides?: Partial<MJGraphMetricTriggerEntity>;
    readonly OpenBreachEvents?: readonly { ID: string; Status: 'Open' | 'Acknowledged'; TriggeredAt: Date }[];
    readonly FailDetailSave?: boolean;
}) {
    const sysUser = { ID: USER_SYS_ID, Name: 'System', Type: 'Owner', IsActive: true, UserRoles: [] } as unknown as UserInfo;
    const graph = { ID: GRAPH_ID, Name: 'Revenue Canon' } as unknown as MJGraphEntity;
    const savedEvents = new Map<string, MockEventRecord>();
    const directNotifications: Array<{ UserID: string; Title: string | null; ResourceRecordID: string | null }> = [];
    let eventCounter = 0;

    const trigger = {
        ID: TRIGGER_ID,
        GraphID: GRAPH_ID,
        GraphConceptID: CONCEPT_ID,
        QueryID: null,
        RunAsUserID: USER_RUN_AS_ID,
        Name: 'Churn Threshold',
        ValueFieldName: 'churn_pct',
        ComparisonOperator: 'Greater Than',
        ThresholdValue: 5,
        UpperThresholdValue: null,
        Severity: 'Critical',
        CooldownMinutes: 0,
        IsActive: true,
        ActionID: ACTION_ID,
        NotifyUserID: USER_READER_ID,
        NotifyRoleID: ROLE_NOTIFY_ID,
        QueryParameters: null,
        ...opts?.TriggerOverrides,
    } as unknown as MJGraphMetricTriggerEntity;

    const createEventObj = (): MockEventRecord => {
        const rec: MockEventRecord = {
            ID: '',
            MetricTriggerID: '',
            GraphID: '',
            QueryID: null,
            ScheduledJobRunID: null,
            EventType: 'Breached',
            MeasuredValue: null,
            ThresholdValue: 0,
            UpperThresholdValue: null,
            ComparisonOperator: 'Greater Than',
            Severity: 'Warning',
            Status: 'Open',
            Details: null,
            TriggeredAt: new Date(),
            NewRecord() {
                eventCounter += 1;
                this.ID = `eeeeeeee-eeee-4eee-8eee-eeeeeeeeee0${eventCounter}`;
            },
            async Load(id: string) {
                const existing = savedEvents.get(id);
                if (!existing) return false;
                Object.assign(this, {
                    ID: existing.ID,
                    MetricTriggerID: existing.MetricTriggerID,
                    GraphID: existing.GraphID,
                    QueryID: existing.QueryID,
                    ScheduledJobRunID: existing.ScheduledJobRunID,
                    EventType: existing.EventType,
                    MeasuredValue: existing.MeasuredValue,
                    ThresholdValue: existing.ThresholdValue,
                    UpperThresholdValue: existing.UpperThresholdValue,
                    ComparisonOperator: existing.ComparisonOperator,
                    Severity: existing.Severity,
                    Status: existing.Status,
                    Details: existing.Details,
                    TriggeredAt: existing.TriggeredAt,
                });
                return true;
            },
            async Save() {
                const alreadyExists = savedEvents.has(this.ID);
                if (alreadyExists && opts?.FailDetailSave) {
                    this.LatestResult = { CompleteMessage: 'simulated detail update failure' };
                    return false;
                }
                savedEvents.set(this.ID, { ...this });
                return true;
            },
        };
        return rec;
    };

    const provider = {
        ProviderType: 'Database',
        EntityByName: (name: string) => {
            if (name === 'MJ: Queries') return { ID: ENTITY_QUERIES_ID };
            if (name === 'MJ: Graph Concepts') return { ID: ENTITY_CONCEPTS_ID };
            return undefined;
        },
        GetEntityObject: async (entityName: string) => {
            if (entityName === GRAPH_METRIC_TRIGGER_EVENTS_ENTITY) {
                return createEventObj();
            }
            if (entityName === 'MJ: User Notifications') {
                const notif = {
                    ID: `nnnnnnnn-nnnn-4nnn-8nnn-nnnnnnnnnn0${directNotifications.length + 1}`,
                    UserID: '',
                    Title: null as string | null,
                    Message: null as string | null,
                    Unread: true,
                    ResourceTypeID: null as string | null,
                    ResourceRecordID: null as string | null,
                    ResourceConfiguration: null as string | null,
                    NewRecord() {},
                    async Save() {
                        directNotifications.push({
                            UserID: this.UserID,
                            Title: this.Title,
                            ResourceRecordID: this.ResourceRecordID,
                        });
                        return true;
                    },
                };
                return notif;
            }
            throw new Error(`Unexpected entity '${entityName}'`);
        },
    } as unknown as IMetadataProvider;

    const rvSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: async (p: RunViewParams) => {
            const filter = String(p.ExtraFilter ?? '');
            if (p.EntityName === GRAPH_METRIC_TRIGGERS_ENTITY) {
                return { Success: true, Results: [trigger] };
            }
            if (p.EntityName === 'MJ: Graph Edges') {
                return { Success: true, Results: [{ SourceRecordID: QUERY_ID }] };
            }
            if (p.EntityName === 'MJ: User Roles' && filter.includes(ROLE_NOTIFY_ID)) {
                // Both reader and non-reader belong to ROLE_NOTIFY_ID; reader is ALSO NotifyUserID (must dedupe to 1 notification).
                return {
                    Success: true,
                    Results: [{ UserID: USER_READER_ID }, { UserID: USER_NON_READER_ID }],
                };
            }
            if (p.EntityName === 'MJ: Users') {
                return {
                    Success: true,
                    Results: [
                        { ID: USER_READER_ID, Name: 'Reader', Email: 'reader@test', Type: 'User', IsActive: true },
                        { ID: USER_NON_READER_ID, Name: 'NonReader', Email: 'nonreader@test', Type: 'User', IsActive: true },
                        { ID: USER_RUN_AS_ID, Name: 'Runner', Email: 'runner@test', Type: 'User', IsActive: true },
                    ],
                };
            }
            if (p.EntityName === 'MJ: User Roles') {
                return { Success: true, Results: [] };
            }
            if (p.EntityName === GRAPH_METRIC_TRIGGER_EVENTS_ENTITY) {
                if (opts?.OpenBreachEvents && opts.OpenBreachEvents.length > 0) {
                    return { Success: true, Results: [...opts.OpenBreachEvents] };
                }
                return { Success: true, Results: [] };
            }
            return { Success: true, Results: [] };
        },
    } as unknown as RunView);

    const cfgSpy = vi.spyOn(GraphEngine.Instance, 'Config').mockResolvedValue();
    const edgeTypesSpy = vi.spyOn(GraphEngine.Instance, 'EdgeTypes', 'get').mockReturnValue([
        { ID: EDGE_TYPE_MEASURES_ID, Name: 'Measures' },
    ] as unknown as typeof GraphEngine.Instance.EdgeTypes);
    const getGraphSpy = vi.spyOn(GraphEngine.Instance, 'GetGraphForUser').mockResolvedValue(graph);
    const canApproveSpy = vi.spyOn(GraphEngine.Instance, 'CanUserApproveGraph').mockResolvedValue(true);
    const canReadSpy = vi.spyOn(GraphEngine.Instance, 'CanUserReadGraph').mockImplementation(
        async (user) => user?.ID === USER_READER_ID,
    );
    const sysSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sysUser);
    const rtCfgSpy = vi.spyOn(ResourceTypeEngine.Instance, 'Config').mockResolvedValue();
    const rtByNameSpy = vi.spyOn(ResourceTypeEngine.Instance, 'ByName').mockReturnValue({
        ID: RESOURCE_TYPE_RECORDS_ID,
        Name: 'Records',
    } as unknown as ReturnType<typeof ResourceTypeEngine.Instance.ByName>);

    const cleanup = () => {
        rvSpy.mockRestore();
        cfgSpy.mockRestore();
        edgeTypesSpy.mockRestore();
        getGraphSpy.mockRestore();
        canApproveSpy.mockRestore();
        canReadSpy.mockRestore();
        sysSpy.mockRestore();
        rtCfgSpy.mockRestore();
        rtByNameSpy.mockRestore();
    };

    return { sysUser, provider, savedEvents, directNotifications, cleanup };
}

describe('EvaluateCanonMetricTriggersForGraph (Slice 4)', () => {
    it('notifies graph readers once, skips non-readers (Q7), runs ActionID as RunAsUserID, resolves Measures edge, and records Details & ScheduledJobRunID', async () => {
        const harness = makeTestHarness();
        const sentTo: Array<{ userId: string; typeNameOrId: string | number; resourceRecordId?: string }> = [];
        const executedAs: Array<{ actionId: string; runAsId: string; jobRunId: string | null }> = [];

        const notificationSender: MetricNotificationSender = async ({ SendParams }) => {
            sentTo.push({
                userId: SendParams.userId,
                typeNameOrId: SendParams.typeNameOrId,
                resourceRecordId: SendParams.resourceRecordId,
            });
            return {
                success: true,
                inAppNotificationId: 'notif-reader-1',
                deliveryChannels: { inApp: true, email: false, sms: false },
                errors: [],
            };
        };
        const actionExecutor: MetricActionExecutor = async (p) => {
            executedAs.push({ actionId: p.ActionID, runAsId: p.RunAsUser.ID, jobRunId: p.ScheduledJobRunID });
            return {
                ActionID: p.ActionID,
                ActionName: 'Run Remediation',
                ExecutedAsUserID: p.RunAsUser.ID,
                Attempted: true,
                Success: true,
                ResultCode: 'SUCCESS',
                ActionExecutionLogID: 'log-123',
                Message: 'Ran cleanly',
            };
        };

        try {
            const res = await EvaluateCanonMetricTriggersForGraph(
                {
                    GraphID: GRAPH_ID,
                    ScheduledJobRunID: JOB_RUN_ID,
                    QueryExecutor: async ({ RunAsUser, QueryID }) => {
                        expect(RunAsUser.ID).toBe(USER_RUN_AS_ID);
                        expect(QueryID).toBe(QUERY_ID);
                        return { Success: true, Results: [{ churn_pct: 9.2 }] };
                    },
                    NotificationSender: notificationSender,
                    ActionExecutor: actionExecutor,
                },
                harness.sysUser,
                harness.provider,
            );

            expect(res.BreachedCount).toBe(1);
            expect(res.ErrorCount).toBe(0);
            const outcome = res.Outcomes[0];
            expect(outcome?.Outcome).toBe('Breached');
            expect(outcome?.QueryID).toBe(QUERY_ID);
            expect(sentTo).toEqual([
                {
                    userId: USER_READER_ID,
                    typeNameOrId: CANON_METRIC_TRIGGER_NOTIFICATION_TYPE,
                    resourceRecordId: outcome?.EventID ?? undefined,
                },
            ]);
            expect(executedAs).toEqual([
                { actionId: ACTION_ID, runAsId: USER_RUN_AS_ID, jobRunId: JOB_RUN_ID },
            ]);

            const persisted = harness.savedEvents.get(outcome!.EventID!);
            expect(persisted?.ScheduledJobRunID).toBe(JOB_RUN_ID);
            const details = JSON.parse(persisted?.Details ?? '{}') as {
                scheduledJobRunId: string;
                notifications: {
                    NotifiedCount: number;
                    SkippedCount: number;
                    Notified: Array<{ UserID: string; Sources: string[] }>;
                    Skipped: Array<{ UserID: string | null; Reason: string }>;
                };
                actionExecution: { ActionID: string; ExecutedAsUserID: string; ActionExecutionLogID: string };
            };
            expect(details.scheduledJobRunId).toBe(JOB_RUN_ID);
            expect(details.notifications.NotifiedCount).toBe(1);
            expect(details.notifications.Notified[0]?.UserID).toBe(USER_READER_ID);
            expect(details.notifications.Notified[0]?.Sources.sort()).toEqual(['NotifyRoleID', 'NotifyUserID']);
            expect(details.notifications.SkippedCount).toBe(1);
            expect(details.notifications.Skipped[0]?.UserID).toBe(USER_NON_READER_ID);
            expect(details.notifications.Skipped[0]?.Reason).toContain('Read');
            expect(details.actionExecution.ActionID).toBe(ACTION_ID);
            expect(details.actionExecution.ExecutedAsUserID).toBe(USER_RUN_AS_ID);
            expect(details.actionExecution.ActionExecutionLogID).toBe('log-123');
        } finally {
            harness.cleanup();
        }
    });

    it('honors recipient opt-out without direct fallback, falls back only on missing notification type errors, and fails closed on other NotificationEngine errors', async () => {
        const harness = makeTestHarness({
            TriggerOverrides: { NotifyUserID: USER_READER_ID, NotifyRoleID: null, ActionID: null },
        });
        let mode: 'opt-out' | 'missing-type' | 'other-error' = 'opt-out';
        const notificationSender: MetricNotificationSender = async () => {
            if (mode === 'opt-out') {
                return { success: true, deliveryChannels: { inApp: false, email: false, sms: false }, errors: [] };
            }
            if (mode === 'missing-type') {
                return {
                    success: false,
                    deliveryChannels: { inApp: false, email: false, sms: false },
                    errors: ['Notification type not found: Canon Metric Trigger'],
                };
            }
            return {
                success: false,
                deliveryChannels: { inApp: false, email: false, sms: false },
                errors: ['SMTP relay rejected message'],
            };
        };

        try {
            const optOutRes = await EvaluateCanonMetricTriggersForGraph(
                {
                    GraphID: GRAPH_ID,
                    QueryExecutor: async () => ({ Success: true, Results: [{ churn_pct: 8 }] }),
                    NotificationSender: notificationSender,
                },
                harness.sysUser,
                harness.provider,
            );
            expect(optOutRes.Outcomes[0]?.NotificationSummary?.NotifiedCount).toBe(0);
            expect(optOutRes.Outcomes[0]?.NotificationSummary?.Skipped[0]?.Reason).toContain('opted out');
            expect(harness.directNotifications).toHaveLength(0);

            mode = 'other-error';
            const otherErrRes = await EvaluateCanonMetricTriggersForGraph(
                {
                    GraphID: GRAPH_ID,
                    QueryExecutor: async () => ({ Success: true, Results: [{ churn_pct: 8 }] }),
                    NotificationSender: notificationSender,
                },
                harness.sysUser,
                harness.provider,
            );
            expect(otherErrRes.Outcomes[0]?.NotificationSummary?.NotifiedCount).toBe(0);
            expect(otherErrRes.Outcomes[0]?.NotificationSummary?.Skipped[0]?.Reason).toContain('SMTP relay rejected message');
            expect(harness.directNotifications).toHaveLength(0);

            mode = 'missing-type';
            const fallbackRes = await EvaluateCanonMetricTriggersForGraph(
                {
                    GraphID: GRAPH_ID,
                    QueryExecutor: async () => ({ Success: true, Results: [{ churn_pct: 8 }] }),
                    NotificationSender: notificationSender,
                },
                harness.sysUser,
                harness.provider,
            );
            expect(fallbackRes.Outcomes[0]?.NotificationSummary?.NotifiedCount).toBe(1);
            expect(fallbackRes.Outcomes[0]?.NotificationSummary?.Notified[0]?.UsedDirectFallback).toBe(true);
            expect(harness.directNotifications).toHaveLength(1);
        } finally {
            harness.cleanup();
        }
    });

    it('returns StillBreached without duplicate events, notifications, or actions when a breach outlasts CooldownMinutes', async () => {
        const PRIOR_EVENT_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeee99';
        const harness = makeTestHarness({
            TriggerOverrides: { CooldownMinutes: 0 },
            OpenBreachEvents: [{ ID: PRIOR_EVENT_ID, Status: 'Open', TriggeredAt: new Date(Date.now() - 120_000) }],
        });
        let notifyCalls = 0;
        let actionCalls = 0;
        try {
            const res = await EvaluateCanonMetricTriggersForGraph(
                {
                    GraphID: GRAPH_ID,
                    QueryExecutor: async () => ({ Success: true, Results: [{ churn_pct: 9 }] }),
                    NotificationSender: async () => {
                        notifyCalls += 1;
                        return { success: true, deliveryChannels: { inApp: true, email: false, sms: false } };
                    },
                    ActionExecutor: async (p) => {
                        actionCalls += 1;
                        return {
                            ActionID: p.ActionID,
                            ActionName: 'X',
                            ExecutedAsUserID: p.RunAsUser.ID,
                            Attempted: true,
                            Success: true,
                            ResultCode: 'SUCCESS',
                            ActionExecutionLogID: null,
                            Message: '',
                        };
                    },
                },
                harness.sysUser,
                harness.provider,
            );
            expect(res.BreachedCount).toBe(0);
            expect(res.ErrorCount).toBe(0);
            expect(res.Outcomes[0]?.Outcome).toBe('StillBreached');
            expect(res.Outcomes[0]?.EventID).toBe(PRIOR_EVENT_ID);
            expect(notifyCalls).toBe(0);
            expect(actionCalls).toBe(0);
        } finally {
            harness.cleanup();
        }
    });

    it('reports Error when saving dispatch details onto the persisted breach event fails', async () => {
        const harness = makeTestHarness({ FailDetailSave: true });
        try {
            const res = await EvaluateCanonMetricTriggersForGraph(
                {
                    GraphID: GRAPH_ID,
                    QueryExecutor: async () => ({ Success: true, Results: [{ churn_pct: 9 }] }),
                    NotificationSender: async () => ({ success: true, deliveryChannels: { inApp: true, email: false, sms: false } }),
                    ActionExecutor: async (p) => ({
                        ActionID: p.ActionID,
                        ActionName: 'Get Entity List',
                        ExecutedAsUserID: p.RunAsUser.ID,
                        Attempted: true,
                        Success: true,
                        ResultCode: 'SUCCESS',
                        ActionExecutionLogID: 'log-1',
                        Message: 'ok',
                    }),
                },
                harness.sysUser,
                harness.provider,
            );
            expect(res.ErrorCount).toBe(1);
            expect(res.Outcomes[0]?.Outcome).toBe('Error');
            expect(res.Outcomes[0]?.EventID).toBe('eeeeeeee-eeee-4eee-8eee-eeeeeeeeee01');
            expect(res.Outcomes[0]?.QueryID).toBe(QUERY_ID);
            expect(res.Outcomes[0]?.Message).toContain('simulated detail update failure');
        } finally {
            harness.cleanup();
        }
    });

    it('restores ActionEngineServer.ContextUser after default action dispatch and refreshes NotificationEngine when Canon Metric Trigger is uncached', async () => {
        const harness = makeTestHarness({
            TriggerOverrides: { NotifyUserID: USER_READER_ID, NotifyRoleID: null },
        });
        const SENTINEL_PREV_USER = { ID: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', Name: 'Previous', Type: 'Owner', UserRoles: [] } as unknown as UserInfo;
        const originalCtxUser = ActionEngineServer.Instance.ContextUser;
        ActionEngineServer.Instance.ContextUser = SENTINEL_PREV_USER;

        const actionCfgSpy = vi.spyOn(ActionEngineServer.Instance, 'Config').mockResolvedValue();
        const actionsSpy = vi.spyOn(ActionEngineServer.Instance, 'Actions', 'get').mockReturnValue([
            { ID: ACTION_ID, Name: 'Test Remediation', Status: 'Active' },
        ] as unknown as typeof ActionEngineServer.Instance.Actions);
        const actionParamsSpy = vi.spyOn(ActionEngineServer.Instance, 'ActionParams', 'get').mockReturnValue([]);
        let observedRunUser: string | undefined;
        let observedActionCtxUserDuringRun: string | undefined;
        const runActionSpy = vi.spyOn(ActionEngineServer.Instance, 'RunAction').mockImplementation(async (runParams) => {
            observedRunUser = runParams.ContextUser?.ID;
            observedActionCtxUserDuringRun = ActionEngineServer.Instance.ContextUser?.ID;
            return {
                Success: true,
                ResultCode: 'SUCCESS',
                Message: 'Ran cleanly',
                LogEntry: { ID: 'log-default-1', IsSaved: true },
                RunParams: runParams,
                Params: runParams.Params,
            } as unknown as Awaited<ReturnType<typeof ActionEngineServer.Instance.RunAction>>;
        });

        const uiLoadedSpy = vi.spyOn(UserInfoEngine.Instance, 'Loaded', 'get').mockReturnValue(true);
        const uiTypesSpy = vi.spyOn(UserInfoEngine.Instance, 'NotificationTypes', 'get').mockReturnValue([]);
        const notifCfgSpy = vi.spyOn(NotificationEngine.Instance, 'Config').mockResolvedValue();
        const sendNotifSpy = vi.spyOn(NotificationEngine.Instance, 'SendNotification').mockResolvedValue({
            success: true,
            inAppNotificationId: 'notif-default-1',
            deliveryChannels: { inApp: true, email: false, sms: false },
            errors: [],
        });

        try {
            const res = await EvaluateCanonMetricTriggersForGraph(
                {
                    GraphID: GRAPH_ID,
                    ScheduledJobRunID: JOB_RUN_ID,
                    QueryExecutor: async () => ({ Success: true, Results: [{ churn_pct: 9.5 }] }),
                },
                harness.sysUser,
                harness.provider,
            );
            expect(res.BreachedCount).toBe(1);
            expect(notifCfgSpy).toHaveBeenCalledWith(true, harness.sysUser, harness.provider);
            expect(sendNotifSpy).toHaveBeenCalledOnce();
            expect(observedRunUser).toBe(USER_RUN_AS_ID);
            expect(observedActionCtxUserDuringRun).toBe(USER_SYS_ID);
            expect(ActionEngineServer.Instance.ContextUser?.ID).toBe(SENTINEL_PREV_USER.ID);
        } finally {
            notifCfgSpy.mockRestore();
            sendNotifSpy.mockRestore();
            uiLoadedSpy.mockRestore();
            uiTypesSpy.mockRestore();
            runActionSpy.mockRestore();
            actionParamsSpy.mockRestore();
            actionsSpy.mockRestore();
            actionCfgSpy.mockRestore();
            ActionEngineServer.Instance.ContextUser = originalCtxUser;
            harness.cleanup();
        }
    });

    it('avoids singleton reloads across same-store providers, routes multi-recipient notification config once, avoids unnecessary ContextUser writes, and clears unpersisted ActionExecutionLogID', async () => {
        const harness = makeTestHarness({
            TriggerOverrides: { NotifyUserID: USER_READER_ID, NotifyRoleID: ROLE_NOTIFY_ID },
        });
        const SAME_CONN_STRING = 'mssql://test:1433/SameDB';
        const storeA = { InstanceConnectionString: SAME_CONN_STRING } as unknown as IMetadataProvider;
        Object.defineProperty(harness.provider, 'InstanceConnectionString', {
            value: SAME_CONN_STRING,
            configurable: true,
        });

        const originalCtxUser = ActionEngineServer.Instance.ContextUser;
        ActionEngineServer.Instance.ContextUser = harness.sysUser;
        const ctxSetterSpy = vi.spyOn(ActionEngineServer.Instance, 'ContextUser', 'set');

        const graphLoadedSpy = vi.spyOn(GraphEngine.Instance, 'Loaded', 'get').mockReturnValue(true);
        const graphProvSpy = vi.spyOn(GraphEngine.Instance, 'ProviderToUse', 'get').mockReturnValue(storeA);
        const graphCfgSpy = vi.spyOn(GraphEngine.Instance, 'Config').mockResolvedValue();

        const uiLoadedSpy = vi.spyOn(UserInfoEngine.Instance, 'Loaded', 'get').mockReturnValue(true);
        const uiProvSpy = vi.spyOn(UserInfoEngine.Instance, 'ProviderToUse', 'get').mockReturnValue(storeA);
        const uiTypesSpy = vi.spyOn(UserInfoEngine.Instance, 'NotificationTypes', 'get').mockReturnValue([]);
        const notifLoadedSpy = vi.spyOn(NotificationEngine.Instance, 'Loaded', 'get').mockReturnValue(true);
        const notifProvSpy = vi.spyOn(NotificationEngine.Instance, 'ProviderToUse', 'get').mockReturnValue(storeA);
        const notifCfgSpy = vi.spyOn(NotificationEngine.Instance, 'Config').mockResolvedValue();
        const sendNotifSpy = vi.spyOn(NotificationEngine.Instance, 'SendNotification').mockResolvedValue({
            success: true,
            inAppNotificationId: 'notif-same-store',
            deliveryChannels: { inApp: true, email: false, sms: false },
            errors: [],
        });

        // Allow both candidates to read so multi-recipient dispatch runs through the loop.
        const allReadSpy = vi.spyOn(GraphEngine.Instance, 'CanUserReadGraph').mockResolvedValue(true);
        const actionCfgSpy = vi.spyOn(ActionEngineServer.Instance, 'Config').mockResolvedValue();
        const actionsSpy = vi.spyOn(ActionEngineServer.Instance, 'Actions', 'get').mockReturnValue([
            { ID: ACTION_ID, Name: 'Test Remediation', Status: 'Active' },
        ] as unknown as typeof ActionEngineServer.Instance.Actions);
        const actionParamsSpy = vi.spyOn(ActionEngineServer.Instance, 'ActionParams', 'get').mockReturnValue([]);
        const runActionSpy = vi.spyOn(ActionEngineServer.Instance, 'RunAction').mockImplementation(async (runParams) => ({
            Success: true,
            ResultCode: 'SUCCESS',
            Message: 'Ran cleanly',
            LogEntry: { ID: 'log-unsaved-1', IsSaved: false, LatestResult: { CompleteMessage: 'queue insert failed' } },
            LogEntryPersisted: Promise.resolve(),
            RunParams: runParams,
            Params: runParams.Params,
        } as unknown as Awaited<ReturnType<typeof ActionEngineServer.Instance.RunAction>>));

        try {
            const res = await EvaluateCanonMetricTriggersForGraph(
                {
                    GraphID: GRAPH_ID,
                    QueryExecutor: async () => ({ Success: true, Results: [{ churn_pct: 10 }] }),
                },
                harness.sysUser,
                harness.provider,
            );

            // GraphEngine.Config called with needsRefresh=false even though storeA !== harness.provider (same InstanceConnectionString).
            expect(graphCfgSpy).toHaveBeenCalledWith(false, expect.anything(), harness.provider);
            // NotificationEngine.Config ran ONCE before the loop even with 2 readable recipients.
            expect(notifCfgSpy).toHaveBeenCalledTimes(1);
            expect(sendNotifSpy).toHaveBeenCalledTimes(2);
            // ContextUser already equaled SysUser -> never mutated.
            expect(ctxSetterSpy).not.toHaveBeenCalled();
            // Failed LogEntry persistence clears ActionExecutionLogID instead of storing a phantom UUID.
            expect(res.Outcomes[0]?.ActionExecution?.ActionExecutionLogID).toBeNull();
            expect(res.Outcomes[0]?.ActionExecution?.Message).toContain('ActionExecutionLog persistence failed');

            // Different InstanceConnectionString on NotificationEngine routes to provider-bound fallback without touching storeA.
            const storeB = { InstanceConnectionString: 'mssql://other:1433/OtherDB' } as unknown as IMetadataProvider;
            notifProvSpy.mockReturnValue(storeB);
            notifCfgSpy.mockClear();
            sendNotifSpy.mockClear();
            const crossStoreRes = await EvaluateCanonMetricTriggersForGraph(
                {
                    GraphID: GRAPH_ID,
                    QueryExecutor: async () => ({ Success: true, Results: [{ churn_pct: 11 }] }),
                },
                harness.sysUser,
                harness.provider,
            );
            expect(notifCfgSpy).not.toHaveBeenCalled();
            expect(sendNotifSpy).not.toHaveBeenCalled();
            expect(crossStoreRes.Outcomes[0]?.NotificationSummary?.Notified).toHaveLength(2);
            expect(crossStoreRes.Outcomes[0]?.NotificationSummary?.Notified.every((n) => n.UsedDirectFallback)).toBe(true);
            expect(harness.directNotifications).toHaveLength(2);
        } finally {
            ctxSetterSpy.mockRestore();
            graphLoadedSpy.mockRestore();
            graphProvSpy.mockRestore();
            graphCfgSpy.mockRestore();
            uiLoadedSpy.mockRestore();
            uiProvSpy.mockRestore();
            uiTypesSpy.mockRestore();
            notifLoadedSpy.mockRestore();
            notifProvSpy.mockRestore();
            notifCfgSpy.mockRestore();
            sendNotifSpy.mockRestore();
            allReadSpy.mockRestore();
            runActionSpy.mockRestore();
            actionParamsSpy.mockRestore();
            actionsSpy.mockRestore();
            actionCfgSpy.mockRestore();
            ActionEngineServer.Instance.ContextUser = originalCtxUser;
            harness.cleanup();
        }
    });

    it('restores prior undefined ActionEngineServer.ContextUser in finally when temporarily overridden', async () => {
        const harness = makeTestHarness({
            TriggerOverrides: { NotifyUserID: null, NotifyRoleID: null },
        });
        const originalCtxUser = ActionEngineServer.Instance.ContextUser;
        ActionEngineServer.Instance.ContextUser = undefined as unknown as UserInfo;
        const actionCfgSpy = vi.spyOn(ActionEngineServer.Instance, 'Config').mockResolvedValue();
        const actionsSpy = vi.spyOn(ActionEngineServer.Instance, 'Actions', 'get').mockReturnValue([
            { ID: ACTION_ID, Name: 'Test Remediation', Status: 'Active' },
        ] as unknown as typeof ActionEngineServer.Instance.Actions);
        const actionParamsSpy = vi.spyOn(ActionEngineServer.Instance, 'ActionParams', 'get').mockReturnValue([]);
        let observedDuringRun: string | undefined;
        const runActionSpy = vi.spyOn(ActionEngineServer.Instance, 'RunAction').mockImplementation(async (runParams) => {
            observedDuringRun = ActionEngineServer.Instance.ContextUser?.ID;
            return {
                Success: true,
                ResultCode: 'SUCCESS',
                Message: 'ok',
                LogEntry: { ID: 'log-undef-restore', IsSaved: true },
                RunParams: runParams,
                Params: runParams.Params,
            } as unknown as Awaited<ReturnType<typeof ActionEngineServer.Instance.RunAction>>;
        });

        try {
            await EvaluateCanonMetricTriggersForGraph(
                {
                    GraphID: GRAPH_ID,
                    QueryExecutor: async () => ({ Success: true, Results: [{ churn_pct: 12 }] }),
                },
                harness.sysUser,
                harness.provider,
            );
            expect(observedDuringRun).toBe(USER_SYS_ID);
            expect(ActionEngineServer.Instance.ContextUser).toBeUndefined();
        } finally {
            runActionSpy.mockRestore();
            actionParamsSpy.mockRestore();
            actionsSpy.mockRestore();
            actionCfgSpy.mockRestore();
            ActionEngineServer.Instance.ContextUser = originalCtxUser;
            harness.cleanup();
        }
    });
});
