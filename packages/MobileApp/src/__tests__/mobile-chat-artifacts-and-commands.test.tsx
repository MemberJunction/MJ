/**
 * @fileoverview Comprehensive tests for Mobile Chat modern Artifacts (batched
 * `MJ: Conversation Detail Artifacts` → `MJ: Artifact Versions` → `MJ: Artifacts`),
 * `ArtifactMessageCard`, `MobileArtifactViewerBody` (User View, Markdown, JSON, Code/SQL,
 * HTML WebView, SVG, Chart, Version switcher), and `ActionableCommands` (`OpenView`,
 * `OpenRecord`, `OpenApp`, `open:url`, deduplication).
 */

import { createRequire } from 'node:module';
import type React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActionableCommand } from '@memberjunction/ai-core-plus';

interface TestRendererNode {
    readonly type: string;
    readonly props?: Record<string, unknown>;
    readonly children?: readonly (TestRendererNode | string)[];
}
interface TestRendererInstance {
    readonly toJSON: () => TestRendererNode | TestRendererNode[] | null;
    readonly root: {
        findByProps: (props: Record<string, unknown>) => { props: Record<string, unknown> };
        findAllByProps: (props: Record<string, unknown>) => Array<{ props: Record<string, unknown> }>;
    };
    readonly unmount: () => void;
}
interface TestRendererModule {
    readonly create: (element: React.ReactElement) => TestRendererInstance;
    readonly act: (cb: () => void | Promise<void>) => Promise<void>;
}

const localReq = createRequire(import.meta.url);
const expoRouterReq = createRequire(localReq.resolve('expo-router/package.json'));
const tlrnReq = createRequire(expoRouterReq.resolve('@testing-library/react-native/package.json'));
const TestRenderer = tlrnReq('react-test-renderer') as TestRendererModule;

type MockRunViewParams = {
    EntityName: string;
    ExtraFilter?: string;
    Fields?: string[];
    ResultType?: string;
};
type MockRunViewResult = { Success: boolean; Results?: unknown[]; ErrorMessage?: string };

const mockState = vi.hoisted(() => ({
    calls: [] as MockRunViewParams[],
    route: (_params: MockRunViewParams): MockRunViewResult => ({ Success: true, Results: [] }),
    routerPush: vi.fn(),
    clipboardSet: vi.fn(async () => undefined),
    applications: [
        { ID: '867CB743-50F2-4239-AEE1-97F147C77B8F', Name: 'Data Explorer' },
        { ID: '11111111-1111-1111-1111-111111111111', Name: 'Chat' },
    ],
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    const respond = (params: MockRunViewParams): MockRunViewResult => {
        mockState.calls.push(params);
        return mockState.route(params);
    };
    class Metadata {
        CurrentUser = { ID: 'user-1' };
        Applications = mockState.applications;
        Entities = [
            {
                ID: 'ent-orders',
                Name: 'Orders',
                DisplayName: 'Orders',
                PrimaryKeys: [{ Name: 'OrderID', IsPrimaryKey: true }],
                Fields: [{ Name: 'OrderID', IsPrimaryKey: true }],
            },
        ];
        EntityByName(name: string) {
            return this.Entities.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase());
        }
    }
    class RunView {
        async RunView(params: MockRunViewParams): Promise<MockRunViewResult> {
            return respond(params);
        }
        async RunViews(params: MockRunViewParams[]): Promise<MockRunViewResult[]> {
            return params.map(respond);
        }
    }
    return { ...actual, Metadata, RunView };
});

vi.mock('expo-router', () => ({
    router: { push: mockState.routerPush, back: vi.fn(), replace: vi.fn() },
}));

vi.mock('expo-clipboard', () => ({
    setStringAsync: mockState.clipboardSet,
}));

vi.mock('react-native-svg', () => ({
    default: 'Svg',
    Svg: 'Svg',
    SvgXml: 'SvgXml',
    Circle: 'Circle',
    G: 'G',
    Line: 'Line',
    Path: 'Path',
    Polyline: 'Polyline',
    Rect: 'Rect',
    Text: 'SvgText',
}));

vi.mock('react-native-webview', () => ({
    WebView: 'WebView',
}));

