import { describe, expect, it, vi } from 'vitest';
import { RunView, type RunViewParams } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import type { ComponentSpec } from '@memberjunction/interactive-component-types';
import { CreateFakeProvider } from '@memberjunction/ng-test-utils';
import { BaseDashboardPart } from '../../parts/base-dashboard-part';
import {
    BuildWidgetDiscoveryFromCompiledClass,
    BuildWidgetDiscoveryFromSpec,
    DiscoverPluggableWidgets,
    WidgetDiscoveryMetadata,
} from '../widget-discovery';

abstract class TestWidgetDiscoveryBase {}

@RegisterClass(TestWidgetDiscoveryBase, 'AlphaHomeCompiledWidget')
class AlphaHomeCompiledWidget extends TestWidgetDiscoveryBase {
    public static readonly WidgetDiscoveryMetadata: WidgetDiscoveryMetadata = BuildWidgetDiscoveryFromCompiledClass(
        'AlphaHomeCompiledWidget',
        {
            Title: 'Alpha Home Widget',
            Description: 'Compiled Angular widget available on home and dashboard',
            Icon: 'fa-solid fa-bolt',
            SupportedSurfaces: ['home', 'dashboard'],
            DefaultSizeClass: 'md',
            DefaultColSpan: 6,
            DefaultRowSpan: 2,
        },
    );
}

@RegisterClass(TestWidgetDiscoveryBase, 'TrayOnlyCompiledWidget')
class TrayOnlyCompiledWidget extends TestWidgetDiscoveryBase {
    public static readonly WidgetDiscoveryMetadata: WidgetDiscoveryMetadata = BuildWidgetDiscoveryFromCompiledClass(
        'TrayOnlyCompiledWidget',
        {
            Title: 'Tray Only Widget',
            Description: 'Should be filtered out on home surface',
            SupportedSurfaces: ['tray'],
        },
    );
}

@RegisterClass(TestWidgetDiscoveryBase, 'AlphaHomeCompiledWidget')
class DuplicateAlphaCompiledWidget extends TestWidgetDiscoveryBase {
    public static readonly WidgetDiscoveryMetadata: WidgetDiscoveryMetadata = BuildWidgetDiscoveryFromCompiledClass(
        'AlphaHomeCompiledWidget',
        {
            Title: 'Alpha Home Widget',
            SupportedSurfaces: ['home'],
        },
    );
}

void AlphaHomeCompiledWidget;
void TrayOnlyCompiledWidget;
void DuplicateAlphaCompiledWidget;
void BaseDashboardPart;

function makeSpec(overrides: Partial<ComponentSpec> = {}): ComponentSpec {
    return {
        name: 'DefaultWidget',
        title: 'Default Widget',
        description: 'Widget description',
        type: 'widget',
        componentRole: 'widget',
        language: 'tsx',
        location: 'embedded',
        code: 'export default () => null;',
        functionalRequirements: '',
        technicalDesign: '',
        exampleUsage: '',
        ...overrides,
    };
}

