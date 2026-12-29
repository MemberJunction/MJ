/**
 * Runtime Visual `L0–L5` Layer X-Ray DEV Overlay Controller.
 *
 * Pure L1 vanilla DOM controller — NOT a component prop or Angular `@Input()`.
 * Zero DOM overhead when inactive: only mounts the floating Legend HUD and sets
 * `html[data-mj-layer-xray="true"]` while toggled on via `?mjLayerXRay=1`,
 * `Ctrl+Shift+L`, or `window.__mjToggleLayerXRay(force?)`.
 */

import { CreateHtmlElement } from './dom-a11y.js';

/** Attribute toggled on `document.documentElement` when Layer X-Ray is active. */
export const LAYER_XRAY_ATTR = 'data-mj-layer-xray';

/** Query parameter that auto-enables Layer X-Ray on boot (`?mjLayerXRay=1`). */
export const LAYER_XRAY_QUERY_PARAM = 'mjLayerXRay';

/** Passive host attribute naming the MJ UI architectural layer (`L1`, `L1A`, `L1R`, `L2A`, `L2R`, `L3A`, `L5`). */
export const LAYER_XRAY_UI_LAYER_ATTR = 'data-mj-ui-layer';

/** Passive host attribute naming the annotated controller or component host. */
export const LAYER_XRAY_UI_NAME_ATTR = 'data-mj-ui-name';

/** Prefix for per-layer visibility suppression attributes on `document.documentElement`. */
export const LAYER_XRAY_HIDE_ATTR_PREFIX = 'data-mj-xray-hide-';

/** Architectural layer codes visualized by Layer X-Ray. */
export type MJLayerXRayCode = 'L0' | 'L1' | 'L1A' | 'L1R' | 'L2A' | 'L2R' | 'L3A' | 'L5';

/** Legend entry metadata for a single layer group. */
interface LayerLegendGroup {
  readonly Key: string;
  readonly Label: string;
  readonly Description: string;
  readonly Layers: readonly MJLayerXRayCode[];
  readonly SwatchClass: string;
  readonly Toggleable: boolean;
}

const LAYER_LEGEND_GROUPS: readonly LayerLegendGroup[] = [
  {
    Key: 'l5',
    Label: 'L5',
    Description: 'Host App / Workspace',
    Layers: ['L5'],
    SwatchClass: 'mj-xray-swatch-l5',
    Toggleable: true,
  },
  {
    Key: 'l3a',
    Label: 'L3A',
    Description: 'Entity / Query Viewer',
    Layers: ['L3A'],
    SwatchClass: 'mj-xray-swatch-l3a',
    Toggleable: true,
  },
  {
    Key: 'l2',
    Label: 'L2A / L2R',
    Description: 'Data Viewer Orchestrator',
    Layers: ['L2A', 'L2R'],
    SwatchClass: 'mj-xray-swatch-l2',
    Toggleable: true,
  },
  {
    Key: 'l1-shell',
    Label: 'L1A / L1R',
    Description: 'Framework Containment Shell',
    Layers: ['L1A', 'L1R'],
    SwatchClass: 'mj-xray-swatch-l1-shell',
    Toggleable: true,
  },
  {
    Key: 'l1',
    Label: 'L1',
    Description: 'Vanilla DOM Controller',
    Layers: ['L1'],
    SwatchClass: 'mj-xray-swatch-l1',
    Toggleable: true,
  },
  {
    Key: 'l0',
    Label: 'L0',
    Description: 'Pure Logic Engines & Tokens (headless)',
    Layers: ['L0'],
    SwatchClass: 'mj-xray-swatch-l0',
    Toggleable: false,
  },
];

/** Options configuring {@link InstallLayerXRay}. */
export interface LayerXRayOptions {
  /** Target Document (defaults to global `document`). */
  Document?: Document;
  /** Target Window (defaults to `doc.defaultView ?? window`). */
  Window?: Window;
  /** Explicit initial active state (overrides URL query param when set). */
  InitialEnabled?: boolean;
  /** Check `?mjLayerXRay=1` on install (default `true`). */
  AutoCheckQueryParam?: boolean;
}

/** Handle returned by {@link InstallLayerXRay} for imperative control and teardown. */
export interface LayerXRayHandle {
  IsActive(): boolean;
  SetActive(enabled: boolean): void;
  Toggle(force?: boolean): boolean;
  RefreshCounts(): void;
  Destroy(): void;
}

interface LayerXRayWindowHost extends Window {
  __mjToggleLayerXRay?: (force?: boolean) => boolean;
  __mjLayerXRayHandle?: LayerXRayHandle;
}

function hasLayerXRayQueryParam(win: Window | null | undefined): boolean {
  if (!win?.location?.search) {
    return false;
  }
  const params = new URLSearchParams(win.location.search);
  const raw = params.get(LAYER_XRAY_QUERY_PARAM);
  return raw === '1' || raw === 'true';
}

