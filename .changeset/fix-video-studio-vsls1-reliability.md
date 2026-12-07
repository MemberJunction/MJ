---
"@memberjunction/core": minor
"@memberjunction/integration-test-suite": minor
"@memberjunction/video-studio": minor
"@memberjunction/video-studio-core": minor
"@memberjunction/video-studio-render-worker": minor
---

Harden Video Studio end-to-end render reliability: subtract 1.0 dB of AAC true-peak headroom during loudnorm normalization (clamped at loudnorm's -9 dBTP lower bound, delivering -2.5 dBTP at the default -1.5 dBTP setting across all normalized renders so encoded AAC stays below -1.0 dBTP), recover target integrated loudness on planned mixes via lookahead peak-limiting pre-gain when quiet beds with sparse loud SFX fall below tolerance in loudnorm dynamic mode (keeping whichever mux lands closer to target and recording recovery telemetry on `RenderAudioReport.LoudnessRecovery`), inject exact deliverable `targetFormatSpecs` into the Motion Engineer prompt template, convert `GEOMETRY_MISMATCH` lint check errors into repairable lint-fix issues using unified `VideoStudioSettings` quality/fps fallback, and configure a logged, provider-scoped in-memory storage account fixture with guaranteed `finally` restoration in `video-studio-live-smoke` and `video-studio-production`.
