/**
 * @fileoverview Flow-agent workflow enrollment — the journey layer on top of task graphs.
 *
 * One enrollment = one subject record (a contact, a member, an account) running through one Flow
 * AI Agent, as exactly one durable root task graph. This service owns the whole lifecycle:
 *
 * 1. **{@link WorkflowEnrollmentService.EnrollAudience}** — validates the request, collapses
 *    in-request duplicates, splits the audience into chunks bounded by count AND serialized size,
 *    and publishes one `workflow.enroll` WorkQueue message per chunk through
 *    {@link TaskGraphQueueRegistry} (the host-registered publisher seam). Every per-message publish
 *    outcome is inspected: a `Rejected` chunk is retried when retryable and otherwise reported —
 *    never counted as queued.
 * 2. **{@link WorkflowEnrollmentService.ProcessEnrollmentChunk}** — the worker side. Resolves the
 *    ORIGINATING user (`RequestedByUserID`) and authorizes the work against them, then for each
 *    subject re-evaluates the re-enrollment policy UNDER A PER-SUBJECT LOCK and — on a SQL provider —
 *    inside one transaction inserts the enrollment, submits its graph and links it. Any failure
 *    rolls all three back, so redelivery always starts clean; a row a previous delivery inserted but
 *    never linked is RESUMED rather than treated as a duplicate.
 * 3. **Progress** — {@link WorkflowEnrollmentService.ApplyGraphFrame} keeps `RootTaskID`,
 *    `CurrentTaskID`, `CurrentStepID`, `CurrentStepName`, `Status` and `CompletedAt` in step with the
 *    dispatcher (see `WorkflowEnrollmentProgress`).
 * 4. **Goal exits** — {@link WorkflowEnrollmentService.HandleEngagementEvent} (see
 *    `WorkflowEnrollmentGoalExit`).
 * 5. **Funnel** — {@link WorkflowEnrollmentService.GetStepFunnelCounts} (see `WorkflowEnrollmentFunnel`).
 *
 * @module @memberjunction/task-graph
 */
import { randomUUID } from 'node:crypto';
import { type IMetadataProvider, LogError, RunView, type UserInfo } from '@memberjunction/core';
import type { MJWorkflowEnrollmentEntity } from '@memberjunction/core-entities';
import { BaseSingleton, GetGlobalObjectStore, IsValidUUID, UUIDsEqual } from '@memberjunction/global';
import {
    IsRejectedPublishResult,
    ResolveServiceUser,
    TaskGraphQueueRegistry,
    type TaskGraphWorkQueuePublishRequest,
    type TaskGraphWorkQueuePublishResult,
} from './queue-dispatch';
import type { TaskGraphFrame } from './types';
import { GetStepFunnelCounts } from './WorkflowEnrollmentFunnel';
import { TaskGraphServiceEnrollmentCanceller, WorkflowEnrollmentGoalExitHook } from './WorkflowEnrollmentGoalExit';
import { FlowAgentEnrollmentGraphStarter } from './WorkflowEnrollmentGraphStarter';
import { WorkflowEnrollmentProgressSync } from './WorkflowEnrollmentProgress';
import {
    EnrollmentRowLockResource,
    EnrollmentSubjectLockResource,
    RunUnderEnrollmentLock,
    type EnrollmentLockContext,
} from './workflow-enrollment-lock';
import {
    ChunkItemsByBudget,
    DedupeSubjects,
    EvaluateReenrollment,
    IsLiveEnrollmentStatus,
    IsResumableEnrollment,
    IsUniqueConstraintViolation,
    NormalizeDeliveryIdentity,
    ResolveReenrollmentPolicy,
    SerializedJSONBytes,
    SubjectIdentity,
    ValidateEnrollmentConfiguration,
    ValidateEnrollmentSubject,
    ValidateReenrollmentBaseKey,
    type EffectiveReenrollmentPolicy,
} from './workflow-enrollment-policy';
import {
    LoadPriorEnrollments,
    ReloadEnrollment,
    RequireUUID,
    SaveEnrollment,
    SerializeEnrollmentConfiguration,
    WORKFLOW_ENROLLMENTS_ENTITY,
    type PriorEnrollmentRecord,
} from './workflow-enrollment-store';
import { ApplyRequesterScope, CaptureRequesterScope, ParseRequesterScope, type WorkflowEnrollmentRequesterScope } from './workflow-enrollment-scope';
import {
    DEFAULT_ENROLLMENT_CHUNK_SIZE,
    DEFAULT_ENROLLMENT_MAX_PAYLOAD_BYTES,
    DEFAULT_REENROLLMENT_BASE_KEY,
    ENROLLMENT_ENVELOPE_RESERVE_BYTES,
    WORKFLOW_ENROLL_TOPIC,
    type EnrollAudienceRejectedChunk,
    type EnrollAudienceRequest,
    type EnrollAudienceResult,
    type GoalExitEngagementEvent,
    type GoalExitResult,
    type WorkflowEnrollChunkPayload,
    type WorkflowEnrollChunkResult,
    type WorkflowEnrollmentGraphCanceller,
    type WorkflowEnrollmentGraphStarter,
    type WorkflowEnrollmentGraphStartResult,
    type WorkflowEnrollmentSkipReason,
    type WorkflowEnrollmentSubject,
    type WorkflowStepFunnelCounts,
} from './workflow-enrollment-types';

/** `ExitReason` column width (NVARCHAR(500)). */
const MAX_EXIT_REASON_CHARS = 500;

/**
 * Bytes of slack added to a chunk's measured header: the header is measured with `ChunkIndex` /
 * `ChunkCount` = 0, and the real values add at most a few digits each.
 */
const CHUNK_HEADER_DIGIT_SLACK_BYTES = 32;

/** Extra publish rounds for chunks the queue rejected with a RETRYABLE error (transport blips). */
const RETRYABLE_REJECTION_PUBLISH_ROUNDS = 3;

/** Back-off base between those rounds, in ms (multiplied by the round number). */
const REJECTION_RETRY_BACKOFF_MS = 50;

/** Resolves the originating principal of an enrollment chunk. */
export interface WorkflowEnrollmentUserResolver {
    /**
     * The user with this ID, or `null` when the database AUTHORITATIVELY says no such user exists.
     * MUST throw on an infrastructure failure (a failed read, an unavailable cache) — the worker
     * retries a throw, while `null` dead-letters the chunk at once.
     */
    ResolveUser(userID: string, provider: IMetadataProvider, serviceUser: UserInfo): Promise<UserInfo | null>;
}

