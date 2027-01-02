import {
  NormalizeMeetingInvite,
  ShouldCheckMeetingInviteConflicts,
  type InboxMeetingMessageType,
} from '@memberjunction/inbox-core';
import {
  CompositeKey,
  LogError,
  RunView,
  type IMetadataProvider,
  type UserInfo,
} from '@memberjunction/core';
import { EscapeSQLString, IndexByUUID, MJGlobal, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import type {
  MJInboxAccountEntity,
  MJInboxChannelTypeEntity,
  MJInboxMessageEntity,
  MJInboxThreadEntity,
} from '@memberjunction/core-entities';
import {
  BaseCommunicationProvider,
  type CalendarCapabilities,
  type CalendarSummary,
  type GetEventsEvent,
  type ProviderCredentialsBase,
} from '@memberjunction/communication-types';
import {
  CalendarEventLinks,
  LocalJsonCommunicationProvider,
  MJ_MOCK_COMM_DIR_ENV,
  type LocalJsonCommunicationCredentials,
} from '@memberjunction/communication-engine';
import {
  BuildDelegatedProviderCredentials,
  DefaultUserDelegatedOAuthTokenResolver,
} from '@memberjunction/core-actions';
import {
  AnnotateEventsWithConflicts,
  ComputeSuggestedTimeSlots,
  DetectEventConflicts,
  ExtractAllDayCivilDateKey,
  ResolveEventEffectiveBoundsMs,
  IntersectCalendarCapabilities,
  type CalendarCapabilitiesModel,
  type CalendarConflictCheckResult,
  type CalendarEventAttendeeModel,
  type CalendarEventDossierModel,
  type CalendarEventDraftInput,
  type CalendarEventModel,
  type CalendarFreeBusyInterval,
  type CalendarLinkedRecordItem,
  type CalendarOnlineMeetingProviderKind,
  type CalendarRelatedThreadItem,
  type CalendarResponseStatus,
  type CalendarShowAsKind,
  type CalendarSourceSummary,
  type CalendarSuggestedTimeSlot,
} from '@memberjunction/calendar-core';
import { LoadAndResolveEffectiveInboxPolicy } from '../governance/governance-policy-engine.js';
import { ParseSafeLocalJsonSyncPolicy } from '../registries/local-json-multisource-helpers.js';

/** Maximum calendar query window in days to prevent unbounded provider fetches. */
const MAX_CALENDAR_WINDOW_DAYS = 92; // caps range queries to one calendar quarter
/** Milliseconds in one day. */
const MS_PER_DAY = 86_400_000;
/** Maximum events requested per provider calendar in a single window read. */
const MAX_EVENTS_PER_SOURCE = 250; // bounded page size across Graph, Google, and LocalJson
/** Maximum linked MJ records returned in a Meeting Prep Dossier. */
const MAX_DOSSIER_LINKED_RECORDS = 15; // keeps dossier drawer responsive and bounded
/** Maximum related Inbox threads returned in a Meeting Prep Dossier. */
const MAX_DOSSIER_RELATED_THREADS = 5; // focused top-5 recent conversations for meeting prep
/** Hours before and after an invite checked when rendering the live conflict timeline strip. */
const INVITE_CONFLICT_TIMELINE_PADDING_HOURS = 2; // shows surrounding context on the conflict bar
/** Milliseconds in one hour. */
const MS_PER_HOUR = 3_600_000;
/** Days ahead searched when computing alternative free slot suggestions for an invite conflict. */
const INVITE_SUGGESTION_HORIZON_DAYS = 3; // scans next 3 days for open counter-proposal slots
/** TTL (ms) for caching a user's authorized secondary calendar IDs discovered via `ListCalendars`. */
const AUTHORIZED_CALENDAR_CACHE_TTL_MS = 5 * 60 * 1_000; // 5-minute TTL eliminates redundant Graph ListCalendars round-trips on event save

interface AuthorizedCalendarCacheEntry {
  ExpiresAtMs: number;
  CalendarIDs: Set<string>;
}

/** Resolved provider driver + credentials bound strictly to one owned user account. */
export interface ResolvedCalendarAccountHandle {
  Account: MJInboxAccountEntity;
  ChannelType: MJInboxChannelTypeEntity;
  DriverClass: string;
  ProviderName: string;
  ProviderLabel: string;
  ColorSlot: CalendarSourceSummary['ColorSlot'];
  Driver: BaseCommunicationProvider;
  Credentials: ProviderCredentialsBase;
  Mailbox: string;
  HealthStatus: CalendarSourceSummary['HealthStatus'];
  RemediationHint: string | null;
}

/** Injectable provider resolver for deterministic unit testing without touching external APIs. */
export type CalendarAccountHandleResolver = (
  provider: IMetadataProvider,
  user: UserInfo,
  account: MJInboxAccountEntity,
  channelType: MJInboxChannelTypeEntity,
) => Promise<ResolvedCalendarAccountHandle | null>;

/** Optional server-side configuration for {@link InboxCalendarService}. */
export interface InboxCalendarServiceOptions {
  /** Custom handle resolver for unit tests. */
  CustomResolver?: CalendarAccountHandleResolver;
  /**
   * Trusted server-injected root directory for `LocalJson` / `LocalJsonMultiSource` calendar
   * fixtures (used by deterministic tests without mutating process env; never read from DB).
   */
  LocalJsonMockDir?: string;
}

/** Input for `InboxCalendarService.ListEvents`. */
export interface CalendarListEventsInput {
  WindowStartIso: string;
  WindowEndIso: string;
  SourceIDs?: string[];
  IncludeCancelled?: boolean;
  /** Caller IANA timezone (e.g. 'America/Los_Angeles') for civil-day all-day conflict bounds. */
  TimeZone?: string;
}

/** Output for `InboxCalendarService.ListEvents`. */
export interface CalendarListEventsOutput {
  Success: boolean;
  Events: CalendarEventModel[];
  Sources: CalendarSourceSummary[];
  IncompleteSources: Array<{ SourceID: string; DisplayName: string; ErrorMessage: string }>;
  ErrorMessage?: string;
}

/** Output for `InboxCalendarService.ListSources`. */
export interface CalendarListSourcesOutput {
  Success: boolean;
  Sources: CalendarSourceSummary[];
  AllowProviderWriteback: boolean;
  ErrorMessage?: string;
}

/** Input for `InboxCalendarService.GetEventDossier`. */
export interface CalendarGetEventDossierInput {
  AccountID: string;
  CalendarID: string;
  ExternalEventID: string;
  /** Caller IANA timezone for civil-day all-day conflict bounds. */
  TimeZone?: string;
}

/** Output for `InboxCalendarService.GetEventDossier`. */
export interface CalendarGetEventDossierOutput {
  Success: boolean;
  Dossier?: CalendarEventDossierModel;
  ErrorMessage?: string;
}

/** Input for `InboxCalendarService.GetFreeBusy`. */
export interface CalendarGetFreeBusyInput {
  WindowStartIso: string;
  WindowEndIso: string;
  SourceIDs?: string[];
  /** Caller IANA timezone for civil-day all-day conflict bounds. */
  TimeZone?: string;
}

/** Output for `InboxCalendarService.GetFreeBusy`. */
export interface CalendarGetFreeBusyOutput {
  Success: boolean;
  Intervals: CalendarFreeBusyInterval[];
  IsComplete: boolean;
  UncheckedSources: string[];
  CheckedAtIso: string;
  ErrorMessage?: string;
}

/** Input for `InboxCalendarService.SuggestTimes`. */
export interface CalendarSuggestTimesInput {
  /** User IANA timezone (e.g. 'America/Chicago') for working hours & formatted slot labels. */
  TimeZone?: string;
  WindowStartIso: string;
  WindowEndIso: string;
  SourceIDs?: string[];
  DurationMinutes?: number;
  BufferMinutes?: number;
  WorkStartHour?: number;
  WorkEndHour?: number;
  MaxSlots?: number;
}

/** Output for `InboxCalendarService.SuggestTimes`. */
export interface CalendarSuggestTimesOutput {
  Success: boolean;
  Slots: CalendarSuggestedTimeSlot[];
  IsComplete: boolean;
  UncheckedSources: string[];
  CheckedAtIso: string;
  ErrorMessage?: string;
}

/** Input for `InboxCalendarService.CheckInviteConflicts`. */
export interface InboxCheckInviteConflictsInput {
  /** User IANA timezone (e.g. 'America/Chicago') for suggested alternative slots. */
  TimeZone?: string;
  MessageID: string;
  SourceIDs?: string[];
}

/** Output for `InboxCalendarService.CheckInviteConflicts`. */
export interface InboxCheckInviteConflictsOutput {
  Success: boolean;
  Result?: CalendarConflictCheckResult;
  CheckedSourceCount: number;
  ErrorMessage?: string;
}

/** Input for `InboxCalendarService.RespondToEvent`. */
export interface CalendarRespondToEventInput {
  AccountID: string;
  CalendarID: string;
  ExternalEventID: string;
  Response: 'Accept' | 'TentativelyAccept' | 'Decline';
  Comment?: string;
}

/** Input for `InboxCalendarService.CancelEvent`. */
export interface CalendarCancelEventInput {
  AccountID: string;
  CalendarID: string;
  ExternalEventID: string;
  Comment?: string;
}

/** Input for `InboxCalendarService.AttachEventToRecord`. */
export interface CalendarAttachEventToRecordInput {
  AccountID: string;
  CalendarID: string;
  ExternalEventID: string;
  ExternalSeriesID?: string | null;
  ICalUID?: string | null;
  EntityName: string;
  RecordID: string;
}

/** Output for event mutations (`CreateEvent`, `UpdateEvent`, `CancelEvent`, `RespondToEvent`). */
export interface CalendarMutationOutput {
  Success: boolean;
  Event?: CalendarEventModel;
  ErrorMessage?: string;
}

/** Output for `AttachEventToRecord`. */
export interface CalendarAttachEventOutput {
  Success: boolean;
  LinkID?: string;
  ErrorMessage?: string;
}

/** Parse composite source ID (`<accountId>::<calendarId>`). */
export function ParseCalendarSourceID(sourceId: string): { AccountID: string; CalendarID: string } | null {
  const sep = sourceId.indexOf('::');
  if (sep <= 0 || sep >= sourceId.length - 2) return null;
  return {
    AccountID: sourceId.slice(0, sep),
    CalendarID: sourceId.slice(sep + 2),
  };
}

/** Build opaque composite source ID (`<accountId>::<calendarId>`). */
export function BuildCalendarSourceID(accountId: string, calendarId: string): string {
  return `${accountId}::${calendarId}`;
}

/**
 * Core server service powering User Calendars in Unified Inbox.
 *
 * Security & architecture invariants:
 * - Strictly per-user (`OwnerUserID = user.ID`) — never returns or mutates another user's calendar.
 * - Uses delegated OAuth credentials pinned to `UserConnectedAccountID` (zero env-var fallback).
 * - Intersects provider capabilities with `MJ: Inbox Governance Policies.AllowProviderWriteback`.
 * - Opening an event (`GetEventDossier`) is strictly read-only — never creates rooms, links, or activities.
 * - Preserves honest coverage: never reports `IsComplete = true` when any blocking source fails.
 */
export class InboxCalendarService {
  private readonly customResolver?: CalendarAccountHandleResolver;
  private readonly localJsonMockDir?: string;
  private readonly authorizedCalendarCache = new Map<string, AuthorizedCalendarCacheEntry>();
  private readonly discoveryGenerationByAccount = new Map<string, number>();
  private nextDiscoverySeq = 0;
  private cacheClearEpoch = 0;

  constructor(resolverOrOptions?: CalendarAccountHandleResolver | InboxCalendarServiceOptions) {
    if (typeof resolverOrOptions === 'function') {
      this.customResolver = resolverOrOptions;
    } else if (resolverOrOptions) {
      this.customResolver = resolverOrOptions.CustomResolver;
      this.localJsonMockDir = resolverOrOptions.LocalJsonMockDir;
    }
  }

  /** Clears the per-account authorized calendar ID cache and invalidates in-flight discovery writes. */
  public ClearAuthorizedCalendarCache(): void {
    this.cacheClearEpoch++;
    this.authorizedCalendarCache.clear();
    this.discoveryGenerationByAccount.clear();
  }

  /** List all calendar sources accessible to `user`, with metadata-driven effective capabilities. */
  public async ListSources(
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<CalendarListSourcesOutput> {
    try {
      const policy = await LoadAndResolveEffectiveInboxPolicy(provider, user);
      const allowWriteback = policy.EffectivePolicy.AllowProviderWriteback !== false;
      const handles = await this.resolveOwnedCalendarHandles(provider, user);
      const expandedAll = await Promise.all(
        handles.map((handle) => this.expandHandleToSources(handle, allowWriteback)),
      );
      const sources: CalendarSourceSummary[] = expandedAll.flat();

      return {
        Success: true,
        Sources: sources,
        AllowProviderWriteback: allowWriteback,
      };
    } catch (err) {
      LogError('InboxCalendarService.ListSources failed', undefined, err);
      return {
        Success: false,
        Sources: [],
        AllowProviderWriteback: false,
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /** Fetch events across all selected owned calendar sources within a bounded window. */
  public async ListEvents(
    provider: IMetadataProvider,
    user: UserInfo,
    input: CalendarListEventsInput,
  ): Promise<CalendarListEventsOutput> {
    const start = new Date(input.WindowStartIso);
    const end = new Date(input.WindowEndIso);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) {
      return {
        Success: false,
        Events: [],
        Sources: [],
        IncompleteSources: [],
        ErrorMessage: 'Invalid calendar time window: WindowEndIso must be after WindowStartIso.',
      };
    }
    const maxEnd = new Date(start.getTime() + MAX_CALENDAR_WINDOW_DAYS * MS_PER_DAY);
    const boundedEnd = end > maxEnd ? maxEnd : end;

    try {
      const policy = await LoadAndResolveEffectiveInboxPolicy(provider, user);
      const allowWriteback = policy.EffectivePolicy.AllowProviderWriteback !== false;
      const { Handles: handles, DiscoveryErrors: handleErrors } = await this.resolveOwnedCalendarHandlesWithStatus(provider, user);
      const allSources: CalendarSourceSummary[] = [];
      const incompleteSources: Array<{ SourceID: string; DisplayName: string; ErrorMessage: string }> = [...handleErrors];
      const handleByAccountId = new Map<string, ResolvedCalendarAccountHandle>();

      if (end > maxEnd) {
        incompleteSources.push({
          SourceID: 'calendar-window-clamped',
          DisplayName: 'Calendar Window Limit',
          ErrorMessage: `Requested calendar window exceeded the ${MAX_CALENDAR_WINDOW_DAYS}-day maximum and was clamped.`,
        });
      }

      for (const handle of handles) {
        handleByAccountId.set(handle.Account.ID, handle);
      }
      const expandedResults = await Promise.all(
        handles.map((handle) => this.expandHandleToSourcesWithStatus(handle, allowWriteback)),
      );
      for (const expanded of expandedResults) {
        allSources.push(...expanded.Sources);
        incompleteSources.push(...expanded.DiscoveryErrors);
      }

      const selectedFilter = input.SourceIDs && input.SourceIDs.length > 0 ? new Set(input.SourceIDs) : null;
      const targetSources = selectedFilter
        ? allSources.filter((s) => selectedFilter.has(s.SourceID))
        : allSources;

      if (selectedFilter) {
        const resolvedIds = new Set(allSources.map((s) => s.SourceID));
        for (const reqId of selectedFilter) {
          if (!resolvedIds.has(reqId)) {
            incompleteSources.push({
              SourceID: reqId,
              DisplayName: reqId,
              ErrorMessage: 'Requested calendar source was not found or is not accessible.',
            });
          }
        }
      }

      const rawEvents: CalendarEventModel[] = [];

      const results = await Promise.all(
        targetSources.map(async (src) => {
          const handle = handleByAccountId.get(src.AccountID);
          if (!handle || handle.HealthStatus === 'Disconnected' || handle.HealthStatus === 'ReauthRequired') {
            return {
              Source: src,
              Events: [] as CalendarEventModel[],
              Error: handle?.RemediationHint ?? 'Calendar source requires reconnection.',
            };
          }
          try {
            const calCreds =
              src.CalendarID && src.CalendarID !== 'primary'
                ? ({ ...handle.Credentials, allowDelegatedSecondaryCalendar: true } as ProviderCredentialsBase)
                : handle.Credentials;
            const res = await handle.Driver.GetEvents(
              {
                Identifier: handle.Mailbox,
                CalendarID: src.CalendarID === 'primary' ? undefined : src.CalendarID,
                NumEvents: MAX_EVENTS_PER_SOURCE,
                StartDateTime: start,
                EndDateTime: boundedEnd,
                IncludeCancelled: Boolean(input.IncludeCancelled),
              },
              calCreds,
            );
            if (!res.Success) {
              return {
                Source: src,
                Events: [] as CalendarEventModel[],
                Error: res.ErrorMessage ?? 'Provider calendar read failed.',
              };
            }
            let droppedMalformedCount = 0;
            const normalized: CalendarEventModel[] = [];
            for (const evt of res.Events) {
              const mapped = this.normalizeGetEventsEvent(evt, src, handle.Mailbox);
              if (mapped) normalized.push(mapped);
              else droppedMalformedCount++;
            }
            const coverageWarnings: string[] = [];
            if (res.HasMore) {
              coverageWarnings.push(`Calendar event list hit the ${MAX_EVENTS_PER_SOURCE}-event limit; coverage is truncated.`);
            }
            if (droppedMalformedCount > 0) {
              coverageWarnings.push(`${droppedMalformedCount} event(s) had missing or unparseable timestamps and were omitted.`);
            }
            return {
              Source: src,
              Events: normalized,
              Error: coverageWarnings.length > 0 ? coverageWarnings.join(' ') : null,
            };
          } catch (err) {
            return {
              Source: src,
              Events: [] as CalendarEventModel[],
              Error: err instanceof Error ? err.message : String(err),
            };
          }
        }),
      );

      for (const r of results) {
        if (r.Error) {
          incompleteSources.push({
            SourceID: r.Source.SourceID,
            DisplayName: r.Source.DisplayName,
            ErrorMessage: r.Error,
          });
        }
        rawEvents.push(...r.Events);
      }

      // Batch-annotate linked record counts from MJ: Calendar Event Links without N+1 queries
      const enrichedEvents = await this.annotateLinkedRecordCounts(provider, user, rawEvents, handleByAccountId);
      const blockingSourceIds = new Set(allSources.filter((src) => src.BlocksAvailability).map((src) => src.SourceID));
      const withConflicts = AnnotateEventsWithConflicts(
        enrichedEvents,
        blockingSourceIds.size > 0 ? blockingSourceIds : undefined,
        input.TimeZone,
      );
      withConflicts.sort((a, b) => new Date(a.StartIso).getTime() - new Date(b.StartIso).getTime());

      return {
        Success: true,
        Events: withConflicts,
        Sources: allSources,
        IncompleteSources: incompleteSources,
      };
    } catch (err) {
      LogError('InboxCalendarService.ListEvents failed', undefined, err);
      return {
        Success: false,
        Events: [],
        Sources: [],
        IncompleteSources: [],
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /**
   * Assemble the strictly read-only Meeting Prep Dossier for one calendar event:
   * attendees/RSVP, linked MJ records (respecting user RLS/FLS), related Inbox threads
   * (`OwnerUserID = user.ID`), and live overlapping conflicts.
   */
  public async GetEventDossier(
    provider: IMetadataProvider,
    user: UserInfo,
    input: CalendarGetEventDossierInput,
  ): Promise<CalendarGetEventDossierOutput> {
    try {
      const handle = await this.resolveOwnedAccountHandleById(provider, user, input.AccountID);
      if (!handle) {
        return { Success: false, ErrorMessage: 'Calendar account not found or not accessible to the current user.' };
      }

      const policy = await LoadAndResolveEffectiveInboxPolicy(provider, user);
      const allowWriteback = policy.EffectivePolicy.AllowProviderWriteback !== false;
      const calendarId = input.CalendarID?.trim() || 'primary';
      const sourceId = BuildCalendarSourceID(handle.Account.ID, calendarId);
      const sources = await this.expandHandleToSources(handle, allowWriteback);
      const source = sources.find((s) => s.CalendarID === calendarId) ?? sources[0];
      if (!source) {
        return { Success: false, ErrorMessage: 'Calendar source could not be resolved.' };
      }

      const calAuth = await this.resolveAuthorizedCalendarCredentials(handle, calendarId, allowWriteback, sources);
      if (!calAuth.Authorized) {
        return { Success: false, ErrorMessage: calAuth.ErrorMessage };
      }
      const eventRes = await handle.Driver.GetEvent(
        {
          Target: {
            Identifier: handle.Mailbox,
            CalendarID: calendarId === 'primary' ? undefined : calendarId,
          },
          ExternalEventID: input.ExternalEventID,
        },
        calAuth.Credentials,
      );
      if (!eventRes.Success || !eventRes.Event) {
        return { Success: false, ErrorMessage: eventRes.ErrorMessage ?? 'Calendar event could not be loaded.' };
      }

      const ev = eventRes.Event;
      if (!ev.Start || !ev.End) {
        return { Success: false, ErrorMessage: 'Calendar event has missing or unparseable timestamps.' };
      }

      const selfLower = handle.Mailbox.trim().toLowerCase();
      const organizerLower = ev.Organizer?.Email?.trim().toLowerCase() ?? '';
      const selfAttendee = ev.Attendees.find((a) => a.Email.trim().toLowerCase() === selfLower);
      const model: CalendarEventModel = {
        ID: `${sourceId}::${ev.ExternalEventID}`,
        SourceID: sourceId,
        AccountID: handle.Account.ID,
        CalendarID: calendarId,
        ExternalEventID: ev.ExternalEventID,
        SeriesID: ev.SeriesID,
        ICalUID: ev.ICalUID,
        Subject: ev.Subject || '(No title)',
        Body: ev.Body || '',
        BodyIsHTML: Boolean(ev.Body && /<\/?(div|p|br|span|table|html|body|a|ul|ol|li)\b/i.test(ev.Body)),
        IsPrivate: Boolean(ev.IsPrivate || ev.Subject === 'Private'),
        IsEditableComplete: !ev.IsCancelled && !Boolean(ev.IsPrivate || ev.Subject === 'Private'),
        StartIso: ev.Start.toISOString(),
        EndIso: ev.End.toISOString(),
        IsAllDay: ev.IsAllDay,
        Location: ev.Location,
        OrganizerEmail: ev.Organizer?.Email ?? null,
        OrganizerName: ev.Organizer?.Name ?? null,
        IsOrganizer: Boolean(organizerLower && organizerLower === selfLower),
        Attendees: ev.Attendees.map((a) => ({
          Email: a.Email,
          DisplayName: a.Name,
          Type: a.Type,
          Response: a.Response,
          IsOrganizer: a.Email.trim().toLowerCase() === organizerLower,
        })),
        IsCancelled: ev.IsCancelled,
        ShowAs: 'busy',
        ResponseStatus: selfAttendee?.Response ?? (organizerLower === selfLower ? 'Accepted' : 'None'),
        OnlineMeetingUrl: ev.OnlineMeetingUrl,
        OnlineMeetingProvider: this.detectOnlineProvider(ev.OnlineMeetingUrl, source.Capabilities.OnlineMeetingProvider),
        ColorSlot: source.ColorSlot,
        ProviderLabel: handle.ProviderLabel,
        LastModifiedIso: ev.LastModified ? ev.LastModified.toISOString() : null,
      };

      const [linkedRecords, relatedThreads, nearbyEvents] = await Promise.all([
        this.loadLinkedRecordsForEvent(provider, user, handle, calendarId, ev.ExternalEventID, ev.ICalUID),
        this.loadRelatedThreadsForEvent(provider, user, model),
        this.ListEvents(provider, user, {
          WindowStartIso: new Date(ev.Start.getTime() - MS_PER_DAY).toISOString(),
          WindowEndIso: new Date(ev.End.getTime() + MS_PER_DAY).toISOString(),
          TimeZone: input.TimeZone,
        }),
      ]);

      const dossierBlockingSources = new Set(
        nearbyEvents.Sources.filter((src) => src.BlocksAvailability).map((src) => src.SourceID),
      );
      const conflictEval = DetectEventConflicts(
        {
          StartIso: model.StartIso,
          EndIso: model.EndIso,
          IsAllDay: model.IsAllDay,
          TimeZone: input.TimeZone,
          ExcludeEventID: model.ID,
          ExcludeAccountID: model.AccountID,
          ExcludeSourceID: model.SourceID,
          ExcludeExternalEventID: model.ExternalEventID,
          ExcludeICalUID: model.ICalUID,
          ExcludeOccurrenceStartIso: model.StartIso,
          ExcludeSubject: model.Subject,
          BlockingSourceIDs: dossierBlockingSources.size > 0 ? dossierBlockingSources : undefined,
        },
        nearbyEvents.Events,
      );

      model.LinkedRecordCount = linkedRecords.length;
      model.ConflictEventIDs = conflictEval.Conflicts.map((c) => c.EventID).filter((id): id is string => Boolean(id));

      return {
        Success: true,
        Dossier: {
          Event: model,
          Capabilities: source.Capabilities,
          CanEdit: source.CanEdit && source.Capabilities.SupportsCalendarWrite,
          LinkedRecords: linkedRecords,
          RelatedThreads: relatedThreads,
          Conflicts: conflictEval.Conflicts,
          UncheckedSources: nearbyEvents.IncompleteSources.map((s) => s.DisplayName),
        },
      };
    } catch (err) {
      LogError('InboxCalendarService.GetEventDossier failed', undefined, err);
      return {
        Success: false,
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /** Query free/busy intervals across selected owned calendar sources with honest completeness tracking. */
  public async GetFreeBusy(
    provider: IMetadataProvider,
    user: UserInfo,
    input: CalendarGetFreeBusyInput,
  ): Promise<CalendarGetFreeBusyOutput> {
    const checkedAtIso = new Date().toISOString();
    const reqStartMs = new Date(input.WindowStartIso).getTime();
    const reqEndMs = new Date(input.WindowEndIso).getTime();
    const validRange = !Number.isNaN(reqStartMs) && !Number.isNaN(reqEndMs) && reqEndMs > reqStartMs;
    const maxCallerWindowMs = MAX_CALENDAR_WINDOW_DAYS * MS_PER_DAY;
    const clampedEndMs = validRange ? Math.min(reqEndMs, reqStartMs + maxCallerWindowMs) : reqEndMs;
    const callerWindowWasClamped = validRange && reqEndMs > reqStartMs + maxCallerWindowMs;

    // Always pad provider fetch by +-1 day so UTC-midnight all-day events across UTC-12..UTC+14 are captured.
    // If the padded span exceeds MAX_CALENDAR_WINDOW_DAYS (e.g. a 91-92 day request), split cleanly into two chunks.
    let listRes: CalendarListEventsOutput;
    if (validRange && clampedEndMs - reqStartMs + 2 * MS_PER_DAY > maxCallerWindowMs) {
      const paddedStartMs = reqStartMs - MS_PER_DAY;
      const paddedEndMs = clampedEndMs + MS_PER_DAY;
      const midMs = Math.floor((paddedStartMs + paddedEndMs) / 2);
      const [chunkA, chunkB] = await Promise.all([
        this.ListEvents(provider, user, {
          WindowStartIso: new Date(paddedStartMs).toISOString(),
          WindowEndIso: new Date(midMs).toISOString(),
          SourceIDs: input.SourceIDs,
          IncludeCancelled: false,
          TimeZone: input.TimeZone,
        }),
        this.ListEvents(provider, user, {
          WindowStartIso: new Date(midMs).toISOString(),
          WindowEndIso: new Date(paddedEndMs).toISOString(),
          SourceIDs: input.SourceIDs,
          IncludeCancelled: false,
          TimeZone: input.TimeZone,
        }),
      ]);
      if (!chunkA.Success || !chunkB.Success) {
        return {
          Success: false,
          Intervals: [],
          IsComplete: false,
          UncheckedSources: [],
          CheckedAtIso: checkedAtIso,
          ErrorMessage: chunkA.ErrorMessage ?? chunkB.ErrorMessage,
        };
      }
      const mergedEvents = new Map<string, CalendarEventModel>();
      for (const e of chunkA.Events) mergedEvents.set(e.ID, e);
      for (const e of chunkB.Events) mergedEvents.set(e.ID, e);
      const mergedIncomplete = new Map<string, { SourceID: string; DisplayName: string; ErrorMessage: string }>();
      for (const inc of [...chunkA.IncompleteSources, ...chunkB.IncompleteSources]) {
        mergedIncomplete.set(inc.SourceID, inc);
      }
      listRes = {
        Success: true,
        Events: Array.from(mergedEvents.values()),
        Sources: chunkA.Sources.length > 0 ? chunkA.Sources : chunkB.Sources,
        IncompleteSources: Array.from(mergedIncomplete.values()),
      };
    } else {
      const fetchStartIso = validRange ? new Date(reqStartMs - MS_PER_DAY).toISOString() : input.WindowStartIso;
      const fetchEndIso = validRange ? new Date(clampedEndMs + MS_PER_DAY).toISOString() : input.WindowEndIso;
      listRes = await this.ListEvents(provider, user, {
        WindowStartIso: fetchStartIso,
        WindowEndIso: fetchEndIso,
        SourceIDs: input.SourceIDs,
        IncludeCancelled: false,
        TimeZone: input.TimeZone,
      });
    }
    if (!listRes.Success) {
      return {
        Success: false,
        Intervals: [],
        IsComplete: false,
        UncheckedSources: [],
        CheckedAtIso: checkedAtIso,
        ErrorMessage: listRes.ErrorMessage,
      };
    }
    if (callerWindowWasClamped) {
      listRes = {
        ...listRes,
        IncompleteSources: [
          ...listRes.IncompleteSources,
          {
            SourceID: 'window-clamped',
            DisplayName: 'Requested window exceeded maximum span',
            ErrorMessage: `Requested calendar window exceeded the ${MAX_CALENDAR_WINDOW_DAYS}-day maximum and was clamped.`,
          },
        ],
      };
    }

    const blockingSourceIds = new Set(
      listRes.Sources.filter((src) => src.BlocksAvailability).map((src) => src.SourceID),
    );
    const intervals: CalendarFreeBusyInterval[] = [];
    for (const evt of listRes.Events) {
      if (evt.IsCancelled || evt.ResponseStatus === 'Declined') continue;
      if (blockingSourceIds.size > 0 && !blockingSourceIds.has(evt.SourceID)) continue;
      if (evt.IsAllDay && evt.ShowAs !== 'busy' && evt.ShowAs !== 'oof') continue;
      const bounds = ResolveEventEffectiveBoundsMs(evt, input.TimeZone);
      if (!bounds) continue;
      if (!Number.isNaN(reqStartMs) && !Number.isNaN(reqEndMs) && (bounds.EndMs <= reqStartMs || bounds.StartMs >= reqEndMs)) {
        continue;
      }
      intervals.push({
        SourceID: evt.SourceID,
        SourceLabel: evt.ProviderLabel,
        StartIso: new Date(bounds.StartMs).toISOString(),
        EndIso: new Date(bounds.EndMs).toISOString(),
        Status: evt.ShowAs,
        Subject: evt.IsPrivate ? 'Busy' : evt.Subject,
        EventID: evt.ID,
      });
    }

    const unchecked = listRes.IncompleteSources.map((s) => s.DisplayName);
    return {
      Success: true,
      Intervals: intervals,
      IsComplete: unchecked.length === 0,
      UncheckedSources: unchecked,
      CheckedAtIso: checkedAtIso,
    };
  }

  /** Compute cross-calendar suggested meeting slots across ALL selected blocking sources. */
  public async SuggestTimes(
    provider: IMetadataProvider,
    user: UserInfo,
    input: CalendarSuggestTimesInput,
  ): Promise<CalendarSuggestTimesOutput> {
    const fb = await this.GetFreeBusy(provider, user, {
      WindowStartIso: input.WindowStartIso,
      WindowEndIso: input.WindowEndIso,
      SourceIDs: input.SourceIDs,
      TimeZone: input.TimeZone,
    });
    if (!fb.Success) {
      return {
        Success: false,
        Slots: [],
        IsComplete: false,
        UncheckedSources: fb.UncheckedSources,
        CheckedAtIso: fb.CheckedAtIso,
        ErrorMessage: fb.ErrorMessage,
      };
    }

    const rawStart = new Date(input.WindowStartIso);
    const rawEnd = new Date(input.WindowEndIso);
    const maxEnd = new Date(rawStart.getTime() + MAX_CALENDAR_WINDOW_DAYS * MS_PER_DAY);
    const effectiveEndIso = !Number.isNaN(rawEnd.getTime()) && rawEnd > maxEnd ? maxEnd.toISOString() : input.WindowEndIso;
    const slots = ComputeSuggestedTimeSlots({
      WindowStartIso: input.WindowStartIso,
      WindowEndIso: effectiveEndIso,
      BusyIntervals: fb.Intervals,
      DurationMinutes: input.DurationMinutes,
      BufferMinutes: input.BufferMinutes,
      WorkStartHour: input.WorkStartHour,
      WorkEndHour: input.WorkEndHour,
      MaxSlots: input.MaxSlots,
      AllSourcesComplete: fb.IsComplete,
      TimeZone: input.TimeZone,
    });

    return {
      Success: true,
      Slots: slots,
      IsComplete: fb.IsComplete,
      UncheckedSources: fb.UncheckedSources,
      CheckedAtIso: fb.CheckedAtIso,
    };
  }

  /**
   * Live invite conflict check for a message in the user's Unified Inbox.
   * Re-verifies message ownership, extracts invite interval/UID, queries blocking calendars,
   * excludes the invite's own copy, and computes nearby alternative free slots.
   */
  public async CheckInviteConflicts(
    provider: IMetadataProvider,
    user: UserInfo,
    input: InboxCheckInviteConflictsInput,
  ): Promise<InboxCheckInviteConflictsOutput> {
    try {
      const rv = RunView.FromMetadataProvider(provider);
      const msgRes = await rv.RunView<MJInboxMessageEntity>(
        {
          EntityName: 'MJ: Inbox Messages',
          ExtraFilter: `ID = '${EscapeSQLString(input.MessageID)}'`,
          MaxRows: 1,
          ResultType: 'entity_object',
        },
        user,
      );
      if (!msgRes.Success || msgRes.Results.length === 0) {
        return { Success: false, CheckedSourceCount: 0, ErrorMessage: 'Message not found or not accessible.' };
      }
      const message = msgRes.Results[0]!;
      const threadRes = await rv.RunView<MJInboxThreadEntity>(
        {
          EntityName: 'MJ: Inbox Threads',
          ExtraFilter: `ID = '${EscapeSQLString(message.ThreadID)}' AND OwnerUserID = '${EscapeSQLString(user.ID)}'`,
          MaxRows: 1,
          ResultType: 'entity_object',
        },
        user,
      );
      if (!threadRes.Success || threadRes.Results.length === 0) {
        return { Success: false, CheckedSourceCount: 0, ErrorMessage: 'Thread is not owned by the current user.' };
      }

      const invite = this.extractInvitePayloadFromMetadata(message.MetadataJSON);
      if (!invite || !invite.StartIso || !invite.EndIso) {
        return { Success: false, CheckedSourceCount: 0, ErrorMessage: 'Message does not contain a valid meeting invite time window.' };
      }
      // Meeting Responses (Accepted/Tentative/Declined, including legacy misclassified rows) and Cancellations must NEVER trigger conflict checks.
      if (
        !ShouldCheckMeetingInviteConflicts(
          {
            MeetingMessageType: invite.MeetingMessageType,
            CanRespond: invite.CanRespond,
            Title: invite.Title ?? undefined,
            ResponseVerb: invite.ResponseVerb ?? undefined,
          },
          { Subject: message.Subject },
        )
      ) {
        return { Success: true, CheckedSourceCount: 0 };
      }

      const startMs = new Date(invite.StartIso).getTime();
      const endMs = new Date(invite.EndIso).getTime();
      if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs <= startMs) {
        return { Success: false, CheckedSourceCount: 0, ErrorMessage: 'Meeting invite timestamps are invalid.' };
      }

      const timelineStart = new Date(startMs - INVITE_CONFLICT_TIMELINE_PADDING_HOURS * MS_PER_HOUR);
      const logicalSuggestStartMs = Math.max(Date.now(), startMs);
      const logicalSuggestEndMs = Math.max(
        endMs + INVITE_CONFLICT_TIMELINE_PADDING_HOURS * MS_PER_HOUR,
        logicalSuggestStartMs + INVITE_SUGGESTION_HORIZON_DAYS * MS_PER_DAY,
      );
      const combinedFetchStartMs = Math.min(startMs, logicalSuggestStartMs) - MS_PER_DAY;
      const combinedFetchEndMs = Math.max(endMs, logicalSuggestEndMs) + MS_PER_DAY;
      const maxWindowMs = MAX_CALENDAR_WINDOW_DAYS * MS_PER_DAY;

      let listRes: CalendarListEventsOutput;
      let extraSuggestBusy: CalendarFreeBusyInterval[] | null = null;
      let extraUncheckedSources: string[] = [];
      if (combinedFetchEndMs - combinedFetchStartMs <= maxWindowMs) {
        listRes = await this.ListEvents(provider, user, {
          WindowStartIso: new Date(combinedFetchStartMs).toISOString(),
          WindowEndIso: new Date(combinedFetchEndMs).toISOString(),
          SourceIDs: input.SourceIDs,
          IncludeCancelled: false,
          TimeZone: input.TimeZone,
        });
      } else {
        const [conflictList, suggestFb] = await Promise.all([
          this.ListEvents(provider, user, {
            WindowStartIso: new Date(startMs - MS_PER_DAY).toISOString(),
            WindowEndIso: new Date(endMs + MS_PER_DAY).toISOString(),
            SourceIDs: input.SourceIDs,
            IncludeCancelled: false,
            TimeZone: input.TimeZone,
          }),
          this.GetFreeBusy(provider, user, {
            WindowStartIso: new Date(logicalSuggestStartMs).toISOString(),
            WindowEndIso: new Date(
              Math.min(logicalSuggestEndMs, logicalSuggestStartMs + (MAX_CALENDAR_WINDOW_DAYS - 2) * MS_PER_DAY),
            ).toISOString(),
            SourceIDs: input.SourceIDs,
            TimeZone: input.TimeZone,
          }),
        ]);
        listRes = conflictList;
        extraSuggestBusy = suggestFb.Success ? suggestFb.Intervals : [];
        if (!suggestFb.Success) {
          extraUncheckedSources.push(suggestFb.ErrorMessage ?? 'Calendar availability');
        } else {
          extraUncheckedSources.push(...suggestFb.UncheckedSources);
        }
      }
      if (!listRes.Success) {
        return { Success: false, CheckedSourceCount: 0, ErrorMessage: listRes.ErrorMessage };
      }

      const blockingSourceIds = new Set(
        listRes.Sources.filter((src) => src.BlocksAvailability).map((src) => src.SourceID),
      );
      const ownerThread = threadRes.Results[0]!;
      const evaluation = DetectEventConflicts(
        {
          StartIso: invite.StartIso,
          EndIso: invite.EndIso,
          IsAllDay: invite.IsAllDay,
          TimeZone: input.TimeZone,
          ExcludeAccountID: ownerThread.AccountID,
          ExcludeExternalEventID: invite.ExternalEventID,
          ExcludeICalUID: invite.ICalUID,
          ExcludeOccurrenceStartIso: invite.StartIso,
          ExcludeSubject: invite.Title ?? message.Subject,
          BlockingSourceIDs: blockingSourceIds.size > 0 ? blockingSourceIds : undefined,
        },
        listRes.Events,
      );

      const timelineEndMs = endMs + INVITE_CONFLICT_TIMELINE_PADDING_HOURS * MS_PER_HOUR;
      const timelineBlocks: CalendarFreeBusyInterval[] = [];
      const busyForSuggest: CalendarFreeBusyInterval[] = [];
      for (const evt of listRes.Events) {
        if (evt.IsCancelled || evt.ResponseStatus === 'Declined') continue;
        if (blockingSourceIds.size > 0 && !blockingSourceIds.has(evt.SourceID)) continue;
        if (evt.IsAllDay && evt.ShowAs !== 'busy' && evt.ShowAs !== 'oof') continue;
        const bounds = ResolveEventEffectiveBoundsMs(evt, input.TimeZone);
        if (!bounds) continue;
        const interval: CalendarFreeBusyInterval = {
          SourceID: evt.SourceID,
          SourceLabel: evt.ProviderLabel,
          StartIso: new Date(bounds.StartMs).toISOString(),
          EndIso: new Date(bounds.EndMs).toISOString(),
          Status: evt.ShowAs,
          Subject: evt.IsPrivate ? 'Busy' : evt.Subject,
          EventID: evt.ID,
        };
        busyForSuggest.push(interval);
        if (bounds.StartMs < timelineEndMs && bounds.EndMs > timelineStart.getTime()) {
          timelineBlocks.push(interval);
        }
      }

      const durationMin = Math.max(15, Math.round((endMs - startMs) / 60_000));
      const uncheckedSources = Array.from(
        new Set([...listRes.IncompleteSources.map((s) => s.DisplayName), ...extraUncheckedSources]),
      );
      const isComplete = uncheckedSources.length === 0;
      const cappedSuggestEndMs = Math.min(
        logicalSuggestEndMs,
        logicalSuggestStartMs + (MAX_CALENDAR_WINDOW_DAYS - 2) * MS_PER_DAY,
      );
      const suggestedSlots = ComputeSuggestedTimeSlots({
        WindowStartIso: new Date(logicalSuggestStartMs).toISOString(),
        WindowEndIso: new Date(cappedSuggestEndMs).toISOString(),
        BusyIntervals: extraSuggestBusy ?? busyForSuggest,
        TimeZone: input.TimeZone,
        DurationMinutes: durationMin,
        MaxSlots: 4,
        AllSourcesComplete: isComplete,
      });

      const checkedCount = Math.max(0, listRes.Sources.length - listRes.IncompleteSources.length);
      return {
        Success: true,
        CheckedSourceCount: checkedCount,
        Result: {
          CheckedAtIso: new Date().toISOString(),
          IsComplete: isComplete,
          UncheckedSources: uncheckedSources,
          Conflicts: evaluation.Conflicts,
          TentativeWarnings: evaluation.TentativeWarnings,
          TimelineBlocks: timelineBlocks,
          SuggestedSlots: suggestedSlots,
        },
      };
    } catch (err) {
      LogError('InboxCalendarService.CheckInviteConflicts failed', undefined, err);
      return {
        Success: false,
        CheckedSourceCount: 0,
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /** Create a new calendar event on a user-owned calendar (governed by `AllowProviderWriteback` & provider capabilities). */
  public async CreateEvent(
    provider: IMetadataProvider,
    user: UserInfo,
    draft: CalendarEventDraftInput,
  ): Promise<CalendarMutationOutput> {
    try {
      const policy = await LoadAndResolveEffectiveInboxPolicy(provider, user);
      if (policy.EffectivePolicy.AllowProviderWriteback === false) {
        return { Success: false, ErrorMessage: 'Calendar writeback is disabled by your Inbox governance policy.' };
      }
      const handle = await this.resolveOwnedAccountHandleById(provider, user, draft.AccountID);
      if (!handle) {
        return { Success: false, ErrorMessage: 'Calendar account not found or not accessible to the current user.' };
      }
      const caps = handle.Driver.GetCalendarCapabilities();
      if (!caps.SupportsCalendarWrite) {
        return { Success: false, ErrorMessage: `${handle.ProviderName} does not support creating calendar events.` };
      }
      const subject = draft.Subject?.trim();
      const start = new Date(draft.StartIso);
      const end = new Date(draft.EndIso);
      if (!subject) return { Success: false, ErrorMessage: 'Event subject is required.' };
      if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) {
        return { Success: false, ErrorMessage: 'Event EndIso must be strictly after StartIso.' };
      }

      const calendarId = draft.CalendarID?.trim() || 'primary';
      const calAuth = await this.resolveAuthorizedCalendarCredentials(handle, calendarId, true);
      if (!calAuth.Authorized) {
        return { Success: false, ErrorMessage: calAuth.ErrorMessage };
      }
      const isAllDay = Boolean(draft.IsAllDay);
      // H5: For all-day writes, preserve exact UTC-midnight civil dates with TimeZone='UTC' so
      // Graph & Google CalendarWallClock never shift civil dates backward in negative-UTC zones.
      const effectiveStart = isAllDay ? this.normalizeAllDayUtcMidnight(draft.StartIso, start) : start;
      const effectiveEnd = isAllDay ? this.normalizeAllDayUtcMidnight(draft.EndIso, end) : end;
      const effectiveTimeZone = isAllDay ? 'UTC' : (draft.TimeZone || 'UTC');
      const allowOnlineMeeting = Boolean(draft.IsOnlineMeeting && caps.SupportsOnlineMeetingCreation);
      const created = await handle.Driver.CreateEvent(
        {
          Target: {
            Identifier: handle.Mailbox,
            CalendarID: calendarId === 'primary' ? undefined : calendarId,
          },
          Event: {
            Subject: subject,
            Body: draft.Body,
            BodyType: 'Text',
            Start: effectiveStart,
            End: effectiveEnd,
            TimeZone: effectiveTimeZone,
            IsAllDay: isAllDay,
            Location: draft.Location?.trim() || undefined,
            Attendees: (draft.Attendees ?? [])
              .filter((a) => Boolean(a.Email?.trim()))
              .map((a) => ({
                Email: a.Email.trim(),
                Name: a.DisplayName?.trim() || undefined,
                Type: a.Type === 'Optional' ? 'Optional' : 'Required',
              })),
            IsOnlineMeeting: allowOnlineMeeting,
          },
        },
        calAuth.Credentials,
      );

      if (!created.Success || !created.Event) {
        return { Success: false, ErrorMessage: created.ErrorMessage ?? 'Failed to create calendar event.' };
      }

      const sourceId = BuildCalendarSourceID(handle.Account.ID, calendarId);
      const ev = created.Event;
      return {
        Success: true,
        Event: {
          ID: `${sourceId}::${ev.ExternalEventID}`,
          SourceID: sourceId,
          AccountID: handle.Account.ID,
          CalendarID: calendarId,
          ExternalEventID: ev.ExternalEventID,
          SeriesID: ev.SeriesID,
          ICalUID: ev.ICalUID,
          Subject: ev.Subject,
          Body: ev.Body,
          StartIso: (ev.Start ?? start).toISOString(),
          EndIso: (ev.End ?? end).toISOString(),
          IsAllDay: ev.IsAllDay,
          Location: ev.Location,
          OrganizerEmail: ev.Organizer?.Email ?? handle.Mailbox,
          OrganizerName: ev.Organizer?.Name ?? null,
          IsOrganizer: true,
          Attendees: ev.Attendees.map((a) => ({
            Email: a.Email,
            DisplayName: a.Name,
            Type: a.Type,
            Response: a.Response,
          })),
          IsCancelled: ev.IsCancelled,
          ShowAs: 'busy',
          ResponseStatus: 'Accepted',
          OnlineMeetingUrl: ev.OnlineMeetingUrl,
          OnlineMeetingProvider: this.detectOnlineProvider(ev.OnlineMeetingUrl, caps.OnlineMeetingProvider),
          ColorSlot: handle.ColorSlot,
          ProviderLabel: handle.ProviderLabel,
          LastModifiedIso: ev.LastModified ? ev.LastModified.toISOString() : new Date().toISOString(),
        },
      };
    } catch (err) {
      LogError('InboxCalendarService.CreateEvent failed', undefined, err);
      return { Success: false, ErrorMessage: err instanceof Error ? err.message : String(err) };
    }
  }

  /** Update an existing event on a user-owned calendar. */
  public async UpdateEvent(
    provider: IMetadataProvider,
    user: UserInfo,
    draft: CalendarEventDraftInput,
  ): Promise<CalendarMutationOutput> {
    try {
      const policy = await LoadAndResolveEffectiveInboxPolicy(provider, user);
      if (policy.EffectivePolicy.AllowProviderWriteback === false) {
        return { Success: false, ErrorMessage: 'Calendar writeback is disabled by your Inbox governance policy.' };
      }
      if (!draft.ExternalEventID?.trim()) {
        return { Success: false, ErrorMessage: 'UpdateEvent requires ExternalEventID.' };
      }
      const handle = await this.resolveOwnedAccountHandleById(provider, user, draft.AccountID);
      if (!handle) {
        return { Success: false, ErrorMessage: 'Calendar account not found or not accessible to the current user.' };
      }
      const caps = handle.Driver.GetCalendarCapabilities();
      if (!caps.SupportsCalendarWrite) {
        return { Success: false, ErrorMessage: `${handle.ProviderName} does not support updating calendar events.` };
      }
      const start = new Date(draft.StartIso);
      const end = new Date(draft.EndIso);
      if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) {
        return { Success: false, ErrorMessage: 'Event EndIso must be strictly after StartIso.' };
      }

      const calendarId = draft.CalendarID?.trim() || 'primary';
      const calAuth = await this.resolveAuthorizedCalendarCredentials(handle, calendarId, true);
      if (!calAuth.Authorized) {
        return { Success: false, ErrorMessage: calAuth.ErrorMessage };
      }
      const target = {
        Identifier: handle.Mailbox,
        CalendarID: calendarId === 'primary' ? undefined : calendarId,
      };
      // HIGH 1 (fail-closed): Require authoritative GetEvent verification before permitting any update
      const existingCheck = await handle.Driver.GetEvent(
        { Target: target, ExternalEventID: draft.ExternalEventID.trim() },
        calAuth.Credentials,
      );
      if (!existingCheck.Success || !existingCheck.Event) {
        return {
          Success: false,
          ErrorMessage:
            existingCheck.ErrorMessage ??
            'Unable to verify event details before updating.',
        };
      }
      if (existingCheck.Event.IsPrivate || existingCheck.Event.Subject === 'Private') {
        return {
          Success: false,
          ErrorMessage: 'Private calendar events cannot be edited from Unified Inbox.',
        };
      }

      const isAllDay = Boolean(draft.IsAllDay);
      const effectiveStart = isAllDay ? this.normalizeAllDayUtcMidnight(draft.StartIso, start) : start;
      const effectiveEnd = isAllDay ? this.normalizeAllDayUtcMidnight(draft.EndIso, end) : end;
      const effectiveTimeZone = isAllDay ? 'UTC' : (draft.TimeZone || 'UTC');
      const updated = await handle.Driver.UpdateEvent(
        {
          Target: target,
          ExternalEventID: draft.ExternalEventID.trim(),
          Changes: {
            Subject: draft.Subject?.trim(),
            ...(draft.BodyChanged !== false && draft.Body !== undefined
              ? { Body: draft.Body, BodyType: draft.BodyIsHTML ? 'HTML' : ('Text' as const) }
              : {}),
            Start: effectiveStart,
            End: effectiveEnd,
            TimeZone: effectiveTimeZone,
            IsAllDay: isAllDay,
            Location: draft.Location?.trim() || undefined,
            ...(draft.AttendeesChanged !== false && draft.Attendees !== undefined
              ? {
                  Attendees: draft.Attendees
                    .filter((a) => Boolean(a.Email?.trim()))
                    .map((a) => ({
                      Email: a.Email.trim(),
                      Name: a.DisplayName?.trim() || undefined,
                      Type: a.Type === 'Optional' ? ('Optional' as const) : ('Required' as const),
                    })),
                }
              : {}),
            ...(draft.IsOnlineMeetingChanged === true && draft.IsOnlineMeeting !== undefined
              ? { IsOnlineMeeting: Boolean(draft.IsOnlineMeeting && caps.SupportsOnlineMeetingCreation) }
              : {}),
          },
        },
        calAuth.Credentials,
      );

      if (!updated.Success || !updated.Event) {
        return { Success: false, ErrorMessage: updated.ErrorMessage ?? 'Failed to update calendar event.' };
      }
      const sourceId = BuildCalendarSourceID(handle.Account.ID, calendarId);
      const ev = updated.Event;
      return {
        Success: true,
        Event: {
          ID: `${sourceId}::${ev.ExternalEventID}`,
          SourceID: sourceId,
          AccountID: handle.Account.ID,
          CalendarID: calendarId,
          ExternalEventID: ev.ExternalEventID,
          SeriesID: ev.SeriesID,
          ICalUID: ev.ICalUID,
          Subject: ev.Subject,
          Body: ev.Body,
          StartIso: (ev.Start ?? start).toISOString(),
          EndIso: (ev.End ?? end).toISOString(),
          IsAllDay: ev.IsAllDay,
          Location: ev.Location,
          OrganizerEmail: ev.Organizer?.Email ?? handle.Mailbox,
          OrganizerName: ev.Organizer?.Name ?? null,
          IsOrganizer: true,
          Attendees: ev.Attendees.map((a) => ({
            Email: a.Email,
            DisplayName: a.Name,
            Type: a.Type,
            Response: a.Response,
          })),
          IsCancelled: ev.IsCancelled,
          ShowAs: 'busy',
          ResponseStatus: 'Accepted',
          OnlineMeetingUrl: ev.OnlineMeetingUrl,
          OnlineMeetingProvider: this.detectOnlineProvider(ev.OnlineMeetingUrl, caps.OnlineMeetingProvider),
          ColorSlot: handle.ColorSlot,
          ProviderLabel: handle.ProviderLabel,
          LastModifiedIso: ev.LastModified ? ev.LastModified.toISOString() : new Date().toISOString(),
        },
      };
    } catch (err) {
      LogError('InboxCalendarService.UpdateEvent failed', undefined, err);
      return { Success: false, ErrorMessage: err instanceof Error ? err.message : String(err) };
    }
  }

  /** Cancel an event on a user-owned calendar. */
  public async CancelEvent(
    provider: IMetadataProvider,
    user: UserInfo,
    input: CalendarCancelEventInput,
  ): Promise<CalendarMutationOutput> {
    try {
      const policy = await LoadAndResolveEffectiveInboxPolicy(provider, user);
      if (policy.EffectivePolicy.AllowProviderWriteback === false) {
        return { Success: false, ErrorMessage: 'Calendar writeback is disabled by your Inbox governance policy.' };
      }
      const handle = await this.resolveOwnedAccountHandleById(provider, user, input.AccountID);
      if (!handle) {
        return { Success: false, ErrorMessage: 'Calendar account not found or not accessible to the current user.' };
      }
      const caps = handle.Driver.GetCalendarCapabilities();
      if (!caps.SupportsCalendarWrite) {
        return { Success: false, ErrorMessage: `${handle.ProviderName} does not support cancelling calendar events.` };
      }
      const calendarId = input.CalendarID?.trim() || 'primary';
      const calAuth = await this.resolveAuthorizedCalendarCredentials(handle, calendarId, true);
      if (!calAuth.Authorized) {
        return { Success: false, ErrorMessage: calAuth.ErrorMessage };
      }
      const res = await handle.Driver.CancelEvent(
        {
          Target: {
            Identifier: handle.Mailbox,
            CalendarID: calendarId === 'primary' ? undefined : calendarId,
          },
          ExternalEventID: input.ExternalEventID,
          Comment: input.Comment,
        },
        calAuth.Credentials,
      );
      return { Success: res.Success, ErrorMessage: res.ErrorMessage };
    } catch (err) {
      LogError('InboxCalendarService.CancelEvent failed', undefined, err);
      return { Success: false, ErrorMessage: err instanceof Error ? err.message : String(err) };
    }
  }

  /** Submit RSVP (`Accept` | `TentativelyAccept` | `Decline`) for a calendar event. */
  public async RespondToEvent(
    provider: IMetadataProvider,
    user: UserInfo,
    input: CalendarRespondToEventInput,
  ): Promise<CalendarMutationOutput> {
    try {
      const policy = await LoadAndResolveEffectiveInboxPolicy(provider, user);
      if (policy.EffectivePolicy.AllowProviderWriteback === false) {
        return { Success: false, ErrorMessage: 'Calendar RSVP writeback is disabled by your Inbox governance policy.' };
      }
      const handle = await this.resolveOwnedAccountHandleById(provider, user, input.AccountID);
      if (!handle) {
        return { Success: false, ErrorMessage: 'Calendar account not found or not accessible to the current user.' };
      }
      const caps = handle.Driver.GetCalendarCapabilities();
      if (!caps.SupportsRSVP) {
        return { Success: false, ErrorMessage: `${handle.ProviderName} does not support calendar RSVP.` };
      }

      const rsvpCalendarId = input.CalendarID?.trim() || 'primary';
      const calAuth = await this.resolveAuthorizedCalendarCredentials(handle, rsvpCalendarId, true);
      if (!calAuth.Authorized) {
        return { Success: false, ErrorMessage: calAuth.ErrorMessage };
      }
      const res = await handle.Driver.RespondToCalendarEvent(
        {
          Identifier: handle.Mailbox,
          CalendarID: rsvpCalendarId === 'primary' ? undefined : rsvpCalendarId,
          EventID: input.ExternalEventID,
          Response: input.Response,
          Comment: input.Comment,
        },
        calAuth.Credentials,
      );
      return { Success: res.Success, ErrorMessage: res.ErrorMessage };
    } catch (err) {
      LogError('InboxCalendarService.RespondToEvent failed', undefined, err);
      return { Success: false, ErrorMessage: err instanceof Error ? err.message : String(err) };
    }
  }

  /**
   * Attach an already-existing external calendar event to an authorized MJ entity record via
   * `CalendarEventLinks.AttachExistingEvent` — NEVER creates or sends a new provider event!
   */
  public async AttachEventToRecord(
    provider: IMetadataProvider,
    user: UserInfo,
    input: CalendarAttachEventToRecordInput,
  ): Promise<CalendarAttachEventOutput> {
    try {
      const handle = await this.resolveOwnedAccountHandleById(provider, user, input.AccountID);
      if (!handle) {
        return { Success: false, ErrorMessage: 'Calendar account not found or not accessible to the current user.' };
      }
      const entity = provider.EntityByName(input.EntityName);
      if (!entity) {
        return { Success: false, ErrorMessage: `Entity '${input.EntityName}' not found.` };
      }
      const key = CompositeKey.FromURLSegment(entity, input.RecordID);
      const pkFields = entity.PrimaryKeys.map((pk) => pk.Name);
      // Verify the user can actually read the target record (RLS/permission check) before creating a link!
      const rv = RunView.FromMetadataProvider(provider);
      const checkRead = await rv.RunView<Record<string, unknown>>(
        {
          EntityName: entity.Name,
          ExtraFilter: key.ToWhereClause(),
          Fields: pkFields.length > 0 ? pkFields : undefined,
          MaxRows: 1,
          ResultType: 'simple',
        },
        user,
      );
      if (!checkRead.Success || checkRead.Results.length === 0) {
        return { Success: false, ErrorMessage: `Record '${input.RecordID}' on '${entity.Name}' is not accessible.` };
      }

      const links = new CalendarEventLinks(provider);
      const calendarId = input.CalendarID?.trim() || 'primary';
      const attached = await links.AttachExistingEvent(
        {
          ProviderName: handle.ProviderName,
          Target: {
            Identifier: handle.Mailbox,
            CalendarID: calendarId === 'primary' ? undefined : calendarId,
          },
          ExternalEventID: input.ExternalEventID,
          ExternalSeriesID: input.ExternalSeriesID ?? null,
          ICalUID: input.ICalUID ?? null,
          EntityName: entity.Name,
          RecordKey: key,
          Credentials: handle.Credentials,
          VerifyWithProvider: false,
        },
        user,
      );

      if (!attached.Success || !attached.Link) {
        return { Success: false, ErrorMessage: attached.ErrorMessage ?? 'Failed to attach event to record.' };
      }
      return { Success: true, LinkID: attached.Link.ID };
    } catch (err) {
      LogError('InboxCalendarService.AttachEventToRecord failed', undefined, err);
      return { Success: false, ErrorMessage: err instanceof Error ? err.message : String(err) };
    }
  }

  // ---------------------------------------------------------------------------
  // Private helpers
  // ---------------------------------------------------------------------------

  private async resolveOwnedCalendarHandlesWithStatus(
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<{ Handles: ResolvedCalendarAccountHandle[]; DiscoveryErrors: Array<{ SourceID: string; DisplayName: string; ErrorMessage: string }> }> {
    const rv = RunView.FromMetadataProvider(provider);
    const [acctRes, typeRes] = await Promise.all([
      rv.RunView<MJInboxAccountEntity>(
        {
          EntityName: 'MJ: Inbox Accounts',
          ExtraFilter: `OwnerUserID = '${EscapeSQLString(user.ID)}' AND IsActive = 1`,
          ResultType: 'entity_object',
        },
        user,
      ),
      rv.RunView<MJInboxChannelTypeEntity>(
        {
          EntityName: 'MJ: Inbox Channel Types',
          ExtraFilter: 'IsActive = 1',
          ResultType: 'entity_object',
        },
        user,
      ),
    ]);

    if (!acctRes.Success || !typeRes.Success) {
      const errMsg = !acctRes.Success
        ? (acctRes.ErrorMessage || 'Failed to query user Inbox accounts.')
        : (typeRes.ErrorMessage || 'Failed to query Inbox channel types.');
      return {
        Handles: [],
        DiscoveryErrors: [
          {
            SourceID: 'calendar-discovery',
            DisplayName: 'Calendar Account Discovery',
            ErrorMessage: errMsg,
          },
        ],
      };
    }

    const typesById = new Map<string, MJInboxChannelTypeEntity>();
    for (const ct of typeRes.Results) {
      typesById.set(ct.ID.toLowerCase(), ct);
    }

    const handles: ResolvedCalendarAccountHandle[] = [];
    const discoveryErrors: Array<{ SourceID: string; DisplayName: string; ErrorMessage: string }> = [];
    const calendarDrivers = new Set(['OutlookGraph', 'Microsoft Graph', 'Gmail', 'GmailOAuth', 'LocalJson', 'LocalJsonMultiSource']);
    const ownedAccounts = acctRes.Results.filter((acct) => UUIDsEqual(acct.OwnerUserID, user.ID));
    const resolvedEntries = await Promise.all(
      ownedAccounts.map(async (acct) => {
        const channelType = typesById.get(acct.ChannelTypeID.toLowerCase());
        if (!channelType) {
          return {
            Handle: null as ResolvedCalendarAccountHandle | null,
            Error: {
              SourceID: BuildCalendarSourceID(acct.ID, 'channel-type-missing'),
              DisplayName: acct.DisplayLabel || acct.AddressOrHandle || acct.ID,
              ErrorMessage: 'Inbox channel type for this account could not be resolved.',
            },
          };
        }
        const driverClass = channelType.DriverClass?.trim() ?? '';
        const resolved = await this.resolveAccountHandle(provider, user, acct, channelType);
        if (resolved) {
          return { Handle: resolved, Error: null };
        }
        if (calendarDrivers.has(driverClass)) {
          return {
            Handle: null as ResolvedCalendarAccountHandle | null,
            Error: {
              SourceID: BuildCalendarSourceID(acct.ID, 'provider-unavailable'),
              DisplayName: acct.DisplayLabel || acct.AddressOrHandle || driverClass,
              ErrorMessage: `Calendar provider '${driverClass}' could not be initialized.`,
            },
          };
        }
        return { Handle: null as ResolvedCalendarAccountHandle | null, Error: null };
      }),
    );
    for (const entry of resolvedEntries) {
      if (entry.Handle) handles.push(entry.Handle);
      if (entry.Error) discoveryErrors.push(entry.Error);
    }
    return { Handles: handles, DiscoveryErrors: discoveryErrors };
  }

  private async resolveOwnedCalendarHandles(
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<ResolvedCalendarAccountHandle[]> {
    const { Handles } = await this.resolveOwnedCalendarHandlesWithStatus(provider, user);
    return Handles;
  }

  private async resolveOwnedAccountHandleById(
    provider: IMetadataProvider,
    user: UserInfo,
    accountId: string,
  ): Promise<ResolvedCalendarAccountHandle | null> {
    const cleanAccountId = accountId?.trim();
    if (!cleanAccountId) return null;
    const rv = RunView.FromMetadataProvider(provider);
    const [acctRes, typeRes] = await Promise.all([
      rv.RunView<MJInboxAccountEntity>(
        {
          EntityName: 'MJ: Inbox Accounts',
          ExtraFilter: `ID = '${EscapeSQLString(cleanAccountId)}' AND OwnerUserID = '${EscapeSQLString(user.ID)}' AND IsActive = 1`,
          MaxRows: 1,
          ResultType: 'entity_object',
        },
        user,
      ),
      rv.RunView<MJInboxChannelTypeEntity>(
        {
          EntityName: 'MJ: Inbox Channel Types',
          ExtraFilter: 'IsActive = 1',
          ResultType: 'entity_object',
        },
        user,
      ),
    ]);
    if (!acctRes.Success || !typeRes.Success || acctRes.Results.length === 0) {
      return null;
    }
    const acct = acctRes.Results.find(
      (a) => UUIDsEqual(a.ID, cleanAccountId) && UUIDsEqual(a.OwnerUserID, user.ID),
    );
    if (!acct) return null;
    const channelType = typeRes.Results.find((ct) => UUIDsEqual(ct.ID, acct.ChannelTypeID));
    if (!channelType) return null;
    return this.resolveAccountHandle(provider, user, acct, channelType);
  }

  private async resolveAccountHandle(
    provider: IMetadataProvider,
    user: UserInfo,
    account: MJInboxAccountEntity,
    channelType: MJInboxChannelTypeEntity,
  ): Promise<ResolvedCalendarAccountHandle | null> {
    if (this.customResolver) {
      return this.customResolver(provider, user, account, channelType);
    }

    const driverClass = channelType.DriverClass?.trim() ?? '';
    if (driverClass === 'OutlookGraph' || driverClass === 'Microsoft Graph') {
      return this.resolveOAuthHandle(provider, user, account, channelType, 'Microsoft Graph', 'Outlook', 'brand');
    }
    if (driverClass === 'Gmail' || driverClass === 'GmailOAuth') {
      return this.resolveOAuthHandle(provider, user, account, channelType, 'Gmail', 'Google', 'success');
    }
    if (driverClass === 'LocalJson' || driverClass === 'LocalJsonMultiSource') {
      // Security (F-16 / N-2): Reuse LocalJsonMultiSourceInboxProvider confinement — require
      // server-injected LocalJsonMockDir or MJ_MOCK_COMM_DIR, NEVER read MockDir/FixtureFilePath
      // from user-writable SyncPolicyJSON, parse via ParseSafeLocalJsonSyncPolicy, and reject
      // path traversal in AddressOrHandle.
      const configuredDir = this.localJsonMockDir?.trim() || process.env[MJ_MOCK_COMM_DIR_ENV]?.trim();
      if (!configuredDir) {
        return null;
      }
      const mailbox = account.AddressOrHandle?.trim();
      if (!mailbox || /[\\/]|\.\./.test(mailbox)) {
        return null;
      }
      const policy = ParseSafeLocalJsonSyncPolicy(account.SyncPolicyJSON, configuredDir);
      const driver = new LocalJsonCommunicationProvider(configuredDir, {
        PersistWrites: policy.PersistWrites,
        FixtureFilePath: policy.FixtureFilePath ?? undefined,
      });
      const creds: LocalJsonCommunicationCredentials = {
        disableEnvironmentFallback: true,
        mockDir: configuredDir,
        PersistWrites: policy.PersistWrites,
        ...(policy.FixtureFilePath ? { FixtureFilePath: policy.FixtureFilePath } : {}),
      };
      return {
        Account: account,
        ChannelType: channelType,
        DriverClass: driverClass,
        ProviderName: 'Local JSON',
        ProviderLabel: account.DisplayLabel || 'Local Calendar',
        ColorSlot: 'accent',
        Driver: driver,
        Credentials: creds,
        Mailbox: mailbox,
        HealthStatus: 'Healthy',
        RemediationHint: null,
      };
    }

    // Non-calendar channels (Slack, Teams chat, MJ Collaboration) are gracefully skipped
    return null;
  }

  private async resolveOAuthHandle(
    provider: IMetadataProvider,
    user: UserInfo,
    account: MJInboxAccountEntity,
    channelType: MJInboxChannelTypeEntity,
    commProviderName: 'Microsoft Graph' | 'Gmail',
    providerLabel: string,
    colorSlot: CalendarSourceSummary['ColorSlot'],
  ): Promise<ResolvedCalendarAccountHandle | null> {
    const driver = MJGlobal.Instance.ClassFactory.CreateInstance<BaseCommunicationProvider>(
      BaseCommunicationProvider,
      commProviderName,
    );
    if (!driver) return null;

    if (!account.UserConnectedAccountID) {
      return {
        Account: account,
        ChannelType: channelType,
        DriverClass: channelType.DriverClass,
        ProviderName: commProviderName,
        ProviderLabel: providerLabel,
        ColorSlot: colorSlot,
        Driver: driver,
        Credentials: { disableEnvironmentFallback: true },
        Mailbox: account.AddressOrHandle || '',
        HealthStatus: 'ReauthRequired',
        RemediationHint: `Connect your ${providerLabel} account in My Connected Accounts to view calendar events.`,
      };
    }

    try {
      const tokenResolver = new DefaultUserDelegatedOAuthTokenResolver();
      const token = await tokenResolver.ResolveTokenForCommunicationProvider(
        commProviderName,
        user,
        provider,
        { ConnectedAccountID: account.UserConnectedAccountID },
      );
      if (!token || !UUIDsEqual(token.ConnectedAccountID, account.UserConnectedAccountID)) {
        return {
          Account: account,
          ChannelType: channelType,
          DriverClass: channelType.DriverClass,
          ProviderName: commProviderName,
          ProviderLabel: providerLabel,
          ColorSlot: colorSlot,
          Driver: driver,
          Credentials: { disableEnvironmentFallback: true },
          Mailbox: account.AddressOrHandle || '',
          HealthStatus: 'ReauthRequired',
          RemediationHint: `Re-authenticate ${account.DisplayLabel} to restore calendar access.`,
        };
      }
      const mailbox = token.ExternalEmail?.trim() || account.AddressOrHandle || '';
      const credentials = BuildDelegatedProviderCredentials(token, { AllowSend: true });
      return {
        Account: account,
        ChannelType: channelType,
        DriverClass: channelType.DriverClass,
        ProviderName: commProviderName,
        ProviderLabel: providerLabel,
        ColorSlot: colorSlot,
        Driver: driver,
        Credentials: credentials,
        Mailbox: mailbox,
        HealthStatus: 'Healthy',
        RemediationHint: null,
      };
    } catch {
      return {
        Account: account,
        ChannelType: channelType,
        DriverClass: channelType.DriverClass,
        ProviderName: commProviderName,
        ProviderLabel: providerLabel,
        ColorSlot: colorSlot,
        Driver: driver,
        Credentials: { disableEnvironmentFallback: true },
        Mailbox: account.AddressOrHandle || '',
        HealthStatus: 'ReauthRequired',
        RemediationHint: `Token refresh failed for ${account.DisplayLabel}; reconnect in My Connected Accounts.`,
      };
    }
  }

  private async expandHandleToSourcesWithStatus(
    handle: ResolvedCalendarAccountHandle,
    allowWriteback: boolean,
  ): Promise<{ Sources: CalendarSourceSummary[]; DiscoveryErrors: Array<{ SourceID: string; DisplayName: string; ErrorMessage: string }> }> {
    const rawCaps: CalendarCapabilities = handle.Driver.GetCalendarCapabilities();
    let calendars: CalendarSummary[] = [];
    const discoveryErrors: Array<{ SourceID: string; DisplayName: string; ErrorMessage: string }> = [];
    let listDiscoveryFailed = false;
    const cacheKey = this.authorizedCalendarCacheKey(handle.Account.OwnerUserID, handle.Account.ID);
    const clearEpochAtStart = this.cacheClearEpoch;
    // Monotonically increasing sequence guarantees deleted/failed entries never reuse an older generation (Astra H7).
    const discoveryGen = ++this.nextDiscoverySeq;
    this.discoveryGenerationByAccount.set(cacheKey, discoveryGen);

    if (handle.HealthStatus === 'Healthy' && handle.Driver.SupportsOperation('ListCalendars')) {
      try {
        const res = await handle.Driver.ListCalendars({ Identifier: handle.Mailbox }, handle.Credentials);
        if (!res.Success) {
          listDiscoveryFailed = true;
          discoveryErrors.push({
            SourceID: BuildCalendarSourceID(handle.Account.ID, 'discovery'),
            DisplayName: handle.Account.DisplayLabel || handle.Mailbox,
            ErrorMessage: res.ErrorMessage ?? 'Calendar discovery failed for this account.',
          });
        } else {
          calendars = res.Calendars;
          if (res.HasMore) {
            discoveryErrors.push({
              SourceID: BuildCalendarSourceID(handle.Account.ID, 'discovery-truncated'),
              DisplayName: handle.Account.DisplayLabel || handle.Mailbox,
              ErrorMessage: 'Calendar discovery hit pagination limit; additional calendars were not checked.',
            });
          }
        }
      } catch (err) {
        listDiscoveryFailed = true;
        discoveryErrors.push({
          SourceID: BuildCalendarSourceID(handle.Account.ID, 'discovery'),
          DisplayName: handle.Account.DisplayLabel || handle.Mailbox,
          ErrorMessage: err instanceof Error ? err.message : String(err),
        });
      }
    }

    if (calendars.length === 0 && !listDiscoveryFailed) {
      calendars = [
        {
          CalendarID: 'primary',
          Name: handle.Account.DisplayLabel || `${handle.ProviderLabel} — ${handle.Mailbox}`,
          IsPrimary: true,
          CanEdit: handle.HealthStatus === 'Healthy',
          OwnerEmail: handle.Mailbox,
        },
      ];
    }

    const mapped = calendars.map((cal, idx): CalendarSourceSummary => {
      const canEdit = cal.CanEdit && handle.HealthStatus === 'Healthy';
      const effectiveCaps: CalendarCapabilitiesModel = IntersectCalendarCapabilities(
        rawCaps,
        allowWriteback,
        canEdit,
      );
      const slotCycle: CalendarSourceSummary['ColorSlot'][] = ['brand', 'success', 'accent', 'info', 'warning'];
      const colorSlot = idx === 0 ? handle.ColorSlot : (slotCycle[idx % slotCycle.length] ?? handle.ColorSlot);
      return {
        SourceID: BuildCalendarSourceID(handle.Account.ID, cal.CalendarID),
        AccountID: handle.Account.ID,
        CalendarID: cal.CalendarID,
        DisplayName: cal.IsPrimary
          ? (handle.Account.DisplayLabel || cal.Name)
          : cal.Name,
        AccountEmail: cal.OwnerEmail || handle.Mailbox,
        ProviderDriver: handle.DriverClass,
        ProviderName: handle.ProviderName,
        ColorSlot: colorSlot,
        IsPrimary: cal.IsPrimary,
        CanEdit: canEdit,
        Visible: true,
        BlocksAvailability: cal.IsPrimary,
        HealthStatus: !effectiveCaps.SupportsCalendarWrite && handle.HealthStatus === 'Healthy' ? 'ReadOnly' : handle.HealthStatus,
        RemediationHint: handle.RemediationHint,
        Capabilities: effectiveCaps,
      };
    });
    if (
      !listDiscoveryFailed &&
      mapped.length > 0 &&
      handle.HealthStatus === 'Healthy' &&
      clearEpochAtStart === this.cacheClearEpoch &&
      this.discoveryGenerationByAccount.get(cacheKey) === discoveryGen
    ) {
      this.recordAuthorizedCalendars(handle.Account.OwnerUserID, handle.Account.ID, mapped);
    } else if (
      this.discoveryGenerationByAccount.get(cacheKey) === discoveryGen &&
      !this.authorizedCalendarCache.has(cacheKey)
    ) {
      // Clean up generation entry when failed/unhealthy discovery never populated the cache (Astra L1).
      this.discoveryGenerationByAccount.delete(cacheKey);
    }
    return { Sources: mapped, DiscoveryErrors: discoveryErrors };
  }

  private async expandHandleToSources(
    handle: ResolvedCalendarAccountHandle,
    allowWriteback: boolean,
  ): Promise<CalendarSourceSummary[]> {
    const { Sources } = await this.expandHandleToSourcesWithStatus(handle, allowWriteback);
    return Sources;
  }

  private normalizeGetEventsEvent(
    evt: GetEventsEvent,
    source: CalendarSourceSummary,
    actingMailbox: string,
  ): CalendarEventModel | null {
    if (!evt.StartTime || !evt.EndTime) return null;
    const selfLower = actingMailbox.trim().toLowerCase();
    const organizerLower = evt.Organizer?.trim().toLowerCase() ?? '';
    const isOrganizer = Boolean(organizerLower && organizerLower === selfLower);
    const attendees: CalendarEventAttendeeModel[] = evt.AttendeeDetails && evt.AttendeeDetails.length > 0
      ? evt.AttendeeDetails.map((a) => ({
          Email: a.Email,
          DisplayName: a.Name,
          Type: a.Type,
          Response: a.Response,
          IsOrganizer: a.Email.trim().toLowerCase() === organizerLower,
        }))
      : evt.Attendees.map((email) => ({
          Email: email,
          Type: 'Required',
          Response: 'None' as CalendarResponseStatus,
          IsOrganizer: email.trim().toLowerCase() === organizerLower,
        }));

    return {
      ID: `${source.SourceID}::${evt.ExternalSystemRecordID}`,
      SourceID: source.SourceID,
      AccountID: source.AccountID,
      CalendarID: evt.CalendarID ?? source.CalendarID,
      ExternalEventID: evt.ExternalSystemRecordID,
      SeriesID: evt.SeriesID ?? null,
      ICalUID: evt.ICalUID ?? null,
      Subject: evt.IsPrivate ? 'Private appointment' : (evt.Subject || '(No title)'),
      Body: evt.IsPrivate ? '' : (evt.Body ?? ''),
      StartIso: evt.StartTime.toISOString(),
      EndIso: evt.EndTime.toISOString(),
      IsAllDay: Boolean(evt.IsAllDay),
      Location: evt.IsPrivate ? null : (evt.Location ?? null),
      OrganizerEmail: evt.Organizer ?? null,
      OrganizerName: evt.OrganizerName ?? null,
      IsOrganizer: isOrganizer,
      Attendees: evt.IsPrivate ? [] : attendees,
      IsCancelled: evt.IsCancelled,
      IsPrivate: evt.IsPrivate,
      ShowAs: (evt.ShowAs ?? 'busy') as CalendarShowAsKind,
      ResponseStatus: (evt.ResponseStatus ?? (isOrganizer ? 'Accepted' : 'None')) as CalendarResponseStatus,
      OnlineMeetingUrl: evt.IsPrivate ? null : (evt.OnlineMeetingUrl ?? null),
      OnlineMeetingProvider: evt.IsPrivate
        ? null
        : (evt.OnlineMeetingProvider ?? this.detectOnlineProvider(evt.OnlineMeetingUrl, source.Capabilities.OnlineMeetingProvider)),
      WebLink: evt.WebLink ?? null,
      RecurrenceSummary: evt.RecurrenceSummary ?? null,
      ColorSlot: source.ColorSlot,
      ProviderLabel: source.ProviderName === 'Microsoft Graph' ? 'Outlook' : source.ProviderName === 'Gmail' ? 'Google' : source.DisplayName,
      LastModifiedIso: evt.LastModified ? evt.LastModified.toISOString() : null,
    };
  }

  private detectOnlineProvider(
    url: string | null | undefined,
    fallback: CalendarOnlineMeetingProviderKind | null,
  ): CalendarOnlineMeetingProviderKind | null {
    if (!url) return null;
    let parsed: URL;
    try {
      parsed = new URL(url);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return fallback ?? 'other';
    } catch {
      return fallback ?? 'other';
    }
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'teams.microsoft.com' ||
      host.endsWith('.teams.microsoft.com') ||
      host === 'teams.live.com' ||
      host.endsWith('.teams.live.com')
    ) {
      return 'teams';
    }
    if (host === 'meet.google.com') return 'google_meet';
    if (host === 'zoom.us' || host.endsWith('.zoom.us')) return 'zoom';
    if (host === 'meet.local.mock' || parsed.pathname.toLowerCase().startsWith('/meet/')) return 'mj_meet';
    return fallback ?? 'other';
  }

  private async annotateLinkedRecordCounts(
    provider: IMetadataProvider,
    user: UserInfo,
    events: CalendarEventModel[],
    handleByAccountId: Map<string, ResolvedCalendarAccountHandle>,
  ): Promise<CalendarEventModel[]> {
    if (events.length === 0) return events;
    const linksApi = new CalendarEventLinks(provider);
    const byGroup = new Map<string, { Handle: ResolvedCalendarAccountHandle; CalendarID: string; Events: CalendarEventModel[] }>();

    for (const evt of events) {
      const handle = handleByAccountId.get(evt.AccountID);
      if (!handle) continue;
      const gKey = `${handle.Account.ID}::${evt.CalendarID}`;
      const existing = byGroup.get(gKey);
      if (existing) existing.Events.push(evt);
      else byGroup.set(gKey, { Handle: handle, CalendarID: evt.CalendarID, Events: [evt] });
    }

    const countsByEventId = new Map<string, number>();
    await Promise.all(
      [...byGroup.values()].map(async (group) => {
        try {
          const rows = await linksApi.ListLinksForEvents(
            {
              ProviderName: group.Handle.ProviderName,
              Target: {
                Identifier: group.Handle.Mailbox,
                CalendarID: group.CalendarID === 'primary' ? undefined : group.CalendarID,
              },
              ExternalEventIDs: group.Events.map((e) => e.ExternalEventID),
              ICalUIDs: group.Events.map((e) => e.ICalUID).filter((u): u is string => Boolean(u)),
            },
            user,
          );
          for (const evt of group.Events) {
            const matched = rows.filter(
              (r) =>
                r.ExternalEventID === evt.ExternalEventID ||
                (Boolean(evt.ICalUID) && r.ICalUID === evt.ICalUID),
            );
            if (matched.length > 0) {
              countsByEventId.set(evt.ID, matched.length);
            }
          }
        } catch {
          // Non-fatal: link badge count degrades cleanly to 0 if provider metadata not registered
        }
      }),
    );

    return events.map((evt) => ({
      ...evt,
      LinkedRecordCount: countsByEventId.get(evt.ID) ?? 0,
    }));
  }

  private async loadLinkedRecordsForEvent(
    provider: IMetadataProvider,
    user: UserInfo,
    handle: ResolvedCalendarAccountHandle,
    calendarId: string,
    externalEventId: string,
    icalUid: string | null,
  ): Promise<CalendarLinkedRecordItem[]> {
    try {
      const linksApi = new CalendarEventLinks(provider);
      const links = await linksApi.ListLinksForEvents(
        {
          ProviderName: handle.ProviderName,
          Target: {
            Identifier: handle.Mailbox,
            CalendarID: calendarId === 'primary' ? undefined : calendarId,
          },
          ExternalEventIDs: [externalEventId],
          ICalUIDs: icalUid ? [icalUid] : [],
        },
        user,
      );
      if (links.length === 0) return [];

      const rv = RunView.FromMetadataProvider(provider);
      const items: CalendarLinkedRecordItem[] = [];

      const entitiesById = IndexByUUID(provider.Entities, (e) => e.ID);
      for (const link of links.slice(0, MAX_DOSSIER_LINKED_RECORDS)) {
        const entity = entitiesById.Get(link.EntityID);
        if (!entity) continue;
        const key = CompositeKey.FromURLSegment(entity, link.RecordID);
        const pkFields = entity.PrimaryKeys.map((pk) => pk.Name);
        const nameField = entity.NameField?.Name;
        const fields = Array.from(new Set([...pkFields, ...(nameField ? [nameField] : [])]));
        // Verify record readability under the calling user (respects RLS/FLS!)
        const readRes = await rv.RunView<Record<string, unknown>>(
          {
            EntityName: entity.Name,
            ExtraFilter: key.ToWhereClause(),
            Fields: fields.length > 0 ? fields : undefined,
            MaxRows: 1,
            ResultType: 'simple',
          },
          user,
        );
        if (!readRes.Success || readRes.Results.length === 0) continue;
        const row = readRes.Results[0]!;
        const displayName =
          (nameField && typeof row[nameField] === 'string' && String(row[nameField]).trim()) ||
          `${entity.Name} (${link.RecordID})`;
        items.push({
          LinkID: link.ID,
          EntityName: entity.Name,
          RecordID: link.RecordID,
          DisplayName: displayName,
          Subtitle: `${entity.Name} · ${link.RecordID}`,
          IconClass: entity.Icon || 'fa-solid fa-link',
        });
      }

      return items;
    } catch {
      return [];
    }
  }

  private async loadRelatedThreadsForEvent(
    provider: IMetadataProvider,
    user: UserInfo,
    event: CalendarEventModel,
  ): Promise<CalendarRelatedThreadItem[]> {
    try {
      const subjectClean = event.Subject.replace(/^(re|fwd|fw):\s*/i, '').trim();
      if (subjectClean.length < 3) return [];
      const token = EscapeSQLString(subjectClean.slice(0, 60));
      const rv = RunView.FromMetadataProvider(provider);
      const res = await rv.RunView<MJInboxThreadEntity>(
        {
          EntityName: 'MJ: Inbox Threads',
          ExtraFilter: `OwnerUserID = '${EscapeSQLString(user.ID)}' AND Subject LIKE '%${token}%'`,
          OrderBy: 'LastMessageAt DESC',
          MaxRows: MAX_DOSSIER_RELATED_THREADS,
          ResultType: 'entity_object',
        },
        user,
      );
      if (!res.Success) return [];

      return res.Results.map((t) => {
        let participantSummary = '';
        if (t.ExternalParticipantsJSON) {
          try {
            const parsed = JSON.parse(t.ExternalParticipantsJSON) as unknown;
            if (Array.isArray(parsed)) {
              participantSummary = parsed
                .map((x) => (typeof x === 'string' ? x : typeof x === 'object' && x && 'name' in x ? String((x as { name?: unknown }).name ?? '') : ''))
                .filter(Boolean)
                .slice(0, 3)
                .join(', ');
            }
          } catch {
            // ignore malformed optional participants JSON
          }
        }
        return {
          ThreadID: t.ID,
          Subject: t.Subject || '(No subject)',
          Snippet: t.Snippet || '',
          LastMessageAtIso: t.LastMessageAt ? new Date(t.LastMessageAt).toISOString() : event.StartIso,
          ParticipantSummary: participantSummary || t.OwnerUser || 'Inbox thread',
          ChannelName: 'Inbox',
          UnreadCount: t.UnreadCount ?? 0,
        };
      });
    } catch {
      return [];
    }
  }

  private authorizedCalendarCacheKey(ownerUserId: string, accountId: string): string {
    return `${NormalizeUUID(ownerUserId)}::${NormalizeUUID(accountId)}`;
  }

  private recordAuthorizedCalendars(
    ownerUserId: string,
    accountId: string,
    sources: ReadonlyArray<CalendarSourceSummary>,
  ): void {
    const nowMs = Date.now();
    // Deterministically prune expired entries on write so stale accounts never accumulate indefinitely (M6).
    for (const [existingKey, existingEntry] of this.authorizedCalendarCache.entries()) {
      if (existingEntry.ExpiresAtMs <= nowMs) {
        this.authorizedCalendarCache.delete(existingKey);
        this.discoveryGenerationByAccount.delete(existingKey);
      }
    }
    const key = this.authorizedCalendarCacheKey(ownerUserId, accountId);
    const ids = new Set<string>();
    for (const src of sources) {
      if (src.CalendarID) ids.add(src.CalendarID);
    }
    this.authorizedCalendarCache.set(key, {
      ExpiresAtMs: nowMs + AUTHORIZED_CALENDAR_CACHE_TTL_MS,
      CalendarIDs: ids,
    });
  }

  private hasCachedAuthorizedCalendar(ownerUserId: string, accountId: string, calendarId: string): boolean {
    const key = this.authorizedCalendarCacheKey(ownerUserId, accountId);
    const entry = this.authorizedCalendarCache.get(key);
    if (!entry) return false;
    if (entry.ExpiresAtMs <= Date.now()) {
      this.authorizedCalendarCache.delete(key);
      this.discoveryGenerationByAccount.delete(key);
      return false;
    }
    return entry.CalendarIDs.has(calendarId);
  }

  /**
   * Authorizes a target `calendarId` on `handle` by verifying non-primary calendars exist in the
   * authenticated user's own `ListCalendars()` discovery before opting into delegated secondary
   * calendar targeting (`allowDelegatedSecondaryCalendar: true`). Uses the short-TTL discovery
   * cache when warm (populated by `ListEvents`/`ListSources`) to avoid an extra Graph HTTP
   * round-trip on every event save, falling back to live discovery on cache miss.
   */
  private async resolveAuthorizedCalendarCredentials(
    handle: ResolvedCalendarAccountHandle,
    calendarId: string,
    allowWriteback: boolean,
    discoveredSources?: CalendarSourceSummary[],
  ): Promise<{ Authorized: boolean; Credentials: ProviderCredentialsBase; ErrorMessage?: string }> {
    const cleanCalId = calendarId.trim() || 'primary';
    if (cleanCalId === 'primary') {
      return { Authorized: true, Credentials: handle.Credentials };
    }
    if (
      !discoveredSources &&
      handle.HealthStatus === 'Healthy' &&
      this.hasCachedAuthorizedCalendar(handle.Account.OwnerUserID, handle.Account.ID, cleanCalId)
    ) {
      return {
        Authorized: true,
        Credentials: {
          ...handle.Credentials,
          allowDelegatedSecondaryCalendar: true,
        } as ProviderCredentialsBase,
      };
    }
    const sources = discoveredSources ?? (await this.expandHandleToSources(handle, allowWriteback));
    const match = sources.find((s) => s.CalendarID === cleanCalId);
    if (!match) {
      return {
        Authorized: false,
        Credentials: handle.Credentials,
        ErrorMessage: 'Requested calendar was not found or is not accessible to the current user.',
      };
    }
    return {
      Authorized: true,
      Credentials: {
        ...handle.Credentials,
        allowDelegatedSecondaryCalendar: true,
      } as ProviderCredentialsBase,
    };
  }

  private normalizeAllDayUtcMidnight(iso: string, fallback: Date): Date {
    const civil = ExtractAllDayCivilDateKey(iso);
    if (!civil) return fallback;
    const d = new Date(`${civil}T00:00:00.000Z`);
    return Number.isNaN(d.getTime()) ? fallback : d;
  }

  private extractInvitePayloadFromMetadata(metadataJson: string | null | undefined): {
    StartIso: string;
    EndIso: string;
    IsAllDay: boolean;
    ExternalEventID: string | null;
    ICalUID: string | null;
    Title: string | null;
    MeetingMessageType: InboxMeetingMessageType;
    CanRespond: boolean;
    ResponseVerb: 'Accepted' | 'Tentative' | 'Declined' | null;
  } | null {
    if (!metadataJson) return null;
    try {
      const parsed = JSON.parse(metadataJson) as {
        meetingInvite?: Record<string, unknown>;
        MeetingInvite?: Record<string, unknown>;
      };
      const rawInv = parsed.meetingInvite ?? parsed.MeetingInvite;
      if (!rawInv || typeof rawInv !== 'object') return null;

      // H1: Prefer canonical NormalizeMeetingInvite() (StartISO/EndISO/EventID/UID from Outlook & ICS parsers)
      const normalized = NormalizeMeetingInvite(rawInv);
      if (normalized && normalized.StartISO && normalized.EndISO) {
        return {
          StartIso: normalized.StartISO,
          EndIso: normalized.EndISO,
          IsAllDay: Boolean(normalized.IsAllDay),
          ExternalEventID: normalized.EventID ?? null,
          ICalUID: normalized.UID ?? null,
          Title: normalized.Title && normalized.Title !== '(No Subject)' ? normalized.Title : null,
          MeetingMessageType: normalized.MeetingMessageType,
          CanRespond: normalized.CanRespond,
          ResponseVerb: normalized.ResponseVerb ?? null,
        };
      }

      // Backward-compatible fallback for legacy camelCase invite metadata
      const str = (key: string): string | null =>
        typeof rawInv[key] === 'string' && (rawInv[key] as string).trim() ? (rawInv[key] as string).trim() : null;
      const startIso = str('StartISO') ?? str('startIso') ?? str('StartIso');
      const endIso = str('EndISO') ?? str('endIso') ?? str('EndIso');
      if (!startIso || !endIso) return null;
      const rawMsgType = str('MeetingMessageType') ?? str('meetingMessageType');
      const meetingMessageType: InboxMeetingMessageType =
        rawMsgType === 'Response' || rawMsgType === 'Cancellation' || rawMsgType === 'Update'
          ? rawMsgType
          : 'Request';
      const rawCanRespond = rawInv['CanRespond'] ?? rawInv['canRespond'];
      const rawVerb = str('ResponseVerb') ?? str('responseVerb');
      const responseVerb =
        rawVerb === 'Accepted' || rawVerb === 'Tentative' || rawVerb === 'Declined' ? rawVerb : null;
      return {
        StartIso: startIso,
        EndIso: endIso,
        IsAllDay: rawInv['IsAllDay'] === true || rawInv['isAllDay'] === true,
        ExternalEventID: str('EventID') ?? str('eventId'),
        ICalUID: str('UID') ?? str('uid') ?? str('ICalUID') ?? str('icalUid'),
        Title: str('Title') ?? str('title'),
        MeetingMessageType: meetingMessageType,
        CanRespond: rawCanRespond === undefined ? true : Boolean(rawCanRespond),
        ResponseVerb: responseVerb,
      };
    } catch {
      return null;
    }
  }
}

let sharedCalendarService: InboxCalendarService | null = null;

/** Process-shared {@link InboxCalendarService} singleton used by registered Calendar Remote Operations. */
export function GetSharedInboxCalendarService(): InboxCalendarService {
  if (!sharedCalendarService) {
    sharedCalendarService = new InboxCalendarService();
  }
  return sharedCalendarService;
}
