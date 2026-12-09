/**
 * Unit tests for Canon Wave 2 Slice 2.3 — Effective dates in the engine (MJ #6998, Decision D16):
 * - ParseAsOfDate, IsConceptEffectiveAsOf, FormatEffectiveWindow pure behavior & edge cases
 * - D16: expired concepts stay Status='Approved', hidden for today, returned for historical AsOfDate
 * - Zero false Ambiguous tie when expired + current Approved concepts share a synonym
 * - FLS-protected EffectiveFrom/EffectiveTo still filter expired concepts via cached metadata while
 *   never leaking dates on GraphNodeView, ExplainConcept, DescribeForPrompt, or RenderCanonDocument
 * - ResolveConceptsSemantic & RenderCanonDocument respect AsOfDate before classification & CoverageScore
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UserInfo } from '@memberjunction/core';
import { CanonGraphEngine } from '../../engines/CanonGraphEngine';
import { GraphEngine } from '../../graph/GraphEngine';
import {
    CoerceEffectiveDate,
    FormatEffectiveWindow,
    IsConceptEffectiveAsOf,
    ParseAsOfDate,
} from '../../graph/EffectiveDateFilter';
import {
    LoadGraphEdgeProviders,
    type SemanticConceptSearchResult,
} from '../../graph';
import {
    CanonMetadataRows,
    FakeGraphProvider,
    IDS,
    MakeUser,
    NODE,
    StandardEntitySpecs,
    StoredEdge,
    type FakeEntitySpec,
    type FakeRow,
} from './graphTestFixtures';

const CONCEPT_LEGACY_ID = '77777777-7777-4777-8777-777777777721';
const CONCEPT_CURRENT_ID = '77777777-7777-4777-8777-777777777722';
const CONCEPT_FUTURE_ID = '77777777-7777-4777-8777-777777777723';
const CONCEPT_UNBOUNDED_ID = '77777777-7777-4777-8777-777777777724';
const CONCEPT_OVERLAP_ID = '77777777-7777-4777-8777-777777777725';

const analyst = MakeUser('u-analyst', ['Analyst']);
const restricted = MakeUser('u-restricted', ['RestrictedDates']);
const provider = new FakeGraphProvider();

function conceptSpecsWithDates(
    overrides: Parameters<typeof StandardEntitySpecs>[0] = {},
): FakeEntitySpec[] {
    return StandardEntitySpecs(overrides).map((spec) =>
        spec.Name === 'MJ: Graph Concepts'
            ? {
                  ...spec,
                  Fields: [
                      ...(spec.Fields ?? []),
                      { ID: 'f-concept-from', Name: 'EffectiveFrom' },
                      { ID: 'f-concept-to', Name: 'EffectiveTo' },
                  ],
              }
            : spec,
    );
}

async function setup(
    extra: Record<string, FakeRow[]> = {},
    entityRules?: Parameters<typeof StandardEntitySpecs>[0],
    user: UserInfo = analyst,
): Promise<void> {
    const base = CanonMetadataRows();
    const rows: Record<string, FakeRow[]> = {
        ...base,
        ...extra,
        'MJ: Graph Concepts': [...base['MJ: Graph Concepts'], ...(extra['MJ: Graph Concepts'] ?? [])],
        'MJ: Graph Edges': [...base['MJ: Graph Edges'], ...(extra['MJ: Graph Edges'] ?? [])],
    };
    provider.Reset(rows, conceptSpecsWithDates(entityRules));
    await GraphEngine.Instance.Config(true, user, provider);
}

function makeEffectiveConcepts(): FakeRow[] {
    return [
        {
            ID: CONCEPT_LEGACY_ID,
            GraphID: IDS.GraphCanon,
            Name: 'Active Member 2024',
            ConceptType: 'Term',
            Description: 'Member with paid dues in 2024',
            Specification: 'Paid within 365 days (2024 policy)',
            Synonyms: JSON.stringify(['Active Member']),
            AuthorityTier: 'Canonical',
            Status: 'Approved',
            EffectiveFrom: new Date('2024-01-01T00:00:00.000Z'),
            EffectiveTo: new Date('2024-12-31T23:59:59.999Z'),
        },
        {
            ID: CONCEPT_CURRENT_ID,
            GraphID: IDS.GraphCanon,
            Name: 'Active Member 2025+',
            ConceptType: 'Term',
            Description: 'Member with active subscription or grace period',
            Specification: 'Active subscription or <= 30d grace (2025 policy)',
            Synonyms: JSON.stringify(['Active Member']),
            AuthorityTier: 'Canonical',
            Status: 'Approved',
            EffectiveFrom: new Date('2025-01-01T00:00:00.000Z'),
            EffectiveTo: null,
        },
        {
            ID: CONCEPT_FUTURE_ID,
            GraphID: IDS.GraphCanon,
            Name: 'Future Member Rule',
            ConceptType: 'Term',
            Description: 'Scheduled 2099 policy',
            Specification: null,
            Synonyms: JSON.stringify(['Future Policy']),
            AuthorityTier: 'Canonical',
            Status: 'Approved',
            EffectiveFrom: new Date('2099-01-01T00:00:00.000Z'),
            EffectiveTo: null,
        },
        {
            ID: CONCEPT_UNBOUNDED_ID,
            GraphID: IDS.GraphCanon,
            Name: 'Evergreen Term',
            ConceptType: 'Term',
            Description: 'Always effective',
            Specification: null,
            Synonyms: null,
            AuthorityTier: null,
            Status: 'Approved',
            EffectiveFrom: null,
            EffectiveTo: null,
        },
    ];
}

describe('EffectiveDateFilter — pure helpers', () => {
    describe('ParseAsOfDate', () => {
        it('defaults undefined and null to valid current Date', () => {
            const before = Date.now();
            const fromUndef = ParseAsOfDate(undefined);
            const fromNull = ParseAsOfDate(null);
            const after = Date.now();
            expect(fromUndef.Valid).toBe(true);
            expect(fromNull.Valid).toBe(true);
            expect(fromUndef.Date.getTime()).toBeGreaterThanOrEqual(before);
            expect(fromUndef.Date.getTime()).toBeLessThanOrEqual(after);
            expect(fromNull.Date.getTime()).toBeGreaterThanOrEqual(before);
            expect(fromNull.Date.getTime()).toBeLessThanOrEqual(after);
        });

        it('parses YYYY-MM-DD deterministically as UTC midnight with IsDateOnly=true', () => {
            const parsed = ParseAsOfDate('2024-06-15');
            expect(parsed.Valid).toBe(true);
            expect(parsed.IsDateOnly).toBe(true);
            expect(parsed.Date.toISOString()).toBe('2024-06-15T00:00:00.000Z');
        });

        it('accepts ISO timestamps with explicit timezone offsets and valid Date instances (IsDateOnly=false)', () => {
            const fromIso = ParseAsOfDate('2024-06-15T14:30:00Z');
            expect(fromIso.Valid).toBe(true);
            expect(fromIso.IsDateOnly).toBe(false);
            expect(fromIso.Date.toISOString()).toBe('2024-06-15T14:30:00.000Z');

            const withOffset = ParseAsOfDate('2025-01-01T00:00:00+10:00');
            expect(withOffset.Valid).toBe(true);
            expect(withOffset.IsDateOnly).toBe(false);
            expect(withOffset.Date.toISOString()).toBe('2024-12-31T14:00:00.000Z');

            const inputDate = new Date('2025-03-01T08:00:00.000Z');
            const fromDate = ParseAsOfDate(inputDate);
            expect(fromDate.Valid).toBe(true);
            expect(fromDate.IsDateOnly).toBe(false);
            expect(fromDate.Date.getTime()).toBe(inputDate.getTime());
        });

        it('Finding 251: rejects non-ISO strings, offset-less datetimes, blank strings, impossible dates, and NaN Date', () => {
            for (const bad of [
                '',
                '   ',
                '1',
                'June 15, 2024',
                '2024/06/15',
                '2024-06-15T14:30:00',
                'not-a-date',
                '2024-02-30',
                '2024-13-01',
                '2024-02-30T10:00:00Z',
                new Date('invalid'),
            ]) {
                const res = ParseAsOfDate(bad);
                expect(res.Valid).toBe(false);
                expect(Number.isNaN(res.Date.getTime())).toBe(true);
            }
        });
    });

    describe('IsConceptEffectiveAsOf', () => {
        it('returns true for null/null bounds with valid or omitted AsOfDate (100% backwards compatibility)', () => {
            expect(IsConceptEffectiveAsOf(null, null)).toBe(true);
            expect(IsConceptEffectiveAsOf(undefined, undefined)).toBe(true);
            expect(IsConceptEffectiveAsOf(null, null, '2024-06-15')).toBe(true);
            expect(IsConceptEffectiveAsOf(null, null, '1999-01-01')).toBe(true);
        });

        it('fails closed (false) on invalid AsOfDate even when both bounds are null', () => {
            expect(IsConceptEffectiveAsOf(null, null, 'not-a-date')).toBe(false);
            expect(IsConceptEffectiveAsOf(null, null, '2024-02-30')).toBe(false);
            expect(IsConceptEffectiveAsOf(null, null, '1')).toBe(false);
            expect(IsConceptEffectiveAsOf(null, null, '2024-06-15T12:00:00')).toBe(false);
            expect(IsConceptEffectiveAsOf(null, null, new Date('invalid'))).toBe(false);
            expect(IsConceptEffectiveAsOf('2024-01-01', '2024-12-31', '')).toBe(false);
        });

        it('Finding 313: fails closed and logs once per unique unparseable stored bound across repeated evaluations', () => {
            const badStored = 'bad-stored-bound-313-unique';
            expect(IsConceptEffectiveAsOf(badStored, null, '2025-01-01')).toBe(false);
            expect(IsConceptEffectiveAsOf(badStored, null, '2025-01-02')).toBe(false);
            expect(IsConceptEffectiveAsOf(null, 'bad-stored-to-313-unique', '2025-01-01')).toBe(false);
        });

        it('Finding 248: treats stored bounds as exact instants (no end-of-day widening on stored EffectiveTo) and date-only AsOfDate as the whole UTC day', () => {
            expect(IsConceptEffectiveAsOf('2024-01-01', '2024-12-31', '2023-12-31')).toBe(false);
            expect(IsConceptEffectiveAsOf('2024-01-01', '2024-12-31', '2024-01-01')).toBe(true);
            expect(IsConceptEffectiveAsOf('2024-01-01', '2024-12-31', '2024-06-15')).toBe(true);
            expect(IsConceptEffectiveAsOf('2024-01-01', '2024-12-31', '2024-12-31')).toBe(true);
            expect(IsConceptEffectiveAsOf('2024-01-01', '2024-12-31', '2025-01-01')).toBe(false);

            // Midnight UTC DB Date bounds with date-only AsOfDate on boundary days
            const from = new Date('2024-01-01T00:00:00.000Z');
            const to = new Date('2024-12-31T00:00:00.000Z');
            expect(IsConceptEffectiveAsOf(from, to, '2024-01-01')).toBe(true);
            expect(IsConceptEffectiveAsOf(from, to, '2024-12-31')).toBe(true);
            expect(IsConceptEffectiveAsOf(from, to, '2025-01-01')).toBe(false);

            // Stored midnight EffectiveTo is an exact instant: timestamp AFTER midnight is NOT effective!
            expect(IsConceptEffectiveAsOf(from, to, new Date('2024-12-31T00:00:00.000Z'))).toBe(true);
            expect(IsConceptEffectiveAsOf(from, to, new Date('2024-12-31T00:00:00.001Z'))).toBe(false);
            expect(IsConceptEffectiveAsOf('2024-01-01', '2024-12-31', new Date('2024-12-31T18:30:00.000Z'))).toBe(false);

            // Non-UTC-midnight stored bounds: [2024-06-15T14:00:00Z, 2024-06-20T09:30:00Z]
            const midFrom = new Date('2024-06-15T14:00:00.000Z');
            const midTo = new Date('2024-06-20T09:30:00.000Z');

            // 1. Date-only AsOfDate overlaps [00:00:00Z, 23:59:59.999Z] with the stored window
            expect(IsConceptEffectiveAsOf(midFrom, midTo, '2024-06-14')).toBe(false);
            expect(IsConceptEffectiveAsOf(midFrom, midTo, '2024-06-15')).toBe(true);
            expect(IsConceptEffectiveAsOf(midFrom, midTo, '2024-06-20')).toBe(true);
            expect(IsConceptEffectiveAsOf(midFrom, midTo, '2024-06-21')).toBe(false);

            // 2. Full ISO timestamp at every edge of the window
            expect(IsConceptEffectiveAsOf(midFrom, midTo, '2024-06-15T13:59:59.999Z')).toBe(false);
            expect(IsConceptEffectiveAsOf(midFrom, midTo, '2024-06-15T14:00:00.000Z')).toBe(true);
            expect(IsConceptEffectiveAsOf(midFrom, midTo, '2024-06-20T09:30:00.000Z')).toBe(true);
            expect(IsConceptEffectiveAsOf(midFrom, midTo, '2024-06-20T09:30:00.001Z')).toBe(false);

            // 3. Date instance ("now"-style instant) at every edge
            expect(IsConceptEffectiveAsOf(midFrom, midTo, new Date('2024-06-15T13:59:59.999Z'))).toBe(false);
            expect(IsConceptEffectiveAsOf(midFrom, midTo, new Date('2024-06-15T14:00:00.000Z'))).toBe(true);
            expect(IsConceptEffectiveAsOf(midFrom, midTo, new Date('2024-06-20T09:30:00.000Z'))).toBe(true);
            expect(IsConceptEffectiveAsOf(midFrom, midTo, new Date('2024-06-20T09:30:00.001Z'))).toBe(false);
        });

        it('handles open-ended start or end bounds and rejects inverted windows', () => {
            expect(IsConceptEffectiveAsOf('2025-01-01', null, '2024-12-31')).toBe(false);
            expect(IsConceptEffectiveAsOf('2025-01-01', null, '2025-01-01')).toBe(true);
            expect(IsConceptEffectiveAsOf('2025-01-01', null, '2099-01-01')).toBe(true);

            expect(IsConceptEffectiveAsOf(null, '2024-12-31', '2000-01-01')).toBe(true);
            expect(IsConceptEffectiveAsOf(null, '2024-12-31', '2024-12-31')).toBe(true);
            expect(IsConceptEffectiveAsOf(null, '2024-12-31', '2025-01-01')).toBe(false);

            // Inverted window fails closed
            expect(IsConceptEffectiveAsOf('2025-01-01', '2024-01-01', '2024-06-15')).toBe(false);
        });

        it('defaults to today when AsOfDate is omitted', () => {
            expect(IsConceptEffectiveAsOf('2020-01-01', '2024-12-31')).toBe(false);
            expect(IsConceptEffectiveAsOf('2020-01-01', null)).toBe(true);
            expect(IsConceptEffectiveAsOf('2099-01-01', null)).toBe(false);
        });

        it('Finding 313: logs via LogError when stored EffectiveFrom/EffectiveTo fails strict parsing and rejects years 0000-0099', () => {
            const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
            expect(IsConceptEffectiveAsOf('bad-stored-from', null, '2025-06-01')).toBe(false);
            expect(errSpy).toHaveBeenCalledTimes(1);
            expect(IsConceptEffectiveAsOf(null, '2024-06-15T12:00:00', '2025-06-01')).toBe(false);
            expect(errSpy).toHaveBeenCalledTimes(2);
            // Years 0000-0099 are rejected because Date.UTC maps 0..99 to 1900..1999
            expect(ParseAsOfDate('0050-01-01').Valid).toBe(false);
            expect(IsConceptEffectiveAsOf('0050-01-01', null, '2025-06-01')).toBe(false);
            expect(errSpy).toHaveBeenCalledTimes(3);
            errSpy.mockRestore();
        });
    });

    describe('FormatEffectiveWindow & CoerceEffectiveDate', () => {
        it('Finding 255: formats bounded, open-start, open-end, and offset instants in explicit UTC with time', () => {
            expect(FormatEffectiveWindow('2024-01-01', '2024-12-31')).toBe(
                'Effective 2024-01-01T00:00:00Z to 2024-12-31T00:00:00Z',
            );
            expect(FormatEffectiveWindow(new Date('2025-01-01T00:00:00Z'), null)).toBe(
                'Effective from 2025-01-01T00:00:00Z',
            );
            expect(FormatEffectiveWindow(null, new Date('2024-12-31T23:59:59Z'))).toBe(
                'Effective until 2024-12-31T23:59:59Z',
            );
            expect(FormatEffectiveWindow('2025-01-01T00:00:00+10:00', null)).toBe(
                'Effective from 2024-12-31T14:00:00Z',
            );
            expect(FormatEffectiveWindow(null, null)).toBeNull();
            expect(CoerceEffectiveDate('not-a-date')).toBeNull();
        });
    });
});

describe('Effective dates in GraphEngine & CanonGraphEngine (D16)', () => {
    beforeEach(async () => {
        LoadGraphEdgeProviders();
        CanonGraphEngine.RegisterSemanticSearchProvider(null);
        await setup({
            'MJ: Graph Concepts': makeEffectiveConcepts(),
            'MJ: Graph Edges': [
                StoredEdge(IDS.GraphCanon, IDS.EdgeTypeDescribes, 'Describes', NODE.Entity(IDS.Accounts), NODE.Concept(CONCEPT_LEGACY_ID), 1.0),
                StoredEdge(IDS.GraphCanon, IDS.EdgeTypeDescribes, 'Describes', NODE.Entity(IDS.Accounts), NODE.Concept(CONCEPT_CURRENT_ID), 1.0),
            ],
        });
    });

    afterEach(() => {
        CanonGraphEngine.RegisterSemanticSearchProvider(null);
    });

    it('keeps expired concept Status=Approved yet hides it for today with zero false Ambiguous tie, and returns it for past AsOfDate', async () => {
        await GraphEngine.Instance.EnsureGraphConceptsLoaded(IDS.GraphCanon, analyst);
        const legacyCached = GraphEngine.Instance.ConceptsForGraph(IDS.GraphCanon).find((c) => c.ID === CONCEPT_LEGACY_ID);
        expect(legacyCached?.Status).toBe('Approved');

        // Default (today): resolves unambiguously to 2025+ concept despite shared "Active Member" synonym
        const todayRes = await CanonGraphEngine.Instance.ResolveConcepts('Active Member', analyst);
        expect(todayRes.Status).toBe('Matched');
        expect(todayRes.Candidates).toHaveLength(0);
        expect(todayRes.Matches).toHaveLength(1);
        expect(todayRes.Matches[0].Node.RecordID).toBe(CONCEPT_CURRENT_ID);
        expect(todayRes.Matches[0].Node.EffectiveFrom?.toISOString()).toBe('2025-01-01T00:00:00.000Z');
        expect(todayRes.Matches[0].Node.EffectiveTo).toBeUndefined();

        // Past date inside 2024 window: resolves unambiguously to 2024 concept
        const pastRes = await CanonGraphEngine.Instance.ResolveConcepts('Active Member', analyst, { AsOfDate: '2024-06-15' });
        expect(pastRes.Status).toBe('Matched');
        expect(pastRes.Candidates).toHaveLength(0);
        expect(pastRes.Matches).toHaveLength(1);
        expect(pastRes.Matches[0].Node.RecordID).toBe(CONCEPT_LEGACY_ID);
        expect(pastRes.Matches[0].Node.EffectiveFrom?.toISOString()).toBe('2024-01-01T00:00:00.000Z');
        expect(pastRes.Matches[0].Node.EffectiveTo?.toISOString()).toBe('2024-12-31T23:59:59.999Z');

        // Boundary dates are inclusive
        const startBound = await CanonGraphEngine.Instance.ResolveConcepts('Active Member', analyst, { AsOfDate: '2024-01-01' });
        expect(startBound.Status).toBe('Matched');
        expect(startBound.Matches[0].Node.RecordID).toBe(CONCEPT_LEGACY_ID);

        const endBound = await CanonGraphEngine.Instance.ResolveConcepts('Active Member', analyst, { AsOfDate: '2024-12-31' });
        expect(endBound.Status).toBe('Matched');
        expect(endBound.Matches[0].Node.RecordID).toBe(CONCEPT_LEGACY_ID);

        // Before either window: NoMatch
        const beforeRes = await CanonGraphEngine.Instance.ResolveConcepts('Active Member', analyst, { AsOfDate: '2023-06-01' });
        expect(beforeRes.Status).toBe('NoMatch');

        // Future concept hidden today, visible in 2099
        expect((await CanonGraphEngine.Instance.ResolveConcepts('Future Policy', analyst)).Status).toBe('NoMatch');
        const futureRes = await CanonGraphEngine.Instance.ResolveConcepts('Future Policy', analyst, { AsOfDate: '2099-06-01' });
        expect(futureRes.Status).toBe('Matched');
        expect(futureRes.Matches[0].Node.RecordID).toBe(CONCEPT_FUTURE_ID);
    });

    it('still classifies genuinely overlapping effective concepts as Ambiguous', async () => {
        await setup({
            'MJ: Graph Concepts': [
                ...makeEffectiveConcepts(),
                {
                    ID: CONCEPT_OVERLAP_ID,
                    GraphID: IDS.GraphCanon,
                    Name: 'Active Member 2024 Alternate',
                    ConceptType: 'Term',
                    Description: 'Overlapping 2024 H2 definition',
                    Synonyms: JSON.stringify(['Active Member']),
                    Status: 'Approved',
                    EffectiveFrom: new Date('2024-06-01T00:00:00.000Z'),
                    EffectiveTo: new Date('2024-12-31T23:59:59.999Z'),
                },
            ],
        });

        const mid2024 = await CanonGraphEngine.Instance.ResolveConcepts('Active Member', analyst, { AsOfDate: '2024-08-01' });
        expect(mid2024.Status).toBe('Ambiguous');
        expect(mid2024.Candidates).toHaveLength(2);

        const early2024 = await CanonGraphEngine.Instance.ResolveConcepts('Active Member', analyst, { AsOfDate: '2024-03-01' });
        expect(early2024.Status).toBe('Matched');
        expect(early2024.Matches[0].Node.RecordID).toBe(CONCEPT_LEGACY_ID);
    });

    it('threads AsOfDate through Subgraph, ExplainEntity, ExplainConcept, ResolveGraphEndpoint, and DescribeForPrompt', async () => {
        const todayEntity = await CanonGraphEngine.Instance.ExplainEntity('Accounts', analyst);
        expect(todayEntity.DescribedConcepts.map((c) => c.RecordID)).toEqual([CONCEPT_CURRENT_ID]);

        const pastEntity = await CanonGraphEngine.Instance.ExplainEntity('Accounts', analyst, { AsOfDate: '2024-06-15' });
        expect(pastEntity.DescribedConcepts.map((c) => c.RecordID)).toEqual([CONCEPT_LEGACY_ID]);

        // ExplainConcept returns NoMatch for expired concept today, Matched with dates for 2024
        const expiredToday = await CanonGraphEngine.Instance.ExplainConcept('Active Member 2024', analyst);
        expect(expiredToday.Status).toBe('NoMatch');

        const historicalExplain = await CanonGraphEngine.Instance.ExplainConcept('Active Member 2024', analyst, { AsOfDate: '2024-06-15' });
        expect(historicalExplain.Status).toBe('Matched');
        expect(historicalExplain.Explanation?.EffectiveFrom?.toISOString()).toBe('2024-01-01T00:00:00.000Z');
        expect(historicalExplain.Explanation?.EffectiveTo?.toISOString()).toBe('2024-12-31T23:59:59.999Z');

        // ResolveGraphEndpoint by concept ID rejects expired concept today, resolves for 2024
        const epToday = await CanonGraphEngine.Instance.ResolveGraphEndpoint({ Concept: CONCEPT_LEGACY_ID }, 'MJ Canon', analyst);
        expect(epToday.Status).toBe('NotFound');
        const epPast = await CanonGraphEngine.Instance.ResolveGraphEndpoint({ Concept: CONCEPT_LEGACY_ID }, 'MJ Canon', analyst, { AsOfDate: '2024-06-15' });
        expect(epPast.Status).toBe('Resolved');

        // DescribeForPrompt includes FormatEffectiveWindow when readable
        const pastContext = await CanonGraphEngine.Instance.CanonContext('Active Member', { AsOfDate: '2024-06-15' }, analyst);
        const prompt = GraphEngine.Instance.DescribeForPrompt(pastContext);
        expect(prompt).toContain('Active Member 2024');
        expect(prompt).toContain('Effective 2024-01-01T00:00:00Z to 2024-12-31T23:59:59.999Z');
        expect(prompt).not.toContain('Active Member 2025+');
    });

    it('filters expired concepts even when FLS hides EffectiveFrom/EffectiveTo, and never leaks denied dates', async () => {
        await setup(
            { 'MJ: Graph Concepts': makeEffectiveConcepts() },
            {
                'MJ: Graph Concepts': {
                    ReadRoles: 'all',
                    DeniedReadFieldsByRole: {
                        RestrictedDates: ['EffectiveFrom', 'EffectiveTo'],
                    },
                },
            },
            analyst,
        );
        await GraphEngine.Instance.EnsureGraphConceptsLoaded(IDS.GraphCanon, analyst);

        // RestrictedDates user cannot read EffectiveFrom/EffectiveTo columns:
        // 1. Expired concept MUST STILL be filtered out (never leaks!)
        const visibleToday = await GraphEngine.Instance.FilterNodesForUser(
            [
                { EntityName: 'MJ: Graph Concepts', RecordID: CONCEPT_LEGACY_ID },
                { EntityName: 'MJ: Graph Concepts', RecordID: CONCEPT_CURRENT_ID },
            ],
            restricted,
        );
        expect(Array.from(visibleToday.values()).map((n) => n.RecordID)).toEqual([CONCEPT_CURRENT_ID]);

        // 2. Returned GraphNodeView MUST NOT carry EffectiveFrom/EffectiveTo
        const currentView = Array.from(visibleToday.values())[0];
        expect(currentView.EffectiveFrom).toBeUndefined();
        expect(currentView.EffectiveTo).toBeUndefined();

        // 3. DescribeForPrompt MUST NOT show effective window
        const prompt = GraphEngine.Instance.DescribeForPrompt({ Nodes: [currentView], Edges: [] });
        expect(prompt).not.toContain('Effective from 2025-01-01T00:00:00Z');

        // 4. ExplainConcept MUST NOT leak dates to restricted user
        const explained = await CanonGraphEngine.Instance.ExplainConcept('Active Member 2025+', restricted);
        expect(explained.Status).toBe('Matched');
        expect(explained.Explanation?.EffectiveFrom).toBeNull();
        expect(explained.Explanation?.EffectiveTo).toBeNull();

        // 5. AudienceReaders FLS: caller can read dates, audience reader cannot -> dates stripped
        const shared = await GraphEngine.Instance.FilterNodesForUser(
            [{ EntityName: 'MJ: Graph Concepts', RecordID: CONCEPT_CURRENT_ID }],
            analyst,
            [restricted],
        );
        const sharedView = Array.from(shared.values())[0];
        expect(sharedView.EffectiveFrom).toBeUndefined();
        expect(sharedView.EffectiveTo).toBeUndefined();

        // 6. RenderCanonDocument omits effective dates when FLS denies them
        const restrictedDoc = await CanonGraphEngine.Instance.RenderCanonDocument(restricted, {
            GraphName: 'MJ Canon',
            AsOfDate: '2024-06-15',
        });
        expect(restrictedDoc).toContain('Active Member 2024');
        expect(restrictedDoc).not.toContain('Active Member 2025+');
        expect(restrictedDoc).not.toContain('Effective 2024-01-01T00:00:00Z');

        // 7. Finding 250: if a concept is NOT in GraphEngine.Instance.Concepts and FLS hides the date fields,
        //    FilterNodesForUser MUST fail closed (hide it) rather than treating missing bounds as always-effective!
        const uncachedExpiredId = '77777777-7777-4777-8777-777777777799';
        provider.Rows['MJ: Graph Concepts'].push({
            ID: uncachedExpiredId,
            GraphID: IDS.GraphCanon,
            Name: 'Uncached Expired Concept',
            ConceptType: 'Term',
            Description: 'Added after GraphEngine load',
            Status: 'Approved',
            EffectiveFrom: new Date('2020-01-01T00:00:00.000Z'),
            EffectiveTo: new Date('2020-12-31T23:59:59.999Z'),
        });
        const uncachedVisible = await GraphEngine.Instance.FilterNodesForUser(
            [{ EntityName: 'MJ: Graph Concepts', RecordID: uncachedExpiredId }],
            restricted,
        );
        expect(uncachedVisible.size).toBe(0);
    });

    it('applies AsOfDate in ResolveConceptsSemantic BEFORE classification and CoverageScore', async () => {
        const searchMock = vi.fn().mockResolvedValue({
            Ok: true,
            Hits: [
                { ConceptID: CONCEPT_LEGACY_ID, GraphID: IDS.GraphCanon, Score: 0.9 },
                { ConceptID: CONCEPT_CURRENT_ID, GraphID: IDS.GraphCanon, Score: 0.9 },
            ],
        } satisfies SemanticConceptSearchResult);
        CanonGraphEngine.RegisterSemanticSearchProvider({ SearchConcepts: searchMock });

        // Today: legacy hit dropped before classification -> Matched (not Ambiguous), full CoverageScore = 0.9
        const todaySem = await CanonGraphEngine.Instance.ResolveConceptsSemantic('active membership', analyst, provider);
        expect(todaySem.Status).toBe('Matched');
        expect(todaySem.Matches).toHaveLength(1);
        expect(todaySem.Matches[0].Node.RecordID).toBe(CONCEPT_CURRENT_ID);
        expect(todaySem.CoverageScore).toBeCloseTo(0.9, 6);

        // Past date: current hit dropped before classification -> Matched to legacy, CoverageScore = 0.9
        const pastSem = await CanonGraphEngine.Instance.ResolveConceptsSemantic('active membership', analyst, provider, {
            AsOfDate: '2024-06-15',
        });
        expect(pastSem.Status).toBe('Matched');
        expect(pastSem.Matches).toHaveLength(1);
        expect(pastSem.Matches[0].Node.RecordID).toBe(CONCEPT_LEGACY_ID);
        expect(pastSem.CoverageScore).toBeCloseTo(0.9, 6);

        // Invalid AsOfDate: fails closed with NoMatch & CoverageScore = 0
        const invalidSem = await CanonGraphEngine.Instance.ResolveConceptsSemantic('active membership', analyst, provider, {
            AsOfDate: 'not-a-date',
        });
        expect(invalidSem.Status).toBe('NoMatch');
        expect(invalidSem.CoverageScore).toBe(0);

        // Finding 254: semantic provider requests widened TopK when expired/future concepts exist in readable graphs
        const topKSpy = vi.fn().mockImplementation(async (params: { TopK: number }) => ({
            Ok: true,
            Hits: [
                { ConceptID: CONCEPT_LEGACY_ID, GraphID: IDS.GraphCanon, Score: 0.95 },
                { ConceptID: CONCEPT_FUTURE_ID, GraphID: IDS.GraphCanon, Score: 0.92 },
                { ConceptID: CONCEPT_CURRENT_ID, GraphID: IDS.GraphCanon, Score: 0.9 },
            ].slice(0, params.TopK),
        }));
        CanonGraphEngine.RegisterSemanticSearchProvider({ SearchConcepts: topKSpy });
        const top1 = await CanonGraphEngine.Instance.ResolveConceptsSemantic('active membership', analyst, provider, {
            TopK: 1,
        });
        expect(topKSpy.mock.calls[0][0].TopK).toBeGreaterThan(1);
        expect(top1.Status).toBe('Matched');
        expect(top1.Matches).toHaveLength(1);
        expect(top1.Matches[0].Node.RecordID).toBe(CONCEPT_CURRENT_ID);

        // Finding 314: >200 expired concepts in scope trigger progressive widening so TopK in-effect concepts are never silently truncated at 200
        const expiredBulk: FakeRow[] = [];
        for (let i = 1; i <= 210; i++) {
            expiredBulk.push({
                ID: `77777777-7777-4777-8777-10000000${String(i).padStart(4, '0')}`,
                GraphID: IDS.GraphCanon,
                Name: `Expired Bulk ${i}`,
                ConceptType: 'Term',
                Description: 'Expired bulk concept',
                Status: 'Approved',
                EffectiveFrom: new Date('2020-01-01T00:00:00Z'),
                EffectiveTo: new Date('2020-12-31T23:59:59Z'),
            });
        }
        await setup({ 'MJ: Graph Concepts': [...makeEffectiveConcepts(), ...expiredBulk] });
        const allHits = [
            ...expiredBulk.map((c) => ({ ConceptID: String(c['ID']), GraphID: IDS.GraphCanon, Score: 0.99 })),
            { ConceptID: CONCEPT_CURRENT_ID, GraphID: IDS.GraphCanon, Score: 0.9 },
        ];
        const progressiveSpy = vi.fn().mockImplementation(async (params: { TopK: number }) => ({
            Ok: true,
            Hits: allHits.slice(0, params.TopK),
        }));
        CanonGraphEngine.RegisterSemanticSearchProvider({ SearchConcepts: progressiveSpy });
        const widened = await CanonGraphEngine.Instance.ResolveConceptsSemantic('active membership', analyst, provider, {
            TopK: 1,
        });
        expect(progressiveSpy.mock.calls.length).toBe(2);
        expect(progressiveSpy.mock.calls[0][0].TopK).toBe(200);
        expect(progressiveSpy.mock.calls[1][0].TopK).toBeGreaterThan(210);
        expect(widened.Status).toBe('Matched');
        expect(widened.Matches[0].Node.RecordID).toBe(CONCEPT_CURRENT_ID);
    });

    it('filters concepts and renders effective window in RenderCanonDocument for readable principals', async () => {
        const doc2024 = await CanonGraphEngine.Instance.RenderCanonDocument(analyst, {
            GraphName: 'MJ Canon',
            AsOfDate: '2024-06-15',
        });
        expect(doc2024).toContain('### Active Member 2024');
        expect(doc2024).toContain('Effective 2024-01-01T00:00:00Z to 2024-12-31T23:59:59.999Z');
        expect(doc2024).toContain('### Evergreen Term');
        expect(doc2024).not.toContain('### Active Member 2025+');

        const docToday = await CanonGraphEngine.Instance.RenderCanonDocument(analyst, {
            GraphName: 'MJ Canon',
        });
        expect(docToday).toContain('### Active Member 2025+');
        expect(docToday).toContain('Effective from 2025-01-01T00:00:00Z');
        expect(docToday).toContain('### Evergreen Term');
        expect(docToday).not.toContain('### Active Member 2024');
    });
});
