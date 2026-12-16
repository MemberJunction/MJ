/**
 * @fileoverview Flow-agent workflow enrollment — the journey layer on top of task graphs.
 *
 * One enrollment = one subject record (a contact, a member, an account) running through one Flow
 * AI Agent, as exactly one durable root task graph. This service owns the whole lifecycle:
 *
 * 1. **{@link WorkflowEnrollmentService.EnrollAudience}** — validates the request, collapses
 *    in-request duplicates, splits the audience into chunks and publishes one `workflow.enroll`
 *    WorkQueue message per chunk through {@link TaskGraphQueueRegistry} (the host-registered
 *    publisher seam, so this package never depends on the WorkQueue engine or on MJServer).
 * 2. **{@link WorkflowEnrollmentService.ProcessEnrollmentChunk}** — the worker side: loads prior
 *    rows for the whole chunk in one query, applies the re-enrollment policy per subject, inserts
 *    the enrollment (a unique-constraint collision from a concurrent chunk or host is a dedup
 *    outcome, never a failure), starts its root graph and links it.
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
import { type IMetadataProvider, LogError, type UserInfo } from '@memberjunction/core';
import type { MJWorkflowEnrollmentEntity } from '@memberjunction/core-entities';
import { BaseSingleton, IsValidUUID } from '@memberjunction/global';
import { ResolveServiceUser, TaskGraphQueueRegistry, type TaskGraphWorkQueuePublishRequest } from './queue-dispatch';
import type { TaskGraphFrame } from './types';
import { GetStepFunnelCounts } from './WorkflowEnrollmentFunnel';
import { TaskGraphServiceEnrollmentCanceller, WorkflowEnrollmentGoalExitHook } from './WorkflowEnrollmentGoalExit';
import { FlowAgentEnrollmentGraphStarter } from './WorkflowEnrollmentGraphStarter';
import { WorkflowEnrollmentProgressSync } from './WorkflowEnrollmentProgress';
import {
    ChunkItems,
    DedupeSubjects,
    EvaluateReenrollment,
    IsUniqueConstraintViolation,
    ResolveReenrollmentPolicy,
    SubjectIdentity,
    ValidateEnrollmentConfiguration,
    ValidateReenrollmentBaseKey,
    type EffectiveReenrollmentPolicy,
} from './workflow-enrollment-policy';
import { LoadPriorEnrollments, SaveEnrollment, WORKFLOW_ENROLLMENTS_ENTITY, type PriorEnrollmentRecord } from './workflow-enrollment-store';
import {
    DEFAULT_ENROLLMENT_CHUNK_SIZE,
    DEFAULT_REENROLLMENT_BASE_KEY,
    WORKFLOW_ENROLL_TOPIC,
    type EnrollAudienceRequest,
    type EnrollAudienceResult,
    type GoalExitEngagementEvent,
    type GoalExitResult,
    type WorkflowEnrollChunkPayload,
    type WorkflowEnrollChunkResult,
    type WorkflowEnrollmentGraphCanceller,
    type WorkflowEnrollmentGraphStarter,
    type WorkflowEnrollmentSubject,
    type WorkflowStepFunnelCounts,
} from './workflow-enrollment-types';

/** `SubjectRecordID` column width (NVARCHAR(450)). */
const MAX_SUBJECT_RECORD_ID_LENGTH = 450;

/** Per-chunk state threaded through subject processing. */
interface ChunkContext {
    Payload: WorkflowEnrollChunkPayload;
    Policy: EffectiveReenrollmentPolicy;
    PriorBySubject: Map<string, PriorEnrollmentRecord[]>;
    NowMs: number;
    Provider: IMetadataProvider;
    ServiceUser: UserInfo;
    Result: WorkflowEnrollChunkResult;
}

/** Process-wide workflow enrollment service. */
export class WorkflowEnrollmentService extends BaseSingleton<WorkflowEnrollmentService> {
    private graphStarter: WorkflowEnrollmentGraphStarter | null = null;
    private graphCanceller: WorkflowEnrollmentGraphCanceller | null = null;
    private readonly progress = new WorkflowEnrollmentProgressSync();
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

