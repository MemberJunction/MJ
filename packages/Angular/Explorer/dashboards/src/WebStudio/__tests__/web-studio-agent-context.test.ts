/**
 * Tests for the Web Studio agent contexts and the shared resolver.
 *
 * 🔒 SAFETY: the Visitors context must never carry personal data (names, hashes, URLs); every
 * context must stay bounded.
 */
import { describe, expect, it } from 'vitest';
import { BuildWebStudioBrandKitsAgentContext } from '../brand-kits-agent-context';
import { BuildSplitTestsAgentContext } from '../split-tests-agent-context';
import { BuildVisitorsAgentContext } from '../visitors-agent-context';
import { ComputeVisitorKpis, EmptyVisitorFilters } from '../visitors-view-model';
import { AddBoundedNames, ResolveNamedRow, WEB_STUDIO_AGENT_NAME_LIST_CAP } from '../web-studio-agent-helpers';

const ROWS = [
    { ID: 'DDDD0000-0000-4000-8000-000000000001', Name: 'Summit 2027 Hero CTA', Keys: ['summit-2027-hero-cta'] },
    { ID: 'DDDD0000-0000-4000-8000-000000000002', Name: 'Summit 2027 Pricing', Keys: ['summit-pricing'] },
    { ID: 'DDDD0000-0000-4000-8000-000000000003', Name: 'Renewal Email Subject', Keys: ['renewal-subject'] },
];

describe('ResolveNamedRow', () => {
    it('resolves by ID (any case), exact key, exact name and unique partial name', () => {
        const id = (ref: string): string | null => {
            const r = ResolveNamedRow(ROWS, ref, 'split test');
            return r.Ok ? r.Row.ID : null;
        };
        expect(id('dddd0000-0000-4000-8000-000000000003')).toBe(ROWS[2].ID);
        expect(id('summit-pricing')).toBe(ROWS[1].ID);
        expect(id('summit 2027 hero cta')).toBe(ROWS[0].ID);
        expect(id('renewal')).toBe(ROWS[2].ID);
    });
    it('reports ambiguity and misses with the available names', () => {
        const ambiguous = ResolveNamedRow(ROWS, 'summit', 'split test');
        expect(ambiguous.Ok).toBe(false);
        expect(!ambiguous.Ok && ambiguous.Error).toContain('matches multiple split tests');
        const miss = ResolveNamedRow(ROWS, 'nope', 'split test');
        expect(!miss.Ok && miss.Error).toContain('Available: Summit 2027 Hero CTA');
    });
    it('caps published name lists', () => {
        const ctx: Record<string, unknown> = {};
        AddBoundedNames(ctx, 'Names', Array.from({ length: WEB_STUDIO_AGENT_NAME_LIST_CAP + 5 }, (_v, i) => `n${i}`));
        expect((ctx['Names'] as string[]).length).toBe(WEB_STUDIO_AGENT_NAME_LIST_CAP);
        expect(ctx['NamesTruncated']).toBe(true);
        expect(ctx['NamesTotal']).toBe(WEB_STUDIO_AGENT_NAME_LIST_CAP + 5);
    });
});

describe('agent contexts', () => {
    it('Brand Kits context reports the selection, WCAG verdict and policy flags', () => {
        const ctx = BuildWebStudioBrandKitsAgentContext({
            Kits: [{ ID: 'k1', Name: 'Northstar Labs Brand Kit', Status: 'Active' }], SelectedKitID: 'k1', SelectedKitName: 'Northstar Labs Brand Kit', BrandName: 'Northstar Labs',
            VersionLabel: 'v3 · Published', PinnedPageCount: 2, SplitTestCount: 1, PaletteColorCount: 7, PassesAA: true, FailingPairCount: 0, AssetCount: 2, NeverInventRuleCount: 5,
            AllowGeneratedImages: true, AllowGeneratedVideo: true, AllowSyntheticPeople: false, VersionsDialogOpen: false, ExportTokensDialogOpen: true, IsLoading: false,
        });
        expect(ctx).toMatchObject({ Surface: 'Brand Kits', App: 'Web Studio', PublishedVersion: 'v3 · Published', WCAGPassesAA: true, AllowSyntheticPeople: false, AvailableKitNames: ['Northstar Labs Brand Kit'] });
    });

    it('Split Tests context summarizes stats without subject identities', () => {
        const ctx = BuildSplitTestsAgentContext({ Tests: [{ ID: 't', Name: 'Hero CTA', Slug: 'hero', Status: 'Running' }], SelectedTest: null, Analytics: null, IsLoading: false });
        expect(ctx).toMatchObject({ Surface: 'Split Tests', TotalTestCount: 1, RunningTestCount: 1, SelectedTestID: null, Variants: [] });
    });

    it('Visitors context carries aggregates and filters only — never personal data', () => {
        const ctx = BuildVisitorsAgentContext({
            Kpis: ComputeVisitorKpis([], []), Filters: { ...EmptyVisitorFilters(), SearchText: 'ana@northstar-demo.example', Traffic: 'Machine' }, FilteredEventCount: 3, IsPaused: true, IsLoading: false,
            HasSelectedVisitor: true, SelectedVisitorIdentity: 'Verified', SelectedVisitorConsent: 'Granted',
        });
        expect(ctx).toMatchObject({ Surface: 'Visitors', StreamPaused: true, TrafficFilter: 'Machine', FilteredEventCount: 3, HasSearch: true });
        expect(JSON.stringify(ctx)).not.toContain('ana@northstar-demo.example');
        const keys = Object.keys(ctx).join(' ');
        expect(keys).not.toMatch(/Name|Email|Hash|URL|Enrichment(?!Inferred)|SearchText/);
    });
});
