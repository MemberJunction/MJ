---
"@memberjunction/core": minor
"@memberjunction/ng-bootstrap": minor
"@memberjunction/ng-bootstrap-lite": minor
---

Fix two regressions introduced in #7504:

1. Regenerate browser class-registration manifests with built package declarations so unexported symbols from `@memberjunction/ng-auth-services` (subpath-only auth providers), `@memberjunction/ng-explorer-core`, and `@memberjunction/ng-dashboards` are excluded while retaining `@memberjunction/core-entities` registrations added in #7504.
2. Remove the orphaned `DROP PROCEDURE [spCreateMeetingProvider]` block left behind in `migrations/v6/V202612091815__v6.3.x__Meeting_Provider_Accounts.sql` without a matching `CREATE PROCEDURE`, which broke SQL Server `mj sync push` on `MJ: Meeting Providers`.
