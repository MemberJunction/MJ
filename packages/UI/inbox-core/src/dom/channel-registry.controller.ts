/**
 * L1 Vanilla DOM Controller #5: `MJInboxChannelRegistryController`.
 * Renders Connected Accounts & `@RegisterClass(BaseInboxChannelProvider)` Plugins modal,
 * direct navigation CTA to `My Connected Accounts`, and live downstream plugin registration tab.
 */

import { OpenConnectedAccountsRequestedEventArgs } from '../events/inbox-events.js';
import {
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
  DEFAULT_INBOX_SYNC_LOOKBACK_DAYS,
  DEFAULT_INBOX_BACKGROUND_SYNC_INTERVAL_MINUTES,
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
   * Optional host handler for registering a downstream channel plugin.
   * When omitted, the "+ Register Downstream Plugin" tab is hidden so the UI never fakes
   * an unpersisted registration that vanishes on refresh.
   */
  OnRegisterDownstreamPlugin?: (
    plugin: InboxChannelTypeModel,
  ) => Promise<{ Success: boolean; Plugin?: InboxChannelTypeModel; ErrorMessage?: string } | void> | void;
}

/** Standalone L1 Vanilla DOM Connected Accounts & Channel Plugin Registry modal controller. */
export class MJInboxChannelRegistryController {
  private container: HTMLElement | null = null;
  private options: InboxChannelRegistryControllerOptions;
  private readonly listeners = new InboxDomListenerBag();
  private activeTab: 'active' | 'register' = 'active';
  private draftDisplayName = '';
  private draftDriverClass = '';
  private draftAuthMode = 'NativeMJAuth';
  private registerError: string | null = null;
  private folderAnchor: HTMLElement | null = null;
  private openFoldersAccountId: string | null = null;
  private loadingFoldersAccountId: string | null = null;
  private savingAccountIds = new Set<string>();
  private syncingAccountIds = new Set<string>();
  private backfillingAccountIds = new Set<string>();
  private foldersByAccountId = new Map<string, InboxAccountFolderModel[]>();
  private draftFoldersByAccountId = new Map<string, Set<string>>();
  private folderErrorByAccountId = new Map<string, string>();
  private intervalErrorByAccountId = new Map<string, string>();
  private openChannelsAccountId: string | null = null;
  private loadingChannelsAccountId: string | null = null;
  private discoverableChannelsByAccountId = new Map<string, InboxDiscoverableChannelModel[]>();
  private draftSubscriptionByAccountId = new Map<string, ChannelSubscriptionConfig>();
  private channelSearchByAccountId = new Map<string, string>();
  private channelNoticeByAccountId = new Map<string, string>();
  private channelErrorByAccountId = new Map<string, string>();
  private channelLoadSeqByAccountId = new Map<string, number>();

  constructor(options: InboxChannelRegistryControllerOptions) {
    this.options = {
      ...options,
      ChannelTypes: [...options.ChannelTypes],
      Accounts: [...options.Accounts],
    };
  }

  public Mount(container: HTMLElement): void {
    this.container = container;
    this.Render();
  }

  public Update(next: Partial<InboxChannelRegistryControllerOptions>): void {
    this.options = {
      ...this.options,
      ...next,
      IsOpen: next.IsOpen !== undefined ? next.IsOpen : this.options.IsOpen,
      ChannelTypes: next.ChannelTypes ? [...next.ChannelTypes] : this.options.ChannelTypes,
      Accounts: next.Accounts ? [...next.Accounts] : this.options.Accounts,
    };
    if (!this.options.OnRegisterDownstreamPlugin && this.activeTab === 'register') {
      this.activeTab = 'active';
    }
    this.Render();
  }

  public Open(tab: 'active' | 'register' = 'active'): void {
    this.folderAnchor = null;
    this.activeTab = tab === 'register' && this.options.OnRegisterDownstreamPlugin ? 'register' : 'active';
    this.registerError = null;
    this.Update({ IsOpen: true });
  }

  /** The navigation rail and registry share the same live Outlook folder picker and save path. */
  public OpenFolders(account: InboxAccountModel, anchor: HTMLElement): void {
    if (this.folderAnchor === anchor && InboxIdsEqual(this.openFoldersAccountId, account.ID)) {
      this.Close();
      return;
    }
    this.folderAnchor = anchor;
    this.openFoldersAccountId = null;
    void this.handleToggleFolders(account);
  }

  public Close(): void {
    this.folderAnchor = null;
    this.openFoldersAccountId = null;
    this.openChannelsAccountId = null;
    this.options.IsOpen = false;
    this.Render();
    this.options.OnClose?.();
  }

  public GetIsOpen(): boolean {
    return this.options.IsOpen;
  }

  public Render(): void {
    if (!this.container) return;
    this.listeners.Clear();
    this.listListeners.Clear();
    ClearEl(this.container);

    const doc = this.container.ownerDocument;
    if (this.folderAnchor && this.openFoldersAccountId) {
      const account = this.options.Accounts.find(item => InboxIdsEqual(item.ID, this.openFoldersAccountId));
      if (account) {
        this.renderFolderFlyout(doc, account, this.folderAnchor);
        return;
      }
      this.folderAnchor = null;
    }
    const backdrop = CreateEl(doc, 'div', 'mj-inbox-modal-backdrop');
    backdrop.dataset['open'] = String(this.options.IsOpen);
    backdrop.dataset['testid'] = 'inbox-channel-registry-modal';

    if (!this.options.IsOpen) {
      this.container.appendChild(backdrop);
      return;
    }

    const modal = CreateEl(doc, 'div', 'mj-inbox-modal');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-label', 'Connected Accounts and Channel Plugins');

    modal.append(this.buildHeader(doc), this.buildBody(doc), this.buildFooter(doc));
    backdrop.appendChild(modal);
    this.container.appendChild(backdrop);
  }

  public Destroy(): void {
    this.listeners.Clear();
    this.listListeners.Clear();
    if (this.container) {
      ClearEl(this.container);
      this.container = null;
    }
  }

