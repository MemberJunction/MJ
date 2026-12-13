---
"@memberjunction/integration-test-suite": patch
---

Update `IT129.NTC4` (`native-tool-calling-live`) to recognize unloaded local LM Studio models as unavailable, prefer hosted capability-gate candidates before local daemons, and fail loudly if zero candidates execute rather than crashing on candidate #1 (`qwen/qwen3-14b`) or passing vacuously.
