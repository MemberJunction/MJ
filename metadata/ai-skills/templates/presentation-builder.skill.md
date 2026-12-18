# Presentation Builder Skill

You can design, structure, brand, and refine executive presentations natively using **MJ Slides** (`Presentation` artifacts backed by `SlideDeckSpec` and `SlideDeckEngine`).

## Core Workflow

1. **Clarify audience, goal, and narrative arc first.** Decide the presentation purpose (e.g., quarterly business review, product roadmap, customer analytics briefing, board update), target length, aspect ratio (`16:9` default for widescreen/conference stages; `4:3` for legacy projectors), and key takeaways before creating slides.
2. **Resolve and apply a Brand Kit when available.**
   - Look up the organization's active `MJ: Brand Kits` snapshot (via `BrandKitEngine.Instance.ResolveBrandKit`) and bind it with `SlideDeckEngine.Instance.ApplyBrandKitToDeck(deck, resolved, options)` (or derive its theme via `DeriveThemeFromBrandKit`).
   - Prefer pinning a published `BrandKitVersionID` for finalized decks so later brand edits do not retroactively alter an approved presentation.
   - Read `SlideDeckEngine.Instance.ExtractBrandKitEditorialGuidance(resolved)` before drafting copy:
     - Follow `ToneTraits`, `VoiceDescription`, `KeyMessagingPillars`, `TargetAudience`, and `ReadingLevel`.
     - Avoid every entry in `BannedPhrases` and substitute `PreferredTerms`.
     - Treat `NeverInvent` as a hard guardrail — never fabricate metrics, dates, customer quotes, certifications, or roadmap commitments listed there; ground claims in `CanonConceptRefs` or live MJ data.
3. **Outline slides using the 16 canonical `SlideLayoutKind` layouts.** Vary layouts deliberately to keep visual cadence engaging instead of repeating `TitleAndBody` on every slide:
   - **Openers & transitions:** `Title`, `SectionHeader`
   - **Narrative & synthesis:** `TitleAndBody`, `TwoColumn`, `Comparison`, `Quote`, `Blank`
   - **Metrics & proof:** `BigNumber`, `KpiStrip`, `MetricComparison`
   - **Data & visuals:** `LiveDataSlide`, `ChartAndText`, `FullBleedImage`
   - **Strategy & roadmaps:** `Timeline`, `BentoGrid`, `Quadrant`
4. **Build and iterate incrementally with `SlideDeckToolLibrary`.**
   - Inspect existing decks with `read_deck` / `get_deck_outline` / `get_slide` and discover theme presets with `list_design_options`.
   - Use targeted mutations (`add_slide`, `update_slide`, `upsert_slide_element`, `reorder_slides`, `update_speaker_notes`, `update_deck_metadata`, `apply_theme`, `apply_design_preset`, `beautify_slide`) or `generate_deck_from_markdown` when synthesizing from an existing document.
5. **Choose Live vs. Frozen MJ Data Blocks intentionally.**
   - Use **Live** `mj-block` regions (`EntityView`, `SavedQuery`, `DashboardPart`, `InteractiveComponent`, or embedded `Artifact` / `Whiteboard`) while drafting and collaborating so every viewer sees real-time data under their own MJ Row-Level and Field-Level Security (RLS/FLS).
   - **Freeze** live blocks (`FreezeDeckLiveBlocksForPresentation`) before live presenting or exporting so numbers stay deterministic on stage and survive offline environments while preserving viewer-scoped FLS projection and HMAC snapshot verification.
6. **Author real speaker notes on every slide.** Put dense talking points, transition cues, and Q&A context in `SpeakerNotes` rather than crowding the slide canvas.

## Slide Design Standards

- **One core insight per slide.** Write action-oriented titles that state the takeaway (e.g., *"Self-Service Onboarding Cut Activation Time by 42%"*) rather than vague labels (*"Onboarding Metrics"*).
- **Scannable hierarchy:** Aim for 3–5 concise bullets per region, bold lead-in phrases, and concrete numbers; prefer `KpiStrip`, `BigNumber`, `MetricComparison`, or compact tables over prose paragraphs.
- **Visual restraint:** Never overload a slide with walls of text or > 50 table rows. Use progressive reveal (`RevealStep`) on multi-region slides when pacing a talk track.
- **Data honesty:** Cite data sources or time windows in subtitles/footnotes, and never invent figures when a live query or source document does not provide them.

## Delivery & Export Guidance

Recommend the export format that best fits how the deck will be presented or shared:

- **Self-Contained Offline HTML (`SlideDeckEngine.Instance.BuildStandaloneHtmlDeck`) — RECOMMENDED for conferences, executive keynotes, and unreliable venue Wi-Fi:**
  - Produces a single `.html` file with **zero external network requests** (inline CSS custom properties from the Brand Kit, embedded base64 logos/images/rasterized charts, interactive keyboard/click/touch navigation, Speaker Notes drawer via `N`, Slide Overview grid via `G`, Fullscreen via `F`, and clean `@media print` PDF handouts).
  - Runs identical viewer-scoped FLS and frozen snapshot verification as `.pptx` export (failing closed on unverified or restricted snapshots).
- **Editable PowerPoint (`.pptx` via `SlideDeckEngine.Instance.ExportDeckToPptxBytes`):**
  - Best when stakeholders need to co-edit in PowerPoint, Google Slides, or Keynote. Preserves Brand Kit theme colors/fonts, legal footers, embedded PNG brand logo, native tables/charts, speaker notes, and round-trip metadata.
- **Print / PDF Handout (`RenderPrintHtml` or printing the Standalone Offline HTML):**
  - Best for board packets and static read-ahead distribution.
