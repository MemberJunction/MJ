/**
 * @fileoverview Remote-operation data service connecting Mobile User Calendars and
 * Unified Inbox Meeting Invite Conflict Checks to MJAPI's PR 2 Calendar Remote Operations
 * (`Calendar.ListSources`, `Calendar.ListEvents`, `Calendar.GetEventDossier`,
 * `Calendar.CreateEvent`, `Calendar.UpdateEvent`, `Calendar.CancelEvent`,
 * `Calendar.RespondToEvent`, `Inbox.CheckInviteConflicts`).
 *
 * Strictly uses `IMetadataProvider` / `IRemoteOperationProvider.RouteOperation` (zero direct
 * DB access, zero hardcoded sample fixtures in production, always passes caller IANA `TimeZone`).
 */

import {
    Metadata,
    type IMetadataProvider,
    type IRemoteOperationProvider,
    type RemoteOpResult,
    type UserInfo,
} from '@memberjunction/core';
import type {
    CalendarConflictCheckResult,
    CalendarEventDossierModel,
    CalendarEventDraftInput,
    CalendarEventModel,
    CalendarIncompleteSourceModel,
    CalendarRsvpAction,
    CalendarSourceSummary,
} from '@memberjunction/inbox-core/calendar';

/** Remote operation keys registered on MJAPI by `@memberjunction/inbox-server`. */
export const MOBILE_CALENDAR_REMOTE_OPS = {
    ListSources: 'Calendar.ListSources',
    ListEvents: 'Calendar.ListEvents',
    GetEventDossier: 'Calendar.GetEventDossier',
    CreateEvent: 'Calendar.CreateEvent',
    UpdateEvent: 'Calendar.UpdateEvent',
    CancelEvent: 'Calendar.CancelEvent',
    RespondToEvent: 'Calendar.RespondToEvent',
    CheckInviteConflicts: 'Inbox.CheckInviteConflicts',
} as const;

export interface MobileCalendarListSourcesResult {
    readonly Available: boolean;
    readonly Sources: readonly CalendarSourceSummary[];
    readonly AllowProviderWriteback: boolean;
    readonly Error: string | null;
}

export interface MobileCalendarListEventsResult {
    readonly Available: boolean;
    readonly Success: boolean;
    readonly Events: readonly CalendarEventModel[];
    readonly Sources: readonly CalendarSourceSummary[];
    readonly IncompleteSources: readonly CalendarIncompleteSourceModel[];
    readonly Error: string | null;
}

export interface MobileCalendarDossierResult {
    readonly Success: boolean;
    readonly Dossier: CalendarEventDossierModel | null;
    readonly Error: string | null;
}

export interface MobileCalendarMutationResult {
    readonly Success: boolean;
    readonly Event?: CalendarEventModel;
    readonly Error: string | null;
}

export interface MobileInviteConflictCheckResult {
    readonly Success: boolean;
    readonly Result: CalendarConflictCheckResult | null;
    readonly CheckedSourceCount: number;
    readonly Error: string | null;
}

interface RawListSourcesOutput {
    Success?: boolean;
    Sources?: CalendarSourceSummary[];
    AllowProviderWriteback?: boolean;
    ErrorMessage?: string;
}

interface RawListEventsOutput {
    Success?: boolean;
    Events?: CalendarEventModel[];
    Sources?: CalendarSourceSummary[];
    IncompleteSources?: CalendarIncompleteSourceModel[];
    ErrorMessage?: string;
}

interface RawDossierOutput {
    Success?: boolean;
    Dossier?: CalendarEventDossierModel;
    ErrorMessage?: string;
}

interface RawMutationOutput {
    Success?: boolean;
    Event?: CalendarEventModel;
    ErrorMessage?: string;
}

interface RawInviteConflictOutput {
    Success?: boolean;
    Result?: CalendarConflictCheckResult;
    CheckedSourceCount?: number;
    ErrorMessage?: string;
}

/** Resolves the device's IANA timezone name (e.g. `'America/Chicago'`), falling back to `'UTC'`. */
export function ResolveDeviceTimeZone(): string {
    try {
        return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    } catch {
        return 'UTC';
    }
}

