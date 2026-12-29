---
"@memberjunction/sqlserver-dataprovider": patch
"@memberjunction/ai-agents": patch
---

Add bounded jittered retry on transient SQL Server deadlocks (Error 1205) for auto-commit queries and single-statement saves in `@memberjunction/sqlserver-dataprovider` while strictly preserving explicit transaction atomicity (never retrying inner statements when a `sql.Transaction` is active). Add step-level transient DB retry in `AgentRunner.ProcessAgentArtifacts` and transactional retry in `createArtifactWithVersion` so already-saved `Artifact` and `ArtifactVersion` records are reused without creating duplicate rows, and surface permanent artifact persistence failures via structured logging, `ConversationDetail.Error`, and `RunAgentInConversation`'s return payload.