  private buildHeader(doc: Document): HTMLElement {
    const header = CreateEl(doc, 'div', 'mj-inbox-modal-header');
    const titleWrap = CreateEl(doc, 'div');
    titleWrap.append(
      CreateEl(doc, 'h2', 'mj-inbox-modal-title', 'Connected Accounts & Channel Plugins'),
      CreateEl(doc, 'p', 'mj-inbox-modal-sub', 'Manage your connected email, calendar, and messaging channels.'),
    );
    const closeBtn = CreateBtn(doc, 'mj-inbox-icon-btn', '×', 'inbox-channels-close');
    closeBtn.setAttribute('aria-label', 'Close channel registry');
    this.listeners.Add(closeBtn, 'click', () => this.Close());
    header.append(titleWrap, closeBtn);
    return header;
  }

  private buildBody(doc: Document): HTMLElement {
    const body = CreateEl(doc, 'div', 'mj-inbox-modal-body');

    const tabs = CreateEl(doc, 'div', 'mj-inbox-mode-tabs');
    tabs.setAttribute('role', 'tablist');

    const activeTabBtn = CreateBtn(doc, 'mj-inbox-mode-tab', 'Active Channels & Accounts', 'inbox-channels-tab-active');
    activeTabBtn.setAttribute('role', 'tab');
    activeTabBtn.setAttribute('aria-selected', String(this.activeTab === 'active'));
    this.listeners.Add(activeTabBtn, 'click', () => {
      this.activeTab = 'active';
      this.Render();
    });

    tabs.appendChild(activeTabBtn);
    if (this.options.OnRegisterDownstreamPlugin) {
      const registerTabBtn = CreateBtn(
        doc,
        'mj-inbox-mode-tab',
        '+ Register Downstream Plugin',
        'inbox-channels-tab-register',
      );
      registerTabBtn.setAttribute('role', 'tab');
      registerTabBtn.setAttribute('aria-selected', String(this.activeTab === 'register'));
      this.listeners.Add(registerTabBtn, 'click', () => {
        this.activeTab = 'register';
        this.registerError = null;
        this.Render();
      });
      tabs.appendChild(registerTabBtn);
    }
    body.appendChild(tabs);

    if (this.activeTab === 'active' || !this.options.OnRegisterDownstreamPlugin) {
      body.appendChild(this.buildActiveList(doc));
    } else {
      body.appendChild(this.buildRegisterPluginForm(doc));
    }

    return body;
  }

