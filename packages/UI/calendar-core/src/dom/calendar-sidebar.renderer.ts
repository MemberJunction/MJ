/**
 * Focused L1 DOM renderer for the optional Unified Calendar sidebar
 * (6x7 Mini-Month navigator + Multi-Account Calendar Sources visibility panel).
 */

import type { CalendarEventModel, CalendarSourceSummary } from '../types/calendar-models.js';
import {
  AddCalendarDays,
  ComputeMiniMonthGrid,
  FormatCalendarDateKey,
  ParseCalendarDateKey,
} from '../engines/calendar-layout.engine.js';
import { CalendarDomListenerBag, CreateBtn, CreateEl } from './dom-helpers.js';

/** Parameters for {@link RenderCalendarSidebar}. */
export interface CalendarSidebarRenderParams {
  Doc: Document;
  AnchorDateKey: string;
  TodayKey: string;
  ShowMiniMonth: boolean;
  ShowCalendarSources: boolean;
  IsLoading?: boolean;
  Sources: readonly CalendarSourceSummary[];
  Events: readonly CalendarEventModel[];
  Listeners: CalendarDomListenerBag;
  OnSelectDate: (dateKey: string) => void;
  OnToggleSource: (sourceId: string, visible: boolean) => void;
}

const MINI_MONTH_WEEKDAYS: readonly string[] = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];

/** Render the optional left sidebar containing Mini-Month and/or Multi-Account Calendar Sources. */
export function RenderCalendarSidebar(params: CalendarSidebarRenderParams): HTMLElement {
  const { Doc, AnchorDateKey, TodayKey, ShowMiniMonth, ShowCalendarSources, Sources, Events, Listeners } = params;
  const sidebar = CreateEl(Doc, 'aside', 'mj-cal-sidebar');
  sidebar.setAttribute('aria-label', 'Calendar navigation and sources');
  sidebar.dataset['testid'] = 'cal-sidebar';

  if (ShowMiniMonth) {
    sidebar.appendChild(buildMiniMonthSection(Doc, AnchorDateKey, TodayKey, Events, Listeners, params.OnSelectDate));
  }

  if (ShowCalendarSources) {
    sidebar.appendChild(buildSourcesSection(Doc, Sources, Boolean(params.IsLoading), Listeners, params.OnToggleSource));
  }

  return sidebar;
}

function buildMiniMonthSection(
  doc: Document,
  anchorDateKey: string,
  todayKey: string,
  events: readonly CalendarEventModel[],
  listeners: CalendarDomListenerBag,
  onSelectDate: (dateKey: string) => void,
): HTMLElement {
  const anchorDate = ParseCalendarDateKey(anchorDateKey);
  const miniWrap = CreateEl(doc, 'div', 'mj-cal-mini-month');
  miniWrap.dataset['testid'] = 'cal-mini-month';

  const miniHead = CreateEl(doc, 'div', 'mj-cal-mini-head');
  const monthLabel = anchorDate.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  miniHead.appendChild(CreateEl(doc, 'span', 'mj-cal-mini-title', monthLabel));

  const navBtns = CreateEl(doc, 'div', 'mj-cal-mini-nav');
  const prevM = CreateBtn(doc, 'mj-cal-icon-btn', '‹', 'cal-mini-prev-month');
  prevM.setAttribute('aria-label', 'Previous month');
  const nextM = CreateBtn(doc, 'mj-cal-icon-btn', '›', 'cal-mini-next-month');
  nextM.setAttribute('aria-label', 'Next month');

  listeners.Add(prevM, 'click', () => {
    const prev = new Date(anchorDate.getFullYear(), anchorDate.getMonth() - 1, 1);
    onSelectDate(FormatCalendarDateKey(prev));
  });
  listeners.Add(nextM, 'click', () => {
    const next = new Date(anchorDate.getFullYear(), anchorDate.getMonth() + 1, 1);
    onSelectDate(FormatCalendarDateKey(next));
  });
  navBtns.append(prevM, nextM);
  miniHead.appendChild(navBtns);
  miniWrap.appendChild(miniHead);

  const grid = CreateEl(doc, 'div', 'mj-cal-mini-grid');
  for (const w of MINI_MONTH_WEEKDAYS) {
    grid.appendChild(CreateEl(doc, 'span', 'mj-cal-mini-dow', w));
  }
  const cells = ComputeMiniMonthGrid(anchorDateKey, anchorDateKey, todayKey, events);
  for (const cell of cells) {
    const btn = CreateBtn(doc, 'mj-cal-mini-day', String(cell.DayNumber), `cal-mini-day-${cell.DateKey}`);
    btn.dataset['otherMonth'] = String(!cell.IsCurrentMonth);
    btn.dataset['today'] = String(cell.IsToday);
    btn.dataset['selected'] = String(cell.IsSelected);
    btn.dataset['hasEvents'] = String(cell.EventCount > 0);
    btn.setAttribute('aria-label', cell.DateKey);
    listeners.Add(btn, 'click', () => onSelectDate(cell.DateKey));
    grid.appendChild(btn);
  }
  miniWrap.appendChild(grid);
  return miniWrap;
}

