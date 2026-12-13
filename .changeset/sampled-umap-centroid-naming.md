---
"@memberjunction/clustering-engine": patch
---

Add streaming pipeline orchestration, sampled UMAP projection (`UmapSampleSize` / `ProjectionSampled` on centroids plus seeded stratified point samples), bounded-memory `O(k * m)` centroid-nearest representative selection (`BoundedClusterTopMSelector`) for LLM cluster naming, streaming Auto-K resolution, and 100K+ multi-domain integration verification.
