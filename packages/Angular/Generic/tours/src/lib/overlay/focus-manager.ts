/**
 * @fileoverview Focus management and keyboard handling for Guided Tour steps (`WCAG 2.2 AA`):
 * - Programmatic focus move into step dialog on open, restore previous focus on close
 * - `Esc` dismisses active tour
 * - `F6` switches focus between non-modal (`Action`, `Beacon`) popovers and the anchored target
 * - Opt-in `Tab` focus cycling within modal (`Spotlight`, `Modal`) steps
 * @module @memberjunction/ng-tours
 */

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

export interface TourFocusManagerCallbacks {
  OnDismiss: () => void;
  OnNext?: () => void;
  OnBack?: () => void;
  IsModal: () => boolean;
  GetDialogElement: () => HTMLElement | null;
  GetAnchorElement: () => HTMLElement | null;
  /**
   * Optional predicate returning true when focus sits inside an allowed secondary overlay
   * (such as an expanded Sage voice/chat overlay) so modal Tab cycling does not trap or
   * yank keyboard focus out of that overlay (WCAG 2.1.2).
   */
  IsAllowedExternalFocus?: (element: Element | null) => boolean;
}

export class TourFocusManager {
  private _previouslyFocused: HTMLElement | null = null;
  private _attached = false;
  private _callbacks: TourFocusManagerCallbacks | null = null;
  private readonly _onKeyDown = (event: KeyboardEvent): void => this.handleKeyDown(event);

  /**
   * Saves the currently focused element (if outside the tour dialog) and attaches keyboard handlers.
   */
  public Attach(callbacks: TourFocusManagerCallbacks): void {
    this._callbacks = callbacks;
    if (!this._previouslyFocused && typeof document !== 'undefined') {
      const active = document.activeElement;
      const dialog = callbacks.GetDialogElement();
      if (active instanceof HTMLElement && (!dialog || !dialog.contains(active))) {
        this._previouslyFocused = active;
      }
    }

    if (!this._attached && typeof document !== 'undefined') {
      document.addEventListener('keydown', this._onKeyDown, true);
      this._attached = true;
    }
  }

  /**
   * Moves programmatic focus into the step dialog container (never the close button, so `:focus-visible`
   * ring only appears when the user navigates via keyboard).
   */
  public FocusStepDialog(): void {
    const dialog = this._callbacks?.GetDialogElement();
    if (!dialog) {
      return;
    }
    if (!dialog.hasAttribute('tabindex')) {
      dialog.setAttribute('tabindex', '-1');
    }
    dialog.focus({ preventScroll: true });
  }

  /**
   * Detaches listeners and restores focus to the element focused prior to the tour.
   */
  public DetachAndRestore(): void {
    if (this._attached && typeof document !== 'undefined') {
      document.removeEventListener('keydown', this._onKeyDown, true);
      this._attached = false;
    }

    const prev = this._previouslyFocused;
    this._previouslyFocused = null;
    this._callbacks = null;

    if (prev && prev.isConnected && typeof prev.focus === 'function') {
      prev.focus({ preventScroll: true });
    }
  }

  private handleKeyDown(event: KeyboardEvent): void {
    const callbacks = this._callbacks;
    if (!callbacks) {
      return;
    }

    const dialog = callbacks.GetDialogElement();
    const isModal = callbacks.IsModal();
    const withinDialog = isEventWithinDialog(dialog, event);

    if (event.key === 'Escape') {
      // Only dismiss the tour when focus/target is inside the tour dialog (or on a modal
      // step when focus fell back to document.body). Never hijack Escape from app menus/dialogs.
      const allowEscape =
        withinDialog ||
        (isModal &&
          typeof document !== 'undefined' &&
          (document.activeElement === null || document.activeElement === document.body));
      if (allowEscape) {
        event.preventDefault();
        event.stopPropagation();
        callbacks.OnDismiss();
      }
      return;
    }

    if (
      (event.key === 'ArrowLeft' || event.key === 'ArrowRight') &&
      withinDialog &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.shiftKey &&
      !isEditableKeyboardTarget(event.target) &&
      !isArrowNavigableWidgetTarget(event.target)
    ) {
      if (event.key === 'ArrowLeft' && callbacks.OnBack) {
        event.preventDefault();
        callbacks.OnBack();
        return;
      }
      if (event.key === 'ArrowRight' && callbacks.OnNext) {
        event.preventDefault();
        callbacks.OnNext();
        return;
      }
    }

    // F6 toggles focus between a non-modal popover and the anchored target element
    if (event.key === 'F6' && !callbacks.IsModal()) {
      const dialog = callbacks.GetDialogElement();
      const anchor = callbacks.GetAnchorElement();
      if (!dialog || !anchor) {
        return;
      }
      event.preventDefault();
      const active = typeof document !== 'undefined' ? document.activeElement : null;
      if (active instanceof HTMLElement && dialog.contains(active)) {
        const focusTarget = findFocusableInOrSelf(anchor);
        focusTarget.focus();
      } else {
        this.FocusStepDialog();
      }
      return;
    }

    // Modal focus trap for Tab / Shift+Tab
    if (event.key === 'Tab' && callbacks.IsModal()) {
      const active = typeof document !== 'undefined' ? document.activeElement : null;
      if (callbacks.IsAllowedExternalFocus?.(active)) {
        return;
      }
      const dialog = callbacks.GetDialogElement();
      if (!dialog) {
        return;
      }
      const focusables = getFocusableElements(dialog);
      if (focusables.length === 0) {
        event.preventDefault();
        dialog.focus({ preventScroll: true });
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];

      if (event.shiftKey && (active === first || !dialog.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !dialog.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    }
  }
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const nodes = container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR);
  const out: HTMLElement[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const el = nodes[i];
    if (el.offsetParent !== null || el.getClientRects?.().length > 0 || el.hasAttribute('tabindex')) {
      out.push(el);
    }
  }
  return out;
}

function findFocusableInOrSelf(el: HTMLElement): HTMLElement {
  if (el.matches(FOCUSABLE_SELECTOR)) {
    return el;
  }
  const child = el.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
  if (child) {
    return child;
  }
  if (!el.hasAttribute('tabindex')) {
    el.setAttribute('tabindex', '-1');
  }
  return el;
}

const ARROW_NAVIGABLE_ROLES = [
  'grid',
  'treegrid',
  'tablist',
  'tab',
  'tree',
  'treeitem',
  'menu',
  'menubar',
  'menuitem',
  'menuitemradio',
  'menuitemcheckbox',
  'listbox',
  'option',
  'slider',
  'spinbutton',
  'radiogroup',
  'radio',
];

const ARROW_NAVIGABLE_SELECTOR = ARROW_NAVIGABLE_ROLES.map((r) => `[role="${r}"]`).join(', ');

function isEventWithinDialog(dialog: HTMLElement | null, event: KeyboardEvent): boolean {
  if (!dialog) {
    return false;
  }
  if (event.target instanceof Node && dialog.contains(event.target)) {
    return true;
  }
  const active = typeof document !== 'undefined' ? document.activeElement : null;
  return active instanceof Node && dialog.contains(active);
}

function isArrowNavigableWidgetTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  return target.closest(ARROW_NAVIGABLE_SELECTOR) !== null;
}

function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName.toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') {
    return true;
  }
  return target.isContentEditable || target.getAttribute('contenteditable') === 'true';
}
