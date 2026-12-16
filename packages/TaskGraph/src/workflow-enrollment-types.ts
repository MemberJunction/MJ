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
import type { WorkflowEnrollmentRequesterScope } from './workflow-enrollment-scope';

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
    /**
     * Optional stable identity (UUID) of the event that produced this enrollment request — for a list
     * watcher, the `MJ: List Details` row. Under `Multiple` the per-run key derives from it instead of
     * the batch, so replaying the same membership event (an old watermark, a re-published page) maps
     * onto the SAME run key and is absorbed as a duplicate rather than starting another journey.
     */
    EnrollmentEventID?: string;
    /**
     * Optional stable DELIVERY identity (UUID) of this subject's activation — the durable idempotency
     * token recorded on the enrollment (see {@link ENROLLMENT_DELIVERY_IDENTITY_KEY}). Absent, the
     * chunk's `BatchID` is used. A list watcher derives it from the campaign plus the membership row's
     * ID and `__mj_UpdatedAt`, so the SAME membership version keeps the same identity however the page
     * around it is composed: a full rescan skips an unchanged member as a `DuplicateDelivery` even
     * under `Cooldown` after the window expired, while a re-activated (re-updated) member gets a fresh
     * identity and is evaluated normally.
     */
    DeliveryID?: string;
    /**
     * Optional ISO timestamp of the source event (`__mj_UpdatedAt` on a list row). Used for cooldown
     * eligibility and key derivation so idle late-commit rescans preserve the original activation time
     * instead of becoming eligible later without a fresh list change.
     */
    EventAt?: string;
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
    /**
     * Upper bound on one chunk's serialized payload, in UTF-8 bytes. Chunks are cut by subject count
     * AND by size, so large per-subject inputs never produce a message the topic refuses. Defaults to
     * {@link DEFAULT_ENROLLMENT_MAX_PAYLOAD_BYTES} minus {@link ENROLLMENT_ENVELOPE_RESERVE_BYTES}.
     */
    MaxChunkPayloadBytes?: number;
    /** Caller-supplied batch identifier (idempotent re-publish); a UUID is generated otherwise. */
    BatchID?: string;
    ContextUser: UserInfo;
    Provider?: IMetadataProvider;
}

/** Outcome of `WorkflowEnrollmentService.EnrollAudience`. */
export interface EnrollAudienceResult {
    /** `true` only when EVERY chunk was accepted (or already queued) by the WorkQueue. */
    Success: boolean;
    /** Correlates every chunk (and every resulting enrollment's worker log) of this request. */
    BatchID: string;
    /**
     * Distinct subjects actually enqueued — only chunks the WorkQueue `Accepted` (or reported as a
     * `Duplicate` of an earlier identical publish). Rejected chunks are never counted. Dedup against
     * existing rows happens in the worker.
     */
    QueuedCount: number;
    /** Number of `workflow.enroll` messages the request was split into. */
    ChunkCount: number;
    /** Subjects dropped because they repeated another subject in the same request. */
    DuplicateInRequestCount: number;
    /** Subjects in chunks the WorkQueue rejected (after retrying retryable rejections). */
    RejectedCount: number;
    /** One entry per rejected chunk. */
    RejectedChunks: EnrollAudienceRejectedChunk[];
    /** WorkQueue item identifiers of the enqueued chunks. */
    WorkItemIDs: string[];
    ErrorMessage?: string;
}

/** A chunk the WorkQueue refused. */
export interface EnrollAudienceRejectedChunk {
    ChunkIndex: number;
    SubjectCount: number;
    ErrorCode: string;
    ErrorMessage: string;
    Retryable: boolean;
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
    /**
     * The originating request's carried restrictions (API-key row filters / acting context), re-stamped
     * on the requester in the worker. `null` / absent = the request had none. See `workflow-enrollment-scope`.
     */
    RequesterScope?: WorkflowEnrollmentRequesterScope | null;
    PublishedAt: string;
}

/** Why one subject in a chunk did not produce a new enrollment. */
export type WorkflowEnrollmentSkipReason = 'DuplicateKey' | 'DuplicateDelivery' | 'AlreadyActive' | 'CooldownActive' | 'ConcurrentInsert';

/** Outcome of processing one `workflow.enroll` chunk. */
export interface WorkflowEnrollChunkResult {
    /** New enrollment IDs created by this chunk. */
    EnrolledIDs: string[];
    /** Subjects skipped by re-enrollment policy, with the reason. */
    Skipped: Array<{ RecordID: string; Reason: WorkflowEnrollmentSkipReason }>;
    /**
     * Subjects whose enrollment row or graph could not be created. `Retryable` separates transient
     * infrastructure failures (redelivery can succeed) from permanent ones (a malformed subject, an
     * inactive or non-Flow agent, a requester without permission) that the worker dead-letters.
     */
    Failed: WorkflowEnrollmentSubjectFailure[];
    /** Enrollments whose root graph was started and linked by this delivery. */
    StartedGraphCount: number;
    /**
     * Existing enrollments this delivery RESUMED: rows a previous delivery inserted but never linked
     * to a graph (its graph start failed, or its worker died mid-start). Also listed in `EnrolledIDs`.
     */
    RecoveredIDs: string[];
}

/** One subject a chunk could not enroll. */
export interface WorkflowEnrollmentSubjectFailure {
    RecordID: string;
    ErrorMessage: string;
    /** `true` when a redelivery can succeed; `false` for permanent validation/authorization failures. */
    Retryable: boolean;
}

