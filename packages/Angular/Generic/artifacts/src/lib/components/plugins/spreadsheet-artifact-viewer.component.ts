import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  EventEmitter,
  Input,
  NgZone,
  OnInit,
  OnDestroy,
  Output,
  Renderer2,
  ChangeDetectorRef,
  Type,
  QueryList,
  ViewChild,
  ViewChildren,
  inject,
} from '@angular/core';
import type { BarOrientation, ChartValueFormatter, DonutSlice } from '@memberjunction/ng-charts';
import { Subscription } from 'rxjs';
import { EscapeSQLString, IsValidUUID, RegisterClass, SafeJSONParse, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import { CompositeKey, LogError, RunView, UserInfo, type DataSnapshot, type IMetadataProvider } from '@memberjunction/core';
import {
  BuildEmbeddedArtifactBlockSpec,
  BuildEmbeddedArtifactFrozenSnapshotCacheKey,
  CompareSnapshotRows,
  IdentifyCalculatedColumns,
  IsProtectedDiagramArtifactBlock,
  IsProtectedDiagramLeafType,
  ParseSpreadsheetScalarInput,
  StripViewerExecutionStateFromLiveTable,
  type FrozenBlockSnapshot,
  type RefreshLiveTablesOptions,
} from '@memberjunction/artifacts-core';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { CreateJsonSnapshot } from '../../snapshot-helpers';
import {
  MJArtifactEntity,
  MJArtifactVersionEntity,
  MJConversationEntity,
  MJConversationDetailEntity,
  ArtifactMetadataEngine,
  BuildArtifactVersionConfigurationWithPreview,
  UserInfoEngine,
  ArtifactPermissionEngine,
  BuildLiveTableFrozenSnapshotCacheKey,
  DocumentLiveBlockEngine,
  FilterReadableAnchoredConversations,
  SpreadsheetEngine,
  ParseCellAddress,
  ParseRangeAddress,
  ParseSparklineValue,
  FormatCellAddress,
  ColumnIndexToLetter,
  type WorkbookSpec,
  type WorksheetSpec,
  type SpreadsheetCellSpec,
  type SpreadsheetCellFormatType,
  type SpreadsheetCellStyleSpec,
  type SpreadsheetRowSpec,
  type SpreadsheetColumnSpec,
  type SpreadsheetLiveTableSpec,
  type SpreadsheetCalculatedColumnSpec,
  type SpreadsheetChartSpec,
  type SpreadsheetChartType,
  type SpreadsheetChartDataset,
  type SpreadsheetEmbeddedArtifactSpec,
  type SpreadsheetCellEditContext,
  type SpreadsheetSortSpec,
  type SpreadsheetFilterSpec,
  type SpreadsheetValidationRuleSpec,
  type SpreadsheetConditionalFormatRuleSpec,
  type SpreadsheetProtectedRangeSpec,
  type SpreadsheetNamedRangeSpec,
  type ParsedSparklineValue,
  type DocumentBlockSpec,
  type DocumentBlockExecutionResult,
} from '@memberjunction/core-entities';
import {
  NormalizeBuiltInViewTypeName,
  type BuiltInViewTypeName,
  type EmbedContractSpec,
  type EmbedDisplayMode,
} from '@memberjunction/viewing-core';
import type { EmbedLiveDiagramSceneEvent, EmbedOpenInTabEvent } from '../artifact-embed-frame/artifact-embed-frame.component';
import type { UniversalEmbedSelectionEvent } from '../universal-embed-picker/universal-embed-picker.component';
import type { ContextMenuItem, TouchContextMenuTrigger } from '../context-menu/context-menu.types';
import {
  ComputeElementContextMenuAnchor,
  IsKeyboardContextMenuShortcut,
  ShouldBypassCustomContextMenu,
  TouchContextMenuMonitor,
} from '../context-menu/context-menu-position.util';
import {
  BuildSheetsContextMenu,
  type SheetsClipboardCellEntry,
  type SheetsClipboardSnapshot,
  type SheetsContextMenuCommand,
  type SheetsContextMenuTarget,
} from './context-menus/sheets-context-menu.helper';
import {
  AutoCloseFormulaParentheses,
  BuildPointedRangeHighlight,
  CycleFormulaReferenceAbsoluteAtCaret,
  InsertOrReplaceFormulaReference,
  IsFormulaPointingTriggerPosition,
  type FormulaCellCoords,
  type FormulaPointedRangeHighlight,
  type FormulaTextSpan,
} from './spreadsheet-formula-pointing.helper';
import {
  ArtifactNavigationAnchor,
  ArtifactViewerViewMode,
  BaseArtifactViewerPluginComponent,
  IArtifactVersionDiffViewer,
  type ArtifactExportOption,
  type PreVerifiedFrozenSnapshotEntry,
} from '../base-artifact-viewer.component';
import { ResolvePreVerifiedFrozenSnapshotState } from '../../utils/frozen-snapshot-verification.util';
import {
  BuildCanonicalSpreadsheetSuggestionRecord,
  NormalizeSpreadsheetSuggestion,
  ParseSuggestionsFromConfiguration,
  ReadArtifactVersionConfigurationSafe,
  UpsertArtifactSuggestionInVersionConfiguration,
} from '../../utils/artifact-suggestion-normalizer.util';
import { MJ_EMBEDDED_ARTIFACT_ANCESTORS, MJ_MAX_EMBED_DEPTH } from '../artifact-type-plugin-viewer.component';
import { CaptureThumbnailForDriverIfAllowed } from '../../utils/artifact-dom-capture';
import { SpreadsheetVersionDiffComponent } from '../version-diff/spreadsheet-version-diff.component';
import { ArtifactFileService } from '../../services/artifact-file.service';
import { ARTIFACT_AI_ASSISTANT_ENABLED, RequestArtifactAiAssistant } from '../../services/artifact-ai-assistant-bridge';
import { FetchArrayBuffer } from '../previews/office-preview.logic';
import type { ArtifactCommandPaletteItem } from './artifact-command-palette.component';
import {
  DocumentCollaborationService,
  DocumentCollaborationSession,
  ExtractAnchoredCommentMentions,
  MERGE_CONFLICT_WARNING_MESSAGE,
  SubscribeCommentAgentCompletion,
  type CollaboratorPresence,
  type CollaborationConnectionStatus,
  type CollaborationMergeConflictEvent,
  type CollaborationResetConflictDraft,
  type DocumentAnchoredThread,
  type DocumentDiffResult,
  type VerifiedArtifactPermissions,
} from '../../services/document-collaboration.service';
import {
  CommentComposerComponent,
  ExtractCommentMentionsByType,
  type CommentAgentMode,
  type CommentComposerSubmitEvent,
  type CommentMentionItem,
} from '@memberjunction/ng-base-forms';
import {
  ApplyThreadResolvedState,
  ParseAnchorMetadataRecord,
  ReadThreadResolvedState,
} from '../../utils/artifact-comment-sync.util';

/**
 * Workspace mode for the MJ Sheets (`SpreadsheetArtifactViewerPlugin`) studio (`§ 6`).
 */
export type SpreadsheetWorkspaceMode = 'grid' | 'source' | 'diff';

export const SHEETS_TOOLBAR_PINS_SETTING_KEY = 'MJ.Sheets.Toolbar.PinnedActions';
export const SHEETS_OBJECTS_PANE_WIDTH_SETTING_KEY = 'MJ.Sheets.ObjectsPaneWidthPx';
const chartsOpenSettingKey = 'MJ.Sheets.ChartsPanelOpen';
const chartsPanelWidth = 376; // Default right dock width leaves room for the worksheet in Studio.
const compactAmount = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 });
const compactCurrency = new Intl.NumberFormat('en-US', {
  notation: 'compact', style: 'currency', currency: 'USD', minimumFractionDigits: 0, maximumFractionDigits: 2,
});

interface RangePlot {
  Key: string;
  Categories: string[];
  Series: Array<SpreadsheetChartDataset['Series'][number] & { ValueFormatter: ChartValueFormatter }>;
  Slices: DonutSlice[];
  Format: ChartValueFormatter;
}

interface BoundRegion {
  Table: SpreadsheetLiveTableSpec;
  Range: string;
  Bounds: ReturnType<typeof ParseRangeAddress>;
  Warning: string;
}

/** @deprecated The dock now uses a separate width preference. */
export const SHEETS_OBJECTS_PANE_HEIGHT_SETTING_KEY = 'MJ.Sheets.ObjectsPaneHeightPx';

export type SheetsToolbarItemKey =
  | 'bold'
  | 'currency'
  | 'percent'
  | 'integer'
  | 'date'
  | 'insert-row'
  | 'insert-col'
  | 'sort-asc'
  | 'sort-desc'
  | 'freeze-header'
  | 'live-table'
  | 'insert-query'
  | 'insert-view'
  | 'add-chart'
  | 'add-embed'
  | 'add-whiteboard'
  | 'refresh-data'
  | 'import'
  | 'export-xlsx'
  | 'export-csv'
  | 'source-mode'
  | 'diff-mode'
  | 'ask-ai'
  | 'run-ai-formulas'
  | 'protect-range'
  | 'merge-cells'
  | 'unmerge-cells'
  | 'data-validation'
  | 'conditional-format'
  | 'named-ranges';

export const DEFAULT_PINNED_SHEETS_TOOLBAR_ACTIONS: readonly SheetsToolbarItemKey[] = [
  'currency',
  'add-chart',
];

export const SHEETS_CHART_SERIES_COLORS: readonly string[] = [
  'var(--mj-brand-primary)',
  'var(--mj-status-success)',
  'var(--mj-status-warning)',
  'var(--mj-status-info)',
  'var(--mj-status-error)',
  'var(--mj-text-secondary)',
];

export interface SpreadsheetCellSuggestionSpec {
  SuggestionID: string;
  SheetID: string;
  Range: string;
  ProposedValue: string;
  CurrentDisplayValue: string;
  Rationale: string;
  AuthorName: string;
  AuthorUserID: string;
  IsAgent: boolean;
  CreatedAt: string;
  Status: 'pending' | 'accepted' | 'rejected';
}

export interface SpreadsheetLiveTableDriftSummary {
  WorksheetID: string;
  SnapshotRevision: string;
  TableID: string;
  Title: string;
  FrozenRowCount: number;
  Status: 'verified' | 'drifted' | 'partial' | 'failed';
  LiveRowCount: number | null;
  RowDelta: number | null;
  ContentDrifted?: boolean;
  ErrorMessage?: string;
  SummaryText: string;
}

export interface SpreadsheetChartDomain {
  MinValue: number;
  MaxValue: number;
  ZeroY: number;
}

export interface ActiveChartSeriesItem {
  Index: number;
  Name: string;
  Values: Array<number | null>;
  Color: string;
}

export interface ChartCategoryTick {
  Index: number;
  X: number;
  ShortLabel: string;
  FullLabel: string;
  Rotated: boolean;
}

export interface ChartBarRect {
  Key: string;
  SeriesIndex: number;
  CategoryIndex: number;
  SeriesName: string;
  Category: string;
  X: number;
  Y: number;
  Width: number;
  Height: number;
  Color: string;
  Value: number;
  FormattedValue: string;
}

export interface ChartLinePoint {
  Index: number;
  X: number;
  Y: number;
  LabelY: number;
  Category: string;
  Value: number;
  FormattedValue: string;
}

export interface ChartLineSeriesItem {
  SeriesIndex: number;
  Name: string;
  Color: string;
  PolylinePoints: string;
  AreaPath: string;
  ShowPointLabels: boolean;
  Points: ChartLinePoint[];
}

export interface ChartPieSlice {
  Index: number;
  Category: string;
  ShortCategory: string;
  RawValue: number;
  FormattedValue: string;
  PercentLabel: string;
  Color: string;
  Path: string;
  IsFullCircle: boolean;
}

export interface ResolvedSheetsToolbarItem {
  Key: SheetsToolbarItemKey;
  Label: string;
  ShortLabel?: string;
  Description: string;
  Icon: string;
  Category: 'Format' | 'Structure' | 'Insert & Data' | 'Export & View';
  Placement: 'left' | 'right';
  TestId: string;
  Active: boolean;
  Disabled?: boolean;
  Visible: boolean;
}

/**
 * Collaborative Spreadsheet (`SpreadsheetArtifactViewerPlugin`) editor and viewer component (`§ 6`).
 *
 * Implements:
 * - Multi-tab `WorkbookSpec` & `WorksheetSpec` grid with stable `RowID`s and `ColumnID`s (`§ 6.2`).
 * - Per-cell & per-worksheet Yjs CRDT co-editing (`sheetCellsByCoord`, `worksheetsById`, `sheetOrder`, `workbookMeta`)
 *   with stable-ID formula compilation (`@CELL(rowId,colId)`, `@RANGE(...)`) so concurrent row/column insertions
 *   and formula edits merge without shifting or corrupting formula references (`Accept #1`).
 * - Viewer-scoped `=MJ.QUERY(...)` and `=MJ.VIEW(...)` custom functions and Bound Live Tables (`EntityView` / `SavedQuery`)
 *   with automatic calculated formula column fill-down (`FormulaTemplate`), `O5` freeze confirmation modal,
 *   and `#MJ_ACCESS_DENIED!` enforcement (`§ 6.3`, `§ 7.2`, `Accept #2`).
 * - Anchored `SheetRange` comments (`AnchorType = 'SheetRange'`, `AnchorKey = '<SheetID>:<A1Range>'`) with
 *   `@SheetsAgent` headless formula evaluation and cell writeback (`§ 3.5`, `Accept #3`).
 * - OpenXML `.xlsx` and `.csv` import/export round-tripping values, formulas (`<f>`), currency/percent `numFmt`
 *   styles, column widths, frozen panes, and stable sheet metadata (`§ 6.4`, `Accept #4`).
 * - Live Range Charts (`bar`, `line`, `area`, `pie`) extracted from worksheet ranges that update live on the sheet
 *   and can be embedded as live `Artifact` blocks in MJ Slides and MJ Docs (`§ 6.3`, `Accept #5`).
 * - Inline MS OLE `Artifact` / `Whiteboard` canvas regions mounted on the worksheet (`§ 3.4.1`).
 */
@Component({
  selector: 'mj-spreadsheet-artifact-viewer',
  standalone: false,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      #sheetsShell
      class="mj-sheets-shell mj-sheets-root"
      tabindex="-1"
      (keydown)="OnViewerKeydown($event)"
      data-testid="mj-sheets-shell"
    >
      <!-- Top Workbook Toolbar (Calm Single-Row Option A Header) -->
      <div class="mj-sheets-toolbar" data-testid="sheets-toolbar">
        <div class="mj-sheets-toolbar-group">
          <input
            type="text"
            class="mj-sheets-title-input"
            [ngModel]="Workbook.Title"
            (ngModelChange)="OnWorkbookTitleChanged($event)"
            [readonly]="!CanEdit"
            aria-label="Workbook Title"
            data-testid="sheet-workbook-title"
          />

          @if ((WorkspaceMode === 'source' && !IsToolbarItemShownOnBar('source-mode')) || (WorkspaceMode === 'diff' && !IsToolbarItemShownOnBar('diff-mode'))) {
            <button
              type="button"
              class="mj-sheets-active-mode-chip"
              [title]="'Viewing ' + (WorkspaceMode === 'source' ? 'Workbook JSON Source' : 'Version Diff') + ' — click to return to Grid'"
              data-testid="sheets-active-mode-chip"
              (click)="SetWorkspaceMode('grid')"
            >
              <i class="fa-solid" [class.fa-code]="WorkspaceMode === 'source'" [class.fa-code-compare]="WorkspaceMode === 'diff'"></i>
              <span>{{ WorkspaceMode === 'source' ? 'Source' : 'Diff' }}</span>
              <i class="fa-solid fa-xmark"></i>
            </button>
          }

          @if (CanEdit) {
            <div class="mj-sheets-undo-group" role="group" aria-label="Undo and Redo">
              <button
                type="button"
                class="mj-sheets-tool-btn mj-sheets-tool-btn--icon"
                [disabled]="!CanUndo"
                (click)="UndoWorkbook()"
                title="Undo (Cmd/Ctrl+Z)"
                data-testid="sheet-undo-btn"
              >
                <i class="fa-solid fa-rotate-left"></i>
              </button>
              <button
                type="button"
                class="mj-sheets-tool-btn mj-sheets-tool-btn--icon"
                [disabled]="!CanRedo"
                (click)="RedoWorkbook()"
                title="Redo (Cmd/Ctrl+Shift+Z)"
                data-testid="sheet-redo-btn"
              >
                <i class="fa-solid fa-rotate-right"></i>
              </button>
            </div>
          }
        </div>

        @if (WorkspaceMode === 'grid' && CanEdit) {
          <!-- Pinned Left Formatting & Structure Actions (UserInfoEngine-persisted) -->
          <div class="mj-sheets-toolbar-group" data-testid="sheets-pinned-left-group">
            @for (item of PinnedLeftToolbarItems; track item.Key) {
              <button
                type="button"
                class="mj-sheets-tool-btn"
                [class.active]="item.Active"
                [disabled]="item.Disabled"
                (click)="ExecuteToolbarItem(item, false)"
                [title]="item.Description"
                [attr.data-testid]="item.TestId"
              >
                <i class="fa-solid" [ngClass]="item.Icon"></i>
                @if (item.ShortLabel) {
                  <span>{{ item.ShortLabel }}</span>
                }
              </button>
            }
          </div>
        }

        <!-- Right-side Calm Status, AI, Comments, Cmd+K, More -->
        <div class="mj-sheets-toolbar-group mj-sheets-toolbar-right">
          @if (WorkspaceMode === 'grid' && !FallbackXlsxBytes) {
            <button #chartsToggle type="button" class="mj-sheets-tool-btn mj-sheets-charts-toggle"
              data-testid="sheets-toggle-charts-panel-btn" [class.active]="ShowChartsPanel"
              title="Charts &amp; Model Insights" [attr.aria-expanded]="ShowChartsPanel"
              (click)="ToggleChartsPanel()">
              <i class="fa-solid fa-chart-column"></i> Charts ({{ DockedCharts.length }})
            </button>
          }
          @for (item of PinnedRightToolbarItems; track item.Key) {
            <button
              type="button"
              class="mj-sheets-tool-btn"
              [class.active]="item.Active"
              [disabled]="item.Disabled"
              (click)="ExecuteToolbarItem(item, false)"
              [title]="item.Description"
              [attr.data-testid]="item.TestId"
            >
              <i class="fa-solid" [ngClass]="item.Icon" [class.fa-spin]="item.Key === 'refresh-data' && IsRefreshingData"></i>
              @if (item.ShortLabel) {
                <span>{{ item.ShortLabel }}</span>
              }
            </button>
          }

          @if (CanEdit) {
            <input
              #fileInput
              type="file"
              accept=".xlsx,.csv"
              style="display: none"
              (change)="OnImportFileSelected($event)"
              data-testid="sheet-import-file-input"
            />
            <button
              type="button"
              class="mj-sheets-tool-btn"
              [class.mj-sheets-save-btn]="HasUnsavedChanges"
              [class.mj-sheets-save-quiet]="!HasUnsavedChanges"
              (click)="SaveNewArtifactVersion()"
              [disabled]="IsSavingVersion || !HasUnsavedChanges"
              [title]="HasUnsavedChanges ? 'Save changes as a new version' : 'All changes synced — no unsaved changes'"
              data-testid="sheet-save-version-btn"
            >
              @if (HasUnsavedChanges) {
                <i class="fa-solid fa-floppy-disk"></i>
              } @else {
                <span class="mj-sheets-saved-dot" aria-hidden="true"></span>
              }
              <span>{{ !HasUnsavedChanges && LastSavedVersionNumber ? 'Saved v' + LastSavedVersionNumber : (HasUnsavedChanges ? 'Save Version' : 'Saved') }}</span>
            </button>
          }

          @if (CanEdit && WorkspaceMode === 'grid' && IsAiAssistantEnabled) {
            <button
              type="button"
              class="mj-sheets-tool-btn mj-sheets-ai-pill"
              (click)="OpenAskAiForSpreadsheet()"
              title="Ask AI about selected cells (/ai)"
              data-testid="sheets-ask-ai-quick-btn"
            >
              <i class="fa-solid fa-wand-magic-sparkles"></i>
              <span>AI</span>
            </button>
          }

          <button
            type="button"
            class="mj-sheets-tool-btn mj-sheets-redlines-toggle"
            [attr.aria-label]="ShowInlineSuggestions ? 'Suggesting' : 'Clean Preview'"
            [class.active]="ShowInlineSuggestions"
            (click)="ToggleInlineSuggestions()"
            [title]="ShowInlineSuggestions ? 'Showing inline cell suggestions — click for Clean Preview' : 'Showing Clean Preview — click to show inline cell suggestions'"
            data-testid="sheets-redlines-toggle"
          >
            <span class="mj-sheets-redlines-dot" [class.clean]="!ShowInlineSuggestions" aria-hidden="true"></span>
            <span>{{ ShowInlineSuggestions ? 'Suggesting' : 'Clean Preview' }}</span>
          </button>

          <button
            type="button"
            class="mj-sheets-tool-btn"
            [class.active]="ShowCommentsDrawer"
            (click)="ToggleCommentsDrawer()"
            [title]="'Toggle Cell & Range Comments (' + OpenThreadCount + ')'"
            data-testid="sheet-toggle-comments-btn"
          >
            <i class="fa-regular fa-comments"></i>
            @if (OpenThreadCount > 0) {
              <span class="mj-sheets-count-badge">{{ OpenThreadCount }}</span>
            }
          </button>

          <button
            type="button"
            class="mj-sheets-tool-btn mj-sheets-cmdk-btn"
            (click)="OpenCommandPalette()"
            title="Search all spreadsheet actions, freeze, protect & export (Cmd/Ctrl+K)"
            data-testid="sheets-cmdk-btn"
          >
            <span class="mj-sheets-kbd-tag">⌘K</span>
          </button>

          <div class="mj-sheets-more-anchor" #moreToolsAnchor>
            <button
              type="button"
              class="mj-sheets-tool-btn"
              [class.active]="ShowMoreToolsMenu"
              aria-haspopup="menu"
              [attr.aria-expanded]="ShowMoreToolsMenu"
              title="Tools & View — pin favorite actions to your toolbar"
              data-testid="sheets-more-tools-btn"
              (click)="ToggleMoreToolsMenu()"
            >
              <i class="fa-solid fa-ellipsis"></i>
            </button>
          </div>

          <div
            class="mj-sheets-collab-badge"
            [attr.data-status]="ConnectionStatus"
            [title]="GetCollaborationStatusLabel()"
            [attr.aria-label]="GetCollaborationStatusLabel()"
            [class.compact]="CanEdit && ConnectionStatus === 'local' && !HasUnsavedChanges"
            data-testid="sheets-collab-status"
          >
            <span class="mj-sheets-collab-dot"></span>
            @if (!CanEdit || ConnectionStatus !== 'local' || HasUnsavedChanges) {
              <span>{{ GetCollaborationStatusLabel() }}</span>
            }
            @if (ConnectionStatus === 'error') {
              <button
                type="button"
                class="mj-sheets-collab-retry-btn"
                aria-label="Retry live collaboration sync"
                data-testid="sheets-collab-retry-btn"
                (click)="RetryLiveCollaboration()"
              >
                Retry
              </button>
            }
          </div>

          @let activeHumanCollabs = GetRemoteHumanCollaborators();
          @if (activeHumanCollabs.length > 0) {
            <div class="mj-sheets-presence-strip" data-testid="sheets-presence-strip">
              @for (collab of activeHumanCollabs; track collab.ClientID) {
                <span
                  class="mj-sheets-presence-avatar"
                  [style.background]="collab.Color"
                  [title]="collab.Name + (collab.ActiveBlockID ? ' (' + collab.ActiveBlockID + ')' : '')"
                  (click)="JumpToCollaboratorSelection(collab)"
                  [attr.data-testid]="'sheet-presence-avatar-' + collab.ClientID"
                >
                  {{ GetInitials(collab.Name) }}
                  @if (collab.ActiveBlockID) {
                    <span class="mj-sheets-presence-range-tag">{{ collab.ActiveBlockID }}</span>
                  }
                </span>
              }
            </div>
          }
          <mj-artifact-agent-presence-bar
            [Collaborators]="GetRemoteCollaborators()"
            ActiveDomain="spreadsheet"
            (JumpToAgentLocation)="JumpToCollaboratorSelection($event)"
          ></mj-artifact-agent-presence-bar>
        </div>
      </div>

      <!-- Rendered outside .mj-sheets-toolbar so toolbar horizontal scrolling (overflow-x: auto) never clips the menu -->
      @if (ShowMoreToolsMenu) {
        <div
          class="mj-sheets-more-menu"
          #moreToolsPanel
          role="menu"
          [style.top.px]="MoreMenuTopPx"
          [style.right.px]="MoreMenuRightPx"
          data-testid="sheets-more-tools-menu"
        >
          <div class="mj-sheets-more-menu-header">
            <div>
              <span class="mj-sheets-more-menu-title">Tools &amp; View</span>
              <span class="mj-sheets-more-menu-hint">
                Pin up to {{ MaxPinnedToolbarActions }} actions ({{ PinnedToolbarActions.length }}/{{ MaxPinnedToolbarActions }})
              </span>
            </div>
            @if (HasCustomToolbarPreferences) {
              <button
                type="button"
                class="mj-sheets-more-reset-btn"
                data-testid="sheets-reset-toolbar-btn"
                (click)="ResetToolbarPreferences()"
              >
                Reset
              </button>
            }
          </div>

          @for (section of OverflowToolbarSections; track section.Category) {
            <div class="mj-sheets-more-section">
              <div class="mj-sheets-more-section-label">{{ section.Category }}</div>
              @for (item of section.Items; track item.Key) {
                <div class="mj-sheets-more-row">
                  <button
                    type="button"
                    class="mj-sheets-more-action"
                    [class.active]="item.Active"
                    [disabled]="item.Disabled"
                    role="menuitem"
                    [attr.data-testid]="'sheets-overflow-' + item.Key"
                    (click)="ExecuteToolbarItem(item, true)"
                  >
                    <i class="fa-solid" [ngClass]="item.Icon"></i>
                    <div class="mj-sheets-more-action-text">
                      <span class="mj-sheets-more-action-label">{{ item.Label }}</span>
                      <span class="mj-sheets-more-action-desc">{{ item.Description }}</span>
                    </div>
                  </button>
                  <button
                    type="button"
                    class="mj-sheets-pin-btn"
                    [class.pinned]="IsToolbarItemPinned(item.Key)"
                    [disabled]="!IsToolbarItemPinned(item.Key) && PinnedToolbarActions.length >= MaxPinnedToolbarActions"
                    [title]="IsToolbarItemPinned(item.Key) ? 'Unpin from toolbar' : 'Pin to toolbar'"
                    [attr.data-testid]="'sheets-pin-btn-' + item.Key"
                    (click)="TogglePinToolbarAction(item.Key, $event)"
                  >
                    <i class="fa-solid fa-thumbtack"></i>
                  </button>
                </div>
              }
            </div>
          }
        </div>
      }

      @if (LiveSyncUnavailable) {
        <div
          class="mj-sheets-status-banner mj-sheets-status-banner--readonly"
          role="status"
          data-testid="sheets-live-sync-unavailable-banner"
        >
          <i class="fa-solid fa-plug-circle-xmark"></i>
          <span>Live collaborative sync is unavailable on this server — viewing in read-only mode.</span>
        </div>
      }

      @if (PermissionVerifyError) {
        <div
          class="mj-sheets-status-banner mj-sheets-status-banner--warning"
          role="alert"
          data-testid="sheets-permission-verify-error-banner"
        >
          <i class="fa-solid fa-triangle-exclamation"></i>
          <span>Couldn't verify permissions — Retry</span>
          <button
            type="button"
            class="mj-sheets-tool-btn mj-sheets-banner-retry"
            data-testid="sheets-permission-retry-btn"
            (click)="RetryVerifyPermissions()"
          >
            Retry
          </button>
        </div>
      }

      @if (StatusBannerMessage) {
        <div class="mj-sheets-status-banner" data-testid="sheets-status-banner">
          <i class="fa-solid fa-circle-info"></i>
          <span>{{ StatusBannerMessage }}</span>
          <button type="button" class="mj-sheets-banner-close" (click)="StatusBannerMessage = ''">
            <i class="fa-solid fa-xmark"></i>
          </button>
        </div>
      }

      @if (PendingResetConflictDraft) {
        <div
          class="mj-sheets-status-banner mj-sheets-status-banner--warning"
          role="alert"
          data-testid="sheets-reset-conflict-banner"
        >
          <i class="fa-solid fa-code-branch"></i>
          <span>
            Collaborative room history was reset while you had local unsaved edits.
          </span>
          <button
            type="button"
            class="mj-sheets-mini-btn"
            data-testid="sheets-apply-reset-draft-btn"
            (click)="ApplyPendingResetConflictDraft()"
          >
            <i class="fa-solid fa-check"></i> Apply Local Draft
          </button>
          <button
            type="button"
            class="mj-sheets-mini-btn"
            data-testid="sheets-dismiss-reset-draft-btn"
            (click)="DismissPendingResetConflictDraft()"
          >
            Dismiss
          </button>
        </div>
      }

      @if (WorkspaceMode === 'grid') {
        <!-- Formula & Range Bar -->
        <div class="mj-sheets-formula-bar" data-testid="sheets-formula-bar">
          <div class="mj-sheets-cell-coord-box" data-testid="sheet-active-cell-address">
            <input
              type="text"
              class="mj-sheets-range-input"
              [(ngModel)]="SelectedRange"
              (ngModelChange)="OnSelectedRangeInputChange($event)"
              placeholder="Range (e.g. B2:B6)"
              aria-label="Selected Cell Range"
              data-testid="sheet-selected-range-input"
            />
          </div>
          <select
            class="mj-sheets-named-range-select"
            [ngModel]="ActiveNamedRangeSelection"
            (ngModelChange)="OnNamedRangeSelected($event)"
            aria-label="Named Ranges"
            title="Jump to Named Range"
            data-testid="sheet-named-range-select"
          >
            <option value="">{{ IsNarrowHost ? 'Names' : 'Named Ranges' }} ({{ WorkbookNamedRanges.length }})</option>
            @for (nr of WorkbookNamedRanges; track nr.Name) {
              <option [value]="nr.Name">{{ nr.Name }} ({{ nr.Range }})</option>
            }
          </select>
          <span class="mj-sheets-fx-label">fx</span>
          <div class="mj-sheets-formula-input-wrap">
            <input
              #formulaBarInput
              type="text"
              class="mj-sheets-formula-input"
              [(ngModel)]="FormulaBarInput"
              (ngModelChange)="OnFormulaBarInputChange($event)"
              [readonly]="!CanEdit"
              (focus)="OnFormulaBarFocus()"
              (keydown)="OnFormulaBarKeyDown($event)"
              (blur)="OnFormulaBarBlur()"
              placeholder="Enter value, formula (=SUM(B2:B9), =SPARKLINE(B2:E2)), or =MJ.QUERY(&quot;Query Name&quot;, param)"
              aria-label="Formula Bar Input"
              data-testid="sheet-formula-input"
            />
            @if (ShowFormulaAutocomplete && FormulaAutocompleteSuggestions.length > 0 && CanEdit) {
              <div class="mj-sheets-formula-autocomplete" role="listbox" data-testid="sheet-formula-autocomplete">
                @for (item of FormulaAutocompleteSuggestions; track item.Name; let idx = $index) {
                  <button
                    type="button"
                    class="mj-sheets-autocomplete-item"
                    [class.active]="idx === FormulaAutocompleteSelectedIndex"
                    (mousedown)="$event.preventDefault(); ApplyFormulaAutocomplete(item)"
                    [attr.data-testid]="'formula-suggestion-' + item.Name"
                  >
                    <span class="mj-sheets-ac-sig">{{ item.Signature }}</span>
                    <span class="mj-sheets-ac-desc">{{ item.Summary }}</span>
                  </button>
                }
              </div>
            }
          </div>
          @if (ActiveCellPendingSuggestion; as activeSug) {
            <span
              class="mj-sheets-formula-suggestion-hint"
              [title]="activeSug.Rationale || ('Proposed: ' + activeSug.ProposedValue)"
              data-testid="sheet-formula-suggestion-hint"
            >
              <span class="mj-sheets-suggestion-sparkle" aria-hidden="true">✦</span>
              <strong>{{ GetSuggestedDisplayValue(activeSug, ActiveCellSpec) }}</strong>
              <span class="mj-sheets-formula-suggestion-meta">
                (suggested by {{ activeSug.AuthorName }}; was {{ activeSug.CurrentDisplayValue || '(empty)' }})
              </span>
            </span>
          }
          @if (CanEdit) {
            <button
              type="button"
              class="mj-sheets-tool-btn mj-sheets-apply-btn"
              (mousedown)="$event.preventDefault()"
              (click)="CommitFormulaBarInput()"
              aria-label="Apply" title="Apply"
              data-testid="sheet-formula-apply-btn"
            >
              <i class="fa-solid fa-check"></i> <span>Apply</span>
            </button>
            @if (PendingAiFormulaCount > 0) {
              <button
                type="button"
                class="mj-sheets-tool-btn active"
                [disabled]="IsEvaluatingAiFormulas"
                (click)="RunAiFormulas()"
                title="Evaluate opt-in =MJ.AI formulas in this workbook"
                data-testid="sheets-run-ai-formulas-btn"
              >
                <i class="fa-solid" [ngClass]="IsEvaluatingAiFormulas ? 'fa-spinner fa-spin' : 'fa-wand-magic-sparkles'"></i>
                <span>Run AI ({{ PendingAiFormulaCount }})</span>
              </button>
            }
            <div class="mj-sheets-freeze-anchor">
              <button
                type="button"
                class="mj-sheets-tool-btn"
                [class.active]="ActiveSheet.FrozenRows > 0 || ActiveSheet.FrozenColumns > 0"
                (click)="ToggleFreezePanesMenu()"
                aria-haspopup="menu"
                [attr.aria-expanded]="ShowFreezePanesMenu"
                title="Freeze Rows & Columns"
                data-testid="sheets-freeze-panes-btn"
              >
                <i class="fa-solid fa-snowflake"></i>
                <span>
                  @if (ActiveSheet.FrozenRows > 0 || ActiveSheet.FrozenColumns > 0) {
                    {{ ActiveSheet.FrozenRows }}R/{{ ActiveSheet.FrozenColumns }}C
                  } @else {
                    Freeze
                  }
                </span>
                <i class="fa-solid fa-caret-down"></i>
              </button>
              @if (ShowFreezePanesMenu) {
                <div class="mj-sheets-freeze-menu" role="menu" data-testid="sheets-freeze-panes-menu">
                  <button
                    type="button"
                    class="mj-sheets-freeze-menu-item"
                    (click)="FreezeTopRow()"
                    data-testid="freeze-top-row-option"
                  >
                    Freeze Top Row (Row 1)
                  </button>
                  <button
                    type="button"
                    class="mj-sheets-freeze-menu-item"
                    (click)="FreezeFirstColumn()"
                    data-testid="freeze-first-col-option"
                  >
                    Freeze First Column (Col A)
                  </button>
                  <button
                    type="button"
                    class="mj-sheets-freeze-menu-item"
                    (click)="FreezeToActiveCell()"
                    data-testid="freeze-selection-option"
                  >
                    Freeze Up to {{ ActiveCellAddress }}
                  </button>
                  <button
                    type="button"
                    class="mj-sheets-freeze-menu-item"
                    (click)="UnfreezePanes()"
                    data-testid="unfreeze-panes-option"
                  >
                    Unfreeze Panes
                  </button>
                </div>
              }
            </div>
            <button
              type="button"
              class="mj-sheets-tool-btn"
              [class.active]="IsSelectedRangeProtected"
              (click)="ToggleSelectedRangeProtection()"
              [title]="IsSelectedRangeProtected ? 'Remove range protection' : 'Protect selected range (' + SelectedRange + ')'"
              data-testid="sheets-protect-range-quick-btn"
            >
              <i class="fa-solid" [ngClass]="IsSelectedRangeProtected ? 'fa-lock' : 'fa-lock-open'"></i>
            </button>
          }
          @if (HasStableReference) {
            <span
              class="mj-sheets-stable-formula-badge"
              [title]="ActiveCellSpec?.FormulaStable"
              [attr.data-stable-formula]="ActiveCellSpec?.FormulaStable"
              data-testid="sheet-stable-formula-badge"
            >
              Stable Ref ✓
            </span>
          }
        </div>

        @let regions = BoundRegions;
        @let frozenTables = FrozenLiveTablesOnActiveSheet;
        @if (regions.length) {
          @let otherWarnings = CountOtherRegionWarnings(regions);
          <div class="mj-sheets-freshness" data-testid="sheets-freshness-strip"
            [class.frozen]="regions[FreshnessIndex]?.Table?.Mode === 'Frozen'">
            @if (regions.length > 1) {
              <button type="button" class="mj-sheets-mini-btn" title="Next bound table"
                (click)="NextBoundTable()">{{ FreshnessIndex + 1 }}/{{ regions.length }} <i class="fa-solid fa-angle-right"></i></button>
            }
            @for (region of regions; track region.Table.TableID; let idx = $index) {
              @let table = region.Table;
              @let frozen = table.Mode === 'Frozen';
              @if (idx === FreshnessIndex) {
                <strong>
                  <i class="fa-solid" [class.fa-snowflake]="frozen" [class.fa-circle]="!frozen"></i>
                  {{ frozen ? 'Frozen Snapshot' : 'Live' }}
                </strong>
                <span class="mj-sheets-region-title" [title]="table.Title">{{ table.Title }}</span>
                <b>{{ region.Range }}</b>
                @if (region.Warning) {
                  <span class="mj-sheets-warning" role="status" [title]="table.LastError || region.Warning">
                    <i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i> {{ region.Warning }}
                  </span>
                }
                @if (otherWarnings) {
                  <span class="mj-sheets-warning" role="status">
                    <i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i> {{ otherWarnings }} other {{ otherWarnings === 1 ? 'table needs' : 'tables need' }} attention
                  </span>
                }
                @if (!frozen) {
                  @if (!region.Warning) {
                    <span class="mj-sheets-region-meta">
                      {{ table.LastRefreshedAt ? 'Refreshed ' + FormatRelativeTime(table.LastRefreshedAt) : 'Not refreshed' }}
                      · {{ table.LastRowCount ?? 0 }} rows
                    </span>
                  }
                  @if (CanEdit) {
                    <button type="button" class="mj-sheets-mini-btn" data-testid="sheets-freshness-refresh"
                      (click)="RefreshSingleLiveTable(table)" title="Refresh">
                      <i class="fa-solid fa-rotate"></i> <span>Refresh</span>
                    </button>
                    @if (CanManageDocumentLocks) {
                      <button type="button" class="mj-sheets-mini-btn" data-testid="sheets-freshness-freeze"
                        (click)="PromptFreezeLiveTable(table)" title="Freeze Snapshot">
                        <i class="fa-solid fa-snowflake"></i> Freeze Snapshot
                      </button>
                    }
                  }
                }
              }
            }
            @if (frozenTables.length) {
              <div class="mj-sheets-drift-banner" data-testid="sheets-frozen-drift-banner"
                [hidden]="regions[FreshnessIndex]?.Table?.Mode !== 'Frozen'">
                @for (ft of frozenTables; track ft.TableID) {
                  <span [hidden]="ft !== regions[FreshnessIndex]?.Table" class="mj-sheets-region-meta"
                    [attr.data-testid]="'sheets-frozen-chip-' + ft.TableID">
                    @if (IsLiveTableSnapshotVerified(ft)) {
                      @let verified = GetLiveTablePreVerifiedSnapshot(ft);
                      <i class="fa-solid fa-shield-halved"></i> HMAC-SHA256 Signed
                      @if (verified?.FrozenByUserName || ft.FrozenSnapshot?.FrozenByUserName || ft.FrozenSnapshot?.FrozenByUserID; as signer) {
                        · {{ signer }}
                      }
                      @if (verified?.FrozenAt || ft.FrozenSnapshot?.FrozenAt; as stamp) {
                        · {{ stamp | date:'mediumDate' }}
                      }
                    }
                  </span>
                }
                <button type="button" class="mj-sheets-mini-btn" data-testid="sheets-compare-frozen-live-btn"
                  title="Compare all frozen tables with live data" (click)="CompareFrozenTablesWithLive()">Compare Live</button>
                @if (CanEdit && CanManageDocumentLocks) {
                  <button type="button" class="mj-sheets-mini-btn" data-testid="sheets-refreeze-all-btn"
                    title="Re-freeze all frozen tables" aria-label="Re-freeze all frozen tables" (click)="RefreezeAllFrozenTables()">
                    <i class="fa-solid fa-rotate"></i>
                  </button>
                  <button type="button" class="mj-sheets-mini-btn" data-testid="sheets-switch-all-live-btn"
                    (click)="SwitchAllFrozenTablesToLive()">{{ frozenTables.length > 1 ? 'Go live (all)' : 'Go live' }}</button>
                }
              </div>
            }
            @let comparisons = FrozenDriftComparisonResults;
            @if (comparisons.length > 0) {
              <div class="mj-sheets-drift-popover" data-testid="sheets-drift-comparison-popover">
                <div class="mj-sheets-drift-popover-header">
                  <strong>Live vs. Frozen Drift Delta</strong>
                  <button
                    type="button"
                    class="mj-sheets-banner-close"
                    (click)="ClearFrozenDriftComparisons()"
                    aria-label="Close comparison"
                  >
                    <i class="fa-solid fa-xmark"></i>
                  </button>
                </div>
                @for (d of comparisons; track d.TableID) {
                  <div class="mj-sheets-drift-row" [attr.data-testid]="'sheets-drift-row-' + d.TableID">
                    <strong>{{ d.Title }}</strong>
                    <span [class.mj-sheets-drift-error]="d.Status === 'failed'">{{ d.SummaryText }}</span>
                  </div>
                }
              </div>
            }
          </div>
        }

        <!-- Main Body: Grid + Worksheet Objects + Optional Right Comments Drawer -->
        <div class="mj-sheets-workspace-body">
          <div class="mj-sheets-main-pane">
            @if (FallbackXlsxBytes) {
              <div class="mj-sheets-grid-scroll" data-testid="sheets-xlsx-readonly-fallback">
                <mj-xlsx-preview [ArrayBuffer]="FallbackXlsxBytes"></mj-xlsx-preview>
              </div>
            } @else {
            <!-- Interactive A1 Grid -->
            <div
              #sheetsGridContainer
              class="mj-sheets-grid-scroll"
              tabindex="0"
              data-testid="sheets-grid-container"
              (copy)="OnGridCopy($event)"
              (paste)="OnGridPaste($event)"
            >
              <div class="mj-sheets-grid-canvas" data-testid="sheets-grid-canvas">
              <table
                class="mj-sheets-grid-table"
                role="grid"
                [attr.aria-label]="ActiveSheet.Name"
                (mouseup)="OnCellMouseUp()"
                (mouseleave)="OnCellMouseUp()"
              >
                <thead>
                  <tr>
                    <th class="mj-sheets-corner-header">#</th>
                    @for (col of VisibleColumns; track col.ColumnID) {
                      <th
                        class="mj-sheets-col-header"
                        [class.selected]="col.Letter === ActiveColumnLetter"
                        [class.in-range]="IsColumnInSelectedRange(col.Index)"
                        [class.mj-sheets-frozen-col]="col.Index <= ActiveSheet.FrozenColumns"
                        [style.left.px]="col.Index <= ActiveSheet.FrozenColumns ? GetFrozenColumnLeftPx(col.Index) : null"
                        [style.min-width.px]="(col.Width ?? 14) * 8"
                        [attr.data-col-id]="col.ColumnID"
                        [attr.data-testid]="'sheet-col-header-' + col.Letter"
                        (click)="SelectColumnHeader(col.Letter, $event)"
                        (contextmenu)="OnColumnHeaderContextMenu($event, col)"
                      >
                        <div class="mj-sheets-col-header-inner">
                          <span class="mj-sheets-col-letter">{{ col.Letter }}</span>
                          @if (col.Header) {
                            <span class="mj-sheets-col-custom-label">{{ col.Header }}</span>
                          }
                          @if (ActiveSheet.SortSpec?.ColumnLetter === col.Letter) {
                            <i
                              class="fa-solid"
                              [class.fa-caret-up]="ActiveSheet.SortSpec?.Direction === 'asc'"
                              [class.fa-caret-down]="ActiveSheet.SortSpec?.Direction === 'desc'"
                            ></i>
                          }
                        </div>
                        @if (CanEdit) {
                          <span
                            class="mj-sheets-col-resize-handle"
                            title="Drag to resize column"
                            [attr.data-testid]="'sheet-col-resize-' + col.Letter"
                            (mousedown)="StartColumnResize(col.ColumnID, $event)"
                            (click)="$event.stopPropagation()"
                          ></span>
                        }
                      </th>
                    }
                  </tr>
                </thead>
                <tbody>
                  @for (row of VisibleRows; track row.RowID) {
                    <tr
                      [ngClass]="GetFinancialRowClass(row.Index)"
                      [class.mj-sheets-frozen-row]="row.Index <= ActiveSheet.FrozenRows"
                      [style.height.px]="row.Height ?? null"
                      [attr.data-row-id]="row.RowID"
                    >
                      <td
                        class="mj-sheets-row-header"
                        [class.selected]="row.Index === ActiveRowIndex"
                        [class.in-range]="IsRowInSelectedRange(row.Index)"
                        [style.top.px]="row.Index <= ActiveSheet.FrozenRows ? GetFrozenRowTopPx(row.Index) : null"
                        [attr.data-testid]="'sheet-row-header-' + row.Index"
                        (click)="SelectRowHeader(row.Index, $event)"
                        (contextmenu)="OnRowHeaderContextMenu($event, row.Index)"
                      >
                        {{ row.Index }}
                        @if (CanEdit) {
                          <span
                            class="mj-sheets-row-resize-handle"
                            title="Drag to resize row"
                            [attr.data-testid]="'sheet-row-resize-' + row.Index"
                            (mousedown)="StartRowResize(row.RowID, $event)"
                            (click)="$event.stopPropagation()"
                          ></span>
                        }
                      </td>
                      @for (col of VisibleColumns; track col.ColumnID) {
                        @let addr = col.Letter + row.Index;
                        @let mergeSpan = GetMergedCellSpan(row.Index, col.Index);
                        @if (!mergeSpan.isCovered) {
                        @let cell = ActiveSheet.Cells[addr];
                        @let listRule = GetCellListValidationRule(addr);
                        @let condTone = GetConditionalTone(cell);
                        @let peerColor = GetCellCollaboratorBorderColor(row.Index, col.Index);
                        @let peerBadge = GetCellPrimaryCollaboratorBadge(row.Index, col.Index);
                        @let cellComments = GetCellCommentThreads(row.Index, col.Index);
                        @let cellPendingSuggestions = ShowInlineSuggestions ? GetCellPendingSuggestions(row.Index, col.Index) : [];
                        @let primarySuggestion = cellPendingSuggestions.length > 0 ? cellPendingSuggestions[0] : null;
                        @let suggestedDisplay = primarySuggestion ? GetSuggestedDisplayValue(primarySuggestion, cell) : '';
                        @let suggestionDelta = primarySuggestion ? GetSuggestionNumericDeltaBadge(primarySuggestion, cell) : null;
                        @let isPointed = IsCellInFormulaPointedRange(row.Index, col.Index);
                        <td
                          class="mj-sheets-cell"
                          [attr.data-bound-mode]="GetBoundMode(regions, row.Index, col.Index)"
                          [attr.colspan]="mergeSpan.colspan > 1 ? mergeSpan.colspan : null"
                          [attr.rowspan]="mergeSpan.rowspan > 1 ? mergeSpan.rowspan : null"
                          [class.merged]="mergeSpan.colspan > 1 || mergeSpan.rowspan > 1"
                          [class.active]="addr === ActiveCellAddress"
                          [class.in-range]="IsAddressInSelectedRange(row.Index, col.Index)"
                          [class.has-pending-suggestion]="!!primarySuggestion"
                          [attr.data-has-suggestion]="primarySuggestion ? 'true' : null"
                          [attr.title]="primarySuggestion ? (primarySuggestion.AuthorName + ': ' + (primarySuggestion.CurrentDisplayValue || GetCellDisplayText(cell) || '(empty)') + ' → ' + suggestedDisplay + (suggestionDelta ? ' (' + suggestionDelta + ')' : '') + (primarySuggestion.Rationale ? ' — ' + primarySuggestion.Rationale : '')) : null"
                          [class.formula-pointed]="isPointed"
                          [class.formula-pointed-top]="isPointed && row.Index === FormulaPointedRange?.MinRow"
                          [class.formula-pointed-bottom]="isPointed && row.Index === FormulaPointedRange?.MaxRow"
                          [class.formula-pointed-left]="isPointed && col.Index === FormulaPointedRange?.MinCol"
                          [class.formula-pointed-right]="isPointed && col.Index === FormulaPointedRange?.MaxCol"
                          [attr.data-formula-pointed]="isPointed ? 'true' : null"
                          [class.mj-sheets-frozen-col]="col.Index <= ActiveSheet.FrozenColumns"
                          [style.left.px]="col.Index <= ActiveSheet.FrozenColumns ? GetFrozenColumnLeftPx(col.Index) : null"
                          [style.top.px]="row.Index <= ActiveSheet.FrozenRows ? GetFrozenRowTopPx(row.Index) : null"
                          [class.mj-sheets-cell-cut-source]="IsCellInCutSource(row.Index, col.Index)"
                          [class.has-peer-selection]="!!peerColor"
                          [style.--mj-sheets-peer-color]="peerColor"
                          [style.color]="cell?.Style?.TextColor || null"
                          [style.background-color]="primarySuggestion ? null : cell?.Style?.BackgroundColor || null"
                          [class.has-comment]="cellComments.length > 0"
                          [class.has-formula]="!!cell?.Formula"
                          [class.is-bold]="!!cell?.Style?.Bold"
                          [class.is-italic]="!!cell?.Style?.Italic"
                          [class.align-right]="IsNumericOrRightAligned(cell)"
                          [class.align-center]="cell?.Style?.HorizontalAlign === 'center'"
                          [class.access-denied]="!!cell?.AccessDenied"
                          [class.tone-success]="condTone === 'success'"
                          [class.tone-warning]="condTone === 'warning'"
                          [class.tone-danger]="condTone === 'danger'"
                          [class.tone-info]="condTone === 'info'"
                          [attr.data-row-id]="row.RowID"
                          [attr.data-col-id]="col.ColumnID"
                          [attr.data-address]="addr"
                          [attr.data-testid]="'sheet-cell-' + addr"
                          (mousedown)="OnCellMouseDown(row.Index, col.Index, $event)"
                          (mouseup)="OnCellMouseUp()"
                          (click)="OnCellClick(row.Index, col.Index, $event)"
                          (dblclick)="BeginInlineCellEdit(row.Index, col.Index)"
                          (contextmenu)="OnCellContextMenu($event, row.Index, col.Index)"
                        >
                          @if (peerBadge) {
                            <span
                              class="mj-sheets-peer-cell-badge"
                              [style.background]="peerBadge.Color"
                              [title]="peerBadge.ActionSummary || peerBadge.Name"
                              [attr.data-testid]="'sheet-peer-badge-' + addr"
                            >
                              @if (peerBadge.IsAgent) {
                                <i class="fa-solid fa-robot"></i>
                              }
                              {{ peerBadge.AgentName || peerBadge.Name }}
                              @if (peerBadge.ActingForUserName) {
                                <span class="mj-sheets-peer-cell-actor">for {{ peerBadge.ActingForUserName }}</span>
                              }
                            </span>
                          }
                          @if (InlineEditingAddress === addr && (!FormulaEditOriginSheetID || ActiveSheet.SheetID === FormulaEditOriginSheetID) && CanEdit) {
                            <input
                              #inlineCellInput
                              type="text"
                              class="mj-sheets-inline-cell-input"
                              [(ngModel)]="InlineEditValue"
                              (ngModelChange)="OnInlineEditValueChange($event)"
                              (mousedown)="$event.stopPropagation()"
                              (click)="$event.stopPropagation()"
                              (dblclick)="$event.stopPropagation()"
                              (blur)="OnInlineCellBlur()"
                              (keydown)="OnInlineEditKeyDown($event)"
                              data-testid="sheet-inline-cell-input"
                            />
                          } @else {
                            <div class="mj-sheets-cell-content">
                              @if (cell?.AccessDenied) {
                                <span
                                  class="mj-sheets-access-denied-pill"
                                  [title]="cell?.ErrorMessage || 'Viewer access denied'"
                                  [attr.data-testid]="'sheet-cell-denied-' + addr"
                                >
                                  <i class="fa-solid fa-lock"></i> #MJ_ACCESS_DENIED!
                                </span>
                              } @else if (listRule && CanEdit && addr === ActiveCellAddress) {
                                <select
                                  class="mj-sheets-validation-select"
                                  [ngModel]="cell?.RawValue ?? ''"
                                  (ngModelChange)="OnValidationDropdownChanged(row.Index, col.Index, $event)"
                                  (mousedown)="$event.stopPropagation()"
                                  (click)="$event.stopPropagation()"
                                  [attr.data-testid]="'sheet-validation-select-' + addr"
                                >
                                  <option value="">-- Select --</option>
                                  @for (opt of listRule.AllowedValues ?? []; track opt) {
                                    <option [value]="opt">{{ opt }}</option>
                                  }
                                </select>
                              } @else if (TryParseSparklineCell(cell); as spark) {
                                <svg
                                  class="mj-sheets-sparkline"
                                  [attr.viewBox]="'0 0 ' + spark.Width + ' ' + spark.Height"
                                  [attr.data-spark-type]="spark.Type"
                                  [attr.aria-label]="'Sparkline (' + spark.Count + ' points)'"
                                  data-testid="sheet-cell-sparkline"
                                >
                                  @if (spark.Type === 'bar' || spark.Type === 'winloss') {
                                    @for (bar of spark.Bars; track $index) {
                                      <rect
                                        [attr.x]="bar.X"
                                        [attr.y]="bar.Y"
                                        [attr.width]="bar.W"
                                        [attr.height]="bar.H"
                                        [attr.fill]="bar.Positive ? 'var(--mj-brand-primary, #4f46e5)' : 'var(--mj-status-error, #dc2626)'"
                                        rx="1"
                                      ></rect>
                                    }
                                  } @else {
                                    <polyline
                                      fill="none"
                                      stroke="var(--mj-brand-primary, #4f46e5)"
                                      stroke-width="1.6"
                                      stroke-linecap="round"
                                      stroke-linejoin="round"
                                      [attr.points]="spark.PolylinePoints"
                                    ></polyline>
                                  }
                                </svg>
                              } @else if (primarySuggestion) {
                                <div class="mj-sheets-cell-suggestion-stack" [attr.data-testid]="'sheet-cell-suggestion-' + addr">
                                  <del class="mj-sheets-cell-suggestion-del">{{ primarySuggestion.CurrentDisplayValue || GetCellDisplayText(cell) || '(empty)' }}</del>
                                  <span class="mj-sheets-cell-suggestion-new-row">
                                    <ins class="mj-sheets-cell-suggestion-ins">{{ suggestedDisplay }}</ins>
                                    @if (suggestionDelta) {
                                      <span class="mj-sheets-cell-suggestion-delta" [attr.title]="'Numeric delta: ' + suggestionDelta">{{ suggestionDelta }}</span>
                                    }
                                  </span>
                                </div>
                              } @else {
                                <span class="mj-sheets-cell-text">{{ GetCellDisplayText(cell) }}</span>
                              }
                              @if (cell?.Formula) {
                                <span class="mj-sheets-formula-corner" [title]="cell?.Formula || ''"></span>
                              }
                              @if (cell?.ValidationError) {
                                <span
                                  class="mj-sheets-validation-badge"
                                  [title]="cell?.ValidationError || ''"
                                >
                                  !
                                </span>
                              }
                            </div>
                            @if (addr === ActiveCellAddress && CanEdit) {
                              <span
                                class="mj-sheets-fill-handle"
                                title="Drag to auto-fill series or formulas"
                                [attr.data-testid]="'sheet-fill-handle-' + addr"
                                (mousedown)="StartFillHandleDrag($event)"
                                (click)="$event.stopPropagation()"
                              ></span>
                            }
                            @if (cellComments.length > 0) {
                              <span
                                class="mj-sheets-comment-corner"
                                [attr.data-testid]="'sheet-comment-corner-' + addr"
                                (click)="OpenCommentThreadFromCell(cellComments[0], $event)"
                              ></span>
                              <div
                                class="mj-sheets-comment-hover-bubble"
                                [attr.data-testid]="'sheet-comment-bubble-' + addr"
                                (click)="OpenCommentThreadFromCell(cellComments[0], $event)"
                              >
                                @for (thread of cellComments; track thread.ConversationID) {
                                  <div class="mj-sheets-comment-bubble-thread">
                                    <div class="mj-sheets-comment-bubble-header">
                                      <span class="mj-sheets-comment-bubble-author">
                                        <i class="fa-solid fa-comment-dots"></i>
                                        {{ thread.Messages[0]?.UserName || 'Comment' }}
                                      </span>
                                      <span class="mj-sheets-comment-bubble-anchor">{{ FormatFriendlyAnchorLabel(thread.AnchorLabel, thread.AnchorKey) }}</span>
                                    </div>
                                    <div class="mj-sheets-comment-bubble-body">
                                      <mj-comment-mention-text
                                        [Provider]="ProviderToUse"
                                        [Text]="thread.Messages[thread.Messages.length - 1]?.Message || ''"
                                      ></mj-comment-mention-text>
                                    </div>
                                    @if (thread.Messages.length > 1) {
                                      <div class="mj-sheets-comment-bubble-meta">
                                        {{ thread.Messages.length }} messages · {{ thread.Status }}
                                      </div>
                                    }
                                  </div>
                                }
                              </div>
                            }
                          }
                        </td>
                        }
                      }
                    </tr>
                  }
                </tbody>
              </table>

              <!-- Floating In-Sheet Range Charts (Placement === 'sheet') -->
              @for (chart of FloatingCharts; track chart.ChartID) {
                <div
                  class="mj-sheets-floating-chart mj-sheets-object-card mj-sheets-chart-card"
                  [style.left.px]="GetFloatingChartLeftPx(chart)"
                  [style.top.px]="GetFloatingChartTopPx(chart)"
                  [style.width.px]="chart.WidthPx ?? 400"
                  [style.min-height.px]="chart.HeightPx ?? 240"
                  [attr.data-testid]="'sheet-floating-chart-' + chart.ChartID"
                  [attr.data-chart-id]="chart.ChartID"
                  (mousedown)="$event.stopPropagation()"
                  (dblclick)="OpenChartEditorModal(chart, $event)"
                  (contextmenu)="OnChartContextMenu($event, chart)"
                >
                  <ng-container
                    [ngTemplateOutlet]="chartCardTpl"
                    [ngTemplateOutletContext]="{ chart: chart, floating: true }"
                  ></ng-container>
                  @if (CanEdit) {
                    <span
                      class="mj-sheets-chart-resize-handle"
                      title="Drag to resize chart"
                      [attr.data-testid]="'sheet-chart-resize-' + chart.ChartID"
                      (mousedown)="StartChartResize(chart, $event)"
                    ></span>
                  }
                </div>
              }
              </div>
            </div>

            <!-- Bottom Multi-Worksheet Tab Bar -->
            <div class="mj-sheets-tab-bar" data-testid="sheets-tab-bar">
              <div class="mj-sheets-tabs-list" role="tablist">
                @for (ws of Workbook.Worksheets; track ws.SheetID) {
                  <div
                    class="mj-sheets-tab-pill"
                    [class.active]="ws.SheetID === ActiveSheet.SheetID"
                    (mousedown)="OnWorksheetTabMouseDown(ws.SheetID, $event)"
                    (click)="SelectWorksheet(ws.SheetID)"
                    (dblclick)="BeginRenameWorksheetTab(ws.SheetID, $event)"
                    (contextmenu)="OnWorksheetTabContextMenu($event, ws)"
                    [attr.data-testid]="'sheet-tab-' + ws.SheetID"
                  >
                    <i class="fa-solid fa-table"></i>
                    @if (RenamingSheetID === ws.SheetID) {
                      <input
                        type="text"
                        class="mj-sheets-tab-rename-input"
                        [(ngModel)]="RenameSheetDraftName"
                        (click)="$event.stopPropagation()"
                        (keydown.enter)="CommitRenameWorksheetTab()"
                        (keydown.escape)="CancelRenameWorksheetTab()"
                        (blur)="CommitRenameWorksheetTab()"
                        aria-label="Rename Worksheet"
                        data-testid="sheet-tab-rename-input"
                      />
                    } @else {
                      <span>{{ ws.Name }}</span>
                    }
                    @if (CanEdit && Workbook.Worksheets.length > 1) {
                      <button
                        type="button"
                        class="mj-sheets-tab-close"
                        (click)="DeleteWorksheetTab(ws.SheetID, $event)"
                        [disabled]="!!GetWorksheetDeleteBlockedReason(ws)"
                        [title]="GetWorksheetDeleteBlockedReason(ws) || 'Delete Worksheet'"
                        [attr.data-testid]="'sheet-delete-tab-' + ws.SheetID"
                      >
                        <i class="fa-solid fa-xmark"></i>
                      </button>
                    }
                  </div>
                }
                @if (CanEdit) {
                  <button
                    type="button"
                    class="mj-sheets-add-tab-btn"
                    (click)="AddNewWorksheetTab()"
                    title="Add Worksheet"
                    data-testid="sheet-add-tab-btn"
                  >
                    <i class="fa-solid fa-plus"></i> Add Sheet
                  </button>
                }
              </div>

                <div class="mj-sheets-tab-stats" data-testid="sheets-tab-stats">
                  <span>Cells: {{ PopulatedCellCount }}</span>
                  <span>Formulas: {{ FormulaCellCount }}</span>
                  <span>Live Tables: {{ ActiveSheet.LiveTables.length }}</span>
                  <span>Charts: {{ ActiveSheet.Charts.length }}</span>
                </div>
              </div>
            }
          </div>

          @if (ShowChartsPanel && !FallbackXlsxBytes) {
            @if (IsNarrowHost) {
              <button type="button" class="mj-sheets-panel-backdrop" data-testid="sheets-charts-backdrop"
                aria-label="Dismiss charts" (click)="ToggleChartsPanel()"></button>
            } @else {
              <div class="mj-sheets-objects-splitter" data-testid="sheets-objects-splitter"
                role="separator" tabindex="0" aria-label="Charts panel width" aria-orientation="vertical"
                [attr.aria-valuenow]="ResolvedObjectsPaneWidthPx"
                title="Drag to resize charts · Double-click to reset width"
                (keydown)="OnChartsSplitterKeydown($event)" (mousedown)="StartObjectsPaneResize($event)"
                (dblclick)="ResetObjectsPaneWidth()">
                <span class="mj-sheets-objects-splitter-pill"></span>
              </div>
            }
            <aside class="mj-sheets-objects-strip" data-testid="sheets-objects-strip"
              aria-label="Charts &amp; Model Insights" [class.overlay]="IsNarrowHost"
              [style.width.px]="ResolvedObjectsPaneWidthPx">
              <header class="mj-sheets-panel-title">
                <i class="fa-solid fa-chart-column"></i>
                <strong>Charts &amp; Model Insights</strong>
                <button #chartsClose type="button" class="mj-sheets-mini-btn" aria-label="Close charts"
                  data-testid="sheets-close-charts-panel-btn" (click)="ToggleChartsPanel()">
                  <i class="fa-solid fa-xmark"></i>
                </button>
              </header>
              <!-- Docked Range Charts (§ 6.3, Accept #5) -->
              @if (DockedCharts.length > 0) {
                <div class="mj-sheets-objects-section" data-testid="sheets-charts-section">
                  <div class="mj-sheets-cards-row">
                    @for (chart of DockedCharts; track chart.ChartID) {
                      <div
                        class="mj-sheets-object-card mj-sheets-chart-card"
                        [attr.data-testid]="'sheet-chart-card-' + chart.ChartID"
                        (dblclick)="OpenChartEditorModal(chart, $event)"
                        (contextmenu)="OnChartContextMenu($event, chart)"
                      >
                        <ng-container
                          [ngTemplateOutlet]="chartCardTpl"
                          [ngTemplateOutletContext]="{ chart: chart, floating: false }"
                        ></ng-container>
                      </div>
                    }
                  </div>
                </div>
              }

              <section class="mj-sheets-object-card mj-sheets-model-insights" data-testid="sheets-model-insights">
                <strong>Model Insights</strong>
                @let formulas = FormulaCellCount;
                @let tables = ActiveSheet.LiveTables.length;
                <div>{{ formulas }} {{ formulas === 1 ? 'formula' : 'formulas' }} · {{ tables }} {{ tables === 1 ? 'live table' : 'live tables' }} · {{ PendingSuggestionCount }} pending</div>
                @if (FirstPendingSuggestion; as suggestion) {
                  <button type="button" class="mj-sheets-mini-btn" (click)="JumpToSuggestion(suggestion)"
                    data-testid="sheets-jump-to-suggestion">
                    <i class="fa-solid fa-wand-magic-sparkles"></i> {{ suggestion.Range }} · Pending
                  </button>
                }
              </section>
              <!-- Bound Live Tables -->
              @if (ActiveSheet.LiveTables && ActiveSheet.LiveTables.length > 0) {
                <div class="mj-sheets-objects-section" data-testid="sheets-live-tables-section">
                  <div class="mj-sheets-section-header">
                    <i class="fa-solid fa-table-list"></i>
                    <span>Bound MJ Live Tables ({{ ActiveSheet.LiveTables.length }})</span>
                  </div>
                  <div class="mj-sheets-cards-row">
                    @for (table of ActiveSheet.LiveTables; track table.TableID) {
                      <div
                        class="mj-sheets-object-card"
                        [class.has-error]="!!table.AccessDenied"
                        [attr.data-testid]="'sheet-live-table-card-' + table.TableID"
                        (contextmenu)="OnLiveTableContextMenu($event, table)"
                      >
                        <div class="mj-sheets-card-top">
                          <div>
                            <strong class="mj-sheets-card-title">{{ table.Title }}</strong>
                            <span class="mj-sheets-card-meta">
                              {{ table.SourceType }}:
                              {{ table.EntityName || table.QueryName || table.QueryID }}
                              &#64; {{ table.AnchorCell }}
                            </span>
                          </div>
                          <span
                            class="mj-sheets-mode-badge"
                            [class.frozen]="table.Mode === 'Frozen'"
                            [attr.data-testid]="'sheet-table-mode-' + table.TableID"
                          >
                            @if (table.Mode === 'Frozen') {
                              <i class="fa-solid fa-snowflake"></i> Frozen Snapshot
                            } @else {
                              <i class="fa-solid fa-bolt"></i> Live (Viewer-Scoped)
                            }
                          </span>
                        </div>

                        @if (table.CalculatedColumns && table.CalculatedColumns.length > 0) {
                          <div class="mj-sheets-calc-cols">
                            @for (cc of table.CalculatedColumns; track cc.Header) {
                              <span class="mj-sheets-calc-pill">
                                <i class="fa-solid fa-calculator"></i>
                                {{ cc.Header }}: <code>{{ cc.FormulaTemplate }}</code>
                              </span>
                            }
                          </div>
                        }

                        @if (table.Mode === 'Frozen' && table.FrozenSnapshot) {
                          @if (IsLiveTableSnapshotVerified(table)) {
                            @let preVerifiedTable = GetLiveTablePreVerifiedSnapshot(table);
                            <div
                              class="mj-sheets-table-provenance"
                              [attr.data-testid]="'sheet-frozen-provenance-' + table.TableID"
                            >
                              <i class="fa-solid fa-shield-halved"></i>
                              <span>
                                Frozen snapshot captured at {{ table.FrozenSnapshot.FrozenAt || preVerifiedTable?.FrozenAt }}
                                @if (table.FrozenSnapshot.FrozenByUserName || preVerifiedTable?.FrozenByUserName || table.FrozenSnapshot.FrozenByUserID) {
                                  by
                                  <strong>{{
                                    table.FrozenSnapshot.FrozenByUserName ||
                                      preVerifiedTable?.FrozenByUserName ||
                                      table.FrozenSnapshot.FrozenByUserID
                                  }}</strong>
                                }
                              </span>
                            </div>
                          } @else {
                            <div
                              class="mj-sheets-table-error"
                              data-testid="unverified-snapshot-banner"
                              [attr.data-table-id]="table.TableID"
                            >
                              <i class="fa-solid fa-triangle-exclamation"></i>
                              <span>Unverified Snapshot — signature missing or invalid</span>
                            </div>
                          }
                        }

                        @if (table.AccessDenied || table.LastError) {
                          <div
                            class="mj-sheets-table-error"
                            [attr.data-testid]="'sheet-table-error-' + table.TableID"
                          >
                            <i class="fa-solid fa-shield-halved"></i>
                            <span>{{ table.LastError || 'Access denied for current viewer.' }}</span>
                          </div>
                        }

                        <div class="mj-sheets-card-actions">
                          <span class="mj-sheets-row-count">
                            {{ table.LastRowCount ?? 0 }} rows
                            @if (table.FrozenSnapshot?.FrozenAt) {
                              · Frozen {{ table.FrozenSnapshot?.FrozenAt | slice: 0 : 19 }}
                            }
                          </span>
                          <div class="mj-sheets-action-btns">
                            @if (CanEdit && table.Mode !== 'Frozen') {
                              <button
                                type="button"
                                class="mj-sheets-mini-btn"
                                (click)="RefreshSingleLiveTable(table)"
                                [attr.data-testid]="'sheet-table-refresh-' + table.TableID"
                              >
                                <i class="fa-solid fa-rotate"></i> Refresh
                              </button>
                            }
                            @if (CanEdit && CanManageDocumentLocks) {
                              @if (table.Mode === 'Live') {
                                <button
                                  type="button"
                                  class="mj-sheets-mini-btn"
                                  (click)="PromptFreezeLiveTable(table)"
                                  [attr.data-testid]="'sheet-table-freeze-' + table.TableID"
                                >
                                  <i class="fa-solid fa-snowflake"></i> Freeze Snapshot
                                </button>
                              } @else {
                                <button
                                  type="button"
                                  class="mj-sheets-mini-btn"
                                  (click)="UnfreezeLiveTable(table)"
                                  [attr.data-testid]="'sheet-table-unfreeze-' + table.TableID"
                                >
                                  <i class="fa-solid fa-bolt"></i> Unfreeze
                                </button>
                              }
                            }
                          </div>
                        </div>
                      </div>
                    }
                  </div>
                </div>
              }

              <!-- Embedded Artifacts / Whiteboards (§ 3.4.1) -->
              @if (ActiveSheet.EmbeddedArtifacts && ActiveSheet.EmbeddedArtifacts.length > 0) {
                <div class="mj-sheets-objects-section" data-testid="sheets-embedded-artifacts-section">
                  <div class="mj-sheets-section-header">
                    <i class="fa-solid fa-chalkboard"></i>
                    <span>Embedded Artifacts ({{ ActiveSheet.EmbeddedArtifacts.length }})</span>
                  </div>
                  <div class="mj-sheets-cards-row">
                    @for (emb of ActiveSheet.EmbeddedArtifacts; track emb.EmbedID) {
                      @let childVer = EmbeddedArtifactVersions[emb.EmbedID];
                      @let isEditingEmb = IsEditingEmbeddedArtifact(emb);
                      <div
                        class="mj-sheets-object-card mj-sheets-ole-card"
                        [style.flex-basis.px]="emb.WidthPx && emb.WidthPx > 0 ? emb.WidthPx : 560"
                        [attr.data-testid]="'sheet-embedded-artifact-' + emb.EmbedID"
                        (contextmenu)="OnEmbeddedArtifactContextMenu($event, emb)"
                      >
                        <div class="mj-sheets-card-top">
                          <div>
                            <strong class="mj-sheets-card-title">{{ emb.Title }}</strong>
                            <span class="mj-sheets-card-meta">
                              {{ emb.ArtifactTypeName }} · Anchor {{ emb.AnchorCell }} ·
                              Delegate Inherited
                            </span>
                          </div>
                          <div class="mj-sheets-action-btns">
                            @if (CanEdit && emb.AllowInlineEdit !== false) {
                              <button
                                type="button"
                                class="mj-sheets-mini-btn"
                                [attr.data-testid]="'toggle-inline-ole-btn-' + emb.EmbedID"
                                (click)="ToggleInlineEmbeddedArtifactEdit(emb)"
                              >
                                <i class="fa-solid" [ngClass]="isEditingEmb ? 'fa-check' : 'fa-pen-nib'"></i>
                                <span>{{ isEditingEmb ? 'Done Inline Editing' : 'Edit Inline Canvas' }}</span>
                              </button>
                            } @else {
                              <span class="mj-sheets-mode-badge frozen">
                                <i class="fa-solid fa-lock"></i> Read-Only
                              </span>
                            }
                            @if (emb.ArtifactID) {
                              <button
                                type="button"
                                class="mj-sheets-mini-btn"
                                title="Open artifact in full view"
                                [attr.data-testid]="'open-inline-ole-btn-' + emb.EmbedID"
                                (click)="OpenEmbeddedArtifactRecord(emb)"
                              >
                                <i class="fa-solid fa-up-right-from-square"></i>
                                <span>Open</span>
                              </button>
                            }
                          </div>
                        </div>
                        <div
                          class="mj-sheets-ole-host"
                          [style.height.px]="emb.HeightPx && emb.HeightPx > 0 ? emb.HeightPx : 380"
                          [attr.data-testid]="'sheet-ole-host-' + emb.EmbedID"
                        >
                          @let embError = EmbeddedArtifactErrors[emb.EmbedID];
                          @if (IsUniversalFrameEmbed(emb)) {
                            <mj-artifact-embed-frame
                              [Provider]="Provider"
                              [HostArtifactID]="artifactVersion.ArtifactID || null"
                              [PageID]="emb.PageID || null"
                              [Spec]="GetEmbedSpecForSheetEmbed(emb)"
                              [EntityName]="emb.EntityName || null"
                              [ArtifactTypeName]="emb.ArtifactTypeName || null"
                              [DriverClass]="emb.DriverClass || null"
                              [FrozenSnapshot]="emb.FrozenSnapshot || null"
                              [SnapshotVerified]="IsSheetEmbedSnapshotVerified(emb)"
                              [Editable]="CanEdit"
                              [ShowHeader]="false"
                              [Compact]="true"
                              [AncestorArtifactIDs]="EffectiveAncestorArtifactIDs"
                              (DisplayModeChanged)="OnSheetEmbedDisplayModeChanged(emb, $event)"
                              (ViewTypeOverrideChanged)="OnSheetEmbedViewTypeChanged(emb, $event)"
                              (OpenInTabRequested)="OnSheetEmbedOpenInTab($event)"
                              (RemoveRequested)="RemoveEmbeddedArtifact(emb)"
                              (OpenEntityRecord)="OpenEntityRecord.emit($event)"
                              (NavigationRequested)="navigationRequest?.emit($event)"
                              (ContentCommitted)="OnEmbeddedArtifactCommitted(emb, $event)"
                              (LiveDiagramSceneResolved)="OnSheetEmbedLiveSceneResolved(emb, $event)"
                            ></mj-artifact-embed-frame>
                          } @else if (childVer) {
                            <mj-artifact-type-plugin-viewer
                              [Provider]="Provider"
                              [artifactVersion]="childVer"
                              [ArtifactTypeName]="emb.ArtifactTypeName"
                              [readonly]="!isEditingEmb"
                              [AncestorArtifactIDs]="EffectiveAncestorArtifactIDs"
                              (ContentCommitted)="OnEmbeddedArtifactCommitted(emb, $event)"
                            ></mj-artifact-type-plugin-viewer>
                          } @else if (embError) {
                            <div
                              class="mj-sheets-ole-fallback mj-sheets-ole-error"
                              [attr.data-testid]="'sheet-ole-error-' + emb.EmbedID"
                            >
                              <i class="fa-solid fa-triangle-exclamation"></i>
                              <span>{{ embError }}</span>
                            </div>
                          } @else {
                            <div class="mj-sheets-ole-fallback">
                              <i class="fa-solid fa-diagram-project"></i>
                              <span>Loading {{ emb.ArtifactTypeName }} ({{ emb.Title }})…</span>
                            </div>
                          }
                        </div>
                      </div>
                    }
                  </div>
                </div>
              }
            </aside>
          }

          <!-- Right Anchored SheetRange Comments Drawer (Margin Card Rail) -->
          @if (ShowCommentsDrawer) {
            <aside class="mj-sheets-comments-drawer" data-testid="sheets-comments-drawer">
              <div class="mj-sheets-drawer-header">
                <div class="mj-sheets-drawer-header-meta">
                  <h4>Anchored Range Comments</h4>
                  <span class="mj-sheets-drawer-subtitle">
                    Pinned to <code>{{ ActiveSheet.Name }}!{{ SelectedRange }}</code>
                  </span>
                </div>
                <button
                  type="button"
                  class="mj-sheets-mini-btn"
                  aria-label="Close comments drawer"
                  (click)="ShowCommentsDrawer = false"
                >
                  <i class="fa-solid fa-xmark"></i>
                </button>
              </div>

              <div class="mj-sheets-comment-filters" role="tablist" aria-label="Filter comment threads">
                <button
                  type="button"
                  role="tab"
                  class="mj-sheets-filter-pill"
                  [class.active]="CommentStatusFilter === 'all'"
                  [attr.aria-selected]="CommentStatusFilter === 'all'"
                  data-testid="sheet-comments-filter-all"
                  (click)="SetCommentStatusFilter('all')"
                >
                  All ({{ AnchoredThreads.length }})
                </button>
                <button
                  type="button"
                  role="tab"
                  class="mj-sheets-filter-pill"
                  [class.active]="CommentStatusFilter === 'open'"
                  [attr.aria-selected]="CommentStatusFilter === 'open'"
                  data-testid="sheet-comments-filter-open"
                  (click)="SetCommentStatusFilter('open')"
                >
                  Open ({{ OpenThreadCount }})
                </button>
                <button
                  type="button"
                  role="tab"
                  class="mj-sheets-filter-pill"
                  [class.active]="CommentStatusFilter === 'resolved'"
                  [attr.aria-selected]="CommentStatusFilter === 'resolved'"
                  data-testid="sheet-comments-filter-resolved"
                  (click)="SetCommentStatusFilter('resolved')"
                >
                  Resolved ({{ ResolvedThreadCount }})
                </button>
              </div>

              @if (CanComment) {
                <div
                  class="mj-sheets-new-comment-box"
                  [class.is-compact]="!IsNewCommentComposerExpanded"
                  (focusin)="OnNewCommentComposerFocusIn()"
                  (focusout)="OnNewCommentComposerFocusOut($event)"
                >
                  <mj-comment-composer
                    #sheetNewCommentComposer
                    [Provider]="ProviderToUse"
                    [InputId]="'sheet-comment-input'"
                    [Placeholder]="'Comment on ' + ActiveSheet.Name + '!' + SelectedRange + '… (@ for Agent or Person)'"
                    [SubmitLabel]="'Post'"
                    [Compact]="!IsNewCommentComposerExpanded"
                    [ShowAgentMode]="true"
                    [DefaultAgentMode]="'suggest'"
                    [Rows]="IsNewCommentComposerExpanded ? 2 : 1"
                    [DraftText]="NewCommentText"
                    [HintText]="IsNewCommentComposerExpanded ? 'Enter to send · Shift+Enter for newline' : ''"
                    (DraftChange)="NewCommentText = $event"
                    (Submitted)="CreateAnchoredSheetRangeComment($event)"
                    data-testid="sheet-new-comment-composer"
                  ></mj-comment-composer>
                  <span class="mj-sheets-anchor-preview" data-testid="sheet-anchor-preview">
                    Anchor: <code>{{ FormatFriendlyAnchorKey(ActiveSheet.SheetID + ':' + SelectedRange) }}</code>
                  </span>
                </div>
              }

              <div class="mj-sheets-threads-list" data-testid="sheet-threads-list">
                @for (thread of FilteredAnchoredThreads; track thread.ConversationID) {
                  <div
                    class="mj-sheets-margin-card mj-sheets-thread-card"
                    [class.resolved]="thread.Status === 'Resolved'"
                    [class.is-focused]="FocusedConversationID === thread.ConversationID"
                    [attr.data-conversation-id]="thread.ConversationID"
                    [attr.data-testid]="'sheet-thread-' + thread.ConversationID"
                  >
                    <div class="mj-sheets-thread-header">
                      <span class="mj-sheets-thread-anchor-chip" (click)="FocusRangeFromAnchorKey(thread.AnchorKey)">
                        {{ FormatFriendlyAnchorLabel(thread.AnchorLabel, thread.AnchorKey) }}
                      </span>
                      <div class="mj-sheets-thread-header-right">
                        <span class="mj-sheets-msg-time">{{ FormatRelativeTime(thread.CreatedAt) }}</span>
                        @if (thread.Status === 'Open') {
                          <button
                            type="button"
                            class="mj-sheets-mini-btn"
                            title="Resolve thread"
                            (click)="ResolveAnchoredThread(thread)"
                            [attr.data-testid]="'sheet-resolve-thread-' + thread.ConversationID"
                          >
                            Resolve
                          </button>
                        } @else {
                          <div class="mj-sheets-resolved-row">
                            <span class="mj-sheets-resolved-label">Resolved</span>
                            @if (CanComment) {
                              <button
                                type="button"
                                class="mj-sheets-mini-btn"
                                (click)="ReopenAnchoredThread(thread)"
                                [attr.data-testid]="'sheet-reopen-thread-' + thread.ConversationID"
                              >
                                Reopen
                              </button>
                            }
                          </div>
                        }
                      </div>
                    </div>
                    @for (msg of thread.Messages; track msg.DetailID) {
                      <div class="mj-sheets-thread-msg" [class.agent-msg]="msg.Role === 'Agent'">
                        <div class="mj-sheets-msg-meta">
                          <span class="mj-sheets-msg-author">
                            <span
                              class="mj-sheets-msg-avatar"
                              [class.agent]="msg.Role === 'Agent'"
                              aria-hidden="true"
                            >
                              @if (msg.Role === 'Agent') {
                                ✦
                              } @else {
                                {{ GetInitials(msg.UserName) }}
                              }
                            </span>
                            <strong>{{ msg.UserName }}</strong>
                          </span>
                          <span class="mj-sheets-msg-time">{{ FormatRelativeTime(msg.CreatedAt) }}</span>
                        </div>
                        <div class="mj-sheets-msg-body">
                          <mj-comment-mention-text
                            [Provider]="ProviderToUse"
                            [Text]="msg.Message"
                          ></mj-comment-mention-text>
                        </div>
                      </div>
                    }
                    @if (WorkingAgentByConversation[thread.ConversationID]; as workingAgentName) {
                      <div
                        class="mj-sheets-working-pill"
                        role="status"
                        aria-live="polite"
                        [attr.data-testid]="'sheet-agent-working-' + thread.ConversationID"
                      >
                        <div class="mj-sheets-working-pill-row">
                          <span class="mj-sheets-working-sparkle" aria-hidden="true">✦</span>
                          <span>{{ workingAgentName }} is working…</span>
                        </div>
                        <div class="mj-sheets-working-shimmer" aria-hidden="true"></div>
                      </div>
                    }
                    @if (CanComment) {
                      <div class="mj-sheets-thread-reply-box">
                        <mj-comment-composer
                          [Provider]="ProviderToUse"
                          [InputId]="'sheet-reply-composer-' + thread.ConversationID"
                          [Placeholder]="'Reply… type @ for Agent or Person'"
                          [SubmitLabel]="'Reply'"
                          [Compact]="true"
                          [ShowAgentMode]="true"
                          [DefaultAgentMode]="thread.AgentMode || 'suggest'"
                          [DraftText]="ThreadReplyDrafts[thread.ConversationID] || ''"
                          (DraftChange)="ThreadReplyDrafts[thread.ConversationID] = $event"
                          (Submitted)="ReplyToAnchoredThread(thread, $event)"
                          [attr.data-testid]="'sheet-reply-composer-' + thread.ConversationID"
                        ></mj-comment-composer>
                      </div>
                    }
                  </div>
                }

                @if (CellSuggestions.length > 0 || CanComment) {
                  <div
                    class="mj-sheets-suggestions-section"
                    [class.has-threads-above]="FilteredAnchoredThreads.length > 0"
                    data-testid="sheet-suggestions-section"
                  >
                    <div class="mj-sheets-suggestions-header">
                      <strong>
                        <span class="mj-sheets-suggestion-sparkle" aria-hidden="true">✦</span>
                        Cell Suggestions ({{ PendingSuggestionCount }})
                      </strong>
                      @if (CanComment) {
                        <button
                          type="button"
                          class="mj-sheets-mini-btn"
                          data-testid="sheet-open-propose-suggestion-btn"
                          (click)="OpenProposeSuggestionModal(SelectedRange || ActiveCellAddress)"
                        >
                          <i class="fa-solid fa-plus"></i> Suggest Edit
                        </button>
                      }
                    </div>
                    @for (sug of CellSuggestions; track sug.SuggestionID) {
                      @let cardDelta = GetSuggestionNumericDeltaBadge(sug);
                      <div
                        class="mj-sheets-margin-card mj-sheets-suggestion-card"
                        [class.is-focused]="FocusedSuggestionID === sug.SuggestionID"
                        [attr.data-status]="sug.Status"
                        [attr.data-suggestion-id]="sug.SuggestionID"
                        [attr.data-testid]="'sheet-suggestion-card-' + sug.SuggestionID"
                      >
                        <div class="mj-sheets-suggestion-meta">
                          <span class="mj-sheets-thread-anchor-chip" (click)="FocusRangeFromAnchorKey(sug.SheetID + ':' + sug.Range)">
                            {{ sug.Range }}
                          </span>
                          <span class="mj-sheets-suggestion-author">
                            @if (sug.IsAgent) {
                              <span class="mj-sheets-suggestion-sparkle" aria-hidden="true">✦</span>
                            }
                            {{ sug.AuthorName }}
                          </span>
                          <span class="mj-sheets-suggestion-status-pill" [attr.data-status]="sug.Status.toLowerCase()">
                            {{ sug.Status | titlecase }}
                          </span>
                        </div>
                        <div class="mj-sheets-suggestion-diff">
                          <del class="mj-sheets-diff-del">{{ sug.CurrentDisplayValue || '(empty)' }}</del>
                          <i class="fa-solid fa-arrow-right mj-sheets-diff-arrow" aria-hidden="true"></i>
                          <ins class="mj-sheets-diff-add">{{ sug.ProposedValue }}</ins>
                          @if (cardDelta) {
                            <span class="mj-sheets-cell-suggestion-delta">{{ cardDelta }}</span>
                          }
                        </div>
                        @if (sug.Rationale) {
                          <p class="mj-sheets-suggestion-rationale">{{ sug.Rationale }}</p>
                        }
                        @if (sug.Status.toLowerCase() === 'pending' && CanEdit) {
                          <div class="mj-sheets-suggestion-actions">
                            <button
                              type="button"
                              class="mj-sheets-mini-btn mj-sheets-btn-accept"
                              [attr.data-testid]="'sheet-accept-suggestion-' + sug.SuggestionID"
                              (click)="AcceptCellSuggestion(sug)"
                            >
                              <i class="fa-solid fa-check"></i> Accept
                            </button>
                            <button
                              type="button"
                              class="mj-sheets-mini-btn mj-sheets-btn-reject"
                              [attr.data-testid]="'sheet-reject-suggestion-' + sug.SuggestionID"
                              (click)="RejectCellSuggestion(sug)"
                            >
                              <i class="fa-solid fa-xmark"></i> Reject
                            </button>
                          </div>
                        }
                      </div>
                    }
                  </div>
                }
              </div>
            </aside>
          }
        </div>
      }

      @if (WorkspaceMode === 'source') {
        <div class="mj-sheets-source-pane" data-testid="sheets-source-pane">
          <textarea
            class="mj-sheets-source-textarea"
            [(ngModel)]="SourceJsonText"
            [readonly]="!CanEdit"
            data-testid="sheets-source-textarea"
          ></textarea>
          @if (CanEdit) {
            <div class="mj-sheets-source-actions">
              <button
                type="button"
                class="mj-sheets-tool-btn mj-sheets-save-btn"
                (click)="ApplySourceJsonChanges()"
                data-testid="sheets-apply-source-btn"
              >
                <i class="fa-solid fa-check"></i> Apply Workbook JSON
              </button>
            </div>
          }
        </div>
      }

      @if (WorkspaceMode === 'diff') {
        <div class="mj-sheets-diff-pane" data-testid="sheets-diff-pane">
          <div class="mj-sheets-diff-summary" data-testid="sheets-diff-summary">
            <span class="diff-added">+{{ DiffResult.AddedLines }} added</span>
            <span class="diff-removed">-{{ DiffResult.RemovedLines }} removed</span>
            <span class="diff-same">{{ DiffResult.UnchangedLines }} unchanged</span>
          </div>
          <div class="mj-sheets-diff-lines">
            @for (line of DiffResult.Lines; track $index) {
              <div class="mj-sheets-diff-line" [attr.data-diff-type]="line.Type">
                <span class="mj-sheets-diff-num">{{ line.NewLineNumber ?? line.OldLineNumber }}</span>
                <pre class="mj-sheets-diff-code">{{ line.Content }}</pre>
              </div>
            }
          </div>
        </div>
      }

      <!-- O5 Freeze Sheet Embed Confirmation Modal -->
      @if (PendingFreezeSheetEmbed) {
        <div class="mj-sheets-modal-backdrop" data-testid="sheets-freeze-embed-modal">
          <div #sheetsDialog tabindex="-1" class="mj-sheets-modal-dialog" role="dialog" aria-modal="true">
            <div class="mj-sheets-modal-header">
              <i class="fa-solid fa-triangle-exclamation"></i>
              <h3>Freeze Embedded Snapshot</h3>
            </div>
            <div class="mj-sheets-modal-body">
              <p>
                Freezing <strong>{{ PendingFreezeSheetEmbed.Title }}</strong> captures a server-signed
                snapshot under <strong>your</strong> MemberJunction permissions so every collaborator
                with read access to this spreadsheet can view it.
              </p>
              <label class="mj-sheets-confirm-checkbox">
                <input
                  type="checkbox"
                  [(ngModel)]="FreezeSheetEmbedAcknowledged"
                  data-testid="sheet-freeze-embed-confirm-checkbox"
                />
                <span>
                  I understand that freezing captures a signed point-in-time snapshot into this workbook.
                </span>
              </label>
            </div>
            <div class="mj-sheets-modal-footer">
              <button
                type="button"
                class="mj-sheets-tool-btn mj-sheets-save-btn"
                [disabled]="!FreezeSheetEmbedAcknowledged"
                (click)="ConfirmFreezeSheetEmbed()"
                data-testid="sheet-freeze-embed-confirm-btn"
              >
                <i class="fa-solid fa-snowflake"></i> Confirm Freeze Snapshot
              </button>
              <button
                type="button"
                class="mj-sheets-tool-btn"
                (click)="CancelFreezeSheetEmbed()"
                data-testid="sheet-freeze-embed-cancel-btn"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      }

      <!-- O5 Freeze Live Table Confirmation Modal -->
      @if (PendingFreezeTable) {
        <div class="mj-sheets-modal-backdrop" data-testid="sheets-freeze-modal">
          <div #sheetsDialog tabindex="-1" class="mj-sheets-modal-dialog" role="dialog" aria-modal="true">
            <div class="mj-sheets-modal-header">
              <i class="fa-solid fa-triangle-exclamation"></i>
              <h3>Freeze Live Table Snapshot</h3>
            </div>
            <div class="mj-sheets-modal-body">
              <p>
                Freezing <strong>{{ PendingFreezeTable.Title }}</strong> captures the rows currently
                visible under <strong>your</strong> MemberJunction permissions into the workbook JSON
                so every collaborator with read access to this spreadsheet can view those numbers.
              </p>
              <label class="mj-sheets-confirm-checkbox">
                <input
                  type="checkbox"
                  [(ngModel)]="FreezeConfirmedChecked"
                  data-testid="sheet-freeze-confirm-checkbox"
                />
                <span>
                  I understand that freezing embeds my current viewer-scoped data snapshot into this
                  spreadsheet for all artifact readers.
                </span>
              </label>
            </div>
            <div class="mj-sheets-modal-footer">
              <button
                type="button"
                class="mj-sheets-tool-btn mj-sheets-save-btn"
                [disabled]="!FreezeConfirmedChecked"
                (click)="ConfirmFreezeLiveTable()"
                data-testid="sheet-freeze-confirm-btn"
              >
                <i class="fa-solid fa-snowflake"></i> Confirm Freeze Snapshot
              </button>
              <button
                type="button"
                class="mj-sheets-tool-btn"
                (click)="CancelFreezeLiveTable()"
                data-testid="sheet-freeze-cancel-btn"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      }

      <!-- Add / Configure Bound Live Table Modal -->
      @if (ShowAddLiveTableModal) {
        <div class="mj-sheets-modal-backdrop" data-testid="sheets-live-table-modal">
          <div #sheetsDialog tabindex="-1" class="mj-sheets-modal-dialog" role="dialog" aria-modal="true">
            <div class="mj-sheets-modal-header">
              <i class="fa-solid fa-table-list"></i>
              <h3>{{ EditingLiveTableID ? 'Configure Live Table' : 'Bind Live MJ Entity View or Saved Query' }}</h3>
            </div>
            <div class="mj-sheets-modal-body">
              <div class="mj-sheets-form-row">
                <label>Table Title</label>
                <input
                  type="text"
                  class="mj-sheets-modal-input"
                  [(ngModel)]="NewLiveTableTitle"
                  data-testid="sheet-new-table-title"
                />
              </div>
              <div class="mj-sheets-form-row">
                <label>Source Kind</label>
                <select
                  class="mj-sheets-modal-input"
                  [(ngModel)]="NewLiveTableSourceType"
                  data-testid="sheet-new-table-source-type"
                >
                  <option value="EntityView">Entity View</option>
                  <option value="SavedQuery">Saved Query</option>
                </select>
              </div>
              @if (NewLiveTableSourceType === 'EntityView') {
                <div class="mj-sheets-form-row">
                  <label>Saved User View (optional)</label>
                  <select
                    class="mj-sheets-modal-input"
                    [ngModel]="NewLiveTableViewID"
                    (ngModelChange)="OnLiveTableSavedViewSelected($event)"
                    data-testid="sheet-new-table-saved-view"
                  >
                    <option value="">— Custom Entity &amp; Filter —</option>
                    @for (sv of AvailableSavedViewsForLiveTable; track sv.ID) {
                      <option [value]="sv.ID">{{ sv.Name }} ({{ sv.Entity }})</option>
                    }
                  </select>
                </div>
                <div class="mj-sheets-form-row">
                  <label>Entity Name</label>
                  <input
                    type="text"
                    class="mj-sheets-modal-input"
                    [(ngModel)]="NewLiveTableEntityName"
                    placeholder="e.g. AI Agents"
                    data-testid="sheet-new-table-entity"
                  />
                </div>
                <div class="mj-sheets-form-row">
                  <label>Extra Filter (optional)</label>
                  <input
                    type="text"
                    class="mj-sheets-modal-input"
                    [(ngModel)]="NewLiveTableExtraFilter"
                    placeholder="e.g. Status = 'Active'"
                    data-testid="sheet-new-table-filter"
                  />
                </div>
              } @else {
                <div class="mj-sheets-form-row">
                  <label>Saved Query Name</label>
                  <input
                    type="text"
                    class="mj-sheets-modal-input"
                    [(ngModel)]="NewLiveTableQueryName"
                    placeholder="e.g. Renewals by Month"
                    data-testid="sheet-new-table-query"
                  />
                </div>
              }
              <div class="mj-sheets-form-row">
                <label>Anchor Cell</label>
                <input
                  type="text"
                  class="mj-sheets-modal-input"
                  [(ngModel)]="NewLiveTableAnchorCell"
                  placeholder="A1"
                  data-testid="sheet-new-table-anchor"
                />
              </div>
              <div class="mj-sheets-form-row">
                <label>Calculated Formula Column Header (optional)</label>
                <input
                  type="text"
                  class="mj-sheets-modal-input"
                  [(ngModel)]="NewLiveTableCalcHeader"
                  placeholder="e.g. Projected ARR"
                  data-testid="sheet-new-table-calc-header"
                />
              </div>
              <div class="mj-sheets-form-row">
                <label>Calculated Formula Template (optional, use &#123;ROW&#125;)</label>
                <input
                  type="text"
                  class="mj-sheets-modal-input"
                  [(ngModel)]="NewLiveTableCalcFormula"
                  placeholder="e.g. =ROUND(B{ROW}*1.15, 2)"
                  data-testid="sheet-new-table-calc-formula"
                />
              </div>
            </div>
            <div class="mj-sheets-modal-footer">
              <button
                type="button"
                class="mj-sheets-tool-btn mj-sheets-save-btn"
                (click)="ConfirmAddLiveTable()"
                data-testid="sheet-confirm-add-table-btn"
              >
                <i class="fa-solid" [class.fa-check]="EditingLiveTableID" [class.fa-plus]="!EditingLiveTableID"></i>
                {{ EditingLiveTableID ? 'Save & Refresh Table' : 'Bind & Refresh Table' }}
              </button>
              <button
                type="button"
                class="mj-sheets-tool-btn"
                (click)="CancelLiveTableModal()"
                data-testid="sheet-cancel-add-table-btn"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      }

      <!-- Universal Embed Picker Modal (+ Embed) -->
      <mj-universal-embed-picker
        [Provider]="Provider"
        [Visible]="ShowUniversalEmbedPicker"
        [ExcludeArtifactIDs]="EffectiveAncestorArtifactIDs"
        Title="Embed Live View, Chart, Pivot, or Artifact on Sheet"
        (EmbedSelected)="OnSheetUniversalEmbedSelected($event)"
        (Cancelled)="ShowUniversalEmbedPicker = false"
      ></mj-universal-embed-picker>

      <!-- The panel, floating cards and editor preview share the same core chart components. -->
      <ng-template #chartCardTpl let-chart="chart" let-floating="floating">
        @let dataset = GetChartDataset(chart);
        <div
          class="mj-sheets-card-top"
          [class.mj-sheets-chart-card-draggable]="floating && CanEdit"
          (mousedown)="floating ? StartChartDrag(chart, $event) : null"
        >
          <div class="mj-sheets-chart-title-wrap">
            @if (floating && CanEdit) {
              <span class="mj-sheets-chart-drag-grip" title="Drag chart to reposition on sheet">
                <i class="fa-solid fa-grip-vertical"></i>
              </span>
            }
            <div>
              <strong class="mj-sheets-card-title">{{ chart.Title }}</strong>
              <span class="mj-sheets-card-meta">
                Range: <code>{{ chart.SourceRange }}</code> · {{ chart.ChartType | uppercase }}@if (floating && chart.PositionCell) { · &#64; {{ chart.PositionCell }}}
              </span>
            </div>
          </div>
          <div class="mj-sheets-action-btns" (mousedown)="$event.stopPropagation()">
            @if (chart.ChartType === 'bar') {
              <button type="button" class="mj-sheets-mini-btn" [attr.data-testid]="'sheet-chart-orientation-' + chart.ChartID"
                (click)="ToggleBarOrientation(chart)"
                [title]="GetBarOrientation(chart) === 'horizontal' ? 'Switch to vertical bars' : 'Switch to horizontal bars'">
                <i class="fa-solid fa-chart-column" [class.fa-rotate-90]="GetBarOrientation(chart) === 'horizontal'"></i>
              </button>
            }
            <select
              class="mj-sheets-mini-select"
              [ngModel]="chart.ChartType"
              (ngModelChange)="OnChartTypeChanged(chart, $event)"
              [disabled]="!CanEdit"
              [attr.data-testid]="'sheet-chart-type-' + chart.ChartID"
            >
              <option value="bar">Bar</option>
              <option value="line">Line</option>
              <option value="area">Area</option>
              <option value="pie">Pie</option>
            </select>
            @if (CanEdit) {
              <button
                type="button"
                class="mj-sheets-mini-btn"
                (click)="OpenChartEditorModal(chart, $event)"
                title="Edit chart range, series, layout & appearance"
                [attr.data-testid]="'sheet-chart-edit-' + chart.ChartID"
              >
                <i class="fa-solid fa-sliders"></i>
              </button>
              <button
                type="button"
                class="mj-sheets-mini-btn"
                (click)="ToggleChartPlacement(chart)"
                [title]="floating ? 'Dock chart in side panel' : 'Move chart onto sheet canvas'"
                [attr.data-testid]="'sheet-chart-placement-' + chart.ChartID"
              >
                <i class="fa-solid" [class.fa-down-left-and-up-right-to-center]="floating" [class.fa-up-right-from-square]="!floating"></i>
                <span>{{ floating ? 'Dock' : 'On Sheet' }}</span>
              </button>
            }
            <button
              type="button"
              class="mj-sheets-mini-btn"
              (click)="CopySlideBlockDescriptorForChart(chart)"
              title="Copy Live Artifact Block JSON for MJ Slides / MJ Docs"
              [attr.data-testid]="'sheet-chart-copy-block-' + chart.ChartID"
            >
              <i class="fa-solid fa-share-from-square"></i>
            </button>
            @if (CanEdit) {
              <button
                type="button"
                class="mj-sheets-mini-btn"
                (click)="RemoveRangeChart(chart)"
                title="Remove chart"
                [attr.data-testid]="'sheet-chart-remove-' + chart.ChartID"
              >
                <i class="fa-solid fa-xmark"></i>
              </button>
            }
          </div>
        </div>

        @if (dataset && dataset.Categories.length > 0 && dataset.Series.length > 0) {
          @if (chart.ChartType === 'pie' && dataset.Series.length > 1) {
            <select class="mj-sheets-mini-select" aria-label="Pie chart series"
              [ngModel]="GetActiveChartSeries(chart, dataset)[0].Index"
              (ngModelChange)="SetChartSeriesSelection(chart.ChartID, $event)">
              @for (item of dataset.Series; track item.Name; let idx = $index) {
                <option [ngValue]="idx">{{ item.Name }}</option>
              }
            </select>
          }
          <div
            class="mj-sheets-chart-stage"
            [attr.data-testid]="'sheet-chart-svg-' + chart.ChartID"
          >
            <ng-container
              [ngTemplateOutlet]="chartSvgTpl"
              [ngTemplateOutletContext]="{ chart: chart, dataset: dataset }"
            ></ng-container>
          </div>
        } @else {
          <div class="mj-sheets-chart-empty" data-testid="sheet-chart-empty-hint">
            <i class="fa-solid fa-circle-info"></i>
            <span>
              No numeric values found in <code>{{ chart.SourceRange }}</code>. Use the
              <i class="fa-solid fa-sliders"></i> editor to adjust range, headers, or orientation.
            </span>
          </div>
        }
      </ng-template>

      <ng-template #chartSvgTpl let-chart="chart" let-dataset="dataset">
        @let plot = GetRangePlot(chart, dataset);
        @switch (chart.ChartType) {
          @case ('bar') {
            <mj-bar-chart [Categories]="plot.Categories" [Series]="plot.Series"
              [AriaLabel]="chart.Title" [Orientation]="GetBarOrientation(chart)" [Stacked]="false"
              [HideSummaryVisually]="true" [HideTableToggle]="true" LegendPosition="top"
              [ShowLegend]="chart.ShowLegend !== false" [InteractiveLegend]="true"
              [ShowDataLabels]="chart.ShowDataLabels !== false" [ValueFormatter]="plot.Format" Height="fill">
            </mj-bar-chart>
          }
          @case ('pie') {
            @if (HasNegativeChartValues(GetActiveChartSeries(chart, dataset))) {
              <div class="mj-sheets-chart-warning" data-testid="sheet-pie-negative-warning">
                Pie charts cannot show negative values. Choose a bar chart.
              </div>
            } @else {
              <mj-donut-chart [Slices]="plot.Slices" [AriaLabel]="chart.Title"
                [attr.data-testid]="chart.ShowLegend !== false && plot.Slices.length > 7 ? 'sheet-pie-more-legend' : null"
                [HideSummaryVisually]="true" [HideTableToggle]="true" LegendPosition="top"
                [ShowLegend]="chart.ShowLegend !== false" [ShowPercentLabels]="chart.ShowDataLabels !== false"
                [ValueFormatter]="plot.Format" Height="fill">
              </mj-donut-chart>
            }
          }
          @default {
            <mj-area-chart [Categories]="plot.Categories" [Series]="plot.Series" [AriaLabel]="chart.Title"
              StackMode="none" Curve="linear" [FillOpacity]="chart.ChartType === 'line' ? 0 : 0.2"
              [HideSummaryVisually]="true" [HideTableToggle]="true" LegendPosition="top"
              [ShowLegend]="chart.ShowLegend !== false" [InteractiveLegend]="true"
              [ShowDataLabels]="chart.ShowDataLabels === true" [ValueFormatter]="plot.Format" Height="fill">
            </mj-area-chart>
          }
        }
      </ng-template>

      <!-- World-Class Chart & Range Properties Editor Modal -->
      @if (EditingChartDraft) {
        @let previewDataset = GetChartEditorPreviewDataset();
        <div
          class="mj-sheets-modal-backdrop"
          data-testid="sheets-chart-editor-modal"
          (click)="CloseChartEditorModal()"
        >
          <div
            #sheetsDialog tabindex="-1" class="mj-sheets-modal-dialog mj-sheets-chart-editor-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="Chart and range properties editor"
            (click)="$event.stopPropagation()"
          >
            <div class="mj-sheets-modal-header">
              <i class="fa-solid fa-sliders"></i>
              <h3>Edit Chart &amp; Data Range</h3>
            </div>
            <div class="mj-sheets-chart-editor-grid">
              <div class="mj-sheets-modal-body mj-sheets-chart-editor-controls">
                <div class="mj-sheets-form-row">
                  <label>Chart Title</label>
                  <input
                    type="text"
                    class="mj-sheets-modal-input"
                    [(ngModel)]="EditingChartDraft.Title"
                    placeholder="Chart title"
                    data-testid="chart-editor-title"
                  />
                </div>

                <div class="mj-sheets-form-row">
                  <label>Chart Type</label>
                  <div class="mj-sheets-segmented-group">
                    @for (t of ['bar', 'line', 'area', 'pie']; track t) {
                      <button
                        type="button"
                        class="mj-sheets-seg-btn"
                        [class.active]="EditingChartDraft.ChartType === t"
                        (click)="SetChartEditorType(t)"
                        [attr.data-testid]="'chart-editor-type-' + t"
                      >
                        {{ t | titlecase }}
                      </button>
                    }
                  </div>
                </div>

                <div class="mj-sheets-form-row">
                  <label>Data Range (supports contiguous <code>A1:C6</code> or unions <code>A1:A6,D1:D6</code>)</label>
                  <div class="mj-sheets-range-input-row">
                    <input
                      type="text"
                      class="mj-sheets-modal-input mj-sheets-range-field"
                      [(ngModel)]="EditingChartDraft.SourceRange"
                      (ngModelChange)="OnChartEditorRangeInputChanged()"
                      placeholder="e.g. A1:D8 or A1:A8,C1:D8"
                      data-testid="chart-editor-range"
                    />
                    <button
                      type="button"
                      class="mj-sheets-mini-btn"
                      (click)="ApplyCurrentSelectionToChartEditor()"
                      title="Use current worksheet selection"
                      data-testid="chart-editor-use-selection"
                    >
                      <i class="fa-solid fa-vector-square"></i> Selection ({{ SelectedRange }})
                    </button>
                  </div>
                  @if (previewDataset && previewDataset.Categories.length > 0 && previewDataset.Series.length > 0) {
                    <span class="mj-sheets-range-status valid" data-testid="chart-editor-range-status">
                      <i class="fa-solid fa-circle-check"></i>
                      {{ previewDataset.Categories.length }} categories · {{ previewDataset.Series.length }} active series
                    </span>
                  } @else {
                    <span class="mj-sheets-range-status invalid" data-testid="chart-editor-range-status" role="alert">
                      <i class="fa-solid fa-triangle-exclamation"></i>
                      {{ ChartEditorError || 'Enter a valid range containing categories and numeric values.' }}
                    </span>
                    @if (EditingChartDraft.IncludedSeriesIndices || EditingChartDraft.CategoryColumnIndex != null) {
                      <button mjButton type="button" variant="secondary" size="sm"
                        data-testid="chart-editor-reset-series" (click)="ResetChartEditorSelectors()">
                        Auto-detect categories and series
                      </button>
                    }
                  }
                </div>

                <div class="mj-sheets-two-col-row">
                  <div class="mj-sheets-form-row">
                    <label>Headers</label>
                    <select
                      class="mj-sheets-modal-input"
                      [ngModel]="GetChartEditorHeaderModeValue()"
                      (ngModelChange)="SetChartEditorHeaderMode($event)"
                      data-testid="chart-editor-header-mode"
                    >
                      <option value="auto">Auto-detect</option>
                      <option value="true">First row/col is header</option>
                      <option value="false">No header row</option>
                    </select>
                  </div>
                  <div class="mj-sheets-form-row">
                    <label>Series Orientation</label>
                    <select
                      class="mj-sheets-modal-input"
                      [ngModel]="EditingChartDraft.SeriesOrientation ?? 'columns'"
                      (ngModelChange)="OnChartEditorOrientationChanged($event)"
                      data-testid="chart-editor-orientation"
                    >
                      <option value="columns">Columns as series</option>
                      <option value="rows">Rows as series</option>
                    </select>
                  </div>
                </div>

                @if (previewDataset?.DetectedColumns && previewDataset!.DetectedColumns!.length > 0) {
                  <div class="mj-sheets-form-row">
                    <label>Category / X-Axis {{ EditingChartDraft.SeriesOrientation === 'rows' ? 'Row' : 'Column' }}</label>
                    <select
                      class="mj-sheets-modal-input"
                      [ngModel]="GetChartEditorCategoryIndexValue(previewDataset!)"
                      (ngModelChange)="OnChartEditorCategoryChanged($event)"
                      data-testid="chart-editor-category-col"
                    >
                      @for (dc of previewDataset!.DetectedColumns!; track dc.Index) {
                        <option [ngValue]="dc.Index">
                          {{ dc.Name }} ({{ EditingChartDraft.SeriesOrientation === 'rows' ? 'Row' : 'Col' }} {{ dc.Index + 1 }}{{ dc.IsNumeric ? ' · numeric' : '' }})
                        </option>
                      }
                    </select>
                  </div>

                  @let candidateSeries = GetChartEditorSeriesCandidates(previewDataset!);
                  @if (candidateSeries.length > 0) {
                    <div class="mj-sheets-form-row">
                      <label>Plotted Series</label>
                      <div class="mj-sheets-series-check-list">
                        @for (sc of candidateSeries; track sc.Index; let cIdx = $index) {
                          <label class="mj-sheets-series-check-item">
                            <input
                              type="checkbox"
                              [checked]="IsChartEditorSeriesIncluded(sc.Index)"
                              (change)="ToggleChartEditorSeries(sc.Index, candidateSeries)"
                              [attr.data-testid]="'chart-editor-series-' + sc.Index"
                            />
                            <span
                              class="mj-sheets-series-dot"
                              [style.background]="GetChartSeriesColor(cIdx)"
                            ></span>
                            <span>{{ sc.Name }}</span>
                          </label>
                        }
                      </div>
                    </div>
                  }
                }

                <div class="mj-sheets-two-col-row">
                  <div class="mj-sheets-form-row">
                    <label>Placement</label>
                    <div class="mj-sheets-segmented-group">
                      <button
                        type="button"
                        class="mj-sheets-seg-btn"
                        [class.active]="EditingChartDraft.Placement === 'sheet'"
                        (click)="EditingChartDraft.Placement = 'sheet'"
                        data-testid="chart-editor-placement-sheet"
                      >
                        On Sheet
                      </button>
                      <button
                        type="button"
                        class="mj-sheets-seg-btn"
                        [class.active]="EditingChartDraft.Placement !== 'sheet'"
                        (click)="EditingChartDraft.Placement = 'dock'"
                        data-testid="chart-editor-placement-dock"
                      >
                        Side panel
                      </button>
                    </div>
                  </div>
                  <div class="mj-sheets-form-row">
                    <label>Anchor Cell</label>
                    <input
                      type="text"
                      class="mj-sheets-modal-input"
                      [(ngModel)]="EditingChartDraft.PositionCell"
                      placeholder="E2"
                      data-testid="chart-editor-position-cell"
                    />
                  </div>
                </div>

                <div class="mj-sheets-two-col-row">
                  <div class="mj-sheets-form-row">
                    <label>Width (px)</label>
                    <input
                      type="number"
                      min="240"
                      max="960"
                      class="mj-sheets-modal-input"
                      [(ngModel)]="EditingChartDraft.WidthPx"
                      placeholder="400"
                      data-testid="chart-editor-width"
                    />
                  </div>
                  <div class="mj-sheets-form-row">
                    <label>Height (px)</label>
                    <input
                      type="number"
                      min="180"
                      max="680"
                      class="mj-sheets-modal-input"
                      [(ngModel)]="EditingChartDraft.HeightPx"
                      placeholder="240"
                      data-testid="chart-editor-height"
                    />
                  </div>
                </div>

                <div class="mj-sheets-chart-editor-toggles">
                  <label class="mj-sheets-confirm-checkbox">
                    <input
                      type="checkbox"
                      [ngModel]="EditingChartDraft.ShowLegend !== false"
                      (ngModelChange)="EditingChartDraft.ShowLegend = $event"
                      data-testid="chart-editor-show-legend"
                    />
                    <span>Show series legend</span>
                  </label>
                  <label class="mj-sheets-confirm-checkbox">
                    <input
                      type="checkbox"
                      [ngModel]="EditingChartDraft.ShowDataLabels ?? (EditingChartDraft.ChartType === 'bar' || EditingChartDraft.ChartType === 'pie')"
                      (ngModelChange)="EditingChartDraft.ShowDataLabels = $event"
                      data-testid="chart-editor-show-labels"
                    />
                    <span>Always show value labels</span>
                  </label>
                </div>
              </div>

              <div class="mj-sheets-chart-editor-preview">
                <div class="mj-sheets-chart-editor-preview-header">
                  <strong>{{ EditingChartDraft.Title || 'Chart Preview' }}</strong>
                  <span>{{ EditingChartDraft.SourceRange }} · {{ EditingChartDraft.ChartType | uppercase }}</span>
                </div>
                @if (previewDataset && previewDataset.Categories.length > 0 && previewDataset.Series.length > 0) {
                  <div class="mj-sheets-chart-stage" data-testid="chart-editor-preview-svg">
                    <ng-container
                      [ngTemplateOutlet]="chartSvgTpl"
                      [ngTemplateOutletContext]="{ chart: EditingChartDraft, dataset: previewDataset }"
                    ></ng-container>
                  </div>
                } @else {
                  <div class="mj-sheets-chart-empty">
                    <i class="fa-solid fa-chart-simple"></i>
                    <span>Adjust source range or orientation to preview chart.</span>
                  </div>
                }
              </div>
            </div>
            <div class="mj-sheets-modal-footer">
              <button
                type="button"
                class="mj-sheets-tool-btn mj-sheets-save-btn"
                (click)="ConfirmSaveChartEditor()"
                data-testid="chart-editor-save"
              >
                <i class="fa-solid fa-check"></i> Apply Changes
              </button>
              <button
                type="button"
                class="mj-sheets-tool-btn"
                (click)="CloseChartEditorModal()"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      }

      <!-- Inline Row Height / Column Width Dialog -->
      @if (PendingDimensionPrompt) {
        <div
          class="mj-sheets-modal-backdrop"
          data-testid="sheets-dimension-modal"
          (click)="CancelDimensionPrompt()"
        >
          <div
            #sheetsDialog tabindex="-1" class="mj-sheets-modal-dialog"
            role="dialog"
            aria-modal="true"
            [attr.aria-label]="PendingDimensionPrompt.Title"
            (click)="$event.stopPropagation()"
          >
            <div class="mj-sheets-modal-header">
              <i
                class="fa-solid"
                [class.fa-up-down]="PendingDimensionPrompt.Kind === 'row-height'"
                [class.fa-left-right]="PendingDimensionPrompt.Kind === 'col-width'"
              ></i>
              <h3>{{ PendingDimensionPrompt.Title }}</h3>
            </div>
            <div class="mj-sheets-modal-body">
              <div class="mj-sheets-form-row">
                <label>{{ PendingDimensionPrompt.Label }}</label>
                <input
                  type="number"
                  class="mj-sheets-modal-input"
                  [min]="PendingDimensionPrompt.Min"
                  [max]="PendingDimensionPrompt.Max"
                  [(ngModel)]="PendingDimensionPrompt.Value"
                  (keydown.enter)="ConfirmDimensionPrompt()"
                  data-testid="sheet-dimension-input"
                />
              </div>
            </div>
            <div class="mj-sheets-modal-footer">
              <button
                type="button"
                class="mj-sheets-tool-btn mj-sheets-save-btn"
                (click)="ConfirmDimensionPrompt()"
                data-testid="sheet-dimension-confirm-btn"
              >
                <i class="fa-solid fa-check"></i> Apply
              </button>
              <button
                type="button"
                class="mj-sheets-tool-btn"
                (click)="CancelDimensionPrompt()"
                data-testid="sheet-dimension-cancel-btn"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      }

      <!-- NW-4: Data Validation Rule Modal -->
      @if (ShowValidationDrawer) {
        <div
          class="mj-sheets-modal-backdrop"
          data-testid="sheets-validation-modal"
          (click)="ShowValidationDrawer = false"
        >
          <div
            #sheetsDialog tabindex="-1" class="mj-sheets-modal-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="Data validation rules"
            (click)="$event.stopPropagation()"
          >
            <div class="mj-sheets-modal-header">
              <i class="fa-solid fa-list-check"></i>
              <h3>Data Validation ({{ ActiveSheet.Name }})</h3>
            </div>
            <div class="mj-sheets-modal-body">
              <div class="mj-sheets-form-row">
                <label>Target Range (A1)</label>
                <input type="text" class="mj-sheets-modal-input" [(ngModel)]="NewValidationRange" data-testid="validation-range-input" />
              </div>
              <div class="mj-sheets-form-row">
                <label>Rule Type</label>
                <select class="mj-sheets-modal-input" [(ngModel)]="NewValidationRuleType" data-testid="validation-type-select">
                  <option value="list">List of Values</option>
                  <option value="numberRange">Number Range</option>
                  <option value="notEmpty">Required (Not Empty)</option>
                </select>
              </div>
              @if (NewValidationRuleType === 'list') {
                <div class="mj-sheets-form-row">
                  <label>Allowed Values (comma-separated)</label>
                  <input type="text" class="mj-sheets-modal-input" [(ngModel)]="NewValidationAllowedCsv" placeholder="Open, In Progress, Closed" data-testid="validation-allowed-input" />
                </div>
              }
              @if (NewValidationRuleType === 'numberRange') {
                <div class="mj-sheets-two-col-row">
                  <div class="mj-sheets-form-row">
                    <label>Min Value</label>
                    <input type="number" class="mj-sheets-modal-input" [(ngModel)]="NewValidationMin" data-testid="validation-min-input" />
                  </div>
                  <div class="mj-sheets-form-row">
                    <label>Max Value</label>
                    <input type="number" class="mj-sheets-modal-input" [(ngModel)]="NewValidationMax" data-testid="validation-max-input" />
                  </div>
                </div>
              }
              <div class="mj-sheets-form-row">
                <label>Error Message (optional)</label>
                <input type="text" class="mj-sheets-modal-input" [(ngModel)]="NewValidationErrorMessage" placeholder="Invalid entry" />
              </div>
              @if (ActiveSheet.ValidationRules && ActiveSheet.ValidationRules.length > 0) {
                <div class="mj-sheets-rule-list">
                  @for (rule of ActiveSheet.ValidationRules; track rule.RuleID) {
                    <div class="mj-sheets-rule-row">
                      <span><strong>{{ rule.Range }}</strong> · {{ rule.RuleType }}</span>
                      @if (CanEdit) {
                        <button type="button" class="mj-sheets-mini-btn" (click)="RemoveValidationRule(rule.RuleID)">
                          <i class="fa-solid fa-trash"></i>
                        </button>
                      }
                    </div>
                  }
                </div>
              }
            </div>
            <div class="mj-sheets-modal-footer">
              @if (CanEdit) {
                <button
                  type="button"
                  class="mj-sheets-tool-btn mj-sheets-save-btn"
                  data-testid="validation-save-btn"
                  (click)="ConfirmAddValidationRule()"
                >
                  <i class="fa-solid fa-check"></i> Add Rule
                </button>
              }
              <button type="button" class="mj-sheets-tool-btn" (click)="ShowValidationDrawer = false">
                Cancel
              </button>
            </div>
          </div>
        </div>
      }

      <!-- NW-4: Conditional Formatting Modal -->
      @if (ShowConditionalFormatDrawer) {
        <div
          class="mj-sheets-modal-backdrop"
          data-testid="sheets-conditional-format-modal"
          (click)="ShowConditionalFormatDrawer = false"
        >
          <div
            #sheetsDialog tabindex="-1" class="mj-sheets-modal-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="Conditional formatting rules"
            (click)="$event.stopPropagation()"
          >
            <div class="mj-sheets-modal-header">
              <i class="fa-solid fa-wand-sparkles"></i>
              <h3>Conditional Formatting ({{ ActiveSheet.Name }})</h3>
            </div>
            <div class="mj-sheets-modal-body">
              <div class="mj-sheets-form-row">
                <label>Range (A1)</label>
                <input type="text" class="mj-sheets-modal-input" [(ngModel)]="NewCondFormatRange" data-testid="condfmt-range-input" />
              </div>
              <div class="mj-sheets-two-col-row">
                <div class="mj-sheets-form-row">
                  <label>Operator</label>
                  <select class="mj-sheets-modal-input" [(ngModel)]="NewCondFormatOperator" data-testid="condfmt-operator-select">
                    <option value="gt">Greater Than (&gt;)</option>
                    <option value="lt">Less Than (&lt;)</option>
                    <option value="eq">Equals (=)</option>
                    <option value="between">Between</option>
                    <option value="contains">Contains Text</option>
                  </select>
                </div>
                <div class="mj-sheets-form-row">
                  <label>Highlight Tone</label>
                  <select class="mj-sheets-modal-input" [(ngModel)]="NewCondFormatTone" data-testid="condfmt-tone-select">
                    <option value="success">Success</option>
                    <option value="warning">Warning</option>
                    <option value="danger">Danger</option>
                    <option value="info">Info</option>
                  </select>
                </div>
              </div>
              <div class="mj-sheets-two-col-row">
                <div class="mj-sheets-form-row">
                  <label>Value 1</label>
                  <input type="text" class="mj-sheets-modal-input" [(ngModel)]="NewCondFormatValue1" data-testid="condfmt-val1-input" />
                </div>
                @if (NewCondFormatOperator === 'between') {
                  <div class="mj-sheets-form-row">
                    <label>Value 2</label>
                    <input type="number" class="mj-sheets-modal-input" [(ngModel)]="NewCondFormatValue2" data-testid="condfmt-val2-input" />
                  </div>
                }
              </div>
              @if (ActiveSheet.ConditionalFormats && ActiveSheet.ConditionalFormats.length > 0) {
                <div class="mj-sheets-rule-list">
                  @for (rule of ActiveSheet.ConditionalFormats; track rule.RuleID) {
                    <div class="mj-sheets-rule-row">
                      <span><strong>{{ rule.Range }}</strong> · {{ rule.Operator }} {{ rule.Value1 }} ({{ rule.HighlightTone }})</span>
                      @if (CanEdit) {
                        <button type="button" class="mj-sheets-mini-btn" (click)="RemoveConditionalFormatRule(rule.RuleID)">
                          <i class="fa-solid fa-trash"></i>
                        </button>
                      }
                    </div>
                  }
                </div>
              }
            </div>
            <div class="mj-sheets-modal-footer">
              @if (CanEdit) {
                <button
                  type="button"
                  class="mj-sheets-tool-btn mj-sheets-save-btn"
                  data-testid="condfmt-save-btn"
                  (click)="ConfirmAddConditionalFormatRule()"
                >
                  <i class="fa-solid fa-check"></i> Add Rule
                </button>
              }
              <button type="button" class="mj-sheets-tool-btn" (click)="ShowConditionalFormatDrawer = false">
                Cancel
              </button>
            </div>
          </div>
        </div>
      }

      <!-- NW-4: Named Ranges Modal -->
      @if (ShowNamedRangeModal) {
        <div
          class="mj-sheets-modal-backdrop"
          data-testid="sheets-named-range-modal"
          (click)="ShowNamedRangeModal = false"
        >
          <div
            #sheetsDialog tabindex="-1" class="mj-sheets-modal-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="Named ranges manager"
            (click)="$event.stopPropagation()"
          >
            <div class="mj-sheets-modal-header">
              <i class="fa-solid fa-tag"></i>
              <h3>Named Ranges</h3>
            </div>
            <div class="mj-sheets-modal-body">
              <div class="mj-sheets-two-col-row">
                <div class="mj-sheets-form-row">
                  <label>Name (identifier)</label>
                  <input type="text" class="mj-sheets-modal-input" [(ngModel)]="NewNamedRangeName" placeholder="e.g. TaxRate" data-testid="named-range-name-input" />
                </div>
                <div class="mj-sheets-form-row">
                  <label>Range (A1)</label>
                  <input type="text" class="mj-sheets-modal-input" [(ngModel)]="NewNamedRangeRef" placeholder="e.g. B2:B10" data-testid="named-range-ref-input" />
                </div>
              </div>
              @if (WorkbookNamedRanges.length > 0) {
                <div class="mj-sheets-rule-list">
                  @for (nr of WorkbookNamedRanges; track nr.Name) {
                    <div class="mj-sheets-rule-row">
                      <span><strong>{{ nr.Name }}</strong> → {{ nr.Range }}</span>
                      @if (CanEdit) {
                        <button type="button" class="mj-sheets-mini-btn" (click)="DeleteNamedRange(nr.Name)">
                          <i class="fa-solid fa-trash"></i>
                        </button>
                      }
                    </div>
                  }
                </div>
              }
            </div>
            <div class="mj-sheets-modal-footer">
              @if (CanEdit) {
                <button
                  type="button"
                  class="mj-sheets-tool-btn mj-sheets-save-btn"
                  data-testid="named-range-save-btn"
                  (click)="ConfirmSaveNamedRange()"
                >
                  <i class="fa-solid fa-check"></i> Save Name
                </button>
              }
              <button type="button" class="mj-sheets-tool-btn" (click)="ShowNamedRangeModal = false">
                Cancel
              </button>
            </div>
          </div>
        </div>
      }

      <!-- NW-3: Propose Cell Suggestion Modal -->
      @if (ShowProposeSuggestionModal) {
        <div
          class="mj-sheets-modal-backdrop"
          data-testid="sheets-suggestion-modal"
          (click)="ShowProposeSuggestionModal = false"
        >
          <div
            #sheetsDialog tabindex="-1" class="mj-sheets-modal-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="Propose cell suggestion"
            (click)="$event.stopPropagation()"
          >
            <div class="mj-sheets-modal-header">
              <i class="fa-solid fa-code-pull-request"></i>
              <h3>Suggest Edit on {{ PendingSuggestionRange }}</h3>
            </div>
            <div class="mj-sheets-modal-body">
              <div class="mj-sheets-form-row">
                <label>Proposed Value or Formula</label>
                <input
                  type="text"
                  class="mj-sheets-modal-input"
                  [(ngModel)]="PendingSuggestionValue"
                  placeholder="Value or =FORMULA(...)"
                  data-testid="suggestion-value-input"
                />
              </div>
              <div class="mj-sheets-form-row">
                <label>Rationale (optional)</label>
                <input
                  type="text"
                  class="mj-sheets-modal-input"
                  [(ngModel)]="PendingSuggestionRationale"
                  placeholder="Why this change?"
                  data-testid="suggestion-rationale-input"
                />
              </div>
            </div>
            <div class="mj-sheets-modal-footer">
              <button
                type="button"
                class="mj-sheets-tool-btn mj-sheets-save-btn"
                data-testid="suggestion-submit-btn"
                (click)="SubmitCellSuggestion()"
              >
                <i class="fa-solid fa-check"></i> Submit Suggestion
              </button>
              <button type="button" class="mj-sheets-tool-btn" (click)="ShowProposeSuggestionModal = false">
                Cancel
              </button>
            </div>
          </div>
        </div>
      }

      <mj-context-menu
        [IsOpen]="ContextMenuOpen"
        [AnchorX]="ContextMenuX"
        [AnchorY]="ContextMenuY"
        [Items]="ContextMenuItems"
        [AriaLabel]="ContextMenuAriaLabel"
        [RestoreFocusElement]="ContextMenuRestoreFocusEl"
        (ItemSelected)="OnContextMenuCommand($event)"
        (Closed)="CloseContextMenu()"
      ></mj-context-menu>

      <mj-artifact-command-palette
        [Open]="ShowCommandPalette"
        Title="Spreadsheet Commands"
        Placeholder="Search formatting, freeze panes, protect, charts, export..."
        [Commands]="SheetsCommandPaletteItems"
        (Execute)="ExecuteSheetPaletteCommand($event)"
        (Closed)="ShowCommandPalette = false"
      ></mj-artifact-command-palette>
    </div>
  `,
  styles: [
    `
      :host {
        display: block;
        height: 100%;
        width: 100%;
      }

      .mj-sheets-shell {
        container-type: inline-size;
        container-name: mj-sheets;
        display: flex;
        flex-direction: column;
        height: 100%;
        width: 100%;
        position: relative;
        background: var(--mj-bg-surface);
        color: var(--mj-text-primary);
        font-family: var(--mj-font-family, Inter, system-ui, sans-serif);
        overflow: hidden;
      }

      .mj-sheets-toolbar {
        box-sizing: border-box;
        flex: 0 0 40px;
        white-space: nowrap;
        display: flex;
        align-items: center;
        justify-content: space-between;
        flex-wrap: nowrap;
        gap: 6px;
        min-height: 40px;
        padding: 4px 10px;
        background: var(--mj-bg-surface);
        border-bottom: 1px solid var(--mj-border-default);
        overflow-x: auto;
        scrollbar-width: none;
      }
      .mj-sheets-toolbar::-webkit-scrollbar {
        display: none;
      }

      .mj-sheets-toolbar-group {
        display: flex;
        align-items: center;
        flex-wrap: nowrap;
        gap: 5px;
        flex-shrink: 0;
      }

      .mj-sheets-toolbar-right {
        margin-left: auto;
      }

      .mj-sheets-save-quiet {
        border-color: transparent;
        background: transparent;
        color: var(--mj-text-muted);
      }

      .mj-sheets-save-quiet:hover:not(:disabled) {
        background: var(--mj-bg-surface-hover);
        color: var(--mj-text-primary);
      }

      .mj-sheets-saved-dot {
        width: 7px;
        height: 7px;
        border-radius: 50%;
        background: var(--mj-status-success);
        display: inline-block;
      }

      .mj-sheets-ai-pill {
        background: color-mix(in srgb, var(--mj-text-violet) 10%, var(--mj-bg-surface));
        border-color: color-mix(in srgb, var(--mj-text-violet) 28%, transparent);
        color: var(--mj-text-violet);
      }

      .mj-sheets-cmdk-btn {
        padding: 3px 7px;
        background: var(--mj-bg-surface-sunken);
      }

      .mj-sheets-kbd-tag {
        font-size: 10px;
        font-weight: 700;
        color: var(--mj-text-muted);
      }

      .mj-sheets-count-badge {
        font-size: 10px;
        font-weight: 700;
        padding: 1px 5px;
        border-radius: 999px;
        background: var(--mj-brand-primary);
        color: var(--mj-brand-on-primary);
      }

      .mj-sheets-undo-group {
        display: inline-flex;
        align-items: center;
        gap: 2px;
        padding: 2px;
        background: var(--mj-bg-surface);
        border: 1px solid var(--mj-border-subtle);
        border-radius: 6px;
      }

      .mj-sheets-tool-btn--icon {
        padding: 4px 8px;
      }

      .mj-sheets-active-mode-chip {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 4px 9px;
        font-size: 12px;
        font-weight: 600;
        color: var(--mj-brand-primary);
        background: var(--mj-brand-primary-subtle);
        border: 1px solid var(--mj-brand-primary);
        border-radius: 6px;
        cursor: pointer;
      }

      .mj-sheets-more-anchor {
        position: relative;
        display: inline-flex;
      }

      .mj-sheets-more-menu {
        position: absolute;
        top: 44px;
        right: 10px;
        z-index: 200;
        width: 310px;
        max-height: min(440px, calc(100% - 56px));
        overflow-y: auto;
        background: var(--mj-bg-surface-card);
        border: 1px solid var(--mj-border-default);
        border-radius: 10px;
        box-shadow: var(--mj-shadow-lg);
        padding: 8px;
      }

      .mj-sheets-more-menu-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 4px 6px 8px;
        border-bottom: 1px solid var(--mj-border-subtle);
        margin-bottom: 6px;
      }

      .mj-sheets-more-menu-title {
        display: block;
        font-size: 12px;
        font-weight: 700;
        color: var(--mj-text-primary);
      }

      .mj-sheets-more-menu-hint {
        display: block;
        font-size: 11px;
        color: var(--mj-text-muted);
      }

      .mj-sheets-more-reset-btn {
        font-size: 11px;
        font-weight: 600;
        color: var(--mj-brand-primary);
        background: transparent;
        border: none;
        cursor: pointer;
        padding: 3px 6px;
        border-radius: 4px;
      }

      .mj-sheets-more-reset-btn:hover {
        background: var(--mj-brand-primary-subtle);
      }

      .mj-sheets-more-section {
        margin-bottom: 8px;
      }

      .mj-sheets-more-section-label {
        font-size: 10px;
        font-weight: 700;
        text-transform: uppercase;
        letter-spacing: 0.05em;
        color: var(--mj-text-muted);
        padding: 4px 6px;
      }

      .mj-sheets-more-row {
        display: flex;
        align-items: center;
        gap: 4px;
      }

      .mj-sheets-more-action {
        flex: 1;
        display: flex;
        align-items: center;
        gap: 8px;
        text-align: left;
        background: transparent;
        border: none;
        border-radius: 6px;
        padding: 6px 8px;
        color: var(--mj-text-primary);
        cursor: pointer;
      }

      .mj-sheets-more-action:hover:not(:disabled),
      .mj-sheets-more-action.active {
        background: var(--mj-bg-surface-hover);
      }

      .mj-sheets-more-action:disabled {
        opacity: 0.45;
        cursor: not-allowed;
      }

      .mj-sheets-more-action-text {
        display: flex;
        flex-direction: column;
        min-width: 0;
      }

      .mj-sheets-more-action-label {
        font-size: 12px;
        font-weight: 600;
      }

      .mj-sheets-more-action-desc {
        font-size: 11px;
        color: var(--mj-text-muted);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }

      .mj-sheets-pin-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 26px;
        height: 26px;
        border-radius: 5px;
        border: 1px solid transparent;
        background: transparent;
        color: var(--mj-text-muted);
        cursor: pointer;
      }

      .mj-sheets-pin-btn.pinned {
        color: var(--mj-brand-primary);
        background: var(--mj-brand-primary-subtle);
      }

      .mj-sheets-pin-btn:disabled {
        opacity: 0.35;
        cursor: not-allowed;
      }

      .mj-sheets-title-input {
        font-size: 13px;
        font-weight: 600;
        color: var(--mj-text-primary);
        background: transparent;
        border: 1px solid transparent;
        border-radius: 6px;
        padding: 4px 8px;
        min-width: 110px;
        max-width: 165px;
        text-overflow: ellipsis;
        transition: border-color 120ms ease, background-color 120ms ease;
      }
      .mj-sheets-title-input[readonly] {
        display: none;
      }
      .mj-sheets-title-input:hover:not([readonly]),
      .mj-sheets-title-input:focus:not([readonly]) {
        background: var(--mj-bg-surface);
        border-color: var(--mj-border-default);
      }

      .mj-sheets-mode-pills {
        display: inline-flex;
        background: var(--mj-bg-surface-sunken);
        border: 1px solid var(--mj-border-subtle);
        border-radius: 6px;
        padding: 2px;
        gap: 2px;
      }

      .mj-sheets-mode-pill {
        border: none;
        background: transparent;
        color: var(--mj-text-secondary);
        font-size: 12px;
        font-weight: 500;
        padding: 4px 10px;
        border-radius: 4px;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        gap: 5px;
      }

      .mj-sheets-mode-pill.active {
        background: var(--mj-bg-surface-card);
        color: var(--mj-brand-primary);
        font-weight: 600;
      }

      .mj-sheets-tool-btn {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        padding: 5px 9px;
        font-size: 12px;
        font-weight: 500;
        color: var(--mj-text-primary);
        background: var(--mj-bg-surface);
        border: 1px solid var(--mj-border-default);
        border-radius: 6px;
        cursor: pointer;
      }

      .mj-sheets-tool-btn:hover:not(:disabled) {
        background: var(--mj-bg-surface-hover);
      }

      .mj-sheets-tool-btn.active {
        background: var(--mj-brand-primary-subtle);
        color: var(--mj-brand-primary);
        border-color: var(--mj-brand-primary);
      }

      .mj-sheets-save-btn {
        background: var(--mj-brand-primary);
        color: var(--mj-text-inverse);
        border-color: var(--mj-brand-primary);
      }

      .mj-sheets-divider {
        width: 1px;
        height: 20px;
        background: var(--mj-border-subtle);
        margin: 0 2px;
      }

      .mj-sheets-collab-badge {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        font-size: 11px;
        font-weight: 600;
        padding: 4px 8px;
        border-radius: 999px;
        background: var(--mj-bg-surface-sunken);
        color: var(--mj-text-secondary);
        border: 1px solid var(--mj-border-subtle);
      }

      .mj-sheets-collab-badge.compact {
        padding: 0;
        background: transparent;
        border: none;
      }

      .mj-sheets-collab-dot {
        width: 7px;
        height: 7px;
        border-radius: 50%;
        background: var(--mj-status-success);
      }

      .mj-sheets-collab-badge[data-status='readonly'] .mj-sheets-collab-dot {
        background: var(--mj-status-warning);
      }

      .mj-sheets-collab-badge[data-status='revoked'] .mj-sheets-collab-dot {
        background: var(--mj-status-error);
      }

      .mj-sheets-collab-badge[data-status='error'] {
        background: var(--mj-status-error-bg);
        border-color: var(--mj-status-error-border);
        color: var(--mj-status-error-text);
      }

      .mj-sheets-collab-badge[data-status='error'] .mj-sheets-collab-dot {
        background: var(--mj-status-error);
      }

      .mj-sheets-collab-retry-btn {
        display: inline-flex;
        align-items: center;
        padding: 2px 8px;
        border-radius: 999px;
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
        border: 1px solid var(--mj-status-error-border);
        background: var(--mj-bg-surface);
        color: var(--mj-status-error-text);
      }

      .mj-sheets-collab-retry-btn:hover {
        background: var(--mj-bg-surface-hover);
      }

      .mj-sheets-presence-strip {
        display: inline-flex;
        align-items: center;
        gap: 4px;
      }

      .mj-sheets-presence-avatar {
        height: 24px;
        min-width: 24px;
        border-radius: 12px;
        padding: 0 6px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 4px;
        font-size: 10px;
        font-weight: 700;
        color: var(--mj-text-inverse);
        cursor: pointer;
        transition: transform 0.15s ease;
      }

      .mj-sheets-presence-avatar:hover {
        transform: scale(1.05);
      }

      .mj-sheets-presence-range-tag {
        font-size: 9px;
        font-weight: 500;
        opacity: 0.9;
        background: rgba(0, 0, 0, 0.25);
        padding: 1px 4px;
        border-radius: 4px;
      }

      .mj-sheets-status-banner {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 6px 12px;
        font-size: 12px;
        background: var(--mj-brand-primary-subtle);
        color: var(--mj-text-primary);
        border-bottom: 1px solid var(--mj-border-default);
      }

      .mj-sheets-status-banner--readonly {
        background: var(--mj-bg-surface-sunken);
        color: var(--mj-text-secondary);
      }

      .mj-sheets-status-banner--warning {
        background: var(--mj-bg-surface-sunken);
        color: var(--mj-status-warning);
        border-bottom-color: var(--mj-status-warning);
      }

      .mj-sheets-banner-retry {
        margin-left: auto;
      }

      .mj-sheets-banner-close {
        margin-left: auto;
        border: none;
        background: transparent;
        color: var(--mj-text-secondary);
        cursor: pointer;
      }

      .mj-sheets-formula-bar {
        box-sizing: border-box;
        flex: 0 0 36px;
        white-space: nowrap;
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 2px 10px;
        background: var(--mj-bg-surface);
        border-bottom: 1px solid var(--mj-border-default);
      }

      .mj-sheets-range-input {
        box-sizing: border-box;
        width: 82px;
        text-align: center;
        font-family: var(--mj-font-family-mono, monospace);
        font-size: 12px;
        font-weight: 700;
        padding: 4px;
        border-radius: 4px;
        background: var(--mj-bg-surface-sunken);
        color: var(--mj-brand-primary);
        border: 1px solid var(--mj-border-default);
      }

      .mj-sheets-fx-label {
        font-style: italic;
        font-weight: 700;
        font-size: 13px;
        color: var(--mj-text-muted);
      }

      .mj-sheets-formula-input-wrap,
      .mj-sheets-formula-input {
        min-width: 0;
      }

      .mj-sheets-formula-input-wrap {
        position: relative;
        flex: 1;
        display: flex;
      }

      .mj-sheets-formula-input {
        flex: 1;
        width: 100%;
        font-family: var(--mj-font-family-mono, monospace);
        font-size: 12px;
        padding: 5px 10px;
        border-radius: 4px;
        border: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface);
        color: var(--mj-text-primary);
      }

      .mj-sheets-formula-autocomplete {
        position: absolute;
        top: calc(100% + 4px);
        left: 0;
        min-width: 340px;
        max-width: 520px;
        z-index: 40;
        background: var(--mj-bg-surface-card);
        border: 1px solid var(--mj-border-default);
        border-radius: 8px;
        box-shadow: var(--mj-shadow-lg, 0 12px 28px rgba(15, 23, 42, 0.16));
        padding: 4px;
        display: flex;
        flex-direction: column;
        gap: 2px;
      }
      .mj-sheets-autocomplete-item {
        border: none;
        background: transparent;
        text-align: left;
        padding: 6px 8px;
        border-radius: 5px;
        cursor: pointer;
        display: flex;
        flex-direction: column;
        gap: 2px;
      }
      .mj-sheets-autocomplete-item:hover,
      .mj-sheets-autocomplete-item.active {
        background: var(--mj-bg-surface-hover);
      }
      .mj-sheets-ac-sig {
        font-family: var(--mj-font-family-mono, monospace);
        font-size: 11px;
        font-weight: 700;
        color: var(--mj-brand-primary);
      }
      .mj-sheets-ac-desc {
        font-size: 11px;
        color: var(--mj-text-muted);
      }
      .mj-sheets-freeze-anchor {
        position: relative;
        display: inline-flex;
      }
      .mj-sheets-freeze-menu {
        position: absolute;
        top: calc(100% + 4px);
        right: 0;
        min-width: 210px;
        z-index: 45;
        background: var(--mj-bg-surface-card);
        border: 1px solid var(--mj-border-default);
        border-radius: 8px;
        box-shadow: var(--mj-shadow-lg, 0 12px 28px rgba(15, 23, 42, 0.16));
        padding: 4px;
        display: flex;
        flex-direction: column;
        gap: 2px;
      }
      .mj-sheets-freeze-menu-item {
        border: none;
        background: transparent;
        text-align: left;
        padding: 6px 10px;
        border-radius: 5px;
        font-size: 12px;
        color: var(--mj-text-primary);
        cursor: pointer;
      }
      .mj-sheets-freeze-menu-item:hover {
        background: var(--mj-bg-surface-hover);
      }
      .mj-sheets-sparkline {
        width: 84px;
        height: 20px;
        display: block;
      }

      .mj-sheets-stable-formula-badge {
        font-size: 11px;
        font-weight: 600;
        padding: 3px 8px;
        border-radius: 999px;
        background: var(--mj-status-success-bg);
        color: var(--mj-status-success-text);
        white-space: nowrap;
      }

      .mj-sheets-workspace-body {
        position: relative;
        isolation: isolate;
        display: flex;
        flex: 1;
        min-height: 0;
        overflow: hidden;
      }

      .mj-sheets-main-pane {
        display: flex;
        flex-direction: column;
        flex: 1;
        min-width: 0;
        min-height: 0;
      }

      .mj-sheets-grid-scroll {
        flex: 1;
        overflow: auto;
        background: var(--mj-bg-surface);
        min-height: 120px;
      }

      .mj-sheets-grid-canvas {
        position: relative;
        display: inline-block;
        min-width: 100%;
        min-height: 100%;
      }

      .mj-sheets-floating-chart {
        position: absolute;
        z-index: 4;
        box-shadow: 0 8px 24px color-mix(in srgb, var(--mj-text-primary) 16%, transparent);
        border-color: var(--mj-border-strong);
        min-width: 260px;
        max-width: none;
      }

      .mj-sheets-floating-chart:hover {
        border-color: var(--mj-brand-primary);
      }

      .mj-sheets-chart-title-wrap {
        display: flex;
        align-items: flex-start;
        gap: 6px;
        min-width: 0;
      }

      .mj-sheets-chart-card-draggable {
        cursor: grab;
        user-select: none;
      }

      .mj-sheets-chart-card-draggable:active {
        cursor: grabbing;
      }

      .mj-sheets-chart-drag-grip {
        color: var(--mj-text-muted);
        padding-top: 2px;
        font-size: 12px;
      }

      .mj-sheets-chart-resize-handle {
        position: absolute;
        right: 3px;
        bottom: 3px;
        width: 12px;
        height: 12px;
        cursor: nwse-resize;
        border-right: 2px solid var(--mj-text-muted);
        border-bottom: 2px solid var(--mj-text-muted);
        border-bottom-right-radius: 3px;
        opacity: 0.7;
      }

      .mj-sheets-chart-resize-handle:hover {
        opacity: 1;
        border-color: var(--mj-brand-primary);
      }

      .mj-sheets-grid-table {
        border-collapse: collapse;
        table-layout: fixed;
        font-size: 12px;
      }

      .mj-sheets-corner-header,
      .mj-sheets-col-header,
      .mj-sheets-row-header {
        background: var(--mj-bg-surface-sunken);
        color: var(--mj-text-secondary);
        border: 1px solid var(--mj-border-default);
        font-weight: 600;
        user-select: none;
      }

      .mj-sheets-corner-header {
        width: 42px;
        min-width: 42px;
        text-align: center;
        position: sticky;
        top: 0;
        left: 0;
        z-index: 8;
      }

      .mj-sheets-col-header {
        padding: 5px 8px;
        text-align: center;
        position: sticky;
        top: 0;
        z-index: 6;
        cursor: pointer;
      }

      .mj-sheets-col-header.selected,
      .mj-sheets-col-header.in-range,
      .mj-sheets-row-header.selected,
      .mj-sheets-row-header.in-range {
        background: var(--mj-brand-primary-subtle);
        color: var(--mj-brand-primary);
      }

      .mj-sheets-col-header {
        user-select: none;
      }

      .mj-sheets-col-header-inner {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 4px;
      }

      .mj-sheets-col-custom-label {
        font-size: 10px;
        color: var(--mj-text-muted);
      }

      .mj-sheets-row-header {
        width: 42px;
        min-width: 42px;
        text-align: center;
        padding: 4px;
        position: sticky;
        left: 0;
        z-index: 2;
        cursor: pointer;
        user-select: none;
      }

      .mj-sheets-col-resize-handle {
        position: absolute;
        top: 0;
        right: 0;
        width: 5px;
        height: 100%;
        cursor: col-resize;
        z-index: 3;
      }

      .mj-sheets-col-resize-handle:hover {
        background: var(--mj-brand-primary);
      }

      .mj-sheets-row-resize-handle {
        position: absolute;
        left: 0;
        bottom: 0;
        width: 100%;
        height: 4px;
        cursor: row-resize;
        z-index: 3;
      }

      .mj-sheets-row-resize-handle:hover {
        background: var(--mj-brand-primary);
      }

      .mj-sheets-grid-scroll:focus {
        outline: none;
      }

      .mj-sheets-grid-table,
      .mj-sheets-formula-input,
      .mj-sheets-tab-bar,
      .mj-sheets-model-insights {
        font-variant-numeric: tabular-nums lining-nums;
      }

      .mj-sheets-grid-table {
        user-select: none;
      }

      .mj-sheets-cell-cut-source {
        outline: 2px dashed var(--mj-brand-primary);
        outline-offset: -2px;
      }

      .mj-sheets-cell {
        border: 1px solid color-mix(in srgb, var(--mj-border-strong) 68%, var(--mj-text-primary));
        padding: 0;
        height: 28px;
        min-width: 105px;
        background: var(--mj-bg-surface);
        color: var(--mj-text-primary);
        position: relative;
        cursor: cell;
      }

      .mj-sheets-frozen-row > td {
        position: sticky;
        z-index: 3;
        border-bottom: 2px solid var(--mj-brand-primary);
      }

      .mj-sheets-frozen-row > td.mj-sheets-row-header {
        z-index: 4;
      }

      .mj-sheets-col-header.mj-sheets-frozen-col {
        position: sticky;
        z-index: 7;
        border-right: 2px solid var(--mj-brand-primary);
      }

      .mj-sheets-cell.mj-sheets-frozen-col {
        position: sticky;
        z-index: 3;
        border-right: 2px solid var(--mj-brand-primary);
      }

      .mj-sheets-frozen-row > td.mj-sheets-cell.mj-sheets-frozen-col {
        z-index: 4;
      }

      .financial-header .mj-sheets-cell {
        background: color-mix(in srgb, var(--mj-brand-primary) 10%, var(--mj-bg-surface));
        font-weight: 650;
        border-bottom: 2px solid var(--mj-border-strong);
      }

      .financial-subtotal .mj-sheets-cell,
      .financial-grand-total .mj-sheets-cell {
        border-top: 1px solid var(--mj-border-strong);
        background: var(--mj-bg-surface-card);
        font-weight: 700;
      }

      .financial-grand-total .mj-sheets-cell {
        background: color-mix(in srgb, var(--mj-brand-primary) 8%, var(--mj-bg-surface));
        border-bottom: 3px double var(--mj-brand-primary);
      }

      .mj-sheets-cell[data-bound-mode="Live"] {
        box-shadow: inset 3px 0 var(--mj-status-success);
      }

      .mj-sheets-cell[data-bound-mode="Frozen"] {
        box-shadow: inset 3px 0 var(--mj-status-info);
      }

      .mj-sheets-cell.in-range {
        background: var(--mj-surface-base-bg-selected);
      }

      .mj-sheets-cell.has-peer-selection {
        box-shadow: inset 0 0 0 2px var(--mj-sheets-peer-color, var(--mj-brand-primary));
        z-index: 2;
      }

      .mj-sheets-peer-cell-badge {
        position: absolute;
        top: -16px;
        left: -1px;
        z-index: 4;
        font-size: 10px;
        font-weight: 600;
        padding: 1px 6px;
        border-radius: 3px 3px 3px 0;
        color: var(--mj-text-inverse);
        white-space: nowrap;
        pointer-events: none;
        display: inline-flex;
        align-items: center;
        gap: 3px;
      }

      .mj-sheets-cell.active {
        outline: 2px solid var(--mj-brand-primary);
        outline-offset: -2px;
        z-index: 1;
      }

      .mj-sheets-cell.formula-pointed {
        background: color-mix(in srgb, var(--mj-status-info) 12%, var(--mj-bg-surface));
      }

      .mj-sheets-cell.formula-pointed::after {
        content: '';
        position: absolute;
        inset: 0;
        pointer-events: none;
        z-index: 3;
        border-style: dashed;
        border-color: var(--mj-status-info);
        border-width: 0;
      }

      .mj-sheets-cell.formula-pointed-top::after {
        border-top-width: 2px;
      }

      .mj-sheets-cell.formula-pointed-bottom::after {
        border-bottom-width: 2px;
      }

      .mj-sheets-cell.formula-pointed-left::after {
        border-left-width: 2px;
      }

      .mj-sheets-cell.formula-pointed-right::after {
        border-right-width: 2px;
      }

      .mj-sheets-cell.is-bold .mj-sheets-cell-text {
        font-weight: 700;
      }

      .mj-sheets-cell.is-italic .mj-sheets-cell-text {
        font-style: italic;
      }

      .mj-sheets-cell.align-right .mj-sheets-cell-content {
        justify-content: flex-end;
      }

      .mj-sheets-cell.align-center .mj-sheets-cell-content {
        justify-content: center;
      }

      .mj-sheets-cell.access-denied {
        background: var(--mj-bg-surface-sunken);
      }

      .mj-sheets-cell.tone-success {
        background: color-mix(in srgb, var(--mj-status-success) 8%, var(--mj-bg-surface));
        color: var(--mj-status-success-text);
      }

      .mj-sheets-cell.tone-warning {
        background: color-mix(in srgb, var(--mj-status-warning) 8%, var(--mj-bg-surface));
        color: var(--mj-status-warning-text);
      }

      .mj-sheets-cell.tone-danger {
        background: color-mix(in srgb, var(--mj-status-error) 8%, var(--mj-bg-surface));
        color: var(--mj-status-error-text);
      }

      .mj-sheets-cell.tone-info {
        background: color-mix(in srgb, var(--mj-status-info) 8%, var(--mj-bg-surface));
        color: var(--mj-status-info-text);
      }

      .mj-sheets-cell-content {
        display: flex;
        align-items: center;
        padding: 3px 7px;
        height: 100%;
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;
      }

      .mj-sheets-access-denied-pill {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        font-size: 11px;
        font-weight: 700;
        color: var(--mj-status-error);
      }

      .mj-sheets-formula-corner {
        position: absolute;
        top: 0;
        right: 0;
        width: 0;
        height: 0;
        border-left: 6px solid transparent;
        border-top: 6px solid var(--mj-brand-primary);
      }

      .mj-sheets-comment-corner {
        position: absolute;
        top: 0;
        right: 0;
        width: 0;
        height: 0;
        border-left: 8px solid transparent;
        border-top: 8px solid var(--mj-status-warning);
        z-index: 3;
        cursor: pointer;
      }

      .mj-sheets-comment-hover-bubble {
        display: none;
        position: absolute;
        top: calc(100% + 4px);
        left: 0;
        min-width: 220px;
        max-width: 300px;
        background: var(--mj-bg-surface-elevated, var(--mj-bg-surface));
        color: var(--mj-text-primary);
        border: 1px solid var(--mj-border-default);
        border-left: 3px solid var(--mj-status-warning);
        border-radius: 6px;
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.16);
        padding: 8px 10px;
        z-index: 30;
        white-space: normal;
        cursor: pointer;
      }

      .mj-sheets-cell:hover .mj-sheets-comment-hover-bubble {
        display: flex;
        flex-direction: column;
        gap: 6px;
      }

      .mj-sheets-comment-bubble-thread {
        display: flex;
        flex-direction: column;
        gap: 3px;
      }

      .mj-sheets-comment-bubble-thread + .mj-sheets-comment-bubble-thread {
        border-top: 1px solid var(--mj-border-subtle);
        padding-top: 6px;
      }

      .mj-sheets-comment-bubble-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        font-size: 11px;
      }

      .mj-sheets-comment-bubble-author {
        font-weight: 700;
        color: var(--mj-text-primary);
        display: inline-flex;
        align-items: center;
        gap: 4px;
      }

      .mj-sheets-comment-bubble-author i {
        color: var(--mj-status-warning);
      }

      .mj-sheets-comment-bubble-anchor {
        font-family: var(--mj-font-family-mono, monospace);
        font-size: 10px;
        padding: 1px 4px;
        border-radius: 3px;
        background: var(--mj-bg-surface-sunken);
        color: var(--mj-text-secondary);
      }

      .mj-sheets-comment-bubble-body {
        font-size: 12px;
        line-height: 1.35;
        color: var(--mj-text-primary);
        word-break: break-word;
      }

      .mj-sheets-comment-bubble-meta {
        font-size: 10px;
        color: var(--mj-text-muted);
      }

      .mj-sheets-validation-badge {
        margin-left: auto;
        width: 14px;
        height: 14px;
        border-radius: 50%;
        background: var(--mj-status-error);
        color: var(--mj-status-on-error);
        font-size: 10px;
        font-weight: 700;
        display: inline-flex;
        align-items: center;
        justify-content: center;
      }

      .mj-sheets-inline-cell-input {
        width: 100%;
        height: 100%;
        border: none;
        padding: 3px 7px;
        font-size: 12px;
        font-family: var(--mj-font-family-mono, monospace);
        background: var(--mj-bg-surface);
        color: var(--mj-text-primary);
      }

      .mj-sheets-objects-splitter {
        width: 7px;
        flex-shrink: 0;
        background: var(--mj-bg-surface-sunken);
        border-inline-start: 1px solid var(--mj-border-default);
        display: grid;
        place-items: center;
        cursor: col-resize;
        user-select: none;
      }

      .mj-sheets-objects-splitter:hover {
        background: color-mix(in srgb, var(--mj-brand-primary) 12%, var(--mj-bg-surface-sunken));
      }

      .mj-sheets-objects-splitter-pill {
        width: 3px;
        height: 44px;
        border-radius: 999px;
        background: var(--mj-border-strong);
      }

      .mj-sheets-panel-backdrop {
        position: absolute;
        inset: 0;
        border: 0;
        background: var(--mj-bg-overlay);
        z-index: var(--mj-z-drawer);
      }

      .mj-sheets-objects-strip.overlay {
        position: absolute;
        inset: 0 0 0 auto;
        max-width: 92%;
        z-index: calc(var(--mj-z-drawer) + 1);
        box-shadow: var(--mj-shadow-lg);
      }

      .mj-sheets-panel-title {
        display: flex;
        align-items: center;
        gap: 8px;
        font-size: 14px;
      }

      .mj-sheets-panel-title strong { flex: 1; }
      .mj-sheets-panel-title > i { color: var(--mj-brand-primary); }

      .mj-sheets-objects-strip {
        box-sizing: border-box;
        max-width: 50%;
        scrollbar-width: thin;
        flex-shrink: 0;
        min-height: 120px;
        overflow-y: auto;
        padding: 10px 14px;
        background: var(--mj-bg-surface-sunken);
        display: flex;
        flex-direction: column;
        gap: 12px;
      }

      .mj-sheets-objects-section {
        display: flex;
        flex-direction: column;
        gap: 8px;
      }

      .mj-sheets-section-header {
        display: flex;
        align-items: center;
        gap: 6px;
        font-size: 12px;
        font-weight: 700;
        color: var(--mj-text-secondary);
        text-transform: uppercase;
        letter-spacing: 0.04em;
      }

      .mj-sheets-cards-row {
        display: flex;
        flex-wrap: wrap;
        gap: 12px;
      }

      .mj-sheets-cards-row > .mj-sheets-object-card {
        flex: 1 1 100%;
        box-sizing: border-box;
      }

      .mj-sheets-object-card {
        background: var(--mj-bg-surface-card);
        border: 1px solid var(--mj-border-default);
        border-radius: 8px;
        padding: 10px 12px;
        min-width: 300px;
        max-width: 440px;
        flex: 1;
        display: flex;
        flex-direction: column;
        gap: 8px;
      }

      .mj-sheets-objects-strip .mj-sheets-object-card {
        min-width: 0;
        max-width: 100%;
        overflow-wrap: anywhere;
      }

      .mj-sheets-objects-strip .mj-sheets-card-top,
      .mj-sheets-objects-strip .mj-sheets-card-actions,
      .mj-sheets-object-card .mj-sheets-action-btns {
        flex-wrap: wrap;
      }

      .mj-sheets-chart-card .mj-sheets-card-meta { display: block; }
      .mj-sheets-chart-card .mj-sheets-mini-btn { padding: 4px 6px; }
      .mj-sheets-chart-card .mj-sheets-card-title { font-size: 16px; }
      .mj-sheets-chart-card .mj-sheets-card-top { flex-wrap: wrap; }

      .mj-sheets-objects-strip .mj-sheets-model-insights {
        flex: none;
        align-items: flex-start;
        font-size: 12px;
      }

      .mj-sheets-model-insights .mj-sheets-mini-btn {
        color: var(--mj-status-success-text);
        background: var(--mj-status-success-bg);
        border-color: var(--mj-status-success-border);
      }

      .mj-sheets-object-card.has-error {
        border-color: var(--mj-status-error);
      }

      .mj-sheets-card-top {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 8px;
      }

      .mj-sheets-card-title {
        display: block;
        font-size: 13px;
        color: var(--mj-text-primary);
      }

      .mj-sheets-card-meta {
        font-size: 11px;
        color: var(--mj-text-muted);
      }

      .mj-sheets-mode-badge {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        font-size: 11px;
        font-weight: 600;
        padding: 3px 8px;
        border-radius: 999px;
        background: var(--mj-brand-primary-subtle);
        color: var(--mj-brand-primary);
      }

      .mj-sheets-mode-badge.frozen {
        background: var(--mj-bg-surface-sunken);
        color: var(--mj-text-secondary);
      }

      .mj-sheets-calc-cols {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
      }

      .mj-sheets-calc-pill {
        font-size: 11px;
        padding: 2px 7px;
        border-radius: 4px;
        background: var(--mj-bg-surface-sunken);
        color: var(--mj-text-secondary);
        border: 1px solid var(--mj-border-subtle);
      }

      .mj-sheets-table-provenance {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 6px 8px;
        border-radius: 6px;
        background: var(--mj-bg-surface-sunken);
        color: var(--mj-status-success);
        font-size: 11px;
      }

      .mj-sheets-table-error {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 6px 8px;
        border-radius: 6px;
        background: var(--mj-bg-surface-sunken);
        color: var(--mj-status-error);
        font-size: 12px;
        font-weight: 600;
      }

      .mj-sheets-card-actions {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        margin-top: auto;
      }

      .mj-sheets-row-count {
        font-size: 11px;
        color: var(--mj-text-muted);
      }

      .mj-sheets-action-btns {
        display: inline-flex;
        align-items: center;
        gap: 6px;
      }

      .mj-sheets-mini-btn {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 3px 8px;
        font-size: 11px;
        font-weight: 500;
        border-radius: 4px;
        border: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface);
        color: var(--mj-text-primary);
        cursor: pointer;
      }

      .mj-sheets-mini-select {
        padding: 3px 6px;
        font-size: 11px;
        border-radius: 4px;
        border: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface);
        color: var(--mj-text-primary);
      }

      .mj-sheets-chart-stage {
        height: 320px;
        min-height: 150px;
        overflow-y: auto;
        min-width: 0;
      }

      .mj-sheets-floating-chart .mj-sheets-chart-stage {
        flex: 1 0 160px;
        height: auto;
      }

      .mj-sheets-chart-empty {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 8px;
        min-height: 110px;
        padding: 12px;
        text-align: center;
        font-size: 12px;
        color: var(--mj-text-secondary);
        background: var(--mj-bg-surface);
        border-radius: 6px;
        border: 1px dashed var(--mj-border-default);
      }

      .mj-sheets-ole-host {
        min-height: 260px;
        display: flex;
        flex-direction: column;
        border: 1px solid var(--mj-border-subtle);
        border-radius: 6px;
        overflow: hidden;
        background: var(--mj-bg-surface);
      }

      .mj-sheets-ole-host mj-artifact-type-plugin-viewer {
        flex: 1 1 auto;
        min-height: 0;
        display: block;
        width: 100%;
        height: 100%;
      }

      .mj-sheets-ole-fallback {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 8px;
        height: 180px;
        color: var(--mj-text-secondary);
        font-size: 12px;
      }

      .mj-sheets-ole-error {
        color: var(--mj-status-error);
        padding: 0 12px;
        text-align: center;
      }

      .mj-sheets-tab-bar {
        white-space: nowrap;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 6px 12px;
        background: var(--mj-bg-surface-card);
        border-top: 1px solid var(--mj-border-default);
        min-width: 0;
        overflow: hidden;
      }

      .mj-sheets-tabs-list {
        display: flex;
        align-items: center;
        gap: 6px;
        flex: 1 1 auto;
        min-width: 0;
        overflow-x: auto;
        scrollbar-width: none;
      }

      .mj-sheets-tab-pill {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 5px 12px;
        font-size: 12px;
        font-weight: 500;
        border-radius: 6px;
        background: var(--mj-bg-surface-sunken);
        color: var(--mj-text-secondary);
        border: 1px solid var(--mj-border-subtle);
        cursor: pointer;
      }

      .mj-sheets-tab-pill.active {
        background: var(--mj-brand-primary-subtle);
        color: var(--mj-brand-primary);
        border-color: var(--mj-brand-primary);
        font-weight: 600;
      }

      .mj-sheets-tab-close {
        border: none;
        background: transparent;
        color: inherit;
        cursor: pointer;
        padding: 0 2px;
        font-size: 11px;
      }

      .mj-sheets-tab-rename-input {
        border: 1px solid var(--mj-brand-primary);
        background: var(--mj-bg-surface);
        color: var(--mj-text-primary);
        border-radius: 4px;
        padding: 1px 6px;
        font-size: 12px;
        font-weight: 600;
        min-width: 90px;
        outline: none;
        box-shadow: var(--mj-focus-ring);
      }

      .mj-sheets-add-tab-btn {
        border: 1px dashed var(--mj-border-default);
        background: transparent;
        color: var(--mj-text-secondary);
        font-size: 12px;
        padding: 4px 10px;
        border-radius: 6px;
        cursor: pointer;
        flex-shrink: 0;
      }

      .mj-sheets-tab-stats {
        display: flex;
        align-items: center;
        gap: 12px;
        font-size: 11px;
        color: var(--mj-text-muted);
        flex-shrink: 0;
      }

      .mj-sheets-comments-drawer {
        width: 368px;
        min-width: 368px;
        border-left: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface-card);
        display: flex;
        flex-direction: column;
        overflow: hidden;
      }

      .mj-sheets-redlines-toggle {
        gap: 6px;
        font-weight: 500;
      }

      .mj-sheets-redlines-dot {
        width: 8px;
        height: 8px;
        border-radius: var(--mj-radius-full, 9999px);
        background: var(--mj-status-success);
        flex-shrink: 0;
      }

      .mj-sheets-redlines-dot.clean {
        background: var(--mj-text-muted);
      }

      .mj-sheets-formula-suggestion-hint {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        max-width: 340px;
        padding: 2px 8px;
        border-radius: var(--mj-radius-full, 9999px);
        border: 1px solid color-mix(in srgb, var(--mj-status-success) 38%, var(--mj-border-subtle));
        background: color-mix(in srgb, var(--mj-status-success) 10%, var(--mj-bg-surface));
        color: var(--mj-status-success-text);
        font-size: 11px;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        flex-shrink: 0;
      }

      .mj-sheets-formula-suggestion-meta {
        color: var(--mj-text-secondary);
        font-weight: 400;
        overflow: hidden;
        text-overflow: ellipsis;
      }

      .mj-sheets-cell.has-pending-suggestion {
        background: color-mix(in srgb, var(--mj-status-success) 10%, var(--mj-bg-surface));
        box-shadow: inset 3px 0 var(--mj-status-success);
        cursor: pointer;
        height: auto;
        min-height: 44px;
        vertical-align: middle;
      }

      .mj-sheets-cell.has-pending-suggestion .mj-sheets-cell-content {
        padding: 5px 8px;
        height: auto;
        min-height: 42px;
        white-space: normal;
        overflow: visible;
      }

      .mj-sheets-cell-suggestion-stack {
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        justify-content: center;
        width: 100%;
        line-height: 1.25;
        gap: 2px;
        min-width: 0;
      }

      .mj-sheets-cell.align-right .mj-sheets-cell-suggestion-stack {
        align-items: flex-end;
      }

      .mj-sheets-cell-suggestion-del {
        font-size: 10.5px;
        line-height: 1.2;
        color: var(--mj-text-primary);
        text-decoration: line-through;
        text-decoration-color: currentColor;
        text-decoration-thickness: 1.25px;
        max-width: 100%;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }

      .mj-sheets-cell-suggestion-new-row {
        display: inline-flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 4px;
        max-width: 100%;
        min-width: 0;
      }

      .mj-sheets-cell.align-right .mj-sheets-cell-suggestion-new-row {
        justify-content: flex-end;
      }

      .mj-sheets-cell-suggestion-ins {
        font-size: 12px;
        line-height: 1.25;
        font-weight: 600;
        color: var(--mj-status-success-text);
        text-decoration: none;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }

      .mj-sheets-cell-suggestion-delta {
        font-size: 10px;
        font-weight: 600;
        padding: 0 5px;
        border-radius: var(--mj-radius-full, 9999px);
        background: var(--mj-status-success);
        color: var(--mj-status-on-success);
        white-space: nowrap;
        flex-shrink: 0;
      }

      .mj-sheets-drawer-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 8px 10px;
        border-bottom: 1px solid var(--mj-border-default);
      }

      .mj-sheets-drawer-header-meta {
        min-width: 0;
      }

      .mj-sheets-drawer-header h4 {
        margin: 0;
        font-size: 13px;
      }

      .mj-sheets-drawer-subtitle {
        font-size: 11px;
        color: var(--mj-text-muted);
      }

      .mj-sheets-comment-filters {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 6px 10px;
        border-bottom: 1px solid var(--mj-border-subtle);
        background: var(--mj-bg-surface);
      }

      .mj-sheets-filter-pill {
        border: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface-card);
        color: var(--mj-text-secondary);
        border-radius: var(--mj-radius-full, 9999px);
        padding: 3px 10px;
        font-size: 11px;
        font-weight: 500;
        cursor: pointer;
        transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease;
      }

      .mj-sheets-filter-pill:hover {
        border-color: var(--mj-brand-primary);
        color: var(--mj-text-primary);
      }

      .mj-sheets-filter-pill.active {
        background: var(--mj-brand-primary);
        border-color: var(--mj-brand-primary);
        color: var(--mj-brand-on-primary);
        font-weight: 600;
      }

      .mj-sheets-new-comment-box {
        padding: 8px 10px;
        border-bottom: 1px solid var(--mj-border-subtle);
        display: flex;
        flex-direction: column;
        gap: 4px;
      }

      .mj-sheets-new-comment-box.is-compact {
        padding: 6px 10px;
        gap: 3px;
      }

      .mj-sheets-anchor-preview {
        font-size: 10.5px;
        line-height: 1.2;
        color: var(--mj-text-muted);
      }

      .mj-sheets-threads-list {
        flex: 1;
        overflow-y: auto;
        padding: 8px 10px;
        display: flex;
        flex-direction: column;
        gap: 8px;
      }

      .mj-sheets-margin-card {
        background: var(--mj-bg-surface);
        border: 1px solid var(--mj-border-default);
        border-radius: 12px;
        box-shadow: 0 4px 16px color-mix(in srgb, var(--mj-text-primary) 5%, transparent);
        transition: border-color 180ms ease, box-shadow 180ms ease;
      }

      .mj-sheets-margin-card:hover {
        border-color: color-mix(in srgb, var(--mj-brand-primary) 45%, var(--mj-border-default));
      }

      .mj-sheets-margin-card.is-focused {
        border-color: var(--mj-brand-primary);
        animation: mjSheetsAnchorPulse 1.4s ease-out;
      }

      @keyframes mjSheetsAnchorPulse {
        0% {
          box-shadow: 0 0 0 0 color-mix(in srgb, var(--mj-brand-primary) 65%, transparent);
        }
        70% {
          box-shadow: 0 0 0 8px transparent;
        }
        100% {
          box-shadow: 0 0 0 0 transparent;
        }
      }

      .mj-sheets-thread-card {
        padding: 8px 10px;
        display: flex;
        flex-direction: column;
        gap: 6px;
      }

      .mj-sheets-thread-card.resolved {
        opacity: 0.78;
      }

      .mj-sheets-thread-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        font-size: 11px;
      }

      .mj-sheets-thread-header-right {
        display: inline-flex;
        align-items: center;
        gap: 6px;
      }

      .mj-sheets-thread-anchor-chip {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 2px 7px;
        border-radius: 6px;
        font-family: var(--mj-font-family-mono, monospace);
        font-size: 11px;
        font-weight: 600;
        background: color-mix(in srgb, var(--mj-status-warning) 16%, var(--mj-bg-surface));
        color: var(--mj-status-warning-text, var(--mj-status-warning));
        cursor: pointer;
      }

      .mj-sheets-thread-anchor {
        font-weight: 600;
        color: var(--mj-brand-primary);
        cursor: pointer;
      }

      .mj-sheets-thread-msg {
        padding: 5px 8px;
        border-radius: 8px;
        background: var(--mj-bg-surface-sunken);
        font-size: 12px;
      }

      .mj-sheets-thread-msg.agent-msg {
        border-left: 3px solid var(--mj-status-success);
        background: color-mix(in srgb, var(--mj-status-success) 6%, var(--mj-bg-surface-sunken));
      }

      .mj-sheets-msg-meta {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        font-size: 11px;
        color: var(--mj-text-muted);
        margin-bottom: 4px;
      }

      .mj-sheets-msg-author {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        color: var(--mj-text-primary);
      }

      .mj-sheets-msg-avatar {
        width: 20px;
        height: 20px;
        border-radius: var(--mj-radius-full, 9999px);
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 9px;
        font-weight: 700;
        background: var(--mj-brand-primary);
        color: var(--mj-brand-on-primary);
        flex-shrink: 0;
      }

      .mj-sheets-msg-avatar.agent {
        background: color-mix(in srgb, var(--mj-status-warning) 20%, var(--mj-bg-surface));
        color: var(--mj-status-warning-text, var(--mj-status-warning));
        font-size: 11px;
      }

      .mj-sheets-msg-time {
        font-size: 10px;
        color: var(--mj-text-muted);
        white-space: nowrap;
      }

      .mj-sheets-msg-body {
        margin: 0;
        line-height: 1.45;
        white-space: pre-wrap;
      }

      .mj-sheets-working-pill {
        display: flex;
        flex-direction: column;
        gap: 5px;
        padding: 7px 10px;
        border-radius: 8px;
        border: 1px solid color-mix(in srgb, var(--mj-brand-primary) 28%, var(--mj-border-subtle));
        background: color-mix(in srgb, var(--mj-brand-primary) 8%, var(--mj-bg-surface));
        color: var(--mj-brand-primary);
        font-size: 11.5px;
        font-weight: 500;
      }

      .mj-sheets-working-pill-row {
        display: inline-flex;
        align-items: center;
        gap: 6px;
      }

      .mj-sheets-working-sparkle {
        color: var(--mj-brand-primary);
      }

      .mj-sheets-working-shimmer {
        height: 4px;
        border-radius: var(--mj-radius-full, 9999px);
        background: linear-gradient(
          90deg,
          color-mix(in srgb, var(--mj-brand-primary) 16%, transparent) 0%,
          color-mix(in srgb, var(--mj-brand-primary) 42%, transparent) 50%,
          color-mix(in srgb, var(--mj-brand-primary) 16%, transparent) 100%
        );
        background-size: 200% 100%;
        animation: mjSheetsShimmerMove 1.4s infinite linear;
      }

      @keyframes mjSheetsShimmerMove {
        0% {
          background-position: 200% 0;
        }
        100% {
          background-position: -200% 0;
        }
      }

      .mj-sheets-source-pane,
      .mj-sheets-diff-pane {
        flex: 1;
        display: flex;
        flex-direction: column;
        padding: 12px;
        overflow: auto;
      }

      .mj-sheets-source-textarea {
        flex: 1;
        width: 100%;
        font-family: var(--mj-font-family-mono, monospace);
        font-size: 12px;
        padding: 10px;
        border-radius: 8px;
        border: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface-sunken);
        color: var(--mj-text-primary);
      }

      .mj-sheets-source-actions {
        margin-top: 8px;
        display: flex;
        justify-content: flex-end;
      }

      .mj-sheets-diff-summary {
        display: flex;
        gap: 12px;
        font-size: 12px;
        font-weight: 600;
        margin-bottom: 10px;
      }

      .mj-sheets-diff-line {
        display: flex;
        gap: 8px;
        font-family: var(--mj-font-family-mono, monospace);
        font-size: 12px;
        padding: 2px 6px;
      }

      .mj-sheets-diff-line[data-diff-type='added'] {
        background: var(--mj-brand-primary-subtle);
      }

      .mj-sheets-diff-line[data-diff-type='removed'] {
        background: var(--mj-bg-surface-sunken);
        color: var(--mj-status-error);
      }

      .mj-sheets-diff-code {
        margin: 0;
      }

      .mj-sheets-modal-backdrop {
        position: fixed;
        inset: 0;
        background: var(--mj-bg-overlay);
        display: flex;
        align-items: center;
        justify-content: center;
        z-index: 1000;
      }

      .mj-sheets-modal-dialog {
        width: 480px;
        max-width: 92vw;
        background: var(--mj-bg-surface-card);
        border: 1px solid var(--mj-border-default);
        border-radius: 10px;
        padding: 16px;
        display: flex;
        flex-direction: column;
        gap: 12px;
      }

      .mj-sheets-modal-header {
        display: flex;
        align-items: center;
        gap: 8px;
      }

      .mj-sheets-modal-header h3 {
        margin: 0;
        font-size: 15px;
      }

      .mj-sheets-modal-body {
        display: flex;
        flex-direction: column;
        gap: 10px;
        font-size: 13px;
      }

      .mj-sheets-form-row {
        display: flex;
        flex-direction: column;
        gap: 4px;
      }

      .mj-sheets-form-row label {
        font-size: 11px;
        font-weight: 600;
        color: var(--mj-text-secondary);
      }

      .mj-sheets-modal-input {
        padding: 6px 8px;
        font-size: 12px;
        border-radius: 6px;
        border: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface);
        color: var(--mj-text-primary);
      }

      .mj-sheets-confirm-checkbox {
        display: flex;
        align-items: flex-start;
        gap: 8px;
        font-size: 12px;
        cursor: pointer;
      }

      .mj-sheets-modal-footer {
        display: flex;
        justify-content: flex-end;
        gap: 8px;
      }

      .mj-sheets-chart-editor-dialog {
        width: 820px;
        max-width: 95vw;
        max-height: 90vh;
        overflow-y: auto;
      }

      .mj-sheets-chart-editor-grid {
        display: grid;
        grid-template-columns: minmax(280px, 1.1fr) minmax(280px, 1fr);
        gap: 16px;
        align-items: start;
      }

      .mj-sheets-chart-editor-controls {
        max-height: 62vh;
        overflow-y: auto;
        padding-right: 4px;
      }

      .mj-sheets-chart-editor-preview {
        background: var(--mj-bg-surface-sunken);
        border: 1px solid var(--mj-border-default);
        border-radius: 8px;
        padding: 12px;
        display: flex;
        flex-direction: column;
        gap: 8px;
      }

      .mj-sheets-chart-editor-preview-header {
        display: flex;
        flex-direction: column;
        gap: 2px;
        font-size: 12px;
        color: var(--mj-text-secondary);
      }

      .mj-sheets-chart-editor-preview-header strong {
        color: var(--mj-text-primary);
        font-size: 13px;
      }

      .mj-sheets-segmented-group {
        display: flex;
        gap: 4px;
      }

      .mj-sheets-seg-btn {
        flex: 1;
        padding: 5px 8px;
        font-size: 12px;
        font-weight: 500;
        border-radius: 6px;
        border: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface);
        color: var(--mj-text-secondary);
        cursor: pointer;
      }

      .mj-sheets-seg-btn.active {
        border-color: var(--mj-brand-primary);
        background: color-mix(in srgb, var(--mj-brand-primary) 14%, var(--mj-bg-surface));
        color: var(--mj-brand-primary);
        font-weight: 600;
      }

      .mj-sheets-range-input-row {
        display: flex;
        gap: 6px;
        align-items: center;
      }

      .mj-sheets-range-field {
        flex: 1;
        font-family: var(--mj-font-family-mono, monospace);
      }

      .mj-sheets-range-status {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        font-size: 11px;
      }

      .mj-sheets-range-status.valid {
        color: var(--mj-status-success);
      }

      .mj-sheets-range-status.invalid {
        color: var(--mj-status-warning);
      }

      .mj-sheets-two-col-row {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 8px;
      }

      .mj-sheets-series-check-list {
        display: flex;
        flex-direction: column;
        gap: 4px;
        padding: 6px 8px;
        border-radius: 6px;
        border: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface);
        max-height: 110px;
        overflow-y: auto;
      }

      .mj-sheets-series-check-item {
        display: flex;
        align-items: center;
        gap: 6px;
        font-size: 12px;
        color: var(--mj-text-primary);
        cursor: pointer;
      }

      .mj-sheets-chart-editor-toggles {
        display: flex;
        gap: 14px;
        flex-wrap: wrap;
        padding-top: 4px;
      }

      .mj-sheets-freshness {
        position: relative;
        display: flex;
        align-items: center;
        gap: 7px;
        height: 28px;
        flex: 0 0 28px;
        padding: 0 10px;
        border-left: 3px solid var(--mj-status-success);
        background: color-mix(in srgb, var(--mj-status-success) 8%, var(--mj-bg-surface));
        font-size: 11.5px;
        white-space: nowrap;
        color: var(--mj-status-success-text);
      }

      .mj-sheets-freshness .fa-circle { font-size: 8px; vertical-align: 1px; }
      .mj-sheets-freshness strong::after { content: ' ·'; }
      .mj-sheets-region-meta::before { content: '· '; }

      .mj-sheets-freshness.frozen {
        border-left-color: var(--mj-status-info);
        background: color-mix(in srgb, var(--mj-status-info) 9%, var(--mj-bg-surface));
        color: var(--mj-status-info-text);
      }

      .mj-sheets-drift-banner:not([hidden]) {
        display: flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
        flex: 1 1 auto;
      }

      .mj-sheets-region-meta,
      .mj-sheets-region-title {
        overflow: hidden;
        text-overflow: ellipsis;
      }

      .mj-sheets-region-meta { flex: 1 1 auto; }
      .mj-sheets-region-title { max-width: 32%; }
      .mj-sheets-warning { color: var(--mj-status-warning-text); font-weight: 700; white-space: normal; }
      .mj-sheets-freshness:has(.mj-sheets-warning) {
        flex-wrap: wrap;
        min-height: 28px;
        height: auto;
        flex-basis: auto;
        padding-block: 3px;
      }
      .mj-sheets-freshness:has(.mj-sheets-warning) .mj-sheets-drift-banner { flex-wrap: wrap; min-width: fit-content; }

      .mj-sheets-drift-popover {
        position: absolute;
        z-index: var(--mj-z-drawer);
        top: 100%;
        right: 0;
        max-width: 480px;
        max-height: 250px;
        overflow: auto;
        box-sizing: border-box;
        box-shadow: var(--mj-shadow-lg);
        white-space: normal;
        color: var(--mj-text-primary);
        width: 100%;
        margin-top: 4px;
        padding: 8px 10px;
        border-radius: 6px;
        border: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface);
        display: flex;
        flex-direction: column;
        gap: 6px;
      }

      .mj-sheets-drift-popover-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        font-size: 12px;
      }

      .mj-sheets-drift-error {
        color: var(--mj-status-error-text);
        font-weight: 600;
      }

      .mj-sheets-drift-row {
        display: flex;
        justify-content: space-between;
        gap: 12px;
        font-size: 11.5px;
        color: var(--mj-text-secondary);
      }

      .mj-sheets-named-range-select {
        max-width: 150px;
        padding: 4px 6px;
        border-radius: 5px;
        border: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface);
        color: var(--mj-text-primary);
        font-size: 11.5px;
      }

      @container mj-sheets (max-width: 960px) {
        .mj-sheets-title-input,
        .mj-sheets-tab-stats,
        .mj-sheets-formula-suggestion-meta,
        .mj-sheets-apply-btn span,
        .mj-sheets-freeze-anchor button span,
        .mj-sheets-freeze-anchor .fa-caret-down,
        .mj-sheets-redlines-toggle span:not(.mj-sheets-redlines-dot),
        .mj-sheets-freshness .mj-sheets-mini-btn span {
          display: none;
        }

        .mj-sheets-toolbar,
        .mj-sheets-formula-bar,
        .mj-sheets-freshness,
        .mj-sheets-tab-bar { gap: 4px; padding-inline: 6px; }
        .mj-sheets-tool-btn { padding: 5px 6px; }
        .mj-sheets-range-input { width: 60px; }
        .mj-sheets-named-range-select { width: 68px; }
        .mj-sheets-stable-formula-badge { padding-inline: 4px; font-size: 10px; }
        .mj-sheets-tab-pill { font-size: 11px; padding: 4px 6px; }
        .mj-sheets-cell-content { padding: 2px 5px; }
        .mj-sheets-grid-table { font-size: 11px; }
        .mj-sheets-freshness { font-size: 11px; }
        .mj-sheets-freshness .mj-sheets-mini-btn { padding: 3px 5px; }
        .mj-sheets-freshness.frozen .mj-sheets-region-title { max-width: 18%; }
        .mj-sheets-comments-drawer {
          position: absolute;
          inset: 0 0 0 auto;
          min-width: 0;
          max-width: 92%;
          z-index: var(--mj-z-drawer);
          box-shadow: var(--mj-shadow-lg);
        }
      }

      @container mj-sheets (max-width: 550px) {
        .mj-sheets-region-meta,
        .mj-sheets-stable-formula-badge,
        .mj-sheets-formula-suggestion-hint { display: none; }
        .mj-sheets-freshness .mj-sheets-mini-btn:first-of-type { margin-left: auto; }
      }

      .mj-sheets-validation-select {
        width: 100%;
        border: none;
        background: transparent;
        color: var(--mj-text-primary);
        font-size: 12px;
        outline: none;
      }

      .mj-sheets-fill-handle {
        position: absolute;
        right: -3px;
        bottom: -3px;
        width: 7px;
        height: 7px;
        background: var(--mj-brand-primary);
        border: 1px solid var(--mj-bg-surface);
        cursor: crosshair;
        z-index: 5;
      }

      .mj-sheets-cell.merged {
        background: color-mix(in srgb, var(--mj-brand-primary) 4%, var(--mj-bg-surface));
      }

      .mj-sheets-suggestions-section {
        display: flex;
        flex-direction: column;
        gap: 6px;
      }

      .mj-sheets-suggestions-section.has-threads-above {
        padding-top: 8px;
        border-top: 1px solid var(--mj-border-subtle);
      }

      .mj-sheets-suggestions-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        font-size: 12px;
      }

      .mj-sheets-suggestion-card {
        display: flex;
        flex-direction: column;
        gap: 5px;
        padding: 8px 10px;
        font-size: 12px;
      }

      .mj-sheets-suggestion-meta {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        font-size: 11px;
        color: var(--mj-text-secondary);
      }

      .mj-sheets-suggestion-author {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        font-weight: 600;
        color: var(--mj-text-primary);
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .mj-sheets-suggestion-sparkle {
        color: var(--mj-status-success);
      }

      .mj-sheets-suggestion-status-pill {
        padding: 1px 7px;
        border-radius: var(--mj-radius-full, 9999px);
        font-size: 10px;
        font-weight: 600;
        background: var(--mj-bg-surface-sunken);
        color: var(--mj-text-secondary);
      }

      .mj-sheets-suggestion-status-pill[data-status='pending'] {
        background: color-mix(in srgb, var(--mj-status-success) 15%, var(--mj-bg-surface));
        color: var(--mj-status-success);
      }

      .mj-sheets-suggestion-diff {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 6px;
        padding: 6px 8px;
        border-radius: 8px;
        background: var(--mj-bg-surface-sunken);
        border: 1px solid var(--mj-border-subtle);
        font-family: var(--mj-font-family-mono, monospace);
        font-size: 11.5px;
      }

      .mj-sheets-diff-arrow {
        font-size: 10px;
        color: var(--mj-text-muted);
      }

      .mj-sheets-diff-del {
        color: var(--mj-text-primary);
        text-decoration: line-through;
        text-decoration-color: currentColor;
        text-decoration-thickness: 1.25px;
      }

      .mj-sheets-diff-add {
        color: var(--mj-status-success);
        font-weight: 600;
        text-decoration: none;
      }

      .mj-sheets-suggestion-rationale {
        margin: 0;
        font-size: 11.5px;
        color: var(--mj-text-secondary);
        line-height: 1.4;
      }

      .mj-sheets-suggestion-actions {
        display: flex;
        gap: 6px;
      }

      .mj-sheets-btn-accept {
        background: var(--mj-status-success);
        border-color: var(--mj-status-success);
        color: var(--mj-status-on-success);
        font-weight: 600;
      }

      .mj-sheets-btn-accept:hover {
        background: var(--mj-status-success-hover, var(--mj-status-success));
        border-color: var(--mj-status-success-hover, var(--mj-status-success));
      }

      .mj-sheets-btn-reject {
        background: var(--mj-bg-surface);
        border-color: var(--mj-border-default);
        color: var(--mj-text-secondary);
      }

      .mj-sheets-btn-reject:hover {
        border-color: var(--mj-status-error);
        color: var(--mj-status-error);
      }

      .mj-sheets-thread-reply-box {
        padding-top: 6px;
        border-top: 1px solid var(--mj-border-subtle);
      }

      .mj-sheets-resolved-row {
        display: inline-flex;
        align-items: center;
        gap: 6px;
      }

      .mj-sheets-resolved-label {
        font-size: 10px;
        font-weight: 600;
        padding: 1px 6px;
        border-radius: var(--mj-radius-full, 9999px);
        background: var(--mj-bg-surface-sunken);
        color: var(--mj-text-muted);
      }

      .mj-sheets-rule-list {
        display: flex;
        flex-direction: column;
        gap: 6px;
        margin-top: 6px;
        max-height: 150px;
        overflow-y: auto;
      }

      .mj-sheets-rule-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 5px 8px;
        border-radius: 5px;
        border: 1px solid var(--mj-border-subtle);
        background: var(--mj-bg-surface);
        font-size: 12px;
      }
    `,
  ],
})
@RegisterClass(BaseArtifactViewerPluginComponent, 'SpreadsheetArtifactViewerPlugin')
export class SpreadsheetArtifactViewerComponent
  extends BaseArtifactViewerPluginComponent
  implements OnInit, AfterViewInit, OnDestroy
{
  public readonly IsAiAssistantEnabled = ARTIFACT_AI_ASSISTANT_ENABLED;
  private _collaborationWsUrl: string | null = null;
  private hasInitialized = false;
  private readonly inheritedAncestors = inject(MJ_EMBEDDED_ARTIFACT_ANCESTORS, { optional: true });
  private pendingTimers = new Set<ReturnType<typeof setTimeout>>();
  private saveVersionTimeoutHandle: ReturnType<typeof setTimeout> | null = null;

  /**
   * Optional WebSocket URL (or base URL) override for `/collaboration/yjs` real-time Yjs room sync (§ 3.2).
   * When omitted, `DocumentCollaborationService` mints a single-use ticket via `GraphQLDataProvider`.
   */
  @Input()
  public get CollaborationWsUrl(): string | null {
    return this._collaborationWsUrl;
  }
  public set CollaborationWsUrl(value: string | null) {
    if (this._collaborationWsUrl === value) {
      return;
    }
    this._collaborationWsUrl = value;
    if (this.hasInitialized) {
      void this.initializeWorkbookSession();
    }
  }

  @Input() public AncestorArtifactIDs?: ReadonlySet<string> | null;

  constructor() {
    super();
    let backingArtifactVersion = this.artifactVersion;
    Object.defineProperty(this, 'artifactVersion', {
      configurable: true,
      enumerable: true,
      get: (): MJArtifactVersionEntity => backingArtifactVersion,
      set: (value: MJArtifactVersionEntity): void => {
        const changed = backingArtifactVersion !== value;
        backingArtifactVersion = value;
        if (changed && this.hasInitialized) {
          void this.initializeWorkbookSession();
        }
      },
    });
    let backingReadonly = this.readonly;
    Object.defineProperty(this, 'readonly', {
      configurable: true,
      enumerable: true,
      get: (): boolean => backingReadonly,
      set: (value: boolean): void => {
        const changed = backingReadonly !== value;
        backingReadonly = value;
        if (changed && (this.hasInitialized || this.CollaborationSession !== null)) {
          this.syncReadonlyInputState();
        }
      },
    });
  }
  @Output() public OpenEntityRecord = new EventEmitter<{
    entityName: string;
    compositeKey: CompositeKey;
  }>();

  public ContextMenuOpen = false;
  public ContextMenuX = 0;
  public ContextMenuY = 0;
  public ContextMenuItems: ContextMenuItem<SheetsContextMenuCommand>[] = [];
  public ContextMenuAriaLabel = 'Spreadsheet context menu';
  public ContextMenuRestoreFocusEl: HTMLElement | null = null;
  public SheetsClipboardBuffer: SheetsClipboardSnapshot | null = null;
  public RenamingSheetID: string | null = null;
  public RenameSheetDraftName = '';

  private readonly touchContextMenuMonitor = new TouchContextMenuMonitor({
    OnLongPress: (trigger) => {
      if (this.ngZone) {
        this.ngZone.run(() => {
          this.handleTouchContextMenuTrigger(trigger);
          this.cdr.detectChanges();
        });
      } else {
        this.handleTouchContextMenuTrigger(trigger);
      }
    },
  });

  private readonly cdr = inject(ChangeDetectorRef);
  private readonly ngZone = inject(NgZone, { optional: true });
  private readonly renderer = inject(Renderer2, { optional: true });
  private readonly hostElementRef = inject(ElementRef<HTMLElement>, { optional: true });
  private readonly collaborationService = inject(DocumentCollaborationService);
  private readonly artifactFileService = inject(ArtifactFileService, { optional: true });
  private readonly notificationService = inject(MJNotificationService, { optional: true });

  @ViewChildren('sheetsDialog') private dialogs!: QueryList<ElementRef<HTMLElement>>;
  private dialogSubscription?: Subscription;
  private readonly dialogOpeners = new Map<HTMLElement, HTMLElement | null>();
  @ViewChild('sheetsShell') private sheetsShell?: ElementRef<HTMLElement>;
  @ViewChild('chartsToggle') private chartsToggle?: ElementRef<HTMLButtonElement>;
  @ViewChild('chartsClose') private chartsClose?: ElementRef<HTMLButtonElement>;
  private shellObserver?: ResizeObserver;
  public IsNarrowHost = false;
  private overlayOpen = false;
  private panelOpen?: boolean;
  private panelWidth?: number;
  private freshnessIndex = 0;
  private readonly plots = new WeakMap<SpreadsheetChartSpec, RangePlot>();
  private readonly barOrientations = new WeakMap<SpreadsheetChartSpec, BarOrientation>();
  @ViewChild('fileInput') private fileInputRef?: ElementRef<HTMLInputElement>;
  @ViewChild('moreToolsAnchor') private moreToolsAnchorRef?: ElementRef<HTMLElement>;
  @ViewChild('moreToolsPanel') private moreToolsPanelRef?: ElementRef<HTMLElement>;
  @ViewChild('sheetsGridContainer') private sheetsGridContainerRef?: ElementRef<HTMLElement>;
  @ViewChild('formulaBarInput') private formulaBarInputRef?: ElementRef<HTMLInputElement>;
  @ViewChild('inlineCellInput') private inlineCellInputRef?: ElementRef<HTMLInputElement>;
  @ViewChild('sheetNewCommentComposer') private sheetNewCommentComposer?: CommentComposerComponent;

  public readonly MaxPinnedToolbarActions = 4;
  public ShowCommandPalette = false;
  public ShowMoreToolsMenu = false;
  private _localToolbarPins: SheetsToolbarItemKey[] | null = null;
  private _serverToolbarPinsRaw: string | null = null;
  private _unlistenMoreMenuDocs: Array<() => void> = [];
  private _unlistenResizeDocs: Array<() => void> = [];

  private workbook = SpreadsheetEngine.Instance.CreateEmptyWorkbook('Workbook');

  public get Workbook(): WorkbookSpec {
    return this.workbook;
  }

  /** Local loads, imports, source edits and collaboration all replace the workbook here. */
  public set Workbook(value: WorkbookSpec) {
    this.ClearFrozenDriftComparisons();
    this.workbook = value;
  }

  public WorkspaceMode: SpreadsheetWorkspaceMode = 'grid';
  public FallbackXlsxBytes: ArrayBuffer | null = null;

  public ActiveRowIndex = 1;
  public ActiveColumnIndex = 1;
  public SelectedRange = 'A1';
  public SelectedRanges: string[] = ['A1'];
  public IsDraggingSelection = false;
  public DragAnchorAddress: string | null = null;
  private isCtrlMultiSelectDrag = false;
  private lastMouseDownTimestamp = 0;
  private lastMouseDownCell = '';

  public SyntheticAgentPresence: CollaboratorPresence | null = null;
  private syntheticAgentTimer: ReturnType<typeof setTimeout> | null = null;
  public FormulaBarInput = '';
  public ShowFormulaAutocomplete = false;
  public FormulaAutocompleteSuggestions: readonly SpreadsheetFormulaSuggestion[] = [];
  public FormulaAutocompleteSelectedIndex = 0;
  public ShowFreezePanesMenu = false;
  public InlineEditingAddress: string | null = null;
  public InlineEditValue = '';
  public IsFormulaBarFocused = false;
  public FormulaPointedRange: FormulaPointedRangeHighlight | null = null;
  public FormulaEditOriginSheetID: string | null = null;
  public FormulaEditOriginAddress: string | null = null;

  private formulaEditOriginRowIndex: number | null = null;
  private formulaEditOriginColIndex: number | null = null;
  private activeFormulaEditorSource: 'inline' | 'formula-bar' | null = null;
  private activeFormulaPickedSpan: FormulaTextSpan | null = null;
  private isDraggingFormulaReference = false;
  private formulaDragAnchorCoords: FormulaCellCoords | null = null;
  private lastFormulaHoverCoords: FormulaCellCoords | null = null;
  private suppressNextFormulaBarBlur = false;
  private suppressNextInlineBlur = false;
  private suppressNextCellClickForFormulaPointing = false;
  private isSwitchingSheetForFormulaPointing = false;

  public SourceJsonText = '';
  public InitialSerializedWorkbook = '';
  public IsEvaluatingAiFormulas = false;
  public DiffResult: DocumentDiffResult = {
    AddedLines: 0,
    RemovedLines: 0,
    UnchangedLines: 0,
    Lines: [],
  };

  public CollaborationSession: DocumentCollaborationSession | null = null;
  public ConnectionStatus: CollaborationConnectionStatus = 'local';
  public Collaborators: CollaboratorPresence[] = [];
  public Permissions: VerifiedArtifactPermissions | null = null;
  public AccessRevoked = false;
  public PermissionVerifyError = false;
  public PendingResetConflictDraft: CollaborationResetConflictDraft | null = null;

  public ShowCommentsDrawer = false;
  public ShowInlineSuggestions = true;
  public CommentStatusFilter: 'all' | 'open' | 'resolved' = 'all';
  public WorkingAgentByConversation: Record<string, string> = {};
  public FocusedConversationID: string | null = null;
  public FocusedSuggestionID: string | null = null;
  public NewCommentText = '';
  public IsNewCommentComposerFocused = false;
  public AnchoredThreads: DocumentAnchoredThread[] = [];
  public ThreadReplyDrafts: Record<string, string> = {};
  public CellSuggestions: SpreadsheetCellSuggestionSpec[] = [];
  private readonly agentCompletionUnsubscribers = new Map<string, () => void>();
  public ShowProposeSuggestionModal = false;
  public PendingSuggestionRange = '';
  public PendingSuggestionValue = '';
  public PendingSuggestionRationale = '';
  private completedDriftComparisons: SpreadsheetLiveTableDriftSummary[] = [];

  public ShowValidationDrawer = false;
  public NewValidationRange = '';
  public NewValidationRuleType: 'list' | 'numberRange' | 'notEmpty' = 'list';
  public NewValidationAllowedCsv = '';
  public NewValidationMin: number | null = 0;
  public NewValidationMax: number | null = 100;
  public NewValidationErrorMessage = '';

  public ShowConditionalFormatDrawer = false;
  public NewCondFormatRange = '';
  public NewCondFormatOperator: 'gt' | 'lt' | 'eq' | 'between' | 'contains' = 'gt';
  public NewCondFormatValue1 = '0';
  public NewCondFormatValue2: number | null = 100;
  public NewCondFormatTone: 'success' | 'warning' | 'danger' | 'info' = 'success';

  public ShowNamedRangeModal = false;
  public NewNamedRangeName = '';
  public NewNamedRangeRef = '';
  public ActiveNamedRangeSelection = '';

  public IsDraggingFillHandle = false;
  public FillHandleTargetRange: string | null = null;
  private persistedThreadConversations = new Map<string, MJConversationEntity>();

  public PendingFreezeTable: SpreadsheetLiveTableSpec | null = null;
  public FreezeConfirmedChecked = false;
  public PendingFreezeSheetEmbed: SpreadsheetEmbeddedArtifactSpec | null = null;
  public PendingFreezeSheetEmbedIsNew = false;
  private pendingFreezeSheetEmbedSheetId: string | null = null;
  public FreezeSheetEmbedAcknowledged = false;
  private cachedEffectiveAncestorIdsKey = '';
  private cachedEffectiveAncestorIds: ReadonlySet<string> = new Set<string>();

  public ShowAddLiveTableModal = false;
  public EditingLiveTableID: string | null = null;
  private editingCalculatedColumns: SpreadsheetCalculatedColumnSpec[] = [];
  public NewLiveTableTitle = 'Active AI Agents';
  public NewLiveTableViewID = '';
  public NewLiveTableViewName = '';
  public AvailableSavedViewsForLiveTable: Array<{ ID: string; Name: string; Entity: string }> = [];
  public ShowUniversalEmbedPicker = false;
  private sheetEmbedSpecCache = new Map<string, { key: string; spec: EmbedContractSpec }>();
  public NewLiveTableSourceType: 'EntityView' | 'SavedQuery' = 'EntityView';
  public NewLiveTableEntityName = 'AI Agents';
  public NewLiveTableExtraFilter = '';
  public NewLiveTableQueryName = 'Renewals by Month';
  public NewLiveTableAnchorCell = 'A1';
  public NewLiveTableCalcHeader = '';
  public NewLiveTableCalcFormula = '';
  public PendingDimensionPrompt: {
    Kind: 'row-height' | 'col-width';
    StartIndex: number;
    EndIndex: number;
    Title: string;
    Label: string;
    Min: number;
    Max: number;
    Value: number;
  } | null = null;

  public IsRefreshingData = false;
  public IsSavingVersion = false;
  public LastSavedVersionNumber: number | null = null;
  public StatusBannerMessage = '';
  private lastSavedComparableJson = '';
  private cachedUnsavedChanges: boolean | null = null;
  private unsavedCacheClearScheduled = false;
  private delegatedMouseOverCleanup: (() => void) | null = null;
  private touchPointerCleanup: (() => void) | null = null;
  private artifactOwnerUserId: string | null = null;
  private localObjectsPaneHeightPx: number | null = null;

  public EmbeddedArtifactVersions: Record<string, MJArtifactVersionEntity> = {};
  public EmbeddedArtifactErrors: Record<string, string> = {};
  public EditingEmbeddedArtifactIDs = new Set<string>();
  public LastXlsxExportWarnings: string[] = [];
  private readonly liveEmbedExportResults = new Map<
    string,
    { UserID: string; Provider: IMetadataProvider | null; Result: DocumentBlockExecutionResult }
  >();
  private lastTableResults: Record<string, DocumentBlockExecutionResult> = {};

  private readonly subs: Subscription[] = [];
  private permissionsUnsubscribe: (() => void) | null = null;
  private liveSyncUnavailable = false;

  public get HasUnsavedChanges(): boolean {
    if (this.IsHistoricalVersion) {
      return false;
    }
    if (!this.lastSavedComparableJson) {
      return false;
    }
    if (this.hasDirtyPendingInputs()) {
      return true;
    }
    if (this.cachedUnsavedChanges !== null) {
      return this.cachedUnsavedChanges;
    }
    const dirty = this.getComparableWorkbookJson(this.Workbook) !== this.lastSavedComparableJson;
    this.cachedUnsavedChanges = dirty;
    if (!this.unsavedCacheClearScheduled) {
      this.unsavedCacheClearScheduled = true;
      queueMicrotask(() => {
        this.cachedUnsavedChanges = null;
        this.unsavedCacheClearScheduled = false;
      });
    }
    return dirty;
  }

  private getExpectedFormulaBarValueForActiveCell(): string {
    const cell = this.ActiveCellSpec;
    if (!cell) return '';
    if (cell.Formula) return cell.Formula;
    if (cell.RawValue !== null && cell.RawValue !== undefined) return String(cell.RawValue);
    return '';
  }

  private hasDirtyPendingInputs(): boolean {
    if (!this.CanEdit) return false;
    if (this.InlineEditingAddress) {
      return true;
    }
    if (this.RenamingSheetID) {
      return true;
    }
    if (
      this.WorkspaceMode === 'grid' &&
      (this.FormulaEditOriginSheetID !== null && this.FormulaEditOriginSheetID !== this.ActiveSheet.SheetID)
    ) {
      return true;
    }
    if (this.WorkspaceMode === 'grid' && this.FormulaBarInput !== this.getExpectedFormulaBarValueForActiveCell()) {
      return true;
    }
    if (
      this.WorkspaceMode === 'source' &&
      this.SourceJsonText !== SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook)
    ) {
      return true;
    }
    return false;
  }

  /**
   * Flushes any uncommitted formula bar edit, inline cell edit, worksheet rename, or dirty Source JSON
   * before saving, switching modes/worksheets/cells, or performing undo/redo (`P0-20`).
   * Returns `false` if dirty Source JSON fails validation and blocks transition.
   */
  public FlushPendingEdits(): boolean {
    if (!this.CanEdit) return true;
    if (this.InlineEditingAddress) {
      this.commitInlineCellEditInternal({ rowDelta: 0, colDelta: 0, focusGrid: false });
    }
    if (this.RenamingSheetID) {
      this.CommitRenameWorksheetTab();
    }
    const hasCrossSheetFormulaDraft =
      this.WorkspaceMode === 'grid' &&
      this.FormulaEditOriginSheetID !== null &&
      this.FormulaEditOriginSheetID !== this.ActiveSheet.SheetID;
    if (
      hasCrossSheetFormulaDraft ||
      (this.WorkspaceMode === 'grid' &&
        this.FormulaBarInput !== this.getExpectedFormulaBarValueForActiveCell())
    ) {
      this.commitFormulaBarInternal({ blurAndFocusGrid: false, rowDelta: 0, colDelta: 0 });
    }
    if (
      this.WorkspaceMode === 'source' &&
      this.SourceJsonText !== SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook)
    ) {
      return this.applySourceJsonInternal(false);
    }
    return true;
  }

  public get EffectiveAncestorArtifactIDs(): ReadonlySet<string> {
    const combined = new Set<string>();
    if (this.inheritedAncestors) {
      for (const id of this.inheritedAncestors) {
        if (id) combined.add(id.toLowerCase());
      }
    }
    if (this.AncestorArtifactIDs) {
      for (const id of this.AncestorArtifactIDs) {
        if (id) combined.add(id.toLowerCase());
      }
    }
    const selfId = this.artifactVersion?.ArtifactID || this.Workbook?.WorkbookID;
    if (selfId) {
      combined.add(selfId.toLowerCase());
    }
    const key = Array.from(combined).sort().join('|');
    if (key !== this.cachedEffectiveAncestorIdsKey) {
      this.cachedEffectiveAncestorIdsKey = key;
      this.cachedEffectiveAncestorIds = combined;
    }
    return this.cachedEffectiveAncestorIds;
  }

  public get IsArtifactOwner(): boolean {
    const userId = this.resolveCurrentUser()?.ID ?? null;
    if (!userId) return false;
    if (this.Permissions?.Source === 'Owner') return true;
    const ownerId = this.resolveArtifactOwnerUserId(userId);
    return Boolean(ownerId && UUIDsEqual(userId, ownerId));
  }

  public get CanManageDocumentLocks(): boolean {
    if (!this.CanEdit) return false;
    const extended = this.Permissions as
      | (VerifiedArtifactPermissions & { CanManageDocumentLocks?: boolean })
      | null;
    if (extended && typeof extended.CanManageDocumentLocks === 'boolean') {
      return extended.CanManageDocumentLocks;
    }
    if (this.Permissions && this.Permissions.Source !== 'Owner') {
      return false;
    }
    if (this.artifactVersion?.ArtifactID) {
      return this.IsArtifactOwner;
    }
    return true;
  }

  private getScopedUserInfoEngine(): UserInfoEngine | null {
    const provider = this.getSafeProvider();
    try {
      return provider
        ? (UserInfoEngine.GetProviderInstance<UserInfoEngine>(provider, UserInfoEngine) as UserInfoEngine)
        : UserInfoEngine.Instance;
    } catch {
      return UserInfoEngine.Instance;
    }
  }

  private getScopedArtifactMetadataEngine(): ArtifactMetadataEngine | null {
    const provider = this.getSafeProvider();
    try {
      return provider
        ? (ArtifactMetadataEngine.GetProviderInstance<ArtifactMetadataEngine>(
            provider,
            ArtifactMetadataEngine,
          ) as ArtifactMetadataEngine)
        : ArtifactMetadataEngine.Instance;
    } catch {
      return ArtifactMetadataEngine.Instance;
    }
  }

  private getScopedArtifactPermissionEngine(): ArtifactPermissionEngine {
    return ArtifactPermissionEngine.Instance;
  }

  private scheduleManagedTimeout(fn: () => void, delayMs: number): ReturnType<typeof setTimeout> {
    const handle = setTimeout(() => {
      this.pendingTimers.delete(handle);
      if (this.isComponentDestroyed) return;
      fn();
    }, delayMs);
    this.pendingTimers.add(handle);
    return handle;
  }

  private getComparableWorkbookJson(wb: WorkbookSpec): string {
    const normalized: WorkbookSpec = {
      ...wb,
      UpdatedAt: '',
    };
    return JSON.stringify(normalized);
  }

  private parseWorkbookPreservingMergeRanges(rawJson: string, configJson?: string | null): WorkbookSpec {
    const parsed = SpreadsheetEngine.Instance.ParseWorkbook(rawJson, configJson);
    if (!rawJson || !rawJson.trim().startsWith('{')) {
      return parsed;
    }
    const rawWb = SafeJSONParse<{ Worksheets?: Array<{ SheetID?: string; MergeRanges?: string[] }> }>(rawJson);
    if (rawWb && Array.isArray(rawWb.Worksheets)) {
      for (const ws of parsed.Worksheets) {
        if (!ws.MergeRanges || ws.MergeRanges.length === 0) {
          const rawWs = rawWb.Worksheets.find((r) => r.SheetID === ws.SheetID);
          if (rawWs && Array.isArray(rawWs.MergeRanges)) {
            const validRanges = rawWs.MergeRanges.filter((m) => typeof m === 'string');
            if (validRanges.length > 0) {
              ws.MergeRanges = validRanges;
            }
          }
        }
      }
    }
    return parsed;
  }

  public get ActiveSheet(): WorksheetSpec {
    return (
      SpreadsheetEngine.Instance.GetWorksheet(this.Workbook, this.Workbook.ActiveSheetID) ??
      this.Workbook.Worksheets[0]
    );
  }

  public get ActiveSheetID(): string {
    return this.Workbook?.ActiveSheetID ?? '';
  }

  public set ActiveSheetID(sheetId: string) {
    if (this.Workbook && sheetId && this.Workbook.Worksheets.some((w) => w.SheetID === sheetId)) {
      if (this.Workbook.ActiveSheetID !== sheetId) this.ClearFrozenDriftComparisons();
      this.Workbook.ActiveSheetID = sheetId;
      this.syncFormulaBarFromActiveCell();
      this.cdr.markForCheck();
    }
  }

  public get VisibleColumns(): SpreadsheetColumnSpec[] {
    return (this.ActiveSheet?.Columns ?? []).filter((c) => !c.Hidden);
  }

  public get VisibleRows(): SpreadsheetRowSpec[] {
    return (this.ActiveSheet?.Rows ?? []).filter((r) => !r.Hidden);
  }

  public get ActiveColumnLetter(): string {
    return ColumnIndexToLetter(this.ActiveColumnIndex);
  }

  public get ActiveCellAddress(): string {
    return FormatCellAddress(this.ActiveRowIndex, this.ActiveColumnIndex);
  }

  public get HasStableReference(): boolean {
    return SpreadsheetEngine.Instance.HasResolvedStableReference(this.ActiveSheet, this.ActiveCellSpec, this.Workbook);
  }

  public get ActiveCellSpec(): SpreadsheetCellSpec | undefined {
    return this.ActiveSheet?.Cells?.[this.ActiveCellAddress];
  }

  public get IsActiveCellBold(): boolean {
    return Boolean(this.ActiveCellSpec?.Style?.Bold);
  }

  public get ActiveCellFormatType(): SpreadsheetCellFormatType {
    return (
      this.ActiveCellSpec?.Style?.FormatType ??
      SpreadsheetEngine.Instance.InferFormatTypeFromPattern(
        this.ActiveCellSpec?.Style?.NumberFormatPattern,
      )
    );
  }

  private get hasPermissionToEdit(): boolean {
    if (this.IsHistoricalVersion || this.readonly || this.FallbackXlsxBytes !== null) {
      return false;
    }
    if (this.ConnectionStatus === 'revoked') {
      return false;
    }
    if (this.artifactVersion?.ArtifactID) {
      if (this.Permissions?.CanEdit !== true) {
        return false;
      }
      if (
        this.CollaborationSession &&
        !this.CollaborationSession.CanEdit &&
        this.ConnectionStatus === 'readonly'
      ) {
        return false;
      }
      return true;
    }
    if (this.ConnectionStatus === 'readonly') {
      return false;
    }
    return true;
  }

  public get IsWaitingForInitialCollabSync(): boolean {
    return Boolean(
      this.CollaborationSession &&
      this.CollaborationSession.Transport === 'websocket' &&
      !this.CollaborationSession.HasCompletedInitialSync,
    );
  }

  public get LiveSyncUnavailable(): boolean {
    return this.liveSyncUnavailable || Boolean(this.CollaborationSession?.LiveSyncUnavailable);
  }

  public get CanEdit(): boolean {
    return !this.LiveSyncUnavailable && this.hasPermissionToEdit;
  }

  public get CanComment(): boolean {
    if (this.ConnectionStatus === 'revoked') {
      return false;
    }
    if (this.artifactVersion?.ArtifactID) {
      return Boolean(this.Permissions && (this.Permissions.CanRead || this.Permissions.CanEdit));
    }
    return !this.readonly;
  }

  public get OpenThreadCount(): number {
    return this.AnchoredThreads.filter((t) => t.Status === 'Open').length;
  }

  public get ResolvedThreadCount(): number {
    return this.AnchoredThreads.filter((t) => t.Status === 'Resolved').length;
  }

  public get FilteredAnchoredThreads(): DocumentAnchoredThread[] {
    if (this.CommentStatusFilter === 'open') {
      return this.AnchoredThreads.filter((t) => t.Status !== 'Resolved');
    }
    if (this.CommentStatusFilter === 'resolved') {
      return this.AnchoredThreads.filter((t) => t.Status === 'Resolved');
    }
    return this.AnchoredThreads;
  }

  public get ActiveCellPendingSuggestion(): SpreadsheetCellSuggestionSpec | null {
    const matches = this.GetCellPendingSuggestions(this.ActiveRowIndex, this.ActiveColumnIndex);
    return matches.length > 0 ? matches[0] : null;
  }

  public get PopulatedCellCount(): number {
    return Object.keys(this.ActiveSheet?.Cells ?? {}).length;
  }

  public get FormulaCellCount(): number {
    return Object.values(this.ActiveSheet?.Cells ?? {}).filter((c) => Boolean(c.Formula)).length;
  }

  public get HasDisplayContent(): boolean {
    return true;
  }

  public override get hasDisplayContent(): boolean {
    return true;
  }

  public override get SupportsInlineEdit(): boolean {
    return true;
  }

  public override get SupportsVersionDiff(): boolean {
    return true;
  }

  public override GetVersionDiffComponentType(): Type<IArtifactVersionDiffViewer> {
    return SpreadsheetVersionDiffComponent;
  }

  public override GetCurrentStateSnapshot(): DataSnapshot | null {
    const serialized = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
    return CreateJsonSnapshot(serialized, this.Workbook.Title || this.getDisplayTitle());
  }

  public override GetExportOptions(): ArtifactExportOption[] {
    return [
      { Key: 'xlsx', Label: 'Excel (.xlsx)', Icon: 'fa-solid fa-file-excel', Description: 'Every sheet, with formulas and number formats' },
      { Key: 'csv', Label: 'CSV (.csv)', Icon: 'fa-solid fa-file-csv', Description: 'The sheet you are on' },
    ];
  }

  public override async RunExport(key: string): Promise<void> {
    if (key === 'xlsx') {
      this.ExportWorkbookAsXlsx();
      return;
    }
    if (key === 'csv') {
      this.ExportActiveSheetAsCsv();
      return;
    }
    return super.RunExport(key);
  }

  private sessionInitGeneration = 0;
  private isComponentDestroyed = false;
  private isSyncingLocalSessionUpdate = false;

  private withLocalSessionSync(fn: () => void): void {
    const prev = this.isSyncingLocalSessionUpdate;
    this.isSyncingLocalSessionUpdate = true;
    try {
      fn();
    } finally {
      this.isSyncingLocalSessionUpdate = prev;
    }
  }

  public async ngOnInit(): Promise<void> {
    this.hasInitialized = true;
    this.bindDelegatedCellMouseOver();
    this.bindTouchPointerListenersOutsideZone();
    await this.initializeWorkbookSession();
  }

  /**
   * Delegate cell hover outside Angular's zone so moving the pointer across
   * hundreds of cells does not trigger change-detection ticks unless a drag
   * range selection, fill-handle drag, or formula-reference drag is active.
   */
  private bindDelegatedCellMouseOver(): void {
    const host = this.hostElementRef?.nativeElement;
    if (!host || this.delegatedMouseOverCleanup) {
      return;
    }
    const onCellHoverEvent = (event: MouseEvent): void => {
      const hasActiveDrag =
        (this.IsDraggingSelection && Boolean(this.DragAnchorAddress)) ||
        (this.isDraggingFormulaReference && Boolean(this.formulaDragAnchorCoords)) ||
        this.IsDraggingFillHandle;
      if (!hasActiveDrag) {
        return;
      }
      const target = event.target as HTMLElement | null;
      const cellEl = target?.closest?.('td.mj-sheets-cell[data-address]') as HTMLElement | null;
      const addr = cellEl?.getAttribute('data-address');
      if (!addr) {
        return;
      }
      const parsed = ParseCellAddress(addr);
      if (!parsed) {
        return;
      }
      if (this.ngZone) {
        this.ngZone.run(() => this.OnCellMouseEnter(parsed.row, parsed.col));
      } else {
        this.OnCellMouseEnter(parsed.row, parsed.col);
      }
    };
    const attach = (): void => {
      host.addEventListener('mouseover', onCellHoverEvent);
      host.addEventListener('mouseenter', onCellHoverEvent, true);
    };
    if (this.ngZone) {
      this.ngZone.runOutsideAngular(attach);
    } else {
      attach();
    }
    this.delegatedMouseOverCleanup = () => {
      host.removeEventListener('mouseover', onCellHoverEvent);
      host.removeEventListener('mouseenter', onCellHoverEvent, true);
    };
  }

  private syncReadonlyInputState(): void {
    if (
      !this.readonly &&
      this.ConnectionStatus === 'readonly' &&
      !this.AccessRevoked &&
      !this.PermissionVerifyError &&
      !this.LiveSyncUnavailable
    ) {
      if (!this.artifactVersion?.ArtifactID || this.Permissions?.CanEdit === true) {
        this.ConnectionStatus =
          this.CollaborationSession?.Status && this.CollaborationSession.Status !== 'readonly'
            ? this.CollaborationSession.Status
            : 'local';
      }
    }
    const nextCanEdit =
      !this.readonly &&
      this.FallbackXlsxBytes === null &&
      this.ConnectionStatus !== 'revoked' &&
      !this.LiveSyncUnavailable &&
      (!this.artifactVersion?.ArtifactID || this.Permissions?.CanEdit === true);
    this.CollaborationSession?.SetCanEdit(nextCanEdit);
    if (this.CollaborationSession) {
      this.ConnectionStatus = this.CollaborationSession.Status;
    }
    this.cdr.markForCheck();
  }

  public ngAfterViewInit(): void {
    this.dialogSubscription = this.dialogs.changes.subscribe(() => this.updateDialogFocus());
    if (!this.sheetsShell || typeof ResizeObserver === 'undefined') return;
    this.shellObserver = new ResizeObserver(([entry]) => {
      if (this.isComponentDestroyed || !entry || entry.contentRect.width <= 0) return;
      const narrow = entry.contentRect.width <= 960;
      if (narrow === this.IsNarrowHost) return;
      this.IsNarrowHost = narrow;
      this.overlayOpen = false;
      this.cdr.markForCheck();
    });
    this.shellObserver.observe(this.sheetsShell.nativeElement);
  }

  public ngOnDestroy(): void {
    this.shellObserver?.disconnect();
    this.dialogSubscription?.unsubscribe();
    this.dialogOpeners.clear();
    this.isComponentDestroyed = true;
    this.sessionInitGeneration++;
    if (this.delegatedMouseOverCleanup) {
      this.delegatedMouseOverCleanup();
      this.delegatedMouseOverCleanup = null;
    }
    this.unbindTouchPointerListeners();
    this.teardownSession();
  }

  private clearSaveVersionTimeout(): void {
    if (this.saveVersionTimeoutHandle) {
      clearTimeout(this.saveVersionTimeoutHandle);
      this.saveVersionTimeoutHandle = null;
    }
  }

  private teardownSession(): void {
    this.stopMoreMenuDocumentListeners();
    this.stopResizeDocumentListeners();
    this.touchContextMenuMonitor.Destroy();
    if (this.syntheticAgentTimer) {
      clearTimeout(this.syntheticAgentTimer);
      this.syntheticAgentTimer = null;
    }
    for (const handle of this.pendingTimers) {
      clearTimeout(handle);
    }
    this.pendingTimers.clear();
    for (const unsub of this.agentCompletionUnsubscribers.values()) {
      unsub();
    }
    this.agentCompletionUnsubscribers.clear();
    this.WorkingAgentByConversation = {};
    this.FocusedConversationID = null;
    this.FocusedSuggestionID = null;
    this.clearSaveVersionTimeout();
    this.IsSavingVersion = false;
    this.SyntheticAgentPresence = null;
    this.PendingResetConflictDraft = null;
    for (const s of this.subs) {
      s.unsubscribe();
    }
    this.subs.length = 0;
    if (this.permissionsUnsubscribe) {
      this.permissionsUnsubscribe();
      this.permissionsUnsubscribe = null;
    }
    if (this.CollaborationSession) {
      this.CollaborationSession.Destroy();
      this.CollaborationSession = null;
    }
    this.liveSyncUnavailable = false;
  }

  private notifyError(message: string): void {
    this.StatusBannerMessage = message;
    this.notificationService?.CreateSimpleNotification(message, 'error', 4000);
    this.cdr.markForCheck();
  }

  private getSafeProvider(): IMetadataProvider | null {
    try {
      return this.ProviderToUse ?? null;
    } catch {
      return null;
    }
  }

  // ---------------------------------------------------------------------------
  // Session & Initialization
  // ---------------------------------------------------------------------------

  private async initializeWorkbookSession(): Promise<void> {
    const gen = ++this.sessionInitGeneration;
    this.teardownSession();
    this.FallbackXlsxBytes = null;
    this.Permissions = null;
    this.Collaborators = [];
    this.CellSuggestions = [];
    this.artifactOwnerUserId = null;
    this.localObjectsPaneHeightPx = null;
    this.panelWidth = undefined;
    this.panelOpen = undefined;
    this.overlayOpen = false;
    this.freshnessIndex = 0;
    this.ClearFrozenDriftComparisons();
    this.EditingLiveTableID = null;
    this.PendingDimensionPrompt = null;
    this.AccessRevoked = false;
    this.PermissionVerifyError = false;
    this.ConnectionStatus = 'local';
    this.AnchoredThreads = [];
    this.EmbeddedArtifactVersions = {};
    this.EmbeddedArtifactErrors = {};
    this.EditingEmbeddedArtifactIDs.clear();
    this.liveEmbedExportResults?.clear();
    this.LastXlsxExportWarnings = [];

    const rawContent = this.artifactVersion?.Content ?? '';
    const configJson = ReadArtifactVersionConfigurationSafe(this.artifactVersion);
    const title = this.artifactVersion?.Name || 'Workbook';

    if (
      !rawContent.trim() &&
      this.artifactVersion?.ContentMode === 'File' &&
      this.artifactFileService &&
      this.artifactVersion?.ID
    ) {
      let downloadedBuffer: ArrayBuffer | null = null;
      try {
        const downloadUrl = await this.artifactFileService.GetDownloadUrl(this.artifactVersion.ID, false, this.Provider);
        if (this.isComponentDestroyed || gen !== this.sessionInitGeneration) {
          return;
        }
        downloadedBuffer = await FetchArrayBuffer(downloadUrl);
        if (this.isComponentDestroyed || gen !== this.sessionInitGeneration) {
          return;
        }
        this.Workbook = SpreadsheetEngine.Instance.ImportFromXlsxBytes(
          new Uint8Array(downloadedBuffer),
          configJson,
        );
      } catch (err) {
        if (this.isComponentDestroyed || gen !== this.sessionInitGeneration) {
          return;
        }
        LogError(err);
        this.Workbook = SpreadsheetEngine.Instance.ParseWorkbook('', configJson);
        if (downloadedBuffer) {
          this.FallbackXlsxBytes = downloadedBuffer;
        }
        this.notifyError(
          `Workbook could not be imported for editing (${err instanceof Error ? err.message : String(err)}). Showing read-only preview.`,
        );
      }
    } else {
      this.Workbook = this.parseWorkbookPreservingMergeRanges(rawContent, configJson);
    }
    if (title && (!this.Workbook.Title || this.Workbook.Title === 'Untitled Workbook')) {
      this.Workbook.Title = title;
    }

    SpreadsheetEngine.Instance.EvaluateWorkbook(this.Workbook);
    const serialized = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
    this.InitialSerializedWorkbook = serialized;
    this.SourceJsonText = serialized;
    this.lastSavedComparableJson = this.getComparableWorkbookJson(this.Workbook);
    this.syncFormulaBarFromActiveCell();
    if (this.SyncViewMode !== undefined) {
      this.onViewerViewModeChanged(this.SyncViewMode);
    }
    if (this.NavigationAnchor) {
      this.onNavigationAnchorChanged(this.NavigationAnchor);
    }

    const provider = this.getSafeProvider();
    const currentUser = this.resolveCurrentUser();

    if (!this.isGuestSnapshotMode && this.artifactVersion?.ArtifactID) {
      if (provider && currentUser) {
        try {
          const permissions = await this.collaborationService.ResolvePermissionsFromServer(
            this.artifactVersion.ArtifactID,
            provider,
          );
          if (this.isComponentDestroyed || gen !== this.sessionInitGeneration) {
            return;
          }
          this.Permissions = permissions;
          if (this.Permissions?.Source === 'Owner') {
            this.artifactOwnerUserId = currentUser.ID;
          } else if (this.Permissions?.CanRead) {
            await this.resolveArtifactOwnerFromProvider(
              this.artifactVersion.ArtifactID,
              currentUser,
              provider,
              gen,
            );
            if (this.isComponentDestroyed || gen !== this.sessionInitGeneration) {
              return;
            }
          } else {
            this.artifactOwnerUserId = null;
          }
          if (!this.Permissions) {
            this.AccessRevoked = false;
            this.PermissionVerifyError = false;
            this.ConnectionStatus = 'readonly';
          } else if (this.Permissions.PermissionVerifyError) {
            this.AccessRevoked = false;
            this.PermissionVerifyError = true;
            this.ConnectionStatus = 'readonly';
          } else if (!this.Permissions.CanRead) {
            this.PermissionVerifyError = false;
            this.AccessRevoked = true;
            this.ConnectionStatus = 'revoked';
          } else if (!this.Permissions.CanEdit) {
            this.PermissionVerifyError = false;
            this.AccessRevoked = false;
            this.ConnectionStatus = 'readonly';
          } else {
            this.PermissionVerifyError = false;
            this.AccessRevoked = false;
          }
        } catch (err) {
          if (this.isComponentDestroyed || gen !== this.sessionInitGeneration) {
            return;
          }
          LogError(err);
          this.Permissions = null;
          this.AccessRevoked = false;
          this.PermissionVerifyError = true;
          this.ConnectionStatus = 'readonly';
        }

        if (this.isComponentDestroyed || gen !== this.sessionInitGeneration) {
          return;
        }
        const permEngine = this.getScopedArtifactPermissionEngine();
        if (permEngine) {
          this.permissionsUnsubscribe = permEngine.OnPermissionsChanged(
            async (evt) => {
              if (this.isComponentDestroyed || gen !== this.sessionInitGeneration) {
                return;
              }
              if (UUIDsEqual(evt.ArtifactID, this.artifactVersion.ArtifactID)) {
                await this.refreshPermissionsAndAnchoredThreads(gen);
              }
            },
          );
        }
      } else {
        this.Permissions = null;
        this.ConnectionStatus = 'readonly';
      }
    } else if (this.isGuestSnapshotMode) {
      this.Permissions = null;
      this.AccessRevoked = false;
      this.PermissionVerifyError = false;
      this.ConnectionStatus = 'readonly';
    }

    if (this.isComponentDestroyed || gen !== this.sessionInitGeneration) {
      return;
    }

    if (this.SyncViewMode !== undefined) {
      this.onViewerViewModeChanged(this.SyncViewMode);
    }
    if (this.NavigationAnchor) {
      this.onNavigationAnchorChanged(this.NavigationAnchor);
    }

    if (this.IsHistoricalVersion) {
      // Yjs rooms track the artifact's working copy, even when the viewer is read-only.
      this.ConnectionStatus = this.AccessRevoked ? 'revoked' : 'readonly';
      this.syncSuggestionsFromSession();
    } else {
      this.setupCollaborationSession(serialized, provider, currentUser, gen);
    }

    if (!this.isGuestSnapshotMode) {
      if (this.workbookHasFrozenLiveTablesWithSnapshot(this.Workbook)) {
        await this.verifyFrozenLiveTablesOnServer(this.Workbook);
        if (this.isComponentDestroyed || gen !== this.sessionInitGeneration) {
          return;
        }
      }
      await this.RefreshAllLiveData(false);
      if (this.isComponentDestroyed || gen !== this.sessionInitGeneration) {
        return;
      }
    }
    this.lastSavedComparableJson = this.getComparableWorkbookJson(this.Workbook);
    if (!this.isGuestSnapshotMode) {
      await this.hydrateEmbeddedArtifactVersions();
      if (this.isComponentDestroyed || gen !== this.sessionInitGeneration) {
        return;
      }
      await this.loadPersistedSheetRangeComments();
      if (this.isComponentDestroyed || gen !== this.sessionInitGeneration) {
        return;
      }
    }
    this.cdr.markForCheck();
  }

  private setupCollaborationSession(
    serialized: string,
    provider: IMetadataProvider | null,
    currentUser: UserInfo | undefined,
    gen: number,
  ): void {
    const artifactId = this.artifactVersion?.ArtifactID || this.Workbook.WorkbookID;
    const hasRemoteBackend =
      !this.isGuestSnapshotMode &&
      this.collaborationService.HasCollaborationBackend(
        provider,
        this.CollaborationWsUrl,
      );
    const session = this.collaborationService.CreateSession(
      artifactId,
      serialized,
      {
        id: currentUser?.ID || 'local-user',
        name: currentUser?.Name || 'Collaborator',
        email: currentUser?.Email,
      },
      this.hasPermissionToEdit,
      hasRemoteBackend,
    );
    this.CollaborationSession = session;
    this.liveSyncUnavailable = Boolean(session.LiveSyncUnavailable);
    if (this.ConnectionStatus !== 'revoked' && this.ConnectionStatus !== 'readonly') {
      this.ConnectionStatus = session.Status;
    }
    this.Collaborators = session.GetCollaborators();

    this.subs.push(
      session.OnLiveSyncUnavailable$.subscribe((unavailable: boolean) => {
        if (this.isComponentDestroyed || gen !== this.sessionInitGeneration) return;
        const changed = this.liveSyncUnavailable !== unavailable;
        this.liveSyncUnavailable = unavailable;
        if (changed) {
          this.cdr.detectChanges();
        } else {
          this.cdr.markForCheck();
        }
      }),
      session.CanUndo$.subscribe(() => {
        if (!this.isComponentDestroyed && gen === this.sessionInitGeneration) {
          this.cdr.markForCheck();
        }
      }),
      session.CanRedo$.subscribe(() => {
        if (!this.isComponentDestroyed && gen === this.sessionInitGeneration) {
          this.cdr.markForCheck();
        }
      }),
      session.ContentChanged$.subscribe((nextContent: string) => {
        if (
          this.isComponentDestroyed ||
          gen !== this.sessionInitGeneration ||
          this.isSyncingLocalSessionUpdate
        ) {
          return;
        }
        if (!nextContent || !nextContent.trim().startsWith('{')) return;
        const prevCells: Record<string, SpreadsheetCellSpec> = {
          ...(this.ActiveSheet?.Cells ?? {}),
        };
        const prevSheetId = this.ActiveSheet?.SheetID;
        this.Workbook = this.parseWorkbookPreservingMergeRanges(nextContent);
        SpreadsheetEngine.Instance.EvaluateWorkbook(this.Workbook);
        this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
        this.syncFormulaBarFromActiveCell();
        if (!this.isGuestSnapshotMode) {
          const wb = this.Workbook;
          void this.verifyFrozenLiveTablesOnServer(wb).then(() => {
            if (!this.isComponentDestroyed && this.Workbook === wb && this.workbookHasLiveDataOrMjFunctions(wb)) {
              void this.RefreshAllLiveData(false);
            }
          });
        }

        // Compare changed cells on active sheet to surface synthetic agent selection only when real Yjs agent awareness is not present
        const hasRealAgentAwareness = this.Collaborators.some((c) => c.IsAgent === true);
        if (
          !hasRealAgentAwareness &&
          this.ActiveSheet &&
          (!prevSheetId || prevSheetId === this.ActiveSheet.SheetID)
        ) {
          const changedAddresses: string[] = [];
          const currCells = this.ActiveSheet.Cells ?? {};
          const allAddresses = new Set([...Object.keys(prevCells), ...Object.keys(currCells)]);
          for (const addr of allAddresses) {
            const prev = prevCells[addr];
            const curr = currCells[addr];
            const valChanged =
              prev?.RawValue !== curr?.RawValue ||
              prev?.ComputedValue !== curr?.ComputedValue ||
              prev?.DisplayValue !== curr?.DisplayValue;
            const formulaChanged = (prev?.Formula ?? '') !== (curr?.Formula ?? '');
            if (valChanged || formulaChanged) {
              changedAddresses.push(addr);
            }
          }
          if (changedAddresses.length > 0) {
            let minR = Infinity;
            let maxR = -Infinity;
            let minC = Infinity;
            let maxC = -Infinity;
            for (const addr of changedAddresses) {
              const pos = ParseCellAddress(addr);
              if (pos) {
                minR = Math.min(minR, pos.row);
                maxR = Math.max(maxR, pos.row);
                minC = Math.min(minC, pos.col);
                maxC = Math.max(maxC, pos.col);
              }
            }
            if (minR !== Infinity && minC !== Infinity) {
              const boundingRange =
                minR === maxR && minC === maxC
                  ? FormatCellAddress(minR, minC)
                  : `${FormatCellAddress(minR, minC)}:${FormatCellAddress(maxR, maxC)}`;
              this.RecordSyntheticAgentSelection(this.ActiveSheet.SheetID, boundingRange, 'AI Agent');
            }
          }
        }

        this.cdr.markForCheck();
      }),
      session.StatusChanged$.subscribe((status: CollaborationConnectionStatus) => {
        if (this.isComponentDestroyed || gen !== this.sessionInitGeneration) return;
        this.ConnectionStatus = status;
        if (status === 'error' || status === 'revoked' || status === 'readonly' || status === 'local') {
          if (this.IsSavingVersion) {
            this.clearSaveVersionTimeout();
            this.IsSavingVersion = false;
          }
        }
        this.cdr.detectChanges();
      }),
      session.CollaboratorsChanged$.subscribe((collabs: CollaboratorPresence[]) => {
        if (this.isComponentDestroyed || gen !== this.sessionInitGeneration) return;
        this.Collaborators = collabs;
        this.cdr.detectChanges();
      }),
      session.VersionSaved$.subscribe((saved: { versionId: string; versionNumber: number }) => {
        if (this.isComponentDestroyed || gen !== this.sessionInitGeneration) return;
        this.clearSaveVersionTimeout();
        const isNewSavedVersion = saved.versionNumber > (this.LastSavedVersionNumber ?? 0);
        this.lastSavedComparableJson = this.getComparableWorkbookJson(this.Workbook);
        this.LastSavedVersionNumber = saved.versionNumber;
        this.IsSavingVersion = false;
        this.StatusBannerMessage = `Saved immutable Artifact Version v${saved.versionNumber}`;
        if (isNewSavedVersion) {
          this.ContentCommitted.emit(SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook));
        }
        this.cdr.markForCheck();
      }),
    );

    this.subs.push(
      session.MergeConflict$.subscribe((conflictEvt: CollaborationMergeConflictEvent) => {
        if (this.isComponentDestroyed || gen !== this.sessionInitGeneration) return;
        this.handleCollaborationMergeConflict(conflictEvt);
      }),
      session.RoomResetConflict$.subscribe((draft: CollaborationResetConflictDraft | null) => {
        if (this.isComponentDestroyed || gen !== this.sessionInitGeneration) return;
        this.PendingResetConflictDraft = draft;
        this.cdr.markForCheck();
      }),
      session.SuggestionsChanged$.subscribe(() => {
        if (this.isComponentDestroyed || gen !== this.sessionInitGeneration) return;
        this.syncSuggestionsFromSession();
        this.cdr.markForCheck();
      }),
    );
    this.PendingResetConflictDraft = session.PendingResetConflictDraft ?? null;
    this.syncSuggestionsFromSession();

    if (hasRemoteBackend) {
      void session.Connect(this.CollaborationWsUrl, provider);
    }
  }

  private workbookHasLiveDataOrMjFunctions(wb: WorkbookSpec): boolean {
    for (const ws of wb.Worksheets ?? []) {
      if ((ws.LiveTables?.length ?? 0) > 0) {
        return true;
      }
      for (const cell of Object.values(ws.Cells ?? {})) {
        if (cell?.Formula && SpreadsheetEngine.Instance.ParseMjCustomFunctionFormula(cell.Formula)) {
          return true;
        }
      }
    }
    return false;
  }

  private resolveCurrentUser(): UserInfo | undefined {
    try {
      return this.getSafeProvider()?.CurrentUser ?? undefined;
    } catch {
      return undefined;
    }
  }

  public RetryVerifyPermissions(): void {
    void this.refreshPermissionsAndAnchoredThreads(this.sessionInitGeneration);
  }

  private async refreshPermissionsAndAnchoredThreads(gen = this.sessionInitGeneration): Promise<void> {
    if (this.isGuestSnapshotMode) {
      this.Permissions = null;
      this.AccessRevoked = false;
      this.PermissionVerifyError = false;
      this.ConnectionStatus = 'readonly';
      this.cdr.markForCheck();
      return;
    }
    const provider = this.getSafeProvider();
    const user = this.resolveCurrentUser();
    if (!provider || !user || !this.artifactVersion?.ArtifactID) return;
    try {
      const permissions = await this.collaborationService.ResolvePermissionsFromServer(
        this.artifactVersion.ArtifactID,
        provider,
      );
      if (this.isComponentDestroyed || gen !== this.sessionInitGeneration) {
        return;
      }
      this.Permissions = permissions;
      if (this.Permissions?.Source === 'Owner') {
        this.artifactOwnerUserId = user.ID;
      } else if (this.Permissions?.CanRead) {
        await this.resolveArtifactOwnerFromProvider(
          this.artifactVersion.ArtifactID,
          user,
          provider,
          gen,
        );
        if (this.isComponentDestroyed || gen !== this.sessionInitGeneration) {
          return;
        }
      } else {
        this.artifactOwnerUserId = null;
      }
      if (!this.Permissions) {
        this.AccessRevoked = false;
        this.PermissionVerifyError = false;
        this.ConnectionStatus = 'readonly';
        this.CollaborationSession?.SetCanEdit(false);
      } else if (this.Permissions.PermissionVerifyError) {
        this.AccessRevoked = false;
        this.PermissionVerifyError = true;
        this.ConnectionStatus = 'readonly';
        this.CollaborationSession?.SetCanEdit(false);
      } else if (!this.Permissions.CanRead) {
        this.PermissionVerifyError = false;
        this.AccessRevoked = true;
        this.ConnectionStatus = 'revoked';
        this.CollaborationSession?.SetCanEdit(false);
      } else if (!this.Permissions.CanEdit) {
        this.PermissionVerifyError = false;
        this.AccessRevoked = false;
        this.ConnectionStatus = 'readonly';
        this.CollaborationSession?.SetCanEdit(false);
      } else {
        this.PermissionVerifyError = false;
        this.AccessRevoked = false;
        const effectiveCanEdit =
          !this.readonly && this.FallbackXlsxBytes === null && !this.LiveSyncUnavailable;
        if (this.CollaborationSession) {
          this.CollaborationSession.SetCanEdit(effectiveCanEdit);
          this.ConnectionStatus = this.CollaborationSession.Status;
        } else {
          this.ConnectionStatus = effectiveCanEdit ? 'local' : 'readonly';
        }
      }
      if (!this.isComponentDestroyed) {
        this.cdr.detectChanges();
      }
      await this.loadPersistedSheetRangeComments();
      if (this.isComponentDestroyed || gen !== this.sessionInitGeneration) {
        return;
      }
      this.cdr.markForCheck();
    } catch (err) {
      LogError(err);
      this.AccessRevoked = false;
      this.PermissionVerifyError = true;
      this.ConnectionStatus = 'readonly';
      this.CollaborationSession?.SetCanEdit(false);
      this.cdr.markForCheck();
    }
  }

  // ---------------------------------------------------------------------------
  // Grid Navigation & Cell / Formula Editing
  // ---------------------------------------------------------------------------

  public SelectCell(rowIndex: number, colIndex: number, event?: MouseEvent): void {
    const nextAddr = FormatCellAddress(rowIndex, colIndex);
    if (nextAddr !== this.ActiveCellAddress) {
      this.FlushPendingEdits();
    }
    this.clearFormulaPointingState();

    if (event?.metaKey || event?.ctrlKey) {
      const existingIdx = this.SelectedRanges.indexOf(nextAddr);
      if (existingIdx >= 0 && this.SelectedRanges.length > 1) {
        this.SelectedRanges.splice(existingIdx, 1);
      } else if (existingIdx < 0) {
        this.SelectedRanges.push(nextAddr);
      }
      this.SelectedRange = this.SelectedRanges.join(', ');
      this.ActiveRowIndex = rowIndex;
      this.ActiveColumnIndex = colIndex;
    } else if (event?.shiftKey) {
      const anchorAddr = this.DragAnchorAddress || this.ActiveCellAddress;
      const rangeSeg = anchorAddr === nextAddr ? nextAddr : `${anchorAddr}:${nextAddr}`;
      if (this.SelectedRanges.length > 0) {
        this.SelectedRanges[this.SelectedRanges.length - 1] = rangeSeg;
      } else {
        this.SelectedRanges = [rangeSeg];
      }
      this.SelectedRange = this.SelectedRanges.join(', ');
      this.ActiveRowIndex = rowIndex;
      this.ActiveColumnIndex = colIndex;
    } else {
      this.DragAnchorAddress = nextAddr;
      this.SelectedRanges = [nextAddr];
      this.SelectedRange = nextAddr;
      this.ActiveRowIndex = rowIndex;
      this.ActiveColumnIndex = colIndex;
    }

    this.syncFormulaBarFromActiveCell();
    this.broadcastSelectionPresence();
    this.SelectionChanged.emit({
      domain: 'spreadsheet',
      sheet: this.ActiveSheet?.Name,
      range: this.SelectedRange,
    });
    this.cdr.detectChanges();
  }

  public OnCellMouseDown(rowIndex: number, colIndex: number, event?: MouseEvent): void {
    if (event && event.button !== 0) return;
    if (this.tryBeginFormulaReferencePointing(rowIndex, colIndex, event)) {
      return;
    }
    this.suppressNextCellClickForFormulaPointing = false;
    if (this.InlineEditingAddress) return;
    this.lastMouseDownTimestamp = Date.now();
    this.lastMouseDownCell = FormatCellAddress(rowIndex, colIndex);
    this.IsDraggingSelection = true;
    this.isCtrlMultiSelectDrag = Boolean(event?.metaKey || event?.ctrlKey);
    this.DragAnchorAddress = FormatCellAddress(rowIndex, colIndex);
    this.SelectCell(rowIndex, colIndex, event);
  }

  public OnCellMouseEnter(rowIndex: number, colIndex: number): void {
    if (this.isDraggingFormulaReference && this.formulaDragAnchorCoords) {
      this.updateFormulaReferenceDrag(rowIndex, colIndex);
      return;
    }
    if (this.IsDraggingFillHandle) {
      this.updateFillHandleTarget(rowIndex, colIndex);
      return;
    }
    if (!this.IsDraggingSelection || !this.DragAnchorAddress) return;
    const hoverAddr = FormatCellAddress(rowIndex, colIndex);
    const rangeSegment =
      this.DragAnchorAddress === hoverAddr
        ? hoverAddr
        : `${this.DragAnchorAddress}:${hoverAddr}`;
    if (this.isCtrlMultiSelectDrag && this.SelectedRanges.length > 0) {
      this.SelectedRanges[this.SelectedRanges.length - 1] = rangeSegment;
    } else {
      this.SelectedRanges = [rangeSegment];
    }
    this.SelectedRange = this.SelectedRanges.join(', ');
    this.broadcastSelectionPresence();
    this.cdr.markForCheck();
  }

  public OnCellMouseUp(): void {
    if (this.isDraggingFormulaReference) {
      this.finishFormulaReferenceDrag();
      return;
    }
    if (this.IsDraggingFillHandle) {
      this.commitFillHandleDrag();
    }
    if (this.IsDraggingSelection) {
      this.IsDraggingSelection = false;
      this.isCtrlMultiSelectDrag = false;
      this.cdr.markForCheck();
    }
  }

  public OnCellClick(rowIndex: number, colIndex: number, event?: MouseEvent): void {
    if (this.isDraggingFormulaReference || this.suppressNextCellClickForFormulaPointing) {
      this.suppressNextCellClickForFormulaPointing = false;
      return;
    }
    if (this.InlineEditingAddress) return;
    const now = Date.now();
    const addr = FormatCellAddress(rowIndex, colIndex);
    if (this.lastMouseDownCell === addr && now - this.lastMouseDownTimestamp < 500) {
      this.focusGridContainer();
      return;
    }
    this.SelectCell(rowIndex, colIndex, event);
    this.focusGridContainer();
  }

  private focusGridContainer(): void {
    const el =
      this.sheetsGridContainerRef?.nativeElement ??
      (this.hostElementRef?.nativeElement?.querySelector('[data-testid="sheets-grid-container"]') as HTMLElement | null);
    if (el && typeof el.focus === 'function') {
      el.focus({ preventScroll: true });
    }
  }

  public get CanUndo(): boolean {
    return this.CanEdit && Boolean(this.CollaborationSession?.CanUndo);
  }

  public get CanRedo(): boolean {
    return this.CanEdit && Boolean(this.CollaborationSession?.CanRedo);
  }

  public UndoWorkbook(): void {
    if (!this.CanUndo || !this.CollaborationSession) {
      return;
    }
    this.FlushPendingEdits();
    if (this.CollaborationSession.Undo()) {
      this.cdr.detectChanges();
    }
  }

  public RedoWorkbook(): void {
    if (!this.CanRedo || !this.CollaborationSession) {
      return;
    }
    this.FlushPendingEdits();
    if (this.CollaborationSession.Redo()) {
      this.cdr.detectChanges();
    }
  }

  private updateDialogFocus(): void {
    const current = this.dialogs.map(ref => ref.nativeElement);
    for (const [dialog, opener] of this.dialogOpeners) {
      if (current.includes(dialog)) continue;
      this.dialogOpeners.delete(dialog);
      if (opener?.isConnected) opener.focus({ preventScroll: true });
      else this.focusGridContainer();
    }
    for (const dialog of current) {
      if (this.dialogOpeners.has(dialog)) continue;
      const opener = dialog.ownerDocument.activeElement;
      this.dialogOpeners.set(dialog, opener instanceof HTMLElement && this.sheetsShell?.nativeElement.contains(opener) ? opener : null);
      dialog.focus({ preventScroll: true });
    }
  }

  /** Dialogs render in stacking order. Cancel only the topmost one, even when an input has focus. */
  private dismissTopDialog(): boolean {
    if (this.ShowProposeSuggestionModal) this.ShowProposeSuggestionModal = false;
    else if (this.ShowNamedRangeModal) this.ShowNamedRangeModal = false;
    else if (this.ShowConditionalFormatDrawer) this.ShowConditionalFormatDrawer = false;
    else if (this.ShowValidationDrawer) this.ShowValidationDrawer = false;
    else if (this.PendingDimensionPrompt) this.CancelDimensionPrompt();
    else if (this.EditingChartDraft) this.CloseChartEditorModal();
    else if (this.ShowAddLiveTableModal) this.CancelLiveTableModal();
    else if (this.PendingFreezeTable) this.CancelFreezeLiveTable();
    else if (this.PendingFreezeSheetEmbed) this.CancelFreezeSheetEmbed();
    else return false;
    return true;
  }

  public OnViewerKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape' && !event.defaultPrevented) {
      if (this.dismissTopDialog()) {
        event.preventDefault();
        event.stopPropagation();
        this.cdr.markForCheck();
        return;
      }
      if (this.overlayOpen) {
        event.preventDefault();
        event.stopPropagation();
        this.ToggleChartsPanel();
        return;
      }
    }
    const target = event.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable ||
        Boolean(target.closest?.('[contenteditable="true"], .mj-sheets-ole-host, .mj-sheets-modal-dialog')))
    ) {
      return;
    }
    const hostEl = this.hostElementRef?.nativeElement;
    if (
      hostEl instanceof HTMLElement &&
      (hostEl.hidden ||
        hostEl.getAttribute('aria-hidden') === 'true' ||
        hostEl.style.display === 'none' ||
        Boolean(hostEl.closest?.('.plugin-hidden, [hidden], [aria-hidden="true"]')))
    ) {
      return;
    }
    if (
      this.ShowAddLiveTableModal ||
      this.PendingFreezeSheetEmbed ||
      this.PendingFreezeTable ||
      this.EditingChartDraft ||
      this.PendingDimensionPrompt ||
      this.ShowValidationDrawer ||
      this.ShowConditionalFormatDrawer ||
      this.ShowNamedRangeModal ||
      this.ShowProposeSuggestionModal
    ) {
      return;
    }
    const isMod = event.metaKey || event.ctrlKey;
    if (isMod && !event.altKey) {
      const key = event.key.toLowerCase();
      if (key === 'k') {
        event.preventDefault();
        event.stopPropagation();
        this.OpenCommandPalette();
        return;
      }
      if (key === 'z' && !event.shiftKey) {
        if (this.CanUndo) {
          event.preventDefault();
          this.UndoWorkbook();
        }
        return;
      } else if ((key === 'z' && event.shiftKey) || (key === 'y' && !event.shiftKey && event.ctrlKey)) {
        if (this.CanRedo) {
          event.preventDefault();
          this.RedoWorkbook();
        }
        return;
      }
    }
    if (this.WorkspaceMode === 'grid' && !this.InlineEditingAddress) {
      this.OnGridKeydown(event);
    }
  }

  public OnInlineEditTab(event: Event): void {
    const kb = event as KeyboardEvent;
    kb.preventDefault();
    kb.stopPropagation();
    this.commitInlineCellEditInternal({
      rowDelta: 0,
      colDelta: kb.shiftKey ? -1 : 1,
      focusGrid: true,
    });
  }

  public OnGridKeydown(event: KeyboardEvent): void {
    if (this.InlineEditingAddress || this.WorkspaceMode !== 'grid') {
      return;
    }
    const target = event.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) {
      return;
    }
    if (IsKeyboardContextMenuShortcut(event)) {
      event.preventDefault();
      this.OpenContextMenuForActiveSelectionFromKeyboard();
      return;
    }
    const isMod = event.metaKey || event.ctrlKey;
    if (isMod) {
      const lower = event.key.toLowerCase();
      if (lower === 'c') {
        event.preventDefault();
        this.CopySelectedRangeToClipboard();
        return;
      }
      if (lower === 'x') {
        if (this.CanEdit) {
          event.preventDefault();
          this.cutSelectedRangeToClipboard();
        }
        return;
      }
      if (lower === 'b') {
        if (this.CanEdit) {
          event.preventDefault();
          this.toggleBoldForRange(this.SelectedRange || this.ActiveCellAddress);
        }
        return;
      }
      if (lower === 'i') {
        if (this.CanEdit) {
          event.preventDefault();
          this.toggleItalicForRange(this.SelectedRange || this.ActiveCellAddress);
        }
        return;
      }
      if (lower === 'z' || lower === 'y') {
        return;
      }
    }

    switch (event.key) {
      case 'Escape':
        if (this.ContextMenuOpen) {
          event.preventDefault();
          this.CloseContextMenu();
          return;
        }
        if (this.SheetsClipboardBuffer?.Mode === 'cut') {
          this.SheetsClipboardBuffer = null;
          this.cdr.markForCheck();
          return;
        }
        break;
      case 'ArrowUp':
        event.preventDefault();
        this.MoveActiveCell(-1, 0, event.shiftKey);
        break;
      case 'ArrowDown':
        event.preventDefault();
        this.MoveActiveCell(1, 0, event.shiftKey);
        break;
      case 'ArrowLeft':
        event.preventDefault();
        this.MoveActiveCell(0, -1, event.shiftKey);
        break;
      case 'ArrowRight':
        event.preventDefault();
        this.MoveActiveCell(0, 1, event.shiftKey);
        break;
      case 'Tab':
        event.preventDefault();
        this.MoveActiveCell(0, event.shiftKey ? -1 : 1, false);
        break;
      case 'Enter':
        event.preventDefault();
        this.MoveActiveCell(event.shiftKey ? -1 : 1, 0, false);
        break;
      case 'F2':
        if (this.CanEdit) {
          event.preventDefault();
          this.BeginInlineCellEdit(this.ActiveRowIndex, this.ActiveColumnIndex);
        }
        break;
      case 'Delete':
      case 'Backspace':
        if (this.CanEdit) {
          event.preventDefault();
          this.ClearSelectedRange();
        }
        break;
      default:
        break;
    }
  }

  public MoveActiveCell(deltaRow: number, deltaCol: number, extendSelection: boolean): void {
    const visibleRows = this.VisibleRows;
    const visibleCols = this.VisibleColumns;
    if (visibleRows.length === 0 || visibleCols.length === 0) {
      return;
    }

    let rowPos = visibleRows.findIndex((r) => r.Index >= this.ActiveRowIndex);
    if (rowPos < 0) rowPos = visibleRows.length - 1;
    let colPos = visibleCols.findIndex((c) => c.Index >= this.ActiveColumnIndex);
    if (colPos < 0) colPos = visibleCols.length - 1;

    let nextRowPos = Math.max(0, Math.min(visibleRows.length - 1, rowPos + deltaRow));
    let nextColPos = Math.max(0, Math.min(visibleCols.length - 1, colPos + deltaCol));

    if (!extendSelection && deltaRow === 0 && deltaCol !== 0) {
      if (colPos + deltaCol >= visibleCols.length && rowPos < visibleRows.length - 1) {
        nextColPos = 0;
        nextRowPos = rowPos + 1;
      } else if (colPos + deltaCol < 0 && rowPos > 0) {
        nextColPos = visibleCols.length - 1;
        nextRowPos = rowPos - 1;
      }
    }

    const nextRow = visibleRows[nextRowPos].Index;
    const nextCol = visibleCols[nextColPos].Index;
    if (nextRow !== this.ActiveRowIndex || nextCol !== this.ActiveColumnIndex) {
      this.FlushPendingEdits();
    }

    this.ActiveRowIndex = nextRow;
    this.ActiveColumnIndex = nextCol;
    const focusAddr = FormatCellAddress(nextRow, nextCol);

    if (extendSelection) {
      const anchorAddr = this.DragAnchorAddress || focusAddr;
      const anchor = ParseCellAddress(anchorAddr) ?? { row: nextRow, col: nextCol };
      const minR = Math.min(anchor.row, nextRow);
      const maxR = Math.max(anchor.row, nextRow);
      const minC = Math.min(anchor.col, nextCol);
      const maxC = Math.max(anchor.col, nextCol);
      const rangeStr =
        minR === maxR && minC === maxC
          ? FormatCellAddress(minR, minC)
          : `${FormatCellAddress(minR, minC)}:${FormatCellAddress(maxR, maxC)}`;
      this.SelectedRanges = [rangeStr];
      this.SelectedRange = rangeStr;
    } else {
      this.DragAnchorAddress = focusAddr;
      this.SelectedRanges = [focusAddr];
      this.SelectedRange = focusAddr;
    }

    this.syncFormulaBarFromActiveCell();
    this.broadcastSelectionPresence();
    this.SelectionChanged.emit({
      domain: 'spreadsheet',
      sheet: this.ActiveSheet?.Name,
      range: this.SelectedRange,
    });
    this.cdr.detectChanges();
  }

  private clampRangeBoundsToSafeWindow(
    bounds: { minR: number; maxR: number; minC: number; maxC: number },
    sheet: WorksheetSpec = this.ActiveSheet,
    maxCells = 10_000,
  ): { minR: number; maxR: number; minC: number; maxC: number } {
    const maxSheetRow = Math.max(1, sheet?.Rows?.length ?? 100);
    const maxSheetCol = Math.max(1, sheet?.Columns?.length ?? 26);
    const minR = Math.max(1, Math.min(bounds.minR, maxSheetRow));
    let maxR = Math.max(minR, Math.min(bounds.maxR, maxSheetRow));
    const minC = Math.max(1, Math.min(bounds.minC, maxSheetCol));
    let maxC = Math.max(minC, Math.min(bounds.maxC, maxSheetCol));
    const colSpan = Math.max(1, maxC - minC + 1);
    const maxAllowedRows = Math.max(1, Math.floor(maxCells / colSpan));
    if (maxR - minR + 1 > maxAllowedRows) {
      maxR = minR + maxAllowedRows - 1;
    }
    if ((maxR - minR + 1) * (maxC - minC + 1) > maxCells) {
      maxC = minC + Math.max(0, Math.floor(maxCells / Math.max(1, maxR - minR + 1)) - 1);
    }
    return { minR, maxR, minC, maxC };
  }

  public ClearSelectedRange(): void {
    if (!this.CanEdit) return;
    const sheet = this.ActiveSheet;
    const ranges = this.SelectedRanges.length > 0 ? this.SelectedRanges : [this.SelectedRange];
    const deletes: Array<{ rowId: string; colId: string }> = [];
    const seenDeletes = new Set<string>();
    const editContext = this.buildCellEditContext();
    try {
      for (const rng of ranges) {
        const bounds = this.parseRangeBounds(rng);
        if (!bounds) continue;
        // Iterate populated cells within bounds instead of a full cartesian O(R*C) scan
        for (const [addr, cell] of Object.entries(sheet.Cells)) {
          const pos = ParseCellAddress(addr);
          if (!pos) continue;
          if (
            pos.row >= bounds.minR &&
            pos.row <= bounds.maxR &&
            pos.col >= bounds.minC &&
            pos.col <= bounds.maxC &&
            cell.RowID &&
            cell.ColumnID
          ) {
            const key = `${cell.RowID}::${cell.ColumnID}`;
            if (!seenDeletes.has(key)) {
              seenDeletes.add(key);
              deletes.push({ rowId: cell.RowID, colId: cell.ColumnID });
            }
          }
        }
        SpreadsheetEngine.Instance.ClearRange(
          this.Workbook,
          sheet.SheetID,
          rng,
          true,
          editContext,
        );
      }
    } catch (err) {
      this.StatusBannerMessage =
        err instanceof Error ? err.message : 'Selected range contains protected cells.';
      this.cdr.markForCheck();
      return;
    }
    this.CollaborationSession?.BatchUpdateSpreadsheetCells(
      sheet.SheetID,
      [],
      deletes,
      this.Workbook,
    );
    this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
    this.syncFormulaBarFromActiveCell();
    this.cdr.detectChanges();
  }

  public OnGridCopy(event: ClipboardEvent): void {
    if (this.InlineEditingAddress) return;
    this.captureSelectionIntoClipboardBuffer('copy');
    const { tsv, html } = this.buildSelectedRangeClipboardPayloads();
    if (event.clipboardData) {
      event.preventDefault();
      event.clipboardData.setData('text/plain', tsv);
      event.clipboardData.setData('text/html', html);
    }
  }

  public CopySelectedRangeToClipboard(): void {
    this.captureSelectionIntoClipboardBuffer('copy');
    const { tsv } = this.buildSelectedRangeClipboardPayloads();
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(tsv).catch(() => undefined);
    }
  }

  public OnGridPaste(event: ClipboardEvent): void {
    if (this.InlineEditingAddress || !this.CanEdit) return;
    const tsv = event.clipboardData?.getData('text/plain');
    if (!tsv) return;
    event.preventDefault();
    this.ApplyTsvPasteAtActiveCell(tsv);
  }

  public ApplyTsvPasteAtActiveCell(tsvText: string): void {
    if (!this.CanEdit || !tsvText) return;
    const normalized = tsvText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const lines = normalized.endsWith('\n') ? normalized.slice(0, -1).split('\n') : normalized.split('\n');
    if (lines.length === 0) return;

    const sheet = this.ActiveSheet;
    const startRow = this.ActiveRowIndex;
    const startCol = this.ActiveColumnIndex;
    let maxColCount = 1;
    const parsedGrid: string[][] = lines.map((line) => {
      const cols = line.split('\t');
      maxColCount = Math.max(maxColCount, cols.length);
      return cols;
    });

    // Atomic pre-flight check against ProtectedRanges across the full paste footprint
    const protectedReason = this.findProtectedReasonInRange(
      sheet,
      startRow,
      startRow + parsedGrid.length - 1,
      startCol,
      startCol + maxColCount - 1,
    );
    if (protectedReason) {
      this.notifyError(protectedReason);
      return;
    }

    const prevRowCount = sheet.Rows.length;
    const prevColCount = sheet.Columns.length;
    const updatedCells: SpreadsheetCellSpec[] = [];
    let maxRowWritten = startRow;
    let maxColWritten = startCol;

    const editContext = this.buildCellEditContext();
    try {
      for (let rOffset = 0; rOffset < parsedGrid.length; rOffset++) {
        const cols = parsedGrid[rOffset];
        for (let cOffset = 0; cOffset < cols.length; cOffset++) {
          const targetRow = startRow + rOffset;
          const targetCol = startCol + cOffset;
          const addr = FormatCellAddress(targetRow, targetCol);
          const cellText = cols[cOffset];
          const parsed = ParseSpreadsheetScalarInput(cellText, sheet.Cells[addr]?.Style);
          const updated = SpreadsheetEngine.Instance.SetCell(
            this.Workbook,
            sheet.SheetID,
            addr,
            parsed,
            true,
            editContext,
          );
          if (updated) {
            updatedCells.push(updated);
            maxRowWritten = Math.max(maxRowWritten, targetRow);
            maxColWritten = Math.max(maxColWritten, targetCol);
          }
        }
      }
    } catch (err) {
      this.notifyError(
        err instanceof Error ? err.message : 'Paste blocked by a protected cell range.',
      );
      if (updatedCells.length === 0) {
        return;
      }
    }

    if (updatedCells.length > 0) {
      const structureExpanded =
        sheet.Rows.length !== prevRowCount || sheet.Columns.length !== prevColCount;
      this.withLocalSessionSync(() => {
        if (structureExpanded) {
          this.CollaborationSession?.UpdateWorksheetStructure(sheet, this.Workbook);
        }
        this.CollaborationSession?.BatchUpdateSpreadsheetCells(
          sheet.SheetID,
          updatedCells,
          [],
          this.Workbook,
        );
      });
      const startAddr = FormatCellAddress(startRow, startCol);
      const endAddr = FormatCellAddress(maxRowWritten, maxColWritten);
      const nextRange = startAddr === endAddr ? startAddr : `${startAddr}:${endAddr}`;
      this.SelectedRanges = [nextRange];
      this.SelectedRange = nextRange;
      this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
      this.syncFormulaBarFromActiveCell();
      this.cdr.detectChanges();
    }
  }

  private buildSelectedRangeClipboardPayloads(): { tsv: string; html: string } {
    const primaryRange = this.SelectedRanges[0] ?? this.SelectedRange;
    const rawBounds = this.parseRangeBounds(primaryRange) ?? {
      minR: this.ActiveRowIndex,
      maxR: this.ActiveRowIndex,
      minC: this.ActiveColumnIndex,
      maxC: this.ActiveColumnIndex,
    };
    const bounds = this.clampRangeBoundsToSafeWindow(rawBounds);
    const tsvRows: string[] = [];
    const htmlRows: string[] = [];
    for (let r = bounds.minR; r <= bounds.maxR; r++) {
      const tsvCols: string[] = [];
      const htmlCols: string[] = [];
      for (let c = bounds.minC; c <= bounds.maxC; c++) {
        const addr = FormatCellAddress(r, c);
        const cell = this.ActiveSheet.Cells[addr];
        const text =
          cell?.DisplayValue ??
          (cell?.RawValue !== null && cell?.RawValue !== undefined ? String(cell.RawValue) : '');
        // The HTML flavor retains presentation, TSV retains full numeric precision.
        const value = cell?.ComputedValue ?? cell?.RawValue;
        tsvCols.push(typeof value === 'number' ? String(value) : text);
        const escaped = text
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;');
        htmlCols.push(`<td>${escaped}</td>`);
      }
      tsvRows.push(tsvCols.join('\t'));
      htmlRows.push(`<tr>${htmlCols.join('')}</tr>`);
    }
    return {
      tsv: tsvRows.join('\n'),
      html: `<table><tbody>${htmlRows.join('')}</tbody></table>`,
    };
  }

  private parseRangeBounds(
    rangeStr: string,
  ): { minR: number; maxR: number; minC: number; maxC: number } | null {
    const parts = (rangeStr || '').trim().split(':');
    const start = ParseCellAddress(parts[0]);
    if (!start) return null;
    const end = parts[1] ? ParseCellAddress(parts[1]) : start;
    if (!end) return null;
    return {
      minR: Math.min(start.row, end.row),
      maxR: Math.max(start.row, end.row),
      minC: Math.min(start.col, end.col),
      maxC: Math.max(start.col, end.col),
    };
  }

  public StartColumnResize(columnId: string, event: MouseEvent): void {
    if (!this.CanEdit) return;
    event.preventDefault();
    event.stopPropagation();
    const col = this.ActiveSheet.Columns.find((c) => c.ColumnID === columnId);
    if (!col) return;
    const startX = event.clientX;
    const initialWidthPx = (col.Width ?? 14) * 8;
    this.bindDocumentDragListeners(
      (moveEvt: MouseEvent) => {
        const nextPx = Math.max(48, Math.min(480, initialWidthPx + (moveEvt.clientX - startX)));
        col.Width = Math.round((nextPx / 8) * 10) / 10;
        this.cdr.markForCheck();
      },
      () => {
        this.CollaborationSession?.UpdateWorksheetStructure(this.ActiveSheet, this.Workbook);
        this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
        this.cdr.markForCheck();
      },
    );
  }

  public StartRowResize(rowId: string, event: MouseEvent): void {
    if (!this.CanEdit) return;
    event.preventDefault();
    event.stopPropagation();
    const row = this.ActiveSheet.Rows.find((r) => r.RowID === rowId);
    if (!row) return;
    const startY = event.clientY;
    const initialHeight = row.Height ?? 28;
    this.bindDocumentDragListeners(
      (moveEvt: MouseEvent) => {
        row.Height = Math.max(22, Math.min(240, Math.round(initialHeight + (moveEvt.clientY - startY))));
        this.cdr.markForCheck();
      },
      () => {
        this.CollaborationSession?.UpdateWorksheetStructure(this.ActiveSheet, this.Workbook);
        this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
        this.cdr.markForCheck();
      },
    );
  }

  private bindDocumentDragListeners(
    onMove: (evt: MouseEvent) => void,
    onEnd: (evt: MouseEvent) => void,
  ): void {
    this.stopResizeDocumentListeners();
    if (this.renderer) {
      const unlistenMove = this.renderer.listen('document', 'mousemove', onMove);
      const unlistenUp = this.renderer.listen('document', 'mouseup', (evt: MouseEvent) => {
        this.stopResizeDocumentListeners();
        onEnd(evt);
      });
      this._unlistenResizeDocs.push(unlistenMove, unlistenUp);
    } else if (typeof document !== 'undefined') {
      const moveHandler = (evt: MouseEvent): void => onMove(evt);
      const upHandler = (evt: MouseEvent): void => {
        this.stopResizeDocumentListeners();
        onEnd(evt);
      };
      document.addEventListener('mousemove', moveHandler);
      document.addEventListener('mouseup', upHandler);
      this._unlistenResizeDocs.push(
        () => document.removeEventListener('mousemove', moveHandler),
        () => document.removeEventListener('mouseup', upHandler),
      );
    }
  }

  private stopResizeDocumentListeners(): void {
    for (const unlisten of this._unlistenResizeDocs) {
      unlisten();
    }
    this._unlistenResizeDocs = [];
  }

  // ---------------------------------------------------------------------------
  // Progressive Disclosure Toolbar (UserInfoEngine-persisted)
  // ---------------------------------------------------------------------------

  public get PinnedToolbarActions(): SheetsToolbarItemKey[] {
    if (this._localToolbarPins !== null) {
      return [...this._localToolbarPins];
    }
    const engine = this.getScopedUserInfoEngine();
    const raw = engine?.GetSetting(SHEETS_TOOLBAR_PINS_SETTING_KEY) ?? null;
    if (raw) {
      const parsed = SafeJSONParse<string[]>(raw);
      if (Array.isArray(parsed)) {
        const valid = parsed.filter((k): k is SheetsToolbarItemKey => typeof k === 'string');
        return valid.slice(0, this.MaxPinnedToolbarActions);
      }
    }
    return [...DEFAULT_PINNED_SHEETS_TOOLBAR_ACTIONS];
  }

  private savePinnedToolbarActions(pins: SheetsToolbarItemKey[]): void {
    const trimmed = pins.slice(0, this.MaxPinnedToolbarActions);
    this._localToolbarPins = [...trimmed];
    const json = JSON.stringify(trimmed);
    const engine = this.getScopedUserInfoEngine();
    this._serverToolbarPinsRaw = engine?.GetSetting(SHEETS_TOOLBAR_PINS_SETTING_KEY) ?? null;
    engine?.SetSettingDebounced(SHEETS_TOOLBAR_PINS_SETTING_KEY, json);
  }

  public get HasCustomToolbarPreferences(): boolean {
    const pins = this.PinnedToolbarActions;
    return (
      pins.length !== DEFAULT_PINNED_SHEETS_TOOLBAR_ACTIONS.length ||
      DEFAULT_PINNED_SHEETS_TOOLBAR_ACTIONS.some((key, idx) => pins[idx] !== key)
    );
  }

  public IsToolbarItemPinned(key: SheetsToolbarItemKey): boolean {
    return this.PinnedToolbarActions.includes(key);
  }

  public IsToolbarItemShownOnBar(key: SheetsToolbarItemKey): boolean {
    return this.IsToolbarItemPinned(key);
  }

  public TogglePinToolbarAction(key: SheetsToolbarItemKey, event?: MouseEvent): void {
    event?.stopPropagation();
    const current = this.PinnedToolbarActions;
    const idx = current.indexOf(key);
    if (idx >= 0) {
      current.splice(idx, 1);
    } else if (current.length < this.MaxPinnedToolbarActions) {
      current.push(key);
    }
    this.savePinnedToolbarActions(current);
    this.cdr.markForCheck();
  }

  public ResetToolbarPreferences(): void {
    this.savePinnedToolbarActions([...DEFAULT_PINNED_SHEETS_TOOLBAR_ACTIONS]);
    this.cdr.markForCheck();
  }

  public get AllToolbarItems(): ResolvedSheetsToolbarItem[] {
    const canGridEdit = this.WorkspaceMode === 'grid' && this.CanEdit;
    return [
      {
        Key: 'bold',
        Label: 'Bold',
        Description: 'Toggle bold on active cell',
        Icon: 'fa-bold',
        Category: 'Format',
        Placement: 'left',
        TestId: 'sheet-format-bold-btn',
        Active: this.IsActiveCellBold,
        Visible: canGridEdit,
      },
      {
        Key: 'currency',
        Label: 'Currency ($)',
        Description: 'Format as Currency ($#,##0.00)',
        Icon: 'fa-dollar-sign',
        Category: 'Format',
        Placement: 'left',
        TestId: 'sheet-format-currency-btn',
        Active: this.ActiveCellFormatType === 'currency',
        Visible: canGridEdit,
      },
      {
        Key: 'percent',
        Label: 'Percent (%)',
        Description: 'Format as Percent (0.0%)',
        Icon: 'fa-percent',
        Category: 'Format',
        Placement: 'left',
        TestId: 'sheet-format-percent-btn',
        Active: this.ActiveCellFormatType === 'percent',
        Visible: canGridEdit,
      },
      {
        Key: 'integer',
        Label: 'Integer (#,##0)',
        ShortLabel: '#,##0',
        Description: 'Format as Integer (#,##0)',
        Icon: 'fa-hashtag',
        Category: 'Format',
        Placement: 'left',
        TestId: 'sheet-format-integer-btn',
        Active: this.ActiveCellFormatType === 'integer',
        Visible: canGridEdit,
      },
      {
        Key: 'date',
        Label: 'Date',
        Description: 'Format as Date (yyyy-mm-dd)',
        Icon: 'fa-calendar',
        Category: 'Format',
        Placement: 'left',
        TestId: 'sheet-format-date-btn',
        Active: this.ActiveCellFormatType === 'date',
        Visible: canGridEdit,
      },
      {
        Key: 'insert-row',
        Label: 'Insert Row',
        ShortLabel: 'Row',
        Description: 'Insert Row Above Active Cell',
        Icon: 'fa-plus',
        Category: 'Structure',
        Placement: 'left',
        TestId: 'sheet-insert-row-btn',
        Active: false,
        Visible: canGridEdit,
      },
      {
        Key: 'insert-col',
        Label: 'Insert Column',
        ShortLabel: 'Col',
        Description: 'Insert Column Left of Active Cell',
        Icon: 'fa-plus',
        Category: 'Structure',
        Placement: 'left',
        TestId: 'sheet-insert-col-btn',
        Active: false,
        Visible: canGridEdit,
      },
      {
        Key: 'sort-asc',
        Label: 'Sort A → Z',
        Description: 'Sort Active Column A → Z',
        Icon: 'fa-arrow-down-a-z',
        Category: 'Structure',
        Placement: 'left',
        TestId: 'sheet-sort-asc-btn',
        Active: this.ActiveSheet?.SortSpec?.Direction === 'asc',
        Visible: canGridEdit,
      },
      {
        Key: 'sort-desc',
        Label: 'Sort Z → A',
        Description: 'Sort Active Column Z → A',
        Icon: 'fa-arrow-down-z-a',
        Category: 'Structure',
        Placement: 'left',
        TestId: 'sheet-sort-desc-btn',
        Active: this.ActiveSheet?.SortSpec?.Direction === 'desc',
        Visible: canGridEdit,
      },
      {
        Key: 'freeze-header',
        Label: 'Freeze Header',
        ShortLabel: 'Freeze',
        Description: 'Freeze Top Header Row',
        Icon: 'fa-snowflake',
        Category: 'Structure',
        Placement: 'left',
        TestId: 'sheet-freeze-header-btn',
        Active: (this.ActiveSheet?.FrozenRows ?? 0) > 0,
        Visible: canGridEdit,
      },
      {
        Key: 'live-table',
        Label: '+ Live Table',
        ShortLabel: 'Live Table',
        Description: 'Bind Live MJ Entity View or Saved Query Table',
        Icon: 'fa-table-list',
        Category: 'Insert & Data',
        Placement: 'left',
        TestId: 'sheet-add-live-table-btn',
        Active: false,
        Visible: canGridEdit,
      },
      {
        Key: 'insert-query',
        Label: '=MJ.QUERY',
        ShortLabel: '=MJ.QUERY',
        Description: 'Insert =MJ.QUERY(...) Custom Function',
        Icon: 'fa-database',
        Category: 'Insert & Data',
        Placement: 'left',
        TestId: 'sheet-insert-mj-query-btn',
        Active: false,
        Visible: canGridEdit,
      },
      {
        Key: 'insert-view',
        Label: '=MJ.VIEW',
        ShortLabel: '=MJ.VIEW',
        Description: 'Insert =MJ.VIEW(...) Custom Function',
        Icon: 'fa-layer-group',
        Category: 'Insert & Data',
        Placement: 'left',
        TestId: 'sheet-insert-mj-view-btn',
        Active: false,
        Visible: canGridEdit,
      },
      {
        Key: 'add-chart',
        Label: '+ Range Chart',
        ShortLabel: '+ Chart',
        Description: 'Create Range Chart from Selected Range',
        Icon: 'fa-chart-column',
        Category: 'Insert & Data',
        Placement: 'left',
        TestId: 'sheet-add-chart-btn',
        Active: false,
        Visible: canGridEdit,
      },
      {
        Key: 'add-embed',
        Label: '+ Embed',
        ShortLabel: '+ Embed',
        Description: 'Embed a Live User View (Chart, Pivot, Kanban, etc.), Component, Query, or Artifact',
        Icon: 'fa-layer-group',
        Category: 'Insert & Data',
        Placement: 'left',
        TestId: 'sheet-add-embed-btn',
        Active: false,
        Visible: canGridEdit,
      },
      {
        Key: 'add-whiteboard',
        Label: '+ Whiteboard',
        ShortLabel: 'Whiteboard',
        Description: 'Embed Interactive Whiteboard Canvas',
        Icon: 'fa-chalkboard',
        Category: 'Insert & Data',
        Placement: 'left',
        TestId: 'sheet-add-whiteboard-btn',
        Active: false,
        Visible: canGridEdit,
      },
      {
        Key: 'refresh-data',
        Label: 'Refresh Data',
        ShortLabel: 'Refresh',
        Description: 'Refresh All Bound Live Tables and =MJ.* Custom Functions',
        Icon: 'fa-rotate',
        Category: 'Insert & Data',
        Placement: 'right',
        TestId: 'sheet-refresh-data-btn',
        Active: false,
        Disabled: this.IsRefreshingData,
        Visible: true,
      },
      {
        Key: 'import',
        Label: 'Import .xlsx / .csv',
        ShortLabel: 'Import',
        Description: 'Import .xlsx or .csv Workbook',
        Icon: 'fa-file-import',
        Category: 'Export & View',
        Placement: 'right',
        TestId: 'sheet-import-btn',
        Active: false,
        Visible: this.CanEdit,
      },
      {
        Key: 'export-xlsx',
        Label: 'Export .xlsx',
        ShortLabel: '.xlsx',
        Description: 'Export Workbook as Excel (.xlsx)',
        Icon: 'fa-file-excel',
        Category: 'Export & View',
        Placement: 'right',
        TestId: 'sheet-export-xlsx-btn',
        Active: false,
        Visible: true,
      },
      {
        Key: 'export-csv',
        Label: 'Export .csv',
        ShortLabel: '.csv',
        Description: 'Export Active Sheet as .csv',
        Icon: 'fa-file-csv',
        Category: 'Export & View',
        Placement: 'right',
        TestId: 'sheet-export-csv-btn',
        Active: false,
        Visible: true,
      },
      {
        Key: 'source-mode',
        Label: 'Source JSON',
        ShortLabel: 'Source',
        Description: 'Inspect and edit raw Workbook JSON',
        Icon: 'fa-code',
        Category: 'Export & View',
        Placement: 'right',
        TestId: 'sheets-mode-source',
        Active: this.WorkspaceMode === 'source',
        Visible: true,
      },
      {
        Key: 'diff-mode',
        Label: 'Version Diff',
        ShortLabel: 'Diff',
        Description: 'Compare workbook versions',
        Icon: 'fa-code-compare',
        Category: 'Export & View',
        Placement: 'right',
        TestId: 'sheets-mode-diff',
        Active: this.WorkspaceMode === 'diff',
        Visible: true,
      },
      {
        Key: 'ask-ai',
        Label: 'Ask AI Assistant',
        ShortLabel: 'Ask AI',
        Description: 'Open slide-in AI Assistant for the selected cells',
        Icon: 'fa-wand-magic-sparkles',
        Category: 'Insert & Data',
        Placement: 'right',
        TestId: 'sheets-ask-ai-btn',
        Active: false,
        Visible: ARTIFACT_AI_ASSISTANT_ENABLED && this.CanEdit,
      },
      {
        Key: 'run-ai-formulas',
        Label: 'Run AI Formulas',
        ShortLabel: 'Run AI',
        Description: 'Evaluate opt-in =MJ.AI() formulas in this workbook',
        Icon: 'fa-bolt',
        Category: 'Insert & Data',
        Placement: 'right',
        TestId: 'sheets-run-ai-formulas-overflow-btn',
        Active: false,
        Disabled: this.IsEvaluatingAiFormulas || this.PendingAiFormulaCount === 0,
        Visible: this.CanEdit,
      },
      {
        Key: 'protect-range',
        Label: 'Protect / Unprotect Range',
        ShortLabel: 'Protect',
        Description: 'Lock or unlock the selected cell range to owner-only edits',
        Icon: 'fa-lock',
        Category: 'Structure',
        Placement: 'right',
        TestId: 'sheets-protect-range-btn',
        Active: this.IsSelectedRangeProtected,
        Disabled: !this.CanManageDocumentLocks,
        Visible: canGridEdit,
      },
      {
        Key: 'merge-cells',
        Label: 'Merge Cells',
        ShortLabel: 'Merge',
        Description: 'Merge selected cell range',
        Icon: 'fa-object-group',
        Category: 'Structure',
        Placement: 'left',
        TestId: 'sheets-merge-cells-btn',
        Active: false,
        Visible: canGridEdit,
      },
      {
        Key: 'unmerge-cells',
        Label: 'Unmerge Cells',
        ShortLabel: 'Unmerge',
        Description: 'Unmerge selected cells',
        Icon: 'fa-object-ungroup',
        Category: 'Structure',
        Placement: 'left',
        TestId: 'sheets-unmerge-cells-btn',
        Active: false,
        Visible: canGridEdit,
      },
      {
        Key: 'data-validation',
        Label: 'Data Validation',
        ShortLabel: 'Validate',
        Description: 'Configure dropdown & numeric validation rules',
        Icon: 'fa-list-check',
        Category: 'Insert & Data',
        Placement: 'right',
        TestId: 'sheets-data-validation-btn',
        Active: false,
        Visible: canGridEdit,
      },
      {
        Key: 'conditional-format',
        Label: 'Conditional Formatting',
        ShortLabel: 'Cond Fmt',
        Description: 'Add highlight rules based on cell values',
        Icon: 'fa-wand-sparkles',
        Category: 'Format',
        Placement: 'right',
        TestId: 'sheets-conditional-format-btn',
        Active: false,
        Visible: canGridEdit,
      },
      {
        Key: 'named-ranges',
        Label: 'Named Ranges',
        ShortLabel: 'Names',
        Description: 'Define and manage workbook Named Ranges',
        Icon: 'fa-tag',
        Category: 'Insert & Data',
        Placement: 'right',
        TestId: 'sheets-named-ranges-btn',
        Active: false,
        Visible: canGridEdit,
      },
    ];
  }

  public get PinnedLeftToolbarItems(): ResolvedSheetsToolbarItem[] {
    const pins = this.PinnedToolbarActions;
    const byKey = new Map(this.AllToolbarItems.map((item) => [item.Key, item]));
    return pins
      .map((k) => byKey.get(k))
      .filter((item): item is ResolvedSheetsToolbarItem => Boolean(item && item.Visible && item.Placement === 'left'));
  }

  public get PinnedRightToolbarItems(): ResolvedSheetsToolbarItem[] {
    const pins = this.PinnedToolbarActions;
    const byKey = new Map(this.AllToolbarItems.map((item) => [item.Key, item]));
    return pins
      .map((k) => byKey.get(k))
      .filter((item): item is ResolvedSheetsToolbarItem => Boolean(item && item.Visible && item.Placement === 'right'));
  }

  public get OverflowToolbarSections(): Array<{
    Category: ResolvedSheetsToolbarItem['Category'];
    Items: ResolvedSheetsToolbarItem[];
  }> {
    const categories: Array<ResolvedSheetsToolbarItem['Category']> = [
      'Format',
      'Structure',
      'Insert & Data',
      'Export & View',
    ];
    const items = this.AllToolbarItems.filter((item) => item.Visible);
    return categories
      .map((Category) => ({ Category, Items: items.filter((i) => i.Category === Category) }))
      .filter((s) => s.Items.length > 0);
  }

  public ExecuteToolbarItem(item: ResolvedSheetsToolbarItem, closeMenu: boolean): void {
    if (closeMenu) {
      this.CloseMoreToolsMenu();
    }
    switch (item.Key) {
      case 'bold':
        this.ToggleActiveCellBold();
        break;
      case 'currency':
        this.ApplyActiveCellFormat('currency');
        break;
      case 'percent':
        this.ApplyActiveCellFormat('percent');
        break;
      case 'integer':
        this.ApplyActiveCellFormat('integer');
        break;
      case 'date':
        this.ApplyActiveCellFormat('date');
        break;
      case 'insert-row':
        this.InsertRowAtActive();
        break;
      case 'insert-col':
        this.InsertColumnAtActive();
        break;
      case 'sort-asc':
        this.SortActiveColumn('asc');
        break;
      case 'sort-desc':
        this.SortActiveColumn('desc');
        break;
      case 'freeze-header':
        this.ToggleFreezeHeaderRow();
        break;
      case 'live-table':
        this.OpenAddLiveTableModal();
        break;
      case 'insert-query':
        this.InsertMjQueryFormula();
        break;
      case 'insert-view':
        this.InsertMjViewFormula();
        break;
      case 'add-chart':
        this.AddRangeChartFromSelection();
        break;
      case 'add-embed':
        this.OpenUniversalEmbedPicker();
        break;
      case 'add-whiteboard':
        this.AddEmbeddedWhiteboardOnSheet();
        break;
      case 'refresh-data':
        void this.RefreshAllLiveData(true);
        break;
      case 'import':
        this.fileInputRef?.nativeElement.click();
        break;
      case 'export-xlsx':
        void this.ExportWorkbookAsXlsx();
        break;
      case 'export-csv':
        this.ExportActiveSheetAsCsv();
        break;
      case 'source-mode':
        this.SetWorkspaceMode(this.WorkspaceMode === 'source' ? 'grid' : 'source');
        break;
      case 'diff-mode':
        this.SetWorkspaceMode(this.WorkspaceMode === 'diff' ? 'grid' : 'diff');
        break;
      case 'ask-ai':
        this.OpenAskAiForSpreadsheet();
        break;
      case 'run-ai-formulas':
        void this.RunAiFormulas();
        break;
      case 'protect-range':
        this.ToggleSelectedRangeProtection();
        break;
      case 'merge-cells':
        this.MergeSelectedRange();
        break;
      case 'unmerge-cells':
        this.UnmergeSelectedRange();
        break;
      case 'data-validation':
        this.OpenValidationDrawer(this.SelectedRange || this.ActiveCellAddress);
        break;
      case 'conditional-format':
        this.OpenConditionalFormatDrawer(this.SelectedRange || this.ActiveCellAddress);
        break;
      case 'named-ranges':
        this.OpenNamedRangeModal(this.SelectedRange || this.ActiveCellAddress);
        break;
    }
  }

  public MoreMenuTopPx = 44;
  public MoreMenuRightPx = 10;

  public ToggleMoreToolsMenu(): void {
    this.ShowMoreToolsMenu = !this.ShowMoreToolsMenu;
    if (this.ShowMoreToolsMenu) {
      const anchorEl = this.moreToolsAnchorRef?.nativeElement;
      const shellEl = anchorEl?.closest('.mj-sheets-shell') as HTMLElement | null;
      const anchorRect = anchorEl?.getBoundingClientRect();
      const shellRect = shellEl?.getBoundingClientRect();
      if (anchorRect && shellRect && anchorRect.height > 0 && shellRect.width > 0) {
        this.MoreMenuTopPx = Math.max(36, Math.round(anchorRect.bottom - shellRect.top + 6));
        this.MoreMenuRightPx = Math.max(8, Math.round(shellRect.right - anchorRect.right));
      } else {
        this.MoreMenuTopPx = 44;
        this.MoreMenuRightPx = 10;
      }
      this.startMoreMenuDocumentListeners();
    } else {
      this.stopMoreMenuDocumentListeners();
    }
    this.cdr.markForCheck();
  }

  public CloseMoreToolsMenu(): void {
    if (!this.ShowMoreToolsMenu) return;
    this.ShowMoreToolsMenu = false;
    this.stopMoreMenuDocumentListeners();
    this.cdr.detectChanges();
  }

  private startMoreMenuDocumentListeners(): void {
    this.stopMoreMenuDocumentListeners();
    if (typeof document === 'undefined' || !this.renderer) return;
    const unlistenClick = this.renderer.listen('document', 'click', (evt: MouseEvent) => {
      const target = evt.target as Node | null;
      const anchor = this.moreToolsAnchorRef?.nativeElement;
      const panel = this.moreToolsPanelRef?.nativeElement;
      if (target && ((anchor && anchor.contains(target)) || (panel && panel.contains(target)))) {
        return;
      }
      this.CloseMoreToolsMenu();
    });
    const unlistenKey = this.renderer.listen('document', 'keydown', (evt: KeyboardEvent) => {
      if (evt.key === 'Escape') {
        this.CloseMoreToolsMenu();
      }
    });
    this._unlistenMoreMenuDocs.push(unlistenClick, unlistenKey);
  }

  private stopMoreMenuDocumentListeners(): void {
    for (const unlisten of this._unlistenMoreMenuDocs) {
      unlisten();
    }
    this._unlistenMoreMenuDocs = [];
  }

  public SelectColumnHeader(colLetter: string, event?: MouseEvent): void {
    const rowCount = this.ActiveSheet?.Rows?.length ?? 100;
    const colRange = `${colLetter}1:${colLetter}${rowCount}`;
    const pos = ParseCellAddress(`${colLetter}1`);
    if (pos) {
      this.ActiveRowIndex = 1;
      this.ActiveColumnIndex = pos.col;
      this.DragAnchorAddress = `${colLetter}1`;
      this.syncFormulaBarFromActiveCell();
    }
    if (event?.metaKey || event?.ctrlKey) {
      const existingIdx = this.SelectedRanges.indexOf(colRange);
      if (existingIdx >= 0 && this.SelectedRanges.length > 1) {
        this.SelectedRanges.splice(existingIdx, 1);
      } else if (existingIdx < 0) {
        this.SelectedRanges.push(colRange);
      }
    } else {
      this.SelectedRanges = [colRange];
    }
    this.SelectedRange = this.SelectedRanges.join(', ');
    this.broadcastSelectionPresence();
    this.cdr.markForCheck();
  }

  public SelectRowHeader(rowIndex: number, event?: MouseEvent): void {
    this.FlushPendingEdits();
    const cols = this.ActiveSheet?.Columns ?? [];
    const lastColLetter =
      cols.length > 0 ? cols[cols.length - 1].Letter : 'Z';
    const rowRange = `A${rowIndex}:${lastColLetter}${rowIndex}`;
    this.ActiveRowIndex = rowIndex;
    this.ActiveColumnIndex = 1;
    this.DragAnchorAddress = `A${rowIndex}`;
    this.syncFormulaBarFromActiveCell();

    if (event?.metaKey || event?.ctrlKey) {
      const existingIdx = this.SelectedRanges.indexOf(rowRange);
      if (existingIdx >= 0 && this.SelectedRanges.length > 1) {
        this.SelectedRanges.splice(existingIdx, 1);
      } else if (existingIdx < 0) {
        this.SelectedRanges.push(rowRange);
      }
    } else {
      this.SelectedRanges = [rowRange];
    }
    this.SelectedRange = this.SelectedRanges.join(', ');
    this.broadcastSelectionPresence();
    this.cdr.markForCheck();
  }

  public OnSelectedRangeInputChange(nextRange: string): void {
    this.SelectedRange = nextRange;
    const parts = nextRange
      .split(',')
      .map((p) => p.trim())
      .filter((p) => p.length > 0);
    this.SelectedRanges = parts.length > 0 ? parts : [nextRange.trim()];
    if (this.SelectedRanges.length > 0) {
      const first = this.SelectedRanges[0].split(':')[0];
      const parsed = ParseCellAddress(first);
      if (parsed) {
        const maxR = Math.max(1, this.ActiveSheet?.Rows?.length ?? 1);
        const maxC = Math.max(1, this.ActiveSheet?.Columns?.length ?? 1);
        this.ActiveRowIndex = Math.max(1, Math.min(maxR, parsed.row));
        this.ActiveColumnIndex = Math.max(1, Math.min(maxC, parsed.col));
        this.syncFormulaBarFromActiveCell();
      }
    }
    this.broadcastSelectionPresence();
    this.cdr.markForCheck();
  }

  private broadcastSelectionPresence(): void {
    if (this.ActiveSheet) {
      this.CollaborationSession?.SetActiveBlock(
        `${this.ActiveSheet.SheetID}:${this.SelectedRange}`,
      );
    }
  }

  public BeginInlineCellEdit(rowIndex: number, colIndex: number): void {
    if (!this.CanEdit) return;
    this.IsDraggingSelection = false;
    this.isCtrlMultiSelectDrag = false;
    this.clearFormulaPointingState();
    this.ActiveRowIndex = rowIndex;
    this.ActiveColumnIndex = colIndex;
    const addr = FormatCellAddress(rowIndex, colIndex);
    this.InlineEditingAddress = addr;
    this.activeFormulaEditorSource = 'inline';
    this.captureFormulaEditOrigin(this.ActiveSheet.SheetID, addr, rowIndex, colIndex);
    const existing = this.ActiveSheet.Cells[addr];
    this.InlineEditValue = existing?.Formula
      ? existing.Formula
      : existing?.RawValue !== null && existing?.RawValue !== undefined
        ? String(existing.RawValue)
        : '';
    this.FormulaBarInput = this.InlineEditValue;
    this.cdr.markForCheck();
    if (typeof document !== 'undefined') {
      this.scheduleManagedTimeout(() => {
        if (this.InlineEditingAddress !== addr || this.isComponentDestroyed) return;
        const inputEl = this.getInlineCellInputElement();
        if (inputEl) {
          inputEl.focus();
          const len = inputEl.value.length;
          inputEl.setSelectionRange(len, len);
        }
      }, 0);
    }
  }

  public OnInlineEditValueChange(value: string): void {
    this.FormulaBarInput = value;
    this.activeFormulaPickedSpan = null;
    this.FormulaPointedRange = null;
    this.cdr.markForCheck();
  }

  public OnInlineEditKeyDown(event: KeyboardEvent): void {
    if (event.key === 'Enter') {
      this.CommitInlineCellEdit(event);
      return;
    }
    if (event.key === 'Tab') {
      this.OnInlineEditTab(event);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.CancelInlineCellEdit();
      return;
    }
    if (event.key === 'F4' && this.InlineEditValue.trimStart().startsWith('=')) {
      event.preventDefault();
      event.stopPropagation();
      this.cycleFormulaAbsoluteReferenceAtCaret();
    }
  }

  public OnInlineCellBlur(): void {
    if (
      this.suppressNextInlineBlur ||
      this.isDraggingFormulaReference ||
      this.isSwitchingSheetForFormulaPointing ||
      !this.InlineEditingAddress
    ) {
      return;
    }
    this.commitInlineCellEditInternal({ rowDelta: 0, colDelta: 0, focusGrid: false });
  }

  public CommitInlineCellEdit(event?: KeyboardEvent): void {
    if (!this.InlineEditingAddress || !this.CanEdit) return;
    if (event) {
      event.preventDefault();
      event.stopPropagation();
      const rowDelta = event.ctrlKey || event.metaKey ? 0 : event.shiftKey ? -1 : 1;
      this.commitInlineCellEditInternal({ rowDelta, colDelta: 0, focusGrid: true });
      return;
    }
    this.commitInlineCellEditInternal({ rowDelta: 0, colDelta: 0, focusGrid: false });
  }

  public CancelInlineCellEdit(): void {
    const origin = this.consumeFormulaEditOrigin();
    this.suppressNextInlineBlur = true;
    this.InlineEditingAddress = null;
    this.clearFormulaPointingState();
    this.restoreFormulaEditOriginSelection(origin);
    this.syncFormulaBarFromActiveCell();
    this.focusGridContainer();
    this.suppressNextInlineBlur = false;
    this.cdr.markForCheck();
  }

  public OnFormulaBarFocus(): void {
    if (!this.CanEdit) return;
    this.IsFormulaBarFocused = true;
    this.activeFormulaEditorSource = 'formula-bar';
    if (!this.FormulaEditOriginSheetID) {
      this.captureFormulaEditOrigin(
        this.ActiveSheet.SheetID,
        this.ActiveCellAddress,
        this.ActiveRowIndex,
        this.ActiveColumnIndex,
      );
    }
  }

  public CommitFormulaBarInput(event?: KeyboardEvent): void {
    if (!this.CanEdit) return;
    if (event) {
      event.preventDefault();
      event.stopPropagation();
      const rowDelta = event.ctrlKey || event.metaKey ? 0 : event.shiftKey ? -1 : 1;
      this.commitFormulaBarInternal({ blurAndFocusGrid: true, rowDelta, colDelta: 0 });
      return;
    }
    this.commitFormulaBarInternal({ blurAndFocusGrid: true, rowDelta: 0, colDelta: 0 });
  }

  public CancelFormulaBarEdit(): void {
    const origin = this.consumeFormulaEditOrigin();
    this.suppressNextInlineBlur = true;
    this.InlineEditingAddress = null;
    this.ShowFormulaAutocomplete = false;
    this.FormulaAutocompleteSuggestions = [];
    this.clearFormulaPointingState();
    this.restoreFormulaEditOriginSelection(origin);
    this.syncFormulaBarFromActiveCell();
    this.blurFormulaBarInputSafely();
    this.focusGridContainer();
    this.suppressNextInlineBlur = false;
    this.cdr.markForCheck();
  }

  public OnFormulaBarBlur(): void {
    if (
      this.suppressNextFormulaBarBlur ||
      this.isDraggingFormulaReference ||
      this.isSwitchingSheetForFormulaPointing
    ) {
      return;
    }
    this.IsFormulaBarFocused = false;
    this.ShowFormulaAutocomplete = false;
    this.FormulaAutocompleteSuggestions = [];
    if (!this.CanEdit) {
      this.clearFormulaPointingState();
      return;
    }
    const hasCrossSheetDraft =
      this.FormulaEditOriginSheetID !== null &&
      this.FormulaEditOriginSheetID !== this.ActiveSheet.SheetID;
    if (hasCrossSheetDraft || this.FormulaBarInput !== this.getExpectedFormulaBarValueForActiveCell()) {
      this.commitFormulaBarInternal({ blurAndFocusGrid: false, rowDelta: 0, colDelta: 0 });
    } else {
      this.clearFormulaPointingState();
      this.cdr.markForCheck();
    }
  }

  public IsCellInFormulaPointedRange(rowIndex: number, colIndex: number): boolean {
    const range = this.FormulaPointedRange;
    if (!range || range.SheetID !== this.ActiveSheet.SheetID) {
      return false;
    }
    return (
      rowIndex >= range.MinRow &&
      rowIndex <= range.MaxRow &&
      colIndex >= range.MinCol &&
      colIndex <= range.MaxCol
    );
  }

  public IsFormulaPointingActive(): boolean {
    const ctx = this.getActiveFormulaEditorContext();
    if (!ctx) {
      return false;
    }
    return IsFormulaPointingTriggerPosition(
      ctx.draftText,
      ctx.selectionStart,
      ctx.selectionEnd,
      this.activeFormulaPickedSpan,
    );
  }

  public OnWorksheetTabMouseDown(sheetId: string, event: MouseEvent): void {
    if (sheetId === this.ActiveSheet.SheetID || !this.CanEdit) {
      return;
    }
    if (this.IsFormulaPointingActive()) {
      event.preventDefault();
    }
  }

  private commitInlineCellEditInternal(options: {
    rowDelta: number;
    colDelta: number;
    focusGrid: boolean;
  }): void {
    if (!this.InlineEditingAddress || !this.CanEdit) return;
    const origin = this.consumeFormulaEditOrigin();
    const targetAddr = origin?.address ?? this.InlineEditingAddress;
    const finalValue = AutoCloseFormulaParentheses(this.InlineEditValue);

    this.suppressNextInlineBlur = true;
    this.InlineEditingAddress = null;
    this.clearFormulaPointingState();
    this.restoreFormulaEditOriginSelection(origin);
    this.FormulaBarInput = finalValue;
    this.writeCellAndBroadcast(targetAddr, finalValue);

    if (options.rowDelta !== 0 || options.colDelta !== 0) {
      this.MoveActiveCell(options.rowDelta, options.colDelta, false);
    }
    if (options.focusGrid) {
      this.focusGridContainer();
    }
    this.suppressNextInlineBlur = false;
    this.cdr.markForCheck();
  }

  private commitFormulaBarInternal(options: {
    blurAndFocusGrid: boolean;
    rowDelta: number;
    colDelta: number;
  }): void {
    if (!this.CanEdit) return;
    const origin = this.consumeFormulaEditOrigin();
    const targetAddr = origin?.address ?? this.ActiveCellAddress;
    const finalValue = AutoCloseFormulaParentheses(this.FormulaBarInput);

    this.suppressNextInlineBlur = this.InlineEditingAddress !== null;
    this.InlineEditingAddress = null;
    this.ShowFormulaAutocomplete = false;
    this.FormulaAutocompleteSuggestions = [];
    this.clearFormulaPointingState();
    this.restoreFormulaEditOriginSelection(origin);
    this.writeCellAndBroadcast(targetAddr, finalValue);

    if (options.blurAndFocusGrid) {
      this.blurFormulaBarInputSafely();
    }
    if (options.rowDelta !== 0 || options.colDelta !== 0) {
      this.MoveActiveCell(options.rowDelta, options.colDelta, false);
    }
    if (options.blurAndFocusGrid) {
      this.focusGridContainer();
    }
    this.suppressNextInlineBlur = false;
    this.cdr.markForCheck();
  }

  private blurFormulaBarInputSafely(): void {
    const inputEl = this.getFormulaBarInputElement();
    this.IsFormulaBarFocused = false;
    if (!inputEl || typeof inputEl.blur !== 'function') {
      return;
    }
    this.suppressNextFormulaBarBlur = true;
    try {
      inputEl.blur();
    } finally {
      this.suppressNextFormulaBarBlur = false;
    }
  }

  private captureFormulaEditOrigin(
    sheetID: string,
    address: string,
    rowIndex: number,
    colIndex: number,
  ): void {
    this.FormulaEditOriginSheetID = sheetID;
    this.FormulaEditOriginAddress = address;
    this.formulaEditOriginRowIndex = rowIndex;
    this.formulaEditOriginColIndex = colIndex;
  }

  private consumeFormulaEditOrigin(): {
    sheetID: string;
    address: string;
    rowIndex: number;
    colIndex: number;
  } | null {
    if (!this.FormulaEditOriginSheetID || !this.FormulaEditOriginAddress) {
      return null;
    }
    const origin = {
      sheetID: this.FormulaEditOriginSheetID,
      address: this.FormulaEditOriginAddress,
      rowIndex: this.formulaEditOriginRowIndex ?? this.ActiveRowIndex,
      colIndex: this.formulaEditOriginColIndex ?? this.ActiveColumnIndex,
    };
    this.FormulaEditOriginSheetID = null;
    this.FormulaEditOriginAddress = null;
    this.formulaEditOriginRowIndex = null;
    this.formulaEditOriginColIndex = null;
    return origin;
  }

  private restoreFormulaEditOriginSelection(
    origin: { sheetID: string; address: string; rowIndex: number; colIndex: number } | null,
  ): void {
    if (!origin) return;
    if (this.Workbook.ActiveSheetID !== origin.sheetID) {
      this.Workbook.ActiveSheetID = origin.sheetID;
    }
    this.ActiveRowIndex = origin.rowIndex;
    this.ActiveColumnIndex = origin.colIndex;
    this.DragAnchorAddress = origin.address;
    this.SelectedRange = origin.address;
    this.SelectedRanges = [origin.address];
  }

  private clearFormulaPointingState(): void {
    this.activeFormulaEditorSource = null;
    this.activeFormulaPickedSpan = null;
    this.FormulaPointedRange = null;
    this.isDraggingFormulaReference = false;
    this.formulaDragAnchorCoords = null;
    this.lastFormulaHoverCoords = null;
    this.suppressNextCellClickForFormulaPointing = false;
    this.FormulaEditOriginSheetID = null;
    this.FormulaEditOriginAddress = null;
    this.formulaEditOriginRowIndex = null;
    this.formulaEditOriginColIndex = null;
  }

  private getFormulaBarInputElement(): HTMLInputElement | null {
    return (
      this.formulaBarInputRef?.nativeElement ??
      (this.hostElementRef?.nativeElement?.querySelector?.(
        '[data-testid="sheet-formula-input"]',
      ) as HTMLInputElement | null) ??
      null
    );
  }

  private getInlineCellInputElement(): HTMLInputElement | null {
    return (
      this.inlineCellInputRef?.nativeElement ??
      (this.hostElementRef?.nativeElement?.querySelector?.(
        '[data-testid="sheet-inline-cell-input"]',
      ) as HTMLInputElement | null) ??
      null
    );
  }

  private getActiveFormulaEditorContext(): {
    source: 'inline' | 'formula-bar';
    inputEl: HTMLInputElement | null;
    draftText: string;
    selectionStart: number;
    selectionEnd: number;
  } | null {
    if (!this.CanEdit || this.WorkspaceMode !== 'grid') {
      return null;
    }
    const formulaEl = this.getFormulaBarInputElement();
    const inlineEl = this.getInlineCellInputElement();
    const activeEl = typeof document !== 'undefined' ? document.activeElement : null;

    let source: 'inline' | 'formula-bar' | null = null;
    if (formulaEl && activeEl === formulaEl) {
      source = 'formula-bar';
    } else if (inlineEl && activeEl === inlineEl) {
      source = 'inline';
    } else if (this.activeFormulaEditorSource === 'formula-bar' && this.IsFormulaBarFocused) {
      source = 'formula-bar';
    } else if (this.InlineEditingAddress) {
      source = 'inline';
    } else if (this.IsFormulaBarFocused) {
      source = 'formula-bar';
    }
    if (!source) {
      return null;
    }

    const inputEl = source === 'inline' ? inlineEl : formulaEl;
    const draftText = source === 'inline' ? this.InlineEditValue : this.FormulaBarInput;
    const hasSyncedDomSelection =
      inputEl !== null && inputEl.value === draftText && inputEl.selectionStart !== null;
    const selectionStart = hasSyncedDomSelection ? (inputEl.selectionStart as number) : draftText.length;
    const selectionEnd = hasSyncedDomSelection
      ? (inputEl.selectionEnd ?? selectionStart)
      : draftText.length;

    return { source, inputEl, draftText, selectionStart, selectionEnd };
  }

  private tryBeginFormulaReferencePointing(
    rowIndex: number,
    colIndex: number,
    event?: MouseEvent,
  ): boolean {
    const ctx = this.getActiveFormulaEditorContext();
    if (!ctx) {
      return false;
    }
    const canPoint = IsFormulaPointingTriggerPosition(
      ctx.draftText,
      ctx.selectionStart,
      ctx.selectionEnd,
      this.activeFormulaPickedSpan,
    );
    if (!canPoint) {
      return false;
    }

    event?.preventDefault();
    event?.stopPropagation();
    if (!this.FormulaEditOriginSheetID) {
      this.captureFormulaEditOrigin(
        this.ActiveSheet.SheetID,
        this.InlineEditingAddress ?? this.ActiveCellAddress,
        this.ActiveRowIndex,
        this.ActiveColumnIndex,
      );
    }

    const anchor: FormulaCellCoords = { Row: rowIndex, Col: colIndex };
    this.isDraggingFormulaReference = true;
    this.formulaDragAnchorCoords = anchor;
    this.lastFormulaHoverCoords = anchor;
    this.suppressNextCellClickForFormulaPointing = true;
    this.ShowFormulaAutocomplete = false;
    this.FormulaAutocompleteSuggestions = [];

    this.applyFormulaPointedRange(ctx, anchor, anchor);
    return true;
  }

  private updateFormulaReferenceDrag(rowIndex: number, colIndex: number): void {
    const anchor = this.formulaDragAnchorCoords;
    if (!anchor) return;
    if (
      this.lastFormulaHoverCoords &&
      this.lastFormulaHoverCoords.Row === rowIndex &&
      this.lastFormulaHoverCoords.Col === colIndex
    ) {
      return;
    }
    const ctx = this.getActiveFormulaEditorContext();
    if (!ctx) return;
    const target: FormulaCellCoords = { Row: rowIndex, Col: colIndex };
    this.lastFormulaHoverCoords = target;
    this.applyFormulaPointedRange(ctx, anchor, target);
  }

  private applyFormulaPointedRange(
    ctx: {
      source: 'inline' | 'formula-bar';
      inputEl: HTMLInputElement | null;
      draftText: string;
      selectionStart: number;
      selectionEnd: number;
    },
    anchor: FormulaCellCoords,
    target: FormulaCellCoords,
  ): void {
    const crossSheetName =
      this.FormulaEditOriginSheetID && this.ActiveSheet.SheetID !== this.FormulaEditOriginSheetID
        ? this.ActiveSheet.Name
        : null;
    const inserted = InsertOrReplaceFormulaReference({
      Formula: ctx.draftText,
      SelectionStart: ctx.selectionStart,
      SelectionEnd: ctx.selectionEnd,
      ActivePickedSpan: this.activeFormulaPickedSpan,
      Anchor: anchor,
      Target: target,
      CrossSheetName: crossSheetName,
    });

    this.activeFormulaPickedSpan = inserted.TokenSpan;
    this.FormulaPointedRange = BuildPointedRangeHighlight(this.ActiveSheet.SheetID, anchor, target);
    this.syncFormulaEditorValueAndCaret(ctx.inputEl, inserted.Formula, inserted.CaretPosition);
    this.cdr.markForCheck();
  }

  private finishFormulaReferenceDrag(): void {
    this.isDraggingFormulaReference = false;
    this.formulaDragAnchorCoords = null;
    this.lastFormulaHoverCoords = null;
    const ctx = this.getActiveFormulaEditorContext();
    if (ctx?.inputEl && this.activeFormulaPickedSpan) {
      const caret = Math.min(this.activeFormulaPickedSpan.End, ctx.draftText.length);
      this.keepFormulaEditorFocusedAtCaret(ctx.inputEl, ctx.draftText, caret);
    }
    this.cdr.markForCheck();
  }

  private cycleFormulaAbsoluteReferenceAtCaret(): void {
    const ctx = this.getActiveFormulaEditorContext();
    if (!ctx) return;
    const cycled = CycleFormulaReferenceAbsoluteAtCaret(ctx.draftText, ctx.selectionEnd);
    if (!cycled.Changed) return;
    if (this.activeFormulaPickedSpan) {
      this.activeFormulaPickedSpan = cycled.TokenSpan;
    }
    this.syncFormulaEditorValueAndCaret(ctx.inputEl, cycled.Formula, cycled.CaretPosition);
    this.cdr.markForCheck();
  }

  private syncFormulaEditorValueAndCaret(
    inputEl: HTMLInputElement | null,
    nextFormula: string,
    caretPosition: number,
  ): void {
    this.FormulaBarInput = nextFormula;
    if (this.InlineEditingAddress !== null) {
      this.InlineEditValue = nextFormula;
    }
    if (inputEl) {
      inputEl.value = nextFormula;
      this.keepFormulaEditorFocusedAtCaret(inputEl, nextFormula, caretPosition);
    }
  }

  private keepFormulaEditorFocusedAtCaret(
    inputEl: HTMLInputElement,
    expectedValue: string,
    caretPosition: number,
  ): void {
    if (typeof document !== 'undefined' && document.activeElement !== inputEl) {
      inputEl.focus({ preventScroll: true });
    }
    if (typeof inputEl.setSelectionRange === 'function') {
      inputEl.setSelectionRange(caretPosition, caretPosition);
      queueMicrotask(() => {
        if (
          !this.isComponentDestroyed &&
          inputEl.value === expectedValue &&
          (typeof document === 'undefined' || document.activeElement === inputEl)
        ) {
          inputEl.setSelectionRange(caretPosition, caretPosition);
        }
      });
    }
  }

  private writeCellAndBroadcast(address: string, rawInput: string): void {
    const sheet = this.ActiveSheet;
    const prevRowCount = sheet.Rows.length;
    const prevColCount = sheet.Columns.length;
    const input = ParseSpreadsheetScalarInput(rawInput, sheet.Cells[address]?.Style);

    let updatedCell: SpreadsheetCellSpec;
    try {
      updatedCell = SpreadsheetEngine.Instance.SetCell(
        this.Workbook,
        sheet.SheetID,
        address,
        {
          ...input,
          Style: sheet.Cells[address]?.Style,
        },
        true,
        this.buildCellEditContext(),
      );
    } catch (err) {
      this.StatusBannerMessage =
        err instanceof Error ? err.message : `Cell ${address} is protected and cannot be edited.`;
      this.syncFormulaBarFromActiveCell();
      this.cdr.markForCheck();
      return;
    }

    if (input.Formula && SpreadsheetEngine.Instance.ParseMjCustomFunctionFormula(input.Formula)) {
      void this.RefreshAllLiveData(true);
    }

    const structureExpanded =
      sheet.Rows.length !== prevRowCount || sheet.Columns.length !== prevColCount;
    if (updatedCell && this.CollaborationSession) {
      this.withLocalSessionSync(() => {
        if (structureExpanded) {
          this.CollaborationSession?.UpdateWorksheetStructure(sheet, this.Workbook);
        }
        this.CollaborationSession?.UpdateSpreadsheetCell(sheet.SheetID, updatedCell, this.Workbook);
      });
    }
    this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
    this.syncFormulaBarFromActiveCell();
    this.cdr.markForCheck();
  }

  private syncFormulaBarFromActiveCell(): void {
    const cell = this.ActiveCellSpec;
    if (!cell) {
      this.FormulaBarInput = '';
      return;
    }
    if (cell.Formula) {
      this.FormulaBarInput = cell.Formula;
    } else if (cell.RawValue !== null && cell.RawValue !== undefined) {
      this.FormulaBarInput = String(cell.RawValue);
    } else {
      this.FormulaBarInput = '';
    }
  }

  // ---------------------------------------------------------------------------
  // Formatting, Structural Edits (Insert Row/Col), Sorting & Freeze Header
  // ---------------------------------------------------------------------------

  public ToggleActiveCellBold(): void {
    if (!this.CanEdit) return;
    const addr = this.ActiveCellAddress;
    const existing = this.ActiveSheet.Cells[addr];
    const nextBold = !existing?.Style?.Bold;
    try {
      const updated = SpreadsheetEngine.Instance.SetCell(
        this.Workbook,
        this.ActiveSheet.SheetID,
        addr,
        {
          Value: existing?.RawValue ?? null,
          Formula: existing?.Formula ?? null,
          Style: {
            ...existing?.Style,
            Bold: nextBold,
          },
        },
        true,
        this.buildCellEditContext(),
      );
      if (updated) {
        this.CollaborationSession?.UpdateSpreadsheetCell(
          this.ActiveSheet.SheetID,
          updated,
          this.Workbook,
        );
      }
      this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
    } catch (err) {
      this.notifyError(
        err instanceof Error ? err.message : `Cell ${addr} is protected and cannot be formatted.`,
      );
    }
    this.cdr.markForCheck();
  }

  public ApplyActiveCellFormat(formatType: SpreadsheetCellFormatType): void {
    if (!this.CanEdit) return;
    const addr = this.ActiveCellAddress;
    const existing = this.ActiveSheet.Cells[addr];
    const pattern = SpreadsheetEngine.Instance.DefaultPatternForFormatType(formatType);
    try {
      const updated = SpreadsheetEngine.Instance.SetCell(
        this.Workbook,
        this.ActiveSheet.SheetID,
        addr,
        {
          Value: existing?.RawValue ?? null,
          Formula: existing?.Formula ?? null,
          Style: {
            ...existing?.Style,
            FormatType: formatType,
            NumberFormatPattern: pattern,
          },
        },
        true,
        this.buildCellEditContext(),
      );
      if (updated) {
        this.CollaborationSession?.UpdateSpreadsheetCell(
          this.ActiveSheet.SheetID,
          updated,
          this.Workbook,
        );
      }
      this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
    } catch (err) {
      this.notifyError(
        err instanceof Error ? err.message : `Cell ${addr} is protected and cannot be formatted.`,
      );
    }
    this.cdr.markForCheck();
  }

  public InsertRowAtActive(): void {
    this.insertRowsAt('above', 1, this.ActiveRowIndex);
  }

  public InsertColumnAtActive(): void {
    this.insertColsAt('left', 1, this.ActiveColumnIndex);
  }

  public SortActiveColumn(direction: 'asc' | 'desc'): void {
    if (!this.CanEdit) return;
    try {
      const before = this.snapshotWorkbookCells();
      SpreadsheetEngine.Instance.SortWorksheet(
        this.Workbook,
        this.ActiveSheet.SheetID,
        {
          ColumnLetter: this.ActiveColumnLetter,
          Direction: direction,
          HeaderRows: 1,
        },
        this.buildCellEditContext(),
      );
      this.withLocalSessionSync(() => {
        this.CollaborationSession?.UpdateWorkbookMetadata(this.Workbook);
        this.syncWorkbookCellDiffsToSession(before, true);
      });
      this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
    } catch (err) {
      this.notifyError(
        err instanceof Error ? err.message : 'Sort blocked by a protected cell range.',
      );
    }
    this.cdr.markForCheck();
  }

  public ToggleFreezeHeaderRow(): void {
    if (!this.CanEdit) return;
    this.ActiveSheet.FrozenRows = (this.ActiveSheet.FrozenRows ?? 0) > 0 ? 0 : 1;
    this.CollaborationSession?.UpdateWorksheetStructure(this.ActiveSheet, this.Workbook);
    this.cdr.markForCheck();
  }

  public OpenCommandPalette(): void {
    this.ShowMoreToolsMenu = false;
    this.ShowFreezePanesMenu = false;
    this.ShowCommandPalette = true;
    this.cdr.markForCheck();
  }

  public get SheetsCommandPaletteItems(): ArtifactCommandPaletteItem[] {
    const items: ArtifactCommandPaletteItem[] = [
      {
        Id: 'freeze-top-row',
        Label: 'Freeze Top Row (Row 1)',
        Category: 'Freeze',
        Icon: 'fa-snowflake',
        Disabled: !this.CanEdit,
      },
      {
        Id: 'freeze-first-col',
        Label: 'Freeze First Column (Col A)',
        Category: 'Freeze',
        Icon: 'fa-snowflake',
        Disabled: !this.CanEdit,
      },
      {
        Id: 'freeze-active-cell',
        Label: `Freeze Panes up to ${this.ActiveCellAddress}`,
        Category: 'Freeze',
        Icon: 'fa-snowflake',
        Disabled: !this.CanEdit,
      },
      {
        Id: 'unfreeze-panes',
        Label: 'Unfreeze Panes',
        Category: 'Freeze',
        Icon: 'fa-border-none',
        Disabled: !this.CanEdit,
      },
      {
        Id: 'toggle-protect',
        Label: this.IsSelectedRangeProtected
          ? `Unprotect Range (${this.SelectedRange})`
          : `Protect Selected Range (${this.SelectedRange})`,
        Category: 'Permissions',
        Icon: this.IsSelectedRangeProtected ? 'fa-lock-open' : 'fa-lock',
        Disabled: !this.CanEdit,
      },
      {
        Id: 'comments',
        Label: `Toggle Cell Comments (${this.OpenThreadCount})`,
        Category: 'Review',
        Icon: 'fa-comments',
      },
    ];

    for (const item of this.AllToolbarItems) {
      items.push({
        Id: `tb:${item.Key}`,
        Label: item.Label,
        Category: item.Category,
        Icon: item.Icon,
        Description: item.Description,
        Active: item.Active,
        Disabled: item.Disabled,
      });
    }
    return items;
  }

  public ExecuteSheetPaletteCommand(commandId: string): void {
    if (commandId === 'freeze-top-row') {
      this.FreezeTopRow();
      return;
    }
    if (commandId === 'freeze-first-col') {
      this.FreezeFirstColumn();
      return;
    }
    if (commandId === 'freeze-active-cell') {
      this.FreezeToActiveCell();
      return;
    }
    if (commandId === 'unfreeze-panes') {
      this.UnfreezePanes();
      return;
    }
    if (commandId === 'toggle-protect') {
      this.ToggleSelectedRangeProtection();
      return;
    }
    if (commandId === 'comments') {
      this.ToggleCommentsDrawer();
      return;
    }
    if (commandId.startsWith('tb:')) {
      const key = commandId.slice(3) as SheetsToolbarItemKey;
      const found = this.AllToolbarItems.find((i) => i.Key === key);
      if (found) {
        this.ExecuteToolbarItem(found, false);
      }
    }
  }

  public ToggleFreezePanesMenu(): void {
    this.ShowFreezePanesMenu = !this.ShowFreezePanesMenu;
    this.cdr.markForCheck();
  }

  public FreezeTopRow(): void {
    this.ShowFreezePanesMenu = false;
    if (!this.CanEdit) return;
    this.ActiveSheet.FrozenRows = 1;
    this.CollaborationSession?.UpdateWorksheetStructure(this.ActiveSheet, this.Workbook);
    this.cdr.markForCheck();
  }

  public FreezeFirstColumn(): void {
    this.ShowFreezePanesMenu = false;
    if (!this.CanEdit) return;
    this.ActiveSheet.FrozenColumns = 1;
    this.CollaborationSession?.UpdateWorksheetStructure(this.ActiveSheet, this.Workbook);
    this.cdr.markForCheck();
  }

  public FreezeToActiveCell(): void {
    this.ShowFreezePanesMenu = false;
    if (!this.CanEdit) return;
    this.ActiveSheet.FrozenRows = Math.max(1, this.ActiveRowIndex - 1);
    this.ActiveSheet.FrozenColumns = Math.max(0, this.ActiveColumnIndex - 1);
    this.CollaborationSession?.UpdateWorksheetStructure(this.ActiveSheet, this.Workbook);
    this.cdr.markForCheck();
  }

  public UnfreezePanes(): void {
    this.ShowFreezePanesMenu = false;
    if (!this.CanEdit) return;
    this.ActiveSheet.FrozenRows = 0;
    this.ActiveSheet.FrozenColumns = 0;
    this.CollaborationSession?.UpdateWorksheetStructure(this.ActiveSheet, this.Workbook);
    this.cdr.markForCheck();
  }

  public OnFormulaBarInputChange(val: string): void {
    if (this.InlineEditingAddress !== null) {
      this.InlineEditValue = val;
    }
    this.activeFormulaPickedSpan = null;
    this.FormulaPointedRange = null;
    const trimmed = (val ?? '').trimStart();
    if (!trimmed.startsWith('=')) {
      this.ShowFormulaAutocomplete = false;
      this.FormulaAutocompleteSuggestions = [];
      return;
    }
    const tokenMatch = /(?:=|[(,+\-*/:])\s*(MJ\.[A-Za-z0-9_]*|[A-Za-z][A-Za-z0-9_.]*)$/i.exec(trimmed);
    if (!tokenMatch) {
      this.ShowFormulaAutocomplete = false;
      this.FormulaAutocompleteSuggestions = [];
      return;
    }
    const prefix = tokenMatch[1].toUpperCase();
    const matches = SPREADSHEET_FORMULA_CATALOG.filter((f) => f.Name.startsWith(prefix)).slice(0, 7);
    this.FormulaAutocompleteSuggestions = matches;
    this.FormulaAutocompleteSelectedIndex = 0;
    this.ShowFormulaAutocomplete = matches.length > 0;
    this.cdr.markForCheck();
  }

  public OnFormulaBarKeyDown(event: KeyboardEvent): void {
    const autocompleteOpen =
      this.ShowFormulaAutocomplete && this.FormulaAutocompleteSuggestions.length > 0;

    if (autocompleteOpen) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        this.FormulaAutocompleteSelectedIndex =
          (this.FormulaAutocompleteSelectedIndex + 1) % this.FormulaAutocompleteSuggestions.length;
        this.cdr.markForCheck();
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        const len = this.FormulaAutocompleteSuggestions.length;
        this.FormulaAutocompleteSelectedIndex = (this.FormulaAutocompleteSelectedIndex - 1 + len) % len;
        this.cdr.markForCheck();
        return;
      }
      if (event.key === 'Tab') {
        event.preventDefault();
        const chosen = this.FormulaAutocompleteSuggestions[this.FormulaAutocompleteSelectedIndex];
        if (chosen) {
          this.ApplyFormulaAutocomplete(chosen);
        }
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        this.ShowFormulaAutocomplete = false;
        this.cdr.markForCheck();
        return;
      }
    }

    if (event.key === 'Enter') {
      this.CommitFormulaBarInput(event);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.CancelFormulaBarEdit();
      return;
    }
    if (event.key === 'Tab') {
      event.preventDefault();
      event.stopPropagation();
      this.commitFormulaBarInternal({
        blurAndFocusGrid: true,
        rowDelta: 0,
        colDelta: event.shiftKey ? -1 : 1,
      });
      return;
    }
    if (event.key === 'F4' && this.FormulaBarInput.trimStart().startsWith('=')) {
      event.preventDefault();
      event.stopPropagation();
      this.cycleFormulaAbsoluteReferenceAtCaret();
    }
  }

  public ApplyFormulaAutocomplete(item: SpreadsheetFormulaSuggestion): void {
    const current = this.FormulaBarInput ?? '';
    const tokenStart = findTrailingFormulaIdentifierStart(current);
    const replaced = tokenStart >= 0 ? `${current.slice(0, tokenStart)}${item.Name}(` : current;
    const nextValue = replaced.startsWith('=') ? replaced : `=${item.Name}(`;
    this.FormulaBarInput = nextValue;
    if (this.InlineEditingAddress !== null) {
      this.InlineEditValue = nextValue;
    }
    this.activeFormulaPickedSpan = null;
    this.ShowFormulaAutocomplete = false;
    this.FormulaAutocompleteSuggestions = [];
    const formulaEl = this.getFormulaBarInputElement();
    if (formulaEl && (this.IsFormulaBarFocused || (typeof document !== 'undefined' && document.activeElement === formulaEl))) {
      formulaEl.value = nextValue;
      this.keepFormulaEditorFocusedAtCaret(formulaEl, nextValue, nextValue.length);
    }
    this.cdr.markForCheck();
  }

  // ---------------------------------------------------------------------------
  // Worksheet Tabs Management
  // ---------------------------------------------------------------------------

  public SelectWorksheet(sheetId: string): void {
    this.freshnessIndex = 0;
    this.ClearFrozenDriftComparisons();
    if (this.Workbook.ActiveSheetID !== sheetId && this.CanEdit && this.IsFormulaPointingActive()) {
      this.switchWorksheetDuringFormulaPointing(sheetId);
      return;
    }
    if (this.Workbook.ActiveSheetID !== sheetId) {
      this.FlushPendingEdits();
    }
    this.Workbook.ActiveSheetID = sheetId;
    this.ActiveRowIndex = 1;
    this.ActiveColumnIndex = 1;
    this.SelectedRange = 'A1';
    this.SelectedRanges = ['A1'];
    this.syncFormulaBarFromActiveCell();
    this.SelectionChanged.emit({
      domain: 'spreadsheet',
      sheet: this.ActiveSheet?.Name,
      range: this.SelectedRange,
    });
    this.cdr.markForCheck();
  }

  private switchWorksheetDuringFormulaPointing(sheetId: string): void {
    const ctx = this.getActiveFormulaEditorContext();
    if (!ctx) return;
    if (!this.FormulaEditOriginSheetID) {
      this.captureFormulaEditOrigin(
        this.ActiveSheet.SheetID,
        this.InlineEditingAddress ?? this.ActiveCellAddress,
        this.ActiveRowIndex,
        this.ActiveColumnIndex,
      );
    }
    this.isSwitchingSheetForFormulaPointing = true;
    this.suppressNextInlineBlur = true;
    try {
      this.Workbook.ActiveSheetID = sheetId;
      this.FormulaPointedRange = null;
      this.FormulaBarInput = ctx.draftText;
      if (ctx.source === 'inline') {
        this.InlineEditingAddress = null;
        this.activeFormulaEditorSource = 'formula-bar';
        this.IsFormulaBarFocused = true;
      }
      this.cdr.detectChanges();
      const formulaEl = this.getFormulaBarInputElement();
      if (formulaEl) {
        formulaEl.value = ctx.draftText;
        this.keepFormulaEditorFocusedAtCaret(formulaEl, ctx.draftText, ctx.selectionEnd);
      }
    } finally {
      this.suppressNextInlineBlur = false;
      this.isSwitchingSheetForFormulaPointing = false;
    }
  }

  public AddNewWorksheetTab(): void {
    if (!this.CanEdit) return;
    const nextIdx = this.Workbook.Worksheets.length + 1;
    const created = SpreadsheetEngine.Instance.AddWorksheet(this.Workbook, `Sheet ${nextIdx}`);
    this.Workbook.ActiveSheetID = created.SheetID;
    this.CollaborationSession?.UpdateWorksheetStructure(created, this.Workbook);
    this.CollaborationSession?.UpdateWorkbookMetadata(this.Workbook);
    this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
    this.cdr.markForCheck();
  }

  public GetWorksheetDeleteBlockedReason(sheet: WorksheetSpec): string | null {
    return this.findProtectedReasonForSheet(sheet);
  }

  public DeleteWorksheetTab(sheetId: string, event: MouseEvent): void {
    event.stopPropagation();
    this.deleteWorksheetById(sheetId);
  }

  public OnWorkbookTitleChanged(nextTitle: string): void {
    if (!this.CanEdit) return;
    this.Workbook.Title = nextTitle;
    this.CollaborationSession?.UpdateWorkbookMetadata(this.Workbook);
  }

  // ---------------------------------------------------------------------------
  // Live MJ Tables, =MJ.QUERY / =MJ.VIEW & O5 Freeze Workflow (§ 6.3, Accept #2)
  // ---------------------------------------------------------------------------

  public OpenAddLiveTableModal(): void {
    this.editingCalculatedColumns = [];
    this.EditingLiveTableID = null;
    this.NewLiveTableAnchorCell = this.ActiveCellAddress;
    this.NewLiveTableViewID = '';
    this.NewLiveTableViewName = '';
    this.ShowAddLiveTableModal = true;
    void this.loadSavedViewsForLiveTable();
    this.cdr.markForCheck();
  }

  public OnLiveTableSavedViewSelected(viewId: string): void {
    this.NewLiveTableViewID = viewId || '';
    const matched = this.AvailableSavedViewsForLiveTable.find((v) => UUIDsEqual(v.ID, viewId));
    if (matched) {
      this.NewLiveTableViewName = matched.Name;
      this.NewLiveTableEntityName = matched.Entity;
      this.NewLiveTableTitle = matched.Name;
    } else {
      this.NewLiveTableViewName = '';
    }
    this.cdr.markForCheck();
  }

  private async loadSavedViewsForLiveTable(): Promise<void> {
    const md = this.getSafeProvider();
    const user = this.resolveCurrentUser();
    if (!md || !user) return;
    try {
      const rv = RunView.FromMetadataProvider(md);
      const res = await rv.RunView<{ ID: string; Name: string; Entity?: string }>(
        {
          EntityName: 'MJ: User Views',
          Fields: ['ID', 'Name', 'Entity'],
          OrderBy: 'Name',
          MaxRows: 150,
          ResultType: 'simple',
        },
        user,
      );
      if (res.Success && res.Results) {
        this.AvailableSavedViewsForLiveTable = res.Results.filter((r) => Boolean(r.ID && r.Name)).map((r) => ({
          ID: r.ID,
          Name: r.Name,
          Entity: r.Entity || '',
        }));
        this.cdr.markForCheck();
      }
    } catch (err) {
      LogError(err);
    }
  }

  public CancelLiveTableModal(): void {
    this.ShowAddLiveTableModal = false;
    this.EditingLiveTableID = null;
    this.cdr.markForCheck();
  }

  public async ConfirmAddLiveTable(): Promise<void> {
    if (!this.CanEdit) return;
    const anchorStr = this.NewLiveTableAnchorCell.trim() || 'A1';
    const anchorParsed = ParseCellAddress(anchorStr);
    if (!anchorParsed) {
      this.notifyError('Enter a valid A1 anchor cell.');
      return;
    }
    const anchorReason = this.findProtectedReasonInRange(
      this.ActiveSheet,
      anchorParsed.row,
      anchorParsed.row,
      anchorParsed.col,
      anchorParsed.col,
    );
    if (anchorReason) {
      this.notifyError(anchorReason);
      return;
    }

    const editingId = this.EditingLiveTableID;
    const existingIdx = editingId
      ? (this.ActiveSheet.LiveTables ?? []).findIndex((t) => UUIDsEqual(t.TableID, editingId))
      : -1;
    const existingTable = existingIdx >= 0 ? this.ActiveSheet.LiveTables?.[existingIdx] : undefined;
    if (existingTable) {
      const existingBounds = this.parseRangeBounds(this.computeLiveTableRangeA1(existingTable));
      if (existingBounds) {
        const existingReason = this.findProtectedReasonInRange(
          this.ActiveSheet,
          existingBounds.minR,
          existingBounds.maxR,
          existingBounds.minC,
          existingBounds.maxC,
        );
        if (existingReason) {
          this.notifyError(existingReason);
          return;
        }
      }
    }

    const [first, ...remaining] = existingTable ? this.editingCalculatedColumns : [];
    const calcCols: SpreadsheetCalculatedColumnSpec[] = remaining;
    if (this.NewLiveTableCalcHeader.trim() && this.NewLiveTableCalcFormula.trim()) {
      calcCols.unshift({
        ...(first ?? { FormatType: 'currency' }),
        Header: this.NewLiveTableCalcHeader.trim(),
        FormulaTemplate: this.NewLiveTableCalcFormula.trim(),
      });
    }

    if (!this.ActiveSheet.LiveTables) {
      this.ActiveSheet.LiveTables = [];
    }

    const queryName = this.NewLiveTableSourceType === 'SavedQuery' ? this.NewLiveTableQueryName.trim() || undefined : undefined;
    const sameQuery = this.NewLiveTableSourceType === 'SavedQuery' && existingTable?.SourceType === 'SavedQuery' &&
      (existingTable.QueryName?.trim() || undefined) === queryName;
    const tableSpec: SpreadsheetLiveTableSpec = {
      ...(existingTable ? StripViewerExecutionStateFromLiveTable(existingTable) : {}),
      TableID: existingTable?.TableID ?? `tbl-${Date.now()}`,
      Title: this.NewLiveTableTitle.trim() || 'MJ Live Table',
      SourceType: this.NewLiveTableSourceType,
      EntityName:
        this.NewLiveTableSourceType === 'EntityView'
          ? this.NewLiveTableEntityName.trim()
          : undefined,
      ViewID:
        this.NewLiveTableSourceType === 'EntityView' && this.NewLiveTableViewID.trim()
          ? this.NewLiveTableViewID.trim()
          : undefined,
      ViewName:
        this.NewLiveTableSourceType === 'EntityView' && this.NewLiveTableViewName.trim()
          ? this.NewLiveTableViewName.trim()
          : undefined,
      ExtraFilter:
        this.NewLiveTableSourceType === 'EntityView' && this.NewLiveTableExtraFilter.trim()
          ? this.NewLiveTableExtraFilter.trim()
          : undefined,
      QueryName: queryName,
      QueryID: sameQuery ? existingTable.QueryID : undefined,
      QueryParameters: sameQuery ? existingTable.QueryParameters : undefined,
      AnchorCell: anchorStr,
      IncludeHeaders: existingTable?.IncludeHeaders ?? true,
      Mode: existingTable?.Mode ?? 'Live',
      CalculatedColumns: calcCols,
    };

    const workbook = this.Workbook;
    const sheet = this.ActiveSheet;
    if (editingId && !existingTable) {
      this.notifyError('This live table was deleted. Reopen the configuration.');
      return;
    }
    this.ClearFrozenDriftComparisons();
    // A title-only edit needs no provider request or new materialization.
    const engine = SpreadsheetEngine.Instance;
    const titleOnly = existingTable && engine.LiveTableExecutionKey(tableSpec) === engine.LiveTableExecutionKey(existingTable);
    if (titleOnly) {
      existingTable.Title = tableSpec.Title;
    } else {
      try {
        await this.enqueueLiveRefresh(true, { Sheet: sheet, Previous: existingTable, Proposed: tableSpec });
      } catch (err) {
        this.notifyError(err instanceof Error ? err.message : 'Unable to update the live table.');
        return;
      }
      if (this.isComponentDestroyed || this.Workbook !== workbook || !sheet.LiveTables.includes(tableSpec)) return;
    }
    this.EditingLiveTableID = null;
    this.ShowAddLiveTableModal = false;
    this.withLocalSessionSync(() => this.CollaborationSession?.UpdateWorkbookMetadata(workbook));
    this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
    this.cdr.markForCheck();
  }

  public InsertMjQueryFormula(): void {
    if (!this.CanEdit) return;
    this.FormulaBarInput = '=MJ.QUERY("Renewals by Month", 2026)';
    this.CommitFormulaBarInput();
  }

  public InsertMjViewFormula(): void {
    if (!this.CanEdit) return;
    this.FormulaBarInput = '=MJ.VIEW("AI Agents", "Active Agents")';
    this.CommitFormulaBarInput();
  }

  private snapshotWorkbookCells(): Map<string, Record<string, string>> {
    const snapshots = new Map<string, Record<string, string>>();
    for (const ws of this.Workbook.Worksheets ?? []) {
      const sheetMap: Record<string, string> = {};
      for (const [addr, cell] of Object.entries(ws.Cells ?? {})) {
        sheetMap[addr] = JSON.stringify(cell);
      }
      snapshots.set(ws.SheetID, sheetMap);
    }
    return snapshots;
  }

  private syncWorkbookCellDiffsToSession(
    beforeSnapshots: Map<string, Record<string, string>>,
    syncStructure = false,
    skipProtectedRollback = false,
  ): void {
    if (!this.CanEdit || !this.CollaborationSession) {
      return;
    }
    for (const ws of this.Workbook.Worksheets ?? []) {
      const beforeMap = beforeSnapshots.get(ws.SheetID) ?? {};
      const currCells = ws.Cells ?? {};
      const updates: SpreadsheetCellSpec[] = [];
      const deletes: Array<{ rowId: string; colId: string }> = [];
      const activeCoordKeys = new Set<string>();
      const hasRules =
        !skipProtectedRollback && Array.isArray(ws.ProtectedRanges) && ws.ProtectedRanges.length > 0;

      for (const [addr, cell] of Object.entries(currCells)) {
        if (hasRules) {
          const parsed = ParseCellAddress(addr);
          if (
            parsed &&
            this.findProtectedReasonInRange(ws, parsed.row, parsed.row, parsed.col, parsed.col)
          ) {
            const prevJson = beforeMap[addr];
            if (prevJson) {
              const prevCell = SafeJSONParse<SpreadsheetCellSpec>(prevJson);
              if (prevCell) {
                currCells[addr] = prevCell;
              }
            } else {
              delete currCells[addr];
            }
            activeCoordKeys.add(`${cell.RowID}::${cell.ColumnID}`);
            continue;
          }
        }
        activeCoordKeys.add(`${cell.RowID}::${cell.ColumnID}`);
        const serialized = JSON.stringify(cell);
        if (beforeMap[addr] !== serialized) {
          updates.push(cell);
        }
      }

      const seenDeletes = new Set<string>();
      for (const [addr, prevJson] of Object.entries(beforeMap)) {
        const prevCell = SafeJSONParse<SpreadsheetCellSpec>(prevJson);
        if (
          prevCell?.RowID &&
          prevCell?.ColumnID &&
          !activeCoordKeys.has(`${prevCell.RowID}::${prevCell.ColumnID}`)
        ) {
          if (hasRules) {
            const parsed = ParseCellAddress(addr);
            if (
              parsed &&
              this.findProtectedReasonInRange(ws, parsed.row, parsed.row, parsed.col, parsed.col)
            ) {
              currCells[addr] = prevCell;
              continue;
            }
          }
          const coordKey = `${prevCell.RowID}::${prevCell.ColumnID}`;
          if (!seenDeletes.has(coordKey)) {
            seenDeletes.add(coordKey);
            deletes.push({ rowId: prevCell.RowID, colId: prevCell.ColumnID });
          }
        }
      }

      if (!updates.length && !deletes.length) continue;
      const projected = SpreadsheetEngine.Instance.SanitizeCellsForCollaborativeSync(this.Workbook, ws.SheetID, updates);
      const safeUpdates: SpreadsheetCellSpec[] = [];
      for (const cell of updates) {
        const safe = projected[cell.Address];
        if (safe) safeUpdates.push(safe);
        else deletes.push({ rowId: cell.RowID, colId: cell.ColumnID });
      }
      this.withLocalSessionSync(() => {
        this.CollaborationSession?.BatchUpdateSpreadsheetCells(ws.SheetID, safeUpdates, deletes, this.Workbook);
        if (syncStructure) this.CollaborationSession?.UpdateWorksheetStructure(ws, this.Workbook);
      });
    }
  }

  private refreshingWorkbook?: WorkbookSpec;
  private refreshPromise?: Promise<void>;
  private refreshGeneration = 0;
  private refreshingAllTables = false;
  private pendingFullRefreshRequested = false;
  private pendingBypassCache = false;
  private readonly pendingReplacements = new UUIDMap<NonNullable<RefreshLiveTablesOptions['Replacement']>>();

  public RefreshAllLiveData(bypassCache = false): Promise<void> {
    return this.enqueueLiveRefresh(bypassCache);
  }

  private enqueueLiveRefresh(bypassCache: boolean, replacement?: RefreshLiveTablesOptions['Replacement']): Promise<void> {
    const workbook = this.Workbook;
    if (this.isGuestSnapshotMode || !this.resolveCurrentUser()) return Promise.resolve();
    const active = this.refreshingWorkbook === workbook;
    if (!active) {
      this.pendingReplacements.Clear();
      this.refreshingAllTables = this.pendingFullRefreshRequested = false;
      this.pendingBypassCache = false;
    }
    // Concurrent ordinary reads share a full pass. A replacement supersedes only its own table.
    if (replacement) {
      this.refreshGeneration++;
      this.pendingReplacements.Set(replacement.Proposed.TableID, replacement);
    } else if (!this.refreshingAllTables || bypassCache) {
      this.refreshGeneration++;
      this.pendingFullRefreshRequested = true;
      this.pendingBypassCache ||= bypassCache;
    }
    if (active && this.refreshPromise) return this.refreshPromise;
    this.refreshingWorkbook = workbook;
    this.ClearFrozenDriftComparisons();
    this.IsRefreshingData = true;
    // Publish the promise before calling the provider, which may synchronously request a refresh.
    let complete!: () => void;
    let fail!: (reason: Error) => void;
    const promise = new Promise<void>((resolve, reject) => { complete = resolve; fail = reject; });
    this.refreshPromise = promise;
    void this.drainLiveRefreshes(workbook).then(complete, fail);
    return promise;
  }

  private async drainLiveRefreshes(workbook: WorkbookSpec): Promise<void> {
    try {
      while ((this.pendingFullRefreshRequested || this.pendingReplacements.Size) &&
          this.Workbook === workbook && !this.isComponentDestroyed) {
        const [replacement] = this.pendingFullRefreshRequested ? [] : this.pendingReplacements.Values();
        if (replacement) this.pendingReplacements.Delete(replacement.Proposed.TableID);
        this.refreshingAllTables = !replacement;
        const bypass = !!replacement || this.pendingBypassCache;
        this.pendingFullRefreshRequested = this.pendingBypassCache = false;
        const user = this.resolveCurrentUser();
        if (!user) return;
        const provider = this.ProviderToUse;
        const current = () => !this.isComponentDestroyed && this.Workbook === workbook &&
          this.refreshingWorkbook === workbook && provider === this.ProviderToUse &&
          (!!replacement || !this.pendingFullRefreshRequested) &&
          UUIDsEqual(user.ID, this.resolveCurrentUser()?.ID);
        try {
          this.cdr.markForCheck();
          if (this.workbookHasFrozenLiveTablesWithSnapshot(workbook)) {
            await this.verifyFrozenLiveTablesOnServer(workbook);
            if (!current()) continue;
          }
          const results = await SpreadsheetEngine.Instance.RefreshLiveTables(workbook, user, provider, {
            HostArtifactID: this.artifactVersion?.ArtifactID ?? null,
            VerifiedFrozenSnapshotKeys: this.collectVerifiedFrozenSnapshotKeys(workbook),
            Replacement: replacement, EditContext: this.buildCellEditContext(), IsCurrent: current,
            ShouldRefreshTable: table => !this.pendingReplacements.Has(table.TableID),
          });
          if (!current()) continue;
          this.lastTableResults = replacement ? { ...this.lastTableResults, ...results } : results;
          if (this.pendingFullRefreshRequested || this.pendingReplacements.Size) continue;
          await SpreadsheetEngine.Instance.EvaluateMjCustomFunctions(workbook, user, provider, { BypassCache: bypass });
          if (!current()) continue;
          // A refresh belongs to this viewer. Publishing it also echoes ContentChanged$ back into refresh.
          this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(workbook);
          this.syncFormulaBarFromActiveCell();
        } catch (err) {
          if (current()) throw err;
        }
      }
    } finally {
      if (this.refreshingWorkbook === workbook) {
        this.refreshingWorkbook = undefined;
        this.refreshingAllTables = false;
        this.refreshPromise = undefined;
        this.ClearFrozenDriftComparisons();
        this.IsRefreshingData = false;
        this.cdr.markForCheck();
      }
    }
  }

  private pendingAiCache?: { Workbook: WorkbookSpec; Revision: number; Count: number };

  public get PendingAiFormulaCount(): number {
    const workbook = this.Workbook;
    const revision = SpreadsheetEngine.Instance.GetWorkbookMutationRevision(workbook);
    if (this.pendingAiCache?.Workbook !== workbook || this.pendingAiCache.Revision !== revision) {
      const count = SpreadsheetEngine.Instance.CountPendingAiFormulaCells(workbook).PendingOrStaleCount;
      this.pendingAiCache = { Workbook: workbook, Revision: revision, Count: count };
    }
    return this.pendingAiCache.Count;
  }

  public get IsSelectedRangeProtected(): boolean {
    const active = this.ActiveSheet;
    if (!active || !Array.isArray(active.ProtectedRanges) || active.ProtectedRanges.length === 0) {
      return false;
    }
    const ranges = this.SelectedRanges.length > 0 ? this.SelectedRanges : [this.ActiveCellAddress];
    for (const seg of ranges) {
      const bounds = this.parseRangeBounds(seg);
      if (!bounds) continue;
      for (const rule of active.ProtectedRanges) {
        const rb = ParseRangeAddress(rule.Range, 1_048_576, 16_384);
        if (!rb) continue;
        if (
          rb.startRow <= bounds.maxR &&
          rb.endRow >= bounds.minR &&
          rb.startCol <= bounds.maxC &&
          rb.endCol >= bounds.minC
        ) {
          return true;
        }
      }
    }
    return false;
  }

  private async resolveArtifactOwnerFromProvider(
    artifactId: string,
    user: UserInfo,
    provider: IMetadataProvider,
    gen = this.sessionInitGeneration,
  ): Promise<void> {
    try {
      const rv = RunView.FromMetadataProvider(provider);
      const artRes = await rv.RunView<{ ID: string; UserID: string | null }>(
        {
          EntityName: 'MJ: Artifacts',
          ExtraFilter: `ID='${EscapeSQLString(artifactId)}'`,
          Fields: ['ID', 'UserID'],
          MaxRows: 1,
          ResultType: 'simple',
        },
        user,
      );
      if (this.isComponentDestroyed || gen !== this.sessionInitGeneration) {
        return;
      }
      this.artifactOwnerUserId = artRes.Success ? (artRes.Results?.[0]?.UserID ?? null) : null;
    } catch {
      // Leave null on query failure so non-owners never elevate to owner privileges
    }
  }

  private resolveArtifactOwnerUserId(currentUserId: string | null): string | null {
    if (this.artifactOwnerUserId) {
      return this.artifactOwnerUserId;
    }
    if (this.Permissions?.Source === 'Owner' && currentUserId) {
      return currentUserId;
    }
    return null;
  }

  private buildCellEditContext(): SpreadsheetCellEditContext {
    const userId = this.resolveCurrentUser()?.ID ?? null;
    const ownerId = this.resolveArtifactOwnerUserId(userId);
    return {
      UserID: userId,
      OwnerUserID: ownerId,
      IsEditor: this.CanEdit,
    };
  }

  /**
   * Explicitly evaluates opt-in `=MJ.AI(...)` formulas across the workbook (`§5.2b`).
   */
  public async RunAiFormulas(): Promise<void> {
    const user = this.resolveCurrentUser();
    if (!user || !this.CanEdit || this.IsEvaluatingAiFormulas) {
      return;
    }
    this.IsEvaluatingAiFormulas = true;
    this.cdr.markForCheck();
    const beforeSnapshots = this.snapshotWorkbookCells();
    const workbook = this.Workbook;
    const provider = this.ProviderToUse;
    const session = this.CollaborationSession;
    const version = this.artifactVersion;
    const generation = this.refreshGeneration;
    const current = () => !this.isComponentDestroyed && this.Workbook === workbook && this.artifactVersion === version &&
      session === this.CollaborationSession && this.ProviderToUse === provider && generation === this.refreshGeneration &&
      UUIDsEqual(user.ID, this.resolveCurrentUser()?.ID);
    try {
      const result = await SpreadsheetEngine.Instance.EvaluateAiFormulas(workbook, user, provider, {
        ArtifactID: version?.ArtifactID ?? null, IsCurrent: current,
      });
      if (!current() || result.Discarded) return;
      this.syncWorkbookCellDiffsToSession(beforeSnapshots);
      this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
      this.syncFormulaBarFromActiveCell();
      const messages = [`Evaluated ${result.EvaluatedCount} AI formula cell(s) (${result.CacheHitCount} cached).`];
      if (result.ErrorCount) messages.push(`${result.ErrorCount} failed.`);
      if (result.SkippedOverCapCount) messages.push(`${result.SkippedOverCapCount} skipped over the batch limit. Run again to continue.`);
      if (result.AccessDeniedCount) messages.push(`${result.AccessDeniedCount} denied access.`);
      if (result.TruncatedContextCount) messages.push(`${result.TruncatedContextCount} with truncated context.`);
      this.StatusBannerMessage = messages.join(' ');
    } catch (err) {
      if (current()) this.StatusBannerMessage = err instanceof Error ? err.message : 'Failed to evaluate AI formulas.';
    } finally {
      this.IsEvaluatingAiFormulas = false;
      this.cdr.markForCheck();
    }
  }

  /**
   * Protects or unprotects the currently selected cell or range (`§6.2`).
   */
  public ToggleSelectedRangeProtection(): void {
    if (!this.CanManageDocumentLocks) {
      this.notifyError('Document lock permissions are required to protect or unprotect ranges.');
      return;
    }
    const user = this.resolveCurrentUser();
    const sheet = this.ActiveSheet;
    if (!user || !sheet || !this.CanEdit) {
      return;
    }
    const rangeTarget = this.SelectedRange || this.ActiveCellAddress || 'A1';
    const targetBounds = this.parseRangeBounds(rangeTarget);
    const overlappingRules = (sheet.ProtectedRanges ?? []).filter((rule) => {
      if (!targetBounds) return false;
      const rb = ParseRangeAddress(rule.Range, 1_048_576, 16_384);
      if (!rb) return false;
      return (
        rb.startRow <= targetBounds.maxR &&
        rb.endRow >= targetBounds.minR &&
        rb.startCol <= targetBounds.maxC &&
        rb.endCol >= targetBounds.minC
      );
    });
    if (overlappingRules.length > 0) {
      const editCtx = this.buildCellEditContext();
      let removedCount = 0;
      let blockedRule: { LockedByUserID: string; Range: string } | null = null;
      for (const existing of overlappingRules) {
        const removed = SpreadsheetEngine.Instance.RemoveProtectedRange(
          this.Workbook,
          sheet.SheetID,
          existing.RangeID,
          editCtx,
        );
        if (removed) {
          removedCount++;
        } else if (!blockedRule) {
          blockedRule = existing;
        }
      }
      if (removedCount === 0 && blockedRule) {
        this.notifyError(
          `Only ${blockedRule.LockedByUserID} or the artifact owner can unlock ${blockedRule.Range}.`,
        );
        return;
      }
      this.CollaborationSession?.UpdateWorksheetStructure(sheet, this.Workbook);
      this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
      this.StatusBannerMessage = blockedRule
        ? `Removed ${removedCount} protection rule(s); ${blockedRule.Range} could only be unlocked by ${blockedRule.LockedByUserID} or the artifact owner.`
        : `Removed protection on ${sheet.Name}!${overlappingRules.map((r) => r.Range).join(', ')}.`;
      this.cdr.markForCheck();
      return;
    }
    SpreadsheetEngine.Instance.AddProtectedRange(this.Workbook, sheet.SheetID, {
      RangeID: `prot-${Date.now()}`,
      Range: rangeTarget,
      LockedByUserID: user.ID,
      Description: `Protected by ${user.Name || user.Email || user.ID}`,
      AllowEditors: false,
    });
    this.CollaborationSession?.UpdateWorksheetStructure(sheet, this.Workbook);
    this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
    this.StatusBannerMessage = `Protected ${sheet.Name}!${rangeTarget} (owner/locker only).`;
    this.cdr.markForCheck();
  }

  /**
   * Opens the slide-in `@memberjunction/ng-conversations` AI Assistant with the active
   * worksheet and selected range values attached as context.
   */
  public OpenAskAiForSpreadsheet(): void {
    if (!ARTIFACT_AI_ASSISTANT_ENABLED) {
      return;
    }
    const sheet = this.ActiveSheet;
    const rangeA1 = this.SelectedRange || this.ActiveCellAddress || 'A1';
    const rangeCells = sheet
      ? SpreadsheetEngine.Instance.ReadRange(this.Workbook, sheet.SheetID, rangeA1)
      : [];
    const previewTsv = rangeCells
      .slice(0, 20)
      .map((row) =>
        row
          .slice(0, 10)
          .map((c) => c?.DisplayValue ?? c?.Formula ?? c?.RawValue ?? '')
          .join('\t'),
      )
      .join('\n');

    RequestArtifactAiAssistant({
      ArtifactID: this.artifactVersion?.ArtifactID ?? null,
      ArtifactTitle: this.Workbook.Title || 'Spreadsheet',
      ArtifactKind: 'sheet',
      ContextLabel: sheet ? `${sheet.Name}!${rangeA1}` : rangeA1,
      SelectedContent: previewTsv,
      SuggestingModeDefault: true,
      TargetSheetID: sheet?.SheetID,
      TargetCellRange: rangeA1,
      ApplySuggestion: (proposedText: string, _asSuggestion: boolean) => {
        const cleaned = (proposedText ?? '').trim();
        if (!cleaned || !this.CanEdit) {
          return;
        }
        if (cleaned.includes('\t') || cleaned.includes('\n')) {
          this.ApplyTsvPasteAtActiveCell(cleaned);
        } else {
          this.writeCellAndBroadcast(this.ActiveCellAddress, cleaned);
        }
        this.StatusBannerMessage = `Applied AI Assistant result to ${this.ActiveCellAddress}.`;
        this.cdr.markForCheck();
      },
    });
  }

  public async RefreshSingleLiveTable(table: SpreadsheetLiveTableSpec): Promise<void> {
    if (!this.CanEdit || table.Mode === 'Frozen') return;
    const sheet = this.ActiveSheet;
    if (sheet) {
      const tableBounds = this.parseRangeBounds(this.computeLiveTableRangeA1(table));
      if (tableBounds) {
        const reason = this.findProtectedReasonInRange(
          sheet,
          tableBounds.minR,
          tableBounds.maxR,
          tableBounds.minC,
          tableBounds.maxC,
        );
        if (reason) {
          this.notifyError(reason);
          return;
        }
      }
    }
    const user = this.resolveCurrentUser();
    if (!user) return;
    const beforeSnapshots = this.snapshotWorkbookCells();
    const hostArtifactId = this.artifactVersion?.ArtifactID ?? null;
    const verifiedFrozenSnapshotKeys = this.collectVerifiedFrozenSnapshotKeys(this.Workbook);
    this.ClearFrozenDriftComparisons();
    const results = await SpreadsheetEngine.Instance.RefreshLiveTables(
      this.Workbook,
      user,
      this.ProviderToUse,
      {
        TableID: table.TableID,
        HostArtifactID: hostArtifactId,
        VerifiedFrozenSnapshotKeys: verifiedFrozenSnapshotKeys,
      },
    );
    this.ClearFrozenDriftComparisons();
    this.lastTableResults = { ...this.lastTableResults, ...results };
    this.syncWorkbookCellDiffsToSession(beforeSnapshots, true);
    this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
    this.cdr.markForCheck();
  }

  private liveTableToBlockSpec(
    table: SpreadsheetLiveTableSpec,
    modeOverride?: 'Live' | 'Frozen',
  ): DocumentBlockSpec {
    return {
      BlockID: table.TableID,
      Kind: table.SourceType,
      Title: table.Title,
      DisplayMode: 'table',
      Mode: modeOverride ?? table.Mode,
      EntityName: table.EntityName,
      ViewID: table.ViewID,
      ViewName: table.ViewName,
      ExtraFilter: table.ExtraFilter,
      Fields: table.Fields,
      QueryID: table.QueryID,
      QueryName: table.QueryName,
      Parameters: table.QueryParameters,
      MaxRows: table.MaxRows,
      FrozenSnapshot: modeOverride === 'Live' ? undefined : table.FrozenSnapshot,
    };
  }

  public GetLiveTablePreVerifiedSnapshot(
    table: SpreadsheetLiveTableSpec | null | undefined,
  ): PreVerifiedFrozenSnapshotEntry | null {
    if (!table) {
      return null;
    }
    return ResolvePreVerifiedFrozenSnapshotState(this.PreVerifiedFrozenSnapshots, [table.TableID]);
  }

  public IsLiveTableSnapshotVerified(table: SpreadsheetLiveTableSpec | null | undefined): boolean {
    if (!table) {
      return false;
    }
    const preVerified = ResolvePreVerifiedFrozenSnapshotState(this.PreVerifiedFrozenSnapshots, [table.TableID]);
    if (preVerified !== null) {
      return preVerified.Verified;
    }
    return this.collaborationService.IsFrozenSnapshotVerified(
      this.liveTableToBlockSpec(table),
      this.lastTableResults[table.TableID],
      this.artifactVersion?.ArtifactID,
    );
  }

  private workbookHasFrozenLiveTablesWithSnapshot(workbook: WorkbookSpec): boolean {
    for (const sheet of workbook.Worksheets ?? []) {
      for (const table of sheet.LiveTables ?? []) {
        if (table.Mode === 'Frozen' && table.FrozenSnapshot) {
          return true;
        }
      }
      for (const emb of sheet.EmbeddedArtifacts ?? []) {
        if (this.isFrozenSheetEmbed(emb) && emb.FrozenSnapshot) {
          return true;
        }
      }
    }
    return false;
  }

  public IsSheetEmbedSnapshotVerified(emb: SpreadsheetEmbeddedArtifactSpec | null | undefined): boolean {
    if (!emb || !this.isFrozenSheetEmbed(emb) || !emb.FrozenSnapshot) {
      return false;
    }
    const frozenSpec = this.sheetEmbedToBlockSpec(emb, 'Frozen');
    if (this.isGuestSnapshotMode && IsProtectedDiagramArtifactBlock(frozenSpec)) {
      return false;
    }
    const preVerified = ResolvePreVerifiedFrozenSnapshotState(this.PreVerifiedFrozenSnapshots, [
      emb.EmbedID,
      emb.ArtifactID,
    ]);
    if (preVerified !== null) {
      return preVerified.Verified;
    }
    return this.collaborationService.IsFrozenSnapshotVerified(
      frozenSpec,
      undefined,
      this.artifactVersion?.ArtifactID,
    );
  }

  private collectVerifiedFrozenSnapshotKeys(workbook: WorkbookSpec): ReadonlySet<string> {
    const keys = new Set<string>();
    const hostArtifactId = (this.artifactVersion?.ArtifactID ?? '').trim();
    if (!hostArtifactId) {
      return keys;
    }
    for (const sheet of workbook.Worksheets ?? []) {
      for (const table of sheet.LiveTables ?? []) {
        if (table.Mode === 'Frozen' && table.FrozenSnapshot && this.IsLiveTableSnapshotVerified(table)) {
          const key = BuildLiveTableFrozenSnapshotCacheKey(table, hostArtifactId);
          if (key) {
            keys.add(key);
          }
        }
      }
      for (const emb of sheet.EmbeddedArtifacts ?? []) {
        if (this.isFrozenSheetEmbed(emb) && emb.FrozenSnapshot && this.IsSheetEmbedSnapshotVerified(emb)) {
          const key = BuildEmbeddedArtifactFrozenSnapshotCacheKey(emb, hostArtifactId);
          if (key) {
            keys.add(key);
          }
        }
      }
    }
    return keys;
  }

  private async verifyFrozenLiveTablesOnServer(workbook: WorkbookSpec): Promise<void> {
    if (this.isGuestSnapshotMode) {
      return;
    }
    const provider = this.getSafeProvider();
    const hostArtifactId = this.artifactVersion?.ArtifactID ?? '';
    const pending: Array<Promise<boolean>> = [];
    for (const sheet of workbook.Worksheets ?? []) {
      for (const table of sheet.LiveTables ?? []) {
        if (table.Mode === 'Frozen' && table.FrozenSnapshot) {
          pending.push(
            this.collaborationService.VerifyFrozenSnapshotOnServer(
              this.liveTableToBlockSpec(table),
              hostArtifactId,
              provider,
            ),
          );
        }
      }
      for (const emb of sheet.EmbeddedArtifacts ?? []) {
        if (this.isFrozenSheetEmbed(emb) && emb.FrozenSnapshot) {
          pending.push(
            this.collaborationService.VerifyFrozenSnapshotOnServer(
              this.sheetEmbedToBlockSpec(emb, 'Frozen'),
              hostArtifactId,
              provider,
            ),
          );
        }
      }
    }
    if (pending.length === 0) {
      return;
    }
    await Promise.all(pending);
    if (!this.isComponentDestroyed) {
      this.cdr.markForCheck();
    }
  }

  public PromptFreezeLiveTable(table: SpreadsheetLiveTableSpec): void {
    if (!this.CanEdit || !this.CanManageDocumentLocks) {
      this.notifyError('Document lock permissions are required to freeze live tables.');
      return;
    }
    const tableBounds = this.parseRangeBounds(this.computeLiveTableRangeA1(table));
    if (this.ActiveSheet && tableBounds) {
      const reason = this.findProtectedReasonInRange(
        this.ActiveSheet,
        tableBounds.minR,
        tableBounds.maxR,
        tableBounds.minC,
        tableBounds.maxC,
      );
      if (reason) {
        this.notifyError(reason);
        return;
      }
    }
    this.PendingFreezeTable = table;
    this.FreezeConfirmedChecked = false;
    this.cdr.markForCheck();
  }

  public CancelFreezeLiveTable(): void {
    this.PendingFreezeTable = null;
    this.FreezeConfirmedChecked = false;
    this.cdr.markForCheck();
  }

  public async ConfirmFreezeLiveTable(): Promise<void> {
    if (!this.PendingFreezeTable || !this.FreezeConfirmedChecked) return;
    if (!this.CanEdit || !this.CanManageDocumentLocks) {
      this.PendingFreezeTable = null;
      this.FreezeConfirmedChecked = false;
      this.notifyError('Document lock permissions are required to freeze live tables.');
      return;
    }
    const user = this.resolveCurrentUser();
    if (!user) return;
    const provider = this.getSafeProvider();
    if (!provider) {
      this.notifyError('Cannot freeze live table: metadata provider unavailable.');
      return;
    }

    const target = this.PendingFreezeTable;
    const targetBounds = this.parseRangeBounds(this.computeLiveTableRangeA1(target));
    if (this.ActiveSheet && targetBounds) {
      const reason = this.findProtectedReasonInRange(
        this.ActiveSheet,
        targetBounds.minR,
        targetBounds.maxR,
        targetBounds.minC,
        targetBounds.maxC,
      );
      if (reason) {
        this.PendingFreezeTable = null;
        this.FreezeConfirmedChecked = false;
        this.notifyError(reason);
        return;
      }
    }

    this.PendingFreezeTable = null;
    this.FreezeConfirmedChecked = false;

    const originSheetId = this.ActiveSheet.SheetID;
    const hostArtifactId = this.artifactVersion?.ArtifactID;
    try {
      const liveBlockSpec = this.liveTableToBlockSpec(target, 'Live');
      const res = await this.collaborationService.FreezeLiveBlock(
        liveBlockSpec,
        true,
        hostArtifactId,
        provider,
      );
      if (this.isComponentDestroyed) {
        return;
      }
      if (!res.Success || !res.UpdatedSpec?.FrozenSnapshot) {
        this.notifyError(res.ErrorMessage || 'Failed to freeze live table on server.');
        return;
      }

      const signedSnapshot = res.UpdatedSpec.FrozenSnapshot;
      const frozenBlockSpecForKey: DocumentBlockSpec = {
        ...this.liveTableToBlockSpec(target, 'Frozen'),
        FrozenSnapshot: signedSnapshot,
      };
      const snapshotCacheKey = hostArtifactId
        ? DocumentLiveBlockEngine.Instance.BuildFrozenSnapshotCacheKey(
            frozenBlockSpecForKey,
            hostArtifactId,
            signedSnapshot,
          )
        : undefined;
      const execResult: DocumentBlockExecutionResult = {
        BlockID: target.TableID,
        Kind: target.SourceType,
        Mode: 'Frozen',
        Success: true,
        Columns: signedSnapshot.Columns,
        Rows: signedSnapshot.Rows,
        TotalRowCount: signedSnapshot.TotalRowCount,
        FrozenMetadata: {
          FrozenAt: signedSnapshot.FrozenAt,
          FrozenByUserID: signedSnapshot.FrozenByUserID,
          FrozenByUserName: signedSnapshot.FrozenByUserName,
          SnapshotVerified: true,
        },
        FrozenSnapshot: {
          SnapshotVerified: true,
          FrozenAt: signedSnapshot.FrozenAt,
          FrozenByUserID: signedSnapshot.FrozenByUserID,
          FrozenByUserName: signedSnapshot.FrozenByUserName,
          SnapshotContentHash: signedSnapshot.SnapshotContentHash,
          ...(snapshotCacheKey ? { SnapshotCacheKey: snapshotCacheKey } : {}),
        },
      };

      const beforeSnapshots = this.snapshotWorkbookCells();
      this.ClearFrozenDriftComparisons();
      SpreadsheetEngine.Instance.FreezeLiveTable(
        this.Workbook,
        originSheetId,
        target.TableID,
        execResult,
        user,
        true,
        signedSnapshot,
        hostArtifactId,
      );
      this.lastTableResults[target.TableID] = execResult;
      this.withLocalSessionSync(() => {
        this.syncWorkbookCellDiffsToSession(beforeSnapshots, true);
        this.CollaborationSession?.UpdateWorkbookMetadata(this.Workbook);
      });
      this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
      this.StatusBannerMessage = `Froze snapshot of "${target.Title}" under current viewer permissions.`;
      this.cdr.markForCheck();
    } catch (err) {
      LogError(err);
      this.notifyError(err instanceof Error ? err.message : 'Failed to freeze live table on server.');
    }
  }

  public async UnfreezeLiveTable(table: SpreadsheetLiveTableSpec): Promise<void> {
    await this.switchFrozenTablesToLive(this.ActiveSheet, [table]);
  }

  // ---------------------------------------------------------------------------
  // Range Charts (§ 6.3, Accept #5)
  // ---------------------------------------------------------------------------

  public SelectedChartSeriesByChartID: Record<string, number | 'all'> = {};
  public EditingChartDraft: SpreadsheetChartSpec | null = null;
  public ChartEditorError = '';
  private editingChartTargetId: string | null = null;

  public get DockedCharts(): SpreadsheetChartSpec[] {
    return (this.ActiveSheet?.Charts ?? []).filter((c) => c.Placement !== 'sheet');
  }

  public get FloatingCharts(): SpreadsheetChartSpec[] {
    return (this.ActiveSheet?.Charts ?? []).filter((c) => c.Placement === 'sheet');
  }

  public get HasDockedObjects(): boolean {
    return (
      (this.ActiveSheet?.LiveTables?.length ?? 0) > 0 ||
      this.DockedCharts.length > 0 ||
      (this.ActiveSheet?.EmbeddedArtifacts?.length ?? 0) > 0
    );
  }

  public get ShowChartsPanel(): boolean {
    if (this.IsNarrowHost) return this.overlayOpen;
    if (this.panelOpen != null) return this.panelOpen;
    const saved = this.getScopedUserInfoEngine()?.GetSetting(chartsOpenSettingKey);
    return saved ? saved === 'true' : this.HasDockedObjects;
  }

  public ToggleChartsPanel(): void {
    const open = !this.ShowChartsPanel;
    if (this.IsNarrowHost) {
      this.overlayOpen = open;
      if (open) this.ShowCommentsDrawer = false;
    } else {
      this.panelOpen = open;
      this.getScopedUserInfoEngine()?.SetSettingDebounced(chartsOpenSettingKey, String(open));
    }
    this.cdr.markForCheck();
    this.scheduleManagedTimeout(() => (open ? this.chartsClose : this.chartsToggle)?.nativeElement.focus(), 0);
  }

  public get FirstPendingSuggestion(): SpreadsheetCellSuggestionSpec | undefined {
    return this.CellSuggestions.find(s => s.Status.toLowerCase() === 'pending');
  }

  public JumpToSuggestion(suggestion: SpreadsheetCellSuggestionSpec): void {
    this.overlayOpen = false;
    this.onNavigationAnchorChanged({
      Sheet: suggestion.SheetID, Range: suggestion.Range.split(',')[0], SuggestionID: suggestion.SuggestionID,
    });
    this.scrollAndPulseDrawerCard('.mj-sheets-cell.active');
  }

  /** @deprecated Kept for callers inspecting legacy workbook preferences. */
  public get ResolvedObjectsPaneHeightPx(): number {
    if (
      this.localObjectsPaneHeightPx !== null &&
      Number.isFinite(this.localObjectsPaneHeightPx) &&
      this.localObjectsPaneHeightPx > 0
    ) {
      return Math.max(140, Math.min(760, Math.round(this.localObjectsPaneHeightPx)));
    }
    const savedRaw =
      this.getScopedUserInfoEngine()?.GetSetting(SHEETS_OBJECTS_PANE_HEIGHT_SETTING_KEY) ?? null;
    if (savedRaw) {
      const savedNum = Number(savedRaw);
      if (Number.isFinite(savedNum) && savedNum > 0) {
        return Math.max(140, Math.min(760, Math.round(savedNum)));
      }
    }
    const raw = this.Workbook?.PreferredObjectsPaneHeightPx;
    if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
      return Math.max(140, Math.min(760, Math.round(raw)));
    }
    const embedded = this.ActiveSheet?.EmbeddedArtifacts ?? [];
    if (embedded.length > 0) {
      const tallestEmb = Math.max(
        ...embedded.map((emb) => (typeof emb.HeightPx === 'number' && emb.HeightPx > 0 ? emb.HeightPx : 380)),
      );
      return Math.max(360, Math.min(560, tallestEmb + 110));
    }
    return 270;
  }

  public get ResolvedObjectsPaneWidthPx(): number {
    if (this.IsNarrowHost) return chartsPanelWidth;
    if (this.panelWidth != null) return this.panelWidth;
    const saved = Number(this.getScopedUserInfoEngine()?.GetSetting(SHEETS_OBJECTS_PANE_WIDTH_SETTING_KEY));
    return saved > 0 ? this.clampPanelWidth(saved) : chartsPanelWidth;
  }

  private clampPanelWidth(width: number): number {
    // Allow enough width for chart controls and reserve at least half of Studio for the grid.
    const hostWidth = this.sheetsShell?.nativeElement.clientWidth;
    return Math.max(320, Math.min(hostWidth ? Math.floor(hostWidth / 2) : 760, Math.round(width)));
  }

  public StartObjectsPaneResize(event: MouseEvent): void {
    event.preventDefault();
    event.stopPropagation();
    const startWidth = this.ResolvedObjectsPaneWidthPx;
    this.bindDocumentDragListeners(
      move => {
        this.panelWidth = this.clampPanelWidth(startWidth + event.clientX - move.clientX);
        this.cdr.markForCheck();
      },
      () => this.savePanelWidth(),
    );
  }

  public OnChartsSplitterKeydown(event: KeyboardEvent): void {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    event.stopPropagation();
    const step = event.key === 'ArrowLeft' ? 16 : -16;
    this.panelWidth = this.clampPanelWidth(this.ResolvedObjectsPaneWidthPx + step);
    this.savePanelWidth();
  }

  public ResetObjectsPaneWidth(): void {
    this.panelWidth = chartsPanelWidth;
    this.savePanelWidth();
  }

  private savePanelWidth(): void {
    this.getScopedUserInfoEngine()?.SetSettingDebounced(SHEETS_OBJECTS_PANE_WIDTH_SETTING_KEY, String(this.ResolvedObjectsPaneWidthPx));
    this.cdr.markForCheck();
  }

  /** @deprecated Use ResetObjectsPaneWidth for the side panel. */
  public ResetObjectsPaneHeight(): void {
    this.localObjectsPaneHeightPx = 270;
    this.getScopedUserInfoEngine()?.SetSettingDebounced(SHEETS_OBJECTS_PANE_HEIGHT_SETTING_KEY, '');
    this.cdr.markForCheck();
  }

  private computeCellPixelOffset(cellAddress: string): { left: number; top: number } {
    const parsed = ParseCellAddress(cellAddress || 'E2') ?? { row: 2, col: 5 };
    const cols = this.ActiveSheet?.Columns ?? [];
    const rows = this.ActiveSheet?.Rows ?? [];
    let left = 42;
    for (let c = 1; c < parsed.col; c++) {
      const colSpec = cols.find((item) => item.Index === c);
      left += (colSpec?.Width ?? 14) * 8;
    }
    let top = 28;
    for (let r = 1; r < parsed.row; r++) {
      const rowSpec = rows.find((item) => item.Index === r);
      top += rowSpec?.Height ?? 28;
    }
    return { left: Math.round(left), top: Math.round(top) };
  }

  private resolveNearestCellFromOffset(offsetX: number, offsetY: number): string {
    const cols = this.ActiveSheet?.Columns ?? [];
    const rows = this.ActiveSheet?.Rows ?? [];
    let col = 1;
    let x = 42;
    const maxCols = Math.max(26, cols.length);
    for (let c = 1; c <= maxCols; c++) {
      const w = (cols.find((item) => item.Index === c)?.Width ?? 14) * 8;
      if (offsetX < x + w * 0.5) {
        col = c;
        break;
      }
      x += w;
      col = c;
    }

    let row = 1;
    let y = 28;
    const maxRows = Math.max(50, rows.length);
    for (let r = 1; r <= maxRows; r++) {
      const h = rows.find((item) => item.Index === r)?.Height ?? 28;
      if (offsetY < y + h * 0.5) {
        row = r;
        break;
      }
      y += h;
      row = r;
    }
    return FormatCellAddress(row, col);
  }

  public GetFloatingChartLeftPx(chart: SpreadsheetChartSpec): number {
    if (typeof chart.OffsetX === 'number' && Number.isFinite(chart.OffsetX)) {
      return Math.max(44, Math.round(chart.OffsetX));
    }
    return this.computeCellPixelOffset(chart.PositionCell).left;
  }

  public GetFloatingChartTopPx(chart: SpreadsheetChartSpec): number {
    if (typeof chart.OffsetY === 'number' && Number.isFinite(chart.OffsetY)) {
      return Math.max(30, Math.round(chart.OffsetY));
    }
    return this.computeCellPixelOffset(chart.PositionCell).top;
  }

  public ToggleChartPlacement(chart: SpreadsheetChartSpec): void {
    if (!this.CanEdit) return;
    if (chart.Placement === 'sheet') {
      chart.Placement = 'dock';
    } else {
      chart.Placement = 'sheet';
      if (typeof chart.OffsetX !== 'number' || typeof chart.OffsetY !== 'number') {
        const pos = this.computeCellPixelOffset(chart.PositionCell || 'E2');
        chart.OffsetX = pos.left;
        chart.OffsetY = pos.top;
      }
      chart.WidthPx = chart.WidthPx ?? 400;
      chart.HeightPx = chart.HeightPx ?? 240;
    }
    this.commitChartStructureChange();
  }

  public StartChartDrag(chart: SpreadsheetChartSpec, event: MouseEvent): void {
    if (!this.CanEdit || chart.Placement !== 'sheet') return;
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const startY = event.clientY;
    const originLeft = this.GetFloatingChartLeftPx(chart);
    const originTop = this.GetFloatingChartTopPx(chart);

    this.bindDocumentDragListeners(
      (moveEvt: MouseEvent) => {
        chart.OffsetX = Math.max(44, Math.round(originLeft + (moveEvt.clientX - startX)));
        chart.OffsetY = Math.max(30, Math.round(originTop + (moveEvt.clientY - startY)));
        chart.PositionCell = this.resolveNearestCellFromOffset(chart.OffsetX, chart.OffsetY);
        this.cdr.markForCheck();
      },
      () => {
        this.commitChartStructureChange();
      },
    );
  }

  public StartChartResize(chart: SpreadsheetChartSpec, event: MouseEvent): void {
    if (!this.CanEdit || chart.Placement !== 'sheet') return;
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const startY = event.clientY;
    const originWidth = chart.WidthPx ?? 400;
    const originHeight = chart.HeightPx ?? 240;

    this.bindDocumentDragListeners(
      (moveEvt: MouseEvent) => {
        chart.WidthPx = Math.max(260, Math.min(920, Math.round(originWidth + (moveEvt.clientX - startX))));
        chart.HeightPx = Math.max(190, Math.min(640, Math.round(originHeight + (moveEvt.clientY - startY))));
        this.cdr.markForCheck();
      },
      () => {
        this.commitChartStructureChange();
      },
    );
  }

  private commitChartStructureChange(): void {
    this.CollaborationSession?.UpdateWorksheetStructure(this.ActiveSheet, this.Workbook);
    this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
    this.cdr.markForCheck();
  }

  public OpenChartEditorModal(chart: SpreadsheetChartSpec, event?: Event): void {
    event?.stopPropagation();
    if (!this.CanEdit) return;
    this.editingChartTargetId = chart.ChartID;
    this.ChartEditorError = '';
    this.EditingChartDraft = {
      ...chart,
      Placement: chart.Placement ?? 'dock',
      HasHeaderRow: chart.HasHeaderRow ?? 'auto',
      SeriesOrientation: chart.SeriesOrientation ?? 'columns',
      ShowLegend: chart.ShowLegend ?? true,
      IncludedSeriesIndices: chart.IncludedSeriesIndices ? [...chart.IncludedSeriesIndices] : undefined,
    };
    this.cdr.markForCheck();
  }

  public CloseChartEditorModal(): void {
    this.EditingChartDraft = null;
    this.editingChartTargetId = null;
    this.cdr.markForCheck();
  }

  public SetChartEditorType(nextType: string): void {
    if (!this.EditingChartDraft) return;
    if (nextType === 'bar' || nextType === 'line' || nextType === 'area' || nextType === 'pie') {
      this.EditingChartDraft.ChartType = nextType;
      this.cdr.markForCheck();
    }
  }

  public ApplyCurrentSelectionToChartEditor(): void {
    if (!this.EditingChartDraft) return;
    const range = this.SelectedRange.includes(':')
      ? this.SelectedRange
      : this.detectContiguousRangeForChart(this.ActiveCellAddress || 'A1');
    this.EditingChartDraft.SourceRange = range;
    this.ResetChartEditorSelectors();
  }

  public ResetChartEditorSelectors(): void {
    if (!this.EditingChartDraft) return;
    this.ChartEditorError = '';
    this.EditingChartDraft.IncludedSeriesIndices = undefined;
    this.EditingChartDraft.CategoryColumnIndex = undefined;
    this.cdr.markForCheck();
  }

  public OnChartEditorRangeInputChanged(): void {
    if (!this.EditingChartDraft) return;
    this.ChartEditorError = '';
    this.cdr.markForCheck();
  }

  public GetChartEditorHeaderModeValue(): string {
    const val = this.EditingChartDraft?.HasHeaderRow;
    if (val === true) return 'true';
    if (val === false) return 'false';
    return 'auto';
  }

  public SetChartEditorHeaderMode(mode: string): void {
    if (!this.EditingChartDraft) return;
    this.EditingChartDraft.HasHeaderRow = mode === 'true' ? true : mode === 'false' ? false : 'auto';
    this.cdr.markForCheck();
  }

  public OnChartEditorOrientationChanged(orientation: string): void {
    if (!this.EditingChartDraft) return;
    this.EditingChartDraft.SeriesOrientation = orientation === 'rows' ? 'rows' : 'columns';
    this.ResetChartEditorSelectors();
  }

  public GetChartEditorCategoryIndexValue(dataset: SpreadsheetChartDataset): number {
    if (typeof this.EditingChartDraft?.CategoryColumnIndex === 'number') {
      return this.EditingChartDraft.CategoryColumnIndex;
    }
    const firstNonNumeric = dataset.DetectedColumns?.find((c) => !c.IsNumeric);
    return firstNonNumeric?.Index ?? dataset.DetectedColumns?.[0]?.Index ?? 0;
  }

  public OnChartEditorCategoryChanged(colIndex: number): void {
    if (!this.EditingChartDraft) return;
    const parsed = Number(colIndex);
    this.EditingChartDraft.CategoryColumnIndex = Number.isInteger(parsed) && parsed >= 0 ? parsed : undefined;
    if (this.EditingChartDraft.IncludedSeriesIndices) {
      this.EditingChartDraft.IncludedSeriesIndices = this.EditingChartDraft.IncludedSeriesIndices.filter(
        (i) => i !== parsed,
      );
      if (this.EditingChartDraft.IncludedSeriesIndices.length === 0) {
        this.EditingChartDraft.IncludedSeriesIndices = undefined;
      }
    }
    this.cdr.markForCheck();
  }

  public GetChartEditorSeriesCandidates(
    dataset: SpreadsheetChartDataset,
  ): Array<{ Index: number; Name: string; IsNumeric: boolean }> {
    const catIdx = this.GetChartEditorCategoryIndexValue(dataset);
    const detected = dataset.DetectedColumns ?? [];
    const numericOthers = detected.filter((c) => c.Index !== catIdx && c.IsNumeric);
    if (numericOthers.length > 0) {
      return numericOthers;
    }
    return detected.filter((c) => c.Index !== catIdx);
  }

  public IsChartEditorSeriesIncluded(colIndex: number): boolean {
    const included = this.EditingChartDraft?.IncludedSeriesIndices;
    if (!included || included.length === 0) {
      return true;
    }
    return included.includes(colIndex);
  }

  public ToggleChartEditorSeries(
    colIndex: number,
    candidates: Array<{ Index: number; Name: string; IsNumeric: boolean }>,
  ): void {
    if (!this.EditingChartDraft) return;
    const allIndices = candidates.map((c) => c.Index);
    const current =
      this.EditingChartDraft.IncludedSeriesIndices && this.EditingChartDraft.IncludedSeriesIndices.length > 0
        ? [...this.EditingChartDraft.IncludedSeriesIndices]
        : [...allIndices];
    const next = current.includes(colIndex)
      ? current.filter((i) => i !== colIndex)
      : [...current, colIndex].sort((a, b) => a - b);
    if (next.length === 0) {
      return;
    }
    this.EditingChartDraft.IncludedSeriesIndices = next.length === allIndices.length ? undefined : next;
    this.cdr.markForCheck();
  }

  public GetChartEditorPreviewDataset(): SpreadsheetChartDataset | null {
    const draft = this.EditingChartDraft;
    if (!draft || !draft.SourceRange?.trim()) {
      return null;
    }
    return SpreadsheetEngine.Instance.ExtractChartDataset(
      this.Workbook,
      draft.SheetID || this.ActiveSheet.SheetID,
      draft,
      undefined,
      { SkipEvaluate: true, SkipRevisionHash: true },
    );
  }

  public ConfirmSaveChartEditor(): void {
    const draft = this.EditingChartDraft;
    if (!this.CanEdit || !draft) return;
    const trimmedRange = (draft.SourceRange ?? '').trim();
    if (!trimmedRange) {
      this.ChartEditorError = 'Chart source range cannot be empty.';
      this.notifyError(this.ChartEditorError);
      return;
    }

    const charts = this.ActiveSheet.Charts ?? [];
    const targetIdx = charts.findIndex((c) => c.ChartID === this.editingChartTargetId);
    if (targetIdx < 0) {
      this.CloseChartEditorModal();
      return;
    }
    const prev = charts[targetIdx];
    const nextCell = (draft.PositionCell || prev.PositionCell || 'E2').trim().toUpperCase();
    const cellMoved = nextCell !== (prev.PositionCell || 'E2').trim().toUpperCase();

    let nextOffsetX = draft.OffsetX;
    let nextOffsetY = draft.OffsetY;
    if (draft.Placement === 'sheet' && (cellMoved || typeof nextOffsetX !== 'number' || typeof nextOffsetY !== 'number')) {
      const pos = this.computeCellPixelOffset(nextCell);
      nextOffsetX = pos.left;
      nextOffsetY = pos.top;
    }

    const updatedChart: SpreadsheetChartSpec = {
      ...prev,
      Title: (draft.Title || '').trim() || `Chart (${trimmedRange})`,
      ChartType: draft.ChartType,
      SourceRange: trimmedRange,
      PositionCell: nextCell,
      Placement: draft.Placement === 'sheet' ? 'sheet' : 'dock',
      OffsetX: nextOffsetX,
      OffsetY: nextOffsetY,
      WidthPx:
        typeof draft.WidthPx === 'number' && Number.isFinite(draft.WidthPx) && draft.WidthPx >= 240
          ? Math.round(draft.WidthPx)
          : draft.Placement === 'sheet'
            ? prev.WidthPx ?? 400
            : undefined,
      HeightPx:
        typeof draft.HeightPx === 'number' && Number.isFinite(draft.HeightPx) && draft.HeightPx >= 180
          ? Math.round(draft.HeightPx)
          : draft.Placement === 'sheet'
            ? prev.HeightPx ?? 240
            : undefined,
      ShowLegend: draft.ShowLegend !== false,
      HasHeaderRow: draft.HasHeaderRow ?? 'auto',
      SeriesOrientation: draft.SeriesOrientation ?? 'columns',
      CategoryColumnIndex: draft.CategoryColumnIndex,
      IncludedSeriesIndices:
        draft.IncludedSeriesIndices && draft.IncludedSeriesIndices.length > 0
          ? [...draft.IncludedSeriesIndices]
          : undefined,
      ShowDataLabels: draft.ShowDataLabels,
    };

    const engine = SpreadsheetEngine.Instance;
    const source = engine.GetWorksheet(this.Workbook, updatedChart.SheetID || this.ActiveSheet.SheetID);
    this.ChartEditorError = source
      ? engine.ValidateChartSource(this.Workbook, source, updatedChart) ?? ''
      : 'Missing chart source worksheet.';
    if (!source || this.ChartEditorError || !engine.ExtractChartDataset(
      this.Workbook, source.SheetID, updatedChart, undefined,
      { SkipRevisionHash: true, OnError: message => { this.ChartEditorError = message; } },
    )) {
      this.notifyError(this.ChartEditorError);
      return;
    }
    charts[targetIdx] = updatedChart;
    delete this.SelectedChartSeriesByChartID[updatedChart.ChartID];
    this.EditingChartDraft = null;
    this.editingChartTargetId = null;
    this.commitChartStructureChange();
  }

  private hasCellDisplayValue(cellAddr: string): boolean {
    const cell = this.ActiveSheet?.Cells?.[cellAddr];
    if (!cell) return false;
    const raw = cell.ComputedValue ?? cell.RawValue;
    return raw !== null && raw !== undefined && String(raw).trim() !== '';
  }

  private detectContiguousRangeForChart(anchorAddress: string): string {
    const cells = this.ActiveSheet?.Cells;
    if (!cells) {
      return 'A1:B5';
    }
    const anchor = ParseCellAddress(anchorAddress) ?? { col: 1, row: 1 };
    let minCol = anchor.col;
    let maxCol = anchor.col;
    let minRow = anchor.row;
    let maxRow = anchor.row;

    if (this.hasCellDisplayValue(FormatCellAddress(anchor.row, anchor.col))) {
      // Expand bounds across contiguous populated rows/columns around the active cell
      let changed = true;
      while (changed) {
        changed = false;
        if (minRow > 1) {
          for (let c = minCol; c <= maxCol; c++) {
            if (this.hasCellDisplayValue(FormatCellAddress(minRow - 1, c))) {
              minRow--;
              changed = true;
              break;
            }
          }
        }
        for (let c = minCol; c <= maxCol; c++) {
          if (this.hasCellDisplayValue(FormatCellAddress(maxRow + 1, c))) {
            maxRow++;
            changed = true;
            break;
          }
        }
        if (minCol > 1) {
          for (let r = minRow; r <= maxRow; r++) {
            if (this.hasCellDisplayValue(FormatCellAddress(r, minCol - 1))) {
              minCol--;
              changed = true;
              break;
            }
          }
        }
        for (let r = minRow; r <= maxRow; r++) {
          if (this.hasCellDisplayValue(FormatCellAddress(r, maxCol + 1))) {
            maxCol++;
            changed = true;
            break;
          }
        }
      }
      if (maxCol > minCol || maxRow > minRow) {
        return `${FormatCellAddress(minRow, minCol)}:${FormatCellAddress(maxRow, maxCol)}`;
      }
    }

    // Fallback: scan all populated cells on the active sheet
    let foundAny = false;
    let sheetMinCol = Number.MAX_SAFE_INTEGER;
    let sheetMaxCol = 0;
    let sheetMinRow = Number.MAX_SAFE_INTEGER;
    let sheetMaxRow = 0;
    for (const addr of Object.keys(cells)) {
      if (!this.hasCellDisplayValue(addr)) continue;
      const parsed = ParseCellAddress(addr);
      if (!parsed) continue;
      foundAny = true;
      if (parsed.col < sheetMinCol) sheetMinCol = parsed.col;
      if (parsed.col > sheetMaxCol) sheetMaxCol = parsed.col;
      if (parsed.row < sheetMinRow) sheetMinRow = parsed.row;
      if (parsed.row > sheetMaxRow) sheetMaxRow = parsed.row;
    }
    if (foundAny && (sheetMaxCol > sheetMinCol || sheetMaxRow > sheetMinRow)) {
      return `${FormatCellAddress(sheetMinRow, sheetMinCol)}:${FormatCellAddress(sheetMaxRow, sheetMaxCol)}`;
    }
    return 'A1:B5';
  }

  public AddRangeChartFromSelection(): void {
    if (!this.CanEdit) return;
    const range = this.SelectedRange.includes(':')
      ? this.SelectedRange
      : this.detectContiguousRangeForChart(this.ActiveCellAddress || 'A1');
    const existingIds = new Set((this.ActiveSheet.Charts ?? []).map((c) => c.ChartID));
    let nextNum = (this.ActiveSheet.Charts?.length ?? 0) + 1;
    while (existingIds.has(`chart-${nextNum}`)) {
      nextNum++;
    }
    const chartSpec: SpreadsheetChartSpec = {
      ChartID: `chart-${nextNum}`,
      Title: `${this.ActiveSheet.Name} (${range})`,
      ChartType: 'bar',
      SheetID: this.ActiveSheet.SheetID,
      SourceRange: range,
      PositionCell: 'E2',
      ShowLegend: true,
    };
    if (!this.ActiveSheet.Charts) {
      this.ActiveSheet.Charts = [];
    }
    this.ActiveSheet.Charts.push(chartSpec);
    this.CollaborationSession?.UpdateWorksheetStructure(this.ActiveSheet, this.Workbook);
    this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
    this.cdr.markForCheck();
  }

  public RemoveRangeChart(chart: SpreadsheetChartSpec): void {
    if (!this.CanEdit || !this.ActiveSheet.Charts) return;
    this.ActiveSheet.Charts = this.ActiveSheet.Charts.filter((c) => c.ChartID !== chart.ChartID);
    delete this.SelectedChartSeriesByChartID[chart.ChartID];
    this.CollaborationSession?.UpdateWorksheetStructure(this.ActiveSheet, this.Workbook);
    this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
    this.cdr.markForCheck();
  }

  public GetChartDataset(chart: SpreadsheetChartSpec): SpreadsheetChartDataset | null {
    // Data edits already recalculate the workbook. Rendering must not start a new revision.
    return SpreadsheetEngine.Instance.ExtractChartDataset(
      this.Workbook,
      chart.SheetID || this.ActiveSheet.SheetID,
      chart,
      undefined,
      // Display reads run on every change detection pass. Edits and refreshes already evaluate the workbook.
      { SkipEvaluate: true, SkipRevisionHash: true },
    );
  }

  public GetBarOrientation(chart: SpreadsheetChartSpec): BarOrientation {
    return this.barOrientations.get(chart) ?? 'horizontal';
  }

  public ToggleBarOrientation(chart: SpreadsheetChartSpec): void {
    this.barOrientations.set(chart, this.GetBarOrientation(chart) === 'horizontal' ? 'vertical' : 'horizontal');
  }

  /** Stable inputs keep the core chart and its interactive legend intact across selection changes. */
  public GetRangePlot(chart: SpreadsheetChartSpec, dataset: SpreadsheetChartDataset): RangePlot {
    const pie = chart.ChartType === 'pie';
    const mode = pie ? this.getResolvedSeriesMode(chart, dataset) : 'all';
    const series = typeof mode === 'number' ? [dataset.Series[mode]] : dataset.Series;
    const key = JSON.stringify([dataset.Categories, series, pie]);
    const cached = this.plots.get(chart);
    if (cached?.Key === key) return cached;
    const plot: RangePlot = {
      Key: key,
      Categories: dataset.Categories,
      Series: series.map(item => ({
        ...item,
        ValueFormatter: item.IsCurrency ? compactCurrency.format : compactAmount.format,
      })),
      Slices: pie ? dataset.Categories.map((Label, index) => ({ Label, Value: series[0].Values[index] })) : [],
      Format: series.every(item => item.IsCurrency) ? compactCurrency.format : compactAmount.format,
    };
    this.plots.set(chart, plot);
    return plot;
  }

  public GetChartSeriesColor(index: number): string {
    return SHEETS_CHART_SERIES_COLORS[index % SHEETS_CHART_SERIES_COLORS.length];
  }

  private getResolvedSeriesMode(
    chart: SpreadsheetChartSpec,
    dataset: SpreadsheetChartDataset,
  ): number | 'all' {
    const explicit = this.SelectedChartSeriesByChartID[chart.ChartID];
    if (chart.ChartType === 'pie') {
      if (typeof explicit === 'number' && dataset.Series[explicit]) {
        return explicit;
      }
      return 0;
    }
    if (explicit === 'all') {
      return 'all';
    }
    if (typeof explicit === 'number' && dataset.Series[explicit]) {
      return explicit;
    }
    if (dataset.Series.length <= 1) {
      return 0;
    }
    // When series differ by >20x in magnitude (e.g., Revenue ~1.3M vs Units ~850),
    // default to the primary series so the chart stays readable; user can click pills to switch/compare.
    const seriesMaxes = dataset.Series.map((s) =>
      s.Values.reduce<number>((acc, v) => (v != null && Math.abs(v) > acc ? Math.abs(v) : acc), 0),
    ).filter((m) => m > 0);
    if (seriesMaxes.length >= 2) {
      const biggest = Math.max(...seriesMaxes);
      const smallest = Math.min(...seriesMaxes);
      if (biggest / smallest > 20) {
        return 0;
      }
    }
    return 'all';
  }

  public IsChartSeriesSelected(
    chart: SpreadsheetChartSpec,
    dataset: SpreadsheetChartDataset,
    seriesIndex: number,
  ): boolean {
    const mode = this.getResolvedSeriesMode(chart, dataset);
    return mode === seriesIndex;
  }

  public IsAllChartSeriesSelected(
    chart: SpreadsheetChartSpec,
    dataset: SpreadsheetChartDataset,
  ): boolean {
    return this.getResolvedSeriesMode(chart, dataset) === 'all';
  }

  public SetChartSeriesSelection(chartId: string, selection: number | 'all'): void {
    this.SelectedChartSeriesByChartID[chartId] = selection;
    this.cdr.markForCheck();
  }

  public GetActiveChartSeries(
    chart: SpreadsheetChartSpec,
    dataset: SpreadsheetChartDataset,
  ): ActiveChartSeriesItem[] {
    if (dataset.Series.length === 0) {
      return [];
    }
    const mode = this.getResolvedSeriesMode(chart, dataset);
    if (mode === 'all' && chart.ChartType !== 'pie') {
      return dataset.Series.map((s, idx) => ({
        Index: idx,
        Name: s.Name,
        Values: s.Values,
        Color: this.GetChartSeriesColor(idx),
      }));
    }
    const chosenIdx = typeof mode === 'number' && dataset.Series[mode] ? mode : 0;
    const chosen = dataset.Series[chosenIdx];
    return [
      {
        Index: chosenIdx,
        Name: chosen.Name,
        Values: chosen.Values,
        Color: this.GetChartSeriesColor(chosenIdx),
      },
    ];
  }

  public GetChartMaxValue(dataset: SpreadsheetChartDataset): number {
    let max = 0;
    for (const s of dataset.Series) {
      for (const v of s.Values) {
        if (v != null && Number.isFinite(v) && v > max) max = v;
      }
    }
    return max > 0 ? max : 1;
  }

  public GetChartMaxValueForSeries(seriesList: ActiveChartSeriesItem[]): number {
    let max = 0;
    for (const s of seriesList) {
      for (const v of s.Values) {
        if (v != null && Number.isFinite(v) && v > max) max = v;
      }
    }
    return max > 0 ? max : 1;
  }

  public GetChartDomain(seriesList: ActiveChartSeriesItem[]): SpreadsheetChartDomain {
    const plotTop = 18;
    const plotBottom = 140;
    const plotHeight = plotBottom - plotTop;
    let minVal = 0;
    let maxVal = 0;
    for (const s of seriesList) {
      for (const v of s.Values) {
        if (v == null || !Number.isFinite(v)) continue;
        if (v < minVal) minVal = v;
        if (v > maxVal) maxVal = v;
      }
    }
    if (minVal > 0) minVal = 0;
    if (maxVal < 0) maxVal = 0;
    if (maxVal === minVal) {
      maxVal = 1;
    }
    const span = maxVal - minVal;
    const zeroY = span > 0 ? plotTop + (maxVal / span) * plotHeight : plotBottom;
    return {
      MinValue: minVal,
      MaxValue: maxVal,
      ZeroY: Math.round(zeroY * 10) / 10,
    };
  }

  public FormatChartValue(value: number): string {
    if (!Number.isFinite(value)) return '0';
    const abs = Math.abs(value);
    if (abs >= 1_000_000_000) {
      return `${(value / 1_000_000_000).toFixed(abs >= 10_000_000_000 ? 1 : 2).replace(/\.0+$/, '')}B`;
    }
    if (abs >= 1_000_000) {
      return `${(value / 1_000_000).toFixed(abs >= 10_000_000 ? 1 : 2).replace(/\.0+$/, '')}M`;
    }
    if (abs >= 1_000) {
      return `${(value / 1_000).toFixed(abs >= 100_000 ? 0 : 1).replace(/\.0$/, '')}K`;
    }
    if (Number.isInteger(value)) {
      return String(value);
    }
    return value.toFixed(1).replace(/\.0$/, '');
  }

  public GetChartCategoryTicks(categories: string[]): ChartCategoryTick[] {
    const count = categories.length;
    if (count === 0) return [];
    const plotLeft = 48;
    const plotRight = 362;
    const plotWidth = plotRight - plotLeft;
    const rotated = count >= 5;
    const maxLen = count >= 8 ? 11 : count >= 5 ? 14 : 18;
    return categories.map((cat, idx) => {
      const slotWidth = plotWidth / count;
      const x = plotLeft + slotWidth * idx + slotWidth / 2;
      const shortLabel = cat.length > maxLen ? `${cat.slice(0, maxLen - 1)}…` : cat;
      return {
        Index: idx,
        X: Math.round(x * 10) / 10,
        ShortLabel: shortLabel,
        FullLabel: cat,
        Rotated: rotated,
      };
    });
  }

  public GetChartBarRects(
    chart: SpreadsheetChartSpec,
    dataset: SpreadsheetChartDataset,
    activeSeries: ActiveChartSeriesItem[],
    _maxVal: number,
    domain?: SpreadsheetChartDomain,
  ): ChartBarRect[] {
    const categories = dataset.Categories;
    const catCount = categories.length;
    const seriesCount = activeSeries.length;
    if (catCount === 0 || seriesCount === 0) return [];

    const resolvedDomain = domain ?? this.GetChartDomain(activeSeries);
    const span = Math.max(1e-9, resolvedDomain.MaxValue - resolvedDomain.MinValue);
    const plotLeft = 48;
    const plotRight = 362;
    const plotTop = 18;
    const plotBottom = 140;
    const plotWidth = plotRight - plotLeft;
    const plotHeight = plotBottom - plotTop;
    const groupWidth = plotWidth / catCount;
    const groupPadding = Math.min(10, groupWidth * 0.18);
    const usableGroupWidth = Math.max(8, groupWidth - groupPadding * 2);
    const barGap = seriesCount > 1 ? 2 : 0;
    const barWidth = Math.max(4, (usableGroupWidth - barGap * (seriesCount - 1)) / seriesCount);

    const rects: ChartBarRect[] = [];
    for (let cIdx = 0; cIdx < catCount; cIdx++) {
      const groupStartX = plotLeft + cIdx * groupWidth + groupPadding;
      for (let sIdx = 0; sIdx < seriesCount; sIdx++) {
        const s = activeSeries[sIdx];
        const val = s.Values[cIdx];
        if (val == null || !Number.isFinite(val)) continue;
        const x = groupStartX + sIdx * (barWidth + barGap);
        let y: number;
        let height: number;
        if (val >= 0) {
          height = (val / span) * plotHeight;
          y = resolvedDomain.ZeroY - height;
        } else {
          height = (Math.abs(val) / span) * plotHeight;
          y = resolvedDomain.ZeroY;
        }
        rects.push({
          Key: `${chart.ChartID}-${s.Index}-${cIdx}`,
          SeriesIndex: sIdx,
          CategoryIndex: cIdx,
          SeriesName: s.Name,
          Category: categories[cIdx],
          X: Math.round(x * 10) / 10,
          Y: Math.round(y * 10) / 10,
          Width: Math.round(barWidth * 10) / 10,
          Height: Math.round(height * 10) / 10,
          Color: s.Color,
          Value: val,
          FormattedValue: this.FormatChartValue(val),
        });
      }
    }
    return rects;
  }

  public GetChartLineSeries(
    dataset: SpreadsheetChartDataset,
    activeSeries: ActiveChartSeriesItem[],
    _maxVal: number,
    chart?: SpreadsheetChartSpec,
    domain?: SpreadsheetChartDomain,
  ): ChartLineSeriesItem[] {
    const categories = dataset.Categories;
    const catCount = categories.length;
    if (catCount === 0 || activeSeries.length === 0) return [];

    const resolvedDomain = domain ?? this.GetChartDomain(activeSeries);
    const span = Math.max(1e-9, resolvedDomain.MaxValue - resolvedDomain.MinValue);
    const plotLeft = 48;
    const plotRight = 362;
    const plotTop = 18;
    const plotBottom = 140;
    const plotWidth = plotRight - plotLeft;
    const plotHeight = plotBottom - plotTop;
    const slotWidth = plotWidth / catCount;

    const showLabels = chart?.ShowDataLabels ?? (activeSeries.length === 1 && catCount <= 10);
    return activeSeries.flatMap((series, seriesIndex) => {
      const segments: ChartLinePoint[][] = [];
      let points: ChartLinePoint[] = [];
      series.Values.forEach((value, index) => {
        if (value == null || !Number.isFinite(value)) {
          points = [];
          return;
        }
        if (!points.length) segments.push(points);
        const x = plotLeft + slotWidth * (index + 0.5);
        const y = plotTop + (resolvedDomain.MaxValue - value) / span * plotHeight;
        points.push({
          Index: index, X: Math.round(x * 10) / 10, Y: Math.round(y * 10) / 10,
          LabelY: Math.round((value < 0 || y < 19 ? y + 12 : y - 7) * 10) / 10,
          Category: categories[index], Value: value, FormattedValue: this.FormatChartValue(value),
        });
      });
      return segments.map(segment => this.chartSegment(series, seriesIndex, segment, resolvedDomain.ZeroY, showLabels));
    });
  }

  private chartSegment(
    series: ActiveChartSeriesItem, index: number, points: ChartLinePoint[], zeroY: number, labels: boolean,
  ): ChartLineSeriesItem {
    const area = points.length < 2 ? '' :
      `M ${points[0].X} ${zeroY} ` + points.map(p => `L ${p.X} ${p.Y}`).join(' ') +
      ` L ${points[points.length - 1].X} ${zeroY} Z`;
    return {
      SeriesIndex: index, Name: series.Name, Color: series.Color,
      PolylinePoints: points.map(p => `${p.X},${p.Y}`).join(' '),
      AreaPath: area, ShowPointLabels: labels, Points: points,
    };
  }

  public HasNegativeChartValues(series: ActiveChartSeriesItem[]): boolean {
    return series.some(s => s.Values.some(value => value != null && value < 0));
  }

  public GetChartPieSlices(
    _chart: SpreadsheetChartSpec,
    dataset: SpreadsheetChartDataset,
    activeSeries: ActiveChartSeriesItem[],
  ): ChartPieSlice[] {
    const targetSeries = activeSeries[0];
    if (!targetSeries || dataset.Categories.length === 0) return [];

    if (this.HasNegativeChartValues(activeSeries)) return [];
    const positiveValues = dataset.Categories.flatMap((category, index) => {
      const value = targetSeries.Values[index];
      return value != null && Number.isFinite(value) && value > 0 ? [{ Category: category, Value: value }] : [];
    });
    const total = positiveValues.reduce((sum, item) => sum + item.Value, 0);
    if (!Number.isFinite(total) || total <= 0) return [];

    const nonZeroCount = positiveValues.length;
    const cx = 96;
    const cy = 90;
    const r = 62;
    let currentAngle = -Math.PI / 2;

    return positiveValues.map((item, idx) => {
      const frac = item.Value / total;
      const sweepAngle = frac * Math.PI * 2;
      const startAngle = currentAngle;
      const endAngle = currentAngle + sweepAngle;
      currentAngle = endAngle;

      const isFullCircle = nonZeroCount === 1 && item.Value > 0;
      const x1 = cx + r * Math.cos(startAngle);
      const y1 = cy + r * Math.sin(startAngle);
      const x2 = cx + r * Math.cos(endAngle);
      const y2 = cy + r * Math.sin(endAngle);
      const largeArc = sweepAngle > Math.PI ? 1 : 0;
      const path =
        item.Value <= 0
          ? ''
          : `M ${cx} ${cy} L ${x1.toFixed(2)} ${y1.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${x2.toFixed(2)} ${y2.toFixed(2)} Z`;

      const shortCat =
        item.Category.length > 15 ? `${item.Category.slice(0, 14)}…` : item.Category;

      return {
        Index: idx,
        Category: item.Category,
        ShortCategory: shortCat,
        RawValue: item.Value,
        FormattedValue: this.FormatChartValue(item.Value),
        PercentLabel: `${Math.round(frac * 100)}%`,
        Color: this.GetChartSeriesColor(idx),
        Path: path,
        IsFullCircle: isFullCircle,
      };
    });
  }

  public OnChartTypeChanged(chart: SpreadsheetChartSpec, nextType: SpreadsheetChartType): void {
    if (!this.CanEdit) return;
    chart.ChartType = nextType;
    this.commitChartStructureChange();
  }

  public CopySlideBlockDescriptorForChart(chart: SpreadsheetChartSpec): void {
    const blockDescriptor = {
      BlockID: `sheet-chart-${chart.ChartID}`,
      Kind: 'Artifact',
      Title: chart.Title,
      ArtifactID: this.artifactVersion?.ArtifactID || this.Workbook.WorkbookID,
      ArtifactType: 'Excel Spreadsheet',
      Mode: 'Live',
      Config: {
        SheetID: chart.SheetID,
        ChartID: chart.ChartID,
        SourceRange: chart.SourceRange,
      },
    };
    const json = JSON.stringify(blockDescriptor, null, 2);
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(json);
    }
    this.StatusBannerMessage = `Copied live Sheet Range Chart block (${chart.Title}) for MJ Slides / MJ Docs.`;
    this.cdr.markForCheck();
  }

  // ---------------------------------------------------------------------------
  // Embedded Inline OLE Whiteboard (§ 3.4.1)
  // ---------------------------------------------------------------------------

  private resolveArtifactsEntityId(provider: IMetadataProvider): string | undefined {
    return provider.EntityByName('MJ: Artifacts')?.ID;
  }

  private async resolveArtifactTypeId(
    provider: IMetadataProvider,
    typeName: string,
    user: UserInfo,
  ): Promise<string | undefined> {
    const metadataEngine = this.getScopedArtifactMetadataEngine();
    const cachedType =
      metadataEngine?.FindArtifactType(typeName) ??
      metadataEngine?.ArtifactTypes?.find(
        (t) => t.Name.trim().toLowerCase() === typeName.trim().toLowerCase(),
      );
    if (cachedType?.ID) {
      return cachedType.ID;
    }
    const rv = RunView.FromMetadataProvider(provider);
    const typeRes = await rv.RunView<{ ID: string }>(
      {
        EntityName: 'MJ: Artifact Types',
        ExtraFilter: `Name='${EscapeSQLString(typeName)}'`,
        Fields: ['ID'],
        MaxRows: 1,
        ResultType: 'simple',
      },
      user,
    );
    return typeRes.Success ? typeRes.Results?.[0]?.ID : undefined;
  }

  public OpenUniversalEmbedPicker(): void {
    if (!this.CanEdit) return;
    this.ShowUniversalEmbedPicker = true;
    this.cdr.markForCheck();
  }

  public OnSheetUniversalEmbedSelected(event: UniversalEmbedSelectionEvent): void | Promise<void> {
    this.ShowUniversalEmbedPicker = false;
    if (!this.CanEdit) return;
    const spec = event.Spec;
    if (spec.SourceKind === 'dashboard_part') {
      this.notifyError('Sheets cannot embed dashboard parts.');
      return;
    }
    const isDiagram = (event.ArtifactTypeName ?? '').trim().toLowerCase() === 'diagram';
    if (spec.SourceKind === 'artifact' && isDiagram && event.EmbedMode === 'Inline') {
      return this.insertInlineDelegatedDiagramEmbed(event);
    }
    this.commitSheetUniversalEmbedSelection(event, spec.TargetId, spec.VersionId ?? null, event.EmbedMode);
  }

  private async insertInlineDelegatedDiagramEmbed(event: UniversalEmbedSelectionEvent): Promise<void> {
    const hostArtifactId = (this.artifactVersion?.ArtifactID ?? '').trim();
    const provider = this.getSafeProvider();
    const user = this.resolveCurrentUser();
    const gqlProvider = provider as (IMetadataProvider & {
      ExecuteGQL?: (q: string, vars?: Record<string, unknown>) => Promise<{
        CreateInlineDelegatedArtifact?: {
          Success: boolean;
          ErrorMessage?: string;
          ArtifactID?: string;
          VersionID?: string;
        } | null;
      }>;
    }) | null;
    if (!hostArtifactId || !provider || !user || typeof gqlProvider?.ExecuteGQL !== 'function') {
      this.notifyError('Inline delegated diagram copies require a saved host workbook with server GraphQL access.');
      return;
    }
    try {
      const rv = RunView.FromMetadataProvider(provider);
      const sourceId = event.Spec.TargetId;
      const versionFilter = event.Spec.VersionId
        ? `ArtifactID='${EscapeSQLString(sourceId)}' AND ID='${EscapeSQLString(event.Spec.VersionId)}'`
        : `ArtifactID='${EscapeSQLString(sourceId)}'`;
      const verRes = await rv.RunView<{ ID: string; Content?: string | null }>(
        {
          EntityName: 'MJ: Artifact Versions',
          ExtraFilter: versionFilter,
          OrderBy: 'VersionNumber DESC',
          Fields: ['ID', 'Content'],
          MaxRows: 1,
          ResultType: 'simple',
        },
        user,
      );
      const initialContent = verRes.Success ? (verRes.Results?.[0]?.Content ?? '') : '';
      if (!initialContent.trim()) {
        this.notifyError('Could not load source diagram content to create an inline delegated copy.');
        return;
      }
      const gqlRes = await gqlProvider.ExecuteGQL(
        `mutation CreateInlineDelegatedArtifact(
          $hostArtifactId: String!
          $name: String!
          $artifactTypeName: String!
          $initialContent: String!
        ) {
          CreateInlineDelegatedArtifact(
            hostArtifactId: $hostArtifactId
            name: $name
            artifactTypeName: $artifactTypeName
            initialContent: $initialContent
          ) {
            Success ErrorMessage ArtifactID VersionID
          }
        }`,
        {
          hostArtifactId,
          name: event.Label || 'Embedded Diagram',
          artifactTypeName: 'Diagram',
          initialContent,
        },
      );
      if (this.isComponentDestroyed) return;
      const created = gqlRes?.CreateInlineDelegatedArtifact;
      if (!created?.Success || !created.ArtifactID) {
        this.notifyError(created?.ErrorMessage || 'Failed to create inline delegated diagram copy.');
        return;
      }
      this.commitSheetUniversalEmbedSelection(event, created.ArtifactID, null, 'Inline');
    } catch (err) {
      LogError(err);
      this.notifyError(err instanceof Error ? err.message : 'Failed to create inline delegated diagram copy.');
    }
  }

  private commitSheetUniversalEmbedSelection(
    event: UniversalEmbedSelectionEvent,
    resolvedArtifactId: string,
    resolvedVersionId: string | null,
    resolvedEmbedMode?: 'Link' | 'Inline',
  ): void {
    const spec = event.Spec;
    if (spec.SourceKind === 'dashboard_part') {
      return;
    }
    const embedId = `emb-${Date.now()}-${(this.ActiveSheet.EmbeddedArtifacts?.length ?? 0) + 1}`;
    const targetDisplayMode: EmbedDisplayMode = spec.DisplayMode ?? 'live';
    const isWorkflow = (event.ArtifactTypeName ?? '').trim().toLowerCase() === 'workflow';
    const embedSpec: SpreadsheetEmbeddedArtifactSpec = {
      EmbedID: embedId,
      Title: event.Label,
      ArtifactID: spec.SourceKind === 'artifact' ? resolvedArtifactId : '',
      ArtifactVersionID: resolvedVersionId,
      ArtifactTypeName: event.ArtifactTypeName || {
        user_view: event.ViewTypeName || 'User View',
        saved_query: 'Saved Query',
        component_spec: 'Component',
        entity_records: 'Entity Records',
        artifact: 'Artifact',
      }[spec.SourceKind],
      AnchorCell: this.ActiveCellAddress,
      WidthPx: 560,
      HeightPx: 380,
      AllowInlineEdit: !isWorkflow,
      SourceKind: spec.SourceKind,
      TargetID: spec.SourceKind === 'artifact' ? resolvedArtifactId : spec.TargetId,
      EntityName: event.EntityName,
      ViewTypeOverride: spec.ViewTypeOverride ?? null,
      ...(event.PageID ? { PageID: event.PageID } : isWorkflow ? { PageID: 'flow' } : {}),
      ...(resolvedEmbedMode ? { EmbedMode: isWorkflow ? 'Link' : resolvedEmbedMode } : {}),
      DisplayMode: targetDisplayMode === 'snapshot' ? 'live' : targetDisplayMode,
    };

    // P1 #5: Never write an unsigned/empty DisplayMode:'snapshot' embed into the workbook.
    // Route snapshot insertion through the acknowledged server freeze workflow first.
    if (targetDisplayMode === 'snapshot') {
      this.PromptFreezeSheetEmbed(embedSpec, true);
      return;
    }

    if (!this.ActiveSheet.EmbeddedArtifacts) {
      this.ActiveSheet.EmbeddedArtifacts = [];
    }
    this.ActiveSheet.EmbeddedArtifacts.push(embedSpec);
    this.CollaborationSession?.UpdateWorksheetStructure(this.ActiveSheet, this.Workbook);
    this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
    this.cdr.markForCheck();
  }

  public PromptFreezeSheetEmbed(embedSpec: SpreadsheetEmbeddedArtifactSpec, isNew: boolean): void {
    if (!this.CanEdit) return;
    this.PendingFreezeSheetEmbed = embedSpec;
    this.PendingFreezeSheetEmbedIsNew = isNew;
    this.pendingFreezeSheetEmbedSheetId = this.ActiveSheet?.SheetID ?? null;
    this.FreezeSheetEmbedAcknowledged = false;
    this.cdr.markForCheck();
  }

  public CancelFreezeSheetEmbed(): void {
    this.PendingFreezeSheetEmbed = null;
    this.PendingFreezeSheetEmbedIsNew = false;
    this.pendingFreezeSheetEmbedSheetId = null;
    this.FreezeSheetEmbedAcknowledged = false;
    this.cdr.markForCheck();
  }

  public async ConfirmFreezeSheetEmbed(): Promise<void> {
    if (!this.PendingFreezeSheetEmbed || !this.FreezeSheetEmbedAcknowledged || !this.CanEdit) {
      return;
    }
    const target = this.PendingFreezeSheetEmbed;
    const isNew = this.PendingFreezeSheetEmbedIsNew;
    const originSheetId = this.pendingFreezeSheetEmbedSheetId || this.ActiveSheet?.SheetID || '';
    const originSheetRef =
      (originSheetId ? this.Workbook.Worksheets.find((ws) => ws.SheetID === originSheetId) : undefined) ??
      this.ActiveSheet;
    const hostArtifactId = this.artifactVersion?.ArtifactID;
    this.PendingFreezeSheetEmbed = null;
    this.PendingFreezeSheetEmbedIsNew = false;
    this.pendingFreezeSheetEmbedSheetId = null;
    this.FreezeSheetEmbedAcknowledged = false;

    const provider = this.getSafeProvider();
    if (!provider) {
      this.notifyError('Cannot freeze embedded snapshot: metadata provider unavailable.');
      return;
    }

    try {
      const isRefreeze = this.isFrozenSheetEmbed(target);
      const baseSpec = this.sheetEmbedToBlockSpec(target, isRefreeze ? 'Frozen' : 'Live');
      const blockSpec: DocumentBlockSpec = isRefreeze
        ? DocumentLiveBlockEngine.Instance.UnfreezeBlock(baseSpec)
        : { ...baseSpec, Mode: 'Live', FrozenSnapshot: undefined };
      const res = await this.collaborationService.FreezeLiveBlock(
        blockSpec,
        true,
        hostArtifactId,
        provider,
      );
      if (this.isComponentDestroyed) {
        return;
      }
      if (!res.Success || !res.UpdatedSpec?.FrozenSnapshot) {
        this.notifyError(res.ErrorMessage || 'Failed to capture signed snapshot on server.');
        return;
      }

      const targetSheet =
        (originSheetId ? this.Workbook.Worksheets.find((ws) => ws.SheetID === originSheetId) : undefined) ??
        originSheetRef;
      if (!targetSheet) {
        return;
      }

      const liveTarget = isNew
        ? target
        : (targetSheet.EmbeddedArtifacts?.find((e) => e.EmbedID === target.EmbedID) ?? target);
      const applyFrozenFields = (item: SpreadsheetEmbeddedArtifactSpec): void => {
        item.DisplayMode = 'snapshot';
        item.Mode = 'Frozen';
        item.FrozenSnapshot = res.UpdatedSpec!.FrozenSnapshot;
        if (res.UpdatedSpec!.VersionID) {
          item.ArtifactVersionID = res.UpdatedSpec!.VersionID;
          item.VersionID = res.UpdatedSpec!.VersionID;
        }
        if (res.UpdatedSpec!.PageID) {
          item.PageID = res.UpdatedSpec!.PageID;
        }
        if (res.UpdatedSpec!.ArtifactType) {
          item.ArtifactTypeName = res.UpdatedSpec!.ArtifactType;
        }
      };
      applyFrozenFields(liveTarget);
      if (liveTarget !== target) {
        applyFrozenFields(target);
      }
      this.sheetEmbedSpecCache?.delete(liveTarget.EmbedID);
      this.liveEmbedExportResults?.delete(liveTarget.EmbedID);
      if (this.EmbeddedArtifactVersions) {
        delete this.EmbeddedArtifactVersions[liveTarget.EmbedID];
      }
      if (isNew) {
        if (!targetSheet.EmbeddedArtifacts) {
          targetSheet.EmbeddedArtifacts = [];
        }
        targetSheet.EmbeddedArtifacts.push(liveTarget);
      }
      this.withLocalSessionSync(() => {
        this.CollaborationSession?.UpdateWorksheetStructure(targetSheet, this.Workbook);
      });
      this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
      this.cdr.markForCheck();
    } catch (err) {
      LogError(err);
      this.notifyError(err instanceof Error ? err.message : 'Failed to capture signed snapshot.');
    }
  }

  private sheetEmbedToBlockSpec(
    emb: SpreadsheetEmbeddedArtifactSpec,
    mode: 'Live' | 'Frozen' = 'Live',
  ): DocumentBlockSpec {
    const kind = emb.SourceKind ?? 'artifact';
    const targetId = emb.TargetID || emb.ArtifactID || '';
    if (kind === 'user_view' || kind === 'entity_records') {
      return {
        BlockID: emb.EmbedID,
        Kind: 'EntityView',
        Title: emb.Title,
        Mode: mode,
        EntityName: emb.EntityName,
        ViewID: kind === 'user_view' ? targetId : undefined,
        ViewTypeOverride: emb.ViewTypeOverride ?? null,
        EmbedDisplayMode: 'snapshot',
        ...(mode === 'Frozen' && emb.FrozenSnapshot ? { FrozenSnapshot: emb.FrozenSnapshot } : {}),
      };
    }
    if (kind === 'saved_query') {
      return {
        BlockID: emb.EmbedID,
        Kind: 'SavedQuery',
        Title: emb.Title,
        Mode: mode,
        QueryID: targetId,
        EmbedDisplayMode: 'snapshot',
        ...(mode === 'Frozen' && emb.FrozenSnapshot ? { FrozenSnapshot: emb.FrozenSnapshot } : {}),
      };
    }
    if (kind === 'component_spec') {
      return {
        BlockID: emb.EmbedID,
        Kind: 'InteractiveComponent',
        Title: emb.Title,
        Mode: mode,
        ComponentID: targetId,
        ComponentName: emb.Title,
        EmbedDisplayMode: 'snapshot',
        ...(mode === 'Frozen' && emb.FrozenSnapshot ? { FrozenSnapshot: emb.FrozenSnapshot } : {}),
      };
    }
    return BuildEmbeddedArtifactBlockSpec(emb, mode);
  }

  private isFrozenSheetEmbed(emb: SpreadsheetEmbeddedArtifactSpec): boolean {
    if (emb.DisplayMode === 'live' || emb.DisplayMode === 'card') {
      return false;
    }
    return emb.DisplayMode === 'snapshot' || emb.Mode === 'Frozen' || Boolean(emb.FrozenSnapshot);
  }

  public IsUniversalFrameEmbed(emb: SpreadsheetEmbeddedArtifactSpec): boolean {
    if (this.isFrozenSheetEmbed(emb)) {
      return true;
    }
    if (IsProtectedDiagramLeafType(emb.ArtifactTypeName)) {
      return true;
    }
    if (emb.SourceKind && emb.SourceKind !== 'artifact') {
      return true;
    }
    if (emb.SourceKind === 'artifact' && !this.EmbeddedArtifactVersions[emb.EmbedID]) {
      return true;
    }
    return false;
  }

  public GetEmbedSpecForSheetEmbed(emb: SpreadsheetEmbeddedArtifactSpec): EmbedContractSpec {
    const sourceKind = emb.SourceKind ?? 'artifact';
    const targetId = emb.TargetID || emb.ArtifactID || '';
    const displayMode: EmbedDisplayMode = this.isFrozenSheetEmbed(emb)
      ? 'snapshot'
      : (emb.DisplayMode ?? 'live');
    const viewTypeOverride = NormalizeBuiltInViewTypeName(emb.ViewTypeOverride ?? null);
    const pinnedVersionId = emb.VersionID ?? emb.ArtifactVersionID ?? null;
    const key = `${sourceKind}|${targetId}|${pinnedVersionId ?? ''}|${emb.PageID ?? ''}|${displayMode}|${viewTypeOverride ?? ''}|${emb.Title}|${emb.HeightPx}`;
    const cached = this.sheetEmbedSpecCache.get(emb.EmbedID);
    if (cached && cached.key === key) {
      return cached.spec;
    }
    const spec: EmbedContractSpec = {
      SourceKind: sourceKind,
      TargetId: targetId,
      VersionId: pinnedVersionId,
      DisplayMode: displayMode,
      ViewTypeOverride: viewTypeOverride,
      TitleOverride: emb.Title,
      HeightPx: emb.HeightPx && emb.HeightPx > 0 ? emb.HeightPx : 360,
    };
    this.sheetEmbedSpecCache.set(emb.EmbedID, { key, spec });
    return spec;
  }

  public OnSheetEmbedDisplayModeChanged(emb: SpreadsheetEmbeddedArtifactSpec, mode: EmbedDisplayMode): void {
    const liveEmb = this.ActiveSheet.EmbeddedArtifacts?.find((e) => e.EmbedID === emb.EmbedID) ?? emb;
    if (mode === 'snapshot' && !liveEmb.FrozenSnapshot) {
      this.PromptFreezeSheetEmbed(liveEmb, false);
      return;
    }
    const applyMode = (item: SpreadsheetEmbeddedArtifactSpec): void => {
      item.DisplayMode = mode;
      if (mode === 'snapshot') {
        item.Mode = 'Frozen';
      } else {
        const clearFreezePinnedVersion = item.FrozenSnapshot?.VersionPinnedByFreeze === true;
        const clearFreezePinnedPage = item.FrozenSnapshot?.PagePinnedByFreeze === true;
        delete item.FrozenSnapshot;
        item.Mode = 'Live';
        if (clearFreezePinnedVersion) {
          item.VersionID = null;
          item.ArtifactVersionID = null;
        }
        if (clearFreezePinnedPage) {
          delete item.PageID;
        }
      }
    };
    applyMode(liveEmb);
    if (liveEmb !== emb) {
      applyMode(emb);
    }
    if (mode === 'snapshot') {
      if (this.EmbeddedArtifactVersions) {
        delete this.EmbeddedArtifactVersions[liveEmb.EmbedID];
      }
    } else if (
      mode === 'live' &&
      liveEmb.ArtifactID &&
      !IsProtectedDiagramLeafType(liveEmb.ArtifactTypeName) &&
      !this.EmbeddedArtifactVersions?.[liveEmb.EmbedID]
    ) {
      void this.hydrateEmbeddedArtifactVersions();
    }
    this.sheetEmbedSpecCache?.delete(liveEmb.EmbedID);
    this.withLocalSessionSync(() => {
      this.CollaborationSession?.UpdateWorksheetStructure(this.ActiveSheet, this.Workbook);
    });
    this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
    this.cdr.markForCheck();
  }

  public OnSheetEmbedViewTypeChanged(
    emb: SpreadsheetEmbeddedArtifactSpec,
    viewType: BuiltInViewTypeName | null,
  ): void {
    emb.ViewTypeOverride = viewType;
    this.CollaborationSession?.UpdateWorksheetStructure(this.ActiveSheet, this.Workbook);
    this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
    this.cdr.markForCheck();
  }

  public OnSheetEmbedOpenInTab(event: EmbedOpenInTabEvent): void {
    if (event.SourceKind === 'user_view' || event.SourceKind === 'entity_records') {
      const queryParams: Record<string, string> = {};
      if (event.EntityName) queryParams['entity'] = event.EntityName;
      if (event.SourceKind === 'user_view' && event.TargetId) queryParams['viewId'] = event.TargetId;
      this.navigationRequest?.emit({ appName: 'Data Explorer', navItemName: 'Data', queryParams });
    } else if (event.SourceKind === 'saved_query') {
      this.navigationRequest?.emit({
        appName: 'Data Explorer',
        navItemName: 'Queries',
        queryParams: { queryId: event.TargetId },
      });
    } else if (event.SourceKind === 'dashboard_part' || event.SourceKind === 'component_spec') {
      this.StatusBannerMessage = 'Opening this embed in a separate tab is unsupported.';
      this.cdr.markForCheck();
    } else if (event.SourceKind === 'artifact') {
      this.navigationRequest?.emit({
        navItemName: 'Artifacts',
        ArtifactID: event.TargetId,
        ArtifactName: event.ArtifactTypeName,
      });
    } else {
      const exhaustive: never = event.SourceKind;
      throw new Error(`Unsupported embed source ${exhaustive}`);
    }
  }

  public RemoveEmbeddedArtifact(emb: SpreadsheetEmbeddedArtifactSpec): void {
    if (!this.CanEdit || !this.ActiveSheet.EmbeddedArtifacts) return;
    this.ActiveSheet.EmbeddedArtifacts = this.ActiveSheet.EmbeddedArtifacts.filter(
      (e) => e.EmbedID !== emb.EmbedID,
    );
    delete this.EmbeddedArtifactVersions[emb.EmbedID];
    this.sheetEmbedSpecCache?.delete(emb.EmbedID);
    this.liveEmbedExportResults?.delete(emb.EmbedID);
    this.CollaborationSession?.UpdateWorksheetStructure(this.ActiveSheet, this.Workbook);
    this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
    this.cdr.markForCheck();
  }

  public async AddEmbeddedWhiteboardOnSheet(): Promise<void> {
    if (!this.CanEdit) return;
    const hostArtifactId = this.artifactVersion?.ArtifactID;
    const md = this.getSafeProvider();
    const user = this.resolveCurrentUser();
    if (!hostArtifactId || !md || !user) {
      this.notifyError('Cannot create embedded Whiteboard: host workbook must be saved with an active provider.');
      return;
    }

    const wbTitle = `${this.ActiveSheet.Name} Architecture Board`;
    const emptyWhiteboardJson = JSON.stringify({
      version: 1,
      activePageId: 'page-1',
      pages: [{ id: 'page-1', name: 'Page 1', items: [] }],
    });

    try {
      const artifactsEntityId = this.resolveArtifactsEntityId(md);
      if (!artifactsEntityId) {
        this.notifyError('Cannot create embedded Whiteboard: MJ: Artifacts entity metadata unavailable.');
        return;
      }

      const rv = RunView.FromMetadataProvider(md);
      const [hostArtRes, wbTypeId] = await Promise.all([
        rv.RunView<{ ID: string; EnvironmentID?: string }>(
          {
            EntityName: 'MJ: Artifacts',
            ExtraFilter: `ID='${EscapeSQLString(hostArtifactId)}'`,
            Fields: ['ID', 'EnvironmentID'],
            MaxRows: 1,
            ResultType: 'simple',
          },
          user,
        ),
        this.resolveArtifactTypeId(md, 'Whiteboard', user),
      ]);

      if (!wbTypeId) {
        this.notifyError('Artifact type "Whiteboard" could not be resolved.');
        return;
      }

      const hostEnvId = hostArtRes.Success ? hostArtRes.Results?.[0]?.EnvironmentID : undefined;
      const childArt = await md.GetEntityObject<MJArtifactEntity>('MJ: Artifacts', user);
      childArt.NewRecord();
      childArt.Name = wbTitle;
      childArt.Description = `Inline Whiteboard embedded in worksheet ${this.ActiveSheet.Name}`;
      childArt.TypeID = wbTypeId;
      childArt.UserID = user.ID;
      if (hostEnvId) {
        childArt.EnvironmentID = hostEnvId;
      }
      childArt.DelegateEntityID = artifactsEntityId;
      childArt.DelegateRecordID = hostArtifactId;

      const savedArt = await childArt.Save();
      if (!savedArt || !childArt.ID) {
        const msg = childArt.LatestResult?.Message || 'Failed to save embedded Whiteboard artifact.';
        LogError(msg);
        this.notifyError(msg);
        return;
      }

      const childVer = await md.GetEntityObject<MJArtifactVersionEntity>(
        'MJ: Artifact Versions',
        user,
      );
      childVer.NewRecord();
      childVer.ArtifactID = childArt.ID;
      childVer.VersionNumber = 1;
      childVer.Name = wbTitle;
      childVer.UserID = user.ID;
      childVer.Content = emptyWhiteboardJson;

      const savedVer = await childVer.Save();
      if (!savedVer || !childVer.ID) {
        const msg = childVer.LatestResult?.Message || 'Failed to save initial Whiteboard version.';
        LogError(msg);
        this.notifyError(msg);
        return;
      }

      const embedId = `emb-${Date.now()}-${(this.ActiveSheet.EmbeddedArtifacts?.length ?? 0) + 1}`;
      this.EmbeddedArtifactVersions[embedId] = childVer;

      const embedSpec: SpreadsheetEmbeddedArtifactSpec = {
        EmbedID: embedId,
        ArtifactID: childArt.ID,
        ArtifactVersionID: childVer.ID,
        ArtifactTypeName: 'Whiteboard',
        DriverClass: 'WhiteboardArtifactViewerPlugin',
        Title: wbTitle,
        AnchorCell: this.ActiveCellAddress,
        WidthPx: 420,
        HeightPx: 220,
        AllowInlineEdit: true,
        InlineContentJSON: emptyWhiteboardJson,
      };

      if (!this.ActiveSheet.EmbeddedArtifacts) {
        this.ActiveSheet.EmbeddedArtifacts = [];
      }
      this.ActiveSheet.EmbeddedArtifacts.push(embedSpec);
      this.CollaborationSession?.UpdateWorksheetStructure(this.ActiveSheet, this.Workbook);
      this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
      this.cdr.markForCheck();
    } catch (err) {
      LogError(err);
      this.notifyError(err instanceof Error ? err.message : 'Failed to create embedded Whiteboard.');
    }
  }

  private buildInlineFallbackArtifactVersion(
    emb: SpreadsheetEmbeddedArtifactSpec,
  ): MJArtifactVersionEntity {
    const version = Object.create(MJArtifactVersionEntity.prototype) as MJArtifactVersionEntity;
    Object.defineProperties(version, {
      ID: { value: emb.ArtifactVersionID || emb.EmbedID, configurable: true, writable: true, enumerable: true },
      ArtifactID: { value: emb.ArtifactID, configurable: true, writable: true, enumerable: true },
      Name: { value: emb.Title, configurable: true, writable: true, enumerable: true },
      Content: { value: emb.InlineContentJSON || '', configurable: true, writable: true, enumerable: true },
      ContentMode: { value: 'Text', configurable: true, writable: true, enumerable: true },
    });
    return version;
  }

  private async hydrateEmbeddedArtifactVersions(): Promise<void> {
    if (this.isGuestSnapshotMode) {
      return;
    }
    const gen = this.sessionInitGeneration;
    this.EmbeddedArtifactErrors = {};
    const embeds: SpreadsheetEmbeddedArtifactSpec[] = [];
    for (const ws of this.Workbook.Worksheets) {
      for (const emb of ws.EmbeddedArtifacts ?? []) {
        if (this.isFrozenSheetEmbed(emb) || IsProtectedDiagramLeafType(emb.ArtifactTypeName)) {
          if (this.EmbeddedArtifactVersions) {
            delete this.EmbeddedArtifactVersions[emb.EmbedID];
          }
          continue;
        }
        if (emb.ArtifactID && !this.EmbeddedArtifactVersions[emb.EmbedID]) {
          embeds.push(emb);
        }
      }
    }
    if (embeds.length === 0) return;

    const ancestors = this.EffectiveAncestorArtifactIDs;
    const validEmbeds: SpreadsheetEmbeddedArtifactSpec[] = [];
    for (const emb of embeds) {
      if (ancestors.size >= MJ_MAX_EMBED_DEPTH) {
        this.EmbeddedArtifactErrors[emb.EmbedID] = `Maximum embed depth reached (${MJ_MAX_EMBED_DEPTH}).`;
        continue;
      }
      if (ancestors.has(emb.ArtifactID.toLowerCase())) {
        this.EmbeddedArtifactErrors[emb.EmbedID] = 'Circular embedded artifact reference blocked.';
        continue;
      }
      if (!IsValidUUID(emb.ArtifactID)) {
        if (emb.InlineContentJSON) {
          this.EmbeddedArtifactVersions[emb.EmbedID] = this.buildInlineFallbackArtifactVersion(emb);
        } else {
          this.EmbeddedArtifactErrors[emb.EmbedID] =
            `Embedded artifact reference "${emb.ArtifactID}" is not a valid artifact UUID.`;
        }
        continue;
      }
      if (emb.ArtifactVersionID && !IsValidUUID(emb.ArtifactVersionID)) {
        this.EmbeddedArtifactErrors[emb.EmbedID] =
          `Embedded artifact version "${emb.ArtifactVersionID}" is not a valid UUID.`;
        continue;
      }
      validEmbeds.push(emb);
    }

    if (Object.keys(this.EmbeddedArtifactErrors).length > 0) {
      this.cdr.markForCheck();
    }

    const provider = this.getSafeProvider();
    const user = this.resolveCurrentUser();
    if (!provider || !user) {
      for (const emb of validEmbeds) {
        if (emb.InlineContentJSON) {
          this.EmbeddedArtifactVersions[emb.EmbedID] = this.buildInlineFallbackArtifactVersion(emb);
        } else {
          this.EmbeddedArtifactErrors[emb.EmbedID] =
            `Unable to load embedded ${emb.ArtifactTypeName} "${emb.Title}" (offline).`;
        }
      }
      this.cdr.markForCheck();
      return;
    }
    if (validEmbeds.length === 0) return;

    try {
      const rv = RunView.FromMetadataProvider(provider);
      for (const emb of validEmbeds) {
        if (this.isComponentDestroyed || gen !== this.sessionInitGeneration) {
          return;
        }
        const filter = emb.ArtifactVersionID
          ? `ID = '${EscapeSQLString(emb.ArtifactVersionID)}' AND ArtifactID = '${EscapeSQLString(emb.ArtifactID)}'`
          : `ArtifactID = '${EscapeSQLString(emb.ArtifactID)}'`;
        const res = await rv.RunView<MJArtifactVersionEntity>(
          {
            EntityName: 'MJ: Artifact Versions',
            ExtraFilter: filter,
            OrderBy: 'VersionNumber DESC',
            MaxRows: 1,
            ResultType: 'entity_object',
          },
          user,
        );
        if (this.isComponentDestroyed || gen !== this.sessionInitGeneration) {
          return;
        }
        if (res.Success && res.Results && res.Results.length > 0) {
          this.EmbeddedArtifactVersions[emb.EmbedID] = res.Results[0];
        } else if (emb.InlineContentJSON) {
          this.EmbeddedArtifactVersions[emb.EmbedID] = this.buildInlineFallbackArtifactVersion(emb);
        } else {
          this.EmbeddedArtifactErrors[emb.EmbedID] =
            res.ErrorMessage || `Unable to load embedded ${emb.ArtifactTypeName} "${emb.Title}".`;
        }
      }
      this.cdr.markForCheck();
    } catch (err) {
      LogError(err);
      for (const emb of validEmbeds) {
        if (!this.EmbeddedArtifactVersions[emb.EmbedID] && emb.InlineContentJSON) {
          this.EmbeddedArtifactVersions[emb.EmbedID] = this.buildInlineFallbackArtifactVersion(emb);
        }
      }
      this.cdr.markForCheck();
    }
  }

  public async OnEmbeddedArtifactCommitted(
    embed: SpreadsheetEmbeddedArtifactSpec,
    nextContent: string,
  ): Promise<void> {
    if (!this.CanEdit) return;
    const md = this.getSafeProvider();
    const user = this.resolveCurrentUser();
    if (!embed.ArtifactID || !md || !user) {
      this.notifyError('Cannot commit embedded artifact edits: metadata provider or user context unavailable.');
      return;
    }

    try {
      const rv = RunView.FromMetadataProvider(md);
      const maxRes = await rv.RunView<{ ID: string; VersionNumber: number }>(
        {
          EntityName: 'MJ: Artifact Versions',
          ExtraFilter: `ArtifactID = '${EscapeSQLString(embed.ArtifactID)}'`,
          OrderBy: 'VersionNumber DESC',
          Fields: ['ID', 'VersionNumber'],
          MaxRows: 1,
          ResultType: 'simple',
        },
        user,
      );
      const currentMax =
        maxRes.Success && maxRes.Results?.[0]?.VersionNumber ? maxRes.Results[0].VersionNumber : 0;
      const nextVersionNumber = currentMax + 1;

      const nextVer = await md.GetEntityObject<MJArtifactVersionEntity>('MJ: Artifact Versions', user);
      nextVer.NewRecord();
      nextVer.ArtifactID = embed.ArtifactID;
      nextVer.VersionNumber = nextVersionNumber;
      nextVer.Name = embed.Title;
      nextVer.UserID = user.ID;
      nextVer.Content = nextContent;
      const embedConfig = BuildArtifactVersionConfigurationWithPreview(
        null,
        nextContent,
        null,
        embed.Title,
      );
      if (embedConfig) {
        nextVer.Configuration = embedConfig;
      }

      const saved = await nextVer.Save();
      if (!saved || !nextVer.ID) {
        const msg = nextVer.LatestResult?.Message || 'Failed to save embedded artifact version.';
        LogError(msg);
        this.notifyError(msg);
        return;
      }

      embed.InlineContentJSON = nextContent;
      this.EmbeddedArtifactVersions[embed.EmbedID] = nextVer;
      if (embed.ArtifactVersionID) {
        embed.ArtifactVersionID = nextVer.ID;
      }
      this.CollaborationSession?.UpdateWorksheetStructure(this.ActiveSheet, this.Workbook);
      this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
      this.cdr.markForCheck();
    } catch (err) {
      LogError(err);
      this.notifyError(err instanceof Error ? err.message : 'Failed to save embedded artifact version.');
    }
  }

  // ---------------------------------------------------------------------------
  // Anchored SheetRange Comments (§ 3.5 / #6281)
  // ---------------------------------------------------------------------------

  public ToggleCommentsDrawer(): void {
    this.overlayOpen = false;
    this.ShowCommentsDrawer = !this.ShowCommentsDrawer;
    this.cdr.markForCheck();
  }

  public ToggleInlineSuggestions(): void {
    this.ShowInlineSuggestions = !this.ShowInlineSuggestions;
    this.cdr.markForCheck();
  }

  public SetCommentStatusFilter(filter: 'all' | 'open' | 'resolved'): void {
    this.CommentStatusFilter = filter;
    this.cdr.markForCheck();
  }

  public FormatRelativeTime(isoDate: string | undefined): string {
    if (!isoDate) return '';
    const parsedMs = new Date(isoDate).getTime();
    if (!Number.isFinite(parsedMs)) return '';
    const diffSec = Math.max(0, Math.floor((Date.now() - parsedMs) / 1000));
    if (diffSec < 60) return 'Just now';
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin}m`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return `${diffHr}h`;
    const diffDays = Math.floor(diffHr / 24);
    if (diffDays < 30) return `${diffDays}d`;
    return new Date(parsedMs).toLocaleDateString();
  }

  public GetCellPendingSuggestions(
    rowIndex: number,
    colIndex: number,
  ): SpreadsheetCellSuggestionSpec[] {
    if (!this.CellSuggestions || this.CellSuggestions.length === 0) {
      return [];
    }
    const activeSheet = this.ActiveSheet;
    if (!activeSheet) {
      return [];
    }
    const activeSheetId = activeSheet.SheetID;
    const activeSheetNameLower = (activeSheet.Name ?? '').trim().toLowerCase();
    const matches: SpreadsheetCellSuggestionSpec[] = [];
    for (const sug of this.CellSuggestions) {
      if ((sug.Status ?? '').toLowerCase() !== 'pending') {
        continue;
      }
      const sugSheetKey = (sug.SheetID ?? '').trim();
      if (
        sugSheetKey &&
        !UUIDsEqual(sugSheetKey, activeSheetId) &&
        sugSheetKey.toLowerCase() !== activeSheetNameLower
      ) {
        continue;
      }
      const segments = (sug.Range ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
      if (segments.some((segment) => this.isCellInsideRangeString(rowIndex, colIndex, segment))) {
        matches.push(sug);
      }
    }
    return matches;
  }

  public GetSuggestedDisplayValue(suggestion: SpreadsheetCellSuggestionSpec, cell?: SpreadsheetCellSpec): string {
    const raw = String(suggestion.ProposedValue ?? '');
    if (!cell?.Style || !raw.trim()) return raw;
    const { Value } = ParseSpreadsheetScalarInput(raw, cell.Style);
    return typeof Value === 'number' ? SpreadsheetEngine.Instance.FormatCellValue(Value, cell.Style) : raw;
  }

  public GetSuggestionNumericDeltaBadge(
    sug: SpreadsheetCellSuggestionSpec,
    cell?: SpreadsheetCellSpec,
  ): string | null {
    const currentRaw = sug.CurrentDisplayValue || (cell ? this.GetCellDisplayText(cell) : '');
    const currentNum = cell?.ComputedValue ?? cell?.RawValue ?? ParseSpreadsheetScalarInput(currentRaw, cell?.Style).Value;
    const proposedNum = ParseSpreadsheetScalarInput(sug.ProposedValue, cell?.Style).Value;
    if (typeof currentNum !== 'number' || typeof proposedNum !== 'number') return null;
    const delta = proposedNum - currentNum;
    if (!Number.isFinite(delta) || delta === 0) {
      return null;
    }
    const sign = delta > 0 ? '+' : '-';
    if (cell?.Style?.FormatType === 'currency' || cell?.Style?.NumberFormatPattern?.includes('$')) {
      return sign + compactCurrency.format(Math.abs(delta)).replace(/K$/, 'k');
    }
    const absFormatted = Math.abs(delta).toLocaleString(undefined, { maximumFractionDigits: 2 });
    return `${sign}${absFormatted}`;
  }

  private resolveCommentMentionsForDispatch(
    body: string,
    event?: CommentComposerSubmitEvent,
  ): { AgentMentions: CommentMentionItem[]; AgentMode: CommentAgentMode } {
    if (event) {
      return {
        AgentMentions: event.AgentMentions ?? [],
        AgentMode: event.AgentMode || 'suggest',
      };
    }
    const structured = ExtractCommentMentionsByType(body);
    if (structured.UserMentions.length > 0 || structured.AgentMentions.length > 0) {
      return {
        AgentMentions: structured.AgentMentions,
        AgentMode: 'suggest',
      };
    }
    const legacyHandles = ExtractAnchoredCommentMentions(body);
    return {
      AgentMentions: legacyHandles.map((name) => ({ Type: 'agent', ID: '', Name: name })),
      AgentMode: 'suggest',
    };
  }

  private clearWorkingAgent(conversationId: string): void {
    if (!(conversationId in this.WorkingAgentByConversation)) {
      return;
    }
    const next = { ...this.WorkingAgentByConversation };
    delete next[conversationId];
    this.WorkingAgentByConversation = next;
    this.cdr.markForCheck();
  }

  private cleanupAgentSubscription(conversationId: string): void {
    const existing = this.agentCompletionUnsubscribers.get(conversationId);
    if (existing) {
      existing();
      this.agentCompletionUnsubscribers.delete(conversationId);
    }
  }

  private async dispatchAgentMentionsForThread(
    thread: DocumentAnchoredThread,
    commentBody: string,
    agentMentions: ReadonlyArray<CommentMentionItem>,
    agentMode: CommentAgentMode,
    md: IMetadataProvider | null,
  ): Promise<void> {
    if (agentMentions.length === 0 || !this.artifactVersion?.ArtifactID) {
      return;
    }
    const targetAgent = agentMentions[0];
    const displayAgentName = targetAgent.Name || 'AI Agent';
    const convId = thread.ConversationID;

    this.WorkingAgentByConversation = {
      ...this.WorkingAgentByConversation,
      [convId]: displayAgentName,
    };
    this.cdr.markForCheck();

    try {
      const res = await this.collaborationService.InvokeAgentInCommentThread(
        {
          ConversationID: convId,
          CommentBody: commentBody,
          AgentID: targetAgent.ID || undefined,
          AgentHandle: targetAgent.Name || undefined,
          AgentMode: agentMode,
          LinkedEntityName: 'MJ: Artifacts',
          LinkedRecordID: this.artifactVersion.ArtifactID,
          AnchorType: 'SheetRange',
          AnchorKey: thread.AnchorKey,
          QuotedText: thread.QuotedText || this.SelectedRange,
        },
        md,
      );
      if (this.isComponentDestroyed) {
        return;
      }
      if (!res.Success || !res.SessionID) {
        this.clearWorkingAgent(convId);
        if (res.HandledByServer && res.ErrorMessage) {
          this.notifyError(res.ErrorMessage);
        }
        return;
      }

      const resolvedAgentName = res.AgentName || displayAgentName;
      this.WorkingAgentByConversation = {
        ...this.WorkingAgentByConversation,
        [convId]: resolvedAgentName,
      };
      this.cdr.markForCheck();

      this.cleanupAgentSubscription(convId);
      const unsubscribe = SubscribeCommentAgentCompletion({
        SessionID: res.SessionID,
        Provider: md,
        OnProgress: (progressEvt) => {
          if (this.isComponentDestroyed) return;
          this.WorkingAgentByConversation = {
            ...this.WorkingAgentByConversation,
            [convId]: progressEvt.AgentName || resolvedAgentName,
          };
          this.cdr.markForCheck();
        },
        OnComplete: (completeEvt) => {
          this.agentCompletionUnsubscribers.delete(convId);
          if (this.isComponentDestroyed) return;
          this.clearWorkingAgent(convId);
          if (!completeEvt.Success && completeEvt.ErrorMessage) {
            this.notifyError(completeEvt.ErrorMessage);
          }
          void this.loadPersistedSheetRangeComments();
          this.syncSuggestionsFromSession();
          this.cdr.markForCheck();
        },
      });
      this.agentCompletionUnsubscribers.set(convId, unsubscribe);
    } catch (err) {
      this.clearWorkingAgent(convId);
      LogError(err);
    }
  }

  public get IsNewCommentComposerExpanded(): boolean {
    return this.IsNewCommentComposerFocused || this.NewCommentText.trim().length > 0;
  }

  public OnNewCommentComposerFocusIn(): void {
    this.IsNewCommentComposerFocused = true;
  }

  public OnNewCommentComposerFocusOut(event: FocusEvent): void {
    const container = event.currentTarget as HTMLElement | null;
    const nextTarget = event.relatedTarget as Node | null;
    if (container && nextTarget && container.contains(nextTarget)) {
      return;
    }
    this.IsNewCommentComposerFocused = false;
  }

  private resolveWorksheetByKey(sheetKey: string | null | undefined): WorksheetSpec | undefined {
    const trimmed = (sheetKey ?? '').trim();
    if (!trimmed) {
      return undefined;
    }
    const lower = trimmed.toLowerCase();
    return this.Workbook?.Worksheets?.find(
      (ws) => UUIDsEqual(ws.SheetID, trimmed) || (ws.Name ?? '').trim().toLowerCase() === lower,
    );
  }

  public FormatFriendlyAnchorKey(anchorKey: string | undefined): string {
    const trimmed = (anchorKey ?? '').trim();
    if (!trimmed) {
      return '';
    }
    const bangIdx = trimmed.indexOf('!');
    if (bangIdx > 0) {
      const sheetPart = trimmed.slice(0, bangIdx).trim();
      const rangePart = trimmed.slice(bangIdx + 1).trim();
      const sheet = this.resolveWorksheetByKey(sheetPart);
      return `${sheet ? sheet.Name : sheetPart}!${rangePart}`;
    }
    const colonIdx = trimmed.indexOf(':');
    if (colonIdx > 0) {
      const prefix = trimmed.slice(0, colonIdx).trim();
      const remainder = trimmed.slice(colonIdx + 1).trim();
      const sheet = this.resolveWorksheetByKey(prefix);
      if (sheet) {
        return `${sheet.Name}!${remainder}`;
      }
      if (prefix.startsWith('sheet-') || ParseCellAddress(prefix) === null) {
        return `${prefix}:${remainder}`;
      }
    }
    return trimmed;
  }

  public FormatFriendlyAnchorLabel(label: string | undefined, anchorKey: string | undefined): string {
    const trimmedLabel = (label ?? '').trim();
    if (trimmedLabel && trimmedLabel !== 'Sheet Range') {
      return this.FormatFriendlyAnchorKey(trimmedLabel);
    }
    const formattedKey = this.FormatFriendlyAnchorKey(anchorKey);
    return formattedKey || trimmedLabel || 'Sheet Range';
  }

  private resolveConversationDetailAuthorName(detail: MJConversationDetailEntity): string {
    if (detail.Role === 'AI') {
      return detail.Agent?.trim() || 'AI Assistant';
    }
    return detail.User?.trim() || 'Unknown User';
  }

  private async loadPersistedSheetRangeComments(): Promise<void> {
    if (this.isGuestSnapshotMode) {
      return;
    }
    if (!this.artifactVersion?.ArtifactID) return;
    const gen = this.sessionInitGeneration;
    const md = this.getSafeProvider();
    const user = this.resolveCurrentUser();
    if (!md || !user) return;

    try {
      const artifactsEntityId = this.resolveArtifactsEntityId(md);
      if (!artifactsEntityId) return;

      const rv = RunView.FromMetadataProvider(md);
      const convResult = await rv.RunView<MJConversationEntity>(
        {
          EntityName: 'MJ: Conversations',
          ExtraFilter: `LinkedEntityID = '${EscapeSQLString(artifactsEntityId)}' AND LinkedRecordID = '${EscapeSQLString(this.artifactVersion.ArtifactID)}' AND AnchorType = 'SheetRange'`,
          OrderBy: '__mj_CreatedAt DESC',
          ResultType: 'entity_object',
        },
        user,
      );
      if (this.isComponentDestroyed || gen !== this.sessionInitGeneration || !convResult.Success) {
        return;
      }

      const allConvs = convResult.Results ?? [];
      const filteredCandidates = await FilterReadableAnchoredConversations(md, user, allConvs);
      if (this.isComponentDestroyed || gen !== this.sessionInitGeneration) {
        return;
      }
      const allowedIds = new Set(filteredCandidates.map((c) => c.ID).filter(Boolean));
      const readableConvs = allConvs.filter((c) => c.ID && allowedIds.has(c.ID));

      const detailsByConvId = new Map<string, MJConversationDetailEntity[]>();
      const convIds = readableConvs.map((c) => c.ID).filter((id): id is string => Boolean(id));
      if (convIds.length > 0) {
        const inClause = convIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
        const detailsRes = await rv.RunView<MJConversationDetailEntity>(
          {
            EntityName: 'MJ: Conversation Details',
            ExtraFilter: `ConversationID IN (${inClause})`,
            OrderBy: '__mj_CreatedAt ASC',
            ResultType: 'entity_object',
          },
          user,
        );
        if (this.isComponentDestroyed || gen !== this.sessionInitGeneration) {
          return;
        }
        for (const d of detailsRes.Results ?? []) {
          if (!d.ConversationID) continue;
          const bucket = detailsByConvId.get(d.ConversationID) ?? [];
          bucket.push(d);
          detailsByConvId.set(d.ConversationID, bucket);
        }
      }

      const threads: DocumentAnchoredThread[] = [];
      this.persistedThreadConversations.clear();

      for (const conv of readableConvs) {
        if (!conv.ID) continue;
        this.persistedThreadConversations.set(conv.ID, conv);
        const rawDetails = detailsByConvId.get(conv.ID) ?? [];
        const messages = rawDetails.map((d) => ({
          DetailID: d.ID,
          UserName: this.resolveConversationDetailAuthorName(d),
          Role: (d.Role === 'AI' ? 'Agent' : 'User') as 'User' | 'Agent',
          Message: d.Message,
          CreatedAt: d.__mj_CreatedAt
            ? new Date(d.__mj_CreatedAt).toISOString()
            : new Date().toISOString(),
          Mentions: ExtractAnchoredCommentMentions(d.Message ?? ''),
        }));

        const meta = ParseAnchorMetadataRecord(conv.AnchorMetadata);
        const isResolved = ReadThreadResolvedState(conv, meta);
        const anchorKey = conv.AnchorKey || `${this.ActiveSheet.SheetID}:A1`;
        threads.push({
          ConversationID: conv.ID,
          AnchorKey: anchorKey,
          AnchorLabel: this.FormatFriendlyAnchorLabel(conv.Name ?? undefined, anchorKey),
          QuotedText: '',
          Status: isResolved ? 'Resolved' : 'Open',
          AgentMode: 'suggest',
          CreatedAt: conv.__mj_CreatedAt
            ? new Date(conv.__mj_CreatedAt).toISOString()
            : new Date().toISOString(),
          Messages: messages,
        });
      }

      this.AnchoredThreads = threads;
      this.cdr.markForCheck();
    } catch (err) {
      LogError(err);
    }
  }

  public async CreateAnchoredSheetRangeComment(event?: CommentComposerSubmitEvent): Promise<void> {
    const body = (event ? (event.WireText || event.PlainText) : this.NewCommentText).trim();
    if (!body || !this.CanComment) return;

    const anchorKey = `${this.ActiveSheet.SheetID}:${this.SelectedRange}`;
    const anchorLabel = `${this.ActiveSheet.Name}!${this.SelectedRange}`;
    const user = this.resolveCurrentUser();
    const mentions = ExtractAnchoredCommentMentions(body);
    const { AgentMentions, AgentMode } = this.resolveCommentMentionsForDispatch(body, event);
    const md = this.getSafeProvider();

    let convId = `sheet-conv-${Date.now()}`;
    let detailId = `msg-${Date.now()}`;

    if (this.artifactVersion?.ArtifactID) {
      if (!md || !user) {
        this.notifyError('Cannot save anchored comment: metadata provider or user context unavailable.');
        return;
      }
      const artifactsEntityId = this.resolveArtifactsEntityId(md);
      if (!artifactsEntityId) {
        this.notifyError('Cannot save anchored comment: MJ: Artifacts entity metadata unavailable.');
        return;
      }

      let savedConv: MJConversationEntity | null = null;
      let detailPersisted = false;
      try {
        const conv = await md.GetEntityObject<MJConversationEntity>('MJ: Conversations', user);
        conv.NewRecord();
        conv.Name = anchorLabel;
        conv.UserID = user.ID;
        conv.Status = 'Available';
        conv.LinkedEntityID = artifactsEntityId;
        conv.LinkedRecordID = this.artifactVersion.ArtifactID;
        conv.AnchorType = 'SheetRange';
        conv.AnchorKey = anchorKey;
        conv.IsResolved = false;
        conv.AnchorMetadata = JSON.stringify({
          sheetId: this.ActiveSheet.SheetID,
          sheetName: this.ActiveSheet.Name,
          range: this.SelectedRange,
          status: 'Open',
        });

        const convSaved = await conv.Save();
        if (!convSaved || !conv.ID) {
          const msg = conv.LatestResult?.Message || 'Failed to save anchored comment conversation.';
          LogError(msg);
          this.notifyError(msg);
          return;
        }
        savedConv = conv;
        convId = conv.ID;
        this.persistedThreadConversations.set(conv.ID, conv);

        const detail = await md.GetEntityObject<MJConversationDetailEntity>(
          'MJ: Conversation Details',
          user,
        );
        detail.NewRecord();
        detail.ConversationID = conv.ID;
        detail.UserID = user.ID;
        detail.Role = 'User';
        detail.Message = body;
        const detailSaved = await detail.Save();
        if (!detailSaved) {
          const errMsg = detail.LatestResult?.Message || 'Failed to save anchored comment detail.';
          LogError(errMsg);
          await this.rollbackSavedConversation(savedConv);
          this.notifyError(errMsg);
          return;
        }
        detailPersisted = true;
        if (detail.ID) {
          detailId = detail.ID;
        }
      } catch (err) {
        if (savedConv && !detailPersisted) {
          await this.rollbackSavedConversation(savedConv);
        }
        LogError(err);
        this.notifyError(err instanceof Error ? err.message : 'Failed to save anchored comment.');
        return;
      }
    }

    const nowIso = new Date().toISOString();
    const thread: DocumentAnchoredThread = {
      ConversationID: convId,
      AnchorKey: anchorKey,
      AnchorLabel: anchorLabel,
      QuotedText: this.SelectedRange,
      Status: 'Open',
      AgentMode,
      CreatedAt: nowIso,
      Messages: [
        {
          DetailID: detailId,
          UserName: user?.Name || 'Collaborator',
          Role: 'User',
          Message: body,
          CreatedAt: nowIso,
          Mentions: mentions,
        },
      ],
    };

    this.NewCommentText = '';
    this.IsNewCommentComposerFocused = false;
    this.AnchoredThreads = [thread, ...this.AnchoredThreads];
    this.cdr.markForCheck();

    if (AgentMentions.length > 0 && this.artifactVersion?.ArtifactID && !convId.startsWith('sheet-conv-')) {
      await this.dispatchAgentMentionsForThread(thread, body, AgentMentions, AgentMode, md);
    }
  }

  private async rollbackSavedConversation(conv: MJConversationEntity): Promise<void> {
    if (conv.ID) {
      this.persistedThreadConversations.delete(conv.ID);
    }
    try {
      await conv.Delete();
    } catch (delErr) {
      LogError(delErr);
    }
  }

  public async ResolveAnchoredThread(thread: DocumentAnchoredThread): Promise<void> {
    await this.setThreadResolvedState(thread, true);
  }

  public async ReopenAnchoredThread(thread: DocumentAnchoredThread): Promise<void> {
    await this.setThreadResolvedState(thread, false);
  }

  private async setThreadResolvedState(
    thread: DocumentAnchoredThread,
    isResolved: boolean,
  ): Promise<void> {
    const previousStatus = thread.Status;
    thread.Status = isResolved ? 'Resolved' : 'Open';
    const conv = this.persistedThreadConversations.get(thread.ConversationID);
    if (conv) {
      const prevIsResolved = conv.IsResolved;
      const prevAnchorMetadata = conv.AnchorMetadata;
      try {
        ApplyThreadResolvedState(conv, isResolved);
        const ok = await conv.Save();
        if (!ok) {
          thread.Status = previousStatus;
          conv.IsResolved = prevIsResolved;
          conv.AnchorMetadata = prevAnchorMetadata;
          const msg =
            conv.LatestResult?.Message ||
            (isResolved ? 'Failed to resolve anchored thread.' : 'Failed to reopen anchored thread.');
          LogError(msg);
          this.notifyError(msg);
        }
      } catch (err) {
        thread.Status = previousStatus;
        conv.IsResolved = prevIsResolved;
        conv.AnchorMetadata = prevAnchorMetadata;
        LogError(err);
        this.notifyError(
          err instanceof Error
            ? err.message
            : isResolved
              ? 'Failed to resolve anchored thread.'
              : 'Failed to reopen anchored thread.',
        );
      }
    }
    this.cdr.markForCheck();
  }

  public async ReplyToAnchoredThread(
    thread: DocumentAnchoredThread,
    event?: CommentComposerSubmitEvent,
  ): Promise<void> {
    if (!this.CanComment) return;
    const raw = event
      ? (event.WireText || event.PlainText)
      : (this.ThreadReplyDrafts[thread.ConversationID] ?? '');
    const body = raw.trim();
    if (!body) return;

    const user = this.resolveCurrentUser();
    const mentions = ExtractAnchoredCommentMentions(body);
    const { AgentMentions, AgentMode } = this.resolveCommentMentionsForDispatch(body, event);
    let detailId = `msg-${Date.now()}`;
    const md = this.getSafeProvider();

    if (this.artifactVersion?.ArtifactID && md && user && !thread.ConversationID.startsWith('sheet-conv-')) {
      try {
        const detail = await md.GetEntityObject<MJConversationDetailEntity>(
          'MJ: Conversation Details',
          user,
        );
        detail.NewRecord();
        detail.ConversationID = thread.ConversationID;
        detail.UserID = user.ID;
        detail.Role = 'User';
        detail.Message = body;
        const ok = await detail.Save();
        if (!ok) {
          this.notifyError(detail.LatestResult?.Message || 'Failed to save reply.');
          return;
        }
        if (detail.ID) {
          detailId = detail.ID;
        }
      } catch (err) {
        LogError(err);
        this.notifyError(err instanceof Error ? err.message : 'Failed to save reply.');
        return;
      }
    }

    const nowIso = new Date().toISOString();
    if (event?.AgentMode) {
      thread.AgentMode = event.AgentMode;
    }
    thread.Messages = [
      ...thread.Messages,
      {
        DetailID: detailId,
        UserName: user?.Name || 'Collaborator',
        Role: 'User',
        Message: body,
        CreatedAt: nowIso,
        Mentions: mentions,
      },
    ];
    this.ThreadReplyDrafts[thread.ConversationID] = '';
    this.cdr.markForCheck();

    if (AgentMentions.length > 0 && this.artifactVersion?.ArtifactID && !thread.ConversationID.startsWith('sheet-conv-')) {
      await this.dispatchAgentMentionsForThread(thread, body, AgentMentions, AgentMode, md);
    }
  }

  public get PendingSuggestionCount(): number {
    return this.CellSuggestions.filter((s) => (s.Status ?? '').toLowerCase() === 'pending').length;
  }

  private persistSpreadsheetSuggestion(sug: SpreadsheetCellSuggestionSpec, sheetName?: string): void {
    const userId = this.resolveCurrentUser()?.ID;
    const canonical = BuildCanonicalSpreadsheetSuggestionRecord(
      sug,
      sheetName,
      this.artifactVersion?.ArtifactID,
      (sug.Status ?? '').toLowerCase() === 'pending'
        ? undefined
        : { ReviewedByUserID: userId, ReviewedAt: new Date().toISOString() },
    );
    UpsertArtifactSuggestionInVersionConfiguration(this.artifactVersion, canonical);
    if (this.CollaborationSession) {
      this.CollaborationSession.SetSharedSuggestionRaw(sug.SuggestionID, JSON.stringify(canonical));
      this.syncSuggestionsFromSession();
    } else {
      const idx = this.CellSuggestions.findIndex((item) => item.SuggestionID === sug.SuggestionID);
      this.CellSuggestions =
        idx >= 0
          ? this.CellSuggestions.map((item) => (item.SuggestionID === sug.SuggestionID ? sug : item))
          : [sug, ...this.CellSuggestions];
    }
  }

  private syncSuggestionsFromSession(): void {
    const rawMap = this.CollaborationSession?.GetSharedSuggestionsRaw() ?? new Map<string, string>();
    const configSuggestions = ParseSuggestionsFromConfiguration(
      ReadArtifactVersionConfigurationSafe(this.artifactVersion),
      'spreadsheet',
    );
    const shouldSeedSession =
      Boolean(this.CollaborationSession) && rawMap.size === 0 && configSuggestions.length > 0;
    const byId = new Map<string, SpreadsheetCellSuggestionSpec>();
    for (const [id, rawJson] of rawMap.entries()) {
      const item = NormalizeSpreadsheetSuggestion(rawJson, id);
      if (item) {
        byId.set(item.SuggestionID, item);
      }
    }
    for (const cfgItem of configSuggestions) {
      if (byId.has(cfgItem.SuggestionID)) {
        continue;
      }
      const item = NormalizeSpreadsheetSuggestion(cfgItem, cfgItem.SuggestionID);
      if (item) {
        byId.set(item.SuggestionID, item);
        if (shouldSeedSession && this.CollaborationSession) {
          this.CollaborationSession.SetSharedSuggestionRaw(
            cfgItem.SuggestionID,
            JSON.stringify(cfgItem),
          );
        }
      }
    }
    if (rawMap.size === 0 && configSuggestions.length === 0 && !this.CollaborationSession) {
      return;
    }
    const parsed = Array.from(byId.values()).sort((a, b) =>
      (b.CreatedAt || '').localeCompare(a.CreatedAt || ''),
    );
    this.CellSuggestions = parsed;
    this.cdr.markForCheck();
  }

  public OpenProposeSuggestionModal(rangeA1?: string): void {
    if (!this.CanComment) return;
    const targetRange = (rangeA1 || this.SelectedRange || this.ActiveCellAddress || 'A1').trim();
    const firstAddr = targetRange.split(',')[0].split(':')[0].trim() || this.ActiveCellAddress;
    const currentCell = this.ActiveSheet?.Cells?.[firstAddr];
    this.PendingSuggestionRange = targetRange;
    this.PendingSuggestionValue = currentCell?.Formula ?? String(currentCell?.RawValue ?? '');
    this.PendingSuggestionRationale = '';
    this.ShowCommentsDrawer = true;
    this.ShowProposeSuggestionModal = true;
    this.cdr.markForCheck();
  }

  public SubmitCellSuggestion(): void {
    if (!this.CanComment) return;
    const sheet = this.ActiveSheet;
    if (!sheet) return;
    const range = (this.PendingSuggestionRange || this.ActiveCellAddress || 'A1').trim();
    const firstAddr = range.split(',')[0].split(':')[0].trim() || 'A1';
    const currentCell = sheet.Cells?.[firstAddr];
    const currentDisplay = currentCell ? this.GetCellDisplayText(currentCell) : '';
    const proposed = ParseSpreadsheetScalarInput(this.PendingSuggestionValue, currentCell?.Style);
    const user = this.resolveCurrentUser();

    const suggestion: SpreadsheetCellSuggestionSpec = {
      SuggestionID: `sug-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      SheetID: sheet.SheetID,
      Range: range,
      ProposedValue: proposed.Formula ?? String(proposed.Value ?? ''),
      CurrentDisplayValue: currentDisplay,
      Rationale: this.PendingSuggestionRationale.trim(),
      AuthorName: user?.Name || user?.Email || 'Collaborator',
      AuthorUserID: user?.ID || 'anonymous',
      IsAgent: false,
      CreatedAt: new Date().toISOString(),
      Status: 'pending',
    };

    this.persistSpreadsheetSuggestion(suggestion, sheet.Name);
    this.ShowProposeSuggestionModal = false;
    this.PendingSuggestionValue = '';
    this.PendingSuggestionRationale = '';
    this.StatusBannerMessage = `Submitted edit suggestion on ${sheet.Name}!${range}.`;
    this.cdr.markForCheck();
  }

  public AcceptCellSuggestion(sug: SpreadsheetCellSuggestionSpec): void {
    if (!this.CanEdit || (sug.Status ?? '').toLowerCase() !== 'pending') return;
    const rawSheetKey = (sug.SheetID ?? '').trim();
    const targetSheet = rawSheetKey
      ? this.Workbook.Worksheets.find(
          (w) =>
            w.SheetID === rawSheetKey ||
            w.Name.trim().toLowerCase() === rawSheetKey.toLowerCase(),
        )
      : this.ActiveSheet;
    if (!targetSheet) {
      if (rawSheetKey) {
        this.notifyError(`Worksheet "${rawSheetKey}" not found for suggestion.`);
      }
      return;
    }
    const cellAddr = sug.Range.split(',')[0].split(':')[0].trim().toUpperCase() || 'A1';
    const parsed = ParseCellAddress(cellAddr);
    if (parsed) {
      const protReason = this.findProtectedReasonInRange(
        targetSheet,
        parsed.row,
        parsed.row,
        parsed.col,
        parsed.col,
      );
      if (protReason) {
        this.notifyError(protReason);
        return;
      }
    }

    try {
      const prevRowCount = targetSheet.Rows.length;
      const prevColCount = targetSheet.Columns.length;
      const cell = SpreadsheetEngine.Instance.SetCell(
        this.Workbook,
        targetSheet.SheetID,
        cellAddr,
        {
          ...ParseSpreadsheetScalarInput(sug.ProposedValue ?? '', targetSheet.Cells[cellAddr]?.Style),
          Style: targetSheet.Cells[cellAddr]?.Style,
        },
        true,
        this.buildCellEditContext(),
      );
      if (this.CollaborationSession) {
        this.withLocalSessionSync(() => {
          if (targetSheet.Rows.length !== prevRowCount || targetSheet.Columns.length !== prevColCount) {
            this.CollaborationSession?.UpdateWorksheetStructure(targetSheet, this.Workbook);
          }
          this.CollaborationSession?.UpdateSpreadsheetCell(
            targetSheet.SheetID,
            cell,
            this.Workbook,
          );
        });
      }
      const updated: SpreadsheetCellSuggestionSpec = { ...sug, Status: 'accepted' };
      this.persistSpreadsheetSuggestion(updated, targetSheet.Name);
      this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
      if (targetSheet.SheetID === this.ActiveSheet.SheetID) {
        this.syncFormulaBarFromActiveCell();
      }
      this.StatusBannerMessage = `Accepted suggestion on ${targetSheet.Name}!${cellAddr}.`;
      this.cdr.markForCheck();
    } catch (err) {
      this.notifyError(err instanceof Error ? err.message : 'Failed to apply cell suggestion.');
    }
  }

  public RejectCellSuggestion(sug: SpreadsheetCellSuggestionSpec): void {
    if (!this.CanEdit || (sug.Status ?? '').toLowerCase() !== 'pending') return;
    const rawSheetKey = (sug.SheetID ?? '').trim();
    const targetSheet = rawSheetKey
      ? this.Workbook.Worksheets.find(
          (w) =>
            w.SheetID === rawSheetKey ||
            w.Name.trim().toLowerCase() === rawSheetKey.toLowerCase(),
        )
      : undefined;
    const updated: SpreadsheetCellSuggestionSpec = { ...sug, Status: 'rejected' };
    this.persistSpreadsheetSuggestion(updated, targetSheet?.Name);
    this.StatusBannerMessage = `Rejected suggestion on ${sug.Range}.`;
    this.cdr.markForCheck();
  }

  public FocusRangeFromAnchorKey(anchorKey: string): void {
    const parsed = this.ParseCollaboratorSheetRanges(anchorKey);
    const targetSheet = parsed.SheetID ? this.resolveWorksheetByKey(parsed.SheetID) : undefined;
    if (targetSheet) {
      this.Workbook.ActiveSheetID = targetSheet.SheetID;
    }
    if (parsed.Ranges.length > 0) {
      this.SelectedRanges = [...parsed.Ranges];
      this.SelectedRange = this.SelectedRanges.join(', ');
      const firstAddr = parsed.Ranges[0].split(':')[0];
      const pos = ParseCellAddress(firstAddr);
      if (pos) {
        this.ActiveRowIndex = pos.row;
        this.ActiveColumnIndex = pos.col;
        this.syncFormulaBarFromActiveCell();
      }
    }
    this.cdr.markForCheck();
  }

  public GetCellCommentThreads(rowIndex: number, colIndex: number): DocumentAnchoredThread[] {
    if (!this.AnchoredThreads || this.AnchoredThreads.length === 0) {
      return [];
    }
    const activeSheetId = this.ActiveSheet?.SheetID;
    const activeSheetNameLower = (this.ActiveSheet?.Name ?? '').trim().toLowerCase();
    const matches: DocumentAnchoredThread[] = [];
    for (const thread of this.AnchoredThreads) {
      const parsed = this.ParseCollaboratorSheetRanges(thread.AnchorKey);
      if (parsed.SheetID !== null) {
        const targetSheet = this.resolveWorksheetByKey(parsed.SheetID);
        if (targetSheet) {
          if (!UUIDsEqual(targetSheet.SheetID, activeSheetId)) {
            continue;
          }
        } else if (
          !UUIDsEqual(parsed.SheetID, activeSheetId) &&
          parsed.SheetID.trim().toLowerCase() !== activeSheetNameLower
        ) {
          continue;
        }
      }
      if (parsed.Ranges.some((segment) => this.isCellInsideRangeString(rowIndex, colIndex, segment))) {
        matches.push(thread);
      }
    }
    return matches;
  }

  public OpenCommentThreadFromCell(thread: DocumentAnchoredThread | undefined, event?: MouseEvent): void {
    event?.stopPropagation();
    this.ShowCommentsDrawer = true;
    if (thread?.AnchorKey) {
      this.FocusRangeFromAnchorKey(thread.AnchorKey);
    }
    this.cdr.markForCheck();
  }

  // ---------------------------------------------------------------------------
  // Import / Export (.xlsx & .csv) & Version Compaction (§ 6.4, Accept #4)
  // ---------------------------------------------------------------------------

  public async OnImportFileSelected(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file || !this.CanEdit) return;
    if (!this.IsArtifactOwner && !this.CanManageDocumentLocks) {
      const hasLockedSheet = this.Workbook.Worksheets.some(
        (ws) => Array.isArray(ws.ProtectedRanges) && ws.ProtectedRanges.length > 0,
      );
      if (hasLockedSheet) {
        input.value = '';
        this.notifyError(
          'Cannot import over a workbook containing protected ranges locked by another user.',
        );
        return;
      }
    }

    try {
      const buffer = await file.arrayBuffer();
      if (file.name.toLowerCase().endsWith('.csv')) {
        const text = new TextDecoder('utf-8').decode(buffer);
        const cleanName = file.name.replace(/\.csv$/i, () => '');
        this.Workbook = SpreadsheetEngine.Instance.ImportFromCsv(text, cleanName, cleanName);
        this.FallbackXlsxBytes = null;
      } else {
        const cleanName = file.name.replace(/\.xlsx$/i, () => '');
        try {
          this.Workbook = SpreadsheetEngine.Instance.ImportFromXlsxBytes(new Uint8Array(buffer));
          if (cleanName && (!this.Workbook.Title || this.Workbook.Title === 'Imported Workbook')) {
            this.Workbook.Title = cleanName;
          }
          this.FallbackXlsxBytes = null;
        } catch (err) {
          LogError(err);
          this.FallbackXlsxBytes = buffer;
          this.notifyError(
            `Could not import "${file.name}" for collaborative editing (${err instanceof Error ? err.message : String(err)}). Showing read-only Excel preview.`,
          );
          return;
        }
      }

      SpreadsheetEngine.Instance.EvaluateWorkbook(this.Workbook);
      this.CollaborationSession?.UpdateWorkbookMetadata(this.Workbook);
      for (const ws of this.Workbook.Worksheets) {
        this.CollaborationSession?.UpdateWorksheetStructure(ws, this.Workbook);
      }
      this.EmbeddedArtifactVersions = {};
      void this.hydrateEmbeddedArtifactVersions();
      void this.verifyFrozenLiveTablesOnServer(this.Workbook);
      this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
      this.syncFormulaBarFromActiveCell();
      this.StatusBannerMessage = `Imported "${file.name}" (${this.Workbook.Worksheets.length} sheet(s), ${this.FormulaCellCount} formula(s)).`;
      this.cdr.markForCheck();
    } catch (err) {
      LogError(err);
      this.notifyError(`Import failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      input.value = '';
    }
  }

  public OnSheetEmbedLiveSceneResolved(
    emb: SpreadsheetEmbeddedArtifactSpec,
    event: EmbedLiveDiagramSceneEvent,
  ): void {
    const userId = this.resolveCurrentUser()?.ID ?? '';
    const provider = this.getSafeProvider();
    if (!event.Scene) {
      if (event.AccessDenied) {
        this.liveEmbedExportResults.set(emb.EmbedID, {
          UserID: userId,
          Provider: provider,
          Result: {
            BlockID: emb.EmbedID,
            Kind: 'Artifact',
            Mode: 'Live',
            Success: false,
            AccessDenied: true,
            ErrorMessage: event.ErrorMessage || 'Access denied reading embedded diagram.',
            Columns: [],
            Rows: [],
            TotalRowCount: 0,
          },
        });
      } else {
        this.liveEmbedExportResults.delete(emb.EmbedID);
      }
      return;
    }
    this.liveEmbedExportResults.set(emb.EmbedID, {
      UserID: userId,
      Provider: provider,
      Result: {
        BlockID: emb.EmbedID,
        Kind: 'Artifact',
        Mode: 'Live',
        Success: true,
        Columns: [],
        Rows: [],
        TotalRowCount: 0,
        ArtifactContent: JSON.stringify(event.Scene),
        ArtifactType: event.ArtifactType ?? event.Scene.SourceType,
      },
    });
  }

  private collectLiveEmbedExportResults(workbook: WorkbookSpec): Map<string, DocumentBlockExecutionResult> {
    const map = new Map<string, DocumentBlockExecutionResult>();
    const userId = this.resolveCurrentUser()?.ID ?? '';
    const provider = this.getSafeProvider();
    if (!this.liveEmbedExportResults) {
      return map;
    }
    for (const ws of workbook.Worksheets ?? []) {
      for (const emb of ws.EmbeddedArtifacts ?? []) {
        if (this.isFrozenSheetEmbed(emb)) continue;
        const entry = this.liveEmbedExportResults.get(emb.EmbedID);
        if (!entry) continue;
        if (entry.Provider !== provider) continue;
        if (userId && entry.UserID && !UUIDsEqual(userId, entry.UserID)) continue;
        map.set(emb.EmbedID, entry.Result);
      }
    }
    return map;
  }

  public ExportWorkbookAsXlsx(): Uint8Array {
    const hostArtifactId = this.artifactVersion?.ArtifactID ?? null;
    const verifiedFrozenSnapshotKeys = this.collectVerifiedFrozenSnapshotKeys(this.Workbook);
    const liveEmbedResults = this.collectLiveEmbedExportResults(this.Workbook);
    const exportWarnings: string[] = [];
    const bytes = SpreadsheetEngine.Instance.ExportToXlsxBytes(this.Workbook, true, {
      ContextUser: this.resolveCurrentUser(),
      Provider: this.getSafeProvider(),
      HostArtifactID: hostArtifactId,
      VerifiedFrozenSnapshotKeys: verifiedFrozenSnapshotKeys,
      LiveEmbedResultsByEmbedId: liveEmbedResults,
      WarningsOut: exportWarnings,
    });
    this.LastXlsxExportWarnings = exportWarnings;
    this.downloadBinaryBytes(
      bytes,
      `${(this.Workbook.Title || 'workbook').replace(/[^A-Za-z0-9_-]/g, () => '_')}.xlsx`,
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    this.StatusBannerMessage =
      exportWarnings.length > 0
        ? `Exported OpenXML .xlsx (${bytes.byteLength} bytes) with ${exportWarnings.length} warning(s): ${exportWarnings[0]}`
        : `Exported OpenXML .xlsx (${bytes.byteLength} bytes) with formulas & number formats.`;
    this.cdr.markForCheck();
    return bytes;
  }

  public ExportActiveSheetAsCsv(): string {
    const csv = SpreadsheetEngine.Instance.ExportToCsv(this.Workbook, this.ActiveSheet.SheetID);
    const bytes = new TextEncoder().encode(csv);
    this.downloadBinaryBytes(
      bytes,
      `${(this.ActiveSheet.Name || 'sheet').replace(/[^A-Za-z0-9_-]/g, () => '_')}.csv`,
      'text/csv;charset=utf-8',
    );
    this.StatusBannerMessage = `Exported "${this.ActiveSheet.Name}.csv"`;
    this.cdr.markForCheck();
    return csv;
  }

  private downloadBinaryBytes(bytes: Uint8Array, fileName: string, mimeType: string): void {
    if (typeof document === 'undefined' || typeof URL === 'undefined') return;
    try {
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const blob = new Blob([copy.buffer], { type: mimeType });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      LogError(err);
    }
  }

  protected override resolveCaptureRootElement(): HTMLElement | null {
    const el = this.captureHostElementRef?.nativeElement;
    if (!el) return null;
    return el.querySelector<HTMLElement>('.mj-sheets-grid-scroll') ?? el;
  }

  public async SaveNewArtifactVersion(): Promise<void> {
    if (!this.CanEdit || this.IsSavingVersion) return;
    if (!this.FlushPendingEdits()) return;
    if (!this.HasUnsavedChanges) return;
    this.IsSavingVersion = true;
    this.cdr.markForCheck();
    let keepSavingUntilWsAck = false;

    try {
      const serialized = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
      this.CollaborationSession?.UpdateWorkbookMetadata(this.Workbook);

      const { Policy, CapturedThumbnailDataUrl } = await CaptureThumbnailForDriverIfAllowed(
        'SpreadsheetArtifactViewerPlugin',
        this.resolveCaptureRootElement(),
        null,
        this.Provider,
      );

      const sentViaWs = this.CollaborationSession?.RequestSaveVersion(CapturedThumbnailDataUrl) ?? false;
      if (sentViaWs) {
        keepSavingUntilWsAck = true;
        this.clearSaveVersionTimeout();
        this.saveVersionTimeoutHandle = this.scheduleManagedTimeout(() => {
          this.saveVersionTimeoutHandle = null;
          if (this.IsSavingVersion) {
            this.IsSavingVersion = false;
            this.notifyError('Save timed out waiting for collaboration server confirmation.');
            this.cdr.markForCheck();
          }
        }, 30_000);
        this.StatusBannerMessage = 'Saving collaborative workbook version…';
        return;
      }

      const artifactId = this.artifactVersion?.ArtifactID;
      if (!artifactId) {
        this.lastSavedComparableJson = this.getComparableWorkbookJson(this.Workbook);
        this.LastSavedVersionNumber = (this.LastSavedVersionNumber ?? this.artifactVersion?.VersionNumber ?? 1) + 1;
        this.StatusBannerMessage = `Saved Workbook Version v${this.LastSavedVersionNumber}`;
        this.ContentCommitted.emit(serialized);
        return;
      }

      const md = this.getSafeProvider();
      const user = this.resolveCurrentUser();
      if (!md || !user) {
        this.notifyError('Cannot save workbook version: metadata provider or user context unavailable.');
        return;
      }

      const serverCommit = await this.collaborationService.CommitInlineEditOnServer(
        artifactId,
        serialized,
        true,
        md,
        CapturedThumbnailDataUrl,
      );
      if (serverCommit.HandledByServer) {
        if (!serverCommit.Success) {
          this.notifyError(serverCommit.ErrorMessage || 'Failed to save workbook version on server.');
          return;
        }
        this.CollaborationSession?.AdoptOutOfBandCommittedContent(serialized);
        const nextVerNum =
          serverCommit.VersionNumber ??
          (this.LastSavedVersionNumber ?? this.artifactVersion.VersionNumber ?? 0) + 1;
        this.lastSavedComparableJson = this.getComparableWorkbookJson(this.Workbook);
        this.LastSavedVersionNumber = nextVerNum;
        this.StatusBannerMessage = `Saved Artifact Version v${nextVerNum}`;
        this.ContentCommitted.emit(serialized);
        return;
      }

      const rv = RunView.FromMetadataProvider(md);
      const maxRes = await rv.RunView<{ ID: string; VersionNumber: number }>(
        {
          EntityName: 'MJ: Artifact Versions',
          ExtraFilter: `ArtifactID = '${EscapeSQLString(artifactId)}'`,
          OrderBy: 'VersionNumber DESC',
          Fields: ['ID', 'VersionNumber'],
          MaxRows: 1,
          ResultType: 'simple',
        },
        user,
      );
      const dbMax = maxRes.Success && maxRes.Results?.[0]?.VersionNumber ? maxRes.Results[0].VersionNumber : 0;
      const nextVerNum =
        Math.max(
          dbMax,
          this.LastSavedVersionNumber ?? 0,
          this.artifactVersion.VersionNumber ?? 0,
        ) + 1;

      const ver = await md.GetEntityObject<MJArtifactVersionEntity>('MJ: Artifact Versions', user);
      ver.NewRecord();
      ver.ArtifactID = artifactId;
      ver.VersionNumber = nextVerNum;
      ver.Name = this.Workbook.Title || this.artifactVersion.Name || 'Workbook';
      ver.UserID = user.ID;
      ver.Content = serialized;
      const sheetConfig = BuildArtifactVersionConfigurationWithPreview(
        serialized,
        serialized,
        'SpreadsheetArtifactViewerPlugin',
        ver.Name,
        {
          Policy,
          CapturedThumbnailDataUrl,
        },
      );
      if (sheetConfig) {
        ver.Configuration = sheetConfig;
      }

      const saved = await ver.Save();
      if (!saved) {
        const msg = ver.LatestResult?.Message || 'Failed to save workbook version.';
        LogError(msg);
        this.notifyError(msg);
        return;
      }

      this.lastSavedComparableJson = this.getComparableWorkbookJson(this.Workbook);
      this.LastSavedVersionNumber = nextVerNum;
      this.StatusBannerMessage = `Saved Artifact Version v${nextVerNum}`;
      this.ContentCommitted.emit(serialized);
    } catch (err) {
      LogError(err);
      this.notifyError(err instanceof Error ? err.message : 'Failed to save workbook version.');
    } finally {
      if (!keepSavingUntilWsAck) {
        this.IsSavingVersion = false;
      }
      this.cdr.markForCheck();
    }
  }

  // ---------------------------------------------------------------------------
  // Workspace Mode & Source / Diff / Reset Conflict / NW-1 Drift Helpers
  // ---------------------------------------------------------------------------

  /**
   * Maps host-synchronized {@link ArtifactViewerViewMode} (`NW-6`) onto Sheets workspace modes & comments/suggestions drawer.
   */
  protected override onViewerViewModeChanged(mode: ArtifactViewerViewMode): void {
    switch (mode) {
      case 'diff':
        this.SetWorkspaceMode('diff');
        break;
      case 'suggest':
        this.SetWorkspaceMode('grid');
        this.ShowCommentsDrawer = true;
        this.cdr.markForCheck();
        break;
      case 'edit':
      case 'present':
        this.SetWorkspaceMode('grid');
        break;
    }
  }

  /**
   * Switches worksheet and/or selects target cell range when {@link NavigationAnchor} updates (`NW-6`).
   */
  protected override onNavigationAnchorChanged(anchor: ArtifactNavigationAnchor): void {
    let switchedSheet = false;
    let jumpedToRange = false;
    if (anchor.Sheet) {
      const normalized = anchor.Sheet.trim().toLowerCase();
      const targetSheet = (this.Workbook.Worksheets ?? []).find(
        (w) => UUIDsEqual(w.SheetID, anchor.Sheet) || w.Name.trim().toLowerCase() === normalized,
      );
      if (targetSheet && !UUIDsEqual(this.Workbook.ActiveSheetID, targetSheet.SheetID)) {
        this.Workbook.ActiveSheetID = targetSheet.SheetID;
        switchedSheet = true;
      }
    }
    if (anchor.Range) {
      const bounds = ParseRangeAddress(anchor.Range, 1_048_576, 16_384);
      if (bounds) {
        this.SelectCell(bounds.startRow, bounds.startCol);
        if (bounds.startRow !== bounds.endRow || bounds.startCol !== bounds.endCol) {
          this.SelectedRange = anchor.Range;
          this.SelectedRanges = [anchor.Range];
        }
        jumpedToRange = true;
      }
    }
    if (!jumpedToRange && switchedSheet && this.ActiveSheet) {
      this.SelectWorksheet(this.ActiveSheet.SheetID);
    }

    const shouldOpenComments = Boolean(anchor.OpenComments || anchor.ConversationID || anchor.SuggestionID);
    if (!shouldOpenComments) {
      this.cdr.markForCheck();
      return;
    }

    this.ShowCommentsDrawer = true;
    const highlightMs = anchor.HighlightMs && anchor.HighlightMs > 0 ? anchor.HighlightMs : 2400;

    if (anchor.ConversationID) {
      const targetThread = this.AnchoredThreads.find((t) =>
        UUIDsEqual(t.ConversationID, anchor.ConversationID),
      );
      if (targetThread) {
        if (
          (targetThread.Status === 'Resolved' && this.CommentStatusFilter === 'open') ||
          (targetThread.Status !== 'Resolved' && this.CommentStatusFilter === 'resolved')
        ) {
          this.CommentStatusFilter = 'all';
        }
        if (!anchor.Sheet && !anchor.Range && targetThread.AnchorKey) {
          this.FocusRangeFromAnchorKey(targetThread.AnchorKey);
        }
      }
      this.FocusedConversationID = targetThread?.ConversationID ?? anchor.ConversationID;
      this.scrollAndPulseDrawerCard(`[data-conversation-id="${this.FocusedConversationID}"]`);
      this.scheduleManagedTimeout(() => {
        if (UUIDsEqual(this.FocusedConversationID, anchor.ConversationID)) {
          this.FocusedConversationID = null;
          this.cdr.markForCheck();
        }
      }, highlightMs);
    }

    if (anchor.SuggestionID) {
      const targetSug = this.CellSuggestions.find((s) =>
        UUIDsEqual(s.SuggestionID, anchor.SuggestionID),
      );
      if (targetSug && !anchor.Sheet && !anchor.Range) {
        this.FocusRangeFromAnchorKey(`${targetSug.SheetID}:${targetSug.Range}`);
      }
      this.FocusedSuggestionID = targetSug?.SuggestionID ?? anchor.SuggestionID;
      this.scrollAndPulseDrawerCard(`[data-suggestion-id="${this.FocusedSuggestionID}"]`);
      this.scheduleManagedTimeout(() => {
        if (UUIDsEqual(this.FocusedSuggestionID, anchor.SuggestionID)) {
          this.FocusedSuggestionID = null;
          this.cdr.markForCheck();
        }
      }, highlightMs);
    }

    this.cdr.markForCheck();
  }

  private scrollAndPulseDrawerCard(selector: string): void {
    if (typeof document === 'undefined') return;
    this.scheduleManagedTimeout(() => {
      const el = this.queryHostElement<HTMLElement>(selector);
      if (el && typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }, 0);
  }

  /**
   * Refreshes view when server-verified snapshot provenance map changes (`NW-1`).
   */
  protected override onPreVerifiedFrozenSnapshotsChanged(): void {
    this.cdr.markForCheck();
  }

  public SetWorkspaceMode(mode: SpreadsheetWorkspaceMode): void {
    if (this.WorkspaceMode !== mode) {
      if (!this.FlushPendingEdits()) {
        return;
      }
    }
    this.WorkspaceMode = mode;
    const currentJson = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
    this.SourceJsonText = currentJson;
    if (mode === 'diff') {
      this.DiffResult = this.collaborationService.ComputeLineDiff(
        this.InitialSerializedWorkbook,
        currentJson,
      );
    }
    this.cdr.markForCheck();
  }

  public ApplySourceJsonChanges(): void {
    this.applySourceJsonInternal(true);
  }

  private applySourceJsonInternal(switchToGrid = true): boolean {
    if (!this.CanEdit) return false;
    const parsedRaw = SafeJSONParse<Partial<WorkbookSpec>>(this.SourceJsonText);
    if (!parsedRaw || !Array.isArray(parsedRaw.Worksheets) || parsedRaw.Worksheets.length === 0) {
      this.notifyError('Invalid workbook JSON: missing non-empty Worksheets array.');
      return false;
    }

    let nextWorkbook: WorkbookSpec;
    try {
      nextWorkbook = this.parseWorkbookPreservingMergeRanges(this.SourceJsonText);
    } catch (err) {
      this.notifyError(err instanceof Error ? err.message : 'Invalid workbook JSON.');
      return false;
    }

    if (!this.IsArtifactOwner && !this.CanManageDocumentLocks) {
      const editCtx = this.buildCellEditContext();
      const userId = editCtx.UserID;
      for (const prevSheet of this.Workbook.Worksheets) {
        const lockedRules = (prevSheet.ProtectedRanges ?? []).filter(
          (r) => !userId || r.LockedByUserID !== userId,
        );
        if (lockedRules.length === 0) continue;
        const nextSheet = nextWorkbook.Worksheets.find((w) => w.SheetID === prevSheet.SheetID);
        if (!nextSheet) {
          this.notifyError(`Cannot delete protected worksheet "${prevSheet.Name}" via Source JSON.`);
          return false;
        }
        const nextRules = nextSheet.ProtectedRanges ?? [];
        for (const rule of lockedRules) {
          const preserved = nextRules.some(
            (nr) =>
              nr.Range === rule.Range &&
              nr.LockedByUserID === rule.LockedByUserID &&
              Boolean(nr.AllowEditors) === Boolean(rule.AllowEditors),
          );
          if (!preserved) {
            this.notifyError(
              `Cannot remove or weaken protected range "${rule.Range}" on "${prevSheet.Name}" via Source JSON.`,
            );
            return false;
          }
        }
        const allAddrs = new Set<string>([
          ...Object.keys(prevSheet.Cells ?? {}),
          ...Object.keys(nextSheet.Cells ?? {}),
        ]);
        for (const addr of allAddrs) {
          const parsedAddr = ParseCellAddress(addr);
          if (!parsedAddr) continue;
          const protReason = this.findProtectedReasonInRange(
            prevSheet,
            parsedAddr.row,
            parsedAddr.row,
            parsedAddr.col,
            parsedAddr.col,
          );
          if (protReason) {
            const prevJson = JSON.stringify(prevSheet.Cells?.[addr] ?? null);
            const nextJson = JSON.stringify(nextSheet.Cells?.[addr] ?? null);
            if (prevJson !== nextJson) {
              this.notifyError(protReason);
              return false;
            }
          }
        }
      }
    }

    this.Workbook = nextWorkbook;
    SpreadsheetEngine.Instance.EvaluateWorkbook(this.Workbook);
    this.CollaborationSession?.UpdateWorkbookMetadata(this.Workbook);
    for (const ws of this.Workbook.Worksheets) {
      this.CollaborationSession?.UpdateWorksheetStructure(ws, this.Workbook);
    }
    this.EmbeddedArtifactVersions = {};
    this.liveEmbedExportResults?.clear();
    void this.hydrateEmbeddedArtifactVersions();
    void this.verifyFrozenLiveTablesOnServer(this.Workbook);

    const active = this.ActiveSheet;
    if (active) {
      this.ActiveRowIndex = Math.max(1, Math.min(this.ActiveRowIndex, active.Rows.length || 1));
      this.ActiveColumnIndex = Math.max(
        1,
        Math.min(this.ActiveColumnIndex, active.Columns.length || 1),
      );
      const clampedAddr = FormatCellAddress(this.ActiveRowIndex, this.ActiveColumnIndex);
      this.SelectedRange = clampedAddr;
      this.SelectedRanges = [clampedAddr];
    }

    if (switchToGrid) {
      this.WorkspaceMode = 'grid';
    }
    this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
    this.syncFormulaBarFromActiveCell();
    this.cdr.markForCheck();
    return true;
  }

  public ApplyPendingResetConflictDraft(): void {
    if (!this.PendingResetConflictDraft || !this.CollaborationSession) return;
    if (this.CollaborationSession.ApplyResetConflictDraft()) {
      this.PendingResetConflictDraft = null;
      this.StatusBannerMessage = 'Restored local unsynced changes into current workbook.';
      this.cdr.markForCheck();
    }
  }

  public DismissPendingResetConflictDraft(): void {
    this.CollaborationSession?.DismissResetConflictDraft();
    this.PendingResetConflictDraft = null;
    this.cdr.markForCheck();
  }

  public get FrozenLiveTablesOnActiveSheet(): SpreadsheetLiveTableSpec[] {
    return (this.ActiveSheet?.LiveTables ?? []).filter((t) => t.Mode === 'Frozen');
  }

  /** Read a live result without modifying the frozen worksheet or its provenance. */
  private async fetchLiveTable(table: SpreadsheetLiveTableSpec): Promise<DocumentBlockExecutionResult | null> {
    const user = this.resolveCurrentUser();
    const provider = this.getSafeProvider();
    if (!user || !provider) return null;
    try {
      const result = await DocumentLiveBlockEngine.Instance.ExecuteBlock(this.liveTableToBlockSpec(table, 'Live'), user, provider);
      if (this.isComponentDestroyed || this.getSafeProvider() !== provider || !UUIDsEqual(this.resolveCurrentUser()?.ID, user.ID)) return null;
      return result.Success && !result.AccessDenied && result.Mode === 'Live' && result.BlockID === table.TableID ? result : null;
    } catch {
      return null;
    }
  }

  private comparisonGeneration = 0;

  public ClearFrozenDriftComparisons(): void {
    this.comparisonGeneration++;
    this.completedDriftComparisons = [];
  }

  /** Include actual snapshot content, even when an import reuses a timestamp or signature. */
  private snapshotRevision(table: SpreadsheetLiveTableSpec): string {
    const snapshotKey = BuildLiveTableFrozenSnapshotCacheKey(table, this.artifactVersion?.ArtifactID);
    return JSON.stringify([
      snapshotKey, this.liveTableToBlockSpec(table, 'Live'), this.resolveCurrentUser()?.ID,
      this.IsLiveTableSnapshotVerified(table),
    ]);
  }

  public get FrozenDriftComparisonResults(): SpreadsheetLiveTableDriftSummary[] {
    if (!this.completedDriftComparisons.length) return this.completedDriftComparisons;
    const sheet = this.ActiveSheet;
    return this.completedDriftComparisons.filter(summary => {
      if (summary.WorksheetID !== sheet.SheetID) return false;
      const table = sheet.LiveTables.find(item => item.TableID === summary.TableID);
      return table?.Mode === 'Frozen' && this.snapshotRevision(table) === summary.SnapshotRevision;
    });
  }

  public async CompareFrozenTablesWithLive(): Promise<void> {
    this.ClearFrozenDriftComparisons();
    const user = this.resolveCurrentUser();
    if (!user) return;
    const generation = this.comparisonGeneration;
    const comparedSheet = this.ActiveSheet;
    const provider = this.getSafeProvider();
    const summaries = await Promise.all(this.FrozenLiveTablesOnActiveSheet.map(async table => {
      const snapshot = table.FrozenSnapshot;
      const revision = this.snapshotRevision(table);
      const summary = await this.compareFrozenTable(table, user, comparedSheet.SheetID, revision);
      return { table, snapshot, revision, summary };
    }));
    if (generation !== this.comparisonGeneration || this.isComponentDestroyed || this.ActiveSheet !== comparedSheet ||
        this.getSafeProvider() !== provider || !UUIDsEqual(user.ID, this.resolveCurrentUser()?.ID)) return;
    for (const { table, snapshot, revision, summary } of summaries) {
      if (table.Mode !== 'Frozen' || snapshot !== table.FrozenSnapshot || !comparedSheet.LiveTables.includes(table)
          || revision !== this.snapshotRevision(table)) continue;
      this.completedDriftComparisons.push(summary);
    }
    this.cdr.markForCheck();
  }

  private async compareFrozenTable(
    table: SpreadsheetLiveTableSpec, user: UserInfo, worksheetId: string, revision: string,
  ): Promise<SpreadsheetLiveTableDriftSummary> {
    const snapshot = table.FrozenSnapshot;
    const base = {
      WorksheetID: worksheetId, SnapshotRevision: revision,
      TableID: table.TableID, Title: table.Title,
      FrozenRowCount: snapshot?.TotalRowCount ?? snapshot?.Rows?.length ?? table.LastRowCount ?? 0,
    };
    try {
      if (!snapshot) throw new Error('Frozen data unavailable.');
      const provider = this.getSafeProvider();
      const engine = SpreadsheetEngine.Instance;

      // Verify and project frozen snapshot (pre-verified, server-verified, or local HMAC secret).
      let projectedSnapshot: FrozenBlockSnapshot | null = null;
      if (this.IsLiveTableSnapshotVerified(table)) {
        const projected = DocumentLiveBlockEngine.Instance.ProjectFrozenSnapshotForViewer(
          this.liveTableToBlockSpec(table), user, provider,
        );
        if (projected.Allowed && projected.Snapshot) {
          projectedSnapshot = projected.Snapshot;
        }
      }
      if (!projectedSnapshot) {
        const temp = engine.CreateEmptyWorkbook(this.Workbook.Title);
        temp.Worksheets[0].LiveTables = [{ ...table }];
        const host = this.artifactVersion?.ArtifactID;
        const verified = new Set<string>();
        if (host) {
          const key = BuildLiveTableFrozenSnapshotCacheKey(table, host);
          if (key && await this.collaborationService.VerifyFrozenSnapshotOnServer(this.liveTableToBlockSpec(table), host, provider)) {
            verified.add(key);
          }
        }
        const checked = await engine.RefreshLiveTables(temp, user, provider, {
          HostArtifactID: host, VerifiedFrozenSnapshotKeys: verified,
        });
        const checkedRes = checked[table.TableID];
        if (checkedRes?.Success && !checkedRes.AccessDenied && checkedRes.FrozenSnapshot?.SnapshotVerified) {
          projectedSnapshot = {
            ...snapshot,
            Columns: checkedRes.Columns,
            Rows: checkedRes.Rows,
            TotalRowCount: checkedRes.TotalRowCount,
          };
        }
      }

      const liveBook = engine.CreateEmptyWorkbook(this.Workbook.Title);
      liveBook.Worksheets[0].LiveTables = [{ ...table, Mode: 'Live', FrozenSnapshot: undefined }];
      const results = await engine.RefreshLiveTables(liveBook, user, provider);
      const live = results[table.TableID];
      if (!live?.Success || live.AccessDenied) throw new Error(live?.ErrorMessage || 'Live data unavailable or denied.');

      const frozenCount = projectedSnapshot?.TotalRowCount ?? base.FrozenRowCount;
      const liveCount = live.TotalRowCount ?? live.Rows.length;
      const delta = liveCount - frozenCount;
      const counts = frozenCount + ' frozen rows, ' + liveCount + ' live rows';

      if (!projectedSnapshot) {
        const message = 'Count only (unverified snapshot) · ' + counts + '. Values unverified.';
        return {
          ...base, FrozenRowCount: frozenCount, Status: 'failed',
          LiveRowCount: liveCount, RowDelta: delta, ErrorMessage: message,
          SummaryText: 'Drift verification failed: ' + message,
        };
      }

      const primaryKeys = DocumentLiveBlockEngine.Instance.GetSnapshotPrimaryKeyFields(projectedSnapshot, provider);
      const diff = CompareSnapshotRows(projectedSnapshot, live, primaryKeys);
      const changed = diff.SchemaChanged || diff.ModifiedCells > 0 || diff.AddedRows > 0 || diff.RemovedRows > 0;
      const partial = !diff.Complete;
      const changes: string[] = [];
      if (diff.SchemaChanged) changes.push('Columns changed');
      if (diff.ModifiedCells) changes.push(diff.ModifiedCells + ' changed cell(s)');
      if (diff.AddedRows) changes.push(diff.AddedRows + ' added row(s)');
      if (diff.RemovedRows) changes.push(diff.RemovedRows + ' removed row(s)');
      if (partial) changes.push('Incomplete coverage');
      const summary = (changes.join(' · ') || 'All visible values match') + ' · ' + counts;
      return {
        ...base, FrozenRowCount: frozenCount,
        Status: delta !== 0 || changed ? 'drifted' : partial ? 'partial' : 'verified',
        LiveRowCount: liveCount, RowDelta: delta, ContentDrifted: changed,
        SummaryText: summary,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Live query failed.';
      this.notifyError('Unable to compare live data for ' + table.Title);
      return {
        ...base, Status: 'failed', LiveRowCount: null, RowDelta: null, ErrorMessage: message,
        SummaryText: `Drift verification failed: ${message}`,
      };
    }
  }

  public async RefreezeAllFrozenTables(): Promise<void> {
    if (!this.CanEdit || !this.CanManageDocumentLocks) {
      this.notifyError('Document lock permissions are required to re-freeze live tables.');
      return;
    }
    const user = this.resolveCurrentUser();
    const provider = this.getSafeProvider();
    if (!user || !provider) {
      this.notifyError('Cannot re-freeze live tables: user or provider context unavailable.');
      return;
    }
    const frozenTables = this.FrozenLiveTablesOnActiveSheet;
    if (frozenTables.length === 0) return;

    const beforeSnapshots = this.snapshotWorkbookCells();
    let updatedCount = 0;
    for (const table of frozenTables) {
      const tb = this.parseRangeBounds(this.computeLiveTableRangeA1(table));
      if (
        tb &&
        this.findProtectedReasonInRange(this.ActiveSheet, tb.minR, tb.maxR, tb.minC, tb.maxC)
      ) {
        continue;
      }
      const res = await this.collaborationService.FreezeLiveBlock(
        this.liveTableToBlockSpec(table, 'Live'),
        true,
        this.artifactVersion?.ArtifactID,
        provider,
      );
      if (res.Success && res.UpdatedSpec?.FrozenSnapshot) {
        const snap = res.UpdatedSpec.FrozenSnapshot;
        const execResult: DocumentBlockExecutionResult = {
          BlockID: table.TableID,
          Kind: table.SourceType,
          Mode: 'Frozen',
          Success: true,
          Columns: snap.Columns,
          Rows: snap.Rows,
          TotalRowCount: snap.TotalRowCount,
          FrozenMetadata: {
            FrozenAt: snap.FrozenAt,
            FrozenByUserID: snap.FrozenByUserID,
            FrozenByUserName: snap.FrozenByUserName,
            SnapshotVerified: true,
          },
        };
        this.ClearFrozenDriftComparisons();
        SpreadsheetEngine.Instance.FreezeLiveTable(
          this.Workbook,
          this.ActiveSheet.SheetID,
          table.TableID,
          execResult,
          user,
          true,
          snap,
        );
        this.lastTableResults[table.TableID] = execResult;
        updatedCount++;
      }
    }
    this.withLocalSessionSync(() => {
      this.syncWorkbookCellDiffsToSession(beforeSnapshots, true);
      this.CollaborationSession?.UpdateWorkbookMetadata(this.Workbook);
    });
    this.ClearFrozenDriftComparisons();
    this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
    this.StatusBannerMessage = `Re-froze ${updatedCount} live table snapshot(s).`;
    this.cdr.markForCheck();
  }

  public async SwitchAllFrozenTablesToLive(): Promise<void> {
    await this.switchFrozenTablesToLive(this.ActiveSheet, this.FrozenLiveTablesOnActiveSheet);
  }

  private isTableProtected(sheet: WorksheetSpec, table: SpreadsheetLiveTableSpec, live?: DocumentBlockExecutionResult): boolean {
    const bounds = this.parseRangeBounds(this.computeLiveTableRangeA1(table));
    if (!bounds) return true;
    // A failed refresh can reset LastRowCount. Cover both the footprint to be cleared and the incoming rows.
    const rows = Math.max(live?.Rows.length ?? 0, table.FrozenSnapshot?.Rows.length ?? 0, table.LastRowCount ?? 0)
      + (table.IncludeHeaders === false ? 0 : 1);
    const incomingCols = live?.Columns.length || Object.keys(live?.Rows[0] ?? {}).length;
    const cols = Math.max(incomingCols, table.FrozenSnapshot?.Columns.length ?? 0)
      + (table.CalculatedColumns?.length ?? 0);
    return Boolean(this.findProtectedReasonInRange(
      sheet, bounds.minR, Math.max(bounds.maxR, bounds.minR + rows - 1),
      bounds.minC, Math.max(bounds.maxC, bounds.minC + cols - 1),
    ));
  }

  private async switchFrozenTablesToLive(sheet: WorksheetSpec, tables: SpreadsheetLiveTableSpec[]): Promise<void> {
    if (!this.CanEdit || !this.CanManageDocumentLocks) {
      this.notifyError('Document lock permissions are required to unfreeze live tables.');
      return;
    }
    if (!tables.length) return;
    const workbook = this.Workbook;
    const targets = tables.filter(table => !this.isTableProtected(sheet, table));
    let skipped = tables.length - targets.length;
    const results = await Promise.all(targets.map(async table => {
      const snapshot = table.FrozenSnapshot;
      const live = await this.fetchLiveTable(table);
      return { table, snapshot, live };
    }));
    if (this.isComponentDestroyed || this.Workbook !== workbook || !workbook.Worksheets.includes(sheet)) return;
    const before = this.snapshotWorkbookCells();
    const eligible: DocumentBlockExecutionResult[] = [];
    for (const { table, snapshot, live } of results) {
      if (!this.CanEdit || !this.CanManageDocumentLocks || !sheet.LiveTables.includes(table) ||
          table.Mode !== 'Frozen' || table.FrozenSnapshot !== snapshot || !live) continue;
      if (this.isTableProtected(sheet, table, live)) {
        skipped++;
        continue;
      }
      eligible.push(live);
    }
    let committed: DocumentBlockExecutionResult[] = [];
    try {
      committed = await SpreadsheetEngine.Instance.UnfreezeLiveTablesIsolated(workbook, sheet, eligible, this.buildCellEditContext());
    } catch (error) {
      LogError(error);
    }
    if (this.isComponentDestroyed || this.Workbook !== workbook) return;
    const switched = committed.length;
    if (switched) {
      for (const live of committed) this.lastTableResults[live.BlockID] = live;
      this.ClearFrozenDriftComparisons();
      this.withLocalSessionSync(() => {
        this.syncWorkbookCellDiffsToSession(before, true);
        this.CollaborationSession?.UpdateWorkbookMetadata(workbook);
      });
      this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(workbook);
    }
    const failed = tables.length - switched - skipped;
    this.StatusBannerMessage = sheet.Name + ' · ' + switched + ' switched to Live · ' + skipped + ' skipped (protected) · ' + failed + ' failed.';
    this.cdr.markForCheck();
  }

  // ---------------------------------------------------------------------------
  // Template View Helpers
  // ---------------------------------------------------------------------------

  public GetFinancialRowClass(index: number): string {
    if (index === 1 || index <= this.ActiveSheet.FrozenRows) return 'financial-header';
    const first = this.ActiveSheet.Cells['A' + index];
    if (!first?.Style?.Bold) return '';
    const label = this.GetCellDisplayText(first).trim();
    if (/^(net\s|grand total\b)/i.test(label)) return 'financial-grand-total';
    return /^total\s/i.test(label) ? 'financial-subtotal' : '';
  }

  public get BoundRegions(): BoundRegion[] {
    return (this.ActiveSheet?.LiveTables ?? []).map(table => {
      const range = this.computeLiveTableRangeA1(table);
      const warnings: string[] = [];
      if (table.Mode === 'Frozen' && !this.IsLiveTableSnapshotVerified(table)) warnings.push('Unverified snapshot');
      if (table.AccessDenied) warnings.push('Access denied');
      else if (table.LastError) warnings.push('Refresh failed');
      return { Table: table, Range: range, Bounds: ParseRangeAddress(range, 1_048_576, 16_384), Warning: warnings.join(' · ') };
    });
  }

  public CountOtherRegionWarnings(regions: BoundRegion[]): number {
    return regions.filter((region, index) => index !== this.FreshnessIndex && region.Warning).length;
  }

  public get FreshnessIndex(): number {
    return this.freshnessIndex % (this.ActiveSheet.LiveTables.length || 1);
  }

  public NextBoundTable(): void {
    this.freshnessIndex = this.FreshnessIndex + 1;
    this.ClearFrozenDriftComparisons();
  }

  public GetBoundMode(regions: BoundRegion[], row: number, column: number): SpreadsheetLiveTableSpec['Mode'] | null {
    for (const { Bounds, Table } of regions) {
      if (Bounds && column >= Bounds.startCol && column <= Bounds.endCol && row >= Bounds.startRow && row <= Bounds.endRow) {
        return Table.Mode;
      }
    }
    return null;
  }

  public GetCellDisplayText(cell?: SpreadsheetCellSpec): string {
    if (!cell) return '';
    if (cell.DisplayValue !== undefined && cell.DisplayValue !== '') {
      return cell.DisplayValue;
    }
    const val = cell.ComputedValue ?? cell.RawValue;
    return SpreadsheetEngine.Instance.FormatCellValue(val, cell.Style);
  }

  public TryParseSparklineCell(cell?: SpreadsheetCellSpec): SparklineSvgViewModel | null {
    if (!cell) return null;
    const parsed: ParsedSparklineValue | null = ParseSparklineValue(cell.ComputedValue ?? cell.RawValue);
    if (!parsed || parsed.Values.length === 0) return null;
    const width = 84;
    const height = 20;
    const pad = 2;
    const vals = parsed.Values;
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    const span = max - min || 1;
    if (parsed.Type === 'bar' || parsed.Type === 'winloss') {
      const slotW = (width - pad * 2) / vals.length;
      const barW = Math.max(1.5, slotW - 1.2);
      const bars = vals.map((v, i) => {
        if (parsed.Type === 'winloss') {
          const positive = v >= 0;
          const h = Math.round((height - pad * 2) / 2);
          return {
            X: Number((pad + i * slotW).toFixed(2)),
            Y: positive ? pad : Math.round(height / 2),
            W: Number(barW.toFixed(2)),
            H: h,
            Positive: positive,
          };
        }
        const norm = (v - min) / span;
        const h = Math.max(2, Math.round(norm * (height - pad * 2)));
        return {
          X: Number((pad + i * slotW).toFixed(2)),
          Y: Number((height - pad - h).toFixed(2)),
          W: Number(barW.toFixed(2)),
          H: h,
          Positive: v >= 0,
        };
      });
      return { Type: parsed.Type, Width: width, Height: height, Count: vals.length, PolylinePoints: '', Bars: bars };
    }
    const stepX = vals.length > 1 ? (width - pad * 2) / (vals.length - 1) : 0;
    const pts = vals
      .map((v, i) => {
        const x = pad + (vals.length > 1 ? i * stepX : (width - pad * 2) / 2);
        const y = height - pad - ((v - min) / span) * (height - pad * 2);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
    return { Type: 'line', Width: width, Height: height, Count: vals.length, PolylinePoints: pts, Bars: [] };
  }

  public IsNumericOrRightAligned(cell?: SpreadsheetCellSpec): boolean {
    if (!cell) return false;
    if (cell.Style?.HorizontalAlign === 'right') return true;
    if (cell.Style?.HorizontalAlign === 'left' || cell.Style?.HorizontalAlign === 'center') {
      return false;
    }
    const val = cell.ComputedValue ?? cell.RawValue;
    return typeof val === 'number';
  }

  public GetConditionalTone(
    cell?: SpreadsheetCellSpec,
  ): 'success' | 'warning' | 'danger' | 'info' | null {
    if (!cell) return null;
    return SpreadsheetEngine.Instance.GetCellConditionalHighlight(this.ActiveSheet, cell);
  }

  public IsAddressInSelectedRange(rowIndex: number, colIndex: number): boolean {
    if (!this.SelectedRange) return false;
    const segments = this.SelectedRange.split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    return segments.some((segment) => this.isCellInsideRangeString(rowIndex, colIndex, segment));
  }

  public IsRowInSelectedRange(rowIndex: number): boolean {
    if (!this.SelectedRange) return false;
    const segments = this.SelectedRange.split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    return segments.some((segment) => {
      const parts = segment.split(':');
      const p1 = ParseCellAddress(parts[0]?.trim() ?? '');
      const p2 = parts.length > 1 ? ParseCellAddress(parts[1]?.trim() ?? '') : p1;
      if (!p1 || !p2) return false;
      const rMin = Math.min(p1.row, p2.row);
      const rMax = Math.max(p1.row, p2.row);
      return rowIndex >= rMin && rowIndex <= rMax;
    });
  }

  public IsColumnInSelectedRange(colIndex: number): boolean {
    if (!this.SelectedRange) return false;
    const segments = this.SelectedRange.split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    return segments.some((segment) => {
      const parts = segment.split(':');
      const p1 = ParseCellAddress(parts[0]?.trim() ?? '');
      const p2 = parts.length > 1 ? ParseCellAddress(parts[1]?.trim() ?? '') : p1;
      if (!p1 || !p2) return false;
      const cMin = Math.min(p1.col, p2.col);
      const cMax = Math.max(p1.col, p2.col);
      return colIndex >= cMin && colIndex <= cMax;
    });
  }

  private isCellInsideRangeString(rowIndex: number, colIndex: number, rangeStr: string): boolean {
    const parts = rangeStr.split(':');
    const p1 = ParseCellAddress(parts[0]?.trim() ?? '');
    const p2 = parts.length > 1 ? ParseCellAddress(parts[1]?.trim() ?? '') : p1;
    if (!p1 || !p2) return false;
    const rMin = Math.min(p1.row, p2.row);
    const rMax = Math.max(p1.row, p2.row);
    const cMin = Math.min(p1.col, p2.col);
    const cMax = Math.max(p1.col, p2.col);
    return rowIndex >= rMin && rowIndex <= rMax && colIndex >= cMin && colIndex <= cMax;
  }

  public RecordSyntheticAgentSelection(
    sheetId: string,
    boundingRange: string,
    agentName = 'AI Agent',
  ): void {
    if (this.syntheticAgentTimer) {
      clearTimeout(this.syntheticAgentTimer);
      this.pendingTimers.delete(this.syntheticAgentTimer);
      this.syntheticAgentTimer = null;
    }
    this.SyntheticAgentPresence = {
      ClientID: -999,
      UserID: 'ai-agent',
      Name: agentName,
      Color: 'var(--mj-brand-primary)',
      ActiveBlockID: `${sheetId}:${boundingRange}`,
      CanEdit: true,
      IsAgent: true,
    };
    this.cdr.markForCheck();
    this.syntheticAgentTimer = this.scheduleManagedTimeout(() => {
      this.SyntheticAgentPresence = null;
      this.syntheticAgentTimer = null;
      this.cdr.markForCheck();
    }, 6000);
  }

  public GetRemoteCollaborators(): CollaboratorPresence[] {
    const localClientId = this.CollaborationSession?.Doc?.clientID;
    const remote = this.Collaborators.filter(
      (c) => localClientId === undefined || c.ClientID !== localClientId,
    );
    const hasServerAgent = remote.some((c) => c.IsAgent === true);
    if (this.SyntheticAgentPresence && !hasServerAgent) {
      const alreadyPresent = remote.some(
        (c) =>
          c.ClientID === this.SyntheticAgentPresence?.ClientID ||
          c.UserID === this.SyntheticAgentPresence?.UserID,
      );
      if (!alreadyPresent) {
        return [...remote, this.SyntheticAgentPresence];
      }
    }
    return remote;
  }

  public GetRemoteHumanCollaborators(): CollaboratorPresence[] {
    return this.GetRemoteCollaborators().filter((c) => c.IsAgent !== true);
  }

  public ParseCollaboratorSheetRanges(activeBlockId: string | undefined): {
    SheetID: string | null;
    Ranges: string[];
  } {
    if (!activeBlockId || !activeBlockId.trim()) {
      return { SheetID: null, Ranges: [] };
    }
    const trimmed = activeBlockId.trim();
    const colonIdx = trimmed.indexOf(':');
    if (colonIdx > 0) {
      const prefix = trimmed.slice(0, colonIdx).trim();
      const remainder = trimmed.slice(colonIdx + 1).trim();
      const matchesSheet = this.Workbook?.Worksheets?.some((w) => w.SheetID === prefix);
      const isSheetPrefix =
        matchesSheet || prefix.startsWith('sheet-') || ParseCellAddress(prefix) === null;
      if (isSheetPrefix) {
        const ranges = remainder
          .split(',')
          .map((r) => r.trim())
          .filter((r) => r.length > 0);
        return { SheetID: prefix, Ranges: ranges };
      }
    }
    const ranges = trimmed
      .split(',')
      .map((r) => r.trim())
      .filter((r) => r.length > 0);
    return { SheetID: null, Ranges: ranges };
  }

  public GetCellCollaborators(rowIndex: number, colIndex: number): CollaboratorPresence[] {
    const activeSheetId = this.ActiveSheet?.SheetID;
    const remote = this.GetRemoteCollaborators();
    return remote.filter((collab) => {
      const parsed = this.ParseCollaboratorSheetRanges(collab.ActiveBlockID);
      if (parsed.SheetID !== null && parsed.SheetID !== activeSheetId) {
        return false;
      }
      return parsed.Ranges.some((rng) => this.isCellInsideRangeString(rowIndex, colIndex, rng));
    });
  }

  public GetCellCollaboratorBorderColor(rowIndex: number, colIndex: number): string | null {
    const collabs = this.GetCellCollaborators(rowIndex, colIndex);
    return collabs[0]?.Color ?? null;
  }

  public GetCellPrimaryCollaboratorBadge(
    rowIndex: number,
    colIndex: number,
  ): CollaboratorPresence | null {
    const activeSheetId = this.ActiveSheet?.SheetID;
    const remote = this.GetRemoteCollaborators();
    for (const collab of remote) {
      const parsed = this.ParseCollaboratorSheetRanges(collab.ActiveBlockID);
      if (parsed.SheetID !== null && parsed.SheetID !== activeSheetId) {
        continue;
      }
      for (const rng of parsed.Ranges) {
        const parts = rng.split(':');
        const p1 = ParseCellAddress(parts[0]?.trim() ?? '');
        const p2 = parts.length > 1 ? ParseCellAddress(parts[1]?.trim() ?? '') : p1;
        if (!p1 || !p2) continue;
        const rMin = Math.min(p1.row, p2.row);
        const cMin = Math.min(p1.col, p2.col);
        if (rowIndex === rMin && colIndex === cMin) {
          return collab;
        }
      }
    }
    return null;
  }

  public JumpToCollaboratorSelection(collab: CollaboratorPresence): void {
    const loc = collab.AgentLocation;
    const targetBlock =
      collab.ActiveBlockID ||
      (loc?.Domain === 'spreadsheet' && loc.Range
        ? `${loc.SheetID ?? loc.SheetName ?? ''}:${loc.Range}`.replace(/^:/, '')
        : undefined);
    const parsed = this.ParseCollaboratorSheetRanges(targetBlock);
    const requestedSheet = parsed.SheetID || loc?.SheetID || loc?.SheetName || null;
    if (requestedSheet && this.Workbook?.Worksheets) {
      const matchedSheet = this.Workbook.Worksheets.find(
        (w) => w.SheetID === requestedSheet || w.Name === requestedSheet,
      );
      if (matchedSheet) {
        this.Workbook.ActiveSheetID = matchedSheet.SheetID;
      }
    }
    if (parsed.Ranges.length > 0) {
      this.SelectedRanges = parsed.Ranges;
      this.SelectedRange = parsed.Ranges.join(', ');
      const firstRange = parsed.Ranges[0];
      const parts = firstRange.split(':');
      const p1 = ParseCellAddress(parts[0]?.trim() ?? '');
      const p2 = parts.length > 1 ? ParseCellAddress(parts[1]?.trim() ?? '') : p1;
      if (p1 && p2) {
        this.ActiveRowIndex = Math.min(p1.row, p2.row);
        this.ActiveColumnIndex = Math.min(p1.col, p2.col);
      } else if (p1) {
        this.ActiveRowIndex = p1.row;
        this.ActiveColumnIndex = p1.col;
      }
      this.syncFormulaBarFromActiveCell();
    }
    this.cdr.markForCheck();
  }

  public GetInitials(name: string): string {
    return (name || 'U')
      .split(/\s+/)
      .map((p) => p[0])
      .join('')
      .slice(0, 2)
      .toUpperCase();
  }

  public GetCollaborationStatusLabel(): string {
    switch (this.ConnectionStatus) {
      case 'connected':
        return 'Live Sync';
      case 'connecting':
        return 'Connecting…';
      case 'readonly':
        return 'Read-Only';
      case 'revoked':
        return 'Access Revoked';
      case 'error':
        return 'Live sync disconnected';
      case 'disconnected':
        return 'Disconnected';
      default:
        return 'Saved Locally';
    }
  }

  public RetryLiveCollaboration(): void {
    if (this.IsHistoricalVersion) return;
    const artifactId = this.CollaborationSession?.ArtifactID || this.artifactVersion?.ArtifactID;
    if (!artifactId) {
      return;
    }
    void this.collaborationService.Retry(artifactId);
  }

  private handleCollaborationMergeConflict(event: CollaborationMergeConflictEvent): void {
    this.StatusBannerMessage = MERGE_CONFLICT_WARNING_MESSAGE;
    this.collaborationService.NotifyMergeConflictToastOnce(event, this.notificationService);
    this.cdr.markForCheck();
  }

  // ---------------------------------------------------------------------------
  // Context Menu Orchestration (Zones 4a–4f)
  // ---------------------------------------------------------------------------

  public OnShellPointerDown(event: PointerEvent): void {
    this.touchContextMenuMonitor.OnPointerDown(event);
  }

  public OnShellPointerMove(event: PointerEvent): void {
    this.touchContextMenuMonitor.OnPointerMove(event);
  }

  public OnShellPointerUp(event: PointerEvent): void {
    this.touchContextMenuMonitor.OnPointerUp(event);
  }

  public OnShellPointerCancel(event: PointerEvent): void {
    this.touchContextMenuMonitor.OnPointerCancel(event);
  }

  public OnShellClick(event: MouseEvent): void {
    if (this.touchContextMenuMonitor.ConsumeSuppressedClick()) {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  private bindTouchPointerListenersOutsideZone(): void {
    this.unbindTouchPointerListeners();
    const hostEl = this.hostElementRef?.nativeElement;
    if (!hostEl) return;
    const attachListeners = (): void => {
      const onPointerDown = (event: PointerEvent): void => this.OnShellPointerDown(event);
      const onPointerMove = (event: PointerEvent): void => this.OnShellPointerMove(event);
      const onPointerUp = (event: PointerEvent): void => this.OnShellPointerUp(event);
      const onPointerCancel = (event: PointerEvent): void => this.OnShellPointerCancel(event);
      const onClickCapture = (event: MouseEvent): void => this.OnShellClick(event);
      hostEl.addEventListener('pointerdown', onPointerDown, { passive: true });
      hostEl.addEventListener('pointermove', onPointerMove, { passive: true });
      hostEl.addEventListener('pointerup', onPointerUp, { passive: true });
      hostEl.addEventListener('pointercancel', onPointerCancel, { passive: true });
      hostEl.addEventListener('click', onClickCapture, { capture: true });
      this.touchPointerCleanup = () => {
        hostEl.removeEventListener('pointerdown', onPointerDown);
        hostEl.removeEventListener('pointermove', onPointerMove);
        hostEl.removeEventListener('pointerup', onPointerUp);
        hostEl.removeEventListener('pointercancel', onPointerCancel);
        hostEl.removeEventListener('click', onClickCapture, { capture: true });
      };
    };
    if (this.ngZone) {
      this.ngZone.runOutsideAngular(attachListeners);
    } else {
      attachListeners();
    }
  }

  private queryHostElement<T extends Element>(selector: string): T | null {
    const hostEl = this.hostElementRef?.nativeElement;
    return hostEl instanceof HTMLElement ? hostEl.querySelector<T>(selector) : null;
  }

  private unbindTouchPointerListeners(): void {
    if (this.touchPointerCleanup) {
      this.touchPointerCleanup();
      this.touchPointerCleanup = null;
    }
  }

  private handleTouchContextMenuTrigger(trigger: TouchContextMenuTrigger): void {
    const el = trigger.Target instanceof HTMLElement ? trigger.Target : null;
    if (!el) return;

    const cellEl = el.closest<HTMLElement>('[data-address]');
    if (cellEl) {
      const addr = cellEl.getAttribute('data-address');
      const parsed = addr ? ParseCellAddress(addr) : null;
      if (parsed) {
        this.openCellContextMenuAtPoint(parsed.row, parsed.col, trigger.AnchorX, trigger.AnchorY, cellEl);
      }
      return;
    }

    const rowEl = el.closest<HTMLElement>('[data-testid^="sheet-row-header-"]');
    if (rowEl) {
      const testId = rowEl.getAttribute('data-testid') ?? '';
      const rowIdx = Number(testId.replace('sheet-row-header-', ''));
      if (Number.isInteger(rowIdx) && rowIdx > 0) {
        this.openRowHeaderContextMenuAtPoint(rowIdx, trigger.AnchorX, trigger.AnchorY, rowEl);
      }
      return;
    }

    const colEl = el.closest<HTMLElement>('[data-col-id]');
    if (colEl) {
      const colId = colEl.getAttribute('data-col-id');
      const col = this.ActiveSheet?.Columns.find((c) => c.ColumnID === colId);
      if (col) {
        this.openColumnHeaderContextMenuAtPoint(col, trigger.AnchorX, trigger.AnchorY, colEl);
      }
    }
  }

  public OnCellContextMenu(event: MouseEvent, rowIndex: number, colIndex: number): void {
    if (ShouldBypassCustomContextMenu(event)) return;
    event.preventDefault();
    event.stopPropagation();
    const restoreEl = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
    this.openCellContextMenuAtPoint(rowIndex, colIndex, event.clientX, event.clientY, restoreEl);
  }

  private openCellContextMenuAtPoint(
    rowIndex: number,
    colIndex: number,
    clientX: number,
    clientY: number,
    restoreEl: HTMLElement | null,
  ): void {
    if (!this.IsAddressInSelectedRange(rowIndex, colIndex)) {
      this.SelectCell(rowIndex, colIndex);
    } else {
      this.ActiveRowIndex = rowIndex;
      this.ActiveColumnIndex = colIndex;
      this.syncFormulaBarFromActiveCell();
    }

    const sheet = this.ActiveSheet;
    const primaryRange = this.SelectedRanges[0] ?? this.SelectedRange ?? FormatCellAddress(rowIndex, colIndex);
    const bounds = this.parseRangeBounds(primaryRange) ?? {
      minR: rowIndex,
      maxR: rowIndex,
      minC: colIndex,
      maxC: colIndex,
    };
    const anchorA1 = FormatCellAddress(rowIndex, colIndex);
    const rangeA1 = this.SelectedRange || anchorA1;
    const cell = sheet.Cells[anchorA1];
    const hasFormula = Boolean(cell?.Formula);
    const hasMjFormula = Boolean(
      cell?.Formula && SpreadsheetEngine.Instance.ParseMjCustomFunctionFormula(cell.Formula),
    );
    const spilledFromA1 = cell?.SpilledFrom ?? null;
    const anchorCellForSpill = spilledFromA1 ? sheet.Cells[spilledFromA1] : cell;
    const spillRangeA1 = anchorCellForSpill?.SpillRange ?? null;
    const intersectsLiveOrChartBlock = this.doesBoundsIntersectLiveOrChart(
      sheet,
      bounds.minR,
      bounds.maxR,
      bounds.minC,
      bounds.maxC,
    );

    const hasMergedCells = this.doesBoundsIntersectMergeRange(
      sheet,
      bounds.minR,
      bounds.maxR,
      bounds.minC,
      bounds.maxC,
    );
    const overlappingProtectionRules = (sheet.ProtectedRanges ?? []).filter((rule) => {
      const rb = ParseRangeAddress(rule.Range, 1_048_576, 16_384);
      if (!rb) return false;
      return (
        rb.startRow <= bounds.maxR &&
        rb.endRow >= bounds.minR &&
        rb.startCol <= bounds.maxC &&
        rb.endCol >= bounds.minC
      );
    });
    const isRangeProtected = overlappingProtectionRules.length > 0;
    const currentUserId = (this.resolveCurrentUser()?.ID ?? '').trim();
    const canUnlockRange =
      this.CanManageDocumentLocks &&
      (!isRangeProtected ||
        this.IsArtifactOwner ||
        overlappingProtectionRules.every(
          (r) => currentUserId && r.LockedByUserID && UUIDsEqual(currentUserId, r.LockedByUserID),
        ));

    const target: SheetsContextMenuTarget = {
      Kind: 'cell',
      SheetID: sheet.SheetID,
      AnchorA1: anchorA1,
      RangeA1: rangeA1,
      StartRow: bounds.minR,
      EndRow: bounds.maxR,
      StartCol: bounds.minC,
      EndCol: bounds.maxC,
      TotalRows: Math.max(1, sheet.Rows.length),
      TotalCols: Math.max(1, sheet.Columns.length),
      HasFormula: hasFormula,
      HasMjFormula: hasMjFormula,
      SpilledFromA1: spilledFromA1,
      SpillRangeA1: spillRangeA1,
      IntersectsLiveOrChartBlock: intersectsLiveOrChartBlock,
      HasMergedCells: hasMergedCells,
      IsRangeProtected: isRangeProtected,
      CanUnlockRange: canUnlockRange,
      CurrentFormat: this.ActiveCellFormatType,
      IsBold: Boolean(cell?.Style?.Bold),
      IsItalic: Boolean(cell?.Style?.Italic),
      HorizontalAlign: cell?.Style?.HorizontalAlign ?? (this.IsNumericOrRightAligned(cell) ? 'right' : 'left'),
      TextColor: cell?.Style?.TextColor ?? null,
      BackgroundColor: cell?.Style?.BackgroundColor ?? null,
      ProtectedReason: this.findProtectedReasonInRange(sheet, bounds.minR, bounds.maxR, bounds.minC, bounds.maxC),
      RangeThreadCount: this.countThreadsIntersectingRange(sheet.SheetID, bounds.minR, bounds.maxR, bounds.minC, bounds.maxC),
    };

    this.OpenContextMenuAt(target, clientX, clientY, `Cell ${rangeA1} context menu`, restoreEl);
  }

  public OnRowHeaderContextMenu(event: MouseEvent, rowIndex: number): void {
    if (ShouldBypassCustomContextMenu(event)) return;
    event.preventDefault();
    event.stopPropagation();
    const restoreEl = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
    this.openRowHeaderContextMenuAtPoint(rowIndex, event.clientX, event.clientY, restoreEl);
  }

  private openRowHeaderContextMenuAtPoint(
    rowIndex: number,
    clientX: number,
    clientY: number,
    restoreEl: HTMLElement | null,
  ): void {
    if (!this.IsRowInSelectedRange(rowIndex)) {
      this.SelectRowHeader(rowIndex);
    }

    const sheet = this.ActiveSheet;
    const totalCols = Math.max(1, sheet.Columns.length);
    const bounds = this.getSelectedRowSpan(rowIndex);
    const hasAdjacentHiddenRows = sheet.Rows.some(
      (r) => r.Hidden && r.Index >= Math.max(1, bounds.startRow - 1) && r.Index <= bounds.endRow + 1,
    );
    const visibleRows = sheet.Rows.filter((r) => !r.Hidden).length;
    const visibleRowsInRange = sheet.Rows.filter(
      (r) => !r.Hidden && r.Index >= bounds.startRow && r.Index <= bounds.endRow,
    ).length;

    const target: SheetsContextMenuTarget = {
      Kind: 'row-header',
      SheetID: sheet.SheetID,
      StartRow: bounds.startRow,
      EndRow: bounds.endRow,
      TotalRows: Math.max(1, sheet.Rows.length),
      TotalCols: totalCols,
      VisibleRows: visibleRows,
      VisibleRowsInRange: visibleRowsInRange,
      CurrentFrozenRows: sheet.FrozenRows ?? 0,
      HasAdjacentHiddenRows: hasAdjacentHiddenRows,
      ProtectedReason: this.findProtectedReasonInRange(sheet, bounds.startRow, bounds.endRow, 1, totalCols),
      RangeThreadCount: this.countThreadsIntersectingRange(sheet.SheetID, bounds.startRow, bounds.endRow, 1, totalCols),
    };

    this.OpenContextMenuAt(target, clientX, clientY, `Row ${rowIndex} context menu`, restoreEl);
  }

  public OnColumnHeaderContextMenu(event: MouseEvent, col: SpreadsheetColumnSpec): void {
    if (ShouldBypassCustomContextMenu(event)) return;
    event.preventDefault();
    event.stopPropagation();
    const restoreEl = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
    this.openColumnHeaderContextMenuAtPoint(col, event.clientX, event.clientY, restoreEl);
  }

  private openColumnHeaderContextMenuAtPoint(
    col: SpreadsheetColumnSpec,
    clientX: number,
    clientY: number,
    restoreEl: HTMLElement | null,
  ): void {
    if (!this.IsColumnInSelectedRange(col.Index)) {
      this.SelectColumnHeader(col.Letter);
    }

    const sheet = this.ActiveSheet;
    const totalRows = Math.max(1, sheet.Rows.length);
    const bounds = this.getSelectedColSpan(col.Index);
    const hasAdjacentHiddenCols = sheet.Columns.some(
      (c) => c.Hidden && c.Index >= Math.max(1, bounds.startCol - 1) && c.Index <= bounds.endCol + 1,
    );
    const visibleCols = sheet.Columns.filter((c) => !c.Hidden).length;
    const visibleColsInRange = sheet.Columns.filter(
      (c) => !c.Hidden && c.Index >= bounds.startCol && c.Index <= bounds.endCol,
    ).length;
    const sampleCell = sheet.Cells[`${ColumnIndexToLetter(bounds.startCol)}2`] ?? sheet.Cells[`${ColumnIndexToLetter(bounds.startCol)}1`];
    const currentFormat =
      sampleCell?.Style?.FormatType ??
      SpreadsheetEngine.Instance.InferFormatTypeFromPattern(sampleCell?.Style?.NumberFormatPattern);

    const target: SheetsContextMenuTarget = {
      Kind: 'col-header',
      SheetID: sheet.SheetID,
      StartCol: bounds.startCol,
      EndCol: bounds.endCol,
      StartColLetter: ColumnIndexToLetter(bounds.startCol),
      EndColLetter: ColumnIndexToLetter(bounds.endCol),
      TotalRows: totalRows,
      TotalCols: Math.max(1, sheet.Columns.length),
      VisibleCols: visibleCols,
      VisibleColsInRange: visibleColsInRange,
      CurrentFrozenColumns: sheet.FrozenColumns ?? 0,
      CurrentFormat: currentFormat,
      HasAdjacentHiddenCols: hasAdjacentHiddenCols,
      ProtectedReason: this.findProtectedReasonInRange(sheet, 1, totalRows, bounds.startCol, bounds.endCol),
      RangeThreadCount: this.countThreadsIntersectingRange(sheet.SheetID, 1, totalRows, bounds.startCol, bounds.endCol),
    };

    this.OpenContextMenuAt(target, clientX, clientY, `Column ${col.Letter} context menu`, restoreEl);
  }

  public OnWorksheetTabContextMenu(event: MouseEvent, ws: WorksheetSpec): void {
    if (ShouldBypassCustomContextMenu(event)) return;
    event.preventDefault();
    event.stopPropagation();

    const sheetIndex = this.Workbook.Worksheets.findIndex((w) => w.SheetID === ws.SheetID);
    const hiddenRowCount = ws.Rows.filter((r) => r.Hidden).length;
    const hiddenColCount = ws.Columns.filter((c) => c.Hidden).length;

    const target: SheetsContextMenuTarget = {
      Kind: 'worksheet-tab',
      SheetID: ws.SheetID,
      SheetName: ws.Name,
      SheetIndex: Math.max(0, sheetIndex),
      TotalSheets: this.Workbook.Worksheets.length,
      RowCount: ws.Rows.length,
      ColCount: ws.Columns.length,
      HiddenRowCount: hiddenRowCount,
      HiddenColCount: hiddenColCount,
      ProtectedReason: this.findProtectedReasonForSheet(ws),
    };

    const restoreEl = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
    this.OpenContextMenuAt(target, event.clientX, event.clientY, `${ws.Name} tab context menu`, restoreEl);
  }

  public OnChartContextMenu(event: MouseEvent, chart: SpreadsheetChartSpec): void {
    if (ShouldBypassCustomContextMenu(event)) return;
    event.preventDefault();
    event.stopPropagation();

    const placement = chart.Placement === 'sheet' ? 'sheet' : 'dock';
    const hasCustomSize =
      placement === 'sheet' &&
      ((typeof chart.WidthPx === 'number' && chart.WidthPx !== 400) ||
        (typeof chart.HeightPx === 'number' && chart.HeightPx !== 240));

    const target: SheetsContextMenuTarget = {
      Kind: 'chart',
      SheetID: this.ActiveSheet.SheetID,
      ChartID: chart.ChartID,
      Title: chart.Title,
      ChartType: chart.ChartType,
      Placement: placement,
      DataRangeA1: chart.SourceRange,
      HasCustomSize: hasCustomSize,
      FloatingChartCount: this.FloatingCharts.length,
    };

    const restoreEl = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
    this.OpenContextMenuAt(target, event.clientX, event.clientY, `${chart.Title} chart context menu`, restoreEl);
  }

  public OnLiveTableContextMenu(event: MouseEvent, table: SpreadsheetLiveTableSpec): void {
    if (ShouldBypassCustomContextMenu(event)) return;
    event.preventDefault();
    event.stopPropagation();

    const rangeA1 = this.computeLiveTableRangeA1(table);
    const tb = this.parseRangeBounds(rangeA1);
    const protectedReason =
      this.ActiveSheet && tb
        ? this.findProtectedReasonInRange(this.ActiveSheet, tb.minR, tb.maxR, tb.minC, tb.maxC)
        : null;

    const target: SheetsContextMenuTarget = {
      Kind: 'live-table',
      SheetID: this.ActiveSheet.SheetID,
      TableID: table.TableID,
      Title: table.Title,
      Mode: table.Mode,
      RangeA1: rangeA1,
      ProtectedReason: protectedReason,
    };

    const restoreEl = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
    this.OpenContextMenuAt(target, event.clientX, event.clientY, `${table.Title} live table context menu`, restoreEl);
  }

  public OnEmbeddedArtifactContextMenu(event: MouseEvent, emb: SpreadsheetEmbeddedArtifactSpec): void {
    if (ShouldBypassCustomContextMenu(event)) return;
    event.preventDefault();
    event.stopPropagation();

    const target: SheetsContextMenuTarget = {
      Kind: 'embedded-artifact',
      SheetID: this.ActiveSheet.SheetID,
      EmbedID: emb.EmbedID,
      Title: emb.Title,
      ArtifactType: emb.ArtifactTypeName,
      AnchorCellA1: emb.AnchorCell || 'A1',
      HasSourceArtifactID: Boolean(emb.ArtifactID),
    };

    const restoreEl = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
    this.OpenContextMenuAt(target, event.clientX, event.clientY, `${emb.Title} embedded artifact context menu`, restoreEl);
  }

  public OpenContextMenuForActiveSelectionFromKeyboard(): void {
    if (typeof document === 'undefined') return;
    const addr = this.ActiveCellAddress;
    const hostEl = this.hostElementRef?.nativeElement instanceof HTMLElement
      ? this.hostElementRef.nativeElement
      : null;
    const queriedCell = hostEl?.querySelector(`[data-testid="sheet-cell-${addr}"]`) ?? null;
    const activeCellEl = queriedCell instanceof HTMLElement
      ? queriedCell
      : this.sheetsGridContainerRef?.nativeElement ?? null;
    const anchor = activeCellEl
      ? ComputeElementContextMenuAnchor(activeCellEl)
      : { X: 120, Y: 120 };
    this.openCellContextMenuAtPoint(
      this.ActiveRowIndex,
      this.ActiveColumnIndex,
      anchor.X,
      anchor.Y,
      activeCellEl,
    );
  }

  public OpenContextMenuAt(
    target: SheetsContextMenuTarget,
    clientX: number,
    clientY: number,
    ariaLabel: string,
    restoreFocusEl: HTMLElement | null,
  ): void {
    const isMac =
      typeof navigator !== 'undefined' &&
      /mac/i.test(navigator.platform || navigator.userAgent || '');

    this.ContextMenuItems = BuildSheetsContextMenu({
      Target: target,
      CanEdit: this.CanEdit,
      CanComment: this.CanComment,
      CanManageDocumentLocks: this.CanManageDocumentLocks,
      HasClipboardData: Boolean(this.SheetsClipboardBuffer && this.SheetsClipboardBuffer.Cells.length > 0),
      ClipboardSourceRangeA1: this.SheetsClipboardBuffer?.SourceRangeA1 ?? null,
      IsMac: isMac,
    });
    this.ContextMenuX = clientX;
    this.ContextMenuY = clientY;
    this.ContextMenuAriaLabel = ariaLabel;
    this.ContextMenuRestoreFocusEl = restoreFocusEl;
    this.ContextMenuOpen = true;
    this.cdr.markForCheck();
  }

  public CloseContextMenu(): void {
    if (!this.ContextMenuOpen) return;
    this.ContextMenuOpen = false;
    this.cdr.markForCheck();
  }

  public OnContextMenuCommand(command: SheetsContextMenuCommand): void {
    this.CloseContextMenu();
    switch (command.Type) {
      case 'cut':
        this.cutSelectedRangeToClipboard();
        break;
      case 'copy':
        this.CopySelectedRangeToClipboard();
        break;
      case 'copy-special':
        this.copySpecialSelectionToClipboard(command.Kind);
        break;
      case 'paste':
        void this.applyClipboardPaste(command.Kind);
        break;
      case 'insert-rows':
        this.insertRowsAt(command.Position, command.Count, command.AtRowIndex);
        break;
      case 'delete-rows':
        this.deleteRowsAt(command.StartRowIndex, command.Count);
        break;
      case 'insert-cols':
        this.insertColsAt(command.Position, command.Count, command.AtColIndex);
        break;
      case 'delete-cols':
        this.deleteColsAt(command.StartColIndex, command.Count);
        break;
      case 'clear-range':
        this.clearRangeByKind(command.Kind, command.RangeA1);
        break;
      case 'set-number-format':
        this.applyRangeStyle(command.RangeA1, {
          FormatType: command.Format,
          NumberFormatPattern: SpreadsheetEngine.Instance.DefaultPatternForFormatType(command.Format),
        });
        break;
      case 'toggle-bold':
        this.toggleBoldForRange(command.RangeA1);
        break;
      case 'toggle-italic':
        this.toggleItalicForRange(command.RangeA1);
        break;
      case 'set-align':
        this.applyRangeStyle(command.RangeA1, { HorizontalAlign: command.Align });
        break;
      case 'set-color':
        this.applyRangeStyle(
          command.RangeA1,
          command.Target === 'fill'
            ? { BackgroundColor: command.CssColor ?? undefined }
            : { TextColor: command.CssColor ?? undefined },
        );
        break;
      case 'create-chart-from-selection':
        this.SelectedRanges = [command.RangeA1];
        this.SelectedRange = command.RangeA1;
        this.AddRangeChartFromSelection();
        break;
      case 'open-range-comments':
        this.openCommentsForRange(command.RangeA1);
        break;
      case 'add-range-comment':
        this.openCommentsForRange(command.RangeA1, true);
        break;
      case 'refresh-mj-formula':
        void this.RefreshAllLiveData(true);
        break;
      case 'inspect-mj-formula':
        this.inspectFormulaCell(command.AddressA1);
        break;
      case 'select-spill-range':
        this.selectRangeString(command.RangeA1);
        break;
      case 'select-row':
        this.selectRowRange(command.StartRow ?? command.RowIndex, command.EndRow ?? command.RowIndex);
        break;
      case 'set-row-height':
        this.promptAndSetRowHeight(command.StartRowIndex, command.EndRowIndex);
        break;
      case 'auto-fit-row-height':
        this.autoFitRowHeights(command.StartRowIndex, command.EndRowIndex);
        break;
      case 'freeze-up-to-row':
        if (this.CanEdit) {
          this.ActiveSheet.FrozenRows = command.RowIndex;
          this.CollaborationSession?.UpdateWorksheetStructure(this.ActiveSheet, this.Workbook);
          this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
          this.cdr.markForCheck();
        }
        break;
      case 'hide-rows':
        this.hideRowsRange(command.StartRowIndex, command.EndRowIndex);
        break;
      case 'unhide-adjacent-rows':
        this.unhideAdjacentRows(command.StartRowIndex, command.EndRowIndex);
        break;
      case 'select-col':
        this.selectColumnRange(command.StartCol ?? command.ColIndex, command.EndCol ?? command.ColIndex);
        break;
      case 'sort-col':
        if (this.CanEdit) {
          try {
            const beforeSort = this.snapshotWorkbookCells();
            SpreadsheetEngine.Instance.SortWorksheet(
              this.Workbook,
              this.ActiveSheet.SheetID,
              {
                ColumnLetter: command.ColumnLetter,
                Direction: command.Direction,
                HeaderRows: 1,
              },
              this.buildCellEditContext(),
            );
            this.withLocalSessionSync(() => {
              this.syncWorkbookCellDiffsToSession(beforeSort, true);
              this.CollaborationSession?.UpdateWorkbookMetadata(this.Workbook);
            });
            this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
            this.cdr.markForCheck();
          } catch (err) {
            this.notifyError(err instanceof Error ? err.message : 'Sort blocked by protected range.');
          }
        }
        break;
      case 'set-col-width':
        this.promptAndSetColWidth(command.StartColIndex, command.EndColIndex);
        break;
      case 'auto-fit-col-width':
        this.autoFitColWidths(command.StartColIndex, command.EndColIndex);
        break;
      case 'freeze-up-to-col':
        if (this.CanEdit) {
          this.ActiveSheet.FrozenColumns = command.ColIndex;
          this.CollaborationSession?.UpdateWorksheetStructure(this.ActiveSheet, this.Workbook);
          this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
          this.cdr.markForCheck();
        }
        break;
      case 'hide-cols':
        this.hideColsRange(command.StartColIndex, command.EndColIndex);
        break;
      case 'unhide-adjacent-cols':
        this.unhideAdjacentCols(command.StartColIndex, command.EndColIndex);
        break;
      case 'rename-sheet':
        this.BeginRenameWorksheetTab(command.SheetID);
        break;
      case 'duplicate-sheet':
        this.duplicateWorksheetTab(command.SheetID);
        break;
      case 'insert-sheet':
        this.AddNewWorksheetTab();
        break;
      case 'move-sheet':
        this.moveWorksheetTab(command.SheetID, command.Direction);
        break;
      case 'unhide-all-in-sheet':
        this.unhideAllInSheet(command.SheetID);
        break;
      case 'export-sheet-csv':
        this.exportSheetCsv(command.SheetID, command.Mode);
        break;
      case 'export-workbook-xlsx':
        this.ExportWorkbookAsXlsx();
        break;
      case 'delete-sheet':
        this.deleteWorksheetById(command.SheetID);
        break;
      case 'open-chart-editor': {
        const chart = this.ActiveSheet.Charts?.find((c) => c.ChartID === command.ChartID);
        if (chart) this.OpenChartEditorModal(chart);
        break;
      }
      case 'set-chart-type': {
        const chart = this.ActiveSheet.Charts?.find((c) => c.ChartID === command.ChartID);
        if (chart) this.OnChartTypeChanged(chart, command.ChartType);
        break;
      }
      case 'toggle-chart-placement': {
        const chart = this.ActiveSheet.Charts?.find((c) => c.ChartID === command.ChartID);
        if (chart) this.ToggleChartPlacement(chart);
        break;
      }
      case 'reset-chart-size':
        this.resetChartSize(command.ChartID);
        break;
      case 'bring-chart-to-front':
        this.bringChartToFront(command.ChartID);
        break;
      case 'select-chart-source-range':
        this.selectChartSourceRange(command.ChartID);
        break;
      case 'duplicate-chart':
        this.duplicateChart(command.ChartID);
        break;
      case 'copy-chart-slide-block': {
        const chart = this.ActiveSheet.Charts?.find((c) => c.ChartID === command.ChartID);
        if (chart) this.CopySlideBlockDescriptorForChart(chart);
        break;
      }
      case 'delete-chart':
        this.deleteChart(command.ChartID);
        break;
      case 'refresh-live-table': {
        const table = this.ActiveSheet.LiveTables?.find((t) => t.TableID === command.TableID);
        if (table) void this.RefreshSingleLiveTable(table);
        break;
      }
      case 'select-live-table-range':
        this.selectLiveTableRange(command.TableID);
        break;
      case 'toggle-live-table-mode':
        this.toggleLiveTableMode(command.TableID);
        break;
      case 'open-live-table-editor':
        this.openLiveTableConfiguration(command.TableID);
        break;
      case 'copy-live-table-block':
        this.copyLiveTableBlockDescriptor(command.TableID);
        break;
      case 'delete-live-table':
        this.deleteLiveTable(command.TableID);
        break;
      case 'open-embedded-artifact':
        this.openEmbeddedArtifact(command.EmbedID);
        break;
      case 'select-embedded-anchor':
        this.selectEmbeddedAnchor(command.EmbedID);
        break;
      case 'refresh-embedded-artifact':
        delete this.EmbeddedArtifactVersions[command.EmbedID];
        delete this.EmbeddedArtifactErrors[command.EmbedID];
        void this.hydrateEmbeddedArtifactVersions();
        break;
      case 'delete-embedded-artifact':
        this.deleteEmbeddedArtifact(command.EmbedID);
        break;
      case 'merge-cells':
        this.selectRangeString(command.RangeA1);
        this.MergeSelectedRange();
        break;
      case 'unmerge-cells':
        this.selectRangeString(command.RangeA1);
        this.UnmergeSelectedRange();
        break;
      case 'open-validation-drawer':
        this.selectRangeString(command.RangeA1);
        this.OpenValidationDrawer();
        break;
      case 'open-conditional-format-drawer':
        this.selectRangeString(command.RangeA1);
        this.OpenConditionalFormatDrawer();
        break;
      case 'open-named-range-modal':
        this.selectRangeString(command.RangeA1);
        this.OpenNamedRangeModal();
        break;
      case 'toggle-range-protection':
        this.selectRangeString(command.RangeA1);
        this.ToggleSelectedRangeProtection();
        break;
      case 'propose-suggestion':
        this.OpenProposeSuggestionModal(command.RangeA1);
        break;
    }
  }

  public GetFrozenColumnLeftPx(colIndex: number): number {
    let left = 42;
    for (const col of this.VisibleColumns) {
      if (col.Index < colIndex) {
        left += (col.Width ?? 14) * 8;
      }
    }
    return left;
  }

  public GetFrozenRowTopPx(rowIndex: number): number {
    let top = 28;
    for (const row of this.VisibleRows) {
      if (row.Index < rowIndex) {
        top += row.Height ?? 28;
      }
    }
    return top;
  }

  private selectRowRange(startRow: number, endRow: number): void {
    this.FlushPendingEdits();
    const minRow = Math.max(1, Math.min(startRow, endRow));
    const maxRow = Math.max(minRow, Math.max(startRow, endRow));
    const cols = this.ActiveSheet?.Columns ?? [];
    const lastColLetter = cols.length > 0 ? cols[cols.length - 1].Letter : 'Z';
    const rowRange = `A${minRow}:${lastColLetter}${maxRow}`;
    this.ActiveRowIndex = minRow;
    this.ActiveColumnIndex = 1;
    this.DragAnchorAddress = `A${minRow}`;
    this.syncFormulaBarFromActiveCell();
    this.SelectedRanges = [rowRange];
    this.SelectedRange = rowRange;
    this.broadcastSelectionPresence();
    this.cdr.markForCheck();
  }

  private selectColumnRange(startCol: number, endCol: number): void {
    this.FlushPendingEdits();
    const minCol = Math.max(1, Math.min(startCol, endCol));
    const maxCol = Math.max(minCol, Math.max(startCol, endCol));
    const startLetter = ColumnIndexToLetter(minCol);
    const endLetter = ColumnIndexToLetter(maxCol);
    const rowCount = this.ActiveSheet?.Rows?.length ?? 100;
    const colRange = `${startLetter}1:${endLetter}${rowCount}`;
    this.ActiveRowIndex = 1;
    this.ActiveColumnIndex = minCol;
    this.DragAnchorAddress = `${startLetter}1`;
    this.syncFormulaBarFromActiveCell();
    this.SelectedRanges = [colRange];
    this.SelectedRange = colRange;
    this.broadcastSelectionPresence();
    this.cdr.markForCheck();
  }

  public IsCellInCutSource(rowIndex: number, colIndex: number): boolean {
    const buf = this.SheetsClipboardBuffer;
    if (!buf || buf.Mode !== 'cut' || buf.SourceSheetID !== this.ActiveSheet?.SheetID) {
      return false;
    }
    return this.isCellInsideRangeString(rowIndex, colIndex, buf.SourceRangeA1);
  }

  public BeginRenameWorksheetTab(sheetId: string, event?: MouseEvent): void {
    event?.stopPropagation();
    if (!this.CanEdit) return;
    const ws = this.Workbook.Worksheets.find((w) => w.SheetID === sheetId);
    if (!ws) return;
    this.RenamingSheetID = sheetId;
    this.RenameSheetDraftName = ws.Name;
    this.cdr.markForCheck();
    if (typeof document !== 'undefined') {
      this.scheduleManagedTimeout(() => {
        const input = this.queryHostElement<HTMLInputElement>('[data-testid="sheet-tab-rename-input"]');
        if (input) {
          input.focus();
          input.select();
        }
      }, 0);
    }
  }

  public CommitRenameWorksheetTab(): void {
    const sheetId = this.RenamingSheetID;
    if (!sheetId) return;
    const nextName = this.RenameSheetDraftName.trim();
    this.RenamingSheetID = null;
    if (!nextName || !this.CanEdit) {
      this.cdr.markForCheck();
      return;
    }
    const renamed = SpreadsheetEngine.Instance.RenameWorksheet(this.Workbook, sheetId, nextName, true);
    if (renamed) {
      this.CollaborationSession?.UpdateWorkbookMetadata(this.Workbook);
      this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
      this.syncFormulaBarFromActiveCell();
    }
    this.cdr.markForCheck();
  }

  public CancelRenameWorksheetTab(): void {
    this.RenamingSheetID = null;
    this.RenameSheetDraftName = '';
    this.cdr.markForCheck();
  }

  private captureSelectionIntoClipboardBuffer(mode: 'copy' | 'cut'): void {
    const sheet = this.ActiveSheet;
    if (!sheet) return;
    const primaryRange = this.SelectedRanges[0] ?? this.SelectedRange ?? this.ActiveCellAddress;
    const rawBounds = this.parseRangeBounds(primaryRange) ?? {
      minR: this.ActiveRowIndex,
      maxR: this.ActiveRowIndex,
      minC: this.ActiveColumnIndex,
      maxC: this.ActiveColumnIndex,
    };
    const bounds = this.clampRangeBoundsToSafeWindow(rawBounds, sheet);
    const cells: SheetsClipboardCellEntry[] = [];
    for (let r = bounds.minR; r <= bounds.maxR; r++) {
      for (let c = bounds.minC; c <= bounds.maxC; c++) {
        const addr = FormatCellAddress(r, c);
        const cell = sheet.Cells[addr];
        const value = cell?.ComputedValue ?? cell?.RawValue ?? null;
        cells.push({
          RowOffset: r - bounds.minR,
          ColOffset: c - bounds.minC,
          Value: value,
          Formula: cell?.Formula ?? undefined,
          Format: cell?.Style?.FormatType,
          Bold: cell?.Style?.Bold,
          Italic: cell?.Style?.Italic,
          HorizontalAlign: cell?.Style?.HorizontalAlign,
          TextColor: cell?.Style?.TextColor,
          BackgroundColor: cell?.Style?.BackgroundColor,
        });
      }
    }
    const startA1 = FormatCellAddress(bounds.minR, bounds.minC);
    const endA1 = FormatCellAddress(bounds.maxR, bounds.maxC);
    this.SheetsClipboardBuffer = {
      Mode: mode,
      SourceSheetID: sheet.SheetID,
      SourceRangeA1: startA1 === endA1 ? startA1 : `${startA1}:${endA1}`,
      RowCount: bounds.maxR - bounds.minR + 1,
      ColCount: bounds.maxC - bounds.minC + 1,
      Cells: cells,
    };
    this.cdr.markForCheck();
  }

  private cutSelectedRangeToClipboard(): void {
    if (!this.CanEdit) return;
    const primaryRange = this.SelectedRanges[0] ?? this.SelectedRange ?? this.ActiveCellAddress;
    const bounds = this.parseRangeBounds(primaryRange) ?? {
      minR: this.ActiveRowIndex,
      maxR: this.ActiveRowIndex,
      minC: this.ActiveColumnIndex,
      maxC: this.ActiveColumnIndex,
    };
    const protectedReason = this.findProtectedReasonInRange(
      this.ActiveSheet,
      bounds.minR,
      bounds.maxR,
      bounds.minC,
      bounds.maxC,
    );
    if (protectedReason) {
      this.StatusBannerMessage = protectedReason;
      this.cdr.markForCheck();
      return;
    }
    this.captureSelectionIntoClipboardBuffer('cut');
    const { tsv } = this.buildSelectedRangeClipboardPayloads();
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(tsv).catch(() => undefined);
    }
  }

  private copySpecialSelectionToClipboard(
    kind: 'values' | 'formula' | 'csv' | 'markdown' | 'live-block',
  ): void {
    const sheet = this.ActiveSheet;
    if (!sheet) return;
    const primaryRange = this.SelectedRanges[0] ?? this.SelectedRange ?? this.ActiveCellAddress;
    const rawBounds = this.parseRangeBounds(primaryRange) ?? {
      minR: this.ActiveRowIndex,
      maxR: this.ActiveRowIndex,
      minC: this.ActiveColumnIndex,
      maxC: this.ActiveColumnIndex,
    };
    const bounds = this.clampRangeBoundsToSafeWindow(rawBounds, sheet);

    let text = '';
    if (kind === 'formula') {
      text = this.ActiveCellSpec?.Formula ?? String(this.ActiveCellSpec?.RawValue ?? '');
    } else if (kind === 'values') {
      const rows: string[] = [];
      for (let r = bounds.minR; r <= bounds.maxR; r++) {
        const cols: string[] = [];
        for (let c = bounds.minC; c <= bounds.maxC; c++) {
          const cell = sheet.Cells[FormatCellAddress(r, c)];
          const raw = cell?.ComputedValue ?? cell?.RawValue ?? '';
          cols.push(raw === null || raw === undefined ? '' : String(raw));
        }
        rows.push(cols.join('\t'));
      }
      text = rows.join('\n');
    } else if (kind === 'csv') {
      const rows: string[] = [];
      for (let r = bounds.minR; r <= bounds.maxR; r++) {
        const cols: string[] = [];
        for (let c = bounds.minC; c <= bounds.maxC; c++) {
          const cell = sheet.Cells[FormatCellAddress(r, c)];
          const val = String(cell?.DisplayValue ?? cell?.ComputedValue ?? cell?.RawValue ?? '');
          const escaped = val.includes(',') || val.includes('"') || val.includes('\n')
            ? `"${val.replace(/"/g, '""')}"`
            : val;
          cols.push(escaped);
        }
        rows.push(cols.join(','));
      }
      text = rows.join('\n');
    } else if (kind === 'markdown') {
      const mdRows: string[] = [];
      for (let r = bounds.minR; r <= bounds.maxR; r++) {
        const cols: string[] = [];
        for (let c = bounds.minC; c <= bounds.maxC; c++) {
          const cell = sheet.Cells[FormatCellAddress(r, c)];
          const val = String(cell?.DisplayValue ?? cell?.ComputedValue ?? cell?.RawValue ?? '').replace(/\\/g, '\\\\').replace(/\|/g, '\\|');
          cols.push(val);
        }
        mdRows.push(`| ${cols.join(' | ')} |`);
        if (r === bounds.minR) {
          mdRows.push(`| ${cols.map(() => '---').join(' | ')} |`);
        }
      }
      text = mdRows.join('\n');
    } else if (kind === 'live-block') {
      const matchingTable = sheet.LiveTables?.find((t) => {
        const tableBounds = this.parseRangeBounds(this.computeLiveTableRangeA1(t));
        if (!tableBounds) return false;
        return !(bounds.maxR < tableBounds.minR || bounds.minR > tableBounds.maxR || bounds.maxC < tableBounds.minC || bounds.minC > tableBounds.maxC);
      });
      if (matchingTable) {
        text = JSON.stringify(this.liveTableToBlockSpec(matchingTable, matchingTable.Mode), null, 2);
      } else if (sheet.Charts && sheet.Charts.length > 0) {
        this.CopySlideBlockDescriptorForChart(sheet.Charts[0]);
        return;
      }
    }

    if (text && typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text).catch(() => undefined);
    }
    this.StatusBannerMessage = `Copied selection as ${kind}.`;
    this.cdr.markForCheck();
  }

  private async applyClipboardPaste(kind: 'all' | 'values' | 'formatting'): Promise<void> {
    if (!this.CanEdit) return;
    const buf = this.SheetsClipboardBuffer;
    if (!buf || buf.Cells.length === 0) {
      if (kind === 'all' && typeof navigator !== 'undefined' && navigator.clipboard?.readText) {
        try {
          const tsv = await navigator.clipboard.readText();
          if (tsv) {
            this.ApplyTsvPasteAtActiveCell(tsv);
          }
        } catch {
          // Clipboard read permission denied in browser/headless context
        }
      }
      return;
    }

    const sheet = this.ActiveSheet;
    const destMinR = this.ActiveRowIndex;
    const destMaxR = this.ActiveRowIndex + Math.max(0, buf.RowCount - 1);
    const destMinC = this.ActiveColumnIndex;
    const destMaxC = this.ActiveColumnIndex + Math.max(0, buf.ColCount - 1);
    const destProtReason = this.findProtectedReasonInRange(sheet, destMinR, destMaxR, destMinC, destMaxC);
    if (destProtReason) {
      this.StatusBannerMessage = destProtReason;
      this.cdr.markForCheck();
      return;
    }
    const sourceSheetForCut =
      buf.Mode === 'cut' && kind === 'all'
        ? this.Workbook.Worksheets.find((w) => w.SheetID === buf.SourceSheetID)
        : undefined;
    const srcBounds = this.parseRangeBounds(buf.SourceRangeA1);
    if (sourceSheetForCut && srcBounds) {
      const srcProtReason = this.findProtectedReasonInRange(
        sourceSheetForCut,
        srcBounds.minR,
        srcBounds.maxR,
        srcBounds.minC,
        srcBounds.maxC,
      );
      if (srcProtReason) {
        this.StatusBannerMessage = srcProtReason;
        this.cdr.markForCheck();
        return;
      }
    }

    const prevRowCount = sheet.Rows.length;
    const prevColCount = sheet.Columns.length;
    const editContext = this.buildCellEditContext();
    const rowDelta = srcBounds ? this.ActiveRowIndex - srcBounds.minR : 0;
    const colDelta = srcBounds ? this.ActiveColumnIndex - srcBounds.minC : 0;
    const updatedCells: SpreadsheetCellSpec[] = [];
    const sameSheetDeletes: Array<{ rowId: string; colId: string }> = [];
    const crossSheetDeletes: Array<{ rowId: string; colId: string }> = [];
    const sourceCellsBeforeCut = new Map<string, { rowId: string; colId: string }>();
    if (sourceSheetForCut) {
      for (const [addr, cell] of Object.entries(sourceSheetForCut.Cells)) {
        if (cell.RowID && cell.ColumnID) {
          sourceCellsBeforeCut.set(addr, { rowId: cell.RowID, colId: cell.ColumnID });
        }
      }
    }
    const destAddrs = new Set<string>();

    try {
      for (const entry of buf.Cells) {
        const targetRow = this.ActiveRowIndex + entry.RowOffset;
        const targetCol = this.ActiveColumnIndex + entry.ColOffset;
        const addr = FormatCellAddress(targetRow, targetCol);
        destAddrs.add(addr);
        const existing = sheet.Cells[addr];

        if (kind === 'values') {
          const updated = SpreadsheetEngine.Instance.SetCell(
            this.Workbook,
            sheet.SheetID,
            addr,
            {
              Value: entry.Value,
              Formula: null,
              Style: existing?.Style,
            },
            true,
            editContext,
          );
          if (updated) updatedCells.push(updated);
        } else if (kind === 'formatting') {
          const nextStyle: SpreadsheetCellStyleSpec = {
            ...existing?.Style,
            FormatType: entry.Format ?? existing?.Style?.FormatType,
            NumberFormatPattern: entry.Format
              ? SpreadsheetEngine.Instance.DefaultPatternForFormatType(entry.Format)
              : existing?.Style?.NumberFormatPattern,
            Bold: entry.Bold ?? false,
            Italic: entry.Italic ?? false,
            HorizontalAlign: entry.HorizontalAlign,
            TextColor: entry.TextColor,
            BackgroundColor: entry.BackgroundColor,
          };
          const updated = SpreadsheetEngine.Instance.SetCell(
            this.Workbook,
            sheet.SheetID,
            addr,
            {
              Value: existing?.RawValue ?? null,
              Formula: existing?.Formula ?? null,
              Style: nextStyle,
            },
            true,
            editContext,
          );
          if (updated) updatedCells.push(updated);
        } else {
          const shiftedFormula = entry.Formula
            ? this.shiftFormulaRelativeReferences(entry.Formula, rowDelta, colDelta)
            : null;
          const nextStyle: SpreadsheetCellStyleSpec | undefined =
            entry.Format || entry.Bold || entry.Italic || entry.HorizontalAlign || entry.TextColor || entry.BackgroundColor
              ? {
                  FormatType: entry.Format,
                  NumberFormatPattern: entry.Format
                    ? SpreadsheetEngine.Instance.DefaultPatternForFormatType(entry.Format)
                    : undefined,
                  Bold: entry.Bold,
                  Italic: entry.Italic,
                  HorizontalAlign: entry.HorizontalAlign,
                  TextColor: entry.TextColor,
                  BackgroundColor: entry.BackgroundColor,
                }
              : undefined;
          this.clearExistingStyleIfWritable(sheet, addr, editContext);
          const updated = SpreadsheetEngine.Instance.SetCell(
            this.Workbook,
            sheet.SheetID,
            addr,
            {
              Value: shiftedFormula ? null : entry.Value,
              Formula: shiftedFormula,
              Style: nextStyle,
            },
            true,
            editContext,
          );
          if (updated) updatedCells.push(updated);
        }
      }

      if (buf.Mode === 'cut' && kind === 'all') {
        const destStart = FormatCellAddress(this.ActiveRowIndex, this.ActiveColumnIndex);
        if (buf.SourceSheetID !== sheet.SheetID || destStart !== buf.SourceRangeA1.split(':')[0]) {
          const sameSheetOverlap =
            buf.SourceSheetID === sheet.SheetID &&
            srcBounds != null &&
            !(
              srcBounds.maxR < destMinR ||
              srcBounds.minR > destMaxR ||
              srcBounds.maxC < destMinC ||
              srcBounds.minC > destMaxC
            );

          let clearedSourceAddrs: string[] = [];
          if (!sameSheetOverlap) {
            clearedSourceAddrs = SpreadsheetEngine.Instance.ClearRange(
              this.Workbook,
              buf.SourceSheetID,
              buf.SourceRangeA1,
              true,
              editContext,
            );
          } else if (srcBounds) {
            for (const srcAddr of Array.from(sourceCellsBeforeCut.keys())) {
              const pos = ParseCellAddress(srcAddr);
              if (
                pos &&
                pos.row >= srcBounds.minR &&
                pos.row <= srcBounds.maxR &&
                pos.col >= srcBounds.minC &&
                pos.col <= srcBounds.maxC &&
                !destAddrs.has(srcAddr)
              ) {
                const cleared = SpreadsheetEngine.Instance.ClearRange(
                  this.Workbook,
                  buf.SourceSheetID,
                  srcAddr,
                  false,
                  editContext,
                );
                clearedSourceAddrs.push(...cleared);
              }
            }
            if (clearedSourceAddrs.length > 0) {
              SpreadsheetEngine.Instance.EvaluateWorkbook(this.Workbook);
            }
          }

          const seenDeletes = new Set<string>();
          const targetDeletes = buf.SourceSheetID === sheet.SheetID ? sameSheetDeletes : crossSheetDeletes;
          for (const clearedAddr of clearedSourceAddrs) {
            if (buf.SourceSheetID === sheet.SheetID && destAddrs.has(clearedAddr)) {
              continue;
            }
            const ids = sourceCellsBeforeCut.get(clearedAddr);
            if (ids) {
              const key = `${ids.rowId}::${ids.colId}`;
              if (!seenDeletes.has(key)) {
                seenDeletes.add(key);
                targetDeletes.push(ids);
              }
            }
          }
        }
        this.SheetsClipboardBuffer = null;
      }
    } catch (err) {
      this.StatusBannerMessage =
        err instanceof Error ? err.message : 'Paste blocked by a protected cell range.';
      this.cdr.markForCheck();
      return;
    }

    if (sheet.Rows.length !== prevRowCount || sheet.Columns.length !== prevColCount) {
      this.CollaborationSession?.UpdateWorksheetStructure(sheet, this.Workbook);
    }

    if (crossSheetDeletes.length > 0 && buf.SourceSheetID !== sheet.SheetID) {
      this.CollaborationSession?.BatchUpdateSpreadsheetCells(
        buf.SourceSheetID,
        [],
        crossSheetDeletes,
        this.Workbook,
      );
    }

    if (updatedCells.length > 0 || sameSheetDeletes.length > 0) {
      this.CollaborationSession?.BatchUpdateSpreadsheetCells(
        sheet.SheetID,
        updatedCells,
        sameSheetDeletes,
        this.Workbook,
      );
      const endAddr = FormatCellAddress(
        this.ActiveRowIndex + buf.RowCount - 1,
        this.ActiveColumnIndex + buf.ColCount - 1,
      );
      const startAddr = FormatCellAddress(this.ActiveRowIndex, this.ActiveColumnIndex);
      const nextRange = startAddr === endAddr ? startAddr : `${startAddr}:${endAddr}`;
      this.SelectedRanges = [nextRange];
      this.SelectedRange = nextRange;
      this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
      this.syncFormulaBarFromActiveCell();
      this.cdr.markForCheck();
    }
  }

  private shiftFormulaRelativeReferences(formula: string, rowDelta: number, colDelta: number): string {
    if (rowDelta === 0 && colDelta === 0) return formula;
    return SpreadsheetEngine.Instance.ShiftFormulaReferences(formula, rowDelta, colDelta);
  }

  private insertRowsAt(position: 'above' | 'below', count: number, atRowIndex: number): void {
    if (!this.CanEdit) return;
    const insertAt = position === 'below' ? atRowIndex + 1 : atRowIndex;
    const protectedReason = this.findProtectedReasonInRange(
      this.ActiveSheet,
      insertAt,
      insertAt,
      1,
      16_384,
    );
    if (protectedReason) {
      this.StatusBannerMessage = protectedReason;
      this.cdr.markForCheck();
      return;
    }
    const before = this.snapshotWorkbookCells();
    try {
      SpreadsheetEngine.Instance.InsertRows(
        this.Workbook,
        this.ActiveSheet.SheetID,
        insertAt,
        count,
        { ...this.buildCellEditContext(), BypassProtection: true },
      );
      this.withLocalSessionSync(() => {
        this.CollaborationSession?.UpdateWorksheetStructure(this.ActiveSheet, this.Workbook);
        this.syncWorkbookCellDiffsToSession(before, false, true);
      });
      this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
      this.syncFormulaBarFromActiveCell();
      this.cdr.markForCheck();
    } catch (err) {
      this.notifyError(err instanceof Error ? err.message : 'Insert rows blocked by protected range.');
    }
  }

  private deleteRowsAt(startRowIndex: number, count: number): void {
    if (!this.CanEdit) return;
    const normalizedCount = Math.max(1, Math.floor(count));
    const protectedReason = this.findProtectedReasonInRange(
      this.ActiveSheet,
      startRowIndex,
      startRowIndex + normalizedCount - 1,
      1,
      16_384,
    );
    if (protectedReason) {
      this.StatusBannerMessage = protectedReason;
      this.cdr.markForCheck();
      return;
    }
    const before = this.snapshotWorkbookCells();
    try {
      SpreadsheetEngine.Instance.DeleteRows(
        this.Workbook,
        this.ActiveSheet.SheetID,
        startRowIndex,
        count,
        { ...this.buildCellEditContext(), BypassProtection: true },
      );
      this.withLocalSessionSync(() => {
        this.CollaborationSession?.UpdateWorksheetStructure(this.ActiveSheet, this.Workbook);
        this.syncWorkbookCellDiffsToSession(before, false, true);
      });
      this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
      this.syncFormulaBarFromActiveCell();
      this.cdr.markForCheck();
    } catch (err) {
      this.notifyError(err instanceof Error ? err.message : 'Delete rows blocked by protected range.');
    }
  }

  private insertColsAt(position: 'left' | 'right', count: number, atColIndex: number): void {
    if (!this.CanEdit) return;
    const insertAt = position === 'right' ? atColIndex + 1 : atColIndex;
    const protectedReason = this.findProtectedReasonInRange(
      this.ActiveSheet,
      1,
      1_048_576,
      insertAt,
      insertAt,
    );
    if (protectedReason) {
      this.StatusBannerMessage = protectedReason;
      this.cdr.markForCheck();
      return;
    }
    const before = this.snapshotWorkbookCells();
    try {
      SpreadsheetEngine.Instance.InsertColumns(
        this.Workbook,
        this.ActiveSheet.SheetID,
        insertAt,
        count,
        { ...this.buildCellEditContext(), BypassProtection: true },
      );
      this.withLocalSessionSync(() => {
        this.CollaborationSession?.UpdateWorksheetStructure(this.ActiveSheet, this.Workbook);
        this.syncWorkbookCellDiffsToSession(before, false, true);
      });
      this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
      this.syncFormulaBarFromActiveCell();
      this.cdr.markForCheck();
    } catch (err) {
      this.notifyError(err instanceof Error ? err.message : 'Insert columns blocked by protected range.');
    }
  }

  private deleteColsAt(startColIndex: number, count: number): void {
    if (!this.CanEdit) return;
    const normalizedCount = Math.max(1, Math.floor(count));
    const protectedReason = this.findProtectedReasonInRange(
      this.ActiveSheet,
      1,
      1_048_576,
      startColIndex,
      startColIndex + normalizedCount - 1,
    );
    if (protectedReason) {
      this.StatusBannerMessage = protectedReason;
      this.cdr.markForCheck();
      return;
    }
    const before = this.snapshotWorkbookCells();
    try {
      SpreadsheetEngine.Instance.DeleteColumns(
        this.Workbook,
        this.ActiveSheet.SheetID,
        startColIndex,
        count,
        { ...this.buildCellEditContext(), BypassProtection: true },
      );
      this.withLocalSessionSync(() => {
        this.CollaborationSession?.UpdateWorksheetStructure(this.ActiveSheet, this.Workbook);
        this.syncWorkbookCellDiffsToSession(before, false, true);
      });
      this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
      this.syncFormulaBarFromActiveCell();
      this.cdr.markForCheck();
    } catch (err) {
      this.notifyError(err instanceof Error ? err.message : 'Delete columns blocked by protected range.');
    }
  }

  private clearRangeByKind(kind: 'contents' | 'formatting' | 'all', rangeA1: string): void {
    if (!this.CanEdit) return;
    const sheet = this.ActiveSheet;
    const segments = rangeA1.split(',').map((s) => s.trim()).filter((s) => s.length > 0);
    const editContext = this.buildCellEditContext();
    const updatedCells: SpreadsheetCellSpec[] = [];
    const deletedCells: Array<{ rowId: string; colId: string }> = [];
    const seenDeletes = new Set<string>();
    const beforeCells = new Map<string, { rowId: string; colId: string }>();
    if (kind === 'all') {
      for (const [addr, cell] of Object.entries(sheet.Cells)) {
        if (cell.RowID && cell.ColumnID) {
          beforeCells.set(addr, { rowId: cell.RowID, colId: cell.ColumnID });
        }
      }
    }

    try {
      for (const seg of segments) {
        if (kind === 'all') {
          const clearedAddrs = SpreadsheetEngine.Instance.ClearRange(
            this.Workbook,
            sheet.SheetID,
            seg,
            true,
            editContext,
          );
          for (const clearedAddr of clearedAddrs) {
            const ids = beforeCells.get(clearedAddr);
            if (ids) {
              const key = `${ids.rowId}::${ids.colId}`;
              if (!seenDeletes.has(key)) {
                seenDeletes.add(key);
                deletedCells.push(ids);
              }
            }
          }
        } else {
          const rawBounds = this.parseRangeBounds(seg);
          if (!rawBounds) continue;
          const bounds = this.clampRangeBoundsToSafeWindow(rawBounds, sheet);
          for (let r = bounds.minR; r <= bounds.maxR; r++) {
            for (let c = bounds.minC; c <= bounds.maxC; c++) {
              const addr = FormatCellAddress(r, c);
              const existing = sheet.Cells[addr];
              if (!existing) continue;
              const preservedStyle = kind === 'contents' ? existing.Style : undefined;
              const rawValue = existing.RawValue ?? null;
              const formula = existing.Formula ?? null;
              if (kind === 'formatting') {
                this.clearExistingStyleIfWritable(sheet, addr, editContext);
              }
              const updated = SpreadsheetEngine.Instance.SetCell(
                this.Workbook,
                sheet.SheetID,
                addr,
                {
                  Value: kind === 'contents' ? null : rawValue,
                  Formula: kind === 'contents' ? null : formula,
                  Style: preservedStyle,
                },
                true,
                editContext,
              );
              if (updated) updatedCells.push(updated);
            }
          }
        }
      }
    } catch (err) {
      this.StatusBannerMessage =
        err instanceof Error ? err.message : 'Selected range contains protected cells.';
      this.cdr.markForCheck();
      return;
    }

    if (updatedCells.length > 0 || deletedCells.length > 0) {
      this.CollaborationSession?.BatchUpdateSpreadsheetCells(
        sheet.SheetID,
        updatedCells,
        deletedCells,
        this.Workbook,
      );
    } else {
      this.CollaborationSession?.UpdateWorksheetStructure(sheet, this.Workbook);
    }
    this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
    this.syncFormulaBarFromActiveCell();
    this.cdr.markForCheck();
  }

  private toggleBoldForRange(rangeA1: string): void {
    const activeCell = this.ActiveCellSpec;
    this.applyRangeStyle(rangeA1, { Bold: !activeCell?.Style?.Bold });
  }

  private toggleItalicForRange(rangeA1: string): void {
    const activeCell = this.ActiveCellSpec;
    this.applyRangeStyle(rangeA1, { Italic: !activeCell?.Style?.Italic });
  }

  private applyRangeStyle(rangeA1: string, stylePatch: Partial<SpreadsheetCellStyleSpec>): void {
    if (!this.CanEdit) return;
    const sheet = this.ActiveSheet;
    const segments = rangeA1.split(',').map((s) => s.trim()).filter((s) => s.length > 0);
    const editContext = this.buildCellEditContext();
    const updatedCells: SpreadsheetCellSpec[] = [];

    try {
      for (const seg of segments) {
        const rawBounds = this.parseRangeBounds(seg) ?? {
          minR: this.ActiveRowIndex,
          maxR: this.ActiveRowIndex,
          minC: this.ActiveColumnIndex,
          maxC: this.ActiveColumnIndex,
        };
        const bounds = this.clampRangeBoundsToSafeWindow(rawBounds, sheet);
        for (let r = bounds.minR; r <= bounds.maxR; r++) {
          for (let c = bounds.minC; c <= bounds.maxC; c++) {
            const addr = FormatCellAddress(r, c);
            const existing = sheet.Cells[addr];
            const nextStyle: SpreadsheetCellStyleSpec = {
              ...existing?.Style,
              ...stylePatch,
            };
            if ('TextColor' in stylePatch && stylePatch.TextColor === undefined) {
              delete nextStyle.TextColor;
            }
            if ('BackgroundColor' in stylePatch && stylePatch.BackgroundColor === undefined) {
              delete nextStyle.BackgroundColor;
            }
            const styleToApply: SpreadsheetCellStyleSpec | undefined =
              Object.keys(nextStyle).length > 0 ? nextStyle : undefined;
            this.clearExistingStyleIfWritable(sheet, addr, editContext);
            const updated = SpreadsheetEngine.Instance.SetCell(
              this.Workbook,
              sheet.SheetID,
              addr,
              {
                Value: existing?.RawValue ?? null,
                Formula: existing?.Formula ?? null,
                Style: styleToApply,
              },
              false,
              editContext,
            );
            if (updated) updatedCells.push(updated);
          }
        }
      }
      SpreadsheetEngine.Instance.EvaluateWorkbook(this.Workbook);
    } catch (err) {
      this.StatusBannerMessage =
        err instanceof Error ? err.message : 'Formatting blocked by a protected cell range.';
      this.cdr.markForCheck();
      return;
    }

    if (updatedCells.length > 0) {
      this.CollaborationSession?.BatchUpdateSpreadsheetCells(sheet.SheetID, updatedCells, [], this.Workbook);
    }
    this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
    this.cdr.markForCheck();
  }

  private promptAndSetRowHeight(startRow: number, endRow: number): void {
    if (!this.CanEdit) return;
    const current = this.ActiveSheet.Rows.find((r) => r.Index === startRow)?.Height ?? 28;
    const labelSuffix = startRow === endRow ? `Row ${startRow}` : `Rows ${startRow}–${endRow}`;
    this.PendingDimensionPrompt = {
      Kind: 'row-height',
      StartIndex: startRow,
      EndIndex: endRow,
      Title: `Set Row Height (${labelSuffix})`,
      Label: 'Row height in pixels (16–240)',
      Min: 16,
      Max: 240,
      Value: current,
    };
    this.cdr.markForCheck();
    this.scheduleManagedTimeout(() => {
      const input = this.queryHostElement<HTMLInputElement>('[data-testid="sheet-dimension-input"]');
      input?.focus();
      input?.select();
    }, 0);
  }

  private autoFitRowHeights(startRow: number, endRow: number): void {
    if (!this.CanEdit) return;
    for (const row of this.ActiveSheet.Rows) {
      if (row.Index >= startRow && row.Index <= endRow) {
        let maxLines = 1;
        for (const col of this.ActiveSheet.Columns) {
          const cell = this.ActiveSheet.Cells[`${col.Letter}${row.Index}`];
          const text = String(cell?.DisplayValue ?? cell?.ComputedValue ?? cell?.RawValue ?? '');
          const lineCount = text.split('\n').length;
          if (lineCount > maxLines) maxLines = lineCount;
        }
        row.Height = Math.max(28, Math.min(240, maxLines * 20 + 8));
      }
    }
    this.CollaborationSession?.UpdateWorksheetStructure(this.ActiveSheet, this.Workbook);
    this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
    this.cdr.markForCheck();
  }

  private hideRowsRange(startRow: number, endRow: number): void {
    if (!this.CanEdit) return;
    const visibleRows = this.ActiveSheet.Rows.filter((r) => !r.Hidden);
    const hidingCount = visibleRows.filter((r) => r.Index >= startRow && r.Index <= endRow).length;
    if (visibleRows.length - hidingCount < 1) {
      this.StatusBannerMessage = 'At least one row must remain visible.';
      this.cdr.markForCheck();
      return;
    }
    for (const row of this.ActiveSheet.Rows) {
      if (row.Index >= startRow && row.Index <= endRow) {
        row.Hidden = true;
      }
    }
    this.CollaborationSession?.UpdateWorksheetStructure(this.ActiveSheet, this.Workbook);
    this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
    this.cdr.markForCheck();
  }

  private unhideAdjacentRows(startRow: number, endRow: number): void {
    if (!this.CanEdit) return;
    for (const row of this.ActiveSheet.Rows) {
      if (row.Index >= Math.max(1, startRow - 1) && row.Index <= endRow + 1) {
        row.Hidden = false;
      }
    }
    this.CollaborationSession?.UpdateWorksheetStructure(this.ActiveSheet, this.Workbook);
    this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
    this.cdr.markForCheck();
  }

  private promptAndSetColWidth(startCol: number, endCol: number): void {
    if (!this.CanEdit) return;
    const current = this.ActiveSheet.Columns.find((c) => c.Index === startCol)?.Width ?? 14;
    const startLetter = ColumnIndexToLetter(startCol);
    const endLetter = ColumnIndexToLetter(endCol);
    const labelSuffix = startCol === endCol ? `Column ${startLetter}` : `Columns ${startLetter}–${endLetter}`;
    this.PendingDimensionPrompt = {
      Kind: 'col-width',
      StartIndex: startCol,
      EndIndex: endCol,
      Title: `Set Column Width (${labelSuffix})`,
      Label: 'Column width in characters (5–60)',
      Min: 5,
      Max: 60,
      Value: current,
    };
    this.cdr.markForCheck();
    this.scheduleManagedTimeout(() => {
      const input = this.queryHostElement<HTMLInputElement>('[data-testid="sheet-dimension-input"]');
      input?.focus();
      input?.select();
    }, 0);
  }

  public ConfirmDimensionPrompt(): void {
    const prompt = this.PendingDimensionPrompt;
    if (!prompt || !this.CanEdit) {
      this.PendingDimensionPrompt = null;
      this.cdr.markForCheck();
      return;
    }
    const parsed = Number(prompt.Value);
    if (!Number.isFinite(parsed)) {
      this.PendingDimensionPrompt = null;
      this.cdr.markForCheck();
      return;
    }
    const clamped = Math.max(prompt.Min, Math.min(prompt.Max, Math.round(parsed)));
    if (prompt.Kind === 'row-height') {
      for (const row of this.ActiveSheet.Rows) {
        if (row.Index >= prompt.StartIndex && row.Index <= prompt.EndIndex) {
          row.Height = clamped;
        }
      }
    } else {
      for (const col of this.ActiveSheet.Columns) {
        if (col.Index >= prompt.StartIndex && col.Index <= prompt.EndIndex) {
          col.Width = clamped;
        }
      }
    }
    this.PendingDimensionPrompt = null;
    this.CollaborationSession?.UpdateWorksheetStructure(this.ActiveSheet, this.Workbook);
    this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
    this.cdr.markForCheck();
  }

  public CancelDimensionPrompt(): void {
    this.PendingDimensionPrompt = null;
    this.cdr.markForCheck();
  }

  private autoFitColWidths(startCol: number, endCol: number): void {
    if (!this.CanEdit) return;
    for (const col of this.ActiveSheet.Columns) {
      if (col.Index >= startCol && col.Index <= endCol) {
        let maxLen = Math.max(8, (col.Header ?? col.Letter).length + 2);
        for (const row of this.ActiveSheet.Rows) {
          const cell = this.ActiveSheet.Cells[`${col.Letter}${row.Index}`];
          const text = String(cell?.DisplayValue ?? cell?.ComputedValue ?? cell?.RawValue ?? '');
          if (text.length + 2 > maxLen) {
            maxLen = text.length + 2;
          }
        }
        col.Width = Math.max(8, Math.min(48, maxLen));
      }
    }
    this.CollaborationSession?.UpdateWorksheetStructure(this.ActiveSheet, this.Workbook);
    this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
    this.cdr.markForCheck();
  }

  private hideColsRange(startCol: number, endCol: number): void {
    if (!this.CanEdit) return;
    const visibleCols = this.ActiveSheet.Columns.filter((c) => !c.Hidden);
    const hidingCount = visibleCols.filter((c) => c.Index >= startCol && c.Index <= endCol).length;
    if (visibleCols.length - hidingCount < 1) {
      this.StatusBannerMessage = 'At least one column must remain visible.';
      this.cdr.markForCheck();
      return;
    }
    for (const col of this.ActiveSheet.Columns) {
      if (col.Index >= startCol && col.Index <= endCol) {
        col.Hidden = true;
      }
    }
    this.CollaborationSession?.UpdateWorksheetStructure(this.ActiveSheet, this.Workbook);
    this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
    this.cdr.markForCheck();
  }

  private unhideAdjacentCols(startCol: number, endCol: number): void {
    if (!this.CanEdit) return;
    for (const col of this.ActiveSheet.Columns) {
      if (col.Index >= Math.max(1, startCol - 1) && col.Index <= endCol + 1) {
        col.Hidden = false;
      }
    }
    this.CollaborationSession?.UpdateWorksheetStructure(this.ActiveSheet, this.Workbook);
    this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
    this.cdr.markForCheck();
  }

  private duplicateWorksheetTab(sheetId: string): void {
    if (!this.CanEdit) return;
    const source = this.Workbook.Worksheets.find((w) => w.SheetID === sheetId);
    if (!source) return;
    let candidateName = `${source.Name} (Copy)`;
    let suffix = 2;
    while (this.Workbook.Worksheets.some((w) => w.Name.toLowerCase() === candidateName.toLowerCase())) {
      candidateName = `${source.Name} (Copy ${suffix++})`;
    }
    const created = SpreadsheetEngine.Instance.AddWorksheet(
      this.Workbook,
      candidateName,
      source.Rows.length,
      source.Columns.length,
    );
    created.FrozenRows = source.FrozenRows;
    created.FrozenColumns = source.FrozenColumns;

    const rowIdMap = new Map<string, string>();
    for (let i = 0; i < source.Rows.length; i++) {
      const srcRow = source.Rows[i];
      const dstRow = created.Rows[i];
      if (dstRow) {
        rowIdMap.set(srcRow.RowID, dstRow.RowID);
        dstRow.Height = srcRow.Height;
        dstRow.Hidden = srcRow.Hidden;
      }
    }
    const colIdMap = new Map<string, string>();
    for (let i = 0; i < source.Columns.length; i++) {
      const srcCol = source.Columns[i];
      const dstCol = created.Columns[i];
      if (dstCol) {
        colIdMap.set(srcCol.ColumnID, dstCol.ColumnID);
        dstCol.Width = srcCol.Width;
        dstCol.Hidden = srcCol.Hidden;
        dstCol.Header = srcCol.Header;
      }
    }

    const clonedCells: Record<string, SpreadsheetCellSpec> = {};
    for (const [addr, cell] of Object.entries(source.Cells)) {
      const cloned = JSON.parse(JSON.stringify(cell)) as SpreadsheetCellSpec;
      const pos = ParseCellAddress(addr);
      const mappedRowId =
        (cell.RowID ? rowIdMap.get(cell.RowID) : undefined) ??
        (pos && created.Rows[pos.row - 1] ? created.Rows[pos.row - 1].RowID : cloned.RowID);
      const mappedColId =
        (cell.ColumnID ? colIdMap.get(cell.ColumnID) : undefined) ??
        (pos && created.Columns[pos.col - 1] ? created.Columns[pos.col - 1].ColumnID : cloned.ColumnID);
      cloned.RowID = mappedRowId;
      cloned.ColumnID = mappedColId;
      clonedCells[addr] = cloned;
    }
    created.Cells = clonedCells;

    const cloneIdPrefix = `${created.SheetID}-${Date.now().toString(36)}`;
    created.Charts = (source.Charts ?? []).map((chart, idx) => ({
      ...(JSON.parse(JSON.stringify(chart)) as SpreadsheetChartSpec),
      ChartID: `chart-${cloneIdPrefix}-${idx + 1}`,
      SheetID: created.SheetID,
    }));
    created.LiveTables = (source.LiveTables ?? []).map((table, idx) => ({
      ...(JSON.parse(JSON.stringify(table)) as SpreadsheetLiveTableSpec),
      TableID: `tbl-${cloneIdPrefix}-${idx + 1}`,
    }));
    const clonedTableIDs = new Map(source.LiveTables.map((table, idx) => [table.TableID, created.LiveTables[idx].TableID]));
    for (const cell of Object.values(created.Cells)) {
      const owner = cell.LiveTableID ?? cell.LiveOrigin?.TableID;
      const newOwner = owner ? clonedTableIDs.get(owner) : undefined;
      if (!newOwner) continue;
      cell.LiveTableID = newOwner;
      if (cell.LiveOrigin) cell.LiveOrigin.TableID = newOwner;
    }
    created.EmbeddedArtifacts = (source.EmbeddedArtifacts ?? []).map((emb, idx) => ({
      ...(JSON.parse(JSON.stringify(emb)) as SpreadsheetEmbeddedArtifactSpec),
      EmbedID: `emb-${cloneIdPrefix}-${idx + 1}`,
    }));
    created.ProtectedRanges = source.ProtectedRanges
      ? source.ProtectedRanges.map((rule, idx) => ({
          ...(JSON.parse(JSON.stringify(rule)) as SpreadsheetProtectedRangeSpec),
          RangeID: `prot-${cloneIdPrefix}-${idx + 1}`,
        }))
      : undefined;
    created.SortSpec = source.SortSpec
      ? (JSON.parse(JSON.stringify(source.SortSpec)) as SpreadsheetSortSpec)
      : source.SortSpec;
    created.FilterSpecs = JSON.parse(JSON.stringify(source.FilterSpecs ?? [])) as SpreadsheetFilterSpec[];
    created.ValidationRules = (source.ValidationRules ?? []).map((rule, idx) => ({
      ...(JSON.parse(JSON.stringify(rule)) as SpreadsheetValidationRuleSpec),
      RuleID: `val-${cloneIdPrefix}-${idx + 1}`,
    }));
    created.ConditionalFormats = (source.ConditionalFormats ?? []).map((rule, idx) => ({
      ...(JSON.parse(JSON.stringify(rule)) as SpreadsheetConditionalFormatRuleSpec),
      RuleID: `cf-${cloneIdPrefix}-${idx + 1}`,
    }));
    created.ClearedSpillChildren = source.ClearedSpillChildren ? [...source.ClearedSpillChildren] : undefined;

    this.Workbook.ActiveSheetID = created.SheetID;
    SpreadsheetEngine.Instance.EvaluateWorkbook(this.Workbook);
    this.withLocalSessionSync(() => {
      this.CollaborationSession?.UpdateWorkbookMetadata(this.Workbook);
    });
    this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
    this.cdr.markForCheck();
  }

  private moveWorksheetTab(sheetId: string, direction: 'left' | 'right'): void {
    if (!this.CanEdit) return;
    const idx = this.Workbook.Worksheets.findIndex((w) => w.SheetID === sheetId);
    if (idx < 0) return;
    const targetIdx = direction === 'left' ? idx - 1 : idx + 1;
    if (targetIdx < 0 || targetIdx >= this.Workbook.Worksheets.length) return;
    const next = [...this.Workbook.Worksheets];
    const [moved] = next.splice(idx, 1);
    next.splice(targetIdx, 0, moved);
    this.Workbook.Worksheets = next;
    this.CollaborationSession?.UpdateWorkbookMetadata(this.Workbook);
    this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
    this.cdr.markForCheck();
  }

  private unhideAllInSheet(sheetId: string): void {
    if (!this.CanEdit) return;
    const ws = this.Workbook.Worksheets.find((w) => w.SheetID === sheetId);
    if (!ws) return;
    for (const r of ws.Rows) r.Hidden = false;
    for (const c of ws.Columns) c.Hidden = false;
    this.CollaborationSession?.UpdateWorksheetStructure(ws, this.Workbook);
    this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
    this.cdr.markForCheck();
  }

  private exportSheetCsv(sheetId: string, mode: 'copy' | 'download'): void {
    const csv = SpreadsheetEngine.Instance.ExportToCsv(this.Workbook, sheetId);
    if (mode === 'copy') {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(csv).catch(() => undefined);
      }
      this.StatusBannerMessage = 'Copied worksheet CSV to clipboard.';
      this.cdr.markForCheck();
      return;
    }
    const ws = this.Workbook.Worksheets.find((w) => w.SheetID === sheetId);
    const bytes = new TextEncoder().encode(csv);
    this.downloadBinaryBytes(
      bytes,
      `${(ws?.Name || 'sheet').replace(/[^A-Za-z0-9_-]/g, () => '_')}.csv`,
      'text/csv;charset=utf-8',
    );
    this.StatusBannerMessage = `Exported "${ws?.Name || 'sheet'}.csv"`;
    this.cdr.markForCheck();
  }

  private deleteWorksheetById(sheetId: string): void {
    if (!this.CanEdit || this.Workbook.Worksheets.length <= 1) return;
    const targetSheet = this.Workbook.Worksheets.find((w) => w.SheetID === sheetId);
    if (!targetSheet) return;
    const protectedReason = this.findProtectedReasonForSheet(targetSheet);
    if (protectedReason) {
      this.StatusBannerMessage = protectedReason;
      this.cdr.markForCheck();
      return;
    }
    this.Workbook.Worksheets = this.Workbook.Worksheets.filter((w) => w.SheetID !== sheetId);
    this.pendingAiCache = undefined;
    if (this.Workbook.ActiveSheetID === sheetId) {
      this.Workbook.ActiveSheetID = this.Workbook.Worksheets[0].SheetID;
    }
    this.CollaborationSession?.UpdateWorkbookMetadata(this.Workbook);
    this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
    this.cdr.markForCheck();
  }

  private resetChartSize(chartId: string): void {
    if (!this.CanEdit) return;
    const chart = this.ActiveSheet.Charts?.find((c) => c.ChartID === chartId);
    if (!chart) return;
    chart.WidthPx = 400;
    chart.HeightPx = 240;
    this.commitChartStructureChange();
  }

  private bringChartToFront(chartId: string): void {
    if (!this.CanEdit || !this.ActiveSheet.Charts) return;
    const idx = this.ActiveSheet.Charts.findIndex((c) => c.ChartID === chartId);
    if (idx < 0 || idx === this.ActiveSheet.Charts.length - 1) return;
    const [chart] = this.ActiveSheet.Charts.splice(idx, 1);
    this.ActiveSheet.Charts.push(chart);
    this.commitChartStructureChange();
  }

  private selectChartSourceRange(chartId: string): void {
    const chart = this.ActiveSheet.Charts?.find((c) => c.ChartID === chartId);
    if (!chart?.SourceRange) return;
    this.selectRangeString(chart.SourceRange);
  }

  private duplicateChart(chartId: string): void {
    if (!this.CanEdit || !this.ActiveSheet.Charts) return;
    const source = this.ActiveSheet.Charts.find((c) => c.ChartID === chartId);
    if (!source) return;
    const existingIds = new Set(this.ActiveSheet.Charts.map((c) => c.ChartID));
    let nextNum = this.ActiveSheet.Charts.length + 1;
    while (existingIds.has(`chart-${nextNum}`)) nextNum++;
    const copy: SpreadsheetChartSpec = {
      ...source,
      ChartID: `chart-${nextNum}`,
      Title: `${source.Title} (Copy)`,
      OffsetX: typeof source.OffsetX === 'number' ? source.OffsetX + 24 : undefined,
      OffsetY: typeof source.OffsetY === 'number' ? source.OffsetY + 24 : undefined,
    };
    this.ActiveSheet.Charts.push(copy);
    this.commitChartStructureChange();
  }

  private deleteChart(chartId: string): void {
    if (!this.CanEdit || !this.ActiveSheet.Charts) return;
    this.ActiveSheet.Charts = this.ActiveSheet.Charts.filter((c) => c.ChartID !== chartId);
    delete this.SelectedChartSeriesByChartID[chartId];
    this.commitChartStructureChange();
  }

  private selectLiveTableRange(tableId: string): void {
    const table = this.ActiveSheet.LiveTables?.find((t) => t.TableID === tableId);
    if (!table) return;
    this.selectRangeString(this.computeLiveTableRangeA1(table));
  }

  private toggleLiveTableMode(tableId: string): void {
    if (!this.CanEdit) return;
    const table = this.ActiveSheet.LiveTables?.find((t) => t.TableID === tableId);
    if (!table) return;
    if (table.Mode === 'Frozen') {
      void this.UnfreezeLiveTable(table);
    } else {
      this.PromptFreezeLiveTable(table);
    }
  }

  private openLiveTableConfiguration(tableId: string): void {
    if (!this.CanEdit) return;
    const table = this.ActiveSheet.LiveTables?.find((t) => t.TableID === tableId);
    if (!table) return;
    this.EditingLiveTableID = table.TableID;
    this.NewLiveTableTitle = table.Title;
    this.NewLiveTableSourceType = table.SourceType;
    this.NewLiveTableEntityName = table.EntityName ?? 'AI Agents';
    this.NewLiveTableViewID = table.ViewID ?? '';
    this.NewLiveTableViewName = table.ViewName ?? '';
    this.NewLiveTableExtraFilter = table.ExtraFilter ?? '';
    this.NewLiveTableQueryName = table.QueryName ?? '';
    this.NewLiveTableAnchorCell = table.AnchorCell || 'A1';
    this.editingCalculatedColumns = IdentifyCalculatedColumns(table.CalculatedColumns ?? []);
    const firstCalc = this.editingCalculatedColumns[0];
    this.NewLiveTableCalcHeader = firstCalc?.Header ?? '';
    this.NewLiveTableCalcFormula = firstCalc?.FormulaTemplate ?? '';
    this.ShowAddLiveTableModal = true;
    void this.loadSavedViewsForLiveTable();
    this.cdr.markForCheck();
  }

  private copyLiveTableBlockDescriptor(tableId: string): void {
    const table = this.ActiveSheet.LiveTables?.find((t) => t.TableID === tableId);
    if (!table) return;
    const json = JSON.stringify(this.liveTableToBlockSpec(table, table.Mode), null, 2);
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(json).catch(() => undefined);
    }
    this.StatusBannerMessage = `Copied Live Table block JSON (${table.Title}).`;
    this.cdr.markForCheck();
  }

  private deleteLiveTable(tableId: string): void {
    if (!this.CanEdit || !this.ActiveSheet.LiveTables) return;
    try {
      SpreadsheetEngine.Instance.RemoveLiveTable(this.Workbook, this.ActiveSheet.SheetID, tableId, this.buildCellEditContext());
    } catch (err) {
      this.notifyError(err instanceof Error ? err.message : 'Unable to remove live table.');
      return;
    }
    delete this.lastTableResults[tableId];
    this.ClearFrozenDriftComparisons();
    SpreadsheetEngine.Instance.EvaluateWorkbook(this.Workbook);
    this.withLocalSessionSync(() => this.CollaborationSession?.UpdateWorkbookMetadata(this.Workbook));
    this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
    this.cdr.markForCheck();
  }

  public IsEditingEmbeddedArtifact(emb: SpreadsheetEmbeddedArtifactSpec): boolean {
    return this.CanEdit && emb.AllowInlineEdit !== false && this.EditingEmbeddedArtifactIDs.has(emb.EmbedID);
  }

  public ToggleInlineEmbeddedArtifactEdit(emb: SpreadsheetEmbeddedArtifactSpec): void {
    if (!this.CanEdit || emb.AllowInlineEdit === false) return;
    if (this.EditingEmbeddedArtifactIDs.has(emb.EmbedID)) {
      this.EditingEmbeddedArtifactIDs.delete(emb.EmbedID);
    } else {
      this.EditingEmbeddedArtifactIDs.add(emb.EmbedID);
    }
    this.cdr.markForCheck();
  }

  public OpenEmbeddedArtifactRecord(emb: SpreadsheetEmbeddedArtifactSpec): void {
    this.openEmbeddedArtifact(emb.EmbedID);
  }

  private openEmbeddedArtifact(embedId: string): void {
    const emb = this.ActiveSheet.EmbeddedArtifacts?.find((e) => e.EmbedID === embedId);
    if (!emb?.ArtifactID || !IsValidUUID(emb.ArtifactID)) return;
    this.OpenEntityRecord.emit({
      entityName: 'MJ: Artifacts',
      compositeKey: CompositeKey.FromID(emb.ArtifactID),
    });
  }

  private selectEmbeddedAnchor(embedId: string): void {
    const emb = this.ActiveSheet.EmbeddedArtifacts?.find((e) => e.EmbedID === embedId);
    if (!emb) return;
    this.selectRangeString(emb.AnchorCell || 'A1');
  }

  private deleteEmbeddedArtifact(embedId: string): void {
    if (!this.CanEdit || !this.ActiveSheet.EmbeddedArtifacts) return;
    this.ActiveSheet.EmbeddedArtifacts = this.ActiveSheet.EmbeddedArtifacts.filter(
      (e) => e.EmbedID !== embedId,
    );
    this.liveEmbedExportResults?.delete(embedId);
    this.CollaborationSession?.UpdateWorksheetStructure(this.ActiveSheet, this.Workbook);
    this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
    this.cdr.markForCheck();
  }

  private openCommentsForRange(rangeA1: string, focusComposer = false): void {
    this.selectRangeString(rangeA1);
    this.ShowCommentsDrawer = true;
    if (focusComposer) {
      this.IsNewCommentComposerFocused = true;
    }
    this.cdr.markForCheck();
    if (focusComposer) {
      this.scheduleManagedTimeout(() => {
        if (typeof this.sheetNewCommentComposer?.Focus === 'function') {
          this.sheetNewCommentComposer.Focus();
          return;
        }
        if (typeof document !== 'undefined') {
          const input = this.queryHostElement<HTMLTextAreaElement>(
            '#sheet-comment-input, [data-testid="sheet-comment-input"]',
          );
          input?.focus();
        }
      }, 0);
    }
  }

  private inspectFormulaCell(addressA1: string): void {
    const parsed = ParseCellAddress(addressA1);
    if (parsed) {
      this.ActiveRowIndex = parsed.row;
      this.ActiveColumnIndex = parsed.col;
      this.syncFormulaBarFromActiveCell();
    }
    const cell = this.ActiveSheet.Cells[addressA1];
    this.StatusBannerMessage = cell?.Formula
      ? `${addressA1}: ${cell.Formula}`
      : `${addressA1}: No formula`;
    this.cdr.markForCheck();
  }

  private selectRangeString(rangeA1: string): void {
    const parts = rangeA1.split(',').map((s) => s.trim()).filter((s) => s.length > 0);
    if (parts.length === 0) return;
    this.SelectedRanges = parts;
    this.SelectedRange = parts.join(', ');
    const bounds = this.parseRangeBounds(parts[0]);
    if (bounds) {
      this.ActiveRowIndex = bounds.minR;
      this.ActiveColumnIndex = bounds.minC;
      this.DragAnchorAddress = FormatCellAddress(bounds.minR, bounds.minC);
    }
    this.syncFormulaBarFromActiveCell();
    this.broadcastSelectionPresence();
    this.cdr.markForCheck();
  }

  /**
   * Verifies write permission before stripping `existing.Style`, preventing partial mutation on protected cells
   * and ensuring `SpreadsheetEngine.SetCell` does not shallow-merge stale style properties back in.
   */
  private clearExistingStyleIfWritable(
    sheet: WorksheetSpec,
    addr: string,
    editContext: SpreadsheetCellEditContext,
  ): void {
    const perm = SpreadsheetEngine.Instance.CheckCellWritePermission(sheet, addr, editContext);
    if (!perm.Allowed) {
      throw new Error(perm.Reason || `Cell '${addr}' is protected.`);
    }
    const existing = sheet.Cells[addr];
    if (existing) {
      delete existing.Style;
    }
  }

  private isActorAllowedForProtectedRule(
    rule: SpreadsheetProtectedRangeSpec,
    editContext: SpreadsheetCellEditContext,
  ): boolean {
    if (editContext.BypassProtection) {
      return true;
    }
    const actor = (editContext.UserID ?? '').trim();
    if (actor && editContext.OwnerUserID && UUIDsEqual(actor, editContext.OwnerUserID)) {
      return true;
    }
    if (actor && rule.LockedByUserID && UUIDsEqual(actor, rule.LockedByUserID)) {
      return true;
    }
    if (rule.AllowEditors && editContext.IsEditor) {
      return true;
    }
    return false;
  }

  private findProtectedReasonForSheet(sheet: WorksheetSpec): string | null {
    const rules = sheet.ProtectedRanges;
    if (!Array.isArray(rules) || rules.length === 0) {
      return null;
    }
    const editContext = this.buildCellEditContext();
    if (editContext.BypassProtection) {
      return null;
    }
    for (const rule of rules) {
      if (!this.isActorAllowedForProtectedRule(rule, editContext)) {
        return (
          rule.Description ||
          `Worksheet '${sheet.Name}' contains protected range '${rule.Range}' (locked by ${rule.LockedByUserID}).`
        );
      }
    }
    return null;
  }

  private findProtectedReasonInRange(
    sheet: WorksheetSpec,
    minR: number,
    maxR: number,
    minC: number,
    maxC: number,
  ): string | null {
    const rules = sheet.ProtectedRanges;
    if (!Array.isArray(rules) || rules.length === 0) {
      return null;
    }
    const editContext = this.buildCellEditContext();
    if (editContext.BypassProtection) {
      return null;
    }
    for (const rule of rules) {
      const bounds = ParseRangeAddress(rule.Range, 1_048_576, 16_384);
      if (!bounds) continue;
      const overlaps =
        bounds.startRow <= maxR &&
        bounds.endRow >= minR &&
        bounds.startCol <= maxC &&
        bounds.endCol >= minC;
      if (overlaps && !this.isActorAllowedForProtectedRule(rule, editContext)) {
        return (
          rule.Description ||
          `Range '${rule.Range}' is protected (locked by ${rule.LockedByUserID}).`
        );
      }
    }
    return null;
  }

  private countThreadsIntersectingRange(
    sheetId: string,
    minR: number,
    maxR: number,
    minC: number,
    maxC: number,
  ): number {
    let count = 0;
    for (const thread of this.AnchoredThreads) {
      if (thread.Status === 'Resolved') continue;
      const parts = (thread.AnchorKey || '').split(':');
      const threadSheet = parts.length > 1 ? parts[0] : sheetId;
      if (threadSheet !== sheetId) continue;
      const rangePart = parts.length > 1 ? parts.slice(1).join(':') : thread.AnchorKey;
      const bounds = this.parseRangeBounds(rangePart);
      if (!bounds) continue;
      const overlaps = !(
        bounds.maxR < minR ||
        bounds.minR > maxR ||
        bounds.maxC < minC ||
        bounds.minC > maxC
      );
      if (overlaps) count++;
    }
    return count;
  }

  private doesBoundsIntersectLiveOrChart(
    sheet: WorksheetSpec,
    minR: number,
    maxR: number,
    minC: number,
    maxC: number,
  ): boolean {
    for (const table of sheet.LiveTables ?? []) {
      const tb = this.parseRangeBounds(this.computeLiveTableRangeA1(table));
      if (tb && !(tb.maxR < minR || tb.minR > maxR || tb.maxC < minC || tb.minC > maxC)) {
        return true;
      }
    }
    for (const chart of sheet.Charts ?? []) {
      const cb = this.parseRangeBounds(chart.SourceRange);
      if (cb && !(cb.maxR < minR || cb.minR > maxR || cb.maxC < minC || cb.minC > maxC)) {
        return true;
      }
    }
    return false;
  }

  private computeLiveTableRangeA1(table: SpreadsheetLiveTableSpec): string {
    const anchor = ParseCellAddress(table.AnchorCell || 'A1') ?? { row: 1, col: 1 };
    const execResult = this.lastTableResults[table.TableID];
    const rowCount = Math.max(
      1,
      (execResult?.Rows?.length ?? table.LastRowCount ?? table.FrozenSnapshot?.Rows?.length ?? 0) + (table.IncludeHeaders !== false ? 1 : 0),
    );
    const colCount = Math.max(
      1,
      table.LastColumnCount || ((execResult?.Columns?.length ?? table.Fields?.length ?? table.FrozenSnapshot?.Columns?.length ?? 1)
        + (table.CalculatedColumns?.length ?? 0)),
    );
    const startA1 = FormatCellAddress(anchor.row, anchor.col);
    const endA1 = FormatCellAddress(anchor.row + rowCount - 1, anchor.col + colCount - 1);
    return startA1 === endA1 ? startA1 : `${startA1}:${endA1}`;
  }

  private getSelectedRowSpan(fallbackRow: number): { startRow: number; endRow: number } {
    let minR = Number.MAX_SAFE_INTEGER;
    let maxR = 0;
    for (const seg of this.SelectedRanges) {
      const b = this.parseRangeBounds(seg);
      if (b) {
        minR = Math.min(minR, b.minR);
        maxR = Math.max(maxR, b.maxR);
      }
    }
    if (minR <= maxR) return { startRow: minR, endRow: maxR };
    return { startRow: fallbackRow, endRow: fallbackRow };
  }

  private getSelectedColSpan(fallbackCol: number): { startCol: number; endCol: number } {
    let minC = Number.MAX_SAFE_INTEGER;
    let maxC = 0;
    for (const seg of this.SelectedRanges) {
      const b = this.parseRangeBounds(seg);
      if (b) {
        minC = Math.min(minC, b.minC);
        maxC = Math.max(maxC, b.maxC);
      }
    }
    if (minC <= maxC) return { startCol: minC, endCol: maxC };
    return { startCol: fallbackCol, endCol: fallbackCol };
  }

  // ---------------------------------------------------------------------------
  // NW-4: Merge Cells, Data Validation, Conditional Formatting, Named Ranges & Fill Handle
  // ---------------------------------------------------------------------------

  private doesBoundsIntersectMergeRange(
    sheet: WorksheetSpec,
    minR: number,
    maxR: number,
    minC: number,
    maxC: number,
  ): boolean {
    const merges = sheet.MergeRanges;
    if (!Array.isArray(merges) || merges.length === 0) return false;
    for (const rangeStr of merges) {
      const b = this.parseRangeBounds(rangeStr);
      if (b && !(b.maxR < minR || b.minR > maxR || b.maxC < minC || b.minC > maxC)) {
        return true;
      }
    }
    return false;
  }

  public GetMergedCellSpan(
    rowIndex: number,
    colIndex: number,
  ): { colspan: number; rowspan: number; isCovered: boolean } {
    const merges = this.ActiveSheet?.MergeRanges;
    if (!Array.isArray(merges) || merges.length === 0) {
      return { colspan: 1, rowspan: 1, isCovered: false };
    }
    for (const rangeStr of merges) {
      const b = this.parseRangeBounds(rangeStr);
      if (!b) continue;
      if (rowIndex >= b.minR && rowIndex <= b.maxR && colIndex >= b.minC && colIndex <= b.maxC) {
        if (rowIndex === b.minR && colIndex === b.minC) {
          return {
            colspan: b.maxC - b.minC + 1,
            rowspan: b.maxR - b.minR + 1,
            isCovered: false,
          };
        }
        return { colspan: 1, rowspan: 1, isCovered: true };
      }
    }
    return { colspan: 1, rowspan: 1, isCovered: false };
  }

  public MergeSelectedRange(): void {
    if (!this.CanEdit) return;
    const sheet = this.ActiveSheet;
    if (!sheet) return;
    const rangeStr = (this.SelectedRanges[0] ?? this.SelectedRange ?? this.ActiveCellAddress).trim();
    const bounds = this.parseRangeBounds(rangeStr);
    if (!bounds || (bounds.minR === bounds.maxR && bounds.minC === bounds.maxC)) {
      this.StatusBannerMessage = 'Select at least 2 cells to merge.';
      this.cdr.markForCheck();
      return;
    }
    const protectedReason = this.findProtectedReasonInRange(
      sheet,
      bounds.minR,
      bounds.maxR,
      bounds.minC,
      bounds.maxC,
    );
    if (protectedReason) {
      this.notifyError(protectedReason);
      return;
    }

    const canonical = `${FormatCellAddress(bounds.minR, bounds.minC)}:${FormatCellAddress(bounds.maxR, bounds.maxC)}`;
    const existingMerges = sheet.MergeRanges ?? [];
    const filtered = existingMerges.filter((m) => {
      const mb = this.parseRangeBounds(m);
      if (!mb) return true;
      return mb.maxR < bounds.minR || mb.minR > bounds.maxR || mb.maxC < bounds.minC || mb.minC > bounds.maxC;
    });
    sheet.MergeRanges = [...filtered, canonical];
    this.withLocalSessionSync(() => {
      this.CollaborationSession?.UpdateWorksheetStructure(sheet, this.Workbook);
    });
    this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
    this.StatusBannerMessage = `Merged cells ${canonical}.`;
    this.cdr.markForCheck();
  }

  public UnmergeSelectedRange(): void {
    if (!this.CanEdit) return;
    const sheet = this.ActiveSheet;
    if (!sheet || !Array.isArray(sheet.MergeRanges) || sheet.MergeRanges.length === 0) return;
    const rangeStr = (this.SelectedRanges[0] ?? this.SelectedRange ?? this.ActiveCellAddress).trim();
    const bounds = this.parseRangeBounds(rangeStr) ?? {
      minR: this.ActiveRowIndex,
      maxR: this.ActiveRowIndex,
      minC: this.ActiveColumnIndex,
      maxC: this.ActiveColumnIndex,
    };
    const protectedReason = this.findProtectedReasonInRange(
      sheet,
      bounds.minR,
      bounds.maxR,
      bounds.minC,
      bounds.maxC,
    );
    if (protectedReason) {
      this.notifyError(protectedReason);
      return;
    }

    const beforeCount = sheet.MergeRanges.length;
    sheet.MergeRanges = sheet.MergeRanges.filter((m) => {
      const mb = this.parseRangeBounds(m);
      if (!mb) return true;
      return mb.maxR < bounds.minR || mb.minR > bounds.maxR || mb.maxC < bounds.minC || mb.minC > bounds.maxC;
    });
    if (sheet.MergeRanges.length !== beforeCount) {
      this.withLocalSessionSync(() => {
        this.CollaborationSession?.UpdateWorksheetStructure(sheet, this.Workbook);
      });
      this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
      this.StatusBannerMessage = 'Unmerged selected cell range.';
      this.cdr.markForCheck();
    }
  }

  public GetCellListValidationRule(addr: string): SpreadsheetValidationRuleSpec | null {
    const sheet = this.ActiveSheet;
    if (!sheet || !Array.isArray(sheet.ValidationRules) || sheet.ValidationRules.length === 0) {
      return null;
    }
    const pos = ParseCellAddress(addr);
    if (!pos) return null;
    for (const rule of sheet.ValidationRules) {
      if (rule.RuleType !== 'list' || !Array.isArray(rule.AllowedValues) || rule.AllowedValues.length === 0) {
        continue;
      }
      if (this.isCellInsideRangeString(pos.row, pos.col, rule.Range)) {
        return rule;
      }
    }
    return null;
  }

  public OnValidationDropdownChanged(rowIndex: number, colIndex: number, nextValue: string): void {
    if (!this.CanEdit) return;
    const addr = FormatCellAddress(rowIndex, colIndex);
    this.writeCellAndBroadcast(addr, nextValue);
  }

  public OpenValidationDrawer(rangeA1?: string): void {
    this.NewValidationRange = (rangeA1 || this.SelectedRange || this.ActiveCellAddress || 'A1').trim();
    this.NewValidationRuleType = 'list';
    this.NewValidationAllowedCsv = '';
    this.NewValidationMin = 0;
    this.NewValidationMax = 100;
    this.NewValidationErrorMessage = '';
    this.ShowValidationDrawer = true;
    this.cdr.markForCheck();
  }

  public ConfirmAddValidationRule(): void {
    if (!this.CanEdit) return;
    const sheet = this.ActiveSheet;
    if (!sheet) return;
    const range = (this.NewValidationRange || this.SelectedRange || this.ActiveCellAddress || 'A1').trim();
    const bounds = this.parseRangeBounds(range);
    if (!bounds) {
      this.notifyError(`Invalid validation target range "${range}".`);
      return;
    }
    const protReason = this.findProtectedReasonInRange(
      sheet,
      bounds.minR,
      bounds.maxR,
      bounds.minC,
      bounds.maxC,
    );
    if (protReason) {
      this.notifyError(protReason);
      return;
    }

    const rule: SpreadsheetValidationRuleSpec = {
      RuleID: `val-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      Range: range,
      RuleType: this.NewValidationRuleType,
      ErrorMessage: this.NewValidationErrorMessage.trim() || undefined,
    };
    if (this.NewValidationRuleType === 'list') {
      rule.AllowedValues = this.NewValidationAllowedCsv.split(',')
        .map((v) => v.trim())
        .filter((v) => v.length > 0);
      if (rule.AllowedValues.length === 0) {
        this.notifyError('Provide at least one allowed option for list validation.');
        return;
      }
    } else if (this.NewValidationRuleType === 'numberRange') {
      if (typeof this.NewValidationMin === 'number' && Number.isFinite(this.NewValidationMin)) {
        rule.MinValue = this.NewValidationMin;
      }
      if (typeof this.NewValidationMax === 'number' && Number.isFinite(this.NewValidationMax)) {
        rule.MaxValue = this.NewValidationMax;
      }
    }

    if (!sheet.ValidationRules) {
      sheet.ValidationRules = [];
    }
    sheet.ValidationRules = [...sheet.ValidationRules, rule];
    SpreadsheetEngine.Instance.EvaluateWorkbook(this.Workbook);
    this.withLocalSessionSync(() => {
      this.CollaborationSession?.UpdateWorksheetStructure(sheet, this.Workbook);
    });
    this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
    this.ShowValidationDrawer = false;
    this.StatusBannerMessage = `Added ${rule.RuleType} validation on ${range}.`;
    this.cdr.markForCheck();
  }

  public RemoveValidationRule(ruleId: string): void {
    if (!this.CanEdit || !this.ActiveSheet?.ValidationRules) return;
    const rule = this.ActiveSheet.ValidationRules.find((r) => r.RuleID === ruleId);
    if (!rule) return;
    const bounds = this.parseRangeBounds(rule.Range);
    if (bounds) {
      const protReason = this.findProtectedReasonInRange(
        this.ActiveSheet,
        bounds.minR,
        bounds.maxR,
        bounds.minC,
        bounds.maxC,
      );
      if (protReason) {
        this.notifyError(protReason);
        return;
      }
    }
    this.ActiveSheet.ValidationRules = this.ActiveSheet.ValidationRules.filter(
      (r) => r.RuleID !== ruleId,
    );
    SpreadsheetEngine.Instance.EvaluateWorkbook(this.Workbook);
    this.withLocalSessionSync(() => {
      this.CollaborationSession?.UpdateWorksheetStructure(this.ActiveSheet, this.Workbook);
    });
    this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
    this.cdr.markForCheck();
  }

  public OpenConditionalFormatDrawer(rangeA1?: string): void {
    this.NewCondFormatRange = (rangeA1 || this.SelectedRange || this.ActiveCellAddress || 'A1').trim();
    this.NewCondFormatOperator = 'gt';
    this.NewCondFormatTone = 'success';
    this.NewCondFormatValue1 = '0';
    this.NewCondFormatValue2 = 100;
    this.ShowConditionalFormatDrawer = true;
    this.cdr.markForCheck();
  }

  public ConfirmAddConditionalFormatRule(): void {
    if (!this.CanEdit) return;
    const sheet = this.ActiveSheet;
    if (!sheet) return;
    const range = (this.NewCondFormatRange || this.SelectedRange || this.ActiveCellAddress || 'A1').trim();
    const bounds = this.parseRangeBounds(range);
    if (!bounds) {
      this.notifyError(`Invalid conditional format range "${range}".`);
      return;
    }
    const protReason = this.findProtectedReasonInRange(
      sheet,
      bounds.minR,
      bounds.maxR,
      bounds.minC,
      bounds.maxC,
    );
    if (protReason) {
      this.notifyError(protReason);
      return;
    }

    const rawVal1 = this.NewCondFormatValue1.trim();
    const numericVal1 = Number(rawVal1);
    const val1: string | number =
      this.NewCondFormatOperator !== 'contains' && rawVal1 !== '' && Number.isFinite(numericVal1)
        ? numericVal1
        : rawVal1;

    const rule: SpreadsheetConditionalFormatRuleSpec = {
      RuleID: `cf-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      Range: range,
      Operator: this.NewCondFormatOperator,
      Value1: val1,
      Value2:
        this.NewCondFormatOperator === 'between' &&
        typeof this.NewCondFormatValue2 === 'number' &&
        Number.isFinite(this.NewCondFormatValue2)
          ? this.NewCondFormatValue2
          : undefined,
      HighlightTone: this.NewCondFormatTone,
    };

    if (!sheet.ConditionalFormats) {
      sheet.ConditionalFormats = [];
    }
    sheet.ConditionalFormats = [...sheet.ConditionalFormats, rule];
    this.withLocalSessionSync(() => {
      this.CollaborationSession?.UpdateWorksheetStructure(sheet, this.Workbook);
    });
    this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
    this.ShowConditionalFormatDrawer = false;
    this.StatusBannerMessage = `Added conditional formatting rule on ${range}.`;
    this.cdr.markForCheck();
  }

  public RemoveConditionalFormatRule(ruleId: string): void {
    if (!this.CanEdit || !this.ActiveSheet?.ConditionalFormats) return;
    const rule = this.ActiveSheet.ConditionalFormats.find((r) => r.RuleID === ruleId);
    if (!rule) return;
    const bounds = this.parseRangeBounds(rule.Range);
    if (bounds) {
      const protReason = this.findProtectedReasonInRange(
        this.ActiveSheet,
        bounds.minR,
        bounds.maxR,
        bounds.minC,
        bounds.maxC,
      );
      if (protReason) {
        this.notifyError(protReason);
        return;
      }
    }
    this.ActiveSheet.ConditionalFormats = this.ActiveSheet.ConditionalFormats.filter(
      (r) => r.RuleID !== ruleId,
    );
    this.withLocalSessionSync(() => {
      this.CollaborationSession?.UpdateWorksheetStructure(this.ActiveSheet, this.Workbook);
    });
    this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
    this.cdr.markForCheck();
  }

  public get WorkbookNamedRanges(): SpreadsheetNamedRangeSpec[] {
    const names = this.Workbook?.NamedRanges ?? [];
    if (!names.some(name => name.ScopeSheetID)) return names;
    const local = names.filter(name => name.ScopeSheetID && UUIDsEqual(name.ScopeSheetID, this.ActiveSheet.SheetID));
    const shadowed = new Set(local.map(name => name.Name.toLowerCase()));
    return [...local, ...names.filter(name => !name.ScopeSheetID && !shadowed.has(name.Name.toLowerCase()))];
  }

  public OnNamedRangeSelected(name: string): void {
    this.ActiveNamedRangeSelection = name;
    if (!name) return;
    const found = this.WorkbookNamedRanges.find((nr) => nr.Name === name);
    if (!found) return;
    if (found.SheetID && this.Workbook.Worksheets.some((w) => UUIDsEqual(w.SheetID, found.SheetID))) {
      this.Workbook.ActiveSheetID = found.SheetID;
    }
    this.selectRangeString(found.Range);
  }

  public OpenNamedRangeModal(rangeA1?: string): void {
    this.NewNamedRangeName = '';
    this.NewNamedRangeRef = (rangeA1 || this.SelectedRange || this.ActiveCellAddress || 'A1').trim();
    this.ShowNamedRangeModal = true;
    this.cdr.markForCheck();
  }

  public ConfirmSaveNamedRange(): void {
    if (!this.CanEdit) return;
    const rawName = this.NewNamedRangeName.trim().replace(/\s+/g, '_');
    const rawRef = (this.NewNamedRangeRef || this.SelectedRange || this.ActiveCellAddress || 'A1').trim();
    if (!rawName || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(rawName)) {
      this.notifyError('Named range must start with a letter or underscore and contain no spaces.');
      return;
    }
    if (!this.parseRangeBounds(rawRef)) {
      this.notifyError(`Invalid range "${rawRef}" for named range.`);
      return;
    }

    const spec: SpreadsheetNamedRangeSpec = {
      Name: rawName,
      SheetID: this.ActiveSheet.SheetID,
      Range: rawRef.toUpperCase(),
    };
    spec.ScopeSheetID = this.WorkbookNamedRanges.find(nr => nr.Name.toLowerCase() === rawName.toLowerCase())?.ScopeSheetID;
    try {
      SpreadsheetEngine.Instance.SetNamedRange(this.Workbook, spec);
    } catch (error) {
      this.notifyError(error instanceof Error ? error.message : String(error));
      return;
    }
    this.ActiveNamedRangeSelection = rawName;
    this.withLocalSessionSync(() => {
      this.CollaborationSession?.UpdateWorkbookMetadata(this.Workbook);
    });
    this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
    this.ShowNamedRangeModal = false;
    this.StatusBannerMessage = `Saved named range "${rawName}" -> ${spec.Range}.`;
    this.cdr.markForCheck();
  }

  public DeleteNamedRange(name: string): void {
    if (!this.CanEdit || !this.Workbook.NamedRanges) return;
    const selected = this.WorkbookNamedRanges.find(nr => nr.Name.toLowerCase() === name.toLowerCase());
    if (!selected || !SpreadsheetEngine.Instance.RemoveNamedRange(this.Workbook, name, true, selected.ScopeSheetID)) return;
    if (this.ActiveNamedRangeSelection === name) {
      this.ActiveNamedRangeSelection = '';
    }
    this.withLocalSessionSync(() => {
      this.CollaborationSession?.UpdateWorkbookMetadata(this.Workbook);
    });
    this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
    this.cdr.markForCheck();
  }

  public StartFillHandleDrag(event: MouseEvent): void {
    if (!this.CanEdit) return;
    event.preventDefault();
    event.stopPropagation();
    const sheet = this.ActiveSheet;
    if (!sheet) return;
    const primary = this.SelectedRanges[0] ?? this.SelectedRange ?? this.ActiveCellAddress;
    const b = this.parseRangeBounds(primary) ?? {
      minR: this.ActiveRowIndex,
      maxR: this.ActiveRowIndex,
      minC: this.ActiveColumnIndex,
      maxC: this.ActiveColumnIndex,
    };
    this.IsDraggingFillHandle = true;
    this.FillHandleTargetRange = `${FormatCellAddress(b.minR, b.minC)}:${FormatCellAddress(b.maxR, b.maxC)}`;
    this.cdr.markForCheck();
  }

  private updateFillHandleTarget(rowIndex: number, colIndex: number): void {
    const primary = this.SelectedRanges[0] ?? this.SelectedRange ?? this.ActiveCellAddress;
    const src = this.parseRangeBounds(primary) ?? {
      minR: this.ActiveRowIndex,
      maxR: this.ActiveRowIndex,
      minC: this.ActiveColumnIndex,
      maxC: this.ActiveColumnIndex,
    };
    const rowExt = Math.abs(rowIndex - src.maxR);
    const colExt = Math.abs(colIndex - src.maxC);
    if (colExt > rowExt && colIndex > src.maxC) {
      this.FillHandleTargetRange = `${FormatCellAddress(src.minR, src.minC)}:${FormatCellAddress(src.maxR, colIndex)}`;
    } else if (rowIndex > src.maxR) {
      this.FillHandleTargetRange = `${FormatCellAddress(src.minR, src.minC)}:${FormatCellAddress(rowIndex, src.maxC)}`;
    } else if (colIndex >= src.minC && rowIndex >= src.minR) {
      this.FillHandleTargetRange = `${FormatCellAddress(src.minR, src.minC)}:${FormatCellAddress(Math.max(src.maxR, rowIndex), Math.max(src.maxC, colIndex))}`;
    }
    this.cdr.markForCheck();
  }

  private commitFillHandleDrag(): void {
    const targetRange = this.FillHandleTargetRange;
    this.IsDraggingFillHandle = false;
    this.FillHandleTargetRange = null;
    if (!this.CanEdit || !targetRange) {
      this.cdr.markForCheck();
      return;
    }

    const sheet = this.ActiveSheet;
    const primary = this.SelectedRanges[0] ?? this.SelectedRange ?? this.ActiveCellAddress;
    const src = this.parseRangeBounds(primary);
    const dst = this.parseRangeBounds(targetRange);
    if (!sheet || !src || !dst) {
      this.cdr.markForCheck();
      return;
    }

    const isVerticalFill = dst.maxR > src.maxR;
    const isHorizontalFill = !isVerticalFill && dst.maxC > src.maxC;
    if (!isVerticalFill && !isHorizontalFill) {
      this.cdr.markForCheck();
      return;
    }

    const fillMinR = isVerticalFill ? src.maxR + 1 : dst.minR;
    const fillMaxR = dst.maxR;
    const fillMinC = isHorizontalFill ? src.maxC + 1 : dst.minC;
    const fillMaxC = dst.maxC;
    const protReason = this.findProtectedReasonInRange(sheet, fillMinR, fillMaxR, fillMinC, fillMaxC);
    if (protReason) {
      this.notifyError(protReason);
      this.cdr.markForCheck();
      return;
    }

    const editCtx = this.buildCellEditContext();
    const updatedCells: SpreadsheetCellSpec[] = [];
    const srcRows = Math.max(1, src.maxR - src.minR + 1);
    const srcCols = Math.max(1, src.maxC - src.minC + 1);

    try {
      if (isVerticalFill) {
        for (let c = src.minC; c <= src.maxC; c++) {
          const firstCell = sheet.Cells[FormatCellAddress(src.minR, c)];
          const secondCell = srcRows >= 2 ? sheet.Cells[FormatCellAddress(src.minR + 1, c)] : undefined;
          const firstNum = typeof firstCell?.RawValue === 'number' ? firstCell.RawValue : null;
          const secondNum = typeof secondCell?.RawValue === 'number' ? secondCell.RawValue : null;
          const numericStep =
            srcRows >= 2 && firstNum !== null && secondNum !== null
              ? secondNum - firstNum
              : firstNum !== null && srcRows === 1
                ? 0
                : null;

          for (let r = src.maxR + 1; r <= dst.maxR; r++) {
            const offset = r - src.minR;
            const srcRow = src.minR + (offset % srcRows);
            const srcCell = sheet.Cells[FormatCellAddress(srcRow, c)];
            const targetAddr = FormatCellAddress(r, c);
            if (srcCell?.Formula) {
              const shifted = SpreadsheetEngine.Instance.ShiftFormulaReferences(
                srcCell.Formula,
                r - srcRow,
                0,
              );
              const updated = SpreadsheetEngine.Instance.SetCell(
                this.Workbook,
                sheet.SheetID,
                targetAddr,
                { Value: null, Formula: shifted, Style: srcCell.Style },
                false,
                editCtx,
              );
              if (updated) updatedCells.push(updated);
            } else if (numericStep !== null && firstNum !== null) {
              const nextNum = firstNum + numericStep * offset;
              const updated = SpreadsheetEngine.Instance.SetCell(
                this.Workbook,
                sheet.SheetID,
                targetAddr,
                { Value: nextNum, Formula: null, Style: srcCell?.Style },
                false,
                editCtx,
              );
              if (updated) updatedCells.push(updated);
            } else if (srcCell) {
              const updated = SpreadsheetEngine.Instance.SetCell(
                this.Workbook,
                sheet.SheetID,
                targetAddr,
                { Value: srcCell.RawValue ?? null, Formula: null, Style: srcCell.Style },
                false,
                editCtx,
              );
              if (updated) updatedCells.push(updated);
            }
          }
        }
      } else {
        for (let r = src.minR; r <= src.maxR; r++) {
          const firstCell = sheet.Cells[FormatCellAddress(r, src.minC)];
          const secondCell = srcCols >= 2 ? sheet.Cells[FormatCellAddress(r, src.minC + 1)] : undefined;
          const firstNum = typeof firstCell?.RawValue === 'number' ? firstCell.RawValue : null;
          const secondNum = typeof secondCell?.RawValue === 'number' ? secondCell.RawValue : null;
          const numericStep =
            srcCols >= 2 && firstNum !== null && secondNum !== null
              ? secondNum - firstNum
              : firstNum !== null && srcCols === 1
                ? 0
                : null;

          for (let c = src.maxC + 1; c <= dst.maxC; c++) {
            const offset = c - src.minC;
            const srcCol = src.minC + (offset % srcCols);
            const srcCell = sheet.Cells[FormatCellAddress(r, srcCol)];
            const targetAddr = FormatCellAddress(r, c);
            if (srcCell?.Formula) {
              const shifted = SpreadsheetEngine.Instance.ShiftFormulaReferences(
                srcCell.Formula,
                0,
                c - srcCol,
              );
              const updated = SpreadsheetEngine.Instance.SetCell(
                this.Workbook,
                sheet.SheetID,
                targetAddr,
                { Value: null, Formula: shifted, Style: srcCell.Style },
                false,
                editCtx,
              );
              if (updated) updatedCells.push(updated);
            } else if (numericStep !== null && firstNum !== null) {
              const nextNum = firstNum + numericStep * offset;
              const updated = SpreadsheetEngine.Instance.SetCell(
                this.Workbook,
                sheet.SheetID,
                targetAddr,
                { Value: nextNum, Formula: null, Style: srcCell?.Style },
                false,
                editCtx,
              );
              if (updated) updatedCells.push(updated);
            } else if (srcCell) {
              const updated = SpreadsheetEngine.Instance.SetCell(
                this.Workbook,
                sheet.SheetID,
                targetAddr,
                { Value: srcCell.RawValue ?? null, Formula: null, Style: srcCell.Style },
                false,
                editCtx,
              );
              if (updated) updatedCells.push(updated);
            }
          }
        }
      }
      SpreadsheetEngine.Instance.EvaluateWorkbook(this.Workbook);
    } catch (err) {
      this.notifyError(err instanceof Error ? err.message : 'Fill blocked by protected cell range.');
      this.cdr.markForCheck();
      return;
    }

    if (updatedCells.length > 0) {
      this.withLocalSessionSync(() => {
        this.CollaborationSession?.BatchUpdateSpreadsheetCells(
          sheet.SheetID,
          updatedCells,
          [],
          this.Workbook,
        );
      });
      const canonical = `${FormatCellAddress(dst.minR, dst.minC)}:${FormatCellAddress(dst.maxR, dst.maxC)}`;
      this.SelectedRanges = [canonical];
      this.SelectedRange = canonical;
      this.SourceJsonText = SpreadsheetEngine.Instance.SerializeWorkbook(this.Workbook);
      this.syncFormulaBarFromActiveCell();
    }
    this.cdr.markForCheck();
  }
}

export interface SpreadsheetFormulaSuggestion {
  Name: string;
  Signature: string;
  Summary: string;
}

export interface SparklineSvgViewModel {
  Type: 'line' | 'bar' | 'winloss';
  Width: number;
  Height: number;
  Count: number;
  PolylinePoints: string;
  Bars: Array<{ X: number; Y: number; W: number; H: number; Positive: boolean }>;
}

export const SPREADSHEET_FORMULA_CATALOG: readonly SpreadsheetFormulaSuggestion[] = [
  { Name: 'SUM', Signature: 'SUM(range)', Summary: 'Add all numeric values in a range' },
  { Name: 'AVERAGE', Signature: 'AVERAGE(range)', Summary: 'Compute arithmetic mean across numbers' },
  { Name: 'COUNT', Signature: 'COUNT(range)', Summary: 'Count numeric cells in a range' },
  { Name: 'IF', Signature: 'IF(condition, when_true, when_false)', Summary: 'Conditional value branch' },
  { Name: 'XLOOKUP', Signature: 'XLOOKUP(lookup, lookup_range, return_range)', Summary: 'Exact or fallback key lookup across ranges' },
  { Name: 'SUMIFS', Signature: 'SUMIFS(sum_range, criteria_range, criteria)', Summary: 'Sum values matching one or more conditions' },
  { Name: 'FILTER', Signature: 'FILTER(range, condition)', Summary: 'Dynamic array filter returning matching rows' },
  { Name: 'UNIQUE', Signature: 'UNIQUE(range)', Summary: 'Return distinct values from a range' },
  { Name: 'SORT', Signature: 'SORT(range, sort_index, ascending)', Summary: 'Sort a range dynamically' },
  { Name: 'SPARKLINE', Signature: 'SPARKLINE(range, ["line"|"bar"|"winloss"])', Summary: 'Render an inline SVG trend chart inside the cell' },
  { Name: 'MJ.QUERY', Signature: 'MJ.QUERY("Query Name", param)', Summary: 'Run a governed MemberJunction Saved Query' },
  { Name: 'MJ.VIEW', Signature: 'MJ.VIEW("Entity Name", filter, fields)', Summary: 'Fetch viewer-scoped Entity View records' },
  { Name: 'MJ.IMPORTRANGE', Signature: 'MJ.IMPORTRANGE(artifactId, "Sheet!A1:D10")', Summary: 'Live cross-workbook range import' },
  { Name: 'MJ.AI', Signature: 'MJ.AI(prompt, range_context)', Summary: 'Opt-in AI evaluation over cell context' },
];

function isAsciiLetter(ch: string): boolean {
  return (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z');
}

function isFormulaIdentifierChar(ch: string): boolean {
  return isAsciiLetter(ch) || (ch >= '0' && ch <= '9') || ch === '_' || ch === '.';
}

/** Finds the start index of a trailing formula identifier token using a linear scan. */
function findTrailingFormulaIdentifierStart(input: string): number {
  let runStart = input.length;
  while (runStart > 0 && isFormulaIdentifierChar(input[runStart - 1])) {
    runStart--;
  }
  while (runStart < input.length && !isAsciiLetter(input[runStart])) {
    runStart++;
  }
  return runStart < input.length ? runStart : -1;
}
