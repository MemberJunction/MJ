/**
 * Built-in interactive showcase presets for the L5R Docs / Sheets / Slides / Whiteboard studio.
 * Lets developers immediately exercise every L0/L1/L1R component in React alongside live MJAPI artifacts.
 */

import type {
    ArtifactBrandKitTokens,
    ArtifactSlideDeckModel,
    ArtifactWorkbookModel,
} from '@memberjunction/artifacts-core';

export const ICF_SHOWCASE_BRAND_KIT: ArtifactBrandKitTokens = {
    BrandName: 'ICF Advisory & Research',
    PrimaryColor: '#264faf',
    AccentColor: '#0ea5e9',
    HeadingFont: 'var(--mj-font-family)',
    BodyFont: 'var(--mj-font-family)',
    LegalFooterText: 'ICF Research · Powered by MemberJunction L0→L5 Architecture',
};

export const SAMPLE_ICF_RESEARCH_DOC = [
    '# ICF Digital Modernization & AI Research Brief',
    '',
    '> [!IMPORTANT]',
    '> Rendered natively in **React (L1R → L1 → L0)** with zero Angular dependencies using `@memberjunction/artifacts-core` and `@memberjunction/artifacts-react`.',
    '',
    '## 1. Executive Summary',
    '',
    'Enterprise organizations modernizing federal and commercial advisory workflows require a single source of truth across **MJ Docs**, **MJ Sheets**, **MJ Slides**, and **Collaborative Whiteboards**. Pushing core engines down to pure TypeScript (`L0`) and Vanilla DOM (`L1`) unlocks identical fidelity across MJ Explorer (Angular), Skip/Canopy portals (React), Mobile (React Native), and Electron.',
    '',
    '## 2. Live Embedded Portfolio Metrics',
    '',
    ':::mj-block',
    JSON.stringify({
        BlockID: 'icf-live-programs',
        Kind: 'EntityView',
        Title: 'Active Research Programs (Snapshot Fallback)',
        EntityName: 'MJ: Entities',
        Mode: 'Frozen',
        FrozenSnapshot: {
            Columns: [
                { Name: 'Program', DisplayName: 'Program' },
                { Name: 'Practice', DisplayName: 'Practice Area' },
                { Name: 'Readiness', DisplayName: 'AI Readiness' },
                { Name: 'Budget', DisplayName: 'Annual Budget' },
            ],
            Rows: [
                { Program: 'Grid Resilience Analytics', Practice: 'Energy & Climate', Readiness: 'Production', Budget: '$4.2M' },
                { Program: 'Public Health Data Mesh', Practice: 'Health Informatics', Readiness: 'Pilot', Budget: '$3.6M' },
                { Program: 'Citizen Portal Modernization', Practice: 'Digital Services', Readiness: 'Production', Budget: '$5.1M' },
            ],
            TotalRowCount: 3,
        },
    }),
    ':::',
    '',
    '## 3. Architectural Outcomes',
    '',
    '| Surface | Runtime Stack | Angular Required? |',
    '|---|---|---|',
    '| MJ Explorer | Angular 21 (`L1A`/`L3A`) | Yes (thin shell) |',
    '| React Showcase & Canopy | React 19 (`L1R`/`L3R`) | **Zero** |',
    '| Public Guest Links | Vanilla DOM (`L1`) | **Zero** |',
].join('\n');

