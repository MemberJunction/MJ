/**
 * L1 Single-Source-of-Truth DOM Controller: `MJAgentConnectedAccountsController`.
 *
 * Renders the redesigned `Connected Accounts for <AgentName>` view with:
 * - Header card with live 2.0s debounced save status pill (zero inline green banner!)
 * - Top 2.5px debounce progress bar + `Bind All (N)` / `Unbind All` actions
 * - Per-account cards with provider emblem, status pill, Bind/Unbind button
 * - 3-column responsive scope grid with `Select all` / `Unselect all`
 */

import {
  ConnectedAccountBindingsBatcher,
  DEFAULT_BINDINGS_DEBOUNCE_MS,
  type BatchableBindingEntry,
  type BatcherTimerAdapter,
} from '../batcher.js';
import { BuildTargetBindingKey, IdsEqual } from '../id-compare.js';
import {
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
  RenderAgentSavePillHtml,
  RenderScopeGridHtml,
  RenderPreservingScrollAndFocus,
  RenderScopeSummaryBadgeHtml,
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
}

/** Public view state snapshot exposed for testing and host inspection. */
export interface MJAgentConnectedAccountsState {
  AgentId: string;
  AgentName: string;
  BoundCount: number;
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
    this.options = { ...this.options, ...nextOptions };
    const agentChanged = !IdsEqual(prevAgentId, this.options.AgentId);

