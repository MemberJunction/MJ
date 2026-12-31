/**
 * Thin Inbox Calendar Workspace adapter delegating 100% of rendering & interaction to the
 * canonical `@memberjunction/calendar-core/dom` {@link MJUnifiedCalendarController} with
 * Inbox multi-account feature flags enabled. Zero duplicated calendar grid, sidebar, or dossier code.
 */

import type {
  CalendarAttendeeOption,
  CalendarEventDossierModel,
  CalendarEventDraftInput,
  CalendarEventModel,
  CalendarIncompleteSourceModel,
  CalendarRsvpAction,
  CalendarSourceSummary,
  CalendarViewMode,
} from '@memberjunction/calendar-core';
import {
  MJUnifiedCalendarController,
  type UnifiedCalendarCallbacks,
  type UnifiedCalendarOptions,
} from '@memberjunction/calendar-core/dom';

/** Callbacks exposed by {@link MJInboxCalendarWorkspaceController}. */
export interface InboxCalendarWorkspaceCallbacks {
  OnViewModeChanged?: (mode: CalendarViewMode) => void;
  OnDateRangeChanged?: (windowStartIso: string, windowEndIso: string, anchorDateKey: string) => void;
  OnRefresh?: () => void;
  OnSelectEvent?: (event: CalendarEventModel) => void;
  OnLoadEventDossier?: (event: CalendarEventModel) => Promise<CalendarEventDossierModel | null>;
  OnCreateEvent?: (draft: CalendarEventDraftInput) => Promise<{ Success: boolean; Event?: CalendarEventModel; ErrorMessage?: string }>;
  OnUpdateEvent?: (draft: CalendarEventDraftInput) => Promise<{ Success: boolean; Event?: CalendarEventModel; ErrorMessage?: string }>;
  OnCancelEvent?: (event: CalendarEventModel) => Promise<{ Success: boolean; ErrorMessage?: string }>;
  OnRespondToEvent?: (
    event: CalendarEventModel,
    response: CalendarRsvpAction,
  ) => Promise<{ Success: boolean; ErrorMessage?: string }>;
  OnProposeNewTime?: (event: CalendarEventModel) => void;
  OnAttachEventToRecord?: (event: CalendarEventModel) => void;
  OnOpenRecord?: (entityName: string, recordId: string) => void;
  OnOpenThread?: (threadId: string) => void;
  OnSearchAttendees?: (query: string) => Promise<CalendarAttendeeOption[]>;
  OnToggleSourceVisibility?: (sourceId: string, visible: boolean) => void;
}

/** Configuration for {@link MJInboxCalendarWorkspaceController}. */
export interface InboxCalendarWorkspaceOptions {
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

function mapCallbacks(cb?: InboxCalendarWorkspaceCallbacks): UnifiedCalendarCallbacks | undefined {
  if (!cb) return undefined;
  return {
    OnViewModeChanged: cb.OnViewModeChanged,
    OnDateRangeChanged: cb.OnDateRangeChanged,
    OnRefresh: cb.OnRefresh,
    OnEventClick: cb.OnSelectEvent,
    OnLoadEventDossier: cb.OnLoadEventDossier,
    OnCreateEvent: cb.OnCreateEvent,
    OnUpdateEvent: cb.OnUpdateEvent,
    OnCancelEvent: cb.OnCancelEvent,
    OnRespondRsvp: cb.OnRespondToEvent,
    OnProposeNewTime: cb.OnProposeNewTime,
    OnAttachEventToRecord: cb.OnAttachEventToRecord,
    OnOpenRecord: cb.OnOpenRecord,
    OnOpenThread: cb.OnOpenThread,
    OnSearchAttendees: cb.OnSearchAttendees,
    OnToggleCalendarSource: cb.OnToggleSourceVisibility,
  };
}

function mapOptions(options: Partial<InboxCalendarWorkspaceOptions>, isInit: boolean): Partial<UnifiedCalendarOptions> {
  const mapped: Partial<UnifiedCalendarOptions> = {};
  if (isInit) {
    mapped.ShowCalendarSources = true;
    mapped.ShowMiniMonth = true;
    mapped.ShowConflictIndicators = true;
    mapped.ShowRsvpIndicators = true;
    mapped.ShowCurrentTimeLine = true;
    mapped.ShowNewEventButton = true;
    mapped.ShowTimeZonePill = true;
    mapped.ShowDetailDrawer = true;
    mapped.WorkweekOnly = true;
    mapped.EnabledModes = ['week', 'day', 'agenda', 'month'];
    mapped.TestId = 'inbox-calendar-workspace';
    mapped.AriaLabel = 'Calendar Schedule';
  }
  if (options.Sources !== undefined) mapped.CalendarSources = options.Sources;
  if (options.Events !== undefined) mapped.Events = options.Events;
  if (options.IncompleteSources !== undefined) mapped.IncompleteSources = options.IncompleteSources;
  if (options.ViewMode !== undefined) mapped.Mode = options.ViewMode;
  if (options.AnchorDateKey !== undefined) mapped.AnchorDateKey = options.AnchorDateKey;
  if (options.Now !== undefined) mapped.Now = options.Now;
  if (options.SelectedEventID !== undefined) mapped.SelectedEventID = options.SelectedEventID;
  if (options.InitialDossier !== undefined) mapped.ActiveDossier = options.InitialDossier;
  if (typeof options.IsLoading === 'boolean') mapped.IsLoading = options.IsLoading;
  if (options.Callbacks !== undefined) mapped.Callbacks = mapCallbacks(options.Callbacks);
  return mapped;
}

// mj-ui-layers-allow: thin Inbox adapter delegating 100% to canonical MJUnifiedCalendarController in @memberjunction/calendar-core/dom
export class MJInboxCalendarWorkspaceController {
  private readonly inner: MJUnifiedCalendarController;

  constructor(options: InboxCalendarWorkspaceOptions) {
    this.inner = new MJUnifiedCalendarController(mapOptions(options, true) as UnifiedCalendarOptions);
  }

  public Mount(container: HTMLElement): void {
    this.inner.Mount(container);
  }

  public Update(options: Partial<InboxCalendarWorkspaceOptions>): void {
    this.inner.Update(mapOptions(options, false));
  }

  public OpenCreateModal(defaultDateKey?: string, defaultStartHour?: number): void {
    this.inner.OpenCreateModal(defaultDateKey, defaultStartHour);
  }

  public CloseEventModal(): void {
    this.inner.CloseEventModal();
  }

  public SelectEventByID(eventId: string | null): void {
    this.inner.SelectEventByID(eventId);
  }

  public Destroy(): void {
    this.inner.Destroy();
  }
}