function resolveOpProvider(provider?: IMetadataProvider): {
    op: IRemoteOperationProvider | null;
    user: UserInfo | undefined;
} {
    const md = provider ?? Metadata.Provider;
    if (!md || typeof md !== 'object') {
        return { op: null, user: undefined };
    }
    const candidate = md as Partial<IRemoteOperationProvider>;
    const op = typeof candidate.RouteOperation === 'function' ? (candidate as IRemoteOperationProvider) : null;
    return { op, user: md.CurrentUser };
}

function isUnknownOperation<T>(res: RemoteOpResult<T>): boolean {
    if (res.Success) return false;
    const code = (res.ResultCode ?? '').trim().toUpperCase();
    return (
        code === 'UNKNOWN_OPERATION' ||
        code === 'NOT_FOUND' ||
        code === 'OPERATION_NOT_FOUND' ||
        code === 'NOT_REGISTERED' ||
        code === 'NOT_SUPPORTED'
    );
}

/** Lists all user-owned calendar sources and governance writeback posture from MJAPI. */
export async function ListMobileCalendarSourcesFromMJ(
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
): Promise<MobileCalendarListSourcesResult> {
    const { op, user } = resolveOpProvider(provider);
    if (!op) {
        return { Available: false, Sources: [], AllowProviderWriteback: false, Error: null };
    }
    try {
        const res = await op.RouteOperation<{ Refresh?: boolean }, RawListSourcesOutput>(
            MOBILE_CALENDAR_REMOTE_OPS.ListSources,
            {},
            (contextUser ?? user) ? { user: contextUser ?? user } : {},
        );
        if (isUnknownOperation(res)) {
            return { Available: false, Sources: [], AllowProviderWriteback: false, Error: null };
        }
        if (!res.Success || res.Output?.Success === false) {
            return {
                Available: true,
                Sources: [],
                AllowProviderWriteback: false,
                Error: res.Output?.ErrorMessage ?? res.ErrorMessage ?? 'Unable to load calendar sources.',
            };
        }
        return {
            Available: true,
            Sources: res.Output?.Sources ?? [],
            AllowProviderWriteback: res.Output?.AllowProviderWriteback !== false,
            Error: null,
        };
    } catch (err) {
        return {
            Available: true,
            Sources: [],
            AllowProviderWriteback: false,
            Error: err instanceof Error ? err.message : 'Unable to load calendar sources.',
        };
    }
}

/** Loads user calendar events for `[windowStartIso, windowEndIso]` using caller IANA timezone. */
export async function ListMobileCalendarEventsFromMJ(
    windowStartIso: string,
    windowEndIso: string,
    sourceIDs?: readonly string[],
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
    timeZone: string = ResolveDeviceTimeZone(),
): Promise<MobileCalendarListEventsResult> {
    const { op, user } = resolveOpProvider(provider);
    if (!op) {
        return {
            Available: false,
            Success: false,
            Events: [],
            Sources: [],
            IncompleteSources: [],
            Error: null,
        };
    }
    try {
        const res = await op.RouteOperation<
            {
                WindowStartIso: string;
                WindowEndIso: string;
                SourceIDs?: string[];
                TimeZone: string;
            },
            RawListEventsOutput
        >(
            MOBILE_CALENDAR_REMOTE_OPS.ListEvents,
            {
                WindowStartIso: windowStartIso,
                WindowEndIso: windowEndIso,
                ...(sourceIDs && sourceIDs.length > 0 ? { SourceIDs: [...sourceIDs] } : {}),
                TimeZone: timeZone,
            },
            (contextUser ?? user) ? { user: contextUser ?? user } : {},
        );
        if (isUnknownOperation(res)) {
            return {
                Available: false,
                Success: false,
                Events: [],
                Sources: [],
                IncompleteSources: [],
                Error: null,
            };
        }
        if (!res.Success || res.Output?.Success === false) {
            return {
                Available: true,
                Success: false,
                Events: [],
                Sources: [],
                IncompleteSources: [],
                Error: res.Output?.ErrorMessage ?? res.ErrorMessage ?? 'Unable to load calendar events.',
            };
        }
        return {
            Available: true,
            Success: true,
            Events: res.Output?.Events ?? [],
            Sources: res.Output?.Sources ?? [],
            IncompleteSources: res.Output?.IncompleteSources ?? [],
            Error: null,
        };
    } catch (err) {
        return {
            Available: true,
            Success: false,
            Events: [],
            Sources: [],
            IncompleteSources: [],
            Error: err instanceof Error ? err.message : 'Unable to load calendar events.',
        };
    }
}

