---
"@memberjunction/clustering-engine": patch
"@memberjunction/server-bootstrap": patch
"@memberjunction/server-bootstrap-lite": patch
---

Add the pluggable `IClusterAlgorithmDriver` / `BaseClusterAlgorithm` driver contract, `ClusterDriverCapabilities`, `ClusterDriverContext`, and `VectorClusterResult` to `@memberjunction/clustering-engine`, along with the default `InProcessClusterDriver` registered with `MJGlobal.Instance.ClassFactory` under `'InProcess'`, and register `@memberjunction/clustering-engine` in `@memberjunction/server-bootstrap` and `@memberjunction/server-bootstrap-lite` class-registration manifests.
