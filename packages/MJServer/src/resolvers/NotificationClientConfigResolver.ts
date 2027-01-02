import { GraphQLError } from 'graphql';
import { Arg, Ctx, Field, InputType, Int, Mutation, ObjectType, Query, Resolver } from 'type-graphql';
import { type IMetadataProvider, UserInfo } from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import {
  NotificationEngine,
  NotificationPresenceTracker,
  type ClientPresenceKind,
  type NotificationPrivacyMode,
} from '@memberjunction/notifications';
import { UUIDsEqual } from '@memberjunction/global';
import { AppContext } from '../types.js';
import { ResolverBase } from '../generic/ResolverBase.js';
import { GetReadOnlyProvider, GetReadWriteProvider } from '../util.js';
import {
  CollectNotificationAdminChannelsStatus,
  IsNotificationChannelAdmin,
} from './notificationAdminChannelsStatus.js';

const ALLOWED_CLIENT_KINDS = new Set<ClientPresenceKind>(['desktop', 'browser', 'mobile']);
const ALLOWED_TEST_CHANNELS = new Set(['inApp', 'email', 'messaging', 'push', 'sms']);
const MAX_TEST_TITLE_LENGTH = 200; // Caps admin test notification title to standard header length
const MAX_TEST_MESSAGE_LENGTH = 2_000; // Caps admin test notification body to stay well under email/push payload bounds

/**
 * Public client-safe notification configuration returned by `GetNotificationClientConfig`.
 * Never includes private VAPID keys or provider secrets.
 */
@ObjectType()
export class NotificationClientConfigResult {
  @Field(() => Boolean)
  WebPushEnabled: boolean;

  @Field(() => String, { nullable: true })
  VapidPublicKey: string | null;

  @Field(() => String)
  MinPrivacyMode: NotificationPrivacyMode;
}

@ObjectType()
export class ReportNotificationClientPresenceResult {
  @Field(() => Boolean)
  Success: boolean;

  @Field(() => String, { nullable: true })
  ErrorMessage?: string;
}

@ObjectType()
export class NotificationEmailProviderDiagnostic {
  @Field(() => String)
  Name: string;

  @Field(() => String)
  Status: string;

  @Field(() => Boolean)
  SupportsSending: boolean;

  @Field(() => Boolean)
  CredentialConfigured: boolean;

  @Field(() => Boolean)
  IsSelected: boolean;
}

@ObjectType()
export class NotificationEmailChannelStatus {
  @Field(() => String)
  Status: string;

  @Field(() => String)
  ConfiguredProviderName: string;

  @Field(() => String)
  ConfiguredProviderSource: string;

  @Field(() => String, { nullable: true })
  ConfiguredSenderID: string | null;

  @Field(() => String)
  FromEmail: string;

  @Field(() => Boolean)
  AllowFallbackWithoutTemplate: boolean;

  @Field(() => Boolean)
  AgentInboxRoutingRegistered: boolean;

  @Field(() => Int)
  ActiveAgentInboxAccountCount: number;

  @Field(() => [NotificationEmailProviderDiagnostic])
  Providers: NotificationEmailProviderDiagnostic[];

  @Field(() => String)
  Summary: string;

  @Field(() => [String])
  Warnings: string[];
}

@ObjectType()
export class NotificationChatChannelStatus {
  @Field(() => String)
  Platform: string;

  @Field(() => String)
  Status: string;

  @Field(() => Boolean)
  AdapterRegistered: boolean;

  @Field(() => Int)
  ActiveAppCount: number;

  @Field(() => Int)
  WebhookConfiguredCount: number;

  @Field(() => Int)
  ReachableUserCount: number;

  @Field(() => Int)
  ScopedTargetCount: number;

  @Field(() => String)
  Summary: string;

  @Field(() => [String])
  Warnings: string[];
}

@ObjectType()
export class NotificationWebPushChannelStatus {
  @Field(() => String)
  Status: string;

  @Field(() => Boolean)
  VapidConfigured: boolean;

  @Field(() => String, { nullable: true })
  VapidPublicKey: string | null;

  @Field(() => String)
  ProviderName: string;

  @Field(() => Boolean)
  ProviderActive: boolean;

  @Field(() => Int)
  ActiveDeviceCount: number;

  @Field(() => String)
  Summary: string;

  @Field(() => [String])
  Warnings: string[];
}

@ObjectType()
export class NotificationMobilePushChannelStatus {
  @Field(() => String)
  Status: string;

  @Field(() => String)
  ProviderName: string;

  @Field(() => Boolean)
  ProviderActive: boolean;

  @Field(() => Boolean)
  ExpoAccessTokenConfigured: boolean;

