// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { MJInboxChannelRegistryController } from '../dom/channel-registry.controller.js';
import type { InboxAccountModel, InboxChannelTypeModel } from '../types/inbox-models.js';

const CHANNEL_TYPE_OUTLOOK: InboxChannelTypeModel = {
  ID: '11111111-1111-4111-8111-111111111111',
  Name: 'Outlook',
  DisplayName: 'Microsoft Outlook',
  ChannelKind: 'Email',
  AuthMode: 'UserConnectedAccount',
  DriverClass: 'OutlookGraphChannelProvider',
  IconClass: 'fa-solid fa-envelope',
  IsActive: true,
  Capabilities: {
    Shape: 'ThreadedEmail',
    CachePolicy: 'LocalCache',
    SupportsOutbound: true,
    SupportsDrafts: true,
    SupportsAttachments: true,
    SupportsFolders: true,
    SupportsReactions: false,
    SupportsSnoozeMirror: true,
    SupportsNativeCategories: true,
  },
};

function makeAccount(overrides: Partial<InboxAccountModel> = {}): InboxAccountModel {
  return {
    ID: '22222222-2222-4222-8222-222222222222',
    ChannelTypeID: CHANNEL_TYPE_OUTLOOK.ID,
    ChannelName: 'Outlook',
    ChannelDisplayName: 'Microsoft Outlook',
    ChannelKind: 'Email',
    DisplayLabel: 'Alice Work Mail',
    ExternalAddress: 'alice@example.com',
    AccountScope: 'Personal',
    IsActive: true,
    HealthStatus: 'Healthy',
    LastSyncedAt: new Date(Date.now() - 120_000).toISOString(),
    LastBackgroundSyncAt: new Date(Date.now() - 120_000).toISOString(),
    NextBackgroundSyncAt: new Date(Date.now() + 180_000).toISOString(),
    LastSyncError: null,
    ConsecutiveSyncErrors: 0,
    BackgroundSyncIntervalMinutes: null,
    BackgroundSyncDefaultIntervalMinutes: 5,
    BackgroundSyncMinIntervalMinutes: 1,
    BackgroundSyncAllowUserOverride: true,
    BackgroundSyncJobEnabled: true,
    SyncLookbackDays: 30,
    EffectiveSyncLookbackDays: 30,
    OrgMaxSyncLookbackDays: 90,
    ...overrides,
  };
}

describe('MJInboxChannelRegistryController background sync visibility & interval override', () => {
  it('displays LastSyncAt, NextSyncAt, LastSyncError and submits BackgroundSyncIntervalMinutes override', async () => {
    const onUpdatePolicy = vi.fn().mockResolvedValue({
      Success: true,
      AccountID: '22222222-2222-4222-8222-222222222222',
      BackgroundSyncIntervalMinutes: 15,
    });
    const host = document.createElement('div');
    document.body.appendChild(host);

    const controller = new MJInboxChannelRegistryController({
      IsOpen: true,
      ChannelTypes: [CHANNEL_TYPE_OUTLOOK],
      Accounts: [
        makeAccount({
          HealthStatus: 'Throttled',
          LastSyncError: 'Provider rate limit exceeded (Retry-After 60s)',
        }),
      ],
      OnUpdateAccountSyncPolicy: onUpdatePolicy,
    });
    controller.Mount(host);

    const telemetry = host.querySelector('[data-testid="inbox-account-telemetry-22222222-2222-4222-8222-222222222222"]');
    expect(telemetry?.textContent ?? '').toContain('Last sync:');
    expect(telemetry?.textContent ?? '').toContain('Next sync:');
    expect(host.textContent ?? '').toContain('Provider rate limit exceeded');

    const btn15 = host.querySelector<HTMLButtonElement>('[data-testid="inbox-bg-sync-acct-22222222-2222-4222-8222-222222222222-15"]');
    expect(btn15).not.toBeNull();
    btn15!.click();
    await Promise.resolve();

    expect(onUpdatePolicy).toHaveBeenCalledWith({
      AccountID: '22222222-2222-4222-8222-222222222222',
      BackgroundSyncIntervalMinutes: 15,
    });

    controller.Destroy();
    host.remove();
  });

  it('respects admin min interval floor and shows paused state on ReauthRequired', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const controller = new MJInboxChannelRegistryController({
      IsOpen: true,
      ChannelTypes: [CHANNEL_TYPE_OUTLOOK],
      Accounts: [
        makeAccount({
          HealthStatus: 'ReauthRequired',
          NextBackgroundSyncAt: null,
          BackgroundSyncDefaultIntervalMinutes: 10,
          BackgroundSyncMinIntervalMinutes: 5,
          BackgroundSyncAllowUserOverride: true,
        }),
      ],
      OnUpdateAccountSyncPolicy: vi.fn(),
    });
    controller.Mount(host);

    const telemetry = host.querySelector('[data-testid="inbox-account-telemetry-22222222-2222-4222-8222-222222222222"]');
    expect(telemetry?.textContent ?? '').toContain('Paused (re-authentication required)');

    const btn1 = host.querySelector<HTMLButtonElement>('[data-testid="inbox-bg-sync-acct-22222222-2222-4222-8222-222222222222-1"]');
    expect(btn1?.disabled).toBe(true);
    const btn15 = host.querySelector<HTMLButtonElement>('[data-testid="inbox-bg-sync-acct-22222222-2222-4222-8222-222222222222-15"]');
    expect(btn15?.disabled).toBe(false);

    controller.Destroy();
    host.remove();
  });

  it('hides user interval override row when admin sets BackgroundSyncAllowUserOverride = false', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const controller = new MJInboxChannelRegistryController({
      IsOpen: true,
      ChannelTypes: [CHANNEL_TYPE_OUTLOOK],
      Accounts: [
        makeAccount({
          BackgroundSyncAllowUserOverride: false,
          BackgroundSyncDefaultIntervalMinutes: 10,
          BackgroundSyncMinIntervalMinutes: 5,
        }),
      ],
      OnUpdateAccountSyncPolicy: vi.fn(),
    });
    controller.Mount(host);

    const intervalRow = host.querySelector('[data-testid="inbox-bg-sync-interval-row-22222222-2222-4222-8222-222222222222"]');
    expect(intervalRow).toBeNull();

    controller.Destroy();
    host.remove();
  });
});
