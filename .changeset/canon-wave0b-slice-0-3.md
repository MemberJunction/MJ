---
"@memberjunction/core-entities-server": patch
"@memberjunction/content-pipeline": patch
---

Invert MJ: Graph Concepts field governance in MJGraphConceptEntityServer so every dirty updatable non-Status, non-__mj column on Approved, Deprecated, and Provisional concepts is governed by default, and enable pre-validated transactional deletion of pipeline-inferred concepts inside GRAPH_PIPELINE_EVIDENCE_RETRACTION_OPERATION in GraphEvidenceRetractor.
