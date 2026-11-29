---
"@memberjunction/core-entities": patch
"@memberjunction/server-bootstrap": patch
"@memberjunction/server-bootstrap-lite": patch
---

Add pure `BaseCanonMemberAdapter` subclasses for all 11 F1 Canon member entities, `CanonMemberAdapterRegistry` core-override guards, fingerprinted `Stale` detection, and Decision D20 `StaleMemberPolicy` enforcement across `GraphEngine` and `QueryMetadataEdgeProvider`, and refresh server bootstrap class-registration manifests.
