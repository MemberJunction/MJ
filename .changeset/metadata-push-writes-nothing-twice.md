---
"@memberjunction/metadata-sync": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/ai-core-plus": minor
"@memberjunction/integration-test-suite": minor
---

Pushing the same metadata files twice no longer writes rows on the second push (#8322).

- Agents: a metadata file that states a legacy column (such as `AllowMemoryWrite`) and a `Configuration` without that column's key now means the column's value. It used to be read as "clear it", so each push undid the one before it.
- Folders with `overrides`: when a row already holds the later folder's value, `mj sync push` does not save the earlier folder's value over it. If the record or one of its related records changed, the earlier value is still saved first.
- Validation: two entries for one record whose lookup keys differ only in flags such as `?create` are now checked for conflicting values.
- Metadata: removed a second `MJ: Action Execution Logs` entry for the UI role that set a different read filter on the same permission. Both filters match the user's own rows, so access does not change.
