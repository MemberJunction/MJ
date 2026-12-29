import { UUIDsEqual, NormalizeUUID, SafeJSONParse } from '@memberjunction/global';
import type { WorkflowListItem, WorkflowsCatalogViewMode } from './workflows.types';

export const WORKFLOW_CATALOG_PREFS_KEY = 'mj.workflows.catalogPrefs.v1';
const LEGACY_VIEW_PREF_KEY = 'mj.workflows.catalogView.v1';

export interface WorkflowCatalogPrefStore {
    Get(key: string): string | undefined;
    Set(key: string, value: string): void;
}

export type WorkflowCatalogSortField = 'updated' | 'name' | 'steps' | 'status';

export interface WorkflowCatalogPrefs {
    ViewMode?: WorkflowsCatalogViewMode;
    SidebarCollapsed?: boolean;
    SidebarWidthPct?: number;
    SelectedFolder?: string;
    SortBy?: WorkflowCatalogSortField;
    SortDesc?: boolean;
    FilterValues?: Record<string, string>;
}

export interface WorkflowCategoryNode {
    ID: string;
    Name: string;
    ParentID: string | null;
    Depth: number;
    /** Total workflows in this category including all descendant categories. */
    Count: number;
    /** Direct workflows assigned immediately to this category. */
    DirectCount: number;
}

export interface WorkflowFolderSummary {
    All: number;
    Active: number;
    Drafts: number;
    Disabled: number;
    Uncategorized: number;
    Categories: WorkflowCategoryNode[];
}

export interface WorkflowCatalogQuery {
    Folder: string;
    SearchText: string;
    FilterValues: Record<string, unknown>;
    SortBy: WorkflowCatalogSortField;
    SortDesc: boolean;
    /** Optional category hierarchy used to match descendant categories when filtering by a parent category. */
    Categories?: ReadonlyArray<{ ID: string; ParentID?: string | null }>;
}

/** Narrowest sidebar percentage that keeps folder labels and count badges readable. */
const MIN_SIDEBAR_PCT = 14;
/** Widest sidebar percentage so the blueprint grid retains at least two columns on standard viewports. */
const MAX_SIDEBAR_PCT = 38;
/** Default catalog folder sidebar width percentage (~260px on a 1440px viewport). */
export const DEFAULT_SIDEBAR_WIDTH_PCT = 20;

export function ClampCatalogSidebarWidth(pct: number): number {
    if (!Number.isFinite(pct)) return DEFAULT_SIDEBAR_WIDTH_PCT;
    return Math.min(MAX_SIDEBAR_PCT, Math.max(MIN_SIDEBAR_PCT, Math.round(pct)));
}

export function LoadWorkflowCatalogPrefs(store: WorkflowCatalogPrefStore): WorkflowCatalogPrefs {
    try {
        const raw = store.Get(WORKFLOW_CATALOG_PREFS_KEY);
        const parsed = raw ? SafeJSONParse<WorkflowCatalogPrefs>(raw) : null;
        const stored: WorkflowCatalogPrefs = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
        const prefs: WorkflowCatalogPrefs = {};
        if (stored.ViewMode === 'blueprints' || stored.ViewMode === 'table') {
            prefs.ViewMode = stored.ViewMode;
        } else {
            const legacy = store.Get(LEGACY_VIEW_PREF_KEY);
            if (legacy === 'blueprints' || legacy === 'table') prefs.ViewMode = legacy;
        }
        if (typeof stored.SidebarCollapsed === 'boolean') prefs.SidebarCollapsed = stored.SidebarCollapsed;
        if (typeof stored.SidebarWidthPct === 'number') {
            prefs.SidebarWidthPct = ClampCatalogSidebarWidth(stored.SidebarWidthPct);
        }
        if (typeof stored.SelectedFolder === 'string' && stored.SelectedFolder.length > 0) {
            prefs.SelectedFolder = stored.SelectedFolder;
        }
        if (stored.SortBy === 'updated' || stored.SortBy === 'name' || stored.SortBy === 'steps' || stored.SortBy === 'status') {
            prefs.SortBy = stored.SortBy;
        }
        if (typeof stored.SortDesc === 'boolean') prefs.SortDesc = stored.SortDesc;
        if (stored.FilterValues && typeof stored.FilterValues === 'object') {
            prefs.FilterValues = { ...stored.FilterValues };
        }
        return prefs;
    } catch {
        return {};
    }
}