    if (agentChanged) {
      this.lastAgentId = this.options.AgentId;
      this.batcher.SyncBaseline(this.buildBatchEntries(this.options), true);
    } else {
      this.batcher.SyncBaseline(this.buildBatchEntries(this.options), false);
    }
    this.renderAll();
  }

  /** Immediately commits all pending edits in one batched request. */
  public async FlushNow(): Promise<boolean> {
    return this.batcher.FlushNow();
  }

  /** Reverts all unsaved edits back to the last committed baseline. */
  public UndoPending(): void {
    this.batcher.UndoPending();
    this.renderAll();
  }

  /** Returns the current panel state & batcher snapshot. */
  public GetState(): MJAgentConnectedAccountsState {
    let boundCount = 0;
    for (const [, entry] of this.batcher.GetDraftMap()) {
      if (entry.IsBound && entry.IsEnabled) {
        boundCount += 1;
      }
    }
    return {
      AgentId: this.options.AgentId,
      AgentName: this.options.AgentName,
      BoundCount: boundCount,
      TotalCount: this.options.Rows.length,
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

  private buildBatchEntries(
    options: MJAgentConnectedAccountsOptions,
  ): BatchableBindingEntry[] {
    return options.Rows.map((row) => ({
      Key: BuildTargetBindingKey('account', row.Account.AccountId),
      Kind: 'agent',
      AccountId: row.Account.AccountId,
      TargetId: options.AgentId,
      BindingId: row.BindingId,
      IsBound: row.IsBound && row.IsEnabled,
      IsEnabled: true,
      AllowedScopes: row.AllowedScopes,
      AvailableScopes: row.Account.AvailableScopes,
    }));
  }

  private buildShell(): void {
    this.container.innerHTML = '';

    this.rootEl = document.createElement('div');
    this.rootEl.className = 'mj-ca-agent-panel';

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
    this.savePillHostEl.setAttribute('aria-live', 'polite');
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
    toolbarRight.append(this.savePillHostEl, bulkActions);
    toolbarEl.append(progressTrack, toolbarLeft, toolbarRight);

    this.errorHostEl = document.createElement('div');
    this.listEl = document.createElement('div');
    this.listEl.className = 'mj-ca-agent-list';
    this.listEl.addEventListener('click', (ev) => this.handleListClick(ev));
    this.listEl.addEventListener('change', (ev) => this.handleListChange(ev));

    this.rootEl.append(toolbarEl, this.errorHostEl, this.listEl);
    this.container.appendChild(this.rootEl);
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
    const total = this.options.Rows.length;
    let boundCount = 0;
    for (const [, entry] of this.batcher.GetDraftMap()) {
      if (entry.IsBound) {
        boundCount += 1;
      }
    }
    this.bindAllBtnEl.textContent = `Bind All (${total})`;
    this.bindAllBtnEl.disabled = Boolean(this.options.IsLoading) || total === 0 || boundCount === total;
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
    this.savePillHostEl.innerHTML = RenderAgentSavePillHtml(snapshot);
  }

  private renderList(): void {
    if (this.options.IsLoading) {
      this.listEl.innerHTML = `
        <div class="mj-ca-state-box">
          <span class="mj-ca-spinner" aria-hidden="true"></span>
          <p class="mj-ca-state-box__desc">Loading connected accounts…</p>
        </div>
      `;
      return;
    }

    if (this.options.Rows.length === 0) {
      const manageBtnHtml = this.options.OnOpenConnectedAccounts
        ? `<button type="button" class="mj-ca-btn mj-ca-btn--primary mj-ca-btn--sm" data-mj-ca-action="open-accounts">Manage My Connected Accounts</button>`
        : '';
      this.listEl.innerHTML = `
        <div class="mj-ca-state-box">
          <h4 class="mj-ca-state-box__title">No connected accounts yet</h4>
          <p class="mj-ca-state-box__desc">Connect Microsoft 365, Google Workspace, Slack, or Zoom in My Connected Accounts first, then grant access here.</p>
          ${manageBtnHtml}
        </div>
      `;
      return;
    }

    const agentLabel = this.options.AgentName?.trim() || 'Agent';
    RenderPreservingScrollAndFocus(this.listEl, () => {
      this.listEl.innerHTML = this.options.Rows.map((row) =>
        this.renderAccountCardHtml(row, agentLabel),
      ).join('');
    });
  }

  private renderAccountCardHtml(row: AgentAccountBindingRow, agentLabel: string): string {
    const key = BuildTargetBindingKey('account', row.Account.AccountId);
    const entry = this.batcher.GetDraftEntry(key);
    const isBound = entry ? entry.IsBound : row.IsBound && row.IsEnabled;
    const allowedScopes = entry ? entry.AllowedScopes : row.AllowedScopes;
    const availableScopes = row.Account.AvailableScopes;

    const scopesHtml =
      isBound && availableScopes.length > 0
        ? this.renderAccountScopesHtml(key, allowedScopes, availableScopes)
        : '';

    const controlsHtml = isBound
      ? `
        <span class="mj-ca-pill mj-ca-pill--success"><span class="mj-ca-status-dot" aria-hidden="true"></span>Bound</span>
        <button type="button" class="mj-ca-btn mj-ca-btn--outline mj-ca-btn--sm" data-mj-ca-action="unbind" data-mj-ca-key="${EscapeHtml(key)}">Unbind</button>
      `
      : `
        <span class="mj-ca-pill mj-ca-pill--muted">Not bound</span>
        <button type="button" class="mj-ca-btn mj-ca-btn--primary mj-ca-btn--sm" data-mj-ca-action="bind" data-mj-ca-key="${EscapeHtml(key)}">Bind to ${EscapeHtml(agentLabel)}</button>
      `;

    return `
      <article class="mj-ca-agent-card ${isBound ? 'is-bound' : ''}" data-mj-ca-account-key="${EscapeHtml(key)}">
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

  private renderAccountScopesHtml(
    key: string,
    allowedScopes: readonly string[] | null,
    availableScopes: readonly AgentAccountBindingRow['Account']['AvailableScopes'][number][],
  ): string {
    const summary = SummarizeScopeSelection(allowedScopes, availableScopes);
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
        ${RenderScopeGridHtml({ ItemKey: key, AllowedScopes: allowedScopes, AvailableScopes: availableScopes, WideGrid: true })}
      </div>
    `;
  }

  private bindAllAccounts(): void {
    this.mutateAndRender((draft) => {
      for (const [, entry] of draft) {
        if (!entry.IsBound) {
          entry.IsBound = true;
          entry.IsEnabled = true;
          entry.AllowedScopes = SelectAllScopes();
        }
      }
    });
  }

  private unbindAllAccounts(): void {
    this.mutateAndRender((draft) => {
      for (const [, entry] of draft) {
        entry.IsBound = false;
      }
    });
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
      this.mutateAndRender((draft) => {
        const entry = draft.get(key);
        if (entry) {
          entry.IsBound = true;
          entry.IsEnabled = true;
          entry.AllowedScopes = SelectAllScopes();
        }
      });
    } else if (action === 'unbind') {
      this.mutateAndRender((draft) => {
        const entry = draft.get(key);
        if (entry) {
          entry.IsBound = false;
        }
      });
    } else if (action === 'select-all-scopes') {
      this.mutateAndRender((draft) => {
        const entry = draft.get(key);
        if (entry && entry.IsBound) {
          entry.AllowedScopes = SelectAllScopes();
        }
      });
    } else if (action === 'unselect-all-scopes') {
      this.mutateAndRender((draft) => {
        const entry = draft.get(key);
        if (entry && entry.IsBound) {
          entry.AllowedScopes = UnselectAllScopes();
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
        entry.AllowedScopes = ToggleScopeSelection(
          entry.AllowedScopes,
          scope,
          entry.AvailableScopes,
        );
      }
    });
  }

  private mutateAndRender(mutator: (draft: Map<string, BatchableBindingEntry>) => void): void {
    this.batcher.Mutate(mutator);
    this.renderToolbarCounts();
    this.renderList();
  }
}
