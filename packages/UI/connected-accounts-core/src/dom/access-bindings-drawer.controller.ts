/**
 * L1 Single-Source-of-Truth DOM Controller: `MJAccessBindingsDrawerController`.
 *
 * Renders the redesigned 540px Access & Bindings slide-in drawer with:
 * - Sticky provider header + live bound summary
 * - Accessible AI Agents / Applications segmented tabs + filter search bar
 * - Smart 3-tier Agent grouping (BOUND -> RECOMMENDED FOR <PROVIDER> -> ALL OTHER AGENTS)
 * - 2-tier Application grouping (BOUND -> AVAILABLE APPLICATIONS)
 * - Per-binding collapsible scope picker with `Select all` / `Unselect all`
 * - Sticky footer powered by `ConnectedAccountBindingsBatcher` (2.0s debounced batch commit)
 */

import {
  ConnectedAccountBindingsBatcher,
  DEFAULT_BINDINGS_DEBOUNCE_MS,
  type BatchableBindingEntry,
  type BatcherTimerAdapter,
} from '../batcher.js';
import { BuildTargetBindingKey, IdsEqual } from '../id-compare.js';
import { GroupDrawerAgents, GroupDrawerApplications } from '../recommendations.js';
import {
  ProjectVisibleScopes,
  SelectAllScopes,
  ToggleScopeSelection,
  UnselectAllScopes,
} from '../scopes.js';
import type {
  BatchCommitResult,
  BatcherStatusSnapshot,
  BindingChangeOperation,
  BindingTargetDescriptor,
  BindingsDrawerTab,
  ConnectedAccountDescriptor,
  DrawerTargetItemView,
  TargetBindingState,
} from '../types.js';
import {
  EscapeHtml,
  ExtractInitials,
  ICON_CHEVRON_DOWN_SVG,
  ICON_CHEVRON_RIGHT_SVG,
  ICON_CLOSE_SM_SVG,
  ICON_CLOSE_SVG,
  ICON_SEARCH_SVG,
  ICON_SPARKLE_SVG,
  RenderProviderEmblemHtml,
} from './icons.js';
import {
  ComputeProgressBarPercent,
  RenderCollapsibleScopePickerHtml,
  RenderDrawerSaveStatusHtml,
  RenderPreservingScrollAndFocus,
} from './render-helpers.js';

/** Configuration passed to {@link MJAccessBindingsDrawerController}. */
export interface MJAccessBindingsDrawerOptions {
  Visible: boolean;
  Account: ConnectedAccountDescriptor | null;
  Agents: readonly BindingTargetDescriptor[];
  Applications: readonly BindingTargetDescriptor[];
  Bindings: readonly TargetBindingState[];
  CurrentUserId?: string | null;
  DebounceMs?: number;
  Contained?: boolean;
  Timers?: Partial<BatcherTimerAdapter>;
  OnCommitBatch: (
    operations: readonly BindingChangeOperation[],
  ) => Promise<BatchCommitResult | void>;
  OnClosed?: () => void;
  OnStatusChange?: (snapshot: BatcherStatusSnapshot) => void;
  OnAfterCommit?: (info: {
    SavedChangeCount: number;
    OperationCount: number;
    Operations: readonly BindingChangeOperation[];
  }) => void;
}

/** Public view state snapshot exposed for testing and host inspection. */
export interface MJAccessBindingsDrawerState {
  Visible: boolean;
  ActiveTab: BindingsDrawerTab;
  SearchQuery: string;
  OtherAgentsExpanded: boolean;
  Batcher: BatcherStatusSnapshot;
}

let drawerInstanceSeq = 0;

/**
 * Pure L1 framework-agnostic DOM controller for the Connected Account Access & Bindings drawer.
 * Mounted directly by Angular (`ConnectedAccountBindingsDrawerComponent`) and React (`<MJAccessBindingsDrawer />`).
 */
export class MJAccessBindingsDrawerController {
  private readonly container: HTMLElement;
  private readonly titleId: string;
  private options: MJAccessBindingsDrawerOptions;
  private batcher: ConnectedAccountBindingsBatcher;

  private activeTab: BindingsDrawerTab = 'agents';
  private searchQuery = '';
  private otherAgentsExpanded = false;
  private expandedKeys = new Set<string>();
  private lastAccountId: string | null = null;
  private previouslyFocusedEl: HTMLElement | null = null;
  private closingInProgress = false;
  private destroyed = false;

  private rootEl!: HTMLDivElement;
  private backdropEl!: HTMLDivElement;
  private drawerEl!: HTMLElement;
  private headerEl!: HTMLDivElement;
  private tabAgentsEl!: HTMLButtonElement;
  private tabAppsEl!: HTMLButtonElement;
  private tabAgentsCountEl!: HTMLSpanElement;
  private tabAppsCountEl!: HTMLSpanElement;
  private searchInputEl!: HTMLInputElement;
  private searchClearEl!: HTMLButtonElement;
  private bodyEl!: HTMLDivElement;
  private progressFillEl!: HTMLDivElement;
  private footerStatusEl!: HTMLDivElement;
  private doneBtnEl!: HTMLButtonElement;

  private readonly boundKeydownHandler: (ev: KeyboardEvent) => void;

