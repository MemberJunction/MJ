/**
 * `workflow.enroll` WorkQueue worker + EngagementEvent goal-exit listener wiring.
 *
 * The enrollment rules themselves are covered in `@memberjunction/task-graph`; these specs pin the
 * server seam: payload validation off the wire, retry/dead-letter outcomes, and that only a newly
 * CREATED engagement event reaches the goal-exit hook.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BaseEntity, BaseEntityEvent, type IMetadataProvider, UserInfo } from '@memberjunction/core';
import { MJEngagementEventEntity } from '@memberjunction/core-entities';
import { MJEventType, MJGlobal } from '@memberjunction/global';
import { WorkflowEnrollmentService, type GoalExitResult, type WorkflowEnrollChunkResult } from '@memberjunction/task-graph';
import type { WorkContext, WorkJson, WorkMessage } from '@memberjunction/work-queue-core';
import {
    ParseWorkflowEnrollChunkPayload,
    WorkflowEnrollmentGoalExitListener,
    WorkflowEnrollmentWorkHandler,
} from '../services/WorkflowEnrollmentWorkHandler.js';

const TEST_USER = new UserInfo(null, { ID: '10000000-0000-4000-8000-0000000000E1', Name: 'Enroll Tester', Email: 'enroll@example.org', Type: 'Owner', IsActive: true, UserRoles: [] });
const PROVIDER = {} as IMetadataProvider;

const validPayload = (): { [key: string]: WorkJson } => ({
    Kind: 'Workflow.EnrollChunk',
    BatchID: 'F0000000-0000-4000-8000-000000000001',
    ChunkIndex: 1,
    ChunkCount: 2,
    AgentID: 'A0000000-0000-4000-8000-000000000001',
    SubjectEntityID: 'E0000000-0000-4000-8000-000000000001',
    EnrollmentSource: 'List',
    SourceListID: 'B0000000-0000-4000-8000-000000000001',
    BaseReenrollmentKey: 'q1',
    Configuration: { ReenrollmentPolicy: 'Multiple', GoalExitRules: [{ EventType: 'Form Submit' }] },
    Subjects: [{ RecordID: 'c-1', ContextInputs: { Tier: 'Gold' } }, { RecordID: ' ' }, 'junk', { RecordID: 'c-2', ReenrollmentKey: 'k' }],
    RequestedByUserID: TEST_USER.ID,
    PublishedAt: '2026-12-15T00:00:00.000Z',
});

const message = (payload: WorkJson): WorkMessage<WorkJson> => ({
    MessageID: 'm-1', Topic: 'workflow.enroll', Attributes: { handlerKey: 'workflow.enroll' }, Payload: payload, PublishedAt: '2026-12-15T00:00:00.000Z',
});
const context = (attempt: number, max = 3): WorkContext => ({ Attempt: attempt, MaxAttempts: max } as unknown as WorkContext);

function handler(): WorkflowEnrollmentWorkHandler {
    const h = new WorkflowEnrollmentWorkHandler();
    h.BindExecutionContext({ ContextUser: TEST_USER, Provider: PROVIDER });
    return h;
}

const chunkResult = (over: Partial<WorkflowEnrollChunkResult> = {}): WorkflowEnrollChunkResult => ({ EnrolledIDs: [], Skipped: [], Failed: [], StartedGraphCount: 0, ...over });

afterEach(() => vi.restoreAllMocks());

describe('ParseWorkflowEnrollChunkPayload', () => {
    it('narrows a valid chunk and drops malformed subjects', () => {
        const parsed = ParseWorkflowEnrollChunkPayload(validPayload());
        expect(parsed).toMatchObject({ BatchID: 'F0000000-0000-4000-8000-000000000001', EnrollmentSource: 'List', BaseReenrollmentKey: 'q1' });
        expect(parsed?.Subjects).toEqual([{ RecordID: 'c-1', ContextInputs: { Tier: 'Gold' } }, { RecordID: 'c-2', ReenrollmentKey: 'k' }]);
        expect(parsed?.Configuration?.ReenrollmentPolicy).toBe('Multiple');
    });

    it.each([
        ['wrong kind', { Kind: 'TaskGraph.RunGraph' }],
        ['unknown source', { EnrollmentSource: 'Webhook' }],
        ['missing agent', { AgentID: null }],
        ['subjects not an array', { Subjects: 'c-1' }],
    ])('rejects %s', (_label, over) => {
        expect(ParseWorkflowEnrollChunkPayload({ ...validPayload(), ...over })).toBeNull();
    });
});

describe('WorkflowEnrollmentWorkHandler', () => {
    it('completes a processed chunk', async () => {
        const spy = vi.spyOn(WorkflowEnrollmentService.Instance, 'ProcessEnrollmentChunk').mockResolvedValue(chunkResult({ EnrolledIDs: ['e1'] }));
        const outcome = await handler().Handle(message(validPayload()), context(1));
        expect(outcome).toEqual({ Kind: 'Complete' });
        expect(spy).toHaveBeenCalledWith(expect.objectContaining({ BatchID: 'F0000000-0000-4000-8000-000000000001' }), PROVIDER, TEST_USER);
    });

    it('retries while subjects failed and attempts remain, then completes on the last attempt', async () => {
        vi.spyOn(WorkflowEnrollmentService.Instance, 'ProcessEnrollmentChunk').mockResolvedValue(chunkResult({ Failed: [{ RecordID: 'c-1', ErrorMessage: 'deadlock' }] }));
        expect((await handler().Handle(message(validPayload()), context(1))).Kind).toBe('Retry');
        expect((await handler().Handle(message(validPayload()), context(3))).Kind).toBe('Complete');
    });

    it('retries a thrown error and dead-letters it once attempts are exhausted', async () => {
        vi.spyOn(WorkflowEnrollmentService.Instance, 'ProcessEnrollmentChunk').mockRejectedValue(new Error('db down'));
        expect(await handler().Handle(message(validPayload()), context(1))).toEqual({ Kind: 'Retry', Reason: 'db down' });
        expect(await handler().Handle(message(validPayload()), context(3))).toEqual({ Kind: 'DeadLetter', Reason: 'db down' });
    });

    it('dead-letters an invalid payload without touching the service', async () => {
        const spy = vi.spyOn(WorkflowEnrollmentService.Instance, 'ProcessEnrollmentChunk');
        expect((await handler().Handle(message({ Kind: 'nope' }), context(1))).Kind).toBe('DeadLetter');
        expect(spy).not.toHaveBeenCalled();
    });
});

describe('WorkflowEnrollmentGoalExitListener', () => {
    function raise(type: BaseEntityEvent['type'], subType: BaseEntityEvent['saveSubType'], entity: BaseEntity): void {
        const event = new BaseEntityEvent();
        event.type = type;
        event.saveSubType = subType;
        event.baseEntity = entity;
        event.provider = PROVIDER;
        MJGlobal.Instance.RaiseEvent({ event: MJEventType.ComponentEvent, eventCode: BaseEntity.BaseEventCode, args: event, component: entity });
    }

    it('sends only newly created engagement events to the goal-exit hook', async () => {
        const empty: GoalExitResult = { ExitedEnrollmentIDs: [], CancelledRootTaskIDs: [], Failures: [] };
        const hook = vi.spyOn(WorkflowEnrollmentService.Instance, 'HandleEngagementEvent').mockResolvedValue(empty);
        const listener = new WorkflowEnrollmentGoalExitListener({ CreateProvider: async () => PROVIDER }, TEST_USER);
        listener.Start();
        listener.Start(); // idempotent
        try {
            const engagement = Object.create(MJEngagementEventEntity.prototype) as MJEngagementEventEntity;
            const other = Object.create(BaseEntity.prototype) as BaseEntity;
            raise('save', 'create', engagement);
            raise('save', 'update', engagement);
            raise('delete', undefined, engagement);
            raise('save', 'create', other);
            await vi.waitFor(() => expect(hook).toHaveBeenCalledTimes(1));
            expect(hook).toHaveBeenCalledWith(engagement, PROVIDER, TEST_USER);
        } finally {
            listener.Stop();
        }
        raise('save', 'create', Object.create(MJEngagementEventEntity.prototype) as MJEngagementEventEntity);
        await new Promise((r) => setTimeout(r, 10));
        expect(hook).toHaveBeenCalledTimes(1);
    });
});
