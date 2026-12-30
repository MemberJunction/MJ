/*
 * Public API Surface of @memberjunction/ng-artifacts
 */

// Module
export * from './lib/artifacts.module';

export * from './lib/components/publish-artifact-to-page/publish-artifact-to-page-dialog.component';

// Services
export * from './lib/services/artifact-page-publish.service';
export * from './lib/services/artifact-icon.service';
export * from './lib/services/artifact-file.service';
export * from './lib/services/analyze-artifact.service';
export * from './lib/services/interactive-form-apply.service';
export * from './lib/services/artifact-preview-resolver.service';
export * from './lib/services/document-collaboration.service';
export * from './lib/services/document-import-export.service';
export * from './lib/services/slide-deck-export.service';
export * from './lib/services/artifact-version-diff.service';
export * from './lib/services/artifact-ai-assistant-bridge';
export * from './lib/services/live-sheet-client-tool.helper';
export * from './lib/services/artifact-link-trigger.provider';
export * from './lib/services/mj-artifact-slideover.service';
export * from './lib/services/diagram-card.service';
export * from './lib/services/diagram-session';

// Interfaces
export * from './lib/interfaces/artifact-viewer-plugin.interface';

// Related-documents widget (semantic graph links, backlinks, shared concepts)
export * from './lib/components/artifact-related-panel.component';

// Base component
export * from './lib/components/base-artifact-viewer.component';

// Inline preview base + components
export * from './lib/components/previews/base-artifact-preview.component';
export * from './lib/components/previews/image-artifact-preview.component';
export * from './lib/components/previews/video-artifact-preview.component';
export * from './lib/components/previews/audio-artifact-preview.component';

// Snapshot helpers (pure functions for creating DataSnapshots from artifact content)
export * from './lib/snapshot-helpers';
export { ComputeLineDiff, type LineDiffLine, type LineDiffResult } from './lib/utils/line-diff';
export * from './lib/utils/artifact-comment-sync.util';
export * from './lib/utils/artifact-suggestion-normalizer.util';
export * from './lib/utils/doc-record-link.util';
export * from './lib/utils/frozen-snapshot-verification.util';
export * from './lib/utils/component-run-consent.util';
export {
  CaptureRenderedElementThumbnail,
  CaptureThumbnailForDriverIfAllowed,
  SerializeSvgToDataUrl,
  type CaptureRenderedThumbnailOptions,
} from './lib/utils/artifact-dom-capture';

// Artifact type plugin viewer (loads appropriate plugin based on DriverClass)
export * from './lib/components/artifact-type-plugin-viewer.component';
export * from './lib/components/artifact-embed-frame/artifact-embed-frame.component';
export * from './lib/components/universal-embed-picker/universal-embed-picker.component';

// Artifact viewer UI components
export * from './lib/components/artifact-viewer-panel.component';
export * from './lib/components/mj-artifact-slideover/mj-artifact-slideover.component';
export * from './lib/components/mj-record-docs-list/mj-record-docs-list.component';
export * from './lib/components/mj-embedded-doc-panel/mj-embedded-doc-panel.component';
export * from './lib/components/artifact-version-history.component';
export * from './lib/components/office-transfer/office-transfer.types';
export * from './lib/components/office-transfer/library-transfer-panel.component';
export * from './lib/components/office-transfer/artifact-transfer-dialog.component';
export * from './lib/components/artifact-message-card.component';
export * from './lib/components/context-menu/context-menu.types';
export * from './lib/components/context-menu/context-menu-position.util';
export * from './lib/components/context-menu/mj-context-menu.component';
export * from './lib/components/version-diff/artifact-version-compare.component';
export * from './lib/components/version-diff/git-diff-lines-view.component';
export * from './lib/components/version-diff/docs-version-diff.component';
export * from './lib/components/version-diff/slides-version-diff.component';
export * from './lib/components/version-diff/spreadsheet-version-diff.component';
export * from './lib/components/version-diff/component-version-diff.component';
export * from './lib/components/version-diff/query-version-diff.component';

