// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { MJInboxChannelRegistryController } from '../channel-registry.controller.js';
import type { InboxAccountModel, InboxChannelTypeModel } from '../../types/inbox-models.js';
import type { ChannelSubscriptionConfig } from '../../engines/channel-subscription.engine.js';

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

const OUTLOOK_ACCOUNT: InboxAccountModel = {
  ID: 'acct-outlook',
  ChannelTypeID: 'ct-outlook',
  ChannelTypeName: 'OutlookGraph',
  DriverClass: 'OutlookGraph',
  Category: 'FirstParty',
  DisplayLabel: 'Microsoft Outlook',
  AddressOrHandle: 'amith@bluecypress.io',
  AccountScope: 'Personal',
  HealthStatus: 'Healthy',
  IsActive: true,
  SyncLookbackDays: 30,
  MaxSyncLookbackDays: 365,
  BackgroundSyncDefaultIntervalMinutes: 5,
  BackgroundSyncAllowUserOverride: true,
  BackgroundSyncJobEnabled: true,
};

const TEAMS_CHANNELS_ACCOUNT: InboxAccountModel = {
  ID: 'acct-teams-ch',
  ChannelTypeID: 'ct-teams-ch',
  ChannelTypeName: 'TeamsDelegatedChannels',
  DriverClass: 'TeamsDelegatedChannels',
  Category: 'FirstParty',
  DisplayLabel: 'Teams Channels',
  AddressOrHandle: 'amith@bluecypress.io',
  AccountScope: 'Personal',
  HealthStatus: 'Healthy',
  IsActive: true,
  ChannelSubscription: {
    Mode: 'all_except_suppressed',
    SuppressedChannelIDs: [],
    SelectedChannelIDs: [],
    FilterMode: 'all_messages',
  },
};

const SLACK_ACCOUNT: InboxAccountModel = {
  ID: 'acct-slack',
  ChannelTypeID: 'ct-slack',
  ChannelTypeName: 'Slack',
  DriverClass: 'Slack',
  Category: 'FirstParty',
  DisplayLabel: 'Slack Workspace',
  AddressOrHandle: 'Blue Cypress · #engineering',
  AccountScope: 'Personal',
  HealthStatus: 'Healthy',
  IsActive: true,
  ChannelSubscription: {
    Mode: 'selected_only',
    SuppressedChannelIDs: [],
    SelectedChannelIDs: ['C01ENG'],
    FilterMode: 'mentions_and_participating',
  },
};

const CHANNEL_TYPES: InboxChannelTypeModel[] = [];

