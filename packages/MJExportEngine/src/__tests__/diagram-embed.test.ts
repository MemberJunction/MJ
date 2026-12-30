import ExcelJS from 'exceljs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BuildBlockIdentityBinding,
  ComputeFrozenSnapshotHash,
  ComputeSlideGeometry,
  ExtractSafeZipArchive,
  LogicalPxToEmu,
  ProjectDiagramForFreeze,
  ResolveSlideTokens,
  type DocumentBlockExecutionResult,
  type DocumentBlockSpec,
  type FrozenBlockSnapshot,
} from '@memberjunction/artifacts-core';
import { DocumentLiveBlockEngine, SlideDeckEngine, SpreadsheetEngine, type SlideDeckSpec } from '@memberjunction/core-entities';
import type { DiagramDocument } from '@memberjunction/diagram-core';
import { CreateWorkflowDraft } from '@memberjunction/workflow-studio-core';
import { BuildOoxmlSvgFallbackPng } from '../diagram-embed-export.js';
import { IsVisualDiagramOrChartBlock, RasterizeBlockDiagramToPng } from '../diagram-png-encoder.js';
import { ExportWorkbookWithDiagramEmbeds } from '../excel-exporter.js';
import { ConvertMarkdownToDocxBytes } from '../markdown-to-docx.js';
import { ConvertMarkdownToPrintableHtml } from '../markdown-to-printable-html.js';
import { BuildPrintableSlideDeckHtml, BuildSlideDeckPptx } from '../slide-deck-export.js';

const TEST_HMAC_SECRET = 'icf-export-vector-hmac-secret-at-least-32-bytes-long-99';
const HOST_DOC_ID = 'doc-icf-briefing-host-001';
const HOST_DECK_ID = 'deck-icf-board-host-002';
const HOST_SHEET_ID = 'sheet-icf-cup-host-003';

const KPI_SECRET_SENTINEL = 'ICF_RESTRICTED_KPI_AMOUNT_948210';
const CARD_LABEL_SENTINEL = 'ICF_CARD_NODE_LABEL_SECRET_7741';
const WORKFLOW_PROMPT_SENTINEL = 'SECRET_ICF_SYSTEM_PROMPT_DO_NOT_EXPORT';
const WORKFLOW_MAPPING_SENTINEL = 'SECRET_API_CREDENTIAL_MAPPING_TOKEN';

function buildIcfDiagramJson(): string {
  const doc: DiagramDocument = {
    SchemaVersion: 2,
    ID: 'diag-icf-cup-flow',
    Title: 'ICF Cup Judging Architecture',
    Direction: 'horizontal',
    DefaultRouting: 'orthogonal',
    Pages: [{ ID: 'page-main', Name: 'Main Judging Flow', Order: 0 }],
    Layers: [{ ID: 'layer-default', PageID: 'page-main', Name: 'Default', Order: 0, Visible: true, Locked: false }],
    Groups: [],
    Nodes: [
      {
        ID: 'n-intake',
        Kind: 'card',
        Label: CARD_LABEL_SENTINEL,
        Status: 'error',
        AccentColor: '#dc2626',
        Position: { X: 40, Y: 60 },
        Size: { Width: 240, Height: 120 },
        Ports: [{ ID: 'n-intake:out', Direction: 'output', Side: 'right' }],
        Card: {
          Kind: 'EntityView',
          ViewID: '99999999-9999-4999-8999-999999999999',
          EntityName: 'ICF Entries',
          ValueField: 'EntryFeeAmount',
          Display: 'kpi',
        },
        PageID: 'page-main',
        LayerID: 'layer-default',
        Data: {
          CachedLiveValue: KPI_SECRET_SENTINEL,
        },
      },
      {
        ID: 'n-vault',
        Kind: 'process',
        Label: 'Claire Dubois Blind Vault',
        Position: { X: 360, Y: 60 },
        Size: { Width: 200, Height: 80 },
        Ports: [{ ID: 'n-vault:in', Direction: 'input', Side: 'left' }],
        PageID: 'page-main',
        LayerID: 'layer-default',
      },
    ],
    Edges: [
      {
        ID: 'e-intake-vault',
        SourceNodeID: 'n-intake',
        SourcePortID: 'n-intake:out',
        TargetNodeID: 'n-vault',
        TargetPortID: 'n-vault:in',
        Label: 'Seal Lot',
        PageID: 'page-main',
        LayerID: 'layer-default',
      },
    ],
    Annotations: [],
  };
  return JSON.stringify(doc);
}

