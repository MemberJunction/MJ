import { OrdinalCompare } from '@memberjunction/global';
import type { WidgetDiscoveryMetadata } from '@memberjunction/ng-dashboard-viewer';

/** Special app-filter pill key representing all available parts across all applications. */
export const PART_GALLERY_APP_ALL = '__all__';

/** Special app-filter pill key representing global/custom parts with no owning `ApplicationID`. */
export const PART_GALLERY_APP_CUSTOM = '__custom__';

/** Advanced execution-kind filter for power users inside the collapsed Advanced Filters row. */
export type PartGalleryTypeFilter = 'all' | 'compiled-angular' | 'runtime-spec';

/** Filter pill representing `All`, one owning Application, or `Custom` in the Part Gallery. */
export interface PartGalleryAppPill {
    /** Stable key: `PART_GALLERY_APP_ALL`, lowercased application name/ID, or `PART_GALLERY_APP_CUSTOM`. */
    Key: string;
    /** User-facing pill label (`All`, application name, or `Custom`). */
    Label: string;
    /** Font Awesome Solid icon class (`fa-solid fa-...`). */
    Icon: string;
    /** Optional application accent color from `MJ: Applications.Color`. */
    Color: string | null;
    /** Number of discovered parts belonging to this pill. */
    Count: number;
}

/** Resolves the normalized application pill key for a discovered part. */
export function ResolvePartGalleryAppKey(widget: WidgetDiscoveryMetadata): string {
    const appName = widget.ApplicationName?.trim();
    if (appName) {
        return appName.toLowerCase();
    }
    const appId = widget.ApplicationID?.trim();
    if (appId) {
        return appId.toLowerCase();
    }
    return PART_GALLERY_APP_CUSTOM;
}

/** Resolves the user-facing application label (`ApplicationName` or `'Custom'`) for a part card badge. */
export function ResolvePartGalleryAppLabel(widget: WidgetDiscoveryMetadata): string {
    return widget.ApplicationName?.trim() || 'Custom';
}

/** Resolves the Font Awesome Solid icon class for a part card's application badge. */
export function ResolvePartGalleryAppIcon(widget: WidgetDiscoveryMetadata): string {
    if (widget.ApplicationIcon?.trim()) {
        return widget.ApplicationIcon.trim();
    }
    return widget.ApplicationName?.trim() ? 'fa-solid fa-layer-group' : 'fa-solid fa-puzzle-piece';
}

/**
 * Builds the ordered list of Application filter pills for the Part Gallery:
 * `All` first, followed by each owning application sorted alphabetically with its real icon & count,
 * followed by `Custom` when any parts have `ApplicationID == null`.
 */
export function BuildPartGalleryAppPills(widgets: readonly WidgetDiscoveryMetadata[]): PartGalleryAppPill[] {
    const appGroups = new Map<string, PartGalleryAppPill>();
    let customCount = 0;

    for (const widget of widgets) {
        const key = ResolvePartGalleryAppKey(widget);
        if (key === PART_GALLERY_APP_CUSTOM) {
            customCount++;
            continue;
        }
        const existing = appGroups.get(key);
        if (existing) {
            existing.Count++;
            if (!existing.Color && widget.ApplicationColor?.trim()) {
                existing.Color = widget.ApplicationColor.trim();
            }
        } else {
            appGroups.set(key, {
                Key: key,
                Label: ResolvePartGalleryAppLabel(widget),
                Icon: ResolvePartGalleryAppIcon(widget),
                Color: widget.ApplicationColor?.trim() || null,
                Count: 1,
            });
        }
    }

    const sortedApps = Array.from(appGroups.values()).sort((a, b) =>
        OrdinalCompare(a.Label.toLowerCase(), b.Label.toLowerCase()),
    );

    const pills: PartGalleryAppPill[] = [
        {
            Key: PART_GALLERY_APP_ALL,
            Label: 'All',
            Icon: 'fa-solid fa-cubes',
            Color: null,
            Count: widgets.length,
        },
        ...sortedApps,
    ];

    if (customCount > 0) {
        pills.push({
            Key: PART_GALLERY_APP_CUSTOM,
            Label: 'Custom',
            Icon: 'fa-solid fa-puzzle-piece',
            Color: null,
            Count: customCount,
        });
    }

    return pills;
}

/** Checks whether `widget` matches the selected app pill, optional execution-kind filter, and search query. */
export function MatchesPartGalleryFilters(
    widget: WidgetDiscoveryMetadata,
    selectedAppKey: string,
    kindFilter: PartGalleryTypeFilter,
    searchQuery: string,
): boolean {
    if (selectedAppKey !== PART_GALLERY_APP_ALL && ResolvePartGalleryAppKey(widget) !== selectedAppKey) {
        return false;
    }
    if (kindFilter !== 'all' && widget.Kind !== kindFilter) {
        return false;
    }
    const normalizedQuery = searchQuery.trim().toLowerCase();
    if (!normalizedQuery) {
        return true;
    }
    const kindToken = widget.Kind === 'compiled-angular'
        ? 'angular compiled'
        : `${widget.Language ?? 'jsx'} runtime`;
    const haystack = [
        widget.Title,
        widget.Name,
        widget.Description ?? '',
        widget.Namespace ?? '',
        widget.ApplicationName ?? 'Custom',
        widget.Category ?? '',
        kindToken,
    ]
        .join(' ')
        .toLowerCase();
    return haystack.includes(normalizedQuery);
}
