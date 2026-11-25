/**
 * @module @memberjunction/messaging-adapters
 * @description Sends new MJ user notifications to the user's Teams DM.
 */

import { LogError } from '@memberjunction/core';
import { MJUserNotificationEntity } from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { TeamsAdapter } from './TeamsAdapter.js';
import { OnEntitySaved } from './entity-save-events.js';

/**
 * Sends each new `MJ: User Notifications` record to the user's Teams DM, as an Adaptive Card.
 *
 * A user gets these DMs only after the bot saved their DM conversation, which happens when they
 * send the bot a DM or install the app. Only notifications created in this process are seen.
 */
export class TeamsNotificationForwarder {
    private subscription: { unsubscribe(): void } | null = null;

    /** @param sender - Teams adapter that sends the DMs. */
    constructor(private readonly sender: Pick<TeamsAdapter, 'SendDirectMessage'>) {}

    /** Starts watching for new user notifications. */
    public Start(): void {
        this.subscription ??= OnEntitySaved('MJ: User Notifications', (event) => {
            if (event.saveSubType !== 'create') {
                return;
            }
            const notification = event.baseEntity as MJUserNotificationEntity;
            this.HandleNotificationCreated(notification).catch((error) =>
                LogError(`Teams: could not send notification ${notification.ID} as a DM`, undefined, error)
            );
        });
    }

    /** Stops watching for new user notifications. */
    public Stop(): void {
        this.subscription?.unsubscribe();
        this.subscription = null;
    }

    /**
     * Sends the notification to its user's Teams DM.
     *
     * @returns `true` when Teams accepted the DM; `false` when the user is inactive, has no saved
     * DM conversation, or the send failed.
     */
    public async HandleNotificationCreated(notification: MJUserNotificationEntity): Promise<boolean> {
        const user = UserCache.Instance.UserByID(notification.UserID);
        const markdown = this.formatNotification(notification);
        if (!user || user.IsActive === false || !markdown) {
            return false;
        }
        return this.sender.SendDirectMessage(user, markdown);
    }

    /** The notification as Markdown: the title in bold, then the message. */
    private formatNotification(notification: MJUserNotificationEntity): string {
        const title = notification.Title?.trim();
        const message = notification.Message?.trim();
        return [title ? `**${title}**` : '', message ?? ''].filter(Boolean).join('\n\n');
    }
}
