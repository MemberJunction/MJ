---
"@memberjunction/communication-types": patch
"@memberjunction/communication-engine": patch
"@memberjunction/server": patch
---

Add per-user delegated OAuth sending support (`SendingEnvelope.DelegatedSender`) to `V2SendService` via an acyclic `V2DispatchConfig.ResolveDelegatedToken` callback wired in `MJServer` (`ConfigureCommsV2WorkQueue`), enforcing fail-closed caller authorization (self-send or System caller with explicit `AgentID`), mailbox `From` override, `SaveToSentItems` forwarding, and strict non-replay guarantees on delegated logs.
