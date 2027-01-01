// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, RemoteOpResult } from '@memberjunction/core';
import type { ChannelSubscriptionConfig, InboxDiscoverableChannelModel } from '@memberjunction/inbox-core';
import { RenderComponentFixture } from '@memberjunction/ng-test-utils';
import { MJInboxChannelSubscriptionPickerComponent } from './mj-inbox-channel-subscription-picker.component';

const ACCT_ID = '22222222-2222-4222-8222-222222222221';

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function createMockProvider(options: {
  Channels?: InboxDiscoverableChannelModel[];
  Subscription?: ChannelSubscriptionConfig;
  AdminConsentRequired?: boolean;
  MissingScopes?: string[];
  WarningMessage?: string;
  SaveError?: string;
} = {}) {
  const savedPayloads: Array<Record<string, unknown>> = [];
  const defaultSub: ChannelSubscriptionConfig = options.Subscription ?? {
    Mode: 'all_except_suppressed',
    SuppressedChannelIDs: [],
    SelectedChannelIDs: [],
    FilterMode: 'all_messages',
  };
  const routeSpy = vi.fn(
    async (key: string, input?: Record<string, unknown>): Promise<RemoteOpResult<unknown>> => {
      if (key === 'Inbox.ListDiscoverableChannels') {
        return {
          Success: true,
          Output: {
            Success: true,
            AccountID: ACCT_ID,
            ChannelsJSON: JSON.stringify(options.Channels ?? []),
            SubscriptionJSON: JSON.stringify(defaultSub),
            ...(options.AdminConsentRequired ? { AdminConsentRequired: true } : {}),
            ...(options.MissingScopes ? { MissingScopesJSON: JSON.stringify(options.MissingScopes) } : {}),
            ...(options.WarningMessage ? { WarningMessage: options.WarningMessage } : {}),
          },
        };
      }
      if (key === 'Inbox.UpdateChannelSubscription') {
        if (options.SaveError) {
          return {
            Success: true,
            Output: { Success: false, AccountID: ACCT_ID, ErrorMessage: options.SaveError },
          };
        }
        const parsed = JSON.parse(String(input?.['SubscriptionJSON'] ?? '{}')) as Record<string, unknown>;
        savedPayloads.push(parsed);
        return {
          Success: true,
          Output: {
            Success: true,
            AccountID: ACCT_ID,
            SubscriptionJSON: JSON.stringify(parsed),
          },
        };
      }
      return { Success: false, ErrorMessage: `Unexpected op ${key}` };
    },
  );

  const provider = {
    ProviderType: 'Network',
    CurrentUser: { ID: '11111111-1111-4111-8111-111111111111', Name: 'Alice', Email: 'alice@contoso.com' },
    RouteOperation: routeSpy,
  } as unknown as IMetadataProvider;

  return { provider, routeSpy, savedPayloads };
}

const SAMPLE_CHANNELS: InboxDiscoverableChannelModel[] = [
  { ID: 'team-eng::19:gen@thread.tacv2', Name: 'General', GroupID: 'team-eng', GroupName: 'Engineering', IsPrivate: false },
  { ID: 'team-eng::19:alerts@thread.tacv2', Name: 'Alerts Bot', GroupID: 'team-eng', GroupName: 'Engineering', IsPrivate: false },
  { ID: 'team-exec::19:priv@thread.tacv2', Name: 'Leadership', GroupID: 'team-exec', GroupName: 'Executive', IsPrivate: true, IsShared: true },
];

