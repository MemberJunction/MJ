/**
 * Unit tests for TeamsJobAlerts: a failed scheduled job run is posted as a new Teams channel
 * thread, and the thread is saved as an MJ conversation linked to the run.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { BaseEntity, BaseEntityEvent, LogWarning, UserInfo } from '@memberjunction/core';
import { MJEventType, MJGlobal } from '@memberjunction/global';
import type { MJScheduledJobRunEntity } from '@memberjunction/core-entities';

const data = vi.hoisted(() => ({
    runViews: vi.fn(),
    getEntityObject: vi.fn(),
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const orig = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...orig,
        // Implementations are passed to vi.fn() so `restoreMocks` keeps them between tests
        RunView: vi.fn(function () { return { RunViews: data.runViews }; }),
        Metadata: {
            get Provider() {
                return {
                    GetEntityObject: data.getEntityObject,
                    EntityByName: (name: string) => (name === 'MJ: Scheduled Job Runs' ? { ID: 'entity-job-runs' } : undefined),
                };
            },
        },
        LogError: vi.fn(),
        LogStatus: vi.fn(),
        LogWarning: vi.fn(),
    };
});

import { TeamsJobAlerts } from '../teams/TeamsJobAlerts.js';

const serviceAccount = { ID: 'svc-1', Email: 'bot@company.com', Name: 'Service Account' } as UserInfo;
const alertChannelId = '19:alerts@thread.tacv2';
const alertThreadId = `${alertChannelId};messageid=1700000000001`;
const jobChannelId = '19:job@thread.tacv2';

/** Minimal stand-in for a saved `MJ: Scheduled Job Runs` record. */
function jobRun(status: MJScheduledJobRunEntity['Status'], jobName: string | null = 'Nightly sync'): MJScheduledJobRunEntity {
    return {
        ID: 'run-1',
        ScheduledJobID: 'job-1',
        ScheduledJob: jobName,
        Status: status,
        StartedAt: new Date('2026-11-24T10:00:00Z'),
        CompletedAt: new Date('2026-11-24T10:05:00Z'),
        ErrorMessage: 'SFTP login refused',
        EntityInfo: { Name: 'MJ: Scheduled Job Runs' },
        PrimaryKey: { ToCompactURLSegment: () => 'run-1' },
    } as unknown as MJScheduledJobRunEntity;
}

/** Minimal stand-in for a new `MJ: Conversations` entity object. */
function conversationRow() {
    return {
        Name: null as string | null,
        Description: null as string | null,
        UserID: '',
        Status: '',
        ExternalID: null as string | null,
        LinkedEntityID: null as string | null,
        LinkedRecordID: null as string | null,
        Save: vi.fn().mockResolvedValue(true),
        LatestResult: null,
    };
}

function fakePoster() {
    return { StartChannelThread: vi.fn().mockResolvedValue({ ThreadID: alertThreadId, MessageID: '1700000000001' }) };
}

