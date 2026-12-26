/**
 * Shared pure HTML rendering helpers consumed by BOTH `MJAccessBindingsDrawerController`
 * and `MJAgentConnectedAccountsController` so scopes, badges, and save-status indicators
 * never diverge between views.
 */

import { IsScopeChecked, SummarizeScopeSelection } from '../scopes.js';
import type {
  BatcherStatusSnapshot,
  ConnectedAccountScopeItem,
  ScopeSelectionSummary,
} from '../types.js';
import {
  EscapeHtml,
  ICON_ALERT_SVG,
  ICON_CHECK_SVG,
  ICON_CHEVRON_DOWN_SVG,
} from './icons.js';

/** Milliseconds per second for countdown display formatting. */
const MS_PER_SECOND = 1000; // Converts debounce remaining milliseconds to seconds (e.g. 1.8s)
/** Percentage ceiling for progress bar width calculation. */
const MAX_PROGRESS_PERCENT = 100; // Clamps CSS width percentage to [0, 100]

/** Renders the semantic scope summary badge (`All N scopes` / `Custom (k of N)` / `No scopes`). */
export function RenderScopeSummaryBadgeHtml(summary: ScopeSelectionSummary): string {
  const toneClass =
    summary.Mode === 'all'
      ? 'mj-ca-pill--brand'
      : summary.Mode === 'none'
        ? 'mj-ca-pill--warning'
        : 'mj-ca-pill--info';
  return `<span class="mj-ca-pill ${toneClass} mj-ca-tabular">${EscapeHtml(summary.BadgeText)}</span>`;
}

/** Renders the responsive checkbox grid for a list of OAuth scopes. */
export function RenderScopeGridHtml(params: {
  ItemKey: string;
  AllowedScopes: readonly string[] | null;
  AvailableScopes: readonly ConnectedAccountScopeItem[];
  WideGrid: boolean;
  Disabled?: boolean;
}): string {
  const { ItemKey, AllowedScopes, AvailableScopes, WideGrid, Disabled = false } = params;
  const gridClass = WideGrid ? 'mj-ca-scope-grid mj-ca-scope-grid--wide' : 'mj-ca-scope-grid';

  const itemsHtml = AvailableScopes.map((sc) => {
    const checked = IsScopeChecked(AllowedScopes, sc.Scope);
    const tooltip = sc.Description ? `${sc.Description} (${sc.Scope})` : sc.Scope;
    return `
      <label class="mj-ca-scope-option ${checked ? 'is-checked' : ''}" title="${EscapeHtml(tooltip)}">
        <input
          type="checkbox"
          class="mj-ca-checkbox"
          data-mj-ca-action="toggle-scope"
          data-mj-ca-key="${EscapeHtml(ItemKey)}"
          data-mj-ca-scope="${EscapeHtml(sc.Scope)}"
          ${checked ? 'checked' : ''}
          ${Disabled ? 'disabled' : ''} />
        <span class="mj-ca-scope-label">${EscapeHtml(sc.Label)}</span>
      </label>
    `;
  }).join('');

  return `<div class="${gridClass}">${itemsHtml}</div>`;
}

