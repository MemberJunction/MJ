/**
 * L1 Single-Source-of-Truth DOM Controller: `MJBindingRequestCardController`.
 *
 * Renders the universal Binding Request Card across ALL 3 surface wrappers:
 * - `'inline'` (inside chat message bubbles and app empty states)
 * - `'dialog-body'` (borderless body inside Angular `<mj-dialog>` or React `<MJBindingRequestDialog />`)
 * - `'drawer-header'` (compact request banner pinned above `MJAccessBindingsDrawerController`)
 *
 * Security invariants enforced directly at L1:
 * - Every untrusted text string (`Reason`, `Principal.Name`, `ProviderName`, error text) is
 *   escaped via {@link EscapeHtml} (never raw HTML or Markdown).
 * - Primary approval/OAuth/org-enable clicks enforce `event.isTrusted` when `RequireTrustedClick !== false`.
 * - Elevated scopes (`Send / Write / Delete`) always render with a visible amber risk badge
 *   and can be unchecked by the user before approving.
 * - Cross-principal requests always display a prominent amber warning banner naming the requesting agent.
 */

import {
  ComputeBindingRequestState,
  MAX_BINDING_REQUEST_REASON_LENGTH,
  type BindingRequestCardModel,
  type BindingRequestPhase,
  type BindingRequestPresentation,
  type BindingRequestResolvedState,
  type BindingRequestScopeItemView,
} from '../binding-request.js';
import type { ConnectedAccountDescriptor } from '../types.js';
import {
  EscapeHtml,
  ExtractInitials,
  ICON_ALERT_SVG,
  ICON_CHECK_SVG,
  RenderProviderEmblemHtml,
  SanitizeIconClass,
} from './icons.js';
import { RenderPreservingScrollAndFocus } from './render-helpers.js';

/** Inline arrow icon connecting Principal -> Provider in the card header. */
const ICON_ARROW_RIGHT_SVG =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/></svg>';

/** Inline shield/lock icon for elevated scope badges & cross-principal warning. */
const ICON_SHIELD_ALERT_SVG =
  '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>';

/** Payload passed to `OnPrimaryAction` when the user clicks the primary approval/connect CTA. */
export interface BindingRequestPrimaryActionArgs {
  Phase: BindingRequestPhase;
  NeedsOAuthConsent: boolean;
  SelectedScopes: readonly string[];
  ProviderCode: string;
  AccountTypeId?: string | null;
  ExistingAccountId?: string | null;
  PrincipalId: string;
  PrincipalKind: 'agent' | 'application';
}

/** Optional structured outcome returned by async action callbacks. */
export interface BindingRequestActionOutcome {
  Success: boolean;
  ErrorMessage?: string | null;
  /** Optional updated model applied immediately on success (optimistic/live transition). */
  UpdatedModel?: BindingRequestCardModel;
}

/** Configuration options for {@link MJBindingRequestCardController}. */
export interface MJBindingRequestCardOptions {
  Model: BindingRequestCardModel;
  Presentation?: BindingRequestPresentation;
  ShowManageLink?: boolean;
  ShowCancelButton?: boolean;
  CancelLabel?: string;
  Disabled?: boolean;
  /** When true (default), primary approval/OAuth/org-enable clicks require `event.isTrusted === true`. */
  RequireTrustedClick?: boolean;
  OnPrimaryAction?: (
    args: BindingRequestPrimaryActionArgs,
  ) => Promise<BindingRequestActionOutcome | void> | BindingRequestActionOutcome | void;
  OnEnableForOrg?: (args: {
    ProviderCode: string;
    AccountTypeId?: string | null;
  }) => Promise<BindingRequestActionOutcome | void> | BindingRequestActionOutcome | void;
  OnContinue?: (args: {
    Phase: BindingRequestPhase;
    SelectedScopes: readonly string[];
  }) => void;
  OnManageAll?: () => void;
  OnCancel?: () => void;
  OnSelectedScopesChange?: (scopes: readonly string[]) => void;
}

/** Observable state snapshot exposed by {@link MJBindingRequestCardController.GetState}. */
export interface MJBindingRequestCardState {
  Model: BindingRequestCardModel;
  Presentation: BindingRequestPresentation;
  Resolved: BindingRequestResolvedState;
  Busy: boolean;
  ErrorMessage: string | null;
}

