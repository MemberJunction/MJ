---
"@memberjunction/core": minor
"@memberjunction/ai-vectors-memory": minor
"@memberjunction/clustering-engine": minor
"@memberjunction/server": minor
"@memberjunction/core-actions": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/server-bootstrap-lite": minor
---

Add scalable clustering capabilities for MemberJunction (#6543):

- **Deterministic seeding, sampled silhouette & Auto-K** (`@memberjunction/ai-vectors-memory`, `@memberjunction/clustering-engine`): seeded Mulberry32 PRNG across K-Means++, DBSCAN tie-breaking, Elbow/Silhouette `SuggestK`, X-Means BIC splitting (`AutoK`), bounded sampled silhouette evaluation (`SilhouetteSampled`), and per-stage latency instrumentation (`StageTimingsMs`).
- **Pluggable cluster driver seam** (`@memberjunction/clustering-engine`, `@memberjunction/server-bootstrap`, `@memberjunction/server-bootstrap-lite`): `IClusterAlgorithmDriver` / `BaseClusterAlgorithm` registered via `ClassFactory`, default `InProcessClusterDriver`, automatic driver selection by config and corpus size, and regenerated server bootstrap class manifests.
- **Large-corpus streaming & remote e-means driver** (`@memberjunction/clustering-engine`): keyset-paged `AfterKey` `StreamVectors` on `EntityDocumentVectorSource`, L2 cosine normalization (`VectorNormalization`), bounded reservoir sampling (`StreamingSampling`), sampled UMAP projection (`UmapSampleSize`), centroid-nearest representative selection, `RemoteEMeansClusterDriver` with SSRF/redirect protections, and optional standalone Python Faiss e-means service (`packages/AI/Clustering/services/emeans/`).
- **API & Action wiring** (`@memberjunction/server`, `@memberjunction/core-actions`): expose optional `AutoK`, `Seed`, `SilhouetteSampleSize`, `UmapSampleSize`, `MaxVectors`, and `DriverKey` on `RunClusterAnalysis` GraphQL mutation and `AutoK`, `Seed`, `MaxVectors`, and `DriverKey` on the `Run Cluster Analysis` action while preserving small-corpus defaults.
