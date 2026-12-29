import { describe, expect, it } from 'vitest';
import {
    BuildWorkflowFolderSummary,
    ClampCatalogSidebarWidth,
    FilterAndSortWorkflows,
    IsFolderAvailable,
    LoadWorkflowCatalogPrefs,
    SaveWorkflowCatalogPrefs,
    WORKFLOW_CATALOG_PREFS_KEY,
} from '../workflow-catalog-prefs.util';
import type { WorkflowListItem } from '../workflows.types';

const SAMPLE_CATEGORIES = [
    { ID: 'cat-ops', Name: 'Operations', ParentID: null },
    { ID: 'cat-grants', Name: 'Grant Operations', ParentID: 'cat-ops' },
    { ID: 'cat-members', Name: 'Member Services', ParentID: null },
    { ID: 'cat-empty', Name: 'Unused Category', ParentID: null },
];

const SAMPLE_WORKFLOWS: WorkflowListItem[] = [
    {
        ID: 'wf-1',
        Name: 'ICF Morning Grant Triage',
        Description: 'Scores incoming grant proposals.',
        CategoryID: 'cat-grants',
        CategoryName: 'Grant Operations',
        Status: 'Active',
        TriggerSummary: 'Schedule (0 8 * * 1-5)',
        TriggerKind: 'schedule',
        UpdatedAt: new Date('2026-06-02T10:00:00Z'),
        StepCount: 4,
        HasHumanStep: true,
        HasLoop: false,
    },
    {
        ID: 'wf-2',
        Name: 'ICF Member Renewal Digest',
        Description: 'Drafts renewal reminders.',
        CategoryID: 'cat-members',
        CategoryName: 'Member Services',
        Status: 'Pending',
        TriggerSummary: 'On Demand',
        TriggerKind: 'manual',
        UpdatedAt: new Date('2026-06-03T10:00:00Z'),
        StepCount: 3,
        HasHumanStep: false,
        HasLoop: true,
    },
    {
        ID: 'draft:art-1',
        DraftArtifactID: 'art-1',
        IsUnpublishedDraft: true,
        HasUnpublishedDraft: true,
        Name: 'ICF Unpublished Proposal Draft',
        Description: 'Studio draft artifact.',
        CategoryID: null,
        CategoryName: null,
        Status: 'Pending',
        TriggerSummary: 'Draft · Not yet published',
        TriggerKind: 'manual',
        UpdatedAt: new Date('2026-06-04T10:00:00Z'),
        StepCount: 0,
    },
    {
        ID: 'wf-3',
        Name: 'Legacy Donor Export',
        Description: 'Archived export flow.',
        CategoryID: null,
        CategoryName: null,
        Status: 'Disabled',
        TriggerSummary: 'On Demand',
        TriggerKind: 'manual',
        UpdatedAt: new Date('2026-05-01T10:00:00Z'),
        StepCount: 2,
        HasHumanStep: false,
        HasLoop: false,
    },
];

describe('Workflow Catalog Folder Sidebar & Sorting', () => {
    it('computes accurate status/draft counts and rolls up descendant category counts into parent folders', () => {
        const summary = BuildWorkflowFolderSummary(SAMPLE_CATEGORIES, SAMPLE_WORKFLOWS);

        expect(summary.All).toBe(4);
        expect(summary.Active).toBe(1);
        expect(summary.Drafts).toBe(2);
        expect(summary.Disabled).toBe(1);
        expect(summary.Uncategorized).toBe(2);
        expect(summary.Categories.map((c) => `${c.Depth}:${c.Name}:${c.Count}`)).toEqual([
            '0:Member Services:1',
            '0:Operations:1',
            '1:Grant Operations:1',
        ]);
        expect(IsFolderAvailable('category:cat-ops', summary)).toBe(true);
        expect(IsFolderAvailable('category:cat-missing', summary)).toBe(false);
    });

    it('filters by status, Studio drafts, parent category descendants, uncategorized, and sorts deterministically', () => {
        const draftsOnly = FilterAndSortWorkflows(SAMPLE_WORKFLOWS, {
            Folder: 'status:Drafts',
            SearchText: '',
            FilterValues: { status: 'all', trigger: 'all', feature: 'all' },
            SortBy: 'updated',
            SortDesc: true,
            Categories: SAMPLE_CATEGORIES,
        });
        expect(draftsOnly.map((w) => w.ID)).toEqual(['draft:art-1', 'wf-2']);

        const parentCategory = FilterAndSortWorkflows(SAMPLE_WORKFLOWS, {
            Folder: 'category:cat-ops',
            SearchText: '',
            FilterValues: { status: 'all', trigger: 'all', feature: 'all' },
            SortBy: 'name',
            SortDesc: false,
            Categories: SAMPLE_CATEGORIES,
        });
        expect(parentCategory.map((w) => w.ID)).toEqual(['wf-1']);

        const byStepsDesc = FilterAndSortWorkflows(SAMPLE_WORKFLOWS, {
            Folder: 'all',
            SearchText: '',
            FilterValues: { status: 'all', trigger: 'all', feature: 'all' },
            SortBy: 'steps',
            SortDesc: true,
            Categories: SAMPLE_CATEGORIES,
        });
        expect(byStepsDesc.map((w) => w.ID)).toEqual(['wf-1', 'wf-2', 'wf-3', 'draft:art-1']);
    });

    it('clamps sidebar width cleanly within usable bounds', () => {
        expect(ClampCatalogSidebarWidth(5)).toBe(14);
        expect(ClampCatalogSidebarWidth(22.4)).toBe(22);
        expect(ClampCatalogSidebarWidth(80)).toBe(38);
    });

    it('persists and restores catalog preferences through the UserInfoEngine store', () => {
        const backing = new Map<string, string>();
        const store = {
            Get: (key: string) => backing.get(key),
            Set: (key: string, value: string) => { backing.set(key, value); },
        };

        SaveWorkflowCatalogPrefs(store, {
            ViewMode: 'table',
            SidebarCollapsed: true,
            SidebarWidthPct: 24,
            SelectedFolder: 'status:Active',
            SortBy: 'name',
            SortDesc: false,
            FilterValues: { status: 'Active', trigger: 'schedule', feature: 'all' },
        });

        expect(backing.has(WORKFLOW_CATALOG_PREFS_KEY)).toBe(true);
        const restored = LoadWorkflowCatalogPrefs(store);
        expect(restored).toEqual({
            ViewMode: 'table',
            SidebarCollapsed: true,
            SidebarWidthPct: 24,
            SelectedFolder: 'status:Active',
            SortBy: 'name',
            SortDesc: false,
            FilterValues: { status: 'Active', trigger: 'schedule', feature: 'all' },
        });
    });
});
