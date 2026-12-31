/**
 * @fileoverview Pure, unit-testable helpers for the Pages dashboard's agent context + tools.
 *
 * Free of Angular / component dependencies so the context shape can be tested in isolation. The
 * component ({@link PagesResourceComponent}) supplies a plain snapshot of its state and
 * {@link BuildPagesAgentContext} shapes it into the flat object passed to
 * `NavigationService.SetAgentContext` (async chat agent + realtime co-agent).
 *
 * 🚨 SAFETY BOUNDARY 🚨
 * The Pages surface exposes ONLY navigation / select / preview / refresh tools to the agent, plus
 * opening the (unsaved) New Page form. DELIBERATELY NOT exposed — these stay human-driven in the UI:
 * publishing a version (makes content public), saving drafts, creating/saving a page, and any
 * `MJ: Page Domains` write (hostnames, verification tokens, redirects, headers, status). The context
 * carries only page names/slugs/statuses, counts and UI state — never spec bodies, verification
 * tokens, or response-header values.
 */
import type { MJPageEntity, MJPageVersionEntity } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';

/** Upper bound on page names published to the agent; a companion total reports truncation. */
export const PAGES_AGENT_NAME_LIST_CAP = 25;

/** Panels the workspace can show (mirrors `PagesWorkspacePanel` from `@memberjunction/ng-pages`). */
export const PAGES_AGENT_PANELS = ['compose', 'versions', 'domains', 'settings'] as const;

/** Minimal page shape the helpers operate on (field types derived from the entity). */
export interface PageSummaryRow {
    ID: MJPageEntity['ID'];
    Name: MJPageEntity['Name'];
    Slug: MJPageEntity['Slug'];
    Status: MJPageEntity['Status'];
}

/** State snapshot the dashboard passes to the context builder. */
export interface PagesAgentState {
    ActivePanel: string;
    /** The page the workspace actually shows (its accepted selection). */
    SelectedPageID: string | null;
    /** A requested page held back by the unsaved-changes prompt (not yet shown). */
    PendingPageID?: string | null;
    Pages: PageSummaryRow[];
    WorkingVersionNumber: MJPageVersionEntity['VersionNumber'] | null;
    WorkingVersionStatus: MJPageVersionEntity['Status'] | null;
    HasUnsavedChanges: boolean;
    ValidationErrorCount: number;
    PreviewVariantKey: string | null;
    AvailableVariantKeys: string[];
    PreviewMode: string;
    IsPublishing: boolean;
}

/** Result of resolving a page reference supplied by the agent. */
export type PageResolution = { Ok: true; Page: PageSummaryRow } | { Ok: false; Error: string };

/** Bounded, secret-free context published via `SetAgentContext`. */
export function BuildPagesAgentContext(state: PagesAgentState): Record<string, unknown> {
    const selected = state.SelectedPageID ? (state.Pages.find((p) => UUIDsEqual(p.ID, state.SelectedPageID)) ?? null) : null;
    const pendingID = state.PendingPageID ?? null;
    const pending = pendingID ? (state.Pages.find((p) => UUIDsEqual(p.ID, pendingID)) ?? null) : null;
    const names = state.Pages.map((p) => p.Name).filter((n) => !!n);
    const bounded = names.slice(0, PAGES_AGENT_NAME_LIST_CAP);
    const context: Record<string, unknown> = {
        Surface: 'Pages',
        ActivePanel: state.ActivePanel,
        TotalPageCount: state.Pages.length,
        SelectedPageID: selected?.ID ?? null,
        SelectedPageName: selected?.Name ?? null,
        SelectedPageSlug: selected?.Slug ?? null,
        SelectedPageStatus: selected?.Status ?? null,
        PendingPageID: pending?.ID ?? pendingID,
        PendingPageName: pending?.Name ?? null,
        WorkingVersionNumber: state.WorkingVersionNumber,
        WorkingVersionStatus: state.WorkingVersionStatus,
        HasUnsavedChanges: state.HasUnsavedChanges,
        ValidationErrorCount: state.ValidationErrorCount,
        PreviewVariantKey: state.PreviewVariantKey,
        AvailableVariantKeys: state.AvailableVariantKeys,
        PreviewMode: state.PreviewMode,
        IsPublishing: state.IsPublishing,
        VisiblePageNames: bounded,
    };
    if (names.length > bounded.length) {
        context['VisiblePageNamesTruncated'] = true;
        context['VisiblePageNamesTotal'] = names.length;
    }
    return context;
}

/** Tolerant page resolver: exact ID → exact slug → exact name → unique partial name (case-insensitive). */
export function ResolvePageByIDOrName(pages: PageSummaryRow[], ref: string): PageResolution {
    const needle = ref.trim().toLowerCase();
    if (!needle) {
        return { Ok: false, Error: `Provide the page's ID, slug or name. ${availablePages(pages)}` };
    }
    const exact = pages.find((p) => UUIDsEqual(p.ID, needle) || p.Slug?.toLowerCase() === needle || p.Name?.toLowerCase() === needle);
    if (exact) {
        return { Ok: true, Page: exact };
    }
    const contains = pages.filter((p) => (p.Name ?? '').toLowerCase().includes(needle));
    if (contains.length === 1) {
        return { Ok: true, Page: contains[0] };
    }
    if (contains.length > 1) {
        const list = contains.slice(0, PAGES_AGENT_NAME_LIST_CAP).map((p) => p.Name).join(', ');
        return { Ok: false, Error: `'${ref}' matches multiple pages: ${list}. Be more specific.` };
    }
    return { Ok: false, Error: `No page matches '${ref}'. ${availablePages(pages)}` };
}

/** True when the value names a workspace panel. */
export function IsPagesAgentPanel(value: string): value is (typeof PAGES_AGENT_PANELS)[number] {
    return PAGES_AGENT_PANELS.some((p) => p === value);
}

function availablePages(pages: PageSummaryRow[]): string {
    if (!pages.length) {
        return 'There are no pages yet.';
    }
    return `Available: ${pages.slice(0, PAGES_AGENT_NAME_LIST_CAP).map((p) => p.Name).join(', ')}.`;
}
