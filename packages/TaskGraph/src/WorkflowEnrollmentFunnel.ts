/**
 * @fileoverview Step funnel counts for one Flow agent's enrollments.
 *
 * **One aggregate statement, not a row scan.** On a SQL provider the funnel is a single
 * `GROUP BY CurrentStepID, CurrentStepName, Status` over the entity's base view filtered by
 * `AgentID` — the exact shape `IX_WorkflowEnrollment_Agent_Funnel (AgentID, Status, CurrentStepID)
 * INCLUDE (CurrentStepName, EnrolledAt)` covers — so the application receives one row per
 * (step, status) pair no matter how many contacts are enrolled.
 *
 * **Governed exactly like a `RunView` read.** The caller's entity read permission is checked; the
 * EFFECTIVE row filter (`GetEffectiveRowFilterWhereClause` — role RLS AND the API-key row filters
 * carried on the session, the same clause every provider read applies) is appended; and field-level
 * read permission is honoured: `AgentID` and `Status` must be readable (the funnel is meaningless
 * otherwise and is refused), while an unreadable `CurrentStepID` / `CurrentStepName` is simply not
 * grouped on. With the step ID hidden, buckets are keyed by the readable step NAME (steps `A` and `B`
 * stay separate); only rows with neither an ID nor a name share the unassigned bucket.
 *
 * A provider that cannot run SQL (a client-side GraphQL provider) falls back to a narrow
 * `RunView` projection grouped in memory; the result shape is identical and `Strategy` says which
 * path answered.
 *
 * @module @memberjunction/task-graph
 */
import {
    DatabaseProviderBase,
    EntityPermissionType,
    type EntityInfo,
    type IMetadataProvider,
    LogError,
    RunView,
    type UserInfo,
} from '@memberjunction/core';
import type { MJWorkflowEnrollmentEntity } from '@memberjunction/core-entities';
import { UUIDMap } from '@memberjunction/global';
import { RequireUUID, WORKFLOW_ENROLLMENTS_ENTITY } from './workflow-enrollment-store';
import type {
    WorkflowEnrollmentStatus,
    WorkflowStepFunnelBucket,
    WorkflowStepFunnelCounts,
} from './workflow-enrollment-types';

/** One grouped row as either path produces it. */
interface FunnelGroupRow {
    CurrentStepID: string | null;
    CurrentStepName: string | null;
    Status: WorkflowEnrollmentStatus;
    EnrollmentCount: number;
}

type FunnelTotals = WorkflowStepFunnelCounts['Totals'];

/** Computes per-step and overall funnel counts for `agentID`. */
export async function GetStepFunnelCounts(agentID: string, provider: IMetadataProvider, contextUser: UserInfo): Promise<WorkflowStepFunnelCounts> {
    RequireUUID(agentID, 'AgentID');
    const entity = provider.EntityByName(WORKFLOW_ENROLLMENTS_ENTITY);
    if (!entity) throw new Error(`Entity '${WORKFLOW_ENROLLMENTS_ENTITY}' is not in metadata.`);
    if (!entity.GetUserPermisions(contextUser).CanRead) {
        throw new Error(`User ${contextUser.Email} cannot read ${WORKFLOW_ENROLLMENTS_ENTITY}.`);
    }

    const access = ResolveFunnelFieldAccess(entity, contextUser);

    if (provider instanceof DatabaseProviderBase) {
        try {
            const rows = await groupBySQL(provider, entity, agentID, contextUser, access);
            return BuildFunnelCounts(agentID, 'GroupBy', rows);
        } catch (e) {
            LogError(`[WorkflowEnrollmentFunnel] GROUP BY path failed, using the view fallback: ${e instanceof Error ? e.message : String(e)}`);
        }
    }
    return BuildFunnelCounts(agentID, 'ViewFallback', await groupByView(provider, agentID, contextUser, access));
}

/** Which grouping columns the caller may read (field-level security). */
export interface FunnelFieldAccess {
    StepID: boolean;
    StepName: boolean;
}

/**
 * Field-level read access for the funnel's columns. Throws when `AgentID` or `Status` is unreadable —
 * counting rows by a status the caller may not see would disclose it. Exported for tests.
 */
export function ResolveFunnelFieldAccess(entity: Pick<EntityInfo, 'GetEffectiveDeniedReadFields'>, user: UserInfo): FunnelFieldAccess {
    const denied = entity.GetEffectiveDeniedReadFields(user);
    for (const required of ['agentid', 'status']) {
        if (denied.has(required)) {
            throw new Error(`User ${user.Email ?? user.ID} cannot read ${WORKFLOW_ENROLLMENTS_ENTITY}.${required === 'agentid' ? 'AgentID' : 'Status'}; the step funnel is unavailable.`);
        }
    }
    return { StepID: !denied.has('currentstepid'), StepName: !denied.has('currentstepname') };
}

/** The grouping columns a caller may read, in SELECT / GROUP BY order. */
function groupColumns(access: FunnelFieldAccess): Array<'CurrentStepID' | 'CurrentStepName' | 'Status'> {
    return [...(access.StepID ? ['CurrentStepID' as const] : []), ...(access.StepName ? ['CurrentStepName' as const] : []), 'Status'];
}

/**
 * The single aggregate statement, with the caller's EFFECTIVE row filter (role RLS + API-key filters)
 * appended. Exported for tests.
 */