export function SaveWorkflowCatalogPrefs(store: WorkflowCatalogPrefStore, prefs: WorkflowCatalogPrefs): void {
    try {
        store.Set(WORKFLOW_CATALOG_PREFS_KEY, JSON.stringify(prefs));
    } catch {
        // Engine may not be bootstrapped in unit tests.
    }
}

export function IsWorkflowDraftItem(item: WorkflowListItem): boolean {
    return item.IsUnpublishedDraft === true || item.HasUnpublishedDraft === true || item.Status === 'Pending';
}

export function CollectDescendantCategoryKeys(
    rootCategoryID: string,
    categories: ReadonlyArray<{ ID: string; ParentID?: string | null }>,
): Set<string> {
    const result = new Set<string>([NormalizeUUID(rootCategoryID)]);
    let added = true;
    while (added) {
        added = false;
        for (const cat of categories) {
            if (!cat.ParentID) continue;
            const parentKey = NormalizeUUID(cat.ParentID);
            const catKey = NormalizeUUID(cat.ID);
            if (result.has(parentKey) && !result.has(catKey)) {
                result.add(catKey);
                added = true;
            }
        }
    }
    return result;
}

export function BuildWorkflowFolderSummary(
    categories: ReadonlyArray<{ ID: string; Name: string; ParentID?: string | null }>,
    workflows: readonly WorkflowListItem[],
): WorkflowFolderSummary {
    const directCountByCategory = new Map<string, number>();
    let active = 0;
    let drafts = 0;
    let disabled = 0;
    let uncategorized = 0;

    for (const wf of workflows) {
        if (!wf.IsUnpublishedDraft && wf.Status === 'Active') active++;
        if (IsWorkflowDraftItem(wf)) drafts++;
        if (!wf.IsUnpublishedDraft && wf.Status === 'Disabled') disabled++;

        if (wf.CategoryID) {
            const key = NormalizeUUID(wf.CategoryID);
            directCountByCategory.set(key, (directCountByCategory.get(key) ?? 0) + 1);
        } else {
            uncategorized++;
        }
    }

    const byId = new Map<string, { ID: string; Name: string; ParentID: string | null }>();
    for (const cat of categories) {
        byId.set(NormalizeUUID(cat.ID), {
            ID: cat.ID,
            Name: cat.Name,
            ParentID: cat.ParentID ?? null,
        });
    }

    for (const wf of workflows) {
        if (!wf.CategoryID) continue;
        const key = NormalizeUUID(wf.CategoryID);
        if (!byId.has(key)) {
            byId.set(key, { ID: wf.CategoryID, Name: wf.CategoryName ?? 'Category', ParentID: null });
        }
    }

    const allCats = [...byId.values()];
    const ordered: WorkflowCategoryNode[] = [];
    const visited = new Set<string>();
    const roots = allCats
        .filter((c) => !c.ParentID || !byId.has(NormalizeUUID(c.ParentID)))
        .sort((a, b) => a.Name.localeCompare(b.Name));

    const visit = (cat: { ID: string; Name: string; ParentID: string | null }, depth: number): void => {
        const key = NormalizeUUID(cat.ID);
        if (visited.has(key)) return;
        visited.add(key);

        const direct = directCountByCategory.get(key) ?? 0;
        const subtreeKeys = CollectDescendantCategoryKeys(cat.ID, allCats);
        let rolledUp = 0;
        for (const subKey of subtreeKeys) {
            rolledUp += directCountByCategory.get(subKey) ?? 0;
        }

        if (rolledUp > 0) {
            ordered.push({
                ID: cat.ID,
                Name: cat.Name,
                ParentID: cat.ParentID,
                Depth: depth,
                Count: rolledUp,
                DirectCount: direct,
            });
        }

        const children = allCats
            .filter((child) => child.ParentID && NormalizeUUID(child.ParentID) === key)
            .sort((a, b) => a.Name.localeCompare(b.Name));
        for (const child of children) {
            visit(child, depth + 1);
        }
    };

    for (const root of roots) {
        visit(root, 0);
    }

    return {
        All: workflows.length,
        Active: active,
        Drafts: drafts,
        Disabled: disabled,
        Uncategorized: uncategorized,
        Categories: ordered,
    };
}

