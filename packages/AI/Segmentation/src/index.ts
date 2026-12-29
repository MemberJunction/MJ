/**
 * @memberjunction/ai-segmentation
 *
 * Pluggable content segmentation for RAG ingestion. Importing this package
 * registers every built-in segmenter with the MJ class factory, so
 * `BaseSegmenter.Resolve(key)` works for any of them.
 */
export * from './generic/Segmentation.types';
export * from './generic/BaseSegmenter';
export * from './generic/CaptionCueParser';
export * from './generic/StructuralTextSegmenter';
export * from './generic/SemanticTextSegmenter';
export * from './generic/TranscriptSegmenter';
export * from './generic/FixedWindowSegmenter';
export * from './generic/AdaptiveBoundarySegmenter';
export * from './generic/PagedContentSegmenter';
export * from './generic/BaseContentCleaner';
export * from './generic/HtmlContentCleaner';
export * from './generic/AutoHtmlContentCleaner';
export * from './generic/PlainTextContentCleaner';
export * from './generic/SegmentationResolver';
export * from './generic/PageBreaks';

/**
 * Load-prevention export.
 *
 * Modern bundlers (ESBuild, Vite) tree-shake classes that are only ever instantiated
 * dynamically through MJ's `ClassFactory` — which is exactly how segmenters and cleaners
 * are resolved. If a built-in is dropped from the bundle, `Resolve()` returns null and the
 * resolver silently degrades to its fallback: content still gets cleaned and chunked, just
 * by the wrong strategy, with no error to show for it.
 *
 * Call this no-op from the consuming application's bootstrap to force a static reference
 * so the `@RegisterClass`-decorated segmenters are retained.
 */
export function LoadContentSegmenters(): void {
    // Intentionally empty — importing this module is what fires the @RegisterClass
    // decorators; this function exists purely as a static import target.
}
