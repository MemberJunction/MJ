---
"@memberjunction/core": minor
"@memberjunction/core-entities": minor
---

Add standalone `InputTypeDefinition` and `OutputTypeDefinition` definitions for `BulkEdit.SuggestRules` and `Entity.BulkExecuteFieldRules` in `metadata/remote-operations/` and regenerate `packages/MJCoreEntities/src/generated/remote_operations.ts` to resolve the CodeGen drift gate failure introduced after PR #8267.
