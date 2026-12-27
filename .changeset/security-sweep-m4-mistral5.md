---
"@memberjunction/actions": patch
"@memberjunction/encryption": patch
---

Harden `packages/Actions/Engine` and `packages/Encryption` from the reviewed security sweep:

- **Actions (`EntityActionInvocationTypes`, `OAuth2Manager`)**:
  - Key the bounded entity-action script LRU cache by SHA-256 hash of `scriptText` so edited scripts recompile in place instead of running stale code (`A-03`).
  - Use nullish coalescing (`??`) instead of `||` when returning script results so explicit `false`, `0`, and `""` values are preserved (`A-04`).
  - Reject reserved OAuth2 authorization URL parameters (`client_id`, `response_type`, `redirect_uri`, `scope`, `state`, case-insensitively) in `additionalParams` and set canonical parameters with `.set()` to prevent override and duplicate parameters (`A-07`).
  - Add configurable `requestTimeoutMs` (`AbortController`, default 30s) and `maxResponseBytes` (streaming/text byte limit + `Content-Length` check, default 1 MiB) to `OAuth2Manager.requestToken` while preserving credential redaction and lightweight mock compatibility (`A-08`).
- **Encryption (`EncryptionEngine`, `EnableFieldEncryptionAction`, `RotateEncryptionKeyAction`)**:
  - Fix key rotation pagination by passing `StartRow: offset` (and `SkipTotalRowCount: true`) to `RunView` so multi-batch rotations terminate and process each record once (`B-04`).
  - Fail closed during key rotation on missing entity metadata, failed batch queries, and field/decrypt/save errors before mutating `KeyLookupValue` or `KeyVersion` (`B-05`).
  - Validate UUID parameters with `IsValidUUID`, escape SQL filter values with `EscapeSQLString` (removing hand-rolled quote escaping), and validate field names against safe SQL identifiers and entity metadata (`B-07`).
  - Fail closed and dispose misconfigured key sources without caching them when `ValidateConfiguration()` returns `false` (`B-08`).
  - Call `await engine.ClearAllCaches()` instead of `engine.ClearCaches()` after successful key rotation so `EncryptionEngineBase` metadata refreshes immediately (`B-09`).
  - Enforce finite integer `BatchSize` bounds (`1..10_000`) in both encryption actions (`B-10`).
  - Support configured per-key custom markers consistently across `Decrypt`, `ParseEncryptedValue`, `EnableFieldEncryptionAction` (including Record Changes scrubbing), and `RotateEncryptionKeyAction` (`B-12`).
