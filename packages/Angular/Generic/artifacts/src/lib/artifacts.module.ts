import { NgModule, Type } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MJChartsModule } from '@memberjunction/ng-charts';
import { MarkdownModule } from '@memberjunction/ng-markdown';
import { AgGridModule } from 'ag-grid-angular';

// Import MJ modules
import { CodeEditorModule } from '@memberjunction/ng-code-editor';
import { ComposerModule } from '@memberjunction/ng-composer';
import { MJReactModule } from '@memberjunction/ng-react';
import { MJNotificationsModule } from '@memberjunction/ng-notifications';
import { QueryViewerModule } from '@memberjunction/ng-query-viewer';
import { EntityViewerModule } from '@memberjunction/ng-entity-viewer';
import { SharedGenericModule } from '@memberjunction/ng-shared-generic';
import { NgTreesModule } from '@memberjunction/ng-trees';
// BaseFormsModule supplies `<mj-interactive-form>` for the form-aware
// component-artifact viewer branch (componentRole === 'form').
import { BaseFormsModule } from '@memberjunction/ng-base-forms';
// Generic media player — embedded by the audio/video artifact viewer plugins (standalone component).
import { MJMediaPlayerComponent, MJStorageMediaPlayerComponent } from '@memberjunction/ng-media-player';
import { MJEmptyStateComponent, MJAlertComponent, MJButtonDirective, MJMenuComponent, MJMenuItemComponent, MJMenuTriggerDirective } from '@memberjunction/ng-ui-components';
import { DiagramStudioComponent } from '@memberjunction/ng-diagram-studio';

// Import plugin components (note: base component is abstract and NOT declared)
import { JsonArtifactViewerComponent } from './components/plugins/json-artifact-viewer.component';
import { CodeArtifactViewerComponent } from './components/plugins/code-artifact-viewer.component';
import { MarkdownArtifactViewerComponent } from './components/plugins/markdown-artifact-viewer.component';
import { SlideMiniatureModule } from './components/slides/slide-miniature.component';
import { SlideDeckArtifactViewerComponent } from './components/plugins/slide-deck-artifact-viewer.component';
import { SpreadsheetArtifactViewerComponent } from './components/plugins/spreadsheet-artifact-viewer.component';
import { DiagramArtifactViewerComponent } from './components/plugins/diagram-artifact-viewer.component';
import { DiagramReviewComponent } from './components/diagram/diagram-review.component';
import { DiagramImportComponent } from './components/diagram/diagram-import.component';
import { DiagramCardHostComponent } from './components/diagram/diagram-card-host.component';
import { DiagramDiffComponent } from './components/diagram/diagram-diff.component';
import { HtmlArtifactViewerComponent } from './components/plugins/html-artifact-viewer.component';
import { SvgArtifactViewerComponent } from './components/plugins/svg-artifact-viewer.component';
import { EChartsArtifactViewerComponent } from './components/plugins/echarts-artifact-viewer.component';
import { ComponentArtifactViewerComponent } from './components/plugins/component-artifact-viewer.component';
import { DataArtifactViewerComponent } from './components/plugins/data-artifact-viewer.component';
import { MLExperimentResultsViewerComponent } from './components/plugins/ml-experiment-results-viewer.component';
import { SaveQueryPanelComponent } from './components/plugins/save-query-dialog.component';
import { SaveAsListDialogComponent } from './components/plugins/save-as-list-dialog.component';
import { DataRequirementsViewerComponent } from './components/plugins/data-requirements-viewer/data-requirements-viewer.component';
import { ComponentFeedbackPanelComponent } from './components/plugins/component-feedback-panel/component-feedback-panel.component';

