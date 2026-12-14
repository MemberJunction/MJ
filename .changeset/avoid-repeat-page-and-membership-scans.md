---
"@memberjunction/integration-engine": patch
"@memberjunction/archiving-engine": patch
"@memberjunction/ai-vectors": patch
"@memberjunction/content-pipeline": patch
"@memberjunction/ng-list-management": patch
"@memberjunction/ng-entity-viewer": patch
"@memberjunction/global": patch
---

Skip unused row totals when paging through integration maps, archives, vector inputs and graph data. Group list members in a single pass, preserve the caller's selection order and keep distinct record keys separate in the membership cache.

Build Top-N charts once per refresh while preserving totals and drill-downs when a real category shares the overflow label.

Avoid allocating regular expressions for SQL string values that contain neither quotes nor null bytes.
