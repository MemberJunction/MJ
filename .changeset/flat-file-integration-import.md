---
"@memberjunction/core": minor
"@memberjunction/integration-engine-base": minor
"@memberjunction/integration-engine": minor
"@memberjunction/integration-actions": minor
"@memberjunction/ng-dashboards": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/server-bootstrap-lite": minor
"@memberjunction/ng-bootstrap": minor
"@memberjunction/ng-explorer-core": minor
---

Add a generic flat-file (`CSV` / `TSV` / `XLSX`) ingestion connector, metadata-driven planner, actions, declarative metadata, and end-user import wizard layered on top of `MJ: Integrations`:

- `@memberjunction/integration-engine-base`: browser- and server-safe RFC-4180 CSV/TSV parser, `SpreadsheetEngine`-backed XLSX workbook parser, column profiler, layout fingerprinting, Kahn FK topological load ordering, cent-conserving grouped-row expansion, combined-row splitting & cross-file linking, saved-layout + heuristic/AI column mapping suggestions, and pre-flight dry-run validation.
- `@memberjunction/integration-engine`: `FlatFileIntegrationConnector` and idempotent `FlatFileImportOrchestrator` backed by `FieldMappingEngine`, `ReferenceResolver`, `CollapseDuplicateIdentities`, `ComputeContentHash`, and `MJ: Company Integration Runs` with saved layout reuse and retry support.
- `@memberjunction/integration-actions`: `Preview Flat File Import` and `Run Flat File Import` actions (`AuthorizesCaller = true`), plus declarative metadata under `metadata/actions/`, `metadata/applications/`, and `metadata/integrations/`.
- `@memberjunction/ng-dashboards`: 4-step end-user `FlatFileImportWizardComponent` wired into `IntegrationModule` and the Integrations overview header, plus updated class-registration and lazy-feature manifests.