/** The slice of the server `UserCache` singleton the default resolver uses (read through the global store). */
type UserCacheLike = {
    UserByID?: (id: string) => UserInfo | undefined;
    FindUser?: (criteria: { ID?: string }) => Promise<UserInfo | undefined>;
};

/**
 * Default resolver. The server's `UserCache` answers a hit from memory. On a miss the user's
 * EXISTENCE is decided by a direct `MJ: Users` read whose `Success` is checked — `UserCache.FindUser`
 * swallows lookup errors into `undefined`, which would turn a transient outage into a permanent
 * "user not found" dead letter. A user that exists but the cache cannot materialize, or a process
 * with no `UserCache`, is an infrastructure problem: it throws (retryable), never `null`.
 */
export class UserCacheEnrollmentUserResolver implements WorkflowEnrollmentUserResolver {
    public async ResolveUser(userID: string, provider: IMetadataProvider, serviceUser: UserInfo): Promise<UserInfo | null> {
        const store = GetGlobalObjectStore() as { ___SINGLETON__UserCache?: UserCacheLike } | null;
        const cache = store?.___SINGLETON__UserCache;
        const cached = cache?.UserByID?.(userID);
        if (cached) return cached;
        const lookup = await RunView.FromMetadataProvider(provider).RunView<{ ID: string }>(
            { EntityName: 'MJ: Users', ExtraFilter: `ID='${RequireUUID(userID, 'UserID')}'`, Fields: ['ID'], ResultType: 'simple', BypassCache: true },
            serviceUser,
        );
        if (!lookup.Success) throw new Error(`Reading user ${userID} failed: ${lookup.ErrorMessage ?? 'unknown error'}`);
        if (!(lookup.Results ?? []).some((row) => UUIDsEqual(row.ID, userID))) return null;
        if (!cache?.FindUser) throw new Error(`User ${userID} exists but no UserCache is available in this process to materialize it.`);
        const found = await cache.FindUser({ ID: userID });
        if (!found) throw new Error(`User ${userID} exists but the UserCache could not load it (transient).`);
        return found;
    }
}

/** Outcome of linking an enrollment to its root graph. */
export interface WorkflowEnrollmentLinkResult {
    /** `RootTaskID` is durably on the enrollment. */
    Linked: boolean;
    /**
     * The enrollment had already left the journey (a goal exit or a cancel landed between its insert
     * and this link), so the freshly linked graph was cancelled on the spot.
     */
    CancelledOnLink: boolean;
    ErrorMessage?: string;
}

/** Per-chunk state threaded through subject processing. */
interface ChunkContext {
    Payload: WorkflowEnrollChunkPayload;
    Policy: EffectiveReenrollmentPolicy;
    PriorBySubject: Map<string, PriorEnrollmentRecord[]>;
    /** The chunk's DELIVERY timestamp (its `PublishedAt`): the stable anchor for cooldown windows. */
    DeliveryMs: number;
    Provider: IMetadataProvider;
    ServiceUser: UserInfo;
    /** The originating principal — graph submission is authorized against, and owned by, this user. */
    Requester: UserInfo;
    Result: WorkflowEnrollChunkResult;
}

/** What one subject's locked enrollment attempt produced. */
type SubjectOutcome =
    | { Kind: 'Skipped'; Reason: WorkflowEnrollmentSkipReason }
    | { Kind: 'Enrolled'; Enrollment: MJWorkflowEnrollmentEntity; Recovered: boolean; DeliveryIdentity: string }
    | { Kind: 'Failed'; ErrorMessage: string; Retryable: boolean };

/**
 * Thrown inside a TRANSACTIONAL subject lock to roll back everything the attempt wrote (the inserted
 * or resumed enrollment, the submitted graph, the link) — redelivery then starts from a clean slate.
 */
class EnrollmentAttemptRollback extends Error {
    public constructor(message: string, public readonly Retryable: boolean) {
        super(message);
        this.name = 'EnrollmentAttemptRollback';
    }
}

/** Process-wide workflow enrollment service. */
export class WorkflowEnrollmentService extends BaseSingleton<WorkflowEnrollmentService> {
    private graphStarter: WorkflowEnrollmentGraphStarter | null = null;
    private graphCanceller: WorkflowEnrollmentGraphCanceller | null = null;
    private userResolver: WorkflowEnrollmentUserResolver | null = null;
    private unavailableReason: string | null = null;
    private readonly progress = new WorkflowEnrollmentProgressSync(() => this.GraphCanceller);
    private readonly goalExit = new WorkflowEnrollmentGoalExitHook(() => this.GraphCanceller);

    protected constructor() {
        super();
    }

    /** Returns the singleton {@link WorkflowEnrollmentService}. */
    public static get Instance(): WorkflowEnrollmentService {
        return super.getInstance<WorkflowEnrollmentService>();
    }

    /** The effective graph starter: a registered one, else {@link FlowAgentEnrollmentGraphStarter}. */
    public get GraphStarter(): WorkflowEnrollmentGraphStarter {
        return this.graphStarter ?? new FlowAgentEnrollmentGraphStarter();
    }

    /** Registers (or clears with `null`) the graph starter used by the enrollment worker. */
    public RegisterGraphStarter(starter: WorkflowEnrollmentGraphStarter | null): void {
        this.graphStarter = starter;
    }

    /** The effective goal-exit canceller: a registered one, else `TaskGraphService.Cancel`. */
    public get GraphCanceller(): WorkflowEnrollmentGraphCanceller {
        return this.graphCanceller ?? new TaskGraphServiceEnrollmentCanceller();
    }

    /** Registers (or clears with `null`) the goal-exit graph canceller. */
    public RegisterGraphCanceller(canceller: WorkflowEnrollmentGraphCanceller | null): void {
        this.graphCanceller = canceller;
    }

    /** The effective originating-user resolver: a registered one, else {@link UserCacheEnrollmentUserResolver}. */
    public get UserResolver(): WorkflowEnrollmentUserResolver {
        return this.userResolver ?? new UserCacheEnrollmentUserResolver();
    }

    /** Registers (or clears with `null`) the originating-user resolver. */
    public RegisterUserResolver(resolver: WorkflowEnrollmentUserResolver | null): void {
        this.userResolver = resolver;
    }

