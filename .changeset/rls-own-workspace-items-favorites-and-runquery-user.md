---
"@memberjunction/core": minor
"@memberjunction/generic-database-provider": minor
"@memberjunction/ng-base-application": minor
"@memberjunction/integration-test-suite": minor
---

Close three row-level security gaps:

- The `UI` role now reads and changes only its own `MJ: User Favorites` and `MJ: Workspace Items` (items in workspaces the user owns), through the existing `UI: Own Personal Rows by UserID` filter and a new `UI: Own Workspace Items` filter. Before, any signed-in user could list every colleague's favorites and workspace items. The `System` role keeps full access.
- A server-side saved-query `RunQuery` with no user (no `contextUser` and no ambient session user) is now refused with "User not found in metadata and no contextUser provided to RunQuery()", as `RunView` already refused. It used to run with no query permission or field-level security check. Server code running on its own behalf must pass the system user.
- Anonymous magic-link visitors, who all sign in as one shared Anonymous user, no longer share one saved workspace. Explorer keeps an anonymous session's workspace in the browser tab only (never reading or saving a `MJ: Workspaces` row), and the Magic Link Baseline and Widget Guest roles now give the shared Anonymous user no `MJ: Workspaces` rows (Widget Guest: no `MJ: User Favorites` rows either). Named magic-link users keep their saved workspace.
