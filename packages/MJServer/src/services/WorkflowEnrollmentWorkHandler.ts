/**
 * @fileoverview Server-side wiring for Flow-agent workflow enrollment.
 *
 * - {@link WorkflowEnrollmentWorkHandler} — the `workflow.enroll` WorkQueue worker. Each message is
 *   one chunk published by `WorkflowEnrollmentService.EnrollAudience`; the handler hands it to
 *   `ProcessEnrollmentChunk`, which is idempotent under redelivery, so a retry is always safe.
 * - {@link WorkflowEnrollmentGoalExitListener} — the EngagementEvent post-persist hook. Every newly
 *   created `MJ: Engagement Events` row saved in this process is evaluated against the live
 *   enrollments of its principal; a matching `GoalExitRules` entry exits the enrollment as
 *   `'Exited Goal'` and cancels its pending/waiting graph work. Machine traffic and visitors who
 *   denied tracking never trigger an exit (enforced inside the service).
 *
 * @module @memberjunction/server
 */
import { BaseEntity, type BaseEntityEvent, type IMetadataProvider, LogError, type UserInfo } from '@memberjunction/core';
import { MJEngagementEventEntity } from '@memberjunction/core-entities';
import { MJEventType, MJGlobal, RegisterClass } from '@memberjunction/global';
import {
    WORKFLOW_ENROLL_TOPIC,
    WorkflowEnrollmentService,
    type ProviderFactory,
    type WorkflowEnrollChunkPayload,
    type WorkflowEnrollmentConfiguration,
    type WorkflowEnrollmentSource,
    type WorkflowEnrollmentSubject,
} from '@memberjunction/task-graph';
import { BaseWorkHandler } from '@memberjunction/work-queue-engine';
import { Outcome, type WorkContext, type WorkJson, type WorkMessage, type WorkOutcome } from '@memberjunction/work-queue-core';
import { Subject, takeUntil } from 'rxjs';

/** The enrollment sources a chunk may carry, as the entity's value list. */
const ENROLLMENT_SOURCES: ReadonlyArray<WorkflowEnrollmentSource> = ['List', 'View', 'Event', 'Manual', 'API'];

/** WorkQueue worker for chunked `workflow.enroll` messages. */
@RegisterClass(BaseWorkHandler, WORKFLOW_ENROLL_TOPIC)
export class WorkflowEnrollmentWorkHandler extends BaseWorkHandler<WorkJson> {
    public override async Handle(message: WorkMessage<WorkJson>, context: WorkContext): Promise<WorkOutcome> {
        const payload = ParseWorkflowEnrollChunkPayload(message.Payload);
        if (!payload) return Outcome.DeadLetter('Invalid workflow.enroll payload.');
        try {
            const result = await WorkflowEnrollmentService.Instance.ProcessEnrollmentChunk(payload, this.Provider, this.ContextUser);
            if (result.Failed.length > 0 && context.Attempt < context.MaxAttempts) {
                // Redelivery is idempotent: already-enrolled subjects are skipped as duplicates and only
                // the failed ones are attempted again.
                return Outcome.Retry(`${result.Failed.length} subject(s) failed in batch ${payload.BatchID}: ${result.Failed[0].ErrorMessage}`);
            }
            return Outcome.Complete();
        } catch (e) {
            const reason = e instanceof Error ? e.message : String(e);
            return context.Attempt < context.MaxAttempts ? Outcome.Retry(reason) : Outcome.DeadLetter(reason);
        }
    }
}

