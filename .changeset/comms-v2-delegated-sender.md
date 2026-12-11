---
"@memberjunction/communication-types": patch
"@memberjunction/communication-engine": patch
"@memberjunction/core-actions": patch
"@memberjunction/entity-communications-server": patch
"@memberjunction/server": patch
---

Add per-user delegated OAuth sending support (`SendingEnvelope.DelegatedSender`) to `CommunicationSendService` via an acyclic `CommunicationDispatchConfig.ResolveDelegatedToken` callback wired in `MJServer` (`ConfigureCommsWorkQueue`), enforcing fail-closed caller authorization (self-send or System caller with explicit `AgentID`), per-provider send-scope enforcement (including `Token.GrantedScopes` pre-checks), mailbox `From` override, `SaveToSentItems` forwarding, asynchronous work-queue refusal across `CommunicationSendService.Send`, `TemplatedCommunicationService.RenderAndSend`, and `CommsDispatchWorkHandler`/`CommsRenderWorkHandler`, and strict non-replay guarantees on delegated logs.
