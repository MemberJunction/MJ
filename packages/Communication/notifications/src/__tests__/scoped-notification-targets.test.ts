import { describe, expect, it, vi } from 'vitest';
import type { UserInfo } from '@memberjunction/core';
import { MatchScopedNotificationTargets, type ScopedNotificationTargetRow } from '../scoped-notification-config-resolver';
import { NotificationEngine } from '../NotificationEngine';
import type { ChannelNotificationTarget, MessagingNotification, NotificationMessagingSender } from '../types';

const TYPE_JOB = '11111111-1111-1111-1111-111111111111';
const TYPE_OTHER = '22222222-2222-2222-2222-222222222222';
const ENTITY_JOBS = '33333333-3333-3333-3333-333333333333';
const JOB_A = '44444444-4444-4444-4444-444444444444';
const JOB_B = '55555555-5555-5555-5555-555555555555';
const APP_TEAMS = '66666666-6666-6666-6666-666666666666';
const APP_SLACK = '77777777-7777-7777-7777-777777777777';

function row(overrides: Partial<ScopedNotificationTargetRow> = {}): ScopedNotificationTargetRow {
    return {
        ID: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        NotificationTypeID: TYPE_JOB,
        PrimaryScopeEntityID: null,
        PrimaryScopeRecordID: null,
        SecondaryScopes: null,
        MessagingAppID: APP_TEAMS,
        ExternalTargetID: '19:ops@thread.tacv2',
        DisplayName: '#ops-alerts',
        Status: 'Active',
        ...overrides,
    };
}

describe('MatchScopedNotificationTargets', () => {
    it('matches global targets when no record-specific target exists and ignores Archived rows', () => {
        const targets: ScopedNotificationTargetRow[] = [
            row({ ID: 't1', ExternalTargetID: '19:global@thread.tacv2' }),
            row({ ID: 't2', ExternalTargetID: '19:archived@thread.tacv2', Status: 'Archived' }),
            row({ ID: 't3', NotificationTypeID: TYPE_OTHER, ExternalTargetID: '19:other@thread.tacv2' }),
        ];

        const matched = MatchScopedNotificationTargets(targets, TYPE_JOB, {
            primaryScopeEntityId: ENTITY_JOBS,
            primaryScopeRecordId: JOB_A,
            secondaryScopes: { status: 'Failed' },
        });
        expect(matched.map((t) => t.ID)).toEqual(['t1']);
    });

    it('lets record-specific targets override global targets while returning all targets at that specificity level', () => {
        const targets: ScopedNotificationTargetRow[] = [
            row({ ID: 'global-teams', ExternalTargetID: '19:global@thread.tacv2' }),
            row({
                ID: 'job-a-teams',
                PrimaryScopeEntityID: ENTITY_JOBS,
                PrimaryScopeRecordID: JOB_A,
                MessagingAppID: APP_TEAMS,
                ExternalTargetID: '19:job-a@thread.tacv2',
            }),
            row({
                ID: 'job-a-slack',
                PrimaryScopeEntityID: ENTITY_JOBS,
                PrimaryScopeRecordID: JOB_A,
                MessagingAppID: APP_SLACK,
                ExternalTargetID: 'C0123456',
            }),
            row({
                ID: 'job-b-teams',
                PrimaryScopeEntityID: ENTITY_JOBS,
                PrimaryScopeRecordID: JOB_B,
                ExternalTargetID: '19:job-b@thread.tacv2',
            }),
        ];

        const matchedA = MatchScopedNotificationTargets(targets, TYPE_JOB, {
            primaryScopeEntityId: ENTITY_JOBS,
            primaryScopeRecordId: JOB_A,
        });
        expect(matchedA.map((t) => t.ID)).toEqual(['job-a-teams', 'job-a-slack']);

        const matchedOther = MatchScopedNotificationTargets(targets, TYPE_JOB, {
            primaryScopeEntityId: ENTITY_JOBS,
            primaryScopeRecordId: '99999999-9999-9999-9999-999999999999',
        });
        expect(matchedOther.map((t) => t.ID)).toEqual(['global-teams']);
    });

    it('supports scalar and array SecondaryScopes matching and skips malformed JSON', () => {
        const targets: ScopedNotificationTargetRow[] = [
            row({ ID: 'scalar', SecondaryScopes: JSON.stringify({ status: 'Failed' }) }),
            row({ ID: 'array', SecondaryScopes: JSON.stringify({ status: ['Failed', 'TimedOut'] }) }),
            row({ ID: 'success-only', SecondaryScopes: JSON.stringify({ status: 'Completed' }) }),
            row({ ID: 'malformed', SecondaryScopes: '{bad json' }),
        ];

        const matched = MatchScopedNotificationTargets(targets, TYPE_JOB, {
            secondaryScopes: { status: 'Failed' },
        });
        expect(matched.map((t) => t.ID)).toEqual(['scalar', 'array']);
    });
});

