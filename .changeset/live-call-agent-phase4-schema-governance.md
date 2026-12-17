---
"@memberjunction/core": minor
"@memberjunction/actions-base": minor
"@memberjunction/core-entities": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/ai-agents": minor
"@memberjunction/server": minor
"@memberjunction/ng-base-application": minor
"@memberjunction/ng-core-entity-forms": minor
"@memberjunction/ng-dashboards": minor
"@memberjunction/ng-explorer-core": minor
---

Live Call Agent in the Notetaker (Phase 4 — Schema, Metadata, Org Governance & Deterministic Verification):
- Adds additive nullable FK column `NotetakerSession.LiveAgentSessionID` referencing `AIAgentSession(ID)` with filtered index, CodeGen SQL tail, and native PostgreSQL parity migration (`V202612091045__v6.3.x__Notetaker_Live_Call_Agent.{sql,pg.sql}`).
- Extends `IActionConfiguration` JSONType with `sideEffectLevel` (`'read' | 'write-recoverable' | 'irreversible'`) and seeds `Notetaker.Enabled` (`true`), `Notetaker.LiveCallAgent.Enabled` (fail-closed `false`), the `Cards` realtime channel, and the `Realtime Call - Rolling Summary Compactor` prompt.
- Protects `LiveAgentSessionID` in `SERVER_MANAGED_NOTETAKER_SESSION_FIELDS`, persists it durably via `AttachNotetakerLiveAgentSession`, and enforces org-level kill switches across `ApplicationManager`, `ShellComponent`, `NotetakerStudioResourceComponent`, Notetaker Remote Operations, `RealtimeClientSessionService`, and `RealtimeClientSessionResolver`.
- Adds unit tests across affected packages and deterministic (`$0`) cross-DB integration test `IT235`.
