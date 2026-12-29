/**
 * Shared WCAG 2.1 AA accessibility, SVG/DOM construction, and CSV export helpers
 * for all L1 vanilla DOM display controllers.
 *
 * Delegates live-region announcements and roving-tabindex resolution directly to
 * `@memberjunction/ui-primitives-core/core` (A1-A4, K2).
 * Zero MJ runtime, zero frameworks, zero raw color literals.
 */

import {
  AnnounceLive,
  ApplyRovingTabIndex,
  ResolveNextRovingIndex,
  type LivePoliteness,
  type StructuralDocument,
  type StructuralElement,
} from '@memberjunction/ui-primitives-core/core';
import type { DisplayRecord } from '../types/dataset-schema.js';
import { IdsEqual, NormalizeIdKey } from '../utils/id-compare.util.js';
import { EscapeCsvCell as CanonicalEscapeCsvCell, EscapeTsvCell as CanonicalEscapeTsvCell, EscapeXmlText } from '../utils/tabular-export.util.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const INTERACTIVE_TAGS = new Set(['BUTTON', 'INPUT', 'TEXTAREA', 'SELECT', 'A']);

let uidCounter = 0;

/** Generates a deterministic-prefix unique DOM id for ARIA relationships (`aria-describedby`, `aria-controls`, `headers`). */
export function NextA11yId(prefix: string): string {
  uidCounter += 1;
  return `mj-a11y-${prefix}-${uidCounter}`;
}

/** Applies visually-hidden styles while keeping the element accessible to screen readers. */
export function ApplySrOnlyStyles(el: HTMLElement): void {
  el.style.position = 'absolute';
  el.style.width = '1px';
  el.style.height = '1px';
  el.style.padding = '0';
  el.style.margin = '-1px';
  el.style.overflow = 'hidden';
  el.style.clip = 'rect(0, 0, 0, 0)';
  el.style.clipPath = 'inset(50%)';
  el.style.whiteSpace = 'nowrap';
  el.style.border = '0';
}

/**
 * Announces a dynamic status or alert message via the shared singleton live-region announcer
 * in `@memberjunction/ui-primitives-core/core` (A1-A4).
 */
export function AnnounceViaSharedRegion(
  message: string,
  politeness: LivePoliteness = 'polite',
  doc?: Document | null,
  source?: object,
): void {
  const structuralDoc: StructuralDocument | undefined = doc ? (doc as unknown as StructuralDocument) : undefined;
  AnnounceLive(message, politeness, structuralDoc, source);
}

/**
 * @deprecated Legacy helper retained only for external compatibility; all L1 display controllers
 * now route through {@link AnnounceViaSharedRegion} with zero per-widget live regions.
 */
export function CreateLiveRegion(
  doc: Document,
  politeness: LivePoliteness = 'polite',
): HTMLElement {
  const region = doc.createElement('div');
  region.setAttribute('role', politeness === 'assertive' ? 'alert' : 'status');
  region.setAttribute('aria-live', politeness);
  region.setAttribute('aria-atomic', 'true');
  region.setAttribute('data-mj-live-region', 'true');
  ApplySrOnlyStyles(region);
  return region;
}

/**
 * @deprecated Routes to {@link AnnounceViaSharedRegion}.
 */
export function AnnounceToLiveRegion(
  region: HTMLElement | null,
  message: string,
  politeness: LivePoliteness = 'polite',
): void {
  AnnounceViaSharedRegion(message, politeness, region?.ownerDocument);
}

/** Returns `true` when the environment signals `prefers-reduced-motion: reduce`. */
export function PrefersReducedMotion(win?: Window | null): boolean {
  const target = win ?? (typeof window !== 'undefined' ? window : null);
  if (!target || typeof target.matchMedia !== 'function') {
    return false;
  }
  return target.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Creates an HTML element with optional attributes and text content. */
export function CreateHtmlElement<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  attrs?: Readonly<Record<string, string>>,
  text?: string,
): HTMLElementTagNameMap[K] {
  const el = doc.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      el.setAttribute(k, v);
    }
  }
  if (text !== undefined) {
    el.textContent = text;
  }
  return el;
}

