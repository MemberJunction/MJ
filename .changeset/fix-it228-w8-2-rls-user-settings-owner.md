---
"@memberjunction/integration-test-suite": patch
---

Fix IT228 `W8_2` under default-on native database RLS on `MJ: User Settings` (`sp_rls_UserSetting` / `pol_rls_usersetting_select`) by assigning the built-in `UI` role to the temporary `runAsUser` and creating the 8 metric fixture `MJ: User Settings` rows owned by `runAsUser` while keeping `MJ: Query Permissions` scoped exclusively to `runnerRole`.
