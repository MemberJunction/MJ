import { describe, expect, it } from 'vitest';
import {
  BuildDocumentPrintablePdfCss,
  BuildDocxImportFidelityResult,
  BuildWordTrackedDiffSpans,
  ParseMarkdownTableLines,
  RunDocumentExportPreflight,
  TokenizeInlineMarkdownRuns,
} from '../document-export.util.js';
import {
  BuildPrintableSlideDeckHtml,
  EncodePngBytesToDataUri,
  ParseMarkdownPipeTable,
  ResolveOfflineAssetsAsDataUris,
  SniffRasterMimeFromBytes,
} from '../slide-deck-export.util.js';
import { ExtractDocumentDesignConfig } from '../../docs/document-design-presets.js';
import { GetDefaultSlideDeckEngine } from '../../slides/slide-deck-engine.js';

describe('document-export.util & slide-deck-export.util (L0 pure)', () => {
  it('runs document export preflight detecting relative images, wide portrait tables, and pending markup', () => {
    const md = [
      '# Report',
      '![Broken](relative/img.png)',
      '| C1 | C2 | C3 | C4 | C5 | C6 | C7 |',
      '| --- | --- | --- | --- | --- | --- | --- |',
      '| 1 | 2 | 3 | 4 | 5 | 6 | 7 |',
    ].join('\n');

    const report = RunDocumentExportPreflight(md, {
      Strict: true,
      Suggestions: [
        {
          SuggestionID: 's1',
          BlockID: 'b1',
          AuthorName: 'Alice',
          CreatedAt: '2026-12-01T00:00:00Z',
          OriginalMarkdown: 'Old',
          ProposedMarkdown: 'New',
          Rationale: 'Update',
          Status: 'Pending',
        },
      ],
    });

    expect(report.Passed).toBe(false);
    expect(report.StrictFailed).toBe(true);
    expect(report.RecommendedOrientation).toBe('landscape');
    expect(report.Issues.some((i) => i.Code === 'untrusted_or_relative_image_url')).toBe(true);
    expect(report.Issues.some((i) => i.Code === 'wide_table_portrait')).toBe(true);
    expect(report.Issues.some((i) => i.Code === 'pending_review_markup')).toBe(true);
  });

  it('builds DOCX import fidelity results, tracked diff spans, inline runs, tables, and printable CSS', () => {
    const result = BuildDocxImportFidelityResult(
      '# Title\n\nBody text.',
      {
        MJBlocks: [],
        DesignConfig: { PresetID: 'executive' },
        TrackedChanges: [
          {
            Author: 'Reviewer',
            Date: '2026-12-01T00:00:00Z',
            DeletedText: 'old',
            InsertedText: 'new',
            ParagraphOriginalText: 'old text',
            ParagraphProposedText: 'new text',
          },
        ],
        Comments: [],
        FootnotesCount: 1,
        EndnotesCount: 0,
        ChartsCount: 0,
        SmartArtCount: 0,
        TextBoxesCount: 0,
        FloatingDrawingsCount: 0,
        EmbeddedMediaCount: 0,
      },
      'brief.docx',
      1700000000000,
    );

    expect(result.Report.ImportedTrackedChangesCount).toBe(1);
    expect(result.Report.Warnings.some((w) => w.Code === 'footnotes_flattened')).toBe(true);
    expect(result.Report.RestoredDesignPresetID).toBe('executive');

    const spans = BuildWordTrackedDiffSpans('Revenue grew 10%', 'Revenue grew 25%');
    expect(spans.some((s) => s.Kind === 'delete' && s.Text.includes('10%'))).toBe(true);
    expect(spans.some((s) => s.Kind === 'insert' && s.Text.includes('25%'))).toBe(true);

    const inlineRuns = TokenizeInlineMarkdownRuns('Hello **bold** and `code` [link](https://example.com)');
    expect(inlineRuns.some((r) => r.Kind === 'bold' && r.Text === 'bold')).toBe(true);
    expect(inlineRuns.some((r) => r.Kind === 'code' && r.Text === 'code')).toBe(true);
    expect(inlineRuns.some((r) => r.Kind === 'link' && r.Url === 'https://example.com')).toBe(true);

    const table = ParseMarkdownTableLines(['| A | B\\|C |', '| --- | --- |', '| 1 | 2 |']);
    expect(table.headers).toEqual(['A', 'B|C']);
    expect(table.rows).toEqual([['1', '2']]);

    const css = BuildDocumentPrintablePdfCss(ExtractDocumentDesignConfig(''), 'markup');
    expect(css).toContain('ins.mj-print-ins');
    expect(css).toContain('del.mj-print-del');
  });

  it('sniffs raster bytes, resolves offline deck assets, and builds printable slide HTML', async () => {
    const pngBytes = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
    expect(SniffRasterMimeFromBytes(pngBytes.subarray(0, -12))).toBeNull();
    expect(SniffRasterMimeFromBytes(pngBytes)).toBe('image/png');
    expect(EncodePngBytesToDataUri(pngBytes)).toMatch(/^data:image\/png;base64,/);

    const deck = GetDefaultSlideDeckEngine().CreateDefaultDeck('Board Deck');
    deck.Master.LogoUrl = 'https://cdn.example.com/logo.png';
    const assets = await ResolveOfflineAssetsAsDataUris(deck, {
      FetchImpl: (async () =>
        new Response(pngBytes, {
          status: 200,
          headers: { 'content-type': 'image/png' },
        })) as typeof fetch,
    });
    expect(assets.get('https://cdn.example.com/logo.png')).toMatch(/^data:image\/png;base64,/);

    const printableHtml = BuildPrintableSlideDeckHtml(deck, true);
    expect(printableHtml).toContain('Board Deck');
    expect(printableHtml).toContain('print-slide-page');

    const pipeTable = ParseMarkdownPipeTable('| Col1 | Col2 |\n| --- | --- |\n| V1 | V2 |');
    expect(pipeTable).toEqual({ Headers: ['Col1', 'Col2'], Rows: [['V1', 'V2']] });
  });
});

it.each([
  ['jpeg', '/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAj/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAABQj/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCewFIh3//Z'],
  ['gif', 'R0lGODlhAQABAIAAAExpcQAA/yH5BAUAAAAALAAAAAABAAEAAAICTAEAOw=='],
  ['webp', 'UklGRjoAAABXRUJQVlA4IC4AAACQAQCdASoBAAEAAUAmJaACdLoAA5gA/vtV4/+lwf/S4P/pcH/pcH8bss4bpAAA']
])('M07 checks %s dimension headers and rejects signature-only data', (format, encoded) => {
  const bytes = Buffer.from(encoded, 'base64');
  expect(SniffRasterMimeFromBytes(bytes)).toBe('image/' + format);
  expect(SniffRasterMimeFromBytes(bytes.subarray(0, 12))).toBeNull();
});
