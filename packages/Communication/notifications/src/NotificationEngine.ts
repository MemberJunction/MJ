import { BaseEngine, IMetadataProvider, Metadata, RunView, UserInfo, LogError, LogStatus, RegisterForStartup } from '@memberjunction/core';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import {
  MJUserNotificationEntity,
  MJUserNotificationTypeEntity,
  MJUserNotificationPreferenceEntity,
  MJUserPushDeviceEntity,
  MJUserSettingEntity,
  UserInfoEngine,
} from '@memberjunction/core-entities';
import { TemplateEngineServer } from '@memberjunction/templates';
import { CommunicationEngine, ResolveNotificationCommunicationSender } from '@memberjunction/communication-engine';
import { MaskPhoneNumber, Message, type ProviderCredentialsBase } from '@memberjunction/communication-types';
import { UserCache } from '@memberjunction/generic-database-provider';
import {
  SendNotificationParams,
  NotificationResult,
  DeliveryChannels,
  MessagingNotification,
  NotificationMessagingSender,
  DesktopOSNotification,
  NotificationDeliveryHints,
  NotificationDesktopOSDispatcher,
  PushDispatchResult,
  type AgentInboxEmailSender,
  type ChannelNotificationTarget,
} from './types';
import {
  USER_NOTIFICATION_DELIVERY_PREFS_SETTING_KEY,
  CreateDefaultUserNotificationDeliveryPreferences,
  EvaluateQuietHoursAndPause,
  NormalizeNotificationPrivacyMode,
  ParseUserNotificationDeliveryPreferences,
  ProjectNotificationForPrivacyMode,
  ResolveEffectivePrivacyMode,
  type NotificationPrivacyMode,
  type UserNotificationDeliveryPreferences,
} from './delivery-preferences';
import { NotificationPresenceTracker } from './client-presence';
import { ExpoPushReceiptPoller } from './expo-push-receipt-poller';
import { BuildNotificationInboxUrl } from './appBaseUrl';
import { BuildNotificationEmailHeaders } from './notificationEmailHmac';
import {
  RenderFallbackNotificationEmailBody,
  ResolveNotificationBrandKit,
  WrapNotificationEmailHtml,
} from './brandedEmailWrapper';
import {
  CreateScopedNotificationConfigResolver,
  MatchScopedNotificationTargets,
  ResolveChannel,
  type NotificationScope,
  type ScopedChannelDecisions,
  type ScopedNotificationConfigRow,
  type ScopedNotificationTargetRow,
} from './scoped-notification-config-resolver';
import {
  BuildSMSProviderChain,
  DEFAULT_SMS_MESSAGE_TYPE,
  ResolveSMSProviderChoice,
  SMS_BASE_MESSAGE_TYPE,
  type SMSProviderCandidate,
  type SMSProviderChoice,
} from './sms-provider-resolution';

const SILENT_NOTIFICATION_SYNC_THROTTLE_MS = 2_000; // Coalesce rapid bulk mark-read mutations per user into one silent push
const MAX_SILENT_SYNC_CLEAR_IDS = 50; // Caps coalesced cleared notification IDs per silent push well below the 4 KB APNs payload ceiling

/** Expo/APNs/FCM delivery fields derived from semantic notification priority + NeedsAction. */
export interface MobilePushPriorityMapping {
  readonly Priority: 'high' | 'default' | 'normal';
  readonly ChannelId: 'mj-high' | 'mj-default' | 'mj-low';
  readonly Sound?: 'default';
  readonly InterruptionLevel: 'time-sensitive' | 'active' | 'passive';
}

/**
 * Maps semantic notification priority (`Low` | `Normal` | `High`) and `NeedsAction` onto
 * Expo Push / APNs / Android channel parameters:
 * - `High` or `NeedsAction`: `'high'`, `'mj-high'`, `'default'` sound, iOS `'time-sensitive'`
 * - `Normal`: `'default'`, `'mj-default'`, `'default'` sound, iOS `'active'`
 * - `Low`: `'normal'`, `'mj-low'`, silent (`undefined`), iOS `'passive'`
 */
export function MapNotificationPriorityToPushOptions(
  priority: MJUserNotificationEntity['Priority'] | null | undefined,
  needsAction: boolean = false,
): MobilePushPriorityMapping {
  if (needsAction || priority === 'High') {
    return {
      Priority: 'high',
      ChannelId: 'mj-high',
      Sound: 'default',
      InterruptionLevel: 'time-sensitive',
    };
  }
  if (priority === 'Low') {
    return {
      Priority: 'normal',
      ChannelId: 'mj-low',
      InterruptionLevel: 'passive',
    };
  }
  return {
    Priority: 'default',
    ChannelId: 'mj-default',
    Sound: 'default',
    InterruptionLevel: 'active',
  };
}

/*
 * Unified notification engine that handles in-app, email, SMS and chat app direct message delivery
 * based on notification types, scoped configs and user preferences.
 *
 * This engine relies on UserInfoEngine for notification types and preferences, and loads
 * `MJ: Scoped Notification Configs` itself: the level between a type's defaults and a
 * recipient's preference where an application, a role or a notice's origin can speak.
 */
export class NotificationEngine extends BaseEngine<NotificationEngine> {
  /**
   * Communication provider that sends notification email (#5983). Order: this property (a host sets it from
   * `mj.config.cjs` `notifications.emailProvider`), then `NOTIFICATION_EMAIL_PROVIDER`, then `SendGrid`.
   * MS Graph sends as the From mailbox, so `NOTIFICATION_FROM_EMAIL` must be a mailbox the app registration may send as.
   */
  public static EmailProviderName: string | undefined;

  /**
   * Optional `MJ: Communication Senders` ID used for email notifications.
   * Order: `params.senderId`, this property (`mj.config.cjs` `notifications.emailSenderId`),
   * then `NOTIFICATION_SENDER_ID`. When set, the sender's provider, FromEmail, and encrypted
   * CredentialID are used with `disableEnvironmentFallback: true` (strict fail-closed).
   */
  public static EmailSenderID: string | undefined;

  /**
   * Communication provider that sends notification SMS (a single name; the original setting). Superseded by
   * {@link SMSProviderNames} when that is non-empty. See {@link ResolveSMSProviders} for the full order.
   */
  public static SMSProviderName: string | undefined;

  /**
   * Ordered SMS providers to try, first to last, falling back on failure (host sets it from `mj.config.cjs`
   * `notifications.smsProviders`). Bring-your-own-carrier: e.g. `['Telnyx', 'Twilio']`.
   */
  public static SMSProviderNames: string[] | undefined;

  /**
   * Provider message type notification SMS are sent as. Order: this property (`notifications.smsMessageType`),
   * `NOTIFICATION_SMS_MESSAGE_TYPE`, then `Standard SMS`.
   */
  public static SMSMessageTypeName: string | undefined;

  /** Communication provider that sends mobile push notifications. Order: this property, `NOTIFICATION_PUSH_PROVIDER`, `Expo Push`. */
  public static PushProviderName: string | undefined;

  /** Communication provider that sends Browser Web Push notifications. Order: this property, `NOTIFICATION_WEB_PUSH_PROVIDER`, `Web Push`. */
  public static WebPushProviderName: string | undefined;

  /**
   * Optional VAPID credentials for Browser Web Push (`mj.config.cjs` `notifications.webPush`).
   * Falls back to `VAPID_SUBJECT` / `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` env vars when unset.
   * NEVER expose `privateKey` to clients.
   */
  public static WebPushCredentials:
    | (ProviderCredentialsBase & { subject?: string; publicKey?: string; privateKey?: string; ttlSeconds?: number })
    | undefined;

  /**
   * Optional admin org-wide minimum lock-screen / OS banner privacy floor (Decision A4):
   * `'Full' | 'TitleOnly' | 'Generic'`. Configured via `mj.config.cjs` `notifications.minPrivacyMode`
   * or `NOTIFICATION_MIN_PRIVACY_MODE`. Can only tighten (never relax) user or device settings.
   */
  public static MinPrivacyMode: NotificationPrivacyMode | undefined;

  /**
   * Optional injectable timer scheduler for Decision A5 deferred `High`/`NeedsAction` mobile push.
   * Defaults to unref'd `setTimeout` / `clearTimeout`; tests can inject a deterministic scheduler.
   */
  public static DeferredPushScheduler:
    | ((delayMs: number, callback: () => void) => () => void)
    | undefined;

  /**
   * Optional public Explorer base URL for outbound notification deep links (`mj.config.cjs` `notifications.appBaseUrl`).
   * Overrides `APP_BASE_URL` and `MJ_MAGIC_LINK_EXPLORER_URL`. Never falls back to `http://localhost:*`.
   */
  public static AppBaseUrl: string | undefined;

  /**
   * Explicit org-level opt-in allowing notification types without an `EmailTemplateID` to send
   * branded fallback emails (default `false` so upgrading existing types never unexpectedly sends email).
   * Configurable via `mj.config.cjs` `notifications.allowFallbackEmailWithoutTemplate` or `NOTIFICATION_ALLOW_FALLBACK_EMAIL=true`.
   */
  public static AllowFallbackEmailWithoutTemplate: boolean | undefined;

  public static IsFallbackEmailWithoutTemplateEnabled(): boolean {
    if (NotificationEngine.AllowFallbackEmailWithoutTemplate !== undefined) {
      return NotificationEngine.AllowFallbackEmailWithoutTemplate === true;
    }
    const envVal = (process.env.NOTIFICATION_ALLOW_FALLBACK_EMAIL ?? '').trim().toLowerCase();
    return envVal === 'true' || envVal === '1' || envVal === 'yes';
  }

  /** The email provider name in effect, and the setting it came from (for error messages). */
  public static ResolveEmailProvider(): { name: string; setting: string } {
    return ResolveProviderSetting(NotificationEngine.EmailProviderName, 'notifications.emailProvider', 'NOTIFICATION_EMAIL_PROVIDER', 'SendGrid');
  }

  /** Resolves the configured `MJ: Communication Senders` ID for email notifications, or null to use legacy env fallback. */
  public static ResolveEmailSenderID(): string | null {
    const configured = NotificationEngine.EmailSenderID?.trim() || process.env.NOTIFICATION_SENDER_ID?.trim() || '';
    return configured.length > 0 ? configured : null;
  }

  /** The primary SMS provider name in effect, and the setting it came from (for error messages). */
  public static ResolveSMSProvider(): { name: string; setting: string } {
    const choice = NotificationEngine.ResolveSMSProviders();
    return { name: choice.Names[0], setting: choice.Setting };
  }

  /**
   * The ordered SMS provider names in effect. Order: {@link SMSProviderNames}, {@link SMSProviderName},
   * `NOTIFICATION_SMS_PROVIDERS` (comma-separated), `NOTIFICATION_SMS_PROVIDER`, then the legacy default (`Twilio`
   * alone — other carriers are never auto-discovered as fallbacks; multi-carrier failover needs an explicit list).
   */
  public static ResolveSMSProviders(): SMSProviderChoice {
    return ResolveSMSProviderChoice({
      HostList: NotificationEngine.SMSProviderNames,
      HostSingle: NotificationEngine.SMSProviderName,
      EnvList: process.env.NOTIFICATION_SMS_PROVIDERS,
      EnvSingle: process.env.NOTIFICATION_SMS_PROVIDER,
    });
  }

  /** The provider message type name notification SMS are sent as. */
  public static ResolveSMSMessageType(): string {
    return NotificationEngine.SMSMessageTypeName?.trim() || process.env.NOTIFICATION_SMS_MESSAGE_TYPE?.trim() || DEFAULT_SMS_MESSAGE_TYPE;
  }

  /** The push provider name in effect, and the setting it came from (for error messages). */
  public static ResolvePushProvider(): { name: string; setting: string } {
    return ResolveProviderSetting(NotificationEngine.PushProviderName, 'notifications.pushProvider', 'NOTIFICATION_PUSH_PROVIDER', 'Expo Push');
  }

  /** The Web Push provider name in effect, and the setting it came from (for error messages). */
  public static ResolveWebPushProvider(): { name: string; setting: string } {
    return ResolveProviderSetting(
      NotificationEngine.WebPushProviderName,
      'notifications.webPushProvider',
      'NOTIFICATION_WEB_PUSH_PROVIDER',
      'Web Push',
    );
  }

