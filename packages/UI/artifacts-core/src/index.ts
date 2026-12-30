/**
 * Pure L0 public entry point for `@memberjunction/artifacts-core`.
 * Zero framework, zero DOM, zero MemberJunction runtime dependencies.
 * For DOMPurify HTML/SVG sandboxing, sandboxed preview/print helpers, and DOM context-menu
 * event/touch utilities, import `@memberjunction/artifacts-core/dom`.
 */

export * from './common/uuid.js';
export * from './common/embed-policy.js';
export * from './media/prepared-media-playback.js';
export * from './common/chart-number.js';
export * from './common/global-store.js';
export * from './diff/line-diff.js';
export * from './docs/document-design-presets.js';
export * from './docs/document-blocks.js';
export * from './docs/document-binding.js';
export * from './docs/document-inline-artifact.js';
export * from './docs/document-whiteboard.js';
export * from './docs/document-tokenizer.js';
export * from './docs/snapshot-comparison.js';
export * from './docs/docx-ooxml.util.js';
export * from './docs/artifact-suggestion-normalizer.util.js';
export * from './docs/doc-record-link.util.js';
export * from './brand/brand-kit-theme.js';
export * from './office/office-round-trip-types.js';
export * from './office/office-zip-util.js';
export * from './office/xlsx-comment-sync-adapter.js';
export * from './office/pptx-patch-adapter.js';
export * from './office/docx-open-xml-adapter.js';
export * from './office/odf-open-document-adapter.js';
export * from './diagram/archive-adapter.js';
export * from './diagram/capabilities.js';
export * from './diagram/project-for-freeze.js';
export * from './diagram/scene-fallback-png.js';
export * from './diagram/pptx-vector-embed.js';
export * from './diagram/card-spec.js';
export * from './diagram/review.js';
export * from './diagram/brand-adapter.js';
export * from './sheets/spreadsheet-host-adapter.js';
export * from './sheets/spreadsheet-financial-stats.js';
export * from './sheets/spreadsheet-engine.js';
export * from './sheets/spreadsheet-synthesis.js';
export * from './sheets/spreadsheet-formula-pointing.helper.js';
export * from './slides/slide-deck-host-adapter.js';
export * from './slides/slide-deck-pptx-engine.js';
export * from './slides/slide-geometry.js';
export * from './slides/slide-density.js';
export * from './slides/slide-chart-model.js';
export { RenderSlideChartHtml } from './slides/slide-scene-data.js';
export * from './slides/slide-scene-renderer.js';
export * from './slides/slide-visual-tokens.js';
export * from './slides/slide-markdown.js';
export * from './slides/slide-deck-engine.js';
export * from './collab/collab-types.js';
export * from './collab/collab-helpers.js';
export * from './collab/diagram-crdt-codec.js';
export * from './collab/diagram-presence.js';
export * from './collab/yjs-crdt-codec.js';
export * from './context-menus/context-menu.types.js';
export * from './context-menus/context-menu-position.util.js';
export * from './context-menus/docs-context-menu.helper.js';
export * from './context-menus/sheets-context-menu.helper.js';
export * from './context-menus/slides-context-menu.helper.js';
export * from './diff/artifact-version-diff.engine.js';
export * from './export/document-export.util.js';
export * from './export/slide-deck-export.util.js';
export * from './export/slide-export-preparation.js';
export { SlideBlockOccurrenceKey, ResolveSlideBlockOptions, MapSlideRegionBlocks, IndexSlideBlockOccurrences, GetSlideRegionBlocks, SlideBlockResult } from './slides/slide-block-occurrences.js';
export * from './slides/slide-overflow.js';
export * from './slides/slide-json-input.js';
export * from './media/media-order-key.js';
export * from './media/media-project-spec.js';
export * from './media/media-timeline.js';
export * from './media/media-validator.js';
export * from './media/media-anchors.js';
export * from './media/brand-kit-policy.js';
export * from './media/tts-catalog.js';
export {
  DIAGRAM_HANDLE_PINS_MAP,
  DIAGRAM_HANDLE_BADGES_MAP,
  HasStructuredDiagram,
  PopulateDiagramCrdt as PopulateErdLiveDiagramCrdt,
  ReadDiagramFromCrdt as ReadErdLiveDiagramFromCrdt,
  ReconstructDiagramJsonFromCrdt as ReconstructErdLiveDiagramJsonFromCrdt,
  ValidateDiagramCrdt as ValidateErdLiveDiagramCrdt,
  ApplyDiagramOperationsToCrdt as ApplyErdLiveDiagramOperationsToCrdt,
  ComputeDiagramContentChanges as ComputeErdLiveDiagramContentChanges,
} from './diagram/diagram-crdt-codec.js';
export {
  MAX_FROZEN_DIAGRAM_CHARS,
  MAX_FROZEN_DIAGRAM_UTF8_BYTES,
  FROZEN_DIAGRAM_RESTRICTED_CARD_LABEL,
  type FrozenDiagramIdentity,
  type FrozenDiagramScenePayload,
  ProjectDiagramForFreeze as ProjectDiagramSceneForFreeze,
  ValidateFrozenDiagramScenePayload,
  ProjectDiagramJsonForFreeze,
} from './diagram/diagram-freeze-projection.js';
export * from './media/media-player-types.js';
export * from './media/media-player-state.js';
export * from './media/media-studio-state.js';
