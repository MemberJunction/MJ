---
"@memberjunction/actions-bizapps-accounting": patch
---

Business Central `GetChartOfAccounts` (`GetBusinessCentralGLAccountsAction`), `GetAccountBalances`, and `GetGLEntries` now query the Business Central API v2.0 `accounts` entity set (`accounts({id})` for single-account lookups) instead of the non-existent `generalLedgerAccounts` resource. `$select` lists and balance filters are aligned with the fields exposed by `Microsoft.NAV.account` (`netChange` rather than `balance`, `debitAmount`, `creditAmount`, or `indentation`). Post-read filters (`MinBalance`/`MaxBalance` and `IncludeZeroBalances: false`) now page through `accounts` via `@odata.nextLink` / `$skip` before applying `MaxResults`, and `GetAccountBalances` stamps the current date and emits a warning when a non-current `AsOfDate` is requested.