  constructor(container: HTMLElement, options: MJAccessBindingsDrawerOptions) {
    this.container = container;
    this.titleId = `mj-ca-drawer-title-${++drawerInstanceSeq}`;
    this.options = options;
    this.lastAccountId = options.Account?.AccountId ?? null;

    this.batcher = this.createBatcher(options);
    this.boundKeydownHandler = (ev: KeyboardEvent) => this.handleDocumentKeydown(ev);

    this.buildShell();
    this.initializeDefaultExpansion();
    this.renderAll();
    this.syncVisibility(false, options.Visible);
    document.addEventListener('keydown', this.boundKeydownHandler);
  }

  /** Updates inputs reactively without tearing down the drawer DOM or losing input focus. */
  public Update(nextOptions: Partial<MJAccessBindingsDrawerOptions>): void {
    if (this.destroyed) {
      return;
    }
    const prevVisible = this.options.Visible;
    const prevAccountId = this.lastAccountId;
    this.options = { ...this.options, ...nextOptions };

    const nextAccountId = this.options.Account?.AccountId ?? null;
    const accountChanged = !IdsEqual(prevAccountId, nextAccountId);
    const becameOpen = !prevVisible && this.options.Visible;

    this.rootEl.classList.toggle('mj-ca-drawer-root--contained', Boolean(this.options.Contained));

    if (accountChanged) {
      this.lastAccountId = nextAccountId;
      this.activeTab = 'agents';
      this.searchQuery = '';
      this.otherAgentsExpanded = false;
      this.searchInputEl.value = '';
      this.searchClearEl.hidden = true;
      this.expandedKeys.clear();
      this.batcher.SyncBaseline(this.buildBatchEntries(this.options), true);
      this.initializeDefaultExpansion();
    } else {
      this.batcher.SyncBaseline(this.buildBatchEntries(this.options), false);
      if (becameOpen && this.expandedKeys.size === 0) {
        this.initializeDefaultExpansion();
      }
    }

    if (!this.options.Visible && prevVisible) {
      this.searchQuery = '';
      this.searchInputEl.value = '';
      this.searchClearEl.hidden = true;
    }

    this.renderAll();
    this.syncVisibility(prevVisible, this.options.Visible);
  }

  /** Immediately commits any pending edits in one batched request. */
  public async FlushNow(): Promise<boolean> {
    return this.batcher.FlushNow();
  }

  /** Reverts all unsaved edits back to the last committed baseline. */
  public UndoPending(): void {
    this.batcher.UndoPending();
    this.renderAll();
  }

  /** Returns the current drawer view & batcher state snapshot. */
  public GetState(): MJAccessBindingsDrawerState {
    return {
      Visible: this.options.Visible,
      ActiveTab: this.activeTab,
      SearchQuery: this.searchQuery,
      OtherAgentsExpanded: this.otherAgentsExpanded,
      Batcher: this.batcher.GetSnapshot(),
    };
  }

  /** Cleans up timers, global keydown listener, and DOM nodes. */
  public Destroy(): void {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;
    this.batcher.Destroy();
    document.removeEventListener('keydown', this.boundKeydownHandler);
    this.container.innerHTML = '';
  }

  private createBatcher(options: MJAccessBindingsDrawerOptions): ConnectedAccountBindingsBatcher {
    return new ConnectedAccountBindingsBatcher({
      InitialEntries: this.buildBatchEntries(options),
      DebounceMs: options.DebounceMs ?? DEFAULT_BINDINGS_DEBOUNCE_MS,
      Timers: options.Timers,
      OnCommit: (ops) => this.options.OnCommitBatch(ops),
      OnStatusChange: (snapshot) => {
        this.renderFooter(snapshot);
        this.options.OnStatusChange?.(snapshot);
      },
      OnAfterCommit: (info) => {
        this.renderHeader();
        this.renderBody();
        this.options.OnAfterCommit?.(info);
      },
    });
  }

  private buildBatchEntries(options: MJAccessBindingsDrawerOptions): BatchableBindingEntry[] {
    const accountId = options.Account?.AccountId ?? '';
    const availableScopes = options.Account?.AvailableScopes ?? [];
    const existingMap = new Map<string, TargetBindingState>();
    for (const b of options.Bindings) {
      existingMap.set(BuildTargetBindingKey(b.Kind, b.TargetId), b);
    }

    const entries: BatchableBindingEntry[] = [];
    const appendTargets = (targets: readonly BindingTargetDescriptor[]): void => {
      for (const target of targets) {
        const key = BuildTargetBindingKey(target.Kind, target.Id);
        const existing = existingMap.get(key);
        entries.push({
          Key: key,
          Kind: target.Kind,
          AccountId: accountId,
          TargetId: target.Id,
          BindingId: existing?.BindingId ?? null,
          IsBound: existing?.IsBound ?? false,
          IsEnabled: existing ? existing.IsEnabled : true,
          AllowedScopes: existing ? existing.AllowedScopes : null,
          AvailableScopes: availableScopes,
        });
      }
    };

    appendTargets(options.Agents);
    appendTargets(options.Applications);
    return entries;
  }

