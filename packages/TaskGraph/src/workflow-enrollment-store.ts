/**
 * @fileoverview Reads and writes for `MJ: Workflow Enrollments`, kept in one place so every caller
 * (enrollment worker, progress sync, goal exit, list watcher) filters the same way and never builds
 * a filter from an unvalidated identifier.
 *
 * @module @memberjunction/task-graph
 */
import { type IMetadataProvider, RunView, type UserInfo } from '@memberjunction/core';
import type { MJWorkflowEnrollmentEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, IsValidUUID, NormalizeUUID } from '@memberjunction/global';
import { SubjectIdentity } from './workflow-enrollment-policy';
import {
    ENROLLMENT_BASE_KEY_IDENTITY_KEY,
    ENROLLMENT_DELIVERY_IDENTITY_KEY,
    LIVE_ENROLLMENT_STATUSES,
    type PriorEnrollmentRow,
    type WorkflowEnrollmentConfiguration,
    type WorkflowEnrollmentStatus,
} from './workflow-enrollment-types';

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

/**
 * The `SubjectRecordID` predicate matching a set of subject keys on BOTH dialects.
 *
 * - **UUID-shaped keys** are matched CASE-INSENSITIVELY: `LOWER(SubjectRecordID) IN ('<lower uuid>', …)`.
 *   New rows store the canonical lower-case form, but a legacy writer may have stored any spelling
 *   (`AaAa…`); PostgreSQL compares text exactly, so a fixed set of spellings can never find those.
 *   On SQL Server's case-insensitive collation `LOWER` changes nothing.
 * - **Every other key** is matched EXACTLY (`SubjectRecordID IN ('Acct-ABC')`): a text key IS
 *   case-distinct on PostgreSQL, so folding it would merge two different subjects.
 *
 * Exported for tests.
 */
export function BuildSubjectRecordIDPredicate(recordIDs: ReadonlyArray<string>): string {
    const uuids = new Set<string>();
    const texts = new Set<string>();
    for (const id of recordIDs) {
        const canonical = SubjectIdentity(id);
        if (!canonical) continue;
        if (IsValidUUID(canonical)) uuids.add(NormalizeUUID(canonical));
        else texts.add(canonical);
    }
    const quoted = (values: Set<string>): string => Array.from(values).map((v) => `'${EscapeSQLString(v)}'`).join(',');
    const clauses: string[] = [];
    if (uuids.size > 0) clauses.push(uuids.size === 1 ? `LOWER(SubjectRecordID) = ${quoted(uuids)}` : `LOWER(SubjectRecordID) IN (${quoted(uuids)})`);
    if (texts.size > 0) clauses.push(texts.size === 1 ? `SubjectRecordID = ${quoted(texts)}` : `SubjectRecordID IN (${quoted(texts)})`);
    if (clauses.length === 0) return '1=0';
    return clauses.length === 1 ? clauses[0] : `(${clauses.join(' OR ')})`;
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
    const subjectPredicate = BuildSubjectRecordIDPredicate(recordIDs);
    const result = await RunView.FromMetadataProvider(provider).RunView<PriorEnrollmentRecord & Pick<MJWorkflowEnrollmentEntity, 'Configuration'>>(
        {
            EntityName: WORKFLOW_ENROLLMENTS_ENTITY,
            ExtraFilter:
                `AgentID='${RequireUUID(agentID, 'AgentID')}' AND SubjectEntityID='${RequireUUID(subjectEntityID, 'SubjectEntityID')}' ` +
                `AND ${subjectPredicate}`,
            Fields: ['ID', 'SubjectRecordID', 'Status', 'ReenrollmentKey', 'RootTaskID', 'EnrolledAt', 'CompletedAt', 'Configuration'],
            ResultType: 'simple',
            BypassCache: true,
        },
        contextUser,
    );
    if (!result.Success) throw new Error(`Loading prior enrollments failed: ${result.ErrorMessage}`);
    return (result.Results ?? []).map(({ Configuration, ...row }) => ({
        ...row,
        DeliveryIdentity: ReadDeliveryIdentity(Configuration),
        BaseKey: ReadBaseReenrollmentKey(Configuration),
    }));
}

function readCustomConfigurationString(configuration: string | null | undefined, key: string): string | null {
    if (!configuration?.trim()) return null;
    try {
        const parsed: unknown = JSON.parse(configuration);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !('Custom' in parsed)) return null;
        const custom = parsed.Custom;
        if (!custom || typeof custom !== 'object' || Array.isArray(custom) || !(key in custom)) return null;
        const value: unknown = Reflect.get(custom, key);
        return typeof value === 'string' && value.trim() ? value.trim() : null;
    } catch {
        return null;
    }
}

/** The delivery identity recorded in a stored `Configuration` JSON, or `null`. Never throws. */
export function ReadDeliveryIdentity(configuration: string | null | undefined): string | null {
    return readCustomConfigurationString(configuration, ENROLLMENT_DELIVERY_IDENTITY_KEY);
}

/** The caller's exact base re-enrollment key recorded in stored `Configuration` JSON, or `null`. Never throws. */
export function ReadBaseReenrollmentKey(configuration: string | null | undefined): string | null {
    return readCustomConfigurationString(configuration, ENROLLMENT_BASE_KEY_IDENTITY_KEY);
}

/**
 * The configuration persisted on an enrollment: the request's configuration with the delivery
 * identity and exact campaign base key recorded under `Custom`. Serialized.
 */
export function SerializeEnrollmentConfiguration(
    configuration: WorkflowEnrollmentConfiguration | null | undefined,
    deliveryIdentity: string,
    baseKey?: string,
): string {
    const base: WorkflowEnrollmentConfiguration = configuration ? { ...configuration } : {};
    base.Custom = {
        ...(configuration?.Custom ?? {}),
        [ENROLLMENT_DELIVERY_IDENTITY_KEY]: deliveryIdentity,
        ...(baseKey !== undefined ? { [ENROLLMENT_BASE_KEY_IDENTITY_KEY]: baseKey } : {}),
    };
    return JSON.stringify(base);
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
 * Loads one subject record's enrollments (any agent) in the given statuses. A UUID-shaped record key
 * is matched case-insensitively (see {@link BuildSubjectRecordIDPredicate}), so a legacy mixed-case
 * row is found on PostgreSQL too.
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
        `SubjectEntityID='${subjectEntityID}' AND ${BuildSubjectRecordIDPredicate([subjectRecordID])} AND Status IN (${statusList})`,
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
