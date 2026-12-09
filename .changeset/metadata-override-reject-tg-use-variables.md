---
"@memberjunction/core-entities-server": patch
---

Reject `TransactionVariable` (`'Use'`) substitution on `MJ: Metadata Overrides` (`MJMetadataOverrideEntityServer`) and opt into `EnforceSyncValidateOnTransactionVariable` so post-enlistment variable writes cannot bypass async parent-chain, descendant, target-record validation, or canonical field normalization, while keeping `'Define'` variables and standard `TransactionGroup` saves allowed.
