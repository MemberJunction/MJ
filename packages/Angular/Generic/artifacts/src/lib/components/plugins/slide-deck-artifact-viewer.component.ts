import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  EventEmitter,
  Input,
  NgZone,
  Output,
  OnInit,
  OnDestroy,
  Renderer2,
  ChangeDetectorRef,
  HostListener,
  Type,
  ViewChild,
  inject,
} from '@angular/core';
import { Subscription } from 'rxjs';
import { Canonicalize, EscapeSQLString, IsValidUUID, NormalizeUUID, RegisterClass, SafeJSONParse, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import { CompositeKey, LogError, RunView, UserInfo, type DataSnapshot, type IMetadataProvider } from '@memberjunction/core';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { CreateJsonSnapshot } from '../../snapshot-helpers';
import {
  MJArtifactEntity,
  MJArtifactVersionEntity,
  MJBrandKitEntity,
  MJConversationEntity,
  MJConversationDetailEntity,
  ArtifactMetadataEngine,
  BrandKitEngine,
  BuildArtifactVersionConfigurationWithPreview,
  UserInfoEngine,
  DocumentLiveBlockEngine,
  ArtifactPermissionEngine,
  FilterReadableAnchoredConversations,
  HasValidPngDataUri,
  SlideDeckEngine,
  SpreadsheetEngine,
  SLIDE_LAYOUT_CATALOG,
  SLIDE_DECK_THEME_PRESETS,
  type ArtifactTypeThumbnailPolicy,
  type WorksheetSpec,
  type SlideDeckSpec,
  type SlideSpec,
  type SlideRegionSpec,
  type SlideLayoutKind,
  type SlideRegionKind,
  type SlideDeckThemeSpec,
  type SlideLayoutMetadata,
  type SlideTransitionKind,
  type SlideBackgroundStyle,
  type SlideCardElevation,
  type DocumentBlockSpec,
  type DocumentBlockColumn,
  type DocumentBlockExecutionResult,
  type FrozenBlockSnapshot,
} from '@memberjunction/core-entities';
import {
  NormalizeBuiltInViewTypeName,
  type BuiltInViewTypeName,
  type EmbedContractSpec,
  type EmbedDisplayMode,
} from '@memberjunction/viewing-core';
import type { EmbedOpenInTabEvent } from '../artifact-embed-frame/artifact-embed-frame.component';
import type { UniversalEmbedSelectionEvent } from '../universal-embed-picker/universal-embed-picker.component';
import {
  ArtifactNavigationAnchor,
  ArtifactViewerViewMode,
  BaseArtifactViewerPluginComponent,
  IArtifactVersionDiffViewer,
  type ArtifactExportOption,
  type NavigationRequest,
  type PreVerifiedFrozenSnapshotEntry,
} from '../base-artifact-viewer.component';
import { ResolvePreVerifiedFrozenSnapshotState } from '../../utils/frozen-snapshot-verification.util';
import {
  BuildCanonicalSlideSuggestionRecord,
  NormalizeSlideSuggestion,
  ParseSuggestionsFromConfiguration,
  ReadArtifactVersionConfigurationSafe,
  UpsertArtifactSuggestionInVersionConfiguration,
} from '../../utils/artifact-suggestion-normalizer.util';
import {
  MJ_EMBEDDED_ARTIFACT_ANCESTORS,
  MJ_MAX_EMBED_DEPTH,
} from '../artifact-type-plugin-viewer.component';
import { CaptureThumbnailForDriverIfAllowed } from '../../utils/artifact-dom-capture';
import { SlidesVersionDiffComponent } from '../version-diff/slides-version-diff.component';
import { ARTIFACT_AI_ASSISTANT_ENABLED, RequestArtifactAiAssistant } from '../../services/artifact-ai-assistant-bridge';
import {
  CommentComposerComponent,
  ExtractCommentMentionsByType,
  type CommentComposerSubmitEvent,
  type CommentMentionItem,
} from '@memberjunction/ng-base-forms';
import {
  ApplyThreadResolvedState,
  ParseAnchorMetadataRecord,
  ReadThreadResolvedState,
} from '../../utils/artifact-comment-sync.util';
import {
  DocumentCollaborationService,
  DocumentCollaborationSession,
  ExtractAnchoredCommentMentions,
  MERGE_CONFLICT_WARNING_MESSAGE,
  SubscribeCommentAgentCompletion,
  type CollaboratorPresence,
  type CollaborationConnectionStatus,
  type CollaborationMergeConflictEvent,
  type CommentAgentMode,
  type DocumentAnchoredThread,
  type DocumentDiffResult,
  type DocumentWordDiffResult,
  type VerifiedArtifactPermissions,
} from '../../services/document-collaboration.service';
import {
  SlideDeckExportService,
  type StandaloneHtmlExportPackage,
} from '../../services/slide-deck-export.service';
import type { SlideDeckPptxPackage } from '@memberjunction/export-engine';
import { DomSanitizer, type SafeHtml } from '@angular/platform-browser';
import {
  BuildFrozenSnapshotCacheKey, CompareDiagramFrozenScenes, ExpandSlidesForOverflowSafeOutput, GetSlideRegionBlocks, IndexSlideBlockOccurrences, IsMediaArtifactTypeName, IsProtectedDiagramArtifactBlock, IsValidEmbedChrome, MapSlideRegionBlocks, NormalizeMediaPlayback, NormalizeProtectedDiagramLeafType, PrepareSlideDeckForExport,
  type EmbedChrome, type MediaPlayback, type PreparedMediaPlayback,
  SlideBlockOccurrenceKey, ResolveSlideAxisLabels, ComputeImageFrames, type SlideSceneOptions,
  BuildSlideRenderPlan, BuildSlideChartModel, ComputeMetricFrames, PlanSlideRepairs,
  RenderSlideChartHtml, RenderSlideDecoration, RenderSlideMarkdownHtml, SlideCssTokens,
  GetSlideMarkdownTableSources, GetSlideMarkdownBreaks, RestoreSlideMarkdownDefinitions, ValidateProjectedFrozenDiagramScene, ValidateSlideDeckJsonInput, type SlideRect, type SlideRenderPlan, type SlideRepairPlan,
} from '@memberjunction/artifacts-core';
import { EnsureMediaPlaybackControls, PauseAndDetachMediaElements, FitSlideSceneGroups, ObserveStage, ToLogicalCoordinates, type SlideFitResult } from '@memberjunction/artifacts-core/dom';
import { EnsureSlideSceneStyles } from '../slides/slide-miniature.component';
import { PrepareSlideMedia, type SlideMediaCandidate } from '../slides/presentation-media';
import { AudienceStage } from '../slides/audience-stage';
import type { ContextMenuItem } from '../context-menu/context-menu.types';
import type { ArtifactCommandPaletteItem } from './artifact-command-palette.component';
import {
  ComputeElementContextMenuAnchor,
  IsKeyboardContextMenuShortcut,
  IsNativeContextMenuTarget,
  ShouldBypassCustomContextMenu,
  TouchContextMenuMonitor,
} from '../context-menu/context-menu-position.util';
import {
  BuildSlidesContextMenu,
  ComputeSlidesMenuAriaLabel,
  SerializeSlideToMarkdown,
  type SlidesContextMenuCommand,
  type SlidesContextMenuSnapshot,
  type SlidesContextMenuZone,
} from './context-menus/slides-context-menu.helper';

type EditableTableSource = ReturnType<typeof GetSlideMarkdownTableSources>[number] & { Rendered: HTMLTableElement };

interface SlideInlineEdit {
  SlideID: string;
  Field: 'Title' | 'Subtitle' | 'MarkdownContent' | 'BigNumberValue' | 'BigNumberLabel' | 'BigNumberDelta' | 'QuoteAttribution';
  RegionID?: string;
  Editor: HTMLElement;
}

/** Workspace mode for the MJ Slides (`Presentation`) artifact editor. */
export type SlideWorkspaceMode = 'edit' | 'present' | 'presenter' | 'source' | 'diff';

/**
 * Shared Yjs suggestion record (`doc.getMap('suggestions')`) targeting a slide title, subtitle, or region (`NW-3`).
 */
export interface SlideDeckSuggestion {
  SuggestionID: string;
  SlideID: string;
  SlideNumber?: number;
  RegionID?: string;
  Field: 'region-markdown' | 'slide-title' | 'slide-subtitle';
  AuthorID: string;
  AuthorName: string;
  OriginalText: string;
  SuggestedText: string;
  Rationale?: string;
  Status: 'Pending' | 'Accepted' | 'Rejected';
  CreatedAt: string;
}

/**
 * Computed delta between a Frozen block snapshot and its live query/workbook state (`NW-1`).
 */
export interface SlideRegionDriftSummary {
  RegionID: string;
  BlockID: string;
  BlockTitle: string;
  FrozenAt: string;
  FrozenByUserName: string;
  SignatureVerified: boolean;
  FrozenRowCount: number;
  LiveRowCount: number | null;
  HasDrift: boolean;
  ChangedRowCount: number;
  AddedRowCount: number;
  RemovedRowCount: number;
  ErrorMessage?: string;
}

/**
 * @deprecated Use BuildSlideChartModel from @memberjunction/artifacts-core for signed, nullable series.
 */
export interface SlideStageChartModel {
  ChartType: 'bar' | 'line' | 'pie' | 'area';
  Categories: string[];
  Series: Array<{ Name: string; Values: number[]; Color: string }>;
  MaxValue: number;
  PieSlices?: Array<{ Label: string; Value: number; Percentage: number; PathData: string; Color: string }>;
}

/**
 * Right-hand inspector drawer tab in MJ Slides.
 */
export type SlideRightDrawerTab = 'none' | 'theme' | 'comments' | 'embed';

/**
 * Collaborative Presentation (`SlideDeckArtifactViewerPlugin`) editor and viewer component (`§ 5`).
 *
 * Implements:
 * - A scaled 16:9 or 4:3 stage for all 16 slide layouts, with shared master artwork,
 *   measured fitting, virtualized miniatures and separate speaker notes.
 * - Per-slide Yjs CRDT real-time co-editing (`slidesById` `Y.Map` + `slideOrder` `Y.Array` + `deckMeta` `Y.Map`)
 *   so concurrent edits to different slides and deck reordering merge with zero data loss (`Accept #1`).
 * - Live MJ Blocks (`EntityView`, `SavedQuery`, `DashboardPart`, `InteractiveComponent`) with viewer-scoped
 *   RLS + FLS execution, `IsServerSet` parameter stripping, and `O5` freeze confirmation modal.
 * - Inline MS OLE `Artifact` / `Whiteboard` slide regions mounting `<mj-artifact-type-plugin-viewer>` ->
 *   `<mj-realtime-whiteboard-host>` inline on the slide canvas (`§ 3.4.1`, `§ 5.1`).
 * - Presentation Mode & Presenter View (`O6`): automatically freezes live blocks when Presentation Mode
 *   begins so numbers stay stable while presenting, with a one-click `Refresh Live Data` button.
 * - Theme presets & Organization Brand Color Seeds (`Accept #4`) deriving contrast-safe palettes.
 * - Anchored `SlideRegion` comments (`AnchorType = 'SlideRegion'`, `AnchorKey = '<SlideID>:<RegionID>'`)
 *   with `@SlidesAgent` single-slide region updates (`Accept #3`).
 * - OpenXML `.pptx` export (freezing live blocks per `Accept #2` and emitting editable `<p:sp>` text runs
 *   and `<a:tbl>` tables per `Accept #5`) and 16:9 `.pdf` export (`§ 5.3`).
 */
export const SLIDES_TOOLBAR_PINS_SETTING_KEY = 'MJ.Slides.Toolbar.PinnedActions';

export type SlidesToolbarItemKey =
  | 'present'
  | 'presenter'
  | 'source-mode'
  | 'diff-mode'
  | 'add-slide'
  | 'duplicate-slide'
  | 'delete-slide'
  | 'polish-slide'
  | 'theme'
  | 'md-to-deck'
  | 'export-pptx'
  | 'export-html'
  | 'export-pdf'
  | 'export-handout'
  | 'ask-ai'
  | 'lock-slide';

export const DEFAULT_PINNED_SLIDES_TOOLBAR_ACTIONS: readonly SlidesToolbarItemKey[] = [
  'present',
  'add-slide',
];

export interface ResolvedSlidesToolbarItem {
  Key: SlidesToolbarItemKey;
  Label: string;
  ShortLabel?: string;
  Description: string;
  Icon: string;
  Category: 'Slide Actions' | 'Design & AI' | 'View & Export';
  Placement: 'left' | 'right';
  TestId: string;
  Active: boolean;
  Disabled?: boolean;
  Visible: boolean;
}

@Component({
  selector: 'mj-slide-deck-artifact-viewer',
  standalone: false,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      class="mj-slides-shell"
      [class.mj-slides-fullscreen]="WorkspaceMode === 'present' || WorkspaceMode === 'presenter'"
      [class.mj-present]="WorkspaceMode === 'present'"
      [class.mj-slides-stage-blackout]="IsPresentationActive && PresentationOverlayMode === 'blackout'"
      [class.mj-slides-stage-whiteout]="IsPresentationActive && PresentationOverlayMode === 'whiteout'"
      (mousemove)="OnPresentShellPointerMove($event)"
      data-testid="mj-slides-shell"
    >
      @if (!CanDisplay) {
        <div role="alert" class="mj-slides-presentation-banner" data-testid="slides-permission-verify-error-banner">
          {{ AccessRevoked ? 'Access revoked' : PermissionVerifyError ? "Couldn't verify permissions" : 'Checking access…' }}
          @if (PermissionVerifyError || AccessRevoked) {
            <button type="button" class="mj-slides-tool-btn" data-testid="slides-permission-retry-btn"
              (click)="RetryVerifyPermissions()">Retry</button>
          }
        </div>
      } @else {
      @if (WorkspaceMode !== 'present') {
      <!-- Top Presentation Toolbar -->
      <div class="mj-slides-toolbar" data-testid="slides-toolbar">
        <div class="mj-slides-toolbar-group">
          <button
            type="button"
            class="mj-slides-tool-btn"
            [class.active]="ShowFilmstrip"
            (click)="ToggleFilmstrip()"
            title="Toggle Slide Sorter Filmstrip"
            data-testid="toggle-filmstrip-btn"
          >
            <i class="fa-solid fa-film"></i>
            <span>Slides ({{ Deck.Slides.length }})</span>
          </button>

          <div class="mj-slides-mode-pills" role="tablist" aria-label="Presentation workspace mode">
            <button
              type="button"
              class="mj-slides-mode-pill"
              [class.active]="WorkspaceMode === 'edit'"
              (click)="SetWorkspaceMode('edit')"
              data-testid="slides-mode-edit"
            >
              <i class="fa-solid fa-pen-ruler"></i> Edit
            </button>
          </div>

          @if (
            (WorkspaceMode === 'presenter' && !IsToolbarItemShownOnBar('presenter')) ||
            (WorkspaceMode === 'source' && !IsToolbarItemShownOnBar('source-mode')) ||
            (WorkspaceMode === 'diff' && !IsToolbarItemShownOnBar('diff-mode'))
          ) {
            <button
              type="button"
              class="mj-slides-active-mode-chip"
              title="Click to return to Edit mode"
              data-testid="slides-active-mode-chip"
              (click)="SetWorkspaceMode('edit')"
            >
              <i
                class="fa-solid"
                [class.fa-chalkboard-user]="WorkspaceMode === 'presenter'"
                [class.fa-code]="WorkspaceMode === 'source'"
                [class.fa-code-compare]="WorkspaceMode === 'diff'"
              ></i>
              <span>{{
                WorkspaceMode === 'presenter'
                    ? 'Presenter'
                    : WorkspaceMode === 'source'
                      ? 'Source'
                      : 'Diff'
              }}</span>
              <i class="fa-solid fa-xmark"></i>
            </button>
          }

          @if (IsEditable) {
            <div class="mj-slides-undo-group" role="group" aria-label="Undo and Redo">
              <button
                type="button"
                class="mj-slides-tool-btn mj-slides-tool-btn--icon"
                [disabled]="!CanUndo"
                (click)="UndoDeck()"
                title="Undo (Cmd/Ctrl+Z)"
                data-testid="slides-undo-btn"
              >
                <i class="fa-solid fa-rotate-left"></i>
              </button>
              <button
                type="button"
                class="mj-slides-tool-btn mj-slides-tool-btn--icon"
                [disabled]="!CanRedo"
                (click)="RedoDeck()"
                title="Redo (Cmd/Ctrl+Shift+Z)"
                data-testid="slides-redo-btn"
              >
                <i class="fa-solid fa-rotate-right"></i>
              </button>
            </div>
          }
        </div>

        <!-- Pinned Authoring Controls (UserInfoEngine-persisted) -->
        @if (WorkspaceMode === 'edit' && IsEditable) {
          <div class="mj-slides-toolbar-group" data-testid="slides-pinned-left-group">
            @for (item of PinnedLeftToolbarItems; track item.Key) {
              <button
                type="button"
                class="mj-slides-tool-btn"
                [class.primary]="item.Key === 'add-slide'"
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

        <!-- Right-side Calm Status, Presence, AI, ⌘K, Comments & Overflow -->
        <div class="mj-slides-toolbar-group mj-slides-toolbar-right">
          @if (IsEditable) {
            <button
              type="button"
              class="mj-slides-tool-btn"
              [class.primary]="HasUnsavedChanges"
              [class.mj-slides-save-quiet]="!HasUnsavedChanges"
              (click)="OnSaveVersionCheckpoint()"
              [disabled]="IsSavingVersion || !HasUnsavedChanges"
              [title]="IsSavingVersion ? 'Saving checkpoint...' : (HasUnsavedChanges ? 'Save changes as a new version' : 'All changes synced — no unsaved changes')"
              data-testid="save-slide-version-btn"
            >
              @if (IsSavingVersion) {
                <i class="fa-solid fa-spinner fa-spin"></i>
              } @else if (HasUnsavedChanges) {
                <i class="fa-solid fa-cloud-arrow-up"></i>
              } @else {
                <span class="mj-slides-saved-dot" aria-hidden="true"></span>
              }
              <span>{{ IsSavingVersion ? 'Saving…' : (!HasUnsavedChanges && LastSavedVersionNumber ? 'Saved v' + LastSavedVersionNumber : (HasUnsavedChanges ? 'Save v' + (LastSavedVersionNumber || CurrentVersionNumber) : 'Saved')) }}</span>
            </button>
          }

          <div
            class="mj-slides-collab-pill mj-slides-collab-pill--compact"
            [attr.data-status]="ConnectionStatus"
            [title]="GetCollaborationStatusLabel()"
            data-testid="slides-collab-status"
          >
            <span class="mj-slides-status-dot"></span>
            @if (IsWaitingForInitialCollabSync) {
              <span class="mj-slides-syncing-pill" data-testid="slides-initial-sync-badge">
                <i class="fa-solid fa-spinner fa-spin"></i>
              </span>
            }
            @if (ConnectionStatus === 'error') {
              <button
                type="button"
                class="mj-slides-collab-retry-btn"
                aria-label="Retry live collaboration sync"
                data-testid="slides-collab-retry-btn"
                (click)="RetryLiveCollaboration()"
              >
                Retry
              </button>
            }
          </div>

          @if (HumanCollaborators.length > 0) {
            <div class="mj-slides-collaborators" data-testid="slides-collaborator-list">
              @for (peer of HumanCollaborators; track peer.ClientID) {
                <span
                  class="mj-slides-peer-avatar"
                  [title]="peer.Name + (peer.ActiveBlockID ? ' · ' + peer.ActiveBlockID : '')"
                >
                  {{ GetInitials(peer.Name) }}
                </span>
              }
            </div>
          }
          <mj-artifact-agent-presence-bar
            [Collaborators]="Collaborators"
            ActiveDomain="slides"
            (JumpToAgentLocation)="JumpToAgentSlideLocation($event)"
          ></mj-artifact-agent-presence-bar>

          @for (item of PinnedRightToolbarItems; track item.Key) {
            <button
              type="button"
              class="mj-slides-tool-btn"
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

          @if (IsEditable && WorkspaceMode === 'edit' && IsAiAssistantEnabled) {
            <button
              type="button"
              class="mj-slides-tool-btn mj-slides-ai-pill"
              (click)="OpenAskAiForPresentation()"
              title="Ask AI about this presentation (/ai)"
              data-testid="slides-ask-ai-quick-btn"
            >
              <i class="fa-solid fa-wand-magic-sparkles"></i>
              <span>AI</span>
            </button>
          }

          <button
            type="button"
            class="mj-slides-tool-btn mj-slides-redlines-toggle"
            [class.active]="ShowInlineRedlines"
            (click)="ToggleInlineRedlines()"
            [attr.aria-pressed]="ShowInlineRedlines"
            [title]="ShowInlineRedlines ? 'Showing inline suggested edits (switch to Clean Preview)' : 'Showing clean preview (switch to Suggesting View)'"
            data-testid="slides-redlines-toggle"
          >
            <span class="mj-slides-redlines-dot" aria-hidden="true"></span>
            <span>{{ ShowInlineRedlines ? 'Suggesting View' : 'Clean Preview' }}</span>
          </button>

          <button
            type="button"
            class="mj-slides-tool-btn"
            [class.active]="RightDrawerTab === 'comments'"
            (click)="ToggleRightDrawer('comments')"
            [title]="'Comments (' + OpenThreadCount + ')'"
            data-testid="toggle-slide-comments-btn"
          >
            <i class="fa-regular fa-comments"></i>
            @if (OpenThreadCount > 0) {
              <span class="mj-slides-count-badge">{{ OpenThreadCount }}</span>
            }
          </button>

          <button
            type="button"
            class="mj-slides-tool-btn mj-slides-cmdk-btn"
            (click)="OpenCommandPalette()"
            title="Search all slide actions, layouts, themes & exports (Cmd/Ctrl+K)"
            data-testid="slides-cmdk-btn"
          >
            <span class="mj-slides-kbd-tag">⌘K</span>
          </button>

          <div class="mj-slides-more-anchor" #moreToolsAnchor>
            <button
              type="button"
              class="mj-slides-tool-btn"
              [class.active]="ShowMoreToolsMenu"
              aria-haspopup="menu"
              [attr.aria-expanded]="ShowMoreToolsMenu"
              title="Tools & View — pin favorite actions to your toolbar"
              data-testid="slides-more-tools-btn"
              (click)="ToggleMoreToolsMenu()"
            >
              <i class="fa-solid fa-ellipsis"></i>
            </button>
          </div>
        </div>
      </div>

      <!-- Rendered outside .mj-slides-toolbar so toolbar horizontal scrolling (overflow-x: auto) never clips the menu -->
      @if (ShowMoreToolsMenu) {
        <div
          class="mj-slides-more-menu"
          #moreToolsPanel
          role="menu"
          [style.top.px]="MoreMenuTopPx"
          [style.right.px]="MoreMenuRightPx"
          data-testid="slides-more-tools-menu"
        >
          <div class="mj-slides-more-menu-header">
            <div>
              <span class="mj-slides-more-menu-title">Tools &amp; View</span>
              <span class="mj-slides-more-menu-hint">
                Pin up to {{ MaxPinnedToolbarActions }} actions ({{ PinnedToolbarActions.length }}/{{ MaxPinnedToolbarActions }})
              </span>
            </div>
            @if (HasCustomToolbarPreferences) {
              <button
                type="button"
                class="mj-slides-more-reset-btn"
                data-testid="slides-reset-toolbar-btn"
                (click)="ResetToolbarPreferences()"
              >
                Reset
              </button>
            }
          </div>

          @for (section of OverflowToolbarSections; track section.Category) {
            <div class="mj-slides-more-section">
              <div class="mj-slides-more-section-label">{{ section.Category }}</div>
              @for (item of section.Items; track item.Key) {
                <div class="mj-slides-more-row">
                  <button
                    type="button"
                    class="mj-slides-more-action"
                    [class.active]="item.Active"
                    [disabled]="item.Disabled"
                    role="menuitem"
                    [attr.data-testid]="'slides-overflow-' + item.Key"
                    (click)="ExecuteToolbarItem(item, true)"
                  >
                    <i class="fa-solid" [ngClass]="item.Icon"></i>
                    <div class="mj-slides-more-action-text">
                      <span class="mj-slides-more-action-label">{{ item.Label }}</span>
                      <span class="mj-slides-more-action-desc">{{ item.Description }}</span>
                    </div>
                  </button>
                  <button
                    type="button"
                    class="mj-slides-pin-btn"
                    [class.pinned]="IsToolbarItemPinned(item.Key)"
                    [disabled]="!IsToolbarItemPinned(item.Key) && PinnedToolbarActions.length >= MaxPinnedToolbarActions"
                    [title]="IsToolbarItemPinned(item.Key) ? 'Unpin from toolbar' : 'Pin to toolbar'"
                    [attr.data-testid]="'slides-pin-btn-' + item.Key"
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
          class="mj-slides-presentation-banner mj-slides-presentation-banner--readonly"
          role="status"
          data-testid="slides-live-sync-unavailable-banner"
        >
          <div class="mj-slides-presentation-banner-info">
            <i class="fa-solid fa-plug-circle-xmark"></i>
            <span>Live collaborative sync is unavailable on this server — viewing in read-only mode.</span>
          </div>
        </div>
      }

      @if (StatusBannerMessage) {
        <div class="mj-slides-presentation-banner" data-testid="slides-status-banner">
          <div class="mj-slides-presentation-banner-info">
            <i class="fa-solid fa-circle-info"></i>
            <span>{{ StatusBannerMessage }}</span>
          </div>
          <button type="button" class="mj-slides-tool-btn" (click)="StatusBannerMessage = ''">
            Dismiss
          </button>
        </div>
      }

      @if (HasPendingResetConflict) {
        <div
          class="mj-slides-presentation-banner mj-slides-presentation-banner--warning"
          role="alert"
          data-testid="slides-room-reset-conflict-banner"
        >
          <div class="mj-slides-presentation-banner-info">
            <i class="fa-solid fa-code-merge"></i>
            <span>The collaborative presentation room was reset on the server. Apply your recovered local draft or keep the server copy.</span>
          </div>
          <div class="mj-slides-presentation-banner-actions">
            <button
              type="button"
              class="mj-slides-tool-btn primary"
              data-testid="slides-apply-reset-draft-btn"
              (click)="ApplyPendingResetConflictDraft()"
            >
              Restore Local Draft
            </button>
            <button
              type="button"
              class="mj-slides-tool-btn"
              data-testid="slides-dismiss-reset-draft-btn"
              (click)="DismissPendingResetConflictDraft()"
            >
              Keep Server Version
            </button>
          </div>
        </div>
      }

      <!-- NW-1: Live-vs-Frozen Governance Drift Banner -->
      @if (WorkspaceMode === 'edit' && ActiveSlideDriftSummaries.length > 0) {
        <div
          class="mj-slides-presentation-banner mj-slides-drift-banner"
          [class.has-drift]="ActiveSlideHasAnyDrift"
          data-testid="slides-nw1-drift-banner"
        >
          <div class="mj-slides-presentation-banner-info">
            <i class="fa-solid" [ngClass]="ActiveSlideHasAnyDrift ? 'fa-scale-unbalanced-flip' : 'fa-shield-halved'"></i>
            <span>
              <strong>{{ ActiveSlideDriftSummaries.length }} Frozen {{ ActiveSlideDriftSummaries.length === 1 ? 'Snapshot' : 'Snapshots' }}</strong>
              @if (ActiveSlideHasAnyDrift) {
                — Source data has drifted since capture.
              } @else {
                — All signed snapshots match live query state.
              }
            </span>
          </div>
          <div class="mj-slides-presentation-banner-actions">
            <button
              type="button"
              class="mj-slides-tool-btn"
              (click)="CompareActiveSlideDriftWithLive()"
              [disabled]="IsCheckingSlideDrift"
              data-testid="slides-nw1-compare-live-btn"
            >
              <i class="fa-solid" [ngClass]="IsCheckingSlideDrift ? 'fa-spinner fa-spin' : 'fa-code-compare'"></i>
              {{ ShowDriftComparePopover ? 'Hide Drift Delta' : 'Compare with Live' }}
            </button>
            @if (CanEditSlideElements) {
              <button
                type="button"
                class="mj-slides-tool-btn primary"
                (click)="RefreezeAllDriftBlocksOnActiveSlide()"
                data-testid="slides-nw1-refreeze-all-btn"
              >
                <i class="fa-solid fa-snowflake"></i> Re-Freeze All
              </button>
              <button
                type="button"
                class="mj-slides-tool-btn"
                (click)="SwitchAllFrozenBlocksOnActiveSlideToLive()"
                data-testid="slides-nw1-switch-live-all-btn"
              >
                <i class="fa-solid fa-bolt"></i> Switch All to Live
              </button>
            }
          </div>
        </div>
        @if (ShowDriftComparePopover) {
          <div class="mj-slides-drift-popover" data-testid="slides-nw1-drift-popover">
            @for (item of ActiveSlideDriftSummaries; track item.RegionID + ':' + item.BlockID) {
              <div class="mj-slides-drift-row" [attr.data-has-drift]="item.HasDrift ? 'true' : 'false'">
                <div class="mj-slides-drift-row-title">
                  <strong>{{ item.BlockTitle }}</strong>
                  @if (item.SignatureVerified) {
                    <span class="mj-slides-badge" data-testid="slides-nw1-hmac-verified">
                      <i class="fa-solid fa-shield-halved"></i> Signed by {{ item.FrozenByUserName || 'Verified Author' }} · {{ item.FrozenAt }}
                    </span>
                  }
                </div>
                <div class="mj-slides-drift-row-delta">
                  @if (item.ErrorMessage) {
                    <span>{{ item.ErrorMessage }}</span>
                  } @else if (item.LiveRowCount === null) {
                    <span>{{ item.FrozenRowCount }} frozen rows (click Compare with Live to query source)</span>
                  } @else {
                    <span>
                      Frozen: {{ item.FrozenRowCount }} rows vs Live: {{ item.LiveRowCount }} rows
                      (+{{ item.AddedRowCount }} added, -{{ item.RemovedRowCount }} removed, ~{{ item.ChangedRowCount }} changed)
                    </span>
                  }
                </div>
              </div>
            }
          </div>
        }
      }

      }
      @if (WorkspaceMode === 'presenter') {
        <div
          class="mj-slides-presentation-banner"
          [attr.data-frozen-at]="PresentationFrozenAt?.toISOString()"
          [attr.data-refresh-count]="PresentationRefreshCount"
          data-testid="o6-presentation-freeze-banner"
        >
          <div class="mj-slides-presentation-banner-info">
            <i class="fa-solid fa-snowflake"></i>
            <span>
              <strong>Presentation Mode:</strong> Live Views &amp; Queries are paused at
              {{ PresentationFrozenAt | date:'shortTime' }} so metrics remain stable while presenting.
            </span>
          </div>
          <div class="mj-slides-presentation-banner-actions">
            <button
              type="button"
              class="mj-slides-tool-btn"
              (click)="RefreshLiveBlocksDuringPresentation()"
              data-testid="presenter-refresh-live-btn"
            >
              <i class="fa-solid fa-arrows-rotate"></i> Refresh Live Data
            </button>
            <button
              type="button"
              class="mj-slides-tool-btn"
              (click)="PrevSlide()"
              [disabled]="!CanNavigatePrevSlide"
              data-testid="present-prev-slide-btn"
            >
              <i class="fa-solid fa-chevron-left"></i> Prev
            </button>
            <span class="mj-slides-counter-pill" data-testid="present-slide-counter">
              Slide {{ ActiveSlideIndex + 1 }} / {{ ActiveDeckForDisplay.Slides.length }}
            </span>
            <button
              type="button"
              class="mj-slides-tool-btn"
              (click)="NextSlide()"
              [disabled]="!CanNavigateNextSlide"
              data-testid="present-next-slide-btn"
            >
              Next <i class="fa-solid fa-chevron-right"></i>
            </button>
            <button
              type="button"
              class="mj-slides-tool-btn"
              [class.active]="LaserPointerActive"
              (click)="ToggleLaserPointer()"
              title="Toggle Laser Pointer (L)"
              data-testid="present-laser-btn"
            >
              <i class="fa-solid fa-crosshairs"></i> Laser
            </button>
            <button
              type="button"
              class="mj-slides-tool-btn"
              [class.active]="PresentationOverlayMode === 'blackout'"
              (click)="TogglePresentationOverlay('blackout')"
              title="Blackout screen (B)"
              data-testid="present-blackout-btn"
            >
              <i class="fa-solid fa-moon"></i>
            </button>
            <button
              type="button"
              class="mj-slides-tool-btn"
              (click)="OpenAudienceStageWindow()"
              title="Pop out dual-window Audience Stage (BroadcastChannel synced)"
              data-testid="present-popout-audience-btn"
            >
              <i class="fa-solid fa-up-right-from-square"></i> Audience Window
            </button>
            <button
              type="button"
              class="mj-slides-tool-btn"
              [class.active]="IsBrowserFullscreen"
              (click)="ToggleBrowserFullscreen()"
              title="Toggle Browser Fullscreen (F)"
              data-testid="present-fullscreen-toggle-btn"
            >
              <i class="fa-solid" [ngClass]="IsBrowserFullscreen ? 'fa-compress' : 'fa-expand'"></i>
            </button>
            <button
              type="button"
              class="mj-slides-tool-btn"
              (click)="ExitPresentationMode()"
              data-testid="exit-presentation-btn"
            >
              <i class="fa-solid fa-xmark"></i> Exit
            </button>
          </div>
        </div>
      }

      <!-- Main Workspace Body -->
      <div class="mj-slides-workspace-body">
        <!-- Left Slide Sorter / Filmstrip Rail -->
        @if (ShowFilmstrip && !IsPresentationActive) {
          <aside
            class="mj-slides-filmstrip"
            (contextmenu)="OnFilmstripEmptyContextMenu($event)"
            data-testid="slides-filmstrip-rail" data-slide-rail
          >
            <div class="mj-slides-filmstrip-header">
              <span>Slide Sorter</span>
              <span class="mj-slides-badge">{{ Deck.AspectRatio }}</span>
            </div>
            <div class="mj-slides-filmstrip-list">
              @for (slide of Deck.Slides; track slide.SlideID; let idx = $index) {
                <div
                  class="mj-slides-thumbnail-card"
                  tabindex="0" role="button" [attr.title]="slide.Title"
                  [attr.aria-current]="slide.SlideID === ActiveSlide.SlideID ? 'page' : null"
                  (keydown)="OnFilmstripKey($event, slide.SlideID)"
                  (focusin)="FocusCard(slide.SlideID, $event)" (focusout)="FocusedCardID = ''"
                  aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight Alt+ArrowUp Alt+ArrowDown"
                  [class.active]="slide.SlideID === ActiveSlide.SlideID"
                  [class.hidden-slide]="!!slide.Hidden"
                  [class.dragging]="DraggingSlideID === slide.SlideID"
                  [class.drag-over]="DragOverSlideID === slide.SlideID"
                  [attr.draggable]="IsEditable"
                  [attr.data-hidden-slide]="slide.Hidden ? 'true' : null"
                  (dragstart)="OnSlideDragStart(slide.SlideID, $event)"
                  (dragover)="OnSlideDragOver(slide.SlideID, $event)"
                  (dragleave)="OnSlideDragLeave(slide.SlideID)"
                  (drop)="OnSlideDrop(slide.SlideID, $event)"
                  (dragend)="OnSlideDragEnd()"
                  (click)="SelectSlide(slide.SlideID)"
                  (contextmenu)="OnFilmstripSlideContextMenu($event, slide)"
                  [attr.data-testid]="'filmstrip-slide-' + slide.SlideID"
                >
                  <div class="mj-slides-thumbnail-top">
                    <span class="mj-slides-thumb-number">{{ idx + 1 }}</span>
                    <span class="mj-slides-thumb-title">{{ slide.Title }}</span>
                    <span class="mj-slides-thumb-layout">{{ slide.Layout }}</span>
                    @if (slide.Hidden) {
                      <span
                        class="mj-slides-thumb-hidden-badge"
                        title="Skipped in Presentation mode"
                        [attr.data-testid]="'filmstrip-hidden-badge-' + slide.SlideID"
                      >
                        <i class="fa-solid fa-eye-slash"></i>
                      </span>
                    }
                    @if (IsEditable && WorkspaceMode === 'edit') {
                      <div class="mj-slides-thumb-reorder" (click)="$event.stopPropagation()">
                        <button
                          type="button"
                          class="mj-slides-icon-btn"
                          [disabled]="idx === 0"
                          (click)="OnMoveSlide(slide.SlideID, -1)"
                          title="Move Slide Up"
                          [attr.data-testid]="'move-slide-up-' + slide.SlideID"
                        >
                          <i class="fa-solid fa-arrow-up"></i>
                        </button>
                        <button
                          type="button"
                          class="mj-slides-icon-btn"
                          [disabled]="idx === Deck.Slides.length - 1"
                          (click)="OnMoveSlide(slide.SlideID, 1)"
                          title="Move Slide Down"
                          [attr.data-testid]="'move-slide-down-' + slide.SlideID"
                        >
                          <i class="fa-solid fa-arrow-down"></i>
                        </button>
                      </div>
                    }
                  </div>
                  <div class="mj-slides-thumbnail-preview">
                    <mj-slide-miniature [Deck]="Deck" [Slide]="slide" [Active]="slide.SlideID === ActiveSlideID || slide.SlideID === FocusedCardID"
                      [PlanForSlide]="PreviewPlan" [Revision]="SlideRevision(slide)" [Scope]="SceneScope" />
                    <div class="mj-slides-thumb-badges">
                      @if (GetSlideOpenCommentCount(slide.SlideID) > 0) {
                        <span
                          class="mj-slides-mini-tag"
                          [attr.data-testid]="'filmstrip-comment-count-' + slide.SlideID"
                        >
                          <i class="fa-solid fa-comments"></i> {{ GetSlideOpenCommentCount(slide.SlideID) }}
                        </span>
                      }
                      @if (GetSlidePendingSuggestionCount(slide.SlideID) > 0) {
                        <span
                          class="mj-slides-mini-tag"
                          [attr.data-testid]="'filmstrip-suggestion-count-' + slide.SlideID"
                        >
                          <i class="fa-solid fa-lightbulb"></i> {{ GetSlidePendingSuggestionCount(slide.SlideID) }}
                        </span>
                      }
                      @for (reg of slide.Regions; track reg.RegionID) {
                        @if (reg.Kind === 'mj-block') {
                          <span class="mj-slides-mini-tag">
                            <i class="fa-solid fa-bolt"></i> {{ reg.BlockSpec?.Kind || 'Block' }}
                          </span>
                        }
                      }
                    </div>
                  </div>
                </div>
              }
            </div>
          </aside>
        }

        <!-- Center Stage Area -->
        <main class="mj-slides-center-stage">
          @if (WorkspaceMode === 'source') {
            <div class="mj-slides-source-panel" data-testid="slides-source-panel">
              <div class="mj-slides-source-header">
                <strong>Presentation JSON Specification (<code>application/vnd.mj.presentation+json</code>)</strong>
                @if (IsEditable) {
                  <button
                    type="button"
                    class="mj-slides-tool-btn primary"
                    (click)="ApplyRawJsonSource()"
                    data-testid="apply-raw-json-btn"
                  >
                    Apply JSON Changes
                  </button>
                }
              </div>
              @if (RawJsonErrorMessage) {
                <div class="mj-slides-presentation-banner mj-slides-presentation-banner--warning" role="alert" data-testid="slides-raw-json-error-banner">
                  <div class="mj-slides-presentation-banner-info">
                    <i class="fa-solid fa-triangle-exclamation"></i>
                    <span>{{ RawJsonErrorMessage }}</span>
                  </div>
                </div>
              }
              @if (RawJsonRemoteConflictPending) {
                <div class="mj-slides-presentation-banner mj-slides-presentation-banner--warning" role="alert" data-testid="slides-raw-json-conflict-banner">
                  <div class="mj-slides-presentation-banner-info">
                    <i class="fa-solid fa-code-merge"></i>
                    <span>Another collaborator updated this deck while you have unapplied JSON edits.</span>
                  </div>
                  <div class="mj-slides-presentation-banner-actions">
                    <button type="button" class="mj-slides-tool-btn primary" data-testid="slides-raw-json-keep-btn" (click)="KeepLocalRawJsonEdits()">
                      Keep My Edits
                    </button>
                    <button type="button" class="mj-slides-tool-btn" data-testid="slides-raw-json-reload-btn" (click)="ReloadRemoteDeckIntoRawJson()">
                      Reload Latest
                    </button>
                  </div>
                </div>
              }
              <textarea
                class="mj-slides-source-textarea"
                [ngModel]="RawDeckJsonText"
                (ngModelChange)="OnRawDeckJsonTextChange($event)"
                [readonly]="!IsEditable"
                data-testid="slides-source-textarea"
              ></textarea>
            </div>
          } @else if (WorkspaceMode === 'diff') {
            <div class="mj-slides-diff-panel" data-testid="slides-diff-view">
              <div class="mj-slides-diff-header">
                <strong>Slide Deck Version Diff</strong>
                <span class="mj-slides-diff-stats">
                  +{{ CurrentDiff.AddedLines }} added / -{{ CurrentDiff.RemovedLines }} removed /
                  {{ CurrentDiff.UnchangedLines }} unchanged
                </span>
              </div>
              <div class="mj-slides-diff-lines">
                @for (line of CurrentDiff.Lines; track $index) {
                  <div class="mj-slides-diff-line" [attr.data-diff-type]="line.Type">
                    <span class="mj-slides-diff-gutter">{{ line.NewLineNumber ?? line.OldLineNumber ?? '' }}</span>
                    <span class="mj-slides-diff-marker">
                      @if (line.Type === 'added') { + } @else if (line.Type === 'removed') { - } @else { &nbsp; }
                    </span>
                    <span class="mj-slides-diff-code">{{ line.Content }}</span>
                  </div>
                }
              </div>
            </div>
          } @else {
            @let plan = ActiveRenderPlan;
            @let geometry = plan.Geometry;
            @let page = geometry.Canvas;
            <div class="mj-slides-stage-layout" [class.presenter-split]="WorkspaceMode === 'presenter'">
              <div class="mj-slides-canvas-wrapper">
                <div class="mj-stage-slot">
                @if (GetActiveSlideAgentPresence(); as slideAgent) {
                  <mj-artifact-agent-region-indicator
                    [Agent]="slideAgent"
                    (JumpToAgent)="JumpToAgentSlideLocation($event)"
                  ></mj-artifact-agent-region-indicator>
                }
                  <div class="mj-stage-viewport" data-testid="slide-viewport">
                    <div class="mj-stage-canvas" data-testid="active-slide-canvas"
                      [style.width.px]="page.Width" [style.height.px]="page.Height">
                      <div class="mj-stage-motion" [attr.data-transition]="DisplayedSlide.Transition || 'fade'">
                        <section #activeStageRef
                          [class]="'mj-slide-canvas-stage mj-slide-scene layout-' + plan.Layout.toLowerCase()"
                          [class.mj-hero]="plan.Layout === 'Title' || plan.Layout === 'SectionHeader'"
                          [class.mj-bleed]="IsBleed"
                          [attr.data-slide-id]="plan.SlideID" [attr.data-regions]="plan.Slide.Regions.length"
                          [attr.data-mode]="WorkspaceMode" [style]="SceneStyle"
                          (compositionstart)="OnCompositionStart($event)" (compositionend)="OnCompositionEnd()"
                          (focusout)="ScheduleFit()"
                          [attr.data-layout]="DisplayedSlide.Layout"
                          [attr.data-aspect-ratio]="ActiveDeckForDisplay.AspectRatio"
                          [style.aspect-ratio]="ActiveDeckForDisplay.AspectRatio === '4:3' ? '4 / 3' : '16 / 9'"
                          [attr.data-theme-id]="ActiveDeckForDisplay.Theme.ThemeID"

                          (contextmenu)="OnSlideStageContextMenu($event)"
                          data-testid="slide-canvas-stage"
                        >
                          <div class="mj-decorations" aria-hidden="true" [innerHTML]="Decorations"></div>
                          <header class="mj-placed mj-master" [style]="Bounds(geometry.Master)" data-testid="slide-master-header">
                            @if (plan.Tokens.LogoSource && geometry.Logo; as logo) {
                              @if (plan.Tokens.LogoBacking; as backing) {
                                <span
                                  class="mj-logo-plate"
                                  [class.mj-logo-plate-light]="backing === 'light'"
                                  [class.mj-logo-plate-dark]="backing === 'dark'"
                                  [style.height.px]="logo.Height"
                                  [style.max-width.px]="logo.Width"
                                >
                                  <img class="deck-master-logo" [src]="plan.Tokens.LogoSource" [alt]="plan.Organization"
                                    [style.width.px]="logo.Width" [style.height.px]="logo.Height" />
                                </span>
                              } @else {
                                <img class="deck-master-logo" [src]="plan.Tokens.LogoSource" [alt]="plan.Organization"
                                  [style.width.px]="logo.Width" [style.height.px]="logo.Height" />
                              }
                            } @else {
                              <span class="mj-wordmark">{{ plan.Organization }}</span>
                            }
                            @if (plan.Master.HeaderText) { <span class="mj-kicker">{{ plan.Master.HeaderText }}</span> }
                          </header>
                          @if (geometry.Ordinal && !HasLeadingSectionOrdinal(DisplayedSlide.Title)) {
                            <div class="mj-placed mj-ordinal" [style]="Bounds(geometry.Ordinal)">{{ plan.SectionOrdinal }}</div>
                          }
                          @if (plan.Layout === 'Quote') { <span class="mj-open-quote" aria-hidden="true">“</span> }
                          @if (geometry.HorizontalAxis) {
                            <div class="mj-placed mj-axis mj-vertical" data-fit-group="axis" [style]="Bounds(geometry.VerticalAxis)"><span>↑ {{ AxisLabels.Vertical }}</span></div>
                            <div class="mj-placed mj-axis" data-fit-group="axis" [style]="Bounds(geometry.HorizontalAxis)"><span>{{ AxisLabels.Horizontal }} →</span></div>
                          }
                          @if (geometry.Headline || CanEditSlideElements) {
                          <div class="mj-placed mj-headline" [class.mj-empty-heading]="!geometry.Headline"
                            [style]="Bounds(geometry.Headline)" [attr.data-fit-box]="geometry.Headline ? 'headline' : null">
                            @if (!IsPresentationActive && ShowInlineRedlines && GetPendingTitleSuggestion(DisplayedSlide.SlideID); as titleSug) {
                              <div
                                class="mj-slide-title-redline-wrap"
                                data-testid="slide-title-redline-container"
                              >
                                <div class="mj-slide-redline-meta-bar">
                                  <span class="mj-slide-redline-pill">
                                    <i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i>
                                    Suggested edit by {{ titleSug.AuthorName }}
                                  </span>
                                  @if (CanEditSlideElements) {
                                    <div class="mj-slide-redline-inline-actions">
                                      <button
                                        type="button"
                                        class="mj-slides-mini-btn mj-slides-mini-btn--accept"
                                        (click)="AcceptSlideSuggestion(titleSug)"
                                        [attr.data-testid]="'stage-accept-title-suggestion-' + titleSug.SuggestionID"
                                      >
                                        <i class="fa-solid fa-check"></i> Accept
                                      </button>
                                      <button
                                        type="button"
                                        class="mj-slides-mini-btn"
                                        (click)="RejectSlideSuggestion(titleSug)"
                                        [attr.data-testid]="'stage-reject-title-suggestion-' + titleSug.SuggestionID"
                                      >
                                        <i class="fa-solid fa-xmark"></i> Reject
                                      </button>
                                    </div>
                                  }
                                </div>
                                <h1
                                  class="mj-slide-title-editable mj-slide-title-redline"
                                  data-testid="slide-title-inline-redline"
                                >
                                  @for (span of GetSuggestionWordDiff(titleSug).Spans; track $index) {
                                    @if (span.Type === 'delete') {
                                      <del class="mj-wysiwyg-del">{{ span.Text }}</del>
                                    } @else if (span.Type === 'insert') {
                                      <ins class="mj-wysiwyg-ins">{{ span.Text }}</ins>
                                    } @else {
                                      <span>{{ span.Text }}</span>
                                    }
                                  }
                                </h1>
                              </div>
                            } @else {
                              <h1
                                class="mj-slide-title-editable"
                                [attr.contenteditable]="CanEditSlideElements ? 'true' : 'false'"
                                (focus)="OnFocusSlideElement(DisplayedSlide.SlideID, 'title')"
                                data-slide-field="Title" (input)="OnSlideContentEditableInput($event)"
                                (blur)="OnInlineSlideTitleBlur($event, DisplayedSlide.SlideID)"
                                (keydown.enter)="OnInlineHeadingEnter($event)"
                                data-placeholder="Slide Title"
                                data-testid="editable-slide-title"
                              >{{ DisplayedSlide.Title }}</h1>
                            }
                          </div>
                          }
                          @if (geometry.Subtitle || CanEditSlideElements) {
                              <p
                                class="mj-placed mj-premise mj-slide-subtitle-editable"
                                [class.mj-empty-subtitle]="!geometry.Subtitle" [style]="Bounds(geometry.Subtitle)"
                                [attr.data-fit-box]="geometry.Subtitle ? 'subtitle' : null"
                                [attr.contenteditable]="CanEditSlideElements ? 'true' : 'false'"
                                (focus)="OnFocusSlideElement(DisplayedSlide.SlideID, 'subtitle')"
                                data-slide-field="Subtitle" (input)="OnSlideContentEditableInput($event)"
                                (blur)="OnInlineSlideSubtitleBlur($event, DisplayedSlide.SlideID)"
                                (keydown.enter)="OnInlineHeadingEnter($event)"
                                data-placeholder="Add slide subtitle..."
                                data-testid="editable-slide-subtitle"
                              >{{ DisplayedSlide.Subtitle || '' }}</p>
                            }

                          <div
                            class="mj-slide-regions-grid"
                            [attr.data-layout]="DisplayedSlide.Layout"
                            data-testid="slide-regions-grid"
                          >
                            @for (region of DisplayedSlide.Regions; track region.RegionID; let idx = $index) {
                              @let placement = geometry.Regions[idx];
                              <div
                                [class]="'mj-slide-region-card mj-placed mj-region mj-' + placement.Treatment"
                                [class.mj-compact]="placement.ContentBounds.Height < 240"
                                [class.mj-emphasis]="region.Visual?.Emphasis === 'primary'"
                                [style]="Bounds(placement.Bounds)"
                                [style.padding.px]="placement.ContentBounds.X - placement.Bounds.X"
                                [style.text-align]="region.Visual?.Alignment ?? 'start'"
                                [attr.data-fit-group]="placement.FitGroup"
                                [class.active-region]="FocusedRegionID === region.RegionID"
                                [class.mj-slide-region--agent-active]="IsRegionEditedByAgent(region.RegionID)"
                                [class.mj-slide-region--has-suggestion]="HasPendingInlineRedlineOnRegion(DisplayedSlide.SlideID, region.RegionID)"
                                [class.mj-slide-region--unrevealed]="IsPresentationActive && !IsRegionRevealed(region)"
                                (click)="FocusedRegionID = region.RegionID"
                                (contextmenu)="OnSlideRegionContextMenu($event, region)"
                                [attr.data-region-id]="region.RegionID"
                                [attr.data-region-kind]="region.Kind"
                                [attr.data-reveal-step]="region.RevealStep ?? null"
                                [attr.data-testid]="'slide-region-' + region.RegionID"
                              >
                                <!-- Region Authoring Bar (only in Edit mode) -->
                                @if (WorkspaceMode === 'edit' && IsEditable) {
                                  <div class="mj-slide-region-toolbar" [class.mj-inside]="placement.Bounds.Y < 52"
                                    [class.mj-anchor-end]="placement.Bounds.X > page.Width / 2">
                                    <div class="mj-slide-region-actions">
                                      @if (RegionParts[idx].length) {
                                        <button type="button" mjButton size="sm" variant="flat" [disabled]="!CanEditRegion(region)"
                                                (click)="InspectEmbeds(region)" title="Embed settings" data-testid="inspect-embeds">
                                          <i class="fa-solid fa-sliders" aria-hidden="true"></i> Embed settings
                                        </button>
                                      }
                                      <select
                                        class="mj-slides-mini-select"
                                        [ngModel]="region.Kind"
                                        (ngModelChange)="OnChangeRegionKind(region, $event)"
                                        [disabled]="!CanEditRegion(region)"
                                        [attr.data-testid]="'region-kind-select-' + region.RegionID"
                                      >
                                        <option value="rich-text">Rich Text / Bullets</option>
                                        <option value="callout">Callout Box</option>
                                        <option value="table">Data Table</option>
                                        <option value="image">Image</option>
                                        <option value="big-number">KPI Big Number</option>
                                        <option value="quote">Executive Quote</option>
                                        <option value="mj-block">Live MJ Block / Artifact</option>
                                      </select>

                                      <button
                                        type="button"
                                        class="mj-slides-mini-btn"
                                        [disabled]="!CanEditRegion(region)"
                                        (click)="OpenUniversalEmbedPicker(region)"
                                        title="Embed any Live User View (all 10 ViewTypes), Artifact, Component, Query, or Sheet"
                                        [attr.data-testid]="'region-insert-universal-embed-' + region.RegionID"
                                      >
                                        <i class="fa-solid fa-puzzle-piece"></i> + Embed
                                      </button>

                                      <button
                                        type="button"
                                        class="mj-slides-mini-btn"
                                        [disabled]="!CanEditRegion(region)"
                                        (click)="EmbedLiveEntityViewInRegion(region)"
                                        title="Embed Live Viewer-Scoped MJ EntityView Block"
                                        [attr.data-testid]="'region-insert-live-block-' + region.RegionID"
                                      >
                                        <i class="fa-solid fa-table-list"></i> + Live View
                                      </button>

                                      <button
                                        type="button"
                                        class="mj-slides-mini-btn"
                                        [disabled]="!CanEditRegion(region)"
                                        (click)="EmbedInlineWhiteboardInRegion(region)"
                                        title="Embed Interactive Whiteboard Canvas"
                                        [attr.data-testid]="'region-insert-whiteboard-' + region.RegionID"
                                      >
                                        <i class="fa-solid fa-chalkboard"></i> + Whiteboard
                                      </button>

                                      <button
                                        type="button"
                                        class="mj-slides-mini-btn"
                                        [disabled]="!CanEditRegion(region)"
                                        (click)="OpenSheetEmbedModal(region)"
                                        title="Embed Live Chart or Range from MJ Spreadsheet"
                                        [attr.data-testid]="'region-insert-sheet-embed-' + region.RegionID"
                                      >
                                        <i class="fa-solid fa-chart-column"></i> + Sheet Chart/Range
                                      </button>

                                      <button
                                        type="button"
                                        class="mj-slides-mini-btn"
                                        [class.active]="!!region.Locked"
                                        [disabled]="!CanToggleRegionLock(region)"
                                        (click)="ToggleRegionLock(region)"
                                        [title]="region.Locked ? (region.AllowEditors ? 'Locked to collaborators with edit rights (click to unlock)' : 'Locked to owner-only (click to unlock)') : 'Lock region to owner-only'"
                                        [attr.data-testid]="'region-lock-btn-' + region.RegionID"
                                      >
                                        <i class="fa-solid" [ngClass]="region.Locked ? 'fa-lock' : 'fa-lock-open'"></i>
                                      </button>

                                      @if (region.Locked && CanToggleRegionLock(region)) {
                                        <button
                                          type="button"
                                          class="mj-slides-mini-btn"
                                          [class.active]="!!region.AllowEditors"
                                          (click)="ToggleRegionLockScope(region)"
                                          [title]="region.AllowEditors ? 'Restrict locked region to Owner-only' : 'Allow editors on locked region'"
                                          [attr.data-testid]="'region-lock-scope-btn-' + region.RegionID"
                                        >
                                          <i class="fa-solid" [ngClass]="region.AllowEditors ? 'fa-users' : 'fa-user-shield'"></i>
                                        </button>
                                      }

                                      <button
                                        type="button"
                                        class="mj-slides-mini-btn"
                                        [disabled]="!CanComment || !CanEditRegion(region)"
                                        (click)="OpenSuggestEditForRegion(DisplayedSlide.SlideID, region.RegionID, region.MarkdownContent)"
                                        title="Suggest an edit on this slide section"
                                        [attr.data-testid]="'region-suggest-edit-btn-' + region.RegionID"
                                      >
                                        <i class="fa-solid fa-pen-to-square"></i> Suggest
                                      </button>

                                      <button
                                        type="button"
                                        class="mj-slides-mini-btn"
                                        (click)="OpenCommentForSlideRegion(DisplayedSlide.SlideID, region.RegionID, region.Label)"
                                        title="Comment on this slide section"
                                        [attr.data-testid]="'region-comment-btn-' + region.RegionID"
                                      >
                                        <i class="fa-regular fa-comment-dots"></i>
                                        @if (GetRegionOpenCommentCount(DisplayedSlide.SlideID, region.RegionID) > 0) {
                                          <span
                                            class="mj-slides-region-pill-count"
                                            [attr.data-testid]="'region-comment-count-' + region.RegionID"
                                          >
                                            {{ GetRegionOpenCommentCount(DisplayedSlide.SlideID, region.RegionID) }}
                                          </span>
                                        }
                                      </button>
                                      <button class="mj-slides-mini-btn" type="button" title="Clear region"
                                        [disabled]="!CanEditRegion(region)" (click)="ClearSlideRegion(plan.SlideID, region.RegionID)"
                                        [attr.data-testid]="'region-delete-' + region.RegionID"><i class="fa-solid fa-trash-can"></i></button>
                                    </div>
                                  </div>
                                }

                                <div class="mj-region-content" [attr.data-fit-box]="region.RegionID">
                                <!-- Region Content by Kind -->
                                @if (RegionParts[idx].length) {
                                  <div class="mj-slide-block-flow">
                                  @for (part of RegionParts[idx]; track $index) {
                                  @if (part.Block; as block) {
                                    @let chrome = block.EmbedChrome ?? region.EmbedChrome ?? 'content-only';
                                    <div
                                      class="mj-slide-live-block-box"
                                      [attr.data-chrome]="chrome"
                                      [attr.data-block-kind]="block.Kind"
                                      [attr.data-block-mode]="block.Mode"
                                      [attr.data-testid]="'slide-block-host-' + region.RegionID"
                                    >
                                      @if (chrome !== 'content-only' && IsInlineOleArtifactBlock(block)) {
                                        <div class="mj-slide-artifact-strip">
                                          <strong>{{ block.Title || region.Label }}</strong>
                                          <span>{{ GetEmbeddedArtifactTypeName(block) }}</span>
                                          @if (!IsPresentationActive && block.ArtifactID && !isGuestSnapshotMode) {
                                            <button type="button" mjButton size="sm" variant="icon" aria-label="Open in Tab"
                                                    (click)="OnSlideEmbedOpenInTab({ SourceKind: 'artifact', TargetId: block.ArtifactID, ArtifactTypeName: block.ArtifactType })">
                                              <i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i>
                                            </button>
                                          }
                                        </div>
                                      }
                                      @if (chrome === 'full' && !IsPresentationActive) {
                                      <div class="mj-slide-live-block-header">
                                        <div class="mj-slide-live-block-title">
                                          <i class="fa-solid" [ngClass]="GetSlideArtifactBlockIcon(block)"></i>
                                          <strong>{{ block.Title || region.Label }}</strong>
                                          <span
                                            class="mj-slide-block-mode-pill"
                                            [attr.data-mode]="block.Mode"
                                            [attr.data-testid]="'slide-block-mode-' + region.RegionID"
                                          >
                                            @if (block.Mode === 'Frozen') {
                                              <i class="fa-solid fa-snowflake"></i> Frozen Snapshot
                                            } @else if (IsMediaEmbeddedArtifact(block)) {
                                              <i class="fa-solid fa-play"></i> Playable Media
                                            } @else {
                                              <i class="fa-solid fa-bolt"></i> Live
                                            }
                                          </span>
                                        </div>

                                        @if (WorkspaceMode === 'edit' && !IsInlineOleArtifactBlock(block)) {
                                          <div class="mj-slide-live-block-controls">
                                            @if (GetNewerSourceWorkbookVersion(block); as newerWbVer) {
                                              <button
                                                type="button"
                                                class="mj-slides-mini-btn primary"
                                                title="Update pinned snapshot to latest workbook version"
                                                [attr.data-testid]="'slides-update-from-source-workbook-btn-' + region.RegionID"
                                                (click)="UpdateRegionBlockToLatestWorkbookVersion(region, block)"
                                              >
                                                <i class="fa-solid fa-arrow-up-from-bracket"></i>
                                                Update from Source Workbook (v{{ GetEmbeddedVersionNumber(block) }} → v{{ newerWbVer.VersionNumber }})
                                              </button>
                                            }
                                            <button
                                              type="button"
                                              class="mj-slides-mini-btn"
                                              (click)="ExecuteSlideRegionBlock(region, block)"
                                              [attr.data-testid]="'refresh-slide-block-' + region.RegionID"
                                            >
                                              <i class="fa-solid fa-arrows-rotate"></i> Refresh
                                            </button>
                                            @if (IsEditable && block.Mode === 'Live') {
                                              <button
                                                type="button"
                                                class="mj-slides-mini-btn"
                                                (click)="PromptFreezeSlideRegionBlock(region, block)"
                                                [attr.data-testid]="'freeze-slide-block-' + region.RegionID"
                                              >
                                                <i class="fa-solid fa-snowflake"></i> Freeze
                                              </button>
                                            } @else if (IsEditable && block.Mode === 'Frozen') {
                                              <button
                                                type="button"
                                                class="mj-slides-mini-btn"
                                                (click)="UnfreezeSlideRegionBlock(region, block)"
                                                [attr.data-testid]="'unfreeze-slide-block-' + region.RegionID"
                                              >
                                                <i class="fa-solid fa-bolt"></i> Switch to Live
                                              </button>
                                            }
                                          </div>
                                        }

                                        @if (IsInlineOleArtifactBlock(block) && WorkspaceMode === 'edit' && IsEditable) {
                                          <div class="mj-slide-live-block-controls">
                                            <button
                                              type="button"
                                              class="mj-slides-mini-btn"
                                              [class.active]="IsOleRegionEditing(region.RegionID)"
                                              [disabled]="!CanEditRegion(region)"
                                              (click)="ToggleOleRegionEditing(region.RegionID)"
                                              [attr.data-testid]="'slide-ole-toggle-edit-' + region.RegionID"
                                            >
                                              <i class="fa-solid fa-pen-to-square"></i>
                                              {{ IsOleRegionEditing(region.RegionID) ? 'Editing Inline' : 'Edit Inline' }}
                                            </button>
                                          </div>
                                        }
                                      </div>

                                      }
                                      <!-- Inline OLE Artifact / Whiteboard Region (§ 3.4.1 & § 5.1) -->
                                      @if (chrome === 'full' && block.Mode === 'Frozen' && block.FrozenSnapshot) {
                                        @if (IsSnapshotVerified(block, region.RegionID, DisplayedSlide.SlideID)) {
                                          @let preVerifiedSnap = GetBlockPreVerifiedSnapshot(block, region.RegionID, DisplayedSlide.SlideID);
                                          <div
                                            class="mj-slide-block-provenance"
                                            [attr.data-testid]="'slide-frozen-provenance-' + region.RegionID"
                                          >
                                            <i class="fa-solid fa-shield-halved"></i>
                                            <span>
                                              Frozen snapshot captured at {{ block.FrozenSnapshot.FrozenAt || preVerifiedSnap?.FrozenAt }}
                                              @if (block.FrozenSnapshot.FrozenByUserName || preVerifiedSnap?.FrozenByUserName || block.FrozenSnapshot.FrozenByUserID) {
                                                by
                                                <strong>{{
                                                  block.FrozenSnapshot.FrozenByUserName ||
                                                    preVerifiedSnap?.FrozenByUserName ||
                                                    block.FrozenSnapshot.FrozenByUserID
                                                }}</strong>
                                              }
                                            </span>
                                          </div>
                                        }
                                      }
                                      @if (PreparedMediaFor(region, block); as media) {
                                        @if (IsRegionRevealed(region) && PresentationOverlayMode === 'none') {
                                          @for (source of [media]; track source.OccurrenceKey) {
                                            <div class="mj-slide-prepared" (click)="$event.stopPropagation()" (pointerdown)="$event.stopPropagation()">
                                              @if (source.Kind === 'Image') {
                                                <img [src]="source.StreamUrl" [alt]="source.AltText || source.Title || 'Image'"
                                                     (error)="OnMediaError(source)" />
                                              } @else if (SpeakerPreview) {
                                                <span><i class="fa-solid fa-volume-xmark" aria-hidden="true"></i>
                                                  {{ source.Title || source.Kind }} · Audience playback
                                                </span>
                                              } @else if (source.Kind === 'Video') {
                                                <video #video playsinline [controls]="source.Playback.ShowControls !== false"
                                                       [autoplay]="source.Playback.AutoplayMuted === true" [muted]="source.Playback.AutoplayMuted === true"
                                                       [loop]="source.Playback.Loop === true" [attr.aria-label]="source.Title || 'Video'"
                                                       (canplay)="EnsureControls(video)" (error)="OnMediaError(source)" [src]="source.StreamUrl"></video>
                                              } @else {
                                                <audio #audio [controls]="source.Playback.ShowControls !== false"
                                                       [autoplay]="source.Playback.AutoplayMuted === true" [muted]="source.Playback.AutoplayMuted === true"
                                                       [loop]="source.Playback.Loop === true" [attr.aria-label]="source.Title || 'Audio'"
                                                       (canplay)="EnsureControls(audio)" (error)="OnMediaError(source)" [src]="source.StreamUrl"></audio>
                                              }
                                            </div>
                                          }
                                        }
                                      } @else if ((block.Mode === 'Frozen' && !IsSnapshotVerified(block, region.RegionID, DisplayedSlide.SlideID)) ||
                                            (block.Mode !== 'Frozen' && IsPresentationActive)) {
                                        <div class="mj-slide-block-error" data-testid="unverified-snapshot-banner" role="status">
                                          {{ block.Mode === 'Frozen' ? 'Unverified Snapshot — restricted or unverified data' : 'Unavailable or access denied.' }}
                                        </div>
                                      } @else if (IsInlineOleArtifactBlock(block) && !IsPresentationActive) {
                                        <div
                                          class="mj-slide-ole-viewer-container"
                                          [attr.data-testid]="'slide-ole-artifact-host-' + region.RegionID"
                                        >
                                          @if (GetOrCreateEmbeddedArtifactVersion(region, block); as childVersion) {
                                            <mj-artifact-type-plugin-viewer
                                              [Provider]="Provider"
                                              [artifactVersion]="childVersion"
                                              [artifactTypeName]="GetEmbeddedArtifactTypeName(block)"
                                              [AncestorArtifactIDs]="ChildEmbedAncestorIds"
                                              [readonly]="!(CanEditRegion(region) && IsOleRegionEditing(region.RegionID))"
                                              (ContentCommitted)="OnEmbeddedArtifactContentCommitted(region, block, $event)"
                                              (OpenEntityRecord)="OpenEntityRecord.emit($event)"
                                              (navigationRequest)="navigationRequest.emit($event)"
                                            ></mj-artifact-type-plugin-viewer>
                                          } @else {
                                            <div
                                              class="mj-slide-empty-block"
                                              [attr.data-testid]="'slide-ole-placeholder-' + region.RegionID"
                                            >
                                              @if (IsEmbeddedArtifactLoading(block)) {
                                                <i class="fa-solid fa-spinner fa-spin"></i> Loading embedded artifact…
                                              } @else {
                                                <span>{{ GetEmbeddedArtifactError(block) || 'Embedded artifact unavailable or access denied.' }}</span>
                                              }
                                            </div>
                                          }
                                        </div>
                                      } @else if (GetBlockExecutionError(block, region.RegionID); as blockError) {
                                        <div
                                          class="mj-slide-block-error"
                                          [attr.data-access-denied]="blockError.AccessDenied ? 'true' : 'false'"
                                          [attr.data-testid]="'slide-block-error-' + region.RegionID"
                                        >
                                          <i class="fa-solid fa-triangle-exclamation"></i>
                                          <span>{{ blockError.ErrorMessage || 'Access denied or block execution failed.' }}</span>
                                        </div>
                                      } @else if (IsLegacyFrozenSlideSvgChart(block)) {
                                        <div class="deck-block" [attr.data-testid]="'slide-block-chart-' + region.RegionID"
                                          [innerHTML]="ChartHtml(block, region)"></div>
                                      } @else {
                                        <mj-artifact-embed-frame
                                          [Provider]="Provider"
                                          [HostArtifactID]="artifactVersion.ArtifactID || null"
                                          [PageID]="block.PageID || null"
                                          [Spec]="GetEmbedSpecForSlideBlock(block, placement.ContentBounds.Height)"
                                          [EntityName]="block.EntityName || null"
                                          [ExtraFilter]="block.ExtraFilter || null"
                                          [QueryParameters]="block.Parameters || null"
                                          [ArtifactTypeName]="block.ArtifactType || null"
                                          [FrozenSnapshot]="GetFrozenSnapshotForSlideBlock(block, region.RegionID)"
                                          [SnapshotVerified]="IsSnapshotVerified(block, region.RegionID, DisplayedSlide.SlideID)"
                                          [IsSlideSlot]="true"
                                          [EmbedChrome]="chrome"
                                          [PreparedMedia]="PreparedMediaFor(region, block)"
                                          (EmbedChromeChanged)="SetBlockChrome(region, block, $event)"
                                          [PresentationMode]="IsPresentationActive"
                                          [Editable]="CanEditRegion(region) && !IsPresentationActive"
                                          [ShowHeader]="chrome !== 'content-only'"
                                          [Compact]="true"
                                          [AncestorArtifactIDs]="ChildEmbedAncestorIds"
                                          (RefreshRequested)="ExecuteSlideRegionBlock(region, block)"
                                          (DisplayModeChanged)="OnSlideEmbedDisplayModeChanged(region, block, $event)"
                                          (ViewTypeOverrideChanged)="OnSlideEmbedViewTypeChanged(region, block, $event)"
                                          (OpenInTabRequested)="OnSlideEmbedOpenInTab($event)"
                                          (OpenEntityRecord)="OpenEntityRecord.emit($event)"
                                          (NavigationRequested)="navigationRequest.emit($event)"
                                        ></mj-artifact-embed-frame>
                                      }
                                    </div>
                                  } @else {
                                    <div class="deck-markdown" [innerHTML]="part.Html"></div>
                                  }
                                  }
                                  </div>
                                } @else if (region.Kind === 'big-number') {
                                  @let metric = MetricFrames(idx);
                                  <div class="mj-slide-big-number-region" [attr.data-testid]="'slide-big-number-' + region.RegionID">
                                    <div
                                      class="mj-placed mj-value mj-slide-big-number-value" data-fit-box="value"
                                      [style]="Bounds(metric.Value, placement.Bounds)" [style.--value-size]="metric.ValuePx + 'px'"
                                      [attr.contenteditable]="CanEditRegion(region) ? 'true' : 'false'"
                                      data-slide-field="BigNumberValue" (input)="OnSlideContentEditableInput($event)"
                                      (blur)="OnBigNumberFieldBlur(region, 'value', $event, DisplayedSlide.SlideID)"
                                      data-placeholder="0%"
                                      [attr.data-testid]="'editable-big-number-value-' + region.RegionID"
                                    >{{ region.BigNumberValue || '' }}</div>
                                    <div
                                      class="mj-placed mj-metric-label mj-slide-big-number-label" data-fit-box="label"
                                      [style]="Bounds(metric.Label, placement.Bounds)"
                                      [attr.contenteditable]="CanEditRegion(region) ? 'true' : 'false'"
                                      data-slide-field="BigNumberLabel" (input)="OnSlideContentEditableInput($event)"
                                      (blur)="OnBigNumberFieldBlur(region, 'label', $event, DisplayedSlide.SlideID)"
                                      data-placeholder="Key Performance Indicator"
                                    >{{ region.BigNumberLabel || (CanEditRegion(region) ? '' : region.Label) }}</div>
                                    @if (region.BigNumberDelta || (CanEditRegion(region) && WorkspaceMode === 'edit')) {
                                      <div class="mj-placed mj-trend" data-fit-box="delta" [style]="Bounds(metric.Delta, placement.Bounds)">
                                      <span class="mj-delta mj-slide-big-number-delta" [class.mj-down]="IsNegative(region.BigNumberDelta)"
                                        [attr.contenteditable]="CanEditRegion(region) ? 'true' : 'false'"
                                        data-slide-field="BigNumberDelta" (input)="OnSlideContentEditableInput($event)"
                                        (blur)="OnBigNumberFieldBlur(region, 'delta', $event, DisplayedSlide.SlideID)"
                                        data-placeholder="+0% YoY"
                                      >{{ region.BigNumberDelta || '' }}</span></div>
                                    }
                                    <div class="mj-placed mj-narrative deck-markdown" data-fit-box="narrative"
                                      [style]="Bounds(metric.Narrative, placement.Bounds)"
                                      (focus)="OnFocusSlideElement(DisplayedSlide.SlideID, region.RegionID)"
                                      [attr.contenteditable]="CanEditRegion(region)" [innerHTML]="RegionHtml[idx]"
                                      [attr.data-testid]="'editable-region-content-' + region.RegionID"
                                      data-slide-field="MarkdownContent" (input)="OnSlideContentEditableInput($event, region.RegionID)" (blur)="OnInlineRegionContentBlur(region, $event, plan.SlideID)"></div>
                                  </div>
                                } @else if (region.Kind === 'quote') {
                                  <blockquote class="mj-slide-quote-region">
                                    <div
                                      (focus)="OnFocusSlideElement(DisplayedSlide.SlideID, region.RegionID)"
                                      class="mj-slide-quote-text deck-markdown" [innerHTML]="RegionHtml[idx]"
                                      [attr.contenteditable]="CanEditRegion(region) ? 'true' : 'false'"
                                      data-slide-field="MarkdownContent" (input)="OnSlideContentEditableInput($event, region.RegionID)"
                                      (blur)="OnInlineRegionContentBlur(region, $event, DisplayedSlide.SlideID)"
                                      data-placeholder="Enter executive quote..."
                                      [attr.data-testid]="'editable-region-content-' + region.RegionID"
                                    ></div>
                                    <cite
                                      class="mj-slide-quote-cite"
                                      [attr.contenteditable]="CanEditRegion(region) ? 'true' : 'false'"
                                      data-slide-field="QuoteAttribution" (input)="OnSlideContentEditableInput($event)"
                                      (blur)="OnQuoteAttributionBlur(region, $event, DisplayedSlide.SlideID)"
                                      data-placeholder="Executive Sponsor"
                                    >{{ region.QuoteAttribution || '' }}</cite>
                                  </blockquote>
                                } @else if (region.Kind === 'image') {
                                  @let imageFrames = ImageFrames(idx);
                                  <div class="mj-slide-image-region" [style.height.px]="region.MarkdownContent ? imageFrames.Image.Height : null" [attr.data-testid]="'slide-image-region-' + region.RegionID">
                                    @if (GetSanitizedRegionImageUrl(region); as safeImageUrl) {
                                      <img
                                        class="mj-slide-region-img mj-photo" [style.object-position]="ImagePosition"
                                        [src]="safeImageUrl"
                                        [alt]="region.ImageAlt || region.Label"
                                      />
                                    } @else {
                                      <div class="mj-slide-empty-block">
                                        <span>{{ region.ImageAlt || 'No valid image URL configured' }}</span>
                                      </div>
                                    }
                                  </div>
                                  @if (IsBleed) { <div class="mj-scrim"></div> }
                                  @if (region.MarkdownContent) {
                                    <div class="mj-placed mj-photo-caption deck-markdown" data-fit-box="caption"
                                      [style]="Bounds(imageFrames.Caption, placement.Bounds)" [innerHTML]="RegionHtml[idx]"></div>
                                  }
                                } @else if (region.Kind === 'table') {
                                  <div class="deck-markdown" [attr.data-testid]="'slide-markdown-table-' + region.RegionID"
                                    [innerHTML]="RegionHtml[idx]"></div>
                                } @else {
                                  @if (RegionLabels[idx]) { <h3>{{ RegionLabels[idx] }}</h3> }
                                  <!-- Rich Text / Callout / Bullet List Region (with In-Place WYSIWYG Redlines) -->
                                  @if (!IsPresentationActive && ShowInlineRedlines && GetPendingRegionSuggestions(DisplayedSlide.SlideID, region.RegionID).length > 0) {
                                    <div
                                      class="mj-slide-region-redline-list"
                                      [class.callout-box]="region.Kind === 'callout'"
                                      [attr.data-testid]="'region-inline-redline-' + region.RegionID"
                                    >
                                      @for (sug of GetPendingRegionSuggestions(DisplayedSlide.SlideID, region.RegionID); track sug.SuggestionID) {
                                        @let redline = GetRegionRedlineSegments(region.MarkdownContent, sug);
                                        <div
                                          class="mj-slide-region-redline-item"
                                          [attr.data-testid]="'region-redline-item-' + sug.SuggestionID"
                                        >
                                          <div class="mj-slide-redline-meta-bar">
                                            <span class="mj-slide-redline-pill">
                                              <i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i>
                                              {{ sug.AuthorName }}
                                            </span>
                                            @if (CanEditSlideElements) {
                                              <div class="mj-slide-redline-inline-actions">
                                                <button
                                                  type="button"
                                                  class="mj-slides-mini-btn mj-slides-mini-btn--accept"
                                                  (click)="AcceptSlideSuggestion(sug); $event.stopPropagation()"
                                                  [attr.data-testid]="'stage-accept-region-suggestion-' + sug.SuggestionID"
                                                >
                                                  <i class="fa-solid fa-check"></i> Accept
                                                </button>
                                                <button
                                                  type="button"
                                                  class="mj-slides-mini-btn"
                                                  (click)="RejectSlideSuggestion(sug); $event.stopPropagation()"
                                                  [attr.data-testid]="'stage-reject-region-suggestion-' + sug.SuggestionID"
                                                >
                                                  <i class="fa-solid fa-xmark"></i> Reject
                                                </button>
                                              </div>
                                            }
                                          </div>
                                          <div class="mj-slide-region-redline-body">
                                            @if (redline.Before) {
                                              <span>{{ redline.Before }}</span>
                                            }
                                            @for (span of redline.Diff.Spans; track $index) {
                                              @if (span.Type === 'delete') {
                                                <del class="mj-wysiwyg-del">{{ span.Text }}</del>
                                              } @else if (span.Type === 'insert') {
                                                <ins class="mj-wysiwyg-ins">{{ span.Text }}</ins>
                                              } @else {
                                                <span>{{ span.Text }}</span>
                                              }
                                            }
                                            @if (redline.After) {
                                              <span>{{ redline.After }}</span>
                                            }
                                          </div>
                                        </div>
                                      }
                                    </div>
                                  } @else {
                                    <div
                                      class="mj-slide-richtext-region deck-markdown"
                                      [class.callout-box]="region.Kind === 'callout'"
                                      [attr.contenteditable]="CanEditRegion(region) ? 'true' : 'false'"
                                      (focus)="OnFocusSlideElement(DisplayedSlide.SlideID, region.RegionID)"
                                      data-slide-field="MarkdownContent" (input)="OnSlideContentEditableInput($event, region.RegionID)"
                                      (blur)="OnInlineRegionContentBlur(region, $event, DisplayedSlide.SlideID)"
                                      [innerHTML]="RegionHtml[idx]"
                                      data-placeholder="Click to add slide content..."
                                      [attr.data-testid]="'editable-region-content-' + region.RegionID"
                                    ></div>
                                  }
                                }
                                </div>
                                @if (WorkspaceMode === 'edit' && IsEditable && !IsPresentationActive && SuggestEditTarget && SuggestEditTarget.SlideID === DisplayedSlide.SlideID && SuggestEditTarget.RegionID === region.RegionID) {
                                  <div
                                    class="mj-slide-suggest-composer"
                                    (click)="$event.stopPropagation()"
                                    [attr.data-testid]="'region-suggest-composer-' + region.RegionID"
                                  >
                                    <div class="mj-slide-suggest-composer-title">
                                      <i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i>
                                      Suggest edit · {{ region.Label }}
                                    </div>
                                    <textarea
                                      class="mj-slides-input"
                                      rows="3"
                                      [(ngModel)]="SuggestEditDraftText"
                                      placeholder="Enter proposed replacement text..."
                                      [attr.data-testid]="'region-suggest-draft-' + region.RegionID"
                                    ></textarea>
                                    <input
                                      type="text"
                                      class="mj-slides-input"
                                      [(ngModel)]="SuggestEditRationale"
                                      placeholder="Optional rationale..."
                                      [attr.data-testid]="'region-suggest-rationale-' + region.RegionID"
                                    />
                                    <div class="mj-slide-suggest-composer-actions">
                                      <button
                                        type="button"
                                        class="mj-slides-mini-btn mj-slides-mini-btn--accept"
                                        [disabled]="!SuggestEditDraftText.trim()"
                                        (click)="SubmitSuggestEditForRegion()"
                                        [attr.data-testid]="'region-suggest-submit-' + region.RegionID"
                                      >
                                        <i class="fa-solid fa-check"></i> Propose Edit
                                      </button>
                                      <button
                                        type="button"
                                        class="mj-slides-mini-btn"
                                        (click)="CancelSuggestEdit()"
                                        [attr.data-testid]="'region-suggest-cancel-' + region.RegionID"
                                      >
                                        Cancel
                                      </button>
                                    </div>
                                  </div>
                                }
                              </div>
                            }
                          </div>

                          <footer class="mj-placed mj-footer" [style]="Bounds(geometry.Footer)" data-testid="slide-master-footer">
                            <span>{{ FooterText }}</span><span data-testid="slide-footer-number">{{ PageLabel }}</span>
                          </footer>
                        </section>
                      </div>
                    </div>
                    @if (IsPresentationActive && LaserPointerActive) {
                      <div
                        class="mj-slides-laser-dot"
                        [style.left.%]="LaserPointerX"
                        [style.top.%]="LaserPointerY"
                        data-testid="present-laser-dot"
                      ></div>
                    }
                  </div>
                </div>
                @if (WorkspaceMode === 'edit') {
                  @if (HasOverflowRisk) {
                    <div class="mj-repair-bar" data-testid="slide-overflow-repair-bar" role="status">
                      <strong><i class="fa-solid fa-triangle-exclamation"></i> Overflow Risk</strong>
                      @if (OutputAdvisory) { <span>{{ OutputAdvisory }}</span> }
                      <button type="button" class="mj-slides-mini-btn" (click)="AutoFit()">Auto-Fit</button>
                      @if (IsEditable) {
                        <button type="button" class="mj-slides-mini-btn" data-testid="slide-spill-notes"
                          [disabled]="!CanRepair('spill-to-notes')" (click)="Repair('spill-to-notes')">Move Detail to Notes
                          @if (RepairPreview('spill-to-notes'); as preview) {
                            <small>{{ preview }}</small>
                          }
                        </button>
                        <button type="button" class="mj-slides-mini-btn" data-testid="slide-split"
                          [disabled]="!CanRepair('split')" (click)="Repair('split')">Split Slide
                          @if (RepairPreview('split'); as preview) {
                            <small>{{ preview }}</small>
                          }
                        </button>
                      }
                    </div>
                  }
                  <div class="mj-telemetry" data-testid="slide-telemetry">
                    <button type="button" class="mj-slides-icon-btn" title="Previous slide" (click)="PrevSlide()" [disabled]="!CanNavigatePrevSlide"><i class="fa-solid fa-chevron-left"></i></button>
                    <strong>{{ ActiveSlideIndex + 1 }} / {{ Deck.Slides.length }}</strong>
                    <button type="button" class="mj-slides-icon-btn" title="Next slide" (click)="NextSlide()" [disabled]="!CanNavigateNextSlide"><i class="fa-solid fa-chevron-right"></i></button>
                    <span class="mj-telemetry-hide-narrow">Logical {{ page.Width }}×{{ page.Height }}</span><span>Scale {{ StageScale }}%</span>
                    <span class="mj-fit-status" [class.risk]="HasOverflowRisk">{{ FitLabel }}</span>
                    @if (ActiveBrandKitName) {
                      <span class="mj-telemetry-hide-narrow" data-testid="active-brand-kit-badge">Brand Kit · {{ ActiveBrandKitName }}</span>
                    } @else if (Deck.Theme.BrandSeedSource) {
                      <span class="mj-telemetry-hide-narrow" data-testid="active-brand-seed-badge">{{ Deck.Theme.BrandSeedSource }}</span>
                    }
                    <button class="mj-slides-mini-btn" type="button" data-testid="toggle-speaker-notes"
                      [attr.aria-expanded]="NotesOpen" (click)="ToggleNotes()">Speaker Notes {{ NotesOpen ? '▾' : '▸' }}</button>
                  </div>
                }
                @if (WorkspaceMode === 'edit' && NotesOpen) {
                  <div
                    class="mj-slides-notes mj-slides-speaker-notes-bar"
                    (contextmenu)="OnSpeakerNotesContextMenu($event)"
                    data-testid="speaker-notes-panel"
                  >
                    <div class="mj-slides-speaker-notes-header">
                      <span><i class="fa-regular fa-note-sticky"></i> Speaker Notes (Slide {{ ActiveSlideIndex + 1 }})</span>
                      <span class="mj-slides-muted-hint">Included in Presenter View &amp; PowerPoint export</span>
                    </div>
                    <textarea
                      class="mj-slides-speaker-notes-input"
                      [ngModel]="ActiveSlide.SpeakerNotes"
                      (ngModelChange)="OnSpeakerNotesChange($event)"
                      [readonly]="!CanEditSlideElements"
                      placeholder="Add presenter talking points and cues for this slide..."
                      data-testid="speaker-notes-input"
                    ></textarea>
                  </div>
                }

                <!-- Option A Contextual Floating Slide Design Pill (keeps Row 1 calm while putting Layout/Theme/Motion/Lock/Polish inline) -->
                @if (WorkspaceMode === 'edit' && IsEditable && !IsPresentationActive) {
                  <div class="mj-slides-floating-design-wrap">
                    @if (ShowDesignPopover) {
                      <div class="mj-slides-design-popover" data-testid="slides-design-popover">
                        <div class="mj-slides-design-popover-head">
                          <span>Layout &amp; Theme Preset</span>
                          <button
                            type="button"
                            class="mj-slides-icon-btn"
                            aria-label="Close design popover"
                            (click)="ShowDesignPopover = false"
                          >
                            <i class="fa-solid fa-xmark"></i>
                          </button>
                        </div>
                        <div class="mj-slides-design-grid">
                          @for (layoutMeta of LayoutCatalog; track layoutMeta.Kind) {
                            <button
                              type="button"
                              class="mj-slides-design-chip"
                              [class.active]="ActiveSlide.Layout === layoutMeta.Kind"
                              [disabled]="!CanEditSlideElements"
                              [title]="layoutMeta.Description"
                              [attr.data-testid]="'slide-layout-opt-' + layoutMeta.Kind"
                              (click)="OnChangeActiveSlideLayout(layoutMeta.Kind); ShowDesignPopover = false"
                            >
                              {{ layoutMeta.Label }}
                            </button>
                          }
                        </div>
                        <div class="mj-slides-design-section-label">Theme Presets</div>
                        <div class="mj-slides-design-swatches">
                          @for (preset of ThemePresets; track preset.ThemeID) {
                            <button
                              type="button"
                              class="mj-slides-design-swatch"
                              [class.active]="Deck.Theme.ThemeID === preset.ThemeID"
                              [title]="preset.ThemeID"
                              [attr.data-testid]="'slide-theme-swatch-' + preset.ThemeID"
                              (click)="OnSelectThemePreset(preset.ThemeID)"
                            >
                              <span
                                class="mj-slides-swatch-dot"
                                [style.background]="preset.PrimaryColor"
                              ></span>
                              <span>{{ preset.ThemeID }}</span>
                            </button>
                          }
                        </div>
                        @if (AvailableBrandKits.length > 0 || ActiveBrandKitName) {
                          <div class="mj-slides-design-section-label">
                            Brand Kits
                            @if (ActiveBrandKitName) {
                              <span class="mj-slides-badge" data-testid="popover-active-brand-kit-badge">{{ ActiveBrandKitName }}</span>
                            }
                          </div>
                          @if (AvailableBrandKits.length > 0) {
                            <div class="mj-slides-design-swatches">
                              @for (kit of AvailableBrandKits; track kit.ID) {
                                <button
                                  type="button"
                                  class="mj-slides-design-swatch"
                                  [class.active]="IsBrandKitActive(kit.ID)"
                                  [title]="kit.Name"
                                  [attr.data-testid]="'slide-brand-kit-chip-' + kit.ID"
                                  (click)="OnApplyBrandKit(kit.ID)"
                                >
                                  <i class="fa-solid fa-swatchbook"></i>
                                  <span>{{ kit.Name }}</span>
                                </button>
                              }
                            </div>
                          }
                        }
                      </div>
                    }

                    <div class="mj-slides-floating-pill" data-testid="slides-floating-design-pill">
                      <button
                        type="button"
                        class="mj-slides-pill-btn"
                        [class.active]="ShowDesignPopover"
                        [disabled]="!CanEditSlideElements"
                        (click)="ToggleDesignPopover()"
                        title="Choose slide layout or theme preset"
                        data-testid="slides-floating-layout-btn"
                      >
                        <i class="fa-solid fa-table-columns"></i>
                        <span>{{ ActiveSlideLayoutLabel }}</span>
                        <i class="fa-solid fa-caret-down"></i>
                      </button>

                      <button
                        type="button"
                        class="mj-slides-pill-btn"
                        [disabled]="!CanEditSlideElements"
                        (click)="CycleActiveSlideTransition()"
                        title="Cycle Present transition (None / Fade / Slide / Zoom)"
                        data-testid="slides-floating-motion-btn"
                      >
                        <i class="fa-solid fa-wand-sparkles"></i>
                        <span>{{ ActiveSlide.Transition || 'fade' }}</span>
                      </button>

                      <button
                        type="button"
                        class="mj-slides-pill-btn"
                        [class.active]="!!ActiveSlide.Locked"
                        [disabled]="!CanToggleCurrentSlideLock"
                        (click)="ToggleCurrentSlideLock()"
                        [title]="ActiveSlide.Locked ? (ActiveSlide.AllowEditors ? 'Locked (editors allowed)' : 'Locked (owner only)') : 'Lock slide'"
                        data-testid="slides-lock-slide-quick-btn"
                      >
                        <i class="fa-solid" [ngClass]="ActiveSlide.Locked ? 'fa-lock' : 'fa-lock-open'"></i>
                        @if (ActiveSlide.Locked) {
                          <span>Locked</span>
                        }
                      </button>

                      @if (ActiveSlide.Locked && CanToggleCurrentSlideLock) {
                        <button
                          type="button"
                          class="mj-slides-pill-btn"
                          [class.active]="!!ActiveSlide.AllowEditors"
                          (click)="ToggleCurrentSlideLockScope()"
                          [title]="ActiveSlide.AllowEditors ? 'Switch to Owner-only lock' : 'Allow collaborators with edit rights'"
                          data-testid="slides-lock-slide-scope-btn"
                        >
                          <i class="fa-solid" [ngClass]="ActiveSlide.AllowEditors ? 'fa-users' : 'fa-user-shield'"></i>
                        </button>
                      }

                      <span class="mj-slides-pill-sep"></span>

                      <button
                        type="button"
                        class="mj-slides-pill-btn polish"
                        (click)="OnPolishActiveSlide()"
                        [disabled]="!CanEditSlideElements"
                        title="Polish layout and typography while preserving content"
                        data-testid="polish-slide-btn"
                      >
                        <i class="fa-solid fa-sparkles"></i>
                        <span>Polish</span>
                      </button>
                    </div>
                  </div>
                }
              </div>

              <!-- Presenter View Side Cockpit (Next Slide + Speaker Notes + Elapsed Timer) -->
              @if (WorkspaceMode === 'presenter') {
                <aside class="mj-slides-presenter-cockpit" data-testid="presenter-view-cockpit">
                  <div class="mj-presenter-timer-card">
                    <div>
                      <div class="mj-presenter-card-label">Elapsed Time</div>
                      <div class="mj-presenter-timer-digits" data-testid="presenter-elapsed-timer">
                        {{ FormattedPresenterElapsed }}
                      </div>
                    </div>
                    <span class="mj-presenter-live-frozen-pill">
                      <i class="fa-solid fa-snowflake"></i> Presentation Snapshot
                    </span>
                  </div>

                  <div class="mj-presenter-next-card" data-testid="presenter-next-slide-card">
                    <div class="mj-presenter-card-label">Next Slide</div>
                    @if (NextSlidePreview; as nextSlide) {
                      <div class="mj-presenter-next-preview">
                        <mj-slide-miniature [Deck]="ActiveDeckForDisplay" [Slide]="nextSlide" [Active]="true"
                          [Revision]="SlideRevision(nextSlide)" [Scope]="SceneScope" [PlanForSlide]="PreviewPlan" />
                        <strong>{{ nextSlide.SlideNumber }}. {{ nextSlide.Title }}</strong>
                        @if (nextSlide.Subtitle) {
                          <p>{{ nextSlide.Subtitle }}</p>
                        }
                        <span class="mj-slides-badge">{{ nextSlide.Layout }}</span>
                      </div>
                    } @else {
                      <div class="mj-presenter-next-preview">End of Presentation</div>
                    }
                  </div>

                  <div
                    class="mj-presenter-notes-card"
                    (contextmenu)="OnSpeakerNotesContextMenu($event)"
                    data-testid="presenter-speaker-notes-card"
                  >
                    <div class="mj-presenter-card-label">Speaker Notes — Slide {{ ActiveSlideIndex + 1 }}</div>
                    <div class="mj-presenter-notes-body">
                      {{ DisplayedSlide.SpeakerNotes || 'No speaker notes recorded for this slide.' }}
                    </div>
                  </div>
                </aside>
              }
            </div>
          }
        </main>

        <!-- Right Drawer: Theme & Brand Colors OR Slide Comments -->
        @if (RightDrawerTab !== 'none' && !IsPresentationActive) {
          <aside class="mj-slides-right-drawer" data-testid="slides-right-drawer">
            @if (RightDrawerTab === 'embed') {
              <div class="mj-slides-drawer-header">
                <strong>Embed settings</strong>
                <button type="button" mjButton variant="icon" aria-label="Close embed settings" (click)="RightDrawerTab = 'none'">
                  <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                </button>
              </div>
              @if (InspectedRegion; as region) {
                @for (block of RegionBlocks(region); track block.BlockID) {
                  <fieldset class="mj-slide-embed-settings" [disabled]="!CanEditRegion(region)">
                    <legend>{{ block.Title || region.Label || block.Kind }}</legend>
                    <label>Embed chrome
                      <select class="mj-input" [ngModel]="block.EmbedChrome ?? 'content-only'"
                              (ngModelChange)="SetBlockChrome(region, block, $event)">
                        <option value="content-only">Content-Only</option>
                        <option value="minimal">Minimal</option>
                        <option value="full">Full</option>
                      </select>
                    </label>
                    @if (IsInlineOleArtifactBlock(block)) {
                      @let playback = PlaybackOptions(block.MediaPlayback);
                      <span>When presenting video or audio</span>
                      @for (setting of PlaybackSettings; track setting.Key) {
                        <label>
                          <input type="checkbox" class="mj-checkbox" [ngModel]="playback[setting.Key]"
                                 (ngModelChange)="SetBlockPlayback(region, block, setting.Key, $event)" />
                          {{ setting.Label }}
                        </label>
                      }
                    }
                  </fieldset>
                } @empty {
                  <p>Select a region with an embed.</p>
                }
              }
            }
            @if (RightDrawerTab === 'theme') {
              <div class="mj-slides-drawer-section" data-testid="theme-brand-drawer">
                <div class="mj-slides-drawer-header">
                  <strong>Theme &amp; Brand Colors</strong>
                  <button type="button" class="mj-slides-icon-btn" (click)="RightDrawerTab = 'none'">
                    <i class="fa-solid fa-xmark"></i>
                  </button>
                </div>

                <div class="mj-slides-drawer-subtitle">Brand Kits</div>
                <div class="mj-slides-brand-kit-panel" data-testid="brand-kit-selector">
                  @if (ActiveBrandKitName) {
                    <div class="mj-slides-brand-kit-active" data-testid="theme-active-brand-kit-badge">
                      <i class="fa-solid fa-swatchbook"></i>
                      <span>Active: <strong>{{ ActiveBrandKitName }}</strong></span>
                    </div>
                  }
                  @if (IsLoadingBrandKits) {
                    <div class="mj-slides-brand-kit-status">
                      <i class="fa-solid fa-spinner fa-spin"></i> Loading brand kits…
                    </div>
                  } @else if (AvailableBrandKits.length > 0) {
                    <div class="mj-slides-brand-kit-row">
                      <select
                        class="mj-slides-select mj-slides-brand-kit-select"
                        [(ngModel)]="SelectedBrandKitID"
                        [disabled]="!IsEditable"
                        aria-label="Select a Brand Kit"
                        data-testid="brand-kit-select"
                      >
                        <option value="">Choose a Brand Kit…</option>
                        @for (kit of AvailableBrandKits; track kit.ID) {
                          <option [value]="kit.ID">{{ kit.Name }}</option>
                        }
                      </select>
                      <button
                        type="button"
                        class="mj-slides-tool-btn primary"
                        [disabled]="!IsEditable || !SelectedBrandKitID"
                        (click)="OnApplyBrandKit(SelectedBrandKitID)"
                        data-testid="apply-brand-kit-btn"
                      >
                        Apply
                      </button>
                    </div>
                  } @else {
                    <div class="mj-slides-brand-kit-status">
                      <span>No Brand Kits available.</span>
                      <button
                        type="button"
                        class="mj-slides-icon-btn"
                        (click)="LoadAvailableBrandKits(true)"
                        title="Refresh Brand Kits"
                        data-testid="refresh-brand-kits-btn"
                      >
                        <i class="fa-solid fa-rotate"></i>
                      </button>
                    </div>
                  }
                  @if (BrandKitApplyError) {
                    <div class="mj-slides-brand-kit-error" data-testid="brand-kit-error">
                      {{ BrandKitApplyError }}
                    </div>
                  }
                </div>

                <div class="mj-slides-drawer-subtitle">Preset Themes</div>
                <div class="mj-slides-theme-preset-list">
                  @for (preset of ThemePresets; track preset.ThemeID) {
                    <button
                      type="button"
                      class="mj-slides-theme-preset-btn"
                      [class.active]="Deck.Theme.ThemeID === preset.ThemeID"
                      (click)="OnSelectThemePreset(preset.ThemeID)"
                      [attr.data-testid]="'theme-preset-' + preset.ThemeID"
                    >
                      <span>{{ preset.Name }}</span>
                      <span class="mj-slides-theme-swatches">
                        <span class="mj-slides-swatch" [style.background]="preset.PrimaryColor"></span>
                        <span class="mj-slides-swatch" [style.background]="preset.AccentColor"></span>
                        <span class="mj-slides-swatch" [style.background]="preset.BackgroundColor"></span>
                      </span>
                    </button>
                  }
                </div>

                <div class="mj-slides-drawer-subtitle">Organization Brand Colors</div>
                <div class="mj-slides-brand-seed-form">
                  <label class="mj-slides-field">
                    <span>Organization Name</span>
                    <input
                      type="text"
                      class="mj-slides-input"
                      [(ngModel)]="BrandSeedOrgName"
                      placeholder="e.g., Acme FinTech"
                      data-testid="brand-seed-org-input"
                    />
                  </label>
                  <label class="mj-slides-field">
                    <span>Primary Brand Hex</span>
                    <input
                      type="text"
                      class="mj-slides-input"
                      [(ngModel)]="BrandSeedPrimaryColor"
                      placeholder="#7C3AED"
                      data-testid="brand-seed-primary-input"
                    />
                  </label>
                  <label class="mj-slides-field">
                    <span>Accent Brand Hex</span>
                    <input
                      type="text"
                      class="mj-slides-input"
                      [(ngModel)]="BrandSeedAccentColor"
                      placeholder="#F59E0B"
                      data-testid="brand-seed-accent-input"
                    />
                  </label>
                  <label class="mj-slides-field">
                    <span>Stage Background Hex</span>
                    <input
                      type="text"
                      class="mj-slides-input"
                      [(ngModel)]="BrandSeedBackgroundColor"
                      placeholder="#0F172A"
                      data-testid="brand-seed-bg-input"
                    />
                  </label>
                  <button
                    type="button"
                    class="mj-slides-tool-btn primary full-width"
                    (click)="OnApplyOrganizationBrandSeeds()"
                    data-testid="apply-brand-seeds-btn"
                  >
                    <i class="fa-solid fa-wand-magic-sparkles"></i> Apply Brand Colors
                  </button>
                </div>

                @if (LastExportedPptxSummary) {
                  <div class="mj-slides-export-audit" data-testid="pptx-export-audit-summary">
                    <strong>Last .pptx Export Verified:</strong>
                    <div>Slides: {{ LastExportedPptxSummary.SlideCount }}</div>
                    <div>Frozen Live Blocks: {{ LastExportedPptxSummary.FrozenBlockCount }}</div>
                    <div>Archive Size: {{ LastExportedPptxSummary.ByteLength }} bytes</div>
                  </div>
                }
                @if (LastExportedOfflineHtmlSummary) {
                  <div class="mj-slides-export-audit" data-testid="html-export-audit-summary">
                    <strong>Last Offline HTML Export:</strong>
                    <div>Slides: {{ LastExportedOfflineHtmlSummary.SlideCount }}</div>
                    <div>Frozen Live Blocks: {{ LastExportedOfflineHtmlSummary.FrozenBlockCount }}</div>
                    <div>Embedded Images: {{ LastExportedOfflineHtmlSummary.EmbeddedImageCount }}</div>
                    <div>Size: {{ LastExportedOfflineHtmlSummary.ByteLength }} bytes</div>
                  </div>
                }
              </div>
            }

            @if (RightDrawerTab === 'comments') {
              <div class="mj-slides-drawer-section mj-slides-margin-rail" data-testid="slide-comments-drawer">
                <div class="mj-slides-drawer-header">
                  <strong>Comments &amp; Suggestions</strong>
                  <button type="button" class="mj-slides-icon-btn" (click)="RightDrawerTab = 'none'">
                    <i class="fa-solid fa-xmark"></i>
                  </button>
                </div>

                <!-- Scope Filter: This Slide Only vs Entire Deck -->
                <div class="mj-slides-comment-filter-bar" role="group" aria-label="Filter comment scope">
                  <button
                    type="button"
                    class="mj-slides-mini-btn"
                    [class.active]="CommentFilterScope === 'slide'"
                    (click)="CommentFilterScope = 'slide'"
                    data-testid="slides-comment-filter-slide-btn"
                  >
                    This Slide ({{ GetSlideOpenCommentCount(ActiveSlide.SlideID) }})
                  </button>
                  <button
                    type="button"
                    class="mj-slides-mini-btn"
                    [class.active]="CommentFilterScope === 'deck'"
                    (click)="CommentFilterScope = 'deck'"
                    data-testid="slides-comment-filter-deck-btn"
                  >
                    Entire Deck ({{ AnchoredThreads.length }})
                  </button>
                </div>

                <!-- Status Filter: All / Open / Resolved (parity with Docs & Sheets) -->
                <div class="mj-slides-status-filter-bar" role="group" aria-label="Filter comment status">
                  <button
                    type="button"
                    class="mj-slides-mini-btn"
                    [class.active]="CommentStatusFilter === 'all'"
                    (click)="CommentStatusFilter = 'all'"
                    data-testid="slides-comment-status-all-btn"
                  >
                    All
                  </button>
                  <button
                    type="button"
                    class="mj-slides-mini-btn"
                    [class.active]="CommentStatusFilter === 'open'"
                    (click)="CommentStatusFilter = 'open'"
                    data-testid="slides-comment-status-open-btn"
                  >
                    Open
                  </button>
                  <button
                    type="button"
                    class="mj-slides-mini-btn"
                    [class.active]="CommentStatusFilter === 'resolved'"
                    (click)="CommentStatusFilter = 'resolved'"
                    data-testid="slides-comment-status-resolved-btn"
                  >
                    Resolved
                  </button>
                </div>

                @if (CanComment) {
                  <div class="mj-slides-new-comment-box">
                    <div class="mj-slides-comment-target-pill">
                      <span class="mj-slides-anchor-badge">
                        <i class="fa-solid fa-thumbtack" aria-hidden="true"></i>
                        {{ PendingAnchorLabel }}
                      </span>
                    </div>
                    <mj-comment-composer
                      #slideNewCommentComposer
                      [Provider]="ProviderToUse"
                      [InputId]="'slide-new-comment-input'"
                      [ShowAgentMode]="true"
                      [DefaultAgentMode]="'suggest'"
                      [DraftText]="NewCommentDraft"
                      (DraftChange)="NewCommentDraft = $event"
                      (Submitted)="SubmitSlideRegionComment($event)"
                      Placeholder="Add a comment, @User, or @Agent..."
                      SubmitLabel="Post Comment"
                      [Rows]="2"
                      data-testid="slide-comment-draft-input"
                    ></mj-comment-composer>
                  </div>
                }

                <!-- Shared Yjs Suggestions (word-level redline cards) -->
                @if (FilteredSlideSuggestions.length > 0) {
                  <div class="mj-slides-suggestions-section" data-testid="slides-nw3-suggestions-list">
                    <div class="mj-slides-more-section-label">
                      Suggested Edits ({{ FilteredSlideSuggestions.length }})
                    </div>
                    @for (sug of FilteredSlideSuggestions; track sug.SuggestionID) {
                      <div
                        class="mj-slides-suggestion-card mj-slides-margin-card"
                        [attr.data-status]="sug.Status"
                        [attr.data-testid]="'slides-suggestion-card-' + sug.SuggestionID"
                      >
                        <div class="mj-slides-thread-header">
                          <button
                            type="button"
                            class="mj-slides-anchor-badge mj-slides-anchor-jump-btn"
                            (click)="JumpToSlideAnchorKey(sug.SlideID + ':' + (sug.RegionID || 'title'))"
                          >
                            <i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i>
                            {{ FormatSuggestionAnchorLabel(sug) }}
                          </button>
                          <span class="mj-slides-status-pill" [attr.data-status]="sug.Status">{{ sug.Status }}</span>
                        </div>
                        <div class="mj-slides-msg-header">
                          <span class="mj-slides-msg-avatar mj-slides-msg-avatar--agent" aria-hidden="true">
                            <i class="fa-solid fa-wand-magic-sparkles"></i>
                          </span>
                          <span class="mj-slides-msg-author">{{ sug.AuthorName }}</span>
                          @if (sug.CreatedAt) {
                            <span class="mj-slides-msg-time">{{ FormatCommentTimestamp(sug.CreatedAt) }}</span>
                          }
                        </div>
                        <div class="mj-slides-suggestion-word-diff">
                          @for (span of GetSuggestionWordDiff(sug).Spans; track $index) {
                            @if (span.Type === 'delete') {
                              <del class="mj-wysiwyg-del">{{ span.Text }}</del>
                            } @else if (span.Type === 'insert') {
                              <ins class="mj-wysiwyg-ins">{{ span.Text }}</ins>
                            } @else {
                              <span>{{ span.Text }}</span>
                            }
                          }
                        </div>
                        @if (sug.Rationale) {
                          <div class="mj-slides-suggestion-rationale">{{ sug.Rationale }}</div>
                        }
                        @if (sug.Status === 'Pending' && CanEditSlideElements) {
                          <div class="mj-slides-thread-actions">
                            <button
                              type="button"
                              class="mj-slides-mini-btn mj-slides-mini-btn--accept"
                              (click)="AcceptSlideSuggestion(sug)"
                              [attr.data-testid]="'slides-accept-suggestion-' + sug.SuggestionID"
                            >
                              <i class="fa-solid fa-check"></i> Accept
                            </button>
                            <button
                              type="button"
                              class="mj-slides-mini-btn"
                              (click)="RejectSlideSuggestion(sug)"
                              [attr.data-testid]="'slides-reject-suggestion-' + sug.SuggestionID"
                            >
                              <i class="fa-solid fa-xmark"></i> Reject
                            </button>
                          </div>
                        }
                      </div>
                    }
                  </div>
                }

                <div class="mj-slides-thread-list" data-testid="slide-comment-thread-list">
                  @for (thread of FilteredAnchoredThreads; track thread.ConversationID) {
                    <div
                      class="mj-slides-thread-card mj-slides-margin-card"
                      [class.active-card]="FocusedThreadConversationID === thread.ConversationID"
                      [class.anchor-pulse]="FocusedThreadConversationID === thread.ConversationID"
                      [attr.data-conversation-id]="thread.ConversationID"
                      [attr.data-status]="thread.Status"
                      [attr.data-testid]="'slide-thread-' + thread.ConversationID"
                    >
                      <div class="mj-slides-thread-header">
                        <button
                          type="button"
                          class="mj-slides-anchor-badge mj-slides-anchor-jump-btn"
                          title="Jump to anchored slide section"
                          (click)="JumpToSlideAnchorKey(thread.AnchorKey)"
                          [attr.data-testid]="'jump-slide-thread-' + thread.ConversationID"
                        >
                          <i class="fa-solid fa-thumbtack" aria-hidden="true"></i> {{ thread.AnchorLabel }}
                        </button>
                        <div class="mj-slides-thread-header-right">
                          <span class="mj-slides-status-pill" [attr.data-status]="thread.Status">{{ thread.Status }}</span>
                          @if (IsEditable) {
                            <button
                              type="button"
                              class="mj-slides-mini-btn"
                              (click)="ToggleResolveSlideThread(thread)"
                              [title]="thread.Status === 'Open' ? 'Resolve thread' : 'Reopen thread'"
                              [attr.data-testid]="'resolve-slide-thread-' + thread.ConversationID"
                            >
                              {{ thread.Status === 'Open' ? 'Resolve' : 'Reopen' }}
                            </button>
                          }
                        </div>
                      </div>
                      @for (msg of thread.Messages; track msg.DetailID) {
                        <div class="mj-slides-thread-msg" [attr.data-role]="msg.Role">
                          <div class="mj-slides-msg-header">
                            <span
                              class="mj-slides-msg-avatar"
                              [class.mj-slides-msg-avatar--agent]="msg.Role === 'Agent'"
                              aria-hidden="true"
                            >
                              @if (msg.Role === 'Agent') {
                                <i class="fa-solid fa-wand-magic-sparkles"></i>
                              } @else {
                                {{ GetInitials(msg.UserName) }}
                              }
                            </span>
                            <span class="mj-slides-msg-author">{{ msg.UserName }}</span>
                            <span class="mj-slides-msg-time">{{ FormatCommentTimestamp(msg.CreatedAt) }}</span>
                          </div>
                          <div class="mj-slides-msg-body">
                            <mj-comment-mention-text
                              [Text]="msg.Message"
                              [Provider]="ProviderToUse"
                            ></mj-comment-mention-text>
                          </div>
                        </div>
                      }
                      @if (GetActiveAgentForThread(thread.ConversationID); as activeAgent) {
                        <div
                          class="mj-slides-agent-working-pill"
                          role="status"
                          aria-live="polite"
                          [attr.data-testid]="'agent-working-pill-' + thread.ConversationID"
                        >
                          <span class="mj-slides-agent-working-sparkle" aria-hidden="true">✦</span>
                          <span class="mj-slides-agent-working-text">
                            {{ activeAgent.AgentName }} is working…
                          </span>
                          <span class="mj-slides-shimmer-bar" aria-hidden="true"></span>
                        </div>
                      }
                      @if (CanComment) {
                        <div class="mj-slides-thread-reply-box">
                          <mj-comment-composer
                            [Provider]="ProviderToUse"
                            [Compact]="true"
                            [ShowAgentMode]="true"
                            [DefaultAgentMode]="thread.AgentMode || 'suggest'"
                            [DraftText]="GetThreadReplyDraft(thread.ConversationID)"
                            (DraftChange)="SetThreadReplyDraft(thread.ConversationID, $event)"
                            (Submitted)="SubmitReplyToAnchoredSlideThread(thread, $event)"
                            Placeholder="Reply, @User, or @Agent..."
                            SubmitLabel="Reply"
                            [attr.data-testid]="'reply-input-slide-thread-' + thread.ConversationID"
                          ></mj-comment-composer>
                        </div>
                      }
                    </div>
                  }
                </div>
              </div>
            }
          </aside>
        }
      </div>

      <!-- Freeze Live Block Confirmation Modal -->
      @if (PendingFreezeBlock && PendingFreezeRegion) {
        <div class="mj-slides-modal-backdrop" data-testid="slides-freeze-warning-modal">
          <div class="mj-slides-modal-card">
            <h3><i class="fa-solid fa-triangle-exclamation"></i> Freeze Live Slide Snapshot</h3>
            <p>
              Freezing <strong>{{ PendingFreezeBlock.Title || PendingFreezeRegion.Label }}</strong> embeds the rows
              currently visible under your user permissions directly into this presentation. Anyone with read access
              to this presentation will see these frozen values.
            </p>
            <div class="mj-slides-modal-actions">
              <button
                type="button"
                class="mj-slides-tool-btn primary"
                (click)="ConfirmFreezeSlideBlock()"
                data-testid="confirm-slide-freeze-btn"
              >
                Acknowledge &amp; Freeze Snapshot
              </button>
              <button
                type="button"
                class="mj-slides-tool-btn"
                (click)="CancelFreezeSlideBlock()"
                data-testid="cancel-slide-freeze-btn"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      }

      <!-- § 5.2 "Make a Deck from This Doc" Modal -->
      @if (ShowMarkdownToDeckModal) {
        <div class="mj-slides-modal-backdrop" data-testid="markdown-to-deck-modal">
          <div class="mj-slides-modal-card wide">
            <h3><i class="fa-solid fa-wand-magic-sparkles"></i> Generate Slide Deck from Markdown Document (§ 5.2)</h3>
            <p>
              Paste or edit a Markdown Document (including <code>#</code> headings, bullet lists, tables,
              <code>&gt; Speaker Notes:</code>, and <code>:::mj-block</code> directives) to convert it into a structured
              16:9 presentation.
            </p>
            <textarea
              class="mj-slides-source-textarea"
              rows="10"
              [(ngModel)]="MarkdownConversionDraft"
              data-testid="markdown-to-deck-textarea"
            ></textarea>
            <div class="mj-slides-modal-actions">
              <button
                type="button"
                class="mj-slides-tool-btn primary"
                (click)="ConvertDraftMarkdownToDeck()"
                data-testid="confirm-markdown-to-deck-btn"
              >
                Convert Document to Slides
              </button>
              <button
                type="button"
                class="mj-slides-tool-btn"
                (click)="ShowMarkdownToDeckModal = false"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      }

      <!-- Universal Embed Picker Modal (+ Embed on Slide Region) -->
      <mj-universal-embed-picker
        [Provider]="Provider"
        [Visible]="ShowUniversalEmbedPicker"
        [ExcludeArtifactIDs]="ChildEmbedAncestorIds"
        Title="Embed Live User View, Component, Query, or Artifact on Slide"
        (EmbedSelected)="OnSlideUniversalEmbedSelected($event)"
        (Cancelled)="ShowUniversalEmbedPicker = false"
      ></mj-universal-embed-picker>

      <!-- P1.2 Guided Cross-Artifact Sheet Chart / Range Picker Modal -->
      @if (ShowSheetEmbedModal) {
        <div class="mj-slides-modal-backdrop" data-testid="slides-sheet-embed-modal">
          <div class="mj-slides-modal-card wide">
            <h3><i class="fa-solid fa-chart-column"></i> Embed Spreadsheet Chart or Range</h3>
            <p>Pick a Spreadsheet workbook, choose a Chart or Cell Range, and optionally pin to its current version.</p>

            <div class="mj-slides-field-stack">
              <label class="mj-slides-inline-select-label">
                <span>Step 1 · Spreadsheet Workbook</span>
                <select
                  class="mj-slides-select"
                  [(ngModel)]="SheetEmbedArtifactID"
                  (ngModelChange)="OnSheetEmbedArtifactSelected($event)"
                  data-testid="slides-sheet-embed-artifact-select"
                >
                  @for (wb of AvailableSpreadsheetArtifacts; track wb.ID) {
                    <option [value]="wb.ID">{{ wb.Name }}</option>
                  }
                </select>
              </label>

              <div class="mj-slides-mode-pills" role="radiogroup" aria-label="Sheet Embed Type">
                <button
                  type="button"
                  class="mj-slides-mode-pill"
                  [class.active]="SheetEmbedMode === 'chart'"
                  data-testid="slides-sheet-embed-mode-chart"
                  (click)="SheetEmbedMode = 'chart'"
                >
                  <i class="fa-solid fa-chart-column"></i> Chart
                </button>
                <button
                  type="button"
                  class="mj-slides-mode-pill"
                  [class.active]="SheetEmbedMode === 'range'"
                  data-testid="slides-sheet-embed-mode-range"
                  (click)="SheetEmbedMode = 'range'"
                >
                  <i class="fa-solid fa-table-cells"></i> Cell Range
                </button>
              </div>

              @if (SheetEmbedWorkbookSheets.length > 0) {
                <label class="mj-slides-inline-select-label">
                  <span>Worksheet</span>
                  <select
                    class="mj-slides-select"
                    [(ngModel)]="SheetEmbedWorksheetName"
                    (ngModelChange)="OnSheetEmbedWorksheetChanged($event)"
                    data-testid="slides-sheet-embed-worksheet-select"
                  >
                    @for (ws of SheetEmbedWorkbookSheets; track ws.SheetID) {
                      <option [value]="ws.SheetID">{{ ws.Name }}</option>
                    }
                  </select>
                </label>
              }

              @if (SheetEmbedMode === 'chart') {
                <label class="mj-slides-inline-select-label">
                  <span>Chart</span>
                  @if (SheetEmbedWorksheetCharts.length > 0) {
                    <select
                      class="mj-slides-select"
                      [(ngModel)]="SheetEmbedChartID"
                      data-testid="slides-sheet-embed-chart-select"
                    >
                      @for (ch of SheetEmbedWorksheetCharts; track ch.ChartID) {
                        <option [value]="ch.ChartID">{{ ch.Title || ch.ChartID }} ({{ ch.ChartType }})</option>
                      }
                    </select>
                  } @else {
                    <input
                      type="text"
                      class="mj-slides-input"
                      [(ngModel)]="SheetEmbedChartID"
                      placeholder="Chart ID (e.g., chart-1)"
                      data-testid="slides-sheet-embed-chart-input"
                    />
                  }
                </label>
              } @else {
                <label class="mj-slides-inline-select-label">
                  <span>Cell Range</span>
                  <input
                    type="text"
                    class="mj-slides-input"
                    [(ngModel)]="SheetEmbedRange"
                    placeholder="A1:D8"
                    data-testid="slides-sheet-embed-range-input"
                  />
                </label>
              }

              <label class="mj-slides-checkbox-label">
                <input
                  type="checkbox"
                  [(ngModel)]="SheetEmbedPinVersion"
                  data-testid="slides-sheet-embed-pin-checkbox"
                />
                <span>
                  Pin to current version
                  @if (SheetEmbedLatestVersionNumber > 0) {
                    (v{{ SheetEmbedLatestVersionNumber }})
                  }
                  instead of tracking latest
                </span>
              </label>
            </div>

            <div class="mj-slides-modal-actions">
              <button
                type="button"
                class="mj-slides-tool-btn primary"
                [disabled]="!SheetEmbedArtifactID"
                (click)="ConfirmSheetEmbedModal()"
                data-testid="slides-sheet-embed-confirm-btn"
              >
                Embed in Slide
              </button>
              <button
                type="button"
                class="mj-slides-tool-btn"
                (click)="ShowSheetEmbedModal = false"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      }

      <!-- Full-Screen Presentation Overlays: Blackout / Whiteout / Laser / Floating Auto-Hide HUD -->
      @if (IsPresentationActive && PresentationOverlayMode !== 'none') {
        <div
          class="mj-slides-stage-overlay"
          [class.blackout]="PresentationOverlayMode === 'blackout'"
          [class.whiteout]="PresentationOverlayMode === 'whiteout'"
          (click)="TogglePresentationOverlay('none')"
          data-testid="present-screen-overlay"
        >
          <span>
            {{ PresentationOverlayMode === 'blackout' ? 'Screen Blacked Out — Press B or Esc to resume' : 'White Screen — Press W or Esc to resume' }}
          </span>
        </div>
      }



      @if (IsPresentationActive) {
        <div
          class="mj-slides-floating-hud"
          [class.visible]="PresentHudVisible"
          (mouseenter)="KeepPresentHudVisible()"
          data-testid="present-floating-hud"
        >
          <button
            type="button"
            class="mj-slides-hud-btn"
            [disabled]="!CanNavigatePrevSlide"
            (click)="PrevSlide()"
            title="Previous (Left Arrow / PageUp)"
            data-testid="hud-prev-btn"
          >
            <i class="fa-solid fa-chevron-left"></i>
          </button>
          <span class="mj-slides-hud-counter" data-testid="hud-slide-counter">
            {{ ActiveSlideIndex + 1 }} / {{ ActiveDeckForDisplay.Slides.length }}
            @if (MaxRevealStepOnDisplayedSlide > 0) {
              <small>· Step {{ CurrentRevealStep }}/{{ MaxRevealStepOnDisplayedSlide }}</small>
            }
          </span>
          <button
            type="button"
            class="mj-slides-hud-btn"
            [disabled]="!CanNavigateNextSlide"
            (click)="NextSlide()"
            title="Next (Right Arrow / Space / PageDown)"
            data-testid="hud-next-btn"
          >
            <i class="fa-solid fa-chevron-right"></i>
          </button>
          <span class="mj-slides-hud-divider"></span>
          <button
            type="button"
            class="mj-slides-hud-btn"
            [class.active]="LaserPointerActive"
            (click)="ToggleLaserPointer()"
            title="Laser Pointer (L)"
            data-testid="hud-laser-btn"
          >
            <i class="fa-solid fa-crosshairs"></i>
          </button>
          <button
            type="button"
            class="mj-slides-hud-btn"
            [class.active]="PresentationOverlayMode === 'blackout'"
            (click)="TogglePresentationOverlay('blackout')"
            title="Blackout (B)"
            data-testid="hud-blackout-btn"
          >
            <i class="fa-solid fa-moon"></i>
          </button>
          <button
            type="button"
            class="mj-slides-hud-btn"
            [class.active]="PresentationOverlayMode === 'whiteout'"
            (click)="TogglePresentationOverlay('whiteout')"
            title="Whiteout (W)"
            data-testid="hud-whiteout-btn"
          >
            <i class="fa-regular fa-square"></i>
          </button>
          <button
            type="button"
            class="mj-slides-hud-btn"
            [class.active]="IsBrowserFullscreen"
            (click)="ToggleBrowserFullscreen()"
            title="Fullscreen (F)"
            data-testid="hud-fullscreen-btn"
          >
            <i class="fa-solid" [ngClass]="IsBrowserFullscreen ? 'fa-compress' : 'fa-expand'"></i>
          </button>
          <button type="button" class="mj-slides-hud-btn" title="Presenter View" data-testid="hud-presenter-btn"
            (click)="EnterPresentationMode(WorkspaceMode === 'present' ? 'presenter' : 'present')"><i class="fa-solid fa-chalkboard-user"></i></button>
          <button type="button" class="mj-slides-hud-btn" title="Audience Window" data-testid="hud-audience-btn"
            (click)="OpenAudienceStageWindow()"><i class="fa-solid fa-up-right-from-square"></i></button>
          <button
            type="button"
            class="mj-slides-hud-btn"
            (click)="ExitPresentationMode()"
            title="Exit Presentation (Esc)"
            data-testid="hud-exit-btn"
          >
            <i class="fa-solid fa-xmark"></i>
          </button>
        </div>
      }

      <mj-context-menu
        [IsOpen]="ContextMenuOpen"
        [AnchorX]="ContextMenuX"
        [AnchorY]="ContextMenuY"
        [Items]="ContextMenuItems"
        [AriaLabel]="ContextMenuAriaLabel"
        [RestoreFocusElement]="ContextMenuRestoreFocusEl"
        (ItemSelected)="OnSlidesContextMenuCommand($event)"
        (Closed)="CloseContextMenu()"
      ></mj-context-menu>

      <mj-artifact-command-palette
        [Open]="ShowCommandPalette"
        Title="Slide Deck Commands"
        Placeholder="Search layouts, themes, transitions, present, export..."
        [Commands]="SlidesCommandPaletteItems"
        (Execute)="ExecuteSlidePaletteCommand($event)"
        (Closed)="ShowCommandPalette = false"
      ></mj-artifact-command-palette>
      }
    </div>
  `,
  styles: [
    `
      :host {
        display: block;
        width: 100%;
        height: 100%;
      }
      .mj-slides-shell {
        display: flex;
        flex-direction: column;
        width: 100%;
        height: 100%;
        container: slides / inline-size;
        min-width: 0; min-height: 0;
        position: relative;
        background: var(--mj-bg-surface);
        color: var(--mj-text-primary);
        font-family: var(--mj-font-family, Inter, system-ui, sans-serif);
      }
      .mj-slides-shell.mj-slides-fullscreen {
        position: fixed;
        inset: 0;
        z-index: 9999;
        background: var(--mj-bg-page);
      }
      .mj-slides-stage-overlay {
        position: fixed;
        inset: 0;
        z-index: 10020;
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 13px;
        cursor: pointer;
      }
      .mj-slides-stage-overlay.blackout {
        background: var(--mj-text-primary);
        color: var(--mj-bg-surface);
      }
      .mj-slides-stage-overlay.whiteout {
        background: var(--mj-bg-surface);
        color: var(--mj-text-primary);
      }
      .mj-slides-laser-dot {
        position: absolute;
        width: 14px;
        height: 14px;
        border-radius: 50%;
        background: var(--mj-status-error);
        box-shadow: 0 0 0 4px color-mix(in srgb, var(--mj-status-error) 32%, transparent), 0 0 18px 4px var(--mj-status-error);
        transform: translate(-50%, -50%);
        pointer-events: none;
        z-index: 10030;
      }
      .mj-slides-floating-hud {
        position: fixed;
        bottom: 20px;
        left: 50%;
        transform: translateX(-50%) translateY(10px);
        z-index: 10025;
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 6px 12px;
        border-radius: 999px;
        background: var(--mj-bg-surface-elevated);
        backdrop-filter: blur(12px);
        border: 1px solid var(--mj-border-default);
        color: var(--mj-text-primary);
        box-shadow: var(--mj-shadow-lg);
        opacity: 0;
        pointer-events: none;
        transition: opacity 0.2s ease, transform 0.2s ease;
      }
      .mj-slides-floating-hud.visible {
        opacity: 1;
        pointer-events: auto;
        transform: translateX(-50%) translateY(0);
      }
      .mj-slides-hud-btn {
        border: none;
        background: transparent;
        color: var(--mj-text-secondary);
        width: 28px;
        height: 28px;
        border-radius: 50%;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
      }
      .mj-slides-hud-btn:hover:not(:disabled),
      .mj-slides-hud-btn.active {
        background: var(--mj-border-default);
        color: var(--mj-bg-surface);
      }
      .mj-slides-hud-btn:disabled {
        opacity: 0.35;
        cursor: not-allowed;
      }
      .mj-slides-hud-counter {
        font-size: 12px;
        font-weight: 600;
        padding: 0 6px;
        font-variant-numeric: tabular-nums;
      }
      .mj-slides-hud-divider {
        width: 1px;
        height: 16px;
        background: var(--mj-border-default);
      }
      .mj-slides-polish-btn {
        background: linear-gradient(135deg, color-mix(in srgb, var(--mj-brand-primary) 14%, transparent), color-mix(in srgb, var(--mj-brand-accent, var(--mj-brand-primary)) 12%, transparent));
        border-color: color-mix(in srgb, var(--mj-brand-primary) 45%, transparent);
        color: var(--mj-brand-primary);
      }
      .mj-slides-toolbar {
        display: flex;
        flex-wrap: nowrap;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        min-height: 40px;
        padding: 4px 10px;
        background: var(--mj-bg-surface);
        border-bottom: 1px solid var(--mj-border-default);
        overflow-x: auto;
        scrollbar-width: none;
      }
      .mj-slides-toolbar::-webkit-scrollbar {
        display: none;
      }
      .mj-slides-toolbar-group {
        display: flex;
        align-items: center;
        flex-wrap: nowrap;
        gap: 5px;
        flex-shrink: 0;
      }
      .mj-slides-toolbar-right {
        margin-left: auto;
      }
      .mj-slides-save-quiet {
        border-color: transparent;
        background: transparent;
        color: var(--mj-text-muted);
      }
      .mj-slides-save-quiet:hover:not(:disabled) {
        background: var(--mj-bg-surface-hover);
        color: var(--mj-text-primary);
      }
      .mj-slides-saved-dot {
        width: 7px;
        height: 7px;
        border-radius: 50%;
        background: var(--mj-status-success);
        display: inline-block;
      }
      .mj-slides-ai-pill {
        background: color-mix(in srgb, var(--mj-text-violet) 10%, var(--mj-bg-surface));
        border-color: color-mix(in srgb, var(--mj-text-violet) 28%, transparent);
        color: var(--mj-text-violet);
      }
      .mj-slides-cmdk-btn {
        padding: 3px 7px;
        background: var(--mj-bg-surface-sunken);
      }
      .mj-slides-kbd-tag {
        font-size: 10px;
        font-weight: 700;
        color: var(--mj-text-muted);
      }
      .mj-slides-count-badge {
        font-size: 10px;
        font-weight: 700;
        padding: 1px 5px;
        border-radius: 999px;
        background: var(--mj-brand-primary);
        color: var(--mj-brand-on-primary);
      }
      .mj-slides-collab-pill--compact {
        padding: 4px 7px;
      }
      .mj-slides-floating-design-wrap {
        position: relative;
        display: flex;
        flex-direction: column;
        align-items: center;
        margin: 0 0 8px;
        z-index: 5;
      }
      .mj-slides-floating-pill {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 4px 6px;
        border-radius: 999px;
        background: var(--mj-bg-surface-elevated);
        border: 1px solid var(--mj-border-strong);
        box-shadow: var(--mj-shadow-lg);
      }
      .mj-slides-pill-btn {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        height: 26px;
        padding: 0 9px;
        border: none;
        border-radius: 999px;
        background: transparent;
        color: var(--mj-text-primary);
        font-size: 11.5px;
        font-weight: 600;
        cursor: pointer;
        white-space: nowrap;
      }
      .mj-slides-pill-btn:hover:not(:disabled),
      .mj-slides-pill-btn.active {
        background: var(--mj-bg-surface-hover);
      }
      .mj-slides-pill-btn.polish {
        color: var(--mj-text-violet);
        background: color-mix(in srgb, var(--mj-text-violet) 10%, transparent);
      }
      .mj-slides-pill-btn:disabled {
        opacity: 0.45;
        cursor: not-allowed;
      }
      .mj-slides-pill-sep {
        width: 1px;
        height: 16px;
        background: var(--mj-border-default);
        margin: 0 2px;
      }
      .mj-slides-design-popover {
        width: min(380px, 92vw);
        margin-bottom: 8px;
        padding: 10px;
        border-radius: 12px;
        background: var(--mj-bg-surface-elevated);
        border: 1px solid var(--mj-border-default);
        box-shadow: var(--mj-shadow-lg);
      }
      .mj-slides-design-popover-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        font-size: 11px;
        font-weight: 700;
        text-transform: uppercase;
        letter-spacing: 0.05em;
        color: var(--mj-text-muted);
        margin-bottom: 8px;
      }
      .mj-slides-design-grid {
        display: grid;
        grid-template-columns: repeat(3, 1fr);
        gap: 5px;
      }
      .mj-slides-design-chip {
        padding: 6px 7px;
        border-radius: 7px;
        border: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface);
        color: var(--mj-text-primary);
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
        text-align: center;
      }
      .mj-slides-design-chip.active {
        border-color: var(--mj-brand-primary);
        background: color-mix(in srgb, var(--mj-brand-primary) 10%, var(--mj-bg-surface));
        color: var(--mj-brand-primary);
      }
      .mj-slides-design-section-label {
        font-size: 10.5px;
        font-weight: 700;
        text-transform: uppercase;
        letter-spacing: 0.05em;
        color: var(--mj-text-muted);
        margin: 10px 0 6px;
      }
      .mj-slides-design-swatches {
        display: flex;
        flex-wrap: wrap;
        gap: 5px;
      }
      .mj-slides-design-swatch {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        padding: 4px 8px;
        border-radius: 999px;
        border: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface);
        color: var(--mj-text-primary);
        font-size: 11px;
        font-weight: 500;
        cursor: pointer;
      }
      .mj-slides-design-swatch.active {
        border-color: var(--mj-brand-primary);
        color: var(--mj-brand-primary);
        font-weight: 600;
      }
      .mj-slides-swatch-dot {
        width: 10px;
        height: 10px;
        border-radius: 50%;
      }

      .mj-slides-undo-group {
        display: inline-flex;
        align-items: center;
        gap: 2px;
        padding: 2px;
        background: var(--mj-bg-surface);
        border: 1px solid var(--mj-border-subtle);
        border-radius: 6px;
      }

      .mj-slides-tool-btn--icon {
        padding: 4px 8px;
      }

      .mj-slides-active-mode-chip {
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

      .mj-slides-more-anchor {
        position: relative;
        display: inline-flex;
      }

      .mj-slides-more-menu {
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

      .mj-slides-more-menu-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 4px 6px 8px;
        border-bottom: 1px solid var(--mj-border-subtle);
        margin-bottom: 6px;
      }

      .mj-slides-more-menu-title {
        display: block;
        font-size: 12px;
        font-weight: 700;
        color: var(--mj-text-primary);
      }

      .mj-slides-more-menu-hint {
        display: block;
        font-size: 11px;
        color: var(--mj-text-muted);
      }

      .mj-slides-more-reset-btn {
        font-size: 11px;
        font-weight: 600;
        color: var(--mj-brand-primary);
        background: transparent;
        border: none;
        cursor: pointer;
        padding: 3px 6px;
        border-radius: 4px;
      }

      .mj-slides-more-reset-btn:hover {
        background: var(--mj-brand-primary-subtle);
      }

      .mj-slides-more-section {
        margin-bottom: 8px;
      }

      .mj-slides-more-section-label {
        font-size: 10px;
        font-weight: 700;
        text-transform: uppercase;
        letter-spacing: 0.05em;
        color: var(--mj-text-muted);
        padding: 4px 6px;
      }

      .mj-slides-more-row {
        display: flex;
        align-items: center;
        gap: 4px;
      }

      .mj-slides-more-action {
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

      .mj-slides-more-action:hover:not(:disabled),
      .mj-slides-more-action.active {
        background: var(--mj-bg-surface-hover);
      }

      .mj-slides-more-action:disabled {
        opacity: 0.45;
        cursor: not-allowed;
      }

      .mj-slides-more-action-text {
        display: flex;
        flex-direction: column;
        min-width: 0;
      }

      .mj-slides-more-action-label {
        font-size: 12px;
        font-weight: 600;
      }

      .mj-slides-more-action-desc {
        font-size: 11px;
        color: var(--mj-text-muted);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }

      .mj-slides-pin-btn {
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

      .mj-slides-pin-btn.pinned {
        color: var(--mj-brand-primary);
        background: var(--mj-brand-primary-subtle);
      }

      .mj-slides-pin-btn:disabled {
        opacity: 0.35;
        cursor: not-allowed;
      }
      .mj-slides-mode-pills {
        display: inline-flex;
        background: var(--mj-bg-surface-sunken);
        border-radius: 6px;
        padding: 2px;
        border: 1px solid var(--mj-border-subtle);
      }
      .mj-slides-mode-pill {
        border: none;
        background: transparent;
        color: var(--mj-text-secondary);
        font-size: 12px;
        font-weight: 500;
        padding: 5px 10px;
        border-radius: 4px;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        gap: 5px;
      }
      .mj-slides-mode-pill.active {
        background: var(--mj-bg-surface-card);
        color: var(--mj-brand-primary);
        box-shadow: var(--mj-shadow-sm);
      }
      .mj-slides-tool-btn {
        border: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface);
        color: var(--mj-text-primary);
        font-size: 12px;
        font-weight: 500;
        padding: 5px 10px;
        border-radius: 6px;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        gap: 6px;
      }
      .mj-slides-tool-btn.primary {
        background: var(--mj-brand-primary);
        color: var(--mj-text-inverse);
        border-color: var(--mj-brand-primary);
      }
      .mj-slides-tool-btn.active {
        border-color: var(--mj-brand-primary);
        color: var(--mj-brand-primary);
      }
      .mj-slides-tool-btn.full-width {
        width: 100%;
        justify-content: center;
      }
      .mj-slides-inline-select-label {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        font-size: 12px;
        color: var(--mj-text-secondary);
      }
      .mj-slides-select,
      .mj-slides-mini-select,
      .mj-slides-input {
        border: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface);
        color: var(--mj-text-primary);
        border-radius: 6px;
        padding: 4px 8px;
        font-size: 12px;
      }
      .mj-slides-collab-pill {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        font-size: 11px;
        font-weight: 600;
        padding: 4px 10px;
        border-radius: 999px;
        background: var(--mj-bg-surface-sunken);
        border: 1px solid var(--mj-border-default);
      }
      .mj-slides-status-dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: var(--mj-status-success);
      }
      .mj-slides-collab-pill[data-status='readonly'] .mj-slides-status-dot {
        background: var(--mj-status-warning);
      }
      .mj-slides-collab-pill[data-status='revoked'] .mj-slides-status-dot {
        background: var(--mj-status-error);
      }
      .mj-slides-collab-pill[data-status='error'] {
        background: var(--mj-status-error-bg);
        border-color: var(--mj-status-error-border);
        color: var(--mj-status-error-text);
      }
      .mj-slides-collab-pill[data-status='error'] .mj-slides-status-dot {
        background: var(--mj-status-error);
      }
      .mj-slides-collab-retry-btn {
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
      .mj-slides-collab-retry-btn:hover {
        background: var(--mj-bg-surface-hover);
      }
      .mj-slides-collaborators {
        display: inline-flex;
        align-items: center;
        gap: 4px;
      }
      .mj-slides-peer-avatar {
        width: 24px;
        height: 24px;
        border-radius: 50%;
        background: var(--mj-brand-primary);
        color: var(--mj-text-inverse);
        font-size: 10px;
        font-weight: 700;
        display: inline-flex;
        align-items: center;
        justify-content: center;
      }
      .mj-slides-presentation-banner {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 8px 16px;
        background: var(--mj-bg-surface-sunken);
        border-bottom: 1px solid var(--mj-border-default);
        font-size: 12px;
      }
      .mj-slides-presentation-banner--readonly {
        background: var(--mj-bg-surface-sunken);
        color: var(--mj-text-secondary);
      }
      .mj-slides-presentation-banner--warning {
        background: var(--mj-bg-surface-sunken);
        color: var(--mj-status-warning-text);
        border-bottom-color: var(--mj-status-warning-text);
      }
      .mj-slides-presentation-banner-info,
      .mj-slides-presentation-banner-actions {
        display: flex;
        align-items: center;
        gap: 10px;
      }
      .mj-slides-workspace-body {
        flex: 1;
        display: flex;
        min-height: 0;
        overflow: hidden;
      }
      .mj-slides-filmstrip {
        width: 224px;
        min-width: 224px;
        border-right: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface-sunken);
        display: flex;
        flex-direction: column;
        overflow-y: auto;
      }
      .mj-slides-filmstrip-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 10px 12px;
        font-size: 12px;
        font-weight: 600;
        border-bottom: 1px solid var(--mj-border-subtle);
      }
      .mj-slides-filmstrip-list {
        padding: 10px;
        display: flex;
        flex-direction: column;
        gap: 10px;
      }
      .mj-slides-thumbnail-card {
        border: 2px solid var(--mj-border-default);
        border-radius: 8px;
        background: var(--mj-bg-surface-card);
        padding: 8px;
        cursor: pointer;
        transition: border-color 0.15s ease;
      }
      .mj-slides-thumbnail-card.active {
        border-color: var(--mj-brand-primary);
        box-shadow: var(--mj-shadow-sm);
      }
      .mj-slides-thumbnail-card.hidden-slide {
        opacity: 0.62;
        border-style: dashed;
      }
      .mj-slides-thumb-hidden-badge {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 10px;
        padding: 1px 5px;
        border-radius: 4px;
        background: var(--mj-bg-surface-sunken);
        color: var(--mj-text-muted);
      }
      .mj-slides-thumbnail-card.dragging {
        opacity: 0.45;
      }
      .mj-slides-thumbnail-card.drag-over {
        border-color: var(--mj-brand-primary);
        box-shadow: 0 -3px 0 0 var(--mj-brand-primary);
      }
      .mj-slides-thumbnail-top {
        display: flex;
        align-items: center;
        justify-content: space-between;
        font-size: 11px;
        margin-bottom: 6px;
      }
      .mj-slides-thumb-number {
        font-weight: 700;
        color: var(--mj-brand-primary);
      }
      /* The scene is inert and offscreen pages may have no artwork mounted. */
      .mj-slides-thumb-title {
        position: absolute; width: 1px; height: 1px; overflow: hidden;
        white-space: nowrap; clip-path: inset(50%);
      }
      .mj-slides-thumb-layout {
        font-size: 10px;
        color: var(--mj-text-muted);
      }
      .mj-slides-thumb-reorder {
        display: inline-flex;
        gap: 2px;
      }
      .mj-slides-icon-btn {
        border: none;
        background: transparent;
        color: var(--mj-text-secondary);
        cursor: pointer;
        padding: 2px 4px;
        font-size: 11px;
      }
      .mj-slides-mini-tag {
        display: inline-flex;
        align-items: center;
        gap: 3px;
        font-size: 9px;
        padding: 1px 5px;
        border-radius: 4px;
        background: var(--mj-bg-surface-sunken);
        color: var(--mj-brand-primary);
      }
      .mj-slides-center-stage {
        flex: 1; min-width: 0; min-height: 0; display: flex; flex-direction: column;
        overflow: auto; background: var(--mj-bg-page);
      }
      .mj-slides-stage-layout {
        display: grid; grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(0, 1fr);
        flex: 1; min-height: 0;
      }
      .mj-slides-stage-layout.presenter-split {
        grid-template-columns: minmax(0, 2fr) minmax(0, 1fr);
        gap: 16px; padding: 16px;
      }
      .mj-slides-canvas-wrapper {
        display: grid; grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(0, 1fr);
        min-height: 0; position: relative;
      }
      .mj-stage-slot {
        display: flex; align-items: center; justify-content: center; position: relative;
        min-width: 0; min-height: 0; padding: 16px 24px; overflow: clip;
        background: radial-gradient(var(--mj-border-subtle) 0.7px, transparent 1px) center/16px 16px;
      }
      .mj-stage-slot > mj-artifact-agent-region-indicator { position: absolute; inset: 8px auto auto 8px; z-index: 2; }
      .mj-stage-viewport {
        overflow: clip !important; isolation: isolate; contain: layout paint; flex: none;
        position: relative; box-shadow: var(--mj-shadow-lg);
      }
      .mj-stage-canvas { position: absolute; inset: 0 auto auto 0; transform-origin: top left; }
      .mj-stage-motion, .mj-slide-canvas-stage { width: 100%; height: 100%; }
      .mj-slides-fullscreen .mj-stage-slot { padding: 0; background: var(--mj-bg-surface-sunken); }
      .mj-present .mj-stage-viewport { box-shadow: none; }
      .mj-slide-scene .mj-slide-region-card { overflow: visible; }
      .mj-region-content { height: 100%; overflow: clip; }
      .mj-slide-region-card.mj-slide-region--unrevealed { visibility: hidden; }
      .mj-slide-region-card.mj-slide-region--agent-active { box-shadow: 0 0 0 2px var(--mj-brand-primary); }
      .mj-slide-region-card:focus-within, .mj-slide-region-card:hover { z-index: 3; }
      .mj-slide-region-card:has(.mj-slide-region-toolbar):is(:hover,:focus-within) {
        outline: 2px solid var(--mj-brand-primary); outline-offset: 2px;
      }
      .mj-slide-region-toolbar, .mj-slide-live-block-header, .mj-slide-block-provenance {
        position: absolute; z-index: 5; left: 0; bottom: 100%; padding: 6px;
        background: var(--mj-bg-surface-elevated); color: var(--mj-text-primary);
        box-shadow: var(--mj-shadow-md); border-radius: 8px; width: max-content;
        max-width: 100%; overflow-x: auto; opacity: 0; pointer-events: none;
        transition: opacity .14s; font: 500 13px/1.3 var(--mj-font-family, system-ui);
      }
      .mj-slide-region-toolbar.mj-inside, .mj-slide-live-block-header { bottom: auto; top: 0; }
      .mj-slide-region-toolbar.mj-anchor-end { left: auto; right: 0; }
      .mj-slide-region-actions { display: flex; align-items: center; gap: 5px; white-space: nowrap; }
      .mj-slide-region-actions :is(button,select) { flex: none; min-height: 30px; }
      .mj-slide-region-toolbar { max-width: min(640px, 150%); }
      .mj-slide-region-card:is(:hover,:focus-within) :is(.mj-slide-region-toolbar,.mj-slide-live-block-header,.mj-slide-block-provenance) {
        opacity: 1; pointer-events: auto;
      }
      .mj-slide-scene:not([data-mode="edit"]) :is(.mj-slide-live-block-header,.mj-slide-block-provenance) { display: none; }
      .mj-slide-scene .mj-slide-block-provenance { bottom: 0; }
      .mj-slide-scene.mj-hero .mj-kicker { color: var(--ink); }
      .mj-slide-scene .mj-scrim, .mj-slide-scene.mj-bleed .mj-decorations { pointer-events: none; }
      .mj-slide-scene.mj-bleed .mj-slide-region-card { z-index: -1; }
      .mj-slide-scene .mj-value.mj-slide-big-number-value { font-size: max(30px, calc(var(--value-size) * var(--fit,1))); }
      .mj-slide-scene .mj-empty-heading, .mj-slide-scene .mj-empty-subtitle {
        position: absolute; top: 6px; left: 28%; width: 42%; visibility: hidden;
        padding: 4px; text-align: center; z-index: 4; background: var(--paper);
      }
      .mj-slide-scene .mj-empty-subtitle { left: 34%; width: 32%; }
      .mj-slide-scene:focus-within :is(.mj-empty-heading,.mj-empty-subtitle),
      .mj-slide-scene:hover :is(.mj-empty-heading,.mj-empty-subtitle) { visibility: visible; }
      .mj-slide-scene .mj-empty-heading + .mj-empty-subtitle { top: 50px; }
      .mj-slide-scene [contenteditable=true]:focus-visible {
        outline: 2px solid var(--mj-brand-primary); outline-offset: -2px;
      }
      .mj-slide-scene .mj-slide-richtext-region { min-height: 1.5em; }
      .mj-slide-scene :is(.mj-headline,.mj-region-content):has(.mj-slide-redline-meta-bar) {
        overflow: auto; background: var(--mj-bg-surface); color: var(--mj-text-primary);
      }
      .mj-slide-scene .mj-slide-suggest-composer {
        position: absolute; z-index: 6; inset: auto 0 0; max-height: 420px; overflow: auto;
        background: var(--mj-bg-surface-elevated); color: var(--mj-text-primary); box-shadow: var(--mj-shadow-lg);
      }
      .mj-telemetry, .mj-repair-bar {
        display: flex; align-items: center; gap: 8px; padding: 7px 14px;
        background: var(--mj-bg-surface); border-top: 1px solid var(--mj-border-subtle);
        color: var(--mj-text-secondary); font-size: 11px; white-space: nowrap;
        overflow-x: auto; font-variant-numeric: tabular-nums;
      }
      .mj-telemetry > span { padding: 3px 7px; border-radius: 6px; background: var(--mj-bg-surface-sunken); }
      .mj-telemetry > button:last-child { margin-left: auto; }
      .mj-fit-status { color: var(--mj-status-success-text); font-weight: 600; }
      .mj-fit-status.risk, .mj-repair-bar { color: var(--mj-status-warning-text); }
      .mj-repair-bar button:has(small) { display: inline-flex; align-items: baseline; gap: 6px; max-width: 300px; white-space: nowrap; overflow: hidden; }
      .mj-repair-bar small { font-size: 10.5px; font-weight: normal; color: var(--mj-text-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 170px; }
      .mj-repair-bar { justify-content: safe center; background: color-mix(in srgb,var(--mj-status-warning) 7%,var(--mj-bg-surface)); }
      .mj-slides-presenter-cockpit { min-width: 0; min-height: 0; overflow: auto; }
      .mj-presenter-next-preview { display: grid; gap: 8px; font-size: 13px; }
      .mj-slides-floating-design-wrap { grid-row: 2; margin: 0 0 8px; min-width: 0; }
      .mj-slides-floating-pill { max-width: 100%; overflow-x: auto; white-space: nowrap; }
      .mj-slides-design-popover { position: absolute; bottom: 100%; max-height: 44vh; overflow: auto; }
      .mj-slides-notes { max-height: 22vh; overflow: auto; box-sizing: border-box; }
      .mj-slides-notes textarea { box-sizing: border-box; }
      .mj-slides-workspace-body { position: relative; min-width: 0; }
      .mj-slides-thumbnail-preview { width: 184px; margin: auto; position: relative; }
      .mj-slides-thumb-badges { position: absolute; bottom: 3px; right: 3px; display: flex; gap: 3px; }
      .mj-slides-filmstrip { scrollbar-width: thin; box-sizing: border-box; }
      .mj-slides-filmstrip-list { align-items: center; }
      .mj-slides-thumbnail-card:focus-visible { outline: 2px solid var(--mj-brand-primary); outline-offset: 2px; }
      @container slides (max-width: 900px) {
        .mj-slides-workspace-body { flex-direction: column; }
        .mj-stage-slot { padding: 12px 16px; }
        .mj-slides-shell .mj-slides-filmstrip {
          order: 2; flex: none; width: 100%; min-width: 0; overflow: auto hidden;
          border-top: 1px solid var(--mj-border-default); border-right: 0;
        }
        .mj-slides-filmstrip .mj-slides-filmstrip-list {
          flex-direction: row; padding: 6px 12px; gap: 8px; width: max-content;
        }
        .mj-slides-filmstrip .mj-slides-thumbnail-card { padding: 3px; flex: none; position: relative; }
        .mj-slides-filmstrip .mj-slides-thumbnail-top {
          position: absolute; z-index: 1; inset: 4px 4px auto; margin: 0;
        }
        .mj-slides-filmstrip .mj-slides-thumb-number {
          background: var(--mj-bg-surface); padding: 1px 4px; border-radius: 4px; font-size: 10px;
        }
        .mj-slides-filmstrip :is(.mj-slides-filmstrip-header,.mj-slides-thumb-layout,.mj-slides-thumb-title),
        .mj-slides-notes .mj-slides-muted-hint { display: none; }
        .mj-slides-thumbnail-preview { width: 96px; }
        .mj-slides-filmstrip .mj-slides-thumb-reorder { margin-left: auto; background: var(--mj-bg-surface); border-radius: 4px; opacity: 0; transition: opacity 140ms ease; }
        .mj-slides-filmstrip .mj-slides-thumbnail-card:is(:hover,:focus-within) .mj-slides-thumb-reorder { opacity: 1; }
        .mj-slides-filmstrip .mj-slides-thumb-reorder button { width: 22px; height: 22px; }
        .mj-telemetry .mj-telemetry-hide-narrow { display: none; }
        .mj-slides-toolbar { gap: 4px; padding: 6px 8px; }
        .mj-slides-toolbar-left, .mj-slides-toolbar-right { gap: 4px; }
        .mj-slides-tool-btn { padding: 4px 8px; font-size: 11.5px; }
        .mj-slides-workspace-body .mj-slides-right-drawer {
          position: absolute; inset: 0 0 0 auto; width: min(360px,100%); min-width: 0;
          box-sizing: border-box; z-index: 30; box-shadow: var(--mj-shadow-lg);
        }
        .mj-slides-shell .mj-slides-floating-design-wrap { z-index: 5; }
        .mj-slides-shell .mj-slides-speaker-notes-bar { padding: 6px 10px; }
        .mj-slides-notes .mj-slides-speaker-notes-input { min-height: 36px; }
        .mj-telemetry { gap: 4px; padding: 5px 8px; }
      }
      .mj-slides-mini-btn {
        border: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface-card);
        color: var(--mj-text-primary);
        font-size: 11px;
        padding: 2px 7px;
        border-radius: 4px;
        cursor: pointer;
      }
      .mj-slides-mini-btn.active {
        background: var(--mj-brand-primary);
        color: var(--mj-text-inverse);
        border-color: var(--mj-brand-primary);
      }
      .mj-slide-block-flow { display: flex; flex-direction: column; gap: 8px; height: 100%; }
      .mj-slide-block-flow > .deck-markdown { flex: none; }
      .mj-slide-block-flow > .mj-slide-live-block-box { flex: 1 1 0; min-height: 0; }
      .mj-slide-live-block-box {
        display: flex;
        flex-direction: column;
        gap: 8px;
        height: 100%;
      }
      .mj-slide-live-block-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        flex-wrap: wrap;
        gap: 6px;
        font-size: 12px;
      }
      .mj-slide-live-block-title {
        display: inline-flex;
        align-items: center;
        gap: 6px;
      }
      .mj-slide-block-mode-pill {
        font-size: 10px;
        padding: 2px 7px;
        border-radius: 999px;
        background: var(--mj-bg-surface-sunken);
        color: var(--mj-status-success-text);
      }
      .mj-slide-block-mode-pill[data-mode='Frozen'] {
        color: var(--mj-brand-primary);
      }
      .mj-slide-ole-viewer-container {
        min-height: 0; height: 100%;
        border: 1px solid var(--mj-border-default);
        border-radius: 8px;
        overflow: hidden;
        background: var(--mj-bg-surface-card);
      }
      .mj-slide-live-block-box:not([data-chrome='full']) .mj-slide-ole-viewer-container {
        border: 0;
        border-radius: 0;
        background: transparent;
      }
      .mj-slide-artifact-strip {
        display: flex;
        align-items: center;
        gap: 8px;
        color: var(--mj-text-primary);
        background: var(--mj-bg-surface);
        padding: 4px 8px;
        font-size: 13px;
      }
      .mj-slide-artifact-strip span {
        background: var(--mj-bg-surface-sunken);
        border-radius: 4px;
        padding: 2px 4px;
      }
      .mj-slide-prepared {
        display: flex;
        flex: 1;
        align-items: center;
        justify-content: center;
        min-height: 0;
      }
      .mj-slide-prepared :is(video,audio,img) {
        display: block;
        width: 100%;
        max-height: 100%;
        object-fit: contain;
      }
      .mj-slide-embed-settings {
        display: grid;
        gap: 12px;
        padding: 12px;
        margin-bottom: 16px;
        border: 1px solid var(--mj-border-default);
        border-radius: 8px;
        color: var(--mj-text-primary);
      }
      .mj-slide-embed-settings span { color: var(--mj-text-secondary); }
      .mj-slide-embed-settings select { display: block; width: 100%; margin-top: 6px; }
      .mj-slides-speaker-notes-bar {
        width: 100%;
        margin: 0 auto;
        background: var(--mj-bg-surface-card);
        border: 1px solid var(--mj-border-default);
        border-radius: 10px;
        padding: 10px 14px;
      }
      .mj-slides-speaker-notes-header {
        display: flex;
        justify-content: space-between;
        font-size: 12px;
        font-weight: 600;
        margin-bottom: 6px;
      }
      .mj-slides-muted-hint {
        font-size: 11px;
        font-weight: 400;
        color: var(--mj-text-muted);
      }
      .mj-slides-speaker-notes-input {
        width: 100%;
        min-height: 58px;
        border: 1px solid var(--mj-border-subtle);
        border-radius: 6px;
        background: var(--mj-bg-surface);
        color: var(--mj-text-primary);
        padding: 6px 10px;
        font-size: 12px;
        resize: vertical;
      }
      .mj-slides-presenter-cockpit {
        display: flex;
        flex-direction: column;
        gap: 14px;
        background: var(--mj-bg-surface-card);
        border: 1px solid var(--mj-border-default);
        border-radius: 12px;
        padding: 16px;
      }
      .mj-presenter-timer-card,
      .mj-presenter-next-card,
      .mj-presenter-notes-card {
        border: 1px solid var(--mj-border-subtle);
        border-radius: 8px;
        padding: 12px;
        background: var(--mj-bg-surface);
      }
      .mj-presenter-timer-card {
        display: flex;
        align-items: center;
        justify-content: space-between;
      }
      .mj-presenter-card-label {
        font-size: 11px;
        font-weight: 700;
        text-transform: uppercase;
        color: var(--mj-text-muted);
        margin-bottom: 4px;
      }
      .mj-presenter-timer-digits {
        font-size: 24px;
        font-weight: 800;
        font-family: monospace;
      }
      .mj-presenter-live-frozen-pill {
        font-size: 11px;
        font-weight: 600;
        padding: 4px 8px;
        border-radius: 999px;
        background: var(--mj-bg-surface-sunken);
        color: var(--mj-brand-primary);
      }
      .mj-presenter-notes-body {
        font-size: 14px;
        line-height: 1.6;
        white-space: pre-wrap;
      }
      .mj-slides-right-drawer {
        width: 320px;
        min-width: 320px;
        border-left: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface-card);
        padding: 14px;
        overflow-y: auto;
      }
      .mj-slides-drawer-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        margin-bottom: 12px;
        font-size: 13px;
      }
      .mj-slides-drawer-subtitle {
        font-size: 11px;
        font-weight: 700;
        text-transform: uppercase;
        color: var(--mj-text-muted);
        margin: 12px 0 8px;
      }
      .mj-slides-theme-preset-list,
      .mj-slides-brand-seed-form,
      .mj-slides-thread-list {
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .mj-slides-theme-preset-btn {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 8px 10px;
        border: 1px solid var(--mj-border-default);
        border-radius: 6px;
        background: var(--mj-bg-surface);
        color: var(--mj-text-primary);
        cursor: pointer;
        font-size: 12px;
      }
      .mj-slides-theme-preset-btn.active {
        border-color: var(--mj-brand-primary);
        font-weight: 600;
      }
      .mj-slides-theme-swatches {
        display: inline-flex;
        gap: 4px;
      }
      .mj-slides-swatch {
        width: 14px;
        height: 14px;
        border-radius: 50%;
        border: 1px solid var(--mj-border-default);
      }
      .mj-slides-field {
        display: flex;
        flex-direction: column;
        gap: 4px;
        font-size: 11px;
      }
      .mj-slides-new-comment-box {
        display: flex;
        flex-direction: column;
        gap: 8px;
        margin-bottom: 14px;
        padding-bottom: 12px;
        border-bottom: 1px solid var(--mj-border-subtle);
      }
      .mj-slides-comment-target-pill {
        font-size: 11px;
        color: var(--mj-text-secondary);
      }
      .mj-slides-thread-card {
        border: 1px solid var(--mj-border-default);
        border-radius: 8px;
        padding: 10px;
        background: var(--mj-bg-surface);
        font-size: 12px;
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .mj-slides-thread-header {
        display: flex;
        justify-content: space-between;
        font-size: 11px;
        color: var(--mj-text-secondary);
      }
      .mj-slides-thread-msg[data-role='Agent'] {
        padding: 6px 8px;
        border-radius: 6px;
        background: var(--mj-bg-surface-sunken);
        border-left: 3px solid var(--mj-brand-primary);
      }
      .mj-slides-source-panel,
      .mj-slides-diff-panel {
        width: 100%;
        margin: 0 auto;
        background: var(--mj-bg-surface-card);
        border: 1px solid var(--mj-border-default);
        border-radius: 10px;
        padding: 14px;
        display: flex;
        flex-direction: column;
        gap: 10px;
      }
      .mj-slides-source-header,
      .mj-slides-diff-header {
        display: flex;
        justify-content: space-between;
        align-items: center;
      }
      .mj-slides-source-textarea {
        width: 100%;
        min-height: 360px;
        font-family: monospace;
        font-size: 12px;
        padding: 10px;
        border: 1px solid var(--mj-border-default);
        border-radius: 6px;
        background: var(--mj-bg-surface);
        color: var(--mj-text-primary);
      }
      .mj-slides-diff-line {
        display: flex;
        font-family: monospace;
        font-size: 12px;
        padding: 2px 6px;
      }
      .mj-slides-diff-line[data-diff-type='added'] {
        background: var(--mj-bg-surface-sunken);
        color: var(--mj-status-success-text);
      }
      .mj-slides-diff-line[data-diff-type='removed'] {
        background: var(--mj-bg-surface-sunken);
        color: var(--mj-status-error);
      }
      .mj-slides-diff-gutter {
        width: 36px;
        color: var(--mj-text-muted);
      }
      .mj-slides-diff-marker {
        width: 18px;
        font-weight: 700;
      }
      .mj-slides-modal-backdrop {
        position: fixed;
        inset: 0;
        z-index: 10000;
        background: color-mix(in srgb, var(--mj-text-primary) 55%, transparent);
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 20px;
      }
      .mj-slides-modal-card {
        max-width: 520px;
        width: 100%;
        background: var(--mj-bg-surface-card);
        color: var(--mj-text-primary);
        border: 1px solid var(--mj-border-default);
        border-radius: 12px;
        padding: 20px;
        box-shadow: var(--mj-shadow-lg);
      }
      .mj-slides-modal-card.wide {
        max-width: 720px;
      }
      .mj-slides-modal-actions {
        display: flex;
        justify-content: flex-end;
        gap: 10px;
        margin-top: 16px;
      }
      .mj-slides-badge {
        font-size: 10px;
        font-weight: 600;
        padding: 2px 6px;
        border-radius: 4px;
        background: var(--mj-bg-surface-sunken);
        color: var(--mj-text-secondary);
      }
      .mj-slides-syncing-pill {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 1px 6px;
        border-radius: 999px;
        font-size: 10px;
        font-weight: 600;
        background: color-mix(in srgb, var(--mj-brand-primary) 16%, transparent);
        color: var(--mj-brand-primary);
      }
      .mj-slides-region-pill-count {
        margin-left: 3px;
        padding: 0 5px;
        border-radius: 999px;
        font-size: 10px;
        font-weight: 700;
        background: var(--mj-brand-primary);
        color: var(--mj-text-inverse);
      }
      .mj-slide-title-editable[contenteditable=true][data-placeholder]:empty::before,
      .mj-slide-subtitle-editable[contenteditable=true][data-placeholder]:empty::before,
      .mj-slide-big-number-value[contenteditable=true][data-placeholder]:empty::before,
      .mj-slide-big-number-label[contenteditable=true][data-placeholder]:empty::before,
      .mj-slide-big-number-delta[contenteditable=true][data-placeholder]:empty::before,
      .mj-slide-quote-text[contenteditable=true][data-placeholder]:empty::before,
      .mj-slide-quote-cite[contenteditable=true][data-placeholder]:empty::before,
      .mj-slide-richtext-region[contenteditable=true][data-placeholder]:empty::before {
        content: attr(data-placeholder);
        color: var(--mj-text-muted);
        opacity: 0.65;
        pointer-events: none;
      }
      .mj-slide-quote-cite:not(:empty)::before {
        content: '— ';
      }
      .mj-slide-image-region {
        display: flex;
        align-items: center;
        justify-content: center;
        width: 100%;
        height: 100%;
      }
      .mj-slides-drift-banner.has-drift {
        border-color: var(--mj-status-warning, var(--mj-brand-accent));
      }
      .mj-slides-drift-popover {
        display: flex;
        flex-direction: column;
        gap: 8px;
        padding: 10px 14px;
        background: var(--mj-bg-surface-card);
        border-bottom: 1px solid var(--mj-border-default);
        font-size: 12px;
      }
      .mj-slides-drift-row {
        display: flex;
        flex-direction: column;
        gap: 4px;
        padding: 8px 10px;
        border-radius: 8px;
        background: var(--mj-bg-surface);
        border: 1px solid var(--mj-border-subtle);
      }
      .mj-slides-drift-row[data-has-drift='true'] {
        border-color: var(--mj-status-warning, var(--mj-brand-accent));
      }
      .mj-slides-drift-row-title {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        flex-wrap: wrap;
      }
      .mj-slides-comment-filter-bar {
        display: flex;
        gap: 6px;
        margin-bottom: 8px;
      }
      .mj-slides-status-filter-bar {
        display: flex;
        gap: 4px;
        margin-bottom: 12px;
      }
      .mj-slides-redlines-toggle {
        display: inline-flex;
        align-items: center;
        gap: 6px;
      }
      .mj-slides-redlines-dot {
        width: 7px;
        height: 7px;
        border-radius: 50%;
        background: var(--mj-text-muted);
        transition: background-color 180ms ease;
      }
      .mj-slides-redlines-toggle.active .mj-slides-redlines-dot {
        background: var(--mj-status-success);
      }
      .mj-wysiwyg-ins {
        color: var(--mj-status-success-text, var(--mj-status-success));
        text-decoration: underline;
        text-decoration-color: color-mix(in srgb, var(--mj-status-success) 75%, transparent);
        text-underline-offset: 3px;
        text-decoration-thickness: 1.5px;
        background: color-mix(in srgb, var(--mj-status-success) 12%, transparent);
        border-radius: 3px;
        padding: 0 2px;
        transition: all 200ms ease;
      }
      .mj-wysiwyg-del {
        color: var(--mj-text-muted);
        text-decoration: line-through;
        text-decoration-color: color-mix(in srgb, var(--mj-status-error) 55%, var(--mj-text-muted));
        text-decoration-thickness: 1.5px;
        opacity: 0.85;
        padding: 0 2px;
        transition: all 200ms ease;
      }
      .mj-slide-canvas-stage .mj-wysiwyg-ins {
        color: color-mix(in srgb, var(--mj-status-success) 68%, var(--mj-text-primary));
        text-decoration-color: color-mix(in srgb, var(--mj-status-success) 75%, var(--mj-text-primary));
        background: color-mix(in srgb, var(--mj-status-success) 16%, transparent);
        font-weight: 600;
      }
      .mj-slide-canvas-stage .mj-wysiwyg-del {
        color: var(--mj-text-muted);
        text-decoration-color: color-mix(in srgb, var(--mj-status-error) 62%, var(--mj-text-muted));
        opacity: 0.85;
      }
      .mj-slide-title-redline-wrap {
        padding: 8px 12px;
        border-radius: 10px;
        background: color-mix(in srgb, var(--mj-status-success) 10%, var(--deck-surface, var(--deck-bg, var(--mj-bg-surface))));
        border: 1.5px solid color-mix(in srgb, var(--mj-status-success) 55%, var(--mj-border-default));
        box-shadow: 0 0 0 2px color-mix(in srgb, var(--mj-status-success) 14%, transparent);
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .mj-slide-title-redline {
        margin: 0;
        color: var(--mj-text-primary);
      }
      .mj-slide-region-card.mj-slide-region--has-suggestion {
        background: color-mix(in srgb, var(--mj-status-success) 10%, var(--deck-surface, var(--deck-bg, var(--mj-bg-surface))));
        border: 1.5px solid color-mix(in srgb, var(--mj-status-success) 55%, var(--mj-border-default));
        box-shadow: 0 0 0 2px color-mix(in srgb, var(--mj-status-success) 14%, transparent);
      }
      .mj-slide-redline-meta-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        flex-wrap: wrap;
      }
      .mj-slide-redline-pill {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        padding: 2px 8px;
        border-radius: 9999px;
        font-size: 11px;
        font-weight: 600;
        background: color-mix(in srgb, var(--mj-status-success) 16%, transparent);
        color: var(--mj-status-success-text, var(--mj-status-success));
      }
      .mj-slide-canvas-stage .mj-slide-redline-pill {
        background: color-mix(in srgb, var(--mj-status-success) 16%, var(--deck-surface, var(--deck-bg, var(--mj-bg-surface))));
        color: color-mix(in srgb, var(--mj-status-success) 68%, var(--mj-text-primary));
      }
      .mj-slide-redline-inline-actions {
        display: inline-flex;
        align-items: center;
        gap: 4px;
      }
      .mj-slides-mini-btn--accept {
        background: var(--mj-status-success);
        color: var(--mj-status-on-success);
        border-color: var(--mj-status-success-text);
        font-weight: 600;
      }
      .mj-slides-mini-btn--accept:hover:not(:disabled) {
        background: var(--mj-status-success-hover);
      }
      .mj-slide-region-redline-list {
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .mj-slide-region-redline-item {
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .mj-slide-region-redline-body {
        font-size: 14px;
        line-height: 1.55;
        color: var(--mj-text-primary);
        white-space: pre-wrap;
        word-break: break-word;
      }
      .mj-slide-suggest-composer {
        margin-top: 8px;
        padding: 10px;
        border-radius: 8px;
        border: 1px solid color-mix(in srgb, var(--mj-status-success) 45%, var(--mj-border-default));
        background: color-mix(in srgb, var(--mj-status-success) 8%, var(--deck-surface, var(--deck-bg, var(--mj-bg-surface))));
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .mj-slide-suggest-composer-title {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        font-size: 11px;
        font-weight: 600;
        color: color-mix(in srgb, var(--mj-status-success) 68%, var(--mj-text-primary));
      }
      .mj-slide-suggest-composer-actions {
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .mj-slides-margin-rail {
        display: flex;
        flex-direction: column;
      }
      .mj-slides-margin-card {
        background: var(--mj-bg-surface);
        border: 1px solid var(--mj-border-default);
        border-radius: 12px;
        box-shadow: 0 4px 16px color-mix(in srgb, var(--mj-text-primary) 6%, transparent);
        transition: border-color 180ms ease, box-shadow 180ms ease;
      }
      .mj-slides-margin-card:hover {
        border-color: color-mix(in srgb, var(--mj-brand-primary) 45%, var(--mj-border-default));
      }
      .mj-slides-margin-card.active-card {
        border-color: color-mix(in srgb, var(--mj-brand-primary) 68%, var(--mj-border-default));
        box-shadow: 0 6px 22px color-mix(in srgb, var(--mj-brand-primary) 14%, transparent);
      }
      .mj-slides-margin-card.anchor-pulse {
        animation: mjSlidesPulseRing 1.4s ease-out;
      }
      @keyframes mjSlidesPulseRing {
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
      .mj-slides-anchor-badge {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        padding: 2px 7px;
        border-radius: 6px;
        font-size: 11px;
        font-weight: 600;
        background: color-mix(in srgb, var(--mj-status-warning) 16%, transparent);
        color: var(--mj-status-warning-text);
      }
      .mj-slides-anchor-jump-btn {
        border: none;
        cursor: pointer;
        text-align: left;
      }
      .mj-slides-anchor-jump-btn:hover {
        background: color-mix(in srgb, var(--mj-status-warning) 24%, transparent);
      }
      .mj-slides-thread-header-right {
        display: inline-flex;
        align-items: center;
        gap: 6px;
      }
      .mj-slides-status-pill {
        display: inline-flex;
        align-items: center;
        padding: 1px 7px;
        border-radius: 9999px;
        font-size: 10px;
        font-weight: 600;
        background: color-mix(in srgb, var(--mj-status-success) 14%, transparent);
        color: var(--mj-status-success-text);
      }
      .mj-slides-status-pill[data-status='Resolved'],
      .mj-slides-status-pill[data-status='Rejected'] {
        background: var(--mj-bg-surface-sunken);
        color: var(--mj-text-muted);
      }
      .mj-slides-msg-header {
        display: flex;
        align-items: center;
        gap: 6px;
        font-size: 11px;
      }
      .mj-slides-msg-avatar {
        width: 22px;
        height: 22px;
        border-radius: 50%;
        flex-shrink: 0;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 10px;
        font-weight: 700;
        background: var(--mj-brand-primary);
        color: var(--mj-brand-on-primary);
      }
      .mj-slides-msg-avatar--agent {
        background: color-mix(in srgb, var(--mj-status-warning) 20%, transparent);
        color: var(--mj-status-warning-text);
      }
      .mj-slides-msg-author {
        font-weight: 600;
        color: var(--mj-text-primary);
      }
      .mj-slides-msg-time {
        color: var(--mj-text-muted);
        font-size: 10px;
      }
      .mj-slides-msg-body {
        padding-left: 28px;
        font-size: 12px;
        line-height: 1.45;
      }
      .mj-slides-agent-working-pill {
        position: relative;
        overflow: hidden;
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 5px 10px;
        border-radius: 9999px;
        font-size: 11px;
        font-weight: 600;
        color: var(--mj-brand-primary);
        background: color-mix(in srgb, var(--mj-brand-primary) 12%, var(--mj-bg-surface));
        border: 1px solid color-mix(in srgb, var(--mj-brand-primary) 28%, transparent);
      }
      .mj-slides-agent-working-sparkle {
        position: relative;
        z-index: 1;
      }
      .mj-slides-agent-working-text {
        position: relative;
        z-index: 1;
      }
      .mj-slides-shimmer-bar {
        position: absolute;
        inset: 0;
        background: linear-gradient(
          90deg,
          color-mix(in srgb, var(--mj-brand-primary) 8%, transparent) 0%,
          color-mix(in srgb, var(--mj-brand-primary) 24%, transparent) 50%,
          color-mix(in srgb, var(--mj-brand-primary) 8%, transparent) 100%
        );
        background-size: 200% 100%;
        animation: mjSlidesShimmerMove 1.4s infinite linear;
      }
      @keyframes mjSlidesShimmerMove {
        0% {
          background-position: 200% 0;
        }
        100% {
          background-position: -200% 0;
        }
      }
      .mj-slides-thread-reply-box {
        display: flex;
        flex-direction: column;
        gap: 6px;
        margin-top: 8px;
        padding-top: 8px;
        border-top: 1px solid var(--mj-border-subtle);
      }
      .mj-slides-suggestions-section {
        display: flex;
        flex-direction: column;
        gap: 8px;
        margin: 10px 0 14px;
      }
      .mj-slides-suggestion-card {
        padding: 10px 12px;
        display: flex;
        flex-direction: column;
        gap: 6px;
        font-size: 12px;
      }
      .mj-slides-suggestion-word-diff {
        padding-left: 28px;
        font-size: 12px;
        line-height: 1.5;
        color: var(--mj-text-primary);
        white-space: pre-wrap;
        word-break: break-word;
      }
      .mj-slides-suggestion-rationale {
        padding-left: 28px;
        font-size: 11px;
        color: var(--mj-text-secondary);
        font-style: italic;
      }
      .mj-slides-suggestion-diff-old {
        color: var(--mj-status-error, var(--mj-text-secondary));
        text-decoration: line-through;
        font-size: 11px;
      }
      .mj-slides-suggestion-diff-new {
        color: var(--mj-status-success, var(--mj-brand-primary));
        font-weight: 600;
        font-size: 11px;
      }
      .mj-slides-export-audit {
        margin-top: 14px;
        padding: 10px;
        border-radius: 8px;
        background: var(--mj-bg-surface-sunken);
        border: 1px solid var(--mj-border-default);
        font-size: 11px;
      }
      .mj-slides-brand-kit-panel {
        display: flex;
        flex-direction: column;
        gap: 6px;
        margin-bottom: 10px;
      }
      .mj-slides-brand-kit-active {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 6px 8px;
        border-radius: 6px;
        font-size: 11px;
        background: color-mix(in srgb, var(--mj-brand-primary) 10%, var(--mj-bg-surface));
        border: 1px solid color-mix(in srgb, var(--mj-brand-primary) 30%, var(--mj-border-default));
        color: var(--mj-text-primary);
      }
      .mj-slides-brand-kit-row {
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .mj-slides-brand-kit-select {
        flex: 1;
        min-width: 0;
      }
      .mj-slides-brand-kit-status {
        display: flex;
        align-items: center;
        justify-content: space-between;
        font-size: 11px;
        color: var(--mj-text-muted);
      }
      .mj-slides-brand-kit-error {
        font-size: 11px;
        padding: 6px 8px;
        border-radius: 6px;
        background: var(--mj-status-error-bg);
        border: 1px solid var(--mj-status-error-border);
        color: var(--mj-status-error-text);
      }
    `,
  ],
})
@RegisterClass(BaseArtifactViewerPluginComponent, 'SlideDeckArtifactViewerPlugin')
export class SlideDeckArtifactViewerComponent
  extends BaseArtifactViewerPluginComponent
  implements OnInit, OnDestroy
{
  private static readonly USER_SETTING_PREFIX = 'MJ.Slides.WorkspaceState.';
  public readonly IsAiAssistantEnabled = ARTIFACT_AI_ASSISTANT_ENABLED;

  private _collaborationWsUrl: string | null = null;
  private _artifactVersionShadow!: MJArtifactVersionEntity;
  private _readonlyShadow = true;
  private hasComponentInitialized = false;

  /**
   * Optional WebSocket URL (or base URL) override for `/collaboration/yjs` real-time Yjs room sync (§ 3.2).
   * When omitted, `DocumentCollaborationService` mints a single-use ticket via `GraphQLDataProvider`.
   */
  @Input()
  public get CollaborationWsUrl(): string | null {
    return this._collaborationWsUrl;
  }
  public set CollaborationWsUrl(value: string | null) {
    const prev = this._collaborationWsUrl;
    this._collaborationWsUrl = value;
    if (this.hasComponentInitialized && prev !== value) {
      const artifactId = this.artifactVersion?.ArtifactID || 'slide-deck-default';
      this.setupCollaborationSession(artifactId, SlideDeckEngine.Instance.SerializeDeckSpec(this.Deck));
    }
  }

  /**
   * Ancestor artifact ID chain propagated to nested OLE `<mj-artifact-type-plugin-viewer>` hosts
   * to prevent circular self-embedding and enforce `MJ_MAX_EMBED_DEPTH` (<= 3).
   */
  @Input() public AncestorArtifactIDs: ReadonlySet<string> | null = null;

  @Output() public OpenEntityRecord = new EventEmitter<{
    entityName: string;
    compositeKey: CompositeKey;
  }>();
  /** @deprecated Use {@link OpenEntityRecord}. */
  @Output() public openEntityRecord = this.OpenEntityRecord;

  @Output() public override navigationRequest = new EventEmitter<NavigationRequest>();

  @ViewChild('activeStageRef') private activeStageRef?: ElementRef<HTMLElement>;
  private readonly sanitizer = inject(DomSanitizer, { optional: true });
  private plan?: SlideRenderPlan;
  private planDeck?: SlideDeckSpec;
  private boundStage?: HTMLElement;
  private boundMode?: SlideWorkspaceMode;
  private boundWidth = 0;
  private stopStage?: () => void;
  private fitFrame?: number;
  private fittedPlan?: SlideRenderPlan;
  private notesPreference?: boolean;
  private compactHost = false;
  private repairPlans?: SlideRepairPlan[];
  private audience?: AudienceStage;
  private audienceSource?: SlideRenderPlan;
  private audienceRevision = '';
  private readonly slideRevisions = new Map<string, number>();
  private readonly fitBySlide = new Map<string, { Revision: string; Steps: Readonly<Record<string, number>> }>();
  private readonly pageIndexes = new WeakMap<SlideDeckSpec, Map<string, {
    PageNumber: number; PageCount: number; SectionOrdinal: string; Slide: SlideSpec; Index: number;
  }>>();
  private readonly providerIds = new WeakMap<IMetadataProvider, number>();
  private providerSequence = 0;
  private permissionRevision = 0;
  private permissionRequest = 0;
  private authorizedPrincipal?: string;

  private get principal(): string {
    const provider = this.getSafeProvider();
    if (provider && !this.providerIds.has(provider)) this.providerIds.set(provider, ++this.providerSequence);
    return [provider && this.providerIds.get(provider), this.getSafeCurrentUser()?.ID,
      this.artifactVersion?.ArtifactID, this.sessionInitGeneration, this.isGuestSnapshotMode].join(':');
  }

  public get CanDisplay(): boolean {
    if (this.AccessRevoked || this.PermissionVerifyError || this.ConnectionStatus === 'revoked' ||
        this.ResolvedPermissions?.CanRead === false || this.ResolvedPermissions?.PermissionVerifyError) return false;
    if (this.isGuestSnapshotMode || !this.artifactVersion?.ArtifactID) return true;
    return this.ResolvedPermissions?.CanRead === true && (!this.authorizedPrincipal || this.authorizedPrincipal === this.principal);
  }

  public get SceneScope(): string {
    return [this.principal, this.permissionRevision, this.SceneRevision, this.CanDisplay].join(':');
  }

  public SlideRevision(slide: SlideSpec): number {
    return this.slideRevisions.get(slide.SlideID) ?? 0;
  }

  private invalidateSlide(id: string): void {
    this.slideRevisions.set(id, (this.slideRevisions.get(id) ?? 0) + 1);
    this.fitBySlide.delete(id);
  }

  private pageIndex(deck: SlideDeckSpec) {
    let index = this.pageIndexes.get(deck);
    if (!index) {
      index = new Map();
      let page = 0;
      let section = 0;
      const presenting = deck === this.PresentationFrozenDeck;
      const count = presenting ? deck.Slides.filter(slide => !slide.Hidden).length : deck.Slides.length;
      deck.Slides.forEach((slide, i) => {
        const visible = !presenting || !slide.Hidden;
        if (visible && slide.Layout === 'SectionHeader') section++;
        index!.set(slide.SlideID, { Slide: slide, Index: i, PageNumber: visible ? ++page : 0, PageCount: count,
          SectionOrdinal: slide.Visual?.SectionOrdinal || String(section || 1).padStart(2, '0') });
      });
      this.pageIndexes.set(deck, index);
    }
    return index;
  }

  private buildPagePlan(slide: SlideSpec, deck: SlideDeckSpec, options: SlideSceneOptions): SlideRenderPlan {
    const page = this.pageIndex(deck).get(slide.SlideID);
    const plan = BuildSlideRenderPlan(slide, { ...deck, Slides: [slide] }, options);
    return page ? { ...plan, PageNumber: page.PageNumber, PageCount: page.PageCount, SectionOrdinal: page.SectionOrdinal } : plan;
  }

  private fitRevision(slide: SlideSpec, deck: SlideDeckSpec): string {
    return JSON.stringify([deck.AspectRatio, deck.Theme, deck.Master, slide, this.SceneScope]);
  }

  private measuredFit(slide: SlideSpec, deck: SlideDeckSpec) {
    const cached = this.fitBySlide.get(slide.SlideID);
    return cached?.Revision === this.fitRevision(slide, deck) ? cached.Steps : undefined;
  }

  private audiencePlan?: SlideRenderPlan;
  public Composing = false;
  public SceneRevision = 0;
  public StageScale = 100;
  public ActiveFitResult: SlideFitResult = { State: 'pending' };
  private markupSlideID = '';
  private regionMarkup: string[] = [];
  public RegionHtml: (SafeHtml | string)[] = [];
  public RegionLabels: string[] = [];
  public Decorations: SafeHtml | string = '';
  public SceneStyle = '';
  public AxisLabels = { Vertical: '', Horizontal: '' };
  public RegionParts: { Block?: DocumentBlockSpec; Html?: SafeHtml | string }[][] = [];
  public IsBleed = false;
  public ImagePosition = '';
  public PageLabel = '';
  public FooterText = '';

  public get ActiveRenderPlan(): SlideRenderPlan {
    const slide = this.DisplayedSlide;
    const deck = this.ActiveDeckForDisplay;
    const mode = this.IsPresentationActive ? 'present' : 'edit';
    if (!this.plan || this.planDeck !== deck || this.plan.Slide !== slide || this.plan.Options.Mode !== mode ||
        this.plan.Density.AspectRatio !== deck.AspectRatio || this.plan.Layout !== slide.Layout) {
      this.planDeck = deck;
      this.plan = this.buildPagePlan(slide, deck, { Mode: mode, IncludeHiddenSlides: !this.IsPresentationActive });
      this.prepareArtwork(this.plan);
    }
    return this.plan;
  }

  private prepareArtwork(plan: SlideRenderPlan): void {
    const { Slide: slide, Layout: layout, Geometry: geometry, Master: master } = plan;
    this.repairPlans = undefined;
    this.ActiveFitResult = { State: 'pending' };
    this.SceneStyle = SlideCssTokens(plan.Tokens) + ';--fit:1';
    this.AxisLabels = ResolveSlideAxisLabels(slide);
    this.RegionParts = plan.Markdown.map(nodes => {
      if (!nodes.some(node => node.Type === 'mj-block')) return [];
      return nodes.map(node => {
        if (node.Type === 'mj-block' && node.BlockSpec) return { Block: node.BlockSpec };
        const prose = RenderSlideMarkdownHtml([node]);
        return { Html: this.sanitizer?.bypassSecurityTrustHtml(prose) ?? prose };
      });
    });
    this.IsBleed = layout === 'FullBleedImage' && geometry.Regions[0]?.Bounds.Width === geometry.Canvas.Width;
    const point = slide.Visual?.ImageFocalPoint;
    this.ImagePosition = point ? `${point.X * 100}% ${point.Y * 100}%` : 'center';
    const decoration = geometry.Decorations.map(RenderSlideDecoration).join('');
    this.Decorations = this.sanitizer?.bypassSecurityTrustHtml(decoration) ?? decoration;
    if (this.markupSlideID !== plan.SlideID) this.dirtyRegionIds.clear();
    const previousMarkup = this.markupSlideID === plan.SlideID ? this.regionMarkup : [];
    this.markupSlideID = plan.SlideID;
    this.regionMarkup = [];
    this.RegionHtml = plan.Markdown.map((nodes, i) => {
      const html = RenderSlideMarkdownHtml(nodes, { NumericColumns: slide.Regions[i].Visual?.NumericColumns, TrackTableCells: true });
      this.regionMarkup.push(html);
      // Preserve the selection when a remote note or unrelated slide changes during typing.
      if (previousMarkup[i] === html) return this.RegionHtml[i];
      // L0 emits only escaped presentation nodes and validated links. Retain data-numeric and data-total.
      return this.sanitizer?.bypassSecurityTrustHtml(html) ?? html;
    });
    this.RegionLabels = slide.Regions.map((region, i) => {
      const label = region.Visual?.Role || region.Label || '';
      return ['Timeline','Quadrant','Comparison','BentoGrid','TwoColumn'].includes(layout) &&
        !/^(?:Primary Content|Left Column|Right Column|Region \d+)$/i.test(label) &&
        plan.Markdown[i][0]?.Type !== 'heading' ? label : '';
    });
    this.FooterText = [...new Set([master.FooterText, master.LegalFooterText].filter(Boolean))].join(' · ');
    const page = master.ShowSlideNumbers && plan.PageNumber ?
      [plan.PageNumber,plan.PageCount].map(n => String(n).padStart(2,'0')).join(' / ') : '';
    this.PageLabel = [master.ShowDate ? new Date().toISOString().slice(0,10) : '', page].filter(Boolean).join(' · ');
  }

  public readonly PreviewPlan = (slide: SlideSpec, deck: SlideDeckSpec): SlideRenderPlan => {
    // Only visible pages enter projection. A presentation page is already materialized.
    const one = { ...deck, Slides: [slide] };
    const prepared = this.IsPresentationActive ? undefined : this.prepareDisplay(one);
    const verification = prepared?.Verification ?? this.collectExportVerificationContext(one);
    return this.buildPagePlan(prepared?.FrozenDeck.Slides[0] ?? slide, deck, {
      ...verification, HostArtifactID: this.artifactVersion?.ArtifactID,
      ProjectedSnapshotKeys: prepared?.Verification.ProjectedSnapshotKeys ?? this.verifiedPresentationProjectedKeys,
      Mode: this.IsPresentationActive ? 'present' : 'thumbnail',
      MeasuredFitByGroup: this.measuredFit(slide, deck),
      IncludeHiddenSlides: !this.IsPresentationActive,
      ContextUser: this.getSafeCurrentUser(), Provider: this.getSafeProvider(),
      HostAdapter: SlideDeckEngine.Instance.GetHostAdapter(),
    });
  };

  public Bounds(box?: SlideRect, origin?: SlideRect): string {
    if (!box) return '';
    return `left:${box.X - (origin?.X ?? 0)}px;top:${box.Y - (origin?.Y ?? 0)}px;width:${box.Width}px;height:${box.Height}px`;
  }

  public ImageFrames(index: number) {
    return ComputeImageFrames(this.DisplayedSlide, this.ActiveRenderPlan.Geometry.Regions[index].ContentBounds);
  }

  public MetricFrames(index: number) {
    const plan = this.ActiveRenderPlan;
    return ComputeMetricFrames(plan.Layout, plan.Geometry.Regions[index].ContentBounds, plan.Slide.Regions.length);
  }

  public IsNegative(delta?: string): boolean { return /^[-−↓]/.test(delta ?? ''); }

  private chartCache = new WeakMap<SlideRegionSpec, {
    Plan: SlideRenderPlan; Revision: string; Html: SafeHtml | string;
  }>();

  public ChartHtml(block: DocumentBlockSpec, region: SlideRegionSpec): SafeHtml | string {
    if (!this.CanDisplay || !this.IsSnapshotVerified(block, region.RegionID, this.DisplayedSlide.SlideID)) {
      this.chartCache.delete(region);
      return '';
    }
    const revision = this.SceneScope + ':' + BuildFrozenSnapshotCacheKey(block, this.artifactVersion?.ArtifactID);
    const previous = this.chartCache.get(region);
    if (previous && previous.Plan === this.ActiveRenderPlan && previous.Revision === revision) return previous.Html;
    const snapshot = this.GetFrozenSnapshotForSlideBlock(block, region.RegionID);
    if (!snapshot) return '';
    const chart = BuildSlideChartModel({ ...block, FrozenSnapshot: snapshot }, region.Label);
    if (!chart) return '';
    const html = RenderSlideChartHtml(chart, this.ActiveRenderPlan.Tokens.ChartPalette);
    const trusted = this.sanitizer?.bypassSecurityTrustHtml(html) ?? html;
    this.chartCache.set(region, { Plan: this.ActiveRenderPlan, Revision: revision, Html: trusted });
    return trusted;
  }

  public ngAfterViewChecked(): void {
    if (!this.CanDisplay && (this.IsPresentationActive || this.boundStage)) this.clearDisplayState();
    const stage = this.activeStageRef?.nativeElement;
    if (!stage || !this.CanDisplay) {
      if (this.boundStage) this.disposeStage();
      return;
    }
    const plan = this.ActiveRenderPlan;
    if (this.boundStage !== stage || this.boundMode !== this.WorkspaceMode || this.boundWidth !== plan.Geometry.Canvas.Width) {
      this.disposeStage();
      this.boundStage = stage;
      this.boundMode = this.WorkspaceMode;
      this.boundWidth = plan.Geometry.Canvas.Width;
      EnsureSlideSceneStyles(stage.ownerDocument);
      this.ngZone?.runOutsideAngular(() => this.bindStage(stage, plan.Geometry.Canvas));
    }
    if (this.fittedPlan !== plan) {
      if (this.fittedPlan && this.fittedPlan.SlideID !== plan.SlideID) {
        this.playSlideMotion(stage.parentElement, plan.Slide.Transition ?? 'fade');
      }
      this.fittedPlan = plan;
      // Angular reuses region nodes between slides. Never inherit a prior page's group scale.
      const steps = this.measuredFit(plan.Slide, this.ActiveDeckForDisplay);
      stage.querySelectorAll<HTMLElement>('[data-fit-group],.mj-headline,.mj-premise,.mj-master,.mj-footer').forEach(el => {
        const role = ['headline','premise','master','footer'].find(name => el.classList.contains('mj-' + name));
        el.style.setProperty('--fit', String(steps?.[el.dataset.fitGroup || role || 'default'] ?? 1));
      });
      this.ScheduleFit();
    }
  }

  private motion?: Animation;

  private playSlideMotion(layer: HTMLElement | null, transition: SlideTransitionKind): void {
    this.motion?.cancel();
    if (!layer?.animate || transition === 'none' ||
        layer.ownerDocument.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const transform = transition === 'slide' ? 'translateX(24px)' : transition === 'zoom' ? 'scale(0.96)' : 'none';
    this.motion = layer.animate([{ opacity: 0.35, transform }, { opacity: 1, transform: 'none' }],
      { duration: transition === 'zoom' ? 300 : 280, easing: 'ease-out' });
  }

  private bindStage(stage: HTMLElement, page: SlideRect): void {
    const canvas = stage.closest<HTMLElement>('.mj-stage-canvas');
    const viewport = canvas?.parentElement;
    const slot = viewport?.parentElement;
    const shell = slot?.closest<HTMLElement>('.mj-slides-shell');
    if (!slot || !viewport || !canvas || !shell || !stage.ownerDocument.defaultView?.ResizeObserver) return;
    this.stopStage = ObserveStage(slot, viewport, canvas, page, event => {
      const next = Math.round(event.Scale * 100);
      const compact = shell.clientWidth < 640 || shell.clientHeight < 540;
      if (this.ActiveFitResult.State === 'pending') this.ScheduleFit();
      if (next === this.StageScale && compact === this.compactHost) return;
      if (next !== this.StageScale) this.StageScale = next;
      this.compactHost = compact;
      this.cdr.markForCheck();
    });
    void stage.ownerDocument.fonts?.ready.then(() => {
      if (this.boundStage === stage) this.ScheduleFit();
    });
  }

  private disposeStage(): void {
    this.motion?.cancel();
    this.stopStage?.();
    this.stopStage = undefined;
    if (this.fitFrame != null) this.boundStage?.ownerDocument.defaultView?.cancelAnimationFrame(this.fitFrame);
    this.fitFrame = undefined;
    this.boundStage = undefined;
    this.fittedPlan = undefined;
  }

  public ScheduleFit(): void {
    const win = this.boundStage?.ownerDocument.defaultView;
    if (!win?.requestAnimationFrame || this.fitFrame != null) return;
    this.ngZone?.runOutsideAngular(() => {
      this.fitFrame = win.requestAnimationFrame(() => {
        this.fitFrame = undefined;
        this.AutoFit();
      });
    });
  }

  public AutoFit(): void {
    const stage = this.boundStage;
    const focused = stage?.ownerDocument.activeElement;
    if (!stage || this.Composing || (focused && stage.contains(focused) && focused.closest('[contenteditable=true]'))) return;
    const slide = this.DisplayedSlide;
    const measured = FitSlideSceneGroups(stage, [], { FitPolicy: slide.Visual?.FitPolicy });
    const steps = measured.MeasuredFitByGroup;
    const step = Object.values(steps).reduce<typeof steps[string]>((a, b) => a < b ? a : b, 1);
    this.ActiveFitResult = measured.State === 'pending' ? { State: 'pending' }
      : measured.State === 'fit' ? { State: 'fit', Step: step }
      : { State: 'overflow', Step: step, OverflowingBoxes: measured.OverflowingBoxes };
    if (Object.keys(steps).length) {
      const id = slide.SlideID;
      const previous = this.measuredFit(slide, this.ActiveDeckForDisplay);
      if (JSON.stringify(previous) !== JSON.stringify(steps)) {
        this.invalidateSlide(id);
        this.fitBySlide.set(id, { Revision: this.fitRevision(slide, this.ActiveDeckForDisplay), Steps: steps });
        if (this.IsPresentationActive) this.broadcastPresentationState();
      }
    }
    this.cdr.markForCheck();
  }

  public get NotesOpen(): boolean { return this.notesPreference ?? !this.compactHost; }
  public ToggleNotes(): void {
    this.notesPreference = !this.NotesOpen;
    this.persistWorkspacePreferences();
  }

  private advisory?: { Plan: SlideRenderPlan; Revision: number; Scope: string; Message: string };

  /** Estimate the active slide once per revision. Full preflight runs on all projected pages at output time. */
  public get OutputAdvisory(): string {
    const plan = this.ActiveRenderPlan;
    const revision = this.SlideRevision(plan.Slide);
    const scope = this.SceneScope;
    if (this.advisory?.Plan === plan && this.advisory.Revision === revision && this.advisory.Scope === scope) {
      return this.advisory.Message;
    }
    let message = '';
    try {
      const prepared = this.prepareDisplay({ ...this.Deck, Slides: [plan.Slide] });
      const count = ExpandSlidesForOverflowSafeOutput(prepared.FrozenDeck,
        { ...prepared.Verification, IncludeHiddenSlides: true }).Slides.length - 1;
      if (count > 0) message = 'Present and export add ' + count + ' continuation ' + (count === 1 ? 'page.' : 'pages.');
    } catch (error) {
      message = error instanceof Error ? error.message : 'Split this slide before presenting.';
    }
    this.advisory = { Plan: plan, Revision: revision, Scope: scope, Message: message };
    return message;
  }

  public get HasOverflowRisk(): boolean {
    const measuredOverflow = this.ActiveFitResult.State === 'overflow';
    const pendingDensityOverflow = this.ActiveFitResult.State === 'pending' && this.ActiveRenderPlan.Density.Status === 'overflow-risk';
    return measuredOverflow || pendingDensityOverflow || !!this.ActiveRenderPlan.TextFit.Overflow ||
      (this.WorkspaceMode === 'edit' && !!this.OutputAdvisory);
  }

  public get FitLabel(): string {
    if (this.HasOverflowRisk) return '⚠ Overflow Risk';
    if (this.ActiveFitResult.State === 'fit' && this.ActiveFitResult.Step < 1) {
      return `✓ Auto-Fit ${Math.round(this.ActiveFitResult.Step * 100)}%`;
    }
    return this.ActiveFitResult.State === 'pending' ? 'Measuring…' : '✓ Optimal · 0 Overflow';
  }

  private repairFor(kind: 'split' | 'spill-to-notes'): SlideRepairPlan | undefined {
    if (!this.session?.CanMutateDocument || this.Composing) return;
    if (!this.CanEditSlideElements || this.ActiveSlide.Locked || this.ActiveSlide.Regions.some(r => r.Locked || !this.CanEditRegion(r))) return;
    const plan = this.ActiveRenderPlan;
    this.repairPlans ??= PlanSlideRepairs(plan.Slide, plan.Density);
    // Moving entire regions off the primary slide would orphan thread and suggestion anchors.
    return this.repairPlans.find(p => (p.Kind === kind || (kind === 'split' && p.Kind === 'paginate-table')) &&
      p.Slides[0].SlideID === plan.SlideID &&
      plan.Slide.Regions.every((region, index) => p.Slides[0].Regions[index]?.RegionID === region.RegionID));
  }

  public CanRepair(kind: 'split' | 'spill-to-notes'): boolean { return !!this.repairFor(kind); }

  public HasLeadingSectionOrdinal(title: string | null | undefined): boolean {
    return /^\s*\d{1,2}\s*[·.\-–—:]/.test(title || '');
  }

  public RepairPreview(kind: 'split' | 'spill-to-notes'): string {
    const plan = this.repairFor(kind);
    if (!plan) return '';
    const text = plan.MovedTextPreview.trim().replace(/\s+/g, ' ');
    const excerpt = text.replace(/^(.{48}).+$/u, '$1…'); // Keep the narrow repair bar to a short excerpt.
    return plan.PreviewSummary + (excerpt ? ' “' + excerpt + '”' : '');
  }

  public Repair(kind: 'split' | 'spill-to-notes'): void {
    if (this.Composing || !this.session) return;
    this.flushPendingEdits();
    const repair = this.repairFor(kind);
    if (!repair) return;
    const slides = [...this.Deck.Slides];
    slides.splice(this.ActiveSlideIndex, 1, ...repair.Slides);
    const proposed = { ...this.Deck, Slides: slides.map((slide, index) => ({ ...slide, SlideNumber: index + 1 })) };
    if (!this.canApplyStructure(proposed)) return;

    // The session publishes the reconstructed deck synchronously through ContentChanged$.
    // Avoid assigning the proposal here, as another client may have changed unrelated slides.
    this.session.StopUndoCapture();
    try {
      const [primary, ...continuations] = repair.Slides;
      if (!this.session.ApplyScopedSlideRepairTransaction(primary, continuations)) {
        this.StatusBannerMessage = 'Unable to repair this slide. Check the live session and try again.';
      } else if (kind === 'spill-to-notes') {
        this.notesPreference = true;
      }
    } finally {
      this.session.StopUndoCapture();
      this.cdr.markForCheck();
    }
  }

  private readonly cdr = inject(ChangeDetectorRef);
  private readonly ngZone = inject(NgZone, { optional: true });
  private readonly hostElRef = inject<ElementRef<HTMLElement>>(ElementRef, { optional: true });
  private readonly renderer = inject(Renderer2, { optional: true });
  private readonly collabService = inject(DocumentCollaborationService);
  private readonly exportService = inject(SlideDeckExportService);
  private readonly notificationService = inject(MJNotificationService, { optional: true });
  private readonly injectedAncestorIds = inject(MJ_EMBEDDED_ARTIFACT_ANCESTORS, { optional: true });

  constructor() {
    super();
    let provider = this.Provider;
    Object.defineProperty(this, 'Provider', {
      configurable: true, enumerable: true, get: () => provider,
      set: (value: IMetadataProvider | null) => {
        if (provider === value) return;
        provider = value;
        if (this.hasComponentInitialized) this.initializePresentationFromArtifactVersion();
      },
    });
    this._artifactVersionShadow = this.artifactVersion;
    this._readonlyShadow = this.readonly;
    Object.defineProperty(this, 'artifactVersion', {
      configurable: true,
      enumerable: true,
      get: (): MJArtifactVersionEntity => this._artifactVersionShadow,
      set: (value: MJArtifactVersionEntity): void => {
        const prev = this._artifactVersionShadow;
        this._artifactVersionShadow = value;
        if (this.hasComponentInitialized && prev !== value) {
          this.initializePresentationFromArtifactVersion();
        }
      },
    });
    Object.defineProperty(this, 'readonly', {
      configurable: true,
      enumerable: true,
      get: (): boolean => this._readonlyShadow,
      set: (value: boolean): void => {
        const next = Boolean(value);
        const prev = this._readonlyShadow;
        this._readonlyShadow = next;
        if (this.hasComponentInitialized && prev !== next) {
          this.handleReadonlyInputChange();
        }
      },
    });
  }

  @ViewChild('moreToolsAnchor') private moreToolsAnchorRef?: ElementRef<HTMLElement>;
  @ViewChild('moreToolsPanel') private moreToolsPanelRef?: ElementRef<HTMLElement>;
  @ViewChild('slideNewCommentComposer') private slideNewCommentComposer?: CommentComposerComponent;

  public readonly MaxPinnedToolbarActions = 4;
  public ShowMoreToolsMenu = false;
  public DraggingSlideID: string | null = null;
  public DragOverSlideID: string | null = null;
  private _localToolbarPins: SlidesToolbarItemKey[] | null = null;
  private _serverToolbarPinsRaw: string | null = null;
  private _unlistenMoreMenuDocs: Array<() => void> = [];
  private touchPointerCleanup: (() => void) | null = null;
  private artifactOwnerUserId: string | null = null;

  // Context Menu & Clipboard State
  public ContextMenuOpen = false;
  public ContextMenuX = 0;
  public ContextMenuY = 0;
  public ContextMenuItems: ContextMenuItem<SlidesContextMenuCommand>[] = [];
  public ContextMenuAriaLabel = 'Slide actions';
  public ContextMenuRestoreFocusEl: HTMLElement | null = null;
  private copiedSlideRegionSpec: SlideRegionSpec | null = null;
  public LastClipboardText = '';
  private readonly touchMenuMonitor = new TouchContextMenuMonitor({
    OnLongPress: (trigger) => {
      if (this.ngZone) {
        this.ngZone.run(() => {
          this.openContextMenuForTargetElement(trigger.Target, trigger.AnchorX, trigger.AnchorY);
          this.cdr.detectChanges();
        });
      } else {
        this.openContextMenuForTargetElement(trigger.Target, trigger.AnchorX, trigger.AnchorY);
      }
    },
  });

  public readonly LayoutCatalog: ReadonlyArray<SlideLayoutMetadata> = SLIDE_LAYOUT_CATALOG;
  public readonly ThemePresets: ReadonlyArray<SlideDeckThemeSpec> = SLIDE_DECK_THEME_PRESETS;

  private deck = SlideDeckEngine.Instance.CreateDefaultDeck();
  public get Deck(): SlideDeckSpec { return this.deck; }
  public set Deck(value: SlideDeckSpec) {
    this.deck = value;
    this.reconcileSources();
  }
  public PresentationFrozenDeck: SlideDeckSpec | null = null;
  public PresentationFrozenAt: Date | null = null;
  public PresentationRefreshCount = 0;
  /**
   * Host-bound canonical cache keys of presentation-mode FLS-projected frozen snapshots
   * derived directly from original frozen snapshots verified BEFORE projection (`P1-14`).
   */
  private verifiedPresentationProjectedKeys = new Set<string>();

  public ActiveSlideID = 'slide-1';
  public FocusedRegionID = 'main';
  public WorkspaceMode: SlideWorkspaceMode = 'edit';
  public ShowCommandPalette = false;
  public ShowDesignPopover = false;
  public RightDrawerTab: SlideRightDrawerTab = 'none';
  public ShowFilmstrip = true;
  public StatusBannerMessage = '';

  public RawDeckJsonText = '';
  public BaselineDeckJsonText = '';
  public CurrentDiff: DocumentDiffResult = {
    AddedLines: 0,
    RemovedLines: 0,
    UnchangedLines: 0,
    Lines: [],
  };

  public ConnectionStatus: CollaborationConnectionStatus = 'local';
  public Collaborators: CollaboratorPresence[] = [];

  public get HumanCollaborators(): CollaboratorPresence[] {
    return this.Collaborators.filter((c) => c.IsAgent !== true);
  }

  public GetActiveSlideAgentPresence(): CollaboratorPresence | null {
    const activeSlideId = this.DisplayedSlide?.SlideID ?? this.ActiveSlideID;
    const activeSlideIndex = this.Deck?.Slides?.findIndex((s) => s.SlideID === activeSlideId) ?? -1;
    const activeSlideNumber = activeSlideIndex >= 0 ? activeSlideIndex + 1 : undefined;
    for (const peer of this.Collaborators) {
      if (peer.IsAgent !== true || peer.AgentPhase === 'exit') {
        continue;
      }
      const loc = peer.AgentLocation;
      if (loc?.SlideID && loc.SlideID === activeSlideId) {
        return peer;
      }
      if (typeof loc?.SlideNumber === 'number' && activeSlideNumber === loc.SlideNumber) {
        return peer;
      }
      if (!loc && peer.ActiveBlockID && peer.ActiveBlockID === activeSlideId) {
        return peer;
      }
    }
    return null;
  }

  public IsRegionEditedByAgent(regionId: string): boolean {
    const slideAgent = this.GetActiveSlideAgentPresence();
    return Boolean(slideAgent?.AgentLocation?.ElementID && slideAgent.AgentLocation.ElementID === regionId);
  }

  public JumpToAgentSlideLocation(agent: CollaboratorPresence): void {
    const loc = agent.AgentLocation;
    const slides = this.Deck?.Slides ?? [];
    let target = loc?.SlideID ? slides.find((s) => s.SlideID === loc.SlideID) : undefined;
    if (!target && typeof loc?.SlideNumber === 'number' && loc.SlideNumber >= 1) {
      target = slides[loc.SlideNumber - 1];
    }
    if (target) {
      this.SelectSlide(target.SlideID);
      if (loc?.ElementID) {
        this.FocusedRegionID = loc.ElementID;
      }
      this.cdr.markForCheck();
    }
  }
  public ResolvedPermissions: VerifiedArtifactPermissions | null = null;
  public AccessRevoked = false;
  public PermissionVerifyError = false;
  public CurrentVersionNumber = 1;
  public LastSavedVersionNumber = 0;
  public IsSavingVersion = false;
  private pendingVersionSaveTimer: ReturnType<typeof setTimeout> | null = null;
  private lastSavedComparableDeckJson = '';
  private editingSlideId: string | null = null;
  private isRawJsonDirty = false;
  public RawJsonErrorMessage = '';
  public RawJsonRemoteConflictPending = false;
  private pendingRemoteDeckJson: string | null = null;
  public HasPendingResetConflict = false;

  // NW-1 & NW-3 Next-Wave UI State
  public CommentFilterScope: 'slide' | 'deck' = 'slide';
  public CommentStatusFilter: 'all' | 'open' | 'resolved' = 'all';
  public ShowInlineRedlines = true;
  public FocusedThreadConversationID: string | null = null;
  public SuggestEditTarget: {
    SlideID: string;
    RegionID: string;
    Label: string;
    OriginalText: string;
  } | null = null;
  public SuggestEditDraftText = '';
  public SuggestEditRationale = '';
  private readonly threadReplyDrafts = new Map<string, string>();
  private readonly activeAgentByConversation = new Map<
    string,
    { AgentName: string; StatusMessage: string; SessionID: string }
  >();
  private readonly agentSubscriptionCleanups = new Map<string, () => void>();
  private readonly wordDiffCache = new Map<string, DocumentWordDiffResult>();
  private focusedThreadPulseTimer: ReturnType<typeof setTimeout> | null = null;
  private static readonly THREAD_PULSE_DURATION_MS = 1600; // matches mjSlidesPulseRing animation duration (1.4s) + buffer
  private suggestions: SlideDeckSuggestion[] = [];
  private readonly suggestionCounts = new Map<string, number>();
  public get SharedSuggestions(): SlideDeckSuggestion[] { return this.suggestions; }
  public set SharedSuggestions(value: SlideDeckSuggestion[]) {
    this.suggestions = value;
    this.suggestionCounts.clear();
    for (const item of value) {
      if (item.Status === 'Pending') this.suggestionCounts.set(item.SlideID, (this.suggestionCounts.get(item.SlideID) ?? 0) + 1);
    }
  }
  public ActiveSlideDriftSummaries: SlideRegionDriftSummary[] = [];
  public ShowDriftComparePopover = false;
  public IsCheckingSlideDrift = false;
  private readonly driftLiveResultsByBlockId = new Map<string, DocumentBlockExecutionResult>();
  private readonly pendingEditors = new Map<HTMLElement, SlideInlineEdit>();
  private readonly dirtyRegionIds = new Set<string>();
  private compositionTarget?: SlideInlineEdit;
  private deferredCollaborationContent?: string;

  private captureEditor(editor: HTMLElement): SlideInlineEdit | undefined {
    const SlideID = editor.closest<HTMLElement>('[data-slide-id]')?.dataset.slideId ?? this.editingSlideId ?? this.ActiveSlideID;
    const RegionID = editor.closest<HTMLElement>('[data-region-id]')?.dataset.regionId;
    const Field = editor.dataset.slideField ?? (editor.dataset.testid === 'editable-slide-title' ? 'Title' : undefined);
    switch (Field) {
      case 'Title': case 'Subtitle': case 'MarkdownContent': case 'QuoteAttribution':
      case 'BigNumberValue': case 'BigNumberLabel': case 'BigNumberDelta':
        return { SlideID, Field, RegionID, Editor: editor };
      default: return;
    }
  }

  public OnCompositionStart(event: CompositionEvent): void {
    const editor = event.target instanceof HTMLElement ? event.target.closest<HTMLElement>('[data-slide-field]') : null;
    if (!editor || this.Composing) return;
    this.compositionTarget = this.captureEditor(editor);
    this.Composing = !!this.compositionTarget;
    this.presentationRequest++;
  }

  public OnCompositionEnd(): void {
    const target = this.compositionTarget;
    this.compositionTarget = undefined;
    this.Composing = false;
    const deferred = this.deferredCollaborationContent;
    this.deferredCollaborationContent = undefined;
    // Rebase first, but never derive the destination from the new active selection.
    if (deferred) this.receiveSessionContent(deferred);
    if (target) this.commitEditor(target);
    this.ScheduleFit();
  }

  public OnSlideContentEditableInput(event?: Event, regionId?: string): void {
    const stage = this.activeStageRef?.nativeElement;
    const editor = event?.currentTarget instanceof HTMLElement ? event.currentTarget :
      event?.target instanceof HTMLElement ? event.target :
      !regionId ? stage?.querySelector<HTMLElement>('[data-testid="editable-slide-title"]') : undefined;
    const edit = editor && (this.compositionTarget?.Editor === editor ? this.compositionTarget : this.captureEditor(editor));
    if (edit) this.pendingEditors.set(edit.Editor, edit);
    else if (regionId) this.dirtyRegionIds.add(regionId);
    this.cdr.markForCheck();
  }

  public get HasUnsavedChanges(): boolean {
    if (this.IsHistoricalVersion) {
      return false;
    }
    if (this.pendingEditors.size || this.dirtyRegionIds.size || this.isRawJsonDirty) {
      return true;
    }
    if (!this.lastSavedComparableDeckJson) {
      return false;
    }
    return this.getComparableDeckJson(this.Deck) !== this.lastSavedComparableDeckJson;
  }

  private cachedEffectiveAncestorIdsKey = '';
  private cachedEffectiveAncestorIds: ReadonlySet<string> = new Set<string>();
  private cachedChildEmbedAncestorIdsKey = '';
  private cachedChildEmbedAncestorIds: ReadonlySet<string> = new Set<string>();

  public get EffectiveAncestorArtifactIds(): ReadonlySet<string> {
    const merged = new Set<string>();
    if (this.injectedAncestorIds) {
      for (const id of this.injectedAncestorIds) {
        if (id && id.trim()) {
          merged.add(id.trim().toLowerCase());
        }
      }
    }
    if (this.AncestorArtifactIDs) {
      for (const id of this.AncestorArtifactIDs) {
        if (id && id.trim()) {
          merged.add(id.trim().toLowerCase());
        }
      }
    }
    const key = Array.from(merged).sort().join('|');
    if (key !== this.cachedEffectiveAncestorIdsKey) {
      this.cachedEffectiveAncestorIdsKey = key;
      this.cachedEffectiveAncestorIds = merged;
    }
    return this.cachedEffectiveAncestorIds;
  }

  public get ChildEmbedAncestorIds(): ReadonlySet<string> {
    const next = new Set<string>(this.EffectiveAncestorArtifactIds);
    const currentArtifactId = this.artifactVersion?.ArtifactID?.trim().toLowerCase();
    if (currentArtifactId) {
      next.add(currentArtifactId);
    }
    const key = Array.from(next).sort().join('|');
    if (key !== this.cachedChildEmbedAncestorIdsKey) {
      this.cachedChildEmbedAncestorIdsKey = key;
      this.cachedChildEmbedAncestorIds = next;
    }
    return this.cachedChildEmbedAncestorIds;
  }

  private getComparableDeckJson(deck: SlideDeckSpec): string {
    const copy: SlideDeckSpec = {
      ...deck,
      UpdatedAt: undefined,
    };
    return JSON.stringify(copy);
  }

  // Brand Theme Seed Form State (Accept #4)
  public BrandSeedOrgName = 'Acme Enterprise';
  public BrandSeedPrimaryColor = '#0F766E';
  public BrandSeedAccentColor = '#F59E0B';
  public BrandSeedBackgroundColor = '#0F172A';

  // MJ: Brand Kits Selector State
  public AvailableBrandKits: MJBrandKitEntity[] = [];
  public IsLoadingBrandKits = false;
  public SelectedBrandKitID = '';
  public BrandKitApplyError = '';
  private hasLoadedBrandKits = false;
  private brandKitApplySequence = 0;

  // Live MJ Block & Inline OLE Whiteboard State
  private readonly blockResultsByBlockId = new Map<string, DocumentBlockExecutionResult>();
  private readonly embeddedArtifactVersions = new Map<string, MJArtifactVersionEntity>();
  private readonly embeddedArtifactTypes = new UUIDMap<string>();
  private readonly latestWorkbookVersions = new Map<string, MJArtifactVersionEntity>();
  private readonly inFlightEmbeddedVersionKeys = new Set<string>();

  public ShowSheetEmbedModal = false;
  public ShowUniversalEmbedPicker = false;
  private targetUniversalEmbedRegionID: string | null = null;
  private slideEmbedSpecCache = new Map<string, { key: string; spec: EmbedContractSpec }>();
  private targetSheetEmbedRegionID: string | null = null;
  public AvailableSpreadsheetArtifacts: Array<{ ID: string; Name: string }> = [];
  public SheetEmbedArtifactID = '';
  public SheetEmbedMode: 'chart' | 'range' = 'chart';
  public SheetEmbedWorksheetName = '';
  public SheetEmbedChartID = '';
  public SheetEmbedRange = 'A1:D8';
  public SheetEmbedPinVersion = false;
  public SheetEmbedWorkbookSheets: WorksheetSpec[] = [];
  public SheetEmbedLatestVersionID = '';
  public SheetEmbedLatestVersionNumber = 0;
  private readonly failedEmbeddedVersionMessages = new Map<string, string>();
  private readonly oleEditingRegionIds = new Set<string>();
  public PendingFreezeBlock: DocumentBlockSpec | null = null;
  public PendingFreezeRegion: SlideRegionSpec | null = null;

  // Anchored SlideRegion Comment State
  private threads: DocumentAnchoredThread[] = [];
  private readonly commentCounts = new Map<string, number>();
  public get AnchoredThreads(): DocumentAnchoredThread[] { return this.threads; }
  public set AnchoredThreads(value: DocumentAnchoredThread[]) {
    this.threads = value;
    this.commentCounts.clear();
    for (const thread of value) {
      if (thread.Status !== 'Open') continue;
      const id = this.parseSlideRegionAnchorKey(thread.AnchorKey).SlideID;
      this.commentCounts.set(id, (this.commentCounts.get(id) ?? 0) + 1);
    }
  }
  public PendingAnchorKey = 'slide-1:main';
  public PendingAnchorLabel = 'Slide 1 · Primary Content';
  public NewCommentDraft = '';

  // Markdown-to-Slides Conversion Modal (§ 5.2)
  public ShowMarkdownToDeckModal = false;
  public MarkdownConversionDraft = [
    '# Executive Cloud & AI Strategy',
    'Board presentation generated directly from an MJ Markdown Document.',
    '> Speaker Notes: Welcome the board and review our Q4 strategic pillars.',
    '',
    '## Core Architecture Pillars',
    '- Unified metadata governance across Docs, Slides, and Sheets',
    '- Real-time collaborative editing per slide and section',
    '- Live data views and queries scoped to each viewer',
    '',
    '## Live Portfolio Telemetry',
    ':::mj-block',
    '{"BlockID":"slide-blk-ev-1","Kind":"EntityView","Mode":"Live","Title":"Live Governed Artifacts","EntityName":"MJ: Artifacts","DisplayMode":"table"}',
    ':::',
  ].join('\n');

  // Presenter View Elapsed Timer & Full-Screen Presentation Controls (#1)
  public PresenterElapsedSeconds = 0;
  private presenterTimerHandle: ReturnType<typeof setInterval> | null = null;
  public IsBrowserFullscreen = false;
  public PresentationOverlayMode: 'none' | 'blackout' | 'whiteout' = 'none';
  public LaserPointerActive = false;
  public LaserPointerX = 50;
  public LaserPointerY = 50;
  public PresentHudVisible = true;
  public CurrentRevealStep = 0;
  public HasPopoutAudienceWindow = false;
  private jumpDigitBuffer = '';
  private jumpDigitTimer: ReturnType<typeof setTimeout> | null = null;
  private presentHudHideTimer: ReturnType<typeof setTimeout> | null = null;
  private fullscreenChangeHandler: (() => void) | null = null;
  private audienceChannel: BroadcastChannel | null = null;
  private popoutAudienceWindow: Window | null = null;

  // Last Exported .pptx & Offline HTML Package Audit Summaries (for deterministic E2E & unit verification)
  public LastExportedPptxPackage: SlideDeckPptxPackage | null = null;
  public LastExportedPptxSummary: {
    SlideCount: number;
    FrozenBlockCount: number;
    ByteLength: number;
  } | null = null;
  public LastExportedOfflineHtmlSummary: {
    SlideCount: number;
    FrozenBlockCount: number;
    EmbeddedImageCount: number;
    BrandKitApplied: boolean;
    ByteLength: number;
  } | null = null;
  public IsExportingOfflineHtml = false;
  public IsExportingPptx = false;
  private inFlightOfflineHtmlExport: Promise<StandaloneHtmlExportPackage> | null = null;
  private inFlightPptxExport: Promise<SlideDeckPptxPackage> | null = null;

  private session: DocumentCollaborationSession | null = null;
  private liveSyncUnavailable = false;
  private permissionUnsub: (() => void) | null = null;
  private readonly subs: Subscription[] = [];
  private sessionInitGeneration = 0;
  private isComponentDestroyed = false;

  private get hasPermissionToEdit(): boolean {
    if (this.IsHistoricalVersion || this.readonly || !this.CanDisplay) {
      return false;
    }
    if (this.ConnectionStatus === 'revoked') {
      return false;
    }
    if (this.artifactVersion?.ArtifactID) {
      if (this.ResolvedPermissions?.CanEdit !== true) {
        return false;
      }
      if (this.session && !this.session.CanEdit && this.ConnectionStatus === 'readonly') {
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
      this.session &&
      this.session.Transport === 'websocket' &&
      !this.session.HasCompletedInitialSync,
    );
  }

  public get LiveSyncUnavailable(): boolean {
    return this.liveSyncUnavailable || Boolean(this.session?.LiveSyncUnavailable);
  }

  public get IsEditable(): boolean {
    return !this.LiveSyncUnavailable && !this.IsWaitingForInitialCollabSync && this.hasPermissionToEdit;
  }

  public get CanComment(): boolean {
    if (this.ConnectionStatus === 'revoked') {
      return false;
    }
    if (this.artifactVersion?.ArtifactID) {
      return this.ResolvedPermissions?.CanRead === true;
    }
    return !this.readonly;
  }

  public get HasDisplayContent(): boolean {
    return this.Deck.Slides.length > 0;
  }

  public override get hasDisplayContent(): boolean {
    return this.Deck.Slides.length > 0;
  }

  public override get SupportsInlineEdit(): boolean {
    return true;
  }

  public override get SupportsVersionDiff(): boolean {
    return true;
  }

  public override GetVersionDiffComponentType(): Type<IArtifactVersionDiffViewer> {
    return SlidesVersionDiffComponent;
  }

  public override GetCurrentStateSnapshot(): DataSnapshot | null {
    if (!this.CanDisplay) return null;
    const serialized = SlideDeckEngine.Instance.SerializeDeckSpec(this.Deck);
    return CreateJsonSnapshot(serialized, this.Deck.Title || this.getDisplayTitle());
  }

  public override GetExportOptions(): ArtifactExportOption[] {
    return [
      { Key: 'pptx', Label: 'PowerPoint (.pptx)', Icon: 'fa-solid fa-file-powerpoint', Description: 'Every slide, with data snapshots' },
      { Key: 'html-offline', Label: 'Offline HTML (.html)', Icon: 'fa-solid fa-file-code', Description: 'Self-contained single-file presentation for offline presenting' },
      { Key: 'pdf-print', Label: 'Slides PDF', Icon: 'fa-solid fa-file-pdf', Description: 'Print slides without notes.' },
      { Key: 'pdf-handout', Label: 'Handout PDF (with Notes)', Icon: 'fa-solid fa-note-sticky', Description: 'Presenter handout with speaker notes.' },
    ];
  }

  public override async RunExport(key: string): Promise<void> {
    this.requireExportAccess();
    const scope = this.SceneScope;
    this.flushPendingEdits();
    if (!this.PresentationFrozenDeck && this.Deck) {
      const generation = this.sessionInitGeneration;
      const pending = this.loadSlideBlocks(this.Deck.Slides);
      if (pending.length) await Promise.all(pending);
      if (this.isComponentDestroyed || scope !== this.SceneScope || generation !== this.sessionInitGeneration) return;
    }
    if (key === 'pptx') {
      const deckToExport = this.PresentationFrozenDeck ?? this.Deck;
      if (this.needsRemoteAssets(deckToExport)) {
        await this.OnExportPptxAsync();
      } else {
        this.OnExportPptx();
      }
      return;
    }
    if (key === 'html-offline') {
      await this.OnExportOfflineHtml();
      return;
    }
    if (key === 'pdf-handout') {
      this.OnExportPdf(true);
      return;
    }
    if (key === 'pdf-print') {
      this.OnExportPdf();
      return;
    }
    return super.RunExport(key);
  }

  public get ActiveBrandKitName(): string {
    const theme = this.ActiveDeckForDisplay?.Theme;
    if (!theme) {
      return '';
    }
    if (theme.BrandName?.trim()) {
      return theme.BrandName.trim();
    }
    const brandKitId = theme.BrandKitID || this.ActiveDeckForDisplay?.Master?.BrandKitID;
    if (brandKitId) {
      const matched = this.AvailableBrandKits.find((k) => UUIDsEqual(k.ID, brandKitId));
      if (matched?.Name?.trim()) {
        return matched.Name.trim();
      }
    }
    return '';
  }

  public IsBrandKitActive(brandKitId: string): boolean {
    const activeId = this.ActiveDeckForDisplay?.Theme?.BrandKitID ?? this.ActiveDeckForDisplay?.Master?.BrandKitID;
    return Boolean(activeId && brandKitId && UUIDsEqual(activeId, brandKitId));
  }

  public get ActiveDeckForDisplay(): SlideDeckSpec {
    if (
      (this.WorkspaceMode === 'present' || this.WorkspaceMode === 'presenter') &&
      this.PresentationFrozenDeck
    ) {
      return this.PresentationFrozenDeck;
    }
    return this.Deck;
  }

  public get SafeTheme(): {
    BackgroundColor: string;
    SecondaryGradientColor: string;
    SurfaceColor: string;
    PrimaryColor: string;
    AccentColor: string;
    TextColor: string;
    MutedTextColor: string;
    HeadingFont: string;
    BodyFont: string;
    BackgroundStyle: SlideBackgroundStyle;
    CardRadiusPx: number;
    CardElevation: SlideCardElevation;
  } {
    const raw = this.ActiveDeckForDisplay.Theme;
    const engine = SlideDeckEngine.Instance;
    const surface = engine.SanitizeCssValue(raw?.SurfaceColor, '#f8fafc');
    return {
      BackgroundColor: engine.SanitizeCssValue(raw?.BackgroundColor, '#ffffff'),
      SecondaryGradientColor: engine.SanitizeCssValue(raw?.SecondaryGradientColor, surface),
      SurfaceColor: surface,
      PrimaryColor: engine.SanitizeCssValue(raw?.PrimaryColor, '#4f46e5'),
      AccentColor: engine.SanitizeCssValue(raw?.AccentColor, '#0ea5e9'),
      TextColor: engine.SanitizeCssValue(raw?.TextColor, '#0f172a'),
      MutedTextColor: engine.SanitizeCssValue(raw?.MutedTextColor, '#475569'),
      HeadingFont: engine.SanitizeCssValue(raw?.HeadingFont, 'Inter, system-ui, sans-serif'),
      BodyFont: engine.SanitizeCssValue(raw?.BodyFont, 'Inter, system-ui, sans-serif'),
      BackgroundStyle: raw?.BackgroundStyle ?? 'accent-strip',
      CardRadiusPx: typeof raw?.CardRadiusPx === 'number' ? Math.max(0, Math.min(32, raw.CardRadiusPx)) : 14,
      CardElevation: raw?.CardElevation ?? 'soft',
    };
  }

  public get MaxRevealStepOnDisplayedSlide(): number {
    let maxStep = 0;
    for (const r of this.DisplayedSlide?.Regions ?? []) {
      if (typeof r.RevealStep === 'number' && r.RevealStep > maxStep) {
        maxStep = r.RevealStep;
      }
    }
    return maxStep;
  }

  public IsRegionRevealed(region: SlideRegionSpec): boolean {
    if (!this.IsPresentationActive) {
      return true;
    }
    const step = region.RevealStep ?? 0;
    if (step <= 0 || this.MaxRevealStepOnDisplayedSlide === 0) {
      return true;
    }
    return this.CurrentRevealStep >= step;
  }

  public get ActiveSlideIndex(): number {
    const deck = this.ActiveDeckForDisplay;
    return this.pageIndex(deck).get(this.ActiveSlideID)?.Index ?? 0;
  }

  public get ActiveSlide(): SlideSpec {
    return this.pageIndex(this.Deck).get(this.ActiveSlideID)?.Slide ?? this.Deck.Slides[0];
  }

  public get DisplayedSlide(): SlideSpec {
    const deck = this.ActiveDeckForDisplay;
    return this.pageIndex(deck).get(this.ActiveSlideID)?.Slide ?? deck.Slides[0];
  }

  public get IsPresentationActive(): boolean {
    return this.WorkspaceMode === 'present' || this.WorkspaceMode === 'presenter';
  }

  public get CanNavigatePrevSlide(): boolean {
    if (this.IsPresentationActive && this.CurrentRevealStep > 0) {
      return true;
    }
    return this.findPrevNavigableSlideIndex(this.ActiveSlideIndex) >= 0;
  }

  public get CanNavigateNextSlide(): boolean {
    if (this.IsPresentationActive && this.CurrentRevealStep < this.MaxRevealStepOnDisplayedSlide) {
      return true;
    }
    return this.findNextNavigableSlideIndex(this.ActiveSlideIndex) >= 0;
  }

  public get NextSlidePreview(): SlideSpec | null {
    const deck = this.ActiveDeckForDisplay;
    const nextIdx = this.findNextNavigableSlideIndex(this.ActiveSlideIndex);
    return nextIdx >= 0 ? deck.Slides[nextIdx] : null;
  }

  public get FormattedPresenterElapsed(): string {
    const mins = Math.floor(this.PresenterElapsedSeconds / 60);
    const secs = this.PresenterElapsedSeconds % 60;
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }

  public get OpenThreadCount(): number {
    return this.AnchoredThreads.filter((t) => t.Status === 'Open').length;
  }

  /**
   * Exposes the active Yjs collaboration session for testing and parent inspection.
   */
  public get CollaborationSession(): DocumentCollaborationSession | null {
    return this.session;
  }

  public ngOnInit(): void {
    this.hasComponentInitialized = true;
    this.initializePresentationFromArtifactVersion();
    this.bindTouchPointerListenersOutsideZone();
  }

  private handleReadonlyInputChange(): void {
    if (
      !this.readonly &&
      this.ConnectionStatus === 'readonly' &&
      !this.AccessRevoked &&
      !this.PermissionVerifyError &&
      !this.LiveSyncUnavailable
    ) {
      if (!this.artifactVersion?.ArtifactID || this.ResolvedPermissions?.CanEdit === true) {
        const nextStatus =
          this.session?.Status && this.session.Status !== 'readonly'
            ? this.session.Status
            : 'local';
        this.ConnectionStatus = nextStatus;
      }
    }
    const nextCanEdit =
      !this.readonly &&
      !this.isGuestSnapshotMode &&
      this.ConnectionStatus !== 'revoked' &&
      !this.LiveSyncUnavailable &&
      (!this.artifactVersion?.ArtifactID || this.ResolvedPermissions?.CanEdit === true);
    this.session?.SetCanEdit(nextCanEdit);
    if (this.session) {
      this.ConnectionStatus = this.session.Status;
    }
    this.cdr.markForCheck();
  }

  public ngOnDestroy(): void {
    this.detachStageMedia();
    this.preparedMedia.clear();
    this.disposeStage();
    this.audience?.Destroy();
    this.isComponentDestroyed = true;
    this.clearExecutions();
    this.sessionInitGeneration++;
    if (this.pendingVersionSaveTimer) {
      clearTimeout(this.pendingVersionSaveTimer);
      this.pendingVersionSaveTimer = null;
    }
    if (this.focusedThreadPulseTimer) {
      clearTimeout(this.focusedThreadPulseTimer);
      this.focusedThreadPulseTimer = null;
    }
    this.clearAllAgentSubscriptions();
    this.wordDiffCache.clear();
    this.cleanupPresentationRuntime();
    this.unbindTouchPointerListeners();
    this.touchMenuMonitor.Destroy();
    this.stopMoreMenuDocumentListeners();
    this.destroyCollaborationSession();
  }

  public get CanUndo(): boolean {
    return this.IsEditable && Boolean(this.session?.CanUndo);
  }

  public get CanRedo(): boolean {
    return this.IsEditable && Boolean(this.session?.CanRedo);
  }

  public UndoDeck(): void {
    if (this.Composing || !this.CanUndo || !this.session) {
      return;
    }
    if (this.session.Undo()) {
      this.cdr.markForCheck();
    }
  }

  public RedoDeck(): void {
    if (this.Composing || !this.CanRedo || !this.session) {
      return;
    }
    if (this.session.Redo()) {
      this.cdr.markForCheck();
    }
  }

  @HostListener('document:keydown', ['$event'])
  public OnGlobalKeyDown(event: KeyboardEvent): void {
    if (this.Composing || event.isComposing) return;
    if (event.target instanceof Element && event.target.closest('video, audio')) return;
    if (this.ContextMenuOpen) {
      return;
    }

    const isCmdOrCtrl = event.metaKey || event.ctrlKey;
    if (isCmdOrCtrl && !event.altKey && event.key.toLowerCase() === 'k') {
      const targetEl = event.target instanceof HTMLElement ? event.target : null;
      const hostEl = this.hostElRef?.nativeElement ?? null;
      if (!hostEl || (targetEl && hostEl.contains(targetEl))) {
        event.preventDefault();
        event.stopPropagation();
        this.OpenCommandPalette();
      }
      return;
    }

    if (IsKeyboardContextMenuShortcut(event)) {
      const targetEl = event.target instanceof HTMLElement ? event.target : null;
      const hostEl = this.hostElRef?.nativeElement ?? null;
      const inHost =
        targetEl !== null &&
        (!hostEl || hostEl.contains(targetEl) || (targetEl === document.body && this.IsPresentationActive));
      if (targetEl && inHost && !IsNativeContextMenuTarget(targetEl)) {
        event.preventDefault();
        event.stopPropagation();
        this.openContextMenuForTargetElement(targetEl);
      }
      return;
    }

    if (this.WorkspaceMode === 'present' || this.WorkspaceMode === 'presenter') {
      const target = event.target instanceof HTMLElement ? event.target : null;
      const inEditable = Boolean(
        target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable),
      );
      if (inEditable) {
        return;
      }

      this.KeepPresentHudVisible();
      const key = event.key;
      const lower = key.toLowerCase();

      if (key === 'ArrowRight' || key === 'PageDown' || key === ' ') {
        if (key === ' ' && target && target.tagName === 'BUTTON') {
          return;
        }
        event.preventDefault();
        this.NextSlide();
      } else if (key === 'ArrowLeft' || key === 'PageUp' || key === 'Backspace') {
        event.preventDefault();
        this.PrevSlide();
      } else if (key === 'Home') {
        event.preventDefault();
        this.jumpToNavigableEdge('first');
      } else if (key === 'End') {
        event.preventDefault();
        this.jumpToNavigableEdge('last');
      } else if (lower === 'b') {
        event.preventDefault();
        this.TogglePresentationOverlay('blackout');
      } else if (lower === 'w') {
        event.preventDefault();
        this.TogglePresentationOverlay('whiteout');
      } else if (lower === 'l') {
        event.preventDefault();
        this.ToggleLaserPointer();
      } else if (lower === 'f') {
        event.preventDefault();
        this.ToggleBrowserFullscreen();
      } else if (/^[0-9]$/.test(key)) {
        event.preventDefault();
        this.bufferSlideJumpDigit(key);
      } else if (key === 'Enter' && this.jumpDigitBuffer.length > 0) {
        event.preventDefault();
        this.commitSlideJumpBuffer();
      } else if (key === 'Escape') {
        event.preventDefault();
        if (this.PresentationOverlayMode !== 'none') {
          this.TogglePresentationOverlay('none');
        } else {
          this.ExitPresentationMode();
        }
      }
      return;
    }

    if (!this.IsEditable) {
      return;
    }
    const isMod = event.metaKey || event.ctrlKey;
    if (!isMod || event.altKey) {
      return;
    }
    const target = event.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
      return;
    }
    const key = event.key.toLowerCase();
    if (key === 'z' && !event.shiftKey) {
      if (this.CanUndo) {
        event.preventDefault();
        this.UndoDeck();
      }
    } else if ((key === 'z' && event.shiftKey) || (key === 'y' && !event.shiftKey && event.ctrlKey)) {
      if (this.CanRedo) {
        event.preventDefault();
        this.RedoDeck();
      }
    }
  }

  public ToggleFilmstrip(): void {
    this.ShowFilmstrip = !this.ShowFilmstrip;
    this.persistWorkspacePreferences();
  }

  /**
   * Maps host-synchronized {@link ArtifactViewerViewMode} (`NW-6`) onto Slides workspace modes & drawers.
   */
  protected override onViewerViewModeChanged(mode: ArtifactViewerViewMode): void {
    switch (mode) {
      case 'present':
        this.EnterPresentationMode('present');
        break;
      case 'diff':
        this.SetWorkspaceMode('diff');
        break;
      case 'suggest':
        this.SetWorkspaceMode('edit');
        this.RightDrawerTab = 'comments';
        this.cdr.markForCheck();
        break;
      case 'edit':
        this.SetWorkspaceMode('edit');
        break;
    }
  }

  /**
   * Navigates to target slide/region and optionally opens the comments drawer,
   * clears restrictive filters, and focuses/pulses the targeted thread or suggestion card (`NW-6`).
   */
  protected override onNavigationAnchorChanged(anchor: ArtifactNavigationAnchor): void {
    const slides = this.Deck?.Slides ?? [];
    const targetThread = anchor.ConversationID
      ? this.AnchoredThreads.find((t) => UUIDsEqual(t.ConversationID, anchor.ConversationID))
      : undefined;
    const targetSuggestion = anchor.SuggestionID
      ? this.SharedSuggestions.find((s) => UUIDsEqual(s.SuggestionID, anchor.SuggestionID))
      : undefined;

    let targetSlide: SlideSpec | undefined;
    if (anchor.SlideID) {
      targetSlide = slides.find((s) => UUIDsEqual(s.SlideID, anchor.SlideID));
    } else if (typeof anchor.SlideNumber === 'number') {
      targetSlide = slides.find((s) => s.SlideNumber === anchor.SlideNumber);
    } else if (targetThread) {
      const parsed = this.parseSlideRegionAnchorKey(targetThread.AnchorKey);
      if (parsed.SlideID) {
        targetSlide = slides.find((s) => UUIDsEqual(s.SlideID, parsed.SlideID));
      }
    } else if (targetSuggestion) {
      targetSlide =
        slides.find((s) => UUIDsEqual(s.SlideID, targetSuggestion.SlideID)) ??
        (typeof targetSuggestion.SlideNumber === 'number'
          ? slides.find((s) => s.SlideNumber === targetSuggestion.SlideNumber)
          : undefined);
    }

    if (targetSlide) {
      this.SelectSlide(targetSlide.SlideID);
      const elementToFocus =
        anchor.ElementID ||
        (targetThread ? this.parseSlideRegionAnchorKey(targetThread.AnchorKey).RegionID : '') ||
        targetSuggestion?.RegionID ||
        '';
      if (elementToFocus) {
        this.OnFocusSlideElement(targetSlide.SlideID, elementToFocus);
      }
    } else if (anchor.ElementID && this.ActiveSlide) {
      this.OnFocusSlideElement(this.ActiveSlide.SlideID, anchor.ElementID);
    }

    if (anchor.OpenComments || anchor.ConversationID || anchor.SuggestionID) {
      if (this.WorkspaceMode === 'present') {
        this.SetWorkspaceMode('edit');
      }
      this.RightDrawerTab = 'comments';
      if (anchor.ConversationID) {
        this.relaxFiltersForDeepLinkedThread(targetThread, targetSlide?.SlideID);
        const focusedId = targetThread?.ConversationID ?? anchor.ConversationID;
        this.focusAndPulseThreadCard(focusedId);
      } else if (anchor.SuggestionID) {
        this.relaxFiltersForDeepLinkedSuggestion(targetSuggestion, targetSlide?.SlideID);
        const sugId = targetSuggestion?.SuggestionID ?? anchor.SuggestionID;
        this.scrollElementIntoViewSoon(`[data-testid="slides-suggestion-card-${sugId}"]`);
      }
      this.cdr.markForCheck();
    }
  }

  /**
   * Recomputes drift summaries when server-verified snapshot provenance map changes (`NW-1`).
   */
  protected override onPreVerifiedFrozenSnapshotsChanged(): void {
    this.SceneRevision++;
    this.chartCache = new WeakMap();
    this.guestGrants.clear();
    this.clearExecutions();
    this.inFlightOfflineHtmlExport = this.inFlightPptxExport = null;
    this.IsExportingPptx = this.IsExportingOfflineHtml = false;
    if (this.IsPresentationActive && this.CanDisplay) {
      this.freezePresentation();
      this.broadcastPresentationState();
    } else if (this.hasComponentInitialized && this.CanDisplay) this.primeVisibleSlides();
    this.refreshDriftSummariesForActiveSlide();
    this.cdr.markForCheck();
  }

  public SetWorkspaceMode(mode: SlideWorkspaceMode): void {
    if (this.Composing) return;
    if (this.WorkspaceMode === 'source' && mode !== 'source' && this.isRawJsonDirty) {
      if (!this.ApplyRawJsonSource()) {
        return;
      }
    }
    this.flushPendingEdits();
    if (mode === 'present' || mode === 'presenter') {
      this.EnterPresentationMode(mode);
      return;
    }
    if (this.IsPresentationActive) this.ExitPresentationMode();
    this.presentationRequest++;
    this.WorkspaceMode = mode;
    if (mode === 'source' && !this.isRawJsonDirty) {
      this.RawDeckJsonText = SlideDeckEngine.Instance.SerializeDeckSpec(this.Deck);
      this.RawJsonErrorMessage = '';
    } else if (mode === 'diff') {
      this.recomputeDiff();
    }
    this.persistWorkspacePreferences();
    this.cdr.markForCheck();
  }

  private prepareDisplay(deck: SlideDeckSpec) {
    const verification = this.collectExportVerificationContext(deck);
    const live = new Map<string, DocumentBlockExecutionResult>();
    for (const slide of deck.Slides) for (const region of slide.Regions) {
      for (const block of GetSlideRegionBlocks(region)) {
        if (block.Mode !== 'Live' || this.isGuestSnapshotMode) continue;
        const id = SlideBlockOccurrenceKey(slide, region, block);
        const result = this.currentResult(block, region.RegionID, slide.SlideID);
        if (result) live.set(id, result);
      }
    }
    return PrepareSlideDeckForExport(deck, live, {
      ...verification, HostArtifactID: verification.HostArtifactId, ExportedBy: this.getCurrentUserSummary(),
      ContextUser: this.getSafeCurrentUser(), Provider: this.getSafeProvider(),
      ProjectFrozenSnapshotForViewer: block => this.projectFrozenSlideBlockForViewer(block),
    });
  }

  // This is the only owner of authenticated media URLs. Do not put them on a deck or sync payload.
  private preparedMedia = new Map<string, PreparedMediaPlayback>();
  public readonly EnsureControls = EnsureMediaPlaybackControls;

  public get SpeakerPreview(): boolean {
    return this.WorkspaceMode === 'presenter' || this.HasPopoutAudienceWindow;
  }

  private preparePresentationMedia(request: number, scope: string) {
    const provider = this.getSafeProvider();
    const user = this.getSafeCurrentUser();
    if (this.isGuestSnapshotMode || !provider || !user) return;
    const deck = this.Deck;
    const occurrences: SlideMediaCandidate[] = [];
    const counts = IndexSlideBlockOccurrences(deck);
    for (const slide of deck.Slides) for (const region of slide.Regions) {
      for (const block of GetSlideRegionBlocks(region)) {
        if (!this.IsInlineOleArtifactBlock(block) || !block.ArtifactID ||
            this.validateEmbeddedArtifactDepthAndCycle(block.ArtifactID)) continue;
        const key = SlideBlockOccurrenceKey(slide, region, block);
        if (counts.get(key) !== 1 || this.deniedResult(this.currentResult(block, region.RegionID, slide.SlideID)) ||
            this.GetBlockPreVerifiedSnapshot(block, region.RegionID, slide.SlideID)?.Verified === false ||
            (block.Mode === 'Frozen' && (!block.VersionID || !this.IsSnapshotVerified(block, region.RegionID, slide.SlideID)))) continue;
        occurrences.push({ OccurrenceKey: key, Block: block });
      }
    }
    if (!occurrences.length) return;
    return PrepareSlideMedia(provider, user, occurrences, () =>
      request === this.presentationRequest && scope === this.SceneScope && deck === this.Deck && !this.isComponentDestroyed);
  }

  public PreparedMediaFor(region: SlideRegionSpec, block: DocumentBlockSpec): PreparedMediaPlayback | null {
    if (!this.CanDisplay || this.isGuestSnapshotMode || !this.IsPresentationActive || !this.IsInlineOleArtifactBlock(block) ||
        (block.Mode === 'Frozen' && !this.IsSnapshotVerified(block, region.RegionID, this.DisplayedSlide.SlideID))) return null;
    const media = this.preparedMedia.get(SlideBlockOccurrenceKey(this.DisplayedSlide, region, block));
    const rendition = block.RenditionID ?? region.RenditionID;
    if (!media || !UUIDsEqual(media.ArtifactID, block.ArtifactID) ||
        (rendition && !UUIDsEqual(rendition, media.RenditionID)) ||
        (block.VersionID && !UUIDsEqual(media.ArtifactVersionID, block.VersionID))) return null;
    return media;
  }

  public OnMediaError(media: PreparedMediaPlayback): void {
    if (this.preparedMedia.get(media.OccurrenceKey) !== media) return;
    this.preparedMedia.delete(media.OccurrenceKey);
    this.broadcastPresentationState();
    this.cdr.markForCheck();
  }

  private detachStageMedia(keepImages = false): void {
    const stage = this.activeStageRef?.nativeElement;
    stage?.querySelectorAll('.mj-slide-prepared').forEach(host => {
      if (!keepImages || !host.querySelector('img')) PauseAndDetachMediaElements(host);
    });
  }

  private freezePresentation(): boolean {
    // A refresh must authorize the source occurrence again, independently of previous projected keys.
    this.PresentationFrozenDeck = null;
    this.verifiedPresentationProjectedKeys.clear();
    try {
      const prepared = this.prepareDisplay(this.Deck);
      const output = ExpandSlidesForOverflowSafeOutput(prepared.FrozenDeck, prepared.Verification);
      this.verifiedPresentationProjectedKeys = prepared.Verification.ProjectedSnapshotKeys;
      this.PresentationFrozenDeck = output;
      return true;
    } catch (error) {
      this.StatusBannerMessage = error instanceof Error ? error.message : 'Split overflowing content before presenting.';
      if (this.IsPresentationActive) this.ExitPresentationMode();
      else this.exitShellFullscreen();
      this.cdr.markForCheck();
      return false;
    }
  }

  /**
   * Enters Presentation Mode or Presenter View (`O6`), automatically freezing all live MJ blocks
   * with the viewer's current rendered data so numbers do not shift mid-presentation.
   */
  public async EnterPresentationMode(mode: 'present' | 'presenter', startSlideId?: string): Promise<void> {
    if (this.Composing || !this.CanDisplay) return;
    const scope = this.SceneScope;
    this.flushPendingEdits();
    const alreadyPresenting =
      (this.WorkspaceMode === 'present' || this.WorkspaceMode === 'presenter') &&
      this.PresentationFrozenDeck !== null;
    if (startSlideId) {
      this.SelectSlide(startSlideId);
    }
    const request = ++this.presentationRequest;
    if (!alreadyPresenting) {
      const pending = this.loadSlideBlocks(this.Deck.Slides);
      if (pending.length) {
        if (mode === 'present') this.requestShellFullscreen();
        await Promise.all(pending);
        if (this.presentationRequest !== request || this.isComponentDestroyed) return;
      }
      if (this.Composing || !this.CanDisplay || scope !== this.SceneScope) return;
      const source = this.Deck;
      const preparing = this.preparePresentationMedia(request, scope);
      if (preparing && mode === 'present' && !pending.length) this.requestShellFullscreen();
      const media = preparing ? await preparing : new Map<string, PreparedMediaPlayback>();
      if (this.presentationRequest !== request || this.isComponentDestroyed || this.Composing || source !== this.Deck ||
          !this.CanDisplay || scope !== this.SceneScope || !this.freezePresentation()) return;
      this.preparedMedia = media;
      this.PresentationRefreshCount = 0;
      this.PresentationFrozenAt = new Date();
      this.CurrentRevealStep = 0;
      this.PresentationOverlayMode = 'none';
      this.LaserPointerActive = false;
    }
    if (alreadyPresenting && mode !== this.WorkspaceMode) this.detachStageMedia(true);
    this.WorkspaceMode = mode;
    if (mode === 'presenter') {
      this.startPresenterTimer(!alreadyPresenting);
    } else {
      this.stopPresenterTimer();
    }
    this.ensureFullscreenListener();
    this.ensureBroadcastChannel();
    if (mode === 'present' && !alreadyPresenting) {
      this.requestShellFullscreen();
    }
    this.KeepPresentHudVisible();
    this.broadcastPresentationState();
    this.cdr.markForCheck();
  }

  /**
   * One-click live data refresh during Presentation Mode or Presenter View (`O6`).
   */
  public async RefreshLiveBlocksDuringPresentation(): Promise<void> {
    if (!this.CanDisplay || !this.IsPresentationActive) return;
    const request = ++this.presentationRequest;
    const scope = this.SceneScope;
    await this.executeAllLiveBlocksInDeck(this.Deck, true);
    if (request !== this.presentationRequest || scope !== this.SceneScope || !this.freezePresentation()) return;
    this.PresentationRefreshCount++;
    const prevTime = this.PresentationFrozenAt?.getTime() ?? 0;
    const nowTime = Date.now();
    this.PresentationFrozenAt = new Date(nowTime > prevTime ? nowTime : prevTime + 1);
    this.broadcastPresentationState();
    this.cdr.markForCheck();
  }

  public ExitPresentationMode(): void {
    if (this.Composing) return;
    this.presentationRequest++;
    this.detachStageMedia();
    this.preparedMedia.clear();
    this.stopPresenterTimer();
    if (this.PresentationFrozenDeck && !this.pageIndex(this.Deck).has(this.ActiveSlideID)) {
      // Continuations have output-only IDs. Return to the nearest preceding authored slide.
      for (let i = this.ActiveSlideIndex; i >= 0; i--) {
        const id = this.PresentationFrozenDeck.Slides[i]?.SlideID;
        if (this.pageIndex(this.Deck).has(id)) { this.ActiveSlideID = id; break; }
      }
    }
    this.PresentationFrozenDeck = null;
    this.PresentationFrozenAt = null;
    this.verifiedPresentationProjectedKeys.clear();
    this.PresentationOverlayMode = 'none';
    this.LaserPointerActive = false;
    this.CurrentRevealStep = 0;
    this.clearPresentTimers();
    this.exitShellFullscreen();
    this.WorkspaceMode = 'edit';
    this.broadcastPresentationState();
    this.cdr.markForCheck();
  }

  public ToggleBrowserFullscreen(): void {
    if (this.IsBrowserFullscreen) {
      this.exitShellFullscreen();
    } else {
      this.ensureFullscreenListener();
      this.requestShellFullscreen();
    }
    this.cdr.markForCheck();
  }

  public TogglePresentationOverlay(mode: 'none' | 'blackout' | 'whiteout'): void {
    this.PresentationOverlayMode = this.PresentationOverlayMode === mode ? 'none' : mode;
    if (this.PresentationOverlayMode !== 'none') this.detachStageMedia();
    this.broadcastPresentationState();
    this.cdr.markForCheck();
  }

  public ToggleLaserPointer(): void {
    this.LaserPointerActive = !this.LaserPointerActive;
    this.broadcastPresentationState();
    this.cdr.markForCheck();
  }

  public KeepPresentHudVisible(): void {
    if (!this.IsPresentationActive) {
      return;
    }
    this.PresentHudVisible = true;
    if (this.presentHudHideTimer) {
      clearTimeout(this.presentHudHideTimer);
      this.presentHudHideTimer = null;
    }
    if (this.WorkspaceMode === 'present') {
      this.presentHudHideTimer = setTimeout(() => {
        this.PresentHudVisible = false;
        this.cdr.markForCheck();
      }, 2800);
    }
  }

  public OnPresentShellPointerMove(event: MouseEvent): void {
    if (!this.IsPresentationActive) {
      return;
    }
    this.KeepPresentHudVisible();
    const canvas = this.activeStageRef?.nativeElement.closest<HTMLElement>('.mj-stage-canvas');
    if (!this.LaserPointerActive || !canvas) return;
    const point = ToLogicalCoordinates(event, canvas, this.ActiveRenderPlan.Geometry.Canvas);
    if (!point) return;
    this.LaserPointerX = point.U * 100;
    this.LaserPointerY = point.V * 100;
    this.broadcastPresentationState();
  }

  /**
   * Opens a clean second-screen Audience window synchronized in real time via `BroadcastChannel`
   * (zero `localStorage` used, per AGENTS.md § 9).
   */
  public OpenAudienceStageWindow(): void {
    if (!this.CanDisplay) return;
    if (typeof window === 'undefined' || typeof window.open !== 'function') {
      return;
    }
    this.ensureBroadcastChannel();
    const channelName = this.getSyncChannelName();
    const win = window.open('', `mj-slides-audience-${channelName}`, 'width=1280,height=720');
    if (!win) {
      return;
    }
    try {
      this.audience?.Destroy();
      const stage = new AudienceStage(win.document, this.hostElRef?.nativeElement ?? document.documentElement);
      this.audience = stage;
      this.popoutAudienceWindow = win;
      this.HasPopoutAudienceWindow = true;
      this.detachStageMedia(true);
      win.addEventListener('pagehide', () => {
        if (this.audience !== stage) return;
        stage.Destroy();
        this.audience = undefined;
        this.HasPopoutAudienceWindow = false;
        this.popoutAudienceWindow = null;
        this.cdr.markForCheck();
      }, { once: true });
    } catch {
      return; // Cross-origin or sandboxed window.
    }
    this.broadcastPresentationState();
    this.cdr.markForCheck();
  }

  public SelectSlide(slideId: string): void {
    if (this.Composing) return;
    if (this.ActiveSlideID !== slideId) {
      this.flushPendingEdits();
      if (this.IsPresentationActive) this.detachStageMedia();
      this.dirtyRegionIds.clear();
    }
    this.ActiveSlideID = slideId;
    this.primeVisibleSlides();
    this.CurrentRevealStep = 0;
    const slide = this.DisplayedSlide;
    this.FocusedRegionID = slide.Regions[0]?.RegionID ?? 'main';
    this.PendingAnchorKey = `${slide.SlideID}:${this.FocusedRegionID}`;
    this.PendingAnchorLabel = `Slide ${slide.SlideNumber} · ${slide.Regions[0]?.Label ?? 'Primary Content'}`;
    this.session?.SetActiveBlock(this.PendingAnchorKey);
    this.ShowDriftComparePopover = false;
    this.refreshDriftSummariesForActiveSlide();
    this.SelectionChanged.emit({
      domain: 'slides',
      slideId: slide.SlideID,
      slideNumber: slide.SlideNumber,
      elementId: this.FocusedRegionID || undefined,
    });
    if (this.IsPresentationActive) {
      this.broadcastPresentationState();
    }
    this.cdr.markForCheck();
  }

  private flushPendingEdits(): void {
    if (this.Composing) return;
    for (const edit of [...this.pendingEditors.values()]) {
      this.commitEditor(edit);
    }
  }

  private completeBlur(event: FocusEvent, field: SlideInlineEdit['Field'], slideId?: string, regionId?: string): void {
    if (this.Composing || !(event.target instanceof HTMLElement)) return;
    const editor = event.target;
    const edit = this.pendingEditors.get(editor);
    // Detached programmatic editors can signal input by region ID without a DOM event target.
    if (edit) this.commitEditor(edit);
    else if (regionId && this.dirtyRegionIds.delete(regionId)) {
      this.commitEditor({ Editor: editor, Field: field, SlideID: slideId ?? this.editingSlideId ?? this.ActiveSlideID, RegionID: regionId });
    }
  }

  /** Complete bookkeeping even for a no-op, reverted edit or remotely removed destination. */
  private commitEditor(edit: SlideInlineEdit): void {
    const { SlideID, Field, RegionID, Editor } = edit;
    this.pendingEditors.delete(Editor);
    this.editingSlideId = null;
    this.cdr.markForCheck();
    if (!this.IsEditable || this.WorkspaceMode !== 'edit') return;
    const slide = this.Deck.Slides.find(item => item.SlideID === SlideID);
    if (!slide) return;
    const raw = Editor.innerText ?? Editor.textContent ?? '';
    if (Field === 'Title' || Field === 'Subtitle') {
      const original = slide[Field] ?? '';
      // innerText can collapse edge spaces under the headline's pre-line styling.
      if (raw === original || (raw === original.trim() && Editor.textContent === original)) return;
      const text = raw.trim();
      if (Field === 'Title' && !text && slide.Layout !== 'Blank') {
        if (Editor.innerText != null) Editor.innerText = original;
        else Editor.textContent = original;
        return;
      }
      if (text !== original) this.applySingleSlideMetadataPatch(SlideID, { [Field]: text });
      if (raw !== text) Editor.textContent = text;
      return;
    }
    const text = raw.trim();
    const region = slide.Regions.find(item => item.RegionID === RegionID);
    if (!region) return;
    const value = Field === 'MarkdownContent' ? this.convertEditableRegionDomToMarkdown(Editor, region) :
      Field === 'QuoteAttribution' ? text.replace(/^—\s*/, '') : text;
    if (value !== (region[Field] ?? '')) {
      this.applySingleSlideRegionPatch(SlideID, { RegionID: region.RegionID, [Field]: value });
    }
  }

  public PrevSlide(): void {
    if (this.IsPresentationActive && this.CurrentRevealStep > 0) {
      const step = this.CurrentRevealStep;
      this.activeStageRef?.nativeElement.querySelectorAll('[data-reveal-step="' + step + '"] .mj-slide-prepared')
        .forEach(host => PauseAndDetachMediaElements(host));
      this.CurrentRevealStep--;
      this.broadcastPresentationState();
      this.cdr.markForCheck();
      return;
    }
    const targetIdx = this.findPrevNavigableSlideIndex(this.ActiveSlideIndex);
    if (targetIdx >= 0) {
      const target = this.ActiveDeckForDisplay.Slides[targetIdx];
      this.SelectSlide(target.SlideID);
      if (this.IsPresentationActive) {
        this.CurrentRevealStep = this.MaxRevealStepOnDisplayedSlide;
        this.broadcastPresentationState();
        this.cdr.markForCheck();
      }
    }
  }

  public NextSlide(): void {
    const maxStep = this.MaxRevealStepOnDisplayedSlide;
    if (this.IsPresentationActive && maxStep > 0 && this.CurrentRevealStep < maxStep) {
      this.CurrentRevealStep++;
      this.broadcastPresentationState();
      this.cdr.markForCheck();
      return;
    }
    const targetIdx = this.findNextNavigableSlideIndex(this.ActiveSlideIndex);
    if (targetIdx >= 0) {
      const target = this.ActiveDeckForDisplay.Slides[targetIdx];
      this.SelectSlide(target.SlideID);
    }
  }

  /**
   * Auto-polishes the active slide deterministically (`BeautifySlide`), syncing via Yjs (`Accept #1`).
   */
  public get ActiveSlideLayoutLabel(): string {
    const meta = this.LayoutCatalog.find((m) => m.Kind === this.ActiveSlide.Layout);
    return meta?.Label ?? this.ActiveSlide.Layout;
  }

  public CycleActiveSlideTransition(): void {
    if (this.Composing) return;
    const transitions: ReadonlyArray<SlideTransitionKind> = ['none', 'fade', 'slide', 'zoom'];
    const current = this.ActiveSlide.Transition || 'fade';
    const next = transitions[(transitions.indexOf(current) + 1) % transitions.length];
    this.OnChangeActiveSlideTransition(next);
  }

  public OpenCommandPalette(): void {
    this.ShowMoreToolsMenu = false;
    this.ShowDesignPopover = false;
    this.ShowCommandPalette = true;
    this.cdr.markForCheck();
  }

  public get SlidesCommandPaletteItems(): ArtifactCommandPaletteItem[] {
    const items: ArtifactCommandPaletteItem[] = [
      {
        Id: 'present',
        Label: 'Present Fullscreen',
        Category: 'Present',
        Icon: 'fa-play',
        Description: 'Start full-screen slide presentation',
      },
      {
        Id: 'presenter',
        Label: 'Open Presenter View',
        Category: 'Present',
        Icon: 'fa-chalkboard-user',
        Description: 'Speaker notes, next-slide cockpit & timer',
      },
      {
        Id: 'polish-slide',
        Label: 'Polish Active Slide',
        Category: 'Design',
        Icon: 'fa-sparkles',
        Disabled: !this.CanEditSlideElements,
        Description: 'Auto-improve spacing, KPI cards, and reveal steps',
      },
      {
        Id: 'toggle-filmstrip',
        Label: this.ShowFilmstrip ? 'Hide Slide Sorter Filmstrip' : 'Show Slide Sorter Filmstrip',
        Category: 'View',
        Icon: 'fa-film',
      },
      {
        Id: 'comments',
        Label: `Toggle Comments (${this.OpenThreadCount})`,
        Category: 'Review',
        Icon: 'fa-comments',
      },
      {
        Id: 'lock-slide',
        Label: this.ActiveSlide.Locked ? 'Unlock Current Slide' : 'Lock Current Slide',
        Category: 'Permissions',
        Icon: this.ActiveSlide.Locked ? 'fa-lock-open' : 'fa-lock',
        Disabled: !this.CanToggleCurrentSlideLock,
      },
    ];

    for (const item of this.AllToolbarItems) {
      if (!items.some((existing) => existing.Id === `tb:${item.Key}`)) {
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
    }

    for (const layoutMeta of this.LayoutCatalog) {
      items.push({
        Id: `layout:${layoutMeta.Kind}`,
        Label: `Layout: ${layoutMeta.Label}`,
        Category: 'Layout',
        Icon: 'fa-table-columns',
        Active: this.ActiveSlide.Layout === layoutMeta.Kind,
        Disabled: !this.CanEditSlideElements,
      });
    }

    for (const preset of this.ThemePresets) {
      items.push({
        Id: `theme:${preset.ThemeID}`,
        Label: `Theme: ${preset.ThemeID}`,
        Category: 'Theme',
        Icon: 'fa-palette',
        Active: this.Deck.Theme.ThemeID === preset.ThemeID,
        Disabled: !this.IsEditable,
      });
    }
    return items;
  }

  public ExecuteSlidePaletteCommand(commandId: string): void {
    if (this.Composing) return;
    if (commandId === 'present') {
      this.SetWorkspaceMode('present');
      return;
    }
    if (commandId === 'presenter') {
      this.SetWorkspaceMode('presenter');
      return;
    }
    if (commandId === 'polish-slide') {
      this.OnPolishActiveSlide();
      return;
    }
    if (commandId === 'toggle-filmstrip') {
      this.ToggleFilmstrip();
      return;
    }
    if (commandId === 'comments') {
      this.ToggleRightDrawer('comments');
      return;
    }
    if (commandId === 'lock-slide') {
      this.ToggleCurrentSlideLock();
      return;
    }
    if (commandId.startsWith('tb:')) {
      const key = commandId.slice(3) as SlidesToolbarItemKey;
      const found = this.AllToolbarItems.find((i) => i.Key === key);
      if (found) {
        this.ExecuteToolbarItem(found, false);
      }
      return;
    }
    if (commandId.startsWith('layout:')) {
      this.OnChangeActiveSlideLayout(commandId.slice(7) as SlideLayoutKind);
      return;
    }
    if (commandId.startsWith('theme:')) {
      this.OnSelectThemePreset(commandId.slice(6));
    }
  }

  public OnPolishActiveSlide(): void {
    if (this.Composing || !this.IsEditable || !this.CanEditSlideElements) {
      return;
    }
    this.flushPendingEdits();
    const lockCtx = this.buildLockContext();
    try {
      const res = SlideDeckEngine.Instance.BeautifySlide(this.Deck, this.ActiveSlide.SlideID, lockCtx);
      if (!res.UpdatedSlide) {
        return;
      }
      this.Deck = res.Deck;
      this.session?.UpdateSlideInDeck(res.UpdatedSlide, this.Deck);
      this.session?.UpdateDeckMeta(this.Deck);
      this.syncRawDeckJson();
      this.FocusedRegionID = res.UpdatedSlide.Regions[0]?.RegionID ?? this.FocusedRegionID;
      if (res.Improvements.length > 0) {
        this.notificationService?.CreateSimpleNotification(
          `Slide polished: ${res.Improvements[0]}`,
          'success',
          2600,
        );
      }
      this.cdr.markForCheck();
    } catch (err) {
      this.StatusBannerMessage = err instanceof Error ? err.message : String(err);
      this.cdr.markForCheck();
    }
  }

  public OnChangeActiveSlideTransition(transition: SlideTransitionKind): void {
    if (this.Composing || !this.CanEditSlideElements) {
      return;
    }
    this.applySingleSlideMetadataPatch(this.ActiveSlide.SlideID, { Transition: transition });
  }

  private findPrevNavigableSlideIndex(fromIdx: number): number {
    const slides = this.ActiveDeckForDisplay.Slides;
    for (let i = fromIdx - 1; i >= 0; i--) {
      if (!this.IsPresentationActive || !slides[i].Hidden) {
        return i;
      }
    }
    return -1;
  }

  private findNextNavigableSlideIndex(fromIdx: number): number {
    const slides = this.ActiveDeckForDisplay.Slides;
    for (let i = fromIdx + 1; i < slides.length; i++) {
      if (!this.IsPresentationActive || !slides[i].Hidden) {
        return i;
      }
    }
    return -1;
  }

  public ToggleRightDrawer(tab: 'theme' | 'comments'): void {
    this.RightDrawerTab = this.RightDrawerTab === tab ? 'none' : tab;
    if (this.RightDrawerTab === 'theme' && !this.hasLoadedBrandKits && !this.IsLoadingBrandKits) {
      void this.LoadAvailableBrandKits();
    }
    this.persistWorkspacePreferences();
    this.cdr.markForCheck();
  }

  public ToggleDesignPopover(): void {
    this.ShowDesignPopover = !this.ShowDesignPopover;
    if (this.ShowDesignPopover && !this.hasLoadedBrandKits && !this.IsLoadingBrandKits) {
      void this.LoadAvailableBrandKits();
    }
    this.cdr.markForCheck();
  }

  /**
   * Adds a new slide right after the currently active slide and syncs via Yjs (`Accept #1`).
   */
  public OnAddSlide(layout: SlideLayoutKind = 'TitleAndBody'): void {
    this.InsertSlideAfter(layout);
  }

  public OnDuplicateActiveSlide(): void {
    this.DuplicateSlideById(this.ActiveSlide.SlideID);
  }

  public OnDeleteActiveSlide(): void {
    if (!this.IsEditable || this.Deck.Slides.length <= 1) {
      return;
    }
    this.DeleteSlideById(this.ActiveSlide.SlideID);
  }

  /**
   * Moves a slide up (`-1`) or down (`+1`) in the filmstrip rail and broadcasts the new
   * `slideOrder` (`Y.Array`) without overwriting any slide's content (`Accept #1`).
   */
  public FocusedCardID = '';

  public FocusCard(id: string, event: FocusEvent): void {
    this.FocusedCardID = id;
    (event.currentTarget as HTMLElement).scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }

  public OnFilmstripKey(event: KeyboardEvent, id: string): void {
    if (event.target !== event.currentTarget || event.isComposing || this.Composing) return;
    if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault();
      this.SelectSlide(id);
    } else if (event.altKey && this.IsEditable && this.WorkspaceMode === 'edit' &&
               ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
      event.preventDefault();
      const card = event.currentTarget as HTMLElement;
      this.OnMoveSlide(id, ['ArrowLeft', 'ArrowUp'].includes(event.key) ? -1 : 1);
      this.cdr.detectChanges();
      card.focus({ preventScroll: true });
      card.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    }
  }

  public OnMoveSlide(slideId: string, delta: -1 | 1): void {
    if (this.Composing || !this.IsEditable) {
      return;
    }
    this.flushPendingEdits();
    this.commitSlideOrder(SlideDeckEngine.Instance.MoveSlide(this.Deck, slideId, delta));
  }

  private commitSlideOrder(proposed: SlideDeckSpec, focusSlideID?: string): void {
    if (!this.canApplyStructure(proposed)) return;
    this.Deck = proposed;
    if (focusSlideID) this.SelectSlide(focusSlideID);
    this.session?.ReorderSlidesInDeck(proposed.Slides.map(slide => slide.SlideID), proposed);
    this.syncRawDeckJson();
    this.cdr.markForCheck();
  }

  // =========================================================================
  // Touch Long-Press & Right-Click Context Menu Support
  // =========================================================================

  private bindTouchPointerListenersOutsideZone(): void {
    this.unbindTouchPointerListeners();
    const hostEl = this.hostElRef?.nativeElement ?? null;
    if (!hostEl || typeof hostEl.addEventListener !== 'function') {
      return;
    }
    const onDown = (event: PointerEvent): void => this.OnTouchPointerDown(event);
    const onMove = (event: PointerEvent): void => this.OnTouchPointerMove(event);
    const onUp = (event: PointerEvent): void => this.OnTouchPointerUp(event);
    const onCancel = (event: PointerEvent): void => this.OnTouchPointerCancel(event);
    const onClickCapture = (event: MouseEvent): void => this.OnShellClick(event);

    const attach = (): void => {
      hostEl.addEventListener('pointerdown', onDown, { passive: true });
      hostEl.addEventListener('pointermove', onMove, { passive: true });
      hostEl.addEventListener('pointerup', onUp, { passive: true });
      hostEl.addEventListener('pointercancel', onCancel, { passive: true });
      // Register click suppression in true DOM capture phase (Angular templates bind '(click.capture)' as a literal event name)
      hostEl.addEventListener('click', onClickCapture, { capture: true });
    };
    if (this.ngZone) {
      this.ngZone.runOutsideAngular(attach);
    } else {
      attach();
    }

    this.touchPointerCleanup = () => {
      hostEl.removeEventListener('pointerdown', onDown);
      hostEl.removeEventListener('pointermove', onMove);
      hostEl.removeEventListener('pointerup', onUp);
      hostEl.removeEventListener('pointercancel', onCancel);
      hostEl.removeEventListener('click', onClickCapture, { capture: true });
    };
  }

  private unbindTouchPointerListeners(): void {
    if (this.touchPointerCleanup) {
      this.touchPointerCleanup();
      this.touchPointerCleanup = null;
    }
  }

  public OnTouchPointerDown(event: PointerEvent): void {
    this.touchMenuMonitor.OnPointerDown(event);
  }

  public OnTouchPointerMove(event: PointerEvent): void {
    this.touchMenuMonitor.OnPointerMove(event);
  }

  public OnTouchPointerUp(event: PointerEvent): void {
    this.touchMenuMonitor.OnPointerUp(event);
  }

  public OnTouchPointerCancel(event: PointerEvent): void {
    this.touchMenuMonitor.OnPointerCancel(event);
  }

  public OnShellClick(event: MouseEvent): void {
    if (this.touchMenuMonitor.ConsumeSuppressedClick()) {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  /**
   * Opens the filmstrip context menu for a specific slide thumbnail (Zone 3a).
   */
  public OnFilmstripSlideContextMenu(event: MouseEvent, slide: SlideSpec): void {
    if (ShouldBypassCustomContextMenu(event)) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const restoreEl = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
    this.openContextMenuAt('filmstrip-slide', event.clientX, event.clientY, slide, undefined, restoreEl);
  }

  /**
   * Opens the filmstrip context menu on empty rail whitespace (Zone 3a empty state).
   */
  public OnFilmstripEmptyContextMenu(event: MouseEvent): void {
    if (ShouldBypassCustomContextMenu(event)) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const restoreEl = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
    this.openContextMenuAt('filmstrip-empty', event.clientX, event.clientY, this.ActiveSlide, undefined, restoreEl);
  }

  /**
   * Opens the stage background, viewer, or presentation navigation context menu (Zones 3b & 3d).
   */
  public OnSlideStageContextMenu(event: MouseEvent): void {
    if (ShouldBypassCustomContextMenu(event)) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const zone: SlidesContextMenuZone = this.IsPresentationActive
      ? 'presentation-stage'
      : this.IsEditable
        ? 'stage-background'
        : 'viewer-stage';
    const restoreEl = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
    this.openContextMenuAt(zone, event.clientX, event.clientY, this.DisplayedSlide, undefined, restoreEl);
  }

  /**
   * Opens the context menu for a slide region / live block / inline OLE card (Zone 3c),
   * delegating to navigation/viewer zones when read-only or presenting.
   */
  public OnSlideRegionContextMenu(event: MouseEvent, region: SlideRegionSpec): void {
    if (ShouldBypassCustomContextMenu(event)) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const zone: SlidesContextMenuZone = this.IsPresentationActive
      ? 'presentation-stage'
      : this.IsEditable
        ? 'slide-region'
        : 'viewer-stage';
    const restoreEl = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
    this.openContextMenuAt(zone, event.clientX, event.clientY, this.DisplayedSlide, region, restoreEl);
  }

  /**
   * Opens the speaker-notes context menu (Zone 3d), bypassing when native `<textarea>` handles editing.
   */
  public OnSpeakerNotesContextMenu(event: MouseEvent): void {
    if (ShouldBypassCustomContextMenu(event)) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const restoreEl = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
    this.openContextMenuAt('speaker-notes', event.clientX, event.clientY, this.DisplayedSlide, undefined, restoreEl);
  }

  /**
   * Closes any active context menu without exiting active presentation mode.
   */
  public CloseContextMenu(): void {
    if (!this.ContextMenuOpen) {
      return;
    }
    this.ContextMenuOpen = false;
    this.ContextMenuItems = [];
    this.ContextMenuRestoreFocusEl = null;
    this.cdr.markForCheck();
  }

  /**
   * Executes a selected context menu command dispatched by `<mj-context-menu>`.
   */
  public OnSlidesContextMenuCommand(command: SlidesContextMenuCommand): void {
    if (this.Composing) return;
    this.ContextMenuOpen = false;
    this.ContextMenuItems = [];

    switch (command.Type) {
      case 'add-slide':
        this.InsertSlideAfter(command.Layout, command.AfterSlideID);
        break;
      case 'duplicate-slide':
        this.DuplicateSlideById(command.SlideID);
        break;
      case 'delete-slide':
        this.DeleteSlideById(command.SlideID);
        break;
      case 'move-slide':
        this.OnMoveSlide(command.SlideID, command.Delta);
        break;
      case 'move-slide-edge':
        this.MoveSlideToEdge(command.SlideID, command.Edge);
        break;
      case 'change-layout':
        this.ChangeSlideLayoutById(command.SlideID, command.Layout);
        break;
      case 'set-transition':
        this.SetSlideTransition(command.SlideID, command.Transition);
        break;
      case 'toggle-slide-hidden':
        this.ToggleSlideHidden(command.SlideID);
        break;
      case 'toggle-slide-lock':
        this.ToggleSlideLockById(command.SlideID);
        break;
      case 'focus-speaker-notes':
        this.FocusSpeakerNotesForSlide(command.SlideID);
        break;
      case 'comment-slide': {
        this.SelectSlide(command.SlideID);
        const slide = this.Deck.Slides.find((s) => s.SlideID === command.SlideID) ?? this.ActiveSlide;
        const primaryRegion = slide.Regions[0];
        this.OpenCommentForSlideRegion(
          slide.SlideID,
          primaryRegion?.RegionID ?? 'main',
          primaryRegion?.Label ?? 'Slide',
        );
        break;
      }
      case 'copy-slide-markdown':
        this.CopySlideAsMarkdown(command.SlideID);
        break;
      case 'select-theme-preset':
        this.OnSelectThemePreset(command.ThemeID);
        break;
      case 'open-theme-drawer':
        this.RightDrawerTab = 'theme';
        if (!this.hasLoadedBrandKits && !this.IsLoadingBrandKits) {
          void this.LoadAvailableBrandKits();
        }
        this.persistWorkspacePreferences();
        this.cdr.markForCheck();
        break;
      case 'ask-ai-slide':
        this.SelectSlide(command.SlideID);
        this.OpenAskAiForPresentation();
        break;
      case 'present':
        this.EnterPresentationMode(command.Mode, command.SlideID);
        break;
      case 'exit-presentation':
        this.ExitPresentationMode();
        break;
      case 'navigate-slide':
        if (command.Direction === 'prev') {
          this.PrevSlide();
        } else {
          this.NextSlide();
        }
        break;
      case 'jump-to-slide':
        this.SelectSlide(command.SlideID);
        break;
      case 'refresh-presentation-live-blocks':
        void this.RefreshLiveBlocksDuringPresentation();
        break;
      case 'export':
        void this.RunExport(command.Format === 'pptx' ? 'pptx' : 'pdf-print');
        break;
      case 'insert-region-content':
        this.InsertRegionContentPreset(command.SlideID, command.RegionID, command.Preset);
        break;
      case 'edit-region-inline':
        this.FocusRegionInlineEditor(command.SlideID, command.RegionID);
        break;
      case 'toggle-ole-edit':
        this.ToggleOleRegionEditing(command.RegionID);
        break;
      case 'cut-region':
        this.CutSlideRegion(command.SlideID, command.RegionID);
        break;
      case 'copy-region':
        this.CopySlideRegion(command.SlideID, command.RegionID);
        break;
      case 'duplicate-region':
        this.DuplicateSlideRegion(command.SlideID, command.RegionID);
        break;
      case 'paste-region':
        this.PasteIntoSlideRegion(command.SlideID, command.RegionID);
        break;
      case 'change-region-kind': {
        this.SelectSlide(command.SlideID);
        const slide = this.Deck.Slides.find((s) => s.SlideID === command.SlideID);
        const region = slide?.Regions.find((r) => r.RegionID === command.RegionID);
        if (region) {
          this.OnChangeRegionKind(region, command.Kind);
        }
        break;
      }
      case 'swap-region':
        this.SwapSlideRegion(command.SlideID, command.RegionID, command.Delta);
        break;
      case 'clear-region':
        this.ClearSlideRegion(command.SlideID, command.RegionID);
        break;
      case 'toggle-region-lock':
        this.ToggleRegionLockById(command.SlideID, command.RegionID);
        break;
      case 'comment-region': {
        this.SelectSlide(command.SlideID);
        const slide = this.Deck.Slides.find((s) => s.SlideID === command.SlideID);
        const region = slide?.Regions.find((r) => r.RegionID === command.RegionID);
        this.OpenCommentForSlideRegion(command.SlideID, command.RegionID, region?.Label ?? 'Region');
        break;
      }
      case 'refresh-region-block': {
        const slide = this.Deck.Slides.find((s) => s.SlideID === command.SlideID);
        const region = slide?.Regions.find((r) => r.RegionID === command.RegionID);
        const block = region ? this.GetRegionBlockSpec(region) : null;
        if (region && block) {
          void this.ExecuteSlideRegionBlock(region, block);
        }
        break;
      }
      case 'open-sheet-embed': {
        this.SelectSlide(command.SlideID);
        const slide = this.Deck.Slides.find((s) => s.SlideID === command.SlideID);
        const region = slide?.Regions.find((r) => r.RegionID === command.RegionID);
        if (region) {
          void this.OpenSheetEmbedModal(region);
        }
        break;
      }
      case 'update-workbook-version': {
        this.SelectSlide(command.SlideID);
        const slide = this.Deck.Slides.find((s) => s.SlideID === command.SlideID);
        const region = slide?.Regions.find((r) => r.RegionID === command.RegionID);
        const block = region ? this.GetRegionBlockSpec(region) : null;
        if (region && block) {
          this.UpdateRegionBlockToLatestWorkbookVersion(region, block);
        }
        break;
      }
      case 'freeze-region-block': {
        this.SelectSlide(command.SlideID);
        const slide = this.Deck.Slides.find((s) => s.SlideID === command.SlideID);
        const region = slide?.Regions.find((r) => r.RegionID === command.RegionID);
        const block = region ? this.GetRegionBlockSpec(region) : null;
        if (region && block) {
          this.PromptFreezeSlideRegionBlock(region, block);
        }
        break;
      }
      case 'unfreeze-region-block': {
        this.SelectSlide(command.SlideID);
        const slide = this.Deck.Slides.find((s) => s.SlideID === command.SlideID);
        const region = slide?.Regions.find((r) => r.RegionID === command.RegionID);
        const block = region ? this.GetRegionBlockSpec(region) : null;
        if (region && block) {
          this.UnfreezeSlideRegionBlock(region, block);
        }
        break;
      }
      case 'open-source-artifact':
        this.OpenSourceArtifactById(command.ArtifactID);
        break;
      case 'copy-block-json':
        this.CopyBlockJson(command.SlideID, command.RegionID);
        break;
      case 'copy-speaker-notes':
        this.CopySpeakerNotesForSlide(command.SlideID);
        break;
      case 'copy-slide-and-notes-markdown':
        this.CopySlideAndNotesAsMarkdown(command.SlideID);
        break;
      case 'reset-presenter-timer':
        this.ResetPresenterTimer();
        break;
    }
    this.cdr.markForCheck();
  }

  /**
   * Inserts a new slide immediately after `afterSlideId` (or after the active slide).
   */
  public InsertSlideAfter(layout: SlideLayoutKind = 'TitleAndBody', afterSlideId?: string): void {
    if (this.Composing || !this.IsEditable) return;
    this.flushPendingEdits();
    const afterIdx = afterSlideId
      ? this.Deck.Slides.findIndex((s) => s.SlideID === afterSlideId)
      : this.ActiveSlideIndex;
    const insertIdx = afterIdx >= 0 ? afterIdx + 1 : this.Deck.Slides.length;
    const { Deck: updatedDeck, AddedSlide } = SlideDeckEngine.Instance.AddSlide(this.Deck, {
      Layout: layout,
      Title: `Slide ${this.Deck.Slides.length + 1}: Strategic Overview`,
      Subtitle: 'Click to edit subtitle or choose a layout',
      InsertAtIndex: insertIdx,
    });
    this.commitInsertedSlide(updatedDeck, AddedSlide);
  }

  private commitInsertedSlide(proposed: SlideDeckSpec, added: SlideSpec): void {
    if (!this.canApplyStructure(proposed)) return;
    this.Deck = proposed;
    this.ActiveSlideID = added.SlideID;
    this.FocusedRegionID = added.Regions[0]?.RegionID ?? 'main';
    const session = this.session;
    session?.Doc.transact(() => {
      session.UpdateSlideInDeck(added, proposed);
      session.ReorderSlidesInDeck(proposed.Slides.map(slide => slide.SlideID), proposed);
    }, 'local');
    this.syncRawDeckJson();
    this.cdr.markForCheck();
  }

  /**
   * Duplicates the specified slide and focuses the copy.
   */
  public DuplicateSlideById(slideId: string): void {
    if (this.Composing || !this.IsEditable) return;
    this.flushPendingEdits();
    const { Deck: updatedDeck, DuplicatedSlide } = SlideDeckEngine.Instance.DuplicateSlide(
      this.Deck,
      slideId,
    );
    if (DuplicatedSlide) this.commitInsertedSlide(updatedDeck, DuplicatedSlide);
  }

  /**
   * Deletes `slideId` when more than one slide exists and the actor may edit the slide.
   */
  public DeleteSlideById(slideId: string): void {
    if (this.Composing || !this.IsEditable || this.Deck.Slides.length <= 1) return;
    this.flushPendingEdits();
    const targetIdx = this.Deck.Slides.findIndex(slide => slide.SlideID === slideId);
    if (targetIdx < 0) return;
    // Validate before DeleteSlide enforces its narrower slide and region lock contract by throwing.
    const remaining = this.Deck.Slides.filter((_, index) => index !== targetIdx);
    if (!this.canApplyStructure({ ...this.Deck, Slides: remaining })) return;
    const { Deck: updatedDeck, Deleted } = SlideDeckEngine.Instance.DeleteSlide(this.Deck, slideId, this.buildLockContext());
    if (!Deleted) return;
    this.Deck = updatedDeck;
    if (this.ActiveSlideID === slideId || !this.Deck.Slides.some((s) => s.SlideID === this.ActiveSlideID)) {
      const fallbackIdx = Math.min(Math.max(targetIdx, 0), this.Deck.Slides.length - 1);
      const nextSlide = this.Deck.Slides[fallbackIdx];
      this.ActiveSlideID = nextSlide.SlideID;
      this.FocusedRegionID = nextSlide.Regions[0]?.RegionID ?? 'main';
    }
    this.session?.DeleteSlideFromDeck(slideId, this.Deck);
    this.syncRawDeckJson();
    this.cdr.markForCheck();
  }

  /**
   * Moves `slideId` directly to the beginning (`start`) or end (`end`) of the deck.
   */
  public MoveSlideToEdge(slideId: string, edge: 'start' | 'end'): void {
    if (this.Composing || !this.IsEditable) return;
    this.flushPendingEdits();
    const slides = this.Deck.Slides;
    const currentIdx = slides.findIndex((s) => s.SlideID === slideId);
    if (currentIdx < 0) {
      return;
    }
    if ((edge === 'start' && currentIdx === 0) || (edge === 'end' && currentIdx === slides.length - 1)) {
      return;
    }
    const remainingIds = slides.filter((s) => s.SlideID !== slideId).map((s) => s.SlideID);
    const orderedSlideIds = edge === 'start' ? [slideId, ...remainingIds] : [...remainingIds, slideId];
    this.commitSlideOrder(SlideDeckEngine.Instance.ReorderSlides(this.Deck, orderedSlideIds), slideId);
  }

  /**
   * Changes the layout of a specific slide (selecting it if not already active).
   */
  public ChangeSlideLayoutById(slideId: string, newLayout: SlideLayoutKind): void {
    if (this.Composing || !this.IsEditable) return;
    this.flushPendingEdits();
    const targetSlide = this.Deck.Slides.find((s) => s.SlideID === slideId);
    const userId = this.getSafeCurrentUser()?.ID ?? null;
    const ownerId = this.resolveArtifactOwnerUserId(userId);
    if (targetSlide) {
      const check = SlideDeckEngine.Instance.CanActorEditSlide(
        targetSlide,
        userId,
        ownerId,
        this.IsEditable,
      );
      if (!check.Allowed) {
        this.StatusBannerMessage = check.Reason || 'This slide is locked.';
        this.cdr.markForCheck();
        return;
      }
      for (const reg of targetSlide.Regions) {
        const regCheck = SlideDeckEngine.Instance.CanActorEditRegion(
          targetSlide,
          reg,
          userId,
          ownerId,
          this.IsEditable,
        );
        if (!regCheck.Allowed) {
          this.StatusBannerMessage =
            regCheck.Reason || 'Cannot change layout while a region on this slide is locked.';
          this.cdr.markForCheck();
          return;
        }
      }
    }
    this.applySingleSlideMetadataPatch(slideId, { Layout: newLayout });
    const updatedSlide = this.Deck.Slides.find((s) => s.SlideID === slideId);
    if (updatedSlide) {
      this.ActiveSlideID = updatedSlide.SlideID;
      this.FocusedRegionID = updatedSlide.Regions[0]?.RegionID ?? 'main';
    }
    this.cdr.markForCheck();
  }

  /**
   * Sets the slide transition (`none`, `fade`, or `slide`) on `slideId`.
   */
  public SetSlideTransition(slideId: string, transition: SlideTransitionKind): void {
    if (this.Composing || !this.IsEditable) {
      return;
    }
    this.applySingleSlideMetadataPatch(slideId, { Transition: transition });
  }

  /**
   * Toggles `SlideSpec.Hidden` so the slide shows a skip badge in Studio and is skipped in Presentation Mode.
   */
  public ToggleSlideHidden(slideId: string): void {
    if (this.Composing || !this.IsEditable) {
      return;
    }
    const target = this.Deck.Slides.find((s) => s.SlideID === slideId);
    if (!target) {
      return;
    }
    this.applySingleSlideMetadataPatch(slideId, { Hidden: !target.Hidden });
  }

  /**
   * Toggles the lock state of a specific slide by ID.
   */
  public ToggleSlideLockById(slideId: string): void {
    if (this.Composing) return;
    this.SelectSlide(slideId);
    this.ToggleCurrentSlideLock();
  }

  /**
   * Selects `slideId` and focuses the speaker notes textarea.
   */
  public FocusSpeakerNotesForSlide(slideId: string): void {
    if (this.Composing) return;
    this.SelectSlide(slideId);
    this.notesPreference = true;
    const hostEl = this.hostElRef?.nativeElement ?? this.captureHostElementRef?.nativeElement ?? null;
    const focusNotes = () => {
      const textarea = hostEl?.querySelector<HTMLTextAreaElement>('[data-testid="speaker-notes-input"]');
      textarea?.focus();
    };
    focusNotes();
    if (typeof queueMicrotask === 'function') {
      queueMicrotask(focusNotes);
    }
  }

  /**
   * Copies the serialized Markdown of `slideId` to the clipboard.
   */
  public CopySlideAsMarkdown(slideId: string): void {
    const slide = this.ActiveDeckForDisplay.Slides.find((s) => s.SlideID === slideId) ?? this.DisplayedSlide;
    const markdown = SerializeSlideToMarkdown(slide, false);
    this.writeTextToClipboard(markdown, `Copied Slide ${slide.SlideNumber} as Markdown.`);
  }

  /**
   * Copies only the speaker notes for `slideId` to the clipboard.
   */
  public CopySpeakerNotesForSlide(slideId: string): void {
    const slide = this.ActiveDeckForDisplay.Slides.find((s) => s.SlideID === slideId) ?? this.DisplayedSlide;
    const notes = slide.SpeakerNotes ?? '';
    this.writeTextToClipboard(notes, `Copied Speaker Notes for Slide ${slide.SlideNumber}.`);
  }

  /**
   * Copies the serialized Markdown of `slideId` together with its speaker notes.
   */
  public CopySlideAndNotesAsMarkdown(slideId: string): void {
    const slide = this.ActiveDeckForDisplay.Slides.find((s) => s.SlideID === slideId) ?? this.DisplayedSlide;
    const markdown = SerializeSlideToMarkdown(slide, true);
    this.writeTextToClipboard(markdown, `Copied Slide ${slide.SlideNumber} and Speaker Notes.`);
  }

  /**
   * Inserts a starter text, bullet list, Live View, Sheet chart, or inline Whiteboard into a slide region.
   */
  public InsertRegionContentPreset(
    slideId: string,
    regionId: string,
    preset: 'text' | 'bullets' | 'live-view' | 'sheet-chart' | 'whiteboard',
  ): void {
    if (this.Composing || !this.IsEditable) {
      return;
    }
    this.SelectSlide(slideId);
    this.FocusedRegionID = regionId;
    const slide = this.Deck.Slides.find((s) => s.SlideID === slideId);
    const region = slide?.Regions.find((r) => r.RegionID === regionId);
    if (!region) {
      return;
    }

    switch (preset) {
      case 'text':
        this.applySingleSlideRegionPatch(slideId, {
          RegionID: regionId,
          Kind: 'rich-text',
          MarkdownContent: region.MarkdownContent?.trim()
            ? `${region.MarkdownContent.trim()}\n\nNew section narrative`
            : 'Key takeaway summary — click to edit',
        });
        this.FocusRegionInlineEditor(slideId, regionId);
        break;
      case 'bullets':
        this.applySingleSlideRegionPatch(slideId, {
          RegionID: regionId,
          Kind: 'rich-text',
          MarkdownContent: region.MarkdownContent?.trim()
            ? `${region.MarkdownContent.trim()}\n- New bullet point`
            : '- Strategic priority 1\n- Strategic priority 2\n- Strategic priority 3',
        });
        this.FocusRegionInlineEditor(slideId, regionId);
        break;
      case 'live-view':
        this.EmbedLiveEntityViewInRegion(region);
        break;
      case 'sheet-chart':
        void this.OpenSheetEmbedModal(region);
        break;
      case 'whiteboard':
        void this.EmbedInlineWhiteboardInRegion(region);
        break;
    }
  }

  /**
   * Focuses the inline contenteditable surface inside `regionId`.
   */
  public FocusRegionInlineEditor(slideId: string, regionId: string): void {
    if (this.Composing) return;
    this.SelectSlide(slideId);
    this.FocusedRegionID = regionId;
    this.cdr.detectChanges();
    const hostEl = this.activeStageRef?.nativeElement;
    const regionCard = hostEl?.querySelector<HTMLElement>(`[data-testid="slide-region-${regionId}"]`);
    const editableEl = regionCard?.querySelector<HTMLElement>('[contenteditable="true"]') ?? regionCard;
    editableEl?.focus();
    this.cdr.markForCheck();
  }

  /**
   * Copies `regionId` into the internal slide region clipboard without mutating the slide.
   */
  public CopySlideRegion(slideId: string, regionId: string): void {
    const slide = this.Deck.Slides.find((s) => s.SlideID === slideId);
    const region = slide?.Regions.find((r) => r.RegionID === regionId);
    if (!region) {
      return;
    }
    this.copiedSlideRegionSpec = this.cloneRegionSpec(region);
    this.StatusBannerMessage = `Copied region "${region.Label}".`;
    this.cdr.markForCheck();
  }

  /**
   * Copies `regionId` into the region clipboard and clears the original region.
   */
  public CutSlideRegion(slideId: string, regionId: string): void {
    if (this.Composing || !this.IsEditable) {
      return;
    }
    const slide = this.Deck.Slides.find((s) => s.SlideID === slideId);
    const region = slide?.Regions.find((r) => r.RegionID === regionId);
    if (!slide || !region) {
      return;
    }
    const userId = this.getSafeCurrentUser()?.ID ?? null;
    const ownerId = this.resolveArtifactOwnerUserId(userId);
    const check = SlideDeckEngine.Instance.CanActorEditRegion(
      slide,
      region,
      userId,
      ownerId,
      this.IsEditable,
    );
    if (!check.Allowed) {
      this.StatusBannerMessage = check.Reason || 'This slide region is locked.';
      this.cdr.markForCheck();
      return;
    }
    this.CopySlideRegion(slideId, regionId);
    this.ClearSlideRegion(slideId, regionId);
  }

  /**
   * Inserts a duplicate copy of `regionId` directly after the source region on `slideId`.
   */
  public DuplicateSlideRegion(slideId: string, regionId: string): void {
    if (this.Composing || !this.IsEditable) {
      return;
    }
    const slide = this.Deck.Slides.find((s) => s.SlideID === slideId);
    const idx = slide?.Regions.findIndex((r) => r.RegionID === regionId) ?? -1;
    if (!slide || idx < 0) {
      return;
    }
    const userId = this.getSafeCurrentUser()?.ID ?? null;
    const ownerId = this.resolveArtifactOwnerUserId(userId);
    const slideCheck = SlideDeckEngine.Instance.CanActorEditSlide(slide, userId, ownerId, this.IsEditable);
    if (!slideCheck.Allowed) {
      this.StatusBannerMessage = slideCheck.Reason || 'This slide is locked.';
      this.cdr.markForCheck();
      return;
    }
    const sourceRegion = slide.Regions[idx];
    const cloned = this.cloneRegionSpec(sourceRegion);
    const duplicatedRegion: SlideRegionSpec = {
      ...cloned,
      RegionID: `${sourceRegion.RegionID}-copy-${Date.now()}`,
      Label: `${sourceRegion.Label} (Copy)`,
      Locked: false,
      LockedByUserID: undefined,
    };
    const nextRegions = [
      ...slide.Regions.slice(0, idx + 1),
      duplicatedRegion,
      ...slide.Regions.slice(idx + 1),
    ];
    if (!this.commitSlideRegionsOrder(slideId, nextRegions)) return;
    this.FocusedRegionID = duplicatedRegion.RegionID;
    this.cdr.markForCheck();
  }

  /**
   * Pastes `copiedSlideRegionSpec` content into `regionId` on `slideId`.
   */
  public PasteIntoSlideRegion(slideId: string, regionId: string): void {
    if (this.Composing || !this.IsEditable || !this.copiedSlideRegionSpec) {
      return;
    }
    const copied = this.cloneRegionSpec(this.copiedSlideRegionSpec);
    this.applySingleSlideRegionPatch(slideId, {
      RegionID: regionId,
      Kind: copied.Kind,
      MarkdownContent: copied.MarkdownContent,
      BlockSpec: copied.BlockSpec,
      BigNumberValue: copied.BigNumberValue,
      BigNumberLabel: copied.BigNumberLabel,
      BigNumberDelta: copied.BigNumberDelta,
      QuoteAttribution: copied.QuoteAttribution,
      CalloutTone: copied.CalloutTone,
      ImageUrl: copied.ImageUrl,
      ImageAlt: copied.ImageAlt,
    }, { ReplaceContent: true });
    this.FocusedRegionID = regionId;
  }

  /**
   * Swaps `regionId` earlier (`-1`) or later (`+1`) within `slideId.Regions`.
   */
  public SwapSlideRegion(slideId: string, regionId: string, delta: -1 | 1): void {
    if (this.Composing || !this.IsEditable) {
      return;
    }
    const slide = this.Deck.Slides.find((s) => s.SlideID === slideId);
    if (!slide) {
      return;
    }
    const idx = slide.Regions.findIndex((r) => r.RegionID === regionId);
    const targetIdx = idx + delta;
    if (idx < 0 || targetIdx < 0 || targetIdx >= slide.Regions.length) {
      return;
    }
    const userId = this.getSafeCurrentUser()?.ID ?? null;
    const ownerId = this.resolveArtifactOwnerUserId(userId);
    const sourceCheck = SlideDeckEngine.Instance.CanActorEditRegion(
      slide,
      slide.Regions[idx],
      userId,
      ownerId,
      this.IsEditable,
    );
    if (!sourceCheck.Allowed) {
      this.StatusBannerMessage = sourceCheck.Reason || 'This slide region is locked.';
      this.cdr.markForCheck();
      return;
    }
    const targetCheck = SlideDeckEngine.Instance.CanActorEditRegion(
      slide,
      slide.Regions[targetIdx],
      userId,
      ownerId,
      this.IsEditable,
    );
    if (!targetCheck.Allowed) {
      this.StatusBannerMessage = targetCheck.Reason || 'The target slide region is locked.';
      this.cdr.markForCheck();
      return;
    }
    const nextRegions = [...slide.Regions];
    const currentRegion = nextRegions[idx];
    nextRegions[idx] = nextRegions[targetIdx];
    nextRegions[targetIdx] = currentRegion;
    this.commitSlideRegionsOrder(slideId, nextRegions);
  }

  /**
   * Resets `regionId` on `slideId` to an empty `rich-text` region while preserving its slot metadata.
   */
  public ClearSlideRegion(slideId: string, regionId: string): void {
    if (this.Composing || !this.IsEditable) {
      return;
    }
    this.oleEditingRegionIds.delete(regionId);
    this.applySingleSlideRegionPatch(slideId, {
      RegionID: regionId,
      Kind: 'rich-text',
      MarkdownContent: '',
    }, { ReplaceContent: true });
  }

  /**
   * Toggles the lock state of `regionId` on `slideId`.
   */
  public ToggleRegionLockById(slideId: string, regionId: string): void {
    if (this.Composing) return;
    this.SelectSlide(slideId);
    const slide = this.Deck.Slides.find((s) => s.SlideID === slideId);
    const region = slide?.Regions.find((r) => r.RegionID === regionId);
    if (region) {
      this.ToggleRegionLock(region);
    }
  }

  /**
   * Emits `OpenEntityRecord` for an embedded source artifact ID.
   */
  public OpenSourceArtifactById(artifactId: string): void {
    if (!artifactId) {
      return;
    }
    this.OpenEntityRecord.emit({
      entityName: 'MJ: Artifacts',
      compositeKey: CompositeKey.FromID(artifactId),
    });
  }

  /**
   * Copies the serialized JSON of the live block in `regionId`.
   */
  public CopyBlockJson(slideId: string, regionId: string): void {
    const slide = this.ActiveDeckForDisplay.Slides.find((s) => s.SlideID === slideId);
    const region = slide?.Regions.find((r) => r.RegionID === regionId);
    const block = region ? this.GetRegionBlockSpec(region) : null;
    if (!block) {
      return;
    }
    this.writeTextToClipboard(
      JSON.stringify(block, null, 2),
      `Copied Live Block JSON for "${block.Title || region?.Label || regionId}".`,
    );
  }

  /**
   * Resets the presenter view elapsed timer back to `00:00`.
   */
  public ResetPresenterTimer(): void {
    this.PresenterElapsedSeconds = 0;
    if (this.WorkspaceMode === 'presenter') {
      this.startPresenterTimer();
    }
    this.cdr.markForCheck();
  }

  private commitSlideRegionsOrder(slideId: string, nextRegions: SlideRegionSpec[]): boolean {
    let updatedSlide: SlideSpec | null = null;
    const nextSlides = this.Deck.Slides.map((s) => {
      if (s.SlideID !== slideId) {
        return s;
      }
      updatedSlide = { ...s, Regions: nextRegions };
      return updatedSlide;
    });
    if (!updatedSlide) {
      return false;
    }
    const proposed = { ...this.Deck, Slides: nextSlides, UpdatedAt: new Date().toISOString() };
    if (!this.canApplyStructure(proposed)) return false;
    this.Deck = proposed;
    this.session?.UpdateSlideInDeck(updatedSlide, this.Deck);
    this.syncRawDeckJson();
    this.cdr.markForCheck();
    return true;
  }

  private cloneRegionSpec(region: SlideRegionSpec): SlideRegionSpec {
    return MapSlideRegionBlocks(structuredClone(region), block => ({
      ...block,
      BlockID: generateSlideBlockUuid(),
    }));
  }

  private writeTextToClipboard(text: string, statusBanner: string): void {
    this.LastClipboardText = text;
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      void navigator.clipboard.writeText(text).catch(() => {
        // Ignore clipboard permission errors in headless/sandbox environments
      });
    }
    this.StatusBannerMessage = statusBanner;
    this.cdr.markForCheck();
  }

  private openContextMenuAt(
    zone: SlidesContextMenuZone,
    clientX: number,
    clientY: number,
    slide: SlideSpec,
    region?: SlideRegionSpec,
    restoreFocusEl: HTMLElement | null = null,
  ): void {
    const snapshot = this.buildContextMenuSnapshot(zone, slide, region);
    this.ContextMenuItems = BuildSlidesContextMenu(snapshot);
    this.ContextMenuAriaLabel = ComputeSlidesMenuAriaLabel(zone);
    this.ContextMenuX = clientX;
    this.ContextMenuY = clientY;
    this.ContextMenuRestoreFocusEl = restoreFocusEl;
    this.ContextMenuOpen = this.ContextMenuItems.length > 0;
    this.cdr.markForCheck();
  }

  private openContextMenuForTargetElement(
    rawTarget: EventTarget | null,
    overrideX?: number,
    overrideY?: number,
  ): void {
    const targetEl =
      rawTarget instanceof HTMLElement
        ? rawTarget
        : rawTarget instanceof Node && rawTarget.parentElement instanceof HTMLElement
          ? rawTarget.parentElement
          : null;
    if (!targetEl) {
      return;
    }

    const anchor =
      typeof overrideX === 'number' && typeof overrideY === 'number'
        ? { X: overrideX, Y: overrideY }
        : ComputeElementContextMenuAnchor(targetEl);

    const thumbCard = targetEl.closest<HTMLElement>('.mj-slides-thumbnail-card');
    if (thumbCard) {
      const testId = thumbCard.getAttribute('data-testid') ?? '';
      const slideId = testId.startsWith('filmstrip-slide-') ? testId.slice('filmstrip-slide-'.length) : '';
      const slide = this.Deck.Slides.find((s) => s.SlideID === slideId) ?? this.ActiveSlide;
      this.openContextMenuAt('filmstrip-slide', anchor.X, anchor.Y, slide, undefined, thumbCard);
      return;
    }

    const regionCard = targetEl.closest<HTMLElement>('.mj-slide-region-card');
    if (regionCard) {
      const testId = regionCard.getAttribute('data-testid') ?? '';
      const regionId = testId.startsWith('slide-region-') ? testId.slice('slide-region-'.length) : '';
      const slide = this.DisplayedSlide;
      const region = slide.Regions.find((r) => r.RegionID === regionId);
      const zone: SlidesContextMenuZone = this.IsPresentationActive
        ? 'presentation-stage'
        : this.IsEditable
          ? 'slide-region'
          : 'viewer-stage';
      this.openContextMenuAt(zone, anchor.X, anchor.Y, slide, region, regionCard);
      return;
    }

    const notesEl = targetEl.closest<HTMLElement>('.mj-slides-speaker-notes-bar, .mj-presenter-notes-card');
    if (notesEl) {
      this.openContextMenuAt('speaker-notes', anchor.X, anchor.Y, this.DisplayedSlide, undefined, notesEl);
      return;
    }

    const filmstripEl = targetEl.closest<HTMLElement>('.mj-slides-filmstrip');
    if (filmstripEl) {
      this.openContextMenuAt('filmstrip-empty', anchor.X, anchor.Y, this.ActiveSlide, undefined, filmstripEl);
      return;
    }

    const stageEl = targetEl.closest<HTMLElement>('.mj-slide-canvas-stage');
    const zone: SlidesContextMenuZone = this.IsPresentationActive
      ? 'presentation-stage'
      : this.IsEditable
        ? 'stage-background'
        : 'viewer-stage';
    this.openContextMenuAt(zone, anchor.X, anchor.Y, this.DisplayedSlide, undefined, stageEl ?? targetEl);
  }

  private buildContextMenuSnapshot(
    zone: SlidesContextMenuZone,
    slide: SlideSpec,
    region?: SlideRegionSpec,
  ): SlidesContextMenuSnapshot {
    const deck = this.ActiveDeckForDisplay;
    const slides = deck.Slides;
    const slideIdx = Math.max(
      0,
      slides.findIndex((s) => s.SlideID === slide.SlideID),
    );
    const userId = this.getSafeCurrentUser()?.ID ?? null;
    const ownerId = this.resolveArtifactOwnerUserId(userId);
    const slideEditCheck = SlideDeckEngine.Instance.CanActorEditSlide(
      slide,
      userId,
      ownerId,
      this.IsEditable,
    );
    const slideLockToggleCheck = !userId
      ? { Allowed: false, Reason: 'Sign in to lock or unlock slides' }
      : slide.Locked
        ? SlideDeckEngine.Instance.CanActorEditSlide(slide, userId, ownerId, false)
        : { Allowed: this.IsEditable, Reason: undefined };

    let regionIdx: number | undefined;
    let regionEditAllowed: boolean | undefined;
    let regionLockedReason: string | undefined;
    let regionLockToggleAllowed: boolean | undefined;
    let regionLockToggleDisabledReason: string | undefined;
    let canSwapEarlier: boolean | undefined;
    let swapEarlierDisabledReason: string | undefined;
    let canSwapLater: boolean | undefined;
    let swapLaterDisabledReason: string | undefined;
    let isOleBlock = false;
    let isOleEditing = false;
    let isSheetBacked = false;
    let blockMode: DocumentBlockSpec['Mode'] | undefined;
    let sourceArtifactId: string | undefined;
    let newerWorkbookVersionNumber: number | null = null;

    if (region) {
      regionIdx = slide.Regions.findIndex((r) => r.RegionID === region.RegionID);
      const regionCheck = SlideDeckEngine.Instance.CanActorEditRegion(
        slide,
        region,
        userId,
        ownerId,
        this.IsEditable,
      );
      regionEditAllowed = regionCheck.Allowed;
      regionLockedReason = regionCheck.Reason;

      const regionLockCheck = !userId
        ? { Allowed: false, Reason: 'Sign in to lock or unlock regions' }
        : region.Locked
          ? SlideDeckEngine.Instance.CanActorEditRegion(slide, region, userId, ownerId, false)
          : { Allowed: this.IsEditable, Reason: undefined };
      regionLockToggleAllowed = regionLockCheck.Allowed;
      regionLockToggleDisabledReason = regionLockCheck.Reason;

      if (regionIdx > 0) {
        const prevCheck = SlideDeckEngine.Instance.CanActorEditRegion(
          slide,
          slide.Regions[regionIdx - 1],
          userId,
          ownerId,
          this.IsEditable,
        );
        canSwapEarlier = regionCheck.Allowed && prevCheck.Allowed;
        swapEarlierDisabledReason = !regionCheck.Allowed ? regionCheck.Reason : prevCheck.Reason;
      }
      if (regionIdx >= 0 && regionIdx < slide.Regions.length - 1) {
        const nextCheck = SlideDeckEngine.Instance.CanActorEditRegion(
          slide,
          slide.Regions[regionIdx + 1],
          userId,
          ownerId,
          this.IsEditable,
        );
        canSwapLater = regionCheck.Allowed && nextCheck.Allowed;
        swapLaterDisabledReason = !regionCheck.Allowed ? regionCheck.Reason : nextCheck.Reason;
      }

      const block = this.GetRegionBlockSpec(region);
      if (block) {
        blockMode = block.Mode;
        sourceArtifactId = block.ArtifactID;
        isOleBlock = this.IsInlineOleArtifactBlock(block);
        isOleEditing = isOleBlock && this.IsOleRegionEditing(region.RegionID);
        isSheetBacked =
          block.Kind === 'Artifact' &&
          Boolean(block.SheetChartID || block.SheetRange || block.ArtifactType === 'Spreadsheet');
        if (isSheetBacked) {
          const newer = this.GetNewerSourceWorkbookVersion(block);
          newerWorkbookVersionNumber = newer ? newer.VersionNumber : null;
        }
      }
    }

    const isMac =
      typeof navigator !== 'undefined' &&
      /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');

    return {
      Zone: zone,
      IsEditable: this.IsEditable,
      CanComment: this.CanComment,
      IsAiAssistantEnabled: this.IsAiAssistantEnabled,
      WorkspaceMode: this.WorkspaceMode,
      TotalSlides: slides.length,
      Slides: slides.map((s) => ({
        SlideID: s.SlideID,
        SlideNumber: s.SlideNumber,
        Title: s.Title,
        Hidden: Boolean(s.Hidden),
      })),
      Slide: slide,
      SlideIndex: slideIdx,
      CanEditSlide: slideEditCheck.Allowed,
      SlideLockedReason: slideEditCheck.Reason,
      CanToggleSlideLock: slideLockToggleCheck.Allowed,
      SlideLockToggleDisabledReason: slideLockToggleCheck.Reason,
      TargetRegion: region,
      RegionIndex: regionIdx,
      TotalRegions: slide.Regions.length,
      CanEditRegion: regionEditAllowed,
      RegionLockedReason: regionLockedReason,
      CanToggleRegionLock: regionLockToggleAllowed,
      RegionLockToggleDisabledReason: regionLockToggleDisabledReason,
      CanSwapEarlier: canSwapEarlier,
      SwapEarlierDisabledReason: swapEarlierDisabledReason,
      CanSwapLater: canSwapLater,
      SwapLaterDisabledReason: swapLaterDisabledReason,
      IsOleBlock: isOleBlock,
      IsOleEditing: isOleEditing,
      IsSheetBackedBlock: isSheetBacked,
      BlockMode: blockMode,
      SourceArtifactID: sourceArtifactId,
      NewerWorkbookVersionNumber: newerWorkbookVersionNumber,
      HasCopiedRegion: this.copiedSlideRegionSpec !== null,
      HasPreviousVisibleSlide: this.findPrevNavigableSlideIndex(slideIdx) >= 0,
      HasNextVisibleSlide: this.findNextNavigableSlideIndex(slideIdx) >= 0,
      ActiveThemeID: deck.Theme.ThemeID,
      LayoutCatalog: this.LayoutCatalog,
      ThemePresets: this.ThemePresets,
      IsMac: isMac,
    };
  }

  public OnSlideDragStart(slideId: string, event: DragEvent): void {
    if (this.Composing || !this.IsEditable) {
      event.preventDefault();
      return;
    }
    this.DraggingSlideID = slideId;
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', slideId);
    }
    this.cdr.markForCheck();
  }

  public OnSlideDragOver(targetSlideId: string, event: DragEvent): void {
    if (!this.IsEditable || !this.DraggingSlideID || this.DraggingSlideID === targetSlideId) {
      return;
    }
    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'move';
    }
    if (this.DragOverSlideID !== targetSlideId) {
      this.DragOverSlideID = targetSlideId;
      this.cdr.markForCheck();
    }
  }

  public OnSlideDragLeave(targetSlideId: string): void {
    if (this.DragOverSlideID === targetSlideId) {
      this.DragOverSlideID = null;
      this.cdr.markForCheck();
    }
  }

  public OnSlideDrop(targetSlideId: string, event: DragEvent): void {
    event.preventDefault();
    if (this.Composing) {
      this.OnSlideDragEnd();
      return;
    }
    this.flushPendingEdits();
    const draggedId = this.DraggingSlideID || event.dataTransfer?.getData('text/plain') || null;
    this.DraggingSlideID = null;
    this.DragOverSlideID = null;
    if (!this.IsEditable || !draggedId || draggedId === targetSlideId) {
      this.cdr.markForCheck();
      return;
    }
    const slides = [...this.Deck.Slides];
    const fromIdx = slides.findIndex((s) => s.SlideID === draggedId);
    const toIdx = slides.findIndex((s) => s.SlideID === targetSlideId);
    if (fromIdx < 0 || toIdx < 0) {
      this.cdr.markForCheck();
      return;
    }
    const [moved] = slides.splice(fromIdx, 1);
    slides.splice(toIdx, 0, moved);
    const orderedSlideIds = slides.map((s) => s.SlideID);
    this.commitSlideOrder(SlideDeckEngine.Instance.ReorderSlides(this.Deck, orderedSlideIds), draggedId);
  }

  public OnSlideDragEnd(): void {
    this.DraggingSlideID = null;
    this.DragOverSlideID = null;
    this.cdr.markForCheck();
  }

  // ---------------------------------------------------------------------------
  // Progressive Disclosure Toolbar (UserInfoEngine-persisted)
  // ---------------------------------------------------------------------------

  public get PinnedToolbarActions(): SlidesToolbarItemKey[] {
    if (this._localToolbarPins !== null) {
      return [...this._localToolbarPins];
    }
    const engine = UserInfoEngine.Instance;
    const raw = engine?.GetSetting(SLIDES_TOOLBAR_PINS_SETTING_KEY) ?? null;
    if (raw) {
      const parsed = SafeJSONParse<string[]>(raw);
      if (Array.isArray(parsed)) {
        const valid = parsed.filter((k): k is SlidesToolbarItemKey => typeof k === 'string');
        return valid.slice(0, this.MaxPinnedToolbarActions);
      }
    }
    return [...DEFAULT_PINNED_SLIDES_TOOLBAR_ACTIONS];
  }

  private savePinnedToolbarActions(pins: SlidesToolbarItemKey[]): void {
    const trimmed = pins.slice(0, this.MaxPinnedToolbarActions);
    this._localToolbarPins = [...trimmed];
    const json = JSON.stringify(trimmed);
    const engine = UserInfoEngine.Instance;
    this._serverToolbarPinsRaw = engine?.GetSetting(SLIDES_TOOLBAR_PINS_SETTING_KEY) ?? null;
    engine?.SetSettingDebounced(SLIDES_TOOLBAR_PINS_SETTING_KEY, json);
  }

  public get HasCustomToolbarPreferences(): boolean {
    const pins = this.PinnedToolbarActions;
    return (
      pins.length !== DEFAULT_PINNED_SLIDES_TOOLBAR_ACTIONS.length ||
      DEFAULT_PINNED_SLIDES_TOOLBAR_ACTIONS.some((key, idx) => pins[idx] !== key)
    );
  }

  public IsToolbarItemPinned(key: SlidesToolbarItemKey): boolean {
    return this.PinnedToolbarActions.includes(key);
  }

  public IsToolbarItemShownOnBar(key: SlidesToolbarItemKey): boolean {
    return this.IsToolbarItemPinned(key);
  }

  public TogglePinToolbarAction(key: SlidesToolbarItemKey, event?: MouseEvent): void {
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
    this.savePinnedToolbarActions([...DEFAULT_PINNED_SLIDES_TOOLBAR_ACTIONS]);
    this.cdr.markForCheck();
  }

  public get AllToolbarItems(): ResolvedSlidesToolbarItem[] {
    const canSlideEdit = this.WorkspaceMode === 'edit' && this.IsEditable;
    return [
      {
        Key: 'add-slide',
        Label: 'Add Slide',
        ShortLabel: 'Add Slide',
        Description: 'Insert a new slide after the active slide',
        Icon: 'fa-plus',
        Category: 'Slide Actions',
        Placement: 'left',
        TestId: 'add-slide-btn',
        Active: false,
        Visible: canSlideEdit,
      },
      {
        Key: 'duplicate-slide',
        Label: 'Duplicate Slide',
        Description: 'Duplicate Current Slide',
        Icon: 'fa-copy',
        Category: 'Slide Actions',
        Placement: 'left',
        TestId: 'duplicate-slide-btn',
        Active: false,
        Visible: canSlideEdit,
      },
      {
        Key: 'delete-slide',
        Label: 'Delete Slide',
        Description: 'Delete Current Slide',
        Icon: 'fa-trash-can',
        Category: 'Slide Actions',
        Placement: 'left',
        TestId: 'delete-slide-btn',
        Active: false,
        Disabled: this.Deck.Slides.length <= 1 || !this.CanEditSlideElements,
        Visible: canSlideEdit,
      },
      {
        Key: 'polish-slide',
        Label: 'Polish Slide',
        ShortLabel: 'Polish',
        Description: 'Polish layout and typography while preserving content',
        Icon: 'fa-sparkles',
        Category: 'Design & AI',
        Placement: 'left',
        TestId: 'polish-slide-btn',
        Active: false,
        Disabled: !this.CanEditSlideElements,
        Visible: canSlideEdit,
      },
      {
        Key: 'theme',
        Label: `Theme (${this.Deck.Theme.Name})`,
        ShortLabel: `Theme (${this.Deck.Theme.Name})`,
        Description: 'Customize deck theme and brand colors',
        Icon: 'fa-palette',
        Category: 'Design & AI',
        Placement: 'left',
        TestId: 'toggle-theme-drawer-btn',
        Active: this.RightDrawerTab === 'theme',
        Visible: canSlideEdit,
      },
      {
        Key: 'md-to-deck',
        Label: 'Doc → Slides',
        ShortLabel: 'Doc → Slides',
        Description: 'Convert a Markdown Document into Slides',
        Icon: 'fa-wand-magic-sparkles',
        Category: 'Design & AI',
        Placement: 'left',
        TestId: 'open-markdown-to-deck-btn',
        Active: false,
        Visible: canSlideEdit,
      },
      {
        Key: 'present',
        Label: 'Present',
        ShortLabel: 'Present',
        Description: 'Full-screen Presentation Mode with frozen live blocks',
        Icon: 'fa-play',
        Category: 'View & Export',
        Placement: 'right',
        TestId: 'slides-mode-present',
        Active: this.WorkspaceMode === 'present',
        Visible: true,
      },
      {
        Key: 'presenter',
        Label: 'Presenter View',
        ShortLabel: 'Presenter',
        Description: 'Speaker notes, next-slide preview, and elapsed timer',
        Icon: 'fa-chalkboard-user',
        Category: 'View & Export',
        Placement: 'right',
        TestId: 'slides-mode-presenter',
        Active: this.WorkspaceMode === 'presenter',
        Visible: true,
      },
      {
        Key: 'source-mode',
        Label: 'Source JSON',
        ShortLabel: 'Source',
        Description: 'Inspect and edit raw SlideDeck JSON',
        Icon: 'fa-code',
        Category: 'View & Export',
        Placement: 'right',
        TestId: 'slides-mode-source',
        Active: this.WorkspaceMode === 'source',
        Visible: true,
      },
      {
        Key: 'diff-mode',
        Label: 'Version Diff',
        ShortLabel: 'Diff',
        Description: 'Compare deck versions',
        Icon: 'fa-code-compare',
        Category: 'View & Export',
        Placement: 'right',
        TestId: 'slides-mode-diff',
        Active: this.WorkspaceMode === 'diff',
        Visible: true,
      },
      {
        Key: 'export-pptx',
        Label: 'Export .pptx',
        ShortLabel: '.pptx',
        Description: 'Export PowerPoint (.pptx) with Live Data Snapshots',
        Icon: 'fa-file-powerpoint',
        Category: 'View & Export',
        Placement: 'right',
        TestId: 'export-pptx-btn',
        Active: false,
        Visible: true,
      },
      {
        Key: 'export-html',
        Label: 'Offline HTML (.html)',
        ShortLabel: '.html',
        Description: 'Self-contained single-file presentation for offline presenting',
        Icon: 'fa-file-code',
        Category: 'View & Export',
        Placement: 'right',
        TestId: 'export-html-btn',
        Active: false,
        Visible: true,
      },
      {
        Key: 'export-handout', Label: 'Handout PDF (with Notes)', ShortLabel: 'Handout',
        Description: 'Presenter handout with speaker notes', Icon: 'fa-note-sticky',
        Category: 'View & Export', Placement: 'right', TestId: 'export-handout-btn', Active: false, Visible: true,
      },
      {
        Key: 'export-pdf',
        Label: 'Slides PDF',
        ShortLabel: '.pdf',
        Description: 'Print slides without speaker notes',
        Icon: 'fa-file-pdf',
        Category: 'View & Export',
        Placement: 'right',
        TestId: 'export-pdf-btn',
        Active: false,
        Visible: true,
      },
      {
        Key: 'ask-ai',
        Label: 'Ask AI Assistant',
        ShortLabel: 'Ask AI',
        Description: 'Open slide-in AI Assistant for this slide',
        Icon: 'fa-wand-magic-sparkles',
        Category: 'Design & AI',
        Placement: 'right',
        TestId: 'slides-ask-ai-btn',
        Active: false,
        Visible: ARTIFACT_AI_ASSISTANT_ENABLED && this.IsEditable,
      },
      {
        Key: 'lock-slide',
        Label: 'Lock / Unlock Slide',
        ShortLabel: 'Lock',
        Description: 'Protect current slide against unauthorized edits',
        Icon: 'fa-lock',
        Category: 'Slide Actions',
        Placement: 'right',
        TestId: 'slides-lock-slide-btn',
        Active: Boolean(this.ActiveSlide?.Locked),
        Visible: this.IsEditable,
      },
    ];
  }

  public get PinnedLeftToolbarItems(): ResolvedSlidesToolbarItem[] {
    const pins = this.PinnedToolbarActions;
    const byKey = new Map(this.AllToolbarItems.map((item) => [item.Key, item]));
    return pins
      .map((k) => byKey.get(k))
      .filter((item): item is ResolvedSlidesToolbarItem => Boolean(item && item.Visible && item.Placement === 'left'));
  }

  public get PinnedRightToolbarItems(): ResolvedSlidesToolbarItem[] {
    const pins = this.PinnedToolbarActions;
    const byKey = new Map(this.AllToolbarItems.map((item) => [item.Key, item]));
    return pins
      .map((k) => byKey.get(k))
      .filter((item): item is ResolvedSlidesToolbarItem => Boolean(item && item.Visible && item.Placement === 'right'));
  }

  public get OverflowToolbarSections(): Array<{
    Category: ResolvedSlidesToolbarItem['Category'];
    Items: ResolvedSlidesToolbarItem[];
  }> {
    const categories: Array<ResolvedSlidesToolbarItem['Category']> = [
      'Slide Actions',
      'Design & AI',
      'View & Export',
    ];
    const items = this.AllToolbarItems.filter((item) => item.Visible);
    return categories
      .map((Category) => ({ Category, Items: items.filter((i) => i.Category === Category) }))
      .filter((s) => s.Items.length > 0);
  }

  public ExecuteToolbarItem(item: ResolvedSlidesToolbarItem, closeMenu: boolean): void {
    if (closeMenu) {
      this.CloseMoreToolsMenu();
    }
    switch (item.Key) {
      case 'add-slide':
        this.OnAddSlide();
        break;
      case 'duplicate-slide':
        this.OnDuplicateActiveSlide();
        break;
      case 'delete-slide':
        this.OnDeleteActiveSlide();
        break;
      case 'polish-slide':
        this.OnPolishActiveSlide();
        break;
      case 'theme':
        this.ToggleRightDrawer('theme');
        break;
      case 'md-to-deck':
        this.ShowMarkdownToDeckModal = true;
        this.cdr.markForCheck();
        break;
      case 'present':
        this.EnterPresentationMode('present');
        break;
      case 'presenter':
        this.EnterPresentationMode('presenter');
        break;
      case 'source-mode':
        this.SetWorkspaceMode(this.WorkspaceMode === 'source' ? 'edit' : 'source');
        break;
      case 'diff-mode':
        this.SetWorkspaceMode(this.WorkspaceMode === 'diff' ? 'edit' : 'diff');
        break;
      case 'export-pptx':
        void this.RunExport('pptx').catch(() => undefined);
        break;
      case 'export-html':
        void this.RunExport('html-offline').catch(() => undefined);
        break;
      case 'export-handout':
        void this.RunExport('pdf-handout');
        break;
      case 'export-pdf':
        void this.RunExport('pdf-print');
        break;
      case 'ask-ai':
        this.OpenAskAiForPresentation();
        break;
      case 'lock-slide':
        this.ToggleCurrentSlideLock();
        break;
    }
  }

  public MoreMenuTopPx = 44;
  public MoreMenuRightPx = 10;

  public ToggleMoreToolsMenu(): void {
    this.ShowMoreToolsMenu = !this.ShowMoreToolsMenu;
    if (this.ShowMoreToolsMenu) {
      const anchorEl = this.moreToolsAnchorRef?.nativeElement;
      const shellEl = anchorEl?.closest('.mj-slides-shell') as HTMLElement | null;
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

  public OnChangeActiveSlideLayout(newLayout: SlideLayoutKind): void {
    if (this.Composing || !this.IsEditable) return;
    this.flushPendingEdits();
    const check = SlideDeckEngine.Instance.CanActorEditSlide(
      this.ActiveSlide,
      this.getSafeCurrentUser()?.ID ?? null,
      this.resolveArtifactOwnerUserId(this.getSafeCurrentUser()?.ID ?? null),
      this.IsEditable,
    );
    if (!check.Allowed) {
      this.StatusBannerMessage = check.Reason || 'This slide is locked.';
      this.cdr.markForCheck();
      return;
    }
    const { Deck: updatedDeck, UpdatedSlide } = SlideDeckEngine.Instance.UpdateSlideMetadata(
      this.Deck,
      this.ActiveSlide.SlideID,
      { Layout: newLayout },
      this.buildLockContext(),
    );
    if (!UpdatedSlide) {
      this.StatusBannerMessage = 'Cannot change slide layout while the slide or one of its regions is locked.';
      this.cdr.markForCheck();
      return;
    }
    this.Deck = updatedDeck;
    this.session?.UpdateSlideInDeck(UpdatedSlide, this.Deck);
    this.primeVisibleSlides();
    this.syncRawDeckJson();
    this.cdr.markForCheck();
  }

  public OnFocusSlideElement(slideId: string, regionOrFieldId: string): void {
    this.editingSlideId = slideId;
    this.dirtyRegionIds.delete(regionOrFieldId);
    this.FocusedRegionID = regionOrFieldId;
    this.PendingAnchorKey = `${slideId}:${regionOrFieldId}`;
    this.PendingAnchorLabel = `Slide ${this.ActiveSlide.SlideNumber} · ${regionOrFieldId}`;
    this.session?.SetActiveBlock(this.PendingAnchorKey);
    const slide = this.Deck.Slides.find((s) => UUIDsEqual(s.SlideID, slideId)) ?? this.ActiveSlide;
    this.SelectionChanged.emit({
      domain: 'slides',
      slideId: slide?.SlideID ?? slideId,
      slideNumber: slide?.SlideNumber,
      elementId: regionOrFieldId,
    });
  }

  public OnInlineHeadingEnter(event: Event): void {
    if (this.Composing || (event instanceof KeyboardEvent && event.isComposing)) return;
    event.preventDefault();
    (event.target as HTMLElement | null)?.blur();
  }

  public OnInlineSlideTitleBlur(event: FocusEvent, slideId?: string): void {
    this.completeBlur(event, 'Title', slideId);
  }

  public OnInlineSlideSubtitleBlur(event: FocusEvent, slideId?: string): void {
    this.completeBlur(event, 'Subtitle', slideId);
  }

  public OnSpeakerNotesChange(notes: string): void {
    if (!this.CanEditSlideElements) {
      return;
    }
    this.applySingleSlideMetadataPatch(this.ActiveSlide.SlideID, { SpeakerNotes: notes });
  }

  public OnInlineRegionContentBlur(region: SlideRegionSpec, event: FocusEvent, slideId?: string): void {
    this.completeBlur(event, 'MarkdownContent', slideId, region.RegionID);
  }

  public OnBigNumberFieldBlur(
    region: SlideRegionSpec,
    field: 'value' | 'label' | 'delta',
    event: FocusEvent,
    slideId?: string,
  ): void {
    const fields = { value: 'BigNumberValue', label: 'BigNumberLabel', delta: 'BigNumberDelta' } as const;
    this.completeBlur(event, fields[field], slideId, region.RegionID);
  }

  public OnQuoteAttributionBlur(region: SlideRegionSpec, event: FocusEvent, slideId?: string): void {
    this.completeBlur(event, 'QuoteAttribution', slideId, region.RegionID);
  }

  public OnChangeRegionKind(region: SlideRegionSpec, nextKind: SlideRegionKind): void {
    if (this.Composing || !this.CanEditRegion(region)) {
      return;
    }
    if (nextKind === 'mj-block' && !region.BlockSpec) {
      this.EmbedLiveEntityViewInRegion(region);
      return;
    }
    this.applySingleSlideRegionPatch(this.ActiveSlide.SlideID, {
      RegionID: region.RegionID,
      Kind: nextKind,
      BigNumberValue: nextKind === 'big-number' ? region.BigNumberValue : region.BigNumberValue,
      BigNumberLabel: nextKind === 'big-number' ? region.BigNumberLabel : region.BigNumberLabel,
      BigNumberDelta: nextKind === 'big-number' ? region.BigNumberDelta : region.BigNumberDelta,
    });
  }

  /**
   * Embeds a viewer-scoped Live MJ `EntityView` block into `region`.
   */
  public EmbedLiveEntityViewInRegion(region: SlideRegionSpec): void {
    if (!this.CanEditRegion(region)) {
      return;
    }
    const blockSpec: DocumentBlockSpec = {
      BlockID: `slide-blk-${this.ActiveSlide.SlideID}-${region.RegionID}`,
      Kind: 'EntityView',
      Mode: 'Live',
      Title: 'Live Enterprise Artifacts',
      EntityName: 'MJ: Artifacts',
      ExtraFilter: 'IsActive = 1',
      DisplayMode: 'table',
    };
    this.applySingleSlideRegionPatch(this.ActiveSlide.SlideID, {
      RegionID: region.RegionID,
      Kind: 'mj-block',
      BlockSpec: blockSpec,
    });
    void this.ExecuteSlideRegionBlock(region, blockSpec);
  }

  /**
   * Embeds an interactive MS OLE `Whiteboard` `Artifact` block into `region` (`§ 3.4.1`, `§ 5.1`),
   * creating and persisting a real delegated child `MJArtifactEntity` + `MJArtifactVersionEntity`
   * BEFORE inserting the region descriptor (`O4`, `A6`).
   */
  public async EmbedInlineWhiteboardInRegion(region: SlideRegionSpec): Promise<void> {
    if (!this.CanEditRegion(region)) {
      return;
    }
    const targetSlideId = this.ActiveSlide.SlideID;
    const targetSlideTitle = this.ActiveSlide.Title;
    const created = await this.createDelegatedWhiteboardArtifact(
      `${targetSlideTitle} · Architecture Whiteboard`,
    );
    if (!created || this.isComponentDestroyed) {
      return;
    }
    const blockSpec: DocumentBlockSpec = {
      BlockID: `slide-wb-${targetSlideId}-${region.RegionID}`,
      Kind: 'Artifact',
      Mode: 'Live',
      Title: 'Interactive Architecture Whiteboard',
      ArtifactID: created.artifact.ID,
      VersionID: created.version.ID,
      ArtifactType: 'Whiteboard',
      EmbedMode: 'Inline',
    };
    this.oleEditingRegionIds.add(region.RegionID);
    this.applySingleSlideRegionPatch(targetSlideId, {
      RegionID: region.RegionID,
      Kind: 'mj-block',
      BlockSpec: blockSpec,
    });
    this.cdr.markForCheck();
  }

  public IsOleRegionEditing(regionId: string): boolean {
    return this.oleEditingRegionIds.has(regionId);
  }

  public ToggleOleRegionEditing(regionId: string): void {
    if (this.oleEditingRegionIds.has(regionId)) {
      this.oleEditingRegionIds.delete(regionId);
    } else {
      this.oleEditingRegionIds.add(regionId);
    }
    this.cdr.markForCheck();
  }

  public GetRegionBlockSpec(region: SlideRegionSpec): DocumentBlockSpec | null {
    return SlideDeckEngine.Instance.ExtractRegionBlockSpec(region);
  }

  private getEmbeddedVersionCacheKey(artifactId: string, versionId?: string | null): string {
    return `${artifactId.trim().toLowerCase()}::${(versionId || 'latest').trim().toLowerCase()}`;
  }

  private cacheEmbeddedVersionEntity(artifactId: string, ver: MJArtifactVersionEntity): void {
    const latestKey = this.getEmbeddedVersionCacheKey(artifactId, undefined);
    this.embeddedArtifactVersions.set(latestKey, ver);
    this.failedEmbeddedVersionMessages.delete(latestKey);
    if (ver.ID) {
      const pinnedKey = this.getEmbeddedVersionCacheKey(artifactId, ver.ID);
      this.embeddedArtifactVersions.set(pinnedKey, ver);
      this.failedEmbeddedVersionMessages.delete(pinnedKey);
    }
  }

  public IsEmbeddedArtifactLoading(block: DocumentBlockSpec): boolean {
    const artifactId = block.ArtifactID?.trim();
    if (!artifactId) {
      return false;
    }
    return this.inFlightEmbeddedVersionKeys.has(
      this.getEmbeddedVersionCacheKey(artifactId, block.VersionID),
    );
  }

  public GetEmbeddedArtifactError(block: DocumentBlockSpec): string | undefined {
    const artifactId = block.ArtifactID?.trim();
    if (!artifactId) {
      return 'Embedded artifact ID is missing.';
    }
    return this.failedEmbeddedVersionMessages.get(
      this.getEmbeddedVersionCacheKey(artifactId, block.VersionID),
    );
  }

  public GetOrCreateEmbeddedArtifactVersion(
    _region: SlideRegionSpec,
    block: DocumentBlockSpec,
  ): MJArtifactVersionEntity | null {
    const artifactId = block.ArtifactID?.trim();
    if (!artifactId) {
      return null;
    }
    const key = this.getEmbeddedVersionCacheKey(artifactId, block.VersionID);
    const guardMsg = this.validateEmbeddedArtifactDepthAndCycle(artifactId);
    if (guardMsg) {
      if (!this.failedEmbeddedVersionMessages.has(key)) {
        this.failedEmbeddedVersionMessages.set(key, guardMsg);
      }
      return null;
    }
    const cached = this.embeddedArtifactVersions.get(key);
    if (cached) {
      return cached;
    }
    if (!this.inFlightEmbeddedVersionKeys.has(key) && !this.failedEmbeddedVersionMessages.has(key)) {
      void this.loadEmbeddedArtifactVersion(artifactId, block.VersionID);
    }
    return null;
  }

  private validateEmbeddedArtifactDepthAndCycle(targetArtifactId: string): string | null {
    const normalizedTarget = targetArtifactId.trim().toLowerCase();
    const selfId = this.artifactVersion?.ArtifactID?.trim().toLowerCase() ?? '';
    const ancestors = this.EffectiveAncestorArtifactIds;
    if ((selfId && normalizedTarget === selfId) || ancestors.has(normalizedTarget)) {
      return 'Circular artifact embedding prevented: cannot embed an artifact inside itself or an ancestor.';
    }
    const currentDepth = ancestors.size + (selfId ? 1 : 0);
    if (currentDepth >= MJ_MAX_EMBED_DEPTH) {
      return `Maximum nested artifact embed depth (${MJ_MAX_EMBED_DEPTH}) reached.`;
    }
    return null;
  }

  public get SheetEmbedWorksheetCharts(): Array<{ ChartID: string; Title?: string; ChartType: string }> {
    const ws =
      this.SheetEmbedWorkbookSheets.find(
        (s) => s.SheetID === this.SheetEmbedWorksheetName || s.Name === this.SheetEmbedWorksheetName,
      ) ?? this.SheetEmbedWorkbookSheets[0];
    return (ws?.Charts ?? []).map((c) => ({
      ChartID: c.ChartID,
      Title: c.Title,
      ChartType: c.ChartType,
    }));
  }

  public readonly RegionBlocks = GetSlideRegionBlocks;
  public readonly PlaybackOptions = NormalizeMediaPlayback;
  public readonly PlaybackSettings: ReadonlyArray<{ Key: keyof MediaPlayback; Label: string }> = [
    { Key: 'AutoplayMuted', Label: 'Autoplay Muted' },
    { Key: 'Loop', Label: 'Loop' },
    { Key: 'ShowControls', Label: 'Show Controls' },
  ];

  public get InspectedRegion(): SlideRegionSpec | undefined {
    return this.ActiveSlide?.Regions.find(region => region.RegionID === this.FocusedRegionID);
  }

  public InspectEmbeds(region: SlideRegionSpec): void {
    if (!this.CanEditRegion(region)) return;
    this.FocusedRegionID = region.RegionID;
    this.RightDrawerTab = 'embed';
  }

  public SetBlockChrome(region: SlideRegionSpec, block: DocumentBlockSpec, chrome: EmbedChrome): void {
    if (IsValidEmbedChrome(chrome)) this.updateEmbed(region, block, original => ({ ...original, EmbedChrome: chrome }));
  }

  public SetBlockPlayback(region: SlideRegionSpec, block: DocumentBlockSpec, key: keyof MediaPlayback, value: boolean): void {
    this.updateEmbed(region, block, original => ({
      ...original, MediaPlayback: { ...original.MediaPlayback, [key]: value },
    }));
  }

  private updateEmbed(
    region: SlideRegionSpec, block: DocumentBlockSpec, update: (original: DocumentBlockSpec) => DocumentBlockSpec,
  ): void {
    if (!this.CanEditRegion(region) || !this.ActiveSlide.Regions.includes(region)) return;
    const updated = MapSlideRegionBlocks(region, original => original.BlockID === block.BlockID ? update(original) : original);
    this.applySingleSlideRegionPatch(this.ActiveSlide.SlideID, updated);
  }

  public OpenUniversalEmbedPicker(region: SlideRegionSpec): void {
    if (!this.CanEditRegion(region)) return;
    this.targetUniversalEmbedRegionID = region.RegionID;
    this.ShowUniversalEmbedPicker = true;
    this.cdr.markForCheck();
  }

  public OnSlideUniversalEmbedSelected(event: UniversalEmbedSelectionEvent): void | Promise<void> {
    if (this.Composing) return;
    this.ShowUniversalEmbedPicker = false;
    if (!this.IsEditable || !this.targetUniversalEmbedRegionID) {
      return;
    }
    const region = this.ActiveSlide.Regions.find((r) => r.RegionID === this.targetUniversalEmbedRegionID);
    const targetSlideId = this.ActiveSlide.SlideID;
    this.targetUniversalEmbedRegionID = null;
    if (!region || !this.CanEditRegion(region)) {
      this.cdr.markForCheck();
      return;
    }

    const spec = event.Spec;
    const isDiagram = (event.ArtifactTypeName ?? '').trim().toLowerCase() === 'diagram';
    if (spec.SourceKind === 'artifact' && isDiagram && event.EmbedMode === 'Inline') {
      return this.insertInlineDelegatedDiagramSlideBlock(targetSlideId, region, event);
    }
    this.commitSlideUniversalEmbedSelection(targetSlideId, region, event, spec.TargetId, spec.VersionId ?? null, event.EmbedMode);
  }

  private async insertInlineDelegatedDiagramSlideBlock(
    targetSlideId: string,
    region: SlideRegionSpec,
    event: UniversalEmbedSelectionEvent,
  ): Promise<void> {
    const hostArtifactId = (this.artifactVersion?.ArtifactID ?? '').trim();
    const provider = this.getSafeProvider();
    const user = this.getSafeCurrentUser();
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
      this.notifyError('Inline delegated diagram copies require a saved host presentation with server GraphQL access.');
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
      this.commitSlideUniversalEmbedSelection(targetSlideId, region, event, created.ArtifactID, null, 'Inline');
    } catch (err) {
      LogError(err);
      this.notifyError(err instanceof Error ? err.message : 'Failed to create inline delegated diagram copy.');
    }
  }

  private commitSlideUniversalEmbedSelection(
    targetSlideId: string,
    region: SlideRegionSpec,
    event: UniversalEmbedSelectionEvent,
    resolvedArtifactId: string,
    resolvedVersionId: string | null,
    resolvedEmbedMode?: 'Link' | 'Inline',
  ): void {
    const spec = event.Spec;
    const blockId = `slide-embed-${Date.now().toString(36)}`;
    const targetDisplayMode: EmbedDisplayMode = spec.DisplayMode ?? 'live';
    let blockSpec: DocumentBlockSpec;

    if (spec.SourceKind === 'user_view' || spec.SourceKind === 'entity_records') {
      blockSpec = {
        BlockID: blockId,
        Kind: 'EntityView',
        Title: event.Label,
        Mode: 'Live',
        EntityName: event.EntityName,
        ViewID: spec.SourceKind === 'user_view' ? spec.TargetId : undefined,
        ViewName: event.ViewName,
        ViewTypeID: event.ViewTypeID,
        ViewTypeName: event.ViewTypeName ?? undefined,
        ViewTypeOverride: spec.ViewTypeOverride ?? null,
        EmbedDisplayMode: targetDisplayMode,
      };
    } else if (spec.SourceKind === 'saved_query') {
      blockSpec = {
        BlockID: blockId,
        Kind: 'SavedQuery',
        Title: event.Label,
        Mode: 'Live',
        QueryID: spec.TargetId,
        QueryName: event.QueryName,
        EmbedDisplayMode: targetDisplayMode,
      };
    } else if (spec.SourceKind === 'dashboard_part') {
      blockSpec = {
        BlockID: blockId,
        Kind: 'DashboardPart',
        Title: event.Label,
        Mode: 'Live',
        DashboardID: spec.DashboardID || spec.TargetId,
        DashboardPartID: spec.DashboardPartID,
        EmbedDisplayMode: targetDisplayMode,
      };
    } else if (spec.SourceKind === 'component_spec') {
      blockSpec = {
        BlockID: blockId,
        Kind: 'InteractiveComponent',
        Title: event.Label,
        Mode: 'Live',
        ComponentID: spec.TargetId,
        ComponentName: event.ComponentName || event.Label,
        EmbedDisplayMode: targetDisplayMode,
      };
    } else if (spec.SourceKind === 'artifact') {
      const isWorkflow = (event.ArtifactTypeName ?? '').trim().toLowerCase() === 'workflow';
      blockSpec = {
        BlockID: blockId,
        Kind: 'Artifact',
        Title: event.Label,
        Mode: 'Live',
        ArtifactID: resolvedArtifactId,
        ArtifactType: event.ArtifactTypeName || 'Artifact',
        VersionID: resolvedVersionId,
        ...(event.PageID ? { PageID: event.PageID } : isWorkflow ? { PageID: 'flow' } : {}),
        EmbedMode: isWorkflow ? 'Link' : (resolvedEmbedMode ?? 'Link'),
        EmbedDisplayMode: targetDisplayMode,
      };
    } else {
      const exhaustive: never = spec.SourceKind;
      throw new Error(`Unsupported embed source ${exhaustive}`);
    }

    blockSpec.EmbedChrome = spec.EmbedChrome ?? 'content-only';
    blockSpec.MediaPlayback = spec.MediaPlayback;
    blockSpec.RenditionID = spec.RenditionID;

    // P1 #5: Never commit an unsigned/empty Mode:'Frozen' descriptor to the slide deck.
    // Route snapshot insertion through the acknowledged server freeze workflow first.
    if (targetDisplayMode === 'snapshot') {
      this.PromptFreezeSlideRegionBlock(region, blockSpec);
      this.StatusBannerMessage = `Review security acknowledgement to capture a signed snapshot for "${event.Label}".`;
      this.cdr.markForCheck();
      return;
    }

    const { Deck: updatedDeck, UpdatedRegion } = SlideDeckEngine.Instance.UpsertSlideRegion(
      this.Deck,
      targetSlideId,
      { RegionID: region.RegionID, Kind: 'mj-block', BlockSpec: blockSpec },
      this.buildLockContext(),
    );
    const updatedSlide = updatedDeck.Slides.find((s) => s.SlideID === targetSlideId);
    if (UpdatedRegion && updatedSlide) {
      this.Deck = updatedDeck;
      this.session?.UpdateSlideInDeck(updatedSlide, this.Deck);
      this.syncRawDeckJson();
      void this.ExecuteSlideRegionBlock(UpdatedRegion, blockSpec);
    }
    this.cdr.markForCheck();
  }

  public IsLegacyFrozenSlideSvgChart(block: DocumentBlockSpec): boolean {
    return (
      block.Mode === 'Frozen' &&
      this.IsChartDisplayBlock(block) &&
      !block.ViewTypeID &&
      !block.ViewTypeName &&
      !block.ViewTypeOverride
    );
  }

  public GetEmbedSpecForSlideBlock(block: DocumentBlockSpec, slotHeight = block.HeightPx ?? 260): EmbedContractSpec {
    const viewTypeOverride = NormalizeBuiltInViewTypeName(
      block.ViewTypeOverride ?? block.ViewTypeName ?? null,
    );
    const displayMode: EmbedDisplayMode =
      this.IsPresentationActive || block.Mode === 'Frozen'
        ? 'snapshot'
        : block.EmbedDisplayMode ?? 'live';
    const sourceKind =
      block.Kind === 'EntityView'
        ? block.ViewID
          ? 'user_view'
          : 'entity_records'
        : block.Kind === 'SavedQuery'
          ? 'saved_query'
          : block.Kind === 'InteractiveComponent'
            ? 'component_spec'
            : block.Kind === 'DashboardPart' ? 'dashboard_part' : 'artifact';
    const targetId =
      sourceKind === 'user_view'
        ? block.ViewID || ''
        : sourceKind === 'entity_records'
          ? block.EntityName || ''
          : sourceKind === 'saved_query'
            ? block.QueryID || block.QueryName || ''
            : sourceKind === 'component_spec'
              ? block.ComponentID || block.ComponentName || ''
              : sourceKind === 'dashboard_part' ? block.DashboardID || block.DashboardName || '' : block.ArtifactID || '';
    const key = `${sourceKind}|${targetId}|${block.DashboardPartID ?? ''}|${block.VersionID ?? ''}|${displayMode}|${viewTypeOverride ?? ''}|${block.Title ?? ''}|${slotHeight}`;
    const existing = this.slideEmbedSpecCache.get(block.BlockID);
    if (existing && existing.key === key) {
      return existing.spec;
    }
    const spec: EmbedContractSpec = {
      SourceKind: sourceKind,
      TargetId: targetId,
      ...(sourceKind === 'dashboard_part' ? { DashboardID: block.DashboardID, DashboardPartID: block.DashboardPartID } : {}),
      VersionId: block.VersionID ?? null,
      DisplayMode: displayMode,
      ViewTypeOverride: viewTypeOverride,
      TitleOverride: block.Title ?? null,
      HeightPx: slotHeight,
      RefreshPolicy: displayMode === 'snapshot' ? 'manual' : 'on_open',
    };
    this.slideEmbedSpecCache.set(block.BlockID, { key, spec });
    return spec;
  }

  private projectFrozenSlideBlockForViewer(
    block: DocumentBlockSpec,
    regionId = this.regionFor(block),
    slideId = this.DisplayedSlide?.SlideID,
  ): {
    Allowed: boolean;
    Snapshot: FrozenBlockSnapshot | null;
    Columns: DocumentBlockColumn[];
    Rows: DocumentBlockExecutionResult['Rows'];
    ErrorMessage?: string;
  } {
    if (!block.FrozenSnapshot) {
      return {
        Allowed: false,
        Snapshot: null,
        Columns: [],
        Rows: [],
        ErrorMessage: 'Frozen block is missing a valid FrozenSnapshot payload.',
      };
    }
    const snap = block.FrozenSnapshot;
    const hostArtifactId = (this.artifactVersion?.ArtifactID ?? '').trim();

    if (IsProtectedDiagramArtifactBlock(block)) {
      if (this.isGuestSnapshotMode) {
        return {
          Allowed: false,
          Snapshot: null,
          Columns: [],
          Rows: [],
          ErrorMessage: 'Frozen Diagram and Workflow embeds are closed in guest snapshot mode.',
        };
      }
      if (!hostArtifactId) {
        return {
          Allowed: false,
          Snapshot: null,
          Columns: [],
          Rows: [],
          ErrorMessage: 'Host artifact ID is required to render a frozen Diagram or Workflow snapshot.',
        };
      }
      if (!this.IsSnapshotVerified(block, regionId, slideId)) {
        return {
          Allowed: false,
          Snapshot: null,
          Columns: [],
          Rows: [],
          ErrorMessage: 'Frozen Diagram/Workflow snapshot requires host-bound server verification.',
        };
      }
      if (snap.Binding?.ArtifactID && !UUIDsEqual(snap.Binding.ArtifactID, hostArtifactId)) {
        return {
          Allowed: false,
          Snapshot: null,
          Columns: [],
          Rows: [],
          ErrorMessage: 'Frozen Diagram/Workflow snapshot host binding mismatch.',
        };
      }
      if (snap.Columns.length > 0 || snap.Rows.length > 0 || snap.TotalRowCount !== 0) {
        return {
          Allowed: false,
          Snapshot: null,
          Columns: [],
          Rows: [],
          ErrorMessage: 'Frozen Diagram/Workflow snapshot carries unexpected tabular data.',
        };
      }
      const snapLeaf = NormalizeProtectedDiagramLeafType(snap.ArtifactTypeSnapshot);
      const outerLeaf = block.ArtifactType ? NormalizeProtectedDiagramLeafType(block.ArtifactType) : snapLeaf;
      if (!snapLeaf || outerLeaf !== snapLeaf) {
        return {
          Allowed: false,
          Snapshot: null,
          Columns: [],
          Rows: [],
          ErrorMessage: 'Frozen Diagram/Workflow snapshot type metadata mismatch.',
        };
      }
      if (!block.ArtifactID?.trim() || typeof block.VersionID !== 'string' || !block.VersionID.trim() || typeof block.PageID !== 'string' || !block.PageID.trim()) {
        return {
          Allowed: false,
          Snapshot: null,
          Columns: [],
          Rows: [],
          ErrorMessage: 'Frozen Diagram/Workflow snapshot requires pinned ArtifactID, VersionID, and PageID.',
        };
      }
      const sceneCheck = ValidateProjectedFrozenDiagramScene(snap.ArtifactContentSnapshot, {
        SourceType: snapLeaf,
        SourceArtifactID: block.ArtifactID,
        SourceVersionID: block.VersionID,
        PageID: block.PageID,
      });
      if (!sceneCheck.Valid || !sceneCheck.Scene) {
        return {
          Allowed: false,
          Snapshot: null,
          Columns: [],
          Rows: [],
          ErrorMessage: sceneCheck.ErrorMessage ?? 'Frozen Diagram/Workflow scene validation failed.',
        };
      }
      return {
        Allowed: true,
        Snapshot: {
          ...snap,
          Columns: [],
          Rows: [],
          TotalRowCount: 0,
          ArtifactContentSnapshot: JSON.stringify(sceneCheck.Scene),
          ArtifactTypeSnapshot: sceneCheck.Scene.SourceType,
        },
        Columns: [],
        Rows: [],
      };
    }

    if (this.isGuestSnapshotMode) {
      return {
        Allowed: true,
        Snapshot: block.FrozenSnapshot,
        Columns: block.FrozenSnapshot.Columns,
        Rows: block.FrozenSnapshot.Rows,
      };
    }
    return DocumentLiveBlockEngine.Instance.ProjectFrozenSnapshotForViewer(
      block,
      this.getSafeCurrentUser(),
      this.getSafeProvider(),
      hostArtifactId || undefined,
    );
  }

  public GetFrozenSnapshotForSlideBlock(block: DocumentBlockSpec, regionId = this.regionFor(block)): FrozenBlockSnapshot | null {
    if (!this.CanDisplay) return null;
    if (block.FrozenSnapshot) {
      if (!this.IsSnapshotVerified(block, regionId, this.DisplayedSlide.SlideID)) return null;
      return this.projectFrozenSlideBlockForViewer(block, regionId, this.DisplayedSlide.SlideID).Snapshot;
    }
    const liveResult = this.currentResult(block, regionId);
    const displayData = this.GetDisplayRowsForBlock(block, regionId);
    if (displayData && displayData.Columns.length > 0) {
      return {
        FrozenAt: new Date().toISOString(),
        FrozenByUserID: '',
        FrozenByUserName: '',
        Columns: displayData.Columns,
        Rows: displayData.Rows,
        TotalRowCount: displayData.Rows.length,
        EntityName: liveResult?.EntityName ?? block.EntityName,
        ViewID: liveResult?.ViewID ?? block.ViewID,
        ViewName: liveResult?.ViewName ?? block.ViewName,
        ViewTypeID: liveResult?.ViewTypeID ?? block.ViewTypeID,
        ViewTypeName: liveResult?.ViewTypeName ?? block.ViewTypeName,
        ViewTypeOverride:
          liveResult?.ViewTypeOverride !== undefined ? liveResult.ViewTypeOverride : block.ViewTypeOverride,
        DisplayState: liveResult?.DisplayState !== undefined ? liveResult.DisplayState : block.DisplayState,
        SecurityWarningAcknowledged: true,
      };
    }
    return null;
  }

  public OnSlideEmbedDisplayModeChanged(
    region: SlideRegionSpec,
    block: DocumentBlockSpec,
    mode: EmbedDisplayMode,
  ): void {
    if (!this.CanEditRegion(region)) return;
    if (mode === 'snapshot' && block.Mode !== 'Frozen') {
      this.PromptFreezeSlideRegionBlock(region, block);
      return;
    }
    const updatedBlock: DocumentBlockSpec =
      mode === 'snapshot'
        ? { ...block, Mode: 'Frozen', EmbedDisplayMode: mode }
        : { ...DocumentLiveBlockEngine.Instance.UnfreezeBlock(block), EmbedDisplayMode: mode };
    const { Deck: updatedDeck, UpdatedRegion } = SlideDeckEngine.Instance.UpsertSlideRegion(
      this.Deck,
      this.ActiveSlide.SlideID,
      { RegionID: region.RegionID, Kind: 'mj-block', BlockSpec: updatedBlock },
      this.buildLockContext(),
    );
    const updatedSlide = updatedDeck.Slides.find((s) => s.SlideID === this.ActiveSlide.SlideID);
    if (UpdatedRegion && updatedSlide) {
      this.Deck = updatedDeck;
      this.session?.UpdateSlideInDeck(updatedSlide, this.Deck);
      this.syncRawDeckJson();
      if (block.Mode === 'Frozen' && mode !== 'snapshot') {
        this.refreshDriftSummariesForActiveSlide();
        void this.ExecuteSlideRegionBlock(region, updatedBlock);
      }
    }
    this.cdr.markForCheck();
  }

  public OnSlideEmbedViewTypeChanged(
    region: SlideRegionSpec,
    block: DocumentBlockSpec,
    viewType: BuiltInViewTypeName | null,
  ): void {
    if (!this.CanEditRegion(region)) return;
    const updatedBlock: DocumentBlockSpec = { ...block, ViewTypeOverride: viewType };
    const { Deck: updatedDeck, UpdatedRegion } = SlideDeckEngine.Instance.UpsertSlideRegion(
      this.Deck,
      this.ActiveSlide.SlideID,
      { RegionID: region.RegionID, Kind: 'mj-block', BlockSpec: updatedBlock },
      this.buildLockContext(),
    );
    const updatedSlide = updatedDeck.Slides.find((s) => s.SlideID === this.ActiveSlide.SlideID);
    if (UpdatedRegion && updatedSlide) {
      this.Deck = updatedDeck;
      this.session?.UpdateSlideInDeck(updatedSlide, this.Deck);
      this.syncRawDeckJson();
    }
    this.cdr.markForCheck();
  }

  public OnSlideEmbedOpenInTab(event: EmbedOpenInTabEvent): void {
    if (event.SourceKind === 'user_view' || event.SourceKind === 'entity_records') {
      const queryParams: Record<string, string> = {};
      if (event.EntityName) queryParams['entity'] = event.EntityName;
      if (event.SourceKind === 'user_view' && event.TargetId) queryParams['viewId'] = event.TargetId;
      this.navigationRequest.emit({ appName: 'Data Explorer', navItemName: 'Data', queryParams });
    } else if (event.SourceKind === 'saved_query') {
      this.navigationRequest.emit({
        appName: 'Data Explorer',
        navItemName: 'Queries',
        queryParams: { queryId: event.TargetId },
      });
    } else if (event.SourceKind === 'dashboard_part' || event.SourceKind === 'component_spec') {
      this.StatusBannerMessage = 'Opening this embed in a separate tab is unsupported.';
      this.cdr.markForCheck();
    } else if (event.SourceKind === 'artifact') {
      this.navigationRequest.emit({
        navItemName: 'Artifacts',
        ArtifactID: event.TargetId,
        ArtifactName: event.ArtifactTypeName,
      });
    } else {
      const exhaustive: never = event.SourceKind;
      throw new Error(`Unsupported embed source ${exhaustive}`);
    }
  }

  public async OpenSheetEmbedModal(region: SlideRegionSpec): Promise<void> {
    if (!this.CanEditRegion(region)) return;
    this.targetSheetEmbedRegionID = region.RegionID;
    this.ShowSheetEmbedModal = true;
    this.SheetEmbedMode = 'chart';
    this.SheetEmbedWorksheetName = '';
    this.SheetEmbedChartID = '';
    this.SheetEmbedRange = 'A1:D8';
    this.SheetEmbedPinVersion = false;
    this.SheetEmbedWorkbookSheets = [];
    this.SheetEmbedLatestVersionID = '';
    this.SheetEmbedLatestVersionNumber = 0;

    const provider = this.getSafeProvider();
    const user = this.getSafeCurrentUser();
    if (provider && user) {
      try {
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<{ ID: string; Name: string; Type: string }>(
          {
            EntityName: 'MJ: Artifacts',
            ExtraFilter: `Type LIKE '%Spreadsheet%'`,
            OrderBy: '__mj_UpdatedAt DESC',
            Fields: ['ID', 'Name', 'Type'],
            MaxRows: 30,
            ResultType: 'simple',
          },
          user,
        );
        if (res.Success && res.Results) {
          this.AvailableSpreadsheetArtifacts = res.Results.map((r) => ({ ID: r.ID, Name: r.Name }));
          if (this.AvailableSpreadsheetArtifacts.length > 0 && !this.SheetEmbedArtifactID) {
            this.SheetEmbedArtifactID = this.AvailableSpreadsheetArtifacts[0].ID;
            await this.OnSheetEmbedArtifactSelected(this.SheetEmbedArtifactID);
          }
        }
      } catch (err) {
        LogError(err);
      }
    }
    this.cdr.markForCheck();
  }

  public async OnSheetEmbedArtifactSelected(artifactId: string): Promise<void> {
    this.SheetEmbedArtifactID = artifactId;
    this.SheetEmbedWorkbookSheets = [];
    this.SheetEmbedWorksheetName = '';
    this.SheetEmbedChartID = '';
    this.SheetEmbedLatestVersionID = '';
    this.SheetEmbedLatestVersionNumber = 0;

    const provider = this.getSafeProvider();
    const user = this.getSafeCurrentUser();
    if (!provider || !user || !artifactId) {
      this.cdr.markForCheck();
      return;
    }
    try {
      const rv = RunView.FromMetadataProvider(provider);
      const res = await rv.RunView<MJArtifactVersionEntity>(
        {
          EntityName: 'MJ: Artifact Versions',
          ExtraFilter: `ArtifactID='${EscapeSQLString(artifactId)}'`,
          OrderBy: 'VersionNumber DESC',
          MaxRows: 1,
          ResultType: 'entity_object',
        },
        user,
      );
      const latest = res.Success ? res.Results?.[0] : undefined;
      if (latest) {
        this.latestWorkbookVersions.set(artifactId.trim().toLowerCase(), latest);
        this.cacheEmbeddedVersionEntity(artifactId, latest);
        this.SheetEmbedLatestVersionID = latest.ID;
        this.SheetEmbedLatestVersionNumber = latest.VersionNumber ?? 1;
        const wb = SpreadsheetEngine.Instance.ParseWorkbook(latest.Content || '{}');
        this.SheetEmbedWorkbookSheets = wb.Worksheets ?? [];
        if (this.SheetEmbedWorkbookSheets.length > 0) {
          this.SheetEmbedWorksheetName = this.SheetEmbedWorkbookSheets[0].SheetID;
          if (this.SheetEmbedWorksheetCharts.length > 0) {
            this.SheetEmbedChartID = this.SheetEmbedWorksheetCharts[0].ChartID;
          }
        }
      }
    } catch (err) {
      LogError(err);
    }
    this.cdr.markForCheck();
  }

  public OnSheetEmbedWorksheetChanged(sheetName: string): void {
    this.SheetEmbedWorksheetName = sheetName;
    if (this.SheetEmbedMode === 'chart' && this.SheetEmbedWorksheetCharts.length > 0) {
      this.SheetEmbedChartID = this.SheetEmbedWorksheetCharts[0].ChartID;
    }
    this.cdr.markForCheck();
  }

  public ConfirmSheetEmbedModal(): void {
    if (!this.IsEditable || !this.targetSheetEmbedRegionID || !this.SheetEmbedArtifactID) {
      return;
    }
    const region = this.ActiveSlide.Regions.find((r) => r.RegionID === this.targetSheetEmbedRegionID);
    if (!region || !this.CanEditRegion(region)) {
      this.ShowSheetEmbedModal = false;
      this.StatusBannerMessage = region ? 'This slide region is locked.' : '';
      this.cdr.markForCheck();
      return;
    }
    const blockId = `sheet-block-${Date.now().toString(36)}`;
    const selectedArt = this.AvailableSpreadsheetArtifacts.find((a) => UUIDsEqual(a.ID, this.SheetEmbedArtifactID));
    const blockSpec: DocumentBlockSpec = {
      BlockID: blockId,
      Kind: 'Artifact',
      Title:
        this.SheetEmbedMode === 'chart'
          ? `${selectedArt?.Name || 'Spreadsheet'} — Chart`
          : `${selectedArt?.Name || 'Spreadsheet'} (${this.SheetEmbedRange})`,
      Mode: 'Live',
      ArtifactID: this.SheetEmbedArtifactID,
      ArtifactType: 'Spreadsheet',
      SheetID: this.SheetEmbedWorksheetName || undefined,
      SheetChartID: this.SheetEmbedMode === 'chart' ? this.SheetEmbedChartID || undefined : undefined,
      SheetRange: this.SheetEmbedMode === 'range' ? this.SheetEmbedRange || undefined : undefined,
      VersionID: this.SheetEmbedPinVersion && this.SheetEmbedLatestVersionID ? this.SheetEmbedLatestVersionID : undefined,
    };

    const { Deck: updatedDeck, UpdatedRegion } = SlideDeckEngine.Instance.UpsertSlideRegion(
      this.Deck,
      this.ActiveSlide.SlideID,
      { RegionID: region.RegionID, Kind: 'mj-block', BlockSpec: blockSpec },
      this.buildLockContext(),
    );
    const updatedSlide = updatedDeck.Slides.find((s) => s.SlideID === this.ActiveSlide.SlideID);
    if (UpdatedRegion && updatedSlide) {
      this.Deck = updatedDeck;
      this.session?.UpdateSlideInDeck(updatedSlide, this.Deck);
      this.syncRawDeckJson();
      void this.ExecuteSlideRegionBlock(UpdatedRegion, blockSpec);
    }
    this.ShowSheetEmbedModal = false;
    this.targetSheetEmbedRegionID = null;
    this.cdr.markForCheck();
  }

  public GetEmbeddedVersionNumber(block: DocumentBlockSpec): number {
    const artifactId = block.ArtifactID?.trim();
    if (!artifactId) return 1;
    const key = this.getEmbeddedVersionCacheKey(artifactId, block.VersionID);
    return this.embeddedArtifactVersions.get(key)?.VersionNumber ?? 1;
  }

  public GetNewerSourceWorkbookVersion(block: DocumentBlockSpec): MJArtifactVersionEntity | null {
    if (block.Kind !== 'Artifact' || !block.ArtifactID || !block.VersionID) {
      return null;
    }
    const artifactId = block.ArtifactID.trim().toLowerCase();
    const latest = this.latestWorkbookVersions.get(artifactId);
    if (!latest || UUIDsEqual(latest.ID, block.VersionID)) {
      return null;
    }
    const currentNum = this.GetEmbeddedVersionNumber(block);
    if ((latest.VersionNumber ?? 0) <= currentNum) {
      return null;
    }
    return latest;
  }

  public UpdateRegionBlockToLatestWorkbookVersion(region: SlideRegionSpec, block: DocumentBlockSpec): void {
    if (!this.CanEditRegion(region)) return;
    const newer = this.GetNewerSourceWorkbookVersion(block);
    if (!newer) return;
    const nextBlock: DocumentBlockSpec = {
      ...block,
      VersionID: newer.ID,
    };
    const { Deck: updatedDeck, UpdatedRegion } = SlideDeckEngine.Instance.UpsertSlideRegion(
      this.Deck,
      this.ActiveSlide.SlideID,
      { RegionID: region.RegionID, Kind: 'mj-block', BlockSpec: nextBlock },
      this.buildLockContext(),
    );
    const updatedSlide = updatedDeck.Slides.find((s) => s.SlideID === this.ActiveSlide.SlideID);
    if (UpdatedRegion && updatedSlide) {
      this.Deck = updatedDeck;
      this.session?.UpdateSlideInDeck(updatedSlide, this.Deck);
      this.syncRawDeckJson();
      void this.ExecuteSlideRegionBlock(UpdatedRegion, nextBlock);
      this.StatusBannerMessage = `Updated ${block.Title || 'embedded workbook'} to v${newer.VersionNumber}.`;
    }
    this.cdr.markForCheck();
  }

  private async loadEmbeddedArtifactVersion(artifactId: string, versionId?: string | null): Promise<void> {
    if (!this.CanDisplay) return;
    const scope = this.SceneScope;
    const stale = () => this.isComponentDestroyed || this.SceneScope !== scope;
    const key = this.getEmbeddedVersionCacheKey(artifactId, versionId);
    if (this.inFlightEmbeddedVersionKeys.has(key)) {
      return;
    }

    const guardMsg = this.validateEmbeddedArtifactDepthAndCycle(artifactId);
    if (guardMsg) {
      this.failedEmbeddedVersionMessages.set(key, guardMsg);
      this.cdr.markForCheck();
      return;
    }

    if (!IsValidUUID(artifactId) || (versionId && !IsValidUUID(versionId))) {
      this.failedEmbeddedVersionMessages.set(
        key,
        `Embedded artifact reference "${artifactId}" is not a valid artifact UUID.`,
      );
      this.cdr.markForCheck();
      return;
    }

    if (this.isGuestSnapshotMode) {
      return;
    }

    const provider = this.getSafeProvider();
    const user = this.getSafeCurrentUser();
    if (!provider || !user) {
      this.failedEmbeddedVersionMessages.set(key, 'Embedded artifact unavailable or access denied.');
      this.cdr.markForCheck();
      return;
    }

    const normalizedArtifactId = artifactId.trim().toLowerCase();
    this.inFlightEmbeddedVersionKeys.add(key);
    try {
      const rv = RunView.FromMetadataProvider(provider);
      const filter = versionId
        ? `ID='${EscapeSQLString(versionId)}' AND ArtifactID='${EscapeSQLString(artifactId)}'`
        : `ArtifactID='${EscapeSQLString(artifactId)}'`;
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
      if (stale()) return;
      const entity = res.Success ? res.Results?.[0] : undefined;
      if (entity) {
        this.embeddedArtifactVersions.set(key, entity);
        if (!versionId && entity.ID) {
          this.embeddedArtifactVersions.set(this.getEmbeddedVersionCacheKey(artifactId, entity.ID), entity);
          this.latestWorkbookVersions.set(normalizedArtifactId, entity);
        } else if (versionId && !this.latestWorkbookVersions.has(normalizedArtifactId)) {
          const latestRes = await rv.RunView<MJArtifactVersionEntity>(
            {
              EntityName: 'MJ: Artifact Versions',
              ExtraFilter: `ArtifactID='${EscapeSQLString(artifactId)}'`,
              OrderBy: 'VersionNumber DESC',
              MaxRows: 1,
              ResultType: 'entity_object',
            },
            user,
          );
          if (stale()) return;
          const latestEntity = latestRes.Success ? latestRes.Results?.[0] : undefined;
          if (latestEntity) {
            this.latestWorkbookVersions.set(normalizedArtifactId, latestEntity);
          }
        }
        if (!this.embeddedArtifactTypes.Has(artifactId)) {
          const artRes = await rv.RunView<{ ID?: string; Type?: string }>(
            {
              EntityName: 'MJ: Artifacts',
              ExtraFilter: `ID='${EscapeSQLString(artifactId)}'`,
              Fields: ['ID', 'Type'],
              MaxRows: 1,
              ResultType: 'simple',
            },
            user,
          );
          if (stale()) return;
          const resolvedType = artRes.Success ? artRes.Results?.[0]?.Type : undefined;
          if (resolvedType && resolvedType.trim()) {
            this.embeddedArtifactTypes.Set(artifactId, resolvedType.trim());
          }
        }
        this.failedEmbeddedVersionMessages.delete(key);
      } else {
        this.failedEmbeddedVersionMessages.set(
          key,
          res.ErrorMessage || 'Embedded artifact unavailable or access denied.',
        );
      }
    } catch (err) {
      if (stale()) return;
      LogError(err);
      this.failedEmbeddedVersionMessages.set(
        key,
        err instanceof Error ? err.message : 'Failed to load embedded artifact.',
      );
    } finally {
      if (!stale()) this.inFlightEmbeddedVersionKeys.delete(key);
      this.cdr.markForCheck();
    }
  }

  public async OnEmbeddedArtifactContentCommitted(
    region: SlideRegionSpec,
    block: DocumentBlockSpec,
    committedContent: string,
  ): Promise<void> {
    if (!this.CanEditRegion(region)) {
      return;
    }
    const targetSlideId = this.ActiveSlide.SlideID;
    const current = this.blockUpdateGuard(targetSlideId, region, block.BlockID);
    const childArtifactId = block.ArtifactID?.trim();
    const provider = this.getSafeProvider();
    const user = this.getSafeCurrentUser();
    if (!childArtifactId || !provider || !user) {
      this.notifyError('Cannot commit embedded artifact edits: metadata provider or user context unavailable.');
      return;
    }

    try {
      const rv = RunView.FromMetadataProvider(provider);
      const maxRes = await rv.RunView<{ ID: string; VersionNumber: number }>(
        {
          EntityName: 'MJ: Artifact Versions',
          ExtraFilter: `ArtifactID='${EscapeSQLString(childArtifactId)}'`,
          OrderBy: 'VersionNumber DESC',
          Fields: ['ID', 'VersionNumber'],
          MaxRows: 1,
          ResultType: 'simple',
        },
        user,
      );
      const currentMax =
        maxRes.Success && maxRes.Results?.[0]?.VersionNumber ? maxRes.Results[0].VersionNumber : 0;
      const nextVerNum = currentMax + 1;

      const ver = await provider.GetEntityObject<MJArtifactVersionEntity>('MJ: Artifact Versions', user);
      ver.NewRecord();
      ver.ArtifactID = childArtifactId;
      ver.VersionNumber = nextVerNum;
      ver.Name = block.Title || 'Embedded Slide Whiteboard';
      ver.UserID = user.ID;
      ver.Content = committedContent;

      const saved = await ver.Save();
      if (!saved || !ver.ID) {
        const msg = ver.LatestResult?.Message || 'Failed to save embedded artifact version.';
        LogError(msg);
        this.notifyError(msg);
        return;
      }

      if (!current()) return;
      this.cacheEmbeddedVersionEntity(childArtifactId, ver);

      if (block.VersionID) {
        const updatedBlock: DocumentBlockSpec = {
          ...block,
          VersionID: ver.ID,
        };
        this.applySingleSlideRegionPatch(targetSlideId, {
          RegionID: region.RegionID,
          Kind: 'mj-block',
          BlockSpec: updatedBlock,
        });
      } else {
        this.cdr.markForCheck();
      }
    } catch (err) {
      LogError(err);
      this.notifyError(err instanceof Error ? err.message : 'Failed to save embedded artifact version.');
    }
  }

  public async ExecuteSlideRegionBlock(region: SlideRegionSpec, block: DocumentBlockSpec, slideId = this.ActiveSlideID): Promise<void> {
    if (!this.CanDisplay || this.isComponentDestroyed) return;
    const id = slideId + ':' + region.RegionID + ':' + block.BlockID;
    const revision = this.sourceRevision(block);
    const generation = ++this.requestGeneration;
    this.cancelPending.get(id)?.abort();
    this.loadedBlockSpecs.set(id, { revision, generation, slideId });
    this.blockResultsByBlockId.delete(id);
    this.blockTasks.delete(id);
    this.invalidateSlide(slideId);
    const stale = () => this.isComponentDestroyed || !this.CanDisplay ||
      this.loadedBlockSpecs.get(id)?.generation !== generation || this.sourceRevision(block) !== revision;
    // The live engine has no AbortSignal. Release all waiting consumers now and ignore late transport replies.
    const abortController = new AbortController();
    this.cancelPending.set(id, abortController);
    const cancelled = new Promise<void>(resolve => {
      abortController.signal.addEventListener('abort', () => resolve(), { once: true });
    });
    try {
      await Promise.race([this.executeBlock(region, block, slideId, id, stale), cancelled]);
    } catch (error) {
      if (stale()) return;
      LogError(error);
      this.blockResultsByBlockId.set(id, {
        Success: false, BlockID: block.BlockID, Kind: block.Kind, Mode: block.Mode, AccessDenied: true,
        Columns: [], Rows: [], TotalRowCount: 0, ErrorMessage: 'Unable to verify the snapshot.',
      });
    } finally {
      if (this.loadedBlockSpecs.get(id)?.generation === generation) this.cancelPending.delete(id);
    }
    if (stale()) return;
    this.invalidateSlide(slideId);
    if (slideId === this.ActiveSlideID) {
      this.refreshDriftSummariesForActiveSlide();
      this.ScheduleFit();
    }
    this.cdr.markForCheck();
  }

  private async executeBlock(
    _region: SlideRegionSpec, block: DocumentBlockSpec, slideId: string, id: string, isStale: () => boolean,
  ): Promise<void> {
    if (this.IsInlineOleArtifactBlock(block) && (block.Mode !== 'Frozen' || !block.FrozenSnapshot)) return;
    if (block.Mode === 'Frozen' && block.FrozenSnapshot) {
      const provider = this.getSafeProvider();
      const hostArtifactId = (this.artifactVersion?.ArtifactID ?? '').trim();
      const requestKey = DocumentLiveBlockEngine.Instance.BuildFrozenSnapshotCacheKey(
        block,
        hostArtifactId || undefined,
      );
      const verified =
        !this.isGuestSnapshotMode && provider && this.collabService.HasCollaborationBackend(provider)
          ? await this.collabService.VerifyFrozenSnapshotOnServer(
              block,
              hostArtifactId,
              provider,
            )
          : this.IsSnapshotVerified(block, _region.RegionID, slideId);
      if (isStale()) return;
      // Re-compute the canonical key AFTER await; never stamp the pre-request verdict onto a
      // block whose snapshot or host identity mutated while verification was in-flight (`P0-2`).
      const currentHostArtifactId = (this.artifactVersion?.ArtifactID ?? '').trim();
      const currentKey = DocumentLiveBlockEngine.Instance.BuildFrozenSnapshotCacheKey(
        block,
        currentHostArtifactId || undefined,
      );
      if (!requestKey || currentHostArtifactId !== hostArtifactId || currentKey !== requestKey) return;
      const denied = this.GetBlockPreVerifiedSnapshot(block, _region.RegionID, slideId)?.Verified === false;
      if (!verified || denied) {
        this.blockResultsByBlockId.set(id, {
          Success: false, BlockID: block.BlockID, Kind: block.Kind, Mode: 'Frozen',
          AccessDenied: true, Columns: [], Rows: [], TotalRowCount: 0, ErrorMessage: 'Unverified snapshot.',
        });
        return;
      }
      const projected = this.projectFrozenSlideBlockForViewer(block, _region.RegionID, slideId);
      if (!projected.Allowed) {
        this.blockResultsByBlockId.set(id, {
          Success: false,
          AccessDenied: true,
          BlockID: block.BlockID,
          Kind: block.Kind,
          Mode: 'Frozen',
          ErrorMessage: projected.ErrorMessage ?? 'Cannot enforce field-level security on frozen snapshot.',
          Columns: [],
          Rows: [],
          TotalRowCount: 0,
          FrozenMetadata: {
            FrozenAt: block.FrozenSnapshot.FrozenAt,
            FrozenByUserID: verified ? block.FrozenSnapshot.FrozenByUserID : '',
            FrozenByUserName: verified ? block.FrozenSnapshot.FrozenByUserName : '',
            SnapshotVerified: verified,
          },
          FrozenSnapshot: {
            SnapshotVerified: verified,
            FrozenAt: block.FrozenSnapshot.FrozenAt,
            FrozenByUserID: verified ? block.FrozenSnapshot.FrozenByUserID : '',
            FrozenByUserName: verified ? block.FrozenSnapshot.FrozenByUserName : '',
            SnapshotContentHash: block.FrozenSnapshot.SnapshotContentHash,
            SnapshotCacheKey: requestKey,
          },
        });
        this.cdr.markForCheck();
        return;
      }
      this.blockResultsByBlockId.set(id, {
        Success: true,
        BlockID: block.BlockID,
        Kind: block.Kind,
        Mode: 'Frozen',
        Columns: projected.Columns,
        Rows: projected.Rows,
        TotalRowCount: block.FrozenSnapshot.TotalRowCount,
        ...(projected.Snapshot?.ArtifactContentSnapshot ? { ArtifactContent: projected.Snapshot.ArtifactContentSnapshot } : {}),
        ...(projected.Snapshot?.ArtifactTypeSnapshot || block.ArtifactType
          ? { ArtifactType: projected.Snapshot?.ArtifactTypeSnapshot ?? block.ArtifactType }
          : {}),
        FrozenMetadata: {
          FrozenAt: block.FrozenSnapshot.FrozenAt,
          FrozenByUserID: verified ? block.FrozenSnapshot.FrozenByUserID : '',
          FrozenByUserName: verified ? block.FrozenSnapshot.FrozenByUserName : '',
          SnapshotVerified: verified,
        },
        FrozenSnapshot: {
          SnapshotVerified: verified,
          FrozenAt: block.FrozenSnapshot.FrozenAt,
          FrozenByUserID: verified ? block.FrozenSnapshot.FrozenByUserID : '',
          FrozenByUserName: verified ? block.FrozenSnapshot.FrozenByUserName : '',
          SnapshotContentHash: block.FrozenSnapshot.SnapshotContentHash,
          SnapshotCacheKey: requestKey,
        },
      });
      this.cdr.markForCheck();
      return;
    }

    if (this.isGuestSnapshotMode) {
      return;
    }

    const provider = this.getSafeProvider();
    const currentUser = this.getSafeCurrentUser();

    if (!provider || !currentUser) {
      this.blockResultsByBlockId.set(id, {
        Success: false,
        BlockID: block.BlockID,
        Kind: block.Kind,
        Mode: block.Mode,
        ErrorMessage: 'Metadata provider or user context unavailable.',
        Columns: [],
        Rows: [],
        TotalRowCount: 0,
      });
      this.cdr.markForCheck();
      return;
    }

    try {
      const gqlProvider = provider as IMetadataProvider & {
        ExecuteGQL?: (q: string, vars?: Record<string, unknown>) => Promise<{
          ExecuteDocumentLiveBlock?: { Success: boolean; AccessDenied?: boolean; ErrorMessage?: string; ResultJSON?: string } | null;
        }>;
      };
      let execResult: DocumentBlockExecutionResult;
      if (IsProtectedDiagramArtifactBlock(block) && typeof gqlProvider.ExecuteGQL === 'function') {
        const gqlRes = await gqlProvider.ExecuteGQL(
          `query ExecuteDocumentLiveBlock($specJson: String!, $hostArtifactId: String) {
            ExecuteDocumentLiveBlock(specJson: $specJson, hostArtifactId: $hostArtifactId) {
              Success AccessDenied ErrorMessage ResultJSON
            }
          }`,
          { specJson: JSON.stringify(block), hostArtifactId: this.artifactVersion?.ArtifactID ?? '' },
        );
        const payload = gqlRes?.ExecuteDocumentLiveBlock;
        const parsed = payload?.ResultJSON ? SafeJSONParse<DocumentBlockExecutionResult>(payload.ResultJSON) : null;
        execResult = parsed ?? {
          Success: Boolean(payload?.Success),
          AccessDenied: Boolean(payload?.AccessDenied),
          BlockID: block.BlockID,
          Kind: block.Kind,
          Mode: block.Mode,
          ErrorMessage: payload?.ErrorMessage,
          Columns: [],
          Rows: [],
          TotalRowCount: 0,
        };
      } else {
        execResult = await DocumentLiveBlockEngine.Instance.ExecuteBlock(
          block,
          currentUser,
          provider,
          undefined,
          this.artifactVersion?.ArtifactID,
        );
      }
      if (isStale()) return;
      this.blockResultsByBlockId.set(id, execResult);
    } catch (err) {
      if (isStale()) return;
      LogError(err);
      this.blockResultsByBlockId.set(id, {
        Success: false,
        BlockID: block.BlockID,
        Kind: block.Kind,
        Mode: block.Mode,
        ErrorMessage: err instanceof Error ? err.message : 'Failed to execute live block.',
        Columns: [],
        Rows: [],
        TotalRowCount: 0,
      });
    }
    this.cdr.markForCheck();
  }

  public GetBlockExecutionError(block: DocumentBlockSpec, regionId = this.regionFor(block)): DocumentBlockExecutionResult | null {
    if (block.Mode === 'Frozen' && block.FrozenSnapshot) {
      return null;
    }
    const live = this.currentResult(block, regionId);
    if (live && !live.Success) {
      return live;
    }
    return null;
  }

  public GetDisplayRowsForBlock(block: DocumentBlockSpec, regionId = this.regionFor(block)): {
    Columns: DocumentBlockColumn[];
    Rows: DocumentBlockExecutionResult['Rows'];
  } {
    if (!this.CanDisplay) return { Columns: [], Rows: [] };
    if (block.Mode === 'Frozen' && block.FrozenSnapshot) {
      if (!this.IsSnapshotVerified(block, regionId, this.DisplayedSlide.SlideID)) return { Columns: [], Rows: [] };
      const projected = this.projectFrozenSlideBlockForViewer(block, regionId, this.DisplayedSlide.SlideID);
      return {
        Columns: projected.Columns,
        Rows: projected.Rows,
      };
    }
    const live = this.currentResult(block, regionId);
    if (live && live.Success) {
      return {
        Columns: live.Columns,
        Rows: live.Rows,
      };
    }
    return { Columns: [], Rows: [] };
  }

  public FormatCellValue(value: DocumentBlockExecutionResult['Rows'][number][string]): string {
    if (value === null || value === undefined) {
      return '';
    }
    return String(value);
  }

  private pendingFreezeSlideID?: string;

  /** Reject stale responses after a version, permission, source or target change. */
  private blockUpdateGuard(slideID: string, region: SlideRegionSpec, blockID: string): () => boolean {
    const scope = this.SceneScope;
    const fingerprint = (candidate: SlideRegionSpec): string => {
      const matches = GetSlideRegionBlocks(candidate).filter(item => item.BlockID === blockID);
      // A picker can insert a new frozen block. In that case the whole target slot must remain unchanged.
      return Canonicalize(matches.length ? matches : candidate);
    };
    const original = fingerprint(region);
    return () => {
      if (this.isComponentDestroyed || !this.IsEditable || this.SceneScope !== scope) return false;
      const slide = this.pageIndex(this.Deck).get(slideID)?.Slide;
      const current = slide?.Regions.find(item => item.RegionID === region.RegionID);
      return !!current && fingerprint(current) === original;
    };
  }

  public PromptFreezeSlideRegionBlock(region: SlideRegionSpec, block: DocumentBlockSpec): void {
    if (!this.CanEditRegion(region)) {
      this.StatusBannerMessage = 'Cannot freeze block: slide or region is locked.';
      this.cdr.markForCheck();
      return;
    }
    this.pendingFreezeSlideID = this.ActiveSlide.SlideID;
    this.PendingFreezeRegion = region;
    this.PendingFreezeBlock = block;
    this.cdr.markForCheck();
  }

  public CancelFreezeSlideBlock(): void {
    this.pendingFreezeSlideID = undefined;
    this.PendingFreezeRegion = null;
    this.PendingFreezeBlock = null;
    this.cdr.markForCheck();
  }

  public GetBlockPreVerifiedSnapshot(
    block: DocumentBlockSpec | null | undefined,
    regionId?: string,
    slideId?: string,
  ): PreVerifiedFrozenSnapshotEntry | null {
    if (!block || !slideId || !regionId) {
      return null;
    }
    const compound = slideId + ':' + regionId;
    const id = compound + ':' + block.BlockID;
    const map = this.PreVerifiedFrozenSnapshots;
    if (!map) return null;
    const exact = ResolvePreVerifiedFrozenSnapshotState(map, [id]);
    const legacy = ResolvePreVerifiedFrozenSnapshotState(map, [compound]);
    if (exact?.Verified === false || legacy?.Verified === false || map[block.BlockID]?.Verified === false ||
        map[slideId]?.Verified === false || map[regionId]?.Verified === false) {
      return { Verified: false };
    }
    const slide = this.pageIndex(this.Deck).get(slideId)?.Slide;
    const matching = slide?.Regions.filter(region => region.RegionID === regionId).flatMap(GetSlideRegionBlocks) ?? [];
    const candidates = matching.filter(item => item.BlockID === block.BlockID);
    const entry = exact ?? (matching.length === 1 ? legacy : null);
    if (!entry || candidates.length !== 1) return null;
    const hash = (entry as PreVerifiedFrozenSnapshotEntry & { SnapshotContentHash?: string }).SnapshotContentHash;
    if (hash && hash !== block.FrozenSnapshot?.SnapshotContentHash) return { Verified: false };
    // A grant supplied for the original payload cannot survive a source mutation.
    const key = BuildFrozenSnapshotCacheKey(block);
    if (!this.guestGrants.has(id)) this.guestGrants.set(id, BuildFrozenSnapshotCacheKey(candidates[0]));
    return this.guestGrants.get(id) === key ? entry : { Verified: false };
  }

  private readonly guestGrants = new Map<string, string>();

  public IsSnapshotVerified(
    block: DocumentBlockSpec | null | undefined,
    regionId?: string,
    slideId?: string,
  ): boolean {
    const snapshot = block?.FrozenSnapshot;
    if (!this.CanDisplay || !block || block.Mode !== 'Frozen' || !snapshot?.SecurityWarningAcknowledged ||
        !regionId || !slideId || ('SnapshotVerified' in snapshot && snapshot.SnapshotVerified === false)) return false;
    const host = this.artifactVersion?.ArtifactID?.trim() || undefined;
    if (host && snapshot.Binding?.ArtifactID && !UUIDsEqual(host, snapshot.Binding.ArtifactID)) return false;
    const page = this.pageIndex(this.ActiveDeckForDisplay).get(slideId)?.Slide;
    const region = page?.Regions.find(r => r.RegionID === regionId);
    if (!page || !region) return false;
    const occurrence = SlideBlockOccurrenceKey(page, region, block);
    const grant = this.GetBlockPreVerifiedSnapshot(block, regionId, slideId);
    const result = this.currentResult(block, regionId, slideId);
    if (grant?.Verified === false || this.deniedResult(result)) return false;
    const key = BuildFrozenSnapshotCacheKey(block, host);
    if (this.PresentationFrozenDeck) return this.verifiedPresentationProjectedKeys.has(occurrence + ':' + key);
    if (host) return this.collabService.IsFrozenSnapshotVerified(block, result, host);
    return grant?.Verified === true || (!this.isGuestSnapshotMode && this.collabService.IsFrozenSnapshotVerified(block, result));
  }

  private deniedResult(result?: DocumentBlockExecutionResult): boolean {
    return !!result?.AccessDenied || result?.FrozenSnapshot?.SnapshotVerified === false ||
      result?.FrozenMetadata?.SnapshotVerified === false;
  }

  public ConfirmFreezeSlideBlock(): void {
    if (!this.PendingFreezeRegion || !this.PendingFreezeBlock) {
      return;
    }
    const region = this.PendingFreezeRegion;
    const block = this.PendingFreezeBlock;
    const slideID = this.pendingFreezeSlideID;
    this.CancelFreezeSlideBlock();
    if (!slideID || slideID === this.ActiveSlideID) void this.FreezeLiveBlock(region, block);
  }

  public async FreezeLiveBlock(region: SlideRegionSpec, block: DocumentBlockSpec): Promise<void> {
    if (!this.CanEditRegion(region)) {
      this.notifyError('Cannot freeze block: slide or region is locked.');
      return;
    }
    const targetSlideId = this.ActiveSlide.SlideID;
    const current = this.blockUpdateGuard(targetSlideId, region, block.BlockID);
    const provider = this.getSafeProvider();
    if (!provider) {
      this.notifyError('Cannot freeze block: metadata provider unavailable.');
      return;
    }
    // Strip any stale FrozenSnapshot (and restore an unpinned VersionID only when it was pinned
    // by freezing rather than deliberately pinned by the author, §2.7.3) before freezing.
    const isRefreeze = block.Mode === 'Frozen' || Boolean(block.FrozenSnapshot);
    const freezeRequestSpec: DocumentBlockSpec = isRefreeze
      ? DocumentLiveBlockEngine.Instance.UnfreezeBlock(block)
      : { ...block, Mode: 'Live', FrozenSnapshot: undefined };

    try {
      const serverRes = await this.collabService.FreezeLiveBlockOnServer(
        freezeRequestSpec,
        true,
        this.artifactVersion?.ArtifactID,
        provider,
      );
      if (!current()) return;
      if (!serverRes.Success || !serverRes.UpdatedSpec?.FrozenSnapshot || serverRes.UpdatedSpec.BlockID !== block.BlockID) {
        this.notifyError(serverRes.ErrorMessage || 'Failed to freeze live block on server.');
        return;
      }
      this.applySingleSlideRegionPatch(targetSlideId, {
        RegionID: region.RegionID,
        Kind: 'mj-block',
        BlockSpec: serverRes.UpdatedSpec,
      });
      this.refreshDriftSummariesForActiveSlide();
      this.cdr.markForCheck();
    } catch (err) {
      LogError(err);
      this.notifyError(err instanceof Error ? err.message : 'Failed to freeze live block on server.');
    }
  }

  public UnfreezeSlideRegionBlock(region: SlideRegionSpec, block: DocumentBlockSpec): void {
    if (!this.CanEditRegion(region)) {
      this.StatusBannerMessage = 'Cannot switch block to Live: slide or region is locked.';
      this.cdr.markForCheck();
      return;
    }
    const liveBlock = DocumentLiveBlockEngine.Instance.UnfreezeBlock(block);
    this.applySingleSlideRegionPatch(this.ActiveSlide.SlideID, {
      RegionID: region.RegionID,
      Kind: 'mj-block',
      BlockSpec: liveBlock,
    });
    this.refreshDriftSummariesForActiveSlide();
    void this.ExecuteSlideRegionBlock(region, liveBlock);
  }

  /**
   * Applies a named theme preset (`Accept #4`).
   */
  public OnSelectThemePreset(themeId: string): void {
    if (!this.IsEditable) {
      return;
    }
    this.brandKitApplySequence++;
    this.Deck = SlideDeckEngine.Instance.ApplyTheme(this.Deck, themeId);
    this.SelectedBrandKitID = this.Deck.Theme.BrandKitID ?? '';
    this.BrandKitApplyError = '';
    this.session?.UpdateDeckMeta(this.Deck);
    this.syncRawDeckJson();
    this.cdr.markForCheck();
  }

  /**
   * Lazily loads available `MJ: Brand Kits` via `BrandKitEngine.Instance`, falling back safely
   * to cached kits if `Config()` is unavailable in offline or test environments.
   */
  public async LoadAvailableBrandKits(forceRefresh = false): Promise<void> {
    if (this.IsLoadingBrandKits) {
      return;
    }
    this.IsLoadingBrandKits = true;
    this.BrandKitApplyError = '';
    this.cdr.markForCheck();
    try {
      const provider = this.getSafeProvider();
      const user = this.getSafeCurrentUser();
      if ((provider || forceRefresh) && (!BrandKitEngine.Instance.Loaded || forceRefresh)) {
        try {
          await BrandKitEngine.Instance.Config(forceRefresh, user ?? undefined, provider ?? undefined);
        } catch {
          // Offline or mock provider without Brand Kit metadata — fall back to cached BrandKits
        }
      }
      if (this.isComponentDestroyed) {
        return;
      }
      const kits = BrandKitEngine.Instance.BrandKits;
      const currentId = this.Deck.Theme?.BrandKitID ?? this.Deck.Master?.BrandKitID ?? '';
      this.AvailableBrandKits = Array.isArray(kits)
        ? kits.filter((k) => k.Status === 'Active' || (Boolean(currentId) && UUIDsEqual(k.ID, currentId)))
        : [];
      this.hasLoadedBrandKits = true;
      if (currentId && !this.SelectedBrandKitID) {
        this.SelectedBrandKitID = currentId;
      }
    } catch {
      if (!this.isComponentDestroyed) {
        this.AvailableBrandKits = [];
      }
    } finally {
      this.IsLoadingBrandKits = false;
      if (!this.isComponentDestroyed) {
        this.cdr.markForCheck();
      }
    }
  }

  /**
   * Resolves a selected `MJ: Brand Kits` snapshot via `BrandKitEngine.Instance` and applies its
   * palette, typography, corner radius, logo, and master chrome to the deck.
   */
  public async OnApplyBrandKit(brandKitId: string): Promise<void> {
    if (!this.IsEditable) {
      return;
    }
    const trimmedId = (brandKitId ?? '').trim();
    if (!trimmedId) {
      return;
    }
    const requestSeq = ++this.brandKitApplySequence;
    this.BrandKitApplyError = '';
    this.SelectedBrandKitID = trimmedId;
    this.cdr.markForCheck();
    try {
      const provider = this.getSafeProvider();
      const user = this.getSafeCurrentUser();
      if (provider && !BrandKitEngine.Instance.Loaded) {
        try {
          await BrandKitEngine.Instance.Config(false, user ?? undefined, provider);
        } catch {
          // Offline or mock provider without Brand Kit metadata — fall through to ResolveBrandKit
        }
      }
      if (this.isComponentDestroyed || requestSeq !== this.brandKitApplySequence) {
        return;
      }
      const resolved = await BrandKitEngine.Instance.ResolveBrandKit({ brandKitId: trimmedId });
      if (this.isComponentDestroyed || requestSeq !== this.brandKitApplySequence) {
        return;
      }
      if (!resolved) {
        this.BrandKitApplyError = 'Unable to resolve the selected Brand Kit.';
        this.cdr.markForCheck();
        return;
      }
      this.Deck = SlideDeckEngine.Instance.ApplyBrandKitToDeck(this.Deck, resolved);
      this.SelectedBrandKitID = this.Deck.Theme.BrandKitID ?? trimmedId;
      this.session?.UpdateDeckMeta(this.Deck);
      this.syncRawDeckJson();
      this.cdr.markForCheck();
    } catch (err) {
      if (this.isComponentDestroyed || requestSeq !== this.brandKitApplySequence) {
        return;
      }
      this.BrandKitApplyError = err instanceof Error ? err.message : 'Failed to apply Brand Kit.';
      this.cdr.markForCheck();
    }
  }

  /**
   * Derives a contrast-safe theme from Organization Brand Color Seeds (`Accept #4`) and applies it
   * across the entire deck.
   */
  public OnApplyOrganizationBrandSeeds(): void {
    if (!this.IsEditable) {
      return;
    }
    this.brandKitApplySequence++;
    this.Deck = SlideDeckEngine.Instance.ApplyTheme(this.Deck, {
      OrganizationName: this.BrandSeedOrgName,
      PrimaryColor: this.BrandSeedPrimaryColor,
      AccentColor: this.BrandSeedAccentColor,
      BackgroundColor: this.BrandSeedBackgroundColor,
    });
    if (this.BrandSeedOrgName.trim()) {
      this.Deck = {
        ...this.Deck,
        Master: {
          ...this.Deck.Master,
          OrganizationName: this.BrandSeedOrgName.trim(),
        },
      };
    }
    this.SelectedBrandKitID = this.Deck.Theme.BrandKitID ?? '';
    this.BrandKitApplyError = '';
    this.session?.UpdateDeckMeta(this.Deck);
    this.syncRawDeckJson();
    this.cdr.markForCheck();
  }

  /**
   * Converts the Markdown Document in `MarkdownConversionDraft` into a structured `SlideDeckSpec` (`§ 5.2`).
   */
  public ConvertDraftMarkdownToDeck(): void {
    if (this.Composing || !this.IsEditable) {
      return;
    }
    const lockViolation = this.findDeckLockViolation(this.Deck, null);
    if (lockViolation) {
      this.StatusBannerMessage = lockViolation;
      this.cdr.markForCheck();
      return;
    }
    const converted = SlideDeckEngine.Instance.ConvertMarkdownToSlideDeck(
      this.MarkdownConversionDraft,
      undefined,
      this.Deck.Theme,
      this.Deck.DeckID,
    );
    this.Deck = converted;
    this.ActiveSlideID = converted.Slides[0]?.SlideID ?? 'slide-1';
    this.ShowMarkdownToDeckModal = false;
    const serialized = SlideDeckEngine.Instance.SerializeDeckSpec(this.Deck);
    this.session?.SetContent(serialized);
    this.syncRawDeckJson();
    this.primeVisibleSlides();
    this.refreshDriftSummariesForActiveSlide();
    this.cdr.markForCheck();
  }

  private collectExportVerificationContext(deck: SlideDeckSpec) {
    const host = this.artifactVersion?.ArtifactID?.trim() || undefined;
    const verified = new Set<string>();
    const keys = new Set<string>();
    const denied = new Set<string>();
    for (const slide of deck.Slides) for (const region of slide.Regions) {
      for (const block of GetSlideRegionBlocks(region)) {
        const id = SlideBlockOccurrenceKey(slide, region, block);
        const result = this.currentResult(block, region.RegionID, slide.SlideID);
        if (!this.CanDisplay || this.deniedResult(result) ||
            this.GetBlockPreVerifiedSnapshot(block, region.RegionID, slide.SlideID)?.Verified === false) {
          denied.add(id);
        } else if (block.Mode === 'Frozen') {
          if (!this.IsSnapshotVerified(block, region.RegionID, slide.SlideID)) denied.add(id);
          else if (host) keys.add(BuildFrozenSnapshotCacheKey(block, host));
          else verified.add(id);
        }
      }
    }
    return { HostArtifactId: host, VerifiedBlockIds: verified, VerifiedSnapshotKeys: keys, DeniedBlockIds: denied };
  }

  private requireExportAccess(): void {
    if (!this.CanDisplay || this.isComponentDestroyed) throw new Error('Read access is required to export this presentation.');
    this.reconcileSources();
  }

  /**
   * Exports the presentation as an OpenXML `.pptx` file, freezing live MJ blocks (`Accept #2`)
   * and emitting editable `<p:sp>` text shapes, `<a:tbl>` tables, and speaker notes (`Accept #5`).
   */
  public OnExportPptx(): SlideDeckPptxPackage {
    this.requireExportAccess();
    const deckToExport = this.PresentationFrozenDeck ?? this.Deck;
    const verification = this.collectExportVerificationContext(deckToExport);
    const fileName = `${(deckToExport.Title || 'presentation').toLowerCase().replace(/[^a-z0-9]+/g, '-')}.pptx`;
    const exportViewer = this.getSafeCurrentUser();
    const exportProvider = this.getSafeProvider();
    const pkg = this.exportService.DownloadPptxFile(
      deckToExport,
      this.blockResultsByBlockId,
      fileName,
      this.getCurrentUserSummary(),
      {
        DeniedBlockIds: verification.DeniedBlockIds,
        VerifiedBlockIds: verification.VerifiedBlockIds,
        VerifiedSnapshotKeys: verification.VerifiedSnapshotKeys,
        HostArtifactID: verification.HostArtifactId ?? null,
        CollaborationService: this.collabService,
        ContextUser: exportViewer,
        Provider: exportProvider,
      },
    );
    this.LastExportedPptxPackage = pkg;
    this.LastExportedPptxSummary = {
      SlideCount: pkg.SlideCount,
      FrozenBlockCount: pkg.FrozenBlockCount,
      ByteLength: pkg.Bytes.byteLength,
    };
    this.cdr.markForCheck();
    return pkg;
  }

  private needsRemoteAssets(deck: SlideDeckSpec | undefined | null): boolean {
    if (!deck) {
      return false;
    }
    const remote = (url?: string | null) => /^https?:/i.test(SlideDeckEngine.Instance.SanitizeImageUrl(url) ?? '');
    if (remote(deck.Theme?.LogoVariants?.ForLightSurface) || remote(deck.Theme?.LogoVariants?.ForDarkSurface) ||
        deck.Slides.some(slide => slide.Regions.some(region => remote(region.ImageUrl)))) return true;
    if (HasValidPngDataUri(deck.Theme?.LogoDataUri)) {
      return false;
    }
    const sanitizedLogoUrl = SlideDeckEngine.Instance.SanitizeImageUrl(deck.Master?.LogoUrl);
    return Boolean(sanitizedLogoUrl && !sanitizedLogoUrl.toLowerCase().startsWith('data:'));
  }

  /**
   * Exports the presentation as an OpenXML `.pptx` file asynchronously, fetching and embedding
   * approved slide images, the master logo and both surface-specific brand marks.
   * Coalesces concurrent clicks so duplicate downloads are prevented.
   */
  public OnExportPptxAsync(): Promise<SlideDeckPptxPackage> {
    this.requireExportAccess();
    const scope = this.SceneScope;
    if (this.inFlightPptxExport) {
      return this.inFlightPptxExport;
    }
    this.IsExportingPptx = true;
    this.cdr.markForCheck();
    const task = (async (): Promise<SlideDeckPptxPackage> => {
      try {
        const deckToExport = this.PresentationFrozenDeck ?? this.Deck;
        const verification = this.collectExportVerificationContext(deckToExport);
        const fileName = `${(deckToExport.Title || 'presentation').toLowerCase().replace(/[^a-z0-9]+/g, '-')}.pptx`;
        const exportViewer = this.getSafeCurrentUser();
        const exportProvider = this.getSafeProvider();
        const pkg = await this.exportService.DownloadPptxFileAsync(
          deckToExport,
          this.blockResultsByBlockId,
          fileName,
          this.getCurrentUserSummary(),
          {
            OnWarning: message => { this.StatusBannerMessage = message; },
            BeforeDownload: () => this.CanDisplay && !this.isComponentDestroyed && this.SceneScope === scope,
            DeniedBlockIds: verification.DeniedBlockIds,
            VerifiedBlockIds: verification.VerifiedBlockIds,
            VerifiedSnapshotKeys: verification.VerifiedSnapshotKeys,
            HostArtifactID: verification.HostArtifactId ?? null,
            CollaborationService: this.collabService,
            ContextUser: exportViewer,
            Provider: exportProvider,
          },
        );
        if (!this.isComponentDestroyed) {
          this.LastExportedPptxPackage = pkg;
          this.LastExportedPptxSummary = {
            SlideCount: pkg.SlideCount,
            FrozenBlockCount: pkg.FrozenBlockCount,
            ByteLength: pkg.Bytes.byteLength,
          };
          this.cdr.markForCheck();
        }
        return pkg;
      } catch (err) {
        if (!this.isComponentDestroyed) {
          this.StatusBannerMessage =
            err instanceof Error ? `PowerPoint export failed: ${err.message}` : 'PowerPoint export failed.';
          this.cdr.markForCheck();
        }
        throw err;
      } finally {
        this.inFlightPptxExport = null;
        this.IsExportingPptx = false;
        if (!this.isComponentDestroyed) {
          this.cdr.markForCheck();
        }
      }
    })();
    this.inFlightPptxExport = task;
    return task;
  }

  /**
   * Exports the presentation as a self-contained single-file offline HTML5 presentation (`.html`)
   * with zero external dependencies, frozen viewer-scoped data snapshots, Brand Kit styling,
   * and base64-inlined brand logos and slide images. Coalesces concurrent clicks.
   */
  public OnExportOfflineHtml(): Promise<StandaloneHtmlExportPackage> {
    this.requireExportAccess();
    const scope = this.SceneScope;
    if (this.inFlightOfflineHtmlExport) {
      return this.inFlightOfflineHtmlExport;
    }
    this.IsExportingOfflineHtml = true;
    this.cdr.markForCheck();
    const task = (async (): Promise<StandaloneHtmlExportPackage> => {
      try {
        const deckToExport = this.PresentationFrozenDeck ?? this.Deck;
        const verification = this.collectExportVerificationContext(deckToExport);
        const fileName = `${(deckToExport.Title || 'presentation').toLowerCase().replace(/[^a-z0-9]+/g, '-')}.html`;
        const exportViewer = this.getSafeCurrentUser();
        const exportProvider = this.getSafeProvider();
        const pkg = await this.exportService.DownloadStandaloneHtmlAsync(
          deckToExport,
          this.blockResultsByBlockId,
          fileName,
          this.getCurrentUserSummary(),
          {
            IncludeSpeakerNotes: true,
            StrictOffline: true,
            AutoInlineExternalAssets: true,
            BeforeDownload: () => this.CanDisplay && !this.isComponentDestroyed && this.SceneScope === scope,
            DeniedBlockIds: verification.DeniedBlockIds,
            VerifiedBlockIds: verification.VerifiedBlockIds,
            VerifiedSnapshotKeys: verification.VerifiedSnapshotKeys,
            HostArtifactID: verification.HostArtifactId ?? null,
            CollaborationService: this.collabService,
            ContextUser: exportViewer,
            Provider: exportProvider,
          },
        );
        if (!this.isComponentDestroyed) {
          this.LastExportedOfflineHtmlSummary = {
            SlideCount: pkg.SlideCount,
            FrozenBlockCount: pkg.FrozenBlockCount,
            EmbeddedImageCount: pkg.EmbeddedImageCount,
            BrandKitApplied: pkg.BrandKitApplied,
            ByteLength: new TextEncoder().encode(pkg.Html).byteLength,
          };
          this.cdr.markForCheck();
        }
        return pkg;
      } catch (err) {
        if (!this.isComponentDestroyed) {
          this.StatusBannerMessage =
            err instanceof Error ? `Offline HTML export failed: ${err.message}` : 'Offline HTML export failed.';
          this.cdr.markForCheck();
        }
        throw err;
      } finally {
        this.inFlightOfflineHtmlExport = null;
        this.IsExportingOfflineHtml = false;
        if (!this.isComponentDestroyed) {
          this.cdr.markForCheck();
        }
      }
    })();
    this.inFlightOfflineHtmlExport = task;
    return task;
  }

  public OnExportPdf(includeSpeakerNotes = false): string {
    this.requireExportAccess();
    const deckToExport = this.PresentationFrozenDeck ?? this.Deck;
    const verification = this.collectExportVerificationContext(deckToExport);
    return this.exportService.ExportPrintablePdf(
      deckToExport,
      this.blockResultsByBlockId,
      includeSpeakerNotes,
      this.getCurrentUserSummary(),
      {
        OnReadinessOutcome: outcome => {
          if (this.isComponentDestroyed || outcome === 'ready') return;
          const reason = outcome === 'timeout' ? 'Assets took too long to load' : 'An image or font failed to load';
          this.StatusBannerMessage = `PDF export stopped. ${reason}. Check asset access and retry Export PDF.`;
          this.cdr.markForCheck();
        },
        IncludeSpeakerNotes: includeSpeakerNotes,
        HostArtifactID: verification.HostArtifactId,
        DeniedBlockIds: verification.DeniedBlockIds,
        VerifiedBlockIds: verification.VerifiedBlockIds,
        VerifiedSnapshotKeys: verification.VerifiedSnapshotKeys,
        ContextUser: this.getSafeCurrentUser(),
        Provider: this.getSafeProvider(),
      },
    );
  }

  protected override resolveCaptureRootElement(): HTMLElement | null {
    return this.activeStageRef?.nativeElement ?? null;
  }

  public async OnSaveVersionCheckpoint(): Promise<void> {
    if (this.isComponentDestroyed || this.Composing || !this.IsEditable || this.IsSavingVersion) {
      return;
    }
    this.flushPendingEdits();
    if (!this.HasUnsavedChanges) {
      return;
    }
    const generation = this.sessionInitGeneration;
    this.IsSavingVersion = true;
    this.cdr.markForCheck();
    let awaitingWsAck = false;
    try {
      const { Policy, CapturedThumbnailDataUrl } = await CaptureThumbnailForDriverIfAllowed(
        'SlideDeckArtifactViewerPlugin',
        this.resolveCaptureRootElement(),
        null,
        this.Provider,
      );
      if (this.isComponentDestroyed || generation !== this.sessionInitGeneration || !this.IsEditable) {
        return;
      }
      const sentOverWs = this.session?.RequestSaveVersion(CapturedThumbnailDataUrl) ?? false;
      if (sentOverWs) {
        awaitingWsAck = true;
        if (this.pendingVersionSaveTimer) {
          clearTimeout(this.pendingVersionSaveTimer);
        }
        this.pendingVersionSaveTimer = setTimeout(() => {
          this.pendingVersionSaveTimer = null;
          if (!this.isComponentDestroyed && generation === this.sessionInitGeneration && this.IsSavingVersion) {
            this.IsSavingVersion = false;
            this.StatusBannerMessage = 'Save checkpoint timed out waiting for server acknowledgment.';
            this.cdr.markForCheck();
          }
        }, 15000);
        return;
      }
      await this.saveArtifactVersionViaProvider(CapturedThumbnailDataUrl, Policy, generation);
    } catch (err) {
      if (!this.isComponentDestroyed && generation === this.sessionInitGeneration) {
        this.notifyError(err instanceof Error ? err.message : 'Failed to save presentation version.');
      }
    } finally {
      if (!awaitingWsAck && !this.isComponentDestroyed && generation === this.sessionInitGeneration) {
        this.IsSavingVersion = false;
        this.cdr.markForCheck();
      }
    }
  }

  public OnRawDeckJsonTextChange(nextText: string): void {
    this.RawDeckJsonText = nextText;
    this.isRawJsonDirty = true;
    this.RawJsonErrorMessage = '';
    this.cdr.markForCheck();
  }

  public KeepLocalRawJsonEdits(): void {
    this.RawJsonRemoteConflictPending = false;
    this.pendingRemoteDeckJson = null;
    this.cdr.markForCheck();
  }

  public ReloadRemoteDeckIntoRawJson(): void {
    if (this.pendingRemoteDeckJson !== null) {
      this.RawDeckJsonText = this.pendingRemoteDeckJson;
    } else {
      this.RawDeckJsonText = SlideDeckEngine.Instance.SerializeDeckSpec(this.Deck);
    }
    this.isRawJsonDirty = false;
    this.RawJsonRemoteConflictPending = false;
    this.RawJsonErrorMessage = '';
    this.pendingRemoteDeckJson = null;
    this.cdr.markForCheck();
  }

  public ApplyRawJsonSource(): boolean {
    if (this.Composing || !this.IsEditable) {
      return false;
    }
    const validation = ValidateSlideDeckJsonInput(this.RawDeckJsonText);
    if (!validation.Valid) {
      this.RawJsonErrorMessage = validation.Errors[0] === 'Invalid JSON'
        ? 'Invalid JSON syntax. Check the source and try again.'
        : 'Invalid SlideDeck JSON schema: ' + validation.Errors.join('. ');
      this.StatusBannerMessage = this.RawJsonErrorMessage;
      this.cdr.markForCheck();
      return false;
    }
    const candidateDeck = SlideDeckEngine.Instance.ParseDeckSpec(
      this.RawDeckJsonText,
      this.Deck.Title,
      this.Deck.DeckID,
    );
    const lockViolation = this.findDeckLockViolation(this.Deck, candidateDeck);
    if (lockViolation) {
      this.RawJsonErrorMessage = lockViolation;
      this.StatusBannerMessage = lockViolation;
      this.cdr.markForCheck();
      return false;
    }

    this.RawJsonErrorMessage = '';
    this.isRawJsonDirty = false;
    this.RawJsonRemoteConflictPending = false;
    this.pendingRemoteDeckJson = null;
    this.Deck = candidateDeck;
    if (!this.Deck.Slides.some((s) => s.SlideID === this.ActiveSlideID)) {
      this.ActiveSlideID = this.Deck.Slides[0]?.SlideID ?? 'slide-1';
    }
    const serialized = SlideDeckEngine.Instance.SerializeDeckSpec(this.Deck);
    this.RawDeckJsonText = serialized;
    this.session?.SetContent(serialized);
    this.primeVisibleSlides();
    this.refreshDriftSummariesForActiveSlide();
    this.cdr.markForCheck();
    return true;
  }

  /** Validate the complete proposal before changing selection, local state or shared order. */
  private canApplyStructure(proposed: SlideDeckSpec): boolean {
    if (this.Composing || !this.IsEditable) return false;
    const violation = this.findDeckLockViolation(this.Deck, proposed);
    if (!violation) return true;
    this.StatusBannerMessage = violation;
    this.cdr.markForCheck();
    return false;
  }

  private findDeckLockViolation(existingDeck: SlideDeckSpec, nextDeck: SlideDeckSpec | null): string | null {
    const userId = this.getSafeCurrentUser()?.ID ?? null;
    const ownerId = this.resolveArtifactOwnerUserId(userId);
    const nextSlides = new Map(nextDeck?.Slides.map(slide => [slide.SlideID, slide]));
    for (const [index, slide] of existingDeck.Slides.entries()) {
      const nextSlide = nextSlides.get(slide.SlideID);
      const slideCheck = SlideDeckEngine.Instance.CanActorEditSlide(slide, userId, ownerId, this.IsEditable);
      if (!slideCheck.Allowed) {
        if (!nextSlide || nextDeck?.Slides[index] !== nextSlide || JSON.stringify(slide) !== JSON.stringify(nextSlide)) {
          return slideCheck.Reason || `Slide ${slide.SlideNumber} (${slide.Title}) is locked.`;
        }
        continue;
      }
      for (const [regionIndex, region] of slide.Regions.entries()) {
        const regCheck = SlideDeckEngine.Instance.CanActorEditRegion(
          slide,
          region,
          userId,
          ownerId,
          this.IsEditable,
        );
        if (!regCheck.Allowed) {
          const nextRegion = nextSlide?.Regions[regionIndex];
          if (!nextRegion || JSON.stringify(region) !== JSON.stringify(nextRegion)) {
            return regCheck.Reason || `Region "${region.Label}" on Slide ${slide.SlideNumber} is locked.`;
          }
        }
      }
    }
    return null;
  }

  public OpenCommentForSlideRegion(slideId: string, regionId: string, label: string): void {
    this.FocusedRegionID = regionId;
    this.PendingAnchorKey = `${slideId}:${regionId}`;
    this.PendingAnchorLabel = `Slide ${this.ActiveSlide.SlideNumber} · ${label}`;
    this.RightDrawerTab = 'comments';
    this.cdr.markForCheck();
    setTimeout(() => {
      if (typeof this.slideNewCommentComposer?.Focus === 'function') {
        this.slideNewCommentComposer.Focus();
        return;
      }
      if (typeof document !== 'undefined') {
        const input = document.getElementById('slide-new-comment-input') as HTMLTextAreaElement | null;
        input?.focus();
      }
    }, 0);
  }

  /**
   * Toggles between inline WYSIWYG Suggesting View and Clean Preview on the 16:9 canvas stage.
   */
  public ToggleInlineRedlines(): void {
    this.ShowInlineRedlines = !this.ShowInlineRedlines;
    this.cdr.markForCheck();
  }

  /**
   * Returns the pending title suggestion for a slide, if any.
   */
  public GetPendingTitleSuggestion(slideId: string): SlideDeckSuggestion | null {
    if (!slideId) {
      return null;
    }
    return (
      this.SharedSuggestions.find(
        (s) => s.Status === 'Pending' && s.Field === 'slide-title' && s.SlideID === slideId,
      ) ?? null
    );
  }

  /**
   * Returns all pending region-markdown suggestions targeting the given slide region.
   */
  public GetPendingRegionSuggestions(slideId: string, regionId: string): SlideDeckSuggestion[] {
    if (!slideId || !regionId) {
      return [];
    }
    return this.SharedSuggestions.filter(
      (s) =>
        s.Status === 'Pending' &&
        s.Field === 'region-markdown' &&
        s.SlideID === slideId &&
        s.RegionID === regionId,
    );
  }

  /**
   * Returns whether inline redline highlighting should be rendered on the given slide region.
   */
  public HasPendingInlineRedlineOnRegion(slideId: string, regionId: string): boolean {
    return this.ShowInlineRedlines && this.GetPendingRegionSuggestions(slideId, regionId).length > 0;
  }

  /**
   * Computes (and caches per sync cycle) a word-level diff for a slide suggestion.
   */
  public GetSuggestionWordDiff(sug: SlideDeckSuggestion): DocumentWordDiffResult {
    const cacheKey = `${sug.SuggestionID}::${sug.OriginalText}::${sug.SuggestedText}`;
    const cached = this.wordDiffCache.get(cacheKey);
    if (cached) {
      return cached;
    }
    const diff = this.collabService.ComputeWordLevelDiff(
      sug.OriginalText ?? '',
      sug.SuggestedText ?? '',
    );
    this.wordDiffCache.set(cacheKey, diff);
    return diff;
  }

  /**
   * Computes surrounding unchanged context around a slice suggestion inside a region's Markdown content.
   */
  public GetRegionRedlineSegments(
    markdownContent: string,
    sug: SlideDeckSuggestion,
  ): { Before: string; After: string; Diff: DocumentWordDiffResult } {
    const content = markdownContent ?? '';
    const original = sug.OriginalText ?? '';
    const diff = this.GetSuggestionWordDiff(sug);
    if (original && content.includes(original) && original !== content) {
      const idx = content.indexOf(original);
      return {
        Before: content.slice(0, idx),
        After: content.slice(idx + original.length),
        Diff: diff,
      };
    }
    return { Before: '', After: '', Diff: diff };
  }

  /**
   * Opens the lightweight inline suggestion composer on an editable slide region so humans can propose edits.
   */
  public OpenSuggestEditForRegion(slideId: string, regionId: string, currentText: string): void {
    const slide = this.Deck.Slides.find((s) => s.SlideID === slideId);
    const region = slide?.Regions.find((r) => r.RegionID === regionId);
    this.SuggestEditTarget = {
      SlideID: slideId,
      RegionID: regionId,
      Label: region?.Label ?? 'Region',
      OriginalText: currentText ?? '',
    };
    this.SuggestEditDraftText = currentText ?? '';
    this.SuggestEditRationale = '';
    this.FocusedRegionID = regionId;
    this.cdr.markForCheck();
  }

  /**
   * Cancels the active inline region suggestion composer.
   */
  public CancelSuggestEdit(): void {
    this.SuggestEditTarget = null;
    this.SuggestEditDraftText = '';
    this.SuggestEditRationale = '';
    this.cdr.markForCheck();
  }

  /**
   * Persists a human-authored region suggestion so it renders inline on the 16:9 stage and in the margin rail.
   */
  public SubmitSuggestEditForRegion(): void {
    const target = this.SuggestEditTarget;
    const proposed = this.SuggestEditDraftText.trim();
    if (!target || !proposed || !this.CanComment) {
      return;
    }
    const user = this.getCurrentUserSummary();
    const targetSlide = this.Deck.Slides.find((s) => s.SlideID === target.SlideID);
    const newSuggestion: SlideDeckSuggestion = {
      SuggestionID: `sug-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      SlideID: target.SlideID,
      SlideNumber: targetSlide?.SlideNumber,
      RegionID: target.RegionID,
      Field: 'region-markdown',
      AuthorID: user.ID,
      AuthorName: user.Name,
      OriginalText: target.OriginalText,
      SuggestedText: proposed,
      Rationale: this.SuggestEditRationale.trim() || undefined,
      Status: 'Pending',
      CreatedAt: new Date().toISOString(),
    };
    this.persistSlideSuggestion(newSuggestion, targetSlide?.SlideNumber);
    this.SuggestEditTarget = null;
    this.SuggestEditDraftText = '';
    this.SuggestEditRationale = '';
    this.ShowInlineRedlines = true;
    this.StatusBannerMessage = `Proposed edit on Slide ${targetSlide?.SlideNumber ?? ''} · ${target.Label}.`;
    this.cdr.markForCheck();
  }

  /**
   * Returns active in-flight `@Agent` execution metadata for the given conversation thread, if any.
   */
  public GetActiveAgentForThread(
    conversationId: string,
  ): { AgentName: string; StatusMessage: string; SessionID: string } | null {
    return this.activeAgentByConversation.get(conversationId) ?? null;
  }

  /**
   * Formats a compact relative timestamp for anchored comment & suggestion cards.
   */
  public FormatCommentTimestamp(iso: string | null | undefined): string {
    if (!iso) {
      return '';
    }
    const ts = Date.parse(iso);
    if (Number.isNaN(ts)) {
      return '';
    }
    const deltaSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (deltaSec < 60) {
      return 'now';
    }
    const deltaMin = Math.floor(deltaSec / 60);
    if (deltaMin < 60) {
      return `${deltaMin}m`;
    }
    const deltaHr = Math.floor(deltaMin / 60);
    if (deltaHr < 24) {
      return `${deltaHr}h`;
    }
    return `${Math.floor(deltaHr / 24)}d`;
  }

  /**
   * Formats a human-friendly `Slide N · Region` anchor badge label for a suggestion card.
   */
  public FormatSuggestionAnchorLabel(sug: SlideDeckSuggestion): string {
    const slide = this.Deck.Slides.find((s) => s.SlideID === sug.SlideID);
    const slideNum = slide?.SlideNumber ?? sug.SlideNumber;
    const prefix = slideNum !== undefined ? `Slide ${slideNum}` : 'Slide';
    if (sug.Field === 'slide-title') {
      return `${prefix} · Title`;
    }
    if (sug.Field === 'slide-subtitle') {
      return `${prefix} · Subtitle`;
    }
    const region = slide?.Regions.find((r) => r.RegionID === sug.RegionID);
    return `${prefix} · ${region?.Label ?? sug.RegionID ?? 'Region'}`;
  }

  /**
   * Posts an anchored `SlideRegion` comment (`AnchorType = 'SlideRegion'`, `AnchorKey = '<SlideID>:<RegionID>'`),
   * persisting the user's real `Role = 'User'` comment and dispatching ONLY structured `@Agent` mentions
   * (never `@User` mentions) via fire-and-forget `InvokeAgentInCommentThread`.
   */
  public async SubmitSlideRegionComment(event?: CommentComposerSubmitEvent): Promise<void> {
    const wireText = (event?.WireText ?? this.NewCommentDraft).trim();
    if (!wireText || !this.CanComment) {
      return;
    }
    const user = this.getCurrentUserSummary();
    const extracted = ExtractCommentMentionsByType(wireText);
    const agentMentions = event?.AgentMentions ?? extracted.AgentMentions;
    const agentMode: CommentAgentMode = event?.AgentMode ?? 'suggest';
    const nowIso = new Date().toISOString();

    const newThread: DocumentAnchoredThread = {
      ConversationID: `slide-conv-${Date.now()}`,
      AnchorKey: this.PendingAnchorKey,
      AnchorLabel: this.PendingAnchorLabel,
      QuotedText: this.ActiveSlide.Title,
      Status: 'Open',
      AgentMode: agentMode,
      CreatedAt: nowIso,
      Messages: [
        {
          DetailID: `msg-${Date.now()}-1`,
          UserName: user.Name,
          Role: 'User',
          Message: wireText,
          CreatedAt: nowIso,
          Mentions: agentMentions.map((m) => m.Name),
        },
      ],
    };

    if (this.artifactVersion?.ArtifactID) {
      const saved = await this.persistAnchoredSlideThread(newThread);
      if (!saved) {
        return;
      }
    }

    this.AnchoredThreads = [newThread, ...this.AnchoredThreads];
    this.NewCommentDraft = '';
    this.cdr.markForCheck();

    if (agentMentions.length > 0 && this.artifactVersion?.ArtifactID) {
      await this.dispatchAgentMentionsForThread(newThread, agentMentions, wireText, agentMode);
    }
  }

  public async ToggleResolveSlideThread(thread: DocumentAnchoredThread): Promise<void> {
    const previousStatus = thread.Status;
    thread.Status = thread.Status === 'Open' ? 'Resolved' : 'Open';
    this.AnchoredThreads = [...this.threads];
    const ok = await this.persistThreadStatusUpdateIfPossible(thread);
    if (!ok) {
      thread.Status = previousStatus;
      this.AnchoredThreads = [...this.threads];
    }
    this.cdr.markForCheck();
  }

  public get FilteredAnchoredThreads(): DocumentAnchoredThread[] {
    const activeSlideId = this.ActiveSlide?.SlideID ?? this.ActiveSlideID;
    return this.AnchoredThreads.filter((t) => {
      if (this.CommentFilterScope === 'slide') {
        const parsed = this.parseSlideRegionAnchorKey(t.AnchorKey);
        if (parsed.SlideID !== activeSlideId) {
          return false;
        }
      }
      if (this.CommentStatusFilter === 'open') {
        return t.Status === 'Open';
      }
      if (this.CommentStatusFilter === 'resolved') {
        return t.Status === 'Resolved';
      }
      return true;
    });
  }

  public get FilteredSlideSuggestions(): SlideDeckSuggestion[] {
    const activeSlideId = this.ActiveSlide?.SlideID ?? this.ActiveSlideID;
    return this.SharedSuggestions.filter((s) => {
      if (this.CommentFilterScope === 'slide' && s.SlideID !== activeSlideId) {
        return false;
      }
      if (this.CommentStatusFilter === 'open') {
        return s.Status === 'Pending';
      }
      if (this.CommentStatusFilter === 'resolved') {
        return s.Status !== 'Pending';
      }
      return true;
    });
  }

  public GetSlideOpenCommentCount(slideId: string): number { return this.commentCounts.get(slideId) ?? 0; }
  public GetSlidePendingSuggestionCount(slideId: string): number { return this.suggestionCounts.get(slideId) ?? 0; }

  public GetRegionOpenCommentCount(slideId: string, regionId: string): number {
    return this.AnchoredThreads.filter((t) => {
      if (t.Status !== 'Open') return false;
      const parsed = this.parseSlideRegionAnchorKey(t.AnchorKey);
      return parsed.SlideID === slideId && parsed.RegionID === regionId;
    }).length;
  }

  public JumpToSlideAnchorKey(anchorKey: string): void {
    const { SlideID: slideId, RegionID: regionId } = this.parseSlideRegionAnchorKey(anchorKey);
    const targetSlide = this.Deck.Slides.find((s) => s.SlideID === slideId);
    if (!targetSlide) {
      return;
    }
    this.SelectSlide(targetSlide.SlideID);
    if (regionId && regionId !== 'title' && regionId !== 'notes') {
      const matchingRegion = targetSlide.Regions.find((r) => r.RegionID === regionId);
      if (matchingRegion) {
        this.FocusedRegionID = matchingRegion.RegionID;
        this.PendingAnchorKey = `${targetSlide.SlideID}:${matchingRegion.RegionID}`;
        this.PendingAnchorLabel = `Slide ${targetSlide.SlideNumber} · ${matchingRegion.Label}`;
      }
    }
    this.cdr.markForCheck();
  }

  public GetThreadReplyDraft(conversationId: string): string {
    return this.threadReplyDrafts.get(conversationId) ?? '';
  }

  public SetThreadReplyDraft(conversationId: string, value: string): void {
    this.threadReplyDrafts.set(conversationId, value);
  }

  public async SubmitReplyToAnchoredSlideThread(
    thread: DocumentAnchoredThread,
    event?: CommentComposerSubmitEvent,
  ): Promise<void> {
    const wireText = (event?.WireText ?? this.threadReplyDrafts.get(thread.ConversationID) ?? '').trim();
    if (!wireText || !this.CanComment) {
      return;
    }
    const user = this.getCurrentUserSummary();
    const extracted = ExtractCommentMentionsByType(wireText);
    const agentMentions = event?.AgentMentions ?? extracted.AgentMentions;
    const agentMode: CommentAgentMode = event?.AgentMode ?? thread.AgentMode ?? 'suggest';
    const nowIso = new Date().toISOString();
    const replyMsg = {
      DetailID: `msg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      UserName: user.Name,
      Role: 'User' as const,
      Message: wireText,
      CreatedAt: nowIso,
      Mentions: agentMentions.map((m) => m.Name),
    };

    const artifactId = this.artifactVersion?.ArtifactID;
    const provider = this.getSafeProvider();
    const currentUser = this.getSafeCurrentUser();
    if (artifactId && provider && currentUser && IsValidUUID(thread.ConversationID)) {
      try {
        const detail = await provider.GetEntityObject<MJConversationDetailEntity>(
          'MJ: Conversation Details',
          currentUser,
        );
        detail.NewRecord();
        detail.ConversationID = thread.ConversationID;
        detail.UserID = currentUser.ID;
        detail.Message = wireText;
        detail.Role = 'User';
        const saved = await detail.Save();
        if (!saved) {
          const errMsg = detail.LatestResult?.Message || 'Failed to save comment reply.';
          this.notifyError(errMsg);
          return;
        }
        if (detail.ID) {
          replyMsg.DetailID = detail.ID;
        }
      } catch (err) {
        LogError(err);
        this.notifyError(err instanceof Error ? err.message : 'Failed to save comment reply.');
        return;
      }
    }

    thread.Messages = [...thread.Messages, replyMsg];
    this.threadReplyDrafts.delete(thread.ConversationID);
    this.cdr.markForCheck();

    if (agentMentions.length > 0 && artifactId && provider) {
      await this.dispatchAgentMentionsForThread(thread, agentMentions, wireText, agentMode);
    }
  }

  private async dispatchAgentMentionsForThread(
    thread: DocumentAnchoredThread,
    agentMentions: ReadonlyArray<CommentMentionItem>,
    commentBody: string,
    agentMode: CommentAgentMode,
  ): Promise<void> {
    const artifactId = this.artifactVersion?.ArtifactID;
    const provider = this.getSafeProvider();
    if (!artifactId || !provider || !IsValidUUID(thread.ConversationID)) {
      return;
    }
    const primaryAgent = agentMentions[0];
    if (!primaryAgent) {
      return;
    }

    const agentDisplayName = primaryAgent.Name || 'AI Agent';
    this.activeAgentByConversation.set(thread.ConversationID, {
      AgentName: agentDisplayName,
      StatusMessage: `${agentDisplayName} is working…`,
      SessionID: '',
    });
    this.cdr.markForCheck();

    const result = await this.collabService.InvokeAgentInCommentThread(
      {
        ConversationID: thread.ConversationID,
        CommentBody: commentBody,
        AgentID: primaryAgent.ID || undefined,
        AgentHandle: primaryAgent.Name || undefined,
        AgentMode: agentMode,
        LinkedEntityName: 'MJ: Artifacts',
        LinkedRecordID: artifactId,
        AnchorType: 'SlideRegion',
        AnchorKey: thread.AnchorKey,
        QuotedText: thread.QuotedText || undefined,
      },
      provider,
    );

    if (this.isComponentDestroyed) {
      return;
    }

    if (!result.Success) {
      this.activeAgentByConversation.delete(thread.ConversationID);
      if (result.HandledByServer && result.ErrorMessage) {
        this.notifyError(result.ErrorMessage);
      }
      this.cdr.markForCheck();
      return;
    }

    if (!result.SessionID) {
      this.activeAgentByConversation.delete(thread.ConversationID);
      await this.refreshCommentsAndSuggestionsAfterAgent();
      return;
    }

    this.activeAgentByConversation.set(thread.ConversationID, {
      AgentName: result.AgentName || agentDisplayName,
      StatusMessage: `${result.AgentName || agentDisplayName} is working…`,
      SessionID: result.SessionID,
    });
    this.subscribeToCommentAgentRun(thread.ConversationID, result.SessionID, result.AgentName || agentDisplayName);
    this.cdr.markForCheck();
  }

  private subscribeToCommentAgentRun(
    conversationId: string,
    sessionId: string,
    agentName: string,
  ): void {
    this.clearAgentSubscription(conversationId);
    const provider = this.getSafeProvider();
    const teardown = SubscribeCommentAgentCompletion({
      SessionID: sessionId,
      Provider: provider,
      OnProgress: (progress) => {
        if (this.isComponentDestroyed) {
          return;
        }
        this.activeAgentByConversation.set(conversationId, {
          AgentName: progress.AgentName || agentName,
          StatusMessage: progress.Message || `${progress.AgentName || agentName} is working…`,
          SessionID: sessionId,
        });
        this.cdr.markForCheck();
      },
      OnComplete: (completion) => {
        if (this.isComponentDestroyed) {
          return;
        }
        this.agentSubscriptionCleanups.delete(conversationId);
        this.activeAgentByConversation.delete(conversationId);
        if (!completion.Success && completion.ErrorMessage) {
          this.notifyError(completion.ErrorMessage);
        }
        void this.refreshCommentsAndSuggestionsAfterAgent();
        this.cdr.markForCheck();
      },
    });
    this.agentSubscriptionCleanups.set(conversationId, teardown);
  }

  private async refreshCommentsAndSuggestionsAfterAgent(): Promise<void> {
    const artifactId = this.artifactVersion?.ArtifactID;
    const provider = this.getSafeProvider();
    const user = this.getSafeCurrentUser();
    if (artifactId && provider && user) {
      await this.hydrateAnchoredSlideThreadsFromServer(artifactId, user, provider);
    }
    this.syncSharedSuggestionsFromSession();
    this.cdr.markForCheck();
  }

  private clearAgentSubscription(conversationId: string): void {
    const teardown = this.agentSubscriptionCleanups.get(conversationId);
    if (teardown) {
      this.agentSubscriptionCleanups.delete(conversationId);
      teardown();
    }
  }

  private clearAllAgentSubscriptions(): void {
    for (const teardown of this.agentSubscriptionCleanups.values()) {
      teardown();
    }
    this.agentSubscriptionCleanups.clear();
    this.activeAgentByConversation.clear();
  }

  private relaxFiltersForDeepLinkedThread(
    targetThread: DocumentAnchoredThread | undefined,
    targetSlideId: string | undefined,
  ): void {
    if (!targetThread) {
      this.CommentFilterScope = 'deck';
      this.CommentStatusFilter = 'all';
      return;
    }
    if (targetThread.Status === 'Resolved' && this.CommentStatusFilter === 'open') {
      this.CommentStatusFilter = 'all';
    } else if (targetThread.Status === 'Open' && this.CommentStatusFilter === 'resolved') {
      this.CommentStatusFilter = 'all';
    }
    const threadSlideId = this.parseSlideRegionAnchorKey(targetThread.AnchorKey).SlideID;
    const activeSlideId = targetSlideId ?? this.ActiveSlide?.SlideID ?? this.ActiveSlideID;
    if (this.CommentFilterScope === 'slide' && threadSlideId && !UUIDsEqual(threadSlideId, activeSlideId)) {
      this.CommentFilterScope = 'deck';
    }
  }

  private relaxFiltersForDeepLinkedSuggestion(
    targetSuggestion: SlideDeckSuggestion | undefined,
    targetSlideId: string | undefined,
  ): void {
    if (!targetSuggestion) {
      this.CommentFilterScope = 'deck';
      this.CommentStatusFilter = 'all';
      return;
    }
    if (targetSuggestion.Status !== 'Pending' && this.CommentStatusFilter === 'open') {
      this.CommentStatusFilter = 'all';
    } else if (targetSuggestion.Status === 'Pending' && this.CommentStatusFilter === 'resolved') {
      this.CommentStatusFilter = 'all';
    }
    const activeSlideId = targetSlideId ?? this.ActiveSlide?.SlideID ?? this.ActiveSlideID;
    if (
      this.CommentFilterScope === 'slide' &&
      targetSuggestion.SlideID &&
      !UUIDsEqual(targetSuggestion.SlideID, activeSlideId)
    ) {
      this.CommentFilterScope = 'deck';
    }
  }

  private focusAndPulseThreadCard(conversationId: string): void {
    this.FocusedThreadConversationID = conversationId;
    if (this.focusedThreadPulseTimer) {
      clearTimeout(this.focusedThreadPulseTimer);
    }
    this.focusedThreadPulseTimer = setTimeout(() => {
      this.focusedThreadPulseTimer = null;
      this.FocusedThreadConversationID = null;
      this.cdr.markForCheck();
    }, SlideDeckArtifactViewerComponent.THREAD_PULSE_DURATION_MS);
    this.scrollElementIntoViewSoon(`[data-conversation-id="${conversationId}"]`);
  }

  private scrollElementIntoViewSoon(selector: string): void {
    setTimeout(() => {
      if (this.isComponentDestroyed) {
        return;
      }
      const el = this.hostElRef?.nativeElement?.querySelector<HTMLElement>(selector);
      if (el && typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    }, 0);
  }

  public AcceptSlideSuggestion(suggestion: SlideDeckSuggestion): void {
    if (this.Composing || !this.IsEditable) {
      return;
    }
    const targetSlide =
      this.Deck.Slides.find((s) => s.SlideID === suggestion.SlideID) ??
      (suggestion.SlideNumber !== undefined
        ? this.Deck.Slides.find((s) => s.SlideNumber === suggestion.SlideNumber)
        : undefined);
    if (!targetSlide) {
      return;
    }
    const userId = this.getSafeCurrentUser()?.ID ?? null;
    const ownerId = this.resolveArtifactOwnerUserId(userId);
    const slideCheck = SlideDeckEngine.Instance.CanActorEditSlide(
      targetSlide,
      userId,
      ownerId,
      this.IsEditable,
    );
    if (!slideCheck.Allowed) {
      this.StatusBannerMessage = slideCheck.Reason || 'Slide is locked.';
      this.cdr.markForCheck();
      return;
    }

    if (suggestion.Field === 'slide-title') {
      this.applySingleSlideMetadataPatch(targetSlide.SlideID, { Title: suggestion.SuggestedText });
    } else if (suggestion.Field === 'slide-subtitle') {
      this.applySingleSlideMetadataPatch(targetSlide.SlideID, { Subtitle: suggestion.SuggestedText });
    } else {
      const targetRegionId = suggestion.RegionID || targetSlide.Regions[0]?.RegionID || 'main';
      const targetRegion = targetSlide.Regions.find((r) => r.RegionID === targetRegionId);
      if (targetRegion) {
        const regCheck = SlideDeckEngine.Instance.CanActorEditRegion(
          targetSlide,
          targetRegion,
          userId,
          ownerId,
          this.IsEditable,
        );
        if (!regCheck.Allowed) {
          this.StatusBannerMessage = regCheck.Reason || 'Slide region is locked.';
          this.cdr.markForCheck();
          return;
        }
      }
      const nextRegionMarkdown =
        suggestion.OriginalText &&
        targetRegion &&
        targetRegion.MarkdownContent.includes(suggestion.OriginalText)
          ? targetRegion.MarkdownContent.replace(
              suggestion.OriginalText,
              () => suggestion.SuggestedText,
            )
          : suggestion.SuggestedText;
      this.applySingleSlideRegionPatch(targetSlide.SlideID, {
        RegionID: targetRegionId,
        MarkdownContent: nextRegionMarkdown,
      });
    }

    const updated: SlideDeckSuggestion = {
      ...suggestion,
      SlideID: targetSlide.SlideID,
      Status: 'Accepted',
    };
    this.persistSlideSuggestion(updated, targetSlide.SlideNumber);
    this.StatusBannerMessage = `Accepted suggested edit on Slide ${targetSlide.SlideNumber}.`;
    this.cdr.markForCheck();
  }

  public RejectSlideSuggestion(suggestion: SlideDeckSuggestion): void {
    if (!this.IsEditable) {
      return;
    }
    const targetSlide =
      this.Deck.Slides.find((s) => s.SlideID === suggestion.SlideID) ??
      (suggestion.SlideNumber !== undefined
        ? this.Deck.Slides.find((s) => s.SlideNumber === suggestion.SlideNumber)
        : undefined);
    const updated: SlideDeckSuggestion = {
      ...suggestion,
      SlideID: targetSlide?.SlideID ?? suggestion.SlideID,
      Status: 'Rejected',
    };
    this.persistSlideSuggestion(updated, targetSlide?.SlideNumber);
    this.StatusBannerMessage = 'Rejected suggested edit.';
    this.cdr.markForCheck();
  }

  private persistSlideSuggestion(suggestion: SlideDeckSuggestion, slideNumber?: number): void {
    const userId = this.getSafeCurrentUser()?.ID;
    const canonical = BuildCanonicalSlideSuggestionRecord(
      suggestion,
      slideNumber,
      this.artifactVersion?.ArtifactID,
      suggestion.Status === 'Pending'
        ? undefined
        : { ReviewedByUserID: userId, ReviewedAt: new Date().toISOString() },
    );
    UpsertArtifactSuggestionInVersionConfiguration(this.artifactVersion, canonical);
    this.SharedSuggestions = this.SharedSuggestions.some(
      (s) => s.SuggestionID === suggestion.SuggestionID,
    )
      ? this.SharedSuggestions.map((s) =>
          s.SuggestionID === suggestion.SuggestionID ? suggestion : s,
        )
      : [...this.SharedSuggestions, suggestion];
    this.session?.SetSharedSuggestionRaw(suggestion.SuggestionID, JSON.stringify(canonical));
  }

  private syncSharedSuggestionsFromSession(): void {
    const rawMap = this.session ? this.session.GetSharedSuggestionsRaw() : new Map<string, string>();
    const configSuggestions = ParseSuggestionsFromConfiguration(
      ReadArtifactVersionConfigurationSafe(this.artifactVersion),
      'slides',
    );
    const shouldSeedSession = Boolean(this.session) && rawMap.size === 0 && configSuggestions.length > 0;
    const byId = new Map<string, SlideDeckSuggestion>();
    for (const [id, rawJson] of rawMap.entries()) {
      const sug = NormalizeSlideSuggestion(rawJson, id);
      if (sug) {
        if (!sug.SlideID && sug.SlideNumber !== undefined) {
          const matchedSlide = this.Deck.Slides.find((s) => s.SlideNumber === sug.SlideNumber);
          if (matchedSlide) {
            sug.SlideID = matchedSlide.SlideID;
          }
        }
        byId.set(sug.SuggestionID, sug);
      }
    }
    for (const cfgItem of configSuggestions) {
      if (byId.has(cfgItem.SuggestionID)) {
        continue;
      }
      const sug = NormalizeSlideSuggestion(cfgItem, cfgItem.SuggestionID);
      if (sug) {
        if (!sug.SlideID && sug.SlideNumber !== undefined) {
          const matchedSlide = this.Deck.Slides.find((s) => s.SlideNumber === sug.SlideNumber);
          if (matchedSlide) {
            sug.SlideID = matchedSlide.SlideID;
          }
        }
        byId.set(sug.SuggestionID, sug);
        if (shouldSeedSession && this.session) {
          this.session.SetSharedSuggestionRaw(cfgItem.SuggestionID, JSON.stringify(cfgItem));
        }
      }
    }
    const parsedList = Array.from(byId.values()).sort((a, b) =>
      (a.CreatedAt || '').localeCompare(b.CreatedAt || ''),
    );
    this.wordDiffCache.clear();
    this.SharedSuggestions = parsedList;
  }

  private parseSlideRegionAnchorKey(anchorKey: string): { SlideID: string; RegionID: string } {
    const raw = (anchorKey || '').trim();
    if (!raw) {
      return { SlideID: '', RegionID: '' };
    }
    const doubleIdx = raw.indexOf('::');
    if (doubleIdx >= 0) {
      return {
        SlideID: raw.slice(0, doubleIdx),
        RegionID: raw.slice(doubleIdx + 2),
      };
    }
    const colonIdx = raw.indexOf(':');
    if (colonIdx >= 0) {
      return {
        SlideID: raw.slice(0, colonIdx),
        RegionID: raw.slice(colonIdx + 1),
      };
    }
    const hashIdx = raw.indexOf('#');
    if (hashIdx >= 0) {
      return {
        SlideID: raw.slice(0, hashIdx),
        RegionID: raw.slice(hashIdx + 1),
      };
    }
    return { SlideID: raw, RegionID: '' };
  }

  public get ActiveSlideHasAnyDrift(): boolean {
    return this.ActiveSlideDriftSummaries.some((d) => d.HasDrift);
  }

  private frozenSlideBlocks(slide: SlideSpec) {
    return slide.Regions.flatMap(region => GetSlideRegionBlocks(region)
      .filter(block => block.Mode === 'Frozen' && !this.IsInlineOleArtifactBlock(block))
      .map(block => ({ region, block })));
  }

  private refreshDriftSummariesForActiveSlide(): void {
    const slide = this.DisplayedSlide ?? this.ActiveSlide;
    if (!slide || !this.CanDisplay) {
      this.ActiveSlideDriftSummaries = [];
      return;
    }
    const summaries: SlideRegionDriftSummary[] = [];
    for (const { region, block } of this.frozenSlideBlocks(slide)) {
      if (!block.FrozenSnapshot) {
        continue;
      }
      const verified = this.IsSnapshotVerified(block, region.RegionID, slide.SlideID);
      const isProtectedDiagram = IsProtectedDiagramArtifactBlock(block);
      const frozenRows = !isProtectedDiagram && verified ? this.projectFrozenSlideBlockForViewer(block).Rows : [];
      const live = this.driftLiveResultsByBlockId.get(SlideBlockOccurrenceKey(slide, region, block)) ?? null;
      let frozenCount = frozenRows.length;
      let liveRowCount: number | null = null;
      let added = 0;
      let removed = 0;
      let changed = 0;
      let hasDrift = false;
      let errorMessage: string | undefined;

      if (isProtectedDiagram) {
        const leaf =
          NormalizeProtectedDiagramLeafType(block.FrozenSnapshot.ArtifactTypeSnapshot ?? block.ArtifactType) ??
          'Diagram';
        const frozenSceneCheck = verified
          ? ValidateProjectedFrozenDiagramScene(block.FrozenSnapshot.ArtifactContentSnapshot, {
              SourceType: leaf,
              SourceArtifactID: block.ArtifactID || undefined,
              SourceVersionID: block.VersionID ?? undefined,
              PageID: block.PageID ?? undefined,
            })
          : { Valid: false as const, Scene: undefined };
        frozenCount = frozenSceneCheck.Valid && frozenSceneCheck.Scene ? frozenSceneCheck.Scene.Nodes.length : 0;

        if (live) {
          if (!live.Success || live.AccessDenied) {
            errorMessage = live.ErrorMessage || 'Failed to query live projected scene.';
          } else if (!frozenSceneCheck.Valid || !frozenSceneCheck.Scene) {
            errorMessage = 'Frozen diagram snapshot must be verified before comparing with live.';
          } else {
            const liveSceneCheck = ValidateProjectedFrozenDiagramScene(live.ArtifactContent, {
              SourceType: leaf,
              SourceArtifactID: block.ArtifactID || undefined,
              PageID: block.PageID ?? undefined,
            });
            if (!liveSceneCheck.Valid || !liveSceneCheck.Scene) {
              errorMessage = liveSceneCheck.ErrorMessage || 'Live projected scene failed validation.';
            } else {
              const cmp = CompareDiagramFrozenScenes(frozenSceneCheck.Scene, liveSceneCheck.Scene);
              if (!cmp.Valid) {
                errorMessage = cmp.ErrorMessage || 'Failed to compare frozen and live diagram scenes.';
              } else {
                liveRowCount = liveSceneCheck.Scene.Nodes.length;
                added = cmp.AddedNodes + cmp.AddedEdges + cmp.AddedGroups;
                removed = cmp.RemovedNodes + cmp.RemovedEdges + cmp.RemovedGroups;
                const structuralModified = cmp.ModifiedNodes + cmp.ModifiedEdges + cmp.ModifiedGroups + Math.abs(cmp.CardMaskDelta);
                changed =
                  structuralModified +
                  (cmp.VersionChanged && added === 0 && removed === 0 && structuralModified === 0 ? 1 : 0);
                hasDrift = added > 0 || removed > 0 || changed > 0 || cmp.SourceTypeChanged || cmp.PageChanged;
              }
            }
          }
        }
      } else if (live) {
        if (!live.Success) {
          errorMessage = live.ErrorMessage || 'Failed to query live source.';
        } else {
          const liveRows = live.Rows ?? [];
          liveRowCount = liveRows.length;
          const maxLen = Math.max(frozenRows.length, liveRows.length);
          for (let i = 0; i < maxLen; i++) {
            const fRow = frozenRows[i];
            const lRow = liveRows[i];
            if (!fRow && lRow) {
              added++;
            } else if (fRow && !lRow) {
              removed++;
            } else if (fRow && lRow && JSON.stringify(fRow) !== JSON.stringify(lRow)) {
              changed++;
            }
          }
          hasDrift = added > 0 || removed > 0 || changed > 0;
        }
      }

      const preVerified = this.GetBlockPreVerifiedSnapshot(block, region.RegionID, this.ActiveSlide.SlideID);
      const signatureVerified = verified;
      summaries.push({
        RegionID: region.RegionID,
        BlockID: block.BlockID,
        BlockTitle: block.Title || region.Label,
        FrozenAt: block.FrozenSnapshot.FrozenAt || preVerified?.FrozenAt || '',
        FrozenByUserName: signatureVerified
          ? block.FrozenSnapshot.FrozenByUserName ||
            preVerified?.FrozenByUserName ||
            block.FrozenSnapshot.FrozenByUserID ||
            ''
          : '',
        SignatureVerified: signatureVerified,
        FrozenRowCount: frozenCount,
        LiveRowCount: liveRowCount,
        HasDrift: hasDrift,
        ChangedRowCount: changed,
        AddedRowCount: added,
        RemovedRowCount: removed,
        ErrorMessage: errorMessage,
      });
    }
    this.ActiveSlideDriftSummaries = summaries;
  }

  public async CompareActiveSlideDriftWithLive(): Promise<void> {
    if (!this.CanDisplay || this.isGuestSnapshotMode) return;
    const scope = this.SceneScope;
    if (this.ShowDriftComparePopover && !this.IsCheckingSlideDrift) {
      const allEvaluated = this.ActiveSlideDriftSummaries.every(
        (d) => d.LiveRowCount !== null || Boolean(d.ErrorMessage),
      );
      if (allEvaluated) {
        this.ShowDriftComparePopover = false;
        this.cdr.markForCheck();
        return;
      }
    }

    const slide = this.DisplayedSlide ?? this.ActiveSlide;
    if (!slide) {
      return;
    }
    const provider = this.getSafeProvider();
    const user = this.getSafeCurrentUser();
    this.IsCheckingSlideDrift = true;
    this.ShowDriftComparePopover = true;
    this.cdr.markForCheck();

    try {
      for (const { region, block } of this.frozenSlideBlocks(slide)) {
        if (!block.FrozenSnapshot) {
          continue;
        }
        if (!provider || !user) {
          this.driftLiveResultsByBlockId.set(SlideBlockOccurrenceKey(slide, region, block), {
            Success: false,
            BlockID: block.BlockID,
            Kind: block.Kind,
            Mode: 'Live',
            ErrorMessage: 'Metadata provider or user context unavailable to compare live rows.',
            Columns: [],
            Rows: [],
            TotalRowCount: 0,
          });
          continue;
        }
        let liveRes: DocumentBlockExecutionResult;
        const hostArtifactId = this.artifactVersion?.ArtifactID ?? '';
        const liveSpec: DocumentBlockSpec = IsProtectedDiagramArtifactBlock(block)
          ? DocumentLiveBlockEngine.Instance.UnfreezeBlock(block)
          : (() => {
              const { FrozenSnapshot: _droppedSnap, ...withoutSnap } = block;
              return { ...withoutSnap, Mode: 'Live' };
            })();
        const gqlProvider = provider as IMetadataProvider & {
          ExecuteGQL?: (q: string, vars?: Record<string, unknown>) => Promise<{
            ExecuteDocumentLiveBlock?: { Success: boolean; AccessDenied?: boolean; ErrorMessage?: string; ResultJSON?: string } | null;
          }>;
        };
        if (IsProtectedDiagramArtifactBlock(block) && typeof gqlProvider.ExecuteGQL === 'function') {
          const gqlRes = await gqlProvider.ExecuteGQL(
            `query ExecuteDocumentLiveBlock($specJson: String!, $hostArtifactId: String) {
              ExecuteDocumentLiveBlock(specJson: $specJson, hostArtifactId: $hostArtifactId) {
                Success AccessDenied ErrorMessage ResultJSON
              }
            }`,
            { specJson: JSON.stringify(liveSpec), hostArtifactId },
          );
          const payload = gqlRes?.ExecuteDocumentLiveBlock;
          const parsed = payload?.ResultJSON ? SafeJSONParse<DocumentBlockExecutionResult>(payload.ResultJSON) : null;
          liveRes = parsed ?? {
            BlockID: liveSpec.BlockID,
            Kind: liveSpec.Kind,
            Mode: 'Live',
            Success: Boolean(payload?.Success),
            AccessDenied: Boolean(payload?.AccessDenied),
            ErrorMessage: payload?.ErrorMessage,
            Columns: [],
            Rows: [],
            TotalRowCount: 0,
          };
        } else {
          liveRes = await DocumentLiveBlockEngine.Instance.ExecuteBlock(
            liveSpec,
            user,
            provider,
            undefined,
            hostArtifactId,
          );
        }
        if (this.isComponentDestroyed || scope !== this.SceneScope || slide !== this.DisplayedSlide) return;
        this.driftLiveResultsByBlockId.set(SlideBlockOccurrenceKey(slide, region, block), liveRes);
      }
    } catch (err) {
      LogError(err);
    } finally {
      this.IsCheckingSlideDrift = false;
      this.refreshDriftSummariesForActiveSlide();
      this.cdr.markForCheck();
    }
  }

  public async RefreezeAllDriftBlocksOnActiveSlide(): Promise<void> {
    if (!this.IsEditable || !this.ActiveSlide) {
      return;
    }
    const slideID = this.ActiveSlideID;
    const scope = this.SceneScope;
    for (const { region, block } of this.frozenSlideBlocks(this.ActiveSlide)) {
      if (this.ActiveSlideID !== slideID || this.SceneScope !== scope || this.isComponentDestroyed) return;
      if (this.CanEditRegion(region)) {
        await this.FreezeLiveBlock(region, block);
      }
    }
    this.driftLiveResultsByBlockId.clear();
    this.refreshDriftSummariesForActiveSlide();
    this.cdr.markForCheck();
  }

  public SwitchAllFrozenBlocksOnActiveSlideToLive(): void {
    if (!this.IsEditable || !this.ActiveSlide) {
      return;
    }
    for (const { region, block } of this.frozenSlideBlocks(this.ActiveSlide)) {
      if (this.CanEditRegion(region)) this.UnfreezeSlideRegionBlock(region, block);
    }
    this.ShowDriftComparePopover = false;
    this.refreshDriftSummariesForActiveSlide();
    this.cdr.markForCheck();
  }

  public GetSanitizedRegionImageUrl(region: SlideRegionSpec): string | null {
    return SlideDeckEngine.Instance.SanitizeImageUrl(region.ImageUrl) ?? null;
  }

  public IsChartDisplayBlock(block: DocumentBlockSpec): boolean {
    return Boolean(block.DisplayMode === 'chart' || block.ChartType || block.SheetChartID);
  }

  public RenderRegionHtml(markdown: string): string {
    return RenderSlideMarkdownHtml(markdown);
  }

  public GetInitials(name: string): string {
    return (name || 'U')
      .split(/\s+/)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase() ?? '')
      .join('');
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
    const artifactId = this.session?.ArtifactID || this.artifactVersion?.ArtifactID;
    if (!artifactId) {
      return;
    }
    void this.collabService.Retry(artifactId);
  }

  private handleCollaborationMergeConflict(event: CollaborationMergeConflictEvent): void {
    this.StatusBannerMessage = MERGE_CONFLICT_WARNING_MESSAGE;
    this.collabService.NotifyMergeConflictToastOnce(event, this.notificationService);
    this.cdr.markForCheck();
  }

  private convertEditableRegionDomToMarkdown(el: HTMLElement, region: SlideRegionSpec): string {
    const original = region.MarkdownContent ?? '';
    const options = { NumericColumns: region.Visual?.NumericColumns, TrackTableCells: true };
    const renderedOriginal = RenderSlideMarkdownHtml(original, options);
    if (el.innerHTML === renderedOriginal) return original;
    if (!el.childNodes || el.childNodes.length === 0) {
      const rawText = (el.innerText ?? el.textContent ?? '').replace(/\r\n/g, '\n').trim();
      return rawText
        .split('\n')
        .map((line) => line.replace(/^•\s+/, '- ').trimEnd())
        .join('\n');
    }
    // A change to one paragraph must not normalize adjacent source tables, fences or quotations.
    const tables: EditableTableSource[] = [];
    if (el.querySelector('table')) {
      const baseline = el.ownerDocument.createElement('template');
      baseline.innerHTML = renderedOriginal;
      const rendered = Array.from(baseline.content.children).filter((item): item is HTMLTableElement => item.tagName === 'TABLE');
      const sources = GetSlideMarkdownTableSources(original);
      sources.forEach((source, index) => {
        if (rendered[index]) tables.push({ ...source, Rendered: rendered[index] });
      });
      const patched = this.patchEditedTables(el, original, baseline.content, tables);
      if (patched !== undefined) return patched;
    }
    const offsets = [0, ...GetSlideMarkdownBreaks(original), original.length];
    const unchanged = new Map<string, string>();
    for (let i = 1; i < offsets.length; i++) {
      const source = original.slice(offsets[i - 1], offsets[i]).trimEnd();
      const rendered = RenderSlideMarkdownHtml(source, options);
      unchanged.set(rendered, source);
    }
    const lines: string[] = [];
    this.collectEditableBlockLines(el, lines, unchanged, tables);
    const edited = lines
      .map((line) => line.replace(/^•\s+/, '- ').trimEnd())
      .filter((line, idx, arr) => line.length > 0 || (idx > 0 && idx < arr.length - 1))
      .join('\n')
      .trim();
    return RestoreSlideMarkdownDefinitions(original, edited);
  }

  /** Splice table-only edits into their original source, retaining adjacent reference definitions and whitespace. */
  private patchEditedTables(
    editor: HTMLElement, original: string, baseline: DocumentFragment, tables: EditableTableSource[],
  ): string | undefined {
    if (editor.childNodes.length !== baseline.childNodes.length || !tables.length) return;
    let cursor = 0;
    let result = '';
    let index = 0;
    for (const [position, child] of Array.from(editor.childNodes).entries()) {
      const previous = baseline.childNodes[position];
      if (!(child instanceof HTMLTableElement)) {
        if (!child.isEqualNode(previous)) return;
        continue;
      }
      const table = tables[index++];
      if (!table || table.Rendered !== previous) return;
      result += original.slice(cursor, table.Start);
      const newline = table.Source.includes('\r\n') ? '\r\n' : '\n';
      result += child.isEqualNode(previous) ? table.Source : this.serializeEditableTable(child, table).join(newline);
      cursor = table.Start + table.Source.length;
    }
    return result + original.slice(cursor);
  }

  private serializeEditableCell(cell: HTMLTableCellElement, source?: EditableTableSource): string {
    const row = Number(cell.dataset.mdRow);
    const col = Number(cell.dataset.mdCol);
    const original = source?.Cells[row]?.[col];
    const previous = source?.Rendered.rows[row]?.cells[col];
    // Compare the full inline DOM so a label-preserving URL or formatting edit counts too.
    if (original !== undefined && previous?.innerHTML === cell.innerHTML) return original;
    return this.serializeEditableInlineChildren(cell).trim().replace(/\r?\n/g, ' ').replaceAll('|', '\\|');
  }

  private serializeEditableTable(table: HTMLTableElement, source?: EditableTableSource): string[] {
    const separator = source?.Separator;
    const rows = Array.from(table.rows, row => Array.from(row.cells, cell => this.serializeEditableCell(cell, source)));
    if (!rows.length) return [];
    const width = Math.max(...rows.map(row => row.length));
    const format = (row: string[]) => '| ' + Array.from({ length: width }, (_, i) => row[i] ?? '').join(' | ') + ' |';
    // The scene projects numeric alignment separately. Keep authored source alignment on cell edits.
    const columns = separator?.trim().replace(/^\||\|$/g, '').split('|');
    const divider = separator && columns?.length === width ? separator : format(Array<string>(width).fill('---'));
    return [format(rows[0]), divider, ...rows.slice(1).map(format)];
  }

  private collectEditableBlockLines(
    container: Node, outLines: string[], unchanged?: ReadonlyMap<string, string>, tables: EditableTableSource[] = [],
  ): void {
    const blockTags = new Set(['H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'PRE', 'P', 'DIV', 'BLOCKQUOTE', 'UL', 'OL', 'LI', 'TABLE', 'HR']);
    let inline = '';
    const flush = (): void => {
      if (inline.trim()) outLines.push(...inline.replace(/\r\n/g, '\n').split('\n'));
      inline = '';
    };
    let table = 0;
    for (const child of Array.from(container.childNodes)) {
      if (!(child instanceof HTMLElement) || !blockTags.has(child.tagName)) {
        inline += this.serializeEditableInlineNode(child);
        continue;
      }
      flush();
      if (unchanged && outLines.length) outLines.push('');
      const source = unchanged?.get(child.outerHTML);
      if (child instanceof HTMLTableElement) {
        const original = tables[table++];
        outLines.push(...(source ? [source] : this.serializeEditableTable(child, original)));
      } else if (source) {
        outLines.push(source);
      } else {
        this.serializeEditableBlock(child, outLines);
      }
    }
    flush();
  }

  private serializeEditableBlock(el: HTMLElement, lines: string[]): void {
    const tag = el.tagName;
    if (tag === 'HR') {
      lines.push('---');
    } else if (/^H[1-6]$/.test(tag)) {
      const text = this.serializeEditableInlineChildren(el).trim();
      if (text) lines.push('#'.repeat(Number(tag[1])) + ' ' + text);
    } else if (tag === 'BLOCKQUOTE') {
      const quoted: string[] = [];
      this.collectEditableBlockLines(el, quoted);
      lines.push(...quoted.map(line => '> ' + line));
    } else if (tag === 'PRE') {
      const code = this.serializeEditableInlineChildren(el.querySelector('code') ?? el);
      const fence = this.codeDelimiter(code, 3);
      lines.push(fence, code, fence);
    } else if (tag === 'UL' || tag === 'OL') {
      const start = Number(el.getAttribute('start') ?? 1);
      Array.from(el.children).filter(item => item.tagName === 'LI').forEach((li, index) => {
        const prefix = tag === 'OL' ? (start + index) + '. ' : '- ';
        const nested: string[] = [];
        this.collectEditableBlockLines(li, nested);
        nested.forEach((line, i) => lines.push((i ? ' '.repeat(prefix.length) : prefix) + line));
      });
    } else if (tag === 'LI') {
      lines.push('- ' + this.serializeEditableInlineChildren(el).trim());
    } else {
      this.collectEditableBlockLines(el, lines);
    }
  }

  private codeDelimiter(code: string, minimum: number): string {
    const runs = code.match(/`+/g) ?? [];
    return '`'.repeat(Math.max(minimum, ...runs.map(run => run.length + 1)));
  }

  private serializeEditableInlineChildren(parent: Node): string {
    let out = '';
    for (const child of Array.from(parent.childNodes)) {
      out += this.serializeEditableInlineNode(child);
    }
    return out;
  }

  private serializeEditableInlineNode(node: Node): string {
    if (node.nodeType === 3) {
      const text = node.textContent ?? '';
      if (!node.parentElement?.closest('td, th')) return text;
      return text.replace(/([\\`*_~<>[\]])/g, '\\$1').replace(/\b(https?|ftp):/gi, '$1\\:');
    }
    if (node.nodeType !== 1) {
      return '';
    }
    const el = node as HTMLElement;
    const tag = el.tagName.toUpperCase();
    if (tag === 'BR') {
      return '\n';
    }
    if (tag === 'STRONG' || tag === 'B') {
      const inner = this.serializeEditableInlineChildren(el);
      return inner ? `**${inner}**` : '';
    }
    if (tag === 'EM' || tag === 'I') {
      const inner = this.serializeEditableInlineChildren(el);
      return inner ? `*${inner}*` : '';
    }
    if (tag === 'A') {
      const href = el.getAttribute('href') ?? '';
      const inner = this.serializeEditableInlineChildren(el);
      if (!/^(?:https?:|mailto:|tel:)/i.test(href) || /[\s<>]/.test(href)) return inner;
      // CommonMark angle destinations support balanced and literal unmatched parentheses.
      const destination = /[()]/.test(href) ? '<' + href + '>' : href;
      return '[' + inner + '](' + destination + ')';
    }
    if (tag === 'DEL' || tag === 'S') return '~~' + this.serializeEditableInlineChildren(el) + '~~';
    if (tag === 'CODE') {
      const inner = el.textContent ?? '';
      const fence = this.codeDelimiter(inner, 1);
      const padded = /^`|`$/.test(inner) ? ' ' + inner + ' ' : inner;
      return inner ? fence + padded + fence : '';
    }
    return this.serializeEditableInlineChildren(el);
  }

  private resolveArtifactOwnerUserId(currentUserId: string | null): string | null {
    if (this.artifactOwnerUserId) {
      return this.artifactOwnerUserId;
    }
    if (this.ResolvedPermissions?.Source === 'Owner' && currentUserId) {
      return currentUserId;
    }
    return null;
  }

  private buildLockContext(): {
    ActorUserID: string | null;
    OwnerUserID: string | null;
    IsEditor: boolean;
  } {
    const actorId = this.getSafeCurrentUser()?.ID ?? null;
    return {
      ActorUserID: actorId,
      OwnerUserID: this.resolveArtifactOwnerUserId(actorId),
      IsEditor: this.IsEditable,
    };
  }

  /**
   * Updates ONLY the targeted slide's metadata in `this.Deck` and broadcasts the single-slide
   * update via `session.UpdateSlideInDeck` (`Accept #1`).
   */
  public get CanEditSlideElements(): boolean {
    if (!this.IsEditable || this.WorkspaceMode !== 'edit' || !this.ActiveSlide) {
      return false;
    }
    const userId = this.getSafeCurrentUser()?.ID ?? null;
    const ownerId = this.resolveArtifactOwnerUserId(userId);
    return SlideDeckEngine.Instance.CanActorEditSlide(
      this.ActiveSlide,
      userId,
      ownerId,
      this.IsEditable,
    ).Allowed;
  }

  public CanEditRegion(region: SlideRegionSpec): boolean {
    if (!this.IsEditable || this.WorkspaceMode !== 'edit' || !this.ActiveSlide) {
      return false;
    }
    const userId = this.getSafeCurrentUser()?.ID ?? null;
    const ownerId = this.resolveArtifactOwnerUserId(userId);
    return SlideDeckEngine.Instance.CanActorEditRegion(
      this.ActiveSlide,
      region,
      userId,
      ownerId,
      this.IsEditable,
    ).Allowed;
  }

  public get CanToggleCurrentSlideLock(): boolean {
    if (!this.IsEditable || !this.ActiveSlide) {
      return false;
    }
    const userId = this.getSafeCurrentUser()?.ID ?? null;
    if (!userId) {
      return false;
    }
    const ownerId = this.resolveArtifactOwnerUserId(userId);
    if (!this.ActiveSlide.Locked) {
      return true;
    }
    return SlideDeckEngine.Instance.CanActorEditSlide(
      this.ActiveSlide,
      userId,
      ownerId,
      false,
    ).Allowed;
  }

  public CanToggleRegionLock(region: SlideRegionSpec): boolean {
    if (!this.IsEditable || !this.ActiveSlide) {
      return false;
    }
    const userId = this.getSafeCurrentUser()?.ID ?? null;
    if (!userId) {
      return false;
    }
    const ownerId = this.resolveArtifactOwnerUserId(userId);
    if (!region.Locked && !this.ActiveSlide.Locked) {
      return true;
    }
    return SlideDeckEngine.Instance.CanActorEditRegion(
      this.ActiveSlide,
      region,
      userId,
      ownerId,
      false,
    ).Allowed;
  }

  public ToggleCurrentSlideLock(): void {
    const userId = this.getSafeCurrentUser()?.ID;
    if (!this.IsEditable || !userId || !this.ActiveSlide) {
      return;
    }
    const nextLocked = !this.ActiveSlide.Locked;
    const ownerId = this.resolveArtifactOwnerUserId(userId);
    if (!nextLocked) {
      const canUnlock = SlideDeckEngine.Instance.CanActorEditSlide(
        this.ActiveSlide,
        userId,
        ownerId,
        false,
      );
      if (!canUnlock.Allowed) {
        this.StatusBannerMessage = canUnlock.Reason || 'Only the locker or owner can unlock this slide.';
        this.cdr.markForCheck();
        return;
      }
    }
    try {
      const res = SlideDeckEngine.Instance.SetSlideLock(
        this.Deck,
        this.ActiveSlide.SlideID,
        nextLocked,
        userId,
        false,
        ownerId,
      );
      if (!res.UpdatedSlide) {
        this.StatusBannerMessage = 'Only the locker or owner can unlock this slide.';
        this.cdr.markForCheck();
        return;
      }
      this.Deck = res.Deck;
      this.session?.UpdateSlideInDeck(res.UpdatedSlide, this.Deck);
      this.syncRawDeckJson();
      this.StatusBannerMessage = nextLocked
        ? `Locked Slide ${res.UpdatedSlide.SlideNumber} (${res.UpdatedSlide.Title}).`
        : `Unlocked Slide ${res.UpdatedSlide.SlideNumber}.`;
      this.cdr.markForCheck();
    } catch (err) {
      this.StatusBannerMessage = err instanceof Error ? err.message : 'Unable to toggle slide lock.';
      this.cdr.markForCheck();
    }
  }

  public ToggleCurrentSlideLockScope(): void {
    const userId = this.getSafeCurrentUser()?.ID;
    if (!this.IsEditable || !userId || !this.ActiveSlide || !this.ActiveSlide.Locked) {
      return;
    }
    const ownerId = this.resolveArtifactOwnerUserId(userId);
    const nextAllowEditors = !this.ActiveSlide.AllowEditors;
    try {
      const res = SlideDeckEngine.Instance.SetSlideLock(
        this.Deck,
        this.ActiveSlide.SlideID,
        true,
        userId,
        nextAllowEditors,
        ownerId,
      );
      if (!res.UpdatedSlide) {
        return;
      }
      this.Deck = res.Deck;
      this.session?.UpdateSlideInDeck(res.UpdatedSlide, this.Deck);
      this.syncRawDeckJson();
      this.StatusBannerMessage = nextAllowEditors
        ? `Slide ${res.UpdatedSlide.SlideNumber} lock updated: editors may now edit.`
        : `Slide ${res.UpdatedSlide.SlideNumber} lock updated: locker and owner only.`;
      this.cdr.markForCheck();
    } catch (err) {
      this.StatusBannerMessage = err instanceof Error ? err.message : 'Only the locker or owner can change lock scope.';
      this.cdr.markForCheck();
    }
  }

  public ToggleRegionLock(region: SlideRegionSpec): void {
    const userId = this.getSafeCurrentUser()?.ID;
    if (!this.IsEditable || !userId || !this.ActiveSlide) {
      return;
    }
    const nextLocked = !region.Locked;
    const ownerId = this.resolveArtifactOwnerUserId(userId);
    if (region.Locked || this.ActiveSlide.Locked) {
      const canUnlock = SlideDeckEngine.Instance.CanActorEditRegion(
        this.ActiveSlide,
        region,
        userId,
        ownerId,
        false,
      );
      if (!canUnlock.Allowed) {
        this.StatusBannerMessage = canUnlock.Reason || 'Only the locker or owner can unlock this region.';
        this.cdr.markForCheck();
        return;
      }
    }
    try {
      const res = SlideDeckEngine.Instance.SetRegionLock(
        this.Deck,
        this.ActiveSlide.SlideID,
        region.RegionID,
        nextLocked,
        userId,
        false,
        ownerId,
      );
      if (!res.UpdatedRegion) {
        this.StatusBannerMessage = 'Only the locker or owner can unlock this region.';
        this.cdr.markForCheck();
        return;
      }
      this.Deck = res.Deck;
      const updatedSlide = this.Deck.Slides.find((s) => s.SlideID === this.ActiveSlide.SlideID);
      if (updatedSlide) {
        this.session?.UpdateSlideInDeck(updatedSlide, this.Deck);
      }
      this.syncRawDeckJson();
      this.StatusBannerMessage = nextLocked
        ? `Locked slide region "${region.Label}".`
        : `Unlocked slide region "${region.Label}".`;
      this.cdr.markForCheck();
    } catch (err) {
      this.StatusBannerMessage = err instanceof Error ? err.message : 'Unable to toggle region lock.';
      this.cdr.markForCheck();
    }
  }

  public ToggleRegionLockScope(region: SlideRegionSpec): void {
    const userId = this.getSafeCurrentUser()?.ID;
    if (!this.IsEditable || !userId || !this.ActiveSlide || !region.Locked) {
      return;
    }
    const ownerId = this.resolveArtifactOwnerUserId(userId);
    const nextAllowEditors = !region.AllowEditors;
    try {
      const res = SlideDeckEngine.Instance.SetRegionLock(
        this.Deck,
        this.ActiveSlide.SlideID,
        region.RegionID,
        true,
        userId,
        nextAllowEditors,
        ownerId,
      );
      if (!res.UpdatedRegion) {
        return;
      }
      this.Deck = res.Deck;
      const updatedSlide = this.Deck.Slides.find((s) => s.SlideID === this.ActiveSlide.SlideID);
      if (updatedSlide) {
        this.session?.UpdateSlideInDeck(updatedSlide, this.Deck);
      }
      this.syncRawDeckJson();
      this.StatusBannerMessage = nextAllowEditors
        ? `Region "${region.Label}" lock updated: editors may now edit.`
        : `Region "${region.Label}" lock updated: locker and owner only.`;
      this.cdr.markForCheck();
    } catch (err) {
      this.StatusBannerMessage = err instanceof Error ? err.message : 'Only the locker or owner can change region lock scope.';
      this.cdr.markForCheck();
    }
  }

  public OpenAskAiForPresentation(): void {
    if (!ARTIFACT_AI_ASSISTANT_ENABLED) {
      return;
    }
    const slide = this.ActiveSlide;
    const targetRegion =
      slide?.Regions.find((r) => r.RegionID === this.FocusedRegionID) ?? slide?.Regions[0];
    RequestArtifactAiAssistant({
      ArtifactID: this.artifactVersion?.ArtifactID ?? null,
      ArtifactTitle: this.Deck.Title || 'Presentation',
      ArtifactKind: 'slides',
      ContextLabel: slide
        ? `Slide ${slide.SlideNumber}: ${slide.Title}${targetRegion ? ' · ' + targetRegion.Label : ''}`
        : 'Presentation',
      SelectedContent: targetRegion?.MarkdownContent || slide?.Title || '',
      SuggestingModeDefault: true,
      TargetSlideID: slide?.SlideID,
      ApplySuggestion: (proposedText: string, _asSuggestion: boolean) => {
        if (!proposedText.trim() || !slide) {
          return;
        }
        if (targetRegion) {
          this.applySingleSlideRegionPatch(slide.SlideID, {
            RegionID: targetRegion.RegionID,
            MarkdownContent: proposedText.trim(),
          });
          this.StatusBannerMessage = `Applied AI Assistant draft to Slide ${slide.SlideNumber} (${targetRegion.Label}).`;
        } else {
          this.applySingleSlideMetadataPatch(slide.SlideID, { Title: proposedText.trim() });
        }
        this.cdr.markForCheck();
      },
    });
  }

  private applySingleSlideMetadataPatch(
    slideId: string,
    patch: Parameters<typeof SlideDeckEngine.Instance.UpdateSlideMetadata>[2],
  ): void {
    const targetSlide = this.Deck.Slides.find((s) => s.SlideID === slideId);
    const userId = this.getSafeCurrentUser()?.ID ?? null;
    const ownerId = this.resolveArtifactOwnerUserId(userId);
    if (targetSlide) {
      const check = SlideDeckEngine.Instance.CanActorEditSlide(
        targetSlide,
        userId,
        ownerId,
        this.IsEditable,
      );
      if (!check.Allowed) {
        this.StatusBannerMessage = check.Reason || 'This slide is locked.';
        this.cdr.markForCheck();
        return;
      }
    }
    const { Deck: updatedDeck, UpdatedSlide } = SlideDeckEngine.Instance.UpdateSlideMetadata(
      this.Deck,
      slideId,
      patch,
      {
        ActorUserID: userId,
        OwnerUserID: ownerId,
        IsEditor: this.IsEditable,
      },
    );
    if (!UpdatedSlide) {
      return;
    }
    this.Deck = updatedDeck;
    this.session?.UpdateSlideInDeck(UpdatedSlide, this.Deck);
    this.syncRawDeckJson();
    this.cdr.markForCheck();
  }

  /**
   * Updates ONLY the targeted region on `slideId` and broadcasts the single-slide update via
   * `session.UpdateSlideInDeck` (`Accept #1`).
   */
  private applySingleSlideRegionPatch(
    slideId: string,
    regionPatch: Partial<SlideRegionSpec> & { RegionID: string },
    options?: { ReplaceContent?: boolean },
  ): void {
    const targetSlide = this.Deck.Slides.find((s) => s.SlideID === slideId);
    const targetRegion = targetSlide?.Regions.find((r) => r.RegionID === regionPatch.RegionID);
    const userId = this.getSafeCurrentUser()?.ID ?? null;
    const ownerId = this.resolveArtifactOwnerUserId(userId);
    if (targetSlide && targetRegion) {
      const check = SlideDeckEngine.Instance.CanActorEditRegion(
        targetSlide,
        targetRegion,
        userId,
        ownerId,
        this.IsEditable,
      );
      if (!check.Allowed) {
        this.StatusBannerMessage = check.Reason || 'This slide region is locked.';
        this.cdr.markForCheck();
        return;
      }
    }
    const { Deck: updatedDeck, UpdatedRegion } = SlideDeckEngine.Instance.UpsertSlideRegion(
      this.Deck,
      slideId,
      regionPatch,
      this.buildLockContext(),
      options,
    );
    if (!UpdatedRegion) {
      return;
    }
    this.Deck = updatedDeck;
    const updatedSlide = this.Deck.Slides.find((s) => s.SlideID === slideId);
    if (updatedSlide) {
      this.session?.UpdateSlideInDeck(updatedSlide, this.Deck);
    }
    this.syncRawDeckJson();
    this.cdr.markForCheck();
  }

  private destroyCollaborationSession(): void {
    this.stopPresenterTimer();
    if (this.pendingVersionSaveTimer) {
      clearTimeout(this.pendingVersionSaveTimer);
      this.pendingVersionSaveTimer = null;
    }
    this.IsSavingVersion = false;
    this.HasPendingResetConflict = false;
    for (const s of this.subs) {
      s.unsubscribe();
    }
    this.subs.length = 0;
    if (this.permissionUnsub) {
      this.permissionUnsub();
      this.permissionUnsub = null;
    }
    if (this.session) {
      this.session.Destroy();
      this.session = null;
    }
  }

  private initializePresentationFromArtifactVersion(): void {
    this.destroyCollaborationSession();
    this.dirtyRegionIds.clear();
    this.deferredCollaborationContent = undefined;
    this.Composing = false;
    if (this.IsPresentationActive) this.ExitPresentationMode();
    this.pendingEditors.clear();
    this.compositionTarget = undefined;
    this.editingSlideId = null;
    this.authorizedPrincipal = undefined;
    this.AccessRevoked = false;
    this.PermissionVerifyError = false;
    this.guestGrants.clear();
    this.clearExecutions();
    this.chartCache = new WeakMap();
    this.slideRevisions.clear();
    this.fitBySlide.clear();
    this.presentationRequest++;
    this.latestWorkbookVersions.clear();
    this.embeddedArtifactVersions.clear();
    this.inFlightEmbeddedVersionKeys.clear();
    this.failedEmbeddedVersionMessages.clear();
    this.AnchoredThreads = [];
    this.SharedSuggestions = [];
    this.ResolvedPermissions = null;
    this.artifactOwnerUserId = null;
    this.ConnectionStatus = 'local';
    this.isRawJsonDirty = false;
    this.RawJsonErrorMessage = '';
    this.RawJsonRemoteConflictPending = false;
    this.pendingRemoteDeckJson = null;

    const rawContent = this.extractArtifactVersionContent();
    const fallbackTitle = this.artifactVersion?.Name || 'Executive Strategy Presentation';
    const artifactId = this.artifactVersion?.ArtifactID || 'slide-deck-default';
    this.CurrentVersionNumber = this.artifactVersion?.VersionNumber || 1;

    this.brandKitApplySequence++;
    this.Deck = SlideDeckEngine.Instance.ParseDeckSpec(rawContent, fallbackTitle, artifactId);
    this.SelectedBrandKitID = this.Deck.Theme?.BrandKitID ?? this.Deck.Master?.BrandKitID ?? '';
    this.BrandKitApplyError = '';
    this.ActiveSlideID = this.Deck.Slides[0]?.SlideID ?? 'slide-1';
    this.FocusedRegionID = this.Deck.Slides[0]?.Regions[0]?.RegionID ?? 'main';
    this.PendingAnchorKey = `${this.ActiveSlideID}:${this.FocusedRegionID}`;
    this.PendingAnchorLabel = `Slide 1 · ${this.Deck.Slides[0]?.Regions[0]?.Label ?? 'Primary Content'}`;

    const serialized = SlideDeckEngine.Instance.SerializeDeckSpec(this.Deck);
    this.RawDeckJsonText = serialized;
    this.BaselineDeckJsonText = serialized;
    this.lastSavedComparableDeckJson = this.getComparableDeckJson(this.Deck);

    const gen = ++this.sessionInitGeneration;
    this.restoreWorkspacePreferences();
    this.setupCollaborationSession(artifactId, serialized);
    this.syncSharedSuggestionsFromSession();
    this.refreshDriftSummariesForActiveSlide();
    if (this.SyncViewMode !== undefined) {
      this.onViewerViewModeChanged(this.SyncViewMode);
    }
    if (this.NavigationAnchor) {
      this.onNavigationAnchorChanged(this.NavigationAnchor);
    }
    if (!this.isGuestSnapshotMode) {
      void this.resolveViewerPermissionsAndThreads(gen);
      if (!this.artifactVersion?.ArtifactID) void this.refreshLatestWorkbookVersionsForDeck(this.Deck, gen);
    }
    this.primeVisibleSlides();
  }

  private receiveSessionContent(nextContent: string): void {
    if (this.Composing) {
      this.deferredCollaborationContent = nextContent;
      return;
    }
    if (!nextContent || !nextContent.trim()) {
      return;
    }
    const parsed = SlideDeckEngine.Instance.ParseDeckSpec(
      nextContent,
      this.Deck.Title,
      this.Deck.DeckID,
    );
    this.Deck = parsed;
    if (!this.Deck.Slides.some((s) => s.SlideID === this.ActiveSlideID)) {
      this.ActiveSlideID = this.Deck.Slides[0]?.SlideID ?? 'slide-1';
    }
    const serializedRemote = SlideDeckEngine.Instance.SerializeDeckSpec(this.Deck);
    if (this.WorkspaceMode === 'source' && this.isRawJsonDirty) {
      this.RawJsonRemoteConflictPending = true;
      this.pendingRemoteDeckJson = serializedRemote;
    } else {
      this.RawDeckJsonText = serializedRemote;
    }
    this.primeVisibleSlides();
    this.refreshDriftSummariesForActiveSlide();
    this.cdr.markForCheck();
  }

  private setupCollaborationSession(artifactId: string, initialSerializedDeck: string): void {
    this.liveSyncUnavailable = false;
    if (this.session) {
      for (const s of this.subs) {
        s.unsubscribe();
      }
      this.subs.length = 0;
      this.session.Destroy();
      this.session = null;
    }

    // A room is keyed by artifact, so even a read-only session would replace a saved revision.
    if (this.IsHistoricalVersion) {
      this.Collaborators = [];
      this.ConnectionStatus = this.AccessRevoked ? 'revoked' : 'readonly';
      return;
    }

    const provider = this.getSafeProvider();
    const user = this.getCurrentUserSummary();
    const hasRemoteBackend =
      !this.isGuestSnapshotMode &&
      this.collabService.HasCollaborationBackend(provider, this.CollaborationWsUrl);

    this.session = this.collabService.CreateSession(
      artifactId,
      initialSerializedDeck,
      { id: user.ID, name: user.Name, email: user.Email },
      this.hasPermissionToEdit,
      hasRemoteBackend,
    );
    this.liveSyncUnavailable = Boolean(this.session.LiveSyncUnavailable);

    this.subs.push(
      this.session.OnLiveSyncUnavailable$.subscribe((unavailable) => {
        if (this.isComponentDestroyed) {
          return;
        }
        const changed = this.liveSyncUnavailable !== unavailable;
        this.liveSyncUnavailable = unavailable;
        if (changed) {
          this.cdr.detectChanges();
        } else {
          this.cdr.markForCheck();
        }
      }),
      this.session.ContentChanged$.subscribe(nextContent => this.receiveSessionContent(nextContent)),
      this.session.StatusChanged$.subscribe((status) => {
        this.ConnectionStatus = status;
        if (
          status === 'revoked' ||
          status === 'readonly' ||
          status === 'error' ||
          status === 'disconnected'
        ) {
          if (this.pendingVersionSaveTimer) {
            clearTimeout(this.pendingVersionSaveTimer);
            this.pendingVersionSaveTimer = null;
          }
          if (this.IsSavingVersion) {
            this.IsSavingVersion = false;
          }
        }
        if (status === 'revoked') {
          this.AccessRevoked = true;
          this.clearDisplayState();
        }
        if (!this.isComponentDestroyed) {
          this.cdr.detectChanges();
        }
      }),
      this.session.CollaboratorsChanged$.subscribe((peers) => {
        this.Collaborators = peers;
        if (!this.isComponentDestroyed) {
          this.cdr.detectChanges();
        }
      }),
      this.session.VersionSaved$.subscribe(({ versionNumber }) => {
        if (this.pendingVersionSaveTimer) {
          clearTimeout(this.pendingVersionSaveTimer);
          this.pendingVersionSaveTimer = null;
        }
        this.IsSavingVersion = false;
        const isNewSavedVersion = versionNumber > this.LastSavedVersionNumber;
        this.lastSavedComparableDeckJson = this.getComparableDeckJson(this.Deck);
        this.LastSavedVersionNumber = versionNumber;
        this.CurrentVersionNumber = versionNumber;
        if (isNewSavedVersion) {
          this.ContentCommitted.emit(SlideDeckEngine.Instance.SerializeDeckSpec(this.Deck));
        }
        this.cdr.markForCheck();
      }),
      this.session.RoomResetConflict$.subscribe((conflict) => {
        if (this.isComponentDestroyed) {
          return;
        }
        this.HasPendingResetConflict = conflict !== null;
        this.cdr.markForCheck();
      }),
      this.session.SuggestionsChanged$.subscribe(() => {
        if (this.isComponentDestroyed) {
          return;
        }
        this.syncSharedSuggestionsFromSession();
        this.cdr.markForCheck();
      }),
    );

    this.subs.push(
      this.session.MergeConflict$.subscribe((conflictEvt: CollaborationMergeConflictEvent) => {
        if (this.isComponentDestroyed) {
          return;
        }
        this.handleCollaborationMergeConflict(conflictEvt);
      }),
      this.session.CanUndo$.subscribe(() => {
        if (!this.isComponentDestroyed) {
          this.cdr.markForCheck();
        }
      }),
      this.session.CanRedo$.subscribe(() => {
        if (!this.isComponentDestroyed) {
          this.cdr.markForCheck();
        }
      }),
    );

    if (hasRemoteBackend) {
      void this.session.Connect(this.CollaborationWsUrl, provider);
    }
  }

  public ApplyPendingResetConflictDraft(): void {
    if (this.Composing) return;
    if (!this.session) {
      this.HasPendingResetConflict = false;
      return;
    }
    this.session.ApplyResetConflictDraft();
    this.HasPendingResetConflict = false;
    const latest = this.session.GetContent();
    if (latest) {
      this.Deck = SlideDeckEngine.Instance.ParseDeckSpec(latest, this.Deck.Title, this.Deck.DeckID);
      this.syncRawDeckJson();
      this.refreshDriftSummariesForActiveSlide();
    }
    this.StatusBannerMessage = 'Restored local unsaved edits after collaboration room reset.';
    this.cdr.markForCheck();
  }

  public DismissPendingResetConflictDraft(): void {
    this.session?.DismissResetConflictDraft();
    this.HasPendingResetConflict = false;
    this.cdr.markForCheck();
  }

  public IsInlineOleArtifactBlock(block: DocumentBlockSpec): boolean {
    if (block.Kind !== 'Artifact') {
      return false;
    }
    if (block.SheetChartID || block.SheetRange) {
      return false;
    }
    if (block.Mode === 'Frozen' || IsProtectedDiagramArtifactBlock(block)) {
      return false;
    }
    return true;
  }

  public GetEmbeddedArtifactTypeName(block: DocumentBlockSpec | null | undefined): string {
    if (!block) {
      return 'Whiteboard';
    }
    const direct = block.ArtifactType?.trim();
    if (direct) {
      return direct;
    }
    const artifactId = block.ArtifactID?.trim();
    if (artifactId) {
      const cached = this.embeddedArtifactTypes.Get(artifactId);
      if (cached) {
        return cached;
      }
    }
    return 'Whiteboard';
  }

  public IsMediaEmbeddedArtifact(block: DocumentBlockSpec | null | undefined): boolean {
    if (!block || block.Kind !== 'Artifact') {
      return false;
    }
    const typeName = this.GetEmbeddedArtifactTypeName(block);
    const lower = typeName.trim().toLowerCase();
    return IsMediaArtifactTypeName(typeName) || lower === 'image' || lower === 'video' || lower === 'audio';
  }

  public GetSlideArtifactBlockIcon(block: DocumentBlockSpec | null | undefined): string {
    if (!block || block.Kind !== 'Artifact') {
      return 'fa-database';
    }
    const lower = this.GetEmbeddedArtifactTypeName(block).trim().toLowerCase();
    if (lower === 'image production') return 'fa-wand-magic-sparkles';
    if (lower === 'video production') return 'fa-clapperboard';
    if (lower === 'audio production') return 'fa-microphone-lines';
    if (lower === 'media') return 'fa-photo-film';
    if (lower === 'image') return 'fa-image';
    if (lower === 'video') return 'fa-video';
    if (lower === 'audio') return 'fa-volume-high';
    if (lower === 'whiteboard') return 'fa-chalkboard';
    return 'fa-cube';
  }

  private readonly blockTasks = new Map<string, Promise<void>>();
  private readonly cancelPending = new Map<string, AbortController>();
  private requestGeneration = 0;
  private readonly loadedBlockSpecs = new Map<string, { revision: string; generation: number; slideId: string }>();

  private sourceRevision(block: DocumentBlockSpec): string {
    return this.SceneScope + ':' + Canonicalize(block);
  }

  private regionFor(block: DocumentBlockSpec): string {
    const matches = this.DisplayedSlide?.Regions.filter(r => GetSlideRegionBlocks(r).some(item => item.BlockID === block.BlockID));
    return matches?.length === 1 ? matches[0].RegionID : '';
  }

  private currentResult(block: DocumentBlockSpec, regionId: string, slideId = this.DisplayedSlide.SlideID) {
    if (!this.CanDisplay || !regionId) return;
    const id = slideId + ':' + regionId + ':' + block.BlockID;
    const entry = this.loadedBlockSpecs.get(id);
    if (entry && entry.revision !== this.sourceRevision(block)) return;
    return this.blockResultsByBlockId.get(id);
  }

  private clearExecutions(): void {
    this.cancelPending.forEach(controller => controller.abort());
    this.cancelPending.clear();
    this.blockTasks.clear();
    this.loadedBlockSpecs.clear();
    this.blockResultsByBlockId.clear();
    this.driftLiveResultsByBlockId.clear();
  }

  /** Reconcile offscreen executions at the deck mutation boundary, never on resize or pointer movement. */
  private reconcileSources(): void {
    if (!this.loadedBlockSpecs.size) return;
    const current = new Set<string>();
    for (const slide of this.Deck.Slides) for (const region of slide.Regions) {
      for (const block of GetSlideRegionBlocks(region)) {
        const id = SlideBlockOccurrenceKey(slide, region, block);
        if (this.loadedBlockSpecs.get(id)?.revision === this.sourceRevision(block)) current.add(id);
      }
    }
    for (const [id, entry] of this.loadedBlockSpecs) {
      if (current.has(id)) continue;
      this.cancelPending.get(id)?.abort();
      this.cancelPending.delete(id);
      this.loadedBlockSpecs.delete(id);
      this.blockTasks.delete(id);
      this.blockResultsByBlockId.delete(id);
      this.invalidateSlide(entry.slideId);
    }
  }

  private presentationRequest = 0;

  private primeVisibleSlides(): void {
    if (this.IsPresentationActive || !this.ActiveSlide) return;
    const next = this.NextSlidePreview;
    this.loadSlideBlocks(next ? [this.ActiveSlide, next] : [this.ActiveSlide]);
  }

  /** Start the active page first and coalesce concurrent navigation, freeze and export requests. */
  private loadSlideBlocks(slides: SlideSpec[]): Promise<void>[] {
    const pending: Promise<void>[] = [];
    if (!this.CanDisplay) return pending;
    for (const slide of slides) for (const region of slide.Regions) {
      for (const block of GetSlideRegionBlocks(region)) {
        if ((this.IsInlineOleArtifactBlock(block) || this.isGuestSnapshotMode) && block.Mode !== 'Frozen') continue;
        const id = SlideBlockOccurrenceKey(slide, region, block);
        const previous = this.loadedBlockSpecs.get(id);
        if (!previous || previous.revision === this.sourceRevision(block)) {
          const running = this.blockTasks.get(id);
          if (running) { pending.push(running); continue; }
          if (this.blockResultsByBlockId.has(id)) continue;
        }
        const task = this.ExecuteSlideRegionBlock(region, block, slide.SlideID).finally(() => {
          if (this.blockTasks.get(id) === task) this.blockTasks.delete(id);
        });
        if (!this.blockResultsByBlockId.has(id)) {
          this.blockTasks.set(id, task);
          pending.push(task);
        }
      }
    }
    return pending;
  }

  private async executeAllLiveBlocksInDeck(
    deck: SlideDeckSpec,
    forceLiveRefresh = false,
  ): Promise<void> {
    if (!this.isGuestSnapshotMode) {
      void this.refreshLatestWorkbookVersionsForDeck(deck, this.sessionInitGeneration);
    }
    for (const slide of deck.Slides) {
      for (const region of slide.Regions) {
        for (const block of GetSlideRegionBlocks(region)) {
          if (this.IsInlineOleArtifactBlock(block)) continue;
          if (this.isGuestSnapshotMode && block.Mode !== 'Frozen') {
            continue;
          }
          const effectiveBlock: DocumentBlockSpec =
            forceLiveRefresh && !this.isGuestSnapshotMode
              ? { ...block, Mode: 'Live' }
              : block;
          await this.ExecuteSlideRegionBlock(region, effectiveBlock, slide.SlideID);
        }
      }
    }
    this.refreshDriftSummariesForActiveSlide();
    this.cdr.markForCheck();
  }

  private async refreshLatestWorkbookVersionsForDeck(
    deck: SlideDeckSpec,
    gen = this.sessionInitGeneration,
  ): Promise<void> {
    const scope = this.SceneScope;
    if (this.isGuestSnapshotMode || !this.CanDisplay) {
      return;
    }
    const provider = this.getSafeProvider();
    const user = this.getSafeCurrentUser();
    if (!provider || !user) {
      return;
    }
    const referencedArtifactIds = new Set<string>();
    const pinnedPairs: Array<{ ArtifactID: string; VersionID: string }> = [];
    for (const slide of deck.Slides) {
      for (const region of slide.Regions) {
        const block = SlideDeckEngine.Instance.ExtractRegionBlockSpec(region);
        if (!block || block.Kind !== 'Artifact' || !block.ArtifactID) {
          continue;
        }
        const artId = block.ArtifactID.trim();
        if (!IsValidUUID(artId)) {
          continue;
        }
        referencedArtifactIds.add(artId);
        if (block.VersionID && IsValidUUID(block.VersionID)) {
          pinnedPairs.push({ ArtifactID: artId, VersionID: block.VersionID.trim() });
        }
      }
    }
    if (referencedArtifactIds.size === 0) {
      return;
    }

    try {
      const rv = RunView.FromMetadataProvider(provider);
      const idFilter = Array.from(referencedArtifactIds)
        .map((id) => `'${EscapeSQLString(id)}'`)
        .join(',');
      const res = await rv.RunView<MJArtifactVersionEntity>(
        {
          EntityName: 'MJ: Artifact Versions',
          ExtraFilter: `ArtifactID IN (${idFilter})`,
          OrderBy: 'VersionNumber DESC',
          MaxRows: Math.max(50, referencedArtifactIds.size * 10),
          ResultType: 'entity_object',
        },
        user,
      );
      if (this.isComponentDestroyed || gen !== this.sessionInitGeneration || scope !== this.SceneScope) {
        return;
      }
      if (res.Success && Array.isArray(res.Results)) {
        const seenLatest = new Set<string>();
        const pinnedPairKeys = new Set(
          pinnedPairs.map((p) => `${NormalizeUUID(p.ArtifactID)}:${NormalizeUUID(p.VersionID)}`),
        );
        for (const ver of res.Results) {
          const normArtId = NormalizeUUID(ver.ArtifactID);
          if (!normArtId) continue;
          if (!seenLatest.has(normArtId)) {
            seenLatest.add(normArtId);
            this.latestWorkbookVersions.set(normArtId, ver);
          }
          if (pinnedPairKeys.has(`${normArtId}:${NormalizeUUID(ver.ID)}`)) {
            this.cacheEmbeddedVersionEntity(normArtId, ver);
          }
        }
      }
      for (const pair of pinnedPairs) {
        const key = this.getEmbeddedVersionCacheKey(pair.ArtifactID, pair.VersionID);
        if (!this.embeddedArtifactVersions.has(key)) {
          const pinRes = await rv.RunView<MJArtifactVersionEntity>(
            {
              EntityName: 'MJ: Artifact Versions',
              ExtraFilter: `ID='${EscapeSQLString(pair.VersionID)}'`,
              MaxRows: 1,
              ResultType: 'entity_object',
            },
            user,
          );
          if (this.isComponentDestroyed || gen !== this.sessionInitGeneration || scope !== this.SceneScope) {
            return;
          }
          const pinnedEntity = pinRes.Success ? pinRes.Results?.[0] : undefined;
          if (pinnedEntity) {
            this.cacheEmbeddedVersionEntity(pair.ArtifactID, pinnedEntity);
          }
        }
      }
      this.cdr.markForCheck();
    } catch (err) {
      LogError(err);
    }
  }

  private syncRawDeckJson(): void {
    this.RawDeckJsonText = SlideDeckEngine.Instance.SerializeDeckSpec(this.Deck);
    if (this.WorkspaceMode === 'diff') {
      this.recomputeDiff();
    }
  }

  private recomputeDiff(): void {
    const currentJson = SlideDeckEngine.Instance.SerializeDeckSpec(this.Deck);
    this.CurrentDiff = this.collabService.ComputeLineDiff(this.BaselineDeckJsonText, currentJson);
  }

  private startPresenterTimer(resetElapsed = true): void {
    this.stopPresenterTimer();
    if (resetElapsed) {
      this.PresenterElapsedSeconds = 0;
    }
    this.presenterTimerHandle = setInterval(() => {
      this.PresenterElapsedSeconds++;
      this.cdr.markForCheck();
    }, 1000);
  }

  private stopPresenterTimer(): void {
    if (this.presenterTimerHandle) {
      clearInterval(this.presenterTimerHandle);
      this.presenterTimerHandle = null;
    }
  }

  private extractArtifactVersionContent(): string {
    if (!this.artifactVersion) {
      return '';
    }
    if (typeof this.artifactVersion.Content === 'string' && this.artifactVersion.Content.trim()) {
      return this.artifactVersion.Content;
    }
    return '';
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

  private getSafeCurrentUser(): UserInfo | null {
    try {
      return this.getSafeProvider()?.CurrentUser ?? null;
    } catch {
      return null;
    }
  }

  private getCurrentUserSummary(): { ID: string; Name: string; Email: string } {
    const user = this.getSafeCurrentUser();
    if (user) {
      return {
        ID: user.ID,
        Name: user.Name || user.Email || 'Collaborator',
        Email: user.Email || '',
      };
    }
    return {
      ID: 'local-user',
      Name: 'Collaborator',
      Email: '',
    };
  }

  private resolveArtifactsEntityId(provider: IMetadataProvider): string | undefined {
    return provider.EntityByName('MJ: Artifacts')?.ID;
  }

  private async resolveArtifactTypeId(
    provider: IMetadataProvider,
    typeName: string,
    user: UserInfo,
  ): Promise<string | undefined> {
    const metadataEngine = ArtifactMetadataEngine.GetProviderInstance(
      provider,
      ArtifactMetadataEngine,
    ) as ArtifactMetadataEngine;
    const cachedType =
      metadataEngine.FindArtifactType(typeName) ??
      metadataEngine.ArtifactTypes?.find(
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

  public RetryVerifyPermissions(): void {
    void this.resolveViewerPermissionsAndThreads(this.sessionInitGeneration);
  }

  private clearDisplayState(): void {
    this.permissionRevision++;
    this.clearExecutions();
    this.slideRevisions.clear();
    this.fitBySlide.clear();
    this.guestGrants.clear();
    this.chartCache = new WeakMap();
    this.slideEmbedSpecCache.clear();
    this.embeddedArtifactVersions.clear();
    this.inFlightEmbeddedVersionKeys.clear();
    this.failedEmbeddedVersionMessages.clear();
    this.latestWorkbookVersions.clear();
    this.advisory = undefined;
    this.repairPlans = undefined;
    this.plan = this.fittedPlan = undefined;
    this.planDeck = undefined;
    this.RegionHtml = [];
    this.RegionParts = [];
    this.regionMarkup = [];
    this.RegionLabels = [];
    this.ActiveSlideDriftSummaries = [];
    this.ActiveFitResult = { State: 'pending' };
    this.LastExportedPptxPackage = this.LastExportedPptxSummary = this.LastExportedOfflineHtmlSummary = null;
    this.inFlightOfflineHtmlExport = this.inFlightPptxExport = null;
    this.IsExportingPptx = this.IsExportingOfflineHtml = false;
    this.dirtyRegionIds.clear();
    this.deferredCollaborationContent = undefined;
    this.pendingEditors.clear();
    this.compositionTarget = undefined;
    this.editingSlideId = null;
    this.Composing = false;
    this.disposeStage();
    this.ExitPresentationMode();
    this.session?.SetCanEdit(false);
  }

  private async resolveViewerPermissionsAndThreads(gen = this.sessionInitGeneration): Promise<void> {
    const id = this.artifactVersion?.ArtifactID;
    if (this.isGuestSnapshotMode || !id) return;
    const provider = this.getSafeProvider();
    const user = this.getSafeCurrentUser();
    if (!provider || !user) {
      this.PermissionVerifyError = true;
      this.clearDisplayState();
      return;
    }
    this.permissionUnsub?.();
    this.permissionUnsub = ArtifactPermissionEngine.Instance.OnPermissionsChanged(async evt => {
      if (this.isComponentDestroyed || gen !== this.sessionInitGeneration) return;
      if (UUIDsEqual(evt.ArtifactID, id)) {
        await this.checkReadPermission(id, provider, user, gen);
      } else if (this.IsPresentationActive && [...this.preparedMedia.values()].some(media => UUIDsEqual(media.ArtifactID, evt.ArtifactID))) {
        // Do not continue playing a previously authorized source after a grant changes.
        this.ExitPresentationMode();
        this.StatusBannerMessage = 'Media permissions changed. Start the presentation again to recheck access.';
      }
    });
    if (!await this.checkReadPermission(id, provider, user, gen)) return;
    await this.hydrateAnchoredSlideThreadsFromServer(id, user, provider, gen);
    if (!this.isComponentDestroyed && gen === this.sessionInitGeneration) this.cdr.markForCheck();
  }

  private async checkReadPermission(id: string, provider: IMetadataProvider, user: UserInfo, gen: number): Promise<boolean> {
    const request = ++this.permissionRequest;
    const principal = this.principal;
    const stale = () => this.isComponentDestroyed || gen !== this.sessionInitGeneration ||
      request !== this.permissionRequest || principal !== this.principal;
    let permissions: VerifiedArtifactPermissions | null = null;
    try {
      permissions = await this.collabService.ResolvePermissionsFromServer(id, provider);
    } catch (error) {
      LogError(error);
    }
    if (stale()) return false;
    this.ResolvedPermissions = permissions;
    this.PermissionVerifyError = !permissions || !!permissions.PermissionVerifyError;
    this.AccessRevoked = !this.PermissionVerifyError && permissions?.CanRead !== true;
    if (!permissions || this.PermissionVerifyError || this.AccessRevoked) {
      this.ConnectionStatus = this.AccessRevoked ? 'revoked' : 'readonly';
      this.artifactOwnerUserId = null;
      this.clearDisplayState();
      this.cdr.detectChanges();
      return false;
    }
    this.authorizedPrincipal = principal;
    this.permissionRevision++;
    this.clearExecutions();
    this.embeddedArtifactVersions.clear();
    this.latestWorkbookVersions.clear();
    this.inFlightEmbeddedVersionKeys.clear();
    this.fitBySlide.clear();
    this.artifactOwnerUserId = permissions.Source === 'Owner' ? user.ID : null;
    const editable = permissions.CanEdit && !this.readonly && !this.LiveSyncUnavailable;
    this.session?.SetCanEdit(editable);
    this.ConnectionStatus = editable ? this.session?.Status ?? 'local' : 'readonly';
    if (this.IsPresentationActive) this.ExitPresentationMode();
    if (this.SyncViewMode !== undefined) this.onViewerViewModeChanged(this.SyncViewMode);
    this.primeVisibleSlides();
    void this.refreshLatestWorkbookVersionsForDeck(this.Deck, gen);
    this.cdr.detectChanges();
    if (permissions.Source !== 'Owner') await this.resolveArtifactOwnerFromProvider(id, user, provider, gen);
    return !stale() && this.CanDisplay;
  }

  private async resolveArtifactOwnerFromProvider(
    artifactId: string,
    user: UserInfo,
    provider: IMetadataProvider,
    gen: number,
  ): Promise<void> {
    try {
      const rv = RunView.FromMetadataProvider(provider);
      const artRes = await rv.RunView<{ ID: string; UserID?: string }>(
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

  private async hydrateAnchoredSlideThreadsFromServer(
    artifactId: string,
    user: UserInfo,
    provider: IMetadataProvider,
    gen = this.sessionInitGeneration,
  ): Promise<void> {
    try {
      const artifactEntityId = this.resolveArtifactsEntityId(provider);
      if (!artifactEntityId) {
        return;
      }

      const rv = RunView.FromMetadataProvider(provider);
      const convRes = await rv.RunView<{
        ID: string;
        Name: string;
        LinkedEntityID?: string | null;
        LinkedRecordID?: string | null;
        AnchorType?: MJConversationEntity['AnchorType'];
        AnchorKey?: string | null;
        AnchorMetadata?: string | null;
        IsResolved?: boolean | null;
        IsArchived?: boolean | null;
        __mj_CreatedAt?: string;
      }>(
        {
          EntityName: 'MJ: Conversations',
          ExtraFilter: `LinkedEntityID='${EscapeSQLString(artifactEntityId)}' AND LinkedRecordID='${EscapeSQLString(artifactId)}' AND AnchorType='SlideRegion'`,
          OrderBy: '__mj_CreatedAt DESC',
          MaxRows: 200,
          ResultType: 'simple',
        },
        user,
      );
      if (this.isComponentDestroyed || gen !== this.sessionInitGeneration) {
        return;
      }

      const rawRows = convRes.Success ? convRes.Results ?? [] : [];
      if (rawRows.length === 0) {
        return;
      }

      const readableRows = await FilterReadableAnchoredConversations(provider, user, rawRows);
      if (this.isComponentDestroyed || gen !== this.sessionInitGeneration || readableRows.length === 0) {
        return;
      }

      const convIds = readableRows
        .filter((c) => Boolean(c.ID))
        .map((c) => `'${EscapeSQLString(c.ID)}'`);
      const detailsByConv = new Map<
        string,
        Array<{
          ID: string;
          ConversationID: string;
          User?: string | null;
          Agent?: string | null;
          Role: string;
          Message: string;
          __mj_CreatedAt?: string;
        }>
      >();

      if (convIds.length > 0) {
        const detailRes = await rv.RunView<{
          ID: string;
          ConversationID: string;
          User?: string | null;
          Agent?: string | null;
          Role: string;
          Message: string;
          __mj_CreatedAt?: string;
        }>(
          {
            EntityName: 'MJ: Conversation Details',
            ExtraFilter: `ConversationID IN (${convIds.join(',')})`,
            OrderBy: '__mj_CreatedAt DESC',
            MaxRows: 500,
            ResultType: 'simple',
          },
          user,
        );
        if (this.isComponentDestroyed || gen !== this.sessionInitGeneration) {
          return;
        }
        for (const d of detailRes.Results ?? []) {
          const list = detailsByConv.get(d.ConversationID) ?? [];
          list.push(d);
          detailsByConv.set(d.ConversationID, list);
        }
        for (const list of detailsByConv.values()) {
          list.reverse();
        }
      }

      this.AnchoredThreads = readableRows.map((c) => {
        const meta = ParseAnchorMetadataRecord(c.AnchorMetadata);
        const msgs = (detailsByConv.get(c.ID) ?? []).map((d) => ({
          DetailID: d.ID,
          UserName: d.Role === 'AI' ? (d.Agent || d.User || 'AI Assistant') : d.User || 'Unknown User',
          Role: (d.Role === 'AI' ? 'Agent' : 'User') as 'User' | 'Agent',
          Message: d.Message,
          CreatedAt: d.__mj_CreatedAt ?? new Date().toISOString(),
          Mentions: ExtractAnchoredCommentMentions(d.Message ?? ''),
        }));

        const isResolved = ReadThreadResolvedState(c, meta);
        const anchorDisplayName =
          typeof meta['anchorDisplayName'] === 'string' ? meta['anchorDisplayName'] : '';
        const quotedText = typeof meta['quotedText'] === 'string' ? meta['quotedText'] : '';
        const rawMode = meta['agentMode'];
        const agentMode: CommentAgentMode =
          rawMode === 'suggest' || rawMode === 'comment' ? rawMode : 'edit';
        return {
          ConversationID: c.ID,
          AnchorKey: c.AnchorKey || `${this.ActiveSlideID}:main`,
          AnchorLabel:
            anchorDisplayName ||
            c.Name.replace(/^SlideComment:\s*/i, () => '') ||
            c.AnchorKey ||
            'Slide Region',
          QuotedText: quotedText,
          Status: isResolved ? 'Resolved' : 'Open',
          AgentMode: agentMode,
          CreatedAt: c.__mj_CreatedAt ?? new Date().toISOString(),
          Messages: msgs,
        };
      });
    } catch (err) {
      LogError(err);
    }
  }

  private async createDelegatedWhiteboardArtifact(
    name: string,
  ): Promise<{ artifact: MJArtifactEntity; version: MJArtifactVersionEntity } | null> {
    const hostArtifactId = this.artifactVersion?.ArtifactID;
    const provider = this.getSafeProvider();
    const user = this.getSafeCurrentUser();
    if (!hostArtifactId || !provider || !user) {
      this.notifyError('Cannot create embedded Whiteboard: host presentation must be saved with an active provider.');
      return null;
    }

    try {
      const artifactEntityId = this.resolveArtifactsEntityId(provider);
      if (!artifactEntityId) {
        this.notifyError('Cannot create embedded Whiteboard: MJ: Artifacts entity metadata unavailable.');
        return null;
      }

      const rv = RunView.FromMetadataProvider(provider);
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
        this.resolveArtifactTypeId(provider, 'Whiteboard', user),
      ]);

      if (!wbTypeId) {
        this.notifyError('Artifact type "Whiteboard" could not be resolved.');
        return null;
      }

      const hostEnvId = hostArtRes.Success ? hostArtRes.Results?.[0]?.EnvironmentID : undefined;
      const artifact = await provider.GetEntityObject<MJArtifactEntity>('MJ: Artifacts', user);
      artifact.NewRecord();
      artifact.UserID = user.ID;
      artifact.Name = name;
      artifact.Description = 'Inline Whiteboard embedded in MJ Slides presentation';
      artifact.TypeID = wbTypeId;
      if (hostEnvId) {
        artifact.EnvironmentID = hostEnvId;
      }
      artifact.DelegateEntityID = artifactEntityId;
      artifact.DelegateRecordID = hostArtifactId;

      const artSaved = await artifact.Save();
      if (!artSaved || !artifact.ID) {
        const msg = artifact.LatestResult?.Message || 'Failed to save embedded Whiteboard artifact.';
        LogError(msg);
        this.notifyError(msg);
        return null;
      }

      const emptyWhiteboardJson = JSON.stringify({
        version: 1,
        activePageId: 'page-1',
        pages: [{ id: 'page-1', name: 'Page 1', items: [] }],
      });

      const ver = await provider.GetEntityObject<MJArtifactVersionEntity>('MJ: Artifact Versions', user);
      ver.NewRecord();
      ver.UserID = user.ID;
      ver.ArtifactID = artifact.ID;
      ver.VersionNumber = 1;
      ver.Name = artifact.Name;
      ver.Content = emptyWhiteboardJson;
      const wbConfig = BuildArtifactVersionConfigurationWithPreview(
        null,
        emptyWhiteboardJson,
        null,
        artifact.Name,
      );
      if (wbConfig) {
        ver.Configuration = wbConfig;
      }

      const verSaved = await ver.Save();
      if (!verSaved || !ver.ID) {
        const msg = ver.LatestResult?.Message || 'Failed to save initial Whiteboard version.';
        LogError(msg);
        this.notifyError(msg);
        return null;
      }

      this.cacheEmbeddedVersionEntity(artifact.ID, ver);
      return { artifact, version: ver };
    } catch (err) {
      LogError(err);
      this.notifyError(err instanceof Error ? err.message : 'Failed to create embedded Whiteboard.');
      return null;
    }
  }

  private async saveArtifactVersionViaProvider(
    capturedThumbnailDataUrl?: string | null,
    policy?: ArtifactTypeThumbnailPolicy,
    generation = this.sessionInitGeneration,
  ): Promise<void> {
    if (this.isComponentDestroyed || generation !== this.sessionInitGeneration || !this.IsEditable) {
      return;
    }
    const serializedContent = SlideDeckEngine.Instance.SerializeDeckSpec(this.Deck);
    const artifactId = this.artifactVersion?.ArtifactID;
    if (!artifactId) {
      this.lastSavedComparableDeckJson = this.getComparableDeckJson(this.Deck);
      this.LastSavedVersionNumber = this.CurrentVersionNumber + 1;
      this.CurrentVersionNumber = this.LastSavedVersionNumber;
      this.ContentCommitted.emit(serializedContent);
      this.cdr.markForCheck();
      return;
    }

    if (this.isGuestSnapshotMode) {
      return;
    }

    const provider = this.getSafeProvider();
    const user = this.getSafeCurrentUser();
    if (!provider || !user) {
      this.notifyError('Cannot save presentation version: metadata provider or user context unavailable.');
      return;
    }

    const serverCommit = await this.collabService.CommitInlineEditOnServer(
      artifactId,
      serializedContent,
      true,
      provider,
      capturedThumbnailDataUrl,
    );
    if (this.isComponentDestroyed || generation !== this.sessionInitGeneration) {
      return;
    }
    if (serverCommit.HandledByServer) {
      if (!serverCommit.Success) {
        this.notifyError(serverCommit.ErrorMessage || 'Failed to save presentation version on server.');
        return;
      }
      this.session?.AdoptOutOfBandCommittedContent(serializedContent);
      const nextVerNum =
        serverCommit.VersionNumber ??
        Math.max(this.CurrentVersionNumber, this.LastSavedVersionNumber) + 1;
      this.lastSavedComparableDeckJson = this.getComparableDeckJson(this.Deck);
      this.CurrentVersionNumber = nextVerNum;
      this.LastSavedVersionNumber = nextVerNum;
      this.StatusBannerMessage = `Saved presentation version v${nextVerNum}.`;
      this.ContentCommitted.emit(serializedContent);
      this.cdr.markForCheck();
      return;
    }

    try {
      const rv = RunView.FromMetadataProvider(provider);
      const maxRes = await rv.RunView<{ ID: string; VersionNumber: number }>(
        {
          EntityName: 'MJ: Artifact Versions',
          ExtraFilter: `ArtifactID='${EscapeSQLString(artifactId)}'`,
          OrderBy: 'VersionNumber DESC',
          Fields: ['ID', 'VersionNumber'],
          MaxRows: 1,
          ResultType: 'simple',
        },
        user,
      );
      if (this.isComponentDestroyed || generation !== this.sessionInitGeneration || !this.IsEditable) {
        return;
      }
      const dbMax = maxRes.Success && maxRes.Results?.[0]?.VersionNumber ? maxRes.Results[0].VersionNumber : 0;
      const nextVerNum = Math.max(dbMax, this.CurrentVersionNumber, this.LastSavedVersionNumber) + 1;

      const ver = await provider.GetEntityObject<MJArtifactVersionEntity>('MJ: Artifact Versions', user);
      if (this.isComponentDestroyed || generation !== this.sessionInitGeneration || !this.IsEditable) {
        return;
      }
      ver.NewRecord();
      ver.UserID = user.ID;
      ver.ArtifactID = artifactId;
      ver.VersionNumber = nextVerNum;
      ver.Name = this.Deck.Title || this.artifactVersion?.Name || 'Presentation';
      ver.Content = serializedContent;
      const deckConfig = BuildArtifactVersionConfigurationWithPreview(
        ReadArtifactVersionConfigurationSafe(this.artifactVersion),
        serializedContent,
        'SlideDeckArtifactViewerPlugin',
        ver.Name,
        {
          Policy: policy,
          CapturedThumbnailDataUrl: capturedThumbnailDataUrl,
        },
      );
      if (deckConfig) {
        ver.Configuration = deckConfig;
      }
      const saved = await ver.Save();
      if (this.isComponentDestroyed || generation !== this.sessionInitGeneration) {
        return;
      }
      if (!saved) {
        const msg = ver.LatestResult?.Message || 'Failed to save presentation version.';
        LogError(msg);
        this.notifyError(msg);
        return;
      }
      this.lastSavedComparableDeckJson = this.getComparableDeckJson(this.Deck);
      this.CurrentVersionNumber = nextVerNum;
      this.LastSavedVersionNumber = nextVerNum;
      this.StatusBannerMessage = `Saved presentation version v${nextVerNum}.`;
      this.ContentCommitted.emit(serializedContent);
      this.cdr.markForCheck();
    } catch (err) {
      LogError(err);
      if (!this.isComponentDestroyed && generation === this.sessionInitGeneration) {
        this.notifyError(err instanceof Error ? err.message : 'Failed to save presentation version.');
      }
    }
  }

  private async persistAnchoredSlideThread(thread: DocumentAnchoredThread): Promise<boolean> {
    const artifactId = this.artifactVersion?.ArtifactID;
    const provider = this.getSafeProvider();
    const user = this.getSafeCurrentUser();
    if (!artifactId || !provider || !user) {
      this.notifyError('Cannot save slide comment: metadata provider or user context unavailable.');
      return false;
    }

    try {
      const artifactEntityId = this.resolveArtifactsEntityId(provider);
      if (!artifactEntityId) {
        this.notifyError('Cannot save slide comment: MJ: Artifacts entity metadata unavailable.');
        return false;
      }
      const parsedAnchor = this.parseSlideRegionAnchorKey(thread.AnchorKey);
      const slideId = parsedAnchor.SlideID;
      const regionId = parsedAnchor.RegionID;

      const conv = await provider.GetEntityObject<MJConversationEntity>('MJ: Conversations', user);
      conv.NewRecord();
      conv.UserID = user.ID;
      conv.Name = `SlideComment: ${thread.AnchorLabel} (${thread.AnchorKey})`;
      conv.Status = 'Available';
      conv.LinkedEntityID = artifactEntityId;
      conv.LinkedRecordID = artifactId;
      conv.AnchorType = 'SlideRegion';
      conv.AnchorKey = thread.AnchorKey;
      conv.AnchorMetadata = JSON.stringify({
        slideId: slideId || this.ActiveSlideID,
        regionId: regionId || this.FocusedRegionID,
        anchorDisplayName: thread.AnchorLabel,
        quotedText: thread.QuotedText,
        agentMode: thread.AgentMode,
        status: thread.Status,
      });
      ApplyThreadResolvedState(conv, thread.Status === 'Resolved');

      const convSaved = await conv.Save();
      if (!convSaved || !conv.ID) {
        const msg = conv.LatestResult?.Message || 'Failed to save slide comment conversation.';
        LogError(msg);
        this.notifyError(msg);
        return false;
      }

      thread.ConversationID = conv.ID;
      try {
        for (const msg of thread.Messages) {
          const detail = await provider.GetEntityObject<MJConversationDetailEntity>(
            'MJ: Conversation Details',
            user,
          );
          detail.NewRecord();
          detail.ConversationID = conv.ID;
          detail.UserID = user.ID;
          detail.Message = msg.Message;
          detail.Role = 'User';
          const detailSaved = await detail.Save();
          if (!detailSaved) {
            const errMsg = detail.LatestResult?.Message || 'Failed to save slide comment detail.';
            LogError(errMsg);
            this.notifyError(errMsg);
            await this.rollbackOrphanedConversation(conv);
            return false;
          }
          if (detail.ID) {
            msg.DetailID = detail.ID;
          }
        }
      } catch (detailErr) {
        await this.rollbackOrphanedConversation(conv);
        throw detailErr;
      }
      return true;
    } catch (err) {
      LogError(err);
      this.notifyError(err instanceof Error ? err.message : 'Failed to save slide comment.');
      return false;
    }
  }

  private async rollbackOrphanedConversation(conv: MJConversationEntity): Promise<void> {
    try {
      await conv.Delete();
    } catch (rollbackErr) {
      LogError(rollbackErr);
    }
  }

  private async persistThreadStatusUpdateIfPossible(thread: DocumentAnchoredThread): Promise<boolean> {
    if (!this.artifactVersion?.ArtifactID) {
      return true;
    }
    const provider = this.getSafeProvider();
    const user = this.getSafeCurrentUser();
    if (!provider || !user) {
      this.notifyError('Cannot update comment resolution: metadata provider or user context unavailable.');
      return false;
    }
    try {
      const conv = await provider.GetEntityObject<MJConversationEntity>('MJ: Conversations', user);
      const loaded = await conv.Load(thread.ConversationID);
      if (!loaded) {
        return false;
      }
      ApplyThreadResolvedState(conv, thread.Status === 'Resolved');
      const ok = await conv.Save();
      if (!ok) {
        const msg = conv.LatestResult?.Message || 'Failed to update comment resolution status.';
        LogError(msg);
        this.notifyError(msg);
      }
      return ok;
    } catch (err) {
      LogError(err);
      this.notifyError(err instanceof Error ? err.message : 'Failed to update comment resolution status.');
      return false;
    }
  }

  private restoreWorkspacePreferences(): void {
    const artifactId = this.artifactVersion?.ArtifactID || 'default';
    const raw = UserInfoEngine.Instance.GetSetting(
      `${SlideDeckArtifactViewerComponent.USER_SETTING_PREFIX}${artifactId}`,
    );
    if (raw) {
      const parsed = SafeJSONParse<{
        notesOpen?: boolean;
        showFilmstrip?: boolean;
        rightDrawerTab?: SlideRightDrawerTab;
      }>(raw);
      if (parsed) {
        this.notesPreference = parsed.notesOpen;
        if (typeof parsed.showFilmstrip === 'boolean') {
          this.ShowFilmstrip = parsed.showFilmstrip;
        }
        if (parsed.rightDrawerTab) {
          this.RightDrawerTab = parsed.rightDrawerTab;
        }
      }
    }
  }

  private persistWorkspacePreferences(): void {
    const artifactId = this.artifactVersion?.ArtifactID || 'default';
    void UserInfoEngine.Instance.SetSettingDebounced(
      `${SlideDeckArtifactViewerComponent.USER_SETTING_PREFIX}${artifactId}`,
      JSON.stringify({
        notesOpen: this.notesPreference,
        showFilmstrip: this.ShowFilmstrip,
        rightDrawerTab: this.RightDrawerTab,
      }),
    );
  }

  private getSyncChannelName(): string {
    const key = this.artifactVersion?.ArtifactID || this.Deck.DeckID || 'default';
    return `mj-slides-sync-${key}`;
  }

  private ensureFullscreenListener(): void {
    if (this.fullscreenChangeHandler || typeof document === 'undefined') {
      return;
    }
    this.fullscreenChangeHandler = () => {
      const activeFullscreen = Boolean(document.fullscreenElement);
      const wasFullscreen = this.IsBrowserFullscreen;
      this.IsBrowserFullscreen = activeFullscreen;
      if (wasFullscreen && !activeFullscreen && this.WorkspaceMode === 'present') {
        this.ExitPresentationMode();
        return;
      }
      this.cdr.markForCheck();
    };
    document.addEventListener('fullscreenchange', this.fullscreenChangeHandler);
  }

  private requestShellFullscreen(): void {
    const hostEl = this.hostElRef?.nativeElement ?? null;
    const shell = hostEl?.querySelector<HTMLElement>('.mj-slides-shell') ?? hostEl;
    if (shell && typeof shell.requestFullscreen === 'function') {
      try {
        const res = shell.requestFullscreen();
        if (res && typeof (res as Promise<void>).then === 'function') {
          void (res as Promise<void>).then(
            () => {
              this.IsBrowserFullscreen = true;
              this.cdr.markForCheck();
            },
            () => undefined,
          );
        }
      } catch {
        // Non-user-gesture or headless browser environment without Fullscreen support
      }
    }
  }

  private exitShellFullscreen(): void {
    if (typeof document !== 'undefined' && document.fullscreenElement && typeof document.exitFullscreen === 'function') {
      try {
        void document.exitFullscreen().catch(() => undefined);
      } catch {
        // Ignore exit failures in headless environments
      }
    }
    this.IsBrowserFullscreen = false;
  }

  private ensureBroadcastChannel(): void {
    if (this.audienceChannel || typeof BroadcastChannel === 'undefined') {
      return;
    }
    try {
      this.audienceChannel = new BroadcastChannel(this.getSyncChannelName());
      this.audienceChannel.onmessage = (event: MessageEvent<{ type?: string; slideId?: string }>) => {
        const msg = event?.data;
        if (!msg) return;
        if (msg.type === 'audience-ready') {
          this.broadcastPresentationState();
        } else if (msg.type === 'select-slide' && typeof msg.slideId === 'string') {
          this.SelectSlide(msg.slideId);
        }
      };
    } catch {
      this.audienceChannel = null;
    }
  }

  private broadcastPresentationState(): void {
    if (!this.CanDisplay) {
      this.audience?.Clear();
      this.audienceSource = this.audiencePlan = undefined;
      try { this.audienceChannel?.postMessage({ type: 'access-revoked', presenting: false }); } catch { /* Closed. */ }
      return;
    }
    const hasOpenPopout = Boolean(this.popoutAudienceWindow && !this.popoutAudienceWindow.closed);
    if (!this.audienceChannel && !hasOpenPopout) {
      return;
    }
    const slide = this.DisplayedSlide;
    if (!slide) {
      return;
    }
    const theme = this.SafeTheme;
    const payload = {
      type: 'state',
      presenting: this.IsPresentationActive,
      slideNumber: this.ActiveSlideIndex + 1,
      slideCount: this.ActiveDeckForDisplay.Slides.length,
      layout: slide.Layout,
      title: slide.Title,
      subtitle: slide.Subtitle || '',
      overlayMode: this.PresentationOverlayMode,
      revealStep: this.CurrentRevealStep,
      maxRevealStep: this.MaxRevealStepOnDisplayedSlide,
      laserActive: this.LaserPointerActive,
      laserX: this.LaserPointerX,
      laserY: this.LaserPointerY,
      footerText: this.ActiveDeckForDisplay.Master.FooterText || '',
      theme,
      // Never put raw Markdown block directives or unprojected data on the channel.
    };
    if (this.audienceChannel) {
      try {
        this.audienceChannel.postMessage(payload);
      } catch {
        // Channel may have closed externally
      }
    }
    if (hasOpenPopout && this.popoutAudienceWindow) {
      try {
        if (!payload.presenting) {
          this.audience?.Clear();
          this.audiencePlan = undefined;
          this.audienceSource = undefined;
          return;
        }
        const active = this.ActiveRenderPlan;
        const revision = this.SceneScope + ':' + this.SlideRevision(slide);
        if (this.audienceSource !== active || this.audienceRevision !== revision || !this.audiencePlan) {
          this.audienceRevision = revision;
          this.audienceSource = active;
          this.audiencePlan = this.PreviewPlan(slide, this.ActiveDeckForDisplay);
        }
        this.audience?.Sync(this.audiencePlan, payload, (region, block) => this.PreparedMediaFor(region, block));
      } catch {
        // Cross-origin or closed popout guard
      }
    }
  }

  private jumpToNavigableEdge(edge: 'first' | 'last'): void {
    const slides = this.ActiveDeckForDisplay.Slides;
    if (slides.length === 0) return;
    const target =
      edge === 'first'
        ? slides.find((s) => !s.Hidden) ?? slides[0]
        : [...slides].reverse().find((s) => !s.Hidden) ?? slides[slides.length - 1];
    this.SelectSlide(target.SlideID);
  }

  private bufferSlideJumpDigit(digit: string): void {
    this.jumpDigitBuffer = `${this.jumpDigitBuffer}${digit}`.slice(-3);
    if (this.jumpDigitTimer) {
      clearTimeout(this.jumpDigitTimer);
    }
    this.jumpDigitTimer = setTimeout(() => {
      this.commitSlideJumpBuffer();
    }, 1100);
  }

  private commitSlideJumpBuffer(): void {
    if (this.jumpDigitTimer) {
      clearTimeout(this.jumpDigitTimer);
      this.jumpDigitTimer = null;
    }
    const num = Number.parseInt(this.jumpDigitBuffer, 10);
    this.jumpDigitBuffer = '';
    if (!Number.isFinite(num) || num < 1) {
      return;
    }
    const target = this.ActiveDeckForDisplay.Slides[num - 1];
    if (target) {
      this.SelectSlide(target.SlideID);
    }
  }

  private clearPresentTimers(): void {
    if (this.presentHudHideTimer) {
      clearTimeout(this.presentHudHideTimer);
      this.presentHudHideTimer = null;
    }
    if (this.jumpDigitTimer) {
      clearTimeout(this.jumpDigitTimer);
      this.jumpDigitTimer = null;
    }
    this.jumpDigitBuffer = '';
  }

  private cleanupPresentationRuntime(): void {
    this.clearPresentTimers();
    if (this.fullscreenChangeHandler && typeof document !== 'undefined') {
      document.removeEventListener('fullscreenchange', this.fullscreenChangeHandler);
      this.fullscreenChangeHandler = null;
    }
    this.exitShellFullscreen();
    if (this.audienceChannel) {
      try {
        this.audienceChannel.close();
      } catch {
        // Ignore close failure
      }
      this.audienceChannel = null;
    }
    if (this.popoutAudienceWindow && !this.popoutAudienceWindow.closed) {
      try {
        this.popoutAudienceWindow.close();
      } catch {
        // Ignore cross-window close restriction
      }
    }
    this.popoutAudienceWindow = null;
    this.HasPopoutAudienceWindow = false;
  }
}

function generateSlideBlockUuid(): string {
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}
