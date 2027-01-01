/**
 * Unit tests for the Communication/notifications package.
 * Tests: delivery channel resolution, type lookup, error handling.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const { mockRunView } = vi.hoisted(() => ({ mockRunView: vi.fn() }));

const { mockUserInfoEngineInstance } = vi.hoisted(() => ({
  mockUserInfoEngineInstance: {
    Config: vi.fn().mockResolvedValue(undefined),
    NotificationTypes: [] as Array<{ ID: string; Name: string; AllowUserPreference: boolean; DefaultInApp: boolean; DefaultEmail: boolean; DefaultSMS: boolean; DefaultMessaging?: boolean; DefaultPush?: boolean; EmailTemplateID: string | null; SMSTemplateID: string | null }>,
    GetUserPreferenceForType: vi.fn().mockReturnValue(null),
  },
}));

vi.mock('@memberjunction/core', () => {
  const mockLoad = vi.fn().mockResolvedValue(undefined);
  const mockProvider: Record<string, unknown> = {};
  class FakeBaseEngine {
    _loaded = false;
    Load = mockLoad;
    TryThrowIfNotLoaded() {
      if (!this._loaded) {
        // For testing, just mark as loaded
        this._loaded = true;
      }
    }
    static getInstance<T>(): T {
      return new (this as unknown as { new(): T })();
    }
    get ProviderToUse() {
      return mockProvider;
    }
  }
  mockProvider.GetEntityObject = vi.fn().mockResolvedValue({
    UserID: '',
    NotificationTypeID: '',
    Title: '',
    Message: '',
    Unread: true,
    ResourceTypeID: null,
    ResourceRecordID: null,
    ResourceConfiguration: null,
    ID: 'notif-1',
    Save: vi.fn().mockResolvedValue(true),
  });
  mockProvider.EntityByName = (name: string) => (name === 'MJ: Roles' ? { ID: 'roles-entity-id' } : undefined);
  class FakeRunView {
    RunView = mockRunView;
    static FromMetadataProvider() {
      return new FakeRunView();
    }
  }
  return {
    RunView: FakeRunView,
    BaseEngine: FakeBaseEngine,
    BaseEnginePropertyConfig: class {},
    IMetadataProvider: class {},
    Metadata: class {
      GetEntityObject: <T>() => Promise<T>;
      constructor() {
        this.GetEntityObject = vi.fn().mockResolvedValue({
          UserID: '',
          NotificationTypeID: '',
          Title: '',
          Message: '',
          Unread: true,
          ResourceTypeID: null,
          ResourceRecordID: null,
          ResourceConfiguration: null,
          ID: 'notif-1',
          Save: vi.fn().mockResolvedValue(true),
        });
      }
      static Provider = {};
    },
    UserInfo: class { ID = 'user-1'; },
    LogError: vi.fn(),
    LogStatus: vi.fn(),
    RegisterForStartup: () => (target: unknown) => target,
  };
});

vi.mock('@memberjunction/core-entities', () => ({
  MJUserNotificationEntity: class {},
  MJUserNotificationTypeEntity: class {},
  MJUserNotificationPreferenceEntity: class {},
  MJUserPushDeviceEntity: class {},
  UserInfoEngine: {
    Instance: mockUserInfoEngineInstance,
  },
}));

vi.mock('@memberjunction/templates', () => ({
  TemplateEngineServer: {
    Instance: {
      Loaded: true,
      Config: vi.fn().mockResolvedValue(undefined),
      Templates: [{ ID: 'tmpl-email-1', Name: 'Alert Email' }, { ID: 'tmpl-sms-1', Name: 'Alert SMS' }],
    },
  },
}));

vi.mock('@memberjunction/communication-engine', () => ({
  CommunicationEngine: {
    Instance: {
      Loaded: true,
      Config: vi.fn().mockResolvedValue(undefined),
      SendSingleMessage: vi.fn().mockResolvedValue({ Success: true }),
      Providers: [{ Name: 'SendGrid' }, { Name: 'MSGraph' }, { Name: 'Twilio' }, { Name: 'Expo Push' }],
      BaseMessageTypes: [],
    },
  },
}));

vi.mock('@memberjunction/communication-types', () => ({
  MaskPhoneNumber: (value: string) => '*'.repeat(Math.max(0, value.length - 4)) + value.slice(-4),
  Message: class {
    From = '';
    To = '';
    Subject = '';
    HTMLBodyTemplate: unknown = null;
    BodyTemplate: unknown = null;
    ContextData: Record<string, unknown> = {};
  },
}));

const { mockSystemUser } = vi.hoisted(() => ({
  mockSystemUser: { ID: 'system-user-id', Name: 'System', Email: 'system@example.com' },
}));

vi.mock('@memberjunction/generic-database-provider', () => ({
  UserCache: {
    Instance: {
      Users: [
        { ID: 'user-1', Email: 'user@example.com', Name: 'Test User', Phone: '+15551234567' },
        { ID: 'user-2', Email: 'bob@example.com', Name: 'Bob User', Phone: '+15557654321' },
      ],
      GetSystemUser: vi.fn(() => mockSystemUser),
    },
  },
}));

// ---------------------------------------------------------------------------
// Import after mocks
// ---------------------------------------------------------------------------

import { NotificationEngine } from '../NotificationEngine';
import { NotificationPresenceTracker } from '../client-presence';
import { USER_NOTIFICATION_DELIVERY_PREFS_SETTING_KEY } from '../delivery-preferences';
import type { SendNotificationParams } from '../types';

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('NotificationEngine', () => {
  let engine: NotificationEngine;
  const contextUser = { ID: 'user-1' } as InstanceType<typeof import('@memberjunction/core').UserInfo>;

  beforeEach(() => {
    vi.clearAllMocks();
    engine = new NotificationEngine();
    // Override internal _loaded state
    (engine as unknown as Record<string, boolean>)['_loaded'] = true;

    // Set up default notification types
    mockUserInfoEngineInstance.NotificationTypes = [
      {
        ID: 'type-1',
        Name: 'Agent Completion',
        AllowUserPreference: true,
        DefaultInApp: true,
        DefaultEmail: false,
        DefaultSMS: false,
        EmailTemplateID: null,
        SMSTemplateID: null,
      },
      {
        ID: 'type-2',
        Name: 'System Alert',
        AllowUserPreference: false,
        DefaultInApp: true,
        DefaultEmail: true,
        DefaultSMS: false,
        EmailTemplateID: 'tmpl-email-1',
        SMSTemplateID: null,
      },
    ];
  });

  describe('SendNotification - type lookup', () => {
    it('should fail when notification type not found', async () => {
      const params: SendNotificationParams = {
        userId: 'user-1',
        typeNameOrId: 'NonExistentType',
        title: 'Test',
        message: 'Test message',
      };

      const result = await engine.SendNotification(params, contextUser);
      expect(result.success).toBe(false);
      expect(result.errors).toContain('Notification type not found: NonExistentType');
    });

    it('should find notification type by name (case-insensitive)', async () => {
      const params: SendNotificationParams = {
        userId: 'user-1',
        typeNameOrId: 'agent completion',
        title: 'Done!',
        message: 'Your agent is done',
      };

      const result = await engine.SendNotification(params, contextUser);
      expect(result.success).toBe(true);
      expect(result.deliveryChannels.inApp).toBe(true);
    });

    it('should find notification type by ID', async () => {
      const params: SendNotificationParams = {
        userId: 'user-1',
        typeNameOrId: 'type-1',
        title: 'Done!',
        message: 'Your agent is done',
      };

      const result = await engine.SendNotification(params, contextUser);
      expect(result.success).toBe(true);
    });
  });

  describe('SendNotification - delivery channel resolution', () => {
    it('should use type defaults when no user preference exists', async () => {
      const params: SendNotificationParams = {
        userId: 'user-1',
        typeNameOrId: 'Agent Completion',
        title: 'Test',
        message: 'Test',
      };

      const result = await engine.SendNotification(params, contextUser);
      expect(result.deliveryChannels.inApp).toBe(true);
      expect(result.deliveryChannels.email).toBe(false);
      expect(result.deliveryChannels.sms).toBe(false);
    });

    it('should use forceDeliveryChannels when specified', async () => {
      const params: SendNotificationParams = {
        userId: 'user-1',
        typeNameOrId: 'Agent Completion',
        title: 'Test',
        message: 'Test',
        forceDeliveryChannels: { inApp: false, email: true, sms: true },
      };

      const result = await engine.SendNotification(params, contextUser);
      expect(result.deliveryChannels.inApp).toBe(false);
      expect(result.deliveryChannels.email).toBe(true);
      expect(result.deliveryChannels.sms).toBe(true);
    });

    it('should disable all channels when user has opted out', async () => {
      mockUserInfoEngineInstance.GetUserPreferenceForType.mockReturnValue({
        Enabled: false,
        InAppEnabled: null,
        EmailEnabled: null,
        SMSEnabled: null,
      });

      const params: SendNotificationParams = {
        userId: 'user-1',
        typeNameOrId: 'Agent Completion',
        title: 'Test',
        message: 'Test',
      };

      const result = await engine.SendNotification(params, contextUser);
      expect(result.deliveryChannels.inApp).toBe(false);
      expect(result.deliveryChannels.email).toBe(false);
      expect(result.deliveryChannels.sms).toBe(false);
    });

    it('should respect user preferences when allowed', async () => {
      mockUserInfoEngineInstance.GetUserPreferenceForType.mockReturnValue({
        Enabled: true,
        InAppEnabled: false,
        EmailEnabled: true,
        SMSEnabled: null,
      });

      const params: SendNotificationParams = {
        userId: 'user-1',
        typeNameOrId: 'Agent Completion',
        title: 'Test',
        message: 'Test',
      };

      const result = await engine.SendNotification(params, contextUser);
      expect(result.deliveryChannels.inApp).toBe(false);
      expect(result.deliveryChannels.email).toBe(true);
      expect(result.deliveryChannels.sms).toBe(false);
    });

    it('should use type defaults when AllowUserPreference is false', async () => {
      const params: SendNotificationParams = {
        userId: 'user-1',
        typeNameOrId: 'System Alert',
        title: 'Alert!',
        message: 'System message',
      };

      const result = await engine.SendNotification(params, contextUser);
      // System Alert: DefaultInApp=true, DefaultEmail=true, DefaultSMS=false
      expect(result.deliveryChannels.inApp).toBe(true);
      expect(result.deliveryChannels.email).toBe(true);
      expect(result.deliveryChannels.sms).toBe(false);
    });
  });

  describe('SendNotification - allowedDeliveryChannels (the ceiling)', () => {
    // For callers that carry their own per-record channel toggles — a Scheduled Job's
    // NotifyViaEmail/NotifyViaInApp — where the job's author and the recipient BOTH have a say.
    // The delivered set has to be the intersection of the two.

    // vi.clearAllMocks() clears CALLS but not implementations, so a preference set by one test
    // leaks into the next. Start each of these from "no preference recorded".
    beforeEach(() => {
      mockUserInfoEngineInstance.GetUserPreferenceForType.mockReturnValue(null);
    });

    const send = (allowedDeliveryChannels: SendNotificationParams['allowedDeliveryChannels']) =>
      engine.SendNotification(
        { userId: 'user-1', typeNameOrId: 'System Alert', title: 'Alert!', message: 'System message', allowedDeliveryChannels },
        contextUser,
      );

    it('subtracts a channel the caller closed, even though the type defaults it on', async () => {
      // System Alert defaults email ON; a job configured with NotifyViaEmail=false must not email.
      const result = await send({ inApp: true, email: false, sms: false });
      expect(result.deliveryChannels.inApp).toBe(true);
      expect(result.deliveryChannels.email).toBe(false);
    });

    it('CANNOT escalate — an open ceiling never turns a channel back on', async () => {
      // The property that makes this safe to expose: a caller cannot use it to bypass an opt-out.
      mockUserInfoEngineInstance.GetUserPreferenceForType.mockReturnValue({
        Enabled: false, InAppEnabled: null, EmailEnabled: null, SMSEnabled: null,
      });

      const result = await send({ inApp: true, email: true, sms: true });
      expect(result.deliveryChannels).toEqual({ inApp: false, email: false, sms: false, messaging: false, push: false, desktopOS: false });
    });

    it('applies over forceDeliveryChannels too — a ceiling is a ceiling', async () => {
      const result = await engine.SendNotification({
        userId: 'user-1',
        typeNameOrId: 'Agent Completion',
        title: 'Test',
        message: 'Test',
        forceDeliveryChannels: { inApp: true, email: true, sms: true },
        allowedDeliveryChannels: { email: false },
      }, contextUser);

      expect(result.deliveryChannels.inApp).toBe(true);
      expect(result.deliveryChannels.email).toBe(false);
      expect(result.deliveryChannels.sms).toBe(true);
    });

    it('leaves an omitted channel to normal resolution', async () => {
      // Partial means "no opinion", not "off" — otherwise every caller would have to restate
      // channels it does not care about.
      const result = await send({ email: false });
      expect(result.deliveryChannels.inApp).toBe(true);
    });

    it('changes nothing when absent', async () => {
      const result = await send(undefined);
      expect(result.deliveryChannels).toEqual({ inApp: true, email: true, sms: false, messaging: false, push: false, desktopOS: false });
    });
  });
});

describe('NotificationEngine — provider choice (#5983)', () => {
  const contextUser = { ID: 'user-1' } as InstanceType<typeof import('@memberjunction/core').UserInfo>;
  const emailType = { ID: 'type-2', Name: 'System Alert', EmailTemplateID: 'tmpl-email-1' };
  let engine: NotificationEngine;

  beforeEach(async () => {
    vi.clearAllMocks();
    engine = new NotificationEngine();
    NotificationEngine.EmailProviderName = undefined;
    NotificationEngine.SMSProviderName = undefined;
    delete process.env.NOTIFICATION_EMAIL_PROVIDER;
    const { TemplateEngineServer } = await import('@memberjunction/templates');
    (TemplateEngineServer.Instance as unknown as { Templates: Array<{ ID: string; Name: string }> }).Templates = [{ ID: 'tmpl-email-1', Name: 'Alert' }];
  });

  const sendEmail = () =>
    (engine as unknown as { sendEmail(p: unknown, t: unknown, u: unknown): Promise<boolean> }).sendEmail(
      { userId: 'user-1', typeNameOrId: 'System Alert', title: 't', message: 'm' }, emailType, contextUser);

  const providerUsed = async (): Promise<string> => {
    const { CommunicationEngine } = await import('@memberjunction/communication-engine');
    const send = CommunicationEngine.Instance.SendSingleMessage as unknown as ReturnType<typeof vi.fn>;
    return send.mock.calls[0][0] as string;
  };

  it('defaults to SendGrid', async () => {
    await sendEmail();
    expect(await providerUsed()).toBe('SendGrid');
  });

  it('uses NOTIFICATION_EMAIL_PROVIDER', async () => {
    process.env.NOTIFICATION_EMAIL_PROVIDER = 'MSGraph';
    await sendEmail();
    expect(await providerUsed()).toBe('MSGraph');
    delete process.env.NOTIFICATION_EMAIL_PROVIDER;
  });

  it('lets the host setting win over the environment', async () => {
    process.env.NOTIFICATION_EMAIL_PROVIDER = 'SendGrid';
    NotificationEngine.EmailProviderName = 'MSGraph';
    await sendEmail();
    expect(await providerUsed()).toBe('MSGraph');
    delete process.env.NOTIFICATION_EMAIL_PROVIDER;
  });

  it('fails an unknown provider with a message naming the setting', async () => {
    process.env.NOTIFICATION_EMAIL_PROVIDER = 'Postmark';
    await expect(sendEmail()).rejects.toThrow("Notification provider 'Postmark' (from NOTIFICATION_EMAIL_PROVIDER) is not a configured Communication Provider.");
    delete process.env.NOTIFICATION_EMAIL_PROVIDER;
  });
});

describe('NotificationEngine — scoped configs for locked Denies and uncached recipients (#5492)', () => {
  const contextUser = { ID: 'user-1' } as InstanceType<typeof import('@memberjunction/core').UserInfo>;
  const ROLE = 'role-restricted';
  let engine: NotificationEngine;

  const lockedRoleDeny = {
    ID: 'cfg-1', NotificationTypeID: 'type-1', PrimaryScopeEntityID: 'roles-entity-id', PrimaryScopeRecordID: ROLE,
    SecondaryScopes: null, InApp: 'Deny', Email: null, SMS: null, IsLocked: true, Priority: 0, Status: 'Active',
  };

  beforeEach(() => {
    vi.clearAllMocks();
    engine = new NotificationEngine();
    (engine as unknown as Record<string, boolean>)['_loaded'] = true;
    mockUserInfoEngineInstance.NotificationTypes = [
      { ID: 'type-1', Name: 'Agent Completion', AllowUserPreference: true, DefaultInApp: true, DefaultEmail: false, DefaultSMS: false, EmailTemplateID: null, SMSTemplateID: null },
    ];
    (engine as unknown as { _scopedConfigs: unknown[] })._scopedConfigs = [lockedRoleDeny];
  });

  const send = (userId: string) => engine.SendNotification({ userId, typeNameOrId: 'Agent Completion', title: 't', message: 'm' }, contextUser);

  it('a seeded locked Deny suppresses the channel, even against the recipient preference', async () => {
    (engine as unknown as { _scopedConfigs: unknown[] })._scopedConfigs = [{ ...lockedRoleDeny, PrimaryScopeEntityID: null, PrimaryScopeRecordID: null }];
    mockUserInfoEngineInstance.GetUserPreferenceForType.mockReturnValueOnce({ Enabled: true, InAppEnabled: true, EmailEnabled: null, SMSEnabled: null });
    const result = await send('user-1');
    expect(result.deliveryChannels.inApp).toBe(false);
  });

  it('reads an uncached recipient\'s roles, so their role-scoped locked Deny applies', async () => {
    mockRunView.mockResolvedValueOnce({ Success: true, Results: [{ RoleID: ROLE }] });
    const result = await send('user-not-cached');
    expect(mockRunView).toHaveBeenCalledWith(expect.objectContaining({ EntityName: 'MJ: User Roles', Fields: ['RoleID'], ResultType: 'simple' }), mockSystemUser);
    expect(result.deliveryChannels.inApp).toBe(false);
  });

  it('an uncached recipient without that role keeps the channel', async () => {
    mockRunView.mockResolvedValueOnce({ Success: true, Results: [{ RoleID: 'some-other-role' }] });
    const result = await send('user-not-cached');
    expect(result.deliveryChannels.inApp).toBe(true);
  });

  it('fails closed when the role lookup fails: every role-scoped locked Deny applies', async () => {
    mockRunView.mockResolvedValueOnce({ Success: false, Results: [], ErrorMessage: 'db down' });
    const result = await send('user-not-cached');
    expect(result.deliveryChannels.inApp).toBe(false);
  });

  it('does not query for a cached recipient', async () => {
    await send('user-1');
    expect(mockRunView).not.toHaveBeenCalled();
  });
});

describe('NotificationEngine — email/SMS delivery contextUser & concurrent safety', () => {
  const callerUser = { ID: 'user-1' } as InstanceType<typeof import('@memberjunction/core').UserInfo>;
  let engine: NotificationEngine;

  beforeEach(() => {
    vi.clearAllMocks();
    engine = new NotificationEngine();
    (engine as unknown as Record<string, boolean>)['_loaded'] = true;
    mockUserInfoEngineInstance.NotificationTypes = [
      {
        ID: 'type-email-sms',
        Name: 'Cross-User Alert',
        AllowUserPreference: false,
        DefaultInApp: false,
        DefaultEmail: true,
        DefaultSMS: true,
        EmailTemplateID: 'tmpl-email-1',
        SMSTemplateID: 'tmpl-sms-1',
      },
    ];
  });

  it('passes resolved communication contextUser explicitly to SendSingleMessage and skips re-calling Config on loaded engines', async () => {
    const { CommunicationEngine } = await import('@memberjunction/communication-engine');
    const { TemplateEngineServer } = await import('@memberjunction/templates');
    (TemplateEngineServer.Instance as unknown as { Templates: Array<{ ID: string; Name: string }> }).Templates = [
      { ID: 'tmpl-email-1', Name: 'Alert Email' },
      { ID: 'tmpl-sms-1', Name: 'Alert SMS' },
    ];

    const result = await engine.SendNotification(
      {
        userId: 'user-2',
        typeNameOrId: 'Cross-User Alert',
        title: 'Shared with you',
        message: 'Alice shared a report with Bob',
      },
      callerUser,
    );

    expect(result.success).toBe(true);
    expect(result.emailSent).toBe(true);
    expect(result.smsSent).toBe(true);

    // Flush fire-and-forget microtasks
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(CommunicationEngine.Instance.Config).not.toHaveBeenCalled();
    expect(TemplateEngineServer.Instance.Config).not.toHaveBeenCalled();
    expect(CommunicationEngine.Instance.SendSingleMessage).toHaveBeenCalledWith(
      expect.any(String),
      'Email',
      expect.objectContaining({ To: 'bob@example.com' }),
      undefined,
      false,
      undefined,
      mockSystemUser,
    );
    expect(CommunicationEngine.Instance.SendSingleMessage).toHaveBeenCalledWith(
      expect.any(String),
      'Standard SMS',
      expect.objectContaining({ To: '+15557654321' }),
      undefined,
      false,
      undefined,
      mockSystemUser,
    );
  });
});

describe('NotificationEngine — chat app direct messages (Messaging channel)', () => {
  const contextUser = { ID: 'user-1' } as InstanceType<typeof import('@memberjunction/core').UserInfo>;
  let engine: NotificationEngine;

  beforeEach(() => {
    vi.clearAllMocks();
    engine = new NotificationEngine();
    (engine as unknown as Record<string, boolean>)['_loaded'] = true;
    mockUserInfoEngineInstance.NotificationTypes = [
      { ID: 'type-1', Name: 'Agent Completion', AllowUserPreference: true, DefaultInApp: true, DefaultEmail: false, DefaultSMS: false, EmailTemplateID: null, SMSTemplateID: null },
    ];
    mockUserInfoEngineInstance.GetUserPreferenceForType.mockReturnValue(null);
  });

  const chatApp = (platformName = 'Teams') => ({ PlatformName: platformName, SendNotification: vi.fn().mockResolvedValue(true) });

  /** Sends on the Messaging channel only. */
  const sendToChatApps = (allowedDeliveryChannels?: SendNotificationParams['allowedDeliveryChannels']) =>
    engine.SendNotification(
      {
        userId: 'user-1',
        typeNameOrId: 'Agent Completion',
        title: 'Report shared with you',
        message: 'Bob shared "Q3 membership" with you.',
        forceDeliveryChannels: { inApp: false, email: false, sms: false, messaging: true },
        allowedDeliveryChannels,
      },
      contextUser,
    );

  /** Lets the sends that the engine does not wait for finish. */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  it('sends the notification to each registered chat app as a direct message', async () => {
    const teams = chatApp();
    engine.RegisterMessagingSender(teams);

    const result = await sendToChatApps();
    await settle();

    expect(result.messagingSent).toBe(true);
    expect(teams.SendNotification).toHaveBeenCalledTimes(1);
    const [user, notification] = teams.SendNotification.mock.calls[0];
    expect(user.ID).toBe('user-1');
    expect(notification).toEqual({ Title: 'Report shared with you', Message: 'Bob shared "Q3 membership" with you.', TypeName: 'Agent Completion' });
  });

  it('reports no direct message sent when no chat app is registered', async () => {
    const result = await sendToChatApps();

    expect(result.deliveryChannels.messaging).toBe(true);
    expect(result.messagingSent).toBe(false);
  });

  it('does not send a direct message when the ceiling closes the Messaging channel', async () => {
    const teams = chatApp();
    engine.RegisterMessagingSender(teams);

    const result = await sendToChatApps({ messaging: false });
    await settle();

    expect(result.deliveryChannels.messaging).toBe(false);
    expect(teams.SendNotification).not.toHaveBeenCalled();
  });

  it('stops sending to a chat app after it is unregistered', async () => {
    const teams = chatApp();
    engine.RegisterMessagingSender(teams);
    engine.UnregisterMessagingSender('Teams');

    const result = await sendToChatApps();
    await settle();

    expect(result.messagingSent).toBe(false);
    expect(teams.SendNotification).not.toHaveBeenCalled();
  });

  it('keeps one sender for each chat app: a second registration replaces the first', async () => {
    const first = chatApp();
    const second = chatApp();
    engine.RegisterMessagingSender(first);
    engine.RegisterMessagingSender(second);

    await sendToChatApps();
    await settle();

    expect(first.SendNotification).not.toHaveBeenCalled();
    expect(second.SendNotification).toHaveBeenCalledTimes(1);
  });

  it('keeps the notification successful when a chat app fails to send', async () => {
    const teams = { PlatformName: 'Teams', SendNotification: vi.fn().mockRejectedValue(new Error('Teams is down')) };
    engine.RegisterMessagingSender(teams);

    const result = await sendToChatApps();
    await settle();

    expect(result.success).toBe(true);
    const { LogError } = await import('@memberjunction/core');
    expect(LogError).toHaveBeenCalledWith(expect.stringContaining('Teams is down'));
  });
});

