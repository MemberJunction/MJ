---
"@memberjunction/ai-core-plus": patch
"@memberjunction/core-entities-server": patch
"@memberjunction/core-actions": patch
"@memberjunction/server": patch
---

Harden field suggestion governance and documentation:
- Enforce structured positional-locator validation on `EvidencePassageRef` (and evidence pair integrity) on create and whenever evidence fields are modified, while preserving saveability of existing legacy rows when only non-evidence fields change.
- Require server-stamped `SuggestionGroupID` scopes on create, require explicit `confidenceVerified: true` (failing closed when omitted or false) with target-bound server-verified confidence provenance and `FieldName`/`ChangeType` correspondence for own-task auto-apply, and refuse executing agents from directly accepting suggestions unconditionally.
- Add `TransactionVariable` `'Use'` guards on `MJ: Conversations`, `MJ: Comments`, and `MJ: Field Suggestions` (across the IS-A chain) refusing non-System deferred assignments to governed anchor, comment, and suggestion fields — including `LinkedRecordID` on anchored comments created in the same transaction group.
- Require `ContextCurrentUser` on Database-provider saves and deletes for `MJ: Field Suggestions` (and `TransactionVariable` checks on `MJ: Comments`), removing fallback to `provider.CurrentUser`.
- Remove the `ReplayOnly` authorization bypass from `MJFieldSuggestionEntityServer.Delete`.
- Register `mj: comments` and `mj: field suggestions` in `ResolverBase` `ENTITIES_THAT_ALWAYS_LOAD_STORED_ROW`, tighten group-verification reads to avoid unnecessary System-user lookups and compare ID sets, and pin Update-permission (Accept/Reject/Undo, including target-record Update-RLS) and non-agent-accept rules with unit tests.
