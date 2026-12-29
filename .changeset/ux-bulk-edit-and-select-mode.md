---
"@memberjunction/display-core": patch
"@memberjunction/display-react": patch
"@memberjunction/viewing-core": patch
"@memberjunction/ng-data-grid": patch
"@memberjunction/ng-data-viewer": patch
"@memberjunction/ng-entity-viewer": patch
"@memberjunction/server": patch
"@memberjunction/server-bootstrap": patch
---

Fix multi-row Bulk Edit selection clobbering, add explicit grid Select mode (checkboxes hidden at rest with `allowMultiSelect` prop), preserve page position on bulk mutations via `RefreshInPlace()`, and add server-side `Entity.BulkUpdateField` Remote Operation with graceful `TransactionGroup` fallback.