// File viewer plugins
import { FileArtifactToolbarComponent } from './components/file-artifact-toolbar.component';
import { PdfArtifactViewerComponent } from './components/plugins/pdf-artifact-viewer.component';
import { XlsxArtifactViewerComponent } from './components/plugins/xlsx-artifact-viewer.component';
import { DocxArtifactViewerComponent } from './components/plugins/docx-artifact-viewer.component';
import { DocxPreviewComponent } from './components/previews/docx-preview.component';
import { XlsxPreviewComponent } from './components/previews/xlsx-preview.component';
import { ImageArtifactViewerComponent } from './components/plugins/image-artifact-viewer.component';
import { VideoArtifactViewerComponent } from './components/plugins/video-artifact-viewer.component';
import { AudioArtifactViewerComponent } from './components/plugins/audio-artifact-viewer.component';
import { VideoProductionViewerComponent } from './components/plugins/video-production/video-production-viewer.component';
import { MediaStudioComponent } from './components/plugins/media-studio/media-studio.component';
import { MediaStudioViewerComponent } from './components/plugins/media-studio/media-studio-viewer-plugin.component';
import { MediaTTSSettingsComponent } from './components/plugins/media-studio/media-tts-settings.component';
import { MediaBrandKitPickerModalComponent } from './components/plugins/media-studio/media-brand-kit-picker-modal.component';
import { PublishArtifactToPageDialogComponent } from './components/publish-artifact-to-page/publish-artifact-to-page-dialog.component';
import { MediaPublishModalComponent } from './components/plugins/media-studio/media-publish-modal.component';
import { VideoProductionStoryboardTabComponent } from './components/plugins/video-production/video-production-storyboard-tab.component';
import { VideoProductionReviewTabComponent } from './components/plugins/video-production/video-production-review-tab.component';
import { MJVideoBadgeComponent } from './components/plugins/video-production/video-badge.component';
import { MJVideoFormatGlyphComponent } from './components/plugins/video-production/video-format-glyph.component';
import { MJVideoBeatStripComponent } from './components/plugins/video-production/video-beat-strip.component';

// Inline preview components (lightweight, rendered inside conversation message cards)
import { ImageArtifactPreviewComponent } from './components/previews/image-artifact-preview.component';
import { VideoArtifactPreviewComponent } from './components/previews/video-artifact-preview.component';
import { AudioArtifactPreviewComponent } from './components/previews/audio-artifact-preview.component';
import { VideoProductionArtifactPreviewComponent } from './components/previews/video-production-artifact-preview.component';
import { MediaProductionArtifactPreviewComponent } from './components/previews/media-production-artifact-preview.component';
import { MJGlobal } from '@memberjunction/global';
import { RegisterClientArtifactFileBytesLoader } from './services/artifact-file.service';
import { BaseArtifactViewerPluginComponent } from './components/base-artifact-viewer.component';
import { IArtifactViewerPluginPreviewStatics } from './interfaces/artifact-viewer-plugin.interface';

// Import artifact type plugin viewer component
import { ArtifactTypePluginViewerComponent } from './components/artifact-type-plugin-viewer.component';
import { ArtifactEmbedFrameComponent } from './components/artifact-embed-frame/artifact-embed-frame.component';
import { UniversalEmbedPickerComponent } from './components/universal-embed-picker/universal-embed-picker.component';
import { ArtifactVersionHistoryComponent } from './components/artifact-version-history.component';
import { LibraryTransferPanelComponent } from './components/office-transfer/library-transfer-panel.component';
import { ArtifactTransferDialogComponent } from './components/office-transfer/artifact-transfer-dialog.component';
import { ArtifactViewerPanelComponent } from './components/artifact-viewer-panel.component';
import { MJArtifactSlideoverComponent } from './components/mj-artifact-slideover/mj-artifact-slideover.component';
import { MJRecordDocsListComponent } from './components/mj-record-docs-list/mj-record-docs-list.component';
import { MJEmbeddedDocPanelComponent } from './components/mj-embedded-doc-panel/mj-embedded-doc-panel.component';
import { ArtifactRelatedPanelComponent } from './components/artifact-related-panel.component';
import { ArtifactMessageCardComponent } from './components/artifact-message-card.component';
import { ArtifactAgentPresenceBarComponent } from './components/presence/artifact-agent-presence-bar.component';
import { ArtifactAgentRegionIndicatorComponent } from './components/presence/artifact-agent-region-indicator.component';
import { ArtifactCommandPaletteComponent } from './components/plugins/artifact-command-palette.component';
import { MjContextMenuComponent } from './components/context-menu/mj-context-menu.component';

