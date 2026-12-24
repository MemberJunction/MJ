---
"@memberjunction/mobile-app": patch
---

Add concrete, PII-redacting crash telemetry sinks (`HttpTelemetrySink` and `MjApiTelemetrySink` with bounded retry ring-buffers), add `AttachmentUploadService` for signed-URL and MJAPI proxy non-inline attachment uploads with MIME/size validation, progress callbacks, and cancellation, and harden `native-brand-release.yml` preflight checks while preserving `dry_run: true` by default.
