/**
 * L1 Single-Source-of-Truth DOM Controller: `MJAccessBindingsDrawerController`.
 *
 * Renders the redesigned 540px Access & Bindings slide-in drawer with:
 * - Sticky provider header + live bound summary
 * - Accessible AI Agents / Applications segmented tabs (`aria-controls` / `aria-labelledby`) + filter search bar
 * - Smart 3-tier Agent grouping (BOUND -> RECOMMENDED FOR <PROVIDER> -> ALL OTHER AGENTS)
 * - 2-tier Application grouping (BOUND -> AVAILABLE APPLICATIONS)
 * - Per-binding collapsible scope picker with `Select all` / `Unselect all` & invalid-scopes repair
 * - Sticky footer powered by `ConnectedAccountBindingsBatcher` (zero-churn 2.0s debounced batch commit)
 * - Modal focus trap (`Tab`/`Shift+Tab`), smart `Escape`, and drain-on-close (`FlushAllPending`)
 */

import {
  ConnectedAccountBindingsBatcher,
  DEFAULT_BINDINGS_DEBOUNCE_MS,
  DispatchOrphanedBatchCommit,
  type BatchableBindingEntry,
  type BatcherTimerAdapter,
  type OrphanedCommitErrorInfo,
} from '../batcher.js';
import { BuildScopedBindingKey, BuildTargetBindingKey, IdsEqual } from '../id-compare.js';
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
  BindingTargetKind,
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
  RenderPreservingScrollAndFocus,
  UpdateDrawerSaveStatusDom,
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
  OnOrphanedCommitError?: (info: OrphanedCommitErrorInfo) => void;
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

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

function parseDrawerTab(raw: string | undefined): BindingsDrawerTab | null {
  return raw === 'agents' || raw === 'apps' ? raw : null;
}

function parseTargetKind(raw: string | undefined): BindingTargetKind {
  return raw === 'application' ? 'application' : 'agent';
}

/**
 * Pure L1 framework-agnostic DOM controller for the Connected Account Access & Bindings drawer.
 * Mounted directly by Angular (`ConnectedAccountBindingsDrawerComponent`) and React (`<MJAccessBindingsDrawer />`).
 */
export class MJAccessBindingsDrawerController {
  private readonly container: HTMLElement;
  private readonly idPrefix: string;
  private readonly titleId: string;
  private readonly agentsTabId: string;
  private readonly appsTabId: string;
  private readonly tabPanelId: string;
  private options: MJAccessBindingsDrawerOptions;
  private batcher: ConnectedAccountBindingsBatcher;

  private activeTab: BindingsDrawerTab = 'agents';
  private searchQuery = '';
  private otherAgentsExpanded = false;
  private expandedKeys = new Set<string>();
  private sessionBoundOtherKeys = new Set<string>();
  private sessionBoundAppKeys = new Set<string>();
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
  private liveAnnouncerEl!: HTMLSpanElement;
  private doneBtnEl!: HTMLButtonElement;

  private readonly boundKeydownHandler: (ev: KeyboardEvent) => void;

