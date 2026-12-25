---
"@memberjunction/computer-use": patch
"@memberjunction/ai-ollama": patch
"@memberjunction/browser-extension-core": patch
---

Add Skyfall-inspired cross-platform grounding, deterministic replay self-healing, single-token logprob element selection with shuffled-list order-invariance checking, and veto-only safety gating.

- `@memberjunction/computer-use`: Added cross-platform `BaseUITreeProvider` (`@RegisterClass` / `ClassFactory`) and `PlaywrightDomTreeProvider`, `LogprobElementSelector` (51 single-token IDs + `none`, `< > |` delimiter sanitization, calibrated softmax + deterministic shuffled-candidate consistency pass), `VetoOnlySafetyGate` (strict veto-only asymmetry, risky-dialog & DOM prompt-injection detection, single-token `yes`/`no` log-odds), plus upgraded `ReresolveTarget` (UI control synonyms + `SettleTwinByRowProximity`) and task-ranked `SerializeInteractiveElements`.
- `@memberjunction/ai-ollama`: Wired `includeLogProbs` / `topLogProbs` forwarding and `ChatResultLogProbs` mapping in `OllamaLLM`.
- `@memberjunction/browser-extension-core`: Added `CreateVetoOnlyPreActSupervisorHook` wrapping `PreActSupervisorHook` with strict veto-only safety enforcement.
