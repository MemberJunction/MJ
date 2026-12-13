import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockParseExpression, mockRunView, mockGetEntityObject } = vi.hoisted(() => ({
    mockParseExpression: vi.fn(),
    mockRunView: vi.fn(),
    mockGetEntityObject: vi.fn(),
}));

vi.mock('cron-parser', () => ({
    default: { parseExpression: mockParseExpression },
    parseExpression: mockParseExpression,
}));

vi.mock('@memberjunction/global', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@memberjunction/global')>()),
    RegisterClass: () => (_target: Function) => {},
}));

vi.mock('@memberjunction/actions', () => ({
    BaseAction: class {},
}));

vi.mock('@memberjunction/core', () => ({
    Metadata: class {
        GetEntityObject = mockGetEntityObject;
    },
    UserInfo: class {},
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
import { CreateScheduledJobAction } from '../CreateJobAction';
import { UpdateScheduledJobAction } from '../UpdateJobAction';

class TestableCreateJobAction extends CreateScheduledJobAction {
    public Run(params: RunActionParams) {
        return this.InternalRunAction(params);
    }
}

class TestableUpdateJobAction extends UpdateScheduledJobAction {
    public Run(params: RunActionParams) {
        return this.InternalRunAction(params);
    }
}

const AGENT_TYPE_ID = 'A1111111-1111-1111-1111-111111111111';
const ACTION_TYPE_ID = 'B2222222-2222-2222-2222-222222222222';
const UNKNOWN_TYPE_ID = '99999999-9999-9999-9999-999999999999';
const JOB_ID = 'C3333333-3333-3333-3333-333333333333';
const mockUser = { ID: 'D4444444-4444-4444-4444-444444444444', Name: 'Test User' } as unknown as UserInfo;

const JOB_TYPES = [
    { ID: AGENT_TYPE_ID, Name: 'Agent', DriverClass: 'AgentScheduledJob' },
    { ID: ACTION_TYPE_ID, Name: 'Action', DriverClass: 'ActionScheduledJob' },
];

interface FakeJobEntity {
    ID: string;
    Name: string;
    JobTypeID: string;
    CronExpression: string;
    Status: string;
    Timezone: string;
    Description: string | null;
    LatestResult?: { Message?: string };
    NewRecord: ReturnType<typeof vi.fn>;
    Load: ReturnType<typeof vi.fn>;
    Save: ReturnType<typeof vi.fn>;
}

function makeFakeJob(overrides: Partial<FakeJobEntity> = {}): FakeJobEntity {
    return {
        ID: JOB_ID,
        Name: 'Existing Job',
        JobTypeID: AGENT_TYPE_ID,
        CronExpression: '0 * * * *',
        Status: 'Active',
        Timezone: 'UTC',
        Description: null,
        NewRecord: vi.fn(),
        Load: vi.fn().mockResolvedValue(true),
        Save: vi.fn().mockResolvedValue(true),
        ...overrides,
    };
}

function makeParams(inputParams: Array<{ Name: string; Value: string | number | boolean }>): RunActionParams {
    return {
        Params: inputParams.map(p => ({ ...p, Type: 'Input' })),
        ContextUser: mockUser,
    } as unknown as RunActionParams;
}

describe('CreateScheduledJobAction — JobTypeID resolution & validation', () => {
    let action: TestableCreateJobAction;

    beforeEach(() => {
        action = new TestableCreateJobAction();
        vi.clearAllMocks();
        mockParseExpression.mockReturnValue({});
    });

    it('resolves a job type name like "Agent" (case-insensitive) to its UUID before saving', async () => {
        mockRunView.mockResolvedValueOnce({ Success: true, Results: JOB_TYPES });
        const fakeJob = makeFakeJob();
        mockGetEntityObject.mockResolvedValueOnce(fakeJob);

        const params = makeParams([
            { Name: 'Name', Value: 'Vote Check-In' },
            { Name: 'JobTypeID', Value: 'agent' },
            { Name: 'CronExpression', Value: '*/15 * * * *' },
        ]);

        const result = await action.Run(params);

        expect(result.Success).toBe(true);
        expect(result.ResultCode).toBe('SUCCESS');
        expect(fakeJob.JobTypeID).toBe(AGENT_TYPE_ID);
        expect(fakeJob.Save).toHaveBeenCalledTimes(1);
    });

    it('accepts optional JobType / JobTypeName aliases and matches DriverClass case-insensitively', async () => {
        mockRunView.mockResolvedValueOnce({ Success: true, Results: JOB_TYPES });
        const fakeJob = makeFakeJob();
        mockGetEntityObject.mockResolvedValueOnce(fakeJob);

        const params = makeParams([
            { Name: 'Name', Value: 'Action Runner Job' },
            { Name: 'JobTypeName', Value: 'actionscheduledjob' },
            { Name: 'CronExpression', Value: '0 0 * * *' },
        ]);

        const result = await action.Run(params);

        expect(result.Success).toBe(true);
        expect(fakeJob.JobTypeID).toBe(ACTION_TYPE_ID);
        expect(fakeJob.Save).toHaveBeenCalledTimes(1);
    });

    it('accepts a valid UUID that exists in MJ: Scheduled Job Types', async () => {
        mockRunView.mockResolvedValueOnce({ Success: true, Results: JOB_TYPES });
        const fakeJob = makeFakeJob();
        mockGetEntityObject.mockResolvedValueOnce(fakeJob);

        const params = makeParams([
            { Name: 'Name', Value: 'UUID Job' },
            { Name: 'JobTypeID', Value: AGENT_TYPE_ID.toLowerCase() },
            { Name: 'CronExpression', Value: '0 0 * * *' },
        ]);

        const result = await action.Run(params);

        expect(result.Success).toBe(true);
        expect(fakeJob.JobTypeID).toBe(AGENT_TYPE_ID);
        expect(fakeJob.Save).toHaveBeenCalledTimes(1);
    });

    it('rejects an unrecognized non-UUID JobTypeID with VALIDATION_ERROR listing valid types and never saves', async () => {
        mockRunView.mockResolvedValueOnce({ Success: true, Results: JOB_TYPES });

        const params = makeParams([
            { Name: 'Name', Value: 'Bad Type Job' },
            { Name: 'JobTypeID', Value: 'NotAGuidOrType' },
            { Name: 'CronExpression', Value: '0 0 * * *' },
        ]);

        const result = await action.Run(params);

        expect(result.Success).toBe(false);
        expect(result.ResultCode).toBe('VALIDATION_ERROR');
        expect(result.Message).toContain('NotAGuidOrType');
        expect(result.Message).toContain(`'Agent' (${AGENT_TYPE_ID})`);
        expect(result.Message).toContain(`'Action' (${ACTION_TYPE_ID})`);
        expect(mockGetEntityObject).not.toHaveBeenCalled();
    });

    it('rejects a well-formed UUID that does not exist in MJ: Scheduled Job Types with VALIDATION_ERROR', async () => {
        mockRunView.mockResolvedValueOnce({ Success: true, Results: JOB_TYPES });

        const params = makeParams([
            { Name: 'Name', Value: 'Missing Type UUID Job' },
            { Name: 'JobTypeID', Value: UNKNOWN_TYPE_ID },
            { Name: 'CronExpression', Value: '0 0 * * *' },
        ]);

        const result = await action.Run(params);

        expect(result.Success).toBe(false);
        expect(result.ResultCode).toBe('VALIDATION_ERROR');
        expect(result.Message).toContain(UNKNOWN_TYPE_ID);
        expect(result.Message).toContain(`'Agent' (${AGENT_TYPE_ID})`);
        expect(mockGetEntityObject).not.toHaveBeenCalled();
    });
});

describe('UpdateScheduledJobAction — JobID & JobTypeID validation', () => {
    let action: TestableUpdateJobAction;

    beforeEach(() => {
        action = new TestableUpdateJobAction();
        vi.clearAllMocks();
        mockParseExpression.mockReturnValue({});
    });

    it('rejects an invalid non-UUID JobID before calling Load', async () => {
        const result = await action.Run(makeParams([
            { Name: 'JobID', Value: 'not-a-uuid' },
            { Name: 'Status', Value: 'Paused' },
        ]));

        expect(result.Success).toBe(false);
        expect(result.ResultCode).toBe('VALIDATION_ERROR');
        expect(result.Message).toContain('not-a-uuid');
        expect(mockGetEntityObject).not.toHaveBeenCalled();
    });

    it('resolves JobTypeID by name when updating a job', async () => {
        const fakeJob = makeFakeJob({ JobTypeID: AGENT_TYPE_ID });
        mockGetEntityObject.mockResolvedValueOnce(fakeJob);
        mockRunView.mockResolvedValueOnce({ Success: true, Results: JOB_TYPES });

        const result = await action.Run(makeParams([
            { Name: 'JobID', Value: JOB_ID },
            { Name: 'JobTypeID', Value: 'Action' },
        ]));

        expect(result.Success).toBe(true);
        expect(result.ResultCode).toBe('SUCCESS');
        expect(fakeJob.JobTypeID).toBe(ACTION_TYPE_ID);
        expect(fakeJob.Save).toHaveBeenCalledTimes(1);
    });

    it('rejects an invalid JobTypeID on update with VALIDATION_ERROR and does not save', async () => {
        const fakeJob = makeFakeJob();
        mockGetEntityObject.mockResolvedValueOnce(fakeJob);
        mockRunView.mockResolvedValueOnce({ Success: true, Results: JOB_TYPES });

        const result = await action.Run(makeParams([
            { Name: 'JobID', Value: JOB_ID },
            { Name: 'JobTypeID', Value: 'BogusType' },
        ]));

        expect(result.Success).toBe(false);
        expect(result.ResultCode).toBe('VALIDATION_ERROR');
        expect(result.Message).toContain('BogusType');
        expect(result.Message).toContain(`'Agent' (${AGENT_TYPE_ID})`);
        expect(fakeJob.Save).not.toHaveBeenCalled();
    });
});