describe('NotificationEngine — resolving the Messaging channel', () => {
  const contextUser = { ID: 'user-1' } as InstanceType<typeof import('@memberjunction/core').UserInfo>;
  let engine: NotificationEngine;

  const messagingType = (over: { DefaultMessaging?: boolean; AllowUserPreference?: boolean } = {}) => ({
    ID: 'type-1', Name: 'Agent Completion', AllowUserPreference: true, DefaultInApp: true, DefaultEmail: false, DefaultSMS: false,
    DefaultMessaging: false, EmailTemplateID: null, SMSTemplateID: null, ...over,
  });
  const preference = (MessagingEnabled: boolean | null) => ({ Enabled: true, InAppEnabled: null, EmailEnabled: null, SMSEnabled: null, MessagingEnabled });
  const scopedMessaging = (Messaging: 'Allow' | 'Deny', IsLocked = false) => ({
    ID: 'cfg-messaging', NotificationTypeID: 'type-1', PrimaryScopeEntityID: null, PrimaryScopeRecordID: null, SecondaryScopes: null,
    InApp: null, Email: null, SMS: null, Messaging, IsLocked, Priority: 0, Status: 'Active',
  });
  const setScoped = (rows: unknown[]) => { (engine as unknown as { _scopedConfigs: unknown[] })._scopedConfigs = rows; };
  const send = () => engine.SendNotification({ userId: 'user-1', typeNameOrId: 'Agent Completion', title: 't', message: 'm' }, contextUser);

  beforeEach(() => {
    vi.clearAllMocks();
    engine = new NotificationEngine();
    (engine as unknown as Record<string, boolean>)['_loaded'] = true;
    mockUserInfoEngineInstance.GetUserPreferenceForType.mockReturnValue(null);
    setScoped([]);
  });

  it('uses the type default', async () => {
    mockUserInfoEngineInstance.NotificationTypes = [messagingType({ DefaultMessaging: true })];
    expect((await send()).deliveryChannels.messaging).toBe(true);
  });

  it('follows the user preference when the type allows one', async () => {
    mockUserInfoEngineInstance.NotificationTypes = [messagingType()];
    mockUserInfoEngineInstance.GetUserPreferenceForType.mockReturnValue(preference(true));
    expect((await send()).deliveryChannels.messaging).toBe(true);
  });

  it('turns on for a scoped Allow', async () => {
    mockUserInfoEngineInstance.NotificationTypes = [messagingType()];
    setScoped([scopedMessaging('Allow')]);
    expect((await send()).deliveryChannels.messaging).toBe(true);
  });

  it('stays off for a role-scoped locked Deny when the roles of the recipient cannot be read', async () => {
    mockUserInfoEngineInstance.NotificationTypes = [messagingType({ DefaultMessaging: true })];
    setScoped([{ ...scopedMessaging('Deny', true), PrimaryScopeEntityID: 'roles-entity-id', PrimaryScopeRecordID: 'role-restricted' }]);
    mockRunView.mockResolvedValueOnce({ Success: false, Results: [], ErrorMessage: 'db down' });

    const result = await engine.SendNotification({ userId: 'user-not-cached', typeNameOrId: 'Agent Completion', title: 't', message: 'm' }, contextUser);

    expect(result.deliveryChannels.messaging).toBe(false);
  });

  it('stays off against the user preference when a scoped config locks it with a Deny', async () => {
    mockUserInfoEngineInstance.NotificationTypes = [messagingType()];
    mockUserInfoEngineInstance.GetUserPreferenceForType.mockReturnValue(preference(true));
    expect((await send()).deliveryChannels.messaging).toBe(true);

    setScoped([scopedMessaging('Deny', true)]);
    expect((await send()).deliveryChannels.messaging).toBe(false);
  });
});

