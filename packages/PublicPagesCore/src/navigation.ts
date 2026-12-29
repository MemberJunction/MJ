/**
 * @fileoverview Microsite navigation tree compilation from flat page rows (`ParentPageID` links).
 * @module @memberjunction/public-pages-core
 */
import { IsValidPageSlug } from './paths.js';

/** One page row fed to {@link BuildMicrositeNavigation}. */
export interface MicrositePageInput {
    ID: string;
    Slug: string;
    /** Link label (falls back to the slug). */
    Label?: string | null;
    ParentPageID?: string | null;
    /** Ascending sort key among siblings (falls back to label). */
    SortOrder?: number | null;
    /** Only published pages appear unless `IncludeUnpublished`. */
    IsPublished?: boolean;
}

/** One node of the compiled navigation tree. */
export interface MicrositeNavigationNode {
    ID: string;
    Label: string;
    Href: string;
    /** True for the current page. */
    Active: boolean;
    /** True when the current page is this node or a descendant. */
    InActiveTrail: boolean;
    Children: MicrositeNavigationNode[];
}

/** Options for {@link BuildMicrositeNavigation}. */
export interface MicrositeNavigationOptions {
    /** Path prefix for hrefs (default `/`; for example `/pages/` or `/p/`). */
    BasePath?: string;
    /** ID of the page being rendered (marks `Active` / `InActiveTrail`). */
    CurrentPageID?: string | null;
    /** Restrict the tree to descendants of this page (the microsite root itself becomes the first node). */
    RootPageID?: string | null;
    /** Include unpublished pages (editor previews). */
    IncludeUnpublished?: boolean;
    /** Compares two IDs (defaults to case-insensitive equality, safe across SQL Server/PostgreSQL casing). */
    IDsEqual?: (a: string | null | undefined, b: string | null | undefined) => boolean;
}

/** Deepest navigation level compiled (cycles and runaway trees stop here). */
export const MAX_NAVIGATION_DEPTH = 6; // UX limit: menus deeper than six levels are unusable and indicate a data cycle

const defaultIDsEqual = (a: string | null | undefined, b: string | null | undefined): boolean =>
    typeof a === 'string' && typeof b === 'string' && a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Compiles flat page rows into a sorted navigation tree. Cycles are broken (a page appears once),
 * pages with invalid slugs are skipped, and orphans whose parent is missing become top-level.
 */
export function BuildMicrositeNavigation(pages: readonly MicrositePageInput[], options: MicrositeNavigationOptions = {}): MicrositeNavigationNode[] {
    const equal = options.IDsEqual ?? defaultIDsEqual;
    const basePath = normalizeBasePath(options.BasePath);
    const visible = pages.filter((p) => IsValidPageSlug(p.Slug) && (options.IncludeUnpublished || p.IsPublished !== false));
    const placed = new Set<string>();
    const build = (parentID: string | null, depth: number): MicrositeNavigationNode[] => {
        if (depth > MAX_NAVIGATION_DEPTH) return [];
        const children = visible.filter((p) => (parentID === null ? isTopLevel(p, visible, equal) : equal(p.ParentPageID, parentID)));
        return sortPages(children)
            .filter((p) => !placed.has(p.ID.toLowerCase()) && (placed.add(p.ID.toLowerCase()), true))
            .map((p) => toNode(p, basePath, build(p.ID, depth + 1), options.CurrentPageID ?? null, equal));
    };
    if (options.RootPageID) {
        const root = visible.find((p) => equal(p.ID, options.RootPageID));
        if (!root) return [];
        placed.add(root.ID.toLowerCase());
        return [toNode(root, basePath, build(root.ID, 2), options.CurrentPageID ?? null, equal)];
    }
    return build(null, 1);
}

function isTopLevel(page: MicrositePageInput, all: readonly MicrositePageInput[], equal: NonNullable<MicrositeNavigationOptions['IDsEqual']>): boolean {
    return !page.ParentPageID || !all.some((p) => equal(p.ID, page.ParentPageID));
}

function sortPages(pages: MicrositePageInput[]): MicrositePageInput[] {
    return [...pages].sort((a, b) => {
        const ao = a.SortOrder ?? Number.MAX_SAFE_INTEGER;
        const bo = b.SortOrder ?? Number.MAX_SAFE_INTEGER;
        return ao !== bo ? ao - bo : (a.Label ?? a.Slug).localeCompare(b.Label ?? b.Slug);
    });
}

function toNode(
    page: MicrositePageInput,
    basePath: string,
    children: MicrositeNavigationNode[],
    currentID: string | null,
    equal: NonNullable<MicrositeNavigationOptions['IDsEqual']>,
): MicrositeNavigationNode {
    const active = currentID !== null && equal(page.ID, currentID);
    return {
        ID: page.ID,
        Label: (page.Label ?? '').trim() || page.Slug,
        Href: `${basePath}${page.Slug}`,
        Active: active,
        InActiveTrail: active || children.some((c) => c.InActiveTrail),
        Children: children,
    };
}

function normalizeBasePath(basePath: string | undefined): string {
    const value = (basePath ?? '/').trim();
    if (!value.startsWith('/') || value.startsWith('//')) return '/';
    return value.endsWith('/') ? value : `${value}/`;
}

/** Flattens a navigation tree to `{ Label, Href }` links (depth-first), for nav/footer blocks. */
export function FlattenMicrositeNavigation(nodes: readonly MicrositeNavigationNode[]): Array<{ Label: string; Href: string }> {
    return nodes.flatMap((n) => [{ Label: n.Label, Href: n.Href }, ...FlattenMicrositeNavigation(n.Children)]);
}
