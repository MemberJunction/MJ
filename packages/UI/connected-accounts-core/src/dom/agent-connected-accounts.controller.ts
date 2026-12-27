/**
 * L1 Single-Source-of-Truth DOM Controller: `MJAgentConnectedAccountsController`.
 *
 * Renders the redesigned `Connected Accounts for <AgentName>` view with:
 * - Header card with zero-churn live 2.0s debounced save status pill (zero inline green banner!)
 * - Top 2.5px debounce progress bar + `Bind All (N)` / `Unbind All` actions
 * - Per-account cards with full Active / Paused / Not bound states (Pause / Resume / Unbind / Bind)
 * - 3-column responsive scope grid with `Select all` / `Unselect all` & invalid-scopes repair
 */

import {
  ConnectedAccountBindingsBatcher,
  DEFAULT_BINDINGS_DEBOUNCE_MS,
  DispatchOrphanedBatchCommit,
  type BatchableBindingEntry,
  type BatcherTimerAdapter,
  type OrphanedCommitErrorInfo,
} from '../batcher.js';
import { BuildScopedBindingKey, IdsEqual } from '../id-compare.js';
import {
  BuildDisplayScopeCatalog,
  ProjectVisibleScopes,
  SelectAllScopes,
  SummarizeScopeSelection,
  ToggleScopeSelection,
  UnselectAllScopes,
} from '../scopes.js';
import type {
  AgentAccountBindingRow,
  BatchCommitResult,
  BatcherStatusSnapshot,
  BindingChangeOperation,
} from '../types.js';
import { EscapeHtml, ICON_PLUG_SVG, RenderProviderEmblemHtml } from './icons.js';
import {
  ComputeProgressBarPercent,
  RenderInvalidScopesNoticeHtml,
  RenderPreservingScrollAndFocus,
  RenderScopeGridHtml,
  RenderScopeSummaryBadgeHtml,
  UpdateAgentSavePillDom,
} from './render-helpers.js';

/** Configuration passed to {@link MJAgentConnectedAccountsController}. */
export interface MJAgentConnectedAccountsOptions {
  AgentId: string;
  AgentName: string;
  Rows: readonly AgentAccountBindingRow[];
  IsLoading?: boolean;
  ErrorMessage?: string | null;
  DebounceMs?: number;
  Timers?: Partial<BatcherTimerAdapter>;
  OnCommitBatch: (
    operations: readonly BindingChangeOperation[],
  ) => Promise<BatchCommitResult | void>;
  OnOpenConnectedAccounts?: () => void;
  OnStatusChange?: (snapshot: BatcherStatusSnapshot) => void;
  OnAfterCommit?: (info: {
    SavedChangeCount: number;
    OperationCount: number;
    Operations: readonly BindingChangeOperation[];
  }) => void;
  OnOrphanedCommitError?: (info: OrphanedCommitErrorInfo) => void;
}

/** Public view state snapshot exposed for testing and host inspection. */
export interface MJAgentConnectedAccountsState {
  AgentId: string;
  AgentName: string;
  BoundCount: number;
  ActiveBoundCount: number;
  TotalCount: number;
  Batcher: BatcherStatusSnapshot;
}

/**
 * Pure L1 framework-agnostic DOM controller for the `Connected Accounts for <Agent>` panel.
 * Mounted directly by Angular (`AgentConnectedAccountsPanelComponent`) and React (`<MJAgentConnectedAccountsPanel />`).
 */
export class MJAgentConnectedAccountsController {
  private readonly container: HTMLElement;
  private options: MJAgentConnectedAccountsOptions;
  private batcher: ConnectedAccountBindingsBatcher;
  private lastAgentId: string;
  private destroyed = false;

