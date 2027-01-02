/**
 * @fileoverview Comprehensive unit + render tests for Mobile Library & Artifact native viewers.
 *
 * Verifies:
 * 1. EVERY JSON-backed MJ artifact type (Docs/ProseMirror/EditorJS, Sheets/WorkbookSpec/CSV,
 *    Slides/SlideDeckSpec, Diagrams/Workflows/Whiteboards/Mermaid, Data/Query/Chart/ECharts,
 *    User Views, Research/Marketing/ML/Media, HTML, Markdown+frontmatter+mj-block, and
 *    genuine arbitrary JSON) renders its real native viewer — NEVER raw JSON!
 * 2. Library & Collection list cards extract clean human-readable previews and NEVER leak
 *    raw `{"type":"doc",...}` or JSON strings in card subtitles.
 * 3. Project Record Links route EVERY entity type (Artifact, Artifact Version, User View,
 *    Query, Dashboard, Conversation, Inbox Thread, Collection, Entity Record) to its real
 *    native mobile viewer.
 * 4. MobileArtifactViewer header, version switcher, Copy (clean readable text), Share,
 *    error Retry, and non-destructive version error banner work seamlessly.
 */

import { createElement } from 'react';
import { createRequire } from 'node:module';
import { Linking, Share } from 'react-native';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as Clipboard from 'expo-clipboard';
import { router } from 'expo-router';

interface TestRendererNode {
    readonly type: string;
    readonly props?: Record<string, unknown>;
    readonly children?: readonly (TestRendererNode | string)[];
}
interface TestRendererElement {
    readonly type: unknown;
    readonly props: Record<string, unknown>;
}
interface TestRendererInstance {
    readonly toJSON: () => TestRendererNode | TestRendererNode[] | null;
    readonly update: (element: React.ReactElement) => void;
    readonly root: {
        findByProps: (props: Record<string, unknown>) => TestRendererElement;
        findAllByProps: (props: Record<string, unknown>) => TestRendererElement[];
        findAllByType: (type: unknown) => TestRendererElement[];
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

vi.mock('react-native-svg', () => ({
    default: 'Svg',
    Svg: 'Svg',
    G: 'G',
    Circle: 'Circle',
    Line: 'Line',
    Path: 'Path',
    Polygon: 'Polygon',
    Polyline: 'Polyline',
    Rect: 'Rect',
    Text: 'SvgText',
    SvgXml: 'SvgXml',
}));

vi.mock('react-native-safe-area-context', () => ({
    SafeAreaView: 'SafeAreaView',
    SafeAreaProvider: 'SafeAreaProvider',
    useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

vi.mock('expo-router', () => ({
    router: { push: vi.fn(), back: vi.fn(), replace: vi.fn() },
}));

vi.mock('@/auth/LockAwareModal', () => ({
    LockAwareModal: ({ children }: { children?: React.ReactNode }) => children ?? null,
}));

vi.mock('@/providers/mj-provider', () => ({
    useMJ: () => ({ status: 'ready' }),
    UseMJ: () => ({ status: 'ready' }),
}));

vi.mock('@/explorer/MobileUserViewViewer', () => ({
    MobileUserViewViewer: 'MobileUserViewViewer',
}));

vi.mock('@/data/services/explorer', () => ({
    runQuery: vi.fn(async () => ({
        Columns: ['Region', 'Revenue'],
        Rows: [
            { Region: 'North', Revenue: 42000 },
            { Region: 'South', Revenue: 31500 },
        ],
        RowCount: 2,
        success: true,
    })),
}));

const viewerMockState = vi.hoisted(() => ({
    artifact: null as LoadedArtifact | null,
    loadVersionContent: vi.fn<(versionId: string, source?: string) => Promise<string>>(async () => ''),
}));

vi.mock('@/hooks/useConversations', () => ({
    UseArtifact: () => ({
        artifact: viewerMockState.artifact,
        loading: false,
        error: null,
        refresh: vi.fn(),
    }),
}));

vi.mock('@/data/services/artifacts', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/data/services/artifacts')>();
    return {
        ...actual,
        LoadArtifactVersionContent: (versionId: string, source?: string) =>
            viewerMockState.loadVersionContent(versionId, source),
    };
});

import { ClassifyArtifactContent, type LoadedArtifact } from '@/data/services/artifacts';
import { ArtifactContentView } from '@/artifacts/ArtifactContentView';
import { HtmlWebViewRenderer } from '@/artifacts/HtmlWebViewRenderer';
import { MobileArtifactViewer, MobileArtifactViewerBody } from '@/artifacts/MobileArtifactViewer';
import { IsSafeExternalUrl, IsSafeImageUri, OpenSafeExternalUrl } from '@/artifacts/safe-url';
import {
    ExtractCopyableArtifactText,
    ExtractHumanReadablePreview,
    HasCopyableStructuredData,
    LooksLikeRawJsonText,
    ResolveArtifactVisualMeta,
} from '@/artifacts/parsers/artifact-preview';
import { ParseDiagramArtifact, ParseMermaidText } from '@/artifacts/parsers/diagram-parser';
import { ParseRichDocumentArtifact } from '@/artifacts/parsers/rich-document-parser';
import { ParseWorkbookArtifact } from '@/artifacts/parsers/spreadsheet-parser';
import { ParseChartSpec } from '@/components/charts/chart-spec';
import { HtmlRenderer } from '@/components/artifacts/html-renderer';
import { MarkdownView } from '@/components/markdown/MarkdownView';
import { ResolveProjectLinkNavigationKind } from '@/data/services/library';
import { MobileInboxScreen } from '@/inbox/MobileInboxScreen';
import { MobileLibraryBody } from '@/library/MobileLibraryScreen';

function collectText(node: TestRendererNode | TestRendererNode[] | string | null | undefined): string {
    if (!node) return '';
    if (typeof node === 'string') return node;
    if (Array.isArray(node)) return node.map((n) => collectText(n)).join(' ');
    return (node.children ?? []).map((c) => collectText(c)).join(' ');
}

function makeLoadedArtifact(
    typeName: string,
    content: string,
    opts: { Name?: string; Description?: string | null; ContentType?: string | null } = {},
): LoadedArtifact {
    const c = ClassifyArtifactContent(typeName, content, opts.ContentType ?? null);
    return {
        id: 'art-test-1',
        name: opts.Name ?? 'Test Artifact',
        description: opts.Description ?? null,
        TypeName: typeName,
        Version: 2,
        VersionCount: 2,
        VersionID: 'ver-2',
        Source: 'artifact',
        Versions: [
            {
                ID: 'ver-2',
                VersionNumber: 2,
                Name: opts.Name ?? 'Test Artifact',
                Description: opts.Description ?? null,
                Content: content,
                ContentLoaded: true,
                MimeType: opts.ContentType ?? null,
                ContentMode: 'Text',
                FileName: null,
                FileID: null,
                ContentSizeBytes: null,
                CreatedAt: null,
            },
            {
                ID: 'ver-1',
                VersionNumber: 1,
                Name: 'Initial Draft',
                Description: null,
                Content: '# Earlier version',
                ContentLoaded: true,
                MimeType: 'text/markdown',
                ContentMode: 'Text',
                FileName: null,
                FileID: null,
                ContentSizeBytes: null,
                CreatedAt: null,
            },
        ],
        content,
        ContentType: opts.ContentType ?? null,
        kind: c.kind,
        UserViewRef: c.userViewRef,
        RichDoc: c.richDoc,
        Workbook: c.workbook,
        SlideDeck: c.slideDeck,
        Diagram: c.diagram,
        Rows: c.rows,
        Json: c.json,
        chart: c.chart,
        Spec: c.spec,
        Language: c.language,
    };
}

// ---------------------------------------------------------------------------
// Realistic MJ artifact fixtures
// ---------------------------------------------------------------------------

const PROSEMIRROR_DOC_JSON = JSON.stringify({
    type: 'doc',
    content: [
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Q4 Strategic Plan' }] },
        {
            type: 'paragraph',
            content: [
                { type: 'text', text: 'Revenue grew ' },
                { type: 'text', text: '28% YoY', marks: [{ type: 'bold' }] },
                { type: 'text', text: ' with strong enterprise retention.' },
            ],
        },
        {
            type: 'callout',
            attrs: { tone: 'tip', title: 'Key Takeaway' },
            content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Focus on expansion accounts.' }] }],
        },
        {
            type: 'bulletList',
            content: [
                { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Expand EMEA footprint' }] }] },
                { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Launch mobile native viewers' }] }] },
            ],
        },
        {
            type: 'table',
            content: [
                {
                    type: 'tableRow',
                    content: [
                        { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Region' }] }] },
                        { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'ARR' }] }] },
                    ],
                },
                {
                    type: 'tableRow',
                    content: [
                        { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'North America' }] }] },
                        { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '$4.2M' }] }] },
                    ],
                },
            ],
        },
    ],
});

const EDITORJS_DOC_JSON = JSON.stringify({
    blocks: [
        { type: 'header', data: { level: 2, text: 'Product Architecture Brief' } },
        { type: 'paragraph', data: { text: 'All shared engines stay at L0 with zero framework dependencies.' } },
        { type: 'list', data: { style: 'unordered', items: ['Pure TypeScript parsers', 'Native SVG diagrams'] } },
    ],
});

const WORKBOOK_SPEC_JSON = JSON.stringify({
    WorkbookID: 'WB-100',
    Title: 'FY27 Revenue Model',
    ActiveSheetID: 'S-1',
    Worksheets: [
        {
            SheetID: 'S-1',
            Name: 'Summary',
            FrozenRows: 1,
            FrozenColumns: 0,
            Rows: [],
            Columns: [],
            Cells: {
                A1: { RowID: 'r1', ColumnID: 'c1', Address: 'A1', RawValue: 'Quarter', DisplayValue: 'Quarter', Style: { Bold: true } },
                B1: { RowID: 'r1', ColumnID: 'c2', Address: 'B1', RawValue: 'Revenue', DisplayValue: 'Revenue', Style: { Bold: true } },
                A2: { RowID: 'r2', ColumnID: 'c1', Address: 'A2', RawValue: 'Q1', DisplayValue: 'Q1' },
                B2: { RowID: 'r2', ColumnID: 'c2', Address: 'B2', RawValue: 120000, DisplayValue: '$120,000' },
                A3: { RowID: 'r3', ColumnID: 'c1', Address: 'A3', RawValue: 'Q2', DisplayValue: 'Q2' },
                B3: { RowID: 'r3', ColumnID: 'c2', Address: 'B3', RawValue: 155000, DisplayValue: '$155,000' },
                A4: { RowID: 'r4', ColumnID: 'c1', Address: 'A4', RawValue: 'Total', DisplayValue: 'Total', Style: { Bold: true } },
                B4: {
                    RowID: 'r4',
                    ColumnID: 'c2',
                    Address: 'B4',
                    RawValue: null,
                    Formula: '=SUM(B2:B3)',
                    ComputedValue: 275000,
                    DisplayValue: '$275,000',
                    Style: { Bold: true, FormatType: 'currency' },
                },
            },
            FilterSpecs: [],
            ValidationRules: [],
            ConditionalFormats: [],
            LiveTables: [{ TableID: 'lt-1', Title: 'Pipeline Deals', SourceType: 'EntityView', EntityName: 'Deals' }],
            Charts: [],
            EmbeddedArtifacts: [],
        },
        {
            SheetID: 'S-2',
            Name: 'Assumptions',
            FrozenRows: 1,
            FrozenColumns: 0,
            Rows: [],
            Columns: [],
            Cells: {
                A1: { RowID: 'r1', ColumnID: 'c1', Address: 'A1', RawValue: 'Metric', DisplayValue: 'Metric' },
                B1: { RowID: 'r1', ColumnID: 'c2', Address: 'B1', RawValue: 'Rate', DisplayValue: 'Rate' },
                A2: { RowID: 'r2', ColumnID: 'c1', Address: 'A2', RawValue: 'Growth', DisplayValue: 'Growth' },
                B2: { RowID: 'r2', ColumnID: 'c2', Address: 'B2', RawValue: 0.24, DisplayValue: '24%' },
            },
            FilterSpecs: [],
            ValidationRules: [],
            ConditionalFormats: [],
            LiveTables: [],
            Charts: [],
            EmbeddedArtifacts: [],
        },
    ],
    NamedRanges: [],
    CreatedAt: '2026-01-01T00:00:00Z',
    UpdatedAt: '2026-01-02T00:00:00Z',
});

