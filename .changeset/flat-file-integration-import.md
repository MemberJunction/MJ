---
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

- `@memberjunction/integration-engine-base`: browser- and server-safe RFC-4180 CSV/TSV parser, `SpreadsheetEngine`-backed XLSX workbook parser, column profiler, layout fingerprinting, Kahn FK topological load ordering, scale-aware remainder-conserving grouped-row expansion with stable suffixed external IDs, combined-row splitting & cross-file linking, ReDoS-guarded regex transforms, saved-layout + heuristic/AI column mapping suggestions, and capped/PII-masked pre-flight dry-run validation.
- `@memberjunction/integration-engine`: `FlatFileIntegrationConnector` (with default storage-content loader hook), idempotent `FlatFileImportOrchestrator` backed by `FieldMappingEngine`, `ReferenceResolver`, `CollapseDuplicateIdentities`, `ComputeContentHash`, `RecordMapBatch`, `RunOwnershipService` lease fencing, `IntegrationEngine` per-integration locking, atomic `TransactionGroup` writes, unconditional structural pre-flight enforcement, operation-level permission checks, and `MJ: Company Integration Runs` with saved layout reuse and retry validation, plus `SyncFlatFileLayoutToEntityMaps` to mirror confirmed flat-file layouts into native `MJ: Company Integration Entity Maps` (`SyncEnabled = false`) and `MJ: Company Integration Field Maps`.
- `@memberjunction/integration-actions`: `Preview Flat File Import` and `Run Flat File Import` actions (`AuthorizesCaller = true`), strict connector identity validation (`IntegrationID`/`ClassName`), retry status and external-key drift validation, live `MJ: AI Prompts` (`Flat File Column Mapping`) wiring via `AIPromptRunner` with `CredentialScope` forwarding and graceful heuristic fallback, `FileStorageEngine`-backed `StoragePath` loading, plus declarative metadata under `metadata/prompts/`, `metadata/actions/`, `metadata/applications/`, and `metadata/integrations/`.
- `@memberjunction/ng-flat-file-import`: standalone `L3A` generic 4-step end-user `FlatFileImportWizardWidgetComponent` (`<mj-flat-file-import-wizard>`, `mjUILayer: "L3A"`, zero router/Explorer dependencies) with reactive `CompanyIntegrationID`, `ShowIntegrationPicker`, `TargetEntityNames`, `UploadFileToStorageFn`, fail-soft server deferral for large external parent sets, and Step 2 `Suggest with AI`.
- `@memberjunction/ng-dashboards`: thin `L4A` Explorer resource host `FlatFileImportWizardComponent` wrapping `<mj-flat-file-import-wizard>` in `IntegrationModule`, plus updated class-registration and lazy-feature manifests.