  private rootEl!: HTMLDivElement;
  private progressFillEl!: HTMLDivElement;
  private headingTextEl!: HTMLSpanElement;
  private subtitleEl!: HTMLParagraphElement;
  private savePillHostEl!: HTMLDivElement;
  private liveAnnouncerEl!: HTMLSpanElement;
  private bindAllBtnEl!: HTMLButtonElement;
  private unbindAllBtnEl!: HTMLButtonElement;
  private errorHostEl!: HTMLDivElement;
  private listEl!: HTMLDivElement;

  constructor(container: HTMLElement, options: MJAgentConnectedAccountsOptions) {
    this.container = container;
    this.options = options;
    this.lastAgentId = options.AgentId;
    this.batcher = this.createBatcher(options);

    this.buildShell();
    this.renderAll();
  }

  /** Updates panel inputs without dropping scroll position or active unsaved drafts. */
  public Update(nextOptions: Partial<MJAgentConnectedAccountsOptions>): void {
    if (this.destroyed) {
      return;
    }
    const prevAgentId = this.lastAgentId;
    const prevCommitHandler = this.options.OnCommitBatch;
    const prevOrphanErrorHandler = this.options.OnOrphanedCommitError;
    if (nextOptions.DebounceMs !== undefined) {
      this.batcher.SetDebounceMs(nextOptions.DebounceMs);
    }

    this.options = { ...this.options, ...nextOptions };
    const agentChanged = !IdsEqual(prevAgentId, this.options.AgentId);

    if (agentChanged) {
      const allPending = this.batcher.GetPendingOperations();
      const extraOps = this.batcher.GetPendingOperationsBeyondInFlight();
      const inFlight = this.batcher.GetActiveFlushPromise();
      if (prevAgentId && (inFlight || extraOps.length > 0)) {
        void DispatchOrphanedBatchCommit({
          CommitFn: prevCommitHandler,
          InFlightPromise: inFlight,
          AllPendingOperations: allPending,
          ExtraOperations: extraOps,
          OnError: this.options.OnOrphanedCommitError ?? prevOrphanErrorHandler,
        });
      }
      this.lastAgentId = this.options.AgentId;
      this.batcher.SyncBaseline(this.buildBatchEntries(this.options), true);
    } else {
      this.batcher.SyncBaseline(this.buildBatchEntries(this.options), false);
    }
    this.renderAll();
  }

  /** Immediately commits all pending edits (draining any edits made mid-save). */
  public async FlushNow(): Promise<boolean> {
    return this.batcher.FlushAllPending();
  }

  /** Reverts all unsaved edits back to the last committed baseline. */
  public UndoPending(): void {
    this.batcher.UndoPending();
    this.renderAll();
  }

  /** Returns the current panel state & batcher snapshot. */
  public GetState(): MJAgentConnectedAccountsState {
    let boundCount = 0;
    let activeBoundCount = 0;
    for (const [, entry] of this.batcher.GetDraftMap()) {
      if (entry.IsBound) {
        boundCount += 1;
        if (entry.IsEnabled) {
          activeBoundCount += 1;
        }
      }
    }
    return {
      AgentId: this.options.AgentId,
      AgentName: this.options.AgentName,
      BoundCount: boundCount,
      ActiveBoundCount: activeBoundCount,
      TotalCount: this.getRowsForAgent().length,
      Batcher: this.batcher.GetSnapshot(),
    };
  }

  /** Cancels timers and removes controller DOM cleanly. */
  public Destroy(): void {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;
    this.batcher.Destroy();
    this.container.innerHTML = '';
  }

  private createBatcher(
    options: MJAgentConnectedAccountsOptions,
  ): ConnectedAccountBindingsBatcher {
    return new ConnectedAccountBindingsBatcher({
      InitialEntries: this.buildBatchEntries(options),
      DebounceMs: options.DebounceMs ?? DEFAULT_BINDINGS_DEBOUNCE_MS,
      Timers: options.Timers,
      OnCommit: (ops) => this.options.OnCommitBatch(ops),
      OnStatusChange: (snapshot) => {
        this.renderSavePill(snapshot);
        this.options.OnStatusChange?.(snapshot);
      },
      OnAfterCommit: (info) => {
        this.renderToolbarCounts();
        this.renderList();
        this.options.OnAfterCommit?.(info);
      },
    });
  }

