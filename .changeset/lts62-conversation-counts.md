---
"@memberjunction/core-entities-server": patch
"@memberjunction/core-entities": patch
"@memberjunction/postgresql-dataprovider": patch
---

Security fix in conversation access (counts), ported from `next`: scope conversation counts and pages in SQL so a grid can page through every readable conversation, with counts that name only readable conversations, report a conversation count that cannot be checked as failed, and check the linked records of comment threads in bulk. Limits: a counted read checks at most 500,000 rows of comment threads and folder conversations, and names at most 100,000 readable ones (as one JSON array); past either limit, counts and pages agree but leave the rest out, and the server logs a warning. The PostgreSQL provider prepares filters with many string literals in linear time.
