/**
 * @fileoverview Live MemberJunction Scheduling data service for MobileApp.
 *
 * Connects directly to:
 * 1. `Inbox.GetUnifiedAvailability` (`InboxGetUnifiedAvailabilityOperation` server remote op)
 *    via `IRemoteOperationProvider.RouteOperation` — returning real connected calendar
 *    availability accounts, busy blocks, and recommended open slots.
 * 2. `'MJ: Scheduling Event Types'` via `RunView` — returning the signed-in user's real
 *    published booking links (`/book/:profileSlug/:eventSlug`).
 *
 * Zero mock or demo fixtures: when a user has no connected calendars or booking links,
 * empty lists are returned cleanly so the UI displays honest real empty states.
 */

import {
    Metadata,
    RunView,
    type IMetadataProvider,
    type IRemoteOperationProvider,
    type IRunViewProvider,
    type RemoteOpResult,
    type UserInfo,
} from '@memberjunction/core';
import { EscapeSQLString } from '@memberjunction/global';
import { Env } from '@/config/env';
import { ResolveDeviceTimeZone } from '@/data/services/mobile-calendar';

/** Remote operation keys registered on MJAPI by `@memberjunction/inbox-server`. */
export const MOBILE_SCHEDULING_REMOTE_OPS = {
    GetUnifiedAvailability: 'Inbox.GetUnifiedAvailability',
} as const;

/** Canonical MemberJunction entity storing user-owned scheduling booking event types. */
export const MJ_SCHEDULING_EVENT_TYPES_ENTITY = 'MJ: Scheduling Event Types';

/** Supported quick-pick meeting durations (minutes) in Mobile Scheduling. */
export type MobileSchedulingDurationMinutes = 15 | 30 | 45 | 60;

/** Connected calendar account participating in unified availability. */
export interface MobileAvailabilityAccount {
    readonly ID: string;
    readonly ProviderKey: string;
    readonly AccountIdentifier: string;
    readonly CalendarID: string;
    readonly DisplayName: string;
    readonly IncludeInFreeBusy: boolean;
    readonly AvailabilityScope: string;
    readonly ConflictCheckOnly: boolean;
    readonly IsDefaultWriteTarget: boolean;
    readonly HealthStatus: string;
    readonly LastSyncedAtIso: string | null;
}

/** Busy time block returned by `InboxGetUnifiedAvailabilityOperation`. */
export interface MobileAvailabilityBusyBlock {
    readonly StartIso: string;
    readonly EndIso: string;
    readonly Status: string;
    readonly Scope: string;
}

/** Ranked open meeting slot returned by `InboxGetUnifiedAvailabilityOperation`. */
export interface MobileAvailabilitySlot {
    readonly StartIso: string;
    readonly EndIso: string;
    readonly DurationMinutes: number;
    readonly Score: number;
    readonly Label: string;
    readonly Note: string;
}

/** Normalized result of calling `Inbox.GetUnifiedAvailability`. */
export interface MobileUnifiedAvailabilityResult {
    readonly Available: boolean;
    readonly Success: boolean;
    readonly DateIso: string;
    readonly TimeZone: string;
    readonly Accounts: readonly MobileAvailabilityAccount[];
    readonly BusyBlocks: readonly MobileAvailabilityBusyBlock[];
    readonly RecommendedSlots: readonly MobileAvailabilitySlot[];
    readonly Error: string | null;
}

/** Normalized row from `'MJ: Scheduling Event Types'` with resolved booking URL. */
export interface MobileSchedulingEventTypeItem {
    readonly ID: string;
    readonly Name: string;
    readonly Description: string | null;
    readonly ProfileSlug: string;
    readonly EventSlug: string;
    readonly HostMode: 'OneOnOne' | 'Collective' | 'RoundRobin';
    readonly DefaultDurationMinutes: number;
    readonly LocationMode: string;
    readonly Status: string;
    readonly BookingPath: string;
    readonly BookingUrl: string;
}

/** Normalized result of querying `'MJ: Scheduling Event Types'`. */
export interface MobileSchedulingEventTypesResult {
    readonly Available: boolean;
    readonly Success: boolean;
    readonly EventTypes: readonly MobileSchedulingEventTypeItem[];
    readonly Error: string | null;
}

interface RawUnifiedAvailabilityInput {
    DateIso: string;
    TimeZone: string;
    Perspective: 'Owner' | 'Colleague';
    DurationMinutes: number;
}

