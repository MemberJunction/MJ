import 'reflect-metadata';
import { GraphQLError } from 'graphql';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { RunView, type IMetadataProvider } from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { NotificationEngine, NotificationPresenceTracker } from '@memberjunction/notifications';
import { CommunicationEngine } from '@memberjunction/communication-engine';
import { StripSQLFromGraphQLError } from '../apolloServer/formatError.js';
import type { AppContext } from '../types.js';
import { NotificationClientConfigResolver } from '../resolvers/NotificationClientConfigResolver.js';

function makeAuthedContext(
  userId: string,
  options?: { isOwner?: boolean; canUpdateNotifTypes?: boolean },
): AppContext {
  const canUpdate = options?.canUpdateNotifTypes === true;
  const fakeProvider: Partial<IMetadataProvider> = {
    EntityByName: vi.fn((name: string) =>
      name === 'MJ: User Notification Types'
        ? ({
            GetUserPermisions: () => ({ CanUpdate: canUpdate }),
          } as ReturnType<IMetadataProvider['EntityByName']>)
        : undefined,
    ),
  };
  return {
    userPayload: {
      userRecord: {
        ID: userId,
        Name: 'Alice',
        Email: 'alice@example.com',
        Type: options?.isOwner ? 'Owner' : 'User',
        IsOwner: options?.isOwner === true,
      },
    },
    providers: [
      {
        provider: fakeProvider,
        type: 'Read-Write',
      },
    ],
  } as unknown as AppContext;
}

