---
"@memberjunction/core-actions": patch
"@memberjunction/content-pipeline": patch
---

Canon: fixes from the post-merge audit.

- Metric triggers: a breach that outlasts its cooldown stays one open event (`StillBreached`) instead of failing on the open-breach unique index and reporting an Error on every sweep. A failed read of triggers or prior events, and invalid `QueryParameters` JSON, are reported as errors instead of being treated as "none".
- Scorecards: a run is never Green while a measure that holds the merge is unmeasured, and the summary lists those measures. When a run is computed as the system user for another caller, concept names and synonyms are withheld from the returned near-duplicate report.
- Workflow health: a check whose read failed is reported as a warning with the reason, not as a pass with a count of zero, and the readable-graph count no longer falls back to the count of all graphs.
- Usage `Measures` proposer: audited query runs are matched by audit log type, so real runs are counted.