/** Renders a collapsible scope picker bar + grid used inside drawer binding cards. */
export function RenderCollapsibleScopePickerHtml(params: {
  ItemKey: string;
  AllowedScopes: readonly string[] | null;
  AvailableScopes: readonly ConnectedAccountScopeItem[];
  Expanded: boolean;
  Disabled?: boolean;
}): string {
  const { ItemKey, AllowedScopes, AvailableScopes, Expanded, Disabled = false } = params;
  if (AvailableScopes.length === 0) {
    return '';
  }
  const summary = SummarizeScopeSelection(AllowedScopes, AvailableScopes);
  const allSelected = summary.Mode === 'all';
  const noneSelected = summary.Mode === 'none';

  return `
    <div class="mj-ca-scope-bar">
      <button
        type="button"
        class="mj-ca-scope-trigger"
        data-mj-ca-action="toggle-expand"
        data-mj-ca-key="${EscapeHtml(ItemKey)}"
        aria-expanded="${Expanded ? 'true' : 'false'}">
        <span>Allowed Scopes</span>
        ${RenderScopeSummaryBadgeHtml(summary)}
        <span class="mj-ca-chevron ${Expanded ? 'is-open' : ''}" aria-hidden="true">${ICON_CHEVRON_DOWN_SVG}</span>
      </button>

      <div class="mj-ca-scope-actions">
        <button
          type="button"
          class="mj-ca-btn mj-ca-btn--link"
          data-mj-ca-action="select-all-scopes"
          data-mj-ca-key="${EscapeHtml(ItemKey)}"
          ${allSelected || Disabled ? 'disabled' : ''}>Select all</button>
        <span class="mj-ca-tier-divider" aria-hidden="true"></span>
        <button
          type="button"
          class="mj-ca-btn mj-ca-btn--link-muted"
          data-mj-ca-action="unselect-all-scopes"
          data-mj-ca-key="${EscapeHtml(ItemKey)}"
          ${noneSelected || Disabled ? 'disabled' : ''}>Unselect all</button>
      </div>
    </div>
    ${Expanded ? RenderScopeGridHtml({ ItemKey, AllowedScopes, AvailableScopes, WideGrid: false, Disabled }) : ''}
  `;
}

/** Computes the 0-100% width for the 2.5px debounce progress bar. */
export function ComputeProgressBarPercent(snapshot: BatcherStatusSnapshot): number {
  if (snapshot.Status === 'saving') {
    return MAX_PROGRESS_PERCENT;
  }
  if (snapshot.Status !== 'pending' || snapshot.DebounceMs <= 0) {
    return 0;
  }
  const elapsed = snapshot.DebounceMs - snapshot.RemainingMs;
  const pct = (elapsed / snapshot.DebounceMs) * MAX_PROGRESS_PERCENT;
  return Math.min(MAX_PROGRESS_PERCENT, Math.max(0, pct));
}

/** Renders the drawer footer save-status cluster (`saved` / `pending` / `saving` / `error`). */
export function RenderDrawerSaveStatusHtml(snapshot: BatcherStatusSnapshot): string {
  const n = snapshot.PendingChangeCount;
  const noun = n === 1 ? 'change' : 'changes';

  if (snapshot.Status === 'pending') {
    const secs = (snapshot.RemainingMs / MS_PER_SECOND).toFixed(1);
    return `
      <span class="mj-ca-save-indicator mj-ca-save-indicator--pending mj-ca-tabular">
        <span class="mj-ca-status-dot" aria-hidden="true"></span>
        ${n} pending ${noun} · Saving in ${secs}s…
      </span>
      <button type="button" class="mj-ca-btn mj-ca-btn--subtle mj-ca-btn--xs" data-mj-ca-action="save-now">Save now</button>
      <button type="button" class="mj-ca-btn mj-ca-btn--ghost mj-ca-btn--xs" data-mj-ca-action="undo-pending">Undo</button>
    `;
  }

  if (snapshot.Status === 'saving') {
    return `
      <span class="mj-ca-save-indicator mj-ca-save-indicator--saving mj-ca-tabular">
        <span class="mj-ca-spinner" aria-hidden="true"></span>
        Saving ${n} ${noun} in 1 batch…
      </span>
    `;
  }

  if (snapshot.Status === 'error') {
    const msg = snapshot.ErrorMessage || 'Could not save changes.';
    return `
      <span class="mj-ca-save-indicator mj-ca-save-indicator--error" title="${EscapeHtml(msg)}">
        ${ICON_ALERT_SVG}
        <span>Save failed (${n} unsaved)</span>
      </span>
      <button type="button" class="mj-ca-btn mj-ca-btn--subtle mj-ca-btn--xs" data-mj-ca-action="save-now">Retry</button>
      <button type="button" class="mj-ca-btn mj-ca-btn--ghost mj-ca-btn--xs" data-mj-ca-action="undo-pending">Undo</button>
    `;
  }

  const autoSaveSecs = Math.round(snapshot.DebounceMs / MS_PER_SECOND);
  return `
    <span class="mj-ca-save-indicator mj-ca-save-indicator--saved">
      ${ICON_CHECK_SVG}
      All changes saved
    </span>
    <span class="mj-ca-save-subnote">Auto-saves ${autoSaveSecs}s after edits</span>
  `;
}

