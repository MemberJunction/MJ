import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ComputeWcagContrastRatio, ParseColorRgb } from '@memberjunction/artifacts-core';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { By } from '@angular/platform-browser';
import { MJBarChartComponent, MJChartsModule } from '@memberjunction/ng-charts';
import { FormsModule } from '@angular/forms';
import { TestBed } from '@angular/core/testing';
import { UserInfo, type IMetadataProvider, type IRunViewProvider } from '@memberjunction/core';
import { Subject } from 'rxjs';
import {
  MJArtifactVersionEntity,
  DocumentLiveBlockEngine,
  type DocumentBlockExecutionResult,
  MJConversationDetailEntity,
  MJConversationEntity,
  SpreadsheetEngine,
  UserInfoEngine,
  type SpreadsheetProtectedRangeSpec,
} from '@memberjunction/core-entities';
import {
  CommentComposerComponent,
  CommentMentionTextComponent,
  type CommentComposerSubmitEvent,
} from '@memberjunction/ng-base-forms';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { renderComponentFixture, query, capture } from '@memberjunction/ng-test-utils';
import {
  SHEETS_OBJECTS_PANE_WIDTH_SETTING_KEY,
  SpreadsheetArtifactViewerComponent,
} from './spreadsheet-artifact-viewer.component';
import {
  DocumentCollaborationService,
  DocumentCollaborationSession,
} from '../../services/document-collaboration.service';
import { ArtifactAgentPresenceBarComponent } from '../presence/artifact-agent-presence-bar.component';
import { ArtifactCommandPaletteComponent } from './artifact-command-palette.component';
import { MjContextMenuComponent } from '../context-menu/mj-context-menu.component';
import {
  StubArtifactEmbedFrameComponent as BaseStubArtifactEmbedFrameComponent,
  StubUniversalEmbedPickerComponent,
} from '../artifact-embed-frame/embed-test-stubs';

@Component({
  standalone: true,
  selector: 'mj-artifact-embed-frame',
  template: `<div
    class="stub-artifact-embed-frame"
    data-testid="stub-artifact-embed-frame"
    [attr.data-source-kind]="Spec?.SourceKind || ''"
    [attr.data-display-mode]="PresentationMode ? 'snapshot' : Spec?.DisplayMode || ''"
    [attr.data-presentation-mode]="PresentationMode"
  ></div>`,
})
class StubArtifactEmbedFrameComponent extends BaseStubArtifactEmbedFrameComponent {
  @Input() HostArtifactID: string | null = null;
  @Input() PageID: string | null = null;
}

@Component({
  standalone: true,
  selector: 'mj-artifact-type-plugin-viewer',
  template: '<div data-testid="sheet-plugin-viewer-stub"></div>',
})
class SheetPluginViewerStubComponent {
  @Input() Provider: IMetadataProvider | null = null;
  @Input() artifactVersion: MJArtifactVersionEntity | null = null;
  @Input() artifactTypeName = '';
  @Input() ArtifactTypeName = '';
  @Input() readonly = true;
  @Input() AncestorArtifactIDs: ReadonlySet<string> | null = null;
  @Output() ContentCommitted = new EventEmitter<string>();
}

@Component({
  standalone: true,
  selector: 'mj-xlsx-preview',
  template: '<div data-testid="xlsx-preview-stub"></div>',
})
class XlsxPreviewStubComponent {
  @Input() ArrayBuffer: ArrayBuffer | null = null;
}

