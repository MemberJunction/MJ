---
"@memberjunction/clustering-engine": patch
---

Add `RemoteEMeansClusterDriver` (`@RegisterClass(BaseClusterAlgorithm, 'RemoteEMeans')`) and an optional standalone URL-configured Python FastAPI/Faiss e-means HTTP service (`services/emeans/`). Supports incremental chunked binary Float32 streaming sessions (`ClusterStream`), cosine-to-L2 batch normalization and centroid re-normalization, deterministic `Seed` forwarding, SSRF/credential-redaction guards, typed `RemoteEMeansError` handling, and cross-stack integration fixtures.
