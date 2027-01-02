/**
 * Backwards-compatible subpath (`@memberjunction/inbox-core/calendar`).
 * All canonical L0 calendar engines & models now live in `@memberjunction/calendar-core`.
 * Prefer importing calendar symbols directly from `@memberjunction/calendar-core`.
 */

export * from '@memberjunction/calendar-core';
export {
  FormatMeetingScheduleLine,
  FormatMeetingStatusPill,
  FormatMeetingJoinButtonLabel,
  NormalizeMeetingInvite,
  MapRsvpActionToResponseStatus,
  ShouldCheckMeetingInviteConflicts,
  ResolveEffectiveMeetingMessageType,
  ResolveMeetingOrganizer,
  ResolveMeetingResponder,
  ResolveMeetingResponseVerb,
  InferMeetingResponseVerbFromSubject,
} from './engines/meeting-invite.engine.js';
