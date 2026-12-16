/**
 * @fileoverview Reads and writes for `MJ: Workflow Enrollments`, kept in one place so every caller
 * (enrollment worker, progress sync, goal exit, list watcher) filters the same way and never builds
 * a filter from an unvalidated identifier.
 *
 * @module @memberjunction/task-graph
 */
import { type IMetadataProvider, RunView, type UserInfo } from '@memberjunction/core';
import type { MJWorkflowEnrollmentEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, IsValidUUID } from '@memberjunction/global';
import { SubjectRecordIDVariants } from './workflow-enrollment-policy';
import { LIVE_ENROLLMENT_STATUSES, type PriorEnrollmentRow, type WorkflowEnrollmentStatus } from './workflow-enrollment-types';

/** Entity name of the enrollment table. */
export const WORKFLOW_ENROLLMENTS_ENTITY = 'MJ: Workflow Enrollments';

/** A prior enrollment row as the worker's dedup check reads it. */
export type PriorEnrollmentRecord = PriorEnrollmentRow & Pick<MJWorkflowEnrollmentEntity, 'ID' | 'SubjectRecordID'>;

/** `'a','b'` — the live statuses as a SQL IN list. */
export function LiveStatusSQLList(): string {
    return LIVE_ENROLLMENT_STATUSES.map((s) => `'${s}'`).join(',');
}

/** Throws when `id` is not a UUID — the guard every filter built from an ID passes through. */
export function RequireUUID(id: string | null | undefined, label: string): string {
    if (!id || !IsValidUUID(id)) {
        throw new Error(`${label} '${id ?? ''}' is not a valid UUID.`);
    }
    return id;
}

/** `'a','b'` — every lookup spelling of the given subject keys (see `SubjectRecordIDVariants`), escaped. */
function subjectInList(recordIDs: ReadonlyArray<string>): string {
    const spellings = new Set<string>();
    for (const id of recordIDs) {
        for (const variant of SubjectRecordIDVariants(id)) spellings.add(variant);
    }
    return Array.from(spellings).map((id) => `'${EscapeSQLString(id)}'`).join(',');
}

/** Loads the prior enrollments for a set of subjects of one agent, in one query. */
export async function LoadPriorEnrollments(
    provider: IMetadataProvider,
    contextUser: UserInfo,
    agentID: string,
    subjectEntityID: string,
    recordIDs: ReadonlyArray<string>,
): Promise<PriorEnrollmentRecord[]> {
    if (recordIDs.length === 0) return [];
    const inList = subjectInList(recordIDs);
    const result = await RunView.FromMetadataProvider(provider).RunView<PriorEnrollmentRecord>(
        {
            EntityName: WORKFLOW_ENROLLMENTS_ENTITY,
            ExtraFilter:
                `AgentID='${RequireUUID(agentID, 'AgentID')}' AND SubjectEntityID='${RequireUUID(subjectEntityID, 'SubjectEntityID')}' ` +
                `AND SubjectRecordID IN (${inList})`,
            Fields: ['ID', 'SubjectRecordID', 'Status', 'ReenrollmentKey', 'RootTaskID', 'EnrolledAt', 'CompletedAt'],
            ResultType: 'simple',
            BypassCache: true,
        },
        contextUser,
    );
    if (!result.Success) throw new Error(`Loading prior enrollments failed: ${result.ErrorMessage}`);
    return result.Results ?? [];
}

/** Loads the live (Active / Waiting) enrollments whose root graph is `rootTaskID`. */
export async function LoadLiveEnrollmentsByRoot(
    provider: IMetadataProvider,
    contextUser: UserInfo,
    rootTaskID: string,
): Promise<MJWorkflowEnrollmentEntity[]> {
    if (!IsValidUUID(rootTaskID)) return [];
    return loadEnrollments(provider, contextUser, `RootTaskID='${rootTaskID}' AND Status IN (${LiveStatusSQLList()})`);
}

/** Loads the live enrollments of one subject record (any agent) — the goal-exit candidate set. */
export async function LoadLiveEnrollmentsForSubject(
    provider: IMetadataProvider,
    contextUser: UserInfo,
    subjectEntityID: string,
    subjectRecordID: string,
): Promise<MJWorkflowEnrollmentEntity[]> {
    return LoadEnrollmentsForSubject(provider, contextUser, subjectEntityID, subjectRecordID, LIVE_ENROLLMENT_STATUSES);
}

/**
 * Loads one subject record's enrollments (any agent) in the given statuses. The record key is matched
 * in every spelling (canonical + upper-case UUID), so a PostgreSQL case-sensitive comparison finds it.
 */
export async function LoadEnrollmentsForSubject(
    provider: IMetadataProvider,
    contextUser: UserInfo,
    subjectEntityID: string,
    subjectRecordID: string,
    statuses: ReadonlyArray<WorkflowEnrollmentStatus>,
): Promise<MJWorkflowEnrollmentEntity[]> {
    if (!IsValidUUID(subjectEntityID) || !subjectRecordID?.trim() || statuses.length === 0) return [];
    const statusList = statuses.map((s) => `'${EscapeSQLString(s)}'`).join(',');
    return loadEnrollments(
        provider,
        contextUser,
        `SubjectEntityID='${subjectEntityID}' AND SubjectRecordID IN (${subjectInList([subjectRecordID])}) AND Status IN (${statusList})`,
    );
}

/**
 * Re-reads ONE enrollment fresh from the database (cache bypassed) — the read every guarded writer
 * performs under the enrollment lock before deciding anything. `null` when it no longer exists.
 */
export async function ReloadEnrollment(
    provider: IMetadataProvider,
    contextUser: UserInfo,
    enrollmentID: string,
): Promise<MJWorkflowEnrollmentEntity | null> {
    const rows = await loadEnrollments(provider, contextUser, `ID='${RequireUUID(enrollmentID, 'EnrollmentID')}'`);
    return rows[0] ?? null;
}

async function loadEnrollments(provider: IMetadataProvider, contextUser: UserInfo, filter: string): Promise<MJWorkflowEnrollmentEntity[]> {
    const result = await RunView.FromMetadataProvider(provider).RunView<MJWorkflowEnrollmentEntity>(
        { EntityName: WORKFLOW_ENROLLMENTS_ENTITY, ExtraFilter: filter, ResultType: 'entity_object', BypassCache: true },
        contextUser,
    );
    if (!result.Success) throw new Error(`Loading workflow enrollments failed: ${result.ErrorMessage}`);
    return result.Results ?? [];
}

/** Saves an enrollment, returning the failure message instead of throwing. */
export async function SaveEnrollment(enrollment: MJWorkflowEnrollmentEntity): Promise<{ Success: boolean; ErrorMessage?: string }> {
    try {
        if (await enrollment.Save()) return { Success: true };
        return { Success: false, ErrorMessage: enrollment.LatestResult?.CompleteMessage ?? 'Save returned false.' };
    } catch (e) {
        return { Success: false, ErrorMessage: e instanceof Error ? e.message : String(e) };
    }
}