function buildSourcesSection(
  doc: Document,
  sources: readonly CalendarSourceSummary[],
  isLoading: boolean,
  listeners: CalendarDomListenerBag,
  onToggleSource: (sourceId: string, visible: boolean) => void,
): HTMLElement {
  const srcWrap = CreateEl(doc, 'div', 'mj-cal-sources');
  srcWrap.dataset['testid'] = 'cal-sources-panel';
  srcWrap.appendChild(CreateEl(doc, 'div', 'mj-cal-section-label', 'My Calendars'));

  if (sources.length === 0) {
    if (isLoading) {
      for (let i = 0; i < 3; i++) {
        const sk = CreateEl(doc, 'div', 'mj-cal-source-skeleton');
        sk.append(CreateEl(doc, 'span', 'mj-cal-skeleton-dot'), CreateEl(doc, 'span', 'mj-cal-skeleton-line'));
        srcWrap.appendChild(sk);
      }
      return srcWrap;
    }
    srcWrap.appendChild(CreateEl(doc, 'div', 'mj-cal-card-secondary', 'No calendar sources connected.'));
    return srcWrap;
  }

  const list = CreateEl(doc, 'div', 'mj-cal-sources-list');
  for (const src of sources) {
    const row = CreateEl(doc, 'label', 'mj-cal-source-item');
    row.dataset['testid'] = `cal-source-${src.SourceID}`;

    const checkbox = doc.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.className = 'mj-cal-source-checkbox';
    checkbox.checked = src.Visible;
    checkbox.setAttribute('aria-label', `Toggle ${src.DisplayName}`);
    listeners.Add(checkbox, 'change', () => onToggleSource(src.SourceID, checkbox.checked));

    const dot = CreateEl(doc, 'span', 'mj-cal-source-dot');
    dot.dataset['slot'] = src.ColorSlot;

    const textWrap = CreateEl(doc, 'span', 'mj-cal-source-text');
    textWrap.appendChild(CreateEl(doc, 'span', 'mj-cal-source-name', src.DisplayName));
    textWrap.appendChild(CreateEl(doc, 'span', 'mj-cal-source-email', src.AccountEmail));

    row.append(checkbox, dot, textWrap);
    if (src.HealthStatus !== 'Healthy') {
      const badge = CreateEl(
        doc,
        'span',
        'mj-cal-health-badge',
        src.HealthStatus === 'ReadOnly' ? 'Read-only' : src.HealthStatus,
      );
      badge.dataset['health'] = src.HealthStatus;
      if (src.RemediationHint) badge.title = src.RemediationHint;
      row.appendChild(badge);
    }
    list.appendChild(row);
  }
  srcWrap.appendChild(list);
  return srcWrap;
}

/** Step a civil date key by `deltaDays`. */
export function StepSidebarDateKey(dateKey: string, deltaDays: number): string {
  return AddCalendarDays(dateKey, deltaDays);
}