/** Single-source-of-truth L1 DOM controller for the Universal Binding Request Card. */
export class MJBindingRequestCardController {
  private readonly host: HTMLElement;
  private options: MJBindingRequestCardOptions;
  private userSelectedScopes: string[] | null = null;
  private busy = false;
  private errorMessage: string | null = null;
  private destroyed = false;

  private readonly handleClickBound: (event: MouseEvent) => void;
  private readonly handleChangeBound: (event: Event) => void;

  constructor(host: HTMLElement, options: MJBindingRequestCardOptions) {
    this.host = host;
    this.options = { ...options };
    this.handleClickBound = (e) => this.handleClick(e);
    this.handleChangeBound = (e) => this.handleChange(e);
    this.host.addEventListener('click', this.handleClickBound);
    this.host.addEventListener('change', this.handleChangeBound);
    this.render();
  }

  /** Updates model or options and re-renders while preserving scroll & focus. */
  public Update(next: Partial<MJBindingRequestCardOptions>): void {
    if (this.destroyed) {
      return;
    }
    const prevModel = this.options.Model;
    this.options = { ...this.options, ...next };
    if (next.Model && this.didRequestIdentityChange(prevModel, next.Model)) {
      this.userSelectedScopes = null;
      this.errorMessage = null;
    }
    this.render();
  }

  /** Returns the current resolved card state snapshot. */
  public GetState(): MJBindingRequestCardState {
    const resolved = ComputeBindingRequestState(this.options.Model, this.userSelectedScopes);
    return {
      Model: this.options.Model,
      Presentation: this.options.Presentation ?? 'inline',
      Resolved: resolved,
      Busy: this.busy,
      ErrorMessage: this.errorMessage,
    };
  }

  /** Unbinds DOM listeners and clears rendered markup. */
  public Destroy(): void {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;
    this.host.removeEventListener('click', this.handleClickBound);
    this.host.removeEventListener('change', this.handleChangeBound);
    this.host.innerHTML = '';
  }

  private didRequestIdentityChange(
    prev: BindingRequestCardModel,
    next: BindingRequestCardModel,
  ): boolean {
    if (
      prev.Principal.Id !== next.Principal.Id ||
      prev.Provider.ProviderCode !== next.Provider.ProviderCode
    ) {
      return true;
    }
    const prevReq = prev.RequestedScopes.join('|');
    const nextReq = next.RequestedScopes.join('|');
    return prevReq !== nextReq;
  }

  private isTrustedActionEvent(event: MouseEvent): boolean {
    if (this.options.RequireTrustedClick === false) {
      return true;
    }
    return event.isTrusted === true;
  }

  private handleChange(event: Event): void {
    const target = event.target as HTMLElement | null;
    if (!target || !(target instanceof HTMLInputElement) || target.type !== 'checkbox') {
      return;
    }
    if (target.dataset['mjBrcAction'] !== 'toggle-scope') {
      return;
    }
    const scope = target.dataset['mjBrcScope'];
    if (!scope || this.busy || this.options.Disabled) {
      return;
    }
    const resolved = ComputeBindingRequestState(this.options.Model, this.userSelectedScopes);
    const current = new Set(resolved.SelectedScopes.map((s) => s.toLowerCase()));
    const nextScopes: string[] = [];
    for (const row of resolved.Scopes) {
      const lower = row.Scope.toLowerCase();
      if (lower === scope.toLowerCase()) {
        if (target.checked) {
          nextScopes.push(row.Scope);
        }
      } else if (current.has(lower)) {
        nextScopes.push(row.Scope);
      }
    }
    this.userSelectedScopes = nextScopes;
    this.errorMessage = null;
    this.options.OnSelectedScopesChange?.([...nextScopes]);
    this.render();
  }

  private handleClick(event: MouseEvent): void {
    const target = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-mj-brc-action]');
    if (!target) {
      return;
    }
    const action = target.dataset['mjBrcAction'];
    if (!action) {
      return;
    }

    if (action === 'select-all') {
      if (this.busy || this.options.Disabled) {
        return;
      }
      const resolved = ComputeBindingRequestState(this.options.Model, this.userSelectedScopes);
      const all = resolved.Scopes.map((s) => s.Scope);
      this.userSelectedScopes = all;
      this.errorMessage = null;
      this.options.OnSelectedScopesChange?.([...all]);
      this.render();
      return;
    }

    if (action === 'unselect-all') {
      if (this.busy || this.options.Disabled) {
        return;
      }
      this.userSelectedScopes = [];
      this.errorMessage = null;
      this.options.OnSelectedScopesChange?.([]);
      this.render();
      return;
    }

