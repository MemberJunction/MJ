import { BaseEngine, IMetadataProvider, Metadata, RunView, UserInfo, LogError, LogStatus, RegisterForStartup } from '@memberjunction/core';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import { MJUserNotificationEntity, MJUserNotificationTypeEntity, MJUserNotificationPreferenceEntity, UserInfoEngine } from '@memberjunction/core-entities';
import { TemplateEngineServer } from '@memberjunction/templates';
import { CommunicationEngine } from '@memberjunction/communication-engine';
import { Message } from '@memberjunction/communication-types';
import { UserCache } from '@memberjunction/sqlserver-dataprovider';
import { SendNotificationParams, NotificationResult, DeliveryChannels } from './types';

/*
 * Unified notification engine that handles in-app, email, and SMS delivery
 * based on notification types and user preferences.
 *
 * This engine relies on UserInfoEngine for notification types and preferences.
 * UserInfoEngine loads and caches all notification metadata via BaseEngine.
 */
export class NotificationEngine extends BaseEngine<NotificationEngine> {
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
    // Ensure UserInfoEngine is configured (it loads notification types)
    await UserInfoEngine.Instance.Config(forceRefresh, contextUser, provider);

    // BaseEngine Load with empty configs - we don't load our own data
    await this.Load([], provider ?? Metadata.Provider, forceRefresh, contextUser);
  }

  /**
   * Get a notification type by name (case-insensitive) or ID.
   * Uses UserInfoEngine's cached notification types.
   *
   * @param nameOrId - The notification type name or UUID
   * @returns The notification type entity or null if not found
   */
  private async getNotificationType(
    nameOrId: string,
    contextUser?: UserInfo,
    provider?: IMetadataProvider
  ): Promise<MJUserNotificationTypeEntity | null> {
    const useSingletonCache = !provider || !UserInfoEngine.Instance.Loaded || UserInfoEngine.Instance.ProviderToUse === provider;
    if (useSingletonCache) {
      const types = UserInfoEngine.Instance.NotificationTypes;
      const byId = types.find(t => UUIDsEqual(t.ID, nameOrId));
      if (byId) return byId;
      const lowerName = nameOrId.toLowerCase();
      const byName = types.find(t => t.Name.toLowerCase() === lowerName) || null;
      if (byName || !provider || UserInfoEngine.Instance.Loaded) return byName;
    }
    if (!provider || typeof (provider as { RunView?: unknown }).RunView !== 'function') {
      return null;
    }
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<MJUserNotificationTypeEntity>({
      EntityName: 'MJ: User Notification Types',
      ResultType: 'entity_object',
    }, contextUser);
    if (!res.Success || !res.Results) return null;
    const byId = res.Results.find(t => UUIDsEqual(t.ID, nameOrId));
    if (byId) return byId;
    const lowerName = nameOrId.toLowerCase();
    return res.Results.find(t => t.Name.toLowerCase() === lowerName) || null;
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
  public async SendNotification(params: SendNotificationParams, contextUser: UserInfo, provider?: IMetadataProvider): Promise<NotificationResult> {
    this.TryThrowIfNotLoaded();

    const result: NotificationResult = {
      success: true,
      deliveryChannels: { inApp: false, email: false, sms: false },
      errors: [],
    };

    try {
      // Look up notification type for the effective provider
      const type = await this.getNotificationType(params.typeNameOrId, contextUser, provider);
      if (!type) {
        throw new Error(`Notification type not found: ${params.typeNameOrId}`);
      }

      // Look up user preference for the effective provider
      const prefs = await this.getUserPreferences(params.userId, type.ID, contextUser, provider);

      // Determine delivery channels
      const channels = this.resolveDeliveryChannels(params, prefs, type);
      result.deliveryChannels = channels;

      // Early return if user has opted out (all channels disabled)
      if (!channels.inApp && !channels.email && !channels.sms) {
        LogStatus(`User has opted out or all channels disabled for notification type: ${type.Name}`);
        return result;
      }

      // 5. Create in-app notification if enabled (awaited - fast DB insert)
      if (channels.inApp) {
        result.inAppNotificationId = await this.createInAppNotification(params, type, contextUser, provider);
      }

      // 6. Send email if enabled - fire and forget (don't block)
      if (channels.email) {
        result.emailSent = true; // Optimistically set - actual send is async
        this.sendEmail(params, type, contextUser, provider).catch((error) => {
          const errorMessage = error instanceof Error ? error.message : String(error);
          LogError(`Email delivery failed for notification type ${type.Name}: ${errorMessage}`);
        });
      }

      // 7. Send SMS if enabled - fire and forget (don't block)
      if (channels.sms) {
        result.smsSent = true; // Optimistically set - actual send is async
        this.sendSMS(params, type, contextUser, provider).catch((error) => {
          const errorMessage = error instanceof Error ? error.message : String(error);
          LogError(`SMS delivery failed for notification type ${type.Name}: ${errorMessage}`);
        });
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
  ): DeliveryChannels {
    // If forceDeliveryChannels is specified, use it directly
    if (params.forceDeliveryChannels) {
      return params.forceDeliveryChannels;
    }

    // Check if user has opted out entirely (master switch)
    if (prefs && !prefs.Enabled) {
      return { inApp: false, email: false, sms: false };
    }

    // Determine each channel: user pref (if allowed and set) > type default
    const allowUserPref = type.AllowUserPreference !== false;

    // Resolve InApp channel
    const inApp = (allowUserPref && prefs?.InAppEnabled != null)
      ? prefs.InAppEnabled
      : (type.DefaultInApp ?? false);

    // Resolve Email channel
    const email = (allowUserPref && prefs?.EmailEnabled != null)
      ? prefs.EmailEnabled
      : (type.DefaultEmail ?? false);

    // Resolve SMS channel
    const sms = (allowUserPref && prefs?.SMSEnabled != null)
      ? prefs.SMSEnabled
      : (type.DefaultSMS ?? false);

    return { inApp, email, sms };
  }

  /**
   * Get user preferences for a notification type from UserInfoEngine's cache.
   * Preferences are still cached in UserInfoEngine (user-specific data).
   */
  private async getUserPreferences(
    userId: string,
    typeId: string,
    contextUser?: UserInfo,
    provider?: IMetadataProvider
  ): Promise<MJUserNotificationPreferenceEntity | null> {
    const useSingletonCache = !provider || !UserInfoEngine.Instance.Loaded || UserInfoEngine.Instance.ProviderToUse === provider;
    if (useSingletonCache) {
      const pref = UserInfoEngine.Instance.GetUserPreferenceForType(userId, typeId);
      if (pref || !provider || UserInfoEngine.Instance.Loaded) {
        return pref ?? null;
      }
    }
    if (!provider || typeof (provider as { RunView?: unknown }).RunView !== 'function') {
      return null;
    }
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<MJUserNotificationPreferenceEntity>({
      EntityName: 'MJ: User Notification Preferences',
      ExtraFilter: `UserID='${EscapeSQLString(userId)}' AND NotificationTypeID='${EscapeSQLString(typeId)}'`,
      ResultType: 'entity_object',
      MaxRows: 1,
    }, contextUser);
    if (!res.Success) {
      throw new Error(`Failed to load notification preferences: ${res.ErrorMessage ?? 'unknown error'}`);
    }
    return res.Results.length > 0 ? res.Results[0] : null;
  }

  private async resolveRecipientUser(
    userId: string,
    contextUser: UserInfo,
    provider?: IMetadataProvider
  ): Promise<{ ID: string; Email?: string | null; Phone?: string | null } | undefined> {
    const useSingletonCache = !provider || !this.Loaded || this.ProviderToUse === provider;
    if (useSingletonCache) {
      const cached = UserCache.Instance.Users.find((u) => UUIDsEqual(u.ID, userId)) as (UserInfo & { Phone?: string | null }) | undefined;
      if (cached || !provider || this.Loaded) {
        return cached;
      }
    }
    if (!provider || typeof (provider as { RunView?: unknown }).RunView !== 'function') {
      return undefined;
    }
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<{ ID: string; Email?: string | null; Phone?: string | null }>({
      EntityName: 'MJ: Users',
      ExtraFilter: `ID='${EscapeSQLString(userId)}'`,
      ResultType: 'simple',
      MaxRows: 1,
    }, contextUser);
    return res.Success && res.Results.length > 0 ? res.Results[0] : undefined;
  }

  /**
   * Create in-app notification record
   */
  private async createInAppNotification(
    params: SendNotificationParams,
    type: MJUserNotificationTypeEntity,
    contextUser: UserInfo,
    provider?: IMetadataProvider
  ): Promise<string> {
    const md = provider ?? this.ProviderToUse;
    const notification = await md.GetEntityObject<MJUserNotificationEntity>('MJ: User Notifications', contextUser);

    notification.UserID = params.userId;
    notification.NotificationTypeID = type.ID;
    notification.Title = params.title;
    notification.Message = params.message;
    notification.Unread = true;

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
   * Send email notification using template
   */
  private async sendEmail(
    params: SendNotificationParams,
    type: MJUserNotificationTypeEntity,
    contextUser: UserInfo,
    provider?: IMetadataProvider
  ): Promise<boolean> {
    // Access EmailTemplateID
    const emailTemplateId = type.EmailTemplateID;

    if (!emailTemplateId) {
      LogStatus(`No email template configured for notification type: ${type.Name}`);
      return false;
    }

    // Load and configure template engine (loads all template metadata)
    const templateEngine = TemplateEngineServer.Instance;
    await templateEngine.Config(false, contextUser, provider);

    // Resolve the email template for the effective provider
    const templateEntity = await templateEngine.ResolveTemplate({ ID: emailTemplateId }, contextUser, provider);
    if (!templateEntity) {
      throw new Error(`Email template not found: ${emailTemplateId}`);
    }

    // Resolve recipient user for the effective provider
    const user = await this.resolveRecipientUser(params.userId, contextUser, provider);
    if (!user) {
      throw new Error('User not found for email delivery');
    }

    if (!user.Email) {
      throw new Error('User has no email address configured');
    }

    // Configure and send via CommunicationEngine
    const commEngine = CommunicationEngine.Instance;
    await commEngine.Config(false, contextUser, provider);
    const message = new Message();
    message.From = process.env.NOTIFICATION_FROM_EMAIL || 'notifications@memberjunction.com';
    message.To = user.Email;
    message.HTMLBodyTemplate = templateEntity;
    message.ContextData = params.templateData || {};
    message.Subject = params.title;

    const fromAddress = message.From;
    LogStatus(
      `[NotificationEngine] Dispatching email for '${type.Name}' to ${user.Email} from ${fromAddress} ` +
      `(template=${templateEntity.Name ?? emailTemplateId})`
    );

    const sendResult = await commEngine.SendSingleMessage('SendGrid', 'Email', message, undefined, false, undefined, contextUser, provider);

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
    contextUser: UserInfo,
    provider?: IMetadataProvider
  ): Promise<boolean> {
    // Access SMSTemplateID
    const smsTemplateId = type.SMSTemplateID;

    if (!smsTemplateId) {
      LogStatus(`No SMS template configured for notification type: ${type.Name}`);
      return false;
    }

    // Load and configure template engine (loads all template metadata)
    const templateEngine = TemplateEngineServer.Instance;
    await templateEngine.Config(false, contextUser, provider);

    // Resolve the SMS template for the effective provider
    const templateEntity = await templateEngine.ResolveTemplate({ ID: smsTemplateId }, contextUser, provider);
    if (!templateEntity) {
      throw new Error(`SMS template not found: ${smsTemplateId}`);
    }

    // Resolve recipient user for the effective provider
    const user = await this.resolveRecipientUser(params.userId, contextUser, provider);
    if (!user) {
      throw new Error('User not found for SMS delivery');
    }

    const userWithPhone = user;
    if (!userWithPhone.Phone) {
      throw new Error('User has no phone number configured');
    }

    // Send via CommunicationEngine - let it handle template rendering
    const commEngine = CommunicationEngine.Instance;
    await commEngine.Config(false, contextUser, provider);
    const message = new Message();
    message.To = userWithPhone.Phone;
    message.BodyTemplate = templateEntity;
    message.ContextData = params.templateData || {};

    const sendResult = await commEngine.SendSingleMessage('Twilio', 'Standard SMS', message, undefined, false, undefined, contextUser, provider);

    const success = sendResult?.Success === true;

    if (success) {
      LogStatus(`SMS sent successfully to ${userWithPhone.Phone} for notification type: ${type.Name}`);
    }

    return success;
  }
}