describe('MJInboxChannelRegistryController — Master-Detail Connected Accounts & Channels Redesign', () => {
  it('State 1 (Active Channels Picker): selects accounts in left rail, toggles channels & bulk actions, updates sticky footer status, and persists without ResetCursor', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const savedReqs: Array<Record<string, unknown>> = [];

    const ctrl = new MJInboxChannelRegistryController({
      IsOpen: true,
      ChannelTypes: CHANNEL_TYPES,
      Accounts: [TEAMS_CHANNELS_ACCOUNT, SLACK_ACCOUNT, OUTLOOK_ACCOUNT],
      OnListDiscoverableChannels: vi.fn(async (accountID: string) => ({
        Success: true,
        AccountID: accountID,
        Channels:
          accountID === 'acct-teams-ch'
            ? [
                { ID: 't1::ch-gen', Name: 'General', GroupID: 't1', GroupName: 'Blue Cypress — All Staff' },
                { ID: 't1::ch-lead', Name: 'Leadership', GroupID: 't1', GroupName: 'Blue Cypress — All Staff', IsPrivate: true },
                { ID: 't1::ch-bot', Name: 'Random & Social', GroupID: 't1', GroupName: 'Blue Cypress — All Staff' },
              ]
            : [
                { ID: 'C01ENG', Name: 'engineering', GroupID: 'W1', GroupName: 'Acme Slack' },
                { ID: 'C02OPS', Name: 'ops', GroupID: 'W1', GroupName: 'Acme Slack', IsPrivate: true, IsShared: true },
              ],
        Subscription:
          accountID === 'acct-teams-ch'
            ? TEAMS_CHANNELS_ACCOUNT.ChannelSubscription!
            : SLACK_ACCOUNT.ChannelSubscription!,
      })),
      OnUpdateChannelSubscription: vi.fn(async (req) => {
        savedReqs.push({ ...req });
        return { Success: true, AccountID: req.AccountID, Subscription: req.Subscription };
      }),
    });

    ctrl.Mount(container);
    await flushMicrotasks();

    // No awkward mid-card Save Channels / Cancel buttons inside the picker card
    expect(container.querySelector('[data-testid="inbox-save-channels-acct-teams-ch"]')).toBeNull();
    expect(container.querySelector('[data-testid="inbox-cancel-channels-acct-teams-ch"]')).toBeNull();

    // Sticky footer starts clean
    const footerStatus = container.querySelector('[data-testid="inbox-channels-footer-status"]')!;
    const footerSave = container.querySelector('[data-testid="inbox-channels-save-btn"]') as HTMLButtonElement;
    expect(footerStatus.textContent).toContain('All changes saved');
    expect(footerSave.disabled).toBe(true);

    // Uncheck Random & Social -> shows Suppressed tag and activates sticky footer dirty indicator
    const botCb = container.querySelector('[data-testid="inbox-ch-checkbox-acct-teams-ch-t1::ch-bot"]') as HTMLInputElement;
    expect(botCb.checked).toBe(true);
    botCb.checked = false;
    botCb.dispatchEvent(new Event('change'));

    expect(container.textContent).toContain('Suppressed');
    expect(container.textContent).toContain('Private');
    expect(container.querySelector('[data-testid="inbox-channels-footer-status"]')!.textContent).toContain(
      'Unsaved changes on Teams Channels (2 of 3 channels included)',
    );
    expect((container.querySelector('[data-testid="inbox-channels-save-btn"]') as HTMLButtonElement).disabled).toBe(false);

    // Switch filter mode
    const mentionsBtn = container.querySelector('[data-testid="inbox-ch-filter-acct-teams-ch-mentions_and_participating"]') as HTMLButtonElement;
    mentionsBtn.click();

    // Save via Sticky Modal Footer
    (container.querySelector('[data-testid="inbox-channels-save-btn"]') as HTMLButtonElement).click();
    await flushMicrotasks();

    expect(savedReqs).toHaveLength(1);
    expect(savedReqs[0]!['AccountID']).toBe('acct-teams-ch');
    expect(savedReqs[0]!['ResetCursor']).toBeUndefined();
    expect(savedReqs[0]!['Subscription']).toEqual({
      Mode: 'all_except_suppressed',
      SuppressedChannelIDs: ['t1::ch-bot'],
      SelectedChannelIDs: [],
      FilterMode: 'mentions_and_participating',
    });
    expect(container.querySelector('[data-testid="inbox-channels-footer-status"]')!.textContent).toContain('All changes saved');

    // Switch to Slack account in Left Rail -> auto-loads Slack channels in selected_only mode
    (container.querySelector('[data-testid="inbox-account-row-acct-slack"]') as HTMLButtonElement).click();
    await flushMicrotasks();

    const opsCb = container.querySelector('[data-testid="inbox-ch-checkbox-acct-slack-C02OPS"]') as HTMLInputElement;
    expect(opsCb.checked).toBe(false);
    opsCb.checked = true;
    opsCb.dispatchEvent(new Event('change'));
    expect(container.textContent).toContain('Shared');

    // Bulk Suppress/Clear all and Select all work
    (container.querySelector('[data-testid="inbox-ch-suppress-all-acct-slack"]') as HTMLButtonElement).click();
    expect((container.querySelector('[data-testid="inbox-ch-checkbox-acct-slack-C02OPS"]') as HTMLInputElement).checked).toBe(false);
    (container.querySelector('[data-testid="inbox-ch-select-all-acct-slack"]') as HTMLButtonElement).click();
    expect((container.querySelector('[data-testid="inbox-ch-checkbox-acct-slack-C02OPS"]') as HTMLInputElement).checked).toBe(true);

    (container.querySelector('[data-testid="inbox-channels-save-btn"]') as HTMLButtonElement).click();
    await flushMicrotasks();

    expect(savedReqs).toHaveLength(2);
    expect((savedReqs[1]!['Subscription'] as ChannelSubscriptionConfig).SelectedChannelIDs).toEqual(['C01ENG', 'C02OPS']);

    ctrl.Destroy();
    container.remove();
  });

  it('preserves search input element and focus while filtering channels in place', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);

    const ctrl = new MJInboxChannelRegistryController({
      IsOpen: true,
      ChannelTypes: CHANNEL_TYPES,
      Accounts: [TEAMS_CHANNELS_ACCOUNT],
      OnListDiscoverableChannels: vi.fn(async (accountID: string) => ({
        Success: true,
        AccountID: accountID,
        Channels: [
          { ID: 't1::ch-gen', Name: 'General', GroupID: 't1', GroupName: 'Product' },
          { ID: 't1::ch-bot', Name: 'CI Build Alerts', GroupID: 't1', GroupName: 'Product' },
        ],
        Subscription: TEAMS_CHANNELS_ACCOUNT.ChannelSubscription!,
      })),
      OnUpdateChannelSubscription: vi.fn(async (req) => ({
        Success: true,
        AccountID: req.AccountID,
        Subscription: req.Subscription,
      })),
    });

    ctrl.Mount(container);
    await flushMicrotasks();

    const searchInput = container.querySelector('[data-testid="inbox-ch-search-acct-teams-ch"]') as HTMLInputElement;
    expect(searchInput).toBeTruthy();
    searchInput.focus();
    expect(document.activeElement).toBe(searchInput);

    searchInput.value = 'alerts';
    searchInput.dispatchEvent(new Event('input'));

    const searchAfter = container.querySelector('[data-testid="inbox-ch-search-acct-teams-ch"]') as HTMLInputElement;
    expect(searchAfter).toBe(searchInput);
    expect(document.activeElement).toBe(searchInput);
    expect(container.querySelector('[data-testid="inbox-ch-checkbox-acct-teams-ch-t1::ch-gen"]')).toBeNull();
    expect(container.querySelector('[data-testid="inbox-ch-checkbox-acct-teams-ch-t1::ch-bot"]')).toBeTruthy();

    ctrl.Destroy();
    container.remove();
  });

  it('State 2 (Missing OAuth Scopes Error State): displays exact missing scope chips, Reauth badges, triggers OnReconnectAccount, and retries discovery', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const reconnectSpy = vi.fn();
    let attempt = 0;

    const listSpy = vi.fn(async (accountID: string) => {
      attempt++;
      if (attempt === 1) {
        return {
          Success: true,
          AccountID: accountID,
          Channels: [],
          Subscription: TEAMS_CHANNELS_ACCOUNT.ChannelSubscription!,
          AdminConsentRequired: true,
          MissingScopes: ['Team.ReadBasic.All', 'Channel.ReadBasic.All', 'ChannelMessage.Read.All'],
          WarningMessage:
            'Your Microsoft 365 token does not include delegated Teams channel permissions.',
        };
      }
      return {
        Success: true,
        AccountID: accountID,
        Channels: [{ ID: 't1::ch-gen', Name: 'General', GroupID: 't1', GroupName: 'Engineering' }],
        Subscription: TEAMS_CHANNELS_ACCOUNT.ChannelSubscription!,
      };
    });

    const ctrl = new MJInboxChannelRegistryController({
      IsOpen: true,
      ChannelTypes: CHANNEL_TYPES,
      Accounts: [TEAMS_CHANNELS_ACCOUNT],
      OnListDiscoverableChannels: listSpy,
      OnUpdateChannelSubscription: vi.fn(),
      OnReconnectAccount: reconnectSpy,
    });

    ctrl.Mount(container);
    await flushMicrotasks();

    // Missing scopes callout displays all 3 exact scope chips
    const notice = container.querySelector('[data-testid="inbox-channel-sub-notice-acct-teams-ch"]')!;
    expect(notice).not.toBeNull();
    expect(notice.textContent).toContain('Team.ReadBasic.All');
    expect(notice.textContent).toContain('Channel.ReadBasic.All');
    expect(notice.textContent).toContain('ChannelMessage.Read.All');

    // Rail badge, hero pill, tab badge, and footer status all reflect permissions needed
    expect(container.querySelector('[data-testid="inbox-account-badges-acct-teams-ch"]')!.textContent).toContain('Reauth required');
    expect(container.querySelector('[data-testid="inbox-ca-hero-status-acct-teams-ch"]')!.textContent).toContain('Permissions needed');
    expect(container.querySelector('[data-testid="inbox-detail-tab-channels-badge"]')!.textContent).toBe('!');
    expect(container.querySelector('[data-testid="inbox-channels-footer-status"]')!.textContent).toContain(
      'Reconnect required before channel preferences can be saved.',
    );

    // Permissions & Health tab also shows missing scope chips + reconnect button
    (container.querySelector('[data-testid="inbox-detail-tab-permissions"]') as HTMLButtonElement).click();
    const permPanel = container.querySelector('[data-testid="inbox-permissions-panel-acct-teams-ch"]')!;
    expect(permPanel.textContent).toContain('Team.ReadBasic.All');
    expect(permPanel.textContent).toContain('ChannelMessage.Read.All');

    // Switch back to Channels tab and test Retry Discovery -> recovers cleanly
    (container.querySelector('[data-testid="inbox-detail-tab-channels"]') as HTMLButtonElement).click();
    (container.querySelector('[data-testid="inbox-ch-retry-acct-teams-ch"]') as HTMLButtonElement).click();
    await flushMicrotasks();

    expect(listSpy).toHaveBeenCalledTimes(2);
    expect(container.querySelector('[data-testid="inbox-channel-sub-notice-acct-teams-ch"]')).toBeNull();
    expect(container.querySelector('[data-testid="inbox-ch-checkbox-acct-teams-ch-t1::ch-gen"]')).not.toBeNull();

    // Test one-click Reconnect & Grant Permissions callback
    const ctrl2 = new MJInboxChannelRegistryController({
      IsOpen: true,
      ChannelTypes: CHANNEL_TYPES,
      Accounts: [TEAMS_CHANNELS_ACCOUNT],
      OnListDiscoverableChannels: vi.fn(async (accountID: string) => ({
        Success: true,
        AccountID: accountID,
        Channels: [],
        Subscription: TEAMS_CHANNELS_ACCOUNT.ChannelSubscription!,
        AdminConsentRequired: true,
        MissingScopes: ['Team.ReadBasic.All', 'Channel.ReadBasic.All', 'ChannelMessage.Read.All'],
      })),
      OnReconnectAccount: reconnectSpy,
    });
    const container2 = document.createElement('div');
    document.body.appendChild(container2);
    ctrl2.Mount(container2);
    await flushMicrotasks();

    (container2.querySelector('[data-testid="inbox-ch-reconnect-acct-teams-ch"]') as HTMLButtonElement).click();
    expect(reconnectSpy).toHaveBeenCalledTimes(1);
    expect(reconnectSpy).toHaveBeenCalledWith(TEAMS_CHANNELS_ACCOUNT, [
      'Team.ReadBasic.All',
      'Channel.ReadBasic.All',
      'ChannelMessage.Read.All',
    ]);
    expect(ctrl2.GetIsOpen()).toBe(false);

    ctrl.Destroy();
    ctrl2.Destroy();
    container.remove();
    container2.remove();
  });

  it('State 3 (Channel sync mode: Off Empty State): renders info callout, Enable All Channels CTA, and sticky footer Cancel discards unsaved edits', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const onClose = vi.fn();

    const offAccount: InboxAccountModel = {
      ...TEAMS_CHANNELS_ACCOUNT,
      ChannelSubscription: {
        Mode: 'none',
        SuppressedChannelIDs: [],
        SelectedChannelIDs: [],
        FilterMode: 'all_messages',
      },
    };

    const ctrl = new MJInboxChannelRegistryController({
      IsOpen: true,
      ChannelTypes: CHANNEL_TYPES,
      Accounts: [offAccount],
      OnClose: onClose,
      OnListDiscoverableChannels: vi.fn(async (accountID: string) => ({
        Success: true,
        AccountID: accountID,
        Channels: [
          { ID: 't1::ch-gen', Name: 'General', GroupID: 't1', GroupName: 'All Staff' },
          { ID: 't1::ch-eng', Name: 'Engineering', GroupID: 't1', GroupName: 'All Staff' },
        ],
        Subscription: offAccount.ChannelSubscription!,
      })),
      OnUpdateChannelSubscription: vi.fn(),
    });

    ctrl.Mount(container);
    await flushMicrotasks();

    // Renders crystal-clear info callout (not two blank lines!)
    const offCallout = container.querySelector('[data-testid="inbox-ch-off-callout-acct-teams-ch"]')!;
    expect(offCallout).not.toBeNull();
    expect(offCallout.textContent).toContain('Teams Channels syncing is currently turned off');
    expect(container.querySelector('[data-testid="inbox-detail-tab-channels-badge"]')!.textContent).toBe('Off');
    expect(container.querySelector('[data-testid="inbox-channels-footer-status"]')!.textContent).toContain(
      'All changes saved · Teams Channels sync is off',
    );

    // Clicking "Enable All Channels & Customize" switches to all_except_suppressed and shows picker
    (container.querySelector('[data-testid="inbox-ch-enable-all-acct-teams-ch"]') as HTMLButtonElement).click();
    expect(container.querySelector('[data-testid="inbox-ch-off-callout-acct-teams-ch"]')).toBeNull();
    expect(container.querySelector('[data-testid="inbox-ch-checkbox-acct-teams-ch-t1::ch-gen"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="inbox-channels-footer-status"]')!.textContent).toContain(
      'Unsaved changes on Teams Channels (2 of 2 channels included)',
    );

    // Sticky footer Cancel discards unsaved edits and closes modal
    (container.querySelector('[data-testid="inbox-channels-cancel-btn"]') as HTMLButtonElement).click();
    expect(ctrl.GetIsOpen()).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);

    // Reopening restores original Off state (unsaved edits were discarded)
    ctrl.Open('active');
    expect(container.querySelector('[data-testid="inbox-ch-off-callout-acct-teams-ch"]')).not.toBeNull();

    ctrl.Destroy();
    container.remove();
  });
});
