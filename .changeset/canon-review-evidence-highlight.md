---
"@memberjunction/ai-agents": patch
"@memberjunction/ng-dashboards": patch
---

Canon reviewers now see the passage an extraction rests on. When a proposal's edge (or its concept's `SourcedFrom` edge) recorded located evidence, the review brief carries the cited chunk's passage with the quote marked (`CanonReviewBriefEvidenceLink.Highlight`), read as the proposer and within the target graph, with stored offsets re-checked against the chunk text. The Steward Review Queue renders it highlighted with how the quote matched, the markdown brief bolds it, and the graph explorer shows the quoted passage for each `SourcedFrom` chunk instead of a truncated chunk ID.