export const SAMPLE_ICF_SLIDE_DECK: ArtifactSlideDeckModel = {
    SchemaVersion: '1.0',
    DeckID: 'icf-exec-deck-sample',
    Title: 'ICF Q4 Strategy & AI Platform Review',
    Subtitle: 'Live Brand-Kit Styled Presentation Rendered in Pure React (L1R)',
    AspectRatio: '16:9',
    Theme: {
        ThemeID: 'icf-brand-kit',
        Name: 'ICF Advisory Brand Kit',
        PrimaryColor: '#264faf',
        AccentColor: '#0ea5e9',
        BackgroundColor: 'var(--mj-bg-surface)',
        SurfaceColor: 'var(--mj-bg-surface-card)',
        TextColor: 'var(--mj-text-primary)',
        MutedTextColor: 'var(--mj-text-secondary)',
        HeadingFont: 'var(--mj-font-family)',
        BodyFont: 'var(--mj-font-family)',
        BackgroundStyle: 'accent-strip',
        CardRadiusPx: 12,
        CardElevation: 'soft',
        BrandName: 'ICF Advisory & Research',
    },
    Master: {
        HeaderText: 'ICF Executive Strategy Review',
        FooterText: 'Confidential · Rendered via @memberjunction/artifacts-core (L0/L1)',
        ShowSlideNumbers: true,
        ShowDate: false,
        OrganizationName: 'ICF Advisory & Research',
    },
    Slides: [
        {
            SlideID: 'slide-1',
            SlideNumber: 1,
            Layout: 'Title',
            Title: 'ICF Q4 Strategy & AI Platform Review',
            Subtitle: 'One Framework-Agnostic Artifact Engine Across Explorer, React, and Public Portals',
            Regions: [],
            SpeakerNotes: 'Welcome stakeholders. Emphasize that this entire deck is rendering inside React with zero Angular.',
        },
        {
            SlideID: 'slide-2',
            SlideNumber: 2,
            Layout: 'KpiStrip',
            Title: 'Platform Impact Snapshot',
            Subtitle: 'Measurable gains from L0→L1 push-down',
            Regions: [
                {
                    RegionID: 'kpi-1',
                    Label: 'Reusable Core',
                    Kind: 'big-number',
                    MarkdownContent: '',
                    BigNumberValue: '100%',
                    BigNumberLabel: 'Framework-Free L0/L1 Core',
                    BigNumberDelta: '0 Angular deps',
                },
                {
                    RegionID: 'kpi-2',
                    Label: 'Surfaces',
                    Kind: 'big-number',
                    MarkdownContent: '',
                    BigNumberValue: '7',
                    BigNumberLabel: 'Product Surfaces Unlocked',
                    BigNumberDelta: 'Web · React · Mobile',
                },
                {
                    RegionID: 'kpi-3',
                    Label: 'Accessibility',
                    Kind: 'big-number',
                    MarkdownContent: '',
                    BigNumberValue: 'AA',
                    BigNumberLabel: 'WCAG Light & Dark Parity',
                    BigNumberDelta: 'axe-core gated',
                },
            ],
            SpeakerNotes: 'Walk through each KPI card and note Light/Dark semantic token parity.',
        },
        {
            SlideID: 'slide-3',
            SlideNumber: 3,
            Layout: 'TwoColumn',
            Title: 'Dual-Surface Architecture',
            Regions: [
                {
                    RegionID: 'col-left',
                    Label: 'Pure L0 / L1 Core',
                    Kind: 'rich-text',
                    MarkdownContent: '### Pure L0 / L1 Core\n- `@memberjunction/html-editor-core`\n- `@memberjunction/whiteboard-core`\n- `@memberjunction/artifacts-core`\n- Semantic `--mj-*` CSS tokens',
                },
                {
                    RegionID: 'col-right',
                    Label: 'Thin Framework Bindings',
                    Kind: 'rich-text',
                    MarkdownContent: '### Thin Framework Bindings\n- Angular (`ng-html-editor`, `ng-whiteboard`, `ng-artifacts`)\n- React (`@memberjunction/artifacts-react`)\n- Live MJAPI runtime (`@memberjunction/artifacts-runtime`)',
                },
            ],
            SpeakerNotes: 'Explain how thin wrappers avoid duplicating editing, formula, or layout logic.',
        },
        {
            SlideID: 'slide-4',
            SlideNumber: 4,
            Layout: 'Quote',
            Title: 'Engineering Principle',
            Regions: [
                {
                    RegionID: 'quote-main',
                    Label: 'Quote',
                    Kind: 'quote',
                    MarkdownContent: 'Build domain math at L0, framework-free DOM controllers at L1, and thin wrappers upward so every bug is fixed once for every surface.',
                    QuoteAttribution: 'MemberJunction UI Layering Guide',
                },
            ],
            SpeakerNotes: 'Close with the single-source-of-truth takeaway and demo Present mode.',
        },
    ],
};

