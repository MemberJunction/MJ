import { describe, expect, it, vi } from 'vitest';
import type { UserInfo } from '@memberjunction/core';
import type { MJScheduledJobEntity } from '@memberjunction/core-entities';
import { MJGlobal } from '@memberjunction/global';
import type { WorkActivityAttentionPassResult } from '@memberjunction/ai-agents';
import { BaseScheduledJob, type ScheduledJobExecutionContext } from '../BaseScheduledJob';
import { WorkSurfacePollScheduledJob } from '../drivers/WorkSurfacePollScheduledJob';

const SYSTEM_USER_ID = '00000000-0000-4000-8000-000000000001';
const USER_A_ID = '11111111-1111-4111-8111-111111111111';
const USER_B_ID = '22222222-2222-4222-8222-222222222222';
const VALID_AGENT_ID = '33333333-3333-4333-8333-333333333333';

function makeContext(config?: Record<string, unknown>): ScheduledJobExecutionContext {
    return {
        Schedule: {
            ID: 'job-1',
            Name: 'Work Surface Poll',
            Configuration: config ? JSON.stringify(config) : null,
        } as MJScheduledJobEntity,
        JobType: {} as ScheduledJobExecutionContext['JobType'],
        ContextUser: {
            ID: SYSTEM_USER_ID,
            Name: 'System',
            Email: 'system@mj.local',
            Type: 'Owner',
            IsActive: true,
        } as UserInfo,
    };
}

function makePassResult(overrides?: Partial<WorkActivityAttentionPassResult>): WorkActivityAttentionPassResult {
    return {
        UsersProcessed: 1,
        SurfacesSynced: 2,
        ActivitiesEvaluated: 3,
        ActivitiesSurfaced: 1,
        ActivitiesSkippedCap: 0,
        ProactiveDelegationsDispatched: 0,
        ProactiveDelegationsProposed: 0,
        StrategicDivergenceAlertsPosted: 0,
        CompoundSmsAlertsSent: 0,
        Failures: [],
        ...overrides,
    };
}

describe('WorkSurfacePollScheduledJob (ScheduledJobWorkSurfacePoll)', () => {
    it('registers under BaseScheduledJob as ScheduledJobWorkSurfacePoll', () => {
        const instance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseScheduledJob>(
            BaseScheduledJob,
            'ScheduledJobWorkSurfacePoll'
        );
        expect(instance).toBeInstanceOf(WorkSurfacePollScheduledJob);
    });

    it('short-circuits cleanly when no surfaces are org-enabled or no users opted in', async () => {
        const runPass = vi.fn();
        const job = new WorkSurfacePollScheduledJob({
            DiscoverCandidates: vi.fn(async () => ({
                OrgEnabledSurfaceCodes: [],
                EligibleUserIDs: [],
            })),
            RunAttentionPass: runPass,
        });

        const res = await job.Execute(makeContext());
        expect(res.Success).toBe(true);
        expect(runPass).not.toHaveBeenCalled();
        expect((res.Details as { UsersProcessed: number }).UsersProcessed).toBe(0);
    });

    it('polls each opted-in user individually with SurfaceCodes and isolates per-user errors without leaking user IDs', async () => {
        const runPass = vi.fn(async (_ctxUser, opts) => {
            if (opts?.UserIDs?.[0] === USER_A_ID) {
                throw new Error(`Upstream 503 for user ${USER_A_ID} (alice@company.com)`);
            }
            return makePassResult({ SurfacesSynced: 3, ActivitiesEvaluated: 4, ActivitiesSurfaced: 2 });
        });

        const job = new WorkSurfacePollScheduledJob({
            DiscoverCandidates: vi.fn(async () => ({
                OrgEnabledSurfaceCodes: ['Slack', 'TeamsChat', 'GoogleChat'],
                EligibleUserIDs: [USER_A_ID, USER_B_ID],
            })),
            RunAttentionPass: runPass,
        });

        const res = await job.Execute(
            makeContext({
                MaxUsersPerRun: 10,
                MaxItemsPerSurface: 15,
                SurfaceCodes: ['Slack', 'GoogleChat'],
                AgentID: VALID_AGENT_ID,
            })
        );

        expect(runPass).toHaveBeenCalledTimes(2);
        expect(runPass).toHaveBeenNthCalledWith(
            1,
            expect.objectContaining({ ID: SYSTEM_USER_ID }),
            expect.objectContaining({
                UserIDs: [USER_A_ID],
                SurfaceCodes: ['Slack', 'GoogleChat'],
                MaxUsersPerRun: 1,
                MaxItemsPerSurface: 15,
                AgentID: VALID_AGENT_ID,
            })
        );
        expect(runPass).toHaveBeenNthCalledWith(
            2,
            expect.objectContaining({ ID: SYSTEM_USER_ID }),
            expect.objectContaining({
                UserIDs: [USER_B_ID],
                SurfaceCodes: ['Slack', 'GoogleChat'],
                MaxUsersPerRun: 1,
                MaxItemsPerSurface: 15,
            })
        );

        // User B still completed cleanly even though User A threw
        const details = res.Details as {
            UsersProcessed: number;
            SurfacesSynced: number;
            ActivitiesSurfaced: number;
            UserErrors: number;
            Failures: string[];
        };
        expect(res.Success).toBe(false);
        expect(details.UsersProcessed).toBe(1);
        expect(details.SurfacesSynced).toBe(3);
        expect(details.ActivitiesSurfaced).toBe(2);
        expect(details.UserErrors).toBe(1);
        // Sanitized failure strips UUIDs and emails
        expect(res.ErrorMessage).not.toContain(USER_A_ID);
        expect(res.ErrorMessage).not.toContain('alice@company.com');
        expect(res.ErrorMessage).toContain('[redacted-id]');
        expect(res.ErrorMessage).toContain('[redacted-email]');
    });

    it('validates configuration and formats notifications accurately', () => {
        const job = new WorkSurfacePollScheduledJob();

        const valid = job.ValidateConfiguration({
            Configuration: JSON.stringify({
                AgentID: VALID_AGENT_ID,
                MaxUsersPerRun: 25,
                MaxItemsPerSurface: 20,
                SurfaceCodes: ['Slack', 'GoogleChat'],
            }),
        } as MJScheduledJobEntity);
        expect(valid.Success).toBe(true);

        const invalid = job.ValidateConfiguration({
            Configuration: JSON.stringify({
                AgentID: 'not-a-uuid',
                MaxUsersPerRun: 0,
                MaxItemsPerSurface: -5,
                SurfaceCodes: [''],
            }),
        } as MJScheduledJobEntity);
        expect(invalid.Success).toBe(false);
        expect(invalid.Errors.length).toBe(4);

        const okNotif = job.FormatNotification(makeContext(), {
            Success: true,
            Details: {
                UsersProcessed: 3,
                SurfacesSynced: 5,
                ActivitiesEvaluated: 12,
                ActivitiesSurfaced: 4,
                ActivitiesSkippedCap: 1,
                Failures: [],
            },
        });
        expect(okNotif.Priority).toBe('Low');
        expect(okNotif.Subject).toContain('5 surface(s)');

        const errNotif = job.FormatNotification(makeContext(), {
            Success: false,
            Details: { UserErrors: 1, Failures: ['Slack failed'] },
        });
        expect(errNotif.Priority).toBe('High');
    });
});