  private buildShell(): void {
    this.container.innerHTML = '';

    this.rootEl = document.createElement('div');
    this.rootEl.className = `mj-ca-drawer-root${this.options.Contained ? ' mj-ca-drawer-root--contained' : ''}`;

    this.backdropEl = document.createElement('div');
    this.backdropEl.className = 'mj-ca-drawer-backdrop';
    this.backdropEl.setAttribute('aria-hidden', 'true');
    this.backdropEl.addEventListener('click', () => {
      void this.requestClose();
    });

    this.drawerEl = document.createElement('aside');
    this.drawerEl.className = 'mj-ca-slide-drawer';
    this.drawerEl.setAttribute('role', 'dialog');
    this.drawerEl.setAttribute('aria-modal', 'true');
    this.drawerEl.setAttribute('aria-labelledby', this.titleId);
    this.drawerEl.tabIndex = -1;

    this.headerEl = document.createElement('div');
    this.headerEl.className = 'mj-ca-drawer-header';
    this.headerEl.addEventListener('click', (ev) => {
      const closeBtn = (ev.target as HTMLElement).closest('[data-mj-ca-action="close-drawer"]');
      if (closeBtn) {
        void this.requestClose();
      }
    });

    const controlsEl = this.buildControlsSection();

    this.bodyEl = document.createElement('div');
    this.bodyEl.className = 'mj-ca-drawer-body mj-ca-scroller';
    this.bodyEl.setAttribute('role', 'tabpanel');
    this.bodyEl.addEventListener('click', (ev) => this.handleBodyClick(ev));
    this.bodyEl.addEventListener('change', (ev) => this.handleBodyChange(ev));

    const footerEl = this.buildFooterSection();

    this.drawerEl.append(this.headerEl, controlsEl, this.bodyEl, footerEl);
    this.rootEl.append(this.backdropEl, this.drawerEl);
    this.container.appendChild(this.rootEl);
  }

  private buildControlsSection(): HTMLDivElement {
    const controlsEl = document.createElement('div');
    controlsEl.className = 'mj-ca-drawer-controls';

    const tabList = document.createElement('div');
    tabList.className = 'mj-ca-seg-tabs';
    tabList.setAttribute('role', 'tablist');
    tabList.setAttribute('aria-label', 'Binding target category');

    this.tabAgentsEl = document.createElement('button');
    this.tabAgentsEl.type = 'button';
    this.tabAgentsEl.className = 'mj-ca-seg-tab';
    this.tabAgentsEl.setAttribute('role', 'tab');
    this.tabAgentsEl.dataset['tab'] = 'agents';
    this.tabAgentsCountEl = document.createElement('span');
    this.tabAgentsCountEl.className = 'mj-ca-seg-tab-count mj-ca-tabular';
    this.tabAgentsEl.append(document.createTextNode('AI Agents '), this.tabAgentsCountEl);

    this.tabAppsEl = document.createElement('button');
    this.tabAppsEl.type = 'button';
    this.tabAppsEl.className = 'mj-ca-seg-tab';
    this.tabAppsEl.setAttribute('role', 'tab');
    this.tabAppsEl.dataset['tab'] = 'apps';
    this.tabAppsCountEl = document.createElement('span');
    this.tabAppsCountEl.className = 'mj-ca-seg-tab-count mj-ca-tabular';
    this.tabAppsEl.append(document.createTextNode('Applications '), this.tabAppsCountEl);

    tabList.append(this.tabAgentsEl, this.tabAppsEl);
    tabList.addEventListener('click', (ev) => {
      const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>('[role="tab"]');
      const nextTab = btn?.dataset['tab'] as BindingsDrawerTab | undefined;
      if (nextTab && nextTab !== this.activeTab) {
        this.selectTab(nextTab);
      }
    });
    tabList.addEventListener('keydown', (ev) => this.handleTablistKeydown(ev));

    const searchBox = document.createElement('div');
    searchBox.className = 'mj-ca-search-box';
    const searchIcon = document.createElement('span');
    searchIcon.className = 'mj-ca-search-icon';
    searchIcon.setAttribute('aria-hidden', 'true');
    searchIcon.innerHTML = ICON_SEARCH_SVG;

    this.searchInputEl = document.createElement('input');
    this.searchInputEl.type = 'search';
    this.searchInputEl.className = 'mj-ca-search-input';
    this.searchInputEl.placeholder = 'Filter agents or applications…';
    this.searchInputEl.setAttribute('aria-label', 'Filter agents or applications');
    this.searchInputEl.autocomplete = 'off';
    this.searchInputEl.addEventListener('input', () => {
      this.searchQuery = this.searchInputEl.value;
      this.searchClearEl.hidden = this.searchQuery.length === 0;
      this.renderBody();
    });

    this.searchClearEl = document.createElement('button');
    this.searchClearEl.type = 'button';
    this.searchClearEl.className = 'mj-ca-search-clear';
    this.searchClearEl.setAttribute('aria-label', 'Clear search');
    this.searchClearEl.hidden = true;
    this.searchClearEl.innerHTML = ICON_CLOSE_SM_SVG;
    this.searchClearEl.addEventListener('click', () => {
      this.searchQuery = '';
      this.searchInputEl.value = '';
      this.searchClearEl.hidden = true;
      this.renderBody();
      this.searchInputEl.focus();
    });

    searchBox.append(searchIcon, this.searchInputEl, this.searchClearEl);
    controlsEl.append(tabList, searchBox);
    return controlsEl;
  }

