/**
 * @module @memberjunction/messaging-adapters
 * @description Unified NotificationMessagingSender bridging NotificationEngine (DMs and ScopedNotificationTargets) to a MessagingAppHost.
 */

import type { UserInfo } from '@memberjunction/core';
import type {
    ChannelNotificationTarget,
    MessagingNotification,
    NotificationMessagingSender,
} from '@memberjunction/notifications';

/** Capability contract an adapter entry exposes for outbound notification delivery. */
export interface NotificationCapableAdapter {
    SendDirectMessage?(user: UserInfo, markdown: string): Promise<boolean>;
    SendChannelMessage?(channelId: string, markdown: string): Promise<boolean>;
    StartChannelThread?(channelId: string, markdown: string): Promise<unknown>;
}

/** Minimal host contract needed by {@link MessagingNotificationSender}. */
export interface NotificationCapableHost {
    readonly MainApp: { Adapter: NotificationCapableAdapter } | null;
    FindByAppID(appID: string): { Adapter: NotificationCapableAdapter } | undefined;
}

/**
 * Unified `NotificationMessagingSender` for a messaging platform (for example `Microsoft Teams` or `Slack`).
 * - Delivers user DMs via the host's default/main app (`SendNotification`).
 * - Delivers scoped channel notifications via the specific `MessagingAppID` (`SendChannelNotification`).
 */
export class MessagingNotificationSender implements NotificationMessagingSender {
    constructor(
        public readonly PlatformName: string,
        private readonly host: NotificationCapableHost,
    ) {}

    /** Sends a direct message to `user` using the platform's default app. */
    public async SendNotification(user: UserInfo, notification: MessagingNotification): Promise<boolean> {
        if (user.IsActive === false) {
            return false;
        }
        const adapter = this.host.MainApp?.Adapter;
        if (!adapter?.SendDirectMessage) {
            return false;
        }
        return adapter.SendDirectMessage(user, formatMarkdown(notification));
    }

    /** True when this host has a running app matching `messagingAppID`. */
    public CanSendForApp(messagingAppID: string): boolean {
        return this.host.FindByAppID(messagingAppID) !== undefined;
    }

    /** Sends a channel post via the specific MessagingApp named by `target.MessagingAppID`. */
    public async SendChannelNotification(target: ChannelNotificationTarget, notification: MessagingNotification): Promise<boolean> {
        const entry = this.host.FindByAppID(target.MessagingAppID);
        if (!entry) {
            return false;
        }
        const markdown = formatMarkdown(notification);
        if (entry.Adapter.SendChannelMessage) {
            return entry.Adapter.SendChannelMessage(target.ExternalTargetID, markdown);
        }
        if (entry.Adapter.StartChannelThread) {
            const thread = await entry.Adapter.StartChannelThread(target.ExternalTargetID, markdown);
            return thread !== null;
        }
        return false;
    }
}

function formatMarkdown(notification: MessagingNotification): string {
    const title = notification.Title?.trim();
    const message = notification.Message?.trim();
    return [title ? `**${title}**` : '', message ?? ''].filter(Boolean).join('\n\n');
}
