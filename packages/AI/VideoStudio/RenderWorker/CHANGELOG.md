# @memberjunction/video-studio-render-worker

## 6.3.0-edge.9

### Patch Changes

- 0fc1764: Add per-production configurable TTS model, vendor, voice, Brand Kit inheritance, and provider-capability-aware audio settings to Media Studio driven live by active TTS models in `MJ: AI Models`, with full L0/L1 Vanilla DOM, React 19 L1R/L2R (`@memberjunction/artifacts-react`), Angular L3A (`<mj-media-tts-settings>`), `GeminiAudioGenerator`, OpenAI TTS voice/instruction improvements, and `MediaStudio.GetTTSCatalog` / `MediaStudio.PreviewTTSVoice` Remote Operations.
- 12d5647: Fix the RenderWorker Docker image build. It now copies and builds `@memberjunction/workflow-studio-core`, which `@memberjunction/artifacts-core` depends on.
- Updated dependencies [0fc1764]
  - @memberjunction/video-studio-core@6.3.0-edge.9

## 6.3.0-edge.8

### Minor Changes

- 5ff32e5: Introduce the unified **MJ Media** artifact pillar (`JSON → Media → { Image Production, Video Production, Audio Production }`) and generic `MJ: Artifact Renditions` schema across SQL Server, PostgreSQL, core/AI engines, agent tools, and Angular Explorer UI:
  - **Schema, Migrations & Security**: Add `MJ: Artifact Renditions` (`__mj.ArtifactRendition`) with deterministic SQL Server and PostgreSQL migrations, direct `FileID` FK to `MJ: Files` (zero base64 in SQL), unique `(SourceArtifactVersionID, RecipeKey, InputDigest)`, `MJ: File Entity Record Links` sidecars, dual-platform RLS coverage (`UI: Accessible Artifact Renditions` & `UI: Accessible Files`), `Conversation.AnchorType` support for `ImageRegion` and `TimelineRange`, and fail-closed Restricted-Data Entitlement Guards across entity servers and `MediaStreamHandler` (16 MiB chunk cap + 60s entitlement re-check).
  - **Unified Media Core, Yjs CRDT & Brand Kit Policy**: Add `MediaProjectSpec` (Image, Video, Audio), fractional lexicographic `OrderKey` ordering, unified `ComputeMediaMasterTimeline` (`ImportedTiming` resolution), strict 512 KiB / zero-base64 / zero-HTML Yjs CRDT codec and native `ArtifactCollaborationServer` rooms, `TimelineRange`/`ImageRegion` anchored `@Agent` comments & Suggesting View normalization, 0/1/N/pinned Brand Kit policy with WCAG AA fallback, and lossless bidirectional `VideoGenerationSpec` 1.0 compatibility adapters.
  - **Engines, Frontier Agents & Tools**: Add per-beat slotted `MJVideo.OnFrame(t)` hydration + zero-LLM typed slot editing, deterministic fast-path `CompileScene` templates, SHA-256 narration stem caching, standalone FFmpeg `AudioBriefingRenderer` (zero Chromium, 900s cap), `ImageProductionEngine` wrapping `AIImageGenerationRunner` with direct `MJ: Files` & `MJ: Artifact Renditions` storage, `MediaToolLibrary` (`@RegisterClass`), `ArtifactSynthesisEngine` `image | video | audio` synthesis targets, realtime `ArtifactWorkspaceChannelServer` Media support, and declarative `Media Producer` AI skill metadata.
  - **Media Studio UI, Docs Suite Interop & Tests**: Add L2 `<mj-media-studio>` & `MediaStudioViewerPlugin` (Image/Video/Audio studios, multi-variant gallery/compare, Brand Kit picker, region/timeline `@Agent` comments, Suggesting View banner, governed 1-click Publish modal), converge Video Studio Explorer dashboard onto `<mj-media-studio>`, add Library preview cards & creation starters, wire playable inline Media embeds in MJ Docs & MJ Slides, extend `ArtifactNavigationAnchor`, add `IT260` Media Artifact Suite integration test bundle, and refresh all server and Angular bootstrap class-registration manifests.

### Patch Changes

- 5aa8af4: Probe `ffprobe` via `resolveFfprobeBinary()` and `probeBinaryFirstLine(ffprobeBin, ['-version'])` inside `HyperFramesRenderBackend.Health()` so preflight health checks fail fast with an `ffprobe check failed:` diagnostic when `ffprobe` is missing or broken instead of letting callers spend LLM tokens before failing post-render.
- Updated dependencies [5ff32e5]
  - @memberjunction/video-studio-core@6.3.0-edge.8