/** The fields re-enrollment evaluation reads from prior rows. */
export type PriorEnrollmentRow = Pick<MJWorkflowEnrollmentEntity, 'ID' | 'Status' | 'ReenrollmentKey' | 'RootTaskID' | 'EnrolledAt' | 'CompletedAt'> & {
    /**
     * The delivery (`BatchID` or list activation ID) that created the row, read from
     * `Configuration.Custom[`{@link ENROLLMENT_DELIVERY_IDENTITY_KEY}`]`; `null` for rows that predate it.
     */
    DeliveryIdentity?: string | null;
    /**
     * The exact campaign base re-enrollment key recorded when the row was created/resumed, read from
     * `Configuration.Custom[`{@link ENROLLMENT_BASE_KEY_IDENTITY_KEY}`]`; prevents colon-containing keys
     * such as `spring:cd:123` or `spring:run:vip` from colliding with campaign key `spring`.
     */
    BaseKey?: string | null;
};

/** Verdict of re-enrollment evaluation for one subject. */
export type ReenrollmentDecision =
    | { Outcome: 'Enroll'; ReenrollmentKey: string }
    /** The exact key already exists on a row that never got a graph — resume it instead of skipping. */
    | { Outcome: 'Resume'; ReenrollmentKey: string; EnrollmentID: string }
    | { Outcome: 'Skip'; Reason: WorkflowEnrollmentSkipReason };

/** Starts the root task graph for a freshly created enrollment. */
export interface WorkflowEnrollmentGraphStartRequest {
    Enrollment: MJWorkflowEnrollmentEntity;
    ContextInputs: Record<string, unknown>;
    Provider: IMetadataProvider;
    /**
     * The ORIGINATING principal (`RequestedByUserID` of the chunk), never the worker's system user:
     * graph submission authorizes the Flow's agents/actions/prompts against it and records it as the
     * graph's owner. Internal persistence inside `TaskGraphService` still runs as the service user.
     */
    ContextUser: UserInfo;
}

/** Outcome of starting an enrollment's root graph. */
export interface WorkflowEnrollmentGraphStartResult {
    Success: boolean;
    RootTaskID?: string;
    ErrorMessage?: string;
    /**
     * For a failure: whether retrying can succeed. `false` for author/permission problems (agent not
     * found, inactive, not a Flow, does not compile, requester may not run it); `true` (the default
     * when omitted) for infrastructure problems.
     */
    Retryable?: boolean;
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
    /**
     * Why the event was not evaluated at all: no principal, machine traffic, tracking denied, or the
     * visitor's consent could not be verified (lookup failed, visitor missing/invalid) — consent
     * fails CLOSED, so an unverifiable event never makes a decision about a person.
     */
    SkippedReason?: 'NoPrincipal' | 'MachineEvent' | 'TrackingDenied' | 'ConsentUnverified';
    /**
     * Exited enrollments whose graph cancellation is still outstanding (the cancel failed). The intent
     * is durable — the enrollment's `ExitReason` carries {@link GOAL_EXIT_CANCEL_PENDING_MARKER} — and
     * the next event for the subject (or a link/progress reconcile) retries it.
     */
    PendingCancelEnrollmentIDs: string[];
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
 * Subjects per `workflow.enroll` message when the caller supplies no `ChunkSize`. Sized so one worker
 * delivery finishes inside the subscription's 120 s lease; the byte budget below bounds the payload.
 */
export const DEFAULT_ENROLLMENT_CHUNK_SIZE = 500;

/** The `workflow.enroll` topic's `MaxPayloadBytes` (256 KiB — also WorkQueue's absolute envelope ceiling). */
export const DEFAULT_ENROLLMENT_MAX_PAYLOAD_BYTES = 262_144;

/**
 * Bytes reserved for the WorkQueue envelope around the payload (message ID, topic, attributes,
 * correlation ID, timestamps, JSON punctuation). Measured envelopes are under 1 KiB; 8 KiB leaves
 * headroom for longer attribute values without ever letting a full chunk tip over the topic limit.
 */
export const ENROLLMENT_ENVELOPE_RESERVE_BYTES = 8_192;

/**
 * Suffix an `Exited Goal` enrollment's `ExitReason` carries while the cancellation of its graph is
 * still outstanding. It is the DURABLE cancellation intent (no extra column needed): the goal-exit
 * hook retries every exited enrollment that carries it, and strips it once the cancel is confirmed.
 */
export const GOAL_EXIT_CANCEL_PENDING_MARKER = ' (graph cancellation pending)';

/** `ReenrollmentKey` column width (NVARCHAR(200)) — keys are validated against it before any write. */
export const MAX_REENROLLMENT_KEY_LENGTH = 200;

/** `SubjectRecordID` column width (NVARCHAR(450)). */
export const MAX_SUBJECT_RECORD_ID_LENGTH = 450;

/**
 * Key under `Configuration.Custom` where the worker records the DELIVERY IDENTITY that created an
 * enrollment — the chunk's `BatchID` (lower-cased). It is the durable idempotency token that outlives
 * the WorkQueue's de-duplication ledger (the `workflow.enroll` topic forgets a `DeduplicationKey`
 * after its TTL): a replay of the same batch, however late, is recognized from the rows themselves
 * and skipped as `DuplicateDelivery`, while a NEW `BatchID` is a new delivery and is evaluated
 * normally. No schema change — `Custom` is the configuration JSONType's extension bag.
 */
export const ENROLLMENT_DELIVERY_IDENTITY_KEY = 'WorkflowEnrollmentDeliveryID';

/**
 * Key under `Configuration.Custom` recording the caller's exact base `ReenrollmentKey` when the row
 * was inserted or resumed, distinguishing caller keys containing `:cd:` / `:run:` from policy suffixes.
 */
export const ENROLLMENT_BASE_KEY_IDENTITY_KEY = 'WorkflowEnrollmentBaseKey';
