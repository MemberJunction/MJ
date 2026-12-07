---
"@memberjunction/core": patch
"@memberjunction/generic-database-provider": patch
---

An audited query run (`AuditQueryRuns`, or `ForceAuditLog`) writes its audit log row with a null `EntityID`. It passed `''`, which is not a GUID, so every such insert failed ("Invalid GUID") and logged "Error saving audit log record". `CreateAuditLogRecord`'s entity ID is now optional.