  constructor(container: HTMLElement, options: MJAccessBindingsDrawerOptions) {
    this.container = container;
    this.idPrefix = `mj-ca-drawer-${++drawerInstanceSeq}`;
    this.titleId = `${this.idPrefix}-title`;
    this.agentsTabId = `${this.idPrefix}-tab-agents`;
    this.appsTabId = `${this.idPrefix}-tab-apps`;
    this.tabPanelId = `${this.idPrefix}-tabpanel`;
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
    const prevCommitHandler = this.options.OnCommitBatch;
    const prevOrphanErrorHandler = this.options.OnOrphanedCommitError;

    if (nextOptions.DebounceMs !== undefined) {
      this.batcher.SetDebounceMs(nextOptions.DebounceMs);
    }

    this.options = { ...this.options, ...nextOptions };

    const nextAccountId = this.options.Account?.AccountId ?? null;
    const accountChanged = !IdsEqual(prevAccountId, nextAccountId);
    const becameOpen = !prevVisible && this.options.Visible;
    const becameClosedExternally = prevVisible && !this.options.Visible && !this.closingInProgress;

    this.rootEl.classList.toggle('mj-ca-drawer-root--contained', Boolean(this.options.Contained));

    if (accountChanged) {
      const allPending = this.batcher.GetPendingOperations();
      const extraOps = this.batcher.GetPendingOperationsBeyondInFlight();
      const inFlight = this.batcher.GetActiveFlushPromise();
      if (prevAccountId && (inFlight || extraOps.length > 0)) {
        void DispatchOrphanedBatchCommit({
          CommitFn: prevCommitHandler,
          InFlightPromise: inFlight,
          AllPendingOperations: allPending,
          ExtraOperations: extraOps,
          OnError: this.options.OnOrphanedCommitError ?? prevOrphanErrorHandler,
        });
      }
      this.resetDrawerSessionForNewAccount(nextAccountId);
    } else {
      if (becameClosedExternally && this.batcher.GetPendingOperations().length > 0) {
        void this.batcher.FlushAllPending();
      }
      this.batcher.SyncBaseline(this.buildBatchEntries(this.options), false);
      if (becameOpen && this.expandedKeys.size === 0) {
        this.initializeDefaultExpansion();
      }
    }

    if (!this.options.Visible && prevVisible) {
      this.clearSearchInput();
    }

    this.renderAll();
    this.syncVisibility(prevVisible, this.options.Visible);
  }

  /** Immediately commits all pending edits (draining any edits made mid-save). */
  public async FlushNow(): Promise<boolean> {
    return this.batcher.FlushAllPending();
  }

  /** Reverts all unsaved edits back to the last committed baseline. */
  public UndoPending(): void {
    if (!this.batcher.CanUndo()) {
      return;
    }
    this.sessionBoundOtherKeys.clear();
    this.sessionBoundAppKeys.clear();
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

  private resetDrawerSessionForNewAccount(nextAccountId: string | null): void {
    this.lastAccountId = nextAccountId;
    this.activeTab = 'agents';
    this.otherAgentsExpanded = false;
    this.clearSearchInput();
    this.expandedKeys.clear();
    this.sessionBoundOtherKeys.clear();
    this.sessionBoundAppKeys.clear();
    this.batcher.SyncBaseline(this.buildBatchEntries(this.options), true);
    this.initializeDefaultExpansion();
  }

  private clearSearchInput(): void {
    this.searchQuery = '';
    this.searchInputEl.value = '';
    this.searchClearEl.hidden = true;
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
        this.sessionBoundOtherKeys.clear();
        this.sessionBoundAppKeys.clear();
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
      // Ignore stale binding rows explicitly tagged for a different account.
      if (b.AccountId && accountId && !IdsEqual(b.AccountId, accountId)) {
        continue;
      }
      existingMap.set(BuildTargetBindingKey(b.Kind, b.TargetId), b);
    }

    const entries: BatchableBindingEntry[] = [];
    const appendTargets = (targets: readonly BindingTargetDescriptor[]): void => {
      for (const target of targets) {
        const targetLookupKey = BuildTargetBindingKey(target.Kind, target.Id);
        const scopedKey = BuildScopedBindingKey(accountId, target.Kind, target.Id);
        const existing = existingMap.get(targetLookupKey);
        entries.push({
          Key: scopedKey,
          Kind: target.Kind,
          AccountId: accountId,
          TargetId: target.Id,
          BindingId: existing?.BindingId ?? null,
          IsBound: existing?.IsBound ?? false,
          IsEnabled: existing ? existing.IsEnabled : true,
          AllowedScopes: existing ? existing.AllowedScopes : null,
          HasInvalidScopes: Boolean(existing?.HasInvalidScopes),
          AvailableScopes: availableScopes,
        });
      }
    };

    appendTargets(options.Agents);
    appendTargets(options.Applications);
    return entries;
  }

  private scopedKeyFor(kind: BindingTargetKind, targetId: string): string {
    return BuildScopedBindingKey(this.options.Account?.AccountId ?? '', kind, targetId);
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
    this.bodyEl.id = this.tabPanelId;
    this.bodyEl.setAttribute('role', 'tabpanel');
    this.bodyEl.setAttribute('aria-labelledby', this.agentsTabId);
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

    const tabList = this.buildTabList();
    const searchBox = this.buildSearchBox();
    controlsEl.append(tabList, searchBox);
    return controlsEl;
  }

