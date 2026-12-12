# Canon Optional Golden Demonstration Metadata (Decisions D51, D61, D75)

**Optional metadata only.** None of the graphs, content sources, or demonstration documents in this directory are part of `metadata/` or any default release migration. A host pushes this directory explicitly only when building the Canon answer-evaluation demonstration graph (`CWRS Wildlife Rescue Canon`).

## Pushing to a Host

```bash
mj sync push --dir metadata-optional/canon-eval-demo
```

This creates:
1. **`CWRS Wildlife Rescue Canon`** (`MJ: Graphs`, Canon graph type).
2. **Five `MJ: Content Sources`** wired to `CWRS Wildlife Rescue Canon` covering all D61 source kinds:
   - `CWRS Demo - Board Policy Documents` (`OrganizingPolicy` / `Board Policy`)
   - `CWRS Demo - Standard Operating Procedures` (`ProcessDocumentation` / `Executive SOP`)
   - `CWRS Demo - Staff Field Notes` (`EmployeeStatement` / `Department Practice`)
   - `CWRS Demo - Public Wildlife Reference` (`ReferenceDocumentation` / `Reference`)
   - `CWRS Demo - Volunteer and Facility Handbook` (`ProcessDocumentation` / `Executive SOP`): the one PDF
     source. Besides the graph overlay it sets `SectionSummaries.Enabled`, so the Section Summary record
     process summarizes the handbook's sections. See [The handbook PDF](#the-handbook-pdf).

Ingest the Markdown files and the handbook PDF under `documents/` through the Content Pipeline and settle proposals via Rule 6 to materialize the demonstration graph used by the 60-question D51 answer evaluation (`documents/drafted-questions-v1.json`).

## The handbook PDF

`documents/org-handbook-cwrs-volunteer-facility.pdf` is a fictional 11-page staff handbook with a 15-entry
bookmark outline (five top-level sections, ten subsections). It tests the document-structure work: pages,
headings taken from a PDF outline, the section outline, section summaries and section retrieval.

- **The spec is the source.** The PDF is built from
  `documents/org-handbook-cwrs-volunteer-facility.pdf-spec.json` (pages as lines of ASCII text, plus the
  outline) by `BuildCwrsHandbookPdf` in `@memberjunction/integration-test-suite`
  (`src/checks/document-structure-world.ts`), which uses `BuildFixturePdf` from
  `@memberjunction/unit-testing`. Both files are committed.
- **Two deliberate edge cases.** Page 1 opens with cover text (organization, title, edition) before the
  first heading, so the outline starts with a short untitled section. Page 11 prints no heading line, so
  the extractor has to insert the `Emergency Contacts` bookmark as a heading.
- **Questions.** `documents/document-structure-questions-v1.json` holds 12 questions (`DS-01` to `DS-12`),
  each with the expected heading path, the expected pages and a phrase the answer contains.

To change the handbook, edit the spec, then regenerate the PDF:

```bash
cd packages/TestingFramework/integration-test-suite && pnpm run build && node dist/checks/document-structure-world.js --write
```

`src/__tests__/document-structure-world.test.ts` in that package fails while the committed PDF and its spec
disagree.

`IT237 - Document Structure: Pages, Outlines and Sections` (bundle `document-structure`, checks DS1 to DS6)
builds the same PDF from the spec, serves it from an in-memory test source and runs it through the real
pipeline. It checks the pages, the outline, both outline actions, the `Document Structure` graph, the
section summaries (with the model call stubbed) and the 12 questions, and runs the document retrieval
benchmark over the extracted chunks. It does not need this directory to be pushed.

## Provenance & CC BY-SA 4.0 Attribution (D75)

Every public reference article (`documents/public-*.md`) MUST carry:
- **Source URL** (original Wikipedia article URL)
- **Author / Attribution** (`Wikipedia contributors`)
- **Retrieval Date** (`YYYY-MM-DD`)
- **License** (`CC BY-SA 4.0`)

Attribution travels with the text wherever it is copied. CI and unit tests enforce this provenance contract via `ValidateDemoDocumentProvenance` and fail loudly if any public file is missing Source URL, Retrieval Date, or License.
