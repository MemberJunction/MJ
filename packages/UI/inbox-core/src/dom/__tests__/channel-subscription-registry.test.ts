// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { MJInboxChannelRegistryController } from '../channel-registry.controller.js';
import type { InboxAccountModel, InboxChannelTypeModel } from '../../types/inbox-models.js';
import type { ChannelSubscriptionConfig } from '../../engines/channel-subscription.engine.js';

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

const TEAMS_CHANNELS_ACCOUNT: InboxAccountModel = {
  ID: 'acct-teams-ch',
  ChannelTypeID: 'ct-teams-ch',
  ChannelTypeName: 'TeamsDelegatedChannels',
  DriverClass: 'TeamsDelegatedChannels',
  Category: 'FirstParty',
  DisplayLabel: 'Alice — Teams Channels',
  AddressOrHandle: 'alice@contoso.com',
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
  DisplayLabel: 'Acme Slack',
  AddressOrHandle: 'alice@contoso.com',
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

describe('MJInboxChannelRegistryController — Channel Subscription Picker', () => {
  it('opens channel picker for TeamsDelegatedChannels and Slack accounts, toggles suppress/selected lists, and persists updates', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const savedReqs: Array<{ AccountID: string; Subscription: ChannelSubscriptionConfig }> = [];

    const ctrl = new MJInboxChannelRegistryController({
      IsOpen: true,
      ChannelTypes: CHANNEL_TYPES,
      Accounts: [TEAMS_CHANNELS_ACCOUNT, SLACK_ACCOUNT],
      OnListDiscoverableChannels: vi.fn(async (accountID: string) => ({
        Success: true,
        AccountID: accountID,
        Channels:
          accountID === 'acct-teams-ch'
            ? [
                { ID: 't1::ch-gen', Name: 'General', GroupID: 't1', GroupName: 'Product' },
                { ID: 't1::ch-bot', Name: 'Bot Spam', GroupID: 't1', GroupName: 'Product' },
              ]
            : [
                { ID: 'C01ENG', Name: 'engineering', GroupID: 'W1', GroupName: 'Acme' },
                { ID: 'C02OPS', Name: 'ops', GroupID: 'W1', GroupName: 'Acme', IsPrivate: true },
              ],
        Subscription:
          accountID === 'acct-teams-ch'
            ? TEAMS_CHANNELS_ACCOUNT.ChannelSubscription!
            : SLACK_ACCOUNT.ChannelSubscription!,
      })),
      OnUpdateChannelSubscription: vi.fn(async (req) => {
        savedReqs.push({ AccountID: req.AccountID, Subscription: req.Subscription });
        return { Success: true, AccountID: req.AccountID, Subscription: req.Subscription };
      }),
    });

    ctrl.Mount(container);

    const teamsBtn = container.querySelector('[data-testid="inbox-channels-acct-acct-teams-ch"]') as HTMLButtonElement;
    expect(teamsBtn).toBeTruthy();
    teamsBtn.click();
    await flushMicrotasks();

    const botCb = container.querySelector('[data-testid="inbox-ch-checkbox-acct-teams-ch-t1::ch-bot"]') as HTMLInputElement;
    expect(botCb.checked).toBe(true);
    botCb.checked = false;
    botCb.dispatchEvent(new Event('change'));

    const mentionsBtn = container.querySelector('[data-testid="inbox-ch-filter-acct-teams-ch-mentions_and_participating"]') as HTMLButtonElement;
    mentionsBtn.click();

    const saveBtn = container.querySelector('[data-testid="inbox-save-channels-acct-teams-ch"]') as HTMLButtonElement;
    saveBtn.click();
    await flushMicrotasks();

    expect(savedReqs).toHaveLength(1);
    expect(savedReqs[0]!.AccountID).toBe('acct-teams-ch');
    expect(savedReqs[0]!.Subscription).toEqual({
      Mode: 'all_except_suppressed',
      SuppressedChannelIDs: ['t1::ch-bot'],
      SelectedChannelIDs: [],
      FilterMode: 'mentions_and_participating',
    });

    // Now test Slack selected_only mode
    const slackBtn = container.querySelector('[data-testid="inbox-channels-acct-acct-slack"]') as HTMLButtonElement;
    slackBtn.click();
    await flushMicrotasks();

    const opsCb = container.querySelector('[data-testid="inbox-ch-checkbox-acct-slack-C02OPS"]') as HTMLInputElement;
    expect(opsCb.checked).toBe(false);
    opsCb.checked = true;
    opsCb.dispatchEvent(new Event('change'));

    const saveSlackBtn = container.querySelector('[data-testid="inbox-save-channels-acct-slack"]') as HTMLButtonElement;
    saveSlackBtn.click();
    await flushMicrotasks();

    expect(savedReqs).toHaveLength(2);
    expect(savedReqs[1]!.Subscription.SelectedChannelIDs).toEqual(['C01ENG', 'C02OPS']);

    ctrl.Destroy();
    container.remove();
  });

  it('preserves search input element and focus while filtering channels in place and omits ResetCursor on save', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const rawSavedReqs: Array<Record<string, unknown>> = [];

    const ctrl = new MJInboxChannelRegistryController({
      IsOpen: true,
      ChannelTypes: CHANNEL_TYPES,
      Accounts: [TEAMS_CHANNELS_ACCOUNT],
      OnListDiscoverableChannels: vi.fn(async (accountID: string) => ({
        Success: true,
        AccountID: accountID,
        Channels: [
          { ID: 't1::ch-gen', Name: 'General', GroupID: 't1', GroupName: 'Product' },
          { ID: 't1::ch-bot', Name: 'Bot Spam', GroupID: 't1', GroupName: 'Product' },
        ],
        Subscription: TEAMS_CHANNELS_ACCOUNT.ChannelSubscription!,
      })),
      OnUpdateChannelSubscription: vi.fn(async (req) => {
        rawSavedReqs.push({ ...req });
        return { Success: true, AccountID: req.AccountID, Subscription: req.Subscription };
      }),
    });

    ctrl.Mount(container);
    (container.querySelector('[data-testid="inbox-channels-acct-acct-teams-ch"]') as HTMLButtonElement).click();
    await flushMicrotasks();

    const searchInput = container.querySelector('[data-testid="inbox-ch-search-acct-teams-ch"]') as HTMLInputElement;
    expect(searchInput).toBeTruthy();
    searchInput.focus();
    expect(document.activeElement).toBe(searchInput);

    // Typing filters the list in place without rebuilding the search input or dropping focus (Opus H6)
    searchInput.value = 'bot';
    searchInput.dispatchEvent(new Event('input'));

    const searchAfter = container.querySelector('[data-testid="inbox-ch-search-acct-teams-ch"]') as HTMLInputElement;
    expect(searchAfter).toBe(searchInput);
    expect(document.activeElement).toBe(searchInput);
    expect(container.querySelector('[data-testid="inbox-ch-checkbox-acct-teams-ch-t1::ch-gen"]')).toBeNull();
    expect(container.querySelector('[data-testid="inbox-ch-checkbox-acct-teams-ch-t1::ch-bot"]')).toBeTruthy();

    // Saving does not force ResetCursor=true (Opus M7)
    (container.querySelector('[data-testid="inbox-save-channels-acct-acct-teams-ch"], [data-testid="inbox-save-channels-acct-teams-ch"]') as HTMLButtonElement).click();
    await flushMicrotasks();

    expect(rawSavedReqs).toHaveLength(1);
    expect(rawSavedReqs[0]!['ResetCursor']).toBeUndefined();

    ctrl.Destroy();
    container.remove();
  });
});