  /** Returns the resolved VAPID public configuration safe to expose to authenticated clients (never privateKey). */
  public static ResolveWebPushClientConfig(): { WebPushEnabled: boolean; VapidPublicKey: string | null } {
    const subject = (NotificationEngine.WebPushCredentials?.subject ?? process.env.VAPID_SUBJECT ?? '').trim();
    const publicKey = (NotificationEngine.WebPushCredentials?.publicKey ?? process.env.VAPID_PUBLIC_KEY ?? '').trim();
    const privateKey = (NotificationEngine.WebPushCredentials?.privateKey ?? process.env.VAPID_PRIVATE_KEY ?? '').trim();
    const enabled = subject.length > 0 && publicKey.length > 0 && privateKey.length > 0;
    return {
      WebPushEnabled: enabled,
      VapidPublicKey: enabled ? publicKey : null,
    };
  }

  /** Resolves the admin org-wide minimum privacy floor (Decision A4), defaulting to `'Full'`. */
  public static ResolveMinPrivacyMode(): NotificationPrivacyMode {
    if (NotificationEngine.MinPrivacyMode) {
      return NormalizeNotificationPrivacyMode(NotificationEngine.MinPrivacyMode, 'Full');
    }
    return NormalizeNotificationPrivacyMode(process.env.NOTIFICATION_MIN_PRIVACY_MODE, 'Full');
  }

  /**
   * Returns the singleton instance of the NotificationEngine
   */
  public static get Instance(): NotificationEngine {
    return super.getInstance<NotificationEngine>();
  }

  /**
   * Configures the notification engine.
   *
   * NOTE: This does NOT load notification types - UserInfoEngine handles that.
   * UserInfoEngine is auto-configured via @RegisterForStartup() and loads notification types
   * into its cache. This engine just provides the delivery mechanism.
   *
   * @param forceRefresh - If true, reloads data even if already loaded
   * @param contextUser - User context for database operations (required on server)
   * @param provider - Optional metadata provider override
   */
  public async Config(
    forceRefresh: boolean = false,
    contextUser?: UserInfo,
    provider?: IMetadataProvider
  ): Promise<void> {
    // Ensure UserInfoEngine is configured (it loads notification types and the recipient's preferences)
    await UserInfoEngine.Instance.Config(forceRefresh, contextUser, provider);
    // This engine's own data: the scoped configs, a global reference table (no user filter)
    await this.Load(
      [
        {
          Type: 'entity',
          EntityName: 'MJ: Scoped Notification Configs',
          PropertyName: '_scopedConfigs',
          CacheLocal: true,
        },
        {
          Type: 'entity',
          EntityName: 'MJ: Scoped Notification Targets',
          PropertyName: '_scopedTargets',
          CacheLocal: true,
        },
      ],
      provider ?? Metadata.Provider,
      forceRefresh,
      contextUser,
    );
  }

  private _scopedConfigs: ScopedNotificationConfigRow[] = [];
  private _scopedTargets: ScopedNotificationTargetRow[] = [];

  /** The chat apps that send the Messaging channel, keyed by lowercase platform name. */
  private readonly messagingSenders = new Map<string, NotificationMessagingSender>();

  /** Registered server-side dispatchers for the `desktopOS` channel, keyed by lowercase dispatcher name. */
  private readonly desktopOSDispatchers = new Map<string, NotificationDesktopOSDispatcher>();

  /** Pending cancellation handles for Decision A5 deferred `High`/`NeedsAction` mobile pushes, keyed by normalized notification ID. */
  private readonly pendingDeferredPushes = new Map<string, () => void>();

  /**
   * Race-free entity-scoped delivery hints keyed by the `MJUserNotificationEntity` instance
   * created in `createInAppNotification` so concurrent sends with identical `(userId, type, title)`
   * can never swap hints when `UserNotificationPushBridge` reads them inside `BaseEntity.Save()`.
   */
  private readonly hintsByEntity = new WeakMap<object, NotificationDeliveryHints>();

  /** Optional Agent Inbox email sender registered by `@memberjunction/inbox-server`. */
  private agentInboxEmailSender: AgentInboxEmailSender | null = null;

  /** Trailing throttle timers for silent mobile badge/dismissal sync keyed by normalized user ID. */
  private readonly silentSyncTimers = new Map<
    string,
    { timer: ReturnType<typeof setTimeout>; clearNotificationIds: Set<string>; latestNotificationId: string; deliveryUser: UserInfo }
  >();

  /** Cancels all pending throttled silent mobile sync timers (for clean server/test teardown). */
  public ClearPendingSilentSyncs(): void {
    for (const entry of this.silentSyncTimers.values()) {
      clearTimeout(entry.timer);
    }
    this.silentSyncTimers.clear();
  }

  /** Registers an Agent Inbox email sender for outbound notifications targeting an `agentInboxAccountId`. */
  public RegisterAgentInboxEmailSender(sender: AgentInboxEmailSender | null): void {
    this.agentInboxEmailSender = sender;
  }

  /** True when an Agent Inbox email sender callback is currently registered on this server. */
  public get HasAgentInboxEmailSender(): boolean {
    return this.agentInboxEmailSender !== null;
  }

  /**
   * Returns the system user from `UserCache` when available (used by server-side share/request
   * handlers to read org-level settings and group memberships without inheriting caller RLS).
   */
  public ResolveSystemUser(fallbackUser: UserInfo): UserInfo {
    const systemUser =
      typeof UserCache.Instance?.GetSystemUser === 'function'
        ? UserCache.Instance.GetSystemUser()
        : undefined;
    return systemUser ?? fallbackUser;
  }

  /**
   * Adds a chat app that sends notifications on the Messaging channel as direct messages. A chat app
   * registered again with the same platform name replaces the earlier sender.
   */
  public RegisterMessagingSender(sender: NotificationMessagingSender): void {
    this.messagingSenders.set(sender.PlatformName.toLowerCase(), sender);
  }

  /** Removes the chat app with this platform name. Nothing happens when it is not registered. */
  public UnregisterMessagingSender(platformName: string): void {
    this.messagingSenders.delete(platformName.toLowerCase());
  }

  /** The registered chat apps of the Messaging channel. */
  public get MessagingSenders(): NotificationMessagingSender[] {
    return [...this.messagingSenders.values()];
  }

  /**
   * Registers a server-side dispatcher for the `desktopOS` channel (consumed by Slice 1B).
   * Registering again with the same name replaces the previous dispatcher.
   */
  public RegisterDesktopOSDispatcher(dispatcher: NotificationDesktopOSDispatcher): void {
    this.desktopOSDispatchers.set(dispatcher.Name.toLowerCase(), dispatcher);
  }

  /** Removes a registered `desktopOS` dispatcher by name. No-op when not registered. */
  public UnregisterDesktopOSDispatcher(name: string): void {
    this.desktopOSDispatchers.delete(name.toLowerCase());
  }

  /** All registered `desktopOS` dispatchers. */
  public get DesktopOSDispatchers(): NotificationDesktopOSDispatcher[] {
    return [...this.desktopOSDispatchers.values()];
  }

  /**
   * Cancels a pending Decision A5 deferred mobile push for a notification (for example when the
   * user marks the notification read or completes its action within the 60s grace window).
   */
  public CancelDeferredPushForNotification(notificationId: string | null | undefined): boolean {
    if (!notificationId || !notificationId.trim()) {
      return false;
    }
    const key = notificationId.trim().toLowerCase();
    const cancel = this.pendingDeferredPushes.get(key);
    if (!cancel) {
      return false;
    }
    this.pendingDeferredPushes.delete(key);
    cancel();
    return true;
  }

  /** Cancels and clears all pending deferred mobile pushes (primarily for test teardown or shutdown). */
  public ClearPendingDeferredPushes(): void {
    for (const cancel of this.pendingDeferredPushes.values()) {
      cancel();
    }
    this.pendingDeferredPushes.clear();
  }

  /**
   * Consumes the authoritative delivery hints attached to a specific `MJUserNotificationEntity`
   * instance by `NotificationEngine.createInAppNotification`. Used by `UserNotificationPushBridge`
   * during `BaseEntity.Save()` with zero cross-send race conditions.
   */
  public ConsumeEntityDeliveryHints(entity: object | null | undefined): NotificationDeliveryHints | null {
    if (!entity) {
      return null;
    }
    const hints = this.hintsByEntity.get(entity) ?? null;
    if (hints) {
      this.hintsByEntity.delete(entity);
    }
    return hints;
  }

  /** Every `MJ: Scoped Notification Configs` row, any status; the resolver filters. */
  public get ScopedNotificationConfigs(): ScopedNotificationConfigRow[] {
    return this._scopedConfigs ?? [];
  }

  /** Every `MJ: Scoped Notification Targets` row, any status; the matcher filters. */
  public get ScopedNotificationTargets(): ScopedNotificationTargetRow[] {
    return this._scopedTargets ?? [];
  }

  /** Matching channel targets for a notification type (name or ID) and scope. */
  public MatchScopedTargets(typeNameOrId: string, scope?: NotificationScope): ScopedNotificationTargetRow[] {
    const type = this.getNotificationType(typeNameOrId);
    if (!type) {
      return [];
    }
    return MatchScopedNotificationTargets(this.ScopedNotificationTargets, type.ID, scope);
  }

  /** True when at least one active scoped channel target matches the notification type and scope. */
  public HasMatchingScopedTargets(typeNameOrId: string, scope?: NotificationScope): boolean {
    return this.MatchScopedTargets(typeNameOrId, scope).length > 0;
  }

  /**
   * What the scoped configs say for this notice, for the recipient and the roles they hold. Public so a host can
   * see the decision a notice got, and so tests can drive it without sending.
   */
  public ResolveScopedChannels(params: SendNotificationParams, typeId: string, roleIds?: string[]): ScopedChannelDecisions {
    const userId = params.userId ?? '';
    return CreateScopedNotificationConfigResolver().Resolve(this.ScopedNotificationConfigs, typeId, params.scope, {
      userId,
      roleIds: roleIds ?? (userId ? this.cachedRoleIds(userId) : null) ?? [],
    });
  }

  /** The recipient's role IDs from `UserCache`, or null when the recipient is not cached. */
  private cachedRoleIds(userId: string): string[] | null {
    const recipient = UserCache.Instance.Users.find((u) => UUIDsEqual(u.ID, userId));
    return recipient ? (recipient.UserRoles ?? []).map((r) => r.RoleID).filter((id): id is string => !!id) : null;
  }

