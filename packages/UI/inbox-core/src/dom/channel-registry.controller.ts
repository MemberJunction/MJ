/**
 * L1 Vanilla DOM Controller #5: `MJInboxChannelRegistryController`.
 * Renders the Master-Detail Connected Accounts & Channels dialog, including:
 * - Left Account Rail with live health pills and sync cadence / channel count badges
 * - Right Detail Pane with Account Hero Bar and sub-tabs (`Channels`, `Folders`, `Sync & History`, `Permissions & Health`)
 * - Crystal-clear Missing OAuth Scopes / Discovery Error callout with scope chips & one-click Reconnect
 * - Crystal-clear `Channel sync mode: Off` empty state with one-click Enable CTA
 * - Team/Workspace-grouped Channel Picker with search (preserving focus) and bulk actions
 * - Sticky Modal Footer with live unsaved-changes status and Save Changes / Cancel actions
 */

import { OpenConnectedAccountsRequestedEventArgs } from '../events/inbox-events.js';
import {
  ChannelSubscriptionConfigsEqual,
  CreateDefaultChannelSubscriptionConfig,
  FormatChannelSubscriptionSummary,
  IsChannelSubscriptionSupportedDriver,
  NormalizeChannelSubscriptionConfig,
  ShouldIncludeChannel,
  ToggleChannelInSubscription,
  type ChannelSubscriptionConfig,
  type ChannelSubscriptionFilterMode,
  type ChannelSubscriptionMode,
  type InboxDiscoverableChannelModel,
  type InboxListDiscoverableChannelsResult,
  type InboxUpdateChannelSubscriptionRequest,
  type InboxUpdateChannelSubscriptionResult,
} from '../engines/channel-subscription.engine.js';
import {
  DEFAULT_INBOX_BACKGROUND_SYNC_INTERVAL_MINUTES,
  DEFAULT_INBOX_SYNC_LOOKBACK_DAYS,
  INBOX_BACKGROUND_SYNC_INTERVAL_PRESET_MINUTES,
  INBOX_SYNC_LOOKBACK_PRESET_DAYS,
  type InboxAccountFolderModel,
  type InboxAccountFoldersResult,
  type InboxAccountModel,
  type InboxChannelTypeModel,
  type InboxSyncAccountResult,
  type InboxUpdateAccountSyncPolicyRequest,
  type InboxUpdateAccountSyncPolicyResult,
} from '../types/inbox-models.js';
import {
  ClearEl,
  CreateBtn,
  CreateEl,
  InboxDomListenerBag,
  InboxIdsEqual,
} from './dom-helpers.js';

/** Active sub-tab in the right detail pane of {@link MJInboxChannelRegistryController}. */
export type InboxAccountDetailTab = 'channels' | 'folders' | 'sync' | 'permissions';

/** Discovery state captured per channel-capable account from `Inbox.ListDiscoverableChannels`. */
interface ChannelDiscoveryStatus {
  Loaded: boolean;
  AdminConsentRequired: boolean;
  MissingScopes: string[];
  WarningMessage: string | null;
  ErrorMessage: string | null;
}

interface ProviderPresentation {
  IconClass: string;
  ToneClass: string;
  ProviderLabel: string;
  ChannelNoun: string;
  DefaultScopes: readonly string[];
  SupportsOAuthReconnect: boolean;
}

/** Configuration passed into {@link MJInboxChannelRegistryController}. */
export interface InboxChannelRegistryControllerOptions {
  IsOpen: boolean;
  ChannelTypes: InboxChannelTypeModel[];
  Accounts: InboxAccountModel[];
  OnClose?: () => void;
  OnSyncAccount?: (accountID: string) => Promise<InboxSyncAccountResult | void> | void;
  /** On-demand older history backfill bounded by the account's clamped `SyncLookbackDays` & org cap. */
  OnLoadOlderHistory?: (accountID: string) => Promise<InboxSyncAccountResult | void> | void;
  OnListAccountFolders?: (accountID: string) => Promise<InboxAccountFoldersResult>;
  OnUpdateAccountSyncPolicy?: (
    request: InboxUpdateAccountSyncPolicyRequest,
  ) => Promise<InboxUpdateAccountSyncPolicyResult>;
  OnListDiscoverableChannels?: (accountID: string) => Promise<InboxListDiscoverableChannelsResult>;
  OnUpdateChannelSubscription?: (
    request: InboxUpdateChannelSubscriptionRequest,
  ) => Promise<InboxUpdateChannelSubscriptionResult>;
  OnOpenConnectedAccounts?: (args: OpenConnectedAccountsRequestedEventArgs) => void;
  /**
   * Optional host handler launching the shared L2 Connect Account OAuth dialog directly
   * inside Unified Inbox (without navigating away to My Connected Accounts).
   */
  OnConnectAccount?: () => void;
  /**
   * Optional host handler launching the targeted OAuth reconnect flow for a specific account
   * (pre-selecting the matching provider, existing account, and missing OAuth scopes).
   */
  OnReconnectAccount?: (account: InboxAccountModel, missingScopes?: readonly string[]) => void;
  /**
   * Optional host handler for disconnecting or managing an account's underlying connection.
   */
  OnDisconnectAccount?: (account: InboxAccountModel) => void;
  /**
   * Optional host handler for registering a downstream channel plugin.
   * When omitted, the "+ Register Downstream Plugin" action is hidden so the UI never fakes
   * an unpersisted registration that vanishes on refresh.
   */
  OnRegisterDownstreamPlugin?: (
    plugin: InboxChannelTypeModel,
  ) => Promise<{ Success: boolean; Plugin?: InboxChannelTypeModel; ErrorMessage?: string } | void> | void;
}

function accountMapKey(accountID: string): string {
  return accountID.trim().toLowerCase();
}

function resolveProviderPresentation(driverClass: string): ProviderPresentation {
  const norm = (driverClass ?? '').trim().toLowerCase();
  if (norm === 'outlookgraph') {
    return {
      IconClass: 'fa-solid fa-envelope',
      ToneClass: 'mj-inbox-ca-icon--outlook',
      ProviderLabel: 'Microsoft Outlook',
      ChannelNoun: 'Outlook folders',
      DefaultScopes: ['Mail.ReadWrite', 'Mail.Send', 'Calendars.ReadWrite', 'User.Read'],
      SupportsOAuthReconnect: true,
    };
  }
  if (norm === 'teamsdelegatedchannels') {
    return {
      IconClass: 'fa-solid fa-people-group',
      ToneClass: 'mj-inbox-ca-icon--teams',
      ProviderLabel: 'Teams Channels',
      ChannelNoun: 'Teams channels',
      DefaultScopes: ['Team.ReadBasic.All', 'Channel.ReadBasic.All', 'ChannelMessage.Read.All'],
      SupportsOAuthReconnect: true,
    };
  }
  if (norm === 'teamsdelegatedchat' || norm.includes('teams')) {
    return {
      IconClass: 'fa-solid fa-comments',
      ToneClass: 'mj-inbox-ca-icon--teams',
      ProviderLabel: 'Microsoft Teams Chat',
      ChannelNoun: 'Teams chats',
      DefaultScopes: ['Chat.ReadWrite', 'User.ReadBasic.All'],
      SupportsOAuthReconnect: true,
    };
  }
  if (norm === 'slack' || norm === 'slackoauth' || norm === 'slackchannelprovider') {
    return {
      IconClass: 'fa-brands fa-slack',
      ToneClass: 'mj-inbox-ca-icon--slack',
      ProviderLabel: 'Slack',
      ChannelNoun: 'Slack channels',
      DefaultScopes: ['channels:read', 'channels:history', 'groups:read', 'groups:history'],
      SupportsOAuthReconnect: true,
    };
  }
  if (norm === 'gmailoauth' || norm === 'gmail') {
    return {
      IconClass: 'fa-solid fa-envelope',
      ToneClass: 'mj-inbox-ca-icon--gmail',
      ProviderLabel: 'Google Gmail',
      ChannelNoun: 'Gmail labels',
      DefaultScopes: ['gmail.readonly', 'gmail.send', 'gmail.modify'],
      SupportsOAuthReconnect: true,
    };
  }
  if (norm === 'googlechat' || norm === 'google-chat' || norm === 'google_chat') {
    return {
      IconClass: 'fa-solid fa-comments',
      ToneClass: 'mj-inbox-ca-icon--google-chat',
      ProviderLabel: 'Google Chat',
      ChannelNoun: 'Google Chat spaces & DMs',
      DefaultScopes: [
        'https://www.googleapis.com/auth/chat.spaces.readonly',
        'https://www.googleapis.com/auth/chat.messages',
        'https://www.googleapis.com/auth/chat.messages.reactions',
        'https://www.googleapis.com/auth/chat.memberships.readonly',
        'https://www.googleapis.com/auth/chat.users.readstate',
      ],
      SupportsOAuthReconnect: true,
    };
  }
  if (norm === 'mjcollaboration') {
    return {
      IconClass: 'fa-solid fa-message',
      ToneClass: 'mj-inbox-ca-icon--collab',
      ProviderLabel: 'MemberJunction Collaboration',
      ChannelNoun: 'Collaboration spaces',
      DefaultScopes: [],
      SupportsOAuthReconnect: false,
    };
  }
  return {
    IconClass: 'fa-solid fa-plug',
    ToneClass: 'mj-inbox-ca-icon--generic',
    ProviderLabel: driverClass || 'Connected Account',
    ChannelNoun: 'channels',
    DefaultScopes: [],
    SupportsOAuthReconnect: true,
  };
}

function setsEqualLower(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const item of a) {
    if (!b.has(item)) return false;
  }
  return true;
}

/** Standalone L1 Vanilla DOM Master-Detail Connected Accounts & Channels modal controller. */
export class MJInboxChannelRegistryController {
  private container: HTMLElement | null = null;
  private options: InboxChannelRegistryControllerOptions;
  private readonly listeners = new InboxDomListenerBag();
  private readonly listListeners = new InboxDomListenerBag();

  private activeMode: 'accounts' | 'register' = 'accounts';
  private selectedAccountId: string | null = null;
  private activeDetailTab: InboxAccountDetailTab = 'sync';

  // Plugin registration draft state
  private draftDisplayName = '';
  private draftDriverClass = '';
  private draftAuthMode = 'NativeMJAuth';
  private registerError: string | null = null;

  // Detached left-nav-rail Outlook folder flyout state
  private folderAnchor: HTMLElement | null = null;
  private openFoldersAccountId: string | null = null;

  // Async in-flight state (per-account sets so switching accounts never loses spinner or duplicates fetches — Opus M4)
  private loadingFoldersAccountIds = new Set<string>();
  private loadingChannelsAccountIds = new Set<string>();
  private savingAccountIds = new Set<string>();
  private syncingAccountIds = new Set<string>();
  private backfillingAccountIds = new Set<string>();
  private isSavingFooter = false;
  private pendingDiscardConfirmation = false;
  private syncPolicyErrorByAccountId = new Map<string, string>();

  // Per-account folders state
  private foldersByAccountId = new Map<string, InboxAccountFolderModel[]>();
  private draftFoldersByAccountId = new Map<string, Set<string>>();
  private dirtyFolderAccountKeys = new Set<string>();
  private folderErrorByAccountId = new Map<string, string>();
  private folderLoadSeqByAccountId = new Map<string, number>();

  // Per-account background sync interval error state
  private intervalErrorByAccountId = new Map<string, string>();

  // Per-account channel discovery & subscription draft state
  private discoverableChannelsByAccountId = new Map<string, InboxDiscoverableChannelModel[]>();
  private channelDiscoveryStatusByAccountId = new Map<string, ChannelDiscoveryStatus>();
  private persistedSubscriptionByAccountId = new Map<string, ChannelSubscriptionConfig>();
  private draftSubscriptionByAccountId = new Map<string, ChannelSubscriptionConfig>();
  private dirtyChannelAccountKeys = new Set<string>();
  private channelSearchByAccountId = new Map<string, string>();
  private channelSaveErrorByAccountId = new Map<string, string>();
  private channelLoadSeqByAccountId = new Map<string, number>();

  // Live in-place DOM refs for search-preserving updates
  private footerEl: HTMLElement | null = null;
  private footerStatusEl: HTMLElement | null = null;
  private footerActionsEl: HTMLElement | null = null;
  private footerSaveBtnEl: HTMLButtonElement | null = null;
  private detailTabBadgeEl: HTMLElement | null = null;
  private railAccountBadgesElByKey = new Map<string, HTMLElement>();
  private railDirtyDotElByKey = new Map<string, HTMLElement>();

  constructor(options: InboxChannelRegistryControllerOptions) {
    this.options = {
      ...options,
      ChannelTypes: [...options.ChannelTypes],
      Accounts: [...options.Accounts],
    };
    this.ensureValidSelection(true);
  }

  public Mount(container: HTMLElement): void {
    this.container = container;
    this.ensureValidSelection(true);
    this.maybeAutoLoadForSelectedAccount();
    this.Render();
  }

  public Update(next: Partial<InboxChannelRegistryControllerOptions>): void {
    const wasOpen = this.options.IsOpen;
    this.options = {
      ...this.options,
      ...next,
      IsOpen: next.IsOpen !== undefined ? next.IsOpen : this.options.IsOpen,
      ChannelTypes: next.ChannelTypes ? [...next.ChannelTypes] : this.options.ChannelTypes,
      Accounts: next.Accounts ? [...next.Accounts] : this.options.Accounts,
    };
    if (!this.options.OnRegisterDownstreamPlugin && this.activeMode === 'register') {
      this.activeMode = 'accounts';
    }
    this.syncPersistedBaselinesFromAccounts();
    this.ensureValidSelection(!wasOpen && this.options.IsOpen);
    if (this.options.IsOpen) {
      this.maybeAutoLoadForSelectedAccount();
    }
    this.Render();
  }

  public Open(tab: 'active' | 'register' = 'active', accountId?: string): void {
    this.folderAnchor = null;
    this.openFoldersAccountId = null;
    this.pendingDiscardConfirmation = false;
    this.activeMode = tab === 'register' && this.options.OnRegisterDownstreamPlugin ? 'register' : 'accounts';
    this.registerError = null;
    // Invalidate cached discovery statuses and bump any in-flight load sequence numbers on every open
    // so post-reconnect scopes are always freshly discovered and stale pre-reconnect loads are dropped (Opus H3 + R2).
    for (const key of this.loadingChannelsAccountIds) {
      this.channelLoadSeqByAccountId.set(key, (this.channelLoadSeqByAccountId.get(key) ?? 0) + 1);
    }
    this.loadingChannelsAccountIds.clear();
    this.channelDiscoveryStatusByAccountId.clear();
    if (accountId) {
      const target = this.options.Accounts.find((a) => InboxIdsEqual(a.ID, accountId));
      if (target) {
        this.selectedAccountId = target.ID;
        this.activeDetailTab = this.defaultTabForAccount(target);
      }
    }
    this.options.IsOpen = true;
    this.ensureValidSelection(true);
    this.maybeAutoLoadForSelectedAccount();
    this.Render();
  }

  /** The navigation rail and registry share the same live Outlook folder picker and save path. */
  public OpenFolders(account: InboxAccountModel, anchor: HTMLElement): void {
    if (this.folderAnchor === anchor && InboxIdsEqual(this.openFoldersAccountId, account.ID)) {
      this.Close(true);
      return;
    }
    this.folderAnchor = anchor;
    this.openFoldersAccountId = accountMapKey(account.ID);
    void this.loadAccountFolders(account, true);
  }

  /**
   * Close the Connected Accounts modal.
   * - No-op when neither the modal nor the detached folder flyout is open, so global Escape handlers
   *   cannot wipe drafts preserved by `closePreservingDrafts()` (Opus R2 M1).
   * - Blocked while a footer save is in flight so remaining accounts are never skipped mid-save (Opus H1).
   * - Detached folder flyout closes without discarding unrelated modal drafts.
   * - When unsaved edits exist and `force` is false, shows an inline confirmation in the sticky footer
   *   instead of silently discarding changes (Opus M1).
   */
  public Close(force = false): void {
    if (this.isSavingFooter) {
      return;
    }
    const isDetachedFlyout = Boolean(this.folderAnchor && this.openFoldersAccountId);
    if (!this.options.IsOpen && !isDetachedFlyout) {
      return;
    }
    if (isDetachedFlyout) {
      this.folderAnchor = null;
      this.openFoldersAccountId = null;
      this.Render();
      return;
    }
    if (!force && this.getDirtyAccounts().length > 0) {
      this.pendingDiscardConfirmation = true;
      this.Render();
      return;
    }
    this.pendingDiscardConfirmation = false;
    this.folderAnchor = null;
    this.openFoldersAccountId = null;
    this.discardAllDrafts();
    this.options.IsOpen = false;
    this.Render();
    this.options.OnClose?.();
  }

