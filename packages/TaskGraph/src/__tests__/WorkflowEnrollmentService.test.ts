/**
 * REQ-2.3.1 — WorkflowEnrollmentService.EnrollAudience dispatches chunked `workflow.enroll`
 * WorkQueue jobs, enforces (AgentID, SubjectEntityID, SubjectRecordID, ReenrollmentKey)
 * deduplication according to ReenrollmentPolicy, and returns { BatchID, QueuedCount }.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { IsValidUUID } from '@memberjunction/global';
import {
    TaskGraphQueueRegistry,
    type TaskGraphWorkQueuePublishRequest,
    type TaskGraphWorkQueuePublishResult,
    type TaskGraphWorkQueuePublisher,
} from '../queue-dispatch';
import {
    BuildReenrollmentKey,
    ChunkItems,
    DedupeSubjects,
    EvaluateReenrollment,
    IsUniqueConstraintViolation,
    MAX_REENROLLMENT_BASE_KEY_LENGTH,
    ResolveReenrollmentPolicy,
} from '../workflow-enrollment-policy';
import {
    MAX_REENROLLMENT_KEY_LENGTH,
    WORKFLOW_ENROLL_TOPIC,
    type PriorEnrollmentRow,
    type WorkflowEnrollChunkPayload,
    type WorkflowEnrollmentGraphStarter,
} from '../workflow-enrollment-types';
import { WorkflowEnrollmentService } from '../WorkflowEnrollmentService';
import { AGENT_ID, CONTACT_ENTITY_ID, EnrollmentWorld, LIST_ID, TEST_USER } from './workflow-enrollment-world';

/** Captures every publish so tests can replay chunks through the worker. */
class CapturingPublisher implements TaskGraphWorkQueuePublisher {
    public Requests: Array<TaskGraphWorkQueuePublishRequest<WorkflowEnrollChunkPayload>> = [];
    public FailTimes = 0;
    public async Publish<TPayload>(requests: TaskGraphWorkQueuePublishRequest<TPayload>[]): Promise<TaskGraphWorkQueuePublishResult[]> {
        if (this.FailTimes > 0) {
            this.FailTimes--;
            throw new Error('transport unavailable');
        }
        for (const r of requests) this.Requests.push(r as unknown as TaskGraphWorkQueuePublishRequest<WorkflowEnrollChunkPayload>);
        return requests.map((r) => ({ WorkItemId: `wi-${r.IdempotencyKey}`, Status: 'Queued' }));
    }
}

/** Starter that records calls and hands back a fresh root task ID. */
class RecordingStarter implements WorkflowEnrollmentGraphStarter {
    public Started: string[] = [];
    public Fail = false;
    public async StartEnrollmentGraph(req: { Enrollment: { ID: string } }): Promise<{ Success: boolean; RootTaskID?: string; ErrorMessage?: string }> {
        if (this.Fail) return { Success: false, ErrorMessage: 'flow did not compile' };
        this.Started.push(req.Enrollment.ID);
        return { Success: true, RootTaskID: crypto.randomUUID() };
    }
}

const ids = (n: number, prefix = 'contact'): Array<{ RecordID: string }> => Array.from({ length: n }, (_, i) => ({ RecordID: `${prefix}-${i}` }));

let world: EnrollmentWorld;
let publisher: CapturingPublisher;
let starter: RecordingStarter;

async function processAll(provider: IMetadataProvider = world.Provider, user: UserInfo = TEST_USER) {
    const results = [];
    for (const req of publisher.Requests) {
        results.push(await WorkflowEnrollmentService.Instance.ProcessEnrollmentChunk(req.Payload, provider, user));
    }
    publisher.Requests = [];
    return results;
}

beforeEach(() => {
    world = new EnrollmentWorld();
    world.InstallRunView();
    publisher = new CapturingPublisher();
    starter = new RecordingStarter();
    TaskGraphQueueRegistry.Instance.RegisterPublisher(publisher);
    WorkflowEnrollmentService.Instance.ResetState();
    WorkflowEnrollmentService.Instance.RegisterGraphStarter(starter);
});