  private buildFooterSection(): HTMLDivElement {
    const footerEl = document.createElement('div');
    footerEl.className = 'mj-ca-drawer-footer';

    const progressTrack = document.createElement('div');
    progressTrack.className = 'mj-ca-progress-track';
    progressTrack.setAttribute('aria-hidden', 'true');
    this.progressFillEl = document.createElement('div');
    this.progressFillEl.className = 'mj-ca-progress-fill';
    progressTrack.appendChild(this.progressFillEl);

    this.footerStatusEl = document.createElement('div');
    this.footerStatusEl.className = 'mj-ca-save-cluster';
    this.footerStatusEl.setAttribute('aria-live', 'polite');
    this.footerStatusEl.addEventListener('click', (ev) => {
      const btn = (ev.target as HTMLElement).closest<HTMLElement>('[data-mj-ca-action]');
      if (!btn) {
        return;
      }
      const action = btn.dataset['mjCaAction'];
      if (action === 'save-now') {
        void this.FlushNow();
      } else if (action === 'undo-pending') {
        this.UndoPending();
      }
    });

    const footerRight = document.createElement('div');
    footerRight.className = 'mj-ca-footer-right';
    this.doneBtnEl = document.createElement('button');
    this.doneBtnEl.type = 'button';
    this.doneBtnEl.className = 'mj-ca-btn mj-ca-btn--primary mj-ca-btn--md';
    this.doneBtnEl.textContent = 'Done';
    this.doneBtnEl.addEventListener('click', () => {
      void this.requestClose();
    });
    footerRight.appendChild(this.doneBtnEl);

    footerEl.append(progressTrack, this.footerStatusEl, footerRight);
    return footerEl;
  }

  private initializeDefaultExpansion(): void {
    const bindingsMap = this.getDraftTargetBindingsMap();
    const agents = GroupDrawerAgents({
      Agents: this.options.Agents,
      BindingsByKey: bindingsMap,
      Account: this.options.Account,
      CurrentUserId: this.options.CurrentUserId ?? null,
      SearchQuery: '',
    });
    const firstActiveAgent = agents.Bound.find((item) => item.Binding.IsEnabled);
    if (firstActiveAgent) {
      this.expandedKeys.add(BuildTargetBindingKey('agent', firstActiveAgent.Target.Id));
    }

    const apps = GroupDrawerApplications({
      Applications: this.options.Applications,
      BindingsByKey: bindingsMap,
      SearchQuery: '',
    });
    const firstActiveApp = apps.Bound.find((item) => item.Binding.IsEnabled);
    if (firstActiveApp) {
      this.expandedKeys.add(BuildTargetBindingKey('application', firstActiveApp.Target.Id));
    }
  }

  private syncVisibility(wasVisible: boolean, isVisible: boolean): void {
    this.backdropEl.classList.toggle('is-open', isVisible);
    this.drawerEl.classList.toggle('is-open', isVisible);
    this.drawerEl.setAttribute('aria-hidden', isVisible ? 'false' : 'true');

    if (!wasVisible && isVisible) {
      this.previouslyFocusedEl =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      this.drawerEl.focus({ preventScroll: true });
    } else if (wasVisible && !isVisible && this.previouslyFocusedEl?.isConnected) {
      this.previouslyFocusedEl.focus({ preventScroll: true });
      this.previouslyFocusedEl = null;
    }
  }

  private selectTab(tab: BindingsDrawerTab): void {
    this.activeTab = tab;
    this.renderTabs();
    this.renderBody();
  }

  private handleTablistKeydown(ev: KeyboardEvent): void {
    if (ev.key === 'ArrowRight' || ev.key === 'ArrowLeft' || ev.key === 'Home' || ev.key === 'End') {
      ev.preventDefault();
      const next: BindingsDrawerTab =
        ev.key === 'Home'
          ? 'agents'
          : ev.key === 'End'
            ? 'apps'
            : this.activeTab === 'agents'
              ? 'apps'
              : 'agents';
      this.selectTab(next);
      (next === 'agents' ? this.tabAgentsEl : this.tabAppsEl).focus();
    }
  }

  private handleDocumentKeydown(ev: KeyboardEvent): void {
    if (ev.key === 'Escape' && this.options.Visible && !this.destroyed) {
      ev.preventDefault();
      void this.requestClose();
    }
  }

  private async requestClose(): Promise<void> {
    if (this.closingInProgress || this.destroyed) {
      return;
    }
    this.closingInProgress = true;
    try {
      const pending = this.batcher.GetPendingOperations();
      if (pending.length > 0) {
        const ok = await this.batcher.FlushNow();
        if (!ok) {
          // Keep drawer open so user sees the error and never silently loses edits.
          return;
        }
      }
      this.options.OnClosed?.();
    } finally {
      this.closingInProgress = false;
    }
  }

  private getDraftTargetBindingsMap(): Map<string, TargetBindingState> {
    const map = new Map<string, TargetBindingState>();
    for (const [key, entry] of this.batcher.GetDraftMap()) {
      map.set(key, {
        TargetId: entry.TargetId,
        Kind: entry.Kind,
        BindingId: entry.BindingId,
        IsBound: entry.IsBound,
        IsEnabled: entry.IsEnabled,
        AllowedScopes: entry.AllowedScopes,
      });
    }
    return map;
  }

  private renderAll(): void {
    this.renderHeader();
    this.renderTabs();
    this.renderBody();
    this.renderFooter(this.batcher.GetSnapshot());
  }

