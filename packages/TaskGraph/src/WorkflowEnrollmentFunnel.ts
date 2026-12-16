/**
 * @fileoverview Step funnel counts for one Flow agent's enrollments.
 *
 * **One aggregate statement, not a row scan.** On a SQL provider the funnel is a single
 * `GROUP BY CurrentStepID, CurrentStepName, Status` over the entity's base view filtered by
 * `AgentID` — the exact shape `IX_WorkflowEnrollment_Agent_Funnel (AgentID, Status, CurrentStepID)
 * INCLUDE (CurrentStepName, EnrolledAt)` covers — so the application receives one row per
 * (step, status) pair no matter how many contacts are enrolled. The caller's read permission is
 * checked and their row-level-security clause is appended, so the aggregate never counts rows the
 * caller could not read through `RunView`.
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

    if (provider instanceof DatabaseProviderBase) {
        try {
            const rows = await groupBySQL(provider, entity, agentID, contextUser);
            return BuildFunnelCounts(agentID, 'GroupBy', rows);
        } catch (e) {
            LogError(`[WorkflowEnrollmentFunnel] GROUP BY path failed, using the view fallback: ${e instanceof Error ? e.message : String(e)}`);
        }
    }
    return BuildFunnelCounts(agentID, 'ViewFallback', await groupByView(provider, agentID, contextUser));
}

async function groupBySQL(db: DatabaseProviderBase, entity: EntityInfo, agentID: string, user: UserInfo): Promise<FunnelGroupRow[]> {
    const q = (name: string): string => db.QuoteIdentifier(name);
    const rls = entity.GetUserRowLevelSecurityWhereClause(user, EntityPermissionType.Read, 'AND', db.PlatformKey);
    const sql =
        `SELECT ${q('CurrentStepID')}, ${q('CurrentStepName')}, ${q('Status')}, COUNT(*) AS ${q('EnrollmentCount')} ` +
        `FROM ${db.QuoteSchemaAndView(entity.SchemaName, entity.BaseView)} ` +
        `WHERE ${q('AgentID')} = ${db.BuildParameterPlaceholder(0)}${rls ? ` ${rls}` : ''} ` +
        `GROUP BY ${q('CurrentStepID')}, ${q('CurrentStepName')}, ${q('Status')}`;
    const rows = await db.ExecuteSQL<FunnelGroupRow>(sql, [agentID], { description: 'Workflow enrollment step funnel' }, user);
    return (rows ?? []).map((r) => ({ ...r, EnrollmentCount: Number(r.EnrollmentCount) || 0 }));
}

async function groupByView(provider: IMetadataProvider, agentID: string, user: UserInfo): Promise<FunnelGroupRow[]> {
    const result = await RunView.FromMetadataProvider(provider).RunView<Pick<MJWorkflowEnrollmentEntity, 'CurrentStepID' | 'CurrentStepName' | 'Status'>>(
        {
            EntityName: WORKFLOW_ENROLLMENTS_ENTITY,
            ExtraFilter: `AgentID='${agentID}'`,
            Fields: ['CurrentStepID', 'CurrentStepName', 'Status'],
            ResultType: 'simple',
            BypassCache: true,
        },
        user,
    );
    if (!result.Success) throw new Error(`Funnel fallback query failed: ${result.ErrorMessage}`);
    return (result.Results ?? []).map((r) => ({ ...r, EnrollmentCount: 1 }));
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
 * Folds grouped rows into per-step buckets plus totals. Steps are keyed through a `UUIDMap` (so an
 * upper-case SQL Server ID and a lower-case PostgreSQL ID land in one bucket); enrollments not yet
 * on a step share the `null` bucket. Exported for unit tests.
 */
export function BuildFunnelCounts(agentID: string, strategy: WorkflowStepFunnelCounts['Strategy'], rows: ReadonlyArray<FunnelGroupRow>): WorkflowStepFunnelCounts {
    const byStep = new UUIDMap<WorkflowStepFunnelBucket>();
    const ordered: WorkflowStepFunnelBucket[] = [];
    let unassigned: WorkflowStepFunnelBucket | null = null;
    const totals = emptyTotals();
    for (const row of rows) {
        let bucket = row.CurrentStepID ? byStep.Get(row.CurrentStepID) : (unassigned ?? undefined);
        if (!bucket) {
            bucket = { CurrentStepID: row.CurrentStepID ?? null, CurrentStepName: row.CurrentStepName ?? null, ...emptyTotals() };
            if (row.CurrentStepID) byStep.Set(row.CurrentStepID, bucket);
            else unassigned = bucket;
            ordered.push(bucket);
        }
        if (!bucket.CurrentStepName && row.CurrentStepName) bucket.CurrentStepName = row.CurrentStepName;
        addToBucket(bucket, row.Status, row.EnrollmentCount);
        addToBucket(totals, row.Status, row.EnrollmentCount);
    }
    return { AgentID: agentID, Strategy: strategy, Steps: ordered, Totals: totals };
}
