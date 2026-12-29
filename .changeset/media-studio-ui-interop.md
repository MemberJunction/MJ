---
"@memberjunction/ng-media-player": patch
"@memberjunction/ng-artifacts": patch
"@memberjunction/ng-conversations": patch
"@memberjunction/ng-explorer-core": patch
"@memberjunction/ng-dashboards": patch
"@memberjunction/ng-bootstrap": patch
"@memberjunction/ng-bootstrap-lite": patch
---

Implement MJ Media Studio UI & Docs/Slides/Workspace Interop (Slice 4):
- Add reusable L2 `<mj-media-studio>` workspace and `MediaStudioViewerPlugin` supporting Image Production, Video Production, and Audio Production artifacts with multi-variant gallery/compare, Creative Brief & Prompt composer, Brand Kit picker modal (Decision D4), normalized `ImageRegion` and `TimelineRange` `@Agent` comments, Suggesting View diff banner, zero-LLM typed slot inspector, waveform/WebVTT audio briefing studio, and governed 1-click Publish modal.
- Converge Video Studio Productions Explorer surface onto `<mj-media-studio>` listing and filtering Video, Audio, and Image Productions with subtype badges.
- Add `MediaProductionArtifactPreviewComponent` for Library cards, add Image/Video/Audio Production Library creation starters, wire playable inline Media embeds in MJ Docs and MJ Slides, extend `ArtifactNavigationAnchor` for `TimelineRange` and `ImageRegion`, and register Media artifacts in `ArtifactWorkspace`.
