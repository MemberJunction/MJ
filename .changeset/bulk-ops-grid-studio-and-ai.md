---
"@memberjunction/global": minor
"@memberjunction/core": minor
"@memberjunction/record-set-processor": minor
"@memberjunction/display-core": minor
"@memberjunction/display-react": minor
"@memberjunction/viewing-core": minor
"@memberjunction/ng-entity-viewer": minor
"@memberjunction/server": minor
"@memberjunction/server-bootstrap": minor
---

Add the Bulk Operations & Grid Bulk Edit Studio upgrade: AST-safe formula date/string/math/null helpers in `SafeTransformAstEvaluator`, full FLS & provider-scoped lookup hardening in `EntityFieldRules`, zero-migration `Bulk Edit` authorization hierarchy (`metadata/authorizations/.bulk-edit.json`) enforced across `Entity.BulkUpdateField`, `RecordProcess.RunNow`, and new RO-3 operations `Entity.BulkExecuteFieldRules` (dry-run preview with signed confirmation token + audited `MJ: Process Runs` apply) and `BulkEdit.SuggestRules` ("Just Ask for Bulk Edit" AI drafting with server-side AST/FLS validation), plus the shared L0/L1/L2/L1R/Angular Bulk Edit Studio drawer across `@memberjunction/display-core`, `@memberjunction/display-react`, `@memberjunction/viewing-core`, and `@memberjunction/ng-entity-viewer`.