describe('NotificationEngine — Push channel routing, ExpoPushProvider dispatch & deactivation', () => {
  const callerUser = { ID: 'user-1' } as InstanceType<typeof import('@memberjunction/core').UserInfo>;
  let engine: NotificationEngine;

  const pushType = (over: { DefaultPush?: boolean; AllowUserPreference?: boolean } = {}) => ({
    ID: 'type-push-1',
    Name: 'Agent Completion',
    AllowUserPreference: true,
    DefaultInApp: false,
    DefaultEmail: false,
    DefaultSMS: false,
    DefaultMessaging: false,
    DefaultPush: false,
    EmailTemplateID: null,
    SMSTemplateID: null,
    ...over,
  });

  const pushPreference = (PushEnabled: boolean | null) => ({
    Enabled: true,
    InAppEnabled: null,
    EmailEnabled: null,
    SMSEnabled: null,
    MessagingEnabled: null,
    PushEnabled,
  });

  const scopedPush = (Push: 'Allow' | 'Deny', IsLocked = false) => ({
    ID: 'cfg-push',
    NotificationTypeID: 'type-push-1',
    PrimaryScopeEntityID: null,
    PrimaryScopeRecordID: null,
    SecondaryScopes: null,
    InApp: null,
    Email: null,
    SMS: null,
    Messaging: null,
    Push,
    IsLocked,
    Priority: 0,
    Status: 'Active',
  });

  const createMockDevice = (overrides: Partial<{
    ID: string;
    UserID: string;
    Platform: import('@memberjunction/core-entities').MJUserPushDeviceEntity['Platform'];
    Provider: import('@memberjunction/core-entities').MJUserPushDeviceEntity['Provider'];
    DeviceToken: string;
    IsActive: boolean;
    LastError: string | null;
    LastErrorAt: Date | null;
    Save: ReturnType<typeof vi.fn>;
  }> = {}) => ({
    ID: 'dev-1',
    UserID: 'user-1',
    Platform: 'iOS' as const,
    Provider: 'Expo' as const,
    DeviceToken: 'ExponentPushToken[secret-device-token-1]',
    IsActive: true,
    LastError: null as string | null,
    LastErrorAt: null as Date | null,
    LatestResult: { CompleteMessage: '' },
    Save: vi.fn().mockResolvedValue(true),
    ...overrides,
  });

  const setScoped = (rows: unknown[]) => { (engine as unknown as { _scopedConfigs: unknown[] })._scopedConfigs = rows; };

  beforeEach(async () => {
    vi.clearAllMocks();
    engine = new NotificationEngine();
    (engine as unknown as Record<string, boolean>)['_loaded'] = true;
    NotificationEngine.PushProviderName = undefined;
    delete process.env.NOTIFICATION_PUSH_PROVIDER;
    mockUserInfoEngineInstance.GetUserPreferenceForType.mockReturnValue(null);
    mockUserInfoEngineInstance.NotificationTypes = [pushType()];
    setScoped([]);
    mockRunView.mockResolvedValue({ Success: true, Results: [] });
    const { CommunicationEngine } = await import('@memberjunction/communication-engine');
    (CommunicationEngine.Instance.SendSingleMessage as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({ Success: true });
  });

  it('resolves push channel from type default, user preference, scoped Allow, and locked Deny', async () => {
    mockUserInfoEngineInstance.NotificationTypes = [pushType({ DefaultPush: true })];
    const fromDefault = await engine.SendNotification({ userId: 'user-1', typeNameOrId: 'Agent Completion', title: 'Done', message: 'Ready' }, callerUser);
    expect(fromDefault.deliveryChannels.push).toBe(true);
    expect(fromDefault.pushSent).toBe(true);

    mockUserInfoEngineInstance.NotificationTypes = [pushType({ DefaultPush: false })];
    mockUserInfoEngineInstance.GetUserPreferenceForType.mockReturnValue(pushPreference(true));
    const fromPref = await engine.SendNotification({ userId: 'user-1', typeNameOrId: 'Agent Completion', title: 'Done', message: 'Ready' }, callerUser);
    expect(fromPref.deliveryChannels.push).toBe(true);

    // Locked Deny caps user preference
    setScoped([scopedPush('Deny', true)]);
    const lockedOut = await engine.SendNotification({ userId: 'user-1', typeNameOrId: 'Agent Completion', title: 'Done', message: 'Ready' }, callerUser);
    expect(lockedOut.deliveryChannels.push).toBe(false);
    expect(lockedOut.pushSent).toBeUndefined();

    // Ceiling subtracts push even when type defaults it on
    setScoped([]);
    mockUserInfoEngineInstance.GetUserPreferenceForType.mockReturnValue(null);
    mockUserInfoEngineInstance.NotificationTypes = [pushType({ DefaultPush: true })];
    const capped = await engine.SendNotification(
      { userId: 'user-1', typeNameOrId: 'Agent Completion', title: 'Done', message: 'Ready', allowedDeliveryChannels: { push: false } },
      callerUser,
    );
    expect(capped.deliveryChannels.push).toBe(false);
  });

  it('fails closed on push when role lookup fails for an uncached user with a role-scoped locked Deny', async () => {
    mockUserInfoEngineInstance.NotificationTypes = [pushType({ DefaultPush: true })];
    setScoped([{ ...scopedPush('Deny', true), PrimaryScopeEntityID: 'roles-entity-id', PrimaryScopeRecordID: 'role-restricted' }]);
    mockRunView.mockResolvedValueOnce({ Success: false, Results: [], ErrorMessage: 'db down' });

    const result = await engine.SendNotification({ userId: 'user-not-cached', typeNameOrId: 'Agent Completion', title: 'Done', message: 'Ready' }, callerUser);
    expect(result.deliveryChannels.push).toBe(false);
  });

  it('dispatches via Expo Push for active Expo devices, skips non-Expo devices, and clears prior LastError on success', async () => {
    const expoDevice = createMockDevice({
      ID: 'dev-ios-1',
      UserID: 'user-2',
      Platform: 'iOS',
      Provider: 'Expo',
      DeviceToken: 'ExponentPushToken[user2-ios]',
      LastError: 'Temporary 503',
      LastErrorAt: new Date('2026-12-01T00:00:00Z'),
    });
    const webPushDevice = createMockDevice({
      ID: 'dev-web-1',
      UserID: 'user-2',
      Platform: 'Web',
      Provider: 'WebPush',
      DeviceToken: 'https://push.example/sub/1',
    });
    mockRunView.mockResolvedValueOnce({ Success: true, Results: [expoDevice, webPushDevice] });

    const typeEntity = pushType({ DefaultPush: true }) as unknown as import('@memberjunction/core-entities').MJUserNotificationTypeEntity;
    const dispatchResult = await engine.DispatchPushNotifications(
      {
        userId: 'user-2',
        typeNameOrId: 'Agent Completion',
        title: 'Task finished',
        message: 'Your summary is ready.',
        resourceEntityName: 'MJ: Conversations',
        resourceRecordId: 'conv-42',
        resourceConfiguration: { tab: 'artifacts' },
      },
      typeEntity,
      mockSystemUser as unknown as import('@memberjunction/core').UserInfo,
      'notif-99',
    );

    expect(dispatchResult).toEqual({
      Attempted: 1,
      Succeeded: 1,
      Deactivated: 0,
      LegacyFallbackAttempted: 0,
      Errors: [],
    });

    const { CommunicationEngine } = await import('@memberjunction/communication-engine');
    expect(CommunicationEngine.Instance.SendSingleMessage).toHaveBeenCalledTimes(1);
    expect(CommunicationEngine.Instance.SendSingleMessage).toHaveBeenCalledWith(
      'Expo Push',
      'Push',
      expect.objectContaining({
        To: 'ExponentPushToken[user2-ios]',
        Subject: 'Task finished',
        Body: 'Your summary is ready.',
        ContextData: expect.objectContaining({
          pushPriority: 'default',
          pushChannelId: 'mj-default',
          pushSound: 'default',
          pushInterruptionLevel: 'active',
          pushData: expect.objectContaining({
            notificationType: 'Agent Completion',
            notificationTypeId: 'type-push-1',
            notificationId: 'notif-99',
            tag: 'mj-notif:notif-99',
            priority: 'Normal',
            needsAction: false,
            resourceEntityName: 'MJ: Conversations',
            resourceRecordId: 'conv-42',
            resourceConfiguration: { tab: 'artifacts' },
          }),
        }),
      }),
      undefined,
      false,
      undefined,
      mockSystemUser,
    );
    expect(expoDevice.LastError).toBeNull();
    expect(expoDevice.LastErrorAt).toBeNull();
    expect(expoDevice.Save).toHaveBeenCalledTimes(1);
    expect(webPushDevice.Save).not.toHaveBeenCalled();
  });

  it('deactivates device (IsActive = false) and records LastError on DeviceNotRegistered while still delivering to other active devices', async () => {
    const staleDevice = createMockDevice({
      ID: 'dev-stale',
      UserID: 'user-1',
      Platform: 'iOS',
      DeviceToken: 'ExponentPushToken[stale-token-xyz]',
    });
    const healthyDevice = createMockDevice({
      ID: 'dev-healthy',
      UserID: 'user-1',
      Platform: 'Android',
      DeviceToken: 'ExponentPushToken[healthy-token-abc]',
    });
    mockRunView.mockResolvedValueOnce({ Success: true, Results: [staleDevice, healthyDevice] });

    const { CommunicationEngine } = await import('@memberjunction/communication-engine');
    const sendMock = CommunicationEngine.Instance.SendSingleMessage as unknown as ReturnType<typeof vi.fn>;
    sendMock
      .mockResolvedValueOnce({ Success: false, Error: 'Device not registered (DeviceNotRegistered)' })
      .mockResolvedValueOnce({ Success: true });

    const typeEntity = pushType({ DefaultPush: true }) as unknown as import('@memberjunction/core-entities').MJUserNotificationTypeEntity;
    const summary = await engine.DispatchPushNotifications(
      { userId: 'user-1', typeNameOrId: 'Agent Completion', title: 'Alert', message: 'Check in' },
      typeEntity,
      callerUser,
    );

    expect(summary.Attempted).toBe(2);
    expect(summary.Succeeded).toBe(1);
    expect(summary.Deactivated).toBe(1);
    expect(summary.Errors).toHaveLength(1);

    // Stale device deactivated & error recorded
    expect(staleDevice.IsActive).toBe(false);
    expect(staleDevice.LastError).toContain('DeviceNotRegistered');
    expect(staleDevice.LastErrorAt).toBeInstanceOf(Date);
    expect(staleDevice.Save).toHaveBeenCalledTimes(1);

    // Healthy device stays active and clean (no unnecessary save)
    expect(healthyDevice.IsActive).toBe(true);
    expect(healthyDevice.LastError).toBeNull();
    expect(healthyDevice.Save).not.toHaveBeenCalled();

    // Ensure raw push tokens are never written to logs
    const { LogStatus, LogError } = await import('@memberjunction/core');
    const allLogs = [
      ...(LogStatus as unknown as ReturnType<typeof vi.fn>).mock.calls.flat(),
      ...(LogError as unknown as ReturnType<typeof vi.fn>).mock.calls.flat(),
    ].map(String);
    expect(allLogs.some((msg) => msg.includes('stale-token-xyz') || msg.includes('healthy-token-abc'))).toBe(false);
  });

  it('records LastError without deactivating device on transient push delivery errors', async () => {
    const device = createMockDevice({ ID: 'dev-transient', UserID: 'user-1' });
    mockRunView.mockResolvedValueOnce({ Success: true, Results: [device] });

    const { CommunicationEngine } = await import('@memberjunction/communication-engine');
    (CommunicationEngine.Instance.SendSingleMessage as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      Success: false,
      Error: 'Expo Push API returned HTTP 429 Too Many Requests',
    });

    const typeEntity = pushType({ DefaultPush: true }) as unknown as import('@memberjunction/core-entities').MJUserNotificationTypeEntity;
    const summary = await engine.DispatchPushNotifications(
      { userId: 'user-1', typeNameOrId: 'Agent Completion', title: 'Alert', message: 'Check in' },
      typeEntity,
      callerUser,
    );

    expect(summary.Deactivated).toBe(0);
    expect(device.IsActive).toBe(true);
    expect(device.LastError).toContain('429');
    expect(device.LastErrorAt).toBeInstanceOf(Date);
    expect(device.Save).toHaveBeenCalledTimes(1);
  });

  it('falls back gracefully to legacy MJ: User Settings mobile.pushDeviceToken when no MJ: User Push Devices exist', async () => {
    mockRunView
      .mockResolvedValueOnce({ Success: true, Results: [] })
      .mockResolvedValueOnce({
        Success: true,
        Results: [
          {
            Value: JSON.stringify({
              'install-a': { token: 'ExponentPushToken[legacy-a]', platform: 'ios', updatedAt: '2026-12-01T00:00:00Z' },
              'install-b': { token: 'ExponentPushToken[legacy-b]', platform: 'android', updatedAt: '2026-12-02T00:00:00Z' },
            }),
          },
        ],
      });

    const typeEntity = pushType({ DefaultPush: true }) as unknown as import('@memberjunction/core-entities').MJUserNotificationTypeEntity;
    const summary = await engine.DispatchPushNotifications(
      { userId: 'user-1', typeNameOrId: 'Agent Completion', title: 'Legacy Push', message: 'Still works' },
      typeEntity,
      callerUser,
    );

    expect(summary).toEqual({
      Attempted: 2,
      Succeeded: 2,
      Deactivated: 0,
      LegacyFallbackAttempted: 2,
      Errors: [],
    });
    expect(mockRunView).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        EntityName: 'MJ: User Settings',
        Fields: ['Value'],
        ResultType: 'simple',
      }),
      callerUser,
    );
  });

  it('enforces recipient scoping and ignores any device rows belonging to another user', async () => {
    const otherUsersDevice = createMockDevice({
      ID: 'dev-other-user',
      UserID: 'user-2',
      DeviceToken: 'ExponentPushToken[other-user-token]',
    });
    mockRunView
      .mockResolvedValueOnce({ Success: true, Results: [otherUsersDevice] })
      .mockResolvedValueOnce({ Success: true, Results: [] });

    const typeEntity = pushType({ DefaultPush: true }) as unknown as import('@memberjunction/core-entities').MJUserNotificationTypeEntity;
    const summary = await engine.DispatchPushNotifications(
      { userId: 'user-1', typeNameOrId: 'Agent Completion', title: 'Private', message: 'Scoped' },
      typeEntity,
      callerUser,
    );

    expect(summary.Attempted).toBe(0);
    const { CommunicationEngine } = await import('@memberjunction/communication-engine');
    expect(CommunicationEngine.Instance.SendSingleMessage).not.toHaveBeenCalled();
  });

  it('does NOT resurrect a deactivated DeviceNotRegistered token from legacy MJ: User Settings on subsequent sends', async () => {
    const staleToken = 'ExponentPushToken[migrated-then-uninstalled]';
    const device = createMockDevice({
      ID: 'dev-1',
      UserID: 'user-1',
      Provider: 'Expo',
      DeviceToken: staleToken,
      IsActive: true,
    });

    mockRunView.mockImplementation(async (params: { EntityName: string; ExtraFilter?: string }) => {
      if (params.EntityName === 'MJ: User Push Devices') {
        const rows = params.ExtraFilter?.includes('IsActive=1') ? [device].filter((d) => d.IsActive) : [device];
        return { Success: true, Results: rows };
      }
      if (params.EntityName === 'MJ: User Settings') {
        return {
          Success: true,
          Results: [
            {
              Value: JSON.stringify({
                'install-1': { token: staleToken, platform: 'ios', updatedAt: '2026-12-01T00:00:00Z' },
              }),
            },
          ],
        };
      }
      return { Success: true, Results: [] };
    });

    const { CommunicationEngine } = await import('@memberjunction/communication-engine');
    const sendMock = CommunicationEngine.Instance.SendSingleMessage as unknown as ReturnType<typeof vi.fn>;
    sendMock.mockResolvedValue({ Success: false, Error: 'Device not registered (DeviceNotRegistered)' });

    const typeEntity = pushType({ DefaultPush: true }) as unknown as import('@memberjunction/core-entities').MJUserNotificationTypeEntity;
    const first = await engine.DispatchPushNotifications(
      { userId: 'user-1', typeNameOrId: 'Agent Completion', title: '1', message: '1' },
      typeEntity,
      callerUser,
    );
    expect(first.Deactivated).toBe(1);
    expect(device.IsActive).toBe(false);

    sendMock.mockClear();
    const second = await engine.DispatchPushNotifications(
      { userId: 'user-1', typeNameOrId: 'Agent Completion', title: '2', message: '2' },
      typeEntity,
      callerUser,
    );
    expect(second.LegacyFallbackAttempted).toBe(0);
    expect(second.Attempted).toBe(0);
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('returns all 6 canonical DeliveryChannels keys from resolveDeliveryChannels (CM5 seam contract)', () => {
    const channelEngine = engine as unknown as {
      resolveDeliveryChannels(
        p: { forceDeliveryChannels?: { inApp: boolean; email: boolean; sms: boolean; messaging?: boolean; push?: boolean; desktopOS?: boolean } },
        prefs: unknown,
        type: unknown,
        roleIds?: string[],
      ): unknown;
    };
    const out = channelEngine.resolveDeliveryChannels(
      { forceDeliveryChannels: { inApp: false, email: true, sms: true } },
      { Enabled: false },
      { ID: 'type-1', AllowUserPreference: true, DefaultInApp: true, DefaultEmail: false, DefaultSMS: false, DefaultPush: false },
      [],
    );
    expect(JSON.stringify(out)).toBe(
      JSON.stringify({ inApp: false, email: true, sms: true, messaging: false, push: false, desktopOS: false }),
    );
  });

  it('supports desktopOS dispatcher registration hook for Slice 1B and respects ceiling', async () => {
    const dispatcher = {
      Name: 'WebSocketPushBridge',
      Dispatch: vi.fn().mockResolvedValue(true),
    };
    engine.RegisterDesktopOSDispatcher(dispatcher);
    expect(engine.DesktopOSDispatchers).toHaveLength(1);

    const result = await engine.SendNotification(
      {
        userId: 'user-1',
        typeNameOrId: 'Agent Completion',
        title: 'Desktop Alert',
        message: 'Review draft',
        forceDeliveryChannels: { inApp: false, email: false, sms: false, desktopOS: true },
      },
      callerUser,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(result.deliveryChannels.desktopOS).toBe(true);
    expect(result.desktopOSSent).toBe(true);
    expect(dispatcher.Dispatch).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({ Title: 'Desktop Alert', Message: 'Review draft', TypeName: 'Agent Completion' }),
      callerUser,
    );

    // Ceiling turns off desktopOS
    dispatcher.Dispatch.mockClear();
    const capped = await engine.SendNotification(
      {
        userId: 'user-1',
        typeNameOrId: 'Agent Completion',
        title: 'Desktop Alert',
        message: 'Review draft',
        forceDeliveryChannels: { inApp: false, email: false, sms: false, desktopOS: true },
        allowedDeliveryChannels: { desktopOS: false },
      },
      callerUser,
    );
    expect(capped.deliveryChannels.desktopOS).toBe(false);
    expect(dispatcher.Dispatch).not.toHaveBeenCalled();

    engine.UnregisterDesktopOSDispatcher('WebSocketPushBridge');
    expect(engine.DesktopOSDispatchers).toHaveLength(0);
  });
});

