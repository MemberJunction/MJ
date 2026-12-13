---
"@memberjunction/content-autotagging": patch
"@memberjunction/core": patch
"@memberjunction/generic-database-provider": patch
"@memberjunction/graphql-dataprovider": patch
"@memberjunction/ng-entity-viewer": patch
"@memberjunction/ng-gantt": patch
"@memberjunction/ng-list-management": patch
"@memberjunction/predictive-studio": patch
"@memberjunction/record-set-processor-base": patch
"@memberjunction/server": patch
---

Preserve each HTTP request’s timing context during shared compression. Share one input reservation per distinct response, stream oversized responses when a worker is free, and reduce compression effort when both budgets fill. Discard late responses for disconnected clients before hashing or compressing them. Starting or stopping diagnostics no longer cancels dataset loads.

Reuse columnar JSON for repeated reads of the same protected, frozen result. Check date values on reuse and charge retained payloads against a per-process allowance. Set `cacheSettings.columnarMemoMB` to zero to disable reuse.

Avoid initializing the Gantt chart after its view has been destroyed.

Limit list membership reads to the current user’s lists for the selected entity. Batch large selections, reuse list counts, and allow retry after a failed lookup. Detect the Add All limit in one read.

Skip the changed-row and deleted-ID queries when a stale page or aggregate needs a full refresh. Keep the existing cache check for current clients and incremental refresh for unbounded results.

Order background scans consistently from the first page, skip unnecessary counts, and preserve the first count for record set progress. Skip the protected-table scan when enforcement is off with empty overrides.