  private scopedKeyFor(accountId: string, agentId = this.options.AgentId): string {
    return BuildScopedBindingKey(accountId, 'agent', agentId);
  }

  /** Returns rows valid for the current `AgentId`, dropping any rows tagged for a different agent. */
  private getRowsForAgent(
    options: MJAgentConnectedAccountsOptions = this.options,
  ): AgentAccountBindingRow[] {
    if (!options.AgentId) {
      return [...options.Rows];
    }
    return options.Rows.filter(
      (row) => !row.AgentId || IdsEqual(row.AgentId, options.AgentId),
    );
  }

  private buildBatchEntries(
    options: MJAgentConnectedAccountsOptions,
  ): BatchableBindingEntry[] {
    return this.getRowsForAgent(options).map((row) => ({
      Key: this.scopedKeyFor(row.Account.AccountId, options.AgentId),
      Kind: 'agent',
      AccountId: row.Account.AccountId,
      TargetId: options.AgentId,
      BindingId: row.BindingId,
      IsBound: row.IsBound,
      IsEnabled: row.IsBound ? row.IsEnabled : true,
      AllowedScopes: row.AllowedScopes,
      HasInvalidScopes: Boolean(row.HasInvalidScopes),
      AvailableScopes: row.Account.AvailableScopes,
    }));
  }

  private buildShell(): void {
    this.container.innerHTML = '';

    this.rootEl = document.createElement('div');
    this.rootEl.className = 'mj-ca-agent-panel';
    this.rootEl.tabIndex = -1;

    const toolbarEl = this.buildToolbarEl();

    this.errorHostEl = document.createElement('div');
    this.listEl = document.createElement('div');
    this.listEl.className = 'mj-ca-agent-list';
    this.listEl.addEventListener('click', (ev) => this.handleListClick(ev));
    this.listEl.addEventListener('change', (ev) => this.handleListChange(ev));

    this.rootEl.append(toolbarEl, this.errorHostEl, this.listEl);
    this.container.appendChild(this.rootEl);
  }

  private buildToolbarEl(): HTMLDivElement {
    const toolbarEl = document.createElement('div');
    toolbarEl.className = 'mj-ca-agent-toolbar';

    const progressTrack = document.createElement('div');
    progressTrack.className = 'mj-ca-progress-track';
    progressTrack.setAttribute('aria-hidden', 'true');
    this.progressFillEl = document.createElement('div');
    this.progressFillEl.className = 'mj-ca-progress-fill';
    progressTrack.appendChild(this.progressFillEl);

    const toolbarLeft = document.createElement('div');
    toolbarLeft.className = 'mj-ca-agent-toolbar-left';

    const heading = document.createElement('h3');
    heading.className = 'mj-ca-agent-heading';
    const headingIcon = document.createElement('span');
    headingIcon.className = 'mj-ca-agent-heading-icon';
    headingIcon.innerHTML = ICON_PLUG_SVG;
    this.headingTextEl = document.createElement('span');
    heading.append(headingIcon, this.headingTextEl);

    this.subtitleEl = document.createElement('p');
    this.subtitleEl.className = 'mj-ca-agent-sub';
    toolbarLeft.append(heading, this.subtitleEl);

    const toolbarRight = document.createElement('div');
    toolbarRight.className = 'mj-ca-agent-toolbar-right';

    this.savePillHostEl = document.createElement('div');
    this.savePillHostEl.addEventListener('click', (ev) => {
      const btn = (ev.target as HTMLElement).closest<HTMLElement>('[data-mj-ca-action]');
      if (!btn) {
        return;
      }
      if (btn.dataset['mjCaAction'] === 'save-now') {
        void this.FlushNow();
      } else if (btn.dataset['mjCaAction'] === 'undo-pending') {
        this.UndoPending();
      }
    });

    this.liveAnnouncerEl = document.createElement('span');
    this.liveAnnouncerEl.className = 'mj-ca-sr-only';
    this.liveAnnouncerEl.setAttribute('aria-live', 'polite');
    this.liveAnnouncerEl.setAttribute('aria-atomic', 'true');

    const bulkActions = document.createElement('div');
    bulkActions.className = 'mj-ca-agent-bulk-actions';

    this.bindAllBtnEl = document.createElement('button');
    this.bindAllBtnEl.type = 'button';
    this.bindAllBtnEl.className = 'mj-ca-btn mj-ca-btn--outline mj-ca-btn--sm';
    this.bindAllBtnEl.addEventListener('click', () => this.bindAllAccounts());

    this.unbindAllBtnEl = document.createElement('button');
    this.unbindAllBtnEl.type = 'button';
    this.unbindAllBtnEl.className = 'mj-ca-btn mj-ca-btn--outline-danger mj-ca-btn--sm';
    this.unbindAllBtnEl.textContent = 'Unbind All';
    this.unbindAllBtnEl.addEventListener('click', () => this.unbindAllAccounts());

    bulkActions.append(this.bindAllBtnEl, this.unbindAllBtnEl);
    toolbarRight.append(this.savePillHostEl, this.liveAnnouncerEl, bulkActions);
    toolbarEl.append(progressTrack, toolbarLeft, toolbarRight);
    return toolbarEl;
  }

