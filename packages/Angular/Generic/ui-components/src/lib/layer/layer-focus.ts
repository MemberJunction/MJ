/** Focus helpers for `MJLayerService`: which controls can take focus, and the trap for modal layers. */

const TAB_STOP_SELECTOR =
  'a[href], area[href], button, input, select, textarea, summary, iframe, audio[controls], video[controls], ' +
  '[contenteditable]:not([contenteditable="false"]), [tabindex]';

/**
 * True when `.focus()` on the element works. Hidden, inert and disabled elements are ruled out:
 * focusing one is a silent no-op, which would leave focus outside the layer.
 *
 * `display`, `hidden`, `inert` and a closed `<details>` remove a whole subtree, so ancestors are checked. `visibility` is
 * inherited and a child can turn it back on, so only the element's own computed value counts.
 */
export function CanTakeFocus(el: HTMLElement): boolean {
  if (el.matches(':disabled') || (el instanceof HTMLInputElement && el.type === 'hidden')) {
    return false;
  }
  const visibility = getComputedStyle(el).visibility;
  if (visibility === 'hidden' || visibility === 'collapse') {
    return false;
  }
  for (let current: HTMLElement | null = el; current; current = current.parentElement) {
    if (current.hasAttribute('hidden') || current.hasAttribute('inert')) {
      return false;
    }
    if (getComputedStyle(current).display === 'none' || isInClosedDetails(current)) {
      return false;
    }
  }
  return true;
}

/** A closed `<details>` hides everything but its first `<summary>`, without `display: none`. */
function isInClosedDetails(el: HTMLElement): boolean {
  const parent = el.parentElement;
  return parent instanceof HTMLDetailsElement && !parent.open && parent.querySelector(':scope > summary') !== el;
}

/** The controls Tab can reach inside `container`, in DOM order. */
export function TabStopsIn(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(TAB_STOP_SELECTOR)).filter(
    (el) => el.tabIndex >= 0 && CanTakeFocus(el) && !isPassedOverRadio(el, container)
  );
}

/** Tab enters a radio group at its checked radio, so the group's other radios are not stops. */
function isPassedOverRadio(el: HTMLElement, container: HTMLElement): boolean {
  if (!(el instanceof HTMLInputElement) || el.type !== 'radio' || !el.name || el.checked) {
    return false;
  }
  return Array.from(container.querySelectorAll<HTMLInputElement>('input[type="radio"]:checked')).some(
    (other) => other.name === el.name && other.form === el.form
  );
}

/** Focuses the first or last tab stop in `pane`, or `panel` itself when the layer has none. */
export function FocusEdge(edge: 'first' | 'last', pane: HTMLElement, panel: HTMLElement): void {
  (TabStopsIn(pane).at(edge === 'first' ? 0 : -1) ?? panel).focus();
}

/**
 * Focusable guards on each side of a layer's pane. Tab past an end lands on a guard, which hands
 * focus on instead of letting it reach the page behind. The browser still decides the order in
 * between, so radio groups and iframes behave normally.
 *
 * CDK's focus traps are not used because they count controls inside `inert` (a collapsed
 * `mj-accordion`) as stops, and the configurable one pulls focus back out of an inline `mj-dialog`
 * opened over the layer.
 */
export class MJLayerFocusGuards {
  private readonly startGuard: HTMLElement;
  private readonly endGuard: HTMLElement;

  constructor(pane: HTMLElement, onTabPastStart: () => void, onTabPastEnd: () => void) {
    this.startGuard = this.createGuard(pane.ownerDocument, onTabPastStart);
    this.endGuard = this.createGuard(pane.ownerDocument, onTabPastEnd);
    pane.before(this.startGuard);
    pane.after(this.endGuard);
  }

  public Destroy(): void {
    this.startGuard.remove();
    this.endGuard.remove();
  }

  private createGuard(doc: Document, onFocus: () => void): HTMLElement {
    const guard = doc.createElement('div');
    guard.className = 'mj-layer-focus-guard';
    guard.tabIndex = 0;
    guard.setAttribute('aria-hidden', 'true');
    guard.addEventListener('focus', onFocus);
    return guard;
  }
}