  /** Close visually while preserving unsaved drafts (e.g., when jumping out to OAuth reconnect). */
  private closePreservingDrafts(): void {
    if (this.isSavingFooter) {
      return;
    }
    this.pendingDiscardConfirmation = false;
    this.folderAnchor = null;
    this.openFoldersAccountId = null;
    this.options.IsOpen = false;
    this.Render();
    this.options.OnClose?.();
  }

  public GetIsOpen(): boolean {
    return this.options.IsOpen;
  }

  public Render(): void {
    if (!this.container) return;
    const doc = this.container.ownerDocument;

    // Preserve focused element, caret position, and pane scroll offsets across full re-renders (Opus M3)
    let savedFocusTestId: string | null = null;
    let savedSelectionStart: number | null = null;
    let savedSelectionEnd: number | null = null;
    const activeEl = doc.activeElement as HTMLElement | null;
    if (activeEl && this.container.contains(activeEl)) {
      savedFocusTestId = activeEl.dataset?.['testid'] ?? null;
      if (activeEl instanceof HTMLInputElement || activeEl instanceof HTMLTextAreaElement) {
        try {
          savedSelectionStart = activeEl.selectionStart;
          savedSelectionEnd = activeEl.selectionEnd;
        } catch {
          // Some input types do not support selectionStart/selectionEnd
        }
      }
    }
    const savedRailScrollTop = this.container.querySelector<HTMLElement>('.mj-inbox-ca-rail')?.scrollTop ?? 0;
    const savedDetailScrollTop = this.container.querySelector<HTMLElement>('.mj-inbox-ca-detail-scroll')?.scrollTop ?? 0;

    this.listeners.Clear();
    this.listListeners.Clear();
    this.footerEl = null;
    this.footerStatusEl = null;
    this.footerActionsEl = null;
    this.footerSaveBtnEl = null;
    this.detailTabBadgeEl = null;
    this.railAccountBadgesElByKey.clear();
    this.railDirtyDotElByKey.clear();
    ClearEl(this.container);

    if (this.folderAnchor && this.openFoldersAccountId) {
      const account = this.options.Accounts.find((item) => InboxIdsEqual(item.ID, this.openFoldersAccountId));
      if (account) {
        this.renderFolderFlyout(doc, account, this.folderAnchor);
        return;
      }
      this.folderAnchor = null;
      this.openFoldersAccountId = null;
    }

    const backdrop = CreateEl(doc, 'div', 'mj-inbox-modal-backdrop');
    backdrop.dataset['open'] = String(this.options.IsOpen);
    backdrop.dataset['testid'] = 'inbox-channel-registry-modal';

    if (!this.options.IsOpen) {
      this.container.appendChild(backdrop);
      return;
    }

    this.listeners.Add(backdrop, 'click', (event) => {
      if (event.target === backdrop && !this.isSavingFooter) {
        this.Close();
      }
    });
    this.listeners.Add(doc, 'keydown', (event) => {
      const ke = event as KeyboardEvent;
      if (ke.key !== 'Escape' || ke.defaultPrevented || this.isSavingFooter) {
        return;
      }
      // Do not steal Escape if another dialog is rendered on top of this modal (Opus L5)
      const allOpenDialogs = doc.querySelectorAll('[role="dialog"]');
      const lastDialog = allOpenDialogs.length > 0 ? allOpenDialogs[allOpenDialogs.length - 1] : null;
      if (lastDialog && !backdrop.contains(lastDialog)) {
        return;
      }
      this.Close();
    });

    const modal = CreateEl(doc, 'div', 'mj-inbox-modal mj-inbox-ca-modal');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-label', 'Connected Accounts and Channels');

    modal.append(
      this.buildHeader(doc),
      this.buildMasterDetailBody(doc),
      this.buildFooter(doc),
    );
    backdrop.appendChild(modal);
    this.container.appendChild(backdrop);

    // Restore scroll positions and focus/caret after DOM rebuild (Opus M3)
    const nextRail = this.container.querySelector<HTMLElement>('.mj-inbox-ca-rail');
    if (nextRail && savedRailScrollTop > 0) nextRail.scrollTop = savedRailScrollTop;
    const nextDetail = this.container.querySelector<HTMLElement>('.mj-inbox-ca-detail-scroll');
    if (nextDetail && savedDetailScrollTop > 0) nextDetail.scrollTop = savedDetailScrollTop;
    if (savedFocusTestId) {
      const focusTarget = this.container.querySelector<HTMLElement>(
        `[data-testid="${savedFocusTestId.replace(/"/g, '\\"')}"]`,
      );
      if (focusTarget) {
        focusTarget.focus();
        if (
          (focusTarget instanceof HTMLInputElement || focusTarget instanceof HTMLTextAreaElement) &&
          savedSelectionStart !== null &&
          savedSelectionEnd !== null
        ) {
          try {
            focusTarget.setSelectionRange(savedSelectionStart, savedSelectionEnd);
          } catch {
            // Non-text input types ignore setSelectionRange
          }
        }
      }
    }
  }

  public Destroy(): void {
    this.listeners.Clear();
    this.listListeners.Clear();
    this.footerEl = null;
    this.footerStatusEl = null;
    this.footerActionsEl = null;
    this.footerSaveBtnEl = null;
    this.detailTabBadgeEl = null;
    this.railAccountBadgesElByKey.clear();
    this.railDirtyDotElByKey.clear();
    if (this.container) {
      ClearEl(this.container);
      this.container = null;
    }
  }

  // ---------------------------------------------------------------------------
  // Selection, Tab & Draft Helpers
  // ---------------------------------------------------------------------------

  private defaultTabForAccount(acct: InboxAccountModel): InboxAccountDetailTab {
    if (
      IsChannelSubscriptionSupportedDriver(acct.DriverClass) &&
      (this.options.OnListDiscoverableChannels || this.options.OnUpdateChannelSubscription)
    ) {
      return 'channels';
    }
    return 'sync';
  }

  private getSelectedAccount(): InboxAccountModel | null {
    if (!this.selectedAccountId) return this.options.Accounts[0] ?? null;
    return this.options.Accounts.find((a) => InboxIdsEqual(a.ID, this.selectedAccountId)) ?? this.options.Accounts[0] ?? null;
  }

  private ensureValidSelection(resetTabOnChange: boolean): void {
    const accounts = this.options.Accounts;
    if (accounts.length === 0) {
      this.selectedAccountId = null;
      return;
    }
    const existing = this.selectedAccountId
      ? accounts.find((a) => InboxIdsEqual(a.ID, this.selectedAccountId))
      : null;
    if (!existing) {
      const first = accounts[0]!;
      this.selectedAccountId = first.ID;
      this.activeDetailTab = this.defaultTabForAccount(first);
      return;
    }
    if (resetTabOnChange) {
      this.activeDetailTab = this.defaultTabForAccount(existing);
    } else if (!this.isTabValidForAccount(this.activeDetailTab, existing)) {
      this.activeDetailTab = this.defaultTabForAccount(existing);
    }
  }

  private isTabValidForAccount(tab: InboxAccountDetailTab, acct: InboxAccountModel): boolean {
    if (tab === 'channels') {
      return (
        IsChannelSubscriptionSupportedDriver(acct.DriverClass) &&
        Boolean(this.options.OnListDiscoverableChannels || this.options.OnUpdateChannelSubscription)
      );
    }
    if (tab === 'folders') {
      return acct.DriverClass === 'OutlookGraph' && Boolean(this.options.OnListAccountFolders);
    }
    return true;
  }

  private selectAccount(acct: InboxAccountModel): void {
    const changed = !InboxIdsEqual(this.selectedAccountId, acct.ID);
    this.activeMode = 'accounts';
    this.selectedAccountId = acct.ID;
    if (changed || !this.isTabValidForAccount(this.activeDetailTab, acct)) {
      this.activeDetailTab = this.defaultTabForAccount(acct);
    }
    this.maybeAutoLoadForSelectedAccount();
    this.Render();
  }

  private selectDetailTab(tab: InboxAccountDetailTab, acct: InboxAccountModel): void {
    this.activeMode = 'accounts';
    this.activeDetailTab = tab;
    if (tab === 'channels') {
      this.maybeAutoLoadChannels(acct);
    } else if (tab === 'folders') {
      this.maybeAutoLoadFolders(acct);
    }
    this.Render();
  }

  private maybeAutoLoadForSelectedAccount(): void {
    if (!this.options.IsOpen || this.activeMode !== 'accounts') return;
    const acct = this.getSelectedAccount();
    if (!acct) return;
    if (this.activeDetailTab === 'channels') {
      this.maybeAutoLoadChannels(acct);
    } else if (this.activeDetailTab === 'folders') {
      this.maybeAutoLoadFolders(acct);
    }
  }

  private maybeAutoLoadChannels(acct: InboxAccountModel): void {
    if (!IsChannelSubscriptionSupportedDriver(acct.DriverClass) || !this.options.OnListDiscoverableChannels) {
      return;
    }
    const key = accountMapKey(acct.ID);
    const status = this.channelDiscoveryStatusByAccountId.get(key);
    if (status?.Loaded || this.loadingChannelsAccountIds.has(key)) {
      return;
    }
    void this.loadDiscoverableChannels(acct);
  }

  private maybeAutoLoadFolders(acct: InboxAccountModel): void {
    if (acct.DriverClass !== 'OutlookGraph' || !this.options.OnListAccountFolders) {
      return;
    }
    const key = accountMapKey(acct.ID);
    if (this.foldersByAccountId.has(key) || this.loadingFoldersAccountIds.has(key)) {
      return;
    }
    void this.loadAccountFolders(acct, false);
  }

  private syncPersistedBaselinesFromAccounts(): void {
    for (const acct of this.options.Accounts) {
      const key = accountMapKey(acct.ID);
      if (acct.ChannelSubscription) {
        const normalized = NormalizeChannelSubscriptionConfig(acct.ChannelSubscription);
        this.persistedSubscriptionByAccountId.set(key, normalized);
        if (!this.dirtyChannelAccountKeys.has(key)) {
          this.draftSubscriptionByAccountId.set(key, normalized);
        }
      }
      if (!this.dirtyFolderAccountKeys.has(key) && acct.IncludedFolders) {
        const included = acct.IncludedFolders.length > 0 ? acct.IncludedFolders : ['Inbox'];
        this.draftFoldersByAccountId.set(key, new Set(included.map((f) => f.toLowerCase())));
      }
    }
  }

  private getPersistedSubscription(acct: InboxAccountModel): ChannelSubscriptionConfig {
    const key = accountMapKey(acct.ID);
    return (
      this.persistedSubscriptionByAccountId.get(key) ??
      NormalizeChannelSubscriptionConfig(acct.ChannelSubscription ?? CreateDefaultChannelSubscriptionConfig())
    );
  }

  private getDraftSubscription(acct: InboxAccountModel): ChannelSubscriptionConfig {
    const key = accountMapKey(acct.ID);
    return this.draftSubscriptionByAccountId.get(key) ?? this.getPersistedSubscription(acct);
  }

  private setDraftSubscription(acct: InboxAccountModel, next: ChannelSubscriptionConfig): void {
    const key = accountMapKey(acct.ID);
    const normalized = NormalizeChannelSubscriptionConfig(next);
    this.draftSubscriptionByAccountId.set(key, normalized);
    const persisted = this.getPersistedSubscription(acct);
    if (ChannelSubscriptionConfigsEqual(normalized, persisted)) {
      this.dirtyChannelAccountKeys.delete(key);
    } else {
      this.dirtyChannelAccountKeys.add(key);
    }
  }

  private getPersistedFolderSet(acct: InboxAccountModel): Set<string> {
    const included = acct.IncludedFolders && acct.IncludedFolders.length > 0 ? acct.IncludedFolders : ['Inbox'];
    return new Set(included.map((f) => f.toLowerCase()));
  }

  private getDraftFolderSet(acct: InboxAccountModel): Set<string> {
    const key = accountMapKey(acct.ID);
    return this.draftFoldersByAccountId.get(key) ?? this.getPersistedFolderSet(acct);
  }

  private setDraftFolderSet(acct: InboxAccountModel, next: Set<string>): void {
    const key = accountMapKey(acct.ID);
    this.draftFoldersByAccountId.set(key, next);
    const persisted = this.getPersistedFolderSet(acct);
    if (setsEqualLower(next, persisted)) {
      this.dirtyFolderAccountKeys.delete(key);
    } else {
      this.dirtyFolderAccountKeys.add(key);
    }
  }

  private hasAccountUnsavedChanges(acct: InboxAccountModel): boolean {
    const key = accountMapKey(acct.ID);
    return this.dirtyChannelAccountKeys.has(key) || this.dirtyFolderAccountKeys.has(key);
  }

  private getDirtyAccounts(): InboxAccountModel[] {
    return this.options.Accounts.filter((acct) => this.hasAccountUnsavedChanges(acct));
  }

  /** Dirty accounts that have at least one savable (non-discovery-blocked) change (Opus M2). */
  private getSavableDirtyAccounts(): InboxAccountModel[] {
    return this.options.Accounts.filter((acct) => {
      const key = accountMapKey(acct.ID);
      const hasSavableChannel = this.dirtyChannelAccountKeys.has(key) && !this.isDiscoveryBlocked(acct);
      const hasSavableFolder = this.dirtyFolderAccountKeys.has(key);
      return hasSavableChannel || hasSavableFolder;
    });
  }

  private discardAllDrafts(): void {
    this.draftSubscriptionByAccountId.clear();
    this.dirtyChannelAccountKeys.clear();
    this.draftFoldersByAccountId.clear();
    this.dirtyFolderAccountKeys.clear();
    this.channelSaveErrorByAccountId.clear();
    this.pendingDiscardConfirmation = false;
  }

  private getDiscoveryStatus(acct: InboxAccountModel): ChannelDiscoveryStatus | null {
    return this.channelDiscoveryStatusByAccountId.get(accountMapKey(acct.ID)) ?? null;
  }

  private hasScopeIssue(acct: InboxAccountModel): boolean {
    const status = this.getDiscoveryStatus(acct);
    return Boolean(status && (status.AdminConsentRequired || status.MissingScopes.length > 0));
  }

  private isDiscoveryBlocked(acct: InboxAccountModel): boolean {
    const status = this.getDiscoveryStatus(acct);
    if (!status) return false;
    const channels = this.discoverableChannelsByAccountId.get(accountMapKey(acct.ID)) ?? [];
    return Boolean((status.AdminConsentRequired || status.MissingScopes.length > 0 || status.ErrorMessage) && channels.length === 0);
  }

  private countIncludedChannels(acct: InboxAccountModel, sub?: ChannelSubscriptionConfig): { Included: number; Total: number } {
    const channels = this.discoverableChannelsByAccountId.get(accountMapKey(acct.ID)) ?? [];
    const effective = sub ?? this.getDraftSubscription(acct);
    if (effective.Mode === 'none') {
      return { Included: 0, Total: channels.length };
    }
    let included = 0;
    for (const ch of channels) {
      if (ShouldIncludeChannel(ch.ID, effective)) {
        included++;
      }
    }
    return { Included: included, Total: channels.length };
  }

  private computeHealthBadge(acct: InboxAccountModel, forHero = false): { Label: string; Variant: 'healthy' | 'warn' | 'danger' | 'muted' } {
    if (this.hasScopeIssue(acct)) {
      return {
        Label: forHero ? 'Permissions needed' : 'Reauth required',
        Variant: 'warn',
      };
    }
    if (acct.HealthStatus === 'ReauthRequired') {
      return { Label: 'Reauth required', Variant: 'warn' };
    }
    if (!acct.IsActive) {
      return { Label: 'Paused', Variant: 'muted' };
    }
    if (acct.HealthStatus === 'Throttled') {
      return { Label: 'Throttled', Variant: 'warn' };
    }
    if (acct.HealthStatus === 'Disconnected') {
      return { Label: 'Disconnected', Variant: 'danger' };
    }
    return { Label: 'Healthy', Variant: 'healthy' };
  }

  private computeSecondaryRailBadge(acct: InboxAccountModel): string | null {
    if (this.hasScopeIssue(acct) || acct.HealthStatus === 'ReauthRequired') {
      return null;
    }
    if (IsChannelSubscriptionSupportedDriver(acct.DriverClass)) {
      const sub = this.getDraftSubscription(acct);
      if (sub.Mode === 'none') return 'Channels off';
      const { Included, Total } = this.countIncludedChannels(acct, sub);
      if (Total > 0) {
        return `${Included} of ${Total} channels`;
      }
      return FormatChannelSubscriptionSummary(sub);
    }
    if (!acct.IsActive) {
      return 'Hidden';
    }
    if (acct.DriverClass === 'MJCollaboration') {
      return 'Real-time';
    }
    if (acct.BackgroundSyncJobEnabled === false) {
      return 'Manual sync';
    }
    const mins =
      typeof acct.BackgroundSyncIntervalMinutes === 'number' && acct.BackgroundSyncIntervalMinutes > 0
        ? acct.BackgroundSyncIntervalMinutes
        : (acct.BackgroundSyncDefaultIntervalMinutes ?? DEFAULT_INBOX_BACKGROUND_SYNC_INTERVAL_MINUTES);
    return `Every ${mins}m`;
  }