afterEach(() => {
    TaskGraphQueueRegistry.Instance.RegisterPublisher(null);
    WorkflowEnrollmentService.Instance.ResetState();
    vi.restoreAllMocks();
});

describe('WorkflowEnrollmentService.EnrollAudience — chunked workflow.enroll dispatch', () => {
    it('publishes ceil(N / ChunkSize) workflow.enroll jobs and returns { BatchID, QueuedCount }', async () => {
        const result = await WorkflowEnrollmentService.Instance.EnrollAudience({
            AgentID: AGENT_ID, SubjectEntityID: CONTACT_ENTITY_ID, Subjects: ids(1050), ChunkSize: 500, ContextUser: TEST_USER,
        });

        expect(result.Success).toBe(true);
        expect(IsValidUUID(result.BatchID)).toBe(true);
        expect(result.QueuedCount).toBe(1050);
        expect(result.ChunkCount).toBe(3);
        expect(result.WorkItemIDs).toHaveLength(3);
        expect(publisher.Requests.map((r) => r.Payload.Subjects.length)).toEqual([500, 500, 50]);
        for (const [i, req] of publisher.Requests.entries()) {
            expect(req.Topic).toBe(WORKFLOW_ENROLL_TOPIC);
            expect(req.HandlerKey).toBe(WORKFLOW_ENROLL_TOPIC);
            expect(req.CorrelationId).toBe(result.BatchID);
            expect(req.IdempotencyKey).toBe(`workflow.enroll:${result.BatchID}:${i}`);
            expect(req.Payload).toMatchObject({ Kind: 'Workflow.EnrollChunk', ChunkIndex: i, ChunkCount: 3, AgentID: AGENT_ID, EnrollmentSource: 'API' });
        }
    });

    it('collapses subjects repeated inside one request, UUID-insensitively but text case-distinct', async () => {
        const uuid = 'D0000000-0000-4000-8000-0000000000AA';
        const result = await WorkflowEnrollmentService.Instance.EnrollAudience({
            AgentID: AGENT_ID,
            SubjectEntityID: CONTACT_ENTITY_ID,
            Subjects: [{ RecordID: uuid }, { RecordID: uuid.toLowerCase() }, { RecordID: 'acct-ABC' }, { RecordID: 'acct-abc' }, { RecordID: ' ' }],
            ContextUser: TEST_USER,
        });
        expect(result.QueuedCount).toBe(3);
        expect(result.DuplicateInRequestCount).toBe(2);
    });

    it('reuses a caller-supplied BatchID so a re-publish is idempotent at the queue', async () => {
        const batch = 'F0000000-0000-4000-8000-000000000123';
        const result = await WorkflowEnrollmentService.Instance.EnrollAudience({
            AgentID: AGENT_ID, SubjectEntityID: CONTACT_ENTITY_ID, Subjects: ids(2), BatchID: batch, ContextUser: TEST_USER,
        });
        expect(result.BatchID).toBe(batch);
        expect(publisher.Requests[0].IdempotencyKey).toBe(`workflow.enroll:${batch}:0`);
    });

    it('queues nothing (and still succeeds) for an empty audience', async () => {
        const result = await WorkflowEnrollmentService.Instance.EnrollAudience({ AgentID: AGENT_ID, SubjectEntityID: CONTACT_ENTITY_ID, Subjects: [], ContextUser: TEST_USER });
        expect(result).toMatchObject({ Success: true, QueuedCount: 0, ChunkCount: 0 });
        expect(publisher.Requests).toHaveLength(0);
    });

    it.each([
        [{ AgentID: 'nope' }, 'AgentID'],
        [{ SubjectEntityID: "x' OR 1=1 --" }, 'SubjectEntityID'],
        [{ EnrollmentSource: 'List' as const, SourceListID: null }, 'SourceListID'],
        [{ Configuration: { ReenrollmentPolicy: 'Cooldown' as const } }, 'CooldownHours'],
        [{ Configuration: { GoalExitRules: [{}] } }, 'matches nothing'],
        [{ ReenrollmentKey: 'k'.repeat(MAX_REENROLLMENT_BASE_KEY_LENGTH + 1) }, 'exceeds'],
        [{ ChunkSize: 0 }, 'ChunkSize'],
    ])('refuses an invalid request without publishing (%o)', async (over, expected) => {
        const result = await WorkflowEnrollmentService.Instance.EnrollAudience({
            AgentID: AGENT_ID, SubjectEntityID: CONTACT_ENTITY_ID, Subjects: ids(1), ContextUser: TEST_USER, ...over,
        });
        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toContain(expected);
        expect(publisher.Requests).toHaveLength(0);
    });

    it('retries a transiently failing transport and reports a hard failure honestly', async () => {
        publisher.FailTimes = 1;
        const retried = await WorkflowEnrollmentService.Instance.EnrollAudience({ AgentID: AGENT_ID, SubjectEntityID: CONTACT_ENTITY_ID, Subjects: ids(1), ContextUser: TEST_USER });
        expect(retried.Success).toBe(true);

        TaskGraphQueueRegistry.Instance.RegisterPublisher(null);
        const failed = await WorkflowEnrollmentService.Instance.EnrollAudience({ AgentID: AGENT_ID, SubjectEntityID: CONTACT_ENTITY_ID, Subjects: ids(1), ContextUser: TEST_USER });
        expect(failed.Success).toBe(false);
        expect(failed.ErrorMessage).toContain('TaskGraphWorkQueuePublisher');
    });
});

