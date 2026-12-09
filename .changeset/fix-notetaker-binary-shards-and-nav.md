---
"@memberjunction/core": minor
"@memberjunction/ai-agents": minor
---

Fix `Notetaker.FinalizeAndTranscribe` to pass `IncludeBinaryFields: true` when loading `MJ: Notetaker Recording Shards` (guarding missing shard `Data` payloads with a descriptive error and logging server-side stack traces in `mapNotetakerError`), and remove the grid-only `Templates` nav item from the `Notetaker` application metadata.