  private computeChannelsTabBadge(acct: InboxAccountModel): { Text: string; Warn: boolean } {
    if (this.hasScopeIssue(acct)) {
      return { Text: '!', Warn: true };
    }
    const sub = this.getDraftSubscription(acct);
    if (sub.Mode === 'none') {
      return { Text: 'Off', Warn: false };
    }
    const { Included, Total } = this.countIncludedChannels(acct, sub);
    if (Total > 0) {
      return { Text: `${Included} / ${Total}`, Warn: false };
    }
    if (sub.Mode === 'selected_only') {
      return { Text: String(sub.SelectedChannelIDs.length), Warn: false };
    }
    return { Text: 'All', Warn: false };
  }

  // ---------------------------------------------------------------------------
  // Modal Header
  // ---------------------------------------------------------------------------

  private buildHeader(doc: Document): HTMLElement {
    const header = CreateEl(doc, 'div', 'mj-inbox-modal-header mj-inbox-ca-header');
    const left = CreateEl(doc, 'div', 'mj-inbox-ca-header-left');
    left.append(
      CreateEl(doc, 'h2', 'mj-inbox-modal-title mj-inbox-ca-title', 'Connected Accounts & Channels'),
      CreateEl(
        doc,
        'p',
        'mj-inbox-modal-sub mj-inbox-ca-subtitle',
        'Manage email, chat, and team channel sources synced into your Unified Inbox.',
      ),
    );

    const right = CreateEl(doc, 'div', 'mj-inbox-ca-header-right');
    if (this.options.OnConnectAccount) {
      const connectBtn = CreateBtn(doc, 'mj-inbox-btn-primary mj-inbox-ca-connect-btn', '', 'inbox-channels-header-connect-btn');
      const plusIcon = CreateEl(doc, 'i', 'fa-solid fa-plus');
      plusIcon.setAttribute('aria-hidden', 'true');
      connectBtn.append(plusIcon, doc.createTextNode('Connect Account'));
      this.listeners.Add(connectBtn, 'click', () => {
        if (this.isSavingFooter) return;
        this.closePreservingDrafts();
        this.options.OnConnectAccount?.();
      });
      right.appendChild(connectBtn);
    }

    const closeBtn = CreateBtn(doc, 'mj-inbox-icon-btn mj-inbox-ca-close-btn', '', 'inbox-channels-close');
    closeBtn.setAttribute('aria-label', 'Close Connected Accounts and Channels');
    const xIcon = CreateEl(doc, 'i', 'fa-solid fa-xmark');
    xIcon.setAttribute('aria-hidden', 'true');
    closeBtn.appendChild(xIcon);
    this.listeners.Add(closeBtn, 'click', () => this.Close());
    right.appendChild(closeBtn);

    header.append(left, right);
    return header;
  }

  // ---------------------------------------------------------------------------
  // Master-Detail Body
  // ---------------------------------------------------------------------------

  private buildMasterDetailBody(doc: Document): HTMLElement {
    const body = CreateEl(doc, 'div', 'mj-inbox-ca-body');
    body.append(this.buildAccountRail(doc), this.buildDetailPane(doc));
    return body;
  }

  private buildAccountRail(doc: Document): HTMLElement {
    const rail = CreateEl(doc, 'aside', 'mj-inbox-ca-rail');
    rail.setAttribute('aria-label', 'Connected accounts list');

    const count = this.options.Accounts.length;
    rail.appendChild(
      CreateEl(doc, 'div', 'mj-inbox-ca-rail-label', `Connected Accounts (${count})`),
    );

    const selectedAcct = this.getSelectedAccount();
    const listWrap = CreateEl(doc, 'div', 'mj-inbox-ca-rail-list');
    listWrap.setAttribute('role', 'listbox');
    listWrap.setAttribute('aria-label', 'Connected accounts');

    if (count === 0) {
      listWrap.appendChild(
        CreateEl(doc, 'div', 'mj-inbox-ca-rail-empty', 'No accounts connected yet.'),
      );
    } else {
      for (const acct of this.options.Accounts) {
        const key = accountMapKey(acct.ID);
        const isSelected = this.activeMode === 'accounts' && Boolean(selectedAcct && InboxIdsEqual(selectedAcct.ID, acct.ID));
        const pres = resolveProviderPresentation(acct.DriverClass);

        const item = doc.createElement('button');
        item.type = 'button';
        item.className = isSelected ? 'mj-inbox-ca-acct-item is-active' : 'mj-inbox-ca-acct-item';
        item.dataset['testid'] = `inbox-account-row-${acct.ID}`;
        item.dataset['active'] = String(acct.IsActive);
        item.setAttribute('role', 'option');
        item.setAttribute('aria-selected', String(isSelected));
        this.listeners.Add(item, 'click', () => this.selectAccount(acct));
        this.listeners.Add(item, 'keydown', (event) => {
          const ke = event as KeyboardEvent;
          const accounts = this.options.Accounts;
          const idx = accounts.findIndex((a) => InboxIdsEqual(a.ID, acct.ID));
          if (idx < 0) return;
          if (ke.key === 'ArrowDown' && idx + 1 < accounts.length) {
            ke.preventDefault();
            const nextAcct = accounts[idx + 1]!;
            this.selectAccount(nextAcct);
            this.container?.querySelector<HTMLButtonElement>(`[data-testid="inbox-account-row-${nextAcct.ID}"]`)?.focus();
          } else if (ke.key === 'ArrowUp' && idx > 0) {
            ke.preventDefault();
            const prevAcct = accounts[idx - 1]!;
            this.selectAccount(prevAcct);
            this.container?.querySelector<HTMLButtonElement>(`[data-testid="inbox-account-row-${prevAcct.ID}"]`)?.focus();
          }
        });

        const iconBox = CreateEl(doc, 'div', `mj-inbox-ca-acct-icon ${pres.ToneClass}`);
        const iconEl = CreateEl(doc, 'i', pres.IconClass);
        iconEl.setAttribute('aria-hidden', 'true');
        iconBox.appendChild(iconEl);

        const meta = CreateEl(doc, 'div', 'mj-inbox-ca-acct-meta');
        const nameRow = CreateEl(doc, 'div', 'mj-inbox-ca-acct-name-row');
        nameRow.appendChild(CreateEl(doc, 'span', 'mj-inbox-ca-acct-name', acct.DisplayLabel));
        const dirtyDot = CreateEl(doc, 'span', 'mj-inbox-ca-unsaved-dot');
        dirtyDot.title = 'Unsaved changes';
        dirtyDot.setAttribute('aria-label', 'Unsaved changes');
        dirtyDot.hidden = !this.hasAccountUnsavedChanges(acct);
        this.railDirtyDotElByKey.set(key, dirtyDot);
        nameRow.appendChild(dirtyDot);
        meta.append(
          nameRow,
          CreateEl(doc, 'div', 'mj-inbox-ca-acct-sub', acct.AddressOrHandle || pres.ProviderLabel),
        );

        const badges = CreateEl(doc, 'div', 'mj-inbox-ca-acct-badges');
        badges.dataset['testid'] = `inbox-account-badges-${acct.ID}`;
        this.populateRailBadges(doc, badges, acct);
        this.railAccountBadgesElByKey.set(key, badges);
        meta.appendChild(badges);

        item.append(iconBox, meta);
        listWrap.appendChild(item);
      }
    }

    rail.appendChild(listWrap);

    // Optional rail footer links (My Connected Accounts / Register Downstream Plugin)
    if (this.options.OnOpenConnectedAccounts || this.options.OnRegisterDownstreamPlugin) {
      const railFooter = CreateEl(doc, 'div', 'mj-inbox-ca-rail-footer');
      if (this.options.OnRegisterDownstreamPlugin) {
        const regBtn = CreateBtn(
          doc,
          this.activeMode === 'register'
            ? 'mj-inbox-ca-rail-link is-active'
            : 'mj-inbox-ca-rail-link',
          '',
          'inbox-channels-tab-register',
        );
        const plugIcon = CreateEl(doc, 'i', 'fa-solid fa-plug-circle-plus');
        plugIcon.setAttribute('aria-hidden', 'true');
        regBtn.append(plugIcon, doc.createTextNode('Register Downstream Plugin'));
        this.listeners.Add(regBtn, 'click', () => {
          this.activeMode = this.activeMode === 'register' ? 'accounts' : 'register';
          this.registerError = null;
          this.Render();
        });
        railFooter.appendChild(regBtn);
      }
      if (this.options.OnOpenConnectedAccounts) {
        const manageBtn = CreateBtn(
          doc,
          'mj-inbox-ca-rail-link',
          '',
          'inbox-open-connected-accounts-btn',
        );
        const extIcon = CreateEl(doc, 'i', 'fa-solid fa-arrow-up-right-from-square');
        extIcon.setAttribute('aria-hidden', 'true');
        manageBtn.append(extIcon, doc.createTextNode('My Connected Accounts'));
        this.listeners.Add(manageBtn, 'click', () => {
          this.options.OnOpenConnectedAccounts?.(
            new OpenConnectedAccountsRequestedEventArgs('ChannelRegistry'),
          );
          this.Close();
        });
        railFooter.appendChild(manageBtn);
      }
      rail.appendChild(railFooter);
    }

    return rail;
  }

  private populateRailBadges(doc: Document, badgesEl: HTMLElement, acct: InboxAccountModel): void {
    ClearEl(badgesEl);
    const health = this.computeHealthBadge(acct, false);
    badgesEl.appendChild(this.buildStatusPill(doc, health.Label, health.Variant));
    const secondary = this.computeSecondaryRailBadge(acct);
    if (secondary) {
      badgesEl.appendChild(this.buildStatusPill(doc, secondary, 'muted', false));
    }
  }

  private buildStatusPill(
    doc: Document,
    label: string,
    variant: 'healthy' | 'warn' | 'danger' | 'muted',
    showDot = true,
  ): HTMLElement {
    const pill = CreateEl(doc, 'span', `mj-inbox-ca-pill mj-inbox-ca-pill--${variant}`);
    if (showDot) {
      const dot = CreateEl(doc, 'span', 'mj-inbox-ca-pill-dot');
      dot.setAttribute('aria-hidden', 'true');
      pill.appendChild(dot);
    }
    pill.appendChild(doc.createTextNode(label));
    return pill;
  }

  // ---------------------------------------------------------------------------
  // Right Detail Pane
  // ---------------------------------------------------------------------------

  private buildDetailPane(doc: Document): HTMLElement {
    const pane = CreateEl(doc, 'main', 'mj-inbox-ca-detail');
    pane.dataset['testid'] = 'inbox-ca-detail-pane';

    if (this.activeMode === 'register' && this.options.OnRegisterDownstreamPlugin) {
      const scrollArea = CreateEl(doc, 'div', 'mj-inbox-ca-detail-scroll');
      scrollArea.appendChild(this.buildRegisterPluginForm(doc));
      pane.appendChild(scrollArea);
      return pane;
    }

    const acct = this.getSelectedAccount();
    if (!acct) {
      const scrollArea = CreateEl(doc, 'div', 'mj-inbox-ca-detail-scroll');
      scrollArea.appendChild(this.buildNoAccountsEmptyState(doc));
      pane.appendChild(scrollArea);
      return pane;
    }

    const pinnedTop = CreateEl(doc, 'div', 'mj-inbox-ca-detail-top');
    pinnedTop.append(this.buildDetailHero(doc, acct), this.buildDetailSubTabs(doc, acct));
    pane.appendChild(pinnedTop);

    const scrollArea = CreateEl(doc, 'div', 'mj-inbox-ca-detail-scroll');

    const saveErr = this.channelSaveErrorByAccountId.get(accountMapKey(acct.ID));
    if (saveErr) {
      const errBanner = this.buildCallout(doc, 'danger', 'fa-solid fa-circle-exclamation', 'Unable to save changes', saveErr);
      errBanner.dataset['testid'] = `inbox-channel-save-error-${acct.ID}`;
      errBanner.setAttribute('role', 'alert');
      scrollArea.appendChild(errBanner);
    }

    switch (this.activeDetailTab) {
      case 'channels':
        this.appendChannelsTabContent(doc, scrollArea, acct);
        break;
      case 'folders':
        this.appendFoldersTabContent(doc, scrollArea, acct);
        break;
      case 'permissions':
        this.appendPermissionsTabContent(doc, scrollArea, acct);
        break;
      case 'sync':
      default:
        this.appendSyncTabContent(doc, scrollArea, acct);
        break;
    }

    pane.appendChild(scrollArea);
    return pane;
  }

  private buildNoAccountsEmptyState(doc: Document): HTMLElement {
    const wrap = CreateEl(doc, 'div', 'mj-inbox-ca-empty-state');
    wrap.dataset['testid'] = 'inbox-channels-empty-accounts';
    const icon = CreateEl(doc, 'div', 'mj-inbox-ca-empty-icon');
    const iEl = CreateEl(doc, 'i', 'fa-solid fa-plug');
    iEl.setAttribute('aria-hidden', 'true');
    icon.appendChild(iEl);
    wrap.append(
      icon,
      CreateEl(doc, 'h3', 'mj-inbox-ca-empty-title', 'No accounts connected yet'),
      CreateEl(
        doc,
        'p',
        'mj-inbox-ca-empty-desc',
        'Connect Microsoft 365 (Outlook & Teams), Google Gmail, or Slack to sync messages and team channels into your Unified Inbox.',
      ),
    );
    if (this.options.OnConnectAccount) {
      const cta = CreateBtn(doc, 'mj-inbox-btn-primary', '', 'inbox-channels-connect-account-btn');
      const plus = CreateEl(doc, 'i', 'fa-solid fa-plus');
      plus.setAttribute('aria-hidden', 'true');
      cta.append(plus, doc.createTextNode('Connect Account'));
      this.listeners.Add(cta, 'click', () => {
        this.Close();
        this.options.OnConnectAccount?.();
      });
      wrap.appendChild(cta);
    }
    return wrap;
  }

  private buildDetailHero(doc: Document, acct: InboxAccountModel): HTMLElement {
    const key = accountMapKey(acct.ID);
    const isSaving = this.savingAccountIds.has(key) || this.isSavingFooter;
    const isSyncing = this.syncingAccountIds.has(key);
    const isBackfilling = this.backfillingAccountIds.has(key);
    const pres = resolveProviderPresentation(acct.DriverClass);

    const hero = CreateEl(doc, 'div', 'mj-inbox-ca-hero');
    hero.dataset['testid'] = `inbox-ca-hero-${acct.ID}`;

    const left = CreateEl(doc, 'div', 'mj-inbox-ca-hero-left');
    const iconBox = CreateEl(doc, 'div', `mj-inbox-ca-hero-icon ${pres.ToneClass}`);
    const iconEl = CreateEl(doc, 'i', pres.IconClass);
    iconEl.setAttribute('aria-hidden', 'true');
    iconBox.appendChild(iconEl);

    const textCol = CreateEl(doc, 'div', 'mj-inbox-ca-hero-text');
    textCol.appendChild(CreateEl(doc, 'h3', 'mj-inbox-ca-hero-title', acct.DisplayLabel));

    const metaRow = CreateEl(doc, 'div', 'mj-inbox-ca-hero-meta');
    if (acct.AddressOrHandle) {
      metaRow.appendChild(CreateEl(doc, 'span', undefined, acct.AddressOrHandle));
      metaRow.appendChild(CreateEl(doc, 'span', 'mj-inbox-ca-meta-sep', '·'));
    }
    const health = this.computeHealthBadge(acct, true);
    const heroStatus = this.buildStatusPill(doc, health.Label, health.Variant);
    heroStatus.dataset['testid'] = `inbox-ca-hero-status-${acct.ID}`;
    metaRow.appendChild(heroStatus);

    const telemetryRow = CreateEl(doc, 'div', 'mj-inbox-ca-hero-telemetry');
    telemetryRow.appendChild(this.buildAccountSyncTelemetrySpan(doc, acct));
    textCol.append(metaRow, telemetryRow);
    left.append(iconBox, textCol);

    const actions = CreateEl(doc, 'div', 'mj-inbox-ca-hero-actions');

    const syncBtn = CreateBtn(doc, 'mj-inbox-btn-secondary mj-inbox-ca-hero-btn', '', `inbox-sync-acct-${acct.ID}`);
    const syncIcon = CreateEl(
      doc,
      'i',
      isSyncing ? 'fa-solid fa-rotate fa-spin' : 'fa-solid fa-rotate',
    );
    syncIcon.setAttribute('aria-hidden', 'true');
    syncBtn.append(syncIcon, doc.createTextNode(isSyncing ? 'Syncing…' : 'Sync Now'));
    syncBtn.disabled = !acct.IsActive || isSaving || isSyncing || isBackfilling || !this.options.OnSyncAccount;
    this.listeners.Add(syncBtn, 'click', () => {
      void this.handleSyncAccount(acct.ID);
    });
    actions.appendChild(syncBtn);

    if (this.options.OnLoadOlderHistory && acct.DriverClass !== 'MJCollaboration') {
      const backfillBtn = CreateBtn(
        doc,
        'mj-inbox-btn-secondary mj-inbox-ca-hero-btn',
        '',
        `inbox-backfill-acct-${acct.ID}`,
      );
      const histIcon = CreateEl(doc, 'i', 'fa-solid fa-clock-rotate-left');
      histIcon.setAttribute('aria-hidden', 'true');
      backfillBtn.append(histIcon, doc.createTextNode(isBackfilling ? 'Loading…' : 'Load Older'));
      backfillBtn.title = 'Fetch older messages within your configured sync history window';
      backfillBtn.disabled = !acct.IsActive || isSaving || isSyncing || isBackfilling;
      this.listeners.Add(backfillBtn, 'click', () => {
        void this.handleBackfillAccount(acct.ID);
      });
      actions.appendChild(backfillBtn);
    }

    hero.append(left, actions);
    return hero;
  }

