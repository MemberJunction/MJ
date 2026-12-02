---
"@memberjunction/core-entities": patch
---

Harden weighted schema join path search and prompt rendering (#6956): classify non-leading composite index keys as `NonLeadingIndexKey` instead of `TableScan`, include SQL `BaseTable`, `PrimaryKey`, and explicit `ON` join predicates in `GraphEngine.DescribePathForPrompt` / `DescribePathsForPrompt`, and raise the weighted path search node budget (`GRAPH_MAX_WEIGHTED_PATH_NODES = 500`) to avoid truncating valid paths around high-degree hub entities.
