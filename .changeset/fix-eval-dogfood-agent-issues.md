---
"@memberjunction/core": minor
"@memberjunction/ai": minor
"@memberjunction/ai-engine-base": minor
"@memberjunction/aiengine": minor
"@memberjunction/ai-prompts": minor
"@memberjunction/ai-agents": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/testing-engine": minor
---

Fix empirical agent-framework and core-agent issues uncovered by `EVAL-DOGFOOD-1`:

- Raise `DECISION_DISCOVERY_TIMEOUT_MS` from `1500ms` to `10000ms` and support optional `decisionDiscoveryTimeoutMS` override in `LoopAgentPromptParams` so live `Calibrated Decision` / `LLM Decision` calls complete without cancelling mid-flight.
- Add shared `CreateRegisteredLLMInstance()` helper in `@memberjunction/aiengine` (used by both `AIEngine.PrepareLLMInstance` and `AIPromptRunner.executeModel`) around `ClassFactory.CreateInstance<BaseLLM>` so missing/abstract `BaseLLM` fallbacks fail fast with an actionable `Missing LLM provider registration` error. When zero `BaseLLM` providers are registered process-wide, the error carries non-circular `Fatal` / `canFailover: false` `errorInfo` to stop failover immediately; when other drivers exist, it carries `Retriable` / `canFailover: true` with `skipVendorInFailover` and `immediateFailover` so failover continues to the next registered provider. Updated `AgentStepValidationHelper.IsFatalPromptError` to treat the process-wide zero-registration and abstract-fallback (`nonStreamingChatCompletion is not a function`) errors as fatal while keeping per-driver runtime errors failover-eligible. Added regression test coverage in `ErrorAnalyzer` (`@memberjunction/ai`).
- Avoid noisy `No JSON found in the input.` and `Failed to parse JSON response in LoopAgentType` logs on valid `NativeImplicit` plain-text Markdown completions in `AIPromptRunner.parsesAsJSON` and `LoopAgentType.DetermineNextStep`, while preserving parse errors on malformed JSON envelope attempts.
- Declare `LLMDecision.RequiresAPIKey = false` and add `AIEngineBase.IsVirtualCompositeModelVendor` to suppress false-alarm empty-key and missing-cost-config warnings for internal virtual composite drivers (`LLMDecision`, `DecisionReranker`) while preserving real warnings for external vendors.
- Always supply a non-empty `agentBaseAgentName` (falling back to `agent.Name` when running a base agent) in `AgentPromptCatalogAndNarrowingHelper` because `MJTemplateEntityExtended.ValidateTemplateInput` treats empty strings as missing for required params referenced inside conditionals — eliminating the `Parameter agentBaseAgentName is required` warning on `Chief of Staff - System Prompt`.
- Tighten `Chief of Staff` and `Sage` prompt templates: preserve independent non-overridable Legal/Compliance/Security governance gates on refusal, require ranked priority rationale + concrete owners/deadlines + closing decision ask, reinforce `Research Agent` delegation for deep multi-source research, and prohibit inventing unverified MJ paths or UI menu items.
