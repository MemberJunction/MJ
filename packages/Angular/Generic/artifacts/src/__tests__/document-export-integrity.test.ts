// @vitest-environment jsdom
import '@angular/compiler';
import { ChangeDetectorRef, Injector, runInInjectionContext } from '@angular/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DocumentBlockSourceFingerprint, ExtractSafeZipArchive, ParseDocumentBlocks, SerializeDocumentBlock, RunDocumentExportPreflight,
  type DocumentBlockExecutionResult, type DocumentBlockSpec,
} from '@memberjunction/artifacts-core';
import { type IMetadataProvider, UserInfo } from '@memberjunction/core';
import { DocumentLiveBlockEngine, SpreadsheetEngine, type MJArtifactVersionEntity } from '@memberjunction/core-entities';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { DocumentCollaborationService } from '../lib/services/document-collaboration.service';
import { DocumentImportExportService } from '../lib/services/document-import-export.service';
import { MarkdownArtifactViewerComponent } from '../lib/components/plugins/markdown-artifact-viewer.component';

const live: DocumentBlockSpec = {
  BlockID: 'sales', Kind: 'SavedQuery', Mode: 'Live', QueryID: 'query-one', Parameters: { Year: 2026 },
  DisplayMode: 'chart', ChartType: 'bar', CategoryField: 'Label', ValueFields: ['Amount'],
};
const columns = [{ Name: 'Label', DisplayName: 'Label' }, { Name: 'Amount', DisplayName: 'Amount' }];
const frozen: DocumentBlockSpec = {
  BlockID: 'orders', Kind: 'EntityView', Mode: 'Frozen', EntityName: 'Orders', DisplayMode: 'chart',
  FrozenSnapshot: {
    FrozenByUserID: 'user', FrozenByUserName: 'User', FrozenAt: '2026-12-10T00:00:00.000Z',
    Columns: columns, Rows: [{ Label: 'PROBE_ONLY_41', Amount: 41 }], TotalRowCount: 1, SecurityWarningAcknowledged: true,
  },
};

function execution(block: DocumentBlockSpec, values: number[]): DocumentBlockExecutionResult {
  return {
    BlockID: block.BlockID, Kind: block.Kind, Mode: block.Mode, Success: true, DescriptorFingerprint: DocumentBlockSourceFingerprint(block),
    Columns: columns, TotalRowCount: values.length,
    Rows: values.map((Amount, i) => ({ Label: i ? 'Two' : 'One', Amount })),
  };
}

function viewerFor(block: DocumentBlockSpec) {
  const service = new DocumentImportExportService();
  const collab = new DocumentCollaborationService();
  const injector = Injector.create({ providers: [
    { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn(), detectChanges: vi.fn() } },
    { provide: MJNotificationService, useValue: { CreateSimpleNotification: vi.fn() } },
    { provide: DocumentImportExportService, useValue: service },
    { provide: DocumentCollaborationService, useValue: collab },
  ] });
  const viewer = runInInjectionContext(injector, () => new MarkdownArtifactViewerComponent());
  viewer.MarkdownContent = SerializeDocumentBlock(block);
  viewer.DocumentSegments = collab.ParseDocumentSegments(viewer.MarkdownContent);
  viewer.readonly = false;
  viewer.HasEditPermission = true;
  return { viewer, service };
}

