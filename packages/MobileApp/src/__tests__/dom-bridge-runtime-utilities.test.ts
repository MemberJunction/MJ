import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ComponentSpec } from '@memberjunction/react-runtime';
import type { RunViewParams, RunViewResult } from '@memberjunction/core';
import { BaseEntity, Metadata } from '@memberjunction/core';
import { GraphQLDataProvider } from '@memberjunction/graphql-dataprovider';

// Mirror Metro's bundle-diet overrides for viewing-utilities.js and @memberjunction/ai-vectors-memory
// so this test exercises ServeDomBridgeRequest's real getUtilities() -> RuntimeUtilities.setupUtilities path
// under the exact stubbed module contract shipped in the Hermes bundle.
vi.mock('../../../React/runtime/dist/utilities/viewing-utilities.js', async () => {
    const { createRequire } = await import('node:module');
    const req = createRequire(import.meta.url);
    return req('../config/metro-stubs/viewing-utilities-stub.cjs') as Record<string, unknown>;
});

vi.mock('@memberjunction/ai-vectors-memory', async () => {
    const { createRequire } = await import('node:module');
    const req = createRequire(import.meta.url);
    return req('../config/metro-stubs/ai-vectors-memory-stub.cjs') as Record<string, unknown>;
});

vi.mock('expo-router', () => ({
    router: { push: vi.fn() },
}));

vi.mock('react-native-webview', () => ({
    WebView: 'WebView',
}));

vi.mock('react-native-svg', () => ({
    default: 'Svg',
    Svg: 'Svg',
    Circle: 'Circle',
    Path: 'Path',
    Polyline: 'Polyline',
    Rect: 'Rect',
}));

vi.mock('@/components/Icon', () => ({
    Icons: new Proxy({}, { get: () => () => null }),
}));

import { ServeDomBridgeRequest } from '@/interactive/dom-host/DomComponentHost';
import { BuildHostPage } from '@/interactive/dom-host/host-page';
import { SerializeNativeMessage, type InitMessage } from '@/interactive/dom-host/bridge-protocol';
import { CapturedData } from '@/interactive/captured-data';
import { ResolveMobileWidgetHostProps } from '@/interactive/widget-host-bridge';

function createBaseSpec(): ComponentSpec {
    return {
        name: 'DomBridgeRuntimeSpec',
        title: 'DOM Bridge Runtime Spec',
        description: 'Exercises unmocked RuntimeUtilities path under Metro stubs',
        type: 'report',
        location: 'embedded',
        componentRole: 'widget',
        code: 'export default function DomBridgeRuntimeSpec() { return null; }',
        functionalRequirements: 'Query metadata and views',
        technicalDesign: 'Minimal',
        exampleUsage: '<DomBridgeRuntimeSpec />',
    };
}

