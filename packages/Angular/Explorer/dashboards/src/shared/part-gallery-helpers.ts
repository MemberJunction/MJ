import { OrdinalCompare } from '@memberjunction/global';
import type { MJDashboardPartTypeEntity } from '@memberjunction/core-entities';
import {
    COMPILED_WIDGET_CLASS_KEY,
    COMPONENT_NAME_KEY,
    COMPONENT_NAMESPACE_KEY,
    COMPONENT_VERSION_KEY,
    DRIVER_CLASS_KEY,
    type PanelConfig,
    type WidgetDiscoveryMetadata,
} from '@memberjunction/ng-dashboard-viewer';

/** Special app-filter pill key representing all available parts across all applications and Data & Views. */
export const PART_GALLERY_APP_ALL = '__all__';

/** Special app-filter pill key representing built-in Data & Views parts (`Entity View`, `Saved Query`, `AI Artifact`, `Web Page`). */
export const PART_GALLERY_APP_DATA_VIEWS = '__data_views__';

/** Special app-filter pill key representing global/custom parts with no owning `ApplicationID`. */
export const PART_GALLERY_APP_CUSTOM = '__custom__';

/** Advanced execution-kind filter for power users inside the collapsed Advanced Filters row. */
export type PartGalleryTypeFilter = 'all' | 'compiled-angular' | 'runtime-spec';

/** Canonical built-in `MJ: Dashboard Part Types.Name` values surfaced under the `Data & Views` pill. */
export type PartGalleryBuiltInPartTypeName = 'View' | 'Query' | 'Artifact' | 'WebURL';

/** Descriptor for one built-in `Data & Views` part card inside the Unified Part Gallery. */
export interface PartGalleryBuiltInPartItem {
    /** Canonical `MJ: Dashboard Part Types.Name` (`'View' | 'Query' | 'Artifact' | 'WebURL'`). */
    PartTypeName: PartGalleryBuiltInPartTypeName;
    /** Stable unique key for Angular `@for` tracking and `data-part-type` attributes. */
    Key: string;
    /** User-facing card title (`Entity View`, `Saved Query`, `AI Artifact`, `Web Page`). */
    Title: string;
    /** Concise description shown on the gallery card. */
    Description: string;
    /** Font Awesome Solid icon class (`fa-solid fa-...`). */
    Icon: string;
    /** Domain category badge label. */
    Category: string;
    /** Owning pill key (`PART_GALLERY_APP_DATA_VIEWS`). */
    AppKey: string;
    /** Owning pill label (`Data & Views`). */
    AppLabel: string;
    /** Owning pill icon class. */
    AppIcon: string;
}

/** Standard built-in `Data & Views` part definitions offered on BOTH Card Grid and Golden Layout canvases. */
const BUILT_IN_DATA_VIEW_DEFINITIONS: readonly PartGalleryBuiltInPartItem[] = [
    {
        PartTypeName: 'View',
        Key: 'builtin:view',
        Title: 'Entity View',
        Description: 'Display a saved entity view or browse all records of an entity.',
        Icon: 'fa-solid fa-table',
        Category: 'Data',
        AppKey: PART_GALLERY_APP_DATA_VIEWS,
        AppLabel: 'Data & Views',
        AppIcon: 'fa-solid fa-table-columns',
    },
    {
        PartTypeName: 'Query',
        Key: 'builtin:query',
        Title: 'Saved Query',
        Description: 'Run a saved SQL query with parameters and live results.',
        Icon: 'fa-solid fa-database',
        Category: 'Data',
        AppKey: PART_GALLERY_APP_DATA_VIEWS,
        AppLabel: 'Data & Views',
        AppIcon: 'fa-solid fa-table-columns',
    },
    {
        PartTypeName: 'Artifact',
        Key: 'builtin:artifact',
        Title: 'AI Artifact',
        Description: 'Embed a report, chart, or interactive artifact saved from Chat.',
        Icon: 'fa-solid fa-cube',
        Category: 'Artifacts',
        AppKey: PART_GALLERY_APP_DATA_VIEWS,
        AppLabel: 'Data & Views',
        AppIcon: 'fa-solid fa-table-columns',
    },
    {
        PartTypeName: 'WebURL',
        Key: 'builtin:weburl',
        Title: 'Web Page',
        Description: 'Embed an external web page or tool inside a sandboxed frame.',
        Icon: 'fa-solid fa-globe',
        Category: 'Embed',
        AppKey: PART_GALLERY_APP_DATA_VIEWS,
        AppLabel: 'Data & Views',
        AppIcon: 'fa-solid fa-table-columns',
    },
];

