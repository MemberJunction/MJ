---
"@memberjunction/inbox-core": patch
"@memberjunction/ng-inbox-workspace": patch
---

Eliminate periodic Unified Inbox visual flash during background auto-sync and non-destructive list/detail updates by adding deterministic L0 thread/message fingerprinting, keyed in-place thread list DOM reconciliation with delegated click handling, detail-pane and workspace rail/topbar fingerprint guards, and coalesced diff-checked in-place sync refreshes.
