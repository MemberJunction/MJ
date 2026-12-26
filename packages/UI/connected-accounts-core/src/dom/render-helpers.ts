/**
 * Shared pure HTML rendering and zero-churn DOM status updaters consumed by BOTH
 * `MJAccessBindingsDrawerController` and `MJAgentConnectedAccountsController` so scopes,
 * badges, focus preservation, and save-status indicators never diverge between views.
 */

import {
  BuildDisplayScopeCatalog,
  IsScopeChecked,
  SummarizeScopeSelection,
} from '../scopes.js';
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

/** Renders the semantic scope summary badge (`All N scopes` / `Custom (k of N)` / `No scopes` / `Invalid scopes`). */
export function RenderScopeSummaryBadgeHtml(summary: ScopeSelectionSummary): string {
  const toneClass =
    summary.Mode === 'all'
      ? 'mj-ca-pill--brand'
      : summary.Mode === 'invalid'
        ? 'mj-ca-pill--error'
        : summary.Mode === 'none'
          ? 'mj-ca-pill--warning'
          : 'mj-ca-pill--info';
  return `<span class="mj-ca-pill ${toneClass} mj-ca-tabular">${EscapeHtml(summary.BadgeText)}</span>`;
}

/** Renders the responsive checkbox grid for catalog scopes plus any out-of-catalog stored scopes. */
export function RenderScopeGridHtml(params: {
  ItemKey: string;
  AllowedScopes: readonly string[] | null;
  AvailableScopes: readonly ConnectedAccountScopeItem[];
  WideGrid: boolean;
  HasInvalidScopes?: boolean;
  Disabled?: boolean;
}): string {
  const {
    ItemKey,
    AllowedScopes,
    AvailableScopes,
    WideGrid,
    HasInvalidScopes = false,
    Disabled = false,
  } = params;
  const displayScopes = BuildDisplayScopeCatalog(
    HasInvalidScopes ? null : AllowedScopes,
    AvailableScopes,
  );
  if (displayScopes.length === 0) {
    return '';
  }
  const gridClass = WideGrid ? 'mj-ca-scope-grid mj-ca-scope-grid--wide' : 'mj-ca-scope-grid';

  const itemsHtml = displayScopes
    .map((sc) => {
      const checked = !HasInvalidScopes && IsScopeChecked(AllowedScopes, sc.Scope);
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
    })
    .join('');

  return `<div class="${gridClass}">${itemsHtml}</div>`;
}

/** Renders the explicit danger note shown when persisted `AllowedScopesJSON` failed strict backend validation. */
export function RenderInvalidScopesNoticeHtml(itemKey: string, disabled = false): string {
  return `
    <div class="mj-ca-invalid-scopes-note" role="alert">
      ${ICON_ALERT_SVG}
      <span>Stored scope configuration is invalid — backend access is denied until reset or updated.</span>
      <button
        type="button"
        class="mj-ca-btn mj-ca-btn--subtle mj-ca-btn--xs"
        data-mj-ca-action="select-all-scopes"
        data-mj-ca-key="${EscapeHtml(itemKey)}"
        ${disabled ? 'disabled' : ''}>Reset to all scopes</button>
    </div>
  `;
}