function providerForViewer() {
  const user = new UserInfo();
  user.ID = 'reader';
  return { CurrentUser: user } as IMetadataProvider;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Docs export integrity', () => {
  it.each(['unsigned', 'denied'])('withholds %s rows from Word, custom properties, images, print and Markdown', async reason => {
    const { viewer, service } = viewerFor(frozen);
    const verified = reason === 'denied';
    vi.spyOn(viewer, 'IsSnapshotVerified').mockReturnValue(verified);
    const projection = vi.spyOn(DocumentLiveBlockEngine.Instance, 'ProjectFrozenSnapshotForViewer').mockReturnValue({
      Allowed: false, Rows: [], Columns: [], Snapshot: frozen.FrozenSnapshot!,
    });
    const rasterize = vi.fn(async () => null);
    const opts = { ...viewer['documentExportData'](), RasterizeBlockToPng: rasterize,
      LiveBlockResults: new Map([[frozen.BlockID, { ...execution(frozen, [41]), Mode: 'Live' as const, Rows: frozen.FrozenSnapshot!.Rows }]]),
    };
    const markdown = viewer.MarkdownContent;
    const strict = { ...opts, Strict: true };
    const report = RunDocumentExportPreflight(markdown, strict);
    expect(projection).toHaveBeenCalledTimes(verified ? 1 : 0);
    expect(viewer.GetFrozenSnapshotForBlock(frozen)).toBeNull();
    expect(report).toMatchObject({ Passed: false, StrictFailed: true, ErrorCount: 1 });
    expect(report.Issues[0].Code).toBe(verified ? 'denied_live_block' : 'unverified_frozen_snapshot');
    await expect(service.ConvertMarkdownToDocxBytes(markdown, 'Test', strict)).rejects.toThrow(/Strict export preflight/);
    await expect(service.DownloadDocxFile(markdown, 'test', 'Test', strict)).rejects.toThrow(/Strict export preflight/);
    const entries = ExtractSafeZipArchive(await service.ConvertMarkdownToDocxBytes(markdown, 'Test', opts));
    expect(rasterize).not.toHaveBeenCalled();
    expect([...entries.keys()].some(name => name.endsWith('.png'))).toBe(false);
    const download = vi.spyOn(service, 'DownloadMarkdownFile').mockImplementation(() => {});
    viewer.OnExportMarkdown();
    const print = viewer['renderDocumentPrintableHtml']();
    const writeText = vi.fn(async (_text: string) => {});
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    viewer.OnCopy();
    const xml = new TextDecoder().decode(entries.get('word/document.xml'));
    const props = new TextDecoder().decode(entries.get('docProps/custom.xml'));
    expect(props).toContain('MJBlocks');
    expect(props).not.toContain('FrozenSnapshot');
    for (const out of [xml, print, download.mock.calls[0][0], writeText.mock.calls[0][0]]) {
      expect(out).toMatch(verified ? /access denied/i : /unverified/i);
      expect(out).not.toContain('PROBE_ONLY_41');
    }
    expect(props).not.toContain('PROBE_ONLY_41');
  });

  it('projects the same snapshot for document, directive, block and selection clipboard copies', () => {
    const { viewer } = viewerFor(frozen);
    const writeText = vi.fn(async (_text: string) => {});
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    vi.spyOn(viewer, 'IsSnapshotVerified').mockReturnValue(true);
    const visible = execution(frozen, [40]);
    const project = vi.spyOn(DocumentLiveBlockEngine.Instance, 'ProjectFrozenSnapshotForViewer').mockReturnValue({
      Allowed: true, Rows: visible.Rows, Columns: visible.Columns, Snapshot: { ...frozen.FrozenSnapshot!, Rows: visible.Rows },
    });
    const seg = viewer.DocumentSegments.find(part => part.Descriptor)!;
    viewer.OnCopy();
    viewer.CopyBlockDirectiveJson(frozen);
    viewer.CopyDocsSelectionOrBlock(seg, 'markdown');
    viewer['contextMenuSelectionText'] = viewer.MarkdownContent;
    viewer.CopyDocsSelectionOrBlock(seg, 'rich');
    expect(writeText).toHaveBeenCalledTimes(4);
    for (const [text] of writeText.mock.calls) {
      expect(ParseDocumentBlocks(text)[0].BlockSpec?.FrozenSnapshot?.Rows).toEqual(visible.Rows);
      expect(text).not.toContain('PROBE_ONLY_41');
    }
    expect(project).toHaveBeenCalledTimes(4);
  });

  it.each([
    ['Whiteboard', '42'], ['Whiteboard', '"str"'], ['Whiteboard', '{}'], ['Whiteboard', '{"pages":[{}]}'],
    ['Excel Spreadsheet', '{}'], ['Excel Spreadsheet', '{"Worksheets":[null]}'],
    ['Excel Spreadsheet', '{"Worksheets":[{"Cells":{"A1":42}}]}'],
  ])('fails strict preflight for malformed inline %s %s', (ArtifactType, Content) => {
    const block: DocumentBlockSpec = { BlockID: 'embed', Kind: 'Artifact', ArtifactID: 'work', EmbedMode: 'Inline', Mode: 'Live', ArtifactType };
    const { viewer } = viewerFor(block);
    viewer.Provider = providerForViewer();
    viewer['cacheEmbeddedVersionEntity']('work', { ID: 'version', ArtifactID: 'work', Content } as MJArtifactVersionEntity);
    const options = { ...viewer['documentExportData'](), Strict: true };
    expect(options.LiveBlockResults?.get('embed')).toMatchObject({ Success: false, ErrorMessage: expect.any(String) });
    expect(RunDocumentExportPreflight(viewer.MarkdownContent, options)).toMatchObject({ Passed: false, StrictFailed: true });
  });

  it('discloses missing and sampled results and requires explicit sample opt-in for strict Word export', async () => {
    const { viewer, service } = viewerFor(live);
    const markdown = viewer.MarkdownContent;
    const options = { ...viewer['documentExportData'](), Strict: true };
    expect(RunDocumentExportPreflight(markdown, { Strict: true })).toMatchObject({ Passed: false, StrictFailed: true, ErrorCount: 1 });
    expect(RunDocumentExportPreflight(markdown, options).Issues[0].Code).toBe('missing_live_block_result');
    expect(viewer['renderDocumentPrintableHtml']()).toContain('unavailable');
    viewer.Provider = providerForViewer();
    vi.spyOn(DocumentLiveBlockEngine.Instance, 'ExecuteBlock').mockResolvedValue({ ...execution(live, [42, 21]), TotalRowCount: 357 });
    await viewer.RefreshLiveBlock(live);
    Object.assign(options, viewer['documentExportData']());
    expect(RunDocumentExportPreflight(markdown, options)).toMatchObject({ Passed: false, StrictFailed: true, ErrorCount: 1 });
    await expect(service.ConvertMarkdownToDocxBytes(markdown, 'Sales', options)).rejects.toThrow(/2 of 357/);
    const allowed = { ...options, AllowSampledData: true };
    expect(RunDocumentExportPreflight(markdown, allowed)).toMatchObject({ Passed: true, WarningCount: 1 });
    const entries = ExtractSafeZipArchive(await service.ConvertMarkdownToDocxBytes(markdown, 'Sales', allowed));
    expect(new TextDecoder().decode(entries.get('word/document.xml'))).toContain('2 of 357');
    expect(viewer['renderDocumentPrintableHtml']()).toContain('2 of 357');
  });

  it('uses the verified viewer projection for metadata, tables and picture input, preserving frozen sample disclosure', async () => {
    const block = { ...frozen, FrozenSnapshot: { ...frozen.FrozenSnapshot!, TotalRowCount: 357 } };
    const { viewer, service } = viewerFor(block);
    vi.spyOn(viewer, 'IsSnapshotVerified').mockReturnValue(true);
    const visible = execution(block, [42, 21]);
    const project = vi.spyOn(DocumentLiveBlockEngine.Instance, 'ProjectFrozenSnapshotForViewer').mockReturnValue({
      Allowed: true, Rows: visible.Rows, Columns: visible.Columns, Snapshot: { ...block.FrozenSnapshot, Rows: visible.Rows },
    });
    const rasterize = vi.fn(async () => null);
    const opts = { ...viewer['documentExportData'](), RasterizeBlockToPng: rasterize };
    const entries = ExtractSafeZipArchive(await service.ConvertMarkdownToDocxBytes(viewer.MarkdownContent, 'Test', opts));
    expect(project).toHaveBeenCalledOnce();
    expect(rasterize).toHaveBeenCalledWith(expect.objectContaining({ FrozenSnapshot: expect.objectContaining({ Rows: visible.Rows }) }),
      expect.objectContaining({ Rows: visible.Rows, TotalRowCount: 357 }));
    for (const name of ['word/document.xml', 'docProps/custom.xml']) {
      const text = new TextDecoder().decode(entries.get(name));
      expect(text).toContain('One');
      expect(text).not.toContain('PROBE_ONLY_41');
    }
    expect(viewer['renderDocumentPrintableHtml']()).toContain('2 of 357');
  });

  it('embeds chart PNGs driven by exactly the same live values as the Word table', async () => {
    const service = new DocumentImportExportService();
    const images: Buffer[] = [];
    for (const values of [[], [42, 21], [10, 90]]) {
      const bytes = await service.ConvertMarkdownToDocxBytes(SerializeDocumentBlock(live), 'Sales', {
        LiveBlockResults: new Map([[live.BlockID, execution(live, values)]]),
      });
      const entries = ExtractSafeZipArchive(bytes);
      const xml = new TextDecoder().decode(entries.get('word/document.xml'));
      for (const value of values) expect(xml).toContain(`>${value}</w:t>`);
      const path = [...entries.keys()].find(name => name.endsWith('.png'))!;
      const png = Buffer.from(entries.get(path)!);
      expect(png.length).toBeGreaterThan(0);
      for (const earlier of images) expect(earlier.equals(png)).toBe(false);
      images.push(png);
    }
  });
});

