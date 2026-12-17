import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockRunView } = vi.hoisted(() => ({
    mockRunView: vi.fn(),
}));

vi.mock('@memberjunction/global', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@memberjunction/global')>()),
    RegisterClass: () => (_target: Function) => {},
}));

vi.mock('@memberjunction/actions', () => ({
    BaseAction: class {},
}));

vi.mock('@memberjunction/core', () => ({
    Metadata: class {},
    UserInfo: class {},
    LogError: vi.fn(),
    RunView: class {
        RunView = mockRunView;
        static FromMetadataProvider() {
            return { RunView: mockRunView };
        }
    },
}));

vi.mock('@memberjunction/core-entities', () => ({
    MJScheduledJobEntity: class {},
    MJScheduledJobTypeEntity: class {},
}));

import type { RunActionParams } from '@memberjunction/actions-base';
import type { UserInfo } from '@memberjunction/core';
import { QueryScheduledJobsAction, type ScheduledJobSummary } from '../QueryJobsAction';

class TestableQueryJobsAction extends QueryScheduledJobsAction {
    public Run(params: RunActionParams) {
        return this.InternalRunAction(params);
    }
}

const AGENT_TYPE_ID = 'A1111111-1111-1111-1111-111111111111';
const ACTION_TYPE_ID = 'B2222222-2222-2222-2222-222222222222';
const JOB_ID = 'C3333333-3333-3333-3333-333333333333';
const OWNER_ID = 'D4444444-4444-4444-4444-444444444444';

const mockUser = { ID: OWNER_ID, Name: 'Test User' } as unknown as UserInfo;

function makeParams(inputParams: Array<{ Name: string; Value: string | number | boolean }> = []): RunActionParams {
    return {
        Params: inputParams.map(p => ({ ...p, Type: 'Input' })),
        ContextUser: mockUser,
    } as unknown as RunActionParams;
}

