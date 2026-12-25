/**
 * L1 Vanilla DOM Controller #5: `MJInboxChannelRegistryController`.
 * Renders Connected Accounts & `@RegisterClass(BaseInboxChannelProvider)` Plugins modal,
 * direct navigation CTA to `My Connected Accounts`, and live downstream plugin registration tab.
 */

import { OpenConnectedAccountsRequestedEventArgs } from '../events/inbox-events.js';
import type {
  InboxAccountModel,
  InboxChannelTypeModel,
} from '../types/inbox-models.js';
import {
  ClearEl,
  CreateBtn,
  CreateEl,
  InboxDomListenerBag,
} from './dom-helpers.js';

/** Configuration passed into {@link MJInboxChannelRegistryController}. */
export interface InboxChannelRegistryControllerOptions {
  IsOpen: boolean;
  ChannelTypes: InboxChannelTypeModel[];
  Accounts: InboxAccountModel[];
  OnClose?: () => void;
  OnSyncAccount?: (accountID: string) => Promise<void> | void;
  OnOpenConnectedAccounts?: (args: OpenConnectedAccountsRequestedEventArgs) => void;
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
    this.activeTab = tab === 'register' && this.options.OnRegisterDownstreamPlugin ? 'register' : 'active';
    this.registerError = null;
    this.Update({ IsOpen: true });
  }

  public Close(): void {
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
    ClearEl(this.container);

    const doc = this.container.ownerDocument;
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
      CreateEl(doc, 'p', 'mj-inbox-modal-sub', 'Classic MJ Type-Table + @RegisterClass(BaseInboxChannelProvider) registry.'),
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

    if (this.options.Accounts.length > 0) {
      list.appendChild(CreateEl(doc, 'div', 'mj-inbox-rail-label', 'Connected Accounts'));
      for (const acct of this.options.Accounts) {
        const row = CreateEl(doc, 'div', 'mj-inbox-card-row');
        row.dataset['testid'] = `inbox-account-row-${acct.ID}`;

        const info = CreateEl(doc, 'div');
        info.append(
          CreateEl(doc, 'strong', undefined, acct.DisplayLabel),
          CreateEl(doc, 'div', 'mj-inbox-rail-item-sub', `${acct.AddressOrHandle} · ${acct.DriverClass} · ${acct.HealthStatus}`),
        );

        const actions = CreateEl(doc, 'div', 'mj-inbox-modal-actions');
        const syncBtn = CreateBtn(doc, 'mj-inbox-btn-subtle', 'Sync', `inbox-sync-acct-${acct.ID}`);
        this.listeners.Add(syncBtn, 'click', () => {
          void this.options.OnSyncAccount?.(acct.ID);
        });
        actions.appendChild(syncBtn);
        row.append(info, actions);
        list.appendChild(row);
      }
    }

    list.appendChild(CreateEl(doc, 'div', 'mj-inbox-rail-label', 'Registered Channel Types (@RegisterClass)'));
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

  private buildRegisterPluginForm(doc: Document): HTMLElement {
    const form = CreateEl(doc, 'div', 'mj-inbox-card-list');
    form.appendChild(
      CreateEl(
        doc,
        'p',
        'mj-inbox-modal-sub',
        'Register a downstream OpenApp or custom BaseInboxChannelProvider without editing MJ Core.',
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

    const driverField = CreateEl(doc, 'label', 'mj-inbox-field', '@RegisterClass DriverClass');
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
    // MJ Convention: Primary action LEFT, Cancel/Close RIGHT
    const actions = CreateEl(doc, 'div', 'mj-inbox-modal-actions');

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

    const closeBtn = CreateBtn(doc, 'mj-inbox-btn-secondary', 'Done', 'inbox-channels-done-btn');
    this.listeners.Add(closeBtn, 'click', () => this.Close());

    actions.append(manageBtn, closeBtn);
    footer.append(
      actions,
      CreateEl(doc, 'span', 'mj-inbox-rail-item-sub', 'Tokens stay System-only in MJ: Credentials'),
    );
    return footer;
  }
}
