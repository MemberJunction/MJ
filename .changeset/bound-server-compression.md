---
"@memberjunction/server": patch
"@memberjunction/generic-database-provider": patch
---

Move large response compression misses to a bounded asynchronous queue, share identical work and preserve negotiated encodings under load. Read each columnar cell once. Avoid scanning entity permissions when they cannot change which base tables require row-level security.
