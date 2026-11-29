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
});
