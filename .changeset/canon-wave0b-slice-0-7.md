---
"@memberjunction/core-actions": minor
---

Wave 0b Slice 0.7 (Canon Gap Alerts): seeds `Graph Context No Match` and `Graph Context Ambiguous Concept` `MJ: Audit Log Types` metadata (`metadata/audit-log-types/.canon-gap-alert-audit-types.json`) and updates `GetGraphContextAction` (`Get Graph Context`) to emit fault-isolated, non-blocking `MJ: Audit Logs` entries on `NO_MATCH` and `AMBIGUOUS_CONCEPT` resolutions capturing `graphName`, `question`, `resolution`, `candidates`, and `userId` for steward triage.
