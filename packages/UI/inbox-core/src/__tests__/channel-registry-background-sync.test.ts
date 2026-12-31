// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { MJInboxChannelRegistryController } from '../dom/channel-registry.controller.js';
import type { InboxAccountModel, InboxChannelTypeModel } from '../types/inbox-models.js';

const CHANNEL_TYPE_OUTLOOK = {
  ID: '11111111-1111-4111-8111-111111111111',
  Name: 'OutlookGraph',
  DisplayName: 'Microsoft Outlook',
  Category: 'FirstParty',
  AuthMode: 'UserConnectedAccount',
  DriverClass: 'OutlookGraph',
  Icon: 'fa-solid fa-envelope',
  IsActive: true,
  Capabilities: {
    Shape: 'Mail',
    SupportsRichHtml: true,
    SupportsThreads: true,
    SupportsAttachments: true,
    ReadStateMode: 'Bidirectional',
    CachePolicy: 'EncryptedBodyCache',
    ExternalAudienceAware: true,
    SupportsReactions: false,
    SupportsSnoozeFolderMirror: true,
    SupportsSourceTags: true,
  },
} satisfies InboxChannelTypeModel;

function makeAccount(overrides: Partial<InboxAccountModel> = {}): InboxAccountModel {
  return {
    ID: '22222222-2222-4222-8222-222222222222',
    ChannelTypeID: CHANNEL_TYPE_OUTLOOK.ID,
    ChannelTypeName: CHANNEL_TYPE_OUTLOOK.Name,
    DriverClass: CHANNEL_TYPE_OUTLOOK.DriverClass,
    Category: CHANNEL_TYPE_OUTLOOK.Category,
    DisplayLabel: 'Alice Work Mail',
    AddressOrHandle: 'alice@example.com',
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
    MaxSyncLookbackDays: 90,
    ...overrides,
  } satisfies InboxAccountModel;
}

describe('MJInboxChannelRegistryController background sync visibility & interval override (L02, L03)', () => {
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

  it('L02: shows Disabled when admin switch is off, allows clearing sub-minimum stored override, and surfaces failed interval save errors', async () => {
    const onUpdatePolicy = vi.fn().mockResolvedValue({
      Success: false,
      AccountID: '22222222-2222-4222-8222-222222222222',
      ErrorMessage: 'Organization policy temporarily unavailable.',
    });
    const host = document.createElement('div');
    document.body.appendChild(host);

    const controller = new MJInboxChannelRegistryController({
      IsOpen: true,
      ChannelTypes: [CHANNEL_TYPE_OUTLOOK],
      Accounts: [
        makeAccount({
          BackgroundSyncJobEnabled: false,
          BackgroundSyncIntervalMinutes: 1, // stored override below newly raised org min (5m)
          BackgroundSyncDefaultIntervalMinutes: 10,
          BackgroundSyncMinIntervalMinutes: 5,
          BackgroundSyncAllowUserOverride: true,
        }),
      ],
      OnUpdateAccountSyncPolicy: onUpdatePolicy,
    });
    controller.Mount(host);

    const telemetry = host.querySelector('[data-testid="inbox-account-telemetry-22222222-2222-4222-8222-222222222222"]');
    expect(telemetry?.textContent ?? '').toContain('Next sync: No scheduled sync for this account');

    // Clicking Default clears stored override even though 1m < 5m org min
    const defaultBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-bg-sync-acct-22222222-2222-4222-8222-222222222222-default"]');
    expect(defaultBtn?.getAttribute('aria-pressed')).toBe('false');
    defaultBtn!.click();
    await Promise.resolve();
    await Promise.resolve();

    expect(onUpdatePolicy).toHaveBeenCalledWith({
      AccountID: '22222222-2222-4222-8222-222222222222',
      BackgroundSyncIntervalMinutes: null,
    });
    const intervalErr = host.querySelector(
      '[data-testid="inbox-bg-sync-interval-row-22222222-2222-4222-8222-222222222222"] [data-testid="inbox-bg-sync-interval-error-22222222-2222-4222-8222-222222222222"]',
    );
    expect(intervalErr).not.toBeNull();
    expect(intervalErr?.textContent ?? '').toContain('Organization policy temporarily unavailable.');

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

  it('R2-L01: renders rejected Promise error directly beside the background sync interval control', async () => {
    const onUpdatePolicy = vi.fn().mockRejectedValue(new Error('Network timeout saving cadence'));
    const host = document.createElement('div');
    document.body.appendChild(host);

    const controller = new MJInboxChannelRegistryController({
      IsOpen: true,
      ChannelTypes: [CHANNEL_TYPE_OUTLOOK],
      Accounts: [makeAccount()],
      OnUpdateAccountSyncPolicy: onUpdatePolicy,
    });
    controller.Mount(host);

    const btn15 = host.querySelector<HTMLButtonElement>('[data-testid="inbox-bg-sync-acct-22222222-2222-4222-8222-222222222222-15"]');
    expect(btn15).not.toBeNull();
    btn15!.click();
    await Promise.resolve();
    await Promise.resolve();

    const intervalErr = host.querySelector(
      '[data-testid="inbox-bg-sync-interval-row-22222222-2222-4222-8222-222222222222"] [data-testid="inbox-bg-sync-interval-error-22222222-2222-4222-8222-222222222222"]',
    );
    expect(intervalErr).not.toBeNull();
    expect(intervalErr?.textContent ?? '').toContain('Network timeout saving cadence');

    controller.Destroy();
    host.remove();
  });
});
