---
'@memberjunction/ai-agents': patch
'@memberjunction/ai-agent-harness': patch
---

Propagate `'awaiting_feedback'` through `AgentRunLifecycleOutcome`, `AgentRunSetupHelper.DeriveRunOutcome`, and `HarnessAgentBase.finalizeRun`; persist confirmed versioned Substrate hibernation checkpoints onto `AIAgentRun.Data` and restore them on wake; surface checkpoint creation failures without falsely marking actors suspended; wire `checkpointOnStep` into verified step completion with accurate registry state sync; require concrete source snapshots and independent ephemeral lifetimes for `Concurrency: 'fork'`; and align sandbox provider persistence capability declarations.
