import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { WorkContext, WorkJson, WorkMessage } from '@memberjunction/work-queue';

const { runClaimedImmediateMock, userByIdMock } = vi.hoisted(() => ({
    runClaimedImmediateMock: vi.fn(),
    userByIdMock: vi.fn(),
}));

vi.mock('@memberjunction/scheduling-engine', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/scheduling-engine')>();
    return {
        ...actual,
        UserRoutineDispatcherDriver: class {
            RunClaimedRoutineImmediate = runClaimedImmediateMock;
        },
    };
});

vi.mock('@memberjunction/generic-database-provider', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/generic-database-provider')>();
    return {
        ...actual,
        UserCache: {
            Instance: {
                UserByID: userByIdMock,
            },
        },
    };
});

import {
    AGENT_WAKE_IMMEDIATE_HANDLER_KEY,
    AgentWakeImmediateWorkHandler,
    type AgentWakeImmediateWorkPayload,
} from '../services/CommsWorkQueueHandlers.js';

const ROUTINE_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const NEXT_RUN_AT = new Date('2026-12-30T14:00:00.000Z');

function createHandler(routineRow: Record<string, unknown> | null) {
    const provider = {
        async RunView() {
            return { Success: true, Results: routineRow ? [routineRow] : [] };
        },
    } as unknown as IMetadataProvider;
    const handler = new AgentWakeImmediateWorkHandler();
    (handler as unknown as { Provider: IMetadataProvider; ContextUser: UserInfo }).Provider = provider;
    (handler as unknown as { Provider: IMetadataProvider; ContextUser: UserInfo }).ContextUser = { ID: USER_ID } as unknown as UserInfo;
    return handler;
}

const workContext = {
    Log: { Info: vi.fn(), Warn: vi.fn(), Error: vi.fn(), Debug: vi.fn() },
} as unknown as WorkContext;

const makeMessage = (): WorkMessage<AgentWakeImmediateWorkPayload & WorkJson> =>
    ({
        ID: 'msg-1',
        Topic: AGENT_WAKE_IMMEDIATE_HANDLER_KEY,
        Payload: {
            RoutineID: ROUTINE_ID,
            UserID: USER_ID,
            TargetAgentID: null,
            Channel: 'SMS',
            ExpectedNextRunAtISO: NEXT_RUN_AT.toISOString(),
            RequestedAtISO: NEXT_RUN_AT.toISOString(),
        },
    }) as unknown as WorkMessage<AgentWakeImmediateWorkPayload & WorkJson>;

describe('AgentWakeImmediateWorkHandler', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        userByIdMock.mockReturnValue({ ID: USER_ID, IsActive: true });
    });

    it('claims and executes active routine atomically and returns complete on Succeeded or Skipped', async () => {
        const routine = { ID: ROUTINE_ID, UserID: USER_ID, Status: 'Active', NextRunAt: NEXT_RUN_AT };
        runClaimedImmediateMock.mockResolvedValueOnce({ Claimed: true, Summary: { RoutineID: ROUTINE_ID, RunStatus: 'Success', Notified: false } });
        const handler = createHandler(routine);
        const outcome = await handler.Handle(makeMessage(), workContext);
        expect(outcome.Kind).toBe('Complete');
        expect(runClaimedImmediateMock).toHaveBeenCalledTimes(1);
    });

    it('returns complete without duplicate execution when atomic claim loses race to cron or another worker', async () => {
        const routine = { ID: ROUTINE_ID, UserID: USER_ID, Status: 'Active', NextRunAt: NEXT_RUN_AT };
        runClaimedImmediateMock.mockResolvedValueOnce({ Claimed: false });
        const handler = createHandler(routine);
        const outcome = await handler.Handle(makeMessage(), workContext);
        expect(outcome.Kind).toBe('Complete');
    });

    it('returns Retry when RoutineExecutionSummary reports Failed or TimedOut (never silently Complete)', async () => {
        const routine = { ID: ROUTINE_ID, UserID: USER_ID, Status: 'Active', NextRunAt: NEXT_RUN_AT };
        runClaimedImmediateMock.mockResolvedValueOnce({ Claimed: true, Summary: { RoutineID: ROUTINE_ID, RunStatus: 'Failed', Notified: false } });
        const handler = createHandler(routine);
        const outcome = await handler.Handle(makeMessage(), workContext);
        expect(outcome.Kind).toBe('Retry');
    });

    it('no-ops cleanly when routine was already dispatched (NextRunAt is null)', async () => {
        const routine = { ID: ROUTINE_ID, UserID: USER_ID, Status: 'Active', NextRunAt: null };
        const handler = createHandler(routine);
        const outcome = await handler.Handle(makeMessage(), workContext);
        expect(outcome.Kind).toBe('Complete');
        expect(runClaimedImmediateMock).not.toHaveBeenCalled();
    });

    it('does not claim a newer wake when ExpectedNextRunAtISO does not match routine.NextRunAt', async () => {
        const newerWake = new Date('2026-12-30T14:05:00.000Z');
        const routine = { ID: ROUTINE_ID, UserID: USER_ID, Status: 'Active', NextRunAt: newerWake };
        const handler = createHandler(routine);
        const outcome = await handler.Handle(makeMessage(), workContext);
        expect(outcome.Kind).toBe('Complete');
        expect(runClaimedImmediateMock).not.toHaveBeenCalled();
    });
});