/** Loads the strictly read-only Meeting Prep Dossier for one calendar event. */
export async function LoadMobileCalendarEventDossierFromMJ(
    accountID: string,
    calendarID: string,
    externalEventID: string,
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
    timeZone: string = ResolveDeviceTimeZone(),
): Promise<MobileCalendarDossierResult> {
    const { op, user } = resolveOpProvider(provider);
    if (!op) {
        return { Success: false, Dossier: null, Error: 'Calendar service unavailable.' };
    }
    try {
        const res = await op.RouteOperation<
            { AccountID: string; CalendarID: string; ExternalEventID: string; TimeZone: string },
            RawDossierOutput
        >(
            MOBILE_CALENDAR_REMOTE_OPS.GetEventDossier,
            { AccountID: accountID, CalendarID: calendarID, ExternalEventID: externalEventID, TimeZone: timeZone },
            (contextUser ?? user) ? { user: contextUser ?? user } : {},
        );
        if (!res.Success || res.Output?.Success === false || !res.Output?.Dossier) {
            return {
                Success: false,
                Dossier: null,
                Error: res.Output?.ErrorMessage ?? res.ErrorMessage ?? 'Unable to load event details.',
            };
        }
        return { Success: true, Dossier: res.Output.Dossier, Error: null };
    } catch (err) {
        return {
            Success: false,
            Dossier: null,
            Error: err instanceof Error ? err.message : 'Unable to load event details.',
        };
    }
}

/** Creates a new event on a user-owned calendar via `Calendar.CreateEvent`. */
export async function CreateMobileCalendarEventInMJ(
    draft: CalendarEventDraftInput,
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
): Promise<MobileCalendarMutationResult> {
    const { op, user } = resolveOpProvider(provider);
    if (!op) return { Success: false, Error: 'Calendar service unavailable.' };
    try {
        const res = await op.RouteOperation<CalendarEventDraftInput, RawMutationOutput>(
            MOBILE_CALENDAR_REMOTE_OPS.CreateEvent,
            draft,
            (contextUser ?? user) ? { user: contextUser ?? user } : {},
        );
        if (!res.Success || res.Output?.Success === false) {
            return {
                Success: false,
                Error: res.Output?.ErrorMessage ?? res.ErrorMessage ?? 'Could not create calendar event.',
            };
        }
        return { Success: true, Event: res.Output?.Event, Error: null };
    } catch (err) {
        return {
            Success: false,
            Error: err instanceof Error ? err.message : 'Could not create calendar event.',
        };
    }
}

/** Updates an existing calendar event via `Calendar.UpdateEvent`. */
export async function UpdateMobileCalendarEventInMJ(
    draft: CalendarEventDraftInput,
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
): Promise<MobileCalendarMutationResult> {
    const { op, user } = resolveOpProvider(provider);
    if (!op) return { Success: false, Error: 'Calendar service unavailable.' };
    try {
        const res = await op.RouteOperation<CalendarEventDraftInput, RawMutationOutput>(
            MOBILE_CALENDAR_REMOTE_OPS.UpdateEvent,
            draft,
            (contextUser ?? user) ? { user: contextUser ?? user } : {},
        );
        if (!res.Success || res.Output?.Success === false) {
            return {
                Success: false,
                Error: res.Output?.ErrorMessage ?? res.ErrorMessage ?? 'Could not update calendar event.',
            };
        }
        return { Success: true, Event: res.Output?.Event, Error: null };
    } catch (err) {
        return {
            Success: false,
            Error: err instanceof Error ? err.message : 'Could not update calendar event.',
        };
    }
}

