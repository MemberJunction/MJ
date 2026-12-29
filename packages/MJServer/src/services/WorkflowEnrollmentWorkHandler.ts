/**
 * @fileoverview Server-side wiring for Flow-agent workflow enrollment.
 *
 * - {@link WorkflowEnrollmentWorkHandler} — the `workflow.enroll` WorkQueue worker. Each message is
 *   one chunk published by `WorkflowEnrollmentService.EnrollAudience`; the handler hands it to
 *   `ProcessEnrollmentChunk`, which is idempotent under redelivery, so a retry is always safe. The
 *   chunk's `RequesterScope` (the originating request's API-key restrictions) is validated strictly
 *   here and re-stamped on the requester by the service. Infrastructure failures while resolving or
 *   authorizing the requester are RETRYABLE; only authoritative answers (no such user, inactive,
 *   denied) dead-letter at once.
 *   Outcomes follow the failure class: a malformed envelope or a PERMANENT subject failure (invalid
 *   subject, unknown/inactive/unauthorized requester, agent that cannot run) dead-letters at once;
 *   TRANSIENT failures retry until `MaxAttempts` and then dead-letter — a chunk with failures is
 *   never acknowledged as complete.
 * - {@link WorkflowEnrollmentGoalExitListener} — the EngagementEvent post-persist hook. Every newly
 *   created `MJ: Engagement Events` row saved in this process is evaluated against the live
 *   enrollments of its principal; a matching `GoalExitRules` entry exits the enrollment as
 *   `'Exited Goal'` and cancels its pending/waiting graph work. Machine traffic and visitors whose
 *   consent is denied or unverifiable never trigger an exit (enforced inside the service). The
 *   listener owns its lifecycle: it registers with `ShutdownRegistry`, tracks in-flight evaluations
 *   and drains them on `Stop()`, and mints (and releases) one provider per evaluation.
 *
 * @module @memberjunction/server
 */
import { BaseEntity, type BaseEntityEvent, type IMetadataProvider, LogError, type UserInfo } from '@memberjunction/core';
import { MJEngagementEventEntity } from '@memberjunction/core-entities';
import { IsValidUUID, MJEventType, MJGlobal, RegisterClass, ShutdownRegistry, type IShutdownable } from '@memberjunction/global';
import {
    ParseRequesterScope,
    ValidateEnrollChunkPayload,
    ValidateEnrollmentConfiguration,
    ValidateEnrollmentSubject,
    WORKFLOW_ENROLL_TOPIC,
    WorkflowEnrollmentService,
    type ProviderFactory,
    type WorkflowEnrollChunkPayload,
    type WorkflowEnrollChunkResult,
    type WorkflowEnrollmentConfiguration,
    type WorkflowEnrollmentSource,
    type WorkflowEnrollmentSubject,
    type WorkflowGoalExitRule,
    type WorkflowReenrollmentPolicy,
} from '@memberjunction/task-graph';
import { BaseWorkHandler } from '@memberjunction/work-queue-engine';
import { Outcome, type WorkContext, type WorkJson, type WorkMessage, type WorkOutcome } from '@memberjunction/work-queue-core';
import { Subject, takeUntil } from 'rxjs';

/** The enrollment sources a chunk may carry, as the entity's value list. */
const ENROLLMENT_SOURCES: ReadonlyArray<WorkflowEnrollmentSource> = ['List', 'View', 'Event', 'Manual', 'API'];

/** The re-enrollment policies a chunk's configuration may carry. */
const REENROLLMENT_POLICIES: ReadonlyArray<WorkflowReenrollmentPolicy> = ['Once', 'Cooldown', 'Multiple'];

/** Failures quoted in a retry / dead-letter reason (the full list is in the worker log). */
const MAX_REASON_FAILURES = 3;

