/**
 * @vitest-environment jsdom
 */
import '@angular/compiler';
import * as Y from 'yjs';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Injector, runInInjectionContext, ChangeDetectorRef } from '@angular/core';
import {
  UserInfo,
  type EntityInfo,
  type EntityUserPermissionInfo,
  type IMetadataProvider,
  type IRunViewProvider,
} from '@memberjunction/core';
import { MJGlobal } from '@memberjunction/global';
import {
  BuildLiveTableIdentityBinding,
  ComputeFrozenSnapshotHash,
  DocumentLiveBlockEngine,
  SpreadsheetEngine,
  type FrozenBlockSnapshot,
  type MJArtifactVersionEntity,
  type SpreadsheetEmbeddedArtifactSpec,
  type SpreadsheetLiveTableSpec,
  type SpreadsheetCalculatedColumnSpec,
} from '@memberjunction/core-entities';
import { BaseArtifactViewerPluginComponent } from '../lib/components/base-artifact-viewer.component';
import { SpreadsheetArtifactViewerComponent } from '../lib/components/plugins/spreadsheet-artifact-viewer.component';
import { DocumentCollaborationService } from '../lib/services/document-collaboration.service';
import { ArtifactFileService } from '../lib/services/artifact-file.service';

describe('Wave 3 Sheets: SpreadsheetArtifactViewerComponent & Collaborative Workbook Operations', () => {
  let collabService: DocumentCollaborationService;

  beforeEach(() => {
    collabService = new DocumentCollaborationService();
  });

  interface SavedRecordStub {
    ID: string;
    Role?: string;
    ArtifactID?: string;
    ArtifactVersionID?: string;
    VersionNumber?: number;
    Name?: string;
    Content?: string;
    NewRecord: () => void;
    Load: () => Promise<boolean>;
    Save: () => Promise<boolean>;
  }

  function stubEntity<T extends object>(fields: Partial<T>): T {
    return Object.assign(Object.create(null) as T, fields);
  }

  const SHEET_ARTIFACT_ID = '11111111-1111-4111-8111-111111111111';
  const SHEET_VERSION_ID = '22222222-2222-4222-8222-222222222222';
  const SHEET_ENV_ID = '33333333-3333-4333-8333-333333333333';
  const WB_TYPE_ID = '44444444-4444-4444-8444-444444444444';
  const EXISTING_VER_3_ID = '55555555-5555-4555-8555-555555555555';

  function createMockSheetsProvider(ownerId = '11111111-2222-4333-8444-555555555555') {
    const savedConversations: SavedRecordStub[] = [];
    const savedDetails: SavedRecordStub[] = [];
    const savedArtifacts: SavedRecordStub[] = [];
    const savedVersions: SavedRecordStub[] = [];
    let seq = 0;

    const user = {
      ID: ownerId,
      Name: 'Dana Analyst',
      Email: 'dana@memberjunction.org',
      IsActive: true,
    };

    const provider = stubEntity<IMetadataProvider & IRunViewProvider>({
      CurrentUser: stubEntity<IMetadataProvider['CurrentUser']>(user),
      Entities: [
        stubEntity<IMetadataProvider['Entities'][number]>({
          ID: '66666666-6666-4666-8666-666666666666',
          Name: 'MJ: Artifacts',
          DisplayNameOrName: 'MJ: Artifacts',
          FieldLevelSecurityApplies: false,
          EffectiveReadFieldSecurityApplies: false,
          GetUserPermisions: () => stubEntity<EntityUserPermissionInfo>({ CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false }),
          Fields: [],
        }),
      ],
      EntityByName: (name: string) =>
        name === 'MJ: Artifacts'
          ? stubEntity<EntityInfo>({
              ID: '66666666-6666-4666-8666-666666666666',
              Name: 'MJ: Artifacts',
            })
          : undefined,
      RunView: async <T>(params: { EntityName: string }) => {
        if (params.EntityName === 'MJ: Artifacts') {
          return {
            Success: true,
            Results: [Object.assign(Object.create(null), { ID: SHEET_ARTIFACT_ID, UserID: ownerId, EnvironmentID: SHEET_ENV_ID })] as T[],
            TotalRowCount: 1,
            RowCount: 1,
            UserViewRunID: '',
            ExecutionTime: 1,
            ErrorMessage: '',
          };
        }
        if (params.EntityName === 'MJ: Artifact Types') {
          return {
            Success: true,
            Results: [Object.assign(Object.create(null), { ID: WB_TYPE_ID, Name: 'Whiteboard' })] as T[],
            TotalRowCount: 1,
            RowCount: 1,
            UserViewRunID: '',
            ExecutionTime: 1,
            ErrorMessage: '',
          };
        }
        if (params.EntityName === 'MJ: Artifact Versions') {
          return {
            Success: true,
            Results: [Object.assign(Object.create(null), { ID: EXISTING_VER_3_ID, VersionNumber: 3 })] as T[],
            TotalRowCount: 1,
            RowCount: 1,
            UserViewRunID: '',
            ExecutionTime: 1,
            ErrorMessage: '',
          };
        }
        return {
          Success: true,
          Results: [] as T[],
          TotalRowCount: 0,
          RowCount: 0,
          UserViewRunID: '',
          ExecutionTime: 1,
          ErrorMessage: '',
        };
      },
      GetEntityObject: async (entityName: string) => {
        const rec: SavedRecordStub = {
          ID: `77777777-0000-4000-8000-${String(++seq).padStart(12, '0')}`,
          NewRecord: () => undefined,
          Load: async () => true,
          Save: async () => {
            if (entityName === 'MJ: Conversations') savedConversations.push({ ...rec });
            if (entityName === 'MJ: Conversation Details') savedDetails.push({ ...rec });
            if (entityName === 'MJ: Artifacts') savedArtifacts.push({ ...rec });
            if (entityName === 'MJ: Artifact Versions') savedVersions.push({ ...rec });
            return true;
          },
        };
        return rec;
      },
    });

    return { provider, savedConversations, savedDetails, savedArtifacts, savedVersions };
  }

  describe('Viewer-scoped table operations', () => {
    const engine = SpreadsheetEngine.Instance;
    const marker = 'ICF-Restricted-Margin-99';
    const originalHost = engine.GetHostAdapter();
    let component: SpreadsheetArtifactViewerComponent;
    let table: SpreadsheetLiveTableSpec;

    beforeEach(() => {
      const injector = Injector.create({
        providers: [
          { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn(), detectChanges: vi.fn() } },
          { provide: DocumentCollaborationService, useValue: collabService },
          { provide: ArtifactFileService, useValue: null },
        ],
      });
      component = runInInjectionContext(injector, () => new SpreadsheetArtifactViewerComponent());
      const { provider } = createMockSheetsProvider();
      component.Provider = provider;
      component.readonly = false;
      table = { TableID: 'table', SourceType: 'SavedQuery', QueryName: 'Sales', Title: 'Sales',
        Mode: 'Live', AnchorCell: 'A1' };
      component.ActiveSheet.LiveTables = [table];
      component['setupCollaborationSession'](engine.SerializeWorkbook(component.Workbook), provider, provider.CurrentUser, 0);
    });

    afterEach(() => {
      component.ngOnDestroy();
      collabService.ngOnDestroy();
      engine.SetHostAdapter(originalHost);
      vi.restoreAllMocks();
    });

    function liveResult(value: string) {
      return { BlockID: 'table', Kind: table.SourceType, Mode: table.Mode, Success: true,
        Columns: [{ Name: 'Margin', DisplayName: 'Margin' }], Rows: [{ Margin: value }], TotalRowCount: 1 };
    }

    it('refreshes once without sending frames, sanitizes edits, then purges the table on delete', async () => {
      const session = component.CollaborationSession!;
      const doc = session.Doc;
      const frames: string[] = [];
      doc.on('update', (bytes: Uint8Array) => frames.push(new TextDecoder().decode(bytes)));
      let calls = 0;
      engine.SetHostAdapter({ ExecuteDocumentBlock: async () => {
        if (++calls === 1) void component.RefreshAllLiveData();
        return liveResult(marker);
      } });
      const before = component['snapshotWorkbookCells']();
      await Promise.all([component.RefreshAllLiveData(), component.RefreshAllLiveData()]);
      await Promise.resolve();
      expect(calls).toBe(1);
      expect(frames).toHaveLength(0);
      expect(component.ActiveSheet.Cells.A2.RawValue).toBe(marker);
      expect(Object.keys(engine.CloneWorkbookWithoutViewerScopedData(component.Workbook).Worksheets[0].Cells)).toHaveLength(0);
      engine.SetCell(component.Workbook, component.ActiveSheet.SheetID, 'D4', { Value: 'keep' });
      component['syncWorkbookCellDiffsToSession'](before);
      session.SetContent(JSON.stringify(component.Workbook));
      expect(JSON.stringify(doc.getMap('sheetCellsByCoord').toJSON())).not.toContain(marker);
      expect(doc.getText('content').toString()).not.toContain(marker);
      expect(new TextDecoder().decode(Y.encodeStateAsUpdate(doc))).not.toContain(marker);
      expect(frames.join('')).not.toContain(marker);
      await component.RefreshAllLiveData();
      component['deleteLiveTable']('table');
      expect(component.ActiveSheet.LiveTables).toHaveLength(0);
      expect(Object.keys(component.ActiveSheet.Cells)).toEqual(['D4']);
      expect(engine.SerializeWorkbook(component.Workbook)).not.toContain(marker);
      expect(session.GetContent()).not.toContain(marker);
      expect(session.GetContent()).toContain('keep');
    });

    it('preserves all calculated columns when only the title changes', async () => {
      const columns: SpreadsheetCalculatedColumnSpec[] = [
        { Header: 'Double', FormulaTemplate: '=A{ROW}*2', FormatType: 'number' },
        { Header: 'Triple', FormulaTemplate: '=A{ROW}*3', FormatType: 'number' },
      ];
      table.CalculatedColumns = columns.map(col => ({ ...col }));
      engine.SetHostAdapter({ ExecuteDocumentBlock: async () => liveResult('3') });
      component['openLiveTableConfiguration']('table');
      component.NewLiveTableTitle = 'Revenue';
      await component.ConfirmAddLiveTable();
      expect(component.ActiveSheet.LiveTables[0]).toMatchObject({ Title: 'Revenue', CalculatedColumns: columns });
    });

    it.each(['query', 'source type', 'anchor', 'title'])('keeps query identity only for unrelated edits when changing %s', async edit => {
      table.QueryID = 'old-id';
      table.QueryParameters = { Year: 2026 };
      const execute = vi.fn(async () => liveResult('42'));
      engine.SetHostAdapter({ ExecuteDocumentBlock: execute });
      component['openLiveTableConfiguration']('table');
      if (edit === 'query') component.NewLiveTableQueryName = 'Margin';
      if (edit === 'source type') component.NewLiveTableSourceType = 'EntityView';
      if (edit === 'anchor') component.NewLiveTableAnchorCell = 'D1';
      if (edit === 'title') component.NewLiveTableTitle = 'Revenue';
      await component.ConfirmAddLiveTable();
      const changed = edit === 'query' || edit === 'source type';
      const saved = component.ActiveSheet.LiveTables[0];
      expect(saved.QueryID).toBe(changed ? undefined : 'old-id');
      expect(saved.QueryParameters).toEqual(changed ? undefined : { Year: 2026 });
      if (edit === 'title') expect(execute).not.toHaveBeenCalled();
      else expect(execute).toHaveBeenCalledWith(expect.objectContaining({
        QueryName: edit === 'query' ? 'Margin' : edit === 'anchor' ? 'Sales' : undefined,
        QueryID: saved.QueryID, Parameters: saved.QueryParameters,
      }), expect.anything(), expect.anything());
    });

    it('accepts the outstanding result after a title-only edit', async () => {
      const execute = vi.fn(async () => liveResult('42'));
      engine.SetHostAdapter({ ExecuteDocumentBlock: execute });
      const pending = component.RefreshAllLiveData();
      component['openLiveTableConfiguration']('table');
      component.NewLiveTableTitle = 'Revenue';
      await Promise.all([pending, component.ConfirmAddLiveTable()]);
      expect(execute).toHaveBeenCalledTimes(1);
      expect(component.ActiveSheet.LiveTables[0].Title).toBe('Revenue');
      expect(component.ActiveSheet.Cells.A2?.RawValue).toBe('42');
    });

    it('refreshes the other tables when a move supersedes the first result during Refresh All', async () => {
      const sheet = component.ActiveSheet;
      sheet.LiveTables.push({ ...table, TableID: 'other', AnchorCell: 'F1' });
      const requests: string[] = [];
      engine.SetHostAdapter({ ExecuteDocumentBlock: async spec => {
        requests.push(spec.BlockID);
        return { ...liveResult(spec.BlockID), BlockID: spec.BlockID };
      } });
      const pending = component.RefreshAllLiveData();
      component['openLiveTableConfiguration']('table');
      component.NewLiveTableAnchorCell = 'D1';
      await Promise.all([pending, component.ConfirmAddLiveTable()]);
      expect(sheet.Cells.A2).toBeUndefined();
      expect(sheet.Cells.D2?.RawValue).toBe('table');
      expect(sheet.Cells.F2?.RawValue).toBe('other');
      expect(requests.sort()).toEqual(['other', 'table', 'table']);
    });

    it('keeps the editor open when a narrower source excludes the selected chart series', () => {
      const sheet = component.ActiveSheet;
      engine.SetCell(component.Workbook, sheet.SheetID, 'B2', { Value: 12 });
      engine.SetCell(component.Workbook, sheet.SheetID, 'C2', { Value: 22 });
      sheet.Charts.push({ ChartID: 'net', Title: 'Net', ChartType: 'bar', SheetID: sheet.SheetID,
        SourceRange: 'A1:C2', PositionCell: 'E2', IncludedSeriesIndices: [2] });
      component.OpenChartEditorModal(sheet.Charts[0]);
      component.EditingChartDraft!.SourceRange = 'A1:B2';
      component.ConfirmSaveChartEditor();
      expect(component.EditingChartDraft).not.toBeNull();
      expect(component.StatusBannerMessage).toMatch(/IncludedSeriesIndices|selected series/i);
      expect(sheet.Charts[0].SourceRange).toBe('A1:C2');
      component.EditingChartDraft!.IncludedSeriesIndices = [1];
      component.EditingChartDraft!.SourceRange = 'A4:B5';
      component.ConfirmSaveChartEditor();
      expect(component.StatusBannerMessage).toMatch(/numeric data/);
      expect(sheet.Charts[0].SourceRange).toBe('A1:C2');
      component.EditingChartDraft!.SourceRange = 'A1:B2';
      component.ConfirmSaveChartEditor();
      expect(component.EditingChartDraft).toBeNull();
      expect(sheet.Charts[0].SourceRange).toBe('A1:B2');
    });

    it('queues an anchor edit while the old request is running and commits only after the new result', async () => {
      let release!: () => void;
      const pause = new Promise<void>(resolve => { release = resolve; });
      let started!: () => void;
      const began = new Promise<void>(resolve => { started = resolve; });
      let calls = 0;
      engine.SetHostAdapter({ ExecuteDocumentBlock: async () => {
        if (++calls === 1) {
          started();
          await pause;
          return liveResult('old');
        }
        return liveResult('current');
      } });
      const pending = component.RefreshAllLiveData();
      await began;
      component['openLiveTableConfiguration']('table');
      component.NewLiveTableAnchorCell = 'C1';
      const edit = component.ConfirmAddLiveTable();
      expect(component.ActiveSheet.LiveTables[0].AnchorCell).toBe('A1');
      release();
      await Promise.all([pending, edit]);
      expect(calls).toBe(2);
      expect(component.ActiveSheet.Cells.C2.RawValue).toBe('current');
      expect(component.ActiveSheet.Cells.A2).toBeUndefined();
    });

    it('keeps a failed move out of collaboration and leaves both static cells untouched', async () => {
      engine.SetHostAdapter({ ExecuteDocumentBlock: async () => liveResult(marker) });
      await component.RefreshAllLiveData();
      const sheet = component.ActiveSheet;
      engine.SetCell(component.Workbook, sheet.SheetID, 'D1', { Value: 'keep' });
      engine.SetCell(component.Workbook, sheet.SheetID, 'D2', { Formula: '=1+2' });
      component['openLiveTableConfiguration']('table');
      component.NewLiveTableAnchorCell = 'D1';
      const update = vi.spyOn(component.CollaborationSession!, 'UpdateWorkbookMetadata');
      await component.ConfirmAddLiveTable();
      expect(update).not.toHaveBeenCalled();
      expect(sheet.LiveTables[0].AnchorCell).toBe('A1');
      expect(sheet.Cells.A2.RawValue).toBe(marker);
      component['deleteLiveTable']('table');
      expect(sheet.Cells.D1.RawValue).toBe('keep');
      expect(sheet.Cells.D2.ComputedValue).toBe(3);
    });

    it('retains calculated-column style overrides by identity when the percent column is deleted', async () => {
      table.CalculatedColumns = [
        { Header: 'Rate', FormulaTemplate: '=A{ROW}/100', FormatType: 'percent' },
        { Header: 'Count', FormulaTemplate: '=A{ROW}+3', FormatType: 'integer' },
      ];
      engine.SetHostAdapter({ ExecuteDocumentBlock: async () => ({ ...liveResult('9'), Rows: [{ Margin: 9 }] }) });
      await component.RefreshAllLiveData();
      engine.SetCell(component.Workbook, component.ActiveSheet.SheetID, 'C2', { Style: { Italic: true } });
      component['openLiveTableConfiguration']('table');
      component.NewLiveTableCalcHeader = component.NewLiveTableCalcFormula = '';
      await component.ConfirmAddLiveTable();
      expect(component.ActiveSheet.Cells.B2).toMatchObject({
        ComputedValue: 12, DisplayValue: '12', Style: { FormatType: 'integer', Italic: true },
      });
      expect(component.ActiveSheet.Cells.C2).toBeUndefined();
    });

    it('caches the pending AI count for a revision and refuses to sync a stale evaluator', async () => {
      const wb = component.Workbook;
      const sheet = component.ActiveSheet;
      component.artifactVersion = stubEntity<MJArtifactVersionEntity>({ ArtifactID: SHEET_ARTIFACT_ID });
      vi.spyOn(component, 'CanEdit', 'get').mockReturnValue(true);
      engine.SetCell(wb, sheet.SheetID, 'D1', { Formula: '=MJ.AI("summary",A2)' });
      const count = vi.spyOn(engine, 'CountPendingAiFormulaCells');
      const hash = vi.spyOn(engine, 'ComputeRevisionHash');
      expect(component.PendingAiFormulaCount).toBe(1);
      expect(component.PendingAiFormulaCount).toBe(1);
      expect(count).toHaveBeenCalledTimes(1);
      expect(hash).not.toHaveBeenCalled();
      engine.SetCell(wb, sheet.SheetID, 'A2', { Value: 'edited' });
      expect(component.PendingAiFormulaCount).toBe(1);
      expect(count).toHaveBeenCalledTimes(2);
      const sync = vi.spyOn(component.CollaborationSession!, 'BatchUpdateSpreadsheetCells');
      engine.SetHostAdapter({ EvaluateAiFormulaBatch: async ({ Cells }) => {
        engine.RemoveLiveTable(wb, sheet.SheetID, table.TableID);
        return { Success: true, Results: Cells.map(cell => ({ ...cell, Value: marker })) };
      } });
      await component.RunAiFormulas();
      expect(sync).not.toHaveBeenCalled();
      expect(engine.SerializeWorkbook(wb)).not.toContain(marker);
    });

    const testSecret = 'wave-zero-snapshot-signing-for-tests-only';
    const previousSecret = DocumentLiveBlockEngine.Instance.GetSigningSecret();
    afterEach(() => DocumentLiveBlockEngine.Instance.SetSigningSecret(previousSecret));

    function signSnapshot() {
      DocumentLiveBlockEngine.Instance.SetSigningSecret(testSecret);
      const snapshot = table.FrozenSnapshot!;
      snapshot.Binding = BuildLiveTableIdentityBinding(table);
      snapshot.SnapshotContentHash = ComputeFrozenSnapshotHash(snapshot, testSecret);
    }

    it.each(['name', 'type', 'partial', 'unverified'])('compares projected schemas and coverage for %s', async change => {
      table.Mode = 'Frozen';
      const frozen = { Name: change === 'name' ? 'Net' : 'Margin', DisplayName: 'Margin', Type: 'number' };
      const total = change === 'partial' ? 357 : 0;
      table.FrozenSnapshot = { FrozenAt: '2026-01-01T12:00:00.000Z', FrozenByUserID: 'user', FrozenByUserName: 'User',
        Columns: [frozen], Rows: [], TotalRowCount: total, SecurityWarningAcknowledged: true };
      if (change !== 'unverified') signSnapshot();
      engine.SetHostAdapter({ ExecuteDocumentBlock: async () => ({ ...liveResult(''), Mode: 'Live', Rows: [], TotalRowCount: total,
        Columns: [{ Name: 'Margin', DisplayName: 'Margin', Type: change === 'type' ? 'string' : 'number' }] }) });
      await component.CompareFrozenTablesWithLive();
      expect(component.FrozenDriftComparisonResults[0].Status).toBe(
        change === 'unverified' ? 'failed' : change === 'partial' ? 'partial' : 'drifted');
    });

    it.each(['failure', 'exception', 'denied', 'changed', 'equal'])('reports %s in drift comparison', async outcome => {
      table.Mode = 'Frozen';
      table.FrozenSnapshot = { FrozenAt: '2026-01-01T12:00:00.000Z', FrozenByUserID: 'user', FrozenByUserName: 'User',
        Columns: [{ Name: 'Margin', DisplayName: 'Margin' }], Rows: [{ Margin: 'old' }], TotalRowCount: 1, SecurityWarningAcknowledged: true };
      signSnapshot();
      engine.SetHostAdapter({ ExecuteDocumentBlock: async () => {
        if (outcome === 'exception') throw new Error('offline');
        return { ...liveResult(outcome === 'changed' ? 'new' : 'old'), Success: outcome !== 'failure',
          AccessDenied: outcome === 'denied', ErrorMessage: 'unavailable' };
      } });
      await component.CompareFrozenTablesWithLive();
      const result = component.FrozenDriftComparisonResults[0];
      if (outcome === 'changed' || outcome === 'equal') {
        expect(result).toMatchObject({ Status: outcome === 'changed' ? 'drifted' : 'verified',
          ContentDrifted: outcome === 'changed', RowDelta: 0 });
      } else {
        expect(result).toMatchObject({ Status: 'failed', LiveRowCount: null, RowDelta: null });
        expect(result.SummaryText).toContain('Drift verification failed');
        expect(result.SummaryText).not.toContain('No row drift');
      }
    });

    it('shows the engine batch limit, denied count and truncated context', async () => {
      const wb = component.Workbook;
      const id = component.ActiveSheet.SheetID;
      component.artifactVersion = stubEntity<MJArtifactVersionEntity>({ ArtifactID: SHEET_ARTIFACT_ID });
      vi.spyOn(component, 'CanEdit', 'get').mockReturnValue(true);
      for (let i = 1; i <= 51; i++) engine.SetCell(wb, id, 'B' + i, { Formula: '=MJ.AI("describe",A1:A501)' }, false);
      engine.SetCell(wb, id, 'C1', { Value: '#MJ_ACCESS_DENIED!' }, false);
      engine.SetCell(wb, id, 'C2', { Formula: '=MJ.AI("describe",C1)' });
      engine.SetHostAdapter({ EvaluateAiFormulaBatch: async ({ Cells }) => ({
        Success: true, Results: Cells.map(cell => ({ ...cell, Value: 'summary' })),
      }) });
      const evaluation = vi.spyOn(engine, 'EvaluateAiFormulas');
      await component.RunAiFormulas();
      expect(await evaluation.mock.results[0].value).toMatchObject({ EvaluatedCount: 50, SkippedOverCapCount: 1, AccessDeniedCount: 1 });
      expect(component.StatusBannerMessage).toContain('1 skipped');
      expect(component.StatusBannerMessage).toContain('1 denied');
      expect(component.StatusBannerMessage).toContain('truncated context');
    });
  });

  it('registers SpreadsheetArtifactViewerComponent under BaseArtifactViewerPluginComponent as SpreadsheetArtifactViewerPlugin', async () => {
    expect(SpreadsheetArtifactViewerComponent).toBeDefined();
    const reg = await MJGlobal.Instance.ClassFactory.GetRegistrationAsync(
      BaseArtifactViewerPluginComponent,
      'SpreadsheetArtifactViewerPlugin',
    );
    expect(reg?.SubClass).toBe(SpreadsheetArtifactViewerComponent);
  });

  it('fails closed (CanEdit=false, CanComment=false) when ArtifactID is set without resolved permissions (B3)', async () => {
    const injector = Injector.create({
      providers: [
        { provide: ChangeDetectorRef, useValue: { markForCheck: () => {}, detectChanges: () => {} } },
        { provide: DocumentCollaborationService, useValue: collabService },
        { provide: ArtifactFileService, useValue: null },
      ],
    });
    const component = runInInjectionContext(injector, () => new SpreadsheetArtifactViewerComponent());
    const wb = SpreadsheetEngine.Instance.CreateEmptyWorkbook('Protected Sheet');
    component.artifactVersion = stubEntity<MJArtifactVersionEntity>({
      ID: 'ver-protected-1',
      ArtifactID: 'art-protected-1',
      VersionNumber: 1,
      Name: 'Protected Sheet',
      Content: SpreadsheetEngine.Instance.SerializeWorkbook(wb),
    });
    component.readonly = false;

    await component.ngOnInit();
    expect(component.Permissions).toBeNull();
    expect(component.CanEdit).toBe(false);
    expect(component.CanComment).toBe(false);
    component.ngOnDestroy();
  });

  it('supports cell & formula authoring, formatting, row/column insertion, range charts, real User comments (A1), child Whiteboards (A6), MAX(VersionNumber) saves (B5), and .xlsx fallback (E6)', async () => {
    const injector = Injector.create({
      providers: [
        { provide: ChangeDetectorRef, useValue: { markForCheck: () => {}, detectChanges: () => {} } },
        { provide: DocumentCollaborationService, useValue: collabService },
        { provide: ArtifactFileService, useValue: null },
      ],
    });

    const { provider, savedConversations, savedDetails, savedArtifacts, savedVersions } =
      createMockSheetsProvider();
    const component = runInInjectionContext(
      injector,
      () => new SpreadsheetArtifactViewerComponent(),
    );
    component.Provider = provider;

    const wb = SpreadsheetEngine.Instance.CreateEmptyWorkbook('FY27 Revenue Model');
    const sheetId = wb.Worksheets[0].SheetID;
    SpreadsheetEngine.Instance.SetCell(wb, sheetId, 'A1', {
      Value: 'Segment',
      Style: { Bold: true },
    });
    SpreadsheetEngine.Instance.SetCell(wb, sheetId, 'B1', {
      Value: 'ARR',
      Style: { Bold: true },
    });
    SpreadsheetEngine.Instance.SetCell(wb, sheetId, 'A2', { Value: 'Enterprise' });
    SpreadsheetEngine.Instance.SetCell(wb, sheetId, 'B2', {
      Value: 250000,
      Style: { FormatType: 'currency' },
    });
    SpreadsheetEngine.Instance.SetCell(wb, sheetId, 'A3', { Value: 'Mid-Market' });
    SpreadsheetEngine.Instance.SetCell(wb, sheetId, 'B3', {
      Value: 150000,
      Style: { FormatType: 'currency' },
    });

    component.artifactVersion = stubEntity<MJArtifactVersionEntity>({
      ID: SHEET_VERSION_ID,
      ArtifactID: SHEET_ARTIFACT_ID,
      VersionNumber: 1,
      Name: 'FY27 Revenue Model',
      Content: SpreadsheetEngine.Instance.SerializeWorkbook(wb),
    });
    component.readonly = false;

    await component.ngOnInit();
    expect(component.CanEdit).toBe(true);
    expect(component.Workbook.Title).toBe('FY27 Revenue Model');
    expect(component.HasDisplayContent).toBe(true);
    expect(component.SupportsInlineEdit).toBe(true);
    expect(component.GetCurrentStateSnapshot()?.title).toContain('FY27 Revenue Model');

    // 1. Select B4 and write a SUM formula via formula bar
    component.SelectCell(4, 2);
    expect(component.ActiveCellAddress).toBe('B4');
    component.FormulaBarInput = '=SUM(B2:B3)';
    component.CommitFormulaBarInput();
    expect(component.ActiveSheet.Cells['B4']?.ComputedValue).toBe(400000);
    component.ApplyActiveCellFormat('currency');
    expect(component.ActiveSheet.Cells['B4']?.DisplayValue).toBe('$400,000.00');

    // 2. Insert a row at row 2 -> formula in B4 shifts to B5 (=SUM(B3:B4))
    component.SelectCell(2, 2);
    component.InsertRowAtActive();
    expect(component.ActiveSheet.Cells['B5']?.Formula).toBe('=SUM(B3:B4)');
    expect(component.ActiveSheet.Cells['B5']?.ComputedValue).toBe(400000);

    // 3. Add a Range Chart over A1:B5
    component.SelectedRange = 'A1:B5';
    component.AddRangeChartFromSelection();
    expect(component.ActiveSheet.Charts).toHaveLength(1);
    const dataset = component.GetChartDataset(component.ActiveSheet.Charts[0]);
    expect(dataset).not.toBeNull();

    // 4. Create an anchored SheetRange comment with @SheetsAgent mention -> saves ONLY User row, zero fake cell mutation (A1)
    component.SelectedRange = 'C5';
    component.SelectCell(5, 3);
    component.NewCommentText = '@SheetsAgent please review =ROUND(B5*1.12, 2)';
    await component.CreateAnchoredSheetRangeComment();
    expect(component.AnchoredThreads).toHaveLength(1);
    expect(component.AnchoredThreads[0].Messages).toHaveLength(1);
    expect(component.AnchoredThreads[0].Messages[0].Role).toBe('User');
    expect(component.ActiveSheet.Cells['C5']).toBeUndefined();
    expect(savedConversations).toHaveLength(1);
    expect(savedDetails).toHaveLength(1);
    expect(savedDetails[0].Role).toBe('User');

    // 5. Add an embedded Whiteboard -> creates real MJArtifactEntity + MJArtifactVersionEntity BEFORE pushing embedSpec (A6)
    await component.AddEmbeddedWhiteboardOnSheet();
    expect(savedArtifacts).toHaveLength(1);
    expect(component.ActiveSheet.EmbeddedArtifacts).toHaveLength(1);
    expect(component.ActiveSheet.EmbeddedArtifacts![0].ArtifactID).toBe(savedArtifacts[0].ID);
    expect(component.ActiveSheet.EmbeddedArtifacts![0].ArtifactVersionID).toBe(savedVersions[0].ID);

    // 6. Export .xlsx and .csv and verify round-trip (Accept #4)
    const xlsxBytes = component.ExportWorkbookAsXlsx();
    expect(xlsxBytes[0]).toBe(0x50);
    expect(xlsxBytes[1]).toBe(0x4b);
    const reimported = SpreadsheetEngine.Instance.ImportFromXlsxBytes(xlsxBytes);
    expect(reimported.Worksheets[0].Cells['B5']?.Formula).toBe('=SUM(B3:B4)');
    expect(reimported.Worksheets[0].Cells['B5']?.ComputedValue).toBe(400000);

    const csvText = component.ExportActiveSheetAsCsv();
    expect(csvText).toContain('Enterprise');
    expect(csvText).toContain('400000');

    // 7. SaveNewArtifactVersion queries MAX(VersionNumber)=3 -> saves v4 and resets IsSavingVersion (B5)
    await component.SaveNewArtifactVersion();
    expect(component.IsSavingVersion).toBe(false);
    expect(component.LastSavedVersionNumber).toBe(4);

    // 8. Binary .xlsx read-only fallback when ImportFromXlsxBytes throws on invalid third-party archive (E6)
    const invalidXlsxBytes = new Uint8Array([0x00, 0x01, 0x02, 0x03]);
    const badFile = new File([], 'third-party-complex.xlsx');
    Object.defineProperty(badFile, 'arrayBuffer', {
      value: async () => invalidXlsxBytes.buffer,
    });
    const fileInputEvent = new Event('change');
    Object.defineProperty(fileInputEvent, 'target', {
      value: { files: [badFile], value: 'third-party-complex.xlsx' },
    });
    await component.OnImportFileSelected(fileInputEvent);
    expect(component.FallbackXlsxBytes).toBe(invalidXlsxBytes.buffer);
    expect(component.StatusBannerMessage).toContain('Showing read-only Excel preview');
    expect(component.CanEdit).toBe(false);

    component.ngOnDestroy();
  });

  it('P1-13 & P0-1 (Sheets Viewer Browser Reopen & XLSX Export): honors server-verified frozen table without local HMAC secret, scrubs denied Salary from cells & EVERY .xlsx XML entry, and fails closed on mutation', async () => {
    const secret = 'p1-13-sheets-viewer-reopen-secret-at-least-32-bytes!!';
    const restrictedUser = new UserInfo(undefined, {
      ID: '55555555-5555-4555-8555-555555555555',
      Name: 'Restricted Sheets Viewer',
      Email: 'restricted-sheets@example.com',
    });
    const adminUser = new UserInfo(undefined, {
      ID: '66666666-6666-4666-8666-666666666666',
      Name: 'HR Admin',
      Email: 'hr-admin@example.com',
    });

    const empEntity = {
      ID: 'e0000000-0000-4000-8000-000000000071',
      Name: 'Employees',
      DisplayNameOrName: 'Employees',
      FieldLevelSecurityApplies: true,
      EffectiveReadFieldSecurityApplies: true,
      GetUserPermisions: (): EntityUserPermissionInfo => ({ CanRead: true }) as EntityUserPermissionInfo,
      GetDeniedReadFields: (u: UserInfo) =>
        u.ID === restrictedUser.ID ? new Set(['salary']) : new Set<string>(),
      GetEffectiveDeniedReadFields: (u: UserInfo) =>
        u.ID === restrictedUser.ID ? new Set(['salary']) : new Set<string>(),
    } as unknown as EntityInfo;

    const gqlExecute = vi.fn().mockImplementation(async (query: string) => {
      if (query.includes('VerifyFrozenBlockSnapshot')) {
        return { VerifyFrozenBlockSnapshot: { SnapshotVerified: true } };
      }
      if (query.includes('ResolveArtifactPermissions')) {
        return {
          ResolveArtifactPermissions: {
            CanRead: true,
            CanEdit: true,
            CanShare: false,
            CanManageLocks: false,
            EffectiveRole: 'Edit',
          },
        };
      }
      return {};
    });

    const mockProvider: IMetadataProvider & IRunViewProvider & { ExecuteGQL: typeof gqlExecute } = {
      CurrentUser: restrictedUser,
      Entities: [empEntity],
      EntityByName: (name: string) => (name.toLowerCase() === 'employees' ? empEntity : undefined),
      EntityByID: (id: string) => (id === empEntity.ID ? empEntity : undefined),
      ExecuteGQL: gqlExecute,
      RunView: async () => ({ Success: true, Results: [], TotalRowCount: 0 }),
      RunViews: async (paramsList: unknown[]) =>
        paramsList.map(() => ({ Success: true, Results: [], TotalRowCount: 0 })),
      GetEntityObject: async () => stubEntity<SavedRecordStub>({ ID: 'stub', NewRecord: () => {}, Load: async () => true, Save: async () => true }),
    } as unknown as IMetadataProvider & IRunViewProvider & { ExecuteGQL: typeof gqlExecute };

    // Build signed frozen workbook bound to SHEET_ARTIFACT_ID and serialize it
    const wbOrig = SpreadsheetEngine.Instance.CreateEmptyWorkbook('Frozen Employees Reopen', ['Roster']);
    const tableSpec: SpreadsheetLiveTableSpec = {
      TableID: 'tbl-emp-browser-reopen',
      Title: 'Employees Roster',
      SourceType: 'EntityView',
      EntityName: 'Employees',
      Mode: 'Frozen',
      AnchorCell: 'A1',
      IncludeHeaders: true,
    };
    const snapBase: FrozenBlockSnapshot = {
      FrozenAt: '2026-12-12T10:00:00.000Z',
      FrozenByUserID: adminUser.ID,
      FrozenByUserName: adminUser.Name,
      EntityName: 'Employees',
      Columns: [
        { Name: 'Name', DisplayName: 'Name', Type: 'string' },
        { Name: 'Salary', DisplayName: 'Salary', Type: 'number' },
      ],
      Rows: [{ Name: 'Alex', Salary: 821731 }],
      TotalRowCount: 1,
      SecurityWarningAcknowledged: true,
      Binding: BuildLiveTableIdentityBinding(tableSpec, SHEET_ARTIFACT_ID),
    };
    wbOrig.Worksheets[0].LiveTables.push({
      ...tableSpec,
      FrozenSnapshot: {
        ...snapBase,
        SnapshotContentHash: ComputeFrozenSnapshotHash(snapBase, secret),
      },
    });
    const serialized = SpreadsheetEngine.Instance.SerializeWorkbook(wbOrig);

    const prevEnvMain = process.env.MJ_FROZEN_BLOCK_HMAC_SECRET;
    const prevEnvAlt = process.env.MJ_FROZEN_SNAPSHOT_SECRET;
    const prevEngineSecret = DocumentLiveBlockEngine.Instance.GetSigningSecret();

    const injector = Injector.create({
      providers: [
        { provide: ChangeDetectorRef, useValue: { detectChanges: () => {}, markForCheck: () => {} } },
        { provide: DocumentCollaborationService, useValue: collabService },
        { provide: ArtifactFileService, useValue: new ArtifactFileService() },
      ],
    });
    const component = runInInjectionContext(injector, () => new SpreadsheetArtifactViewerComponent());

    try {
      // Browser environment: NO local HMAC secret
      DocumentLiveBlockEngine.Instance.SetSigningSecret(null);
      delete process.env.MJ_FROZEN_BLOCK_HMAC_SECRET;
      delete process.env.MJ_FROZEN_SNAPSHOT_SECRET;

      component.Provider = mockProvider;
      component.artifactVersion = stubEntity<MJArtifactVersionEntity>({
        ID: SHEET_VERSION_ID,
        ArtifactID: SHEET_ARTIFACT_ID,
        VersionNumber: 1,
        Name: 'Frozen Employees Reopen',
        Content: serialized,
      });

      await component.ngOnInit();

      // Local refresh succeeds after server verification -> renders Alex (NOT #MJ_ACCESS_DENIED!) while scrubbing Salary
      const renderedText = Object.values(component.ActiveSheet.Cells)
        .map((c) => String(c.DisplayValue ?? c.ComputedValue ?? ''))
        .join(' ');
      expect(renderedText).toContain('Alex');
      expect(renderedText).not.toContain('#MJ_ACCESS_DENIED!');
      expect(renderedText).not.toContain('Salary');
      expect(renderedText).not.toContain('821731');

      // Exported .xlsx must have ZERO Salary/821731 in EVERY XML entry (sheet1.xml, sheet2.xml _mj_sheets_meta, etc.)
      const xlsxBytes = component.ExportWorkbookAsXlsx();
      const entries = SpreadsheetEngine.Instance.ExtractZipArchive(xlsxBytes);
      const decoder = new TextDecoder();
      let combinedXml = '';
      for (const [entryName, data] of entries.entries()) {
        if (!entryName.toLowerCase().endsWith('.xml')) continue;
        const xml = decoder.decode(data);
        combinedXml += xml;
        expect(xml, `Denied field leaked in ${entryName}`).not.toContain('Salary');
        expect(xml, `Denied value leaked in ${entryName}`).not.toContain('821731');
      }
      expect(combinedXml).toContain('Alex');

      // Mutating the frozen payload mid-session must fail closed when server rejects the mutated snapshot
      gqlExecute.mockImplementation(async (query: string) => {
        if (query.includes('VerifyFrozenBlockSnapshot')) {
          return { VerifyFrozenBlockSnapshot: { SnapshotVerified: false } };
        }
        return {};
      });
      component.ActiveSheet.LiveTables[0].FrozenSnapshot!.Rows[0]['Name'] = 'Mutated';
      await component.RefreshAllLiveData(false);
      expect(component.ActiveSheet.Cells['A1']?.ComputedValue).toBe('#MJ_ACCESS_DENIED!');
    } finally {
      component.ngOnDestroy();
      DocumentLiveBlockEngine.Instance.SetSigningSecret(prevEngineSecret);
      if (prevEnvMain !== undefined) process.env.MJ_FROZEN_BLOCK_HMAC_SECRET = prevEnvMain;
      if (prevEnvAlt !== undefined) process.env.MJ_FROZEN_SNAPSHOT_SECRET = prevEnvAlt;
    }
  });

  it('P1-15 (Sheets Embed Live-Mode Switch): explicitly switching a frozen Sheets embed to DisplayMode="live" clears FrozenSnapshot and yields effective mode "live", while unchanged frozen embeds remain "snapshot"', () => {
    const injector = Injector.create({
      providers: [
        { provide: ChangeDetectorRef, useValue: { detectChanges: () => {}, markForCheck: () => {} } },
        { provide: DocumentCollaborationService, useValue: collabService },
        { provide: ArtifactFileService, useValue: new ArtifactFileService() },
      ],
    });
    const component = runInInjectionContext(injector, () => new SpreadsheetArtifactViewerComponent());

    try {
      const frozenSnap: FrozenBlockSnapshot = {
        FrozenAt: '2026-12-12T10:00:00.000Z',
        FrozenByUserID: 'u-1',
        FrozenByUserName: 'Alice',
        Columns: [{ Name: 'Name', DisplayName: 'Name', Type: 'string' }],
        Rows: [{ Name: 'Frozen Row' }],
        TotalRowCount: 1,
        SecurityWarningAcknowledged: true,
        SnapshotContentHash: 'hmac-sha256:placeholder',
      };

      const embWithLegacyMode: SpreadsheetEmbeddedArtifactSpec & { Mode?: 'Live' | 'Frozen' } = {
        EmbedID: 'emb-frozen-switch',
        ArtifactID: '77777777-7777-4777-8777-777777777777',
        ArtifactTypeName: 'User View',
        AnchorCell: 'E2',
        WidthPx: 480,
        HeightPx: 360,
        AllowInlineEdit: false,
        SourceKind: 'user_view',
        TargetID: '88888888-8888-4888-8888-888888888888',
        Title: 'Revenue View',
        DisplayMode: 'snapshot',
        Mode: 'Frozen',
        FrozenSnapshot: frozenSnap,
      };

      const unchangedFrozenEmb: SpreadsheetEmbeddedArtifactSpec = {
        EmbedID: 'emb-stays-frozen',
        ArtifactID: '99999999-9999-4999-8999-999999999999',
        ArtifactTypeName: 'User View',
        AnchorCell: 'E20',
        WidthPx: 480,
        HeightPx: 360,
        AllowInlineEdit: false,
        SourceKind: 'user_view',
        TargetID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        Title: 'Board Snapshot',
        DisplayMode: 'snapshot',
        FrozenSnapshot: frozenSnap,
      };

      component.ActiveSheet.EmbeddedArtifacts = [embWithLegacyMode, unchangedFrozenEmb];

      // Before switching: both frozen embeds resolve to effective DisplayMode 'snapshot'
      expect(component.GetEmbedSpecForSheetEmbed(embWithLegacyMode).DisplayMode).toBe('snapshot');
      expect(component.GetEmbedSpecForSheetEmbed(unchangedFrozenEmb).DisplayMode).toBe('snapshot');

      // Explicitly switch first embed back to 'live'
      component.OnSheetEmbedDisplayModeChanged(embWithLegacyMode, 'live');
      expect(embWithLegacyMode.DisplayMode).toBe('live');
      expect(embWithLegacyMode.FrozenSnapshot).toBeUndefined();
      expect(embWithLegacyMode.Mode).toBe('Live');
      expect(component.GetEmbedSpecForSheetEmbed(embWithLegacyMode).DisplayMode).toBe('live');

      // Reopening an unchanged frozen embed still keeps DisplayMode 'snapshot'
      const reparsed = SpreadsheetEngine.Instance.ParseWorkbook(
        SpreadsheetEngine.Instance.SerializeWorkbook(component.Workbook),
      );
      const reopenedUnchanged = reparsed.Worksheets[0].EmbeddedArtifacts!.find(
        (e) => e.EmbedID === 'emb-stays-frozen',
      )!;
      const reopenedSwitched = reparsed.Worksheets[0].EmbeddedArtifacts!.find(
        (e) => e.EmbedID === 'emb-frozen-switch',
      )!;
      expect(component.GetEmbedSpecForSheetEmbed(reopenedUnchanged).DisplayMode).toBe('snapshot');
      expect(reopenedUnchanged.FrozenSnapshot).toBeDefined();
      expect(component.GetEmbedSpecForSheetEmbed(reopenedSwitched).DisplayMode).toBe('live');
      expect(reopenedSwitched.FrozenSnapshot).toBeUndefined();
    } finally {
      component.ngOnDestroy();
    }
  });
});