  private renderHeader(): void {
    const account = this.options.Account;
    const providerName = account?.ProviderName || 'Account';
    const identity = account?.IdentitySummary || '';
    const status = account?.Status || 'Connected';
    const statusTone = status === 'Connected' ? 'mj-ca-pill--success' : 'mj-ca-pill--warning';

    let boundAgents = 0;
    let boundApps = 0;
    for (const [, entry] of this.batcher.GetDraftMap()) {
      if (!entry.IsBound) {
        continue;
      }
      if (entry.Kind === 'agent') {
        boundAgents += 1;
      } else {
        boundApps += 1;
      }
    }

    const agentWord = boundAgents === 1 ? 'agent' : 'agents';
    const appWord = boundApps === 1 ? 'app' : 'apps';
    const summaryText = `${boundAgents} ${agentWord} · ${boundApps} ${appWord} bound`;

    this.headerEl.innerHTML = `
      <div class="mj-ca-drawer-header-left">
        ${RenderProviderEmblemHtml(account, false)}
        <div class="mj-ca-drawer-header-text">
          <h2 class="mj-ca-drawer-title" id="${EscapeHtml(this.titleId)}">Access &amp; Bindings — ${EscapeHtml(providerName)}</h2>
          <div class="mj-ca-drawer-subtitle">
            ${identity ? `<span>${EscapeHtml(identity)}</span>` : ''}
            <span class="mj-ca-pill ${statusTone}"><span class="mj-ca-status-dot" aria-hidden="true"></span>${EscapeHtml(status)}</span>
            <span class="mj-ca-tabular" data-mj-ca-role="header-summary">${EscapeHtml(summaryText)}</span>
          </div>
        </div>
      </div>
      <button type="button" class="mj-ca-close-btn" data-mj-ca-action="close-drawer" aria-label="Close Access &amp; Bindings drawer">
        ${ICON_CLOSE_SVG}
      </button>
    `;
  }

  private renderTabs(): void {
    const agentsSelected = this.activeTab === 'agents';
    this.tabAgentsEl.setAttribute('aria-selected', String(agentsSelected));
    this.tabAgentsEl.tabIndex = agentsSelected ? 0 : -1;
    this.tabAppsEl.setAttribute('aria-selected', String(!agentsSelected));
    this.tabAppsEl.tabIndex = agentsSelected ? -1 : 0;

    this.tabAgentsCountEl.textContent = String(this.options.Agents.length);
    this.tabAppsCountEl.textContent = String(this.options.Applications.length);
  }

  private renderBody(): void {
    const bindingsMap = this.getDraftTargetBindingsMap();
    RenderPreservingScrollAndFocus(this.bodyEl, () => {
      if (this.activeTab === 'agents') {
        this.bodyEl.innerHTML = this.renderAgentsTabHtml(bindingsMap);
      } else {
        this.bodyEl.innerHTML = this.renderAppsTabHtml(bindingsMap);
      }
    });
  }

  private renderAgentsTabHtml(bindingsMap: Map<string, TargetBindingState>): string {
    const grouped = GroupDrawerAgents({
      Agents: this.options.Agents,
      BindingsByKey: bindingsMap,
      Account: this.options.Account,
      CurrentUserId: this.options.CurrentUserId ?? null,
      SearchQuery: this.searchQuery,
    });
    const providerUpper = (this.options.Account?.ProviderName || 'THIS ACCOUNT').toUpperCase();
    const showOtherExpanded = grouped.HasSearchQuery || this.otherAgentsExpanded;

    const boundSection = this.renderBoundSectionHtml({
      AriaLabel: 'Bound Agents',
      Kind: 'agent',
      Items: grouped.Bound,
      AllPaused: grouped.AllBoundPaused,
      EmptyMessage: grouped.HasSearchQuery
        ? 'No bound agents match your filter.'
        : `No AI agents bound yet — ${this.options.Account?.ProviderName || 'this account'} access is denied fail-closed until you bind one below.`,
    });

    const recommendedSection =
      grouped.Recommended.length > 0 || !grouped.HasSearchQuery
        ? `
          <section class="mj-ca-tier" aria-label="Recommended for ${EscapeHtml(this.options.Account?.ProviderName || 'Account')}">
            <div class="mj-ca-tier-header">
              <h3 class="mj-ca-tier-title mj-ca-tier-title--recommended">
                ${ICON_SPARKLE_SVG}
                RECOMMENDED FOR ${EscapeHtml(providerUpper)} (${grouped.Recommended.length})
              </h3>
              ${
                grouped.Recommended.length > 0
                  ? `<div class="mj-ca-tier-actions">
                      <button type="button" class="mj-ca-btn mj-ca-btn--link" data-mj-ca-action="bind-recommended">
                        Select all (${grouped.Recommended.length})
                      </button>
                    </div>`
                  : ''
              }
            </div>
            ${
              grouped.Recommended.length > 0
                ? `<div class="mj-ca-binding-list">${grouped.Recommended.map((item) => this.renderItemCardHtml(item)).join('')}</div>`
                : `<div class="mj-ca-empty-note">All recommended agents for ${EscapeHtml(this.options.Account?.ProviderName || 'this account')} are already bound above.</div>`
            }
          </section>
        `
        : '';

    const otherSection = `
      <section class="mj-ca-tier" aria-label="All Other Agents">
        ${
          !showOtherExpanded
            ? `<button type="button" class="mj-ca-collapse-bar" data-mj-ca-action="toggle-other-agents">
                <span class="mj-ca-collapse-left">
                  ${ICON_CHEVRON_RIGHT_SVG}
                  Show ${grouped.Other.length} other ${grouped.Other.length === 1 ? 'agent' : 'agents'}
                </span>
                <span class="mj-ca-collapse-hint">Collapsed by default · Auto-expands on search</span>
              </button>`
            : `<div class="mj-ca-tier-header">
                <button type="button" class="mj-ca-tier-title mj-ca-tier-toggle" data-mj-ca-action="toggle-other-agents" title="Collapse other agents">
                  ${ICON_CHEVRON_DOWN_SVG}
                  ALL OTHER AGENTS (${grouped.Other.length}${grouped.HasSearchQuery ? ' matching' : ''})
                </button>
                <div class="mj-ca-tier-actions">
                  <button type="button" class="mj-ca-btn mj-ca-btn--link" data-mj-ca-action="bind-all-visible-other" ${grouped.Other.length === 0 ? 'disabled' : ''}>
                    Select all visible
                  </button>
                  <span class="mj-ca-tier-divider" aria-hidden="true"></span>
                  <button type="button" class="mj-ca-btn mj-ca-btn--link-muted" data-mj-ca-action="unbind-all-visible-other">
                    Unselect all visible
                  </button>
                </div>
              </div>
              ${
                grouped.Other.length > 0
                  ? `<div class="mj-ca-binding-list">${grouped.Other.map((item) => this.renderItemCardHtml(item)).join('')}</div>`
                  : `<div class="mj-ca-empty-note">No other agents match “${EscapeHtml(this.searchQuery.trim())}”.</div>`
              }`
        }
      </section>
    `;

    return `${boundSection}${recommendedSection}${otherSection}`;
  }