function buildIcfWorkflowDraftJson(): string {
  const draft = CreateWorkflowDraft({
    Name: 'ICF Blind Judging Review',
    Description: 'Routes submitted cheese lots to blind jury panels.',
  });
  draft.StepsByID = {
    'step-intake': {
      Name: 'Verify Lot Seal',
      StepType: 'Prompt',
      StartingStep: true,
      Sequence: 1,
      PromptText: WORKFLOW_PROMPT_SENTINEL,
      ActionInputMapping: { SecretHeader: WORKFLOW_MAPPING_SENTINEL },
      ActionOutputMapping: { SensitiveField: WORKFLOW_MAPPING_SENTINEL },
      PositionX: 80,
      PositionY: 60,
      Width: 220,
      Height: 80,
    },
    'step-jury': {
      Name: 'Assign Blind Jury',
      StepType: 'Action',
      StartingStep: false,
      Sequence: 2,
      PositionX: 80,
      PositionY: 220,
      Width: 220,
      Height: 80,
    },
  };
  draft.PathsByID = {
    'path-1': {
      OriginStepID: 'step-intake',
      DestinationStepID: 'step-jury',
      Condition: 'lot.InternalSecretScore > 90',
      Description: 'Confidential internal routing condition',
      Priority: 1,
    },
  };
  return JSON.stringify(draft);
}

function buildSignedFrozenBlock(
  leafType: 'Diagram' | 'Workflow',
  blockId: string,
  hostArtifactId: string,
  sourceArtifactId: string,
  sourceVersionId: string,
  requestedPageId: string,
): DocumentBlockSpec {
  const sourceJson = leafType === 'Diagram' ? buildIcfDiagramJson() : buildIcfWorkflowDraftJson();
  const projected = ProjectDiagramForFreeze(sourceJson, {
    SourceType: leafType,
    SourceArtifactID: sourceArtifactId,
    SourceVersionID: sourceVersionId,
    PageID: requestedPageId,
    Appearance: 'light',
  });
  const sceneJson = JSON.stringify(projected);

  const baseSpec: DocumentBlockSpec = {
    BlockID: blockId,
    Kind: 'Artifact',
    Mode: 'Frozen',
    Title: leafType === 'Diagram' ? 'ICF Cup Architecture' : 'ICF Blind Judging Workflow',
    ArtifactID: sourceArtifactId,
    ArtifactType: leafType,
    VersionID: sourceVersionId,
    PageID: projected.PageID,
    EmbedMode: 'Link',
  };

  const snapBase: FrozenBlockSnapshot = {
    FrozenAt: '2026-12-29T12:00:00.000Z',
    FrozenByUserID: 'user-claire',
    FrozenByUserName: 'Claire Dubois',
    Columns: [],
    Rows: [],
    TotalRowCount: 0,
    ArtifactTypeSnapshot: leafType,
    ArtifactContentSnapshot: sceneJson,
    SecurityWarningAcknowledged: true,
    Binding: BuildBlockIdentityBinding(baseSpec, hostArtifactId),
  };
  const hash = ComputeFrozenSnapshotHash(snapBase, TEST_HMAC_SECRET);
  return {
    ...baseSpec,
    FrozenSnapshot: {
      ...snapBase,
      SnapshotContentHash: hash,
      SnapshotVerified: true,
    },
  };
}

