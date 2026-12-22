---
"@memberjunction/core": minor
"@memberjunction/ai": minor
"@memberjunction/ai-engine-base": minor
"@memberjunction/aiengine": minor
"@memberjunction/ai-prompts": minor
"@memberjunction/ai-agents": minor
"@memberjunction/core-entities-server": minor
---

Fix empirical agent-framework and core-agent issues uncovered by `EVAL-DOGFOOD-1`:

- Raise `DECISION_DISCOVERY_TIMEOUT_MS` from `1500ms` to `10000ms` and support optional `decisionDiscoveryTimeoutMS` override in `LoopAgentPromptParams` so live `Calibrated Decision` / `LLM Decision` calls complete without cancelling mid-flight.
- Fail fast with an actionable `Missing LLM provider registration` error in `AIPromptRunner` and `AIEngine` via `TryCreateInstance<BaseLLM>` (marking the error `Fatal` / non-failover when zero `BaseLLM` drivers are registered), classify non-transport JS `TypeError`s and missing registrations as `Fatal` / non-failover in `ErrorAnalyzer`, and treat them as fatal in `AgentStepValidationHelper.IsFatalPromptError` so `BaseAgent` stops immediately instead of retrying 10 steps.
- Avoid noisy `No JSON found in the input.` and `Failed to parse JSON response in LoopAgentType` logs on valid `NativeImplicit` plain-text Markdown completions in `AIPromptRunner.parsesAsJSON` and `LoopAgentType.DetermineNextStep`, while preserving parse errors on malformed JSON envelope attempts.
- Declare `LLMDecision.RequiresAPIKey = false` and add `AIEngineBase.IsVirtualCompositeModelVendor` to suppress false-alarm empty-key and missing-cost-config warnings for internal virtual composite drivers (`LLMDecision`, `DecisionReranker`) while preserving real warnings for external vendors.
- Always supply `agentBaseAgentName` (empty string when running a base agent) in `AgentPromptCatalogAndNarrowingHelper` to eliminate the `Parameter agentBaseAgentName is required` template warning on `Chief of Staff - System Prompt`.
- Tighten `Chief of Staff` and `Sage` prompt templates: preserve independent non-overridable Legal/Compliance/Security governance gates on refusal, require ranked priority rationale + concrete owners/deadlines + closing decision ask, reinforce `Research Agent` delegation for deep multi-source research, and prohibit inventing unverified MJ paths or UI menu items.