    if (action === 'manage-all') {
      this.options.OnManageAll?.();
      return;
    }

    if (action === 'cancel') {
      this.options.OnCancel?.();
      return;
    }

    if (action === 'continue') {
      if (this.busy || this.options.Disabled) {
        return;
      }
      const resolved = ComputeBindingRequestState(this.options.Model, this.userSelectedScopes);
      this.options.OnContinue?.({
        Phase: resolved.Phase,
        SelectedScopes: [...resolved.SelectedScopes],
      });
      return;
    }

    if (action === 'primary' || action === 'enable-org') {
      if (this.busy || this.options.Disabled) {
        return;
      }
      if (!this.isTrustedActionEvent(event)) {
        return;
      }
      void this.executePrimaryAction(action);
    }
  }

  private async executePrimaryAction(action: 'primary' | 'enable-org'): Promise<void> {
    const resolved = ComputeBindingRequestState(this.options.Model, this.userSelectedScopes);
    if (!resolved.CanPrimaryAct) {
      return;
    }

    this.busy = true;
    this.errorMessage = null;
    this.render();

    try {
      let outcome: BindingRequestActionOutcome | void;
      if (action === 'enable-org' || resolved.Phase === 'org_disabled') {
        outcome = await this.options.OnEnableForOrg?.({
          ProviderCode: this.options.Model.Provider.ProviderCode,
          AccountTypeId: this.options.Model.Provider.AccountTypeId,
        });
      } else {
        outcome = await this.options.OnPrimaryAction?.({
          Phase: resolved.Phase,
          NeedsOAuthConsent: resolved.NeedsOAuthConsent,
          SelectedScopes: [...resolved.SelectedScopes],
          ProviderCode: this.options.Model.Provider.ProviderCode,
          AccountTypeId: this.options.Model.Provider.AccountTypeId,
          ExistingAccountId: this.options.Model.ExistingAccount?.AccountId ?? null,
          PrincipalId: this.options.Model.Principal.Id,
          PrincipalKind: this.options.Model.Principal.Kind,
        });
      }

      if (this.destroyed) {
        return;
      }
      if (outcome && outcome.Success === false) {
        this.errorMessage = outcome.ErrorMessage?.trim() || 'Unable to complete binding request.';
      } else if (outcome?.UpdatedModel) {
        this.options = { ...this.options, Model: outcome.UpdatedModel };
        this.userSelectedScopes = null;
      }
    } catch (err) {
      if (!this.destroyed) {
        this.errorMessage =
          err instanceof Error ? err.message : 'Unable to complete binding request.';
      }
    } finally {
      if (!this.destroyed) {
        this.busy = false;
        this.render();
      }
    }
  }

  private render(): void {
    const model = this.options.Model;
    const presentation = this.options.Presentation ?? 'inline';
    const resolved = ComputeBindingRequestState(model, this.userSelectedScopes);

    RenderPreservingScrollAndFocus(this.host, () => {
      this.host.innerHTML = this.renderCardHtml(model, presentation, resolved);
    });
  }

  private renderCardHtml(
    model: BindingRequestCardModel,
    presentation: BindingRequestPresentation,
    resolved: BindingRequestResolvedState,
  ): string {
    const showManageLink =
      this.options.ShowManageLink !== undefined
        ? this.options.ShowManageLink
        : presentation !== 'drawer-header';
    const showCancel =
      this.options.ShowCancelButton !== undefined
        ? this.options.ShowCancelButton
        : presentation === 'dialog-body';

    return `
      <section class="mj-brc" data-phase="${EscapeHtml(resolved.Phase)}" data-presentation="${EscapeHtml(presentation)}" role="region" aria-label="${EscapeHtml(this.buildAriaLabel(model))}">
        ${this.renderHeaderHtml(model, resolved)}
        <div class="mj-brc-body">
          ${this.renderBannersHtml(model, resolved)}
          ${this.renderReasonHtml(model)}
          ${resolved.Phase === 'bound' ? this.renderBoundSummaryHtml(resolved) : this.renderScopePickerHtml(resolved)}
        </div>
        ${this.renderFooterHtml(resolved, showManageLink, showCancel)}
      </section>
    `;
  }

  private buildAriaLabel(model: BindingRequestCardModel): string {
    return (
      model.FallbackTitle?.trim() ||
      `Access request: ${model.Principal.Name} to ${model.Provider.ProviderName}`
    );
  }

  private renderHeaderHtml(
    model: BindingRequestCardModel,
    resolved: BindingRequestResolvedState,
  ): string {
    const principalKind = model.Principal.Kind;
    const kindLabel = principalKind === 'application' ? 'App' : 'Agent';
    const principalIconHtml = this.renderPrincipalIconHtml(model);
    const providerDescriptor = this.toProviderDescriptor(model);
    const providerSub =
      model.ExistingAccount?.IdentitySummary?.trim() ||
      (model.Provider.IsEnabledForOrg ? 'Not connected yet' : 'Disabled for organization');

    return `
      <div class="mj-brc-header">
        <div class="mj-brc-pair">
          <div class="mj-brc-entity">
            <div class="mj-brc-icon ${principalKind}" aria-hidden="true">${principalIconHtml}</div>
            <div class="mj-brc-meta">
              <div class="mj-brc-title-row">
                <span class="mj-brc-name">${EscapeHtml(model.Principal.Name)}</span>
                <span class="mj-brc-kind-pill ${principalKind}">${kindLabel}</span>
              </div>
              <span class="mj-brc-sub">${EscapeHtml(model.Principal.Subtitle?.trim() || (principalKind === 'agent' ? 'AI Agent' : 'Application'))}</span>
            </div>
          </div>
          <div class="mj-brc-arrow" aria-hidden="true">${ICON_ARROW_RIGHT_SVG}</div>
          <div class="mj-brc-entity">
            ${RenderProviderEmblemHtml(providerDescriptor, true)}
            <div class="mj-brc-meta">
              <div class="mj-brc-title-row">
                <span class="mj-brc-name">${EscapeHtml(model.Provider.ProviderName)}</span>
              </div>
              <span class="mj-brc-sub">${EscapeHtml(providerSub)}</span>
            </div>
          </div>
        </div>
        <span class="mj-brc-status-badge ${EscapeHtml(resolved.StatusBadgeTone)}" data-mj-brc-role="status-badge">
          ${resolved.Phase === 'bound' ? ICON_CHECK_SVG : ''}
          <span>${EscapeHtml(resolved.StatusBadgeLabel)}</span>
        </span>
      </div>
    `;
  }

  private renderPrincipalIconHtml(model: BindingRequestCardModel): string {
    const safeIcon = SanitizeIconClass(model.Principal.IconClass);
    if (safeIcon) {
      return `<i class="${EscapeHtml(safeIcon)}"></i>`;
    }
    return EscapeHtml(ExtractInitials(model.Principal.Name));
  }

  private toProviderDescriptor(model: BindingRequestCardModel): ConnectedAccountDescriptor {
    if (model.ExistingAccount) {
      return model.ExistingAccount;
    }
    return {
      AccountId: '',
      AccountTypeId: model.Provider.AccountTypeId ?? null,
      ProviderName: model.Provider.ProviderName,
      ProviderCode: model.Provider.ProviderCode,
      IdentitySummary: '',
      Status: model.Provider.IsEnabledForOrg ? 'Disconnected' : 'Disabled',
      IconClass: model.Provider.IconClass ?? null,
      LogoUrl: model.Provider.LogoUrl ?? null,
      AvailableScopes: model.Provider.AvailableScopes,
    };
  }

  private renderBannersHtml(
    model: BindingRequestCardModel,
    resolved: BindingRequestResolvedState,
  ): string {
    const parts: string[] = [];

    if (model.CrossPrincipalWarning?.RequestingAgentName) {
      parts.push(`
        <div class="mj-brc-banner warning" role="alert" data-mj-brc-role="cross-principal-warning">
          <span class="mj-brc-banner-icon" aria-hidden="true">${ICON_SHIELD_ALERT_SVG}</span>
          <span><strong>Cross-principal request:</strong> ${EscapeHtml(model.CrossPrincipalWarning.RequestingAgentName)} is requesting ${EscapeHtml(model.Provider.ProviderName)} access for <strong>${EscapeHtml(model.Principal.Name)}</strong>. Review scopes carefully before approving.</span>
        </div>
      `);
    }

    if (resolved.Phase === 'org_disabled') {
      const msg = model.CurrentUserIsOrgAdmin
        ? `${model.Provider.ProviderName} is currently disabled for your organization. Enable it below to continue connecting and binding.`
        : `${model.Provider.ProviderName} is disabled by your organization administrator. Ask an Org Owner to enable this provider before connecting.`;
      parts.push(`
        <div class="mj-brc-banner error" role="status" data-mj-brc-role="org-disabled-banner">
          <span class="mj-brc-banner-icon" aria-hidden="true">${ICON_ALERT_SVG}</span>
          <span>${EscapeHtml(msg)}</span>
        </div>
      `);
    } else if (resolved.Phase === 'reconnect_required') {
      const detail = model.ExistingAccount?.LastError?.trim();
      const msg = detail
        ? `Your ${model.Provider.ProviderName} session expired (${detail.slice(0, 140)}). Reconnect to refresh access.`
        : `Your ${model.Provider.ProviderName} session expired or was revoked. Reconnect to restore access.`;
      parts.push(`
        <div class="mj-brc-banner warning" role="status" data-mj-brc-role="reconnect-banner">
          <span class="mj-brc-banner-icon" aria-hidden="true">${ICON_ALERT_SVG}</span>
          <span>${EscapeHtml(msg)}</span>
        </div>
      `);
    } else if (resolved.Phase === 'expand_scopes' && resolved.NeedsOAuthConsent) {
      parts.push(`
        <div class="mj-brc-banner info" role="status" data-mj-brc-role="incremental-consent-banner">
          <span class="mj-brc-banner-icon" aria-hidden="true">${ICON_ALERT_SVG}</span>
          <span>Approving will open a quick ${EscapeHtml(model.Provider.ProviderName)} consent popup to grant the new permission(s).</span>
        </div>
      `);
    }

    if (this.errorMessage) {
      parts.push(`
        <div class="mj-brc-banner error" role="alert" data-mj-brc-role="error-banner">
          <span class="mj-brc-banner-icon" aria-hidden="true">${ICON_ALERT_SVG}</span>
          <span>${EscapeHtml(this.errorMessage)}</span>
        </div>
      `);
    }

    return parts.join('');
  }

  private renderReasonHtml(model: BindingRequestCardModel): string {
    const cleanReason = (model.Reason ?? '').trim().slice(0, MAX_BINDING_REQUEST_REASON_LENGTH);
    if (!cleanReason) {
      return '';
    }
    return `<p class="mj-brc-reason" data-mj-brc-role="reason">${EscapeHtml(cleanReason)}</p>`;
  }

  private renderBoundSummaryHtml(resolved: BindingRequestResolvedState): string {
    const boundRows = resolved.Scopes.filter((s) => s.IsAlreadyBound || s.IsSelected);
    const pills = boundRows
      .map(
        (row) => `
          <span class="mj-brc-bound-pill">
            ${ICON_CHECK_SVG}
            <span>${EscapeHtml(row.Label)}</span>
          </span>
        `,
      )
      .join('');
    return `
      <div class="mj-brc-bound-pills" data-mj-brc-role="bound-summary">
        ${pills || `<span class="mj-brc-bound-pill">${ICON_CHECK_SVG}<span>Connected &amp; Bound</span></span>`}
      </div>
    `;
  }

  private renderScopePickerHtml(resolved: BindingRequestResolvedState): string {
    if (resolved.Scopes.length === 0) {
      return '';
    }
    const disabled = this.busy || Boolean(this.options.Disabled) || resolved.Phase === 'org_disabled';
    const selectedCount = resolved.SelectedScopes.length;
    const totalCount = resolved.Scopes.length;

    const isExpandPhase = resolved.Phase === 'expand_scopes';
    const rowsHtml = resolved.Scopes.map((row) => this.renderScopeRowHtml(row, disabled, isExpandPhase)).join('');

    return `
      <div class="mj-brc-scopes">
        <div class="mj-brc-scopes-header">
          <div class="mj-brc-scopes-title">
            <span>Requested Permissions</span>
            <span class="mj-brc-scope-count">${selectedCount} of ${totalCount}</span>
          </div>
          ${
            !disabled
              ? `
                <div class="mj-brc-scope-links">
                  <button type="button" class="mj-brc-link-btn" data-mj-brc-action="select-all"${selectedCount === totalCount ? ' disabled' : ''}>Select all</button>
                  <button type="button" class="mj-brc-link-btn" data-mj-brc-action="unselect-all"${selectedCount === 0 ? ' disabled' : ''}>Unselect all</button>
                </div>
              `
              : ''
          }
        </div>
        <div class="mj-brc-scope-list" role="group" aria-label="Requested permissions">
          ${rowsHtml}
        </div>
      </div>
    `;
  }

  private renderScopeRowHtml(row: BindingRequestScopeItemView, disabled: boolean, isExpandPhase: boolean): string {
    const isRowDisabled = disabled || row.ReadOnly;
    const highlightMissing = isExpandPhase && (row.IsMissingFromBinding || row.IsMissingFromToken);
    const rowClasses = [
      'mj-brc-scope-row',
      highlightMissing ? 'missing-highlight' : '',
      isRowDisabled ? 'readonly' : '',
    ]
      .filter(Boolean)
      .join(' ');

    const pills: string[] = [];
    if (row.Risk === 'elevated') {
      pills.push(
        `<span class="mj-brc-pill elevated" title="Allows creating, sending, or modifying data">Send / Write</span>`,
      );
    }
    if (row.IsAlreadyBound) {
      pills.push(`<span class="mj-brc-pill granted">Already granted</span>`);
    } else if (highlightMissing) {
      pills.push(`<span class="mj-brc-pill missing">+ New scope</span>`);
    }

    return `
      <label class="${rowClasses}" data-mj-brc-scope-row="${EscapeHtml(row.Scope)}">
        <input
          type="checkbox"
          class="mj-brc-checkbox"
          data-mj-brc-action="toggle-scope"
          data-mj-brc-scope="${EscapeHtml(row.Scope)}"
          ${row.IsSelected ? 'checked' : ''}
          ${isRowDisabled ? 'disabled' : ''}
        />
        <span class="mj-brc-scope-content">
          <span class="mj-brc-scope-top">
            <span class="mj-brc-scope-label">${EscapeHtml(row.Label)}</span>
            <span class="mj-brc-scope-code">${EscapeHtml(row.Scope)}</span>
            ${pills.join('')}
          </span>
          ${row.Description ? `<span class="mj-brc-scope-desc">${EscapeHtml(row.Description)}</span>` : ''}
        </span>
      </label>
    `;
  }

  private renderFooterHtml(
    resolved: BindingRequestResolvedState,
    showManageLink: boolean,
    showCancel: boolean,
  ): string {
    const disabledAll = this.busy || Boolean(this.options.Disabled);
    const primaryDisabled = disabledAll || !resolved.CanPrimaryAct;
    const primaryActionAttr =
      resolved.Phase === 'bound'
        ? 'continue'
        : resolved.Phase === 'org_disabled'
          ? 'enable-org'
          : 'primary';

    const showPrimaryBtn =
      resolved.Phase !== 'bound' || Boolean(this.options.OnContinue);

    const primaryTitle = resolved.ZeroScopesSelected
      ? 'Select at least 1 scope to continue'
      : '';

    const primaryText = this.busy ? 'Working...' : resolved.PrimaryActionLabel;
    const primaryBtnClass =
      resolved.Phase === 'bound'
        ? 'mj-ca-btn mj-ca-btn--primary mj-brc-primary-btn'
        : 'mj-ca-btn mj-ca-btn--primary mj-brc-primary-btn';

    return `
      <div class="mj-brc-footer">
        <div class="mj-brc-footer-left">
          ${
            showPrimaryBtn
              ? `
                <button
                  type="button"
                  class="${primaryBtnClass}"
                  data-mj-brc-action="${primaryActionAttr}"
                  ${primaryDisabled ? 'disabled' : ''}
                  ${primaryTitle ? `title="${EscapeHtml(primaryTitle)}"` : ''}
                >
                  <span>${EscapeHtml(primaryText)}</span>
                  ${resolved.Phase === 'bound' && !this.busy ? ICON_ARROW_RIGHT_SVG : ''}
                </button>
              `
              : ''
          }
        </div>
        <div class="mj-brc-footer-right">
          ${
            showManageLink
              ? `<button type="button" class="mj-brc-link-btn mj-brc-manage-link" data-mj-brc-action="manage-all">Manage all scopes &amp; agents &rarr;</button>`
              : ''
          }
          ${
            showCancel
              ? `<button type="button" class="mj-ca-btn mj-ca-btn--secondary" data-mj-brc-action="cancel" ${this.busy ? 'disabled' : ''}>${EscapeHtml(this.options.CancelLabel?.trim() || 'Cancel')}</button>`
              : ''
          }
        </div>
      </div>
    `;
  }
}
