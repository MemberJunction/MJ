/**
 * Tests for the Pages dashboard's pure agent helpers.
 *
 * 🔒 SAFETY: the helpers only shape display state and resolve references. The last block asserts
 * the context never carries spec bodies, verification tokens or header values.
 */
import { describe, expect, it } from 'vitest';
import {
    BuildPagesAgentContext,
    IsPagesAgentPanel,
    PAGES_AGENT_NAME_LIST_CAP,
    PageSummaryRow,
    PagesAgentState,
    ResolvePageByIDOrName,
} from '../pages-agent-context';

const PAGES: PageSummaryRow[] = [
    { ID: 'AAAAAAAA-0000-4000-8000-000000000001', Name: 'Spring Gala', Slug: 'spring-gala', Status: 'Published' },
    { ID: 'AAAAAAAA-0000-4000-8000-000000000002', Name: 'Spring Sale', Slug: 'spring-sale', Status: 'Draft' },
    { ID: 'AAAAAAAA-0000-4000-8000-000000000003', Name: 'Annual Report', Slug: 'annual-report', Status: 'Paused' },
];

function state(overrides: Partial<PagesAgentState> = {}): PagesAgentState {
    return {
        ActivePanel: 'compose',
        SelectedPageID: null,
        Pages: PAGES,
        WorkingVersionNumber: null,
        WorkingVersionStatus: null,
        HasUnsavedChanges: false,
        ValidationErrorCount: 0,
        PreviewVariantKey: null,
        AvailableVariantKeys: [],
        PreviewMode: 'desktop',
        IsPublishing: false,
        ...overrides,
    };
}

describe('BuildPagesAgentContext', () => {
    it('#15: reports a page held back by the unsaved-changes prompt separately from the accepted selection', () => {
        const ctx = BuildPagesAgentContext(state({ SelectedPageID: PAGES[0].ID, PendingPageID: PAGES[2].ID.toLowerCase(), HasUnsavedChanges: true }));
        expect(ctx).toMatchObject({ SelectedPageID: PAGES[0].ID, SelectedPageName: 'Spring Gala', PendingPageID: PAGES[2].ID, PendingPageName: 'Annual Report' });
        expect(BuildPagesAgentContext(state())).toMatchObject({ PendingPageID: null, PendingPageName: null });
    });

    it('publishes the selected page (case-insensitive ID match) and workspace state', () => {
        const ctx = BuildPagesAgentContext(state({
            SelectedPageID: PAGES[0].ID.toLowerCase(),
            ActivePanel: 'versions',
            WorkingVersionNumber: 3,
            WorkingVersionStatus: 'Draft',
            HasUnsavedChanges: true,
            ValidationErrorCount: 2,
            PreviewVariantKey: 'B',
            AvailableVariantKeys: ['B'],
        }));
        expect(ctx).toMatchObject({
            Surface: 'Pages',
            ActivePanel: 'versions',
            TotalPageCount: 3,
            SelectedPageID: PAGES[0].ID,
            SelectedPageName: 'Spring Gala',
            SelectedPageSlug: 'spring-gala',
            SelectedPageStatus: 'Published',
            WorkingVersionNumber: 3,
            WorkingVersionStatus: 'Draft',
            HasUnsavedChanges: true,
            ValidationErrorCount: 2,
            PreviewVariantKey: 'B',
            AvailableVariantKeys: ['B'],
        });
    });

    it('returns null selection fields for an unknown page', () => {
        const ctx = BuildPagesAgentContext(state({ SelectedPageID: 'nope' }));
        expect(ctx['SelectedPageID']).toBeNull();
        expect(ctx['SelectedPageName']).toBeNull();
    });

    it('bounds the published page-name list and reports the true total', () => {
        const many: PageSummaryRow[] = Array.from({ length: PAGES_AGENT_NAME_LIST_CAP + 5 }, (_, i) => ({
            ID: `ID-${i}`, Name: `Page ${i}`, Slug: `page-${i}`, Status: 'Draft',
        }));
        const ctx = BuildPagesAgentContext(state({ Pages: many }));
        expect(ctx['VisiblePageNames']).toHaveLength(PAGES_AGENT_NAME_LIST_CAP);
        expect(ctx['VisiblePageNamesTruncated']).toBe(true);
        expect(ctx['VisiblePageNamesTotal']).toBe(PAGES_AGENT_NAME_LIST_CAP + 5);
    });

    it('never carries spec bodies, tokens or header values', () => {
        const keys = Object.keys(BuildPagesAgentContext(state({ SelectedPageID: PAGES[0].ID })));
        for (const forbidden of ['SpecJSON', 'Spec', 'VerificationToken', 'ResponseHeaders', 'Configuration']) {
            expect(keys).not.toContain(forbidden);
        }
    });
});

describe('ResolvePageByIDOrName', () => {
    it('resolves by ID, slug, exact name and unique partial name', () => {
        expect(ResolvePageByIDOrName(PAGES, PAGES[2].ID.toLowerCase())).toEqual({ Ok: true, Page: PAGES[2] });
        expect(ResolvePageByIDOrName(PAGES, 'SPRING-SALE')).toEqual({ Ok: true, Page: PAGES[1] });
        expect(ResolvePageByIDOrName(PAGES, 'spring gala')).toEqual({ Ok: true, Page: PAGES[0] });
        expect(ResolvePageByIDOrName(PAGES, 'annual')).toEqual({ Ok: true, Page: PAGES[2] });
    });

    it('reports ambiguous, missing and empty references', () => {
        const ambiguous = ResolvePageByIDOrName(PAGES, 'spring');
        expect(ambiguous.Ok).toBe(false);
        expect(ambiguous.Ok ? '' : ambiguous.Error).toContain('matches multiple pages');
        const missing = ResolvePageByIDOrName(PAGES, 'holiday');
        expect(missing.Ok ? '' : missing.Error).toContain('No page matches');
        expect(ResolvePageByIDOrName([], '  ').Ok).toBe(false);
    });
});

describe('IsPagesAgentPanel', () => {
    it('accepts only the four workspace panels', () => {
        expect(['compose', 'versions', 'domains', 'settings'].every(IsPagesAgentPanel)).toBe(true);
        expect(IsPagesAgentPanel('unknown')).toBe(false);
    });
});
