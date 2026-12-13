---
"@memberjunction/ai-vectors-memory": patch
"@memberjunction/clustering-engine": patch
---

Add deterministic Mulberry32 seeded PRNG (`CreateSeededRandom`) for reproducible K-Means++ initialization and DBSCAN tie-breaking, bound large-dataset silhouette scoring via configurable sampled evaluation (`SilhouetteSampleSize`, `silhouetteSampled`), and persist `Seed` and `SilhouetteSampleSize` through `ClusterConfig` and `ClusteringEngine` so saved `MJ: Cluster Analysis` records reload and re-run identically.
