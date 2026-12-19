---
"@memberjunction/integration-engine": patch
---

Clamp future `Timestamp` pull watermarks to the entity map's sync start time when they exceed current wall-clock time by more than 5 minutes (`DEFAULT_FUTURE_WATERMARK_TOLERANCE_MS`), preserving explicit numeric UTC offsets and emitting a `WATERMARK_FUTURE_CLAMPED` warning once per object. Also parses zoneless ISO timestamps as UTC consistently across `ClampFutureWatermark`, `SubtractWatermarkSeconds`, and full-sync watermark comparisons, and anchors full-sync and empty-fetch fallback watermarks to the map's sync start time.

Note for operators: if `WATERMARK_FUTURE_CLAMPED` fires on a stored watermark on the first run after upgrading, clamping stops further skipping going forward, but rows modified while the watermark was previously in the future were skipped and require a full sync to recover.