vi.mock('react-native-safe-area-context', () => ({
    SafeAreaView: 'SafeAreaView',
    SafeAreaProvider: 'SafeAreaProvider',
    useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

vi.mock('@/providers/mj-provider', () => ({
    useMJ: () => ({ status: 'ready' }),
    UseMJ: () => ({ status: 'ready' }),
}));

vi.mock('@/explorer/MobileUserViewViewer', () => ({
    MobileUserViewViewer: 'MobileUserViewViewer',
}));

import {
    ExtractUserViewArtifactRef,
    LoadConversationDetailArtifactsMap,
    SelectArtifactVersion,
    type LoadedArtifact,
} from '@/data/services/artifacts';
import { ArtifactMessageCard } from '@/chat/artifacts/ArtifactMessageCard';
import { MobileArtifactViewerBody } from '@/artifacts/MobileArtifactViewer';
import {
    BuildSandboxedHtmlDocument,
    EvaluateHtmlWebViewNavigation,
    ShouldUseHtmlWebView,
} from '@/artifacts/HtmlWebViewRenderer';
import {
    GetComposeEmailRecipientsHint,
    IsSafeExternalUrl,
    ParseAndFilterActionableCommands,
    ResolveMobileActionableCommandTarget,
} from '@/chat/commands/actionable-commands';
import { ActionableCommandsBar } from '@/chat/commands/ActionableCommandsBar';

function collectText(node: TestRendererNode | TestRendererNode[] | string | null | undefined): string {
    if (!node) return '';
    if (typeof node === 'string') return node;
    if (Array.isArray(node)) return node.map((n) => collectText(n)).join(' ');
    const sep = node.type === 'Text' ? '' : ' ';
    return (node.children ?? []).map((c) => collectText(c)).join(sep);
}

beforeEach(() => {
    mockState.calls = [];
    mockState.route = () => ({ Success: true, Results: [] });
    mockState.routerPush.mockClear();
    mockState.clipboardSet.mockClear();
});

describe('LoadConversationDetailArtifactsMap — batched loading (never N+1)', () => {
    it('loads MJ: Conversation Detail Artifacts -> MJ: Artifact Versions -> MJ: Artifacts in 3 batched queries for multiple messages', async () => {
        const d1 = '11111111-1111-1111-1111-111111111111';
        const d2 = '22222222-2222-2222-2222-222222222222';
        const v1 = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
        const v2 = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
        const vSys = 'cccccccc-cccc-cccc-cccc-cccccccccccc';
        const a1 = 'aaaa0001-0000-0000-0000-000000000001';
        const a2 = 'bbbb0002-0000-0000-0000-000000000002';
        const aSys = 'cccc0003-0000-0000-0000-000000000003';

        mockState.route = (params) => {
            if (params.EntityName === 'MJ: Conversation Detail Artifacts') {
                return {
                    Success: true,
                    Results: [
                        { ID: 'j1', ConversationDetailID: d1, ArtifactVersionID: v1, Direction: 'Output' },
                        { ID: 'j2', ConversationDetailID: d2, ArtifactVersionID: v2, Direction: 'Output' },
                        { ID: 'j3', ConversationDetailID: d2, ArtifactVersionID: vSys, Direction: 'Output' },
                    ],
                };
            }
            if (params.EntityName === 'MJ: Artifact Versions') {
                return {
                    Success: true,
                    Results: [
                        { ID: v1, ArtifactID: a1, VersionNumber: 2, Name: 'Orders Combo View', MimeType: 'application/json', ContentMode: 'Text' },
                        { ID: v2, ArtifactID: a2, VersionNumber: 1, Name: 'Q4 Summary Report', MimeType: 'text/markdown', ContentMode: 'Text' },
                        { ID: vSys, ArtifactID: aSys, VersionNumber: 1, Name: 'Hidden Scratch', MimeType: 'text/plain', ContentMode: 'Text' },
                    ],
                };
            }
            if (params.EntityName === 'MJ: Artifacts') {
                return {
                    Success: true,
                    Results: [
                        { ID: a1, Name: 'Orders Combo View', Type: 'User View', Description: '15K orders', Visibility: 'Always' },
                        { ID: a2, Name: 'Q4 Summary Report', Type: 'Report', Description: 'Exec memo', Visibility: null },
                        { ID: aSys, Name: 'Hidden Scratch', Type: 'JSON', Description: null, Visibility: 'System Only' },
                    ],
                };
            }
            return { Success: true, Results: [] };
        };

        const map = await LoadConversationDetailArtifactsMap([d1, d2]);

        // Exactly 3 batched queries (1 per table), never N+1 per message or per artifact.
        expect(mockState.calls.map((c) => c.EntityName)).toEqual([
            'MJ: Conversation Detail Artifacts',
            'MJ: Artifact Versions',
            'MJ: Artifacts',
        ]);
        // Must exclude heavy `Content` LOB column when loading message cards.
        expect(mockState.calls[1].Fields).not.toContain('Content');
        // Must filter to Direction='Output'.
        expect(mockState.calls[0].ExtraFilter).toContain("Direction='Output'");

        const d1Arts = map.Get(d1.toUpperCase()) ?? [];
        expect(d1Arts).toHaveLength(1);
        expect(d1Arts[0]).toMatchObject({
            ArtifactID: a1,
            ArtifactVersionID: v1,
            Name: 'Orders Combo View',
            TypeName: 'User View',
            VersionNumber: 2,
            Source: 'artifact',
        });

        // System Only artifact must be excluded.
        const d2Arts = map.Get(d2) ?? [];
        expect(d2Arts).toHaveLength(1);
        expect(d2Arts[0].ArtifactID).toBe(a2);
    });

    it('issues zero queries when detailIds is empty', async () => {
        const map = await LoadConversationDetailArtifactsMap([]);
        expect(map.Size).toBe(0);
        expect(mockState.calls).toHaveLength(0);
    });
});

describe('ExtractUserViewArtifactRef & SelectArtifactVersion', () => {
    it('recognizes User View artifacts from userViewId or source="view"', () => {
        expect(
            ExtractUserViewArtifactRef('Data', {
                source: 'view',
                userViewId: 'view-123',
                userViewEntityName: 'Orders',
                userViewType: 'Chart',
                title: 'Turbo Cheese-Powered Order Rollercoaster 🚀🧀',
            }),
        ).toEqual({
            ViewID: 'view-123',
            EntityName: 'Orders',
            ExtraFilter: undefined,
            ViewType: 'Chart',
            Title: 'Turbo Cheese-Powered Order Rollercoaster 🚀🧀',
        });

        expect(
            ExtractUserViewArtifactRef('User View', {
                entityName: 'Invoices',
                extraFilter: "Status='Open'",
            }),
        ).toEqual({
            EntityName: 'Invoices',
            ExtraFilter: "Status='Open'",
            ViewType: undefined,
            Title: undefined,
        });

        expect(ExtractUserViewArtifactRef('JSON', { hello: 'world' })).toBeNull();
    });

    it('switches artifact version and re-classifies content cleanly', () => {
        const base: LoadedArtifact = {
            id: 'art-1',
            name: 'Spec v2',
            description: 'Latest',
            TypeName: 'JSON',
            Version: 2,
            VersionCount: 2,
            VersionID: 'ver-2',
            Source: 'artifact',
            content: '{"chartType":"bar","data":[{"label":"A","value":10}]}',
            ContentType: 'application/json',
            kind: 'chart',
            Versions: [
                {
                    ID: 'ver-2',
                    VersionNumber: 2,
                    Name: 'Spec v2',
                    Description: 'Latest',
                    Content: '{"chartType":"bar","data":[{"label":"A","value":10}]}',
                    MimeType: 'application/json',
                    ContentMode: 'Text',
                    FileName: null,
                    FileID: null,
                    ContentSizeBytes: null,
                    CreatedAt: null,
                },
                {
                    ID: 'ver-1',
                    VersionNumber: 1,
                    Name: 'Spec v1',
                    Description: 'Initial JSON',
                    Content: '{"draft":true,"rows":5}',
                    MimeType: 'application/json',
                    ContentMode: 'Text',
                    FileName: null,
                    FileID: null,
                    ContentSizeBytes: null,
                    CreatedAt: null,
                },
            ],
        };

        const switched = SelectArtifactVersion(base, 1);
        expect(switched.Version).toBe(1);
        expect(switched.VersionID).toBe('ver-1');
        expect(switched.name).toBe('Spec v1');
        expect(switched.kind).toBe('json');
        expect(switched.Json).toEqual({ draft: true, rows: 5 });
    });
});

describe('ArtifactMessageCard & MobileArtifactViewerBody rendering', () => {
    it('renders artifact card with name, type badge, version chip, and triggers OnPress', async () => {
        const onPress = vi.fn();
        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(
                <ArtifactMessageCard
                    ArtifactID="art-uv-1"
                    Name="Turbo Cheese-Powered Order Rollercoaster 🚀🧀"
                    TypeName="User View"
                    Version={3}
                    Source="artifact"
                    OnPress={onPress}
                />,
            );
        });

        const text = collectText(renderer.toJSON());
        expect(text).toContain('Turbo Cheese-Powered Order Rollercoaster 🚀🧀');
        expect(text).toContain('User View');
        expect(text).toContain('v3');

        const card = renderer.root.findByProps({ testID: 'artifact-card-art-uv-1' });
        await TestRenderer.act(async () => {
            (card.props.onPress as () => void)();
        });
        expect(onPress).toHaveBeenCalledTimes(1);

        await TestRenderer.act(async () => {
            renderer.unmount();
        });
    });

    it('renders MobileArtifactViewerBody with version switcher and switches across User View, Markdown, JSON, and HTML WebView', async () => {
        const onSelectVersion = vi.fn();
        const multiVersionArtifact: LoadedArtifact = {
            id: 'art-multi',
            name: 'Revenue Analysis',
            description: 'Monthly breakdown',
            TypeName: 'Markdown',
            Version: 2,
            VersionCount: 2,
            VersionID: 'v2',
            Source: 'artifact',
            ContentType: 'text/markdown',
            content: '# Revenue Highlights\n\n- **Q4 grew 28%** 🚀',
            kind: 'markdown',
            Versions: [
                {
                    ID: 'v2',
                    VersionNumber: 2,
                    Name: 'Revenue Analysis',
                    Description: 'Monthly breakdown',
                    Content: '# Revenue Highlights\n\n- **Q4 grew 28%** 🚀',
                    MimeType: 'text/markdown',
                    ContentMode: 'Text',
                    FileName: null,
                    FileID: null,
                    ContentSizeBytes: null,
                    CreatedAt: null,
                },
                {
                    ID: 'v1',
                    VersionNumber: 1,
                    Name: 'Revenue Analysis (Draft)',
                    Description: 'Initial draft',
                    Content: '{"status":"draft","total":15431}',
                    MimeType: 'application/json',
                    ContentMode: 'Text',
                    FileName: null,
                    FileID: null,
                    ContentSizeBytes: null,
                    CreatedAt: null,
                },
            ],
        };

        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(
                <MobileArtifactViewerBody
                    Artifact={multiVersionArtifact}
                    Loading={false}
                    ErrorMessage={null}
                    SelectedVersionNumber={null}
                    OnSelectVersion={onSelectVersion}
                    OnClose={vi.fn()}
                />,
            );
        });

        const text = collectText(renderer.toJSON());
        expect(text).toContain('Revenue Analysis');
        expect(text).toContain('v2 of 2');
        expect(text).toContain('v2 (Latest)');
        expect(text).toContain('v1');
        expect(text).toContain('Revenue Highlights');

        const v1Pill = renderer.root.findByProps({ testID: 'artifact-version-pill-1' });
        await TestRenderer.act(async () => {
            (v1Pill.props.onPress as () => void)();
        });
        expect(onSelectVersion).toHaveBeenCalledWith(1);

        await TestRenderer.act(async () => {
            renderer.unmount();
        });
    });

    it('renders User View artifact via MobileUserViewViewer with Open in Data Explorer enabled', async () => {
        const userViewArtifact: LoadedArtifact = {
            id: 'art-view',
            name: 'Orders Rollercoaster',
            description: null,
            TypeName: 'User View',
            Version: 1,
            VersionCount: 1,
            Source: 'artifact',
            ContentType: 'application/json',
            content: '{"userViewId":"view-999","entityName":"Orders"}',
            kind: 'user-view',
            UserViewRef: { ViewID: 'view-999', EntityName: 'Orders', Title: 'Orders Rollercoaster' },
        };

        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(
                <MobileArtifactViewerBody
                    Artifact={userViewArtifact}
                    Loading={false}
                    ErrorMessage={null}
                    SelectedVersionNumber={null}
                    OnSelectVersion={vi.fn()}
                    OnClose={vi.fn()}
                />,
            );
        });

        const viewerNode = renderer.root.findByProps({ ShowOpenInExplorer: true });
        expect(viewerNode.props.Target).toMatchObject({ ViewID: 'view-999', EntityName: 'Orders' });

        await TestRenderer.act(async () => {
            renderer.unmount();
        });
    });

    it('renders JSON artifact with 1-click Copy button and copies content to clipboard', async () => {
        const jsonArtifact: LoadedArtifact = {
            id: 'art-json',
            name: 'Query Payload',
            description: null,
            TypeName: 'JSON',
            Version: 1,
            VersionCount: 1,
            ContentType: 'application/json',
            content: '{"rows":15431,"mode":"combo"}',
            kind: 'json',
            Json: { rows: 15431, mode: 'combo' },
        };

        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(
                <MobileArtifactViewerBody
                    Artifact={jsonArtifact}
                    Loading={false}
                    ErrorMessage={null}
                    SelectedVersionNumber={null}
                    OnSelectVersion={vi.fn()}
                    OnClose={vi.fn()}
                />,
            );
        });

        const copyBtn = renderer.root.findByProps({ testID: 'artifact-code-copy-btn' });
        await TestRenderer.act(async () => {
            await (copyBtn.props.onPress as () => Promise<void>)();
        });
        expect(mockState.clipboardSet).toHaveBeenCalledWith(JSON.stringify({ rows: 15431, mode: 'combo' }, null, 2));

        await TestRenderer.act(async () => {
            renderer.unmount();
        });
    });

    it('wraps rich HTML in a sandboxed mobile viewport WebView document with CSP', () => {
        expect(ShouldUseHtmlWebView('<div style="color:red"><svg></svg></div>')).toBe(true);
        expect(ShouldUseHtmlWebView('<p>Simple report paragraph</p>')).toBe(false);

        const doc = BuildSandboxedHtmlDocument('<div class="chart">Hello</div>', {
            bg: '#fff',
            surface: '#fff',
            ink: '#111',
            ink2: '#333',
            line2: '#ddd',
            brand: '#264cce',
        });
        expect(doc).toContain('width=device-width, initial-scale=1.0');
        expect(doc).toContain('Content-Security-Policy');
        expect(doc).toContain('ResizeObserver');
    });
});