  private buildDetailSubTabs(doc: Document, acct: InboxAccountModel): HTMLElement {
    const tabs = CreateEl(doc, 'div', 'mj-inbox-ca-tabs');
    tabs.setAttribute('role', 'tablist');
    tabs.setAttribute('aria-label', `${acct.DisplayLabel} configuration tabs`);

    const orderedTabs: Array<{ Id: InboxAccountDetailTab; TestId: string }> = [];
    const addTab = (
      id: InboxAccountDetailTab,
      iconClass: string,
      label: string,
      testId: string,
      badge?: { Text: string; Warn: boolean },
      isChannelsBadge = false,
    ): void => {
      orderedTabs.push({ Id: id, TestId: testId });
      const isActive = this.activeDetailTab === id;
      const btn = CreateBtn(
        doc,
        isActive ? 'mj-inbox-ca-tab is-active' : 'mj-inbox-ca-tab',
        '',
        testId,
      );
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', String(isActive));
      btn.tabIndex = isActive ? 0 : -1;
      const icon = CreateEl(doc, 'i', iconClass);
      icon.setAttribute('aria-hidden', 'true');
      btn.append(icon, doc.createTextNode(label));
      if (badge) {
        const badgeEl = CreateEl(
          doc,
          'span',
          badge.Warn ? 'mj-inbox-ca-tab-badge is-warn' : 'mj-inbox-ca-tab-badge',
          badge.Text,
        );
        badgeEl.dataset['testid'] = `${testId}-badge`;
        if (isChannelsBadge) {
          this.detailTabBadgeEl = badgeEl;
        }
        btn.appendChild(badgeEl);
      }
      this.listeners.Add(btn, 'click', () => this.selectDetailTab(id, acct));
      this.listeners.Add(btn, 'keydown', (event) => {
        const ke = event as KeyboardEvent;
        const idx = orderedTabs.findIndex((t) => t.Id === id);
        if (idx < 0) return;
        if (ke.key === 'ArrowRight') {
          ke.preventDefault();
          const next = orderedTabs[(idx + 1) % orderedTabs.length]!;
          this.selectDetailTab(next.Id, acct);
          this.container?.querySelector<HTMLButtonElement>(`[data-testid="${next.TestId}"]`)?.focus();
        } else if (ke.key === 'ArrowLeft') {
          ke.preventDefault();
          const prev = orderedTabs[(idx - 1 + orderedTabs.length) % orderedTabs.length]!;
          this.selectDetailTab(prev.Id, acct);
          this.container?.querySelector<HTMLButtonElement>(`[data-testid="${prev.TestId}"]`)?.focus();
        }
      });
      tabs.appendChild(btn);
    };

    if (
      IsChannelSubscriptionSupportedDriver(acct.DriverClass) &&
      (this.options.OnListDiscoverableChannels || this.options.OnUpdateChannelSubscription)
    ) {
      addTab(
        'channels',
        'fa-solid fa-hashtag',
        'Channels',
        'inbox-detail-tab-channels',
        this.computeChannelsTabBadge(acct),
        true,
      );
    }

    if (acct.DriverClass === 'OutlookGraph' && this.options.OnListAccountFolders) {
      const selectedCount = this.getDraftFolderSet(acct).size;
      addTab(
        'folders',
        'fa-solid fa-folder-open',
        'Folders',
        `inbox-folders-acct-${acct.ID}`,
        { Text: String(selectedCount), Warn: false },
      );
    }

    addTab('sync', 'fa-solid fa-sliders', 'Sync & History', 'inbox-detail-tab-sync');
    addTab(
      'permissions',
      'fa-solid fa-shield-halved',
      'Permissions & Health',
      'inbox-detail-tab-permissions',
      this.hasScopeIssue(acct) || acct.HealthStatus === 'ReauthRequired'
        ? { Text: '!', Warn: true }
        : undefined,
    );

    return tabs;
  }

  // ---------------------------------------------------------------------------
  // Sub-Tab 1: Channels (Active Picker / Missing Scopes Error / Off Empty State)
  // ---------------------------------------------------------------------------

  private appendChannelsTabContent(doc: Document, pane: HTMLElement, acct: InboxAccountModel): void {
    const key = accountMapKey(acct.ID);
    const isSaving = this.savingAccountIds.has(key) || this.isSavingFooter;
    const isLoading = this.loadingChannelsAccountIds.has(key);
    const isBlocked = this.isDiscoveryBlocked(acct);
    const status = this.getDiscoveryStatus(acct);
    const channels = this.discoverableChannelsByAccountId.get(key) ?? [];
    const draft = this.getDraftSubscription(acct);
    const pres = resolveProviderPresentation(acct.DriverClass);

    const panel = CreateEl(doc, 'div', 'mj-inbox-ca-tab-panel');
    panel.dataset['testid'] = `inbox-channel-sub-panel-${acct.ID}`;

    // 1. Missing Scopes / Admin Consent / Discovery Error Callout (always crystal-clear!)
    if (status && (status.AdminConsentRequired || status.MissingScopes.length > 0 || status.ErrorMessage)) {
      const isScopeMissing = status.AdminConsentRequired || status.MissingScopes.length > 0;
      const calloutTitle = isScopeMissing
        ? acct.DriverClass.toLowerCase().includes('teams')
          ? 'Additional Microsoft Teams permissions required'
          : `Additional ${pres.ProviderLabel} permissions required`
        : `Unable to load ${pres.ChannelNoun}`;
      const calloutDesc =
        status.WarningMessage ||
        status.ErrorMessage ||
        `Your current sign-in token does not include delegated channel permissions, so MemberJunction couldn't list your ${pres.ChannelNoun}. Reconnect this account to grant the missing scopes (your existing sync won't be interrupted):`;

      const callout = this.buildCallout(
        doc,
        isScopeMissing ? 'warning' : 'danger',
        isScopeMissing ? 'fa-solid fa-triangle-exclamation' : 'fa-solid fa-circle-exclamation',
        calloutTitle,
        calloutDesc,
        status.MissingScopes,
        this.buildDiscoveryCalloutActions(doc, acct, status.MissingScopes, isLoading),
      );
      callout.dataset['testid'] = isScopeMissing
        ? `inbox-channel-sub-notice-${acct.ID}`
        : `inbox-channel-sub-error-${acct.ID}`;
      callout.setAttribute('role', isScopeMissing ? 'status' : 'alert');
      panel.appendChild(callout);
    }

    // 2. Channel Sync Mode + Message Filter settings card
    const modeCard = CreateEl(doc, 'div', 'mj-inbox-ca-card');
    const modeRow = CreateEl(doc, 'div', 'mj-inbox-ca-setting-row');
    const modeText = CreateEl(doc, 'div', 'mj-inbox-ca-setting-text');
    const modeHelp =
      draft.Mode === 'all_except_suppressed'
        ? `Sync all ${pres.ChannelNoun} automatically — uncheck any noisy channels below to suppress them.`
        : draft.Mode === 'selected_only'
          ? 'Only explicitly checked channels below will sync into Unified Inbox.'
          : 'Channel syncing is turned off for this account.';
    modeText.append(
      CreateEl(doc, 'div', 'mj-inbox-ca-setting-label', 'Channel sync mode'),
      CreateEl(doc, 'div', 'mj-inbox-ca-setting-help', modeHelp),
    );

    const modeSeg = CreateEl(doc, 'div', 'mj-inbox-ca-segmented');
    modeSeg.setAttribute('role', 'group');
    modeSeg.setAttribute('aria-label', `Channel sync mode for ${acct.DisplayLabel}`);
    const modeOptions: ReadonlyArray<{ Value: ChannelSubscriptionMode; Label: string }> = [
      { Value: 'all_except_suppressed', Label: 'All channels (auto-include new)' },
      { Value: 'selected_only', Label: 'Selected only' },
      { Value: 'none', Label: 'Off' },
    ];
    for (const opt of modeOptions) {
      const btn = CreateBtn(
        doc,
        draft.Mode === opt.Value ? 'mj-inbox-ca-seg-btn is-active' : 'mj-inbox-ca-seg-btn',
        opt.Label,
        `inbox-ch-mode-${acct.ID}-${opt.Value}`,
      );
      btn.setAttribute('aria-pressed', String(draft.Mode === opt.Value));
      btn.disabled = isSaving || isBlocked;
      if (isBlocked) {
        btn.title = 'Reconnect account to modify channel settings';
      }
      this.listeners.Add(btn, 'click', () => {
        if (this.isDiscoveryBlocked(acct)) return;
        const latest = this.getDraftSubscription(acct);
        this.setDraftSubscription(acct, { ...latest, Mode: opt.Value });
        if (opt.Value !== 'none') {
          this.maybeAutoLoadChannels(acct);
        }
        this.Render();
      });
      modeSeg.appendChild(btn);
    }
    modeRow.append(modeText, modeSeg);
    modeCard.appendChild(modeRow);

    if (draft.Mode !== 'none') {
      const filterRow = CreateEl(doc, 'div', 'mj-inbox-ca-setting-row mj-inbox-ca-setting-row--divider');
      const filterText = CreateEl(doc, 'div', 'mj-inbox-ca-setting-text');
      filterText.append(
        CreateEl(doc, 'div', 'mj-inbox-ca-setting-label', 'Message filter'),
        CreateEl(
          doc,
          'div',
          'mj-inbox-ca-setting-help',
          "Choose whether every channel post appears in your Inbox or only threads you're mentioned/participating in.",
        ),
      );
      const filterSeg = CreateEl(doc, 'div', 'mj-inbox-ca-segmented');
      filterSeg.setAttribute('role', 'group');
      filterSeg.setAttribute('aria-label', `Message filter for ${acct.DisplayLabel}`);
      const filterOptions: ReadonlyArray<{ Value: ChannelSubscriptionFilterMode; Label: string }> = [
        { Value: 'all_messages', Label: 'All channel posts' },
        { Value: 'mentions_and_participating', Label: '@Mentions & participating' },
      ];
      for (const opt of filterOptions) {
        const btn = CreateBtn(
          doc,
          draft.FilterMode === opt.Value ? 'mj-inbox-ca-seg-btn is-active' : 'mj-inbox-ca-seg-btn',
          opt.Label,
          `inbox-ch-filter-${acct.ID}-${opt.Value}`,
        );
        btn.setAttribute('aria-pressed', String(draft.FilterMode === opt.Value));
        btn.disabled = isSaving || isBlocked;
        if (isBlocked) {
          btn.title = 'Reconnect account to modify message filter';
        }
        this.listeners.Add(btn, 'click', () => {
          if (this.isDiscoveryBlocked(acct)) return;
          const latest = this.getDraftSubscription(acct);
          this.setDraftSubscription(acct, { ...latest, FilterMode: opt.Value });
          this.Render();
        });
        filterSeg.appendChild(btn);
      }
      filterRow.append(filterText, filterSeg);
      modeCard.appendChild(filterRow);
    }

    panel.appendChild(modeCard);

    // 3. Loading / Off Empty State / Active Team-Grouped Channel Picker
    if (isLoading) {
      const loadingCard = CreateEl(doc, 'div', 'mj-inbox-ca-card mj-inbox-ca-loading-card');
      loadingCard.dataset['testid'] = `inbox-ch-loading-${acct.ID}`;
      loadingCard.setAttribute('role', 'status');
      loadingCard.setAttribute('aria-busy', 'true');
      const spin = CreateEl(doc, 'i', 'fa-solid fa-spinner fa-spin');
      spin.setAttribute('aria-hidden', 'true');
      loadingCard.append(spin, CreateEl(doc, 'span', undefined, `Discovering ${pres.ChannelNoun}…`));
      panel.appendChild(loadingCard);
    } else if (draft.Mode === 'none') {
      // Crystal-clear "Channels Off" empty state (fixes the two blank horizontal lines bug!)
      if (!isBlocked) {
        const enableBtn = CreateBtn(
          doc,
          'mj-inbox-btn-primary',
          '',
          `inbox-ch-enable-all-${acct.ID}`,
        );
        const sparkIcon = CreateEl(doc, 'i', 'fa-solid fa-wand-magic-sparkles');
        sparkIcon.setAttribute('aria-hidden', 'true');
        enableBtn.append(sparkIcon, doc.createTextNode('Enable All Channels & Customize'));
        enableBtn.disabled = isSaving;
        this.listeners.Add(enableBtn, 'click', () => {
          const latest = this.getDraftSubscription(acct);
          this.setDraftSubscription(acct, { ...latest, Mode: 'all_except_suppressed' });
          this.maybeAutoLoadChannels(acct);
          this.Render();
        });

        const offCallout = this.buildCallout(
          doc,
          'info',
          'fa-solid fa-circle-info',
          `${pres.ProviderLabel} syncing is currently turned off`,
          `Your account is connected, but no ${pres.ChannelNoun} are being pulled into Unified Inbox yet. Choose All channels (recommended — automatically picks up new channels you join while letting you suppress noisy ones) or Selected only to browse your channels.`,
          [],
          [enableBtn],
        );
        offCallout.dataset['testid'] = `inbox-ch-off-callout-${acct.ID}`;
        panel.appendChild(offCallout);
      }
    } else if (channels.length === 0) {
      if (!isBlocked) {
        const retryBtn = CreateBtn(doc, 'mj-inbox-btn-secondary', '', `inbox-ch-retry-${acct.ID}`);
        const retryIcon = CreateEl(doc, 'i', 'fa-solid fa-rotate-right');
        retryIcon.setAttribute('aria-hidden', 'true');
        retryBtn.append(retryIcon, doc.createTextNode('Retry Discovery'));
        this.listeners.Add(retryBtn, 'click', () => {
          void this.loadDiscoverableChannels(acct, true);
        });
        const emptyCallout = this.buildCallout(
          doc,
          'info',
          'fa-solid fa-circle-info',
          `No ${pres.ChannelNoun} discovered yet`,
          'MemberJunction did not find any joined channels for this account. If you recently joined a team or workspace, retry discovery.',
          [],
          this.options.OnListDiscoverableChannels ? [retryBtn] : [],
        );
        emptyCallout.dataset['testid'] = `inbox-ch-empty-${acct.ID}`;
        panel.appendChild(emptyCallout);
      }
    } else {
      panel.appendChild(this.buildActiveChannelPickerCard(doc, acct, channels, isSaving));
    }

    pane.appendChild(panel);
  }

