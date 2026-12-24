import type {
  CalendarItem,
  CalendarMode,
  CalendarWeekSpanLayout,
  DisplayRecord,
} from '@memberjunction/display-core';

/** Context passed to custom `EventTemplate` or `AgendaItemTemplate` slots. */
export interface CalendarEventTemplateContext {
  $implicit: CalendarItem;
  Item: CalendarItem;
  Record: DisplayRecord;
  Title: string;
  ColorToken: string;
  EventKey: string;
}

/** Precomputed week row layout inside month mode. */
export interface CalendarWeekRenderRow {
  Days: Date[];
  Layout: CalendarWeekSpanLayout;
}

/** Legend chip descriptor for categorical Color-By pills. */
export interface CalendarLegendChip {
  Value: string;
  ColorToken: string;
  Count: number;
}

/** Serializable state snapshot for {@link MJCalendarComponent}. */
export interface CalendarComponentState {
  Mode: CalendarMode;
  AnchorDateIso: string;
  ShowMiniMonth: boolean;
  SelectedEventKey: string | null;
}

/** Supported calendar modes for toolbar toggle rendering. */
export interface CalendarModeOption {
  Key: CalendarMode;
  Label: string;
}

/** Available mode options in canonical order. */
export const CALENDAR_MODE_OPTIONS: readonly CalendarModeOption[] = [
  { Key: 'month', Label: 'Month' },
  { Key: 'week', Label: 'Week' },
  { Key: 'day', Label: 'Day' },
  { Key: 'agenda', Label: 'Agenda' },
];