function countElementsForLayers(doc: Document, layers: readonly MJLayerXRayCode[]): number {
  let count = 0;
  for (const layer of layers) {
    count += doc.querySelectorAll(`[${LAYER_XRAY_UI_LAYER_ATTR}="${layer}"]`).length;
  }
  return count;
}

/** Returns `true` when Layer X-Ray is currently active on `doc`. */
export function IsLayerXRayActive(doc?: Document): boolean {
  const targetDoc = doc ?? (typeof document !== 'undefined' ? document : null);
  return targetDoc?.documentElement?.getAttribute(LAYER_XRAY_ATTR) === 'true';
}

/**
 * Installs the zero-overhead DEV-only `L0–L5` Layer X-Ray keyboard listener (`Ctrl+Shift+L`),
 * URL query param check (`?mjLayerXRay=1`), and `window.__mjToggleLayerXRay` helper.
 * Idempotent per `Window` instance.
 */
export function InstallLayerXRay(options: LayerXRayOptions = {}): LayerXRayHandle {
  const doc = options.Document ?? (typeof document !== 'undefined' ? document : null);
  const win = (options.Window ?? doc?.defaultView ?? (typeof window !== 'undefined' ? window : null)) as LayerXRayWindowHost | null;

  if (!doc) {
    return {
      IsActive: () => false,
      SetActive: () => undefined,
      Toggle: () => false,
      RefreshCounts: () => undefined,
      Destroy: () => undefined,
    };
  }

  if (win?.__mjLayerXRayHandle) {
    if (options.InitialEnabled !== undefined) {
      win.__mjLayerXRayHandle.SetActive(options.InitialEnabled);
    }
    return win.__mjLayerXRayHandle;
  }

  let active = false;
  let destroyed = false;
  let hudEl: HTMLElement | null = null;
  let mutationObserver: MutationObserver | null = null;
  let pendingCountRaf: number | null = null;
  const hiddenGroups = new Set<string>();
  const countEls = new Map<string, HTMLElement>();

  const clearHideAttributes = (): void => {
    for (const group of LAYER_LEGEND_GROUPS) {
      doc.documentElement.removeAttribute(`${LAYER_XRAY_HIDE_ATTR_PREFIX}${group.Key}`);
    }
    hiddenGroups.clear();
  };

  const refreshCounts = (): void => {
    if (!active || !hudEl) return;
    for (const group of LAYER_LEGEND_GROUPS) {
      const badge = countEls.get(group.Key);
      if (!badge) continue;
      const nextText = group.Toggleable ? String(countElementsForLayers(doc, group.Layers)) : 'pure';
      if (badge.textContent !== nextText) {
        badge.textContent = nextText;
      }
    }
  };

  const scheduleRefreshCounts = (): void => {
    if (!active || !hudEl || pendingCountRaf !== null) return;
    if (typeof requestAnimationFrame === 'function') {
      pendingCountRaf = requestAnimationFrame(() => {
        pendingCountRaf = null;
        refreshCounts();
      });
    } else {
      refreshCounts();
    }
  };

  const unmountHud = (): void => {
    if (pendingCountRaf !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(pendingCountRaf);
      pendingCountRaf = null;
    }
    if (mutationObserver) {
      mutationObserver.disconnect();
      mutationObserver = null;
    }
    if (hudEl) {
      hudEl.remove();
      hudEl = null;
    }
    countEls.clear();
  };

  const mountHud = (): void => {
    unmountHud();
    const container = doc.body ?? doc.documentElement;
    if (!container) return;

    const hud = CreateHtmlElement(doc, 'aside', {
      class: 'mj-xray-hud',
      'data-mj-xray-hud': 'true',
      role: 'region',
      'aria-label': 'MJ Layer X-Ray Legend',
    });

    const header = CreateHtmlElement(doc, 'div', { class: 'mj-xray-hud-header' });
    const titleWrap = CreateHtmlElement(doc, 'div', { class: 'mj-xray-hud-title-wrap' });
    titleWrap.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-xray-hud-dot', 'aria-hidden': 'true' }));
    titleWrap.appendChild(CreateHtmlElement(doc, 'strong', { class: 'mj-xray-hud-title' }, 'MJ Layer X-Ray'));
    header.appendChild(titleWrap);

    const closeBtn = CreateHtmlElement(
      doc,
      'button',
      {
        type: 'button',
        class: 'mj-xray-hud-close',
        'data-mj-xray-close': 'true',
        'aria-label': 'Close Layer X-Ray (Ctrl+Shift+L)',
        title: 'Close (Ctrl+Shift+L)',
      },
      'Close (Ctrl+Shift+L)',
    );
    closeBtn.addEventListener('click', () => setActive(false));
    header.appendChild(closeBtn);
    hud.appendChild(header);

    const list = CreateHtmlElement(doc, 'ul', { class: 'mj-xray-hud-list' });
    for (const group of LAYER_LEGEND_GROUPS) {
      const li = CreateHtmlElement(doc, 'li', { class: 'mj-xray-hud-item' });
      const label = CreateHtmlElement(doc, 'label', { class: 'mj-xray-hud-label' });

      if (group.Toggleable) {
        const checkbox = CreateHtmlElement(doc, 'input', {
          type: 'checkbox',
          class: 'mj-xray-hud-checkbox',
          'data-mj-xray-toggle': group.Key,
          'aria-label': `Toggle ${group.Label} layer overlay`,
        });
        checkbox.checked = !hiddenGroups.has(group.Key);
        checkbox.addEventListener('change', () => {
          const attr = `${LAYER_XRAY_HIDE_ATTR_PREFIX}${group.Key}`;
          if (checkbox.checked) {
            hiddenGroups.delete(group.Key);
            doc.documentElement.removeAttribute(attr);
          } else {
            hiddenGroups.add(group.Key);
            doc.documentElement.setAttribute(attr, 'true');
          }
        });
        label.appendChild(checkbox);
      } else {
        label.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-xray-hud-spacer', 'aria-hidden': 'true' }));
      }

      label.appendChild(
        CreateHtmlElement(doc, 'span', { class: `mj-xray-swatch ${group.SwatchClass}`, 'aria-hidden': 'true' }),
      );
      label.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-xray-hud-code' }, group.Label));
      label.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-xray-hud-desc' }, group.Description));

      const countBadge = CreateHtmlElement(doc, 'span', {
        class: 'mj-xray-hud-count',
        'data-mj-xray-count': group.Key,
      });
      countEls.set(group.Key, countBadge);
      label.appendChild(countBadge);

      li.appendChild(label);
      list.appendChild(li);
    }

    hud.appendChild(list);
    container.appendChild(hud);
    hudEl = hud;
    refreshCounts();

    if (typeof MutationObserver !== 'undefined' && doc.body) {
      mutationObserver = new MutationObserver((records) => {
        if (hudEl && records.every((rec) => hudEl!.contains(rec.target))) {
          return;
        }
        scheduleRefreshCounts();
      });
      mutationObserver.observe(doc.body, { childList: true, subtree: true });
    }
  };

  const setActive = (enabled: boolean): void => {
    if (destroyed) return;
    if (enabled === active) {
      if (active) refreshCounts();
      return;
    }
    active = enabled;
    if (active) {
      doc.documentElement.setAttribute(LAYER_XRAY_ATTR, 'true');
      mountHud();
    } else {
      doc.documentElement.removeAttribute(LAYER_XRAY_ATTR);
      clearHideAttributes();
      unmountHud();
    }
  };

  const toggle = (force?: boolean): boolean => {
    const next = force !== undefined ? Boolean(force) : !active;
    setActive(next);
    return active;
  };

  const isEditableEventTarget = (target: EventTarget | null): boolean => {
    if (!target || typeof (target as Element).closest !== 'function') return false;
    const el = target as Element;
    return Boolean(
      el.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""], .monaco-editor, .cm-editor, .CodeMirror'),
    );
  };

  const onKeyDown = (ev: KeyboardEvent): void => {
    if (destroyed) return;
    if (ev.ctrlKey && ev.shiftKey && !ev.altKey && !ev.metaKey && ev.key.toLowerCase() === 'l') {
      if (isEditableEventTarget(ev.target)) {
        return;
      }
      ev.preventDefault();
      toggle();
    }
  };

  const keyTarget: EventTarget = win ?? doc;
  keyTarget.addEventListener('keydown', onKeyDown as EventListener);

  const handle: LayerXRayHandle = {
    IsActive: () => active,
    SetActive: setActive,
    Toggle: toggle,
    RefreshCounts: refreshCounts,
    Destroy: () => {
      if (destroyed) return;
      setActive(false);
      destroyed = true;
      keyTarget.removeEventListener('keydown', onKeyDown as EventListener);
      if (win && win.__mjLayerXRayHandle === handle) {
        delete win.__mjLayerXRayHandle;
        delete win.__mjToggleLayerXRay;
      }
    },
  };

  if (win) {
    win.__mjLayerXRayHandle = handle;
    win.__mjToggleLayerXRay = toggle;
  }

  const shouldEnableInitially =
    options.InitialEnabled !== undefined
      ? options.InitialEnabled
      : options.AutoCheckQueryParam !== false && hasLayerXRayQueryParam(win);

  if (shouldEnableInitially) {
    setActive(true);
  }

  return handle;
}