  private buildDiscoveryCalloutActions(
    doc: Document,
    acct: InboxAccountModel,
    missingScopes: readonly string[],
    isLoading: boolean,
  ): HTMLElement[] {
    const actions: HTMLElement[] = [];
    const canReconnect = Boolean(
      this.options.OnReconnectAccount || this.options.OnConnectAccount || this.options.OnOpenConnectedAccounts,
    );
    if (canReconnect) {
      const reconnectBtn = CreateBtn(
        doc,
        'mj-inbox-ca-btn-warning',
        '',
        `inbox-ch-reconnect-${acct.ID}`,
      );
      const plugIcon = CreateEl(doc, 'i', 'fa-solid fa-plug-circle-check');
      plugIcon.setAttribute('aria-hidden', 'true');
      reconnectBtn.append(plugIcon, doc.createTextNode('Reconnect & Grant Permissions'));
      this.listeners.Add(reconnectBtn, 'click', () => this.triggerReconnect(acct, missingScopes));
      actions.push(reconnectBtn);
    }

    if (this.options.OnListDiscoverableChannels) {
      const retryBtn = CreateBtn(doc, 'mj-inbox-btn-secondary', '', `inbox-ch-retry-${acct.ID}`);
      const retryIcon = CreateEl(
        doc,
        'i',
        isLoading ? 'fa-solid fa-rotate-right fa-spin' : 'fa-solid fa-rotate-right',
      );
      retryIcon.setAttribute('aria-hidden', 'true');
      retryBtn.append(retryIcon, doc.createTextNode('Retry Discovery'));
      retryBtn.disabled = isLoading;
      this.listeners.Add(retryBtn, 'click', () => {
        void this.loadDiscoverableChannels(acct, true);
      });
      actions.push(retryBtn);
    }
    return actions;
  }

  private buildActiveChannelPickerCard(
    doc: Document,
    acct: InboxAccountModel,
    channels: readonly InboxDiscoverableChannelModel[],
    isSaving: boolean,
  ): HTMLElement {
    const key = accountMapKey(acct.ID);
    const card = CreateEl(doc, 'div', 'mj-inbox-ca-card mj-inbox-ca-picker-card');
    card.dataset['testid'] = `inbox-ch-picker-card-${acct.ID}`;

    const toolbar = CreateEl(doc, 'div', 'mj-inbox-ca-channel-toolbar');
    const searchWrap = CreateEl(doc, 'div', 'mj-inbox-ca-search-box');
    const searchIcon = CreateEl(doc, 'i', 'fa-solid fa-magnifying-glass mj-inbox-ca-search-icon');
    searchIcon.setAttribute('aria-hidden', 'true');

    const searchQuery = this.channelSearchByAccountId.get(key) ?? '';
    const searchInput = doc.createElement('input');
    searchInput.type = 'search';
    searchInput.className = 'mj-inbox-input mj-inbox-ca-search-input';
    searchInput.placeholder = 'Filter teams or channels...';
    searchInput.value = searchQuery;
    searchInput.dataset['testid'] = `inbox-ch-search-${acct.ID}`;
    searchInput.setAttribute('aria-label', `Filter teams or channels for ${acct.DisplayLabel}`);
    searchWrap.append(searchIcon, searchInput);

    const bulkLinks = CreateEl(doc, 'div', 'mj-inbox-ca-bulk-links');
    const selectAllBtn = CreateBtn(
      doc,
      'mj-inbox-ca-link-btn',
      `Select all (${channels.length})`,
      `inbox-ch-select-all-${acct.ID}`,
    );
    selectAllBtn.disabled = isSaving;

    const currentMode = this.getDraftSubscription(acct).Mode;
    const suppressAllBtn = CreateBtn(
      doc,
      'mj-inbox-ca-link-btn',
      currentMode === 'all_except_suppressed' ? 'Suppress all' : 'Clear all',
      `inbox-ch-suppress-all-${acct.ID}`,
    );
    suppressAllBtn.disabled = isSaving;
    bulkLinks.append(selectAllBtn, suppressAllBtn);
    toolbar.append(searchWrap, bulkLinks);

    const listContainer = CreateEl(doc, 'div', 'mj-inbox-ca-channel-groups');

    const filterVisible = (query: string): InboxDiscoverableChannelModel[] => {
      const qLower = query.trim().toLowerCase();
      if (!qLower) return [...channels];
      return channels.filter(
        (c) =>
          c.Name.toLowerCase().includes(qLower) ||
          (c.GroupName ?? '').toLowerCase().includes(qLower) ||
          (c.Description ?? '').toLowerCase().includes(qLower),
      );
    };

    const renderChannelListInPlace = (query: string): void => {
      this.listListeners.Clear();
      ClearEl(listContainer);

      const currentDraft = this.getDraftSubscription(acct);
      const visible = filterVisible(query);
      selectAllBtn.textContent = query.trim()
        ? `Select visible (${visible.length})`
        : `Select all (${channels.length})`;
      suppressAllBtn.textContent =
        currentDraft.Mode === 'all_except_suppressed'
          ? query.trim()
            ? 'Suppress visible'
            : 'Suppress all'
          : query.trim()
            ? 'Clear visible'
            : 'Clear all';

      if (visible.length === 0) {
        listContainer.appendChild(
          CreateEl(doc, 'div', 'mj-inbox-ca-search-empty', 'No channels match your filter.'),
        );
        return;
      }

      const grouped = new Map<string, InboxDiscoverableChannelModel[]>();
      for (const ch of visible) {
        const groupLabel = ch.GroupName?.trim() || 'Channels';
        const bucket = grouped.get(groupLabel) ?? [];
        bucket.push(ch);
        grouped.set(groupLabel, bucket);
      }

      for (const [groupLabel, groupChannels] of grouped.entries()) {
        const groupBox = CreateEl(doc, 'div', 'mj-inbox-ca-team-group');
        const groupHdr = CreateEl(doc, 'div', 'mj-inbox-ca-team-group-hdr');

        const titleSpan = CreateEl(doc, 'span', 'mj-inbox-ca-team-group-title');
        const grpIcon = CreateEl(
          doc,
          'i',
          acct.DriverClass.toLowerCase().includes('slack') ? 'fa-brands fa-slack' : 'fa-solid fa-users',
        );
        grpIcon.setAttribute('aria-hidden', 'true');
        titleSpan.append(grpIcon, doc.createTextNode(groupLabel));

        const countSpan = CreateEl(doc, 'span', 'mj-inbox-ca-team-group-count');
        const refreshGroupCount = (): void => {
          const latest = this.getDraftSubscription(acct);
          const inc = groupChannels.filter((c) => ShouldIncludeChannel(c.ID, latest)).length;
          countSpan.textContent = `${inc} of ${groupChannels.length} included`;
        };
        refreshGroupCount();

        groupHdr.append(titleSpan, countSpan);
        groupBox.appendChild(groupHdr);

        const grid = CreateEl(doc, 'div', 'mj-inbox-ca-channel-grid');
        for (const ch of groupChannels) {
          const label = CreateEl(doc, 'label', 'mj-inbox-ca-channel-item');
          const left = CreateEl(doc, 'span', 'mj-inbox-ca-channel-item-left');
          const cb = doc.createElement('input');
          cb.type = 'checkbox';
          cb.className = 'mj-inbox-ca-checkbox';
          cb.dataset['testid'] = `inbox-ch-checkbox-${acct.ID}-${ch.ID}`;
          const initiallyChecked = ShouldIncludeChannel(ch.ID, currentDraft);
          cb.checked = initiallyChecked;
          cb.disabled = isSaving;

          const chIcon = CreateEl(
            doc,
            'i',
            ch.IsPrivate ? 'fa-solid fa-lock mj-inbox-ca-ch-icon' : 'fa-solid fa-hashtag mj-inbox-ca-ch-icon',
          );
          chIcon.setAttribute('aria-hidden', 'true');
          left.append(cb, chIcon, CreateEl(doc, 'span', 'mj-inbox-ca-channel-name', ch.Name));
          label.appendChild(left);

          const tagsWrap = CreateEl(doc, 'span', 'mj-inbox-ca-channel-tags');
          const renderRowTags = (checked: boolean, mode: ChannelSubscriptionMode): void => {
            ClearEl(tagsWrap);
            if (ch.IsPrivate) {
              tagsWrap.appendChild(CreateEl(doc, 'span', 'mj-inbox-ca-ch-tag', 'Private'));
            }
            if (ch.IsShared) {
              tagsWrap.appendChild(CreateEl(doc, 'span', 'mj-inbox-ca-ch-tag', 'Shared'));
            }
            if (!checked && mode === 'all_except_suppressed') {
              tagsWrap.appendChild(CreateEl(doc, 'span', 'mj-inbox-ca-ch-tag mj-inbox-ca-ch-tag--suppressed', 'Suppressed'));
            }
          };
          renderRowTags(initiallyChecked, currentDraft.Mode);
          label.appendChild(tagsWrap);

          this.listListeners.Add(cb, 'change', () => {
            const latest = this.getDraftSubscription(acct);
            const updated = ToggleChannelInSubscription(latest, ch.ID, cb.checked);
            this.setDraftSubscription(acct, updated);
            const nowChecked = ShouldIncludeChannel(ch.ID, updated);
            cb.checked = nowChecked;
            renderRowTags(nowChecked, updated.Mode);
            refreshGroupCount();
            this.updateLiveChromeInPlace(acct);
          });

          grid.appendChild(label);
        }

        groupBox.appendChild(grid);
        listContainer.appendChild(groupBox);
      }
    };

    this.listeners.Add(searchInput, 'input', () => {
      this.channelSearchByAccountId.set(key, searchInput.value);
      renderChannelListInPlace(searchInput.value);
    });

    this.listeners.Add(selectAllBtn, 'click', () => {
      const targetChannels = filterVisible(searchInput.value);
      let next = this.getDraftSubscription(acct);
      for (const ch of targetChannels) {
        next = ToggleChannelInSubscription(next, ch.ID, true);
      }
      this.setDraftSubscription(acct, next);
      renderChannelListInPlace(searchInput.value);
      this.updateLiveChromeInPlace(acct);
    });

    this.listeners.Add(suppressAllBtn, 'click', () => {
      const targetChannels = filterVisible(searchInput.value);
      let next = this.getDraftSubscription(acct);
      for (const ch of targetChannels) {
        next = ToggleChannelInSubscription(next, ch.ID, false);
      }
      this.setDraftSubscription(acct, next);
      renderChannelListInPlace(searchInput.value);
      this.updateLiveChromeInPlace(acct);
    });

    renderChannelListInPlace(searchQuery);
    card.append(toolbar, listContainer);
    return card;
  }

  /**
   * Refreshes badges, tab count, and sticky modal footer in place without rebuilding the
   * channel search input (so typing and checkbox interactions never lose focus or scroll).
   */
  private updateLiveChromeInPlace(acct: InboxAccountModel): void {
    const doc = this.container?.ownerDocument;
    if (!doc) return;
    const key = accountMapKey(acct.ID);

    const railBadges = this.railAccountBadgesElByKey.get(key);
    if (railBadges) {
      this.populateRailBadges(doc, railBadges, acct);
    }

    const railDirtyDot = this.railDirtyDotElByKey.get(key);
    if (railDirtyDot) {
      railDirtyDot.hidden = !this.hasAccountUnsavedChanges(acct);
    }

    if (this.detailTabBadgeEl && IsChannelSubscriptionSupportedDriver(acct.DriverClass)) {
      const tabBadge = this.computeChannelsTabBadge(acct);
      this.detailTabBadgeEl.textContent = tabBadge.Text;
      this.detailTabBadgeEl.className = tabBadge.Warn
        ? 'mj-inbox-ca-tab-badge is-warn'
        : 'mj-inbox-ca-tab-badge';
    }

    this.refreshFooterChromeInPlace(doc);
  }

  // ---------------------------------------------------------------------------
  // Sub-Tab 2: Outlook Mail Folders (uses Sticky Modal Footer Save/Cancel!)
  // ---------------------------------------------------------------------------

  private appendFoldersTabContent(doc: Document, pane: HTMLElement, acct: InboxAccountModel): void {
    const key = accountMapKey(acct.ID);
    const isSaving = this.savingAccountIds.has(key) || this.isSavingFooter;
    const panel = CreateEl(doc, 'div', 'mj-inbox-ca-tab-panel');
    panel.dataset['testid'] = `inbox-folder-panel-${acct.ID}`;

    if (this.loadingFoldersAccountIds.has(key)) {
      const loadingCard = CreateEl(doc, 'div', 'mj-inbox-ca-card mj-inbox-ca-loading-card');
      loadingCard.setAttribute('role', 'status');
      loadingCard.setAttribute('aria-busy', 'true');
      const spin = CreateEl(doc, 'i', 'fa-solid fa-spinner fa-spin');
      spin.setAttribute('aria-hidden', 'true');
      loadingCard.append(spin, CreateEl(doc, 'span', undefined, 'Loading Microsoft Outlook mail folders…'));
      panel.appendChild(loadingCard);
      pane.appendChild(panel);
      return;
    }

    const err = this.folderErrorByAccountId.get(key);
    if (err) {
      const errCallout = this.buildCallout(doc, 'danger', 'fa-solid fa-circle-exclamation', 'Could not load mail folders', err);
      errCallout.setAttribute('role', 'alert');
      panel.appendChild(errCallout);
    }

    const folders = this.foldersByAccountId.get(key) ?? [];
    const selectedSet = this.getDraftFolderSet(acct);
    const itemsToRender: InboxAccountFolderModel[] =
      folders.length > 0
        ? folders
        : [{ ID: 'inbox', Name: 'Inbox', DisplayName: 'Inbox', IsSystemFolder: true }];

    const card = CreateEl(doc, 'div', 'mj-inbox-ca-card');
    card.append(
      CreateEl(doc, 'div', 'mj-inbox-ca-setting-label', 'Synced Outlook folders'),
      CreateEl(
        doc,
        'div',
        'mj-inbox-ca-setting-help',
        'Choose which Outlook folders sync into Unified Inbox (default: Inbox only). Save changes in the footer below.',
      ),
    );

    const grid = CreateEl(doc, 'div', 'mj-inbox-ca-channel-grid');
    for (const folder of itemsToRender) {
      const label = CreateEl(doc, 'label', 'mj-inbox-ca-channel-item');
      const left = CreateEl(doc, 'span', 'mj-inbox-ca-channel-item-left');
      const cb = doc.createElement('input');
      cb.type = 'checkbox';
      cb.className = 'mj-inbox-ca-checkbox';
      cb.dataset['testid'] = `inbox-folder-checkbox-${acct.ID}-${folder.Name}`;
      cb.checked = selectedSet.has(folder.Name.toLowerCase()) || selectedSet.has(folder.ID.toLowerCase());
      cb.disabled = isSaving;
      this.listeners.Add(cb, 'change', () => {
        const next = new Set(this.getDraftFolderSet(acct));
        if (cb.checked) {
          next.add(folder.Name.toLowerCase());
        } else {
          next.delete(folder.Name.toLowerCase());
          next.delete(folder.ID.toLowerCase());
        }
        this.setDraftFolderSet(acct, next);
        this.Render();
      });
      const fIcon = CreateEl(doc, 'i', 'fa-solid fa-folder mj-inbox-ca-ch-icon');
      fIcon.setAttribute('aria-hidden', 'true');
      left.append(cb, fIcon, CreateEl(doc, 'span', 'mj-inbox-ca-channel-name', folder.DisplayName || folder.Name));
      label.appendChild(left);
      if (typeof folder.UnreadCount === 'number' && folder.UnreadCount > 0) {
        label.appendChild(CreateEl(doc, 'span', 'mj-inbox-ca-ch-tag', `${folder.UnreadCount} unread`));
      } else if (typeof folder.MessageCount === 'number') {
        label.appendChild(CreateEl(doc, 'span', 'mj-inbox-ca-ch-tag', String(folder.MessageCount)));
      }
      grid.appendChild(label);
    }
    card.appendChild(grid);
    panel.appendChild(card);
    pane.appendChild(panel);
  }

  // ---------------------------------------------------------------------------
  // Sub-Tab 3: Sync & History
  // ---------------------------------------------------------------------------

