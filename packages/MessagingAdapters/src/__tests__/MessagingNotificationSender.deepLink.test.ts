import { describe, expect, it, vi } from 'vitest';
import type { UserInfo } from '@memberjunction/core';
import { MessagingNotificationSender } from '../base/MessagingNotificationSender';

const ACTIVE_USER = {
    ID: '11111111-1111-1111-1111-111111111111',
    Name: 'Alice',
    Email: 'alice@example.com',
    IsActive: true,
} as unknown as UserInfo;

describe('MessagingNotificationSender Inbox deep link formatting', () => {
    it('appends a clickable [Open in Inbox] markdown link when InboxUrl is a valid https URL', async () => {
        const sendDm = vi.fn().mockResolvedValue(true);
        const sender = new MessagingNotificationSender('Microsoft Teams', {
            MainApp: { AppID: 'app-1', Adapter: { SendDirectMessage: sendDm } },
            FindByAppID: () => undefined,
        });

        const ok = await sender.SendNotification(ACTIVE_USER, {
            Title: 'Agent needs approval',
            Message: 'Please approve the invoice.',
            TypeName: 'Agent Request',
            InboxUrl: 'https://app.example.com/app/inbox?notification=notif-123',
        });

        expect(ok).toBe(true);
        expect(sendDm).toHaveBeenCalledWith(
            ACTIVE_USER,
            '**Agent needs approval**\n\nPlease approve the invoice.\n\n[Open in Inbox](https://app.example.com/app/inbox?notification=notif-123)',
        );
    });

    it('omits the Inbox link when InboxUrl is unset or uses a disallowed scheme', async () => {
        const sendDm = vi.fn().mockResolvedValue(true);
        const sender = new MessagingNotificationSender('Slack', {
            MainApp: { AppID: 'app-1', Adapter: { SendDirectMessage: sendDm } },
            FindByAppID: () => undefined,
        });

        await sender.SendNotification(ACTIVE_USER, {
            Title: 'Notice',
            Message: 'Plain body',
            TypeName: 'General',
            InboxUrl: 'javascript:alert(1)',
        });

        expect(sendDm).toHaveBeenCalledWith(ACTIVE_USER, '**Notice**\n\nPlain body');
    });
});
