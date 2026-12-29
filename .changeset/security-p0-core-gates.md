---
"@memberjunction/core": patch
"@memberjunction/generic-database-provider": patch
"@memberjunction/actions": patch
"@memberjunction/server": patch
"@memberjunction/search-engine": patch
---

Security P0 core hardening gates: enforce `PreRunView` hooks on single-record loads and `GetEntityRecord` (preserving binary fields and cache bypass), close `EntityAction` authorization and list/view entity-binding gaps, harden `SearchEngine` scope pinning, ISO-8601 validation, and post-permission counts, and default `meetingGuestSharing.enabled` to `false`.