  private renderAll(): void {
    const agentLabel = this.options.AgentName?.trim() || 'this agent';
    this.headingTextEl.textContent = `Connected Accounts for ${agentLabel}`;
    this.subtitleEl.textContent = `Choose which of your connected accounts ${agentLabel} can access and narrow permitted OAuth scopes.`;

    this.renderToolbarCounts();
    this.renderErrorBanner();
    this.renderList();
    this.renderSavePill(this.batcher.GetSnapshot());
  }

  private renderToolbarCounts(): void {
    const validRows = this.getRowsForAgent();
    const total = validRows.length;
    let boundCount = 0;
    let activeBoundCount = 0;
    for (const [, entry] of this.batcher.GetDraftMap()) {
      if (entry.IsBound) {
        boundCount += 1;
        if (entry.IsEnabled) {
          activeBoundCount += 1;
        }
      }
    }
    this.bindAllBtnEl.textContent = `Bind All (${total})`;
    this.bindAllBtnEl.disabled =
      Boolean(this.options.IsLoading) || total === 0 || activeBoundCount === total;
    this.unbindAllBtnEl.disabled = Boolean(this.options.IsLoading) || boundCount === 0;
  }

  private renderErrorBanner(): void {
    if (!this.options.ErrorMessage) {
      this.errorHostEl.innerHTML = '';
      return;
    }
    this.errorHostEl.innerHTML = `
      <div class="mj-ca-error-banner" role="alert">
        <span>${EscapeHtml(this.options.ErrorMessage)}</span>
      </div>
    `;
  }

  private renderSavePill(snapshot: BatcherStatusSnapshot): void {
    const pct = ComputeProgressBarPercent(snapshot);
    this.progressFillEl.style.width = `${pct}%`;
    UpdateAgentSavePillDom(this.savePillHostEl, this.liveAnnouncerEl, snapshot, this.rootEl);
  }