describe('Configure document blocks', () => {
  const blocks: DocumentBlockSpec[] = [
    { BlockID: 'wb', Kind: 'Artifact', Mode: 'Live', EmbedMode: 'Inline', ArtifactType: 'Excel Spreadsheet',
      ArtifactID: 'book', VersionID: 'old-version', SheetID: 'FY26', SheetChartID: 'net', HeightPx: 320 },
    frozen, live,
    { BlockID: 'part', Kind: 'DashboardPart', Mode: 'Live', DashboardID: 'dash', DashboardPartID: 'tile' },
  ];
  it.each(blocks)('preserves the complete $Kind descriptor on unchanged confirm', async block => {
    const { viewer } = viewerFor(block);
    viewer.OpenConfigureBlockModal(block);
    expect(viewer.EditingBlockID).toBe(block.BlockID);
    expect(viewer.PendingBlockIsWhiteboard).toBe(false);
    await viewer.ConfirmBlockInsertModal();
    expect(viewer.EditingBlockID).toBeNull();
    expect(ParseDocumentBlocks(viewer.MarkdownContent)[0].BlockSpec).toStrictEqual(block);
    if (block.Kind === 'DashboardPart') {
      expect(viewer.GetEmbedSpecForBlock(block)).toMatchObject({
        SourceKind: 'dashboard_part', TargetId: 'dash', DashboardID: 'dash', DashboardPartID: 'tile',
      });
    }
  });

  it('keeps query bindings when retitling and drops all previous query information when changing the source', async () => {
    const block = { ...live, QueryName: 'Sales', CategoryPath: 'Previous category' };
    const { viewer } = viewerFor(block);
    viewer.OpenConfigureBlockModal(block);
    viewer.NewBlockLabel = 'Sales overview';
    await viewer.ConfirmBlockInsertModal();
    const titled = ParseDocumentBlocks(viewer.MarkdownContent)[0].BlockSpec!;
    expect(titled).toEqual({ ...block, Title: 'Sales overview' });
    viewer.OpenConfigureBlockModal(titled);
    viewer.NewBlockQueryName = 'Margin';
    await viewer.ConfirmBlockInsertModal();
    const changed = ParseDocumentBlocks(viewer.MarkdownContent)[0].BlockSpec!;
    expect(changed.QueryName).toBe('Margin');
    expect(changed.QueryID).toBeUndefined();
    expect(changed.Parameters).toBeUndefined();
    expect(changed.CategoryPath).toBeUndefined();
  });

  it('binds an explicit picker choice to its selected ID even when two queries share a name', async () => {
    const block = { ...live, QueryName: 'Sales', CategoryPath: 'Old' };
    const { viewer } = viewerFor(block);
    viewer.OpenConfigureBlockModal(block);
    viewer.SelectQueryOption({ ID: 'query-two', Name: 'Sales', Category: 'New', Description: '' });
    await viewer.ConfirmBlockInsertModal();
    const changed = ParseDocumentBlocks(viewer.MarkdownContent)[0].BlockSpec!;
    expect(changed.QueryID).toBe('query-two');
    expect(changed.Parameters).toBeUndefined();
    expect(changed.CategoryPath).toBeUndefined();
  });

  it('retains a frozen snapshot when retitled and removes it when the source changes', async () => {
    const { viewer } = viewerFor(frozen);
    viewer.OpenConfigureBlockModal(frozen);
    viewer.NewBlockLabel = 'Retitled';
    await viewer.ConfirmBlockInsertModal();
    const edit = ParseDocumentBlocks(viewer.MarkdownContent)[0].BlockSpec!;
    expect(edit).toEqual({ ...frozen, Title: 'Retitled' });
    viewer.OpenConfigureBlockModal(edit);
    viewer.NewBlockExtraFilter = 'Active=1';
    await viewer.ConfirmBlockInsertModal();
    const changed = ParseDocumentBlocks(viewer.MarkdownContent)[0].BlockSpec!;
    expect(changed.Mode).toBe('Live');
    expect(changed.FrozenSnapshot).toBeUndefined();
  });
});

