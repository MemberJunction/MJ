---
"@memberjunction/core": patch
"@memberjunction/generic-database-provider": patch
"@memberjunction/ai-core-plus": patch
"@memberjunction/ai-agents": patch
"@memberjunction/encryption": patch
"@memberjunction/ng-ui-components": patch
---

Add bounded iterative agent payload guardrails (`PayloadSizeGuard` + `WorkflowBudget` `PayloadBytes` ceiling), reader-first versioned encryption envelopes (`$ENC$<keyId>:<keyVersion>$...`) with atomic single-transaction key rotation (`PreserveAllCiphertext` + `RegisterEncryptedStore`), and the shared `AIConfidenceSignal` contract with `<mj-ai-confidence-badge>` and `<mj-ai-explanation-panel>` L1 Angular components.

By default (`legacy` write mode), all readers parse both versioned and unversioned envelopes while writers continue emitting rolling-upgrade-compatible envelopes for all existing key versions until operators opt in via `MJ_ENCRYPTION_VERSIONED_ENVELOPES=always` once all readers are upgraded. For AEAD ciphers (such as `AES-256-GCM`), unversioned legacy envelopes remain decryptable after rotation via authenticated historical fallback; key rotation executes inside a single outer database transaction with preflight validation of target version, field writability, historical key material identity, and store transaction/rollback participation.
