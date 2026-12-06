---
"@memberjunction/server": patch
---

GetEntityRecordName and GetEntityRecordNames answer a record of an entity the caller cannot read as not found, instead of failing the request (or the whole batch).