/** WorkQueue worker for chunked `workflow.enroll` messages. */
@RegisterClass(BaseWorkHandler, WORKFLOW_ENROLL_TOPIC)
export class WorkflowEnrollmentWorkHandler extends BaseWorkHandler<WorkJson> {
    public override async Handle(message: WorkMessage<WorkJson>, context: WorkContext): Promise<WorkOutcome> {
        const parsed = ParseWorkflowEnrollChunkPayload(message.Payload);
        if ('Error' in parsed) return Outcome.DeadLetter(`Invalid workflow.enroll payload: ${parsed.Error}`);
        try {
            const result = await WorkflowEnrollmentService.Instance.ProcessEnrollmentChunk(parsed.Payload, this.Provider, this.ContextUser);
            return EnrollmentChunkOutcome(result, parsed.Payload.BatchID, context);
        } catch (e) {
            const reason = e instanceof Error ? e.message : String(e);
            return context.Attempt < context.MaxAttempts ? Outcome.Retry(reason) : Outcome.DeadLetter(reason);
        }
    }
}

/**
 * Decides a chunk's queue outcome from its per-subject results. Exported for tests.
 *
 * - no failures → `Complete`
 * - transient failures and attempts left → `Retry` (redelivery is idempotent: enrolled subjects are
 *   skipped as duplicates, unlinked ones are resumed, only failures are attempted again)
 * - only permanent failures, or attempts exhausted → `DeadLetter`
 */
export function EnrollmentChunkOutcome(result: WorkflowEnrollChunkResult, batchID: string, context: Pick<WorkContext, 'Attempt' | 'MaxAttempts'>): WorkOutcome {
    if (result.Failed.length === 0) return Outcome.Complete();
    const transient = result.Failed.filter((f) => f.Retryable);
    const permanent = result.Failed.filter((f) => !f.Retryable);
    const quote = (list: WorkflowEnrollChunkResult['Failed']): string =>
        list.slice(0, MAX_REASON_FAILURES).map((f) => `${f.RecordID || '(no record)'}: ${f.ErrorMessage}`).join('; ');
    if (transient.length > 0 && context.Attempt < context.MaxAttempts) {
        return Outcome.Retry(`${transient.length} subject(s) failed transiently in batch ${batchID}: ${quote(transient)}`);
    }
    const parts: string[] = [];
    if (permanent.length > 0) parts.push(`${permanent.length} permanent failure(s): ${quote(permanent)}`);
    if (transient.length > 0) parts.push(`${transient.length} transient failure(s) after ${context.Attempt} attempt(s): ${quote(transient)}`);
    return Outcome.DeadLetter(`workflow.enroll batch ${batchID} — ${parts.join(' | ')}`);
}

type WorkRecord = { [key: string]: WorkJson };

function asRecord(raw: WorkJson | undefined): WorkRecord | null {
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
}

/**
 * Validates and narrows a `workflow.enroll` payload off the wire. STRICT: every identifier must be a
 * UUID, `PublishedAt` (the cooldown anchor) must be a timestamp, `Subjects` must be a non-empty array
 * of well-formed subjects, and the configuration must pass the same rules `EnrollAudience` applies —
 * otherwise the whole envelope is refused (the handler dead-letters it) rather than silently
 * dropping the parts that do not parse. Exported for tests.
 */
