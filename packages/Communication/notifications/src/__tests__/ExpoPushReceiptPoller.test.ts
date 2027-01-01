import { describe, it, expect, vi, beforeEach } from 'vitest';

const runViewMock = vi.fn();

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    class MockRunView {
        public async RunView(params: unknown, contextUser?: unknown) {
            return runViewMock(params, contextUser);
        }
        public static FromMetadataProvider() {
            return new MockRunView();
        }
    }
    return {
        ...actual,
        RunView: MockRunView,
        LogError: vi.fn(),
        LogStatus: vi.fn(),
    };
});

import {
    ExpoPushReceiptPoller,
    MAX_RECEIPT_TICKET_TTL_MS,
    MIN_RECEIPT_POLL_AGE_MS,
} from '../expo-push-receipt-poller';
import { MapNotificationPriorityToPushOptions } from '../NotificationEngine';
import type { UserInfo } from '@memberjunction/core';

describe('MapNotificationPriorityToPushOptions (PR 4)', () => {
    it('maps High and NeedsAction to high priority, mj-high channel, default sound, and time-sensitive interruptionLevel', () => {
        expect(MapNotificationPriorityToPushOptions('High', false)).toEqual({
            Priority: 'high',
            ChannelId: 'mj-high',
            Sound: 'default',
            InterruptionLevel: 'time-sensitive',
        });
        expect(MapNotificationPriorityToPushOptions('Normal', true)).toEqual({
            Priority: 'high',
            ChannelId: 'mj-high',
            Sound: 'default',
            InterruptionLevel: 'time-sensitive',
        });
    });

    it('maps Normal to default priority/channel/sound/active and Low to normal/mj-low/silent/passive', () => {
        expect(MapNotificationPriorityToPushOptions('Normal', false)).toEqual({
            Priority: 'default',
            ChannelId: 'mj-default',
            Sound: 'default',
            InterruptionLevel: 'active',
        });
        expect(MapNotificationPriorityToPushOptions('Low', false)).toEqual({
            Priority: 'normal',
            ChannelId: 'mj-low',
            InterruptionLevel: 'passive',
        });
    });
});

describe('ExpoPushReceiptPoller (PR 4)', () => {
    const sysUser = { ID: 'sys-1', Type: 'Owner' } as unknown as UserInfo;

    beforeEach(() => {
        runViewMock.mockReset();
        ExpoPushReceiptPoller.Instance.ResetForTests();
    });

    it('waits for MIN_RECEIPT_POLL_AGE_MS, drops 24h-expired tickets, and deactivates devices on async DeviceNotRegistered receipts', async () => {
        const poller = ExpoPushReceiptPoller.Instance;
        const t0 = 1_700_000_000_000;
        poller.RecordTicket('ticket-ok', 'dev-ok', 'user-1', t0);
        poller.RecordTicket('ticket-bad', 'dev-bad', 'user-1', t0);
        poller.RecordTicket('ticket-expired', 'dev-exp', 'user-1', t0 - MAX_RECEIPT_TICKET_TTL_MS - 1_000);
        expect(poller.PendingCount).toBe(3);

        const fetcher = vi.fn().mockResolvedValue({
            Success: true,
            Receipts: {
                'ticket-ok': { status: 'ok' },
                'ticket-bad': {
                    status: 'error',
                    message: 'The device is no longer registered',
                    details: { error: 'DeviceNotRegistered' },
                },
            },
        });

        // Too young (5s) -> drops expired ticket only, does not query Expo yet
        const early = await poller.PollPendingReceipts(sysUser, { NowMs: t0 + 5_000, Fetcher: fetcher });
        expect(early).toEqual({ Polled: 0, Delivered: 0, Errors: 0, Deactivated: 0, Expired: 1 });
        expect(fetcher).not.toHaveBeenCalled();
        expect(poller.PendingCount).toBe(2);

        const badDevice = {
            ID: 'dev-bad',
            IsActive: true,
            LastError: null as string | null,
            LastErrorAt: null as Date | null,
            Save: vi.fn().mockResolvedValue(true),
        };
        runViewMock.mockResolvedValueOnce({
            Success: true,
            Results: [badDevice],
        });

        // Eligible (>= MIN_RECEIPT_POLL_AGE_MS) -> fetches receipts & deactivates dev-bad
        const poll = await poller.PollPendingReceipts(sysUser, {
            NowMs: t0 + MIN_RECEIPT_POLL_AGE_MS + 1_000,
            Fetcher: fetcher,
        });
        expect(fetcher).toHaveBeenCalledWith(['ticket-ok', 'ticket-bad']);
        expect(poll).toEqual({ Polled: 2, Delivered: 1, Errors: 1, Deactivated: 1, Expired: 0 });
        expect(badDevice.IsActive).toBe(false);
        expect(badDevice.LastError).toContain('DeviceNotRegistered');
        expect(badDevice.Save).toHaveBeenCalledTimes(1);
        expect(poller.PendingCount).toBe(0);
    });
});