describe('NotificationEngine channel target delivery', () => {
    it('delivers channel-only notifications when userId is omitted and routes to the matching app sender', async () => {
        const engine = Object.create(NotificationEngine.prototype) as NotificationEngine;
        const internal = engine as unknown as {
            TryThrowIfNotLoaded: () => void;
            getNotificationType: (nameOrId: string) => unknown;
            _scopedConfigs: unknown[];
            _scopedTargets: ScopedNotificationTargetRow[];
            messagingSenders: Map<string, NotificationMessagingSender>;
        };
        internal.TryThrowIfNotLoaded = () => {};
        internal.getNotificationType = () => ({
            ID: TYPE_JOB,
            Name: 'Scheduled Job',
            DefaultInApp: false,
            DefaultEmail: false,
            DefaultSMS: false,
            DefaultMessaging: false,
            AllowUserPreference: true,
        });
        internal._scopedConfigs = [];
        internal._scopedTargets = [
            row({
                ID: 't-teams',
                PrimaryScopeEntityID: ENTITY_JOBS,
                PrimaryScopeRecordID: JOB_A,
                SecondaryScopes: JSON.stringify({ status: 'Failed' }),
                MessagingAppID: APP_TEAMS,
                ExternalTargetID: '19:ops@thread.tacv2',
                DisplayName: '#ops',
            }),
        ];
        internal.messagingSenders = new Map();

        const sentCalls: Array<{ target: ChannelNotificationTarget; notification: MessagingNotification }> = [];
        const sender: NotificationMessagingSender = {
            PlatformName: 'Microsoft Teams',
            SendNotification: vi.fn(async () => false),
            CanSendForApp: (appID: string) => appID === APP_TEAMS,
            SendChannelNotification: vi.fn(async (target, notification) => {
                sentCalls.push({ target, notification });
                return true;
            }),
        };
        engine.RegisterMessagingSender(sender);

        const result = await engine.SendNotification(
            {
                typeNameOrId: 'Scheduled Job',
                title: 'Nightly sync failed',
                message: 'Connection timed out.',
                resourceRecordId: 'run-123',
                resourceConfiguration: { type: 'ScheduledJob', scheduledJobId: JOB_A, scheduledJobRunId: 'run-123' },
                scope: {
                    primaryScopeEntityId: ENTITY_JOBS,
                    primaryScopeRecordId: JOB_A,
                    secondaryScopes: { status: 'Failed' },
                },
            },
            { ID: 'sys-user' } as UserInfo,
        );

        expect(result.success).toBe(true);
        expect(result.channelNotificationsSent).toBe(true);
        expect(result.messagingSent).toBe(true);
        // Wait a microtask for fire-and-forget dispatch
        await Promise.resolve();
        expect(sentCalls).toHaveLength(1);
        expect(sentCalls[0].target.ExternalTargetID).toBe('19:ops@thread.tacv2');
        expect(sentCalls[0].notification.ResourceRecordID).toBe('run-123');
    });
});
