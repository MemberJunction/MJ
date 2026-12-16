/** Tests for the pure Visitors view-model: stream resolution, filters, KPIs, breakdowns. */
import { describe, expect, it } from 'vitest';
import {
    BuildStreamRows,
    ComputeVisitorKpis,
    ConsentBreakdown,
    CountActiveFilters,
    DefaultInspectedVisitorID,
    EmptyVisitorFilters,
    FilterStreamRows,
    IdentityBreakdown,
    PageLookupRow,
    StreamEventRow,
    VisitorLookups,
    VisitorRow,
} from '../visitors-view-model';

const USER = 'CCCC0000-0000-4000-8000-000000000001';
const V1 = 'CCCC0000-0000-4000-8000-0000000000A1';
const V2 = 'CCCC0000-0000-4000-8000-0000000000A2';
const V3 = 'CCCC0000-0000-4000-8000-0000000000A3';
const LANDING = 'CCCC0000-0000-4000-8000-0000000000B1';
const SPEAK = 'CCCC0000-0000-4000-8000-0000000000B2';
const VARIANT_B = 'CCCC0000-0000-4000-8000-0000000000C2';

function visitor(id: string, extra: Partial<VisitorRow>): VisitorRow {
    return {
        ID: id, VisitorKeyHash: `hash${id.slice(-4)}abcdef0123456789`, PrincipalEntity: null, PrincipalRecordID: null, IdentityConfidence: 'Anonymous', ResolutionSource: null, ResolvedAt: null,
        TrackingConsentState: 'Granted', FirstSeenAt: new Date('2027-02-01T00:00:00Z'), LastSeenAt: new Date('2027-02-10T00:00:00Z'), IsErased: false,
        EnrichmentProfileObject: null, FirstTouchAttributionObject: null, LastTouchAttributionObject: null, ...extra,
    };
}

const VISITORS: VisitorRow[] = [
    visitor(V1, { PrincipalEntity: 'MJ: Users', PrincipalRecordID: USER.toLowerCase(), IdentityConfidence: 'Verified' }),
    visitor(V2, { IdentityConfidence: 'Self Asserted', EnrichmentProfileObject: { Provider: 'Form', MatchedAt: '2027-02-02', FullName: 'Marcus Hale' }, TrackingConsentState: 'Unknown' }),
    visitor(V3, {}),
];
const PAGES: PageLookupRow[] = [
    { ID: LANDING, Name: 'Summit 2027 Landing', Slug: 'summit-2027', ParentPageID: null },
    { ID: SPEAK, Name: 'Call for Speakers', Slug: 'speak', ParentPageID: LANDING },
];
const LOOKUPS: VisitorLookups = { Visitors: VISITORS, Pages: PAGES, Variants: [{ ID: VARIANT_B, VariantKey: 'B', Name: 'Save my seat' }], Users: [{ ID: USER, Name: 'Elena Vance', Email: 'elena.vance@northstar-demo.example' }] };

function event(id: string, extra: Partial<StreamEventRow>): StreamEventRow {
    return { ID: id, VisitorID: null, EventType: 'Page View', Channel: 'Web', SourceEntity: null, SourceRecordID: null, SplitTestVariantID: null, IsMachineEvent: false, OccurredAt: new Date('2027-02-10T10:00:00Z'), PageURL: null, UTMSource: null, UTMCampaign: null, ...extra };
}

const EVENTS: StreamEventRow[] = [
    event('e1', { VisitorID: V1, EventType: 'Form Submit', SourceEntity: 'MJ: Pages', SourceRecordID: SPEAK, SplitTestVariantID: VARIANT_B }),
    event('e2', { VisitorID: V2, PageURL: 'https://summit.northstar-demo.example/agenda-2027?utm_source=x' }),
    event('e3', { VisitorID: V3, IsMachineEvent: true }),
    event('e4', { VisitorID: null, Channel: 'Email' }),
];

describe('BuildStreamRows', () => {
    it('resolves visitor names, nested page paths, variant keys and the classifier', () => {
        const rows = BuildStreamRows(EVENTS, LOOKUPS);
        expect(rows[0]).toMatchObject({ VisitorName: 'Elena Vance', Identity: 'Verified', PagePath: '/summit-2027/speak', VariantKey: 'B', Traffic: 'Human' });
        expect(rows[1]).toMatchObject({ VisitorName: 'Marcus Hale', PagePath: '/agenda-2027' });
        expect(rows[2].VisitorName.startsWith('Visitor hash')).toBe(true);
        expect(rows[2].Traffic).toBe('Machine');
        expect(rows[3]).toMatchObject({ VisitorName: 'Unknown visitor', Identity: 'Anonymous', PagePath: null });
    });
});

describe('FilterStreamRows', () => {
    const rows = BuildStreamRows(EVENTS, LOOKUPS);
    it('applies search and each filter', () => {
        expect(FilterStreamRows(rows, { ...EmptyVisitorFilters(), SearchText: 'speak' }).map((r) => r.EventID)).toEqual(['e1']);
        expect(FilterStreamRows(rows, { ...EmptyVisitorFilters(), Traffic: 'Machine' }).map((r) => r.EventID)).toEqual(['e3']);
        expect(FilterStreamRows(rows, { ...EmptyVisitorFilters(), IdentityConfidence: 'Self Asserted' }).map((r) => r.EventID)).toEqual(['e2']);
        expect(FilterStreamRows(rows, { ...EmptyVisitorFilters(), Channel: 'Email' }).map((r) => r.EventID)).toEqual(['e4']);
        expect(FilterStreamRows(rows, { ...EmptyVisitorFilters(), EventType: 'Form Submit' })).toHaveLength(1);
        expect(FilterStreamRows(rows, EmptyVisitorFilters())).toHaveLength(4);
    });
    it('counts active filters (search excluded)', () => {
        expect(CountActiveFilters({ ...EmptyVisitorFilters(), SearchText: 'x', Traffic: 'Human', Channel: 'Web' })).toBe(2);
    });
});

describe('KPIs and breakdowns', () => {
    it('computes identified + machine share', () => {
        const k = ComputeVisitorKpis(VISITORS, EVENTS);
        expect(k).toMatchObject({ VisitorCount: 3, IdentifiedCount: 2, VerifiedCount: 1, SelfAssertedCount: 1, EventCount: 4, MachineEventCount: 1 });
        expect(k.MachineEventShare).toBeCloseTo(0.25, 6);
    });
    it('breaks visitors down by identity and consent in a stable order', () => {
        expect(IdentityBreakdown(VISITORS).map((b) => `${b.Label}:${b.Count}`)).toEqual(['Verified:1', 'Self Asserted:1', 'Enrichment Inferred:0', 'Anonymous:1']);
        expect(ConsentBreakdown(VISITORS).map((b) => `${b.Label}:${b.Count}`)).toEqual(['Granted:2', 'Unknown:1', 'Denied:0']);
    });
    it('defaults the inspector to the newest human event visitor', () => {
        expect(DefaultInspectedVisitorID(BuildStreamRows(EVENTS, LOOKUPS), VISITORS)).toBe(V1);
        expect(DefaultInspectedVisitorID([], VISITORS)).toBe(V1);
    });
});