  private renderAppsTabHtml(bindingsMap: Map<string, TargetBindingState>): string {
    const grouped = GroupDrawerApplications({
      Applications: this.options.Applications,
      BindingsByKey: bindingsMap,
      SearchQuery: this.searchQuery,
    });

    const boundSection = this.renderBoundSectionHtml({
      AriaLabel: 'Bound Applications',
      Kind: 'application',
      Items: grouped.Bound,
      AllPaused: grouped.AllBoundPaused,
      EmptyMessage: `No applications bound${grouped.HasSearchQuery ? ' matching your filter' : ''}.`,
    });

    const availableSection = `
      <section class="mj-ca-tier" aria-label="Available Applications">
        <div class="mj-ca-tier-header">
          <h3 class="mj-ca-tier-title">AVAILABLE APPLICATIONS (${grouped.Available.length})</h3>
          <div class="mj-ca-tier-actions">
            <button type="button" class="mj-ca-btn mj-ca-btn--link" data-mj-ca-action="bind-all-visible-apps" ${grouped.Available.length === 0 ? 'disabled' : ''}>
              Select all visible
            </button>
            <span class="mj-ca-tier-divider" aria-hidden="true"></span>
            <button type="button" class="mj-ca-btn mj-ca-btn--link-muted" data-mj-ca-action="unbind-all-visible-apps" ${grouped.Bound.length === 0 ? 'disabled' : ''}>
              Unselect all visible
            </button>
          </div>
        </div>
        ${
          grouped.Available.length > 0
            ? `<div class="mj-ca-binding-list">${grouped.Available.map((item) => this.renderItemCardHtml(item)).join('')}</div>`
            : `<div class="mj-ca-empty-note">${grouped.HasSearchQuery ? 'No available applications match your filter.' : 'All applications are bound above.'}</div>`
        }
      </section>
    `;

    return `${boundSection}${availableSection}`;
  }

  private renderBoundSectionHtml(params: {
    AriaLabel: string;
    Kind: 'agent' | 'application';
    Items: readonly DrawerTargetItemView[];
    AllPaused: boolean;
    EmptyMessage: string;
  }): string {
    const { AriaLabel, Kind, Items, AllPaused, EmptyMessage } = params;
    return `
      <section class="mj-ca-tier" aria-label="${EscapeHtml(AriaLabel)}">
        <div class="mj-ca-tier-header">
          <h3 class="mj-ca-tier-title mj-ca-tier-title--bound">
            <span class="mj-ca-status-dot" aria-hidden="true"></span>
            BOUND (${Items.length})
          </h3>
          ${
            Items.length > 0
              ? `<div class="mj-ca-tier-actions">
                  <button type="button" class="mj-ca-btn mj-ca-btn--link-muted" data-mj-ca-action="pause-all-bound" data-mj-ca-kind="${Kind}">
                    ${AllPaused ? 'Resume all' : 'Pause all'}
                  </button>
                  <span class="mj-ca-tier-divider" aria-hidden="true"></span>
                  <button type="button" class="mj-ca-btn mj-ca-btn--ghost-danger mj-ca-btn--xs" data-mj-ca-action="unbind-all-bound" data-mj-ca-kind="${Kind}">
                    Unbind all
                  </button>
                </div>`
              : ''
          }
        </div>
        ${
          Items.length > 0
            ? `<div class="mj-ca-binding-list">${Items.map((item) => this.renderItemCardHtml(item)).join('')}</div>`
            : `<div class="mj-ca-empty-note">${EscapeHtml(EmptyMessage)}</div>`
        }
      </section>
    `;
  }