describe('TeamsJobAlerts', () => {
    let alerts: TeamsJobAlerts | null = null;

    beforeEach(() => {
        data.runViews.mockReset();
        data.getEntityObject.mockReset();
        lookupResults([], [{ ID: 'job-1', Name: 'Nightly sync' }]);
    });

    afterEach(() => {
        alerts?.Stop();
        alerts = null;
    });

    it('posts a failed run as a new channel thread and saves the thread linked to the run', async () => {
        const poster = fakePoster();
        const conversation = conversationRow();
        data.getEntityObject.mockResolvedValue(conversation);
        alerts = new TeamsJobAlerts(poster, alertChannelId, serviceAccount);

        await alerts.HandleRunSaved(jobRun('Failed'));

        expect(poster.StartChannelThread).toHaveBeenCalledTimes(1);
        const [channelId, markdown] = poster.StartChannelThread.mock.calls[0] as [string, string];
        expect(channelId).toBe(alertChannelId);
        expect(markdown).toContain('Nightly sync');
        expect(markdown).toContain('SFTP login refused');
        expect(markdown).toContain('run-1');
        expect(data.getEntityObject).toHaveBeenCalledWith('MJ: Conversations', serviceAccount);
        expect(conversation).toMatchObject({
            UserID: 'svc-1',
            ExternalID: alertThreadId,
            LinkedEntityID: 'entity-job-runs',
            LinkedRecordID: 'run-1',
            Description: markdown,
        });
        expect(conversation.Name).toContain('Nightly sync');
        expect(conversation.Save).toHaveBeenCalledTimes(1);
    });

    it('names the job when the saved run does not carry the job name', async () => {
        const poster = fakePoster();
        const conversation = conversationRow();
        data.getEntityObject.mockResolvedValue(conversation);
        alerts = new TeamsJobAlerts(poster, alertChannelId, serviceAccount);

        await alerts.HandleRunSaved(jobRun('Failed', null));

        const [, markdown] = poster.StartChannelThread.mock.calls[0] as [string, string];
        expect(markdown).toContain('Nightly sync');
        expect(conversation.Name).toBe('Job alert: Nightly sync');
    });

    it('does not post a run that did not fail', async () => {
        const poster = fakePoster();
        alerts = new TeamsJobAlerts(poster, alertChannelId, serviceAccount);

        await alerts.HandleRunSaved(jobRun('Completed'));

        expect(poster.StartChannelThread).not.toHaveBeenCalled();
    });

    it('does not post the same run twice', async () => {
        const poster = fakePoster();
        lookupResults([{ ID: 'alert-convo-1' }], [{ ID: 'job-1', Name: 'Nightly sync' }]);
        alerts = new TeamsJobAlerts(poster, alertChannelId, serviceAccount);

        await alerts.HandleRunSaved(jobRun('Failed'));

        expect(poster.StartChannelThread).not.toHaveBeenCalled();
        const [batch, user] = data.runViews.mock.calls[0] as [Array<{ EntityName: string; ExtraFilter: string }>, UserInfo];
        const params = batch[0];
        expect(params.EntityName).toBe('MJ: Conversations');
        expect(params.ExtraFilter).toContain("LinkedEntityID='entity-job-runs'");
        expect(params.ExtraFilter).toContain("LinkedRecordID='run-1'");
        expect(user).toBe(serviceAccount);
    });

    it('posts when a failed run is saved in this process, until stopped', async () => {
        const poster = fakePoster();
        data.getEntityObject.mockResolvedValue(conversationRow());
        alerts = new TeamsJobAlerts(poster, alertChannelId, serviceAccount);
        const handled = vi.spyOn(alerts, 'HandleRunSaved');
        alerts.Start();

        raiseSaved(jobRun('Failed'));
        alerts.Stop();
        raiseSaved(jobRun('Failed'));

        expect(handled).toHaveBeenCalledTimes(1);
    });

    describe('channel of the job', () => {
        it.each([`teams:${jobChannelId}`, `Teams:${jobChannelId}`, ` teams:${jobChannelId} `])(
            'posts to the channel the job names in %j',
            async (alertChannel) => {
                const poster = fakePoster();
                data.getEntityObject.mockResolvedValue(conversationRow());
                lookupResults([], [{ ID: 'job-1', Name: 'Nightly sync', AlertChannel: alertChannel }]);
                alerts = new TeamsJobAlerts(poster, alertChannelId, serviceAccount);

                await alerts.HandleRunSaved(jobRun('Failed'));

                expect(poster.StartChannelThread).toHaveBeenCalledTimes(1);
                expect(poster.StartChannelThread.mock.calls[0][0]).toBe(jobChannelId);
                const [batch] = data.runViews.mock.calls[0] as [Array<{ EntityName: string; Fields: string[] }>];
                expect(batch[1].EntityName).toBe('MJ: Scheduled Jobs');
                expect(batch[1].Fields).toContain('AlertChannel');
            }
        );

        it('posts to the channel the job names when the server has no default channel', async () => {
            const poster = fakePoster();
            data.getEntityObject.mockResolvedValue(conversationRow());
            lookupResults([], [{ ID: 'job-1', Name: 'Nightly sync', AlertChannel: `teams:${jobChannelId}` }]);
            alerts = new TeamsJobAlerts(poster, null, serviceAccount);

            await alerts.HandleRunSaved(jobRun('Failed'));

            expect(poster.StartChannelThread).toHaveBeenCalledTimes(1);
            expect(poster.StartChannelThread.mock.calls[0][0]).toBe(jobChannelId);
        });

        it('does not post when neither the job nor the server names a channel', async () => {
            const poster = fakePoster();
            lookupResults([], [{ ID: 'job-1', Name: 'Nightly sync', AlertChannel: null }]);
            alerts = new TeamsJobAlerts(poster, null, serviceAccount);

            await alerts.HandleRunSaved(jobRun('Failed'));

            expect(poster.StartChannelThread).not.toHaveBeenCalled();
            expect(data.getEntityObject).not.toHaveBeenCalled();
        });

        it.each(['slack:C0123ABCD', jobChannelId, 'teams:', 'teams:   '])(
            'posts to the default channel and logs a warning when Teams cannot use %j',
            async (alertChannel) => {
                const poster = fakePoster();
                data.getEntityObject.mockResolvedValue(conversationRow());
                lookupResults([], [{ ID: 'job-1', Name: 'Nightly sync', AlertChannel: alertChannel }]);
                alerts = new TeamsJobAlerts(poster, alertChannelId, serviceAccount);

                await alerts.HandleRunSaved(jobRun('Failed'));

                expect(poster.StartChannelThread).toHaveBeenCalledTimes(1);
                expect(poster.StartChannelThread.mock.calls[0][0]).toBe(alertChannelId);
                expect(LogWarning).toHaveBeenCalledWith(expect.stringContaining('job-1'));
            }
        );
    });
});

/** Results of the alert lookup: existing alert conversations of the run, then the run's job. */
function lookupResults(
    alertConversations: Array<{ ID: string }>,
    jobs: Array<{ ID: string; Name: string; AlertChannel?: string | null }>
): void {
    data.runViews.mockResolvedValue([
        { Success: true, Results: alertConversations },
        { Success: true, Results: jobs },
    ]);
}

/** Raises the event BaseEntity raises after a save. */
function raiseSaved(run: MJScheduledJobRunEntity): void {
    const args: Partial<BaseEntityEvent> = { type: 'save', entityName: 'MJ: Scheduled Job Runs', baseEntity: run as unknown as BaseEntity };
    MJGlobal.Instance.RaiseEvent({ event: MJEventType.ComponentEvent, eventCode: BaseEntity.BaseEventCode, args, component: run as unknown as BaseEntity });
}
