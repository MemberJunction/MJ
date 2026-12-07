/**
 * @fileoverview Canon Metric Threshold Trigger evaluation service
 * (Wave 8 Slice 8.2 / Decisions A55, A56, A60, A61, S10, S13/S19).
 *
 * Evaluates active `MJ: Graph Metric Triggers` for a graph:
 * 1. Resolves the measuring query: explicit `trigger.QueryID` OR an approved `Measures` edge
 *    pointing to `trigger.GraphConceptID` (`SourceEntity = 'MJ: Queries'`, `Status = 'Approved'`).
 * 2. Executes the measuring query strictly as `trigger.RunAsUserID` (Decision S10 — never escalates
 *    to SystemUser for query execution!).
 * 3. Extracts numeric `trigger.ValueFieldName` from row 0 and compares via {@link EvaluateMetricThreshold}.
 * 4. Persists `MJ: Graph Metric Trigger Events` inside `ServerEngine` authority (`GRAPH_METRIC_TRIGGER_WRITE_EVENT_OPERATION`):
 *    - Threshold crossed -> raises ONE `Breached` (`Status = 'Open'`) event (suppressing repeats inside `CooldownMinutes`).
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
    WellKnownUserSource,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import {
    EvaluateMetricThreshold,
    GRAPH_METRIC_TRIGGER_EVENTS_ENTITY,
    GRAPH_METRIC_TRIGGER_WRITE_EVENT_OPERATION,
    GRAPH_METRIC_TRIGGERS_ENTITY,
    GraphEngine,
    MJGraphMetricTriggerEntity,
    MJGraphMetricTriggerEventEntity,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';

const GRAPH_EDGES_ENTITY = 'MJ: Graph Edges';
const QUERIES_ENTITY = 'MJ: Queries';

/** Optional caller-supplied query executor override for deterministic unit testing. */
export type MetricQueryExecutor = (params: {
    readonly QueryID: string;
    readonly Parameters: Record<string, unknown>;
    readonly RunAsUser: UserInfo;
    readonly Provider: IMetadataProvider;
}) => Promise<{ readonly Success: boolean; readonly Results?: readonly Record<string, unknown>[]; readonly ErrorMessage?: string }>;

