/**
 * @module @memberjunction/messaging-adapters
 * @description Teams chat app of the Messaging notification channel.
 */

import { UserInfo } from '@memberjunction/core';
import type { MessagingNotification, NotificationMessagingSender } from '@memberjunction/notifications';
import { TeamsAdapter } from './TeamsAdapter.js';

/**
 * Sends notifications on the Messaging channel as a Teams DM from the bot.
 *
 * A user gets these DMs only after the bot saved their DM conversation, which happens when they
 * send the bot a DM or install the app.
 */
export class TeamsNotificationSender implements NotificationMessagingSender {
    public readonly PlatformName = 'Teams';

    /** @param adapter - Teams adapter that sends the DMs. */
    constructor(private readonly adapter: Pick<TeamsAdapter, 'SendDirectMessage'>) {}

    /**
     * Sends the notification to the user's Teams DM, with the title in bold.
     *
     * @returns `true` when Teams accepted the DM; `false` when the user is inactive, has no saved
     * DM conversation, or the send failed.
     */
    public async SendNotification(user: UserInfo, notification: MessagingNotification): Promise<boolean> {
        if (user.IsActive === false) {
            return false;
        }
        return this.adapter.SendDirectMessage(user, this.formatNotification(notification));
    }

    /** The notification as Markdown: the title in bold, then the message. */
    private formatNotification(notification: MessagingNotification): string {
        const title = notification.Title?.trim();
        const message = notification.Message?.trim();
        return [title ? `**${title}**` : '', message ?? ''].filter(Boolean).join('\n\n');
    }
}