  private renderItemCardHtml(item: DrawerTargetItemView): string {
    const { Target, Binding, Reasons } = item;
    const itemKey = BuildTargetBindingKey(Target.Kind, Target.Id);
    const availableScopes = this.options.Account?.AvailableScopes ?? [];
    const isPaused = Binding.IsBound && !Binding.IsEnabled;
    const cardStateClass = Binding.IsBound ? (isPaused ? 'is-paused' : 'is-bound') : '';

    const badgeText =
      Target.BadgeLabel ||
      (Target.Kind === 'agent' ? (Target.IsPersonal ? 'My Agent' : 'Shared') : 'Application');
    const badgeTone =
      Target.IsPersonal || badgeText === 'My Agent'
        ? 'mj-ca-pill--violet'
        : badgeText === 'System App'
          ? 'mj-ca-pill--info'
          : 'mj-ca-pill--muted';

    const statePill = Binding.IsBound
      ? isPaused
        ? '<span class="mj-ca-pill mj-ca-pill--warning"><span class="mj-ca-status-dot" aria-hidden="true"></span>Paused</span>'
        : '<span class="mj-ca-pill mj-ca-pill--success"><span class="mj-ca-status-dot" aria-hidden="true"></span>Active</span>'
      : '';

    const reasonsHtml =
      !Binding.IsBound && Reasons.length > 0
        ? `<div class="mj-ca-reasons">${Reasons.map(
            (r) =>
              `<span class="mj-ca-reason-chip ${r.Kind === 'personal' ? 'mj-ca-reason-chip--personal' : 'mj-ca-reason-chip--match'}">${EscapeHtml(r.Label)}</span>`,
          ).join('')}</div>`
        : '';

    const controlsHtml = Binding.IsBound
      ? `
        <button type="button" class="mj-ca-btn mj-ca-btn--ghost mj-ca-btn--xs" data-mj-ca-action="toggle-pause" data-mj-ca-key="${EscapeHtml(itemKey)}">
          ${isPaused ? 'Resume' : 'Pause'}
        </button>
        <button type="button" class="mj-ca-btn mj-ca-btn--outline mj-ca-btn--xs" data-mj-ca-action="unbind" data-mj-ca-key="${EscapeHtml(itemKey)}">
          Unbind
        </button>
      `
      : `
        <button type="button" class="mj-ca-btn mj-ca-btn--primary mj-ca-btn--xs" data-mj-ca-action="bind" data-mj-ca-key="${EscapeHtml(itemKey)}">
          Bind
        </button>
      `;

    let scopesHtml = '';
    if (Binding.IsBound && !isPaused) {
      scopesHtml = RenderCollapsibleScopePickerHtml({
        ItemKey: itemKey,
        AllowedScopes: Binding.AllowedScopes,
        AvailableScopes: availableScopes,
        Expanded: this.expandedKeys.has(itemKey),
      });
    } else if (Binding.IsBound && isPaused && availableScopes.length > 0) {
      const visibleCount = ProjectVisibleScopes(Binding.AllowedScopes, availableScopes).length;
      scopesHtml = `<div class="mj-ca-scope-bar"><span class="mj-ca-paused-note">Access is paused — resume to restore ${visibleCount} of ${availableScopes.length} scopes.</span></div>`;
    }

    return `
      <article class="mj-ca-card ${cardStateClass}" data-mj-ca-card-key="${EscapeHtml(itemKey)}">
        <div class="mj-ca-card-main">
          <div class="mj-ca-card-info">
            <div class="mj-ca-avatar" aria-hidden="true">${EscapeHtml(ExtractInitials(Target.Name))}</div>
            <div class="mj-ca-card-text">
              <div class="mj-ca-card-name-row">
                <span class="mj-ca-card-name">${EscapeHtml(Target.Name)}</span>
                <span class="mj-ca-pill ${badgeTone}">${EscapeHtml(badgeText)}</span>
                ${statePill}
              </div>
              ${Target.Subtitle ? `<div class="mj-ca-card-sub">${EscapeHtml(Target.Subtitle)}</div>` : ''}
              ${reasonsHtml}
            </div>
          </div>
          <div class="mj-ca-card-controls">${controlsHtml}</div>
        </div>
        ${scopesHtml}
      </article>
    `;
  }

  private renderFooter(snapshot: BatcherStatusSnapshot): void {
    const pct = ComputeProgressBarPercent(snapshot);
    this.progressFillEl.style.width = `${pct}%`;
    this.footerStatusEl.innerHTML = RenderDrawerSaveStatusHtml(snapshot);
    this.doneBtnEl.disabled = snapshot.Status === 'saving';
  }

  private handleBodyClick(ev: MouseEvent): void {
    const btn = (ev.target as HTMLElement).closest<HTMLElement>('[data-mj-ca-action]');
    if (!btn || btn.tagName === 'INPUT') {
      return;
    }

    const action = btn.dataset['mjCaAction'];
    const key = btn.dataset['mjCaKey'] ?? '';
    const kind = (btn.dataset['mjCaKind'] as 'agent' | 'application' | undefined) ?? 'agent';

    if (action === 'toggle-expand' && key) {
      if (this.expandedKeys.has(key)) {
        this.expandedKeys.delete(key);
      } else {
        this.expandedKeys.add(key);
      }
      this.renderBody();
      return;
    }

    if (action === 'toggle-other-agents') {
      this.otherAgentsExpanded = !this.otherAgentsExpanded;
      this.renderBody();
      return;
    }

    this.applyBodyMutation(action, key, kind);
  }