describe('PR1-S44 Verified Vector Diagram & Workflow Suite Exports (§3.3)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('exports verified frozen Diagram and Workflow as inline vector SVG in Printable HTML and OOXML SVG in DOCX, and fails closed without HostArtifactID', async () => {
    vi.stubEnv('MJ_FROZEN_BLOCK_HMAC_SECRET', TEST_HMAC_SECRET);
    const frozenDiagram = buildSignedFrozenBlock(
      'Diagram',
      'blk-icf-diag',
      HOST_DOC_ID,
      'art-diag-001',
      'ver-diag-001',
      'page-main',
    );
    const frozenWorkflow = buildSignedFrozenBlock(
      'Workflow',
      'blk-icf-wf',
      HOST_DOC_ID,
      'art-wf-001',
      'ver-wf-001',
      'flow',
    );

    const markdown = [
      '# ICF Annual Judging Briefing',
      '',
      DocumentLiveBlockEngine.Instance.SerializeBlockToMarkdownDirective(frozenDiagram),
      '',
      DocumentLiveBlockEngine.Instance.SerializeBlockToMarkdownDirective(frozenWorkflow),
    ].join('\n');

    // 1. Printable HTML with valid HostArtifactID
    const html = await ConvertMarkdownToPrintableHtml(markdown, 'ICF Briefing', {
      HostArtifactID: HOST_DOC_ID,
      Strict: true,
    });
    expect(html).toContain('<svg');
    expect(html).toContain('Claire Dubois Blind Vault');
    expect(html).toContain('Restricted card');
    expect(html).toContain('Verify Lot Seal');
    expect(html).not.toContain(CARD_LABEL_SENTINEL);
    expect(html).not.toContain(KPI_SECRET_SENTINEL);
    expect(html).not.toContain(WORKFLOW_PROMPT_SENTINEL);
    expect(html).not.toContain(WORKFLOW_MAPPING_SENTINEL);
    expect(html).not.toContain('var(');
    expect(html).not.toContain('<script');

    // 2. DOCX with valid HostArtifactID — reopen ZIP and verify embedded vector SVG parts
    const docxBytes = await ConvertMarkdownToDocxBytes(markdown, 'ICF Briefing', {
      HostArtifactID: HOST_DOC_ID,
      Strict: true,
    });
    const docxEntries = ExtractSafeZipArchive(docxBytes);
    const svgMediaNames = Array.from(docxEntries.keys()).filter(
      (name) => name.startsWith('word/media/') && name.endsWith('.svg'),
    );
    expect(svgMediaNames.length).toBe(2);
    const combinedSvgs = svgMediaNames
      .map((name) => new TextDecoder().decode(docxEntries.get(name)))
      .join('\n');
    expect(combinedSvgs).toContain('<svg');
    expect(combinedSvgs).toContain('Claire Dubois Blind Vault');
    expect(combinedSvgs).toContain('Restricted card');
    expect(combinedSvgs).toContain('Verify Lot Seal');
    expect(combinedSvgs).not.toContain(CARD_LABEL_SENTINEL);
    expect(combinedSvgs).not.toContain(KPI_SECRET_SENTINEL);
    expect(combinedSvgs).not.toContain(WORKFLOW_PROMPT_SENTINEL);
    expect(combinedSvgs).not.toContain(WORKFLOW_MAPPING_SENTINEL);

    // 3. Fail-closed when HostArtifactID is omitted (Pass 2B Patch 6)
    await expect(
      ConvertMarkdownToPrintableHtml(markdown, 'ICF Briefing', { Strict: true }),
    ).rejects.toThrow(/unverified/i);
    await expect(
      ConvertMarkdownToDocxBytes(markdown, 'ICF Briefing', { Strict: true }),
    ).rejects.toThrow(/unverified/i);

    const unverifiedHtml = await ConvertMarkdownToPrintableHtml(markdown, 'ICF Briefing');
    expect(unverifiedHtml).not.toContain('<svg');
    expect(unverifiedHtml).not.toContain('Claire Dubois Blind Vault');
    expect(unverifiedHtml).not.toContain('Verify Lot Seal');
  });

  it('projects live Diagram & Workflow viewer results through ProjectDiagramForFreeze so secrets never leak', async () => {
    const liveWorkflowBlock: DocumentBlockSpec = {
      BlockID: 'blk-live-wf',
      Kind: 'Artifact',
      Mode: 'Live',
      Title: 'Live ICF Workflow',
      ArtifactID: 'art-wf-live',
      ArtifactType: 'Workflow',
      PageID: 'flow',
      EmbedMode: 'Link',
    };
    const liveResult: DocumentBlockExecutionResult = {
      BlockID: 'blk-live-wf',
      Kind: 'Artifact',
      Mode: 'Live',
      Success: true,
      Columns: [],
      Rows: [],
      TotalRowCount: 0,
      ArtifactContent: buildIcfWorkflowDraftJson(),
    };
    const markdown = DocumentLiveBlockEngine.Instance.SerializeBlockToMarkdownDirective(liveWorkflowBlock);
    const html = await ConvertMarkdownToPrintableHtml(markdown, 'Live Workflow Doc', {
      LiveBlockResults: new Map([['blk-live-wf', liveResult]]),
    });
    expect(html).toContain('<svg');
    expect(html).toContain('Verify Lot Seal');
    expect(html).toContain('Assign Blind Jury');
    expect(html).not.toContain(WORKFLOW_PROMPT_SENTINEL);
    expect(html).not.toContain(WORKFLOW_MAPPING_SENTINEL);
    expect(html).not.toContain('InternalSecretScore');
  });

  it('exports verified OOXML vector SVGs in PPTX & Printable Slide Deck HTML while preserving Whiteboard/chart PNG rasterization', () => {
    vi.stubEnv('MJ_FROZEN_BLOCK_HMAC_SECRET', TEST_HMAC_SECRET);
    const frozenDiagram = buildSignedFrozenBlock(
      'Diagram',
      'blk-slide-diag',
      HOST_DECK_ID,
      'art-diag-slide',
      'ver-diag-slide',
      'page-main',
    );
    const deckBase = SlideDeckEngine.Instance.CreateDefaultDeck('ICF Board Deck', HOST_DECK_ID);
    const deck: SlideDeckSpec = {
      ...deckBase,
      Slides: deckBase.Slides.map((slide, idx) =>
        idx === 1
          ? {
              ...slide,
              Regions: [
                {
                  RegionID: 'reg-diag',
                  Label: 'Architecture Diagram',
                  Kind: 'mj-block',
                  MarkdownContent: '',
                  BlockSpec: frozenDiagram,
                },
              ],
            }
          : slide,
      ),
    };

    const pkg = BuildSlideDeckPptx(deck, new Map(), {
      HostArtifactID: HOST_DECK_ID,
      Strict: true,
    });
    const pptxEntries = ExtractSafeZipArchive(pkg.Bytes);
    const svgEntry = pptxEntries.get('ppt/media/diagram-vector-1.svg');
    expect(svgEntry).toBeDefined();
    const svgText = new TextDecoder().decode(svgEntry!);
    expect(svgText).toContain('<svg');
    expect(svgText).toContain('Claire Dubois Blind Vault');
    expect(svgText).toContain('Restricted card');
    expect(svgText).not.toContain(CARD_LABEL_SENTINEL);
    expect(svgText).not.toContain(KPI_SECRET_SENTINEL);

    // Legible 480x300 PNG fallback accompanies SVG blip (F-8)
    const pngEntry = pptxEntries.get('ppt/media/diagram-vector-1.png')!;
    expect(pngEntry).toBeDefined();
    const pngView = new DataView(pngEntry.buffer, pngEntry.byteOffset, pngEntry.byteLength);
    expect(pngView.getUint32(16, false)).toBe(480);
    expect(pngView.getUint32(20, false)).toBe(300);

    const contentTypes = new TextDecoder().decode(pptxEntries.get('[Content_Types].xml'));
    expect(contentTypes).toContain('image/svg+xml');
    const slide2Xml = new TextDecoder().decode(pptxEntries.get('ppt/slides/slide2.xml'));
    expect(slide2Xml).toContain('asvg:svgBlip');

    // Printable slide deck HTML contains inline verified SVG INSIDE its slide section (F-8)
    const slideHtml = BuildPrintableSlideDeckHtml(deck, new Map(), {
      HostArtifactID: HOST_DECK_ID,
    });
    expect(slideHtml).toContain('<svg');
    expect(slideHtml).toContain('Claire Dubois Blind Vault');
    expect(slideHtml).not.toContain('mj-slide-diagram-vectors');
    const slide2Section = slideHtml.match(/<section class="print-slide-page"[^>]*>[\s\S]*?<\/section>/g)?.[1] ?? '';
    expect(slide2Section).toContain('<figure class="mj-slide-diagram-vector"');
    expect(slide2Section).toContain('Claire Dubois Blind Vault');

    // Without HostArtifactID, strict PPTX export rejects and non-strict omits vector SVG
    expect(() => BuildSlideDeckPptx(deck, new Map(), { Strict: true })).toThrow(/host|unverified/i);
    const unverifiedPkg = BuildSlideDeckPptx(deck, new Map());
    const unverifiedEntries = ExtractSafeZipArchive(unverifiedPkg.Bytes);
    expect(unverifiedEntries.get('ppt/media/diagram-vector-1.svg')).toBeUndefined();
    expect(unverifiedPkg.Warnings.some((w) => /host|unverified/i.test(w))).toBe(true);

    // Existing raster helper remains completely intact for Whiteboards and charts
    const whiteboardBlock: DocumentBlockSpec = {
      BlockID: 'blk-wb',
      Kind: 'Artifact',
      Mode: 'Live',
      ArtifactType: 'Whiteboard',
      Title: 'Legacy Whiteboard',
    };
    expect(IsVisualDiagramOrChartBlock(whiteboardBlock)).toBe(true);
    const pngBytes = RasterizeBlockDiagramToPng(whiteboardBlock);
    expect(pngBytes[0]).toBe(0x89);
    expect(pngBytes[1]).toBe(0x50);
  });

  it('exports anchored Diagram embeds in Excel with explicit labeled structural fallback, companion SVG, and fail-closed verification', async () => {
    vi.stubEnv('MJ_FROZEN_BLOCK_HMAC_SECRET', TEST_HMAC_SECRET);
    const frozenDiagram = buildSignedFrozenBlock(
      'Diagram',
      'emb-icf-diag',
      HOST_SHEET_ID,
      'art-diag-sheet',
      'ver-diag-sheet',
      'page-main',
    );
    const unverifiedWorkflow = buildSignedFrozenBlock(
      'Workflow',
      'emb-icf-wf-bad',
      'wrong-host-id',
      'art-wf-sheet',
      'ver-wf-sheet',
      'flow',
    );

    const sheetInputs = [
      {
        Sheet: {
          name: 'ICF Entries',
          data: [{ Lot: 'ICF-2026-01', Steward: 'Claire Dubois' }],
        },
        EmbeddedArtifacts: [
          {
            EmbedID: 'emb-icf-diag',
            Title: 'ICF Cup Architecture',
            ArtifactID: 'art-diag-sheet',
            ArtifactVersionID: 'ver-diag-sheet',
            ArtifactTypeName: 'Diagram',
            PageID: 'page-main',
            AnchorCell: 'F2',
            WidthPx: 480,
            HeightPx: 260,
            AllowInlineEdit: false,
            FrozenSnapshot: frozenDiagram.FrozenSnapshot,
          },
          {
            EmbedID: 'emb-icf-wf-bad',
            Title: 'Unverified Workflow',
            ArtifactID: 'art-wf-sheet',
            ArtifactVersionID: 'ver-wf-sheet',
            ArtifactTypeName: 'Workflow',
            PageID: 'flow',
            AnchorCell: 'F12',
            WidthPx: 420,
            HeightPx: 240,
            AllowInlineEdit: false,
            FrozenSnapshot: unverifiedWorkflow.FrozenSnapshot,
          },
        ],
      },
    ];

    const result = await ExportWorkbookWithDiagramEmbeds(sheetInputs, {
      HostArtifactID: HOST_SHEET_ID,
      Strict: false,
    });
    expect(result.Success).toBe(true);
    expect(result.DiagramSvgsByEmbedId['emb-icf-diag']).toContain('<svg');
    expect(result.DiagramSvgsByEmbedId['emb-icf-wf-bad']).toBeUndefined();
    expect(result.Losses.some((l) => l.Code === 'XLSX_DIAGRAM_STRUCTURAL_FALLBACK')).toBe(true);
    expect(result.Losses.some((l) => l.Code === 'UNVERIFIED_DIAGRAM_SNAPSHOT')).toBe(true);

    // Reopen the generated .xlsx archive with ExcelJS and verify anchored cells & zero sentinel leaks
    const reopened = new ExcelJS.Workbook();
    const xlsxBuf = new ArrayBuffer(result.Bytes.byteLength);
    new Uint8Array(xlsxBuf).set(result.Bytes);
    await reopened.xlsx.load(xlsxBuf);
    const ws = reopened.getWorksheet('ICF Entries')!;
    expect(String(ws.getCell('F2').value)).toContain('ICF Cup Architecture');
    expect(String(ws.getCell('F3').value)).toContain('Anchor: F2 (480x260px)');
    expect(String(ws.getCell('F12').value)).toContain('Unverified Diagram Snapshot');

    const allCellText: string[] = [];
    ws.eachRow((row) => {
      row.eachCell((cell) => {
        allCellText.push(String(cell.value ?? ''));
      });
    });
    const joined = allCellText.join('\n');
    expect(joined).toContain('Claire Dubois Blind Vault');
    expect(joined).toContain('Restricted card');
    expect(joined).not.toContain(CARD_LABEL_SENTINEL);
    expect(joined).not.toContain(KPI_SECRET_SENTINEL);
    expect(joined).not.toContain(WORKFLOW_PROMPT_SENTINEL);

    // ExportWorkbookWithDiagramEmbeds ALSO embeds OOXML vector drawing parts (xl/drawings + xl/media/*.svg) (F-7)
    const excelEntries = ExtractSafeZipArchive(result.Bytes);
    expect(excelEntries.has('xl/drawings/drawing-diagram-1.xml')).toBe(true);
    expect(excelEntries.has('xl/media/diagram-vector-1.svg')).toBe(true);
    expect(new TextDecoder().decode(excelEntries.get('xl/drawings/drawing-diagram-1.xml')!)).toContain('asvg:svgBlip');

    // Strict mode without AllowLabeledFallback refuses lossy fallback and unverified snapshots
    await expect(
      ExportWorkbookWithDiagramEmbeds([sheetInputs[0]], {
        HostArtifactID: HOST_SHEET_ID,
        Strict: true,
      }),
    ).rejects.toThrow(/strict|unverified|fallback/i);
  });

  it('exports LIVE Diagram & Workflow blocks in PPTX (including Strict mode) and Printable HTML without relaxing authored-Frozen verification (F-6)', () => {
    const liveDiagramBlock: DocumentBlockSpec = {
      BlockID: 'blk-live-slide-diag',
      Kind: 'Artifact',
      Mode: 'Live',
      Title: 'Live ICF Architecture',
      ArtifactID: 'art-live-diag-1',
      ArtifactType: 'Diagram',
      PageID: 'page-main',
      EmbedMode: 'Link',
    };
    const liveWorkflowBlock: DocumentBlockSpec = {
      BlockID: 'blk-live-slide-wf',
      Kind: 'Artifact',
      Mode: 'Live',
      Title: 'Live ICF Workflow',
      ArtifactID: 'art-live-wf-1',
      ArtifactType: 'Workflow',
      PageID: 'flow',
      EmbedMode: 'Link',
    };
    const liveResults = new Map<string, DocumentBlockExecutionResult>([
      [
        'blk-live-slide-diag',
        {
          BlockID: 'blk-live-slide-diag',
          Kind: 'Artifact',
          Mode: 'Live',
          Success: true,
          Columns: [],
          Rows: [],
          TotalRowCount: 0,
          ArtifactContent: buildIcfDiagramJson(),
          ArtifactType: 'Diagram',
        },
      ],
      [
        'blk-live-slide-wf',
        {
          BlockID: 'blk-live-slide-wf',
          Kind: 'Artifact',
          Mode: 'Live',
          Success: true,
          Columns: [],
          Rows: [],
          TotalRowCount: 0,
          ArtifactContent: buildIcfWorkflowDraftJson(),
          ArtifactType: 'Workflow',
        },
      ],
    ]);

    const deckBase = SlideDeckEngine.Instance.CreateDefaultDeck('ICF Live Deck', HOST_DECK_ID);
    const deck: SlideDeckSpec = {
      ...deckBase,
      Slides: deckBase.Slides.map((slide, idx) =>
        idx === 1
          ? {
              ...slide,
              Layout: 'Comparison',
              Regions: [
                {
                  RegionID: 'reg-live-left',
                  Label: 'Live Diagram',
                  Kind: 'mj-block',
                  MarkdownContent: '',
                  BlockSpec: liveDiagramBlock,
                },
                {
                  RegionID: 'reg-live-right',
                  Label: 'Live Workflow',
                  Kind: 'mj-block',
                  MarkdownContent: '',
                  BlockSpec: liveWorkflowBlock,
                },
              ],
            }
          : slide,
      ),
    };

    // 1. Live PPTX export succeeds even with Strict: true and embeds BOTH vector SVGs with zero warnings
    const pkg = BuildSlideDeckPptx(deck, liveResults, {
      HostArtifactID: HOST_DECK_ID,
      Strict: true,
    });
    expect(pkg.Warnings).toEqual([]);
    const entries = ExtractSafeZipArchive(pkg.Bytes);
    const svg1 = new TextDecoder().decode(entries.get('ppt/media/diagram-vector-1.svg')!);
    const svg2 = new TextDecoder().decode(entries.get('ppt/media/diagram-vector-2.svg')!);
    expect(svg1).toContain('Claire Dubois Blind Vault');
    expect(svg1).toContain('Restricted card');
    expect(svg1).not.toContain(CARD_LABEL_SENTINEL);
    expect(svg1).not.toContain(KPI_SECRET_SENTINEL);
    expect(svg2).toContain('Verify Lot Seal');
    expect(svg2).toContain('Assign Blind Jury');
    expect(svg2).not.toContain(WORKFLOW_PROMPT_SENTINEL);
    expect(svg2).not.toContain(WORKFLOW_MAPPING_SENTINEL);

    // 2. Live Printable HTML embeds BOTH figures inline inside slide 2 (not after last slide)
    const html = BuildPrintableSlideDeckHtml(deck, liveResults, {
      HostArtifactID: HOST_DECK_ID,
      Strict: true,
    });
    expect(html).not.toContain('mj-slide-diagram-vectors');
    const sections = html.match(/<section class="print-slide-page"[^>]*>[\s\S]*?<\/section>/g) ?? [];
    expect(sections.length).toBeGreaterThanOrEqual(2);
    expect(sections[1]).toContain('data-block-id="blk-live-slide-diag"');
    expect(sections[1]).toContain('data-block-id="blk-live-slide-wf"');
    expect(sections[1]).toContain('Claire Dubois Blind Vault');
    expect(sections[1]).toContain('Verify Lot Seal');
    expect(sections[1]).not.toContain(WORKFLOW_PROMPT_SENTINEL);
    expect(sections[1]).not.toContain(KPI_SECRET_SENTINEL);

    // 3. Authored-Frozen unsigned block is STILL rejected in Strict mode
    const unsignedFrozenDeck: SlideDeckSpec = {
      ...deck,
      Slides: deck.Slides.map((slide, idx) =>
        idx === 1
          ? {
              ...slide,
              Regions: [
                {
                  RegionID: 'reg-bad-frozen',
                  Label: 'Unsigned Frozen',
                  Kind: 'mj-block',
                  MarkdownContent: '',
                  BlockSpec: { ...liveDiagramBlock, Mode: 'Frozen', BlockID: 'blk-unsigned-frozen' },
                },
              ],
            }
          : slide,
      ),
    };
    expect(() => BuildSlideDeckPptx(unsignedFrozenDeck, new Map(), { HostArtifactID: HOST_DECK_ID, Strict: true })).toThrow(/unverified|missing/i);
    expect(() => BuildPrintableSlideDeckHtml(unsignedFrozenDeck, new Map(), { HostArtifactID: HOST_DECK_ID, Strict: true })).toThrow(/unverified|missing/i);
  });

  it('places two diagrams on one PPTX slide at distinct non-overlapping region bounds and produces legible PNG fallbacks (F-8)', () => {
    vi.stubEnv('MJ_FROZEN_BLOCK_HMAC_SECRET', TEST_HMAC_SECRET);
    const frozenLeft = buildSignedFrozenBlock(
      'Diagram',
      'blk-left-diag',
      HOST_DECK_ID,
      'art-diag-left',
      'ver-diag-left',
      'page-main',
    );
    const frozenRight = buildSignedFrozenBlock(
      'Workflow',
      'blk-right-wf',
      HOST_DECK_ID,
      'art-wf-right',
      'ver-wf-right',
      'flow',
    );
    const deckBase = SlideDeckEngine.Instance.CreateDefaultDeck('Two-Diagram Slide', HOST_DECK_ID);
    const deck: SlideDeckSpec = {
      ...deckBase,
      Slides: deckBase.Slides.map((slide, idx) =>
        idx === 1
          ? {
              ...slide,
              Layout: 'Comparison',
              Regions: [
                { RegionID: 'reg-left', Label: 'Left Diagram', Kind: 'mj-block', MarkdownContent: '', BlockSpec: frozenLeft },
                { RegionID: 'reg-right', Label: 'Right Workflow', Kind: 'mj-block', MarkdownContent: '', BlockSpec: frozenRight },
              ],
            }
          : slide,
      ),
    };

    const pkg = BuildSlideDeckPptx(deck, new Map(), { HostArtifactID: HOST_DECK_ID, Strict: true });
    const entries = ExtractSafeZipArchive(pkg.Bytes);
    const slide2Xml = new TextDecoder().decode(entries.get('ppt/slides/slide2.xml')!);

    const picMatches = Array.from(slide2Xml.matchAll(/<p:pic>[\s\S]*?<\/p:pic>/g)).map((m) => m[0]);
    expect(picMatches.length).toBe(2);

    const bounds = picMatches.map((pic) => {
      const m = /<a:off x="(\d+)" y="(\d+)"\/>\s*<a:ext cx="(\d+)" cy="(\d+)"\/>/.exec(pic);
      expect(m).not.toBeNull();
      return { x: Number(m![1]), y: Number(m![2]), cx: Number(m![3]), cy: Number(m![4]) };
    });

    // Must NOT use hardcoded (457200, 1371600) or overlap each other!
    expect(bounds[0].x).not.toBe(bounds[1].x);
    expect(bounds[0].x + bounds[0].cx).toBeLessThanOrEqual(bounds[1].x);

    // Fallback PNG helper returns a legible 480x300 PNG (not 24x16)
    const fallbackPng = BuildOoxmlSvgFallbackPng(
      ProjectDiagramForFreeze(buildIcfDiagramJson(), {
        SourceType: 'Diagram',
        SourceArtifactID: 'art-diag-left',
        SourceVersionID: 'ver-diag-left',
        PageID: 'page-main',
      }),
    );
    const view = new DataView(fallbackPng.buffer, fallbackPng.byteOffset, fallbackPng.byteLength);
    expect(view.getUint32(16, false)).toBe(480);
    expect(view.getUint32(20, false)).toBe(300);
  });

  it('routes production SpreadsheetEngine.Instance.ExportToXlsxBytes through verified vector drawing emission (F-7)', () => {
    vi.stubEnv('MJ_FROZEN_BLOCK_HMAC_SECRET', TEST_HMAC_SECRET);
    const frozenDiagram = buildSignedFrozenBlock(
      'Diagram',
      'emb-prod-sheet-1',
      HOST_SHEET_ID,
      'art-diag-prod',
      'ver-diag-prod',
      'page-main',
    );
    const wb = SpreadsheetEngine.Instance.CreateEmptyWorkbook('ICF Production Sheet');
    wb.Worksheets[0].EmbeddedArtifacts.push({
      EmbedID: 'emb-prod-sheet-1',
      Title: 'ICF Cup Architecture',
      ArtifactID: 'art-diag-prod',
      ArtifactVersionID: 'ver-diag-prod',
      VersionID: 'ver-diag-prod',
      Mode: 'Frozen',
      ArtifactTypeName: 'Diagram',
      AnchorCell: 'G4',
      WidthPx: 500,
      HeightPx: 320,
      AllowInlineEdit: false,
      PageID: 'page-main',
      EmbedMode: 'Link',
      DisplayMode: 'snapshot',
      FrozenSnapshot: frozenDiagram.FrozenSnapshot,
    });

    const bytes = SpreadsheetEngine.Instance.ExportToXlsxBytes(wb, true, {
      HostArtifactID: HOST_SHEET_ID,
      Strict: true,
    });
    const entries = ExtractSafeZipArchive(bytes);
    expect(entries.has('xl/drawings/drawing1.xml')).toBe(true);
    expect(entries.has('xl/drawings/_rels/drawing1.xml.rels')).toBe(true);
    expect(entries.has('xl/media/diagram-vector-1.svg')).toBe(true);
    expect(entries.has('xl/media/diagram-vector-1.png')).toBe(true);
    const svg = new TextDecoder().decode(entries.get('xl/media/diagram-vector-1.svg')!);
    expect(svg).toContain('Claire Dubois Blind Vault');
    expect(svg).toContain('Restricted card');
    expect(svg).not.toContain(CARD_LABEL_SENTINEL);
    expect(svg).not.toContain(KPI_SECRET_SENTINEL);
  });

  it('preserves slide title, subtitle, narrative text region, cards, and footer when embedding a Diagram/Workflow in PPTX and positions picture strictly inside region ContentBounds (F-1)', () => {
    vi.stubEnv('MJ_FROZEN_BLOCK_HMAC_SECRET', TEST_HMAC_SECRET);
    const frozenDiagram = buildSignedFrozenBlock(
      'Diagram',
      'blk-narrative-diag',
      HOST_DECK_ID,
      'art-diag-narr',
      'ver-diag-narr',
      'page-main',
    );
    const deckBase = SlideDeckEngine.Instance.CreateDefaultDeck('ICF Gala Deck', HOST_DECK_ID);
    const deck: SlideDeckSpec = {
      ...deckBase,
      Master: {
        ...deckBase.Master,
        FooterText: 'ICF Confidential Review',
        ShowDate: true,
        ShowSlideNumbers: true,
      },
      Slides: deckBase.Slides.map((slide, idx) =>
        idx === 1
          ? {
              ...slide,
              Title: 'ICF Blind Vault Architecture Overview',
              Subtitle: 'Claire Dubois Review Board · Q4 Briefing',
              Layout: 'Comparison',
              Regions: [
                {
                  RegionID: 'r0',
                  Label: 'Executive Narrative',
                  Kind: 'rich-text',
                  MarkdownContent: 'Every lot passes through blind seal verification before jury review.',
                },
                {
                  RegionID: 'r1',
                  Label: 'ICF Diagram',
                  Kind: 'mj-block',
                  MarkdownContent: '',
                  BlockSpec: { ...frozenDiagram, Title: 'ICF Diagram' },
                },
              ],
            }
          : slide,
      ),
    };

    const pkg = BuildSlideDeckPptx(deck, new Map(), { HostArtifactID: HOST_DECK_ID, Strict: true });
    expect(pkg.Warnings).toEqual([]);
    const entries = ExtractSafeZipArchive(pkg.Bytes);
    const slide2Xml = new TextDecoder().decode(entries.get('ppt/slides/slide2.xml')!);

    // Title, Subtitle, sibling narrative text region (mj:region:r0), cards, and footer MUST ALL survive!
    expect(slide2Xml).toContain('ICF Blind Vault Architecture Overview');
    expect(slide2Xml).toContain('Claire Dubois Review Board');
    expect(slide2Xml).toContain('mj:region:r0');
    expect(slide2Xml).toContain('Every lot passes through blind seal verification before jury review.');
    expect(slide2Xml).toContain('Card-r0');
    expect(slide2Xml).toContain('Card-r1');
    expect(slide2Xml).toContain('mj:footer:line');
    expect(slide2Xml).toContain('ICF Confidential Review');

    // Exactly ONE <p:pic> for the diagram (no duplicate augmentation) and valid SVG/PNG media parts
    const pics = Array.from(slide2Xml.matchAll(/<p:pic>[\s\S]*?<\/p:pic>/g)).map((m) => m[0]);
    expect(pics).toHaveLength(1);
    expect(pics[0]).toContain('asvg:svgBlip');
    expect(entries.has('ppt/media/diagram-vector-1.svg')).toBe(true);
    expect(entries.has('ppt/media/diagram-vector-1.png')).toBe(true);

    // Picture bounds MUST lie strictly inside region r1's computed ContentBounds (NOT y=0 thumbnail!)
    const boundsMatch = /<a:off x="(\d+)" y="(\d+)"\/>\s*<a:ext cx="(\d+)" cy="(\d+)"\/>/.exec(pics[0]);
    expect(boundsMatch).not.toBeNull();
    const picX = Number(boundsMatch![1]);
    const picY = Number(boundsMatch![2]);
    const picCx = Number(boundsMatch![3]);
    const picCy = Number(boundsMatch![4]);

    const slide2 = pkg.FrozenDeck.Slides[1];
    const tokens = ResolveSlideTokens(slide2, pkg.FrozenDeck.Theme, pkg.FrozenDeck.Master, { StrictOffline: true });
    const geom = ComputeSlideGeometry(slide2, pkg.FrozenDeck.AspectRatio, { Motif: tokens.Motif });
    const r1Bounds = geom.Regions[1].ContentBounds;
    const minX = LogicalPxToEmu(r1Bounds.X);
    const minY = LogicalPxToEmu(r1Bounds.Y);
    const maxX = LogicalPxToEmu(r1Bounds.X + r1Bounds.Width);
    const maxY = LogicalPxToEmu(r1Bounds.Y + r1Bounds.Height);

    expect(picY).toBeGreaterThan(0);
    expect(picX).toBeGreaterThanOrEqual(minX - 10);
    expect(picY).toBeGreaterThanOrEqual(minY - 10);
    expect(picX + picCx).toBeLessThanOrEqual(maxX + 10);
    expect(picY + picCy).toBeLessThanOrEqual(maxY + 10);
  });
});
