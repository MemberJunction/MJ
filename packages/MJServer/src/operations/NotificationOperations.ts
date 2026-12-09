import { BaseRemotableOperation, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
  NotificationsListChatAppsOperation,
  type NotificationsListChatAppsInput,
  type NotificationsListChatAppsOutput,
} from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { NotificationEngine } from '@memberjunction/notifications';

export const NOTIFICATIONS_LIST_CHAT_APPS_KEY = 'Notifications.ListChatApps';

/**
 * Returns the names of the chat apps that send notifications on the Messaging channel in this server.
 * Any signed-in user can run it, because the notification settings page uses it to show the Chat Apps option.
 */
@RegisterClass(BaseRemotableOperation, NOTIFICATIONS_LIST_CHAT_APPS_KEY)
export class NotificationsListChatAppsServerOperation extends NotificationsListChatAppsOperation {
  protected override async InternalExecute(
    _input: NotificationsListChatAppsInput,
    _provider: IMetadataProvider,
    _user: UserInfo,
  ): Promise<NotificationsListChatAppsOutput> {
    return { PlatformNames: NotificationEngine.Instance.MessagingSenders.map((sender) => sender.PlatformName) };
  }
}

/** Prevents tree-shaking of the notification operations. */
export function LoadNotificationOperations(): void {
  // registration happens through the decorator above
}
