/**
 * Unit tests for TeamsNotificationForwarder: each new MJ user notification is sent to the
 * user's Teams DM.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { BaseEntity, BaseEntityEvent, UserInfo } from '@memberjunction/core';
import { MJEventType, MJGlobal } from '@memberjunction/global';
import type { MJUserNotificationEntity } from '@memberjunction/core-entities';

vi.mock('@memberjunction/core', async (importOriginal) => {
    const orig = await importOriginal<typeof import('@memberjunction/core')>();
    return { ...orig, LogError: vi.fn(), LogStatus: vi.fn() };
});

vi.mock('@memberjunction/generic-database-provider', () => {
    const users = [
        { ID: 'user-alice', Email: 'alice@example.com', Name: 'Alice', IsActive: true },
        { ID: 'user-gone', Email: 'gone@example.com', Name: 'Former Staff', IsActive: false },
    ];
    return {
        UserCache: {
            Instance: {
                UserByID: (id: string) => users.find((u) => u.ID.toLowerCase() === id.toLowerCase()),
            },
        },
    };
});

import { TeamsNotificationForwarder } from '../teams/TeamsNotificationForwarder.js';

/** Minimal stand-in for a saved `MJ: User Notifications` record. */
function notification(userId = 'user-alice'): MJUserNotificationEntity {
    return {
        ID: 'notif-1',
        UserID: userId,
        Title: 'Report shared with you',
        Message: 'Bob shared "Q3 membership" with you.',
        EntityInfo: { Name: 'MJ: User Notifications' },
    } as unknown as MJUserNotificationEntity;
}

function fakeSender() {
    return { SendDirectMessage: vi.fn().mockResolvedValue(true) };
}

describe('TeamsNotificationForwarder', () => {
    let forwarder: TeamsNotificationForwarder | null = null;

    afterEach(() => {
        forwarder?.Stop();
        forwarder = null;
    });

    it("sends a new notification to the user's Teams DM", async () => {
        const sender = fakeSender();
        forwarder = new TeamsNotificationForwarder(sender);

        const sent = await forwarder.HandleNotificationCreated(notification());

        expect(sent).toBe(true);
        const [user, markdown] = sender.SendDirectMessage.mock.calls[0] as [UserInfo, string];
        expect(user.ID).toBe('user-alice');
        expect(markdown).toContain('**Report shared with you**');
        expect(markdown).toContain('Bob shared "Q3 membership" with you.');
    });

    it('does not send to an inactive user', async () => {
        const sender = fakeSender();
        forwarder = new TeamsNotificationForwarder(sender);

        const sent = await forwarder.HandleNotificationCreated(notification('user-gone'));

        expect(sent).toBe(false);
        expect(sender.SendDirectMessage).not.toHaveBeenCalled();
    });

    it('sends only notifications created in this process, until stopped', () => {
        forwarder = new TeamsNotificationForwarder(fakeSender());
        const handled = vi.spyOn(forwarder, 'HandleNotificationCreated');
        forwarder.Start();

        raiseSaved(notification(), 'create');
        raiseSaved(notification(), 'update');
        forwarder.Stop();
        raiseSaved(notification(), 'create');

        expect(handled).toHaveBeenCalledTimes(1);
    });
});

/** Raises the event BaseEntity raises after a save. */
function raiseSaved(record: MJUserNotificationEntity, saveSubType: 'create' | 'update'): void {
    const entity = record as unknown as BaseEntity;
    const args: Partial<BaseEntityEvent> = { type: 'save', saveSubType, entityName: 'MJ: User Notifications', baseEntity: entity };
    MJGlobal.Instance.RaiseEvent({ event: MJEventType.ComponentEvent, eventCode: BaseEntity.BaseEventCode, args, component: entity });
}
