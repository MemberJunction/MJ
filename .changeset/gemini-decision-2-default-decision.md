---
"@memberjunction/ai-agents": minor
"@memberjunction/ai-cloudflare": minor
"@memberjunction/ai-core-plus": minor
"@memberjunction/ai-engine-base": minor
"@memberjunction/ai-gemini": minor
"@memberjunction/ai-inception": minor
"@memberjunction/ai-openrouter": minor
"@memberjunction/ai-prompts": minor
"@memberjunction/ai-systemone": minor
"@memberjunction/ai-vector-dupe": minor
"@memberjunction/core": minor
"@memberjunction/integration-test-suite": minor
"@memberjunction/ng-conversations": minor
"@memberjunction/rubrics": minor
"@memberjunction/server": minor
"@memberjunction/testing-engine": minor
---

`Default Decision` now asks Gemini Decision 2 (Google) first, then Jev, then LLM Decision. A new prompt, `Calibrated Decision` (Jev, then LLM Decision), serves the features that act on fitted calibrations: conversation routing, agent discovery, the Memory Manager note gate and duplicate detection. Gemini Decision 2 has no calibrations yet.

On a host with a Google credential for `GeminiDecision` (for example `AI_VENDOR_API_KEY__GEMINIDECISION`), every other decision use (Run Decision, inline agent decisions, flow Decision steps, rubrics, content tagging, the decision reranker, the wake gate) is now answered by Gemini Decision 2. On text-only work it costs about twice what Jev does. The runner also counts a credential bound to the Google vendor, or a default `API Key` credential, as a Google credential. If that default key belongs to another vendor, each decision tries Google first, fails, and then moves to Jev; set a Google key or deactivate the Gemini Decision 2 binding in that case. Hosts with no such credential still get Jev, then LLM Decision; only the order of the power-matched fallbacks after them changes.

New loop agent prompt param `calibratedDecisionPromptName` (default `Calibrated Decision`). `decisionPromptName` no longer changes the prompt used by agent discovery or the note gate.

Applications outside this repo that compare a decision probability to a calibrated threshold must ask `Calibrated Decision`. BizApps Collaboration's space chat routing needs that change before a host takes this release.