export function ParseWorkflowEnrollChunkPayload(raw: WorkJson | undefined): { Payload: WorkflowEnrollChunkPayload } | { Error: string } {
    const rec = asRecord(raw);
    if (!rec) return { Error: 'payload is not a JSON object.' };
    if (rec['Kind'] !== 'Workflow.EnrollChunk') return { Error: `Kind '${String(rec['Kind'])}' is not 'Workflow.EnrollChunk'.` };
    const str = (key: string): string | null => {
        const value = rec[key];
        return typeof value === 'string' ? value : null;
    };
    const source = ENROLLMENT_SOURCES.find((s) => s === rec['EnrollmentSource']);
    if (!source) return { Error: `EnrollmentSource '${String(rec['EnrollmentSource'])}' is not one of ${ENROLLMENT_SOURCES.join(', ')}.` };
    for (const key of ['BatchID', 'AgentID', 'SubjectEntityID', 'RequestedByUserID']) {
        if (!IsValidUUID(str(key))) return { Error: `${key} '${String(rec[key] ?? '')}' is not a valid UUID.` };
    }
    const sourceListID = rec['SourceListID'] === null || rec['SourceListID'] === undefined ? null : str('SourceListID');
    if (rec['SourceListID'] !== null && rec['SourceListID'] !== undefined && !IsValidUUID(sourceListID)) {
        return { Error: `SourceListID '${String(rec['SourceListID'])}' is not a valid UUID.` };
    }
    const publishedAt = str('PublishedAt');
    if (!publishedAt || !Number.isFinite(Date.parse(publishedAt))) return { Error: 'PublishedAt must be an ISO timestamp.' };
    const subjectsRaw = rec['Subjects'];
    if (!Array.isArray(subjectsRaw) || subjectsRaw.length === 0) return { Error: 'Subjects must be a non-empty array.' };
    const subjects: WorkflowEnrollmentSubject[] = [];
    for (const [i, entry] of subjectsRaw.entries()) {
        const subject = toSubject(entry);
        if ('Error' in subject) return { Error: `Subjects[${i}]: ${subject.Error}` };
        subjects.push(subject.Subject);
    }
    const parsedConfiguration = toConfiguration(rec['Configuration']);
    if (parsedConfiguration !== null && 'Error' in parsedConfiguration) return { Error: `Configuration: ${parsedConfiguration.Error}` };
    const configuration: WorkflowEnrollmentConfiguration | null = parsedConfiguration === null || 'Error' in parsedConfiguration ? null : parsedConfiguration.Configuration;
    // The request's carried restrictions (API-key row filters / acting context): an unrecognized or
    // malformed scope refuses the whole chunk — it must never run with fewer restrictions than requested.
    const requesterScope = ParseRequesterScope(rec['RequesterScope']);
    if ('Error' in requesterScope) return { Error: requesterScope.Error };
    const chunkIndex = rec['ChunkIndex'];
    const chunkCount = rec['ChunkCount'];
    const payload: WorkflowEnrollChunkPayload = {
        Kind: 'Workflow.EnrollChunk',
        BatchID: str('BatchID') ?? '',
        ChunkIndex: typeof chunkIndex === 'number' && Number.isInteger(chunkIndex) && chunkIndex >= 0 ? chunkIndex : 0,
        ChunkCount: typeof chunkCount === 'number' && Number.isInteger(chunkCount) && chunkCount > 0 ? chunkCount : 1,
        AgentID: str('AgentID') ?? '',
        SubjectEntityID: str('SubjectEntityID') ?? '',
        EnrollmentSource: source,
        SourceListID: sourceListID,
        BaseReenrollmentKey: str('BaseReenrollmentKey') ?? '',
        Configuration: configuration,
        Subjects: subjects,
        RequestedByUserID: str('RequestedByUserID') ?? '',
        RequesterScope: requesterScope.Scope,
        PublishedAt: publishedAt,
    };
    const problems = ValidateEnrollChunkPayload(payload);
    return problems.length > 0 ? { Error: problems.join(' ') } : { Payload: payload };
}