/**
 * Returns the built-in `Data & Views` gallery cards (`Entity View`, `Saved Query`, `AI Artifact`, `Web Page`),
 * filtered to active `MJ: Dashboard Part Types` when `partTypes` are provided.
 */
export function BuildBuiltInDataViewGalleryItems(
    partTypes?: readonly MJDashboardPartTypeEntity[],
): PartGalleryBuiltInPartItem[] {
    if (!partTypes || partTypes.length === 0) {
        return BUILT_IN_DATA_VIEW_DEFINITIONS.map(item => ({ ...item }));
    }
    const activeNames = new Set(
        partTypes
            .filter(pt => pt.IsActive !== false)
            .map(pt => pt.Name.trim().toLowerCase()),
    );
    const filtered = BUILT_IN_DATA_VIEW_DEFINITIONS.filter(item =>
        activeNames.has(item.PartTypeName.toLowerCase()),
    );
    return (filtered.length > 0 ? filtered : BUILT_IN_DATA_VIEW_DEFINITIONS).map(item => ({ ...item }));
}

/** Checks whether a built-in `Data & Views` card matches the selected app pill, execution filter, and search query. */
export function MatchesDataViewGalleryFilters(
    item: PartGalleryBuiltInPartItem,
    selectedAppKey: string,
    kindFilter: PartGalleryTypeFilter,
    searchQuery: string,
): boolean {
    if (selectedAppKey !== PART_GALLERY_APP_ALL && selectedAppKey !== PART_GALLERY_APP_DATA_VIEWS) {
        return false;
    }
    // When the user explicitly narrows to Compiled or Runtime components in Advanced filters, hide non-Component built-ins.
    if (kindFilter !== 'all') {
        return false;
    }
    const normalizedQuery = searchQuery.trim().toLowerCase();
    if (!normalizedQuery) {
        return true;
    }
    const haystack = [
        item.Title,
        item.PartTypeName,
        item.Description,
        item.Category,
        item.AppLabel,
        'data views built-in',
    ]
        .join(' ')
        .toLowerCase();
    return haystack.includes(normalizedQuery);
}

/** Returns true when a discovered component part declares at least one required property without a `defaultValue`. */
export function HasRequiredPropsWithoutDefaults(widget: WidgetDiscoveryMetadata): boolean {
    return (widget.Properties ?? []).some(prop => prop.required === true && prop.defaultValue === undefined);
}

/**
 * Builds a canonical `PanelConfig` (`type: 'Component'`) for a discovered App/Custom part
 * (Compiled Angular `DriverClass` or Runtime `ComponentSpec`), suitable for both Golden Layout
 * and Card Grid canvases.
 */
export function BuildComponentPanelConfigFromWidget(widget: WidgetDiscoveryMetadata): PanelConfig {
    if (widget.Kind === 'compiled-angular') {
        const driverClass = (widget.CompiledWidgetClassName ?? widget.Name).trim();
        return {
            type: 'Component',
            [COMPILED_WIDGET_CLASS_KEY]: driverClass,
            [DRIVER_CLASS_KEY]: driverClass,
        };
    }
    return {
        type: 'Component',
        [COMPONENT_NAME_KEY]: widget.Name.trim(),
        ...(widget.Namespace?.trim() ? { [COMPONENT_NAMESPACE_KEY]: widget.Namespace.trim() } : {}),
        ...(widget.Version?.trim() ? { [COMPONENT_VERSION_KEY]: widget.Version.trim() } : {}),
    };
}

/** Filter pill representing `All`, `Data & Views`, one owning Application, or `Custom` in the Part Gallery. */
export interface PartGalleryAppPill {
    /** Stable key: `PART_GALLERY_APP_ALL`, `PART_GALLERY_APP_DATA_VIEWS`, lowercased app name/ID, or `PART_GALLERY_APP_CUSTOM`. */
    Key: string;
    /** User-facing pill label (`All`, `Data & Views`, application name, or `Custom`). */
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
 * Builds the ordered list of Application filter pills for the Unified Part Gallery:
 * `All` first, followed by `Data & Views` (when `dataViewCount > 0`), followed by each owning
 * application sorted alphabetically with its real icon & count, followed by `Custom` when any
 * parts have `ApplicationID == null`.
 */
export function BuildPartGalleryAppPills(
    widgets: readonly WidgetDiscoveryMetadata[],
    dataViewCount = 0,
): PartGalleryAppPill[] {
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
            Count: widgets.length + dataViewCount,
        },
    ];

    if (dataViewCount > 0) {
        pills.push({
            Key: PART_GALLERY_APP_DATA_VIEWS,
            Label: 'Data & Views',
            Icon: 'fa-solid fa-table-columns',
            Color: null,
            Count: dataViewCount,
        });
    }

    pills.push(...sortedApps);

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
