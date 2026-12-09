# Canon Optional Golden Demonstration Metadata (Decisions D51, D61, D75)

**Optional metadata only.** None of the graphs, content sources, or demonstration documents in this directory are part of `metadata/` or any default release migration. A host pushes this directory explicitly only when building the Canon answer-evaluation demonstration graph (`CWRS Wildlife Rescue Canon`).

## Pushing to a Host

```bash
mj sync push --dir metadata-optional/canon-eval-demo
```

This creates:
1. **`CWRS Wildlife Rescue Canon`** (`MJ: Graphs`, Canon graph type).
2. **Four `MJ: Content Sources`** wired to `CWRS Wildlife Rescue Canon` covering all D61 source kinds:
   - `CWRS Demo - Board Policy Documents` (`OrganizingPolicy` / `Board Policy`)
   - `CWRS Demo - Standard Operating Procedures` (`ProcessDocumentation` / `Executive SOP`)
   - `CWRS Demo - Staff Field Notes` (`EmployeeStatement` / `Department Practice`)
   - `CWRS Demo - Public Wildlife Reference` (`ReferenceDocumentation` / `Reference`)

Ingest the Markdown files under `documents/` through the Content Pipeline and settle proposals via Rule 6 to materialize the demonstration graph used by the 60-question D51 answer evaluation (`documents/drafted-questions-v1.json`).

## Provenance & CC BY-SA 4.0 Attribution (D75)

Every public reference article (`documents/public-*.md`) MUST carry:
- **Source URL** (original Wikipedia article URL)
- **Author / Attribution** (`Wikipedia contributors`)
- **Retrieval Date** (`YYYY-MM-DD`)
- **License** (`CC BY-SA 4.0`)

Attribution travels with the text wherever it is copied. CI and unit tests enforce this provenance contract via `ValidateDemoDocumentProvenance` and fail loudly if any public file is missing Source URL, Retrieval Date, or License.