/** Cancels a calendar event via `Calendar.CancelEvent`. */
export async function CancelMobileCalendarEventInMJ(
    accountID: string,
    calendarID: string,
    externalEventID: string,
    comment?: string,
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
): Promise<MobileCalendarMutationResult> {
    const { op, user } = resolveOpProvider(provider);
    if (!op) return { Success: false, Error: 'Calendar service unavailable.' };
    try {
        const res = await op.RouteOperation<
            { AccountID: string; CalendarID: string; ExternalEventID: string; Comment?: string },
            RawMutationOutput
        >(
            MOBILE_CALENDAR_REMOTE_OPS.CancelEvent,
            { AccountID: accountID, CalendarID: calendarID, ExternalEventID: externalEventID, Comment: comment },
            (contextUser ?? user) ? { user: contextUser ?? user } : {},
        );
        if (!res.Success || res.Output?.Success === false) {
            return {
                Success: false,
                Error: res.Output?.ErrorMessage ?? res.ErrorMessage ?? 'Could not cancel calendar event.',
            };
        }
        return { Success: true, Error: null };
    } catch (err) {
        return {
            Success: false,
            Error: err instanceof Error ? err.message : 'Could not cancel calendar event.',
        };
    }
}

/** Submits RSVP (`Accept` | `TentativelyAccept` | `Decline`) for a calendar event. */
export async function RespondToMobileCalendarEventInMJ(
    accountID: string,
    calendarID: string,
    externalEventID: string,
    response: CalendarRsvpAction,
    comment?: string,
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
): Promise<MobileCalendarMutationResult> {
    const { op, user } = resolveOpProvider(provider);
    if (!op) return { Success: false, Error: 'Calendar service unavailable.' };
    try {
        const res = await op.RouteOperation<
            {
                AccountID: string;
                CalendarID: string;
                ExternalEventID: string;
                Response: CalendarRsvpAction;
                Comment?: string;
            },
            RawMutationOutput
        >(
            MOBILE_CALENDAR_REMOTE_OPS.RespondToEvent,
            {
                AccountID: accountID,
                CalendarID: calendarID,
                ExternalEventID: externalEventID,
                Response: response,
                Comment: comment,
            },
            (contextUser ?? user) ? { user: contextUser ?? user } : {},
        );
        if (!res.Success || res.Output?.Success === false) {
            return {
                Success: false,
                Error: res.Output?.ErrorMessage ?? res.ErrorMessage ?? 'Could not send RSVP response.',
            };
        }
        return { Success: true, Error: null };
    } catch (err) {
        return {
            Success: false,
            Error: err instanceof Error ? err.message : 'Could not send RSVP response.',
        };
    }
}

/** Checks live cross-calendar conflicts for an Inbox meeting invite message. */
export async function CheckMobileInviteConflictsInMJ(
    messageID: string,
    sourceIDs?: readonly string[],
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
    timeZone: string = ResolveDeviceTimeZone(),
): Promise<MobileInviteConflictCheckResult> {
    const { op, user } = resolveOpProvider(provider);
    if (!op) {
        return { Success: false, Result: null, CheckedSourceCount: 0, Error: null };
    }
    try {
        const res = await op.RouteOperation<
            { MessageID: string; SourceIDs?: string[]; TimeZone: string },
            RawInviteConflictOutput
        >(
            MOBILE_CALENDAR_REMOTE_OPS.CheckInviteConflicts,
            {
                MessageID: messageID,
                ...(sourceIDs && sourceIDs.length > 0 ? { SourceIDs: [...sourceIDs] } : {}),
                TimeZone: timeZone,
            },
            (contextUser ?? user) ? { user: contextUser ?? user } : {},
        );
        if (!res.Success || res.Output?.Success === false) {
            return {
                Success: false,
                Result: null,
                CheckedSourceCount: 0,
                Error: res.Output?.ErrorMessage ?? res.ErrorMessage ?? null,
            };
        }
        return {
            Success: true,
            Result: res.Output?.Result ?? null,
            CheckedSourceCount: res.Output?.CheckedSourceCount ?? 0,
            Error: null,
        };
    } catch (err) {
        return {
            Success: false,
            Result: null,
            CheckedSourceCount: 0,
            Error: err instanceof Error ? err.message : null,
        };
    }
}
