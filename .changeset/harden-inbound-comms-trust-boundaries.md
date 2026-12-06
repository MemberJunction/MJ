---
"@memberjunction/core": minor
"@memberjunction/ai-core-plus": minor
"@memberjunction/ai-agents": minor
"@memberjunction/core-actions": minor
"@memberjunction/communication-engine": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/server": minor
"@memberjunction/scheduling-engine": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/server-bootstrap-lite": minor
---

Harden inbound communication channels, reply governance, endpoint verification, turn provenance, and proactive research delegation:

- Enforce untrusted-sender action gating in code across wake routing, routine dispatch, agent action execution, sub-agent/handoff/checkpoint/task-graph propagation, native artifact tools, and governed actions (`Reply To Inbound Message`, `Send Single Message`, field suggestion actions), while framing untrusted inbound data strictly inside `<untrusted_external_data>` without interpolating sender-controlled text into wake instructions.
- Add `MJCommunicationLogEntityServer` (`Save` and `Delete` guards), trusted server ingress scope and attestation (`InboundCommsIngressGuard`), `Reply To Inbound Message` ingress attestation verification, and Sending-only `CreateRLSFilterID`/`UpdateRLSFilterID`/`DeleteRLSFilterID` permissions for non-System roles on `MJ: Communication Logs`.
- Add `MJCommunicationEndpointEntityServer` ensuring channel-canonical server-computed `ValueHash`, immutable endpoint identity fields for non-System callers, fail-closed revocation of linked principal verifications on System address updates or erasure, and stored-row baseline enforcement in `ResolverBase` for communication entities.
- Fail closed on endpoint query errors in `IsEndpointSuppressedForChannel`, restrict pre-auth webhook validation handshakes to documented providers with `text/plain` + `no-store` headers and token bounds, and enforce a serialized, concurrency-checked 5-attempt lockout on 6-digit endpoint verification challenges.
- Ensure `ApplyTurnSourceProvenanceToRun` always prepends the server's authoritative `[Source: <Name>] ` label regardless of message prefix content, and verify `ResolverBase` provenance refusal via unit tests.
- Harden `DefaultProactiveSubAgentRunner` and attention-pass policy resolution so the server hard allowlist applies directly to target sub-agents, delegated runs receive `SecurityEnvelope` (`IsRunTainted: true`, `UntrustedExternalSender: true`), and transient policy lookup errors fail closed to `Off`.
