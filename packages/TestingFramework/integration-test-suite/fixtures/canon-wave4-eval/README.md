# Canon Wave 4 Slice 4.4 — Demonstration Evaluation Corpus (D51 / D61)

**Test material only.** Nothing in this directory is seeded into `metadata/`, shipped in any published npm package (`@memberjunction/integration-test-suite` is `"private": true`), or registered as product data.

## Structure (D51 & D61)

1. **Public Reference Articles (CC BY-SA 4.0, Wikipedia contributors, abridged extracts retrieved `2026-12-02`):**
   - `public-snow-leopard.md` — Wikipedia contributors (`https://en.wikipedia.org/wiki/Snow_leopard`), CC BY-SA 4.0 (abridged)
   - `public-sea-otter.md` — Wikipedia contributors (`https://en.wikipedia.org/wiki/Sea_otter`), CC BY-SA 4.0 (abridged)
   - `public-monarch-butterfly.md` — Wikipedia contributors (`https://en.wikipedia.org/wiki/Monarch_butterfly`), CC BY-SA 4.0 (abridged)
   - `public-giant-pacific-octopus.md` — Wikipedia contributors (`https://en.wikipedia.org/wiki/Giant_Pacific_octopus`), CC BY-SA 4.0 (abridged)
2. **Invented Fictional Organization Documents ("Cascadia Wildlife Rescue & Sanctuary — CWRS"):**
   Written specifically for this evaluation to test D51's document-only question group and D61's three source kinds:
   - `org-policy-cwrs-intake-and-release.md` — **Board Policy (`BP-2026-01`)**, highest authority tier (`Board Policy`, Rank 80), owner-approved (`Approved`).
   - `org-sop-marine-mammal-rehab.md` — **Process Documentation (`SOP-404`)**, `Executive SOP` (Rank 60), default `Provisional` until process owner confirms; contains two intentional contradictions against `BP-2026-01` (sea otter quarantine duration/sign-off and shift-handoff log retention).
   - `org-decisions-2026-q1-field-notes.md` — **Q1 2026 Operational Decisions & Staff Field Notes**, `Department Practice` (Rank 40), containing steward-reviewed operational decisions (`D-104`, `D-109`, `D-112`, `D-115`) plus one single-employee field observation (`FN-2026-08`) that remains `Proposed` per D61.

## Artifacts Produced by Slice 4.4

- `drafted-questions-v1.json` — 60 questions (30 `MJ Canon` + 30 `CWRS Wildlife Rescue Canon`, split into D51's `general-knowledge` and `document-only` groups) drafted by **Google `gemini-2.5-flash`** (distinct from the OpenAI answering model) and committed at `370ad40570` **before** any answering run. The questions and labels remain unchanged across v1 and v2. *(Note: the 15 `MJ Canon` questions labelled `general-knowledge` ask for MemberJunction base tables and foreign keys, which is schema-specific rather than general knowledge; the label was fixed prior to answering and is kept as committed.)*
- `eval-report-v1.json` — Preserved first evaluation run record (`Google / gemini-2.5-flash` extractor & judge, `OpenAI / gpt-4o-mini-2024-07-18` answering model, all 120 answer texts stored).
- `eval-report-v2.json` — Methodologically corrected full rerun closing Review 9 findings `546–552`.

### What Changed Between `v1` and `v2` (Review 9 Findings `546–552` & Review 10 Findings `557–560`)

Run `v1` had five methodological flaws that `v2` eliminated while keeping the exact 60 committed questions from `370ad40570` untouched: (1) `v1` passed `SeedEntityNames` from the question file as an oracle on `MJ Canon`, whereas `v2` passes **only the question text** into `CanonContextResolver` with zero seeds (`546`, `557`); (2) `v1`'s answering system prompt contained a fixture-specific precedence hint ("Approved Board Policy outranks Provisional SOPs"), whereas `v2` uses a strictly neutral prompt (`"Answer the user question accurately and concisely."`) so precedence comes solely from `<canon_context>` (`547`, `557`); (3) `v1` passed raw `[[MJ: Graph Concepts|ID|Name]]` citation tokens to the pairwise judge, whereas `v2` strips all inline citation tokens and `<canon_*>` markup from both arms before judging while storing the unstripped answers in the report (`548`); (4) `v1` built the CWRS graph via a custom extraction call and regex-wired contradictions, whereas `v2` runs the real Content Pipeline (`SegmentStage` -> `TagStage` -> `GraphStage` -> `EntityGraphOverlayStore`) using the configured `Canon Extraction Strong` tier (`Google / Gemini 4 Neon`, D57) with no custom extraction prompt or regex contradiction wiring, promoting via Rule 6 `SettleCanonProposal` by D61 source kind (`549`); and (5) `v1` used Google as both extractor and judge, whereas `v2` enforces strict three-vendor separation (**Google** extractor/drafter, **OpenAI** answering model, **Mistral AI `mistral-large-latest`** blind pairwise judge) from a fresh empty scratch cache on a clean committed tree (`550–551`).

**Resolver change disclosure:** `CanonContextResolver` gained question-to-entity matching (for active `EntityMetadataEdgeProvider` graphs) and the structured `Graph Structure & Relationships` block (with full `IsFieldReadableByAll` field-level guards on entity nodes and edge descriptions, and `Injected`/`Cited` context-item telemetry) **after** run `v1`'s scores were seen, evaluated here on the same 60 committed questions from `370ad40570`.