/** Input for {@link EvaluateCanonMetricTriggersForGraph}. */
export interface EvaluateCanonMetricTriggersInput {
    readonly GraphID: string;
    readonly TriggerID?: string | null;
    readonly ScheduledJobRunID?: string | null;
    readonly QueryExecutor?: MetricQueryExecutor;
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

async function resolveMeasuringQueryId(
    trigger: MJGraphMetricTriggerEntity,
    sysUser: UserInfo,
    provider: IMetadataProvider,
): Promise<string | null> {
    if (trigger.QueryID && trigger.QueryID.trim().length > 0) {
        return trigger.QueryID.trim();
    }
    const measuresType = GraphEngine.Instance.EdgeTypes.find(
        (et) => et.Name.trim().toLowerCase() === 'measures',
    );
    const queriesEntity = provider.EntityByName(QUERIES_ENTITY);
    if (!measuresType || !queriesEntity) {
        return null;
    }
    const res = await RunView.FromMetadataProvider(provider).RunView<{ SourceRecordID: string }>(
        {
            EntityName: GRAPH_EDGES_ENTITY,
            ExtraFilter:
                `[GraphID] = '${EscapeSQLString(trigger.GraphID)}' ` +
                `AND [EdgeTypeID] = '${EscapeSQLString(measuresType.ID)}' ` +
                `AND [SourceEntityID] = '${EscapeSQLString(queriesEntity.ID)}' ` +
                `AND [TargetRecordID] = '${EscapeSQLString(trigger.GraphConceptID)}' ` +
                `AND [Status] = 'Approved'`,
            Fields: ['SourceRecordID'],
            OrderBy: 'Weight DESC, __mj_CreatedAt ASC',
            MaxRows: 1,
            ResultType: 'simple',
        },
        sysUser,
    );
    const first = res.Success && Array.isArray(res.Results) ? res.Results[0] : undefined;
    return first?.SourceRecordID ?? null;
}

async function resolveRunAsUser(runAsUserId: string, provider: IMetadataProvider): Promise<UserInfo | null> {
    const cached = UserCache.Users.find((u) => UUIDsEqual(u.ID, runAsUserId));
    if (cached) {
        // ADV-8: Refuse inactive RunAsUserID so disabled accounts cannot evaluate triggers.
        return cached.IsActive ? cached : null;
    }
    const sysUser = await WellKnownUserSource.Instance.GetSystemUser(provider);
    if (sysUser && UUIDsEqual(sysUser.ID, runAsUserId)) {
        return sysUser.IsActive ? sysUser : null;
    }
    return null;
}

async function defaultQueryExecutor(params: {
    readonly QueryID: string;
    readonly Parameters: Record<string, unknown>;
    readonly RunAsUser: UserInfo;
    readonly Provider: IMetadataProvider;
}): Promise<{ readonly Success: boolean; readonly Results?: readonly Record<string, unknown>[]; readonly ErrorMessage?: string }> {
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
    const cooldownMs = Math.max(0, trigger.CooldownMinutes) * 60_000;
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

/**
 * Evaluates all active `MJ: Graph Metric Triggers` (or a single `TriggerID`) in a Canon graph.
 * Caller must hold `Approve` (or Owner/System) on the graph to invoke sweeps.
 */
export async function EvaluateCanonMetricTriggersForGraph(
    input: EvaluateCanonMetricTriggersInput,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<EvaluateCanonMetricTriggersResult> {
    await GraphEngine.Instance.Config(false, contextUser, provider);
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
        },
        sysUser,
    );
    if (!triggersRes.Success) {
        // A failed read is not "no triggers": report it instead of a clean, empty sweep.
        throw new Error(`Could not load metric triggers for graph '${graph.ID}': ${triggersRes.ErrorMessage || 'unknown error'}`);
    }
    const triggers = Array.isArray(triggersRes.Results) ? triggersRes.Results : [];
    const executeQuery = input.QueryExecutor ?? defaultQueryExecutor;

    const outcomes: MetricTriggerEvaluationOutcome[] = [];
    let breachedCount = 0;
    let recoveredCount = 0;
    let errorCount = 0;

    const recordTriggerError = async (
        trigger: MJGraphMetricTriggerEntity,
        queryId: string | null,
        errMsg: string,
        details: Record<string, unknown>,
    ): Promise<void> => {
        // ADV-9: Rate-limit repeated Error events inside CooldownMinutes so misconfigured triggers do not flood events.
        if (await isEventTypeInsideCooldown(trigger, 'Error', sysUser, provider)) {
            outcomes.push({
                TriggerID: trigger.ID,
                TriggerName: trigger.Name,
                GraphConceptID: trigger.GraphConceptID,
                QueryID: queryId,
                MeasuredValue: null,
                Outcome: 'CooldownSuppressed',
                EventID: null,
                Message: `Error suppressed by ${trigger.CooldownMinutes}m cooldown window: ${errMsg}`,
            });
            return;
        }
        const eventId = await persistTriggerEvent(
            {
                Trigger: trigger,
                QueryID: queryId,
                ScheduledJobRunID: input.ScheduledJobRunID ?? null,
                EventType: 'Error',
                MeasuredValue: null,
                Status: 'Resolved',
                Details: details,
            },
            sysUser,
            provider,
        );
        errorCount += 1;
        outcomes.push({
            TriggerID: trigger.ID,
            TriggerName: trigger.Name,
            GraphConceptID: trigger.GraphConceptID,
            QueryID: queryId,
            MeasuredValue: null,
            Outcome: 'Error',
            EventID: eventId,
            Message: errMsg,
        });
    };

    for (const trigger of triggers) {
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

            const runAsUser = await resolveRunAsUser(trigger.RunAsUserID, provider);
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
                const cooldownMs = Math.max(0, trigger.CooldownMinutes) * 60_000;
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
                        },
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
                        },
                        ResolveOpenBreachEventIDs: openBreachIds,
                    },
                    sysUser,
                    provider,
                );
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
                QueryID: trigger.QueryID ?? null,
                MeasuredValue: null,
                Outcome: 'Error',
                EventID: null,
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
