---
"@memberjunction/ng-conversations": patch
---

Fix `TS2493` spec typecheck errors in `agent-turn-host-rules.test.ts` introduced in #7442 by typing the `AgentTurnHandler` mock with `vi.fn<AgentTurnHandler>(...)`.
