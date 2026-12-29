---
'@memberjunction/ai-vectors-memory-server': patch
---

Approximate (HNSW) vector search no longer loses rows. usearch adds rows on several threads, which left up to 0.7% of them impossible to find in our measurements. An index build, and each update to an index, now checks that every row it added can be found and adds the missing ones again.