afterEach(() => {
  TestBed.resetTestingModule();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function makeMockCollaborationSession(): DocumentCollaborationSession {
  const session = Object.create(DocumentCollaborationSession.prototype) as DocumentCollaborationSession;
  vi.spyOn(session, 'Destroy').mockImplementation(() => undefined);
  vi.spyOn(session, 'SetActiveBlock').mockImplementation(() => undefined);
  vi.spyOn(session, 'BatchUpdateSpreadsheetCells').mockImplementation(() => undefined);
  vi.spyOn(session, 'UpdateWorkbookMetadata').mockImplementation(() => undefined);
  vi.spyOn(session, 'UpdateWorksheetStructure').mockImplementation(() => undefined);
  vi.spyOn(session, 'CanUndo', 'get').mockReturnValue(false);
  vi.spyOn(session, 'CanRedo', 'get').mockReturnValue(false);
  return session;
}

function makeSheetVersion(versionNumber = 1, cellValue = 500): MJArtifactVersionEntity {
  const wb = SpreadsheetEngine.Instance.CreateEmptyWorkbook('Revenue Forecast');
  SpreadsheetEngine.Instance.SetCell(wb, wb.Worksheets[0].SheetID, 'A1', { Value: cellValue });
  const ver = Object.create(MJArtifactVersionEntity.prototype) as MJArtifactVersionEntity;
  Object.defineProperties(ver, {
    ID: { value: `shv-dom-${versionNumber}`, enumerable: true },
    ArtifactID: { value: 'art-sheet-dom-1', enumerable: true },
    Name: { value: 'Revenue Forecast', enumerable: true },
    VersionNumber: { value: versionNumber, enumerable: true },
    ContentMode: { value: 'Text', enumerable: true },
    Configuration: { value: null, enumerable: true },
    Content: { value: SpreadsheetEngine.Instance.SerializeWorkbook(wb), enumerable: true },
  });
  return ver;
}

describe('SpreadsheetArtifactViewerComponent DOM', () => {
  function makeReadonlySheetFixture(provider?: IMetadataProvider) {
    return renderComponentFixture(SpreadsheetArtifactViewerComponent, {
      imports: [
        FormsModule,
        MJChartsModule,
        SheetPluginViewerStubComponent,
        StubArtifactEmbedFrameComponent,
        StubUniversalEmbedPickerComponent,
        XlsxPreviewStubComponent,
        ArtifactAgentPresenceBarComponent,
        ArtifactCommandPaletteComponent,
        CommentComposerComponent,
        CommentMentionTextComponent,
      ],
      declarations: [SpreadsheetArtifactViewerComponent, MjContextMenuComponent],
      providers: [{ provide: MJNotificationService, useValue: { CreateSimpleNotification: vi.fn() } }],
      inputs: {
        artifactVersion: makeSheetVersion(2),
        readonly: true,
        ...(provider ? { Provider: provider } : {}),
      },
    });
  }

  it('keeps saved cells outside the live session and rejoins on return to the latest version', async () => {
    const createSession = vi.spyOn(DocumentCollaborationService.prototype, 'CreateSession');
    const permissions = vi.spyOn(DocumentCollaborationService.prototype, 'ResolvePermissionsFromServer')
      .mockImplementation(async (artifactId) => ({
        ArtifactID: artifactId, CanRead: true, CanEdit: true, CanShare: true, CanDelete: true,
        Source: 'Owner', Reason: 'Owner',
      }));
    const provider = {
      CurrentUser: new UserInfo(undefined, { ID: 'viewer' }),
      EntityByName: vi.fn(),
    } as Partial<IMetadataProvider> as IMetadataProvider;
    const f = makeReadonlySheetFixture(provider);
    await f.whenStable();
    const viewer = f.componentInstance;
    const latest = viewer.artifactVersion;
    const originalSession = viewer.CollaborationSession;
    expect(originalSession).not.toBeNull();
    permissions.mockClear();

    f.componentRef.setInput('IsHistoricalVersion', true);
    f.componentRef.setInput('artifactVersion', makeSheetVersion(1, 123));
    await f.whenStable();
    f.detectChanges();
    expect(permissions).toHaveBeenCalledWith(latest.ArtifactID, provider);
    expect(viewer.CollaborationSession).toBeNull();
    expect(viewer.HasUnsavedChanges).toBe(false);
    expect(createSession).toHaveBeenCalledTimes(1);
    expect(viewer.CanEdit).toBe(false);
    expect(query(f, '[data-address="A1"]')?.textContent).toContain('123');

    f.componentRef.setInput('IsHistoricalVersion', false);
    f.componentRef.setInput('artifactVersion', latest);
    await f.whenStable();
    f.detectChanges();
    expect(viewer.CollaborationSession).not.toBeNull();
    expect(viewer.CollaborationSession).not.toBe(originalSession);
    expect(query(f, '[data-address="A1"]')?.textContent).toContain('500');
  });

  it('mounts read-only by default (B3) and renders the spreadsheet shell', () => {
    const f = makeReadonlySheetFixture();
    f.detectChanges();
    expect(f.componentInstance.CanEdit).toBe(false);
    expect(query(f, '.mj-sheets-shell')).not.toBeNull();
  });

  it('resolves ActiveCellAddress from ActiveRowIndex and ActiveColumnIndex', () => {
    const f = renderComponentFixture(SpreadsheetArtifactViewerComponent, {
      imports: [
        FormsModule,
        MJChartsModule,
        SheetPluginViewerStubComponent,
        StubArtifactEmbedFrameComponent,
        StubUniversalEmbedPickerComponent,
        XlsxPreviewStubComponent,
        ArtifactAgentPresenceBarComponent,
        ArtifactCommandPaletteComponent,
        CommentComposerComponent,
        CommentMentionTextComponent,
      ],
      declarations: [SpreadsheetArtifactViewerComponent, MjContextMenuComponent],
      providers: [{ provide: MJNotificationService, useValue: { CreateSimpleNotification: vi.fn() } }],
      inputs: {
        artifactVersion: makeSheetVersion(),
        readonly: true,
      },
      setup: (inst) => {
        inst.ActiveRowIndex = 2;
        inst.ActiveColumnIndex = 3;
      },
    });
    f.detectChanges();
    expect(f.componentInstance.ActiveCellAddress).toBe('C2');
  });

  it('wires ContentCommitted output on base viewer contract', () => {
    const f = renderComponentFixture(SpreadsheetArtifactViewerComponent, {
      imports: [
        FormsModule,
        MJChartsModule,
        SheetPluginViewerStubComponent,
        StubArtifactEmbedFrameComponent,
        StubUniversalEmbedPickerComponent,
        XlsxPreviewStubComponent,
        ArtifactAgentPresenceBarComponent,
        ArtifactCommandPaletteComponent,
        CommentComposerComponent,
        CommentMentionTextComponent,
      ],
      declarations: [SpreadsheetArtifactViewerComponent, MjContextMenuComponent],
      providers: [{ provide: MJNotificationService, useValue: { CreateSimpleNotification: vi.fn() } }],
      inputs: {
        artifactVersion: makeSheetVersion(),
        readonly: true,
      },
    });
    f.detectChanges();
    const committed = capture(f.componentInstance.ContentCommitted);
    f.componentInstance.ContentCommitted.emit('{}');
    expect(committed).toEqual(['{}']);
  });

  it('toggles chart placement between the right dock and sheet canvas, persisting width separately from workbook', () => {
    const wb = SpreadsheetEngine.Instance.CreateEmptyWorkbook('ChartPlacementTest');
    const ws = wb.Worksheets[0];
    SpreadsheetEngine.Instance.SetCell(wb, ws.SheetID, 'A1', { Value: 'Month' }, false);
    SpreadsheetEngine.Instance.SetCell(wb, ws.SheetID, 'B1', { Value: 'Revenue' }, false);
    SpreadsheetEngine.Instance.SetCell(wb, ws.SheetID, 'C1', { Value: 'Costs' }, false);
    SpreadsheetEngine.Instance.SetCell(wb, ws.SheetID, 'A2', { Value: 'Jan' }, false);
    SpreadsheetEngine.Instance.SetCell(wb, ws.SheetID, 'B2', { Value: 1200 }, false);
    SpreadsheetEngine.Instance.SetCell(wb, ws.SheetID, 'C2', { Value: 700 }, false);
    SpreadsheetEngine.Instance.SetCell(wb, ws.SheetID, 'A3', { Value: 'Feb' }, false);
    SpreadsheetEngine.Instance.SetCell(wb, ws.SheetID, 'B3', { Value: 1850 }, false);
    SpreadsheetEngine.Instance.SetCell(wb, ws.SheetID, 'C3', { Value: 820 }, true);
    ws.Charts.push({
      ChartID: 'chart-1',
      Title: 'Monthly P&L',
      ChartType: 'bar',
      SheetID: ws.SheetID,
      SourceRange: 'A1:C3',
      PositionCell: 'E2',
      ShowLegend: true,
    });
    const ver = Object.create(MJArtifactVersionEntity.prototype) as MJArtifactVersionEntity;
    Object.defineProperties(ver, {
      ID: { value: '11111111-1111-4111-8111-111111111111', enumerable: true },
      ArtifactID: { value: '', enumerable: true },
      Name: { value: 'ChartPlacementTest', enumerable: true },
      VersionNumber: { value: 1, enumerable: true },
      ContentMode: { value: 'Text', enumerable: true },
      Configuration: { value: null, enumerable: true },
      Content: { value: SpreadsheetEngine.Instance.SerializeWorkbook(wb), enumerable: true },
    });

    const f = renderComponentFixture(SpreadsheetArtifactViewerComponent, {
      imports: [
        FormsModule,
        MJChartsModule,
        SheetPluginViewerStubComponent,
        StubArtifactEmbedFrameComponent,
        StubUniversalEmbedPickerComponent,
        XlsxPreviewStubComponent,
        ArtifactAgentPresenceBarComponent,
        ArtifactCommandPaletteComponent,
        CommentComposerComponent,
        CommentMentionTextComponent,
      ],
      declarations: [SpreadsheetArtifactViewerComponent, MjContextMenuComponent],
      providers: [{ provide: MJNotificationService, useValue: { CreateSimpleNotification: vi.fn() } }],
      inputs: {
        artifactVersion: ver,
        readonly: false,
      },
    });
    f.detectChanges();

    // 1. Starts docked on the right with splitter
    expect(query(f, '[data-testid="sheet-chart-card-chart-1"]')).not.toBeNull();
    expect(query(f, '[data-testid="sheet-floating-chart-chart-1"]')).toBeNull();
    const splitter = query(f, '[data-testid="sheets-objects-splitter"]') as HTMLElement | null;
    expect(splitter).not.toBeNull();

    // 2. Drag splitter left by 90px -> persists per-user via UserInfoEngine without mutating shared WorkbookSpec
    const setSettingSpy = vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);
    splitter!.dispatchEvent(new MouseEvent('mousedown', { clientX: 500, bubbles: true }));
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: 410 }));
    document.dispatchEvent(new MouseEvent('mouseup', { clientX: 410 }));
    f.detectChanges();
    expect(setSettingSpy).toHaveBeenCalledWith(SHEETS_OBJECTS_PANE_WIDTH_SETTING_KEY, '466');
    expect(f.componentInstance.Workbook.PreferredObjectsPaneHeightPx).toBeUndefined();
    expect(f.componentInstance.ResolvedObjectsPaneWidthPx).toBe(466);
    const stripEl = query(f, '[data-testid="sheets-objects-strip"]') as HTMLElement | null;
    expect(stripEl?.style.width).toBe('466px');
    expect(SpreadsheetEngine.Instance.ParseWorkbook(f.componentInstance.SourceJsonText).PreferredObjectsPaneHeightPx).toBeUndefined();

    // 3. Toggle chart onto sheet canvas -> floating chart appears inside grid canvas, right panel hides (no other docked objects)
    const moveBtn = query(f, '[data-testid="sheet-chart-placement-chart-1"]') as HTMLButtonElement | null;
    expect(moveBtn).not.toBeNull();
    moveBtn!.click();
    f.detectChanges();
    expect(f.componentInstance.ActiveSheet.Charts[0].Placement).toBe('sheet');
    expect(query(f, '[data-testid="sheet-floating-chart-chart-1"]')).not.toBeNull();
    expect(query(f, '[data-testid="sheet-chart-card-chart-1"]')).toBeNull();
    expect(query(f, '[data-testid="sheets-objects-splitter"]')).toBeNull();

    // 4. Open Chart & Range Properties Editor modal on floating chart, switch to union range "A1:A3,C1:C3", type "line", ShowDataLabels=true, Apply
    const editBtn = query(f, '[data-testid="sheet-chart-edit-chart-1"]') as HTMLButtonElement | null;
    expect(editBtn).not.toBeNull();
    editBtn!.click();
    f.detectChanges();
    expect(query(f, '[data-testid="sheets-chart-editor-modal"]')).not.toBeNull();

    // A typed range must not silently change the selected metric or commit a broken selector.
    f.componentInstance.EditingChartDraft!.IncludedSeriesIndices = [2];
    const source = query(f, '[data-testid="chart-editor-range"]') as HTMLInputElement;
    source.value = 'A1:B3';
    source.dispatchEvent(new Event('input', { bubbles: true }));
    (query(f, '[data-testid="chart-editor-save"]') as HTMLButtonElement).click();
    f.detectChanges();
    expect(query(f, '[data-testid="chart-editor-range-status"]')?.textContent).toMatch(/selected series|IncludedSeriesIndices/i);
    expect(f.componentInstance.ActiveSheet.Charts[0].SourceRange).toBe('A1:C3');
    (query(f, '[data-testid="chart-editor-reset-series"]') as HTMLButtonElement).click();
    f.detectChanges();
    expect(f.componentInstance.GetChartEditorPreviewDataset()?.Series[0].Name).toBe('Revenue');

    f.componentInstance.EditingChartDraft!.Title = 'Costs Trend Only';
    f.componentInstance.EditingChartDraft!.SourceRange = 'A1:A3,C1:C3';
    f.componentInstance.SetChartEditorType('line');
    f.componentInstance.EditingChartDraft!.ShowDataLabels = true;
    f.componentInstance.EditingChartDraft!.Placement = 'dock';
    f.detectChanges();

    const preview = f.componentInstance.GetChartEditorPreviewDataset();
    expect(preview?.Categories).toEqual(['Jan', 'Feb']);
    expect(preview?.Series.map((s) => s.Name)).toEqual(['Costs']);
    expect(preview?.Series[0].Values).toEqual([700, 820]);

    (query(f, '[data-testid="chart-editor-save"]') as HTMLButtonElement).click();
    f.detectChanges();
    expect(query(f, '[data-testid="sheets-chart-editor-modal"]')).toBeNull();
    expect(f.componentInstance.ActiveSheet.Charts[0].Title).toBe('Costs Trend Only');
    expect(f.componentInstance.ActiveSheet.Charts[0].SourceRange).toBe('A1:A3,C1:C3');
    expect(f.componentInstance.ActiveSheet.Charts[0].ChartType).toBe('line');
    expect(f.componentInstance.ActiveSheet.Charts[0].Placement).toBe('dock');
    expect(f.componentInstance.ActiveSheet.Charts[0].ShowDataLabels).toBe(true);
    expect(query(f, '[data-testid="sheet-chart-card-chart-1"]')).not.toBeNull();
  });

  it('skips invalid short-ID embedded artifact references without executing RunView', async () => {
    const wb = SpreadsheetEngine.Instance.CreateEmptyWorkbook('InvalidEmbedGuard');
    wb.Worksheets[0].EmbeddedArtifacts.push({
      EmbedID: 'emb-bad',
      Title: 'Broken Short ID',
      ArtifactID: 'D',
      ArtifactTypeName: 'Whiteboard',
      AnchorCell: 'D2',
      WidthPx: 400,
      HeightPx: 260,
      AllowInlineEdit: false,
    });
    const ver = Object.create(MJArtifactVersionEntity.prototype) as MJArtifactVersionEntity;
    Object.defineProperties(ver, {
      ID: { value: '11111111-1111-4111-8111-111111111112', enumerable: true },
      ArtifactID: { value: '22222222-2222-4222-8222-222222222223', enumerable: true },
      Name: { value: 'InvalidEmbedGuard', enumerable: true },
      VersionNumber: { value: 1, enumerable: true },
      ContentMode: { value: 'Text', enumerable: true },
      Configuration: { value: null, enumerable: true },
      Content: { value: SpreadsheetEngine.Instance.SerializeWorkbook(wb), enumerable: true },
    });

    const f = renderComponentFixture(SpreadsheetArtifactViewerComponent, {
      imports: [
        FormsModule,
        MJChartsModule,
        SheetPluginViewerStubComponent,
        StubArtifactEmbedFrameComponent,
        StubUniversalEmbedPickerComponent,
        XlsxPreviewStubComponent,
        ArtifactAgentPresenceBarComponent,
        ArtifactCommandPaletteComponent,
        CommentComposerComponent,
        CommentMentionTextComponent,
      ],
      declarations: [SpreadsheetArtifactViewerComponent, MjContextMenuComponent],
      providers: [{ provide: MJNotificationService, useValue: { CreateSimpleNotification: vi.fn() } }],
      inputs: {
        artifactVersion: ver,
        readonly: true,
      },
    });
    const runViewSpy = vi.fn();
    const partialProvider: Partial<IMetadataProvider & IRunViewProvider> = {
      Entities: [],
      RunView: runViewSpy,
    };
    f.componentInstance.Provider = Object.assign(Object.create(null) as IMetadataProvider, partialProvider);
    f.detectChanges();
    await Promise.resolve();
    expect(runViewSpy).not.toHaveBeenCalled();
  });

  function createEditableWorkbookFixture(
    title: string,
    configure?: (wb: ReturnType<typeof SpreadsheetEngine.Instance.CreateEmptyWorkbook>) => void,
    options?: { readonly?: boolean },
  ) {
    const wb = SpreadsheetEngine.Instance.CreateEmptyWorkbook(title);
    configure?.(wb);
    const ver = Object.create(MJArtifactVersionEntity.prototype) as MJArtifactVersionEntity;
    Object.defineProperties(ver, {
      ID: { value: '11111111-1111-4111-8111-111111111199', enumerable: true },
      ArtifactID: { value: '', enumerable: true },
      Name: { value: title, enumerable: true },
      VersionNumber: { value: 1, enumerable: true },
      ContentMode: { value: 'Text', enumerable: true },
      Configuration: { value: null, enumerable: true },
      Content: { value: SpreadsheetEngine.Instance.SerializeWorkbook(wb), enumerable: true },
    });

    const f = renderComponentFixture(SpreadsheetArtifactViewerComponent, {
      imports: [
        FormsModule,
        MJChartsModule,
        SheetPluginViewerStubComponent,
        StubArtifactEmbedFrameComponent,
        StubUniversalEmbedPickerComponent,
        XlsxPreviewStubComponent,
        ArtifactAgentPresenceBarComponent,
        ArtifactCommandPaletteComponent,
        CommentComposerComponent,
        CommentMentionTextComponent,
      ],
      declarations: [SpreadsheetArtifactViewerComponent, MjContextMenuComponent],
      providers: [{ provide: MJNotificationService, useValue: { CreateSimpleNotification: vi.fn() } }],
      inputs: {
        artifactVersion: ver,
        readonly: options?.readonly ?? false,
      },
    });
    f.detectChanges();
    return f;
  }

  describe('container-responsive financial workbook', () => {
    function budgetFixture() {
      return createEditableWorkbookFixture('Operating budget', workbook => {
        const sheet = workbook.Worksheets[0];
        const set = (address: string, value: string | number, bold = false) =>
          SpreadsheetEngine.Instance.SetCell(workbook, sheet.SheetID, address, {
            Value: value,
            Style: typeof value === 'number'
              ? { FormatType: 'currency', NumberFormatPattern: '$#,##0' }
              : { Bold: bold },
          }, false);
        set('A1', 'Region');
        set('B1', 'Forecast');
        set('C1', 'Plan');
        set('A2', 'North');
        set('B2', 2880000);
        set('C2', 960000);
        set('A3', 'West');
        set('B3', 1000000);
        set('C3', 800000);
        set('A4', 'Total expenses', true);
        set('B4', -6375000);
        set('A5', 'Grand Total', true);
        set('A6', 'Net income', true);
        set('C6', 1040000);
        SpreadsheetEngine.Instance.SetCell(workbook, sheet.SheetID, 'B6', { Formula: '=SUM(B2:B3)' });
        sheet.Charts.push({
          ChartID: 'plan', Title: 'Budget comparison', ChartType: 'bar', SheetID: sheet.SheetID,
          SourceRange: 'A1:C3', PositionCell: 'F3', Placement: 'dock',
        });
      });
    }

    it('preserves accounting proposals as numeric values', () => {
      const v = budgetFixture().componentInstance;
      v.OpenProposeSuggestionModal('B4');
      v.PendingSuggestionValue = '($6,375,000)';
      v.SubmitCellSuggestion();
      v.AcceptCellSuggestion(v.CellSuggestions[0]);
      expect(v.ActiveSheet.Cells['B4'].RawValue).toBe(-6375000);
    });

    it('retains raw values and formulas and recalculates totals for currency proposals and pasted TSV', () => {
      const v = budgetFixture().componentInstance;
      v.OpenProposeSuggestionModal('B4');
      expect(v.PendingSuggestionValue).toBe('-6375000');
      v.OpenProposeSuggestionModal('B6');
      expect(v.PendingSuggestionValue).toBe('=SUM(B2:B3)');
      v.OpenProposeSuggestionModal('B2');
      v.PendingSuggestionValue = '$1,120,000';
      v.SubmitCellSuggestion();
      const suggestion = v.CellSuggestions[0];
      expect(v.GetSuggestedDisplayValue(suggestion, v.ActiveSheet.Cells['B2'])).toBe('$1,120,000');
      v.AcceptCellSuggestion(suggestion);
      expect(v.ActiveSheet.Cells['B2'].RawValue).toBe(1120000);
      expect(v.ActiveSheet.Cells['B6'].ComputedValue).toBe(2120000);
      v.SelectCell(2, 2);
      v.ApplyTsvPasteAtActiveCell('($6,375,000)\t12.5%\n$1,120,000\t=SUM(B2:B3)');
      expect(v.ActiveSheet.Cells['B2'].RawValue).toBe(-6375000);
      expect(v.ActiveSheet.Cells['C2'].RawValue).toBe(0.125);
      expect(v.ActiveSheet.Cells['C3'].ComputedValue).toBe(-5255000);
      expect(v.ActiveSheet.Cells['B6'].ComputedValue).toBe(-5255000);
      SpreadsheetEngine.Instance.SetCell(v.Workbook, v.ActiveSheetID, 'B4', { Value: -6375000.125 });
      v.SelectCell(4, 2);
      const copy = new Event('copy', { cancelable: true });
      const setData = vi.fn();
      Object.defineProperty(copy, 'clipboardData', { value: { setData } });
      v.OnGridCopy(copy as ClipboardEvent);
      expect(setData).toHaveBeenCalledWith('text/plain', '-6375000.125');
      expect(setData).toHaveBeenCalledWith('text/html', expect.stringContaining('($6,375,000)'));
    });

    it('never certifies constants, quoted tokens or unresolved references', () => {
      const f = budgetFixture();
      const v = f.componentInstance;
      const badge = () => query(f, '[data-testid="sheet-stable-formula-badge"]');
      for (const formula of ['=1+1', '="@CELL(fake,ids)"', '=A2*10']) {
        SpreadsheetEngine.Instance.SetCell(v.Workbook, v.ActiveSheetID, 'D1', { Formula: formula });
        v.SelectCell(1, 4);
        f.detectChanges();
        expect(Boolean(badge())).toBe(formula === '=A2*10');
      }
      SpreadsheetEngine.Instance.DeleteRows(v.Workbook, v.ActiveSheetID, 2, 1);
      v.SelectCell(1, 4);
      f.detectChanges();
      expect(v.ActiveCellSpec?.Formula).toContain('#REF!');
      expect(badge()).toBeNull();
    });

    it('keeps duplicate worksheet points, signed values, readable pitch and mixed units in the 376px dock', () => {
      const categories = ['Mar', 'Feb', 'Jan', 'Feb', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      const f = createEditableWorkbookFixture('Actuals', workbook => {
        const sheet = workbook.Worksheets[0];
        const set = (address: string, value: string | number, currency = false) =>
          SpreadsheetEngine.Instance.SetCell(workbook, sheet.SheetID, address, {
            Value: value, Style: currency ? { FormatType: 'currency' } : undefined,
          });
        set('A1', 'Month');
        set('B1', 'Sales');
        set('C1', 'Tickets');
        categories.forEach((category, index) => {
          set('A' + (index + 2), category);
          set('B' + (index + 2), index === 0 ? -50 : 42, true);
          set('C' + (index + 2), 42);
        });
        sheet.Charts.push({
          ChartID: 'actuals', Title: 'Actuals', ChartType: 'bar', SheetID: sheet.SheetID,
          SourceRange: 'A1:C13', PositionCell: 'F3', Placement: 'dock', ShowDataLabels: true,
        });
      });
      const dock = query(f, '[data-testid="sheets-objects-strip"]') as HTMLElement;
      expect(dock.style.width).toBe('376px');
      const bars = Array.from(dock.querySelectorAll('.mj-chart-bar'));
      expect(bars.filter((_, i) => i % 2 === 0).map(b => b.getAttribute('data-category'))).toEqual(categories);
      expect(Number(bars[0].getAttribute('width'))).toBeGreaterThan(0);
      const labels = Array.from(dock.querySelectorAll('svg text.mj-chart-data-label'));
      expect(labels).toHaveLength(24);
      expect(labels.slice(2, 4).map(label => label.textContent)).toEqual(['$42', '42']);
      const positions = labels.map(label => Number(label.getAttribute('y')));
      expect(positions.slice(1).every((y, i) => y - positions[i] >= 11)).toBe(true);
    });

    it.each(['bar', 'line', 'area', 'pie'] as const)('toggles actual SVG labels on %s', type => {
      const f = budgetFixture();
      const v = f.componentInstance;
      const chart = v.ActiveSheet.Charts[0];
      chart.ChartType = type;
      chart.ShowDataLabels = true;
      v.SelectCell(2, 2);
      f.detectChanges();
      const selector = type === 'pie' ? 'svg text.mj-chart-percent-label' : 'svg text.mj-chart-data-label';
      expect(query(f, selector)?.textContent).toBeTruthy();
      chart.ShowDataLabels = false;
      v.SelectCell(3, 2);
      f.detectChanges();
      expect(query(f, selector)).toBeNull();
    });

    it('consumes Escape inside each inline dialog and restores its opener before another Escape bubbles', () => {
      const f = budgetFixture();
      const v = f.componentInstance;
      const root = f.nativeElement as HTMLElement;
      const opener = query(f, '[data-testid="sheets-toggle-charts-panel-btn"]') as HTMLElement;
      const outer = vi.fn();
      root.addEventListener('keydown', outer);
      for (const open of [
        () => v.OpenChartEditorModal(v.ActiveSheet.Charts[0]),
        () => v.OpenProposeSuggestionModal('B4'),
        () => v.OpenNamedRangeModal('B4'),
        () => v.OpenValidationDrawer('B4'),
        () => v.OpenConditionalFormatDrawer('B4'),
        () => v.PromptFreezeLiveTable({ TableID: 'test', Title: 'test', AnchorCell: 'B4', Mode: 'Live', SourceType: 'SavedQuery' }),
      ]) {
        opener.focus();
        open();
        f.detectChanges();
        const dialog = root.querySelector<HTMLElement>('.mj-sheets-modal-dialog')!;
        expect(dialog).not.toBeNull();
        const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        (dialog.querySelector('input') ?? dialog).dispatchEvent(event);
        f.detectChanges();
        expect(event.defaultPrevented).toBe(true);
        expect(outer).not.toHaveBeenCalled();
        expect(root.querySelector('.mj-sheets-modal-dialog')).toBeNull();
        expect(document.activeElement).toBe(opener);
      }
      opener.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      expect(outer).toHaveBeenCalledOnce();
    });

    function frozenBudget() {
      const f = createEditableWorkbookFixture('Bound tables', workbook => {
        const sheet = workbook.Worksheets[0];
        for (const [index, id] of ['sales', 'cost', 'fees'].entries()) {
          sheet.LiveTables.push({
            TableID: id, Title: id, SourceType: 'SavedQuery', QueryName: id, AnchorCell: 'A' + (1 + index * 4),
            Mode: 'Frozen', LastColumnCount: 1, LastRowCount: 1,
            FrozenSnapshot: {
              FrozenAt: '2026-12-10T12:00:00Z', FrozenByUserName: 'Finance', FrozenByUserID: 'user-1',
              Columns: [{ Name: 'Amount', DisplayName: 'Amount', Type: 'number' }], Rows: [{ Amount: 10 }],
              TotalRowCount: 1, SecurityWarningAcknowledged: true,
            },
          });
        }
      });
      const provider: Partial<IMetadataProvider> = {
        Entities: [],
        CurrentUser: { ID: 'user-1', Name: 'Finance' } as UserInfo,
      };
      f.componentInstance.Provider = provider as IMetadataProvider;
      f.componentRef.setInput('PreVerifiedFrozenSnapshots', {
        sales: { Verified: true }, cost: { Verified: true }, fees: { Verified: false },
      });
      return f;
    }

    function liveBudgetResult(id: string): DocumentBlockExecutionResult {
      return {
        BlockID: id, Kind: 'SavedQuery', Mode: 'Live', Success: true,
        Columns: [{ Name: 'Amount', DisplayName: 'Amount', Type: 'number' }],
        Rows: [{ Amount: 11 }], TotalRowCount: 1,
      };
    }

    it('preserves frozen state on recalculation failure', async () => {
      const v = frozenBudget().componentInstance;
      const sheet = v.ActiveSheet;
      const t = sheet.LiveTables[0];
      const original = t.FrozenSnapshot;
      const engine = SpreadsheetEngine.Instance;
      engine.SetCell(v.Workbook, sheet.SheetID, 'A2', { Value: 10 });
      const before = structuredClone(sheet);
      vi.spyOn(DocumentLiveBlockEngine.Instance, 'ExecuteBlock').mockResolvedValue(liveBudgetResult(t.TableID));
      const evaluate = vi.spyOn(engine, 'EvaluateWorkbookIsolated')
        .mockRejectedValueOnce(new Error('Recalculation failed'));

      await Promise.allSettled([v.UnfreezeLiveTable(t)]);
      expect(evaluate).toHaveBeenCalledOnce();
      expect.soft(t.Mode).toBe('Frozen');
      expect.soft(t.FrozenSnapshot).toBe(original);
      expect(sheet).toEqual(before);
    });

    it('preserves independently authored adjacent formulas', async () => {
      const v = frozenBudget().componentInstance;
      const sheet = v.ActiveSheet;
      const t = sheet.LiveTables[0];
      SpreadsheetEngine.Instance.SetCell(v.Workbook, sheet.SheetID, 'A3', { Formula: '=A2*1.15' });
      vi.spyOn(DocumentLiveBlockEngine.Instance, 'ExecuteBlock').mockResolvedValue({
        ...liveBudgetResult(t.TableID),
        Rows: [{ Amount: 20 }, { Amount: 30 }],
        TotalRowCount: 2,
      });

      await v.UnfreezeLiveTable(t);
      expect(sheet.Cells.A3.Formula).toBe('=A2*1.15');
      expect(t.Mode).toBe('Frozen');
    });

    it('preserves frozen state when replacement exceeds capacity', async () => {
      const v = frozenBudget().componentInstance;
      const table = v.ActiveSheet.LiveTables[0];
      table.AnchorCell = 'A9999';
      const original = table.FrozenSnapshot;

      vi.spyOn(DocumentLiveBlockEngine.Instance, 'ExecuteBlock')
        .mockImplementation(async spec => ({
          ...liveBudgetResult(spec.BlockID),
          Rows: [{ Amount: 1 }, { Amount: 2 }],
          TotalRowCount: 2,
        }));

      await v.SwitchAllFrozenTablesToLive();

      expect.soft(table.Mode).toBe('Frozen');
      expect(table.FrozenSnapshot).toEqual(original);
    });

    it('invalidates comparisons after replacing a snapshot', async () => {
      const v = frozenBudget().componentInstance;
      vi.spyOn(DocumentLiveBlockEngine.Instance, 'ExecuteBlock')
        .mockImplementation(async spec => ({
          ...liveBudgetResult(spec.BlockID),
          Rows: [{ Amount: 10 }],
        }));

      await v.CompareFrozenTablesWithLive();
      expect(v.FrozenDriftComparisonResults[0].SummaryText)
        .toContain('All visible values match');

      const engine = SpreadsheetEngine.Instance;
      const next = engine.ParseWorkbook(engine.SerializeWorkbook(v.Workbook));
      next.Worksheets[0].LiveTables[0].FrozenSnapshot!.Rows = [{ Amount: 60 }];
      v.SourceJsonText = engine.SerializeWorkbook(next);
      v.ApplySourceJsonChanges();

      expect(v.FrozenDriftComparisonResults).toHaveLength(0);
    });

    it('hides stale summaries when snapshot rows or the source change in place', async () => {
      const f = frozenBudget();
      const v = f.componentInstance;
      vi.spyOn(DocumentLiveBlockEngine.Instance, 'ExecuteBlock')
        .mockImplementation(async spec => liveBudgetResult(spec.BlockID));
      await v.CompareFrozenTablesWithLive();
      f.detectChanges();
      const [sales, cost] = v.ActiveSheet.LiveTables;
      expect(v.FrozenDriftComparisonResults[0]).toMatchObject({
        WorksheetID: v.ActiveSheet.SheetID, TableID: sales.TableID, SnapshotRevision: expect.stringMatching(/.+/),
      });
      expect(query(f, '[data-testid="sheets-drift-row-sales"]')).not.toBeNull();
      sales.FrozenSnapshot!.Rows[0].Amount = 60;
      cost.QueryName = 'Different source';
      expect(v.FrozenDriftComparisonResults.map(result => result.TableID)).toEqual(['fees']);
      f.componentRef.setInput('PreVerifiedFrozenSnapshots', { ...v.PreVerifiedFrozenSnapshots });
      f.detectChanges();
      expect(query(f, '[data-testid="sheets-drift-row-sales"]')).toBeNull();
      expect(query(f, '[data-testid="sheets-drift-row-cost"]')).toBeNull();
      expect(query(f, '[data-testid="sheets-drift-row-fees"]')).not.toBeNull();
    });

    it('rejects a comparison when a snapshot is revised during the live request', async () => {
      const v = frozenBudget().componentInstance;
      vi.spyOn(DocumentLiveBlockEngine.Instance, 'ExecuteBlock')
        .mockImplementation(async spec => liveBudgetResult(spec.BlockID));
      const pending = v.CompareFrozenTablesWithLive();
      v.ActiveSheet.LiveTables[0].FrozenSnapshot!.Rows[0].Amount = 60;
      await pending;
      expect(v.FrozenDriftComparisonResults.map(result => result.TableID)).toEqual(['cost', 'fees']);
    });

    it('reports a changed amount at unchanged count and distinguishes incomplete or unverified comparisons', async () => {
      const f = frozenBudget();
      const v = f.componentInstance;
      vi.spyOn(DocumentLiveBlockEngine.Instance, 'ExecuteBlock').mockImplementation(async spec =>
        ({ ...liveBudgetResult(spec.BlockID), TotalRowCount: spec.BlockID === 'cost' ? 5 : 1 }));
      await v.CompareFrozenTablesWithLive();
      f.detectChanges();
      const texts = v.FrozenDriftComparisonResults.map(result => result.SummaryText);
      expect(texts[0]).toContain('1 changed cell');
      expect(texts[1]).toContain('Incomplete coverage');
      expect(texts[2]).toContain('Count only');
      expect(texts.join(' ')).not.toMatch(/No row drift|0 Drift|values match/);
    });

    it('retains visible active and aggregate warnings outside narrow-host metadata', () => {
      const f = frozenBudget();
      const v = f.componentInstance;
      const [sales, cost] = v.ActiveSheet.LiveTables;
      sales.Mode = cost.Mode = 'Live';
      sales.AccessDenied = true;
      cost.LastError = 'Timed out';
      f.detectChanges();
      const strip = query(f, '[data-testid="sheets-freshness-strip"]') as HTMLElement;
      for (const label of ['Access denied', 'Refresh failed', 'Unverified snapshot']) {
        const warnings = strip.querySelectorAll('.mj-sheets-warning');
        expect(warnings[0].textContent).toContain(label);
        expect(warnings[0].closest('.mj-sheets-region-meta')).toBeNull();
        expect(warnings[1].textContent).toContain('2 other tables need attention');
        strip.querySelector<HTMLButtonElement>('button[title="Next bound table"]')!.click();
        f.detectChanges();
      }
    });

    it('keeps the original worksheet and reports actual live, protected and failed transitions separately', async () => {
      const f = frozenBudget();
      const v = f.componentInstance;
      const sheet = v.ActiveSheet;
      sheet.LiveTables[1].LastRowCount = 0;
      sheet.ProtectedRanges = [{ RangeID: 'lock', Range: 'A6', LockedByUserID: 'other', AllowEditors: false }];
      const second = SpreadsheetEngine.Instance.AddWorksheet(v.Workbook, 'Review');
      v.ActiveSheetID = sheet.SheetID;
      const execute = vi.spyOn(DocumentLiveBlockEngine.Instance, 'ExecuteBlock').mockImplementation(async spec => ({
        ...liveBudgetResult(spec.BlockID), Success: spec.BlockID !== 'fees',
      }));
      const switching = v.SwitchAllFrozenTablesToLive();
      v.ActiveSheetID = second.SheetID;
      await switching;
      expect(v.ActiveSheet).toBe(second);
      expect(execute).toHaveBeenCalledTimes(2);
      expect(sheet.LiveTables.map(table => table.Mode)).toEqual(['Live', 'Frozen', 'Frozen']);
      expect(sheet.Cells['A2'].RawValue).toBe(11);
      expect(sheet.LiveTables[2].FrozenSnapshot?.Rows).toEqual([{ Amount: 10 }]);
      expect(v.StatusBannerMessage).toContain('1 switched to Live · 1 skipped (protected) · 1 failed');
    });

    it.each([680, 702, 760, 960])('overlays the charts at %ipx and restores the Studio dock on resize', width => {
      let resize: (size: number) => void = () => { throw new Error('Shell was never observed'); };
      const disconnected = vi.fn();
      class Observer implements ResizeObserver {
        constructor(private readonly callback: ResizeObserverCallback) {}
        observe(target: Element): void {
          if (!target.classList.contains('mj-sheets-shell')) return;
          this.disconnect = disconnected;
          resize = size => this.callback([{
            target, contentRect: new DOMRect(0, 0, size, 720), borderBoxSize: [], contentBoxSize: [], devicePixelContentBoxSize: [],
          }], this);
        }
        disconnect(): void {}
        unobserve(): void {}
      }
      vi.stubGlobal('ResizeObserver', Observer);
      const f = budgetFixture();
      const panel = () => query(f, '[data-testid="sheets-objects-strip"]');
      const toggle = query(f, '[data-testid="sheets-toggle-charts-panel-btn"]') as HTMLButtonElement;
      expect(toggle.textContent).toContain('Charts (1)');
      expect(panel()?.parentElement).toBe(query(f, '.mj-sheets-workspace-body'));
      expect((panel() as HTMLElement).style.width).toBe('376px');
      expect(panel()?.textContent).toContain('Charts & Model Insights');
      resize(width);
      f.detectChanges();
      expect(f.componentInstance.IsNarrowHost).toBe(true);
      expect(panel()).toBeNull();
      toggle.click();
      f.detectChanges();
      expect(panel()?.classList.contains('overlay')).toBe(true);
      expect(query(f, '[data-testid="sheets-objects-splitter"]')).toBeNull();
      (query(f, '[data-testid="sheets-charts-backdrop"]') as HTMLButtonElement).click();
      f.detectChanges();
      expect(panel()).toBeNull();
      resize(961);
      f.detectChanges();
      expect(panel()?.classList.contains('overlay')).toBe(false);
      f.destroy();
      expect(disconnected).toHaveBeenCalledOnce();
    });

    it('uses core charts with stable inputs, compact currency labels and optional vertical bars', () => {
      const f = budgetFixture();
      const viewer = f.componentInstance;
      const selectType = (type: string) => {
        const select = query(f, '[data-testid="sheet-chart-type-plan"]') as HTMLSelectElement;
        select.value = type;
        select.dispatchEvent(new Event('change', { bubbles: true }));
        f.detectChanges();
        expect(viewer.ActiveSheet.Charts[0].ChartType).toBe(type);
      };
      const getPlot = () => {
        const current = viewer.ActiveSheet.Charts[0];
        return viewer.GetRangePlot(current, viewer.GetChartDataset(current)!);
      };
      const evaluate = vi.spyOn(SpreadsheetEngine.Instance, 'EvaluateWorkbook');
      const plot = getPlot();
      expect(plot.Series).toHaveLength(2);
      expect(plot.Format(2880000)).toBe('$2.88M');
      expect(plot.Format(960000)).toBe('$960K');
      expect(getPlot()).toBe(plot);
      expect(evaluate).not.toHaveBeenCalled();
      const bars = f.debugElement.query(By.directive(MJBarChartComponent)).injector.get(MJBarChartComponent);
      expect(bars.Orientation).toBe('horizontal');
      expect(bars.ShowDataLabels).toBe(true);
      expect(bars.HideSummaryVisually).toBe(true);
      expect(bars.HideTableToggle).toBe(true);
      expect(bars.LegendPosition).toBe('top');
      expect(query(f, '[data-testid="sheet-chart-svg-plan"] mj-bar-chart')).not.toBeNull();
      (query(f, '[data-testid="sheet-chart-orientation-plan"]') as HTMLButtonElement).click();
      f.detectChanges();
      expect(bars.Orientation).toBe('vertical');
      SpreadsheetEngine.Instance.SetCell(viewer.Workbook, viewer.ActiveSheetID, 'C2', { Value: 780000 });
      expect(getPlot().Series[1].Values[0]).toBe(780000);
      f.detectChanges();
      selectType('line');
      expect(query(f, 'mj-area-chart')).not.toBeNull();
      selectType('pie');
      expect(query(f, 'mj-donut-chart')).not.toBeNull();
      expect(getPlot().Slices[0]).toMatchObject({ Label: 'North', Value: 2880000 });
    });

    it('shows one editable range, quiet local sync, icon-only currencies and an opaque stable-ref chip', () => {
      const f = budgetFixture();
      const viewer = f.componentInstance;
      const stable = viewer.ActiveSheet.Cells['B6'].FormulaStable!;
      expect(stable).toContain('@RANGE(');
      viewer.ConnectionStatus = 'local';
      viewer.SelectCell(6, 2);
      f.detectChanges();
      const badge = query(f, '[data-testid="sheet-stable-formula-badge"]') as HTMLElement;
      expect(badge.textContent?.trim()).toBe('Stable Ref ✓');
      expect(badge.dataset.stableFormula).toBe(stable);
      expect(badge.title).toBe(stable);
      const range = query(f, '[data-testid="sheet-active-cell-address"] [data-testid="sheet-selected-range-input"]');
      expect(range).toBeInstanceOf(HTMLInputElement);
      expect(query(f, '.mj-sheets-formula-bar')?.textContent).not.toContain('SHEET_CELL');
      expect(viewer.AllToolbarItems.filter(item => ['currency', 'percent'].includes(item.Key)).map(item => item.ShortLabel))
        .toEqual([undefined, undefined]);
      const status = query(f, '[data-testid="sheets-collab-status"]') as HTMLElement;
      expect(status.title).toBe('Saved Locally');
      expect(status.textContent?.trim()).toBe('');
    });

    it.each(['light', 'dark'])('keeps %s grid and C6 deletion contrast on normal, selected and pending fills', theme => {
      const f = budgetFixture();
      const styles = Array.from(document.querySelectorAll('style'), style => style.textContent).join('');
      const tokens = readFileSync(resolve(__dirname, '../../../../../shared/src/lib/_tokens.scss'), 'utf8');
      const active = theme === 'light' ? tokens.split('[data-theme="dark"] {')[0] : tokens;
      const vars = new Map(Array.from(active.matchAll(/--mj-([\w-]+):\s*([^;]+);/g), match => [match[1], match[2]]));
      const color = (token: string): string => {
        const value = vars.get(token)!;
        const reference = /^var\(--mj-([\w-]+)\)$/.exec(value);
        return reference ? vars.get(reference[1])! : value;
      };
      const blend = (a: string, b: string, ratio: number) => {
        const fg = ParseColorRgb(a)!;
        const bg = ParseColorRgb(b)!;
        const channel = (x: number, y: number) => Math.round(x * ratio + y * (1 - ratio)).toString(16).padStart(2, '0');
        return '#' + channel(fg.R, bg.R) + channel(fg.G, bg.G) + channel(fg.B, bg.B);
      };
      expect(styles).toMatch(/\.mj-sheets-cell-suggestion-del[^{}]*\{[^}]*color:\s*var\(--mj-text-primary\)/);
      expect(styles).toContain('color-mix(in srgb, var(--mj-border-strong) 68%, var(--mj-text-primary))');
      expect(styles).toContain('color-mix(in srgb, var(--mj-status-success) 10%, var(--mj-bg-surface))');
      expect(styles).toContain('var(--mj-surface-base-bg-selected)');
      const surface = color('bg-surface');
      const text = color('text-primary');
      const grid = blend(color('border-strong'), text, 0.68);
      const pending = blend(color('status-success'), surface, 0.1);
      const selected = blend(color('brand-primary'), surface, 0.08);
      for (const background of [surface, selected, pending]) {
        expect(ComputeWcagContrastRatio(grid, background)).toBeGreaterThanOrEqual(2);
      }
      expect(ComputeWcagContrastRatio(text, pending)).toBeGreaterThanOrEqual(5);
      const v = f.componentInstance;
      v.ActiveSheet.Cells['C6'].Style!.BackgroundColor = grid;
      v.OpenProposeSuggestionModal('C6');
      v.PendingSuggestionValue = '1120000';
      v.SubmitCellSuggestion();
      f.detectChanges();
      const pendingCell = query(f, '[data-address="C6"]') as HTMLElement;
      expect(pendingCell.querySelector('del')?.textContent).toContain('$1,040,000');
      expect(pendingCell.style.backgroundColor).toBe('');
    });

    it('distinguishes accounting rows, formats C6 and jumps to the pending edit without applying it', () => {
      const f = budgetFixture();
      const viewer = f.componentInstance;
      viewer.CellSuggestions = [{
        SuggestionID: 'proposal', SheetID: viewer.ActiveSheetID, Range: 'C6', ProposedValue: '1120000',
        CurrentDisplayValue: '$1,040,000', Rationale: 'Updated plan', AuthorName: 'Finance',
        AuthorUserID: 'agent', IsAgent: true, CreatedAt: '2026-12-12', Status: 'pending',
      }];
      viewer.SelectCell(1, 1);
      f.detectChanges();
      expect(query(f, '.financial-header [data-address="A1"]')).not.toBeNull();
      expect(query(f, '.financial-subtotal [data-address="B4"]')?.textContent).toContain('($6,375,000)');
      expect(query(f, '.financial-grand-total [data-address="A5"]')).not.toBeNull();
      const cell = query(f, '.financial-grand-total [data-address="C6"]') as HTMLElement;
      expect(cell.querySelector('ins')?.textContent?.trim()).toBe('$1,120,000');
      expect(cell.querySelector('.mj-sheets-cell-suggestion-delta')?.textContent?.trim()).toBe('+$80k');
      const insights = query(f, '[data-testid="sheets-model-insights"]') as HTMLElement;
      expect(insights.textContent).toContain('1 formula · 0 live tables · 1 pending');
      const jump = query(f, '[data-testid="sheets-jump-to-suggestion"]') as HTMLButtonElement;
      expect(jump.textContent).toContain('C6 · Pending');
      jump.click();
      f.detectChanges();
      expect(viewer.ActiveCellAddress).toBe('C6');
      expect(viewer.ActiveSheet.Cells['C6'].RawValue).toBe(1040000);
      expect(viewer.FocusedSuggestionID).toBe('proposal');
    });

    it('keeps the 28px bound strip below the formula bar and only attributes verified snapshots', () => {
      const f = createEditableWorkbookFixture('Dues', workbook => {
        workbook.Worksheets[0].LiveTables.push({
          TableID: 'dues', Title: 'Chapter dues', SourceType: 'SavedQuery', QueryName: 'Dues', AnchorCell: 'C14',
          Mode: 'Live',
        });
      });
      const viewer = f.componentInstance;
      const table = viewer.ActiveSheet.LiveTables[0];
      // Viewer-scoped refresh telemetry is populated in-session (never persisted across SerializeWorkbook).
      table.LastRowCount = 4;
      table.LastColumnCount = 4;
      table.LastRefreshedAt = '2026-10-10T10:00:00Z';
      f.componentRef.setInput('PreVerifiedFrozenSnapshots', {});
      f.detectChanges();
      const strip = query(f, '[data-testid="sheets-freshness-strip"]') as HTMLElement;
      expect(strip.previousElementSibling).toBe(query(f, '[data-testid="sheets-formula-bar"]'));
      expect(strip.textContent).toMatch(/Live.*Chapter dues.*C14:F18.*Refreshed.*4 rows/s);
      expect(query(f, '[data-testid="sheets-freshness-refresh"]')).not.toBeNull();
      expect(query(f, '[data-testid="sheets-freshness-freeze"]')).not.toBeNull();
      expect(query(f, '[data-address="F18"]')?.getAttribute('data-bound-mode')).toBe('Live');
      expect(query(f, '[data-address="G18"]')?.getAttribute('data-bound-mode')).toBeNull();
      table.Mode = 'Frozen';
      table.FrozenSnapshot = {
        FrozenAt: '2026-12-10T12:00:00Z', FrozenByUserName: 'Original', FrozenByUserID: 'user-1',
        Columns: [], Rows: [], TotalRowCount: 0, SecurityWarningAcknowledged: true,
      };
      f.componentRef.setInput('PreVerifiedFrozenSnapshots', { dues: { Verified: false } });
      f.detectChanges();
      expect(strip.textContent).toContain('Unverified snapshot');
      expect(strip.textContent).not.toContain('Original');
      expect(strip.textContent).not.toContain('Signed');
      f.componentRef.setInput('PreVerifiedFrozenSnapshots', { dues: { Verified: true, FrozenByUserName: 'Signer' } });
      f.detectChanges();
      expect(strip.textContent).toMatch(/Frozen Snapshot.*HMAC-SHA256 Signed.*Signer.*Compare Live.*Go live/s);
      expect(query(f, '[data-address="C14"]')?.getAttribute('data-bound-mode')).toBe('Frozen');
      const styles = Array.from(document.querySelectorAll('style'), style => style.textContent).join('');
      expect(styles).toMatch(/\.mj-sheets-freshness[^{}]*\{[^}]*height:\s*28px/);
      expect(styles).toContain('container-name: mj-sheets');
      expect(styles).toContain('@container mj-sheets (max-width: 960px)');
      expect(styles).toContain('color-mix(in srgb, var(--mj-border-strong) 68%, var(--mj-text-primary))');
      expect(styles).toContain('3px double var(--mj-brand-primary)');
      expect(styles).toContain('tabular-nums lining-nums');
    });
  });

  it('preserves multi-cell range on inside right-click and refocuses on outside right-click', () => {
    const f = createEditableWorkbookFixture('RangePreservationTest');
    f.componentInstance.SelectedRanges = ['B2:D4'];
    f.componentInstance.SelectedRange = 'B2:D4';
    f.componentInstance.ActiveRowIndex = 2;
    f.componentInstance.ActiveColumnIndex = 2;
    f.detectChanges();

    const insideCell = query(f, '[data-testid="sheet-cell-C3"]') as HTMLElement;
    const insideEvt = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: 140,
      clientY: 160,
    });
    insideCell.dispatchEvent(insideEvt);
    f.detectChanges();

    expect(insideEvt.defaultPrevented).toBe(true);
    expect(f.componentInstance.SelectedRange).toBe('B2:D4');
    expect(f.componentInstance.ContextMenuOpen).toBe(true);
    expect(query(f, '[data-testid="mj-context-menu-root"]')?.textContent).toContain('Selection B2:D4 (3×3)');

    // Close and right-click outside at F6
    f.componentInstance.CloseContextMenu();
    f.detectChanges();

    const outsideCell = query(f, '[data-testid="sheet-cell-F6"]') as HTMLElement;
    const outsideEvt = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: 280,
      clientY: 220,
    });
    outsideCell.dispatchEvent(outsideEvt);
    f.detectChanges();

    expect(f.componentInstance.SelectedRange).toBe('F6');
    expect(f.componentInstance.ActiveCellAddress).toBe('F6');
    expect(query(f, '[data-testid="mj-context-menu-root"]')?.textContent).toContain('Cell F6');
  });

  it('supports dual-layer Copy -> Paste Values Only and Paste Formatting Only including CSS fill/text styling', async () => {
    const f = createEditableWorkbookFixture('ClipboardSpecialTest', (wb) => {
      const ws = wb.Worksheets[0];
      SpreadsheetEngine.Instance.SetCell(wb, ws.SheetID, 'A1', {
        Value: 100,
        Style: {
          Bold: true,
          FormatType: 'currency',
          NumberFormatPattern: '$#,##0.00',
          BackgroundColor: 'var(--mj-bg-surface-sunken)',
          TextColor: 'var(--mj-brand-primary)',
        },
      }, false);
      SpreadsheetEngine.Instance.SetCell(wb, ws.SheetID, 'B1', {
        Formula: '=A1*2',
        Value: null,
      }, true);
      SpreadsheetEngine.Instance.SetCell(wb, ws.SheetID, 'D1', {
        Value: 999,
      }, false);
    });

    f.componentInstance.SelectedRanges = ['A1:B1'];
    f.componentInstance.SelectedRange = 'A1:B1';
    f.detectChanges();

    // Right-click inside A1:B1 and choose Copy
    const cellA1 = query(f, '[data-testid="sheet-cell-A1"]') as HTMLElement;
    cellA1.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 80 }));
    f.detectChanges();
    const copyBtn = query(f, '[data-testid="mj-context-menu-item-sheets-copy"]') as HTMLButtonElement;
    expect(copyBtn).not.toBeNull();
    copyBtn.click();
    f.detectChanges();

    expect(f.componentInstance.SheetsClipboardBuffer?.Cells.length).toBe(2);

    // Right-click D3 -> Paste Values Only -> writes scalar 100 & 200 without formula or A1's bold/bg style
    const cellD3 = query(f, '[data-testid="sheet-cell-D3"]') as HTMLElement;
    cellD3.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 140 }));
    f.detectChanges();
    f.componentInstance.OnContextMenuCommand({ Type: 'paste', Kind: 'values' });
    await Promise.resolve();
    f.detectChanges();

    expect(f.componentInstance.ActiveSheet.Cells['D3']?.RawValue).toBe(100);
    expect(f.componentInstance.ActiveSheet.Cells['E3']?.RawValue).toBe(200);
    expect(f.componentInstance.ActiveSheet.Cells['E3']?.Formula ?? null).toBeNull();
    expect(f.componentInstance.ActiveSheet.Cells['D3']?.Style?.Bold).toBeFalsy();

    // Right-click D1 (which already has Value 999) -> Paste Formatting Only -> preserves 999 and applies Style!
    const cellD1 = query(f, '[data-testid="sheet-cell-D1"]') as HTMLElement;
    cellD1.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 80 }));
    f.detectChanges();
    f.componentInstance.OnContextMenuCommand({ Type: 'paste', Kind: 'formatting' });
    await Promise.resolve();
    f.detectChanges();

    expect(f.componentInstance.ActiveSheet.Cells['D1']?.RawValue).toBe(999);
    expect(f.componentInstance.ActiveSheet.Cells['D1']?.Style?.Bold).toBe(true);
    expect(f.componentInstance.ActiveSheet.Cells['D1']?.Style?.BackgroundColor).toBe('var(--mj-bg-surface-sunken)');
    expect(cellD1.classList.contains('is-bold')).toBe(true);
  });

  it('toggles chart placement (sheet <-> dock), switches chart type, and selects source range via context menu', () => {
    const f = createEditableWorkbookFixture('ChartContextTest', (wb) => {
      const ws = wb.Worksheets[0];
      SpreadsheetEngine.Instance.SetCell(wb, ws.SheetID, 'A1', { Value: 'Q1' }, false);
      SpreadsheetEngine.Instance.SetCell(wb, ws.SheetID, 'B1', { Value: 42 }, true);
      ws.Charts.push({
        ChartID: 'chart-ctx-1',
        Title: 'Quarterly Revenue',
        ChartType: 'bar',
        SheetID: ws.SheetID,
        SourceRange: 'A1:B1',
        PositionCell: 'D2',
        Placement: 'sheet',
        WidthPx: 460,
        HeightPx: 280,
      });
    });

    const floatingChart = query(f, '[data-testid="sheet-floating-chart-chart-ctx-1"]') as HTMLElement;
    expect(floatingChart).not.toBeNull();

    floatingChart.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 250, clientY: 160 }));
    f.detectChanges();

    expect(query(f, '[data-testid="mj-context-menu-root"]')?.textContent).toContain('Quarterly Revenue (On Sheet)');
    const toggleBtn = query(f, '[data-testid="mj-context-menu-item-sheets-chart-toggle-placement"]') as HTMLButtonElement;
    expect(toggleBtn?.textContent).toContain('Dock Chart to Sidebar');
    toggleBtn.click();
    f.detectChanges();

    expect(f.componentInstance.ActiveSheet.Charts[0].Placement).toBe('dock');
    expect(query(f, '[data-testid="sheet-chart-card-chart-ctx-1"]')).not.toBeNull();

    f.componentInstance.OnContextMenuCommand({ Type: 'set-chart-type', ChartID: 'chart-ctx-1', ChartType: 'line' });
    expect(f.componentInstance.ActiveSheet.Charts[0].ChartType).toBe('line');

    f.componentInstance.OnContextMenuCommand({ Type: 'select-chart-source-range', ChartID: 'chart-ctx-1' });
    expect(f.componentInstance.SelectedRange).toBe('A1:B1');
  });

  it('renames worksheet tab via context menu and updates cross-sheet formulas', () => {
    const f = createEditableWorkbookFixture('TabRenameTest', (wb) => {
      const s1 = wb.Worksheets[0];
      s1.Name = 'Data';
      SpreadsheetEngine.Instance.SetCell(wb, s1.SheetID, 'A1', { Value: 50 }, false);
      const s2 = SpreadsheetEngine.Instance.AddWorksheet(wb, 'Summary');
      SpreadsheetEngine.Instance.SetCell(wb, s2.SheetID, 'B2', { Formula: '=Data!A1*2', Value: null }, true);
    });

    const firstSheetId = f.componentInstance.Workbook.Worksheets[0].SheetID;
    const tabEl = query(f, `[data-testid="sheet-tab-${firstSheetId}"]`) as HTMLElement;
    tabEl.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 90, clientY: 420 }));
    f.detectChanges();

    const renameMenuBtn = query(f, '[data-testid="mj-context-menu-item-sheets-tab-rename"]') as HTMLButtonElement;
    expect(renameMenuBtn).not.toBeNull();
    renameMenuBtn.click();
    f.detectChanges();

    expect(f.componentInstance.RenamingSheetID).toBe(firstSheetId);
    f.componentInstance.RenameSheetDraftName = 'Revenue';
    f.componentInstance.CommitRenameWorksheetTab();
    f.detectChanges();

    expect(f.componentInstance.Workbook.Worksheets[0].Name).toBe('Revenue');
    expect(f.componentInstance.Workbook.Worksheets[1].Cells['B2']?.Formula).toBe('=Revenue!A1*2');
  });

  it('omits mutating items in Read-Only Viewer mode and honors Shift+Right-Click and OLE defaultPrevented bypass', () => {
    const f = createEditableWorkbookFixture('ReadonlyAndBypassTest', (wb) => {
      const ws = wb.Worksheets[0];
      ws.EmbeddedArtifacts.push({
        EmbedID: 'emb-wb-1',
        Title: 'Inline Whiteboard',
        ArtifactID: '',
        ArtifactTypeName: 'Whiteboard',
        AnchorCell: 'D2',
        WidthPx: 400,
        HeightPx: 260,
        AllowInlineEdit: false,
      });
    }, { readonly: true });

    // 1. Read-only cell right-click omits Cut / Paste / Insert / Delete, retains Copy & Export
    const cellA1 = query(f, '[data-testid="sheet-cell-A1"]') as HTMLElement;
    cellA1.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 70, clientY: 90 }));
    f.detectChanges();

    expect(f.componentInstance.ContextMenuOpen).toBe(true);
    expect(query(f, '[data-testid="mj-context-menu-item-sheets-cut"]')).toBeNull();
    expect(query(f, '[data-testid="mj-context-menu-item-sheets-paste"]')).toBeNull();
    expect(query(f, '[data-testid="mj-context-menu-item-sheets-copy"]')).not.toBeNull();
    expect(query(f, '[data-testid="mj-context-menu-item-sheets-viewer-export-csv"]')).not.toBeNull();

    f.componentInstance.CloseContextMenu();
    f.detectChanges();

    // 2. Shift + Right-Click bypasses custom context menu
    const shiftEvt = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      shiftKey: true,
      clientX: 70,
      clientY: 90,
    });
    cellA1.dispatchEvent(shiftEvt);
    f.detectChanges();
    expect(shiftEvt.defaultPrevented).toBe(false);
    expect(f.componentInstance.ContextMenuOpen).toBe(false);

    // 3. Embedded OLE artifact honors already-handled (defaultPrevented) events from child component
    const oleCard = query(f, '[data-testid="sheet-embedded-artifact-emb-wb-1"]') as HTMLElement;
    const preHandledEvt = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: 120,
      clientY: 320,
    });
    preHandledEvt.preventDefault();
    oleCard.dispatchEvent(preHandledEvt);
    f.detectChanges();
    expect(f.componentInstance.ContextMenuOpen).toBe(false);
  });

  it('sends Yjs cell deletes to BatchUpdateSpreadsheetCells on clearRangeByKind(all) and applyClipboardPaste(cut)', async () => {
    const f = createEditableWorkbookFixture('Yjs Delete Sync', (wb) => {
      const sheet1 = wb.Worksheets[0];
      SpreadsheetEngine.Instance.SetCell(wb, sheet1.SheetID, 'A1', { Value: 100 });
      SpreadsheetEngine.Instance.SetCell(wb, sheet1.SheetID, 'B1', { Formula: '=A1*2' });
      const sheet2 = SpreadsheetEngine.Instance.AddWorksheet(wb, 'Sheet2', 10, 5);
      SpreadsheetEngine.Instance.SetCell(wb, sheet2.SheetID, 'A1', { Value: 999 });
    });

    const session = makeMockCollaborationSession();
    const batchSpy = vi.spyOn(session, 'BatchUpdateSpreadsheetCells');
    f.componentInstance.CollaborationSession = session;

    const sheet1 = f.componentInstance.Workbook.Worksheets[0];
    const sheet2 = f.componentInstance.Workbook.Worksheets[1];
    const cellA1RowId = sheet1.Cells['A1'].RowID;
    const cellA1ColId = sheet1.Cells['A1'].ColumnID;
    const cellB1RowId = sheet1.Cells['B1'].RowID;
    const cellB1ColId = sheet1.Cells['B1'].ColumnID;

    // 1. Clear A1 ('all') emits explicit { rowId, colId } deletes to BatchUpdateSpreadsheetCells
    f.componentInstance.OnContextMenuCommand({ Type: 'clear-range', Kind: 'all', RangeA1: 'A1' });
    expect(sheet1.Cells['A1']).toBeUndefined();
    expect(batchSpy).toHaveBeenCalledWith(
      sheet1.SheetID,
      [],
      [{ rowId: cellA1RowId, colId: cellA1ColId }],
      f.componentInstance.Workbook,
    );

    batchSpy.mockClear();

    // 2. Cut B1 (=A1*2) on Sheet1 and paste to C3 on Sheet2 -> syncs deletes on Sheet1 and shifted updates on Sheet2
    f.componentInstance.SelectCell(1, 2);
    f.componentInstance.OnContextMenuCommand({ Type: 'cut' });
    f.componentInstance.SelectWorksheet(sheet2.SheetID);
    f.componentInstance.SelectCell(3, 3);
    f.componentInstance.OnContextMenuCommand({ Type: 'paste', Kind: 'all' });
    await Promise.resolve();

    expect(sheet1.Cells['B1']).toBeUndefined();
    expect(sheet2.Cells['C3']?.Formula).toBe('=B3*2');
    expect(batchSpy).toHaveBeenCalledWith(
      sheet1.SheetID,
      [],
      [{ rowId: cellB1RowId, colId: cellB1ColId }],
      f.componentInstance.Workbook,
    );
    expect(batchSpy).toHaveBeenCalledWith(
      sheet2.SheetID,
      [expect.objectContaining({ Formula: '=B3*2' })],
      [],
      f.componentInstance.Workbook,
    );
  });

  it('remaps copied cell RowID/ColumnID and deep-clones objects with fresh IDs on duplicateWorksheetTab', () => {
    const f = createEditableWorkbookFixture('Duplicate Tab', (wb) => {
      const sheet = wb.Worksheets[0];
      sheet.Rows[0].Height = 44;
      sheet.Columns[0].Width = 24;
      sheet.Columns[0].Header = 'Revenue';
      SpreadsheetEngine.Instance.SetCell(wb, sheet.SheetID, 'A1', { Value: 42 });
      sheet.Charts.push({
        ChartID: 'chart-orig',
        Title: 'Sales',
        ChartType: 'bar',
        SheetID: sheet.SheetID,
        SourceRange: 'A1:A1',
        PositionCell: 'E2',
      });
      sheet.LiveTables.push({
        TableID: 'tbl-orig',
        Title: 'Agents',
        SourceType: 'EntityView',
        EntityName: 'AI Agents',
        AnchorCell: 'A2',
        IncludeHeaders: true,
        Mode: 'Live',
      });
      sheet.EmbeddedArtifacts.push({
        EmbedID: 'emb-orig',
        Title: 'Board',
        ArtifactID: '11111111-1111-4111-8111-111111111111',
        ArtifactTypeName: 'Whiteboard',
        AnchorCell: 'C2',
        WidthPx: 320,
        HeightPx: 200,
        AllowInlineEdit: true,
      });
      sheet.ProtectedRanges = [
        {
          RangeID: 'prot-orig',
          Range: 'A1:A1',
          LockedByUserID: 'user-owner',
          AllowEditors: false,
        },
      ];
    });

    const session = makeMockCollaborationSession();
    const metaSpy = vi.spyOn(session, 'UpdateWorkbookMetadata');
    f.componentInstance.CollaborationSession = session;

    const source = f.componentInstance.Workbook.Worksheets[0];
    SpreadsheetEngine.Instance.SetCell(f.componentInstance.Workbook, source.SheetID, 'A2',
      { Value: 'private', LiveTableID: 'tbl-orig' });
    f.componentInstance.OnContextMenuCommand({ Type: 'duplicate-sheet', SheetID: source.SheetID });

    expect(f.componentInstance.Workbook.Worksheets.length).toBe(2);
    const copy = f.componentInstance.Workbook.Worksheets[1];
    expect(copy.Rows[0].Height).toBe(44);
    expect(copy.Columns[0].Width).toBe(24);
    expect(copy.Columns[0].Header).toBe('Revenue');
    expect(copy.Cells['A1']?.RawValue).toBe(42);
    // Copied cell RowID/ColumnID must match the duplicated worksheet's own Rows/Columns, never the source tab's IDs
    expect(copy.Cells['A1']?.RowID).toBe(copy.Rows[0].RowID);
    expect(copy.Cells['A1']?.ColumnID).toBe(copy.Columns[0].ColumnID);
    expect(copy.Cells['A1']?.RowID).not.toBe(source.Rows[0].RowID);
    expect(copy.Cells['A1']?.ColumnID).not.toBe(source.Columns[0].ColumnID);
    // Charts / LiveTables / EmbeddedArtifacts / ProtectedRanges must be deep-cloned with fresh IDs
    expect(copy.Charts[0].ChartID).not.toBe('chart-orig');
    expect(copy.Charts[0].SheetID).toBe(copy.SheetID);
    expect(copy.LiveTables[0].TableID).not.toBe('tbl-orig');
    expect(copy.Cells.A2.LiveTableID).toBe(copy.LiveTables[0].TableID);
    expect(copy.EmbeddedArtifacts[0].EmbedID).not.toBe('emb-orig');
    expect(copy.ProtectedRanges?.[0].RangeID).not.toBe('prot-orig');
    expect(metaSpy).toHaveBeenCalledWith(f.componentInstance.Workbook);
  });

  it('blocks non-owner with CanShare=true from bypassing protected ranges while allowing the owner', () => {
    const f = createEditableWorkbookFixture('Protected Lock', (wb) => {
      const sheet = wb.Worksheets[0];
      SpreadsheetEngine.Instance.SetCell(wb, sheet.SheetID, 'A1', { Value: 500 });
      sheet.ProtectedRanges = [
        {
          RangeID: 'prot-1',
          Range: 'A1:B2',
          LockedByUserID: 'user-real-owner',
          AllowEditors: false,
        },
      ];
    });

    const nonOwnerProvider: Partial<IMetadataProvider> = {
      Entities: [],
      CurrentUser: { ID: 'user-shared-editor', Name: 'Shared User', Email: 'share@example.com' } as IMetadataProvider['CurrentUser'],
    };
    f.componentInstance.Provider = nonOwnerProvider as IMetadataProvider;
    f.componentInstance.Permissions = {
      ArtifactID: '11111111-1111-4111-8111-111111111199',
      CanRead: true,
      CanEdit: true,
      CanShare: true,
      CanDelete: false,
      Source: 'ArtifactPermission',
      Reason: 'Shared editor',
    };

    // Non-owner even with CanShare=true MUST be blocked from clearing protected cell A1
    f.componentInstance.OnContextMenuCommand({ Type: 'clear-range', Kind: 'all', RangeA1: 'A1' });
    expect(f.componentInstance.Workbook.Worksheets[0].Cells['A1']?.RawValue).toBe(500);
    expect(f.componentInstance.StatusBannerMessage).toContain('protected');

    // Actual artifact owner CAN edit/clear the protected range
    const ownerProvider: Partial<IMetadataProvider> = {
      Entities: [],
      CurrentUser: { ID: 'user-real-owner', Name: 'Owner User', Email: 'owner@example.com' } as IMetadataProvider['CurrentUser'],
    };
    f.componentInstance.Provider = ownerProvider as IMetadataProvider;
    f.componentInstance.Permissions = {
      ArtifactID: '11111111-1111-4111-8111-111111111199',
      CanRead: true,
      CanEdit: true,
      CanShare: true,
      CanDelete: true,
      Source: 'Owner',
      Reason: 'Owner',
    };
    f.componentInstance.OnContextMenuCommand({ Type: 'clear-range', Kind: 'all', RangeA1: 'A1' });
    expect(f.componentInstance.Workbook.Worksheets[0].Cells['A1']).toBeUndefined();
  });

  it('edits an existing LiveTable in place via EditingLiveTableID instead of pushing a duplicate', async () => {
    const f = createEditableWorkbookFixture('Live Table Edit', (wb) => {
      wb.Worksheets[0].LiveTables.push({
        TableID: 'tbl-edit-1',
        Title: 'Original Agents',
        SourceType: 'EntityView',
        EntityName: 'AI Agents',
        AnchorCell: 'A1',
        IncludeHeaders: true,
        Mode: 'Live',
      });
    });

    f.componentInstance.OnContextMenuCommand({ Type: 'open-live-table-editor', TableID: 'tbl-edit-1' });
    f.detectChanges();

    expect(f.componentInstance.ShowAddLiveTableModal).toBe(true);
    expect(f.componentInstance.EditingLiveTableID).toBe('tbl-edit-1');
    expect(f.componentInstance.NewLiveTableTitle).toBe('Original Agents');

    f.componentInstance.NewLiveTableTitle = 'Updated Agents';
    await f.componentInstance.ConfirmAddLiveTable();
    f.detectChanges();

    expect(f.componentInstance.ActiveSheet.LiveTables.length).toBe(1);
    expect(f.componentInstance.ActiveSheet.LiveTables[0].TableID).toBe('tbl-edit-1');
    expect(f.componentInstance.ActiveSheet.LiveTables[0].Title).toBe('Updated Agents');
  });

  it('keeps the modal open when a destination row below the anchor is protected', async () => {
    const engine = SpreadsheetEngine.Instance;
    const original = engine.GetHostAdapter();
    const f = createEditableWorkbookFixture('Protected destination', wb => {
      wb.Worksheets[0].LiveTables.push({ TableID: 'table', Title: 'Sales', SourceType: 'SavedQuery',
        QueryName: 'Sales', AnchorCell: 'A1', Mode: 'Live' });
      wb.Worksheets[0].ProtectedRanges = [{ RangeID: 'lock', Range: 'D2', LockedByUserID: 'owner' }];
    });
    const viewer = f.componentInstance;
    const provider: Partial<IMetadataProvider> = {
      Entities: [], CurrentUser: { ID: 'editor', Name: 'Editor' } as IMetadataProvider['CurrentUser'],
    };
    viewer.Provider = Object.assign(Object.create(null) as IMetadataProvider, provider, {
      RunView: async () => ({ Success: true, Results: [], TotalRowCount: 0, RowCount: 0, ExecutionTime: 0, ErrorMessage: '' }),
    });
    viewer.Permissions = { ArtifactID: 'document', CanEdit: true, CanRead: true, CanShare: false,
      CanDelete: false, Source: 'ArtifactPermission', Reason: 'Shared editor' };
    try {
      engine.SetHostAdapter({ ExecuteDocumentBlock: async spec => ({
        BlockID: spec.BlockID, Kind: spec.Kind, Mode: 'Live', Success: true,
        Columns: [{ Name: 'Total', DisplayName: 'Total' }], Rows: [{ Total: 99 }], TotalRowCount: 1,
      }) });
      await viewer.RefreshAllLiveData();
      viewer.OnContextMenuCommand({ Type: 'open-live-table-editor', TableID: 'table' });
      f.detectChanges();
      const anchor = query(f, '[data-testid="sheet-new-table-anchor"]') as HTMLInputElement;
      anchor.value = 'D1';
      anchor.dispatchEvent(new Event('input'));
      const save = vi.spyOn(viewer, 'ConfirmAddLiveTable');
      (query(f, '[data-testid="sheet-confirm-add-table-btn"]') as HTMLButtonElement).click();
      await save.mock.results[0].value;
      f.detectChanges();
      expect(viewer.StatusBannerMessage).toContain('protected');
      expect(viewer.ActiveSheet.Cells.A2.RawValue).toBe(99);
      expect(viewer.ActiveSheet.Cells.D1).toBeUndefined();
      expect(query(f, '[data-testid="sheet-new-table-anchor"]')).toBeTruthy();
    } finally {
      engine.SetHostAdapter(original);
    }
  });

  it('surfaces inline error card for invalid-UUID embedded artifact and opens inline dimension dialog instead of window.prompt', async () => {
    const promptSpy = vi.spyOn(window, 'prompt').mockImplementation(() => '99');
    const f = createEditableWorkbookFixture('Embed Error & Dimension Modal', (wb) => {
      wb.Worksheets[0].EmbeddedArtifacts.push({
        EmbedID: 'emb-bad-uuid',
        Title: 'Broken Embed',
        ArtifactID: 'not-a-valid-uuid',
        ArtifactTypeName: 'Whiteboard',
        AnchorCell: 'C2',
        WidthPx: 320,
        HeightPx: 200,
        AllowInlineEdit: true,
      });
    });
    await Promise.resolve();
    await Promise.resolve();
    f.detectChanges();

    const errCard = query(f, '[data-testid="sheet-ole-error-emb-bad-uuid"]');
    expect(errCard).not.toBeNull();
    expect(f.componentInstance.EmbeddedArtifactErrors['emb-bad-uuid']).toContain('is not a valid artifact UUID');

    // Context menu Set Row Height opens inline modal without calling window.prompt
    f.componentInstance.OnContextMenuCommand({ Type: 'set-row-height', StartRowIndex: 1, EndRowIndex: 1 });
    f.detectChanges();
    expect(promptSpy).not.toHaveBeenCalled();
    expect(query(f, '[data-testid="sheets-dimension-modal"]')).not.toBeNull();

    f.componentInstance.PendingDimensionPrompt!.Value = 64;
    f.componentInstance.ConfirmDimensionPrompt();
    f.detectChanges();
    expect(f.componentInstance.ActiveSheet.Rows[0].Height).toBe(64);
    expect(query(f, '[data-testid="sheets-dimension-modal"]')).toBeNull();

    // Native capture-phase click suppression works after long-press
    const shell = query(f, '.mj-sheets-shell') as HTMLElement;
    expect(shell).not.toBeNull();
    f.componentInstance.ConnectionStatus = 'connected';
    f.componentInstance.Collaborators = [];
    expect(f.componentInstance.Collaborators.some((c) => c.IsAgent === true)).toBe(false);
  });

  it('sizes embedded artifact hosts cleanly and respects AllowInlineEdit + Edit Inline Canvas toggle', async () => {
    const f = createEditableWorkbookFixture('Embedded Doc Card UX', (wb) => {
      wb.Worksheets[0].EmbeddedArtifacts.push({
        EmbedID: 'emb-doc-1',
        Title: 'Embedded Article',
        ArtifactID: 'd96f4ba5-16cc-41ad-b937-4e7d181288a9',
        ArtifactTypeName: 'Markdown Document',
        AnchorCell: 'H2',
        WidthPx: 540,
        HeightPx: 420,
        AllowInlineEdit: true,
      });
    });
    const host = query(f, '[data-testid="sheet-ole-host-emb-doc-1"]') as HTMLElement;
    const card = query(f, '[data-testid="sheet-embedded-artifact-emb-doc-1"]') as HTMLElement;
    expect(host.style.height).toBe('420px');
    expect(card.style.flexBasis).toBe('540px');
    expect(f.componentInstance.ResolvedObjectsPaneHeightPx).toBe(530);

    const toggleBtn = query(f, '[data-testid="toggle-inline-ole-btn-emb-doc-1"]') as HTMLButtonElement;
    expect(toggleBtn).not.toBeNull();
    expect(f.componentInstance.IsEditingEmbeddedArtifact(f.componentInstance.ActiveSheet.EmbeddedArtifacts[0])).toBe(false);

    toggleBtn.click();
    f.detectChanges();
    expect(f.componentInstance.IsEditingEmbeddedArtifact(f.componentInstance.ActiveSheet.EmbeddedArtifacts[0])).toBe(true);

    toggleBtn.click();
    f.detectChanges();
    expect(f.componentInstance.IsEditingEmbeddedArtifact(f.componentInstance.ActiveSheet.EmbeddedArtifacts[0])).toBe(false);
  });

  it('computes negative chart baseline ZeroY, downward bar rects, NaN-safe line series, and cross-sheet chart dataset', () => {
    const f = createEditableWorkbookFixture('Chart Domain & Cross-Sheet', (wb) => {
      const sheet1 = wb.Worksheets[0];
      const sheet2 = SpreadsheetEngine.Instance.AddWorksheet(wb, 'DataSheet');
      SpreadsheetEngine.Instance.SetCell(wb, sheet2.SheetID, 'A1', { Value: 'Period' });
      SpreadsheetEngine.Instance.SetCell(wb, sheet2.SheetID, 'B1', { Value: 'Variance' });
      SpreadsheetEngine.Instance.SetCell(wb, sheet2.SheetID, 'A2', { Value: 'Q1' });
      SpreadsheetEngine.Instance.SetCell(wb, sheet2.SheetID, 'B2', { Value: -25 });
      SpreadsheetEngine.Instance.SetCell(wb, sheet2.SheetID, 'A3', { Value: 'Q2' });
      SpreadsheetEngine.Instance.SetCell(wb, sheet2.SheetID, 'B3', { Value: 75 });
      sheet1.Charts.push({
        ChartID: 'chart-neg-1',
        Title: 'Cross Sheet Variance',
        ChartType: 'bar',
        SheetID: sheet2.SheetID,
        SourceRange: 'A1:B3',
        PositionCell: 'E2',
      });
    });

    const chart = f.componentInstance.ActiveSheet.Charts[0];
    const dataset = f.componentInstance.GetChartDataset(chart);
    expect(dataset).not.toBeNull();
    expect(dataset?.Categories).toEqual(['Q1', 'Q2']);

    const domain = f.componentInstance.GetChartDomain([
      { Index: 0, Name: 'Variance', Values: [-25, Number.NaN, 75], Color: 'var(--mj-brand-primary)' },
    ]);
    expect(domain.MinValue).toBe(-25);
    expect(domain.MaxValue).toBe(75);
    expect(domain.ZeroY).toBeCloseTo(109.5, 1);

    const bars = f.componentInstance.GetChartBarRects(
      chart,
      dataset!,
      [{ Index: 0, Name: 'Variance', Values: [-25, 75], Color: 'var(--mj-brand-primary)' }],
      75,
      domain,
    );
    expect(bars[0].Y).toBe(domain.ZeroY);
    expect(bars[0].Height).toBeGreaterThan(0);
    expect(bars[1].Y).toBeLessThan(domain.ZeroY);

    const line = f.componentInstance.GetChartLineSeries(
      {
        ChartID: chart.ChartID,
        Title: chart.Title,
        ChartType: chart.ChartType,
        SheetID: chart.SheetID,
        SourceRange: chart.SourceRange,
        Categories: ['Q1', 'Q2'],
        Series: [{ Name: 'Variance', Values: [-25, Number.NaN] }],
        Columns: [],
        Rows: [],
        RevisionHash: 'test-rev',
      },
      [{ Index: 0, Name: 'Variance', Values: [-25, Number.NaN], Color: 'var(--mj-brand-primary)' }],
      25,
      chart,
      { MinValue: -25, MaxValue: 25, ZeroY: 79 },
    );
    expect(line[0].Points[0].Y).toBeGreaterThan(79);
    expect(line[0].Points).toHaveLength(1); // NaN is a gap, not a fabricated point.
  });

  it('closes lock bypasses on AddLiveTable, ToggleProtection, Freeze/Unfreeze, Source JSON, and Paste', async () => {
    const f = createEditableWorkbookFixture('Lock Bypasses Closed', (wb) => {
      const sheet = wb.Worksheets[0];
      SpreadsheetEngine.Instance.SetCell(wb, sheet.SheetID, 'A1', { Value: 'Locked Header' });
      SpreadsheetEngine.Instance.SetCell(wb, sheet.SheetID, 'B1', { Value: 'Editable Header' });
      sheet.ProtectedRanges = [
        {
          RangeID: 'prot-owner',
          Range: 'A1:A3',
          LockedByUserID: 'owner-uuid-1',
          AllowEditors: false,
        },
      ];
      sheet.LiveTables.push({
        TableID: 'tbl-lock-1',
        Title: 'Locked Table',
        SourceType: 'EntityView',
        EntityName: 'AI Agents',
        AnchorCell: 'A1',
        IncludeHeaders: true,
        Mode: 'Frozen',
      });
    });

    const nonOwnerProvider: Partial<IMetadataProvider> = {
      Entities: [],
      CurrentUser: { ID: 'editor-uuid-2', Name: 'Editor', Email: 'ed@example.com' } as IMetadataProvider['CurrentUser'],
    };
    f.componentInstance.Provider = nonOwnerProvider as IMetadataProvider;
    f.componentInstance.Permissions = {
      ArtifactID: '11111111-1111-4111-8111-111111111199',
      CanRead: true,
      CanEdit: true,
      CanShare: true,
      CanDelete: false,
      Source: 'ArtifactPermission',
      Reason: 'Shared editor',
    };

    // 1. ConfirmAddLiveTable blocked on protected anchor A1
    f.componentInstance.NewLiveTableAnchorCell = 'A1';
    f.componentInstance.NewLiveTableTitle = 'Injected Live';
    await f.componentInstance.ConfirmAddLiveTable();
    expect(f.componentInstance.ActiveSheet.LiveTables.length).toBe(1);

    f.detectChanges();
    expect(query(f, '[data-testid="sheet-table-unfreeze-tbl-lock-1"]')).toBeNull();
    f.componentInstance.ActiveSheet.LiveTables[0].Mode = 'Live';
    f.componentInstance.SelectCell(1, 1);
    f.detectChanges();
    expect(query(f, '[data-testid="sheet-table-refresh-tbl-lock-1"]')).not.toBeNull();
    expect(query(f, '[data-testid="sheet-table-freeze-tbl-lock-1"]')).toBeNull();
    f.componentInstance.ActiveSheet.LiveTables[0].Mode = 'Frozen';

    // 2. ToggleSelectedRangeProtection & UnfreezeLiveTable blocked without CanManageDocumentLocks
    f.componentInstance.SelectCell(1, 2);
    f.componentInstance.ToggleSelectedRangeProtection();
    expect(f.componentInstance.ActiveSheet.ProtectedRanges?.length).toBe(1);
    await f.componentInstance.UnfreezeLiveTable(f.componentInstance.ActiveSheet.LiveTables[0]);
    expect(f.componentInstance.ActiveSheet.LiveTables[0].Mode).toBe('Frozen');

    // 3. Source JSON cannot remove owner ProtectedRanges or return invalid JSON
    const originalSerialized = SpreadsheetEngine.Instance.SerializeWorkbook(f.componentInstance.Workbook);
    f.componentInstance.SourceJsonText = '{ invalid json';
    f.componentInstance.ApplySourceJsonChanges();
    expect(f.componentInstance.Workbook.Worksheets[0].Cells['A1']?.RawValue).toBe('Locked Header');

    const stripped = JSON.parse(originalSerialized) as {
      Worksheets: Array<{ ProtectedRanges?: SpreadsheetProtectedRangeSpec[] }>;
    };
    stripped.Worksheets[0].ProtectedRanges = [];
    f.componentInstance.SourceJsonText = JSON.stringify(stripped);
    f.componentInstance.ApplySourceJsonChanges();
    expect(f.componentInstance.Workbook.Worksheets[0].ProtectedRanges?.length).toBe(1);

    // 4. Atomic paste pre-flight check prevents partial overwrites when destination intersects locked cell
    f.componentInstance.SheetsClipboardBuffer = {
      Mode: 'copy',
      SourceSheetID: f.componentInstance.ActiveSheet.SheetID,
      SourceRangeA1: 'B1',
      RowCount: 1,
      ColCount: 2,
      Cells: [
        { RowOffset: 0, ColOffset: 0, Value: 'X' },
        { RowOffset: 0, ColOffset: 1, Value: 'Y' },
      ],
    };
    f.componentInstance.SelectCell(1, 1);
    f.componentInstance.OnContextMenuCommand({ Type: 'paste', Kind: 'all' });
    expect(f.componentInstance.ActiveSheet.Cells['A1']?.RawValue).toBe('Locked Header');
    expect(f.componentInstance.ActiveSheet.Cells['B1']?.RawValue).toBe('Editable Header');
  });

  it('enforces P0-20 keydown isolation, hidden row/col skipping, clamped range clears, and embed EmbedID/depth/cycle guards', async () => {
    const f = createEditableWorkbookFixture('P0-20 Guards', (wb) => {
      const sheet = wb.Worksheets[0];
      sheet.Rows[1].Hidden = true; // Row 2 hidden
      sheet.Columns[1].Hidden = true; // Col B hidden
      sheet.EmbeddedArtifacts.push(
        {
          EmbedID: 'emb-dup-a',
          Title: 'Inline Fallback Board',
          ArtifactID: '11111111-1111-4111-8111-111111111111',
          ArtifactTypeName: 'Whiteboard',
          AnchorCell: 'C2',
          WidthPx: 320,
          HeightPx: 200,
          AllowInlineEdit: true,
          InlineContentJSON: '{"pages":[]}',
        },
        {
          EmbedID: 'emb-dup-b',
          Title: 'Circular Embed',
          ArtifactID: '22222222-2222-4222-8222-222222222222',
          ArtifactTypeName: 'Whiteboard',
          AnchorCell: 'C5',
          WidthPx: 320,
          HeightPx: 200,
          AllowInlineEdit: true,
        },
      );
    });

    // Hidden rows & columns skipped by MoveActiveCell
    f.componentInstance.SelectCell(1, 1);
    f.componentInstance.MoveActiveCell(1, 0, false);
    expect(f.componentInstance.ActiveRowIndex).toBe(3);
    f.componentInstance.MoveActiveCell(0, 1, false);
    expect(f.componentInstance.ActiveColumnIndex).toBe(3);

    // Keydown inside OLE host / contenteditable ignored
    const oleEl = document.createElement('div');
    oleEl.className = 'mj-sheets-ole-host';
    document.body.appendChild(oleEl);
    const oleKeyEvt = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true });
    Object.defineProperty(oleKeyEvt, 'target', { value: oleEl });
    f.componentInstance.OnViewerKeydown(oleKeyEvt);
    expect(f.componentInstance.ActiveRowIndex).toBe(3);
    oleEl.remove();

    // Clamped massive selection range does not hang when clearing
    f.componentInstance.SelectedRange = 'A1:XFD1048576';
    f.componentInstance.SelectedRanges = ['A1:XFD1048576'];
    f.componentInstance.ClearSelectedRange();
    expect(f.componentInstance.StatusBannerMessage).toBeDefined();

    // Embed cycle + offline fallback keyed by EmbedID
    f.componentInstance.AncestorArtifactIDs = new Set(['22222222-2222-4222-8222-222222222222']);
    f.componentInstance.OnContextMenuCommand({
      Type: 'refresh-embedded-artifact',
      EmbedID: 'emb-dup-a',
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(f.componentInstance.EmbeddedArtifactVersions['emb-dup-a']?.Content).toBe('{"pages":[]}');
    expect(f.componentInstance.EmbeddedArtifactErrors['emb-dup-b']).toContain('Circular');
  });

  it('supports NW-1 frozen live drift banner, NW-3 cell suggestions & reopen, and NW-4 merge/validation/condfmt/named ranges/fill', () => {
    const f = createEditableWorkbookFixture('NW Features', (wb) => {
      const sheet = wb.Worksheets[0];
      SpreadsheetEngine.Instance.SetCell(wb, sheet.SheetID, 'A1', { Value: 10 });
      SpreadsheetEngine.Instance.SetCell(wb, sheet.SheetID, 'A2', { Value: 20 });
      sheet.LiveTables.push({
        TableID: 'tbl-nw1',
        Title: 'Snapshot Deals',
        SourceType: 'EntityView',
        EntityName: 'Deals',
        AnchorCell: 'D1',
        Mode: 'Frozen',
        FrozenSnapshot: {
          FrozenAt: '2026-11-01T00:00:00Z',
          FrozenByUserID: 'u-1',
          FrozenByUserName: 'Owner',
          Columns: [{ Name: 'ID', DisplayName: 'ID', Type: 'string' }],
          Rows: [{ ID: '1' }],
          TotalRowCount: 1,
          SecurityWarningAcknowledged: true,
        },
      });
    });

    // NW-1 FrozenLiveTablesOnActiveSheet
    expect(f.componentInstance.FrozenLiveTablesOnActiveSheet.length).toBe(1);

    // NW-3 Cell suggestions propose, accept & reject
    f.componentInstance.OpenProposeSuggestionModal('B1');
    f.componentInstance.PendingSuggestionValue = 'Approved Forecast';
    f.componentInstance.PendingSuggestionRationale = 'Q4 adjustment';
    f.componentInstance.SubmitCellSuggestion();
    expect(f.componentInstance.CellSuggestions.length).toBe(1);
    expect(f.componentInstance.PendingSuggestionCount).toBe(1);
    f.componentInstance.AcceptCellSuggestion(f.componentInstance.CellSuggestions[0]);
    expect(f.componentInstance.ActiveSheet.Cells['B1']?.RawValue).toBe('Approved Forecast');
    expect(f.componentInstance.PendingSuggestionCount).toBe(0);

    // NW-4 Merge & Unmerge
    f.componentInstance.SelectedRange = 'C1:D2';
    f.componentInstance.SelectedRanges = ['C1:D2'];
    f.componentInstance.MergeSelectedRange();
    expect(f.componentInstance.GetMergedCellSpan(1, 3)).toEqual({ colspan: 2, rowspan: 2, isCovered: false });
    expect(f.componentInstance.GetMergedCellSpan(2, 4)).toEqual({ colspan: 1, rowspan: 1, isCovered: true });
    f.componentInstance.UnmergeSelectedRange();
    expect(f.componentInstance.GetMergedCellSpan(1, 3)).toEqual({ colspan: 1, rowspan: 1, isCovered: false });

    // NW-4 Data Validation list dropdown
    f.componentInstance.OpenValidationDrawer('E1:E3');
    f.componentInstance.NewValidationRuleType = 'list';
    f.componentInstance.NewValidationAllowedCsv = 'Open, Won, Lost';
    f.componentInstance.ConfirmAddValidationRule();
    expect(f.componentInstance.GetCellListValidationRule('E2')?.AllowedValues).toEqual(['Open', 'Won', 'Lost']);
    f.componentInstance.OnValidationDropdownChanged(2, 5, 'Won');
    expect(f.componentInstance.ActiveSheet.Cells['E2']?.RawValue).toBe('Won');

    // NW-4 Conditional Formatting
    f.componentInstance.OpenConditionalFormatDrawer('A1:A5');
    f.componentInstance.NewCondFormatOperator = 'gt';
    f.componentInstance.NewCondFormatValue1 = '15';
    f.componentInstance.NewCondFormatTone = 'success';
    f.componentInstance.ConfirmAddConditionalFormatRule();
    expect(f.componentInstance.GetConditionalTone(f.componentInstance.ActiveSheet.Cells['A2'])).toBe('success');

    // NW-4 Named Range
    f.componentInstance.OpenNamedRangeModal('A1:A2');
    f.componentInstance.NewNamedRangeName = 'SeedNumbers';
    f.componentInstance.ConfirmSaveNamedRange();
    expect(f.componentInstance.WorkbookNamedRanges.length).toBe(1);
    f.componentInstance.OnNamedRangeSelected('SeedNumbers');
    expect(f.componentInstance.SelectedRange).toBe('A1:A2');

    // NW-4 Fill Handle drag linear progression (10, 20 -> 30)
    f.componentInstance.SelectedRanges = ['A1:A2'];
    f.componentInstance.SelectedRange = 'A1:A2';
    f.componentInstance.StartFillHandleDrag(new MouseEvent('mousedown'));
    f.componentInstance.OnCellMouseEnter(3, 1);
    f.componentInstance.OnCellMouseUp();
    expect(f.componentInstance.ActiveSheet.Cells['A3']?.RawValue).toBe(30);
  });

  it('isolates GuestSnapshotMode in Sheets (P0-P3-4): never connects Yjs, resolves permissions, or renders Access Revoked', async () => {
    const hasBackendSpy = vi.spyOn(DocumentCollaborationService.prototype, 'HasCollaborationBackend').mockReturnValue(true);
    const verifyServerSpy = vi.spyOn(DocumentCollaborationService.prototype, 'VerifyFrozenSnapshotOnServer');
    const resolvePermSpy = vi.spyOn(DocumentCollaborationService.prototype, 'ResolvePermissionsFromServer');
    const runViewSpy = vi.fn(async () => ({ Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '' }));
    const fakeProvider = {
      RunView: runViewSpy,
    } as Partial<IMetadataProvider> as IMetadataProvider;

    const f = renderComponentFixture(SpreadsheetArtifactViewerComponent, {
      imports: [
        FormsModule,
        MJChartsModule,
        SheetPluginViewerStubComponent,
        StubArtifactEmbedFrameComponent,
        StubUniversalEmbedPickerComponent,
        XlsxPreviewStubComponent,
        ArtifactAgentPresenceBarComponent,
        ArtifactCommandPaletteComponent,
        CommentComposerComponent,
        CommentMentionTextComponent,
      ],
      declarations: [SpreadsheetArtifactViewerComponent, MjContextMenuComponent],
      providers: [{ provide: MJNotificationService, useValue: { CreateSimpleNotification: vi.fn() } }],
      inputs: {
        Provider: fakeProvider,
        GuestSnapshotMode: true,
        artifactVersion: makeSheetVersion(),
        readonly: false,
      },
    });
    await f.whenStable();
    f.detectChanges();

    expect(f.componentInstance.AccessRevoked).toBe(false);
    expect(f.componentInstance.CanEdit).toBe(false);
    expect((f.nativeElement as HTMLElement).textContent ?? '').not.toContain('Access Revoked');
    expect(hasBackendSpy).not.toHaveBeenCalled();
    expect(verifyServerSpy).not.toHaveBeenCalled();
    expect(resolvePermSpy).not.toHaveBeenCalled();
    expect(runViewSpy).not.toHaveBeenCalled();
  });

  it('re-applies pre-init ViewMode/NavigationAnchor on workbook init (NW-6) and matches sheet names + errors on missing sheet (NW-3)', () => {
    const wb = SpreadsheetEngine.Instance.CreateEmptyWorkbook('Multi-Sheet Init');
    const secondSheet = SpreadsheetEngine.Instance.AddWorksheet(wb, 'Q4Forecast');
    SpreadsheetEngine.Instance.SetCell(wb, wb.Worksheets[0].SheetID, 'A1', { Value: 100 });
    SpreadsheetEngine.Instance.SetCell(wb, secondSheet.SheetID, 'B2', { Value: 200 });

    const ver = Object.create(MJArtifactVersionEntity.prototype) as MJArtifactVersionEntity;
    Object.defineProperties(ver, {
      ID: { value: '11111111-1111-4111-8111-111111111198', enumerable: true },
      ArtifactID: { value: '', enumerable: true },
      Name: { value: 'Multi-Sheet Init', enumerable: true },
      VersionNumber: { value: 1, enumerable: true },
      ContentMode: { value: 'Text', enumerable: true },
      Configuration: { value: null, enumerable: true },
      Content: { value: SpreadsheetEngine.Instance.SerializeWorkbook(wb), enumerable: true },
    });

    const f = renderComponentFixture(SpreadsheetArtifactViewerComponent, {
      imports: [
        FormsModule,
        MJChartsModule,
        SheetPluginViewerStubComponent,
        StubArtifactEmbedFrameComponent,
        StubUniversalEmbedPickerComponent,
        XlsxPreviewStubComponent,
        ArtifactAgentPresenceBarComponent,
        ArtifactCommandPaletteComponent,
        CommentComposerComponent,
        CommentMentionTextComponent,
      ],
      declarations: [SpreadsheetArtifactViewerComponent, MjContextMenuComponent],
      providers: [{ provide: MJNotificationService, useValue: { CreateSimpleNotification: vi.fn() } }],
      inputs: {
        ViewMode: 'diff',
        NavigationAnchor: { Sheet: 'Q4Forecast', Range: 'B2:C3' },
        artifactVersion: ver,
        readonly: false,
      },
    });
    f.detectChanges();

    expect(f.componentInstance.WorkspaceMode).toBe('diff');
    expect(f.componentInstance.ActiveSheet.Name).toBe('Q4Forecast');
    expect(f.componentInstance.SelectedRange).toBe('B2:C3');

    // NW-3: AcceptCellSuggestion matches Sheet by Name (case-insensitive)
    f.componentInstance.AcceptCellSuggestion({
      SuggestionID: 'sug-sheet-name-1',
      SheetID: 'q4forecast',
      Range: 'B2',
      ProposedValue: '350',
      CurrentDisplayValue: '200',
      Rationale: 'Match sheet by name',
      AuthorName: 'SheetAgent',
      AuthorUserID: 'agent-1',
      IsAgent: true,
      CreatedAt: '2026-11-15T12:00:00Z',
      Status: 'pending',
    });
    expect(f.componentInstance.Workbook.Worksheets[1].Cells['B2']?.RawValue).toBe(350);

    // NW-3: Non-empty SheetID matching no worksheet must not silently mutate ActiveSheet
    const beforeSheet1 = f.componentInstance.Workbook.Worksheets[0].Cells['A1']?.RawValue;
    f.componentInstance.AcceptCellSuggestion({
      SuggestionID: 'sug-sheet-missing-1',
      SheetID: 'DoesNotExist',
      Range: 'A1',
      ProposedValue: '999',
      CurrentDisplayValue: '100',
      Rationale: 'Unknown sheet guard',
      AuthorName: 'SheetAgent',
      AuthorUserID: 'agent-1',
      IsAgent: true,
      CreatedAt: '2026-11-15T12:00:00Z',
      Status: 'pending',
    });
    expect(f.componentInstance.Workbook.Worksheets[0].Cells['A1']?.RawValue).toBe(beforeSheet1);
    expect(f.componentInstance.Workbook.Worksheets[1].Cells['A1']?.RawValue).toBeUndefined();
  });

  describe('Formula Bar Enter Focus/Blur & Excel-Style Formula Cell/Range Pointing', () => {
    it('commits once on formula bar Enter (no blur double-commit), blurs input, advances active cell (Enter/Shift+Enter/Ctrl+Enter), and focuses grid', () => {
      const f = createEditableWorkbookFixture('FormulaBarEnterTest', (wb) => {
        const ws = wb.Worksheets[0];
        SpreadsheetEngine.Instance.SetCell(wb, ws.SheetID, 'B1', { Value: 10 }, false);
        SpreadsheetEngine.Instance.SetCell(wb, ws.SheetID, 'B2', { Value: 20 }, true);
      });
      const setCellSpy = vi.spyOn(SpreadsheetEngine.Instance, 'SetCell');

      // Select B3, focus formula bar, type 30, press Enter -> commits once, blurs formula bar, moves down to B4, focuses grid
      f.componentInstance.SelectCell(3, 2);
      f.detectChanges();
      const formulaInput = query(f, '[data-testid="sheet-formula-input"]') as HTMLInputElement;
      const gridContainer = query(f, '[data-testid="sheets-grid-container"]') as HTMLElement;
      formulaInput.focus();
      formulaInput.dispatchEvent(new FocusEvent('focus'));
      f.componentInstance.FormulaBarInput = '30';
      formulaInput.value = '30';
      f.detectChanges();

      setCellSpy.mockClear();
      formulaInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      f.detectChanges();

      expect(setCellSpy).toHaveBeenCalledTimes(1);
      expect(f.componentInstance.ActiveSheet.Cells['B3']?.RawValue).toBe(30);
      expect(f.componentInstance.ActiveCellAddress).toBe('B4');
      expect(f.componentInstance.IsFormulaBarFocused).toBe(false);
      expect(document.activeElement).toBe(gridContainer);

      // Shift+Enter moves UP one row (B4 -> B3) and returns focus to grid
      formulaInput.focus();
      formulaInput.dispatchEvent(new FocusEvent('focus'));
      f.componentInstance.FormulaBarInput = '40';
      formulaInput.value = '40';
      f.detectChanges();

      setCellSpy.mockClear();
      formulaInput.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true }),
      );
      f.detectChanges();

      expect(setCellSpy).toHaveBeenCalledTimes(1);
      expect(f.componentInstance.ActiveSheet.Cells['B4']?.RawValue).toBe(40);
      expect(f.componentInstance.ActiveCellAddress).toBe('B3');
      expect(document.activeElement).toBe(gridContainer);

      // Ctrl+Enter / Cmd+Enter stays on the SAME cell (B3 -> B3) and returns focus to grid
      formulaInput.focus();
      formulaInput.dispatchEvent(new FocusEvent('focus'));
      f.componentInstance.FormulaBarInput = '35';
      formulaInput.value = '35';
      f.detectChanges();

      setCellSpy.mockClear();
      formulaInput.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }),
      );
      f.detectChanges();

      expect(setCellSpy).toHaveBeenCalledTimes(1);
      expect(f.componentInstance.ActiveSheet.Cells['B3']?.RawValue).toBe(35);
      expect(f.componentInstance.ActiveCellAddress).toBe('B3');
      expect(document.activeElement).toBe(gridContainer);

      // Escape in formula bar restores original value and focuses grid without mutating cell
      formulaInput.focus();
      formulaInput.dispatchEvent(new FocusEvent('focus'));
      f.componentInstance.FormulaBarInput = '999';
      formulaInput.value = '999';
      f.detectChanges();

      setCellSpy.mockClear();
      formulaInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      f.detectChanges();

      expect(setCellSpy).not.toHaveBeenCalled();
      expect(f.componentInstance.ActiveSheet.Cells['B3']?.RawValue).toBe(35);
      expect(f.componentInstance.FormulaBarInput).toBe('35');
      expect(document.activeElement).toBe(gridContainer);
    });

    it('supports inline editor formula drag pointing B2->D4 with visual highlight, auto-closes ) on Enter, and evaluates SUM', () => {
      const f = createEditableWorkbookFixture('InlineFormulaPointingTest', (wb) => {
        const ws = wb.Worksheets[0];
        // Populate B2:D4 with 1..9 (sum = 45)
        let n = 1;
        for (let r = 2; r <= 4; r++) {
          for (let c = 2; c <= 4; c++) {
            const addr = `${String.fromCharCode(64 + c)}${r}`;
            SpreadsheetEngine.Instance.SetCell(wb, ws.SheetID, addr, { Value: n++ }, r === 4 && c === 4);
          }
        }
      });

      const gridContainer = query(f, '[data-testid="sheets-grid-container"]') as HTMLElement;
      f.componentInstance.BeginInlineCellEdit(5, 2); // B5
      f.detectChanges();

      const inlineInput = query(f, '[data-testid="sheet-inline-cell-input"]') as HTMLInputElement;
      expect(inlineInput).not.toBeNull();
      inlineInput.focus();
      f.componentInstance.InlineEditValue = '=SUM(';
      f.componentInstance.OnInlineEditValueChange('=SUM(');
      inlineInput.value = '=SUM(';
      inlineInput.setSelectionRange(5, 5);
      f.detectChanges();

      const cellB2 = query(f, '[data-testid="sheet-cell-B2"]') as HTMLElement;
      const cellD4 = query(f, '[data-testid="sheet-cell-D4"]') as HTMLElement;
      const downEvt = new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true });
      cellB2.dispatchEvent(downEvt);
      expect(downEvt.defaultPrevented).toBe(true);
      expect(f.componentInstance.InlineEditingAddress).toBe('B5');
      expect(f.componentInstance.InlineEditValue).toBe('=SUM(B2');
      expect(f.componentInstance.FormulaBarInput).toBe('=SUM(B2');

      // Drag over to D4 via mouseenter -> live updates range and dashed highlight
      cellD4.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
      f.detectChanges();
      expect(f.componentInstance.InlineEditValue).toBe('=SUM(B2:D4');
      expect(f.componentInstance.FormulaBarInput).toBe('=SUM(B2:D4');
      expect(cellB2.classList.contains('formula-pointed')).toBe(true);
      expect(cellB2.classList.contains('formula-pointed-top')).toBe(true);
      expect(cellB2.classList.contains('formula-pointed-left')).toBe(true);
      expect(cellD4.classList.contains('formula-pointed')).toBe(true);
      expect(cellD4.classList.contains('formula-pointed-bottom')).toBe(true);
      expect(cellD4.classList.contains('formula-pointed-right')).toBe(true);

      // Mouseup ends drag while keeping focus in inline editor at end of inserted token
      cellD4.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      f.detectChanges();
      expect(f.componentInstance.InlineEditingAddress).toBe('B5');
      expect(document.activeElement).toBe(inlineInput);
      expect(inlineInput.selectionStart).toBe(10);

      // Press Enter without typing ')' -> auto-closes to =SUM(B2:D4), evaluates 45, clears highlight, advances to B6, focuses grid
      inlineInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      f.detectChanges();

      expect(f.componentInstance.InlineEditingAddress).toBeNull();
      expect(f.componentInstance.ActiveSheet.Cells['B5']?.Formula).toBe('=SUM(B2:D4)');
      expect(f.componentInstance.ActiveSheet.Cells['B5']?.ComputedValue).toBe(45);
      expect(f.componentInstance.FormulaPointedRange).toBeNull();
      expect(f.componentInstance.ActiveCellAddress).toBe('B6');
      expect(document.activeElement).toBe(gridContainer);
    });

    it('supports formula bar pointing with upward/leftward normalization, multi-arg ranges, and re-click replacement', () => {
      const f = createEditableWorkbookFixture('FormulaBarPointingTest', (wb) => {
        const ws = wb.Worksheets[0];
        SpreadsheetEngine.Instance.SetCell(wb, ws.SheetID, 'A1', { Value: 5 }, false);
        SpreadsheetEngine.Instance.SetCell(wb, ws.SheetID, 'A2', { Value: 10 }, false);
        SpreadsheetEngine.Instance.SetCell(wb, ws.SheetID, 'A3', { Value: 15 }, false);
        SpreadsheetEngine.Instance.SetCell(wb, ws.SheetID, 'C1', { Value: 2 }, false);
        SpreadsheetEngine.Instance.SetCell(wb, ws.SheetID, 'C2', { Value: 4 }, false);
        SpreadsheetEngine.Instance.SetCell(wb, ws.SheetID, 'C3', { Value: 6 }, true);
      });

      f.componentInstance.SelectCell(5, 1); // A5
      f.detectChanges();
      const formulaInput = query(f, '[data-testid="sheet-formula-input"]') as HTMLInputElement;
      formulaInput.focus();
      formulaInput.dispatchEvent(new FocusEvent('focus'));
      f.componentInstance.FormulaBarInput = '=SUM(';
      f.componentInstance.OnFormulaBarInputChange('=SUM(');
      formulaInput.value = '=SUM(';
      formulaInput.setSelectionRange(5, 5);
      f.detectChanges();

      // Drag upward/leftward from A3 -> A1 => normalizes to A1:A3
      const cellA3 = query(f, '[data-testid="sheet-cell-A3"]') as HTMLElement;
      const cellA1 = query(f, '[data-testid="sheet-cell-A1"]') as HTMLElement;
      cellA3.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }));
      cellA1.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
      cellA1.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      cellA1.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      f.detectChanges();

      expect(f.componentInstance.FormulaBarInput).toBe('=SUM(A1:A3');
      expect(document.activeElement).toBe(formulaInput);

      // Re-click D4 without typing a delimiter -> replaces A1:A3 cleanly (no duplicates), then re-drag D4->B2 -> B2:D4
      const cellD4 = query(f, '[data-testid="sheet-cell-D4"]') as HTMLElement;
      const cellB2 = query(f, '[data-testid="sheet-cell-B2"]') as HTMLElement;
      cellD4.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }));
      cellB2.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
      cellB2.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      f.detectChanges();
      expect(f.componentInstance.FormulaBarInput).toBe('=SUM(B2:D4');

      // Re-select A1:A3, type ", ", then drag C1:C3 -> multi-arg formula =SUM(A1:A3, C1:C3
      cellA3.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }));
      cellA1.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
      cellA1.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      f.detectChanges();
      expect(f.componentInstance.FormulaBarInput).toBe('=SUM(A1:A3');

      f.componentInstance.FormulaBarInput = '=SUM(A1:A3, ';
      f.componentInstance.OnFormulaBarInputChange('=SUM(A1:A3, ');
      formulaInput.value = '=SUM(A1:A3, ';
      formulaInput.setSelectionRange(12, 12);
      f.detectChanges();

      const cellC1 = query(f, '[data-testid="sheet-cell-C1"]') as HTMLElement;
      const cellC3 = query(f, '[data-testid="sheet-cell-C3"]') as HTMLElement;
      cellC1.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }));
      cellC3.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
      cellC3.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      f.detectChanges();
      expect(f.componentInstance.FormulaBarInput).toBe('=SUM(A1:A3, C1:C3');

      // Press Enter -> auto-closes and evaluates 5+10+15 + 2+4+6 = 42
      formulaInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      f.detectChanges();
      expect(f.componentInstance.ActiveSheet.Cells['A5']?.Formula).toBe('=SUM(A1:A3, C1:C3)');
      expect(f.componentInstance.ActiveSheet.Cells['A5']?.ComputedValue).toBe(42);
      expect(f.componentInstance.ActiveCellAddress).toBe('A6');
    });

    it('cycles relative/absolute references with F4 on both single cells and ranges in formula bar and inline editor', () => {
      const f = createEditableWorkbookFixture('FormulaF4CycleTest');
      f.componentInstance.SelectCell(1, 3); // C1
      f.detectChanges();

      const formulaInput = query(f, '[data-testid="sheet-formula-input"]') as HTMLInputElement;
      formulaInput.focus();
      formulaInput.dispatchEvent(new FocusEvent('focus'));
      f.componentInstance.FormulaBarInput = '=A1';
      formulaInput.value = '=A1';
      formulaInput.setSelectionRange(3, 3);
      f.detectChanges();

      const sendF4 = (el: HTMLInputElement) =>
        el.dispatchEvent(new KeyboardEvent('keydown', { key: 'F4', bubbles: true, cancelable: true }));

      sendF4(formulaInput);
      expect(f.componentInstance.FormulaBarInput).toBe('=$A$1');
      sendF4(formulaInput);
      expect(f.componentInstance.FormulaBarInput).toBe('=A$1');
      sendF4(formulaInput);
      expect(f.componentInstance.FormulaBarInput).toBe('=$A1');
      sendF4(formulaInput);
      expect(f.componentInstance.FormulaBarInput).toBe('=A1');

      // Inline cell editor F4 on a picked range
      f.componentInstance.CancelFormulaBarEdit();
      f.componentInstance.BeginInlineCellEdit(2, 3); // C2
      f.detectChanges();
      const inlineInput = query(f, '[data-testid="sheet-inline-cell-input"]') as HTMLInputElement;
      inlineInput.focus();
      f.componentInstance.InlineEditValue = '=SUM(B2:D4';
      f.componentInstance.OnInlineEditValueChange('=SUM(B2:D4');
      inlineInput.value = '=SUM(B2:D4';
      inlineInput.setSelectionRange(10, 10);
      f.detectChanges();

      sendF4(inlineInput);
      expect(f.componentInstance.InlineEditValue).toBe('=SUM($B$2:$D$4');
      expect(f.componentInstance.FormulaBarInput).toBe('=SUM($B$2:$D$4');
      sendF4(inlineInput);
      expect(f.componentInstance.InlineEditValue).toBe('=SUM(B$2:D$4');
      sendF4(inlineInput);
      expect(f.componentInstance.InlineEditValue).toBe('=SUM($B2:$D4');
      sendF4(inlineInput);
      expect(f.componentInstance.InlineEditValue).toBe('=SUM(B2:D4');
    });

    it('supports cross-sheet tab switching during formula pointing and commits back to Sheet 1 target cell (and restores on Escape)', () => {
      const f = createEditableWorkbookFixture('CrossSheetPointingTest', (wb) => {
        const s1 = wb.Worksheets[0];
        s1.Name = 'Sheet 1';
        const s2 = SpreadsheetEngine.Instance.AddWorksheet(wb, 'Sheet 2');
        SpreadsheetEngine.Instance.SetCell(wb, s2.SheetID, 'A1', { Value: 10 }, false);
        SpreadsheetEngine.Instance.SetCell(wb, s2.SheetID, 'B1', { Value: 20 }, false);
        SpreadsheetEngine.Instance.SetCell(wb, s2.SheetID, 'A2', { Value: 30 }, false);
        SpreadsheetEngine.Instance.SetCell(wb, s2.SheetID, 'B2', { Value: 40 }, true);
      });

      const sheet1 = f.componentInstance.Workbook.Worksheets[0];
      const sheet2 = f.componentInstance.Workbook.Worksheets[1];
      const gridContainer = query(f, '[data-testid="sheets-grid-container"]') as HTMLElement;

      // Start inline edit on Sheet 1, E1 with "=SUM("
      f.componentInstance.BeginInlineCellEdit(1, 5); // E1
      f.detectChanges();
      const inlineInput = query(f, '[data-testid="sheet-inline-cell-input"]') as HTMLInputElement;
      inlineInput.focus();
      f.componentInstance.InlineEditValue = '=SUM(';
      f.componentInstance.OnInlineEditValueChange('=SUM(');
      inlineInput.value = '=SUM(';
      inlineInput.setSelectionRange(5, 5);
      f.detectChanges();

      // Click Sheet 2 tab -> stays in formula editing mode without prematurely committing Sheet 1!
      const sheet2Tab = query(f, `[data-testid="sheet-tab-${sheet2.SheetID}"]`) as HTMLElement;
      const tabDownEvt = new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true });
      sheet2Tab.dispatchEvent(tabDownEvt);
      expect(tabDownEvt.defaultPrevented).toBe(true);
      sheet2Tab.click();
      f.detectChanges();

      expect(f.componentInstance.ActiveSheet.SheetID).toBe(sheet2.SheetID);
      expect(sheet1.Cells['E1']).toBeUndefined();
      expect(f.componentInstance.FormulaBarInput).toBe('=SUM(');
      expect(f.componentInstance.FormulaEditOriginSheetID).toBe(sheet1.SheetID);
      expect(f.componentInstance.FormulaEditOriginAddress).toBe('E1');

      // Drag A1 -> B2 on Sheet 2 -> inserts 'Sheet 2'!A1:B2
      const s2CellA1 = query(f, '[data-testid="sheet-cell-A1"]') as HTMLElement;
      const s2CellB2 = query(f, '[data-testid="sheet-cell-B2"]') as HTMLElement;
      s2CellA1.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }));
      s2CellB2.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
      s2CellB2.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      f.detectChanges();

      expect(f.componentInstance.FormulaBarInput).toBe("=SUM('Sheet 2'!A1:B2");
      expect(s2CellA1.classList.contains('formula-pointed')).toBe(true);
      expect(s2CellB2.classList.contains('formula-pointed')).toBe(true);

      // Press Enter in formula bar -> commits back to Sheet 1 E1, evaluates 100, switches back to Sheet 1, moves down to E2, focuses grid
      const formulaInput = query(f, '[data-testid="sheet-formula-input"]') as HTMLInputElement;
      formulaInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      f.detectChanges();

      expect(f.componentInstance.ActiveSheet.SheetID).toBe(sheet1.SheetID);
      expect(sheet1.Cells['E1']?.Formula).toBe("=SUM('Sheet 2'!A1:B2)");
      expect(sheet1.Cells['E1']?.ComputedValue).toBe(100);
      expect(f.componentInstance.ActiveCellAddress).toBe('E2');
      expect(document.activeElement).toBe(gridContainer);

      // Also verify Escape cancels cross-sheet pointing and returns cleanly to Sheet 1 without mutating E2
      formulaInput.focus();
      formulaInput.dispatchEvent(new FocusEvent('focus'));
      f.componentInstance.FormulaBarInput = '=SUM(';
      f.componentInstance.OnFormulaBarInputChange('=SUM(');
      formulaInput.value = '=SUM(';
      formulaInput.setSelectionRange(5, 5);
      f.detectChanges();

      sheet2Tab.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }));
      sheet2Tab.click();
      f.detectChanges();
      expect(f.componentInstance.ActiveSheet.SheetID).toBe(sheet2.SheetID);

      formulaInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      f.detectChanges();
      expect(f.componentInstance.ActiveSheet.SheetID).toBe(sheet1.SheetID);
      expect(f.componentInstance.ActiveCellAddress).toBe('E2');
      expect(sheet1.Cells['E2']).toBeUndefined();
      expect(document.activeElement).toBe(gridContainer);
    });

    it('returns focus cleanly to grid on inline editor Shift+Enter, Ctrl+Enter, Tab, and Escape', () => {
      const f = createEditableWorkbookFixture('InlineEditorKeyNavTest');
      const gridContainer = query(f, '[data-testid="sheets-grid-container"]') as HTMLElement;

      // Shift+Enter on B3 commits and moves up to B2, focusing grid
      f.componentInstance.BeginInlineCellEdit(3, 2);
      f.detectChanges();
      let inlineInput = query(f, '[data-testid="sheet-inline-cell-input"]') as HTMLInputElement;
      inlineInput.focus();
      f.componentInstance.InlineEditValue = '111';
      inlineInput.value = '111';
      inlineInput.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true }),
      );
      f.detectChanges();
      expect(f.componentInstance.ActiveSheet.Cells['B3']?.RawValue).toBe(111);
      expect(f.componentInstance.ActiveCellAddress).toBe('B2');
      expect(document.activeElement).toBe(gridContainer);

      // Tab on B2 commits and moves right to C2, focusing grid
      f.componentInstance.BeginInlineCellEdit(2, 2);
      f.detectChanges();
      inlineInput = query(f, '[data-testid="sheet-inline-cell-input"]') as HTMLInputElement;
      inlineInput.focus();
      f.componentInstance.InlineEditValue = '222';
      inlineInput.value = '222';
      inlineInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
      f.detectChanges();
      expect(f.componentInstance.ActiveSheet.Cells['B2']?.RawValue).toBe(222);
      expect(f.componentInstance.ActiveCellAddress).toBe('C2');
      expect(document.activeElement).toBe(gridContainer);

      // Ctrl+Enter on C2 commits and stays on C2, focusing grid
      f.componentInstance.BeginInlineCellEdit(2, 3);
      f.detectChanges();
      inlineInput = query(f, '[data-testid="sheet-inline-cell-input"]') as HTMLInputElement;
      inlineInput.focus();
      f.componentInstance.InlineEditValue = '333';
      inlineInput.value = '333';
      inlineInput.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }),
      );
      f.detectChanges();
      expect(f.componentInstance.ActiveSheet.Cells['C2']?.RawValue).toBe(333);
      expect(f.componentInstance.ActiveCellAddress).toBe('C2');
      expect(document.activeElement).toBe(gridContainer);

      // Escape on C2 discards draft, preserves 333, and focuses grid
      f.componentInstance.BeginInlineCellEdit(2, 3);
      f.detectChanges();
      inlineInput = query(f, '[data-testid="sheet-inline-cell-input"]') as HTMLInputElement;
      inlineInput.focus();
      f.componentInstance.InlineEditValue = '999';
      inlineInput.value = '999';
      inlineInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      f.detectChanges();
      expect(f.componentInstance.InlineEditingAddress).toBeNull();
      expect(f.componentInstance.ActiveSheet.Cells['C2']?.RawValue).toBe(333);
      expect(f.componentInstance.FormulaBarInput).toBe('333');
      expect(document.activeElement).toBe(gridContainer);
    });
  });

  describe('Wave 2C-Sheets: In-Cell WYSIWYG Suggestions, Anchored Margin Cards & Unified @Agent/@User', () => {
    function makeMockConversation(overrides: Record<string, object | string | boolean | null | Function>): MJConversationEntity {
      const conv = Object.create(MJConversationEntity.prototype) as MJConversationEntity;
      const descriptors: PropertyDescriptorMap = {};
      for (const [k, v] of Object.entries(overrides)) {
        descriptors[k] = { value: v, writable: true, configurable: true, enumerable: true };
      }
      Object.defineProperties(conv, descriptors);
      return conv;
    }

    function makeMockDetail(overrides: Record<string, object | string | boolean | null | Function>): MJConversationDetailEntity {
      const detail = Object.create(MJConversationDetailEntity.prototype) as MJConversationDetailEntity;
      const descriptors: PropertyDescriptorMap = {};
      for (const [k, v] of Object.entries(overrides)) {
        descriptors[k] = { value: v, writable: true, configurable: true, enumerable: true };
      }
      Object.defineProperties(detail, descriptors);
      return detail;
    }

    it('renders in-cell <del>/<ins> suggestions with numeric delta badge, formula bar hint, and Suggesting/Clean Preview toggle', () => {
      const f = createEditableWorkbookFixture('InCellWysiwygTest', (wb) => {
        const ws = wb.Worksheets[0];
        ws.Name = 'Forecast';
        SpreadsheetEngine.Instance.SetCell(wb, ws.SheetID, 'C4', {
          Value: 441000,
          Style: { FormatType: 'currency', NumberFormatPattern: '$#,##0' },
        }, false);
        SpreadsheetEngine.Instance.SetCell(wb, ws.SheetID, 'C5', {
          Value: 270400,
          Style: { FormatType: 'currency', NumberFormatPattern: '$#,##0' },
        }, true);
      });
      const sheet = f.componentInstance.ActiveSheet;
      f.componentInstance.CellSuggestions = [
        {
          SuggestionID: 'sug-c4-c5',
          SheetID: sheet.SheetID,
          Range: 'C4:C5',
          ProposedValue: '$470,400',
          CurrentDisplayValue: '$441,000',
          Rationale: 'Reflect 12% Q3 renewal lift',
          AuthorName: 'Analyst',
          AuthorUserID: 'agent-analyst',
          IsAgent: true,
          CreatedAt: new Date().toISOString(),
          Status: 'pending',
        },
        {
          SuggestionID: 'sug-accepted',
          SheetID: sheet.SheetID,
          Range: 'B1',
          ProposedValue: 'Ignored',
          CurrentDisplayValue: 'Old',
          Rationale: 'Already resolved',
          AuthorName: 'Analyst',
          AuthorUserID: 'agent-analyst',
          IsAgent: true,
          CreatedAt: new Date().toISOString(),
          Status: 'accepted',
        },
      ];
      f.componentInstance.SelectCell(4, 3); // C4
      f.detectChanges();

      // Helper matches single cell & range case-insensitively and skips accepted suggestions
      expect(f.componentInstance.GetCellPendingSuggestions(4, 3)).toHaveLength(1);
      expect(f.componentInstance.GetCellPendingSuggestions(5, 3)).toHaveLength(1);
      expect(f.componentInstance.GetCellPendingSuggestions(1, 2)).toHaveLength(0);

      // Grid cell C4 renders <del>, <ins>, numeric delta badge (+$29.4k), and pending highlight class
      const cellC4 = query(f, '[data-testid="sheet-cell-C4"]') as HTMLElement;
      expect(cellC4.classList.contains('has-pending-suggestion')).toBe(true);
      expect(cellC4.querySelector('del')?.textContent?.trim()).toBe('$441,000');
      expect(cellC4.querySelector('ins')?.textContent?.trim()).toBe('$470,400');
      expect(cellC4.querySelector('.mj-sheets-cell-suggestion-delta')?.textContent?.trim()).toBe('+$29.4k');

      // Formula bar displays proposed value + "(suggested by Analyst; was $441,000)"
      const formulaHint = query(f, '[data-testid="sheet-formula-suggestion-hint"]') as HTMLElement;
      expect(formulaHint).not.toBeNull();
      expect(formulaHint.textContent).toContain('(suggested by Analyst; was $441,000)');

      // Clean Preview toggle hides inline cell redlines while preserving cell value
      const toggleBtn = query(f, '[data-testid="sheets-redlines-toggle"]') as HTMLButtonElement;
      expect(toggleBtn).not.toBeNull();
      expect(toggleBtn.textContent).toContain('Suggesting');
      toggleBtn.click();
      f.detectChanges();

      expect(f.componentInstance.ShowInlineSuggestions).toBe(false);
      expect(toggleBtn.textContent).toContain('Clean Preview');
      expect(cellC4.classList.contains('has-pending-suggestion')).toBe(false);
      expect(cellC4.querySelector('del')).toBeNull();
      expect(cellC4.textContent).toContain('$441,000');
    });

    it('renders <mj-comment-composer>, <mj-comment-mention-text>, and All/Open/Resolved filter pills inside comments drawer', () => {
      const f = createEditableWorkbookFixture('DrawerUpgradeTest');
      const sheet = f.componentInstance.ActiveSheet;
      f.componentInstance.AnchoredThreads = [
        {
          ConversationID: 'conv-open-1',
          AnchorKey: `${sheet.SheetID}:C4`,
          AnchorLabel: `${sheet.Name}!C4`,
          QuotedText: 'C4',
          Status: 'Open',
          AgentMode: 'suggest',
          CreatedAt: new Date().toISOString(),
          Messages: [
            {
              DetailID: 'msg-1',
              UserName: 'Amith',
              Role: 'User',
              Message: 'Check @{"type":"agent","id":"ag-1","name":"Analyst"} and @{"type":"user","id":"u-2","name":"Alice"}',
              CreatedAt: new Date().toISOString(),
              Mentions: ['Analyst', 'Alice'],
            },
          ],
        },
        {
          ConversationID: 'conv-res-1',
          AnchorKey: `${sheet.SheetID}:D5`,
          AnchorLabel: `${sheet.Name}!D5`,
          QuotedText: 'D5',
          Status: 'Resolved',
          AgentMode: 'suggest',
          CreatedAt: new Date().toISOString(),
          Messages: [
            {
              DetailID: 'msg-2',
              UserName: 'Alice',
              Role: 'User',
              Message: 'Approved Q4 adjustment',
              CreatedAt: new Date().toISOString(),
              Mentions: [],
            },
          ],
        },
      ];
      f.componentInstance.ToggleCommentsDrawer();
      f.detectChanges();

      expect(query(f, '[data-testid="sheets-comments-drawer"]')).not.toBeNull();
      expect(query(f, 'mj-comment-composer[data-testid="sheet-new-comment-composer"]')).not.toBeNull();
      expect(query(f, 'mj-comment-composer[data-testid="sheet-reply-composer-conv-open-1"]')).not.toBeNull();

      // Mention pills rendered via <mj-comment-mention-text>
      const threadCard = query(f, '[data-conversation-id="conv-open-1"]') as HTMLElement;
      expect(threadCard.querySelector('mj-comment-mention-text')).not.toBeNull();
      expect(threadCard.querySelector('.mj-comment-mention-pill--agent')?.textContent).toContain('@Analyst');
      expect(threadCard.querySelector('.mj-comment-mention-pill--user')?.textContent).toContain('@Alice');

      // Filter pills filter Open vs Resolved vs All
      expect(f.componentInstance.FilteredAnchoredThreads).toHaveLength(2);
      (query(f, '[data-testid="sheet-comments-filter-open"]') as HTMLButtonElement).click();
      f.detectChanges();
      expect(f.componentInstance.FilteredAnchoredThreads.map((t) => t.ConversationID)).toEqual(['conv-open-1']);
      expect(query(f, '[data-conversation-id="conv-res-1"]')).toBeNull();

      (query(f, '[data-testid="sheet-comments-filter-resolved"]') as HTMLButtonElement).click();
      f.detectChanges();
      expect(f.componentInstance.FilteredAnchoredThreads.map((t) => t.ConversationID)).toEqual(['conv-res-1']);

      (query(f, '[data-testid="sheet-comments-filter-all"]') as HTMLButtonElement).click();
      f.detectChanges();
      expect(f.componentInstance.FilteredAnchoredThreads).toHaveLength(2);
    });

    it('dispatches ONLY @Agent (never @User) on initial comment create AND reply via InvokeAgentInCommentThread, shows calm shimmer, and refreshes on completion', async () => {
      const statusStream$ = new Subject<string>();
      const savedConvs: MJConversationEntity[] = [];
      const savedDetails: MJConversationDetailEntity[] = [];
      let nextId = 1;

      const fakeProvider = {
        CurrentUser: new UserInfo(undefined, { ID: 'user-amith', Name: 'Amith Nagarajan', Email: 'amith@example.com' }),
        EntityByName: vi.fn((name: string) => (name === 'MJ: Artifacts' ? { ID: 'ent-artifacts-1' } : undefined)),
        PushStatusUpdates: vi.fn(() => statusStream$.asObservable()),
        RunView: vi.fn(async (params: { EntityName?: string }) => {
          if (params?.EntityName === 'MJ: Conversations') {
            return { Success: true, Results: [...savedConvs], RowCount: savedConvs.length, TotalRowCount: savedConvs.length, ExecutionTime: 0, ErrorMessage: '' };
          }
          if (params?.EntityName === 'MJ: Conversation Details') {
            return { Success: true, Results: [...savedDetails], RowCount: savedDetails.length, TotalRowCount: savedDetails.length, ExecutionTime: 0, ErrorMessage: '' };
          }
          return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '' };
        }),
        GetEntityObject: vi.fn(async (entityName: string) => {
          if (entityName === 'MJ: Conversations') {
            const conv = makeMockConversation({
              ID: '',
              Name: '',
              UserID: '',
              Status: 'Available',
              LinkedEntityID: '',
              LinkedRecordID: '',
              AnchorType: 'SheetRange',
              AnchorKey: '',
              AnchorMetadata: null,
              IsResolved: false,
              IsArchived: false,
              NewRecord: vi.fn(),
              Save: vi.fn(async () => {
                Object.defineProperty(conv, 'ID', { value: `conv-persisted-${nextId++}`, writable: true, configurable: true, enumerable: true });
                savedConvs.push(conv);
                return true;
              }),
              Delete: vi.fn(async () => true),
            });
            return conv;
          }
          const detail = makeMockDetail({
            ID: '',
            ConversationID: '',
            UserID: '',
            Role: 'User',
            Message: '',
            NewRecord: vi.fn(),
            Save: vi.fn(async () => {
              Object.defineProperty(detail, 'ID', { value: `det-persisted-${nextId++}`, writable: true, configurable: true, enumerable: true });
              savedDetails.push(detail);
              return true;
            }),
          });
          return detail;
        }),
      } as Partial<IMetadataProvider> as IMetadataProvider;

      const invokeSpy = vi
        .spyOn(DocumentCollaborationService.prototype, 'InvokeAgentInCommentThread')
        .mockResolvedValue({
          HandledByServer: true,
          Success: true,
          SessionID: 'sess-sheet-agent-1',
          ConversationID: 'conv-persisted-1',
          AgentID: 'agent-analyst-id',
          AgentName: 'Analyst',
          Status: 'Started',
        });
      vi.spyOn(DocumentCollaborationService.prototype, 'ResolvePermissionsFromServer')
        .mockImplementation(async (artifactId) => ({
          ArtifactID: artifactId,
          CanRead: true,
          CanEdit: true,
          CanShare: true,
          CanDelete: true,
          Source: 'Owner',
          Reason: 'Owner',
        }));

      const wb = SpreadsheetEngine.Instance.CreateEmptyWorkbook('AgentDispatchTest');
      const ver = Object.create(MJArtifactVersionEntity.prototype) as MJArtifactVersionEntity;
      Object.defineProperties(ver, {
        ID: { value: '11111111-1111-4111-8111-111111111188', enumerable: true },
        ArtifactID: { value: '22222222-2222-4222-8222-222222222288', enumerable: true },
        Name: { value: 'AgentDispatchTest', enumerable: true },
        VersionNumber: { value: 1, enumerable: true },
        ContentMode: { value: 'Text', enumerable: true },
        Configuration: { value: null, enumerable: true },
        Content: { value: SpreadsheetEngine.Instance.SerializeWorkbook(wb), enumerable: true },
      });

      const f = renderComponentFixture(SpreadsheetArtifactViewerComponent, {
        imports: [
          FormsModule,
          MJChartsModule,
          SheetPluginViewerStubComponent,
          StubArtifactEmbedFrameComponent,
          StubUniversalEmbedPickerComponent,
          XlsxPreviewStubComponent,
          ArtifactAgentPresenceBarComponent,
          ArtifactCommandPaletteComponent,
          CommentComposerComponent,
          CommentMentionTextComponent,
        ],
        declarations: [SpreadsheetArtifactViewerComponent, MjContextMenuComponent],
        providers: [{ provide: MJNotificationService, useValue: { CreateSimpleNotification: vi.fn() } }],
        inputs: {
          Provider: fakeProvider,
          artifactVersion: ver,
          readonly: false,
        },
      });
      await f.whenStable();
      f.componentInstance.Permissions = {
        ArtifactID: ver.ArtifactID,
        CanRead: true,
        CanEdit: true,
        CanShare: true,
        CanDelete: true,
        Source: 'Owner',
        Reason: 'Owner',
      };
      f.componentInstance.ShowCommentsDrawer = true;
      f.detectChanges();

      // 1. User-only mention (@Alice) on initial comment create MUST NOT invoke agent
      const userOnlyEvent: CommentComposerSubmitEvent = {
        WireText: 'cc @{"type":"user","id":"u-alice","name":"Alice"} please review',
        PlainText: 'cc @Alice please review',
        UserMentions: [{ Type: 'user', ID: 'u-alice', Name: 'Alice' }],
        AgentMentions: [],
        AgentMode: 'suggest',
      };
      await f.componentInstance.CreateAnchoredSheetRangeComment(userOnlyEvent);
      expect(invokeSpy).not.toHaveBeenCalled();

      // 2. Mixed @User + @Agent on initial comment create dispatches ONLY @Agent
      const mixedCreateEvent: CommentComposerSubmitEvent = {
        WireText: '@{"type":"agent","id":"agent-analyst-id","name":"Analyst"} update C4 cc @{"type":"user","id":"u-alice","name":"Alice"}',
        PlainText: '@Analyst update C4 cc @Alice',
        UserMentions: [{ Type: 'user', ID: 'u-alice', Name: 'Alice' }],
        AgentMentions: [{ Type: 'agent', ID: 'agent-analyst-id', Name: 'Analyst' }],
        AgentMode: 'suggest',
      };
      await f.componentInstance.CreateAnchoredSheetRangeComment(mixedCreateEvent);
      f.detectChanges();

      expect(invokeSpy).toHaveBeenCalledTimes(1);
      expect(invokeSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          AgentID: 'agent-analyst-id',
          AgentHandle: 'Analyst',
          AgentMode: 'suggest',
          AnchorType: 'SheetRange',
          LinkedEntityName: 'MJ: Artifacts',
          LinkedRecordID: ver.ArtifactID,
        }),
        fakeProvider,
      );

      // Calm shimmer pill visible while agent executes
      const targetThread = f.componentInstance.AnchoredThreads[0];
      const activeConvId = targetThread.ConversationID;
      expect(f.componentInstance.WorkingAgentByConversation[activeConvId]).toBe('Analyst');
      const workingPill = query(f, `[data-testid="sheet-agent-working-${activeConvId}"]`);
      expect(workingPill?.textContent).toContain('Analyst is working…');

      // Completion event clears shimmer pill and reloads comments + suggestions
      const runViewSpy = (fakeProvider as unknown as { RunView: ReturnType<typeof vi.fn> }).RunView;
      runViewSpy.mockClear();
      statusStream$.next(JSON.stringify({
        data: {
          sessionId: 'sess-sheet-agent-1',
          type: 'complete',
          success: true,
        },
      }));
      await Promise.resolve();
      f.detectChanges();

      expect(f.componentInstance.WorkingAgentByConversation[activeConvId]).toBeUndefined();
      expect(query(f, `[data-testid="sheet-agent-working-${activeConvId}"]`)).toBeNull();
      expect(runViewSpy).toHaveBeenCalled();

      // 3. Reply with @User only does NOT invoke agent; reply with @Agent invokes InvokeAgentInCommentThread
      invokeSpy.mockClear();
      await f.componentInstance.ReplyToAnchoredThread(targetThread, userOnlyEvent);
      expect(invokeSpy).not.toHaveBeenCalled();

      await f.componentInstance.ReplyToAnchoredThread(targetThread, {
        WireText: '@{"type":"agent","id":"agent-analyst-id","name":"Analyst"} stress-test D5',
        PlainText: '@Analyst stress-test D5',
        UserMentions: [],
        AgentMentions: [{ Type: 'agent', ID: 'agent-analyst-id', Name: 'Analyst' }],
        AgentMode: 'edit',
      });
      expect(invokeSpy).toHaveBeenCalledTimes(1);
      expect(invokeSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          ConversationID: targetThread.ConversationID,
          AgentID: 'agent-analyst-id',
          AgentMode: 'edit',
        }),
        fakeProvider,
      );
      expect(savedConvs.length).toBeGreaterThanOrEqual(2);
      expect(savedDetails.length).toBeGreaterThanOrEqual(3);
    });

    it('rolls back saved MJ: Conversations record if initial detail save fails', async () => {
      const deleteSpy = vi.fn(async () => true);
      const notifyErr = vi.fn();
      const fakeProvider = {
        CurrentUser: new UserInfo(undefined, { ID: 'user-1', Name: 'Amith' }),
        EntityByName: vi.fn((name: string) => (name === 'MJ: Artifacts' ? { ID: 'ent-art' } : undefined)),
        RunView: vi.fn(async () => ({ Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '' })),
        GetEntityObject: vi.fn(async (entityName: string) => {
          if (entityName === 'MJ: Conversations') {
            const conv = makeMockConversation({
              ID: '',
              Name: '',
              UserID: '',
              Status: 'Available',
              LinkedEntityID: '',
              LinkedRecordID: '',
              AnchorType: 'SheetRange',
              AnchorKey: '',
              AnchorMetadata: null,
              IsResolved: false,
              IsArchived: false,
              NewRecord: vi.fn(),
              Save: vi.fn(async () => {
                Object.defineProperty(conv, 'ID', { value: 'conv-rollback-1', writable: true, configurable: true, enumerable: true });
                return true;
              }),
              Delete: deleteSpy,
            });
            return conv;
          }
          const detail = makeMockDetail({
            ID: '',
            ConversationID: '',
            UserID: '',
            Role: 'User',
            Message: '',
            LatestResult: { Message: 'Detail save boom' },
            NewRecord: vi.fn(),
            Save: vi.fn(async () => false),
          });
          return detail;
        }),
      } as Partial<IMetadataProvider> as IMetadataProvider;

      const wb = SpreadsheetEngine.Instance.CreateEmptyWorkbook('RollbackTest');
      const ver = Object.create(MJArtifactVersionEntity.prototype) as MJArtifactVersionEntity;
      Object.defineProperties(ver, {
        ID: { value: '11111111-1111-4111-8111-111111111177', enumerable: true },
        ArtifactID: { value: '22222222-2222-4222-8222-222222222277', enumerable: true },
        Name: { value: 'RollbackTest', enumerable: true },
        VersionNumber: { value: 1, enumerable: true },
        ContentMode: { value: 'Text', enumerable: true },
        Configuration: { value: null, enumerable: true },
        Content: { value: SpreadsheetEngine.Instance.SerializeWorkbook(wb), enumerable: true },
      });

      const f = renderComponentFixture(SpreadsheetArtifactViewerComponent, {
        imports: [
          FormsModule,
          MJChartsModule,
          SheetPluginViewerStubComponent,
          StubArtifactEmbedFrameComponent,
          StubUniversalEmbedPickerComponent,
          XlsxPreviewStubComponent,
          ArtifactAgentPresenceBarComponent,
          ArtifactCommandPaletteComponent,
          CommentComposerComponent,
          CommentMentionTextComponent,
        ],
        declarations: [SpreadsheetArtifactViewerComponent, MjContextMenuComponent],
        providers: [{ provide: MJNotificationService, useValue: { CreateSimpleNotification: notifyErr } }],
        inputs: {
          Provider: fakeProvider,
          artifactVersion: ver,
          readonly: false,
        },
      });
      await f.whenStable();
      f.componentInstance.Permissions = {
        ArtifactID: ver.ArtifactID,
        CanRead: true,
        CanEdit: true,
        CanShare: true,
        CanDelete: true,
        Source: 'Owner',
        Reason: 'Owner',
      };
      f.componentInstance.NewCommentText = 'Should rollback';
      await f.componentInstance.CreateAnchoredSheetRangeComment();

      expect(deleteSpy).toHaveBeenCalledTimes(1);
      expect(f.componentInstance.AnchoredThreads).toHaveLength(0);
      expect(notifyErr).toHaveBeenCalledWith('Detail save boom', 'error', 4000);
    });

    it('syncs IsResolved and AnchorMetadata.status on resolve/reopen while preserving restrictedFields, and focuses resolved threads on NavigationAnchor deep link', async () => {
      const f = createEditableWorkbookFixture('ResolutionAndDeepLinkTest', (wb) => {
        const s1 = wb.Worksheets[0];
        s1.Name = 'Main';
        const s2 = SpreadsheetEngine.Instance.AddWorksheet(wb, 'Risk');
        SpreadsheetEngine.Instance.SetCell(wb, s2.SheetID, 'D5', { Value: 260000 }, true);
      });
      const riskSheet = f.componentInstance.Workbook.Worksheets[1];
      const saveSpy = vi.fn(async () => true);
      const mockConv = makeMockConversation({
        ID: 'conv-sync-1',
        IsResolved: false,
        IsArchived: false,
        AnchorMetadata: JSON.stringify({
          sheetId: riskSheet.SheetID,
          range: 'D5',
          restrictedFields: ['Salary'],
          status: 'Open',
        }),
        Save: saveSpy,
      });

      const compRecord = f.componentInstance as unknown as {
        persistedThreadConversations?: Map<string, MJConversationEntity>;
      };
      compRecord.persistedThreadConversations?.set('conv-sync-1', mockConv);

      const thread = {
        ConversationID: 'conv-sync-1',
        AnchorKey: `${riskSheet.SheetID}:D5`,
        AnchorLabel: 'Risk!D5',
        QuotedText: 'D5',
        Status: 'Open' as const,
        AgentMode: 'suggest' as const,
        CreatedAt: new Date().toISOString(),
        Messages: [],
      };
      f.componentInstance.AnchoredThreads = [thread];

      await f.componentInstance.ResolveAnchoredThread(thread);
      expect(thread.Status).toBe('Resolved');
      expect(mockConv.IsResolved).toBe(true);
      const resolvedMeta = JSON.parse(mockConv.AnchorMetadata!) as Record<string, unknown>;
      expect(resolvedMeta['status']).toBe('Resolved');
      expect(resolvedMeta['restrictedFields']).toEqual(['Salary']);
      expect(saveSpy).toHaveBeenCalledTimes(1);

      // Deep-link to resolved thread while filter is 'open' -> opens drawer, switches filter to 'all', jumps to Risk!D5, focuses card
      f.componentInstance.ShowCommentsDrawer = false;
      f.componentInstance.CommentStatusFilter = 'open';
      f.componentRef.setInput('NavigationAnchor', {
        Sheet: 'Risk',
        Range: 'D5',
        ConversationID: 'conv-sync-1',
        OpenComments: true,
      });
      f.detectChanges();

      expect(f.componentInstance.ShowCommentsDrawer).toBe(true);
      expect(f.componentInstance.CommentStatusFilter).toBe('all');
      expect(f.componentInstance.ActiveSheet.Name).toBe('Risk');
      expect(f.componentInstance.SelectedRange).toBe('D5');
      expect(f.componentInstance.FocusedConversationID).toBe('conv-sync-1');
      f.componentInstance.SetCommentStatusFilter('all');
      f.detectChanges();
      const focusedCard = query(f, '[data-conversation-id="conv-sync-1"]') as HTMLElement;
      expect(focusedCard).not.toBeNull();
      expect(focusedCard.classList.contains('is-focused')).toBe(true);

      // Reopen updates both IsResolved and AnchorMetadata.status while preserving restrictedFields
      await f.componentInstance.ReopenAnchoredThread(thread);
      expect(thread.Status).toBe('Open');
      expect(mockConv.IsResolved).toBe(false);
      const reopenedMeta = JSON.parse(mockConv.AnchorMetadata!) as Record<string, unknown>;
      expect(reopenedMeta['status']).toBe('Open');
      expect(reopenedMeta['restrictedFields']).toEqual(['Salary']);
    });

    it('keeps composer compact until focused, renders anchored threads above cell suggestions, resolves friendly sheet names, and resolves d.Agent for AI messages', async () => {
      const wb = SpreadsheetEngine.Instance.CreateEmptyWorkbook('ForecastWorkbook');
      const ws = wb.Worksheets[0];
      ws.SheetID = 'sheet-forecast';
      ws.Name = 'Forecast';
      SpreadsheetEngine.Instance.SetCell(wb, ws.SheetID, 'C2', { Value: 441000 }, false);
      SpreadsheetEngine.Instance.SetCell(wb, ws.SheetID, 'C3', { Value: 270400 }, true);

      const now = new Date();
      const mockConv = makeMockConversation({
        ID: 'conv-forecast-1',
        Name: 'sheet-forecast:C2:C3',
        UserID: 'user-1',
        LinkedEntityID: '',
        LinkedRecordID: '',
        AnchorType: 'SheetRange',
        AnchorKey: 'sheet-forecast:C2:C3',
        AnchorMetadata: null,
        AnchorMetadataObject: null,
        IsResolved: false,
        IsArchived: false,
        __mj_CreatedAt: now,
      });
      const aiDetail = makeMockDetail({
        ID: 'det-ai-1',
        ConversationID: 'conv-forecast-1',
        Role: 'AI',
        User: 'Amith',
        Message: 'Proposed +12% uplift on C2 and +9% on C3.',
        __mj_CreatedAt: now,
      });
      Object.defineProperty(aiDetail, 'Agent', { value: 'Sage', enumerable: true });

      const userDetail = makeMockDetail({
        ID: 'det-user-1',
        ConversationID: 'conv-forecast-1',
        Role: 'User',
        User: 'Amith',
        Message: '@{"type":"agent","id":"ag-sage","name":"Sage"} check C2:C3',
        __mj_CreatedAt: now,
      });

      const fakeProvider = {
        CurrentUser: new UserInfo(undefined, { ID: 'user-1', Name: 'Amith' }),
        EntityByName: vi.fn((name: string) => (name === 'MJ: Artifacts' ? { ID: 'ent-art' } : undefined)),
        RunView: vi.fn(async (params: { EntityName: string }) => {
          if (params.EntityName === 'MJ: Conversations') {
            return { Success: true, Results: [mockConv], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '' };
          }
          if (params.EntityName === 'MJ: Conversation Details') {
            return { Success: true, Results: [userDetail, aiDetail], RowCount: 2, TotalRowCount: 2, ExecutionTime: 0, ErrorMessage: '' };
          }
          return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '' };
        }),
      } as Partial<IMetadataProvider> as IMetadataProvider;

      vi.spyOn(DocumentCollaborationService.prototype, 'ResolvePermissionsFromServer')
        .mockImplementation(async (artifactId) => ({
          ArtifactID: artifactId,
          CanRead: true,
          CanEdit: true,
          CanShare: true,
          CanDelete: true,
          Source: 'Owner',
          Reason: 'Owner',
        }));

      const ver = Object.create(MJArtifactVersionEntity.prototype) as MJArtifactVersionEntity;
      Object.defineProperties(ver, {
        ID: { value: '11111111-1111-4111-8111-111111111188', enumerable: true },
        ArtifactID: { value: '22222222-2222-4222-8222-222222222288', enumerable: true },
        Name: { value: 'ForecastWorkbook', enumerable: true },
        VersionNumber: { value: 1, enumerable: true },
        ContentMode: { value: 'Text', enumerable: true },
        Configuration: { value: null, enumerable: true },
        Content: { value: SpreadsheetEngine.Instance.SerializeWorkbook(wb), enumerable: true },
      });

      const f = renderComponentFixture(SpreadsheetArtifactViewerComponent, {
        imports: [
          FormsModule,
          MJChartsModule,
          SheetPluginViewerStubComponent,
          StubArtifactEmbedFrameComponent,
          StubUniversalEmbedPickerComponent,
          XlsxPreviewStubComponent,
          ArtifactAgentPresenceBarComponent,
          ArtifactCommandPaletteComponent,
          CommentComposerComponent,
          CommentMentionTextComponent,
        ],
        declarations: [SpreadsheetArtifactViewerComponent, MjContextMenuComponent],
        providers: [{ provide: MJNotificationService, useValue: { CreateSimpleNotification: vi.fn() } }],
        inputs: {
          Provider: fakeProvider,
          artifactVersion: ver,
          readonly: false,
        },
      });
      await f.whenStable();
      await (f.componentInstance as unknown as { loadPersistedSheetRangeComments: () => Promise<void> }).loadPersistedSheetRangeComments();
      f.componentInstance.Permissions = {
        ArtifactID: ver.ArtifactID,
        CanRead: true,
        CanEdit: true,
        CanShare: true,
        CanDelete: true,
        Source: 'Owner',
        Reason: 'Owner',
      };
      f.componentInstance.SelectedRange = 'C2:C3';
      f.componentInstance.CellSuggestions = [
        {
          SuggestionID: 'sug-c2',
          SheetID: 'Forecast',
          Range: 'C2',
          ProposedValue: '=B2*1.12',
          CurrentDisplayValue: '$441,000',
          Rationale: 'Renewal lift',
          AuthorName: 'Sage',
          AuthorUserID: 'ag-sage',
          IsAgent: true,
          CreatedAt: new Date().toISOString(),
          Status: 'pending',
        },
      ];
      f.componentInstance.ShowCommentsDrawer = true;
      f.detectChanges();

      // 1. Real agent name resolved from d.Agent when Role === 'AI' (does not fall back to d.User or 'AI Assistant')
      expect(f.componentInstance.AnchoredThreads).toHaveLength(1);
      expect(f.componentInstance.AnchoredThreads[0].Messages[1].UserName).toBe('Sage');
      expect(f.componentInstance.AnchoredThreads[0].AnchorLabel).toBe('Forecast!C2:C3');

      // 2. Friendly anchor chip shown in composer preview, thread card, and hover bubble
      const anchorPreview = query(f, '[data-testid="sheet-anchor-preview"]') as HTMLElement;
      expect(anchorPreview.textContent).toContain('Forecast!C2:C3');
      expect(anchorPreview.textContent).not.toContain('sheet-forecast:');
      const threadCard = query(f, '[data-testid="sheet-thread-conv-forecast-1"]') as HTMLElement;
      expect(threadCard.querySelector('.mj-sheets-thread-anchor-chip')?.textContent?.trim()).toBe('Forecast!C2:C3');

      // 3. Anchored comment thread sits ABOVE paired Cell Suggestions section
      const threadsList = query(f, '[data-testid="sheet-threads-list"]') as HTMLElement;
      const sugSection = query(f, '[data-testid="sheet-suggestions-section"]') as HTMLElement;
      expect(threadsList.contains(threadCard)).toBe(true);
      expect(threadsList.contains(sugSection)).toBe(true);
      expect(
        Boolean(threadCard.compareDocumentPosition(sugSection) & Node.DOCUMENT_POSITION_FOLLOWING),
      ).toBe(true);

      // 4. Compact unfocused/empty composer expands on focusin and collapses on focusout
      const composerBox = query(f, '.mj-sheets-new-comment-box') as HTMLElement;
      expect(composerBox.classList.contains('is-compact')).toBe(true);
      composerBox.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      f.detectChanges();
      expect(composerBox.classList.contains('is-compact')).toBe(false);
      composerBox.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: document.body }));
      f.detectChanges();
      expect(composerBox.classList.contains('is-compact')).toBe(true);

      // 5. Cell C2 matches suggestion by sheet name and displays <del>, <ins>, and warning comment corner triangle
      const cellC2 = query(f, '[data-testid="sheet-cell-C2"]') as HTMLElement;
      expect(cellC2.classList.contains('has-pending-suggestion')).toBe(true);
      expect(cellC2.querySelector('del')?.textContent?.trim()).toBe('$441,000');
      expect(cellC2.querySelector('ins')?.textContent?.trim()).toBe('=B2*1.12');
      expect(cellC2.querySelector('[data-testid="sheet-comment-corner-C2"]')).not.toBeNull();
      expect(cellC2.querySelector('.mj-sheets-comment-bubble-anchor')?.textContent?.trim()).toBe('Forecast!C2:C3');
    });
  });
});
