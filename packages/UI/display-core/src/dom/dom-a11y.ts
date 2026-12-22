/**
 * Shared WCAG 2.1 AA accessibility, SVG/DOM construction, and CSV export helpers
 * for all L1 vanilla DOM display controllers.
 * Zero MJ runtime, zero frameworks, zero raw color literals.
 */

import type { DisplayRecord } from '../types/dataset-schema.js';
import { IdsEqual, NormalizeIdKey } from '../utils/id-compare.util.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const FORMULA_TRIGGER_RE = /^[=+\-@\t\r]/; // OWASP CSV formula-injection leading characters
const INTERACTIVE_TAGS = new Set(['BUTTON', 'INPUT', 'TEXTAREA', 'SELECT', 'A']);

/** Applies visually-hidden styles while keeping the element accessible to screen readers. */
export function ApplySrOnlyStyles(el: HTMLElement): void {
  el.style.position = 'absolute';
  el.style.width = '1px';
  el.style.height = '1px';
  el.style.padding = '0';
  el.style.margin = '-1px';
  el.style.overflow = 'hidden';
  el.style.clip = 'rect(0, 0, 0, 0)';
  el.style.whiteSpace = 'nowrap';
  el.style.border = '0';
}

/** Creates an accessible off-screen live region for dynamic status announcements. */
export function CreateLiveRegion(
  doc: Document,
  politeness: 'polite' | 'assertive' = 'polite',
): HTMLElement {
  const region = doc.createElement('div');
  region.setAttribute('role', 'status');
  region.setAttribute('aria-live', politeness);
  region.setAttribute('aria-atomic', 'true');
  region.setAttribute('data-mj-live-region', 'true');
  ApplySrOnlyStyles(region);
  return region;
}

/** Writes an announcement into a live region, forcing update when text repeats. */
export function AnnounceToLiveRegion(region: HTMLElement | null, message: string): void {
  if (!region) return;
  if (region.textContent === message) {
    region.textContent = '';
  }
  region.textContent = message;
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
  const table = CreateHtmlElement(doc, 'table', { 'data-mj-sr-fallback': 'true' });
  ApplySrOnlyStyles(table);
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
    for (const cell of row) {
      tr.appendChild(CreateHtmlElement(doc, 'td', undefined, cell));
    }
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  return table;
}

/** Applies roving `tabindex` so exactly one item in `items` holds `tabindex="0"`. */
export function SetRovingTabIndex(items: readonly (HTMLElement | SVGElement)[], activeIndex: number): void {
  if (items.length === 0) return;
  const clamped = Math.max(0, Math.min(items.length - 1, activeIndex));
  items.forEach((el, idx) => {
    el.setAttribute('tabindex', idx === clamped ? '0' : '-1');
  });
}

/** Moves roving focus by `delta` with wrap-around and returns the new focused index. */
export function MoveRovingFocus(
  items: readonly (HTMLElement | SVGElement)[],
  currentIndex: number,
  delta: number,
): number {
  if (items.length === 0) return -1;
  const len = items.length;
  const nextIndex = ((currentIndex + delta) % len + len) % len;
  SetRovingTabIndex(items, nextIndex);
  const nextEl = items[nextIndex];
  if (nextEl && typeof (nextEl as HTMLElement).focus === 'function') {
    (nextEl as HTMLElement).focus();
  }
  return nextIndex;
}

/** Escapes a CSV cell per RFC-4180 while neutralizing spreadsheet formula triggers. */
export function EscapeCsvCell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return '';
  const raw = String(value);
  const safe = FORMULA_TRIGGER_RE.test(raw) ? `'${raw}` : raw;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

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
  const visited = new Set<string>();
  while (cursor && !visited.has(cursor)) {
    if (cursor === targetNodeKey) return true;
    visited.add(cursor);
    cursor = parentLookup.get(cursor) ?? null;
  }
  return false;
}