    /** Progress sync used by {@link ApplyGraphFrame} and graph linking. */
    public get Progress(): WorkflowEnrollmentProgressSync {
        return this.progress;
    }

    /** Clears registered seams and in-memory caches (test isolation). */
    public ResetState(): void {
        this.graphStarter = null;
        this.graphCanceller = null;
        this.progress.ResetState();
    }

    // ── 1. Enroll ────────────────────────────────────────────────────────────

    /**
     * Enrolls an audience: dispatches chunked `workflow.enroll` WorkQueue jobs and returns
     * `{ BatchID, QueuedCount }` immediately. De-duplication against existing enrollments, by
     * `(AgentID, SubjectEntityID, SubjectRecordID, ReenrollmentKey)` under the configured
     * `ReenrollmentPolicy`, happens in the worker where it is race-safe.
     */
    public async EnrollAudience(request: EnrollAudienceRequest): Promise<EnrollAudienceResult> {
        const batchID = request.BatchID && IsValidUUID(request.BatchID) ? request.BatchID : randomUUID();
        const empty: EnrollAudienceResult = { Success: true, BatchID: batchID, QueuedCount: 0, ChunkCount: 0, DuplicateInRequestCount: 0, WorkItemIDs: [] };
        const baseKey = request.ReenrollmentKey?.trim() || DEFAULT_REENROLLMENT_BASE_KEY;
        const problems = ValidateEnrollAudienceRequest(request, baseKey);
        if (problems.length > 0) return { ...empty, Success: false, ErrorMessage: problems.join(' ') };

        const { Unique: subjects, DuplicateCount } = DedupeSubjects(request.Subjects, baseKey);
        if (subjects.length === 0) return { ...empty, DuplicateInRequestCount: DuplicateCount };

        const chunks = ChunkItems(subjects, request.ChunkSize ?? DEFAULT_ENROLLMENT_CHUNK_SIZE);
        const publishRequests = chunks.map((chunk, i) => this.buildChunkRequest(request, batchID, baseKey, chunk, i, chunks.length));
        try {
            const published = await TaskGraphQueueRegistry.Instance.PublishWithRetry(publishRequests, request.ContextUser, request.Provider);
            return {
                ...empty,
                QueuedCount: subjects.length,
                ChunkCount: chunks.length,
                DuplicateInRequestCount: DuplicateCount,
                WorkItemIDs: published.map((p) => p.WorkItemId),
            };
        } catch (e) {
            const message = e instanceof Error ? e.message : String(e);
            LogError(`[WorkflowEnrollmentService] Publishing enrollment batch ${batchID} failed: ${message}`);
            return { ...empty, Success: false, DuplicateInRequestCount: DuplicateCount, ErrorMessage: message };
        }
    }

    private buildChunkRequest(
        request: EnrollAudienceRequest,
        batchID: string,
        baseKey: string,
        subjects: WorkflowEnrollmentSubject[],
        chunkIndex: number,
        chunkCount: number,
    ): TaskGraphWorkQueuePublishRequest<WorkflowEnrollChunkPayload> {
        return {
            Topic: WORKFLOW_ENROLL_TOPIC,
            HandlerKey: WORKFLOW_ENROLL_TOPIC,
            CorrelationId: batchID,
            IdempotencyKey: `${WORKFLOW_ENROLL_TOPIC}:${batchID}:${chunkIndex}`,
            SubjectType: 'MJ: AI Agents',
            SubjectId: request.AgentID,
            Payload: {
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
                PublishedAt: new Date().toISOString(),
            },
        };
    }

    // ── 2. Worker ────────────────────────────────────────────────────────────

