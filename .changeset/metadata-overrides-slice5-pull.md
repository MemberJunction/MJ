---
"@memberjunction/metadata-sync": patch
---

Protect `mj sync pull` from exporting `MetadataOverride` values back into checked-in metadata files by substituting root `StoredCoreValue` (with warnings) by default and adding an explicit `--include-overrides` flag for intentional flattened exports.