function toSubject(raw: WorkJson): { Subject: WorkflowEnrollmentSubject } | { Error: string } {
    const rec = asRecord(raw);
    if (!rec) return { Error: 'not a JSON object.' };
    const recordID = rec['RecordID'];
    if (typeof recordID !== 'string') return { Error: 'RecordID must be a string.' };
    const key = rec['ReenrollmentKey'];
    if (key !== undefined && typeof key !== 'string') return { Error: 'ReenrollmentKey must be a string.' };
    const eventID = rec['EnrollmentEventID'];
    if (eventID !== undefined && typeof eventID !== 'string') return { Error: 'EnrollmentEventID must be a string.' };
    const deliveryID = rec['DeliveryID'];
    if (deliveryID !== undefined && typeof deliveryID !== 'string') return { Error: 'DeliveryID must be a string.' };
    const eventAt = rec['EventAt'];
    if (eventAt !== undefined && typeof eventAt !== 'string') return { Error: 'EventAt must be a string.' };
    const inputs = rec['ContextInputs'];
    if (inputs !== undefined && !asRecord(inputs)) return { Error: 'ContextInputs must be a JSON object.' };
    const inputRecord = asRecord(inputs);
    const subject: WorkflowEnrollmentSubject = {
        RecordID: recordID,
        ...(typeof key === 'string' ? { ReenrollmentKey: key } : {}),
        ...(typeof eventID === 'string' ? { EnrollmentEventID: eventID } : {}),
        ...(typeof deliveryID === 'string' ? { DeliveryID: deliveryID } : {}),
        ...(typeof eventAt === 'string' ? { EventAt: eventAt } : {}),
        ...(inputRecord ? { ContextInputs: { ...inputRecord } } : {}),
    };
    const problem = ValidateEnrollmentSubject(subject);
    return problem ? { Error: problem } : { Subject: subject };
}

/** Narrows the configuration bag field by field — never a blind cast of wire JSON to the contract. */
function toConfiguration(raw: WorkJson | undefined): { Configuration: WorkflowEnrollmentConfiguration } | { Error: string } | null {
    if (raw === null || raw === undefined) return null;
    const rec = asRecord(raw);
    if (!rec) return { Error: 'must be a JSON object or null.' };
    const config: WorkflowEnrollmentConfiguration = {};
    const policy = rec['ReenrollmentPolicy'];
    if (policy !== undefined) {
        const known = REENROLLMENT_POLICIES.find((p) => p === policy);
        if (!known) return { Error: `ReenrollmentPolicy '${String(policy)}' is not one of ${REENROLLMENT_POLICIES.join(', ')}.` };
        config.ReenrollmentPolicy = known;
    }
    const hours = rec['CooldownHours'];
    if (hours !== undefined) {
        if (typeof hours !== 'number') return { Error: 'CooldownHours must be a number.' };
        config.CooldownHours = hours;
    }
    const rules = rec['GoalExitRules'];
    if (rules !== undefined) {
        if (!Array.isArray(rules)) return { Error: 'GoalExitRules must be an array.' };
        const parsedRules: WorkflowGoalExitRule[] = [];
        for (const [i, ruleRaw] of rules.entries()) {
            const rule = asRecord(ruleRaw);
            if (!rule) return { Error: `GoalExitRules[${i}] must be a JSON object.` };
            const parsedRule: WorkflowGoalExitRule = {};
            for (const field of ['EventType', 'SourceEntityID', 'SourceRecordID', 'ExitReason'] as const) {
                const value = rule[field];
                if (value === undefined || value === null) continue;
                if (typeof value !== 'string') return { Error: `GoalExitRules[${i}].${field} must be a string.` };
                parsedRule[field] = value;
            }
            parsedRules.push(parsedRule);
        }
        config.GoalExitRules = parsedRules;
    }
    for (const bag of ['ContextInputs', 'CorrelationData', 'Custom'] as const) {
        const value = rec[bag];
        if (value === undefined) continue;
        const bagRecord = asRecord(value);
        if (!bagRecord) return { Error: `${bag} must be a JSON object.` };
        config[bag] = { ...bagRecord };
    }
    const problems = ValidateEnrollmentConfiguration(config);
    return problems.length > 0 ? { Error: problems.join(' ') } : { Configuration: config };
}

/** A provider factory that can also release what it minted (MJServer's WorkQueue provider source). */
export interface ReleasableProviderFactory extends ProviderFactory {
    ReleaseProvider?(provider: IMetadataProvider): Promise<void>;
}

/**
 * Post-persist goal-exit hook for `MJ: Engagement Events`. Listens for completed `create` saves in
 * this process and evaluates them off the save's critical path — the event row is already durable,
 * and a slow or failing evaluation must never fail or delay ingestion.
 *
 * Runs on EVERY server node (API-only replicas included — that is where most engagement events are
 * saved). Each evaluation mints its own provider from the factory and releases it afterwards, so a
 * transient factory failure affects one event, never every event after it.
 */