// Plugin components
export * from './lib/components/plugins/json-artifact-viewer.component';
export * from './lib/components/plugins/code-artifact-viewer.component';
export * from './lib/components/plugins/markdown-artifact-viewer.component';
export * from './lib/components/plugins/slide-deck-artifact-viewer.component';
export * from './lib/components/plugins/spreadsheet-artifact-viewer.component';
export * from './lib/components/plugins/diagram-artifact-viewer.component';
export * from './lib/components/diagram/diagram-review.component';
export * from './lib/components/diagram/diagram-review-utils';
export * from './lib/components/diagram/diagram-import.component';
export * from './lib/components/diagram/diagram-card-host.component';
export * from './lib/components/diagram/diagram-diff.component';
export * from './lib/components/plugins/html-artifact-viewer.component';
export * from './lib/components/plugins/svg-artifact-viewer.component';
export * from './lib/components/plugins/echarts-artifact-viewer.component';
export * from './lib/components/plugins/component-artifact-viewer.component';
export * from './lib/components/plugins/data-artifact-viewer.component';
export * from './lib/components/plugins/ml-experiment-results-viewer.component';
export * from './lib/components/plugins/component-feedback-panel/component-feedback-panel.component';

// File viewer toolbar and plugins
export * from './lib/components/file-artifact-toolbar.component';
export * from './lib/components/plugins/pdf-artifact-viewer.component';
export * from './lib/components/plugins/xlsx-artifact-viewer.component';
export * from './lib/components/plugins/docx-artifact-viewer.component';

// Shared Office previews: Explorer's one Word renderer and one spreadsheet renderer, used by the plugins above and by the Files form
export * from './lib/components/previews/docx-preview.component';
export * from './lib/components/previews/xlsx-preview.component';
export * from './lib/components/previews/office-preview.logic';
export * from './lib/components/plugins/image-artifact-viewer.component';
export * from './lib/components/plugins/video-artifact-viewer.component';
export * from './lib/components/plugins/audio-artifact-viewer.component';
export * from './lib/components/previews/video-production-artifact-preview.component';
export * from './lib/components/previews/media-production-artifact-preview.component';
export * from './lib/components/plugins/media-studio/media-studio.types';
export * from './lib/components/plugins/media-studio/media-studio-publish.service';
export * from './lib/components/plugins/media-studio/media-tts-settings.component';
export * from './lib/components/plugins/media-studio/media-brand-kit-picker-modal.component';
export * from './lib/components/plugins/media-studio/media-publish-modal.component';
export * from './lib/components/plugins/media-studio/media-studio.component';
export * from './lib/components/plugins/media-studio/media-studio-viewer-plugin.component';
export * from './lib/components/plugins/video-production/video-production-markdown';
export * from './lib/components/plugins/video-production/video-time-format';
export * from './lib/components/plugins/video-production/video-status-badge';
export * from './lib/components/plugins/video-production/video-badge.component';
export * from './lib/components/plugins/video-production/video-format-glyph.component';
export * from './lib/components/plugins/video-production/video-beat-strip.component';
export * from './lib/components/plugins/video-production/video-production-storyboard-tab.component';
export * from './lib/components/plugins/video-production/video-production-review-tab.component';
export * from './lib/components/plugins/video-production/video-production-viewer.component';
export * from './lib/components/presence/artifact-agent-presence-bar.component';
export * from './lib/components/presence/artifact-agent-region-indicator.component';
export * from './lib/components/plugins/artifact-command-palette.component';
export {
  SanitizeHtmlForSandboxedFrame,
  SanitizeSvgForSandboxedFrame,
  BuildSandboxedHtmlDocument,
  OpenHtmlInSandboxedWindow,
  PrintHtmlInSandboxedIframe,
} from './lib/utils/html-sandbox.util';


export * from './lib/components/slides/slide-miniature.component';
export * from './lib/components/plugins/diagram-artifact-viewer.component';
export * from './lib/utils/editable-diagram-library.util';
