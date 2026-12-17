/**
 * @fileoverview Pure, Angular-free view-model for the Web Studio "Visitors" surface (L0): resolves
 * `MJ: Engagement Events` into a human-readable stream (visitor names, page paths, variant keys),
 * applies the search + filter state, and computes the KPI and consent breakdowns.
 */
import type { MJEngagementEventEntity, MJPageEntity, MJSplitTestVariantEntity, MJUserEntity, MJVisitorEntity } from '@memberjunction/core-entities';
import { IndexByUUID, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';

export type VisitorRow = Pick<
    MJVisitorEntity,
    | 'ID' | 'VisitorKeyHash' | 'PrincipalEntity' | 'PrincipalRecordID' | 'IdentityConfidence' | 'ResolutionSource' | 'ResolvedAt' | 'TrackingConsentState'
    | 'FirstSeenAt' | 'LastSeenAt' | 'IsErased' | 'EnrichmentProfileObject' | 'FirstTouchAttributionObject' | 'LastTouchAttributionObject'
>;
export type StreamEventRow = Pick<
    MJEngagementEventEntity,
    'ID' | 'VisitorID' | 'EventType' | 'Channel' | 'SourceEntity' | 'SourceRecordID' | 'SplitTestVariantID' | 'IsMachineEvent' | 'OccurredAt' | 'PageURL' | 'UTMSource' | 'UTMCampaign'
>;
export type PageLookupRow = Pick<MJPageEntity, 'ID' | 'Name' | 'Slug' | 'ParentPageID'>;
export type VariantLookupRow = Pick<MJSplitTestVariantEntity, 'ID' | 'VariantKey' | 'Name'>;
export type UserLookupRow = Pick<MJUserEntity, 'ID' | 'Name' | 'Email'>;

/** Identity shown in the stream (a visitor's confidence, or Anonymous when the event has no visitor). */
export type StreamIdentity = MJVisitorEntity['IdentityConfidence'];
/** Traffic classifier. */
export type TrafficClass = 'Human' | 'Machine';

/** One resolved stream row. */
export interface StreamRow {
    EventID: string;
    OccurredAt: Date;
    VisitorID: string | null;
    VisitorName: string;
    Identity: StreamIdentity;
    EventType: MJEngagementEventEntity['EventType'];
    Channel: MJEngagementEventEntity['Channel'];
    PagePath: string | null;
    VariantKey: string | null;
    Traffic: TrafficClass;
}

/** Search + filter state (`null` / empty = no filter). */
export interface VisitorStreamFilters {
    SearchText: string;
    EventType: string | null;
    IdentityConfidence: string | null;
    Traffic: TrafficClass | null;
    Channel: string | null;
}

/** Header KPI cards. */
export interface VisitorKpis {
    VisitorCount: number;
    IdentifiedCount: number;
    VerifiedCount: number;
    SelfAssertedCount: number;
    EnrichmentInferredCount: number;
    EventCount: number;
    MachineEventCount: number;
    /** Machine events as a share of all events (0–1). */
    MachineEventShare: number;
}

/** A labelled count used by the inspector breakdowns. */
export interface BreakdownItem {
    Label: string;
    Count: number;
}

/** Lookups the resolver needs. */
export interface VisitorLookups {
    Visitors: readonly VisitorRow[];
    Pages: readonly PageLookupRow[];
    Variants: readonly VariantLookupRow[];
    Users: readonly UserLookupRow[];
}

/** Every identity value, ordered strongest first (derived from the entity's value list). */
export const IDENTITY_ORDER: ReadonlyArray<MJVisitorEntity['IdentityConfidence']> = ['Verified', 'Self Asserted', 'Enrichment Inferred', 'Anonymous'];
/** Every consent value. */
export const CONSENT_ORDER: ReadonlyArray<MJVisitorEntity['TrackingConsentState']> = ['Granted', 'Unknown', 'Denied'];
/** Visible characters of a hashed visitor key when no name is known. */
const HASH_PREVIEW_LENGTH = 10; // short enough to scan, long enough to tell visitors apart

/** Empty filter state. */
export function EmptyVisitorFilters(): VisitorStreamFilters {
    return { SearchText: '', EventType: null, IdentityConfidence: null, Traffic: null, Channel: null };
}

/** Display name: the linked `MJ: Users` name → enrichment FullName → a short hashed key. */
export function VisitorDisplayName(visitor: VisitorRow, usersByID: UUIDMap<UserLookupRow>): string {
    if (visitor.PrincipalEntity === 'MJ: Users' && visitor.PrincipalRecordID) {
        const user = usersByID.Get(visitor.PrincipalRecordID);
        if (user?.Name) return user.Name;
    }
    const enriched = visitor.EnrichmentProfileObject?.FullName?.trim();
    if (enriched) return enriched;
    return `Visitor ${visitor.VisitorKeyHash.slice(0, HASH_PREVIEW_LENGTH)}…`;
}

/** Full `/parent/child` path of a page (guards against parent cycles). */
export function PagePath(page: PageLookupRow, pagesByID: UUIDMap<PageLookupRow>): string {
    const segments: string[] = [];
    const seen = new UUIDSet();
    let current: PageLookupRow | undefined = page;
    while (current && !seen.Has(current.ID)) {
        seen.Add(current.ID);
        segments.unshift(current.Slug);
        current = current.ParentPageID ? pagesByID.Get(current.ParentPageID) : undefined;
    }
    return `/${segments.join('/')}`;
}

/** Page path of an event: its `MJ: Pages` source record, else the path of its PageURL. */
function eventPagePath(event: StreamEventRow, pagesByID: UUIDMap<PageLookupRow>): string | null {
    if (event.SourceEntity === 'MJ: Pages' && event.SourceRecordID) {
        const page = pagesByID.Get(event.SourceRecordID);
        if (page) return PagePath(page, pagesByID);
    }
    if (!event.PageURL) return null;
    try {
        return new URL(event.PageURL, 'https://placeholder.invalid').pathname;
    } catch {
        return null;
    }
}

/** Resolves raw events into stream rows (input order preserved — the load is newest first). */
export function BuildStreamRows(events: readonly StreamEventRow[], lookups: VisitorLookups): StreamRow[] {
    const visitors = IndexByUUID(lookups.Visitors);
    const pages = IndexByUUID(lookups.Pages);
    const variants = IndexByUUID(lookups.Variants);
    const users = IndexByUUID(lookups.Users);
    return events.map((e) => {
        const visitor = e.VisitorID ? visitors.Get(e.VisitorID) : undefined;
        return {
            EventID: e.ID,
            OccurredAt: new Date(e.OccurredAt),
            VisitorID: e.VisitorID,
            VisitorName: visitor ? VisitorDisplayName(visitor, users) : 'Unknown visitor',
            Identity: visitor?.IdentityConfidence ?? 'Anonymous',
            EventType: e.EventType,
            Channel: e.Channel,
            PagePath: eventPagePath(e, pages),
            VariantKey: e.SplitTestVariantID ? (variants.Get(e.SplitTestVariantID)?.VariantKey ?? null) : null,
            Traffic: e.IsMachineEvent ? 'Machine' : 'Human',
        };
    });
}

/** Applies search + filters to stream rows. */
export function FilterStreamRows(rows: readonly StreamRow[], filters: VisitorStreamFilters): StreamRow[] {
    const needle = filters.SearchText.trim().toLowerCase();
    return rows.filter((r) => {
        if (filters.EventType && r.EventType !== filters.EventType) return false;
        if (filters.IdentityConfidence && r.Identity !== filters.IdentityConfidence) return false;
        if (filters.Traffic && r.Traffic !== filters.Traffic) return false;
        if (filters.Channel && r.Channel !== filters.Channel) return false;
        if (!needle) return true;
        return [r.VisitorName, r.EventType, r.Channel, r.PagePath ?? '', r.VariantKey ?? '', r.Identity].some((v) => v.toLowerCase().includes(needle));
    });
}

/** Number of active (non-empty) filters, excluding the search box. */
export function CountActiveFilters(filters: VisitorStreamFilters): number {
    return [filters.EventType, filters.IdentityConfidence, filters.Traffic, filters.Channel].filter((v) => !!v).length;
}

/** KPI cards across all loaded visitors + events. */
export function ComputeVisitorKpis(visitors: readonly VisitorRow[], events: readonly StreamEventRow[]): VisitorKpis {
    const count = (c: MJVisitorEntity['IdentityConfidence']): number => visitors.filter((v) => v.IdentityConfidence === c).length;
    const machine = events.filter((e) => e.IsMachineEvent).length;
    const verified = count('Verified');
    const selfAsserted = count('Self Asserted');
    const inferred = count('Enrichment Inferred');
    return {
        VisitorCount: visitors.length,
        IdentifiedCount: verified + selfAsserted + inferred,
        VerifiedCount: verified,
        SelfAssertedCount: selfAsserted,
        EnrichmentInferredCount: inferred,
        EventCount: events.length,
        MachineEventCount: machine,
        MachineEventShare: events.length > 0 ? machine / events.length : 0,
    };
}

/** Visitor counts per `IdentityConfidence` (strongest first, zero rows kept for a stable layout). */
export function IdentityBreakdown(visitors: readonly VisitorRow[]): BreakdownItem[] {
    return IDENTITY_ORDER.map((label) => ({ Label: label, Count: visitors.filter((v) => v.IdentityConfidence === label).length }));
}

/** Visitor counts per `TrackingConsentState`. */
export function ConsentBreakdown(visitors: readonly VisitorRow[]): BreakdownItem[] {
    return CONSENT_ORDER.map((label) => ({ Label: label, Count: visitors.filter((v) => v.TrackingConsentState === label).length }));
}

/** Distinct values of a stream column, sorted, for filter dropdown options. */
export function DistinctValues(rows: readonly StreamRow[], pick: (r: StreamRow) => string): string[] {
    return [...new Set(rows.map(pick))].sort((a, b) => a.localeCompare(b));
}

/** The visitor to inspect by default: the newest human event's visitor, else the most recently seen. */
export function DefaultInspectedVisitorID(rows: readonly StreamRow[], visitors: readonly VisitorRow[]): string | null {
    const fromStream = rows.find((r) => r.Traffic === 'Human' && !!r.VisitorID)?.VisitorID ?? null;
    if (fromStream) return fromStream;
    const newest = [...visitors].sort((a, b) => new Date(b.LastSeenAt).getTime() - new Date(a.LastSeenAt).getTime())[0];
    return newest?.ID ?? null;
}

/** Finds a visitor row by ID. */
export function FindVisitor(visitors: readonly VisitorRow[], id: string | null): VisitorRow | null {
    return id ? (visitors.find((v) => UUIDsEqual(v.ID, id)) ?? null) : null;
}
