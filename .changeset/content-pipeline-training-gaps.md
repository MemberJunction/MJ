---
"@memberjunction/ai": patch
"@memberjunction/ai-gemini": patch
"@memberjunction/document-parsing": patch
"@memberjunction/record-set-processor-base": patch
"@memberjunction/record-set-processor": patch
"@memberjunction/work-queue-engine": patch
"@memberjunction/content-pipeline": patch
"@memberjunction/server-bootstrap": patch
---

Implement MemberJunction framework-side Content Pipeline and Work Queue substrate fixes:

- **RecordSetProcessor & Work Queue bridge (`S0`–`S2`, `S4`–`S6`, `N4`):** Enforce `MaxRecords` before calling `IRecordSetSource.NextBatch`, forward per-record `Signal`/`Attempt`/`MaxAttempts`/`DeliveryID`/`ReportProgress` and `IRecordSetSource.Close()`, add an open scope registry seam on `RecordProcessorRegistry` and `RecordProcessExecutor` (with `MaxRecords` on `RunRecordProcessOptions`), and implement `QueueRecordSetSource`, `QueueAwareProcessRunTracker`, and `RegisterQueueScope()` in `@memberjunction/work-queue-engine`.
- **Multimodal duration caps, streaming clip slicing, and model-aware fallback (`W1`):** Add `MaxVideoDurationSeconds` / `MaxAudioDurationSeconds` to `FileCapabilities` and optional `modelName` support on `BaseEmbeddings.GetFileCapabilities(modelName?)` (`GeminiEmbedding`: 120s / 80s for `gemini-embedding-2*`, text-only `null` for `gemini-embedding-001` / `text-embedding-004`); add `ContentMediaLoader.DownloadFileToTempFile()` and pluggable `BaseMediaClipProcessor` / `FfmpegMediaClipProcessor`; probe and window textless audio/video via `FixedWindowSegmenter` (and clamp `TranscriptSegmenter` `MaxChapterMs`) in `SegmentStage`; slice `[StartMs, EndMs]` clips from a single per-`Finalize` temp file with inline byte clamping and capability-gated text fallback in `EmbedStage`.
- **Item title in embedded text (`W3`):** Include the owning item's title in `protected EmbedStage.FormatEmbedText()`, deduplicated on whole-phrase boundaries against `Decorator` and `SegmentTitle`.
- **Additional extractors (`N5`):** Add OOXML `.pptx` (with `.rels` notes mapping and ZIP-bomb inflate cap) and legacy OLE2 `.doc` / `.ppt` support in `@memberjunction/document-parsing`, extend `WordExtractor` (`docx`, `doc`), register `PresentationExtractor` (`pptx`, `ppt`) and `XmlExtractor` (`xml` — JATS, NISO BITS, and generic XML fallback with `protected` extension points), and update `@memberjunction/server-bootstrap`'s class registration manifest.
- **Pipeline stage & committer fixes (`#9`, `#10`, `#11`):** Promote `DiscoverStage.ResolveWalkSource` to `protected`, persist children and sweep orphans in `PipelineProcessor.finalizeBatch()`, thread per-record queue context through `ProcessBatch` and `finalizeBatch`, propagate `FailureKind` and final-attempt `Failed` commits in `PipelineProcessor`, and set downstream statuses to `Pending` on first extraction in `WorkingRecordCommitter` only when all downstream statuses are null.