describe('Viewer-bound document exports', () => {
  it('redacts unsigned and malformed blocks for both clipboard and print, including a truncated final directive', () => {
    const { viewer } = viewerFor(frozen);
    const writeText = vi.fn(async (_text: string) => {});
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    viewer.MarkdownContent += '\n\n:::mj-block\n{BAD_JSON PROBE_INVALID}\n:::\n\n:::mj-block\nPROBE_UNTERMINATED';
    viewer.OnCopy();
    for (const output of [writeText.mock.calls[0][0], viewer['renderDocumentPrintableHtml']()]) {
      expect(output).not.toContain('PROBE_');
      expect(output).toMatch(/unverified/i);
      expect(output).toMatch(/malformed/i);
    }
  });

  it('requires an actual current version before saving a new pin and refuses stale selection IDs', async () => {
    const block: DocumentBlockSpec = { Kind: 'Artifact', Mode: 'Live', BlockID: 'embed', ArtifactID: 'book',
      ArtifactType: 'Excel Spreadsheet', EmbedMode: 'Inline' };
    const { viewer } = viewerFor(block);
    viewer.OpenConfigureBlockModal(block);
    viewer.NewBlockPinToCurrentVersion = true;
    expect(viewer.CanConfirmBlockInsert).toBe(false);
    await viewer.ConfirmBlockInsertModal();
    expect(viewer.EditingBlockID).toBe(block.BlockID);
    expect(viewer.MarkdownContent).toBe(SerializeDocumentBlock(block));
    viewer.NewBlockPinToCurrentVersion = false;
    viewer.SetSheetEmbedMode('range');
    viewer.NewBlockSheetRange = 'A1:B3';
    expect(viewer.CanConfirmBlockInsert).toBe(false);
  });

  it('does not apply host preverification to an unrelated revision with a reused ID', () => {
    const { viewer } = viewerFor(frozen);
    viewer['initialLoadedMarkdown'] = viewer.MarkdownContent;
    viewer.PreVerifiedFrozenSnapshots = { [frozen.BlockID]: { Verified: true } };
    expect(viewer.IsSnapshotVerified(frozen)).toBe(true);
    const history = { ...frozen, FrozenSnapshot: { ...frozen.FrozenSnapshot!, Rows: [{ Label: 'old secret' }] } };
    expect(viewer.IsSnapshotVerified(history)).toBe(false);
    expect(viewer.IsSnapshotVerified({ ...frozen, EntityName: 'Other' })).toBe(false);
  });

  it('drops out-of-order live requests after a remote descriptor change and isolates viewer and provider caches', async () => {
    const { viewer } = viewerFor(live);
    viewer.Provider = providerForViewer();
    let resolveOld!: (value: DocumentBlockExecutionResult) => void;
    const old = new Promise<DocumentBlockExecutionResult>(resolve => { resolveOld = resolve; });
    const next = { ...live, Parameters: { Year: 2027 } };
    const run = vi.spyOn(DocumentLiveBlockEngine.Instance, 'ExecuteBlock').mockReturnValueOnce(old)
      .mockResolvedValue(execution(next, [2027]));
    const pending = viewer.RefreshLiveBlock(live);
    viewer.OnMarkdownChanged(SerializeDocumentBlock(next), true);
    expect(run).toHaveBeenCalledTimes(2);
    resolveOld(execution(live, [2026]));
    await pending;
    const captured = () => viewer['documentExportData']().LiveBlockResults?.get(live.BlockID);
    expect(captured()?.Rows[0].Amount).toBe(2027);
    expect(viewer.GetBlockExecutionResult(live).Rows).toEqual([]);
    viewer.Provider = providerForViewer();
    expect(captured()).toBeUndefined();
    await viewer.RefreshLiveBlock(next);
    expect(captured()?.Rows[0].Amount).toBe(2027);
    viewer.Provider.CurrentUser.ID = 'other';
    expect(captured()).toBeUndefined();
  });

  it('handles same-ID requests, duplicate IDs and deletion without publishing stale rows', async () => {
    const { viewer } = viewerFor(live);
    viewer.Provider = providerForViewer();
    let finish!: (result: DocumentBlockExecutionResult) => void;
    const old = new Promise<DocumentBlockExecutionResult>(resolve => { finish = resolve; });
    vi.spyOn(DocumentLiveBlockEngine.Instance, 'ExecuteBlock').mockReturnValueOnce(old).mockResolvedValue(execution(live, [2]));
    const pending = viewer.RefreshLiveBlock(live);
    await viewer.RefreshLiveBlock(live);
    finish(execution(live, [1]));
    await pending;
    expect(viewer.GetBlockExecutionResult(live).Rows[0].Amount).toBe(2);
    viewer.OnMarkdownChanged(viewer.MarkdownContent + '\n' + SerializeDocumentBlock({ ...live, Kind: 'EntityView', EntityName: 'Orders' }), true);
    expect(viewer['documentExportData']().LiveBlockResults?.size).toBe(0);
    expect(RunDocumentExportPreflight(viewer.MarkdownContent, { Strict: true }).Issues).toContainEqual(
      expect.objectContaining({ Code: 'duplicate_block_id', Severity: 'error' }));
    viewer.OnMarkdownChanged('deleted', true);
    expect(viewer.GetBlockExecutionResult(live).Rows).toEqual([]);
  });

  it.each(['chart', 'range', 'workbook', 'whiteboard'])('strictly exports an authorized inline %s from the loaded version', async kind => {
    const engine = SpreadsheetEngine.Instance;
    const book = engine.CreateEmptyWorkbook('Results');
    const sheet = book.Worksheets[0];
    engine.SetCell(book, sheet.SheetID, 'A1', { Value: 'Label' });
    engine.SetCell(book, sheet.SheetID, 'B1', { Value: 'Revenue' });
    engine.SetCell(book, sheet.SheetID, 'A2', { Value: 'North' });
    engine.SetCell(book, sheet.SheetID, 'B2', { Value: 927 });
    sheet.Charts.push({ SheetID: sheet.SheetID, PositionCell: 'E1', ChartID: 'chart', SourceRange: 'A1:B2', ChartType: 'pie', Title: 'Sales' });
    const block: DocumentBlockSpec = {
      Kind: 'Artifact', BlockID: 'embed', ArtifactID: 'work', EmbedMode: 'Inline', Mode: 'Live',
      ArtifactType: kind === 'whiteboard' ? 'Whiteboard' : 'Excel Spreadsheet',
      SheetID: sheet.SheetID, SheetRange: kind === 'range' ? 'A1:B2' : undefined, SheetChartID: kind === 'chart' ? 'chart' : undefined,
    };
    const { viewer, service } = viewerFor(block);
    viewer.Provider = providerForViewer();
    const content = kind === 'whiteboard' ? '{"Items":[{"Kind":"shape","X":1,"Y":2}]}' : engine.SerializeWorkbook(book);
    viewer['cacheEmbeddedVersionEntity']('work', { ID: 'version', ArtifactID: 'work', Content: content } as MJArtifactVersionEntity);
    viewer.ExportStrictPreflight = true;
    viewer.RefreshExportPreflight();
    expect(viewer.ExportPreflightReport).toMatchObject({ Passed: true, ErrorCount: 0 });
    const opts = { ...viewer['documentExportData'](), Strict: true };
    if (kind === 'chart') expect(opts.LiveBlockResults?.get('embed')?.ArtifactChartType).toBe('pie');
    const bytes = await service.ConvertMarkdownToDocxBytes(viewer.MarkdownContent, 'Sales', opts);
    const entries = ExtractSafeZipArchive(bytes);
    if (kind !== 'whiteboard') expect(new TextDecoder().decode(entries.get('word/document.xml'))).toContain('927');
    if (kind === 'chart' || kind === 'whiteboard') expect([...entries.keys()].some(name => name.endsWith('.png'))).toBe(true);
  });

  it('never fetches live versions for frozen or link-only exports', () => {
    const block: DocumentBlockSpec = { ...frozen, Kind: 'Artifact', EmbedMode: 'Inline', ArtifactID: 'work' };
    const { viewer } = viewerFor(block);
    const lookup = vi.spyOn(viewer, 'GetEmbeddedArtifactVersion');
    viewer.ExportStrictPreflight = true;
    viewer.RefreshExportPreflight();
    expect(viewer.ExportPreflightReport?.StrictFailed).toBe(true);
    viewer.MarkdownContent = SerializeDocumentBlock({ ...block, Mode: 'Live', EmbedMode: 'Link', FrozenSnapshot: undefined });
    viewer.RefreshExportPreflight();
    expect(viewer.ExportPreflightReport?.Passed).toBe(true);
    expect(lookup).not.toHaveBeenCalled();
  });

  it('skips unchanged Configure confirmations, rebases title changes and refuses concurrent source edits', async () => {
    const { viewer } = viewerFor(live);
    const remote = { ...live, Parameters: { Year: 2027 } };
    viewer.OpenConfigureBlockModal(live);
    viewer.OnMarkdownChanged(SerializeDocumentBlock(remote), true);
    const changed = vi.spyOn(viewer, 'OnMarkdownChanged');
    await viewer.ConfirmBlockInsertModal();
    expect(changed).not.toHaveBeenCalled();
    expect(viewer.MarkdownContent).toEqual(SerializeDocumentBlock(remote));
    viewer.OpenConfigureBlockModal(live);
    viewer.NewBlockLabel = 'Summary';
    await viewer.ConfirmBlockInsertModal();
    expect(ParseDocumentBlocks(viewer.MarkdownContent)[0].BlockSpec).toEqual({ ...remote, Title: 'Summary' });
    viewer.OpenConfigureBlockModal(remote);
    viewer.NewBlockQueryName = 'Other source';
    const concurrent = SerializeDocumentBlock({ ...remote, QueryName: 'Concurrent source' });
    viewer.OnMarkdownChanged(concurrent, true);
    await viewer.ConfirmBlockInsertModal();
    expect(viewer.MarkdownContent).toEqual(concurrent);
    expect(viewer.StatusBannerMessage).toMatch(/changed while Configure/);
  });
});
