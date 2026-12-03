/**
 * Unit tests for TeamsNotificationSender: the Teams chat app of the Messaging notification channel.
 */
import { describe, it, expect, vi } from 'vitest';
import type { UserInfo } from '@memberjunction/core';

vi.mock('@memberjunction/core', async (importOriginal) => {
    const orig = await importOriginal<typeof import('@memberjunction/core')>();
    return { ...orig, LogError: vi.fn(), LogStatus: vi.fn() };
});

import { TeamsNotificationSender } from '../teams/TeamsNotificationSender.js';

const alice = { ID: 'user-alice', Email: 'alice@example.com', Name: 'Alice', IsActive: true } as UserInfo;
const formerStaff = { ID: 'user-gone', Email: 'gone@example.com', Name: 'Former Staff', IsActive: false } as UserInfo;
const shared = { Title: 'Report shared with you', Message: 'Bob shared "Q3 membership" with you.', TypeName: 'Resource Shared' };

function fakeAdapter() {
    return { SendDirectMessage: vi.fn().mockResolvedValue(true) };
}

describe('TeamsNotificationSender', () => {
    it('is the Teams chat app', () => {
        expect(new TeamsNotificationSender(fakeAdapter()).PlatformName).toBe('Teams');
    });

    it("sends the notification to the user's Teams DM, with the title in bold", async () => {
        const adapter = fakeAdapter();

        const sent = await new TeamsNotificationSender(adapter).SendNotification(alice, shared);

        expect(sent).toBe(true);
        expect(adapter.SendDirectMessage).toHaveBeenCalledWith(alice, '**Report shared with you**\n\nBob shared "Q3 membership" with you.');
    });

    it('does not send to an inactive user', async () => {
        const adapter = fakeAdapter();

        const sent = await new TeamsNotificationSender(adapter).SendNotification(formerStaff, shared);

        expect(sent).toBe(false);
        expect(adapter.SendDirectMessage).not.toHaveBeenCalled();
    });
});
