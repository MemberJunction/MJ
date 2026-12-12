---
"@memberjunction/core": minor
"@memberjunction/content-pipeline": minor
"@memberjunction/unit-testing": minor
"@memberjunction/integration-test-suite": minor
---

A document retrieval benchmark and integration coverage for document structure and extraction evidence.

- `RunDocumentRetrievalBenchmark` (`@memberjunction/content-pipeline`) scores retrievers on whether they find the section and pages that answer a question, with two offline baselines (`PassageSearchRetriever`, `OutlineRetriever`) and an `IDocumentRetriever` interface for model-driven ones.
- `BuildFixturePdf` (`@memberjunction/unit-testing`) writes small deterministic PDFs, with a bookmark outline, for tests.
- New integration bundle `document-structure` (IT237, DS1–DS6) runs the CWRS Volunteer and Facility Handbook, a new 11-page PDF in the Canon demonstration world, through the real pipeline, both actions, the Document Structure graph and the Section Summary process, and checks the world's 12 retrieval questions against what was extracted. `canon-wave1b-extraction.W1B_24` checks extraction evidence end to end on a real database.
