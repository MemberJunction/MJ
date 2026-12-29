/**
 * REQ-2.3.1 — WorkflowEnrollmentService.EnrollAudience dispatches chunked `workflow.enroll`
 * WorkQueue jobs, enforces (AgentID, SubjectEntityID, SubjectRecordID, ReenrollmentKey)
 * deduplication according to ReenrollmentPolicy, and returns { BatchID, QueuedCount }.
 *
 * Also the regression suite for the Slice 6 review: rejected publishes are never counted as queued
 * (H1), concurrent Multiple/Cooldown batches cannot both start a run (H2), queue de-duplication and
 * delivery-anchored cooldown keys (H3), resumable graph starts (H4), link failures that surface and
 * compensate (H5), the requesting user's authorization context (H7), canonical subject keys on a
 * case-sensitive dialect (M3), and strict chunk validation (L1).
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RunView, type IMetadataProvider, type MagicLinkScope, type UserInfo } from '@memberjunction/core';
import { GetGlobalObjectStore, IsValidUUID, UUIDsEqual } from '@memberjunction/global';
import {
    TaskGraphQueueRegistry,
    type TaskGraphWorkQueuePublishRequest,
    type TaskGraphWorkQueuePublishResult,
    type TaskGraphWorkQueuePublisher,
} from '../queue-dispatch';
import {
    BuildReenrollmentKey,
    ChunkItems,
    ChunkItemsByBudget,
    DedupeSubjects,
    EvaluateReenrollment,
    IsUniqueConstraintViolation,
    KeyDerivesFromBase,
    MAX_REENROLLMENT_BASE_KEY_LENGTH,
    ResolveReenrollmentPolicy,
    SerializedJSONBytes,
    SubjectIdentity,
    ValidateEnrollmentSubject,
} from '../workflow-enrollment-policy';
import {
    MAX_REENROLLMENT_KEY_LENGTH,
    WORKFLOW_ENROLL_TOPIC,
    type PriorEnrollmentRow,
    type WorkflowEnrollChunkPayload,
    type WorkflowEnrollmentGraphCanceller,
    type WorkflowEnrollmentGraphStarter,
    type WorkflowEnrollmentGraphStartRequest,
    type WorkflowEnrollmentGraphStartResult,
} from '../workflow-enrollment-types';
import { BuildSubjectRecordIDPredicate } from '../workflow-enrollment-store';
import { DeliveryTimestampMs, UserCacheEnrollmentUserResolver, ValidateEnrollChunkPayload, WorkflowEnrollmentService, type WorkflowEnrollmentUserResolver } from '../WorkflowEnrollmentService';
import { ENROLLMENT_DELIVERY_IDENTITY_KEY } from '../workflow-enrollment-types';
import { AGENT_ID, CONTACT_ENTITY_ID, EnrollmentWorld, LIST_ID, MakeTestUser, TEST_USER, type WorldDialect } from './workflow-enrollment-world';

/** Captures every publish (typed per test as enrollment chunks) and can script per-chunk outcomes. */
class CapturingPublisher implements TaskGraphWorkQueuePublisher {
    public Requests: Array<TaskGraphWorkQueuePublishRequest<WorkflowEnrollChunkPayload>> = [];
    public Calls = 0;
    public FailTimes = 0;
    /** Optional per-request outcome; default is `Accepted`. */
    public Outcome: ((request: TaskGraphWorkQueuePublishRequest<WorkflowEnrollChunkPayload>, call: number) => TaskGraphWorkQueuePublishResult | null) | null = null;

    public async Publish<TPayload>(requests: TaskGraphWorkQueuePublishRequest<TPayload>[]): Promise<TaskGraphWorkQueuePublishResult[]> {
        this.Calls++;
        if (this.FailTimes > 0) {
            this.FailTimes--;
            throw new Error('transport unavailable');
        }
        return requests.map((r) => {
            const chunk = toChunkRequest(r);
            const scripted = this.Outcome?.(chunk, this.Calls);
            if (scripted) return scripted;
            this.Requests.push(chunk);
            return { WorkItemId: `wi-${r.IdempotencyKey}`, Status: 'Accepted' };
        });
    }
}

/** Narrows a generic publish request to the enrollment chunk it carries (the topic proves the shape). */
function toChunkRequest<TPayload>(request: TaskGraphWorkQueuePublishRequest<TPayload>): TaskGraphWorkQueuePublishRequest<WorkflowEnrollChunkPayload> {
    const payload = request.Payload;
    if (request.Topic !== WORKFLOW_ENROLL_TOPIC || !isChunkPayload(payload)) throw new Error('not a workflow.enroll chunk');
    return { ...request, Payload: payload };
}

function isChunkPayload(value: unknown): value is WorkflowEnrollChunkPayload {
    return !!value && typeof value === 'object' && 'Kind' in value && value.Kind === 'Workflow.EnrollChunk';
}

/** Starter that records calls (and the principal they ran as) and hands back a fresh root task ID. */
class RecordingStarter implements WorkflowEnrollmentGraphStarter {
    public Started: string[] = [];
    public Principals: UserInfo[] = [];
    public Inputs: Array<Record<string, unknown>> = [];
    public Fail: WorkflowEnrollmentGraphStartResult | null = null;
    public async StartEnrollmentGraph(req: WorkflowEnrollmentGraphStartRequest): Promise<WorkflowEnrollmentGraphStartResult> {
        this.Principals.push(req.ContextUser);
        this.Inputs.push(req.ContextInputs);
        if (this.Fail) return this.Fail;
        this.Started.push(req.Enrollment.ID);
        return { Success: true, RootTaskID: crypto.randomUUID() };
    }
}

class RecordingCanceller implements WorkflowEnrollmentGraphCanceller {
    public Cancelled: string[] = [];
    public async CancelEnrollmentGraph(rootTaskID: string): Promise<{ Success: boolean }> {
        this.Cancelled.push(rootTaskID);
        return { Success: true };
    }
}

/** Resolves only the users it was given (UUID-insensitively). */
class FixedUserResolver implements WorkflowEnrollmentUserResolver {
    public constructor(private readonly users: UserInfo[]) {}
    public async ResolveUser(userID: string): Promise<UserInfo | null> {
        return this.users.find((u) => UUIDsEqual(u.ID, userID)) ?? null;
    }
}

const ids = (n: number, prefix = 'contact'): Array<{ RecordID: string }> => Array.from({ length: n }, (_, i) => ({ RecordID: `${prefix}-${i}` }));

let world: EnrollmentWorld;
let publisher: CapturingPublisher;
let starter: RecordingStarter;
let canceller: RecordingCanceller;

function setup(dialect: WorldDialect = 'sqlserver'): void {
    vi.restoreAllMocks();
    world = new EnrollmentWorld(dialect);
    world.InstallRunView();
    publisher = new CapturingPublisher();
    starter = new RecordingStarter();
    canceller = new RecordingCanceller();
    TaskGraphQueueRegistry.Instance.RegisterPublisher(publisher);
    WorkflowEnrollmentService.Instance.ResetState();
    WorkflowEnrollmentService.Instance.RegisterGraphStarter(starter);
    WorkflowEnrollmentService.Instance.RegisterGraphCanceller(canceller);
    WorkflowEnrollmentService.Instance.RegisterUserResolver(new FixedUserResolver([TEST_USER]));
}

