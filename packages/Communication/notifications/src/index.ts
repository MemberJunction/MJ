/**
 * @memberjunction/notifications
 *
 * Unified notification engine for MemberJunction with multi-channel delivery support.
 * Extends BaseEngine for cached notification types and auto-refresh capabilities.
 *
 * Features:
 * - Cached notification types (loaded once, auto-refreshed on changes)
 * - User delivery preferences (In-App, Email, SMS and chat app direct messages per channel)
 * - Template-based email/SMS formatting
 * - Integration with CommunicationEngine for external delivery
 * - Automatic in-app notification creation
 *
 * @example
 * ```typescript
 * import { NotificationEngine } from '@memberjunction/notifications';
 *
 * // Initialize at server startup
 * await NotificationEngine.Instance.Config(false, contextUser);
 *
 * // Send a notification
 * const result = await NotificationEngine.Instance.SendNotification({
 *   userId: contextUser.ID,
 *   typeNameOrId: 'Agent Completion',
 *   title: 'Task Complete',
 *   message: 'Your AI agent has finished processing',
 *   templateData: {
 *     agentName: 'My Agent',
 *     conversationUrl: 'https://...'
 *   }
 * }, contextUser);
 * ```
 */

export { NotificationEngine, RenderNotificationTemplatePreviewHtml } from './NotificationEngine';
export {
    SendNotificationParams,
    NotificationResult,
    DeliveryChannels,
    MessagingNotification,
    ChannelNotificationTarget,
    NotificationMessagingSender,
    DesktopOSNotification,
    NotificationDesktopOSDispatcher,
    PushDispatchResult,
    AgentInboxEmailSender,
    AgentInboxEmailSenderParams,
} from './types';
export {
    RegisterResourceSharedNotificationHandler,
    CreateResourceSharedHandler, createResourceSharedHandler,
    ReadShareFanOutSettings,
} from './shareNotificationHandler';
export {
    RegisterCommentMentionNotificationHandler,
    CreateCommentMentionHandler,
    BuildMentionResourceUrl
} from './mentionNotificationHandler';
export {
    CreateAgentRequestNotificationHandler,
    RegisterDefaultAgentRequestNotificationHandler,
} from './agentRequestNotificationHandler';
export {
    ResolveAppBaseUrl,
    IsAppBaseUrlConfigured,
    BuildNotificationInboxUrl,
    BuildNotificationsViewUrl,
    WarnIfAppBaseUrlMissingInProduction,
    ResetAppBaseUrlWarningForTests,
} from './appBaseUrl';
export {
    NOTIFICATION_ID_HEADER,
    NOTIFICATION_HMAC_HEADER,
    AUTO_SUBMITTED_HEADER,
    AUTO_SUBMITTED_NOTIFICATION_VALUE,
    ComputeNotificationEmailHmac,
    VerifyNotificationEmailHmac,
    BuildNotificationEmailHeaders,
} from './notificationEmailHmac';
export {
    ResolveNotificationBrandKit,
    WrapNotificationEmailHtml,
    RenderFallbackNotificationEmailBody,
    IsSvgImageUrlOrMime,
    EscapeHtml,
    SanitizeEmailHexColor,
    type BrandKitResolutionSource,
    type NotificationBrandKitResolution,
    type BrandedEmailLogo,
    type WrapNotificationEmailInput,
    type WrappedNotificationEmailResult,
} from './brandedEmailWrapper';
export * from './scoped-notification-config-resolver';
export * from './sms-provider-resolution';