  private appendSyncTabContent(doc: Document, pane: HTMLElement, acct: InboxAccountModel): void {
    const key = accountMapKey(acct.ID);
    const isSaving = this.savingAccountIds.has(key) || this.isSavingFooter;
    const panel = CreateEl(doc, 'div', 'mj-inbox-ca-tab-panel');
    panel.dataset['testid'] = `inbox-sync-panel-${acct.ID}`;

    if (acct.LastSyncError?.trim()) {
      const errCallout = this.buildCallout(
        doc,
        'danger',
        'fa-solid fa-circle-exclamation',
        'Last sync reported an error',
        acct.LastSyncError.trim(),
      );
      errCallout.dataset['testid'] = `inbox-account-sync-error-${acct.ID}`;
      errCallout.setAttribute('role', 'status');
      panel.appendChild(errCallout);
    }

    const syncPolicyErr = this.syncPolicyErrorByAccountId.get(key);
    if (syncPolicyErr) {
      const policyErrCallout = this.buildCallout(
        doc,
        'danger',
        'fa-solid fa-circle-exclamation',
        'Unable to update sync settings',
        syncPolicyErr,
      );
      policyErrCallout.dataset['testid'] = `inbox-sync-policy-error-${acct.ID}`;
      policyErrCallout.setAttribute('role', 'alert');
      panel.appendChild(policyErrCallout);
    }

    const syncCard = CreateEl(doc, 'div', 'mj-inbox-ca-card');
    let hasSyncRows = false;

    if (this.options.OnUpdateAccountSyncPolicy && acct.DriverClass !== 'MJCollaboration') {
      syncCard.appendChild(this.buildSyncLookbackRow(doc, acct, isSaving));
      hasSyncRows = true;
    }

    if (this.options.OnUpdateAccountSyncPolicy && acct.BackgroundSyncAllowUserOverride) {
      syncCard.appendChild(this.buildBackgroundSyncIntervalRow(doc, acct, isSaving, hasSyncRows));
      hasSyncRows = true;
    }

    if (this.options.OnUpdateAccountSyncPolicy) {
      const activeRow = CreateEl(
        doc,
        'div',
        hasSyncRows ? 'mj-inbox-ca-setting-row mj-inbox-ca-setting-row--divider' : 'mj-inbox-ca-setting-row',
      );
      const activeText = CreateEl(doc, 'div', 'mj-inbox-ca-setting-text');
      activeText.append(
        CreateEl(doc, 'div', 'mj-inbox-ca-setting-label', 'Account syncing'),
        CreateEl(
          doc,
          'div',
          'mj-inbox-ca-setting-help',
          acct.IsActive
            ? 'Active — new messages sync automatically and threads appear in Unified Inbox.'
            : 'Paused — background sync is paused and threads from this account are hidden from Inbox without deleting data.',
        ),
      );
      const toggleBtn = CreateBtn(
        doc,
        acct.IsActive ? 'mj-inbox-btn-secondary' : 'mj-inbox-btn-primary',
        '',
        `inbox-toggle-acct-${acct.ID}`,
      );
      toggleBtn.setAttribute('aria-pressed', String(acct.IsActive));
      const tIcon = CreateEl(doc, 'i', acct.IsActive ? 'fa-solid fa-pause' : 'fa-solid fa-play');
      tIcon.setAttribute('aria-hidden', 'true');
      toggleBtn.append(tIcon, doc.createTextNode(acct.IsActive ? 'Pause Account' : 'Resume Account'));
      toggleBtn.disabled = isSaving;
      this.listeners.Add(toggleBtn, 'click', () => {
        void this.handleToggleAccountActive(acct);
      });
      activeRow.append(activeText, toggleBtn);
      syncCard.appendChild(activeRow);
      hasSyncRows = true;
    }

    if (!hasSyncRows) {
      syncCard.appendChild(
        CreateEl(
          doc,
          'div',
          'mj-inbox-ca-setting-help',
          'This native channel syncs automatically with MemberJunction in real time.',
        ),
      );
    }

    panel.appendChild(syncCard);

    // Disconnect / Manage account card
    if (this.options.OnDisconnectAccount || this.options.OnOpenConnectedAccounts) {
      const dangerCard = CreateEl(doc, 'div', 'mj-inbox-ca-card');
      const row = CreateEl(doc, 'div', 'mj-inbox-ca-setting-row');
      const text = CreateEl(doc, 'div', 'mj-inbox-ca-setting-text');
      text.append(
        CreateEl(doc, 'div', 'mj-inbox-ca-setting-label', 'Manage or disconnect account'),
        CreateEl(
          doc,
          'div',
          'mj-inbox-ca-setting-help',
          'Revoke OAuth tokens, edit agent access bindings, or remove this connected account.',
        ),
      );
      const btn = CreateBtn(
        doc,
        'mj-inbox-btn-secondary',
        '',
        `inbox-disconnect-acct-${acct.ID}`,
      );
      const icon = CreateEl(
        doc,
        'i',
        this.options.OnDisconnectAccount ? 'fa-solid fa-link-slash' : 'fa-solid fa-arrow-up-right-from-square',
      );
      icon.setAttribute('aria-hidden', 'true');
      btn.append(
        icon,
        doc.createTextNode(this.options.OnDisconnectAccount ? 'Disconnect Account' : 'Manage in My Connected Accounts'),
      );
      this.listeners.Add(btn, 'click', () => {
        if (this.options.OnDisconnectAccount) {
          this.options.OnDisconnectAccount(acct);
        } else {
          this.options.OnOpenConnectedAccounts?.(
            new OpenConnectedAccountsRequestedEventArgs('ChannelRegistry'),
          );
          this.Close();
        }
      });
      row.append(text, btn);
      dangerCard.appendChild(row);
      panel.appendChild(dangerCard);
    }

    pane.appendChild(panel);
  }

  // ---------------------------------------------------------------------------
  // Sub-Tab 4: Permissions & Health
  // ---------------------------------------------------------------------------

  private appendPermissionsTabContent(doc: Document, pane: HTMLElement, acct: InboxAccountModel): void {
    const pres = resolveProviderPresentation(acct.DriverClass);
    const status = this.getDiscoveryStatus(acct);
    const missingScopes = status?.MissingScopes ?? [];
    const missingSet = new Set(missingScopes.map((s) => s.toLowerCase()));
    const panel = CreateEl(doc, 'div', 'mj-inbox-ca-tab-panel');
    panel.dataset['testid'] = `inbox-permissions-panel-${acct.ID}`;

    // Token & Connection Health card
    const healthCard = CreateEl(doc, 'div', 'mj-inbox-ca-card');
    const healthRow = CreateEl(doc, 'div', 'mj-inbox-ca-setting-row');
    const healthText = CreateEl(doc, 'div', 'mj-inbox-ca-setting-text');
    const healthBadge = this.computeHealthBadge(acct, true);
    const headingWrap = CreateEl(doc, 'div', 'mj-inbox-ca-inline-heading');
    headingWrap.append(
      CreateEl(doc, 'span', 'mj-inbox-ca-setting-label', 'Connection & Token Health'),
      this.buildStatusPill(doc, healthBadge.Label, healthBadge.Variant),
    );
    const healthSub =
      missingScopes.length > 0
        ? `Missing ${missingScopes.length} required delegated OAuth scope${missingScopes.length === 1 ? '' : 's'}. Reconnect to grant access.`
        : acct.HealthStatus === 'ReauthRequired'
          ? 'Your access token has expired or been revoked. Reconnect to resume syncing.'
          : 'OAuth credentials are valid and stored securely (System-only) in MJ: Credentials.';
    healthText.append(headingWrap, CreateEl(doc, 'div', 'mj-inbox-ca-setting-help', healthSub));

    const healthActions = CreateEl(doc, 'div', 'mj-inbox-ca-inline-actions');
    if (
      pres.SupportsOAuthReconnect &&
      (this.options.OnReconnectAccount || this.options.OnConnectAccount || this.options.OnOpenConnectedAccounts)
    ) {
      const needsAttention = missingScopes.length > 0 || acct.HealthStatus === 'ReauthRequired';
      const reconBtn = CreateBtn(
        doc,
        needsAttention ? 'mj-inbox-ca-btn-warning' : 'mj-inbox-btn-secondary',
        '',
        `inbox-perm-reconnect-${acct.ID}`,
      );
      const rIcon = CreateEl(doc, 'i', 'fa-solid fa-plug-circle-check');
      rIcon.setAttribute('aria-hidden', 'true');
      reconBtn.append(
        rIcon,
        doc.createTextNode(needsAttention ? 'Reconnect & Grant Permissions' : 'Reconnect Account'),
      );
      this.listeners.Add(reconBtn, 'click', () => this.triggerReconnect(acct, missingScopes));
      healthActions.appendChild(reconBtn);
    }
    healthRow.append(healthText, healthActions);
    healthCard.appendChild(healthRow);

    if (acct.LastSyncError?.trim()) {
      const errEl = CreateEl(doc, 'div', 'mj-inbox-account-sync-error', acct.LastSyncError.trim());
      errEl.dataset['testid'] = `inbox-perm-sync-error-${acct.ID}`;
      errEl.setAttribute('role', 'status');
      healthCard.appendChild(errEl);
    }

    panel.appendChild(healthCard);

    // OAuth Scopes card
    const scopesCard = CreateEl(doc, 'div', 'mj-inbox-ca-card');
    scopesCard.append(
      CreateEl(doc, 'div', 'mj-inbox-ca-setting-label', 'OAuth Scopes & Permissions'),
      CreateEl(
        doc,
        'div',
        'mj-inbox-ca-setting-help',
        pres.DefaultScopes.length > 0
          ? `Delegated scopes used by ${pres.ProviderLabel} to sync and discover conversations.`
          : 'Native MemberJunction channel — uses your active MemberJunction session without external OAuth tokens.',
      ),
    );

    const allScopes = Array.from(new Set([...missingScopes, ...pres.DefaultScopes]));
    if (allScopes.length > 0) {
      const chips = CreateEl(doc, 'div', 'mj-inbox-ca-scope-chips');
      for (const scope of allScopes) {
        const isMissing = missingSet.has(scope.toLowerCase());
        const chip = CreateEl(
          doc,
          'span',
          isMissing ? 'mj-inbox-ca-scope-chip mj-inbox-ca-scope-chip--missing' : 'mj-inbox-ca-scope-chip mj-inbox-ca-scope-chip--granted',
        );
        const sIcon = CreateEl(
          doc,
          'i',
          isMissing ? 'fa-solid fa-triangle-exclamation' : 'fa-solid fa-circle-check',
        );
        sIcon.setAttribute('aria-hidden', 'true');
        chip.append(sIcon, doc.createTextNode(scope));
        chips.appendChild(chip);
      }
      scopesCard.appendChild(chips);
    }

    scopesCard.appendChild(
      CreateEl(
        doc,
        'div',
        'mj-inbox-ca-security-note',
        'Tokens stay System-only in MJ: Credentials and are never exposed to browser clients.',
      ),
    );
    panel.appendChild(scopesCard);
    pane.appendChild(panel);
  }

  // ---------------------------------------------------------------------------
  // Callout Builder (Warning / Danger / Info)
  // ---------------------------------------------------------------------------

  private buildCallout(
    doc: Document,
    variant: 'warning' | 'danger' | 'info',
    iconClass: string,
    title: string,
    description: string,
    scopeChips: readonly string[] = [],
    actionButtons: readonly HTMLElement[] = [],
  ): HTMLElement {
    const box = CreateEl(doc, 'div', `mj-inbox-ca-callout mj-inbox-ca-callout--${variant}`);
    const icon = CreateEl(doc, 'i', `${iconClass} mj-inbox-ca-callout-icon`);
    icon.setAttribute('aria-hidden', 'true');

    const body = CreateEl(doc, 'div', 'mj-inbox-ca-callout-body');
    body.append(
      CreateEl(doc, 'div', 'mj-inbox-ca-callout-title', title),
      CreateEl(doc, 'div', 'mj-inbox-ca-callout-desc', description),
    );

    if (scopeChips.length > 0) {
      const chipsWrap = CreateEl(doc, 'div', 'mj-inbox-ca-scope-chips');
      for (const scope of scopeChips) {
        const chip = CreateEl(doc, 'span', 'mj-inbox-ca-scope-chip mj-inbox-ca-scope-chip--missing', scope);
        chipsWrap.appendChild(chip);
      }
      body.appendChild(chipsWrap);
    }

    if (actionButtons.length > 0) {
      const actionsWrap = CreateEl(doc, 'div', 'mj-inbox-ca-callout-actions');
      for (const btn of actionButtons) {
        actionsWrap.appendChild(btn);
      }
      body.appendChild(actionsWrap);
    }

    box.append(icon, body);
    return box;
  }

  // ---------------------------------------------------------------------------
  // Sticky Modal Footer
  // ---------------------------------------------------------------------------

  private buildFooter(doc: Document): HTMLElement {
    const isConfirming = this.pendingDiscardConfirmation && this.getDirtyAccounts().length > 0;
    const footer = CreateEl(
      doc,
      'div',
      isConfirming ? 'mj-inbox-modal-footer mj-inbox-ca-footer mj-inbox-ca-footer--confirm' : 'mj-inbox-modal-footer mj-inbox-ca-footer',
    );
    this.footerEl = footer;

    const statusEl = CreateEl(doc, 'div', 'mj-inbox-ca-footer-status');
    statusEl.dataset['testid'] = 'inbox-channels-footer-status';
    this.footerStatusEl = statusEl;

    const actions = CreateEl(doc, 'div', 'mj-inbox-modal-actions mj-inbox-ca-footer-actions');
    this.footerActionsEl = actions;

    if (isConfirming) {
      const dirtyCount = this.getDirtyAccounts().length;
      const warnIcon = CreateEl(doc, 'i', 'fa-solid fa-triangle-exclamation');
      warnIcon.setAttribute('aria-hidden', 'true');
      statusEl.append(
        warnIcon,
        CreateEl(
          doc,
          'span',
          undefined,
          `Discard unsaved changes on ${dirtyCount} account${dirtyCount === 1 ? '' : 's'}?`,
        ),
      );

      // MJ Convention: Primary / decisive action LEFT, secondary Keep Editing RIGHT
      const discardBtn = CreateBtn(doc, 'mj-inbox-ca-btn-danger', 'Discard Changes', 'inbox-channels-confirm-discard');
      this.listeners.Add(discardBtn, 'click', () => this.Close(true));

      const keepBtn = CreateBtn(doc, 'mj-inbox-btn-secondary', 'Keep Editing', 'inbox-channels-keep-editing');
      this.listeners.Add(keepBtn, 'click', () => {
        this.pendingDiscardConfirmation = false;
        this.Render();
      });

      actions.append(discardBtn, keepBtn);
      footer.append(statusEl, actions);
      return footer;
    }

    // MJ Convention: Primary Save LEFT, Secondary Cancel RIGHT
    const saveBtn = CreateBtn(doc, 'mj-inbox-btn-primary mj-inbox-ca-save-btn', '', 'inbox-channels-save-btn');
    this.listeners.Add(saveBtn, 'click', () => {
      void this.handleFooterSaveChanges();
    });
    this.footerSaveBtnEl = saveBtn;

    const cancelBtn = CreateBtn(doc, 'mj-inbox-btn-secondary', 'Cancel', 'inbox-channels-cancel-btn');
    cancelBtn.disabled = this.isSavingFooter;
    this.listeners.Add(cancelBtn, 'click', () => this.Close());

    actions.append(saveBtn, cancelBtn);
    footer.append(statusEl, actions);

    this.refreshFooterChromeInPlace(doc);
    return footer;
  }

  private refreshFooterChromeInPlace(doc: Document): void {
    const statusEl = this.footerStatusEl;
    const saveBtn = this.footerSaveBtnEl;
    if (!statusEl || !saveBtn) return;

    ClearEl(statusEl);
    const selectedAcct = this.getSelectedAccount();
    const savableDirtyAccounts = this.getSavableDirtyAccounts();
    const selectedIsBlocked = Boolean(
      selectedAcct &&
        (this.activeDetailTab === 'channels' || this.activeDetailTab === 'permissions') &&
        this.isDiscoveryBlocked(selectedAcct),
    );
    // Allow saving non-blocked dirty accounts even when another account is discovery-blocked (Opus M2)
    const canSave = savableDirtyAccounts.length > 0 && !this.isSavingFooter;

    if (this.isSavingFooter) {
      const spin = CreateEl(doc, 'i', 'fa-solid fa-spinner fa-spin');
      spin.setAttribute('aria-hidden', 'true');
      statusEl.append(spin, CreateEl(doc, 'span', undefined, 'Saving changes…'));
    } else if (savableDirtyAccounts.length > 0) {
      const dot = CreateEl(doc, 'span', 'mj-inbox-ca-unsaved-dot');
      dot.setAttribute('aria-hidden', 'true');
      const primaryDirty =
        selectedAcct && savableDirtyAccounts.some((a) => InboxIdsEqual(a.ID, selectedAcct.ID))
          ? selectedAcct
          : savableDirtyAccounts[0]!;
      const summary = this.describeUnsavedAccountChanges(primaryDirty);
      const extra =
        savableDirtyAccounts.length > 1
          ? ` (+${savableDirtyAccounts.length - 1} more account${savableDirtyAccounts.length > 2 ? 's' : ''})`
          : '';
      const blockedNote = selectedIsBlocked ? ' · Reconnect required for current account' : '';

      const textSpan = CreateEl(doc, 'span');
      textSpan.append(
        doc.createTextNode('Unsaved changes on '),
        CreateEl(doc, 'strong', undefined, primaryDirty.DisplayLabel),
        doc.createTextNode(`${summary ? ` (${summary})` : ''}${extra}${blockedNote}`),
      );
      statusEl.append(dot, textSpan);
    } else if (selectedIsBlocked) {
      statusEl.appendChild(
        CreateEl(doc, 'span', undefined, 'Reconnect required before channel preferences can be saved.'),
      );
    } else if (
      selectedAcct &&
      IsChannelSubscriptionSupportedDriver(selectedAcct.DriverClass) &&
      this.getDraftSubscription(selectedAcct).Mode === 'none'
    ) {
      const pres = resolveProviderPresentation(selectedAcct.DriverClass);
      statusEl.appendChild(
        CreateEl(doc, 'span', undefined, `All changes saved · ${pres.ProviderLabel} sync is off`),
      );
    } else {
      const check = CreateEl(doc, 'i', 'fa-solid fa-circle-check mj-inbox-ca-saved-icon');
      check.setAttribute('aria-hidden', 'true');
      statusEl.append(check, CreateEl(doc, 'span', undefined, 'All changes saved'));
    }

    ClearEl(saveBtn);
    const saveIcon = CreateEl(
      doc,
      'i',
      this.isSavingFooter ? 'fa-solid fa-spinner fa-spin' : 'fa-solid fa-check',
    );
    saveIcon.setAttribute('aria-hidden', 'true');
    saveBtn.append(saveIcon, doc.createTextNode(this.isSavingFooter ? 'Saving…' : 'Save Changes'));
    saveBtn.disabled = !canSave;
  }

