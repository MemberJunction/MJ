---
"@memberjunction/ai-vectors-memory": patch
"@memberjunction/clustering-engine": patch
---

Upgrade `SuggestK` to default to bounded sampled silhouette selection (alongside `xmeans` and `elbow`), add BIC-guided recursive X-means splitting when `K` is omitted or `AutoK` is enabled in `ClusterConfig`, instrument `ClusteringEngine` with per-stage `StageTimingsMs` latency telemetry, and add an `n = 500 / 5K / 50K` stage benchmark harness.
