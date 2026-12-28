---
"@memberjunction/core": minor
"@memberjunction/server": minor
"@memberjunction/codegen-lib": minor
"@memberjunction/computer-use": minor
"@memberjunction/ng-entity-viewer": minor
---

Fix real defects surfaced by the AN-DEV-100 unified certification suite:

- **SQL Server CodeGen & Sensitive Entity Grants (`IT229.WS4`):** Filter `CanRead === false` and `IsDeny` roles in `SQLServerCodeGenProvider.GenerateViewPermissionsForTarget` and `generateCRUDPermissions`, align `Developer`/`Integration` `EntityPermission` metadata and SQL grants for `MJ: AI Agent Suggestions`, `MJ: AI Agent User Policies`, `MJ: AI Agent User Policy Communication Channels`, and `MJ: Communication Subscriptions`, and ship matching SQL Server + PostgreSQL migrations.
- **AfterKey Client-Safe Refusal (`IT25.V11`):** Mark `AfterKeyNotSupportedError` with `MarkClientSafeRefusal` and honor `IsClientSafeRefusal` in `ClientSafeViewFailure` so composite-PK keyset pagination refusals surface clearly without leaking raw SQL.
- **Computer Use Replay Entry URL (`REG-MJ-0194`–`REG-MJ-0225`):** Allow `EntryUrlMatches` to accept a non-auth strict app-root path ancestor (e.g., `/app/rubrics` for `/app/rubrics/Catalog`) when the step names its target element (role + name), while preserving sibling-route and auth-detour rejection.
- **Entity Viewer Unit Test (`@memberjunction/ng-entity-viewer`):** Replace `all.push(...level)` spread in `aggregate-expression.test.ts` with iterative pushes to avoid call-stack overflow on Node 24.

- Also reconciles legacy `cdp_UI` SQL grants on system-only `MJ: Communication Subscriptions` (whose `UI` EntityPermission is already all-false in `.cos-waves4-5-entity-permissions.json`).