  private describeUnsavedAccountChanges(acct: InboxAccountModel): string {
    const key = accountMapKey(acct.ID);
    const parts: string[] = [];
    if (this.dirtyChannelAccountKeys.has(key)) {
      const draft = this.getDraftSubscription(acct);
      if (draft.Mode === 'none') {
        parts.push('Channels off');
      } else {
        const { Included, Total } = this.countIncludedChannels(acct, draft);
        if (Total > 0) {
          parts.push(`${Included} of ${Total} channels included`);
        } else {
          parts.push(FormatChannelSubscriptionSummary(draft));
        }
      }
    }
    if (this.dirtyFolderAccountKeys.has(key)) {
      const count = this.getDraftFolderSet(acct).size;
      parts.push(count === 1 ? '1 folder selected' : `${count} folders selected`);
    }
    return parts.join(', ');
  }

  private async handleFooterSaveChanges(): Promise<void> {
    if (this.isSavingFooter) return;
    const savableAccounts = this.getSavableDirtyAccounts();
    if (savableAccounts.length === 0) return;

    // Snapshot all pending edits before the first await so nothing mid-flight can skip remaining accounts (Opus H1)
    const snapshot = savableAccounts.map((acct) => {
      const key = accountMapKey(acct.ID);
      const saveChannels =
        this.dirtyChannelAccountKeys.has(key) &&
        !this.isDiscoveryBlocked(acct) &&
        Boolean(this.options.OnUpdateChannelSubscription);
      const saveFolders =
        this.dirtyFolderAccountKeys.has(key) && Boolean(this.options.OnUpdateAccountSyncPolicy);
      const availableFolders = this.foldersByAccountId.get(key) ?? [
        { ID: 'inbox', Name: 'Inbox', DisplayName: 'Inbox', IsSystemFolder: true },
      ];
      const selectedLower = new Set(this.getDraftFolderSet(acct));
      const chosenNames = availableFolders
        .filter((f) => selectedLower.has(f.Name.toLowerCase()) || selectedLower.has(f.ID.toLowerCase()))
        .map((f) => f.Name);
      const includedFolders = chosenNames.length > 0 ? chosenNames : ['Inbox'];

      return {
        Account: acct,
        Key: key,
        SaveChannels: saveChannels,
        ChannelDraft: saveChannels ? NormalizeChannelSubscriptionConfig(this.getDraftSubscription(acct)) : null,
        SaveFolders: saveFolders,
        IncludedFolders: includedFolders,
      };
    });

    this.isSavingFooter = true;
    this.pendingDiscardConfirmation = false;
    for (const item of snapshot) {
      this.channelSaveErrorByAccountId.delete(item.Key);
      this.folderErrorByAccountId.delete(item.Key); // clear stale folder errors before retry (Opus L7)
    }
    this.Render();

    try {
      for (const item of snapshot) {
        if (item.SaveChannels && item.ChannelDraft && this.options.OnUpdateChannelSubscription) {
          try {
            // Omit ResetCursor so server resets cursors strictly when subscription semantically changed (M7).
            const res = await this.options.OnUpdateChannelSubscription({
              AccountID: item.Account.ID,
              Subscription: item.ChannelDraft,
            });
            if (res.Success) {
              const saved = NormalizeChannelSubscriptionConfig(res.Subscription ?? item.ChannelDraft);
              this.persistedSubscriptionByAccountId.set(item.Key, saved);
              this.draftSubscriptionByAccountId.set(item.Key, saved);
              this.dirtyChannelAccountKeys.delete(item.Key);
            } else {
              this.channelSaveErrorByAccountId.set(
                item.Key,
                res.ErrorMessage ?? 'Failed to save channel subscription.',
              );
            }
          } catch (err) {
            this.channelSaveErrorByAccountId.set(
              item.Key,
              err instanceof Error ? err.message : String(err),
            );
          }
        }

        if (item.SaveFolders && this.options.OnUpdateAccountSyncPolicy) {
          try {
            const res = await this.options.OnUpdateAccountSyncPolicy({
              AccountID: item.Account.ID,
              IncludedFolders: item.IncludedFolders,
              ResetCursor: true,
            });
            if (res.Success) {
              this.dirtyFolderAccountKeys.delete(item.Key);
              this.draftFoldersByAccountId.set(
                item.Key,
                new Set(item.IncludedFolders.map((f) => f.toLowerCase())),
              );
            } else {
              this.folderErrorByAccountId.set(item.Key, res.ErrorMessage ?? 'Failed to save folders.');
            }
          } catch (err) {
            this.folderErrorByAccountId.set(item.Key, err instanceof Error ? err.message : String(err));
          }
        }
      }
    } finally {
      this.isSavingFooter = false;
      if (this.container) this.Render();
    }
  }

  // ---------------------------------------------------------------------------
  // Reconnect Trigger
  // ---------------------------------------------------------------------------

  private triggerReconnect(acct: InboxAccountModel, missingScopes?: readonly string[]): void {
    const key = accountMapKey(acct.ID);
    // Invalidate discovery cache for this account so reopening after OAuth re-fetches fresh scopes (Opus H3)
    this.channelDiscoveryStatusByAccountId.delete(key);
    const scopes = missingScopes && missingScopes.length > 0 ? [...missingScopes] : undefined;
    if (this.options.OnReconnectAccount) {
      // Preserve unsaved drafts on sibling accounts when jumping out to OAuth reconnect (Opus M1)
      this.closePreservingDrafts();
      this.options.OnReconnectAccount(acct, scopes);
      return;
    }
    if (this.options.OnConnectAccount) {
      this.closePreservingDrafts();
      this.options.OnConnectAccount();
      return;
    }
    if (this.options.OnOpenConnectedAccounts) {
      this.options.OnOpenConnectedAccounts(new OpenConnectedAccountsRequestedEventArgs('AccountReconnect'));
      this.closePreservingDrafts();
    }
  }

  // ---------------------------------------------------------------------------
  // Async Data Loaders & Policy Handlers
  // ---------------------------------------------------------------------------

  private async loadDiscoverableChannels(acct: InboxAccountModel, forceReload = false): Promise<void> {
    if (!this.options.OnListDiscoverableChannels) return;
    const key = accountMapKey(acct.ID);
    if (!forceReload && this.loadingChannelsAccountIds.has(key)) return;

    const seq = (this.channelLoadSeqByAccountId.get(key) ?? 0) + 1;
    this.channelLoadSeqByAccountId.set(key, seq);
    this.loadingChannelsAccountIds.add(key);
    this.channelSaveErrorByAccountId.delete(key);
    this.Render();

    try {
      const res = await this.options.OnListDiscoverableChannels(acct.ID);
      if (this.channelLoadSeqByAccountId.get(key) !== seq) return;

      if (res.Success) {
        this.discoverableChannelsByAccountId.set(key, [...res.Channels]);
        const serverSub = NormalizeChannelSubscriptionConfig(res.Subscription);
        this.persistedSubscriptionByAccountId.set(key, serverSub);
        if (!this.dirtyChannelAccountKeys.has(key)) {
          this.draftSubscriptionByAccountId.set(key, serverSub);
        }
        const missingScopes = [...(res.MissingScopes ?? [])];
        const warning =
          res.WarningMessage ??
          (res.AdminConsentRequired
            ? missingScopes.length > 0
              ? `Admin consent is required for scopes: ${missingScopes.join(', ')}.`
              : 'Administrator consent is required to list channels for this account.'
            : null);
        this.channelDiscoveryStatusByAccountId.set(key, {
          Loaded: true,
          AdminConsentRequired: Boolean(res.AdminConsentRequired),
          MissingScopes: missingScopes,
          WarningMessage: warning,
          ErrorMessage: null,
        });
      } else {
        this.channelDiscoveryStatusByAccountId.set(key, {
          Loaded: true,
          AdminConsentRequired: Boolean(res.AdminConsentRequired),
          MissingScopes: [...(res.MissingScopes ?? [])],
          WarningMessage: res.WarningMessage ?? null,
          ErrorMessage: res.ErrorMessage ?? 'Could not load channels.',
        });
      }
    } catch (err) {
      if (this.channelLoadSeqByAccountId.get(key) !== seq) return;
      this.channelDiscoveryStatusByAccountId.set(key, {
        Loaded: true,
        AdminConsentRequired: false,
        MissingScopes: [],
        WarningMessage: null,
        ErrorMessage: err instanceof Error ? err.message : String(err),
      });
    } finally {
      if (this.channelLoadSeqByAccountId.get(key) === seq) {
        this.loadingChannelsAccountIds.delete(key);
        if (this.container) {
          this.Render();
        }
      }
    }
  }

  private async loadAccountFolders(acct: InboxAccountModel, renderFlyout: boolean): Promise<void> {
    const key = accountMapKey(acct.ID);
    this.folderErrorByAccountId.delete(key);
    if (!this.options.OnListAccountFolders) {
      this.Render();
      return;
    }
    const seq = (this.folderLoadSeqByAccountId.get(key) ?? 0) + 1;
    this.folderLoadSeqByAccountId.set(key, seq);
    this.loadingFoldersAccountIds.add(key);
    this.Render();
    try {
      const res = await this.options.OnListAccountFolders(acct.ID);
      if (this.folderLoadSeqByAccountId.get(key) !== seq) return;
      if (res.Success) {
        this.foldersByAccountId.set(key, res.Folders);
        if (!this.dirtyFolderAccountKeys.has(key) || renderFlyout) {
          const included = res.IncludedFolders.length > 0 ? res.IncludedFolders : ['Inbox'];
          this.draftFoldersByAccountId.set(key, new Set(included.map((f) => f.toLowerCase())));
        }
      } else {
        this.folderErrorByAccountId.set(key, res.ErrorMessage ?? 'Could not load Outlook folders.');
      }
    } catch (err) {
      if (this.folderLoadSeqByAccountId.get(key) !== seq) return;
      this.folderErrorByAccountId.set(key, err instanceof Error ? err.message : String(err));
    } finally {
      if (this.folderLoadSeqByAccountId.get(key) === seq) {
        this.loadingFoldersAccountIds.delete(key);
        if (this.container) {
          this.Render();
        }
      }
    }
  }

  private formatTelemetryTimestamp(iso: string | null | undefined): string | null {
    if (!iso || !iso.trim()) return null;
    const parsed = new Date(iso);
    if (Number.isNaN(parsed.getTime())) return null;
    return parsed.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  }

  private buildAccountSyncTelemetrySpan(doc: Document, acct: InboxAccountModel): HTMLElement {
    const parts: string[] = [];
    const lastSuccessText = this.formatTelemetryTimestamp(acct.LastSyncedAt);
    const lastAttemptText = this.formatTelemetryTimestamp(acct.LastBackgroundSyncAt);
    parts.push(`Last sync: ${lastSuccessText ?? 'Never'}`);
    if (lastAttemptText && (!lastSuccessText || lastAttemptText !== lastSuccessText) && acct.LastSyncError) {
      parts.push(`Last attempt: ${lastAttemptText}`);
    }
    if (acct.HealthStatus === 'ReauthRequired') {
      parts.push('Next sync: Paused (re-authentication required)');
    } else if (!acct.IsActive) {
      parts.push('Next sync: Paused (inactive)');
    } else if (acct.BackgroundSyncJobEnabled === false) {
      parts.push('Next sync: No scheduled sync for this account');
    } else {
      const nextSyncText = this.formatTelemetryTimestamp(acct.NextBackgroundSyncAt);
      if (nextSyncText) {
        parts.push(`Next sync: ${nextSyncText}`);
      } else {
        parts.push('Next sync: Due on next sweep');
      }
    }
    const el = CreateEl(doc, 'span', 'mj-inbox-account-telemetry', parts.join(' · '));
    el.dataset['testid'] = `inbox-account-telemetry-${acct.ID}`;
    return el;
  }

  private buildSyncLookbackRow(
    doc: Document,
    acct: InboxAccountModel,
    isSaving: boolean,
  ): HTMLElement {
    const row = CreateEl(doc, 'div', 'mj-inbox-ca-setting-row');
    row.dataset['testid'] = `inbox-lookback-row-${acct.ID}`;

    const maxDays =
      typeof acct.MaxSyncLookbackDays === 'number' && acct.MaxSyncLookbackDays > 0
        ? acct.MaxSyncLookbackDays
        : 365;
    const rawDays =
      typeof acct.SyncLookbackDays === 'number' && acct.SyncLookbackDays > 0
        ? acct.SyncLookbackDays
        : DEFAULT_INBOX_SYNC_LOOKBACK_DAYS;
    const effectiveDays = Math.min(rawDays, maxDays);

    const textCol = CreateEl(doc, 'div', 'mj-inbox-ca-setting-text');
    const titleWrap = CreateEl(doc, 'div', 'mj-inbox-ca-inline-heading');
    titleWrap.appendChild(CreateEl(doc, 'span', 'mj-inbox-ca-setting-label', 'Sync history window'));
    if (maxDays < 365) {
      const capPill = CreateEl(doc, 'span', 'mj-inbox-ca-ch-tag', `Org cap: ${maxDays}d`);
      capPill.dataset['testid'] = `inbox-lookback-cap-${acct.ID}`;
      titleWrap.appendChild(capPill);
    }
    textCol.append(
      titleWrap,
      CreateEl(
        doc,
        'div',
        'mj-inbox-ca-setting-help',
        'Controls how far back initial sync and Load Older backfill retrieve messages.',
      ),
    );

    const group = CreateEl(doc, 'div', 'mj-inbox-ca-segmented');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', `Sync history window for ${acct.DisplayLabel}`);

    for (const days of INBOX_SYNC_LOOKBACK_PRESET_DAYS) {
      const exceedsCap = days > maxDays;
      const isActive = !exceedsCap && effectiveDays === days;
      const btn = CreateBtn(
        doc,
        isActive ? 'mj-inbox-ca-seg-btn is-active' : 'mj-inbox-ca-seg-btn',
        days === 365 ? '1 year' : `${days}d`,
        `inbox-lookback-acct-${acct.ID}-${days}`,
      );
      btn.setAttribute('aria-pressed', String(isActive));
      btn.disabled = isSaving || exceedsCap || !acct.IsActive;
      if (exceedsCap) {
        btn.title = `Disabled by organization governance cap (max ${maxDays} days)`;
      }
      this.listeners.Add(btn, 'click', () => {
        if (!exceedsCap && effectiveDays !== days) {
          void this.handleUpdateLookbackDays(acct, days);
        }
      });
      group.appendChild(btn);
    }

    row.append(textCol, group);
    return row;
  }

