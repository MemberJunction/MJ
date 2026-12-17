/** Tests for the pure Visitors view-model: stream resolution, filters, KPIs, breakdowns. */
import { describe, expect, it } from 'vitest';
import { IndexByUUID, UUIDMap } from '@memberjunction/global';
import {
    BuildStreamRows,
    CHANNEL_ORDER,
    EVENT_TYPE_ORDER,
    MissingUserIDs,
    PageVisitorIDs,
    ParseEnrichmentProfile,
    SanitizeVisitorFilters,
    ToVisitorStreamRow,
    VisitorDisplayName,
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
const LOOKUPS: VisitorLookups = { Visitors: VISITORS, Pages: PAGES, Variants: [{ ID: VARIANT_B, VariantKey: 'B', Name: 'Save my seat' }], Users: [{ ID: USER, Name: 'Elena Vance' }] };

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

describe('narrow stream hydration helpers', () => {
    it('parses an EnrichmentProfile JSON string safely', () => {
        expect(ParseEnrichmentProfile('{"Provider":"Form","MatchedAt":"2027-02-02","FullName":"Marcus Hale"}')?.FullName).toBe('Marcus Hale');
        expect(ParseEnrichmentProfile(null)).toBeNull();
        expect(ParseEnrichmentProfile('  ')).toBeNull();
        expect(ParseEnrichmentProfile('{not json')).toBeNull();
        expect(ParseEnrichmentProfile('[1,2]')).toBeNull();
        expect(ParseEnrichmentProfile('"text"')).toBeNull();
    });

    it('converts a narrow simple row so VisitorDisplayName matches the entity path', () => {
        const raw = { ID: V2, VisitorKeyHash: 'abcdef0123456789', PrincipalEntity: null, PrincipalRecordID: null, IdentityConfidence: 'Self Asserted' as const, LastSeenAt: new Date(), EnrichmentProfile: '{"FullName":"Marcus Hale"}' };
        expect(VisitorDisplayName(ToVisitorStreamRow(raw), new UUIDMap())).toBe('Marcus Hale');
        const preParsed = ToVisitorStreamRow({ ...raw, EnrichmentProfile: '{bad', EnrichmentProfileObject: { Provider: 'X', MatchedAt: 'now', FullName: 'Pre Parsed' } });
        expect(VisitorDisplayName(preParsed, new UUIDMap())).toBe('Pre Parsed');
        expect(VisitorDisplayName(ToVisitorStreamRow({ ...raw, EnrichmentProfile: null }), new UUIDMap())).toBe('Visitor abcdef0123…');
        const linked = ToVisitorStreamRow({ ...raw, PrincipalEntity: 'MJ: Users', PrincipalRecordID: USER.toLowerCase() });
        expect(VisitorDisplayName(linked, IndexByUUID([{ ID: USER, Name: 'Elena Vance' }]))).toBe('Elena Vance');
    });

    it('dedupes page visitor IDs case-insensitively and skips anonymous events', () => {
        const ids = PageVisitorIDs([{ VisitorID: V1 }, { VisitorID: null }, { VisitorID: V1.toLowerCase() }, { VisitorID: V2 }]);
        expect(ids).toEqual([V1, V2]);
    });

    it('lists only linked users missing from the cache', () => {
        const cache = IndexByUUID([{ ID: USER, Name: 'Elena Vance' }]);
        const OTHER = 'CCCC0000-0000-4000-8000-000000000002';
        const visitors = [
            { PrincipalEntity: 'MJ: Users', PrincipalRecordID: USER.toLowerCase() },
            { PrincipalEntity: 'MJ: Users', PrincipalRecordID: OTHER },
            { PrincipalEntity: 'MJ: Users', PrincipalRecordID: OTHER.toLowerCase() },
            { PrincipalEntity: 'MJ: Contacts', PrincipalRecordID: 'X' },
            { PrincipalEntity: null, PrincipalRecordID: null },
        ];
        expect(MissingUserIDs(visitors, cache)).toEqual([OTHER]);
    });

    it('never throws on malformed enrichment JSON (wrong-typed FullName)', () => {
        const raw = { ID: V2, VisitorKeyHash: 'abcdef0123456789', PrincipalEntity: null, PrincipalRecordID: null, IdentityConfidence: 'Self Asserted' as const, LastSeenAt: new Date() };
        expect(ParseEnrichmentProfile('{"FullName":42,"Provider":"X"}')).toEqual({ FullName: undefined, Provider: 'X' });
        expect(VisitorDisplayName(ToVisitorStreamRow({ ...raw, EnrichmentProfile: '{"FullName":42}' }), new UUIDMap())).toBe('Visitor abcdef0123…');
        // A pre-parsed object straight from JSON may still carry a non-string.
        const preParsed = { ...ToVisitorStreamRow(raw), EnrichmentProfileObject: JSON.parse('{"FullName":{"first":"x"}}') };
        expect(VisitorDisplayName(preParsed, new UUIDMap())).toBe('Visitor abcdef0123…');
    });

    it('sanitizes restored / URL dropdown filters against the entity value lists', () => {
        expect(SanitizeVisitorFilters({ SearchText: 'q', EventType: 'Bogus', IdentityConfidence: 'Verified', Traffic: 'Human', Channel: 'Web' }))
            .toEqual({ SearchText: 'q', EventType: null, IdentityConfidence: 'Verified', Traffic: 'Human', Channel: 'Web' });
        expect(SanitizeVisitorFilters({ SearchText: '', EventType: 'Page View', IdentityConfidence: "x'", Traffic: null, Channel: 'Fax' }))
            .toEqual({ SearchText: '', EventType: 'Page View', IdentityConfidence: null, Traffic: null, Channel: null });
    });

    it('offers every event type and channel as filter options', () => {
        expect(EVENT_TYPE_ORDER).toHaveLength(14);
        expect(EVENT_TYPE_ORDER).toContain('Split Test Goal');
        expect(new Set(EVENT_TYPE_ORDER).size).toBe(EVENT_TYPE_ORDER.length);
        expect([...CHANNEL_ORDER].sort()).toEqual(['Ad', 'Agent', 'Email', 'Other', 'Product', 'SMS', 'Social', 'Video', 'Web']);
    });
});