describe('NotificationEngine — SMS provider chain and fallback (BYOC)', () => {
  const contextUser = { ID: 'user-1' } as InstanceType<typeof import('@memberjunction/core').UserInfo>;
  const smsType = { ID: 'type-sms', Name: 'SMS Alert', SMSTemplateID: 'tmpl-sms-1' };
  const SMS_BASE = 'base-sms-id';
  let engine: NotificationEngine;
  let send: ReturnType<typeof vi.fn>;
  let comm: { Providers: unknown[]; BaseMessageTypes: unknown[] };
  let originalProviders: unknown[];

  beforeEach(async () => {
    vi.clearAllMocks();
    engine = new NotificationEngine();
    NotificationEngine.SMSProviderName = undefined;
    NotificationEngine.SMSProviderNames = undefined;
    NotificationEngine.SMSMessageTypeName = undefined;
    delete process.env.NOTIFICATION_SMS_PROVIDER;
    delete process.env.NOTIFICATION_SMS_PROVIDERS;
    delete process.env.NOTIFICATION_SMS_MESSAGE_TYPE;
    const { TemplateEngineServer } = await import('@memberjunction/templates');
    (TemplateEngineServer.Instance as unknown as { Templates: Array<{ ID: string; Name: string }> }).Templates = [{ ID: 'tmpl-sms-1', Name: 'Alert SMS' }];
    const { CommunicationEngine } = await import('@memberjunction/communication-engine');
    comm = CommunicationEngine.Instance as unknown as { Providers: unknown[]; BaseMessageTypes: unknown[] };
    originalProviders = comm.Providers;
    comm.BaseMessageTypes = [{ ID: SMS_BASE, Type: 'SMS' }];
    send = CommunicationEngine.Instance.SendSingleMessage as unknown as ReturnType<typeof vi.fn>;
  });

  afterEach(() => {
    comm.Providers = originalProviders;
    comm.BaseMessageTypes = [];
  });

  const sendSMS = () =>
    (engine as unknown as { sendSMS(p: unknown, t: unknown, u: unknown): Promise<boolean> }).sendSMS(
      { userId: 'user-1', typeNameOrId: 'SMS Alert', title: 't', message: 'm' }, smsType, contextUser);

  const providersTried = (): string[] => send.mock.calls.map((c) => c[0] as string);

  it('keeps Twilio as the default when it is the only configured SMS provider', async () => {
    expect(await sendSMS()).toBe(true);
    expect(providersTried()).toEqual(['Twilio']);
    expect(send.mock.calls[0][1]).toBe('Standard SMS');
  });

  it('falls back down an explicit chain on carrier-reported failures and sends a fresh Message to each provider', async () => {
    comm.Providers = [{ Name: 'Twilio' }, { Name: 'Telnyx' }, { Name: 'SignalWire' }];
    NotificationEngine.SMSProviderNames = ['Telnyx', 'SignalWire', 'Twilio'];
    send
      .mockResolvedValueOnce({ Success: false, Error: 'Telnyx API error (HTTP 503)' })
      .mockResolvedValueOnce({ Success: false, Error: 'SignalWire API error (HTTP 401)' })
      .mockResolvedValueOnce({ Success: true });
    expect(await sendSMS()).toBe(true);
    expect(providersTried()).toEqual(['Telnyx', 'SignalWire', 'Twilio']);
    expect(send.mock.calls[0][2]).not.toBe(send.mock.calls[1][2]);
  });

  it('fails closed on a thrown error (e.g. a compliance-gate DB failure) instead of trying another carrier', async () => {
    comm.Providers = [{ Name: 'Telnyx' }, { Name: 'Twilio' }];
    NotificationEngine.SMSProviderNames = ['Telnyx', 'Twilio'];
    send.mockRejectedValueOnce(new Error('CheckComplianceGateBatch: connection reset'));
    expect(await sendSMS()).toBe(false);
    expect(providersTried()).toEqual(['Telnyx']);
  });

  it('stops on a local message-processing (template) failure: it would fail identically on every carrier', async () => {
    comm.Providers = [{ Name: 'Telnyx' }, { Name: 'Twilio' }];
    NotificationEngine.SMSProviderNames = ['Telnyx', 'Twilio'];
    send.mockResolvedValueOnce({ Success: false, ProcessingFailed: true, Error: 'Failed to process message: bad template' });
    expect(await sendSMS()).toBe(false);
    expect(providersTried()).toEqual(['Telnyx']);
  });

  it('reads the comma-separated NOTIFICATION_SMS_PROVIDERS list and matches names case-insensitively', async () => {
    comm.Providers = [{ Name: 'Twilio' }, { Name: 'Telnyx' }];
    process.env.NOTIFICATION_SMS_PROVIDERS = ' telnyx , TWILIO ';
    await sendSMS();
    expect(providersTried()).toEqual(['Telnyx']);
  });

  it('stops on a compliance block instead of trying another carrier', async () => {
    comm.Providers = [{ Name: 'Telnyx' }, { Name: 'Twilio' }];
    NotificationEngine.SMSProviderNames = ['Telnyx', 'Twilio'];
    send.mockResolvedValueOnce({ Success: false, ComplianceBlocked: true, Error: 'Opted out' });
    expect(await sendSMS()).toBe(false);
    expect(providersTried()).toEqual(['Telnyx']);
  });

  it('returns false (without throwing) when every provider fails', async () => {
    comm.Providers = [{ Name: 'Telnyx' }, { Name: 'Twilio' }];
    NotificationEngine.SMSProviderNames = ['Telnyx', 'Twilio'];
    send.mockResolvedValue({ Success: false, Error: 'nope' });
    expect(await sendSMS()).toBe(false);
    expect(providersTried()).toEqual(['Telnyx', 'Twilio']);
    send.mockResolvedValue({ Success: true });
  });

  it('does NOT auto-discover other carriers behind Twilio when nothing is configured (Twilio failure is final)', async () => {
    comm.Providers = [
      { Name: 'SendGrid', MessageTypes: [{ Name: 'Email', CommunicationBaseMessageTypeID: 'base-email' }] },
      { Name: 'Telnyx', Status: 'Active', SupportsSending: true, MessageTypes: [{ Name: 'Standard SMS', CommunicationBaseMessageTypeID: SMS_BASE }] },
      { Name: 'SignalWire', Status: 'Active', SupportsSending: true, MessageTypes: [{ Name: 'Standard SMS', CommunicationBaseMessageTypeID: SMS_BASE }] },
      { Name: 'Twilio', Status: 'Active', SupportsSending: true },
    ];
    send.mockResolvedValueOnce({ Success: false, Error: 'Twilio down' });
    expect(await sendSMS()).toBe(false);
    expect(providersTried()).toEqual(['Twilio']);
  });

  it('refuses to send through a disabled Twilio by default, with an actionable error', async () => {
    comm.Providers = [
      { Name: 'Twilio', Status: 'Disabled' },
      { Name: 'Telnyx', Status: 'Active', MessageTypes: [{ Name: 'Standard SMS', CommunicationBaseMessageTypeID: SMS_BASE }] },
    ];
    await expect(sendSMS()).rejects.toThrow(/Twilio.*disabled or cannot send.*NOTIFICATION_SMS_PROVIDERS/);
    expect(send).not.toHaveBeenCalled();
  });

  it('honours a configured SMS message type', async () => {
    NotificationEngine.SMSMessageTypeName = 'Transactional SMS';
    await sendSMS();
    expect(send.mock.calls[0][1]).toBe('Transactional SMS');
  });

  it('keeps the original error when the only configured provider does not exist', async () => {
    process.env.NOTIFICATION_SMS_PROVIDER = 'Vonage';
    await expect(sendSMS()).rejects.toThrow("Notification provider 'Vonage' (from NOTIFICATION_SMS_PROVIDER) is not a configured Communication Provider.");
    delete process.env.NOTIFICATION_SMS_PROVIDER;
  });

  it('skips unknown names in a list but still sends through the known ones', async () => {
    NotificationEngine.SMSProviderNames = ['Vonage', 'Twilio'];
    expect(await sendSMS()).toBe(true);
    expect(providersTried()).toEqual(['Twilio']);
  });

  it('ResolveSMSProvider stays backward compatible', () => {
    expect(NotificationEngine.ResolveSMSProvider().name).toBe('Twilio');
    NotificationEngine.SMSProviderName = 'Telnyx';
    expect(NotificationEngine.ResolveSMSProvider()).toEqual({ name: 'Telnyx', setting: 'mj.config.cjs notifications.smsProvider' });
  });
});

