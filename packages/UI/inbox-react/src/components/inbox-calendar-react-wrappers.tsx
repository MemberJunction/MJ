/**
 * Thin L1R/L2R Inbox Calendar React wrappers composing canonical `@memberjunction/calendar-react`
 * components (`MJCalendar`, `MJCalendarMyDayRail`, `MJCalendarEventModal`) with Inbox feature flags.
 * Zero duplicated calendar DOM mounting or markup.
 */

import { forwardRef, useImperativeHandle, useMemo, useRef } from 'react';
import type {
  CalendarEventDossierModel,
  CalendarEventModel,
  CalendarIncompleteSourceModel,
  CalendarSourceSummary,
  CalendarViewMode,
} from '@memberjunction/calendar-core';
import type { InboxWorkspaceData } from '@memberjunction/inbox-core';
import type {
  InboxCalendarEventModalCallbacks,
  InboxCalendarWorkspaceCallbacks,
  InboxMyDayRailCallbacks,
  InboxWorkspaceControllerCallbacks,
  OpenCalendarEventModalParams,
} from '@memberjunction/inbox-core/dom';
import {
  MJCalendar,
  MJCalendarEventModal,
  MJCalendarMyDayRail,
  type MJCalendarEventModalHandle,
  type MJCalendarHandle,
} from '@memberjunction/calendar-react';
import { MJInboxWorkspace, type CommonInboxReactProps } from './inbox-react-wrappers.js';

/** Imperative handle exposed by {@link MJInboxCalendarWorkspace}. */
export interface MJInboxCalendarWorkspaceHandle {
  OpenCreateModal: (defaultDateKey?: string, defaultStartHour?: number) => void;
  SelectEventByID: (eventId: string | null) => void;
}

const DEFAULT_INBOX_CALENDAR_MODES: readonly CalendarViewMode[] = ['week', 'day', 'agenda', 'month'];

/** Props for {@link MJInboxCalendarWorkspace} (L1R). */
export interface MJInboxCalendarWorkspaceProps extends CommonInboxReactProps {
  Sources: CalendarSourceSummary[];
  Events: CalendarEventModel[];
  IncompleteSources?: CalendarIncompleteSourceModel[];
  ViewMode?: CalendarViewMode;
  AnchorDateKey?: string;
  Now?: Date;
  SelectedEventID?: string | null;
  InitialDossier?: CalendarEventDossierModel | null;
  IsLoading?: boolean;
  Callbacks?: InboxCalendarWorkspaceCallbacks;
}

/** Pure L1R React 19 wrapper composing canonical {@link MJCalendar} with Inbox multi-account flags enabled. */
export const MJInboxCalendarWorkspace = forwardRef<
  MJInboxCalendarWorkspaceHandle,
  MJInboxCalendarWorkspaceProps
>(function MJInboxCalendarWorkspace(props, ref) {
  const calRef = useRef<MJCalendarHandle | null>(null);

  useImperativeHandle(
    ref,
    () => ({
      OpenCreateModal: (dateKey, startHour) => calRef.current?.OpenCreateModal(dateKey, startHour),
      SelectEventByID: (eventId) => calRef.current?.SelectEventByID(eventId),
    }),
    [],
  );

  const mappedCallbacks = useMemo(
    () =>
      props.Callbacks
        ? {
            OnViewModeChanged: props.Callbacks.OnViewModeChanged,
            OnDateRangeChanged: props.Callbacks.OnDateRangeChanged,
            OnRefresh: props.Callbacks.OnRefresh,
            OnEventClick: props.Callbacks.OnSelectEvent,
            OnLoadEventDossier: props.Callbacks.OnLoadEventDossier,
            OnCreateEvent: props.Callbacks.OnCreateEvent,
            OnUpdateEvent: props.Callbacks.OnUpdateEvent,
            OnCancelEvent: props.Callbacks.OnCancelEvent,
            OnRespondRsvp: props.Callbacks.OnRespondToEvent,
            OnProposeNewTime: props.Callbacks.OnProposeNewTime,
            OnAttachEventToRecord: props.Callbacks.OnAttachEventToRecord,
            OnOpenRecord: props.Callbacks.OnOpenRecord,
            OnOpenThread: props.Callbacks.OnOpenThread,
            OnSearchAttendees: props.Callbacks.OnSearchAttendees,
            OnToggleCalendarSource: props.Callbacks.OnToggleSourceVisibility,
          }
        : undefined,
    [props.Callbacks],
  );

  return (
    <MJCalendar
      ref={calRef}
      ClassName={props.ClassName}
      Style={props.Style}
      TestId={props.TestId ?? 'mj-inbox-calendar-workspace-react'}
      InnerTestId="inbox-calendar-workspace"
      Events={props.Events}
      CalendarSources={props.Sources}
      IncompleteSources={props.IncompleteSources}
      Mode={props.ViewMode}
      EnabledModes={DEFAULT_INBOX_CALENDAR_MODES}
      WorkweekOnly={true}
      AnchorDateKey={props.AnchorDateKey}
      Now={props.Now}
      SelectedEventID={props.SelectedEventID}
      ActiveDossier={props.InitialDossier}
      IsLoading={props.IsLoading}
      ShowCalendarSources={true}
      ShowMiniMonth={true}
      ShowConflictIndicators={true}
      ShowRsvpIndicators={true}
      ShowCurrentTimeLine={true}
      ShowNewEventButton={true}
      ShowTimeZonePill={true}
      ShowDetailDrawer={true}
      Callbacks={mappedCallbacks}
    />
  );
});

