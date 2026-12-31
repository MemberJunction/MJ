---
"@memberjunction/archiving-engine": patch
"@memberjunction/cli": patch
"@memberjunction/core": patch
"@memberjunction/core-entities-server": patch
"@memberjunction/encryption": patch
"@memberjunction/external-change-detection": patch
"@memberjunction/generic-database-provider": patch
"@memberjunction/ng-base-forms": patch
"@memberjunction/ng-record-changes": patch
"@memberjunction/predictive-studio": patch
"@memberjunction/server-bootstrap": patch
"@memberjunction/server-bootstrap-lite": patch
"@memberjunction/version-history": patch
---

Prevent encrypted field plaintext leakage across IS-A change history, synthetic snapshots, archiving, external change detection, and restore paths, and add a standalone scrub CLI and action:

- Add shared own + IS-A inherited encrypted field helpers (`EncryptedFieldsIncludingInherited`, `EncryptedFieldNamesIncludingInherited`, `IsStoredCiphertextValue`, `MaskEncryptedFieldsInRecordSnapshot`, `MaskEncryptedFieldsInChanges`) in `@memberjunction/core` and wire them into `DatabaseProviderBase.DiffObjects`, `MaskEncryptedFieldsInSnapshot`, and `GenericDatabaseProvider` delete snapshots.
- Add fail-closed `Create` payload validation and masking to `MJRecordChangeEntityServer.Save`, plus custom key marker preservation and `Snapshot` description scrubbing on update.
- Mask synthetic snapshots in `VersionHistory.SnapshotBuilder` and `PredictiveStudio.RecordHistory`; update `RestoreEngine` to skip `ENCRYPTED_SENTINEL` on encrypted fields and return `FieldsNotRestored` + `Warning` (including in `DryRun` mode).
- Encrypt own and inherited encrypted fields at rest in `BaseArchiveDriver.BuildArchiveDocument` (failing closed on encryption error) and decrypt ciphertext / skip `ENCRYPTED_SENTINEL` on `DefaultArchiveDriver.RestoreRecord`.
- Update `ExternalChangeDetectorEngine.DetermineRecordChanges` to avoid false positives on `ENCRYPTED_SENTINEL`/ciphertext and mask `FieldChange` values.
- Add `RecordChangeEncryptionScrubber` (with IS-A descendant expansion), `ScrubEncryptedRecordChangesAction` (Owner/System gated), `EnableFieldEncryptionAction` Step 5 delegation, and `mj encrypt scrub-record-changes` CLI command.
- Guard Angular single-field and preview restore UIs (`@memberjunction/ng-base-forms`, `@memberjunction/ng-record-changes`) against overwriting secrets with `ENCRYPTED_SENTINEL` or raw `$ENC$` ciphertext.
