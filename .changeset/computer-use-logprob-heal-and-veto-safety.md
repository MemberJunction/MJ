---
"@memberjunction/computer-use": patch
"@memberjunction/computer-use-engine": patch
"@memberjunction/ai-ollama": patch
"@memberjunction/browser-extension-core": patch
---

Add cross-platform UI tree grounding, deterministic replay self-healing enhancements, calibrated single-token logprob element selection with shuffled-list order-invariance checking, veto-only pre-action safety gating, and full browser regression-suite wiring.

- `@memberjunction/computer-use`: Added cross-platform `BaseUITreeProvider` (`RegisterUITreeProvider` / `CreateUITreeProvider` registry) and `PlaywrightDomTreeProvider`, browser-safe `@memberjunction/computer-use/safety` subpath, `LogprobElementSelector` (51 single-token IDs + `none`, `< > |` delimiter sanitization, calibrated softmax + deterministic shuffled-candidate consistency pass), `VetoOnlySafetyGate` (strict veto-only asymmetry, risky-dialog & DOM prompt-injection detection, single-token `yes`/`no` log-odds) wired opt-in via `RunComputerUseParams.VetoSafetyGate`, plus toggleable `ReresolveTarget` upgrades (UI control synonyms + `SettleTwinByRowProximity`) and task-ranked `SerializeInteractiveElements`.
- `@memberjunction/computer-use-engine`: Wired deterministic grounding enhancements (ON by default via `MJ_COMPUTER_USE_DETERMINISTIC_GROUNDING`), opt-in logprob self-heal (`MJ_COMPUTER_USE_LOGPROB_HEAL`, `MJ_COMPUTER_USE_LOGPROB_MODEL`, `MJ_COMPUTER_USE_LOGPROB_ENDPOINT`, `MJ_COMPUTER_USE_LOGPROB_PROVIDER`) resolving local `llama-server` / Ollama / OpenAI / MJ `AI Models`, and opt-in `VetoOnlySafetyGate` (`MJ_COMPUTER_USE_VETO_SAFETY`) into `ComputerUseTestDriver` and `MJComputerUseEngine`.
- `@memberjunction/ai-ollama`: Wired `includeLogProbs` / `topLogProbs` forwarding and `ChatResultLogProbs` mapping in `OllamaLLM`.
- `@memberjunction/browser-extension-core`: Added `CreateVetoOnlyPreActSupervisorHook` wrapping `PreActSupervisorHook` with strict veto-only safety enforcement.
