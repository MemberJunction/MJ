---
"@memberjunction/core": patch
"@memberjunction/generic-database-provider": patch
"@memberjunction/ai-core-plus": patch
"@memberjunction/ai-agents": patch
"@memberjunction/encryption": patch
"@memberjunction/ng-ui-components": patch
---

Add bounded iterative agent payload guardrails (`PayloadSizeGuard` + `WorkflowBudget` `PayloadBytes` ceiling), reader-first versioned encryption envelopes (`$ENC$<keyId>:<keyVersion>$...`) with atomic single-transaction key rotation (`PreserveAllCiphertext` + `RegisterEncryptedStore`), and the shared `AIConfidenceSignal` contract with `<mj-ai-confidence-badge>` and `<mj-ai-explanation-panel>` L1 Angular components.

By default (`on-rotation` mode), version 1 keys continue emitting rolling-upgrade-compatible envelopes while rotated keys (`keyVersion >= 2`) always emit self-describing `<keyId>:<keyVersion>` envelopes; set `MJ_ENCRYPTION_VERSIONED_ENVELOPES=always` once all readers are upgraded to embed `:1` on version 1 writes as well. For AEAD ciphers (such as `AES-256-GCM`), unversioned legacy envelopes remain decryptable after rotation via authenticated historical fallback; key rotation executes inside a single outer database transaction and validates target-version and historical key reachability in preflight.
