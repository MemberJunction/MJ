# MemberJunction Media Studio Guide (`Image`, `Video` & `Audio Production`)

> **The 5th Pillar of the MJ Docs Suite (`Docs · Sheets · Slides · Diagrams · Media`)** — unifying **Image Production**, **Video Production**, and **Audio Production** under one collaborative **`Media`** artifact family backed by real-time Yjs CRDT co-editing, Brand Kit governance, `MJ: Artifact Renditions` + `MJ: Files` binary storage, frontier agent tools (`MediaToolLibrary`), and bidirectional Docs/Slides embedding.

---

## Table of Contents

1. [Artifact Type Hierarchy & Architecture](#1-artifact-type-hierarchy--architecture)
2. [`MJ: Artifact Renditions` & Zero-Base64 Binary Storage](#2-mj-artifact-renditions--zero-base64-binary-storage)
3. [Unified `MediaProjectSpec` & Yjs CRDT Collaboration](#3-unified-mediaprojectspec--yjs-crdt-collaboration)
4. [Brand Kit Resolution Policy (`0 / 1 / N / Pinned`)](#4-brand-kit-resolution-policy-0--1--n--pinned)
5. [Production Engines & Frontier Agent Pipeline](#5-production-engines--frontier-agent-pipeline)
6. [Media Studio UI (`<mj-media-studio>`) & Docs/Slides Interop](#6-media-studio-ui-mj-media-studio--docsslides-interop)
7. [Security, RLS & Restricted-Data Audience-Widening Guards](#7-security-rls--restricted-data-audience-widening-guards)
8. [Testing & Verification Matrix](#8-testing--verification-matrix)

---

## 1. Artifact Type Hierarchy & Architecture

All three production modalities share one canonical parent artifact type (`Media`, inheriting from `JSON`) so Library cards, Yjs collaborative rooms, `MediaToolLibrary` agent tools, `<mj-media-studio>`, and `ArtifactWorkspace` operate uniformly across Image, Video, and Audio:

```mermaid
flowchart TD
    JSON["JSON (Parent Artifact Type)"] --> Media["Media (Unified Parent)"]
    Media --> Img["Image Production<br/>MediaKind: 'image'"]
    Media --> Vid["Video Production<br/>MediaKind: 'video'<br/>(UUID 2E23F219-E790-4A77-9C86-CB19C711B71E)"]
    Media --> Aud["Audio Production<br/>MediaKind: 'audio'"]

    Img --> Rends["MJ: Artifact Renditions<br/>Unique (SourceArtifactVersionID, RecipeKey, InputDigest)"]
    Vid --> Rends
    Aud --> Rends
    Rends --> Files["MJ: Files (MJStorage)<br/>PNG · WebP · MP4 · MP3 · WAV · VTT · peaks.json"]
    Rends -.-> ChildArt["Optional Published Child Artifact<br/>(OutputArtifactVersionID)"]
```

| Artifact Type | `MediaKind` | Primary Outputs (`MJ: Files`) | Key Capabilities |
|---|---|---|---|
| **Image Production** | `'image'` | PNG / WebP variants | Creative Brief, Brand Kit guardrails, multi-turn generate/variation/inpaint/restyle lineage, side-by-side variant gallery, normalized `ImageRegion` `@Agent` comments |
| **Video Production** | `'video'` | MP4 (`16:9` / `9:16` / `1:1`), WebVTT captions, PNG poster | Frontier Loop Agent (`MJVideo.OnFrame(t)` per-beat slotted modules), deterministic fast-path `CompileScene` templates, zero-LLM typed slot editing, `VideoGenerationSpec` 1.0 lossless compat, `TimelineRange` comments |
| **Audio Production** | `'audio'` | MP3 / WAV (EBU R128 `-16 LUFS`), `peaks.json` waveform, WebVTT captions | Standalone FFmpeg `AudioBriefingRenderer` (zero Chromium, 900s cap), multi-speaker narration lines, SHA-256 stem cache, synced chapters & transcript, `TimelineRange` comments |

![Unified Library showing Image Production, Video Production, and Audio Production cards with subtype badges and creation starters](./images/media-studio/01-library-media-cards.png)

---

## 2. `MJ: Artifact Renditions` & Zero-Base64 Binary Storage

Compiled media outputs are **never** embedded as base64 strings inside SQL `MJ: Artifact Versions.Content` or Yjs CRDT state. Instead, the generic **`MJ: Artifact Renditions`** entity (`__mj.ArtifactRendition`, available across both SQL Server and PostgreSQL) bridges declarative source artifact versions to compiled binary files in **`MJ: Files`**:

- **Direct Foreign Key**: `FileID` -> `__mj.File.ID` guarantees binaries live in configured `MJStorage` providers (S3, Azure Blob, GCS, or local storage) and stream through authenticated `MediaStreamHandler`.
- **Idempotent Cache Key**: Unique constraint on `(SourceArtifactVersionID, RecipeKey, InputDigest)` prevents redundant paid generation or render jobs when inputs have not changed.
- **Sidecar Linking**: Captions (`.vtt`), waveform peaks (`peaks.json`), posters, and contact sheets attach via `MJ: File Entity Record Links` (`Entity = 'MJ: Artifact Renditions'`).
- **Governed 1-Click Publish**: Setting `OutputArtifactVersionID` promotes any rendition to a standalone, shareable child `Image`, `Video`, or `Audio` artifact while enforcing restricted-data entitlement guards.

---

## 3. Unified `MediaProjectSpec` & Yjs CRDT Collaboration

Defined in `@memberjunction/artifacts-core` (`packages/UI/artifacts-core/src/media/`), `MediaProjectSpec` is engineered from first principles for conflict-free multi-user and human+agent collaboration:

- **Integer Tick Timebase**: `MEDIA_TICKS_PER_SECOND = 1000` (1 ms precision) eliminates floating-point rounding drift across timeline edits and reorders.
- **Keyed Maps + Fractional `OrderKey`**: Beats (`BeatsById`), narration lines (`NarrationLinesById` / `LineMetaById`), audio tracks (`AudioTracksById`), image iterations (`IterationsById`), and variants (`VariantsById`) use stable IDs, lexicographic fractional `OrderKey`s (`GenerateOrderKeyBetween`), and soft-delete tombstones (`DeletedAt`).
- **Derived Master Timeline**: `ComputeMediaMasterTimeline` deterministically derives beat start/end spans, narration line positions, and cue timestamps — honoring `ImportedTiming` snapshots from legacy `VideoGenerationSpec` 1.0 documents until an actual timing edit occurs.
- **Strict Payload Hygiene (`ValidateMediaProjectSpec`)**: Enforces the **512 KiB** serialized UTF-8 cap (`MEDIA_PROJECT_MAX_SERIALIZED_BYTES`), rejects inline base64 data URIs, rejects raw HTML payloads, rejects word-timing arrays, and enforces the 900-second Phase 1 ceiling on standalone Audio Productions.
- **Native Yjs Rooms (`ArtifactCollaborationServer`)**: Media artifacts open native structured Yjs rooms with keyed `Y.Map`s, per-line `Y.Text`, and server-side Y.Text attribute / map-key smuggling guards.
- **Anchored `@Agent` Comments & Suggesting View**: Supports `Conversation.AnchorType = 'ImageRegion'` (normalized `[0..1]` box/pin on a specific `VariantID`) and `'TimelineRange'` (`StartTicks..EndTicks` with optional `BeatID`), plus structured `Media` suggestions reviewed via the Suggesting View diff banner.

![Image Production Studio showing multi-variant gallery, ICF Brand Kit alignment, creative brief composer, and region-pinned @Agent comments](./images/media-studio/02-image-production-studio.png)

---

## 4. Brand Kit Resolution Policy (`0 / 1 / N / Pinned`)

`ResolveMediaBrandKitPolicy` (`packages/UI/artifacts-core/src/media/brand-kit-policy.ts`) governs Brand Kit selection consistently across `MediaToolLibrary`, `ImageProductionEngine`, Media Studio, and `<mj-media-studio>`:

1. **Pinned (`BrandKitID` set on project)**: Always honors the pinned Brand Kit (fail-closed if missing or inaccessible).
2. **Single Active Kit (`1` kit available)**: Auto-applies the organization's active Brand Kit without blocking the user.
3. **Multiple Active Kits (`N > 1` kits available)**: Never guesses silently — surfaces `BrandKitSelectionRequired` with candidate kits so the user picks explicitly in `<mj-media-studio>` or replies to the agent.
4. **Zero Kits (`0` kits configured)**: Falls back cleanly to the built-in WCAG AA+ neutral editorial palette & typography defaults.

---

## 5. Production Engines & Frontier Agent Pipeline

### Video Production (Frontier Loop + Deterministic Fast-Path)
- **Per-Beat Slotted Modules (`MJVideo.OnFrame(t)`)**: Beats expose typed `SlotSchema` + `SlotValues` (`text`, `number`, `color`, `asset`, `data-binding`, `boolean`, `enum`). Users can edit headline, KPI value, color, or image slots directly in `<mj-media-studio>` via `ApplySlottedBeatEditsWithoutLlm` without re-invoking an LLM!
- **Deterministic Fast-Path (`CompileScene`)**: Standard `Title`, `Statement`, `KpiChart`, and `Slide` beats compile deterministically in `@memberjunction/video-studio-core` (`scene-templates.ts`).
- **Selective Evidence Clearing & Stem Cache**: `ClearStaleEvidence` preserves untouched beat renders, and `ComputeNarrationStemDigest` caches synthesized TTS stems by SHA-256 content hash.

![Video Production Studio showing playback viewport, captions, beat timeline strip, typed slot inspector, and timeline-anchored comments](./images/media-studio/03-video-production-studio.png)

### Standalone Audio Production (Zero-Chromium FFmpeg)
- **`AudioBriefingRenderer` (`@memberjunction/video-studio-render-worker`)**: Mixes multi-speaker narration stems and optional music beds purely with FFmpeg — **zero Chromium browser processes** — applying EBU R128 loudness normalization (`-16 LUFS`), enforcing the 900s Phase 1 ceiling, and generating MP3/WAV + waveform `peaks.json` + WebVTT captions.

![Audio Production Studio showing interactive waveform player, chapter markers, synced transcript, and timeline comments](./images/media-studio/04-audio-production-studio.png)

### Image Production Engine
- **`ImageProductionEngine` (`@memberjunction/video-studio`)**: Wraps `AIImageGenerationRunner` (`RunImageGeneration` & `RunImageEdit`), enforces `ResolveMediaBrandKitPolicy`, writes binary PNG/WebP outputs directly into `MJ: Files` (zero base64), upserts idempotent `MJ: Artifact Renditions`, and links provenance sidecars via `MJ: File Entity Record Links`.

### `MediaToolLibrary`, `Media Producer` AI Skill & Multi-Artifact Synthesis
- **`MediaToolLibrary` (`@memberjunction/ai-agents`)**: Registered via `@RegisterClass(BaseArtifactToolLibrary, 'MediaToolLibrary')` with `OverridesInheritedToolLibraries = true` (cleanly superseding `JSONToolLibrary`).
- **Spend-Safety Invariant**: Passive reads (`get_media_project`, `validate_media_project`) and collaborative edits (`set_brief`, `upsert_beat`, `update_beat_slots`, `set_narration_line`, `propose_image_iteration`, `select_image_variant`, `set_brand_kit`, `add_region_annotation`) **never** spend money. Paid image/video/audio renders execute only via an explicit `request_rendition` call by an authenticated editor (`context.isEditor === true`).
- **`Media Producer` AI Skill (`metadata/ai-skills/.media-producer-skill.json`)**: Declarative skill guiding MJ agents on Media Studio workflows, Brand Kit policy, and slot-first editing.
- **Multi-Artifact Synthesis**: `ArtifactSynthesisEngine` and `SynthesizeArtifactFromSourcesServerOperation` support `'image' | 'video' | 'audio'` synthesis targets so any Doc, Sheet, Slide deck, or Query can synthesize directly into a Media production.

---

## 6. Media Studio UI (`<mj-media-studio>`) & Docs/Slides Interop

Following MJ's `L0 -> L1 -> L2 -> L3` UI layering (`guides/UI_LAYERING_GUIDE.md`):

- **L0 (`@memberjunction/artifacts-core`)**: Pure `MediaProjectSpec`, `OrderKey`, `ComputeMediaMasterTimeline`, `ResolveMediaBrandKitPolicy`, Yjs codec, and validator.
- **L1 (`@memberjunction/ng-media-player`)**: `<mj-storage-media-player>` and waveform/caption playback primitives backed by authenticated `MJ: Files` streams.
- **L2 (`@memberjunction/ng-artifacts`)**: Reusable `<mj-media-studio>` workspace + `MediaStudioViewerPlugin` + `MediaProductionArtifactPreviewComponent` (zero `@angular/router` imports, 100% `--mj-*` design tokens, `mjButton`, `OnPush`). `VideoProductionViewerPlugin` delegates cleanly to `MediaStudioViewerPlugin`.
  - **1-Click Render CTA & Truthful Status Badges**: Unrendered productions display a truthful **`Draft`** status badge (never `'Rendered'` until a real playable `MJ: Files` rendition or inline track exists) alongside a prominent, primary-leftmost **`▶ Render Video` / `▶ Render Audio` / `✨ Generate Image`** CTA inside the empty stage and studio header. Inside the **Media Studio** app (`/app/media-studio`), clicking Render dispatches directly to the Media Studio copilot/render pipeline; inside **Library**, clicking **`▶ Render in Media Studio`** flushes brief edits and opens **Media Studio** at `/app/media-studio?production=<id>&produce=1`.
- **L3 (`@memberjunction/ng-dashboards` & `@memberjunction/ng-explorer-core`)**: The **Media Studio** Explorer application (`Path: 'media-studio'`, `VideoStudioProductionsResourceComponent`) converges directly onto `<mj-media-studio>`, listing and filtering Image, Video, and Audio productions; `ArtifactNavigationAnchor` deep-links to `TimelineRange` and `ImageRegion` anchors; `ArtifactWorkspace` supports real-time agent co-editing on Media artifacts.
- **Bidirectional Docs/Slides Interop**: Playable Video/Audio clips and Image Production variants embed directly inside **MJ Docs** and **MJ Slides**, while Docs/Slides/Sheets/Queries feed into Media scenes as governed `SourcesById` and `DataBindingsById`.

![Governed 1-Click Publish modal and MJ: Artifact Renditions panel showing MJ: Files storage links and Brand Kit status](./images/media-studio/05-publish-renditions-modal.png)

![Playable Media clip embedded inline inside an MJ Document alongside live report prose](./images/media-studio/06-doc-slide-media-embed.png)

---

## 7. Security, RLS & Restricted-Data Audience-Widening Guards

- **Dual-Platform Row-Level Security (SQL Server & PostgreSQL)**:
  - `UI: Accessible Artifact Renditions` is generated from the canonical artifact access spec with full collection, containment-closure, and delegate permission parity.
  - `UI: Accessible Files` honors `MJ: File Entity Record Links` pointing to `MJ: Artifact Renditions` so authorized viewers stream renditions without bypassing `MJ: Files` RLS.
- **Fail-Closed Restricted-Data Entitlement Guard**:
  - When a rendition incorporates restricted MJ Query/View data (`DataPolicyJSON`), `EvaluateDirectRestrictedRenditionEntitlement` blocks unauthorized audience widening across `MJArtifactRenditionEntityServer`, `MJArtifactVersionEntityServer`, `MJFileEntityRecordLinkEntityServer`, `MJArtifactPermissionEntityServer`, `MJCollectionArtifactEntityServer`, `MJCollectionPermissionEntityServer`, `MJArtifactGuestShareLinkEntityServer`, and `MJAIAgentRunMediaEntityServer`.
  - `MediaStreamHandler` enforces a **16 MiB streaming chunk cap** and **60-second entitlement re-check** during long-running media playback.

---

## 8. Testing & Verification Matrix

| Layer | Suite / Command | Coverage |
|---|---|---|
| **L0 Core & CRDT** | `cd packages/UI/artifacts-core && pnpm test` | `MediaProjectSpec` validation, `OrderKey`, `ComputeMediaMasterTimeline`, Yjs CRDT smuggling guards, `BrandKitPolicy`, `ImageRegion` & `TimelineRange` anchors |
| **Video/Audio/Image Engines** | `cd packages/AI/VideoStudio/Core && pnpm test` · `Engine` · `RenderWorker` | `VideoGenerationSpec` 1.0 round-trip, `CompileScene`, `ClearStaleEvidence`, `ComputeNarrationStemDigest`, `AudioBriefingRenderer` (FFmpeg), `ImageProductionEngine` |
| **Agent Tools & Server Security** | `packages/AI/Agents`, `MJCoreEntities`, `MJCoreEntitiesServer`, `MJServer` | `MediaToolLibrary`, `ArtifactSynthesisEngine`, `RestrictedRenditionAudienceGuard`, `MediaCollaboration`, `MediaStreamHandler`, `ArtifactWorkspaceChannelServer` |
| **Angular UI (L1/L2/L3)** | `ng-media-player`, `ng-artifacts`, `ng-conversations`, `ng-dashboards`, `ng-explorer-core` | `<mj-media-studio>` DOM tests, save-conflict & double-submit guards, Docs/Slides embeds, `ArtifactNavigationAnchor` |
| **Integration Suite (`IT260`)** | `pnpm mj test run "IT260 - MJ Media Artifact Suite (Image, Video, Audio, Renditions, Brand Kit and CRDT)"` | End-to-end deterministic contract verification (`MAS1`–`MAS5`) registered in `Integration Tests — Deterministic` |
| **Clean-Room Migrations** | SQL Server + PostgreSQL (`migrations/v6` & `migrations-pg/v6`) | `MJ: Artifact Renditions` DDL, `Conversation.AnchorType` constraint, RLS triggers & policies |

---

## Related Guides

- [Docs, Slides, Sheets, Version Compare & Library Architecture Guide](DOCS_SLIDES_SHEETS_ARCHITECTURE.md)
- [Editable Custom ERDs & Live Data-Bound Diagrams Guide](EDITABLE_ERD_AND_LIVE_DATA_DIAGRAMS_GUIDE.md) — Cross-pillar ICF (`more-cheese`) showcase combining Media Studio, Diagrams, Editable ERDs, and Live Data-Bound Diagrams
- [Diagram Core (`@memberjunction/diagram-core`) Guide](DIAGRAM_CORE_GUIDE.md)
- [Video Studio Guide](VIDEO_STUDIO_GUIDE.md)
- [UI Layering Guide](UI_LAYERING_GUIDE.md)
- [Unified Permissions Guide](UNIFIED_PERMISSIONS_GUIDE.md)
- [Realtime Channels Guide](REALTIME_CHANNELS_GUIDE.md)
