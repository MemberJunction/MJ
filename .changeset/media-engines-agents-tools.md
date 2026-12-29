---
"@memberjunction/core": minor
"@memberjunction/ai": minor
"@memberjunction/ai-openai": minor
"@memberjunction/ai-core-plus": minor
"@memberjunction/ai-agents": minor
"@memberjunction/video-studio-core": minor
"@memberjunction/video-studio": minor
"@memberjunction/video-studio-render-worker": minor
"@memberjunction/core-entities": minor
"@memberjunction/server": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/server-bootstrap-lite": minor
"@memberjunction/ng-bootstrap": minor
"@memberjunction/ng-bootstrap-lite": minor
---

Implement Media Artifact Suite engines, agents, tools, and declarative Media Producer AI Skill:

- Add per-beat slotted `MJVideo.OnFrame(t)` hydration (`HydrateSlottedBeatModule`, `ApplyBeatSlotEdits`, `ApplySlottedBeatEditsWithoutLlm`), selective `ClearStaleEvidence` beat preservation, pure deterministic fast-path `CompileScene` templates (`Title`, `Statement`, `KpiChart`, `Slide`), and SHA-256 content-hash speech stem caching (`ComputeNarrationStemDigest`) across Video Studio Core and Engine.
- Decouple `RenderWorker` audio mixing from mandatory `VideoPath` and add `AudioBriefingRenderer` / `RenderStandaloneAudioBriefing` producing EBU R128 loudness-normalized MP3/WAV + waveform `peaks.json` + WebVTT captions with zero Chromium processes and the 900s Phase 1 duration guard.
- Add `ImageProductionEngine` wrapping `AIImageGenerationRunner` (`RunImageGeneration` & `RunImageEdit`), enforcing `ResolveMediaBrandKitPolicy`, storing binary outputs directly in `MJ: Files` (zero base64), upserting idempotent `MJ: Artifact Renditions`, and linking sidecars via `MJ: File Entity Record Links`.
- Add `MediaToolLibrary` (`@RegisterClass(BaseArtifactToolLibrary, 'MediaToolLibrary')`) cleanly overriding inherited `JSONToolLibrary`, extend `ArtifactSynthesisEngine` and `SynthesizeArtifactFromSourcesServerOperation` with `'image' | 'video' | 'audio'` targets (throwing explicitly on unknown targets), wire realtime `ArtifactWorkspace` media support, ship the declarative `Media Producer` AI skill metadata, and refresh bootstrap class-registration manifests.