interface RawUnifiedAvailabilityOutput {
    Success?: boolean;
    ErrorMessage?: string;
    DateIso?: string;
    TimeZone?: string;
    Accounts?: MobileAvailabilityAccount[];
    BusyBlocks?: MobileAvailabilityBusyBlock[];
    RecommendedSlots?: MobileAvailabilitySlot[];
}

interface RawSchedulingEventTypeRow {
    readonly ID: string;
    readonly Name?: string | null;
    readonly Description?: string | null;
    readonly ProfileSlug?: string | null;
    readonly EventSlug?: string | null;
    readonly HostMode?: string | null;
    readonly DefaultDurationMinutes?: number | null;
    readonly LocationMode?: string | null;
    readonly Status?: string | null;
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
    const op =
        typeof candidate.RouteOperation === 'function'
            ? (candidate as IRemoteOperationProvider)
            : null;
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

/** Derives the public booking origin from explicit override, `MjApiBaseUrl`, or `graphqlUrl` origin. */
export function ResolvePublicBookingBaseUrl(explicitBaseUrl?: string | null): string {
    const explicit = explicitBaseUrl?.trim();
    if (explicit) return explicit.replace(/\/+$/, '');
    const apiBase = Env.MjApiBaseUrl.trim();
    if (apiBase) return apiBase.replace(/\/+$/, '');
    const gql = Env.graphqlUrl.trim();
    if (gql) {
        try {
            return new URL(gql).origin;
        } catch {
            // Fall through to relative path when URL is malformed.
        }
    }
    return '';
}

/** Builds a clean public booking path & URL (`/book/:profileSlug/:eventSlug`). */
export function BuildBookingLinkUrl(
    profileSlug: string,
    eventSlug: string,
    baseUrl?: string | null,
): { readonly BookingPath: string; readonly BookingUrl: string } {
    const cleanProfile = encodeURIComponent(profileSlug.trim());
    const cleanEvent = encodeURIComponent(eventSlug.trim());
    const path = `/book/${cleanProfile}/${cleanEvent}`;
    const origin = ResolvePublicBookingBaseUrl(baseUrl);
    return {
        BookingPath: path,
        BookingUrl: origin ? `${origin}${path}` : path,
    };
}

function normalizeHostMode(raw: string | null | undefined): 'OneOnOne' | 'Collective' | 'RoundRobin' {
    if (raw === 'Collective' || raw === 'RoundRobin') return raw;
    return 'OneOnOne';
}

/**
 * Loads live unified availability (`Accounts`, `BusyBlocks`, `RecommendedSlots`) via
 * `Inbox.GetUnifiedAvailability` (`InboxGetUnifiedAvailabilityOperation`).
 */
export async function LoadMobileUnifiedAvailabilityFromMJ(
    params: {
        readonly DateIso: string;
        readonly DurationMinutes?: number;
        readonly Perspective?: 'Owner' | 'Colleague';
        readonly TimeZone?: string;
    },
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
): Promise<MobileUnifiedAvailabilityResult> {
    const tz = params.TimeZone?.trim() || ResolveDeviceTimeZone();
    const duration = params.DurationMinutes ?? 30;
    const perspective = params.Perspective ?? 'Owner';
    const { op, user } = resolveOpProvider(provider);
    if (!op) {
        return {
            Available: false,
            Success: false,
            DateIso: params.DateIso,
            TimeZone: tz,
            Accounts: [],
            BusyBlocks: [],
            RecommendedSlots: [],
            Error: null,
        };
    }

    try {
        const res = await op.RouteOperation<
            RawUnifiedAvailabilityInput,
            RawUnifiedAvailabilityOutput
        >(
            MOBILE_SCHEDULING_REMOTE_OPS.GetUnifiedAvailability,
            {
                DateIso: params.DateIso,
                TimeZone: tz,
                Perspective: perspective,
                DurationMinutes: duration,
            },
            (contextUser ?? user) ? { user: contextUser ?? user } : {},
        );
        if (isUnknownOperation(res)) {
            return {
                Available: false,
                Success: false,
                DateIso: params.DateIso,
                TimeZone: tz,
                Accounts: [],
                BusyBlocks: [],
                RecommendedSlots: [],
                Error: null,
            };
        }
        if (!res.Success || res.Output?.Success === false) {
            return {
                Available: true,
                Success: false,
                DateIso: params.DateIso,
                TimeZone: tz,
                Accounts: [],
                BusyBlocks: [],
                RecommendedSlots: [],
                Error:
                    res.Output?.ErrorMessage ??
                    res.ErrorMessage ??
                    'Unable to load unified availability.',
            };
        }
        return {
            Available: true,
            Success: true,
            DateIso: res.Output?.DateIso ?? params.DateIso,
            TimeZone: res.Output?.TimeZone ?? tz,
            Accounts: Array.isArray(res.Output?.Accounts) ? res.Output.Accounts : [],
            BusyBlocks: Array.isArray(res.Output?.BusyBlocks) ? res.Output.BusyBlocks : [],
            RecommendedSlots: Array.isArray(res.Output?.RecommendedSlots)
                ? res.Output.RecommendedSlots
                : [],
            Error: null,
        };
    } catch (err) {
        return {
            Available: true,
            Success: false,
            DateIso: params.DateIso,
            TimeZone: tz,
            Accounts: [],
            BusyBlocks: [],
            RecommendedSlots: [],
            Error: err instanceof Error ? err.message : 'Unable to load unified availability.',
        };
    }
}

/**
 * Loads the signed-in user's real published booking links from `'MJ: Scheduling Event Types'`.
 * Gracefully detects when the entity is not installed on the connected workspace.
 */
export async function LoadMobileSchedulingEventTypesFromMJ(
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
    publicBookingBaseUrl?: string | null,
): Promise<MobileSchedulingEventTypesResult> {
    const md = provider ?? Metadata.Provider;
    const user = contextUser ?? md?.CurrentUser;
    if (!md || !user?.ID) {
        return { Available: false, Success: true, EventTypes: [], Error: null };
    }
    const entityInfo =
        typeof md.EntityByName === 'function'
            ? md.EntityByName(MJ_SCHEDULING_EVENT_TYPES_ENTITY)
            : null;
    if (!entityInfo) {
        return { Available: false, Success: true, EventTypes: [], Error: null };
    }

    const rvProvider = md as Partial<IRunViewProvider>;
    if (typeof rvProvider.RunView !== 'function') {
        return { Available: false, Success: true, EventTypes: [], Error: null };
    }

    try {
        const rv = new RunView(rvProvider as IRunViewProvider);
        const res = await rv.RunView<RawSchedulingEventTypeRow>(
            {
                EntityName: MJ_SCHEDULING_EVENT_TYPES_ENTITY,
                ExtraFilter: `OwnerUserID='${EscapeSQLString(user.ID)}' AND Status='Published'`,
                OrderBy: 'Name ASC',
                Fields: [
                    'ID',
                    'Name',
                    'Description',
                    'ProfileSlug',
                    'EventSlug',
                    'HostMode',
                    'DefaultDurationMinutes',
                    'LocationMode',
                    'Status',
                ],
                ResultType: 'simple',
            },
            user,
        );
        if (!res.Success) {
            return {
                Available: true,
                Success: false,
                EventTypes: [],
                Error: res.ErrorMessage || 'Unable to load scheduling booking links.',
            };
        }
        const items: MobileSchedulingEventTypeItem[] = [];
        for (const row of res.Results ?? []) {
            const profileSlug = (row.ProfileSlug ?? '').trim();
            const eventSlug = (row.EventSlug ?? '').trim();
            if (!profileSlug || !eventSlug) continue;
            const link = BuildBookingLinkUrl(profileSlug, eventSlug, publicBookingBaseUrl);
            items.push({
                ID: row.ID,
                Name: (row.Name ?? '').trim() || eventSlug,
                Description: row.Description?.trim() || null,
                ProfileSlug: profileSlug,
                EventSlug: eventSlug,
                HostMode: normalizeHostMode(row.HostMode),
                DefaultDurationMinutes:
                    typeof row.DefaultDurationMinutes === 'number' &&
                    Number.isFinite(row.DefaultDurationMinutes) &&
                    row.DefaultDurationMinutes > 0
                        ? row.DefaultDurationMinutes
                        : 30,
                LocationMode: (row.LocationMode ?? 'AutoConference').trim(),
                Status: (row.Status ?? 'Published').trim(),
                BookingPath: link.BookingPath,
                BookingUrl: link.BookingUrl,
            });
        }
        return {
            Available: true,
            Success: true,
            EventTypes: items,
            Error: null,
        };
    } catch (err) {
        return {
            Available: true,
            Success: false,
            EventTypes: [],
            Error: err instanceof Error ? err.message : 'Unable to load scheduling booking links.',
        };
    }
}