  @Field(() => Int)
  ActiveDeviceCount: number;

  @Field(() => Int)
  IOSDeviceCount: number;

  @Field(() => Int)
  AndroidDeviceCount: number;

  @Field(() => String)
  Summary: string;

  @Field(() => [String])
  Warnings: string[];
}

@ObjectType()
export class NotificationSMSChannelStatus {
  @Field(() => String)
  Status: string;

  @Field(() => [String])
  ConfiguredProviders: string[];

  @Field(() => String)
  ConfiguredSource: string;

  @Field(() => String)
  MessageTypeName: string;

  @Field(() => [String])
  ActiveProviders: string[];

  @Field(() => Boolean)
  TwilioConfigured: boolean;

  @Field(() => String)
  Summary: string;

  @Field(() => [String])
  Warnings: string[];
}

@ObjectType()
export class NotificationAdminChannelsStatusResult {
  @Field(() => String, { nullable: true })
  AppBaseUrl: string | null;

  @Field(() => Boolean)
  AppBaseUrlConfigured: boolean;

  @Field(() => String, { nullable: true })
  AppBaseUrlWarning: string | null;

  @Field(() => String)
  MinPrivacyMode: string;

  @Field(() => Int)
  TotalActiveUsers: number;

  @Field(() => NotificationEmailChannelStatus)
  Email: NotificationEmailChannelStatus;

  @Field(() => NotificationChatChannelStatus)
  Teams: NotificationChatChannelStatus;

  @Field(() => NotificationChatChannelStatus)
  Slack: NotificationChatChannelStatus;

  @Field(() => NotificationWebPushChannelStatus)
  WebPush: NotificationWebPushChannelStatus;

  @Field(() => NotificationMobilePushChannelStatus)
  MobilePush: NotificationMobilePushChannelStatus;

  @Field(() => NotificationSMSChannelStatus)
  SMS: NotificationSMSChannelStatus;
}

@InputType()
export class NotificationChannelTestSendInput {
  @Field(() => String)
  NotificationTypeIDOrName: string;

  @Field(() => [String])
  Channels: string[];

  @Field(() => String, { nullable: true })
  AgentInboxAccountID?: string | null;

  @Field(() => String, { nullable: true })
  BrandKitID?: string | null;

  @Field(() => String, { nullable: true })
  SampleTitle?: string | null;

  @Field(() => String, { nullable: true })
  SampleMessage?: string | null;
}

@ObjectType()
export class NotificationChannelTestSendResult {
  @Field(() => Boolean)
  Success: boolean;

  @Field(() => String, { nullable: true })
  InAppNotificationID: string | null;

  @Field(() => Boolean)
  EmailSent: boolean;

  @Field(() => Boolean)
  MessagingSent: boolean;

  @Field(() => Boolean)
  PushSent: boolean;

  @Field(() => Int)
  PushAttempted: number;

  @Field(() => Int)
  PushSucceeded: number;

  @Field(() => Boolean)
  SMSSent: boolean;

  @Field(() => [String])
  Errors: string[];
}

@Resolver()
export class NotificationClientConfigResolver extends ResolverBase {
  /**
   * Returns client-safe notification bootstrap config (whether closed-tab Browser Web Push
   * is enabled, the VAPID public key for `PushManager.subscribe`, and the org-wide minimum
   * lock-screen privacy floor). Requires an authenticated caller.
   */
  @Query(() => NotificationClientConfigResult)
  async GetNotificationClientConfig(@Ctx() ctx: AppContext): Promise<NotificationClientConfigResult> {
    requireAuthenticatedCaller(ctx);
    const webPush = NotificationEngine.ResolveWebPushClientConfig();
    return {
      WebPushEnabled: webPush.WebPushEnabled,
      VapidPublicKey: webPush.VapidPublicKey,
      MinPrivacyMode: NotificationEngine.ResolveMinPrivacyMode(),
    };
  }

  /**
   * Admin-only live configuration and readiness status across all outbound notification channels
   * (Email, Teams, Slack, Browser Web Push VAPID, Mobile Push Expo APNs/FCM, and SMS).
   * Never exposes credentials, API keys, or VAPID private keys.
   */
  @Query(() => NotificationAdminChannelsStatusResult)
  async GetNotificationAdminChannelsStatus(@Ctx() ctx: AppContext): Promise<NotificationAdminChannelsStatusResult> {
    const caller = requireAuthenticatedCaller(ctx);
    const provider = resolveProviderFromContext(ctx, false);
    if (!IsNotificationChannelAdmin(caller, provider)) {
      throw new GraphQLError('Administrator or Owner permission is required to view notification channel configuration.', {
        extensions: { code: 'FORBIDDEN' },
      });
    }
    return CollectNotificationAdminChannelsStatus(provider, caller);
  }

