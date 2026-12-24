---
"@memberjunction/core": minor
"@memberjunction/record-set-processor-base": minor
"@memberjunction/record-set-processor": minor
"@memberjunction/display-core": minor
"@memberjunction/viewing-core": minor
"@memberjunction/server": minor
---

Upgrade Bulk Edit Studio Dry-Run Preview UX to group changes once per record with human-readable display names and git-short-SHA primary-key fallback pills (`FormatRecordKeyDisplay`), add bounded preview sampling (`PreviewLimit`, default 50, clamped 1..200) while signing `PreviewToken` over the full target record set, and harden `BulkEdit.SuggestRules` formula-rule normalization and prompt schema examples.