// Git-style Version History & Diff components (standalone)
import { ArtifactVersionCompareComponent } from './components/version-diff/artifact-version-compare.component';
import { GitDiffLinesViewComponent } from './components/version-diff/git-diff-lines-view.component';
import { DocsVersionDiffComponent } from './components/version-diff/docs-version-diff.component';
import { SlidesVersionDiffComponent } from './components/version-diff/slides-version-diff.component';
import { SpreadsheetVersionDiffComponent } from './components/version-diff/spreadsheet-version-diff.component';
import { ComponentVersionDiffComponent } from './components/version-diff/component-version-diff.component';
import { QueryVersionDiffComponent } from './components/version-diff/query-version-diff.component';

/**
 * Module for artifact viewer plugin system.
 * Provides components for viewing different types of artifacts (JSON, Code, Markdown, HTML, SVG, Components).
 *
 * Plugins are automatically registered via @RegisterClass decorator and can be instantiated
 * using MJGlobal.Instance.ClassFactory.CreateInstance('PluginClassName').
 */
@NgModule({
  declarations: [
    // Artifact type plugin viewer (loads appropriate plugin based on DriverClass)
    ArtifactTypePluginViewerComponent,
    ArtifactEmbedFrameComponent,
    UniversalEmbedPickerComponent,

    // Artifact viewer UI components
    ArtifactViewerPanelComponent,
    MJArtifactSlideoverComponent,
    MJRecordDocsListComponent,
    MJEmbeddedDocPanelComponent,
    ArtifactVersionHistoryComponent,
    ArtifactMessageCardComponent,
    MjContextMenuComponent,

    // Plugin components
    JsonArtifactViewerComponent,
    CodeArtifactViewerComponent,
    MarkdownArtifactViewerComponent,
    SlideDeckArtifactViewerComponent,
    SpreadsheetArtifactViewerComponent,
    DiagramArtifactViewerComponent,
    HtmlArtifactViewerComponent,
    SvgArtifactViewerComponent,
    EChartsArtifactViewerComponent,
    ComponentArtifactViewerComponent,
    DataArtifactViewerComponent,
    MLExperimentResultsViewerComponent,
    SaveQueryPanelComponent,
    VideoProductionViewerComponent,
    MediaStudioComponent,
    MediaStudioViewerComponent,

    // Custom tab components (used by plugins via dynamic component tabs)
    DataRequirementsViewerComponent,
    VideoProductionStoryboardTabComponent,
    VideoProductionReviewTabComponent,

    // File viewer toolbar and plugins
    FileArtifactToolbarComponent,
    PdfArtifactViewerComponent,
    XlsxArtifactViewerComponent,
    DocxArtifactViewerComponent,
    DocxPreviewComponent,
    XlsxPreviewComponent,
    ImageArtifactViewerComponent,
    VideoArtifactViewerComponent,
    AudioArtifactViewerComponent,

    // Inline preview components
    ImageArtifactPreviewComponent,
    VideoArtifactPreviewComponent,
    AudioArtifactPreviewComponent,
    VideoProductionArtifactPreviewComponent,
    MediaProductionArtifactPreviewComponent,
  ],
  imports: [
    ArtifactRelatedPanelComponent,
    LibraryTransferPanelComponent,
    ArtifactTransferDialogComponent,
    CommonModule,
    FormsModule,
    MJChartsModule,
    MarkdownModule,
    CodeEditorModule,
    ComposerModule,
    MJReactModule,
    MJNotificationsModule,
    QueryViewerModule,
    EntityViewerModule,
    SharedGenericModule,
    NgTreesModule,
    DiagramStudioComponent,
    BaseFormsModule,
    ComponentFeedbackPanelComponent,
    SaveAsListDialogComponent,
    MJMediaPlayerComponent,
    MJStorageMediaPlayerComponent,
    AgGridModule,
    MJEmptyStateComponent,
    MJAlertComponent,
    MJButtonDirective,
    MJMenuComponent,
    MJMenuItemComponent,
    MJMenuTriggerDirective,
    MJVideoBadgeComponent,
    MJVideoFormatGlyphComponent,
    MJVideoBeatStripComponent,
    MediaTTSSettingsComponent,
    MediaBrandKitPickerModalComponent,
    MediaPublishModalComponent,
    PublishArtifactToPageDialogComponent,
    ArtifactVersionCompareComponent,
    GitDiffLinesViewComponent,
    DocsVersionDiffComponent,
    SlideMiniatureModule,
    SlidesVersionDiffComponent,
    SpreadsheetVersionDiffComponent,
    ComponentVersionDiffComponent,
    QueryVersionDiffComponent,
    ArtifactAgentPresenceBarComponent,
    ArtifactAgentRegionIndicatorComponent,
    ArtifactCommandPaletteComponent,
    DiagramReviewComponent,
    DiagramImportComponent,
    DiagramCardHostComponent,
    DiagramDiffComponent,
  ],
  exports: [
    ArtifactRelatedPanelComponent,
    // Export artifact type plugin viewer
    ArtifactTypePluginViewerComponent,
    ArtifactEmbedFrameComponent,
    UniversalEmbedPickerComponent,

    // Export artifact viewer UI components
    ArtifactViewerPanelComponent,
    MJArtifactSlideoverComponent,
    MJRecordDocsListComponent,
    MJEmbeddedDocPanelComponent,
    ArtifactVersionHistoryComponent,
    ArtifactMessageCardComponent,
    MjContextMenuComponent,
    ArtifactAgentPresenceBarComponent,
    ArtifactAgentRegionIndicatorComponent,
    ArtifactCommandPaletteComponent,
    LibraryTransferPanelComponent,
    ArtifactTransferDialogComponent,
    ArtifactVersionCompareComponent,
    GitDiffLinesViewComponent,
    DocsVersionDiffComponent,
    SlidesVersionDiffComponent,
    SpreadsheetVersionDiffComponent,
    ComponentVersionDiffComponent,
    QueryVersionDiffComponent,

    // Export plugin components
    JsonArtifactViewerComponent,
    CodeArtifactViewerComponent,
    MarkdownArtifactViewerComponent,
    SlideDeckArtifactViewerComponent,
    SpreadsheetArtifactViewerComponent,
    DiagramArtifactViewerComponent,
    DiagramReviewComponent,
    DiagramImportComponent,
    DiagramCardHostComponent,
    DiagramDiffComponent,
    HtmlArtifactViewerComponent,
    SvgArtifactViewerComponent,
    EChartsArtifactViewerComponent,
    ComponentArtifactViewerComponent,
    DataArtifactViewerComponent,
    MLExperimentResultsViewerComponent,
    VideoProductionViewerComponent,
    MediaStudioComponent,
    MediaStudioViewerComponent,
    VideoProductionStoryboardTabComponent,
    VideoProductionReviewTabComponent,
    MJVideoBadgeComponent,
    MJVideoFormatGlyphComponent,
    MJVideoBeatStripComponent,
    MediaTTSSettingsComponent,
    MediaBrandKitPickerModalComponent,
    MediaPublishModalComponent,
    PublishArtifactToPageDialogComponent,

    // File viewer toolbar and plugins
    FileArtifactToolbarComponent,
    PdfArtifactViewerComponent,
    XlsxArtifactViewerComponent,
    DocxArtifactViewerComponent,
    DocxPreviewComponent,
    XlsxPreviewComponent,
    ImageArtifactViewerComponent,
    VideoArtifactViewerComponent,
    AudioArtifactViewerComponent,

    // Inline preview components
    ImageArtifactPreviewComponent,
    VideoArtifactPreviewComponent,
    AudioArtifactPreviewComponent,
    VideoProductionArtifactPreviewComponent,
    MediaProductionArtifactPreviewComponent,
  ],
  providers: [
    // Plugins are registered via @RegisterClass decorator on component classes, no providers needed
  ]
})
export class ArtifactsModule {
  constructor() {
    // Ensure plugin components are registered on module load by referencing their classes
    // The @RegisterClass decorator on each component handles the actual registration with MJGlobal
    [
      JsonArtifactViewerComponent,
      CodeArtifactViewerComponent,
      MarkdownArtifactViewerComponent,
      SlideDeckArtifactViewerComponent,
      SpreadsheetArtifactViewerComponent,
      DiagramArtifactViewerComponent,
      HtmlArtifactViewerComponent,
      SvgArtifactViewerComponent,
      ComponentArtifactViewerComponent,
      DataArtifactViewerComponent,
      MLExperimentResultsViewerComponent,
      PdfArtifactViewerComponent,
      XlsxArtifactViewerComponent,
      DocxArtifactViewerComponent,
      ImageArtifactViewerComponent,
      VideoArtifactViewerComponent,
      AudioArtifactViewerComponent,
      VideoProductionViewerComponent,
      MediaStudioViewerComponent,
      VideoProductionStoryboardTabComponent,
      VideoProductionReviewTabComponent,
      // Preview components are referenced via plugins' previewComponentType — list them here too
      // so the bundler can't tree-shake the dynamically-rendered preview classes.
      ImageArtifactPreviewComponent,
      VideoArtifactPreviewComponent,
      AudioArtifactPreviewComponent,
      VideoProductionArtifactPreviewComponent,
      MediaProductionArtifactPreviewComponent,
    ];

    // Ensure the client-side file-bytes loader is wired before live blocks inspect File-backed embeds
    RegisterClientArtifactFileBytesLoader();

    // Registration-time guard: every registered artifact-viewer plugin must expose at least one of
    // componentType / previewComponentType. `componentType` is required by the interface (so this is
    // trivially satisfied today); the guard protects against future loosening of that invariant.
    ArtifactsModule.warnOnPluginsWithoutRenderTarget();

    // No React runtime preload here: Angular constructs this module eagerly in every app whose
    // import graph reaches it (#4802). The component viewer initializes the runtime on demand;
    // hosts that want a warm cache call AngularAdapterService.Preload() themselves.
  }