describe('MJInboxChannelSubscriptionPickerComponent (DOM)', () => {
  it('loads discoverable channels, unchecking in all_except_suppressed mode adds to SuppressedChannelIDs, and persists via Inbox.UpdateChannelSubscription', async () => {
    const { provider, savedPayloads } = createMockProvider({ Channels: SAMPLE_CHANNELS });
    const fixture = await RenderComponentFixture(MJInboxChannelSubscriptionPickerComponent, {
      inputs: { Provider: provider, AccountID: ACCT_ID, AccountLabel: 'Alice — Teams Channels' },
    });
    await flushMicrotasks();
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    const alertsCb = root.querySelector('[data-testid="channel-picker-checkbox-team-eng::19:alerts@thread.tacv2"]') as HTMLInputElement;
    expect(alertsCb).toBeTruthy();
    expect(alertsCb.checked).toBe(true);

    // Uncheck Alerts Bot -> added to SuppressedChannelIDs
    alertsCb.checked = false;
    alertsCb.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    // Switch filter mode to @mentions & threads I'm in
    const mentionsBtn = root.querySelector('[data-testid="channel-picker-filter-mentions_and_participating"]') as HTMLButtonElement;
    mentionsBtn.click();
    fixture.detectChanges();

    // Verify MJ convention: Save button LEFT of Cancel button
    const footerButtons = Array.from(root.querySelectorAll('.channel-picker-footer button')).map((b) =>
      b.getAttribute('data-testid'),
    );
    expect(footerButtons).toEqual(['channel-picker-save', 'channel-picker-cancel']);

    const emitted: ChannelSubscriptionConfig[] = [];
    fixture.componentInstance.SubscriptionSaved.subscribe((sub) => emitted.push(sub));

    const saveBtn = root.querySelector('[data-testid="channel-picker-save"]') as HTMLButtonElement;
    saveBtn.click();
    await flushMicrotasks();
    fixture.detectChanges();

    expect(savedPayloads).toHaveLength(1);
    expect(savedPayloads[0]).toEqual({
      Mode: 'all_except_suppressed',
      SuppressedChannelIDs: ['team-eng::19:alerts@thread.tacv2'],
      SelectedChannelIDs: [],
      FilterMode: 'mentions_and_participating',
    });
    expect(emitted).toHaveLength(1);
    expect(emitted[0]!.SuppressedChannelIDs).toEqual(['team-eng::19:alerts@thread.tacv2']);
  });

  it('supports selected_only mode, live search filtering, and Off mode', async () => {
    const { provider, savedPayloads } = createMockProvider({
      Channels: [
        { ID: 'C01GEN', Name: 'general', GroupID: 'T1', GroupName: 'Acme Slack' },
        { ID: 'C02ENG', Name: 'engineering', GroupID: 'T1', GroupName: 'Acme Slack' },
      ],
    });
    const fixture = await RenderComponentFixture(MJInboxChannelSubscriptionPickerComponent, {
      inputs: { Provider: provider, AccountID: ACCT_ID, AccountLabel: 'Acme Slack' },
    });
    await flushMicrotasks();
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    const selectedModeBtn = root.querySelector('[data-testid="channel-picker-mode-selected_only"]') as HTMLButtonElement;
    selectedModeBtn.click();
    fixture.detectChanges();

    // Live search narrows to engineering
    const searchInput = root.querySelector('[data-testid="channel-picker-search"]') as HTMLInputElement;
    searchInput.value = 'eng';
    searchInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    expect(root.querySelector('[data-testid="channel-picker-checkbox-C01GEN"]')).toBeNull();
    const engCb = root.querySelector('[data-testid="channel-picker-checkbox-C02ENG"]') as HTMLInputElement;
    expect(engCb).toBeTruthy();
    expect(engCb.checked).toBe(false);

    engCb.checked = true;
    engCb.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    const saveBtn = root.querySelector('[data-testid="channel-picker-save"]') as HTMLButtonElement;
    saveBtn.click();
    await flushMicrotasks();

    expect(savedPayloads[0]).toEqual({
      Mode: 'selected_only',
      SuppressedChannelIDs: [],
      SelectedChannelIDs: ['C02ENG'],
      FilterMode: 'all_messages',
    });

    // Switch to Off mode -> channel list & search hidden
    const offBtn = root.querySelector('[data-testid="channel-picker-mode-none"]') as HTMLButtonElement;
    offBtn.click();
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="channel-picker-search"]')).toBeNull();
  });

  it('surfaces AdminConsentRequired warning with exact missing scope chips, emits ReconnectRequested, supports Retry Discovery, and emits Cancelled', async () => {
    const { provider, routeSpy } = createMockProvider({
      Channels: [],
      AdminConsentRequired: true,
      MissingScopes: ['Team.ReadBasic.All', 'Channel.ReadBasic.All', 'ChannelMessage.Read.All'],
      WarningMessage: 'Microsoft Entra Tenant Admin Consent is required for Teams Channels.',
    });
    const fixture = await RenderComponentFixture(MJInboxChannelSubscriptionPickerComponent, {
      inputs: { Provider: provider, AccountID: ACCT_ID },
    });
    await flushMicrotasks();
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    const notice = root.querySelector('[data-testid="channel-picker-notice"]');
    expect(notice?.textContent).toContain('Entra Tenant Admin Consent');

    const scopeChips = root.querySelector('[data-testid="channel-picker-missing-scopes"]');
    expect(scopeChips?.textContent).toContain('Team.ReadBasic.All');
    expect(scopeChips?.textContent).toContain('Channel.ReadBasic.All');
    expect(scopeChips?.textContent).toContain('ChannelMessage.Read.All');

    const reconnectEvents: Array<{ AccountID: string; MissingScopes: string[] }> = [];
    fixture.componentInstance.ReconnectRequested.subscribe((ev) => reconnectEvents.push(ev));
    (root.querySelector('[data-testid="channel-picker-reconnect"]') as HTMLButtonElement).click();
    expect(reconnectEvents).toEqual([
      {
        AccountID: ACCT_ID,
        MissingScopes: ['Team.ReadBasic.All', 'Channel.ReadBasic.All', 'ChannelMessage.Read.All'],
      },
    ]);

    (root.querySelector('[data-testid="channel-picker-retry"]') as HTMLButtonElement).click();
    await flushMicrotasks();
    expect(routeSpy).toHaveBeenCalledTimes(2);

    let cancelled = false;
    fixture.componentInstance.Cancelled.subscribe(() => {
      cancelled = true;
    });
    (root.querySelector('[data-testid="channel-picker-cancel"]') as HTMLButtonElement).click();
    expect(cancelled).toBe(true);
  });

  it('renders clear Off empty state callout and enables all channels on one-click CTA + bulk select/suppress', async () => {
    const { provider } = createMockProvider({
      Channels: SAMPLE_CHANNELS,
      Subscription: {
        Mode: 'none',
        SuppressedChannelIDs: [],
        SelectedChannelIDs: [],
        FilterMode: 'all_messages',
      },
    });
    const fixture = await RenderComponentFixture(MJInboxChannelSubscriptionPickerComponent, {
      inputs: { Provider: provider, AccountID: ACCT_ID, AccountLabel: 'Teams Channels' },
    });
    await flushMicrotasks();
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    const offCallout = root.querySelector('[data-testid="channel-picker-off-callout"]');
    expect(offCallout?.textContent).toContain('Channel syncing is currently turned off');

    (root.querySelector('[data-testid="channel-picker-enable-all"]') as HTMLButtonElement).click();
    fixture.detectChanges();

    expect(root.querySelector('[data-testid="channel-picker-off-callout"]')).toBeNull();
    expect(root.querySelector('[data-testid="channel-picker-search"]')).not.toBeNull();

    // Suppress all marks every channel Suppressed
    (root.querySelector('[data-testid="channel-picker-suppress-all"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(root.textContent).toContain('Suppressed');

    // Select all restores all channels
    (root.querySelector('[data-testid="channel-picker-select-all"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(fixture.componentInstance.IncludedChannelsCount).toBe(SAMPLE_CHANNELS.length);
  });
});