    /**
     * Processes one `workflow.enroll` chunk. Idempotent under redelivery: a subject already enrolled
     * under the derived key is skipped as `DuplicateKey`, and an insert that loses a race to a
     * concurrent chunk or host is skipped as `ConcurrentInsert`.
     */
    public async ProcessEnrollmentChunk(payload: WorkflowEnrollChunkPayload, provider: IMetadataProvider, contextUser: UserInfo): Promise<WorkflowEnrollChunkResult> {
        const serviceUser = ResolveServiceUser(contextUser);
        const result: WorkflowEnrollChunkResult = { EnrolledIDs: [], Skipped: [], Failed: [], StartedGraphCount: 0 };
        const prior = await LoadPriorEnrollments(provider, serviceUser, payload.AgentID, payload.SubjectEntityID, payload.Subjects.map((s) => s.RecordID));
        const ctx: ChunkContext = {
            Payload: payload,
            Policy: ResolveReenrollmentPolicy(payload.Configuration),
            PriorBySubject: groupPriorBySubject(prior),
            NowMs: Date.now(),
            Provider: provider,
            ServiceUser: serviceUser,
            Result: result,
        };
        for (const subject of payload.Subjects) {
            await this.enrollSubject(subject, ctx);
        }
        return result;
    }

    private async enrollSubject(subject: WorkflowEnrollmentSubject, ctx: ChunkContext): Promise<void> {
        const baseKey = subject.ReenrollmentKey?.trim() || ctx.Payload.BaseReenrollmentKey;
        const priorRows = ctx.PriorBySubject.get(SubjectIdentity(subject.RecordID)) ?? [];
        const decision = EvaluateReenrollment(ctx.Policy, priorRows, baseKey, ctx.NowMs, ctx.Payload.BatchID);
        if (decision.Outcome === 'Skip') {
            ctx.Result.Skipped.push({ RecordID: subject.RecordID, Reason: decision.Reason });
            return;
        }
        const enrollment = await this.insertEnrollment(subject, decision.ReenrollmentKey, ctx);
        if (!enrollment) return;
        ctx.Result.EnrolledIDs.push(enrollment.ID);
        // Later subjects in this chunk see this row, so a chunk repeating a subject under the same
        // base key (possible across per-subject keys) is still deduplicated in-process.
        priorRows.push({ ID: enrollment.ID, SubjectRecordID: enrollment.SubjectRecordID, Status: 'Active', ReenrollmentKey: enrollment.ReenrollmentKey, EnrolledAt: enrollment.EnrolledAt, CompletedAt: null });
        ctx.PriorBySubject.set(SubjectIdentity(subject.RecordID), priorRows);
        if (await this.startGraph(enrollment, subject, ctx)) ctx.Result.StartedGraphCount++;
    }

    private async insertEnrollment(subject: WorkflowEnrollmentSubject, key: string, ctx: ChunkContext): Promise<MJWorkflowEnrollmentEntity | null> {
        const p = ctx.Payload;
        const enrollment = await ctx.Provider.GetEntityObject<MJWorkflowEnrollmentEntity>(WORKFLOW_ENROLLMENTS_ENTITY, ctx.ServiceUser);
        enrollment.NewRecord();
        enrollment.AgentID = p.AgentID;
        enrollment.SubjectEntityID = p.SubjectEntityID;
        enrollment.SubjectRecordID = subject.RecordID;
        enrollment.EnrollmentSource = p.EnrollmentSource;
        enrollment.SourceListID = p.SourceListID;
        enrollment.Status = 'Active';
        enrollment.ReenrollmentKey = key;
        enrollment.Configuration = p.Configuration ? JSON.stringify(p.Configuration) : null;
        enrollment.EnrolledAt = new Date(ctx.NowMs);
        const saved = await SaveEnrollment(enrollment);
        if (saved.Success) return enrollment;
        if (IsUniqueConstraintViolation(saved.ErrorMessage)) {
            ctx.Result.Skipped.push({ RecordID: subject.RecordID, Reason: 'ConcurrentInsert' });
        } else {
            ctx.Result.Failed.push({ RecordID: subject.RecordID, ErrorMessage: saved.ErrorMessage ?? 'Save failed.' });
        }
        return null;
    }