  /**
   * The recipient's role IDs for scoped-config resolution (#5492). A recipient missing from `UserCache` (created after
   * the cache loaded, say) used to resolve with no roles, so a locked Deny scoped to one of their roles stopped
   * applying. On a miss the roles are read from `MJ: User Roles`; if that read fails too, the result fails closed: the
   * recipient is treated as holding every role that has a locked Deny for this type, so those Denies still apply.
   */
  public async ResolveRecipientRoleIds(userId: string, typeId: string, contextUser: UserInfo): Promise<string[]> {
    const cached = this.cachedRoleIds(userId);
    if (cached) return cached;
    try {
      const rv = this.ProviderToUse ? RunView.FromMetadataProvider(this.ProviderToUse) : new RunView();
      const result = await rv.RunView<{ RoleID: string }>(
        {
          EntityName: 'MJ: User Roles',
          ExtraFilter: `UserID='${EscapeSQLString(userId)}'`,
          Fields: ['RoleID'],
          ResultType: 'simple',
        },
        contextUser,
      );
      if (result.Success) {
        LogStatus(`[NotificationEngine] Recipient ${userId} is not in UserCache; read ${result.Results.length} role(s) from MJ: User Roles.`);
        return result.Results.map((r) => r.RoleID).filter((id): id is string => !!id);
      }
      LogError(`[NotificationEngine] Could not read roles of recipient ${userId}: ${result.ErrorMessage}. Applying every role-scoped locked Deny.`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      LogError(`[NotificationEngine] Could not read roles of recipient ${userId}: ${message}. Applying every role-scoped locked Deny.`);
    }
    return this.lockedDenyRoleIds(typeId);
  }

  /** The roles named by a locked Deny row of this type: the fail-closed role set when a recipient's roles are unknown. */
  private lockedDenyRoleIds(typeId: string): string[] {
    const rolesEntityId = this.ProviderToUse?.EntityByName('MJ: Roles')?.ID;
    if (!rolesEntityId) return [];
    return this.ScopedNotificationConfigs
      .filter((c) => UUIDsEqual(c.NotificationTypeID, typeId) && c.IsLocked && !!c.PrimaryScopeRecordID)
      .filter((c) => !!c.PrimaryScopeEntityID && UUIDsEqual(c.PrimaryScopeEntityID, rolesEntityId))
      .filter((c) => c.InApp === 'Deny' || c.Email === 'Deny' || c.SMS === 'Deny' || c.Messaging === 'Deny' || c.Push === 'Deny' || c.DesktopOS === 'Deny')
      .map((c) => c.PrimaryScopeRecordID as string);
  }

  /**
   * Get a notification type by name (case-insensitive) or ID.
   * Uses UserInfoEngine's cached notification types.
   *
   * @param nameOrId - The notification type name or UUID
   * @returns The notification type entity or null if not found
   */
  private getNotificationType(nameOrId: string): MJUserNotificationTypeEntity | null {
    const types = UserInfoEngine.Instance.NotificationTypes;

    // Try by ID first
    const byId = types.find(t => UUIDsEqual(t.ID, nameOrId));
    if (byId) return byId;

    // Try by name (case-insensitive)
    const lowerName = nameOrId.toLowerCase();
    return types.find(t => t.Name.toLowerCase() === lowerName) || null;
  }

  /**
   * Send a notification using the unified notification system.
   *
   * This method:
   * 1. Looks up the notification type from cache
   * 2. Checks user preferences for delivery method
   * 3. Creates in-app notification if applicable
   * 4. Sends email/SMS using templates if applicable
   *
   * @param params - Notification parameters
   * @param contextUser - User context for database operations
   * @returns Result indicating success and delivery details
   */
  public async SendNotification(params: SendNotificationParams, contextUser: UserInfo): Promise<NotificationResult> {
    this.TryThrowIfNotLoaded();

    const result: NotificationResult = {
      success: true,
      deliveryChannels: { inApp: false, email: false, sms: false, messaging: false, push: false, desktopOS: false },
      errors: [],
    };

    try {
      // Look up notification type from cache
      const type = this.getNotificationType(params.typeNameOrId);
      if (!type) {
        throw new Error(`Notification type not found: ${params.typeNameOrId}`);
      }

      // Match channel notification targets (independent of individual user preferences)
      const matchedTargets = MatchScopedNotificationTargets(this.ScopedNotificationTargets, type.ID, params.scope);
      if (matchedTargets.length > 0) {
        const dispatchedChannels = this.startChannelNotifications(matchedTargets, params, type);
        result.channelNotificationsSent = dispatchedChannels;
        if (dispatchedChannels) {
          result.messagingSent = true;
        }
      }

      // Skip personal user delivery when no recipient userId is specified (channel-only notification)
      if (!params.userId) {
        return result;
      }

      // Resolve the identity used to inspect recipient preferences and write the recipient's in-app
      // notification: when delivering to another user (e.g. share or handoff notifications), use the
      // System user so native DB RLS on MJ: User Notifications / MJ: User Notification Preferences
      // allows authorized server-side delivery without granting cross-user table access to UI callers.
      const deliveryUser = this.resolveDeliveryContextUser(params.userId, contextUser);

      // Look up recipient notification preference (per-user RunView on server, local cache on client)
      const prefs = await this.getUserPreferences(params.userId, type.ID, deliveryUser);

      // The recipient's roles, read when they are not cached, so role-scoped configs apply to them (#5492)
      const roleIds = params.forceDeliveryChannels ? [] : await this.ResolveRecipientRoleIds(params.userId, type.ID, deliveryUser);

      // Determine delivery channels
      const channels = this.resolveDeliveryChannels(params, prefs, type, roleIds);
      result.deliveryChannels = channels;

      // Early return if user has opted out (all personal channels disabled)
      if (!channels.inApp && !channels.email && !channels.sms && !channels.messaging && !channels.push && !channels.desktopOS) {
        LogStatus(`User has opted out or all channels disabled for notification type: ${type.Name}`);
        return result;
      }

      // Resolve effective semantic priority and NeedsAction once for all downstream channels.
      const effectivePriority = normalizePriorityForSave(
        params.priority ?? prefs?.UserPriority ?? type.DefaultPriority ?? 'Normal',
      );
      const effectiveNeedsAction = params.needsAction ?? type.DefaultNeedsAction ?? false;

      // Load per-user delivery ergonomics (quiet hours, pause, privacy mode, smart suppression)
      // only when a disruptive OS/push channel is active so in-app/email-only sends incur zero overhead.
      const deliveryPrefs =
        channels.push || channels.desktopOS
          ? await this.loadUserDeliveryPreferences(params.userId, deliveryUser)
          : CreateDefaultUserNotificationDeliveryPreferences();
      const quietEval = EvaluateQuietHoursAndPause(deliveryPrefs, effectivePriority, effectiveNeedsAction);
      const presence = NotificationPresenceTracker.Instance.GetSnapshotForUser(
        params.userId,
        deliveryPrefs.SmartActiveDeviceSuppression.GraceWindowSeconds,
      );
      const effectiveDesktopOS = channels.desktopOS === true && !quietEval.Suppressed;
      const osPrivacyMode = ResolveEffectivePrivacyMode(
        deliveryPrefs.PrivacyMode,
        null,
        NotificationEngine.ResolveMinPrivacyMode(),
      );
      const projectedOS = ProjectNotificationForPrivacyMode(params.title, params.message, osPrivacyMode);

      // 5. Create in-app notification if enabled (awaited - fast DB insert).
      // Attach authoritative OS delivery hints directly on the entity instance via WeakMap so
      // UserNotificationPushBridge reads them atomically during BaseEntity.Save() without races.
      if (channels.inApp) {
        const deliveryHints: NotificationDeliveryHints = {
          DesktopOSEnabled: effectiveDesktopOS,
          DesktopActive: presence.DesktopConnected,
          EffectivePriority: effectivePriority,
          NeedsAction: effectiveNeedsAction,
          PrivacyMode: projectedOS.PrivacyMode,
          OSTitle: projectedOS.Title,
          OSMessage: projectedOS.Body,
          QuietHoursSuppressed: quietEval.Suppressed,
        };
        result.inAppNotificationId = await this.createInAppNotification(
          params,
          type,
          prefs,
          deliveryUser,
          deliveryHints,
        );
      }

      // 6. Send email if enabled - fire and forget (don't block)
      if (channels.email) {
        result.emailSent = true; // Optimistically set - actual send is async
        this.sendEmail(params, type, deliveryUser, contextUser, result.inAppNotificationId).catch((error) => {
          const errorMessage = error instanceof Error ? error.message : String(error);
          LogError(`Email delivery failed for notification type ${type.Name}: ${errorMessage}`);
        });
      }

      // 7. Send SMS if enabled - fire and forget (don't block)
      if (channels.sms) {
        result.smsSent = true; // Optimistically set - actual send is async
        this.sendSMS(params, type, deliveryUser).catch((error) => {
          const errorMessage = error instanceof Error ? error.message : String(error);
          LogError(`SMS delivery failed for notification type ${type.Name}: ${errorMessage}`);
        });
      }

      // 8. Send a direct message from each registered messaging sender - fire and forget (don't block)
      if (channels.messaging) {
        const dmStarted = this.startMessaging(params, type, result.inAppNotificationId);
        result.messagingSent = result.messagingSent || dmStarted;
      }

      // 9. Send mobile push notifications to active MJ: User Push Devices - fire and forget (don't block)
      if (channels.push) {
        if (quietEval.Suppressed) {
          LogStatus(
            `[NotificationEngine] Suppressing mobile push for user ${params.userId} (type '${type.Name}'): ${quietEval.Reason}.`,
          );
        } else if (
          deliveryPrefs.SmartActiveDeviceSuppression.Enabled &&
          presence.ActiveFocusedDesktopOrBrowser
        ) {
          const isUrgent = effectivePriority === 'High' || effectiveNeedsAction;
          if (isUrgent) {
            result.pushSent = true;
            this.scheduleDeferredHighPriorityMobilePush(
              params,
              type,
              deliveryUser,
              deliveryPrefs,
              effectivePriority,
              effectiveNeedsAction,
              result.inAppNotificationId,
            );
          } else {
            LogStatus(
              `[NotificationEngine] Suppressing ${effectivePriority} mobile push for user ${params.userId} (type '${type.Name}'): active focused Desktop/Browser session.`,
            );
          }
        } else {
          result.pushSent = true; // Optimistically set - actual push dispatch is async
          this.DispatchPushNotifications(
            params,
            type,
            deliveryUser,
            result.inAppNotificationId,
            deliveryPrefs,
          ).catch((error) => {
            const errorMessage = error instanceof Error ? error.message : String(error);
            LogError(`Push delivery failed for notification type ${type.Name}: ${errorMessage}`);
          });
        }
      }

      // 10. Forward to registered desktop/browser OS notification dispatchers & closed-tab Web Push (Decision A1/A2/A5)
      if (channels.desktopOS) {
        if (quietEval.Suppressed) {
          LogStatus(
            `[NotificationEngine] Suppressing desktopOS alerts for user ${params.userId} (type '${type.Name}'): ${quietEval.Reason}.`,
          );
        } else {
          const dispatcherAccepted = this.startDesktopOS(
            params,
            type,
            deliveryUser,
            result.inAppNotificationId,
            {
              EffectivePriority: effectivePriority,
              NeedsAction: effectiveNeedsAction,
              PrivacyMode: projectedOS.PrivacyMode,
              ProjectedTitle: projectedOS.Title,
              ProjectedBody: projectedOS.Body,
              DesktopActive: presence.DesktopConnected,
            },
          );
          let webPushStarted = false;
          // Decision A5: suppress closed-tab Browser Web Push while DesktopApp is actively connected
          if (!presence.DesktopConnected && NotificationEngine.ResolveWebPushClientConfig().WebPushEnabled) {
            webPushStarted = true;
            this.DispatchPushNotifications(
              params,
              type,
              deliveryUser,
              result.inAppNotificationId,
              deliveryPrefs,
              'web',
            ).catch((error) => {
              const errorMessage = error instanceof Error ? error.message : String(error);
              LogError(`Web Push delivery failed for notification type ${type.Name}: ${errorMessage}`);
            });
          }
          result.desktopOSSent = dispatcherAccepted || webPushStarted;
        }
      }

      return result;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      result.success = false;
      result.errors?.push(errorMessage);
      LogError(`Notification delivery failed: ${errorMessage}`);
      return result;
    }
  }

  /**
   * Resolve the effective delivery channels based on force, preference, and type defaults.
   * Uses the new boolean column approach for flexible multi-channel selection.
   */
  private resolveDeliveryChannels(
    params: SendNotificationParams,
    prefs: MJUserNotificationPreferenceEntity | null,
    type: MJUserNotificationTypeEntity,
    roleIds: string[],
  ): DeliveryChannels {
    return this.applyChannelCeiling(this.resolvePreferredChannels(params, prefs, type, roleIds), params.allowedDeliveryChannels);
  }

  /**
   * Apply a caller-supplied ceiling to already-resolved channels. The result always names every
   * channel; an omitted `messaging` is off.
   *
   * Subtractive only: an explicit `false` turns a channel off, anything else leaves it alone. That
   * asymmetry is the point — a caller composing its own channel toggles with the recipient's
   * preferences must not be able to turn a channel back ON that the recipient declined.
   */
  private applyChannelCeiling(channels: DeliveryChannels, ceiling?: Partial<DeliveryChannels>): DeliveryChannels {
    return {
      inApp: channels.inApp && ceiling?.inApp !== false,
      email: channels.email && ceiling?.email !== false,
      sms: channels.sms && ceiling?.sms !== false,
      messaging: channels.messaging === true && ceiling?.messaging !== false,
      push: channels.push === true && ceiling?.push !== false,
      desktopOS: channels.desktopOS === true && ceiling?.desktopOS !== false,
    };
  }

  /** Channel resolution from force / preferences / type defaults, before any ceiling is applied. */
  private resolvePreferredChannels(
    params: SendNotificationParams,
    prefs: MJUserNotificationPreferenceEntity | null,
    type: MJUserNotificationTypeEntity,
    roleIds: string[],
  ): DeliveryChannels {
    // If forceDeliveryChannels is specified, use it directly
    if (params.forceDeliveryChannels) {
      return params.forceDeliveryChannels;
    }

    // Check if user has opted out entirely (master switch)
    if (prefs && !prefs.Enabled) {
      return { inApp: false, email: false, sms: false, messaging: false, push: false, desktopOS: false };
    }
    // Each channel, most specific wins: the recipient's preference (if the type allows one and it is set), then the
    // scoped configs (global, application, role, recipient; Deny beats Allow at equal specificity), then the type's
    // default. A locked Deny at the scoped level turns the channel off regardless of specificity and caps the
    // recipient's preference.
    const allowUserPref = type.AllowUserPreference !== false;
    const scoped = this.ResolveScopedChannels(params, type.ID, roleIds);
    const pref = (value: boolean | null | undefined) => (allowUserPref && value != null ? value : null);
    const inApp = ResolveChannel({ typeDefault: type.DefaultInApp ?? false, scoped: scoped.inApp, userPreference: pref(prefs?.InAppEnabled) });
    const email = ResolveChannel({ typeDefault: type.DefaultEmail ?? false, scoped: scoped.email, userPreference: pref(prefs?.EmailEnabled) });
    const sms = ResolveChannel({ typeDefault: type.DefaultSMS ?? false, scoped: scoped.sms, userPreference: pref(prefs?.SMSEnabled) });
    const messaging = ResolveChannel({ typeDefault: type.DefaultMessaging ?? false, scoped: scoped.messaging, userPreference: pref(prefs?.MessagingEnabled) });
    const push = ResolveChannel({ typeDefault: type.DefaultPush ?? false, scoped: scoped.push, userPreference: pref(prefs?.PushEnabled) });
    const desktopOS = ResolveChannel({
      typeDefault: type.DefaultDesktopOS ?? false,
      scoped: scoped.desktopOS,
      userPreference: pref(prefs?.DesktopOSEnabled),
    });
    if (scoped.rows.length > 0) {
      LogStatus(`Notification '${type.Name}' resolved through ${scoped.rows.length} scoped config(s): inApp=${inApp} email=${email} sms=${sms} messaging=${messaging} push=${push} desktopOS=${desktopOS}`);
    }
    return { inApp, email, sms, messaging, push, desktopOS };
  }

  /**
   * Resolves the context user for recipient-scoped delivery reads/writes. Self-notifications
   * run as `contextUser`; cross-user deliveries (e.g., Alice sharing a resource with Bob)
   * run as the System user when available so native DB RLS permits server-side delivery.
   */
  private resolveDeliveryContextUser(recipientUserId: string, contextUser: UserInfo): UserInfo {
    if (contextUser && UUIDsEqual(recipientUserId, contextUser.ID)) {
      return contextUser;
    }
    const systemUser = typeof UserCache.Instance?.GetSystemUser === 'function'
      ? UserCache.Instance.GetSystemUser()
      : undefined;
    return systemUser ?? contextUser;
  }

  /**
   * Get user preferences for a notification type. Uses `UserInfoEngine`'s client cache when
   * populated (or mocked in unit tests), and falls back to a per-user `RunView` on servers
   * where `MJ: User Notification Preferences` is not held in process-global `BaseEngine` cache.
   */
  private async getUserPreferences(
    userId: string,
    typeId: string,
    deliveryUser: UserInfo,
  ): Promise<MJUserNotificationPreferenceEntity | null> {
    const cachedPref = UserInfoEngine.Instance.GetUserPreferenceForType(userId, typeId);
    if (cachedPref) {
      return cachedPref;
    }

    const type = this.getNotificationType(typeId);
    if (type && !type.AllowUserPreference) {
      return null;
    }

    if (
      this.ProviderToUse?.ProviderType !== 'Network' &&
      typeof UserInfoEngine.Instance.LoadUserPreferenceForType === 'function'
    ) {
      return await UserInfoEngine.Instance.LoadUserPreferenceForType(userId, typeId, deliveryUser, this.ProviderToUse);
    }

    return null;
  }

  /**
   * Create in-app notification record
   */
  private async createInAppNotification(
    params: SendNotificationParams,
    type: MJUserNotificationTypeEntity,
    prefs: MJUserNotificationPreferenceEntity | null,
    contextUser: UserInfo,
    deliveryHints?: NotificationDeliveryHints
  ): Promise<string> {
    const md = this.ProviderToUse;
    const notification = await md.GetEntityObject<MJUserNotificationEntity>('MJ: User Notifications', contextUser);
    if (deliveryHints) {
      this.hintsByEntity.set(notification, deliveryHints);
    }

    notification.UserID = params.userId!;
    notification.NotificationTypeID = type.ID;
    notification.Title = params.title;
    notification.Message = params.message;
    notification.Unread = true;

    // Store the base priority (explicit caller priority > type DefaultPriority > 'Normal').
    // Per-user UserPriority overrides are evaluated live at read time (Decision A3) without erasing base priority.
    notification.Priority = normalizePriorityForSave(
      params.priority ?? type.DefaultPriority ?? 'Normal',
    );
    notification.NeedsAction = params.needsAction ?? type.DefaultNeedsAction ?? false;

    if (params.sourceApplicationId) {
      notification.SourceApplicationID = params.sourceApplicationId;
    }
    if (params.sourceAgentId) {
      notification.SourceAgentID = params.sourceAgentId;
    }
    if (params.sourceConversationDetailId) {
      notification.SourceConversationDetailID = params.sourceConversationDetailId;
    }
    if (params.sourceInboxMessageId) {
      notification.SourceInboxMessageID = params.sourceInboxMessageId;
    }

    if (params.resourceTypeId) {
      notification.ResourceTypeID = params.resourceTypeId;
    }
    if (params.resourceRecordId) {
      notification.ResourceRecordID = params.resourceRecordId;
    }
    if (params.resourceConfiguration) {
      notification.ResourceConfiguration = JSON.stringify(params.resourceConfiguration);
    }

    if (await notification.Save()) {
      LogStatus(`In-app notification created: ${notification.ID} for type: ${type.Name}`);
      return notification.ID;
    }

    throw new Error('Failed to save in-app notification');
  }

  /**
   * Resolves the context user for outbound email/SMS communication logging. Because
   * `MJ: Communication Logs` restricts writes to server roles (`Developer`/`Integration`/`System`)
   * under native DB RLS, prefer the System user when available so notifications triggered by
   * `UI`-role callers can still write delivery audit logs cleanly.
   */
  private resolveCommunicationContextUser(deliveryUser: UserInfo): UserInfo {
    const systemUser = typeof UserCache.Instance?.GetSystemUser === 'function'
      ? UserCache.Instance.GetSystemUser()
      : undefined;
    return systemUser ?? deliveryUser;
  }

  /**
   * Send email notification using template (or neutral/branded fallback when no custom template is configured).
   * Attaches `X-MJ-Notification-ID`, `X-MJ-Notification-HMAC`, and `Auto-Submitted: auto-generated` headers
   * for verified Inbox email deduplication, and wraps rendered HTML in the resolved Brand Kit when enabled.
   */
  private async sendEmail(
    params: SendNotificationParams,
    type: MJUserNotificationTypeEntity,
    deliveryUser: UserInfo,
    callerUser?: UserInfo,
    inAppNotificationId?: string
  ): Promise<boolean> {
    const emailTemplateId = type.EmailTemplateID;
    const commContextUser = this.resolveCommunicationContextUser(deliveryUser);

    // Get user from cache (server-side optimization - no database query)
    const user = UserCache.Instance.Users.find((u) => UUIDsEqual(u.ID, params.userId!));
    if (!user) {
      throw new Error('User not found for email delivery');
    }

    if (!user.Email) {
      throw new Error('User has no email address configured');
    }

    const inboxUrl = BuildNotificationInboxUrl(inAppNotificationId);
    const enrichedTemplateData: Record<string, unknown> = {
      ...(params.templateData || {}),
      ...(inAppNotificationId ? { inAppNotificationId } : {}),
      ...(inboxUrl ? { inboxUrl } : {}),
    };

    // Opt-in branded wrapper: explicit boolean check prevents undefined legacy mocks from triggering fallback sends.
    const wrapInBrandKit = type.WrapInBrandKit === true;
    let templateEntity: import('@memberjunction/core-entities').MJTemplateEntityExtended | undefined;
    let renderedInnerHtml: string | null = null;
    let renderedPlainText: string = params.message;

    if (emailTemplateId) {
      // Ensure template engine is loaded without mutating shared singleton _contextUser on every request
      const templateEngine = TemplateEngineServer.Instance;
      if (!templateEngine.Loaded) {
        await templateEngine.Config(false, commContextUser);
      }

      templateEntity = templateEngine.Templates.find((t) => UUIDsEqual(t.ID, emailTemplateId));
      if (!templateEntity) {
        throw new Error(`Email template not found: ${emailTemplateId}`);
      }

      if (
        wrapInBrandKit &&
        typeof templateEntity.GetHighestPriorityContent === 'function' &&
        typeof templateEngine.RenderTemplate === 'function'
      ) {
        const htmlContent = templateEntity.GetHighestPriorityContent('HTML');
        if (htmlContent) {
          const rendered = await templateEngine.RenderTemplate(templateEntity, htmlContent, enrichedTemplateData);
          if (rendered.Success && rendered.Output) {
            renderedInnerHtml = rendered.Output;
          }
        }
      }
    } else if (!(params.allowFallbackEmail === true || NotificationEngine.IsFallbackEmailWithoutTemplateEnabled())) {
      LogStatus(`No email template configured for notification type: ${type.Name}`);
      return false;
    }

    const headers = BuildNotificationEmailHeaders(inAppNotificationId);
    let finalHtmlBody: string | undefined;
    let finalTextBody: string = renderedPlainText;

    if (renderedInnerHtml !== null || !templateEntity) {
      const fallbackBody = RenderFallbackNotificationEmailBody(params.title, params.message);
      const innerHtml = renderedInnerHtml ?? fallbackBody.Html;
      const plainText = renderedInnerHtml ? params.message : fallbackBody.Text;
      const brandKitResolution = await ResolveNotificationBrandKit(
        type,
        commContextUser,
        this.ProviderToUse,
        params.brandKitId,
      );
      const wrapped = WrapNotificationEmailHtml({
        Subject: params.title,
        InnerHtml: innerHtml,
        PlainText: plainText,
        InboxUrl: inboxUrl,
        BrandKitResolution: brandKitResolution,
        WrapInBrandKit: wrapInBrandKit,
      });
      finalHtmlBody = wrapped.HtmlBody;
      finalTextBody = wrapped.TextBody;
      for (const warning of wrapped.Warnings) {
        LogStatus(`[NotificationEngine] Email warning (${type.Name}): ${warning}`);
      }
    }

    // Optional Agent Inbox sender path (registered by @memberjunction/inbox-server)
    if (params.agentInboxAccountId && this.agentInboxEmailSender) {
      const agentRes = await this.agentInboxEmailSender({
        AccountID: params.agentInboxAccountId,
        ToEmail: user.Email,
        Subject: params.title,
        HtmlBody: finalHtmlBody ?? RenderFallbackNotificationEmailBody(params.title, params.message).Html,
        TextBody: finalTextBody,
        Headers: headers,
        CallerUser: callerUser ?? deliveryUser,
        SourceAgentID: params.sourceAgentId,
        Provider: this.ProviderToUse,
      });
      if (!agentRes.Success) {
        LogError(
          `[NotificationEngine] Agent Inbox email delivery failed for type '${type.Name}' to ${user.Email}: ` +
          `${agentRes.ErrorMessage ?? '(no error message)'}`
        );
      }
      return agentRes.Success;
    }

    // Ensure CommunicationEngine is loaded without concurrently mutating shared _contextUser,
    // and pass commContextUser explicitly into SendSingleMessage so StartLog uses the right user.
    const commEngine = CommunicationEngine.Instance;
    if (!commEngine.Loaded) {
      await commEngine.Config(false, commContextUser);
    }
    const message = new Message();
    message.To = user.Email;
    message.Body = finalTextBody;
    if (finalHtmlBody) {
      message.HTMLBody = finalHtmlBody;
    } else if (templateEntity) {
      message.HTMLBodyTemplate = templateEntity;
    }
    message.ContextData = enrichedTemplateData;
    message.Subject = params.title;
    message.Headers = headers;

    const rawConfiguredSenderId =
      params.senderId !== undefined
        ? params.senderId
        : NotificationEngine.EmailSenderID !== undefined
          ? NotificationEngine.EmailSenderID
          : process.env.NOTIFICATION_SENDER_ID;
    const senderExplicitlyConfigured = rawConfiguredSenderId !== undefined;
    const configuredSenderId = typeof rawConfiguredSenderId === 'string' ? rawConfiguredSenderId.trim() : '';
    let providerName: string;
    let providerCredentials: import('@memberjunction/communication-types').ProviderCredentialsBase | undefined;

    if (senderExplicitlyConfigured) {
      if (!configuredSenderId) {
        LogError(
          `[NotificationEngine] Fail-closed email abort for type '${type.Name}' to ${user.Email}: ` +
          `notification email sender ID was configured as empty/whitespace; refusing fallback to legacy provider.`
        );
        return false;
      }
      const resolvedSender = await ResolveNotificationCommunicationSender(
        configuredSenderId,
        this.ProviderToUse,
        commContextUser
      );
      if (
        !resolvedSender.Success ||
        !resolvedSender.ProviderName ||
        !resolvedSender.FromEmail ||
        !resolvedSender.Credentials ||
        resolvedSender.Credentials.disableEnvironmentFallback !== true
      ) {
        LogError(
          `[NotificationEngine] Fail-closed email abort for type '${type.Name}' to ${user.Email}: ` +
          `${resolvedSender.ErrorMessage ?? 'Communication Sender resolution failed or lacked fail-closed credentials'}`
        );
        return false;
      }
      message.From = resolvedSender.FromEmail;
      if (resolvedSender.FromName) {
        message.FromName = resolvedSender.FromName;
      }
      providerName = resolvedSender.ProviderName;
      providerCredentials = resolvedSender.Credentials;
    } else {
      message.From = process.env.NOTIFICATION_FROM_EMAIL || 'notifications@memberjunction.com';
      providerName = this.requireConfiguredProvider(commEngine, NotificationEngine.ResolveEmailProvider());
    }

    const fromAddress = message.From;
    LogStatus(
      `[NotificationEngine] Dispatching email for '${type.Name}' to ${user.Email} from ${fromAddress} ` +
      `(provider=${providerName}, template=${templateEntity?.Name ?? emailTemplateId ?? 'fallback-branded'})`
    );

    const sendResult = await commEngine.SendSingleMessage(
      providerName,
      'Email',
      message,
      undefined,
      false,
      providerCredentials,
      commContextUser
    );

    const success = sendResult?.Success === true;

    if (success) {
      LogStatus(`[NotificationEngine] Email sent successfully to ${user.Email} for notification type: ${type.Name}`);
    } else {
      LogError(
        `[NotificationEngine] Email delivery failed for type '${type.Name}' to ${user.Email} from ${fromAddress}. ` +
        `Provider reported: ${sendResult?.Error ?? '(no error message)'}`
      );
    }

    return success;
  }

  /**
   * Send SMS notification using template
   */
  private async sendSMS(
    params: SendNotificationParams,
    type: MJUserNotificationTypeEntity,
    deliveryUser: UserInfo
  ): Promise<boolean> {
    // Access SMSTemplateID
    const smsTemplateId = type.SMSTemplateID;

    if (!smsTemplateId) {
      LogStatus(`No SMS template configured for notification type: ${type.Name}`);
      return false;
    }

    const commContextUser = this.resolveCommunicationContextUser(deliveryUser);

    // Ensure template engine is loaded without mutating shared singleton _contextUser on every request
    const templateEngine = TemplateEngineServer.Instance;
    if (!templateEngine.Loaded) {
      await templateEngine.Config(false, commContextUser);
    }

    // Find the SMS template from the cached Templates array
    const templateEntity = templateEngine.Templates.find((t) => UUIDsEqual(t.ID, smsTemplateId));
    if (!templateEntity) {
      throw new Error(`SMS template not found: ${smsTemplateId}`);
    }

    // Get user from cache (server-side optimization - no database query)
    const user = UserCache.Instance.Users.find((u) => UUIDsEqual(u.ID, params.userId!));
    if (!user) {
      throw new Error('User not found for SMS delivery');
    }

    // Type assertion since UserInfo doesn't have Phone property yet
    const userWithPhone = user as UserInfo & { Phone?: string };
    if (!userWithPhone.Phone) {
      throw new Error('User has no phone number configured');
    }

    // Ensure CommunicationEngine is loaded without concurrently mutating shared _contextUser,
    // and pass commContextUser explicitly into SendSingleMessage so StartLog uses the right user.
    const commEngine = CommunicationEngine.Instance;
    if (!commEngine.Loaded) {
      await commEngine.Config(false, commContextUser);
    }
    const chain = this.resolveSMSProviderChain(commEngine);
    const phone = userWithPhone.Phone;
    const buildMessage = (): Message => {
      // A fresh Message per attempt: SendSingleMessage pins the provider's message type onto the message it is given.
      const message = new Message();
      message.To = phone;
      message.BodyTemplate = templateEntity;
      message.ContextData = params.templateData || {};
      return message;
    };
    return this.sendSMSWithFallback(commEngine, chain, buildMessage, commContextUser, type.Name, phone);
  }

  /**
   * Tries each SMS provider in order until one reports a clean failure-free acceptance. Only a failure the carrier
   * itself REPORTED moves on to the next provider. The chain stops on:
   * - a compliance block (a decision about the recipient, not a carrier failure);
   * - a local message-processing failure (`ProcessingFailed` — the template would fail identically everywhere);
   * - a thrown error (compliance-gate / database failure, or an outcome we cannot classify): fail closed rather than
   *   risk a second carrier sending an SMS the first may already have accepted.
   * Every failure is reported once, together.
   */
  private async sendSMSWithFallback(
    commEngine: CommunicationEngine,
    chain: SMSProviderCandidate[],
    buildMessage: () => Message,
    commContextUser: UserInfo | undefined,
    typeName: string,
    phone: string,
  ): Promise<boolean> {
    const failures: string[] = [];
    for (const candidate of chain) {
      try {
        const result = await commEngine.SendSingleMessage(candidate.ProviderName, candidate.MessageTypeName, buildMessage(), undefined, false, undefined, commContextUser);
        if (result?.Success === true) {
          const fellBack = failures.length > 0 ? ` after ${failures.length} failed provider(s)` : '';
          LogStatus(`SMS sent via ${candidate.ProviderName}${fellBack} to ${MaskPhoneNumber(phone)} for notification type: ${typeName}`);
          return true;
        }
        if (result?.ComplianceBlocked) {
          LogStatus(`SMS for notification type '${typeName}' to ${MaskPhoneNumber(phone)} blocked by the compliance gate: ${result.Error}`);
          return false;
        }
        failures.push(`${candidate.ProviderName}: ${result?.Error || 'send was not accepted'}`);
        if (result?.ProcessingFailed) {
          break; // the message itself could not be built — no other carrier can do better
        }
      } catch (error: unknown) {
        failures.push(`${candidate.ProviderName}: ${error instanceof Error ? error.message : String(error)} (not failing over: outcome unknown)`);
        break;
      }
    }
    LogError(`[NotificationEngine] SMS for notification type '${typeName}' to ${MaskPhoneNumber(phone)} failed on every provider tried — ${failures.join('; ')}`);
    return false;
  }

  /**
   * The ordered SMS providers to try. Configured names that are not Communication Providers are warned about and
   * skipped; when none of the configured names exists, this throws (as a single misconfigured provider always did).
   */
  private resolveSMSProviderChain(commEngine: CommunicationEngine): SMSProviderCandidate[] {
    const choice = NotificationEngine.ResolveSMSProviders();
    const smsBaseType = commEngine.BaseMessageTypes.find((t) => t.Type.trim().toLowerCase() === SMS_BASE_MESSAGE_TYPE.toLowerCase());
    const { Chain, Unknown, Unusable } = BuildSMSProviderChain(choice, commEngine.Providers, NotificationEngine.ResolveSMSMessageType(), smsBaseType?.ID ?? null);
    if (Chain.length === 0 && Unusable.length > 0) {
      throw new Error(
        `SMS provider '${Unusable.join("', '")}' (from ${choice.Setting}) is disabled or cannot send. Enable it, or set ` +
        `NOTIFICATION_SMS_PROVIDERS / notifications.smsProviders to the carrier(s) notifications should use.`,
      );
    }
    if (Unusable.length > 0) {
      LogError(`[NotificationEngine] SMS provider(s) '${Unusable.join("', '")}' (from ${choice.Setting}) cannot send (SupportsSending=false); skipping them.`);
    }
    if (Chain.length === 0) {
      throw new Error(`Notification provider '${choice.Names.join("', '")}' (from ${choice.Setting}) is not a configured Communication Provider.`);
    }
    if (Unknown.length > 0) {
      LogError(`[NotificationEngine] SMS provider(s) '${Unknown.join("', '")}' (from ${choice.Setting}) are not configured Communication Providers; skipping them.`);
    }
    return Chain;
  }

  /**
   * Starts the direct messages of the registered chat apps without waiting for them.
   *
   * @returns `true` when at least one chat app is registered to send the notification.
   */
  private startMessaging(
    params: SendNotificationParams,
    type: MJUserNotificationTypeEntity,
    inAppNotificationId?: string,
  ): boolean {
    if (this.messagingSenders.size === 0) {
      LogStatus(`[NotificationEngine] No chat app is registered to send notification type '${type.Name}' as a direct message`);
      return false;
    }
    this.sendMessaging(params, type, inAppNotificationId).catch((error) => {
      const errorMessage = error instanceof Error ? error.message : String(error);
      LogError(`Chat app delivery failed for notification type ${type.Name}: ${errorMessage}`);
    });
    return true;
  }

  /** Gives the notification to every registered chat app. A chat app that fails does not stop the others. */
  private async sendMessaging(
    params: SendNotificationParams,
    type: MJUserNotificationTypeEntity,
    inAppNotificationId?: string,
  ): Promise<void> {
    const user = UserCache.Instance.Users.find((u) => UUIDsEqual(u.ID, params.userId!));
    if (!user) {
      throw new Error('User not found for chat app delivery');
    }
    const notification = this.buildMessagingNotification(params, type, inAppNotificationId);
    await Promise.all(this.MessagingSenders.map((sender) => this.sendWithChatApp(sender, user, notification)));
  }

  /** Starts channel target notifications without blocking. Returns true when at least one sender matches. */
  private startChannelNotifications(
    targets: readonly ScopedNotificationTargetRow[],
    params: SendNotificationParams,
    type: MJUserNotificationTypeEntity,
  ): boolean {
    const pairs: Array<{ sender: NotificationMessagingSender; target: ChannelNotificationTarget }> = [];
    for (const target of targets) {
      const sender = this.MessagingSenders.find(
        (s) => typeof s.SendChannelNotification === 'function' && (typeof s.CanSendForApp !== 'function' || s.CanSendForApp(target.MessagingAppID)),
      );
      if (sender) {
        pairs.push({
          sender,
          target: {
            ID: target.ID,
            MessagingAppID: target.MessagingAppID,
            ExternalTargetID: target.ExternalTargetID,
            DisplayName: target.DisplayName ?? null,
          },
        });
      }
    }
    if (pairs.length === 0) {
      return false;
    }
    const notification = this.buildMessagingNotification(params, type);
    Promise.all(pairs.map(({ sender, target }) => this.sendToChannelTarget(sender, target, notification))).catch((error) => {
      const errorMessage = error instanceof Error ? error.message : String(error);
      LogError(`Channel notification delivery failed for type ${type.Name}: ${errorMessage}`);
    });
    return true;
  }

  private async sendToChannelTarget(
    sender: NotificationMessagingSender,
    target: ChannelNotificationTarget,
    notification: MessagingNotification,
  ): Promise<void> {
    try {
      const sent = await sender.SendChannelNotification!(target, notification);
      if (!sent) {
        LogStatus(`[NotificationEngine] ${sender.PlatformName} did not send notification type '${notification.TypeName}' to target ${target.ExternalTargetID}`);
      }
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      LogError(`[NotificationEngine] ${sender.PlatformName} channel post failed for target ${target.ExternalTargetID}: ${errorMessage}`);
    }
  }

  private buildMessagingNotification(
    params: SendNotificationParams,
    type: MJUserNotificationTypeEntity,
    inAppNotificationId?: string,
  ): MessagingNotification {
    const inboxUrl = BuildNotificationInboxUrl(inAppNotificationId);
    return {
      Title: params.title,
      Message: params.message,
      TypeName: type.Name,
      ...(inAppNotificationId ? { InAppNotificationID: inAppNotificationId } : {}),
      ...(inboxUrl ? { InboxUrl: inboxUrl } : {}),
      ResourceEntityName: params.resourceEntityName,
      ResourceRecordID: params.resourceRecordId,
      ResourceConfiguration: params.resourceConfiguration,
    };
  }

  /** Sends one chat app's direct message and logs the outcome. Never throws. */
  private async sendWithChatApp(sender: NotificationMessagingSender, user: UserInfo, notification: MessagingNotification): Promise<void> {
    try {
      const sent = await sender.SendNotification(user, notification);
      if (!sent) {
        LogStatus(`[NotificationEngine] ${sender.PlatformName} did not send notification type '${notification.TypeName}' to user ${user.ID}`);
      }
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      LogError(`[NotificationEngine] ${sender.PlatformName} direct message failed for notification type '${notification.TypeName}': ${errorMessage}`);
    }
  }

  /**
   * Dispatches mobile/web push notifications for the recipient user's active `MJ: User Push Devices`
   * via the configured push provider (defaults to `'Expo Push'`).
   *
   * - Respects `deliveryUser` for RLS-safe recipient device lookup and updates (no cross-user token leakage).
   * - Marks devices inactive (`IsActive = false`) and records `LastError` / `LastErrorAt` on `DeviceNotRegistered`.
   * - Falls back gracefully to legacy `MJ: User Settings` (`mobile.pushDeviceToken`) when a user has no
   *   `MJ: User Push Devices` rows yet during transition.
   */
  public async DispatchPushNotifications(
    params: SendNotificationParams,
    type: MJUserNotificationTypeEntity,
    deliveryUser: UserInfo,
    inAppNotificationId?: string,
    preloadedDeliveryPrefs?: UserNotificationDeliveryPreferences,
    targetScope: 'mobile' | 'web' | 'all' = 'mobile',
  ): Promise<PushDispatchResult> {
    const summary: PushDispatchResult = {
      Attempted: 0,
      Succeeded: 0,
      Deactivated: 0,
      LegacyFallbackAttempted: 0,
      Errors: [],
    };
    if (!params.userId) {
      return summary;
    }

    const devices = await this.loadUserPushDevices(params.userId, deliveryUser);
    const includeMobile = targetScope === 'mobile' || targetScope === 'all';
    const includeWeb = targetScope === 'web' || targetScope === 'all';

    const allExpoDevices = includeMobile
      ? devices.filter((d) => d.Provider === 'Expo' && Boolean(d.DeviceToken?.trim()))
      : [];
    const activeExpoDevices = allExpoDevices.filter((d) => d.IsActive);
    const activeWebPushDevices = includeWeb
      ? devices.filter((d) => d.Provider === 'WebPush' && d.IsActive && Boolean(d.DeviceToken?.trim()))
      : [];
    const legacyTokens =
      includeMobile && allExpoDevices.length === 0
        ? await this.loadLegacyPushTokens(params.userId, deliveryUser)
        : [];

    if (activeExpoDevices.length === 0 && activeWebPushDevices.length === 0 && legacyTokens.length === 0) {
      LogStatus(`[NotificationEngine] No active push devices registered for user ${params.userId} (type '${type.Name}', scope '${targetScope}').`);
      return summary;
    }

    const deliveryPrefs =
      preloadedDeliveryPrefs ?? (await this.loadUserDeliveryPreferences(params.userId, deliveryUser));
    const orgMinPrivacy = NotificationEngine.ResolveMinPrivacyMode();

    const commContextUser = this.resolveCommunicationContextUser(deliveryUser);
    const commEngine = CommunicationEngine.Instance;
    if (!commEngine.Loaded) {
      await commEngine.Config(false, commContextUser);
    }

    if (activeExpoDevices.length > 0 || legacyTokens.length > 0) {
      const providerName = this.requireConfiguredProvider(commEngine, NotificationEngine.ResolvePushProvider());
      const unreadCount = await this.loadUnreadNotificationCount(params.userId, deliveryUser);
      for (const device of activeExpoDevices) {
        const effectivePrivacy = ResolveEffectivePrivacyMode(
          deliveryPrefs.PrivacyMode,
          device.NotificationPrivacyMode,
          orgMinPrivacy,
        );
        await this.dispatchToPushDevice(
          device,
          providerName,
          commEngine,
          params,
          type,
          commContextUser,
          summary,
          inAppNotificationId,
          effectivePrivacy,
          unreadCount,
        );
      }
      const legacyPrivacy = ResolveEffectivePrivacyMode(deliveryPrefs.PrivacyMode, null, orgMinPrivacy);
      for (const token of legacyTokens) {
        await this.dispatchToLegacyPushToken(
          token,
          providerName,
          commEngine,
          params,
          type,
          commContextUser,
          summary,
          inAppNotificationId,
          legacyPrivacy,
          unreadCount,
        );
      }
    }

    if (activeWebPushDevices.length > 0) {
      const webPushProviderName = this.requireConfiguredProvider(commEngine, NotificationEngine.ResolveWebPushProvider());
      for (const device of activeWebPushDevices) {
        const effectivePrivacy = ResolveEffectivePrivacyMode(
          deliveryPrefs.PrivacyMode,
          device.NotificationPrivacyMode,
          orgMinPrivacy,
        );
        await this.dispatchToWebPushDevice(
          device,
          webPushProviderName,
          commEngine,
          params,
          type,
          commContextUser,
          summary,
          inAppNotificationId,
          effectivePrivacy,
        );
      }
    }

    return summary;
  }

  /**
   * Loads the recipient user's `mj.notifications.deliveryPrefs.v1` JSON setting from
   * `MJ: User Settings`. Returns safe defaults when unset or unreadable.
   */
  private async loadUserDeliveryPreferences(
    userId: string,
    deliveryUser: UserInfo,
  ): Promise<UserNotificationDeliveryPreferences> {
    try {
      const rv = this.ProviderToUse ? RunView.FromMetadataProvider(this.ProviderToUse) : new RunView();
      const result = await rv.RunView<Pick<MJUserSettingEntity, 'Value'>>(
        {
          EntityName: 'MJ: User Settings',
          ExtraFilter: `UserID='${EscapeSQLString(userId)}' AND Setting='${EscapeSQLString(USER_NOTIFICATION_DELIVERY_PREFS_SETTING_KEY)}'`,
          Fields: ['Value'],
          ResultType: 'simple',
        },
        deliveryUser,
      );
      if (result.Success && result.Results && result.Results.length > 0) {
        return ParseUserNotificationDeliveryPreferences(result.Results[0].Value);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      LogError(`[NotificationEngine] Failed to load delivery preferences for user ${userId}: ${message}`);
    }
    return CreateDefaultUserNotificationDeliveryPreferences();
  }

  /**
   * Decision A5: defers `High` / `NeedsAction` mobile push for `GraceWindowSeconds` (default 60s)
   * while the user is actively focused on Desktop/Browser, delivering only if still unread after
   * the grace window elapses and the user has not subsequently paused or entered quiet hours.
   */
  private scheduleDeferredHighPriorityMobilePush(
    params: SendNotificationParams,
    type: MJUserNotificationTypeEntity,
    deliveryUser: UserInfo,
    deliveryPrefs: UserNotificationDeliveryPreferences,
    effectivePriority: MJUserNotificationEntity['Priority'],
    effectiveNeedsAction: boolean,
    inAppNotificationId?: string,
  ): void {
    const delayMs = deliveryPrefs.SmartActiveDeviceSuppression.GraceWindowSeconds * 1000;
    const trackingKey = inAppNotificationId
      ? inAppNotificationId.trim().toLowerCase()
      : `${params.userId ?? 'anon'}:${type.ID}:${Date.now()}`;

    const runDeferred = (): void => {
      this.pendingDeferredPushes.delete(trackingKey);
      void this.executeDeferredHighPriorityMobilePush(
        params,
        type,
        deliveryUser,
        effectivePriority,
        effectiveNeedsAction,
        inAppNotificationId,
      );
    };

    const schedule = NotificationEngine.DeferredPushScheduler ?? defaultUnrefScheduler;
    const cancel = schedule(delayMs, runDeferred);
    this.pendingDeferredPushes.set(trackingKey, cancel);
    LogStatus(
      `[NotificationEngine] Deferred ${effectivePriority} mobile push for user ${params.userId} (type '${type.Name}') by ${deliveryPrefs.SmartActiveDeviceSuppression.GraceWindowSeconds}s while Desktop/Browser is focused.`,
    );
  }

  private async executeDeferredHighPriorityMobilePush(
    params: SendNotificationParams,
    type: MJUserNotificationTypeEntity,
    deliveryUser: UserInfo,
    effectivePriority: MJUserNotificationEntity['Priority'],
    effectiveNeedsAction: boolean,
    inAppNotificationId?: string,
  ): Promise<void> {
    try {
      if (inAppNotificationId) {
        const stillUnread = await this.isInAppNotificationStillUnread(inAppNotificationId, deliveryUser);
        if (!stillUnread) {
          LogStatus(
            `[NotificationEngine] Skipping deferred mobile push for notification ${inAppNotificationId}: already read or completed during grace window.`,
          );
          return;
        }
      }
      const latestPrefs = params.userId
        ? await this.loadUserDeliveryPreferences(params.userId, deliveryUser)
        : CreateDefaultUserNotificationDeliveryPreferences();
      const quietEval = EvaluateQuietHoursAndPause(latestPrefs, effectivePriority, effectiveNeedsAction);
      if (quietEval.Suppressed) {
        LogStatus(
          `[NotificationEngine] Skipping deferred mobile push for user ${params.userId}: ${quietEval.Reason}.`,
        );
        return;
      }
      await this.DispatchPushNotifications(params, type, deliveryUser, inAppNotificationId, latestPrefs);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      LogError(`[NotificationEngine] Deferred mobile push delivery failed for type '${type.Name}': ${errorMessage}`);
    }
  }

  private async isInAppNotificationStillUnread(
    notificationId: string,
    deliveryUser: UserInfo,
  ): Promise<boolean> {
    const rv = this.ProviderToUse ? RunView.FromMetadataProvider(this.ProviderToUse) : new RunView();
    const result = await rv.RunView<Pick<MJUserNotificationEntity, 'Unread' | 'ActionCompletedAt'>>(
      {
        EntityName: 'MJ: User Notifications',
        ExtraFilter: `ID='${EscapeSQLString(notificationId)}'`,
        Fields: ['Unread', 'ActionCompletedAt'],
        ResultType: 'simple',
        BypassCache: true,
      },
      deliveryUser,
    );
    if (!result.Success || !result.Results || result.Results.length === 0) {
      return false;
    }
    const row = result.Results[0];
    return row.Unread === true && row.ActionCompletedAt == null;
  }

  /**
   * Loads all `MJ: User Push Devices` rows (active and inactive) strictly scoped to the recipient
   * user under `deliveryUser` so deactivated devices are not silently resurrected by the legacy
   * `MJ: User Settings` fallback.
   */
  private async loadUserPushDevices(userId: string, deliveryUser: UserInfo): Promise<MJUserPushDeviceEntity[]> {
    const rv = this.ProviderToUse ? RunView.FromMetadataProvider(this.ProviderToUse) : new RunView();
    const result = await rv.RunView<MJUserPushDeviceEntity>(
      {
        EntityName: 'MJ: User Push Devices',
        ExtraFilter: `UserID='${EscapeSQLString(userId)}'`,
        ResultType: 'entity_object',
      },
      deliveryUser,
    );
    if (!result.Success) {
      throw new Error(`Failed to load push devices for user ${userId}: ${result.ErrorMessage}`);
    }
    return (result.Results ?? []).filter((d) => UUIDsEqual(d.UserID, userId));
  }

  /**
   * Transitional fallback: reads legacy `mobile.pushDeviceToken` tokens from `MJ: User Settings`
   * when a user has not yet registered rows in `MJ: User Push Devices`.
   */
  private async loadLegacyPushTokens(userId: string, deliveryUser: UserInfo): Promise<string[]> {
    const rv = this.ProviderToUse ? RunView.FromMetadataProvider(this.ProviderToUse) : new RunView();
    const result = await rv.RunView<Pick<MJUserSettingEntity, 'Value'>>(
      {
        EntityName: 'MJ: User Settings',
        ExtraFilter: `UserID='${EscapeSQLString(userId)}' AND Setting='mobile.pushDeviceToken'`,
        Fields: ['Value'],
        ResultType: 'simple',
      },
      deliveryUser,
    );
    if (!result.Success || !result.Results || result.Results.length === 0) {
      return [];
    }
    return parseLegacyPushTokens(result.Results[0].Value);
  }

  /**
   * Schedules a throttled silent push (`_contentAvailable: true`) to the user's active mobile
   * devices so iOS/Android immediately updates the app icon badge and dismisses read/completed
   * notifications from the lock screen without flooding APNs/FCM during bulk mark-read actions.
   */
  public ScheduleSilentNotificationSync(
    userId: string,
    clearNotificationId: string,
    deliveryUser?: UserInfo,
    throttleMs: number = SILENT_NOTIFICATION_SYNC_THROTTLE_MS,
  ): void {
    const cleanUserId = userId?.trim();
    const cleanNotifId = clearNotificationId?.trim();
    if (!cleanUserId || !cleanNotifId) {
      return;
    }
    const resolvedUser =
      deliveryUser ??
      (typeof UserCache.Instance?.GetSystemUser === 'function'
        ? UserCache.Instance.GetSystemUser()
        : undefined);
    if (!resolvedUser) {
      return;
    }
    const key = cleanUserId.toLowerCase();
    const existing = this.silentSyncTimers.get(key);
    const clearNotificationIds = existing ? existing.clearNotificationIds : new Set<string>();
    if (existing) {
      clearTimeout(existing.timer);
    }
    if (clearNotificationIds.size >= MAX_SILENT_SYNC_CLEAR_IDS && !clearNotificationIds.has(cleanNotifId)) {
      const oldest = clearNotificationIds.values().next().value;
      if (oldest) {
        clearNotificationIds.delete(oldest);
      }
    }
    clearNotificationIds.add(cleanNotifId);

    const timer = setTimeout(() => {
      const current = this.silentSyncTimers.get(key);
      this.silentSyncTimers.delete(key);
      const idsToClear = current ? Array.from(current.clearNotificationIds) : [cleanNotifId];
      const userForDispatch = current?.deliveryUser ?? resolvedUser;
      void this.DispatchSilentNotificationSync(cleanUserId, idsToClear, userForDispatch).catch(
        (error: unknown) => {
          const msg = error instanceof Error ? error.message : String(error);
          LogError(
            `[NotificationEngine] Silent notification sync failed for user ${cleanUserId} ` +
              `(notifications: ${idsToClear.join(', ')}): ${msg}`,
          );
        },
      );
    }, Math.max(0, throttleMs));
    if (typeof timer.unref === 'function') {
      timer.unref();
    }
    this.silentSyncTimers.set(key, {
      timer,
      clearNotificationIds,
      latestNotificationId: cleanNotifId,
      deliveryUser: resolvedUser,
    });
  }

  /**
   * Immediately sends a silent background push (`_contentAvailable: true`, no title/body/sound)
   * carrying `{ type: 'mj:notification-sync', clearNotificationId, clearNotificationIds, unreadCount }`
   * and the authoritative `pushBadge` count to all active `Expo` devices for `userId`.
   *
   * Note: iOS treats `content-available: 1` background pushes as best-effort and may throttle
   * frequent wakes (Apple recommends ~2-3/hr; rapid bursts are coalesced via {@link ScheduleSilentNotificationSync}),
   * while still applying `aps.badge` natively. On Android, omitting `title`, `body`, and `sound`
   * delivers a headless FCM data-only message without showing an empty notification.
   */
  public async DispatchSilentNotificationSync(
    userId: string,
    clearNotificationIdOrIds: string | readonly string[],
    deliveryUser: UserInfo,
  ): Promise<PushDispatchResult> {
    const summary: PushDispatchResult = {
      Attempted: 0,
      Succeeded: 0,
      Deactivated: 0,
      LegacyFallbackAttempted: 0,
      Errors: [],
    };
    const cleanUserId = userId?.trim();
    if (!cleanUserId) {
      return summary;
    }
    const rawList = Array.isArray(clearNotificationIdOrIds)
      ? clearNotificationIdOrIds
      : [clearNotificationIdOrIds];
    const clearIds = Array.from(
      new Set(rawList.map((id) => (typeof id === 'string' ? id.trim() : '')).filter((id) => id.length > 0)),
    ).slice(-MAX_SILENT_SYNC_CLEAR_IDS);
    const latestClearId = clearIds.length > 0 ? clearIds[clearIds.length - 1] : '';

    const queryUser = this.resolveCommunicationContextUser(deliveryUser);
    const devices = await this.loadUserPushDevices(cleanUserId, queryUser);
    const activeExpoDevices = devices.filter(
      (d) => d.Provider === 'Expo' && d.IsActive && Boolean(d.DeviceToken?.trim()),
    );
    if (activeExpoDevices.length === 0) {
      return summary;
    }

    const unreadCount = await this.loadUnreadNotificationCount(cleanUserId, queryUser);
    const commEngine = CommunicationEngine.Instance;
    if (!commEngine.Loaded) {
      await commEngine.Config(false, queryUser);
    }
    const providerName = NotificationEngine.ResolvePushProvider().name;
    const hasProvider = commEngine.Providers.some((p) => p.Name === providerName);
    if (!hasProvider) {
      return summary;
    }

    for (const device of activeExpoDevices) {
      summary.Attempted += 1;
      const msg = new Message();
      msg.To = device.DeviceToken;
      msg.Subject = '';
      msg.Body = '';
      msg.ContextData = {
        pushContentAvailable: true,
        pushPriority: 'normal',
        ...(unreadCount !== undefined ? { pushBadge: unreadCount } : {}),
        pushData: {
          type: 'mj:notification-sync',
          ...(latestClearId ? { clearNotificationId: latestClearId } : {}),
          ...(clearIds.length > 0 ? { clearNotificationIds: clearIds } : {}),
          ...(unreadCount !== undefined ? { unreadCount } : {}),
        },
      };
      const sendResult = await commEngine.SendSingleMessage(
        providerName,
        'Push',
        msg,
        undefined,
        false,
        undefined,
        queryUser,
      );
      if (sendResult?.Success === true) {
        summary.Succeeded += 1;
        const ticketId = sendResult.ProviderMessageID?.trim();
        if (ticketId) {
          ExpoPushReceiptPoller.Instance.RecordTicket(ticketId, device.ID, device.UserID);
        }
      } else {
        const errorMessage = sendResult?.Error || 'Silent push sync failed';
        summary.Errors.push(`Device ${device.ID} (${device.Platform}): ${errorMessage}`);
        await this.recordPushDeviceFailure(device, errorMessage, summary);
      }
    }
    return summary;
  }

  /**
   * Computes the recipient's authoritative unread notification count via a lightweight
   * `count_only` query on `MJ: User Notifications` for iOS/Android app icon badge parity.
   */
  private async loadUnreadNotificationCount(
    userId: string,
    deliveryUser: UserInfo,
  ): Promise<number | undefined> {
    try {
      const rv = this.ProviderToUse ? RunView.FromMetadataProvider(this.ProviderToUse) : new RunView();
      const result = await rv.RunView(
        {
          EntityName: 'MJ: User Notifications',
          ExtraFilter: `UserID='${EscapeSQLString(userId)}' AND Unread=1`,
          ResultType: 'count_only',
        },
        deliveryUser,
      );
      if (result.Success && typeof result.TotalRowCount === 'number' && Number.isFinite(result.TotalRowCount)) {
        return Math.max(0, Math.floor(result.TotalRowCount));
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      LogError(`[NotificationEngine] Failed to count unread notifications for user ${userId}: ${message}`);
    }
    return undefined;
  }

  /** Dispatches a single push to a registered `MJ: User Push Devices` entity and updates its delivery state. */
  private async dispatchToPushDevice(
    device: MJUserPushDeviceEntity,
    providerName: string,
    commEngine: CommunicationEngine,
    params: SendNotificationParams,
    type: MJUserNotificationTypeEntity,
    commContextUser: UserInfo,
    summary: PushDispatchResult,
    inAppNotificationId?: string,
    privacyMode: NotificationPrivacyMode = 'Full',
    unreadCount?: number,
  ): Promise<void> {
    summary.Attempted += 1;
    const message = this.buildPushMessage(
      device.DeviceToken,
      params,
      type,
      inAppNotificationId,
      privacyMode,
      unreadCount,
    );
    const sendResult = await commEngine.SendSingleMessage(providerName, 'Push', message, undefined, false, undefined, commContextUser);

    if (sendResult?.Success === true) {
      summary.Succeeded += 1;
      const ticketId = sendResult.ProviderMessageID?.trim();
      if (ticketId) {
        ExpoPushReceiptPoller.Instance.RecordTicket(ticketId, device.ID, device.UserID);
      }
      await this.clearPushDeviceErrorIfPresent(device);
      return;
    }

    const errorMessage = sendResult?.Error || 'Push delivery failed with no provider error message';
    summary.Errors.push(`Device ${device.ID} (${device.Platform}): ${errorMessage}`);
    await this.recordPushDeviceFailure(device, errorMessage, summary);
  }

  /** Dispatches a single Web Push (VAPID) alert to a registered browser `MJ: User Push Devices` row. */
  private async dispatchToWebPushDevice(
    device: MJUserPushDeviceEntity,
    providerName: string,
    commEngine: CommunicationEngine,
    params: SendNotificationParams,
    type: MJUserNotificationTypeEntity,
    commContextUser: UserInfo,
    summary: PushDispatchResult,
    inAppNotificationId?: string,
    privacyMode: NotificationPrivacyMode = 'Full',
  ): Promise<void> {
    summary.Attempted += 1;
    const message = this.buildPushMessage(device.DeviceToken, params, type, inAppNotificationId, privacyMode);
    const existingCtx = (message.ContextData ?? {}) as Record<string, unknown>;
    const normalizedTag = inAppNotificationId
      ? `mj-notif:${inAppNotificationId.trim().toLowerCase()}`
      : undefined;
    const priority = normalizePriorityForSave(params.priority ?? type.DefaultPriority ?? 'Normal');
    message.ContextData = {
      ...existingCtx,
      webPushSubscription: device.SubscriptionData ?? null,
      ...(normalizedTag ? { webPushTag: normalizedTag } : {}),
      pushPriority: priority === 'High' ? 'high' : priority === 'Low' ? 'low' : 'normal',
    };

    const webPushCreds = NotificationEngine.WebPushCredentials
      ? { ...NotificationEngine.WebPushCredentials }
      : undefined;
    const sendResult = await commEngine.SendSingleMessage(
      providerName,
      'Push',
      message,
      undefined,
      false,
      webPushCreds,
      commContextUser,
    );

    if (sendResult?.Success === true) {
      summary.Succeeded += 1;
      await this.clearPushDeviceErrorIfPresent(device);
      return;
    }

    const errorMessage = sendResult?.Error || 'Web Push delivery failed with no provider error message';
    summary.Errors.push(`Device ${device.ID} (${device.Platform}): ${errorMessage}`);
    await this.recordPushDeviceFailure(device, errorMessage, summary);
  }

  /** Dispatches a push to a legacy `MJ: User Settings` token during migration transition. */
  private async dispatchToLegacyPushToken(
    token: string,
    providerName: string,
    commEngine: CommunicationEngine,
    params: SendNotificationParams,
    type: MJUserNotificationTypeEntity,
    commContextUser: UserInfo,
    summary: PushDispatchResult,
    inAppNotificationId?: string,
    privacyMode: NotificationPrivacyMode = 'Full',
    unreadCount?: number,
  ): Promise<void> {
    summary.Attempted += 1;
    summary.LegacyFallbackAttempted += 1;
    const message = this.buildPushMessage(token, params, type, inAppNotificationId, privacyMode, unreadCount);
    const sendResult = await commEngine.SendSingleMessage(providerName, 'Push', message, undefined, false, undefined, commContextUser);

    if (sendResult?.Success === true) {
      summary.Succeeded += 1;
      return;
    }
    const errorMessage = sendResult?.Error || 'Legacy push token delivery failed';
    summary.Errors.push(`Legacy token delivery failed: ${errorMessage}`);
    LogError(`[NotificationEngine] Legacy push token delivery failed for user ${params.userId}: ${errorMessage}`);
  }

  /** Clears stale `LastError` on a device after a successful push without writing unnecessarily on clean devices. */
  private async clearPushDeviceErrorIfPresent(device: MJUserPushDeviceEntity): Promise<void> {
    if (device.LastError == null && device.LastErrorAt == null) {
      return;
    }
    device.LastError = null;
    device.LastErrorAt = null;
    const saved = await device.Save();
    if (!saved) {
      LogError(`[NotificationEngine] Failed to clear LastError on push device ${device.ID}: ${device.LatestResult?.CompleteMessage ?? 'unknown error'}`);
    }
  }

  /** Records a push delivery failure on the device and deactivates it when the receipt reports `DeviceNotRegistered`. */
  private async recordPushDeviceFailure(
    device: MJUserPushDeviceEntity,
    errorMessage: string,
    summary: PushDispatchResult,
  ): Promise<void> {
    const isUnregistered = isDeviceNotRegisteredError(errorMessage);
    device.LastError = errorMessage;
    device.LastErrorAt = new Date();
    if (isUnregistered) {
      device.IsActive = false;
      summary.Deactivated += 1;
      LogStatus(`[NotificationEngine] Deactivating push device ${device.ID} (${device.Platform}) after DeviceNotRegistered receipt.`);
    }
    const saved = await device.Save();
    if (!saved) {
      LogError(`[NotificationEngine] Failed to persist failure state on push device ${device.ID}: ${device.LatestResult?.CompleteMessage ?? 'unknown error'}`);
    }
  }

  /** Builds a privacy-projected `Message` with priority/channel/interruptionLevel/badge & deep-link `pushData`. */
  private buildPushMessage(
    deviceToken: string,
    params: SendNotificationParams,
    type: MJUserNotificationTypeEntity,
    inAppNotificationId?: string,
    privacyMode: NotificationPrivacyMode = 'Full',
    unreadCount?: number,
  ): Message {
    const projected = ProjectNotificationForPrivacyMode(params.title, params.message, privacyMode);
    const effectivePriority = normalizePriorityForSave(params.priority ?? type.DefaultPriority ?? 'Normal');
    const effectiveNeedsAction = params.needsAction ?? type.DefaultNeedsAction ?? false;
    const priorityOpts = MapNotificationPriorityToPushOptions(effectivePriority, effectiveNeedsAction);

    const message = new Message();
    message.To = deviceToken;
    message.Subject = projected.Title;
    message.Body = projected.Body;
    const pushData: Record<string, unknown> = {
      notificationTypeId: type.ID,
    };
    if (privacyMode !== 'Generic') {
      pushData.notificationType = type.Name;
      pushData.priority = effectivePriority;
      pushData.needsAction = effectiveNeedsAction;
    }
    if (inAppNotificationId) {
      pushData.notificationId = inAppNotificationId;
      pushData.tag = `mj-notif:${inAppNotificationId.trim().toLowerCase()}`;
    }
    const inboxUrl = BuildNotificationInboxUrl(inAppNotificationId);
    if (inboxUrl) {
      pushData.inboxUrl = inboxUrl;
    }
    if (privacyMode === 'Full') {
      if (params.resourceEntityName) {
        pushData.resourceEntityName = params.resourceEntityName;
      }
      if (params.resourceTypeId) {
        pushData.resourceTypeId = params.resourceTypeId;
      }
      if (params.resourceRecordId) {
        pushData.resourceRecordId = params.resourceRecordId;
      }
      if (params.resourceConfiguration) {
        pushData.resourceConfiguration = params.resourceConfiguration;
      }
    }

    message.ContextData = {
      pushData,
      pushPriority: priorityOpts.Priority,
      pushChannelId: priorityOpts.ChannelId,
      pushInterruptionLevel: priorityOpts.InterruptionLevel,
      ...(priorityOpts.Sound ? { pushSound: priorityOpts.Sound } : {}),
      ...(unreadCount !== undefined ? { pushBadge: unreadCount } : {}),
    };
    return message;
  }

  /** Starts `desktopOS` notification dispatch across registered dispatchers without blocking. */
  private startDesktopOS(
    params: SendNotificationParams,
    type: MJUserNotificationTypeEntity,
    deliveryUser: UserInfo,
    inAppNotificationId?: string,
    meta?: {
      EffectivePriority: MJUserNotificationEntity['Priority'];
      NeedsAction: boolean;
      PrivacyMode: NotificationPrivacyMode;
      ProjectedTitle: string;
      ProjectedBody: string;
      DesktopActive: boolean;
    },
  ): boolean {
    if (this.desktopOSDispatchers.size === 0 || !params.userId) {
      LogStatus(`[NotificationEngine] No desktopOS dispatcher is registered for notification type '${type.Name}'`);
      return false;
    }
    const payload = this.buildDesktopOSNotification(params, type, inAppNotificationId, meta);
    const userId = params.userId;
    Promise.all(
      this.DesktopOSDispatchers.map((dispatcher) => this.dispatchWithDesktopOS(dispatcher, userId, payload, deliveryUser)),
    ).catch((error) => {
      const errorMessage = error instanceof Error ? error.message : String(error);
      LogError(`[NotificationEngine] desktopOS dispatch failed for type '${type.Name}': ${errorMessage}`);
    });
    return true;
  }

  private buildDesktopOSNotification(
    params: SendNotificationParams,
    type: MJUserNotificationTypeEntity,
    inAppNotificationId?: string,
    meta?: {
      EffectivePriority: MJUserNotificationEntity['Priority'];
      NeedsAction: boolean;
      PrivacyMode: NotificationPrivacyMode;
      ProjectedTitle: string;
      ProjectedBody: string;
      DesktopActive: boolean;
    },
  ): DesktopOSNotification {
    const privacyMode = meta?.PrivacyMode ?? NotificationEngine.ResolveMinPrivacyMode();
    const projected = meta
      ? { Title: meta.ProjectedTitle, Body: meta.ProjectedBody, PrivacyMode: meta.PrivacyMode }
      : ProjectNotificationForPrivacyMode(params.title, params.message, privacyMode);
    const inboxUrl = inAppNotificationId
      ? BuildNotificationInboxUrl(inAppNotificationId) ?? `/app/inbox?notification=${encodeURIComponent(inAppNotificationId)}`
      : undefined;
    const normalizedTag = inAppNotificationId
      ? `mj-notif:${inAppNotificationId.trim().toLowerCase()}`
      : `${type.Name}:${params.resourceRecordId ?? params.userId ?? 'global'}`;

    return {
      Title: projected.Title,
      Message: projected.Body,
      TypeName: type.Name,
      NotificationTypeID: type.ID,
      InAppNotificationID: inAppNotificationId,
      InboxUrl: inboxUrl,
      Tag: normalizedTag,
      Priority: meta?.EffectivePriority ?? normalizePriorityForSave(params.priority ?? type.DefaultPriority ?? 'Normal'),
      NeedsAction: meta?.NeedsAction ?? params.needsAction ?? type.DefaultNeedsAction ?? false,
      PrivacyMode: projected.PrivacyMode,
      DesktopActive: meta?.DesktopActive ?? false,
      ResourceEntityName: privacyMode === 'Generic' ? undefined : params.resourceEntityName,
      ResourceTypeID: privacyMode === 'Generic' ? undefined : params.resourceTypeId,
      ResourceRecordID: privacyMode === 'Generic' ? undefined : params.resourceRecordId,
      ResourceConfiguration: privacyMode === 'Generic' ? undefined : params.resourceConfiguration,
    };
  }

  private async dispatchWithDesktopOS(
    dispatcher: NotificationDesktopOSDispatcher,
    userId: string,
    notification: DesktopOSNotification,
    deliveryUser: UserInfo,
  ): Promise<void> {
    try {
      const accepted = await dispatcher.Dispatch(userId, notification, deliveryUser);
      if (!accepted) {
        LogStatus(`[NotificationEngine] desktopOS dispatcher '${dispatcher.Name}' did not dispatch '${notification.TypeName}' for user ${userId}`);
      }
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      LogError(`[NotificationEngine] desktopOS dispatcher '${dispatcher.Name}' failed for '${notification.TypeName}': ${errorMessage}`);
    }
  }

  /**
   * The provider name when Communication Engine knows it; otherwise an error naming the setting to fix, so a typo in
   * the configuration reads as one instead of a generic "provider not found".
   */
  private requireConfiguredProvider(commEngine: CommunicationEngine, choice: { name: string; setting: string }): string {
    const known = commEngine.Providers.some((p) => p.Name.trim().toLowerCase() === choice.name.trim().toLowerCase());
    if (!known) {
      throw new Error(`Notification provider '${choice.name}' (from ${choice.setting}) is not a configured Communication Provider.`);
    }
    return choice.name;
  }
}

/**
 * Picks a notification provider name: the host setting, then the environment variable, then the default, reporting
 * which one won.
 */
export function ResolveProviderSetting(
  hostValue: string | undefined,
  hostSetting: string,
  envVar: string,
  fallback: string,
): { name: string; setting: string } {
  if (hostValue && hostValue.trim()) return { name: hostValue.trim(), setting: `mj.config.cjs ${hostSetting}` };
  const env = process.env[envVar];
  if (env && env.trim()) return { name: env.trim(), setting: envVar };
  return { name: fallback, setting: `the default (set ${envVar} or ${hostSetting} to change it)` };
}

/**
 * Renders an optional `MJ: User Notification Types.EmailTemplateID` HTML template with sample data
 * for admin email preview. Returns `null` when no template is configured or rendering fails.
 */
export async function RenderNotificationTemplatePreviewHtml(
  type: MJUserNotificationTypeEntity | null | undefined,
  sampleData: Record<string, unknown>,
  contextUser: UserInfo,
  provider?: IMetadataProvider,
): Promise<{ Html: string | null; Warning: string | null }> {
  if (!type?.EmailTemplateID) {
    return { Html: null, Warning: null };
  }
  try {
    const templateEngine = TemplateEngineServer.Instance;
    if (!templateEngine.Loaded) {
      await templateEngine.Config(false, contextUser, provider);
    }
    const tpl = templateEngine.Templates.find((t) => UUIDsEqual(t.ID, type.EmailTemplateID!));
    const htmlContent = tpl && typeof tpl.GetHighestPriorityContent === 'function'
      ? tpl.GetHighestPriorityContent('HTML')
      : null;
    if (tpl && htmlContent) {
      const rendered = await templateEngine.RenderTemplate(tpl, htmlContent, sampleData);
      if (rendered.Success && rendered.Output) {
        return { Html: rendered.Output, Warning: null };
      }
    }
    return { Html: null, Warning: null };
  } catch (err) {
    return {
      Html: null,
      Warning: `Template preview fell back to default body: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/** Normalizes semantic notification priority casing for PostgreSQL case-sensitive CHECK parity. */
function normalizePriorityForSave(raw: string | null | undefined): MJUserNotificationEntity['Priority'] {
  if (!raw) return 'Normal';
  const lower = raw.trim().toLowerCase();
  if (lower === 'high') return 'High';
  if (lower === 'low') return 'Low';
  return 'Normal';
}

function defaultUnrefScheduler(delayMs: number, callback: () => void): () => void {
  const timer = setTimeout(callback, delayMs);
  if (typeof timer.unref === 'function') {
    timer.unref();
  }
  return () => clearTimeout(timer);
}

/** True when a push provider error indicates the recipient device token or Web Push subscription is no longer registered. */
function isDeviceNotRegisteredError(errorMessage: string | null | undefined): boolean {
  if (!errorMessage) {
    return false;
  }
  const lower = errorMessage.toLowerCase();
  return lower.includes('devicenotregistered') || lower.includes('webpushsubscriptionexpired');
}

/**
 * Tolerantly parses legacy `mobile.pushDeviceToken` JSON stored in `MJ: User Settings`.
 * Supports both the original single-object `{ token, platform, updatedAt }` shape and
 * the multi-device `{ [installationId]: { token, platform, updatedAt } }` map shape.
 */
function parseLegacyPushTokens(raw: string | null | undefined): string[] {
  if (!raw || !raw.trim()) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return [];
    }
    const obj = parsed as Record<string, unknown>;
    if (typeof obj.token === 'string' && obj.token.trim()) {
      return [obj.token.trim()];
    }
    const tokens = new Set<string>();
    for (const entry of Object.values(obj)) {
      if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
        const token = (entry as Record<string, unknown>).token;
        if (typeof token === 'string' && token.trim()) {
          tokens.add(token.trim());
        }
      }
    }
    return [...tokens];
  } catch {
    return [];
  }
}
