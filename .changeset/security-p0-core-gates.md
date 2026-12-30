---
"@memberjunction/core": patch
"@memberjunction/generic-database-provider": patch
"@memberjunction/actions": patch
"@memberjunction/server": patch
"@memberjunction/search-engine": patch
"@memberjunction/ng-core-entity-forms": patch
---

Security P0 core hardening gates:

- Enforce `PreRunView` hooks on single-record `Load()` and `GetEntityRecord` (preserving binary fields and cache bypass).
- Close `EntityAction` authorization and list/view entity-binding gaps.
- Harden `SearchEngine` scope pinning, ISO-8601 validation, and post-permission counts. Note: `iso-date` scope dimensions now require an explicit timezone offset (`Z` or `±HH:MM`) on datetime strings and reject timezone-less timestamps such as `2026-01-01T10:00:00`.
- Default `magicLink.meetingGuestSharing.enabled` to `false` (fail closed). Operators who use guest meeting sharing must explicitly set `magicLink.meetingGuestSharing.enabled: true` in `mj.config.cjs`.
- Refuse direct top-level invocation of non-workflow `Sub-Agent` agents while preserving direct execution of root Flow workflows and system-user calls, and disable the Run toolbar button for non-runnable sub-agents on the AI Agent form.
