---
"@memberjunction/core": minor
"@memberjunction/integration-test-suite": minor
"@memberjunction/video-studio": minor
"@memberjunction/video-studio-render-worker": minor
---

Harden Video Studio end-to-end render reliability: reserve AAC true-peak headroom during loudnorm normalization for un-narrated/hot SFX mixes, inject exact deliverable `targetFormatSpecs` into the Motion Engineer prompt template, convert `GEOMETRY_MISMATCH` lint check errors into repairable lint-fix issues carrying exact root attribute hints, and configure an in-memory storage account fixture in `video-studio-live-smoke` when no active file storage account is configured.