describe('ServeDomBridgeRequest under Metro stubbed viewing-utilities & vector contracts (P0-2)', () => {
    const originalMetadataProvider = Metadata.Provider;
    const originalBaseEntityProvider = BaseEntity.Provider;

    afterEach(() => {
        Metadata.Provider = originalMetadataProvider;
        BaseEntity.Provider = originalBaseEntityProvider;
    });

    it('serves md.Entities and rv.RunView without mocked context.Utilities using real RuntimeUtilities + Metro stubs', async () => {
        const provider = new GraphQLDataProvider();
        const mockEntities = [
            {
                Name: 'MJ: Dashboards',
                SchemaName: '__mj',
                BaseView: 'vwDashboards',
                Description: 'Dashboards entity',
                Fields: [
                    { Name: 'ID', CodeName: 'ID', Type: 'uniqueidentifier', TSType: 'string' },
                    { Name: 'Name', CodeName: 'Name', Type: 'nvarchar', TSType: 'string' },
                ],
            },
        ];

        Object.defineProperty(provider, 'Entities', {
            get: () => mockEntities,
            configurable: true,
        });

        const runViewSpy = vi.spyOn(provider, 'RunView').mockImplementation(
            async (_params: RunViewParams): Promise<RunViewResult> => ({
                Success: true,
                Results: [{ ID: 'dash-1', Name: 'Executive KPI' }],
                RowCount: 1,
                TotalRowCount: 1,
                ExecutionTime: 4,
                ErrorMessage: '',
                UserViewRunID: '',
            }),
        );

        Metadata.Provider = provider;
        BaseEntity.Provider = provider;

        const spec = createBaseSpec();
        const widgetHost = ResolveMobileWidgetHostProps(spec, undefined, {
            SavedUserSettings: {},
            OnNotify: () => {},
            OnSaveUserSettings: () => {},
        });
        const captured = new CapturedData();

        // Notice context.Utilities is intentionally omitted to exercise getUtilities() -> createRuntimeUtilities().buildUtilities()
        const entitiesResult = await ServeDomBridgeRequest('md.Entities', [], captured, {
            Spec: spec,
            WidgetHost: widgetHost,
        });
        expect(entitiesResult).toEqual([
            {
                Name: 'MJ: Dashboards',
                SchemaName: '__mj',
                BaseView: 'vwDashboards',
                Description: 'Dashboards entity',
            },
        ]);

        const viewResult = await ServeDomBridgeRequest(
            'rv.RunView',
            [{ EntityName: 'MJ: Dashboards', ResultType: 'simple' }],
            captured,
            {
                Spec: spec,
                WidgetHost: widgetHost,
            },
        );
        expect(runViewSpy).toHaveBeenCalledTimes(1);
        expect(viewResult).toMatchObject({
            Success: true,
            Results: [{ ID: 'dash-1', Name: 'Executive KPI' }],
        });
    });

    it('merges init.ComponentProps into buildComponentProps and root props during BuildHostPage mount (P1-2)', async () => {
        const html = BuildHostPage([], { AssetBaseUrl: 'app://mj-libs' });
        const script = html.slice(html.indexOf('<script>') + '<script>'.length, html.lastIndexOf('</script>'));

        let capturedBuildData: Record<string, unknown> | undefined;
        let renderedRootProps: Record<string, unknown> | undefined;
        const postedMessages: Array<{ Type: string; ID?: string }> = [];

        const mockWindow: Record<string, unknown> = {
            addEventListener: () => {},
            ReactNativeWebView: {
                postMessage: (raw: string) => {
                    const msg = JSON.parse(raw) as { Type: string; ID?: string };
                    postedMessages.push(msg);
                    if (msg.Type === 'rpc' && msg.ID) {
                        const reply = SerializeNativeMessage({ Type: 'rpc-result', ID: msg.ID, Value: [] });
                        const arg = reply.slice('window.__mjReceive('.length, reply.lastIndexOf(')'));
                        const receiver = mockWindow['__mjReceive'] as (payload: string) => void;
                        receiver(JSON.parse(arg) as string);
                    }
                },
            },
            React: {
                createElement: (
                    type: unknown,
                    props: Record<string, unknown> | null,
                    ...children: unknown[]
                ) => {
                    if (typeof type === 'function' && (type as { name?: string }).name === 'MockWidgetRoot') {
                        renderedRootProps = props ?? undefined;
                    }
                    return { type, props, children };
                },
            },
            ReactDOM: {
                createRoot: () => ({
                    render: () => {},
                }),
            },
            Babel: {},
            MJReactRuntime: {
                createReactRuntime: () => ({
                    manager: {
                        loadHierarchy: async () => ({
                            success: true,
                            rootComponent: function MockWidgetRoot() {
                                return null;
                            },
                            components: {},
                        }),
                    },
                }),
                buildComponentProps: (
                    data: Record<string, unknown>,
                    userState: Record<string, unknown>,
                    utilities: Record<string, unknown>,
                    callbacks: Record<string, unknown>,
                    components: Record<string, unknown>,
                    styles: Record<string, unknown>,
                ) => {
                    capturedBuildData = data;
                    return { data, userState, utilities, callbacks, components, styles };
                },
                createErrorBoundary: () => function MockBoundary() {
                    return null;
                },
            },
        };

        const mockDocument = {
            head: {
                appendChild: (node: { onload?: () => void }) => {
                    if (typeof node.onload === 'function') {
                        node.onload();
                    }
                },
            },
            body: { scrollHeight: 320 },
            documentElement: { scrollHeight: 320 },
            createElement: () => ({}),
            getElementById: () => ({}),
        };

        const runner = new Function('window', 'document', script);
        runner(mockWindow, mockDocument);

        const resolvedWidgetHost = ResolveMobileWidgetHostProps(
            createBaseSpec(),
            {
                surfaceKind: 'dashboard',
                placementId: 'dash-p1',
                sizeClass: 'wide',
            },
            {
                SavedUserSettings: { theme: 'light' },
                OnNotify: () => {},
                OnSaveUserSettings: () => {},
            },
        );

        const initMsg: InitMessage = {
            Type: 'init',
            Spec: createBaseSpec(),
            Libraries: [],
            Styles: {},
            SavedUserSettings: { theme: 'light' },
            ComponentProps: { region: 'EMEA', maxRows: 50 },
            WidgetHost: resolvedWidgetHost.SerializableState,
        };

        const receiver = mockWindow['__mjReceive'] as (payload: string) => void;
        receiver(JSON.stringify(initMsg));

        await new Promise((resolvePromise) => setTimeout(resolvePromise, 25));

        expect(capturedBuildData).toEqual({ region: 'EMEA', maxRows: 50 });
        expect(renderedRootProps).toBeDefined();
        expect(renderedRootProps?.['region']).toBe('EMEA');
        expect(renderedRootProps?.['maxRows']).toBe(50);
        expect(renderedRootProps?.['data']).toEqual({ region: 'EMEA', maxRows: 50 });
        expect(renderedRootProps?.['placementId']).toBe('dash-p1');
        expect(postedMessages.some((m) => m.Type === 'ready')).toBe(true);
    });
});