const SLIDE_DECK_JSON = JSON.stringify({
    SchemaVersion: '1.0',
    DeckID: 'DECK-1',
    Title: 'Board Quarterly Review',
    AspectRatio: '16:9',
    Theme: { Name: 'MemberJunction Cobalt' },
    Master: {},
    Slides: [
        {
            SlideID: 'sl-1',
            SlideNumber: 1,
            Layout: 'Title',
            Title: 'Q4 Executive Highlights',
            Subtitle: 'Accelerating Enterprise Adoption',
            Regions: [
                {
                    RegionID: 'kpi-1',
                    Label: 'ARR',
                    Kind: 'big-number',
                    MarkdownContent: '',
                    BigNumberValue: '$18.4M',
                    BigNumberLabel: 'Annual Recurring Revenue',
                    BigNumberDelta: '+31% YoY',
                },
            ],
            SpeakerNotes: 'Emphasize net dollar retention improvements across Fortune 500 accounts.',
        },
        {
            SlideID: 'sl-2',
            SlideNumber: 2,
            Layout: 'Content',
            Title: 'Product Roadmap',
            Regions: [
                {
                    RegionID: 'md-1',
                    Label: 'Milestones',
                    Kind: 'markdown',
                    MarkdownContent: '- Native Mobile Library viewers\n- Live governed data blocks',
                },
            ],
            SpeakerNotes: 'Walk through the Q1 launch timeline.',
        },
    ],
});

const DIAGRAM_DOC_JSON = JSON.stringify({
    SchemaVersion: 2,
    ID: 'DIAG-1',
    Title: 'Order Fulfillment Architecture',
    Direction: 'horizontal',
    Pages: [
        { ID: 'p1', Name: 'Core Flow', Order: 0 },
        { ID: 'p2', Name: 'Failure Handling', Order: 1 },
    ],
    Groups: [
        { ID: 'g1', PageID: 'p1', Kind: 'swimlane', Label: 'Fulfillment Pipeline', Position: { X: 10, Y: 10 }, Size: { Width: 460, Height: 140 } },
    ],
    Nodes: [
        { ID: 'n1', PageID: 'p1', Kind: 'pill', Label: 'Order Placed', Subtitle: 'Webhook', Status: 'success', Position: { X: 30, Y: 50 }, Size: { Width: 150, Height: 58 }, Ports: [] },
        { ID: 'n2', PageID: 'p1', Kind: 'diamond', Label: 'Inventory Check', Subtitle: 'Warehouse API', Status: 'active', Position: { X: 250, Y: 50 }, Size: { Width: 160, Height: 58 }, Ports: [] },
        { ID: 'n3', PageID: 'p2', Kind: 'rounded', Label: 'Retry Queue', Status: 'warning', Position: { X: 40, Y: 40 }, Size: { Width: 150, Height: 58 }, Ports: [] },
    ],
    Edges: [
        { ID: 'e1', PageID: 'p1', SourceNodeID: 'n1', TargetNodeID: 'n2', Label: 'Validate' },
    ],
});

const WORKFLOW_DRAFT_JSON = JSON.stringify({
    SchemaVersion: 1,
    Kind: 'Flow',
    Agent: { Name: 'Lead Qualification Flow', Description: 'Scores and routes inbound leads' },
    StepsByID: {
        s1: { ID: 's1', Name: 'Enrich Company', StepType: 'Action' },
        s2: { ID: 's2', Name: 'Score Fit', StepType: 'Prompt' },
        s3: { ID: 's3', Name: 'Route to AE', StepType: 'Decision' },
    },
    PathsByID: {
        p1: { ID: 'p1', OriginStepID: 's1', DestinationStepID: 's2' },
        p2: { ID: 'p2', OriginStepID: 's2', DestinationStepID: 's3', Condition: 'Score >= 80' },
    },
});

const WHITEBOARD_JSON = JSON.stringify({
    Title: 'Architecture Brainstorm',
    Pages: [
        {
            ID: 'wb-p1',
            Name: 'Sprint Planning',
            Items: [
                { ID: 'st-1', Kind: 'sticky', Author: 'user', Z: 1, X: 20, Y: 20, W: 160, Text: 'Ship native Docs & Sheets' },
                { ID: 'sh-1', Kind: 'shape', Shape: 'rect', Author: 'agent', Z: 2, X: 240, Y: 20, W: 170, H: 70, Label: 'Visual QA Gate' },
                { ID: 'cn-1', Kind: 'connector', Author: 'user', Z: 3, FromItemID: 'st-1', ToItemID: 'sh-1' },
            ],
        },
    ],
});

const ECHARTS_CHART_JSON = JSON.stringify({
    engine: 'echarts',
    option: {
        title: { text: 'Quarterly Pipeline' },
        xAxis: { type: 'category', data: ['Q1', 'Q2', 'Q3', 'Q4'] },
        yAxis: { type: 'value' },
        series: [
            { name: 'Closed Won', type: 'bar', data: [420, 580, 690, 840] },
            { name: 'Pipeline', type: 'line', data: [600, 720, 810, 960] },
        ],
    },
});

const DATA_QUERY_JSON = JSON.stringify({
    interpretation: 'Enterprise segment accounts for 72% of Q4 bookings.',
    queryId: 'QRY-900',
    columns: [
        { name: 'Segment', displayName: 'Segment' },
        { name: 'Bookings', displayName: 'Bookings ($K)' },
    ],
    rows: [
        { Segment: 'Enterprise', Bookings: 720 },
        { Segment: 'Mid-Market', Bookings: 210 },
        { Segment: 'SMB', Bookings: 70 },
    ],
    metadata: { sql: 'SELECT Segment, SUM(Amount) AS Bookings FROM Deals GROUP BY Segment', executionTimeMs: 42 },
});

const USER_VIEW_JSON = JSON.stringify({
    userViewId: 'VIEW-555',
    userViewEntityName: 'MJ: Users',
    userViewType: 'Chart',
    title: 'Active Users by Role',
});

const HTML_ARTIFACT = `<!doctype html>
<html><head><style>body{font-family:sans-serif;}</style></head>
<body><h1>Executive Scorecard</h1><p>All metrics on track.</p></body></html>`;

const MARKDOWN_WITH_FRONTMATTER = `---
title: Release Notes
owner: Platform Team
---

# Mobile v6.3 Release

Native viewers now render **every** Library artifact cleanly.

:::mj-block
{"BlockType":"EntityView","Title":"Active Deals View","ViewID":"VIEW-999","EntityName":"Deals"}
:::`;

const RESEARCH_REPORT_JSON = JSON.stringify({
    goal: 'Evaluate competitor mobile offerings',
    sources: [{ url: 'https://example.com/1' }, { url: 'https://example.com/2' }],
    report: {
        title: 'Competitive Landscape',
        markdown: '## Findings\n\nNative rendering outperforms raw JSON by **10x** in usability.',
    },
});

const ML_EXPERIMENT_JSON = JSON.stringify({
    Name: 'Churn Prediction Run',
    Goal: 'Predict 90-day enterprise churn',
    TargetMetric: 'ROC AUC',
    GateOutcome: 'model',
    BestModel: { ID: 'MOD-1', Name: 'XGBoost v3' },
    Leaderboard: [
        { ModelName: 'XGBoost v3', Metric: 'ROC AUC', Score: 0.914, IsWinner: true },
        { ModelName: 'LightGBM v2', Metric: 'ROC AUC', Score: 0.892 },
    ],
    FeatureImportance: [
        { Feature: 'DaysSinceLastLogin', Importance: 0.42 },
        { Feature: 'SupportTicketCount', Importance: 0.27 },
    ],
    Markdown: '### Summary\n\nXGBoost v3 exceeded the production gate.',
});

const ARBITRARY_JSON = JSON.stringify({
    environmentName: 'production',
    maxRetries: 3,
    isEnabled: true,
    endpoints: { primary: 'https://api.example.com', region: 'us-east-1' },
});

