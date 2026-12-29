---
'@memberjunction/ai-vectors-memory-server': patch
---

Approximate (HNSW) vector search finds rows it used to lose. usearch adds rows on several threads, which left up to 0.7% of them impossible to find in our measurements. An index build, and each update to an index, now checks that the rows it added can be found and adds the missing ones again. The background build takes two to three times as long.