  /**
   * Logs a warning for any registered artifact-viewer plugin that has NO render target at all —
   * i.e. neither an implicit full viewer (the registered SubClass itself, which is the
   * `componentType`) nor an explicit `previewComponentType`. Today every registration is an
   * Angular component class, so the SubClass is always present and this never fires; the guard
   * exists to catch regressions if the render-target invariant is ever loosened.
   */
  private static warnOnPluginsWithoutRenderTarget(): void {
    const registrations = MJGlobal.Instance.ClassFactory.GetAllRegistrations(BaseArtifactViewerPluginComponent);
    for (const reg of registrations) {
      const subClass = reg.SubClass as
        | (Type<BaseArtifactViewerPluginComponent> & IArtifactViewerPluginPreviewStatics)
        | undefined;
      const hasFullViewer = !!subClass; // the registered class IS the componentType
      // Read the STATIC preview contract off the constructor — never instantiate (these are Angular
      // components with DI constructors; a bare `new` outside an injection context throws).
      const hasPreview = !!subClass?.PreviewComponentType;
      if (!hasFullViewer && !hasPreview) {
        console.warn(
          `ArtifactsModule: viewer plugin "${reg.Key}" has neither a componentType nor a previewComponentType — it can render nothing.`,
        );
      }
    }
  }
}
