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
    EntityInfo,
    EntityUserPermissionInfo,
    Metadata,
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
import type { RunActionParams } from '@memberjunction/actions-base';
import { GetEntityListAction } from '../custom/data/get-entity-list.action.js';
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
    readonly FailSavePredicate?: (rec: MockEventRecord, alreadyExists: boolean) => boolean;
    readonly UseSavedEventsInRunView?: boolean;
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
                if (alreadyExists && (opts?.FailDetailSave || opts?.FailSavePredicate?.(this, alreadyExists))) {
                    this.LatestResult = { CompleteMessage: 'simulated detail update failure' };
                    return false;
                }
                savedEvents.set(this.ID, { ...this });
                return true;
            },
        };
        return rec;
    };

    const permissionQueries: string[] = [];
    const runViewImpl = async (p: RunViewParams) => {
        const filter = String(p.ExtraFilter ?? '');
        if (p.EntityName === GRAPH_METRIC_TRIGGERS_ENTITY) {
            return { Success: true, Results: [trigger] };
        }
        if (p.EntityName === 'MJ: Graph Concepts') {
            return {
                Success: true,
                Results: [{ ID: CONCEPT_ID, Name: 'Churn Concept', ConceptType: 'Metric', ConceptTypeID: null }],
            };
        }
        if (p.EntityName === 'MJ: Graph Permissions') {
            permissionQueries.push(filter);
            return {
                Success: true,
                Results: [
                    { ID: 'gp-reader', GraphID: GRAPH_ID, UserID: USER_READER_ID, RoleID: null, PermissionLevel: 'Read' },
                ],
            };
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
            if (opts?.UseSavedEventsInRunView) {
                return { Success: true, Results: Array.from(savedEvents.values()) };
            }
            if (opts?.OpenBreachEvents && opts.OpenBreachEvents.length > 0) {
                return { Success: true, Results: [...opts.OpenBreachEvents] };
            }
            return { Success: true, Results: [] };
        }
        return { Success: true, Results: [] };
    };

    const provider = {
        ProviderType: 'Database',
        EntityByName: (name: string) => {
            if (name === 'MJ: Queries') return { ID: ENTITY_QUERIES_ID };
            if (name === 'MJ: Graph Concepts') return { ID: ENTITY_CONCEPTS_ID };
            if (name === 'MJ: Graph Permissions') return { ID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3' };
            return undefined;
        },
        RunView: runViewImpl,
        GetEntityObject: async (entityName: string) => {
            if (entityName === GRAPH_METRIC_TRIGGER_EVENTS_ENTITY) {
                return createEventObj();
            }
            throw new Error(`Unexpected entity '${entityName}'`);
        },
    } as unknown as IMetadataProvider;

    const rvSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: runViewImpl,
    } as unknown as RunView);

    const cfgSpy = vi.spyOn(GraphEngine.Instance, 'Config').mockResolvedValue();
    const edgeTypesSpy = vi.spyOn(GraphEngine.Instance, 'EdgeTypes', 'get').mockReturnValue([
        { ID: EDGE_TYPE_MEASURES_ID, Name: 'Measures' },
    ] as unknown as typeof GraphEngine.Instance.EdgeTypes);
    const getGraphSpy = vi.spyOn(GraphEngine.Instance, 'GetGraphForUser').mockResolvedValue(graph);
    const canApproveSpy = vi.spyOn(GraphEngine.Instance, 'CanUserApproveGraph').mockResolvedValue(true);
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
        sysSpy.mockRestore();
        rtCfgSpy.mockRestore();
        rtByNameSpy.mockRestore();
    };

    return { sysUser, provider, savedEvents, permissionQueries, rvSpy, cleanup };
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

    it('records Skip instead of writing raw UserNotifications on opt-out, missing notification type, or other NotificationEngine errors (Should-Fix 1)', async () => {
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

            mode = 'missing-type';
            const missingTypeRes = await EvaluateCanonMetricTriggersForGraph(
                {
                    GraphID: GRAPH_ID,
                    QueryExecutor: async () => ({ Success: true, Results: [{ churn_pct: 8 }] }),
                    NotificationSender: notificationSender,
                },
                harness.sysUser,
                harness.provider,
            );
            expect(missingTypeRes.Outcomes[0]?.NotificationSummary?.NotifiedCount).toBe(0);
            expect(missingTypeRes.Outcomes[0]?.NotificationSummary?.Skipped[0]?.Reason).toContain('Notification type not found');
        } finally {
            harness.cleanup();
        }
    });

    it('returns StillBreached when dispatched Open breach outlasts CooldownMinutes, and CooldownSuppressed with active EventID inside cooldown (Nit 5)', async () => {
        const PRIOR_EVENT_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeee99';
        const harness = makeTestHarness({
            TriggerOverrides: { CooldownMinutes: 0 },
            OpenBreachEvents: [
                {
                    ID: PRIOR_EVENT_ID,
                    Status: 'Open',
                    Details: JSON.stringify({ dispatchCompleted: true }),
                    TriggeredAt: new Date(Date.now() - 120_000),
                },
            ] as unknown as Array<{ ID: string; Status: 'Open' | 'Acknowledged'; TriggeredAt: Date }>,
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

            const inCooldownHarness = makeTestHarness({
                TriggerOverrides: { CooldownMinutes: 60 },
                OpenBreachEvents: [
                    {
                        ID: PRIOR_EVENT_ID,
                        Status: 'Open',
                        Details: JSON.stringify({ dispatchCompleted: true }),
                        TriggeredAt: new Date(Date.now() - 5_000),
                    },
                ] as unknown as Array<{ ID: string; Status: 'Open' | 'Acknowledged'; TriggeredAt: Date }>,
            });
            try {
                const cooldownRes = await EvaluateCanonMetricTriggersForGraph(
                    {
                        GraphID: GRAPH_ID,
                        QueryExecutor: async () => ({ Success: true, Results: [{ churn_pct: 9 }] }),
                    },
                    inCooldownHarness.sysUser,
                    inCooldownHarness.provider,
                );
                expect(cooldownRes.Outcomes[0]?.Outcome).toBe('CooldownSuppressed');
                expect(cooldownRes.Outcomes[0]?.EventID).toBe(PRIOR_EVENT_ID);
            } finally {
                inCooldownHarness.cleanup();
            }
        } finally {
            harness.cleanup();
        }
    });

    it('retries dispatch on next sweep for an Open breach event whose prior detail persistence or dispatch threw (Should-Fix 2)', async () => {
        let shouldFailDetailSave = true;
        const sysUser = { ID: USER_SYS_ID, Name: 'System', Type: 'Owner', IsActive: true, UserRoles: [] } as unknown as UserInfo;
        const graph = { ID: GRAPH_ID, Name: 'Revenue Canon' } as unknown as MJGraphEntity;
        const savedEvents = new Map<string, MockEventRecord>();
        let eventCounter = 0;

        const trigger = {
            ID: TRIGGER_ID,
            GraphID: GRAPH_ID,
            GraphConceptID: CONCEPT_ID,
            QueryID: QUERY_ID,
            RunAsUserID: USER_RUN_AS_ID,
            Name: 'Retryable Trigger',
            ValueFieldName: 'churn_pct',
            ComparisonOperator: 'Greater Than',
            ThresholdValue: 5,
            UpperThresholdValue: null,
            Severity: 'Critical',
            CooldownMinutes: 60,
            IsActive: true,
            ActionID: null,
            NotifyUserID: USER_READER_ID,
            NotifyRoleID: null,
            QueryParameters: null,
        } as unknown as MJGraphMetricTriggerEntity;

        const makeEventEntity = (): MockEventRecord => ({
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
                this.ID = `eeeeeeee-eeee-4eee-8eee-eeeeeeeeed0${eventCounter}`;
            },
            async Load(id: string) {
                const existing = savedEvents.get(id);
                if (!existing) return false;
                Object.assign(this, { ...existing });
                return true;
            },
            async Save() {
                if (savedEvents.has(this.ID) && shouldFailDetailSave) {
                    this.LatestResult = { CompleteMessage: 'simulated detail update failure' };
                    return false;
                }
                savedEvents.set(this.ID, { ...this });
                return true;
            },
        });

        const rvImpl = async (p: RunViewParams) => {
            if (p.EntityName === GRAPH_METRIC_TRIGGERS_ENTITY) return { Success: true, Results: [trigger] };
            if (p.EntityName === 'MJ: Graph Concepts') return { Success: true, Results: [{ ID: CONCEPT_ID, Name: 'Churn', ConceptType: 'Metric' }] };
            if (p.EntityName === 'MJ: Graph Permissions') return { Success: true, Results: [{ ID: 'gp-1', GraphID: GRAPH_ID, UserID: USER_READER_ID, RoleID: null, PermissionLevel: 'Read' }] };
            if (p.EntityName === 'MJ: Users') return { Success: true, Results: [{ ID: USER_READER_ID, Name: 'Reader', Email: 'r@test', Type: 'User', IsActive: true }, { ID: USER_RUN_AS_ID, Name: 'Runner', Email: 'u@test', Type: 'User', IsActive: true }] };
            if (p.EntityName === 'MJ: User Roles') return { Success: true, Results: [] };
            if (p.EntityName === GRAPH_METRIC_TRIGGER_EVENTS_ENTITY) {
                return { Success: true, Results: Array.from(savedEvents.values()) };
            }
            return { Success: true, Results: [] };
        };
        const provider = {
            ProviderType: 'Database',
            EntityByName: (name: string) => (name === 'MJ: Graph Permissions' ? { ID: 'ent-perm' } : undefined),
            RunView: rvImpl,
            GetEntityObject: async () => makeEventEntity(),
        } as unknown as IMetadataProvider;

        const rvSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: rvImpl } as unknown as RunView);
        const cfgSpy = vi.spyOn(GraphEngine.Instance, 'Config').mockResolvedValue();
        const getGraphSpy = vi.spyOn(GraphEngine.Instance, 'GetGraphForUser').mockResolvedValue(graph);
        const approveSpy = vi.spyOn(GraphEngine.Instance, 'CanUserApproveGraph').mockResolvedValue(true);
        const sysSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sysUser);
        const rtCfgSpy = vi.spyOn(ResourceTypeEngine.Instance, 'Config').mockResolvedValue();
        const rtByNameSpy = vi.spyOn(ResourceTypeEngine.Instance, 'ByName').mockReturnValue({ ID: RESOURCE_TYPE_RECORDS_ID, Name: 'Records' } as unknown as ReturnType<typeof ResourceTypeEngine.Instance.ByName>);

        try {
            const first = await EvaluateCanonMetricTriggersForGraph(
                {
                    GraphID: GRAPH_ID,
                    QueryExecutor: async () => ({ Success: true, Results: [{ churn_pct: 9 }] }),
                    NotificationSender: async () => ({ success: true, deliveryChannels: { inApp: true, email: false, sms: false } }),
                },
                sysUser,
                provider,
            );
            expect(first.ErrorCount).toBe(1);
            expect(first.Outcomes[0]?.Outcome).toBe('Error');
            const openId = first.Outcomes[0]?.EventID;
            expect(openId).toBeTruthy();
            expect(JSON.parse(savedEvents.get(openId!)!.Details!).dispatchCompleted).toBe(false);

            // Second sweep recovers even inside CooldownMinutes=60 without creating a second Open event
            shouldFailDetailSave = false;
            const second = await EvaluateCanonMetricTriggersForGraph(
                {
                    GraphID: GRAPH_ID,
                    QueryExecutor: async () => ({ Success: true, Results: [{ churn_pct: 9 }] }),
                    NotificationSender: async () => ({ success: true, deliveryChannels: { inApp: true, email: false, sms: false } }),
                },
                sysUser,
                provider,
            );
            expect(second.BreachedCount).toBe(1);
            expect(second.Outcomes[0]?.Outcome).toBe('Breached');
            expect(second.Outcomes[0]?.EventID).toBe(openId);
            expect(savedEvents.size).toBe(1);
            expect(JSON.parse(savedEvents.get(openId!)!.Details!).dispatchCompleted).toBe(true);
        } finally {
            rvSpy.mockRestore();
            cfgSpy.mockRestore();
            getGraphSpy.mockRestore();
            approveSpy.mockRestore();
            sysSpy.mockRestore();
            rtCfgSpy.mockRestore();
            rtByNameSpy.mockRestore();
        }
    });

    it('never mutates ActionEngineServer.Instance.ContextUser, skips cross-store notifications without direct fallback, batches GraphPermissions, and clears unpersisted ActionExecutionLogID (1358, Should-Fix 1/4/6, Nit 3/4)', async () => {
        const harness = makeTestHarness({
            TriggerOverrides: { NotifyUserID: USER_READER_ID, NotifyRoleID: ROLE_NOTIFY_ID },
        });
        const SAME_CONN_STRING = 'mssql://test:1433/SameDB';
        const storeA = { InstanceConnectionString: SAME_CONN_STRING } as unknown as IMetadataProvider;
        Object.defineProperty(harness.provider, 'InstanceConnectionString', {
            value: SAME_CONN_STRING,
            configurable: true,
        });

        const SENTINEL_PREV_USER = { ID: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', Name: 'Previous', Type: 'Owner', UserRoles: [] } as unknown as UserInfo;
        const originalCtxUser = ActionEngineServer.Instance.ContextUser;
        ActionEngineServer.Instance.ContextUser = SENTINEL_PREV_USER;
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

        const actionCfgSpy = vi.spyOn(ActionEngineServer.Instance, 'Config').mockResolvedValue();
        const actionsSpy = vi.spyOn(ActionEngineServer.Instance, 'Actions', 'get').mockReturnValue([
            { ID: ACTION_ID, Name: 'Test Remediation', Status: 'Active' },
        ] as unknown as typeof ActionEngineServer.Instance.Actions);
        const actionParamsSpy = vi.spyOn(ActionEngineServer.Instance, 'ActionParams', 'get').mockReturnValue([]);
        let observedRunUser: string | undefined;
        let observedProvider: IMetadataProvider | undefined;
        const runActionSpy = vi.spyOn(ActionEngineServer.Instance, 'RunAction').mockImplementation(async (runParams) => {
            observedRunUser = runParams.ContextUser?.ID;
            observedProvider = runParams.Provider;
            return {
                Success: true,
                ResultCode: 'SUCCESS',
                Message: 'Ran cleanly',
                LogEntry: { ID: 'log-unsaved-1', IsSaved: false, LatestResult: { CompleteMessage: 'queue insert failed' } },
                LogEntryPersisted: Promise.resolve(),
                RunParams: runParams,
                Params: runParams.Params,
            } as unknown as Awaited<ReturnType<typeof ActionEngineServer.Instance.RunAction>>;
        });

        try {
            // Exercise Should-Fix 4: log error when ResourceTypeEngine.Config fails
            const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
            vi.spyOn(ResourceTypeEngine.Instance, 'Config').mockRejectedValueOnce(new Error('rt outage'));

            const res = await EvaluateCanonMetricTriggersForGraph(
                {
                    GraphID: GRAPH_ID,
                    QueryExecutor: async () => ({ Success: true, Results: [{ churn_pct: 10 }] }),
                },
                harness.sysUser,
                harness.provider,
            );
            expect(errSpy).toHaveBeenCalled();
            errSpy.mockRestore();

            // Same-store providers do not force GraphEngine reload; single batched MJ: Graph Permissions query for multiple candidates
            expect(graphCfgSpy).toHaveBeenCalledWith(false, expect.anything(), harness.provider);
            expect(harness.permissionQueries).toHaveLength(1);
            expect(notifCfgSpy).toHaveBeenCalledTimes(1);
            expect(sendNotifSpy).toHaveBeenCalledTimes(1);
            // 1358: ContextUser is NEVER mutated during action dispatch; RunAsUser & Provider pass via RunActionParams
            expect(ctxSetterSpy).not.toHaveBeenCalled();
            expect(ActionEngineServer.Instance.ContextUser?.ID).toBe(SENTINEL_PREV_USER.ID);
            expect(observedRunUser).toBe(USER_RUN_AS_ID);
            expect(observedProvider).toBe(harness.provider);
            expect(res.Outcomes[0]?.ActionExecution?.ActionExecutionLogID).toBeNull();
            expect(res.Outcomes[0]?.ActionExecution?.Message).toContain('ActionExecutionLog persistence failed');

            // Should-Fix 1: Different InstanceConnectionString on NotificationEngine records Skip instead of writing raw UserNotification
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
            expect(crossStoreRes.Outcomes[0]?.NotificationSummary?.NotifiedCount).toBe(0);
            expect(crossStoreRes.Outcomes[0]?.NotificationSummary?.Skipped.some((s) => s.Reason.includes('different metadata store'))).toBe(true);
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
            runActionSpy.mockRestore();
            actionParamsSpy.mockRestore();
            actionsSpy.mockRestore();
            actionCfgSpy.mockRestore();
            ActionEngineServer.Instance.ContextUser = originalCtxUser;
            harness.cleanup();
        }
    });

    it('skips triggers whose monitored concept left Metric type and fails closed when provider lacks RunQuery (Should-Fix 3 & Nit 4)', async () => {
        const harness = makeTestHarness({
            TriggerOverrides: { NotifyUserID: null, NotifyRoleID: null, ActionID: null, QueryID: QUERY_ID },
        });
        let conceptType: 'Metric' | 'Term' = 'Term';
        const prevImpl = async (p: RunViewParams) => {
            if (p.EntityName === 'MJ: Graph Concepts') {
                return { Success: true, Results: [{ ID: CONCEPT_ID, Name: 'Demoted Concept', ConceptType: conceptType }] };
            }
            return { Success: true, Results: [] };
        };
        harness.rvSpy.mockReturnValue({
            RunView: async (p: RunViewParams) => {
                if (p.EntityName === 'MJ: Graph Concepts') return prevImpl(p);
                if (p.EntityName === GRAPH_METRIC_TRIGGERS_ENTITY) {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: TRIGGER_ID,
                                GraphID: GRAPH_ID,
                                GraphConceptID: CONCEPT_ID,
                                QueryID: QUERY_ID,
                                RunAsUserID: USER_RUN_AS_ID,
                                Name: 'Demoted Trigger',
                                ValueFieldName: 'churn_pct',
                                ComparisonOperator: 'Greater Than',
                                ThresholdValue: 5,
                                Severity: 'Warning',
                                CooldownMinutes: 0,
                                IsActive: true,
                            },
                        ],
                    };
                }
                if (p.EntityName === 'MJ: Users') {
                    return { Success: true, Results: [{ ID: USER_RUN_AS_ID, Name: 'Runner', Email: 'u@test', Type: 'User', IsActive: true }] };
                }
                return { Success: true, Results: [] };
            },
        } as unknown as RunView);

        let queryCalls = 0;
        try {
            const termRes = await EvaluateCanonMetricTriggersForGraph(
                {
                    GraphID: GRAPH_ID,
                    QueryExecutor: async () => {
                        queryCalls += 1;
                        return { Success: true, Results: [{ churn_pct: 99 }] };
                    },
                },
                harness.sysUser,
                harness.provider,
            );
            expect(termRes.ErrorCount).toBe(1);
            expect(termRes.Outcomes[0]?.Outcome).toBe('Error');
            expect(termRes.Outcomes[0]?.Message).toContain("'Term'");
            expect(queryCalls).toBe(0);

            // Nit 4: provider lacking RunQuery fails closed cleanly without touching global RunQuery
            conceptType = 'Metric';
            const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
            const noRunQueryRes = await EvaluateCanonMetricTriggersForGraph(
                { GraphID: GRAPH_ID },
                harness.sysUser,
                harness.provider,
            );
            errSpy.mockRestore();
            expect(noRunQueryRes.ErrorCount).toBe(1);
            expect(noRunQueryRes.Outcomes[0]?.Outcome).toBe('Error');
            expect(noRunQueryRes.Outcomes[0]?.Message).toContain('does not implement RunQuery');
        } finally {
            harness.cleanup();
        }
    });

    it('never re-sends notifications or re-executes attempted actions when retrying after an action throw or final save failure (1361)', async () => {
        // Case 1: notifications succeed -> action throws -> retry sends 0 more notifications and records outcome unknown without re-running action
        const throwHarness = makeTestHarness({
            UseSavedEventsInRunView: true,
            TriggerOverrides: {
                CooldownMinutes: 60,
                NotifyUserID: USER_READER_ID,
                NotifyRoleID: null,
                ActionID: ACTION_ID,
            },
        });
        let notifCallsCase1 = 0;
        let actionCallsCase1 = 0;
        let shouldThrowAction = true;

        try {
            const first = await EvaluateCanonMetricTriggersForGraph(
                {
                    GraphID: GRAPH_ID,
                    QueryExecutor: async () => ({ Success: true, Results: [{ churn_pct: 12 }] }),
                    NotificationSender: async () => {
                        notifCallsCase1 += 1;
                        return { success: true, inAppNotificationId: 'n-1361-a', deliveryChannels: { inApp: true, email: false, sms: false }, errors: [] };
                    },
                    ActionExecutor: async (p) => {
                        actionCallsCase1 += 1;
                        if (shouldThrowAction) {
                            throw new Error('simulated external action dispatch throw');
                        }
                        return {
                            ActionID: p.ActionID,
                            ActionName: 'Test Action',
                            ExecutedAsUserID: p.RunAsUser.ID,
                            Attempted: true,
                            Success: true,
                            ResultCode: 'OK',
                            ActionExecutionLogID: 'log-unused',
                            Message: 'should never run twice',
                        };
                    },
                },
                throwHarness.sysUser,
                throwHarness.provider,
            );
            expect(first.ErrorCount).toBe(1);
            expect(first.Outcomes[0]?.Outcome).toBe('Error');
            const eventId1 = first.Outcomes[0]?.EventID;
            expect(eventId1).toBeTruthy();
            expect(notifCallsCase1).toBe(1);
            expect(actionCallsCase1).toBe(1);

            const midDetails1 = JSON.parse(throwHarness.savedEvents.get(eventId1!)!.Details!) as Record<string, unknown>;
            expect(midDetails1['notificationsDispatched']).toBe(true);
            expect(typeof midDetails1['actionAttemptedAt']).toBe('string');
            expect(midDetails1['dispatchCompleted']).toBe(false);

            shouldThrowAction = false;
            const second = await EvaluateCanonMetricTriggersForGraph(
                {
                    GraphID: GRAPH_ID,
                    QueryExecutor: async () => ({ Success: true, Results: [{ churn_pct: 12 }] }),
                    NotificationSender: async () => {
                        notifCallsCase1 += 1;
                        return { success: true, inAppNotificationId: 'n-1361-dup', deliveryChannels: { inApp: true, email: false, sms: false }, errors: [] };
                    },
                    ActionExecutor: async (p) => {
                        actionCallsCase1 += 1;
                        return {
                            ActionID: p.ActionID,
                            ActionName: 'Test Action',
                            ExecutedAsUserID: p.RunAsUser.ID,
                            Attempted: true,
                            Success: true,
                            ResultCode: 'OK',
                            ActionExecutionLogID: null,
                            Message: 'duplicate run',
                        };
                    },
                },
                throwHarness.sysUser,
                throwHarness.provider,
            );
            expect(second.BreachedCount).toBe(1);
            expect(second.Outcomes[0]?.Outcome).toBe('Breached');
            expect(second.Outcomes[0]?.EventID).toBe(eventId1);
            expect(notifCallsCase1).toBe(1);
            expect(actionCallsCase1).toBe(1);
            expect(second.Outcomes[0]?.ActionExecution?.ResultCode).toBe('ACTION_OUTCOME_UNKNOWN');
            expect(second.Outcomes[0]?.ActionExecution?.Message).toContain('outcome unknown');

            const finalDetails1 = JSON.parse(throwHarness.savedEvents.get(eventId1!)!.Details!) as Record<string, unknown>;
            expect(finalDetails1['dispatchCompleted']).toBe(true);
            expect(finalDetails1['actionDispatched']).toBe(true);
        } finally {
            throwHarness.cleanup();
        }

        // Case 2: notifications succeed AND action succeeds, then final detail save fails -> retry does NOT re-send notifications or re-run action
        let failFinalSave = true;
        const saveFailHarness = makeTestHarness({
            UseSavedEventsInRunView: true,
            TriggerOverrides: {
                CooldownMinutes: 60,
                NotifyUserID: USER_READER_ID,
                NotifyRoleID: null,
                ActionID: ACTION_ID,
            },
            FailSavePredicate: (rec) => {
                if (!failFinalSave || !rec.Details) return false;
                const parsed = JSON.parse(rec.Details) as Record<string, unknown>;
                return parsed['dispatchCompleted'] === true;
            },
        });
        let notifCallsCase2 = 0;
        let actionCallsCase2 = 0;

        try {
            const first = await EvaluateCanonMetricTriggersForGraph(
                {
                    GraphID: GRAPH_ID,
                    QueryExecutor: async () => ({ Success: true, Results: [{ churn_pct: 15 }] }),
                    NotificationSender: async () => {
                        notifCallsCase2 += 1;
                        return { success: true, inAppNotificationId: 'n-1361-b', deliveryChannels: { inApp: true, email: false, sms: false }, errors: [] };
                    },
                    ActionExecutor: async (p) => {
                        actionCallsCase2 += 1;
                        return {
                            ActionID: p.ActionID,
                            ActionName: 'External Webhook',
                            ExecutedAsUserID: p.RunAsUser.ID,
                            Attempted: true,
                            Success: true,
                            ResultCode: 'OK',
                            ActionExecutionLogID: 'log-b',
                            Message: 'sent once',
                        };
                    },
                },
                saveFailHarness.sysUser,
                saveFailHarness.provider,
            );
            expect(first.ErrorCount).toBe(1);
            expect(notifCallsCase2).toBe(1);
            expect(actionCallsCase2).toBe(1);

            failFinalSave = false;
            const second = await EvaluateCanonMetricTriggersForGraph(
                {
                    GraphID: GRAPH_ID,
                    QueryExecutor: async () => ({ Success: true, Results: [{ churn_pct: 15 }] }),
                    NotificationSender: async () => {
                        notifCallsCase2 += 1;
                        return { success: true, deliveryChannels: { inApp: true, email: false, sms: false } };
                    },
                    ActionExecutor: async () => {
                        actionCallsCase2 += 1;
                        throw new Error('must not be called on retry');
                    },
                },
                saveFailHarness.sysUser,
                saveFailHarness.provider,
            );
            expect(second.BreachedCount).toBe(1);
            expect(notifCallsCase2).toBe(1);
            expect(actionCallsCase2).toBe(1);
            expect(second.Outcomes[0]?.ActionExecution?.ResultCode).toBe('ACTION_OUTCOME_UNKNOWN');
            expect(second.Outcomes[0]?.ActionExecution?.Message).toContain('outcome unknown');
        } finally {
            saveFailHarness.cleanup();
        }
    });
});

it('limits the metric trigger catalog action to entities readable by the configured runner', async () => {
    const runner = { ID: USER_RUN_AS_ID, IsActive: true } as UserInfo;
    const catalog = ['Visible', 'Restricted'].map(Name => {
        const entity = new EntityInfo({ ID: Name, Name, SchemaName: 'Example', Fields: [] });
        vi.spyOn(entity, 'GetUserPermisions').mockImplementation(user =>
            Object.assign(new EntityUserPermissionInfo(), { CanRead: user === runner && Name === 'Visible' }));
        return entity;
    });
    const entities = vi.spyOn(Metadata.prototype, 'Entities', 'get').mockReturnValue(catalog);
    try {
        const result = await new GetEntityListAction().Run({
            ContextUser: runner, Action: {} as RunActionParams['Action'], Params: [], Filters: [],
        });
        expect(GetEntityListAction.AuthorizesCaller).toBe(true);
        expect(result.Success).toBe(true);
        expect(result.Message).toContain('Visible');
        expect(result.Message).not.toContain('Restricted');
    } finally {
        entities.mockRestore();
    }
});