/** Renders a collapsible scope picker bar + grid used inside drawer binding cards. */
export function RenderCollapsibleScopePickerHtml(params: {
  ItemKey: string;
  AllowedScopes: readonly string[] | null;
  AvailableScopes: readonly ConnectedAccountScopeItem[];
  Expanded: boolean;
  HasInvalidScopes?: boolean;
  Disabled?: boolean;
}): string {
  const {
    ItemKey,
    AllowedScopes,
    AvailableScopes,
    Expanded,
    HasInvalidScopes = false,
    Disabled = false,
  } = params;
  const displayScopes = BuildDisplayScopeCatalog(
    HasInvalidScopes ? null : AllowedScopes,
    AvailableScopes,
  );
  const hasRestrictedWithoutCatalog = displayScopes.length === 0 && (HasInvalidScopes || AllowedScopes !== null);
  if (displayScopes.length === 0 && !hasRestrictedWithoutCatalog) {
    return '';
  }

  const summary = SummarizeScopeSelection(AllowedScopes, AvailableScopes, HasInvalidScopes);
  const allSelected = summary.Mode === 'all';
  const noneSelected = summary.Mode === 'none';

  const invalidBanner = HasInvalidScopes ? RenderInvalidScopesNoticeHtml(ItemKey, Disabled) : '';
  const zeroCatalogNote =
    !HasInvalidScopes && hasRestrictedWithoutCatalog
      ? `<div class="mj-ca-scope-bar">
          <span class="mj-ca-paused-note">Custom scope restriction active on an account with no listed scopes — access is denied.</span>
          <button type="button" class="mj-ca-btn mj-ca-btn--link" data-mj-ca-action="select-all-scopes" data-mj-ca-key="${EscapeHtml(ItemKey)}" ${Disabled ? 'disabled' : ''}>Allow all scopes</button>
        </div>`
      : '';

  if (displayScopes.length === 0) {
    return `${invalidBanner}${zeroCatalogNote}`;
  }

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
    ${invalidBanner}
    ${Expanded ? RenderScopeGridHtml({ ItemKey, AllowedScopes, AvailableScopes, WideGrid: false, HasInvalidScopes, Disabled }) : ''}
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

function formatPendingText(snapshot: BatcherStatusSnapshot): string {
  const n = snapshot.PendingChangeCount;
  const noun = n === 1 ? 'change' : 'changes';
  const secs = (snapshot.RemainingMs / MS_PER_SECOND).toFixed(1);
  return `${n} pending ${noun} · Saving in ${secs}s…`;
}

function formatSavingText(snapshot: BatcherStatusSnapshot): string {
  const n = snapshot.PendingChangeCount;
  const noun = n === 1 ? 'change' : 'changes';
  return n > 0 ? `Saving ${n} ${noun}…` : 'Saving changes…';
}

function formatStatusAnnouncement(snapshot: BatcherStatusSnapshot): string {
  const n = snapshot.PendingChangeCount;
  const noun = n === 1 ? 'change' : 'changes';
  if (snapshot.Status === 'pending') {
    return `${n} pending ${noun}. Auto-saving shortly.`;
  }
  if (snapshot.Status === 'saving') {
    return formatSavingText(snapshot);
  }
  if (snapshot.Status === 'error') {
    return snapshot.ErrorMessage ? `Save failed: ${snapshot.ErrorMessage}` : 'Save failed.';
  }
  return 'All changes saved.';
}

/** Renders the drawer footer save-status cluster (`saved` / `pending` / `saving` / `error`). */
export function RenderDrawerSaveStatusHtml(snapshot: BatcherStatusSnapshot): string {
  const safeCount = Math.max(0, Math.trunc(Number(snapshot.PendingChangeCount) || 0));

  if (snapshot.Status === 'pending') {
    return `
      <span class="mj-ca-save-indicator mj-ca-save-indicator--pending mj-ca-tabular">
        <span class="mj-ca-status-dot" aria-hidden="true"></span>
        <span data-mj-ca-role="status-text">${EscapeHtml(formatPendingText(snapshot))}</span>
      </span>
      <button type="button" class="mj-ca-btn mj-ca-btn--subtle mj-ca-btn--xs" data-mj-ca-action="save-now">Save now</button>
      <button type="button" class="mj-ca-btn mj-ca-btn--ghost mj-ca-btn--xs" data-mj-ca-action="undo-pending">Undo</button>
    `;
  }

  if (snapshot.Status === 'saving') {
    return `
      <span class="mj-ca-save-indicator mj-ca-save-indicator--saving mj-ca-tabular">
        <span class="mj-ca-spinner" aria-hidden="true"></span>
        <span data-mj-ca-role="status-text">${EscapeHtml(formatSavingText(snapshot))}</span>
      </span>
    `;
  }

  if (snapshot.Status === 'error') {
    const msg = snapshot.ErrorMessage || 'Could not save changes.';
    return `
      <span class="mj-ca-save-indicator mj-ca-save-indicator--error" data-mj-ca-role="status-tooltip" title="${EscapeHtml(msg)}">
        ${ICON_ALERT_SVG}
        <span data-mj-ca-role="status-text">Save failed (${EscapeHtml(String(safeCount))} unsaved)</span>
      </span>
      <button type="button" class="mj-ca-btn mj-ca-btn--subtle mj-ca-btn--xs" data-mj-ca-action="save-now">Retry</button>
      <button type="button" class="mj-ca-btn mj-ca-btn--ghost mj-ca-btn--xs" data-mj-ca-action="undo-pending">Undo</button>
    `;
  }

  const autoSaveSecs = Math.max(0, Math.round((Number(snapshot.DebounceMs) || 0) / MS_PER_SECOND));
  return `
    <span class="mj-ca-save-indicator mj-ca-save-indicator--saved">
      ${ICON_CHECK_SVG}
      <span data-mj-ca-role="status-text">All changes saved</span>
    </span>
    <span class="mj-ca-save-subnote" data-mj-ca-role="status-subnote">Auto-saves ${EscapeHtml(String(autoSaveSecs))}s after edits</span>
  `;
}

/** Renders the Agent panel toolbar live save pill (`saved` / `pending` / `saving` / `error`). */
export function RenderAgentSavePillHtml(snapshot: BatcherStatusSnapshot): string {
  if (snapshot.Status === 'pending') {
    return `
      <div class="mj-ca-live-pill mj-ca-live-pill--pending mj-ca-tabular">
        <span class="mj-ca-status-dot" aria-hidden="true"></span>
        <span data-mj-ca-role="status-text">${EscapeHtml(formatPendingText(snapshot))}</span>
        <button type="button" class="mj-ca-btn mj-ca-btn--subtle mj-ca-btn--compact" data-mj-ca-action="save-now">Save now</button>
        <button type="button" class="mj-ca-btn mj-ca-btn--ghost mj-ca-btn--compact" data-mj-ca-action="undo-pending">Undo</button>
      </div>
    `;
  }

  if (snapshot.Status === 'saving') {
    return `
      <div class="mj-ca-live-pill mj-ca-live-pill--saving mj-ca-tabular">
        <span class="mj-ca-spinner" aria-hidden="true"></span>
        <span data-mj-ca-role="status-text">${EscapeHtml(formatSavingText(snapshot))}</span>
      </div>
    `;
  }

  if (snapshot.Status === 'error') {
    const msg = snapshot.ErrorMessage || 'Save failed.';
    return `
      <div class="mj-ca-live-pill mj-ca-live-pill--error" data-mj-ca-role="status-tooltip" title="${EscapeHtml(msg)}">
        ${ICON_ALERT_SVG}
        <span data-mj-ca-role="status-text">Save failed</span>
        <button type="button" class="mj-ca-btn mj-ca-btn--subtle mj-ca-btn--compact" data-mj-ca-action="save-now">Retry</button>
        <button type="button" class="mj-ca-btn mj-ca-btn--ghost mj-ca-btn--compact" data-mj-ca-action="undo-pending">Undo</button>
      </div>
    `;
  }

  return `
    <div class="mj-ca-live-pill mj-ca-live-pill--saved">
      ${ICON_CHECK_SVG}
      <span data-mj-ca-role="status-text">All changes saved</span>
    </div>
  `;
}

function replaceStatusDomPreservingFocus(
  container: HTMLElement,
  nextHtml: string,
  fallbackFocusEl?: HTMLElement | null,
): void {
  const active = document.activeElement;
  const hadFocusInside = active instanceof HTMLElement && container.contains(active);
  const capturedAction = hadFocusInside ? active.dataset['mjCaAction'] : undefined;

  container.innerHTML = nextHtml;

  if (!hadFocusInside) {
    return;
  }
  let nextTarget: HTMLElement | null = null;
  if (capturedAction) {
    nextTarget = findMatchingActionElement(container, capturedAction, undefined, undefined);
  }
  if (!nextTarget) {
    nextTarget = container.querySelector<HTMLElement>('button:not([disabled])');
  }
  if (!nextTarget && fallbackFocusEl && fallbackFocusEl.isConnected) {
    nextTarget = fallbackFocusEl;
  }
  nextTarget?.focus({ preventScroll: true });
}

/**
 * Updates the drawer save-status DOM in place without rebuilding action buttons on every
 * 100ms countdown tick — preserving mouse clicks, keyboard focus, and concise screen-reader announcements.
 */
export function UpdateDrawerSaveStatusDom(
  container: HTMLElement,
  liveAnnouncer: HTMLElement,
  snapshot: BatcherStatusSnapshot,
  fallbackFocusEl?: HTMLElement | null,
): void {
  const prevStatus = container.dataset['mjCaRenderedStatus'];
  if (prevStatus !== snapshot.Status) {
    container.dataset['mjCaRenderedStatus'] = snapshot.Status;
    replaceStatusDomPreservingFocus(
      container,
      RenderDrawerSaveStatusHtml(snapshot),
      fallbackFocusEl,
    );
    liveAnnouncer.textContent = formatStatusAnnouncement(snapshot);
    return;
  }

  const textEl = container.querySelector<HTMLElement>('[data-mj-ca-role="status-text"]');
  if (!textEl) {
    replaceStatusDomPreservingFocus(
      container,
      RenderDrawerSaveStatusHtml(snapshot),
      fallbackFocusEl,
    );
    return;
  }

  if (snapshot.Status === 'pending') {
    textEl.textContent = formatPendingText(snapshot);
  } else if (snapshot.Status === 'saving') {
    textEl.textContent = formatSavingText(snapshot);
  } else if (snapshot.Status === 'error') {
    textEl.textContent = `Save failed (${snapshot.PendingChangeCount} unsaved)`;
    const tooltipEl = container.querySelector<HTMLElement>('[data-mj-ca-role="status-tooltip"]');
    if (tooltipEl) {
      tooltipEl.title = snapshot.ErrorMessage || 'Could not save changes.';
    }
  } else {
    const subnoteEl = container.querySelector<HTMLElement>('[data-mj-ca-role="status-subnote"]');
    if (subnoteEl) {
      subnoteEl.textContent = `Auto-saves ${Math.round(snapshot.DebounceMs / MS_PER_SECOND)}s after edits`;
    }
  }
}

/**
 * Updates the Agent panel live save pill DOM in place without rebuilding action buttons on every
 * 100ms countdown tick — preserving mouse clicks, keyboard focus, and concise screen-reader announcements.
 */
export function UpdateAgentSavePillDom(
  container: HTMLElement,
  liveAnnouncer: HTMLElement,
  snapshot: BatcherStatusSnapshot,
  fallbackFocusEl?: HTMLElement | null,
): void {
  const prevStatus = container.dataset['mjCaRenderedStatus'];
  if (prevStatus !== snapshot.Status) {
    container.dataset['mjCaRenderedStatus'] = snapshot.Status;
    replaceStatusDomPreservingFocus(container, RenderAgentSavePillHtml(snapshot), fallbackFocusEl);
    liveAnnouncer.textContent = formatStatusAnnouncement(snapshot);
    return;
  }

  const textEl = container.querySelector<HTMLElement>('[data-mj-ca-role="status-text"]');
  if (!textEl) {
    replaceStatusDomPreservingFocus(container, RenderAgentSavePillHtml(snapshot), fallbackFocusEl);
    return;
  }

  if (snapshot.Status === 'pending') {
    textEl.textContent = formatPendingText(snapshot);
  } else if (snapshot.Status === 'saving') {
    textEl.textContent = formatSavingText(snapshot);
  } else if (snapshot.Status === 'error') {
    const tooltipEl = container.querySelector<HTMLElement>('[data-mj-ca-role="status-tooltip"]');
    if (tooltipEl) {
      tooltipEl.title = snapshot.ErrorMessage || 'Save failed.';
    }
  }
}

function findMatchingActionElement(
  container: HTMLElement,
  action: string,
  key: string | undefined,
  scope: string | undefined,
): HTMLElement | null {
  const candidates = container.querySelectorAll<HTMLElement>('[data-mj-ca-action]');
  for (const el of Array.from(candidates)) {
    if (el.dataset['mjCaAction'] !== action) {
      continue;
    }
    if (key !== undefined && el.dataset['mjCaKey'] !== key) {
      continue;
    }
    if (scope !== undefined && el.dataset['mjCaScope'] !== scope) {
      continue;
    }
    if (!isElementDisabled(el)) {
      return el;
    }
  }
  return null;
}

function findCardFallbackFocusTarget(container: HTMLElement, cardKey: string): HTMLElement | null {
  const cards = container.querySelectorAll<HTMLElement>('[data-mj-ca-card-key]');
  for (const card of Array.from(cards)) {
    if (card.dataset['mjCaCardKey'] !== cardKey) {
      continue;
    }
    const focusable = card.querySelector<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), [tabindex="0"]',
    );
    if (focusable) {
      return focusable;
    }
  }
  return null;
}