/** Creates an SVG element in the SVG namespace with optional attributes and text content. */
export function CreateSvgElement<K extends keyof SVGElementTagNameMap>(
  doc: Document,
  tag: K,
  attrs?: Readonly<Record<string, string>>,
  text?: string,
): SVGElementTagNameMap[K] {
  const el = doc.createElementNS(SVG_NS, tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      el.setAttribute(k, v);
    }
  }
  if (text !== undefined) {
    el.textContent = text;
  }
  return el;
}

/** Builds a screen-reader-only semantic data table fallback for visual modalities. */
export function BuildAccessibleDataTable(
  doc: Document,
  captionText: string,
  headers: readonly string[],
  rows: ReadonlyArray<ReadonlyArray<string>>,
): HTMLTableElement {
  const table = buildSemanticTable(doc, captionText, headers, rows, true);
  ApplySrOnlyStyles(table);
  return table;
}

/** Builds a visible plain semantic data table for the "View as table" toggle (T2-T3, D1). */
export function BuildVisibleDataTable(
  doc: Document,
  captionText: string,
  headers: readonly string[],
  rows: ReadonlyArray<ReadonlyArray<string>>,
): HTMLElement {
  const wrap = CreateHtmlElement(doc, 'div', {
    class: 'mj-a11y-data-table-wrap',
    'data-mj-table-view': 'true',
  });
  const table = buildSemanticTable(doc, captionText, headers, rows, false);
  table.className = 'mj-a11y-data-table';
  wrap.appendChild(table);
  return wrap;
}

