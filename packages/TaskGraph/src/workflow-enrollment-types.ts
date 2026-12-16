/**
 * @fileoverview Contracts for Flow-agent workflow enrollment (`MJ: Workflow Enrollments`).
 *
 * Every value-list type here is DERIVED from the generated entity, so a CHECK-constraint change
 * that CodeGen widens flows straight through to these contracts instead of silently drifting.
 *
 * @module @memberjunction/task-graph
 */
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type {
    MJEngagementEventEntity,
    MJWorkflowEnrollmentEntity,
    MJWorkflowEnrollmentEntity_IWorkflowEnrollmentConfiguration,
} from '@memberjunction/core-entities';

/** WorkQueue topic (and handler key) for chunked enrollment work. */
export const WORKFLOW_ENROLL_TOPIC = 'workflow.enroll';

/** `MJ: Workflow Enrollments.Status`, derived from the generated entity. */
export type WorkflowEnrollmentStatus = MJWorkflowEnrollmentEntity['Status'];

/** `MJ: Workflow Enrollments.EnrollmentSource`, derived from the generated entity. */
export type WorkflowEnrollmentSource = MJWorkflowEnrollmentEntity['EnrollmentSource'];

/** Typed `MJ: Workflow Enrollments.Configuration` JSON. */
export type WorkflowEnrollmentConfiguration = MJWorkflowEnrollmentEntity_IWorkflowEnrollmentConfiguration;

/** Re-enrollment policy, derived from the configuration JSONType. */
export type WorkflowReenrollmentPolicy = NonNullable<WorkflowEnrollmentConfiguration['ReenrollmentPolicy']>;

/** One goal-exit rule, derived from the configuration JSONType. */
export type WorkflowGoalExitRule = NonNullable<WorkflowEnrollmentConfiguration['GoalExitRules']>[number];

/** Statuses in which an enrollment is still live (its graph can still move). */
export const LIVE_ENROLLMENT_STATUSES: ReadonlyArray<WorkflowEnrollmentStatus> = ['Active', 'Waiting'];

/** One subject to enroll. */
export interface WorkflowEnrollmentSubject {
    /** Primary key of the subject record inside `SubjectEntityID`. */
    RecordID: string;
    /** Optional per-subject base re-enrollment key; defaults to the request's base key. */
    ReenrollmentKey?: string;
    /** Optional per-subject inputs merged over the request's `ContextInputs`. */
    ContextInputs?: Record<string, unknown>;
}

/** Request accepted by `WorkflowEnrollmentService.EnrollAudience`. */
export interface EnrollAudienceRequest {
    /** The Flow AI Agent the audience is enrolled into. */
    AgentID: string;
    /** Entity every subject record belongs to. */
    SubjectEntityID: string;
    /** Subjects to enroll (duplicates inside one request are collapsed). */
    Subjects: WorkflowEnrollmentSubject[];
    /** Where the enrollment came from. Defaults to `'API'`. */
    EnrollmentSource?: WorkflowEnrollmentSource;
    /** Source list when `EnrollmentSource === 'List'`. */
    SourceListID?: string | null;
    /** Enrollment configuration (re-enrollment policy, goal exits, inputs) copied onto every row. */
    Configuration?: WorkflowEnrollmentConfiguration | null;
    /** Base re-enrollment key. Defaults to {@link DEFAULT_REENROLLMENT_BASE_KEY}. */
    ReenrollmentKey?: string;
    /** Subjects per `workflow.enroll` message. Defaults to {@link DEFAULT_ENROLLMENT_CHUNK_SIZE}. */
    ChunkSize?: number;
    /** Caller-supplied batch identifier (idempotent re-publish); a UUID is generated otherwise. */
    BatchID?: string;
    ContextUser: UserInfo;
    Provider?: IMetadataProvider;
}

/** Outcome of `WorkflowEnrollmentService.EnrollAudience`. */
export interface EnrollAudienceResult {
    Success: boolean;
    /** Correlates every chunk (and every resulting enrollment's worker log) of this request. */
    BatchID: string;
    /** Distinct subjects handed to the queue. Dedup against existing rows happens in the worker. */
    QueuedCount: number;
    /** Number of `workflow.enroll` messages published. */
    ChunkCount: number;
    /** Subjects dropped because they repeated another subject in the same request. */
    DuplicateInRequestCount: number;
    /** WorkQueue item identifiers, one per chunk. */
    WorkItemIDs: string[];
    ErrorMessage?: string;
}

/** WorkQueue payload of one `workflow.enroll` chunk. */
export interface WorkflowEnrollChunkPayload {
    Kind: 'Workflow.EnrollChunk';
    BatchID: string;
    ChunkIndex: number;
    ChunkCount: number;
    AgentID: string;
    SubjectEntityID: string;
    EnrollmentSource: WorkflowEnrollmentSource;
    SourceListID: string | null;
    BaseReenrollmentKey: string;
    Configuration: WorkflowEnrollmentConfiguration | null;
    Subjects: WorkflowEnrollmentSubject[];
    RequestedByUserID: string;
    PublishedAt: string;
}