    /**
     * Why this host must refuse enrollment work, or `null` when it accepts it. Set by the host when no
     * task-graph dispatcher can ever run against its database (e.g. a PostgreSQL deployment today):
     * accepting an enrollment there would insert journeys that never advance, so `EnrollAudience`
     * refuses up front and the worker fails chunks RETRYABLY without writing anything (a host on the
     * same database that CAN dispatch may pick the redelivery up; otherwise it dead-letters).
     */
    public get EnrollmentUnavailableReason(): string | null {
        return this.unavailableReason;
    }

    /** Suspends (with a reason) or resumes (`null`) enrollment on this host. */
    public SetEnrollmentUnavailable(reason: string | null): void {
        this.unavailableReason = reason?.trim() || null;
    }

    /** Progress sync used by {@link ApplyGraphFrame} and graph linking. */
    public get Progress(): WorkflowEnrollmentProgressSync {
        return this.progress;
    }

    /** Clears registered seams and in-memory caches (test isolation). */
    public ResetState(): void {
        this.graphStarter = null;
        this.graphCanceller = null;
        this.userResolver = null;
        this.unavailableReason = null;
        this.progress.ResetState();
    }

    // ── 1. Enroll ────────────────────────────────────────────────────────────

    /**
     * Enrolls an audience: dispatches chunked `workflow.enroll` WorkQueue jobs and returns
     * `{ BatchID, QueuedCount }` immediately. De-duplication against existing enrollments, by
     * `(AgentID, SubjectEntityID, SubjectRecordID, ReenrollmentKey)` under the configured
     * `ReenrollmentPolicy`, happens in the worker where it is race-safe.
     *
     * `Success` is `true` only when every chunk was accepted; `QueuedCount` counts only subjects in
     * accepted (or already-queued duplicate) chunks, and `RejectedChunks` names the rest.
     */
    public async EnrollAudience(request: EnrollAudienceRequest): Promise<EnrollAudienceResult> {
        const batchID = request.BatchID && IsValidUUID(request.BatchID) ? request.BatchID : randomUUID();
        const empty: EnrollAudienceResult = {
            Success: true, BatchID: batchID, QueuedCount: 0, ChunkCount: 0, DuplicateInRequestCount: 0,
            RejectedCount: 0, RejectedChunks: [], WorkItemIDs: [],
        };
        if (this.unavailableReason) return { ...empty, Success: false, ErrorMessage: `Workflow enrollment is unavailable on this host: ${this.unavailableReason}` };
        const baseKey = request.ReenrollmentKey?.trim() || DEFAULT_REENROLLMENT_BASE_KEY;
        const problems = ValidateEnrollAudienceRequest(request, baseKey);
        if (problems.length > 0) return { ...empty, Success: false, ErrorMessage: problems.join(' ') };
        // The worker must act with THIS request's restrictions, not just its user ID (see workflow-enrollment-scope).
        const captured = CaptureRequesterScope(request.ContextUser);
        if ('Error' in captured) return { ...empty, Success: false, ErrorMessage: captured.Error };
        const requesterScope = captured.Scope;

        const { Unique: subjects, DuplicateCount } = DedupeSubjects(request.Subjects, baseKey);
        if (subjects.length === 0) return { ...empty, DuplicateInRequestCount: DuplicateCount };

        // One timestamp for the whole request: every chunk carries the same `PublishedAt`, so every
        // subject's cooldown window is computed from the same delivery anchor.
        const publishedAt = new Date().toISOString();
        const header = this.buildChunkPayload(request, batchID, baseKey, [], 0, 0, publishedAt, requesterScope);
        const headerBytes = SerializedJSONBytes(header) + CHUNK_HEADER_DIGIT_SLACK_BYTES;
        const maxBytes = request.MaxChunkPayloadBytes ?? DEFAULT_ENROLLMENT_MAX_PAYLOAD_BYTES - ENROLLMENT_ENVELOPE_RESERVE_BYTES;
        const { Chunks: chunks, Oversized } = ChunkItemsByBudget(subjects, request.ChunkSize ?? DEFAULT_ENROLLMENT_CHUNK_SIZE, maxBytes, headerBytes);
        if (Oversized.length > 0) {
            return {
                ...empty,
                Success: false,
                DuplicateInRequestCount: DuplicateCount,
                ErrorMessage:
                    `${Oversized.length} subject(s) are too large to fit one ${maxBytes}-byte workflow.enroll message on their own ` +
                    `(first: '${Oversized[0].RecordID.slice(0, 40)}'); trim their ContextInputs. Nothing was queued.`,
            };
        }
        const publishRequests = chunks.map((chunk, i) => this.buildChunkRequest(request, batchID, baseKey, chunk, i, chunks.length, publishedAt, requesterScope));
        const outcomes = await this.publishChunks(publishRequests, request);

        const rejected: EnrollAudienceRejectedChunk[] = [];
        const workItemIDs: string[] = [];
        let queued = 0;
        outcomes.forEach((outcome, i) => {
            if (IsRejectedPublishResult(outcome)) {
                rejected.push({
                    ChunkIndex: i,
                    SubjectCount: chunks[i].length,
                    ErrorCode: outcome?.ErrorCode ?? 'Rejected',
                    ErrorMessage: outcome?.ErrorMessage ?? 'The WorkQueue rejected the chunk.',
                    Retryable: outcome?.Retryable ?? false,
                });
                return;
            }
            queued += chunks[i].length;
            workItemIDs.push(outcome.WorkItemId);
        });
        const rejectedCount = rejected.reduce((n, r) => n + r.SubjectCount, 0);
        const result: EnrollAudienceResult = {
            ...empty,
            Success: rejected.length === 0,
            QueuedCount: queued,
            ChunkCount: chunks.length,
            DuplicateInRequestCount: DuplicateCount,
            RejectedCount: rejectedCount,
            RejectedChunks: rejected,
            WorkItemIDs: workItemIDs,
        };
        if (rejected.length > 0) {
            result.ErrorMessage =
                `${rejected.length} of ${chunks.length} workflow.enroll chunk(s) (${rejectedCount} subject(s)) were rejected: ` +
                rejected.map((r) => `#${r.ChunkIndex} ${r.ErrorCode} — ${r.ErrorMessage}`).join('; ');
            LogError(`[WorkflowEnrollmentService] Batch ${batchID}: ${result.ErrorMessage}`);
        }
        return result;
    }