/** Props for {@link MJInboxMyDayRail} (L1R). */
export interface MJInboxMyDayRailProps extends CommonInboxReactProps {
  Events: CalendarEventModel[];
  SelectedDateKey?: string;
  Now?: Date;
  CanCreateEvent?: boolean;
  Callbacks?: InboxMyDayRailCallbacks;
}

/** Pure L1R React 19 wrapper composing canonical {@link MJCalendarMyDayRail}. */
export function MJInboxMyDayRail(props: MJInboxMyDayRailProps) {
  return (
    <MJCalendarMyDayRail
      ClassName={props.ClassName}
      Style={props.Style}
      TestId={props.TestId ?? 'mj-inbox-my-day-rail-react'}
      Events={props.Events}
      SelectedDateKey={props.SelectedDateKey}
      Now={props.Now}
      CanCreateEvent={props.CanCreateEvent}
      Callbacks={props.Callbacks}
    />
  );
}

/** Imperative handle exposed by {@link MJInboxCalendarEventModal}. */
export interface MJInboxCalendarEventModalHandle {
  Open: (params: OpenCalendarEventModalParams) => void;
  Close: () => void;
}

/** Props for {@link MJInboxCalendarEventModal} (L1R). */
export interface MJInboxCalendarEventModalProps extends CommonInboxReactProps {
  Callbacks?: InboxCalendarEventModalCallbacks;
}

/** Pure L1R React 19 wrapper composing canonical {@link MJCalendarEventModal}. */
export const MJInboxCalendarEventModal = forwardRef<
  MJInboxCalendarEventModalHandle,
  MJInboxCalendarEventModalProps
>(function MJInboxCalendarEventModal(props, ref) {
  const modalRef = useRef<MJCalendarEventModalHandle | null>(null);

  useImperativeHandle(
    ref,
    () => ({
      Open: (params) => modalRef.current?.Open(params),
      Close: () => modalRef.current?.Close(),
    }),
    [],
  );

  return (
    <MJCalendarEventModal
      ref={modalRef}
      ClassName={props.ClassName}
      Style={props.Style}
      TestId={props.TestId ?? 'mj-inbox-calendar-event-modal-react'}
      Callbacks={props.Callbacks}
    />
  );
});

/** Props for {@link MJInboxCalendarSplitView} (L2R composite). */
export interface MJInboxCalendarSplitViewProps extends CommonInboxReactProps {
  Data: InboxWorkspaceData;
  CalendarSources: CalendarSourceSummary[];
  CalendarEvents: CalendarEventModel[];
  Callbacks?: InboxWorkspaceControllerCallbacks;
  CurrentUserAddress?: string | null;
  CurrentUserID?: string | null;
  ShowMyDayRail?: boolean;
}

/**
 * L2R React 19 composite combining Unified Inbox (`MJInboxWorkspace`) with integrated
 * Calendar Workspace & collapsible My Day split rail state.
 */
export function MJInboxCalendarSplitView(props: MJInboxCalendarSplitViewProps) {
  return (
    <div
      className={props.ClassName}
      style={{ display: 'flex', width: '100%', height: '100%', minHeight: 0, ...props.Style }}
      data-mj-ui-layer="L2R"
      data-mj-ui-name="MJInboxCalendarSplitView"
      data-testid={props.TestId ?? 'mj-inbox-calendar-split-view'}
    >
      <MJInboxWorkspace
        Data={props.Data}
        Callbacks={props.Callbacks}
        CurrentUserAddress={props.CurrentUserAddress}
        CurrentUserID={props.CurrentUserID}
        LayoutPrefs={{ ShowMyDayRail: props.ShowMyDayRail ?? true }}
      />
    </div>
  );
}