describe('DiscoverPluggableWidgets', () => {
    it('combines matching ClassFactory compiled widgets and Published+Approved MJ: Components Widget specs sorted and deduplicated', async () => {
        const capturedParams: RunViewParams[] = [];
        const provider = CreateFakeProvider({
            runViewResults: (params: RunViewParams) => {
                capturedParams.push(params);
                return [
                    {
                        ID: 'comp-tsx-v2',
                        Name: 'RevenuePulse',
                        Namespace: 'crm',
                        Version: '2.0.0',
                        VersionSequence: 2,
                        Title: 'Zebra Revenue Pulse',
                        Description: 'Tracks quarterly pipeline',
                        Type: 'Widget',
                        Status: 'Published',
                        ApprovalStatus: 'Approved',
                        Specification: JSON.stringify(makeSpec({
                            name: 'RevenuePulse',
                            namespace: 'crm',
                            version: '2.0.0',
                            title: 'Zebra Revenue Pulse',
                            description: 'Tracks quarterly pipeline',
                            language: 'tsx',
                        })),
                    },
                    {
                        ID: 'comp-tsx-v1',
                        Name: 'RevenuePulse',
                        Namespace: 'crm',
                        Version: '1.0.0',
                        VersionSequence: 1,
                        Title: 'Zebra Revenue Pulse (Old)',
                        Description: 'Older version should be deduplicated',
                        Type: 'Widget',
                        Status: 'Published',
                        ApprovalStatus: 'Approved',
                        Specification: JSON.stringify(makeSpec({
                            name: 'RevenuePulse',
                            namespace: 'crm',
                            version: '1.0.0',
                            title: 'Zebra Revenue Pulse (Old)',
                            language: 'tsx',
                        })),
                    },
                    {
                        ID: 'comp-jsx-1',
                        Name: 'CustomerNotes',
                        Namespace: 'support',
                        Version: '1.0.0',
                        VersionSequence: 1,
                        Title: 'Beta Customer Notes',
                        Description: 'Legacy JSX widget',
                        Type: 'Widget',
                        Status: 'Published',
                        ApprovalStatus: 'Approved',
                        Specification: JSON.stringify(makeSpec({
                            name: 'CustomerNotes',
                            namespace: 'support',
                            version: '1.0.0',
                            title: 'Beta Customer Notes',
                            description: 'Legacy JSX widget',
                            language: undefined, // legacy JSX defaults to 'jsx'
                        })),
                    },
                    {
                        ID: 'comp-bad-json',
                        Name: 'CorruptWidget',
                        Type: 'Widget',
                        Status: 'Published',
                        ApprovalStatus: 'Approved',
                        Specification: '{not-valid-json',
                    },
                ];
            },
        });

        const widgets = await DiscoverPluggableWidgets(provider, 'home', {
            BaseClass: TestWidgetDiscoveryBase,
        });

        // Verify batched RunView query parameters
        expect(capturedParams).toHaveLength(1);
        expect(capturedParams[0].EntityName).toBe('MJ: Components');
        expect(capturedParams[0].ResultType).toBe('simple');
        expect(capturedParams[0].ExtraFilter).toBe("Status = 'Published' AND ApprovalStatus = 'Approved' AND Type = 'Widget'");
        expect(capturedParams[0].OrderBy).toBe('Name ASC, VersionSequence DESC');

        // TrayOnlyCompiledWidget excluded; duplicates removed; sorted alphabetically by Title
        expect(widgets.map(w => w.WidgetId)).toEqual([
            'AlphaHomeCompiledWidget',
            'support/CustomerNotes',
            'crm/RevenuePulse',
        ]);
        expect(widgets[0].Kind).toBe('compiled-angular');
        expect(widgets[1].Kind).toBe('runtime-spec');
        expect(widgets[1].Language).toBe('jsx');
        expect(widgets[2].Kind).toBe('runtime-spec');
        expect(widgets[2].Language).toBe('tsx');
        expect(widgets[2].Version).toBe('2.0.0');
        expect(widgets[2].ApprovalStatus).toBe('Approved');
    });

    it('gracefully returns compiled widgets when RunView fails or throws', async () => {
        const provider = CreateFakeProvider({});
        const rvProvider = RunView.FromMetadataProvider(provider);
        vi.spyOn(rvProvider, 'RunView').mockResolvedValue({
            Success: false,
            Results: [],
            RowCount: 0,
            TotalRowCount: 0,
            ExecutionTime: 0,
            ErrorMessage: 'Simulated server failure',
        });

        const widgets = await DiscoverPluggableWidgets(provider, 'home', {
            BaseClass: TestWidgetDiscoveryBase,
        });
        expect(widgets.map(w => w.WidgetId)).toEqual(['AlphaHomeCompiledWidget']);
    });

    it('BuildWidgetDiscoveryFromSpec tags language cleanly as tsx or jsx', () => {
        const tsxMeta = BuildWidgetDiscoveryFromSpec(makeSpec({ name: 'TsxCard', language: 'tsx' }));
        const jsxMeta = BuildWidgetDiscoveryFromSpec(makeSpec({ name: 'JsxCard', language: undefined }));
        expect(tsxMeta.Language).toBe('tsx');
        expect(jsxMeta.Language).toBe('jsx');
    });

    it('extracts strongly typed ComponentProperty descriptors from MJ: Components Specification JSON', async () => {
        const provider = CreateFakeProvider({
            runViewResults: () => [
                {
                    ID: 'comp-with-props',
                    Name: 'MetricsTicker',
                    Namespace: 'analytics',
                    Version: '1.0.0',
                    VersionSequence: 1,
                    Title: 'Metrics Ticker',
                    Type: 'Widget',
                    Status: 'Published',
                    ApprovalStatus: 'Approved',
                    Specification: JSON.stringify({
                        name: 'MetricsTicker',
                        namespace: 'analytics',
                        version: '1.0.0',
                        title: 'Metrics Ticker',
                        language: 'tsx',
                        properties: [
                            { name: 'limit', type: 'number', description: 'Row limit', required: true, defaultValue: 10 },
                            { name: '', type: 'string' },
                        ],
                    }),
                },
            ],
        });

        const widgets = await DiscoverPluggableWidgets(provider, 'home', {
            BaseClass: TestWidgetDiscoveryBase,
        });
        const discovered = widgets.find(w => w.WidgetId === 'analytics/MetricsTicker');
        expect(discovered?.Properties).toEqual([
            { name: 'limit', type: 'number', description: 'Row limit', required: true, defaultValue: 10 },
        ]);
    });

    it('maps Compiled DB rows including unloaded lazy-app parts, enriches Application metadata, and lets DB take precedence over ClassFactory fallback', async () => {
        const homeAppId = '5D0419BD-21AE-44DD-BC87-DCE0819860F5';
        const crmAppId = '11111111-2222-3333-4444-555555555555';
        const provider = CreateFakeProvider({
            runViewResults: () => [
                {
                    ID: 'comp-compiled-loaded',
                    Name: 'AlphaHomeCompiledWidget',
                    Namespace: 'MJ/Home',
                    Version: '1.0.0',
                    VersionSequence: 1,
                    Title: 'Alpha Home Widget',
                    Description: 'DB-enriched compiled widget',
                    Type: 'Widget',
                    Status: 'Published',
                    ApprovalStatus: 'Approved',
                    ExecutionMode: 'Compiled',
                    ApplicationID: homeAppId,
                    DriverClass: 'AlphaHomeCompiledWidget',
                    Icon: 'fa-solid fa-house',
                    Category: 'Workspace',
                    SupportedSurfaces: 'home,dashboard',
                    Specification: JSON.stringify({
                        name: 'AlphaHomeCompiledWidget',
                        driverClass: 'AlphaHomeCompiledWidget',
                        defaultColSpan: 12,
                        selfHeaded: true,
                        supportedSurfaces: ['home', 'dashboard'],
                    }),
                },
                {
                    ID: 'comp-compiled-lazy',
                    Name: 'LazyCrmPipelineWidget',
                    Namespace: 'CRM/Widgets',
                    Version: '1.0.0',
                    VersionSequence: 1,
                    Title: 'CRM Pipeline Health',
                    Description: 'Compiled widget from an unloaded lazy application chunk',
                    Type: 'Widget',
                    Status: 'Published',
                    ApprovalStatus: 'Approved',
                    ExecutionMode: 'Compiled',
                    ApplicationID: crmAppId,
                    DriverClass: 'LazyCrmPipelineWidget',
                    Icon: 'fa-solid fa-funnel-dollar',
                    Category: 'Sales',
                    SupportedSurfaces: 'home,dashboard',
                    Specification: JSON.stringify({
                        name: 'LazyCrmPipelineWidget',
                        driverClass: 'LazyCrmPipelineWidget',
                        defaultColSpan: 6,
                        supportedSurfaces: ['home', 'dashboard'],
                    }),
                },
            ],
        });

        Object.defineProperty(provider, 'Applications', {
            value: [
                { ID: homeAppId, Name: 'Home', Icon: 'fa-solid fa-home', Color: '#2196f3', Status: 'Active' },
                { ID: crmAppId, Name: 'CRM', Icon: 'fa-solid fa-handshake', Color: '#009688', Status: 'Active' },
            ],
            configurable: true,
        });

        const widgets = await DiscoverPluggableWidgets(provider, 'home', {
            BaseClass: TestWidgetDiscoveryBase,
            AccessibleApplicationIDs: [homeAppId, crmAppId],
        });

        const alpha = widgets.find(w => w.WidgetId === 'AlphaHomeCompiledWidget');
        expect(alpha).toBeDefined();
        expect(alpha?.Kind).toBe('compiled-angular');
        expect(alpha?.ApplicationID).toBe(homeAppId);
        expect(alpha?.ApplicationName).toBe('Home');
        expect(alpha?.ApplicationIcon).toBe('fa-solid fa-home');
        expect(alpha?.ApplicationColor).toBe('#2196f3');
        expect(alpha?.Category).toBe('Workspace');
        expect(alpha?.Icon).toBe('fa-solid fa-house');
        expect(alpha?.DefaultColSpan).toBe(12);
        expect(alpha?.SelfHeaded).toBe(true);

        const lazyCrm = widgets.find(w => w.WidgetId === 'LazyCrmPipelineWidget');
        expect(lazyCrm).toBeDefined();
        expect(lazyCrm?.Kind).toBe('compiled-angular');
        expect(lazyCrm?.CompiledWidgetClassName).toBe('LazyCrmPipelineWidget');
        expect(lazyCrm?.ApplicationName).toBe('CRM');
        expect(lazyCrm?.ApplicationIcon).toBe('fa-solid fa-handshake');
        expect(lazyCrm?.Category).toBe('Sales');
    });

    it('filters out parts belonging to unauthorized applications while always preserving global parts and blocking ClassFactory fallback leaks', async () => {
        const homeAppId = '5D0419BD-21AE-44DD-BC87-DCE0819860F5';
        const restrictedAppId = '99999999-8888-7777-6666-555555555555';
        const provider = CreateFakeProvider({
            runViewResults: () => [
                {
                    ID: 'comp-restricted-compiled',
                    Name: 'AlphaHomeCompiledWidget',
                    Version: '1.0.0',
                    VersionSequence: 1,
                    Title: 'Restricted Alpha',
                    Type: 'Widget',
                    Status: 'Published',
                    ApprovalStatus: 'Approved',
                    ExecutionMode: 'Compiled',
                    ApplicationID: restrictedAppId,
                    DriverClass: 'AlphaHomeCompiledWidget',
                    SupportedSurfaces: 'home,dashboard',
                },
                {
                    ID: 'comp-global-runtime',
                    Name: 'GlobalQuickNote',
                    Namespace: 'Custom',
                    Version: '1.0.0',
                    VersionSequence: 1,
                    Title: 'Global Quick Note',
                    Type: 'Widget',
                    Status: 'Published',
                    ApprovalStatus: 'Approved',
                    ExecutionMode: 'Runtime',
                    ApplicationID: null,
                    SupportedSurfaces: 'home,dashboard',
                    Specification: JSON.stringify(makeSpec({
                        name: 'GlobalQuickNote',
                        namespace: 'Custom',
                        title: 'Global Quick Note',
                    })),
                },
            ],
        });

        const widgets = await DiscoverPluggableWidgets(provider, 'home', {
            BaseClass: TestWidgetDiscoveryBase,
            AccessibleApplicationIDs: [homeAppId],
        });

        // Restricted compiled widget must be excluded AND not leak back via ClassFactory fallback
        expect(widgets.find(w => w.WidgetId === 'AlphaHomeCompiledWidget')).toBeUndefined();
        // Global runtime part (ApplicationID == null) must always be included
        expect(widgets.find(w => w.WidgetId === 'Custom/GlobalQuickNote')).toBeDefined();
    });
});