function buildSemanticTable(
  doc: Document,
  captionText: string,
  headers: readonly string[],
  rows: ReadonlyArray<ReadonlyArray<string>>,
  srFallback: boolean,
): HTMLTableElement {
  const table = CreateHtmlElement(
    doc,
    'table',
    srFallback ? { 'data-mj-sr-fallback': 'true' } : { 'data-mj-visible-data-table': 'true' },
  );
  table.appendChild(CreateHtmlElement(doc, 'caption', undefined, captionText));

  const thead = doc.createElement('thead');
  const headerRow = doc.createElement('tr');
  for (const h of headers) {
    headerRow.appendChild(CreateHtmlElement(doc, 'th', { scope: 'col' }, h));
  }
  thead.appendChild(headerRow);
  table.appendChild(thead);

  const tbody = doc.createElement('tbody');
  for (const row of rows) {
    const tr = doc.createElement('tr');
    row.forEach((cell, idx) => {
      if (idx === 0) {
        tr.appendChild(CreateHtmlElement(doc, 'th', { scope: 'row' }, cell));
      } else {
        tr.appendChild(CreateHtmlElement(doc, 'td', undefined, cell));
      }
    });
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  return table;
}

/** Focuses an element and scrolls it into view with sticky-header clearance (F6). */
export function FocusElementWithClearance(el: HTMLElement | SVGElement | null | undefined): void {
  if (!el) return;
  if (typeof (el as HTMLElement).focus === 'function') {
    (el as HTMLElement).focus();
  }
  if (typeof el.scrollIntoView === 'function') {
    try {
      el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    } catch {
      // jsdom or older engines may not accept options object
    }
  }
}

/**
 * Applies roving `tabindex` via `@memberjunction/ui-primitives-core/core` `ApplyRovingTabIndex`
 * so strictly one item in `items` holds `tabindex="0"` (K2).
 */
export function SetRovingTabIndex(items: readonly (HTMLElement | SVGElement)[], activeIndex: number): void {
  if (items.length === 0) return;
  ApplyRovingTabIndex(items as unknown as readonly StructuralElement[], activeIndex);
}

/**
 * Moves roving focus by `delta` using `@memberjunction/ui-primitives-core/core` `ResolveNextRovingIndex`
 * with sticky-header clearance and returns the new focused index.
 */
export function MoveRovingFocus(
  items: readonly (HTMLElement | SVGElement)[],
  currentIndex: number,
  delta: number,
): number {
  if (items.length === 0) return -1;
  let nextIndex: number;
  if (delta === 1 || delta === -1) {
    const resolved = ResolveNextRovingIndex({
      Action: delta === 1 ? 'move-next' : 'move-prev',
      CurrentIndex: currentIndex,
      ItemCount: items.length,
    });
    nextIndex = resolved ?? 0;
  } else {
    const len = items.length;
    nextIndex = ((currentIndex + delta) % len + len) % len;
  }
  SetRovingTabIndex(items, nextIndex);
  FocusElementWithClearance(items[nextIndex]);
  return nextIndex;
}

/**
 * Wires a WCAG 1.4.13 compliant tooltip (V4):
 * - Opens on BOTH pointer hover (`mouseenter`) and keyboard focus (`focus`)
 * - Stays open while pointer hovers over either trigger or tooltip
 * - Closes on `Escape` without moving keyboard focus
 */
export function BindAccessibleTooltip(params: {
  Trigger: HTMLElement | SVGElement;
  Tooltip: HTMLElement;
  Listen: <T extends EventTarget>(target: T, type: string, listener: EventListenerOrEventListenerObject) => void;
  OnShow: () => void;
  OnHide: () => void;
}): void {
  const { Trigger, Tooltip, Listen, OnShow, OnHide } = params;
  let overTrigger = false;
  let overTooltip = false;
  let focused = false;

  const show = (): void => {
    Tooltip.setAttribute('aria-hidden', 'false');
    OnShow();
  };

  const hideIfUnengaged = (): void => {
    if (!overTrigger && !overTooltip && !focused) {
      Tooltip.setAttribute('aria-hidden', 'true');
      OnHide();
    }
  };

  Listen(Trigger, 'mouseenter', () => {
    overTrigger = true;
    show();
  });
  Listen(Trigger, 'mouseleave', () => {
    overTrigger = false;
    hideIfUnengaged();
  });
  Listen(Tooltip, 'mouseenter', () => {
    overTooltip = true;
  });
  Listen(Tooltip, 'mouseleave', () => {
    overTooltip = false;
    hideIfUnengaged();
  });
  Listen(Trigger, 'focus', () => {
    focused = true;
    show();
  });
  Listen(Trigger, 'blur', () => {
    focused = false;
    hideIfUnengaged();
  });
  Listen(Trigger, 'keydown', (ev) => {
    const ke = ev as KeyboardEvent;
    if (ke.key === 'Escape' && Tooltip.getAttribute('aria-hidden') === 'false') {
      ke.stopPropagation();
      overTrigger = false;
      overTooltip = false;
      Tooltip.setAttribute('aria-hidden', 'true');
      OnHide();
    }
  });
}

/** Configuration for an accessible modal dialog created by L1 controllers (Gantt/Calendar/Pivot/Hierarchy). */
export interface AccessibleDialogOptions {
  Title: string;
  MountTarget: HTMLElement;
  OpenerElement: HTMLElement | SVGElement | null;
  RenderBody: (body: HTMLElement, close: () => void) => void;
  RestoreFocus?: () => void;
  OnClose?: () => void;
}

/**
 * Opens an accessible modal dialog (`role="dialog" aria-modal="true" aria-labelledby`),
 * traps Tab inside the dialog, closes on Escape or backdrop click, and restores focus to `OpenerElement`.
 */
export function OpenAccessibleModalDialog(doc: Document, options: AccessibleDialogOptions): () => void {
  const titleId = NextA11yId('dialog-title');
  const backdrop = CreateHtmlElement(doc, 'div', {
    class: 'mj-a11y-dialog-backdrop',
    'data-mj-a11y-dialog-backdrop': 'true',
  });
  const dialog = CreateHtmlElement(doc, 'div', {
    class: 'mj-a11y-dialog',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-labelledby': titleId,
    tabindex: '-1',
    'data-mj-a11y-dialog': 'true',
  });
  const heading = CreateHtmlElement(doc, 'h2', { id: titleId, class: 'mj-a11y-dialog-title' }, options.Title);
  const body = CreateHtmlElement(doc, 'div', { class: 'mj-a11y-dialog-body' });
  dialog.appendChild(heading);
  dialog.appendChild(body);
  backdrop.appendChild(dialog);

  let closed = false;
  const close = (): void => {
    if (closed) return;
    closed = true;
    backdrop.remove();
    options.OnClose?.();
    if (options.RestoreFocus) {
      options.RestoreFocus();
    } else if (options.OpenerElement && options.OpenerElement.isConnected) {
      FocusElementWithClearance(options.OpenerElement);
    }
  };

  backdrop.addEventListener('click', (ev) => {
    if (ev.target === backdrop) {
      close();
    }
  });

  dialog.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopPropagation();
      close();
      return;
    }
    if (ev.key === 'Tab') {
      const focusables = Array.from(
        dialog.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      );
      if (focusables.length === 0) {
        ev.preventDefault();
        return;
      }
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      if (ev.shiftKey && doc.activeElement === first) {
        ev.preventDefault();
        last.focus();
      } else if (!ev.shiftKey && doc.activeElement === last) {
        ev.preventDefault();
        first.focus();
      }
    }
  });

  options.RenderBody(body, close);
  options.MountTarget.appendChild(backdrop);

  const firstInput = dialog.querySelector<HTMLElement>(
    'input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled])',
  );
  FocusElementWithClearance(firstInput ?? dialog);

  return close;
}

