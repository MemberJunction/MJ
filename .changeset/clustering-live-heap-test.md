---
"@memberjunction/clustering-engine": patch
---

Make the 100K-vector memory test reliable. It now measures memory still in use after a forced garbage collection, while vectors are being streamed, so it no longer fails on collection timing and does fail when the pipeline keeps every vector.