/** Renders the Agent panel toolbar live save pill (`saved` / `pending` / `saving` / `error`). */
export function RenderAgentSavePillHtml(snapshot: BatcherStatusSnapshot): string {
  const n = snapshot.PendingChangeCount;
  const noun = n === 1 ? 'change' : 'changes';

  if (snapshot.Status === 'pending') {
    const secs = (snapshot.RemainingMs / MS_PER_SECOND).toFixed(1);
    return `
      <div class="mj-ca-live-pill mj-ca-live-pill--pending mj-ca-tabular">
        <span class="mj-ca-status-dot" aria-hidden="true"></span>
        <span>${n} pending ${noun} · Saving in ${secs}s…</span>
        <button type="button" class="mj-ca-btn mj-ca-btn--subtle mj-ca-btn--compact" data-mj-ca-action="save-now">Save now</button>
        <button type="button" class="mj-ca-btn mj-ca-btn--ghost mj-ca-btn--compact" data-mj-ca-action="undo-pending">Undo</button>
      </div>
    `;
  }

  if (snapshot.Status === 'saving') {
    return `
      <div class="mj-ca-live-pill mj-ca-live-pill--saving mj-ca-tabular">
        <span class="mj-ca-spinner" aria-hidden="true"></span>
        <span>Saving in 1 batch…</span>
      </div>
    `;
  }

  if (snapshot.Status === 'error') {
    const msg = snapshot.ErrorMessage || 'Save failed.';
    return `
      <div class="mj-ca-live-pill mj-ca-live-pill--error" title="${EscapeHtml(msg)}">
        ${ICON_ALERT_SVG}
        <span>Save failed</span>
        <button type="button" class="mj-ca-btn mj-ca-btn--subtle mj-ca-btn--compact" data-mj-ca-action="save-now">Retry</button>
        <button type="button" class="mj-ca-btn mj-ca-btn--ghost mj-ca-btn--compact" data-mj-ca-action="undo-pending">Undo</button>
      </div>
    `;
  }

  return `
    <div class="mj-ca-live-pill mj-ca-live-pill--saved">
      ${ICON_CHECK_SVG}
      <span>All changes saved</span>
    </div>
  `;
}


/** Captures focused control identity inside `container`, runs `renderFn`, then restores scroll & focus. */
export function RenderPreservingScrollAndFocus(
  container: HTMLElement,
  renderFn: () => void,
): void {
  const savedScrollTop = container.scrollTop;
  const active = document.activeElement;
  let focusSelector: string | null = null;

  if (active instanceof HTMLElement && container.contains(active)) {
    const action = active.dataset['mjCaAction'];
    const key = active.dataset['mjCaKey'];
    const scope = active.dataset['mjCaScope'];
    if (action) {
      const attrs = [`[data-mj-ca-action="${CSS.escape ? CSS.escape(action) : action}"]`];
      if (key) {
        attrs.push(`[data-mj-ca-key="${CSS.escape ? CSS.escape(key) : key}"]`);
      }
      if (scope) {
        attrs.push(`[data-mj-ca-scope="${CSS.escape ? CSS.escape(scope) : scope}"]`);
      }
      focusSelector = attrs.join('');
    }
  }

  renderFn();
  container.scrollTop = savedScrollTop;

  if (focusSelector) {
    const nextTarget = container.querySelector<HTMLElement>(focusSelector);
    nextTarget?.focus({ preventScroll: true });
  }
}