/** Escapes a CSV cell per RFC-4180 while neutralizing spreadsheet formula triggers on strings only. */
export function EscapeCsvCell(value: unknown): string {
  return CanonicalEscapeCsvCell(value);
}

/** Escapes a TSV cell while neutralizing spreadsheet formula triggers on strings only. */
export function EscapeTsvCell(value: unknown): string {
  return CanonicalEscapeTsvCell(value);
}

export { EscapeXmlText };

/** Converts a generic value into a readable display string without crashing on objects. */
export function FormatPlainValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

/** Resolves a deterministic row key from `record` using `keyField` or index fallback. */
export function ResolveRecordKey(
  record: Readonly<Record<string, unknown>>,
  keyField: string,
  fallbackIndex: number,
): string {
  const direct = record[keyField];
  if (direct !== null && direct !== undefined && String(direct).trim().length > 0) {
    return String(direct);
  }
  const lower = keyField.toLowerCase();
  for (const [k, v] of Object.entries(record)) {
    if (k.toLowerCase() === lower && v !== null && v !== undefined && String(v).trim().length > 0) {
      return String(v);
    }
  }
  return `row-${fallbackIndex}`;
}

/**
 * Returns `true` when an item-level `keydown` handler should ignore `ev` because the event
 * originated from a nested control or an editable/interactive element.
 */
export function ShouldIgnoreItemKeydown(ev: KeyboardEvent): boolean {
  const target = ev.target;
  const current = ev.currentTarget;
  if (current && target && target !== current) {
    return true;
  }
  if (target && typeof (target as HTMLElement).tagName === 'string') {
    const el = target as HTMLElement;
    if (el.isContentEditable) return true;
    if (INTERACTIVE_TAGS.has(el.tagName.toUpperCase())) return true;
  }
  return false;
}

/**
 * Case-insensitive (UUID-safe) cycle guard checking whether reparenting `nodeId`
 * under `candidateParentId` would introduce a self-loop or ancestor-descendant cycle.
 */
export function WouldCreateParentCycle(
  records: readonly DisplayRecord[],
  keyField: string,
  parentField: string,
  nodeId: string,
  candidateParentId: string,
): boolean {
  if (IdsEqual(nodeId, candidateParentId)) return true;
  const parentLookup = new Map<string, string | null>();
  records.forEach((rec, i) => {
    const id = NormalizeIdKey(ResolveRecordKey(rec, keyField, i));
    const rawParent = rec[parentField];
    const parentVal = rawParent != null && String(rawParent).trim() ? NormalizeIdKey(String(rawParent)) : null;
    parentLookup.set(id, parentVal);
  });

  const targetNodeKey = NormalizeIdKey(nodeId);
  let cursor: string | null = NormalizeIdKey(candidateParentId);
  const visited = new Set<string>([targetNodeKey]);
  while (cursor) {
    if (visited.has(cursor)) return true;
    visited.add(cursor);
    cursor = parentLookup.get(cursor) ?? null;
  }
  return false;
}