describe('Mobile Library Native Viewers — Classification & No-Raw-JSON Rendering', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('renders ProseMirror / TipTap Docs JSON as rich native blocks (NEVER raw JSON)', async () => {
        const artifact = makeLoadedArtifact('Document', PROSEMIRROR_DOC_JSON);
        expect(artifact.kind).toBe('rich-doc');

        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(createElement(ArtifactContentView, { artifact }));
        });

        const text = collectText(renderer.toJSON());
        expect(text).toContain('Q4 Strategic Plan');
        expect(text).toContain('28% YoY');
        expect(text).toContain('Key Takeaway');
        expect(text).toContain('Expand EMEA footprint');
        expect(text).toContain('North America');
        expect(text).not.toContain('"type":"doc"');
        expect(text).not.toContain('"bulletList"');
        expect(renderer.root.findByProps({ testID: 'artifact-rich-doc-view' })).toBeDefined();

        await TestRenderer.act(async () => {
            renderer.unmount();
        });
    });

    it('renders EditorJS block JSON natively without raw JSON', async () => {
        const artifact = makeLoadedArtifact('Document', EDITORJS_DOC_JSON);
        expect(artifact.kind).toBe('rich-doc');

        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(createElement(ArtifactContentView, { artifact }));
        });

        const text = collectText(renderer.toJSON());
        expect(text).toContain('Product Architecture Brief');
        expect(text).toContain('Pure TypeScript parsers');
        expect(text).not.toContain('"blocks"');

        await TestRenderer.act(async () => {
            renderer.unmount();
        });
    });

    it('renders MJ Sheets WorkbookSpec JSON with sheet tabs & interactive formula bar (NEVER raw JSON)', async () => {
        const artifact = makeLoadedArtifact('Excel Spreadsheet', WORKBOOK_SPEC_JSON);
        expect(artifact.kind).toBe('spreadsheet');

        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(createElement(ArtifactContentView, { artifact }));
        });

        const initialText = collectText(renderer.toJSON());
        expect(initialText).toContain('2 Sheets');
        expect(initialText).toContain('Summary');
        expect(initialText).toContain('Assumptions');
        expect(initialText).toContain('$275,000');
        expect(initialText).toContain('Pipeline Deals');
        expect(initialText).not.toContain('WorkbookID');
        expect(initialText).not.toContain('"Worksheets"');

        // Tap formula cell B4 -> shows formula bar with `=SUM(B2:B3)`
        const cellB4 = renderer.root.findByProps({ testID: 'sheet-cell-B4' });
        await TestRenderer.act(async () => {
            (cellB4.props.onPress as () => void)();
        });
        expect(collectText(renderer.toJSON())).toContain('=SUM(B2:B3)');

        // Switch to sheet 2 ("Assumptions")
        const tab1 = renderer.root.findByProps({ testID: 'spreadsheet-tab-1' });
        await TestRenderer.act(async () => {
            (tab1.props.onPress as () => void)();
        });
        expect(collectText(renderer.toJSON())).toContain('24%');

        await TestRenderer.act(async () => {
            renderer.unmount();
        });
    });

    it('renders CSV artifacts natively as a spreadsheet grid', async () => {
        const csv = 'Account,Owner,ARR\n"Acme, Inc.",Jane,$250000\nGlobex,Bob,$180000';
        const artifact = makeLoadedArtifact('CSV', csv, { ContentType: 'text/csv' });
        expect(artifact.kind).toBe('spreadsheet');

        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(createElement(ArtifactContentView, { artifact }));
        });

        const text = collectText(renderer.toJSON());
        expect(text).toContain('CSV Table');
        expect(text).toContain('Acme, Inc.');
        expect(text).toContain('Globex');

        await TestRenderer.act(async () => {
            renderer.unmount();
        });
    });

    it('renders MJ Slides SlideDeckSpec JSON with navigation, KPIs & speaker notes (NEVER raw JSON)', async () => {
        const artifact = makeLoadedArtifact('Presentation', SLIDE_DECK_JSON);
        expect(artifact.kind).toBe('slide-deck');

        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(createElement(ArtifactContentView, { artifact }));
        });

        const slide1Text = collectText(renderer.toJSON());
        expect(slide1Text).toContain('Q4 Executive Highlights');
        expect(slide1Text).toContain('$18.4M');
        expect(slide1Text).toContain('+31% YoY');
        expect(slide1Text).not.toContain('SchemaVersion');
        expect(slide1Text).not.toContain('"SlideDeck"');

        // Expand Speaker Notes
        const notesBtn = renderer.root.findByProps({ testID: 'slide-speaker-notes-toggle' });
        await TestRenderer.act(async () => {
            (notesBtn.props.onPress as () => void)();
        });
        expect(collectText(renderer.toJSON())).toContain('net dollar retention');

        // Navigate to Slide 2
        const nextBtn = renderer.root.findByProps({ testID: 'slide-next-btn' });
        await TestRenderer.act(async () => {
            (nextBtn.props.onPress as () => void)();
        });
        expect(collectText(renderer.toJSON())).toContain('Product Roadmap');

        await TestRenderer.act(async () => {
            renderer.unmount();
        });
    });

    it('renders MJ Diagrams, Workflows, Whiteboards & Mermaid visually via SVG (NEVER raw JSON)', async () => {
        for (const [label, typeName, payload, expectedText] of [
            ['MJ Diagram', 'Diagram', DIAGRAM_DOC_JSON, 'Order Placed'],
            ['MJ Workflow', 'Workflow', WORKFLOW_DRAFT_JSON, 'Enrich Company'],
            ['MJ Whiteboard', 'Whiteboard', WHITEBOARD_JSON, 'Ship native Docs & Sheets'],
            ['Mermaid JSON', 'Diagram', JSON.stringify({ mermaid: 'flowchart LR\nA[Start] --> B[Finish]' }), 'Start'],
            ['Raw Mermaid', 'Diagram', 'flowchart TD\nIngest[Ingest Data] -->|Valid| Store[Store DB]', 'Ingest Data'],
        ] as const) {
            const artifact = makeLoadedArtifact(typeName, payload);
            expect(artifact.kind, label).toBe('diagram');

            let renderer!: TestRendererInstance;
            await TestRenderer.act(async () => {
                renderer = TestRenderer.create(createElement(ArtifactContentView, { artifact }));
            });

            const text = collectText(renderer.toJSON());
            expect(text, label).toContain(expectedText);
            expect(text, label).not.toContain('"StepsByID"');
            expect(text, label).not.toContain('"SourceNodeID"');
            expect(renderer.root.findByProps({ testID: 'artifact-diagram-view' })).toBeDefined();
            expect(renderer.root.findByProps({ testID: 'diagram-svg-canvas' })).toBeDefined();

            await TestRenderer.act(async () => {
                renderer.unmount();
            });
        }
    });

    it('renders ECharts Chart artifacts natively without falling back to raw JSON', async () => {
        const artifact = makeLoadedArtifact('Chart', ECHARTS_CHART_JSON, {
            ContentType: 'application/vnd.mj.echarts+json',
        });
        expect(artifact.kind).toBe('chart');
        expect(artifact.chart?.MultiSeries?.Series).toHaveLength(2);

        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(createElement(ArtifactContentView, { artifact }));
        });

        const text = collectText(renderer.toJSON());
        expect(text).toContain('Quarterly Pipeline');
        expect(text).not.toContain('"echarts"');
        expect(renderer.root.findByProps({ testID: 'artifact-chart-view' })).toBeDefined();

        await TestRenderer.act(async () => {
            renderer.unmount();
        });
    });

    it('renders Data / Query Builder JSON with Chart, Cards, Table modes & Open Query CTA', async () => {
        const artifact = makeLoadedArtifact('Data', DATA_QUERY_JSON);
        expect(artifact.kind).toBe('data');

        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(createElement(ArtifactContentView, { artifact }));
        });

        const text = collectText(renderer.toJSON());
        expect(text).toContain('Enterprise segment accounts for 72%');
        expect(text).toContain('Enterprise');
        expect(text).not.toContain('"queryId"');
        expect(renderer.root.findByProps({ testID: 'data-mode-chart' })).toBeDefined();
        expect(renderer.root.findByProps({ testID: 'data-mode-table' })).toBeDefined();

        // Switch to Table mode
        const tableTab = renderer.root.findByProps({ testID: 'data-mode-table' });
        await TestRenderer.act(async () => {
            (tableTab.props.onPress as () => void)();
        });
        expect(renderer.root.findByProps({ testID: 'data-artifact-table' })).toBeDefined();

        // Tap Open Query CTA -> routes to /explorer/query/[id]
        const queryBtn = renderer.root.findByProps({ testID: 'data-open-query-btn' });
        await TestRenderer.act(async () => {
            (queryBtn.props.onPress as () => void)();
        });
        expect(router.push).toHaveBeenCalledWith({
            pathname: '/explorer/query/[id]',
            params: { id: 'QRY-900' },
        });

        await TestRenderer.act(async () => {
            renderer.unmount();
        });
    });

    it('routes User View JSON artifacts directly to MobileUserViewViewer', async () => {
        const artifact = makeLoadedArtifact('Data', USER_VIEW_JSON);
        expect(artifact.kind).toBe('user-view');

        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(createElement(ArtifactContentView, { artifact }));
        });

        const json = renderer.toJSON() as TestRendererNode;
        expect(json.type).toBe('MobileUserViewViewer');

        await TestRenderer.act(async () => {
            renderer.unmount();
        });
    });

    it('renders HTML via sandboxed HtmlWebViewRenderer and Markdown+frontmatter+mj-block cleanly', async () => {
        const htmlArtifact = makeLoadedArtifact('HTML', HTML_ARTIFACT, { ContentType: 'text/html' });
        expect(htmlArtifact.kind).toBe('html');
        let r1!: TestRendererInstance;
        await TestRenderer.act(async () => {
            r1 = TestRenderer.create(createElement(ArtifactContentView, { artifact: htmlArtifact }));
        });
        expect(r1.root.findByProps({ testID: 'html-webview-renderer' })).toBeDefined();
        await TestRenderer.act(async () => {
            r1.unmount();
        });

        const mdArtifact = makeLoadedArtifact('Markdown Document', MARKDOWN_WITH_FRONTMATTER);
        expect(mdArtifact.kind).toBe('markdown');
        let r2!: TestRendererInstance;
        await TestRenderer.act(async () => {
            r2 = TestRenderer.create(createElement(ArtifactContentView, { artifact: mdArtifact }));
        });
        const mdText = collectText(r2.toJSON());
        expect(mdText).toContain('Mobile v6.3 Release');
        expect(mdText).toContain('Active Deals View');
        expect(mdText).not.toContain(':::mj-block');
        expect(mdText).not.toContain('"BlockType"');
        await TestRenderer.act(async () => {
            r2.unmount();
        });
    });

    it('renders Research Content and ML Experiment Results JSON natively (NEVER raw JSON)', async () => {
        const research = makeLoadedArtifact('Research Content', RESEARCH_REPORT_JSON);
        expect(research.kind).toBe('rich-doc');
        let r1!: TestRendererInstance;
        await TestRenderer.act(async () => {
            r1 = TestRenderer.create(createElement(ArtifactContentView, { artifact: research }));
        });
        expect(collectText(r1.toJSON())).toContain('Competitive Landscape');
        expect(collectText(r1.toJSON())).not.toContain('"report"');
        await TestRenderer.act(async () => {
            r1.unmount();
        });

        const ml = makeLoadedArtifact('ML Experiment Results', ML_EXPERIMENT_JSON);
        expect(ml.kind).toBe('rich-doc');
        let r2!: TestRendererInstance;
        await TestRenderer.act(async () => {
            r2 = TestRenderer.create(createElement(ArtifactContentView, { artifact: ml }));
        });
        const mlText = collectText(r2.toJSON());
        expect(mlText).toContain('XGBoost v3');
        expect(mlText).toContain('DaysSinceLastLogin');
        expect(mlText).not.toContain('"GateOutcome"');
        await TestRenderer.act(async () => {
            r2.unmount();
        });
    });

    it('renders genuine arbitrary JSON with structured collapsible inspector + Raw JSON toggle', async () => {
        const artifact = makeLoadedArtifact('JSON', ARBITRARY_JSON);
        expect(artifact.kind).toBe('json');

        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(createElement(ArtifactContentView, { artifact }));
        });

        // Default is Structured tree, NOT raw JSON
        expect(renderer.root.findByProps({ testID: 'json-structured-tree' })).toBeDefined();
        const structuredText = collectText(renderer.toJSON());
        expect(structuredText).toContain('Environment Name');
        expect(structuredText).toContain('production');
        expect(structuredText).toContain('Max Retries');
        expect(structuredText).toContain('Yes');
        expect(structuredText).not.toContain('"environmentName"');

        // Toggle to Raw JSON on demand
        const rawTab = renderer.root.findByProps({ testID: 'json-mode-raw' });
        await TestRenderer.act(async () => {
            (rawTab.props.onPress as () => void)();
        });
        expect(renderer.root.findByProps({ testID: 'json-raw-view' })).toBeDefined();
        expect(collectText(renderer.toJSON())).toContain('environmentName');

        await TestRenderer.act(async () => {
            renderer.unmount();
        });
    });
});

