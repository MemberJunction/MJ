---
"@memberjunction/core": minor
"@memberjunction/ai": minor
"@memberjunction/ai-engine-base": minor
"@memberjunction/aiengine": minor
"@memberjunction/ai-prompts": minor
"@memberjunction/ai-agents": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/testing-engine": minor
"@memberjunction/ai-reranker": minor
---

Fix empirical agent-framework and core-agent issues uncovered by `EVAL-DOGFOOD-1`:

- Raise `DEFAULT_DECISION_DISCOVERY_TIMEOUT_MS` (aliased as `DECISION_DISCOVERY_TIMEOUT_MS`) from `1500ms` to `10000ms` and support optional `decisionDiscoveryTimeoutMS` override in `LoopAgentPromptParams` (clamped via `ClampDecisionDiscoveryTimeoutMS` to ≥ 1ms) so live `Calibrated Decision` / `LLM Decision` calls complete without cancelling mid-flight. **Behavior trade-off:** agents with `decisionDiscovery: true` may wait up to 10s before their first prompt when a decision call is slow or hangs. Offline Decision Evals still measure against the global `DECISION_DISCOVERY_TIMEOUT_MS` constant.
- Add shared `CreateRegisteredLLMInstance()` helper in `@memberjunction/aiengine` (strongly typed with `OpenAICompatibleProviderSettings`, used by both `AIEngine.PrepareLLMInstance` and `AIPromptRunner.executeModel`) around `ClassFactory.CreateInstance<BaseLLM>` so missing/abstract `BaseLLM` fallbacks fail fast with an actionable `Missing LLM provider registration` error. When zero `BaseLLM` providers are registered process-wide, the error carries non-circular `Fatal` / `canFailover: false` `errorInfo` to stop failover immediately; when other drivers exist, it carries `Retriable` / `canFailover: true` with `skipVendorInFailover` and `immediateFailover` so failover continues to the next registered provider. Updated `AgentStepValidationHelper.IsFatalPromptError` to treat the process-wide zero-registration and abstract-fallback (`nonStreamingChatCompletion is not a function`) errors as fatal while keeping per-driver runtime errors failover-eligible.
- Add shared `MayContainJSONPayload()` helper in `@memberjunction/ai` (true only for code fences, leading `{`/`[`, or inline `{"` openings — not Markdown links `[text](url)`, checkboxes `- [ ]`, or citations `[1]`) and use it in both `AIPromptRunner.parsesAsJSON` and `LoopAgentType.DetermineNextStep` to eliminate noisy `No JSON found in the input.` and `Failed to parse JSON response in LoopAgentType` logs on valid `NativeImplicit` Markdown replies while still parsing prose-wrapped JSON fences and malformed envelopes.
- Declare `LLMDecision.RequiresAPIKey = false`, `LLMDecision.RollsUpCostFromChildRuns = true`, and `DecisionReranker.RollsUpCostFromChildRuns = true`, and add `AIEngineBase.IsVirtualCompositeModelVendor` to suppress false-alarm empty-key and missing-cost-config warnings for internal virtual composite drivers while preserving real warnings for external vendors.
- Always supply a non-empty `agentBaseAgentName` (falling back to `agent.Name` when running a base agent) in `AgentPromptCatalogAndNarrowingHelper` because `MJTemplateEntityExtended.ValidateTemplateInput` treats empty strings as missing for required params referenced inside conditionals — eliminating the `Parameter agentBaseAgentName is required` warning on `Chief of Staff - System Prompt`.
- Tighten `Chief of Staff` and `Sage` prompt templates: preserve independent non-overridable Legal/Compliance/Security governance gates on refusal, require ranked priority rationale + concrete owners/deadlines + closing decision ask, reinforce `Research Agent` delegation for deep multi-source research, and prohibit inventing unverified MJ paths or UI menu items.
- Update `seededMetadataPush.test.ts` (`@memberjunction/core-entities-server`) to match the 3 legitimate `RunAsMetadataPush(` calls already present on `origin/next` (`#8185`), and update `DecisionEvalDriver.discovery.test.ts` / `discovery-eval-scorecard.test.ts` (`@memberjunction/testing-engine`) to reference `DECISION_DISCOVERY_TIMEOUT_MS`.
