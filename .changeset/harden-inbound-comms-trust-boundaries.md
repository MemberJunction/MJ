---
"@memberjunction/core-entities": minor
"@memberjunction/ai-core-plus": minor
"@memberjunction/ai-agents": minor
"@memberjunction/core-actions": minor
"@memberjunction/communication-engine": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/server": minor
"@memberjunction/scheduling-engine": minor
"@memberjunction/ng-dashboards": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/server-bootstrap-lite": minor
---

Harden inbound communication channels, reply governance, endpoint verification, turn provenance, and proactive research delegation:

- Enforce untrusted-sender action gating in code across wake routing, routine dispatch, agent action execution (`AgentActionExecutionHelper` + `CheckTaintedEgress`), sub-agent/handoff/checkpoint/task-graph propagation, native artifact tools, durable memory writes (`MemoryWriteManager` + `AgentTurnToolsAndFinishIfHelper` + `AgentNativeToolsAndPrefixCacheHelper`), and governed actions (`Reply To Inbound Message`, `Send Single Message`, field suggestion actions), while keeping owner-approved `Reply With Approval` flows working end-to-end via server-verified, single-use cryptographically bound `ApprovedRequestID` tokens consumed with optimistic concurrency enforcement (`ConcurrencyCheck: 'enforce'`).
- Restrict untrusted-sender action allowlist strictly to local read-only actions with zero outbound network/URL reach (removing `Summarize Content` and `Web Search` from the untrusted allowlist and marking `Summarize Content` with `Config.disallowWhenTainted = true`).
- Implement per-channel non-owner inbound message policy (`Settings.untrustedSenders`: `'Ignore'` [default] | `'NotifyOnly'` | `'DraftForApproval'`, `ResolveUntrustedSendersPolicy`) across server inbound routing (`CommsWorkQueueHandlers` + `InboundCommsWakeRouter`) and the My Agents Governance UI (`ChiefOfStaffGovernanceComponent`), ensuring non-owner senders never trigger autonomous replies even when a channel's `Mode` is `Reply Autonomous`.
- Preserve durable untrusted external provenance on persisted `MJ: Conversation Details` rows (`ExternalID` prefix `untrusted_external:`) so reloaded conversation history (`ConversationEngine.AssembleContextWindow`) retains `<untrusted_external_data>` wrapping on untrusted turns, withholds raw untrusted external content from subsequent trusted owner turns' LLM history, and excludes untrusted rows from offline Memory Manager extraction (`GetConversationsForMemoryManager` + `ExcludeUntrustedMessagesForMemoryExtraction`).
- Strip raw sender-controlled text (`subject`, `bodyPreview`, `senderAddress`, `messageID`, unwrapped coalesced summaries/pending events) from untrusted wake reasons and run payloads, framing untrusted inbound data strictly inside `<untrusted_external_data>`.
- Add `MJCommunicationLogEntityServer` (`Save` and `Delete` guards), trusted server ingress scope and attestation (`InboundCommsIngressGuard`), `Reply To Inbound Message` ingress attestation verification, and Sending-only `CreateRLSFilterID`/`UpdateRLSFilterID`/`DeleteRLSFilterID` permissions for non-System roles on `MJ: Communication Logs`.
  - **Upgrade note (existing inbound logs):** Pre-existing `Direction = 'Receiving'` rows in `MJ: Communication Logs` created before this change do not carry server ingress attestation, so `Reply To Inbound Message` refuses them fail-closed with `UNVERIFIED_INBOUND_LOG`.
  - **Attestation & verification signing keys:** Configure `MJ_COMMS_ATTESTATION_SECRET` (fallback `MJ_COMMS_HMAC_SECRET` / `MJ_INGRESS_HMAC_SECRET`) for HMAC-SHA256 signing of `ComplianceDecision` attestations, and `MJ_COMMS_VERIFICATION_SECRET` (fallback `MJ_COMMS_ATTESTATION_SECRET` / `MJ_COMMS_HMAC_SECRET` / `MJ_INGRESS_HMAC_SECRET` / ephemeral CSPRNG key with startup warning) for keyed HMAC-SHA256 verification-code digests.
  - **Upgrade note (pending verification codes):** Because verification-code digests upgraded to keyed HMAC-SHA256 (`v2:`), any pending pre-upgrade (`v1:` or unprefixed) verification codes must be re-sent after upgrading.
- Add `MJCommunicationEndpointEntityServer` ensuring channel-canonical server-computed `ValueHash`, immutable endpoint identity fields for non-System callers, transactional (or fail-safe revoke-before-save) revocation of linked principal verifications on System address updates or erasure, and stored-row baseline enforcement in `ResolverBase` for communication entities.
- Fail closed on endpoint query errors in `IsEndpointSuppressedForChannel`, restrict pre-auth webhook validation handshakes to documented providers with `text/plain` + `no-store` headers and token bounds, and enforce a serialized, concurrency-checked 5-attempt lockout on keyed HMAC-SHA256 6-digit endpoint verification challenges.
- Ensure `ApplyTurnSourceProvenanceToRun` always prepends the server's authoritative `[Source: <Name>] ` label regardless of message prefix content, and verify `ResolverBase` provenance refusal via unit tests.
- Harden `DefaultProactiveSubAgentRunner` and attention-pass proactive policy resolution so the server hard allowlist applies directly to target sub-agents, delegated runs receive `SecurityEnvelope` (`IsRunTainted: true`, `UntrustedExternalSender: true`), and transient policy lookup errors fail closed to `Off`.
