/**
 * Shared L1 Vanilla DOM helpers for `@memberjunction/calendar-core/dom`.
 * Zero external framework or MJ runtime dependencies.
 */

import type { CalendarRecordLike } from '../types/calendar-models.js';

interface TrackedListener {
  Target: EventTarget;
  Type: string;
  Handler: EventListenerOrEventListenerObject;
  Options?: AddEventListenerOptions;
}

/** Deterministic DOM event listener registry cleaned up on `Clear()`. */
export class CalendarDomListenerBag {
  private readonly listeners: TrackedListener[] = [];

  public Add(
    target: EventTarget,
    type: string,
    handler: EventListenerOrEventListenerObject,
    options?: AddEventListenerOptions,
  ): void {
    target.addEventListener(type, handler, options);
    this.listeners.push({ Target: target, Type: type, Handler: handler, Options: options });
  }

  public Clear(): void {
    for (const item of this.listeners) {
      item.Target.removeEventListener(item.Type, item.Handler, item.Options);
    }
    this.listeners.length = 0;
  }
}

/** Create an HTML element with optional class name and text content. */
export function CreateEl<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className?: string,
  textContent?: string,
): HTMLElementTagNameMap[K] {
  const el = doc.createElement(tag);
  if (className) el.className = className;
  if (textContent !== undefined) el.textContent = textContent;
  return el;
}

/** Create a `<button type="button">` element with optional class, text, and `data-testid`. */
export function CreateBtn(
  doc: Document,
  className: string,
  textContent?: string,
  testId?: string,
): HTMLButtonElement {
  const btn = doc.createElement('button');
  btn.type = 'button';
  if (className) btn.className = className;
  if (textContent !== undefined) btn.textContent = textContent;
  if (testId) btn.dataset['testid'] = testId;
  return btn;
}

/** Create an HTML element with attribute map and optional text content. */
export function CreateHtmlEl<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  attrs?: Record<string, string>,
  textContent?: string,
): HTMLElementTagNameMap[K] {
  const el = doc.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      el.setAttribute(k, v);
    }
  }
  if (textContent !== undefined) el.textContent = textContent;
  return el;
}

/** Clear all children from an element without using `innerHTML`. */
export function ClearEl(el: HTMLElement): void {
  while (el.firstChild) {
    el.removeChild(el.firstChild);
  }
}

/** Assign roving `tabindex` across a list of focusable grid/event elements. */
export function SetRovingTabIndex(elements: readonly HTMLElement[], activeIndex: number): void {
  const clamped = elements.length === 0 ? -1 : Math.max(0, Math.min(elements.length - 1, activeIndex));
  for (let i = 0; i < elements.length; i++) {
    elements[i]!.tabIndex = i === clamped ? 0 : -1;
  }
}

/** Move roving focus by `delta` within `elements`. */
export function MoveRovingFocus(elements: readonly HTMLElement[], currentIndex: number, delta: number): void {
  if (elements.length === 0) return;
  const next = Math.max(0, Math.min(elements.length - 1, currentIndex + delta));
  SetRovingTabIndex(elements, next);
  elements[next]?.focus();
}

/** Resolve a stable key for a data-viewing record. */
export function ResolveCalendarRecordKey(
  record: CalendarRecordLike,
  keyField: string,
  fallbackIndex: number,
): string {
  const raw = record[keyField];
  if (raw !== null && raw !== undefined && String(raw).length > 0) {
    return String(raw);
  }
  return `row-${fallbackIndex}`;
}

/** Format a 24-hour clock hour for grid gutters (`8:00 AM` or `8 AM`). */
export function FormatClockHour(hour24: number, compact = false): string {
  const suffix = hour24 >= 12 ? 'PM' : 'AM';
  const h12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  return compact ? `${h12} ${suffix}` : `${h12}:00 ${suffix}`;
}

/** Format an ISO timestamp into short local clock time (`9:30 AM`). */
export function FormatShortClock(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}

/** Format an ISO start/end pair into a readable span (`9:30 AM – 10:30 AM`). */
export function FormatEventTimeSpan(startIso: string, endIso: string): string {
  return `${FormatShortClock(startIso)} – ${FormatShortClock(endIso)}`;
}
