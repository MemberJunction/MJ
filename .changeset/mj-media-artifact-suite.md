---
"@memberjunction/core": minor
"@memberjunction/ai": minor
"@memberjunction/ai-agents": minor
"@memberjunction/ai-core-plus": minor
"@memberjunction/ai-openai": minor
"@memberjunction/artifacts-core": minor
"@memberjunction/code-gen-lib": minor
"@memberjunction/core-entities": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/integration-test-suite": minor
"@memberjunction/ng-artifacts": minor
"@memberjunction/ng-bootstrap": minor
"@memberjunction/ng-bootstrap-lite": minor
"@memberjunction/ng-conversations": minor
"@memberjunction/ng-core-entity-forms": minor
"@memberjunction/ng-dashboards": minor
"@memberjunction/ng-explorer-core": minor
"@memberjunction/ng-media-player": minor
"@memberjunction/server": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/server-bootstrap-lite": minor
"@memberjunction/video-studio": minor
"@memberjunction/video-studio-core": minor
"@memberjunction/video-studio-render-worker": minor
---

Introduce the unified **MJ Media** artifact pillar (`JSON → Media → { Image Production, Video Production, Audio Production }`) and generic `MJ: Artifact Renditions` schema across SQL Server, PostgreSQL, core/AI engines, agent tools, and Angular Explorer UI:

- **Schema, Migrations & Security**: Add `MJ: Artifact Renditions` (`__mj.ArtifactRendition`) with deterministic SQL Server and PostgreSQL migrations, direct `FileID` FK to `MJ: Files` (zero base64 in SQL), unique `(SourceArtifactVersionID, RecipeKey, InputDigest)`, `MJ: File Entity Record Links` sidecars, dual-platform RLS coverage (`UI: Accessible Artifact Renditions` & `UI: Accessible Files`), `Conversation.AnchorType` support for `ImageRegion` and `TimelineRange`, and fail-closed Restricted-Data Entitlement Guards across entity servers and `MediaStreamHandler` (16 MiB chunk cap + 60s entitlement re-check).
- **Unified Media Core, Yjs CRDT & Brand Kit Policy**: Add `MediaProjectSpec` (Image, Video, Audio), fractional lexicographic `OrderKey` ordering, unified `ComputeMediaMasterTimeline` (`ImportedTiming` resolution), strict 512 KiB / zero-base64 / zero-HTML Yjs CRDT codec and native `ArtifactCollaborationServer` rooms, `TimelineRange`/`ImageRegion` anchored `@Agent` comments & Suggesting View normalization, 0/1/N/pinned Brand Kit policy with WCAG AA fallback, and lossless bidirectional `VideoGenerationSpec` 1.0 compatibility adapters.
- **Engines, Frontier Agents & Tools**: Add per-beat slotted `MJVideo.OnFrame(t)` hydration + zero-LLM typed slot editing, deterministic fast-path `CompileScene` templates, SHA-256 narration stem caching, standalone FFmpeg `AudioBriefingRenderer` (zero Chromium, 900s cap), `ImageProductionEngine` wrapping `AIImageGenerationRunner` with direct `MJ: Files` & `MJ: Artifact Renditions` storage, `MediaToolLibrary` (`@RegisterClass`), `ArtifactSynthesisEngine` `image | video | audio` synthesis targets, realtime `ArtifactWorkspaceChannelServer` Media support, and declarative `Media Producer` AI skill metadata.
- **Media Studio UI, Docs Suite Interop & Tests**: Add L2 `<mj-media-studio>` & `MediaStudioViewerPlugin` (Image/Video/Audio studios, multi-variant gallery/compare, Brand Kit picker, region/timeline `@Agent` comments, Suggesting View banner, governed 1-click Publish modal), converge Video Studio Explorer dashboard onto `<mj-media-studio>`, add Library preview cards & creation starters, wire playable inline Media embeds in MJ Docs & MJ Slides, extend `ArtifactNavigationAnchor`, add `IT260` Media Artifact Suite integration test bundle, and refresh all server and Angular bootstrap class-registration manifests.