export class WorkflowEnrollmentGoalExitListener implements IShutdownable {
    public readonly ShutdownName = 'WorkflowEnrollmentGoalExitListener';
    private stop$: Subject<void> | null = null;
    private readonly inFlight = new Set<Promise<void>>();

    public constructor(
        private readonly providerFactory: ReleasableProviderFactory,
        private readonly contextUser: UserInfo,
    ) {}

    /** Whether the listener is subscribed. */
    public get IsRunning(): boolean {
        return this.stop$ !== null;
    }

    /** Evaluations started and not yet finished. */
    public get InFlightCount(): number {
        return this.inFlight.size;
    }

    /** Starts listening (idempotent) and registers for graceful shutdown. */
    public Start(): void {
        if (this.stop$) return;
        this.stop$ = new Subject<void>();
        MJGlobal.Instance.GetEventListener(false)
            .pipe(takeUntil(this.stop$))
            .subscribe((event) => {
                if (event.event !== MJEventType.ComponentEvent || event.eventCode !== BaseEntity.BaseEventCode) return;
                const entityEvent = event.args as BaseEntityEvent | null;
                if (entityEvent?.type !== 'save' || entityEvent.saveSubType !== 'create') return;
                if (!(entityEvent.baseEntity instanceof MJEngagementEventEntity)) return;
                this.track(this.evaluate(entityEvent.baseEntity));
            });
        ShutdownRegistry.Instance.Register(this);
    }

    /** Stops listening, then waits for every in-flight evaluation to finish. Idempotent. */
    public async Stop(): Promise<void> {
        if (this.stop$) {
            this.stop$.next();
            this.stop$.complete();
            this.stop$ = null;
            ShutdownRegistry.Instance.Unregister(this);
        }
        await this.Drain();
    }

    /** `ShutdownRegistry` hook. */
    public Shutdown(): Promise<void> {
        return this.Stop();
    }

    /** Resolves once every evaluation started so far has finished (graceful shutdown, tests). */
    public async Drain(): Promise<void> {
        while (this.inFlight.size > 0) {
            await Promise.allSettled(Array.from(this.inFlight));
        }
    }

    private track(work: Promise<void>): void {
        // `evaluate` never rejects by design; the catch only guarantees an unexpected throw can
        // never surface as an unhandled rejection from an event-bus callback.
        const tracked = work.catch((e: unknown) => {
            LogError(`[WorkflowEnrollmentGoalExit] Evaluation failed unexpectedly: ${e instanceof Error ? e.message : String(e)}`);
        });
        this.inFlight.add(tracked);
        void tracked.finally(() => this.inFlight.delete(tracked));
    }

    private async evaluate(engagement: MJEngagementEventEntity): Promise<void> {
        let provider: IMetadataProvider | null = null;
        try {
            provider = await this.providerFactory.CreateProvider();
            const result = await WorkflowEnrollmentService.Instance.HandleEngagementEvent(engagement, provider, this.contextUser);
            for (const failure of result.Failures) {
                LogError(`[WorkflowEnrollmentGoalExit] Enrollment ${failure.EnrollmentID}: ${failure.ErrorMessage}`);
            }
        } catch (e) {
            LogError(`[WorkflowEnrollmentGoalExit] Event ${describeEvent(engagement)} not evaluated: ${e instanceof Error ? e.message : String(e)}`);
        } finally {
            if (provider && this.providerFactory.ReleaseProvider) {
                await this.providerFactory.ReleaseProvider(provider).catch((e: unknown) =>
                    LogError(`[WorkflowEnrollmentGoalExit] Releasing provider failed: ${e instanceof Error ? e.message : String(e)}`),
                );
            }
        }
    }
}

/** The event's ID for a log line — never throws, even for an entity whose fields are not loaded. */
function describeEvent(engagement: MJEngagementEventEntity): string {
    try {
        return engagement.ID ?? '(unsaved)';
    } catch {
        return '(unreadable)';
    }
}
