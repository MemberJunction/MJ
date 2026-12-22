---
"@memberjunction/ai": patch
"@memberjunction/ai-agent-harness": patch
"@memberjunction/ai-agents": patch
"@memberjunction/ai-core-plus": patch
"@memberjunction/ai-mcp-client": patch
"@memberjunction/ai-prompts": patch
"@memberjunction/computer-use": patch
"@memberjunction/computer-use-engine": patch
---

Fix concurrency, cancellation, cache isolation, checkpoint/lease coordination, and lifecycle state bugs across AI core, agent execution, prompt execution, MCP client, agent harness, and computer-use packages:

- `@memberjunction/ai`: Fence `RealtimeReconnectController` reentrant reconnects and `Reset()` generations, enforce pinned-head char budgets in `RealtimeConversationMemory` after middle eviction, and track `AITransportManager` fetch slots in a stack with single-close guards.
- `@memberjunction/ai-agent-harness`: Add cross-process lockfile synchronization with stale-PID recovery for account pool mutations, clean up provisioned sandboxes/leases/checkpoints on startup and failover failures, abort and cancel remote cloud sessions when `EndSession()` races with active turns, separate step-boundary from hibernation checkpoint tags, and await distributed coordinator lease release before freeing local workspace leases.
- `@memberjunction/ai-agents`: Abort externally cancelled runs and snapshot tracked entries before awaiting in `AgentRunWatchdog`, prevent duplicate resume worker dispatch and enforce optimistic concurrency checks in `Limits.ResumePausedRun`, guard `NotetakerAudioRetentionService` shard purges with lease-aware concurrency checks, and preserve tree/workflow budget caps on checkpoint resume.
- `@memberjunction/ai-core-plus`: Guard `AgentUserPolicyEngine` cache writes with invalidation epochs and consume `MJAIAgentRunEntityExtended` trusted cancellation marks atomically on `Save()` entry.
- `@memberjunction/ai-mcp-client`: Serialize `TestConnection` on the connection queue using an isolated probe when disconnected so concurrent active connections are never torn down.
- `@memberjunction/ai-prompts`: Track and finalize errored/cancelled `AIPromptRun` records in `ExecutePrompt`, wait for parent parallel run inserts before launching child runs, preserve in-flight run tracking across `FlushPendingSaves()`, and drain in-flight tasks on parallel cancellation.
- `@memberjunction/computer-use`: Retain/release browser refs synchronously around context creation and recycling, enforce atomic mutating-effect reservation and observation expiry re-checks in `GuardedStepExecutor`, isolate checkpoint judge caches, use a dedicated signal for `forceFinalJudge` on step deadlines, and scope cancellation per `RunContext`.
- `@memberjunction/computer-use-engine`: Isolate `Run()`/`Replay()` invocation state and media persistence correlation in `MJComputerUseEngine`, and prevent timed-out or cancelled replays from falling back to LLM execution in `ComputerUseTestDriver`.
