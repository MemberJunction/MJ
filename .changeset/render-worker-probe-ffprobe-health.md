---
"@memberjunction/video-studio-render-worker": patch
---

Probe `ffprobe` via `resolveFfprobeBinary()` and `probeBinaryFirstLine(ffprobeBin, ['-version'])` inside `HyperFramesRenderBackend.Health()` so preflight health checks fail fast with an `ffprobe check failed:` diagnostic when `ffprobe` is missing or broken instead of letting callers spend LLM tokens before failing post-render.
