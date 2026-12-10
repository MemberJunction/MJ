---
"@memberjunction/ai": patch
"@memberjunction/ai-gemini": patch
"@memberjunction/document-parsing": patch
"@memberjunction/record-set-processor-base": patch
"@memberjunction/record-set-processor": patch
"@memberjunction/work-queue-engine": patch
"@memberjunction/content-pipeline": patch
---

Implement MemberJunction framework-side Content Pipeline and Work Queue substrate fixes:

- **RecordSetProcessor & Work Queue bridge (`S0`–`S2`, `S4`–`S6`, `N4`):** Enforce `MaxRecords` before calling `IRecordSetSource.NextBatch`, forward per-record `Signal`/`Attempt`/`MaxAttempts`/`DeliveryID`/`ReportProgress` and `IRecordSetSource.Close()`, add a `'Queue'` scope registry seam on `RecordProcessorRegistry` and `RecordProcessExecutor`, and implement `QueueRecordSetSource`, `QueueAwareProcessRunTracker`, and `RegisterQueueScope()` in `@memberjunction/work-queue-engine`.
- **Multimodal duration caps, windowing, and clip slicing (`W1`):** Add `MaxVideoDurationSeconds` / `MaxAudioDurationSeconds` to `FileCapabilities` (`GeminiEmbedding`: 120s / 80s), probe and window textless audio/video via `FixedWindowSegmenter` (and clamp `TranscriptSegmenter` `MaxChapterMs`) in `SegmentStage`, and slice `[StartMs, EndMs]` clips (with per-`Finalize` byte caching and capability-gated text fallback) in `EmbedStage`.
- **Item title in embedded text (`W3`):** Include the owning item's title in `EmbedStage.textFor()`, deduplicated against `Decorator` and `SegmentTitle`.
- **Additional extractors (`N5`):** Add OOXML `.pptx` and legacy OLE2 `.doc` / `.ppt` support in `@memberjunction/document-parsing`, extend `WordExtractor` (`docx`, `doc`), and register `PresentationExtractor` (`pptx`, `ppt`) and `XmlExtractor` (`xml` — JATS, NISO BITS, and generic XML fallback).
- **Pipeline stage & committer fixes (`#9`, `#10`, `#11`):** Promote `DiscoverStage.ResolveWalkSource` to `protected`, persist children and sweep orphans in `PipelineProcessor.finalizeBatch()`, propagate `FailureKind` and final-attempt `Failed` commits in `PipelineProcessor`, and set downstream statuses to `Pending` on first extraction in `WorkingRecordCommitter` when `SegmentationStatus` is null.
