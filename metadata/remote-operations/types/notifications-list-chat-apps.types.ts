/** Input of `Notifications.ListChatApps`. The operation takes no values. */
export interface NotificationsListChatAppsInput {}

/** Output of `Notifications.ListChatApps`. */
export interface NotificationsListChatAppsOutput {
  /** Names of the chat apps that send notifications on the Messaging channel, for example `Teams`. Empty when none is set up. */
  PlatformNames: string[];
}
