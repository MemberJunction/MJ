---
"@memberjunction/clustering-engine": patch
---

Route `ClusteringEngine` clustering execution through `MJGlobal.Instance.ClassFactory`-resolved `BaseClusterAlgorithm` drivers via `ResolveDriver`, supporting explicit `DriverKey` overrides, automatic `LargeScaleThreshold` / `LargeScaleDriverKey` routing with capability matching, `MaxInProcessVectors` safety checks, and `'InProcess'` fallback while preserving pipeline orchestration and small-n parity.
