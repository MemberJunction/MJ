import '@angular/compiler';
import { describe, expect, it } from 'vitest';
import type { MJDashboardPartTypeEntity } from '@memberjunction/core-entities';
import type { WidgetDiscoveryMetadata } from '@memberjunction/ng-dashboard-viewer';
import {
    BuildBuiltInDataViewGalleryItems,
    BuildComponentPanelConfigFromWidget,
    BuildPartGalleryAppPills,
    HasRequiredPropsWithoutDefaults,
    MatchesDataViewGalleryFilters,
    PART_GALLERY_APP_ALL,
    PART_GALLERY_APP_CUSTOM,
    PART_GALLERY_APP_DATA_VIEWS,
} from './part-gallery-helpers';

function makeWidget(overrides: Partial<WidgetDiscoveryMetadata> = {}): WidgetDiscoveryMetadata {
    return {
        WidgetId: 'crm/RevenuePulse',
        Kind: 'compiled-angular',
        Name: 'RevenuePulse',
        Title: 'Revenue Pulse',
        Description: 'Live pipeline summary',
        Category: 'Sales',
        Icon: 'fa-solid fa-chart-line',
        ApplicationName: 'CRM',
        CompiledWidgetClassName: 'RevenuePulseWidget',
        DefaultColSpan: 6,
        DefaultRowSpan: 2,
        SupportedSurfaces: ['home', 'dashboard'],
        ...overrides,
    };
}

describe('part-gallery-helpers', () => {
    it('builds built-in Data & Views items from configured part types (or all 4 defaults when none passed)', () => {
        const defaultItems = BuildBuiltInDataViewGalleryItems([]);
        expect(defaultItems.map(i => i.PartTypeName)).toEqual(['View', 'Query', 'Artifact', 'WebURL']);
        expect(defaultItems.map(i => i.Title)).toEqual(['Entity View', 'Saved Query', 'AI Artifact', 'Web Page']);
        expect(defaultItems.every(i => i.AppKey === PART_GALLERY_APP_DATA_VIEWS)).toBe(true);

        const subset = BuildBuiltInDataViewGalleryItems([
            { ID: 'pt-q', Name: 'Query', Icon: 'fa-solid fa-database', SortOrder: 2 } as unknown as MJDashboardPartTypeEntity,
            { ID: 'pt-v', Name: 'View', Icon: 'fa-solid fa-table', SortOrder: 1 } as unknown as MJDashboardPartTypeEntity,
            { ID: 'pt-c', Name: 'Component', Icon: 'fa-solid fa-cube', SortOrder: 3 } as unknown as MJDashboardPartTypeEntity,
        ]);
        expect(subset.map(i => i.PartTypeName)).toEqual(['View', 'Query']);
    });

    it('orders App pills cleanly: All -> Data & Views -> alphabetical Apps -> Custom last', () => {
        const widgets: WidgetDiscoveryMetadata[] = [
            makeWidget({ WidgetId: 'w1', ApplicationName: 'Orders' }),
            makeWidget({ WidgetId: 'w2', ApplicationName: 'Accounting' }),
            makeWidget({ WidgetId: 'w3', ApplicationName: undefined }),
        ];

        const pills = BuildPartGalleryAppPills(widgets, 4);
        expect(pills.map(p => [p.Key, p.Label, p.Count])).toEqual([
            [PART_GALLERY_APP_ALL, 'All', 7],
            [PART_GALLERY_APP_DATA_VIEWS, 'Data & Views', 4],
            ['accounting', 'Accounting', 1],
            ['orders', 'Orders', 1],
            [PART_GALLERY_APP_CUSTOM, 'Custom', 1],
        ]);
    });

    it('filters Data & Views items cleanly by App pill, Advanced Compiled/Runtime filter, and search term', () => {
        const items = BuildBuiltInDataViewGalleryItems([]);
        const queryItem = items.find(i => i.PartTypeName === 'Query')!;

        expect(MatchesDataViewGalleryFilters(queryItem, PART_GALLERY_APP_ALL, 'all', '')).toBe(true);
        expect(MatchesDataViewGalleryFilters(queryItem, PART_GALLERY_APP_DATA_VIEWS, 'all', '')).toBe(true);
        expect(MatchesDataViewGalleryFilters(queryItem, 'crm', 'all', '')).toBe(false);
        expect(MatchesDataViewGalleryFilters(queryItem, PART_GALLERY_APP_ALL, 'all', 'query')).toBe(true);
        expect(MatchesDataViewGalleryFilters(queryItem, PART_GALLERY_APP_ALL, 'all', 'nonexistent')).toBe(false);
        expect(MatchesDataViewGalleryFilters(queryItem, PART_GALLERY_APP_ALL, 'compiled-angular', '')).toBe(false);
        expect(MatchesDataViewGalleryFilters(queryItem, PART_GALLERY_APP_ALL, 'runtime-spec', '')).toBe(false);
    });

    it('detects required properties without defaults and builds Golden Layout / Card Grid component panel configs', () => {
        const noReq = makeWidget({
            Properties: [
                { name: 'limit', type: 'number', required: false, description: 'Max rows' },
                { name: 'region', type: 'string', required: true, defaultValue: 'US', description: 'Region filter' },
            ],
        });
        expect(HasRequiredPropsWithoutDefaults(noReq)).toBe(false);

        const missingReq = makeWidget({
            Properties: [
                { name: 'accountId', type: 'string', required: true, description: 'Target account ID' },
            ],
        });
        expect(HasRequiredPropsWithoutDefaults(missingReq)).toBe(true);

        const compiledCfg = BuildComponentPanelConfigFromWidget(makeWidget({
            Kind: 'compiled-angular',
            CompiledWidgetClassName: 'HomePinnedShortcutsWidget',
            Name: 'HomePinnedShortcuts',
        }));
        expect(compiledCfg).toEqual({
            type: 'Component',
            compiledWidgetClassName: 'HomePinnedShortcutsWidget',
            driverClass: 'HomePinnedShortcutsWidget',
        });

        const runtimeCfg = BuildComponentPanelConfigFromWidget(makeWidget({
            Kind: 'runtime-spec',
            Name: 'RevenuePulse',
            Namespace: 'CRM/Widgets',
            Version: '1.2.0',
            CompiledWidgetClassName: undefined,
        }));
        expect(runtimeCfg).toEqual({
            type: 'Component',
            componentName: 'RevenuePulse',
            componentNamespace: 'CRM/Widgets',
            componentVersion: '1.2.0',
        });
    });
});
