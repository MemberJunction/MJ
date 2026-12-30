/**
 * Pure L1R React 19 `<MJCalendar />` wrapper mounting {@link MJUnifiedCalendarController}.
 */

import { forwardRef, useEffect, useImperativeHandle, useRef, type CSSProperties } from 'react';
import type {
  CalendarDatasetSchemaLike,
  CalendarEventDossierModel,
  CalendarEventDraftInput,
  CalendarEventModel,
  CalendarFreeBusyInterval,
  CalendarIncompleteSourceModel,
  CalendarMode,
  CalendarRecordLike,
  CalendarRsvpAction,
  CalendarSourceSummary,
  UnifiedCalendarStateSnapshot,
} from '@memberjunction/calendar-core';
import {
  MJUnifiedCalendarController,
  type UnifiedCalendarCallbacks,
  type UnifiedCalendarOptions,
} from '@memberjunction/calendar-core/dom';

/** Imperative handle exposed by {@link MJCalendar}. */
export interface MJCalendarHandle {
  SetMode: (mode: CalendarMode) => boolean;
  Today: () => void;
  Next: () => void;
  Previous: () => void;
  SelectDate: (dateKey: string) => void;
  OpenCreateModal: (defaultDateKey?: string, defaultStartHour?: number) => void;
  SelectEventByID: (eventId: string | null) => void;
  SelectRecord: (eventKey: string) => boolean;
  ClearSelection: () => void;
  MoveEvent: (eventKey: string, deltaDays: number) => boolean;
  ResizeEvent: (eventKey: string, nextEndDate: Date) => boolean;
  QuickCreate: (day: Date) => boolean;
  GetState: () => UnifiedCalendarStateSnapshot | null;
  RestoreState: (state: Partial<UnifiedCalendarStateSnapshot>) => void;
}

/** Strict-PascalCase props for {@link MJCalendar} (L1R). */
export interface MJCalendarProps {
  ClassName?: string;
  Style?: CSSProperties;
  TestId?: string;
  InnerTestId?: string;
  // Data-Viewing props
  Records?: CalendarRecordLike[];
  Schema?: CalendarDatasetSchemaLike | null;
  StartField?: string;
  EndField?: string;
  TitleField?: string;
  ColorByField?: string;
  RowKeyField?: string;
  DeniedFields?: readonly string[];
  MaxVisibleLanes?: number;
  ShowColorLegend?: boolean;
  AllowDragReschedule?: boolean;
  AllowResize?: boolean;
  EnableQuickCreate?: boolean;
  ReadOnly?: boolean;
  KeyboardNavigation?: boolean;
  AriaLabel?: string;
  EmptyMessage?: string;
  // Multi-account / Inbox gated props (all OFF by default)
  Events?: CalendarEventModel[];
  ShowCalendarSources?: boolean;
  CalendarSources?: CalendarSourceSummary[];
  ShowMiniMonth?: boolean;
  ShowConflictIndicators?: boolean;
  Conflicts?: CalendarFreeBusyInterval[];
  IncompleteSources?: CalendarIncompleteSourceModel[];
  ShowRsvpIndicators?: boolean;
  ShowCurrentTimeLine?: boolean;
  IsLoading?: boolean;
  ShowNewEventButton?: boolean;
  ShowTimeZonePill?: boolean;
  ShowDetailDrawer?: boolean;
  ActiveDossier?: CalendarEventDossierModel | null;
  IsLoadingDossier?: boolean;
  // Navigation & mode props
  Mode?: CalendarMode;
  EnabledModes?: readonly CalendarMode[];
  WorkweekOnly?: boolean;
  AnchorDate?: Date;
  AnchorDateKey?: string;
  Now?: Date;
  SelectedEventID?: string | null;
  // Callbacks (full bag + top-level convenience handlers)
  Callbacks?: UnifiedCalendarCallbacks;
  OnToggleCalendarSource?: (sourceId: string, visible: boolean) => void;
  OnRespondRsvp?: (event: CalendarEventModel, response: CalendarRsvpAction) => Promise<{ Success: boolean; ErrorMessage?: string }>;
  OnProposeNewTime?: (event: CalendarEventModel) => void;
  OnCreateEvent?: (draft: CalendarEventDraftInput) => Promise<{ Success: boolean; Event?: CalendarEventModel; ErrorMessage?: string }>;
  OnEventClick?: (event: CalendarEventModel) => void;
  OnSlotClick?: (dateKey: string, startHour?: number) => void;
  OnViewModeChanged?: (mode: CalendarMode) => void;
  OnDateRangeChanged?: (windowStartIso: string, windowEndIso: string, anchorDateKey: string) => void;
}