/** Why one subject in a chunk did not produce a new enrollment. */
export type WorkflowEnrollmentSkipReason = 'DuplicateKey' | 'AlreadyActive' | 'CooldownActive' | 'ConcurrentInsert';

/** Outcome of processing one `workflow.enroll` chunk. */
export interface WorkflowEnrollChunkResult {
    /** New enrollment IDs created by this chunk. */
    EnrolledIDs: string[];
    /** Subjects skipped by re-enrollment policy, with the reason. */
    Skipped: Array<{ RecordID: string; Reason: WorkflowEnrollmentSkipReason }>;
    /** Subjects whose enrollment row or graph could not be created. */
    Failed: Array<{ RecordID: string; ErrorMessage: string }>;
    /** Enrollments whose root graph was started and linked. */
    StartedGraphCount: number;
}

/** The fields re-enrollment evaluation reads from prior rows. */
export type PriorEnrollmentRow = Pick<MJWorkflowEnrollmentEntity, 'Status' | 'ReenrollmentKey' | 'EnrolledAt' | 'CompletedAt'>;

/** Verdict of re-enrollment evaluation for one subject. */
export type ReenrollmentDecision =
    | { Outcome: 'Enroll'; ReenrollmentKey: string }
    | { Outcome: 'Skip'; Reason: WorkflowEnrollmentSkipReason };

/** Starts the root task graph for a freshly created enrollment. */
export interface WorkflowEnrollmentGraphStartRequest {
    Enrollment: MJWorkflowEnrollmentEntity;
    ContextInputs: Record<string, unknown>;
    Provider: IMetadataProvider;
    ContextUser: UserInfo;
}

/** Outcome of starting an enrollment's root graph. */
export interface WorkflowEnrollmentGraphStartResult {
    Success: boolean;
    RootTaskID?: string;
    ErrorMessage?: string;
}

/** Host- or test-supplied seam that turns an enrollment into a running task graph. */
export interface WorkflowEnrollmentGraphStarter {
    StartEnrollmentGraph(request: WorkflowEnrollmentGraphStartRequest): Promise<WorkflowEnrollmentGraphStartResult>;
}

/** Cancels the pending/waiting work of an enrollment's root graph (goal exit). */
export interface WorkflowEnrollmentGraphCanceller {
    CancelEnrollmentGraph(rootTaskID: string, provider: IMetadataProvider, contextUser: UserInfo): Promise<{ Success: boolean; ErrorMessage?: string }>;
}

/** The EngagementEvent fields the goal-exit hook reads. */
export type GoalExitEngagementEvent = Pick<
    MJEngagementEventEntity,
    'ID' | 'EventType' | 'PrincipalEntityID' | 'PrincipalRecordID' | 'SourceEntityID' | 'SourceRecordID' | 'VisitorID' | 'IsMachineEvent'
>;

/** Outcome of the goal-exit hook for one engagement event. */
export interface GoalExitResult {
    /** Enrollments transitioned to `'Exited Goal'`. */
    ExitedEnrollmentIDs: string[];
    /** Root graphs whose pending/waiting tasks were cancelled. */
    CancelledRootTaskIDs: string[];
    /** Why the event was not evaluated at all (no principal, machine traffic, tracking denied). */
    SkippedReason?: 'NoPrincipal' | 'MachineEvent' | 'TrackingDenied';
    /** Per-enrollment failures (exit is best-effort per enrollment, never all-or-nothing). */
    Failures: Array<{ EnrollmentID: string; ErrorMessage: string }>;
}

/** Per-step funnel counts. */
export interface WorkflowStepFunnelBucket {
    /** `MJ: AI Agent Steps.ID`, or `null` for enrollments not yet on a step. */
    CurrentStepID: string | null;
    CurrentStepName: string | null;
    ActiveCount: number;
    WaitingCount: number;
    CompletedCount: number;
    ExitedGoalCount: number;
    ExitedSuppressedCount: number;
    FailedCount: number;
    CancelledCount: number;
    TotalCount: number;
}

/** Result of `GetStepFunnelCounts`. */
export interface WorkflowStepFunnelCounts {
    AgentID: string;
    /** `'GroupBy'` when one aggregate statement answered; `'ViewFallback'` when grouped in memory. */
    Strategy: 'GroupBy' | 'ViewFallback';
    Steps: WorkflowStepFunnelBucket[];
    Totals: Omit<WorkflowStepFunnelBucket, 'CurrentStepID' | 'CurrentStepName'>;
}

/** Re-enrollment base key used when the caller supplies none. */
export const DEFAULT_REENROLLMENT_BASE_KEY = 'default';

/**
 * Subjects per `workflow.enroll` message when the caller supplies no `ChunkSize`. Sized so one chunk's
 * payload (500 record keys + per-subject inputs) stays well under the 256 KB topic `MaxPayloadBytes`
 * and one worker delivery finishes inside the subscription's 120 s lease.
 */
export const DEFAULT_ENROLLMENT_CHUNK_SIZE = 500;

/** `ReenrollmentKey` column width (NVARCHAR(200)) — keys are validated against it before any write. */
export const MAX_REENROLLMENT_KEY_LENGTH = 200;