describe('NotificationEngine — Native OS Notifications (A1 desktopOS, A4 privacy, A5 smart suppression, quiet hours)', () => {
  let engine: NotificationEngine;
  const callerUser = { ID: 'user-1', Name: 'Alice', Email: 'alice@example.com' } as unknown as import('@memberjunction/core').UserInfo;

  const notifType = (overrides: Record<string, unknown> = {}) => ({
    ID: 'type-os-1',
    Name: 'Agent Feedback Request',
    DefaultInApp: true,
    DefaultEmail: false,
    DefaultSMS: false,
    DefaultMessaging: false,
    DefaultPush: false,
    DefaultDesktopOS: false,
    DefaultPriority: 'Normal',
    DefaultNeedsAction: false,
    AllowUserPreference: true,
    EmailTemplateID: '',
    SMSTemplateID: '',
    ...overrides,
  });

  const setScoped = (rows: unknown[]) => {
    (engine as unknown as { _scopedConfigs: unknown[] })._scopedConfigs = rows;
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    NotificationPresenceTracker.Instance.ClearAll();
    NotificationEngine.MinPrivacyMode = undefined;
    NotificationEngine.DeferredPushScheduler = undefined;
    delete process.env.NOTIFICATION_MIN_PRIVACY_MODE;
    engine = new NotificationEngine();
    (engine as unknown as Record<string, boolean>)['_loaded'] = true;
    mockUserInfoEngineInstance.GetUserPreferenceForType.mockReturnValue(null);
    mockUserInfoEngineInstance.NotificationTypes = [notifType()];
    setScoped([]);
    mockRunView.mockResolvedValue({ Success: true, Results: [] });
    const { CommunicationEngine } = await import('@memberjunction/communication-engine');
    (CommunicationEngine.Instance.SendSingleMessage as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({ Success: true });
  });

  afterEach(() => {
    engine.ClearPendingDeferredPushes();
    NotificationPresenceTracker.Instance.ClearAll();
    NotificationEngine.MinPrivacyMode = undefined;
    NotificationEngine.DeferredPushScheduler = undefined;
  });

  it('A1: resolves desktopOS independently from mobile push (default, user pref, scoped Allow/Deny/Locked, ceiling)', async () => {
    const dispatched: Array<{ userId: string; payload: import('../types').DesktopOSNotification }> = [];
    engine.RegisterDesktopOSDispatcher({
      Name: 'TestOS',
      Dispatch: async (userId, payload) => {
        dispatched.push({ userId, payload });
        return true;
      },
    });

    // Type default enables desktopOS while push stays false
    mockUserInfoEngineInstance.NotificationTypes = [notifType({ DefaultDesktopOS: true, DefaultPush: false })];
    const fromDefault = await engine.SendNotification(
      { userId: 'user-1', typeNameOrId: 'Agent Feedback Request', title: 'Approve', message: 'Needs approval' },
      callerUser,
    );
    expect(fromDefault.deliveryChannels.desktopOS).toBe(true);
    expect(fromDefault.deliveryChannels.push).toBe(false);
    expect(fromDefault.desktopOSSent).toBe(true);
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0].payload.Title).toBe('Approve');

    // User pref enables desktopOS when type default is false
    mockUserInfoEngineInstance.NotificationTypes = [notifType({ DefaultDesktopOS: false, DefaultPush: true })];
    mockUserInfoEngineInstance.GetUserPreferenceForType.mockReturnValue({
      UserID: 'user-1',
      NotificationTypeID: 'type-os-1',
      Enabled: true,
      InAppEnabled: true,
      EmailEnabled: false,
      SMSEnabled: false,
      MessagingEnabled: false,
      PushEnabled: false,
      DesktopOSEnabled: true,
    });
    const fromPref = await engine.SendNotification(
      { userId: 'user-1', typeNameOrId: 'Agent Feedback Request', title: 'Hi', message: 'Body' },
      callerUser,
    );
    expect(fromPref.deliveryChannels.desktopOS).toBe(true);
    expect(fromPref.deliveryChannels.push).toBe(false);

    // Scoped locked Deny caps user preference for desktopOS
    setScoped([{
      ID: 'cfg-os-deny',
      NotificationTypeID: 'type-os-1',
      PrimaryScopeEntityID: null,
      PrimaryScopeRecordID: null,
      SecondaryScopes: null,
      InApp: null,
      Email: null,
      SMS: null,
      Messaging: null,
      Push: null,
      DesktopOS: 'Deny',
      IsLocked: true,
      Priority: 0,
      Status: 'Active',
    }]);
    const locked = await engine.SendNotification(
      { userId: 'user-1', typeNameOrId: 'Agent Feedback Request', title: 'Hi', message: 'Body' },
      callerUser,
    );
    expect(locked.deliveryChannels.desktopOS).toBe(false);
    expect(locked.desktopOSSent).toBeUndefined();
  });

  it('A4: enforces per-device privacy mode and org minimum privacy floor on push payloads (stripping metadata on Generic)', async () => {
    NotificationEngine.MinPrivacyMode = 'TitleOnly';
    const fullDevice = {
      ID: 'dev-full',
      UserID: 'user-1',
      Platform: 'iOS',
      Provider: 'Expo',
      DeviceToken: 'ExponentPushToken[dev-full]',
      NotificationPrivacyMode: 'Full',
      IsActive: true,
      LastError: null,
      LastErrorAt: null,
      Save: vi.fn().mockResolvedValue(true),
    };
    const genericDevice = {
      ID: 'dev-generic',
      UserID: 'user-1',
      Platform: 'Android',
      Provider: 'Expo',
      DeviceToken: 'ExponentPushToken[dev-generic]',
      NotificationPrivacyMode: 'Generic',
      IsActive: true,
      LastError: null,
      LastErrorAt: null,
      Save: vi.fn().mockResolvedValue(true),
    };
    mockRunView
      .mockResolvedValueOnce({ Success: true, Results: [fullDevice, genericDevice] })
      .mockResolvedValueOnce({ Success: true, Results: [] });

    const typeEntity = notifType({ DefaultPush: true }) as unknown as import('@memberjunction/core-entities').MJUserNotificationTypeEntity;
    await engine.DispatchPushNotifications(
      {
        userId: 'user-1',
        typeNameOrId: 'Agent Feedback Request',
        title: 'Secret deal title',
        message: 'Confidential $2M terms',
        resourceEntityName: 'Deals',
        resourceRecordId: 'deal-9',
      },
      typeEntity,
      callerUser,
      'notif-sec-1',
    );

    const { CommunicationEngine } = await import('@memberjunction/communication-engine');
    const calls = (CommunicationEngine.Instance.SendSingleMessage as unknown as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls).toHaveLength(2);
    // dev-full requested Full, but org floor TitleOnly tightened it (omits resource metadata from third-party relay)
    expect(calls[0][2].Subject).toBe('Secret deal title');
    expect(calls[0][2].Body).toBe('Open MemberJunction to view details.');
    expect(calls[0][2].ContextData.pushData.notificationType).toBe('Agent Feedback Request');
    expect(calls[0][2].ContextData.pushData.resourceEntityName).toBeUndefined();
    // dev-generic tightened beyond org floor to Generic -> zero PII, type name, or record metadata
    expect(calls[1][2].Subject).toBe('MemberJunction');
    expect(calls[1][2].Body).toBe('You have a new notification');
    expect(calls[1][2].ContextData.pushData.notificationType).toBeUndefined();
    expect(calls[1][2].ContextData.pushData.resourceEntityName).toBeUndefined();
    expect(calls[1][2].ContextData.pushData.notificationId).toBe('notif-sec-1');
  });

  it('P1-2 regression: isolates entity-scoped delivery hints across concurrent sends with identical title/type', async () => {
    const capturedEntities: object[] = [];
    const originalProvider = engine.ProviderToUse;
    const savedHints: Array<{ entity: object; hints: import('../types').NotificationDeliveryHints | null }> = [];
    const resolvers: Array<() => void> = [];

    const providerSpy = vi.spyOn(engine, 'ProviderToUse', 'get').mockReturnValue({
      ...originalProvider,
      GetEntityObject: vi.fn(async () => {
        const entity = {
          ID: `notif-concurrent-${capturedEntities.length + 1}`,
          Save: vi.fn(
            () =>
              new Promise<boolean>((resolve) => {
                resolvers.push(() => {
                  savedHints.push({
                    entity,
                    hints: engine.ConsumeEntityDeliveryHints(entity),
                  });
                  resolve(true);
                });
              }),
          ),
        };
        capturedEntities.push(entity);
        return entity;
      }),
    } as unknown as import('@memberjunction/core').IMetadataProvider);

    mockUserInfoEngineInstance.NotificationTypes = [notifType({ DefaultInApp: true, DefaultDesktopOS: true })];

    // Send 1: High priority, Send 2: Low priority — identical userId, type, title
    const p1 = engine.SendNotification(
      { userId: 'user-1', typeNameOrId: 'Agent Feedback Request', title: 'Same Title', message: 'First', priority: 'High' },
      callerUser,
    );
    const p2 = engine.SendNotification(
      { userId: 'user-1', typeNameOrId: 'Agent Feedback Request', title: 'Same Title', message: 'Second', priority: 'Low' },
      callerUser,
    );
    await new Promise((r) => setTimeout(r, 10));
    expect(resolvers).toHaveLength(2);

    // Complete Send 2 BEFORE Send 1 (out-of-order DB finish)
    resolvers[1]();
    resolvers[0]();
    await Promise.all([p1, p2]);

    // Each entity MUST receive its own exact hints (no FIFO swap!)
    expect(savedHints[0].entity).toBe(capturedEntities[1]);
    expect(savedHints[0].hints?.EffectivePriority).toBe('Low');
    expect(savedHints[0].hints?.OSMessage).toBe('Second');
    expect(savedHints[1].entity).toBe(capturedEntities[0]);
    expect(savedHints[1].hints?.EffectivePriority).toBe('High');
    expect(savedHints[1].hints?.OSMessage).toBe('First');

    providerSpy.mockRestore();
  });

  it('A5: suppresses Low/Normal mobile push when Desktop/Browser is actively focused, and defers High/NeedsAction until unread check', async () => {
    const scheduled: Array<{ delayMs: number; callback: () => void; cancelled: boolean }> = [];
    NotificationEngine.DeferredPushScheduler = (delayMs, callback) => {
      const entry = { delayMs, callback, cancelled: false };
      scheduled.push(entry);
      return () => {
        entry.cancelled = true;
      };
    };

    NotificationPresenceTracker.Instance.RecordActivity({
      UserID: 'user-1',
      SessionID: 'desktop-session-1',
      ClientKind: 'desktop',
      Focused: true,
    });

    const dispatchSpy = vi.spyOn(engine, 'DispatchPushNotifications').mockResolvedValue({
      Attempted: 1,
      Succeeded: 1,
      Deactivated: 0,
      LegacyFallbackAttempted: 0,
      Errors: [],
    });

    // Normal priority -> suppressed immediately while focused on desktop
    mockUserInfoEngineInstance.NotificationTypes = [notifType({ DefaultPush: true, DefaultPriority: 'Normal', DefaultNeedsAction: false })];
    const normalRes = await engine.SendNotification(
      { userId: 'user-1', typeNameOrId: 'Agent Feedback Request', title: 'FYI', message: 'Normal update' },
      callerUser,
    );
    expect(normalRes.pushSent).toBeUndefined();
    expect(dispatchSpy).not.toHaveBeenCalled();
    expect(scheduled).toHaveLength(0);

    // High / NeedsAction -> deferred by 60s grace window
    mockUserInfoEngineInstance.NotificationTypes = [notifType({ DefaultPush: true, DefaultPriority: 'High', DefaultNeedsAction: true })];
    const highRes = await engine.SendNotification(
      { userId: 'user-1', typeNameOrId: 'Agent Feedback Request', title: 'Approve now', message: 'Urgent' },
      callerUser,
    );
    expect(highRes.pushSent).toBe(true);
    expect(dispatchSpy).not.toHaveBeenCalled();
    expect(scheduled).toHaveLength(1);
    expect(scheduled[0].delayMs).toBe(60_000);

    // Simulate grace window elapsing with notification STILL unread -> delivers!
    mockRunView
      .mockResolvedValueOnce({ Success: true, Results: [{ Unread: true, ActionCompletedAt: null }] })
      .mockResolvedValueOnce({ Success: true, Results: [] });
    scheduled[0].callback();
    await new Promise((r) => setTimeout(r, 10));
    expect(dispatchSpy).toHaveBeenCalledTimes(1);

    // Second High notification cancelled when marked read before grace window fires
    const highRes2 = await engine.SendNotification(
      { userId: 'user-1', typeNameOrId: 'Agent Feedback Request', title: 'Approve 2', message: 'Urgent 2' },
      callerUser,
    );
    expect(scheduled).toHaveLength(2);
    expect(engine.CancelDeferredPushForNotification(highRes2.inAppNotificationId)).toBe(true);
    expect(scheduled[1].cancelled).toBe(true);
  });

  it('suppresses disruptive push and desktopOS during pause while still creating in-app notification', async () => {
    const dispatched: unknown[] = [];
    engine.RegisterDesktopOSDispatcher({
      Name: 'TestOS',
      Dispatch: async (_userId, payload) => {
        dispatched.push(payload);
        return true;
      },
    });
    const dispatchPushSpy = vi.spyOn(engine, 'DispatchPushNotifications');

    const pausedUntil = new Date(Date.now() + 3600_000).toISOString();
    mockRunView.mockImplementation(async (params: { EntityName?: string; ExtraFilter?: string }) => {
      if (params.EntityName === 'MJ: User Settings' && params.ExtraFilter?.includes(USER_NOTIFICATION_DELIVERY_PREFS_SETTING_KEY)) {
        return {
          Success: true,
          Results: [{ Value: JSON.stringify({ PausedUntilIso: pausedUntil }) }],
        };
      }
      return { Success: true, Results: [] };
    });

    mockUserInfoEngineInstance.NotificationTypes = [notifType({ DefaultInApp: true, DefaultPush: true, DefaultDesktopOS: true })];
    const res = await engine.SendNotification(
      { userId: 'user-1', typeNameOrId: 'Agent Feedback Request', title: 'Muted', message: 'Still in inbox' },
      callerUser,
    );
    expect(res.inAppNotificationId).toBeTruthy();
    expect(res.pushSent).toBeUndefined();
    expect(res.desktopOSSent).toBeUndefined();
    expect(dispatchPushSpy).not.toHaveBeenCalled();
    expect(dispatched).toHaveLength(0);
  });

  it('A2: dispatches WebPush devices under scope="web" and auto-deactivates on HTTP 410 / 404 expired subscriptions', async () => {
    const { CommunicationEngine } = await import('@memberjunction/communication-engine');
    CommunicationEngine.Instance.Providers.push({ Name: 'Web Push', Status: 'Active', SupportsSending: true } as unknown as never);
    NotificationEngine.WebPushCredentials = {
      subject: 'mailto:alerts@example.com',
      publicKey: 'BPubKey',
      privateKey: 'PrivKey',
    };

    const expiredWebDevice = {
      ID: 'dev-web-expired',
      UserID: 'user-1',
      Platform: 'Web',
      Provider: 'WebPush',
      DeviceToken: 'https://fcm.googleapis.com/fcm/send/expired-1',
      SubscriptionData: '{"endpoint":"https://fcm.googleapis.com/fcm/send/expired-1","keys":{"p256dh":"a","auth":"b"}}',
      NotificationPrivacyMode: null,
      IsActive: true,
      LastError: null as string | null,
      LastErrorAt: null as Date | null,
      Save: vi.fn().mockResolvedValue(true),
    };
    const healthyWebDevice = {
      ID: 'dev-web-ok',
      UserID: 'user-1',
      Platform: 'Web',
      Provider: 'WebPush',
      DeviceToken: 'https://fcm.googleapis.com/fcm/send/healthy-2',
      SubscriptionData: '{"endpoint":"https://fcm.googleapis.com/fcm/send/healthy-2","keys":{"p256dh":"c","auth":"d"}}',
      NotificationPrivacyMode: 'TitleOnly',
      IsActive: true,
      LastError: null as string | null,
      LastErrorAt: null as Date | null,
      Save: vi.fn().mockResolvedValue(true),
    };
    mockRunView
      .mockResolvedValueOnce({ Success: true, Results: [expiredWebDevice, healthyWebDevice] })
      .mockResolvedValueOnce({ Success: true, Results: [] });

    const sendMock = CommunicationEngine.Instance.SendSingleMessage as unknown as ReturnType<typeof vi.fn>;
    sendMock
      .mockResolvedValueOnce({ Success: false, Error: 'WebPushSubscriptionExpired (HTTP 410): Gone' })
      .mockResolvedValueOnce({ Success: true });

    const typeEntity = notifType({ DefaultDesktopOS: true }) as unknown as import('@memberjunction/core-entities').MJUserNotificationTypeEntity;
    const summary = await engine.DispatchPushNotifications(
      { userId: 'user-1', typeNameOrId: 'Agent Feedback Request', title: 'Closed Tab Alert', message: 'Sensitive details' },
      typeEntity,
      callerUser,
      'notif-web-1',
      undefined,
      'web',
    );

    expect(summary.Attempted).toBe(2);
    expect(summary.Succeeded).toBe(1);
    expect(summary.Deactivated).toBe(1);
    expect(expiredWebDevice.IsActive).toBe(false);
    expect(expiredWebDevice.LastError).toContain('HTTP 410');
    expect(expiredWebDevice.Save).toHaveBeenCalledTimes(1);
    // Second device had TitleOnly privacy mode
    expect(sendMock.mock.calls[1][0]).toBe('Web Push');
    expect(sendMock.mock.calls[1][2].Body).toBe('Open MemberJunction to view details.');

    NotificationEngine.WebPushCredentials = undefined;
  });

  it('PR 4 (P2-1, P2-7, P2-8, Generic nit): coalesces multiple silent sync clearNotificationIds, records ProviderMessageID tickets, sets pushData.tag, and omits priority/needsAction in Generic privacy mode', async () => {
    const { CommunicationEngine } = await import('@memberjunction/communication-engine');
    const { ExpoPushReceiptPoller } = await import('../expo-push-receipt-poller');
    ExpoPushReceiptPoller.Instance.ResetForTests();

    const expoDevice = {
      ID: 'dev-expo-1',
      UserID: 'user-1',
      Platform: 'iOS',
      Provider: 'Expo',
      DeviceToken: 'ExponentPushToken[coalesce-1]',
      NotificationPrivacyMode: 'Generic',
      IsActive: true,
      LastError: null as string | null,
      LastErrorAt: null as Date | null,
      Save: vi.fn().mockResolvedValue(true),
    };

    const sendMock = CommunicationEngine.Instance.SendSingleMessage as unknown as ReturnType<typeof vi.fn>;
    sendMock.mockReset();

    // 1. Generic privacy push omits priority/needsAction, emits pushData.tag (not pushCollapseId), and captures ProviderMessageID ticket
    mockRunView
      .mockResolvedValueOnce({ Success: true, Results: [expoDevice] })
      .mockResolvedValueOnce({ Success: true, TotalRowCount: 3 });
    sendMock.mockResolvedValueOnce({ Success: true, ProviderMessageID: 'expo-ticket-abc' });

    const typeEntity = notifType({ DefaultPush: true, DefaultPriority: 'High', DefaultNeedsAction: true }) as unknown as import('@memberjunction/core-entities').MJUserNotificationTypeEntity;
    await engine.DispatchPushNotifications(
      { userId: 'user-1', typeNameOrId: 'Agent Feedback Request', title: 'Secret', message: 'Body', priority: 'High', needsAction: true },
      typeEntity,
      callerUser,
      'notif-generic-1',
      undefined,
      'mobile',
    );
    const pushCtx = sendMock.mock.calls[0][2].ContextData as Record<string, unknown>;
    const pushData = pushCtx.pushData as Record<string, unknown>;
    expect(pushCtx.pushCollapseId).toBeUndefined();
    expect(pushData.tag).toBe('mj-notif:notif-generic-1');
    expect(pushData.priority).toBeUndefined();
    expect(pushData.needsAction).toBeUndefined();
    expect(ExpoPushReceiptPoller.Instance.PendingCount).toBe(1);

    // 2. Coalesced silent sync collects ALL cleared notification IDs across rapid bulk mark-reads
    mockRunView
      .mockResolvedValueOnce({ Success: true, Results: [expoDevice] })
      .mockResolvedValueOnce({ Success: true, TotalRowCount: 0 });
    sendMock.mockResolvedValueOnce({ Success: true, ProviderMessageID: 'expo-ticket-silent-2' });

    engine.ScheduleSilentNotificationSync('user-1', 'notif-a', callerUser, 15);
    engine.ScheduleSilentNotificationSync('user-1', 'notif-b', callerUser, 15);
    engine.ScheduleSilentNotificationSync('user-1', 'notif-c', callerUser, 15);
    await new Promise((r) => setTimeout(r, 45));

    expect(sendMock).toHaveBeenCalledTimes(2);
    const silentCtx = sendMock.mock.calls[1][2].ContextData as Record<string, unknown>;
    expect(silentCtx.pushContentAvailable).toBe(true);
    expect(silentCtx.pushBadge).toBe(0);
    expect(silentCtx.pushData).toEqual({
      type: 'mj:notification-sync',
      clearNotificationId: 'notif-c',
      clearNotificationIds: ['notif-a', 'notif-b', 'notif-c'],
      unreadCount: 0,
    });
    expect(ExpoPushReceiptPoller.Instance.PendingCount).toBe(2);

    engine.ClearPendingSilentSyncs();
    ExpoPushReceiptPoller.Instance.ResetForTests();
  });
});