  private buildTabList(): HTMLDivElement {
    const tabList = document.createElement('div');
    tabList.className = 'mj-ca-seg-tabs';
    tabList.setAttribute('role', 'tablist');
    tabList.setAttribute('aria-label', 'Binding target category');

    this.tabAgentsEl = this.createTabButton(this.agentsTabId, 'agents', 'AI Agents');
    this.tabAgentsCountEl = this.tabAgentsEl.querySelector<HTMLSpanElement>('.mj-ca-seg-tab-count')!;

    this.tabAppsEl = this.createTabButton(this.appsTabId, 'apps', 'Applications');
    this.tabAppsCountEl = this.tabAppsEl.querySelector<HTMLSpanElement>('.mj-ca-seg-tab-count')!;

    tabList.append(this.tabAgentsEl, this.tabAppsEl);
    tabList.addEventListener('click', (ev) => {
      const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>('[role="tab"]');
      const nextTab = parseDrawerTab(btn?.dataset['tab']);
      if (nextTab && nextTab !== this.activeTab) {
        this.selectTab(nextTab);
      }
    });
    tabList.addEventListener('keydown', (ev) => this.handleTablistKeydown(ev));
    return tabList;
  }

  private createTabButton(id: string, tab: BindingsDrawerTab, label: string): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = id;
    btn.className = 'mj-ca-seg-tab';
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-controls', this.tabPanelId);
    btn.dataset['tab'] = tab;
    const countEl = document.createElement('span');
    countEl.className = 'mj-ca-seg-tab-count mj-ca-tabular';
    btn.append(document.createTextNode(`${label} `), countEl);
    return btn;
  }

  private buildSearchBox(): HTMLDivElement {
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
      this.clearSearchInput();
      this.renderBody();
      this.searchInputEl.focus();
    });

    searchBox.append(searchIcon, this.searchInputEl, this.searchClearEl);
    return searchBox;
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

    this.liveAnnouncerEl = document.createElement('span');
    this.liveAnnouncerEl.className = 'mj-ca-sr-only';
    this.liveAnnouncerEl.setAttribute('aria-live', 'polite');
    this.liveAnnouncerEl.setAttribute('aria-atomic', 'true');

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

    footerEl.append(progressTrack, this.footerStatusEl, this.liveAnnouncerEl, footerRight);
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
      this.expandedKeys.add(this.scopedKeyFor('agent', firstActiveAgent.Target.Id));
    }

    const apps = GroupDrawerApplications({
      Applications: this.options.Applications,
      BindingsByKey: bindingsMap,
      SearchQuery: '',
    });
    const firstActiveApp = apps.Bound.find((item) => item.Binding.IsEnabled);
    if (firstActiveApp) {
      this.expandedKeys.add(this.scopedKeyFor('application', firstActiveApp.Target.Id));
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
    if (!this.options.Visible || this.destroyed || ev.defaultPrevented) {
      return;
    }
    // In embedded/contained mode, only intercept Tab/Escape when focus is inside the drawer host.
    if (this.options.Contained && !this.rootEl.contains(document.activeElement)) {
      return;
    }
    if (ev.key === 'Tab') {
      this.handleModalTabTrap(ev);
      return;
    }
    if (ev.key === 'Escape') {
      if (document.activeElement === this.searchInputEl && this.searchQuery.length > 0) {
        ev.preventDefault();
        this.clearSearchInput();
        this.renderBody();
        return;
      }
      ev.preventDefault();
      void this.requestClose();
    }
  }

  private handleModalTabTrap(ev: KeyboardEvent): void {
    const focusables = Array.from(
      this.drawerEl.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
    ).filter((el) => !el.hidden && el.tabIndex >= 0);

    if (focusables.length === 0) {
      ev.preventDefault();
      this.drawerEl.focus({ preventScroll: true });
      return;
    }

    const first = focusables[0]!;
    const last = focusables[focusables.length - 1]!;
    const active = document.activeElement;

    if (!this.drawerEl.contains(active)) {
      ev.preventDefault();
      (ev.shiftKey ? last : first).focus({ preventScroll: true });
      return;
    }
    if (ev.shiftKey && (active === first || active === this.drawerEl)) {
      ev.preventDefault();
      last.focus({ preventScroll: true });
    } else if (!ev.shiftKey && active === last) {
      ev.preventDefault();
      first.focus({ preventScroll: true });
    }
  }

  private async requestClose(): Promise<void> {
    if (this.closingInProgress || this.destroyed) {
      return;
    }
    this.closingInProgress = true;
    try {
      const ok = await this.batcher.FlushAllPending();
      if (!ok) {
        // Keep drawer open so user sees the error and never silently loses edits.
        return;
      }
      this.options.OnClosed?.();
    } finally {
      this.closingInProgress = false;
    }
  }

  private getDraftTargetBindingsMap(): Map<string, TargetBindingState> {
    const map = new Map<string, TargetBindingState>();
    for (const [, entry] of this.batcher.GetDraftMap()) {
      map.set(BuildTargetBindingKey(entry.Kind, entry.TargetId), {
        TargetId: entry.TargetId,
        Kind: entry.Kind,
        BindingId: entry.BindingId,
        IsBound: entry.IsBound,
        IsEnabled: entry.IsEnabled,
        AllowedScopes: entry.AllowedScopes,
        HasInvalidScopes: entry.HasInvalidScopes,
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

    const summaryText = `${boundAgents} ${boundAgents === 1 ? 'agent' : 'agents'} · ${boundApps} ${boundApps === 1 ? 'app' : 'apps'} bound`;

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
    this.bodyEl.setAttribute('aria-labelledby', agentsSelected ? this.agentsTabId : this.appsTabId);

    this.tabAgentsCountEl.textContent = String(this.options.Agents.length);
    this.tabAppsCountEl.textContent = String(this.options.Applications.length);
  }

  private renderBody(): void {
    const bindingsMap = this.getDraftTargetBindingsMap();
    RenderPreservingScrollAndFocus(
      this.bodyEl,
      () => {
        this.bodyEl.innerHTML =
          this.activeTab === 'agents'
            ? this.renderAgentsTabHtml(bindingsMap)
            : this.renderAppsTabHtml(bindingsMap);
      },
      this.drawerEl,
    );
  }

  private renderAgentsTabHtml(bindingsMap: Map<string, TargetBindingState>): string {
    const grouped = GroupDrawerAgents({
      Agents: this.options.Agents,
      BindingsByKey: bindingsMap,
      Account: this.options.Account,
      CurrentUserId: this.options.CurrentUserId ?? null,
      SearchQuery: this.searchQuery,
    });
    const boundSection = this.renderBoundSectionHtml({
      AriaLabel: 'Bound Agents',
      Kind: 'agent',
      Items: grouped.Bound,
      AllPaused: grouped.AllBoundPaused,
      EmptyMessage: grouped.HasSearchQuery
        ? 'No bound agents match your filter.'
        : `No AI agents bound yet — ${this.options.Account?.ProviderName || 'this account'} access is denied fail-closed until you bind one below.`,
    });
    const recommendedSection = this.renderRecommendedAgentsSectionHtml(grouped.Recommended, grouped.HasSearchQuery);
    const otherSection = this.renderOtherAgentsSectionHtml(grouped.Bound, grouped.Other, grouped.HasSearchQuery);
    return `${boundSection}${recommendedSection}${otherSection}`;
  }

  private renderRecommendedAgentsSectionHtml(
    items: readonly DrawerTargetItemView[],
    hasSearchQuery: boolean,
  ): string {
    if (items.length === 0 && hasSearchQuery) {
      return '';
    }
    const providerName = this.options.Account?.ProviderName || 'this account';
    const providerUpper = (this.options.Account?.ProviderName || 'THIS ACCOUNT').toUpperCase();
    const selectAllBtn =
      items.length > 0
        ? `<div class="mj-ca-tier-actions">
            <button type="button" class="mj-ca-btn mj-ca-btn--link" data-mj-ca-action="bind-recommended">
              Select all (${items.length})
            </button>
          </div>`
        : '';
    const content =
      items.length > 0
        ? `<div class="mj-ca-binding-list">${items.map((item) => this.renderItemCardHtml(item)).join('')}</div>`
        : `<div class="mj-ca-empty-note">All recommended agents for ${EscapeHtml(providerName)} are already bound above.</div>`;

    return `
      <section class="mj-ca-tier" aria-label="Recommended for ${EscapeHtml(providerName)}">
        <div class="mj-ca-tier-header">
          <h3 class="mj-ca-tier-title mj-ca-tier-title--recommended">
            ${ICON_SPARKLE_SVG}
            RECOMMENDED FOR ${EscapeHtml(providerUpper)} (${items.length})
          </h3>
          ${selectAllBtn}
        </div>
        ${content}
      </section>
    `;
  }

  private renderOtherAgentsSectionHtml(
    visibleBound: readonly DrawerTargetItemView[],
    visibleOther: readonly DrawerTargetItemView[],
    hasSearchQuery: boolean,
  ): string {
    const showExpanded = hasSearchQuery || this.otherAgentsExpanded;
    if (!showExpanded) {
      const noun = visibleOther.length === 1 ? 'agent' : 'agents';
      return `
        <section class="mj-ca-tier" aria-label="All Other Agents">
          <button type="button" class="mj-ca-collapse-bar" data-mj-ca-action="toggle-other-agents">
            <span class="mj-ca-collapse-left">
              ${ICON_CHEVRON_RIGHT_SVG}
              Show ${visibleOther.length} other ${noun}
            </span>
            <span class="mj-ca-collapse-hint">Collapsed by default · Auto-expands on search</span>
          </button>
        </section>
      `;
    }

    const sessionAddedVisibleCount = visibleBound.filter((item) =>
      this.sessionBoundOtherKeys.has(this.scopedKeyFor(item.Target.Kind, item.Target.Id)),
    ).length;

    const listHtml =
      visibleOther.length > 0
        ? `<div class="mj-ca-binding-list">${visibleOther.map((item) => this.renderItemCardHtml(item)).join('')}</div>`
        : `<div class="mj-ca-empty-note">No other agents match “${EscapeHtml(this.searchQuery.trim())}”.</div>`;

    return `
      <section class="mj-ca-tier" aria-label="All Other Agents">
        <div class="mj-ca-tier-header">
          <button type="button" class="mj-ca-tier-title mj-ca-tier-toggle" data-mj-ca-action="toggle-other-agents" title="Collapse other agents">
            ${ICON_CHEVRON_DOWN_SVG}
            ALL OTHER AGENTS (${visibleOther.length}${hasSearchQuery ? ' matching' : ''})
          </button>
          <div class="mj-ca-tier-actions">
            <button type="button" class="mj-ca-btn mj-ca-btn--link" data-mj-ca-action="bind-all-visible-other" ${visibleOther.length === 0 ? 'disabled' : ''}>
              Select all visible
            </button>
            <span class="mj-ca-tier-divider" aria-hidden="true"></span>
            <button type="button" class="mj-ca-btn mj-ca-btn--link-muted" data-mj-ca-action="unbind-all-visible-other" ${sessionAddedVisibleCount === 0 ? 'disabled' : ''}>
              Unselect all visible
            </button>
          </div>
        </div>
        ${listHtml}
      </section>
    `;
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
    const sessionAddedAppsCount = grouped.Bound.filter((item) =>
      this.sessionBoundAppKeys.has(this.scopedKeyFor(item.Target.Kind, item.Target.Id)),
    ).length;

    const availableSection = `
      <section class="mj-ca-tier" aria-label="Available Applications">
        <div class="mj-ca-tier-header">
          <h3 class="mj-ca-tier-title">AVAILABLE APPLICATIONS (${grouped.Available.length})</h3>
          <div class="mj-ca-tier-actions">
            <button type="button" class="mj-ca-btn mj-ca-btn--link" data-mj-ca-action="bind-all-visible-apps" ${grouped.Available.length === 0 ? 'disabled' : ''}>
              Select all visible
            </button>
            <span class="mj-ca-tier-divider" aria-hidden="true"></span>
            <button type="button" class="mj-ca-btn mj-ca-btn--link-muted" data-mj-ca-action="unbind-all-visible-apps" ${sessionAddedAppsCount === 0 ? 'disabled' : ''}>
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
    Kind: BindingTargetKind;
    Items: readonly DrawerTargetItemView[];
    AllPaused: boolean;
    EmptyMessage: string;
  }): string {
    const { AriaLabel, Kind, Items, AllPaused, EmptyMessage } = params;
    const actionsHtml =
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
        : '';
    return `
      <section class="mj-ca-tier" aria-label="${EscapeHtml(AriaLabel)}">
        <div class="mj-ca-tier-header">
          <h3 class="mj-ca-tier-title mj-ca-tier-title--bound">
            <span class="mj-ca-status-dot" aria-hidden="true"></span>
            BOUND (${Items.length})
          </h3>
          ${actionsHtml}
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
    const itemKey = this.scopedKeyFor(Target.Kind, Target.Id);
    const isPaused = Binding.IsBound && !Binding.IsEnabled;
    const cardStateClass = Binding.IsBound ? (isPaused ? 'is-paused' : 'is-bound') : '';
    const badge = this.resolveTargetBadge(Target);
    const statePill = this.renderCardStatePill(Binding, isPaused);
    const reasonsHtml = this.renderReasonsHtml(Binding.IsBound, Reasons);
    const controlsHtml = this.renderCardControlsHtml(itemKey, Binding.IsBound, isPaused);
    const scopesHtml = this.renderCardScopesHtml(itemKey, Binding, isPaused);

    return `
      <article class="mj-ca-card ${cardStateClass}" data-mj-ca-card-key="${EscapeHtml(itemKey)}">
        <div class="mj-ca-card-main">
          <div class="mj-ca-card-info">
            <div class="mj-ca-avatar" aria-hidden="true">${EscapeHtml(ExtractInitials(Target.Name))}</div>
            <div class="mj-ca-card-text">
              <div class="mj-ca-card-name-row">
                <span class="mj-ca-card-name">${EscapeHtml(Target.Name)}</span>
                <span class="mj-ca-pill ${badge.Tone}">${EscapeHtml(badge.Text)}</span>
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

  private resolveTargetBadge(target: BindingTargetDescriptor): { Text: string; Tone: string } {
    const text =
      target.BadgeLabel ||
      (target.Kind === 'agent' ? (target.IsPersonal ? 'My Agent' : 'Shared') : 'Application');
    const tone =
      target.IsPersonal || text === 'My Agent'
        ? 'mj-ca-pill--violet'
        : text === 'System App'
          ? 'mj-ca-pill--info'
          : 'mj-ca-pill--muted';
    return { Text: text, Tone: tone };
  }

  private renderCardStatePill(binding: TargetBindingState, isPaused: boolean): string {
    if (!binding.IsBound) {
      return '';
    }
    if (binding.HasInvalidScopes) {
      return '<span class="mj-ca-pill mj-ca-pill--error"><span class="mj-ca-status-dot" aria-hidden="true"></span>Denied</span>';
    }
    return isPaused
      ? '<span class="mj-ca-pill mj-ca-pill--warning"><span class="mj-ca-status-dot" aria-hidden="true"></span>Paused</span>'
      : '<span class="mj-ca-pill mj-ca-pill--success"><span class="mj-ca-status-dot" aria-hidden="true"></span>Active</span>';
  }

  private renderReasonsHtml(isBound: boolean, reasons: DrawerTargetItemView['Reasons']): string {
    if (isBound || reasons.length === 0) {
      return '';
    }
    const chips = reasons
      .map(
        (r) =>
          `<span class="mj-ca-reason-chip ${r.Kind === 'personal' ? 'mj-ca-reason-chip--personal' : 'mj-ca-reason-chip--match'}">${EscapeHtml(r.Label)}</span>`,
      )
      .join('');
    return `<div class="mj-ca-reasons">${chips}</div>`;
  }

  private renderCardControlsHtml(itemKey: string, isBound: boolean, isPaused: boolean): string {
    if (!isBound) {
      return `<button type="button" class="mj-ca-btn mj-ca-btn--primary mj-ca-btn--xs" data-mj-ca-action="bind" data-mj-ca-key="${EscapeHtml(itemKey)}">Bind</button>`;
    }
    return `
      <button type="button" class="mj-ca-btn mj-ca-btn--ghost mj-ca-btn--xs" data-mj-ca-action="toggle-pause" data-mj-ca-key="${EscapeHtml(itemKey)}">
        ${isPaused ? 'Resume' : 'Pause'}
      </button>
      <button type="button" class="mj-ca-btn mj-ca-btn--outline mj-ca-btn--xs" data-mj-ca-action="unbind" data-mj-ca-key="${EscapeHtml(itemKey)}">
        Unbind
      </button>
    `;
  }

  private renderCardScopesHtml(
    itemKey: string,
    binding: TargetBindingState,
    isPaused: boolean,
  ): string {
    const availableScopes = this.options.Account?.AvailableScopes ?? [];
    if (binding.IsBound && !isPaused) {
      return RenderCollapsibleScopePickerHtml({
        ItemKey: itemKey,
        AllowedScopes: binding.AllowedScopes,
        AvailableScopes: availableScopes,
        Expanded: this.expandedKeys.has(itemKey),
        HasInvalidScopes: Boolean(binding.HasInvalidScopes),
      });
    }
    if (binding.IsBound && isPaused && availableScopes.length > 0) {
      if (binding.HasInvalidScopes) {
        return '<div class="mj-ca-scope-bar"><span class="mj-ca-paused-note">Access is paused — stored scopes are invalid and must be reset after resuming.</span></div>';
      }
      const visibleCount = ProjectVisibleScopes(binding.AllowedScopes, availableScopes).length;
      return `<div class="mj-ca-scope-bar"><span class="mj-ca-paused-note">Access is paused — resume to restore ${visibleCount} of ${availableScopes.length} scopes.</span></div>`;
    }
    return '';
  }

  private renderFooter(snapshot: BatcherStatusSnapshot): void {
    const pct = ComputeProgressBarPercent(snapshot);
    this.progressFillEl.style.width = `${pct}%`;
    UpdateDrawerSaveStatusDom(this.footerStatusEl, this.liveAnnouncerEl, snapshot, this.drawerEl);
    const shouldDisableDone = snapshot.Status === 'saving';
    if (shouldDisableDone && document.activeElement === this.doneBtnEl) {
      this.drawerEl.focus({ preventScroll: true });
    }
    this.doneBtnEl.disabled = shouldDisableDone;
  }

  private handleBodyClick(ev: MouseEvent): void {
    const btn = (ev.target as HTMLElement).closest<HTMLElement>('[data-mj-ca-action]');
    if (!btn || btn.tagName === 'INPUT') {
      return;
    }

    const action = btn.dataset['mjCaAction'];
    const key = btn.dataset['mjCaKey'] ?? '';
    const kind = parseTargetKind(btn.dataset['mjCaKind']);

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
    kind: BindingTargetKind,
  ): void {
    if (action === 'bind' && key) {
      this.expandedKeys.add(key);
      this.mutateAndRender((draft) => this.applySingleBind(draft, key));
      return;
    }
    if (action === 'unbind' && key) {
      this.expandedKeys.delete(key);
      this.sessionBoundOtherKeys.delete(key);
      this.sessionBoundAppKeys.delete(key);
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
          entry.HasInvalidScopes = false;
        }
      });
      return;
    }
    if (action === 'unselect-all-scopes' && key) {
      this.mutateAndRender((draft) => {
        const entry = draft.get(key);
        if (entry && entry.IsBound) {
          entry.AllowedScopes = UnselectAllScopes();
          entry.HasInvalidScopes = false;
        }
      });
      return;
    }
    this.applyBulkMutation(action, kind);
  }

  private applySingleBind(draft: Map<string, BatchableBindingEntry>, key: string): void {
    const entry = draft.get(key);
    if (!entry) {
      return;
    }
    const committed = this.batcher.GetCommittedEntry(key);
    entry.IsBound = true;
    entry.IsEnabled = true;
    // If re-binding an entry that was already bound in the committed baseline before flush,
    // restore its committed scope configuration instead of silently widening custom scopes to null.
    if (committed?.IsBound) {
      entry.AllowedScopes = committed.AllowedScopes === null ? null : [...committed.AllowedScopes];
      entry.HasInvalidScopes = Boolean(committed.HasInvalidScopes);
    } else {
      entry.AllowedScopes = SelectAllScopes();
      entry.HasInvalidScopes = false;
    }
  }

  private applyBulkMutation(action: string | undefined, kind: BindingTargetKind): void {
    const bindingsMap = this.getDraftTargetBindingsMap();
    if (action === 'pause-all-bound' || action === 'unbind-all-bound') {
      this.applyBoundBulkAction(action, kind, bindingsMap);
      return;
    }
    if (
      action === 'bind-recommended' ||
      action === 'bind-all-visible-other' ||
      action === 'unbind-all-visible-other'
    ) {
      this.applyAgentTierBulkAction(action, bindingsMap);
      return;
    }
    if (action === 'bind-all-visible-apps' || action === 'unbind-all-visible-apps') {
      this.applyAppTierBulkAction(action, bindingsMap);
    }
  }

  private applyBoundBulkAction(
    action: 'pause-all-bound' | 'unbind-all-bound',
    kind: BindingTargetKind,
    bindingsMap: Map<string, TargetBindingState>,
  ): void {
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
          const entry = draft.get(this.scopedKeyFor(item.Target.Kind, item.Target.Id));
          if (entry) {
            entry.IsEnabled = allPaused;
          }
        }
      });
    } else {
      this.unbindItems(visibleBound);
    }
  }

  private applyAgentTierBulkAction(
    action: 'bind-recommended' | 'bind-all-visible-other' | 'unbind-all-visible-other',
    bindingsMap: Map<string, TargetBindingState>,
  ): void {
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
      this.bindItems(grouped.Other, this.sessionBoundOtherKeys);
    } else {
      const addedFromOther = grouped.Bound.filter((item) =>
        this.sessionBoundOtherKeys.has(this.scopedKeyFor(item.Target.Kind, item.Target.Id)),
      );
      this.unbindItems(addedFromOther);
    }
  }

  private applyAppTierBulkAction(
    action: 'bind-all-visible-apps' | 'unbind-all-visible-apps',
    bindingsMap: Map<string, TargetBindingState>,
  ): void {
    const grouped = GroupDrawerApplications({
      Applications: this.options.Applications,
      BindingsByKey: bindingsMap,
      SearchQuery: this.searchQuery,
    });
    if (action === 'bind-all-visible-apps') {
      this.bindItems(grouped.Available, this.sessionBoundAppKeys);
    } else {
      const addedFromAvailable = grouped.Bound.filter((item) =>
        this.sessionBoundAppKeys.has(this.scopedKeyFor(item.Target.Kind, item.Target.Id)),
      );
      this.unbindItems(addedFromAvailable);
    }
  }

  private bindItems(items: readonly DrawerTargetItemView[], trackIn?: Set<string>): void {
    if (items.length === 0) {
      return;
    }
    this.mutateAndRender((draft) => {
      for (const item of items) {
        const k = this.scopedKeyFor(item.Target.Kind, item.Target.Id);
        this.applySingleBind(draft, k);
        trackIn?.add(k);
      }
    });
  }

  private unbindItems(items: readonly DrawerTargetItemView[]): void {
    if (items.length === 0) {
      return;
    }
    this.mutateAndRender((draft) => {
      for (const item of items) {
        const k = this.scopedKeyFor(item.Target.Kind, item.Target.Id);
        this.expandedKeys.delete(k);
        this.sessionBoundOtherKeys.delete(k);
        this.sessionBoundAppKeys.delete(k);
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
        const committed = this.batcher.GetCommittedEntry(key);
        const allowCollapseToAll =
          !committed || (!committed.HasInvalidScopes && committed.AllowedScopes === null);
        const baseScopes = entry.HasInvalidScopes ? [] : entry.AllowedScopes;
        entry.AllowedScopes = ToggleScopeSelection(
          baseScopes,
          scope,
          availableScopes,
          allowCollapseToAll,
        );
        entry.HasInvalidScopes = false;
      }
    });
  }

  private mutateAndRender(mutator: (draft: Map<string, BatchableBindingEntry>) => void): void {
    this.batcher.Mutate(mutator);
    this.renderHeader();
    this.renderBody();
  }
}