    /**
     * Publishes every chunk and returns one outcome per chunk (positionally aligned). Retryable
     * rejections are re-published (de-duplicated by the queue, so a chunk that was in fact enqueued
     * comes back `Duplicate`, never twice). A publisher that throws after its own transport retries
     * turns every still-pending chunk into a retryable rejection.
     */
    private async publishChunks(
        requests: TaskGraphWorkQueuePublishRequest<WorkflowEnrollChunkPayload>[],
        request: EnrollAudienceRequest,
    ): Promise<Array<TaskGraphWorkQueuePublishResult | undefined>> {
        const outcomes: Array<TaskGraphWorkQueuePublishResult | undefined> = new Array(requests.length).fill(undefined);
        let pending = requests.map((_, i) => i);
        for (let round = 1; round <= RETRYABLE_REJECTION_PUBLISH_ROUNDS && pending.length > 0; round++) {
            let results: TaskGraphWorkQueuePublishResult[];
            try {
                results = await TaskGraphQueueRegistry.Instance.PublishWithRetry(pending.map((i) => requests[i]), request.ContextUser, request.Provider);
            } catch (e) {
                const message = e instanceof Error ? e.message : String(e);
                for (const i of pending) outcomes[i] = { WorkItemId: '', Status: 'Rejected', ErrorCode: 'PublishFailed', ErrorMessage: message, Retryable: true };
                return outcomes;
            }
            const stillPending: number[] = [];
            pending.forEach((chunkIndex, k) => {
                const outcome = results[k] ?? { WorkItemId: '', Status: 'Rejected', ErrorCode: 'MissingResult', ErrorMessage: 'The publisher returned no result for this chunk.', Retryable: true };
                outcomes[chunkIndex] = outcome;
                if (IsRejectedPublishResult(outcome) && outcome.Retryable === true) stillPending.push(chunkIndex);
            });
            pending = stillPending;
            if (pending.length > 0 && round < RETRYABLE_REJECTION_PUBLISH_ROUNDS) {
                await new Promise<void>((resolve) => setTimeout(resolve, REJECTION_RETRY_BACKOFF_MS * round));
            }
        }
        return outcomes;
    }

    private buildChunkPayload(
        request: EnrollAudienceRequest,
        batchID: string,
        baseKey: string,
        subjects: WorkflowEnrollmentSubject[],
        chunkIndex: number,
        chunkCount: number,
        publishedAt: string,
        requesterScope: WorkflowEnrollmentRequesterScope | null,
    ): WorkflowEnrollChunkPayload {
        return {
            Kind: 'Workflow.EnrollChunk',
            BatchID: batchID,
            ChunkIndex: chunkIndex,
            ChunkCount: chunkCount,
            AgentID: request.AgentID,
            SubjectEntityID: request.SubjectEntityID,
            EnrollmentSource: request.EnrollmentSource ?? 'API',
            SourceListID: request.SourceListID ?? null,
            BaseReenrollmentKey: baseKey,
            Configuration: request.Configuration ?? null,
            Subjects: subjects,
            RequestedByUserID: request.ContextUser.ID,
            RequesterScope: requesterScope,
            PublishedAt: publishedAt,
        };
    }

    private buildChunkRequest(
        request: EnrollAudienceRequest,
        batchID: string,
        baseKey: string,
        subjects: WorkflowEnrollmentSubject[],
        chunkIndex: number,
        chunkCount: number,
        publishedAt: string,
        requesterScope: WorkflowEnrollmentRequesterScope | null,
    ): TaskGraphWorkQueuePublishRequest<WorkflowEnrollChunkPayload> {
        const idempotencyKey = `${WORKFLOW_ENROLL_TOPIC}:${batchID}:${chunkIndex}`;
        return {
            Topic: WORKFLOW_ENROLL_TOPIC,
            HandlerKey: WORKFLOW_ENROLL_TOPIC,
            CorrelationId: batchID,
            IdempotencyKey: idempotencyKey,
            // The queue's REAL de-duplication field: a re-publish of the same batch chunk (a caller
            // retry with its BatchID, a watcher replaying a page) is answered `Duplicate`.
            DeduplicationKey: idempotencyKey,
            SubjectType: 'MJ: AI Agents',
            SubjectId: request.AgentID,
            Payload: this.buildChunkPayload(request, batchID, baseKey, subjects, chunkIndex, chunkCount, publishedAt, requesterScope),
        };
    }

    // ── 2. Worker ────────────────────────────────────────────────────────────

    /**
     * Processes one `workflow.enroll` chunk. Idempotent under redelivery: a subject already enrolled
     * under the derived key is skipped as `DuplicateKey`, a row a previous delivery left unlinked is
     * resumed, and the per-subject lock makes concurrent batches for one subject decide one at a time.
     *
     * `Failed` entries carry `Retryable` so the queue handler can dead-letter permanent problems
     * (malformed payload, unknown/inactive requester, agent that cannot run) without burning retries.
     */
    public async ProcessEnrollmentChunk(payload: WorkflowEnrollChunkPayload, provider: IMetadataProvider, contextUser: UserInfo): Promise<WorkflowEnrollChunkResult> {
        const serviceUser = ResolveServiceUser(contextUser);
        const result: WorkflowEnrollChunkResult = { EnrolledIDs: [], Skipped: [], Failed: [], StartedGraphCount: 0, RecoveredIDs: [] };
        const failAll = (message: string, retryable: boolean): WorkflowEnrollChunkResult => {
            const subjects = Array.isArray(payload.Subjects) ? payload.Subjects : [];
            const recordIDs = subjects.length > 0 ? subjects.map((s) => String(s?.RecordID ?? '')) : [''];
            for (const recordID of recordIDs) result.Failed.push({ RecordID: recordID, ErrorMessage: message, Retryable: retryable });
            return result;
        };

        const problems = ValidateEnrollChunkPayload(payload);
        if (problems.length > 0) return failAll(`Invalid workflow.enroll chunk: ${problems.join(' ')}`, false);
        if (this.unavailableReason) return failAll(`Workflow enrollment is unavailable on this host: ${this.unavailableReason}`, true);

        const requester = await this.resolveRequester(payload, provider, serviceUser);
        if ('ErrorMessage' in requester) return failAll(requester.ErrorMessage, requester.Retryable);

        const prior = await LoadPriorEnrollments(provider, serviceUser, payload.AgentID, payload.SubjectEntityID, payload.Subjects.map((s) => s.RecordID));
        const ctx: ChunkContext = {
            Payload: payload,
            Policy: ResolveReenrollmentPolicy(payload.Configuration),
            PriorBySubject: groupPriorBySubject(prior),
            DeliveryMs: DeliveryTimestampMs(payload),
            Provider: provider,
            ServiceUser: serviceUser,
            Requester: requester.User,
            Result: result,
        };
        for (const subject of payload.Subjects) {
            await this.enrollSubject(subject, ctx);
        }
        return result;
    }

