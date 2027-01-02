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
  AddressOrHandle: 'alex.morgan@northstar.example',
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
  AddressOrHandle: 'alex.morgan@northstar.example',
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
  AddressOrHandle: 'Northstar Industrial · #engineering',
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
                { ID: 't1::ch-gen', Name: 'General', GroupID: 't1', GroupName: 'Northstar Industrial — All Staff' },
                { ID: 't1::ch-lead', Name: 'Leadership', GroupID: 't1', GroupName: 'Northstar Industrial — All Staff', IsPrivate: true },
                { ID: 't1::ch-bot', Name: 'Random & Social', GroupID: 't1', GroupName: 'Northstar Industrial — All Staff' },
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

    // Sticky footer Cancel with unsaved edits asks for confirmation first (Opus M1)
    (container.querySelector('[data-testid="inbox-channels-cancel-btn"]') as HTMLButtonElement).click();
    expect(ctrl.GetIsOpen()).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
    expect(container.querySelector('[data-testid="inbox-channels-footer-status"]')!.textContent).toContain(
      'Discard unsaved changes on 1 account?',
    );

    // Keep Editing returns cleanly without losing drafts
    (container.querySelector('[data-testid="inbox-channels-keep-editing"]') as HTMLButtonElement).click();
    expect(ctrl.GetIsOpen()).toBe(true);
    expect(container.querySelector('[data-testid="inbox-ch-checkbox-acct-teams-ch-t1::ch-gen"]')).not.toBeNull();

    // Cancel -> Discard Changes discards unsaved edits and closes modal
    (container.querySelector('[data-testid="inbox-channels-cancel-btn"]') as HTMLButtonElement).click();
    (container.querySelector('[data-testid="inbox-channels-confirm-discard"]') as HTMLButtonElement).click();
    expect(ctrl.GetIsOpen()).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);

    // Reopening restores original Off state (unsaved edits were discarded)
    ctrl.Open('active');
    await flushMicrotasks();
    expect(container.querySelector('[data-testid="inbox-ch-off-callout-acct-teams-ch"]')).not.toBeNull();

    ctrl.Destroy();
    container.remove();
  });

  it('Opus H1: blocks Close/Escape while multi-account save is in flight and saves every account from snapshot', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    let resolveFirstSave!: () => void;
    const savedIds: string[] = [];

    const ctrl = new MJInboxChannelRegistryController({
      IsOpen: true,
      ChannelTypes: CHANNEL_TYPES,
      Accounts: [TEAMS_CHANNELS_ACCOUNT, SLACK_ACCOUNT],
      OnListDiscoverableChannels: vi.fn(async (accountID: string) => ({
        Success: true,
        AccountID: accountID,
        Channels:
          accountID === 'acct-teams-ch'
            ? [{ ID: 't1::ch-gen', Name: 'General', GroupID: 't1', GroupName: 'Product' }]
            : [{ ID: 'C01ENG', Name: 'engineering', GroupID: 'W1', GroupName: 'Acme' }],
        Subscription:
          accountID === 'acct-teams-ch'
            ? TEAMS_CHANNELS_ACCOUNT.ChannelSubscription!
            : SLACK_ACCOUNT.ChannelSubscription!,
      })),
      OnUpdateChannelSubscription: vi.fn(async (req) => {
        savedIds.push(req.AccountID);
        if (savedIds.length === 1) {
          await new Promise<void>((resolve) => {
            resolveFirstSave = resolve;
          });
        }
        return { Success: true, AccountID: req.AccountID, Subscription: req.Subscription };
      }),
    });

    ctrl.Mount(container);
    await flushMicrotasks();

    // Dirty Teams account
    const tCb = container.querySelector('[data-testid="inbox-ch-checkbox-acct-teams-ch-t1::ch-gen"]') as HTMLInputElement;
    tCb.checked = false;
    tCb.dispatchEvent(new Event('change'));

    // Dirty Slack account
    (container.querySelector('[data-testid="inbox-account-row-acct-slack"]') as HTMLButtonElement).click();
    await flushMicrotasks();
    const sCb = container.querySelector('[data-testid="inbox-ch-checkbox-acct-slack-C01ENG"]') as HTMLInputElement;
    sCb.checked = false;
    sCb.dispatchEvent(new Event('change'));

    // Start Save Changes -> pause during first save and attempt programmatic Close() + Escape
    (container.querySelector('[data-testid="inbox-channels-save-btn"]') as HTMLButtonElement).click();
    await flushMicrotasks();

    ctrl.Close();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(ctrl.GetIsOpen()).toBe(true);

    // Finish first save -> second account MUST still save from snapshot!
    resolveFirstSave();
    await flushMicrotasks();
    await flushMicrotasks();

    expect(savedIds).toEqual(['acct-teams-ch', 'acct-slack']);
    expect(container.querySelector('[data-testid="inbox-channels-footer-status"]')!.textContent).toContain('All changes saved');

    ctrl.Destroy();
    container.remove();
  });

  it('Opus H3 & M1: Reconnect invalidates discovery cache on reopen and preserves sibling unsaved drafts', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const reconnectSpy = vi.fn();
    let teamsAttempts = 0;

    const listSpy = vi.fn(async (accountID: string) => {
      if (accountID === 'acct-teams-ch') {
        teamsAttempts++;
        if (teamsAttempts === 1) {
          return {
            Success: true,
            AccountID: accountID,
            Channels: [],
            Subscription: TEAMS_CHANNELS_ACCOUNT.ChannelSubscription!,
            AdminConsentRequired: true,
            MissingScopes: ['Team.ReadBasic.All', 'Channel.ReadBasic.All', 'ChannelMessage.Read.All'],
          };
        }
        return {
          Success: true,
          AccountID: accountID,
          Channels: [{ ID: 't1::ch-gen', Name: 'General', GroupID: 't1', GroupName: 'Engineering' }],
          Subscription: TEAMS_CHANNELS_ACCOUNT.ChannelSubscription!,
        };
      }
      return {
        Success: true,
        AccountID: accountID,
        Channels: [{ ID: 'C01ENG', Name: 'engineering', GroupID: 'W1', GroupName: 'Acme' }],
        Subscription: SLACK_ACCOUNT.ChannelSubscription!,
      };
    });

    const ctrl = new MJInboxChannelRegistryController({
      IsOpen: true,
      ChannelTypes: CHANNEL_TYPES,
      Accounts: [TEAMS_CHANNELS_ACCOUNT, SLACK_ACCOUNT],
      OnListDiscoverableChannels: listSpy,
      OnUpdateChannelSubscription: vi.fn(),
      OnReconnectAccount: reconnectSpy,
    });

    ctrl.Mount(container);
    await flushMicrotasks();

    // Teams is blocked: its mode controls are disabled (Opus M2)
    const teamsModeOffBtn = container.querySelector('[data-testid="inbox-ch-mode-acct-teams-ch-none"]') as HTMLButtonElement;
    expect(teamsModeOffBtn.disabled).toBe(true);

    // Edit Slack account, then switch back to blocked Teams account -> Save MUST still be enabled for Slack (Opus M2)!
    (container.querySelector('[data-testid="inbox-account-row-acct-slack"]') as HTMLButtonElement).click();
    await flushMicrotasks();
    const sCb = container.querySelector('[data-testid="inbox-ch-checkbox-acct-slack-C01ENG"]') as HTMLInputElement;
    sCb.checked = false;
    sCb.dispatchEvent(new Event('change'));

    (container.querySelector('[data-testid="inbox-account-row-acct-teams-ch"]') as HTMLButtonElement).click();
    expect((container.querySelector('[data-testid="inbox-channels-save-btn"]') as HTMLButtonElement).disabled).toBe(false);

    // Click Reconnect on Teams -> closes preserving Slack draft
    (container.querySelector('[data-testid="inbox-ch-reconnect-acct-teams-ch"]') as HTMLButtonElement).click();
    expect(reconnectSpy).toHaveBeenCalledTimes(1);
    expect(ctrl.GetIsOpen()).toBe(false);

    // Reopen modal after OAuth -> Teams discovery runs again automatically, warning gone, Slack draft still intact!
    ctrl.Open('active');
    await flushMicrotasks();
    expect(teamsAttempts).toBe(2);
    expect(container.querySelector('[data-testid="inbox-channel-sub-notice-acct-teams-ch"]')).toBeNull();
    expect(container.querySelector('[data-testid="inbox-ch-checkbox-acct-teams-ch-t1::ch-gen"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="inbox-channels-footer-status"]')!.textContent).toContain(
      'Unsaved changes on Slack Workspace',
    );

    ctrl.Destroy();
    container.remove();
  });

  it('Opus M3, M4 & partial save: preserves search focus across Update(), tracks per-account loading spinners without duplicate fetches, and retains failed account errors', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    let resolveTeamsDiscovery!: (val: {
      Success: boolean;
      AccountID: string;
      Channels: Array<{ ID: string; Name: string; GroupID: string; GroupName: string }>;
      Subscription: ChannelSubscriptionConfig;
    }) => void;

    const listSpy = vi.fn((accountID: string) => {
      if (accountID === 'acct-teams-ch') {
        return new Promise<any>((resolve) => {
          resolveTeamsDiscovery = resolve;
        });
      }
      return Promise.resolve({
        Success: true,
        AccountID: accountID,
        Channels: [{ ID: 'C01ENG', Name: 'engineering', GroupID: 'W1', GroupName: 'Acme' }],
        Subscription: SLACK_ACCOUNT.ChannelSubscription!,
      });
    });

    const saveSpy = vi.fn(async (req: { AccountID: string; Subscription: ChannelSubscriptionConfig }) => {
      if (req.AccountID === 'acct-teams-ch') {
        return { Success: false, AccountID: req.AccountID, ErrorMessage: 'Teams write throttled' };
      }
      return { Success: true, AccountID: req.AccountID, Subscription: req.Subscription };
    });

    const ctrl = new MJInboxChannelRegistryController({
      IsOpen: true,
      ChannelTypes: CHANNEL_TYPES,
      Accounts: [TEAMS_CHANNELS_ACCOUNT, SLACK_ACCOUNT],
      OnListDiscoverableChannels: listSpy,
      OnUpdateChannelSubscription: saveSpy,
    });

    ctrl.Mount(container);

    // M4: Teams is loading -> switch to Slack -> switch back to Teams -> spinner still shown & only 1 Teams fetch!
    expect(container.querySelector('[data-testid="inbox-ch-loading-acct-teams-ch"]')).not.toBeNull();
    (container.querySelector('[data-testid="inbox-account-row-acct-slack"]') as HTMLButtonElement).click();
    await flushMicrotasks();
    (container.querySelector('[data-testid="inbox-account-row-acct-teams-ch"]') as HTMLButtonElement).click();

    expect(container.querySelector('[data-testid="inbox-ch-loading-acct-teams-ch"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="inbox-ch-empty-acct-teams-ch"]')).toBeNull();
    expect(listSpy.mock.calls.filter(([id]) => id === 'acct-teams-ch')).toHaveLength(1);

    // Resolve Teams discovery
    resolveTeamsDiscovery({
      Success: true,
      AccountID: 'acct-teams-ch',
      Channels: [
        { ID: 't1::ch-gen', Name: 'General', GroupID: 't1', GroupName: 'Product' },
        { ID: 't1::ch-alerts', Name: 'Alerts', GroupID: 't1', GroupName: 'Product' },
      ],
      Subscription: TEAMS_CHANNELS_ACCOUNT.ChannelSubscription!,
    });
    await flushMicrotasks();

    // M3: Focus search input, type, move caret, trigger full ctrl.Update() -> focus & caret preserved!
    const search = container.querySelector('[data-testid="inbox-ch-search-acct-teams-ch"]') as HTMLInputElement;
    search.focus();
    search.value = 'ale';
    search.dispatchEvent(new Event('input'));
    search.setSelectionRange(2, 2);

    ctrl.Update({ Accounts: [TEAMS_CHANNELS_ACCOUNT, SLACK_ACCOUNT] });
    const searchAfterUpdate = container.querySelector('[data-testid="inbox-ch-search-acct-teams-ch"]') as HTMLInputElement;
    expect(document.activeElement).toBe(searchAfterUpdate);
    expect(searchAfterUpdate.value).toBe('ale');
    expect(searchAfterUpdate.selectionStart).toBe(2);

    // Partial save failure: edit both Teams & Slack -> Slack succeeds, Teams keeps error + dirty state
    const alertCb = container.querySelector('[data-testid="inbox-ch-checkbox-acct-teams-ch-t1::ch-alerts"]') as HTMLInputElement;
    alertCb.checked = false;
    alertCb.dispatchEvent(new Event('change'));
    (container.querySelector('[data-testid="inbox-account-row-acct-slack"]') as HTMLButtonElement).click();
    const slackCb = container.querySelector('[data-testid="inbox-ch-checkbox-acct-slack-C01ENG"]') as HTMLInputElement;
    slackCb.checked = false;
    slackCb.dispatchEvent(new Event('change'));

    (container.querySelector('[data-testid="inbox-channels-save-btn"]') as HTMLButtonElement).click();
    await flushMicrotasks();

    expect(saveSpy).toHaveBeenCalledTimes(2);
    // Teams still dirty with error; Slack cleared
    (container.querySelector('[data-testid="inbox-account-row-acct-teams-ch"]') as HTMLButtonElement).click();
    expect(container.querySelector('[data-testid="inbox-channel-save-error-acct-teams-ch"]')?.textContent).toContain(
      'Teams write throttled',
    );
    expect(container.querySelector('[data-testid="inbox-channels-footer-status"]')!.textContent).toContain(
      'Unsaved changes on Teams Channels',
    );

    ctrl.Destroy();
    container.remove();
  });

  it('Opus R2 M1: global Escape / Close() while modal is hidden after Connect/Reconnect (and detached folder flyout close) preserves unsaved drafts', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const onConnect = vi.fn();
    const onClose = vi.fn();

    const ctrl = new MJInboxChannelRegistryController({
      IsOpen: true,
      ChannelTypes: CHANNEL_TYPES,
      Accounts: [SLACK_ACCOUNT, OUTLOOK_ACCOUNT],
      OnConnectAccount: onConnect,
      OnClose: onClose,
      OnListDiscoverableChannels: vi.fn(async (accountID: string) => ({
        Success: true,
        AccountID: accountID,
        Channels: [{ ID: 'C01ENG', Name: 'engineering', GroupID: 'W1', GroupName: 'Acme' }],
        Subscription: SLACK_ACCOUNT.ChannelSubscription!,
      })),
      OnListAccountFolders: vi.fn(async () => ({
        Success: true,
        Folders: [{ ID: 'inbox', Name: 'Inbox', DisplayName: 'Inbox', IsSystemFolder: true }],
        IncludedFolders: ['Inbox'],
      })),
      OnUpdateChannelSubscription: vi.fn(),
    });

    ctrl.Mount(container);
    await flushMicrotasks();

    // Edit Slack checkbox -> dirty draft created
    const slackCb = container.querySelector('[data-testid="inbox-ch-checkbox-acct-slack-C01ENG"]') as HTMLInputElement;
    slackCb.checked = false;
    slackCb.dispatchEvent(new Event('change'));
    expect(container.querySelector('[data-testid="inbox-channels-footer-status"]')!.textContent).toContain(
      'Unsaved changes on Slack Workspace',
    );

    // Click "+ Connect Account" -> hides modal while preserving drafts
    (container.querySelector('[data-testid="inbox-channels-header-connect-btn"]') as HTMLButtonElement).click();
    expect(onConnect).toHaveBeenCalledTimes(1);
    expect(ctrl.GetIsOpen()).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);

    // Global workspace Escape calls ctrl.Close() while modal is closed -> MUST be a no-op!
    ctrl.Close();
    expect(onClose).toHaveBeenCalledTimes(1);

    // Opening and closing detached Outlook folder flyout MUST NOT wipe preserved Slack draft
    const anchor = document.createElement('button');
    document.body.appendChild(anchor);
    ctrl.OpenFolders(OUTLOOK_ACCOUNT, anchor);
    await flushMicrotasks();
    ctrl.Close(true);
    anchor.remove();

    // Reopen modal -> Slack unsaved draft is STILL preserved!
    ctrl.Open('active');
    await flushMicrotasks();
    expect(container.querySelector('[data-testid="inbox-channels-footer-status"]')!.textContent).toContain(
      'Unsaved changes on Slack Workspace',
    );

    ctrl.Destroy();
    container.remove();
  });
});