  private applyBodyMutation(
    action: string | undefined,
    key: string,
    kind: 'agent' | 'application',
  ): void {
    if (action === 'bind' && key) {
      this.expandedKeys.add(key);
      this.mutateAndRender((draft) => {
        const entry = draft.get(key);
        if (entry) {
          entry.IsBound = true;
          entry.IsEnabled = true;
          entry.AllowedScopes = SelectAllScopes();
        }
      });
      return;
    }

    if (action === 'unbind' && key) {
      this.expandedKeys.delete(key);
      this.mutateAndRender((draft) => {
        const entry = draft.get(key);
        if (entry) {
          entry.IsBound = false;
          entry.IsEnabled = true;
        }
      });
      return;
    }

    if (action === 'toggle-pause' && key) {
      this.mutateAndRender((draft) => {
        const entry = draft.get(key);
        if (entry && entry.IsBound) {
          entry.IsEnabled = !entry.IsEnabled;
        }
      });
      return;
    }

    if (action === 'select-all-scopes' && key) {
      this.mutateAndRender((draft) => {
        const entry = draft.get(key);
        if (entry && entry.IsBound) {
          entry.AllowedScopes = SelectAllScopes();
        }
      });
      return;
    }

    if (action === 'unselect-all-scopes' && key) {
      this.mutateAndRender((draft) => {
        const entry = draft.get(key);
        if (entry && entry.IsBound) {
          entry.AllowedScopes = UnselectAllScopes();
        }
      });
      return;
    }

    this.applyBulkMutation(action, kind);
  }

  private applyBulkMutation(action: string | undefined, kind: 'agent' | 'application'): void {
    const bindingsMap = this.getDraftTargetBindingsMap();

    if (action === 'pause-all-bound' || action === 'unbind-all-bound') {
      const visibleBound =
        kind === 'agent'
          ? GroupDrawerAgents({
              Agents: this.options.Agents,
              BindingsByKey: bindingsMap,
              Account: this.options.Account,
              CurrentUserId: this.options.CurrentUserId ?? null,
              SearchQuery: this.searchQuery,
            }).Bound
          : GroupDrawerApplications({
              Applications: this.options.Applications,
              BindingsByKey: bindingsMap,
              SearchQuery: this.searchQuery,
            }).Bound;

      if (visibleBound.length === 0) {
        return;
      }

      if (action === 'pause-all-bound') {
        const allPaused = visibleBound.every((item) => !item.Binding.IsEnabled);
        this.mutateAndRender((draft) => {
          for (const item of visibleBound) {
            const entry = draft.get(BuildTargetBindingKey(item.Target.Kind, item.Target.Id));
            if (entry) {
              entry.IsEnabled = allPaused;
            }
          }
        });
      } else {
        this.mutateAndRender((draft) => {
          for (const item of visibleBound) {
            const k = BuildTargetBindingKey(item.Target.Kind, item.Target.Id);
            this.expandedKeys.delete(k);
            const entry = draft.get(k);
            if (entry) {
              entry.IsBound = false;
              entry.IsEnabled = true;
            }
          }
        });
      }
      return;
    }

    if (action === 'bind-recommended' || action === 'bind-all-visible-other' || action === 'unbind-all-visible-other') {
      const grouped = GroupDrawerAgents({
        Agents: this.options.Agents,
        BindingsByKey: bindingsMap,
        Account: this.options.Account,
        CurrentUserId: this.options.CurrentUserId ?? null,
        SearchQuery: this.searchQuery,
      });

      if (action === 'bind-recommended') {
        this.bindItems(grouped.Recommended);
      } else if (action === 'bind-all-visible-other') {
        this.bindItems(grouped.Other);
      } else {
        const boundOther = grouped.Bound.filter((item) => !item.IsRecommended);
        this.unbindItems(boundOther);
      }
      return;
    }

    if (action === 'bind-all-visible-apps' || action === 'unbind-all-visible-apps') {
      const grouped = GroupDrawerApplications({
        Applications: this.options.Applications,
        BindingsByKey: bindingsMap,
        SearchQuery: this.searchQuery,
      });
      if (action === 'bind-all-visible-apps') {
        this.bindItems(grouped.Available);
      } else {
        this.unbindItems(grouped.Bound);
      }
    }
  }

  private bindItems(items: readonly DrawerTargetItemView[]): void {
    if (items.length === 0) {
      return;
    }
    this.mutateAndRender((draft) => {
      for (const item of items) {
        const entry = draft.get(BuildTargetBindingKey(item.Target.Kind, item.Target.Id));
        if (entry) {
          entry.IsBound = true;
          entry.IsEnabled = true;
          entry.AllowedScopes = SelectAllScopes();
        }
      }
    });
  }

  private unbindItems(items: readonly DrawerTargetItemView[]): void {
    if (items.length === 0) {
      return;
    }
    this.mutateAndRender((draft) => {
      for (const item of items) {
        const k = BuildTargetBindingKey(item.Target.Kind, item.Target.Id);
        this.expandedKeys.delete(k);
        const entry = draft.get(k);
        if (entry) {
          entry.IsBound = false;
          entry.IsEnabled = true;
        }
      }
    });
  }

  private handleBodyChange(ev: Event): void {
    const input = (ev.target as HTMLElement).closest<HTMLInputElement>(
      'input[data-mj-ca-action="toggle-scope"]',
    );
    if (!input) {
      return;
    }
    const key = input.dataset['mjCaKey'];
    const scope = input.dataset['mjCaScope'];
    if (!key || !scope) {
      return;
    }
    const availableScopes = this.options.Account?.AvailableScopes ?? [];
    this.mutateAndRender((draft) => {
      const entry = draft.get(key);
      if (entry && entry.IsBound) {
        entry.AllowedScopes = ToggleScopeSelection(entry.AllowedScopes, scope, availableScopes);
      }
    });
  }

  private mutateAndRender(mutator: (draft: Map<string, BatchableBindingEntry>) => void): void {
    this.batcher.Mutate(mutator);
    this.renderHeader();
    this.renderBody();
  }
}
