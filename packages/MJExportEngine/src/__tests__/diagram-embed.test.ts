import ExcelJS from 'exceljs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BuildBlockIdentityBinding,
  ComputeFrozenSnapshotHash,
  ExtractSafeZipArchive,
  ProjectDiagramForFreeze,
  type DocumentBlockExecutionResult,
  type DocumentBlockSpec,
  type FrozenBlockSnapshot,
} from '@memberjunction/artifacts-core';
import { DocumentLiveBlockEngine, SlideDeckEngine, type SlideDeckSpec } from '@memberjunction/core-entities';
import type { DiagramDocument } from '@memberjunction/diagram-core';
import { CreateWorkflowDraft } from '@memberjunction/workflow-studio-core';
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
        Label: 'Claire Dubois Submission',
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
        Label: 'ICF Blind Vault',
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
    expect(html).toContain('Claire Dubois Submission');
    expect(html).toContain('ICF Blind Vault');
    expect(html).toContain('Restricted card');
    expect(html).toContain('Verify Lot Seal');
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
    expect(combinedSvgs).toContain('Claire Dubois Submission');
    expect(combinedSvgs).toContain('Restricted card');
    expect(combinedSvgs).toContain('Verify Lot Seal');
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
    expect(unverifiedHtml).not.toContain('Claire Dubois Submission');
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
    expect(svgText).toContain('Claire Dubois Submission');
    expect(svgText).toContain('Restricted card');
    expect(svgText).not.toContain(KPI_SECRET_SENTINEL);

    const contentTypes = new TextDecoder().decode(pptxEntries.get('[Content_Types].xml'));
    expect(contentTypes).toContain('image/svg+xml');
    const slide2Xml = new TextDecoder().decode(pptxEntries.get('ppt/slides/slide2.xml'));
    expect(slide2Xml).toContain('asvg:svgBlip');

    // Printable slide deck HTML contains inline verified SVG
    const slideHtml = BuildPrintableSlideDeckHtml(deck, new Map(), {
      HostArtifactID: HOST_DECK_ID,
    });
    expect(slideHtml).toContain('<svg');
    expect(slideHtml).toContain('Claire Dubois Submission');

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
    expect(joined).toContain('Claire Dubois Submission');
    expect(joined).toContain('Restricted card');
    expect(joined).not.toContain(KPI_SECRET_SENTINEL);
    expect(joined).not.toContain(WORKFLOW_PROMPT_SENTINEL);

    // Strict mode without AllowLabeledFallback refuses lossy fallback and unverified snapshots
    await expect(
      ExportWorkbookWithDiagramEmbeds([sheetInputs[0]], {
        HostArtifactID: HOST_SHEET_ID,
        Strict: true,
      }),
    ).rejects.toThrow(/strict|unverified|fallback/i);
  });
});