describe('NotificationClientConfigResolver', () => {
  let resolver: NotificationClientConfigResolver;
  const savedEnv = { ...process.env };

  beforeEach(() => {
    vi.restoreAllMocks();
    resolver = new NotificationClientConfigResolver();
    NotificationEngine.WebPushCredentials = undefined;
    NotificationEngine.MinPrivacyMode = undefined;
    NotificationEngine.AppBaseUrl = undefined;
    NotificationEngine.EmailProviderName = undefined;
    NotificationEngine.EmailSenderID = undefined;
    NotificationEngine.SMSProviderName = undefined;
    NotificationEngine.SMSProviderNames = undefined;
    NotificationEngine.AllowFallbackEmailWithoutTemplate = undefined;
    NotificationEngine.Instance.RegisterAgentInboxEmailSender(null);
    delete process.env.VAPID_SUBJECT;
    delete process.env.VAPID_PUBLIC_KEY;
    delete process.env.VAPID_PRIVATE_KEY;
    delete process.env.NOTIFICATION_MIN_PRIVACY_MODE;
    delete process.env.APP_BASE_URL;
    delete process.env.MJ_MAGIC_LINK_EXPLORER_URL;
    delete process.env.COMMUNICATION_VENDOR_API_KEY__SENDGRID;
    delete process.env.TWILIO_ACCOUNT_SID;
    delete process.env.TWILIO_AUTH_TOKEN;
    delete process.env.TWILIO_PHONE_NUMBER;
    delete process.env.EXPO_ACCESS_TOKEN;
    NotificationPresenceTracker.Instance.ClearAll();
  });

  afterEach(() => {
    Object.assign(process.env, savedEnv);
    NotificationEngine.WebPushCredentials = undefined;
    NotificationEngine.MinPrivacyMode = undefined;
    NotificationEngine.AppBaseUrl = undefined;
    NotificationEngine.Instance.RegisterAgentInboxEmailSender(null);
    NotificationPresenceTracker.Instance.ClearAll();
  });

  describe('GetNotificationClientConfig', () => {
    it('throws coded UNAUTHENTICATED GraphQLError when unauthenticated', async () => {
      const err = await resolver.GetNotificationClientConfig({} as AppContext).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(GraphQLError);
      expect((err as GraphQLError).message).toMatch(/not authenticated/i);
      expect((err as GraphQLError).extensions?.code).toBe('UNAUTHENTICATED');
      const formatted = StripSQLFromGraphQLError(
        { message: (err as GraphQLError).message, extensions: (err as GraphQLError).extensions },
        err,
      );
      expect(formatted.extensions?.code).toBe('UNAUTHENTICATED');
      expect(formatted.message).toBe('Authentication required.');
    });

    it('returns WebPushEnabled=false when VAPID keys are incomplete and never exposes privateKey', async () => {
      NotificationEngine.WebPushCredentials = {
        subject: 'mailto:alerts@example.com',
        publicKey: 'PUB_ONLY',
      };
      const result = await resolver.GetNotificationClientConfig(makeAuthedContext('user-1'));
      expect(result).toEqual({
        WebPushEnabled: false,
        VapidPublicKey: null,
        MinPrivacyMode: 'Full',
      });
      expect(JSON.stringify(result)).not.toContain('privateKey');
    });

    it('returns WebPushEnabled=true, VapidPublicKey, and org MinPrivacyMode when configured', async () => {
      NotificationEngine.WebPushCredentials = {
        subject: 'mailto:alerts@example.com',
        publicKey: 'BPubKeyExample123',
        privateKey: 'SECRET_PRIVATE_KEY_NEVER_LEAKED',
      };
      NotificationEngine.MinPrivacyMode = 'TitleOnly';

      const result = await resolver.GetNotificationClientConfig(makeAuthedContext('user-1'));
      expect(result).toEqual({
        WebPushEnabled: true,
        VapidPublicKey: 'BPubKeyExample123',
        MinPrivacyMode: 'TitleOnly',
      });
      expect(JSON.stringify(result)).not.toContain('SECRET_PRIVATE_KEY_NEVER_LEAKED');
    });
  });

  describe('GetNotificationAdminChannelsStatus', () => {
    it('throws coded UNAUTHENTICATED and FORBIDDEN GraphQLErrors that survive formatError', async () => {
      const unauthErr = await resolver.GetNotificationAdminChannelsStatus({} as AppContext).catch((e: unknown) => e);
      expect(unauthErr).toBeInstanceOf(GraphQLError);
      expect((unauthErr as GraphQLError).message).toMatch(/not authenticated/i);
      expect((unauthErr as GraphQLError).extensions?.code).toBe('UNAUTHENTICATED');
      const unauthFormatted = StripSQLFromGraphQLError(
        { message: (unauthErr as GraphQLError).message, extensions: (unauthErr as GraphQLError).extensions },
        unauthErr,
      );
      expect(unauthFormatted.extensions?.code).toBe('UNAUTHENTICATED');
      expect(unauthFormatted.message).toBe('Authentication required.');

      const forbiddenErr = await resolver
        .GetNotificationAdminChannelsStatus(makeAuthedContext('user-standard', { isOwner: false, canUpdateNotifTypes: false }))
        .catch((e: unknown) => e);
      expect(forbiddenErr).toBeInstanceOf(GraphQLError);
      expect((forbiddenErr as GraphQLError).message).toMatch(/administrator or owner/i);
      expect((forbiddenErr as GraphQLError).extensions?.code).toBe('FORBIDDEN');
      const forbiddenFormatted = StripSQLFromGraphQLError(
        { message: (forbiddenErr as GraphQLError).message, extensions: (forbiddenErr as GraphQLError).extensions },
        forbiddenErr,
      );
      expect(forbiddenFormatted.extensions?.code).toBe('FORBIDDEN');
      expect(forbiddenFormatted.message).toBe('Access denied.');
    });

    it('returns live secret-free diagnostics across all outbound channels for admins', async () => {
      process.env.APP_BASE_URL = 'https://explorer.example.com';
      process.env.COMMUNICATION_VENDOR_API_KEY__SENDGRID = 'SG.SUPER_SECRET_KEY';
      process.env.TWILIO_ACCOUNT_SID = 'AC123';
      process.env.TWILIO_AUTH_TOKEN = 'TWILIO_SECRET_TOKEN';
      process.env.TWILIO_PHONE_NUMBER = '+15551234567';
      process.env.EXPO_ACCESS_TOKEN = 'EXPO_SECRET_TOKEN';
      NotificationEngine.WebPushCredentials = {
        subject: 'mailto:ops@example.com',
        publicKey: 'BVapidPublicKeyValue',
        privateKey: 'VAPID_SECRET_PRIVATE_KEY',
      };
      NotificationEngine.Instance.RegisterAgentInboxEmailSender(async () => ({ Success: true }));

      vi.spyOn(CommunicationEngine, 'Instance', 'get').mockReturnValue({
        Loaded: true,
        BaseMessageTypes: [{ ID: 'base-sms', Type: 'SMS' }],
        Providers: [
          {
            ID: 'prov-twilio',
            Name: 'Twilio',
            Status: 'Active',
            SupportsSending: true,
            MessageTypes: [{ Name: 'Standard SMS', Status: 'Active', CommunicationBaseMessageTypeID: 'base-sms' }],
          },
        ],
        Config: vi.fn().mockResolvedValue(undefined),
      } as unknown as CommunicationEngine);

      const runViewMock = vi.fn().mockImplementation(async (params: { EntityName: string; ExtraFilter?: string }) => {
        switch (params.EntityName) {
          case 'MJ: Communication Providers':
            return {
              Success: true,
              Results: [
                { ID: 'p-sg', Name: 'SendGrid', Status: 'Active', SupportsSending: true, DefaultCredentialID: null },
                { ID: 'p-teams', Name: 'Microsoft Teams', Status: 'Active', SupportsSending: false, DefaultCredentialID: null },
                { ID: 'p-wp', Name: 'Web Push', Status: 'Active', SupportsSending: true, DefaultCredentialID: null },
                { ID: 'p-expo', Name: 'Expo Push', Status: 'Active', SupportsSending: true, DefaultCredentialID: null },
                { ID: 'p-tw', Name: 'Twilio', Status: 'Active', SupportsSending: true, DefaultCredentialID: null },
              ],
            };
          case 'MJ: Messaging Apps':
            return {
              Success: true,
              Results: [
                { ID: 'app-teams', Name: 'MJ Teams Bot', CommunicationProviderID: 'p-teams', CommunicationProvider: 'Microsoft Teams', Status: 'Active', WebhookPath: '/webhooks/teams' },
              ],
            };
          case 'MJ: User Push Devices':
            return {
              Success: true,
              Results: [
                { ID: 'dev-w1', Platform: 'Web', Provider: 'WebPush', IsActive: true },
                { ID: 'dev-i1', Platform: 'iOS', Provider: 'Expo', IsActive: true },
                { ID: 'dev-a1', Platform: 'Android', Provider: 'Expo', IsActive: true },
              ],
            };
          case 'MJ: Scoped Notification Targets':
            return { Success: true, Results: [{ ID: 't-1', MessagingAppID: 'app-teams' }] };
          case 'MJ: Messaging App User Conversations':
            expect(params.ExtraFilter).toBe("Status='Active'");
            return { Success: true, Results: [{ UserID: 'u-1', MessagingAppID: 'app-teams' }] };
          case 'MJ: Users':
            return { Success: true, TotalRowCount: 12, Results: [] };
          case 'MJ: Inbox Accounts':
            return { Success: true, TotalRowCount: 2, Results: [] };
          default:
            return { Success: true, TotalRowCount: 0, Results: [] };
        }
      });
      vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: runViewMock,
      } as unknown as RunView);

      const res = await resolver.GetNotificationAdminChannelsStatus(
        makeAuthedContext('admin-1', { canUpdateNotifTypes: true }),
      );

      expect(res.AppBaseUrlConfigured).toBe(true);
      expect(res.AppBaseUrl).toBe('https://explorer.example.com');
      expect(res.Email.Status).toBe('ready');
      expect(res.Email.AgentInboxRoutingRegistered).toBe(true);
      expect(res.Email.ActiveAgentInboxAccountCount).toBe(2);
      expect(res.WebPush.Status).toBe('ready');
      expect(res.WebPush.VapidConfigured).toBe(true);
      expect(res.WebPush.ActiveDeviceCount).toBe(1);
      expect(res.MobilePush.Status).toBe('ready');
      expect(res.MobilePush.IOSDeviceCount).toBe(1);
      expect(res.MobilePush.AndroidDeviceCount).toBe(1);
      expect(res.SMS.Status).toBe('ready');
      expect(res.SMS.TwilioConfigured).toBe(true);
      expect(res.Teams.ActiveAppCount).toBe(1);
      expect(res.Teams.ReachableUserCount).toBe(1);

      const serialized = JSON.stringify(res);
      expect(serialized).not.toContain('SG.SUPER_SECRET_KEY');
      expect(serialized).not.toContain('TWILIO_SECRET_TOKEN');
      expect(serialized).not.toContain('EXPO_SECRET_TOKEN');
      expect(serialized).not.toContain('VAPID_SECRET_PRIVATE_KEY');
    });
  });

  describe('SendNotificationChannelTest', () => {
    it('throws coded UNAUTHENTICATED and FORBIDDEN GraphQLErrors that survive formatError', async () => {
      const unauthErr = await resolver
        .SendNotificationChannelTest({} as AppContext, {
          NotificationTypeIDOrName: 'Agent Feedback Request',
          Channels: ['inApp'],
        })
        .catch((e: unknown) => e);
      expect(unauthErr).toBeInstanceOf(GraphQLError);
      expect((unauthErr as GraphQLError).message).toMatch(/not authenticated/i);
      expect((unauthErr as GraphQLError).extensions?.code).toBe('UNAUTHENTICATED');
      const unauthFormatted = StripSQLFromGraphQLError(
        { message: (unauthErr as GraphQLError).message, extensions: (unauthErr as GraphQLError).extensions },
        unauthErr,
      );
      expect(unauthFormatted.extensions?.code).toBe('UNAUTHENTICATED');
      expect(unauthFormatted.message).toBe('Authentication required.');

      const forbiddenErr = await resolver
        .SendNotificationChannelTest(
          makeAuthedContext('user-standard', { isOwner: false, canUpdateNotifTypes: false }),
          { NotificationTypeIDOrName: 'Agent Feedback Request', Channels: ['inApp'] },
        )
        .catch((e: unknown) => e);
      expect(forbiddenErr).toBeInstanceOf(GraphQLError);
      expect((forbiddenErr as GraphQLError).message).toMatch(/administrator or owner/i);
      expect((forbiddenErr as GraphQLError).extensions?.code).toBe('FORBIDDEN');
      const forbiddenFormatted = StripSQLFromGraphQLError(
        { message: (forbiddenErr as GraphQLError).message, extensions: (forbiddenErr as GraphQLError).extensions },
        forbiddenErr,
      );
      expect(forbiddenFormatted.extensions?.code).toBe('FORBIDDEN');
      expect(forbiddenFormatted.message).toBe('Access denied.');
    });

    it('dispatches multi-channel test strictly to caller.ID and reports push outcomes', async () => {
      vi.spyOn(NotificationEngine.Instance, 'Config').mockResolvedValue(undefined);
      const sendSpy = vi.spyOn(NotificationEngine.Instance, 'SendNotification').mockResolvedValue({
        success: true,
        inAppNotificationId: 'notif-live-1',
        emailSent: true,
        messagingSent: false,
        smsSent: false,
        deliveryChannels: { inApp: true, email: true, sms: false, messaging: false, push: false, desktopOS: false },
        errors: [],
      });
      vi.spyOn(UserInfoEngine, 'Instance', 'get').mockReturnValue({
        NotificationTypes: [{ ID: 'type-afr', Name: 'Agent Feedback Request' }],
      } as unknown as UserInfoEngine);
      const pushSpy = vi.spyOn(NotificationEngine.Instance, 'DispatchPushNotifications').mockResolvedValue({
        Attempted: 2,
        Succeeded: 2,
        Deactivated: 0,
        LegacyFallbackAttempted: 0,
        Errors: [],
      });

      const res = await resolver.SendNotificationChannelTest(
        makeAuthedContext('admin-owner-1', { isOwner: true }),
        {
          NotificationTypeIDOrName: 'Agent Feedback Request',
          Channels: ['inApp', 'email', 'push'],
          AgentInboxAccountID: 'acct-agent-1',
          SampleTitle: 'Live Channel Verification',
        },
      );

      expect(sendSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'admin-owner-1',
          typeNameOrId: 'Agent Feedback Request',
          agentInboxAccountId: 'acct-agent-1',
          allowFallbackEmail: true,
        }),
        expect.objectContaining({ ID: 'admin-owner-1' }),
      );
      expect(pushSpy).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'admin-owner-1' }),
        expect.objectContaining({ ID: 'type-afr' }),
        expect.objectContaining({ ID: 'admin-owner-1' }),
        'notif-live-1',
        undefined,
        'all',
      );
      expect(res.Success).toBe(true);
      expect(res.InAppNotificationID).toBe('notif-live-1');
      expect(res.EmailSent).toBe(true);
      expect(res.PushSent).toBe(true);
      expect(res.PushAttempted).toBe(2);
      expect(res.PushSucceeded).toBe(2);
      expect(res.Errors).toEqual([]);
    });
  });

  describe('ReportNotificationClientPresence', () => {
    it('throws coded UNAUTHENTICATED GraphQLError when unauthenticated', async () => {
      const err = await resolver
        .ReportNotificationClientPresence({} as AppContext, 'sess-1', 'desktop', true)
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(GraphQLError);
      expect((err as GraphQLError).message).toMatch(/not authenticated/i);
      expect((err as GraphQLError).extensions?.code).toBe('UNAUTHENTICATED');
    });

    it('records and removes presence strictly scoped to caller UserID and rejects invalid input', async () => {
      const badKind = await resolver.ReportNotificationClientPresence(
        makeAuthedContext('user-1'),
        'sess-1',
        'smartwatch',
        true,
      );
      expect(badKind.Success).toBe(false);

      const ok = await resolver.ReportNotificationClientPresence(
        makeAuthedContext('user-1'),
        'sess-desk-1',
        'desktop',
        true,
      );
      expect(ok.Success).toBe(true);
      expect(NotificationPresenceTracker.Instance.HasConnectedClient('user-1', 'desktop')).toBe(true);
      expect(NotificationPresenceTracker.Instance.HasConnectedClient('user-2', 'desktop')).toBe(false);

      const disconnect = await resolver.ReportNotificationClientPresence(
        makeAuthedContext('user-1'),
        'sess-desk-1',
        'desktop',
        false,
        true,
      );
      expect(disconnect.Success).toBe(true);
      expect(NotificationPresenceTracker.Instance.HasConnectedClient('user-1', 'desktop')).toBe(false);
    });
  });
});
