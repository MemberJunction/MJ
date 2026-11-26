---
"@memberjunction/integration-test-suite": patch
---

The scripted (TestLLM) agent runs of PB7–PB9 turn decision discovery off per run (`data.__agentTypePromptParams`, trusted run data), keeping the rest of the agent's own params. MJ ships Sage with `decisionsEnabled` and `decisionDiscovery` on, so every PB7 run started an `Agent discovery` decision call that reached the same TestLLM: it either took a scripted reply meant for a turn or timed out and added a failed Decision step, and PB7's step tree and stored bytes (PB18's ceiling) no longer matched what the benchmark measures.
