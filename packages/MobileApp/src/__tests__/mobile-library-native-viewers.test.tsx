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
import { Share } from 'react-native';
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
    readonly root: {
        findByProps: (props: Record<string, unknown>) => TestRendererElement;
        findAllByProps: (props: Record<string, unknown>) => TestRendererElement[];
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

import { ClassifyArtifactContent, type LoadedArtifact } from '@/data/services/artifacts';
import { ArtifactContentView } from '@/artifacts/ArtifactContentView';
import { MobileArtifactViewerBody } from '@/artifacts/MobileArtifactViewer';
import {
    ExtractCopyableArtifactText,
    ExtractHumanReadablePreview,
    LooksLikeRawJsonText,
    ResolveArtifactVisualMeta,
} from '@/artifacts/parsers/artifact-preview';
import { ResolveProjectLinkNavigationKind } from '@/data/services/library';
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