  private buildBackgroundSyncIntervalRow(
    doc: Document,
    acct: InboxAccountModel,
    isSaving: boolean,
    withDivider: boolean,
  ): HTMLElement {
    const wrapper = CreateEl(
      doc,
      'div',
      withDivider ? 'mj-inbox-ca-setting-stack mj-inbox-ca-setting-row--divider' : 'mj-inbox-ca-setting-stack',
    );
    wrapper.dataset['testid'] = `inbox-bg-sync-interval-row-${acct.ID}`;

    const row = CreateEl(doc, 'div', 'mj-inbox-ca-setting-row');
    const minMin = Math.max(1, acct.BackgroundSyncMinIntervalMinutes ?? 1);
    const orgDefault = Math.max(
      minMin,
      acct.BackgroundSyncDefaultIntervalMinutes ?? DEFAULT_INBOX_BACKGROUND_SYNC_INTERVAL_MINUTES,
    );
    const currentOverride =
      typeof acct.BackgroundSyncIntervalMinutes === 'number' && acct.BackgroundSyncIntervalMinutes >= minMin
        ? acct.BackgroundSyncIntervalMinutes
        : null;
    const hasStoredOverride = typeof acct.BackgroundSyncIntervalMinutes === 'number';

    const textCol = CreateEl(doc, 'div', 'mj-inbox-ca-setting-text');
    textCol.append(
      CreateEl(doc, 'div', 'mj-inbox-ca-setting-label', 'Background sync interval'),
      CreateEl(
        doc,
        'div',
        'mj-inbox-ca-setting-help',
        `How often MemberJunction checks for new messages in the background (org default: ${orgDefault}m).`,
      ),
    );

    const group = CreateEl(doc, 'div', 'mj-inbox-ca-segmented');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', `Background sync interval for ${acct.DisplayLabel}`);

    const defaultBtn = CreateBtn(
      doc,
      !hasStoredOverride ? 'mj-inbox-ca-seg-btn is-active' : 'mj-inbox-ca-seg-btn',
      `Default (${orgDefault}m)`,
      `inbox-bg-sync-acct-${acct.ID}-default`,
    );
    defaultBtn.setAttribute('aria-pressed', String(!hasStoredOverride));
    defaultBtn.disabled = isSaving || !acct.IsActive;
    this.listeners.Add(defaultBtn, 'click', () => {
      if (hasStoredOverride) void this.handleUpdateBackgroundSyncInterval(acct, null);
    });
    group.appendChild(defaultBtn);

    for (const mins of INBOX_BACKGROUND_SYNC_INTERVAL_PRESET_MINUTES) {
      const belowMin = mins < minMin;
      const isActive = !belowMin && currentOverride === mins;
      const btn = CreateBtn(
        doc,
        isActive ? 'mj-inbox-ca-seg-btn is-active' : 'mj-inbox-ca-seg-btn',
        `${mins}m`,
        `inbox-bg-sync-acct-${acct.ID}-${mins}`,
      );
      btn.setAttribute('aria-pressed', String(isActive));
      btn.disabled = isSaving || belowMin || !acct.IsActive;
      if (belowMin) btn.title = `Disabled by organization minimum (${minMin}m)`;
      this.listeners.Add(btn, 'click', () => {
        if (!belowMin && currentOverride !== mins) void this.handleUpdateBackgroundSyncInterval(acct, mins);
      });
      group.appendChild(btn);
    }

    row.append(textCol, group);
    wrapper.appendChild(row);

    const intervalErr = this.intervalErrorByAccountId.get(accountMapKey(acct.ID));
    if (intervalErr) {
      const errEl = CreateEl(doc, 'div', 'mj-inbox-account-sync-error', intervalErr);
      errEl.setAttribute('role', 'alert');
      errEl.dataset['testid'] = `inbox-bg-sync-interval-error-${acct.ID}`;
      wrapper.appendChild(errEl);
    }
    return wrapper;
  }

  private async handleUpdateBackgroundSyncInterval(
    acct: InboxAccountModel,
    intervalMinutes: number | null,
  ): Promise<void> {
    if (!this.options.OnUpdateAccountSyncPolicy) return;
    const key = accountMapKey(acct.ID);
    if (this.savingAccountIds.has(key)) return;
    this.savingAccountIds.add(key);
    this.intervalErrorByAccountId.delete(key);
    this.Render();
    try {
      const res = await this.options.OnUpdateAccountSyncPolicy({
        AccountID: acct.ID,
        BackgroundSyncIntervalMinutes: intervalMinutes,
      });
      if (res && !res.Success) {
        this.intervalErrorByAccountId.set(key, res.ErrorMessage || 'Failed to save background sync interval.');
      }
    } catch (err) {
      this.intervalErrorByAccountId.set(
        key,
        err instanceof Error ? err.message : 'Failed to save background sync interval.',
      );
    } finally {
      this.savingAccountIds.delete(key);
      if (this.container) this.Render();
    }
  }

  private async handleUpdateLookbackDays(acct: InboxAccountModel, days: number): Promise<void> {
    if (!this.options.OnUpdateAccountSyncPolicy) return;
    const key = accountMapKey(acct.ID);
    if (this.savingAccountIds.has(key)) return;
    this.savingAccountIds.add(key);
    this.syncPolicyErrorByAccountId.delete(key);
    this.Render();
    try {
      const res = await this.options.OnUpdateAccountSyncPolicy({
        AccountID: acct.ID,
        SyncLookbackDays: days,
      });
      if (res && !res.Success) {
        this.syncPolicyErrorByAccountId.set(key, res.ErrorMessage || 'Failed to save sync history window.');
      }
    } catch (err) {
      this.syncPolicyErrorByAccountId.set(
        key,
        err instanceof Error ? err.message : 'Failed to save sync history window.',
      );
    } finally {
      this.savingAccountIds.delete(key);
      if (this.container) this.Render();
    }
  }

  private async handleBackfillAccount(accountID: string): Promise<void> {
    if (!this.options.OnLoadOlderHistory) return;
    const key = accountMapKey(accountID);
    if (this.backfillingAccountIds.has(key)) return;
    this.backfillingAccountIds.add(key);
    this.Render();
    try {
      await this.options.OnLoadOlderHistory(accountID);
    } catch (err) {
      this.syncPolicyErrorByAccountId.set(
        key,
        err instanceof Error ? err.message : 'Failed to load older history.',
      );
    } finally {
      this.backfillingAccountIds.delete(key);
      if (this.container) this.Render();
    }
  }

  private async handleSyncAccount(accountID: string): Promise<void> {
    if (!this.options.OnSyncAccount) return;
    const key = accountMapKey(accountID);
    if (this.syncingAccountIds.has(key)) return;
    this.syncingAccountIds.add(key);
    this.Render();
    try {
      await this.options.OnSyncAccount(accountID);
    } catch (err) {
      this.syncPolicyErrorByAccountId.set(
        key,
        err instanceof Error ? err.message : 'Failed to sync account.',
      );
    } finally {
      this.syncingAccountIds.delete(key);
      if (this.container) this.Render();
    }
  }

  private async handleToggleAccountActive(acct: InboxAccountModel): Promise<void> {
    if (!this.options.OnUpdateAccountSyncPolicy) return;
    const key = accountMapKey(acct.ID);
    if (this.savingAccountIds.has(key)) return;
    this.savingAccountIds.add(key);
    this.syncPolicyErrorByAccountId.delete(key);
    this.Render();
    try {
      const res = await this.options.OnUpdateAccountSyncPolicy({
        AccountID: acct.ID,
        IsActive: !acct.IsActive,
      });
      if (res && !res.Success) {
        this.syncPolicyErrorByAccountId.set(key, res.ErrorMessage || 'Failed to update account status.');
      }
    } catch (err) {
      this.syncPolicyErrorByAccountId.set(
        key,
        err instanceof Error ? err.message : 'Failed to update account status.',
      );
    } finally {
      this.savingAccountIds.delete(key);
      if (this.container) this.Render();
    }
  }

  // ---------------------------------------------------------------------------
  // Detached Left-Nav-Rail Outlook Folder Flyout
  // ---------------------------------------------------------------------------

  private renderFolderFlyout(doc: Document, account: InboxAccountModel, anchor: HTMLElement): void {
    const key = accountMapKey(account.ID);
    const isSaving = this.savingAccountIds.has(key);
    const panel = CreateEl(doc, 'div', 'mj-inbox-folder-panel mj-inbox-folder-flyout');
    panel.dataset['testid'] = `inbox-folder-panel-${account.ID}`;
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', `Outlook folders for ${account.AddressOrHandle}`);

    if (this.loadingFoldersAccountIds.has(key)) {
      panel.appendChild(CreateEl(doc, 'div', 'mj-inbox-rail-item-sub', 'Loading Microsoft Outlook mail folders...'));
    } else {
      const err = this.folderErrorByAccountId.get(key);
      if (err) {
        panel.appendChild(CreateEl(doc, 'div', 'mj-inbox-preflight', err));
      }
      const folders = this.foldersByAccountId.get(key) ?? [];
      const selectedSet = this.getDraftFolderSet(account);
      const itemsToRender: InboxAccountFolderModel[] =
        folders.length > 0
          ? folders
          : [{ ID: 'inbox', Name: 'Inbox', DisplayName: 'Inbox', IsSystemFolder: true }];

      panel.appendChild(
        CreateEl(
          doc,
          'div',
          'mj-inbox-rail-item-sub',
          'Choose which Outlook folders sync into Inbox (default: Inbox only).',
        ),
      );
      const grid = CreateEl(doc, 'div', 'mj-inbox-folder-list');
      for (const folder of itemsToRender) {
        const label = CreateEl(doc, 'label', 'mj-inbox-folder-item');
        const left = CreateEl(doc, 'span', 'mj-inbox-folder-item-left');
        const cb = doc.createElement('input');
        cb.type = 'checkbox';
        cb.dataset['testid'] = `inbox-folder-checkbox-${account.ID}-${folder.Name}`;
        cb.checked = selectedSet.has(folder.Name.toLowerCase()) || selectedSet.has(folder.ID.toLowerCase());
        this.listeners.Add(cb, 'change', () => {
          const next = new Set(this.getDraftFolderSet(account));
          if (cb.checked) {
            next.add(folder.Name.toLowerCase());
          } else {
            next.delete(folder.Name.toLowerCase());
            next.delete(folder.ID.toLowerCase());
          }
          this.setDraftFolderSet(account, next);
          this.Render();
        });
        left.append(cb, CreateEl(doc, 'span', 'mj-inbox-folder-item-name', folder.DisplayName || folder.Name));
        label.appendChild(left);
        grid.appendChild(label);
      }
      panel.appendChild(grid);

      const footerActions = CreateEl(doc, 'div', 'mj-inbox-modal-actions');
      const saveBtn = CreateBtn(
        doc,
        'mj-inbox-btn-primary',
        isSaving ? 'Saving...' : 'Save Folders',
        `inbox-save-folders-${account.ID}`,
      );
      saveBtn.disabled = isSaving || selectedSet.size === 0;
      this.listeners.Add(saveBtn, 'click', () => {
        void this.handleSaveFlyoutFolders(account, itemsToRender);
      });
      const cancelBtn = CreateBtn(doc, 'mj-inbox-btn-secondary', 'Cancel', `inbox-cancel-folders-${account.ID}`);
      cancelBtn.disabled = isSaving;
      this.listeners.Add(cancelBtn, 'click', () => this.Close());
      footerActions.append(saveBtn, cancelBtn);
      panel.appendChild(footerActions);
    }

    const parent = anchor.closest('.mj-inbox-nav-flyout, .mj-inbox-rail');
    const bounds = anchor.getBoundingClientRect();
    const edge = parent?.getBoundingClientRect().right ?? bounds.right;
    this.container?.appendChild(panel);
    const width = doc.documentElement.clientWidth;
    const height = doc.documentElement.clientHeight;
    panel.style.left = Math.max(8, Math.min(edge + 8, width - panel.offsetWidth - 8)) + 'px';
    panel.style.top = Math.max(8, Math.min(bounds.top, height - panel.offsetHeight - 8)) + 'px';
    this.listeners.Add(
      doc,
      'pointerdown',
      (event) => {
        if (event.target instanceof Node && !panel.contains(event.target) && !anchor.contains(event.target)) {
          this.Close();
        }
      },
      { capture: true },
    );
    this.listeners.Add(doc, 'keydown', (event) => {
      if ((event as KeyboardEvent).key === 'Escape') {
        this.Close();
        anchor.focus();
      }
    });
  }

  private async handleSaveFlyoutFolders(
    acct: InboxAccountModel,
    availableFolders: ReadonlyArray<InboxAccountFolderModel>,
  ): Promise<void> {
    if (!this.options.OnUpdateAccountSyncPolicy) return;
    const key = accountMapKey(acct.ID);
    if (this.savingAccountIds.has(key)) return;
    const selectedLower = this.getDraftFolderSet(acct);
    const chosenNames = availableFolders
      .filter((f) => selectedLower.has(f.Name.toLowerCase()) || selectedLower.has(f.ID.toLowerCase()))
      .map((f) => f.Name);
    const includedFolders = chosenNames.length > 0 ? chosenNames : ['Inbox'];

    this.savingAccountIds.add(key);
    this.folderErrorByAccountId.delete(key);
    this.Render();
    try {
      const res = await this.options.OnUpdateAccountSyncPolicy({
        AccountID: acct.ID,
        IncludedFolders: includedFolders,
        ResetCursor: true,
      });
      if (res.Success) {
        this.dirtyFolderAccountKeys.delete(key);
        this.openFoldersAccountId = null;
        this.folderAnchor = null;
      } else {
        this.folderErrorByAccountId.set(key, res.ErrorMessage ?? 'Failed to save folders.');
      }
    } catch (err) {
      this.folderErrorByAccountId.set(key, err instanceof Error ? err.message : String(err));
    } finally {
      this.savingAccountIds.delete(key);
      if (this.container) this.Render();
    }
  }

  // ---------------------------------------------------------------------------
  // Optional Downstream Plugin Registration View
  // ---------------------------------------------------------------------------

  private buildRegisterPluginForm(doc: Document): HTMLElement {
    const card = CreateEl(doc, 'div', 'mj-inbox-ca-card');
    card.append(
      CreateEl(doc, 'h3', 'mj-inbox-ca-hero-title', 'Register Downstream Channel Plugin'),
      CreateEl(
        doc,
        'p',
        'mj-inbox-ca-setting-help',
        'Register a custom or OpenApp channel integration to connect additional message sources.',
      ),
    );

    const grid = CreateEl(doc, 'div', 'mj-inbox-form-grid');

    const nameField = CreateEl(doc, 'label', 'mj-inbox-field', 'Display Name');
    const nameInput = doc.createElement('input');
    nameInput.className = 'mj-inbox-input';
    nameInput.dataset['testid'] = 'inbox-plugin-name-input';
    nameInput.placeholder = 'e.g. Support Tickets';
    nameInput.value = this.draftDisplayName;
    this.listeners.Add(nameInput, 'input', () => {
      this.draftDisplayName = nameInput.value;
    });
    nameField.appendChild(nameInput);

    const driverField = CreateEl(doc, 'label', 'mj-inbox-field', 'Provider Driver Key');
    const driverInput = doc.createElement('input');
    driverInput.className = 'mj-inbox-input';
    driverInput.dataset['testid'] = 'inbox-plugin-driver-input';
    driverInput.placeholder = 'e.g. BizAppsSupportTicket';
    driverInput.value = this.draftDriverClass;
    this.listeners.Add(driverInput, 'input', () => {
      this.draftDriverClass = driverInput.value;
    });
    driverField.appendChild(driverInput);

    grid.append(nameField, driverField);
    card.appendChild(grid);

    if (this.registerError) {
      card.appendChild(CreateEl(doc, 'div', 'mj-inbox-account-sync-error', this.registerError));
    }

    const actions = CreateEl(doc, 'div', 'mj-inbox-modal-actions');
    const registerBtn = CreateBtn(doc, 'mj-inbox-btn-primary', 'Register Channel Plugin', 'inbox-plugin-register-btn');
    this.listeners.Add(registerBtn, 'click', () => {
      void this.handleRegisterPlugin();
    });
    const backBtn = CreateBtn(doc, 'mj-inbox-btn-secondary', 'Back to Accounts', 'inbox-channels-tab-active');
    this.listeners.Add(backBtn, 'click', () => {
      this.activeMode = 'accounts';
      this.Render();
    });
    actions.append(registerBtn, backBtn);
    card.appendChild(actions);

    return card;
  }

  private async handleRegisterPlugin(): Promise<void> {
    if (!this.options.OnRegisterDownstreamPlugin) return;
    const displayName = this.draftDisplayName.trim();
    const driverClass = this.draftDriverClass.trim();
    if (!displayName || !driverClass) return;

    const nextPlugin: InboxChannelTypeModel = {
      ID: `plugin-${driverClass.toLowerCase()}`,
      Name: displayName,
      DisplayName: displayName,
      DriverClass: driverClass,
      Category: 'OpenApp',
      AuthMode: this.draftAuthMode,
      Icon: 'fa-solid fa-plug',
      IsActive: true,
      Capabilities: {
        Shape: 'Ticket',
        SupportsRichHtml: true,
        SupportsThreads: true,
        SupportsAttachments: true,
        ReadStateMode: 'Bidirectional',
        CachePolicy: 'NoCache',
        ExternalAudienceAware: true,
      },
    };
    try {
      const res = await this.options.OnRegisterDownstreamPlugin(nextPlugin);
      if (res && res.Success === false) {
        this.registerError = res.ErrorMessage ?? 'Unable to register channel plugin.';
        this.Render();
        return;
      }
      this.registerError = null;
      this.draftDisplayName = '';
      this.draftDriverClass = '';
      this.activeMode = 'accounts';
      this.Render();
    } catch (err) {
      this.registerError = err instanceof Error ? err.message : String(err);
      this.Render();
    }
  }
}