## 6.3.0-edge.7

### Patch Changes

- @memberjunction/video-studio-core@6.3.0-edge.7

## 6.3.0-edge.6

### Patch Changes

- @memberjunction/video-studio-core@6.3.0-edge.6

## 6.3.0-edge.5

### Patch Changes

- @memberjunction/video-studio-core@6.3.0-edge.5

## 6.3.0-edge.4

### Minor Changes

- 2e2c80e: Harden Video Studio end-to-end render reliability: subtract 1.0 dB of AAC true-peak headroom during loudnorm normalization (clamped at loudnorm's -9 dBTP lower bound, delivering -2.5 dBTP at the default -1.5 dBTP setting across all normalized renders so encoded AAC stays below -1.0 dBTP), recover target integrated loudness on planned mixes via lookahead peak-limiting pre-gain when quiet beds with sparse loud SFX fall below tolerance in loudnorm dynamic mode (keeping whichever mux lands closer to target and recording recovery telemetry on `RenderAudioReport.LoudnessRecovery`), inject exact deliverable `targetFormatSpecs` into the Motion Engineer prompt template, convert `GEOMETRY_MISMATCH` lint check errors into repairable lint-fix issues using unified `VideoStudioSettings` quality/fps fallback, and configure a logged, provider-scoped in-memory storage account fixture with guaranteed `finally` restoration in `video-studio-live-smoke` and `video-studio-production`.

### Patch Changes

- Updated dependencies [2e2c80e]
  - @memberjunction/video-studio-core@6.3.0-edge.4

## 6.3.0-edge.3

### Patch Changes

- @memberjunction/video-studio-core@6.3.0-edge.3

## 6.3.0-edge.2

### Patch Changes

- 3f239f5: Find installed `@hyperframes/*` packages through Node's lookup folders, so the render worker health check no longer reports them missing on npm (hoisted) installs.
- be7f58e: Execute the Video Studio post-release hardening workstreams (`plans/video-studio-hardening.md`): add shared real-render test gates (`VIDEO_STUDIO_RENDER_TESTS_REQUIRED=1`) and CI workflow (`.github/workflows/video-studio-render.yml`, WS1); fix `PayloadManager` dotted/bracketed keys and empty-array upstream merges, update `JSONValidator.CleanValidationSyntax` and `AIPromptRunner` so colon-bearing keys like `16:9` and unrecognized `:rule` suffixes stay intact (#4827), and remove all `INTERIM` workarounds across Video Studio including unused `RestoreStrippedFormatKeys` (WS2); record Consult & Handoff ownership and independent review findings (WS3); unify stage-name normalization in `gates.ts` and decompose long orchestrator methods in `VideoStudioAgent` (WS4); add the orchestrator Loop vs code-led decision record (WS5); and record shipped scope in `plans/video-studio.md` §15 (WS6-2).
- Updated dependencies [be7f58e]
  - @memberjunction/video-studio-core@6.3.0-edge.2

## 6.3.0-edge.1

### Minor Changes

- 05100bd: Video Studio audio and timing: the render worker now builds the soundtrack from a mix plan (music ducked about -7.5 dB under every narration line, honoring `MusicDuck`/`MusicSwell` cues), normalizes loudness with two-pass `loudnorm` (-14 LUFS, -1.5 dBTP, LRA 11, configurable), and runs deterministic audio checks before the critic (loudness, true peak, clipping, narration-to-music ratio, unexplained pauses inside a narration line, missing audio). Adds opt-in procedural audio (synthesized Whoosh/Click/Tick/Impact/Chime/Riser effects and a synthesized music bed, disclosed as synthesized), brand-kit pronunciation rules plus built-in defaults (`A.I.` → `AI`) applied before TTS with captions unchanged, word-anchored composition timing via `mj/narration-cues.js` and `window.mjCue`, per-line `PauseBeforeSeconds`/`PauseAfterSeconds`, and configurable parallel HyperFrames capture workers (`videoStudio.render.workers`, `VIDEO_STUDIO_RENDER_WORKERS`).

### Patch Changes

- Updated dependencies [05100bd]
  - @memberjunction/video-studio-core@6.3.0-edge.1

## 6.3.0-edge.0

### Patch Changes

- de3d6f9: Tests: raise the wall-clock ceiling on the "pathological 50,000-character input" checks from 200 ms to 2000 ms. They guard against quadratic/backtracking scans, not machine speed; one failed the v6.3.0-edge.0 publish gate at 211 ms on a CI runner.
- Updated dependencies [de3d6f9]
  - @memberjunction/video-studio-core@6.3.0-edge.0

## 6.2.0

### Minor Changes

- b0b2cc9: Add Video Studio (`@memberjunction/video-studio-core`, `@memberjunction/video-studio`, `@memberjunction/video-studio-render-worker`), including the Video Studio orchestrator agent and its Pre-Production, Render, Critic, and Repair stages, deterministic G1–G6 quality gates and rubric scoring, optional spoken voiceover narration (`VideoNarrationSpec.Enabled`) with automatic `<audio>` track injection in `BuildRenderBundle`, the isolated HyperFrames render worker and `LocalWorker`, `Remote`, and `Docker` render drivers, the Video Studio application (`Productions`, `Brand Kits`, `Archetypes`) with a built-in `ng-conversations` right-side slide-in copilot pinned to the Video Studio agent, the `Video Production` artifact type and viewer plugin, the `Produce Video` action, and the `VideoStudio.SetupHealth` remote operation and setup health card. Add general `MJ: Brand Kits` (`@memberjunction/ng-brand-kits`) for shared palette, typography, logo, voice, and generation policy management. The Video Studio pages share one right-side slide-in (chat from the first open, the brief above the composer, Iterate on the same conversation), pages can hide the floating chat bubble with `SuppressChatOverlay` in their agent context, and `@memberjunction/ng-brand-kits` adds a brand kit creator with a live preview. Add video generation (`BaseVideoGenerator`, `AIVideoRunner`, the Black Forest Labs FLUX 3 video driver, the `Generate Video` action, and `Per Second` pricing unit support), pre-call generation spend-cap enforcement, and FLUX.2 Pro endpoint, polling, and reported-cost recording fixes. Generated assets are always disclosed in the viewer, inline preview, review notes, and manifest provenance, never stand in for data or `NeverInvent` items, and any integrity criterion failure or synthetic person violation blocks delivery even when repair rounds are exhausted.

  Add the `Consult` sub-agent chat-handling channel (`AIAgent.ChatHandlingOption`, `AIAgent.MaxSubAgentConsultRounds`, `AIAgentRelationship.ChatHandlingOption`), caller-chosen sub-agent configuration presets (`AIAgentRelationship.ConfigurationPresetID`), sub-agent consultation and `resumeRunId` resumption across child, related, parallel, and native sub-agent paths, and root escalation to `MJ: AI Agent Requests` when consult rounds are exhausted. Add peer-to-peer Sage transfers (`Handoff` step type, inline `mj-agent-handoff-card`, conversation ownership chrome, and `FollowHandoffs` messaging-adapter support). `SaveAgentRunMedia` now persists `FileID` on `MJ: AI Agent Run Medias` rows, the artifact viewer registers dedicated Video and Audio plugins, and `AgentScheduledJobDriver` forwards `ConfigurationID` when starting scheduled agent runs.

  Task graphs opted in through agent metadata (`enableTaskGraphs`) now run through `LoopAgentType` with merged prompt parameters and parent hierarchy cycle guards. Explicit `@Sage` mentions or clicking Return to Sage ends specialist agent continuity in every conversation. Follow-up messages to a continued specialist agent resolve that agent's own configuration preset rather than forwarding the conversation manager's preset. Typing a reply in the conversation thread resumes an open sub-agent consult escalated to the user, matching the requests dashboard flow. `ChatHandlingOption = 'Retry'` re-prompts the loop and returns a sub-agent's question to the parent as a result rather than ending the run, capped by the unproductive-retry limit. Claude Opus 5.5, Claude Fable 5.1, Claude Sonnet 5.5, and Gemini 3.8 Flash now declare Image and File (and Gemini also Audio and Video) input modalities; Computer Use auto-select now picks Claude Opus 5.5 or Claude Fable 5.1 instead of the text-only fallback, which can change that feature's cost, and chat file attachments turn on for agents using these models. Also harden regex parsing in `@memberjunction/ai-form-builder` and `@memberjunction/database-designer-core` against polynomial backtracking (ReDoS).

  The Video Studio render worker requires Node >= 22 and system `ffmpeg` on `PATH`; the `Docker` render driver is recommended for production deployments.

### Patch Changes

- Updated dependencies [b0b2cc9]
  - @memberjunction/video-studio-core@6.2.0

## 6.2.0-edge.8

### Patch Changes

- @memberjunction/video-studio-core@6.2.0-edge.8

## 6.2.0-edge.7

### Minor Changes

- b0b2cc9: Add Video Studio (`@memberjunction/video-studio-core`, `@memberjunction/video-studio`, `@memberjunction/video-studio-render-worker`), including the Video Studio orchestrator agent and its Pre-Production, Render, Critic, and Repair stages, deterministic G1–G6 quality gates and rubric scoring, optional spoken voiceover narration (`VideoNarrationSpec.Enabled`) with automatic `<audio>` track injection in `BuildRenderBundle`, the isolated HyperFrames render worker and `LocalWorker`, `Remote`, and `Docker` render drivers, the Video Studio application (`Productions`, `Brand Kits`, `Archetypes`) with a built-in `ng-conversations` right-side slide-in copilot pinned to the Video Studio agent, the `Video Production` artifact type and viewer plugin, the `Produce Video` action, and the `VideoStudio.SetupHealth` remote operation and setup health card. Add general `MJ: Brand Kits` (`@memberjunction/ng-brand-kits`) for shared palette, typography, logo, voice, and generation policy management. The Video Studio pages share one right-side slide-in (chat from the first open, the brief above the composer, Iterate on the same conversation), pages can hide the floating chat bubble with `SuppressChatOverlay` in their agent context, and `@memberjunction/ng-brand-kits` adds a brand kit creator with a live preview. Add video generation (`BaseVideoGenerator`, `AIVideoRunner`, the Black Forest Labs FLUX 3 video driver, the `Generate Video` action, and `Per Second` pricing unit support), pre-call generation spend-cap enforcement, and FLUX.2 Pro endpoint, polling, and reported-cost recording fixes. Generated assets are always disclosed in the viewer, inline preview, review notes, and manifest provenance, never stand in for data or `NeverInvent` items, and any integrity criterion failure or synthetic person violation blocks delivery even when repair rounds are exhausted.

  Add the `Consult` sub-agent chat-handling channel (`AIAgent.ChatHandlingOption`, `AIAgent.MaxSubAgentConsultRounds`, `AIAgentRelationship.ChatHandlingOption`), caller-chosen sub-agent configuration presets (`AIAgentRelationship.ConfigurationPresetID`), sub-agent consultation and `resumeRunId` resumption across child, related, parallel, and native sub-agent paths, and root escalation to `MJ: AI Agent Requests` when consult rounds are exhausted. Add peer-to-peer Sage transfers (`Handoff` step type, inline `mj-agent-handoff-card`, conversation ownership chrome, and `FollowHandoffs` messaging-adapter support). `SaveAgentRunMedia` now persists `FileID` on `MJ: AI Agent Run Medias` rows, the artifact viewer registers dedicated Video and Audio plugins, and `AgentScheduledJobDriver` forwards `ConfigurationID` when starting scheduled agent runs.

  Task graphs opted in through agent metadata (`enableTaskGraphs`) now run through `LoopAgentType` with merged prompt parameters and parent hierarchy cycle guards. Explicit `@Sage` mentions or clicking Return to Sage ends specialist agent continuity in every conversation. Follow-up messages to a continued specialist agent resolve that agent's own configuration preset rather than forwarding the conversation manager's preset. Typing a reply in the conversation thread resumes an open sub-agent consult escalated to the user, matching the requests dashboard flow. `ChatHandlingOption = 'Retry'` re-prompts the loop and returns a sub-agent's question to the parent as a result rather than ending the run, capped by the unproductive-retry limit. Claude Opus 5.5, Claude Fable 5.1, Claude Sonnet 5.5, and Gemini 3.8 Flash now declare Image and File (and Gemini also Audio and Video) input modalities; Computer Use auto-select now picks Claude Opus 5.5 or Claude Fable 5.1 instead of the text-only fallback, which can change that feature's cost, and chat file attachments turn on for agents using these models. Also harden regex parsing in `@memberjunction/ai-form-builder` and `@memberjunction/database-designer-core` against polynomial backtracking (ReDoS).

  The Video Studio render worker requires Node >= 22 and system `ffmpeg` on `PATH`; the `Docker` render driver is recommended for production deployments.

### Patch Changes

- Updated dependencies [b0b2cc9]
  - @memberjunction/video-studio-core@6.2.0-edge.7
