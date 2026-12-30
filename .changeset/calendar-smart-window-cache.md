---
"@memberjunction/calendar-core": patch
"@memberjunction/inbox-core": patch
"@memberjunction/inbox-react": patch
"@memberjunction/ng-inbox": patch
"@memberjunction/ng-inbox-workspace": patch
---

Add an instance-scoped L0 `CalendarWindowCache` and smart adjacent prefetch planner to `@memberjunction/calendar-core` and wire it into the Unified Inbox Calendar workspace (`@memberjunction/inbox-core`, `@memberjunction/inbox-react`, `@memberjunction/ng-inbox`, `@memberjunction/ng-inbox-workspace`) with merged window coverage, stable event deduplication, TTL + bounded LRU eviction, per-user/account scope isolation, in-flight request deduplication, mutation invalidation, and manual toolbar refresh.