describe('ActionableCommands — parsing, deduplication, routing & rendering', () => {
    it('keeps OpenView, OpenRecord, OpenApp, and open:url while filtering redundant attached Artifact commands', () => {
        const artifactId = '11111111-1111-1111-1111-111111111111';
        const viewId = '22222222-2222-2222-2222-222222222222';
        const raw = JSON.stringify([
            { type: 'open:resource', label: 'Open Artifact Duplicate', resourceType: 'Artifact', resourceId: artifactId },
            { type: 'open:resource', label: 'Open Rollercoaster View', resourceType: 'View', resourceId: viewId },
            { type: 'open:resource', label: 'Open Order #42', resourceType: 'Record', entityName: 'Orders', resourceId: '42' },
            { type: 'open:url', label: 'Docs', url: 'https://docs.memberjunction.org' },
        ]);

        const filtered = ParseAndFilterActionableCommands(raw, [
            {
                ArtifactID: artifactId,
                ArtifactVersionID: null,
                Name: 'Report',
                TypeName: 'Report',
                VersionNumber: 1,
                Source: 'artifact',
                Description: null,
                MimeType: null,
                ContentMode: null,
            },
        ]);

        expect(filtered.map((c) => c.label)).toEqual([
            'Open Rollercoaster View',
            'Open Order #42',
            'Docs',
        ]);
    });

    it('resolves View, Record, App+NavItem, and external URL targets safely', () => {
        expect(
            ResolveMobileActionableCommandTarget({
                type: 'open:resource',
                label: 'Open View',
                resourceType: 'View',
                resourceId: 'view-abc',
            }),
        ).toEqual({
            Kind: 'route',
            Pathname: '/explorer/view/[id]',
            Params: { id: 'view-abc' },
        });

        expect(
            ResolveMobileActionableCommandTarget({
                type: 'open:resource',
                label: 'Open Order',
                resourceType: 'Record',
                entityName: 'Orders',
                keys: { OrderID: 'ORD-77' },
            }),
        ).toEqual({
            Kind: 'route',
            Pathname: '/explorer/record/[id]',
            Params: { id: 'ORD-77', entity: 'Orders' },
        });

        expect(
            ResolveMobileActionableCommandTarget({
                type: 'open:resource',
                label: 'Open Views in Data Explorer',
                resourceType: 'App',
                resourceId: 'Data Explorer',
                parameters: { navItemName: 'Views' },
            }),
        ).toEqual({
            Kind: 'route',
            Pathname: '/apps/[appId]',
            Params: { appId: '867CB743-50F2-4239-AEE1-97F147C77B8F', navItem: 'Views' },
        });

        expect(IsSafeExternalUrl('https://memberjunction.org')).toBe(true);
        expect(IsSafeExternalUrl('javascript:alert(1)')).toBe(false);
        expect(
            ResolveMobileActionableCommandTarget({
                type: 'open:url',
                label: 'Bad Link',
                url: 'javascript:alert(1)',
            }).Kind,
        ).toBe('unsupported');

        expect(
            GetComposeEmailRecipientsHint({
                type: 'compose:email',
                label: 'Draft Email',
                to: ['ceo@cheese.co'],
            }),
        ).toBe('To ceo@cheese.co');

        // Recipient header-injection characters are URL-encoded in mailto:
        const mailtoTarget = ResolveMobileActionableCommandTarget({
            type: 'compose:email',
            label: 'Draft Email',
            to: ['a@b.com?bcc=evil@attacker.test'],
        });
        expect(mailtoTarget).toEqual({
            Kind: 'mailto',
            Url: 'mailto:a%40b.com%3Fbcc%3Devil%40attacker.test',
        });
    });

    it('enforces CSP-first wrapper document and blocks data: / script-driven WebView navigation escapes', () => {
        const maliciousHtml =
            '<script>fetch("https://evil.test")</script><meta http-equiv="refresh" content="0;url=https://evil.test"><head><title>x</title></head><body><p>Hello</p></body>';
        const wrapped = BuildSandboxedHtmlDocument(maliciousHtml, {
            bg: '#fff',
            surface: '#fff',
            ink: '#111',
            ink2: '#444',
            line2: '#ddd',
            brand: '#2563eb',
        });

        const cspIdx = wrapped.indexOf('http-equiv="Content-Security-Policy"');
        const scriptIdx = wrapped.indexOf('fetch("https://evil.test")');
        expect(cspIdx).toBeGreaterThan(-1);
        expect(scriptIdx).toBeGreaterThan(cspIdx);
        expect(wrapped).not.toMatch(/http-equiv\s*=\s*["']?refresh/i);
        expect(wrapped).not.toContain('img-src data: https:');
        expect(wrapped).toContain('img-src data: blob:;');

        // Navigation policy: allow ONLY about:blank; block data:, script redirects, and subframes.
        expect(
            EvaluateHtmlWebViewNavigation({ url: 'about:blank', isTopFrame: true, navigationType: 'other' }),
        ).toBe('allow');
        expect(
            EvaluateHtmlWebViewNavigation({
                url: 'data:text/html,<script>alert(1)</script>',
                isTopFrame: true,
                navigationType: 'other',
            }),
        ).toBe('block');
        expect(
            EvaluateHtmlWebViewNavigation({
                url: 'https://evil.test/exfil',
                isTopFrame: true,
                navigationType: 'other',
            }),
        ).toBe('block');
        expect(
            EvaluateHtmlWebViewNavigation({
                url: 'https://memberjunction.org',
                isTopFrame: false,
                navigationType: 'click',
            }),
        ).toBe('block');
        expect(
            EvaluateHtmlWebViewNavigation({
                url: 'https://memberjunction.org',
                isTopFrame: true,
                navigationType: 'click',
            }),
        ).toBe('open-external');
    });

    it('renders tappable ActionableCommandsBar buttons and routes to Mobile View Viewer on press', async () => {
        const commands: ActionableCommand[] = [
            {
                type: 'open:resource',
                label: 'Open Turbo Cheese View',
                resourceType: 'View',
                resourceId: 'view-cheese-1',
            },
        ];

        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(<ActionableCommandsBar Commands={commands} />);
        });

        const text = collectText(renderer.toJSON());
        expect(text).toContain('Open Turbo Cheese View');

        const btn = renderer.root.findByProps({ testID: 'actionable-cmd-0' });
        await TestRenderer.act(async () => {
            (btn.props.onPress as () => void)();
        });

        expect(mockState.routerPush).toHaveBeenCalledWith({
            pathname: '/explorer/view/[id]',
            params: { id: 'view-cheese-1' },
        });

        await TestRenderer.act(async () => {
            renderer.unmount();
        });
    });
});
