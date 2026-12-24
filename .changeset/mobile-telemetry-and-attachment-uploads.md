---
"@memberjunction/mobile-app": patch
"@memberjunction/server": patch
---

Add concrete, PII-redacting crash telemetry sinks (`HttpTelemetrySink` and `MjApiTelemetrySink` with bounded retry ring-buffers) wired at app boot and auth lifecycle, add `AttachmentUploadResolver` on MJServer providing a narrowly scoped server-side upload path for `UI`-role users, wire `AttachmentUploadService` with progress and cancel UI into the mobile chat send path, and harden `native-brand-release.yml` preflight checks while preserving `dry_run: true` by default.