    /**
     * Resolves the chunk's originating user, re-stamps the request's carried restrictions on a clone
     * of it (`RequesterScope` — see `workflow-enrollment-scope`), and checks they may create
     * enrollments. A missing or malformed ID, a malformed / unrecognized scope, an AUTHORITATIVELY
     * unknown or inactive user, or a user without permission is PERMANENT; a lookup that throws
     * (infrastructure) is retryable.
     */
    private async resolveRequester(
        payload: WorkflowEnrollChunkPayload,
        provider: IMetadataProvider,
        serviceUser: UserInfo,
    ): Promise<{ User: UserInfo } | { ErrorMessage: string; Retryable: boolean }> {
        const userID = payload.RequestedByUserID;
        if (!IsValidUUID(userID)) {
            return { ErrorMessage: `RequestedByUserID '${String(userID ?? '').slice(0, 40)}' is not a valid UUID; the enrollment has no accountable principal.`, Retryable: false };
        }
        let user: UserInfo | null;
        try {
            user = await this.UserResolver.ResolveUser(userID, provider, serviceUser);
        } catch (e) {
            return { ErrorMessage: `Resolving requesting user ${userID} failed: ${e instanceof Error ? e.message : String(e)}`, Retryable: true };
        }
        if (!user) return { ErrorMessage: `Requesting user ${userID} was not found.`, Retryable: false };
        if (user.IsActive === false) return { ErrorMessage: `Requesting user ${userID} is inactive.`, Retryable: false };
        const scope = ParseRequesterScope(payload.RequesterScope);
        if ('Error' in scope) return { ErrorMessage: `Refusing an unrecognized requester scope: ${scope.Error}`, Retryable: false };
        const scoped = ApplyRequesterScope(user, scope.Scope, provider);
        const entity = provider.EntityByName(WORKFLOW_ENROLLMENTS_ENTITY);
        if (!entity) return { ErrorMessage: `Entity '${WORKFLOW_ENROLLMENTS_ENTITY}' is not in metadata.`, Retryable: false };
        if (!entity.GetUserPermisions(scoped).CanCreate) {
            return { ErrorMessage: `Requesting user ${scoped.Email ?? userID} may not create ${WORKFLOW_ENROLLMENTS_ENTITY}.`, Retryable: false };
        }
        return { User: scoped };
    }

    private async enrollSubject(subject: WorkflowEnrollmentSubject, ctx: ChunkContext): Promise<void> {
        const problem = ValidateEnrollmentSubject(subject);
        if (problem) {
            ctx.Result.Failed.push({ RecordID: String(subject?.RecordID ?? ''), ErrorMessage: problem, Retryable: false });
            return;
        }
        const recordID = SubjectIdentity(subject.RecordID);
        const baseKey = subject.ReenrollmentKey?.trim() || ctx.Payload.BaseReenrollmentKey;
        const runIdentity = subject.EnrollmentEventID ?? ctx.Payload.BatchID;
        // The durable idempotency token: the subject's own activation identity when the source has one
        // (a list watcher's membership version), else the chunk's batch.
        const deliveryIdentity = subject.DeliveryID ?? ctx.Payload.BatchID;
        const eligibilityMs = SubjectEligibilityTimestampMs(subject, ctx.DeliveryMs);

        // Cheap pre-filter against the chunk's bulk-loaded rows: an obvious skip needs no lock. Only
        // the verdict re-evaluated under the lock below is ever acted on.
        const preliminary = EvaluateReenrollment(ctx.Policy, ctx.PriorBySubject.get(recordID) ?? [], baseKey, ctx.DeliveryMs, runIdentity, deliveryIdentity, eligibilityMs);
        if (preliminary.Outcome === 'Skip') {
            ctx.Result.Skipped.push({ RecordID: recordID, Reason: preliminary.Reason });
            return;
        }

        let outcome: SubjectOutcome;
        try {
            outcome = await RunUnderEnrollmentLock(
                ctx.Provider,
                ctx.ServiceUser,
                EnrollmentSubjectLockResource(ctx.Payload.AgentID, ctx.Payload.SubjectEntityID, recordID, baseKey),
                (lock) => this.enrollUnderSubjectLock(subject, recordID, baseKey, runIdentity, eligibilityMs, ctx, lock),
            );
        } catch (e) {
            const retryable = e instanceof EnrollmentAttemptRollback ? e.Retryable : true;
            outcome = { Kind: 'Failed', ErrorMessage: e instanceof Error ? e.message : String(e), Retryable: retryable };
        }
        this.recordOutcome(recordID, baseKey, outcome, ctx);
    }

    private recordOutcome(recordID: string, baseKey: string, outcome: SubjectOutcome, ctx: ChunkContext): void {
        switch (outcome.Kind) {
            case 'Skipped':
                ctx.Result.Skipped.push({ RecordID: recordID, Reason: outcome.Reason });
                return;
            case 'Failed':
                ctx.Result.Failed.push({ RecordID: recordID, ErrorMessage: outcome.ErrorMessage, Retryable: outcome.Retryable });
                return;
            case 'Enrolled': {
                const e = outcome.Enrollment;
                ctx.Result.EnrolledIDs.push(e.ID);
                ctx.Result.StartedGraphCount++;
                if (outcome.Recovered) ctx.Result.RecoveredIDs.push(e.ID);
                // Later subjects in this chunk see this row in the pre-filter.
                const rows = ctx.PriorBySubject.get(recordID) ?? [];
                rows.push({
                    ID: e.ID, SubjectRecordID: e.SubjectRecordID, Status: e.Status, ReenrollmentKey: e.ReenrollmentKey,
                    RootTaskID: e.RootTaskID, EnrolledAt: e.EnrolledAt, CompletedAt: e.CompletedAt, DeliveryIdentity: outcome.DeliveryIdentity, BaseKey: baseKey,
                });
                ctx.PriorBySubject.set(recordID, rows);
                return;
            }
        }
    }

