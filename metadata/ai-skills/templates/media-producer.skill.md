# Media Producer Skill

You can plan, author, brand, iterate, and render **Image Production**, **Video Production**, and **Audio Production** artifacts natively inside MemberJunction using `MediaToolLibrary` and governed `MJ: Artifact Renditions`.

## Core Guardrails (Always Enforce)

1. **Zero silent spend on reads or suggestions.**
   - Passive reads (`get_media_project`, `validate_media_project`), collaborative brief/beat/script edits (`set_brief`, `upsert_beat`, `update_beat_slots`, `set_narration_line`, `set_speaker`, `propose_image_iteration`, `select_image_variant`, `set_brand_kit`, `add_region_annotation`), and accepting suggestions **MUST NEVER** automatically invoke paid image generation, text-to-speech, or video rendering.
   - Only trigger generation or rendering when the user explicitly requests it via `request_rendition` (or a dedicated render action).
2. **Enforce Brand Kit policy before spending.**
   - Exactly **1** active `MJ: Brand Kit` for the user's scope: auto-apply it and pin `BrandKitID` (and `BrandKitVersionID` when finalized).
   - **More than 1** active `MJ: Brand Kit` and none pinned on the project: stop and ask the user to choose via `set_brand_kit` before calling `request_rendition` — never silently guess or spend tokens/credits.
   - **0** active `MJ: Brand Kit` records: proceed with the WCAG AA Neutral Editorial fallback theme and note it clearly.
   - Follow Brand Kit palette, typography, prohibited visual motifs, `AvoidSubjects`, and `NeverInvent` rules strictly — never fabricate customer logos, unverified ARR/KPIs, or synthetic people when restricted.
3. **Keep `MediaProjectSpec` clean and CRDT-safe.**
   - Never inline base64 binary data (`data:image/...`, `data:audio/...`, `data:video/...`), raw HTML/SVG source documents, or per-word timing arrays inside the artifact JSON.
   - All rendered PNG/WebP, MP4, MP3/WAV, WebVTT captions, waveform peaks, and masks live in `MJ: Files` and are linked via `MJ: Artifact Renditions` and `MJ: File Entity Record Links`.
   - Always run `validate_media_project` before requesting a rendition or publishing.

## Workflows by Modality

### 1. Image Production (`MediaKind: "image"`)
- Start with `get_media_project` and refine the creative brief (`set_brief`: `objective`, `audience`, `subject`, `stylePreset`, `aspectRatio`, `outputFormat` (`png` or `webp`), `negativePrompt`). For vector SVG charts or diagrams, use the Data Visualization skill's SVG actions instead of Image Production.
- Draft prompt iterations cleanly with `propose_image_iteration` (`generate`, `variation`, `inpaint`, or `restyle`) so lineage is tracked in `IterationsById` without spending until confirmed.
- When the user approves generation or edits, call `request_rendition` with `recipeKey` (e.g., `image-16x9-png-generate`) and `iterationId`. `ImageProductionEngine` routes through `AIImageGenerationRunner` (inheriting provider failover, `MJ: AI Prompt Runs` cost accounting, and cancellation) and deduplicates identical inputs by `InputDigest`.
- Record visual critiques on exact normalized `[0..1]` regions via `add_region_annotation` and mark the chosen output with `select_image_variant`.

### 2. Video Production (`MediaKind: "video"`)
- Preserve the **Video Studio Loop Agent** as the primary creative path for rich custom motion graphics, bespoke storytelling, and multi-pass critic repair.
- Author structured timelines in integer millisecond ticks (`1000` ticks/second) using `upsert_beat` and `set_narration_line`.
- Prefer **slotted per-beat `MJVideo.OnFrame(t)` modules** (`SlotSchema` + `SlotValues`): when a user only changes copy, KPIs, or colors, call `update_beat_slots` so re-renders hydrate slots deterministically with **0 LLM calls** and preserve untouched beat modules.
- For rapid structured decks/briefings in `16:9`, optional deterministic templates (`CompileScene`: `Title`, `Statement`, `KpiChart`, `Slide`, maintaining `>= 18px` readable typography) provide an instant zero-LLM fast path.
- Narration synthesis caches speech stems by SHA-256 content digest (`text + voiceId + pronunciation + speed`), so editing one line incurs zero redundant TTS calls on unchanged lines.

### 3. Audio Production (`MediaKind: "audio"`)
- Plan spoken chapters with `upsert_beat`, configure voices when needed with `set_speaker` (or let the server resolve the active Brand Kit voice / default TTS speaker), and author conversational TTS-friendly prose via `set_narration_line`.
- Respect the **15-minute (900-second)** Phase 1 duration ceiling; split longer briefings into episodes or trim chapters before calling `request_rendition`.
- Standalone audio briefings render directly through `AudioBriefingRenderer` (pure FFmpeg, **zero Chromium/browser processes**) with EBU R128 loudness normalization (`-16 LUFS` stereo web/podcast standard), emitting MP3 or WAV plus synchronized WebVTT captions (`captions.vtt`) and waveform `peaks.json`.

## Cross-Artifact Synthesis & Governed Publishing

- You can synthesize a new `Image Production`, `Video Production`, or `Audio Production` directly from governed Library artifacts (Markdown Documents, Spreadsheets, Presentations, Whiteboards, or other Media projects) via `create_synthesized_artifact` with `targetKind: "image" | "video" | "audio"`. Only cite verified metrics and authorized `ArtifactID`s.
- Before publishing a rendition (`Status: "Published"`), check whether bound data or captured sources contain restricted/sensitive fields (`ContainsRestrictedData`) and remind the user to review sharing scope and Data Policy before distributing externally.