  private renderList(): void {
    const hadFocusInList =
      document.activeElement instanceof HTMLElement && this.listEl.contains(document.activeElement);

    if (this.options.IsLoading) {
      this.listEl.innerHTML = `
        <div class="mj-ca-state-box">
          <span class="mj-ca-spinner" aria-hidden="true"></span>
          <p class="mj-ca-state-box__desc">Loading connected accounts…</p>
        </div>
      `;
      if (hadFocusInList) {
        this.rootEl.focus({ preventScroll: true });
      }
      return;
    }

    const validRows = this.getRowsForAgent();
    if (validRows.length === 0) {
      const manageBtnHtml = this.options.OnOpenConnectedAccounts
        ? '<button type="button" class="mj-ca-btn mj-ca-btn--primary mj-ca-btn--sm" data-mj-ca-action="open-accounts">Manage My Connected Accounts</button>'
        : '';
      this.listEl.innerHTML = `
        <div class="mj-ca-state-box">
          <h4 class="mj-ca-state-box__title">No connected accounts yet</h4>
          <p class="mj-ca-state-box__desc">Connect Microsoft 365, Google Workspace, Slack, or Zoom in My Connected Accounts first, then grant access here.</p>
          ${manageBtnHtml}
        </div>
      `;
      if (hadFocusInList) {
        const manageBtn = this.listEl.querySelector<HTMLElement>('button:not([disabled])');
        (manageBtn ?? this.rootEl).focus({ preventScroll: true });
      }
      return;
    }

    const agentLabel = this.options.AgentName?.trim() || 'Agent';
    RenderPreservingScrollAndFocus(
      this.listEl,
      () => {
        this.listEl.innerHTML = validRows
          .map((row) => this.renderAccountCardHtml(row, agentLabel))
          .join('');
      },
      this.rootEl,
    );
  }

  private renderAccountCardHtml(row: AgentAccountBindingRow, agentLabel: string): string {
    const key = this.scopedKeyFor(row.Account.AccountId);
    const entry = this.batcher.GetDraftEntry(key);
    const isBound = entry ? entry.IsBound : row.IsBound;
    const isEnabled = entry ? entry.IsEnabled : row.IsEnabled;
    const isPaused = isBound && !isEnabled;
    const allowedScopes = entry ? entry.AllowedScopes : row.AllowedScopes;
    const hasInvalidScopes = entry ? Boolean(entry.HasInvalidScopes) : Boolean(row.HasInvalidScopes);
    const availableScopes = row.Account.AvailableScopes;

    const cardStateClass = isBound ? (isPaused ? 'is-paused' : 'is-bound') : '';
    const controlsHtml = this.renderCardControlsHtml(
      key,
      isBound,
      isPaused,
      hasInvalidScopes,
      agentLabel,
    );
    const scopesHtml = this.renderCardScopesHtml(
      key,
      isBound,
      isPaused,
      allowedScopes,
      availableScopes,
      hasInvalidScopes,
    );

    return `
      <article class="mj-ca-agent-card ${cardStateClass}" data-mj-ca-card-key="${EscapeHtml(key)}" data-mj-ca-account-key="${EscapeHtml(key)}">
        <div class="mj-ca-agent-card-head">
          <div class="mj-ca-agent-card-info">
            ${RenderProviderEmblemHtml(row.Account, true)}
            <div>
              <div class="mj-ca-card-name-row">
                <span class="mj-ca-agent-card-name">${EscapeHtml(row.Account.ProviderName)}</span>
                ${row.Account.Label ? `<span class="mj-ca-pill mj-ca-pill--info">${EscapeHtml(row.Account.Label)}</span>` : ''}
              </div>
              ${row.Account.IdentitySummary ? `<div class="mj-ca-card-sub">${EscapeHtml(row.Account.IdentitySummary)}</div>` : ''}
            </div>
          </div>
          <div class="mj-ca-agent-card-controls">${controlsHtml}</div>
        </div>
        ${scopesHtml}
      </article>
    `;
  }

