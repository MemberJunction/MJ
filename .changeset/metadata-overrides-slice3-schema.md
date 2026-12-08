---
"@memberjunction/core": minor
"@memberjunction/core-entities": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/codegen-lib": minor
"@memberjunction/sql-converter": minor
"@memberjunction/server": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/server-bootstrap-lite": minor
"@memberjunction/ng-core-entity-forms": minor
"@memberjunction/ng-bootstrap": minor
"@memberjunction/ng-bootstrap-lite": minor
---

Add upgrade-safe layered Metadata Overrides schema (`Entity.AllowMetadataOverrides` and `MJ: Metadata Overrides`), two-layer fail-closed entity/field security backstop, canonical field-value codec, and save-time/delete-time validation (`MJMetadataOverrideEntityServer`).

- Adds `Entity.AllowMetadataOverrides` (default-OFF) and enables the curated initial allow-list of 17 non-security configuration/behavioral entities on SQL Server and PostgreSQL.
- Adds `__mj.MetadataOverride` (`ParentID`, `ApplicationID`, nullable `EntityID`, `EntityName`, `RecordID`, `FieldName`, `OverrideValue`, `StoredCoreValue`, `Status`, `ValidationErrorMessage`, `Reason`, `LastAppliedAt`, `LastCoreChangeDetectedAt`, `LastCoreChangeNotifiedAt`) opting into CodeGen-owned Slice 0 user-audit columns (`__mj_CreatedByUserID`, `__mj_UpdatedByUserID`) via `Entity.Configuration.TrackUserAuditColumns: true`, with layered filtered unique indexes (`UX_MetadataOverride_AppLayer`, `UX_MetadataOverride_InstallLayer`), polymorphic FK metadata, `spDeleteEntityWithCoreDependencies` entity-retirement orphaning, `Manage Metadata Overrides` authorization, entity permissions, and `Metadata Override Alert` notification type.
- Adds shared authorization/status rules and canonical field-value codec (`SerializeOverrideFieldValue`, `DeserializeOverrideFieldValue`, `AreOverrideFieldValuesEqual`) in `@memberjunction/core-entities`.
- Adds `MetadataOverrideSecurityPolicy` (hardcoded Layer 2 entity denylist unioned with `SENSITIVE_RLS_ENTITY_NAMES`, Layer 1 `AllowMetadataOverrides` gate, and Layer 3 field exclusions) and `MJMetadataOverrideEntityServer` (3-entrypoint authorization + `ReplayOnly` guard, `ParentID` cycle/target/layer-order enforcement, full cloned-target `ValidateAsync()`, and atomic child re-parenting on `Delete()`).