function isElementDisabled(el: HTMLElement): boolean {
  return (el as HTMLButtonElement | HTMLInputElement).disabled === true;
}

/**
 * Captures focused control identity inside `container` using safe dataset matching (zero CSS
 * selector interpolation), runs `renderFn`, then restores scroll position and focus with
 * graceful fallback to the same card's first control or `fallbackFocusEl`.
 */
export function RenderPreservingScrollAndFocus(
  container: HTMLElement,
  renderFn: () => void,
  fallbackFocusEl?: HTMLElement | null,
): void {
  const savedScrollTop = container.scrollTop;
  const active = document.activeElement;
  let capturedAction: string | undefined;
  let capturedKey: string | undefined;
  let capturedScope: string | undefined;
  let capturedCardKey: string | undefined;
  let hadFocusInside = false;

  if (active instanceof HTMLElement && container.contains(active)) {
    hadFocusInside = true;
    capturedAction = active.dataset['mjCaAction'];
    capturedKey = active.dataset['mjCaKey'];
    capturedScope = active.dataset['mjCaScope'];
    const cardEl = active.closest<HTMLElement>('[data-mj-ca-card-key]');
    capturedCardKey = cardEl?.dataset['mjCaCardKey'];
  }

  renderFn();
  container.scrollTop = savedScrollTop;

  if (!hadFocusInside) {
    return;
  }

  let nextTarget: HTMLElement | null = null;
  if (capturedAction) {
    nextTarget = findMatchingActionElement(container, capturedAction, capturedKey, capturedScope);
  }
  if (!nextTarget && capturedCardKey) {
    nextTarget = findCardFallbackFocusTarget(container, capturedCardKey);
  }
  if (!nextTarget && fallbackFocusEl && fallbackFocusEl.isConnected) {
    nextTarget = fallbackFocusEl;
  }
  nextTarget?.focus({ preventScroll: true });
}