describe('WorkflowEnrollmentService.EnrollAudience + ProcessEnrollmentChunk — ReenrollmentPolicy dedup', () => {
    it('Once: creates one enrollment per subject, starts its graph, and never re-enrolls', async () => {
        await WorkflowEnrollmentService.Instance.EnrollAudience({ AgentID: AGENT_ID, SubjectEntityID: CONTACT_ENTITY_ID, Subjects: ids(3), ContextUser: TEST_USER });
        const [first] = await processAll();
        expect(first.EnrolledIDs).toHaveLength(3);
        expect(first.StartedGraphCount).toBe(3);
        expect(world.Enrollments.every((e) => e.ReenrollmentKey === 'default' && e.Status === 'Active' && e.RootTaskID)).toBe(true);

        // Settle one, then enroll the same audience again: Once means never again for the key.
        world.Enrollments[0].Status = 'Completed';
        await WorkflowEnrollmentService.Instance.EnrollAudience({ AgentID: AGENT_ID, SubjectEntityID: CONTACT_ENTITY_ID, Subjects: ids(3), ContextUser: TEST_USER });
        const [second] = await processAll();
        expect(second.EnrolledIDs).toHaveLength(0);
        expect(second.Skipped.map((s) => s.Reason)).toEqual(['DuplicateKey', 'DuplicateKey', 'DuplicateKey']);
        expect(world.Enrollments).toHaveLength(3);
    });

    it('Once with a distinct caller key enrolls the subject again under that key', async () => {
        await WorkflowEnrollmentService.Instance.EnrollAudience({ AgentID: AGENT_ID, SubjectEntityID: CONTACT_ENTITY_ID, Subjects: ids(1), ContextUser: TEST_USER });
        await processAll();
        await WorkflowEnrollmentService.Instance.EnrollAudience({ AgentID: AGENT_ID, SubjectEntityID: CONTACT_ENTITY_ID, Subjects: ids(1), ReenrollmentKey: 'campaign-q1', ContextUser: TEST_USER });
        const [r] = await processAll();
        expect(r.EnrolledIDs).toHaveLength(1);
        expect(world.Enrollments.map((e) => e.ReenrollmentKey).sort()).toEqual(['campaign-q1', 'default']);
    });

    it('Multiple: blocks a second run while one is live, allows it once the first has settled', async () => {
        const config = { ReenrollmentPolicy: 'Multiple' as const };
        await WorkflowEnrollmentService.Instance.EnrollAudience({ AgentID: AGENT_ID, SubjectEntityID: CONTACT_ENTITY_ID, Subjects: ids(1), Configuration: config, ContextUser: TEST_USER });
        await processAll();
        await WorkflowEnrollmentService.Instance.EnrollAudience({ AgentID: AGENT_ID, SubjectEntityID: CONTACT_ENTITY_ID, Subjects: ids(1), Configuration: config, ContextUser: TEST_USER });
        const [blocked] = await processAll();
        expect(blocked.Skipped[0]?.Reason).toBe('AlreadyActive');

        world.Enrollments[0].Status = 'Completed';
        await WorkflowEnrollmentService.Instance.EnrollAudience({ AgentID: AGENT_ID, SubjectEntityID: CONTACT_ENTITY_ID, Subjects: ids(1), Configuration: config, ContextUser: TEST_USER });
        const [allowed] = await processAll();
        expect(allowed.EnrolledIDs).toHaveLength(1);
        expect(world.Enrollments).toHaveLength(2);
        expect(new Set(world.Enrollments.map((e) => e.ReenrollmentKey)).size).toBe(2);
    });

    it('Cooldown: blocks inside the window after completion and allows after it', async () => {
        const config = { ReenrollmentPolicy: 'Cooldown' as const, CooldownHours: 24 };
        const hour = 3_600_000;
        const prior = world.SeedEnrollment({
            SubjectRecordID: 'contact-0',
            Status: 'Completed',
            ReenrollmentKey: 'default:cd:1',
            EnrolledAt: new Date(Date.now() - 30 * hour),
            CompletedAt: new Date(Date.now() - 2 * hour),
        });
        await WorkflowEnrollmentService.Instance.EnrollAudience({ AgentID: AGENT_ID, SubjectEntityID: CONTACT_ENTITY_ID, Subjects: ids(1), Configuration: config, ContextUser: TEST_USER });
        const [blocked] = await processAll();
        expect(blocked.Skipped[0]?.Reason).toBe('CooldownActive');

        prior.CompletedAt = new Date(Date.now() - 25 * hour);
        await WorkflowEnrollmentService.Instance.EnrollAudience({ AgentID: AGENT_ID, SubjectEntityID: CONTACT_ENTITY_ID, Subjects: ids(1), Configuration: config, ContextUser: TEST_USER });
        const [allowed] = await processAll();
        expect(allowed.EnrolledIDs).toHaveLength(1);
    });

    it('treats a unique-constraint collision from a concurrent chunk as a dedup outcome, not a failure', async () => {
        await WorkflowEnrollmentService.Instance.EnrollAudience({ AgentID: AGENT_ID, SubjectEntityID: CONTACT_ENTITY_ID, Subjects: ids(2), ContextUser: TEST_USER });
        // Another host inserts contact-1 between this chunk's prior-row read and its insert.
        world.BeforeInsert = (row) => {
            if (row.SubjectRecordID === 'contact-1') {
                world.BeforeInsert = null;
                world.SeedEnrollment({ SubjectRecordID: 'CONTACT-1', ReenrollmentKey: 'default' });
            }
        };
        const [r] = await processAll();
        expect(r.EnrolledIDs).toHaveLength(1);
        expect(r.Skipped).toEqual([{ RecordID: 'contact-1', Reason: 'ConcurrentInsert' }]);
        expect(r.Failed).toHaveLength(0);
        expect(world.Enrollments.filter((e) => e.SubjectRecordID.toLowerCase() === 'contact-1')).toHaveLength(1);
    });

    it('is idempotent under WorkQueue redelivery of the same chunk', async () => {
        await WorkflowEnrollmentService.Instance.EnrollAudience({ AgentID: AGENT_ID, SubjectEntityID: CONTACT_ENTITY_ID, Subjects: ids(4), ContextUser: TEST_USER });
        const chunk = publisher.Requests[0].Payload;
        const first = await WorkflowEnrollmentService.Instance.ProcessEnrollmentChunk(chunk, world.Provider, TEST_USER);
        const redelivered = await WorkflowEnrollmentService.Instance.ProcessEnrollmentChunk(chunk, world.Provider, TEST_USER);
        expect(first.EnrolledIDs).toHaveLength(4);
        expect(redelivered.EnrolledIDs).toHaveLength(0);
        expect(world.Enrollments).toHaveLength(4);
        expect(starter.Started).toHaveLength(4);
    });

    it('stamps List provenance and settles an enrollment as Failed when its graph cannot start', async () => {
        starter.Fail = true;
        await WorkflowEnrollmentService.Instance.EnrollAudience({
            AgentID: AGENT_ID, SubjectEntityID: CONTACT_ENTITY_ID, Subjects: ids(1), EnrollmentSource: 'List', SourceListID: LIST_ID, ContextUser: TEST_USER,
        });
        const [r] = await processAll();
        expect(r.Failed[0]?.ErrorMessage).toContain('flow did not compile');
        const row = world.Enrollments[0];
        expect(row).toMatchObject({ EnrollmentSource: 'List', SourceListID: LIST_ID, Status: 'Failed' });
        expect(row.CompletedAt).toBeInstanceOf(Date);
        expect(row.ExitReason).toContain('could not start');
    });
});

