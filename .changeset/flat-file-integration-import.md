---
"@memberjunction/core": minor
"@memberjunction/integration-engine-base": minor
"@memberjunction/integration-engine": minor
"@memberjunction/integration-actions": minor
"@memberjunction/ng-flat-file-import": minor
"@memberjunction/ng-dashboards": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/server-bootstrap-lite": minor
"@memberjunction/ng-bootstrap": minor
"@memberjunction/ng-explorer-core": minor
---

Add a generic flat-file (`CSV` / `TSV` / `XLSX`) ingestion connector, metadata-driven planner, actions, AI prompt, MJ File Storage support, declarative metadata, and reusable end-user import wizard layered on top of `MJ: Integrations`:

- `@memberjunction/integration-engine-base`: browser- and server-safe RFC-4180 CSV/TSV parser, `SpreadsheetEngine`-backed XLSX workbook parser, column profiler, layout fingerprinting, Kahn FK topological load ordering, cent-conserving grouped-row expansion, combined-row splitting & cross-file linking, saved-layout + heuristic/AI column mapping suggestions, and pre-flight dry-run validation.
- `@memberjunction/integration-engine`: `FlatFileIntegrationConnector`, idempotent `FlatFileImportOrchestrator` backed by `FieldMappingEngine`, `ReferenceResolver`, `CollapseDuplicateIdentities`, `ComputeContentHash`, and `MJ: Company Integration Runs` with saved layout reuse and retry support, plus `SyncFlatFileLayoutToEntityMaps` to mirror confirmed flat-file layouts into native `MJ: Company Integration Entity Maps` and `MJ: Company Integration Field Maps`.
- `@memberjunction/integration-actions`: `Preview Flat File Import` and `Run Flat File Import` actions (`AuthorizesCaller = true`), live `MJ: AI Prompts` (`Flat File Column Mapping`) wiring via `AIPromptRunner` with `CredentialScope` forwarding and graceful heuristic fallback, `FileStorageEngine`-backed `StoragePath` loading, plus declarative metadata under `metadata/prompts/`, `metadata/actions/`, `metadata/applications/`, and `metadata/integrations/`.
- `@memberjunction/ng-flat-file-import`: standalone L2 generic 4-step end-user `FlatFileImportWizardWidgetComponent` (`<mj-flat-file-import-wizard>`, `mjUILayer: "widgets"`, zero router/Explorer dependencies) with `CompanyIntegrationID`, `ShowIntegrationPicker`, `TargetEntityNames`, `UploadFileToStorageFn`, and Step 2 `Suggest with AI`.
- `@memberjunction/ng-dashboards`: thin L3 Explorer resource host `FlatFileImportWizardComponent` wrapping `<mj-flat-file-import-wizard>` in `IntegrationModule`, plus updated class-registration and lazy-feature manifests.