export const SAMPLE_ICF_WORKBOOK: ArtifactWorkbookModel = {
    WorkbookID: 'icf-financial-model',
    Title: 'ICF Advisory Practice Forecast',
    ActiveSheetID: 'summary',
    NamedRanges: [],
    Worksheets: [
        {
            SheetID: 'summary',
            Name: 'FY26 Forecast',
            Rows: [],
            Columns: [],
            FrozenRows: 1,
            FrozenColumns: 1,
            Cells: {
                A1: { Value: 'Practice Area', Style: { Bold: true } },
                B1: { Value: 'Q1 ($K)', Style: { Bold: true, Align: 'right' } },
                C1: { Value: 'Q2 ($K)', Style: { Bold: true, Align: 'right' } },
                D1: { Value: 'H1 Total', Style: { Bold: true, Align: 'right' } },
                E1: { Value: 'Status', Style: { Bold: true } },
                A2: { Value: 'Energy & Climate' },
                B2: { Value: 4200, Style: { NumberFormat: '$#,##0' } },
                C2: { Value: 4850, Style: { NumberFormat: '$#,##0' } },
                D2: { Formula: '=SUM(B2:C2)', Style: { Bold: true, NumberFormat: '$#,##0' } },
                E2: { Formula: '=IF(D2>=8500,"On Track","Watch")' },
                A3: { Value: 'Health Informatics' },
                B3: { Value: 3600, Style: { NumberFormat: '$#,##0' } },
                C3: { Value: 4100, Style: { NumberFormat: '$#,##0' } },
                D3: { Formula: '=SUM(B3:C3)', Style: { Bold: true, NumberFormat: '$#,##0' } },
                E3: { Formula: '=IF(D3>=8500,"On Track","Watch")' },
                A4: { Value: 'Digital Modernization' },
                B4: { Value: 5100, Style: { NumberFormat: '$#,##0' } },
                C4: { Value: 5600, Style: { NumberFormat: '$#,##0' } },
                D4: { Formula: '=SUM(B4:C4)', Style: { Bold: true, NumberFormat: '$#,##0' } },
                E4: { Formula: '=IF(D4>=8500,"On Track","Watch")' },
                A5: { Value: 'Portfolio Total', Style: { Bold: true } },
                B5: { Formula: '=SUM(B2:B4)', Style: { Bold: true, NumberFormat: '$#,##0' } },
                C5: { Formula: '=SUM(C2:C4)', Style: { Bold: true, NumberFormat: '$#,##0' } },
                D5: { Formula: '=SUM(D2:D4)', Style: { Bold: true, NumberFormat: '$#,##0' } },
                E5: { Formula: '=CONCAT(COUNT(D2:D4)," Practices")' },
                A6: { Value: 'Average Practice H1', Style: { Italic: true } },
                D6: { Formula: '=AVERAGE(D2:D4)', Style: { Italic: true, NumberFormat: '$#,##0' } },
            },
        },
        {
            SheetID: 'assumptions',
            Name: 'Assumptions',
            Rows: [],
            Columns: [],
            FrozenRows: 1,
            FrozenColumns: 0,
            Cells: {
                A1: { Value: 'Driver', Style: { Bold: true } },
                B1: { Value: 'Value', Style: { Bold: true } },
                A2: { Value: 'Target Utilization' },
                B2: { Value: 0.84, Style: { NumberFormat: '0.0%' } },
                A3: { Value: 'AI Automation Lift' },
                B3: { Value: 0.22, Style: { NumberFormat: '0.0%' } },
            },
        },
    ],
};

export const SAMPLE_HTML_EDITOR_CONTENT = [
    '<h2>Executive Update — Wave 4A UI Layering</h2>',
    '<p>This WYSIWYG editor runs directly on <b>@memberjunction/html-editor-core</b> (<code>L0</code> + <code>L1</code>) wrapped by <b>&lt;MJHtmlEditor /&gt;</b> in React.</p>',
    '<ul><li>Untouched HTML and email reply chains survive load → edit → serialize cleanly.</li><li>Press <b>Cmd/Ctrl+K</b> to test the safe link editor.</li></ul>',
    '<blockquote>Semantic <code>--mj-*</code> design tokens automatically adapt between Light and Dark themes.</blockquote>',
].join('');

export const SAMPLE_DIFF_BASE = [
    '# ICF Platform Roadmap (v1)',
    '',
    '- Docs viewer locked inside Angular monolith',
    '- Whiteboard state coupled to RxJS Subject',
    '- React portals unable to render live MJ Slides',
].join('\n');

export const SAMPLE_DIFF_TARGET = [
    '# ICF Platform Roadmap (v2 — Wave 4A)',
    '',
    '- Docs, Sheets & Slides powered by @memberjunction/artifacts-core (L0/L1)',
    '- Whiteboard powered by zero-RxJS @memberjunction/whiteboard-core (L0/L1)',
    '- React portals render live MJ Docs, Sheets, Slides, HTML Editor & Whiteboards natively',
].join('\n');