describe('QueryScheduledJobsAction', () => {
    let action: TestableQueryJobsAction;

    beforeEach(() => {
        action = new TestableQueryJobsAction();
        mockRunView.mockReset();
    });

    it('queries with ResultType simple and returns plain JSON-serializable job objects with all expected fields', async () => {
        const nextRun = new Date('2026-12-01T10:00:00.000Z');
        const lastRun = new Date('2026-12-01T09:00:00.000Z');
        const row: ScheduledJobSummary = {
            ID: JOB_ID,
            Name: 'Hourly Vote Check-In',
            Description: 'Posts vote count summary',
            JobTypeID: AGENT_TYPE_ID,
            JobType: 'Agent',
            CronExpression: '0 * * * *',
            Timezone: 'UTC',
            Status: 'Active',
            OwnerUserID: OWNER_ID,
            NextRunAt: nextRun,
            LastRunAt: lastRun,
            RunCount: 12,
            SuccessCount: 11,
            FailureCount: 1,
            ConcurrencyMode: 'Skip',
            MissedRunPolicy: 'RunOnce',
            Configuration: '{"AgentID":"123"}',
        };

        mockRunView.mockResolvedValueOnce({
            Success: true,
            Results: [row],
        });

        const params = makeParams([{ Name: 'Status', Value: 'Active' }]);
        const result = await action.Run(params);

        expect(result.Success).toBe(true);
        expect(result.ResultCode).toBe('SUCCESS');

        expect(mockRunView).toHaveBeenCalledWith(
            expect.objectContaining({
                EntityName: 'MJ: Scheduled Jobs',
                ResultType: 'simple',
                ExtraFilter: "Status = 'Active'",
                Fields: expect.arrayContaining([
                    'ID', 'Name', 'Description', 'JobTypeID', 'JobType', 'CronExpression',
                    'Timezone', 'Status', 'OwnerUserID', 'NextRunAt', 'LastRunAt',
                    'RunCount', 'SuccessCount', 'FailureCount', 'ConcurrencyMode',
                    'MissedRunPolicy', 'Configuration',
                ]),
            }),
            mockUser
        );

        const jobsParam = params.Params.find(p => p.Name === 'Jobs' && p.Type === 'Output');
        expect(jobsParam).toBeDefined();

        const serialized = JSON.stringify(jobsParam!.Value);
        expect(serialized).not.toContain('[MJScheduledJobEntityServer]');
        const parsed = JSON.parse(serialized) as Array<Record<string, unknown>>;
        expect(parsed).toHaveLength(1);
        expect(parsed[0]).toEqual({
            ID: JOB_ID,
            Name: 'Hourly Vote Check-In',
            Description: 'Posts vote count summary',
            JobTypeID: AGENT_TYPE_ID,
            JobType: 'Agent',
            CronExpression: '0 * * * *',
            Timezone: 'UTC',
            Status: 'Active',
            OwnerUserID: OWNER_ID,
            NextRunAt: nextRun.toISOString(),
            LastRunAt: lastRun.toISOString(),
            RunCount: 12,
            SuccessCount: 11,
            FailureCount: 1,
            ConcurrencyMode: 'Skip',
            MissedRunPolicy: 'RunOnce',
            Configuration: '{"AgentID":"123"}',
        });
    });

    it('resolves JobTypeID by job type name before filtering', async () => {
        mockRunView
            .mockResolvedValueOnce({
                Success: true,
                Results: [
                    { ID: AGENT_TYPE_ID, Name: 'Agent', DriverClass: 'AgentScheduledJob' },
                    { ID: ACTION_TYPE_ID, Name: 'Action', DriverClass: 'ActionScheduledJob' },
                ],
            })
            .mockResolvedValueOnce({
                Success: true,
                Results: [],
            });

        const params = makeParams([{ Name: 'JobTypeID', Value: 'agent' }]);
        const result = await action.Run(params);

        expect(result.Success).toBe(true);
        expect(mockRunView).toHaveBeenNthCalledWith(
            1,
            expect.objectContaining({
                EntityName: 'MJ: Scheduled Job Types',
                Fields: ['ID', 'Name', 'DriverClass'],
                ResultType: 'simple',
            }),
            mockUser
        );
        expect(mockRunView).toHaveBeenNthCalledWith(
            2,
            expect.objectContaining({
                EntityName: 'MJ: Scheduled Jobs',
                ExtraFilter: `JobTypeID = '${AGENT_TYPE_ID}'`,
                ResultType: 'simple',
            }),
            mockUser
        );
    });

    it('returns VALIDATION_ERROR listing valid job types when JobTypeID is unknown', async () => {
        mockRunView.mockResolvedValueOnce({
            Success: true,
            Results: [
                { ID: AGENT_TYPE_ID, Name: 'Agent', DriverClass: 'AgentScheduledJob' },
                { ID: ACTION_TYPE_ID, Name: 'Action', DriverClass: 'ActionScheduledJob' },
            ],
        });

        const result = await action.Run(makeParams([{ Name: 'JobTypeID', Value: 'UnknownType' }]));

        expect(result.Success).toBe(false);
        expect(result.ResultCode).toBe('VALIDATION_ERROR');
        expect(result.Message).toContain('Agent');
        expect(result.Message).toContain(AGENT_TYPE_ID);
        expect(mockRunView).toHaveBeenCalledTimes(1);
    });

    it('returns VALIDATION_ERROR listing all valid statuses for invalid Status filter', async () => {
        const result = await action.Run(makeParams([{ Name: 'Status', Value: 'Bogus' }]));

        expect(result.Success).toBe(false);
        expect(result.ResultCode).toBe('VALIDATION_ERROR');
        expect(result.Message).toContain('Active, Disabled, Expired, Paused, Pending');
        expect(mockRunView).not.toHaveBeenCalled();
    });

    it('refuses a JobTypeID that is not a valid UUID or job type before any filter is built', async () => {
        mockRunView.mockResolvedValue({ Success: true, Results: [] });
        const marker = "' OR '1'='1";

        const result = await action.Run(makeParams([{ Name: 'JobTypeID', Value: `aaaaaaaa-0000-0000-0000-000000000001${marker}` }]));

        const filters = mockRunView.mock.calls.map((c) => String((c[0] as { ExtraFilter?: string }).ExtraFilter ?? ''));
        expect(filters.filter((f) => f.includes(marker))).toEqual([]);
        expect(result.Success).toBe(false);
    });

    it('does not return the data provider error text when the query fails', async () => {
        mockRunView.mockResolvedValue({ Success: false, ErrorMessage: 'provider-detail-marker' });

        const result = await action.Run(makeParams([]));

        expect(result.Success).toBe(false);
        expect(result.Message).not.toContain('provider-detail-marker');
    });
});
