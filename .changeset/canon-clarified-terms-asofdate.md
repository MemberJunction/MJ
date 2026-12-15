---
"@memberjunction/core-entities": patch
"@memberjunction/ai-agents": patch
---

Add conversation-scoped `ClarifiedTerms` disambiguation memory (`CanonClarifiedTerms`) and deterministic zero-LLM `AsOfDate` time-intent parsing (`ParseCanonAsOfDate`) to `@memberjunction/core-entities`, and wire both helpers into `CanonContextResolver` (with opt-in `StickyClarifiedTerms` and `AutoParseAsOfDate`, per-turn visibility/FLS/`Use` re-verification, and D34 random-holdout exemption for user-clarified concepts) and `CanonSkipBridge`.