  private buildActiveList(doc: Document): HTMLElement {
    const list = CreateEl(doc, 'div', 'mj-inbox-card-list');

    if (this.options.Accounts.length > 0 || this.options.OnConnectAccount) {
      const sectionHead = CreateEl(doc, 'div', 'mj-inbox-channel-section-head');
      sectionHead.appendChild(CreateEl(doc, 'div', 'mj-inbox-rail-label', 'Connected Accounts'));
      if (this.options.OnConnectAccount) {
        const addBtn = CreateBtn(doc, 'mj-inbox-btn-subtle', '', 'inbox-channels-header-connect-btn');
        const addIcon = CreateEl(doc, 'i', 'fa-solid fa-plus');
        addIcon.setAttribute('aria-hidden', 'true');
        addBtn.append(addIcon, doc.createTextNode('Connect Account'));
        this.listeners.Add(addBtn, 'click', () => {
          this.Close();
          this.options.OnConnectAccount?.();
        });
        sectionHead.appendChild(addBtn);
      }
      list.appendChild(sectionHead);
    }

    if (this.options.Accounts.length === 0 && this.options.OnConnectAccount) {
      const emptyCard = CreateEl(doc, 'div', 'mj-inbox-account-card');
      emptyCard.dataset['testid'] = 'inbox-channels-empty-accounts';
      emptyCard.appendChild(
        CreateEl(
          doc,
          'div',
          'mj-inbox-rail-item-sub',
          'No accounts connected yet. Connect Microsoft 365, Google, or Slack directly from here.',
        ),
      );
      list.appendChild(emptyCard);
    }

    if (this.options.Accounts.length > 0) {
      for (const acct of this.options.Accounts) {
        const acctKey = acct.ID.toLowerCase();
        const isSaving = this.savingAccountIds.has(acctKey);
        const card = CreateEl(doc, 'div', 'mj-inbox-account-card');
        card.dataset['testid'] = `inbox-account-row-${acct.ID}`;
        card.dataset['active'] = String(acct.IsActive);

        const row = CreateEl(doc, 'div', 'mj-inbox-account-row');
        const info = CreateEl(doc, 'div');
        const folderNote =
          acct.DriverClass === 'OutlookGraph'
            ? ` · Folders: ${(acct.IncludedFolders && acct.IncludedFolders.length > 0 ? acct.IncludedFolders : ['Inbox']).join(', ')}`
            : IsChannelSubscriptionSupportedDriver(acct.DriverClass)
              ? ` · ${FormatChannelSubscriptionSummary(acct.ChannelSubscription)}`
              : '';
        info.append(
          CreateEl(doc, 'strong', undefined, acct.DisplayLabel),
          CreateEl(
            doc,
            'div',
            'mj-inbox-rail-item-sub',
            `${acct.AddressOrHandle} · ${acct.DriverClass} · ${acct.HealthStatus}${folderNote}`,
          ),
        );

        const actions = CreateEl(doc, 'div', 'mj-inbox-modal-actions');

        if (this.options.OnUpdateAccountSyncPolicy) {
          const toggleBtn = CreateBtn(
            doc,
            'mj-inbox-btn-subtle',
            acct.IsActive ? 'Active' : 'Hidden',
            `inbox-toggle-acct-${acct.ID}`,
          );
          toggleBtn.setAttribute('aria-pressed', String(acct.IsActive));
          toggleBtn.title = acct.IsActive
            ? 'Hide this account and its threads from Inbox without deleting data'
            : 'Show this account and its threads in Inbox';
          toggleBtn.disabled = isSaving;
          this.listeners.Add(toggleBtn, 'click', () => {
            void this.handleToggleAccountActive(acct);
          });
          actions.appendChild(toggleBtn);
        }

        if (acct.DriverClass === 'OutlookGraph' && this.options.OnListAccountFolders) {
          const isFoldersOpen = this.openFoldersAccountId === acctKey;
          const foldersBtn = CreateBtn(
            doc,
            'mj-inbox-btn-subtle',
            isFoldersOpen ? 'Folders ▲' : 'Folders',
            `inbox-folders-acct-${acct.ID}`,
          );
          foldersBtn.setAttribute('aria-expanded', String(isFoldersOpen));
          this.listeners.Add(foldersBtn, 'click', () => {
            void this.handleToggleFolders(acct);
          });
          actions.appendChild(foldersBtn);
        }

        if (
          IsChannelSubscriptionSupportedDriver(acct.DriverClass) &&
          (this.options.OnListDiscoverableChannels || this.options.OnUpdateChannelSubscription)
        ) {
          const isChannelsOpen = this.openChannelsAccountId === acctKey;
          const channelsBtn = CreateBtn(
            doc,
            'mj-inbox-btn-subtle',
            isChannelsOpen ? 'Channels ▲' : 'Channels',
            `inbox-channels-acct-${acct.ID}`,
          );
          channelsBtn.setAttribute('aria-expanded', String(isChannelsOpen));
          this.listeners.Add(channelsBtn, 'click', () => {
            void this.handleToggleChannelSubscription(acct);
          });
          actions.appendChild(channelsBtn);
        }

        const isSyncing = this.syncingAccountIds.has(acctKey);
        const isBackfilling = this.backfillingAccountIds.has(acctKey);
        if (this.options.OnLoadOlderHistory && acct.DriverClass !== 'MJCollaboration') {
          const backfillBtn = CreateBtn(
            doc,
            'mj-inbox-btn-subtle',
            isBackfilling ? 'Loading history…' : 'Load older history',
            `inbox-backfill-acct-${acct.ID}`,
          );
          backfillBtn.title = 'Fetch older messages within your configured sync lookback window';
          backfillBtn.disabled = !acct.IsActive || isSaving || isSyncing || isBackfilling;
          this.listeners.Add(backfillBtn, 'click', () => {
            void this.handleBackfillAccount(acct.ID);
          });
          actions.appendChild(backfillBtn);
        }

        const syncBtn = CreateBtn(doc, 'mj-inbox-btn-subtle', '', `inbox-sync-acct-${acct.ID}`);
        const syncIcon = CreateEl(
          doc,
          'i',
          isSyncing ? 'fa-solid fa-arrows-rotate fa-spin' : 'fa-solid fa-arrows-rotate',
        );
        syncIcon.setAttribute('aria-hidden', 'true');
        syncBtn.append(syncIcon, doc.createTextNode(isSyncing ? 'Syncing…' : 'Sync'));
        syncBtn.disabled = !acct.IsActive || isSaving || isSyncing || isBackfilling;
        this.listeners.Add(syncBtn, 'click', () => {
          void this.handleSyncAccount(acct.ID);
        });
        actions.appendChild(syncBtn);
        row.append(info, actions);
        card.appendChild(row);

        const telemetryEl = this.buildAccountSyncTelemetryRow(doc, acct);
        if (telemetryEl) {
          card.appendChild(telemetryEl);
        }
        if (acct.LastSyncError?.trim()) {
          const errEl = CreateEl(doc, 'div', 'mj-inbox-account-sync-error', acct.LastSyncError.trim());
          errEl.dataset['testid'] = `inbox-account-sync-error-${acct.ID}`;
          errEl.setAttribute('role', 'status');
          card.appendChild(errEl);
        }

        if (this.options.OnUpdateAccountSyncPolicy && acct.DriverClass !== 'MJCollaboration') {
          card.appendChild(this.buildSyncLookbackRow(doc, acct, isSaving));
        }
        if (this.options.OnUpdateAccountSyncPolicy && acct.BackgroundSyncAllowUserOverride) {
          card.appendChild(this.buildBackgroundSyncIntervalRow(doc, acct, isSaving));
        }

        if (this.openFoldersAccountId === acctKey) {
          card.appendChild(this.buildFolderPickerPanel(doc, acct, isSaving));
        }

        if (this.openChannelsAccountId === acctKey) {
          card.appendChild(this.buildChannelSubscriptionPanel(doc, acct, isSaving));
        }

        list.appendChild(card);
      }
    }

    list.appendChild(CreateEl(doc, 'div', 'mj-inbox-rail-label', 'Registered Channel Types'));
    for (const ch of this.options.ChannelTypes) {
      const row = CreateEl(doc, 'div', 'mj-inbox-card-row');
      row.dataset['testid'] = `inbox-channel-type-row-${ch.ID}`;
      const info = CreateEl(doc, 'div');
      info.append(
        CreateEl(doc, 'strong', undefined, ch.DisplayName),
        CreateEl(doc, 'div', 'mj-inbox-rail-item-sub', `${ch.Category} · ${ch.DriverClass} · ${ch.AuthMode}`),
      );
      const badge = CreateEl(
        doc,
        'span',
        'mj-inbox-mono-tag',
        `${ch.Capabilities.Shape} · ${ch.Capabilities.CachePolicy}`,
      );
      row.append(info, badge);
      list.appendChild(row);
    }

    return list;
  }

