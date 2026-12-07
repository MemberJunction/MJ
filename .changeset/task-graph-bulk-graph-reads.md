---
"@memberjunction/task-graph": patch
---

A dispatcher rollup pass reads its graphs in bulk: children, parents and dependency edges for each chunk of 100 graphs in three queries instead of three per graph, with a per-graph fallback if a bulk read fails. Every graph read, and every arm of the active-graph sweep, is unbounded (`IgnoreMaxRows`), so the entities' 1,000-row cap can no longer drop steps or graphs from a pass. Before blocking a step or settling a parent from bulk-read rows, which can be as old as the processing of the graphs ahead in the chunk, the graph is re-read on its own and the decision follows the fresh rows.
