---
"@memberjunction/content-pipeline": minor
"@memberjunction/content-pipeline-base": minor
---

Canon extraction now grounds every concept and edge in a verbatim quote from the section it came from. The `Graph Concept Extraction` prompt asks for an `evidenceQuote`, and the validator locates it in the section text without an LLM (exact, normalized, then an in-order fuzzy word match, after Google LangExtract's resolver). The result is stored as `{ "Evidence": { Status, Quote, SourceText, StartOffset, EndOffset, Coverage } }` on the `SourcedFrom` edge's `Attributes`, and the citation excerpt is now the matching source passage instead of the start of the model's own description. A quote that cannot be found caps the item's confidence at 0.5; set `GraphRejectUngroundedEvidence: true` on the content source to reject such items instead.