/** Validates and narrows a `workflow.enroll` payload off the wire. Exported for tests. */
export function ParseWorkflowEnrollChunkPayload(raw: WorkJson | undefined): WorkflowEnrollChunkPayload | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const rec = raw as { [key: string]: WorkJson };
    if (rec['Kind'] !== 'Workflow.EnrollChunk' || !Array.isArray(rec['Subjects'])) return null;
    const str = (key: string): string | null => (typeof rec[key] === 'string' ? (rec[key] as string) : null);
    const agentID = str('AgentID');
    const subjectEntityID = str('SubjectEntityID');
    const batchID = str('BatchID');
    const source = ENROLLMENT_SOURCES.find((s) => s === rec['EnrollmentSource']);
    if (!agentID || !subjectEntityID || !batchID || !source) return null;
    return {
        Kind: 'Workflow.EnrollChunk',
        BatchID: batchID,
        ChunkIndex: typeof rec['ChunkIndex'] === 'number' ? rec['ChunkIndex'] : 0,
        ChunkCount: typeof rec['ChunkCount'] === 'number' ? rec['ChunkCount'] : 1,
        AgentID: agentID,
        SubjectEntityID: subjectEntityID,
        EnrollmentSource: source,
        SourceListID: str('SourceListID'),
        BaseReenrollmentKey: str('BaseReenrollmentKey') ?? 'default',
        Configuration: toConfiguration(rec['Configuration']),
        Subjects: (rec['Subjects'] as WorkJson[]).map(toSubject).filter((s): s is WorkflowEnrollmentSubject => s !== null),
        RequestedByUserID: str('RequestedByUserID') ?? '',
        PublishedAt: str('PublishedAt') ?? new Date().toISOString(),
    };
}

function toSubject(raw: WorkJson): WorkflowEnrollmentSubject | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const rec = raw as { [key: string]: WorkJson };
    if (typeof rec['RecordID'] !== 'string' || !rec['RecordID'].trim()) return null;
    const inputs = rec['ContextInputs'];
    return {
        RecordID: rec['RecordID'],
        ...(typeof rec['ReenrollmentKey'] === 'string' ? { ReenrollmentKey: rec['ReenrollmentKey'] } : {}),
        ...(inputs && typeof inputs === 'object' && !Array.isArray(inputs) ? { ContextInputs: { ...inputs } } : {}),
    };
}

/** The configuration bag travels as JSON; it is re-validated by the policy resolver on use. */
function toConfiguration(raw: WorkJson | undefined): WorkflowEnrollmentConfiguration | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    return JSON.parse(JSON.stringify(raw)) as WorkflowEnrollmentConfiguration;
}

/**
 * Post-persist goal-exit hook for `MJ: Engagement Events`. Listens for completed `create` saves in
 * this process and evaluates them off the save's critical path — the event row is already durable,
 * and a slow or failing evaluation must never fail or delay ingestion.
 */
export class WorkflowEnrollmentGoalExitListener {
    private stop$: Subject<void> | null = null;
    private providerPromise: Promise<IMetadataProvider> | null = null;

    public constructor(
        private readonly providerFactory: ProviderFactory,
        private readonly contextUser: UserInfo,
    ) {}

    /** Starts listening (idempotent). */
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
                void this.evaluate(entityEvent.baseEntity, entityEvent.provider);
            });
    }

    /** Stops listening. */
    public Stop(): void {
        this.stop$?.next();
        this.stop$?.complete();
        this.stop$ = null;
    }

    private async evaluate(engagement: MJEngagementEventEntity, eventProvider: IMetadataProvider | undefined): Promise<void> {
        try {
            const provider = eventProvider ?? (await this.sharedProvider());
            const result = await WorkflowEnrollmentService.Instance.HandleEngagementEvent(engagement, provider, this.contextUser);
            for (const failure of result.Failures) {
                LogError(`[WorkflowEnrollmentGoalExit] Enrollment ${failure.EnrollmentID}: ${failure.ErrorMessage}`);
            }
        } catch (e) {
            LogError(`[WorkflowEnrollmentGoalExit] Event ${engagement.ID} not evaluated: ${e instanceof Error ? e.message : String(e)}`);
        }
    }

    /** One provider for the listener's lifetime — events are high-volume, providers are not free. */
    private sharedProvider(): Promise<IMetadataProvider> {
        this.providerPromise ??= this.providerFactory.CreateProvider();
        return this.providerPromise;
    }
}