  private renderCardControlsHtml(
    key: string,
    isBound: boolean,
    isPaused: boolean,
    hasInvalidScopes: boolean,
    agentLabel: string,
  ): string {
    if (!isBound) {
      return `
        <span class="mj-ca-pill mj-ca-pill--muted">Not bound</span>
        <button type="button" class="mj-ca-btn mj-ca-btn--primary mj-ca-btn--sm" data-mj-ca-action="bind" data-mj-ca-key="${EscapeHtml(key)}">Bind to ${EscapeHtml(agentLabel)}</button>
      `;
    }
    const statusPill = hasInvalidScopes
      ? '<span class="mj-ca-pill mj-ca-pill--error"><span class="mj-ca-status-dot" aria-hidden="true"></span>Denied</span>'
      : isPaused
        ? '<span class="mj-ca-pill mj-ca-pill--warning"><span class="mj-ca-status-dot" aria-hidden="true"></span>Paused</span>'
        : '<span class="mj-ca-pill mj-ca-pill--success"><span class="mj-ca-status-dot" aria-hidden="true"></span>Bound</span>';

    return `
      ${statusPill}
      <button type="button" class="mj-ca-btn mj-ca-btn--ghost mj-ca-btn--sm" data-mj-ca-action="toggle-pause" data-mj-ca-key="${EscapeHtml(key)}">${isPaused ? 'Resume' : 'Pause'}</button>
      <button type="button" class="mj-ca-btn mj-ca-btn--outline mj-ca-btn--sm" data-mj-ca-action="unbind" data-mj-ca-key="${EscapeHtml(key)}">Unbind</button>
    `;
  }

  private renderCardScopesHtml(
    key: string,
    isBound: boolean,
    isPaused: boolean,
    allowedScopes: readonly string[] | null,
    availableScopes: readonly AgentAccountBindingRow['Account']['AvailableScopes'][number][],
    hasInvalidScopes: boolean,
  ): string {
    if (!isBound) {
      return '';
    }
    if (isPaused) {
      if (hasInvalidScopes) {
        return '<div class="mj-ca-agent-scope-strip"><span class="mj-ca-paused-note">Access is paused — stored scopes are invalid and must be reset after resuming.</span></div>';
      }
      if (availableScopes.length > 0) {
        const visibleCount = ProjectVisibleScopes(allowedScopes, availableScopes).length;
        return `<div class="mj-ca-agent-scope-strip"><span class="mj-ca-paused-note">Access is paused — resume to restore ${visibleCount} of ${availableScopes.length} scopes.</span></div>`;
      }
      return '<div class="mj-ca-agent-scope-strip"><span class="mj-ca-paused-note">Access is paused — click Resume to restore access.</span></div>';
    }

    const displayCatalog = BuildDisplayScopeCatalog(
      hasInvalidScopes ? null : allowedScopes,
      availableScopes,
    );
    const hasRestrictedWithoutCatalog =
      displayCatalog.length === 0 && (hasInvalidScopes || allowedScopes !== null);
    if (displayCatalog.length === 0 && !hasRestrictedWithoutCatalog) {
      return '';
    }

    const summary = SummarizeScopeSelection(allowedScopes, availableScopes, hasInvalidScopes);
    const invalidBanner = hasInvalidScopes ? RenderInvalidScopesNoticeHtml(key) : '';
    if (displayCatalog.length === 0) {
      return `
        <div class="mj-ca-agent-scope-strip">
          ${invalidBanner || `<div class="mj-ca-agent-scope-head">
            <span class="mj-ca-paused-note">Custom scope restriction active on an account with no listed scopes — access is denied.</span>
            <button type="button" class="mj-ca-btn mj-ca-btn--link" data-mj-ca-action="select-all-scopes" data-mj-ca-key="${EscapeHtml(key)}">Allow all scopes</button>
          </div>`}
        </div>
      `;
    }

    const allSelected = summary.Mode === 'all';
    const noneSelected = summary.Mode === 'none';

    return `
      <div class="mj-ca-agent-scope-strip">
        <div class="mj-ca-agent-scope-head">
          <div class="mj-ca-agent-scope-title-wrap">
            <span class="mj-ca-agent-scope-title">Allowed Scopes</span>
            ${RenderScopeSummaryBadgeHtml(summary)}
          </div>
          <div class="mj-ca-scope-actions">
            <button type="button" class="mj-ca-btn mj-ca-btn--link" data-mj-ca-action="select-all-scopes" data-mj-ca-key="${EscapeHtml(key)}" ${allSelected ? 'disabled' : ''}>Select all</button>
            <span class="mj-ca-tier-divider" aria-hidden="true"></span>
            <button type="button" class="mj-ca-btn mj-ca-btn--link-muted" data-mj-ca-action="unselect-all-scopes" data-mj-ca-key="${EscapeHtml(key)}" ${noneSelected ? 'disabled' : ''}>Unselect all</button>
          </div>
        </div>
        ${invalidBanner}
        ${RenderScopeGridHtml({ ItemKey: key, AllowedScopes: allowedScopes, AvailableScopes: availableScopes, WideGrid: true, HasInvalidScopes: hasInvalidScopes })}
      </div>
    `;
  }