function buildOptions(props: MJCalendarProps): UnifiedCalendarOptions {
  const mergedCallbacks: UnifiedCalendarCallbacks = {
    ...(props.Callbacks ?? {}),
    ...(props.OnToggleCalendarSource ? { OnToggleCalendarSource: props.OnToggleCalendarSource } : {}),
    ...(props.OnRespondRsvp ? { OnRespondRsvp: props.OnRespondRsvp } : {}),
    ...(props.OnProposeNewTime ? { OnProposeNewTime: props.OnProposeNewTime } : {}),
    ...(props.OnCreateEvent ? { OnCreateEvent: props.OnCreateEvent } : {}),
    ...(props.OnEventClick ? { OnEventClick: props.OnEventClick } : {}),
    ...(props.OnSlotClick ? { OnSlotClick: props.OnSlotClick } : {}),
    ...(props.OnViewModeChanged ? { OnViewModeChanged: props.OnViewModeChanged } : {}),
    ...(props.OnDateRangeChanged ? { OnDateRangeChanged: props.OnDateRangeChanged } : {}),
  };

  return {
    Records: props.Records,
    Schema: props.Schema,
    StartField: props.StartField,
    EndField: props.EndField,
    TitleField: props.TitleField,
    ColorByField: props.ColorByField,
    RowKeyField: props.RowKeyField,
    DeniedFields: props.DeniedFields,
    MaxVisibleLanes: props.MaxVisibleLanes,
    ShowColorLegend: props.ShowColorLegend,
    AllowDragReschedule: props.AllowDragReschedule,
    AllowResize: props.AllowResize,
    EnableQuickCreate: props.EnableQuickCreate,
    ReadOnly: props.ReadOnly,
    KeyboardNavigation: props.KeyboardNavigation,
    AriaLabel: props.AriaLabel,
    EmptyMessage: props.EmptyMessage,
    Events: props.Events,
    ShowCalendarSources: props.ShowCalendarSources,
    CalendarSources: props.CalendarSources,
    ShowMiniMonth: props.ShowMiniMonth,
    ShowConflictIndicators: props.ShowConflictIndicators,
    Conflicts: props.Conflicts,
    IncompleteSources: props.IncompleteSources,
    ShowRsvpIndicators: props.ShowRsvpIndicators,
    ShowCurrentTimeLine: props.ShowCurrentTimeLine,
    IsLoading: props.IsLoading,
    ShowNewEventButton: props.ShowNewEventButton,
    ShowTimeZonePill: props.ShowTimeZonePill,
    ShowDetailDrawer: props.ShowDetailDrawer,
    ActiveDossier: props.ActiveDossier,
    IsLoadingDossier: props.IsLoadingDossier,
    Mode: props.Mode,
    EnabledModes: props.EnabledModes,
    WorkweekOnly: props.WorkweekOnly,
    AnchorDate: props.AnchorDate,
    AnchorDateKey: props.AnchorDateKey,
    Now: props.Now,
    SelectedEventID: props.SelectedEventID,
    TestId: props.InnerTestId,
    Callbacks: mergedCallbacks,
  };
}

/** Pure L1R React 19 wrapper over {@link MJUnifiedCalendarController}. */
export const MJCalendar = forwardRef<MJCalendarHandle, MJCalendarProps>(function MJCalendar(props, ref) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const ctrlRef = useRef<MJUnifiedCalendarController | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const ctrl = new MJUnifiedCalendarController(buildOptions(propsRef.current));
    ctrlRef.current = ctrl;
    ctrl.Mount(host);
    return () => {
      ctrl.Destroy();
      ctrlRef.current = null;
    };
  }, []);

  useEffect(() => {
    ctrlRef.current?.Sync(buildOptions(props));
  }, [
    props.Records,
    props.Schema,
    props.StartField,
    props.EndField,
    props.TitleField,
    props.ColorByField,
    props.RowKeyField,
    props.DeniedFields,
    props.MaxVisibleLanes,
    props.ShowColorLegend,
    props.AllowDragReschedule,
    props.AllowResize,
    props.EnableQuickCreate,
    props.ReadOnly,
    props.KeyboardNavigation,
    props.AriaLabel,
    props.EmptyMessage,
    props.Events,
    props.ShowCalendarSources,
    props.CalendarSources,
    props.ShowMiniMonth,
    props.ShowConflictIndicators,
    props.Conflicts,
    props.IncompleteSources,
    props.ShowRsvpIndicators,
    props.ShowCurrentTimeLine,
    props.IsLoading,
    props.ShowNewEventButton,
    props.ShowTimeZonePill,
    props.ShowDetailDrawer,
    props.ActiveDossier,
    props.IsLoadingDossier,
    props.Mode,
    props.EnabledModes,
    props.WorkweekOnly,
    props.AnchorDate,
    props.AnchorDateKey,
    props.Now,
    props.SelectedEventID,
    props.Callbacks,
    props.OnToggleCalendarSource,
    props.OnRespondRsvp,
    props.OnProposeNewTime,
    props.OnCreateEvent,
    props.OnEventClick,
    props.OnSlotClick,
    props.OnViewModeChanged,
    props.OnDateRangeChanged,
  ]);

  useImperativeHandle(
    ref,
    () => ({
      SetMode: (mode) => ctrlRef.current?.SetMode(mode) ?? false,
      Today: () => ctrlRef.current?.Today(),
      Next: () => ctrlRef.current?.Next(),
      Previous: () => ctrlRef.current?.Previous(),
      SelectDate: (dateKey) => ctrlRef.current?.SelectDate(dateKey),
      OpenCreateModal: (dateKey, startHour) => ctrlRef.current?.OpenCreateModal(dateKey, startHour),
      SelectEventByID: (eventId) => ctrlRef.current?.SelectEventByID(eventId),
      SelectRecord: (eventKey) => ctrlRef.current?.SelectRecord(eventKey) ?? false,
      ClearSelection: () => ctrlRef.current?.ClearSelection(),
      MoveEvent: (eventKey, deltaDays) => ctrlRef.current?.MoveEvent(eventKey, deltaDays) ?? false,
      ResizeEvent: (eventKey, nextEndDate) => ctrlRef.current?.ResizeEvent(eventKey, nextEndDate) ?? false,
      QuickCreate: (day) => ctrlRef.current?.QuickCreate(day) ?? false,
      GetState: () => ctrlRef.current?.GetState() ?? null,
      RestoreState: (state) => ctrlRef.current?.RestoreState(state),
    }),
    [],
  );

  return (
    <div
      ref={hostRef}
      className={props.ClassName}
      style={{ display: 'flex', width: '100%', height: '100%', minHeight: 0, ...props.Style }}
      data-mj-ui-layer="L1R"
      data-mj-ui-name="MJCalendar"
      data-testid={props.TestId ?? 'mj-calendar-react'}
    />
  );
});
