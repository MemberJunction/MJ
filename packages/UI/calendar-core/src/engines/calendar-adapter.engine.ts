/**
 * Pure L0 adapter bridging Data-Viewing `CalendarItem` records and rich `CalendarEventModel`
 * events so the unified calendar engine operates over one canonical representation.
 */

import type {
  CalendarColorSlot,
  CalendarEventModel,
  CalendarItem,
  CalendarRecordLike,
} from '../types/calendar-models.js';
import { AddDays, FormatIsoDateLocal } from './calendar-date.utils.js';

const COLOR_SLOTS: readonly CalendarColorSlot[] = ['brand', 'success', 'info', 'warning', 'accent'];
const DEFAULT_TIMED_EVENT_DURATION_MS = 60 * 60 * 1000; // 1 hour fallback when timed record omits EndField

/** Deterministically maps a categorical string to a semantic calendar color slot. */
export function MapCategoryToColorSlot(category: string | null | undefined): CalendarColorSlot {
  const trimmed = category?.trim();
  if (!trimmed) return 'brand';
  let hash = 0;
  for (let i = 0; i < trimmed.length; i++) {
    hash = trimmed.charCodeAt(i) + ((hash << 5) - hash);
  }
  return COLOR_SLOTS[Math.abs(hash) % COLOR_SLOTS.length] ?? 'brand';
}

/** Converts a placed Data-Viewing `CalendarItem` into a `CalendarEventModel` projection. */
export function RecordItemToCalendarEventModel<TRecord extends CalendarRecordLike = CalendarRecordLike>(
  item: CalendarItem<TRecord>,
  options: {
    EventKey: string;
    Title: string;
    Category?: string | null;
    EndDate?: Date | null;
  },
): CalendarEventModel {
  const startIso = item.AllDay
    ? `${FormatIsoDateLocal(item.FirstDay)}T00:00:00.000Z`
    : item.Start.toISOString();
  const exclusiveEndDay = AddDays(item.LastDay, 1);
  const endIso = item.AllDay
    ? `${FormatIsoDateLocal(exclusiveEndDay)}T00:00:00.000Z`
    : (options.EndDate && options.EndDate.getTime() > item.Start.getTime()
        ? options.EndDate
        : new Date(item.Start.getTime() + DEFAULT_TIMED_EVENT_DURATION_MS)
      ).toISOString();

  return {
    ID: options.EventKey,
    SourceID: 'data-viewing::records',
    AccountID: 'data-viewing',
    CalendarID: 'records',
    ExternalEventID: options.EventKey,
    Subject: options.Title,
    StartIso: startIso,
    EndIso: endIso,
    IsAllDay: item.AllDay,
    IsOrganizer: true,
    Attendees: [],
    IsCancelled: false,
    ShowAs: 'busy',
    ResponseStatus: 'Accepted',
    ColorSlot: MapCategoryToColorSlot(options.Category),
    ProviderLabel: options.Category?.trim() || 'Record',
  };
}