export function BuildFunnelGroupBySQL(db: DatabaseProviderBase, entity: EntityInfo, user: UserInfo, access: FunnelFieldAccess): string {
    const q = (name: string): string => db.QuoteIdentifier(name);
    const rowFilter = entity.GetEffectiveRowFilterWhereClause(user, EntityPermissionType.Read, '', undefined, db.PlatformKey);
    const columns = groupColumns(access).map(q).join(', ');
    return (
        `SELECT ${columns}, COUNT(*) AS ${q('EnrollmentCount')} ` +
        `FROM ${db.QuoteSchemaAndView(entity.SchemaName, entity.BaseView)} ` +
        `WHERE ${q('AgentID')} = ${db.BuildParameterPlaceholder(0)}${rowFilter ? ` AND (${rowFilter})` : ''} ` +
        `GROUP BY ${columns}`
    );
}

async function groupBySQL(db: DatabaseProviderBase, entity: EntityInfo, agentID: string, user: UserInfo, access: FunnelFieldAccess): Promise<FunnelGroupRow[]> {
    const sql = BuildFunnelGroupBySQL(db, entity, user, access);
    const rows = await db.ExecuteSQL<Partial<FunnelGroupRow>>(sql, [agentID], { description: 'Workflow enrollment step funnel' }, user);
    return (rows ?? []).map((r) => normalizeRow(r, Number(r.EnrollmentCount) || 0, access));
}

async function groupByView(provider: IMetadataProvider, agentID: string, user: UserInfo, access: FunnelFieldAccess): Promise<FunnelGroupRow[]> {
    const result = await RunView.FromMetadataProvider(provider).RunView<Partial<Pick<MJWorkflowEnrollmentEntity, 'CurrentStepID' | 'CurrentStepName' | 'Status'>>>(
        {
            EntityName: WORKFLOW_ENROLLMENTS_ENTITY,
            ExtraFilter: `AgentID='${agentID}'`,
            Fields: groupColumns(access),
            ResultType: 'simple',
            BypassCache: true,
        },
        user,
    );
    if (!result.Success) throw new Error(`Funnel fallback query failed: ${result.ErrorMessage}`);
    return (result.Results ?? []).map((r) => normalizeRow(r, 1, access));
}

function normalizeRow(
    row: Partial<Pick<FunnelGroupRow, 'CurrentStepID' | 'CurrentStepName' | 'Status'>>,
    count: number,
    access: FunnelFieldAccess,
): FunnelGroupRow {
    return {
        CurrentStepID: access.StepID ? (row.CurrentStepID ?? null) : null,
        CurrentStepName: access.StepName ? (row.CurrentStepName ?? null) : null,
        Status: row.Status ?? 'Active',
        EnrollmentCount: count,
    };
}

function emptyTotals(): FunnelTotals {
    return {
        ActiveCount: 0,
        WaitingCount: 0,
        CompletedCount: 0,
        ExitedGoalCount: 0,
        ExitedSuppressedCount: 0,
        FailedCount: 0,
        CancelledCount: 0,
        TotalCount: 0,
    };
}

/** Adds `count` enrollments of `status` to a bucket. Unknown statuses still count toward the total. */
function addToBucket(bucket: FunnelTotals, status: WorkflowEnrollmentStatus, count: number): void {
    bucket.TotalCount += count;
    switch (status) {
        case 'Active': bucket.ActiveCount += count; break;
        case 'Waiting': bucket.WaitingCount += count; break;
        case 'Completed': bucket.CompletedCount += count; break;
        case 'Exited Goal': bucket.ExitedGoalCount += count; break;
        case 'Exited Suppressed': bucket.ExitedSuppressedCount += count; break;
        case 'Failed': bucket.FailedCount += count; break;
        case 'Cancelled': bucket.CancelledCount += count; break;
        default: break;
    }
}

/**
 * Folds grouped rows into per-step buckets plus totals. A row is bucketed by, in order:
 *
 * 1. its `CurrentStepID`, through a `UUIDMap` (an upper-case SQL Server ID and a lower-case
 *    PostgreSQL ID land in one bucket);
 * 2. otherwise its `CurrentStepName` — the ID can be null because field-level security hid it, and
 *    then two different steps must NOT be merged into one bucket;
 * 3. otherwise the single unassigned (`null`, `null`) bucket — enrollments not yet on a step.
 *
 * Exported for unit tests.
 */
export function BuildFunnelCounts(agentID: string, strategy: WorkflowStepFunnelCounts['Strategy'], rows: ReadonlyArray<FunnelGroupRow>): WorkflowStepFunnelCounts {
    const byStep = new UUIDMap<WorkflowStepFunnelBucket>();
    const byName = new Map<string, WorkflowStepFunnelBucket>();
    const ordered: WorkflowStepFunnelBucket[] = [];
    let unassigned: WorkflowStepFunnelBucket | null = null;
    const totals = emptyTotals();
    for (const row of rows) {
        const stepID = row.CurrentStepID || null;
        const stepName = row.CurrentStepName || null;
        let bucket = stepID ? byStep.Get(stepID) : stepName !== null ? byName.get(stepName) : (unassigned ?? undefined);
        if (!bucket) {
            bucket = { CurrentStepID: stepID, CurrentStepName: stepName, ...emptyTotals() };
            if (stepID) byStep.Set(stepID, bucket);
            else if (stepName !== null) byName.set(stepName, bucket);
            else unassigned = bucket;
            ordered.push(bucket);
        }
        if (!bucket.CurrentStepName && row.CurrentStepName) bucket.CurrentStepName = row.CurrentStepName;
        addToBucket(bucket, row.Status, row.EnrollmentCount);
        addToBucket(totals, row.Status, row.EnrollmentCount);
    }
    return { AgentID: agentID, Strategy: strategy, Steps: ordered, Totals: totals };
}
