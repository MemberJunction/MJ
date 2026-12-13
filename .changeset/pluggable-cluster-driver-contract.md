---
"@memberjunction/clustering-engine": patch
---

Add the pluggable `IClusterAlgorithmDriver` / `BaseClusterAlgorithm` driver contract, `ClusterDriverCapabilities`, `ClusterDriverContext`, and `VectorClusterResult` to `@memberjunction/clustering-engine`, along with the default `InProcessClusterDriver` registered with `MJGlobal.Instance.ClassFactory` under `'InProcess'`.
