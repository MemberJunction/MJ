---
"@memberjunction/generic-database-provider": patch
"@memberjunction/sqlserver-dataprovider": patch
"@memberjunction/postgresql-dataprovider": patch
"@memberjunction/core": patch
---

A transaction opened on a shared database provider no longer captures unrelated callers (#4786; backport of MJ#4798).

The transaction now belongs to the async scope that began it (tracked with `AsyncLocalStorage`, `TransactionAffinity` in `GenericDatabaseProvider`): that scope and everything it starts run on the transaction; any other caller on the same provider instance — another request on the global `Metadata.Provider`, a background timer — runs on the pool. Previously every query issued through the instance while `_transaction` was set ran inside it, so an unrelated read ran on the transaction's connection (SQL Server: "Requests can only be made in the LoggedIn state", leaving metadata empty after a failed refresh) and an unrelated write was rolled back with it.

- SQL Server (`ExecuteSQL`, `ExecuteSQLBatch`) and PostgreSQL (`ExecuteSQL`, `RunColocatedSQL`) route to the transaction only for callers in its scope; `ignoreAmbientTransaction` keeps working inside the scope. PostgreSQL's read-only and statement-timeout protections now follow the caller, not the instance.
- SQL Server savepoint SQL always reaches the handle, whichever scope settles a frame.
- A caller outside the scope that *begins* a transaction while one is open still joins it as a savepoint; it stays in that transaction until the owner ends it.
- SQL Server defers an after-save AI action only for a save made inside the caller's own transaction; an unrelated caller's save already committed on the pool, so its action is queued now.
- The debounced metadata refresh after a member-entity write waits for the open transaction to end (MJ#4486, backported alongside), then runs outside every transaction on the instance, so its reads go to the pool even if a transaction begins in between.
- Identical RunViews are deduplicated only within the same transaction scope.
