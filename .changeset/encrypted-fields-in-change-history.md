---
"@memberjunction/archiving-action": patch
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

Consistent handling of encrypted fields in record change history, snapshots, restores and archives:

- One shared rule for encrypted (`Encrypt = true`) fields, including fields inherited through IS-A, in `MJ: Record Changes` (`FullRecordJSON`, `ChangesJSON`, `ChangesDescription`) on create, update and delete. Values are stored in their stored encrypted form or as the `[!ENCRYPTED$]` placeholder. Empty values are left as they are.
- Version label snapshots store encrypted fields in their stored encrypted form, so labels can restore them. A label restore reads the stored snapshot on the server (still leaving out fields the user may not read) and decrypts fields that are marked Encrypt, including fields inherited through IS-A. A field that is no longer marked Encrypt keeps its current value and is reported when its snapshot value is in stored encrypted form. Restores never write the placeholder or a value that can't be decrypted: those fields keep their current value and are listed in the result and in the restore audit record.
- The record changes and form restore UIs skip only the placeholder; values in their stored encrypted form are restored.
- Archive documents, including cascade batches of dependent records, store encrypted fields in their stored encrypted form. Archiving fails instead of storing the placeholder. Archive documents record which fields were encrypted (`encryptedFields`), and restores decrypt only those fields; other values are written as they are. Documents written before this was recorded decrypt only fields that are marked Encrypt now. A placeholder or a value that can't be decrypted leaves the field unchanged and is listed in the result (`FieldsNotRestored`, `Warning`) and in the restore action's message.
- External change detection decrypts inherited encrypted fields before comparing, and logs the entity and field name when a value can't be decrypted.
- New `mj encrypt scrub-record-changes` command (dry run by default, `--commit` to apply) and a matching action bring existing history rows in line. Rows that can't be read are reported as failed with their IDs. Enabling encryption on a field runs the same step, and works with keys stored in environment variables.

Upgrade notes:

- `BaseArchiveDriver.BuildArchiveDocument` is now async. Custom archive drivers that call it must `await` it.
- Archive files and version label snapshots written by earlier versions keep their original content; the scrub command covers `MJ: Record Changes` only.
- `mj encrypt scrub-record-changes --commit` can't be undone. Take a database backup first.
