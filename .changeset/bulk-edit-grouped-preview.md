---
"@memberjunction/core": minor
"@memberjunction/record-set-processor-base": minor
"@memberjunction/record-set-processor": minor
"@memberjunction/display-core": minor
"@memberjunction/viewing-core": minor
"@memberjunction/display-react": minor
"@memberjunction/ng-entity-viewer": minor
"@memberjunction/server": minor
---

Upgrade Bulk Edit Studio UX across L0/L1/L2 and Server: grouped per-record Dry-Run Preview cards with human-readable display names and git-short-SHA primary-key fallback pills (`FormatRecordKeyDisplay`), bounded preview sampling (`PreviewLimit`, default 50, clamped 1..200) while signing `PreviewToken` over the full target record set, searchable type-ahead field combobox, fixed `MJ: Record Processes` template saving (`ScopeType = 'Filter'`) with inline status/error feedback and searchable `Load Template` popover, and hardened `BulkEdit.SuggestRules` formula-rule normalization and prompt schema examples.
