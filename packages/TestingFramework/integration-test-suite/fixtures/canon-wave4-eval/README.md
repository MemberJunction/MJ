# Canon Wave 4 Slice 4.4 — Demonstration Evaluation Corpus (D51 / D61)

**Test material only.** Nothing in this directory is seeded into `metadata/`, shipped in any published npm package (`@memberjunction/integration-test-suite` is `"private": true`), or registered as product data.

## Structure (D51 & D61)

1. **Public Reference Articles (CC BY-SA 4.0, retrieved `2026-12-02`):**
   - `public-snow-leopard.md` — Wikipedia (`https://en.wikipedia.org/wiki/Snow_leopard`), CC BY-SA 4.0
   - `public-sea-otter.md` — Wikipedia (`https://en.wikipedia.org/wiki/Sea_otter`), CC BY-SA 4.0
   - `public-monarch-butterfly.md` — Wikipedia (`https://en.wikipedia.org/wiki/Monarch_butterfly`), CC BY-SA 4.0
   - `public-giant-pacific-octopus.md` — Wikipedia (`https://en.wikipedia.org/wiki/Giant_Pacific_octopus`), CC BY-SA 4.0
2. **Invented Fictional Organization Documents ("Cascadia Wildlife Rescue & Sanctuary — CWRS"):**
   Written specifically for this evaluation to test D51's document-only question group and D61's three source kinds:
   - `org-policy-cwrs-intake-and-release.md` — **Board Policy (`BP-2026-01`)**, highest authority tier (`Authoritative`), owner-approved (`Approved`).
   - `org-sop-marine-mammal-rehab.md` — **Process Documentation (`SOP-404`)**, default `Provisional` until process owner confirms; contains two intentional contradictions against `BP-2026-01` (sea otter quarantine duration/sign-off and shift-handoff log retention).
   - `org-decisions-2026-q1-field-notes.md` — **Q1 2026 Operational Decisions & Staff Field Notes**, containing steward-reviewed operational decisions (`D-104`, `D-109`, `D-112`, `D-115`) plus one single-employee field observation (`FN-2026-08`) that remains `Proposed` per D61.

## Artifacts Produced by Slice 4.4

- `drafted-questions-v1.json` — 60 questions (30 `MJ Canon` + 30 `CWRS Wildlife Rescue Canon`, split into D51's `general-knowledge` and `document-only` groups) drafted by a non-answering vendor model (`Anthropic / claude-haiku-4-5-20251001`) and committed **before** the answering stage runs.
- `eval-report-v1.json` — Complete single-run evaluation record containing exact runtime model IDs, call counts, token totals and measured USD cost per stage, every Canon ON & Canon OFF answer text (all 120 answers), both-order pairwise judge verdicts, and scores split by graph and by D51 question group.