describe('Library Card Preview Sanitization, Icons & Project Link Routing', () => {
    it('never leaks raw JSON strings in card previews or copyable text', () => {
        expect(LooksLikeRawJsonText(PROSEMIRROR_DOC_JSON)).toBe(true);
        expect(LooksLikeRawJsonText('{"type":"doc","content":[{"type":"para')).toBe(true);
        expect(LooksLikeRawJsonText('Quarterly executive brief')).toBe(false);

        const docPrev = ExtractHumanReadablePreview(PROSEMIRROR_DOC_JSON, undefined, 'Document');
        expect(docPrev).toContain('Revenue grew 28% YoY');
        expect(docPrev).not.toContain('{');

        const sheetPrev = ExtractHumanReadablePreview(null, WORKBOOK_SPEC_JSON, 'Excel Spreadsheet');
        expect(sheetPrev).toContain('2 sheets');
        expect(sheetPrev).not.toContain('{');

        const slidePrev = ExtractHumanReadablePreview(null, SLIDE_DECK_JSON, 'Presentation');
        expect(slidePrev).toContain('2 slides');
        expect(slidePrev).not.toContain('{');

        const diagramPrev = ExtractHumanReadablePreview(null, DIAGRAM_DOC_JSON, 'Diagram');
        expect(diagramPrev).toContain('3 elements');
        expect(diagramPrev).not.toContain('{');

        const copyDoc = ExtractCopyableArtifactText({
            Name: 'Q4 Plan',
            TypeName: 'Document',
            Kind: 'rich-doc',
            Content: PROSEMIRROR_DOC_JSON,
        });
        expect(copyDoc).toContain('Q4 Strategic Plan');
        expect(copyDoc).not.toContain('"type":"doc"');
    });

    it('never renders raw JSON inside Library Docs tab cards even when Description holds raw JSON', async () => {
        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(
                createElement(MobileLibraryBody, {
                    Snapshot: {
                        Projects: [],
                        Artifacts: [
                            {
                                ID: 'A-1',
                                Name: 'Q4 Strategy',
                                Description: PROSEMIRROR_DOC_JSON,
                                ArtifactType: 'Document',
                                Source: 'artifact',
                            },
                            {
                                ID: 'A-2',
                                Name: 'Revenue Model',
                                Description: WORKBOOK_SPEC_JSON,
                                ArtifactType: 'Excel Spreadsheet',
                                Source: 'artifact',
                            },
                        ],
                        Collections: [],
                        Files: [],
                    },
                    Loading: false,
                    ErrorMessage: null,
                    ActiveTab: 'artifacts',
                    SearchQuery: '',
                    ArtifactTypeFilter: null,
                    SelectedProject: null,
                    SelectedProjectLinks: [],
                    LoadingProjectLinks: false,
                    SelectedCollection: null,
                    SelectedCollectionArtifacts: [],
                    LoadingCollectionArtifacts: false,
                    OnSelectTab: vi.fn(),
                    OnSearchChange: vi.fn(),
                    OnSelectArtifactType: vi.fn(),
                    OnOpenProject: vi.fn(),
                    OnCloseProject: vi.fn(),
                    OnOpenCollection: vi.fn(),
                    OnCloseCollection: vi.fn(),
                    OnOpenArtifact: vi.fn(),
                    OnOpenProjectLink: vi.fn(),
                    OnOpenFile: vi.fn(),
                    OnRefresh: vi.fn(),
                }),
            );
        });

        const text = collectText(renderer.toJSON());
        expect(text).toContain('Q4 Strategy');
        expect(text).toContain('Revenue grew 28% YoY');
        expect(text).toContain('2 sheets');
        expect(text).not.toContain('"type":"doc"');
        expect(text).not.toContain('"WorkbookID"');

        await TestRenderer.act(async () => {
            renderer.unmount();
        });
    });

    it('maps every Project Record Link entity to its true native mobile viewer kind', () => {
        expect(ResolveProjectLinkNavigationKind('MJ: Artifacts')).toBe('artifact');
        expect(ResolveProjectLinkNavigationKind('MJ: Conversation Artifacts')).toBe('artifact');
        expect(ResolveProjectLinkNavigationKind('MJ: Artifact Versions')).toBe('artifact-version');
        expect(ResolveProjectLinkNavigationKind('MJ: User Views')).toBe('user-view');
        expect(ResolveProjectLinkNavigationKind('MJ: Queries')).toBe('query');
        expect(ResolveProjectLinkNavigationKind('MJ: Dashboards')).toBe('dashboard');
        expect(ResolveProjectLinkNavigationKind('MJ: Conversations')).toBe('conversation');
        expect(ResolveProjectLinkNavigationKind('MJ: Inbox Threads')).toBe('inbox-thread');
        expect(ResolveProjectLinkNavigationKind('MJ: Collections')).toBe('collection');
        expect(ResolveProjectLinkNavigationKind('Contacts')).toBe('record');
    });

    it('assigns distinct visual icons for Docs, Sheets, Slides, Diagrams, Charts, and Data', () => {
        expect(ResolveArtifactVisualMeta('Excel Spreadsheet').ShortLabel).toBe('Sheet');
        expect(ResolveArtifactVisualMeta('Presentation').ShortLabel).toBe('Slides');
        expect(ResolveArtifactVisualMeta('Diagram').ShortLabel).toBe('Diagram');
        expect(ResolveArtifactVisualMeta('Workflow').ShortLabel).toBe('Workflow');
        expect(ResolveArtifactVisualMeta('Chart').ShortLabel).toBe('Chart');
        expect(ResolveArtifactVisualMeta('Markdown Document').ShortLabel).toBe('Doc');
    });

    it('supports Copy (clean text), Share, Retry, and non-destructive version error in MobileArtifactViewerBody', async () => {
        const artifact = makeLoadedArtifact('Document', PROSEMIRROR_DOC_JSON, {
            Name: 'Q4 Strategic Plan',
            Description: PROSEMIRROR_DOC_JSON,
        });
        const onRetry = vi.fn();
        const onDismissVerErr = vi.fn();

        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(
                createElement(MobileArtifactViewerBody, {
                    Artifact: artifact,
                    Loading: false,
                    ErrorMessage: null,
                    VersionErrorMessage: 'Could not load v1 right now.',
                    SelectedVersionNumber: null,
                    OnSelectVersion: vi.fn(),
                    OnRetry: onRetry,
                    OnDismissVersionError: onDismissVerErr,
                    OnClose: vi.fn(),
                }),
            );
        });

        // Non-destructive version error banner appears WITHOUT hiding the rendered doc
        expect(renderer.root.findByProps({ testID: 'artifact-version-error' })).toBeDefined();
        expect(renderer.root.findByProps({ testID: 'artifact-rich-doc-view' })).toBeDefined();
        expect(collectText(renderer.toJSON())).not.toContain('"type":"doc"');

        // Copy button copies clean human-readable text, NOT raw JSON
        const copyBtn = renderer.root.findByProps({ testID: 'artifact-viewer-copy-btn' });
        await TestRenderer.act(async () => {
            await (copyBtn.props.onPress as () => Promise<void>)();
        });
        expect(Clipboard.setStringAsync).toHaveBeenCalledWith(expect.stringContaining('Q4 Strategic Plan'));
        expect(Clipboard.setStringAsync).not.toHaveBeenCalledWith(expect.stringContaining('"type":"doc"'));

        // Share button invokes Share.share with clean text
        const shareBtn = renderer.root.findByProps({ testID: 'artifact-viewer-share-btn' });
        await TestRenderer.act(async () => {
            await (shareBtn.props.onPress as () => Promise<void>)();
        });
        expect(Share.share).toHaveBeenCalledWith(
            expect.objectContaining({ title: 'Q4 Strategic Plan' }),
        );

        await TestRenderer.act(async () => {
            renderer.unmount();
        });

        // Error state displays Retry button
        let errRenderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            errRenderer = TestRenderer.create(
                createElement(MobileArtifactViewerBody, {
                    Artifact: null,
                    Loading: false,
                    ErrorMessage: 'Network timeout',
                    SelectedVersionNumber: null,
                    OnSelectVersion: vi.fn(),
                    OnRetry: onRetry,
                    OnClose: vi.fn(),
                }),
            );
        });
        const retryBtn = errRenderer.root.findByProps({ testID: 'artifact-viewer-retry-btn' });
        await TestRenderer.act(async () => {
            (retryBtn.props.onPress as () => void)();
        });
        expect(onRetry).toHaveBeenCalledTimes(1);

        await TestRenderer.act(async () => {
            errRenderer.unmount();
        });
    });

    it('renders empty ProseMirror doc, empty SlideDeckSpec, and Data+chartSpec payloads cleanly without raw JSON', async () => {
        const emptyDoc = makeLoadedArtifact('Document', JSON.stringify({ type: 'doc', content: [] }));
        expect(emptyDoc.kind).toBe('rich-doc');
        let r1!: TestRendererInstance;
        await TestRenderer.act(async () => {
            r1 = TestRenderer.create(createElement(ArtifactContentView, { artifact: emptyDoc }));
        });
        expect(collectText(r1.toJSON())).toContain('This document is empty');
        expect(collectText(r1.toJSON())).not.toContain('"type"');
        await TestRenderer.act(async () => {
            r1.unmount();
        });

        const emptyDeck = makeLoadedArtifact(
            'Presentation',
            JSON.stringify({ SchemaVersion: '1.0', DeckID: 'DECK-EMPTY', Title: 'Draft', AspectRatio: '16:9', Theme: {}, Master: {}, Slides: [] }),
        );
        expect(emptyDeck.kind).toBe('slide-deck');
        let r2!: TestRendererInstance;
        await TestRenderer.act(async () => {
            r2 = TestRenderer.create(createElement(ArtifactContentView, { artifact: emptyDeck }));
        });
        expect(collectText(r2.toJSON())).toContain('no slides');
        expect(collectText(r2.toJSON())).not.toContain('DeckID');
        await TestRenderer.act(async () => {
            r2.unmount();
        });

        const dataWithChart = makeLoadedArtifact(
            'Report',
            JSON.stringify({
                interpretation: 'Regional ARR breakdown',
                columns: [{ name: 'Region' }, { name: 'ARR' }],
                rows: [
                    { Region: 'NA', ARR: 420 },
                    { Region: 'EMEA', ARR: 280 },
                ],
                chartSpec: { chartType: 'bar', labels: ['NA', 'EMEA'], data: [420, 280] },
            }),
        );
        expect(dataWithChart.kind).toBe('data');
        let r3!: TestRendererInstance;
        await TestRenderer.act(async () => {
            r3 = TestRenderer.create(createElement(ArtifactContentView, { artifact: dataWithChart }));
        });
        // Defaults to Chart mode when chartSpec is supplied, while keeping Cards & Table tabs
        expect(r3.root.findByProps({ testID: 'data-artifact-chart' })).toBeDefined();
        expect(r3.root.findByProps({ testID: 'data-mode-cards' })).toBeDefined();
        expect(r3.root.findByProps({ testID: 'data-mode-table' })).toBeDefined();
        expect(collectText(r3.toJSON())).not.toContain('"chartSpec"');
        await TestRenderer.act(async () => {
            r3.unmount();
        });
    });
});

