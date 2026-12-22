---
"@memberjunction/core": minor
"@memberjunction/ai-gemini": minor
"@memberjunction/ai-realtime-client": minor
"@memberjunction/realtime-runtime": minor
"@memberjunction/ai-agents": minor
"@memberjunction/server": minor
"@memberjunction/ng-conversations": minor
---

Fix Gemini Live non-blocking tool protocol mismatch, lift voice hang-up and capture-stop tools to L0 `RealtimeSessionRuntime`, add async fire-and-return desktop `run_goal` with instant auto-preemption and ambient frame pausing, reduce slow-tool dead air, fold desktop control instructions at session mint, and parallelize realtime startup on client and server.