describe('workflow-enrollment-policy (pure rules behind EnrollAudience)', () => {
    const prior = (over: Partial<PriorEnrollmentRow>): PriorEnrollmentRow => ({
        Status: 'Completed', ReenrollmentKey: 'default', EnrolledAt: new Date(0), CompletedAt: new Date(0), ...over,
    });

    it('resolves Once by default and degrades a Cooldown without hours to Once', () => {
        expect(ResolveReenrollmentPolicy(null).Policy).toBe('Once');
        expect(ResolveReenrollmentPolicy({ ReenrollmentPolicy: 'Cooldown' }).Policy).toBe('Once');
        expect(ResolveReenrollmentPolicy({ ReenrollmentPolicy: 'Cooldown', CooldownHours: 2 })).toEqual({ Policy: 'Cooldown', CooldownMs: 7_200_000 });
    });

    it('derives keys that always fit the NVARCHAR(200) column', () => {
        const base = 'k'.repeat(MAX_REENROLLMENT_BASE_KEY_LENGTH);
        const batch = 'F0000000-0000-4000-8000-000000000123';
        for (const policy of [ResolveReenrollmentPolicy({ ReenrollmentPolicy: 'Multiple' }), ResolveReenrollmentPolicy({ ReenrollmentPolicy: 'Cooldown', CooldownHours: 1 })]) {
            expect(BuildReenrollmentKey(policy, base, Date.now(), batch).length).toBeLessThanOrEqual(MAX_REENROLLMENT_KEY_LENGTH);
        }
    });

    it('scopes a decision to keys derived from the base key', () => {
        const multiple = ResolveReenrollmentPolicy({ ReenrollmentPolicy: 'Multiple' });
        const otherCampaignLive = [prior({ Status: 'Active', ReenrollmentKey: 'other:run:x' })];
        expect(EvaluateReenrollment(multiple, otherCampaignLive, 'default', Date.now(), 'b').Outcome).toBe('Enroll');
        // A key that merely starts with the base text is not derived from it.
        expect(EvaluateReenrollment(multiple, [prior({ Status: 'Active', ReenrollmentKey: 'defaultX' })], 'default', Date.now(), 'b').Outcome).toBe('Enroll');
    });

    it('recognizes unique violations from SQL Server and PostgreSQL, and nothing else', () => {
        expect(IsUniqueConstraintViolation("Violation of UNIQUE KEY constraint 'UQ_WorkflowEnrollment_Dedup'")).toBe(true);
        expect(IsUniqueConstraintViolation('duplicate key value violates unique constraint "uq_workflowenrollment_dedup"')).toBe(true);
        expect(IsUniqueConstraintViolation('The INSERT statement conflicted with the FOREIGN KEY constraint')).toBe(false);
        expect(IsUniqueConstraintViolation(undefined)).toBe(false);
    });

    it('chunks without losing or duplicating items and dedupes by base key too', () => {
        const items = Array.from({ length: 7 }, (_, i) => i);
        expect(ChunkItems(items, 3)).toEqual([[0, 1, 2], [3, 4, 5], [6]]);
        expect(ChunkItems(items, 0).flat()).toEqual(items);
        const { Unique } = DedupeSubjects([{ RecordID: 'a' }, { RecordID: 'a', ReenrollmentKey: 'q1' }, { RecordID: 'a' }], 'default');
        expect(Unique).toHaveLength(2);
    });
});
