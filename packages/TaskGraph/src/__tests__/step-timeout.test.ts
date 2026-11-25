/**
 * `policy.timeoutSeconds` enforcement: the pure budget/race helpers, and the dispatcher treating a
 * step that outlives its budget as a failed run — recorded through the guarded completion write (which
 * releases the claim) or handed to the retry policy, with the claim heartbeat stopped either way.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { MJTaskEntity, MJTaskEntity_ITaskStepConfiguration } from '@memberjunction/core-entities';
import { TaskGraphDispatcher, type ClaimedTaskCandidate } from '../TaskGraphDispatcher';
import { BuildTaskGraphParentInputPayload, ParseTaskGraphParentMetadata } from '../TaskGraphService';
import { RaceStepTimeout, STEP_TIMEOUT_RESULT_CODE, StepTimeoutMessage, StepTimeoutMs } from '../step-timeout';
import type { TaskActionRunner, TaskAgentRunner } from '../types';

const TEST_USER = { ID: '00000000-0000-0000-0000-000000000001', Name: 'Tester', IsActive: true } as UserInfo;

describe('StepTimeoutMs', () => {
    it('reads a positive budget in milliseconds', () => {
        expect(StepTimeoutMs({ policy: { timeoutSeconds: 30 } })).toBe(30_000);
        expect(StepTimeoutMs({ policy: { timeoutSeconds: 0.25 } })).toBe(250);
    });

    it.each<[string, MJTaskEntity_ITaskStepConfiguration | null | undefined]>([
        ['no configuration', null],
        ['no policy', {}],
        ['no timeout', { policy: { retryCount: 2 } }],
        ['zero', { policy: { timeoutSeconds: 0 } }],
        ['negative', { policy: { timeoutSeconds: -5 } }],
        ['non-finite', { policy: { timeoutSeconds: Number.POSITIVE_INFINITY } }],
    ])('means no timeout for %s', (_label, config) => {
        expect(StepTimeoutMs(config)).toBeNull();
    });

    it('clamps a budget past what a timer can hold instead of firing immediately', () => {
        expect(StepTimeoutMs({ policy: { timeoutSeconds: 60 * 60 * 24 * 365 } })).toBe(2_147_483_647);
    });
});

describe('RaceStepTimeout', () => {
    afterEach(() => { vi.useRealTimers(); });

    it('returns the body result when it finishes in time', async () => {
        await expect(RaceStepTimeout(Promise.resolve('done'), 1000, () => 'timed out')).resolves.toBe('done');
    });

    it('waits for the body however long it takes when there is no budget', async () => {
        vi.useFakeTimers();
        let resolveBody: (v: string) => void = () => undefined;
        const raced = RaceStepTimeout(new Promise<string>((r) => { resolveBody = r; }), null, () => 'timed out');
        await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
        resolveBody('late but fine');
        await expect(raced).resolves.toBe('late but fine');
    });

    it('resolves with the timeout outcome when the budget elapses first', async () => {
        vi.useFakeTimers();
        const raced = RaceStepTimeout(new Promise<string>(() => undefined), 5000, () => 'timed out');
        await vi.advanceTimersByTimeAsync(5000);
        await expect(raced).resolves.toBe('timed out');
    });

    it('propagates a body rejection that lands before the budget', async () => {
        await expect(RaceStepTimeout(Promise.reject(new Error('boom')), 1000, () => 'timed out')).rejects.toThrow('boom');
    });

    it('swallows a rejection from an abandoned body', async () => {
        vi.useFakeTimers();
        const unhandled = vi.fn();
        process.on('unhandledRejection', unhandled);
        let rejectBody: (e: Error) => void = () => undefined;
        const raced = RaceStepTimeout(new Promise<string>((_r, rej) => { rejectBody = rej; }), 100, () => 'timed out');
        await vi.advanceTimersByTimeAsync(100);
        await expect(raced).resolves.toBe('timed out');
        rejectBody(new Error('after the fact'));
        await vi.advanceTimersByTimeAsync(0);
        process.off('unhandledRejection', unhandled);
        expect(unhandled).not.toHaveBeenCalled();
    });

    it('clears its timer when the body wins', async () => {
        vi.useFakeTimers();
        await RaceStepTimeout(Promise.resolve(1), 60_000, () => 0);
        expect(vi.getTimerCount()).toBe(0);
    });
});

describe('TaskGraphDispatcher step timeout', () => {
    afterEach(() => { vi.useRealTimers(); });

    function makeTask(configuration: MJTaskEntity_ITaskStepConfiguration): MJTaskEntity {
        return {
            ID: 'task-1', ParentID: 'graph-1', Name: 'Slow Step', Status: 'In Progress', StepType: 'Action',
            ActionID: 'act-1', AgentID: null, PromptID: null, UserID: null, AttemptCount: 0,
            InputPayload: JSON.stringify({}), OutputPayload: null,
            Configuration: JSON.stringify(configuration), ConfigurationObject: configuration,
            Load: vi.fn().mockResolvedValue(true), Save: vi.fn().mockResolvedValue(true),
        } as unknown as MJTaskEntity;
    }

    function makeParent(): MJTaskEntity {
        const bag = BuildTaskGraphParentInputPayload({
            continuation: 'none', reinvokeDepth: 1, failureSemantics: 'block',
            submittedByAgentRunID: 'run-1', submittedByUserID: TEST_USER.ID, invocation: null,
        });
        return {
            ID: 'graph-1', ParentID: null, Name: 'Graph', Status: 'In Progress', UserID: TEST_USER.ID,
            AgentID: null, AgentRunID: 'run-1', InputPayload: JSON.stringify(bag),
        } as unknown as MJTaskEntity;
    }

    type Harness = {
        dispatcher: TaskGraphDispatcher;
        claims: { CompleteClaimed: ReturnType<typeof vi.fn>; Heartbeat: ReturnType<typeof vi.fn>; TryScheduleRetry: ReturnType<typeof vi.fn> };
        run: (task: MJTaskEntity) => Promise<void>;
        heartbeats: Map<string, ReturnType<typeof setInterval>>;
    };

    function makeHarness(actionRunner: TaskActionRunner, allowedRetries = 0): Harness {
        const provider = {} as IMetadataProvider;
        const agentRunner: TaskAgentRunner = { RunAgentForTask: vi.fn() };
        const dispatcher = new TaskGraphDispatcher(
            { CreateProvider: async () => provider },
            agentRunner,
            TEST_USER,
            { InstanceID: 'timeout-test', HeartbeatIntervalSeconds: 1, ClaimTTLSeconds: 5 },
            undefined,
            undefined,
            actionRunner,
        );
        const internals = dispatcher as unknown as {
            claims: Harness['claims'];
            allowedRetries: () => Promise<number>;
            heartbeats: Map<string, ReturnType<typeof setInterval>>;
            running: boolean;
            executeClaimed(c: ClaimedTaskCandidate): Promise<void>;
        };
        internals.running = true;
        internals.claims.CompleteClaimed = vi.fn().mockResolvedValue(true);
        internals.claims.Heartbeat = vi.fn().mockResolvedValue(true);
        internals.claims.TryScheduleRetry = vi.fn().mockResolvedValue(true);
        internals.allowedRetries = async () => allowedRetries;
        const parent = makeParent();
        return {
            dispatcher,
            claims: internals.claims,
            heartbeats: internals.heartbeats,
            run: (task) => internals.executeClaimed({
                ID: task.ID, taskId: task.ID, ParentID: task.ParentID, Name: task.Name,
                taskEntity: task, parentTask: parent,
                parentMetadata: ParseTaskGraphParentMetadata(parent.InputPayload),
                dependencyOutputs: new Map<string, unknown>(),
            }),
        };
    }

    it('fails a step that runs past its timeoutSeconds and releases its claim', async () => {
        vi.useFakeTimers();
        const hung: TaskActionRunner = { RunActionForTask: vi.fn(() => new Promise(() => undefined)) };
        const h = makeHarness(hung);
        const executing = h.run(makeTask({ policy: { timeoutSeconds: 3 } }));

        await vi.advanceTimersByTimeAsync(2_000);
        expect(h.claims.CompleteClaimed).not.toHaveBeenCalled();
        expect(h.heartbeats.size).toBe(1);

        await vi.advanceTimersByTimeAsync(1_000);
        await executing;

        expect(h.claims.CompleteClaimed).toHaveBeenCalledTimes(1);
        const outcome = h.claims.CompleteClaimed.mock.calls[0][2] as { Status: string; ErrorMessage: string };
        expect(outcome.Status).toBe('Failed');
        expect(outcome.ErrorMessage).toBe(StepTimeoutMessage('Slow Step', 3000));
        // The heartbeat is gone: the hung body can no longer renew the lease.
        expect(h.heartbeats.size).toBe(0);
        const beatsAtTimeout = h.claims.Heartbeat.mock.calls.length;
        await vi.advanceTimersByTimeAsync(10_000);
        expect(h.claims.Heartbeat.mock.calls.length).toBe(beatsAtTimeout);
    });

    it('hands a timed-out step to the retry policy rather than failing it outright', async () => {
        vi.useFakeTimers();
        const hung: TaskActionRunner = { RunActionForTask: vi.fn(() => new Promise(() => undefined)) };
        const h = makeHarness(hung, 2);
        const executing = h.run(makeTask({ policy: { timeoutSeconds: 1, retryCount: 2 } }));
        await vi.advanceTimersByTimeAsync(1_000);
        await executing;

        expect(h.claims.TryScheduleRetry).toHaveBeenCalledTimes(1);
        expect(h.claims.TryScheduleRetry.mock.calls[0][4]).toBe(StepTimeoutMessage('Slow Step', 1000));
        expect(h.claims.CompleteClaimed).not.toHaveBeenCalled();
    });

    it('records a step that finishes inside its budget normally', async () => {
        const quick: TaskActionRunner = { RunActionForTask: vi.fn(async () => ({ Success: true, Output: { ok: true } })) };
        const h = makeHarness(quick);
        await h.run(makeTask({ policy: { timeoutSeconds: 30 } }));

        const outcome = h.claims.CompleteClaimed.mock.calls[0][2] as { Status: string; OutputPayload: string };
        expect(outcome.Status).toBe('Complete');
        expect(JSON.parse(outcome.OutputPayload)).toEqual({ ok: true });
    });

    it('does not time out a step without a budget', async () => {
        vi.useFakeTimers();
        let finish: () => void = () => undefined;
        const slow: TaskActionRunner = {
            RunActionForTask: vi.fn(() => new Promise((r) => { finish = () => r({ Success: true, Output: {} }); })),
        };
        const h = makeHarness(slow);
        const executing = h.run(makeTask({}));
        await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
        expect(h.claims.CompleteClaimed).not.toHaveBeenCalled();
        finish();
        await executing;
        expect((h.claims.CompleteClaimed.mock.calls[0][2] as { Status: string }).Status).toBe('Complete');
    });

    type SlotInternals = {
        abandonedBodies: Set<Promise<void>>;
        busySlots: number;
        propagateAndRollup: () => Promise<unknown[]>;
        findClaimableTasks: ReturnType<typeof vi.fn>;
        pollOnce(): Promise<void>;
        config: { MaxConcurrentTasks: number };
    };

    it('keeps the timed-out body\'s slot until the body settles: it is still work on this process', async () => {
        vi.useFakeTimers();
        let finish: () => void = () => undefined;
        const hung: TaskActionRunner = {
            RunActionForTask: vi.fn(() => new Promise((r) => { finish = () => r({ Success: true, Output: {} }); })),
        };
        const h = makeHarness(hung);
        const internals = h.dispatcher as unknown as SlotInternals;
        const executing = h.run(makeTask({ policy: { timeoutSeconds: 1 } }));
        await vi.advanceTimersByTimeAsync(1_000);
        await executing;

        // The step is recorded, its claim released — but the body is still running.
        expect(h.claims.CompleteClaimed).toHaveBeenCalledTimes(1);
        expect(internals.abandonedBodies.size).toBe(1);
        expect(internals.busySlots).toBe(1);

        finish();
        await vi.advanceTimersByTimeAsync(0);
        expect(internals.abandonedBodies.size).toBe(0);
        // Its late result is discarded: the outcome was already written.
        expect(h.claims.CompleteClaimed).toHaveBeenCalledTimes(1);
    });

    it('claims nothing while abandoned bodies fill MaxConcurrentTasks', async () => {
        vi.useFakeTimers();
        const hung: TaskActionRunner = { RunActionForTask: vi.fn(() => new Promise(() => undefined)) };
        const h = makeHarness(hung);
        const internals = h.dispatcher as unknown as SlotInternals;
        internals.config.MaxConcurrentTasks = 1;
        const executing = h.run(makeTask({ policy: { timeoutSeconds: 1 } }));
        await vi.advanceTimersByTimeAsync(1_000);
        await executing;

        internals.propagateAndRollup = async () => [];
        internals.findClaimableTasks = vi.fn().mockResolvedValue({ tasks: [], stats: new Map() });
        await internals.pollOnce();

        expect(internals.findClaimableTasks).not.toHaveBeenCalled();
    });

    it('Stop() waits for an abandoned body to settle before returning', async () => {
        vi.useFakeTimers();
        let finish: () => void = () => undefined;
        const hung: TaskActionRunner = {
            RunActionForTask: vi.fn(() => new Promise((r) => { finish = () => r({ Success: true, Output: {} }); })),
        };
        const h = makeHarness(hung);
        const internals = h.dispatcher as unknown as SlotInternals;
        const executing = h.run(makeTask({ policy: { timeoutSeconds: 1 } }));
        await vi.advanceTimersByTimeAsync(1_000);
        await executing;

        let stopped = false;
        const stopping = h.dispatcher.Stop().then(() => { stopped = true; });
        await vi.advanceTimersByTimeAsync(5_000);
        expect(stopped).toBe(false);

        finish();
        await vi.advanceTimersByTimeAsync(100);
        await stopping;
        expect(stopped).toBe(true);
        expect(internals.abandonedBodies.size).toBe(0);
    });

    it('says a timed-out step\'s effects are unknown, not absent', () => {
        expect(StepTimeoutMessage('Send Invoice', 3000)).toMatch(/may still complete/);
    });

    it('carries the TIMEOUT result code', () => {
        expect(STEP_TIMEOUT_RESULT_CODE).toBe('TIMEOUT');
    });
});
