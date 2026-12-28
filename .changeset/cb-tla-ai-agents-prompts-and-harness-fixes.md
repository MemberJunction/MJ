---
"@memberjunction/ai": patch
"@memberjunction/ai-agent-harness": patch
"@memberjunction/ai-agents": patch
"@memberjunction/ai-core-plus": patch
"@memberjunction/ai-mcp-client": patch
"@memberjunction/ai-prompts": patch
"@memberjunction/aiengine": patch
"@memberjunction/computer-use": patch
"@memberjunction/computer-use-engine": patch
---

Fix concurrency, cancellation, cache isolation, checkpoint/lease coordination, and lifecycle state bugs across AI core, agent execution, prompt execution, MCP client, agent harness, and computer-use packages:

- `@memberjunction/ai`: Fence `RealtimeReconnectController` reentrant reconnects and `Reset()` generations, enforce pinned-head char budgets in `RealtimeConversationMemory` after middle eviction, and track `AITransportManager` fetch slots in a stack with single-close guards.
- `@memberjunction/ai-agent-harness`: Add cross-process lockfile synchronization with stale-PID recovery for account pool mutations, clean up provisioned sandboxes/leases/checkpoints on startup and failover failures, abort and cancel remote cloud sessions when `EndSession()` races with active turns, separate step-boundary from hibernation checkpoint tags, and await distributed coordinator lease release before freeing local workspace leases.
- `@memberjunction/ai-agents`: Abort externally cancelled runs and snapshot tracked entries before awaiting in `AgentRunWatchdog`, claim a paused run with a saved resume claim before `Limits.ResumePausedRun` dispatches its worker, so one caller resumes it, only the worker that holds the claim can start, and a run whose worker did not start can be resumed again, save the run on a provider instance of its own during the resume, so a refused save of the worker does not undo it, guard `NotetakerAudioRetentionService` shard purges with a purge lease that keeps the status of an expired failed session, and preserve tree/workflow budget caps on checkpoint resume.
- `@memberjunction/ai-core-plus`: Guard `AgentUserPolicyEngine` cache writes with invalidation epochs and consume `MJAIAgentRunEntityExtended` trusted cancellation marks atomically on `Save()` entry.
- `@memberjunction/ai-mcp-client`: Serialize `TestConnection` on the connection queue using an isolated probe when disconnected so concurrent active connections are never torn down, and record the outcome of the test on the connection.
- `@memberjunction/ai-prompts`: Track and finalize errored/cancelled `AIPromptRun` records in `ExecutePrompt`, wait for parent parallel run inserts before launching child runs, preserve in-flight run tracking across `FlushPendingSaves()`, drain in-flight tasks on parallel cancellation, and treat a failure as cancelled only when the caller cancelled it, not when the error text contains the word.
- `@memberjunction/aiengine`: Gate `AIEngine.Config()` and `EnsureLoaded()` on combined `this.Loaded` (`this._loaded && this.Base.Loaded`) and only mark `this._loaded = this.Base.Loaded` so transient `AIEngineBase` partial-load failures retry on subsequent calls.
- `@memberjunction/computer-use`: Retain/release browser refs synchronously around context creation and recycling, enforce atomic mutating-effect reservation and observation expiry re-checks in `GuardedStepExecutor`, isolate checkpoint judge caches, use a dedicated signal for `forceFinalJudge` on step deadlines, and scope cancellation per `RunContext`.
- `@memberjunction/computer-use-engine`: Isolate `Run()`/`Replay()` invocation state and media persistence correlation in `MJComputerUseEngine`, and prevent timed-out or cancelled replays from falling back to LLM execution in `ComputerUseTestDriver`.
