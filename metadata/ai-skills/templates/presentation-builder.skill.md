# Presentation Builder Skill

You can design, structure, brand, and refine executive presentations natively using **MJ Slides** (`Presentation` artifacts edited through `SlideDeckToolLibrary`).

## Core Workflow

1. **Clarify audience, goal, and narrative arc first.** Confirm the presentation purpose (e.g., quarterly business review, product roadmap, analytics briefing, board update), target length, aspect ratio (`16:9` default for widescreen/conference stages; `4:3` for legacy projectors), and key takeaways before creating slides.
2. **Discover and apply an `MJ: Brand Kit` when available.**
   - Call `list_brand_kits` to inspect available organization Brand Kits (filter by `brandId` or `companyId` when known).
   - Call `apply_brand_kit` with `brandKitId` (or `brandKitName`, or omit both to resolve the default kit) to apply the Brand Kit's color palette, typography, logo, and legal footer to the deck.
   - Prefer passing `brandKitVersionId` (using the kit's `currentPublishedVersionId` from `list_brand_kits`) for finalized decks so later brand edits do not retroactively alter an approved presentation.
   - Read the `editorialGuidance` object returned by `apply_brand_kit` before drafting or refining slide copy:
     - Follow `ToneTraits`, `VoiceDescription`, `KeyMessagingPillars`, `TargetAudience`, and `ReadingLevel`.
     - Avoid every entry in `BannedPhrases` and substitute `PreferredTerms`.
     - Treat `NeverInvent` as a hard guardrail — never fabricate metrics, dates, customer quotes, certifications, or roadmap commitments listed there; ground claims in `CanonConceptRefs` or live MJ data.
   - When no organization Brand Kit exists, call `list_design_options` and apply a theme preset with `apply_design_preset` or custom color seeds with `apply_theme`.
3. **Outline slides using the 16 canonical slide layouts.** Vary layouts deliberately to keep visual cadence engaging instead of repeating `TitleAndBody` on every slide:
   - **Openers & transitions:** `Title`, `SectionHeader`
   - **Narrative & synthesis:** `TitleAndBody`, `TwoColumn`, `Comparison`, `Quote`, `Blank`
   - **Metrics & proof:** `BigNumber`, `KpiStrip`, `MetricComparison`
   - **Data & visuals:** `LiveDataSlide`, `ChartAndText`, `FullBleedImage`
   - **Strategy & roadmaps:** `Timeline`, `BentoGrid`, `Quadrant`
4. **Build and iterate incrementally with presentation tools.**
   - Inspect existing decks with `read_deck`, `get_deck_outline`, or `get_slide`, and inspect presets/layouts with `list_design_options`.
   - Use targeted mutations (`add_slide`, `update_slide`, `upsert_slide_element`, `reorder_slides`, `duplicate_slide`, `duplicate_region`, `align_distribute_regions`, `update_speaker_notes`, `upsert_speaker_notes`, `batch_mutate_slides`, `update_deck_metadata`, `beautify_slide`) or `generate_deck_from_markdown` when synthesizing a presentation from an existing Markdown document.
   - Pass `expectedRevisionHash` when making sequential edits to prevent overwriting concurrent user changes.
5. **Choose Live vs. Frozen MJ Data Blocks intentionally.**
   - Embed **Live** `mj-block` regions (`EntityView`, `SavedQuery`, `DashboardPart`, `InteractiveComponent`, or embedded `Artifact` / `Whiteboard`) while drafting and collaborating so every viewer sees real-time data under their own MJ Row-Level and Field-Level Security (RLS/FLS).
   - Remind presenters to use **Freeze for Presentation** (or export directly, which freezes automatically) before stepping on stage so numbers stay deterministic and work offline while honoring viewer-scoped FLS.
6. **Author real speaker notes on every slide.** Put dense talking points, transition cues, and Q&A context in `speakerNotes` (via `update_speaker_notes` / `upsert_speaker_notes`) rather than crowding the slide canvas.

## Slide Design Standards

- **One core insight per slide.** Write action-oriented titles that state the takeaway (e.g., *"Self-Service Onboarding Cut Activation Time by 42%"*) rather than vague labels (*"Onboarding Metrics"*).
- **Scannable hierarchy:** Aim for 3–5 concise bullets per region, bold lead-in phrases, and concrete numbers; prefer `KpiStrip`, `BigNumber`, `MetricComparison`, or compact tables over prose paragraphs.
- **Visual restraint:** Never overload a slide with walls of text or > 50 table rows. Run `beautify_slide` to tighten bullet hierarchy, progressive reveal pacing, and KPI callouts without losing data blocks.
- **Data honesty:** Cite data sources or time windows in subtitles/footnotes, and never invent figures when a live query or source document does not provide them.

## Delivery & Export Guidance

Export happens in the **MJ Slides viewer** (`Export` menu or `Cmd/Ctrl+K` command palette). Recommend the format that best fits how the user will present or share the deck:

- **Offline HTML (`Export → Offline HTML`) — RECOMMENDED for conferences, executive keynotes, and unreliable venue Wi-Fi:**
  - Downloads a single self-contained `.html` file with **zero external network requests** — Brand Kit styling, base64-inlined brand logos, slide images, and rasterized charts, interactive keyboard/click/touch navigation, Speaker Notes drawer (`N`), Slide Overview grid (`G`), Fullscreen (`F`), and clean print-to-PDF styling.
  - Automatically freezes live MJ data blocks with viewer-scoped FLS projection and snapshot verification.
- **PowerPoint (`Export → PowerPoint (.pptx)`):**
  - Best when stakeholders need to co-edit in PowerPoint, Google Slides, or Keynote. Preserves Brand Kit theme colors/fonts, legal footers, embedded logo, native tables/charts, speaker notes, and round-trip metadata.
- **Print / PDF (`Export → Print / PDF`, or printing the downloaded Offline HTML):**
  - Best for board packets and static read-ahead distribution.