  /**
   * Admin-only one-click live test notification dispatch across In-App, Email, Teams/Slack,
   * Push (Browser Web Push + Mobile Expo Push), and SMS.
   *
   * SECURITY: Strictly targets the authenticated admin's own `caller.ID` derived from `ctx` —
   * never accepts an arbitrary target user ID from client input.
   */
  @Mutation(() => NotificationChannelTestSendResult)
  async SendNotificationChannelTest(
    @Ctx() ctx: AppContext,
    @Arg('Input', () => NotificationChannelTestSendInput) input: NotificationChannelTestSendInput,
  ): Promise<NotificationChannelTestSendResult> {
    const caller = requireAuthenticatedCaller(ctx);
    const provider = resolveProviderFromContext(ctx, true);
    if (!IsNotificationChannelAdmin(caller, provider)) {
      throw new GraphQLError('Administrator or Owner permission is required to send test notifications.', {
        extensions: { code: 'FORBIDDEN' },
      });
    }

    const requestedChannels = new Set(
      (input.Channels ?? []).map((c) => c.trim()).filter((c) => ALLOWED_TEST_CHANNELS.has(c)),
    );
    if (requestedChannels.size === 0) {
      return buildEmptyTestSendResult(['Select at least one valid channel (inApp, email, messaging, push, or sms).']);
    }

    const typeKey = input.NotificationTypeIDOrName?.trim() || 'Agent Feedback Request';
    await NotificationEngine.Instance.Config(false, caller, provider);

    const title = (input.SampleTitle?.trim() || `Admin Channel Test (${typeKey})`).slice(0, MAX_TEST_TITLE_LENGTH);
    const message = (
      input.SampleMessage?.trim() ||
      'Live test notification triggered from MemberJunction Admin Notification Channels to verify end-to-end delivery.'
    ).slice(0, MAX_TEST_MESSAGE_LENGTH);

    const errors: string[] = [];
    const wantInApp = requestedChannels.has('inApp');
    const wantEmail = requestedChannels.has('email');
    const wantMessaging = requestedChannels.has('messaging');
    const wantPush = requestedChannels.has('push');
    const wantSMS = requestedChannels.has('sms');

    let inAppNotificationId: string | null = null;
    let emailSent = false;
    let messagingSent = false;
    let smsSent = false;
    let engineSuccess = true;

    if (wantInApp || wantEmail || wantMessaging || wantSMS) {
      const sendRes = await NotificationEngine.Instance.SendNotification(
        {
          userId: caller.ID,
          typeNameOrId: typeKey,
          title,
          message,
          brandKitId: input.BrandKitID?.trim() || undefined,
          agentInboxAccountId: input.AgentInboxAccountID?.trim() || undefined,
          allowFallbackEmail: true,
          forceDeliveryChannels: {
            inApp: wantInApp,
            email: wantEmail,
            sms: wantSMS,
            messaging: wantMessaging,
            push: false,
            desktopOS: false,
          },
          templateData: {
            title,
            message,
            grantorName: caller.Name || 'Administrator',
            resourceName: 'Notification Channels Test',
            resourceTypeLabel: 'Channel Health Check',
            actionsSummary: 'view',
            agentName: 'Notification Admin',
          },
        },
        caller,
      );
      engineSuccess = sendRes.success;
      inAppNotificationId = sendRes.inAppNotificationId ?? null;
      emailSent = Boolean(sendRes.emailSent);
      messagingSent = Boolean(sendRes.messagingSent);
      smsSent = Boolean(sendRes.smsSent);
      if (sendRes.errors?.length) {
        errors.push(...sendRes.errors);
      }
      if (wantMessaging && !messagingSent) {
        errors.push(
          NotificationEngine.Instance.MessagingSenders.length === 0
            ? 'No Teams or Slack notification sender is currently registered on this server.'
            : 'Teams/Slack sender is registered, but delivery did not complete (verify your user has an active bot DM conversation or scoped channel target).',
        );
      }
    }

    let pushAttempted = 0;
    let pushSucceeded = 0;
    if (wantPush) {
      const pushOutcome = await dispatchAdminTestPush(
        caller,
        typeKey,
        title,
        message,
        inAppNotificationId ?? undefined,
      );
      pushAttempted = pushOutcome.Attempted;
      pushSucceeded = pushOutcome.Succeeded;
      errors.push(...pushOutcome.Errors);
    }

    const pushSent = pushSucceeded > 0;
    const anyDelivered = Boolean(inAppNotificationId) || emailSent || messagingSent || pushSent || smsSent;
    return {
      Success: engineSuccess && anyDelivered && errors.length === 0,
      InAppNotificationID: inAppNotificationId,
      EmailSent: emailSent,
      MessagingSent: messagingSent,
      PushSent: pushSent,
      PushAttempted: pushAttempted,
      PushSucceeded: pushSucceeded,
      SMSSent: smsSent,
      Errors: errors,
    };
  }