    /** Starts and links the enrollment's root graph; a start failure settles the enrollment as Failed. */
    private async startGraph(enrollment: MJWorkflowEnrollmentEntity, subject: WorkflowEnrollmentSubject, ctx: ChunkContext): Promise<boolean> {
        const contextInputs = { ...(ctx.Payload.Configuration?.ContextInputs ?? {}), ...(subject.ContextInputs ?? {}) };
        let started: { Success: boolean; RootTaskID?: string; ErrorMessage?: string };
        try {
            started = await this.GraphStarter.StartEnrollmentGraph({ Enrollment: enrollment, ContextInputs: contextInputs, Provider: ctx.Provider, ContextUser: ctx.ServiceUser });
        } catch (e) {
            started = { Success: false, ErrorMessage: e instanceof Error ? e.message : String(e) };
        }
        if (started.Success && started.RootTaskID) {
            return this.LinkEnrollmentToGraph(enrollment, started.RootTaskID, ctx.Provider, ctx.ServiceUser);
        }
        enrollment.Status = 'Failed';
        enrollment.CompletedAt = new Date();
        enrollment.ExitReason = `Workflow could not start: ${started.ErrorMessage ?? 'unknown error'}`.slice(0, MAX_EXIT_REASON_CHARS);
        await SaveEnrollment(enrollment);
        ctx.Result.Failed.push({ RecordID: subject.RecordID, ErrorMessage: started.ErrorMessage ?? 'Graph start failed.' });
        return false;
    }

    // ── 3. Progress ──────────────────────────────────────────────────────────

    /**
     * Links an enrollment to its root graph, then reconciles from the graph's rows — the graph may
     * already have started (or parked on a Wait) before this link was written, and its earlier frames
     * found no enrollment to update.
     */
    public async LinkEnrollmentToGraph(enrollment: MJWorkflowEnrollmentEntity, rootTaskID: string, provider: IMetadataProvider, contextUser: UserInfo): Promise<boolean> {
        enrollment.RootTaskID = rootTaskID;
        const saved = await SaveEnrollment(enrollment);
        if (!saved.Success) {
            LogError(`[WorkflowEnrollmentService] Could not link enrollment ${enrollment.ID} to graph ${rootTaskID}: ${saved.ErrorMessage}`);
            return false;
        }
        this.progress.MarkLinked(rootTaskID);
        try {
            await this.progress.ReconcileFromGraph(enrollment, provider, contextUser);
        } catch (e) {
            LogError(`[WorkflowEnrollmentService] Reconcile after link failed for ${enrollment.ID}: ${e instanceof Error ? e.message : String(e)}`);
        }
        return true;
    }

    /** Applies one dispatcher frame to the enrollments owning its graph. Returns how many changed. */
    public ApplyGraphFrame(frame: TaskGraphFrame, provider: IMetadataProvider, contextUser: UserInfo): Promise<number> {
        return this.progress.ApplyFrame(frame, provider, contextUser);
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

/** `ExitReason` column width (NVARCHAR(500)). */
const MAX_EXIT_REASON_CHARS = 500;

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
    for (const subject of request.Subjects) {
        if (subject.RecordID && subject.RecordID.trim().length > MAX_SUBJECT_RECORD_ID_LENGTH) {
            problems.push(`SubjectRecordID '${subject.RecordID.slice(0, 40)}…' exceeds ${MAX_SUBJECT_RECORD_ID_LENGTH} characters.`);
        }
        const subjectKeyProblem = subject.ReenrollmentKey !== undefined ? ValidateReenrollmentBaseKey(subject.ReenrollmentKey) : null;
        if (subjectKeyProblem) problems.push(subjectKeyProblem);
    }
    if (request.ChunkSize !== undefined && !(Number.isInteger(request.ChunkSize) && request.ChunkSize > 0)) {
        problems.push('ChunkSize must be a positive integer.');
    }
    return problems;
}
