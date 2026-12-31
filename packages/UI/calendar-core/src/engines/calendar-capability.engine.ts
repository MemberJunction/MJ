import type {
  CalendarCapabilitiesModel,
  CalendarEventModel,
  CalendarOnlineMeetingProviderKind,
  CalendarSourceSummary,
} from '../types/calendar-models.js';

/** Computed UI feature gates derived from metadata-driven provider capabilities & account permissions. */
export interface CalendarFeatureVisibility {
  CanCreateEvent: boolean;
  CanEditEvent: boolean;
  CanCancelEvent: boolean;
  CanRespondRSVP: boolean;
  ShowOnlineMeetingToggle: boolean;
  OnlineMeetingToggleLabel: string;
  ShowRoomSelector: boolean;
  ShowRecurrenceBadge: boolean;
  ShowFindMeetingTimes: boolean;
}

/** Intersect provider capabilities with governance writeback flag and account editability. */
export function IntersectCalendarCapabilities(
  providerCaps: CalendarCapabilitiesModel,
  allowWriteback: boolean,
  canEditCalendar: boolean,
): CalendarCapabilitiesModel {
  const canWrite = providerCaps.SupportsCalendarWrite && allowWriteback && canEditCalendar;
  return {
    ...providerCaps,
    SupportsCalendarWrite: canWrite,
    SupportsRSVP: providerCaps.SupportsRSVP && allowWriteback,
    SupportsOnlineMeetingCreation: providerCaps.SupportsOnlineMeetingCreation && canWrite,
  };
}

/** Human-readable conferencing label for buttons and creation toggles. */
export function FormatOnlineMeetingProviderLabel(
  provider: CalendarOnlineMeetingProviderKind | null | undefined,
): string {
  switch (provider) {
    case 'teams':
      return 'Microsoft Teams';
    case 'google_meet':
      return 'Google Meet';
    case 'zoom':
      return 'Zoom';
    case 'mj_meet':
      return 'MJ Meet';
    case 'other':
      return 'Online Meeting';
    default:
      return 'Video Call';
  }
}

/** Button copy for 1-click Join Meeting button (`Join Teams`, `Join Google Meet`, `Join Zoom`, etc.). */
export function FormatJoinMeetingButtonLabel(
  provider: CalendarOnlineMeetingProviderKind | null | undefined,
): string {
  switch (provider) {
    case 'teams':
      return 'Join Teams';
    case 'google_meet':
      return 'Join Meet';
    case 'zoom':
      return 'Join Zoom';
    case 'mj_meet':
      return 'Join MJ Meet';
    default:
      return 'Join Meeting';
  }
}

/**
 * Resolve graceful UI capability gating for a calendar source and optional selected event.
 * Ensures Teams/Meet toggles, RSVP buttons, recurrence metadata, and room fields only render when
 * the underlying provider & user grants support them.
 */
export function ResolveCalendarFeatureVisibility(
  source: CalendarSourceSummary | null | undefined,
  event?: CalendarEventModel | null,
): CalendarFeatureVisibility {
  if (!source) {
    return {
      CanCreateEvent: false,
      CanEditEvent: false,
      CanCancelEvent: false,
      CanRespondRSVP: false,
      ShowOnlineMeetingToggle: false,
      OnlineMeetingToggleLabel: 'Add Online Meeting',
      ShowRoomSelector: false,
      ShowRecurrenceBadge: false,
      ShowFindMeetingTimes: false,
    };
  }

  const caps = source.Capabilities;
  const writable = caps.SupportsCalendarWrite && source.CanEdit && source.HealthStatus === 'Healthy';
  const isOrganizer = event ? event.IsOrganizer : true;

  return {
    CanCreateEvent: writable,
    CanEditEvent: writable && Boolean(event) && !event!.IsCancelled && isOrganizer,
    CanCancelEvent: writable && Boolean(event) && !event!.IsCancelled && isOrganizer,
    CanRespondRSVP: caps.SupportsRSVP && Boolean(event) && !event!.IsCancelled && !isOrganizer,
    ShowOnlineMeetingToggle: writable && caps.SupportsOnlineMeetingCreation,
    OnlineMeetingToggleLabel: `Add ${FormatOnlineMeetingProviderLabel(caps.OnlineMeetingProvider)} link`,
    ShowRoomSelector: caps.SupportsRoomResources,
    ShowRecurrenceBadge: caps.SupportsRecurrence && Boolean(event?.RecurrenceSummary),
    ShowFindMeetingTimes: caps.SupportsFreeBusy,
  };
}