export function IsFolderAvailable(folder: string, summary: WorkflowFolderSummary): boolean {
    if (folder === 'all' || folder === 'status:Active' || folder === 'status:Drafts' || folder === 'status:Disabled') {
        return true;
    }
    if (folder === 'category:uncategorized') {
        return summary.Uncategorized > 0;
    }
    if (folder.startsWith('category:')) {
        const targetId = folder.slice('category:'.length);
        return summary.Categories.some((c) => UUIDsEqual(c.ID, targetId));
    }
    return false;
}

export function FilterAndSortWorkflows(
    workflows: readonly WorkflowListItem[],
    query: WorkflowCatalogQuery,
): WorkflowListItem[] {
    const q = query.SearchText.trim().toLowerCase();
    const statusFilter = String(query.FilterValues['status'] ?? 'all');
    const triggerFilter = String(query.FilterValues['trigger'] ?? 'all');
    const featureFilter = String(query.FilterValues['feature'] ?? 'all');
    const folder = query.Folder || 'all';
    const matchingCategories = folder.startsWith('category:') && folder !== 'category:uncategorized'
        ? CollectDescendantCategoryKeys(folder.slice('category:'.length), query.Categories ?? [])
        : null;

    const filtered = workflows.filter((w) => {
        if (!matchesFolder(w, folder, matchingCategories)) return false;
        if (q) {
            const hay = `${w.Name} ${w.Description ?? ''} ${w.TriggerSummary} ${w.CategoryName ?? ''}`.toLowerCase();
            if (!hay.includes(q)) return false;
        }
        if (statusFilter !== 'all' && w.Status !== statusFilter) return false;
        if (triggerFilter !== 'all' && w.TriggerKind !== triggerFilter && !(triggerFilter === 'event' && w.HasEventTrigger)) return false;
        if (featureFilter === 'human' && !w.HasHumanStep) return false;
        if (featureFilter === 'loop' && !w.HasLoop) return false;
        return true;
    });

    const dir = query.SortDesc ? -1 : 1;
    return [...filtered].sort((a, b) => compareWorkflows(a, b, query.SortBy, dir));
}

function matchesFolder(
    item: WorkflowListItem,
    folder: string,
    matchingCategories: ReadonlySet<string> | null,
): boolean {
    if (folder === 'all') return true;
    if (folder === 'status:Active') return !item.IsUnpublishedDraft && item.Status === 'Active';
    if (folder === 'status:Drafts') return IsWorkflowDraftItem(item);
    if (folder === 'status:Disabled') return !item.IsUnpublishedDraft && item.Status === 'Disabled';
    if (folder === 'category:uncategorized') return !item.CategoryID;
    if (matchingCategories) {
        return !!item.CategoryID && matchingCategories.has(NormalizeUUID(item.CategoryID));
    }
    return true;
}

function compareWorkflows(
    a: WorkflowListItem,
    b: WorkflowListItem,
    sortBy: WorkflowCatalogSortField,
    dir: number,
): number {
    switch (sortBy) {
        case 'name':
            return a.Name.localeCompare(b.Name) * dir;
        case 'steps':
            return ((a.StepCount ?? 0) - (b.StepCount ?? 0)) * dir || a.Name.localeCompare(b.Name);
        case 'status':
            return a.Status.localeCompare(b.Status) * dir || a.Name.localeCompare(b.Name);
        case 'updated':
        default: {
            const ta = a.UpdatedAt ? new Date(a.UpdatedAt).getTime() : 0;
            const tb = b.UpdatedAt ? new Date(b.UpdatedAt).getTime() : 0;
            if (ta === tb) return a.Name.localeCompare(b.Name);
            return (ta - tb) * dir;
        }
    }
}
