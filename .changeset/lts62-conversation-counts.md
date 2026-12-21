---
"@memberjunction/core-entities-server": patch
"@memberjunction/core-entities": patch
"@memberjunction/postgresql-dataprovider": patch
---

Security fix in conversation access (counts), ported from `next`: scope conversation counts and pages in SQL so a grid can page through every readable conversation, report a conversation count that cannot be checked as failed, and check the linked records of comment threads in bulk. The PostgreSQL provider prepares filters with many string literals in linear time.
