/**
 * @module @memberjunction/messaging-adapters
 * @description Unified NotificationMessagingSender bridging NotificationEngine (DMs and ScopedNotificationTargets) to a MessagingAppHost.
 */

import type { UserInfo } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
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
    readonly MainApp: { AppID?: string; Adapter: NotificationCapableAdapter } | null;
    FindByAppID(appID: string): { AppID?: string; Adapter: NotificationCapableAdapter } | undefined;
}

/** Optional hooks for {@link MessagingNotificationSender}. */
export interface MessagingNotificationSenderOptions {
    /** Returns active MessagingApp IDs that have a recorded DM conversation with `user`. */
    FindActiveAppIDsForUser?: (user: UserInfo) => Promise<string[]>;
}

/**
 * Unified `NotificationMessagingSender` for a messaging platform (for example `Microsoft Teams` or `Slack`).
 * - Delivers user DMs via the user's active MessagingApp conversations (preferring the host's MainApp),
 *   falling back to the host's default/main app when no per-user lookup is configured.
 * - Delivers scoped channel notifications via the specific `MessagingAppID` (`SendChannelNotification`).
 */
export class MessagingNotificationSender implements NotificationMessagingSender {
    constructor(
        public readonly PlatformName: string,
        private readonly host: NotificationCapableHost,
        private readonly options?: MessagingNotificationSenderOptions,
    ) {}

    /** Sends a direct message to `user`, preferring MainApp and falling back to any running app the user has installed. */
    public async SendNotification(user: UserInfo, notification: MessagingNotification): Promise<boolean> {
        if (user.IsActive === false) {
            return false;
        }
        const markdown = formatMarkdown(notification);
        const candidates = await this.directMessageCandidates(user);
        for (const adapter of candidates) {
            if (adapter.SendDirectMessage && await adapter.SendDirectMessage(user, markdown)) {
                return true;
            }
        }
        return false;
    }

    /** Resolves ordered adapters to try for a user DM: MainApp first when active, then other active apps. */
    private async directMessageCandidates(user: UserInfo): Promise<NotificationCapableAdapter[]> {
        if (!this.options?.FindActiveAppIDsForUser) {
            return this.host.MainApp?.Adapter ? [this.host.MainApp.Adapter] : [];
        }
        const activeIDs = await this.options.FindActiveAppIDsForUser(user);
        if (activeIDs.length === 0) {
            return this.host.MainApp?.Adapter ? [this.host.MainApp.Adapter] : [];
        }
        const mainAppID = this.host.MainApp?.AppID;
        const orderedIDs = mainAppID
            ? [
                ...activeIDs.filter((id) => UUIDsEqual(id, mainAppID)),
                ...activeIDs.filter((id) => !UUIDsEqual(id, mainAppID)),
            ]
            : activeIDs;
        const adapters: NotificationCapableAdapter[] = [];
        for (const appID of orderedIDs) {
            const entry = this.host.FindByAppID(appID);
            if (entry?.Adapter.SendDirectMessage) {
                adapters.push(entry.Adapter);
            }
        }
        return adapters;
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
    const inboxUrl = sanitizeMessagingUrl(notification.InboxUrl);
    const linkLine = inboxUrl ? `[Open in Inbox](${inboxUrl})` : '';
    return [title ? `**${title}**` : '', message ?? '', linkLine].filter(Boolean).join('\n\n');
}

function sanitizeMessagingUrl(raw: string | undefined): string | null {
    if (!raw) {
        return null;
    }
    const trimmed = raw.trim();
    if (!trimmed) {
        return null;
    }
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
            return null;
        }
        return parsed.toString();
    } catch {
        return null;
    }
}