async function processAll(provider: IMetadataProvider = world.Provider, user: UserInfo = TEST_USER) {
    const results = [];
    for (const req of publisher.Requests) {
        results.push(await WorkflowEnrollmentService.Instance.ProcessEnrollmentChunk(req.Payload, provider, user));
    }
    publisher.Requests = [];
    return results;
}

const enroll = (over: Partial<Parameters<WorkflowEnrollmentService['EnrollAudience']>[0]> = {}) =>
    WorkflowEnrollmentService.Instance.EnrollAudience({ AgentID: AGENT_ID, SubjectEntityID: CONTACT_ENTITY_ID, Subjects: ids(1), ContextUser: TEST_USER, ...over });

beforeEach(() => setup());

afterEach(() => {
    TaskGraphQueueRegistry.Instance.RegisterPublisher(null);
    WorkflowEnrollmentService.Instance.ResetState();
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe('WorkflowEnrollmentService.EnrollAudience — chunked workflow.enroll dispatch', () => {
    it('publishes ceil(N / ChunkSize) workflow.enroll jobs and returns { BatchID, QueuedCount }', async () => {
        const result = await enroll({ Subjects: ids(1050), ChunkSize: 500 });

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

    it('H3: populates the queue\'s real DeduplicationKey (not just an attribute) with the chunk identity', async () => {
        const result = await enroll({ Subjects: ids(3), ChunkSize: 2 });
        expect(publisher.Requests.map((r) => r.DeduplicationKey)).toEqual([`workflow.enroll:${result.BatchID}:0`, `workflow.enroll:${result.BatchID}:1`]);
    });

    it('collapses subjects repeated inside one request, UUID-insensitively but text case-distinct', async () => {
        const uuid = 'D0000000-0000-4000-8000-0000000000AA';
        const result = await enroll({ Subjects: [{ RecordID: uuid }, { RecordID: uuid.toLowerCase() }, { RecordID: 'acct-ABC' }, { RecordID: 'acct-abc' }] });
        expect(result.QueuedCount).toBe(3);
        expect(result.DuplicateInRequestCount).toBe(1);
        // M3: UUID-shaped keys travel canonical (lower-case); text keys keep their case.
        expect(publisher.Requests[0].Payload.Subjects.map((s) => s.RecordID)).toEqual([uuid.toLowerCase(), 'acct-ABC', 'acct-abc']);
    });

    it.each([['   '], [''], ['\t\n']])('L1: refuses a blank subject RecordID %j instead of reporting success (review repro)', async (blank) => {
        const result = await enroll({ Subjects: [{ RecordID: blank }] });
        expect(result.Success).toBe(false);
        expect(result.QueuedCount).toBe(0);
        expect(result.ErrorMessage).toMatch(/Subjects\[0\]\.RecordID must be a non-empty string/);
        expect(publisher.Requests).toHaveLength(0);
    });

    it('reuses a caller-supplied BatchID so a re-publish is idempotent at the queue', async () => {
        const batch = 'F0000000-0000-4000-8000-000000000123';
        const result = await enroll({ Subjects: ids(2), BatchID: batch });
        expect(result.BatchID).toBe(batch);
        expect(publisher.Requests[0].IdempotencyKey).toBe(`workflow.enroll:${batch}:0`);
    });

    it('queues nothing (and still succeeds) for an empty audience', async () => {
        const result = await enroll({ Subjects: [] });
        expect(result).toMatchObject({ Success: true, QueuedCount: 0, ChunkCount: 0, RejectedCount: 0 });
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
        [{ Subjects: [{ RecordID: 'a', EnrollmentEventID: 'not-a-uuid' }] }, 'EnrollmentEventID'],
        [{ MaxChunkPayloadBytes: -1 }, 'MaxChunkPayloadBytes'],
    ])('refuses an invalid request without publishing (%o)', async (over, expected) => {
        const result = await enroll(over);
        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toContain(expected);
        expect(publisher.Requests).toHaveLength(0);
    });

    it('retries a transiently failing transport and reports a hard failure honestly', async () => {
        publisher.FailTimes = 1;
        const retried = await enroll();
        expect(retried.Success).toBe(true);

        TaskGraphQueueRegistry.Instance.RegisterPublisher(null);
        const failed = await enroll();
        expect(failed.Success).toBe(false);
        expect(failed.QueuedCount).toBe(0);
        expect(failed.ErrorMessage).toContain('TaskGraphWorkQueuePublisher');
    });
});

describe('H1 — per-message publish outcomes are inspected; rejected chunks are never "queued"', () => {
    it('does not acknowledge a rejected publish (review repro)', async () => {
        vi.spyOn(publisher, 'Publish').mockResolvedValue([{ WorkItemId: '', Status: 'Rejected' }]);
        const result = await enroll();
        expect(result.Success).toBe(false);
        expect(result.QueuedCount).toBe(0);
        expect(result.RejectedCount).toBe(1);
    });

    it('reports partial acceptance accurately: only accepted chunks count, each rejection is named', async () => {
        publisher.Outcome = (req) =>
            req.Payload.ChunkIndex === 1
                ? { WorkItemId: '', Status: 'Rejected', ErrorCode: 'PayloadTooLarge', ErrorMessage: 'too big', Retryable: false }
                : null;
        const result = await enroll({ Subjects: ids(5), ChunkSize: 2 });
        expect(result.Success).toBe(false);
        expect(result.QueuedCount).toBe(3);
        expect(result.RejectedCount).toBe(2);
        expect(result.RejectedChunks).toEqual([{ ChunkIndex: 1, SubjectCount: 2, ErrorCode: 'PayloadTooLarge', ErrorMessage: 'too big', Retryable: false }]);
        expect(result.WorkItemIDs).toHaveLength(2);
    });

    it('re-publishes a RETRYABLE rejection and counts it once it is accepted; a Duplicate counts as queued', async () => {
        publisher.Outcome = (req, call) => {
            if (call === 1) return { WorkItemId: '', Status: 'Rejected', ErrorCode: 'TransportUnavailable', ErrorMessage: 'blip', Retryable: true };
            if (req.Payload.ChunkIndex === 0) return { WorkItemId: 'existing', Status: 'Duplicate' };
            return null;
        };
        const result = await enroll({ Subjects: ids(3), ChunkSize: 2 });
        expect(result).toMatchObject({ Success: true, QueuedCount: 3, RejectedCount: 0 });
        expect(publisher.Calls).toBe(2);
    });

    it('bounds every chunk by serialized size as well as count, and refuses a subject too large on its own', async () => {
        const big = 'x'.repeat(4_000);
        const subjects = Array.from({ length: 10 }, (_, i) => ({ RecordID: `big-${i}`, ContextInputs: { Note: big } }));
        const maxBytes = 12_000;
        const result = await enroll({ Subjects: subjects, ChunkSize: 500, MaxChunkPayloadBytes: maxBytes });
        expect(result.Success).toBe(true);
        expect(result.ChunkCount).toBeGreaterThan(1);
        for (const req of publisher.Requests) expect(SerializedJSONBytes(req.Payload)).toBeLessThanOrEqual(maxBytes);
        expect(publisher.Requests.flatMap((r) => r.Payload.Subjects.map((s) => s.RecordID))).toEqual(subjects.map((s) => s.RecordID));

        publisher.Requests = [];
        const oversized = await enroll({ Subjects: [{ RecordID: 'huge', ContextInputs: { Note: 'y'.repeat(20_000) } }], MaxChunkPayloadBytes: maxBytes });
        expect(oversized.Success).toBe(false);
        expect(oversized.ErrorMessage).toContain('too large');
        expect(publisher.Requests).toHaveLength(0);
    });

    it('ChunkItemsByBudget never splits below one item and reports what cannot fit', () => {
        // header 2 bytes; each 'xx' item serializes to 4 bytes + 1 separator.
        expect(ChunkItemsByBudget(['aa', 'bbbbbbbbbbbbbbbbbbbb', 'cc'], 10, 12, 2)).toEqual({ Chunks: [['aa', 'cc']], Oversized: ['bbbbbbbbbbbbbbbbbbbb'] });
        expect(ChunkItemsByBudget(['aa', 'cc'], 10, 11, 2).Chunks).toEqual([['aa'], ['cc']]);
        expect(ChunkItemsByBudget(['aa', 'cc', 'dd'], 2, 1_000, 2).Chunks).toEqual([['aa', 'cc'], ['dd']]);
    });
});

describe('WorkflowEnrollmentService.EnrollAudience + ProcessEnrollmentChunk — ReenrollmentPolicy dedup', () => {
    it('Once: creates one enrollment per subject, starts its graph, and never re-enrolls', async () => {
        await enroll({ Subjects: ids(3) });
        const [first] = await processAll();
        expect(first.EnrolledIDs).toHaveLength(3);
        expect(first.StartedGraphCount).toBe(3);
        expect(world.Enrollments.every((e) => e.ReenrollmentKey === 'default' && e.Status === 'Active' && e.RootTaskID)).toBe(true);

        world.Enrollments[0].Status = 'Completed';
        await enroll({ Subjects: ids(3) });
        const [second] = await processAll();
        expect(second.EnrolledIDs).toHaveLength(0);
        expect(second.Skipped.map((s) => s.Reason)).toEqual(['DuplicateKey', 'DuplicateKey', 'DuplicateKey']);
        expect(world.Enrollments).toHaveLength(3);
    });

    it('Once with a distinct caller key enrolls the subject again under that key', async () => {
        await enroll();
        await processAll();
        await enroll({ ReenrollmentKey: 'campaign-q1' });
        const [r] = await processAll();
        expect(r.EnrolledIDs).toHaveLength(1);
        expect(world.Enrollments.map((e) => e.ReenrollmentKey).sort()).toEqual(['campaign-q1', 'default']);
    });

    it('keeps distinct Once campaign keys independent', async () => {
        await enroll({
            Subjects: [
                { RecordID: 'contact-0', ReenrollmentKey: 'spring:vip' },
                { RecordID: 'contact-0', ReenrollmentKey: 'spring' },
            ],
        });

        const [result] = await processAll();
        expect(result.StartedGraphCount).toBe(2);
        expect(result.Skipped).toEqual([]);
    });

    it('R3-1: distinct Once campaign keys enroll independently in either order', async () => {
        await enroll({
            Subjects: [
                { RecordID: 'contact-1', ReenrollmentKey: 'spring' },
                { RecordID: 'contact-1', ReenrollmentKey: 'spring:vip' },
            ],
        });
        const [result] = await processAll();
        expect(result.StartedGraphCount).toBe(2);
        expect(result.Skipped).toEqual([]);
        expect(world.Enrollments.map((e) => e.ReenrollmentKey).sort()).toEqual(['spring', 'spring:vip']);
    });

    it('R4-1: Once campaign keys carrying policy-shaped suffixes (spring:run:vip, spring:cd:123, spring:run:<uuid>) never collide with spring', async () => {
        const pairs: Array<[string, string]> = [
            ['spring:run:vip', 'spring'],
            ['spring:cd:123', 'spring'],
            [`spring:run:${randomUUID()}`, 'spring'],
        ];
        for (const [idx, [first, second]] of pairs.entries()) {
            const recordID = `r4-1-contact-${idx}`;
            await enroll({
                Subjects: [
                    { RecordID: recordID, ReenrollmentKey: first },
                    { RecordID: recordID, ReenrollmentKey: second },
                ],
            });
            const [result] = await processAll();
            expect(result.StartedGraphCount, `${first} -> ${second}`).toBe(2);
            expect(result.Skipped, `${first} -> ${second}`).toEqual([]);
        }
    });

    it('Multiple: blocks a second run while one is live, allows it once the first has settled', async () => {
        const config = { ReenrollmentPolicy: 'Multiple' as const };
        await enroll({ Configuration: config });
        await processAll();
        await enroll({ Configuration: config });
        const [blocked] = await processAll();
        expect(blocked.Skipped[0]?.Reason).toBe('AlreadyActive');

        world.Enrollments[0].Status = 'Completed';
        await enroll({ Configuration: config });
        const [allowed] = await processAll();
        expect(allowed.EnrolledIDs).toHaveLength(1);
        expect(world.Enrollments).toHaveLength(2);
        expect(new Set(world.Enrollments.map((e) => e.ReenrollmentKey)).size).toBe(2);
    });

    it('Multiple: a stable EnrollmentEventID maps a replayed membership event onto the same run key', async () => {
        const config = { ReenrollmentPolicy: 'Multiple' as const };
        const eventID = 'E1000000-0000-4000-8000-000000000001';
        await enroll({ Configuration: config, Subjects: [{ RecordID: 'contact-0', EnrollmentEventID: eventID }] });
        await processAll();
        world.Enrollments[0].Status = 'Completed';
        // A replay of the SAME membership event in a fresh batch is a duplicate, not a second run.
        await enroll({ Configuration: config, Subjects: [{ RecordID: 'contact-0', EnrollmentEventID: eventID }] });
        const [replayed] = await processAll();
        expect(replayed.Skipped).toEqual([{ RecordID: 'contact-0', Reason: 'DuplicateKey' }]);
        expect(world.Enrollments[0].ReenrollmentKey).toBe(`default:run:${eventID.toLowerCase()}`);
    });

    it('Cooldown: blocks inside the window after completion and allows after it', async () => {
        const config = { ReenrollmentPolicy: 'Cooldown' as const, CooldownHours: 24 };
        const hour = 3_600_000;
        const prior = world.SeedEnrollment({
            SubjectRecordID: 'contact-0',
            Status: 'Completed',
            ReenrollmentKey: 'default:cd:1',
            RootTaskID: crypto.randomUUID(),
            EnrolledAt: new Date(Date.now() - 30 * hour),
            CompletedAt: new Date(Date.now() - 2 * hour),
        });
        await enroll({ Configuration: config });
        const [blocked] = await processAll();
        expect(blocked.Skipped[0]?.Reason).toBe('CooldownActive');

        prior.CompletedAt = new Date(Date.now() - 25 * hour);
        await enroll({ Configuration: config });
        const [allowed] = await processAll();
        expect(allowed.EnrolledIDs).toHaveLength(1);
    });

    it('treats a unique-constraint collision from a concurrent chunk as a dedup outcome, not a failure', async () => {
        await enroll({ Subjects: ids(2) });
        world.BeforeInsert = (row) => {
            if (row.SubjectRecordID === 'contact-1') {
                world.BeforeInsert = null;
                world.SeedEnrollment({ SubjectRecordID: 'CONTACT-1', ReenrollmentKey: 'default', RootTaskID: crypto.randomUUID() });
            }
        };
        const [r] = await processAll();
        expect(r.EnrolledIDs).toHaveLength(1);
        expect(r.Skipped).toEqual([{ RecordID: 'contact-1', Reason: 'ConcurrentInsert' }]);
        expect(r.Failed).toHaveLength(0);
        expect(world.Enrollments.filter((e) => e.SubjectRecordID.toLowerCase() === 'contact-1')).toHaveLength(1);
    });

    it('is idempotent under WorkQueue redelivery of the same chunk', async () => {
        await enroll({ Subjects: ids(4) });
        const chunk = publisher.Requests[0].Payload;
        const first = await WorkflowEnrollmentService.Instance.ProcessEnrollmentChunk(chunk, world.Provider, TEST_USER);
        const redelivered = await WorkflowEnrollmentService.Instance.ProcessEnrollmentChunk(chunk, world.Provider, TEST_USER);
        expect(first.EnrolledIDs).toHaveLength(4);
        expect(redelivered.EnrolledIDs).toHaveLength(0);
        expect(world.Enrollments).toHaveLength(4);
        expect(starter.Started).toHaveLength(4);
    });

    it('stamps List provenance and settles an enrollment as Failed when its graph cannot start', async () => {
        starter.Fail = { Success: false, ErrorMessage: 'flow did not compile', Retryable: false };
        await enroll({ EnrollmentSource: 'List', SourceListID: LIST_ID });
        const [r] = await processAll();
        expect(r.Failed[0]).toMatchObject({ ErrorMessage: 'flow did not compile', Retryable: false });
        const row = world.Enrollments[0];
        expect(row).toMatchObject({ EnrollmentSource: 'List', SourceListID: LIST_ID, Status: 'Failed', RootTaskID: null });
        expect(row.CompletedAt).toBeInstanceOf(Date);
        expect(row.ExitReason).toContain('could not start');
    });
});

describe('H2 — Multiple / Cooldown eligibility + insert are serialized per subject', () => {
    it('allows only one concurrent live Multiple enrollment (review repro)', async () => {
        const service = WorkflowEnrollmentService.Instance;
        await enroll({ Configuration: { ReenrollmentPolicy: 'Multiple' } });
        const chunk = publisher.Requests[0].Payload;

        await Promise.all([crypto.randomUUID(), crypto.randomUUID()].map((BatchID) =>
            service.ProcessEnrollmentChunk({ ...chunk, BatchID }, world.Provider, TEST_USER)));

        expect(starter.Started).toHaveLength(1);
        expect(world.Enrollments.filter((e) => e.Status === 'Active')).toHaveLength(1);
    });

    it('allows only one concurrent Cooldown enrollment across a window boundary', async () => {
        const service = WorkflowEnrollmentService.Instance;
        const hours = 1;
        await enroll({ Configuration: { ReenrollmentPolicy: 'Cooldown', CooldownHours: hours } });
        const chunk = publisher.Requests[0].Payload;
        const windowMs = hours * 3_600_000;
        const boundary = Math.ceil(Date.now() / windowMs) * windowMs;
        // Two deliveries stamped either side of a window boundary derive DIFFERENT keys — only the
        // lock (re-reading under it) stops the second from inserting a second live run.
        const before = new Date(boundary - 1).toISOString();
        const after = new Date(boundary + 1).toISOString();
        await Promise.all([before, after].map((PublishedAt) =>
            service.ProcessEnrollmentChunk({ ...chunk, BatchID: crypto.randomUUID(), PublishedAt }, world.Provider, TEST_USER)));

        expect(starter.Started).toHaveLength(1);
    });

    it('H2: redelivering an old FAILED Multiple batch never starts a second live run next to a newer one (review repro)', async () => {
        const batchA = 'A1000000-0000-4000-8000-00000000000A';
        const batchB = 'B1000000-0000-4000-8000-00000000000B';
        const failedA = world.SeedEnrollment({ SubjectRecordID: 'contact-0', ReenrollmentKey: `default:run:${batchA.toLowerCase()}`, Status: 'Failed', RootTaskID: null, CompletedAt: new Date() });
        world.SeedEnrollment({ SubjectRecordID: 'contact-0', ReenrollmentKey: `default:run:${batchB.toLowerCase()}`, Status: 'Waiting', RootTaskID: randomUUID() });
        await enroll({ Configuration: { ReenrollmentPolicy: 'Multiple' }, BatchID: batchA });
        const [r] = await processAll();

        expect(r.StartedGraphCount).toBe(0);
        expect(r.RecoveredIDs).toEqual([]);
        expect(r.Skipped).toEqual([{ RecordID: 'contact-0', Reason: 'AlreadyActive' }]);
        expect(starter.Started).toHaveLength(0);
        expect(world.Enrollments.filter((e) => e.Status === 'Active' || e.Status === 'Waiting')).toHaveLength(1);
        expect(world.EnrollmentByID(failedA.ID)).toMatchObject({ Status: 'Failed', RootTaskID: null });
    });

    it('H2: the failed batch IS recovered once no other run is live', async () => {
        const batchA = 'A1000000-0000-4000-8000-00000000000A';
        const failedA = world.SeedEnrollment({ SubjectRecordID: 'contact-0', ReenrollmentKey: `default:run:${batchA.toLowerCase()}`, Status: 'Failed', RootTaskID: null });
        world.SeedEnrollment({ SubjectRecordID: 'contact-0', ReenrollmentKey: 'default:run:b1000000-0000-4000-8000-00000000000b', Status: 'Completed', RootTaskID: randomUUID() });
        await enroll({ Configuration: { ReenrollmentPolicy: 'Multiple' }, BatchID: batchA });
        const [r] = await processAll();
        expect(r.RecoveredIDs).toEqual([failedA.ID]);
        expect(starter.Started).toEqual([failedA.ID]);
    });

    it('H2: under Cooldown, a failed row is not recovered while another run is inside its cooldown', async () => {
        const chunkMs = Date.now();
        const windowKey = `default:cd:${Math.floor(chunkMs / 3_600_000)}`;
        world.SeedEnrollment({ SubjectRecordID: 'contact-0', ReenrollmentKey: windowKey, Status: 'Failed', RootTaskID: null });
        world.SeedEnrollment({ SubjectRecordID: 'contact-0', ReenrollmentKey: 'default:cd:1', Status: 'Completed', RootTaskID: randomUUID(), CompletedAt: new Date(chunkMs - 60_000) });
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(chunkMs);
        await enroll({ Configuration: { ReenrollmentPolicy: 'Cooldown', CooldownHours: 1 } });
        vi.useRealTimers();
        const [r] = await processAll();
        expect(r.Skipped).toEqual([{ RecordID: 'contact-0', Reason: 'CooldownActive' }]);
        expect(starter.Started).toHaveLength(0);
    });

    it('H3 (pure): only the same BATCH is a DuplicateDelivery — a re-activated membership event in a new batch enrolls', () => {
        const policy = ResolveReenrollmentPolicy({ ReenrollmentPolicy: 'Cooldown', CooldownHours: 1 });
        const event = 'e1000000-0000-4000-8000-000000000001';
        const done: PriorEnrollmentRow = {
            ID: 'a', Status: 'Completed', ReenrollmentKey: 'default:cd:1', RootTaskID: 'r', EnrolledAt: new Date(0), CompletedAt: new Date(0),
            DeliveryIdentity: 'b1000000-0000-4000-8000-000000000001',
        };
        const later = 10 * 3_600_000;
        expect(EvaluateReenrollment(policy, [done], 'default', later, event, 'B1000000-0000-4000-8000-000000000001')).toEqual({ Outcome: 'Skip', Reason: 'DuplicateDelivery' });
        expect(EvaluateReenrollment(policy, [done], 'default', later, event, 'b2000000-0000-4000-8000-000000000002').Outcome).toBe('Enroll');
        expect(EvaluateReenrollment(policy, [done], 'default', later, event).Outcome).toBe('Enroll');
    });

    it('H2 (pure): EvaluateReenrollment refuses Resume while another related run is live, ignores other never-started rows', () => {
        const policy = ResolveReenrollmentPolicy({ ReenrollmentPolicy: 'Multiple' });
        const failed: PriorEnrollmentRow = { ID: 'a', Status: 'Failed', ReenrollmentKey: 'default:run:x', RootTaskID: null, EnrolledAt: new Date(), CompletedAt: null };
        const live: PriorEnrollmentRow = { ID: 'b', Status: 'Waiting', ReenrollmentKey: 'default:run:y', RootTaskID: 'r', EnrolledAt: new Date(), CompletedAt: null };
        const orphan: PriorEnrollmentRow = { ID: 'c', Status: 'Active', ReenrollmentKey: 'default:run:z', RootTaskID: null, EnrolledAt: new Date(), CompletedAt: null };
        expect(EvaluateReenrollment(policy, [failed, live], 'default', 0, 'x')).toEqual({ Outcome: 'Skip', Reason: 'AlreadyActive' });
        expect(EvaluateReenrollment(policy, [failed, orphan], 'default', 0, 'x')).toEqual({ Outcome: 'Resume', ReenrollmentKey: 'default:run:x', EnrollmentID: 'a' });
        expect(EvaluateReenrollment(policy, [failed, { ...live, ReenrollmentKey: 'other:run:y' }], 'default', 0, 'x').Outcome).toBe('Resume');
    });
});

describe('H3 — the cooldown window is anchored to the delivery, so a late redelivery is a duplicate', () => {
    it('evaluates the same batch after the cooldown expired as a duplicate (review repro)', async () => {
        await enroll({ Configuration: { ReenrollmentPolicy: 'Cooldown', CooldownHours: 1 } });
        const chunk = publisher.Requests[0].Payload;
        const first = await WorkflowEnrollmentService.Instance.ProcessEnrollmentChunk(chunk, world.Provider, TEST_USER);
        expect(first.EnrolledIDs).toHaveLength(1);
        world.Enrollments[0].Status = 'Completed';
        world.Enrollments[0].CompletedAt = new Date(Date.now() - 2 * 3_600_000);

        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(Date.now() + 5 * 3_600_000);
        const late = await WorkflowEnrollmentService.Instance.ProcessEnrollmentChunk(chunk, world.Provider, TEST_USER);
        vi.useRealTimers();

        expect(late.EnrolledIDs).toHaveLength(0);
        expect(late.Skipped[0]?.Reason).toBe('DuplicateKey');
        expect(starter.Started).toHaveLength(1);
    });

    it('H3: REPUBLISHING the same BatchID after the queue ledger and the cooldown expired is a DuplicateDelivery (review repro)', async () => {
        const batch = 'F0000000-0000-4000-8000-0000000000C1';
        const config = { ReenrollmentPolicy: 'Cooldown' as const, CooldownHours: 1 };
        await enroll({ Configuration: config, BatchID: batch });
        const [first] = await processAll();
        expect(first.EnrolledIDs).toHaveLength(1);
        world.Enrollments[0].Status = 'Completed';
        world.Enrollments[0].CompletedAt = new Date();
        expect(JSON.parse(world.Enrollments[0].Configuration ?? '{}').Custom[ENROLLMENT_DELIVERY_IDENTITY_KEY]).toBe(batch.toLowerCase());

        // Two hours later the WorkQueue has forgotten the DeduplicationKey (3600 s TTL), so the same
        // batch is accepted again — with a NEW PublishedAt, hence a new cooldown window key.
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(Date.now() + 2 * 3_600_000);
        await enroll({ Configuration: config, BatchID: batch });
        const [late] = await processAll();
        vi.useRealTimers();

        expect(late.EnrolledIDs).toHaveLength(0);
        expect(late.Skipped).toEqual([{ RecordID: 'contact-0', Reason: 'DuplicateDelivery' }]);
        expect(world.Enrollments).toHaveLength(1);
        expect(starter.Started).toHaveLength(1);
    });

    it('H3: a NEW BatchID after the cooldown expired enrolls normally', async () => {
        const config = { ReenrollmentPolicy: 'Cooldown' as const, CooldownHours: 1 };
        await enroll({ Configuration: config, BatchID: 'F0000000-0000-4000-8000-0000000000C1' });
        await processAll();
        world.Enrollments[0].Status = 'Completed';
        world.Enrollments[0].CompletedAt = new Date();
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(Date.now() + 2 * 3_600_000);
        await enroll({ Configuration: config, BatchID: 'F0000000-0000-4000-8000-0000000000C2' });
        const [next] = await processAll();
        vi.useRealTimers();
        expect(next.EnrolledIDs).toHaveLength(1);
        expect(world.Enrollments).toHaveLength(2);
    });

    it('DeliveryTimestampMs prefers PublishedAt and falls back to the worker clock', () => {
        expect(DeliveryTimestampMs({ PublishedAt: '2026-12-15T00:00:00.000Z' })).toBe(Date.parse('2026-12-15T00:00:00.000Z'));
        expect(DeliveryTimestampMs({ PublishedAt: 'garbage' }, 42)).toBe(42);
    });
});

describe('H4 / H5 — graph start and link failures are recoverable and never orphan a journey', () => {
    it('a transient start failure is retryable, and redelivery RESUMES the row instead of reporting a duplicate', async () => {
        starter.Fail = { Success: false, ErrorMessage: 'database blip', Retryable: true };
        await enroll();
        const chunk = publisher.Requests[0].Payload;
        const failed = await WorkflowEnrollmentService.Instance.ProcessEnrollmentChunk(chunk, world.Provider, TEST_USER);
        expect(failed.Failed).toEqual([{ RecordID: 'contact-0', ErrorMessage: 'database blip', Retryable: true }]);
        expect(world.Enrollments[0]).toMatchObject({ Status: 'Failed', RootTaskID: null });

        starter.Fail = null;
        const redelivered = await WorkflowEnrollmentService.Instance.ProcessEnrollmentChunk(chunk, world.Provider, TEST_USER);
        expect(redelivered.Failed).toHaveLength(0);
        expect(redelivered.StartedGraphCount).toBe(1);
        expect(redelivered.RecoveredIDs).toEqual([world.Enrollments[0].ID]);
        expect(world.Enrollments).toHaveLength(1);
        expect(world.Enrollments[0]).toMatchObject({ Status: 'Active', ExitReason: null, CompletedAt: null });
        expect(world.Enrollments[0].RootTaskID).toBeTruthy();
    });

    it('a worker that died between insert and link leaves an unlinked Active row that the next delivery resumes', async () => {
        world.SeedEnrollment({ SubjectRecordID: 'contact-0', ReenrollmentKey: 'default', Status: 'Active', RootTaskID: null });
        await enroll();
        const [r] = await processAll();
        expect(r.RecoveredIDs).toHaveLength(1);
        expect(starter.Started).toHaveLength(1);
        expect(world.Enrollments[0].RootTaskID).toBeTruthy();
    });

    it('a failed link is reported (never Enrolled with an empty Failed), the orphan graph is cancelled, and redelivery recovers', async () => {
        world.FailSave = (row, isInsert) => (!isInsert && row.RootTaskID ? 'link write refused' : null);
        await enroll();
        const chunk = publisher.Requests[0].Payload;
        const failed = await WorkflowEnrollmentService.Instance.ProcessEnrollmentChunk(chunk, world.Provider, TEST_USER);

        expect(failed.EnrolledIDs).toHaveLength(0);
        expect(failed.StartedGraphCount).toBe(0);
        expect(failed.Failed).toHaveLength(1);
        expect(failed.Failed[0]).toMatchObject({ RecordID: 'contact-0', Retryable: true });
        expect(failed.Failed[0].ErrorMessage).toContain('link write refused');
        expect(canceller.Cancelled).toHaveLength(1);
        expect(world.Enrollments[0]).toMatchObject({ Status: 'Failed', RootTaskID: null });

        world.FailSave = null;
        const recovered = await WorkflowEnrollmentService.Instance.ProcessEnrollmentChunk(chunk, world.Provider, TEST_USER);
        expect(recovered.RecoveredIDs).toHaveLength(1);
        expect(world.Enrollments[0].Status).toBe('Active');
        expect(world.Enrollments[0].RootTaskID).toBeTruthy();
    });

    it('a starter that throws is a retryable failure', async () => {
        vi.spyOn(starter, 'StartEnrollmentGraph').mockRejectedValue(new Error('connection reset'));
        await enroll();
        const [r] = await processAll();
        expect(r.Failed[0]).toMatchObject({ ErrorMessage: 'connection reset', Retryable: true });
    });
});

describe('N2 — a recovered enrollment carries the RECOVERING delivery\'s configuration', () => {
    it('replaces OLD stored goal rules / source with the NEW request before the graph starts (review repro)', async () => {
        const OLD = { ReenrollmentPolicy: 'Once' as const, GoalExitRules: [{ EventType: 'OLD' }], ContextInputs: { Offer: 'OLD' } };
        const NEW = { ReenrollmentPolicy: 'Once' as const, GoalExitRules: [{ EventType: 'NEW' }], ContextInputs: { Offer: 'NEW' } };
        const failed = world.SeedEnrollment({
            SubjectRecordID: 'contact-0', ReenrollmentKey: 'default', Status: 'Failed', RootTaskID: null,
            Configuration: JSON.stringify(OLD), EnrollmentSource: 'API', SourceListID: null,
        });
        await enroll({ Configuration: NEW, EnrollmentSource: 'List', SourceListID: LIST_ID });
        const [r] = await processAll();

        expect(r.RecoveredIDs).toEqual([failed.ID]);
        expect(starter.Inputs[0]).toMatchObject({ Offer: 'NEW' });
        const stored = world.EnrollmentByID(failed.ID);
        const storedConfig = JSON.parse(stored?.Configuration ?? '{}');
        expect(storedConfig.GoalExitRules).toEqual([{ EventType: 'NEW' }]);
        expect(storedConfig.ContextInputs).toEqual({ Offer: 'NEW' });
        expect(stored).toMatchObject({ EnrollmentSource: 'List', SourceListID: LIST_ID, Status: 'Active' });
    });
});

describe('H7 — the worker acts for the ORIGINATING user, not the system user', () => {
    it('submits the graph as the requesting user even when the worker runs as another identity', async () => {
        const worker = MakeTestUser({ Email: 'system@example.org' });
        await enroll();
        await processAll(world.Provider, worker);
        expect(starter.Principals).toHaveLength(1);
        expect(UUIDsEqual(starter.Principals[0].ID, TEST_USER.ID)).toBe(true);
    });

    it.each([
        ['an unknown requester', () => WorkflowEnrollmentService.Instance.RegisterUserResolver(new FixedUserResolver([])), 'was not found'],
        ['an inactive requester', () => WorkflowEnrollmentService.Instance.RegisterUserResolver(new FixedUserResolver([MakeTestUser({ ID: TEST_USER.ID, IsActive: false })])), 'inactive'],
        ['a requester who may not create enrollments', () => { world.Permissions.CanCreate = false; }, 'may not create'],
    ])('fails every subject permanently for %s', async (_label, arrange, expected) => {
        await enroll({ Subjects: ids(2) });
        arrange();
        const [r] = await processAll();
        expect(r.Failed).toHaveLength(2);
        expect(r.Failed.every((f) => f.Retryable === false && f.ErrorMessage.includes(expected))).toBe(true);
        expect(world.Enrollments).toHaveLength(0);
        expect(starter.Started).toHaveLength(0);
    });

    it('fails permanently for a chunk whose RequestedByUserID is not a UUID, and retryably when the lookup throws', async () => {
        await enroll();
        const chunk = publisher.Requests[0].Payload;
        const invalid = await WorkflowEnrollmentService.Instance.ProcessEnrollmentChunk({ ...chunk, RequestedByUserID: 'system' }, world.Provider, TEST_USER);
        expect(invalid.Failed[0]).toMatchObject({ Retryable: false });
        expect(invalid.Failed[0].ErrorMessage).toContain('RequestedByUserID');

        WorkflowEnrollmentService.Instance.RegisterUserResolver({ ResolveUser: async () => { throw new Error('user cache down'); } });
        const thrown = await WorkflowEnrollmentService.Instance.ProcessEnrollmentChunk(chunk, world.Provider, TEST_USER);
        expect(thrown.Failed[0]).toMatchObject({ Retryable: true });
    });

    const FILTER = { EntityID: 'E1000000-0000-4000-8000-000000000001', PermissionType: 'Read' as const, FilterID: 'F1000000-0000-4000-8000-000000000001' };

    it('H7: the request\'s APIKeyRowFilters reach the graph starter on a CLONE; the cached user is untouched (review repro)', async () => {
        const request = MakeTestUser({ ID: TEST_USER.ID });
        request.APIKeyRowFilters = [FILTER];
        request.APIKeyActingContext = { ActingOrganizationID: 'org-1', ActingCompanyIDs: ['c1', 'c2'] };
        await enroll({ ContextUser: request });
        expect(publisher.Requests[0].Payload.RequesterScope).toEqual({ APIKeyRowFilters: [FILTER], APIKeyActingContext: { ActingOrganizationID: 'org-1', ActingCompanyIDs: ['c1', 'c2'] } });
        const [r] = await processAll();

        expect(r.StartedGraphCount).toBe(1);
        expect(starter.Principals[0].APIKeyRowFilters).toEqual([FILTER]);
        expect(starter.Principals[0].APIKeyActingContext).toEqual({ ActingOrganizationID: 'org-1', ActingCompanyIDs: ['c1', 'c2'] });
        expect(UUIDsEqual(starter.Principals[0].ID, TEST_USER.ID)).toBe(true);
        expect(starter.Principals[0]).not.toBe(TEST_USER);
        expect(TEST_USER.APIKeyRowFilters).toBeUndefined();
    });

    it('H7: an unscoped request runs as the resolved user unchanged', async () => {
        await enroll();
        expect(publisher.Requests[0].Payload.RequesterScope).toBeNull();
        await processAll();
        expect(starter.Principals[0]).toBe(TEST_USER);
    });

    it.each([
        ['an unrecognized scope key', { APIKeyRowFilters: [], Elevated: true }],
        ['a binding with a non-UUID filter', { APIKeyRowFilters: [{ ...FILTER, FilterID: "x' OR 1=1" }] }],
        ['a binding with an unknown permission type', { APIKeyRowFilters: [{ ...FILTER, PermissionType: 'Everything' }] }],
        ['a non-object scope', 'admin'],
    ])('H7: a tampered / unrecognized RequesterScope (%s) fails CLOSED and permanently', async (_label, scope) => {
        await enroll();
        const chunk = publisher.Requests[0].Payload;
        const tampered: WorkflowEnrollChunkPayload = JSON.parse(JSON.stringify({ ...chunk, RequesterScope: scope }));
        const r = await WorkflowEnrollmentService.Instance.ProcessEnrollmentChunk(tampered, world.Provider, TEST_USER);
        expect(r.Failed.length).toBeGreaterThan(0);
        expect(r.Failed.every((f) => f.Retryable === false)).toBe(true);
        expect(starter.Started).toHaveLength(0);
    });

    it('H7: a request carrying a scope the worker cannot reproduce (magic-link) is refused up front', async () => {
        const request = MakeTestUser({ ID: TEST_USER.ID });
        const scope: MagicLinkScope = { ResourceType: 'Conversation', ResourceID: randomUUID() };
        request.MagicLinkScope = scope;
        const result = await enroll({ ContextUser: request });
        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toContain('magic-link');
        expect(publisher.Requests).toHaveLength(0);
    });

    describe('N6 — the default user resolver separates "not found" from "could not look"', () => {
        const cacheKey = '___SINGLETON__UserCache';
        afterEach(() => { Reflect.deleteProperty(GetGlobalObjectStore() ?? {}, cacheKey); });

        it('a FAILED MJ: Users read is retryable, never a permanent dead letter (review repro)', async () => {
            WorkflowEnrollmentService.Instance.RegisterUserResolver(null);
            expect(WorkflowEnrollmentService.Instance.UserResolver).toBeInstanceOf(UserCacheEnrollmentUserResolver);
            await enroll();
            world.FailReads.push('MJ: Users');
            const [r] = await processAll();
            expect(r.Failed[0]).toMatchObject({ Retryable: true });
            expect(r.Failed[0].ErrorMessage).toContain('Reading user');
        });

        it('an authoritatively absent user is permanent; a present user the cache cannot load is retryable', async () => {
            WorkflowEnrollmentService.Instance.RegisterUserResolver(null);
            await enroll();
            const chunk = publisher.Requests[0].Payload;
            const missing = await WorkflowEnrollmentService.Instance.ProcessEnrollmentChunk(chunk, world.Provider, TEST_USER);
            expect(missing.Failed[0]).toMatchObject({ Retryable: false });
            expect(missing.Failed[0].ErrorMessage).toContain('was not found');

            const worldRunView = vi.mocked(RunView.prototype.RunView).getMockImplementation();
            if (!worldRunView) throw new Error('the test world must have installed its RunView double');
            vi.mocked(RunView.prototype.RunView).mockImplementation(async function (this: RunView, params, user) {
                if (params.EntityName === 'MJ: Users') {
                    return { Success: true, Results: [{ ID: TEST_USER.ID }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                }
                return worldRunView.call(this, params, user);
            });
            Reflect.set(GetGlobalObjectStore() ?? {}, cacheKey, { UserByID: () => undefined, FindUser: async () => undefined });
            const flaky = await WorkflowEnrollmentService.Instance.ProcessEnrollmentChunk(chunk, world.Provider, TEST_USER);
            expect(flaky.Failed[0]).toMatchObject({ Retryable: true });

            Reflect.set(GetGlobalObjectStore() ?? {}, cacheKey, { UserByID: () => TEST_USER });
            const ok = await WorkflowEnrollmentService.Instance.ProcessEnrollmentChunk(chunk, world.Provider, TEST_USER);
            expect(ok.StartedGraphCount).toBe(1);
        });
    });
});

describe('M3 / L1 — canonical subject keys and strict chunk validation', () => {
    it('persists UUID-shaped subjects canonically and finds them in any spelling on case-sensitive PostgreSQL', async () => {
        setup('postgresql');
        const upper = 'D0000000-0000-4000-8000-0000000000AB';
        await enroll({ Subjects: [{ RecordID: upper }] });
        await processAll();
        expect(world.Enrollments[0].SubjectRecordID).toBe(upper.toLowerCase());

        // A legacy row written upper-case by a non-canonicalizing writer is still found.
        world.Enrollments[0].SubjectRecordID = upper;
        await enroll({ Subjects: [{ RecordID: upper.toLowerCase() }] });
        const [again] = await processAll();
        expect(again.Skipped[0]?.Reason).toBe('DuplicateKey');
        expect(world.Enrollments).toHaveLength(1);
    });

    it('keeps non-UUID keys case-sensitive on PostgreSQL', async () => {
        setup('postgresql');
        await enroll({ Subjects: [{ RecordID: 'acct-ABC' }] });
        await processAll();
        await enroll({ Subjects: [{ RecordID: 'acct-abc' }] });
        const [second] = await processAll();
        expect(second.EnrolledIDs).toHaveLength(1);
        expect(world.Enrollments.map((e) => e.SubjectRecordID).sort()).toEqual(['acct-ABC', 'acct-abc']);
    });

    it('M3: a legacy MIXED-case UUID subject row is found on strict PostgreSQL (review repro)', async () => {
        setup('postgresql');
        const legacy = 'AaAaAAAA-0000-4000-8000-000000000001';
        world.SeedEnrollment({ SubjectRecordID: legacy, ReenrollmentKey: 'default', Status: 'Completed', RootTaskID: randomUUID() });
        await enroll({ Subjects: [{ RecordID: legacy.toLowerCase() }] });
        const [again] = await processAll();
        expect(again.Skipped[0]?.Reason).toBe('DuplicateKey');
        expect(world.Enrollments).toHaveLength(1);
    });

    it('SubjectIdentity canonicalizes UUIDs only; the store folds case for UUID keys only', () => {
        expect(SubjectIdentity(' D0000000-0000-4000-8000-0000000000AB ')).toBe('d0000000-0000-4000-8000-0000000000ab');
        expect(SubjectIdentity(' Acct-ABC ')).toBe('Acct-ABC');
        expect(BuildSubjectRecordIDPredicate(['D0000000-0000-4000-8000-0000000000AB'])).toBe("LOWER(SubjectRecordID) = 'd0000000-0000-4000-8000-0000000000ab'");
        expect(BuildSubjectRecordIDPredicate(['Acct-ABC'])).toBe("SubjectRecordID = 'Acct-ABC'");
        expect(BuildSubjectRecordIDPredicate(['D0000000-0000-4000-8000-0000000000AB', 'd0000000-0000-4000-8000-0000000000ac', "O'Brien", 'x'])).toBe(
            "(LOWER(SubjectRecordID) IN ('d0000000-0000-4000-8000-0000000000ab','d0000000-0000-4000-8000-0000000000ac') OR SubjectRecordID IN ('O''Brien','x'))",
        );
        expect(BuildSubjectRecordIDPredicate([])).toBe('1=0');
    });

    it('refuses a malformed chunk outright (permanent) instead of processing part of it', async () => {
        await enroll();
        const chunk = publisher.Requests[0].Payload;
        expect(ValidateEnrollChunkPayload({ ...chunk, AgentID: 'nope' })).toEqual([expect.stringContaining('AgentID')]);
        expect(ValidateEnrollChunkPayload({ ...chunk, Subjects: [] })).toEqual([expect.stringContaining('Subjects')]);
        const r = await WorkflowEnrollmentService.Instance.ProcessEnrollmentChunk({ ...chunk, SubjectEntityID: "x' OR 1=1" }, world.Provider, TEST_USER);
        expect(r.Failed.every((f) => !f.Retryable)).toBe(true);
        expect(world.Enrollments).toHaveLength(0);
    });

    it('fails a malformed subject permanently while enrolling the valid ones in the chunk', async () => {
        await enroll({ Subjects: ids(1) });
        const chunk = publisher.Requests[0].Payload;
        const r = await WorkflowEnrollmentService.Instance.ProcessEnrollmentChunk(
            { ...chunk, Subjects: [...chunk.Subjects, { RecordID: '   ' }] }, world.Provider, TEST_USER);
        expect(r.EnrolledIDs).toHaveLength(1);
        expect(r.Failed).toEqual([{ RecordID: '   ', ErrorMessage: expect.stringContaining('non-empty'), Retryable: false }]);
        expect(ValidateEnrollmentSubject({ RecordID: 'ok' })).toBeNull();
    });
});

describe('workflow-enrollment-policy (pure rules behind EnrollAudience)', () => {
    const prior = (over: Partial<PriorEnrollmentRow>): PriorEnrollmentRow => ({
        ID: crypto.randomUUID(), Status: 'Completed', ReenrollmentKey: 'default', RootTaskID: crypto.randomUUID(), EnrolledAt: new Date(0), CompletedAt: new Date(0), ...over,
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
        expect(EvaluateReenrollment(multiple, [prior({ Status: 'Active', ReenrollmentKey: 'defaultX' })], 'default', Date.now(), 'b').Outcome).toBe('Enroll');
    });

    it('R3-1: only the exact policy suffix shapes derive from a base key — a caller key with a colon does not', () => {
        expect(KeyDerivesFromBase('spring', 'spring')).toBe(true);
        expect(KeyDerivesFromBase('spring:cd:493827', 'spring')).toBe(true);
        expect(KeyDerivesFromBase('spring:run:f0000000-0000-4000-8000-000000000123', 'spring')).toBe(true);
        expect(KeyDerivesFromBase('spring:vip', 'spring')).toBe(false);
        expect(KeyDerivesFromBase('spring:cd:', 'spring')).toBe(false);
        expect(KeyDerivesFromBase('spring:cd:vip', 'spring')).toBe(false);
        expect(KeyDerivesFromBase('spring:run:', 'spring')).toBe(false);
        expect(KeyDerivesFromBase('spring:run:a:b', 'spring')).toBe(false);
        expect(KeyDerivesFromBase('springtime', 'spring')).toBe(false);
    });

    it('resumes an exact-key row that never got a graph, and only such a row', () => {
        const once = ResolveReenrollmentPolicy(null);
        const unlinkedFailed = prior({ Status: 'Failed', RootTaskID: null });
        expect(EvaluateReenrollment(once, [unlinkedFailed], 'default', Date.now(), 'b')).toEqual({ Outcome: 'Resume', ReenrollmentKey: 'default', EnrollmentID: unlinkedFailed.ID });
        expect(EvaluateReenrollment(once, [prior({ Status: 'Failed' })], 'default', Date.now(), 'b')).toEqual({ Outcome: 'Skip', Reason: 'DuplicateKey' });
        expect(EvaluateReenrollment(once, [prior({ Status: 'Exited Goal', RootTaskID: null })], 'default', Date.now(), 'b')).toEqual({ Outcome: 'Skip', Reason: 'DuplicateKey' });
    });

    it('R4-3: resumes an unlinked Failed cooldown enrollment matched by DeliveryIdentity even across window boundaries', () => {
        const cooldown = ResolveReenrollmentPolicy({ ReenrollmentPolicy: 'Cooldown', CooldownHours: 1 });
        const delivery = 'D1000000-0000-4000-8000-000000000001';
        const unlinkedFailed = prior({ Status: 'Failed', RootTaskID: null, ReenrollmentKey: 'default:cd:0', DeliveryIdentity: delivery });
        const t2HoursLater = 2 * 3_600_000;
        expect(EvaluateReenrollment(cooldown, [unlinkedFailed], 'default', t2HoursLater, 'new-batch', delivery)).toEqual({
            Outcome: 'Resume',
            ReenrollmentKey: 'default:cd:2',
            EnrollmentID: unlinkedFailed.ID,
        });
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
