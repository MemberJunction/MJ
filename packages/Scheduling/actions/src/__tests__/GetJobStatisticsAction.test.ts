/**
 * Tests for `Get Scheduled Job Statistics`: the JobID check and the message returned when job runs
 * fail to load.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const runViewResult = vi.fn();

vi.mock('@memberjunction/global', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@memberjunction/global')>()),
    RegisterClass: () => (_target: Function) => {},
}));

vi.mock('@memberjunction/actions', () => ({
    BaseAction: class {},
}));

vi.mock('@memberjunction/scheduling-engine', () => ({
    SchedulingEngine: { Instance: {} },
}));

vi.mock('@memberjunction/core', () => ({
    Metadata: class {},
    UserInfo: class {},
    RunView: class { RunView = runViewResult; },
    LogError: vi.fn(),
}));

vi.mock('@memberjunction/core-entities', () => ({
    MJScheduledJobEntity: class {},
    MJScheduledJobRunEntity: class {},
}));

import { GetScheduledJobStatisticsAction } from '../GetJobStatisticsAction';
import type { RunActionParams } from '@memberjunction/actions-base';

class TestableAction extends GetScheduledJobStatisticsAction {
    public Run(params: RunActionParams) {
        return this.InternalRunAction(params);
    }
}

const NIGHTLY = 'aaaaaaaa-0000-0000-0000-000000000001';

const params = (): RunActionParams => ({ Params: [], ContextUser: { ID: 'user-1' } } as unknown as RunActionParams);

beforeEach(() => {
    runViewResult.mockReset();
});

describe('Get Scheduled Job Statistics', () => {
    it('refuses a JobID that is not a UUID before any filter is built', async () => {
        runViewResult.mockResolvedValue({ Success: true, Results: [] });
        const marker = "' OR '1'='1";
        const p = { Params: [{ Name: 'JobID', Value: `${NIGHTLY}${marker}` }], ContextUser: { ID: 'user-1' } } as unknown as RunActionParams;

        const result = await new TestableAction().Run(p);

        const filters = runViewResult.mock.calls.map((c) => String((c[0] as { ExtraFilter?: string }).ExtraFilter ?? ''));
        expect(filters.filter((f) => f.includes(marker))).toEqual([]);
        expect(result.Success).toBe(false);
    });

    it('does not return the data provider error text when job runs fail to load', async () => {
        runViewResult.mockResolvedValue({ Success: false, ErrorMessage: 'provider-detail-marker' });

        const result = await new TestableAction().Run(params());

        expect(result.Success).toBe(false);
        expect(result.Message).not.toContain('provider-detail-marker');
    });
});