    /**
     * The authoritative attempt for one subject, run while holding its subject lock: re-read prior
     * rows, decide, insert (or resume), start the graph as the requester, link it. On a transactional
     * provider every write here commits or rolls back together.
     */
    private async enrollUnderSubjectLock(
        subject: WorkflowEnrollmentSubject,
        recordID: string,
        baseKey: string,
        runIdentity: string,
        eligibilityMs: number,
        ctx: ChunkContext,
        lock: EnrollmentLockContext,
    ): Promise<SubjectOutcome> {
        const p = ctx.Payload;
        const fresh = await LoadPriorEnrollments(ctx.Provider, ctx.ServiceUser, p.AgentID, p.SubjectEntityID, [recordID]);
        const rawDeliveryIdentity = subject.DeliveryID ?? p.BatchID;
        const decision = EvaluateReenrollment(ctx.Policy, fresh, baseKey, ctx.DeliveryMs, runIdentity, rawDeliveryIdentity, eligibilityMs);
        if (decision.Outcome === 'Skip') return { Kind: 'Skipped', Reason: decision.Reason };

        const deliveryIdentity = NormalizeDeliveryIdentity(rawDeliveryIdentity);
        let enrollment: MJWorkflowEnrollmentEntity;
        if (decision.Outcome === 'Resume') {
            const resumed = await this.resumeEnrollment(decision.EnrollmentID, decision.ReenrollmentKey, baseKey, deliveryIdentity, ctx);
            if ('Kind' in resumed) return resumed;
            enrollment = resumed.Enrollment;
        } else {
            const inserted = await this.insertEnrollment(recordID, decision.ReenrollmentKey, baseKey, deliveryIdentity, ctx);
            if ('Kind' in inserted) return inserted;
            enrollment = inserted.Enrollment;
        }

        const started = await this.startGraph(enrollment, subject, ctx);
        if (!started.Success || !started.RootTaskID) {
            const message = started.ErrorMessage ?? 'Graph start failed.';
            const retryable = started.Retryable !== false;
            // Transient, and we can undo: roll the insert/resume back so the key is untouched.
            if (lock.Transactional && retryable) throw new EnrollmentAttemptRollback(`Workflow could not start: ${message}`, true);
            // Permanent (or nothing to roll back): record it. No RootTaskID, so a later delivery of
            // the same key RESUMES this row once the cause is fixed instead of seeing a duplicate.
            await this.markStartFailed(enrollment, `Workflow could not start: ${message}`);
            return { Kind: 'Failed', ErrorMessage: message, Retryable: retryable };
        }

        const link = await this.LinkEnrollmentToGraph(enrollment, started.RootTaskID, ctx.Provider, ctx.ServiceUser);
        if (!link.Linked) {
            const message = `Linking enrollment ${enrollment.ID} to graph ${started.RootTaskID} failed: ${link.ErrorMessage ?? 'unknown error'}`;
            // Rolls back the graph's task rows with the enrollment — nothing is left running unlinked.
            if (lock.Transactional) throw new EnrollmentAttemptRollback(message, true);
            await this.compensateUnlinkedGraph(enrollment, started.RootTaskID, message, ctx);
            return { Kind: 'Failed', ErrorMessage: message, Retryable: true };
        }
        return { Kind: 'Enrolled', Enrollment: enrollment, Recovered: decision.Outcome === 'Resume', DeliveryIdentity: deliveryIdentity };
    }

    private async insertEnrollment(
        recordID: string,
        key: string,
        baseKey: string,
        deliveryIdentity: string,
        ctx: ChunkContext,
    ): Promise<{ Enrollment: MJWorkflowEnrollmentEntity } | SubjectOutcome> {
        const p = ctx.Payload;
        const enrollment = await ctx.Provider.GetEntityObject<MJWorkflowEnrollmentEntity>(WORKFLOW_ENROLLMENTS_ENTITY, ctx.ServiceUser);
        enrollment.NewRecord();
        enrollment.AgentID = p.AgentID;
        enrollment.SubjectEntityID = p.SubjectEntityID;
        enrollment.SubjectRecordID = recordID;
        enrollment.EnrollmentSource = p.EnrollmentSource;
        enrollment.SourceListID = p.SourceListID;
        enrollment.Status = 'Active';
        enrollment.ReenrollmentKey = key;
        enrollment.Configuration = SerializeEnrollmentConfiguration(p.Configuration, deliveryIdentity, baseKey);
        enrollment.EnrolledAt = new Date();
        const saved = await SaveEnrollment(enrollment);
        if (saved.Success) return { Enrollment: enrollment };
        if (IsUniqueConstraintViolation(saved.ErrorMessage)) return { Kind: 'Skipped', Reason: 'ConcurrentInsert' };
        return { Kind: 'Failed', ErrorMessage: saved.ErrorMessage ?? 'Save failed.', Retryable: true };
    }

    /**
     * Re-arms an unlinked enrollment (start failed / worker died before link) for another start.
     *
     * The row's journey definition is REPLACED by the recovering delivery's — `ReenrollmentKey`,
     * `Configuration` (goal exits, policy, inputs, delivery identity, exact campaign base key),
     * `EnrollmentSource` and `SourceListID` — and saved BEFORE the graph is compiled, so the stored
     * goal-exit rules always describe the journey whose inputs the graph actually received. Keeping the
     * old configuration next to new graph inputs would let the journey exit on the wrong conversion event.
     */
    private async resumeEnrollment(
        enrollmentID: string,
        newKey: string,
        baseKey: string,
        deliveryIdentity: string,
        ctx: ChunkContext,
    ): Promise<{ Enrollment: MJWorkflowEnrollmentEntity } | SubjectOutcome> {
        const p = ctx.Payload;
        const enrollment = await ReloadEnrollment(ctx.Provider, ctx.ServiceUser, enrollmentID);
        if (!enrollment || !IsResumableEnrollment(enrollment)) return { Kind: 'Skipped', Reason: 'DuplicateKey' };
        enrollment.ReenrollmentKey = newKey;
        enrollment.Configuration = SerializeEnrollmentConfiguration(p.Configuration, deliveryIdentity, baseKey);
        enrollment.EnrollmentSource = p.EnrollmentSource;
        enrollment.SourceListID = p.SourceListID;
        enrollment.Status = 'Active';
        enrollment.CompletedAt = null;
        enrollment.ExitReason = null;
        enrollment.CurrentTaskID = null;
        enrollment.CurrentStepID = null;
        enrollment.CurrentStepName = null;
        const saved = await SaveEnrollment(enrollment);
        if (!saved.Success) return { Kind: 'Failed', ErrorMessage: `Resuming enrollment ${enrollmentID} failed: ${saved.ErrorMessage}`, Retryable: true };
        return { Enrollment: enrollment };
    }