  private renderFolderFlyout(doc: Document, account: InboxAccountModel, anchor: HTMLElement): void {
    const panel = this.buildFolderPickerPanel(doc, account, this.savingAccountIds.has(account.ID.toLowerCase()));
    panel.classList.add('mj-inbox-folder-flyout');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'Outlook folders for ' + account.AddressOrHandle);
    const parent = anchor.closest('.mj-inbox-nav-flyout, .mj-inbox-rail');
    const bounds = anchor.getBoundingClientRect();
    const edge = parent?.getBoundingClientRect().right ?? bounds.right;
    this.container?.appendChild(panel);
    const width = doc.documentElement.clientWidth;
    const height = doc.documentElement.clientHeight;
    panel.style.left = Math.max(8, Math.min(edge + 8, width - panel.offsetWidth - 8)) + 'px';
    panel.style.top = Math.max(8, Math.min(bounds.top, height - panel.offsetHeight - 8)) + 'px';
    this.listeners.Add(doc, 'pointerdown', event => {
      if (event.target instanceof Node && !panel.contains(event.target) && !anchor.contains(event.target)) this.Close();
    }, { capture: true });
    this.listeners.Add(doc, 'keydown', event => {
      if ((event as KeyboardEvent).key === 'Escape') {
        this.Close();
        anchor.focus();
      }
    });
  }

  private buildFolderPickerPanel(
    doc: Document,
    acct: InboxAccountModel,
    isSaving: boolean,
  ): HTMLElement {
    const acctKey = acct.ID.toLowerCase();
    const panel = CreateEl(doc, 'div', 'mj-inbox-folder-panel');
    panel.dataset['testid'] = `inbox-folder-panel-${acct.ID}`;

    if (this.loadingFoldersAccountId === acctKey) {
      panel.appendChild(CreateEl(doc, 'div', 'mj-inbox-rail-item-sub', 'Loading Microsoft Outlook mail folders...'));
      return panel;
    }

    const err = this.folderErrorByAccountId.get(acctKey);
    if (err) {
      panel.appendChild(CreateEl(doc, 'div', 'mj-inbox-preflight', err));
    }

    const folders = this.foldersByAccountId.get(acctKey) ?? [];
    const selectedSet =
      this.draftFoldersByAccountId.get(acctKey) ??
      new Set((acct.IncludedFolders && acct.IncludedFolders.length > 0 ? acct.IncludedFolders : ['Inbox']).map((f) => f.toLowerCase()));

    panel.appendChild(
      CreateEl(
        doc,
        'div',
        'mj-inbox-rail-item-sub',
        'Choose which Outlook folders sync into Inbox (default: Inbox only).',
      ),
    );

    const grid = CreateEl(doc, 'div', 'mj-inbox-folder-list');
    const itemsToRender: InboxAccountFolderModel[] =
      folders.length > 0
        ? folders
        : [{ ID: 'inbox', Name: 'Inbox', DisplayName: 'Inbox', IsSystemFolder: true }];

    for (const folder of itemsToRender) {
      const label = CreateEl(doc, 'label', 'mj-inbox-folder-item');
      const left = CreateEl(doc, 'span', 'mj-inbox-folder-item-left');
      const cb = doc.createElement('input');
      cb.type = 'checkbox';
      cb.dataset['testid'] = `inbox-folder-checkbox-${acct.ID}-${folder.Name}`;
      cb.checked = selectedSet.has(folder.Name.toLowerCase()) || selectedSet.has(folder.ID.toLowerCase());
      this.listeners.Add(cb, 'change', () => {
        const next = new Set(selectedSet);
        if (cb.checked) {
          next.add(folder.Name.toLowerCase());
        } else {
          next.delete(folder.Name.toLowerCase());
          next.delete(folder.ID.toLowerCase());
        }
        this.draftFoldersByAccountId.set(acctKey, next);
        this.Render();
      });
      left.append(cb, CreateEl(doc, 'span', 'mj-inbox-folder-item-name', folder.DisplayName || folder.Name));
      label.appendChild(left);
      if (typeof folder.UnreadCount === 'number' && folder.UnreadCount > 0) {
        label.appendChild(CreateEl(doc, 'span', 'mj-inbox-pill', `${folder.UnreadCount} unread`));
      } else if (typeof folder.MessageCount === 'number') {
        label.appendChild(CreateEl(doc, 'span', 'mj-inbox-pill', String(folder.MessageCount)));
      }
      grid.appendChild(label);
    }
    panel.appendChild(grid);

    // MJ Convention: Primary Save LEFT, Cancel RIGHT
    const footerActions = CreateEl(doc, 'div', 'mj-inbox-modal-actions');
    const saveBtn = CreateBtn(
      doc,
      'mj-inbox-btn-primary',
      isSaving ? 'Saving...' : 'Save Folders',
      `inbox-save-folders-${acct.ID}`,
    );
    saveBtn.disabled = isSaving || selectedSet.size === 0;
    this.listeners.Add(saveBtn, 'click', () => {
      void this.handleSaveFolders(acct, itemsToRender);
    });

    const cancelBtn = CreateBtn(doc, 'mj-inbox-btn-secondary', 'Cancel', `inbox-cancel-folders-${acct.ID}`);
    cancelBtn.disabled = isSaving;
    this.listeners.Add(cancelBtn, 'click', () => {
      this.openFoldersAccountId = null;
      this.folderAnchor = null;
      this.Render();
    });

    footerActions.append(saveBtn, cancelBtn);
    panel.appendChild(footerActions);
    return panel;
  }

  private readonly listListeners = new InboxDomListenerBag();

  private buildChannelSubscriptionPanel(
    doc: Document,
    acct: InboxAccountModel,
    isSaving: boolean,
  ): HTMLElement {
    const acctKey = acct.ID.toLowerCase();
    const panel = CreateEl(doc, 'div', 'mj-inbox-folder-panel mj-inbox-channel-sub-panel');
    panel.dataset['testid'] = `inbox-channel-sub-panel-${acct.ID}`;

    if (this.loadingChannelsAccountId === acctKey) {
      const loadingEl = CreateEl(doc, 'div', 'mj-inbox-rail-item-sub', 'Loading channels...');
      loadingEl.setAttribute('role', 'status');
      loadingEl.setAttribute('aria-busy', 'true');
      panel.appendChild(loadingEl);
      return panel;
    }

    const notice = this.channelNoticeByAccountId.get(acctKey);
    if (notice) {
      const noticeEl = CreateEl(doc, 'div', 'mj-inbox-channel-sub-notice', notice);
      noticeEl.dataset['testid'] = `inbox-channel-sub-notice-${acct.ID}`;
      noticeEl.setAttribute('role', 'status');
      panel.appendChild(noticeEl);
    }

    const err = this.channelErrorByAccountId.get(acctKey);
    if (err) {
      const errEl = CreateEl(doc, 'div', 'mj-inbox-preflight', err);
      errEl.dataset['testid'] = `inbox-channel-sub-error-${acct.ID}`;
      errEl.setAttribute('role', 'alert');
      panel.appendChild(errEl);
    }

    const draft =
      this.draftSubscriptionByAccountId.get(acctKey) ??
      NormalizeChannelSubscriptionConfig(acct.ChannelSubscription ?? CreateDefaultChannelSubscriptionConfig());

    // 1. Mode selector
    const modeRow = CreateEl(doc, 'div', 'mj-inbox-lookback-row');
    modeRow.appendChild(CreateEl(doc, 'span', 'mj-inbox-lookback-label', 'Channel sync mode'));
    const modeGroup = CreateEl(doc, 'div', 'mj-inbox-view-modes');
    modeGroup.setAttribute('role', 'group');
    modeGroup.setAttribute('aria-label', `Channel sync mode for ${acct.DisplayLabel}`);
    const modeOptions: ReadonlyArray<{ Value: ChannelSubscriptionMode; Label: string }> = [
      { Value: 'all_except_suppressed', Label: 'All channels (auto-include new)' },
      { Value: 'selected_only', Label: 'Selected channels only' },
      { Value: 'none', Label: 'Off' },
    ];
    for (const opt of modeOptions) {
      const btn = CreateBtn(doc, 'mj-inbox-view-mode', opt.Label, `inbox-ch-mode-${acct.ID}-${opt.Value}`);
      btn.setAttribute('aria-pressed', String(draft.Mode === opt.Value));
      btn.disabled = isSaving;
      this.listeners.Add(btn, 'click', () => {
        const latest = this.draftSubscriptionByAccountId.get(acctKey) ?? draft;
        this.draftSubscriptionByAccountId.set(acctKey, { ...latest, Mode: opt.Value });
        this.Render();
      });
      modeGroup.appendChild(btn);
    }
    modeRow.appendChild(modeGroup);
    panel.appendChild(modeRow);

    // 2. Message filter selector
    if (draft.Mode !== 'none') {
      const filterRow = CreateEl(doc, 'div', 'mj-inbox-lookback-row');
      filterRow.appendChild(CreateEl(doc, 'span', 'mj-inbox-lookback-label', 'Message filter'));
      const filterGroup = CreateEl(doc, 'div', 'mj-inbox-view-modes');
      filterGroup.setAttribute('role', 'group');
      filterGroup.setAttribute('aria-label', `Message filter for ${acct.DisplayLabel}`);
      const filterOptions: ReadonlyArray<{ Value: ChannelSubscriptionFilterMode; Label: string }> = [
        { Value: 'all_messages', Label: 'All messages' },
        { Value: 'mentions_and_participating', Label: "@mentions & threads I'm in" },
      ];
      for (const opt of filterOptions) {
        const btn = CreateBtn(doc, 'mj-inbox-view-mode', opt.Label, `inbox-ch-filter-${acct.ID}-${opt.Value}`);
        btn.setAttribute('aria-pressed', String(draft.FilterMode === opt.Value));
        btn.disabled = isSaving;
        this.listeners.Add(btn, 'click', () => {
          const latest = this.draftSubscriptionByAccountId.get(acctKey) ?? draft;
          this.draftSubscriptionByAccountId.set(acctKey, { ...latest, FilterMode: opt.Value });
          this.Render();
        });
        filterGroup.appendChild(btn);
      }
      filterRow.appendChild(filterGroup);
      panel.appendChild(filterRow);

      // 3. Search + channel checkboxes (filter list container in place to preserve search focus/caret)
      const channels = this.discoverableChannelsByAccountId.get(acctKey) ?? [];
      const searchQuery = this.channelSearchByAccountId.get(acctKey) ?? '';
      const searchInput = doc.createElement('input');
      searchInput.type = 'search';
      searchInput.className = 'mj-inbox-input mj-inbox-channel-sub-search';
      searchInput.placeholder = 'Search channels or teams...';
      searchInput.value = searchQuery;
      searchInput.dataset['testid'] = `inbox-ch-search-${acct.ID}`;
      searchInput.setAttribute('aria-label', `Search channels for ${acct.DisplayLabel}`);

      const hintText =
        draft.Mode === 'all_except_suppressed'
          ? 'New channels you join are included automatically. Uncheck any channel to suppress it.'
          : 'Only checked channels below will sync into Inbox.';

      const listContainer = CreateEl(doc, 'div', 'mj-inbox-channel-sub-list-container');
      const renderChannelListInPlace = (query: string): void => {
        this.listListeners.Clear();
        ClearEl(listContainer);
        const currentDraft =
          this.draftSubscriptionByAccountId.get(acctKey) ?? draft;
        const qLower = query.trim().toLowerCase();
        const visible = qLower
          ? channels.filter(
              (c) =>
                c.Name.toLowerCase().includes(qLower) ||
                (c.GroupName ?? '').toLowerCase().includes(qLower) ||
                (c.Description ?? '').toLowerCase().includes(qLower),
            )
          : channels;

        if (visible.length === 0) {
          listContainer.appendChild(
            CreateEl(
              doc,
              'div',
              'mj-inbox-rail-item-sub',
              channels.length === 0 ? 'No channels discovered for this account.' : 'No channels match your search.',
            ),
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
          const groupWrap = CreateEl(doc, 'div', 'mj-inbox-channel-sub-group');
          groupWrap.appendChild(CreateEl(doc, 'div', 'mj-inbox-channel-sub-group-title', groupLabel));
          const grid = CreateEl(doc, 'div', 'mj-inbox-folder-list');
          for (const ch of groupChannels) {
            const label = CreateEl(doc, 'label', 'mj-inbox-folder-item');
            const left = CreateEl(doc, 'span', 'mj-inbox-folder-item-left');
            const cb = doc.createElement('input');
            cb.type = 'checkbox';
            cb.dataset['testid'] = `inbox-ch-checkbox-${acct.ID}-${ch.ID}`;
            cb.checked = ShouldIncludeChannel(ch.ID, currentDraft);
            cb.disabled = isSaving;
            this.listListeners.Add(cb, 'change', () => {
              const latestDraft = this.draftSubscriptionByAccountId.get(acctKey) ?? currentDraft;
              const updated = ToggleChannelInSubscription(latestDraft, ch.ID, cb.checked);
              this.draftSubscriptionByAccountId.set(acctKey, updated);
              cb.checked = ShouldIncludeChannel(ch.ID, updated);
            });
            const prefix = ch.IsPrivate ? '🔒 ' : '# ';
            left.append(cb, CreateEl(doc, 'span', 'mj-inbox-folder-item-name', `${prefix}${ch.Name}`));
            label.appendChild(left);
            if (ch.IsShared) {
              label.appendChild(CreateEl(doc, 'span', 'mj-inbox-pill', 'Shared'));
            }
            grid.appendChild(label);
          }
          groupWrap.appendChild(grid);
          listContainer.appendChild(groupWrap);
        }
      };

      this.listeners.Add(searchInput, 'input', () => {
        this.channelSearchByAccountId.set(acctKey, searchInput.value);
        renderChannelListInPlace(searchInput.value);
      });
      renderChannelListInPlace(searchQuery);
      panel.append(searchInput, CreateEl(doc, 'div', 'mj-inbox-rail-item-sub', hintText), listContainer);
    }

    // MJ Convention: Primary Save LEFT, Cancel RIGHT
    const footerActions = CreateEl(doc, 'div', 'mj-inbox-modal-actions');
    const saveBtn = CreateBtn(
      doc,
      'mj-inbox-btn-primary',
      isSaving ? 'Saving...' : 'Save Channels',
      `inbox-save-channels-${acct.ID}`,
    );
    saveBtn.disabled = isSaving || !this.options.OnUpdateChannelSubscription;
    this.listeners.Add(saveBtn, 'click', () => {
      void this.handleSaveChannelSubscription(acct);
    });
    const cancelBtn = CreateBtn(doc, 'mj-inbox-btn-secondary', 'Cancel', `inbox-cancel-channels-${acct.ID}`);
    cancelBtn.disabled = isSaving;
    this.listeners.Add(cancelBtn, 'click', () => {
      this.openChannelsAccountId = null;
      this.Render();
    });
    footerActions.append(saveBtn, cancelBtn);
    panel.appendChild(footerActions);
    return panel;
  }

  private async handleToggleChannelSubscription(acct: InboxAccountModel): Promise<void> {
    const acctKey = acct.ID.toLowerCase();
    const seq = (this.channelLoadSeqByAccountId.get(acctKey) ?? 0) + 1;
    this.channelLoadSeqByAccountId.set(acctKey, seq);

    if (this.openChannelsAccountId === acctKey) {
      this.openChannelsAccountId = null;
      if (this.loadingChannelsAccountId === acctKey) {
        this.loadingChannelsAccountId = null;
      }
      this.Render();
      return;
    }
    this.openChannelsAccountId = acctKey;
    this.channelErrorByAccountId.delete(acctKey);
    this.channelNoticeByAccountId.delete(acctKey);
    this.draftSubscriptionByAccountId.set(
      acctKey,
      NormalizeChannelSubscriptionConfig(acct.ChannelSubscription ?? CreateDefaultChannelSubscriptionConfig()),
    );
    if (!this.options.OnListDiscoverableChannels) {
      this.Render();
      return;
    }
    this.loadingChannelsAccountId = acctKey;
    this.Render();
    try {
      const res = await this.options.OnListDiscoverableChannels(acct.ID);
      if (this.channelLoadSeqByAccountId.get(acctKey) !== seq || this.openChannelsAccountId !== acctKey) {
        return;
      }
      if (res.Success) {
        this.discoverableChannelsByAccountId.set(acctKey, res.Channels);
        this.draftSubscriptionByAccountId.set(acctKey, NormalizeChannelSubscriptionConfig(res.Subscription));
        if (res.WarningMessage) {
          this.channelNoticeByAccountId.set(acctKey, res.WarningMessage);
        } else if (res.AdminConsentRequired) {
          const scopes = (res.MissingScopes ?? []).join(', ');
          this.channelNoticeByAccountId.set(
            acctKey,
            scopes
              ? `Admin consent is required for scopes: ${scopes}.`
              : 'Administrator consent is required to list channels for this account.',
          );
        }
      } else {
        this.channelErrorByAccountId.set(acctKey, res.ErrorMessage ?? 'Could not load channels.');
      }
    } catch (err) {
      if (this.channelLoadSeqByAccountId.get(acctKey) !== seq) {
        return;
      }
      this.channelErrorByAccountId.set(acctKey, err instanceof Error ? err.message : String(err));
    } finally {
      if (this.channelLoadSeqByAccountId.get(acctKey) === seq && this.loadingChannelsAccountId === acctKey) {
        this.loadingChannelsAccountId = null;
      }
      if (this.container && this.channelLoadSeqByAccountId.get(acctKey) === seq) {
        this.Render();
      }
    }
  }

  private async handleSaveChannelSubscription(acct: InboxAccountModel): Promise<void> {
    if (!this.options.OnUpdateChannelSubscription) return;
    const acctKey = acct.ID.toLowerCase();
    if (this.savingAccountIds.has(acctKey)) return;
    const draft =
      this.draftSubscriptionByAccountId.get(acctKey) ??
      NormalizeChannelSubscriptionConfig(acct.ChannelSubscription ?? CreateDefaultChannelSubscriptionConfig());

    this.savingAccountIds.add(acctKey);
    this.channelErrorByAccountId.delete(acctKey);
    this.Render();
    try {
      // Let server decide cursor reset strictly when subscription semantically changed (M7).
      const res = await this.options.OnUpdateChannelSubscription({
        AccountID: acct.ID,
        Subscription: draft,
      });
      if (res.Success) {
        this.openChannelsAccountId = null;
      } else {
        this.channelErrorByAccountId.set(acctKey, res.ErrorMessage ?? 'Failed to save channel subscription.');
      }
    } catch (err) {
      this.channelErrorByAccountId.set(acctKey, err instanceof Error ? err.message : String(err));
    } finally {
      this.savingAccountIds.delete(acctKey);
      if (this.container) this.Render();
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

  private buildAccountSyncTelemetryRow(doc: Document, acct: InboxAccountModel): HTMLElement | null {
    const parts: string[] = [];
    // L02: Separate last successful sync (LastSyncedAt) from last background attempt (LastBackgroundSyncAt)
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
    } else if (!acct.BackgroundSyncJobEnabled) {
      parts.push('Next sync: No scheduled sync for this account');
    } else {
      const nextSyncText = this.formatTelemetryTimestamp(acct.NextBackgroundSyncAt);
      if (nextSyncText) {
        parts.push(`Next sync: ${nextSyncText}`);
      } else {
        parts.push('Next sync: Due on next sweep');
      }
    }
    const el = CreateEl(doc, 'div', 'mj-inbox-account-telemetry', parts.join(' · '));
    el.dataset['testid'] = `inbox-account-telemetry-${acct.ID}`;
    return el;
  }

  private buildBackgroundSyncIntervalRow(
    doc: Document,
    acct: InboxAccountModel,
    isSaving: boolean,
  ): HTMLElement {
    const row = CreateEl(doc, 'div', 'mj-inbox-lookback-row');
    row.dataset['testid'] = `inbox-bg-sync-interval-row-${acct.ID}`;
    const minMin = Math.max(1, acct.BackgroundSyncMinIntervalMinutes ?? 1);
    const orgDefault = Math.max(minMin, acct.BackgroundSyncDefaultIntervalMinutes ?? DEFAULT_INBOX_BACKGROUND_SYNC_INTERVAL_MINUTES);
    const currentOverride = typeof acct.BackgroundSyncIntervalMinutes === 'number' && acct.BackgroundSyncIntervalMinutes >= minMin
      ? acct.BackgroundSyncIntervalMinutes
      : null;
    const labelWrap = CreateEl(doc, 'div', 'mj-inbox-lookback-label-wrap');
    labelWrap.appendChild(CreateEl(doc, 'span', 'mj-inbox-lookback-label', 'Background sync interval'));
    const group = CreateEl(doc, 'div', 'mj-inbox-view-modes');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', `Background sync interval for ${acct.DisplayLabel}`);
    const hasStoredOverride = typeof acct.BackgroundSyncIntervalMinutes === 'number';
    const defaultBtn = CreateBtn(doc, 'mj-inbox-view-mode', `Default (${orgDefault}m)`, `inbox-bg-sync-acct-${acct.ID}-default`);
    defaultBtn.setAttribute('aria-pressed', String(!hasStoredOverride));
    defaultBtn.disabled = isSaving || !acct.IsActive;
    this.listeners.Add(defaultBtn, 'click', () => {
      if (hasStoredOverride) void this.handleUpdateBackgroundSyncInterval(acct, null);
    });
    group.appendChild(defaultBtn);
    for (const mins of INBOX_BACKGROUND_SYNC_INTERVAL_PRESET_MINUTES) {
      const belowMin = mins < minMin;
      const btn = CreateBtn(doc, 'mj-inbox-view-mode', `${mins}m`, `inbox-bg-sync-acct-${acct.ID}-${mins}`);
      btn.setAttribute('aria-pressed', String(!belowMin && currentOverride === mins));
      btn.disabled = isSaving || belowMin || !acct.IsActive;
      if (belowMin) btn.title = `Disabled by organization minimum (${minMin}m)`;
      this.listeners.Add(btn, 'click', () => {
        if (!belowMin && currentOverride !== mins) void this.handleUpdateBackgroundSyncInterval(acct, mins);
      });
      group.appendChild(btn);
    }
    row.append(labelWrap, group);
    const intervalErr = this.intervalErrorByAccountId.get(acct.ID.toLowerCase());
    if (intervalErr) {
      const errEl = CreateEl(doc, 'div', 'mj-inbox-preflight', intervalErr);
      errEl.setAttribute('role', 'alert');
      errEl.dataset['testid'] = `inbox-bg-sync-interval-error-${acct.ID}`;
      row.appendChild(errEl);
    }
    return row;
  }

  private async handleUpdateBackgroundSyncInterval(
    acct: InboxAccountModel,
    intervalMinutes: number | null,
  ): Promise<void> {
    if (!this.options.OnUpdateAccountSyncPolicy) return;
    const acctKey = acct.ID.toLowerCase();
    if (this.savingAccountIds.has(acctKey)) return;
    this.savingAccountIds.add(acctKey);
    this.Render();
    this.intervalErrorByAccountId.delete(acctKey);
    try {
      const res = await this.options.OnUpdateAccountSyncPolicy({
        AccountID: acct.ID,
        BackgroundSyncIntervalMinutes: intervalMinutes,
      });
      if (res && !res.Success) {
        this.intervalErrorByAccountId.set(acctKey, res.ErrorMessage || 'Failed to save background sync interval.');
      }
    } catch (err) {
      this.intervalErrorByAccountId.set(
        acctKey,
        err instanceof Error ? err.message : 'Failed to save background sync interval.',
      );
    } finally {
      this.savingAccountIds.delete(acctKey);
      if (this.container) this.Render();
    }
  }

  private buildSyncLookbackRow(
    doc: Document,
    acct: InboxAccountModel,
    isSaving: boolean,
  ): HTMLElement {
    const row = CreateEl(doc, 'div', 'mj-inbox-lookback-row');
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

    const labelWrap = CreateEl(doc, 'div', 'mj-inbox-lookback-label-wrap');
    labelWrap.appendChild(CreateEl(doc, 'span', 'mj-inbox-lookback-label', 'Sync history window'));
    if (maxDays < 365) {
      const capPill = CreateEl(doc, 'span', 'mj-inbox-pill', `Org cap: ${maxDays}d`);
      capPill.dataset['testid'] = `inbox-lookback-cap-${acct.ID}`;
      labelWrap.appendChild(capPill);
    }

    const group = CreateEl(doc, 'div', 'mj-inbox-view-modes');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', `Sync history window for ${acct.DisplayLabel}`);

    for (const days of INBOX_SYNC_LOOKBACK_PRESET_DAYS) {
      const exceedsCap = days > maxDays;
      const btn = CreateBtn(
        doc,
        'mj-inbox-view-mode',
        days === 365 ? '1 year' : `${days}d`,
        `inbox-lookback-acct-${acct.ID}-${days}`,
      );
      btn.setAttribute('aria-pressed', String(!exceedsCap && effectiveDays === days));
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

    row.append(labelWrap, group);
    return row;
  }

  private async handleUpdateLookbackDays(acct: InboxAccountModel, days: number): Promise<void> {
    if (!this.options.OnUpdateAccountSyncPolicy) return;
    const acctKey = acct.ID.toLowerCase();
    if (this.savingAccountIds.has(acctKey)) return;
    this.savingAccountIds.add(acctKey);
    this.Render();
    try {
      await this.options.OnUpdateAccountSyncPolicy({
        AccountID: acct.ID,
        SyncLookbackDays: days,
      });
    } finally {
      this.savingAccountIds.delete(acctKey);
      if (this.container) {
        this.Render();
      }
    }
  }

  private async handleBackfillAccount(accountID: string): Promise<void> {
    if (!this.options.OnLoadOlderHistory) return;
    const acctKey = accountID.toLowerCase();
    if (this.backfillingAccountIds.has(acctKey)) return;
    this.backfillingAccountIds.add(acctKey);
    this.Render();
    try {
      await this.options.OnLoadOlderHistory(accountID);
    } finally {
      this.backfillingAccountIds.delete(acctKey);
      if (this.container) {
        this.Render();
      }
    }
  }

  private async handleSyncAccount(accountID: string): Promise<void> {
    if (!this.options.OnSyncAccount) return;
    const acctKey = accountID.toLowerCase();
    if (this.syncingAccountIds.has(acctKey)) return;
    this.syncingAccountIds.add(acctKey);
    this.Render();
    try {
      await this.options.OnSyncAccount(accountID);
    } finally {
      this.syncingAccountIds.delete(acctKey);
      if (this.container) {
        this.Render();
      }
    }
  }

  private async handleToggleAccountActive(acct: InboxAccountModel): Promise<void> {
    if (!this.options.OnUpdateAccountSyncPolicy) return;
    const acctKey = acct.ID.toLowerCase();
    if (this.savingAccountIds.has(acctKey)) return;
    this.savingAccountIds.add(acctKey);
    this.Render();
    try {
      await this.options.OnUpdateAccountSyncPolicy({
        AccountID: acct.ID,
        IsActive: !acct.IsActive,
      });
    } finally {
      this.savingAccountIds.delete(acctKey);
      this.Render();
    }
  }

  private async handleToggleFolders(acct: InboxAccountModel): Promise<void> {
    const acctKey = acct.ID.toLowerCase();
    if (this.openFoldersAccountId === acctKey) {
      this.openFoldersAccountId = null;
      this.Render();
      return;
    }
    this.openFoldersAccountId = acctKey;
    this.folderErrorByAccountId.delete(acctKey);
    if (!this.options.OnListAccountFolders) {
      this.Render();
      return;
    }
    this.loadingFoldersAccountId = acctKey;
    this.Render();
    try {
      const res = await this.options.OnListAccountFolders(acct.ID);
      if (res.Success) {
        this.foldersByAccountId.set(acctKey, res.Folders);
        const included = res.IncludedFolders.length > 0 ? res.IncludedFolders : ['Inbox'];
        this.draftFoldersByAccountId.set(acctKey, new Set(included.map((f) => f.toLowerCase())));
      } else {
        this.folderErrorByAccountId.set(acctKey, res.ErrorMessage ?? 'Could not load Outlook folders.');
      }
    } catch (err) {
      this.folderErrorByAccountId.set(acctKey, err instanceof Error ? err.message : String(err));
    } finally {
      if (this.loadingFoldersAccountId === acctKey) {
        this.loadingFoldersAccountId = null;
      }
      this.Render();
    }
  }

  private async handleSaveFolders(
    acct: InboxAccountModel,
    availableFolders: ReadonlyArray<InboxAccountFolderModel>,
  ): Promise<void> {
    if (!this.options.OnUpdateAccountSyncPolicy) return;
    const acctKey = acct.ID.toLowerCase();
    if (this.savingAccountIds.has(acctKey)) return;
    const selectedLower = this.draftFoldersByAccountId.get(acctKey) ?? new Set(['inbox']);
    const chosenNames = availableFolders
      .filter((f) => selectedLower.has(f.Name.toLowerCase()) || selectedLower.has(f.ID.toLowerCase()))
      .map((f) => f.Name);
    const includedFolders = chosenNames.length > 0 ? chosenNames : ['Inbox'];

    this.savingAccountIds.add(acctKey);
    this.folderErrorByAccountId.delete(acctKey);
    this.Render();
    try {
      const res = await this.options.OnUpdateAccountSyncPolicy({
        AccountID: acct.ID,
        IncludedFolders: includedFolders,
        ResetCursor: true,
      });
      if (res.Success) {
        this.openFoldersAccountId = null;
        this.folderAnchor = null;
      } else {
        this.folderErrorByAccountId.set(acctKey, res.ErrorMessage ?? 'Failed to save folders.');
      }
    } catch (err) {
      this.folderErrorByAccountId.set(acctKey, err instanceof Error ? err.message : String(err));
    } finally {
      this.savingAccountIds.delete(acctKey);
      this.Render();
    }
  }

  private buildRegisterPluginForm(doc: Document): HTMLElement {
    const form = CreateEl(doc, 'div', 'mj-inbox-card-list');
    form.appendChild(
      CreateEl(
        doc,
        'p',
        'mj-inbox-modal-sub',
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
    form.appendChild(grid);

    if (this.registerError) {
      form.appendChild(CreateEl(doc, 'div', 'mj-inbox-preflight', this.registerError));
    }

    const registerBtn = CreateBtn(doc, 'mj-inbox-btn-primary', 'Register Channel Plugin', 'inbox-plugin-register-btn');
    this.listeners.Add(registerBtn, 'click', () => {
      void this.handleRegisterPlugin();
    });
    form.appendChild(registerBtn);

    return form;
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
      this.activeTab = 'active';
      this.Render();
    } catch (err) {
      this.registerError = err instanceof Error ? err.message : String(err);
      this.Render();
    }
  }

  private buildFooter(doc: Document): HTMLElement {
    const footer = CreateEl(doc, 'div', 'mj-inbox-modal-footer');
    // MJ Convention: Primary action LEFT, secondary / Cancel / Done RIGHT
    const actions = CreateEl(doc, 'div', 'mj-inbox-modal-actions');

    if (this.options.OnConnectAccount) {
      const connectBtn = CreateBtn(doc, 'mj-inbox-btn-primary', '', 'inbox-channels-connect-account-btn');
      const plusIcon = CreateEl(doc, 'i', 'fa-solid fa-plus');
      plusIcon.setAttribute('aria-hidden', 'true');
      connectBtn.append(plusIcon, doc.createTextNode('Connect Account'));
      this.listeners.Add(connectBtn, 'click', () => {
        this.Close();
        this.options.OnConnectAccount?.();
      });
      actions.appendChild(connectBtn);

      if (this.options.OnOpenConnectedAccounts) {
        const manageBtn = CreateBtn(
          doc,
          'mj-inbox-btn-secondary',
          'Manage in My Connected Accounts',
          'inbox-open-connected-accounts-btn',
        );
        this.listeners.Add(manageBtn, 'click', () => {
          this.options.OnOpenConnectedAccounts?.(
            new OpenConnectedAccountsRequestedEventArgs('ChannelRegistry'),
          );
          this.Close();
        });
        actions.appendChild(manageBtn);
      }
    } else {
      const manageBtn = CreateBtn(
        doc,
        'mj-inbox-btn-primary',
        'Open My Connected Accounts',
        'inbox-open-connected-accounts-btn',
      );
      this.listeners.Add(manageBtn, 'click', () => {
        this.options.OnOpenConnectedAccounts?.(
          new OpenConnectedAccountsRequestedEventArgs('ChannelRegistry'),
        );
        this.Close();
      });
      actions.appendChild(manageBtn);
    }

    const closeBtn = CreateBtn(doc, 'mj-inbox-btn-secondary', 'Done', 'inbox-channels-done-btn');
    this.listeners.Add(closeBtn, 'click', () => this.Close());

    actions.appendChild(closeBtn);
    footer.append(
      actions,
      CreateEl(doc, 'span', 'mj-inbox-rail-item-sub', 'Tokens stay System-only in MJ: Credentials'),
    );
    return footer;
  }
}