describe('Adversarial Review Regression Tests (P0 & P1)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('P0 #1: enforces originWhitelist=["*"] on HtmlWebViewRenderer and blocks dangerous URL schemes everywhere', async () => {
        expect(IsSafeExternalUrl('https://memberjunction.com/docs')).toBe(true);
        expect(IsSafeExternalUrl('http://localhost:4201')).toBe(true);
        expect(IsSafeExternalUrl('javascript:alert(1)')).toBe(false);
        expect(IsSafeExternalUrl('tel:+15551234567')).toBe(false);
        expect(IsSafeExternalUrl('file:///etc/passwd')).toBe(false);
        expect(IsSafeExternalUrl('data:text/html,<script>alert(1)</script>')).toBe(false);
        expect(IsSafeExternalUrl('myapp://steal-token')).toBe(false);

        expect(IsSafeImageUri('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==')).toBe(true);
        expect(IsSafeImageUri('https://cdn.example.com/chart.png')).toBe(true);
        expect(IsSafeImageUri('data:image/svg+xml;base64,PHN2Zz48c2NyaXB0Lz48L3N2Zz4=')).toBe(false);
        expect(IsSafeImageUri('javascript:alert(1)')).toBe(false);

        OpenSafeExternalUrl('javascript:alert(1)');
        OpenSafeExternalUrl('tel:911');
        expect(Linking.openURL).not.toHaveBeenCalled();

        OpenSafeExternalUrl('https://memberjunction.com');
        expect(Linking.openURL).toHaveBeenCalledWith('https://memberjunction.com');

        // HtmlWebViewRenderer mounts native WebView with originWhitelist={['*']} so react-native-webview
        // NEVER bypasses onShouldStartLoadWithRequest into Linking.openURL.
        let r!: TestRendererInstance;
        await TestRenderer.act(async () => {
            r = TestRenderer.create(createElement(HtmlWebViewRenderer, { Html: '<p>Hello</p>' }));
        });
        const wv = r.root.findByProps({ javaScriptEnabled: true });
        expect(wv.props.originWhitelist).toEqual(['*']);
        await TestRenderer.act(async () => {
            r.unmount();
        });

        // HtmlRenderer and MarkdownView also block dangerous link schemes
        vi.mocked(Linking.openURL).mockClear();
        let rHtml!: TestRendererInstance;
        await TestRenderer.act(async () => {
            rHtml = TestRenderer.create(
                createElement(HtmlRenderer, { html: '<p><a href="javascript:alert(1)">Bad</a></p>' }),
            );
        });
        const badHtmlLinks = rHtml.root.findAllByType('Text').filter((el) => typeof el.props.onPress === 'function');
        for (const link of badHtmlLinks) {
            (link.props.onPress as () => void)();
        }
        expect(Linking.openURL).not.toHaveBeenCalled();
        await TestRenderer.act(async () => {
            rHtml.unmount();
        });

        let rMd!: TestRendererInstance;
        await TestRenderer.act(async () => {
            rMd = TestRenderer.create(createElement(MarkdownView, { value: '[Bad](tel:+15550000)' }));
        });
        const badMdLinks = rMd.root.findAllByType('Text').filter((el) => typeof el.props.onPress === 'function');
        for (const link of badMdLinks) {
            (link.props.onPress as () => void)();
        }
        expect(Linking.openURL).not.toHaveBeenCalled();
        await TestRenderer.act(async () => {
            rMd.unmount();
        });
    });

    it('P0 #2: handles valid JSON payloads containing null items/tables/rows without crashing', async () => {
        const payloads = [
            { type: 'JSON', raw: '[{"ok":true},null]' },
            { type: 'Data', raw: '{"tables":[null]}' },
            { type: 'Data', raw: '{"rows":[{"k":"North","v":2},null]}' },
        ];
        for (const p of payloads) {
            const art = makeLoadedArtifact(p.type, p.raw);
            let r!: TestRendererInstance;
            await TestRenderer.act(async () => {
                r = TestRenderer.create(createElement(ArtifactContentView, { artifact: art }));
            });
            expect(r.toJSON()).not.toBeNull();
            await TestRenderer.act(async () => {
                r.unmount();
            });
        }
    });

    it('P1 #3: resets Spreadsheet & Diagram renderer state cleanly when switching versions', async () => {
        const v1Sheet = JSON.stringify({
            WorkbookID: 'WB-1',
            Title: 'Budget',
            Worksheets: [{ SheetID: 's1', Name: 'V1', Cells: { A1: { DisplayValue: 'OLD_V1_CELL' } } }],
        });
        const v2Sheet = JSON.stringify({
            WorkbookID: 'WB-1',
            Title: 'Budget',
            Worksheets: [{ SheetID: 's2', Name: 'V2', Cells: { A1: { DisplayValue: 'NEW_V2_CELL' } } }],
        });
        const artifact = makeLoadedArtifact('Excel Spreadsheet', v1Sheet);
        const versioned: LoadedArtifact = {
            ...artifact,
            Version: 1,
            VersionCount: 2,
            VersionID: 'ver-1',
            Versions: [
                {
                    ID: 'ver-2',
                    VersionNumber: 2,
                    Name: 'Budget v2',
                    Description: null,
                    Content: v2Sheet,
                    ContentLoaded: true,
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
                    Name: 'Budget v1',
                    Description: null,
                    Content: v1Sheet,
                    ContentLoaded: true,
                    MimeType: 'application/json',
                    ContentMode: 'Text',
                    FileName: null,
                    FileID: null,
                    ContentSizeBytes: null,
                    CreatedAt: null,
                },
            ],
        };

        let r!: TestRendererInstance;
        await TestRenderer.act(async () => {
            r = TestRenderer.create(
                createElement(MobileArtifactViewerBody, {
                    Artifact: versioned,
                    Loading: false,
                    ErrorMessage: null,
                    SelectedVersionNumber: 1,
                    OnSelectVersion: vi.fn(),
                    OnClose: vi.fn(),
                }),
            );
        });

        // Select cell A1 on v1 so formula inspector bar shows OLD_V1_CELL
        const cellA1 = r.root.findByProps({ testID: 'sheet-cell-A1' });
        await TestRenderer.act(async () => {
            (cellA1.props.onPress as () => void)();
        });
        expect(collectText(r.toJSON())).toContain('OLD_V1_CELL');

        // Switch to v2 -> formula inspector MUST reset and OLD_V1_CELL must disappear!
        await TestRenderer.act(async () => {
            r.update(
                createElement(MobileArtifactViewerBody, {
                    Artifact: versioned,
                    Loading: false,
                    ErrorMessage: null,
                    SelectedVersionNumber: 2,
                    OnSelectVersion: vi.fn(),
                    OnClose: vi.fn(),
                }),
            );
        });
        const v2Text = collectText(r.toJSON());
        expect(v2Text).toContain('NEW_V2_CELL');
        expect(v2Text).not.toContain('OLD_V1_CELL');

        await TestRenderer.act(async () => {
            r.unmount();
        });
    });

    it('P1 #4: rapid version switching (v2 -> unloaded v1 -> v2) never lets late v1 response override v2', async () => {
        let resolveV1!: (content: string) => void;
        const v1Promise = new Promise<string>((res) => {
            resolveV1 = res;
        });
        viewerMockState.loadVersionContent.mockReturnValueOnce(v1Promise);

        const baseV2 = makeLoadedArtifact('Markdown Document', '# Version 2 Final');
        viewerMockState.artifact = {
            ...baseV2,
            Version: 2,
            VersionCount: 2,
            VersionID: 'ver-2',
            Source: 'artifact',
            Versions: [
                {
                    ID: 'ver-2',
                    VersionNumber: 2,
                    Name: 'Doc v2',
                    Description: null,
                    Content: '# Version 2 Final',
                    ContentLoaded: true,
                    MimeType: 'text/markdown',
                    ContentMode: 'Text',
                    FileName: null,
                    FileID: null,
                    ContentSizeBytes: null,
                    CreatedAt: null,
                },
                {
                    ID: 'ver-1',
                    VersionNumber: 1,
                    Name: 'Doc v1',
                    Description: null,
                    Content: '',
                    ContentLoaded: false,
                    MimeType: 'text/markdown',
                    ContentMode: 'Text',
                    FileName: null,
                    FileID: null,
                    ContentSizeBytes: null,
                    CreatedAt: null,
                },
            ],
        };

        let r!: TestRendererInstance;
        await TestRenderer.act(async () => {
            r = TestRenderer.create(
                createElement(MobileArtifactViewer, {
                    ArtifactID: baseV2.id,
                    Source: 'artifact',
                    OnClose: vi.fn(),
                }),
            );
        });
        expect(collectText(r.toJSON())).toContain('Version 2 Final');

        // User selects unloaded v1, then immediately switches back to already-loaded v2
        const pill1 = r.root.findByProps({ testID: 'artifact-version-pill-1' });
        const pill2 = r.root.findByProps({ testID: 'artifact-version-pill-2' });
        await TestRenderer.act(async () => {
            (pill1.props.onPress as () => void)();
            (pill2.props.onPress as () => void)();
        });

        // Late v1 network fetch finishes after user already chose v2
        await TestRenderer.act(async () => {
            resolveV1('# Stale Version 1 Content');
            await Promise.resolve();
            await Promise.resolve();
        });

        const finalText = collectText(r.toJSON());
        expect(finalText).toContain('Version 2 Final');
        expect(finalText).not.toContain('Stale Version 1 Content');

        await TestRenderer.act(async () => {
            r.unmount();
        });
    });

    it('P1 #5: never leaks raw JSON or :::mj-block directives in previews, Project/Collection descriptions, or Copy/Share', async () => {
        const mdWithBlock =
            'Intro text\n\n:::mj-block\n{"BlockType":"EntityView","Title":"Pipeline View","EntityName":"Deals"}\n:::';
        const mdPreview = ExtractHumanReadablePreview(mdWithBlock);
        expect(mdPreview).toContain('Pipeline View');
        expect(mdPreview).not.toContain(':::mj-block');
        expect(mdPreview).not.toContain('"BlockType"');

        // Truncated pretty-printed JSON array
        const prettyTrunc = '[\n  {\n    "secretKey": 123';
        expect(LooksLikeRawJsonText(prettyTrunc)).toBe(true);
        expect(ExtractHumanReadablePreview(prettyTrunc, undefined, 'Data')).not.toContain('"secretKey"');

        // Empty ProseMirror doc copy MUST NOT leak raw JSON
        expect(
            ExtractCopyableArtifactText({
                Name: 'Empty',
                TypeName: 'Document',
                Kind: 'rich-doc',
                Content: JSON.stringify({ type: 'doc', content: [] }),
            }),
        ).toBe('');

        // Slide with mj-block copy MUST NOT leak raw block JSON
        const slideWithBlock = JSON.stringify({
            SchemaVersion: '1.0',
            DeckID: 'D-BLK',
            Title: 'Live Deck',
            Slides: [
                {
                    SlideID: 's1',
                    SlideNumber: 1,
                    Title: 'Live Metrics',
                    Regions: [
                        {
                            RegionID: 'r1',
                            Kind: 'mj-block',
                            Label: 'Pipeline',
                            BlockSpec: { Kind: 'EntityView', Title: 'Active Deals', EntityName: 'Deals', ViewID: 'V-1' },
                        },
                    ],
                },
            ],
        });
        const copiedDeck = ExtractCopyableArtifactText({
            Name: 'Live Deck',
            TypeName: 'Presentation',
            Kind: 'slide-deck',
            Content: slideWithBlock,
        });
        expect(copiedDeck).toContain('Active Deals');
        expect(copiedDeck).not.toContain('"BlockSpec"');
        expect(copiedDeck).not.toContain('"ViewID"');

        // Data artifact copy produces clean TSV (NO raw SQL or serialized JSON metadata)
        const copiedData = ExtractCopyableArtifactText({
            Name: 'Bookings',
            TypeName: 'Data',
            Kind: 'data',
            Content: JSON.stringify({
                interpretation: 'Top regions',
                rows: [
                    { Region: 'NA', ARR: 500 },
                    { Region: 'EMEA', ARR: 300 },
                ],
                metadata: { sql: 'SELECT * FROM SecretInternalTable' },
            }),
        });
        expect(copiedData).toContain('Top regions');
        expect(copiedData).toContain('Region\tARR');
        expect(copiedData).not.toContain('SecretInternalTable');
        expect(copiedData).not.toContain('"metadata"');

        // Project & Collection raw JSON descriptions are sanitized in MobileLibraryBody
        let rLib!: TestRendererInstance;
        await TestRenderer.act(async () => {
            rLib = TestRenderer.create(
                createElement(MobileLibraryBody, {
                    Snapshot: {
                        Projects: [
                            {
                                ID: 'P-1',
                                ParentID: null,
                                Name: 'Launch',
                                Description: '{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"Clean project summary"}]}]}',
                                Color: null,
                                Icon: null,
                                IsPersonal: false,
                                SubprojectCount: 0,
                                LinkedItemCount: 0,
                                UpdatedAt: null,
                            },
                        ],
                        Artifacts: [],
                        Collections: [
                            {
                                ID: 'C-1',
                                ParentID: null,
                                Name: 'Curated',
                                Description: ':::mj-block\n{"BlockType":"EntityView","Title":"Saved Accounts"}\n:::',
                                Color: null,
                                Icon: null,
                                ArtifactCount: 1,
                                UpdatedAt: null,
                            },
                        ],
                        Files: [],
                    },
                    Loading: false,
                    ErrorMessage: null,
                    ActiveTab: 'projects',
                    SearchQuery: '',
                    ArtifactTypeFilter: null,
                    SelectedProject: null,
                    SelectedProjectLinks: [],
                    LoadingProjectLinks: false,
                    SelectedCollection: null,
                    SelectedCollectionArtifacts: [],
                    LoadingCollectionArtifacts: false,
                    OnSelectTab: vi.fn(),
                    OnSearchChange: vi.fn(),
                    OnSelectArtifactType: vi.fn(),
                    OnOpenProject: vi.fn(),
                    OnCloseProject: vi.fn(),
                    OnOpenCollection: vi.fn(),
                    OnCloseCollection: vi.fn(),
                    OnOpenArtifact: vi.fn(),
                    OnOpenProjectLink: vi.fn(),
                    OnOpenFile: vi.fn(),
                    OnRefresh: vi.fn(),
                }),
            );
        });
        const libText = collectText(rLib.toJSON());
        expect(libText).toContain('Clean project summary');
        expect(libText).not.toContain('"type":"doc"');
        await TestRenderer.act(async () => {
            rLib.unmount();
        });
    });

    it('P1 #6: renders native Search Result Set { Query, Results: [...] } artifacts cleanly', async () => {
        const searchPayload = JSON.stringify({
            Query: 'enterprise renewal risk',
            Results: [
                { ID: 'R-1', Title: 'Acme Corp Q4 Risk Brief', EntityName: 'Accounts', Score: 0.94, Snippet: 'Renewal due in 30 days' },
                { ID: 'R-2', Title: 'Globex Expansion Notes', EntityName: 'Opportunities', Score: 0.88, Snippet: 'Multi-year upsell' },
            ],
        });
        const art = makeLoadedArtifact('Search Result Set', searchPayload);
        expect(art.kind).toBe('data');

        let r!: TestRendererInstance;
        await TestRenderer.act(async () => {
            r = TestRenderer.create(createElement(ArtifactContentView, { artifact: art }));
        });
        const text = collectText(r.toJSON());
        expect(text).toContain('enterprise renewal risk');
        expect(text).toContain('Acme Corp Q4 Risk Brief');
        expect(text).toContain('Globex Expansion Notes');
        expect(text).not.toContain('No tabular data');
        await TestRenderer.act(async () => {
            r.unmount();
        });
    });

    it('P1 #7: supports Chart.js payloads, preserves null gaps in ECharts multi-series, and renders multi-series inside DataArtifactView', async () => {
        const chartJs = ParseChartSpec({
            type: 'bar',
            data: {
                labels: ['Q1', 'Q2'],
                datasets: [
                    { label: 'Actual', data: [120, 180] },
                    { label: 'Target', data: [100, null] },
                ],
            },
            options: { plugins: { title: { text: 'Chart.js Revenue' } } },
        });
        expect(chartJs).not.toBeNull();
        expect(chartJs?.title).toBe('Chart.js Revenue');
        expect(chartJs?.MultiSeries?.Series).toHaveLength(2);
        expect(chartJs?.MultiSeries?.Series[1]?.Data).toEqual([100, null]);

        // ECharts missing values remain null, NEVER coerced to 0
        const echartsWithGap = ParseChartSpec({
            engine: 'echarts',
            option: {
                xAxis: { type: 'category', data: ['Jan', 'Feb'] },
                series: [
                    { name: 'Series A', type: 'line', data: [3, null] },
                    { name: 'Series B', type: 'bar', data: [5, 7] },
                ],
            },
        });
        expect(echartsWithGap?.MultiSeries?.Series[0]?.Data).toEqual([3, null]);

        // DataArtifactView renders multi-series chartSpec via ViewChart (all series visible in legend)
        const dataMultiSeries = makeLoadedArtifact(
            'Data',
            JSON.stringify({
                rows: [{ Period: 'Q1', Actual: 120, Target: 100 }],
                chartSpec: {
                    type: 'bar',
                    data: {
                        labels: ['Q1', 'Q2'],
                        datasets: [
                            { label: 'Actual ARR', data: [120, 180] },
                            { label: 'Target ARR', data: [100, 150] },
                        ],
                    },
                },
            }),
        );
        let r!: TestRendererInstance;
        await TestRenderer.act(async () => {
            r = TestRenderer.create(createElement(ArtifactContentView, { artifact: dataMultiSeries }));
        });
        const text = collectText(r.toJSON());
        expect(text).toContain('Actual ARR');
        expect(text).toContain('Target ARR');
        await TestRenderer.act(async () => {
            r.unmount();
        });
    });

    it('P1 #8: preserves cells past row 200 and column 30, reports exact dimensions, and copies the user-selected worksheet', async () => {
        const bigWorkbookJson = JSON.stringify({
            WorkbookID: 'WB-BIG',
            Title: 'Large Model',
            Worksheets: [
                {
                    SheetID: 'S-1',
                    Name: 'Sheet One',
                    Cells: {
                        A1: { DisplayValue: 'TopLeft' },
                        A201: { DisplayValue: 'Row201Value' },
                        AE1: { DisplayValue: 'Col31Value' },
                    },
                },
                {
                    SheetID: 'S-2',
                    Name: 'Sheet Two',
                    Cells: {
                        A1: { DisplayValue: 'SecondSheetCell' },
                    },
                },
            ],
        });

        const parsed = ParseWorkbookArtifact(JSON.parse(bigWorkbookJson));
        expect(parsed).not.toBeNull();
        expect(parsed?.Sheets[0]?.TotalRowCount).toBe(201);
        expect(parsed?.Sheets[0]?.TotalColumnCount).toBe(31);
        expect(parsed?.Sheets[0]?.PopulatedCellCount).toBe(3);

        // Copying sheet index 1 copies Sheet Two, NOT Sheet One!
        const copiedSecond = ExtractCopyableArtifactText({
            Name: 'Large Model',
            TypeName: 'Excel Spreadsheet',
            Kind: 'spreadsheet',
            Content: bigWorkbookJson,
            ActiveSheetIndex: 1,
        });
        expect(copiedSecond).toContain('SecondSheetCell');
        expect(copiedSecond).not.toContain('TopLeft');

        // Viewer shows exact 201 × 31 dimensions and column pager reaches AE1
        const art = makeLoadedArtifact('Excel Spreadsheet', bigWorkbookJson);
        let r!: TestRendererInstance;
        await TestRenderer.act(async () => {
            r = TestRenderer.create(createElement(ArtifactContentView, { artifact: art }));
        });
        expect(collectText(r.toJSON()).replace(/\s+/g, ' ')).toContain('201 × 31');
        expect(collectText(r.toJSON())).toContain('Row201Value');
        const nextColBtn = r.root.findByProps({ testID: 'spreadsheet-col-next' });
        await TestRenderer.act(async () => {
            (nextColBtn.props.onPress as () => void)();
        });
        expect(collectText(r.toJSON())).toContain('Col31Value');
        await TestRenderer.act(async () => {
            r.unmount();
        });
    });

    it('P1 #9: MobileInboxScreen opens thread detail immediately when InitialOpenThreadDetail is true', async () => {
        let r!: TestRendererInstance;
        await TestRenderer.act(async () => {
            r = TestRenderer.create(
                createElement(MobileInboxScreen, {
                    InitialThreadKey: 'THREAD-99',
                    InitialOpenThreadDetail: true,
                    InitialThreads: [
                        {
                            ThreadKey: 'THREAD-99',
                            Subject: 'Board Sign-Off',
                            SenderName: 'Alex Morgan',
                            Preview: 'Approved for Q4 launch.',
                            ReceivedLabel: '2m ago',
                            IsUnread: true,
                            IsShared: false,
                            IsExternal: false,
                            Channel: 'outlook',
                            LinkedEntities: [],
                        },
                    ],
                }),
            );
        });
        expect(r.root.findByProps({ testID: 'mobile-inbox-thread-detail' })).toBeDefined();
        await TestRenderer.act(async () => {
            r.unmount();
        });
    });

    it('P1 #11: preserves VersionID, ExtraFilter, Parameters, DashboardID, and Slide ArtifactID when navigating MJ blocks', async () => {
        const mdWithFullBlocks = [
            ':::mj-block',
            '{"Kind":"Artifact","Title":"Pinned Deck","ArtifactID":"ART-55","VersionID":"VER-9"}',
            ':::',
            ':::mj-block',
            '{"Kind":"DashboardPart","Title":"Exec Dashboard","DashboardID":"DASH-7"}',
            ':::',
            ':::mj-block',
            '{"Kind":"EntityView","Title":"Active Deals","ViewID":"VIEW-3","EntityName":"Deals","ExtraFilter":"Stage=\'Open\'"}',
            ':::',
            ':::mj-block',
            '{"Kind":"SavedQuery","Title":"Regional ARR","QueryID":"QRY-8","Parameters":{"Region":"EMEA"}}',
            ':::',
        ].join('\n');

        const art = makeLoadedArtifact('Markdown Document', mdWithFullBlocks);
        let r!: TestRendererInstance;
        await TestRenderer.act(async () => {
            r = TestRenderer.create(createElement(ArtifactContentView, { artifact: art }));
        });
        const cards = r.root.findAllByProps({ testID: 'artifact-mj-block-card' });
        expect(cards).toHaveLength(4);
        for (const card of cards) {
            (card.props.onPress as () => void)();
        }
        expect(router.push).toHaveBeenCalledWith({
            pathname: '/artifact/[id]',
            params: { id: 'ART-55', source: 'artifact', versionId: 'VER-9' },
        });
        expect(router.push).toHaveBeenCalledWith({
            pathname: '/explorer/dashboard/[id]',
            params: { id: 'DASH-7' },
        });
        expect(router.push).toHaveBeenCalledWith({
            pathname: '/explorer/view/[id]',
            params: { id: 'VIEW-3', entity: 'Deals', extraFilter: "Stage='Open'" },
        });
        expect(router.push).toHaveBeenCalledWith({
            pathname: '/explorer/query/[id]',
            params: { id: 'QRY-8', parameters: JSON.stringify({ Region: 'EMEA' }) },
        });
        await TestRenderer.act(async () => {
            r.unmount();
        });

        // Slide embedded Artifact block routes with ArtifactID + VersionID
        vi.mocked(router.push).mockClear();
        const slideArt = makeLoadedArtifact(
            'Presentation',
            JSON.stringify({
                SchemaVersion: '1.0',
                DeckID: 'D-EMB',
                Title: 'Deck',
                Slides: [
                    {
                        SlideID: 's1',
                        SlideNumber: 1,
                        Title: 'Embedded Sheet',
                        Regions: [
                            {
                                RegionID: 'r1',
                                Kind: 'mj-block',
                                Label: 'Sheet',
                                BlockSpec: {
                                    Kind: 'Artifact',
                                    Title: 'Revenue Sheet',
                                    ArtifactID: 'ART-SHEET-1',
                                    VersionID: 'VER-SHEET-2',
                                },
                            },
                        ],
                    },
                ],
            }),
        );
        let rSlide!: TestRendererInstance;
        await TestRenderer.act(async () => {
            rSlide = TestRenderer.create(createElement(ArtifactContentView, { artifact: slideArt }));
        });
        const slideButtons = rSlide.root.findAllByProps({ accessibilityRole: 'button' });
        const embedBtn = slideButtons.find((b) => collectText(b as unknown as TestRendererNode).includes('Revenue Sheet')) ?? slideButtons[slideButtons.length - 1];
        (embedBtn.props.onPress as () => void)();
        expect(router.push).toHaveBeenCalledWith({
            pathname: '/artifact/[id]',
            params: { id: 'ART-SHEET-1', source: 'artifact', versionId: 'VER-SHEET-2' },
        });
        await TestRenderer.act(async () => {
            rSlide.unmount();
        });
    });

    it('P1 #12: parses canonical ML leaderboard numeric Metric, metricName, and explicit isWinner accurately', () => {
        const parsed = ParseRichDocumentArtifact(
            {
                Name: 'Churn Classifier',
                Leaderboard: [
                    { rank: 1, algorithm: 'LogisticRegression', Metric: 0.892, metricName: 'ROC-AUC', isWinner: false },
                    { rank: 2, algorithm: 'XGBoost', Metric: 0.941, metricName: 'ROC-AUC', isWinner: true },
                ],
            },
            'ML Experiment Results',
        );
        expect(parsed?.Leaderboard).toHaveLength(2);
        expect(parsed?.Leaderboard?.[0]).toMatchObject({
            Label: 'LogisticRegression',
            MetricName: 'ROC-AUC',
            Score: '0.892',
            IsWinner: false,
        });
        expect(parsed?.Leaderboard?.[1]).toMatchObject({
            Label: 'XGBoost',
            MetricName: 'ROC-AUC',
            Score: '0.941',
            IsWinner: true,
        });
    });

    it('P1 #13: renders real native <Image> elements for valid Document & Slide images instead of placeholders', async () => {
        const pngDataUri =
            'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
        const docWithImage = makeLoadedArtifact(
            'Document',
            JSON.stringify({
                type: 'doc',
                content: [{ type: 'image', attrs: { src: pngDataUri, alt: 'Architecture Chart' } }],
            }),
        );
        let rDoc!: TestRendererInstance;
        await TestRenderer.act(async () => {
            rDoc = TestRenderer.create(createElement(ArtifactContentView, { artifact: docWithImage }));
        });
        expect(rDoc.root.findByProps({ testID: 'artifact-rich-doc-image' })).toBeDefined();
        const docImg = rDoc.root.findAllByType('Image')[0];
        expect(docImg?.props.source).toEqual({ uri: pngDataUri });
        await TestRenderer.act(async () => {
            rDoc.unmount();
        });

        const slideWithImage = makeLoadedArtifact(
            'Presentation',
            JSON.stringify({
                SchemaVersion: '1.0',
                DeckID: 'D-IMG',
                Title: 'Visual Deck',
                Slides: [
                    {
                        SlideID: 's1',
                        SlideNumber: 1,
                        Title: 'Product Diagram',
                        Regions: [{ RegionID: 'img1', Kind: 'image', Label: 'Chart', ImageUrl: pngDataUri, ImageAlt: 'KPI Trend' }],
                    },
                ],
            }),
        );
        let rSlide!: TestRendererInstance;
        await TestRenderer.act(async () => {
            rSlide = TestRenderer.create(createElement(ArtifactContentView, { artifact: slideWithImage }));
        });
        expect(rSlide.root.findByProps({ testID: 'slide-image-img1' })).toBeDefined();
        const slideImg = rSlide.root.findAllByType('Image')[0];
        expect(slideImg?.props.source).toEqual({ uri: pngDataUri });
        await TestRenderer.act(async () => {
            rSlide.unmount();
        });
    });

    it('P1 #14: preserves Whiteboard ink strokes & free-ended connectors and parses chained Mermaid connections', async () => {
        const inkWhiteboard = {
            Title: 'Sketch Board',
            Pages: [
                {
                    ID: 'p1',
                    Name: 'Sketch',
                    Items: [
                        { ID: 'ink-1', Kind: 'ink', Points: [{ X: 10, Y: 20 }, { X: 80, Y: 60 }, { X: 140, Y: 30 }] },
                        { ID: 'conn-1', Kind: 'connector', FromPoint: { X: 20, Y: 100 }, ToPoint: { X: 180, Y: 100 }, Label: 'Flow' },
                    ],
                },
            ],
        };
        const wbParsed = ParseDiagramArtifact(inkWhiteboard, 'Whiteboard');
        expect(wbParsed).not.toBeNull();
        expect(wbParsed?.Strokes).toHaveLength(1);
        expect(wbParsed?.FreeEdges).toHaveLength(1);

        const wbArt = makeLoadedArtifact('Whiteboard', JSON.stringify(inkWhiteboard));
        let rWb!: TestRendererInstance;
        await TestRenderer.act(async () => {
            rWb = TestRenderer.create(createElement(ArtifactContentView, { artifact: wbArt }));
        });
        expect(rWb.root.findByProps({ testID: 'diagram-svg-canvas' })).toBeDefined();
        expect(collectText(rWb.toJSON())).not.toContain('No diagram elements');
        await TestRenderer.act(async () => {
            rWb.unmount();
        });

        // Chained Mermaid connections `A --> B --> C`
        const chained = ParseMermaidText('flowchart LR\nA[Intake] --> B{Verify} -->|OK| C[Ship]');
        expect(chained).not.toBeNull();
        expect(chained?.Nodes.map((n) => n.ID)).toEqual(['A', 'B', 'C']);
        expect(chained?.Edges).toHaveLength(2);
        expect(chained?.Edges[0]).toMatchObject({ SourceNodeID: 'A', TargetNodeID: 'B' });
        expect(chained?.Edges[1]).toMatchObject({ SourceNodeID: 'B', TargetNodeID: 'C', Label: 'OK' });
    });

    it('Round 2 P0-1 & P0-2: resists non-array columns, string column arrays, null sheet rows, and 150k ink points without crashing', async () => {
        // P0-1a: string-valued columns must not crash `declared.map`
        const badColsData = makeLoadedArtifact('Data', JSON.stringify({ columns: 'A,B', rows: [{ A: 1, B: 2 }, null] }));
        let r1!: TestRendererInstance;
        await TestRenderer.act(async () => {
            r1 = TestRenderer.create(createElement(ArtifactContentView, { artifact: badColsData }));
        });
        expect(collectText(r1.toJSON())).toContain('1');
        expect(collectText(r1.toJSON())).toContain('2');
        await TestRenderer.act(async () => {
            r1.unmount();
        });

        // P0-1b: string array columns `["A", "B"]` map cleanly to row fields instead of "0"/"1"
        const strColsData = makeLoadedArtifact('Data', JSON.stringify({ columns: ['A', 'B'], rows: [{ A: 'Alpha', B: 'Beta' }] }));
        let r2!: TestRendererInstance;
        await TestRenderer.act(async () => {
            r2 = TestRenderer.create(createElement(ArtifactContentView, { artifact: strColsData }));
        });
        expect(collectText(r2.toJSON())).toContain('Alpha');
        expect(collectText(r2.toJSON())).toContain('Beta');
        await TestRenderer.act(async () => {
            r2.unmount();
        });

        // P0-2: 300 ink strokes x 500 points (150,000 points) must NOT overflow call stack in DiagramArtifactView
        const hugeWhiteboard = {
            Title: 'Dense Ink',
            Items: Array.from({ length: 300 }, (_, i) => ({
                Kind: 'ink',
                ID: `ink-${i}`,
                Points: Array.from({ length: 500 }, (__, j) => ({ X: j, Y: i })),
            })),
        };
        const wbArt = makeLoadedArtifact('Whiteboard', JSON.stringify(hugeWhiteboard));
        let r3!: TestRendererInstance;
        await TestRenderer.act(async () => {
            r3 = TestRenderer.create(createElement(ArtifactContentView, { artifact: wbArt }));
        });
        expect(r3.root.findByProps({ testID: 'diagram-svg-canvas' })).toBeDefined();
        await TestRenderer.act(async () => {
            r3.unmount();
        });

        // P1-2: Null row in spreadsheet matrix must NOT crash classifier into raw JSON text
        const nullRowSheet = makeLoadedArtifact(
            'Excel Spreadsheet',
            JSON.stringify({ sheets: [{ rows: [['Name'], null, ['John']] }] }),
        );
        expect(nullRowSheet.kind).toBe('spreadsheet');
        let r4!: TestRendererInstance;
        await TestRenderer.act(async () => {
            r4 = TestRenderer.create(createElement(ArtifactContentView, { artifact: nullRowSheet }));
        });
        expect(collectText(r4.toJSON())).toContain('John');
        expect(collectText(r4.toJSON())).not.toContain('"sheets"');
        await TestRenderer.act(async () => {
            r4.unmount();
        });
    });

    it('Round 2 P1-1, P1-3, P1-4, P1-5, P1-6, P1-8, P1-9, P1-10, P1-11, P1-12: closes every remaining payload and drill-down gap', async () => {
        // P1-1: Wide workbook IW1 (col 257) and >10,000-row matrix survive without silent truncation
        const wideWb = ParseWorkbookArtifact({
            WorkbookID: 'WB-WIDE',
            Title: 'Wide',
            Worksheets: [{ SheetID: 's1', Name: 'Wide', Cells: { A1: { DisplayValue: 'Start' }, IW1: { DisplayValue: 'FarRight' } } }],
        });
        expect(wideWb?.Sheets[0]?.TotalColumnCount).toBe(257);
        expect(wideWb?.Sheets[0]?.PopulatedCellCount).toBe(2);

        // P1-3: Slide MarkdownContent containing :::mj-block renders interactive block card AND sanitizes clipboard copy
        const slideWithMdBlock = JSON.stringify({
            SchemaVersion: '1.0',
            DeckID: 'D-MD-BLK',
            Title: 'Block Slide',
            Slides: [
                {
                    SlideID: 's1',
                    SlideNumber: 1,
                    Title: 'Overview',
                    Regions: [
                        {
                            RegionID: 'r1',
                            Kind: 'markdown',
                            Label: 'Body',
                            MarkdownContent: 'Intro\n\n:::mj-block\n{"Kind":"EntityView","Title":"Active Deals","EntityName":"Deals","ExtraFilter":"Active=1"}\n:::',
                        },
                    ],
                },
            ],
        });
        const slideCopy = ExtractCopyableArtifactText({
            Name: 'Block Slide',
            TypeName: 'Presentation',
            Kind: 'slide-deck',
            Content: slideWithMdBlock,
        });
        expect(slideCopy).toContain('[EntityView: Active Deals]');
        expect(slideCopy).not.toContain(':::mj-block');
        expect(slideCopy).not.toContain('"ExtraFilter"');

        // P1-4: Nested object cells in Data artifacts format human-readably (no raw JSON in cells or TSV copy)
        const nestedDataJson = JSON.stringify({
            rows: [{ Item: 'Widget', Details: { Price: 15, Currency: 'USD' } }],
        });
        const nestedTsv = ExtractCopyableArtifactText({
            Name: 'Nested',
            TypeName: 'Data',
            Kind: 'data',
            Content: nestedDataJson,
        });
        expect(nestedTsv).toContain('Price: 15, Currency: USD');
        expect(nestedTsv).not.toContain('{"Price"');

        // P1-5: Chart.js top-level line inherits to multi-series datasets; mixed ECharts points preserve all points & labels
        const chartJsLine = ParseChartSpec({
            type: 'line',
            data: {
                labels: ['Jan', 'Feb'],
                datasets: [
                    { label: 'Actual', data: [10, 20] },
                    { label: 'Forecast', data: [12, 22] },
                ],
            },
        });
        expect(chartJsLine?.Kind).toBe('line');
        expect(chartJsLine?.MultiSeries?.Series.every((s) => s.Kind === 'line')).toBe(true);

        const mixedEcharts = ParseChartSpec({
            engine: 'echarts',
            option: {
                xAxis: { type: 'category', data: ['Q1', 'Q2', 'Q3'] },
                series: [{ type: 'bar', data: [10, { value: 20 }, 30] }],
            },
        });
        expect(mixedEcharts?.Data).toEqual([
            { label: 'Q1', value: 10 },
            { label: 'Q2', value: 20 },
            { label: 'Q3', value: 30 },
        ]);

        // P1-5 & P1-6: Derived Data chart skips null values (no fake 0) and discloses row subset > 14; Open Query passes parameters
        const bigDataRows = Array.from({ length: 20 }, (_, i) => ({
            Region: `Region ${i + 1}`,
            Revenue: i === 1 ? null : (i + 1) * 10,
        }));
        const bigDataArt = makeLoadedArtifact(
            'Data',
            JSON.stringify({
                queryId: 'Q-PARAM-1',
                parameters: { Year: 2027 },
                rows: bigDataRows,
            }),
        );
        let rData!: TestRendererInstance;
        await TestRenderer.act(async () => {
            rData = TestRenderer.create(createElement(ArtifactContentView, { artifact: bigDataArt }));
        });
        // Open Query forwards parameters
        vi.mocked(router.push).mockClear();
        const openQBtn = rData.root.findByProps({ testID: 'data-open-query-btn' });
        (openQBtn.props.onPress as () => void)();
        expect(router.push).toHaveBeenCalledWith({
            pathname: '/explorer/query/[id]',
            params: { id: 'Q-PARAM-1', parameters: JSON.stringify({ Year: 2027 }) },
        });
        // Switch to Chart mode -> subset disclosure is shown
        const chartTab = rData.root.findByProps({ testID: 'data-mode-chart' });
        await TestRenderer.act(async () => {
            (chartTab.props.onPress as () => void)();
        });
        expect(rData.root.findByProps({ testID: 'data-chart-subset-note' })).toBeDefined();
        await TestRenderer.act(async () => {
            rData.unmount();
        });

        // P1-9: Generic JSON config containing `queryId` MUST NOT trigger live query / Data classification
        const cfgArt = ClassifyArtifactContent('JSON', JSON.stringify({ queryId: '123', enabled: true }));
        expect(cfgArt.kind).toBe('json');

        // P1-10: ML leaderboard preserves explicit winner ranked at #13 even when truncating to 12 displayed rows
        const ml13 = ParseRichDocumentArtifact(
            {
                Name: '13-Candidate Run',
                Leaderboard: Array.from({ length: 13 }, (_, idx) => ({
                    rank: idx + 1,
                    algorithm: `Model-${idx + 1}`,
                    Metric: 0.9 - idx * 0.01,
                    metricName: 'F1',
                    isWinner: idx === 12,
                })),
            },
            'ML Experiment Results',
        );
        expect(ml13?.Leaderboard).toHaveLength(12);
        expect(ml13?.Leaderboard?.some((r) => r.Label === 'Model-13' && r.IsWinner === true)).toBe(true);

        // P1-11: Standard Markdown images AND inline ProseMirror images render real <Image> components
        const pngUri =
            'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
        let rMdImg!: TestRendererInstance;
        await TestRenderer.act(async () => {
            rMdImg = TestRenderer.create(createElement(MarkdownView, { value: `Look:\n\n![KPI Plot](${pngUri})` }));
        });
        expect(rMdImg.root.findByProps({ testID: 'markdown-image-block' })).toBeDefined();
        await TestRenderer.act(async () => {
            rMdImg.unmount();
        });

        const inlineImgDoc = ParseRichDocumentArtifact({
            type: 'doc',
            content: [
                {
                    type: 'paragraph',
                    content: [
                        { type: 'text', text: 'Before ' },
                        { type: 'image', attrs: { src: pngUri, alt: 'Inline Diagram' } },
                        { type: 'text', text: ' after' },
                    ],
                },
            ],
        });
        expect(inlineImgDoc?.Blocks?.some((b) => b.Kind === 'image' && b.Url === pngUri)).toBe(true);

        // P1-12: Canonical MJ Diagram respects Layers[].Visible=false and renders Annotations (even annotation-only pages)
        const layeredDiagram = ParseDiagramArtifact({
            Title: 'Layered Flow',
            Pages: [{ ID: 'p1', Name: 'Main' }],
            Layers: [
                { ID: 'L-vis', PageID: 'p1', Name: 'Active', Order: 1, Visible: true, Locked: false },
                { ID: 'L-hid', PageID: 'p1', Name: 'Obsolete', Order: 2, Visible: false, Locked: false },
            ],
            Nodes: [
                { ID: 'n-hidden', PageID: 'p1', LayerID: 'L-hid', Label: 'Deprecated Step', Position: { X: 0, Y: 0 }, Size: { Width: 120, Height: 60 } },
            ],
            Edges: [],
            Annotations: [
                { ID: 'ann-1', PageID: 'p1', LayerID: 'L-vis', Kind: 'sticky', Text: 'Review Q4 SLA', Position: { X: 40, Y: 40 }, Size: { Width: 160, Height: 80 } },
            ],
        });
        expect(layeredDiagram?.Nodes.map((n) => n.Label)).toEqual(['Review Q4 SLA']);
    });

    it('Round 2 Final Edge Cases: sparse matrix memory, XFD1 copy coordinates, map-sheet null rows, indented mj-block, and ECharts label config objects', async () => {
        // 1. Sparse 1,000 x 512 matrix with 1,523 populated cells MUST NOT allocate 512,000 dense cell objects
        const sparseMatrix: unknown[][] = [
            Array.from({ length: 512 }, (_, c) => `Col${c + 1}`),
            ...Array.from({ length: 999 }, (_, r) => [`Row${r + 2}`]),
        ];
        const parsedSparse = ParseWorkbookArtifact({ sheets: [{ name: 'Sparse', rows: sparseMatrix }] });
        expect(parsedSparse).not.toBeNull();
        const allocatedCells = parsedSparse!.Sheets[0].Rows.reduce((sum, row) => sum + row.Cells.length, 0);
        expect(allocatedCells).toBeLessThan(2000);
        expect(parsedSparse!.Sheets[0].PopulatedCellCount).toBe(512 + 999);

        // 2. Ultra-wide sparse workbook (A1 + XFD1) preserves exact coordinates in Copy instead of shifting XFD1 into B1
        const xfdWorkbookJson = JSON.stringify({
            WorkbookID: 'WB-XFD',
            Title: 'Far Cell',
            Worksheets: [{ SheetID: 's1', Name: 'S1', Cells: { A1: { DisplayValue: 'Left' }, XFD1: { DisplayValue: 'Right' } } }],
        });
        const xfdCopy = ExtractCopyableArtifactText({
            Name: 'Far Cell',
            TypeName: 'Excel Spreadsheet',
            Kind: 'spreadsheet',
            Content: xfdWorkbookJson,
        });
        expect(xfdCopy).toContain('A1\tLeft');
        expect(xfdCopy).toContain('XFD1\tRight');
        expect(xfdCopy).not.toBe('Left\tRight');

        // 3. Object-map sheets with null matrix rows AND empty array tabs `{ sheets: { A: [], B: [["Name"], null, ["John"]] } }` parse cleanly
        const mapSheetWb = ParseWorkbookArtifact({ sheets: { A: [], B: [['Name'], null, ['John']] } });
        expect(mapSheetWb).not.toBeNull();
        expect(mapSheetWb?.Sheets.map((s) => s.Name)).toEqual(['A', 'B']);
        expect(mapSheetWb?.Sheets[0]?.Rows).toHaveLength(0);
        expect(mapSheetWb?.Sheets[1]?.PopulatedCellCount).toBe(2);

        // 3b. Dense 513-column row copies as ONE tab-separated row (not 514 Cell/Value rows)
        const dense513Json = JSON.stringify({
            sheets: [{ name: 'Dense513', rows: [Array.from({ length: 513 }, (_, c) => `C${c + 1}`)] }],
        });
        const dense513Copy = ExtractCopyableArtifactText({
            Name: 'Dense513',
            TypeName: 'Excel Spreadsheet',
            Kind: 'spreadsheet',
            Content: dense513Json,
        });
        expect(dense513Copy.split('\n')).toHaveLength(1);
        expect(dense513Copy.split('\t')).toHaveLength(513);

        // 3c. Uneven wide sheet (one 16,384-column row + 999 single-cell rows) MUST NOT pad trailing tabs
        const unevenWideRows = [
            Array(16384).fill('x'),
            ...Array.from({ length: 999 }, () => ['y']),
        ];
        const unevenWideText = ExtractCopyableArtifactText({
            Name: 'UnevenWide',
            TypeName: 'Excel Spreadsheet',
            Kind: 'spreadsheet',
            Content: JSON.stringify({ sheets: { A: unevenWideRows } }),
        });
        expect(unevenWideText).not.toContain(`y${'\t'.repeat(16383)}`);
        expect(unevenWideText.length).toBeLessThan(100_000);

        // 3d. CSV spreadsheets and raw Mermaid diagrams copy cleanly; empty active sheet hides Copy/Share
        expect(
            ExtractCopyableArtifactText({
                Name: 'Export.csv',
                TypeName: 'CSV',
                Kind: 'spreadsheet',
                Content: 'Region,ARR\nNA,500',
            }),
        ).toBe('Region,ARR\nNA,500');
        expect(
            ExtractCopyableArtifactText({
                Name: 'Flow',
                TypeName: 'Mermaid',
                Kind: 'diagram',
                Content: 'flowchart LR\nA --> B',
            }),
        ).toBe('flowchart LR\nA --> B');

        const mixedSheetArt = makeLoadedArtifact(
            'Excel Spreadsheet',
            JSON.stringify({
                WorkbookID: 'WB-MIXED',
                Title: 'Mixed',
                ActiveSheetID: 's-empty',
                Worksheets: [
                    { SheetID: 's-empty', Name: 'EmptyTab', Cells: {} },
                    { SheetID: 's-data', Name: 'DataTab', Cells: { A1: { DisplayValue: 'Hello' } } },
                ],
            }),
        );
        let rMixed!: TestRendererInstance;
        await TestRenderer.act(async () => {
            rMixed = TestRenderer.create(
                createElement(MobileArtifactViewerBody, {
                    Artifact: mixedSheetArt,
                    Loading: false,
                    ErrorMessage: null,
                    SelectedVersionNumber: null,
                    OnSelectVersion: vi.fn(),
                    OnClose: vi.fn(),
                }),
            );
        });
        expect(rMixed.root.findAllByProps({ testID: 'artifact-viewer-copy-btn' })).toHaveLength(0);
        // Switching to populated tab enables Copy/Share
        const dataTab = rMixed.root.findByProps({ testID: 'spreadsheet-tab-1' });
        await TestRenderer.act(async () => {
            (dataTab.props.onPress as () => void)();
        });
        expect(rMixed.root.findAllByProps({ testID: 'artifact-viewer-copy-btn' })).toHaveLength(1);
        await TestRenderer.act(async () => {
            rMixed.unmount();
        });

        // 3e. HasCopyableStructuredData matches ExtractCopyableArtifactText parity on all edge shapes
        const dataParityCases: Array<{ Payload: Record<string, unknown>; Expected: boolean }> = [
            { Payload: { columns: ['A'], rows: [{}] }, Expected: true },
            { Payload: { Results: [{}] }, Expected: true },
            { Payload: { rows: [{}, { A: 1 }] }, Expected: false },
            { Payload: { Results: [], rows: [{ A: 1 }] }, Expected: false },
            { Payload: { interpretation: 'Summary only', rows: [] }, Expected: true },
            { Payload: { columns: [{ name: { toString: 'x' } }], rows: [{ A: 3 }] }, Expected: true },
            { Payload: { rows: [{ ' ': 'value' }] }, Expected: true },
            { Payload: { rows: [{ ' ': '' }] }, Expected: false },
        ];
        for (const tc of dataParityCases) {
            const raw = JSON.stringify(tc.Payload);
            expect(HasCopyableStructuredData(tc.Payload)).toBe(tc.Expected);
            expect(
                ExtractCopyableArtifactText({
                    Name: 'Data',
                    TypeName: 'Data',
                    Kind: 'data',
                    Content: raw,
                }).length > 0,
            ).toBe(tc.Expected);
        }

        // 4. Indented :::mj-block directives inside slides render cleanly AND sanitize in Copy/Share
        const indentedSlideJson = JSON.stringify({
            SchemaVersion: '1.0',
            DeckID: 'D-INDENT',
            Title: 'Indented Block Deck',
            Slides: [
                {
                    SlideID: 's1',
                    SlideNumber: 1,
                    Title: 'Slide 1',
                    Regions: [
                        {
                            RegionID: 'r1',
                            Kind: 'markdown',
                            Label: 'Body',
                            MarkdownContent:
                                'Intro\n\n  :::mj-block\n  {"Kind":"EntityView","BlockID":"b1","EntityName":"Deals","Title":"Open Deals","ExtraFilter":"Active=1"}\n  :::',
                        },
                    ],
                },
            ],
        });
        const indentedCopy = ExtractCopyableArtifactText({
            Name: 'Indented Block Deck',
            TypeName: 'Presentation',
            Kind: 'slide-deck',
            Content: indentedSlideJson,
        });
        expect(indentedCopy).toContain('[EntityView: Open Deals]');
        expect(indentedCopy).not.toContain('ExtraFilter');

        const indentedArt = makeLoadedArtifact('Presentation', indentedSlideJson);
        let rIndent!: TestRendererInstance;
        await TestRenderer.act(async () => {
            rIndent = TestRenderer.create(createElement(ArtifactContentView, { artifact: indentedArt }));
        });
        const indentUiText = collectText(rIndent.toJSON());
        expect(indentUiText).toContain('Open Deals');
        expect(indentUiText).not.toContain('ExtraFilter');
        await TestRenderer.act(async () => {
            rIndent.unmount();
        });

        // 5. ECharts point with label style config `{ value: 20, label: { show: true } }` keeps category `'Q2'`, NOT `[object Object]`
        const styledPointChart = ParseChartSpec({
            engine: 'echarts',
            option: {
                xAxis: { type: 'category', data: ['Q1', 'Q2', 'Q3'] },
                series: [{ type: 'bar', data: [10, { value: 20, label: { show: true } }, 30] }],
            },
        });
        expect(styledPointChart?.Data[1]).toEqual({ label: 'Q2', value: 20 });
    });
});