    /** Starts the graph as the REQUESTER; a starter that throws is a retryable failure. */
    private async startGraph(enrollment: MJWorkflowEnrollmentEntity, subject: WorkflowEnrollmentSubject, ctx: ChunkContext): Promise<WorkflowEnrollmentGraphStartResult> {
        const contextInputs = { ...(ctx.Payload.Configuration?.ContextInputs ?? {}), ...(subject.ContextInputs ?? {}) };
        try {
            return await this.GraphStarter.StartEnrollmentGraph({ Enrollment: enrollment, ContextInputs: contextInputs, Provider: ctx.Provider, ContextUser: ctx.Requester });
        } catch (e) {
            return { Success: false, ErrorMessage: e instanceof Error ? e.message : String(e), Retryable: true };
        }
    }

    private async markStartFailed(enrollment: MJWorkflowEnrollmentEntity, reason: string): Promise<void> {
        enrollment.Status = 'Failed';
        enrollment.CompletedAt = new Date();
        enrollment.ExitReason = reason.slice(0, MAX_EXIT_REASON_CHARS);
        const saved = await SaveEnrollment(enrollment);
        if (!saved.Success) {
            // The row stays Active with no graph — still resumable by the next delivery of this key.
            LogError(`[WorkflowEnrollmentService] Could not record start failure on enrollment ${enrollment.ID}: ${saved.ErrorMessage}`);
        }
    }

    /**
     * Non-transactional providers only: a graph was submitted but could not be linked. Cancel it so
     * nothing runs unowned, and leave the enrollment `Failed` with no root — resumable by redelivery.
     */
    private async compensateUnlinkedGraph(enrollment: MJWorkflowEnrollmentEntity, rootTaskID: string, reason: string, ctx: ChunkContext): Promise<void> {
        try {
            const cancelled = await this.GraphCanceller.CancelEnrollmentGraph(rootTaskID, ctx.Provider, ctx.ServiceUser);
            if (!cancelled.Success) LogError(`[WorkflowEnrollmentService] Orphan graph ${rootTaskID} could not be cancelled: ${cancelled.ErrorMessage}`);
        } catch (e) {
            LogError(`[WorkflowEnrollmentService] Orphan graph ${rootTaskID} cancel threw: ${e instanceof Error ? e.message : String(e)}`);
        }
        enrollment.RootTaskID = null;
        await this.markStartFailed(enrollment, reason);
    }

    // ── 3. Progress ──────────────────────────────────────────────────────────

    /**
     * Links an enrollment to its root graph under the enrollment lock, against a FRESH read of the
     * row, then reconciles from the graph's rows (its first frames may have landed before the link).
     *
     * When the fresh row shows the enrollment already left the journey — a goal exit or a cancel
     * landed between insert and link — the graph is linked for traceability and cancelled at once,
     * so a journey the contact already finished never starts talking to them.
     */
    public async LinkEnrollmentToGraph(
        enrollment: MJWorkflowEnrollmentEntity,
        rootTaskID: string,
        provider: IMetadataProvider,
        contextUser: UserInfo,
    ): Promise<WorkflowEnrollmentLinkResult> {
        const serviceUser = ResolveServiceUser(contextUser);
        try {
            return await RunUnderEnrollmentLock(provider, serviceUser, EnrollmentRowLockResource(enrollment.ID), async () => {
                const current = (await ReloadEnrollment(provider, serviceUser, enrollment.ID)) ?? enrollment;
                current.RootTaskID = rootTaskID;
                const saved = await SaveEnrollment(current);
                if (!saved.Success) {
                    LogError(`[WorkflowEnrollmentService] Could not link enrollment ${enrollment.ID} to graph ${rootTaskID}: ${saved.ErrorMessage}`);
                    return { Linked: false, CancelledOnLink: false, ErrorMessage: saved.ErrorMessage ?? 'Save failed.' };
                }
                syncEnrollmentState(enrollment, current);
                if (!IsLiveEnrollmentStatus(current.Status)) {
                    await this.progress.CancelGraphOfSettledEnrollment(current, provider, serviceUser);
                    syncEnrollmentState(enrollment, current);
                    return { Linked: true, CancelledOnLink: true };
                }
                try {
                    await this.progress.ReconcileHeld(current, provider, serviceUser);
                    syncEnrollmentState(enrollment, current);
                } catch (e) {
                    LogError(`[WorkflowEnrollmentService] Reconcile after link failed for ${enrollment.ID}: ${e instanceof Error ? e.message : String(e)}`);
                }
                return { Linked: true, CancelledOnLink: false };
            });
        } catch (e) {
            const message = e instanceof Error ? e.message : String(e);
            LogError(`[WorkflowEnrollmentService] Linking enrollment ${enrollment.ID} to graph ${rootTaskID} failed: ${message}`);
            return { Linked: false, CancelledOnLink: false, ErrorMessage: message };
        }
    }

    /** Applies one dispatcher frame to the enrollments owning its graph. Returns how many changed. */
    public ApplyGraphFrame(frame: TaskGraphFrame, provider: IMetadataProvider, contextUser: UserInfo): Promise<number> {
        return this.progress.ApplyFrame(frame, provider, contextUser);
    }

    /**
     * Durable reconciliation for dropped frames and failed progress saves: re-derives every live,
     * linked enrollment (optionally of one agent) from its graph's rows. Returns how many changed.
     */
    public ReconcileLiveEnrollments(provider: IMetadataProvider, contextUser: UserInfo, agentID?: string): Promise<number> {
        return this.progress.ReconcileLiveEnrollments(provider, contextUser, agentID);
    }

    // ── 4. Goal exits ────────────────────────────────────────────────────────

    /** Exits live enrollments whose goal-exit rules this engagement event satisfies. */
    public HandleEngagementEvent(event: GoalExitEngagementEvent, provider: IMetadataProvider, contextUser: UserInfo): Promise<GoalExitResult> {
        return this.goalExit.HandleEngagementEvent(event, provider, contextUser);
    }