  private bindAllAccounts(): void {
    this.mutateAndRender((draft) => {
      for (const [key, entry] of draft) {
        if (!entry.IsBound) {
          this.applySingleBind(draft, key);
        } else if (!entry.IsEnabled) {
          // Resume paused bindings without touching their existing scope configuration.
          entry.IsEnabled = true;
        }
      }
    });
  }

  private unbindAllAccounts(): void {
    this.mutateAndRender((draft) => {
      for (const [, entry] of draft) {
        entry.IsBound = false;
        entry.IsEnabled = true;
      }
    });
  }

  private applySingleBind(draft: Map<string, BatchableBindingEntry>, key: string): void {
    const entry = draft.get(key);
    if (!entry) {
      return;
    }
    const committed = this.batcher.GetCommittedEntry(key);
    entry.IsBound = true;
    entry.IsEnabled = true;
    if (committed?.IsBound) {
      entry.AllowedScopes = committed.AllowedScopes === null ? null : [...committed.AllowedScopes];
      entry.HasInvalidScopes = Boolean(committed.HasInvalidScopes);
    } else {
      entry.AllowedScopes = SelectAllScopes();
      entry.HasInvalidScopes = false;
    }
  }

  private handleListClick(ev: MouseEvent): void {
    const btn = (ev.target as HTMLElement).closest<HTMLElement>('[data-mj-ca-action]');
    if (!btn || btn.tagName === 'INPUT') {
      return;
    }
    const action = btn.dataset['mjCaAction'];
    if (action === 'open-accounts') {
      this.options.OnOpenConnectedAccounts?.();
      return;
    }
    const key = btn.dataset['mjCaKey'];
    if (!key) {
      return;
    }

    if (action === 'bind') {
      this.mutateAndRender((draft) => this.applySingleBind(draft, key));
    } else if (action === 'unbind') {
      this.mutateAndRender((draft) => {
        const entry = draft.get(key);
        if (entry) {
          entry.IsBound = false;
          entry.IsEnabled = true;
        }
      });
    } else if (action === 'toggle-pause') {
      this.mutateAndRender((draft) => {
        const entry = draft.get(key);
        if (entry && entry.IsBound) {
          entry.IsEnabled = !entry.IsEnabled;
        }
      });
    } else if (action === 'select-all-scopes') {
      this.mutateAndRender((draft) => {
        const entry = draft.get(key);
        if (entry && entry.IsBound) {
          entry.AllowedScopes = SelectAllScopes();
          entry.HasInvalidScopes = false;
        }
      });
    } else if (action === 'unselect-all-scopes') {
      this.mutateAndRender((draft) => {
        const entry = draft.get(key);
        if (entry && entry.IsBound) {
          entry.AllowedScopes = UnselectAllScopes();
          entry.HasInvalidScopes = false;
        }
      });
    }
  }

  private handleListChange(ev: Event): void {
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
          entry.AvailableScopes,
          allowCollapseToAll,
        );
        entry.HasInvalidScopes = false;
      }
    });
  }

  private mutateAndRender(mutator: (draft: Map<string, BatchableBindingEntry>) => void): void {
    this.batcher.Mutate(mutator);
    this.renderToolbarCounts();
    this.renderList();
  }
}
