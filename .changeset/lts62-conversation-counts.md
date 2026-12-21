---
"@memberjunction/core-entities-server": patch
"@memberjunction/core-entities": patch
---

Security fix in conversation access (counts), ported from `next`: scope conversation counts and pages in SQL, and check the linked records of comment threads in bulk.