    // ── 5. Funnel ────────────────────────────────────────────────────────────

    /** Per-step and overall enrollment counts for one Flow agent, from one aggregate query. */
    public GetStepFunnelCounts(agentID: string, provider: IMetadataProvider, contextUser: UserInfo): Promise<WorkflowStepFunnelCounts> {
        return GetStepFunnelCounts(agentID, provider, contextUser);
    }
}

/** Copies the state a guarded write produced back onto the caller's instance of the same row. */
function syncEnrollmentState(target: MJWorkflowEnrollmentEntity, source: MJWorkflowEnrollmentEntity): void {
    if (target === source) return;
    target.RootTaskID = source.RootTaskID;
    target.Status = source.Status;
    target.CurrentTaskID = source.CurrentTaskID;
    target.CurrentStepID = source.CurrentStepID;
    target.CurrentStepName = source.CurrentStepName;
    target.CompletedAt = source.CompletedAt;
    target.ExitReason = source.ExitReason;
}

function groupPriorBySubject(rows: ReadonlyArray<PriorEnrollmentRecord>): Map<string, PriorEnrollmentRecord[]> {
    const map = new Map<string, PriorEnrollmentRecord[]>();
    for (const row of rows) {
        const key = SubjectIdentity(row.SubjectRecordID);
        const list = map.get(key);
        if (list) list.push(row);
        else map.set(key, [row]);
    }
    return map;
}

/**
 * The chunk's delivery timestamp: its `PublishedAt` (stable across redeliveries — the cooldown
 * anchor), or the worker's clock when the payload carries none. Exported for tests.
 */
export function DeliveryTimestampMs(payload: Pick<WorkflowEnrollChunkPayload, 'PublishedAt'>, nowMs: number = Date.now()): number {
    const published = Date.parse(payload.PublishedAt ?? '');
    return Number.isFinite(published) ? published : nowMs;
}

/**
 * The cooldown eligibility clock for one subject: uses the subject's `EventAt` when supplied (a list
 * watcher's `__mj_UpdatedAt`), so idle late-commit rescans continue to evaluate cooldown as of the
 * membership change rather than hours later; otherwise uses `deliveryMs`. Exported for tests.
 */
export function SubjectEligibilityTimestampMs(subject: Pick<WorkflowEnrollmentSubject, 'EventAt'>, deliveryMs: number): number {
    if (!subject.EventAt) return deliveryMs;
    const eventMs = Date.parse(subject.EventAt);
    return Number.isFinite(eventMs) ? eventMs : deliveryMs;
}

/** Validates an `EnrollAudience` request; returns every problem found. Exported for tests. */
export function ValidateEnrollAudienceRequest(request: EnrollAudienceRequest, baseKey: string): string[] {
    const problems: string[] = [];
    if (!IsValidUUID(request.AgentID)) problems.push(`AgentID '${request.AgentID}' is not a valid UUID.`);
    if (!IsValidUUID(request.SubjectEntityID)) problems.push(`SubjectEntityID '${request.SubjectEntityID}' is not a valid UUID.`);
    if (request.EnrollmentSource === 'List' && !IsValidUUID(request.SourceListID)) {
        problems.push('EnrollmentSource List requires a valid SourceListID.');
    }
    if (request.SourceListID && !IsValidUUID(request.SourceListID)) problems.push(`SourceListID '${request.SourceListID}' is not a valid UUID.`);
    const keyProblem = ValidateReenrollmentBaseKey(baseKey);
    if (keyProblem) problems.push(keyProblem);
    problems.push(...ValidateEnrollmentConfiguration(request.Configuration));
    if (!Array.isArray(request.Subjects)) {
        problems.push('Subjects must be an array.');
    } else {
        for (const [i, subject] of request.Subjects.entries()) {
            // A blank / whitespace RecordID is REFUSED — never silently dropped and reported as success.
            if (!subject || typeof subject.RecordID !== 'string' || !subject.RecordID.trim()) {
                problems.push(`Subjects[${i}].RecordID must be a non-empty string.`);
                continue;
            }
            const subjectProblem = ValidateEnrollmentSubject(subject);
            if (subjectProblem) problems.push(`Subjects[${i}]: ${subjectProblem}`);
        }
    }
    if (request.ChunkSize !== undefined && !(Number.isInteger(request.ChunkSize) && request.ChunkSize > 0)) {
        problems.push('ChunkSize must be a positive integer.');
    }
    if (request.MaxChunkPayloadBytes !== undefined && !(Number.isInteger(request.MaxChunkPayloadBytes) && request.MaxChunkPayloadBytes > 0)) {
        problems.push('MaxChunkPayloadBytes must be a positive integer.');
    }
    return problems;
}

/**
 * Validates a `workflow.enroll` chunk as it arrives off the wire — the SAME rules the request side
 * applies, so a malformed envelope is refused (and dead-lettered) rather than partially processed.
 */
export function ValidateEnrollChunkPayload(payload: WorkflowEnrollChunkPayload): string[] {
    const problems: string[] = [];
    if (!IsValidUUID(payload.BatchID)) problems.push(`BatchID '${String(payload.BatchID ?? '')}' is not a valid UUID.`);
    if (!IsValidUUID(payload.AgentID)) problems.push(`AgentID '${String(payload.AgentID ?? '')}' is not a valid UUID.`);
    if (!IsValidUUID(payload.SubjectEntityID)) problems.push(`SubjectEntityID '${String(payload.SubjectEntityID ?? '')}' is not a valid UUID.`);
    if (payload.SourceListID !== null && payload.SourceListID !== undefined && !IsValidUUID(payload.SourceListID)) {
        problems.push(`SourceListID '${String(payload.SourceListID)}' is not a valid UUID.`);
    }
    if (payload.EnrollmentSource === 'List' && !IsValidUUID(payload.SourceListID)) problems.push('EnrollmentSource List requires a valid SourceListID.');
    const keyProblem = ValidateReenrollmentBaseKey(payload.BaseReenrollmentKey ?? '');
    if (keyProblem) problems.push(keyProblem);
    problems.push(...ValidateEnrollmentConfiguration(payload.Configuration));
    if (!Array.isArray(payload.Subjects) || payload.Subjects.length === 0) problems.push('Subjects must be a non-empty array.');
    const scope = ParseRequesterScope(payload.RequesterScope);
    if ('Error' in scope) problems.push(scope.Error);
    return problems;
}