  /**
   * Records or clears the authenticated caller's client presence heartbeat (DesktopApp, Browser,
   * or Mobile) for Decision A5 cross-device smart suppression.
   *
   * SECURITY: Always derives `UserID` exclusively from `ctx.userPayload.userRecord.ID` — never
   * from client input — so no caller can suppress another user's notifications.
   */
  @Mutation(() => ReportNotificationClientPresenceResult)
  async ReportNotificationClientPresence(
    @Ctx() ctx: AppContext,
    @Arg('SessionID', () => String) sessionID: string,
    @Arg('ClientKind', () => String) clientKind: string,
    @Arg('Focused', () => Boolean) focused: boolean,
    @Arg('Disconnected', () => Boolean, { nullable: true }) disconnected?: boolean | null,
  ): Promise<ReportNotificationClientPresenceResult> {
    const caller = requireAuthenticatedCaller(ctx);
    const trimmedSession = sessionID.trim();
    if (!trimmedSession) {
      return { Success: false, ErrorMessage: 'SessionID is required.' };
    }
    const normalizedKind = clientKind.trim().toLowerCase() as ClientPresenceKind;
    if (!ALLOWED_CLIENT_KINDS.has(normalizedKind)) {
      return { Success: false, ErrorMessage: 'ClientKind must be desktop, browser, or mobile.' };
    }
    if (disconnected === true) {
      NotificationPresenceTracker.Instance.RemoveSession(caller.ID, trimmedSession);
    } else {
      NotificationPresenceTracker.Instance.RecordActivity({
        UserID: caller.ID,
        SessionID: trimmedSession,
        ClientKind: normalizedKind,
        Focused: focused === true,
      });
    }
    return { Success: true };
  }
}

function requireAuthenticatedCaller(ctx: AppContext): UserInfo {
  const caller = ctx.userPayload?.userRecord as UserInfo | undefined;
  if (!caller?.ID) {
    throw new GraphQLError('User is not authenticated', {
      extensions: { code: 'UNAUTHENTICATED' },
    });
  }
  return caller;
}

function resolveProviderFromContext(ctx: AppContext, requireWrite: boolean): IMetadataProvider {
  const provider = requireWrite
    ? GetReadWriteProvider(ctx.providers, { allowFallbackToReadOnly: true })
    : GetReadOnlyProvider(ctx.providers, { allowFallbackToReadWrite: true });
  return provider as IMetadataProvider;
}

function buildEmptyTestSendResult(errors: string[]): NotificationChannelTestSendResult {
  return {
    Success: false,
    InAppNotificationID: null,
    EmailSent: false,
    MessagingSent: false,
    PushSent: false,
    PushAttempted: 0,
    PushSucceeded: 0,
    SMSSent: false,
    Errors: errors,
  };
}

async function dispatchAdminTestPush(
  caller: UserInfo,
  typeNameOrId: string,
  title: string,
  message: string,
  inAppNotificationId: string | undefined,
): Promise<{ Attempted: number; Succeeded: number; Errors: string[] }> {
  const types = UserInfoEngine.Instance?.NotificationTypes ?? [];
  const type = types.find(
    (t) => UUIDsEqual(t.ID, typeNameOrId) || t.Name?.trim().toLowerCase() === typeNameOrId.trim().toLowerCase(),
  );
  if (!type) {
    return { Attempted: 0, Succeeded: 0, Errors: [`Notification type not found for push test: ${typeNameOrId}`] };
  }

  try {
    const pushRes = await NotificationEngine.Instance.DispatchPushNotifications(
      { userId: caller.ID, typeNameOrId: type.ID, title, message },
      type,
      caller,
      inAppNotificationId,
      undefined,
      'all',
    );
    const errors = [...pushRes.Errors];
    if (pushRes.Attempted === 0 && errors.length === 0) {
      errors.push('No active Web Push or Mobile Push devices are registered for your user account.');
    }
    return {
      Attempted: pushRes.Attempted,
      Succeeded: pushRes.Succeeded,
      Errors: errors,
    };
  } catch (err) {
    return {
      Attempted: 0,
      Succeeded: 0,
      Errors: [err instanceof Error ? err.message : String(err)],
    };
  }
}
