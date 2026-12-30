/**
 * L1R / L2R React 19 Calendar wrappers mounting the exact Vanilla DOM controllers from
 * `@memberjunction/inbox-core/dom`. Zero duplicated layout math or HTML templates!
 */

import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
} from 'react';
import type {
  CalendarEventDossierModel,
  CalendarEventModel,
  CalendarSourceSummary,
  CalendarViewMode,
  InboxWorkspaceData,
} from '@memberjunction/inbox-core';
import {
  MJInboxCalendarEventModalController,
  MJInboxCalendarWorkspaceController,
  MJInboxMyDayRailController,
  type InboxCalendarEventModalCallbacks,
  type InboxCalendarWorkspaceCallbacks,
  type InboxMyDayRailCallbacks,
  type InboxWorkspaceControllerCallbacks,
  type OpenCalendarEventModalParams,
} from '@memberjunction/inbox-core/dom';
import {
  MJInboxWorkspace,
  type CommonInboxReactProps,
} from './inbox-react-wrappers.js';

/** Imperative handle exposed by {@link MJInboxCalendarWorkspace}. */
export interface MJInboxCalendarWorkspaceHandle {
  OpenCreateModal: (defaultDateKey?: string, defaultStartHour?: number) => void;
  SelectEventByID: (eventId: string | null) => void;
}

/** Props for {@link MJInboxCalendarWorkspace} (L1R). */
export interface MJInboxCalendarWorkspaceProps extends CommonInboxReactProps {
  Sources: CalendarSourceSummary[];
  Events: CalendarEventModel[];
  IncompleteSources?: Array<{ SourceID: string; DisplayName: string; ErrorMessage: string }>;
  ViewMode?: CalendarViewMode;
  AnchorDateKey?: string;
  Now?: Date;
  SelectedEventID?: string | null;
  InitialDossier?: CalendarEventDossierModel | null;
  Callbacks?: InboxCalendarWorkspaceCallbacks;
}

/** Pure L1R React 19 wrapper over {@link MJInboxCalendarWorkspaceController}. */
export const MJInboxCalendarWorkspace = forwardRef<
  MJInboxCalendarWorkspaceHandle,
  MJInboxCalendarWorkspaceProps
>(function MJInboxCalendarWorkspace(props, ref) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const ctrlRef = useRef<MJInboxCalendarWorkspaceController | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const ctrl = new MJInboxCalendarWorkspaceController({
      Sources: props.Sources,
      Events: props.Events,
      IncompleteSources: props.IncompleteSources,
      ViewMode: props.ViewMode,
      AnchorDateKey: props.AnchorDateKey,
      Now: props.Now,
      SelectedEventID: props.SelectedEventID,
      InitialDossier: props.InitialDossier,
      Callbacks: props.Callbacks,
    });
    ctrlRef.current = ctrl;
    ctrl.Mount(host);
    return () => {
      ctrl.Destroy();
      ctrlRef.current = null;
    };
  }, []);

  useEffect(() => {
    ctrlRef.current?.Update({
      Sources: props.Sources,
      Events: props.Events,
      IncompleteSources: props.IncompleteSources,
      ViewMode: props.ViewMode,
      AnchorDateKey: props.AnchorDateKey,
      Now: props.Now,
      SelectedEventID: props.SelectedEventID,
      InitialDossier: props.InitialDossier,
      Callbacks: props.Callbacks,
    });
  }, [
    props.Sources,
    props.Events,
    props.IncompleteSources,
    props.ViewMode,
    props.AnchorDateKey,
    props.Now,
    props.SelectedEventID,
    props.InitialDossier,
    props.Callbacks,
  ]);

  useImperativeHandle(
    ref,
    () => ({
      OpenCreateModal: (dateKey, startHour) => ctrlRef.current?.OpenCreateModal(dateKey, startHour),
      SelectEventByID: (eventId) => ctrlRef.current?.SelectEventByID(eventId),
    }),
    [],
  );

  return (
    <div
      ref={hostRef}
      className={props.ClassName}
      style={{ display: 'flex', width: '100%', height: '100%', minHeight: 0, ...props.Style }}
      data-mj-ui-layer="L1R"
      data-mj-ui-name="MJInboxCalendarWorkspace"
      data-testid={props.TestId ?? 'mj-inbox-calendar-workspace-react'}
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

/** Pure L1R React 19 wrapper over {@link MJInboxMyDayRailController}. */
export function MJInboxMyDayRail(props: MJInboxMyDayRailProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const ctrlRef = useRef<MJInboxMyDayRailController | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const ctrl = new MJInboxMyDayRailController({
      Events: props.Events,
      SelectedDateKey: props.SelectedDateKey,
      Now: props.Now,
      CanCreateEvent: props.CanCreateEvent,
      Callbacks: props.Callbacks,
    });
    ctrlRef.current = ctrl;
    ctrl.Mount(host);
    return () => {
      ctrl.Destroy();
      ctrlRef.current = null;
    };
  }, []);

  useEffect(() => {
    ctrlRef.current?.Update({
      Events: props.Events,
      SelectedDateKey: props.SelectedDateKey,
      Now: props.Now,
      CanCreateEvent: props.CanCreateEvent,
      Callbacks: props.Callbacks,
    });
  }, [props.Events, props.SelectedDateKey, props.Now, props.CanCreateEvent, props.Callbacks]);

  return (
    <div
      ref={hostRef}
      className={props.ClassName}
      style={props.Style}
      data-mj-ui-layer="L1R"
      data-mj-ui-name="MJInboxMyDayRail"
      data-testid={props.TestId ?? 'mj-inbox-my-day-rail-react'}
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

/** Pure L1R React 19 wrapper over {@link MJInboxCalendarEventModalController}. */
export const MJInboxCalendarEventModal = forwardRef<
  MJInboxCalendarEventModalHandle,
  MJInboxCalendarEventModalProps
>(function MJInboxCalendarEventModal(props, ref) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const ctrlRef = useRef<MJInboxCalendarEventModalController | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const ctrl = new MJInboxCalendarEventModalController(props.Callbacks);
    ctrlRef.current = ctrl;
    ctrl.Mount(host);
    return () => {
      ctrl.Destroy();
      ctrlRef.current = null;
    };
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      Open: (params) => ctrlRef.current?.Open(params),
      Close: () => ctrlRef.current?.Close(),
    }),
    [],
  );

  return (
    <div
      ref={hostRef}
      className={props.ClassName}
      style={props.Style}
      data-mj-ui-layer="L1R"
      data-mj-ui-name="MJInboxCalendarEventModal"
      data-testid={props.TestId ?? 'mj-inbox-calendar-event-modal-react'}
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
        LayoutPrefs={{ ShowMyDayRail: props.ShowMyDayRail ?? true }}
      />
    </div>
  );
}
