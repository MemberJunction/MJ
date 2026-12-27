---
"@memberjunction/viewing-core": patch
---

Normalize SQL Server UTF-16 byte lengths for `nvarchar`/`nchar` fields in `ColumnLayoutCore` and prioritize contact/title metadata (`ExtendedType` for Email/Tel/Phone/URL and semantic column names) ahead of long memos so fields like `PrimaryEmail` (`nvarchar(500)` = 1000 bytes) and `PrimaryPhone` are not demoted to priority 90 in default grid layouts.
