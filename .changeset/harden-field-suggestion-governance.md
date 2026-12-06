---
"@memberjunction/ai-core-plus": patch
"@memberjunction/core-entities-server": patch
"@memberjunction/core-actions": patch
"@memberjunction/server": patch
---

Harden field suggestion governance and documentation: enforce structured positional-locator validation on `EvidencePassageRef`, require server-stamped `SuggestionGroupID` scopes on create, block deferred `TransactionVariable` assignments on governed field-suggestion and anchored-conversation fields, require target-bound server-verified confidence provenance and `FieldName`/`ChangeType` correspondence for own-task auto-apply, refuse executing agents from directly accepting suggestions unconditionally, tighten group-verification reads to avoid unnecessary System-user lookups and compare ID sets, and pin Update-permission and non-agent-accept rules with unit tests.
